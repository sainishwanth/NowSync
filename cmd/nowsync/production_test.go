package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/config"
	"github.com/sainishwanth/NowSync/internal/ipc"
	"github.com/sainishwanth/NowSync/internal/paths"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const (
	host     = "acmedev.service-now.com"
	inClone  = `{"origin":"` + origin + `","user":{"id":"` + devUser + `","name":"Dev Example"},"production":true,"scope":{"id":"global","name":"Global"},"updateSet":{"id":"33333333333333333333333333333333","name":"Work","state":"in progress","isDefault":false}}`
	sentence = "NowSync treats this instance as production. You marked it as not production on "
)

// typed plays a person at a terminal who types text.
func typed(t *testing.T, text string) {
	was, screen := keyboard, terminal
	keyboard = func() (io.Reader, bool) { return strings.NewReader(text), true }
	terminal = func(io.Writer) bool { return true }
	t.Cleanup(func() { keyboard, terminal = was, screen })
}

func settings(t *testing.T) config.Config {
	t.Helper()
	l, e := paths.Resolve()
	if e != nil {
		t.Fatal(e)
	}
	c, e := config.Load(l.Config)
	if e != nil {
		t.Fatal(e)
	}
	return c
}

// cloned connects a browser to an instance that it calls production.
func cloned(t *testing.T, bin, identity string) *talker {
	t.Helper()
	tool(t, bin, 0, "host", "install", "--browser", "chrome", "--extension-id", extension)
	b := talk(t, true, bin, "chrome-extension://"+extension+"/", "--parent-window=0")
	text, revision, entries := "// one\r\n", "7", ""
	b.reply = func(method string, params []byte) string {
		switch method {
		case "provider.read":
			return `"result":` + stored(revision, text)
		case "provider.identity":
			return `"result":` + identity
		case "provider.capture":
			return `"result":{` + fieldArgs + `,"entries":[` + entries + `]}`
		}
		var q p.ProviderUpdateParams
		json.Unmarshal(params, &q)
		text, revision = q.Text, "8"
		entries = `{"id":"` + sysID + `","updateSetId":"33333333333333333333333333333333","revision":"1","updatedOn":"2026-01-02 03:04:05","updatedBy":"dev.example"}`
		return `"result":{` + fieldArgs + `,"revision":"8","updatedOn":"2026-01-02 03:04:05","updatedBy":"dev.example"}`
	}
	b.ask("session.hello", hello("browser", "provider.register", "provider.read", "provider.identity", "provider.update", "provider.capture", "field.open"))
	b.ask("provider.register", identity)
	return b
}

func contains(t *testing.T, out string, parts ...string) {
	t.Helper()
	for _, part := range parts {
		if !strings.Contains(out, part) {
			t.Errorf("%q is not in %q", part, out)
		}
	}
}

func TestParseNotProduction(t *testing.T) {
	for _, line := range []string{"push not-production " + origin, "push not-production " + origin + " --remove", "push not-production --remove " + origin} {
		if o, ok := parse(strings.Fields(line)); !ok || o.action != "not-production" || o.remove != strings.Contains(line, "--remove") || len(o.args) != 1 || o.args[0] != origin {
			t.Error("refused", line)
		}
	}
	for _, line := range []string{"push not-production", "push not-production --remove", "push not-production " + origin + " --yes", "push not-production " + origin + " --remove --yes",
		"push not-production " + origin + " https://acmedevtest.service-now.com", "push not-production " + origin + " --json", "push not-production " + origin + " --remove --remove",
		"push not-production --all", "push enable " + origin + " --remove", "push a.js --remove"} {
		if _, ok := parse(strings.Fields(line)); ok {
			t.Error("accepted", line)
		}
	}
}

func TestNotProductionIsOneExactInstance(t *testing.T) {
	root := private(t)
	typed(t, host+"\n")
	for _, name := range []string{"*", "all", "https://*.service-now.com", host, origin + "/", origin + ":443", "http://" + host, "https://ACMEDEV.service-now.com", "https://acmedev.example.com", origin + "," + origin} {
		for _, args := range [][]string{{name}, {name, "--remove"}} {
			contains(t, inProcess(t, 2, append([]string{"push", "not-production"}, args...)...), "Invalid instance origin")
		}
	}
	// It is not a setting that "config set" knows.
	inProcess(t, 2, "config", "set", "notProduction", origin)
	if _, e := os.Stat(filepath.Join(root, "config.json")); !os.IsNotExist(e) {
		t.Fatal("stored something", e)
	}
}

func TestNotProductionNeedsATerminal(t *testing.T) {
	root := private(t)
	for name, screen := range map[string][2]bool{"no keyboard": {false, true}, "no screen": {true, false}} {
		t.Run(name, func(t *testing.T) {
			typed(t, host+"\n")
			keyboard = func() (io.Reader, bool) { return strings.NewReader(host + "\n"), screen[0] }
			terminal = func(io.Writer) bool { return screen[1] }
			contains(t, inProcess(t, 9, "push", "not-production", origin), "needs a terminal", "Nothing was changed")
		})
	}
	if _, e := os.Stat(filepath.Join(root, "config.json")); !os.IsNotExist(e) {
		t.Fatal("stored something", e)
	}
}

func TestPersonalInstanceNeedsNoMark(t *testing.T) {
	root := private(t)
	typed(t, "dev12345.service-now.com\n")
	contains(t, inProcess(t, 0, "push", "not-production", "https://dev12345.service-now.com"), "personal developer instance", "Nothing was stored")
	if _, e := os.Stat(filepath.Join(root, "config.json")); !os.IsNotExist(e) {
		t.Fatal("stored something", e)
	}
}

func TestMarkAndPushAClone(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	b := cloned(t, bin, inClone)
	file := b.ask("field.open", strings.Replace(openInNeovim, "neovim", "none", 1)).(*p.FieldOpenReply).Result.Path
	if e := os.WriteFile(file, []byte("// mine\r\n"), 0600); e != nil {
		t.Fatal(e)
	}

	// Without the statement push cannot be enabled, and the message names the way.
	contains(t, tool(t, bin, 9, "push", "enable", origin, "--yes"), "Push not enabled. NowSync treats "+origin+" as production.", "nowsync push not-production "+origin)
	if c := settings(t); c.Push[origin].Enabled {
		t.Fatal("enabled")
	}

	for _, answer := range []string{"", "\n", "y\n", "yes\n", "acmedev\n", origin + "\n", "acmedevtest.service-now.com\n", "ACMEDEV.service-now.com\n"} {
		typed(t, answer)
		out := inProcess(t, 9, "push", "not-production", origin)
		contains(t, out, "NowSync treats "+origin+" as production", "Pushes", "everyone", "until you remove it", "--remove", "Nothing was changed")
		if len(settings(t).NotProduction) != 0 {
			t.Fatal("marked after", answer)
		}
	}

	typed(t, host+"\r\n")
	today := time.Now().Format(time.DateOnly)
	contains(t, inProcess(t, 0, "push", "not-production", origin), "marked as not production on "+today, "Push is still off", "nowsync push enable "+origin)
	c := settings(t)
	if len(c.NotProduction) != 1 || c.NotProduction[origin] == "" || c.Push[origin].Enabled {
		t.Fatalf("%+v", c)
	}
	// A second time asks nothing and keeps the date.
	typed(t, "")
	contains(t, inProcess(t, 0, "push", "not-production", origin), "already marked", today)
	if got := settings(t).NotProduction[origin]; got != c.NotProduction[origin] {
		t.Fatal(got)
	}

	contains(t, tool(t, bin, 9, "push", file, "--yes"), "push_disabled")
	tool(t, bin, 0, "push", "enable", origin, "--yes")
	out := tool(t, bin, 0, "push", file, "--yes")
	contains(t, out, "Treat as production: true\n"+sentence+today+".\n", "verified")

	contains(t, tool(t, bin, 1, "doctor"), origin+" as Dev Example", ", treated as production (marked as not production on "+today+")", "Marked as not production: "+origin+" on "+today)
	contains(t, tool(t, bin, 1, "doctor", "--json"), `"notProduction":{"`+origin+`":"`+today+`"}`)

	if e := os.WriteFile(file, []byte("// more\r\n"), 0600); e != nil {
		t.Fatal(e)
	}
	contains(t, tool(t, bin, 0, "push", "not-production", origin, "--remove"), "Mark removed for "+origin)
	contains(t, tool(t, bin, 9, "push", file, "--yes"), "held", "production")
	contains(t, tool(t, bin, 0, "push", "not-production", origin, "--remove"), "was not marked")
	if text := fileText(t, l.Config); strings.Contains(text, "notProduction") {
		t.Fatal(text)
	}
}

func TestMarkOnlyWhatReportsProduction(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	typed(t, host+"\n")
	tool(t, bin, 0, "status", "--start")
	// Without a browser nobody knows how the instance counts.
	contains(t, inProcess(t, 9, "push", "not-production", origin), "no browser", "Nothing was changed")
	cloned(t, bin, strings.Replace(inClone, `"production":true`, `"production":false`, 1))
	contains(t, inProcess(t, 0, "push", "not-production", origin), "does not currently treat "+origin+" as production", "Nothing was stored")
	if len(settings(t).NotProduction) != 0 {
		t.Fatal("stored")
	}
}

// An older service refuses every setting that it does not know, and would stop working.
func TestOlderServiceIsNotGivenTheMark(t *testing.T) {
	l := rootFor(t)
	if e := os.Mkdir(l.Dir, 0700); e != nil {
		t.Fatal(e)
	}
	listener, e := ipc.Listen(l.Dir)
	if e != nil {
		t.Fatal(e)
	}
	defer listener.Close()
	go func() {
		c, e := listener.Accept()
		if e != nil {
			return
		}
		defer c.Close()
		if _, e = p.ReadFrame(c); e == nil {
			p.WriteFrame(c, []byte(`{"jsonrpc":"2.0","id":1,"result":{"major":1,"minor":1,"enabled":[{"name":"service.inspect","version":1}],"disabled":[{"name":"push.not-production","reason":"unavailable"}]}}`))
			p.ReadFrame(c)
		}
	}()
	typed(t, host+"\n")
	contains(t, inProcess(t, 5, "push", "not-production", origin), "older", "nowsync stop", "Nothing was changed")
	if len(settings(t).NotProduction) != 0 {
		t.Fatal("stored")
	}
}

// The service decides, but no answer of it gets a push past this program without the date.
func TestReviewWithoutTheMarkIsNotOffered(t *testing.T) {
	date := "2026-12-28"
	for name, tc := range map[string]struct {
		r    p.EditReviewResult
		want bool
	}{
		"not production": {p.EditReviewResult{}, true},
		"production":     {p.EditReviewResult{Production: true}, false},
		"marked":         {p.EditReviewResult{Production: true, NotProductionSince: &date}, true},
	} {
		if got := pushable(tc.r); got != tc.want {
			t.Error(name, got)
		}
	}
}

func TestEnableNamesTheMark(t *testing.T) {
	private(t)
	contains(t, inProcess(t, 0, "push", "enable", origin, "--yes"), "nowsync push not-production", "Every push is checked again.")
	var out bytes.Buffer
	a := app{out: &out, stderr: &out}
	a.report(p.Job{JobID: "4", State: "held", Problems: []string{"production"}})
	contains(t, out.String(), "nowsync push not-production <origin>")
}

// The question goes to stderr. With the review in a file, the mark must be there too.
func TestRedirectedReviewShowsTheMark(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	b := cloned(t, bin, inClone)
	file := b.ask("field.open", strings.Replace(openInNeovim, "neovim", "none", 1)).(*p.FieldOpenReply).Result.Path
	if e := os.WriteFile(file, []byte("// mine\r\n"), 0600); e != nil {
		t.Fatal(e)
	}
	c := config.Config{Push: map[string]config.Push{origin: {Enabled: true}}}
	c.Mark(origin, time.Now())
	if e := config.Save(l.Config, c); e != nil {
		t.Fatal(e)
	}
	for _, redirected := range []bool{true, false} {
		var out, screen bytes.Buffer
		typed(t, "n\n")
		terminal = func(w io.Writer) bool { return w == io.Writer(&screen) || !redirected }
		if code := run([]string{"push", file}, &out, &screen); code != 9 {
			t.Fatal(code, screen.String())
		}
		contains(t, out.String(), sentence)
		want := "Continue? [y/N] "
		if redirected {
			want = marked(c.NotProduction[origin].Date()) + "\n" + want
		}
		if screen.String() != want {
			t.Errorf("redirected %t: %q", redirected, screen.String())
		}
	}
}

// A service that offers a review of production without the date gets no commit, also with --yes.
func TestReviewWithoutTheMarkIsCancelled(t *testing.T) {
	l := rootFor(t)
	if e := os.Mkdir(l.Dir, 0700); e != nil {
		t.Fatal(e)
	}
	listener, e := ipc.Listen(l.Dir)
	if e != nil {
		t.Fatal(e)
	}
	defer listener.Close()
	job := `{"baseRevision":"7","createdAt":"2026-12-28T00:00:00Z","updatedAt":"2026-12-28T00:00:00Z","jobId":"1","origin":"` + origin + `","problems":[],"recordId":"` + sysID + `","state":"awaiting_approval","table":"sys_script_include","field":"script"}`
	replies := map[string]string{
		"session.hello": `{"major":1,"minor":1,"enabled":[{"name":"edit.stage","version":1},{"name":"edit.review","version":1},{"name":"edit.cancel","version":1},{"name":"edit.commit","version":1}],"disabled":[]}`,
		"edit.stage":    job,
		"edit.review":   `{"base":"a","local":"b","remote":"a","remoteRevision":"7","guard":"checked","job":` + job + `,"preconditions":[],"production":true,"reviewId":"r1","expiresAt":"2026-12-28T00:05:00Z","user":{"id":"` + devUser + `","name":"Dev Example"}}`,
		"edit.cancel":   job,
		"edit.commit":   job,
	}
	calls := make(chan []string, 1)
	go func() {
		var methods []string
		defer func() { calls <- methods }()
		c, e := listener.Accept()
		if e != nil {
			return
		}
		defer c.Close()
		for {
			wire, e := p.ReadFrame(c)
			var q struct{ Method string }
			if e != nil || json.Unmarshal(wire, &q) != nil {
				return
			}
			methods = append(methods, q.Method)
			p.WriteFrame(c, []byte(`{"jsonrpc":"2.0","id":1,"result":`+replies[q.Method]+`}`))
		}
	}()
	contains(t, inProcess(t, 9, "push", filepath.Join(t.TempDir(), "a.js"), "--yes"), "Treat as production: true", "nowsync push not-production")
	if got := strings.Join(<-calls, " "); got != "session.hello edit.stage edit.review edit.cancel" {
		t.Fatal(got)
	}
}
