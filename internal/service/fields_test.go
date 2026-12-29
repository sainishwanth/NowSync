package service

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/config"
	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
)

func text(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func edit(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestOpen(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "// λ\r\n")
	got := b.open("none")
	want := filepath.Join(h.options.Workspace, "acmedev", "global", "sys_script_include", "Greeting.script.js")
	if got.State != "created" || got.Route != "none" || got.Revision != "7" || got.RemoteRevision != "7" || got.Editor != nil || got.Path != want {
		t.Fatalf("%+v", got)
	}
	if text(t, got.Path) != "// λ\r\n" {
		t.Fatal("changed bytes")
	}
	if params := b.request("provider.read"); !strings.Contains(params, `"fields":["script"]`) {
		t.Fatal(params)
	}
}

func TestOpenInEditor(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	if got := b.open("ask"); got.Route != "choose" || len(got.Choices) != 0 {
		t.Fatalf("%+v", got)
	}
	e := editorFor(t, h, "neovim")
	e.register("neovim")
	if got := b.open("ask"); !sameEditors(got.Choices, "neovim") {
		t.Fatalf("%+v", got)
	}
	e.request("editor.state")
	got := b.open("neovim")
	if got.Route != "delivered" || got.Editor == nil || *got.Editor != "neovim" {
		t.Fatalf("%+v", got)
	}
	e.request("editor.state")
	if params := e.request("editor.open"); !strings.Contains(params, `"localChanges":false`) || !strings.Contains(params, `"name":"Greeting"`) {
		t.Fatal(params)
	}
	// The local version is still what the user wants to see.
	edit(t, got.Path, "mine")
	if got = b.open("neovim"); got.State != "local_changes" || *got.Cause != "disk" || got.Route != "delivered" {
		t.Fatalf("%+v", got)
	}
	if params := e.request("editor.open"); !strings.Contains(params, `"localChanges":true`) {
		t.Fatal(params)
	}
	e.on("editor.open", result(`{"opened":false}`))
	if got = b.open("neovim"); got.Route != "no_answer" {
		t.Fatalf("%+v", got)
	}
	if got = b.open("vscode"); got.Route != "not_configured" || !sameEditors(got.Choices, "neovim") {
		t.Fatalf("%+v", got)
	}
}

func TestNearestEditor(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	path := b.open("none").Path
	near, far := editorFor(t, h, "vscode"), editorFor(t, h, "vscode")
	near.ask("editor.register", `{"surface":"vscode","actions":["open","state","later"],"workspace":`+strings.TrimSuffix(strings.TrimPrefix(pathParams(filepath.Dir(path)), `{"path":`), `}`)+`}`)
	far.register("vscode")
	if got := b.open("vscode"); got.Route != "delivered" {
		t.Fatalf("%+v", got)
	}
	near.request("editor.state")
	near.request("editor.open")
	far.request("editor.state")
	if len(far.seen) != 0 {
		t.Fatal("opened in the other window")
	}
}

// An editor can connect before the workspace folder exists. It has to know the
// folder by the same path as the files that are opened later.
func TestRootBeforeTheFirstFile(t *testing.T) {
	h := hubFor(t)
	link := filepath.Join(filepath.Dir(h.options.Workspace), "link")
	if err := os.Symlink(filepath.Dir(h.options.Workspace), link); err != nil {
		t.Skip("symbolic links unavailable")
	}
	h.options.Workspace = filepath.Join(link, "not", "yet")
	e := editorFor(t, h, "vscode")
	r := e.ask("editor.register", `{"surface":"vscode","actions":["open","state"]}`).(*p.EditorRegisterReply)
	if _, err := os.Stat(h.options.Workspace); !os.IsNotExist(err) {
		t.Fatal("starting an editor created the folder")
	}
	path := browserFor(t, h, userA, "7", "one").open("none").Path
	if !strings.HasPrefix(path, r.Result.WorkspaceRoot+string(filepath.Separator)) {
		t.Fatalf("root %s, file %s", r.Result.WorkspaceRoot, path)
	}
}

func configure(t *testing.T, h *hub, c config.Config) {
	t.Helper()
	if err := config.Save(h.options.Config, c); err != nil {
		t.Fatal(err)
	}
}

func TestLaunch(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	configure(t, h, config.Config{DefaultEditor: "neovim", Editors: map[string][]string{"neovim": {exe, "$HOME", "{file}"}, "vscode": {filepath.Join(filepath.Dir(exe), "missing")}}})
	var launched [][]string
	h.launch = func(argv []string, _ string, _ func()) error { launched = append(launched, argv); return nil }
	reply := b.ask("field.open", `{`+target+`,"field":"script"}`).(*p.FieldOpenReply).Result
	if reply.Route != "launched" || *reply.Editor != "neovim" || len(launched) != 1 || launched[0][1] != "$HOME" || launched[0][2] != reply.Path {
		t.Fatalf("%+v %q", reply, launched)
	}
	// A second click while the editor starts must not start another one.
	if got := b.open("neovim"); got.Route != "launched" || len(launched) != 1 {
		t.Fatal("launched twice")
	}
	if got := b.open("vscode"); got.Route != "not_found" || !sameEditors(got.Choices, "neovim") || len(launched) != 1 {
		t.Fatalf("%+v", got)
	}
	e := editorFor(t, h, "neovim")
	e.register("neovim")
	if params := e.request("editor.open"); !strings.Contains(params, "Greeting.script.js") {
		t.Fatal(params)
	}
	second := editorFor(t, h, "neovim")
	second.register("neovim")
	if r, ok := second.ask("workspace.resolve", pathParams(reply.Path)).(*p.WorkspaceResolveReply); !ok || len(second.seen) != 0 {
		t.Fatal("delivered twice", r)
	}
}

func TestLaunchFailure(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	exe, _ := os.Executable()
	configure(t, h, config.Config{Editors: map[string][]string{"neovim": {exe}}})
	launches := 0
	h.launch = func(_ []string, _ string, failed func()) error { launches++; failed(); return nil }
	for range 2 { // An editor that exits with an error may be started again at once.
		if got := b.open("neovim"); got.Route != "launched" {
			t.Fatalf("%+v", got)
		}
	}
	if launches != 2 {
		t.Fatal(launches)
	}
	h.launch = func([]string, string, func()) error { return os.ErrPermission }
	if got := b.open("neovim"); got.Route != "not_found" {
		t.Fatalf("%+v", got)
	}
	configure(t, h, config.Config{})
	edit(t, h.options.Config, "{")
	b.refused("field.open", openWith("neovim"), "invalid_config")
}

func TestPendingOpenExpires(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	exe, _ := os.Executable()
	configure(t, h, config.Config{Editors: map[string][]string{"neovim": {exe}}})
	h.launch = func([]string, string, func()) error { return nil }
	path := b.open("neovim").Path
	h.now = func() time.Time { return time.Now().Add(61 * time.Second) }
	e := editorFor(t, h, "neovim")
	e.register("neovim")
	e.ask("workspace.resolve", pathParams(path))
	if len(e.seen) != 0 {
		t.Fatal("delivered an open the user has forgotten")
	}
}

func TestRestartBeforeClaim(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	exe, _ := os.Executable()
	configure(t, h, config.Config{Editors: map[string][]string{"neovim": {exe}}})
	h.launch = func([]string, string, func()) error { return nil }
	b.open("neovim")
	next := newHub(h.store, h.options)
	next.wait = h.wait
	e := editorFor(t, next, "neovim")
	e.register("neovim")
	e.request("editor.open")
}

func TestRefresh(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	path := b.open("none").Path
	e := editorFor(t, h, "neovim")
	e.register("neovim")
	b.on("provider.read", result(field(userA, "8", "two")))
	if got := e.refresh(path); got.State != "updated" || got.Revision != "8" || !got.RemoteChanged || text(t, path) != "two" {
		t.Fatalf("%+v", got)
	}
	if params := e.request("editor.state"); params != pathParams(path) {
		t.Fatal(params)
	}
	b.on("provider.read", result(field(userA, "9", "three")))
	e.on("editor.state", result(`{"open":true,"unsaved":true}`))
	if got := e.refresh(path); got.State != "local_changes" || *got.Cause != "unsaved" || got.Revision != "8" || got.RemoteRevision != "9" || text(t, path) != "two" {
		t.Fatalf("%+v", got)
	}
	e.on("editor.state", refuse("internal_error"))
	if got := e.refresh(path); got.State != "local_changes" || *got.Cause != "no_answer" {
		t.Fatalf("%+v", got)
	}
	h.wait.state = 20 * time.Millisecond
	e.on("editor.state", silent)
	if got := e.refresh(path); got.State != "local_changes" || *got.Cause != "no_answer" || text(t, path) != "two" {
		t.Fatalf("%+v", got)
	}
}

func TestDiffAndResolve(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	path := b.open("none").Path
	edit(t, path, "mine")
	b.on("provider.read", result(field(userA, "8", "two")))
	c := cliFor(t, h)
	d, ok := c.ask("field.diff", pathParams(path)).(*p.FieldDiffReply)
	if !ok || d.Result.Base != "one" || d.Result.Local != "mine" || d.Result.Remote != "two" || d.Result.Revision != "7" || d.Result.RemoteRevision != "8" {
		t.Fatalf("%+v", d)
	}
	if text(t, path) != "mine" {
		t.Fatal("diff wrote")
	}
	r, ok := c.ask("workspace.resolve", pathParams(path)).(*p.WorkspaceResolveReply)
	if !ok || r.Result.RecordID != recID || r.Result.State != "modified" || r.Result.Origin != origin || r.Result.Field != "script" {
		t.Fatalf("%+v", r)
	}
	edit(t, path, "latin-1 \xfc")
	c.refused("field.diff", pathParams(path), "file_unavailable")
	os.Remove(path)
	c.refused("field.diff", pathParams(path), "file_unavailable")
	c.refused("workspace.resolve", pathParams(h.options.Config), "not_in_workspace")
	big := strings.Repeat("x", 3<<20)
	b.on("provider.read", result(field(userA, "9", big)))
	if got := c.refresh(path); got.State != "created" {
		t.Fatalf("%+v", got)
	}
	c.refused("field.diff", pathParams(path), "too_large")
}

func TestUnavailableField(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	for _, access := range []string{"denied", "missing", "hidden"} {
		b.on("provider.read", result(`{`+target+`,"userId":"`+userA+`","fields":[{"field":"script","access":"`+access+`"}]}`))
		if data := b.refused("field.open", openWith("none"), "field_unavailable"); data.Access == nil || *data.Access != access {
			t.Fatal(access, data)
		}
	}
	b.on("provider.read", result(strings.Replace(field(userA, "7", secret), recID, userB, 1)))
	b.refused("field.open", openWith("none"), "invalid_reply")
	b.on("provider.read", result(strings.Replace(field(userA, "7", secret), origin, "https://other.service-now.com", 1)))
	b.refused("field.open", openWith("none"), "invalid_reply")
	b.on("provider.read", result(`{"text":"`+secret+`"}`))
	b.refused("field.open", openWith("none"), "invalid_reply")
	b.on("provider.read", refuse("not_signed_in"))
	b.refused("field.open", openWith("none"), "not_signed_in")
	b.on("provider.read", refuse("too_large"))
	b.refused("field.open", openWith("none"), "too_large")
	other := strings.Replace(openWith("none"), "acmedev", "other", 1)
	b.refused("field.open", other, "provider_unavailable")
	b.refused("field.open", strings.Replace(openWith("none"), "sys_script_include", "sys_user", 1), "unsupported_field")
	if entries, _ := os.ReadDir(h.options.Workspace); len(entries) != 0 {
		t.Fatal("wrote a refused field")
	}
}

func TestTwoBrowsers(t *testing.T) {
	h := hubFor(t)
	a := browserFor(t, h, userA, "7", "from a")
	b := browserFor(t, h, userB, "7", "from b")
	c := cliFor(t, h)
	c.refused("field.open", openWith("none"), "account_ambiguous")
	path := a.open("none").Path
	if text(t, path) != "from a" {
		t.Fatal("asked the other browser")
	}
	// The file belongs to the account it was opened with.
	a.on("provider.read", result(field(userA, "8", "again from a")))
	if got := c.refresh(path); got.State != "updated" || text(t, path) != "again from a" {
		t.Fatalf("%+v", got)
	}
	a.conn.Close()
	<-a.gone
	waitFor(t, func() bool { h.mu.Lock(); defer h.mu.Unlock(); return len(h.registrations) == 1 })
	c.refused("field.refresh", pathParams(path), "identity_changed")
	// Opening it from the browser is a deliberate choice of the other account.
	if got := b.open("none"); got.State != "updated" || text(t, path) != "from b" {
		t.Fatalf("%+v", got)
	}
	if got := c.refresh(path); got.State != "unchanged" {
		t.Fatalf("%+v", got)
	}
	b.on("provider.read", result(field(userA, "9", "switched")))
	c.refused("field.refresh", pathParams(path), "identity_changed")
}

func TestReregisteredBrowserIsNewestWithoutChangingConnection(t *testing.T) {
	h := hubFor(t)
	a := connect(t, h, "browser", "provider.register", "provider.read", "provider.identity")
	a.on("provider.read", result(field(userA, "8", "from a")))
	a.on("provider.identity", result(instance(userA)))
	register := func() string {
		return a.ask("provider.register", instance(userA)).(*p.ProviderRegisterReply).Result.Connection
	}
	connection := register()
	browserFor(t, h, userA, "7", "from b")
	c := cliFor(t, h)
	path := c.open("none").Path
	if text(t, path) != "from b" {
		t.Fatal("expected B before A registered again")
	}
	if got := register(); got != connection {
		t.Fatalf("connection changed from %q to %q", connection, got)
	}
	if got := c.refresh(path); got.State != "updated" || text(t, path) != "from a" {
		t.Fatalf("expected A after re-registration, refresh state %q", got.State)
	}
}

// The same user has a second browser, which connected last and cannot help.
func TestReadsUseAnotherBrowserOfTheUser(t *testing.T) {
	reads := []string{"provider.read", "provider.identity", "provider.capture", "provider.scope", "provider.updates", "provider.reviewPage"}
	for _, outcome := range []string{"not_signed_in", "tab_unavailable", "method_not_found"} {
		var at clock
		h, s := at.set(hubFor(t)), greeting("before")
		first := s.browser(t, h, false)
		first.on("provider.scope", result(scopeReply("")))
		first.on("provider.updates", entries(1, 1))
		first.on("provider.reviewPage", (&reviewed{}).answer)
		allowPush(t, h)
		f := first.openField(s.table, "script")
		c := connect(t, h, "cli", "scope.list", "field.open", "field.refresh", "field.diff", "field.compare", "conflict.resolve",
			"report.updates", "review.list", "edit.stage", "edit.review", "edit.commit", "job.reconcile")
		edit(t, f.Path, "after")
		job := stage(c, f.Handle, "op").JobID
		save := first.answer("provider.update")
		first.on("provider.update", refuse("timeout"))
		if j := commit(c, review(c, job)); j.State != "unknown" {
			t.Fatal(j.State)
		}
		first.on("provider.update", save)
		at.pass(settling)

		second := s.browser(t, h, false)
		for _, method := range reads {
			second.on(method, refuse(outcome))
		}
		q := pathParams(f.Path)
		s.set("script", "theirs")
		for method, params := range map[string]string{
			"field.refresh": q, "field.diff": q, "field.compare": compareParams(f.Path, "origin", origin),
			"field.open": openParams(s.table, "script"), "scope.list": listAcme, "report.updates": reportAcme, "review.list": reviewAcme,
			"job.reconcile": `{"jobId":"` + job + `"}`,
		} {
			if refused, ok := c.ask(method, params).(*p.Failure); ok {
				t.Error(outcome, method, refused.Error.Data.Outcome)
			}
		}
		if j, err := h.store.Job(1); err != nil || j.State != domain.Conflict {
			t.Error(outcome, "reconciled as", j.State, err)
		}
		c.ask("field.diff", q)
		if _, ok := c.ask("conflict.resolve", q[:len(q)-1]+`,"keep":"local","remoteRevision":"8"}`).(*p.ConflictResolveReply); !ok {
			t.Error(outcome, "conflict.resolve")
		}

		// A push goes through the browser that connected last, or not at all.
		want := map[bool]string{true: "provider_outdated", false: outcome}[outcome == "method_not_found"]
		next := stage(c, f.Handle, "next").JobID
		c.refused("edit.review", `{"jobId":"`+next+`"}`, want)
		if s.sent() != 0 {
			t.Fatal("pushed through another browser")
		}
		first.on("provider.read", refuse("tab_unavailable"))
		c.refused("field.refresh", q, want)
	}
}

// Another account is never used instead, and an answer of the instance is final.
func TestReadsStayWithTheAccount(t *testing.T) {
	h := hubFor(t)
	browserFor(t, h, userB, "7", "from b")
	a := browserFor(t, h, userA, "7", "from a")
	path := a.open("none").Path
	a.on("provider.read", refuse("not_signed_in"))
	c := cliFor(t, h)
	c.refused("field.refresh", pathParams(path), "not_signed_in")
	browserFor(t, h, userA, "7", "from a").on("provider.read", refuse("instance_unavailable"))
	a.on("provider.read", result(field(userA, "8", "newer")))
	c.refused("field.refresh", pathParams(path), "instance_unavailable")
}

// The user chooses another update set or scope. The extension then registers again,
// often in the middle of a review.
func TestSetChangeKeepsTheConnection(t *testing.T) {
	for name, tc := range map[string]struct{ old, new, problem string }{
		"update set": {`"updateSet":{"id":"` + userB, `"updateSet":{"id":"` + setA, "set_changed"},
		"set closed": {`"in progress"`, `"complete"`, "set_closed"},
		"scope":      {`"scope":{"id":"` + userB, `"scope":{"id":"` + setA, "wrong_scope"},
	} {
		h, s := hubFor(t), greeting("before")
		b, c, r := push(t, h, s, "after")
		was := b.answer("provider.identity")("")
		i := strings.TrimPrefix(strings.Replace(was, tc.old, tc.new, 1), `"result":`)
		h.mu.Lock()
		before := h.registrations[0]
		h.mu.Unlock()
		b.on("provider.identity", result(i))
		again, ok := b.ask("provider.register", i).(*p.ProviderRegisterReply)
		h.mu.Lock()
		kept := len(h.registrations) == 1 && h.registrations[0] == before
		h.mu.Unlock()
		if !ok || !kept || again.Result.Connection == "" {
			t.Fatal(name, ": connected again")
		}
		// What was approved is not what would happen now.
		if j := commit(c, r); j.State != "held" || !slices.Contains(j.Problems, tc.problem) || s.sent() != 0 {
			t.Fatal(name, j.State, j.Problems, s.sent())
		}
		if tc.problem != "set_changed" {
			continue
		}
		if r = review(c, "1"); r.ReviewID == nil || r.UpdateSet.ID != setA {
			t.Fatal(name, r.Preconditions)
		}
		if commit(c, r); s.sent() != 1 || s.updates[0].UpdateSetID != setA {
			t.Fatal(name, s.updates)
		}
	}
	// Another user or kind of instance is a new session.
	h, s := hubFor(t), greeting("before")
	b := s.browser(t, h, false)
	was := strings.TrimPrefix(b.answer("provider.identity")(""), `"result":`)
	connection := b.ask("provider.register", was).(*p.ProviderRegisterReply).Result.Connection
	for _, change := range [][2]string{{userA, setA}, {`"production":false`, `"production":true`}} {
		next := b.ask("provider.register", strings.Replace(was, change[0], change[1], 1)).(*p.ProviderRegisterReply).Result.Connection
		if next == connection {
			t.Fatal("kept the connection of another session")
		}
	}
}

// waitFor polls a conditionthat another goroutine is about to make true.
func waitFor(t *testing.T, done func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); !done(); time.Sleep(time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("condition never became true")
		}
	}
}

func TestJobText(t *testing.T) {
	h := hubFor(t)
	record, err := domain.NewTarget(origin, "sys_script_include", recID, "script")
	if err != nil {
		t.Fatal(err)
	}
	stage := func(s *store.Store) {
		_, err = s.Stage("dev", domain.Update{Target: record, Identity: domain.Identity{Principal: "dev", Generation: "1", Scope: "app", UpdateSet: "set"}, Operation: "a", Base: "b", Value: domain.Freeze([]byte("keep me"))})
	}
	if stage(h.store); err != nil {
		t.Fatal(err)
	}
	c := cliFor(t, h)
	if exported(c, "1") != "keep me" {
		t.Fatal("a staged text cannot be saved")
	}
	c.refused("job.discard", `{"jobId":"1"}`, "job_active")
	c.refused("job.discard", `{"jobId":"2"}`, "job_not_found")
	c.refused("job.discard", `{"jobId":"x"}`, "job_not_found")
	if _, err = h.store.Advance(1, domain.Staged, 1, domain.Cancel); err != nil {
		t.Fatal(err)
	}
	if r, ok := c.ask("job.export", `{"jobId":"1"}`).(*p.JobExportReply); !ok || r.Result.Text != "keep me" {
		t.Fatalf("%+v", r)
	}
	if r, ok := c.ask("job.discard", `{"jobId":"1"}`).(*p.JobDiscardReply); !ok || r.Result.State != "discarded" {
		t.Fatalf("%+v", r)
	}
	c.refused("job.export", `{"jobId":"1"}`, "no_text")
}
