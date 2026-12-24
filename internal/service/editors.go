package service

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"time"

	"github.com/sainishwanth/NowSync/internal/config"
	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/store"
	"github.com/sainishwanth/NowSync/internal/workspace"
)

// startup is how long an open waits for an editor that is starting.
const startup = 60 * time.Second

// editorsFor lists editors of one kind, or all: first those that have the file's
// folder open, then the most recently registered.
func (h *hub) editorsFor(kind p.Editor, file string) []editor {
	h.mu.Lock()
	defer h.mu.Unlock()
	var near, far []editor
	for _, e := range slices.Backward(h.editors) {
		if kind != "" && e.info.Surface != kind {
			continue
		}
		if e.info.Workspace != nil && inside(*e.info.Workspace, file) {
			near = append(near, e)
		} else {
			far = append(far, e)
		}
	}
	return append(near, far...)
}

func inside(folder, file string) bool {
	if real, err := filepath.EvalSymlinks(folder); err == nil {
		folder = real
	}
	rel, err := filepath.Rel(folder, file)
	return err == nil && filepath.IsLocal(rel)
}

// choices are the editors that an open could reach now.
func (h *hub) choices(settings config.Config) []p.Editor {
	list := []p.Editor{}
	for _, kind := range config.Editors {
		if len(h.editorsFor(kind, "")) > 0 || runnable(settings.Command(kind, "")) {
			list = append(list, kind)
		}
	}
	return list
}

func runnable(command []string) bool {
	if len(command) == 0 {
		return false
	}
	info, err := os.Stat(command[0])
	return err == nil && info.Mode().IsRegular()
}

func (h *hub) route(ctx context.Context, settings config.Config, kind p.Editor, f store.Projection, production bool) (p.Route, error) {
	if route, ok := h.deliver(ctx, kind, f, production); ok {
		return route, nil
	}
	command := settings.Command(kind, workspace.File(f))
	if len(command) == 0 {
		return "not_configured", nil
	}
	if !runnable(command) {
		return "not_found", nil
	}
	pending, err := h.store.QueueOpen(store.PendingOpen{Editor: kind, Projection: f.ID, Production: production, Expires: h.now().Add(startup).Unix()})
	if err != nil {
		return "", err
	}
	// The editor may have registered between the first look and the queue.
	if len(h.editorsFor(kind, "")) > 0 {
		if err = h.store.DropOpen(pending); err != nil {
			return "", err
		}
		if route, ok := h.deliver(ctx, kind, f, production); ok {
			return route, nil
		}
	}
	h.mu.Lock()
	starting := h.starting[kind].After(h.now())
	if !starting {
		h.starting[kind] = h.now().Add(startup)
	}
	h.mu.Unlock()
	if starting {
		return "launched", nil
	}
	failed := func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.starting, kind)
	}
	if h.launch(command, f.Root, failed) != nil {
		failed()
		return "not_found", h.store.DropOpen(pending)
	}
	return "launched", nil
}

// deliver reports false when no editor of this kind is connected.
func (h *hub) deliver(ctx context.Context, kind p.Editor, f store.Projection, production bool) (p.Route, bool) {
	for _, e := range h.editorsFor(kind, workspace.File(f)) {
		opened, err := h.openIn(ctx, e.member, f, production)
		if err == domain.ProviderDisconnected {
			continue
		}
		if err != nil || !opened {
			return "no_answer", true
		}
		return "delivered", true
	}
	return "", false
}

func (h *hub) openIn(ctx context.Context, m *member, f store.Projection, production bool) (bool, error) {
	_, state, err := h.files.Local(f)
	if err != nil && err != domain.TooLarge {
		return false, err
	}
	h.mu.Lock()
	id := h.name("o")
	h.mu.Unlock()
	r := f.Target.QueueKey()
	ctx, cancel := context.WithTimeout(ctx, h.wait.open)
	defer cancel()
	reply, err := m.Call(ctx, "editor.open", p.EditorOpenParams{OpenID: id, Handle: strconv.FormatInt(f.ID, 10), Path: workspace.File(f), Origin: r.Origin, Table: r.Table, RecordID: r.SysID,
		Field: f.Target.Field(), Name: f.Name, Revision: f.Revision, LocalChanges: state != workspace.Synced, Production: production})
	if err != nil {
		return false, err
	}
	return reply.(*p.EditorOpenReply).Result.Opened, nil
}

// deliverPending hands over what was opened while this editor was starting.
func (h *hub) deliverPending(ctx context.Context, m *member) {
	opens, err := h.store.ClaimOpens(m.kind, h.now().Unix())
	if err != nil {
		return
	}
	for _, o := range opens {
		if f, err := h.store.ProjectionByID(o.Projection); err == nil {
			h.openIn(ctx, m, f, o.Production)
		}
	}
}
