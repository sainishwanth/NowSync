// Package config reads and writes the user's settings file. cmd/nowsync/README.md documents it.
package config

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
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
	Push map[string]Push `json:"push,omitempty"`
	// NotProduction holds when the user stated that an instance is not production although
	// NowSync treats it as production. A program that does not know this refuses the file.
	NotProduction map[string]Mark     `json:"notProduction,omitempty"`
	DefaultEditor string              `json:"defaultEditor,omitempty"`
	Editors       map[string][]string `json:"editors,omitempty"`
	Workspace     string              `json:"workspace,omitempty"`
}

// Mark is the time of a statement "not production" exactly as it is stored. It is never
// parsed for a comparison: another text is another statement, also for the same moment.
type Mark string

// Date is the day that the user saw on the calendar.
func (m Mark) Date() string { return string(m[:min(len(m), len(time.DateOnly))]) }

func (m Mark) valid() bool {
	var at time.Time
	return at.UnmarshalText([]byte(m)) == nil && !at.IsZero()
}

// Instance is an origin that push can be allowed for. It never stands for several.
var Instance = regexp.MustCompile(`^https://[a-z0-9][a-z0-9-]{0,62}\.service-now\.com$`)

// Mark stores the statement. The time keeps its zone, so that its date stays the one the
// user saw, and its full precision, so that a later statement never looks the same.
func (c *Config) Mark(origin string, at time.Time) {
	if c.NotProduction == nil {
		c.NotProduction = map[string]Mark{}
	}
	c.NotProduction[origin] = Mark(at.Format(time.RFC3339Nano))
}

func (c *Config) Unmark(origin string) { delete(c.NotProduction, origin) }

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
	if err = c.check(); err != nil {
		return Config{}, err
	}
	return c, nil
}

func (c Config) check() error {
	if c.DefaultEditor != "" && c.DefaultEditor != Ask && c.DefaultEditor != None && !slices.Contains(Editors, c.DefaultEditor) {
		return errors.New("default-editor must be neovim, vscode, emacs, ask or none")
	}
	if c.Workspace != "" && (!filepath.IsAbs(c.Workspace) || strings.ContainsFunc(c.Workspace, unicode.IsControl)) {
		return errors.New("workspace must be an absolute path")
	}
	for origin, at := range c.NotProduction {
		if !Instance.MatchString(origin) || !at.valid() {
			return errors.New("notProduction must hold exact instances like https://name.service-now.com, each with a time")
		}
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

// patience is how long a writer waits for another one. Nobody types while the lock is held.
var patience = 5 * time.Second

// Update changes the settings while no other nowsync does. The function gets them as they
// are now and should change only what it is about. After an error nothing is stored.
// It must not wait for a person. Reading needs no lock, so a writer never holds up the service.
func Update(file string, change func(*Config) error) (Config, error) {
	lock, err := paths.Lock(file+".lock", patience)
	if err == paths.ErrOwned {
		return Config{}, errors.New("another nowsync is changing the settings; try again")
	}
	if err != nil {
		return Config{}, errors.New("cannot write " + file + ".lock")
	}
	defer lock.Close()
	c, err := Load(file)
	if err != nil {
		return Config{}, err
	}
	if err = change(&c); err == nil {
		err = c.check()
	}
	if err != nil {
		return Config{}, err
	}
	if Save(file, c) != nil {
		return Config{}, errors.New("cannot write " + file)
	}
	return c, nil
}

// Save replaces the file with c, whatever is in it. Commands use Update.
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
