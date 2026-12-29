package config

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/paths"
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
		// The statement "not production" names one exact instance and its time.
		`{"notProduction":{"https://*.service-now.com":"2026-12-28T10:00:00Z"}}`, `{"notProduction":{"*":"2026-12-28T10:00:00Z"}}`, `{"notProduction":{"all":"2026-12-28T10:00:00Z"}}`,
		`{"notProduction":{"https://acmedev.example.com":"2026-12-28T10:00:00Z"}}`, `{"notProduction":{"https://acmedev.service-now.com/":"2026-12-28T10:00:00Z"}}`, `{"notProduction":{"https://ACMEDEV.service-now.com":"2026-12-28T10:00:00Z"}}`,
		`{"notProduction":{"https://acmedev.service-now.com":true}}`, `{"notProduction":{"https://acmedev.service-now.com":null}}`, `{"notProduction":{"https://acmedev.service-now.com":""}}`, `{"notProduction":{"https://acmedev.service-now.com":"2026-12-28"}}`,
		`{"notProduction":{"https://acmedev.service-now.com":"0001-01-01T00:00:00Z"}}`, `{"notProduction":{"https://acmedev.service-now.com":"2026-12-28T10:00:00Z "}}`,
		`{"notProduction":true}`, `{"notProduction":["https://acmedev.service-now.com"]}`, `{"push":{"https://acmedev.service-now.com":{"enabled":true,"notProduction":true}}}`,
	} {
		if err := os.WriteFile(file, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
		c, err := Load(file)
		if err == nil || strings.Contains(err.Error(), "secret") {
			t.Error(text, err)
		}
		// Nothing of a refused file may look like a setting.
		if !reflect.DeepEqual(c, Config{}) {
			t.Errorf("%s left %+v", text, c)
		}
	}
}

func TestNotProduction(t *testing.T) {
	const origin = "https://acmedev.service-now.com"
	file := filepath.Join(t.TempDir(), "config.json")
	at := time.Date(2026, 12, 28, 1, 30, 0, 5, time.FixedZone("IST", 19800))
	c := Config{Push: map[string]Push{origin: {}}}
	c.Mark(origin, at)
	if err := Save(file, c); err != nil {
		t.Fatal(err)
	}
	c, err := Load(file)
	// The date is the one that the user saw on the calendar, whatever the time zone is later.
	if got := c.NotProduction[origin]; err != nil || got != "2026-12-28T01:30:00.000000005+05:30" || got.Date() != "2026-12-28" {
		t.Fatal(got, err)
	}
	if c.NotProduction["https://acmedevtest.service-now.com"] != "" || c.Push[origin].Enabled {
		t.Fatal("marked or enabled more than was asked")
	}
	c.Unmark(origin)
	if err = Save(file, c); err != nil {
		t.Fatal(err)
	}
	// An older program refuses the setting, so nothing of it may stay.
	if text, err := os.ReadFile(file); err != nil || strings.Contains(string(text), "notProduction") {
		t.Fatal(string(text), err)
	}
}

// The text in the file is kept as it is: it tells one mark from another.
func TestMarkKeepsItsText(t *testing.T) {
	const origin = "https://acmedev.service-now.com"
	for _, text := range []Mark{"2026-12-28T01:30:00+05:30", "2026-12-27T20:00:00Z", "2026-12-28T01:30:00.500+05:30"} {
		file := filepath.Join(t.TempDir(), "config.json")
		if err := os.WriteFile(file, []byte(`{"notProduction":{"`+origin+`":"`+string(text)+`"}}`), 0600); err != nil {
			t.Fatal(err)
		}
		if c, err := Update(file, func(c *Config) error { return c.Set("default-editor", []string{"none"}) }); err != nil || c.NotProduction[origin] != text {
			t.Fatal(c, err)
		}
		if c, err := Load(file); err != nil || c.NotProduction[origin] != text || c.DefaultEditor != None {
			t.Fatal(c, err)
		}
	}
}

// Writers at the same time each change only what they were asked to.
func TestUpdateLosesNothing(t *testing.T) {
	file := filepath.Join(t.TempDir(), "new", "config.json")
	var wg sync.WaitGroup
	for i := range 20 {
		wg.Go(func() {
			_, err := Update(file, func(c *Config) error {
				if c.Push == nil {
					c.Push = map[string]Push{}
				}
				c.Push["https://acme"+strconv.Itoa(i)+".service-now.com"] = Push{Enabled: true}
				return nil
			})
			if err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if c, err := Load(file); err != nil || len(c.Push) != 20 {
		t.Fatal(len(c.Push), err)
	}
}

func TestUpdateChangesNothingWhenRefused(t *testing.T) {
	file := filepath.Join(t.TempDir(), "config.json")
	const before = `{"defaultEditor":"none"}`
	write := func(text string) {
		if err := os.WriteFile(file, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	same := func(want string) {
		t.Helper()
		if b, err := os.ReadFile(file); err != nil || string(b) != want {
			t.Fatal(string(b), err)
		}
	}
	write(before)
	stop := errors.New("stop")
	if _, err := Update(file, func(c *Config) error { c.DefaultEditor = Ask; return stop }); err != stop {
		t.Fatal(err)
	}
	same(before)
	if _, err := Update(file, func(c *Config) error { c.DefaultEditor = "nano"; return nil }); err == nil {
		t.Fatal("stored an invalid setting")
	}
	same(before)
	write("{")
	if _, err := Update(file, func(*Config) error { t.Error("asked"); return nil }); err == nil {
		t.Fatal("replaced a file that cannot be read")
	}
	same("{")
}

// Another process that keeps the lock may delay a writer, but not for ever.
func TestUpdateGivesUp(t *testing.T) {
	was := patience
	patience = 100 * time.Millisecond
	defer func() { patience = was }()
	file := filepath.Join(t.TempDir(), "config.json")
	other, err := paths.Lock(file+".lock", 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = Update(file, func(*Config) error { t.Error("not locked"); return nil }); err == nil || !strings.Contains(err.Error(), "another nowsync") {
		t.Fatal(err)
	}
	if _, err = os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("wrote without the lock", err)
	}
	other.Close()
	if _, err = Update(file, func(*Config) error { return nil }); err != nil {
		t.Fatal(err)
	}
}
