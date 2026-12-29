package service

import (
	"context"
	"database/sql"
	"strconv"
	"sync"
	"unicode/utf8"

	"github.com/sainishwanth/NowSync/internal/config"
	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/providers/browser"
	"github.com/sainishwanth/NowSync/internal/store"
	"github.com/sainishwanth/NowSync/internal/workspace"
)

// exclusive keeps two operations on one field apart. Otherwise the older of two
// reads could be written last.
func (h *hub) exclusive(ctx context.Context, t domain.Target) (release func(), err error) {
	field := h.lock(t)
	select {
	case field <- struct{}{}:
		return func() { <-field }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (h *hub) lock(t domain.Target) chan struct{} {
	h.mu.Lock()
	defer h.mu.Unlock()
	field := h.fields[t]
	if field == nil {
		field = make(chan struct{}, 1)
		h.fields[t] = field
	}
	return field
}

var accesses = map[domain.Access]p.Access{domain.Missing: "missing", domain.Hidden: "hidden", domain.Denied: "denied"}

func (h *hub) fetch(ctx context.Context, from *browser.Provider, t domain.Target) (browser.Record, error) {
	ctx, cancel := context.WithTimeout(ctx, h.wait.read)
	defer cancel()
	r, err := from.Fetch(ctx, t)
	if err == nil && r.Access != domain.Present {
		err = &unavailable{accesses[r.Access]}
	}
	return r, err
}

func (h *hub) fetchFrom(ctx context.Context, from []*browser.Provider, t domain.Target) (browser.Record, *browser.Provider, error) {
	return readFrom(from, func(b *browser.Provider) (browser.Record, error) { return h.fetch(ctx, b, t) })
}

// project also returns the browser session that had the answer.
func (h *hub) project(ctx context.Context, from []*browser.Provider, root string, t domain.Target) (workspace.Result, *browser.Provider, error) {
	release, err := h.exclusive(ctx, t)
	if err != nil {
		return workspace.Result{}, nil, err
	}
	defer release()
	r, used, err := h.fetchFrom(ctx, from, t)
	if err != nil {
		return workspace.Result{}, nil, err
	}
	version := workspace.Remote{Target: t, Name: r.Name, Scope: r.Scope, Principal: r.Identity.Principal, Revision: r.Revision, Text: r.Value}
	if version.Name == "" {
		version.Name = t.QueueKey().SysID
	}
	if version.Scope == "" {
		version.Scope = "unknown_scope"
	}
	written, err := h.files.Write(root, version, func(path string) string { return h.unsaved(ctx, path) })
	return written, used, err
}

// unsaved asks every editor, because a file can be open in more than one.
func (h *hub) unsaved(ctx context.Context, path string) string {
	ctx, cancel := context.WithTimeout(ctx, h.wait.state)
	defer cancel()
	editors := h.editorsFor("", path)
	causes := make([]string, len(editors))
	var wg sync.WaitGroup
	for i, e := range editors {
		wg.Go(func() {
			reply, err := e.member.Call(ctx, "editor.state", p.EditorStateParams{Path: path})
			if err != nil {
				causes[i] = workspace.CauseNoAnswer
			} else if reply.(*p.EditorStateReply).Result.Unsaved {
				causes[i] = workspace.CauseUnsaved
			}
		})
	}
	wg.Wait()
	cause := ""
	for _, c := range causes {
		if c != "" && cause != workspace.CauseUnsaved {
			cause = c
		}
	}
	return cause
}

func handle(f store.Projection) string { return strconv.FormatInt(f.ID, 10) }

func refreshed(r workspace.Result) p.FieldRefreshResult {
	f := r.Projection
	result := p.FieldRefreshResult{Handle: handle(f), Path: workspace.File(f), Revision: f.Revision, RemoteRevision: f.NextRevision, State: r.State, RemoteChanged: r.RemoteChanged}
	if r.Cause != "" {
		result.Cause = &r.Cause
	}
	return result
}

func (h *hub) open(ctx context.Context, m *member, q p.FieldOpenParams) (any, error) {
	settings, root, err := h.settings()
	if err != nil {
		return nil, err
	}
	if _, ok := domain.Describe(q.Table, q.Field); !ok {
		return nil, domain.UnsupportedField
	}
	t, err := domain.NewTarget(q.Origin, q.Table, q.RecordID, q.Field)
	if err != nil {
		return nil, errParams
	}
	if root, err = workspace.Root(root); err != nil {
		return nil, err
	}
	principal := ""
	if m.kind != "browser" {
		known, err := h.store.Projection(root, t)
		if err != nil && err != sql.ErrNoRows {
			return nil, err
		}
		principal = known.Principal
	}
	from, err := h.providers(m, q.Origin, principal)
	if err != nil {
		return nil, err
	}
	written, used, err := h.project(ctx, from, root, t)
	if err != nil {
		return nil, err
	}
	choice := settings.DefaultEditor
	if q.PreferredEditor != nil {
		choice = *q.PreferredEditor
	}
	if choice == "" {
		choice = config.Ask
	}
	r := refreshed(written)
	result := p.FieldOpenResult{Handle: r.Handle, Path: r.Path, Revision: r.Revision, RemoteRevision: r.RemoteRevision, State: r.State, Cause: r.Cause, RemoteChanged: r.RemoteChanged,
		Choices: []string{}, Production: used.Instance().Production}
	switch choice {
	case config.None:
		result.Route = "none"
	case config.Ask:
		result.Route = "choose"
	default:
		result.Editor = &choice
		if result.Route, err = h.route(ctx, settings, choice, written.Projection, result.Production); err != nil {
			return nil, err
		}
	}
	if result.Route != "none" && result.Route != "delivered" && result.Route != "launched" {
		result.Choices = h.choices(settings)
	}
	return result, nil
}

func (h *hub) refresh(ctx context.Context, m *member, path string) (any, error) {
	f, err := h.files.Resolve(path)
	if err != nil {
		return nil, err
	}
	from, err := h.providers(m, f.Target.QueueKey().Origin, f.Principal)
	if err != nil {
		return nil, err
	}
	r, _, err := h.project(ctx, from, f.Root, f.Target)
	if err != nil {
		return nil, err
	}
	return refreshed(r), nil
}

// diff reads once more when its first read could not be trusted: a refresh ended in the
// meantime, or the read is older than what the service already knows.
func (h *hub) diff(ctx context.Context, m *member, path string) (any, error) {
	result, err := h.compareOnce(ctx, m, path)
	if err == domain.StaleBase || err == domain.Busy {
		result, err = h.compareOnce(ctx, m, path)
	}
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (h *hub) compareOnce(ctx context.Context, m *member, path string) (p.FieldDiffResult, error) {
	none := p.FieldDiffResult{}
	f, err := h.files.Resolve(path)
	if err != nil {
		return none, err
	}
	from, err := h.providers(m, f.Target.QueueKey().Origin, f.Principal)
	if err != nil {
		return none, err
	}
	remote, _, err := h.fetchFrom(ctx, from, f.Target)
	if err != nil {
		return none, err
	}
	// It does not wait for a push of the field, which can take long.
	field := h.lock(f.Target)
	select {
	case field <- struct{}{}:
		defer func() { <-field }()
	default:
		return none, domain.Busy
	}
	now, err := h.store.ProjectionByID(f.ID)
	if err != nil {
		return none, err
	}
	if _, err = h.store.See(f.ID, remote.Value, remote.Revision); err != nil {
		return none, err
	}
	if now != f || f.Discards(remote.Value, remote.Revision) {
		return none, domain.StaleBase
	}
	local, state, err := h.files.Local(f)
	if err != nil {
		return none, err
	}
	if state == workspace.Missing || !utf8.Valid(local.Bytes()) {
		return none, domain.FileUnavailable
	}
	if state == workspace.Modified && f.Moved(remote.Value, remote.Revision) {
		if err = h.store.Forward(f, remote.Revision); err == store.ErrMoved {
			return none, domain.StaleBase
		} else if err != nil {
			return none, err
		}
		f.Revision = remote.Revision
	}
	result := p.FieldDiffResult{Handle: handle(f), Path: workspace.File(f), Base: string(f.Base.Bytes()), Local: string(local.Bytes()), Remote: string(remote.Value.Bytes()),
		Revision: f.Revision, RemoteRevision: remote.Revision}
	m.comparison.Lock()
	m.lastDiff = result
	m.comparison.Unlock()
	return result, nil
}

func (h *hub) resolve(path string) (any, error) {
	f, err := h.files.Resolve(path)
	if err != nil {
		return nil, err
	}
	_, state, err := h.files.Local(f)
	if err != nil && err != domain.TooLarge {
		return nil, err
	}
	r := f.Target.QueueKey()
	return p.WorkspaceResolveResult{Handle: handle(f), Path: workspace.File(f), Origin: r.Origin, Table: r.Table, RecordID: r.SysID, Field: f.Target.Field(),
		Name: f.Name, Revision: f.Revision, State: state}, nil
}

func (h *hub) resolveConflict(ctx context.Context, m *member, q p.ConflictResolveParams) (any, error) {
	f, e := h.files.Resolve(q.Path)
	if e != nil {
		return nil, e
	}
	release, e := h.exclusive(ctx, f.Target)
	if e != nil {
		return nil, e
	}
	defer release()
	m.comparison.Lock()
	prior := m.lastDiff
	m.comparison.Unlock()
	f, e = h.files.Resolve(q.Path)
	if e != nil {
		return nil, e
	}
	if prior.Handle != handle(f) || prior.RemoteRevision != q.RemoteRevision {
		return nil, domain.StaleBase
	}
	if q.Keep == "remote" && h.unsaved(ctx, workspace.File(f)) != "" {
		return nil, domain.Outcome("unsaved_edits")
	}
	from, e := h.providers(m, f.Target.QueueKey().Origin, f.Principal)
	if e != nil {
		return nil, e
	}
	remote, _, e := h.fetchFrom(ctx, from, f.Target)
	if e != nil {
		return nil, e
	}
	if _, e = h.store.See(f.ID, remote.Value, remote.Revision); e != nil {
		return nil, e
	}
	if remote.Revision != prior.RemoteRevision || string(remote.Value.Bytes()) != prior.Remote || f.Revision != prior.Revision || string(f.Base.Bytes()) != prior.Base || f.Discards(remote.Value, remote.Revision) {
		return nil, domain.StaleBase
	}
	// A push that can still arrive is a reason to decide, even without a change.
	if f.Revision == remote.Revision && f.Base == remote.Value && f.Delivery == store.Idle {
		return nil, domain.Outcome("no_conflict")
	}
	local := domain.Freeze([]byte(prior.Local))
	if e = h.files.Rebase(f, local, remote.Value, remote.Revision, q.Keep == "remote"); e != nil {
		return nil, e
	}
	state := workspace.Synced
	if q.Keep == "local" && local != remote.Value {
		state = workspace.Modified
	}
	return p.ConflictResolveResult{Handle: handle(f), Path: workspace.File(f), Revision: remote.Revision, State: state}, nil
}
