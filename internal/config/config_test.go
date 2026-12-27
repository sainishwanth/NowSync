package config

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func program(t *testing.T, name string) string {
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, nil, 0700); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestRoundTrip(t *testing.T) {
	file := filepath.Join(t.TempDir(), "new", "config.json")
	c, err := Load(file)
	if err != nil || c.DefaultEditor != "" {
		t.Fatal("a missing file means defaults", err)
	}
	exe, dir := program(t, "my editor.exe"), t.TempDir()
	for _, set := range [][]string{{"default-editor", "emacs"}, {"default-editor", "neovim"}, {"editor.emacs", exe, "{file}"}, {"editor.emacs"}, {"editor.neovim", exe, "-e", "$(touch x)", "--file={file}"}, {"workspace", dir}} {
		if err = c.Set(set[0], set[1:]); err != nil {
			t.Fatal(set[0], err)
		}
	}
	if err = Save(file, c); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(file); err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		t.Fatal("not private", err)
	}
	if c, err = Load(file); err != nil {
		t.Fatal(err)
	}
	if got := c.Get("default-editor"); !slices.Equal(got, []string{"neovim"}) {
		t.Fatal(got)
	}
	if got := c.Get("workspace"); !slices.Equal(got, []string{dir}) {
		t.Fatal(got)
	}
	// Arguments stay literal: nothing splits or expands them.
	want := []string{exe, "-e", "$(touch x)", "--file=/w/a b.js"}
	if got := c.Command("neovim", "/w/a b.js"); !slices.Equal(got, want) {
		t.Fatal(got)
	}
	if c.Command("vscode", "x") != nil {
		t.Fatal("invented a command")
	}
	if err = c.Set("editor.neovim", nil); err != nil || c.Command("neovim", "x") != nil {
		t.Fatal("reset", err)
	}
}

func TestSetRefuses(t *testing.T) {
	batch := program(t, "code.cmd")
	for _, set := range [][]string{
		{"default-editor", "nano"}, {"default-editor", "neovim", "vscode"}, {"editor.nano", "x"}, {"workspace", "relative"}, {"unknown", "x"},
		{"editor.vscode", filepath.Join(t.TempDir(), "missing")}, {"editor.vscode", batch}, {"workspace", string(filepath.Separator) + "a\nb"},
	} {
		var c Config
		if err := c.Set(set[0], set[1:]); err == nil {
			t.Error("accepted", set)
		}
	}
}

func TestLoadRefuses(t *testing.T) {
	file := filepath.Join(t.TempDir(), "config.json")
	for _, text := range []string{
		"{", `{"defaultEditor":"nano"}`, `{"editors":{"neovim":["nvim"]}}`, `{"editors":{"neovim":[]}}`, `{"editors":{"nano":["/bin/x"]}}`,
		`{"workspace":"x"}`, `{"shell":"secret value"}`,
	} {
		if err := os.WriteFile(file, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := Load(file); err == nil || strings.Contains(err.Error(), "secret") {
			t.Error(text, err)
		}
	}
}
