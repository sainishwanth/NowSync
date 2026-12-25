package store

import (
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
var ErrActive = errors.New("only held, conflict and rejected jobs can be exported or discarded")

func discardable(s domain.State) bool {
	_, err := domain.Transition(s, domain.Discard)
	return err == nil
}

func (s *Store) Export(id int64) (domain.Snapshot, error) {
	j, err := s.Job(id)
	if err == nil && !discardable(j.State) {
		err = ErrActive
	}
	if err != nil {
		return domain.Snapshot{}, err
	}
	return j.Update.Value, nil
}

func (s *Store) Discard(id int64) error {
	return write(s.db, func(tx *sql.Tx) error {
		j, err := scanJob(tx.QueryRow(selectJob+"WHERE id=?", id))
		if err != nil {
			return err
		}
		if !discardable(j.State) {
			return ErrActive
		}
		return discard(tx, &j.Status)
	})
}

func discard(tx *sql.Tx, j *Status) error {
	if err := change(tx, j, domain.Discarded); err != nil {
		return err
	}
	_, err := tx.Exec("UPDATE jobs SET snapshot=x'' WHERE id=?", j.ID)
	return err
}

// ErrOnlyCopy protects a text that would be lost with its job.
var ErrOnlyCopy = errors.New("the job holds the only copy of its text")

// Withdraw ends a job that was never sent. inFile tells that the workspace file
// holds its exact text; otherwise the history of the field has to.
func (s *Store) Withdraw(j Job, inFile bool) (Job, error) {
	if _, err := domain.Transition(j.State, domain.Withdraw); err != nil {
		return Job{}, err
	}
	err := write(s.db, func(tx *sql.Tx) error {
		kept := inFile
		if !kept {
			err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM history WHERE projection=? AND body=? AND saved>=unixepoch('now','-90 days'))", j.Projection, j.Update.Value.Bytes()).Scan(&kept)
			if err != nil {
				return err
			}
		}
		if !kept {
			return ErrOnlyCopy
		}
		return discard(tx, &j.Status)
	})
	if err != nil {
		return Job{}, err
	}
	return s.Job(j.ID)
}

const (
	keepFinished = 30 * 24 * time.Hour
	keepBackups  = 2
)

// Clean removes ordinary leftovers. Unfinished jobs are never touched.
func (s *Store) Clean(now time.Time) error {
	err := write(s.db, func(tx *sql.Tx) error {
		if _, err := tx.Exec("DELETE FROM history WHERE saved<?", now.Add(-90*24*time.Hour).Unix()); err != nil {
			return err
		}
		finished := []any{domain.Verified, domain.Rejected, domain.Discarded, domain.Saved, now.Add(-keepFinished).Unix()}
		const old = `state IN (?,?,?,?) AND updated_at<?`
		// The newest job stays without its text: SQLite would give its ID to the next one.
		const removable = old + ` AND id<(SELECT max(id) FROM jobs)`
		for _, query := range []string{
			"DELETE FROM outbox WHERE job_id IN (SELECT id FROM jobs WHERE " + removable + ")",
			"DELETE FROM jobs WHERE " + removable,
			"UPDATE edits SET previous=x'' WHERE job IN (SELECT id FROM jobs WHERE " + old + ")",
			"UPDATE jobs SET snapshot=x'' WHERE " + old,
			// A rejected job can be exported, which must not produce an empty text.
			fmt.Sprintf("UPDATE jobs SET state=%d,version=version+1 WHERE state=%d AND ", domain.Discarded, domain.Rejected) + old,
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
	return errors.Join(pruneBackups(s.db, s.path), removeInspections(s.path))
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
	if _, err = db.Exec("PRAGMA ignore_check_constraints=OFF"); err != nil {
		return err
	}
	var check string
	if err = db.QueryRow("PRAGMA integrity_check").Scan(&check); err != nil || check != "ok" {
		return errors.New("queue integrity check failed")
	}
	var broken bool
	if err = db.QueryRow("SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check)").Scan(&broken); err != nil || broken {
		return errors.New("queue reference check failed")
	}
	for _, name := range backups[keepBackups:] {
		err = errors.Join(err, os.Remove(name))
	}
	return err
}
