package store

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
)

func TestDiscard(t *testing.T) {
	s := openTest(t, pathFor(t))
	j := ready(t, s, fixture(t, "a"))
	if e := s.Discard(j.ID); !errors.Is(e, ErrActive) {
		t.Fatal("discarded a ready job", e)
	}
	if _, e := s.Export(j.ID); !errors.Is(e, ErrActive) {
		t.Fatal("exported a ready job", e)
	}
	j, e := s.Advance(j.ID, j.State, j.Version, domain.Hold)
	if e != nil {
		t.Fatal(e)
	}
	if text, e := s.Export(j.ID); e != nil || text != j.Update.Value {
		t.Fatal("export", e)
	}
	if e = s.Discard(j.ID); e != nil {
		t.Fatal(e)
	}
	got, e := s.Job(j.ID)
	if e != nil || got.State != domain.Discarded || got.Update.Value != (domain.Snapshot{}) {
		t.Fatal("kept the discarded text", e)
	}
	page, e := s.Resume(0)
	if e != nil || page.Events[len(page.Events)-1].State != domain.Discarded {
		t.Fatal("other clients do not learn of it", e)
	}
	if e = s.Discard(j.ID); !errors.Is(e, ErrActive) {
		t.Fatal("discarded twice", e)
	}
}

func finish(t *testing.T, s *Store, op string, last domain.Event) int64 {
	u := fixture(t, op)
	j := ready(t, s, u)
	j, e := s.Dispatch(j.ID, j.Version, func(domain.Update) error { return nil })
	if e != nil {
		t.Fatal(e)
	}
	if last != domain.Refused {
		if j, e = s.Advance(j.ID, j.State, j.Version, domain.Acknowledged); e != nil {
			t.Fatal(e)
		}
	}
	if _, e = s.Advance(j.ID, j.State, j.Version, last); e != nil {
		t.Fatal(e)
	}
	return j.ID
}

func TestClean(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	now := time.Now()
	old := finish(t, s, "old", domain.ValueAndCaptureProven)
	conflict := finish(t, s, "conflict", domain.Mismatch)
	refused := finish(t, s, "refused", domain.Refused)
	if _, e := s.db.Exec("UPDATE jobs SET updated_at=?", now.Add(-31*24*time.Hour).Unix()); e != nil {
		t.Fatal(e)
	}
	recent := finish(t, s, "recent", domain.ValueAndCaptureProven)
	var backups []string
	for i := range 5 {
		name := fmt.Sprintf("%s.backup-%d", path, 9-i)
		if e := os.WriteFile(name, []byte{byte(i)}, 0600); e != nil {
			t.Fatal(e)
		}
		if e := os.Chtimes(name, now, now.Add(time.Duration(i)*time.Minute)); e != nil {
			t.Fatal(e)
		}
		backups = append(backups, name)
	}
	other := filepath.Join(filepath.Dir(path), "notes.backup-1")
	if e := os.WriteFile(other, nil, 0600); e != nil {
		t.Fatal(e)
	}
	if e := s.Clean(now); e != nil {
		t.Fatal(e)
	}
	jobs, e := s.Jobs()
	if e != nil {
		t.Fatal(e)
	}
	var ids []int64
	for _, j := range jobs {
		ids = append(ids, j.ID)
	}
	// An unresolved conflict still holds the only copy of an edit.
	if !slices.Equal(ids, []int64{conflict, recent}) {
		t.Fatal("kept", ids, "removed", old, refused)
	}
	for i, name := range backups {
		if _, e := os.Stat(name); (e == nil) != (i >= 2) {
			t.Error("backup", i, e)
		}
	}
	if _, e := os.Stat(other); e != nil {
		t.Error("removed an unrelated file")
	}
}

// Clients remember job IDs, so a removed job must not lend its ID to a new one.
func TestCleanNeverReusesIDs(t *testing.T) {
	s := openTest(t, pathFor(t))
	last := finish(t, s, "old", domain.ValueAndCaptureProven)
	if e := s.Clean(time.Now().Add(40 * 24 * time.Hour)); e != nil {
		t.Fatal(e)
	}
	if j, e := s.Job(last); e == nil && j.Update.Value != (domain.Snapshot{}) {
		t.Fatal("kept old text")
	}
	id, e := s.Stage("a", fixture(t, "new"))
	if e != nil || id <= last {
		t.Fatal("reused job ID", id, e)
	}
}
