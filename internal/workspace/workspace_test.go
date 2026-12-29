package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
	"github.com/sainishwanth/NowSync/internal/store"
)

type fixture struct {
	*Workspace
	root, queue string
}

func setup(t *testing.T) *fixture {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{root: filepath.Join(dir, "work 字"), queue: filepath.Join(dir, "state", "queue.db")}
	f.reopen(t)
	if f.root, err = Root(f.root); err != nil {
		t.Fatal(err)
	}
	return f
}

// reopen forgets everything in memory, as a restarted service does.
func (f *fixture) reopen(t *testing.T) {
	t.Helper()
	if f.Workspace != nil {
		f.store.Close()
	}
	s, err := store.Open(f.queue)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	f.Workspace = New(s)
}

const (
	idA = "11111111111111111111111111111111"
	idB = "22222222222222222222222222222222"
)

func remote(id, name, revision, text string) Remote {
	target, err := domain.NewTarget("https://acmedev.service-now.com", "sys_script_include", id, "script")
	if err != nil {
		panic(err)
	}
	return Remote{Target: target, Name: name, Scope: "x_acme_app", Principal: "dev", Revision: revision, Text: domain.Freeze([]byte(text))}
}

func clean(string) string { return "" }

func (f *fixture) write(t *testing.T, r Remote, blocked func(string) string) Result {
	t.Helper()
	got, err := f.Write(f.root, r, blocked)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func (f *fixture) path(parts ...string) string {
	return filepath.Join(append([]string{f.root, "acmedev", "x_acme_app", "sys_script_include"}, parts...)...)
}

func content(t *testing.T, path string) string {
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

func TestWrite(t *testing.T) {
	f := setup(t)
	text := "\ufeffvar a = 'λ';\r\n\tb\n\n// no newline at the end"
	got := f.write(t, remote(idA, "Greeting", "7", text), clean)
	want := f.path("Greeting.script.js")
	if got.State != Created || File(got.Projection) != want || got.Projection.Revision != "7" || got.RemoteChanged {
		t.Fatal("create", got.State, File(got.Projection))
	}
	if content(t, want) != text {
		t.Fatal("changed bytes")
	}
	if got = f.write(t, remote(idA, "Greeting", "7", text), clean); got.State != Unchanged {
		t.Fatal("repeat", got.State)
	}
	// The name is only for display: a renamed record keeps its file.
	if got = f.write(t, remote(idA, "Renamed", "8", ""), clean); got.State != Updated || !got.RemoteChanged || File(got.Projection) != want || content(t, want) != "" {
		t.Fatal("update", got.State)
	}
	entries, err := os.ReadDir(f.path())
	if err != nil || len(entries) != 1 {
		t.Fatal("left temporary files", entries, err)
	}
}

func TestLocalChanges(t *testing.T) {
	f := setup(t)
	file := File(f.write(t, remote(idA, "Greeting", "7", "one"), clean).Projection)
	edit(t, file, "mine")
	for _, r := range []Remote{remote(idA, "Greeting", "7", "one"), remote(idA, "Greeting", "8", "two")} {
		got := f.write(t, r, clean)
		if got.State != LocalChanges || got.Cause != CauseDisk || got.RemoteChanged != (r.Revision == "8") || got.Projection.Revision != "7" {
			t.Fatal(got.State, got.Cause, got.RemoteChanged, got.Projection.Revision)
		}
		if content(t, file) != "mine" || got.Projection.Base != domain.Freeze([]byte("one")) || got.Projection.Next != r.Text {
			t.Fatal("lost a version")
		}
	}
	// Taking over the server text by hand resolves it.
	edit(t, file, "two")
	if got := f.write(t, remote(idA, "Greeting", "8", "two"), clean); got.State != Updated && got.State != Unchanged || got.Projection.Revision != "8" {
		t.Fatal("not resolved", got.State)
	}
}

func TestMovedRevisionKeepsLocalChanges(t *testing.T) {
	for _, cause := range []string{CauseDisk, CauseUnsaved, CauseNoAnswer} {
		f := setup(t)
		file, want, blocked := File(f.write(t, remote(idA, "Greeting", "7", "one"), clean).Projection), "one", func(string) string { return cause }
		if cause == CauseDisk {
			edit(t, file, "mine")
			want, blocked = "mine", clean
		}
		got := f.write(t, remote(idA, "Greeting", "9", "one"), blocked)
		if got.State != LocalChanges || got.Cause != cause || got.RemoteChanged || got.Projection.Revision != "9" || content(t, file) != want {
			t.Fatal(got.State, got.Cause, got.Projection.Revision)
		}
		f.reopen(t)
		p, err := f.Resolve(file)
		if err != nil || p != got.Projection {
			t.Fatal("not stored: ", p.Revision, err)
		}
		if got = f.write(t, remote(idA, "Greeting", "8", "one"), blocked); got.Projection.Revision != "9" {
			t.Fatal("went back to an older revision")
		}
	}
}

// A held change stays known until a newer read or the user replaces it.
func TestStaleReadKeepsAHeldChange(t *testing.T) {
	f := setup(t)
	file := File(f.write(t, remote(idA, "Greeting", "7", "one"), clean).Projection)
	edit(t, file, "mine")
	f.write(t, remote(idA, "Greeting", "9", "theirs"), clean)
	want := want2(f, t, file)
	for _, r := range []Remote{remote(idA, "Greeting", "8", "one"), remote(idA, "Greeting", "9", "one"), remote(idA, "Greeting", "8", "other")} {
		if _, err := f.Write(f.root, r, clean); err != domain.StaleBase || want2(f, t, file) != want {
			t.Fatal("lost the change to an older read: ", r.Revision, err)
		}
	}
	if got := f.write(t, remote(idA, "Greeting", "10", "one"), clean); got.RemoteChanged || got.Projection.Revision != "10" {
		t.Fatal("a newer read has the text of the base again: ", got.Projection.Revision)
	}
	// Without a held change, another text at the same count is a conflict to be shown.
	if got := f.write(t, remote(idA, "Greeting", "10", "theirs"), clean); got.State != LocalChanges || !got.RemoteChanged {
		t.Fatal(got.State)
	}
}

func TestUnsavedEditor(t *testing.T) {
	f := setup(t)
	never := func(string) string { t.Error("asked about a file nobody can have open"); return "" }
	file := File(f.write(t, remote(idA, "Greeting", "7", "one"), never).Projection)
	for _, cause := range []string{CauseUnsaved, CauseNoAnswer} {
		blocked := func(path string) string {
			if path != file {
				t.Error("asked about", path)
			}
			return cause
		}
		if got := f.write(t, remote(idA, "Greeting", "8", "two"), blocked); got.State != LocalChanges || got.Cause != cause || content(t, file) != "one" {
			t.Fatal(got.State, got.Cause)
		}
	}
	if got := f.write(t, remote(idA, "Greeting", "8", "two"), clean); got.State != Updated || content(t, file) != "two" {
		t.Fatal("apply", got.State)
	}
	asked := false
	matched := func(string) string { asked = true; return CauseUnsaved }
	if got := f.write(t, remote(idA, "Greeting", "9", "two"), matched); !asked || got.State != LocalChanges || got.Cause != CauseUnsaved || content(t, file) != "two" {
		t.Fatal("unsaved buffer ignored", asked, got.State, got.Cause)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if got := f.write(t, remote(idA, "Greeting", "8", "two"), clean); got.State != Created || content(t, file) != "two" {
		t.Fatal("deleted file", got.State)
	}
}

func TestEditDuringWrite(t *testing.T) {
	f := setup(t)
	file := File(f.write(t, remote(idA, "Greeting", "7", "one"), clean).Projection)
	f.boundary = func(step string) {
		if step == "staged" {
			edit(t, file, "typed just now")
		}
	}
	got := f.write(t, remote(idA, "Greeting", "8", "two"), clean)
	if got.State != LocalChanges || content(t, file) != "typed just now" {
		t.Fatal("overwrote a concurrent save", got.State)
	}
}

func TestCrash(t *testing.T) {
	for _, step := range []string{"staged", "renamed"} {
		for _, first := range []bool{true, false} {
			f := setup(t)
			if !first {
				f.write(t, remote(idA, "Greeting", "7", "one"), clean)
			}
			f.boundary = func(at string) {
				if at == step {
					panic("crash")
				}
			}
			func() {
				defer func() { recover() }()
				f.Write(f.root, remote(idA, "Greeting", "8", "two"), clean)
				t.Error("survived")
			}()
			f.reopen(t)
			file := f.path("Greeting.script.js")
			if step == "renamed" {
				p, err := f.Resolve(file)
				if err != nil || p.Revision != "8" || p.Base != domain.Freeze([]byte("two")) {
					t.Fatal("forgot the finished rename", first, p.Revision, err)
				}
			}
			got := f.write(t, remote(idA, "Greeting", "9", "three"), clean)
			if got.State == LocalChanges || content(t, file) != "three" {
				t.Fatal("mistook its own write for a local edit", step, first, got.State)
			}
			if entries, _ := os.ReadDir(f.path()); len(entries) != 1 {
				t.Fatal("left temporary files", entries)
			}
		}
	}
}

// Resolve completes an interrupted write without the lock of the field, so a refresh
// can record a newer text while Resolve compares the file.
func TestResolveConfirmsOnlyTheTextItRead(t *testing.T) {
	f := setup(t)
	p := f.write(t, remote(idA, "Greeting", "7", "one"), clean).Projection
	file, next := File(p), domain.Freeze([]byte("three"))
	edit(t, file, "two")
	if err := f.store.Expect(p.ID, p.Name, p.Principal, "8", domain.Freeze([]byte("two"))); err != nil {
		t.Fatal(err)
	}
	if err := f.store.Begin(p.ID); err != nil {
		t.Fatal(err)
	}
	f.boundary = func(at string) {
		if at == "compared" {
			if err := f.store.Expect(p.ID, p.Name, p.Principal, "9", next); err != nil {
				t.Fatal(err)
			}
		}
	}
	got, err := f.Resolve(file)
	if err != nil || got.Revision != "7" || got.Base != p.Base || got.NextRevision != "9" || got.Next != next {
		t.Fatal("confirmed a text that the file never had: ", got.Revision, err)
	}
}

// A refresh kept the file because of its edit. Then the user puts the text of the instance
// into the file. Only a refresh takes that as the new base, because it asks the editors.
func TestTakenOverTextNeedsARefresh(t *testing.T) {
	for _, cause := range []string{"", CauseUnsaved, CauseNoAnswer} {
		f := setup(t)
		file := File(f.write(t, remote(idA, "Greeting", "7", "one"), clean).Projection)
		edit(t, file, "mine")
		f.write(t, remote(idA, "Greeting", "8", "two"), clean)
		edit(t, file, "two")
		f.reopen(t)
		if p, err := f.Resolve(file); err != nil || p.Revision != "7" || p.NextRevision != "8" {
			t.Fatal("a lookup settled the text: ", p.Revision, err)
		}
		got := f.write(t, remote(idA, "Greeting", "9", "three"), func(string) string { return cause })
		if cause == "" && (got.State != Updated || got.Projection.Revision != "9" || content(t, file) != "three") {
			t.Fatal("a false local change: ", got.State, got.Projection.Revision)
		}
		if cause != "" && (got.State != LocalChanges || got.Projection.Revision != "7" || content(t, file) != "two") {
			t.Fatal("ignored the editor: ", got.State, got.Projection.Revision)
		}
	}
}

// A comparison saw a text that the file has by chance. That is not a write which was
// interrupted, so a read that contradicts it does not settle it and then replace the file.
func TestStaleReadDoesNotSettleASeenText(t *testing.T) {
	for _, r := range []Remote{remote(idA, "Greeting", "7", "one"), remote(idA, "Greeting", "8", "one"), remote(idA, "Greeting", "7", "other"), remote(idA, "Greeting", "8", "other")} {
		f := setup(t)
		p := f.write(t, remote(idA, "Greeting", "7", "one"), clean).Projection
		file, two := File(p), domain.Freeze([]byte("two"))
		edit(t, file, "two")
		if _, err := f.store.See(p.ID, two, "8"); err != nil {
			t.Fatal(err)
		}
		f.reopen(t)
		seen := want2(f, t, file)
		got, err := f.Write(f.root, r, clean)
		if r.Revision == "8" && r.Text != p.Base {
			// Still a conflict, now with the text that was read last.
			if err != nil || got.State != LocalChanges || got.Projection.Base != p.Base || got.Projection.Revision != "7" {
				t.Fatal("took over the text: ", got.State, got.Projection.Revision, err)
			}
		} else if err != domain.StaleBase || want2(f, t, file) != seen {
			t.Fatal("accepted a stale read: ", r.Revision, got.State, err)
		}
		if content(t, file) != "two" {
			t.Fatal("replaced the file: ", content(t, file))
		}
		if _, err = f.store.See(p.ID, two, "8"); err != nil {
			t.Fatal(err)
		}
		if got = f.write(t, remote(idA, "Greeting", "8", "two"), clean); got.State == LocalChanges || got.Projection.Revision != "8" || got.Projection.Base != two {
			t.Fatal("the same read again settles it: ", got.State, got.Projection.Revision)
		}
	}
}

func TestLateAbandonedPushCannotOverwriteRestoredBase(t *testing.T) {
	for _, discard := range []bool{false, true} {
		f := setup(t)
		before := remote(idA, "Greeting", "7", "before")
		after := remote(idA, "Greeting", "8", "after")
		p := f.write(t, before, clean).Projection
		edit(t, File(p), "after")
		u := domain.Update{Target: p.Target, Operation: "op", Base: p.Revision, Before: p.Base, Value: after.Text,
			Identity: domain.Identity{Principal: p.Principal, Generation: "1", Scope: "app", UpdateSet: "set"}}
		id, _, err := f.store.StageEdit("a", u, p.ID, []byte("{}"))
		if err != nil {
			t.Fatal(err)
		}
		j, err := f.store.Job(id)
		if err != nil {
			t.Fatal(err)
		}
		for _, event := range []domain.Event{domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Uncertain, domain.Abandon} {
			if event == domain.Dispatch {
				j.Update.Entries = "{}"
				j, err = f.store.DispatchEdit(j, []byte("{}"), func(domain.Update) error { return nil })
			} else {
				j, err = f.store.Advance(j.ID, j.State, j.Version, event)
			}
			if err != nil {
				t.Fatal(err)
			}
		}
		if discard {
			if err = f.store.Discard(id); err != nil {
				t.Fatal(err)
			}
		}
		edit(t, File(p), "before")
		f.reopen(t)
		for _, rev := range []string{"7", "8"} {
			before.Revision = rev
			got := f.write(t, before, clean)
			if got.State != LocalChanges || got.Projection.Delivery != store.Doubtful {
				t.Error("forgot restored edit", rev, got.State)
			}
			f.reopen(t)
			if stored, err := f.Resolve(File(p)); err != nil || stored.Delivery != store.Doubtful {
				t.Fatal("lost guard on restart", rev, err)
			}
		}
		after.Revision = "9"
		if got := f.write(t, after, clean); got.State != LocalChanges || got.Cause != CauseDisk || content(t, File(p)) != "before" {
			t.Errorf("late delivery overwrote restored base (discard=%t): %s", discard, got.State)
		}
	}
}

func TestCollisions(t *testing.T) {
	f := setup(t)
	a := f.write(t, remote(idA, "Greeting", "7", "a"), clean)
	b := f.write(t, remote(idB, "greeting", "1", "b"), clean)
	if File(b.Projection) != f.path("greeting-22222222.script.js") || content(t, File(a.Projection)) != "a" {
		t.Fatal("case-fold collision", b.Projection.Path)
	}
	foreign := f.path("Other.script.js")
	edit(t, foreign, "not ours")
	c := f.write(t, remote("33333333333333333333333333333333", "Other", "1", "c"), clean)
	if File(c.Projection) != f.path("Other-33333333.script.js") || content(t, foreign) != "not ours" {
		t.Fatal("took over an unknown file", c.Projection.Path)
	}
}

func TestSafeNames(t *testing.T) {
	for name, want := range map[string]string{
		"Greeting": "Greeting", "My Util-2_x.y": "My Util-2_x.y", "../../etc/passwd": "_.._etc_passwd", "..": "unnamed", "": "unnamed", "   ": "unnamed",
		`a\b:c*d?e"f<g>h|i`: "a_b_c_d_e_f_g_h_i", "CON": "_CON", "nul": "_nul", "com1.x": "_com1.x", "LPT9 ": "_LPT9", "console": "console",
		".hidden": "hidden", "trail. .": "trail", "a\x00\nb": "a__b", "Grüße": "Gr__e", "%PATH%": "_PATH_", "-rf": "-rf",
	} {
		if got := safe(name); got != want {
			t.Errorf("%q became %q, want %q", name, got, want)
		}
	}
	if got := safe(strings.Repeat("x", 300)); len(got) != 80 {
		t.Error("length", len(got))
	}
}

func TestHostileNames(t *testing.T) {
	f := setup(t)
	r := remote(idA, "../../../evil", "1", "x")
	r.Scope = ".."
	got := f.write(t, r, clean)
	rel, err := filepath.Rel(f.root, File(got.Projection))
	if err != nil || !filepath.IsLocal(rel) || strings.Count(filepath.ToSlash(rel), "/") != 3 {
		t.Fatal("escaped", rel)
	}
}

func TestSymlinks(t *testing.T) {
	f := setup(t)
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(f.root, "acmedev")); err != nil {
		if runtime.GOOS == "windows" {
			t.Skip("creating symlinks needs a privilege on Windows")
		}
		t.Fatal(err)
	}
	if _, err := f.Write(f.root, remote(idA, "Greeting", "1", "x"), clean); !errors.Is(err, domain.FileUnavailable) {
		t.Fatal("followed a linked directory", err)
	}
	if entries, _ := os.ReadDir(outside); len(entries) != 0 {
		t.Fatal("wrote outside the workspace")
	}
	if err := os.Remove(filepath.Join(f.root, "acmedev")); err != nil {
		t.Fatal(err)
	}
	file := File(f.write(t, remote(idA, "Greeting", "1", "x"), clean).Projection)
	victim := filepath.Join(outside, "victim")
	edit(t, victim, "x")
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(victim, file); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write(f.root, remote(idA, "Greeting", "2", "y"), clean); !errors.Is(err, domain.FileUnavailable) || content(t, victim) != "x" {
		t.Fatal("followed a linked file", err)
	}
}

func TestResolve(t *testing.T) {
	f := setup(t)
	want := f.write(t, remote(idA, "Greeting", "7", "one"), clean).Projection
	file := File(want)
	if p, err := f.Resolve(file); err != nil || p != want {
		t.Fatal(err)
	}
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(f.root, link); err == nil {
		if p, err := f.Resolve(filepath.Join(link, filepath.FromSlash(want.Path))); err != nil || p.ID != want.ID {
			t.Fatal("not found through a linked folder", err)
		}
	} else if runtime.GOOS != "windows" {
		t.Fatal(err)
	}
	edit(t, f.path("Unknown.script.js"), "")
	for _, path := range []string{f.path("Unknown.script.js"), f.root, "Greeting.script.js", filepath.Join(f.root, "..", "Greeting.script.js"), filepath.Join(f.root, "none", "x.js")} {
		if _, err := f.Resolve(path); !errors.Is(err, domain.NotInWorkspace) {
			t.Error("resolved", path, err)
		}
	}
	states := func(want string) {
		t.Helper()
		_, state, err := f.Local(want2(f, t, file))
		if err != nil || state != want {
			t.Fatal(state, err)
		}
	}
	states(Synced)
	edit(t, file, "mine")
	states(Modified)
	os.Remove(file)
	states(Missing)
}

func want2(f *fixture, t *testing.T, file string) store.Projection {
	p, err := f.Resolve(file)
	if err != nil {
		t.Fatal(err)
	}
	return p
}
