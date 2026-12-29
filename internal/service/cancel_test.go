package service

import (
	"os"
	"slices"
	"strconv"
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/workspace"
)

func cancelled(c *party, id string) p.Job {
	c.t.Helper()
	r, ok := c.ask("edit.cancel", `{"jobId":"`+id+`"}`).(*p.EditCancelReply)
	if !ok {
		c.t.Fatal("not cancelled")
	}
	return r.Result
}

func exported(c *party, id string) string {
	c.t.Helper()
	r, ok := c.ask("job.export", `{"jobId":"`+id+`"}`).(*p.JobExportReply)
	if !ok {
		c.t.Fatal("not exported")
	}
	return r.Result.Text
}

// A declined push ends, because the file still holds its exact text.
func TestDeclinedPushEnds(t *testing.T) {
	for _, after := range []string{"after\r\n", ""} {
		h, s := hubFor(t), greeting("before")
		_, c, r := push(t, h, s, after)
		if j := cancelled(c, r.Job.JobID); j.State != "discarded" || s.sent() != 0 {
			t.Fatal(j.State, s.sent())
		}
		if text(t, *r.Job.Path) != after {
			t.Fatal("touched the file")
		}
		c.refused("edit.commit", commitParams(r), "wrong_state")
		c.refused("edit.cancel", `{"jobId":"1"}`, "wrong_state")
	}
}

// Without the exact text anywhere else, the job is the only copy.
func TestDeclinedPushKeepsTheOnlyCopy(t *testing.T) {
	for name, change := range map[string]func(path string) error{
		"edited":        func(path string) error { return os.WriteFile(path, []byte("later"), 0600) },
		"other newline": func(path string) error { return os.WriteFile(path, []byte("after\n"), 0600) },
		"file is gone":  os.Remove,
		"now a folder": func(path string) error {
			if err := os.Remove(path); err != nil {
				return err
			}
			return os.Mkdir(path, 0700)
		},
	} {
		t.Run(name, func(t *testing.T) {
			h, s := hubFor(t), greeting("before")
			_, c, r := push(t, h, s, "after\r\n")
			if err := change(*r.Job.Path); err != nil {
				t.Fatal(err)
			}
			for range 2 {
				if j := cancelled(c, "1"); j.State != "held" {
					t.Fatal(j.State)
				}
			}
			if got := exported(c, "1"); got != "after\r\n" {
				t.Fatal("wrong exported text")
			}
			c.refused("edit.commit", commitParams(r), "wrong_state")
		})
	}
}

// A missing file is not an empty text.
func TestDeclinedEmptyTextWithoutFile(t *testing.T) {
	h, s := hubFor(t), greeting("before")
	_, c, r := push(t, h, s, "")
	if err := os.Remove(*r.Job.Path); err != nil {
		t.Fatal(err)
	}
	if j := cancelled(c, "1"); j.State != "held" {
		t.Fatal(j.State)
	}
}

func TestDeclinedPushFoundInHistory(t *testing.T) {
	h, s := hubFor(t), greeting("before")
	_, c, r := push(t, h, s, "after")
	f, err := h.files.Resolve(*r.Job.Path)
	if err != nil {
		t.Fatal(err)
	}
	edit(t, *r.Job.Path, "later")
	// The history of another field does not count: nobody would look there.
	if err = h.store.Remember(f.ID+1, 0, "local", "7", domain.Freeze([]byte("after"))); err != nil {
		t.Fatal(err)
	}
	if j := cancelled(c, "1"); j.State != "held" {
		t.Fatal(j.State)
	}
	if err = h.store.Remember(f.ID, 0, "local", "7", domain.Freeze([]byte("after"))); err != nil {
		t.Fatal(err)
	}
	database(t, h, "UPDATE history SET saved=unixepoch('now','-91 days')")
	if j := cancelled(c, "1"); j.State != "held" {
		t.Fatal("counted a version that can no longer be read: ", j.State)
	}
	// Every version leaves the history one day, or when newer ones replace it.
	database(t, h, "UPDATE history SET saved=unixepoch()")
	if j := cancelled(c, "1"); j.State != "held" || exported(c, "1") != "after" {
		t.Fatal("a version that expires replaced the text of the job: ", j.State)
	}
	edit(t, *r.Job.Path, "after")
	if j := cancelled(c, "1"); j.State != "discarded" {
		t.Fatal(j.State)
	}
}

func TestCancelUnsentStates(t *testing.T) {
	for _, state := range []domain.State{domain.Staged, domain.Checking, domain.AwaitingApproval, domain.Ready, domain.Held, domain.Conflict} {
		h, s := hubFor(t), greeting("before")
		_, c, _ := push(t, h, s, "after")
		database(t, h, "UPDATE jobs SET state="+strconv.Itoa(int(state)))
		if j := cancelled(c, "1"); j.State != "discarded" {
			t.Fatal(state, j.State)
		}
	}
}

func abandoned(c *party, id string) p.Job {
	c.t.Helper()
	r, ok := c.ask("job.abandon", `{"jobId":"`+id+`"}`).(*p.JobAbandonReply)
	if !ok {
		c.t.Fatal("not abandoned")
	}
	return r.Result
}

// The user gives up a push whose result nobody can find out any more.
func TestAbandonedPushUnblocksTheRecord(t *testing.T) {
	for _, arrived := range []bool{false, true} {
		h, s := hubFor(t), greeting("before")
		c, late := lostPush(t, h, s)
		f, err := h.store.ProjectionByID(1)
		if err != nil {
			t.Fatal(err)
		}
		path := workspace.File(f)
		edit(t, path, "next")
		if exported(c, "1") != "after" {
			t.Fatal("an unknown job keeps its text from the user")
		}
		c.refused("job.discard", `{"jobId":"1"}`, "job_active")
		if r := review(c, stage(c, "1", "blocked").JobID); r.ReviewID != nil || r.Job.State != "held" || !slices.Equal(r.Preconditions, []string{"unresolved_push"}) {
			t.Fatal(r.Job.State, r.Preconditions)
		}
		// It is not called rejected or not saved, because nobody knows.
		if j := abandoned(c, "1"); j.State != "abandoned" || *j.Value != "unknown" || *j.Capture != "unknown" || !slices.Equal(j.Problems, []string{"delivery_unknown"}) {
			t.Fatal(j.State, j.Problems)
		}
		if exported(c, "1") != "after" {
			t.Fatal("lost the text of an abandoned job")
		}
		for _, method := range []string{"job.abandon", "job.reconcile", "edit.review", "edit.cancel"} {
			c.refused(method, `{"jobId":"1"}`, "wrong_state")
		}
		sent := 1
		if arrived {
			late()
		}
		// The next push still reads the instance first.
		r := review(c, stage(c, "1", "next").JobID)
		if arrived {
			if r.ReviewID != nil || r.Remote != "after" || !slices.Contains(r.Preconditions, "stale_base") {
				t.Fatal("did not see the text of the abandoned push: ", r.Preconditions)
			}
		} else {
			if r.ReviewID != nil || !slices.Equal(r.Preconditions, []string{"stale_base"}) {
				t.Fatal("approved while the text can still arrive: ", r.Preconditions)
			}
			compared(c, path)
			if _, ok := c.ask("conflict.resolve", keep(path, "local", "7")).(*p.ConflictResolveReply); !ok {
				t.Fatal("no way to go on")
			}
			if j := commit(c, review(c, stage(c, "1", "resolved").JobID)); j.State != "verified" || s.updates[0].Text != "next" {
				t.Fatal(j.State, j.Problems)
			}
		}
		if s.sent() != sent {
			t.Fatal("sent ", s.sent())
		}
		if r, ok := c.ask("job.discard", `{"jobId":"1"}`).(*p.JobDiscardReply); !ok || r.Result.State != "discarded" {
			t.Fatal("an abandoned job cannot be discarded")
		}
	}
}

func TestOnlyUnknownJobsAreAbandoned(t *testing.T) {
	h, s := hubFor(t), greeting("before")
	_, c, _ := push(t, h, s, "after")
	connect(t, h, "neovim").refused("job.abandon", `{"jobId":"1"}`, "unsupported")
	c.refused("job.abandon", `{"jobId":"7"}`, "job_not_found")
	for state := domain.Staged; int(state) <= domain.StateCount; state++ {
		database(t, h, "UPDATE jobs SET state="+strconv.Itoa(int(state)))
		switch state {
		// Without a running push, the queue failed before it could record the result.
		case domain.Unknown, domain.Dispatching, domain.Verifying:
			if j := abandoned(c, "1"); j.State != "abandoned" || *j.Value != "unknown" {
				t.Error(state, j.State)
			}
		default:
			c.refused("job.abandon", `{"jobId":"1"}`, "wrong_state")
		}
	}
	// A new service must not take it up again.
	h = restart(t, h)
	if j, err := h.store.Job(1); err != nil || j.State != domain.Abandoned {
		t.Fatal(j.State, err)
	}
}

// The file still holds the text here, but the instance has already seen it.
func TestCancelNeverEndsASentJob(t *testing.T) {
	for stored, state := range map[string]string{"theirs": "conflict", "before": "rejected"} {
		h, s := hubFor(t), greeting("before")
		b, c, r := push(t, h, s, "after")
		b.on("provider.update", func(string) string {
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.fields["script"] = stored; stored == "theirs" {
				s.revision++
			}
			return `"result":{` + target + `,"revision":"` + strconv.Itoa(s.revision) + `","updatedOn":"2026-01-01 00:00:00","updatedBy":"Dev"}`
		})
		if j := commit(c, r); j.State != state {
			t.Fatal(j.State)
		}
		c.refused("edit.cancel", `{"jobId":"1"}`, "wrong_state")
		if j, err := h.store.Job(1); err != nil || string(j.Update.Value.Bytes()) != "after" {
			t.Fatal("lost the text of a sent job: ", err)
		}
		if state == "rejected" {
			if exported(c, "1") != "after" {
				t.Fatal("wrong rejected text")
			}
			if reply, ok := c.ask("job.discard", `{"jobId":"1"}`).(*p.JobDiscardReply); !ok || reply.Result.State != "discarded" {
				t.Fatal("cannot discard rejected job")
			}
		}
	}
}

func TestCancelUnsentConflictKeepsOnlyCopy(t *testing.T) {
	h, s := hubFor(t), greeting("before")
	_, c, r := push(t, h, s, "after")
	edit(t, *r.Job.Path, "later")
	database(t, h, "UPDATE jobs SET state="+strconv.Itoa(int(domain.Conflict)))
	if j := cancelled(c, "1"); j.State != "held" || exported(c, "1") != "after" {
		t.Fatal("only copy must be held", j.State)
	}
}

func TestCancelWithoutProjection(t *testing.T) {
	h, s := hubFor(t), greeting("before")
	_, c, _ := push(t, h, s, "after")
	database(t, h, "DELETE FROM projections")
	if j := cancelled(c, "1"); j.State != "held" || exported(c, "1") != "after" {
		t.Fatal("missing projection lost the only copy")
	}
}
