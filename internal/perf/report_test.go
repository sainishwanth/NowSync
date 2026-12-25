package perf

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestSummary(t *testing.T) {
	var s samples
	for i := 20; i > 0; i-- {
		s.add("open", float64(i))
	}
	r := s.rows()
	if len(r) != 1 || r[0].Count != 20 || r[0].P50 != 10 || r[0].P95 != 19 || r[0].Max != 20 {
		t.Fatal("incorrect nearest ranks")
	}
}

type samples map[string][]float64
type row struct {
	Metric        string
	Count         int
	P50, P95, Max float64
}

func (s *samples) add(name string, v float64) {
	if *s == nil {
		*s = make(samples)
	}
	(*s)[name] = append((*s)[name], v)
}

func (s samples) rows() []row {
	var rows []row
	for _, k := range slices.Sorted(maps.Keys(s)) {
		v := s[k]
		slices.Sort(v)
		n := len(v)
		rows = append(rows, row{k, n, v[(n-1)/2], v[(95*n-1)/100], v[n-1]})
	}
	return rows
}

func TestResident(t *testing.T) {
	if n, ok := rss([]byte("VmSize: 999 kB\nVmRSS: 123 kB\n")); !ok || n != 123 {
		t.Fatal("wrong RSS")
	}
	for _, line := range []string{"VmSize: 123 kB", "VmRSS: 1 MB", "VmRSS: -1 kB", "VmRSS:"} {
		if _, ok := rss([]byte(line)); ok {
			t.Fatal("unavailable RSS must not be estimated")
		}
	}
}

func rss(status []byte) (float64, bool) {
	for line := range strings.SplitSeq(string(status), "\n") {
		f := strings.Fields(line)
		if len(f) == 3 && f[0] == "VmRSS:" && f[2] == "kB" {
			n, e := strconv.ParseUint(f[1], 10, 64)
			return float64(n), e == nil
		}
	}
	return 0, false
}

func (s *samples) memory(pid int) {
	if runtime.GOOS == "linux" {
		b, e := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
		if n, ok := rss(b); e == nil && ok {
			s.add("daemon RSS (KiB)", n)
		}
	}
}

func (s *samples) elapsed(name string, start time.Time) {
	s.add(name, float64(time.Since(start))/1e6)
}

type sizes struct{ Rounds, Launches, Duplicates, Queue, Projections, Repeats int }

type report struct {
	OS, CPU, Go, Commit, Memory, Topology string
	Sizes                                 sizes
	Rows                                  []row
}

func (s samples) print(w io.Writer, z sizes) error {
	cpu := fmt.Sprintf("%s (%d logical)", runtime.GOARCH, runtime.NumCPU())
	if runtime.GOOS == "linux" {
		b, _ := os.ReadFile("/proc/cpuinfo")
		for line := range strings.SplitSeq(string(b), "\n") {
			k, v, _ := strings.Cut(line, ":")
			if strings.TrimSpace(k) == "model name" {
				cpu += " " + strings.TrimSpace(v)
				break
			}
		}
	}
	commit := "unknown"
	if b, e := exec.Command("git", "rev-parse", "HEAD").Output(); e == nil {
		commit = strings.TrimSpace(string(b))
	}
	mem := "unsupported"
	if len(s["daemon RSS (KiB)"]) > 0 {
		mem = "Linux VmRSS"
	}
	r := report{runtime.GOOS, cpu, runtime.Version(), commit, mem, "three isolated roots, one fictional origin, two simulated editors per root", z, s.rows()}
	var b bytes.Buffer
	fmt.Fprintln(&b, r.OS, r.CPU, r.Go, r.Commit, "RSS", r.Memory)
	fmt.Fprintln(&b, r.Topology)
	fmt.Fprintf(&b, "%-24s %7s %12s %12s %12s\n", "Metric (ms unless KiB)", "n", "p50", "p95", "max")
	for _, v := range r.Rows {
		fmt.Fprintf(&b, "%-24s %7d %12.4f %12.4f %12.4f\n", v.Metric, v.Count, v.P50, v.P95, v.Max)
	}
	fmt.Fprintln(&b, "JSON")
	if err := json.NewEncoder(&b).Encode(r); err != nil {
		return err
	}
	_, err := b.WriteTo(w)
	return err
}
