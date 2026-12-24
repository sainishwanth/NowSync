package service

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/sainishwanth/NowSync/internal/ipc"
	"github.com/sainishwanth/NowSync/internal/store"
)

type Options struct {
	Dir       string // of the local endpoint
	Queue     string // independent of the runtime directory
	Config    string
	Workspace string // used when the configuration names none
	Version   string
}

func Run(ctx context.Context, o Options) error {
	return withOwner(o.Queue, func(s *store.Store) error {
		if ctx.Err() != nil {
			return nil
		}
		l, err := listen(o.Dir)
		if err != nil {
			return err
		}
		return serve(ctx, l, newHub(s, o), 5*time.Second)
	})
}

func listen(dir string) (net.Listener, error) {
	if err := ipc.RemoveStale(dir); err != nil {
		return nil, err
	}
	return ipc.Listen(dir)
}

func withOwner(path string, fn func(*store.Store) error) (result error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	f, err := acquire(path + ".lock")
	if err != nil {
		return err
	}
	defer f.Close()
	s, err := store.Open(path)
	if err != nil {
		return err
	}
	defer func() { result = errors.Join(result, s.Close()) }()
	if err = s.Recover(); err != nil {
		return err
	}
	// Leftovers never keep the service from starting. The next start tries again.
	s.Clean(time.Now())
	return fn(s)
}

const maxSessions = 32

func serve(ctx context.Context, l net.Listener, h *hub, timeout time.Duration) error {
	ctx, cancel := context.WithCancel(ctx)
	h.stop = cancel
	closed := make(chan struct{})
	context.AfterFunc(ctx, func() { l.Close(); close(closed) })
	var wg sync.WaitGroup
	defer func() { cancel(); <-closed; wg.Wait() }()
	slots := make(chan struct{}, maxSessions)
	for {
		c, e := l.Accept()
		if e != nil {
			if ctx.Err() != nil {
				return nil
			}
			return e
		}
		select {
		case slots <- struct{}{}:
			wg.Go(func() { defer func() { <-slots }(); session(ctx, c, h, timeout) })
		default:
			c.Close()
		}
	}
}
