package store

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/sainishwanth/NowSync/internal/domain"
)

// Delivery is what is known about the last push of a file since its base. The queue
// stores these numbers.
type Delivery uint8

const (
	// Idle: a file that equals its base has no edit.
	Idle Delivery = iota
	// Arrived: the instance got the text of the push. A file that equals its base is then
	// an edit that goes back to the old text.
	Arrived
	// Doubtful: as Arrived, but the text of the push may also still be on its way. Only
	// reading that text or a decision of the user ends this, no other text and no revision.
	Doubtful
)

// Projection maps one field to one workspace file. Next is the last text that the
// instance was seen to have. If it is not Base, it waits for its way into the file or for
// a decision of the user. A disk rename and a commit cannot be one step, so Writing is
// recorded before the file gets Next, and Next becomes the Base afterwards.
type Projection struct {
	ID              int64
	Target          domain.Target
	Root, Path      string // Path is relative to Root, with forward slashes.
	Name, Principal string
	Settled         bool // false until the file has been written once
	Base, Next      domain.Snapshot
	Revision        string
	NextRevision    string
	Delivery        Delivery
	Writing         bool
}

// Moved tells whether text and revision, just read from the instance, are the text of the
// base at a newer revision. While the text of a push can still arrive it says no.
func (p Projection) Moved(text domain.Snapshot, revision string) bool {
	return p.Settled && p.Delivery != Doubtful && text == p.Base && domain.Older(p.Revision, revision) && p.Consistent(text, revision)
}

// Consistent tells whether a read can follow the last recorded one: it is newer, or the
// same. Anything else is from a cache, or the text was changed without a new revision.
func (p Projection) Consistent(text domain.Snapshot, revision string) bool {
	return domain.Older(p.NextRevision, revision) || p.NextRevision == revision && p.Next == text
}

// Discards tells whether recording this read would forget another text that the instance
// was seen to have and that nobody has decided about yet. A third text at the same
// revision does not: the conflict stays, with the text that is there now.
func (p Projection) Discards(text domain.Snapshot, revision string) bool {
	return p.Settled && p.Next != p.Base && !p.Consistent(text, revision) && (text == p.Base || revision != p.NextRevision)
}

// Late tells whether the file stays an edit although it equals Next: the text of a push
// can still arrive, or it has arrived and Next is only the old text from before it.
func (p Projection) Late() bool {
	return p.Delivery == Doubtful || p.Delivery == Arrived && p.Next == p.Base && !domain.Older(p.Revision, p.NextRevision)
}

var ErrTaken = errors.New("workspace path belongs to another field")

// ErrMoved says that a newer server text was recorded in the meantime.
var ErrMoved = errors.New("the expected text of the file has changed")

const selectProjection = `SELECT id,origin,table_name,sys_id,field,root,path,name,principal,base IS NOT NULL,coalesce(base,x''),revision,next,next_revision,
 delivery,writing FROM projections `

func scanProjection(row *sql.Row) (Projection, error) {
	var p Projection
	var r domain.Record
	var field string
	var base, next []byte
	err := row.Scan(&p.ID, &r.Origin, &r.Table, &r.SysID, &field, &p.Root, &p.Path, &p.Name, &p.Principal, &p.Settled, &base, &p.Revision, &next, &p.NextRevision, &p.Delivery, &p.Writing)
	if err != nil {
		return Projection{}, err
	}
	p.Base, p.Next = domain.Freeze(base), domain.Freeze(next)
	p.Target, err = domain.NewTarget(r.Origin, r.Table, r.SysID, field)
	return p, err
}

func (s *Store) Projection(root string, t domain.Target) (Projection, error) {
	r := t.QueueKey()
	return scanProjection(s.db.QueryRow(selectProjection+"WHERE root=? AND origin=? AND table_name=? AND sys_id=? AND field=?", root, r.Origin, r.Table, r.SysID, t.Field()))
}

func (s *Store) ProjectionByID(id int64) (Projection, error) { return projectionByID(s.db, id) }

func projectionByID(q interface {
	QueryRow(string, ...any) *sql.Row
}, id int64) (Projection, error) {
	return scanProjection(q.QueryRow(selectProjection+"WHERE id=?", id))
}

// ProjectionAt ignores case: two files that differ only in case cannot coexist everywhere.
func (s *Store) ProjectionAt(root, path string) (Projection, error) {
	return scanProjection(s.db.QueryRow(selectProjection+"WHERE root=? AND folded=?", root, strings.ToLower(path)))
}

func (s *Store) Roots() ([]string, error) {
	rows, err := s.db.Query("SELECT DISTINCT root FROM projections ORDER BY root")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var roots []string
	for rows.Next() {
		var root string
		if err = rows.Scan(&root); err != nil {
			return nil, err
		}
		roots = append(roots, root)
	}
	return roots, rows.Err()
}

// Reserve claims the path before anything is written to it.
func (s *Store) Reserve(p Projection) (int64, error) {
	r := p.Target.QueueKey()
	var id int64
	err := s.db.QueryRow(`INSERT INTO projections(origin,table_name,sys_id,field,root,path,folded,name,principal,next,next_revision)
 VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id`,
		r.Origin, r.Table, r.SysID, p.Target.Field(), p.Root, p.Path, strings.ToLower(p.Path), p.Name, p.Principal, p.Next.Bytes(), p.NextRevision).Scan(&id)
	if err == sql.ErrNoRows {
		return 0, ErrTaken
	}
	return id, err
}

// expected records a text of the instance as Next. If it is the text of the push that was
// sent last (guard), that push has arrived. A discarded job no longer has its text to show
// that, and a rejected one was never saved. The text of any other job proves nothing.
var expected = fmt.Sprintf(`UPDATE projections SET next_revision=?2,next=?3,writing=0,delivery=CASE WHEN delivery=%d AND EXISTS(
 SELECT 1 FROM jobs WHERE id=guard AND state NOT IN (%d,%d) AND snapshot=?3) THEN %d ELSE delivery END`, Doubtful, domain.Rejected, domain.Discarded, Arrived)

// Expect records the latest server text before the file is touched.
func (s *Store) Expect(id int64, name, principal, revision string, text domain.Snapshot) error {
	return one(s.db, expected+",name=?4,principal=?5 WHERE id=?1", id, revision, text.Bytes(), name, principal)
}

// See records another text than the base that was read without the intention to write the
// file, so that no later read hides it. An older read proves nothing. It returns what is
// stored then.
func (s *Store) See(id int64, text domain.Snapshot, revision string) (p Projection, err error) {
	err = write(s.db, func(tx *sql.Tx) error {
		if p, err = projectionByID(tx, id); err != nil {
			return err
		}
		if !p.Settled || text == p.Base || p.Discards(text, revision) || domain.Older(revision, p.NextRevision) || text == p.Next && revision == p.NextRevision {
			return nil
		}
		if err = one(tx, expected+" WHERE id=?1", id, revision, text.Bytes()); err != nil {
			return err
		}
		p, err = projectionByID(tx, id)
		return err
	})
	return p, err
}

// Arrive records that the instance answered the last push, or was seen to have its text.
func (s *Store) Arrive(id int64) error {
	_, err := s.db.Exec("UPDATE projections SET delivery=? WHERE id=? AND delivery=?", Arrived, id, Doubtful)
	return err
}

// Begin records that the file is about to get Next. If the service ends before Settle, a
// file with that text is not an edit of the user.
func (s *Store) Begin(id int64) error {
	return one(s.db, "UPDATE projections SET writing=1 WHERE id=?", id)
}

// Settle confirms the expected text after a read. It keeps Delivery for as long as Late.
func (s *Store) Settle(id int64, revision string, text domain.Snapshot) error {
	return s.settle(id, revision, text, false)
}

// Decide confirms the expected text because the user chose it or a push was verified.
func (s *Store) Decide(id int64, revision string, text domain.Snapshot) error {
	return s.settle(id, revision, text, true)
}

func (s *Store) settle(id int64, revision string, text domain.Snapshot, decided bool) error {
	return write(s.db, func(tx *sql.Tx) error {
		p, err := projectionByID(tx, id)
		if err != nil {
			return err
		}
		if p.NextRevision != revision || p.Next != text {
			return ErrMoved
		}
		delivery := Idle
		if !decided && p.Late() {
			delivery = p.Delivery
		}
		return one(tx, "UPDATE projections SET base=next,revision=next_revision,writing=0,delivery=? WHERE id=?", delivery, id)
	})
}

// Forward takes over a newer revision of the record at which the field still has the text
// of the base. The base itself, the file and its local changes stay as they are. A push
// that arrived is over then, because the instance has the old text again. It refuses when p
// is no longer what is stored, because then somebody has read again.
func (s *Store) Forward(p Projection, revision string) error {
	if !p.Moved(p.Base, revision) {
		return ErrMoved
	}
	err := one(s.db, `UPDATE projections SET revision=?1,next=base,next_revision=?1,writing=0,delivery=?7
 WHERE id=?2 AND base=?3 AND revision=?4 AND next=?5 AND next_revision=?6 AND delivery=?8`,
		revision, p.ID, p.Base.Bytes(), p.Revision, p.Next.Bytes(), p.NextRevision, Idle, p.Delivery)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrMoved
	}
	return err
}

func one(db interface {
	Exec(string, ...any) (sql.Result, error)
}, query string, args ...any) error {
	result, err := db.Exec(query, args...)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return errors.Join(err, sql.ErrNoRows)
	}
	return nil
}

// PendingOpen waits for an editor that is still starting.
type PendingOpen struct {
	ID, Projection int64
	Editor         string
	Production     bool
	Expires        int64 // Unix seconds
}

func (s *Store) QueueOpen(o PendingOpen) (int64, error) {
	var id int64
	err := s.db.QueryRow("INSERT OR REPLACE INTO opens(editor,projection_id,production,expires_at) VALUES(?,?,?,?) RETURNING id", o.Editor, o.Projection, o.Production, o.Expires).Scan(&id)
	return id, err
}

func (s *Store) DropOpen(id int64) error {
	_, err := s.db.Exec("DELETE FROM opens WHERE id=?", id)
	return err
}

// ClaimOpens removes what it returns, so an open reaches one editor at most once.
func (s *Store) ClaimOpens(editor string, now int64) ([]PendingOpen, error) {
	var opens []PendingOpen
	err := write(s.db, func(tx *sql.Tx) error {
		if _, err := tx.Exec("DELETE FROM opens WHERE expires_at<=?", now); err != nil {
			return err
		}
		rows, err := tx.Query("SELECT id,editor,projection_id,production,expires_at FROM opens WHERE editor=? ORDER BY id", editor)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var o PendingOpen
			if err = rows.Scan(&o.ID, &o.Editor, &o.Projection, &o.Production, &o.Expires); err != nil {
				return err
			}
			opens = append(opens, o)
		}
		if err = rows.Err(); err != nil {
			return err
		}
		_, err = tx.Exec("DELETE FROM opens WHERE editor=?", editor)
		return err
	})
	if err != nil {
		return nil, err
	}
	return opens, nil
}
