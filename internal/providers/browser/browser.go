// Package browser reads fields through a signed-in browser. The browser may
// disappear at any moment, and nothing it returns is taken on trust.
package browser

import (
	"context"
	"errors"
	"sync"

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
}

func New(peer Caller, connection string, i p.Instance) *Provider {
	return &Provider{peer: peer, connection: connection, instance: i}
}

// Instance is what the browser last said about its session.
func (b *Provider) Instance() p.Instance {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.instance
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
	b.mu.Unlock()
	return b.identity(now), nil
}

// Record adds what the workspace shows to the field itself.
type Record struct {
	domain.Field
	Name, Scope, UpdatedOn, UpdatedBy string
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
	}
	return r, nil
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
	}
	return nil, domain.InstanceUnavailable
}

func (b *Provider) GuardedUpdate(context.Context, domain.Update) error {
	return domain.UnsupportedGuard
}

func (b *Provider) Capture(context.Context, domain.Update) (domain.Capture, error) {
	return domain.Capture{}, domain.CaptureUnknown
}

func (b *Provider) Reconcile(context.Context, domain.Update) (domain.Observation, error) {
	return domain.Observation{}, domain.CaptureUnknown
}
