package perf

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestSmoke(t *testing.T) {
	var out bytes.Buffer
	var roots []string
	measure(t, sizes{Rounds: 1, Launches: 2, Duplicates: 2, Queue: 3, Projections: 6, Repeats: 1}, &out, func(root string) {
		roots = append(roots, root)
		t.Cleanup(func() {
			if !filepath.IsAbs(root) {
				t.Error("relative root")
			}
			if _, err := os.Stat(root); !os.IsNotExist(err) {
				t.Error("root remained")
			}
		})
	})
	if len(roots) != 3 {
		t.Fatal("expected three private roots")
	}
	table, data, ok := bytes.Cut(out.Bytes(), []byte("\nJSON\n"))
	var r report
	if !ok || json.Unmarshal(data, &r) != nil || r.OS == "" || r.CPU == "" || r.Go == "" || r.Commit == "" {
		t.Fatal("missing report metadata")
	}
	want := map[string]int{"cold": 3, "warm": 3, "launch": 2, "duplicate": 2, "offline stage": 3, "queue list": 1, "projection": 6, "recovery": 1, "100 KiB stage": 1, "provider fixture": 9}
	for _, v := range r.Rows {
		if n, ok := want[v.Metric]; ok {
			if !bytes.Contains(table, []byte(v.Metric)) || v.Count != n || v.P50 <= 0 || v.P95 < v.P50 || v.Max < v.P95 {
				t.Fatal("invalid metric", v.Metric)
			}
			delete(want, v.Metric)
		}
	}
	if len(want) > 0 {
		t.Fatal("missing metrics", want)
	}
}

func TestReport(t *testing.T) {
	s := samples{"warm": {1, 3, 2}}
	var b bytes.Buffer
	if s.print(&b, sizes{}) != nil {
		t.Fatal("report output failed")
	}
	table, data, ok := bytes.Cut(b.Bytes(), []byte("\nJSON\n"))
	var r report
	if !ok || json.Unmarshal(data, &r) != nil || r.OS == "" || r.CPU == "" || r.Commit == "" || r.Go == "" || r.Memory != "unsupported" || len(r.Rows) != 1 || r.Rows[0].Count != 3 || r.Rows[0].P50 != 2 || !bytes.Contains(table, []byte("warm")) || !bytes.Contains(table, []byte("three isolated roots")) || r.Topology == "" {
		t.Fatal("missing metrics, metadata or topology caveat")
	}
}
