package browser

import (
	"context"
	"encoding/json/v2"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const (
	origin = "https://acmedev.service-now.com"
	record = "11111111111111111111111111111111"
	user   = "22222222222222222222222222222222"
	set    = "33333333333333333333333333333333"
	good   = `{"origin":"` + origin + `","table":"sys_script_include","recordId":"` + record + `","userId":"` + user + `","name":"Greeting","revision":"7","updatedOn":"2026-01-02 03:04:05","updatedBy":"dev.example","scope":{"id":"global","name":"global"},"fields":[{"field":"script","access":"present","text":"// λ\r\n"}]}`
	signed = `{"origin":"` + origin + `","user":{"id":"` + user + `","name":"Dev Example"},"scope":{"id":"global","name":"Global"},"updateSet":{"id":"` + set + `","name":"Work","state":"in progress","isDefault":false},"production":false}`
)

type fake struct {
	t      *testing.T
	result string
	err    error
	sent   []string
}

func (f *fake) Call(_ context.Context, method string, params any) (any, error) {
	wire, err := json.Marshal(params)
	if err != nil {
		f.t.Fatal(err)
	}
	f.sent = append(f.sent, method+" "+string(wire))
	if f.err != nil {
		return nil, f.err
	}
	reply, err := p.DecodeReply(method, []byte(`{"jsonrpc":"2.0","id":"s1","result":`+f.result+`}`))
	if err != nil {
		f.t.Fatal("the test sent an invalid reply", err)
	}
	return reply, nil
}

func setup(t *testing.T, result string) (*Provider, *fake) {
	var i p.Instance
	if err := json.Unmarshal([]byte(signed), &i); err != nil {
		t.Fatal(err)
	}
	f := &fake{t: t, result: result}
	return New(f, "c1", i), f
}

func target(t *testing.T) domain.Target {
	target, err := domain.NewTarget(origin, "sys_script_include", record, "script")
	if err != nil {
		t.Fatal(err)
	}
	return target
}

// The monotonic clock stops while the computer sleeps. A time that has it would
// make a report from before the night look new in the morning.
func TestObservationTimeCountsSleep(t *testing.T) {
	b, _ := setup(t, signed)
	for _, step := range []struct {
		name   string
		report func()
	}{
		{"registration", func() {}},
		{"new choice", func() {
			if !b.Choose(b.Instance()) {
				t.Fatal("choice refused")
			}
		}},
		{"identity reply", func() {
			if _, err := b.Describe(t.Context()); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		step.report()
		_, at := b.Observation()
		if time.Since(at) > time.Minute {
			t.Error(step.name, "did not reset the age")
		}
		if at != at.Round(0) {
			t.Error(step.name, "uses the monotonic clock")
		}
		b.observed = time.Time{}
	}
}

func TestFetch(t *testing.T) {
	b, f := setup(t, good)
	got, err := b.Fetch(t.Context(), target(t))
	if err != nil {
		t.Fatal(err)
	}
	want := Record{
		Field: domain.Field{Target: target(t), Identity: domain.Identity{Principal: user, Generation: "c1", Scope: "global", UpdateSet: set},
			Access: domain.Present, Value: domain.Freeze([]byte("// λ\r\n")), Revision: "7"},
		Name: "Greeting", Scope: "global", ScopeID: "global", UpdatedOn: "2026-01-02 03:04:05", UpdatedBy: "dev.example",
	}
	if got != want {
		t.Fatalf("%+v", got)
	}
	if len(f.sent) != 1 || f.sent[0] != `provider.read {"fields":["script"],"origin":"`+origin+`","recordId":"`+record+`","table":"sys_script_include"}` {
		t.Fatal(f.sent)
	}
	if field, err := b.Read(t.Context(), target(t)); err != nil || field != want.Field {
		t.Fatal("Read differs from Fetch", err)
	}
}

func TestAccess(t *testing.T) {
	for access, want := range map[string]domain.Access{"missing": domain.Missing, "hidden": domain.Hidden, "denied": domain.Denied} {
		b, _ := setup(t, `{"origin":"`+origin+`","table":"sys_script_include","recordId":"`+record+`","userId":"`+user+`","fields":[{"field":"script","access":"`+access+`"}]}`)
		got, err := b.Fetch(t.Context(), target(t))
		if err != nil || got.Access != want || got.Value != (domain.Snapshot{}) {
			t.Error(access, got.Access, err)
		}
	}
}

func TestUntrustedReplies(t *testing.T) {
	for name, tc := range map[string]struct {
		old, new string
		want     domain.Outcome
	}{
		"origin":            {origin, "https://other.service-now.com", domain.InvalidReply},
		"record":            {record, "44444444444444444444444444444444", domain.InvalidReply},
		"table":             {"sys_script_include", "sys_user", domain.InvalidReply},
		"field":             {`"field":"script"`, `"field":"name"`, domain.InvalidReply},
		"no field":          {`{"field":"script","access":"present","text":"// λ\r\n"}`, ``, domain.InvalidReply},
		"twice":             {`"fields":[`, `"fields":[{"field":"script","access":"denied"},`, domain.InvalidReply},
		"no text":           {`,"text":"// λ\r\n"`, ``, domain.InvalidReply},
		"text while denied": {`"access":"present"`, `"access":"denied"`, domain.InvalidReply},
		"no revision":       {`"revision":"7",`, ``, domain.InvalidReply},
		"user":              {user, "55555555555555555555555555555555", domain.IdentityChanged},
		"too large":         {`// λ`, strings.Repeat("x", 8<<20), domain.TooLarge},
	} {
		wire := strings.Replace(good, tc.old, tc.new, 1)
		if wire == good {
			t.Fatal("no change for", name)
		}
		b, f := setup(t, good)
		var i p.ProviderReadResult
		if err := json.Unmarshal([]byte(wire), &i); err != nil {
			t.Fatal(name, err)
		}
		b.peer = direct{f, &p.ProviderReadReply{Result: i}}
		if got, err := b.Fetch(t.Context(), target(t)); !errors.Is(err, tc.want) || got != (Record{}) {
			t.Error(name, err)
		}
	}
}

// direct skips the frame limit, so that the provider's own check is tested.
type direct struct {
	*fake
	reply any
}

func (d direct) Call(context.Context, string, any) (any, error) { return d.reply, nil }

func TestRefusals(t *testing.T) {
	refusal := func(outcome string) error { return &p.Refusal{Data: p.ErrorData{Outcome: outcome}} }
	for _, tc := range []struct {
		err  error
		want error
	}{
		{refusal("not_signed_in"), domain.NotSignedIn},
		{refusal("tab_unavailable"), domain.TabUnavailable},
		{refusal("too_large"), domain.TooLarge},
		{refusal("timeout"), domain.Timeout},
		{refusal("identity_changed"), domain.IdentityChanged},
		{refusal("job_not_found"), domain.InstanceUnavailable},
		{domain.ProviderDisconnected, domain.ProviderDisconnected},
		{context.Canceled, context.Canceled},
	} {
		b, f := setup(t, good)
		f.err = tc.err
		if _, err := b.Fetch(t.Context(), target(t)); err != tc.want {
			t.Error(tc.err, "became", err)
		}
	}
}

func TestOtherOrigin(t *testing.T) {
	b, f := setup(t, good)
	other, err := domain.NewTarget("https://other.service-now.com", "sys_script_include", record, "script")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := b.Fetch(t.Context(), other); err != domain.ProviderUnavailable || len(f.sent) != 0 {
		t.Fatal("asked for an origin this browser did not register", err)
	}
	user, err := domain.NewTarget(origin, "sys_user", record, "script")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := b.Fetch(t.Context(), user); err != domain.UnsupportedField || len(f.sent) != 0 {
		t.Fatal("asked for a table outside the descriptors", err)
	}
}

func TestDescribe(t *testing.T) {
	b, _ := setup(t, strings.Replace(signed, set, "66666666666666666666666666666666", 1))
	id, err := b.Describe(t.Context())
	if err != nil || id != (domain.Identity{Principal: user, Generation: "c1", Scope: "global", UpdateSet: "66666666666666666666666666666666"}) {
		t.Fatal(id, err)
	}
	if b.Instance().UpdateSet.ID != "66666666666666666666666666666666" {
		t.Fatal("kept the old update set")
	}
	b, _ = setup(t, strings.Replace(signed, user, "55555555555555555555555555555555", 1))
	if _, err := b.Describe(t.Context()); err != domain.IdentityChanged {
		t.Fatal(err)
	}
	b, _ = setup(t, strings.Replace(signed, origin, "https://other.service-now.com", 1))
	if _, err := b.Describe(t.Context()); err != domain.InvalidReply {
		t.Fatal(err)
	}
}

// A limit of this process stops the update before it leaves. The same word from the
// other side, or a connection that ends, says nothing about the PATCH.
func TestUpdateThatNeverLeft(t *testing.T) {
	refusal := func(outcome string) error { return &p.Refusal{Data: p.ErrorData{Outcome: outcome}} }
	for _, tc := range []struct{ err, want error }{
		{domain.Busy, domain.NotSent{Reason: domain.Busy}},
		{domain.TooLarge, domain.NotSent{Reason: domain.TooLarge}},
		{refusal("too_large"), domain.NotSent{Reason: domain.TooLarge}},
		{refusal("not_signed_in"), domain.NotSent{Reason: domain.NotSignedIn}},
		{refusal("update_rejected"), domain.InvalidUpdate},
		// An older extension does not push a field that this program already pushes.
		{refusal("field_read_only"), domain.NotSent{Reason: domain.ProviderOutdated}},
		{refusal("busy"), domain.DeliveryUnknown},
		{refusal("timeout"), domain.DeliveryUnknown},
		{refusal("instance_unavailable"), domain.DeliveryUnknown},
		{domain.Timeout, domain.DeliveryUnknown},
		{domain.ProviderDisconnected, domain.DeliveryUnknown},
		{domain.InvalidReply, domain.DeliveryUnknown},
		{context.Canceled, domain.DeliveryUnknown},
	} {
		b, f := setup(t, good)
		f.err = tc.err
		id := b.identity(b.Instance())
		u := domain.Update{Target: target(t), Identity: id, Base: "7", Operation: "op", Entries: "{}", Value: domain.Freeze([]byte("after"))}
		if _, err := b.GuardedUpdate(t.Context(), u); err != tc.want {
			t.Error(tc.err, "became", err)
		}
	}
}

// An instance that counts as production is only updated by the caller that has
// checked the statement of the user.
func TestProductionUpdate(t *testing.T) {
	b, f := setup(t, good)
	i := b.Instance()
	i.Production = true
	b = New(f, "c1", i)
	u := domain.Update{Target: target(t), Identity: b.identity(i), Base: "7", Operation: "op", Entries: "{}", Value: domain.Freeze([]byte("after"))}
	if _, err := b.GuardedUpdate(t.Context(), u); err != domain.UnsupportedGuard || len(f.sent) != 0 {
		t.Fatal(err, f.sent)
	}
	f.err = domain.Busy
	if _, err := b.UpdateMarked(t.Context(), u); err != (domain.NotSent{Reason: domain.Busy}) || len(f.sent) != 1 {
		t.Fatal(err, f.sent)
	}
	// Every other guard stays.
	u.Entries = ""
	if _, err := b.UpdateMarked(t.Context(), u); err != domain.UnsupportedGuard || len(f.sent) != 1 {
		t.Fatal(err, f.sent)
	}
}

// Writing arrives with the next release.Until then nothing may reach the browser.
func TestReadOnly(t *testing.T) {
	b, f := setup(t, good)
	var provider domain.Provider = b
	if _, err := provider.GuardedUpdate(t.Context(), domain.Update{}); err != domain.UnsupportedGuard {
		t.Error(err)
	}
	if _, err := provider.Capture(t.Context(), domain.Update{}); err != domain.CaptureUnknown {
		t.Error(err)
	}
	if _, err := provider.Reconcile(t.Context(), domain.Update{}); err != domain.CaptureUnknown {
		t.Error(err)
	}
	if len(f.sent) != 0 {
		t.Error("sent", f.sent)
	}
}

// The rows of a review are checked again here, because an instance ignores a condition that it does not know.
func TestReviewPage(t *testing.T) {
	const (
		other = "44444444444444444444444444444444"
		name  = "sys_script_include_" + record
		list  = `{"origin":"` + origin + `","updateSetId":"` + set + `","offset":0,"userId":"` + user + `","access":"present","count":1,"updateSet":{"id":"` + set + `"},"entries":[{"id":"` + record + `","name":"` + name + `"}]}`
		found = `{"origin":"` + origin + `","updateSetId":"` + set + `","offset":0,"userId":"` + user + `","access":"present","count":1,"entries":[{"id":"` + record + `","name":"` + name + `","updateSet":{"id":"` + other + `","state":"in progress"}}]}`
	)
	names := []string{name}
	b, f := setup(t, list)
	if got, err := b.ReviewPage(t.Context(), set, 0, 1, nil); err != nil || len(got.Entries) != 1 || got.UpdateSet == nil {
		t.Fatal(got, err)
	}
	if want := `provider.reviewPage {"limit":1,"offset":0,"origin":"` + origin + `","updateSetId":"` + set + `"}`; f.sent[0] != want {
		t.Fatal(f.sent)
	}
	b, _ = setup(t, found)
	if got, err := b.ReviewPage(t.Context(), set, 0, 1, names); err != nil || len(got.Entries) != 1 {
		t.Fatal(got, err)
	}
	for what, x := range map[string]struct {
		wire, old, new string
		names          []string
		want           domain.Outcome
	}{
		"origin":                {list, "acmedev", "acmetest", nil, domain.InvalidReply},
		"set":                   {list, `"updateSetId":"` + set, `"updateSetId":"` + other, nil, domain.InvalidReply},
		"offset":                {list, `"offset":0`, `"offset":1`, nil, domain.InvalidReply},
		"user":                  {list, user, other, nil, domain.IdentityChanged},
		"facts of another set":  {list, `{"id":"` + set, `{"id":"` + other, nil, domain.InvalidReply},
		"too many":              {list, `"entries":[`, `"entries":[{"id":"` + other + `"},`, nil, domain.InvalidReply},
		"entries while denied":  {list, `"present"`, `"denied"`, nil, domain.InvalidReply},
		"entry of another set":  {list, `"name":"` + name + `"`, `"updateSet":{"id":"` + other + `"}`, nil, domain.InvalidReply},
		"match of another name": {found, name, "sys_script_" + record, names, domain.InvalidReply},
		"match without a name":  {found, `"name":"` + name + `",`, ``, names, domain.InvalidReply},
		"match in this set":     {found, `{"id":"` + other, `{"id":"` + set, names, domain.InvalidReply},
		"match in a closed set": {found, "in progress", "complete", names, domain.InvalidReply},
		"match without a state": {found, `,"state":"in progress"`, ``, names, domain.InvalidReply},
		"other case in a list":  {list, `"count":1`, `"count":1,"otherCase":1`, nil, domain.InvalidReply},
		"too many in all":       {found, `"count":1`, `"count":2,"otherCase":1`, names, domain.InvalidReply},
		"match without a set":   {found, `,"updateSet":{"id":"` + other + `","state":"in progress"}`, ``, names, domain.InvalidReply},
	} {
		wire := strings.Replace(x.wire, x.old, x.new, 1)
		if wire == x.wire {
			t.Fatal("no change for", what)
		}
		b, _ := setup(t, wire)
		if got, err := b.ReviewPage(t.Context(), set, 0, 1, x.names); err != x.want || len(got.Entries) != 0 {
			t.Error(what, got, err)
		}
	}
}
