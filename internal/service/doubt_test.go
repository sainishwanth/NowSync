package service

import (
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"

	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
	"github.com/sainishwanth/NowSync/internal/workspace"
)

func keep(path, side, revision string) string {
	return strings.TrimSuffix(pathParams(path), "}") + `,"keep":"` + side + `","remoteRevision":"` + revision + `"}`
}

// lost is a push of "after" over "before" at revision 7 without an answer. late delivers it.
func lost(t *testing.T) (h *hub, s *saved, path string, late func()) {
	t.Helper()
	h, s = hubFor(t), greeting("before")
	_, late = lostPush(t, h, s)
	f, err := h.store.ProjectionByID(1)
	if err != nil {
		t.Fatal(err)
	}
	return h, s, workspace.File(f), late
}

// A refresh has already found another text. An older or contradictory read is no reason
// to forget it, whoever asks.
func TestStaleReadDoesNotDiscardAPendingChange(t *testing.T) {
	for name, tc := range map[string]struct{ advanced, newer bool }{
		"same count, other text": {false, false}, "newer": {false, true}, "newer, after a move": {true, true},
	} {
		t.Run(name, func(t *testing.T) {
			h := hubFor(t)
			s, b, f := edited(t, h)
			c := aware(t, h, "cli")
			job := stage(c, f.Handle, "op").JobID
			s.set("css", ".b{}")
			if tc.advanced {
				c.refresh(f.Path)
			}
			read := b.answer("provider.read")
			old := read(`{"table":"sp_widget","fields":["script"]}`)
			if tc.newer {
				s.set("script", "theirs")
			} else {
				s.fields["script"] = "theirs"
			}
			if !c.refresh(f.Path).RemoteChanged {
				t.Fatal("missed the change")
			}
			pending := based(t, h, f.Path)
			b.on("provider.read", func(string) string { return old })
			if r := review(c, job); r.ReviewID != nil || r.RecordMoved != nil || r.Job.State != "conflict" {
				t.Error("approved over a known change: ", r.Job.State)
			}
			c.refused("field.refresh", pathParams(f.Path), "stale_base")
			c.refused("field.diff", pathParams(f.Path), "stale_base")
			if based(t, h, f.Path) != pending {
				t.Fatal("lost the pending change")
			}
			// The change is shown as soon as it can be read again.
			b.on("provider.read", read)
			if d := compared(c, f.Path); d.Remote != "theirs" || d.Base != "before" {
				t.Fatalf("%+v", d)
			}
		})
	}
}

// A refresh ends while a comparison still waits for its older read.
func TestCompareReadsAgainAfterARefresh(t *testing.T) {
	for _, always := range []bool{false, true} {
		h := hubFor(t)
		s, b, f := edited(t, h)
		c, d := aware(t, h, "neovim"), aware(t, h, "vscode")
		s.set("css", ".b{}")
		read := b.answer("provider.read")
		old := read(`{"table":"sp_widget","fields":["script"]}`)
		ready, release := make(chan struct{}), make(chan struct{})
		b.on("provider.read", func(string) string {
			close(ready)
			<-release
			return old
		})
		c.send("field.diff", pathParams(f.Path))
		<-ready
		b.on("provider.read", read)
		s.set("script", "theirs")
		d.refresh(f.Path)
		if always {
			b.on("provider.read", func(string) string { return old })
		}
		close(release)
		switch got := c.receive("field.diff").(type) {
		case *p.Failure:
			if !always || got.Error.Data.Outcome != "stale_base" {
				t.Error("did not read again: ", got.Error.Data.Outcome)
			}
		case *p.FieldDiffReply:
			if always || got.Result.Remote != "theirs" || got.Result.Revision != "7" || got.Result.RemoteRevision != "9" {
				t.Errorf("showed a stale comparison: %+v", got.Result)
			}
		}
		if now := based(t, h, f.Path); now.Revision != "7" || now.NextRevision != "9" || string(now.Next.Bytes()) != "theirs" {
			t.Error("lost the newer change: ", now.Revision, now.NextRevision)
		}
	}
}

// The comparison was made before another client saw a newer text.
func TestResolveDoesNotDiscardANewerRead(t *testing.T) {
	h := hubFor(t)
	s, b, f := edited(t, h)
	c, d := aware(t, h, "neovim"), aware(t, h, "vscode")
	s.set("script", "theirs")
	shown := compared(c, f.Path)
	old := b.answer("provider.read")(`{"table":"sp_widget","fields":["script"]}`)
	s.set("script", "newer")
	d.refresh(f.Path)
	b.on("provider.read", func(string) string { return old })
	c.refused("conflict.resolve", keep(f.Path, "local", shown.RemoteRevision), "stale_base")
	if now := based(t, h, f.Path); now.NextRevision != "9" || string(now.Next.Bytes()) != "newer" {
		t.Fatal("lost the newer text")
	}
}

// The push arrived, but a refresh has already seen what came after it.
func TestVerifyDoesNotDiscardANewerRead(t *testing.T) {
	h, s, path, late := lost(t)
	c := cliFor(t, h)
	late()
	s.set("script", "theirs")
	c.refresh(path)
	s.mu.Lock()
	s.fields["script"], s.revision = "after", 8 // from a cache
	s.mu.Unlock()
	if j := reconciled(c, "1"); j.State != "verified" {
		t.Fatal(j.State, j.Problems)
	}
	if now := based(t, h, path); now.Revision != "7" || now.NextRevision != "9" || string(now.Next.Bytes()) != "theirs" {
		t.Fatal("lost the newer text: ", now.Revision, now.NextRevision)
	}
}

// The user gave up the push, and its text can still arrive. Only a decision of the user
// ends that doubt: no refresh, no restart, no other change of the record and no approval.
func TestAbandonedPushStaysInDoubtUntilTheUserDecides(t *testing.T) {
	for _, change := range []string{"", "description", "script"} {
		for _, discard := range []bool{false, true} {
			t.Run(change+" discard="+strconv.FormatBool(discard), func(t *testing.T) {
				h, s, path, late := lost(t)
				c := connect(t, h, "cli", "job.abandon", p.MovedRecord)
				abandoned(c, "1")
				if discard {
					c.ask("job.discard", `{"jobId":"1"}`)
				}
				same := "before"
				if change != "" {
					s.set(change, "theirs")
				}
				if change == "script" {
					same = "theirs"
				}
				edit(t, path, same) // the text that the instance has now
				for range 2 {
					if got := c.refresh(path); got.State != "local_changes" || based(t, h, path).Delivery != store.Doubtful {
						t.Fatalf("a refresh ended the doubt: %+v", got)
					}
					h = restart(t, h)
					s.browser(t, h, false)
					c = aware(t, h, "cli")
				}
				edit(t, path, "next")
				if r := review(c, stage(c, "1", "next").JobID); r.ReviewID != nil || !slices.Equal(r.Preconditions, []string{"stale_base"}) {
					t.Fatal("approved in doubt: ", r.Job.State, r.Preconditions)
				}
				d := compared(c, path)
				if _, ok := c.ask("conflict.resolve", keep(path, "local", d.RemoteRevision)).(*p.ConflictResolveReply); !ok {
					t.Fatal("no way out")
				}
				if based(t, h, path).Delivery != store.Idle || text(t, path) != "next" {
					t.Fatal("still in doubt after the decision")
				}
				r := review(c, stage(c, "1", "decided").JobID)
				if r.ReviewID == nil {
					t.Fatal(r.Preconditions)
				}
				// An arrival after the review still stops the push.
				late()
				if j := commit(c, r); j.State != "conflict" || s.sent() != 1 {
					t.Fatal(j.State, s.sent())
				}
			})
		}
	}
}

// The instance has its text, so there is nothing left to wait for.
func TestArrivedAbandonedPushEndsTheDoubt(t *testing.T) {
	h, _, path, late := lost(t)
	c := connect(t, h, "cli", "job.abandon")
	abandoned(c, "1")
	late()
	if got := c.refresh(path); got.State != "updated" || based(t, h, path).Delivery != store.Idle {
		t.Fatalf("%+v", got)
	}
}

// Two edits of a file were staged, and the older one was sent last. Its answer was lost.
// The text of the other job proves nothing about it, whether that one was refused or sent.
func TestOnlyTheTextSentLastProvesItsArrival(t *testing.T) {
	for _, rejected := range []bool{true, false} {
		t.Run("rejected="+strconv.FormatBool(rejected), func(t *testing.T) {
			h := hubFor(t)
			s, b, f := edited(t, h)
			c, e := aware(t, h, "cli"), aware(t, h, "neovim")
			save := b.answer("provider.update")
			first := stage(c, f.Handle, "first").JobID
			edit(t, f.Path, "other")
			second := stage(e, f.Handle, "second").JobID

			sent := make(chan string, 1)
			lose := func(q string) string { sent <- q; return refuse("timeout")("") }
			if rejected {
				b.on("provider.update", refuse("update_rejected"))
				if j := commit(e, review(e, second)); j.State != "rejected" {
					t.Fatal(j.State, j.Problems)
				}
				b.on("provider.update", lose)
			} else {
				b.on("provider.update", lose)
				if j := commit(e, review(e, second)); j.State != "unknown" {
					t.Fatal(j.State, j.Problems)
				}
				<-sent
				abandoned(c, second)
				decided(e, f.Path)
			}
			edit(t, f.Path, "after")
			if j := commit(c, review(c, first)); j.State != "unknown" {
				t.Fatal(j.State, j.Problems)
			}
			late := <-sent
			abandoned(c, first)

			h = restart(t, h)
			s.browser(t, h, false)
			c = aware(t, h, "cli")
			s.set("script", "other")
			edit(t, f.Path, "other")
			if got := c.refresh(f.Path); got.State != "local_changes" || based(t, h, f.Path).Delivery != store.Doubtful {
				t.Fatalf("another job ended the doubt: %+v", got)
			}
			save(late)
			if got := c.refresh(f.Path); got.State != "local_changes" || !got.RemoteChanged || text(t, f.Path) != "other" {
				t.Fatalf("replaced the file without a question: %+v, now %q", got, text(t, f.Path))
			}
			if based(t, h, f.Path).Delivery != store.Arrived {
				t.Fatal("did not recognise its own text")
			}
		})
	}
}

// A decision about the text while the push is unknown does not cover giving it up.
func TestAbandonRenewsTheDoubt(t *testing.T) {
	h, _, path, _ := lost(t)
	c := connect(t, h, "cli", "job.abandon")
	compared(c, path)
	if _, ok := c.ask("conflict.resolve", keep(path, "local", "7")).(*p.ConflictResolveReply); !ok {
		t.Fatal("not resolved")
	}
	abandoned(c, "1")
	if based(t, h, path).Delivery != store.Doubtful {
		t.Fatal("forgot that the text can still arrive")
	}
}

// The file is gone, so a refresh writes it again. That does not end the doubt either.
func TestDeletedFileStaysInDoubt(t *testing.T) {
	for _, change := range []string{"description", "script"} {
		h, s, path, late := lost(t)
		c := connect(t, h, "cli", "job.abandon")
		abandoned(c, "1")
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		s.set(change, "theirs")
		if got := c.refresh(path); got.State != "created" || based(t, h, path).Delivery != store.Doubtful {
			t.Fatalf("%s: %+v", change, got)
		}
		was := text(t, path)
		late()
		if got := c.refresh(path); got.State != "local_changes" || !got.RemoteChanged || text(t, path) != was {
			t.Fatalf("%s: replaced the file without a question: %+v", change, got)
		}
	}
}

// The other side of the choice: the file takes the text of the instance.
func TestKeepRemoteEndsTheDoubt(t *testing.T) {
	h, _, path, _ := lost(t)
	c := connect(t, h, "cli", "job.abandon")
	abandoned(c, "1")
	compared(c, path)
	if _, ok := c.ask("conflict.resolve", keep(path, "remote", "7")).(*p.ConflictResolveReply); !ok {
		t.Fatal("not resolved")
	}
	if based(t, h, path).Delivery != store.Idle || text(t, path) != "before" {
		t.Fatal("not decided")
	}
	compared(c, path)
	c.refused("conflict.resolve", keep(path, "local", "7"), "no_conflict")
}
