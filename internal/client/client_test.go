package client

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/paths"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

func TestHandshake(t *testing.T) {
	for _, tc := range []struct{ body, want string }{
		{`"result":{"major":2,"minor":0,"enabled":[],"disabled":[]}`, "upgrade client"},
		{`"error":{"code":-32000,"message":"hidden","data":{"outcome":"incompatible_major","upgrade":"server"}}`, "upgrade server"},
		{`"result":{"major":1,"minor":0,"enabled":[],"disabled":[]}`, ""},
	} {
		a, b := net.Pipe()
		go func() {
			defer b.Close()
			p.ReadFrame(b)
			p.WriteFrame(b, []byte(`{"jsonrpc":"2.0","id":1,`+tc.body+`}`))
		}()
		_, err := hello(t.Context(), a)
		a.Close()
		if tc.want == "" && err != nil || tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want)) {
			t.Fatal(tc.want, err)
		}
	}
}

func TestUnavailable(t *testing.T) {
	c := new(Client)
	if _, e := c.Job(t.Context(), "1"); e != ErrUpgradeServer {
		t.Fatal(e)
	}
	if _, e := c.Events(t.Context(), 0); e != ErrUpgradeServer {
		t.Fatal(e)
	}
}

func TestProbeAbsent(t *testing.T) {
	base := t.TempDir()
	if runtime.GOOS != "windows" {
		var e error
		base, e = os.MkdirTemp("/tmp", "ns")
		if e != nil {
			t.Fatal(e)
		}
		defer os.RemoveAll(base)
	}
	t.Setenv("NOWSYNC_ROOT", filepath.Join(base, "missing"))
	if _, e := Probe(t.Context()); e != ErrStopped {
		t.Fatal(e)
	}
}

func TestCanceled(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, e := Connect(ctx); e != context.Canceled {
		t.Fatal(e)
	}
}

func TestRequests(t *testing.T) {
	a, b := net.Pipe()
	defer a.Close()
	go func() {
		defer b.Close()
		for _, result := range []string{
			`{"major":1,"minor":0,"enabled":[{"name":"job.inspect","version":1},{"name":"events.resume","version":1}],"disabled":[]}`,
			`{"state":"staged","evidence":[],"extra":"hidden"}`,
			`{"changes":[{"cursor":1,"jobId":"1","state":"staged"}],"cursor":1,"refresh":false}`,
		} {
			frame, e := p.ReadFrame(b)
			if e != nil {
				return
			}
			if _, e = p.DecodeRequest(frame); e != nil {
				return
			}
			if p.WriteFrame(b, []byte(`{"jsonrpc":"2.0","id":1,"result":`+result+`}`)) != nil {
				return
			}
		}
	}()
	c, e := hello(t.Context(), a)
	if e != nil {
		t.Fatal(e)
	}
	if state, e := c.Job(t.Context(), "1"); e != nil || state != "staged" {
		t.Fatal(state, e)
	}
	if page, e := c.Events(t.Context(), 0); e != nil || page.Cursor != 1 {
		t.Fatal(e)
	}
}

func TestLostOwner(t *testing.T) {
	base := t.TempDir()
	if runtime.GOOS != "windows" {
		var e error
		base, e = os.MkdirTemp("/tmp", "ns")
		if e != nil {
			t.Fatal(e)
		}
		defer os.RemoveAll(base)
	}
	t.Setenv("NOWSYNC_ROOT", filepath.Join(base, "private"))
	l, e := paths.Resolve()
	if e != nil {
		t.Fatal(e)
	}
	f, e := l.Claim()
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	go func() { time.Sleep(30 * time.Millisecond); f.Close() }()
	if _, e = waitReady(ctx, nil); e != ErrFailed {
		t.Fatal(e)
	}
}
