package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
	"github.com/sainishwanth/NowSync/internal/paths"
	"github.com/sainishwanth/NowSync/internal/store"
)

func TestParse(t *testing.T) {
	for _, line := range []string{
		"open https://acmedev.service-now.com " + sysID, "open --table t a b --field f --json", "refresh a.js", "diff --json a.js", "diff a.js --history 3", "diff --history 3 a.js --json", "diff a.js --with https://acmedevtest.service-now.com", "doctor --json", "stop", "connect",
		"job 1", "job discard 1", "job discard 1 --export f", "job discard --export f 1", "events --cursor 3", "config list", "config get workspace", "config set workspace",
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
		"connect --json", "job discard", "job discard x", "job discard 1 --export", "job discard 1 2", "job remove 1", "config", "config get", "config drop x",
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
	inProcess(t, 1, "config", "set", "default-editor", "emacs")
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
	if out := tool(t, bin, 9, "job", "discard", "2"); !strings.Contains(out, "only held, conflict and rejected") {
		t.Fatal(out)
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

func TestRefusedCommands(t *testing.T) {
	bin := binary(t)
	rootFor(t)
	if out := tool(t, bin, 9, "open", origin+"/", sysID); !strings.Contains(out, "no browser is connected") {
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
	for _, outcome := range []domain.Outcome{
		domain.ProviderUnavailable, domain.ProviderDisconnected, domain.AccountAmbiguous, domain.IdentityChanged, domain.NotSignedIn, domain.TabUnavailable, domain.InstanceUnavailable,
		domain.Timeout, domain.TooLarge, domain.InvalidReply, domain.Busy, domain.UnsupportedField, domain.NotInWorkspace, domain.FileUnavailable, domain.InvalidConfig, domain.ScopeNotFound, domain.ProviderOutdated, domain.SetUnknown,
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
