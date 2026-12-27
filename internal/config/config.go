// Package config reads and writes the user's settings file. cmd/nowsync/README.md documents it.
package config

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"github.com/sainishwanth/NowSync/internal/paths"
)

// Editors are the ones with a client of their own.
var Editors = []string{"neovim", "vscode", "emacs"}

const (
	Ask  = "ask"
	None = "none"
)

type Push struct {
	Enabled    bool `json:"enabled"`
	DefaultSet bool `json:"defaultSet,omitempty"`
}
type Config struct {
	Push          map[string]Push     `json:"push,omitempty"`
	DefaultEditor string              `json:"defaultEditor,omitempty"`
	Editors       map[string][]string `json:"editors,omitempty"`
	Workspace     string              `json:"workspace,omitempty"`
}

// Keys in the order in which they are listed.
var Keys = []string{"default-editor", "editor.neovim", "editor.vscode", "editor.emacs", "workspace"}

func Load(file string) (Config, error) {
	b, err := os.ReadFile(file)
	if os.IsNotExist(err) {
		return Config{}, nil
	}
	if err != nil {
		return Config{}, errors.New("cannot read the configuration file")
	}
	var c Config
	if json.Unmarshal(b, &c, json.RejectUnknownMembers(true)) != nil {
		return Config{}, errors.New("the configuration file is not valid JSON or has an unknown setting")
	}
	return c, c.check()
}

func (c Config) check() error {
	if c.DefaultEditor != "" && c.DefaultEditor != Ask && c.DefaultEditor != None && !slices.Contains(Editors, c.DefaultEditor) {
		return errors.New("default-editor must be neovim, vscode, emacs, ask or none")
	}
	if c.Workspace != "" && (!filepath.IsAbs(c.Workspace) || strings.ContainsFunc(c.Workspace, unicode.IsControl)) {
		return errors.New("workspace must be an absolute path")
	}
	for editor, command := range c.Editors {
		if !slices.Contains(Editors, editor) {
			return errors.New("only neovim, vscode and emacs can be configured")
		}
		if len(command) == 0 || !filepath.IsAbs(command[0]) {
			return errors.New("editor." + editor + " must start with the absolute path of a program")
		}
		// Windows runs these through cmd.exe, which interprets the arguments. It
		// also ignores dots and spaces at the end of a path, and "\." after it.
		switch strings.ToLower(filepath.Ext(strings.TrimRight(command[0], `. /\`))) {
		case ".bat", ".cmd":
			return errors.New("editor." + editor + " must be a program, not a batch file; for VS Code use Code.exe")
		}
	}
	return nil
}

func Save(file string, c Config) error {
	b, err := json.Marshal(c, jsontext.WithIndent("  "), json.Deterministic(true))
	if err != nil {
		return err
	}
	return paths.WriteFile(file, append(b, '\n'))
}

func (c Config) Get(key string) []string {
	one := func(value string) []string {
		if value == "" {
			return nil
		}
		return []string{value}
	}
	switch key {
	case "default-editor":
		return one(c.DefaultEditor)
	case "workspace":
		return one(c.Workspace)
	}
	return c.Editors[strings.TrimPrefix(key, "editor.")]
}

// Set without values returns a setting to its default.
func (c *Config) Set(key string, values []string) error {
	next := *c
	switch {
	case !slices.Contains(Keys, key):
		return errors.New("unknown setting; use " + strings.Join(Keys, ", "))
	case strings.HasPrefix(key, "editor."):
		editor := strings.TrimPrefix(key, "editor.")
		next.Editors = map[string][]string{}
		for k, v := range c.Editors {
			next.Editors[k] = v
		}
		delete(next.Editors, editor)
		if len(values) > 0 {
			program, err := find(values[0])
			if err != nil {
				return err
			}
			next.Editors[editor] = append([]string{program}, values[1:]...)
		}
	case len(values) > 1:
		return errors.New(key + " takes one value")
	default:
		value := strings.Join(values, "")
		if key == "workspace" {
			next.Workspace = value
		} else {
			next.DefaultEditor = value
		}
	}
	if err := next.check(); err != nil {
		return err
	}
	*c = next
	return nil
}

// Command returns the argument list that opens file, or nil when none is configured.
func (c Config) Command(editor, file string) []string {
	var command []string
	for _, arg := range c.Editors[editor] {
		command = append(command, strings.ReplaceAll(arg, "{file}", file))
	}
	return command
}
