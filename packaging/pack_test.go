package main

import (
	"archive/zip"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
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

// packed zips a program and an extension folder, and returns the content by name.
func packed(t *testing.T, dist string) (names []string, content map[string]string, modes map[string]os.FileMode) {
	t.Helper()
	dir := t.TempDir()
	write(t, "bin", 0600, dir, "nowsync")
	names, err := assemble(dir, dist, "")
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
	names, content, modes := packed(t, filepath.Join(t.TempDir(), "dist"))
	if !slices.Equal(names, []string{"INSTALL.txt", "SHA256SUMS", "nowsync"}) {
		t.Fatal(names)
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
	for _, words := range []string{"not signed", "nowsync install", "--repair", "--rollback", "nowsync uninstall", "SHA256SUMS"} {
		if !strings.Contains(content["INSTALL.txt"], words) {
			t.Error("INSTALL.txt does not mention", words)
		}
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
	dist := filepath.Join(t.TempDir(), "dist")
	write(t, "{}", 0644, dist, "manifest.json")
	write(t, "code", 0644, dist, "lib", "worker.js")
	names, content, _ := packed(t, dist)
	if !slices.Equal(names, []string{"INSTALL.txt", "SHA256SUMS", "extension/lib/worker.js", "extension/manifest.json", "nowsync"}) {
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
	dir, dist := t.TempDir(), t.TempDir()
	write(t, "code", 0644, dist, "worker.js")
	if _, err := assemble(dir, dist, ""); err == nil || !strings.Contains(err.Error(), "manifest.json") {
		t.Fatal(err)
	}
}
