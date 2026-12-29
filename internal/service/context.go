package service

import (
	"reflect"
	"slices"
	"strconv"
	"time"

	"github.com/sainishwanth/NowSync/internal/config"
	p "github.com/sainishwanth/NowSync/internal/protocol"
)

// Compare observation times, not ages: a tick alone is not a context change.
type observation struct {
	result  p.EditorContextResult
	at      time.Time
	invalid bool
}

func (h *hub) observe(origin string, settings config.Config, invalid bool) observation {
	r := p.EditorContextResult{Origin: origin, PushEnabled: settings.Push[origin].Enabled}
	if mark, ok := settings.NotProduction[origin]; ok {
		date := mark.Date()
		r.NotProductionSince = &date
	}
	var first p.Instance
	var oldest time.Time
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, reg := range h.registrations {
		i, at := reg.provider.Observation()
		if i.Origin != origin {
			continue
		}
		if !r.Connected {
			first = i
			r.Connected = true
		} else if !reflect.DeepEqual(first, i) {
			r.Ambiguous = true
		}
		r.Production = r.Production || i.Production
		if oldest.IsZero() || at.Before(oldest) {
			oldest = at
		}
	}
	if r.Connected && !r.Ambiguous {
		r.User = &first.User
		r.Scope = first.Scope
		r.UpdateSet = first.UpdateSet
	}
	return observation{result: r, at: oldest, invalid: invalid}
}

// Called only on the session reader. Subscribe before replying so a change
// during the first request cannot be missed.
func (m *member) editorContext(origin string) (p.EditorContextResult, error) {
	settings, _, err := m.hub.settings()
	current := m.hub.observe(origin, settings, err != nil)
	if slices.Contains(m.enabled, p.Capability{Name: "context.changed", Version: 1}) {
		if m.watches == nil {
			m.watches = make(chan observation)
			m.work.Go(m.watchContexts)
		}
		select {
		case m.watches <- current:
		case <-m.ctx.Done():
			return p.EditorContextResult{}, m.ctx.Err()
		}
	}
	r := current.result
	if r.Connected {
		age := uint32(max(0, time.Since(current.at)/time.Second))
		r.AgeSeconds = &age
	}
	return r, err
}

// Local settings can also change outside the daemon. Sample them once per
// tick for all origins this editor has requested. No browser calls or locks
// across writes. The editor reads again; it need not reply to the event.
func (m *member) watchContexts() {
	watched := map[string]observation{}
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	serial := 0
	for {
		select {
		case <-m.ctx.Done():
			return
		case snapshot := <-m.watches:
			watched[snapshot.result.Origin] = snapshot
		case <-tick.C:
			settings, _, err := m.hub.settings()
			for origin, previous := range watched {
				next := m.hub.observe(origin, settings, err != nil)
				if reflect.DeepEqual(previous, next) {
					continue
				}
				watched[origin] = next
				serial++
				id := p.ID(strconv.Quote("context" + strconv.Itoa(serial)))
				event := p.ContextChangedRequest{JSONRPC: "2.0", Method: "context.changed", ID: &id, Params: p.ContextChangedParams{Origin: origin}}
				if m.send(id, event) != nil {
					// The failed write closed the socket. Drain any subscription
					// in progress until the reader cancels the session.
					break
				}
			}
		}
	}
}
