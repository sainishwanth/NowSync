package perf

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"io"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const origin = "https://acmedev.service-now.com"
const user = "22222222222222222222222222222222"
const extension = "abcdefghijklmnopabcdefghijklmnop"

type object map[string]any

var identity = object{"origin": origin, "user": object{"id": user, "name": "Dev Example"}, "production": false}

type result struct {
	Handle, Route, State, JobID, Path string
	Jobs                              []struct{ JobID, State string }
	Cursor                            int
}

type message struct {
	ID     json.RawMessage
	Method string
	Params struct{ RecordID string }
	Result *result
}

type peer struct {
	changes   atomic.Int64
	t         *testing.T
	native    bool
	out       io.Writer
	mu        sync.Mutex
	replies   chan message
	done      chan struct{}
	seq       int
	available time.Time
	fixture   time.Duration
}

func newPeer(t *testing.T, native bool, in io.Reader, out io.Writer) *peer {
	c := &peer{t: t, native: native, out: out, replies: make(chan message, 1), done: make(chan struct{})}
	go c.read(bufio.NewReader(in))
	return c
}

func (c *peer) send(v object) bool {
	b, e := json.Marshal(v)
	if e != nil {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.native {
		if binary.Write(c.out, binary.NativeEndian, uint32(len(b))) != nil {
			return false
		}
	} else {
		b = append(b, '\n')
	}
	_, e = c.out.Write(b)
	return e == nil
}

// Each peer has one outstanding call. Keep answering callbacks on both
// editors even while the browser is waiting for field.open.
func (c *peer) read(in *bufio.Reader) {
	defer close(c.done)
	defer close(c.replies)
	for {
		var b []byte
		var err error
		if c.native {
			var n uint32
			if binary.Read(in, binary.NativeEndian, &n) != nil || n > 8<<20 {
				return
			}
			b = make([]byte, n)
			_, err = io.ReadFull(in, b)
		} else {
			b, err = in.ReadBytes('\n')
		}
		if err != nil {
			return
		}
		var m message
		if json.Unmarshal(b, &m) != nil {
			return
		}
		start := time.Now()
		var answer object
		switch m.Method {
		case "":
			select {
			case c.replies <- m:
			default:
				return
			}
			continue
		case "job.changed":
			c.changes.Add(1)
			continue
		case "editor.open":
			answer = object{"opened": true}
		case "editor.state":
			answer = object{"open": true, "unsaved": false}
		case "provider.identity":
			answer = identity
		case "provider.read":
			id := m.Params.RecordID
			answer = object{"origin": origin, "table": "sys_script_include", "recordId": id, "userId": user, "name": "Greeting" + id, "revision": "7", "scope": object{"id": "global", "name": "global"}, "fields": []object{{"field": "script", "access": "present", "text": "// fixture\n"}}}
		default:
			return
		}
		if !c.send(object{"jsonrpc": "2.0", "id": m.ID, "result": answer}) {
			return
		}
		if m.Method == "provider.read" {
			c.available = time.Now()
			c.fixture = c.available.Sub(start)
		}
	}
}

func (c *peer) ask(method string, params object) result {
	c.t.Helper()
	c.seq++
	if !c.send(object{"jsonrpc": "2.0", "id": c.seq, "method": method, "params": params}) {
		c.t.Fatal(method, "send failed")
	}
	select {
	case m := <-c.replies:
		var id int
		if m.Result == nil || json.Unmarshal(m.ID, &id) != nil || id != c.seq {
			c.t.Fatal(method, "failed or disconnected")
		}
		return *m.Result
	case <-time.After(30 * time.Second):
		c.t.Fatal(method, "timeout")
	}
	return result{}
}

func (c *peer) hello(kind string, names ...string) {
	var wanted []object
	for _, name := range names {
		wanted = append(wanted, object{"name": name, "version": 1})
	}
	c.ask("session.hello", object{"major": 1, "minor": 1, "clientId": kind, "kind": kind, "wanted": wanted})
}
