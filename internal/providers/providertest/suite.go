// Package providertest exercises providers against an isolated writable field.
package providertest

import (
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
)

// Run requires a present empty field and a fresh operation ID.
func Run(t *testing.T, p domain.Provider, target domain.Target, operation string) {
	t.Helper()
	ctx := t.Context()
	id, err := p.Describe(ctx)
	if err != nil {
		t.Fatal("describe failed")
	}
	base, err := p.Read(ctx, target)
	if err != nil || base.Target != target || base.Identity != id || base.Revision == "" || base.Access != domain.Present || base.Value != (domain.Snapshot{}) {
		t.Fatal("invalid baseline")
	}
	u := domain.Update{Target: target, Identity: id, Operation: operation, Base: base.Revision, Value: domain.Freeze([]byte("// 雪\r\n// end"))}
	if _, err := p.Capture(ctx, u); err != domain.CaptureUnknown {
		t.Fatal("unexpected prior proof")
	}
	confirmed, err := p.GuardedUpdate(ctx, u)
	if err != nil {
		t.Fatal("guarded update failed")
	}
	read, err := p.Read(ctx, target)
	if err != nil || read.Value != u.Value || read.Revision == base.Revision || read.Revision != confirmed {
		t.Fatal("readback failed")
	}
	proof, err := p.Capture(ctx, u)
	if err != nil || proof.Update != u || proof.Revision != read.Revision {
		t.Fatal("wrong capture")
	}
	observed, err := p.Reconcile(ctx, u)
	if err != nil || observed.Field != read || observed.Capture != proof || observed.Event(u) != domain.ValueAndCaptureProven {
		t.Fatal("reconciliation failed")
	}
	stale := u
	stale.Operation += "-stale"
	stale.Value = base.Value
	if _, err := p.GuardedUpdate(ctx, stale); err != domain.StaleBase {
		t.Fatal("stale update not refused")
	}
	if after, err := p.Read(ctx, target); err != nil || after != read {
		t.Fatal("stale update changed record")
	}
}
