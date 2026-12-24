// Command pack builds nowsync for this computer and puts it in an unsigned zip.
// There is no signature, installer, or auto-update. The person who receives the
// zip still has to trust the build.
package main

import (
	"archive/zip"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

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
	bin := filepath.Join(dir, name)
	cmd := exec.Command("go", "build", "-o", bin, "./cmd/nowsync")
	cmd.Dir = root
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err = cmd.Run(); err != nil {
		fail(err)
	}
	note := filepath.Join(dir, "INSTALL.txt")
	if err = os.WriteFile(note, []byte(installText), 0644); err != nil {
		fail(err)
	}
	out := filepath.Join(root, fmt.Sprintf("nowsync-%s-%s.zip", runtime.GOOS, runtime.GOARCH))
	if err = writeZip(out, dir, []string{name, "INSTALL.txt"}); err != nil {
		fail(err)
	}
	fmt.Println(out)
}

func writeZip(out, dir string, names []string) error {
	f, err := os.Create(out)
	if err != nil {
		return err
	}
	defer f.Close()
	z := zip.NewWriter(f)
	for _, name := range names {
		path := filepath.Join(dir, name)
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

const installText = `NowSync unsigned build

This zip is not signed. Check it before you run it.

1. Put the nowsync program somewhere on your PATH.
2. Build is not included for the browser extension. Build that from the
   repository with: cd clients/browser && npm ci && npm run build
3. Load clients/browser/dist as an unpacked extension.
4. nowsync host install --browser chrome --extension-id fkkjlbnipecgbggiglbjmjhidjjemmgp
5. nowsync doctor

Pushing stays off until: nowsync push enable <origin>
`
