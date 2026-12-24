package service

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
	"github.com/sainishwanth/NowSync/internal/ipc"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
)

func TestOwnerChild(t *testing.T) {
	path := os.Getenv("NOWSYNC_TEST_QUEUE")
	if path == "" {
		return
	}
	fmt.Println("ready")
	if _, err := io.ReadFull(os.Stdin, make([]byte, 1)); err != nil {
		t.Fatal(err)
	}
	err := withOwner(path, func(s *store.Store) error {
		j, err := s.Job(1)
		if err != nil {
			return err
		}
		for _, event := range []domain.Event{domain.Check, domain.ChecksPassed, domain.Approve} {
			j, err = s.Advance(1, j.State, j.Version, event)
			if err != nil {
				return err
			}
		}
		if _, err = s.Dispatch(1, j.Version, func(domain.Update) error { return nil }); err != nil {
			return err
		}
		if dir := os.Getenv("NOWSYNC_TEST_SOCKET"); dir != "" {
			l, err := ipc.Listen(dir)
			if err != nil {
				return err
			}
			defer l.Close()
		}
		fmt.Println("owner")
		_, err = io.ReadFull(os.Stdin, make([]byte, 1))
		return err
	})
	if errors.Is(err, ErrAlreadyRunning) {
		fmt.Println("loser")
		return
	}
	t.Fatal(err)
}

func TestOwnerRestart(t *testing.T) {
	for _, native := range []bool{false, true} {
		t.Run(fmt.Sprintf("native=%t", native), func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
			defer cancel()
			root := t.TempDir()
			if native && runtime.GOOS != "windows" {
				var err error
				root, err = os.MkdirTemp("/tmp", "ns")
				if err != nil {
					t.Fatal(err)
				}
				defer os.RemoveAll(root)
			}
			path := filepath.Join(root, "private", "queue")
			if err := seed(t, path).Close(); err != nil {
				t.Fatal(err)
			}
			dir := ""
			if native {
				dir = root
			}
			type child struct {
				cmd   *exec.Cmd
				start io.WriteCloser
				out   *bufio.Scanner
			}
			var children []child
			for range 3 {
				cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestOwnerChild$")
				cmd.Env = append(os.Environ(), "NOWSYNC_TEST_QUEUE="+path, "NOWSYNC_TEST_SOCKET="+dir)
				in, err := cmd.StdinPipe()
				if err != nil {
					t.Fatal(err)
				}
				out, err := cmd.StdoutPipe()
				if err != nil {
					t.Fatal(err)
				}
				if err = cmd.Start(); err != nil {
					t.Fatal(err)
				}
				defer func() {
					if cmd.ProcessState == nil {
						cmd.Process.Kill()
						cmd.Wait()
					}
				}()
				scan := bufio.NewScanner(out)
				if !scan.Scan() || scan.Text() != "ready" {
					t.Fatal("child not ready")
				}
				children = append(children, child{cmd, in, scan})
			}
			for _, c := range children {
				if _, err := c.start.Write([]byte{1}); err != nil {
					t.Fatal(err)
				}
			}
			var owner *exec.Cmd
			for _, c := range children {
				if !c.out.Scan() {
					t.Fatal("child exited")
				}
				switch c.out.Text() {
				case "owner":
					if owner != nil {
						t.Fatal("two owners")
					}
					owner = c.cmd
				case "loser":
					if err := c.cmd.Wait(); err != nil {
						t.Fatal(err)
					}
				default:
					if c.out.Scan() {
						t.Log("child reported", c.out.Text())
					}
					t.Fatal("child failed to start")
				}
			}
			if owner == nil {
				t.Fatal("no owner")
			}
			if err := owner.Process.Kill(); err != nil {
				t.Fatal(err)
			}
			if owner.Wait() == nil {
				t.Fatal("owner exited normally")
			}
			err := withOwner(path, func(s *store.Store) error {
				j, err := s.Job(1)
				if err != nil {
					return err
				}
				if j.State != domain.Unknown || j.Update.Value != domain.Freeze([]byte("fixture")) {
					t.Fatal("lost snapshot or replayed dispatch")
				}
				var c net.Conn
				if native {
					l, err := listen(dir)
					if err != nil {
						return err
					}
					runCtx, stop := context.WithCancel(ctx)
					done := make(chan error, 1)
					go func() { done <- serve(runCtx, l, newHub(s, Options{}), time.Second) }()
					defer func() {
						stop()
						if err := <-done; err != nil {
							t.Error(err)
						}
					}()
					c, err = ipc.Dial(ctx, dir)
					if err != nil {
						return err
					}
					defer c.Close()
					c.SetDeadline(time.Now().Add(5 * time.Second))
				} else {
					c = client(t, s)
					defer c.Close()
				}
				exchange(t, c, hello, "session.hello")
				if exchange(t, c, inspect, "job.inspect").(*p.JobInspectReply).Result.State != "unknown" {
					t.Fatal("not recovered")
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
		})
	}
}
