package service

import (
	"slices"
	"strconv"
	"testing"

	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/workspace"
)

// refusedAsStale is a review that must not be approved.
func refusedAsStale(t *testing.T, r p.EditReviewResult) {
	t.Helper()
	if r.ReviewID != nil || r.RecordMoved != nil || r.Job.State != "conflict" || !slices.Equal(r.Preconditions, []string{"stale_base"}) {
		t.Fatal(r.Job.State, r.Preconditions, r.RecordMoved)
	}
}

// fileOf is the first opened file.
func fileOf(t *testing.T, h *hub) string {
	t.Helper()
	f, err := h.store.ProjectionByID(1)
	if err != nil {
		t.Fatal(err)
	}
	return workspace.File(f)
}

// decided is the user's choice to keep the file.
func decided(c *party, path string) {
	c.t.Helper()
	d := compared(c, path)
	if _, ok := c.ask("conflict.resolve", keep(path, "local", d.RemoteRevision)).(*p.ConflictResolveReply); !ok {
		c.t.Fatal("not resolved")
	}
}

// The text of the field was changed without a new revision. Whatever read it, a later
// read of the old text at that revision is no reason to forget it.
func TestSeenConflictIsRemembered(t *testing.T) {
	for name, see := range map[string]func(c *party, s *saved, f p.FieldOpenResult, theirs func()){
		"refresh": func(c *party, s *saved, f p.FieldOpenResult, theirs func()) {
			theirs()
			if !c.refresh(f.Path).RemoteChanged {
				c.t.Fatal("missed the change")
			}
		},
		"diff": func(c *party, s *saved, f p.FieldOpenResult, theirs func()) {
			theirs()
			if compared(c, f.Path).Remote != "theirs" {
				c.t.Fatal("missed the change")
			}
		},
		"review": func(c *party, s *saved, f p.FieldOpenResult, theirs func()) {
			theirs()
			refusedAsStale(c.t, review(c, stage(c, f.Handle, "first").JobID))
		},
		"commit": func(c *party, s *saved, f p.FieldOpenResult, theirs func()) {
			r := review(c, stage(c, f.Handle, "first").JobID)
			theirs()
			if j := commit(c, r); j.State != "conflict" {
				c.t.Fatal(j.State, j.Problems)
			}
		},
		"resolve": func(c *party, s *saved, f p.FieldOpenResult, theirs func()) {
			compared(c, f.Path)
			theirs()
			c.refused("conflict.resolve", keep(f.Path, "local", "8"), "stale_base")
		},
	} {
		for _, end := range []string{"decision", "newer revision"} {
			t.Run(name+", "+end, func(t *testing.T) {
				h := hubFor(t)
				s, b, f := edited(t, h)
				c := aware(t, h, "cli")
				s.set("css", ".b{}")
				read := b.answer("provider.read")
				old := read(`{"table":"sp_widget","fields":["script"]}`)
				see(c, s, f, func() { s.mu.Lock(); s.fields["script"] = "theirs"; s.mu.Unlock() })

				h = restart(t, h)
				b = s.browser(t, h, false)
				c = aware(t, h, "cli")
				read = b.answer("provider.read")
				b.on("provider.read", func(string) string { return old })
				refusedAsStale(t, review(c, stage(c, f.Handle, "second").JobID))
				c.refused("field.refresh", pathParams(f.Path), "stale_base")
				c.refused("field.diff", pathParams(f.Path), "stale_base")

				b.on("provider.read", read)
				if end == "decision" {
					decided(c, f.Path)
				} else {
					s.set("script", "before") // somebody put it back
				}
				r := review(c, stage(c, f.Handle, "third").JobID)
				if r.ReviewID == nil {
					t.Fatal(r.Preconditions)
				}
				if j := commit(c, r); j.State != "verified" || s.sent() != 1 || s.fields["script"] != "after" {
					t.Fatal(j.State, j.Problems, s.sent())
				}
			})
		}
	}
}

// The file already has the text that a comparison or a review saw. A stale refresh must
// not take that text as the base and then put the old one into the file.
func TestStaleRefreshKeepsAFileThatHasTheSeenText(t *testing.T) {
	for _, via := range []string{"diff", "review"} {
		for _, counted := range []bool{true, false} {
			t.Run(via+" counted="+strconv.FormatBool(counted), func(t *testing.T) {
				h := hubFor(t)
				s, b, f := edited(t, h)
				c := aware(t, h, "cli")
				if !counted {
					s.set("css", ".b{}")
				}
				old := b.answer("provider.read")(`{"table":"sp_widget","fields":["script"]}`)
				if counted {
					s.set("script", "after")
				} else {
					s.mu.Lock()
					s.fields["script"] = "after"
					s.mu.Unlock()
				}
				if via == "diff" {
					compared(c, f.Path)
				} else if r := review(c, stage(c, f.Handle, "first").JobID); r.ReviewID != nil {
					t.Fatal("approved")
				}

				h = restart(t, h)
				b = s.browser(t, h, false)
				c = aware(t, h, "cli")
				read := b.answer("provider.read")
				b.on("provider.read", func(string) string { return old })
				c.refused("field.refresh", pathParams(f.Path), "stale_base")
				if now := based(t, h, f.Path); text(t, f.Path) != "after" || now.Revision != "7" || now.NextRevision != "8" {
					t.Fatal("lost the edit: ", text(t, f.Path), now.Revision, now.NextRevision)
				}
				edit(t, f.Path, "continued")
				refusedAsStale(t, review(c, stage(c, f.Handle, "second").JobID))

				edit(t, f.Path, "after")
				b.on("provider.read", read)
				if got := c.refresh(f.Path); got.State == "local_changes" || got.Revision != "8" {
					t.Fatalf("a good read ends it: %+v", got)
				}
			})
		}
	}
}

// Every other text is still a conflict, and the newest one is shown for the decision.
func TestSeenConflictFollowsTheInstance(t *testing.T) {
	h := hubFor(t)
	s, _, f := edited(t, h)
	c := aware(t, h, "neovim")
	s.set("script", "theirs")
	compared(c, f.Path)
	s.mu.Lock()
	s.fields["script"] = "theirs, without a new revision"
	s.mu.Unlock()
	refusedAsStale(t, review(c, stage(c, f.Handle, "first").JobID))
	s.set("script", "newest")
	if d := compared(c, f.Path); d.Remote != "newest" || d.Base != "before" || d.Revision != "7" || d.RemoteRevision != "9" {
		t.Fatalf("%+v", d)
	}
	refusedAsStale(t, review(c, stage(c, f.Handle, "second").JobID))
}

// The answer to a push was lost. Somebody changed the record since, but that says nothing
// about the push: its text can still arrive, whatever the field has now.
func TestAnotherChangeDoesNotEndAnUncertainPush(t *testing.T) {
	for _, change := range []string{"description", "script"} {
		for _, passed := range []bool{false, true} {
			name := change + " before the deadline"
			if passed {
				name = change + " after the deadline"
			}
			t.Run(name, func(t *testing.T) {
				var at clock
				h, s := at.set(hubFor(t)), greeting("before")
				_, late := lostPush(t, h, s)
				file := fileOf(t, h)
				s.set(change, "theirs")
				want, problem := "unknown", "delivery_unknown"
				if passed {
					at.pass(settling)
					want, problem = "conflict", "overlap_possible"
				}
				c := aware(t, h, "cli")
				if j := reconciled(c, "1"); j.State != want || !slices.Contains(j.Problems, problem) {
					t.Fatal(j.State, j.Problems)
				}
				h = at.set(restart(t, h))
				s.browser(t, h, false)
				c = aware(t, h, "cli")

				// The file gets the text that the instance has now. It stays the user's.
				now := s.fields["script"]
				edit(t, file, now)
				for range 2 {
					if got := c.refresh(file); got.State != "local_changes" {
						t.Fatalf("a refresh ended the doubt: %+v", got)
					}
				}
				if passed {
					edit(t, file, "next")
					refusedAsStale(t, review(c, stage(c, "1", "next").JobID))
					edit(t, file, now)
					c.refresh(file)
				}
				late()
				if got := c.refresh(file); got.State != "local_changes" || !got.RemoteChanged || text(t, file) != now {
					t.Fatalf("replaced the file without a question: %+v, now %q", got, text(t, file))
				}
				if !passed {
					// The job was not given up, so it still finds its text.
					if j := reconciled(c, "1"); j.State != "saved" || *j.Value != "matched" || s.sent() != 1 {
						t.Fatal(j.State, j.Problems)
					}
				}
				edit(t, file, "next")
				decided(c, file)
				if r := review(c, stage(c, "1", "decided").JobID); r.ReviewID == nil {
					t.Fatal(r.Preconditions)
				}
			})
		}
	}
}

// The user decides after the deadline, without waiting for the text.
func TestDecisionEndsTheDoubtAfterAMismatch(t *testing.T) {
	var at clock
	h, s := at.set(hubFor(t)), greeting("before")
	lostPush(t, h, s)
	s.set("description", "theirs")
	at.pass(settling)
	c := aware(t, h, "cli")
	reconciled(c, "1")
	path := fileOf(t, h)
	refusedAsStale(t, review(c, stage(c, "1", "next").JobID))
	decided(c, path)
	r := review(c, stage(c, "1", "decided").JobID)
	if r.ReviewID == nil {
		t.Fatal(r.Preconditions)
	}
	if j := commit(c, r); j.State != "verified" {
		t.Fatal(j.State, j.Problems)
	}
}

// The push has certainly arrived while the user went on working. When the instance then
// gets the text of the base again, there is nothing left to decide.
func TestReturnToTheBaseAfterAnArrivedPushIsNoConflict(t *testing.T) {
	for name, tc := range map[string]struct {
		state string
		file  string
		after func(s *saved) // the instance, right after it saved the text
	}{
		"verified":                     {"verified", "continued", func(*saved) {}},
		"verified, old text restored":  {"verified", "before", func(*saved) {}},
		"saved, capture not proven":    {"saved", "continued", func(s *saved) { s.entry = 0 }},
		"answered, then other text":    {"conflict", "continued", func(s *saved) { s.fields["script"] = "normalized" }},
		"answered, then the base text": {"conflict", "continued", func(s *saved) { s.fields["script"] = "before" }},
	} {
		t.Run(name, func(t *testing.T) {
			h := hubFor(t)
			s, b, f := edited(t, h)
			c := aware(t, h, "cli")
			r := review(c, stage(c, f.Handle, "first").JobID)
			old := b.answer("provider.read")(`{"table":"sp_widget","fields":["script"]}`)
			save := b.answer("provider.update")
			b.on("provider.update", func(q string) string {
				edit(t, f.Path, tc.file)
				defer func() { s.mu.Lock(); tc.after(s); s.mu.Unlock() }()
				return save(q)
			})
			if j := commit(c, r); j.State != tc.state {
				t.Fatal(j.State, j.Problems)
			}
			b.on("provider.update", save)

			// The record as it was before the push proves nothing.
			read := b.answer("provider.read")
			b.on("provider.read", func(string) string { return old })
			c.send("field.refresh", pathParams(f.Path))
			c.receive("field.refresh")
			if text(t, f.Path) != tc.file {
				t.Fatal("lost the edit")
			}
			b.on("provider.read", read)

			s.set("script", "before")
			want := "local_changes"
			if tc.file == "before" {
				want = "unchanged"
			}
			got := c.refresh(f.Path)
			if got.State != want || got.RemoteChanged || got.Revision != "9" || text(t, f.Path) != tc.file {
				t.Fatalf("%+v", got)
			}
			edit(t, f.Path, "next")
			r = review(c, stage(c, f.Handle, "second").JobID)
			if r.ReviewID == nil {
				t.Fatal(r.Job.State, r.Preconditions)
			}
			if j := commit(c, r); j.State != "verified" && j.State != "saved" || s.fields["script"] != "next" {
				t.Fatal(j.State, j.Problems)
			}
		})
	}
}

// The same without a refresh: the review itself takes the new revision.
func TestReviewAfterAReturnToTheBase(t *testing.T) {
	h := hubFor(t)
	s, b, f := edited(t, h)
	c := aware(t, h, "vscode")
	r := review(c, stage(c, f.Handle, "first").JobID)
	save := b.answer("provider.update")
	b.on("provider.update", func(q string) string { edit(t, f.Path, "continued"); return save(q) })
	if j := commit(c, r); j.State != "verified" {
		t.Fatal(j.State, j.Problems)
	}
	refusedAsStale(t, review(c, stage(c, f.Handle, "early").JobID))
	s.set("script", "before")
	r = review(c, stage(c, f.Handle, "second").JobID)
	if r.ReviewID == nil || r.RecordMoved == nil || r.RemoteRevision != "9" {
		t.Fatal(r.Preconditions)
	}
}

// An editor holds unsaved text, so a refresh does not take over the new server text.
// Looking up the file afterwards must not do it either, although the file has that text.
func TestLookingUpAFileDoesNotEndAnUnsavedHold(t *testing.T) {
	h := hubFor(t)
	s, _, f := edited(t, h)
	e := editorFor(t, h, "neovim")
	e.register("neovim")
	e.on("editor.state", result(`{"open":true,"unsaved":true}`))
	s.set("script", "after")
	if got := e.refresh(f.Path); got.State != "local_changes" || *got.Cause != "unsaved" || got.Revision != "7" {
		t.Fatalf("%+v", got)
	}
	for range 2 {
		if now := based(t, h, f.Path); now.Revision != "7" || string(now.Base.Bytes()) != "before" {
			t.Fatal("took over the text: ", now.Revision)
		}
		h = restart(t, h)
	}
	s.browser(t, h, false)
	if got := cliFor(t, h).refresh(f.Path); got.State == "local_changes" || got.Revision != "8" {
		t.Fatalf("nothing is unsaved any more: %+v", got)
	}
}
