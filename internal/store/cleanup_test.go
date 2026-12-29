package store

import (
	"bytes"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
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

// A text can be saved elsewhere for as long as the job holds it, whatever its state.
func TestExportWhileThereIsText(t *testing.T) {
	s := openTest(t, pathFor(t))
	id, e := stageFor(t, s, "op", "before", "after")
	if e != nil {
		t.Fatal(e)
	}
	for state := domain.Staged; int(state) <= domain.StateCount; state++ {
		if _, e = s.db.Exec("UPDATE jobs SET state=?", state); e != nil {
			t.Fatal(e)
		}
		text, e := s.Export(id)
		if state == domain.Discarded {
			if !errors.Is(e, ErrNoText) {
				t.Error("exported a discarded job", e)
			}
		} else if e != nil || string(text.Bytes()) != "after" {
			t.Error("not exported in state", state, e)
		}
	}
	// The newest job outlives its text. It must not hand out an empty one instead.
	for _, state := range []domain.State{domain.Verified, domain.Saved} {
		if _, e = s.db.Exec("UPDATE jobs SET state=?", state); e != nil {
			t.Fatal(e)
		}
		if e = s.Clean(time.Now().Add(31 * 24 * time.Hour)); e != nil {
			t.Fatal(e)
		}
		if _, e = s.Export(id); !errors.Is(e, ErrNoText) {
			t.Error("exported a text that is gone", state, e)
		}
	}
	// An empty text is a text.
	if id, e = stageFor(t, s, "empty", "before", ""); e != nil {
		t.Fatal(e)
	}
	if _, e = s.db.Exec("UPDATE jobs SET state=? WHERE id=?", domain.Saved, id); e != nil {
		t.Fatal(e)
	}
	if text, e := s.Export(id); e != nil || text != domain.Freeze(nil) {
		t.Error("took an empty text for a missing one", e)
	}
}

// Only the user gives up an unknown job, and its text stays until the user discards it.
func TestCleanAndRecoverNeverAbandon(t *testing.T) {
	s := openTest(t, pathFor(t))
	given := finish(t, s, "given up", domain.Uncertain)
	j, e := s.Job(given)
	if e == nil {
		_, e = s.Advance(given, j.State, j.Version, domain.Abandon)
	}
	if e != nil {
		t.Fatal(e)
	}
	lost := finish(t, s, "lost", domain.Uncertain)
	if _, e = s.Stage("a", fixture(t, "newest")); e != nil {
		t.Fatal(e)
	}
	if e = errors.Join(s.Recover(), s.Clean(time.Now().Add(1000*24*time.Hour))); e != nil {
		t.Fatal(e)
	}
	for id, want := range map[int64]domain.State{lost: domain.Unknown, given: domain.Abandoned} {
		if j, e = s.Job(id); e != nil || j.State != want || j.Update.Value != fixture(t, "").Value {
			t.Error(j.State, "instead of", want, e)
		}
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

// onDisk reports whether the queue or its log holds text, also in unused space.
func onDisk(t *testing.T, path, text string) bool {
	t.Helper()
	for _, suffix := range []string{"", "-wal", "-journal"} {
		b, e := os.ReadFile(path + suffix)
		if e != nil && !os.IsNotExist(e) {
			t.Fatal(e)
		}
		if bytes.Contains(b, []byte(text)) {
			return true
		}
	}
	return false
}

// held stages a text that only the queue has, and holds it.
func held(t *testing.T, s *Store, text string) int64 {
	t.Helper()
	u := fixture(t, text[:len("operation number 000000")])
	u.Value = domain.Freeze([]byte(text))
	id, e := s.Stage("a", u)
	if e == nil {
		_, e = s.Advance(id, domain.Staged, 1, domain.Cancel)
	}
	if e != nil {
		t.Fatal(e)
	}
	return id
}

// secretText is searched for by its middle, which no other column holds.
func secretText(n, size int) (text, part string) {
	part = fmt.Sprintf("<secret %06d>", n)
	return fmt.Sprintf("operation number %06d ", n) + strings.Repeat(part, 1+size/len(part)), part
}

func TestDiscardAbandonedProjectionErasesSentText(t *testing.T) {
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
	text, part := secretText(1, 9000)
	u := fixture(t, "op")
	u.Base, u.Before, u.Value = p.NextRevision, p.Next, domain.Freeze([]byte(text))
	job, _, err := s.StageEdit("a", u, id, []byte("{}"))
	if err != nil {
		t.Fatal(err)
	}
	j, err := s.Job(job)
	if err != nil {
		t.Fatal(err)
	}
	for _, event := range routes["abandon"] {
		if event == domain.Dispatch {
			j.Update.Entries = "{}"
			j, err = s.DispatchEdit(j, []byte("{}"), func(domain.Update) error { return nil })
		} else {
			j, err = s.Advance(j.ID, j.State, j.Version, event)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if !onDisk(t, path, part) {
		t.Fatal("missing test marker before discard")
	}
	if err = s.Discard(job); err != nil {
		t.Fatal(err)
	}
	if onDisk(t, path, part) {
		t.Fatal("discarded projection text remains on disk")
	}
}

func TestDiscardedTextLeavesTheDisk(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	kept := map[int64]string{}
	// Rows of every size, so that pages split, merge and overflow.
	for n := range 120 {
		text, part := secretText(n, []int{1, 200, 1500, 9000, 100000}[n%5])
		id := held(t, s, text)
		if n%3 == 0 {
			kept[id] = text
			continue
		}
		if !onDisk(t, path, part) {
			t.Fatal("the test looks in the wrong place")
		}
		if e := s.Discard(id); e != nil {
			t.Fatal(e)
		}
		if onDisk(t, path, part) {
			t.Fatal("still on disk: ", n)
		}
	}
	for id, text := range kept {
		if got, e := s.Export(id); e != nil || got != domain.Freeze([]byte(text)) {
			t.Fatal("lost another text: ", id, e)
		}
	}
	sound(t, s)
}

func TestCleanedTextLeavesTheDisk(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	id, e := stageFor(t, s, "op", "<text before>", "<text after>")
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.db.Exec("UPDATE jobs SET state=?", domain.Verified); e != nil {
		t.Fatal(e)
	}
	if e = s.Remember(1, id, "server", "8", domain.Freeze([]byte("<text in the history>"))); e != nil {
		t.Fatal(e)
	}
	if e = s.Clean(time.Now().Add(100 * 24 * time.Hour)); e != nil {
		t.Fatal(e)
	}
	for _, text := range []string{"<text before>", "<text after>", "<text in the history>"} {
		if onDisk(t, path, text) {
			t.Error("still on disk: ", text)
		}
	}
}

func TestReplacedHistoryLeavesTheDisk(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	for i := range 51 {
		if e := s.Remember(1, 0, "local", "7", domain.Freeze(fmt.Appendf(nil, "<version %02d>", i))); e != nil {
			t.Fatal(e)
		}
	}
	if onDisk(t, path, "<version 00>") || !onDisk(t, path, "<version 01>") {
		t.Fatal("the version that fell out is on disk, or another one is not")
	}
}

// Another program that reads the queue delays the erasing, never the user.
func TestDiscardWhileTheQueueIsRead(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	text, part := secretText(1, 9000)
	id := held(t, s, text)
	db, e := sql.Open("sqlite", fileURI(path))
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	reader, e := db.Begin()
	if e != nil {
		t.Fatal(e)
	}
	defer reader.Rollback()
	var jobs int
	if e = reader.QueryRow("SELECT count(*) FROM jobs").Scan(&jobs); e != nil || jobs != 1 {
		t.Fatal(jobs, e)
	}
	start := time.Now()
	if e = s.Discard(id); e != nil {
		t.Fatal("the reader made it fail: ", e)
	}
	if took := time.Since(start); took > 3*time.Second {
		t.Fatal("waited for the reader: ", took)
	}
	if j, e := s.Job(id); e != nil || j.State != domain.Discarded {
		t.Fatal(j.State, e)
	}
	if e = reader.Rollback(); e != nil {
		t.Fatal(e)
	}
	// The next change of any kind catches up.
	if _, e = s.Stage("a", fixture(t, "next")); e != nil {
		t.Fatal(e)
	}
	if onDisk(t, path, part) {
		t.Fatal("never erased")
	}
	var wait int
	if e = s.db.QueryRow("PRAGMA busy_timeout").Scan(&wait); e != nil || wait != 5000 {
		t.Fatal("changed how long other work waits: ", wait, e)
	}
}

// remains puts a queue in the state in which earlier versions left it: the text
// of a discarded job is in unused space. It returns that text and a live job.
func remains(t *testing.T, path string) (part string, live int64, text string) {
	t.Helper()
	s := openTest(t, path)
	text, _ = secretText(1, 9000)
	live = held(t, s, text)
	gone, part := secretText(2, 9000)
	id := held(t, s, gone)
	for _, query := range []string{
		"PRAGMA application_id=0", "PRAGMA secure_delete=OFF",
		fmt.Sprintf("UPDATE jobs SET snapshot=x'',state=%d WHERE id=%d", domain.Discarded, id),
	} {
		if _, e := s.db.Exec(query); e != nil {
			t.Fatal(e)
		}
	}
	if e := s.Close(); e != nil {
		t.Fatal(e)
	}
	if !onDisk(t, path, part) {
		t.Fatal("nothing left to erase")
	}
	return part, live, text
}

func TestEarlierRemainsAreErasedOnce(t *testing.T) {
	path := pathFor(t)
	part, live, text := remains(t, path)
	copies := fakeBackups(t, path, 1)
	if e := os.WriteFile(copies[0], []byte(part), 0600); e != nil {
		t.Fatal(e)
	}
	runs := 0
	erasing = func(string) { runs++ }
	defer func() { erasing = func(string) {} }()
	for range 2 {
		s := openTest(t, path)
		if e := s.Clean(time.Now()); e != nil {
			t.Fatal(e)
		}
		if onDisk(t, path, part) {
			t.Fatal("still on disk")
		}
		if got, e := s.Export(live); e != nil || got != domain.Freeze([]byte(text)) {
			t.Fatal("lost a text: ", e)
		}
		sound(t, s)
		s.Close()
	}
	if runs != 2 {
		t.Fatal("steps in all: ", runs)
	}
	if b, e := os.ReadFile(copies[0]); e != nil || string(b) != part {
		t.Fatal("changed a backup: ", e)
	}
}

// Rebuilding a damaged queue could lose what is still readable.
func TestDamagedQueueIsNotRebuilt(t *testing.T) {
	path := pathFor(t)
	part, _, _ := remains(t, path)
	s := openTest(t, path)
	if _, e := s.db.Exec("PRAGMA foreign_keys=OFF; INSERT INTO outbox(job_id,state,version) VALUES(99,1,1); PRAGMA foreign_keys=ON"); e != nil {
		t.Fatal(e)
	}
	if e := s.Clean(time.Now()); e == nil {
		t.Error("no error")
	}
	if !onDisk(t, path, part) {
		t.Fatal("rebuilt")
	}
	if _, e := s.db.Exec("DELETE FROM outbox WHERE job_id=99"); e != nil {
		t.Fatal(e)
	}
	if e := s.Clean(time.Now()); e != nil || onDisk(t, path, part) {
		t.Fatal("not erased after the repair: ", e)
	}
}

func TestReaderPostponesTheErasing(t *testing.T) {
	path := pathFor(t)
	part, _, _ := remains(t, path)
	s := openTest(t, path)
	db, e := sql.Open("sqlite", fileURI(path))
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	reader, e := db.Begin()
	if e != nil {
		t.Fatal(e)
	}
	defer reader.Rollback()
	var jobs int
	if e = reader.QueryRow("SELECT count(*) FROM jobs").Scan(&jobs); e != nil {
		t.Fatal(e)
	}
	if e = s.Clean(time.Now()); e != nil {
		t.Fatal("the reader made it fail: ", e)
	}
	if e = reader.Rollback(); e != nil {
		t.Fatal(e)
	}
	if e = s.Clean(time.Now()); e != nil || onDisk(t, path, part) {
		t.Fatal("never erased: ", e)
	}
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

// Time alone never removes a rejected text. The user discards it.
func TestRejectedTextDoesNotExpire(t *testing.T) {
	s := openTest(t, pathFor(t))
	id := finish(t, s, "refused", domain.Refused)
	newest := finish(t, s, "newest", domain.Refused)
	for range 2 {
		if e := s.Clean(time.Now().Add(1000 * 24 * time.Hour)); e != nil {
			t.Fatal(e)
		}
	}
	for _, id := range []int64{id, newest} {
		if text, e := s.Export(id); e != nil || text != fixture(t, "").Value {
			t.Fatal("lost a rejected text: ", e)
		}
		if j, e := s.Job(id); e != nil || j.State != domain.Rejected {
			t.Fatal(j.State, e)
		}
	}
	if e := s.Discard(id); e != nil {
		t.Fatal(e)
	}
	if e := s.Clean(time.Now().Add(31 * 24 * time.Hour)); e != nil {
		t.Fatal(e)
	}
	if _, e := s.Job(id); !errors.Is(e, sql.ErrNoRows) {
		t.Fatal("kept a discarded job: ", e)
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
	// A conflict and a rejected push can hold the only copy of an edit.
	if !slices.Equal(ids, []int64{conflict, refused, recent}) {
		t.Fatal("kept", ids, "instead of all but", old)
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
	if _, err := s.db.Exec("ALTER TABLE projections DROP COLUMN delivery; ALTER TABLE projections DROP COLUMN writing; ALTER TABLE projections DROP COLUMN guard; DROP TABLE history; DROP TABLE edits; PRAGMA user_version=3"); err != nil {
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
