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

// Run uses a stable, private queue path independent of the runtime directory.
func Run(ctx context.Context, dir, path string) error {
	return withOwner(path, func(s *store.Store) error {
		if ctx.Err() != nil {
			return nil
		}
		l, err := listen(dir)
		if err != nil {
			return err
		}
		return serve(ctx, l, s, 5*time.Second)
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
	return fn(s)
}

const maxSessions = 32

func serve(ctx context.Context, l net.Listener, s *store.Store, timeout time.Duration) error {
	ctx, cancel := context.WithCancel(ctx)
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
			wg.Go(func() { defer func() { <-slots }(); session(ctx, c, s, timeout) })
		default:
			c.Close()
		}
	}
}
