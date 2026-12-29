package config

import (
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"unicode"
)

// Every refusal Load may give. None of them holds anything from the file.
var refusals = []string{
	"the configuration file is not valid JSON or has an unknown setting",
	"default-editor must be neovim, vscode, emacs, ask or none",
	"workspace must be an absolute path",
	"notProduction must hold exact instances like https://name.service-now.com, each with a time",
	"only neovim, vscode and emacs can be configured",
	"editor.neovim must start with the absolute path of a program",
	"editor.vscode must start with the absolute path of a program",
	"editor.emacs must start with the absolute path of a program",
	"editor.emacs must be a program, not a batch file; for VS Code use Code.exe",
	"editor.neovim must be a program, not a batch file; for VS Code use Code.exe",
	"editor.vscode must be a program, not a batch file; for VS Code use Code.exe",
}

// Windows drops dots and spaces at the end of a name, and "." as a last element.
var batch = regexp.MustCompile(`(?i)\.(bat|cmd)[. /\\]*$`)

func FuzzLoad(f *testing.F) {
	// Seeds use this system's idea of an absolute path.
	abs := filepath.ToSlash(filepath.Join(f.TempDir(), "x"))
	for _, text := range []string{
		``, `{}`, `null`, `{`, `[]`,
		`{"defaultEditor":"neovim","workspace":"` + abs + `","editors":{"neovim":["` + abs + `","+{file}"],"vscode":["` + abs + `","{file}"]},"push":{"https://acmedev.service-now.com":{"enabled":true,"defaultSet":false}}}`,
		`{"editors":{},"push":{},"notProduction":{}}`,
		`{"notProduction":{"https://acmedev.service-now.com":"2026-12-28T01:30:00+05:30"}}`,
		`{"notProduction":{"https://acmedev.service-now.com":"2026-12-28T01:30:00.123456789Z"}}`,
		`{"notProduction":{"https://SECRET.service-now.com":"2026-12-28T01:30:00Z"}}`,
		`{"notProduction":{"https://acmedev.service-now.com":"0001-01-01T00:00:00Z"}}`,
		`{"defaultEditor":"SECRET"}`,
		`{"SECRET":1}`,
		`{"workspace":"SECRET"}`,
		`{"workspace":"` + abs + `\u0000SECRET"}`,
		`{"editors":{"SECRET":["` + abs + `"]}}`,
		`{"editors":{"neovim":["SECRET"]}}`,
		`{"editors":{"neovim":null}}`,
		`{"editors":{"vscode":["` + abs + `/code.CMD"]}}`,
		// Windows ignores dots and spaces at the end of a name.
		`{"editors":{"vscode":["` + abs + `/code.cmd."]}}`,
		`{"editors":{"neovim":["` + abs + `/run.bat . "]}}`,
		`{"editors":{"neovim":["` + abs + `/run.bat/."]}}`,
		`{"push":{"a":{"enabled":1}}}`,
		`{"defaultEditor":"ask","defaultEditor":"none"}`,
		"{\"workspace\":\"/\xff\"}",
	} {
		f.Add([]byte(text))
	}
	file := filepath.Join(f.TempDir(), "config.json")

	f.Fuzz(func(t *testing.T, b []byte) {
		if err := os.WriteFile(file, b, 0600); err != nil {
			t.Fatal(err)
		}
		c, err := Load(file)
		if err != nil {
			if !slices.Contains(refusals, err.Error()) {
				t.Fatalf("refusal is not a fixed one: %q", err)
			}
			if !reflect.DeepEqual(c, Config{}) {
				t.Fatal("kept part of a refused file")
			}
			return
		}
		if c.DefaultEditor != "" && !slices.Contains([]string{Ask, None, "neovim", "vscode", "emacs"}, c.DefaultEditor) {
			t.Fatal("accepted an unknown editor")
		}
		if c.Workspace != "" && (!filepath.IsAbs(c.Workspace) || strings.ContainsFunc(c.Workspace, unicode.IsControl)) {
			t.Fatal("accepted a workspace that is no path")
		}
		for origin, at := range c.NotProduction {
			if !strings.HasPrefix(origin, "https://") || strings.Count(origin, "/") != 2 || strings.ContainsAny(origin, "* ,?") || !strings.HasSuffix(origin, ".service-now.com") || len(at.Date()) != len("2026-12-28") {
				t.Fatalf("accepted a statement for %q", origin)
			}
		}
		for editor, command := range c.Editors {
			if !slices.Contains(Editors, editor) || len(command) == 0 || !filepath.IsAbs(command[0]) {
				t.Fatal("accepted a command that cannot be run")
			}
			if batch.MatchString(command[0]) {
				t.Fatalf("accepted a batch file: %q", command[0])
			}
			got := c.Command(editor, "{x}")
			if len(got) != len(command) || strings.Contains(strings.Join(got, "\x00"), "{file}") {
				t.Fatal("command was split or not filled in")
			}
		}
		if err := Save(file, c); err != nil {
			t.Fatal("accepted configuration cannot be saved:", err)
		}
		again, err := Load(file)
		if err != nil {
			t.Fatal("saved configuration is refused:", err)
		}
		// An empty map and a missing one are the same setting.
		for _, x := range []*Config{&c, &again} {
			if len(x.Editors) == 0 {
				x.Editors = nil
			}
			if len(x.Push) == 0 {
				x.Push = nil
			}
			if len(x.NotProduction) == 0 {
				x.NotProduction = nil
			}
		}
		if !reflect.DeepEqual(c, again) {
			t.Fatal("does not round-trip")
		}
	})
}
