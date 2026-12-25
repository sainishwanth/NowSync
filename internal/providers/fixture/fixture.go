package fixture

import (
	"bytes"
	"context"
	"errors"
	"slices"
	"strconv"
	"sync"

	"github.com/sainishwanth/NowSync/internal/domain"
)

type Operation string

const (
	Describe  Operation = "describe"
	Read      Operation = "read"
	Update    Operation = "update"
	Capture   Operation = "capture"
	Reconcile Operation = "reconcile"
)

type Fault uint8

const (
	None Fault = iota
	Deny
	LostBefore
	LostAfter
	Normalize
	Omit
	Unproven
	SwitchSet
	SwitchIdentity
	ConcurrentEdit
	Unsupported
)

type Step struct {
	Operation Operation
	Fault     Fault
}

const (
	OK         domain.Outcome = "ok"
	Canceled   domain.Outcome = "canceled"
	Unexpected domain.Outcome = "unexpected_step"
)

type Entry struct {
	ID        int
	Time      int64
	Operation Operation
	Outcome   domain.Outcome
}

type Provider struct {
	mu     sync.Mutex
	field  domain.Field
	proof  domain.Capture
	clock  func() int64
	nextID func() int
	steps  []Step
	trace  []Entry
	failed bool
}

func New(field domain.Field, clock func() int64, nextID func() int, steps ...Step) *Provider {
	return &Provider{field: field, clock: clock, nextID: nextID, steps: slices.Clone(steps)}
}

func (p *Provider) Done() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.failed {
		return Unexpected
	}
	if len(p.steps) > 0 {
		return errors.New("unconsumed fixture steps")
	}
	return nil
}

func (p *Provider) Trace() []Entry {
	p.mu.Lock()
	defer p.mu.Unlock()
	return slices.Clone(p.trace)
}

func (p *Provider) run(ctx context.Context, op Operation, apply func(Fault) domain.Outcome) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	result := Unexpected
	defer func() { p.trace = append(p.trace, Entry{p.nextID(), p.clock(), op, result}) }()
	if err := ctx.Err(); err != nil {
		result = Canceled
		return err
	}
	if !p.failed && len(p.steps) > 0 && p.steps[0].Operation == op {
		fault := p.steps[0].Fault
		p.steps = p.steps[1:]
		result = apply(fault)
	}
	if result == Unexpected {
		p.failed = true
	}
	if op == Reconcile && (result == domain.CaptureUnknown || result == valueMismatch) {
		return nil
	}
	if result == OK || result == readDenied || result == hidden || result == missing {
		return nil
	}
	return result
}

func (p *Provider) Describe(ctx context.Context) (i domain.Identity, err error) {
	err = p.run(ctx, Describe, func(f Fault) domain.Outcome {
		if f != None {
			return Unexpected
		}
		i = p.field.Identity
		return OK
	})
	return
}

const (
	valueMismatch domain.Outcome = "value_mismatch"
	readDenied    domain.Outcome = "denied"
	hidden        domain.Outcome = "hidden"
	missing       domain.Outcome = "missing"
)

func (p *Provider) Read(ctx context.Context, t domain.Target) (field domain.Field, err error) {
	err = p.run(ctx, Read, func(f Fault) domain.Outcome {
		if f != None && f != Deny {
			return Unexpected
		}
		if t != p.field.Target || t == (domain.Target{}) {
			return domain.FieldUnavailable
		}
		field = p.field
		if f == Deny {
			field.Access = domain.Denied
		}
		if field.Access == domain.Present {
			return OK
		}
		field.Value = domain.Snapshot{}
		switch field.Access {
		case domain.Denied:
			return readDenied
		case domain.Hidden:
			return hidden
		case domain.Missing:
			return missing
		}
		return domain.FieldUnavailable
	})
	return
}

func (p *Provider) check(u domain.Update) domain.Outcome {
	if !u.Valid() || u.Target != p.field.Target {
		return domain.InvalidUpdate
	}
	if p.field.Access != domain.Present {
		return domain.FieldUnavailable
	}
	i := p.field.Identity
	if u.Identity.Scope != i.Scope {
		return domain.WrongScope
	}
	if u.Identity.UpdateSet != i.UpdateSet {
		return domain.SetChanged
	}
	if u.Identity != i {
		return domain.IdentityChanged
	}
	return OK
}

func (p *Provider) GuardedUpdate(ctx context.Context, u domain.Update) (revision string, err error) {
	err = p.run(ctx, Update, func(f Fault) domain.Outcome {
		switch f {
		case Unsupported:
			return domain.UnsupportedGuard
		case SwitchIdentity:
			p.field.Identity.Principal += "-other"
		case SwitchSet:
			p.field.Identity.UpdateSet += "-other"
		case ConcurrentEdit:
			n, _ := strconv.Atoi(p.field.Revision)
			p.field.Revision = strconv.Itoa(n + 1)
			p.field.Value = domain.Freeze(append(p.field.Value.Bytes(), []byte("// concurrent")...))
		case None, LostBefore, LostAfter, Omit, Normalize, Unproven:
		default:
			return Unexpected
		}
		if outcome := p.check(u); outcome != OK {
			return outcome
		}
		if u.Base != p.field.Revision {
			return domain.StaleBase
		}
		if u.Value == p.field.Value {
			return domain.NoChange
		}
		if f == LostBefore {
			return domain.DeliveryUnknown
		}
		if f == Omit {
			revision = p.field.Revision
			return OK
		}
		p.field.Value = u.Value
		if f == Normalize {
			p.field.Value = domain.Freeze(bytes.ReplaceAll(u.Value.Bytes(), []byte("\r\n"), []byte("\n")))
		}
		n, _ := strconv.Atoi(p.field.Revision)
		p.field.Revision = strconv.Itoa(n + 1)
		p.proof = domain.Capture{Update: u, Revision: p.field.Revision}
		if f == Unproven {
			p.proof = domain.Capture{}
		}
		if f == LostAfter {
			return domain.DeliveryUnknown
		}
		revision = p.field.Revision
		return OK
	})
	return
}

func (p *Provider) Capture(ctx context.Context, u domain.Update) (c domain.Capture, err error) {
	err = p.run(ctx, Capture, func(f Fault) domain.Outcome {
		if f != None {
			return Unexpected
		}
		if outcome := p.check(u); outcome != OK {
			return outcome
		}
		if p.proof.Update != u {
			return domain.CaptureUnknown
		}
		c = p.proof
		return OK
	})
	return
}

func (p *Provider) Reconcile(ctx context.Context, u domain.Update) (o domain.Observation, err error) {
	err = p.run(ctx, Reconcile, func(f Fault) domain.Outcome {
		if f != None {
			return Unexpected
		}
		if outcome := p.check(u); outcome != OK {
			return outcome
		}
		o.Field = p.field
		if p.proof.Update == u {
			o.CaptureRead = true
			o.Capture = p.proof
		}
		switch o.Event(u) {
		case domain.ValuePresentCaptureUnknown:
			return domain.CaptureUnknown
		case domain.Mismatch:
			return valueMismatch
		case domain.Uncertain:
			return domain.FieldUnavailable
		}
		return OK
	})
	return
}
