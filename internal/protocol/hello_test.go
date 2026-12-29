package protocol

import (
	"errors"
	"slices"
	"testing"

	"github.com/sainishwanth/NowSync/internal/domain"
)

func TestMajor(t *testing.T) {
	for major, side := range map[uint32]string{0: "client", 2: "server"} {
		got, err := Negotiate(SessionHelloParams{Major: major}, 1, nil)
		var mismatch *MajorMismatch
		if !errors.As(err, &mismatch) || mismatch.Upgrade != side || got.Enabled != nil {
			t.Error("expected upgrade for", side)
		}
	}
}

// A client from another major may send a hello this version cannot parse. It must
// still learn who has to upgrade, on the ID it is waiting for.
func TestMajorOnTheWire(t *testing.T) {
	for wire, side := range map[string]string{
		`{"jsonrpc":"2.0","id":"q1","method":"session.hello","params":{"major":2,"kind":"zed","wanted":{"a":1}},"trace":1}`: "server",
		`{"jsonrpc":"2.0","id":"q1","method":"session.hello","params":{"major":0}}`:                                         "client",
	} {
		msg, err := DecodeRequest([]byte(wire))
		var mismatch *MajorMismatch
		if !errors.As(err, &mismatch) || mismatch.Upgrade != side {
			t.Errorf("got %v, want upgrade for %s", err, side)
			continue
		}
		hello, ok := msg.(*SessionHelloRequest)
		if !ok || hello.ID == nil || string(*hello.ID) != `"q1"` {
			t.Error("lost the request ID")
		}
	}
	bad := `{"jsonrpc":"2.0","id":true,"method":"session.hello","params":{"major":2}}`
	if _, err := DecodeRequest([]byte(bad)); err != ErrMessage {
		t.Error("accepted an invalid ID")
	}
}

// Newer minors may add optional hello fields that an older service ignores.
func TestNewerMinorHello(t *testing.T) {
	wire := `{"jsonrpc":"2.0","id":1,"method":"session.hello","params":{"major":1,"minor":9,"clientId":"local","kind":"cli","wanted":[],"locale":"en"}}`
	msg, err := DecodeRequest([]byte(wire))
	hello, ok := msg.(*SessionHelloRequest)
	if err != nil || !ok || hello.Params.Minor != 9 {
		t.Fatal("rejected a newer minor", err)
	}
}

func TestDomainOutcomes(t *testing.T) {
	for _, outcome := range []domain.Outcome{
		domain.StaleBase, domain.WrongScope, domain.UnsupportedGuard, domain.IdentityChanged, domain.ApprovalExpired, domain.CaptureUnknown,
		domain.DeliveryUnknown, domain.SetChanged, domain.FieldUnavailable, domain.InvalidUpdate, domain.NoChange,
		domain.ProviderUnavailable, domain.ProviderDisconnected, domain.AccountAmbiguous, domain.NotSignedIn, domain.TabUnavailable, domain.InstanceUnavailable,
		domain.Timeout, domain.TooLarge, domain.InvalidReply, domain.Busy, domain.UnsupportedField, domain.NotInWorkspace, domain.FileUnavailable, domain.InvalidConfig, domain.ScopeNotFound, domain.ProviderOutdated, domain.SetUnknown, domain.ListChanged,
	} {
		if !slices.Contains(schema.Defs["Outcome"].Enum, string(outcome)) {
			t.Error("contract is missing outcome", outcome)
		}
	}
}

func TestCapabilities(t *testing.T) {
	for _, minor := range []uint32{0, 1, 2} {
		h := SessionHelloParams{Major: 1, Minor: minor, Kind: "cli", ClientID: "local", Wanted: []Capability{{"read", 1}, {"guard", 2}, {"push", 1}}}
		got, err := Negotiate(h, 1, []Capability{{"read", 1}, {"guard", 1}, {"extra", 1}})
		if err != nil || got.Major != 1 || got.Minor != min(1, minor) || !slices.Equal(got.Enabled, h.Wanted[:1]) || !slices.Equal(got.Disabled, []Disabled{{"guard", "version_mismatch"}, {"push", "unavailable"}}) {
			t.Error("incorrect negotiation", minor)
		}
	}
}

func TestInvalidHello(t *testing.T) {
	for _, h := range []SessionHelloParams{
		{Major: 1, Kind: "unknown", ClientID: "local"},
		{Major: 1, Kind: "browser"},
		{Major: 1, Kind: "cli", ClientID: "local", Wanted: []Capability{{"guard", 2}, {"guard", 1}}},
	} {
		if _, err := Negotiate(h, 1, []Capability{{"guard", 1}}); err != ErrMessage {
			t.Error("accepted invalid hello")
		}
	}
}
