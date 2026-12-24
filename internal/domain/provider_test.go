package domain

import "testing"

func TestEvidence(t *testing.T) {
	target, _ := NewTarget(origin, "sys_script_include", id, "script")
	u := Update{Target: target, Identity: Identity{"user", "dev", "1", "scope", "set"}, Base: "9", Operation: "op", Before: Freeze([]byte("old")), Value: Freeze([]byte("new"))}
	proven := Observation{Field: Field{Value: u.Value, Revision: "10", Identity: u.Identity, Target: target, Access: Present}, Capture: Capture{u, "10"}, CaptureRead: true}
	for name, tc := range map[string]struct {
		change func(*Observation)
		want   Evidence
		event  Event
	}{
		"proven": {func(*Observation) {}, Evidence{Matched, Proven, false}, ValueAndCaptureProven},
		// The browser may have reconnected and the user may work in another set by now.
		"another session": {func(o *Observation) { o.Field.Identity = Identity{Principal: "user", Generation: "2"} }, Evidence{Matched, Proven, false}, ValueAndCaptureProven},
		"no capture":      {func(o *Observation) { o.Capture = Capture{} }, Evidence{Matched, NotProven, false}, ValuePresentCaptureMissing},
		"capture unread":  {func(o *Observation) { o.Capture, o.CaptureRead = Capture{}, false }, Evidence{Matched, NotChecked, false}, ValuePresentCaptureUnknown},
		"other operation": {func(o *Observation) { o.Capture.Update.Operation = "old" }, Evidence{Matched, NotProven, false}, ValuePresentCaptureMissing},
		// The entry may belong to the other edit, so it proves nothing.
		"two revisions": {func(o *Observation) { o.Field.Revision, o.Capture.Revision = "11", "11" }, Evidence{Matched, NotProven, true}, ValuePresentCaptureMissing},
		"same revision": {func(o *Observation) { o.Field.Revision, o.Capture.Revision = "9", "9" }, Evidence{Matched, NotProven, true}, ValuePresentCaptureMissing},
		"normalized":    {func(o *Observation) { o.Field.Value = Freeze([]byte("new\n")) }, Evidence{Different, Proven, false}, Mismatch},
		"overwritten":   {func(o *Observation) { o.Field.Value, o.Field.Revision = Freeze([]byte("theirs")), "11" }, Evidence{Different, NotProven, true}, Mismatch},
		"never arrived": {func(o *Observation) { o.Field.Value, o.Field.Revision, o.Capture = u.Before, "9", Capture{} }, Evidence{Unsaved, NotProven, false}, NotSaved},
		"changed at 9": {func(o *Observation) {
			o.Field.Value, o.Field.Revision, o.Capture = Freeze([]byte("odd")), "9", Capture{}
		}, Evidence{Different, NotProven, true}, Mismatch},
		"other user":     {func(o *Observation) { o.Field.Identity.Principal = "other" }, Evidence{}, Uncertain},
		"other record":   {func(o *Observation) { o.Field.Target = Target{} }, Evidence{}, Uncertain},
		"no revision":    {func(o *Observation) { o.Field.Revision = "" }, Evidence{}, Uncertain},
		"record missing": {func(o *Observation) { o.Field.Access = Missing }, Evidence{}, Uncertain},
		"field hidden":   {func(o *Observation) { o.Field.Access = Hidden }, Evidence{}, Uncertain},
		"field denied":   {func(o *Observation) { o.Field.Access = Denied }, Evidence{}, Uncertain},
		"access unset":   {func(o *Observation) { o.Field.Access = 0 }, Evidence{}, Uncertain},
	} {
		o := proven
		tc.change(&o)
		if got := o.Evidence(u); got != tc.want {
			t.Errorf("%s: %+v, want %+v", name, got, tc.want)
		}
		if got := o.Event(u); got != tc.event {
			t.Errorf("%s: event %d, want %d", name, got, tc.event)
		}
	}
	if (proven).Event(Update{}) != Uncertain {
		t.Error("an empty update is proven")
	}
}
