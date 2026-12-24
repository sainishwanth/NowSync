package store

import (
	"context"

	"github.com/sainishwanth/NowSync/internal/domain"
)

type Event struct {
	Sequence, JobID int64
	State           domain.State
	Version         int64
}
type Page struct {
	Events      []Event
	Cursor      int64
	FullRefresh bool
}

// Resume returns all retained changes after cursor in one consistent read.
func (s *Store) Resume(cursor int64) (Page, error) {
	return s.ResumeContext(context.Background(), cursor)
}

func (s *Store) ResumeContext(ctx context.Context, cursor int64) (Page, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT sequence,job_id,state,version FROM outbox ORDER BY sequence")
	if err != nil {
		return Page{}, err
	}
	defer rows.Close()
	var p Page
	for rows.Next() {
		var e Event
		if err = rows.Scan(&e.Sequence, &e.JobID, &e.State, &e.Version); err != nil {
			return Page{}, err
		}
		if p.Cursor == 0 && cursor < e.Sequence-1 {
			p.FullRefresh = true
		}
		p.Cursor = e.Sequence
		if !p.FullRefresh && e.Sequence > cursor {
			p.Events = append(p.Events, e)
		}
	}
	if cursor > p.Cursor {
		p.FullRefresh = true
	}
	return p, rows.Err()
}

func (s *Store) Cursor(id, version int64) (uint32, error) {
	var n uint32
	e := s.db.QueryRow("SELECT sequence FROM outbox WHERE job_id=? AND version=?", id, version).Scan(&n)
	return n, e
}
