package service

import (
	"context"
	"database/sql"
	"encoding/json/v2"
	"math"
	"net"
	"strconv"
	"time"

	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
)

var available = []p.Capability{
	{Name: "session.hello", Version: 1},
	{Name: "job.inspect", Version: 1},
	{Name: "events.resume", Version: 1},
}

func session(ctx context.Context, c net.Conn, s *store.Store, timeout time.Duration) {
	defer c.Close()
	if c.SetReadDeadline(time.Now().Add(timeout)) != nil {
		return
	}
	done := make(chan struct{})
	stopRead := context.AfterFunc(ctx, func() { c.SetReadDeadline(time.Now()); close(done) })
	defer func() {
		if !stopRead() {
			<-done
		}
	}()
	first := true
	for ctx.Err() == nil {
		b, e := p.ReadFrame(c)
		if e != nil {
			return
		}
		// A complete frame gets one bounded budget for the query and reply, even during shutdown.
		deadline := time.Now().Add(timeout)
		work, cancel := context.WithDeadline(context.WithoutCancel(ctx), deadline)
		reply, stop := handle(work, b, s, first)
		cancel()
		if reply != nil {
			wire, e := json.Marshal(reply)
			if e != nil || c.SetWriteDeadline(deadline) != nil || p.WriteFrame(c, wire) != nil {
				return
			}
		}
		if stop {
			return
		}
		if first {
			if c.SetReadDeadline(time.Time{}) != nil {
				return
			}
			first = false
		}
	}
}

func handle(ctx context.Context, b []byte, s *store.Store, first bool) (any, bool) {
	req, e := p.DecodeRequest(b)
	if mismatch, ok := e.(*p.MajorMismatch); ok {
		h := req.(*p.SessionHelloRequest)
		if h.ID == nil {
			return nil, true
		}
		r := failure(*h.ID, -32000, "incompatible_major")
		r.Error.Data.Upgrade = &mismatch.Upgrade
		return r, true
	}
	if e != nil {
		r := p.RequestError(b)
		if r == nil {
			return nil, first
		}
		return r, first
	}
	var header struct {
		ID p.ID `json:"id"`
	}
	if json.Unmarshal(b, &header) != nil || header.ID == nil {
		return nil, first
	}
	id := header.ID
	h, ok := req.(*p.SessionHelloRequest)
	if first != ok {
		return failure(id, -32600, "invalid_request"), first
	}
	if !first {
		return dispatch(ctx, s, id, req), false
	}
	result, e := p.Negotiate(h.Params, 0, available)
	if e != nil {
		return failure(id, -32602, "invalid_params"), true
	}
	return p.SessionHelloReply{JSONRPC: "2.0", ID: *h.ID, Result: result}, false
}

func failure(id p.ID, code int32, outcome string) p.Failure {
	return p.Failure{ID: id, JSONRPC: "2.0", Error: p.Fault{Code: code, Message: outcome, Data: p.ErrorData{Outcome: outcome}}}
}

func dispatch(ctx context.Context, s *store.Store, id p.ID, req any) any {
	internal := failure(id, -32603, "internal_error")
	switch q := req.(type) {
	case *p.JobInspectRequest:
		n, e := strconv.ParseInt(q.Params.JobID, 10, 64)
		if e != nil || n < 1 || strconv.FormatInt(n, 10) != q.Params.JobID {
			return failure(id, -32002, "job_not_found")
		}
		j, e := s.StatusContext(ctx, n)
		if e == sql.ErrNoRows {
			return failure(id, -32002, "job_not_found")
		}
		if e != nil || states[j.State] == "" {
			return internal
		}
		return p.JobInspectReply{JSONRPC: "2.0", ID: id, Result: p.JobInspectResult{State: states[j.State], Evidence: []string{}}}
	case *p.EventsResumeRequest:
		page, e := s.ResumeContext(ctx, int64(q.Params.Cursor))
		if e != nil {
			return internal
		}
		if page.Cursor > math.MaxUint32 {
			return internal
		}
		// The cursor also accompanies a refresh, so the client can resume from there.
		result := p.EventsResumeResult{Refresh: page.FullRefresh, Cursor: uint32(page.Cursor), Changes: []p.Change{}}
		for _, event := range page.Events {
			if states[event.State] == "" {
				return internal
			}
			result.Changes = append(result.Changes, p.Change{Cursor: uint32(event.Sequence), JobID: strconv.FormatInt(event.JobID, 10), State: states[event.State]})
		}
		return p.EventsResumeReply{JSONRPC: "2.0", ID: id, Result: result}
	default:
		return failure(id, -32001, "unsupported")
	}
}
