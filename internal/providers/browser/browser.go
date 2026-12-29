// Package browser reads fields through a signed-in browser. The browser may
// disappear at any moment, and nothing it returns is taken on trust.
package browser

import (
	"context"
	"encoding/json/v2"
	"errors"
	"math"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// Caller sends one request to the browser and returns the decoded reply.
type Caller interface {
	Call(ctx context.Context, method string, params any) (any, error)
}

type Provider struct {
	peer       Caller
	connection string
	mu         sync.Mutex
	instance   p.Instance
	observed   time.Time
}

// New stores the wall clock only, here and below: the monotonic one stops while
// the computer sleeps, and an old report would then look new.
func New(peer Caller, connection string, i p.Instance) *Provider {
	return &Provider{peer: peer, connection: connection, instance: i, observed: time.Now().Round(0)}
}

// Instance is what the browser last said about its session.
func (b *Provider) Instance() p.Instance {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.instance
}

// Observation returns one consistent snapshot without asking the browser.
func (b *Provider) Observation() (p.Instance, time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.instance, b.observed
}

// Connection is the name that this session has in the service.
func (b *Provider) Connection() string { return b.connection }

// Choose takes over another update set or scope of the same session. It reports
// false, and changes nothing, when i differs in anything else.
func (b *Provider) Choose(i p.Instance) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.instance.Origin != i.Origin || b.instance.User != i.User || b.instance.Production != i.Production {
		return false
	}
	b.instance = i
	b.observed = time.Now().Round(0)
	return true
}

func (b *Provider) identity(i p.Instance) domain.Identity {
	id := domain.Identity{Principal: i.User.ID, Generation: b.connection}
	if i.Scope != nil {
		id.Scope = i.Scope.ID
	}
	if i.UpdateSet != nil {
		id.UpdateSet = i.UpdateSet.ID
	}
	return id
}

func (b *Provider) Describe(ctx context.Context) (domain.Identity, error) {
	known := b.Instance()
	reply, err := b.call(ctx, "provider.identity", p.ProviderIdentityParams{Origin: known.Origin})
	if err != nil {
		return domain.Identity{}, err
	}
	now := reply.(*p.ProviderIdentityReply).Result
	if now.Origin != known.Origin {
		return domain.Identity{}, domain.InvalidReply
	}
	if now.User.ID != known.User.ID {
		return domain.Identity{}, domain.IdentityChanged
	}
	b.mu.Lock()
	b.instance = now
	b.observed = time.Now().Round(0)
	b.mu.Unlock()
	return b.identity(now), nil
}

// Record adds what the workspace shows to the field itself.
type Record struct {
	domain.Field
	Name, Scope, ScopeID, UpdatedOn, UpdatedBy string
}

func (b *Provider) Read(ctx context.Context, t domain.Target) (domain.Field, error) {
	r, err := b.Fetch(ctx, t)
	return r.Field, err
}

func (b *Provider) Fetch(ctx context.Context, t domain.Target) (Record, error) {
	want, instance := t.QueueKey(), b.Instance()
	if _, ok := domain.Describe(want.Table, t.Field()); !ok {
		return Record{}, domain.UnsupportedField
	}
	if want.Origin != instance.Origin {
		return Record{}, domain.ProviderUnavailable
	}
	reply, err := b.call(ctx, "provider.read", p.ProviderReadParams{Origin: want.Origin, Table: want.Table, RecordID: want.SysID, Fields: []string{t.Field()}})
	if err != nil {
		return Record{}, err
	}
	got := reply.(*p.ProviderReadReply).Result
	if got.Origin != want.Origin || got.Table != want.Table || got.RecordID != want.SysID || len(got.Fields) != 1 || got.Fields[0].Field != t.Field() {
		return Record{}, domain.InvalidReply
	}
	if got.UserID != instance.User.ID {
		return Record{}, domain.IdentityChanged
	}
	r := Record{Field: domain.Field{Target: t, Identity: b.identity(instance), Access: access[got.Fields[0].Access]}}
	text := got.Fields[0].Text
	if r.Access == domain.Present {
		if text == nil || got.Revision == nil {
			return Record{}, domain.InvalidReply
		}
		if len(*text) >= p.MaxFrame {
			return Record{}, domain.TooLarge
		}
		r.Value = domain.Freeze([]byte(*text))
	} else if text != nil {
		return Record{}, domain.InvalidReply
	}
	for to, from := range map[*string]*string{&r.Revision: got.Revision, &r.Name: got.Name, &r.UpdatedOn: got.UpdatedOn, &r.UpdatedBy: got.UpdatedBy} {
		if from != nil {
			*to = *from
		}
	}
	if got.Scope != nil {
		r.Scope = got.Scope.Name
		r.ScopeID = got.Scope.ID
	}
	return r, nil
}

// Scope asks which tables have records in one scope. Unless access is present,
// the result has no tables.
func (b *Provider) Scope(ctx context.Context, name string) (p.ProviderScopeResult, error) {
	instance := b.Instance()
	reply, err := b.call(ctx, "provider.scope", p.ProviderScopeParams{Origin: instance.Origin, Scope: name})
	if err != nil {
		return p.ProviderScopeResult{}, err
	}
	got := reply.(*p.ProviderScopeReply).Result
	seen := map[string]bool{}
	for _, t := range got.Tables {
		if seen[t.Table] {
			return p.ProviderScopeResult{}, domain.InvalidReply
		}
		seen[t.Table] = true
	}
	present := got.Access == "present"
	if got.Origin != instance.Origin || present && (got.Scope == nil || got.Scope.Name != name) || !present && len(got.Tables) != 0 {
		return p.ProviderScopeResult{}, domain.InvalidReply
	}
	if got.UserID != instance.User.ID {
		return p.ProviderScopeResult{}, domain.IdentityChanged
	}
	return got, nil
}

// List reads one page of record names. A page can be short before the end,
// because the instance leaves out records that the user may not see.
func (b *Provider) List(ctx context.Context, table, scopeID string, offset, limit uint32) (p.ProviderListResult, error) {
	instance := b.Instance()
	reply, err := b.call(ctx, "provider.list", p.ProviderListParams{Origin: instance.Origin, Table: table, ScopeID: scopeID, Offset: offset, Limit: limit})
	if err != nil {
		return p.ProviderListResult{}, err
	}
	got := reply.(*p.ProviderListReply).Result
	if got.Origin != instance.Origin || got.Table != table || got.ScopeID != scopeID || got.Offset != offset || len(got.Records) > int(limit) || got.Access != "present" && len(got.Records) != 0 {
		return p.ProviderListResult{}, domain.InvalidReply
	}
	if got.UserID != instance.User.ID {
		return p.ProviderListResult{}, domain.IdentityChanged
	}
	return got, nil
}

// Updates reads one page of the entries in an update set. Count includes entries
// that the user may not see; Entries does not.
func (b *Provider) Updates(ctx context.Context, setID string, offset, limit uint32) (p.ProviderUpdatesResult, error) {
	instance := b.Instance()
	reply, err := b.call(ctx, "provider.updates", p.ProviderUpdatesParams{Origin: instance.Origin, UpdateSetID: setID, Offset: offset, Limit: limit})
	if err != nil {
		return p.ProviderUpdatesResult{}, err
	}
	got := reply.(*p.ProviderUpdatesReply).Result
	if got.Origin != instance.Origin || got.UpdateSetID != setID || got.Offset != offset || len(got.Entries) > int(limit) || got.Access != "present" && len(got.Entries) != 0 {
		return p.ProviderUpdatesResult{}, domain.InvalidReply
	}
	for _, e := range got.Entries {
		if (e.Table == nil) != (e.RecordID == nil) {
			return p.ProviderUpdatesResult{}, domain.InvalidReply
		}
	}
	if got.UserID != instance.User.ID {
		return p.ProviderUpdatesResult{}, domain.IdentityChanged
	}
	return got, nil
}

// Find reads names only, under the account that registered this origin.
func (b *Provider) Find(ctx context.Context, text string) (p.ProviderFindResult, error) {
	i := b.Instance()
	reply, err := b.call(ctx, "provider.find", p.ProviderFindParams{Origin: i.Origin, Text: text})
	if err != nil {
		return p.ProviderFindResult{}, err
	}
	got := reply.(*p.ProviderFindReply).Result
	if got.Origin != i.Origin {
		return p.ProviderFindResult{}, domain.InvalidReply
	}
	if got.UserID != i.User.ID {
		return p.ProviderFindResult{}, domain.IdentityChanged
	}
	return got, nil
}

// ReviewPage reads one page of the entries in an update set with what a review shows.
// With names it reads the entries of other update sets in progress that have exactly
// these names. As in Updates, Count includes entries that the user may not see. It also
// includes OtherCase, the entries of this page whose name differs in case only.
func (b *Provider) ReviewPage(ctx context.Context, setID string, offset, limit uint32, names []string) (p.ProviderReviewPageResult, error) {
	instance := b.Instance()
	q := p.ProviderReviewPageParams{Origin: instance.Origin, UpdateSetID: setID, Offset: offset, Limit: limit}
	if names != nil {
		q.Names = &names
	}
	reply, err := b.call(ctx, "provider.reviewPage", q)
	if err != nil {
		return p.ProviderReviewPageResult{}, err
	}
	got := reply.(*p.ProviderReviewPageReply).Result
	if got.Origin != instance.Origin || got.UpdateSetID != setID || got.Offset != offset || len(got.Entries) > int(limit) || got.Access != "present" && len(got.Entries) != 0 ||
		got.UpdateSet != nil && got.UpdateSet.ID != setID || got.OtherCase != nil && (names == nil || uint64(*got.OtherCase)+uint64(len(got.Entries)) > uint64(limit)) {
		return p.ProviderReviewPageResult{}, domain.InvalidReply
	}
	for _, e := range got.Entries {
		if names == nil && e.UpdateSet != nil || names != nil && !matches(e, setID, names) {
			return p.ProviderReviewPageResult{}, domain.InvalidReply
		}
	}
	if got.UserID != instance.User.ID {
		return p.ProviderReviewPageResult{}, domain.IdentityChanged
	}
	return got, nil
}

func matches(e p.ReviewRow, setID string, names []string) bool {
	return e.Name != nil && slices.Contains(names, *e.Name) && e.UpdateSet != nil && e.UpdateSet.ID != setID && e.UpdateSet.State != nil && *e.UpdateSet.State == "in progress"
}

var access = map[p.Access]domain.Access{"present": domain.Present, "missing": domain.Missing, "hidden": domain.Hidden, "denied": domain.Denied}

// call passes on only the outcomes that a browser can know about.
func (b *Provider) call(ctx context.Context, method string, params any) (any, error) {
	reply, err := b.peer.Call(ctx, method, params)
	var refusal *p.Refusal
	if !errors.As(err, &refusal) {
		return reply, err
	}
	switch outcome := domain.Outcome(refusal.Data.Outcome); outcome {
	case domain.NotSignedIn, domain.TabUnavailable, domain.IdentityChanged, domain.Timeout, domain.TooLarge:
		return nil, outcome
	case "search_replaced":
		if method == "provider.find" {
			return nil, outcome
		}
	case "method_not_found":
		return nil, domain.ProviderOutdated
	}
	return nil, domain.InstanceUnavailable
}

const updateMethod = "provider.update"

func params(u domain.Update) p.ProviderUpdateParams {
	r := u.Target.QueueKey()
	return p.ProviderUpdateParams{Origin: r.Origin, Table: r.Table, RecordID: r.SysID, Field: u.Target.Field(), Text: string(u.Value.Bytes()), Revision: u.Base, OperationID: u.Operation, ScopeID: u.Identity.Scope, UserID: u.Identity.Principal, UpdateSetID: u.Identity.UpdateSet}
}

// Fits tells whether Chrome accepts the update from the native host. The longest
// possible request ID stands for the one that the update will get.
func Fits(u domain.Update) bool {
	wire, err := p.EncodeCall("s"+strconv.Itoa(math.MaxInt), updateMethod, params(u))
	return err == nil && len(wire) <= p.MaxNative
}

// undelivered tells an update that never left from one that may have arrived. The
// extension answers with these outcomes only before its PATCH: afterwards every
// failure is instance_unavailable (provider.ts, inTab). Everything else is unknown.
// This does not hold for extensions that could repeat a PATCH, but those do not
// report isDefault either, so nothing is ever sent to them.
func undelivered(err error) error {
	// Without a refusal from the other side these are limits of this process.
	if err == domain.Busy || err == domain.TooLarge {
		return domain.NotSent{Reason: err.(domain.Outcome)}
	}
	var f *p.Refusal
	if !errors.As(err, &f) {
		return domain.DeliveryUnknown
	}
	switch outcome := domain.Outcome(f.Data.Outcome); outcome {
	case "update_rejected":
		return domain.InvalidUpdate
	case domain.NotSignedIn, domain.TabUnavailable, domain.ProviderUnavailable, domain.UnsupportedField:
		return domain.NotSent{Reason: outcome}
	case domain.TooLarge: // the native host, or a read before the PATCH
		return domain.NotSent{Reason: outcome}
	// The service pushes this field, so an extension that only reads it is an older one.
	case "method_not_found", "invalid_params", "invalid_request", "field_read_only":
		return domain.NotSent{Reason: domain.ProviderOutdated}
	}
	return domain.DeliveryUnknown
}

func (b *Provider) GuardedUpdate(ctx context.Context, u domain.Update) (string, error) {
	return b.update(ctx, u, false)
}

// UpdateMarked is GuardedUpdate for an instance that may count as production. The
// caller has just checked that the user marked it as not production.
func (b *Provider) UpdateMarked(ctx context.Context, u domain.Update) (string, error) {
	return b.update(ctx, u, true)
}

func (b *Provider) update(ctx context.Context, u domain.Update, marked bool) (string, error) {
	i := b.Instance()
	r := u.Target.QueueKey()
	desc, ok := domain.Describe(r.Table, u.Target.Field())
	if !ok || !desc.Writable || !u.Valid() || u.Entries == "" || i.Production && !marked || i.Origin != r.Origin || b.identity(i) != u.Identity {
		return "", domain.UnsupportedGuard
	}
	reply, err := b.peer.Call(ctx, updateMethod, params(u))
	if err != nil {
		return "", undelivered(err)
	}
	got := reply.(*p.ProviderUpdateReply).Result
	if got.Origin != r.Origin || got.Table != r.Table || got.RecordID != r.SysID {
		return "", domain.DeliveryUnknown
	}
	return got.Revision, nil
}
func (b *Provider) entries(ctx context.Context, u domain.Update) (map[string]uint64, error) {
	r := u.Target.QueueKey()
	i := b.Instance()
	if !u.Valid() || r.Origin != i.Origin || i.User.ID != u.Identity.Principal {
		return nil, domain.CaptureUnknown
	}
	reply, err := b.call(ctx, "provider.capture", p.ProviderCaptureParams{Origin: r.Origin, Table: r.Table, RecordID: r.SysID, UpdateSetID: u.Identity.UpdateSet})
	if err != nil {
		return nil, err
	}
	got := reply.(*p.ProviderCaptureReply).Result
	if got.Origin != r.Origin || got.Table != r.Table || got.RecordID != r.SysID {
		return nil, domain.InvalidReply
	}
	entries := map[string]uint64{}
	for _, entry := range got.Entries {
		if entry.UpdateSetID != u.Identity.UpdateSet {
			continue
		}
		n, e := strconv.ParseUint(entry.Revision, 10, 64)
		_, duplicate := entries[entry.ID]
		if e != nil || duplicate {
			return nil, domain.InvalidReply
		}
		entries[entry.ID] = n
	}
	return entries, nil
}
func (b *Provider) Baseline(ctx context.Context, u domain.Update) (string, error) {
	entries, e := b.entries(ctx, u)
	if e != nil {
		return "", e
	}
	raw, e := json.Marshal(entries)
	return string(raw), e
}
func (b *Provider) Reconcile(ctx context.Context, u domain.Update) (domain.Observation, error) {
	var o domain.Observation
	if !u.Valid() {
		return o, domain.CaptureUnknown
	}
	field, e := b.Read(ctx, u.Target)
	if e != nil {
		return o, e
	}
	o.Field = field
	var before map[string]uint64
	if json.Unmarshal([]byte(u.Entries), &before) != nil || before == nil {
		return o, nil
	}
	after, e := b.entries(ctx, u)
	if e != nil {
		return o, e
	}
	o.CaptureRead = true
	for id, n := range after {
		if old, ok := before[id]; !ok || n > old {
			o.Capture = domain.Capture{Update: u, Revision: field.Revision}
			break
		}
	}
	return o, nil
}
func (b *Provider) Capture(ctx context.Context, u domain.Update) (domain.Capture, error) {
	o, e := b.Reconcile(ctx, u)
	if e != nil {
		return domain.Capture{}, e
	}
	if o.Evidence(u).Capture != domain.Proven {
		return domain.Capture{}, domain.CaptureUnknown
	}
	return o.Capture, nil
}
