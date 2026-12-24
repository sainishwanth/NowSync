package paths

import "testing"

func TestPipeIndependentOfLocalAppData(t *testing.T) {
	t.Setenv("NOWSYNC_ROOT", "")
	t.Setenv("LocalAppData", t.TempDir())
	a, e := Resolve()
	if e != nil {
		t.Fatal(e)
	}
	t.Setenv("LocalAppData", t.TempDir())
	b, e := Resolve()
	if e != nil || a.Endpoint != b.Endpoint {
		t.Fatal("pipe changed", e)
	}
}
