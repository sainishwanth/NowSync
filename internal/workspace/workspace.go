// Package workspace keeps one file per opened field. The database decides which
// record a file belongs to; names on disk are for people.
package workspace

import (
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/sainishwanth/NowSync/internal/domain"
	"github.com/sainishwanth/NowSync/internal/store"
)

const (
	Created      = "created"
	Updated      = "updated"
	Unchanged    = "unchanged"
	LocalChanges = "local_changes"

	CauseDisk     = "disk"
	CauseUnsaved  = "unsaved"
	CauseNoAnswer = "no_answer"

	Synced   = "synced"
	Modified = "modified"
	Missing  = "missing"
)

// Remote is the server's version of a field.
type Remote struct {
	Target                           domain.Target
	Name, Scope, Principal, Revision string
	Text                             domain.Snapshot
}

type Result struct {
	Projection    store.Projection
	State, Cause  string
	RemoteChanged bool // since the base the file had before
}

// Workspace expects its caller to handle one field at a time.
type Workspace struct {
	store    *store.Store
	boundary func(step string) // crash and race injection in tests
}

func New(s *store.Store) *Workspace { return &Workspace{store: s, boundary: func(string) {}} }

// Root creates the folder and returns the path the database uses for it.
func Root(dir string) (string, error) {
	if !filepath.IsAbs(dir) || os.MkdirAll(dir, 0700) != nil {
		return "", domain.FileUnavailable
	}
	root, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return "", domain.FileUnavailable
	}
	return root, nil
}

func File(p store.Projection) string { return filepath.Join(p.Root, filepath.FromSlash(p.Path)) }

// Write brings the file up to date unless that would lose something local.
// blocked asks the editors and returns a cause when one may hold unsaved edits.
func (w *Workspace) Write(root string, r Remote, blocked func(path string) string) (Result, error) {
	dir, err := os.OpenRoot(root)
	if err != nil {
		return Result{}, domain.FileUnavailable
	}
	defer dir.Close()
	p, err := w.expect(dir, root, r, blocked)
	if err != nil {
		return Result{}, err
	}
	disk, err := read(dir, p.Path)
	if err != nil {
		return Result{}, err
	}
	result := Result{Projection: p, State: Unchanged, RemoteChanged: p.Settled && p.Base != p.Next}
	held := func(cause string) (Result, error) {
		if !p.Settled {
			// Something else appeared where the first version should go.
			return Result{}, domain.FileUnavailable
		}
		result.State, result.Cause = LocalChanges, cause
		// Another field of the record was changed. The edit is still based on what the instance has.
		if p.Moved(p.Next, p.NextRevision) {
			if err := w.store.Forward(p, p.NextRevision); err != nil {
				return Result{}, err
			}
			result.Projection.Revision, result.Projection.Delivery = p.NextRevision, store.Idle
		}
		return result, nil
	}
	switch {
	case disk == (onDisk{true, false, p.Next}):
		// The file can already match while an editor still has other text.
		if p.Settled {
			if cause := blocked(File(p)); cause != "" {
				return held(cause)
			}
		}
		// Taking this text as the base would let the late one replace it without a question.
		if p.Late() {
			return held(CauseDisk)
		}
		if result.RemoteChanged {
			result.State = Updated
		}
	// After a push the old text is there because the user put it back.
	case disk.exists && (!p.Settled || p.Delivery != store.Idle || disk != onDisk{true, false, p.Base}):
		return held(CauseDisk)
	default:
		if p.Settled {
			if cause := blocked(File(p)); cause != "" {
				return held(cause)
			}
		}
		err = w.replace(dir, p, disk)
		if err == errChanged {
			return held(CauseDisk)
		}
		if err != nil {
			return Result{}, domain.FileUnavailable
		}
		result.State = Updated
		if !disk.exists {
			result.State = Created
		}
	}
	if err = w.settle(&result.Projection); err != nil {
		return Result{}, err
	}
	return result, nil
}

// expect records the new text before any file is touched.
func (w *Workspace) expect(dir *os.Root, root string, r Remote, blocked func(path string) string) (store.Projection, error) {
	p, err := w.store.Projection(root, r.Target)
	if err == sql.ErrNoRows {
		return w.reserve(dir, root, r)
	}
	if err != nil {
		return p, err
	}
	// A text that was only seen can be in the file by chance. Settling it would let a read
	// that contradicts it replace the file.
	if !p.Settled || p.Writing || p.Consistent(r.Text, r.Revision) {
		if err = w.recover(dir, &p, blocked); err != nil {
			return p, err
		}
	}
	if p.Discards(r.Text, r.Revision) {
		return p, domain.StaleBase
	}
	if err = w.store.Expect(p.ID, r.Name, r.Principal, r.Revision, r.Text); err != nil {
		return p, err
	}
	return w.store.ProjectionByID(p.ID)
}

func (w *Workspace) reserve(dir *os.Root, root string, r Remote) (store.Projection, error) {
	record := r.Target.QueueKey()
	d, ok := domain.Describe(record.Table, r.Target.Field())
	if !ok {
		return store.Projection{}, domain.UnsupportedField
	}
	host := strings.TrimPrefix(record.Origin, "https://")
	folder := path.Join(safe(strings.TrimSuffix(host, ".service-now.com")), safe(r.Scope), safe(record.Table))
	p := store.Projection{Target: r.Target, Root: root, Name: r.Name, Principal: r.Principal, Next: r.Text, NextRevision: r.Revision}
	for _, suffix := range []string{"", "-" + record.SysID[:8], "-" + record.SysID} {
		p.Path = path.Join(folder, safe(r.Name)+suffix+"."+safe(d.Field)+"."+d.Extension)
		// A file we do not know is somebody's work, unless it already is this text.
		disk, err := read(dir, p.Path)
		if err != nil {
			return p, err
		}
		if disk.exists && disk != (onDisk{true, false, p.Next}) {
			continue
		}
		p.ID, err = w.store.Reserve(p)
		if err != store.ErrTaken {
			return p, err
		}
	}
	return p, domain.FileUnavailable
}

// recover finishes a write that was interrupted between rename and commit. A file can also
// have Next because the user took over that text. Then blocked has to rule out unsaved
// edits first, and without it the text stays undecided.
func (w *Workspace) recover(dir *os.Root, p *store.Projection, blocked func(path string) string) error {
	if p.Settled && p.Base == p.Next {
		return nil
	}
	disk, err := read(dir, p.Path)
	if err != nil {
		return err
	}
	if disk != (onDisk{true, false, p.Next}) || p.Late() {
		return nil
	}
	if p.Settled && !p.Writing && (blocked == nil || blocked(File(*p)) != "") {
		return nil
	}
	w.boundary("compared")
	err = w.settle(p)
	if err == store.ErrMoved {
		// A refresh, which has the lock of the field, went on in the meantime.
		*p, err = w.store.ProjectionByID(p.ID)
	}
	return err
}

func (w *Workspace) settle(p *store.Projection) error {
	if err := w.store.Settle(p.ID, p.NextRevision, p.Next); err != nil {
		return err
	}
	var err error
	*p, err = w.store.ProjectionByID(p.ID)
	return err
}

var errChanged = errors.New("file changed during the write")

func (w *Workspace) replace(dir *os.Root, p store.Projection, before onDisk) error {
	folder := path.Dir(p.Path)
	if err := dir.MkdirAll(folder, 0700); err != nil {
		return err
	}
	mode := os.FileMode(0600)
	if info, err := dir.Lstat(p.Path); err == nil {
		mode = info.Mode().Perm()
	}
	// The fixed name lets the next write remove what a crash left behind.
	staged := path.Join(folder, fmt.Sprintf(".nowsync-%d.tmp", p.ID))
	dir.Remove(staged)
	f, err := dir.OpenFile(staged, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	_, err = f.Write(p.Next.Bytes())
	err = errors.Join(err, f.Sync(), f.Close())
	if err == nil {
		w.boundary("staged")
		var now onDisk
		if now, err = read(dir, p.Path); err == nil && now != before {
			err = errChanged
		}
	}
	if err == nil {
		err = w.store.Begin(p.ID)
	}
	if err == nil {
		err = dir.Rename(staged, p.Path)
	}
	if err != nil {
		dir.Remove(staged)
		return err
	}
	// Not every system can sync a directory. A lost rename is found on the next read.
	if parent, e := dir.Open(folder); e == nil {
		parent.Sync()
		parent.Close()
	}
	w.boundary("renamed")
	return nil
}

type onDisk struct {
	exists, oversized bool
	text              domain.Snapshot
}

// MaxText is more than any field that fits into one message.
const MaxText = 8 << 20

// read refuses links and special files on the way, also inside the workspace.
func read(dir *os.Root, name string) (onDisk, error) {
	for at := path.Dir(name); at != "."; at = path.Dir(at) {
		info, err := dir.Lstat(at)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || !info.IsDir() {
			return onDisk{}, domain.FileUnavailable
		}
	}
	info, err := dir.Lstat(name)
	if os.IsNotExist(err) {
		return onDisk{}, nil
	}
	if err != nil || !info.Mode().IsRegular() {
		return onDisk{}, domain.FileUnavailable
	}
	f, err := dir.Open(name)
	if err != nil {
		return onDisk{}, domain.FileUnavailable
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, MaxText+1))
	if err != nil {
		return onDisk{}, domain.FileUnavailable
	}
	if len(b) > MaxText {
		return onDisk{exists: true, oversized: true}, nil
	}
	return onDisk{true, false, domain.Freeze(b)}, nil
}

// Local compares the file with its base.
func (w *Workspace) Local(p store.Projection) (domain.Snapshot, string, error) {
	dir, err := os.OpenRoot(p.Root)
	if err != nil {
		return domain.Snapshot{}, "", domain.FileUnavailable
	}
	defer dir.Close()
	disk, err := read(dir, p.Path)
	switch {
	case err != nil:
		return domain.Snapshot{}, "", err
	case !disk.exists:
		return domain.Snapshot{}, Missing, nil
	case disk.oversized:
		return domain.Snapshot{}, Modified, domain.TooLarge
	case disk.text == p.Base && p.Delivery == store.Idle:
		return disk.text, Synced, nil
	}
	return disk.text, Modified, nil
}

// Resolve finds the record of a file. The path may reach the workspace through
// links, other upper and lower case, or Windows short names.
func (w *Workspace) Resolve(file string) (store.Projection, error) {
	none := store.Projection{}
	if !filepath.IsAbs(file) {
		return none, domain.NotInWorkspace
	}
	folder, err := filepath.EvalSymlinks(filepath.Dir(file))
	if err != nil {
		return none, domain.NotInWorkspace
	}
	roots, err := w.store.Roots()
	if err != nil {
		return none, err
	}
	for _, root := range roots {
		rel, ok := below(root, folder)
		if !ok {
			continue
		}
		name := path.Join(rel, filepath.Base(file))
		p, err := w.store.ProjectionAt(root, name)
		if err == sql.ErrNoRows {
			continue
		}
		if err != nil {
			return none, err
		}
		if p.Path != name && !same(File(p), file) {
			continue
		}
		dir, err := os.OpenRoot(root)
		if err != nil {
			return none, domain.FileUnavailable
		}
		err = w.recover(dir, &p, nil)
		dir.Close()
		if err != nil {
			return none, err
		}
		if p.Settled {
			return p, nil
		}
	}
	return none, domain.NotInWorkspace
}

func same(a, b string) bool {
	x, e := os.Lstat(a)
	y, f := os.Lstat(b)
	return e == nil && f == nil && os.SameFile(x, y)
}

// below walks up from folder to root and returns the way back down.
func below(root, folder string) (string, bool) {
	rel := ""
	for {
		if same(root, folder) {
			return rel, true
		}
		parent := filepath.Dir(folder)
		if parent == folder {
			return "", false
		}
		rel = path.Join(filepath.Base(folder), rel)
		folder = parent
	}
}

// Rebase keeps local changes unless the user chose the remote version. Either choice
// also ends the doubt about an earlier push.
func (w *Workspace) Rebase(p store.Projection, local, remote domain.Snapshot, revision string, replace bool) error {
	dir, e := os.OpenRoot(p.Root)
	if e != nil {
		return domain.FileUnavailable
	}
	defer dir.Close()
	disk, e := read(dir, p.Path)
	if e != nil || disk != (onDisk{true, false, local}) {
		return domain.FileUnavailable
	}
	if replace {
		if e = w.store.Remember(p.ID, 0, "local", p.Revision, local); e != nil {
			return e
		}
	}
	if e = w.store.Expect(p.ID, p.Name, p.Principal, revision, remote); e != nil {
		return e
	}
	if replace {
		p.Next = remote
		if e = w.replace(dir, p, disk); e != nil {
			return domain.FileUnavailable
		}
	}
	return w.store.Decide(p.ID, revision, remote)
}
