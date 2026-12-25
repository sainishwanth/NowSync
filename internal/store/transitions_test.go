package store

import (
	"database/sql"
	"database/sql/driver"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
	"modernc.org/sqlite"
)

// routes lead to the transition under test, which is the last event.
var routes = map[string][]domain.Event{
	"check":           {domain.Check},
	"pass":            {domain.Check, domain.ChecksPassed},
	"hold":            {domain.Check, domain.Hold},
	"stale":           {domain.Check, domain.Mismatch},
	"cancel":          {domain.Check, domain.ChecksPassed, domain.Cancel},
	"discard":         {domain.Check, domain.Hold, domain.Discard},
	"withdraw":        {domain.Check, domain.ChecksPassed, domain.Withdraw},
	"approve":         {domain.Check, domain.ChecksPassed, domain.Approve},
	"dispatch":        {domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch},
	"refuse":          {domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Refused},
	"lose reply":      {domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Uncertain},
	"abandon":         {domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Uncertain, domain.Abandon},
	"discard it then": {domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Uncertain, domain.Abandon, domain.Discard},
	"reconcile":       {domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Uncertain, domain.Reconcile},
	"acknowledge":     {domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Acknowledged},
	"verify":          {domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Acknowledged, domain.ValueAndCaptureProven},
	"save":            {domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Acknowledged, domain.ValuePresentCaptureMissing},
	"mismatch":        {domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Acknowledged, domain.Mismatch},
	"not saved":       {domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Acknowledged, domain.NotSaved},
	"capture unknown": {domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Acknowledged, domain.ValuePresentCaptureUnknown},
}

const (
	previousText = "// before λ\r\n"
	editedText   = "\ufeff// after 雪\r\nno newline at the end"
)

// send stands for the instance: every update it receives adds one byte.
func send(path string) func(domain.Update) error {
	return func(domain.Update) error {
		f, e := os.OpenFile(path+".sent", os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if e != nil {
			return e
		}
		defer f.Close()
		_, e = f.Write([]byte{1})
		return e
	}
}

func sent(t *testing.T, path string) int {
	t.Helper()
	b, e := os.ReadFile(path + ".sent")
	if e != nil && !os.IsNotExist(e) {
		t.Fatal(e)
	}
	return len(b)
}

func step(t *testing.T, s *Store, path string, event domain.Event) {
	t.Helper()
	j, e := s.Job(1)
	if e != nil {
		t.Fatal(e)
	}
	switch event {
	case domain.Dispatch:
		_, e = s.Dispatch(j.ID, j.Version, send(path))
	case domain.Discard:
		e = s.Discard(j.ID)
	case domain.Withdraw:
		_, e = s.Withdraw(j, true)
	default:
		_, e = s.AdvanceEdit(j, event, []byte(`{}`))
	}
	if e != nil {
		t.Fatal(e)
	}
}

func TestTransitionChild(t *testing.T) {
	path := os.Getenv("QUEUE_PATH")
	name, point, ok := strings.Cut(os.Getenv("QUEUE_TRANSITION"), "/")
	if !ok {
		return
	}
	sqlite.MustRegisterScalarFunction("kill_here", 0, func(*sqlite.FunctionContext, []driver.Value) (driver.Value, error) { stopHere(); return nil, nil })
	if name == "migrate" {
		i, e := strconv.Atoi(point)
		if e != nil {
			t.Fatal(e)
		}
		if i%2 == 0 {
			// Before the step: the one ahead of it is committed.
			migrations[i/2] = "SELECT kill_here()"
		} else {
			// After its last statement, but before its commit.
			migrations[i/2] += "; SELECT kill_here()"
		}
		s, e := Open(path)
		t.Fatal("migrated ", s != nil, e)
	}
	s := openTest(t, path)
	inside := func(event string) {
		t.Helper()
		if _, e := s.db.Exec("CREATE TEMP TRIGGER killer AFTER " + event + " ON main.jobs BEGIN SELECT kill_here(); END"); e != nil {
			t.Fatal(e)
		}
	}
	switch name {
	case "recover":
		inside("UPDATE OF state")
		t.Fatal("recovered ", s.Recover())
	case "clean":
		inside("DELETE")
		t.Fatal("cleaned ", s.Clean(time.Now().Add(40*24*time.Hour)))
	}
	events := routes[name]
	for _, event := range events[:len(events)-1] {
		step(t, s, path, event)
	}
	if point == "before" {
		inside("UPDATE OF state")
	}
	step(t, s, path, events[len(events)-1])
	if point == "before" {
		t.Fatal("not interrupted")
	}
	stopHere()
}

func sound(t *testing.T, s *Store) {
	t.Helper()
	var check string
	if e := s.db.QueryRow("PRAGMA integrity_check").Scan(&check); e != nil || check != "ok" {
		t.Fatal("integrity: ", check, e)
	}
	var table string
	if e := s.db.QueryRow(`SELECT "table" FROM pragma_foreign_key_check`).Scan(&table); e != sql.ErrNoRows {
		t.Fatal("dangling reference in ", table, e)
	}
}

func TestKillAtEveryTransition(t *testing.T) {
	for name, events := range routes {
		for _, point := range []string{"before", "after"} {
			t.Run(name+"/"+point, func(t *testing.T) {
				t.Parallel()
				path := pathFor(t)
				s := openTest(t, path)
				if id, e := stageFor(t, s, "op", previousText, editedText); e != nil || id != 1 {
					t.Fatal(id, e)
				}
				s.Close()
				kill(t, "TestTransitionChild", "QUEUE_TRANSITION="+name+"/"+point, "QUEUE_PATH="+path)

				done := events
				if point == "before" {
					done = events[:len(events)-1]
				}
				want := domain.Staged
				for _, event := range done {
					var e error
					if want, e = domain.Transition(want, event); e != nil {
						t.Fatal(e)
					}
				}
				s = openTest(t, path)
				sound(t, s)
				j, e := s.Job(1)
				if e != nil || j.State != want || j.Version != int64(len(done)+1) {
					t.Fatal("half a transition: ", j.State, j.Version, e)
				}
				if e = s.Recover(); e != nil {
					t.Fatal(e)
				}
				if j, e = s.Job(1); e != nil || j.State != domain.Recover(want) {
					t.Fatal("recovered as ", j.State, e)
				}
				if j.State == domain.Discarded {
					if j.Update.Value != (domain.Snapshot{}) {
						t.Fatal("kept a discarded text")
					}
				} else if string(j.Update.Value.Bytes()) != editedText || string(j.Update.Before.Bytes()) != previousText {
					t.Fatal("lost an acknowledged text")
				}
				page, e := s.Resume(0)
				if e != nil || len(page.Events) == 0 {
					t.Fatal("no events: ", e)
				}
				if last := page.Events[len(page.Events)-1]; last.State != j.State || last.Version != j.Version {
					t.Fatal("clients are told ", last.State, " instead of ", j.State)
				}

				dispatched := 0
				if slices.Contains(done, domain.Dispatch) {
					dispatched = 1
				}
				if history, e := s.History(j.Projection); e != nil || len(history) != dispatched {
					t.Fatal("copies of the replaced text: ", len(history), e)
				}
				if sent(t, path) != dispatched {
					t.Fatal("sent ", sent(t, path), " want ", dispatched)
				}
				// Whatever is still allowed after the restart, the job is sent once at most.
				for _, event := range []domain.Event{domain.Check, domain.ChecksPassed, domain.Approve, domain.Dispatch, domain.Dispatch} {
					if j, e = s.Job(1); e != nil {
						t.Fatal(e)
					}
					if event == domain.Dispatch {
						s.Dispatch(1, j.Version, send(path))
					} else {
						s.AdvanceEdit(j, event, []byte(`{}`))
					}
				}
				if n := sent(t, path); n > 1 || n == 0 && j.State != domain.Conflict && j.State != domain.Discarded {
					t.Fatal("sent ", n, " in state ", j.State)
				}
			})
		}
	}
}

func TestKillDuringRecovery(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	for _, op := range []string{"a", "b"} {
		ready(t, s, fixture(t, op))
	}
	s.Close()
	kill(t, "TestTransitionChild", "QUEUE_TRANSITION=recover/", "QUEUE_PATH="+path)
	s = openTest(t, path)
	sound(t, s)
	for _, want := range []domain.State{domain.Ready, domain.Staged} {
		jobs, e := s.Jobs()
		if e != nil || len(jobs) != 2 || jobs[0].State != want || jobs[1].State != want {
			t.Fatal("half a recovery: ", jobs, e)
		}
		if e = s.Recover(); e != nil {
			t.Fatal(e)
		}
	}
}

func TestKillDuringClean(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	old := finish(t, s, "old", domain.ValueAndCaptureProven)
	conflict := finish(t, s, "conflict", domain.Mismatch)
	finish(t, s, "newest", domain.ValueAndCaptureProven)
	s.Close()
	kill(t, "TestTransitionChild", "QUEUE_TRANSITION=clean/", "QUEUE_PATH="+path)
	s = openTest(t, path)
	sound(t, s)
	for _, id := range []int64{old, conflict} {
		if j, e := s.Job(id); e != nil || j.Update.Value != fixture(t, "").Value {
			t.Fatal("half a cleanup: ", id, e)
		}
	}
	if e := s.Clean(time.Now().Add(40 * 24 * time.Hour)); e != nil {
		t.Fatal(e)
	}
	sound(t, s)
	if j, e := s.Job(conflict); e != nil || j.Update.Value != fixture(t, "").Value {
		t.Fatal("removed an unresolved text: ", e)
	}
}

// Every released schema is upgraded, killed inside a step or between two steps.
func TestKillDuringMigration(t *testing.T) {
	for from := 1; from < len(migrations); from++ {
		for at := 2 * from; at < 2*len(migrations); at++ {
			step := at / 2
			t.Run(strconv.Itoa(from)+"/"+strconv.Itoa(at), func(t *testing.T) {
				t.Parallel()
				path := pathFor(t)
				if e := preparePath(path); e != nil {
					t.Fatal(e)
				}
				db, e := sql.Open("sqlite", fileURI(path))
				if e != nil {
					t.Fatal(e)
				}
				defer db.Close()
				if e = migrate(db, 0, migrations[:from]); e != nil {
					t.Fatal(e)
				}
				u := fixture(t, "old")
				r, i := u.Target.QueueKey(), u.Identity
				if _, e = db.Exec(`INSERT INTO jobs(client,operation,origin,table_name,sys_id,field,principal,domain,generation,scope,update_set,base,snapshot,state,version)
 VALUES('a',?,?,?,?,?,?,?,?,?,?,?,?,?,1)`, u.Operation, r.Origin, r.Table, r.SysID, u.Target.Field(), i.Principal, i.Domain, i.Generation, i.Scope, i.UpdateSet, u.Base, u.Value.Bytes(), domain.Staged); e != nil {
					t.Fatal(e)
				}
				if e = db.Close(); e != nil {
					t.Fatal(e)
				}
				kill(t, "TestTransitionChild", "QUEUE_TRANSITION=migrate/"+strconv.Itoa(at), "QUEUE_PATH="+path)

				if db, e = sql.Open("sqlite", fileURI(path)); e != nil {
					t.Fatal(e)
				}
				var version int
				if e = db.QueryRow("PRAGMA user_version").Scan(&version); e != nil || version != step {
					t.Fatal("stopped at ", version, " want ", step, e)
				}
				db.Close()
				s := openTest(t, path)
				sound(t, s)
				if j, e := s.Job(1); e != nil || j.Update != u || j.State != domain.Staged {
					t.Fatal("lost an acknowledged text: ", e)
				}
				if e = s.db.QueryRow("PRAGMA user_version").Scan(&version); e != nil || version != len(migrations) {
					t.Fatal("not upgraded: ", version, e)
				}
				entries, e := os.ReadDir(filepath.Dir(path))
				if e != nil {
					t.Fatal(e)
				}
				backups := 0
				for _, entry := range entries {
					if strings.Contains(entry.Name(), ".backup-") {
						backups++
					}
				}
				if backups != 2 {
					t.Fatal("each attempt starts with a backup, found ", backups)
				}
			})
		}
	}
}
