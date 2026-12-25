package perf

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

type instance struct {
	t         *testing.T
	bin, root string
}

func (i instance) cmd(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, i.bin, args...)
	cmd.Env = append(os.Environ(), "NOWSYNC_ROOT="+i.root)
	return cmd
}

func (i instance) tool(args ...string) {
	ctx, cancel := context.WithTimeout(i.t.Context(), 30*time.Second)
	defer cancel()
	if i.cmd(ctx, args...).Run() != nil {
		i.t.Fatal(args[0], "failed")
	}
}

type child struct {
	cmd  *exec.Cmd
	done chan struct{}
}

func (p *child) kill() {
	if p.cmd.Process != nil {
		p.cmd.Process.Kill()
		<-p.done
	}
}

func (i instance) probe(ctx context.Context) int {
	for ctx.Err() == nil {
		b, e := i.cmd(ctx, "status", "--json").Output()
		var st struct {
			State, Queue string
			PID          int
		}
		if e == nil && json.Unmarshal(b, &st) == nil && st.State == "running" && st.Queue == filepath.Join(i.root, "queue.db") {
			return st.PID
		}
		time.Sleep(5 * time.Millisecond)
	}
	return 0
}

// Race foreground contenders so even failed starts have a process handle.
// Each launcher waits for an independent, passive CLI handshake.
func (i instance) launch(n int, s samples) *child {
	t := i.t
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	gate := make(chan struct{})
	var wg sync.WaitGroup
	kids := make([]*child, n)
	owners := make([]int, n)
	times := make([]time.Duration, n)
	keep := -1
	defer func() {
		for j, p := range kids {
			if j != keep {
				p.kill()
			}
		}
	}()
	for j := range kids {
		p := &child{i.cmd(t.Context(), "daemon"), make(chan struct{})}
		kids[j] = p
		wg.Go(func() {
			<-gate
			start := time.Now()
			if p.cmd.Start() != nil {
				return
			}
			go func() {
				p.cmd.Wait()
				close(p.done)
				if p.cmd.ProcessState.ExitCode() != 3 {
					cancel()
				}
			}()
			owners[j] = i.probe(ctx)
			if owners[j] != p.cmd.Process.Pid {
				select {
				case <-p.done:
				case <-ctx.Done():
					owners[j] = 0
				}
			}
			times[j] = time.Since(start)
		})
	}
	close(gate)
	wg.Wait()
	winner := -1
	for j, p := range kids {
		if p.cmd.Process == nil || owners[j] <= 0 || owners[j] != owners[0] {
			select {
			case <-p.done:
				t.Fatalf("daemon startup or local IPC handshake failed (exit %d)", p.cmd.ProcessState.ExitCode())
			default:
				t.Fatal("daemon startup or local IPC handshake failed")
			}
		}
		if p.cmd.Process.Pid == owners[0] {
			winner = j
			continue
		}
		if p.cmd.ProcessState.ExitCode() != 3 {
			t.Fatal("unexpected daemon exit")
		}
	}
	if winner < 0 {
		t.Fatal("untracked daemon owner")
	}
	if n > 1 {
		for _, d := range times {
			s.add("launch", float64(d)/1e6)
		}
	}
	keep = winner
	return kids[winner]
}

func (i instance) connect(kind string) (*peer, func()) {
	native := kind == "browser"
	arg := "connect"
	if native {
		arg = "chrome-extension://" + extension + "/"
	}
	cmd := i.cmd(i.t.Context(), arg)
	in, err := cmd.StdinPipe()
	if err != nil {
		i.t.Fatal("client input")
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		i.t.Fatal("client output")
	}
	if cmd.Start() != nil {
		in.Close()
		out.Close()
		i.t.Fatal("client start")
	}
	c := newPeer(i.t, native, out, in)
	stop := sync.OnceFunc(func() {
		cmd.Process.Kill()
		in.Close()
		<-c.done
		cmd.Wait()
	})
	return c, stop
}

func (c *peer) editor(kind string) {
	c.hello(kind, "editor.register", "editor.open", "editor.state", "edit.stage", "job.list", "events.resume", "job.changed")
	c.ask("editor.register", object{"surface": kind, "actions": []string{"open", "state"}})
}
