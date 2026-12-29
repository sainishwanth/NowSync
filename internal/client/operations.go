package client

import (
	"context"
	"net"
	"time"

	"github.com/sainishwanth/NowSync/internal/ipc"
	"github.com/sainishwanth/NowSync/internal/paths"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

const (
	quick = 5 * time.Second
	// slow covers a read through the browser, the question to the editors and the open.
	slow = 40 * time.Second
)

// Dial returns a connection without a hello, for a client that brings its own.
// It starts the service when needed.
func Dial(ctx context.Context) (net.Conn, error) {
	c, e := Connect(ctx)
	if e != nil {
		return nil, e
	}
	c.Close()
	l, e := paths.Resolve()
	if e != nil {
		return nil, e
	}
	conn, e := ipc.Dial(ctx, l.Dir)
	if e != nil {
		return nil, ErrEndpoint
	}
	return conn, nil
}

func (c *Client) Open(ctx context.Context, q p.FieldOpenParams) (p.FieldOpenResult, error) {
	r, e := c.call(ctx, "field.open", q, slow)
	if e != nil {
		return p.FieldOpenResult{}, e
	}
	return r.(*p.FieldOpenReply).Result, nil
}

func (c *Client) Refresh(ctx context.Context, file string) (p.FieldRefreshResult, error) {
	r, e := c.call(ctx, "field.refresh", p.FieldRefreshParams{Path: file}, slow)
	if e != nil {
		return p.FieldRefreshResult{}, e
	}
	return r.(*p.FieldRefreshReply).Result, nil
}

func (c *Client) Diff(ctx context.Context, file string) (p.FieldDiffResult, error) {
	r, e := c.call(ctx, "field.diff", p.FieldDiffParams{Path: file}, slow)
	if e != nil {
		return p.FieldDiffResult{}, e
	}
	return r.(*p.FieldDiffReply).Result, nil
}

// Compare reads a saved version, or the same record on another instance.
func (c *Client) Compare(ctx context.Context, q p.FieldCompareParams) (p.FieldCompareResult, error) {
	r, e := c.call(ctx, "field.compare", q, slow)
	if e != nil {
		return p.FieldCompareResult{}, e
	}
	return r.(*p.FieldCompareReply).Result, nil
}

// ListScope names the supported fields of one scope. The service reads the names in
// pages, each with its own deadline.
func (c *Client) ListScope(ctx context.Context, q p.ScopeListParams) (p.ScopeListResult, error) {
	r, e := c.call(ctx, "scope.list", q, 10*time.Minute)
	if e != nil {
		return p.ScopeListResult{}, e
	}
	return r.(*p.ScopeListReply).Result, nil
}

// ReportUpdates lists the current update set. The service reads it in pages, like a scope.
func (c *Client) ReportUpdates(ctx context.Context, origin string) (p.ReportUpdatesResult, error) {
	r, e := c.call(ctx, "report.updates", p.ReportUpdatesParams{Origin: origin}, 10*time.Minute)
	if e != nil {
		return p.ReportUpdatesResult{}, e
	}
	return r.(*p.ReportUpdatesReply).Result, nil
}

// ReviewList lists every entry of an update set for a review, also in pages.
func (c *Client) ReviewList(ctx context.Context, q p.ReviewListParams) (p.ReviewListResult, error) {
	r, e := c.call(ctx, "review.list", q, 10*time.Minute)
	if e != nil {
		return p.ReviewListResult{}, e
	}
	return r.(*p.ReviewListReply).Result, nil
}

func (c *Client) Inspect(ctx context.Context) (p.ServiceInspectResult, error) {
	r, e := c.call(ctx, "service.inspect", p.ServiceInspectParams{}, slow)
	if e != nil {
		return p.ServiceInspectResult{}, e
	}
	return r.(*p.ServiceInspectReply).Result, nil
}

func (c *Client) Export(ctx context.Context, id string) (string, error) {
	r, e := c.call(ctx, "job.export", p.JobExportParams{JobID: id}, quick)
	if e != nil {
		return "", e
	}
	return r.(*p.JobExportReply).Result.Text, nil
}

func (c *Client) Discard(ctx context.Context, id string) error {
	_, e := c.call(ctx, "job.discard", p.JobDiscardParams{JobID: id}, quick)
	return e
}

// Stop ends a running service and waits until it has released its files, so that
// the program can be replaced. It returns ErrStopped when none is running.
func Stop(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	c, e := Probe(ctx)
	if e != nil {
		return e
	}
	defer c.Close()
	l, e := paths.Resolve()
	if e != nil {
		return e
	}
	pid, _ := l.Owner()
	if _, e = c.call(ctx, "service.stop", p.ServiceStopParams{}, quick); e != nil {
		return e
	}
	for {
		// A client may already have started the next service.
		if now, _ := l.Owner(); now == 0 || pid > 0 && now > 0 && now != pid {
			return nil
		}
		select {
		case <-ctx.Done():
			return ErrStopping
		case <-time.After(20 * time.Millisecond):
		}
	}
}

// PushCall allows for both preflight and readback through the browser.
func (c *Client) PushCall(ctx context.Context, method string, params any) (any, error) {
	return c.call(ctx, method, params, 3*slow)
}

func (c *Client) Find(ctx context.Context, q p.ScriptFindParams) (p.ScriptFindResult, error) {
	r, e := c.call(ctx, "script.find", q, slow)
	if e != nil {
		return p.ScriptFindResult{}, e
	}
	return r.(*p.ScriptFindReply).Result, nil
}
