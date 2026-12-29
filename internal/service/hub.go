package service

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/sainishwanth/NowSync/internal/config"
	"github.com/sainishwanth/NowSync/internal/domain"
	p "github.com/sainishwanth/NowSync/internal/protocol"
	"github.com/sainishwanth/NowSync/internal/providers/browser"
	"github.com/sainishwanth/NowSync/internal/store"
	"github.com/sainishwanth/NowSync/internal/workspace"
)

// hub knows every connected client and routes work between them.
type hub struct {
	store   *store.Store
	files   *workspace.Workspace
	options Options
	stop    func()
	now     func() time.Time
	launch  func(argv []string, dir string, failed func()) error
	wait    waits

	mu            sync.Mutex
	serial        int
	members       []*member
	registrations []registration // newest last
	editors       []editor       // newest last
	starting      map[p.Editor]time.Time
	fields        map[domain.Target]chan struct{}
}

// waits are the deadlines that contracts/v1/README.md promises.
type waits struct {
	read, identity, open, state time.Duration
	overlaps                    time.Duration // for the whole look into other update sets
}

type registration struct {
	member   *member
	provider *browser.Provider
}

type editor struct {
	member *member
	info   p.EditorInfo
}

func newHub(s *store.Store, o Options) *hub {
	return &hub{store: s, files: workspace.New(s), options: o, stop: func() {}, now: time.Now, launch: launch,
		wait:     waits{read: 20 * time.Second, identity: 5 * time.Second, open: 5 * time.Second, state: 3 * time.Second, overlaps: time.Minute},
		starting: map[p.Editor]time.Time{}, fields: map[domain.Target]chan struct{}{}}
}

func (h *hub) join(m *member) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.members = append(h.members, m)
}

func (h *hub) leave(m *member) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.members = slices.DeleteFunc(h.members, func(x *member) bool { return x == m })
	h.registrations = slices.DeleteFunc(h.registrations, func(r registration) bool { return r.member == m })
	h.editors = slices.DeleteFunc(h.editors, func(e editor) bool { return e.member == m })
}

// name returns a new identifier. The caller holds the lock.
func (h *hub) name(prefix string) string {
	h.serial++
	return prefix + strconv.Itoa(h.serial)
}

func (h *hub) registerProvider(m *member, i p.Instance) (any, error) {
	if !slices.Contains(m.enabled, p.Capability{Name: "provider.read", Version: 1}) {
		return nil, errUnsupported
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for index, r := range h.registrations {
		// The user chose another update set or scope, maybe during a review that uses
		// this connection. An approval compares both, so it does not outlive the change.
		if r.member == m && r.provider.Choose(i) {
			h.registrations = append(slices.Delete(h.registrations, index, index+1), r)
			return p.ProviderRegisterResult{Connection: r.provider.Connection()}, nil
		}
	}
	h.registrations = slices.DeleteFunc(h.registrations, func(r registration) bool {
		return r.member == m && r.provider.Instance().Origin == i.Origin
	})
	connection := h.name("c")
	h.registrations = append(h.registrations, registration{m, browser.New(m, connection, i)})
	return p.ProviderRegisterResult{Connection: connection}, nil
}

// provider finds the one browser session for a push: the newest of the account.
func (h *hub) provider(m *member, origin, principal string) (*browser.Provider, error) {
	found, err := h.providers(m, origin, principal)
	if err != nil {
		return nil, err
	}
	return found[0], nil
}

// readFrom reads through the newest browser session. When that one has no usable
// page or connection, it tries the others of the same account. If none works, the
// result is that of the newest. It never may carry an update: only reading twice
// is harmless.
func readFrom[T any](from []*browser.Provider, read func(*browser.Provider) (T, error)) (T, *browser.Provider, error) {
	result, err := read(from[0])
	for i, last := 1, err; i < len(from); i++ {
		switch last {
		case domain.NotSignedIn, domain.TabUnavailable, domain.ProviderDisconnected, domain.ProviderOutdated:
		default:
			return result, from[0], err
		}
		var other T
		if other, last = read(from[i]); last == nil {
			return other, from[i], nil
		}
	}
	return result, from[0], err
}

// providers finds the browser sessions to read through, the newest first. A browser
// only reaches its own instances. For other callers the account must be clear:
// principal is the one the file was opened with, or empty.
func (h *hub) providers(m *member, origin, principal string) ([]*browser.Provider, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	var found []*browser.Provider
	other := false
	for _, r := range slices.Backward(h.registrations) {
		i := r.provider.Instance()
		if i.Origin != origin || m.kind == "browser" && r.member != m {
			continue
		}
		switch {
		case principal != "" && i.User.ID != principal:
			other = true
		case len(found) > 0 && found[0].Instance().User.ID != i.User.ID:
			return nil, domain.AccountAmbiguous
		default:
			found = append(found, r.provider)
		}
	}
	if found == nil && other {
		return nil, domain.IdentityChanged
	}
	if found == nil {
		return nil, domain.ProviderUnavailable
	}
	return found, nil
}

func (h *hub) settings() (config.Config, string, error) {
	c, err := config.Load(h.options.Config)
	if err != nil {
		return c, "", domain.InvalidConfig
	}
	if c.Workspace != "" {
		return c, c.Workspace, nil
	}
	return c, h.options.Workspace, nil
}

// realPath resolves the part of path that exists. The rest will be created as it is named.
func realPath(path string) string {
	if real, err := filepath.EvalSymlinks(path); err == nil {
		return real
	}
	parent := filepath.Dir(path)
	if parent == path {
		return path
	}
	return filepath.Join(realPath(parent), filepath.Base(path))
}

func (h *hub) registerEditor(m *member, q p.EditorRegisterParams) (any, error) {
	if q.Surface != m.kind || !slices.Contains(q.Actions, "open") || !slices.Contains(q.Actions, "state") {
		return nil, errParams
	}
	_, root, err := h.settings()
	if err != nil {
		return nil, err
	}
	// Starting an editor does not create the folder.
	root = realPath(root)
	page, err := h.store.Resume(math.MaxUint32)
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.editors = slices.DeleteFunc(h.editors, func(e editor) bool { return e.member == m })
	info := p.EditorInfo{SessionID: h.name("e"), Surface: q.Surface, Workspace: q.Workspace, Actions: []string{"open", "state"}}
	h.editors = append(h.editors, editor{m, info})
	delete(h.starting, q.Surface)
	return p.EditorRegisterResult{SessionID: info.SessionID, WorkspaceRoot: root, Cursor: uint32(page.Cursor)}, nil
}

// ask lets the browsers look at their instances now: a session may have ended since it
// was registered. An answer with a problem only repeats what the browser said earlier.
func (h *hub) ask(ctx context.Context, registrations []registration) []p.InstanceInfo {
	infos := make([]p.InstanceInfo, len(registrations))
	var wg sync.WaitGroup
	for i, reg := range registrations {
		wg.Go(func() {
			ctx, cancel := context.WithTimeout(ctx, h.wait.identity)
			defer cancel()
			_, err := reg.provider.Describe(ctx)
			infos[i].Instance = reg.provider.Instance()
			if err != nil {
				problem := "internal_error"
				if outcome, ok := err.(domain.Outcome); ok {
					problem = string(outcome)
				}
				infos[i].Problem = &problem
			}
		})
	}
	wg.Wait()
	return infos
}

// others are the sessions of the same instance in other browsers, for any account.
func (h *hub) others(b *browser.Provider) []registration {
	h.mu.Lock()
	defer h.mu.Unlock()
	var found []registration
	for _, r := range h.registrations {
		if r.provider != b && r.provider.Instance().Origin == b.Instance().Origin {
			found = append(found, r)
		}
	}
	return found
}

func (h *hub) inspect(ctx context.Context) p.ServiceInspectResult {
	r := p.ServiceInspectResult{Version: h.options.Version, Pid: uint32(os.Getpid()), Browsers: []p.BrowserInfo{}, Editors: []p.EditorInfo{}}
	if _, root, err := h.settings(); err == nil {
		r.WorkspaceRoot = &root
	}
	h.mu.Lock()
	members, registrations := slices.Clone(h.members), slices.Clone(h.registrations)
	for _, e := range h.editors {
		r.Editors = append(r.Editors, e.info)
	}
	h.mu.Unlock()
	infos := h.ask(ctx, registrations)
	for _, m := range members {
		if m.kind != "browser" {
			continue
		}
		info := p.BrowserInfo{ClientID: m.clientID, Instances: []p.InstanceInfo{}}
		for i, reg := range registrations {
			if reg.member == m {
				info.Instances = append(info.Instances, infos[i])
			}
		}
		r.Browsers = append(r.Browsers, info)
	}
	return r
}
