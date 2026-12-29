package client

import (
	"context"
	"encoding/json/v2"
	"errors"
	"net"
	"slices"
	"strconv"
	"time"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

var (
	ErrUpgradeClient = errors.New("incompatible protocol: upgrade client")
	ErrUpgradeServer = errors.New("incompatible protocol: upgrade server")
	ErrMissing       = errors.New("job not found")
	ErrRPC           = errors.New("service request failed or invalid reply")
	ErrStopping      = errors.New("service did not stop in time")
)

const Major = 1
const Minor = 1

type Client struct {
	conn    net.Conn
	Version p.SessionHelloResult
}

func (c *Client) Close() error { return c.conn.Close() }

func exchange(ctx context.Context, c net.Conn, method string, params any, limit time.Duration) (any, error) {
	deadline := time.Now().Add(limit)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	if ctx.Err() != nil || c.SetDeadline(deadline) != nil {
		return nil, ErrRPC
	}
	stop := context.AfterFunc(ctx, func() { c.Close() })
	defer stop()
	wire, e := json.Marshal(struct {
		JSONRPC string `json:"jsonrpc"`
		ID      int    `json:"id"`
		Method  string `json:"method"`
		Params  any    `json:"params"`
	}{"2.0", 1, method, params})
	if e != nil || p.WriteFrame(c, wire) != nil {
		return nil, ErrRPC
	}
	b, e := p.ReadFrame(c)
	var header struct {
		ID int `json:"id"`
	}
	if e != nil || json.Unmarshal(b, &header) != nil || header.ID != 1 {
		return nil, ErrRPC
	}
	reply, e := p.DecodeReply(method, b)
	if e != nil {
		return nil, ErrRPC
	}
	if f, ok := reply.(*p.Failure); ok {
		data := f.Error.Data
		if data.Outcome == "job_not_found" {
			return nil, ErrMissing
		}
		if data.Outcome == "incompatible_major" && data.Upgrade != nil {
			if *data.Upgrade == "client" {
				return nil, ErrUpgradeClient
			}
			return nil, ErrUpgradeServer
		}
		return nil, &p.Refusal{Data: data}
	}
	return reply, nil
}

var wanted = []string{"job.inspect", "events.resume", "field.open", "field.refresh", "field.diff", "field.compare", "scope.list", "script.find", "report.updates", "review.list", "service.inspect", "service.stop", "job.export", "job.discard", "job.abandon", "job.list", "edit.stage", "edit.review", "edit.commit", "edit.cancel", "job.reconcile", "history.list", "history.read", "conflict.resolve", p.NotProduction, p.MovedRecord}

func hello(ctx context.Context, c net.Conn) (*Client, error) {
	h := p.SessionHelloParams{Kind: "cli", ClientID: "nowsync", Major: Major, Minor: Minor}
	for _, name := range wanted {
		h.Wanted = append(h.Wanted, p.Capability{Name: name, Version: 1})
	}
	r, e := exchange(ctx, c, "session.hello", h, quick)
	if e != nil {
		return nil, e
	}
	v := r.(*p.SessionHelloReply).Result
	if v.Major > Major {
		return nil, ErrUpgradeClient
	}
	if v.Major < Major {
		return nil, ErrUpgradeServer
	}
	return &Client{c, v}, nil
}

// KnowsNotProduction tells whether the service knows the user's statement "not production".
func (c *Client) KnowsNotProduction() bool {
	return slices.Contains(c.Version.Enabled, p.Capability{Name: p.NotProduction, Version: 1})
}

func (c *Client) call(ctx context.Context, name string, params any, limit time.Duration) (any, error) {
	if !slices.Contains(c.Version.Enabled, p.Capability{Name: name, Version: 1}) {
		return nil, ErrUpgradeServer
	}
	return exchange(ctx, c.conn, name, params, limit)
}

func (c *Client) Job(ctx context.Context, id string) (string, error) {
	r, e := c.call(ctx, "job.inspect", p.JobInspectParams{JobID: id}, quick)
	if e != nil {
		return "", e
	}
	return r.(*p.JobInspectReply).Result.State, nil
}

func (c *Client) Events(ctx context.Context, cursor uint32) (p.EventsResumeResult, error) {
	r, e := c.call(ctx, "events.resume", p.EventsResumeParams{Cursor: cursor}, quick)
	if e != nil {
		return p.EventsResumeResult{}, e
	}
	page := r.(*p.EventsResumeReply).Result
	for _, change := range page.Changes {
		n, e := strconv.ParseInt(change.JobID, 10, 64)
		if e != nil || n < 1 {
			return p.EventsResumeResult{}, ErrRPC
		}
	}
	return page, nil
}
