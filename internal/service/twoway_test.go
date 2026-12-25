package service

import (
	"context"
	"net"
	"testing"
	"time"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

func TestBrowserLeavesDuringRead(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	b.on("provider.read", silent)
	c := cliFor(t, h)
	c.send("field.open", openWith("none"))
	b.request("provider.read")
	b.conn.Close()
	if f, ok := c.receive("field.open").(*p.Failure); !ok || f.Error.Data.Outcome != "provider_disconnected" {
		t.Fatalf("%+v", f)
	}
	waitFor(t, func() bool { h.mu.Lock(); defer h.mu.Unlock(); return len(h.registrations) == 0 })
	c.refused("field.open", openWith("none"), "provider_unavailable")
}

func TestDeadlineAndLateReply(t *testing.T) {
	h := hubFor(t)
	h.wait.read = 20 * time.Millisecond
	b := browserFor(t, h, userA, "7", "one")
	release := make(chan struct{})
	b.on("provider.read", func(string) string { <-release; return result(field(userA, "6", "late"))("") })
	b.refused("field.open", openWith("none"), "timeout")
	close(release)
	h.wait.read = 5 * time.Second
	b.on("provider.read", result(field(userA, "7", "one")))
	if got := b.open("none"); got.Revision != "7" || text(t, got.Path) != "one" {
		t.Fatalf("matched a late reply: %+v", got)
	}
}

func TestCallerLeaves(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	b.on("provider.read", silent)
	c := cliFor(t, h)
	c.send("field.open", openWith("none"))
	b.request("provider.read")
	c.conn.Close()
	// The abandoned read must release the field for the next caller.
	b.on("provider.read", result(field(userA, "7", "one")))
	if got := b.open("none"); got.State != "created" {
		t.Fatalf("%+v", got)
	}
}

func TestBusy(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	release := make(chan struct{})
	b.on("provider.read", func(string) string { <-release; return result(field(userA, "7", "one"))("") })
	c := cliFor(t, h)
	for range maxWork {
		c.send("field.open", openWith("none"))
	}
	c.refused("field.open", openWith("none"), "busy")
	// Quick requests still get through while the slow ones wait.
	c.refused("job.inspect", `{"jobId":"9"}`, "job_not_found")
	close(release)
	for range maxWork {
		if _, ok := c.receive("field.open").(*p.FieldOpenReply); !ok {
			t.Fatal("lost a waiting request")
		}
	}
}

func TestCallLimit(t *testing.T) {
	a, b := net.Pipe()
	defer b.Close()
	c := newPeer(a, time.Second)
	defer a.Close()
	go func() {
		for {
			if _, err := p.ReadFrame(b); err != nil {
				return
			}
		}
	}()
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, maxCalls)
	for range maxCalls {
		go func() {
			_, err := c.Call(ctx, "editor.state", p.EditorStateParams{Path: "/w"})
			done <- err
		}()
	}
	waitFor(t, func() bool { c.mu.Lock(); defer c.mu.Unlock(); return len(c.waiting) == maxCalls })
	if _, err := c.Call(ctx, "editor.state", p.EditorStateParams{Path: "/w"}); err == nil || err.Error() != "busy" {
		t.Fatal(err)
	}
	cancel()
	for range maxCalls {
		if err := <-done; err != context.Canceled {
			t.Fatal(err)
		}
	}
	if c.mu.Lock(); len(c.waiting) != 0 {
		t.Fatal("leaked")
	}
	c.mu.Unlock()
}

func TestKinds(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	path := b.open("none").Path
	for method, params := range map[string]string{
		"field.diff": pathParams(path), "field.refresh": pathParams(path), "workspace.resolve": pathParams(path), "service.stop": `{}`, "service.inspect": `{}`,
		"job.export": `{"jobId":"1"}`, "job.discard": `{"jobId":"1"}`, "job.abandon": `{"jobId":"1"}`, "editor.register": `{"surface":"neovim","actions":["open","state"]}`,
		"provider.read":    `{` + target + `,"fields":["script"]}`,
		"provider.capture": `{` + target + `,"updateSetId":"` + userA + `"}`,
	} {
		b.refused(method, params, "unsupported")
	}
	cliFor(t, h).refused("provider.register", instance(userA), "unsupported")
	e := editorFor(t, h, "neovim")
	e.refused("editor.register", `{"surface":"vscode","actions":["open","state"]}`, "invalid_params")
	e.refused("editor.register", `{"surface":"neovim","actions":["open"]}`, "invalid_params")
	// A browser that cannot answer reads is no provider.
	half := connect(t, h, "browser", "provider.register")
	half.refused("provider.register", instance(userA), "unsupported")
}

// Provider operations belong to browsers, and only editors and CLI can push.
func TestReservedOperations(t *testing.T) {
	for _, kind := range []string{"browser", "neovim", "vscode", "cli"} {
		for _, c := range available(kind) {
			switch c.Name {
			case "edit.stage", "edit.commit":
				if kind != "browser" {
					continue
				}
			case "provider.update", "provider.capture":
				if kind == "browser" {
					continue
				}
			default:
				continue
			}
			{
				t.Error(kind, "offers", c.Name)
			}
		}
	}
}

func TestStrayReply(t *testing.T) {
	h := hubFor(t)
	c := cliFor(t, h)
	c.write(`{"jsonrpc":"2.0","id":"s99","result":{}}`)
	c.write(`{"jsonrpc":"2.0","id":true,"result":{}}`)
	c.refused("job.inspect", `{"jobId":"9"}`, "job_not_found")
}

func TestInspect(t *testing.T) {
	h := hubFor(t)
	b := browserFor(t, h, userA, "7", "one")
	e := editorFor(t, h, "vscode")
	e.register("vscode")
	c := cliFor(t, h)
	r, ok := c.ask("service.inspect", `{}`).(*p.ServiceInspectReply)
	if !ok || r.Result.Version != "test" || len(r.Result.Browsers) != 1 || len(r.Result.Editors) != 1 || r.Result.Editors[0].Surface != "vscode" || *r.Result.WorkspaceRoot != h.options.Workspace {
		t.Fatalf("%+v", r)
	}
	if got := r.Result.Browsers[0].Instances; len(got) != 1 || got[0].Instance.User.ID != userA || got[0].Problem != nil {
		t.Fatalf("%+v", got)
	}
	b.on("provider.identity", refuse("not_signed_in"))
	r = c.ask("service.inspect", `{}`).(*p.ServiceInspectReply)
	if got := r.Result.Browsers[0].Instances; got[0].Problem == nil || *got[0].Problem != "not_signed_in" {
		t.Fatalf("%+v", got)
	}
}

func TestStop(t *testing.T) {
	h := hubFor(t)
	l := &pipes{make(chan net.Conn), make(chan struct{})}
	done := make(chan error, 1)
	go func() { done <- serve(t.Context(), l, h, time.Second) }()
	c := l.connect(t)
	exchange(t, c, hello, "session.hello")
	if r, ok := exchange(t, c, `{"jsonrpc":"2.0","id":1,"method":"service.stop","params":{}}`, "service.stop").(*p.ServiceStopReply); !ok || !r.Result.Stopping {
		t.Fatal("refused")
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("still running")
	}
}
