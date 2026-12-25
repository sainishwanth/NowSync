package perf

import (
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var rounds = flag.Int("budget-rounds", 0, "repeat the full isolated performance suite")

func TestBudgets(t *testing.T) {
	if *rounds <= 0 {
		t.Skip("opt in with -budget-rounds")
	}
	measure(t, sizes{*rounds, 50, 1000, 1000, 10000, 20}, os.Stdout, nil)
}

func private(t *testing.T) string {
	base, e := filepath.Abs("../..")
	if e != nil {
		t.Fatal("repository path unavailable")
	}
	dir, e := os.MkdirTemp(base, ".p")
	if e != nil {
		t.Fatal("private directory unavailable")
	}
	return dir
}

func remove(t *testing.T, path string) {
	for range 50 {
		if os.RemoveAll(path) == nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Error("private directory cleanup failed")
}

func measure(t *testing.T, z sizes, w io.Writer, observe func(string)) {
	build := private(t)
	defer remove(t, build)
	t.Setenv("NOWSYNC_ROOT", build)
	bin := filepath.Join(build, "nowsync.exe")
	cmd := exec.CommandContext(t.Context(), "go", "build", "-p", "2", "-o", bin, "../../cmd/nowsync")
	cmd.Env = append(os.Environ(), "GOPROXY=off", "GOTOOLCHAIN=local")
	if cmd.Run() != nil {
		t.Fatal("offline nowsync build failed")
	}
	s := samples{}
	for range z.Rounds {
		round(t, bin, z, s, observe)
	}
	if s.print(w, z) != nil {
		t.Fatal("report write failed")
	}
}

// Keep all three daemons and both editor surfaces per daemon connected
// throughout the round-robin projection workload.
func round(t *testing.T, bin string, z sizes, s samples, observe func(string)) {
	var roots [3]instance
	var daemons [3]*child
	var browsers, editors [3]*peer
	var handles [3]string
	var disconnect [3]func()
	for j := range roots {
		i := instance{t, bin, private(t)}
		roots[j] = i
		defer remove(t, i.root)
		if observe != nil {
			observe(i.root)
		}
		defer i.tool("host", "remove", "--browser", "chrome")
		i.tool("host", "install", "--browser", "chrome", "--extension-id", extension)
		start := time.Now()
		daemons[j] = i.launch(1, s)
		defer daemons[j].kill()
		b, closeBrowser := i.connect("browser")
		defer closeBrowser()
		b.hello("browser", "provider.register", "provider.read", "provider.identity", "field.open")
		b.ask("provider.register", identity)
		vim, closeVim := i.connect("neovim")
		defer closeVim()
		vim.editor("neovim")
		code, closeCode := i.connect("vscode")
		defer closeCode()
		code.editor("vscode")
		browsers[j], editors[j] = b, vim
		disconnect[j] = func() { closeBrowser(); closeVim(); closeCode() }
		handles[j] = b.open(j, true, s)
		s.elapsed("cold", start)
	}
	for n := 3; n < z.Projections; n++ {
		browsers[n%3].open(n, true, s)
	}
	for j, b := range browsers {
		for range z.Repeats {
			b.open(j, false, s)
		}
		s.memory(daemons[j].cmd.Process.Pid)
	}
	for n := range z.Repeats {
		p := object{"operationId": fmt.Sprintf("large%d", n), "text": strings.Repeat("x", 100*1024-8) + fmt.Sprintf("%08d", n), "handle": handles[1], "intent": "explicit"}
		start := time.Now()
		editors[1].stage(p)
		s.elapsed("100 KiB stage", start)
	}

	// Reconnect without any provider to guarantee offline operation.
	disconnect[0]()
	daemons[0].kill()
	offline := roots[0].launch(1, s)
	defer offline.kill()
	writer, closeWriter := roots[0].connect("neovim")
	defer closeWriter()
	writer.editor("neovim")
	expected := writer.queue(handles[0], z, s)
	s.memory(offline.cmd.Process.Pid)
	start := time.Now()
	offline.kill()
	next := roots[0].launch(1, s)
	defer next.kill()
	editor, stop := roots[0].connect("neovim")
	defer stop()
	editor.editor("neovim")
	editor.check(expected)
	s.elapsed("recovery", start)

	disconnect[2]()
	daemons[2].kill()
	winner := roots[2].launch(z.Launches, s)
	winner.kill()
}

func (b *peer) open(n int, create bool, s samples) string {
	id := fmt.Sprintf("%032x", n+1)
	params := object{"origin": origin, "table": "sys_script_include", "recordId": id, "field": "script", "preferredEditor": []string{"neovim", "vscode"}[n%2]}
	before := time.Now()
	r := b.ask("field.open", params)
	end := time.Now()
	if r.Route != "delivered" || r.Handle == "" || b.available.Before(before) {
		b.t.Fatal("open not delivered")
	}
	s.add("provider fixture", float64(b.fixture)/1e6)
	if create {
		if r.State != "created" {
			b.t.Fatal("projection not created")
		}
		if _, e := os.Stat(r.Path); e != nil {
			b.t.Fatal("missing projection")
		}
		s.add("projection", float64(end.Sub(before))/1e6)
	} else {
		if r.State != "unchanged" {
			b.t.Fatal("warm projection changed")
		}
		s.add("warm", float64(end.Sub(b.available))/1e6)
	}
	return r.Handle
}

func (c *peer) stage(params object) string {
	r := c.ask("edit.stage", params)
	if r.JobID == "" || r.State != "staged" {
		c.t.Fatal("stage not acknowledged")
	}
	return r.JobID
}

func (c *peer) queue(handle string, z sizes, s samples) map[string]bool {
	ids := map[string]bool{}
	for n := range z.Queue {
		op := fmt.Sprintf("offline%d", n)
		params := object{"handle": handle, "intent": "explicit", "operationId": op, "text": op}
		start := time.Now()
		id := c.stage(params)
		s.elapsed("offline stage", start)
		if ids[id] {
			c.t.Fatal("reused job")
		}
		ids[id] = true
		if n == 0 {
			for range z.Duplicates {
				start = time.Now()
				if c.stage(params) != id {
					c.t.Fatal("duplicate created another job")
				}
				s.elapsed("duplicate", start)
			}
			if c.ask("events.resume", object{"cursor": 0}).Cursor != 1 || c.changes.Load() != 1 {
				c.t.Fatal("expected one outbox event and one notification")
			}
		}
	}
	start := time.Now()
	c.check(ids)
	if c.changes.Load() != int64(z.Queue) {
		c.t.Fatal("incorrect notification count")
	}
	s.elapsed("queue list", start)
	return ids
}

func (c *peer) check(ids map[string]bool) {
	jobs := c.ask("job.list", object{}).Jobs
	seen := map[string]bool{}
	for _, j := range jobs {
		if !ids[j.JobID] || seen[j.JobID] || j.State != "staged" {
			c.t.Fatal("unexpected waiting job")
		}
		seen[j.JobID] = true
	}
	if len(seen) != len(ids) {
		c.t.Fatal("incomplete offline queue")
	}
}
