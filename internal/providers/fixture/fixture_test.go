package fixture

import (
	"context"
	"slices"
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
	"github.com/sainishwanth/NowSync/internal/providers/providertest"
)

var target, _ = domain.NewTarget("https://acmedev.service-now.com", "sys_script_include", "11111111111111111111111111111111", "script")
var identity = domain.Identity{Principal: "dev", Generation: "1", Scope: "global", UpdateSet: "work"}
var initial = domain.Field{Target: target, Identity: identity, Revision: "1", Access: domain.Present}

func setup(f domain.Field, steps ...Step) *Provider {
	n := 0
	return New(f, func() int64 { return 42 }, func() int { n++; return n }, steps...)
}

func TestScript(t *testing.T) {
	p := setup(initial, Step{Describe, None})
	if p.Done() == nil {
		t.Fatal("unused")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, e := p.Describe(ctx); e != context.Canceled {
		t.Fatal("cancellation")
	}
	if i, e := p.Describe(t.Context()); i != identity || e != nil || p.Done() != nil {
		t.Fatal("describe")
	}
	if _, e := p.Describe(t.Context()); e != Unexpected || p.Done() == nil {
		t.Fatal("extra")
	}
	if !slices.Equal(p.Trace(), []Entry{{1, 42, Describe, Canceled}, {2, 42, Describe, OK}, {3, 42, Describe, Unexpected}}) {
		t.Fatal("trace")
	}
}

func TestRead(t *testing.T) {
	for _, a := range []domain.Access{domain.Present, domain.Missing, domain.Denied, domain.Hidden} {
		field := initial
		field.Access = a
		if a != domain.Present {
			field.Value = domain.Freeze([]byte("private"))
		}
		p := setup(field, Step{Read, None})
		got, e := p.Read(t.Context(), target)
		if e != nil || got.Access != a || got.Value != initial.Value || got.Revision != "1" || p.Done() != nil {
			t.Error("read", a)
		}
	}
	p := setup(initial, Step{Read, Deny})
	got, e := p.Read(t.Context(), target)
	if e != nil || got.Access != domain.Denied || p.Done() != nil {
		t.Fatal("read denial")
	}
}

func TestConformance(t *testing.T) {
	p := setup(initial, Step{Describe, None}, Step{Read, None}, Step{Capture, None}, Step{Update, None}, Step{Read, None}, Step{Capture, None}, Step{Reconcile, None}, Step{Update, None}, Step{Read, None})
	providertest.Run(t, p, target, "op")
	if err := p.Done(); err != nil {
		t.Fatal(err)
	}
}

var edit = domain.Update{Target: target, Identity: identity, Base: "1", Operation: "op", Value: domain.Freeze([]byte("// 雪\r\n"))}

func TestGuards(t *testing.T) {
	for _, tc := range []struct {
		modify func(*domain.Update)
		want   domain.Outcome
	}{
		{func(u *domain.Update) { u.Base = "" }, domain.InvalidUpdate},
		{func(u *domain.Update) { u.Target = domain.Target{} }, domain.InvalidUpdate},
		{func(u *domain.Update) { u.Identity.Principal = "other" }, domain.IdentityChanged},
		{func(u *domain.Update) { u.Identity.Scope = "other" }, domain.WrongScope},
		{func(u *domain.Update) { u.Identity.UpdateSet = "other" }, domain.SetChanged},
		{func(u *domain.Update) { u.Value = initial.Value }, domain.NoChange},
	} {
		p := setup(initial, Step{Update, None}, Step{Read, None}, Step{Capture, None})
		u := edit
		tc.modify(&u)
		if _, err := p.GuardedUpdate(t.Context(), u); err != tc.want {
			t.Error("expected", tc.want, "got", err)
		}
		if got, e := p.Read(t.Context(), target); e != nil || got != initial {
			t.Error("refusal changed field")
		}
		if _, e := p.Capture(t.Context(), edit); e != domain.CaptureUnknown || p.Done() != nil {
			t.Error("false proof")
		}
	}
}

func TestDelivery(t *testing.T) {
	for _, tc := range []struct {
		fault Fault
		err   error
		event domain.Event
		value domain.Snapshot
	}{
		{LostBefore, domain.DeliveryUnknown, domain.NotSaved, initial.Value},
		{LostAfter, domain.DeliveryUnknown, domain.ValueAndCaptureProven, edit.Value},
		{Normalize, nil, domain.Mismatch, domain.Freeze([]byte("// 雪\n"))},
		{Omit, nil, domain.NotSaved, initial.Value},
		{Unproven, nil, domain.ValuePresentCaptureUnknown, edit.Value},
	} {
		p := setup(initial, Step{Update, tc.fault}, Step{Reconcile, None}, Step{Read, None})
		if _, e := p.GuardedUpdate(t.Context(), edit); e != tc.err {
			t.Error("delivery", tc.fault)
		}
		o, e := p.Reconcile(t.Context(), edit)
		if e != nil || o.Event(edit) != tc.event || o.Field.Value != tc.value {
			t.Error("wrong evidence", tc.fault)
		}
		if got, e := p.Read(t.Context(), target); e != nil || got != o.Field || p.Done() != nil {
			t.Error("readback", tc.fault)
		}
	}
}

func TestInterveningChange(t *testing.T) {
	for fault, want := range map[Fault]domain.Outcome{SwitchSet: domain.SetChanged, SwitchIdentity: domain.IdentityChanged, ConcurrentEdit: domain.StaleBase, Unsupported: domain.UnsupportedGuard} {
		p := setup(initial, Step{Update, fault}, Step{Read, None})
		if _, err := p.GuardedUpdate(t.Context(), edit); err != want {
			t.Error("expected", want, "got", err)
		}
		got, e := p.Read(t.Context(), target)
		if e != nil || got.Value == edit.Value || p.Done() != nil {
			t.Error("unsafe update")
		}
		if fault == ConcurrentEdit && (got.Revision == edit.Base || got.Value == initial.Value) || fault == SwitchSet && got.Identity.UpdateSet == identity.UpdateSet || fault == SwitchIdentity && got.Identity.Principal == identity.Principal {
			t.Error("change not persisted")
		}
	}
}

func TestUnavailable(t *testing.T) {
	field := initial
	field.Access = domain.Hidden
	field.Value = edit.Value
	p := setup(field, Step{Update, None}, Step{Reconcile, None}, Step{Capture, None})
	if _, e := p.GuardedUpdate(t.Context(), edit); e != domain.FieldUnavailable {
		t.Error("hidden write")
	}
	if o, e := p.Reconcile(t.Context(), edit); e != domain.FieldUnavailable || o != (domain.Observation{}) {
		t.Error("hidden readback")
	}
	if _, e := p.Capture(t.Context(), domain.Update{}); e != domain.InvalidUpdate {
		t.Error("empty request matched empty proof")
	}
}

func TestConcurrentGuard(t *testing.T) {
	p := setup(initial, Step{Update, None}, Step{Update, None})
	results := make(chan error, 2)
	for _, op := range []string{"one", "two"} {
		go func() {
			u := edit
			u.Operation = op
			_, err := p.GuardedUpdate(t.Context(), u)
			results <- err
			p.Trace()
		}()
	}
	a, b := <-results, <-results
	if !(a == nil && b == domain.StaleBase || b == nil && a == domain.StaleBase) || p.Done() != nil {
		t.Fatal("expected one winner")
	}
	trace := p.Trace()
	if len(trace) != 2 || trace[0].Outcome != OK || trace[1].Outcome != domain.StaleBase {
		t.Fatal("trace order")
	}
}

func TestReconcileTrace(t *testing.T) {
	p := setup(initial, Step{Update, Unproven}, Step{Reconcile, None})
	if _, e := p.GuardedUpdate(t.Context(), edit); e != nil {
		t.Fatal("update")
	}
	if _, e := p.Reconcile(t.Context(), edit); e != nil {
		t.Fatal("reconcile")
	}
	if p.Trace()[1].Outcome != domain.CaptureUnknown {
		t.Fatal("trace hid uncertain capture")
	}
}

func TestEvidenceAfterIdentitySwitch(t *testing.T) {
	p := setup(initial, Step{Update, None}, Step{Update, SwitchIdentity}, Step{Capture, None}, Step{Reconcile, None})
	ctx := t.Context()
	for _, want := range []error{nil, domain.IdentityChanged} {
		if _, err := p.GuardedUpdate(ctx, edit); err != want {
			t.Fatal("switch")
		}
	}
	if _, err := p.Capture(ctx, edit); err != domain.IdentityChanged {
		t.Error("capture crossed identities")
	}
	if _, err := p.Reconcile(ctx, edit); err != domain.IdentityChanged {
		t.Error("readback crossed identities")
	}
}
