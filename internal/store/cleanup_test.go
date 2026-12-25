package store

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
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

// The instance refused the text, so the queue may hold the only copy.
func TestRejectedText(t *testing.T) {
	s := openTest(t, pathFor(t))
	id := finish(t, s, "refused", domain.Refused)
	if text, e := s.Export(id); e != nil || text != fixture(t, "").Value {
		t.Fatal("not exported: ", e)
	}
	if e := s.Discard(id); e != nil {
		t.Fatal(e)
	}
	if j, e := s.Job(id); e != nil || j.State != domain.Discarded || j.Update.Value != (domain.Snapshot{}) {
		t.Fatal("kept the discarded text", e)
	}
}

// The newest job outlives its text. It must not hand out an empty one instead.
func TestCleanedRejectedText(t *testing.T) {
	s := openTest(t, pathFor(t))
	id := finish(t, s, "refused", domain.Refused)
	for range 2 {
		if e := s.Clean(time.Now().Add(31 * 24 * time.Hour)); e != nil {
			t.Fatal(e)
		}
	}
	if _, e := s.Export(id); !errors.Is(e, ErrActive) {
		t.Fatal("exported a text that is gone: ", e)
	}
	page, e := s.Resume(0)
	if last := page.Events[len(page.Events)-1]; e != nil || last.State != domain.Discarded || len(page.Events) != 7 {
		t.Fatal("clients learn of it once: ", page.Events, e)
	}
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
	backups := fakeBackups(t, path, 5)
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
		if _, e := os.Stat(name); (e == nil) != (i >= 3) {
			t.Error("backup", i, e)
		}
	}
	if _, e := os.Stat(other); e != nil {
		t.Error("removed an unrelated file")
	}
}

// fakeBackups are ordered from old to new, against the order of their names.
func fakeBackups(t *testing.T, path string, n int) []string {
	t.Helper()
	var backups []string
	for i := range n {
		name := fmt.Sprintf("%s.backup-%d", path, 9-i)
		if e := os.WriteFile(name, []byte{byte(i)}, 0600); e != nil {
			t.Fatal(e)
		}
		at := time.Now().Add(time.Duration(i-n) * time.Minute)
		if e := os.Chtimes(name, at, at); e != nil {
			t.Fatal(e)
		}
		backups = append(backups, name)
	}
	return backups
}

func TestBackups(t *testing.T) {
	path := pathFor(t)
	if list, e := Backups(path); e != nil || len(list) != 0 {
		t.Fatal("no folder yet: ", list, e)
	}
	openTest(t, path)
	want := fakeBackups(t, path, 3)
	slices.Reverse(want)
	for _, name := range []string{path + ".partial-1", filepath.Join(filepath.Dir(path), "notes.backup-1")} {
		if e := os.WriteFile(name, nil, 0600); e != nil {
			t.Fatal(e)
		}
	}
	if list, e := Backups(path); e != nil || !slices.Equal(list, want) {
		t.Fatal(list, e)
	}
}

// A damaged queue may need any of its backups.
func TestDamagedQueueKeepsEveryBackup(t *testing.T) {
	for name, damage := range map[string]string{
		"integrity": "CREATE TABLE broken(x CHECK(x>0)); PRAGMA ignore_check_constraints=ON; INSERT INTO broken VALUES(0)",
		"reference": "PRAGMA foreign_keys=OFF; INSERT INTO outbox(job_id,state,version) VALUES(99,1,1)",
	} {
		t.Run(name, func(t *testing.T) {
			path := pathFor(t)
			s := openTest(t, path)
			if _, e := s.db.Exec(damage); e != nil {
				t.Fatal(e)
			}
			fakeBackups(t, path, 4)
			if e := s.Clean(time.Now()); e == nil {
				t.Error("no error")
			}
			if list, e := Backups(path); e != nil || len(list) != 4 {
				t.Fatal("removed a backup: ", list, e)
			}
		})
	}
}

// A failed upgrade keeps every backup.
func TestFailedUpgradeKeepsEveryBackup(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	if _, e := s.db.Exec("PRAGMA user_version=" + fmt.Sprint(len(migrations)-1)); e != nil {
		t.Fatal(e)
	}
	s.Close()
	fakeBackups(t, path, 3)
	// The last step fails, because its tables exist already.
	if s, e := Open(path); e == nil {
		s.Close()
		t.Fatal("upgraded")
	}
	if list, e := Backups(path); e != nil || len(list) != 4 {
		t.Fatal(list, e)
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

func TestBackupNamesAndPrivacy(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	names := fakeBackups(t, path, 2)
	other := path + ".backup-notes"
	if err := os.WriteFile(other, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(names[0], 0644); err != nil {
		t.Fatal(err)
	}
	if err := s.Clean(time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(other); err != nil {
		t.Fatal("removed unrelated file")
	}
	for _, name := range names {
		if info, err := os.Stat(name); err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
			t.Error("lost or exposed backup", err)
		}
	}
}

func TestUpgradeRetainsTwoBackups(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	if _, err := s.db.Exec("DROP TABLE history; DROP TABLE edits; PRAGMA user_version=3"); err != nil {
		t.Fatal(err)
	}
	s.Close()
	names := fakeBackups(t, path, 3)
	openTest(t, path)
	list, err := Backups(path)
	if err != nil || len(list) != 2 || list[1] != names[2] {
		t.Fatal("expected new backup and previous newest", len(list), err)
	}
}

func TestWithdrawRequiresProof(t *testing.T) {
	s := openTest(t, pathFor(t))
	id, err := stageFor(t, s, "cancel", "before", "after")
	if err != nil {
		t.Fatal(err)
	}
	j, err := s.Job(id)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Advance(id, j.State, j.Version, domain.Withdraw); err == nil {
		t.Fatal("withdrawn without a copy check")
	}
	if _, err = s.AdvanceEdit(j, domain.Withdraw, nil); err == nil {
		t.Fatal("edit withdrawn without a copy check")
	}
	if _, err = s.Withdraw(j, false); !errors.Is(err, ErrOnlyCopy) {
		t.Fatal("lost only copy", err)
	}
}
