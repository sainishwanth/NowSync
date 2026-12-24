// Package nativehost registers nowsync as a native messaging host for the
// current user, one manifest per browser.
package nativehost

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"

	"github.com/sainishwanth/NowSync/internal/paths"
)

const (
	Name = "com.nowsync.host"
	// The description marks a manifest as ours; browsers ignore it.
	description = "NowSync native messaging host"
)

var Browsers = []string{"chrome", "brave", "chromium", "edge"}

// folders are the profile folders below the user's configuration folder, on
// Windows the registry keys below Software.
var folders = map[string]map[string]string{
	"linux":   {"chrome": "google-chrome", "brave": "BraveSoftware/Brave-Browser", "chromium": "chromium", "edge": "microsoft-edge"},
	"darwin":  {"chrome": "Google/Chrome", "brave": "BraveSoftware/Brave-Browser", "chromium": "Chromium", "edge": "Microsoft Edge"},
	"windows": {"chrome": `Google\Chrome`, "brave": `BraveSoftware\Brave-Browser`, "chromium": "Chromium", "edge": `Microsoft\Edge`},
}

const (
	Installed = "installed"
	Missing   = "missing"
	Outdated  = "outdated" // ours, but for another copy of nowsync
	Foreign   = "foreign"
)

type Status struct {
	Browser    string   `json:"browser"`
	State      string   `json:"state"`
	Path       string   `json:"path"`
	Extensions []string `json:"extensions,omitempty"`
}

// registry is the part of HKEY_CURRENT_USER that is needed: default values of keys.
type registry interface {
	get(key string) (string, bool, error)
	set(key, value string) error
	remove(key string) error
	exists(key string) bool
}

type Host struct {
	exe, base string
	folders   map[string]string
	registry  registry // nil except on Windows
	prefix    string   // keeps tests away from the real registry keys
}

// New uses the real browser folders, or a folder below NOWSYNC_ROOT when that is set.
func New() (*Host, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, errors.New("cannot locate nowsync executable")
	}
	h := &Host{exe: exe, folders: folders[runtime.GOOS], registry: userRegistry()}
	if root := os.Getenv("NOWSYNC_ROOT"); root != "" {
		h.base = filepath.Join(root, "browsers")
		h.prefix = fmt.Sprintf(`NowSync\Test\%x\`, sha256.Sum256([]byte(root)))
		return h, nil
	}
	if h.registry != nil {
		l, err := paths.Resolve()
		h.base = filepath.Join(filepath.Dir(l.Queue), "browsers")
		return h, err
	}
	h.base, err = os.UserConfigDir()
	return h, err
}

func (h *Host) key(browser string) string {
	return `Software\` + h.prefix + h.folders[browser] + `\NativeMessagingHosts\` + Name
}

func (h *Host) path(browser string) string {
	if h.registry != nil {
		return filepath.Join(h.base, browser, Name+".json")
	}
	return filepath.Join(h.base, filepath.FromSlash(h.folders[browser]), "NativeMessagingHosts", Name+".json")
}

// Detected reports whether the user has this browser.
func (h *Host) Detected(browser string) bool {
	if h.registry != nil {
		return h.registry.exists(`Software\` + h.prefix + h.folders[browser])
	}
	info, err := os.Stat(filepath.Join(h.base, filepath.FromSlash(h.folders[browser])))
	return err == nil && info.IsDir()
}

type manifest struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Path        string   `json:"path"`
	Type        string   `json:"type"`
	Origins     []string `json:"allowed_origins"`
}

const scheme = "chrome-extension://"

func (h *Host) Status(browser string) Status {
	s := Status{Browser: browser, State: Missing, Path: h.path(browser)}
	registered := true
	if h.registry != nil {
		value, ok, err := h.registry.get(h.key(browser))
		if err != nil || ok && value != s.Path {
			s.State = Foreign
			return s
		}
		registered = ok
	}
	info, err := os.Lstat(s.Path)
	if os.IsNotExist(err) {
		return s
	}
	s.State = Foreign
	if err != nil || !info.Mode().IsRegular() {
		return s
	}
	b, err := os.ReadFile(s.Path)
	var m manifest
	if err != nil || json.Unmarshal(b, &m) != nil || m.Name != Name || m.Description != description {
		return s
	}
	for _, origin := range m.Origins {
		s.Extensions = append(s.Extensions, strings.TrimSuffix(strings.TrimPrefix(origin, scheme), "/"))
	}
	s.State = Installed
	if !registered {
		s.State = Missing
	} else if !sameFile(m.Path, h.exe) {
		s.State = Outdated
	}
	return s
}

func sameFile(a, b string) bool {
	x, e := os.Stat(a)
	y, f := os.Stat(b)
	return e == nil && f == nil && os.SameFile(x, y)
}

var extensionID = regexp.MustCompile("^[a-p]{32}$")

// Install allows one extension. Without an ID it keeps the installed one.
func (h *Host) Install(browser, id string) (Status, error) {
	s := h.Status(browser)
	if s.State == Foreign {
		return s, fmt.Errorf("another program owns %s; remove it first if you do not need it", s.Path)
	}
	origins := []string{scheme + id + "/"}
	if id == "" {
		if len(s.Extensions) == 0 {
			return s, errors.New("--extension-id is required for the first installation; copy the ID from the browser's extensions page")
		}
		origins = nil
		for _, known := range s.Extensions {
			origins = append(origins, scheme+known+"/")
		}
	} else if !extensionID.MatchString(id) {
		return s, errors.New("an extension ID has 32 letters from a to p")
	}
	if s.State != Installed || id != "" && !slices.Equal(s.Extensions, []string{id}) {
		b, err := json.MarshalIndent(manifest{Name, description, h.exe, "stdio", origins}, "", "  ")
		if err != nil {
			return s, err
		}
		if err = paths.WriteFile(s.Path, append(b, '\n')); err != nil {
			return s, errors.New("cannot write " + s.Path)
		}
	}
	if h.registry != nil {
		if err := h.registry.set(h.key(browser), s.Path); err != nil {
			return s, errors.New("cannot register the host in the Windows registry")
		}
	}
	return h.Status(browser), nil
}

func (h *Host) Remove(browser string) error {
	s := h.Status(browser)
	if s.State == Foreign {
		return fmt.Errorf("another program owns %s; it was left alone", s.Path)
	}
	if h.registry != nil {
		if err := h.registry.remove(h.key(browser)); err != nil {
			return errors.New("cannot remove the host from the Windows registry")
		}
	}
	if err := os.Remove(s.Path); err != nil && !os.IsNotExist(err) {
		return errors.New("cannot remove " + s.Path)
	}
	return nil
}

// Allows checks the extension that the browser says is calling against the
// manifests that name this program.
func (h *Host) Allows(origin string) bool {
	id, ok := strings.CutPrefix(origin, scheme)
	id, slash := strings.CutSuffix(id, "/")
	if !ok || !slash || !extensionID.MatchString(id) {
		return false
	}
	for _, browser := range Browsers {
		if s := h.Status(browser); s.State == Installed && slices.Contains(s.Extensions, id) {
			return true
		}
	}
	return false
}
