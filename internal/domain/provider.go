package domain

import "context"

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
)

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
	Value           Snapshot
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
	Field   Field
	Capture Capture
}

func (o Observation) Event(u Update) Event {
	f := o.Field
	if !u.Valid() || f.Target != u.Target || f.Identity != u.Identity || f.Access != Present || f.Revision == "" {
		return Uncertain
	}
	if f.Value != u.Value {
		return Mismatch
	}
	if f.Revision == u.Base || o.Capture != (Capture{u, f.Revision}) {
		return ValuePresentCaptureUnknown
	}
	return ValueAndCaptureProven
}

type Provider interface {
	Describe(context.Context) (Identity, error)
	Read(context.Context, Target) (Field, error)
	Capture(context.Context, Update) (Capture, error)
	GuardedUpdate(context.Context, Update) error
	// Reconcile only observes field and capture evidence, even after ambiguous delivery.
	Reconcile(context.Context, Update) (Observation, error)
}
