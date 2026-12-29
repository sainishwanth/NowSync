package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/config"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// during runs change while a question waits, and then types text.
func during(t *testing.T, text string, change func()) {
	typed(t, text)
	keyboard = func() (io.Reader, bool) { change(); return strings.NewReader(text), true }
}

func marks(t *testing.T, file string, origins ...string) {
	t.Helper()
	var c config.Config
	for _, o := range origins {
		c.Mark(o, time.Now())
	}
	if e := config.Save(file, c); e != nil {
		t.Fatal(e)
	}
}

// Several commands at once each change only their own setting, so none brings back what
// another one removed.
func TestSettingsWritersKeepEachOther(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	for range 5 {
		marks(t, l.Config, origin)
		commands := [][]string{{"push", "not-production", origin, "--remove"}, {"config", "set", "default-editor", "none"}}
		for i := range 6 {
			commands = append(commands, []string{"push", "disable", "https://acme" + strconv.Itoa(i) + ".service-now.com"})
		}
		var wg sync.WaitGroup
		for _, args := range commands {
			wg.Go(func() {
				if out, e := command(bin, args...).CombinedOutput(); e != nil {
					t.Error(args, e, string(out))
				}
			})
		}
		wg.Wait()
		if c := settings(t); len(c.NotProduction) != 0 || c.DefaultEditor != "none" || len(c.Push) != 6 {
			t.Fatalf("%+v", c)
		}
	}
}

func TestEnableStopsWhenTheMarkIsRemoved(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	cloned(t, bin, inClone)
	marks(t, l.Config, origin)
	during(t, "y\n", func() { tool(t, bin, 0, "push", "not-production", origin, "--remove") })
	contains(t, inProcess(t, 9, "push", "enable", origin), "Push not enabled", "removed while the question was open", "Nothing was changed")
	if c := settings(t); c.Push[origin].Enabled {
		t.Fatalf("%+v", c)
	}
}

// The question said that a second step is needed. That must still be so.
func TestMarkStopsWhenPushWasEnabled(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	cloned(t, bin, inClone)
	during(t, host+"\n", func() {
		if e := config.Save(l.Config, config.Config{Push: map[string]config.Push{origin: {Enabled: true}}}); e != nil {
			t.Fatal(e)
		}
	})
	contains(t, inProcess(t, 9, "push", "not-production", origin), "while the question was open", "Nothing was changed")
	if c := settings(t); len(c.NotProduction) != 0 {
		t.Fatalf("%+v", c)
	}
}

func TestDoctorShowsNothingOfRefusedSettings(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	marks(t, l.Config, "*", origin)
	for _, args := range [][]string{{"doctor"}, {"doctor", "--json"}} {
		out := tool(t, bin, 1, args...)
		contains(t, out, "notProduction must hold exact instances")
		if strings.Contains(out, "2026-") || strings.Contains(out, "Marked") || strings.Contains(out, `"notProduction":{`) {
			t.Error(out)
		}
	}
}

// An answer that a browser gave earlier does not say what the instance is now.
func TestOnlyLiveAnswersCount(t *testing.T) {
	problem, changed := "not_signed_in", "identity_changed"
	info := func(production bool, problem *string) p.BrowserInfo {
		return p.BrowserInfo{Instances: []p.InstanceInfo{{Instance: p.Instance{Origin: origin, Production: production}, Problem: problem}}}
	}
	for name, tc := range map[string]struct {
		browsers          []p.BrowserInfo
		production, known bool
	}{
		"none":              {nil, false, false},
		"only an old one":   {[]p.BrowserInfo{info(true, &problem)}, false, false},
		"old yes, live no":  {[]p.BrowserInfo{info(true, &problem), info(false, nil)}, false, true},
		"old no, live yes":  {[]p.BrowserInfo{info(false, &problem), info(true, nil)}, true, true},
		"live yes, live no": {[]p.BrowserInfo{info(true, nil), info(false, nil)}, true, true},
		// Enough to refuse, but not to say that the instance reports production.
		"account changed":           {[]p.BrowserInfo{info(false, &changed)}, true, false},
		"account changed, live no":  {[]p.BrowserInfo{info(false, &changed), info(false, nil)}, true, false},
		"live yes, account changed": {[]p.BrowserInfo{info(true, nil), info(false, &changed)}, true, true},
	} {
		if production, known := treated(p.ServiceInspectResult{Browsers: tc.browsers}, origin); production != tc.production || known != tc.known {
			t.Error(name, production, known)
		}
	}
}

// older builds a program of version 1.0.0 that refuses its settings, as 0.2.1 does with a mark.
func older(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	source := filepath.Join(dir, "main.go")
	if e := os.WriteFile(source, []byte(`package main

import (
	"fmt"
	"os"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "version" {
		fmt.Println("{\"version\":\"1.0.0\"}")
		return
	}
	os.Exit(1)
}
`), 0600); e != nil {
		t.Fatal(e)
	}
	bin := filepath.Join(dir, "older.exe")
	if out, e := exec.Command("go", "build", "-o", bin, source).CombinedOutput(); e != nil {
		t.Fatal(e, string(out))
	}
	return bin
}

func TestRollbackNeedsAProgramThatKnowsTheMarks(t *testing.T) {
	first, second := release(t, 1), release(t, 2)
	l := homeFor(t)
	installs(t, first, 0, "--browser", "chrome")
	program := installs(t, second, 0, "--browser", "chrome").Program
	const other = "https://acmetest.service-now.com"
	marks(t, l.Config, origin, other)

	// This earlier program knows them, so nothing is in the way.
	if r := installs(t, program, 0, "--rollback"); r.State != "rolled back" || r.Version != "1.0.0" {
		t.Fatalf("%+v", r)
	}
	installs(t, program, 0, "--rollback")

	// The same version number, but a program that does not.
	b, e := os.ReadFile(older(t))
	if e != nil {
		t.Fatal(e)
	}
	previous := filepath.Join(filepath.Dir(program), strings.Replace(filepath.Base(program), "nowsync", "nowsync-previous", 1))
	if e = os.WriteFile(previous, b, 0700); e != nil {
		t.Fatal(e)
	}
	record := filepath.Join(filepath.Dir(program), "install.json")
	var r map[string]map[string]string
	if e = json.Unmarshal([]byte(fileText(t, record)), &r); e != nil {
		t.Fatal(e)
	}
	sum := sha256.Sum256(b)
	r["previous"]["sha256"] = hex.EncodeToString(sum[:])
	text, _ := json.Marshal(r)
	if e = os.WriteFile(record, text, 0600); e != nil {
		t.Fatal(e)
	}
	tool(t, program, 0, "status", "--start")
	pid, _ := l.Owner()
	files := func() (names []string) {
		entries, _ := os.ReadDir(filepath.Dir(program))
		for _, entry := range entries {
			names = append(names, entry.Name())
		}
		return names
	}
	before := files()

	out := tool(t, program, 1, "install", "--rollback")
	contains(t, out, "Rollback to 1.0.0 stopped", "Nothing was changed", "nowsync push not-production "+origin+" --remove", "nowsync push not-production "+other+" --remove")
	if now, _ := l.Owner(); pid <= 0 || now != pid {
		t.Error("the service was stopped", pid, now)
	}
	if now := tool(t, program, 0, "version"); !strings.Contains(now, "2.0.0") || fileText(t, record) != string(text) || !slices.Equal(files(), before) {
		t.Error("something was replaced", now, files())
	}

	for _, o := range []string{origin, other} {
		tool(t, program, 0, "push", "not-production", o, "--remove")
	}
	if r := installs(t, program, 0, "--rollback"); r.State != "rolled back" {
		t.Fatalf("%+v", r)
	}
}
