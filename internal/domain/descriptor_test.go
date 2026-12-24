package domain

import "testing"

func TestDescriptors(t *testing.T) {
	if d, ok := Describe("sys_script_include", "script"); !ok || d.Extension != "js" {
		t.Fatal("missing the Script Include")
	}
	for _, name := range [][2]string{{"sys_user", "script"}, {"sys_script_include", "name"}, {"", ""}} {
		if _, ok := Describe(name[0], name[1]); ok {
			t.Error("allowed", name)
		}
	}
}

func TestDiscard(t *testing.T) {
	for s := Staged; s < stateCount; s++ {
		next, err := Transition(s, Discard)
		allowed := s == Held || s == Conflict
		if (err == nil) != allowed || allowed && next != Discarded {
			t.Error("discard from", s, next, err)
		}
	}
}
