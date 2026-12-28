package service

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"net"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
)

const (
	origin = "https://acmedev.service-now.com"
	recID  = "11111111111111111111111111111111"
	userA  = "22222222222222222222222222222222"
	userB  = "33333333333333333333333333333333"
	secret = "gs.info('private text')"
	target = `"origin":"` + origin + `","table":"sys_script_include","recordId":"` + recID + `"`
)

// party is a client that keeps answering while its own requests are open.
type party struct {
	t       *testing.T
	conn    net.Conn
	writing sync.Mutex
	replies chan []byte
	seen    chan string // requests from the service, as "method params"
	gone    chan struct{}
	mu      sync.Mutex
	answers map[string]func(params string) string
	id      int
}

func (c *party) on(method string, answer func(params string) string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.answers[method] = answer
}

func result(body string) func(string) string {
	return func(string) string { return `"result":` + body }
}
func refuse(outcome string) func(string) string {
	return func(string) string {
		return `"error":{"code":-32000,"message":"` + secret + `","data":{"outcome":"` + outcome + `"}}`
	}
}
func silent(string) string { return "" }

func hubFor(t *testing.T) *hub {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s, err := store.Open(filepath.Join(dir, "private", "queue"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	h := newHub(s, Options{Config: filepath.Join(dir, "config.json"), Workspace: filepath.Join(dir, "w"), Version: "test"})
	h.wait = waits{read: 5 * time.Second, identity: 5 * time.Second, open: 5 * time.Second, state: 5 * time.Second, overlaps: 5 * time.Second}
	return h
}

func connect(t *testing.T, h *hub, kind string, wants ...string) *party {
	t.Helper()
	a, b := net.Pipe()
	c := &party{t: t, conn: b, replies: make(chan []byte, 64), seen: make(chan string, 64), gone: make(chan struct{}), answers: map[string]func(string) string{}}
	done := make(chan struct{})
	go func() { session(t.Context(), a, h, 5*time.Second); close(done) }()
	go c.read()
	t.Cleanup(func() {
		b.Close()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("session leaked")
		}
	})
	var list []string
	for _, name := range wants {
		list = append(list, `{"name":"`+name+`","version":1}`)
	}
	hello := c.ask("session.hello", `{"major":1,"minor":1,"kind":"`+kind+`","clientId":"`+kind+`-1","wanted":[`+strings.Join(list, ",")+`]}`)
	if r, ok := hello.(*p.SessionHelloReply); !ok || len(r.Result.Enabled) != len(wants) {
		t.Fatalf("hello: %+v", hello)
	}
	return c
}

func (c *party) read() {
	defer close(c.gone)
	for {
		b, err := p.ReadFrame(c.conn)
		if err != nil {
			return
		}
		if p.IsReply(b) {
			c.replies <- b
			continue
		}
		var q struct {
			ID     jsontext.Value `json:"id"`
			Method string         `json:"method"`
			Params jsontext.Value `json:"params"`
		}
		if _, err := p.DecodeRequest(b); err != nil || json.Unmarshal(b, &q) != nil {
			c.t.Error("the service sent an invalid request")
			return
		}
		c.seen <- q.Method + " " + string(q.Params)
		c.mu.Lock()
		answer := c.answers[q.Method]
		c.mu.Unlock()
		if answer == nil {
			c.t.Error("unexpected request", q.Method)
			return
		}
		// Answer beside the reader, as a real client would.
		go func() {
			if body := answer(string(q.Params)); body != "" {
				c.write(`{"jsonrpc":"2.0","id":` + string(q.ID) + `,` + body + `}`)
			}
		}()
	}
}

func (c *party) write(wire string) {
	c.writing.Lock()
	defer c.writing.Unlock()
	p.WriteFrame(c.conn, []byte(wire))
}

func (c *party) send(method, params string) {
	c.id++
	c.write(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"method":"%s","params":%s}`, c.id, method, params))
}

func (c *party) receive(method string) any {
	c.t.Helper()
	select {
	case b := <-c.replies:
		if strings.Contains(string(b), "private") && strings.Contains(string(b), `"error"`) {
			c.t.Error("script text in an error")
		}
		reply, err := p.DecodeReply(method, b)
		if err != nil {
			c.t.Fatal("invalid reply to", method)
		}
		return reply
	case <-c.gone:
		c.t.Fatal("disconnected during", method)
	case <-time.After(15 * time.Second):
		c.t.Fatal("no reply to", method)
	}
	return nil
}

func (c *party) ask(method, params string) any {
	c.t.Helper()
	c.send(method, params)
	return c.receive(method)
}

func (c *party) refused(method, params, outcome string) p.ErrorData {
	c.t.Helper()
	reply := c.ask(method, params)
	f, ok := reply.(*p.Failure)
	if !ok || f.Error.Data.Outcome != outcome {
		c.t.Fatalf("%s: got %+v, want %s", method, reply, outcome)
	}
	return f.Error.Data
}

func (c *party) request(method string) string {
	c.t.Helper()
	select {
	case got := <-c.seen:
		if name, params, _ := strings.Cut(got, " "); name == method {
			return params
		}
		c.t.Fatal("got", got, "want", method)
	case <-time.After(10 * time.Second):
		c.t.Fatal("no request", method)
	}
	return ""
}

func instance(user string) string {
	return `{"origin":"` + origin + `","user":{"id":"` + user + `","name":"Dev"},"production":false}`
}

func field(user, revision, text string) string {
	b, err := json.Marshal(text)
	if err != nil {
		panic(err)
	}
	return `{` + target + `,"userId":"` + user + `","name":"Greeting","revision":"` + revision + `","scope":{"id":"global","name":"global"},"fields":[{"field":"script","access":"present","text":` + string(b) + `}]}`
}

func browserFor(t *testing.T, h *hub, user, revision, text string) *party {
	t.Helper()
	c := connect(t, h, "browser", "provider.register", "provider.read", "provider.identity", "field.open")
	c.on("provider.read", result(field(user, revision, text)))
	c.on("provider.identity", result(instance(user)))
	if _, ok := c.ask("provider.register", instance(user)).(*p.ProviderRegisterReply); !ok {
		t.Fatal("not registered")
	}
	return c
}

func editorFor(t *testing.T, h *hub, kind string) *party {
	t.Helper()
	c := connect(t, h, kind, "editor.register", "editor.open", "editor.state", "field.refresh", "field.diff", "workspace.resolve")
	c.on("editor.open", result(`{"opened":true}`))
	c.on("editor.state", result(`{"open":true,"unsaved":false}`))
	return c
}

func (c *party) register(kind string) {
	c.t.Helper()
	if r, ok := c.ask("editor.register", `{"surface":"`+kind+`","actions":["open","state"]}`).(*p.EditorRegisterReply); !ok || r.Result.WorkspaceRoot == "" {
		c.t.Fatal("not registered")
	}
}

func cliFor(t *testing.T, h *hub) *party {
	t.Helper()
	return connect(t, h, "cli", "field.open", "field.refresh", "field.diff", "workspace.resolve", "service.inspect", "service.stop", "job.export", "job.discard")
}

func openWith(editor string) string {
	return `{` + target + `,"field":"script","preferredEditor":"` + editor + `"}`
}

func (c *party) open(editor string) p.FieldOpenResult {
	c.t.Helper()
	reply := c.ask("field.open", openWith(editor))
	r, ok := reply.(*p.FieldOpenReply)
	if !ok {
		c.t.Fatalf("open: %+v", reply)
	}
	return r.Result
}

func (c *party) refresh(path string) p.FieldRefreshResult {
	c.t.Helper()
	reply := c.ask("field.refresh", pathParams(path))
	r, ok := reply.(*p.FieldRefreshReply)
	if !ok {
		c.t.Fatalf("refresh: %+v", reply)
	}
	return r.Result
}

func pathParams(path string) string {
	b, err := json.Marshal(path)
	if err != nil {
		panic(err)
	}
	return `{"path":` + string(b) + `}`
}

func sameEditors(got []string, want ...string) bool { return slices.Equal(got, want) }
