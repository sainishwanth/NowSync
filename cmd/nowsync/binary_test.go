package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
	"github.com/sainishwanth/NowSync/internal/ipc"
	"github.com/sainishwanth/NowSync/internal/paths"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
)

func command(bin string, args ...string) *exec.Cmd {
	cmd := exec.Command(bin, args...)
	// A pipe that a service keeps open still fails; a busy test computer does not.
	cmd.WaitDelay = 15 * time.Second
	return cmd
}

// stop kills the service and any late starter that takes over from it. Holding
// the ownership lock for a moment makes starters still in flight give up.
func stop(t *testing.T, l paths.Locations) {
	if _, e := os.Stat(l.Dir); e != nil {
		return
	}
	for range 200 {
		if pid, q := l.Owner(); pid > 0 && q == l.Queue {
			proc, e := os.FindProcess(pid)
			if e == nil {
				proc.Kill()
				proc.Release()
			}
		}
		if f, e := l.Claim(); e == nil {
			time.Sleep(500 * time.Millisecond)
			f.Close()
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("daemon remained alive")
}

func rootFor(t *testing.T) paths.Locations {
	private(t)
	l, e := paths.Resolve()
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() {
		stop(t, l)
		// Windows does not delete a file that a starter that lost still has open.
		for range 200 {
			if os.RemoveAll(l.Dir) == nil {
				return
			}
			time.Sleep(50 * time.Millisecond)
		}
		t.Error("a nowsync process still uses " + l.Dir)
	})
	return l
}

func TestBinary(t *testing.T) {
	bin := binary(t)
	check := func(t *testing.T, want string, args ...string) {
		t.Helper()
		out, e := command(bin, args...).CombinedOutput()
		if e != nil || !strings.Contains(string(out), want) {
			t.Fatal(args[0], e, string(out))
		}
	}
	t.Run("failed-start", func(t *testing.T) {
		l := rootFor(t)
		if e := os.MkdirAll(l.Queue, 0700); e != nil {
			t.Fatal(e)
		}
		out, e := command(bin, "status", "--start").CombinedOutput()
		if e == nil || !strings.Contains(string(out), "queue") {
			t.Fatal(e, string(out))
		}
	})
	if runtime.GOOS != "windows" {
		t.Run("foreground", func(t *testing.T) {
			l := rootFor(t)
			cmd := command(bin, "daemon")
			if e := cmd.Start(); e != nil {
				t.Fatal(e)
			}
			defer func() {
				if cmd.ProcessState == nil {
					cmd.Process.Kill()
					cmd.Wait()
				}
			}()
			for range 300 {
				if _, e := os.Stat(l.Endpoint); e == nil {
					break
				}
				time.Sleep(10 * time.Millisecond)
			}
			check(t, "running", "status")
			if e := cmd.Process.Signal(syscall.SIGTERM); e != nil {
				t.Fatal(e)
			}
			if e := cmd.Wait(); e != nil {
				t.Fatal(e)
			}
			check(t, "stopped", "status")
		})
	}
	t.Run("cold", func(t *testing.T) {
		l := rootFor(t)
		t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
		check(t, "stopped", "status", "--json")
		check(t, "running", "status", "--start", "--json")
		pid, _ := l.Owner()
		t.Setenv("XDG_RUNTIME_DIR", "")
		check(t, "running", "status")
		if next, _ := l.Owner(); pid <= 0 || next != pid {
			t.Fatal("owner changed")
		}
		if e := command(bin, "daemon").Run(); e == nil || e.(*exec.ExitError).ExitCode() != 3 {
			t.Fatal("duplicate daemon")
		}
	})
	t.Run("fifty", func(t *testing.T) {
		l := rootFor(t)
		var wg sync.WaitGroup
		gate := make(chan struct{})
		owners := make(chan int, 50)
		for range 50 {
			wg.Go(func() {
				<-gate
				out, e := command(bin, "status", "--start", "--json").CombinedOutput()
				var s struct {
					State, Queue string
					PID          int
				}
				if e != nil || json.Unmarshal(out, &s) != nil || s.State != "running" || s.Queue != l.Queue {
					t.Error(e)
					return
				}
				owners <- s.PID
			})
		}
		close(gate)
		wg.Wait()
		close(owners)
		pid, _ := l.Owner()
		if pid <= 0 || len(owners) != 50 {
			t.Fatal("expected 50 running replies", len(owners))
		}
		for got := range owners {
			if got != pid {
				t.Fatal("different service owners", got, pid)
			}
		}
	})
	t.Run("upgrade-and-crash", func(t *testing.T) {
		l := rootFor(t)
		seed(t, l.Queue)
		check(t, `"state":"staged"`, "job", "1", "--json")
		if files, _ := filepath.Glob(l.Queue + ".backup-*"); len(files) != 1 {
			t.Fatal("missing migration backup")
		}
		stop(t, l)
		check(t, "staged", "events", "--cursor", "0")
		check(t, "staged", "job", "1")
	})
	for _, major := range []int{1, 2} {
		t.Run(fmt.Sprintf("protocol-%d.0", major), func(t *testing.T) {
			l := rootFor(t)
			if e := os.Mkdir(l.Dir, 0700); e != nil {
				t.Fatal(e)
			}
			listener, e := ipc.Listen(l.Dir)
			if e != nil {
				t.Fatal(e)
			}
			defer listener.Close()
			go func() {
				c, e := listener.Accept()
				if e != nil {
					return
				}
				defer c.Close()
				c.SetDeadline(time.Now().Add(5 * time.Second))
				if _, e = p.ReadFrame(c); e != nil {
					return
				}
				p.WriteFrame(c, []byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"result":{"major":%d,"minor":0,"enabled":[],"disabled":[]}}`, major)))
			}()
			out, e := command(bin, "status", "--json").CombinedOutput()
			if major == 1 && (e != nil || !strings.Contains(string(out), `"protocol":"1.0"`)) {
				t.Fatal(e, string(out))
			}
			if major == 2 && (e == nil || !strings.Contains(string(out), "upgrade client")) {
				t.Fatal(e, string(out))
			}
		})
	}
}

func seed(t *testing.T, path string) {
	s, e := store.Open(path)
	if e != nil {
		t.Fatal(e)
	}
	defer s.Close()
	target, e := domain.NewTarget("https://acmedev.service-now.com", "sys_script_include", "11111111111111111111111111111111", "script")
	if e != nil {
		t.Fatal(e)
	}
	_, e = s.Stage("cli", domain.Update{Target: target, Identity: domain.Identity{Principal: "dev", Generation: "1", Scope: "app", UpdateSet: "set"}, Operation: "one", Base: "b", Value: domain.Freeze([]byte("fixture"))})
	if e != nil {
		t.Fatal(e)
	}
	if e = s.Close(); e != nil {
		t.Fatal(e)
	}
	db, e := sql.Open("sqlite", path)
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	// Undo what versions two and three added.
	if _, e = db.Exec("DROP INDEX by_record; DROP TABLE history; DROP TABLE edits; DROP TABLE opens; DROP TABLE projections; ALTER TABLE jobs DROP COLUMN updated_at; PRAGMA user_version=1"); e != nil {
		t.Fatal(e)
	}
}
