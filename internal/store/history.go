package store

import (
	"database/sql"
	"github.com/sainishwanth/NowSync/internal/domain"
)

type History struct {
	ID, Job, Saved   int64
	Source, Revision string
}

func (s *Store) remember(tx *sql.Tx, projection, job int64, source, revision string, value domain.Snapshot) error {
	// A job that stays unknown can be read back many times. Its copies must not
	// push older texts out.
	_, err := tx.Exec(`INSERT INTO history SELECT NULL,?1,?2,?3,?4,unixepoch(),?5 WHERE ?5=0 OR NOT EXISTS
 (SELECT 1 FROM history WHERE projection=?1 AND source=?2 AND revision=?3 AND body=?4 AND job=?5)`, projection, source, revision, value.Bytes(), job)
	if err != nil {
		return err
	}
	result, err := tx.Exec(`DELETE FROM history WHERE saved<unixepoch('now','-90 days') OR id IN
 (SELECT id FROM history WHERE projection=? ORDER BY id DESC LIMIT -1 OFFSET 50)`, projection)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n > 0 {
		s.removed.Store(true)
	}
	return nil
}
func (s *Store) Remember(projection, job int64, source, revision string, value domain.Snapshot) error {
	return s.write(func(tx *sql.Tx) error { return s.remember(tx, projection, job, source, revision, value) })
}
func (s *Store) History(projection int64) ([]History, error) {
	rows, e := s.db.Query("SELECT id,job,saved,source,revision FROM history WHERE projection=? AND saved>=unixepoch('now','-90 days') ORDER BY id DESC", projection)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	var list []History
	for rows.Next() {
		var entry History
		if e = rows.Scan(&entry.ID, &entry.Job, &entry.Saved, &entry.Source, &entry.Revision); e != nil {
			return nil, e
		}
		list = append(list, entry)
	}
	return list, rows.Err()
}
func (s *Store) HistoryText(projection, id int64) (string, error) {
	var text string
	e := s.db.QueryRow("SELECT body FROM history WHERE projection=? AND id=? AND saved>=unixepoch('now','-90 days')", projection, id).Scan(&text)
	if e == sql.ErrNoRows {
		return "", domain.Outcome("history_not_found")
	}
	return text, e
}
