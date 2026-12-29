package service

import (
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
	"github.com/sainishwanth/NowSync/internal/workspace"
)

// aware is a client whose review shows that only the revision has changed.
func aware(t *testing.T, h *hub, kind string) *party { return connect(t, h, kind, p.MovedRecord) }

// edited is a widget with an edited script. Its other fields belong to somebody else.
func edited(t *testing.T, h *hub) (s *saved, b *party, f p.FieldOpenResult) {
	t.Helper()
	allowPush(t, h)
	s = &saved{table: "sp_widget", revision: 7, fields: map[string]string{"script": "before", "css": ".a{}"}}
	b = s.browser(t, h, false)
	f = b.openField(s.table, "script")
	edit(t, f.Path, "after")
	return s, b, f
}

func based(t *testing.T, h *hub, path string) store.Projection {
	t.Helper()
	f, err := h.files.Resolve(path)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestRefreshTakesTheRevisionAndKeepsTheEdit(t *testing.T) {
	h := hubFor(t)
	s, _, f := edited(t, h)
	c := cliFor(t, h)
	s.set("css", ".b{}")
	got := c.refresh(f.Path)
	if got.State != "local_changes" || *got.Cause != "disk" || got.Revision != "8" || got.RemoteRevision != "8" || got.RemoteChanged || text(t, f.Path) != "after" {
		t.Fatalf("%+v", got)
	}
	if now := based(t, h, f.Path); now.Revision != "8" || string(now.Base.Bytes()) != "before" {
		t.Fatal(now.Revision)
	}
	if r := c.ask("workspace.resolve", pathParams(f.Path)).(*p.WorkspaceResolveReply).Result; r.State != "modified" {
		t.Fatal("lost the changed state: ", r.State)
	}
	// This read was the last one, so also a client that cannot tell of a move can push.
	r := review(c, stage(c, f.Handle, "op").JobID)
	if r.ReviewID == nil || r.RecordMoved != nil {
		t.Fatal(r.Preconditions, r.RecordMoved)
	}
	if j := commit(c, r); j.State != "verified" || s.sent() != 1 {
		t.Fatal(j.State, j.Problems)
	}
}

func TestRefreshOfAnotherTextKeepsTheBase(t *testing.T) {
	for name, theirs := range map[string]string{"other text": "theirs", "same as the edit": "after", "line end": "before\n"} {
		h := hubFor(t)
		s, _, f := edited(t, h)
		edit(t, f.Path, "after ")
		if name == "same as the edit" {
			theirs = "after "
		}
		s.set("script", theirs)
		c := aware(t, h, "neovim")
		if name != "same as the edit" { // The file has that text already, so there is nothing to keep.
			if got := c.refresh(f.Path); got.State != "local_changes" || got.Revision != "7" || got.RemoteRevision != "8" || !got.RemoteChanged {
				t.Fatalf("%s: %+v", name, got)
			}
		}
		if r := review(c, stage(c, f.Handle, "op").JobID); r.ReviewID != nil || r.RecordMoved != nil || r.Job.State != "conflict" || !slices.Contains(r.Preconditions, "stale_base") {
			t.Fatal(name, r.Job.State, r.Preconditions)
		}
	}
}

func compared(c *party, path string) p.FieldDiffResult {
	c.t.Helper()
	r, ok := c.ask("field.diff", pathParams(path)).(*p.FieldDiffReply)
	if !ok {
		c.t.Fatal("not compared")
	}
	return r.Result
}

func TestCompareTakesTheRevisionOnlyWithAnEdit(t *testing.T) {
	h := hubFor(t)
	s, b, f := edited(t, h)
	c := aware(t, h, "vscode")
	s.set("css", ".b{}")
	if d := compared(c, f.Path); d.Revision != "8" || d.RemoteRevision != "8" || d.Base != "before" || d.Local != "after" || d.Remote != "before" {
		t.Fatalf("%+v", d)
	}
	if based(t, h, f.Path).Revision != "8" || text(t, f.Path) != "after" {
		t.Fatal("kept the old revision")
	}
	c.refused("conflict.resolve", strings.TrimSuffix(pathParams(f.Path), "}")+`,"keep":"local","remoteRevision":"8"}`, "no_conflict")

	// Without an edit a comparison still writes nothing.
	css := b.openField(s.table, "css")
	s.set("script", "theirs")
	if d := compared(c, css.Path); d.Revision != "8" || d.RemoteRevision != "9" || based(t, h, css.Path).Revision != "8" {
		t.Fatalf("%+v", d)
	}
	// Nor with another text on the instance.
	if d := compared(c, f.Path); d.Revision != "8" || d.RemoteRevision != "9" || based(t, h, f.Path).Revision != "8" {
		t.Fatalf("%+v", d)
	}
}

// passed checks a review that found the record at revision 8 and the text of revision 7.
func passed(t *testing.T, r p.EditReviewResult) {
	t.Helper()
	if r.ReviewID == nil || r.Job.State != "awaiting_approval" || r.RemoteRevision != "8" || r.Job.BaseRevision != "8" || r.RecordMoved == nil || r.RecordMoved.FromRevision != "7" {
		t.Fatalf("%s %v %+v", r.Job.State, r.Preconditions, r.RecordMoved)
	}
}

func TestReviewNamesTheChangeOfTheRecord(t *testing.T) {
	for _, kind := range []string{"cli", "neovim", "vscode", "emacs"} {
		h := hubFor(t)
		s, b, f := edited(t, h)
		read := b.answer("provider.read")
		b.on("provider.read", func(q string) string {
			return strings.Replace(read(q), `"fields":[`, `"updatedOn":"2026-01-02 03:04:05","updatedBy":"dev.example","fields":[`, 1)
		})
		s.set("css", ".b{}")
		c := aware(t, h, kind)
		r := review(c, stage(c, f.Handle, "op").JobID)
		passed(t, r)
		if *r.RecordMoved.UpdatedBy != "dev.example" || *r.RecordMoved.UpdatedOn != "2026-01-02 03:04:05" {
			t.Fatalf("%+v", r.RecordMoved)
		}
		if j := commit(c, r); j.State != "verified" || s.updates[0].Revision != "8" || based(t, h, f.Path).Revision != "9" {
			t.Fatal(j.State, j.Problems)
		}
	}
}

// Without the capability a client would not show the line, so nothing changes for it.
func TestMoveIsAConflictForAnOlderClient(t *testing.T) {
	for _, kind := range []string{"cli", "neovim", "vscode", "emacs"} {
		h := hubFor(t)
		s, _, f := edited(t, h)
		s.set("css", ".b{}")
		old := connect(t, h, kind)
		r := review(old, stage(old, f.Handle, "op").JobID)
		if r.ReviewID != nil || r.RecordMoved != nil || r.Job.State != "conflict" || !slices.Equal(r.Preconditions, []string{"stale_base"}) || based(t, h, f.Path).Revision != "7" {
			t.Fatal(kind, r.Job.State, r.Preconditions)
		}
	}
	if slices.Contains(available("browser"), p.Capability{Name: p.MovedRecord, Version: 1}) {
		t.Fatal("offered to the browser")
	}
}

func TestAnyDoubtStaysAConflict(t *testing.T) {
	for name, change := range map[string]func(h *hub, s *saved){
		"older revision":                 func(_ *hub, s *saved) { s.revision = 6 },
		"same revision, other text":      func(_ *hub, s *saved) { s.fields["script"] = "before " },
		"an earlier push can still come": func(h *hub, s *saved) { s.set("css", ""); database(t, h, "UPDATE projections SET delivery=2") },
		"the file has a later revision":  func(h *hub, s *saved) { s.set("css", ""); database(t, h, "UPDATE projections SET revision='9'") },
		"the file has another base":      func(h *hub, s *saved) { s.set("css", ""); database(t, h, "UPDATE projections SET base=x'61'") },
	} {
		t.Run(name, func(t *testing.T) {
			h := hubFor(t)
			s, _, f := edited(t, h)
			c := aware(t, h, "cli")
			job := stage(c, f.Handle, "op").JobID
			change(h, s)
			before, err := h.store.ProjectionByID(1)
			if err != nil {
				t.Fatal(err)
			}
			r := review(c, job)
			if r.ReviewID != nil || r.RecordMoved != nil || r.Job.State != "conflict" || !slices.Contains(r.Preconditions, "stale_base") {
				t.Fatal(r.Job.State, r.Preconditions)
			}
			// It only remembers the text that it saw.
			if now, err := h.store.ProjectionByID(1); err != nil || now.Base != before.Base || now.Revision != before.Revision || now.Delivery != before.Delivery {
				t.Fatal("a refused review changed the base of the file: ", err)
			}
			// Reading again does not turn the doubt into a new base either.
			if got := c.refresh(f.Path); got.State != "local_changes" || got.Revision != before.Revision {
				t.Fatalf("%+v", got)
			}
			if d := compared(c, f.Path); d.Revision != before.Revision {
				t.Fatalf("%+v", d)
			}
		})
	}
}

// Every other check still counts, and a blocked review takes over nothing.
func TestMoveDoesNotOutweighAnotherReason(t *testing.T) {
	for problem, change := range map[string][3]string{
		"set_closed":    {"provider.identity", "in progress", "complete"},
		"wrong_scope":   {"provider.identity", `"scope":{"id":"` + userB, `"scope":{"id":"` + setA},
		"default_set":   {"provider.identity", `"isDefault":false`, `"isDefault":true`},
		"production":    {"provider.identity", `"production":false`, `"production":true`},
		"scope_unknown": {"provider.read", `"scope":{"id":"` + userB + `","name":"x_acme_app"},`, ""},
	} {
		h := hubFor(t)
		s, b, f := edited(t, h)
		c := aware(t, h, "cli")
		job := stage(c, f.Handle, "op").JobID
		s.set("css", ".b{}")
		was := b.answer(change[0])
		b.on(change[0], func(q string) string { return strings.Replace(was(q), change[1], change[2], 1) })
		r := review(c, job)
		if r.ReviewID != nil || r.Job.State != "held" || !slices.Equal(r.Preconditions, []string{problem}) || r.RecordMoved == nil || based(t, h, f.Path).Revision != "7" || r.Job.BaseRevision != "7" {
			t.Fatal(problem, r.Job.State, r.Preconditions)
		}
		// The held job goes on after the reason is gone.
		b.on(change[0], was)
		r = review(c, job)
		passed(t, r)
		if j := commit(c, r); j.State != "verified" || s.sent() != 1 {
			t.Fatal(problem, j.State, j.Problems)
		}
	}
}

// What is sent has to match the review, also when that one took a newer revision.
func TestMoveAfterTheReviewIsRefused(t *testing.T) {
	for _, during := range []bool{false, true} {
		h := hubFor(t)
		s, b, f := edited(t, h)
		c := aware(t, h, "cli")
		s.set("css", ".b{}")
		r := review(c, stage(c, f.Handle, "op").JobID)
		passed(t, r)
		if during { // between the last read of the service and the check in the browser
			b.on("provider.update", func(q string) string {
				if !strings.Contains(q, `"revision":"8"`) {
					t.Error("another revision than reviewed: ", q)
				}
				return refuse("update_rejected")("")
			})
		} else {
			s.set("css", ".c{}")
		}
		want, problem := "conflict", "stale_base"
		if during {
			want, problem = "rejected", "update_rejected"
		}
		if j := commit(c, r); j.State != want || !slices.Equal(j.Problems, []string{problem}) || s.sent() != 0 {
			t.Fatal(j.State, j.Problems, s.sent())
		}
		c.refused("edit.commit", commitParams(r), "wrong_state")
		c.refused("edit.review", `{"jobId":"1"}`, "wrong_state")
	}
}

// The edit was staged before the user read the record again, or before the service stopped.
func TestStagedJobsAfterAMove(t *testing.T) {
	for _, state := range []domain.State{domain.Staged, domain.Checking, domain.AwaitingApproval, domain.Ready, domain.Held} {
		for _, refreshed := range []bool{false, true} {
			h := hubFor(t)
			s, _, f := edited(t, h)
			c := aware(t, h, "cli")
			job := stage(c, f.Handle, "op").JobID
			if state != domain.Staged {
				review(c, job)
			}
			database(t, h, "UPDATE jobs SET state="+strconv.Itoa(int(state)))
			h = restart(t, h)
			s.browser(t, h, false)
			s.set("css", ".b{}")
			c = aware(t, h, "cli")
			if refreshed {
				c.refresh(f.Path)
			}
			r := review(c, job)
			passed(t, r)
			if j := commit(c, r); j.State != "verified" || s.sent() != 1 {
				t.Fatal(state, j.State, j.Problems)
			}
		}
	}
}

// A conflict of an earlier version is not opened again by itself. The next push works.
func TestEarlierConflictStaysOne(t *testing.T) {
	h := hubFor(t)
	s, _, f := edited(t, h)
	s.set("css", ".b{}")
	old := connect(t, h, "cli")
	review(old, stage(old, f.Handle, "op").JobID)
	h = restart(t, h)
	s.browser(t, h, false)
	c := aware(t, h, "cli")
	c.refused("edit.review", `{"jobId":"1"}`, "wrong_state")
	r := review(c, stage(c, f.Handle, "next").JobID)
	passed(t, r)
	if j := commit(c, r); j.State != "verified" {
		t.Fatal(j.State, j.Problems)
	}
	if j, err := h.store.Job(1); err != nil || j.State != domain.Conflict || j.Update.Base != "7" {
		t.Fatal(j.State, err)
	}
}

// A review that took a newer revision ends with the service like every other one, and a
// push that lost its answer is compared with the revision of its review.
func TestRestartAfterAMove(t *testing.T) {
	h := hubFor(t)
	s, b, f := edited(t, h)
	c := aware(t, h, "cli")
	s.set("css", ".b{}")
	first := review(c, stage(c, f.Handle, "op").JobID)
	passed(t, first)
	h = restart(t, h)
	b = s.browser(t, h, false)
	c = aware(t, h, "cli")
	c.refused("edit.commit", commitParams(first), "wrong_state")
	r := review(c, "1")
	if r.ReviewID == nil || r.Job.BaseRevision != "8" {
		t.Fatal(r.Preconditions)
	}
	save := b.answer("provider.update")
	b.on("provider.update", func(q string) string { save(q); return refuse("timeout")("") })
	if j := commit(c, r); j.State != "unknown" {
		t.Fatal(j.State)
	}
	h = restart(t, h)
	s.browser(t, h, false)
	c = aware(t, h, "cli")
	if j := reconciled(c, "1"); j.State != "verified" || *j.Capture != "proven" || j.BaseRevision != "8" || s.sent() != 1 {
		t.Fatal(j.State, j.Problems, s.sent())
	}
	if based(t, h, f.Path).Revision != "9" {
		t.Fatal("old base")
	}
}

// The disk fails after the file has the new revision and before its job has it.
func TestQueueFailsDuringAMove(t *testing.T) {
	h := hubFor(t)
	s, _, f := edited(t, h)
	c := aware(t, h, "cli")
	job := stage(c, f.Handle, "op").JobID
	s.set("css", ".b{}")
	database(t, h, "CREATE TRIGGER fault BEFORE UPDATE OF state ON jobs WHEN new.state="+strconv.Itoa(int(domain.AwaitingApproval))+" BEGIN SELECT RAISE(ABORT,'disk'); END")
	c.refused("edit.review", `{"jobId":"`+job+`"}`, "internal_error")
	database(t, h, "DROP TRIGGER fault")
	h = restart(t, h)
	s.browser(t, h, false)
	c = aware(t, h, "cli")
	r := review(c, job)
	passed(t, r)
	if j := commit(c, r); j.State != "verified" || s.sent() != 1 {
		t.Fatal(j.State, j.Problems)
	}
}

// The user gave up a push that can still arrive. An unchanged text proves nothing then.
func TestMoveAfterAnAbandonedPushIsAConflict(t *testing.T) {
	h, s := hubFor(t), greeting("before")
	_, late := lostPush(t, h, s)
	f, err := h.store.ProjectionByID(1)
	if err != nil {
		t.Fatal(err)
	}
	edit(t, workspace.File(f), "next")
	abandoned(connect(t, h, "cli", "job.abandon"), "1")
	s.set("description", "theirs")
	c := aware(t, h, "neovim")
	if got := c.refresh(workspace.File(f)); got.Revision != "7" || got.RemoteRevision != "8" {
		t.Fatalf("%+v", got)
	}
	if r := review(c, stage(c, "1", "next").JobID); r.ReviewID != nil || r.RecordMoved != nil || !slices.Equal(r.Preconditions, []string{"stale_base"}) {
		t.Fatal(r.Preconditions)
	}
	late()
	if got := c.refresh(workspace.File(f)); got.Revision != "7" || !got.RemoteChanged || text(t, workspace.File(f)) != "next" {
		t.Fatalf("%+v", got)
	}
}

// A comparison never waits for a push of the same field, and cannot vouch for its read then.
func TestCompareDuringAnotherOperation(t *testing.T) {
	h := hubFor(t)
	s, _, f := edited(t, h)
	s.set("css", ".b{}")
	c := aware(t, h, "neovim")
	release, err := h.exclusive(t.Context(), based(t, h, f.Path).Target)
	if err != nil {
		t.Fatal(err)
	}
	c.refused("field.diff", pathParams(f.Path), "busy")
	release()
	if d := compared(c, f.Path); d.Revision != "8" {
		t.Fatalf("%+v", d)
	}
}

// Three edited fields of one widget need nothing but the push of each, in every client.
func TestWidgetNeedsOnlyItsPushes(t *testing.T) {
	for _, kind := range []string{"cli", "neovim", "vscode", "emacs"} {
		h := hubFor(t)
		allowPush(t, h)
		s := &saved{table: "sp_widget", revision: 7, fields: map[string]string{"script": "a", "template": "b", "css": "c"}}
		b, c := s.browser(t, h, false), aware(t, h, kind)
		fields := []string{"script", "template", "css"}
		var files []p.FieldOpenResult
		for _, field := range fields {
			f := b.openField(s.table, field)
			edit(t, f.Path, "mine "+field)
			files = append(files, f)
		}
		for i, f := range files {
			r := review(c, stage(c, f.Handle, fields[i]).JobID)
			if r.ReviewID == nil || (r.RecordMoved != nil) != (i > 0) {
				t.Fatal(kind, fields[i], r.Preconditions)
			}
			if j := commit(c, r); j.State != "verified" {
				t.Fatal(kind, fields[i], j.State, j.Problems)
			}
		}
		if s.sent() != 3 || s.fields["script"] != "mine script" || s.fields["template"] != "mine template" || s.fields["css"] != "mine css" {
			t.Fatal(kind, s.fields)
		}
	}
}

// The file has taken over another text since the edit was staged. The edit has not.
func TestStagedEditIsHeldToItsOwnBase(t *testing.T) {
	h := hubFor(t)
	s, _, f := edited(t, h)
	c := aware(t, h, "vscode")
	job := stage(c, f.Handle, "op").JobID
	s.set("script", "theirs")
	edit(t, f.Path, "before")
	if got := c.refresh(f.Path); got.State != "updated" || got.Revision != "8" {
		t.Fatalf("%+v", got)
	}
	for _, revision := range []string{"8", "9"} {
		if r := review(c, job); r.ReviewID != nil || r.RecordMoved != nil || r.RemoteRevision != revision || !slices.Equal(r.Preconditions, []string{"stale_base"}) {
			t.Fatal(r.RemoteRevision, r.Preconditions)
		}
		s.set("css", ".b{}")
		database(t, h, "UPDATE jobs SET state="+strconv.Itoa(int(domain.Staged)))
	}
}
