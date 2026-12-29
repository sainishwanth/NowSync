package service

import (
	"context"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"math"
	"net"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
)

const minor = 1

// offers lists what each kind of client may use. It also keeps a browser away
// from local files and from stopping the service.
var offers = map[p.Kind][]string{
	"browser": {"provider.register", "provider.read", "provider.identity", "provider.update", "provider.capture", "provider.scope", "provider.list", "provider.updates", "provider.reviewPage", "provider.find", "field.open"},
	"neovim":  {"editor.register", "editor.open", "editor.state", "field.open", "field.refresh", "field.diff", "workspace.resolve"},
	"vscode":  {"editor.register", "editor.open", "editor.state", "field.open", "field.refresh", "field.diff", "workspace.resolve"},
	"emacs":   {"editor.register", "editor.open", "editor.state", "field.open", "field.refresh", "field.diff", "workspace.resolve"},
	"cli":     {"field.open", "field.refresh", "field.diff", "field.compare", "scope.list", "workspace.resolve", "service.inspect", "service.stop", "job.export", "job.discard", "job.abandon"},
}

func available(kind p.Kind) []p.Capability {
	list := []p.Capability{{Name: "session.hello", Version: 1}, {Name: "job.inspect", Version: 1}, {Name: "events.resume", Version: 1}}
	if kind != "browser" && kind != "cli" {
		list = append(list, p.Capability{Name: "job.changed", Version: 1},
			p.Capability{Name: "editor.context", Version: 1}, p.Capability{Name: "context.changed", Version: 1})
	}
	if kind != "browser" {
		for _, name := range []string{"job.reconcile", "edit.cancel", "job.list", "history.list", "history.read", "conflict.resolve", "edit.stage", "edit.review", "edit.commit", "push.status", p.NotProduction, p.MovedRecord, "report.updates", "review.list"} {
			list = append(list, p.Capability{Name: name, Version: 1})
		}
	}
	if kind == "vscode" || kind == "neovim" || kind == "cli" {
		list = append(list, p.Capability{Name: "script.find", Version: 1})
		if kind != "cli" {
			list = append(list, p.Capability{Name: "script.origins", Version: 1})
		}
	}
	for _, name := range offers[kind] {
		list = append(list, p.Capability{Name: name, Version: 1})
	}
	return list
}

// member is a client after its hello.
type member struct {
	comparison sync.Mutex
	lastDiff   p.FieldDiffResult
	*peer
	hub      *hub
	kind     p.Kind
	clientID string
	enabled  []p.Capability
	ctx      context.Context // ends with the connection or the service
	work     sync.WaitGroup
	slots    chan struct{}
	watches  chan observation
}

// maxWork bounds the slow requests one client may have open.
const maxWork = 8

func session(ctx context.Context, c net.Conn, h *hub, timeout time.Duration) {
	defer c.Close()
	if c.SetReadDeadline(time.Now().Add(timeout)) != nil {
		return
	}
	done := make(chan struct{})
	stopRead := context.AfterFunc(ctx, func() { c.SetReadDeadline(time.Now()); close(done) })
	defer func() {
		if !stopRead() {
			<-done
		}
	}()
	work, cancel := context.WithCancel(ctx)
	m := &member{peer: newPeer(c, timeout), hub: h, ctx: work, slots: make(chan struct{}, maxWork)}
	defer func() {
		h.leave(m)
		close(m.gone)
		cancel()
		m.work.Wait()
	}()
	for ctx.Err() == nil {
		b, e := p.ReadFrame(c)
		if e != nil {
			return
		}
		first := m.kind == ""
		if !first && p.IsReply(b) {
			m.deliver(b)
			continue
		}
		// A complete frame gets one bounded budget for a quick query, even during shutdown.
		quick, release := context.WithTimeout(context.WithoutCancel(ctx), timeout)
		ok := m.receive(quick, b)
		release()
		if !ok {
			return
		}
		if first && c.SetReadDeadline(time.Time{}) != nil {
			return
		}
		if first && ctx.Err() != nil {
			// The shutdown deadline may just have been cleared.
			return
		}
	}
}

// receive handles one request frame and reports whether the session continues.
func (m *member) receive(ctx context.Context, b []byte) bool {
	first := m.kind == ""
	req, e := p.DecodeRequest(b)
	if mismatch, ok := e.(*p.MajorMismatch); ok {
		h := req.(*p.SessionHelloRequest)
		if h.ID != nil {
			r := failure(*h.ID, -32000, "incompatible_major")
			r.Error.Data.Upgrade = &mismatch.Upgrade
			m.send(*h.ID, r)
		}
		return false
	}
	if e != nil {
		r := p.RequestError(b)
		if r != nil && m.send(r.ID, r) != nil {
			return false
		}
		return !first
	}
	var header struct {
		ID     p.ID   `json:"id"`
		Method string `json:"method"`
	}
	if json.Unmarshal(b, &header) != nil || header.ID == nil {
		return !first
	}
	id := header.ID
	h, ok := req.(*p.SessionHelloRequest)
	if first != ok {
		return m.send(id, failure(id, -32600, "invalid_request")) == nil && !first
	}
	if !first {
		return m.dispatch(ctx, id, header.Method, req)
	}
	result, e := p.Negotiate(h.Params, minor, available(h.Params.Kind))
	if e != nil {
		m.send(id, failure(id, -32602, "invalid_params"))
		return false
	}
	m.kind, m.clientID, m.enabled = h.Params.Kind, h.Params.ClientID, result.Enabled
	m.hub.join(m)
	return m.answer(id, result, nil) == nil
}

func failure(id p.ID, code int32, outcome string) p.Failure {
	return p.Failure{ID: id, JSONRPC: "2.0", Error: p.Fault{Code: code, Message: outcome, Data: p.ErrorData{Outcome: outcome}}}
}

func (m *member) send(id p.ID, message any) error {
	wire, e := json.Marshal(message)
	if e == nil && len(wire) > p.MaxFrame {
		wire, e = json.Marshal(failure(id, -32000, string(domain.TooLarge)))
	}
	if e != nil {
		wire, e = json.Marshal(failure(id, -32603, "internal_error"))
	}
	if e != nil {
		return e
	}
	return m.write(wire)
}

// unavailable tells why a field has no text.
type unavailable struct{ access p.Access }

func (*unavailable) Error() string { return string(domain.FieldUnavailable) }

var (
	errUnsupported = errors.New("unsupported")
	errParams      = errors.New("invalid params")
	errNoJob       = errors.New("job not found")
)

type success struct {
	JSONRPC string `json:"jsonrpc"`
	ID      p.ID   `json:"id"`
	Result  any    `json:"result"`
}

// answer replies with a result or with an error that names only its outcome.
func (m *member) answer(id p.ID, result any, err error) error {
	if err == nil {
		return m.send(id, success{"2.0", id, result})
	}
	var outcome domain.Outcome
	var field *unavailable
	switch {
	case errors.As(err, &field):
		r := failure(id, -32000, string(domain.FieldUnavailable))
		r.Error.Data.Access = &field.access
		return m.send(id, r)
	case errors.As(err, &outcome):
		return m.send(id, failure(id, -32000, string(outcome)))
	case err == errUnsupported:
		return m.send(id, failure(id, -32001, "unsupported"))
	case err == errParams:
		return m.send(id, failure(id, -32602, "invalid_params"))
	case err == errNoJob:
		return m.send(id, failure(id, -32002, "job_not_found"))
	case errors.Is(err, store.ErrActive):
		return m.send(id, failure(id, -32000, "job_active"))
	case errors.Is(err, store.ErrNoText):
		return m.send(id, failure(id, -32000, "no_text"))
	}
	return m.send(id, failure(id, -32603, "internal_error"))
}

// dispatch answers quick requests in order and lets slow ones run beside the
// reader, which has to stay free for the replies they wait for.
func (m *member) dispatch(ctx context.Context, id p.ID, method string, req any) bool {
	if !slices.Contains(available(m.kind), p.Capability{Name: method, Version: 1}) {
		return m.answer(id, nil, errUnsupported) == nil
	}
	h := m.hub
	quick := func(result any, err error) bool { return m.answer(id, result, err) == nil }
	switch q := req.(type) {
	case *p.JobInspectRequest:
		return quick(h.inspectJob(ctx, q.Params.JobID))
	case *p.EventsResumeRequest:
		return quick(h.resume(ctx, q.Params.Cursor))
	case *p.JobExportRequest:
		return quick(h.exportJob(q.Params.JobID))
	case *p.JobDiscardRequest:
		return quick(h.discardJob(q.Params.JobID))
	case *p.EditorContextRequest:
		return quick(m.editorContext(q.Params.Origin))
	case *p.WorkspaceResolveRequest:
		return quick(h.resolve(q.Params.Path))
	case *p.ProviderRegisterRequest:
		return quick(h.registerProvider(m, q.Params))
	case *p.EditorRegisterRequest:
		result, err := h.registerEditor(m, q.Params)
		ok := quick(result, err)
		if err == nil {
			m.work.Go(func() { h.deliverPending(m.ctx, m) })
		}
		return ok
	case *p.ServiceStopRequest:
		quick(p.ServiceStopResult{Stopping: true}, nil)
		h.stop()
		return false
	case *p.ServiceInspectRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.inspect(ctx), nil })
	case *p.ScriptOriginsRequest:
		return quick(h.scriptOrigins(), nil)
	case *p.ScriptFindRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.find(ctx, m, q.Params) })
	case *p.FieldOpenRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.open(ctx, m, q.Params) })
	case *p.FieldRefreshRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.refresh(ctx, m, q.Params.Path) })
	case *p.ScopeListRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.listScope(ctx, m, q.Params) })
	case *p.ReportUpdatesRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.reportUpdates(ctx, m, q.Params.Origin) })
	case *p.ReviewListRequest:
		return m.slow(id, func(ctx context.Context) (any, error) {
			return h.reviewList(ctx, m, q.Params, func(r p.ReviewListResult) int {
				// A failure here fails the answer as well, with its own outcome.
				wire, _ := json.Marshal(success{"2.0", id, r})
				return len(wire)
			})
		})
	case *p.PushStatusRequest:
		return quick(h.pushStatus(q.Params.Origin))
	case *p.EditCommitRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.commit(ctx, m, q.Params) })
	case *p.EditReviewRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.review(ctx, m, q.Params.JobID) })
	case *p.JobReconcileRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.reconcile(ctx, m, q.Params.JobID) })
	case *p.JobAbandonRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.abandon(ctx, q.Params.JobID) })
	case *p.EditCancelRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.cancelEdit(ctx, q.Params.JobID) })
	case *p.JobListRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.listJobs() })
	case *p.HistoryListRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.history(q.Params.Path, ``) })
	case *p.HistoryReadRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.history(q.Params.Path, q.Params.ID) })
	case *p.ConflictResolveRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.resolveConflict(ctx, m, q.Params) })
	case *p.EditStageRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.stage(ctx, m, q.Params) })
	case *p.FieldDiffRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.diff(ctx, m, q.Params.Path) })
	case *p.FieldCompareRequest:
		return m.slow(id, func(ctx context.Context) (any, error) { return h.compare(ctx, m, q.Params) })
	}
	return quick(nil, errUnsupported)
}

func (m *member) slow(id p.ID, run func(context.Context) (any, error)) bool {
	select {
	case m.slots <- struct{}{}:
	default:
		return m.answer(id, nil, domain.Busy) == nil
	}
	m.work.Go(func() {
		defer func() { <-m.slots }()
		result, err := run(m.ctx)
		if m.ctx.Err() == nil {
			m.answer(id, result, err)
		}
	})
	return true
}

func (h *hub) inspectJob(ctx context.Context, id string) (any, error) {
	n, e := jobID(id)
	if e != nil {
		return nil, e
	}
	j, e := h.store.StatusContext(ctx, n)
	if e == sql.ErrNoRows {
		return nil, errNoJob
	}
	if e == nil && states[j.State] == "" {
		e = errors.New("unknown job state")
	}
	return p.JobInspectResult{State: states[j.State], Evidence: []string{}}, e
}

func jobID(id string) (int64, error) {
	n, e := strconv.ParseInt(id, 10, 64)
	if e != nil || n < 1 || strconv.FormatInt(n, 10) != id {
		return 0, errNoJob
	}
	return n, nil
}

func (h *hub) resume(ctx context.Context, cursor uint32) (any, error) {
	page, e := h.store.ResumeContext(ctx, int64(cursor))
	if e != nil {
		return nil, e
	}
	if page.Cursor > math.MaxUint32 {
		return nil, errors.New("cursor out of range")
	}
	// The cursor also accompanies a refresh, so the client can resume from there.
	result := p.EventsResumeResult{Refresh: page.FullRefresh, Cursor: uint32(page.Cursor), Changes: []p.Change{}}
	for _, event := range page.Events {
		if states[event.State] == "" {
			return nil, errors.New("unknown job state")
		}
		result.Changes = append(result.Changes, p.Change{Cursor: uint32(event.Sequence), JobID: strconv.FormatInt(event.JobID, 10), State: states[event.State]})
	}
	return result, nil
}

func (h *hub) exportJob(id string) (any, error) {
	n, e := jobID(id)
	if e != nil {
		return nil, e
	}
	text, e := h.store.Export(n)
	if e == sql.ErrNoRows {
		e = errNoJob
	}
	return p.JobExportResult{Text: string(text.Bytes())}, e
}

func (h *hub) discardJob(id string) (any, error) {
	n, e := jobID(id)
	if e != nil {
		return nil, e
	}
	if e = h.store.Discard(n); e == sql.ErrNoRows {
		e = errNoJob
	}
	if e == nil {
		if j, err := h.store.Job(n); err == nil {
			h.changed(j)
		}
	}
	return p.JobDiscardResult{State: states[domain.Discarded]}, e
}
