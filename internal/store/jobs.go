package store

import (
	"context"
	"database/sql"
	"errors"

	"github.com/sainishwanth/NowSync/internal/domain"
)

type Job struct {
	Status
	Client string
	Update domain.Update
}

const selectJob = `SELECT id,client,operation,origin,table_name,sys_id,field,principal,domain,generation,scope,update_set,base,snapshot,state,version FROM jobs `

func scanJob(row *sql.Row) (Job, error) {
	var j Job
	var r domain.Record
	var field string
	var blob []byte
	u := &j.Update
	i := &u.Identity
	err := row.Scan(&j.ID, &j.Client, &u.Operation, &r.Origin, &r.Table, &r.SysID, &field, &i.Principal, &i.Domain, &i.Generation, &i.Scope, &i.UpdateSet, &u.Base, &blob, &j.State, &j.Version)
	if err != nil {
		return Job{}, err
	}
	u.Target, err = domain.NewTarget(r.Origin, r.Table, r.SysID, field)
	u.Value = domain.Freeze(blob)
	return j, err
}

func (s *Store) Job(id int64) (Job, error) { return scanJob(s.db.QueryRow(selectJob+"WHERE id=?", id)) }

func (s *Store) Stage(client string, u domain.Update) (int64, error) {
	if client == "" || !u.Valid() {
		return 0, domain.InvalidUpdate
	}
	var id int64
	err := write(s.db, func(tx *sql.Tx) error {
		j, err := scanJob(tx.QueryRow(selectJob+"WHERE client=? AND operation=?", client, u.Operation))
		if err == nil {
			if j.Update != u {
				return errors.New("operation reused with different content")
			}
			id = j.ID
			return nil
		}
		if err != sql.ErrNoRows {
			return err
		}
		var pending int64
		err = tx.QueryRow("SELECT coalesce(sum(length(snapshot)),0) FROM jobs WHERE state NOT IN (?,?,?,?)", domain.Verified, domain.Rejected, domain.Conflict, domain.Discarded).Scan(&pending)
		if err != nil {
			return err
		}
		blob := u.Value.Bytes()
		if int64(len(blob)) > s.limit-pending {
			return &LimitError{Limit: s.limit, Pending: pending}
		}
		r, i := u.Target.QueueKey(), u.Identity
		err = tx.QueryRow(`INSERT INTO jobs VALUES(NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,unixepoch()) RETURNING id`,
			client, u.Operation, r.Origin, r.Table, r.SysID, u.Target.Field(), i.Principal, i.Domain, i.Generation, i.Scope, i.UpdateSet, u.Base, blob, domain.Staged).Scan(&id)
		if err == nil && s.stageBoundary != nil {
			s.stageBoundary(false)
		}
		return err
	})
	if err != nil {
		return 0, err
	}
	if s.stageBoundary != nil {
		s.stageBoundary(true)
	}
	return id, nil
}

var ErrStale = errors.New("job state or version changed")
var ErrBusy = errors.New("record has unresolved dispatch")

func (s *Store) Advance(id int64, state domain.State, version int64, event domain.Event) (Job, error) {
	if event == domain.Dispatch {
		return Job{}, errors.New("use Dispatch")
	}
	return s.advance(id, state, version, event)
}

// Dispatch invokes send once outside the transaction. On provider error the
// returned job remains dispatching until the owner records the outcome.
func (s *Store) Dispatch(id, version int64, send func(domain.Update) error) (Job, error) {
	if send == nil {
		return Job{}, domain.InvalidUpdate
	}
	j, err := s.advance(id, domain.Ready, version, domain.Dispatch)
	if err != nil {
		return Job{}, err
	}
	err = send(j.Update)
	if err == nil {
		return j, nil
	}
	var outcome domain.Outcome
	if errors.As(err, &outcome) {
		switch outcome {
		case domain.StaleBase, domain.WrongScope, domain.UnsupportedGuard, domain.IdentityChanged, domain.ApprovalExpired, domain.CaptureUnknown, domain.SetChanged, domain.FieldUnavailable, domain.InvalidUpdate, domain.NoChange:
			return j, outcome
		}
	}
	return j, domain.DeliveryUnknown
}

func (s *Store) advance(id int64, state domain.State, version int64, event domain.Event) (Job, error) {
	next, err := domain.Transition(state, event)
	if err != nil {
		return Job{}, err
	}
	var j Job
	err = write(s.db, func(tx *sql.Tx) error {
		var err error
		j, err = scanJob(tx.QueryRow(selectJob+"WHERE id=?", id))
		if err != nil {
			return err
		}
		if j.State != state || j.Version != version {
			return ErrStale
		}
		if next == domain.Dispatching {
			r := j.Update.Target.QueueKey()
			var busy bool
			err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM jobs WHERE origin=? AND table_name=? AND sys_id=? AND state IN (?,?,?))`, r.Origin, r.Table, r.SysID, domain.Dispatching, domain.Verifying, domain.Unknown).Scan(&busy)
			if err != nil {
				return err
			}
			if busy {
				return ErrBusy
			}
		}
		return change(tx, &j.Status, next)
	})
	if err != nil {
		return Job{}, err
	}
	return j, nil
}

func change(tx *sql.Tx, j *Status, next domain.State) error {
	err := tx.QueryRow("UPDATE jobs SET state=?,version=version+1,updated_at=unixepoch() WHERE id=? AND state=? AND version=? RETURNING version", next, j.ID, j.State, j.Version).Scan(&j.Version)
	if err == sql.ErrNoRows {
		return ErrStale
	}
	j.State = next
	return err
}

type Status struct {
	ID      int64
	State   domain.State
	Version int64
}

func (s *Store) Jobs() ([]Status, error) { return statuses(s.db) }

func statuses(q interface {
	Query(string, ...any) (*sql.Rows, error)
}) ([]Status, error) {
	rows, err := q.Query("SELECT id,state,version FROM jobs ORDER BY id")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []Status
	for rows.Next() {
		var j Status
		if err = rows.Scan(&j.ID, &j.State, &j.Version); err != nil {
			return nil, err
		}
		list = append(list, j)
	}
	return list, rows.Err()
}

// Recover is for the owner before it accepts work at startup.
func (s *Store) Recover() error {
	return write(s.db, func(tx *sql.Tx) error {
		jobs, err := statuses(tx)
		if err != nil {
			return err
		}
		for _, j := range jobs {
			if next := domain.Recover(j.State); next != j.State {
				if err = change(tx, &j, next); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

type LimitError struct{ Limit, Pending int64 }

func (*LimitError) Error() string { return "pending snapshot byte limit exceeded" }

// StatusContext avoids loading the snapshot for a metadata-only request.
func (s *Store) StatusContext(ctx context.Context, id int64) (Status, error) {
	var j Status
	err := s.db.QueryRowContext(ctx, "SELECT id,state,version FROM jobs WHERE id=?", id).Scan(&j.ID, &j.State, &j.Version)
	return j, err
}
