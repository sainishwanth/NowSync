package service

import (
	"context"
	"encoding/json/v2"
	"errors"
	"io"
	"net"
	"path/filepath"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
)

const hello = `{"jsonrpc":"2.0","id":0,"method":"session.hello","params":{"major":1,"minor":3,"kind":"cli","clientId":"dev","wanted":[{"name":"session.hello","version":1},{"name":"job.inspect","version":1},{"name":"events.resume","version":1},{"name":"edit.stage","version":1}]}}`

func exchange(t *testing.T, c net.Conn, q, method string) any {
	t.Helper()
	if err := p.WriteFrame(c, []byte(q)); err != nil {
		t.Fatal(err)
	}
	b, e := p.ReadFrame(c)
	if e != nil {
		t.Fatal(e)
	}
	r, e := p.DecodeReply(method, b)
	if e != nil {
		t.Fatal(e)
	}
	return r
}

func client(t *testing.T, s *store.Store) net.Conn {
	a, b := net.Pipe()
	done := make(chan struct{})
	go func() { session(t.Context(), a, newHub(s, Options{}), time.Second); close(done) }()
	b.SetDeadline(time.Now().Add(3 * time.Second))
	t.Cleanup(func() {
		b.Close()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Error("session leaked")
		}
	})
	return b
}

func TestHello(t *testing.T) {
	r := exchange(t, client(t, nil), hello, "session.hello").(*p.SessionHelloReply)
	b, _ := json.Marshal(r.Result.Enabled)
	if string(r.ID) != "0" || string(b) != `[{"name":"session.hello","version":1},{"name":"job.inspect","version":1},{"name":"events.resume","version":1},{"name":"edit.stage","version":1}]` || len(r.Result.Disabled) != 0 {
		t.Fatal("capabilities")
	}
}

func TestMismatch(t *testing.T) {
	for major, side := range map[string]string{"0": "client", "2": "server"} {
		c := client(t, nil)
		r := exchange(t, c, `{"jsonrpc":"2.0","id":"q","method":"session.hello","params":{"major":`+major+`}}`, "session.hello").(*p.Failure)
		if string(r.ID) != `"q"` || r.Error.Data.Outcome != "incompatible_major" || *r.Error.Data.Upgrade != side {
			t.Fatal("upgrade")
		}
		if _, err := p.ReadFrame(c); err != io.EOF {
			t.Fatal("expected disconnect", err)
		}
	}
}

func TestRefusals(t *testing.T) {
	c := client(t, nil)
	exchange(t, c, hello, "session.hello")
	for _, tc := range []struct {
		q, id string
		code  int32
	}{
		{"{", "null", -32700},
		{`{"jsonrpc":"2.0","id":null,"method":"job.inspect"}`, "null", -32600},
		{`{"jsonrpc":"2.0","id":3,"method":"missing","params":{}}`, "3", -32601},
		{`{"jsonrpc":"2.0","id":4,"method":"job.inspect","params":{}}`, "4", -32602},
		{`{"jsonrpc":"2.0","id":5,"method":"edit.review","params":{"jobId":"1"}}`, "5", -32002},
	} {
		r := exchange(t, c, tc.q, "job.inspect").(*p.Failure)
		if string(r.ID) != tc.id || r.Error.Code != tc.code {
			t.Error(tc.code, "unexpected error")
		}
	}
}

func TestHandshakeGate(t *testing.T) {
	c := client(t, nil)
	r := exchange(t, c, `{"jsonrpc":"2.0","id":8,"method":"job.inspect","params":{"jobId":"1"}}`, "job.inspect").(*p.Failure)
	if r.Error.Code != -32600 {
		t.Fatal("expected handshake refusal")
	}
	if _, err := p.ReadFrame(c); err != io.EOF {
		t.Fatal("expected disconnect")
	}
}

func seed(t *testing.T, path string) *store.Store {
	s, e := store.Open(path)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { s.Close() })
	target, e := domain.NewTarget("https://acmedev.service-now.com", "sys_script_include", "11111111111111111111111111111111", "script")
	if e != nil {
		t.Fatal(e)
	}
	_, e = s.Stage("dev", domain.Update{Target: target, Identity: domain.Identity{Principal: "dev", Generation: "1", Scope: "app", UpdateSet: "set"}, Operation: "a", Base: "b", Value: domain.Freeze([]byte("fixture"))})
	if e != nil {
		t.Fatal(e)
	}
	return s
}

const inspect = `{"jsonrpc":"2.0","id":1,"method":"job.inspect","params":{"jobId":"1"}}`

func TestReads(t *testing.T) {
	s := seed(t, filepath.Join(t.TempDir(), "private", "queue"))
	c := client(t, s)
	exchange(t, c, hello, "session.hello")
	if e := p.WriteFrame(c, []byte(`{"jsonrpc":"2.0","method":"edit.review","params":{"jobId":"1"}}`)); e != nil {
		t.Fatal(e)
	}
	r, ok := exchange(t, c, inspect, "job.inspect").(*p.JobInspectReply)
	if !ok || r.Result.State != "staged" || len(r.Result.Evidence) != 0 {
		t.Fatal("missing staged job")
	}
}

func TestResume(t *testing.T) {
	s := seed(t, filepath.Join(t.TempDir(), "private", "queue"))
	c := client(t, s)
	exchange(t, c, hello, "session.hello")
	r, ok := exchange(t, c, `{"jsonrpc":"2.0","id":3,"method":"events.resume","params":{"cursor":0}}`, "events.resume").(*p.EventsResumeReply)
	if !ok || r.Result.Refresh || len(r.Result.Changes) != 1 || r.Result.Changes[0] != (p.Change{Cursor: 1, JobID: "1", State: "staged"}) {
		t.Fatal("missing outbox event")
	}
	if r.Result.Cursor != 1 {
		t.Fatal("no cursor to resume from")
	}
	// The outbox has moved past this client, or never reached it: it must learn
	// where to continue, or it would refresh forever.
	r, ok = exchange(t, c, `{"jsonrpc":"2.0","id":4,"method":"events.resume","params":{"cursor":9}}`, "events.resume").(*p.EventsResumeReply)
	if !ok || !r.Result.Refresh || r.Result.Cursor != 1 {
		t.Fatal("refresh without a cursor")
	}
}

func TestExpiredRead(t *testing.T) {
	s := seed(t, filepath.Join(t.TempDir(), "private", "queue"))
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := s.StatusContext(ctx, 1); !errors.Is(err, context.Canceled) {
		t.Fatal("inspect ignored deadline")
	}
	if _, err := s.ResumeContext(ctx, 0); !errors.Is(err, context.Canceled) {
		t.Fatal("resume ignored deadline")
	}
}

func TestUnknownMethodReply(t *testing.T) {
	c := client(t, nil)
	exchange(t, c, hello, "session.hello")
	r := exchange(t, c, `{"jsonrpc":"2.0","id":1,"method":"missing","params":{}}`, "missing").(*p.Failure)
	if r.Error.Code != -32601 {
		t.Fatal("wrong error")
	}
}
