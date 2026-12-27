package main

import (
	"archive/zip"
	"crypto/sha256"
	"debug/buildinfo"
	"debug/elf"
	"debug/macho"
	"debug/pe"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"testing"
)

const testCommit = "1111111111111111111111111111111111111111"

// small is a source folder with a program that takes no time to build. It
// prints what the release build puts in the real one.
func small(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	write(t, "module example.invalid/small\n\ngo 1.27\n", 0600, root, "go.mod")
	write(t, "package main\n\nvar version, commit string\n\nfunc main() { println(version, commit) }\n", 0600, root, "cmd", "nowsync", "main.go")
	guides(t, root)
	return root
}

// clients adds built clients of a version.
func clients(t *testing.T, root, browser, vscode string) {
	t.Helper()
	write(t, `{"version":"`+browser+`"}`, 0600, root, "clients", "browser", "dist", "manifest.json")
	write(t, "code", 0600, root, "clients", "browser", "dist", "worker.js")
	sources(t, root)
	vsix := filepath.Join(root, "clients", "vscode", "nowsync.vsix")
	write(t, "", 0600, vsix)
	f, err := os.Create(vsix)
	if err != nil {
		t.Fatal(err)
	}
	z := zip.NewWriter(f)
	w, err := z.Create("extension/package.json")
	if err == nil {
		_, err = w.Write([]byte(`{"version":"` + vscode + `"}`))
	}
	if err == nil {
		err = z.Close()
	}
	if err == nil {
		err = f.Close()
	}
	if err != nil {
		t.Fatal(err)
	}
}

// sources adds the editor clients that are shipped as they are, with a test that no user needs and notes that git does
// not know.
func sources(t *testing.T, root string) {
	t.Helper()
	for _, name := range []string{"README.md", "doc/help.txt", "lua/client/init.lua", "plugin/client.lua", "tests/run.lua"} {
		write(t, name, 0600, root, "clients", "neovim", filepath.FromSlash(name))
	}
	for _, name := range []string{"README.md", "nowsync.el", "tests/nowsync-test.el"} {
		write(t, name, 0600, root, "clients", "emacs", filepath.FromSlash(name))
	}
	// The files have to be known to git, but need no commit.
	for _, args := range [][]string{{"init", "-q"}, {"add", "clients/neovim", "clients/emacs"}} {
		cmd := exec.Command("git", args...)
		cmd.Dir = root
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatal(err, string(out))
		}
	}
	write(t, "private", 0600, root, "clients", "neovim", "notes.txt")
}

// zipped returns the names in a file of dist, and its texts.
func zipped(t *testing.T, root, name string) ([]string, map[string]string) {
	t.Helper()
	z, err := zip.OpenReader(filepath.Join(root, "dist", "nowsync-"+version+"-"+name))
	if err != nil {
		t.Fatal(err)
	}
	defer z.Close()
	var names []string
	texts := map[string]string{}
	for _, f := range z.File {
		b, err := fs.ReadFile(z, f.Name)
		if err != nil {
			t.Fatal(err)
		}
		names = append(names, f.Name)
		texts[f.Name] = string(b)
	}
	return names, texts
}

func text(t *testing.T, path ...string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(path...))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// builtFor reads the system and processor from the program itself.
func builtFor(t *testing.T, file string) string {
	t.Helper()
	if f, err := elf.Open(file); err == nil {
		defer f.Close()
		return map[elf.Machine]string{elf.EM_X86_64: "linux/amd64", elf.EM_AARCH64: "linux/arm64"}[f.Machine]
	}
	if f, err := macho.Open(file); err == nil {
		defer f.Close()
		return map[macho.Cpu]string{macho.CpuAmd64: "darwin/amd64", macho.CpuArm64: "darwin/arm64"}[f.Cpu]
	}
	f, err := pe.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	return map[uint16]string{pe.IMAGE_FILE_MACHINE_AMD64: "windows/amd64"}[f.Machine]
}

func TestOneComputerBuildsForEverySystem(t *testing.T) {
	want := []string{"windows/amd64", "linux/amd64", "linux/arm64", "darwin/arm64", "darwin/amd64"}
	var got []string
	for _, s := range systems {
		got = append(got, s.goos+"/"+s.goarch)
	}
	if !slices.Equal(got, want) {
		t.Fatal(got)
	}
	root := small(t)
	for _, s := range systems {
		t.Run(s.goos+"-"+s.goarch, func(t *testing.T) {
			t.Parallel()
			out := t.TempDir()
			file, err := pack(root, out, s, testCommit)
			if err != nil {
				t.Fatal(err)
			}
			if want := filepath.Join(out, "nowsync-"+version+"-"+s.goos+"-"+s.goarch+".zip"); file != want {
				t.Fatal(file, "want", want)
			}
			r, err := zip.OpenReader(file)
			if err != nil {
				t.Fatal(err)
			}
			defer r.Close()
			if err = os.CopyFS(filepath.Join(out, "unpacked"), r); err != nil {
				t.Fatal(err)
			}
			program := filepath.Join(out, "unpacked", s.program())
			if is := builtFor(t, program); is != s.goos+"/"+s.goarch {
				t.Error("the program is for", is)
			}
			if note := text(t, out, "unpacked", "INSTALL.txt"); !strings.HasPrefix(note, "NowSync "+version+" for "+s.name) || !strings.Contains(note, testCommit) {
				t.Error(note)
			}
			if s.goos == runtime.GOOS && s.goarch == runtime.GOARCH {
				if err = os.Chmod(program, 0700); err != nil {
					t.Fatal(err)
				}
				if says, err := exec.Command(program).CombinedOutput(); err != nil || strings.TrimSpace(string(says)) != version+" "+testCommit {
					t.Error(err, string(says))
				}
			}
		})
	}
}

func TestTheSameSourceGivesTheSameZip(t *testing.T) {
	var zips [2]string
	for i := range zips { // each time in another folder
		file, err := pack(small(t), t.TempDir(), systems[0], testCommit)
		if err != nil {
			t.Fatal(err)
		}
		zips[i] = text(t, file)
	}
	if zips[0] != zips[1] {
		t.Fatal("the same source gave two zips")
	}
}

// Settings from go env -w and a go.work file above the source stay out.
func TestGoSettingsOfTheBuilderDoNotCount(t *testing.T) {
	root := small(t)
	write(t, "GOFLAGS=-tags=leak\n", 0600, root, "env")
	t.Setenv("GOENV", filepath.Join(root, "env"))
	write(t, "go 1.27\n\nuse .\n\ngodebug default=go1.21\n", 0600, root, "go.work")
	t.Setenv("GOWORK", filepath.Join(root, "go.work"))
	dir := t.TempDir()
	if err := build(root, dir, systems[0], testCommit); err != nil {
		t.Fatal(err)
	}
	info, err := buildinfo.ReadFile(filepath.Join(dir, systems[0].program()))
	if err != nil {
		t.Fatal(err)
	}
	for _, setting := range info.Settings {
		if setting.Key == "-tags" || setting.Key == "DefaultGODEBUG" {
			t.Error("the program has", setting.Key, setting.Value)
		}
	}
}

func TestOnlyKnownSystems(t *testing.T) {
	if got, err := chosen([]string{"darwin/arm64", "windows/amd64"}); err != nil || len(got) != 2 || got[0].goarch != "arm64" || got[1].goos != "windows" {
		t.Fatal(got, err)
	}
	for _, name := range []string{"windows/arm64", "linux", "plan9/amd64"} {
		if _, err := chosen([]string{name}); err == nil || !strings.Contains(err.Error(), name) || !strings.Contains(err.Error(), "linux/arm64") {
			t.Error(name, err)
		}
	}
}

func TestReleaseChecksumsCoverEveryFile(t *testing.T) {
	root := small(t)
	clients(t, root, version, version)
	write(t, "old", 0600, root, "dist", "nowsync-0.0.1-linux-amd64.zip")
	if err := release(root, testCommit); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(filepath.Join(root, "dist"))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	var sums string
	for _, entry := range entries {
		names = append(names, entry.Name())
		if entry.Name() != "SHA256SUMS" {
			sums += fmt.Sprintf("%x  %s\n", sha256.Sum256([]byte(text(t, root, "dist", entry.Name()))), entry.Name())
		}
	}
	start := "nowsync-" + version + "-"
	want := []string{"SHA256SUMS", start + "aur.zip", start + "darwin-amd64.zip", start + "darwin-arm64.zip", start + "emacs.zip", start + "extension.zip", start + "linux-amd64.zip", start + "linux-arm64.zip", start + "neovim.zip", start + "vscode.vsix", start + "windows-amd64.zip"}
	if !slices.Equal(names, want) {
		t.Fatal(names)
	}
	if got := text(t, root, "dist", "SHA256SUMS"); got != sums {
		t.Fatalf("got\n%swant\n%s", got, sums)
	}
	r, err := zip.OpenReader(filepath.Join(root, "dist", start+"extension.zip"))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if len(r.File) != 2 || r.File[0].Name != "manifest.json" || r.File[1].Name != "worker.js" {
		t.Fatal("a browser store wants the manifest at the top", r.File)
	}
}

func TestAnIncompleteReleaseIsRefused(t *testing.T) {
	for name, x := range map[string]struct{ browser, vscode, says string }{
		"no clients":        {"", "", "clients"},
		"older extension":   {"0.0.1", version, "0.0.1"},
		"older vscode":      {version, "0.0.1", "0.0.1"},
		"an unnumbered one": {version, "", "vsix"},
	} {
		t.Run(name, func(t *testing.T) {
			root := small(t)
			if name != "no clients" {
				clients(t, root, x.browser, x.vscode)
			}
			if err := release(root, testCommit); err == nil || !strings.Contains(err.Error(), x.says) {
				t.Fatal(err)
			}
			if _, err := os.Stat(filepath.Join(root, "dist")); !os.IsNotExist(err) {
				t.Fatal("left files that look like a release", err)
			}
		})
	}
}

// packaging/VERSION is the one place for the version. The clients repeat it,
// because their stores read it from their own files.
func TestEveryPartHasTheSameVersion(t *testing.T) {
	root := ".."
	for _, file := range []string{"clients/browser/public/manifest.json", "clients/vscode/package.json"} {
		var part struct{ Version string }
		if err := json.Unmarshal([]byte(text(t, root, filepath.FromSlash(file))), &part); err != nil {
			t.Fatal(err)
		}
		if part.Version != version {
			t.Errorf("%s has version %q, packaging/VERSION has %q", file, part.Version, version)
		}
	}
	s := system{goos: runtime.GOOS, goarch: runtime.GOARCH}
	dir := t.TempDir()
	if err := build(root, dir, s, testCommit); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command(filepath.Join(dir, s.program()), "version", "--json").Output()
	var program struct{ Version, Commit string }
	if err != nil || json.Unmarshal(out, &program) != nil || program.Version != version || program.Commit != testCommit {
		t.Errorf("the program says %s (%v), packaging/VERSION has %q", out, err, version)
	}
}

func TestTheCommitOfTheSource(t *testing.T) {
	root := small(t)
	if _, err := commitOf(root); err == nil {
		t.Fatal("named a commit without a repository")
	}
	// Use a private index and the tracked files at HEAD. No commit or
	// changes to the checkout are needed to test both clean and dirty states.
	git := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatal(err, string(out))
		}
		return strings.TrimSpace(string(out))
	}
	head := git("rev-parse", "HEAD")
	dir := git("rev-parse", "--absolute-git-dir")
	root = t.TempDir()
	t.Setenv("GIT_DIR", dir)
	t.Setenv("GIT_WORK_TREE", root)
	t.Setenv("GIT_INDEX_FILE", filepath.Join(t.TempDir(), "index"))
	git("read-tree", "HEAD")
	git("checkout-index", "-a")
	if got, err := commitOf(root); err != nil || got != head {
		t.Fatal(got, err)
	}
	write(t, "package main\n", 0600, root, "cmd", "nowsync", "new.go")
	t.Setenv("GIT_CONFIG_COUNT", "1") // Some people hide untracked files.
	t.Setenv("GIT_CONFIG_KEY_0", "status.showUntrackedFiles")
	t.Setenv("GIT_CONFIG_VALUE_0", "no")
	if got, err := commitOf(root); err != nil || got != head+"-dirty" {
		t.Fatal(got, err)
	}
}

// A moved tag must not change the code that runs with our token.
func TestWorkflowActionsPinned(t *testing.T) {
	dir := filepath.Join("..", ".github", "workflows")
	files, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	uses := regexp.MustCompile(`(?i)(?:^|[-{,])\s*["']?uses["']?\s*:\s*`)
	pinned := regexp.MustCompile(`^[^@\s#"']+@[0-9a-fA-F]{40}$`)
	for _, file := range files {
		if ext := filepath.Ext(file.Name()); ext != ".yml" && ext != ".yaml" {
			continue
		}
		for i, line := range strings.Split(text(t, dir, file.Name()), "\n") {
			line = strings.TrimSpace(line)
			if strings.HasPrefix(line, "#") {
				continue
			}
			for _, match := range uses.FindAllStringIndex(line, -1) {
				value, _, _ := strings.Cut(line[match[1]:], "#")
				if !pinned.MatchString(strings.Trim(strings.TrimSpace(value), `"'`)) {
					t.Errorf("%s:%d: pin action to a full commit SHA", file.Name(), i+1)
				}
			}
		}
	}
}

// The workflow may prepare a release. Only a person may publish it.
func TestTheWorkflowOnlyDrafts(t *testing.T) {
	workflow := text(t, "..", ".github", "workflows", "release.yml")
	if strings.Count(workflow, "gh release") != 1 || strings.Count(workflow, "gh release create \"$GITHUB_REF_NAME\" --draft ") != 1 {
		t.Error("the only release command must create a draft")
	}
	if strings.Count(workflow, ": write") != 1 {
		t.Error("only the draft may write")
	}
	for _, words := range []string{"vsce publish", "npm publish", "pull_request", "secrets."} {
		if strings.Contains(workflow, words) {
			t.Error("the workflow holds", words)
		}
	}
}

func TestNamedPackageCommand(t *testing.T) {
	root := small(t)
	if err := run(root, testCommit, []string{"linux/arm64"}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "nowsync-"+version+"-linux-arm64.zip")); err != nil {
		t.Fatal(err)
	}
}

func TestAReleaseHoldsOnlyTheCommit(t *testing.T) {
	root := small(t)
	clients(t, root, version, version)
	if err := run(root, testCommit+"-dirty", []string{"release"}); err == nil || !strings.Contains(err.Error(), "commit") {
		t.Error("released changes that are in no commit", err)
	}
	// Git ignores this file, so the checkout still looks clean.
	write(t, ".env*\n", 0600, root, ".gitignore")
	write(t, "private", 0600, root, "clients", "browser", "public", ".env.local")
	write(t, "", 0600, root, "clients", "vscode", "node_modules", "tool", "src", "tool.ts")
	if err := run(root, testCommit, []string{"release"}); err == nil || !strings.Contains(err.Error(), ".env.local") || strings.Contains(err.Error(), "node_modules") {
		t.Error("released an ignored file", err)
	}
	if _, err := os.Stat(filepath.Join(root, "dist")); !os.IsNotExist(err) {
		t.Error("left files that look like a release", err)
	}
}

func TestAReleaseBuildsTheClientsAgain(t *testing.T) {
	root := t.TempDir()
	for _, client := range []string{"browser", "vscode"} {
		write(t, `{"scripts":{"build":"node make.js build","package":"node make.js package"}}`, 0600, root, "clients", client, "package.json")
		write(t, "const fs = require('fs')\nfs.mkdirSync('dist')\nfs.writeFileSync('dist/made', process.argv[2])\n", 0600, root, "clients", client, "make.js")
		write(t, "old", 0600, root, "clients", client, "dist", "removed.js")
	}
	write(t, "old", 0600, root, "clients", "vscode", "nowsync.vsix")
	for _, client := range []string{"browser", "vscode"} {
		if err := buildClients(root); err == nil || !strings.Contains(err.Error(), "npm ci") || !strings.Contains(err.Error(), client) {
			t.Fatal(client, err)
		}
		if text(t, root, "clients", "browser", "dist", "removed.js") != "old" {
			t.Fatal("removed a build that it cannot replace")
		}
		if err := os.Mkdir(filepath.Join(root, "clients", client, "node_modules"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := exec.LookPath("npm"); err != nil {
		t.Skip("npm is not on PATH")
	}
	if err := buildClients(root); err != nil {
		t.Fatal(err)
	}
	for client, script := range map[string]string{"browser": "build", "vscode": "package"} {
		if got := text(t, root, "clients", client, "dist", "made"); got != script {
			t.Error(client, got)
		}
		if _, err := os.Stat(filepath.Join(root, "clients", client, "dist", "removed.js")); !os.IsNotExist(err) {
			t.Error("kept an old file of", client, err)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "clients", "vscode", "nowsync.vsix")); !os.IsNotExist(err) {
		t.Error("kept the old package", err)
	}
}

func TestAllZipsWithoutVSIX(t *testing.T) {
	root := small(t)
	write(t, `{"version":"`+version+`"}`, 0600, root, "clients", "browser", "dist", "manifest.json")
	sources(t, root)
	if err := run(root, testCommit, []string{"all"}); err != nil {
		t.Fatal(err)
	}
	sums := text(t, root, "dist", "SHA256SUMS")
	if strings.Count(sums, ".zip\n") != 8 || !strings.Contains(sums, "-emacs.zip") || !strings.Contains(sums, "-extension.zip") || !strings.Contains(sums, "-neovim.zip") {
		t.Fatal(sums)
	}
	for _, s := range systems {
		z, err := zip.OpenReader(filepath.Join(root, "dist", "nowsync-"+version+"-"+s.goos+"-"+s.goarch+".zip"))
		if err != nil {
			t.Fatal(err)
		}
		defer z.Close()
		var names []string
		for _, f := range z.File {
			names = append(names, f.Name)
			want := os.FileMode(0644)
			if f.Name == s.program() {
				want = 0755
			}
			if f.Mode() != want {
				t.Error(f.Name, f.Mode())
			}
		}
		if !slices.Equal(names, []string{"INSTALL.txt", "LICENSE", "THIRD-PARTY-NOTICES.txt", "docs/PRIVACY.md", "docs/TROUBLESHOOTING.md", "docs/USER_GUIDE.md", "extension/manifest.json", s.program(), "SHA256SUMS"}) {
			t.Error(names)
		}
	}
}

func TestEditorClientsWithoutTheirTests(t *testing.T) {
	root := small(t)
	clients(t, root, version, version)
	if err := release(root, testCommit); err != nil {
		t.Fatal(err)
	}
	if names, _ := zipped(t, root, "neovim.zip"); !slices.Equal(names, []string{"README.md", "doc/help.txt", "lua/client/init.lua", "plugin/client.lua"}) {
		t.Fatal(names)
	}
	if names, _ := zipped(t, root, "emacs.zip"); !slices.Equal(names, []string{"README.md", "nowsync.el"}) {
		t.Fatal(names)
	}
	for _, editor := range []string{"emacs", "neovim"} {
		if err := os.RemoveAll(filepath.Join(root, "clients", editor)); err != nil {
			t.Fatal(err)
		}
		if err := release(root, testCommit); err == nil {
			t.Fatal("a release without the client for", editor)
		}
	}
}

// The package names files of this release only, each with its own checksum.
func TestArchPackageNamesThisRelease(t *testing.T) {
	root := small(t)
	clients(t, root, version, version)
	if err := release(root, testCommit); err != nil {
		t.Fatal(err)
	}
	names, texts := zipped(t, root, "aur.zip")
	if !slices.Equal(names, []string{"PKGBUILD", "nowsync-bin.install"}) {
		t.Fatal(names)
	}
	pkgbuild := texts["PKGBUILD"]
	if strings.Contains(pkgbuild, "@") || !strings.Contains(pkgbuild, "\npkgver="+version+"\n") {
		t.Error(pkgbuild)
	}
	// Makepkg pairs a file with the checksum at the same position.
	list := func(variable string) []string {
		found := regexp.MustCompile(`(?m)^` + variable + `=\(([^)]*)\)$`).FindStringSubmatch(pkgbuild)
		if found == nil {
			t.Fatal("no", variable)
		}
		return strings.Fields(strings.NewReplacer(`"`, "", "'", "").Replace(found[1]))
	}
	for suffix, files := range map[string][]string{"": {"neovim.zip", "emacs.zip", "vscode.vsix"}, "_x86_64": {"linux-amd64.zip"}, "_aarch64": {"linux-arm64.zip"}} {
		var sources, sums []string
		for _, file := range files {
			sources = append(sources, "$_files/nowsync-$pkgver-"+file)
			sums = append(sums, fmt.Sprintf("%x", sha256.Sum256([]byte(text(t, root, "dist", "nowsync-"+version+"-"+file)))))
		}
		if got := list("source" + suffix); !slices.Equal(got, sources) {
			t.Error("source"+suffix, "names", got)
		}
		if got := list("sha256sums" + suffix); !slices.Equal(got, sums) {
			t.Error("sha256sums"+suffix, "does not fit the files of source"+suffix)
		}
	}
	for _, line := range []string{"\ninstall=nowsync-bin.install\n", "\n  install -Dm755 program/nowsync \"$pkgdir/usr/bin/nowsync\"\n"} {
		if !strings.Contains(pkgbuild, line) {
			t.Error("PKGBUILD lacks", strings.TrimSpace(line))
		}
	}
	// It is the first file that a person opens, and nothing can be downloaded.
	top, _, _ := strings.Cut(pkgbuild, "\npkgname=")
	for _, words := range []string{"makepkg -si", "not public", "cannot download", "neovim.zip", "emacs.zip", "vscode.vsix", "linux-amd64.zip", "linux-arm64.zip"} {
		if !strings.Contains(top, words) {
			t.Error("the top of PKGBUILD does not mention", words)
		}
	}
}

// Another copy can come first on PATH, so every step names the packaged one.
func TestArchStepsStartThePackagedProgram(t *testing.T) {
	steps := text(t, "aur", "nowsync-bin.install")
	guide := text(t, "..", "docs", "USER_GUIDE.md")
	_, guide, _ = strings.Cut(guide, "\n### Arch Linux\n")
	guide, _, _ = strings.Cut(guide, "\n### ")
	for name, words := range map[string]string{"nowsync-bin.install": steps, "USER_GUIDE.md": guide} {
		for _, orders := range [][2]string{{"/usr/bin/nowsync uninstall", "/usr/bin/nowsync host install"}, {"/usr/bin/nowsync stop", "/usr/bin/nowsync host remove --browser all"}} {
			first := strings.Index(words, orders[0])
			if first < 0 || strings.LastIndex(words, orders[1]) < first {
				t.Error(name, "does not ask for", orders[0], "and then", orders[1])
			}
		}
		if plain := regexp.MustCompile(`(?m)(^|[^/\w-])nowsync (uninstall|stop|doctor|host \w+)`).FindString(words); plain != "" {
			t.Errorf("%s has a step that can start another program: %q", name, plain)
		}
	}
	_, removal, _ := strings.Cut(steps, "pre_remove()")
	if !strings.Contains(removal, "/usr/bin/nowsync stop") || !strings.Contains(removal, "/usr/bin/nowsync host remove --browser all") {
		t.Error("removal leaves the service or the registrations", removal)
	}
}

func TestArchPackageBuilds(t *testing.T) {
	if _, err := exec.LookPath("makepkg"); err != nil {
		t.Skip("makepkg is not on PATH")
	}
	if os.Geteuid() == 0 {
		t.Skip("makepkg refuses to run as root")
	}
	root := small(t)
	clients(t, root, version, version)
	if err := release(root, testCommit); err != nil {
		t.Fatal(err)
	}
	for _, machine := range []string{"x86_64", "aarch64"} {
		dir := t.TempDir()
		if err := os.CopyFS(dir, os.DirFS(filepath.Join(root, "dist"))); err != nil {
			t.Fatal(err)
		}
		z, err := zip.OpenReader(filepath.Join(dir, "nowsync-"+version+"-aur.zip"))
		if err != nil {
			t.Fatal(err)
		}
		err = os.CopyFS(dir, z)
		z.Close()
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command("makepkg", "--nodeps")
		cmd.Dir = dir
		// Settings and folders of this user stay out of it.
		cmd.Env = append(os.Environ(), "CARCH="+machine, "PKGEXT=.pkg.tar", "HOME="+dir, "XDG_CONFIG_HOME="+dir, "PKGDEST="+dir, "SRCDEST="+dir, "BUILDDIR="+dir)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatal(machine, err, string(out))
		}
		out, err := exec.Command("bsdtar", "-tf", filepath.Join(dir, "nowsync-bin-"+version+"-1-"+machine+".pkg.tar")).Output()
		if err != nil {
			t.Fatal(machine, err)
		}
		var names []string
		for _, name := range strings.Fields(string(out)) {
			if !strings.HasSuffix(name, "/") {
				names = append(names, name)
			}
		}
		slices.Sort(names)
		want := []string{".BUILDINFO", ".INSTALL", ".MTREE", ".PKGINFO", "usr/bin/nowsync",
			"usr/share/doc/nowsync-bin/PRIVACY.md", "usr/share/doc/nowsync-bin/TROUBLESHOOTING.md", "usr/share/doc/nowsync-bin/USER_GUIDE.md",
			"usr/share/licenses/nowsync-bin/LICENSE", "usr/share/licenses/nowsync-bin/THIRD-PARTY-NOTICES.txt",
			"usr/share/nowsync/emacs/README.md", "usr/share/nowsync/emacs/nowsync.el",
			"usr/share/nowsync/extension/manifest.json", "usr/share/nowsync/extension/worker.js",
			"usr/share/nowsync/neovim/README.md", "usr/share/nowsync/neovim/doc/help.txt", "usr/share/nowsync/neovim/lua/client/init.lua", "usr/share/nowsync/neovim/plugin/client.lua",
			"usr/share/nowsync/nowsync.vsix"}
		if !slices.Equal(names, want) {
			t.Error(machine, names)
		}
	}
}

func TestReleaseNormalizesVSIX(t *testing.T) {
	root := small(t)
	clients(t, root, version, version)
	if err := release(root, testCommit); err != nil {
		t.Fatal(err)
	}
	z, err := zip.OpenReader(filepath.Join(root, "dist", "nowsync-"+version+"-vscode.vsix"))
	if err != nil {
		t.Fatal(err)
	}
	defer z.Close()
	if f := z.File[0]; f.Modified.Year() != 1980 || f.Mode() != 0644 {
		t.Error(f.Modified, f.Mode())
	}
}

func TestKeepUnrelatedOutput(t *testing.T) {
	root := small(t)
	clients(t, root, version, version)
	write(t, "keep", 0600, root, "dist", "notes")
	if err := release(root, testCommit); err == nil {
		t.Fatal("replaced unrelated files")
	}
	if text(t, root, "dist", "notes") != "keep" {
		t.Fatal("lost notes")
	}
}
