// Command pack builds nowsync for this computer and puts it in an unsigned zip,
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
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

//go:embed INSTALL.txt
var installText string

func main() {
	root, err := os.Getwd()
	if err != nil {
		fail(err)
	}
	name := "nowsync"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	dir, err := os.MkdirTemp("", "nowsync-pack")
	if err != nil {
		fail(err)
	}
	defer os.RemoveAll(dir)
	cmd := exec.Command("go", "build", "-o", filepath.Join(dir, name), "./cmd/nowsync")
	cmd.Dir = root
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err = cmd.Run(); err != nil {
		fail(err)
	}
	names, err := assemble(dir, filepath.Join(root, "clients", "browser", "dist"))
	if err != nil {
		fail(err)
	}
	out := filepath.Join(root, fmt.Sprintf("nowsync-%s-%s.zip", runtime.GOOS, runtime.GOARCH))
	if err = writeZip(out, dir, names); err != nil {
		fail(err)
	}
	fmt.Println(out)
}

// assemble puts everything beside the program in dir and returns what to pack.
func assemble(dir, dist string) ([]string, error) {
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
	if err := os.WriteFile(filepath.Join(dir, "INSTALL.txt"), []byte(installText), 0644); err != nil {
		return nil, err
	}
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
	if err != nil {
		return nil, err
	}
	return append(names, "SHA256SUMS"), os.WriteFile(filepath.Join(dir, "SHA256SUMS"), []byte(sums.String()), 0644)
}

// writeZip stores files of dir. Names have forward slashes.
func writeZip(out, dir string, names []string) error {
	f, err := os.Create(out)
	if err != nil {
		return err
	}
	defer f.Close()
	z := zip.NewWriter(f)
	for _, name := range names {
		path := filepath.Join(dir, filepath.FromSlash(name))
		info, err := os.Stat(path)
		if err != nil {
			return err
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		header, err := zip.FileInfoHeader(info)
		if err != nil {
			return err
		}
		header.Name = name
		header.Method = zip.Deflate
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
