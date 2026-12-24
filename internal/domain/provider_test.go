package domain

import "testing"

func TestEvidence(t *testing.T) {
	target, _ := NewTarget(origin, "sys_script_include", id, "script")
	u := Update{target, Identity{"user", "dev", "1", "scope", "set"}, "r1", "op", Freeze(nil)}
	read := Observation{Field: Field{Value: u.Value, Revision: "r2", Identity: u.Identity, Target: target, Access: Present}}
	if read.Event(u) != ValuePresentCaptureUnknown {
		t.Fatal("equal bytes alone")
	}
	read.Capture = Capture{u, "r2"}
	if read.Event(u) != ValueAndCaptureProven {
		t.Fatal("missing proof")
	}
	read.Capture.Update.Operation = "old"
	if read.Event(u) != ValuePresentCaptureUnknown {
		t.Fatal("prior capture")
	}
	for _, a := range []Access{Missing, Hidden, Denied, 0} {
		read.Field.Access = a
		if read.Event(u) != Uncertain {
			t.Error("unreadable treated as empty")
		}
	}
}
