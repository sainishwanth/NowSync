package store

import (
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
)

// ErrActive protects jobs that still have a way forward or an unknown result.
var ErrActive = errors.New("only held and conflict jobs can be exported or discarded")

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
		if err = change(tx, &j.Status, domain.Discarded); err != nil {
			return err
		}
		_, err = tx.Exec(
			"UPDATE jobs SET snapshot=x'' WHERE id=?", id)
		return err
	})
}

const (
	keepFinished = 30 * 24 * time.Hour
	keepBackups  = 3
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
			"UPDATE edits SET previous=x'' WHERE job IN (SELECT id FROM jobs WHERE " + old + ")",
			"UPDATE jobs SET snapshot=x'' WHERE " + old,
			"DELETE FROM outbox WHERE job_id IN (SELECT id FROM jobs WHERE " + removable + ")",
			"DELETE FROM jobs WHERE " + removable,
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
	return errors.Join(pruneBackups(s.path), removeInspections(s.path))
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

func pruneBackups(path string) error {
	// Glob would interpret special characters in the user's path.
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil {
		return err
	}
	var backups []os.FileInfo
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), filepath.Base(path)+".backup-") && entry.Type().IsRegular() {
			if info, e := entry.Info(); e == nil {
				backups = append(backups, info)
			}
		}
	}
	slices.SortFunc(backups, func(a, b os.FileInfo) int { return b.ModTime().Compare(a.ModTime()) })
	for _, info := range backups[min(keepBackups, len(backups)):] {
		err = errors.Join(err, os.Remove(filepath.Join(filepath.Dir(path), info.Name())))
	}
	return err
}
