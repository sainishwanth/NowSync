package domain

import (
	"strings"
	"testing"
)

const origin = "https://acmedev.service-now.com"
const id = "abcdef0123456789abcdef0123456789"

func TestTarget(t *testing.T) {
	a, e := NewTarget(strings.ToUpper(origin)+":443/", "Sys_Script", strings.ToUpper(id), "Script")
	b, _ := NewTarget(origin, "sys_script", id, "condition")
	if e != nil || a.QueueKey() != b.QueueKey() || a.Field() != "script" || a == b || a.QueueKey() != (Record{origin, "sys_script", id}) {
		t.Fatal("canonical key")
	}
	for _, v := range [][4]string{{"http" + origin[5:], "a", id, "b"}, {origin + "/path", "a", id, "b"}, {origin + "?", "a", id, "b"}, {origin, "../", id, "b"}, {origin, "a", id[:31], "b"}, {origin, "a", "x" + id[1:], "b"}, {origin, "a", id, "a.b"}, {origin + ":99999", "a", id, "b"}} {
		if _, err := NewTarget(v[0], v[1], v[2], v[3]); err == nil {
			t.Error("accepted invalid target")
		}
	}
}
