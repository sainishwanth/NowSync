package store

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/sainishwanth/NowSync/internal/domain"
)

// Projection maps one field to one workspace file. A disk rename and a commit
// cannot be one step, so the text on its way to the file is recorded as Next
// first and becomes the Base once the file is known to hold it.
type Projection struct {
	ID              int64
	Target          domain.Target
	Root, Path      string // Path is relative to Root, with forward slashes.
	Name, Principal string
	Settled         bool // false until the file has been written once
	Base, Next      domain.Snapshot
	Revision        string
	NextRevision    string
	// Replaced tells that a push since Base gave the instance another text, or may
	// have. A file that equals Base is then an edit that goes back to the old text.
	Replaced bool
}

// Moved tells whether text and revision, just read from the instance, are the text of the
// base at a newer revision. After a push without a known end it says no, because that
// text can still arrive.
func (p Projection) Moved(text domain.Snapshot, revision string) bool {
	return p.Settled && !p.Replaced && text == p.Base && domain.Older(p.Revision, revision) && p.Consistent(text, revision)
}

// Consistent tells whether a read can follow the last recorded one: it is newer, or the
// same. Anything else is from a cache, or the text was changed without a new revision.
func (p Projection) Consistent(text domain.Snapshot, revision string) bool {
	return domain.Older(p.NextRevision, revision) || p.NextRevision == revision && p.Next == text
}

// Discards tells whether recording this read would forget another text that the instance
// was seen to have and that nobody has decided about yet.
func (p Projection) Discards(text domain.Snapshot, revision string) bool {
	return p.Settled && p.Next != p.Base && !p.Consistent(text, revision)
}

var ErrTaken = errors.New("workspace path belongs to another field")

// ErrMoved says that a newer server text was recorded in the meantime.
var ErrMoved = errors.New("the expected text of the file has changed")

const selectProjection = `SELECT id,origin,table_name,sys_id,field,root,path,name,principal,base IS NOT NULL,coalesce(base,x''),revision,next,next_revision,
 replaced FROM projections `

func scanProjection(row *sql.Row) (Projection, error) {
	var p Projection
	var r domain.Record
	var field string
	var base, next []byte
	err := row.Scan(&p.ID, &r.Origin, &r.Table, &r.SysID, &field, &p.Root, &p.Path, &p.Name, &p.Principal, &p.Settled, &base, &p.Revision, &next, &p.NextRevision, &p.Replaced)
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

func (s *Store) ProjectionByID(id int64) (Projection, error) {
	return scanProjection(s.db.QueryRow(selectProjection+"WHERE id=?", id))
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

// Expect records the latest server text before the file is touched.
func (s *Store) Expect(id int64, name, principal, revision string, text domain.Snapshot) error {
	return s.one("UPDATE projections SET name=?,principal=?,next_revision=?,next=? WHERE id=?", name, principal, revision, text.Bytes(), id)
}

// undelivered finds a push of this file without a known end whose text is not Next. A
// discarded job no longer has its text, so it counts whatever Next is.
var undelivered = fmt.Sprintf(`EXISTS(SELECT 1 FROM edits JOIN jobs ON jobs.id=edits.job WHERE edits.projection=projections.id AND entries<>''
 AND (state=%d OR state IN (%d,%d,%d,%d) AND snapshot<>projections.next))`,
	domain.Discarded, domain.Dispatching, domain.Verifying, domain.Unknown, domain.Abandoned)

// Late tells whether the text of an earlier push can still arrive after Next was read.
// Only its own text on the instance rules that out, no other text and no revision.
func (s *Store) Late(p Projection) (late bool, err error) {
	if !p.Replaced || p.Next == p.Base {
		return p.Replaced, nil
	}
	err = s.db.QueryRow("SELECT "+undelivered+" FROM projections WHERE id=?", p.ID).Scan(&late)
	return late, err
}

// Settle confirms the expected text after a read. It keeps Replaced as Late does.
func (s *Store) Settle(id int64, revision string, text domain.Snapshot) error {
	return s.settle("replaced AND (next IS base OR "+undelivered+")", id, revision, text)
}

// Decide confirms the expected text because the user chose it or a push was verified.
func (s *Store) Decide(id int64, revision string, text domain.Snapshot) error {
	return s.settle("0", id, revision, text)
}

func (s *Store) settle(replaced string, id int64, revision string, text domain.Snapshot) error {
	err := s.one("UPDATE projections SET base=next,revision=next_revision,replaced="+replaced+
		" WHERE id=? AND next_revision=? AND next=?", id, revision, text.Bytes())
	if errors.Is(err, sql.ErrNoRows) {
		return ErrMoved
	}
	return err
}

// Forward takes over a newer revision of the record at which the field still has the text
// of the base. The base itself, the file and its local changes stay as they are. It refuses
// when p is no longer what is stored, because then somebody has read again.
func (s *Store) Forward(p Projection, revision string) error {
	if !p.Moved(p.Base, revision) {
		return ErrMoved
	}
	err := s.one(`UPDATE projections SET revision=?1,next=base,next_revision=?1
 WHERE id=?2 AND base=?3 AND revision=?4 AND next=?5 AND next_revision=?6 AND replaced=0`,
		revision, p.ID, p.Base.Bytes(), p.Revision, p.Next.Bytes(), p.NextRevision)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrMoved
	}
	return err
}

func (s *Store) one(query string, args ...any) error {
	result, err := s.db.Exec(query, args...)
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
