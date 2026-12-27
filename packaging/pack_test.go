package main

import (
	"archive/zip"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

func write(t *testing.T, text string, mode os.FileMode, path ...string) {
	t.Helper()
	file := filepath.Join(path...)
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(text), mode); err != nil {
		t.Fatal(err)
	}
}

// guides adds the documents that go into a zip, and one that does not.
func guides(t *testing.T, root string) {
	t.Helper()
	write(t, "own licence", 0600, root, "LICENSE")
	for _, name := range []string{"USER_GUIDE.md", "TROUBLESHOOTING.md", "PRIVACY.md", "RELEASING.md"} {
		write(t, name, 0600, root, "docs", name)
	}
}

// packed zips a program with the files of root, and returns the content by name.
func packed(t *testing.T, root string) (names []string, content map[string]string, modes map[string]os.FileMode) {
	t.Helper()
	guides(t, root)
	dir := t.TempDir()
	write(t, "bin", 0600, dir, "nowsync")
	names, err := assemble(dir, root, "")
	if err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(t.TempDir(), "out.zip")
	if err = writeZip(out, dir, names); err != nil {
		t.Fatal(err)
	}
	r, err := zip.OpenReader(out)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	names, content, modes = nil, map[string]string{}, map[string]os.FileMode{}
	for _, f := range r.File {
		in, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, err := io.ReadAll(in)
		in.Close()
		if err != nil {
			t.Fatal(err)
		}
		names = append(names, f.Name)
		content[f.Name], modes[f.Name] = string(b), f.Mode()
	}
	slices.Sort(names)
	return names, content, modes
}

func TestZipWithoutAnExtension(t *testing.T) {
	names, content, modes := packed(t, t.TempDir())
	if !slices.Equal(names, []string{"INSTALL.txt", "LICENSE", "SHA256SUMS", "THIRD-PARTY-NOTICES.txt", "docs/PRIVACY.md", "docs/TROUBLESHOOTING.md", "docs/USER_GUIDE.md", "nowsync"}) {
		t.Fatal(names)
	}
	if content["THIRD-PARTY-NOTICES.txt"] != notices || content["docs/USER_GUIDE.md"] != "USER_GUIDE.md" {
		t.Error("wrong notices or guide")
	}
	// Also when Windows, which has no such modes, makes the zip.
	for name, mode := range modes {
		want := os.FileMode(0644)
		if name == "nowsync" {
			want = 0755
		}
		if mode != want {
			t.Errorf("%s has mode %v, want %v", name, mode, want)
		}
	}
	for _, words := range []string{"not signed", "nowsync install", "--repair", "--rollback", "nowsync uninstall", "SHA256SUMS", "docs/USER_GUIDE.md", "THIRD-PARTY-NOTICES.txt", "Copy nowsync-" + version + "-vscode.vsix into this folder", "code --install-extension nowsync-" + version + "-vscode.vsix"} {
		if !strings.Contains(content["INSTALL.txt"], words) {
			t.Error("INSTALL.txt does not mention", words)
		}
	}
	for _, mark := range []string{"<version>", "@VERSION@"} {
		if strings.Contains(content["INSTALL.txt"], mark) {
			t.Error("INSTALL.txt leaves the reader to replace", mark)
		}
	}
}

// A guide in a zip has only the other guides beside it.
func TestGuidesDoNotLeadOutOfTheZip(t *testing.T) {
	link := regexp.MustCompile(`\]\(([^)#]+)`)
	for _, name := range guideNames {
		guide := text(t, "..", "docs", name)
		for _, match := range link.FindAllStringSubmatch(guide, -1) {
			if !strings.HasPrefix(match[1], "https://") && !slices.Contains(guideNames, match[1]) {
				t.Errorf("%s links to %s, which is not in the zip", name, match[1])
			}
		}
		if strings.Contains(strings.ToLower(guide), "this tree") {
			t.Error(name, "speaks of a source tree that its reader does not have")
		}
	}
}

// Their licences ask for the text to go with the program.
func TestNoticesCoverTheProgram(t *testing.T) {
	plain := func(s string) string { return strings.ReplaceAll(s, "\r\n", "\n") }
	all := plain(notices)
	if !strings.Contains(all, "\nGo 1.27: LICENSE\n\nCopyright 2009 The Go Authors.\n") {
		t.Error("no licence of Go")
	}
	seen := map[string]bool{}
	for _, s := range systems {
		cmd := exec.Command("go", "list", "-deps", "-f", "{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}}\t{{.Dir}}{{end}}{{end}}", "./cmd/nowsync")
		cmd.Dir = ".."
		cmd.Env = environment(s)
		out, err := cmd.Output()
		if err != nil {
			t.Fatal(s.name, err)
		}
		for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
			module, dir, _ := strings.Cut(strings.TrimSpace(line), "\t")
			if module == "" || seen[module] {
				continue
			}
			seen[module] = true
			var files []string
			for _, pattern := range []string{"LICENSE*", "COPYING*", "NOTICE*"} {
				found, _ := filepath.Glob(filepath.Join(dir, pattern))
				files = append(files, found...)
			}
			if len(files) == 0 {
				t.Error(module, "has no licence file")
			}
			for _, file := range files {
				if !strings.Contains(all, "\n"+module+": "+filepath.Base(file)+"\n\n"+strings.TrimSpace(plain(text(t, file)))+"\n") {
					t.Error("THIRD-PARTY-NOTICES.txt lacks", module, filepath.Base(file))
				}
			}
		}
	}
	if len(seen) == 0 {
		t.Error("found no modules")
	}
}

func TestTheTimeOfAFileDoesNotChangeTheZip(t *testing.T) {
	dir := t.TempDir()
	write(t, "bin", 0600, dir, "nowsync")
	var zips [2]string
	for i := range zips {
		at := time.Date(2026, 1, 1+i, 0, 0, 0, 0, time.UTC)
		if err := os.Chtimes(filepath.Join(dir, "nowsync"), at, at); err != nil {
			t.Fatal(err)
		}
		out := filepath.Join(t.TempDir(), "out.zip")
		if err := writeZip(out, dir, []string{"nowsync"}); err != nil {
			t.Fatal(err)
		}
		b, err := os.ReadFile(out)
		if err != nil {
			t.Fatal(err)
		}
		zips[i] = string(b)
	}
	if zips[0] != zips[1] {
		t.Fatal("the same content gave two zips")
	}
}

func TestZipWithTheExtension(t *testing.T) {
	root := t.TempDir()
	dist := filepath.Join(root, "clients", "browser", "dist")
	write(t, "{}", 0644, dist, "manifest.json")
	write(t, "code", 0644, dist, "lib", "worker.js")
	names, content, _ := packed(t, root)
	if !slices.Equal(names, []string{"INSTALL.txt", "LICENSE", "SHA256SUMS", "THIRD-PARTY-NOTICES.txt", "docs/PRIVACY.md", "docs/TROUBLESHOOTING.md", "docs/USER_GUIDE.md", "extension/lib/worker.js", "extension/manifest.json", "nowsync"}) {
		t.Fatal(names)
	}
	var sums string
	for _, name := range names {
		if name != "SHA256SUMS" {
			sums += fmt.Sprintf("%x  %s\n", sha256.Sum256([]byte(content[name])), name)
		}
	}
	if content["SHA256SUMS"] != sums {
		t.Fatalf("got\n%swant\n%s", content["SHA256SUMS"], sums)
	}
}

func TestAnUnfinishedExtensionIsNotPacked(t *testing.T) {
	dir, root := t.TempDir(), t.TempDir()
	write(t, "code", 0644, root, "clients", "browser", "dist", "worker.js")
	if _, err := assemble(dir, root, ""); err == nil || !strings.Contains(err.Error(), "manifest.json") {
		t.Fatal(err)
	}
}

// Each client is handed out on its own, so each one needs the licence.
func TestClientsHoldTheLicense(t *testing.T) {
	want := text(t, "..", "LICENSE")
	for _, dir := range []string{"neovim", "emacs", "vscode", "browser/public"} {
		if text(t, "..", "clients", filepath.FromSlash(dir), "LICENSE") != want {
			t.Error(dir, "has another licence")
		}
	}
}
