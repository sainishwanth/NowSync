package service

import (
	"context"
	"encoding/json/v2"
	"net"
	"strconv"
	"sync"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// maxCalls bounds the requests that wait for one client.
const maxCalls = 16

// peer lets both sides of a connection send requests.
type peer struct {
	conn    net.Conn
	timeout time.Duration // for writing one frame
	writing sync.Mutex
	mu      sync.Mutex
	serial  int
	waiting map[string]call
	gone    chan struct{}
}

type call struct {
	method string
	reply  chan any // buffered, so that the reader never waits for a caller
}

func newPeer(c net.Conn, timeout time.Duration) *peer {
	return &peer{conn: c, timeout: timeout, waiting: map[string]call{}, gone: make(chan struct{})}
}

func (c *peer) write(wire []byte) error {
	if len(wire) > p.MaxFrame {
		return p.ErrSize
	}
	c.writing.Lock()
	defer c.writing.Unlock()
	err := c.conn.SetWriteDeadline(time.Now().Add(c.timeout))
	if err == nil {
		err = p.WriteFrame(c.conn, wire)
	}
	if err != nil {
		// Part of a frame may be out, so nothing after it could be understood.
		c.conn.Close()
	}
	return err
}

// Call sends a request and waits for its reply, the deadline or the end of the
// connection. An error reply is returned as *protocol.Refusal.
func (c *peer) Call(ctx context.Context, method string, params any) (any, error) {
	reply := make(chan any, 1)
	c.mu.Lock()
	if len(c.waiting) >= maxCalls {
		c.mu.Unlock()
		return nil, domain.Busy
	}
	c.serial++
	id := "s" + strconv.Itoa(c.serial)
	c.waiting[id] = call{method, reply}
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.waiting, id)
		c.mu.Unlock()
	}()
	wire, err := json.Marshal(struct {
		JSONRPC string `json:"jsonrpc"`
		ID      string `json:"id"`
		Method  string `json:"method"`
		Params  any    `json:"params"`
	}{"2.0", id, method, params})
	if err != nil {
		return nil, err
	}
	if err = c.write(wire); err == p.ErrSize {
		return nil, domain.TooLarge
	} else if err != nil {
		return nil, domain.ProviderDisconnected
	}
	select {
	case got := <-reply:
		switch got := got.(type) {
		case nil:
			return nil, domain.InvalidReply
		case *p.Failure:
			return nil, &p.Refusal{Data: got.Error.Data}
		}
		return got, nil
	case <-c.gone:
		return nil, domain.ProviderDisconnected
	case <-ctx.Done():
		if ctx.Err() == context.DeadlineExceeded {
			return nil, domain.Timeout
		}
		return nil, ctx.Err()
	}
}

// deliver hands a reply to its caller. Late and unknown replies are dropped.
func (c *peer) deliver(b []byte) {
	var header struct {
		ID any `json:"id"`
	}
	if json.Unmarshal(b, &header) != nil {
		return
	}
	id, ok := header.ID.(string)
	if !ok {
		return
	}
	c.mu.Lock()
	waiting, ok := c.waiting[id]
	delete(c.waiting, id)
	c.mu.Unlock()
	if !ok {
		return
	}
	reply, err := p.DecodeReply(waiting.method, b)
	if err != nil {
		reply = nil
	}
	waiting.reply <- reply
}
