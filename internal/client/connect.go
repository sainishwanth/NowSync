package client

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"syscall"
	"time"

	"github.com/sainishwanth/NowSync/internal/ipc"
	"github.com/sainishwanth/NowSync/internal/paths"
)

var (
	ErrStopped    = errors.New("service not running")
	ErrStarting   = errors.New("service starting")
	ErrPermission = errors.New("permission refused")
	ErrEndpoint   = errors.New("cannot reach local endpoint")
)

func Probe(ctx context.Context) (*Client, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	l, e := paths.Resolve()
	if e != nil {
		return nil, e
	}
	c, e := ipc.Dial(ctx, l.Dir)
	if e != nil {
		if errors.Is(e, os.ErrPermission) {
			return nil, ErrPermission
		}
		if errors.Is(e, os.ErrNotExist) || errors.Is(e, syscall.ECONNREFUSED) {
			if pid, _ := l.Owner(); pid != 0 {
				return nil, ErrStarting
			}
			return nil, ErrStopped
		}
		return nil, ErrEndpoint
	}
	session, e := hello(ctx, c)
	if e != nil {
		c.Close()
	}
	return session, e
}

const (
	ExitOwned      = 3
	ExitPermission = 4
	ExitStart      = 6
	ExitQueue      = 7
)

var ErrQueue = errors.New("daemon failed to open queue: check schema and private file modes")
var ErrFailed = errors.New("daemon failed to start: check queue schema, file permissions and local endpoint")

func launch() (<-chan int, error) {
	exe, e := os.Executable()
	if e != nil {
		return nil, errors.New("cannot locate nowsync executable")
	}
	cmd := exec.Command(exe, "daemon")
	detach(cmd)
	if e = cmd.Start(); e != nil {
		if errors.Is(e, os.ErrPermission) {
			return nil, ErrPermission
		}
		return nil, errors.New("cannot launch nowsync daemon")
	}
	exited := make(chan int, 1)
	go func() { cmd.Wait(); exited <- cmd.ProcessState.ExitCode() }()
	return exited, nil
}

func Connect(ctx context.Context) (*Client, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	c, e := Probe(ctx)
	var exited <-chan int
	switch e {
	case ErrStopped:
		exited, e = launch()
		if e != nil {
			return nil, e
		}
	case ErrStarting:
	default:
		return c, e
	}
	return waitReady(ctx, exited)
}

func waitReady(ctx context.Context, exited <-chan int) (*Client, error) {
	for delay := 10 * time.Millisecond; ; delay = min(delay*2, 250*time.Millisecond) {
		select {
		case <-ctx.Done():
			if ctx.Err() == context.Canceled {
				return nil, ctx.Err()
			}
			return nil, ErrStarting
		case code := <-exited:
			exited = nil
			switch code {
			case ExitOwned: // Another client won the cold start.
			case ExitPermission:
				return nil, ErrPermission
			case ExitQueue:
				return nil, ErrQueue
			default:
				return nil, ErrFailed
			}
		case <-time.After(delay):
		}
		c, e := Probe(ctx)
		if e == ErrStopped && exited == nil {
			return nil, ErrFailed
		}
		if e != ErrStopped && e != ErrStarting {
			return c, e
		}
	}
}
