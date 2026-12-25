package main

import (
	"archive/zip"
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

//go:embed VERSION
var versionFile string

// version is the version of everything in a release.
var version = strings.TrimSpace(versionFile)

type system struct{ goos, goarch, name string }

// systems have a package. For others there are no tests.
var systems = []system{
	{"windows", "amd64", "Windows x64"},
	{"linux", "amd64", "Linux x64"},
	{"linux", "arm64", "Linux arm64"},
	{"darwin", "arm64", "macOS on Apple silicon (arm64)"},
	{"darwin", "amd64", "macOS on Intel (x64)"},
}

func (s system) program() string {
	if s.goos == "windows" {
		return "nowsync.exe"
	}
	return "nowsync"
}

// chosen finds systems by names such as linux/arm64.
func chosen(names []string) ([]system, error) {
	var known []string
	for _, s := range systems {
		known = append(known, s.goos+"/"+s.goarch)
	}
	var list []system
	for _, name := range names {
		i := slices.Index(known, name)
		if i < 0 {
			return nil, fmt.Errorf("there is no package for %s; choose from %s", name, strings.Join(known, " "))
		}
		list = append(list, systems[i])
	}
	return list, nil
}

// commitOf names the commit in root, and says when the files there are not that commit.
func commitOf(root string) (string, error) {
	git := func(args ...string) (string, error) {
		cmd := exec.Command("git", args...)
		cmd.Dir = root
		out, err := cmd.Output()
		if err != nil {
			return "", errors.New("cannot read the commit; build in a git checkout")
		}
		return string(out), nil
	}
	out, err := git("rev-parse", "--show-prefix", "HEAD")
	if err != nil {
		return "", err
	}
	// The first line is empty in the top folder. Elsewhere HEAD belongs to a
	// repository around this source, not to the source.
	prefix, commit, _ := strings.Cut(out, "\n")
	if prefix != "" {
		return "", errors.New("run this in the top folder of the repository")
	}
	commit = strings.TrimSpace(commit)
	changes, err := git("status", "--porcelain")
	if err != nil {
		return "", err
	}
	if changes != "" {
		commit += "-dirty"
	}
	return commit, nil
}

// build makes the program for s in dir. Settings and paths of the computer that
// builds stay out of it, so the same source and Go version give the same bytes.
func build(root, dir string, s system, commit string) error {
	cmd := exec.Command("go", "build", "-trimpath", "-buildvcs=false",
		"-ldflags", "-X main.version="+version+" -X main.commit="+commit,
		"-o", filepath.Join(dir, s.program()), "./cmd/nowsync")
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "GOOS="+s.goos, "GOARCH="+s.goarch, "CGO_ENABLED=0", "GOFLAGS=", "GOEXPERIMENT=", "GOAMD64=v1", "GOARM64=v8.0")
	cmd.Stdout, cmd.Stderr = os.Stderr, os.Stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("cannot build for %s: %w", s.name, err)
	}
	return nil
}

// pack makes the zip for s in the folder out and returns its path.
func pack(root, out string, s system, commit string) (string, error) {
	dir, err := os.MkdirTemp("", "nowsync-pack")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	if err = build(root, dir, s, commit); err != nil {
		return "", err
	}
	title := fmt.Sprintf("NowSync %s for %s\nCommit %s\n", version, s.name, commit)
	names, err := assemble(dir, filepath.Join(root, "clients", "browser", "dist"), title)
	if err != nil {
		return "", err
	}
	file := filepath.Join(out, fmt.Sprintf("nowsync-%s-%s-%s.zip", version, s.goos, s.goarch))
	return file, writeZip(file, dir, names)
}

// release fills dist with everything that a release offers, or leaves no dist.
func release(root, commit string) (err error) {
	extension := filepath.Join(root, "clients", "browser", "dist")
	if err = checkExtension(extension); err != nil {
		return err
	}
	vsix := filepath.Join(root, "clients", "vscode", "nowsync.vsix")
	client, err := os.ReadFile(vsix)
	if err != nil {
		return fmt.Errorf("%s is missing; run npm run package in clients/vscode", vsix)
	}
	z, err := zip.NewReader(bytes.NewReader(client), int64(len(client)))
	if err == nil {
		err = checkVSIX(z)
	}
	if err != nil {
		return fmt.Errorf("%s: %w", vsix, err)
	}
	return allZips(root, commit, z)
}

func allZips(root, commit string, client *zip.Reader) (err error) {
	extension := filepath.Join(root, "clients", "browser", "dist")
	if err = checkExtension(extension); err != nil {
		return err
	}
	dist := filepath.Join(root, "dist")
	entries, err := os.ReadDir(dist)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if !entry.Type().IsRegular() || (name != "SHA256SUMS" && !(strings.HasPrefix(name, "nowsync-") && (strings.HasSuffix(name, ".zip") || strings.HasSuffix(name, ".vsix")))) {
			return fmt.Errorf("move unrelated file %s out of dist before building", name)
		}
	}
	if err = os.RemoveAll(dist); err != nil {
		return err
	}
	defer func() {
		if err != nil {
			os.RemoveAll(dist)
		}
	}()
	if err = os.Mkdir(dist, 0755); err != nil {
		return err
	}
	for _, s := range systems {
		if _, err = pack(root, dist, s, commit); err != nil {
			return err
		}
	}
	start := filepath.Join(dist, "nowsync-"+version+"-")
	if client != nil {
		// vsce includes local file times and permissions.
		var entries []string
		for _, f := range client.File {
			if !f.FileInfo().IsDir() {
				entries = append(entries, f.Name)
			}
		}
		slices.Sort(entries)
		if err = archive(start+"vscode.vsix", client, entries); err != nil {
			return err
		}
	}
	names, _, err := checksums(extension)
	if err != nil {
		return err
	}
	if err = writeZip(start+"extension.zip", extension, names); err != nil {
		return err
	}
	_, sums, err := checksums(dist)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dist, "SHA256SUMS"), []byte(sums), 0644)
}

// checkExtension refuses a build that is unfinished or was left by another version.
func checkExtension(dist string) error {
	b, err := os.ReadFile(filepath.Join(dist, "manifest.json"))
	if err != nil {
		return fmt.Errorf("%s has no manifest.json; build the extension again", dist)
	}
	if err = checkVersion(b); err != nil {
		return fmt.Errorf("the extension in %s: %w", dist, err)
	}
	return nil
}

func checkVSIX(z *zip.Reader) error {
	b, err := fs.ReadFile(z, "extension/package.json")
	if err != nil {
		return err
	}
	return checkVersion(b)
}

func checkVersion(manifest []byte) error {
	var part struct{ Version string }
	if err := json.Unmarshal(manifest, &part); err != nil {
		return err
	}
	if part.Version != version {
		return fmt.Errorf("it has version %q and packaging/VERSION has %q; build it again", part.Version, version)
	}
	return nil
}
