package service

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
)

func TestLoser(t *testing.T) {
	d := t.TempDir()
	path := filepath.Join(d, "queue")
	f, e := acquire(path + ".lock")
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	if e = Run(t.Context(), Options{Dir: d, Queue: path}); !errors.Is(e, ErrAlreadyRunning) {
		t.Fatal(e)
	}
	if _, e = os.Stat(path); !os.IsNotExist(e) {
		t.Fatal("opened store")
	}
}

type pipes struct {
	incoming chan net.Conn
	closed   chan struct{}
}

func (l *pipes) Accept() (net.Conn, error) {
	select {
	case c := <-l.incoming:
		return c, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}

func (l *pipes) Close() error   { close(l.closed); return nil }
func (l *pipes) Addr() net.Addr { return nil }
func (l *pipes) connect(t *testing.T) net.Conn {
	a, b := net.Pipe()
	t.Cleanup(func() { b.Close() })
	b.SetDeadline(time.Now().Add(3 * time.Second))
	select {
	case l.incoming <- a:
	case <-time.After(time.Second):
		t.Fatal("accept stalled")
	}
	return b
}

func TestShutdown(t *testing.T) {
	for _, phase := range []string{"before", "idle", "writing", "after"} {
		t.Run(phase, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			l := &pipes{make(chan net.Conn), make(chan struct{})}
			done := make(chan error, 1)
			go func() { done <- serve(ctx, l, newHub(nil, Options{}), 100*time.Millisecond) }()
			if phase != "before" {
				c := l.connect(t)
				if phase == "writing" {
					if err := p.WriteFrame(c, []byte(hello)); err != nil {
						t.Fatal(err)
					}
				}
				if phase == "after" {
					exchange(t, c, hello, "session.hello")
				}
				exchange(t, l.connect(t), hello, "session.hello")
			}
			cancel()
			select {
			case err := <-done:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("shutdown stalled")
			}
		})
	}
}

func TestLimits(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	l := &pipes{make(chan net.Conn), make(chan struct{})}
	done := make(chan error, 1)
	go func() { done <- serve(ctx, l, newHub(nil, Options{}), time.Second) }()
	defer func() { cancel(); <-done }()
	var idle net.Conn
	for range maxSessions {
		idle = l.connect(t)
	}
	if _, e := p.ReadFrame(l.connect(t)); e != io.EOF {
		t.Fatal("session cap", e)
	}
	if _, e := p.ReadFrame(idle); e != io.EOF {
		t.Fatal("idle handshake", e)
	}
}

func TestFiftyLaunches(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	l := &pipes{make(chan net.Conn), make(chan struct{})}
	queue := filepath.Join(t.TempDir(), "private", "queue")
	gate := make(chan struct{})
	results := make(chan error, 50)
	for range 50 {
		go func() {
			<-gate
			results <- withOwner(queue, func(s *store.Store) error {
				return serve(ctx, l, newHub(s, Options{}), 5*time.Second)
			})
		}()
	}
	close(gate)
	remaining := 50
	defer func() {
		cancel()
		for range remaining {
			if err := <-results; err != nil {
				t.Error(err)
			}
		}
	}()
	for range 49 {
		select {
		case err := <-results:
			remaining--
			if !errors.Is(err, ErrAlreadyRunning) {
				t.Fatal("expected one owner", err)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("multiple owners or stalled launch")
		}
	}
	var clients []net.Conn
	for range 50 {
		clients = append(clients, l.connect(t))
	}
	for _, c := range clients {
		exchange(t, c, hello, "session.hello")
	}
}
