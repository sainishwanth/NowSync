package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/sainishwanth/NowSync/internal/config"
	"github.com/sainishwanth/NowSync/internal/domain"
	"github.com/sainishwanth/NowSync/internal/paths"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
)

func TestParse(t *testing.T) {
	for _, line := range []string{
		"open https://acmedev.service-now.com " + sysID, "open --table t a b --field f --json", "refresh a.js", "diff --json a.js", "diff a.js --history 3", "diff --history 3 a.js --json", "diff a.js --with https://acmedevtest.service-now.com", "doctor --json", "stop", "connect",
		"job 1", "job discard 1", "job discard 1 --export f", "job discard --export f 1", "job export 1 f", "job cancel 1", "job cancel 1 --json", "job abandon 1", "job abandon 1 --yes", "job abandon --yes 1", "events --cursor 3", "config list", "config get workspace", "config set workspace",
		"host install --browser all", "host install --browser edge --extension-id x", "host status --browser chrome --json", "native-host x --parent-window=0",
	} {
		if _, ok := parse(strings.Fields(line)); !ok {
			t.Error("refused", line)
		}
	}
	for _, line := range []string{
		"open", "open a", "open a b c", "open a b --table", "open a b --shell x", "open a b --table x --table y", "refresh", "refresh a b", "diff", "doctor x", "stop now",
		"diff a b", "diff --history 3", "diff a --history", "diff a --history x", "diff a --history 0", "diff a --history 3 --history 4", "diff a --with", "diff a --with acmedevtest",
		"diff a --with acmedevtest.service-now.com", "diff a --with http://acmedevtest.service-now.com", "diff a --with https://acmedevtest.service-now.com/x", "diff a --name Greeting",
		"diff a --history 3 --with https://acmedevtest.service-now.com",
		"connect --json", "job discard", "job discard x", "job discard 1 --export", "job discard 1 2", "job remove 1", "job export 1", "job export f 1", "job export 1 --yes", "job export 1 f g", "job cancel", "job cancel x", "job cancel 1 2", "job cancel 1 --yes", "job abandon", "job abandon x", "job abandon 1 2", "job abandon 1 --force", "config", "config get", "config drop x",
		"host install", "host install --browser firefox", "host remove --browser chrome --extension-id x", "host clean --browser chrome", "native-host",
	} {
		if _, ok := parse(strings.Fields(line)); ok {
			t.Error("accepted", line)
		}
	}
	o, _ := parse([]string{"config", "set", "editor.neovim", "nvim", "--json", "{file}"})
	if o.json || !slices.Equal(o.args, []string{"editor.neovim", "nvim", "--json", "{file}"}) {
		t.Error("took an argument of the editor", o.args)
	}
}

func inProcess(t *testing.T, code int, args ...string) string {
	t.Helper()
	var out, err bytes.Buffer
	if got := run(args, &out, &err); got != code {
		t.Fatalf("%v: exit %d, want %d\n%s%s", args, got, code, out.String(), err.String())
	}
	return out.String() + err.String()
}

func TestConfigCommand(t *testing.T) {
	root := private(t)
	inProcess(t, 0, "config", "set", "default-editor", "vscode")
	if got := inProcess(t, 0, "config", "get", "default-editor"); got != "default-editor: \"vscode\"\n" {
		t.Fatal(got)
	}
	inProcess(t, 1, "config", "set", "default-editor", "nano")
	inProcess(t, 2, "config", "set", "shell", "x")
	if got := inProcess(t, 0, "config", "list"); !strings.Contains(got, filepath.Join(root, "config.json")) || !strings.Contains(got, "editor.neovim: default") {
		t.Fatal(got)
	}
	inProcess(t, 0, "config", "set", "default-editor")
	if got := inProcess(t, 0, "config", "get", "default-editor", "--json"); got != "[]\n" {
		t.Fatal(got)
	}
	if e := os.WriteFile(filepath.Join(root, "config.json"), []byte(`{"token":"private"}`), 0600); e != nil {
		t.Fatal(e)
	}
	if got := inProcess(t, 1, "config", "list"); strings.Contains(got, "private") || !strings.Contains(got, "correct or delete") {
		t.Fatal(got)
	}
}

func TestHostCommand(t *testing.T) {
	root := private(t)
	inProcess(t, 1, "host", "install", "--browser", "all", "--extension-id", extension)
	inProcess(t, 1, "host", "install", "--browser", "edge")
	var list []struct{ Browser, State, Path string }
	if e := json.Unmarshal([]byte(inProcess(t, 0, "host", "install", "--browser", "edge", "--extension-id", extension, "--json")), &list); e != nil || len(list) != 1 || list[0].State != "installed" {
		t.Fatal(list, e)
	}
	if rel, e := filepath.Rel(root, list[0].Path); e != nil || !filepath.IsLocal(rel) {
		t.Fatal("left the private root", list[0].Path)
	}
	if got := inProcess(t, 0, "host", "status", "--browser", "all"); strings.Count(got, ": missing") != 3 || !strings.Contains(got, "edge: installed "+extension) {
		t.Fatal(got)
	}
	inProcess(t, 0, "host", "remove", "--browser", "all")
	if got := inProcess(t, 0, "host", "status", "--browser", "edge"); !strings.Contains(got, "missing") {
		t.Fatal(got)
	}
}

func TestDiscardCommand(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	s, e := store.Open(l.Queue)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	target, e := domain.NewTarget(origin, "sys_script_include", sysID, "script")
	if e != nil {
		t.Fatal(e)
	}
	const script = "// private λ\r\n"
	for _, op := range []string{"held", "staged", "rejected"} {
		u := domain.Update{Target: target, Identity: domain.Identity{Principal: "dev", Generation: "1", Scope: "app", UpdateSet: "set"}, Operation: op, Base: "b", Value: domain.Freeze([]byte(script))}
		if _, e = s.Stage("cli", u); e != nil {
			t.Fatal(e)
		}
	}
	if _, e = s.Advance(1, domain.Staged, 1, domain.Cancel); e != nil {
		t.Fatal(e)
	}
	j, e := s.Job(3)
	for _, event := range []domain.Event{domain.Check, domain.ChecksPassed, domain.Approve} {
		if e == nil {
			j, e = s.Advance(3, j.State, j.Version, event)
		}
	}
	if e == nil {
		j, e = s.Dispatch(3, j.Version, func(domain.Update) error { return nil })
	}
	if e == nil {
		_, e = s.Advance(3, j.State, j.Version, domain.Refused)
	}
	if e != nil {
		t.Fatal(e)
	}
	if e = s.Close(); e != nil {
		t.Fatal(e)
	}
	file := filepath.Join(t.TempDir(), "saved.js")
	if e = os.WriteFile(file, []byte("older"), 0600); e != nil {
		t.Fatal(e)
	}
	tool(t, bin, 1, "job", "discard", "1", "--export", file)
	if fileText(t, file) != "older" || !strings.Contains(tool(t, bin, 0, "job", "1"), "held") {
		t.Fatal("lost a text")
	}
	os.Remove(file)
	if out := tool(t, bin, 0, "job", "discard", "1", "--export", file); strings.Contains(out, "private") || fileText(t, file) != script {
		t.Fatal(out)
	}
	if out := tool(t, bin, 0, "job", "1"); !strings.Contains(out, "discarded") {
		t.Fatal(out)
	}
	refused := filepath.Join(t.TempDir(), "refused.js")
	if out := tool(t, bin, 9, "job", "discard", "2", "--export", refused); !strings.Contains(out, "only held, conflict, rejected and abandoned") || !strings.Contains(out, "nowsync job cancel") {
		t.Fatal(out)
	}
	if _, e = os.Stat(refused); !os.IsNotExist(e) {
		t.Fatal("left a file for a job that was kept", e)
	}
	tool(t, bin, 8, "job", "discard", "4")

	rejected := filepath.Join(t.TempDir(), "rejected.js")
	if out := tool(t, bin, 0, "job", "discard", "3", "--export", rejected); strings.Contains(out, "private") || fileText(t, rejected) != script {
		t.Fatal(out)
	}
	if out := tool(t, bin, 0, "job", "3"); !strings.Contains(out, "discarded") {
		t.Fatal(out)
	}
}

// Every job has a way out: a staged one, a held one and one without a known result.
func TestEndAJob(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	tool(t, bin, 0, "host", "install", "--browser", "chrome", "--extension-id", extension)
	const inSet = `{"origin":"` + origin + `","user":{"id":"` + devUser + `","name":"Dev Example"},"production":false,"scope":{"id":"global","name":"Global"},"updateSet":{"id":"33333333333333333333333333333333","name":"Work","state":"in progress","isDefault":false}}`
	b := talk(t, true, bin, "chrome-extension://"+extension+"/", "--parent-window=0")
	b.reply = func(method string, _ []byte) string {
		switch method {
		case "provider.read":
			return `"result":` + stored("7", "// one\r\n")
		case "provider.identity":
			return `"result":` + inSet
		case "provider.capture":
			return `"result":{` + fieldArgs + `,"entries":[]}`
		}
		return `"error":{"code":-32000,"message":"timeout","data":{"outcome":"timeout"}}`
	}
	b.ask("session.hello", hello("browser", "provider.register", "provider.read", "provider.identity", "provider.update", "provider.capture", "field.open"))
	b.ask("provider.register", inSet)
	file := b.ask("field.open", strings.Replace(openInNeovim, "neovim", "none", 1)).(*p.FieldOpenReply).Result.Path
	write := func(text string) {
		t.Helper()
		if e := os.WriteFile(file, []byte(text), 0600); e != nil {
			t.Fatal(e)
		}
	}
	says := func(out string, parts ...string) {
		t.Helper()
		for _, part := range parts {
			if !strings.Contains(out, part) {
				t.Errorf("%q is not in %q", part, out)
			}
		}
		if strings.Contains(out, "// ") {
			t.Error("printed script text", out)
		}
	}
	e := talk(t, false, bin, "connect")
	e.ask("session.hello", hello("neovim", "edit.stage"))
	stage := func(op string) string {
		t.Helper()
		path, _ := json.Marshal(file)
		return e.ask("edit.stage", `{"path":`+string(path)+`,"intent":"explicit","operationId":"`+op+`"}`).(*p.EditStageReply).Result.JobID
	}
	saved := func(id, want string) {
		t.Helper()
		copied := filepath.Join(t.TempDir(), "copy.js")
		says(tool(t, bin, 0, "job", "export", id, copied), copied)
		if fileText(t, copied) != want {
			t.Fatal("not the exact text")
		}
		says(tool(t, bin, 1, "job", "export", id, copied), "choose a new file")
	}

	write("// mine\r\n")
	id := stage("one")
	saved(id, "// mine\r\n")
	says(tool(t, bin, 0, "job", "cancel", id), "cancelled", "nothing was sent")
	says(tool(t, bin, 0, "job", id), "discarded")
	says(tool(t, bin, 9, "job", "export", id, filepath.Join(t.TempDir(), "none.js")), "no longer holds its text", "nowsync history")
	says(tool(t, bin, 9, "job", "cancel", id), "nowsync jobs")

	id = stage("two")
	write("// later\r\n")
	says(tool(t, bin, 0, "job", "cancel", id), "held", "nowsync job export "+id, "nowsync job discard "+id)
	saved(id, "// mine\r\n")

	tool(t, bin, 0, "push", "enable", origin, "--yes")
	if out := tool(t, bin, 9, "push", file, "--yes"); !strings.Contains(out, "Job 3 unknown") {
		t.Fatal(out)
	}
	says(tool(t, bin, 9, "job", "abandon", "3"), "may already be on the instance", "may still arrive", "nowsync job reconcile 3", "--yes")
	says(tool(t, bin, 0, "job", "3"), "unknown")
	says(tool(t, bin, 0, "job", "abandon", "3", "--yes"), "may already be on the instance", "Job 3: abandoned")
	says(tool(t, bin, 0, "job", "3"), "abandoned")
	saved("3", "// later\r\n")
	says(tool(t, bin, 9, "job", "abandon", "3", "--yes"), "nowsync jobs")
	says(tool(t, bin, 9, "job", "abandon", id, "--yes"), "nowsync jobs")
	tool(t, bin, 8, "job", "abandon", "99", "--yes")
	says(tool(t, bin, 0, "job", "discard", "3"), "discarded")
}

// A push that is not made says why, and what to do.
func TestReportExplainsProblems(t *testing.T) {
	for _, tc := range []struct{ problem, want string }{
		{"default_set", "Default set"}, {"default_set_unknown", "update the extension"}, {"unresolved_push", "nowsync job reconcile"},
		{"set_scope_unknown", "cannot read which application the current update set belongs to"}, {"set_unknown", "could not be read just now"}, {"set_unknown", "try again"},
	} {
		var out, err bytes.Buffer
		a := app{out: &out, stderr: &err}
		if code := a.report(p.Job{JobID: "4", State: "held", Problems: []string{tc.problem}}); code != 9 || !strings.Contains(out.String(), tc.problem) || !strings.Contains(err.String(), tc.want) {
			t.Error(code, out.String(), err.String())
		}
	}
}

func TestDoctorProblems(t *testing.T) {
	bin := binary(t)
	l := rootFor(t)
	var r report
	if e := json.Unmarshal([]byte(tool(t, bin, 1, "doctor", "--json")), &r); e != nil {
		t.Fatal(e)
	}
	if r.Service.State != "running" || r.Workspace != l.Workspace || len(r.Hosts) != 4 || len(r.Problems) != 3 {
		t.Fatalf("%+v", r)
	}
	for _, x := range r.Problems {
		if x.Problem == "" || x.Next == "" {
			t.Error("no next step for", x.Problem)
		}
	}
	if e := os.WriteFile(l.Workspace, nil, 0600); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(l.Config, []byte("{"), 0600); e != nil {
		t.Fatal(e)
	}
	if out := tool(t, bin, 1, "doctor"); !strings.Contains(out, "not a writable folder") || !strings.Contains(out, "correct or delete") || strings.Count(out, "Next: ") != 5 {
		t.Fatal(out)
	}
}

// The hint names every editor that the setting accepts.
func TestOpenNamesEveryEditor(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	tool(t, bin, 0, "host", "install", "--browser", "chrome", "--extension-id", extension)
	chrome(t, bin)
	out := tool(t, bin, 0, "open", origin, sysID)
	if want := "default-editor " + strings.Join(config.Editors, "|") + "\n"; !strings.Contains(out, want) {
		t.Fatalf("%q is not in %q", want, out)
	}
}

func TestRefusedCommands(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	if out := tool(t, bin, 9, "open", origin+"/", sysID); !strings.Contains(out, "no browser is connected") || !strings.Contains(out, "earlier push") || !strings.Contains(out, "NowSync popup") {
		t.Fatal(out)
	}
	tool(t, bin, 2, "open", origin, "short")
	file := filepath.Join(t.TempDir(), "x.js")
	if out := tool(t, bin, 9, "refresh", file, "--json"); !strings.Contains(out, `"outcome":"not_in_workspace"`) {
		t.Fatal(out)
	}
	tool(t, bin, 9, "diff", file)
}

// Every refusal the contract knows needs words and a next step.
func TestAdvice(t *testing.T) {
	// The last check of NowSync sent nothing, so the instance cannot have refused it.
	stopped := advice["update_rejected"][0] + "; " + advice["update_rejected"][1]
	if !strings.Contains(stopped, "nothing was sent") || strings.Contains(stopped, "refused") || strings.Contains(stopped, "role") {
		t.Error(stopped)
	}
	// This job can also be rejected by a later check, and then it cannot be checked again.
	unknown := advice["delivery_unknown"][1]
	for _, part := range []string{"if the job is unknown", "possible cause", "403", "snc_required_script_writer_permission"} {
		if !strings.Contains(unknown, part) {
			t.Errorf("%q is not in %q", part, unknown)
		}
	}
	if other := advice["unsupported_field"][0]; !strings.Contains(other, "class") {
		t.Error(other)
	}
	for _, outcome := range []domain.Outcome{
		domain.ProviderUnavailable, domain.ProviderDisconnected, domain.AccountAmbiguous, domain.IdentityChanged, domain.NotSignedIn, domain.TabUnavailable, domain.InstanceUnavailable,
		domain.Timeout, domain.TooLarge, domain.InvalidReply, domain.Busy, domain.UnsupportedField, domain.NotInWorkspace, domain.FileUnavailable, domain.InvalidConfig, domain.ScopeNotFound, domain.ProviderOutdated, domain.SetUnknown, domain.ListChanged,
		// The problems of a job.
		"push_disabled", "production", "field_read_only", "provider_read_only", "scope_unknown", "wrong_scope", "set_changed", "set_closed", "default_set", "default_set_unknown", "set_scope_unknown",
		"stale_base", "no_change", "approval_expired", "capture_unknown", "delivery_unknown", "unresolved_push", "overlap_possible", "update_rejected", "not_sent",
		"wrong_state", "job_active", "no_text", "queue_full", "unsaved_edits", "no_conflict",
	} {
		if text := advice[string(outcome)]; text[0] == "" || text[1] == "" {
			t.Error("no advice for", outcome)
		}
	}
}

// NOWSYNC_ROOT must keep every folder private, or a test run could touch real work.
func TestPrivateFolders(t *testing.T) {
	root := private(t)
	l, e := paths.Resolve()
	if e != nil {
		t.Fatal(e)
	}
	for _, path := range []string{l.Queue, l.Config, l.Workspace} {
		if rel, e := filepath.Rel(root, path); e != nil || !filepath.IsLocal(rel) {
			t.Error("outside", path)
		}
	}
}

func TestPushEnable(t *testing.T) {
	private(t)
	const origin = "https://acmedev.service-now.com"
	if s := inProcess(t, 0, "push", "enable", origin, "--yes"); !strings.Contains(s, "overlap") {
		t.Fatal("missing warning")
	}
	if !strings.Contains(inProcess(t, 0, "config", "list", "--json"), origin) {
		t.Fatal("missing origin")
	}
	inProcess(t, 0, "push", "disable", origin)
}

func TestPushCommands(t *testing.T) {
	for _, line := range []string{"jobs --json", "conflict a --keep local", "history a --show 1", "push a --yes", "job reconcile 1"} {
		if _, ok := parse(strings.Fields(line)); !ok {
			t.Fatal("refused", line)
		}
	}
}
