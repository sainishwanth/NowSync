package main

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
)

const acmeSet = "33333333333333333333333333333333"

// changed is a fictional instance whose user works in one update set.
type changed struct {
	mu      sync.Mutex
	noSet   bool
	count   int
	entries []string
	refuse  string // the outcome that provider.updates or provider.reviewPage gets
	// For a review: entries of other update sets, and the outcome of the question for them.
	overlaps       []string
	refuseOverlaps string
	methods        []string
}

func (s *changed) identity() string {
	set := `,"updateSet":{"id":"` + acmeSet + `","name":"Greeting work","state":"in progress"}`
	if s.noSet {
		set = ""
	}
	return `{"origin":"` + origin + `","user":{"id":"` + devUser + `","name":"Dev Example"}` + set + `,"production":true}`
}

func (s *changed) reply(method string, params []byte) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.methods = append(s.methods, method)
	switch method {
	case "provider.identity":
		return `"result":` + s.identity()
	case "provider.updates":
		if s.refuse == "denied" {
			return fmt.Sprintf(`"result":{"origin":"%s","userId":"%s","updateSetId":"%s","offset":0,"access":"denied","count":0,"entries":[]}`, origin, devUser, acmeSet)
		}
		if s.refuse != "" {
			return refusal(s.refuse)
		}
		return fmt.Sprintf(`"result":{"origin":"%s","userId":"%s","updateSetId":"%s","offset":0,"access":"present","count":%d,"entries":[%s]}`,
			origin, devUser, acmeSet, s.count, strings.Join(s.entries, ","))
	}
	return refusal("method_not_found")
}

func (s *changed) set(change func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	change()
}

func updatesBrowser(t *testing.T, bin string, s *changed) {
	t.Helper()
	tool(t, bin, 0, "host", "install", "--browser", "chrome", "--extension-id", extension)
	b := talk(t, true, bin, "chrome-extension://"+extension+"/", "--parent-window=0")
	b.reply = s.reply
	b.ask("session.hello", hello("browser", "provider.register", "provider.read", "provider.identity", "provider.update", "provider.capture", "provider.updates"))
	b.ask("provider.register", s.identity())
}

func TestParseReport(t *testing.T) {
	for _, line := range []string{"report " + origin, "report " + origin + " --json"} {
		if o, ok := parse(strings.Fields(line)); !ok || o.args[0] != origin {
			t.Error("refused", line)
		}
	}
	for _, line := range []string{"report", "report acmedev", "report " + origin + " x", "report " + origin + "/x", "report " + origin + " --yes"} {
		if _, ok := parse(strings.Fields(line)); ok {
			t.Error("accepted", line)
		}
	}
}

func TestReport(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	s := &changed{count: 5, entries: []string{
		`{"id":"` + recordID(101) + `","table":"sys_script_include","recordId":"` + recordID(1) + `","name":"Greeting"}`,
		`{"id":"` + recordID(102) + `","table":"sys_ui_page","recordId":"` + recordID(2) + `"}`,
		`{"id":"` + recordID(103) + `"}`,
	}}
	updatesBrowser(t, bin, s)

	out := tool(t, bin, 0, "report", origin)
	want := "Update set: Greeting work (in progress) of Dev Example on " + origin + "\n" +
		"sys_script_include Greeting (" + recordID(1) + ")\n" +
		"sys_ui_page [no name shown] (" + recordID(2) + ")\n" +
		"Records: 2; hidden: 2; entries without a sys_id: 1\n"
	if out != want {
		t.Fatalf("got\n%s\nwant\n%s", out, want)
	}

	var r struct {
		UpdateSet struct{ ID, Name string }
		Records   []struct{ Table, RecordID, Name string }
		Hidden    int
		Unnamed   int
	}
	if e := json.Unmarshal([]byte(tool(t, bin, 0, "report", origin, "--json")), &r); e != nil || r.UpdateSet.ID != acmeSet || len(r.Records) != 2 || r.Records[0].Name != "Greeting" || r.Hidden != 2 || r.Unnamed != 1 {
		t.Fatalf("%+v %v", r, e)
	}

	// Nothing but reads reached the browser, and nothing was enabled, staged or written.
	s.mu.Lock()
	slices.Sort(s.methods)
	methods := slices.Compact(slices.Clone(s.methods))
	s.mu.Unlock()
	if !slices.Equal(methods, []string{"provider.identity", "provider.updates"}) {
		t.Fatal(methods)
	}
	if _, e := os.Stat(l.Config); !os.IsNotExist(e) {
		t.Fatal("report changed the settings")
	}
	if files, _ := os.ReadDir(l.Workspace); len(files) != 0 {
		t.Fatal("report wrote a file")
	}
	if jobs := tool(t, bin, 0, "jobs", "--json"); strings.TrimSpace(jobs) != "[]" {
		t.Fatal("report staged a push", jobs)
	}
}

func TestReportWithoutAnAnswer(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	refused := func(part string) {
		t.Helper()
		out := tool(t, bin, 9, "report", origin)
		if !strings.Contains(out, part) || strings.Contains(out, "sys_script_include") || strings.Contains(out, "Records:") {
			t.Fatalf("want %q, got %s", part, out)
		}
	}
	refused("no browser is connected")
	s := &changed{noSet: true, count: 1, entries: []string{`{"id":"` + recordID(101) + `","table":"sys_script_include","recordId":"` + recordID(1) + `","name":"Greeting"}`}}
	updatesBrowser(t, bin, s)
	refused("no current update set")
	s.set(func() { s.noSet, s.refuse = false, "method_not_found" })
	refused("extension in the browser is too old")
	s.set(func() { s.refuse = "denied" })
	refused("your account may not read update sets on this instance; this usually needs an administrator role")
	s.set(func() { s.refuse, s.count = "", 4_000_000_000 })
	refused("too many entries")
	s.set(func() { s.count, s.entries = 1, append(s.entries, `{"id":"`+recordID(102)+`"}`) })
	refused("entries were added or removed while the update set was read, so nothing is shown; wait until nobody changes it and run the command again")
}
