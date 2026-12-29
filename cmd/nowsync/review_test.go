package main

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/sainishwanth/NowSync/internal/client"
	"github.com/sainishwanth/NowSync/internal/ipc"
	"github.com/sainishwanth/NowSync/internal/paths"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// reviewSetBody is the update set of the fictional review, as the browser reads it.
const reviewSetBody = `{"id":"` + acmeSet + `","name":"Greeting work","state":"in progress","isDefault":false,"scope":{"id":"44444444444444444444444444444444","name":"Acme App"}}`

func reviewBrowser(t *testing.T, bin string, s *changed) {
	t.Helper()
	tool(t, bin, 0, "host", "install", "--browser", "chrome", "--extension-id", extension)
	b := talk(t, true, bin, "chrome-extension://"+extension+"/", "--parent-window=0")
	b.reply = s.review
	b.ask("session.hello", hello("browser", "provider.register", "provider.read", "provider.identity", "provider.reviewPage"))
	b.ask("provider.register", s.identity())
}

// review answers with entries, or with overlaps when it is asked for names.
func (s *changed) review(method string, params []byte) string {
	if method != "provider.reviewPage" {
		return s.reply(method, params)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.methods = append(s.methods, method)
	var q p.ProviderReviewPageParams
	if json.Unmarshal(params, &q) != nil {
		return refusal("invalid_params")
	}
	refuse, count, set, list := s.refuse, s.count, `"updateSet":`+reviewSetBody+`,`, s.entries
	if q.Names != nil {
		refuse, count, set, list = s.refuseOverlaps, len(s.overlaps), "", s.overlaps
	} else if s.noSet || q.UpdateSetID != acmeSet {
		count, set, list = 0, "", nil
	}
	if refuse == "denied" {
		return fmt.Sprintf(`"result":{"origin":"%s","userId":"%s","updateSetId":"%s","offset":0,"access":"denied","count":0,"entries":[]}`, origin, devUser, q.UpdateSetID)
	}
	if refuse != "" {
		return refusal(refuse)
	}
	return fmt.Sprintf(`"result":{"origin":"%s","userId":"%s","updateSetId":"%s","offset":0,"access":"present","count":%d,%s"entries":[%s]}`,
		origin, devUser, q.UpdateSetID, count, set, strings.Join(list, ","))
}

func reviewRow(id int, kind, target, name, action, scope string) string {
	return fmt.Sprintf(`{"id":"%s","type":%q,"targetName":%q,"name":%q,"action":%q,"scope":%s,"replaceOnUpgrade":false,"updatedBy":"dev.example","updatedOn":"2026-01-02 03:04:05"}`,
		recordID(id), kind, target, name, action, scope)
}

const (
	acmeApp   = `{"id":"44444444444444444444444444444444","name":"Acme App"}`
	globalApp = `{"id":"global","name":"Global"}`
)

func TestParseReview(t *testing.T) {
	for _, line := range []string{"review " + origin, "review " + origin + " --json", "review " + origin + " --set " + acmeSet, "review --set " + acmeSet + " " + origin + " --json"} {
		if o, ok := parse(strings.Fields(line)); !ok || o.args[0] != origin || strings.Contains(line, "--set") != (o.set == acmeSet) {
			t.Error("refused", line)
		}
	}
	for _, line := range []string{"review", "review acmedev", "review " + origin + " x", "review " + origin + " --set", "review " + origin + " --set Default", "review " + origin + " --set " + acmeSet + "^x", "review " + origin + " --yes"} {
		if _, ok := parse(strings.Fields(line)); ok {
			t.Error("accepted", line)
		}
	}
}

func TestReview(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	greeting := "sys_script_include_" + recordID(1)
	s := &changed{count: 5, entries: []string{
		reviewRow(101, "Script Include", "Greeting", greeting, "INSERT_OR_UPDATE", acmeApp),
		strings.Replace(reviewRow(102, "Script Include", "Farewell", "sys_script_include_"+recordID(2), "DELETE", acmeApp), `Upgrade":false`, `Upgrade":true`, 1),
		reviewRow(103, "Dictionary", "Greeting text", "sys_dictionary_x_acme_app_greeting_text", "INSERT_OR_UPDATE", globalApp),
		`{"id":"` + recordID(104) + `"}`,
	}, overlaps: []string{`{"id":"` + recordID(201) + `","name":"` + greeting + `","updatedBy":"other.example","updatedOn":"2026-01-03 03:04:05","updateSet":{"id":"` + recordID(202) + `","name":"Other work","state":"in progress","scope":` + globalApp + `}}`}}
	reviewBrowser(t, bin, s)

	out := tool(t, bin, 0, "review", origin)
	want := `Update set: Greeting work (in progress), application Acme App
Instance: https://acmedev.service-now.com, read as Dev Example
Entries: 4; hidden from you: 1

Things to look at
  - 1 entry has the action DELETE.
  - 1 entry belongs to another application than the update set.
  - 1 entry is hidden from you, so this review does not cover it.
  - 1 entry names no single record, such as a dictionary entry or a form layout.
  - 1 entry does not show its name, action or application, so the checks can miss something.

Possible overlaps: the same name in another update set in progress
  - Greeting (` + greeting + `): in Other work, application Global, changed by other.example on 2026-01-03 03:04:05 UTC
  - 1 entry is hidden from you, so its name was not checked.
  - 1 name was not checked, because it is not shown or has a form that NowSync does not put into a query.

Dictionary (1)
  INSERT_OR_UPDATE Greeting text (sys_dictionary_x_acme_app_greeting_text), changed by dev.example on 2026-01-02 03:04:05 UTC, application Global

Script Include (2)
  DELETE Farewell (sys_script_include_` + recordID(2) + `), changed by dev.example on 2026-01-02 03:04:05 UTC, replace on upgrade
  INSERT_OR_UPDATE Greeting (` + greeting + `), changed by dev.example on 2026-01-02 03:04:05 UTC

[type not shown] (1)
  [action not shown] [target not shown] ([name not shown])
`
	if out != want {
		t.Fatalf("got\n%s\nwant\n%s", out, want)
	}
	if named := tool(t, bin, 0, "review", origin, "--set", acmeSet); named != want {
		t.Fatal(named)
	}

	var r p.ReviewListResult
	if e := json.Unmarshal([]byte(tool(t, bin, 0, "review", origin, "--json")), &r); e != nil || r.UpdateSet.ID != acmeSet || len(r.Entries) != 4 || r.Hidden != 1 || len(r.Attention) != 5 || len(r.Overlaps.Found) != 1 {
		t.Fatalf("%+v %v", r, e)
	}

	// Nothing but reads reached the browser, and nothing was enabled, staged or written.
	s.mu.Lock()
	slices.Sort(s.methods)
	methods := slices.Compact(slices.Clone(s.methods))
	s.mu.Unlock()
	if !slices.Equal(methods, []string{"provider.identity", "provider.reviewPage"}) {
		t.Fatal(methods)
	}
	if _, e := os.Stat(l.Config); !os.IsNotExist(e) {
		t.Fatal("the review changed the settings")
	}
	if files, _ := os.ReadDir(l.Workspace); len(files) != 0 {
		t.Fatal("the review wrote a file")
	}
	if jobs := tool(t, bin, 0, "jobs", "--json"); strings.TrimSpace(jobs) != "[]" {
		t.Fatal("the review staged a push", jobs)
	}
}

// A name must not hide a line, move the cursor or look like a line of its own.
func TestReviewShowsHiddenCharacters(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	s := &changed{count: 1, entries: []string{`{"id":"` + recordID(101) + `","type":"Script\rInclude","targetName":"a\n  DELETE fake\tx","name":"x\u001b[2K\u202e","action":"IN\u0007SERT","scope":` + acmeApp + `,"updatedBy":"\u200bdev"}`}}
	reviewBrowser(t, bin, s)
	out := tool(t, bin, 0, "review", origin)
	if strings.ContainsAny(out, "\x1b\u202e\u200b\r\t\x07") || !strings.HasSuffix(out, "\nScript<U+000D>Include (1)\n  IN<U+0007>SERT a<U+000A>  DELETE fake<U+0009>x (x<U+001B>[2K<U+202E>), changed by <U+200B>dev\n") {
		t.Fatalf("%q", out)
	}
	// JSON keeps the text for programs.
	var r p.ReviewListResult
	if e := json.Unmarshal([]byte(tool(t, bin, 0, "review", origin, "--json")), &r); e != nil || *r.Entries[0].Name != "x\x1b[2K\u202e" {
		t.Fatalf("%+v %v", r, e)
	}
}

func TestReviewWithoutEntries(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	s := &changed{}
	reviewBrowser(t, bin, s)
	if out := tool(t, bin, 0, "review", origin); !strings.HasSuffix(out, "\n\nThe instance reports no entries in this update set.\n") {
		t.Fatal(out)
	}
	s.set(func() { s.count = 3 })
	if out := tool(t, bin, 0, "review", origin); !strings.HasSuffix(out, "\n\nThe instance counts 3 entries, but it shows none of them to you. Check your roles. Reading update sets usually needs an administrator role.\n") {
		t.Fatal(out)
	}
	// A program must not take this for a finished check.
	var r p.ReviewListResult
	if e := json.Unmarshal([]byte(tool(t, bin, 0, "review", origin, "--json")), &r); e != nil || r.Hidden != 3 || r.Overlaps.Complete || r.Overlaps.NotChecked != 3 || len(r.Overlaps.Notes) != 1 {
		t.Fatalf("%+v %v", r, e)
	}
	// Without a finding, the review still does not call the set safe.
	s.set(func() {
		s.count, s.entries = 1, []string{reviewRow(101, "Script Include", "Greeting", "sys_script_include_"+recordID(1), "INSERT_OR_UPDATE", acmeApp)}
	})
	out := tool(t, bin, 0, "review", origin)
	if !strings.Contains(out, "None of the checks found something. They read this list, not the records") || !strings.Contains(out, "None found for the 1 name checked, as far as the instance shows you.") {
		t.Fatal(out)
	}
	// Overlaps that cannot be read leave the list as it is.
	s.set(func() { s.refuseOverlaps = "timeout" })
	out = tool(t, bin, 0, "review", origin)
	if strings.Contains(out, "None found") || !strings.Contains(out, "  - The check stopped early, because it took too long. Names not checked for this reason: 1.\n") || !strings.Contains(out, "Script Include (1)") {
		t.Fatal(out)
	}
}

func TestReviewTellsEmptyFromHidden(t *testing.T) {
	empty := ""
	if a, b := textOr(&empty, "target"), textOr(nil, "target"); a != "[target empty]" || b != "[target not shown]" {
		t.Fatal(a, b)
	}
}

func TestReviewChangedText(t *testing.T) {
	by, on, empty := "dev.example", "2026-01-02 03:04:05", ""
	for _, x := range []struct {
		by, on *string
		want   string
	}{{&by, &on, ", changed by dev.example on 2026-01-02 03:04:05 UTC"}, {nil, &on, ", changed on 2026-01-02 03:04:05 UTC"}, {&by, nil, ", changed by dev.example"}, {&empty, nil, ""}} {
		if got := changedText(x.by, x.on); got != x.want {
			t.Errorf("%q, want %q", got, x.want)
		}
	}
}

// A service from before the review enables everything else.
func TestReviewWithAnOlderService(t *testing.T) {
	var out, problems strings.Builder
	a := app{options: options{name: "review", args: []string{origin}}, out: &out, stderr: &problems}
	if code := a.review(t.Context(), &client.Client{}); code != 5 || out.Len() != 0 || !strings.Contains(problems.String(), "service is too old for a review; run nowsync stop") {
		t.Fatal(code, out.String(), problems.String())
	}
}

func TestReviewWithoutAnAnswer(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	refused := func(part string, args ...string) {
		t.Helper()
		out := tool(t, bin, 9, append([]string{"review", origin}, args...)...)
		if !strings.Contains(out, part) || strings.Contains(out, "Entries:") {
			t.Fatalf("want %q, got %s", part, out)
		}
	}
	refused("no browser is connected")
	s := &changed{noSet: true}
	reviewBrowser(t, bin, s)
	refused("no current update set")
	refused("could not be read just now; try again")
	refused("usually needs an administrator role")
	refused("no update set with this sys_id", "--set", recordID(9))
	refused("usually needs an administrator role", "--set", recordID(9))
	// An older extension cannot answer the question whether the account may read sets.
	s.set(func() { s.refuse = "method_not_found" })
	refused("extension in the browser is too old")
	// Most developers without an administrator role may not read update sets at all, so the current one has no name either.
	s.set(func() { s.refuse = "denied" })
	refused("your account may not read update sets on this instance; this usually needs an administrator role")
	s.set(func() { s.noSet = false })
	for outcome, part := range map[string]string{
		"method_not_found": "extension in the browser is too old",
		"not_signed_in":    "not signed in",
		"denied":           "your account may not read update sets on this instance; this usually needs an administrator role",
		"identity_changed": "the signed-in user changed",
		"too_large":        "more than 10,000 entries or more than 8 MiB of text",
	} {
		s.set(func() { s.refuse = outcome })
		refused(part)
	}
	s.set(func() {
		s.refuse, s.count, s.entries = "", 1, []string{`{"id":"` + recordID(101) + `"}`, `{"id":"` + recordID(102) + `"}`}
	})
	refused("entries were added or removed while the update set was read, so nothing is shown; wait until nobody changes it and run the command again")
	s.set(func() { s.count, s.entries = 4_000_000_000, nil })
	refused("more than 10,000 entries or more than 8 MiB of text")
}

// A connection that ends during the work is a failed request (1), not a service that cannot start (6).
func TestReviewWithALostConnection(t *testing.T) {
	private(t)
	l, e := paths.Resolve()
	if e != nil {
		t.Fatal(e)
	}
	if e = os.MkdirAll(l.Dir, 0o700); e != nil {
		t.Fatal(e)
	}
	service, e := ipc.Listen(l.Dir)
	if e != nil {
		t.Fatal(e)
	}
	defer service.Close()
	go func() {
		for {
			c, e := service.Accept()
			if e != nil {
				return
			}
			if _, e = p.ReadFrame(c); e == nil {
				p.WriteFrame(c, []byte(`{"jsonrpc":"2.0","id":1,"result":{"major":1,"minor":1,"enabled":[{"name":"review.list","version":1},{"name":"report.updates","version":1}],"disabled":[]}}`))
				p.ReadFrame(c)
			}
			c.Close()
		}
	}()
	for _, name := range []string{"review", "report"} {
		var out, problems strings.Builder
		if code := run([]string{name, origin}, &out, &problems); code != 1 || out.Len() != 0 || !strings.Contains(problems.String(), client.ErrRPC.Error()) {
			t.Error(name, code, out.String(), problems.String())
		}
	}
}
