package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
)

// ErrActive protects jobs that still have a way forward or an unknown result.
var ErrActive = errors.New("only held, conflict, rejected and abandoned jobs can be discarded")

// ErrNoText says that a job no longer holds the text that it had.
var ErrNoText = errors.New("the text of this job was removed")

func discardable(s domain.State) bool {
	_, err := domain.Transition(s, domain.Discard)
	return err == nil
}

// Export returns the text of a job in any state that still holds it.
func (s *Store) Export(id int64) (domain.Snapshot, error) {
	j, err := s.Job(id)
	if err != nil {
		return domain.Snapshot{}, err
	}
	gone := j.State == domain.Discarded
	if j.State == domain.Verified || j.State == domain.Saved {
		// Clean empties both texts of an old job. A sent update never had two empty ones.
		gone = j.Update.Value == domain.Freeze(nil) && j.Update.Before == domain.Freeze(nil)
	}
	if gone {
		return domain.Snapshot{}, ErrNoText
	}
	return j.Update.Value, nil
}

func (s *Store) Discard(id int64) error {
	return s.write(func(tx *sql.Tx) error {
		j, err := scanJob(tx.QueryRow(selectJob+"WHERE id=?", id))
		if err != nil {
			return err
		}
		if !discardable(j.State) {
			return ErrActive
		}
		return s.discard(tx, &j.Status)
	})
}

func (s *Store) discard(tx *sql.Tx, j *Status) error {
	s.removed.Store(true)
	if err := change(tx, j, domain.Discarded); err != nil {
		return err
	}
	_, err := tx.Exec("UPDATE jobs SET snapshot=x'' WHERE id=?", j.ID)
	return err
}

// write runs a transaction. If it removed text, or an earlier one did and a
// reader was in the way, it empties the log. A failure of that is not a failure
// of the transaction, which is committed.
func (s *Store) write(fn func(*sql.Tx) error) error {
	err := write(s.db, fn)
	if err == nil && s.removed.Load() {
		s.emptyLog()
	}
	return err
}

// emptyLog moves the log into the database, where secure_delete has overwritten
// what was removed, and cuts the log to nothing. It reports false when another
// program that reads the queue prevents it; the next write tries again.
func (s *Store) emptyLog() (bool, error) {
	// Only a transaction sets this, and it has the one connection until it ends.
	// So whatever is set from here on is seen by its own call.
	s.removed.Store(false)
	busy, err := checkpoint(s.db)
	if err != nil || busy {
		s.removed.Store(true)
	}
	return err == nil && !busy, err
}

func checkpoint(db *sql.DB) (busy bool, err error) {
	ctx := context.Background()
	conn, err := db.Conn(ctx)
	if err != nil {
		return false, err
	}
	defer conn.Close()
	// Everything else waits for this connection, so do not wait for a reader.
	if _, err = conn.ExecContext(ctx, "PRAGMA busy_timeout=50"); err != nil {
		return false, err
	}
	var logged, moved int
	err = conn.QueryRowContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &logged, &moved)
	_, restored := conn.ExecContext(ctx, fmt.Sprintf("PRAGMA busy_timeout=%d", busyTimeout))
	return busy, errors.Join(err, restored)
}

// erased marks a queue without remains of removed texts. It is no schema
// version, so an earlier nowsync can still open the queue.
const erased = 0x4e6f7753

// eraseRemains rebuilds a queue of an earlier version once, because that one left
// removed texts in unused space. The mark comes last: until the old pages and the
// log are gone, every start does it again. Backups are not touched.
func (s *Store) eraseRemains() error {
	var mark int
	if err := s.db.QueryRow("PRAGMA application_id").Scan(&mark); err != nil || mark == erased {
		return err
	}
	// Rebuilding a damaged queue could lose what is still readable.
	if err := intact(s.db); err != nil {
		return err
	}
	// The rebuilt copy has script text, which must not go to a shared folder.
	if _, err := s.db.Exec("PRAGMA temp_store=MEMORY"); err != nil {
		return err
	}
	_, err := s.db.Exec("VACUUM")
	if _, e := s.db.Exec("PRAGMA temp_store=DEFAULT"); err != nil || e != nil {
		return errors.Join(err, e)
	}
	erasing("rebuilt")
	if done, err := s.emptyLog(); err != nil || !done {
		return err
	}
	erasing("emptied")
	_, err = s.db.Exec(fmt.Sprintf("PRAGMA application_id=%d", erased))
	return err
}

// ErrOnlyCopy protects a text that would be lost with its job.
var ErrOnlyCopy = errors.New("the job holds the only copy of its text")

// Withdraw ends a job that was never sent. inFile tells that the workspace file
// holds its exact text. A version in the history does not count, because it expires.
func (s *Store) Withdraw(j Job, inFile bool) (Job, error) {
	if _, err := domain.Transition(j.State, domain.Withdraw); err != nil {
		return Job{}, err
	}
	if !inFile {
		return Job{}, ErrOnlyCopy
	}
	if err := s.write(func(tx *sql.Tx) error { return s.discard(tx, &j.Status) }); err != nil {
		return Job{}, err
	}
	return s.Job(j.ID)
}

const (
	keepFinished = 30 * 24 * time.Hour
	keepBackups  = 2
)

var erasing = func(step string) {} // crash injection in tests

// Clean removes ordinary leftovers. Unfinished jobs are never touched.
func (s *Store) Clean(now time.Time) error {
	err := s.write(func(tx *sql.Tx) error {
		// Always, because the process may have ended before it emptied the log.
		s.removed.Store(true)
		if _, err := tx.Exec("DELETE FROM history WHERE saved<?", now.Add(-90*24*time.Hour).Unix()); err != nil {
			return err
		}
		// A rejected job can hold the only copy of its text, so only the user removes it.
		finished := []any{domain.Verified, domain.Discarded, domain.Saved, now.Add(-keepFinished).Unix()}
		const old = `state IN (?,?,?) AND updated_at<?`
		// The newest job stays without its text: SQLite would give its ID to the next one.
		const removable = old + ` AND id<(SELECT max(id) FROM jobs)`
		for _, query := range []string{
			"DELETE FROM outbox WHERE job_id IN (SELECT id FROM jobs WHERE " + removable + ")",
			"DELETE FROM jobs WHERE " + removable,
			"UPDATE edits SET previous=x'' WHERE job IN (SELECT id FROM jobs WHERE " + old + ")",
			"UPDATE jobs SET snapshot=x'' WHERE " + old,
		} {
			if _, err := tx.Exec(query, finished...); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	return errors.Join(pruneBackups(s.db, s.path), removeInspections(s.path), s.eraseRemains())
}

// removeInspections deletes the copies that checkVersion left behind when it was
// killed. Only the owner of the queue opens it, so none can be in use.
func removeInspections(path string) error {
	entries, err := os.ReadDir(filepath.Dir(path))
	for _, entry := range entries {
		if entry.IsDir() && strings.HasPrefix(entry.Name(), inspection) {
			err = errors.Join(err, os.RemoveAll(filepath.Join(filepath.Dir(path), entry.Name())))
		}
	}
	return err
}

// CreateTemp appends decimal digits. Leave similarly named user files alone.
func queueCopy(name, prefix string) bool {
	suffix, ok := strings.CutPrefix(name, prefix)
	return ok && suffix != "" && strings.Trim(suffix, "0123456789") == ""
}

// Backups lists the copies of the queue that were made before an upgrade, newest first.
// They hold script text.
func Backups(path string) ([]string, error) {
	// Glob would interpret special characters in the user's path.
	entries, err := os.ReadDir(filepath.Dir(path))
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var found []os.FileInfo
	for _, entry := range entries {
		if queueCopy(entry.Name(), filepath.Base(path)+".backup-") && entry.Type().IsRegular() {
			if info, e := entry.Info(); e == nil {
				found = append(found, info)
			}
		}
	}
	slices.SortFunc(found, func(a, b os.FileInfo) int { return b.ModTime().Compare(a.ModTime()) })
	var list []string
	for _, info := range found {
		list = append(list, filepath.Join(filepath.Dir(path), info.Name()))
	}
	return list, nil
}

func pruneBackups(db *sql.DB, path string) error {
	backups, err := Backups(path)
	if err != nil {
		return err
	}
	for _, path := range backups {
		if err = protectBackup(path); err != nil {
			return err
		}
	}
	if len(backups) <= keepBackups {
		return nil
	}
	if err = intact(db); err != nil {
		return err
	}
	for _, name := range backups[keepBackups:] {
		err = errors.Join(err, os.Remove(name))
	}
	return err
}

func intact(db *sql.DB) error {
	if _, err := db.Exec("PRAGMA ignore_check_constraints=OFF"); err != nil {
		return err
	}
	var check string
	if err := db.QueryRow("PRAGMA integrity_check").Scan(&check); err != nil || check != "ok" {
		return errors.New("queue integrity check failed")
	}
	var broken bool
	if err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)").Scan(&broken); err != nil || broken {
		return errors.New("queue reference check failed")
	}
	return nil
}
