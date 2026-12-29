package domain

import (
	"context"
	"strconv"
)

type Outcome string

func (o Outcome) Error() string { return string(o) }

const (
	StaleBase        Outcome = "stale_base"
	WrongScope       Outcome = "wrong_scope"
	UnsupportedGuard Outcome = "unsupported_guard"
	IdentityChanged  Outcome = "identity_changed"
	ApprovalExpired  Outcome = "approval_expired"
	CaptureUnknown   Outcome = "capture_unknown"
	DeliveryUnknown  Outcome = "delivery_unknown"
	SetChanged       Outcome = "set_changed"
	FieldUnavailable Outcome = "field_unavailable"
	InvalidUpdate    Outcome = "invalid_update"
	NoChange         Outcome = "no_change"

	ProviderUnavailable  Outcome = "provider_unavailable"
	ProviderDisconnected Outcome = "provider_disconnected"
	AccountAmbiguous     Outcome = "account_ambiguous"
	NotSignedIn          Outcome = "not_signed_in"
	TabUnavailable       Outcome = "tab_unavailable"
	InstanceUnavailable  Outcome = "instance_unavailable"
	Timeout              Outcome = "timeout"
	TooLarge             Outcome = "too_large"
	InvalidReply         Outcome = "invalid_reply"
	Busy                 Outcome = "busy"
	UnsupportedField     Outcome = "unsupported_field"
	NotInWorkspace       Outcome = "not_in_workspace"
	FileUnavailable      Outcome = "file_unavailable"
	InvalidConfig        Outcome = "invalid_config"
	ScopeNotFound        Outcome = "scope_not_found"
	ProviderOutdated     Outcome = "provider_outdated"
	SetUnknown           Outcome = "set_unknown"
	ListChanged          Outcome = "list_changed"
)

// NotSent is the error of an update that certainly never reached the instance.
type NotSent struct{ Reason Outcome }

func (NotSent) Error() string { return "not_sent" }

type Access uint8

const (
	Present Access = iota + 1
	Missing
	Hidden
	Denied
)

type Identity struct{ Principal, Domain, Generation, Scope, UpdateSet string }

type Field struct {
	Target   Target
	Identity Identity
	Access   Access
	Value    Snapshot
	Revision string
}

type Update struct {
	Target          Target
	Identity        Identity
	Base, Operation string
	Before          Snapshot // the text at revision Base
	Value           Snapshot
	Entries         string // the record's update set entries before the push, in the provider's notation
}

func (u Update) Valid() bool {
	i := u.Identity
	return u.Target != (Target{}) && u.Base != "" && u.Operation != "" && i.Principal != "" && i.Generation != "" && i.Scope != "" && i.UpdateSet != ""
}

type Capture struct {
	Update   Update
	Revision string
}

type Observation struct {
	Field       Field
	Capture     Capture // empty unless the entry was changed since the push
	CaptureRead bool    // whether the update set could be read at all
}

type Proof uint8

const (
	NotChecked Proof = iota
	Matched
	Different
	Unsaved
	Proven
	NotProven
)

// Evidence keeps apart what is known about the text and about its capture.
type Evidence struct {
	Value, Capture Proof
	Overlap        bool // the revision tells of another edit
}

// Evidence compares only the account, not the whole identity: reading back works
// through another connection and while the user already works in another set.
func (o Observation) Evidence(u Update) Evidence {
	f := o.Field
	if !u.Valid() || f.Target != u.Target || f.Identity.Principal != u.Identity.Principal || f.Access != Present || f.Revision == "" {
		return Evidence{}
	}
	e := Evidence{Value: Different, Overlap: !follows(u.Base, f.Revision)}
	if f.Value == u.Value {
		e.Value = Matched
	} else if f.Value == u.Before && f.Revision == u.Base {
		e.Value, e.Overlap = Unsaved, false
	}
	if o.CaptureRead {
		e.Capture = NotProven
		// With two edits the entry could belong to the other one.
		if !e.Overlap && o.Capture == (Capture{u, f.Revision}) {
			e.Capture = Proven
		}
	}
	return e
}

func follows(base, revision string) bool {
	a, err := strconv.ParseUint(base, 10, 64)
	b, e := strconv.ParseUint(revision, 10, 64)
	return err == nil && e == nil && b == a+1
}

// Older tells that a record had revision before it had the other one.
func Older(revision, than string) bool {
	a, err := strconv.ParseUint(revision, 10, 64)
	b, e := strconv.ParseUint(than, 10, 64)
	return err == nil && e == nil && a < b
}

func (o Observation) Event(u Update) Event {
	e := o.Evidence(u)
	switch {
	case e.Value == Different:
		return Mismatch
	case e.Value == Unsaved:
		return NotSaved
	case e.Value != Matched:
		return Uncertain
	case e.Capture == Proven:
		return ValueAndCaptureProven
	case e.Capture == NotProven:
		return ValuePresentCaptureMissing
	}
	return ValuePresentCaptureUnknown
}

type Provider interface {
	Describe(context.Context) (Identity, error)
	Read(context.Context, Target) (Field, error)
	Capture(context.Context, Update) (Capture, error)
	// GuardedUpdate returns the revision with which the instance confirmed the update.
	GuardedUpdate(context.Context, Update) (revision string, err error)
	// Reconcile only observes field and capture evidence, even after ambiguous delivery.
	Reconcile(context.Context, Update) (Observation, error)
}
