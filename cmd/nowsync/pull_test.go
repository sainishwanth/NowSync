package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const acmeScope = "44444444444444444444444444444444"

type scopeRecord struct{ table, id, name string }

// scoped is a fictional instance with one application scope, x_acme_app.
type scoped struct {
	mu         sync.Mutex
	records    []scopeRecord
	refuse     map[string]string // sys_id or table to the outcome it gets
	production bool
	text       string
	hold       chan struct{} // reads wait until it is closed
	reads      []string      // the sys_id of every read, in order
	open, most int
}

func (s *scoped) started() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.reads)
}

func (s *scoped) identity() string {
	return fmt.Sprintf(`{"origin":"%s","user":{"id":"%s","name":"Dev Example"},"production":%t}`, origin, devUser, s.production)
}

func refusal(outcome string) string {
	return `"error":{"code":-32000,"message":"refused","data":{"outcome":"` + outcome + `"}}`
}

func (s *scoped) reply(method string, params []byte) string {
	var q struct {
		Table, RecordID, Scope, ScopeID string
		Fields                          []string
		Offset, Limit                   int
	}
	json.Unmarshal(params, &q)
	head := `"result":{"origin":"` + origin + `","userId":"` + devUser + `"`
	switch method {
	case "provider.identity":
		return `"result":` + s.identity()
	case "provider.scope":
		if q.Scope != "x_acme_app" {
			return head + `,"access":"missing","tables":[]}`
		}
		var tables []string
		for i, r := range s.records {
			if !slices.ContainsFunc(s.records[:i], func(x scopeRecord) bool { return x.table == r.table }) {
				n := 0
				for _, x := range s.records {
					if x.table == r.table {
						n++
					}
				}
				tables = append(tables, fmt.Sprintf(`{"table":"%s","count":%d}`, r.table, n))
			}
		}
		return head + `,"access":"present","scope":{"id":"` + acmeScope + `","name":"x_acme_app"},"tables":[` + strings.Join(tables, ",") + `]}`
	case "provider.list":
		if outcome := s.refuse[q.Table]; outcome != "" {
			return refusal(outcome)
		}
		var list []string
		for _, r := range s.records {
			if r.table == q.Table {
				list = append(list, `{"id":"`+r.id+`","name":"`+r.name+`"}`)
			}
		}
		return head + fmt.Sprintf(`,"access":"present","table":"%s","scopeId":"%s","offset":%d,"records":[%s]}`, q.Table, q.ScopeID, q.Offset, strings.Join(list, ","))
	case "provider.read":
		s.mu.Lock()
		s.reads = append(s.reads, q.RecordID)
		s.open++
		s.most = max(s.most, s.open)
		s.mu.Unlock()
		if s.hold != nil {
			<-s.hold
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.open--
		if outcome := s.refuse[q.RecordID]; outcome != "" {
			return refusal(outcome)
		}
		name := ""
		for _, r := range s.records {
			if r.id == q.RecordID {
				name = r.name
			}
		}
		text, _ := json.Marshal(s.text)
		return head + `,"table":"` + q.Table + `","recordId":"` + q.RecordID + `","name":"` + name + `","revision":"7","scope":{"id":"` + acmeScope +
			`","name":"x_acme_app"},"fields":[{"field":"` + q.Fields[0] + `","access":"present","text":` + string(text) + `}]}`
	}
	return refusal("method_not_found")
}

func scopeBrowser(t *testing.T, bin string, s *scoped) {
	t.Helper()
	tool(t, bin, 0, "host", "install", "--browser", "chrome", "--extension-id", extension)
	b := talk(t, true, bin, "chrome-extension://"+extension+"/", "--parent-window=0")
	b.reply = s.reply
	b.ask("session.hello", hello("browser", "provider.register", "provider.read", "provider.identity", "provider.scope", "provider.list"))
	b.ask("provider.register", s.identity())
}

func recordID(n int) string { return fmt.Sprintf("%032x", n) }

func includes(n int) (list []scopeRecord) {
	for i := range n {
		list = append(list, scopeRecord{"sys_script_include", recordID(i + 1), fmt.Sprintf("Greeting%d", i+1)})
	}
	return list
}

// starting returns the lines that begin with one of the results.
func starting(out, prefix string) (list []string) {
	for line := range strings.Lines(out) {
		if strings.HasPrefix(line, prefix) {
			list = append(list, strings.TrimSpace(line))
		}
	}
	return list
}

func TestParsePull(t *testing.T) {
	for _, line := range []string{"pull " + origin + " x_acme_app", "pull " + origin + " global --json"} {
		if o, ok := parse(strings.Fields(line)); !ok || o.args[0] != origin {
			t.Error("refused", line)
		}
	}
	for _, line := range []string{"pull", "pull " + origin, "pull acmedev global", "pull " + origin + " a b", "pull " + origin + " *", "pull " + origin + " --all",
		"pull " + origin + " a^ORb", "pull " + origin + "/x global"} {
		if _, ok := parse(strings.Fields(line)); ok {
			t.Error("accepted", line)
		}
	}
}

func TestPull(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	// A production instance can be pulled.
	s := &scoped{production: true, text: "// one\r\n", records: append(includes(2), scopeRecord{"sp_widget", recordID(8), "Card"}, scopeRecord{"sys_ui_policy", recordID(9), "Page"})}
	scopeBrowser(t, bin, s)

	out := tool(t, bin, 0, "pull", origin, "x_acme_app")
	if len(starting(out, "opened: ")) != 7 || !strings.Contains(out, "Opened all 7 supported fields") {
		t.Fatal(out)
	}
	if skipped := starting(out, "skipped: "); len(skipped) != 1 || !strings.Contains(skipped[0], "sys_ui_policy") {
		t.Fatal(out)
	}
	folder := filepath.Join(l.Workspace, "acmedev", "x_acme_app")
	first := filepath.Join(folder, "sys_script_include", "Greeting1.script.js")
	for _, file := range []string{first, filepath.Join(folder, "sp_widget", "Card.template.html"), filepath.Join(folder, "sp_widget", "Card.css.css")} {
		if fileText(t, file) != "// one\r\n" {
			t.Fatal(file)
		}
	}
	if _, e := os.Stat(filepath.Join(folder, "sys_ui_policy")); !os.IsNotExist(e) {
		t.Fatal("wrote an unsupported table")
	}
	if _, e := os.Stat(l.Config); !os.IsNotExist(e) {
		t.Fatal("pull changed the settings")
	}
	if jobs := tool(t, bin, 0, "jobs", "--json"); strings.TrimSpace(jobs) != "[]" {
		t.Fatal("pull staged a push", jobs)
	}

	// Local edits survive, like with refresh.
	if e := os.WriteFile(first, []byte("// mine\r\n"), 0600); e != nil {
		t.Fatal(e)
	}
	s.mu.Lock()
	s.text = "// two\r\n"
	s.mu.Unlock()
	out = tool(t, bin, 1, "pull", origin, "x_acme_app")
	// The command prints the real path. A Windows temporary folder can have a short name.
	real, e := filepath.EvalSymlinks(first)
	if e != nil {
		t.Fatal(e)
	}
	if kept := starting(out, "kept: "); len(kept) != 1 || !strings.Contains(kept[0], real) || !strings.Contains(kept[0], "local edits") {
		t.Fatal(out)
	}
	if strings.Contains(out, "Opened all") || strings.Contains(out, "// ") || fileText(t, first) != "// mine\r\n" {
		t.Fatal(out)
	}
	if fileText(t, filepath.Join(folder, "sys_script_include", "Greeting2.script.js")) != "// two\r\n" {
		t.Fatal("not updated")
	}

	out = tool(t, bin, 9, "pull", origin, "x_acme_typo")
	if !strings.Contains(out, "scope") || strings.Contains(out, "Opened") {
		t.Fatal(out)
	}
}

func TestPullNamesEveryFailure(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	s := &scoped{records: append(includes(6), scopeRecord{"sys_script", recordID(20), "Rule"}, scopeRecord{"sys_ui_script", recordID(21), "Shared"}),
		refuse: map[string]string{recordID(1): "instance_unavailable", recordID(5): "too_large", "sys_script": "timeout"}}
	scopeBrowser(t, bin, s)
	out := tool(t, bin, 1, "pull", origin, "x_acme_app")
	failed := strings.Join(starting(out, "failed: "), "\n")
	for _, part := range []string{recordID(1), "did not answer the browser", recordID(5), "too large", "sys_script:", "in time"} {
		if !strings.Contains(failed, part) {
			t.Fatalf("%q is missing\n%s", part, out)
		}
	}
	if strings.Count(failed, "\n") != 2 || len(starting(out, "opened: ")) != 5 || strings.Contains(out, "Opened all") || !strings.Contains(out, "Opened 5 of 7") {
		t.Fatal(out)
	}
	var r struct {
		Fields   []struct{ RecordID, Result, Outcome string }
		Problems []p.ScopeProblem
	}
	if e := json.Unmarshal([]byte(tool(t, bin, 1, "pull", origin, "x_acme_app", "--json")), &r); e != nil || len(r.Fields) != 7 || len(r.Problems) != 1 {
		t.Fatalf("%+v %v", r, e)
	}
	if r.Fields[0].Result != "failed" || r.Fields[0].Outcome != "instance_unavailable" || r.Fields[1].Result != "opened" {
		t.Fatalf("%+v", r.Fields)
	}
}

// waitFor returns when ready does, or fails the test.
func waitFor(t *testing.T, what string, ready func() bool) {
	t.Helper()
	for end := time.Now().Add(20 * time.Second); !ready(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("never: ", what)
		}
	}
}

// output can be read while the command still writes it.
type output struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (o *output) Write(b []byte) (int, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.b.Write(b)
}

func (o *output) String() string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.b.String()
}

func TestPullStopsWhenInterrupted(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("a test cannot interrupt one process on Windows")
	}
	bin := binary(t)
	rootFor(t)
	s := &scoped{records: includes(10), hold: make(chan struct{})}
	scopeBrowser(t, bin, s)
	var out output
	cmd := command(bin, "pull", origin, "x_acme_app")
	cmd.Stdout, cmd.Stderr = &out, &out
	if e := cmd.Start(); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "four reads", func() bool { return s.started() >= 4 })
	// A fifth read would arrive here if there were no limit.
	time.Sleep(200 * time.Millisecond)
	if n := s.started(); n != 4 {
		t.Fatal("reads in flight:", n)
	}
	if e := cmd.Process.Signal(os.Interrupt); e != nil {
		t.Fatal(e)
	}
	waitFor(t, "the cancel message", func() bool { return strings.Contains(out.String(), "Cancelled") })
	close(s.hold)
	cmd.Wait()
	if cmd.ProcessState.ExitCode() != 1 {
		t.Fatal(cmd.ProcessState, out.String())
	}
	if len(starting(out.String(), "opened: ")) != 4 || len(starting(out.String(), "cancelled: ")) != 6 || strings.Contains(out.String(), "Opened all") {
		t.Fatal(out.String())
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	slices.Sort(s.reads)
	if len(slices.Compact(slices.Clone(s.reads))) != 4 || len(s.reads) != 4 {
		t.Fatal("sent again or started after the cancel", s.reads)
	}
}

func TestPullReadsFourAtATime(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	s := &scoped{records: includes(30)}
	scopeBrowser(t, bin, s)
	tool(t, bin, 0, "pull", origin, "x_acme_app")
	if s.most > 4 || len(s.reads) != 30 {
		t.Fatal(s.most, len(s.reads))
	}
}
