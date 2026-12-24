package service

import (
	"testing"

	v1 "github.com/sainishwanth/NowSync/contracts/v1"
	"github.com/sainishwanth/NowSync/internal/domain"
)

func TestStates(t *testing.T) {
	doc, e := v1.Parse(v1.Schema)
	if e != nil {
		t.Fatal(e)
	}
	names := doc.Defs["State"].Enum
	if len(names) != len(states) || len(states) != domain.StateCount {
		t.Fatal("incomplete mapping")
	}
	for i, name := range names {
		if states[domain.State(i+1)] != name {
			t.Error("wrong mapping", name)
		}
	}
}
