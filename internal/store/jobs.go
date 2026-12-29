package store

import (
	"context"
	"database/sql"
	"errors"

	"github.com/sainishwanth/NowSync/internal/domain"
)

type Job struct {
	Status
	Projection, Created, Updated int64
	Metadata                     string
	Client                       string
	Update                       domain.Update
}

const selectJob = `SELECT id,client,operation,origin,table_name,sys_id,field,principal,domain,generation,scope,update_set,base,snapshot,state,version,updated_at,
 coalesce((SELECT projection FROM edits WHERE job=jobs.id),0),
 coalesce((SELECT created FROM edits WHERE job=jobs.id),updated_at),
 coalesce((SELECT previous FROM edits WHERE job=jobs.id),x''),
 coalesce((SELECT metadata FROM edits WHERE job=jobs.id),x''),
 coalesce((SELECT entries FROM edits WHERE job=jobs.id),'') FROM jobs `

func scanJob(row *sql.Row) (Job, error) {
	var j Job
	var r domain.Record
	var field string
	var blob, before []byte
	u := &j.Update
	i := &u.Identity
	err := row.Scan(&j.ID, &j.Client, &u.Operation, &r.Origin, &r.Table, &r.SysID, &field, &i.Principal, &i.Domain, &i.Generation, &i.Scope, &i.UpdateSet, &u.Base, &blob, &j.State, &j.Version, &j.Updated, &j.Projection, &j.Created, &before, &j.Metadata, &u.Entries)
	if err != nil {
		return Job{}, err
	}
	u.Target, err = domain.NewTarget(r.Origin, r.Table, r.SysID, field)
	u.Before = domain.Freeze(before)
	u.Value = domain.Freeze(blob)
	return j, err
}

func (s *Store) Job(id int64) (Job, error) { return scanJob(s.db.QueryRow(selectJob+"WHERE id=?", id)) }

func (s *Store) Stage(client string, u domain.Update) (int64, error) {
	id, _, err := s.StageEdit(client, u, 0, nil)
	return id, err
}
func (s *Store) StageEdit(client string, u domain.Update, projection int64, metadata []byte) (int64, bool, error) {
	if client == "" || (!u.Valid() && (projection == 0 || u.Base == "" || u.Operation == "" || u.Identity.Principal == "")) {
		return 0, false, domain.InvalidUpdate
	}
	var id int64
	created := false
	err := s.write(func(tx *sql.Tx) error {
		j, err := scanJob(tx.QueryRow(selectJob+"WHERE client=? AND operation=?", client, u.Operation))
		if err == nil {
			if projection != 0 {
				if j.Projection != projection || j.Update.Value != u.Value {
					return domain.Outcome("operation_reused")
				}
			} else if j.Update != u {
				return errors.New("operation reused with different content")
			}
			id = j.ID
			return nil
		}
		if err != sql.ErrNoRows {
			return err
		}
		created = true
		var pending int64
		// Everything counts that Clean will never remove by itself.
		err = tx.QueryRow(`SELECT coalesce(sum(length(snapshot)+coalesce(length(previous),0)),0) FROM jobs LEFT JOIN edits ON job=id
 WHERE state NOT IN (?,?,?)`, domain.Verified, domain.Saved, domain.Discarded).Scan(&pending)
		if err != nil {
			return err
		}
		blob := u.Value.Bytes()
		size := int64(len(blob))
		if projection != 0 {
			size += int64(len(u.Before.Bytes()))
		}
		if size > s.limit-pending {
			return &LimitError{Limit: s.limit, Pending: pending}
		}
		r, i := u.Target.QueueKey(), u.Identity
		err = tx.QueryRow(`INSERT INTO jobs VALUES(NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,unixepoch()) RETURNING id`,
			client, u.Operation, r.Origin, r.Table, r.SysID, u.Target.Field(), i.Principal, i.Domain, i.Generation, i.Scope, i.UpdateSet, u.Base, blob, domain.Staged).Scan(&id)
		if err == nil && projection != 0 {
			_, err = tx.Exec("INSERT INTO edits(job,projection,previous,metadata) VALUES(?,?,?,?)", id, projection, u.Before.Bytes(), metadata)
		}
		if err == nil && s.stageBoundary != nil {
			s.stageBoundary(false)
		}
		return err
	})
	if err != nil {
		return 0, false, err
	}
	if s.stageBoundary != nil {
		s.stageBoundary(true)
	}
	return id, created, nil
}

var ErrStale = errors.New("job state or version changed")
var ErrBusy = errors.New("record has unresolved dispatch")

// Unresolved tells whether a push of the record still has no known result.
func (s *Store) Unresolved(t domain.Target) (bool, error) { return unresolved(s.db, t) }

func unresolved(q interface {
	QueryRow(string, ...any) *sql.Row
}, t domain.Target) (busy bool, err error) {
	r := t.QueueKey()
	err = q.QueryRow(`SELECT EXISTS(SELECT 1 FROM jobs WHERE origin=? AND table_name=? AND sys_id=? AND state IN (?,?,?))`, r.Origin, r.Table, r.SysID, domain.Dispatching, domain.Verifying, domain.Unknown).Scan(&busy)
	return busy, err
}

func (s *Store) Advance(id int64, state domain.State, version int64, event domain.Event) (Job, error) {
	if event == domain.Dispatch {
		return Job{}, errors.New("use Dispatch")
	}
	return s.advance(id, state, version, event, nil, nil)
}

// Dispatch invokes send once outside the transaction. On provider error the
// returned job remains dispatching until the owner records the outcome.
func (s *Store) Dispatch(id, version int64, send func(domain.Update) error) (Job, error) {
	return s.dispatch(id, version, nil, nil, send)
}

// DispatchEdit stores data and the entries of the update in the step that makes
// the job dispatching, so that they are known however it ends.
func (s *Store) DispatchEdit(j Job, data []byte, send func(domain.Update) error) (Job, error) {
	return s.dispatch(j.ID, j.Version, data, &j.Update, send)
}

func (s *Store) dispatch(id, version int64, data []byte, u *domain.Update, send func(domain.Update) error) (Job, error) {
	if send == nil {
		return Job{}, domain.InvalidUpdate
	}
	j, err := s.advance(id, domain.Ready, version, domain.Dispatch, data, u)
	if err != nil {
		return Job{}, err
	}
	err = send(j.Update)
	if err == nil {
		return j, nil
	}
	var never domain.NotSent
	if errors.As(err, &never) {
		return j, never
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

func (s *Store) AdvanceEdit(j Job, event domain.Event, data []byte) (Job, error) {
	if event == domain.Dispatch {
		return Job{}, domain.InvalidUpdate
	}
	return s.advance(j.ID, j.State, j.Version, event, data, &j.Update)
}
func (s *Store) advance(id int64, state domain.State, version int64, event domain.Event, data []byte, u *domain.Update) (Job, error) {
	next, err := domain.Transition(state, event)
	if next == domain.Discarded {
		return Job{}, errors.New("use Discard or Withdraw")
	}
	if err != nil {
		return Job{}, err
	}
	var j Job
	err = s.write(func(tx *sql.Tx) error {
		var err error
		j, err = scanJob(tx.QueryRow(selectJob+"WHERE id=?", id))
		if err != nil {
			return err
		}
		if j.State != state || j.Version != version {
			return ErrStale
		}
		if next == domain.Dispatching {
			busy, err := unresolved(tx, j.Update.Target)
			if err != nil {
				return err
			}
			if !busy && j.Projection != 0 {
				if err = s.remember(tx, j.Projection, j.ID, "replaced", j.Update.Base, j.Update.Before); err != nil {
					return err
				}
			}
			if busy {
				return ErrBusy
			}
		}
		// From here on the instance may have the new text, and not the base of the file.
		// Rejected is the only result that proves the opposite. Giving up proves nothing,
		// also when the user has decided about the text of the file since the push. But a
		// text that was seen to arrive stays seen. The file remembers which job this is about,
		// because the numbers of the jobs are not the order in which they were sent.
		if next == domain.Dispatching || next == domain.Rejected || next == domain.Abandoned {
			delivery := Doubtful
			if next == domain.Rejected {
				delivery = Idle
			}
			if _, err = tx.Exec(`UPDATE projections SET guard=?7,delivery=CASE WHEN base IS NULL OR base=?2 THEN ?3
 WHEN delivery=?4 AND ?5 THEN ?4 ELSE ?6 END WHERE id=?1`,
				j.Projection, j.Update.Value.Bytes(), Idle, Arrived, next == domain.Abandoned, delivery, j.ID); err != nil {
				return err
			}
		}
		if u != nil {
			// Only a passed review can put an edit on a newer revision with the same text.
			if u.Base != j.Update.Base && event != domain.ChecksPassed {
				return domain.InvalidUpdate
			}
			i := u.Identity
			if _, err = tx.Exec("UPDATE jobs SET generation=?,scope=?,update_set=?,base=? WHERE id=?", i.Generation, i.Scope, i.UpdateSet, u.Base, id); err != nil {
				return err
			}
			if _, err = tx.Exec("UPDATE edits SET metadata=?,entries=? WHERE job=?", data, u.Entries, id); err != nil {
				return err
			}
			j.Update.Identity = i
			j.Update.Base = u.Base
			j.Update.Entries = u.Entries
			j.Metadata = string(data)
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
	return s.write(func(tx *sql.Tx) error {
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
