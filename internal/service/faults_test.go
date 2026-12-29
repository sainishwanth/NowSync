package service

import (
	"database/sql"
	"encoding/json/v2"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// push opens the record of s, edits its file and reviews the edit.
func push(t *testing.T, h *hub, s *saved, after string) (b, c *party, r p.EditReviewResult) {
	t.Helper()
	allowPush(t, h)
	b = s.browser(t, h, false)
	f := b.openField(s.table, "script")
	edit(t, f.Path, after)
	c = cliFor(t, h)
	r = review(c, stage(c, f.Handle, "op").JobID)
	if r.ReviewID == nil {
		t.Fatal("not reviewed: ", r.Preconditions)
	}
	return b, c, r
}

func greeting(text string) *saved {
	return &saved{table: "sys_script_include", revision: 7, fields: map[string]string{"script": text}}
}

func (s *saved) sent() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.updates)
}

func reconciled(c *party, id string) p.Job {
	c.t.Helper()
	r, ok := c.ask("job.reconcile", `{"jobId":"`+id+`"}`).(*p.JobReconcileReply)
	if !ok {
		c.t.Fatal("not reconciled")
	}
	return r.Result
}

func (c *party) answer(method string) func(string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.answers[method]
}

// database is a second connection, which stands for a disk that fails.
func database(t *testing.T, h *hub, queries ...string) {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(filepath.Dir(h.options.Config), "private", "queue")+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, q := range queries {
		if _, err = db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
}

// restart does what a new service process does with the same queue.
func restart(t *testing.T, h *hub) *hub {
	t.Helper()
	if err := h.store.Recover(); err != nil {
		t.Fatal(err)
	}
	next := newHub(h.store, h.options)
	next.wait = h.wait
	return next
}

func TestExactPush(t *testing.T) {
	for name, tc := range map[string]struct{ before, after string }{
		"to empty":         {"var a;\n", ""},
		"from empty":       {"", "var a;"},
		"crlf to lf":       {"a\r\nb\r\n", "a\nb\n"},
		"lf to crlf":       {"a\nb\n", "a\r\nb\r\n"},
		"final newline":    {"a\n", "a"},
		"unicode":          {"cafe\u0301", "\ufeffcaf\u00e9 😀\u2028\u2029"},
		"lone cr and tabs": {"a", "a\rb\t\x00\x1f<script>&amp;"},
	} {
		t.Run(name, func(t *testing.T) {
			h, s := hubFor(t), greeting(tc.before)
			_, c, r := push(t, h, s, tc.after)
			if r.Base != tc.before || r.Remote != tc.before || r.Local != tc.after {
				t.Fatalf("reviewed %q and %q", r.Base, r.Local)
			}
			if j := commit(c, r); j.State != "verified" || s.sent() != 1 || s.updates[0].Text != tc.after {
				t.Fatalf("%s %v %+q", j.State, j.Problems, s.updates)
			}
			if text(t, *r.Job.Path) != tc.after {
				t.Fatal("the push changed the file")
			}
			q := pathParams(*r.Job.Path)
			old, ok := c.ask("history.read", q[:len(q)-1]+`,"id":"1"}`).(*p.HistoryReadReply)
			if !ok || old.Result.Text != tc.before {
				t.Fatal("the replaced text is not exact")
			}
		})
	}
}

func TestStageLockedFile(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("needs file permissions that apply")
	}
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	f := b.open("none")
	c := cliFor(t, h)
	edit(t, f.Path, "mine")
	b.on("provider.read", result(field(userA, "8", "two")))
	c.refresh(f.Path)
	if err := os.Chmod(f.Path, 0); err != nil {
		t.Fatal(err)
	}
	q := pathParams(f.Path)
	params := q[:len(q)-1] + `,"intent":"explicit","operationId":"op"}`
	c.refused("edit.stage", params, "file_unavailable")
	if err := os.Chmod(f.Path, 0600); err != nil {
		t.Fatal(err)
	}
	if _, ok := c.ask("edit.stage", params).(*p.EditStageReply); !ok {
		t.Fatal("still locked")
	}
}

// The disk fails right after the instance has saved the text.
func TestQueueFailsAfterTheUpdate(t *testing.T) {
	for _, state := range []domain.State{domain.Verifying, domain.Verified} {
		h, s := hubFor(t), greeting("before")
		_, c, r := push(t, h, s, "after")
		database(t, h, "CREATE TRIGGER fault BEFORE UPDATE OF state ON jobs WHEN new.state="+strconv.Itoa(int(state))+" BEGIN SELECT RAISE(ABORT,'disk'); END")
		c.refused("edit.commit", commitParams(r), "internal_error")
		if s.sent() != 1 {
			t.Fatal("sent ", s.sent())
		}
		database(t, h, "DROP TRIGGER fault")
		c.refused("edit.commit", commitParams(r), "wrong_state")
		// The service still runs, so nothing but the user's request can settle the job.
		if j := reconciled(c, r.Job.JobID); j.State != "verified" || s.sent() != 1 {
			t.Fatal(j.State, j.Problems, s.sent())
		}
	}
}

func TestCommitTwice(t *testing.T) {
	h, s := hubFor(t), greeting("before")
	_, c, r := push(t, h, s, "after")
	other := connect(t, h, "vscode")
	c.send("edit.commit", commitParams(r))
	c.send("edit.commit", commitParams(r))
	other.send("edit.commit", commitParams(r))
	verified, refused := 0, 0
	for _, reply := range []any{c.receive("edit.commit"), c.receive("edit.commit"), other.receive("edit.commit")} {
		switch reply := reply.(type) {
		case *p.EditCommitReply:
			if reply.Result.State == "verified" {
				verified++
			}
		case *p.Failure:
			if reply.Error.Data.Outcome == "wrong_state" {
				refused++
			}
		}
	}
	if verified != 1 || refused != 2 || s.sent() != 1 {
		t.Fatal(verified, refused, s.sent())
	}
}

func TestStaleReview(t *testing.T) {
	h, s := hubFor(t), greeting("before")
	_, c, first := push(t, h, s, "after")
	second := review(c, first.Job.JobID)
	c.refused("edit.commit", commitParams(first), "approval_expired")

	// A review ends with the service that made it.
	h = restart(t, h)
	s.browser(t, h, false)
	c = cliFor(t, h)
	c.refused("edit.commit", commitParams(second), "wrong_state")
	third := review(c, first.Job.JobID)
	c.refused("edit.commit", commitParams(second), "approval_expired")
	if s.sent() != 0 {
		t.Fatal("sent without a valid review")
	}
	if j := commit(c, third); j.State != "verified" || s.sent() != 1 {
		t.Fatal(j.State, j.Problems)
	}
}

func TestExpiredReview(t *testing.T) {
	for _, during := range []bool{false, true} {
		h, s := hubFor(t), greeting("before")
		var ahead atomic.Int64
		h.now = func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }
		b, c, r := push(t, h, s, "after")
		if during {
			// The time runs out while the service checks the instance again.
			read := b.answer("provider.read")
			b.on("provider.read", func(q string) string { ahead.Store(int64(6 * time.Minute)); return read(q) })
		} else {
			ahead.Store(int64(6 * time.Minute))
		}
		if j := commit(c, r); j.State != "held" || !slices.Equal(j.Problems, []string{"approval_expired"}) || s.sent() != 0 {
			t.Fatal(during, j.State, j.Problems, s.sent())
		}
		if j := commit(c, review(c, r.Job.JobID)); j.State != "verified" || s.sent() != 1 {
			t.Fatal(during, j.State, j.Problems)
		}
	}
}

func TestChangedSinceReview(t *testing.T) {
	const setC = "44444444444444444444444444444444"
	replace := func(method, old, new string) func(*party) {
		return func(b *party) {
			was := b.answer(method)
			b.on(method, func(q string) string { return strings.Replace(was(q), old, new, 1) })
		}
	}
	for name, tc := range map[string]struct {
		change  func(*party)
		state   string
		problem string
	}{
		"update set":        {replace("provider.identity", `"updateSet":{"id":"`+userB, `"updateSet":{"id":"`+setC), "held", "set_changed"},
		"update set closed": {replace("provider.identity", "in progress", "complete"), "held", "set_closed"},
		"no update set":     {replace("provider.identity", `,"updateSet":{"id":"`+userB+`","name":"Work","state":"in progress","isDefault":false}`, ""), "held", "set_unknown"},
		"session scope":     {replace("provider.identity", `"scope":{"id":"`+userB, `"scope":{"id":"`+setC), "held", "wrong_scope"},
		"user":              {replace("provider.identity", userA, setC), "held", "identity_changed"},
		"production":        {replace("provider.identity", `"production":false`, `"production":true`), "held", "production"},
		"user of the read":  {replace("provider.read", userA, setC), "held", "identity_changed"},
		"revision":          {replace("provider.read", `"revision":"7"`, `"revision":"8"`), "conflict", "stale_base"},
		"text only":         {replace("provider.read", `"before"`, `"before "`), "conflict", "stale_base"},
		"field hidden":      {replace("provider.read", `"access":"present","text":"before"`, `"access":"hidden"`), "held", "field_unavailable"},
		"signed out":        {func(b *party) { b.on("provider.identity", refuse("not_signed_in")) }, "held", "not_signed_in"},
		"capture unread":    {func(b *party) { b.on("provider.capture", refuse("capture_unknown")) }, "held", "capture_unknown"},
	} {
		t.Run(name, func(t *testing.T) {
			h, s := hubFor(t), greeting("before")
			b, c, r := push(t, h, s, "after")
			tc.change(b)
			j := commit(c, r)
			if j.State != tc.state || !slices.Contains(j.Problems, tc.problem) || s.sent() != 0 {
				t.Fatal(j.State, j.Problems, s.sent())
			}
			if x, ok := c.ask("job.export", `{"jobId":"1"}`).(*p.JobExportReply); !ok || x.Result.Text != "after" || text(t, *r.Job.Path) != "after" {
				t.Fatal("lost the edit")
			}
		})
	}
}

// What the instance may do with an update that it accepted.
func TestReadBack(t *testing.T) {
	for name, tc := range map[string]struct {
		store    func(s *saved) // runs instead of the plain save
		state    string
		value    string
		problems []string
	}{
		"normalized": {func(s *saved) { s.fields["script"] = "after\n"; s.revision++; s.entry++ },
			"conflict", "mismatch", []string{"overlap_possible"}},
		"left out": {func(*saved) {},
			"rejected", "not_saved", []string{"capture_unknown"}},
		"concurrent edit, ours last": {func(s *saved) { s.fields["script"] = "after\r\n"; s.revision += 2; s.entry += 2 },
			"saved", "matched", []string{"overlap_possible", "capture_unknown"}},
		"concurrent edit, theirs last": {func(s *saved) { s.fields["script"] = "theirs"; s.revision += 2; s.entry += 2 },
			"conflict", "mismatch", []string{"overlap_possible", "capture_unknown"}},
		"not captured": {func(s *saved) { s.fields["script"] = "after\r\n"; s.revision++ },
			"saved", "matched", []string{"capture_unknown"}},
	} {
		t.Run(name, func(t *testing.T) {
			h, s := hubFor(t), greeting("before")
			b, c, r := push(t, h, s, "after\r\n")
			b.on("provider.update", func(string) string {
				s.mu.Lock()
				defer s.mu.Unlock()
				s.updates = append(s.updates, p.ProviderUpdateParams{})
				tc.store(s)
				return `"result":{` + target + `,"revision":"` + strconv.Itoa(min(s.revision, 8)) + `","updatedOn":"2026-01-01 00:00:00","updatedBy":"Dev"}`
			})
			j := commit(c, r)
			if j.State != tc.state || *j.Value != tc.value || !slices.Equal(j.Problems, tc.problems) || s.sent() != 1 {
				t.Fatal(j.State, *j.Value, j.Problems, s.sent())
			}
			// Without proof the file keeps its text and its old base.
			f, err := h.files.Resolve(*r.Job.Path)
			if err != nil || f.Revision != "7" || text(t, *r.Job.Path) != "after\r\n" {
				t.Fatal("moved the base: ", f.Revision, err)
			}
			entries, err := h.store.History(f.ID)
			if err != nil {
				t.Fatal(err)
			}
			var kept []string
			for _, entry := range entries {
				old, err := h.store.HistoryText(f.ID, entry.ID)
				if err != nil {
					t.Fatal(err)
				}
				kept = append(kept, entry.Source+" "+old)
			}
			want := []string{"replaced before"}
			if tc.value == "mismatch" {
				want = []string{"server " + s.fields["script"], "replaced before"}
			}
			if !slices.Equal(kept, want) {
				t.Fatalf("%q", kept)
			}
			c.refused("edit.commit", commitParams(r), "wrong_state")
			if s.sent() != 1 {
				t.Fatal("sent again")
			}
		})
	}
}

// The instance saved the text, but its answer never arrives.
func TestLostAfterSave(t *testing.T) {
	for _, lost := range []string{"browser", "caller", "answer", "service"} {
		t.Run(lost, func(t *testing.T) {
			h, s := hubFor(t), greeting("before")
			b, c, r := push(t, h, s, "after")
			save := b.answer("provider.update")
			done := make(chan struct{})
			b.on("provider.update", func(q string) string {
				save(q)
				close(done)
				return ""
			})
			if lost == "answer" {
				b.on("provider.update", func(q string) string { save(q); close(done); return refuse("instance_unavailable")("") })
			}
			c.send("edit.commit", commitParams(r))
			<-done
			switch lost {
			case "browser":
				b.conn.Close()
			case "caller", "service":
				c.conn.Close()
			}
			waitFor(t, func() bool { j, err := h.store.Job(1); return err == nil && j.State == domain.Unknown })
			if lost == "service" {
				h = restart(t, h)
			}
			if lost != "answer" && lost != "caller" {
				b.conn.Close()
				<-b.gone
				s.browser(t, h, false)
			}
			user := cliFor(t, h)
			user.refused("edit.commit", commitParams(r), "wrong_state")
			user.refused("edit.review", `{"jobId":"1"}`, "wrong_state")
			user.refused("job.discard", `{"jobId":"1"}`, "job_active")
			if j := reconciled(user, "1"); j.State != "verified" || *j.Capture != "proven" || s.sent() != 1 {
				t.Fatal(j.State, j.Problems, s.sent())
			}
			if f, err := h.files.Resolve(*r.Job.Path); err != nil || f.Revision != "8" {
				t.Fatal("old base: ", f.Revision, err)
			}
		})
	}
}

// The extension gives these answers to an update only before its PATCH.
func TestNeverSentPushLeavesTheRecordFree(t *testing.T) {
	for outcome, reason := range map[string]string{
		"not_signed_in": "not_signed_in", "tab_unavailable": "tab_unavailable", "provider_unavailable": "provider_unavailable",
		"unsupported_field": "unsupported_field", "too_large": "too_large", "method_not_found": "provider_outdated",
		"invalid_params": "provider_outdated", "invalid_request": "provider_outdated",
	} {
		t.Run(outcome, func(t *testing.T) {
			h, s := hubFor(t), greeting("before")
			b, c, r := push(t, h, s, "after")
			save := b.answer("provider.update")
			b.on("provider.update", refuse(outcome))
			j := commit(c, r)
			if j.State != "rejected" || !slices.Equal(j.Problems, []string{"not_sent", reason}) || j.Value != nil {
				t.Fatal(j.State, j.Problems)
			}
			c.refused("edit.commit", commitParams(r), "wrong_state")
			c.refused("edit.review", `{"jobId":"1"}`, "wrong_state")
			b.on("provider.update", save)
			if j = commit(c, review(c, stage(c, handleOf(t, h, *r.Job.Path), "again").JobID)); j.State != "verified" || s.sent() != 1 {
				t.Fatal("the next push: ", j.State, j.Problems, s.sent())
			}
		})
	}
}

// These can also follow the PATCH, or say nothing about it.
func TestUncertainRefusalStaysUnknown(t *testing.T) {
	for _, outcome := range []string{"timeout", "instance_unavailable", "internal_error", "identity_changed", "busy", "provider_disconnected", "invalid_reply"} {
		h, s := hubFor(t), greeting("before")
		b, c, r := push(t, h, s, "after")
		b.on("provider.update", refuse(outcome))
		if j := commit(c, r); j.State != "unknown" || !slices.Equal(j.Problems, []string{"delivery_unknown"}) {
			t.Error(outcome, j.State, j.Problems)
		}
	}
}

// Chrome accepts 1 MiB from the native host. What counts is the whole encoded request.
func TestOversizedTextIsHeldBeforeApproval(t *testing.T) {
	for name, tc := range map[string]struct {
		text string
		fits bool
	}{
		"well below": {strings.Repeat("x", p.MaxNative-2000), true},
		"envelope":   {strings.Repeat("x", p.MaxNative-100), false},
		"escaped":    {strings.Repeat("\n", p.MaxNative/2), false},
		"above":      {strings.Repeat("x", p.MaxNative+1), false},
	} {
		t.Run(name, func(t *testing.T) {
			h, s := hubFor(t), greeting("before")
			allowPush(t, h)
			f := s.browser(t, h, false).openField(s.table, "script")
			edit(t, f.Path, tc.text)
			c := cliFor(t, h)
			r := review(c, stage(c, f.Handle, "op").JobID)
			if tc.fits != (r.ReviewID != nil) || !tc.fits && (r.Job.State != "held" || !slices.Equal(r.Preconditions, []string{"too_large"})) {
				t.Fatal(r.Job.State, r.Preconditions)
			}
		})
	}
}

func handleOf(t *testing.T, h *hub, path string) string {
	t.Helper()
	f, err := h.files.Resolve(path)
	if err != nil {
		t.Fatal(err)
	}
	return strconv.FormatInt(f.ID, 10)
}

// clock lets a test move the time of a hub.
type clock struct{ ahead atomic.Int64 }

func (c *clock) set(h *hub) *hub {
	h.now = func() time.Time { return time.Now().Add(time.Duration(c.ahead.Load())) }
	return h
}
func (c *clock) pass(d time.Duration) { c.ahead.Add(int64(d)) }

// lostPush commits an edit whose reply is lost before the instance has saved it.
// The returned function is the instance finishing its work.
func lostPush(t *testing.T, h *hub, s *saved) (c *party, late func()) {
	t.Helper()
	b, c, r := push(t, h, s, "after")
	save := b.answer("provider.update")
	sent := make(chan string, 1)
	b.on("provider.update", func(q string) string { sent <- q; return refuse("timeout")("") })
	if j := commit(c, r); j.State != "unknown" {
		t.Fatal(j.State)
	}
	b.on("provider.update", save)
	q := <-sent
	return c, func() { save(q) }
}

// The old text proves nothing while the instance may still be at work.
func TestLateUpdateIsFound(t *testing.T) {
	var at clock
	h, s := at.set(hubFor(t)), greeting("before")
	c, late := lostPush(t, h, s)
	if j := reconciled(c, "1"); j.State != "unknown" || *j.Value != "unknown" || !slices.Equal(j.Problems, []string{"delivery_unknown"}) {
		t.Fatal(j.State, *j.Value, j.Problems)
	}
	late()
	if j := reconciled(c, "1"); j.State != "verified" || s.sent() != 1 {
		t.Fatal(j.State, j.Problems, s.sent())
	}
}

// The instance may finish between a slow read and the end of the wait.
func TestReadBeforeSettlingProvesNothing(t *testing.T) {
	var at clock
	h, s := at.set(hubFor(t)), greeting("before")
	b, c, r := push(t, h, s, "after")
	b.on("provider.update", refuse("timeout"))
	if j := commit(c, r); j.State != "unknown" {
		t.Fatal(j.State)
	}
	at.pass(settling - 10*time.Second)
	read := b.answer("provider.read")
	b.on("provider.read", func(q string) string {
		reply := read(q)
		at.pass(20 * time.Second)
		return reply
	})
	if j := reconciled(c, "1"); j.State != "unknown" {
		t.Fatal(j.State)
	}
	if j := reconciled(c, "1"); j.State != "rejected" {
		t.Fatal(j.State, j.Problems)
	}
}

func TestSettlingOutlivesTheService(t *testing.T) {
	var at clock
	h, s := at.set(hubFor(t)), greeting("before")
	lostPush(t, h, s)
	at.pass(settling / 2)
	h = at.set(restart(t, h))
	s.browser(t, h, false)
	c := cliFor(t, h)
	if j := reconciled(c, "1"); j.State != "unknown" {
		t.Fatal("forgot when it was sent: ", j.State)
	}
	// Checking must not start the wait again.
	at.pass(settling / 2)
	// The instance never confirmed the update, so the advice about a refusal stays.
	if j := reconciled(c, "1"); j.State != "rejected" || *j.Value != "not_saved" || !slices.Equal(j.Problems, []string{"delivery_unknown", "capture_unknown"}) {
		t.Fatal(j.State, j.Problems)
	}
}

// A clock that was set back must not block the record for good.
func TestSettlingAfterTheClockWasSetBack(t *testing.T) {
	var at clock
	h, s := at.set(hubFor(t)), greeting("before")
	at.pass(1000 * settling)
	c, _ := lostPush(t, h, s)
	at.pass(-1000 * settling)
	if j := reconciled(c, "1"); j.State != "unknown" {
		t.Fatal(j.State)
	}
	at.pass(settling)
	if j := reconciled(c, "1"); j.State != "rejected" {
		t.Fatal(j.State, j.Problems)
	}
}

// Earlier versions did not store when they sent a job.
func TestSettlingOfAnEarlierJob(t *testing.T) {
	var at clock
	h, s := at.set(hubFor(t)), greeting("before")
	c, _ := lostPush(t, h, s)
	database(t, h, "UPDATE edits SET metadata=CAST(json_remove(CAST(metadata AS TEXT),'$.Settled') AS BLOB)")
	if j := reconciled(c, "1"); j.State != "unknown" {
		t.Fatal(j.State)
	}
	at.pass(settling)
	if j := reconciled(c, "1"); j.State != "rejected" {
		t.Fatal(j.State, j.Problems)
	}
}

// After an answer to the update the instance has nothing left to do.
func TestAcknowledgedPushNeedsNoSettling(t *testing.T) {
	h, s := hubFor(t), greeting("before")
	b, c, r := push(t, h, s, "after")
	read := b.answer("provider.read")
	b.on("provider.update", func(string) string {
		b.on("provider.read", refuse("timeout"))
		return `"result":{` + target + `,"revision":"7","updatedOn":"2026-01-01 00:00:00","updatedBy":"Dev"}`
	})
	if j := commit(c, r); j.State != "unknown" {
		t.Fatal(j.State)
	}
	b.on("provider.read", read)
	if j := reconciled(c, "1"); j.State != "rejected" || *j.Value != "not_saved" || !slices.Equal(j.Problems, []string{"capture_unknown"}) {
		t.Fatal(j.State, j.Problems)
	}
}

// The instance confirmed revision 8. A replica or a cache can still answer with the
// record as it was, also after a restart, and that does not undo the confirmation.
func TestConfirmedPushIsNotRejectedByAnOlderRead(t *testing.T) {
	var at clock
	h, s := at.set(hubFor(t)), greeting("before")
	b, c, r := push(t, h, s, "after")
	read, save := b.answer("provider.read"), b.answer("provider.update")
	old := read(`{` + target + `,"fields":["script"]}`)
	if !strings.Contains(old, `"text":"before"`) {
		t.Fatal(old)
	}
	b.on("provider.update", func(q string) string {
		b.on("provider.read", func(string) string { return old })
		return save(q)
	})
	if j := commit(c, r); j.State != "unknown" || *j.Value != "unknown" || !slices.Equal(j.Problems, []string{"delivery_unknown"}) {
		t.Fatal(j.State, *j.Value, j.Problems)
	}
	at.pass(10 * settling)
	h = at.set(restart(t, h))
	b = s.browser(t, h, false)
	b.on("provider.read", func(string) string { return old })
	c = cliFor(t, h)
	if j := reconciled(c, "1"); j.State != "unknown" {
		t.Fatal("forgot the confirmation: ", j.State, j.Problems)
	}
	// An older text of somebody else is not their later edit either.
	b.on("provider.read", func(string) string { return strings.Replace(old, "before", "theirs", 1) })
	if j := reconciled(c, "1"); j.State != "unknown" {
		t.Fatal("took an older text for a conflict: ", j.State, j.Problems)
	}
	b.on("provider.read", read)
	if j := reconciled(c, "1"); j.State != "verified" || s.sent() != 1 {
		t.Fatal(j.State, j.Problems, s.sent())
	}
}

// Going back to the text from before a push is an edit, although the file then
// equals its base. Only a proven capture moves the base.
func TestRestoredOldTextIsPending(t *testing.T) {
	for name, tc := range map[string]struct {
		state  string
		update func(b *party, s *saved, path string)
	}{
		"not captured": {"saved", func(b *party, s *saved, path string) {
			save := b.answer("provider.update")
			b.on("provider.update", func(q string) string {
				defer func() { s.mu.Lock(); s.entry = 0; s.mu.Unlock() }()
				return save(q)
			})
		}},
		"restored during the push": {"verified", func(b *party, s *saved, path string) {
			save := b.answer("provider.update")
			b.on("provider.update", func(q string) string { edit(t, path, "before"); return save(q) })
		}},
		"normalized": {"conflict", func(b *party, s *saved, path string) {
			save := b.answer("provider.update")
			b.on("provider.update", func(q string) string {
				defer func() { s.mu.Lock(); s.fields["script"] = "after\n"; s.mu.Unlock() }()
				return save(q)
			})
		}},
		"lost reply": {"unknown", func(b *party, s *saved, path string) {
			save := b.answer("provider.update")
			b.on("provider.update", func(q string) string { save(q); return refuse("timeout")("") })
		}},
	} {
		t.Run(name, func(t *testing.T) {
			h, s := hubFor(t), greeting("before")
			b, c, r := push(t, h, s, "after")
			path, save := *r.Job.Path, b.answer("provider.update")
			tc.update(b, s, path)
			if j := commit(c, r); j.State != tc.state {
				t.Fatal(j.State, j.Problems)
			}
			b.on("provider.update", save)
			edit(t, path, "before")
			h = restart(t, h) // it is not only remembered in memory
			s.browser(t, h, false)
			c = cliFor(t, h)
			if got := c.ask("workspace.resolve", pathParams(path)).(*p.WorkspaceResolveReply).Result; got.State != "modified" {
				t.Error("the file is ", got.State)
			}
			for range 2 {
				if f := c.refresh(path); f.State != "local_changes" || text(t, path) != "before" {
					t.Fatal("refresh lost the restored text: ", f.State)
				}
			}
			if tc.state == "unknown" {
				return
			}
			// It is pushed like any other edit.
			q := pathParams(path)
			d := c.ask("field.diff", q).(*p.FieldDiffReply).Result
			if _, ok := c.ask("conflict.resolve", q[:len(q)-1]+`,"keep":"local","remoteRevision":"`+d.RemoteRevision+`"}`).(*p.ConflictResolveReply); !ok {
				t.Fatal("not resolved")
			}
			if j := commit(c, review(c, stage(c, handleOf(t, h, path), "back").JobID)); j.State != "verified" && j.State != "saved" || s.fields["script"] != "before" {
				t.Fatal(j.State, j.Problems)
			}
		})
	}
}

// Nothing is pending when the instance certainly still has the old text.
func TestOldTextAfterAPushThatDidNotArrive(t *testing.T) {
	var at clock
	for _, sent := range []bool{false, true} {
		h, s := at.set(hubFor(t)), greeting("before")
		b, c, r := push(t, h, s, "after")
		b.on("provider.update", refuse(map[bool]string{false: "tab_unavailable", true: "timeout"}[sent]))
		commit(c, r)
		path := *r.Job.Path
		edit(t, path, "before")
		if sent {
			// The update may still arrive. Until that is settled the text is pending.
			if f := c.refresh(path); f.State != "local_changes" {
				t.Fatal(f.State)
			}
			if got := c.ask("workspace.resolve", pathParams(path)).(*p.WorkspaceResolveReply).Result; got.State != "modified" {
				t.Fatal("the file is ", got.State)
			}
			at.pass(settling)
			if j := reconciled(c, "1"); j.State != "rejected" {
				t.Fatal(j.State)
			}
		}
		if got := c.ask("workspace.resolve", pathParams(path)).(*p.WorkspaceResolveReply).Result; got.State != "synced" {
			t.Fatal("the file is ", got.State)
		}
		s.set("script", "theirs")
		if f := c.refresh(path); f.State != "updated" || text(t, path) != "theirs" {
			t.Fatal(f.State)
		}
	}
}

// An unknown result blocks every other push to the record, of any field and client,
// until an unchanged record proves that the update did not arrive.
func TestUnknownBlocksTheRecord(t *testing.T) {
	var at clock
	h := at.set(hubFor(t))
	allowPush(t, h)
	s := &saved{table: "sp_widget", revision: 7, fields: map[string]string{"script": "a", "css": "b"}}
	b := s.browser(t, h, false)
	script, css := b.openField("sp_widget", "script"), b.openField("sp_widget", "css")
	edit(t, script.Path, "a2")
	edit(t, css.Path, "b2")
	c, e := cliFor(t, h), connect(t, h, "neovim")
	first, second := review(c, stage(c, script.Handle, "op").JobID), review(e, stage(e, css.Handle, "op").JobID)
	save := b.answer("provider.update")
	b.on("provider.update", refuse("timeout")) // and the text did not arrive
	if j := commit(c, first); j.State != "unknown" {
		t.Fatal(j.State)
	}
	b.on("provider.update", save)
	blocked := func(r p.EditReviewResult) {
		t.Helper()
		if j := commit(e, r); j.State != "held" || !slices.Equal(j.Problems, []string{"unresolved_push"}) || s.sent() != 0 {
			t.Fatal(j.State, j.Problems, s.sent())
		}
	}
	blocked(second)
	// The record is unchanged, but the update may still be on its way.
	for range 3 {
		if j := reconciled(e, first.Job.JobID); j.State != "unknown" || *j.Value != "unknown" {
			t.Fatal(j.State, j.Problems)
		}
		blocked(review(e, second.Job.JobID))
		at.pass(settling/2 - 5*time.Second)
	}
	if j := reconciled(e, first.Job.JobID); j.State != "rejected" || *j.Value != "not_saved" {
		t.Fatal(j.State, j.Problems)
	}
	if j := commit(e, review(e, second.Job.JobID)); j.State != "verified" || s.sent() != 1 || s.updates[0].Field != "css" {
		t.Fatal(j.State, j.Problems)
	}
}

func TestDuplicateAndReorderedReplies(t *testing.T) {
	h, s := hubFor(t), greeting("before")
	b, c, r := push(t, h, s, "after")
	for _, method := range []string{"provider.update", "provider.read", "provider.identity", "provider.capture"} {
		once := b.answer(method)
		b.on(method, func(q string) string {
			body := once(q)
			// Replies to requests that are not open yet, then the real one below.
			for _, id := range []string{"s998", "s999"} {
				b.write(`{"jsonrpc":"2.0","id":"` + id + `",` + body + `}`)
			}
			return body
		})
	}
	if j := commit(c, r); j.State != "verified" || s.sent() != 1 {
		t.Fatal(j.State, j.Problems, s.sent())
	}
}

// Two editors have the same file open and both edit the same base.
func TestTwoEditorsOneBase(t *testing.T) {
	h, s := hubFor(t), greeting("before")
	allowPush(t, h)
	b := s.browser(t, h, false)
	f := b.openField(s.table, "script")
	stageText := func(c *party, text string) string {
		reply, ok := c.ask("edit.stage", `{"handle":"`+f.Handle+`","intent":"explicit","operationId":"op","text":"`+text+`"}`).(*p.EditStageReply)
		if !ok {
			t.Fatal("not staged")
		}
		return reply.Result.JobID
	}
	vim, code := connect(t, h, "neovim"), connect(t, h, "vscode")
	one, two := stageText(vim, "from vim"), stageText(code, "from code")
	if one == two {
		t.Fatal("equal operation IDs of two editors share a job")
	}
	first, second := review(vim, one), review(code, two)
	if j := commit(vim, first); j.State != "verified" {
		t.Fatal(j.State, j.Problems)
	}
	if j := commit(code, second); j.State != "conflict" || !slices.Contains(j.Problems, "stale_base") {
		t.Fatal(j.State, j.Problems)
	}
	if s.sent() != 1 || s.fields["script"] != "from vim" {
		t.Fatal("overwrote the first editor")
	}
	if x, ok := cliFor(t, h).ask("job.export", `{"jobId":"`+two+`"}`).(*p.JobExportReply); !ok || x.Result.Text != "from code" {
		t.Fatal("lost the second version")
	}
}

// Reads for two fields are answered in the other order.
func TestReorderedReads(t *testing.T) {
	h := hubFor(t)
	s := &saved{table: "sp_widget", revision: 7, fields: map[string]string{"script": "server()", "css": ".a{}"}}
	b := s.browser(t, h, false)
	read := b.answer("provider.read")
	cssRead := make(chan struct{})
	b.on("provider.read", func(q string) string {
		if strings.Contains(q, `"css"`) {
			defer close(cssRead)
			return read(q)
		}
		<-cssRead
		return read(q)
	})
	b.send("field.open", openParams("sp_widget", "script"))
	b.request("provider.read")
	b.send("field.open", openParams("sp_widget", "css"))
	for range 2 {
		r, ok := b.receive("field.open").(*p.FieldOpenReply)
		if !ok {
			t.Fatal("refused")
		}
		want := s.fields["script"]
		if strings.HasSuffix(r.Result.Path, ".css") {
			want = s.fields["css"]
		}
		if text(t, r.Result.Path) != want {
			t.Fatal("mixed up ", r.Result.Path)
		}
	}
}

// A few thousand edits wait while no browser is connected.
func TestLongQueue(t *testing.T) {
	t.Parallel()
	const jobs = 3000
	h, s := hubFor(t), greeting("before")
	f := s.browser(t, h, false).openField(s.table, "script")
	edit(t, f.Path, "after")
	c := cliFor(t, h)
	stage(c, f.Handle, "op")
	database(t, h, `WITH RECURSIVE n(i) AS (VALUES(2) UNION ALL SELECT i+1 FROM n WHERE i<3000)
 INSERT INTO jobs SELECT i,client,'op'||i,origin,table_name,sys_id,field,principal,domain,generation,scope,update_set,base,snapshot,state,version,updated_at FROM jobs,n WHERE id=1`,
		`INSERT INTO edits SELECT id,1,previous,metadata,entries,created FROM jobs,edits WHERE id>1 AND job=1`)
	h = restart(t, h)
	c = cliFor(t, h)
	list, ok := c.ask("job.list", "{}").(*p.JobListReply)
	if !ok || len(list.Result.Jobs) != jobs {
		t.Fatal("the queue cannot be listed")
	}
	if wire, err := json.Marshal(list.Result); err != nil || len(wire) > p.MaxFrame/2 {
		t.Fatal("no room for a longer queue: ", len(wire), err)
	}
	// Events are pruned, so a client that was away reads the list instead.
	page, ok := c.ask("events.resume", `{"cursor":0}`).(*p.EventsResumeReply)
	if !ok || !page.Result.Refresh || len(page.Result.Changes) != 0 || page.Result.Cursor != jobs {
		t.Fatalf("%+v", page)
	}
	page, ok = c.ask("events.resume", `{"cursor":2000}`).(*p.EventsResumeReply)
	if !ok || page.Result.Refresh || len(page.Result.Changes) != 1000 {
		t.Fatalf("%+v", page)
	}
	if job := stage(c, f.Handle, "one-more"); job.JobID != "3001" || job.State != "staged" {
		t.Fatal(job.JobID, job.State)
	}
}

// The scope is read page by page, one page at a time.
func TestLargeScope(t *testing.T) {
	t.Parallel()
	const records = 7500
	_, b, c := scopeParties(t)
	b.on("provider.scope", result(scopeReply(`{"table":"sys_script_include","count":7500},{"table":"sys_script","count":7500}`)))
	var open, most, calls atomic.Int32
	list := page(records)
	b.on("provider.list", func(params string) string {
		most.Store(max(most.Load(), open.Add(1)))
		defer open.Add(-1)
		calls.Add(1)
		var q p.ProviderListParams
		if json.Unmarshal([]byte(params), &q) != nil || q.Limit > pageSize {
			t.Error("a page without a limit")
		}
		return list(params)
	})
	r := c.scope()
	if len(r.Fields) != 2*records || len(r.Problems) != 0 || calls.Load() != 16 || most.Load() != 1 {
		t.Fatal(len(r.Fields), r.Problems, calls.Load(), most.Load())
	}
	if wire, err := json.Marshal(r); err != nil || len(wire) > p.MaxFrame/2 {
		t.Fatal("no room for a larger scope: ", len(wire), err)
	}
}
