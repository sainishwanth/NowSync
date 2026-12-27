package store

import (
	"bytes"
	"database/sql"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
)

func pathFor(t *testing.T) string {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return filepath.Join(root, "private", "queue #.db")
}

func openTest(t *testing.T, path string) *Store {
	t.Helper()
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func TestSettings(t *testing.T) {
	s := openTest(t, pathFor(t))
	for k, v := range map[string]string{"journal_mode": "wal", "synchronous": "2", "foreign_keys": "1", "busy_timeout": "5000", "secure_delete": "1"} {
		var got string
		if err := s.db.QueryRow("PRAGMA " + k).Scan(&got); err != nil || got != v {
			t.Fatalf("%s got %s %v", k, got, err)
		}
	}
}

func TestFuture(t *testing.T) {
	p := pathFor(t)
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		t.Fatal(err)
	}
	f, e := os.Create(p)
	if e != nil {
		t.Fatal(e)
	}
	f.Close()
	os.Chmod(p, 0600)
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(p)}
	if runtime.GOOS == "windows" {
		u.Path = "/" + u.Path
	}
	db, e := sql.Open("sqlite", u.String())
	if e != nil {
		t.Fatal(e)
	}
	if _, e = db.Exec("pragma user_version=99"); e != nil {
		t.Fatal(e)
	}
	db.Close()
	before, _ := os.ReadFile(p)
	if s, e := Open(p); e == nil {
		s.Close()
		t.Error("accepted newer schema")
	}
	after, _ := os.ReadFile(p)
	if !bytes.Equal(before, after) {
		t.Error("modified newer database")
	}
}

func fixture(t *testing.T, op string) domain.Update {
	target, e := domain.NewTarget("https://acmedev.service-now.com", "sys_script_include", "11111111111111111111111111111111", "script")
	if e != nil {
		t.Fatal(e)
	}
	return domain.Update{Target: target, Identity: domain.Identity{Principal: "dev", Generation: "1", Scope: "app", UpdateSet: "set"}, Operation: op, Base: "b", Value: domain.Freeze([]byte{255, 0, 13, 10})}
}

// State numbers are stored on disk. Changing one needs a migration.
func TestStoredStates(t *testing.T) {
	for i, state := range []domain.State{
		domain.Staged, domain.Checking, domain.AwaitingApproval, domain.Ready, domain.Dispatching, domain.Verifying,
		domain.Verified, domain.Held, domain.Conflict, domain.Unknown, domain.Rejected, domain.Discarded,
		domain.Saved, domain.Abandoned,
	} {
		if int(state) != i+1 {
			t.Errorf("state %d is stored as %d", i+1, state)
		}
	}
}

func TestStage(t *testing.T) {
	for n, b := range [][]byte{{255, 0, 13, 10}, {}} {
		p := pathFor(t)
		s := openTest(t, p)
		u := fixture(t, strconv.Itoa(n))
		u.Value = domain.Freeze(b)
		id, e := s.Stage("a", u)
		if e != nil {
			t.Fatal(e)
		}
		s.Close()
		s = openTest(t, p)
		j, e := s.Job(id)
		if e != nil || j.Update != u || j.State != domain.Staged || j.Version != 1 || j.Client != "a" {
			t.Fatal("lost staged job", e)
		}
		if other, e := s.Stage("a", u); e != nil || other != id {
			t.Fatal("duplicate", e)
		}
		u.Base = "other"
		if _, e = s.Stage("a", u); e == nil {
			t.Fatal("accepted changed base")
		}
	}
}

func TestUpgrade(t *testing.T) {
	p := pathFor(t)
	s := openTest(t, p)
	u := fixture(t, "upgrade")
	id, e := s.Stage("a", u)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.db.Exec("DROP INDEX IF EXISTS by_record;DROP TABLE history;DROP TABLE edits;DROP TABLE opens;DROP TABLE projections;ALTER TABLE jobs DROP COLUMN updated_at;PRAGMA user_version=1"); e != nil {
		t.Fatal(e)
	}
	if e = migrate(s.db, 1, []string{"", "CREATE TABLE interrupted(x); INVALID"}); e == nil {
		t.Fatal("migration succeeded")
	}
	var v int
	if e = s.db.QueryRow("pragma user_version").Scan(&v); e != nil || v != 1 {
		t.Fatal("version advanced")
	}
	if _, e = s.db.Exec("SELECT * FROM interrupted"); e == nil {
		t.Fatal("partial migration")
	}
	s.Close()
	s = openTest(t, p)
	j, e := s.Job(id)
	if e != nil || j.Update != u {
		t.Fatal("lost work", e)
	}
	files, e := filepath.Glob(p + ".backup-*")
	if e != nil || len(files) != 1 {
		t.Fatal("missing backup", e)
	}
	backup, e := sql.Open("sqlite", files[0])
	if e != nil {
		t.Fatal(e)
	}
	defer backup.Close()
	j, e = scanJob(backup.QueryRow(`SELECT id,client,operation,origin,table_name,sys_id,field,principal,domain,generation,scope,update_set,base,snapshot,state,version,0,0,0,x'',x'','' FROM jobs`))
	if e != nil || j.Update != u {
		t.Fatal("bad backup", e)
	}
	if e = backup.QueryRow("pragma user_version").Scan(&v); e != nil || v != 1 {
		t.Fatal("wrong backup version")
	}
}

func ready(t *testing.T, s *Store, u domain.Update) Job {
	id, e := s.Stage("a", u)
	if e != nil {
		t.Fatal(e)
	}
	j, e := s.Job(id)
	if e != nil {
		t.Fatal(e)
	}
	for _, ev := range []domain.Event{domain.Check, domain.ChecksPassed, domain.Approve} {
		old := j
		j, e = s.Advance(j.ID, j.State, j.Version, ev)
		if e != nil {
			t.Fatal(e)
		}
		if _, e = s.Advance(id, old.State, old.Version, ev); e == nil {
			t.Fatal("stale advance")
		}
	}
	return j
}

func TestDispatch(t *testing.T) {
	s := openTest(t, pathFor(t))
	a := ready(t, s, fixture(t, "a"))
	u := fixture(t, "b")
	u.Identity.Principal = "other"
	u.Target, _ = domain.NewTarget(u.Target.QueueKey().Origin, "sys_script_include", u.Target.QueueKey().SysID, "other")
	b := ready(t, s, u)
	if _, e := s.Advance(a.ID, a.State, a.Version, domain.Dispatch); e == nil {
		t.Fatal("bypass")
	}
	calls := 0
	send := func(update domain.Update) error {
		calls++
		j, e := s.Job(a.ID)
		if e != nil || j.State != domain.Dispatching || update != a.Update {
			t.Fatal("not committed")
		}
		return nil
	}
	j, e := s.Dispatch(a.ID, a.Version, send)
	if e != nil || calls != 1 {
		t.Fatal("dispatch", e)
	}
	blocked := func() {
		t.Helper()
		if _, e := s.Dispatch(b.ID, b.Version, send); e == nil || calls != 1 {
			t.Fatal("overlap")
		}
	}
	blocked()
	for _, ev := range []domain.Event{domain.Acknowledged, domain.Uncertain, domain.Reconcile} {
		j, e = s.Advance(j.ID, j.State, j.Version, ev)
		if e != nil {
			t.Fatal(e)
		}
		blocked()
	}
	if _, e = s.Advance(j.ID, j.State, j.Version, domain.ValueAndCaptureProven); e != nil {
		t.Fatal(e)
	}
	if _, e = s.Dispatch(b.ID, b.Version, func(domain.Update) error { return nil }); e != nil {
		t.Fatal(e)
	}
}

func TestResume(t *testing.T) {
	s := openTest(t, pathFor(t))
	a := ready(t, s, fixture(t, "a"))
	for range 2 {
		page, e := s.Resume(1)
		if e != nil || page.FullRefresh || len(page.Events) != 3 || page.Events[0].Sequence != 2 || page.Events[2].State != a.State || page.Events[2].JobID != a.ID {
			t.Fatal("resume", e)
		}
	}
	if _, e := s.db.Exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1024) INSERT INTO outbox(job_id,state,version) SELECT ?,1,i FROM n`, a.ID); e != nil {
		t.Fatal(e)
	}
	page, e := s.Resume(3)
	if e != nil || !page.FullRefresh || page.Cursor != 1028 {
		t.Fatal("expired", e)
	}
	page, e = s.Resume(4)
	if e != nil || page.FullRefresh || len(page.Events) != 1024 {
		t.Fatal("boundary", e)
	}
}

func TestRecover(t *testing.T) {
	s := openTest(t, pathFor(t))
	a := ready(t, s, fixture(t, "a"))
	j, e := s.Dispatch(a.ID, a.Version, func(domain.Update) error { return nil })
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.Advance(j.ID, j.State, j.Version, domain.Acknowledged); e != nil {
		t.Fatal(e)
	}
	id, e := s.Stage("a", fixture(t, "b"))
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.Advance(id, domain.Staged, 1, domain.Check); e != nil {
		t.Fatal(e)
	}
	for range 2 {
		if e = s.Recover(); e != nil {
			t.Fatal(e)
		}
	}
	jobs, e := s.Jobs()
	if e != nil || len(jobs) != 2 || jobs[0].State != domain.Unknown || jobs[1].State != domain.Staged {
		t.Fatal("recover", e)
	}
	p, e := s.Resume(8)
	if e != nil || len(p.Events) != 2 {
		t.Fatal("recovery outbox", e)
	}
}

func TestLimit(t *testing.T) {
	s := openTest(t, pathFor(t))
	s.limit = 4
	u := fixture(t, "a")
	a := ready(t, s, u)
	if id, e := s.Stage("a", u); e != nil || id != a.ID {
		t.Fatal("retry at limit", e)
	}
	u.Operation = "b"
	var full *LimitError
	if id, e := s.Stage("a", u); id != 0 || !errors.As(e, &full) {
		t.Fatal("limit", e)
	}
	j, e := s.Dispatch(a.ID, a.Version, func(domain.Update) error { return nil })
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.Advance(j.ID, j.State, j.Version, domain.Refused); e != nil {
		t.Fatal(e)
	}
	if e = s.Discard(j.ID); e != nil {
		t.Fatal(e)
	}
	if _, e = s.Stage("a", u); e != nil {
		t.Fatal(e)
	}
}

func TestFailedCommit(t *testing.T) {
	s := openTest(t, pathFor(t))
	_, e := s.db.Exec(`CREATE TABLE fault(id INTEGER REFERENCES jobs(id) DEFERRABLE INITIALLY DEFERRED);
 CREATE TRIGGER fail AFTER INSERT ON jobs BEGIN INSERT INTO fault VALUES(-1); END;`)
	if e != nil {
		t.Fatal(e)
	}
	if id, e := s.Stage("a", fixture(t, "a")); id != 0 || e == nil {
		t.Fatal("acknowledged failed commit")
	}
	p, e := s.Resume(0)
	if e != nil || len(p.Events) != 0 {
		t.Fatal("uncommitted events visible", e)
	}
	if _, e = s.db.Exec("DROP TRIGGER fail"); e != nil {
		t.Fatal(e)
	}
	if _, e = s.Stage("a", fixture(t, "a")); e != nil {
		t.Fatal(e)
	}
}

func TestConcurrent(t *testing.T) {
	s := openTest(t, pathFor(t))
	u := fixture(t, "same")
	a := ready(t, s, fixture(t, "other"))
	ids := make(chan int64, 20)
	results := make(chan error, 20)
	for range 20 {
		go func() {
			id, e := s.Stage("a", u)
			if e != nil {
				t.Error(e)
			}
			ids <- id
		}()
		go func() { _, e := s.Advance(a.ID, a.State, a.Version, domain.Hold); results <- e }()
	}
	var first int64
	wins := 0
	for range 20 {
		id := <-ids
		if first == 0 {
			first = id
		}
		if id != first || id == 0 {
			t.Error("duplicate job")
		}
		if e := <-results; e == nil {
			wins++
		} else if !errors.Is(e, ErrStale) {
			t.Error(e)
		}
	}
	p, e := s.Resume(0)
	if e != nil || wins != 1 || len(p.Events) != 6 {
		t.Fatal("concurrent mutations", wins, e)
	}
}

func TestProviderRedaction(t *testing.T) {
	s := openTest(t, pathFor(t))
	a := ready(t, s, fixture(t, "a"))
	_, e := s.Dispatch(a.ID, a.Version, func(u domain.Update) error { return errors.New(string(u.Value.Bytes())) })
	if e == nil || bytes.Contains([]byte(e.Error()), a.Update.Value.Bytes()) {
		t.Fatal("unsafe provider error")
	}
}

func TestFull(t *testing.T) {
	s := openTest(t, pathFor(t))
	var pages int
	if e := s.db.QueryRow("PRAGMA page_count").Scan(&pages); e != nil {
		t.Fatal(e)
	}
	if _, e := s.db.Exec("PRAGMA max_page_count=" + strconv.Itoa(pages)); e != nil {
		t.Fatal(e)
	}
	u := fixture(t, "big")
	u.Value = domain.Freeze(make([]byte, 1<<20))
	if id, e := s.Stage("a", u); e == nil || id != 0 {
		t.Fatal("acknowledged full database")
	}
	p, e := s.Resume(0)
	if e != nil || p.Cursor != 0 {
		t.Fatal("partial stage", e)
	}
}

func TestDispatchCommitFailure(t *testing.T) {
	s := openTest(t, pathFor(t))
	// The returned job has the time before its last step, so compare with the stored one.
	j, err := s.Job(ready(t, s, fixture(t, "send")).ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec(`CREATE TABLE fault(id INTEGER REFERENCES jobs(id) DEFERRABLE INITIALLY DEFERRED);
 CREATE TRIGGER fail AFTER INSERT ON outbox BEGIN INSERT INTO fault VALUES(-1); END;`); err != nil {
		t.Fatal(err)
	}
	_, err = s.Dispatch(j.ID, j.Version, func(domain.Update) error { t.Fatal("sent before durable commit"); return nil })
	if err == nil {
		t.Fatal("failed commit returned success")
	}
	got, err := s.Job(j.ID)
	if err != nil || got != j {
		t.Fatal("failed commit changed job", err)
	}
	page, err := s.Resume(4)
	if err != nil || len(page.Events) != 0 {
		t.Fatal("failed commit emitted event", err)
	}
}
