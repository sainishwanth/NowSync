// Command pack builds nowsync for the named systems or this computer and puts it in an unsigned zip,
// with the browser extension when clients/browser/dist was built before.
// Nothing is signed. The person who receives the zip still has to trust the build.
package main

import (
	"archive/zip"
	"crypto/sha256"
	_ "embed"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

//go:embed INSTALL.txt
var installText string

// notices holds the licences of the code that is linked into the program.
//
//go:embed THIRD-PARTY-NOTICES.txt
var notices string

// guideNames are the documents that a user needs without the repository.
var guideNames = []string{"PRIVACY.md", "TROUBLESHOOTING.md", "USER_GUIDE.md"}

func main() {
	root, err := os.Getwd()
	if err != nil {
		fail(err)
	}
	commit, err := commitOf(root)
	if err != nil {
		fail(err)
	}
	if err = run(root, commit, os.Args[1:]); err != nil {
		fail(err)
	}
}

func run(root, commit string, args []string) error {
	if len(args) == 1 && args[0] == "release" {
		if err := checkClean(root, commit); err != nil {
			return err
		}
		if err := buildClients(root); err != nil {
			return err
		}
		return release(root, commit)
	}
	if len(args) == 1 && args[0] == "all" {
		return allZips(root, commit, nil)
	}
	if len(args) == 0 {
		args = []string{runtime.GOOS + "/" + runtime.GOARCH}
	}
	list, err := chosen(args)
	if err != nil {
		return err
	}
	for _, s := range list {
		file, err := pack(root, root, s, commit)
		if err != nil {
			return err
		}
		fmt.Println(file)
	}
	return nil
}

// assemble puts everything beside the program in dir and returns what to pack.
func assemble(dir, root, title string) ([]string, error) {
	dist := filepath.Join(root, "clients", "browser", "dist")
	if _, err := os.Stat(dist); err == nil {
		if _, err = os.Stat(filepath.Join(dist, "manifest.json")); err != nil {
			return nil, fmt.Errorf("%s has no manifest.json; build the extension again", dist)
		}
		if err = os.CopyFS(filepath.Join(dir, "extension"), os.DirFS(dist)); err != nil {
			return nil, err
		}
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	files := map[string]string{
		"INSTALL.txt":             title + strings.ReplaceAll(installText, "@VERSION@", version),
		"THIRD-PARTY-NOTICES.txt": notices,
	}
	license, err := os.ReadFile(filepath.Join(root, "LICENSE"))
	if err != nil {
		return nil, err
	}
	files["LICENSE"] = string(license)
	for _, name := range guideNames {
		b, err := os.ReadFile(filepath.Join(root, "docs", name))
		if err != nil {
			return nil, err
		}
		files["docs/"+name] = string(b)
	}
	if err := os.Mkdir(filepath.Join(dir, "docs"), 0755); err != nil {
		return nil, err
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0644); err != nil {
			return nil, err
		}
	}
	names, sums, err := checksums(dir)
	if err != nil {
		return nil, err
	}
	return append(names, "SHA256SUMS"), os.WriteFile(filepath.Join(dir, "SHA256SUMS"), []byte(sums), 0644)
}

func checksums(dir string) ([]string, string, error) {
	var names []string
	var sums strings.Builder
	files := os.DirFS(dir)
	err := fs.WalkDir(files, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := fs.ReadFile(files, name)
		if err != nil {
			return err
		}
		names = append(names, name)
		fmt.Fprintf(&sums, "%x  %s\n", sha256.Sum256(b), name)
		return nil
	})
	return names, sums.String(), err
}

// writeZip stores files of dir. Names have forward slashes.
func writeZip(out, dir string, names []string) error {
	return archive(out, os.DirFS(dir), names)
}

func archive(out string, files fs.FS, names []string) error {
	f, err := os.Create(out)
	if err != nil {
		return err
	}
	defer f.Close()
	z := zip.NewWriter(f)
	for _, name := range names {
		b, err := fs.ReadFile(files, name)
		if err != nil {
			return err
		}
		// The time and mode on this disk depend on who builds, and Windows has no
		// executable mode. 1980 is the first year that a zip can hold.
		header := &zip.FileHeader{Name: name, Method: zip.Deflate, Modified: time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC)}
		header.SetMode(0644)
		if name == "nowsync" || name == "nowsync.exe" {
			header.SetMode(0755)
		}
		w, err := z.CreateHeader(header)
		if err != nil {
			return err
		}
		if _, err = w.Write(b); err != nil {
			return err
		}
	}
	return z.Close()
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, err)
	os.Exit(1)
}
