package nativehost

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

const (
	idA = "abcdefghijklmnopabcdefghijklmnop"
	idB = "ponmlkjihgfedcbaponmlkjihgfedcba"
)

type fakeRegistry map[string]string

func (r fakeRegistry) get(key string) (string, bool, error) { v, ok := r[key]; return v, ok, nil }
func (r fakeRegistry) set(key, value string) error          { r[key] = value; return nil }
func (r fakeRegistry) remove(key string) error              { delete(r, key); return nil }
func (r fakeRegistry) exists(key string) bool {
	for k := range r {
		if strings.HasPrefix(k, key+`\`) {
			return true
		}
	}
	return false
}

// each runs a test for the file layout of Linux and macOS and for the Windows registry.
func each(t *testing.T, run func(t *testing.T, h *Host)) {
	for _, system := range []string{"linux", "darwin", "windows"} {
		t.Run(system, func(t *testing.T) {
			dir := t.TempDir()
			exe := filepath.Join(dir, "now 字.exe")
			if err := os.WriteFile(exe, nil, 0700); err != nil {
				t.Fatal(err)
			}
			h := &Host{exe: exe, base: filepath.Join(dir, "base"), folders: folders[system]}
			if system == "windows" {
				h.registry = fakeRegistry{}
			}
			run(t, h)
		})
	}
}

func TestInstall(t *testing.T) {
	each(t, func(t *testing.T, h *Host) {
		if s := h.Status("chrome"); s.State != Missing {
			t.Fatal(s)
		}
		if _, err := h.Install("chrome", ""); err == nil {
			t.Fatal("installed without an extension ID")
		}
		for _, bad := range []string{"*", "ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP", idA + "/", idA[1:], "qbcdefghijklmnopabcdefghijklmnop"} {
			if _, err := h.Install("chrome", bad); err == nil {
				t.Error("accepted", bad)
			}
		}
		s, err := h.Install("chrome", idA)
		if err != nil || s.State != Installed || !slices.Equal(s.Extensions, []string{idA}) {
			t.Fatal(s, err)
		}
		b, err := os.ReadFile(s.Path)
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		if json.Unmarshal(b, &m) != nil || m["name"] != "com.nowsync.host" || m["type"] != "stdio" || m["path"] != h.exe || m["allowed_origins"].([]any)[0] != "chrome-extension://"+idA+"/" {
			t.Fatal(string(b))
		}
		if filepath.Base(s.Path) != "com.nowsync.host.json" {
			t.Fatal(s.Path)
		}
		before, _ := os.Stat(s.Path)
		if s, err = h.Install("chrome", ""); err != nil || !slices.Equal(s.Extensions, []string{idA}) {
			t.Fatal("repeat keeps the ID", s, err)
		}
		if after, _ := os.Stat(s.Path); !os.SameFile(before, after) {
			t.Fatal("rewrote an unchanged manifest")
		}
		if s, err = h.Install("chrome", idB); err != nil || !slices.Equal(s.Extensions, []string{idB}) {
			t.Fatal(s, err)
		}
		if s := h.Status("brave"); s.State != Missing {
			t.Fatal("browsers are independent", s)
		}
		for range 2 {
			if err = h.Remove("chrome"); err != nil {
				t.Fatal(err)
			}
			if s := h.Status("chrome"); s.State != Missing {
				t.Fatal(s)
			}
		}
	})
}

func TestForeign(t *testing.T) {
	each(t, func(t *testing.T, h *Host) {
		s, err := h.Install("edge", idA)
		if err != nil {
			t.Fatal(err)
		}
		neighbour := filepath.Join(filepath.Dir(s.Path), "org.example.host.json")
		for _, text := range []string{"{", `{"name":"com.nowsync.host","description":"another tool","path":"/x","type":"stdio","allowed_origins":[]}`} {
			for _, path := range []string{s.Path, neighbour} {
				if err := os.WriteFile(path, []byte(text), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if s := h.Status("edge"); s.State != Foreign {
				t.Fatal(s)
			}
			if _, err := h.Install("edge", idA); err == nil {
				t.Fatal("overwrote a foreign manifest")
			}
			if h.Remove("edge") == nil {
				t.Fatal("removed a foreign manifest")
			}
			for _, path := range []string{s.Path, neighbour} {
				if b, err := os.ReadFile(path); err != nil || string(b) != text {
					t.Fatal("changed", path)
				}
			}
		}
	})
}

func TestForeignRegistry(t *testing.T) {
	r := fakeRegistry{}
	dir := t.TempDir()
	h := &Host{exe: filepath.Join(dir, "x"), base: dir, folders: folders["windows"], registry: r}
	key := h.key("chrome")
	if key != `Software\Google\Chrome\NativeMessagingHosts\com.nowsync.host` {
		t.Fatal(key)
	}
	r[key] = `C:\other\manifest.json`
	if s := h.Status("chrome"); s.State != Foreign {
		t.Fatal(s)
	}
	if _, err := h.Install("chrome", idA); err == nil || h.Remove("chrome") == nil || r[key] != `C:\other\manifest.json` {
		t.Fatal("took over a foreign registration")
	}
}

func TestAllows(t *testing.T) {
	each(t, func(t *testing.T, h *Host) {
		origin := "chrome-extension://" + idA + "/"
		if h.Allows(origin) {
			t.Fatal("allowed without a manifest")
		}
		if _, err := h.Install("brave", idA); err != nil {
			t.Fatal(err)
		}
		if !h.Allows(origin) {
			t.Fatal("refused the installed extension")
		}
		for _, other := range []string{"chrome-extension://" + idB + "/", "chrome-extension://" + idA, "https://acmedev.service-now.com/", "", "*"} {
			if h.Allows(other) {
				t.Error("allowed", other)
			}
		}
		other := *h
		other.exe = filepath.Join(filepath.Dir(h.exe), "other")
		if err := os.WriteFile(other.exe, nil, 0700); err != nil {
			t.Fatal(err)
		}
		if s := other.Status("brave"); s.State != Outdated || other.Allows(origin) {
			t.Fatal("the manifest names another program", s)
		}
		if s, err := other.Install("brave", ""); err != nil || s.State != Installed {
			t.Fatal("cannot take over from an older version", s, err)
		}
	})
}

func TestDetected(t *testing.T) {
	each(t, func(t *testing.T, h *Host) {
		if h.Detected("chromium") {
			t.Fatal("invented a browser")
		}
		if h.registry != nil {
			h.registry.set(`Software\Chromium\BLBeacon`, "")
		} else if err := os.MkdirAll(filepath.Join(h.base, h.folders["chromium"]), 0700); err != nil {
			t.Fatal(err)
		}
		if !h.Detected("chromium") || h.Detected("chrome") {
			t.Fatal("missed the browser")
		}
	})
}

func TestPrivateRoot(t *testing.T) {
	root := t.TempDir()
	t.Setenv("NOWSYNC_ROOT", root)
	h, err := New()
	if err != nil {
		t.Fatal(err)
	}
	s, err := h.Install("chrome", idA)
	if err != nil {
		t.Fatal(err)
	}
	if rel, err := filepath.Rel(root, s.Path); err != nil || !filepath.IsLocal(rel) {
		t.Fatal("left the private root", s.Path)
	}
	if runtime.GOOS == "windows" && !strings.HasPrefix(h.key("chrome"), `Software\NowSync\Test\`) {
		t.Fatal("used the real registry key", h.key("chrome"))
	}
	if err = h.Remove("chrome"); err != nil {
		t.Fatal(err)
	}
}
