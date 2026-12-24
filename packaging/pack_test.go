package main

import (
	"archive/zip"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestZipContainsTheNamedFiles(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "nowsync"), []byte("bin"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "INSTALL.txt"), []byte("note"), 0644); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(dir, "out.zip")
	if err := writeZip(out, dir, []string{"nowsync", "INSTALL.txt"}); err != nil {
		t.Fatal(err)
	}
	r, err := zip.OpenReader(out)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	got := map[string]bool{}
	for _, f := range r.File {
		got[f.Name] = true
	}
	if !got["nowsync"] || !got["INSTALL.txt"] || len(got) != 2 {
		t.Fatal(got)
	}
	var mode os.FileMode
	for _, f := range r.File {
		if f.Name == "nowsync" {
			mode = f.Mode()
		}
	}
	if runtime.GOOS != "windows" && mode&0111 == 0 {
		t.Fatalf("program is not executable: %v", mode)
	}
}
