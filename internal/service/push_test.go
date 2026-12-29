package service

import (
	"github.com/sainishwanth/NowSync/internal/config"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

func stage(c *party, handle, op string) p.Job {
	c.t.Helper()
	r := c.ask("edit.stage", `{"handle":"`+handle+`","intent":"explicit","operationId":"`+op+`"}`)
	if f, ok := r.(*p.Failure); ok {
		c.t.Fatal("stage", f.Error.Data.Outcome)
	}
	return r.(*p.EditStageReply).Result
}
func TestStageDisk(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "before")
	f := b.open("none")
	edit(t, f.Path, "after")
	c := cliFor(t, h)
	j := stage(c, f.Handle, "op")
	if j.State != "staged" || stage(c, f.Handle, "op").JobID != j.JobID {
		t.Fatal("duplicate")
	}
	edit(t, f.Path, "later")
	c.refused("edit.stage", `{"handle":"`+f.Handle+`","intent":"explicit","operationId":"op"}`, "operation_reused")
	got, e := h.store.Job(1)
	if e != nil || string(got.Update.Value.Bytes()) != "after" || string(got.Update.Before.Bytes()) != "before" {
		t.Fatal("snapshot missing")
	}
}

func pushBrowser(t *testing.T, h *hub) *party {
	b := connect(t, h, "browser", "provider.read", "provider.identity", "provider.register", "provider.update", "provider.capture")
	i := instance(userA)
	i = i[:len(i)-1] + `,"scope":{"id":"global","name":"global"},"updateSet":{"id":"` + userB + `","name":"Work","state":"in progress","isDefault":false}}`
	b.on("provider.identity", result(i))
	b.on("provider.read", result(field(userA, "7", "before")))
	b.ask("provider.register", i)
	return b
}
func review(c *party, id string) p.EditReviewResult {
	c.t.Helper()
	r := c.ask("edit.review", `{"jobId":"`+id+`"}`)
	if f, ok := r.(*p.Failure); ok {
		c.t.Fatal("review", f.Error.Data.Outcome)
	}
	return r.(*p.EditReviewReply).Result
}
func TestReviewPolicy(t *testing.T) {
	h := hubFor(t)
	b := pushBrowser(t, h)
	f := b.open("none")
	c := cliFor(t, h)
	j := stage(c, f.Handle, "op")
	r := review(c, j.JobID)
	if r.ReviewID != nil || len(r.Preconditions) != 2 || r.Job.State != "held" {
		t.Fatal(r.Preconditions)
	}
}

// The instance decides which set is its default one. The name can be changed, and an
// extension of an earlier version, or an access rule, can leave the answer out.
func TestDefaultSetIsNeverPushed(t *testing.T) {
	const work = `"name":"Work","state":"in progress","isDefault":false`
	for name, tc := range map[string]struct{ set, problem string }{
		"renamed":            {`"name":"Default (Acme)","state":"in progress","isDefault":true`, "default_set"},
		"by name":            {`"name":"Default","state":"in progress","isDefault":false`, "default_set"},
		"not said":           {`"name":"Work","state":"in progress"`, "default_set_unknown"},
		"named but unsaid":   {`"name":"Default","state":"in progress"`, "default_set"},
		"named much like it": {`"name":"Default fixes","state":"in progress","isDefault":false`, ""},
	} {
		change := func(b *party) {
			was := b.answer("provider.identity")
			b.on("provider.identity", func(q string) string { return strings.Replace(was(q), work, tc.set, 1) })
		}
		t.Run(name+" at review", func(t *testing.T) {
			h, s := hubFor(t), greeting("before")
			allowPush(t, h)
			b := s.browser(t, h, false)
			f := b.openField(s.table, "script")
			edit(t, f.Path, "after")
			change(b)
			// The set of the earlier registration is not the one under review.
			if _, ok := b.ask("provider.register", strings.TrimPrefix(b.answer("provider.identity")(""), `"result":`)).(*p.ProviderRegisterReply); !ok {
				t.Fatal("a missing answer is a protocol error")
			}
			c := cliFor(t, h)
			r := review(c, stage(c, f.Handle, "op").JobID)
			if tc.problem == "" {
				if r.ReviewID == nil {
					t.Fatal(r.Preconditions)
				}
				return
			}
			if r.ReviewID != nil || r.Job.State != "held" || !slices.Equal(r.Preconditions, []string{tc.problem}) {
				t.Fatal(r.Job.State, r.Preconditions)
			}
		})
		if tc.problem == "" {
			continue
		}
		t.Run(name+" at commit", func(t *testing.T) {
			h, s := hubFor(t), greeting("before")
			b, c, r := push(t, h, s, "after")
			change(b)
			if j := commit(c, r); j.State != "held" || !slices.Contains(j.Problems, tc.problem) || s.sent() != 0 {
				t.Fatal(j.State, j.Problems, s.sent())
			}
		})
	}
}

// The last check before the update needs the application of the set. When the browser cannot read it, an approval
// would only lead to a refusal, so the review itself says what is missing.
func TestSetWithoutAnApplicationIsHeldAtTheReview(t *testing.T) {
	const scope = `,"scope":{"id":"` + userB + `","name":"Acme App"}`
	hide := func(b *party) {
		was := b.answer("provider.identity")
		b.on("provider.identity", func(q string) string {
			without := strings.Replace(was(q), scope, "", 1)
			if without == was(q) {
				t.Error("the scope was not left out")
			}
			return without
		})
	}
	h, s := hubFor(t), greeting("before")
	allowPush(t, h)
	b := s.browser(t, h, false)
	f := b.openField(s.table, "script")
	edit(t, f.Path, "after")
	hide(b)
	c := cliFor(t, h)
	r := review(c, stage(c, f.Handle, "op").JobID)
	if r.ReviewID != nil || r.Job.State != "held" || !slices.Equal(r.Preconditions, []string{"set_scope_unknown"}) || !slices.Equal(r.Job.Problems, r.Preconditions) || s.sent() != 0 {
		t.Fatal(r.Job.State, r.Preconditions, s.sent())
	}

	h, s = hubFor(t), greeting("before")
	b, c, r = push(t, h, s, "after")
	hide(b)
	if j := commit(c, r); j.State != "held" || !slices.Contains(j.Problems, "set_scope_unknown") || slices.Contains(j.Problems, "scope_unknown") || s.sent() != 0 {
		t.Fatal(j.State, j.Problems, s.sent())
	}
}

func prepare(t *testing.T) (*hub, *party, *party, p.EditReviewResult, *atomic.Int32) {
	h := hubFor(t)
	configure(t, h, config.Config{Push: map[string]config.Push{origin: {Enabled: true}}})
	b := pushBrowser(t, h)
	f := b.open("none")
	edit(t, f.Path, "after")
	c := cliFor(t, h)
	j := stage(c, f.Handle, "op")
	r := review(c, j.JobID)
	if r.ReviewID == nil || r.Base != r.Remote || r.Local != "after" {
		t.Fatal("review", r.Preconditions)
	}
	count := new(atomic.Int32)
	b.on("provider.capture", result(`{`+target+`,"entries":[]}`))
	b.on("provider.update", func(string) string {
		count.Add(1)
		b.on("provider.read", result(field(userA, "8", "after")))
		b.on("provider.capture", result(`{`+target+`,"entries":[{"id":"`+recID+`","updateSetId":"`+userB+`","revision":"1","updatedOn":"2026-01-01 00:00:00","updatedBy":"Dev"}]}`))
		return `"result":{` + target + `,"revision":"8","updatedOn":"2026-01-01 00:00:00","updatedBy":"Dev"}`
	})
	return h, b, c, r, count
}
func commitParams(r p.EditReviewResult) string {
	return `{"jobId":"` + r.Job.JobID + `","reviewId":"` + *r.ReviewID + `"}`
}
func commit(c *party, r p.EditReviewResult) p.Job {
	c.t.Helper()
	v := c.ask("edit.commit", commitParams(r))
	if f, ok := v.(*p.Failure); ok {
		c.t.Fatal("commit", f.Error.Data.Outcome)
	}
	return v.(*p.EditCommitReply).Result
}
func TestCommitChecked(t *testing.T) {
	h, _, c, r, n := prepare(t)
	j := commit(c, r)
	if j.State != "verified" || *j.Value != "matched" || *j.Capture != "proven" || n.Load() != 1 {
		t.Fatal(j.State, j.Problems, n.Load())
	}
	f, e := h.files.Resolve(*j.Path)
	if e != nil || f.Revision != "8" {
		t.Fatal("base")
	}
	c.refused("edit.commit", commitParams(r), "wrong_state")
}

func TestLostReply(t *testing.T) {
	_, b, c, r, n := prepare(t)
	b.on("provider.update", func(string) string {
		n.Add(1)
		b.on("provider.read", result(field(userA, "8", "after")))
		return refuse("timeout")("")
	})
	j := commit(c, r)
	if j.State != "unknown" {
		t.Fatal(j.State)
	}
	c.refused("edit.commit", commitParams(r), "wrong_state")
	v := c.ask("job.reconcile", `{"jobId":"1"}`)
	got, ok := v.(*p.JobReconcileReply)
	if !ok || got.Result.State != "saved" || *got.Result.Capture != "not_proven" || n.Load() != 1 {
		t.Fatal("read-only reconcile failed")
	}
}

func TestQueue(t *testing.T) {
	h := hubFor(t)
	b := pushBrowser(t, h)
	f := b.open("none")
	e := connect(t, h, "neovim", "job.changed")
	e.on("job.changed", result("{}"))
	e.register("neovim")
	c := cliFor(t, h)
	stage(c, f.Handle, "op")
	e.request("job.changed")
	c.ask("edit.cancel", `{"jobId":"1"}`)
	e.request("job.changed")
	jobs := c.ask("job.list", "{}").(*p.JobListReply).Result.Jobs
	if len(jobs) != 1 || jobs[0].State != "discarded" {
		t.Fatal("cancel")
	}
}

func TestHistory(t *testing.T) {
	_, _, c, r, _ := prepare(t)
	commit(c, r)
	v := c.ask("history.list", pathParams(*r.Job.Path))
	entries, ok := v.(*p.HistoryListReply)
	if !ok || len(entries.Result.Entries) != 1 {
		t.Fatal("missing history", v)
	}
	q := pathParams(*r.Job.Path)
	reply := c.ask("history.read", q[:len(q)-1]+`,"id":"`+entries.Result.Entries[0].ID+`"}`)
	if reply.(*p.HistoryReadReply).Result.Text != "before" {
		t.Fatal("wrong history")
	}
}

func TestResolveReviewed(t *testing.T) {
	for _, keep := range []string{"local", "remote"} {
		h, b, c, r, n := prepare(t)
		b.on("provider.read", result(field(userA, "8", "other")))
		if j := commit(c, r); j.State != "conflict" || n.Load() != 0 {
			t.Fatal(j.State)
		}
		path := *r.Job.Path
		q := pathParams(path)
		c.ask("field.diff", q)
		params := q[:len(q)-1] + `,"keep":"` + keep + `","remoteRevision":"8"}`
		b.on("provider.read", result(field(userA, "8", "changed")))
		c.refused("conflict.resolve", params, "stale_base")
		c.ask("field.diff", q)
		if _, ok := c.ask("conflict.resolve", params).(*p.ConflictResolveReply); !ok {
			t.Fatal("resolution failed")
		}
		f, e := h.files.Resolve(path)
		if e != nil || f.Revision != "8" || keep == "local" && text(t, path) != "after" || keep == "remote" && text(t, path) != "changed" {
			t.Fatal("resolution")
		}
	}
}

func TestDuplicateEvents(t *testing.T) {
	h := hubFor(t)
	f := pushBrowser(t, h).open("none")
	e := connect(t, h, "neovim", "job.changed")
	e.on("job.changed", silent)
	e.register("neovim")
	c := cliFor(t, h)
	stage(c, f.Handle, "op")
	e.request("job.changed")
	for range 1000 {
		if j := stage(c, f.Handle, "op"); j.JobID != "1" {
			t.Fatal("duplicate job")
		}
		if len(e.seen) > 0 {
			t.Fatal("duplicate job.changed")
		}
	}
	cancelled(c, "1")
	if !strings.Contains(e.request("job.changed"), `"discarded"`) {
		t.Fatal("duplicate before cancellation")
	}
	page, err := h.store.Resume(0)
	if err != nil || len(page.Events) != 2 {
		t.Fatal("expected two transitions", err)
	}
}
