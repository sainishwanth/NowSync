package store

import (
	"database/sql"
	"errors"
	"fmt"
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
)

func projection(t *testing.T, path string) Projection {
	return Projection{Target: fixture(t, "").Target, Root: "/w", Path: path, Name: "Greeting", Principal: "dev", NextRevision: "7", Next: domain.Freeze([]byte("one\r\n"))}
}

func TestProjection(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	want := projection(t, "acmedev/Greeting.script.js")
	if _, e := s.Projection("/w", want.Target); !errors.Is(e, sql.ErrNoRows) {
		t.Fatal("found a missing projection", e)
	}
	id, e := s.Reserve(want)
	if e != nil {
		t.Fatal(e)
	}
	want.ID = id
	// The file may not exist yet, so the base stays unknown until it is confirmed.
	if got, e := s.Projection("/w", want.Target); e != nil || got != want || got.Settled {
		t.Fatal("reserved", got, e)
	}
	// Another operation can record a newer text after the file was compared.
	for _, seen := range []Projection{{NextRevision: "8", Next: want.Next}, {NextRevision: "7", Next: domain.Freeze([]byte("two"))}} {
		if e = s.Settle(id, seen.NextRevision, seen.Next); !errors.Is(e, ErrMoved) {
			t.Fatal("confirmed what nobody compared: ", e)
		}
		if got, e := s.ProjectionByID(id); e != nil || got != want {
			t.Fatal("moved the base", got, e)
		}
	}
	if e = s.Settle(id, "7", want.Next); e != nil {
		t.Fatal(e)
	}
	want.Settled, want.Base, want.Revision = true, want.Next, want.NextRevision
	if e = s.Expect(id, "Renamed", "other", "8", domain.Freeze([]byte("two"))); e != nil {
		t.Fatal(e)
	}
	want.Name, want.Principal, want.NextRevision, want.Next = "Renamed", "other", "8", domain.Freeze([]byte("two"))
	s.Close()
	s = openTest(t, path)
	if got, e := s.ProjectionAt("/w", "ACMEDEV/greeting.script.js"); e != nil || got != want {
		t.Fatal("lookup by folded path", got, e)
	}
	if roots, e := s.Roots(); e != nil || len(roots) != 1 || roots[0] != "/w" {
		t.Fatal("roots", roots, e)
	}
}

// A queue of the version before did not store the last text that was sent. Its jobs know it.
func TestUpgradeFindsTheLastSentText(t *testing.T) {
	for state := domain.Staged; int(state) <= domain.StateCount; state++ {
		path := pathFor(t)
		s := openTest(t, path)
		id, e := s.Reserve(projection(t, "a"))
		if e == nil {
			e = s.Settle(id, "7", projection(t, "a").Next)
		}
		if e != nil {
			t.Fatal(e)
		}
		u := fixture(t, "op")
		u.Base, u.Before = "7", projection(t, "a").Next
		if _, _, e = s.StageEdit("a", u, id, []byte("{}")); e != nil {
			t.Fatal(e)
		}
		sent := state != domain.Rejected && state != domain.Discarded && state != domain.Staged
		for _, query := range []string{
			fmt.Sprintf("UPDATE jobs SET state=%d", state),
			map[bool]string{true: "UPDATE edits SET entries='{}'", false: "SELECT 1"}[state != domain.Staged],
			"ALTER TABLE projections DROP COLUMN replaced; PRAGMA user_version=4",
		} {
			if _, e = s.db.Exec(query); e != nil {
				t.Fatal(e)
			}
		}
		s.Close()
		s = openTest(t, path)
		if p, e := s.ProjectionByID(id); e != nil || p.Replaced != sent {
			t.Error(state, p.Replaced, e)
		}
	}
}

func TestUpgradeErasesLegacySentCopyButKeepsRollbackGuard(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	p := projection(t, "a")
	id, err := s.Reserve(p)
	if err == nil {
		err = s.Settle(id, p.NextRevision, p.Next)
	}
	if err != nil {
		t.Fatal(err)
	}
	// Recreate the v5 projection left behind after discarding a sent job.
	if _, err = s.db.Exec(`ALTER TABLE projections DROP COLUMN replaced;
		ALTER TABLE projections ADD COLUMN sent BLOB; PRAGMA user_version=5`); err != nil {
		t.Fatal(err)
	}
	text, part := secretText(2, 9000)
	if _, err = s.db.Exec("UPDATE projections SET sent=?", []byte(text)); err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil || !onDisk(t, path, part) {
		t.Fatal("legacy copy missing", err)
	}
	s = openTest(t, path)
	if got, err := s.ProjectionByID(id); err != nil || !got.Replaced || got.Base != p.Next {
		t.Fatal("lost rollback guard or base", err)
	}
	if onDisk(t, path, part) {
		t.Fatal("legacy sent copy remains in the queue")
	}
}

func TestProjectionCollision(t *testing.T) {
	s := openTest(t, pathFor(t))
	p := projection(t, "acmedev/Greeting.script.js")
	if _, e := s.Reserve(p); e != nil {
		t.Fatal(e)
	}
	p.Target, _ = domain.NewTarget("https://acmedev.service-now.com", "sys_script_include", "22222222222222222222222222222222", "script")
	p.Path = "acmedev/greeting.script.js"
	if _, e := s.Reserve(p); !errors.Is(e, ErrTaken) {
		t.Fatal("two records share a file on a case-insensitive disk", e)
	}
	p.Root = "/other"
	if _, e := s.Reserve(p); e != nil {
		t.Fatal("roots are independent", e)
	}
}

func TestPendingOpen(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	p := projection(t, "a")
	id, e := s.Reserve(p)
	if e != nil {
		t.Fatal(e)
	}
	for range 2 { // A second click on the same field stays one open.
		if _, e = s.QueueOpen(PendingOpen{Editor: "neovim", Projection: id, Production: true, Expires: 100}); e != nil {
			t.Fatal(e)
		}
	}
	s.Close()
	s = openTest(t, path)
	if opens, e := s.ClaimOpens("vscode", 99); e != nil || len(opens) != 0 {
		t.Fatal("claimed by another editor", e)
	}
	opens, e := s.ClaimOpens("neovim", 99)
	if e != nil || len(opens) != 1 || opens[0].Projection != id || !opens[0].Production || opens[0].ID == 0 {
		t.Fatal("lost after restart", opens, e)
	}
	if opens, e = s.ClaimOpens("neovim", 99); e != nil || len(opens) != 0 {
		t.Fatal("claimed twice", e)
	}
	if _, e = s.QueueOpen(PendingOpen{Editor: "neovim", Projection: id, Expires: 100}); e != nil {
		t.Fatal(e)
	}
	if opens, e = s.ClaimOpens("neovim", 100); e != nil || len(opens) != 0 {
		t.Fatal("claimed after expiry", e)
	}
}

func TestForward(t *testing.T) {
	s := openTest(t, pathFor(t))
	p := projection(t, "a")
	id, err := s.Reserve(p)
	if err != nil {
		t.Fatal(err)
	}
	p.ID = id
	if err = s.Forward(p, "8"); err != ErrMoved {
		t.Fatal("a file that was never written has no base: ", err)
	}
	if err = s.Settle(id, p.NextRevision, p.Next); err != nil {
		t.Fatal(err)
	}
	theirs := domain.Freeze([]byte("theirs"))
	if err = s.Expect(id, p.Name, p.Principal, "8", theirs); err != nil {
		t.Fatal(err)
	}
	seen, err := s.ProjectionByID(id)
	if err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*Projection){
		func(q *Projection) { q.Base = theirs }, func(q *Projection) { q.Revision = "6" },
		func(q *Projection) { q.Next = p.Next }, func(q *Projection) { q.NextRevision = "7" },
	} {
		stale := seen
		change(&stale)
		if err = s.Forward(stale, "9"); err != ErrMoved {
			t.Fatal("moved a file that has changed since it was read: ", err)
		}
	}
	if err = s.Forward(seen, "9"); err != nil {
		t.Fatal(err)
	}
	if got, err := s.ProjectionByID(id); err != nil || got.Base != p.Next || got.Next != p.Next || got.Revision != "9" || got.NextRevision != "9" || got.Replaced {
		t.Fatal(got.Revision, got.NextRevision, err)
	}
	if _, err = s.db.Exec("UPDATE projections SET replaced=1"); err != nil {
		t.Fatal(err)
	}
	seen, err = s.ProjectionByID(id)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Forward(seen, "10"); err != ErrMoved {
		t.Fatal("a push without a known end can still arrive: ", err)
	}
}

func TestOnlyAPassedReviewChangesTheRevisionOfAJob(t *testing.T) {
	s := openTest(t, pathFor(t))
	id, _, err := s.StageEdit("a", fixture(t, "op"), 1, []byte("{}"))
	if err != nil {
		t.Fatal(err)
	}
	j, err := s.Job(id)
	if err != nil {
		t.Fatal(err)
	}
	for _, event := range []domain.Event{domain.Check, domain.ChecksPassed, domain.Approve, domain.Hold} {
		next := j
		next.Update.Base += "9"
		if _, err = s.AdvanceEdit(next, event, []byte("{}")); (err == nil) != (event == domain.ChecksPassed) {
			t.Fatal(event, err)
		}
		if err != nil {
			if j, err = s.AdvanceEdit(j, event, []byte("{}")); err != nil {
				t.Fatal(event, err)
			}
			continue
		}
		if j, err = s.Job(id); err != nil || j.Update.Base != next.Update.Base {
			t.Fatal(j.Update.Base, err)
		}
	}
}
