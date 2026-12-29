package service

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"github.com/sainishwanth/NowSync/internal/config"
	d "github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/providers/browser"
	"github.com/sainishwanth/NowSync/internal/store"
	"github.com/sainishwanth/NowSync/internal/workspace"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// settling is how long after a push without an answer an unchanged record proves
// nothing. The browser gives up after 18 seconds and the service after 20
// (waits.read), so the update leaves within that time or never. Nothing here
// limits how long the instance then works on it, so allow five times as long again.
const settling = 6 * 20 * time.Second

func stamp(n int64) string { return time.Unix(n, 0).UTC().Format(time.RFC3339) }

type editData struct {
	Job        p.Job
	Approval   string
	Expires    time.Time
	Settled    time.Time // from then on an unchanged record means that the update did not arrive
	Confirmed  string    // the revision with which the instance answered the update
	Production bool
	Marked     config.Mark // the user's statement "not production" that the review relied on and showed
}

// approval is how long the answer to a review may take.
const approval = 5 * time.Minute

// current is false after the time for the answer, and also before the review was made:
// then the clock was set back and says nothing about how old the review is.
func (a editData) current(now time.Time) bool {
	return now.Before(a.Expires) && !now.Before(a.Expires.Add(-approval))
}

func details(j store.Job) editData {
	var data editData
	if len(j.Metadata) > 0 {
		if json.Unmarshal([]byte(j.Metadata), &data) != nil {
			return editData{}
		}
	}
	r := j.Update.Target.QueueKey()
	a := &data.Job
	a.JobID = strconv.FormatInt(j.ID, 10)
	a.State = states[j.State]
	a.CreatedAt = stamp(j.Created)
	a.UpdatedAt = stamp(j.Updated)
	a.Origin = r.Origin
	a.RecordID = r.SysID
	a.Table = r.Table
	a.Field = j.Update.Target.Field()
	a.BaseRevision = j.Update.Base
	return data
}
func (h *hub) stage(ctx context.Context, m *member, q p.EditStageParams) (any, error) {
	if (q.Path == nil) == (q.Handle == nil) || q.Intent != "explicit" {
		return nil, errParams
	}
	var f store.Projection
	var err error
	if q.Path != nil {
		f, err = h.files.Resolve(*q.Path)
	} else {
		n, e := jobID(*q.Handle)
		if e != nil {
			return nil, errParams
		}
		f, err = h.store.ProjectionByID(n)
	}
	if err == sql.ErrNoRows || err == nil && !f.Settled {
		return nil, d.NotInWorkspace
	}
	if err != nil {
		return nil, err
	}
	release, err := h.exclusive(ctx, f.Target)
	if err != nil {
		return nil, err
	}
	defer release()
	f, err = h.store.ProjectionByID(f.ID)
	if err != nil {
		return nil, err
	}
	path := workspace.File(f)
	data := editData{Job: p.Job{Path: &path, Name: &f.Name}}
	u := d.Update{Target: f.Target, Base: f.Revision, Before: f.Base, Operation: q.OperationID, Identity: d.Identity{Principal: f.Principal}}
	if q.Text != nil {
		u.Value = d.Freeze([]byte(*q.Text))
	} else {
		local, state, e := h.files.Local(f)
		if e != nil {
			return nil, e
		}
		if state == workspace.Missing || !utf8.Valid(local.Bytes()) {
			return nil, d.FileUnavailable
		}
		u.Value = local
	}
	if b, e := h.provider(m, f.Target.QueueKey().Origin, f.Principal); e == nil {
		i := b.Instance()
		data.Production = i.Production
		data.Job.User = &i.User
		data.Job.Scope = i.Scope
		data.Job.UpdateSet = i.UpdateSet
		if i.Scope != nil {
			u.Identity.Scope = i.Scope.ID
		}
		if i.UpdateSet != nil {
			u.Identity.UpdateSet = i.UpdateSet.ID
		}
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return nil, err
	}
	id, created, err := h.store.StageEdit(m.clientID, u, f.ID, raw)
	var limit *store.LimitError
	if errors.As(err, &limit) {
		return nil, d.Outcome("queue_full")
	}
	if err != nil {
		return nil, err
	}
	j, err := h.store.Job(id)
	if err == nil && created {
		h.changed(j)
	}
	return details(j).Job, err
}

func (h *hub) pushStatus(origin string) (p.PushStatusResult, error) {
	c, _, err := h.settings()
	// No setting allows a push into the default update set.
	r := p.PushStatusResult{Origin: origin, Enabled: c.Push[origin].Enabled, Guard: "checked"}
	if at, ok := c.NotProduction[origin]; ok {
		date := at.Date()
		r.NotProductionSince = &date
	}
	return r, err
}
func (h *hub) locked(ctx context.Context, id string) (store.Job, func(), error) {
	if h.store == nil {
		return store.Job{}, nil, errNoJob
	}
	n, e := jobID(id)
	if e != nil {
		return store.Job{}, nil, e
	}
	j, e := h.store.Job(n)
	if e != nil || j.Projection == 0 {
		return store.Job{}, nil, errNoJob
	}
	unlock, e := h.exclusive(ctx, j.Update.Target)
	if e != nil {
		return j, nil, e
	}
	j, e = h.store.Job(n)
	if e != nil {
		unlock()
		return j, nil, e
	}
	return j, unlock, nil
}
func (h *hub) move(j *store.Job, data editData, event d.Event) error {
	raw, e := json.Marshal(data)
	if e != nil {
		return e
	}
	next, e := h.store.AdvanceEdit(*j, event, raw)
	if e == nil {
		*j = next
		h.changed(next)
	}
	return e
}
func (h *hub) writable(b *browser.Provider) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, r := range h.registrations {
		if r.provider == b {
			for _, name := range []string{"provider.capture", "provider.update", "provider.identity"} {
				if !slices.Contains(r.member.enabled, p.Capability{Name: name, Version: 1}) {
					return false
				}
			}
			return true
		}
	}
	return false
}

// showsMark tells whether a client shows the statement "not production" in its reviews.
func showsMark(m *member) bool {
	return slices.Contains(m.enabled, p.Capability{Name: p.NotProduction, Version: 1})
}

// showsMove tells whether a client says in its reviews that only the revision has changed.
func showsMove(m *member) bool {
	return slices.Contains(m.enabled, p.Capability{Name: p.MovedRecord, Version: 1})
}

// moved tells whether the record has only got a newer revision: the instance still has
// exactly the text that the edit and its file are based on. All fields share the revision,
// so another field was changed. Any doubt is a conflict: an older revision can come from a
// cache or a restored instance, and the text of an earlier push can still arrive.
func moved(u d.Update, f store.Projection, remote browser.Record) bool {
	read := f.Base == remote.Value && f.Revision == remote.Revision && f.Delivery == store.Idle // by a refresh since the edit was staged
	return remote.Value == u.Before && d.Older(u.Base, remote.Revision) && (read || f.Moved(remote.Value, remote.Revision))
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// check also returns the user's statement "not production" if the push relies on it.
// It asks the others too: another browser may know better whether this is production.
func (h *hub) check(ctx context.Context, m *member, b *browser.Provider, others []registration, j store.Job, commit bool) (r p.EditReviewResult, id d.Identity, marked config.Mark, e error) {
	u := j.Update
	old := details(j)
	r = p.EditReviewResult{Guard: "checked", Base: string(u.Before.Bytes()), Local: string(u.Value.Bytes()), Preconditions: []string{}}
	read, cancel := context.WithTimeout(ctx, h.wait.identity)
	defer cancel()
	var answers []p.InstanceInfo
	var asked sync.WaitGroup
	asked.Go(func() { answers = h.ask(ctx, others) })
	id, e = b.Describe(read)
	asked.Wait()
	if e != nil {
		return r, id, marked, e
	}
	i := b.Instance()
	remote, e := h.fetch(ctx, b, u.Target)
	if e != nil {
		return r, id, marked, e
	}
	r.Remote = string(remote.Value.Bytes())
	r.RemoteRevision = remote.Revision
	r.Scope = i.Scope
	r.User = i.User
	r.Production, _ = p.Production(append(answers, p.InstanceInfo{Instance: i}), i.Origin)
	r.UpdateSet = i.UpdateSet
	settings, _, e := h.settings()
	if e != nil {
		return r, id, marked, e
	}
	// Another text stays known, however this check ends.
	f, e := h.store.See(j.Projection, remote.Value, remote.Revision)
	if e != nil {
		return r, id, marked, e
	}
	fail := func(bad bool, reason string) {
		if bad {
			r.Preconditions = append(r.Preconditions, reason)
		}
	}
	fail(!settings.Push[i.Origin].Enabled, "push_disabled")
	// NowSync treats the instance as production. Only the statement of the user for exactly
	// this instance outweighs that, in a client that shows it.
	if at := settings.NotProduction[i.Origin]; at != "" && r.Production && showsMark(m) {
		marked = at
		date := at.Date()
		r.NotProductionSince = &date
	}
	// What is sent must rely on the same statement as its review, or like that one on none.
	fail((r.Production || old.Production) && marked == "" || commit && marked != old.Marked, "production")
	desc, ok := d.Describe(u.Target.QueueKey().Table, u.Target.Field())
	fail(!ok || !desc.Writable, "field_read_only")
	fail(!h.writable(b), "provider_read_only")
	fail(id.Principal != u.Identity.Principal || f.Principal != id.Principal || remote.Identity != id || commit && id.Generation != u.Identity.Generation || old.Job.User != nil && *old.Job.User != i.User, "identity_changed")
	// The browser gives no scope with a set whose application it could not read. The last check would refuse that set.
	fail(i.Scope == nil && i.UpdateSet == nil || remote.ScopeID == "", "scope_unknown")
	fail(i.Scope == nil && i.UpdateSet != nil, "set_scope_unknown")
	fail(i.Scope != nil && remote.ScopeID != "" && remote.ScopeID != id.Scope || commit && old.Job.Scope != nil && !reflect.DeepEqual(old.Job.Scope, i.Scope), "wrong_scope")
	fail(i.UpdateSet == nil, "set_unknown")
	// A review shows the current set, so it only has to be the same after the approval.
	fail(commit && old.Job.UpdateSet != nil && !reflect.DeepEqual(old.Job.UpdateSet, i.UpdateSet), "set_changed")
	if s := i.UpdateSet; s != nil {
		fail(strings.ToLower(strings.ReplaceAll(s.State, "_", " ")) != "in progress", "set_closed")
		// The default set can have any name. Without an answer it could be this one.
		isDefault := strings.EqualFold(strings.TrimSpace(s.Name), "Default") || s.IsDefault != nil && *s.IsDefault
		fail(isDefault, "default_set")
		fail(!isDefault && s.IsDefault == nil, "default_set_unknown")
	}
	// Only a review can take a newer revision. What is sent must match its review exactly.
	switch {
	case !f.Consistent(remote.Value, remote.Revision):
		fail(true, "stale_base")
	case !commit && showsMove(m) && moved(u, f, remote):
		r.RecordMoved = &p.RecordMoved{FromRevision: u.Base, UpdatedOn: optional(remote.UpdatedOn), UpdatedBy: optional(remote.UpdatedBy)}
	case remote.Revision != u.Base || remote.Value != u.Before || f.Base != u.Before || f.Revision != u.Base:
		fail(true, "stale_base")
	case f.Delivery != store.Idle:
		// Nothing has changed, but the text of an earlier push can still arrive and
		// replace this one. First its job has to end, then the user has to decide.
		busy, e := h.store.Unresolved(u.Target)
		if e != nil {
			return r, id, marked, e
		}
		fail(busy, "unresolved_push")
		fail(!busy, "stale_base")
	}
	fail(u.Value == remote.Value, "no_change")
	u.Identity = id
	fail(!browser.Fits(u), "too_large")
	// The file first: a job without its file would be out of date, the reverse is not.
	if len(r.Preconditions) == 0 && r.RecordMoved != nil && f.Revision != remote.Revision {
		if e = h.store.Forward(f, remote.Revision); e == store.ErrMoved {
			r.RecordMoved = nil
			fail(true, "stale_base")
			e = nil
		}
	}
	return r, id, marked, e
}

// stopped looks at everything that the user can still change or that runs out, right
// before the update goes to the browser. It names what stops the push, or nothing.
// A browser that registered after the others were asked counts with what it registered.
func (h *hub) stopped(m *member, a editData, b *browser.Provider, asked []registration) d.Outcome {
	if !a.current(h.now()) {
		return "approval_expired"
	}
	settings, _, e := h.settings()
	switch {
	case e != nil:
		return problem(e)
	case !settings.Push[a.Job.Origin].Enabled:
		return "push_disabled"
	case a.Marked != "" && (settings.NotProduction[a.Job.Origin] != a.Marked || !showsMark(m)):
		return "production"
	case a.Marked == "" && slices.ContainsFunc(h.others(b), func(r registration) bool {
		return r.provider.Instance().Production && !slices.Contains(asked, r)
	}):
		return "production"
	}
	return ""
}
func stopEvent(problems []string) d.Event {
	if slices.Contains(problems, "stale_base") {
		return d.Mismatch
	}
	return d.Hold
}
func (h *hub) review(ctx context.Context, m *member, key string) (any, error) {
	j, release, e := h.locked(ctx, key)
	if e != nil {
		return nil, e
	}
	defer release()
	a := details(j)
	a.Approval = ""
	if _, e = d.Transition(j.State, d.Check); e != nil {
		return nil, d.Outcome("wrong_state")
	}
	b, e := h.provider(m, a.Job.Origin, j.Update.Identity.Principal)
	if e != nil {
		return nil, e
	}
	if e = h.move(&j, a, d.Check); e != nil {
		return nil, e
	}
	r, id, marked, e := h.check(ctx, m, b, h.others(b), j, false)
	if e != nil {
		return nil, errors.Join(e, h.move(&j, a, d.Hold))
	}
	a.Job.Problems = r.Preconditions
	event := stopEvent(r.Preconditions)
	if len(r.Preconditions) == 0 {
		if r.RecordMoved != nil {
			j.Update.Base = r.RemoteRevision
		}
		event = d.ChecksPassed
		a.Approval = rand.Text()
		a.Expires = h.now().Add(approval)
		expires := a.Expires.UTC().Format(time.RFC3339)
		r.ReviewID = &a.Approval
		r.ExpiresAt = &expires
		j.Update.Identity = id
		a.Job.User = &r.User
		a.Job.Scope = r.Scope
		a.Job.UpdateSet = r.UpdateSet
		a.Marked = marked
	}
	if e = h.move(&j, a, event); e != nil {
		return nil, e
	}
	r.Job = details(j).Job
	return r, nil
}

func (h *hub) finish(j *store.Job, a editData, event d.Event, problems ...string) (any, error) {
	a.Job.Problems = problems
	if e := h.move(j, a, event); e != nil {
		return nil, e
	}
	return details(*j).Job, nil
}
func (h *hub) commit(ctx context.Context, m *member, q p.EditCommitParams) (any, error) {
	j, release, e := h.locked(ctx, q.JobID)
	if e != nil {
		return nil, e
	}
	defer release()
	a := details(j)
	if j.State != d.AwaitingApproval {
		return nil, d.Outcome("wrong_state")
	}
	if a.Approval != q.ReviewID {
		return nil, d.ApprovalExpired
	}
	a.Approval = ""
	if !a.current(h.now()) {
		return h.finish(&j, a, d.Hold, "approval_expired")
	}
	b, e := h.provider(m, a.Job.Origin, j.Update.Identity.Principal)
	if e != nil {
		return h.finish(&j, a, d.Hold, string(problem(e)))
	}
	if !h.writable(b) {
		return h.finish(&j, a, d.Hold, "provider_read_only")
	}
	if e = h.move(&j, a, d.Approve); e != nil {
		return nil, e
	}
	read, cancel := context.WithTimeout(ctx, h.wait.read)
	defer cancel()
	entries, e := b.Baseline(read, j.Update)
	if e != nil {
		return h.finish(&j, a, d.Hold, "capture_unknown")
	}
	asked := h.others(b)
	r, _, marked, e := h.check(ctx, m, b, asked, j, true)
	if e != nil {
		return h.finish(&j, a, d.Hold, string(problem(e)))
	}
	if len(r.Preconditions) > 0 {
		return h.finish(&j, a, stopEvent(r.Preconditions), r.Preconditions...)
	}
	if ctx.Err() != nil {
		return h.finish(&j, a, d.Hold, "approval_expired")
	}
	if why := h.stopped(m, a, b, asked); why != "" {
		return h.finish(&j, a, d.Hold, string(why))
	}
	j.Update.Entries = entries
	a.Settled = h.now().Add(settling)
	raw, e := json.Marshal(a)
	if e != nil {
		return nil, e
	}
	send, stop := context.WithTimeout(ctx, h.wait.read)
	defer stop()
	var confirmed string
	update := b.GuardedUpdate
	if marked != "" {
		update = b.UpdateMarked
	}
	sent, e := h.store.DispatchEdit(j, raw, func(u d.Update) error {
		if dispatched, err := h.store.Job(j.ID); err == nil {
			h.changed(dispatched)
		}
		// This is the last moment. After the handoff nothing calls the update back.
		if why := h.stopped(m, a, b, asked); why != "" {
			return d.NotSent{Reason: why}
		}
		revision, err := update(send, u)
		confirmed = revision
		return err
	})
	if e == store.ErrBusy {
		return h.finish(&j, a, d.Hold, "unresolved_push")
	}
	if sent.State != d.Dispatching {
		return nil, e
	}
	j = sent
	if e == d.DeliveryUnknown {
		return h.unknown(&j, a)
	}
	// It ends like a refusal and not as held: a dispatched job is never sent again.
	var never d.NotSent
	if errors.As(e, &never) {
		return h.finish(&j, a, d.Refused, "not_sent", string(never.Reason))
	}
	if e != nil {
		return h.finish(&j, a, d.Refused, "update_rejected")
	}
	// The instance has answered, so it has nothing left to do.
	a.Settled = h.now()
	a.Confirmed = confirmed
	if e = h.move(&j, a, d.Acknowledged); e != nil {
		return nil, e
	}
	return h.verify(ctx, []*browser.Provider{b}, &j, a)
}
func problem(e error) d.Outcome {
	var o d.Outcome
	if errors.As(e, &o) {
		return o
	}
	return d.FieldUnavailable
}
func (h *hub) unknown(j *store.Job, a editData) (any, error) {
	unknown := "unknown"
	a.Job.Value = &unknown
	a.Job.Capture = &unknown
	return h.finish(j, a, d.Uncertain, "delivery_unknown")
}
func (h *hub) verify(ctx context.Context, from []*browser.Provider, j *store.Job, a editData) (any, error) {
	u := j.Update
	settled := !h.now().Before(a.Settled) // before the read, which can be slow
	o, _, err := readFrom(from, func(b *browser.Provider) (d.Observation, error) {
		read, cancel := context.WithTimeout(ctx, 2*h.wait.read)
		defer cancel()
		return b.Reconcile(read, u)
	})
	// A replica or a cache can still have the record as it was before the confirmed update.
	if d.Older(o.Field.Revision, a.Confirmed) {
		return h.unknown(j, a)
	}
	evidence := o.Evidence(u)
	if evidence.Value == d.NotChecked {
		return h.unknown(j, a)
	}
	f, e := h.store.ProjectionByID(j.Projection)
	if e == nil {
		_, e = h.store.See(f.ID, o.Field.Value, o.Field.Revision)
	}
	if e == nil && (evidence.Value == d.Matched || a.Confirmed != "") {
		e = h.store.Arrive(f.ID)
	}
	if e != nil {
		return nil, e
	}
	// Until then the text can still come, whatever the record has now. Another revision or
	// another text is only the work of somebody else.
	if evidence.Value != d.Matched && !settled {
		return h.unknown(j, a)
	}
	value := map[d.Proof]string{d.Matched: "matched", d.Different: "mismatch", d.Unsaved: "not_saved"}[evidence.Value]
	capture := map[d.Proof]string{d.Proven: "proven", d.NotProven: "not_proven", d.NotChecked: "unknown"}[evidence.Capture]
	a.Job.Value = &value
	a.Job.Capture = &capture
	a.Job.Revision = &o.Field.Revision
	event := o.Event(u)
	var problems []string
	// Without an answer the instance may have refused the update, so that advice stays.
	if evidence.Value == d.Unsaved && a.Confirmed == "" {
		problems = append(problems, "delivery_unknown")
	}
	if err != nil {
		event = d.Uncertain
	}
	if evidence.Overlap || value == "mismatch" {
		problems = append(problems, "overlap_possible")
	}
	if capture != "proven" {
		problems = append(problems, "capture_unknown")
	}
	if evidence.Value == d.Different {
		if e := h.store.Remember(j.Projection, j.ID, "server", o.Field.Revision, o.Field.Value); e != nil {
			return nil, e
		}
	}
	if event == d.ValueAndCaptureProven {
		// Before this read another text may have been seen. That one stays a conflict.
		seen := f.Next != f.Base && !f.Consistent(u.Value, o.Field.Revision)
		if local, state, e := h.files.Local(f); e == nil && state != workspace.Missing && local == u.Value && f.Revision == u.Base && f.Base == u.Before && f.Principal == u.Identity.Principal && !seen {
			if e = h.store.Expect(f.ID, f.Name, f.Principal, o.Field.Revision, u.Value); e != nil {
				return nil, e
			}
			if e = h.store.Decide(f.ID, o.Field.Revision, u.Value); e != nil {
				return nil, e
			}
		}
	}
	return h.finish(j, a, event, problems...)
}

func (h *hub) reconcile(ctx context.Context, m *member, key string) (any, error) {
	j, release, e := h.locked(ctx, key)
	if e != nil {
		return nil, e
	}
	defer release()
	// A running push holds the lock. Without one, the queue failed before it could
	// record the result.
	abandoned := j.State == d.Dispatching || j.State == d.Verifying
	if j.State != d.Unknown && !abandoned {
		return nil, d.Outcome("wrong_state")
	}
	a := details(j)
	from, e := h.providers(m, a.Job.Origin, j.Update.Identity.Principal)
	if e != nil {
		return nil, e
	}
	// An earlier version did not store the time, but it was before the last change.
	if a.Settled.IsZero() {
		a.Settled = time.Unix(j.Updated, 0).Add(settling)
	}
	// The clock was set back. Do not block the record until it catches up.
	if limit := h.now().Add(settling); a.Settled.After(limit) {
		a.Settled = limit
	}
	if abandoned {
		if e = h.move(&j, a, d.Uncertain); e != nil {
			return nil, e
		}
	}
	if e = h.move(&j, a, d.Reconcile); e != nil {
		return nil, e
	}
	return h.verify(ctx, from, &j, a)
}

// abandon ends an unknown job because the user says so. What happened to its text stays
// unknown, and the next push of the record compares with the instance as always.
func (h *hub) abandon(ctx context.Context, key string) (any, error) {
	j, release, e := h.locked(ctx, key)
	if e != nil {
		return nil, e
	}
	defer release()
	a := details(j)
	switch j.State {
	case d.Dispatching, d.Verifying: // without a running push, which holds the lock
		if e = h.move(&j, a, d.Uncertain); e != nil {
			return nil, e
		}
	case d.Unknown:
	default:
		return nil, d.Outcome("wrong_state")
	}
	unknown := "unknown"
	if a.Job.Value == nil {
		a.Job.Value = &unknown
	}
	if a.Job.Capture == nil {
		a.Job.Capture = &unknown
	}
	if len(a.Job.Problems) == 0 {
		a.Job.Problems = []string{"delivery_unknown"}
	}
	return h.finish(&j, a, d.Abandon, a.Job.Problems...)
}

// cancelEdit ends a job that was never sent. A job that holds the only copy of its
// text is held instead, until the user exports or discards it.
func (h *hub) cancelEdit(ctx context.Context, key string) (any, error) {
	j, release, e := h.locked(ctx, key)
	if e != nil {
		return nil, e
	}
	defer release()
	a := details(j)
	// Only reading back after an update fills in the value.
	if _, e = d.Transition(j.State, d.Withdraw); e != nil || a.Job.Value != nil {
		return nil, d.Outcome("wrong_state")
	}
	// A missing projection or unreadable file cannot prove a second copy.
	inFile := false
	if f, err := h.store.ProjectionByID(j.Projection); err == nil {
		local, state, err := h.files.Local(f)
		inFile = err == nil && state != workspace.Missing && local == j.Update.Value
	}
	ended, e := h.store.Withdraw(j, inFile)
	if e == nil {
		h.changed(ended)
		return details(ended).Job, nil
	}
	if e != store.ErrOnlyCopy {
		return nil, e
	}
	if j.State == d.Held {
		return a.Job, nil
	}
	a.Approval = ""
	return h.finish(&j, a, d.Cancel)
}
func (h *hub) listJobs() (any, error) {
	list, e := h.store.Jobs()
	if e != nil {
		return nil, e
	}
	result := p.JobListResult{Jobs: []p.Job{}}
	for _, s := range list {
		j, e := h.store.Job(s.ID)
		if e != nil {
			return nil, e
		}
		result.Jobs = append(result.Jobs, details(j).Job)
	}
	return result, nil
}

// A reply is optional. The cursor lets a reconnecting editor fill any gap.
func (h *hub) changed(j store.Job) {
	h.mu.Lock()
	members := slices.Clone(h.members)
	h.mu.Unlock()
	for _, m := range members {
		if !slices.Contains(m.enabled, p.Capability{Name: "job.changed", Version: 1}) {
			continue
		}
		cursor, e := h.store.Cursor(j.ID, j.Version)
		if e != nil {
			return
		}
		id := p.ID(strconv.Quote("change" + strconv.FormatUint(uint64(cursor), 10)))
		wire, e := json.Marshal(p.JobChangedRequest{JSONRPC: "2.0", Method: "job.changed", ID: &id, Params: p.JobChangedParams{Cursor: cursor, Job: details(j).Job}})
		if e == nil {
			m.write(wire)
		}
	}
}

func (h *hub) history(path, key string) (any, error) {
	f, e := h.files.Resolve(path)
	if e != nil {
		return nil, e
	}
	if key != "" {
		id, e := jobID(key)
		if e != nil {
			return nil, errParams
		}
		text, e := h.store.HistoryText(f.ID, id)
		return p.HistoryReadResult{Text: text}, e
	}
	entries, e := h.store.History(f.ID)
	result := p.HistoryListResult{Entries: []p.HistoryEntry{}}
	for _, v := range entries {
		result.Entries = append(result.Entries, historyEntry(v))
	}
	return result, e
}

func historyEntry(v store.History) p.HistoryEntry {
	entry := p.HistoryEntry{ID: strconv.FormatInt(v.ID, 10), Source: v.Source, Revision: v.Revision, SavedAt: stamp(v.Saved)}
	if v.Job != 0 {
		id := strconv.FormatInt(v.Job, 10)
		entry.JobID = &id
	}
	return entry
}
