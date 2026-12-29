package store

import (
	"bufio"
	"bytes"
	"database/sql"
	"database/sql/driver"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
	"modernc.org/sqlite"
)

// stopHere announces the kill point and waits to be killed.
func stopHere() {
	fmt.Println("stop")
	for {
		time.Sleep(time.Hour)
	}
}

// kill runs a helper test in its own process and kills it where it stops.
func kill(t *testing.T, helper string, env ...string) {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^"+helper+"$")
	cmd.Env = append(os.Environ(), env...)
	pipe, e := cmd.StdoutPipe()
	if e != nil {
		t.Fatal(e)
	}
	if e = cmd.Start(); e != nil {
		t.Fatal(e)
	}
	timer := time.AfterFunc(30*time.Second, func() { cmd.Process.Kill() })
	line, readErr := bufio.NewReader(pipe).ReadString('\n')
	timer.Stop()
	killErr := cmd.Process.Kill()
	waitErr := cmd.Wait()
	if line != "stop\n" || readErr != nil || killErr != nil || waitErr == nil {
		t.Fatal("missed kill point ", line, readErr, killErr, waitErr)
	}
}

func TestKillHelper(t *testing.T) {
	point := os.Getenv("QUEUE_KILL")
	if point == "" {
		return
	}
	stop := stopHere
	if point == "migration" {
		sqlite.MustRegisterScalarFunction("interrupt_migration", 0, func(*sqlite.FunctionContext, []driver.Value) (driver.Value, error) { stop(); return nil, nil })
		migrations = append(migrations, "CREATE TABLE interrupted(x); SELECT interrupt_migration()")
	}
	if point == "backup" {
		writingBackup = func(partial string) {
			// SQLite has written a part of the copy only.
			if e := os.Truncate(partial, 6000); e != nil {
				t.Fatal(e)
			}
			stop()
		}
	}
	s := openTest(t, os.Getenv("QUEUE_PATH"))
	if step, ok := strings.CutPrefix(point, "erase-"); ok {
		erasing = func(at string) {
			if at == step {
				stop()
			}
		}
		t.Fatal("cleaned ", s.Clean(time.Now()))
	}
	if point == "future" {
		if _, e := s.db.Exec("pragma user_version=99"); e != nil {
			t.Fatal(e)
		}
		stop()
	}
	u := fixture(t, "child")
	if point == "dispatch" {
		j := ready(t, s, u)
		_, e := s.Dispatch(j.ID, j.Version, func(domain.Update) error { stop(); return nil })
		t.Fatal("dispatch returned", e)
	}
	s.stageBoundary = func(committed bool) {
		if committed == (point == "after") {
			stop()
		}
	}
	_, e := s.Stage("a", u)
	t.Fatal("stage returned", e)
}

func TestKillDuringBackup(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	u := fixture(t, "waiting")
	id, e := s.Stage("a", u)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.db.Exec("ALTER TABLE projections DROP COLUMN delivery; ALTER TABLE projections DROP COLUMN writing; ALTER TABLE projections DROP COLUMN guard; DROP TABLE history; DROP TABLE edits; PRAGMA user_version=3"); e != nil {
		t.Fatal(e)
	}
	s.Close()
	kill(t, "TestKillHelper", "QUEUE_KILL=backup", "QUEUE_PATH="+path)
	if list, e := Backups(path); e != nil || len(list) != 0 {
		t.Fatal("an incomplete copy looks like a backup: ", list, e)
	}

	s = openTest(t, path)
	if j, e := s.Job(id); e != nil || j.Update != u {
		t.Fatal("lost work: ", e)
	}
	list, e := Backups(path)
	if e != nil || len(list) != 1 {
		t.Fatal(list, e)
	}
	if info, e := os.Stat(list[0]); e != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
		t.Fatal("readable by others: ", e)
	}
	copied := &Store{}
	if copied.db, e = sql.Open("sqlite", fileURI(list[0])); e != nil {
		t.Fatal(e)
	}
	defer copied.Close()
	sound(t, copied)
	var text []byte
	if e = copied.db.QueryRow("SELECT snapshot FROM jobs").Scan(&text); e != nil || !bytes.Equal(text, u.Value.Bytes()) {
		t.Fatal("the backup lacks the text: ", e)
	}
	// The incomplete copy holds script text too.
	left, e := filepath.Glob(filepath.Join(filepath.Dir(path), "*.partial-*"))
	if e != nil || len(left) != 0 {
		t.Fatal("left behind: ", left, e)
	}
}

func TestKillWhileErasing(t *testing.T) {
	for _, step := range []string{"rebuilt", "emptied"} {
		t.Run(step, func(t *testing.T) {
			path := pathFor(t)
			part, live, text := remains(t, path)
			kill(t, "TestKillHelper", "QUEUE_KILL=erase-"+step, "QUEUE_PATH="+path)
			s := openTest(t, path)
			sound(t, s)
			if e := s.Clean(time.Now()); e != nil {
				t.Fatal(e)
			}
			if onDisk(t, path, part) {
				t.Fatal("the next start did not finish")
			}
			if got, e := s.Export(live); e != nil || got != domain.Freeze([]byte(text)) {
				t.Fatal("lost a text: ", e)
			}
		})
	}
}

func TestKill(t *testing.T) {
	for _, point := range []string{"before", "after", "dispatch", "future", "migration"} {
		t.Run(point, func(t *testing.T) {
			path := pathFor(t)
			s := openTest(t, path)
			first := fixture(t, "first")
			id, e := s.Stage("a", first)
			if e != nil {
				t.Fatal(e)
			}
			if e = s.Close(); e != nil {
				t.Fatal(e)
			}
			kill(t, "TestKillHelper", "QUEUE_KILL="+point, "QUEUE_PATH="+path)
			if point == "future" {
				before, _ := os.ReadFile(path)
				if x, e := Open(path); e == nil {
					x.Close()
					t.Fatal("opened future WAL")
				}
				after, _ := os.ReadFile(path)
				if string(before) != string(after) {
					t.Fatal("checkpointed future WAL")
				}
				return
			}
			s = openTest(t, path)
			var check string
			if e = s.db.QueryRow("PRAGMA integrity_check").Scan(&check); e != nil || check != "ok" {
				t.Fatal("integrity", e)
			}
			if e = s.Recover(); e != nil {
				t.Fatal(e)
			}
			j, e := s.Job(id)
			if e != nil || j.Update != first || j.State != domain.Staged {
				t.Fatal("lost acknowledged bytes", e)
			}
			jobs, e := s.Jobs()
			if e != nil {
				t.Fatal(e)
			}
			page, e := s.Resume(0)
			if e != nil {
				t.Fatal(e)
			}
			if point == "migration" {
				if _, e = s.db.Exec("SELECT * FROM interrupted"); e == nil {
					t.Fatal("partial migration")
				}
			}
			if point == "before" || point == "migration" {
				if len(jobs) != 1 || page.Cursor != 1 {
					t.Fatal("partial commit")
				}
				return
			}
			if len(jobs) != 2 {
				t.Fatal("lost child")
			}
			u := fixture(t, "child")
			j, e = s.Job(jobs[1].ID)
			if e != nil || j.Update != u {
				t.Fatal("lost child bytes", e)
			}
			want, seq := domain.Staged, int64(2)
			if point == "dispatch" {
				want, seq = domain.Unknown, 7
			}
			if j.State != want || page.Cursor != seq {
				t.Fatal("wrong recovery", j.State, page.Cursor)
			}
			if retry, e := s.Stage("a", u); e != nil || retry != j.ID {
				t.Fatal("duplicate after restart", e)
			}
			if _, e = s.Dispatch(j.ID, j.Version, func(domain.Update) error { t.Fatal("replayed"); return nil }); e == nil {
				t.Fatal("accepted replay")
			}
		})
	}
}
