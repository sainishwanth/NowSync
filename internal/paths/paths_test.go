package paths

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

// shortHome avoids the temporary folder of macOS, which is too long for a socket path.
func shortHome(t *testing.T) string {
	if runtime.GOOS == "windows" {
		return t.TempDir()
	}
	home, e := os.MkdirTemp("/tmp", "ns")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { os.RemoveAll(home) })
	return home
}

func TestLocations(t *testing.T) {
	home := shortHome(t)
	t.Setenv("NOWSYNC_ROOT", "")
	t.Setenv("HOME", home)
	t.Setenv("LocalAppData", home)
	t.Setenv("XDG_STATE_HOME", home)
	want := filepath.Join(home, "nowsync")
	if runtime.GOOS == "darwin" {
		want = filepath.Join(home, "Library", "Application Support", "NowSync")
	}
	if runtime.GOOS == "windows" {
		want = filepath.Join(home, "NowSync")
	}
	a, e := Resolve()
	if e != nil || filepath.Dir(a.Queue) != want {
		t.Fatal(a, e)
	}
	if runtime.GOOS == "darwin" && a.Dir != want {
		t.Fatal("endpoint outside Application Support", a.Dir)
	}
	t.Setenv("XDG_RUNTIME_DIR", home)
	b, e := Resolve()
	if e != nil || a != b {
		t.Fatal(b, e)
	}
	root := filepath.Join(home, "字 space")
	t.Setenv("NOWSYNC_ROOT", root)
	c, e := Resolve()
	if e != nil || c.Dir != root || c.Queue != filepath.Join(root, "queue.db") {
		t.Fatal(c, e)
	}
	if c.Config != filepath.Join(root, "config.json") || c.Workspace != filepath.Join(root, "workspace") {
		t.Fatal("outside the private root", c)
	}
}

func TestUserFolders(t *testing.T) {
	home := shortHome(t)
	t.Setenv("NOWSYNC_ROOT", "")
	for _, name := range []string{"HOME", "USERPROFILE", "LocalAppData", "AppData", "XDG_STATE_HOME", "XDG_CONFIG_HOME"} {
		t.Setenv(name, home)
	}
	l, e := Resolve()
	if e != nil || l.Workspace != filepath.Join(home, "NowSync") || filepath.Base(l.Config) != "config.json" || filepath.Dir(l.Config) == home {
		t.Fatal(l, e)
	}
}

func TestOwner(t *testing.T) {
	l := Locations{Dir: t.TempDir(), Queue: "queue"}
	if err := os.Chmod(l.Dir, 0700); err != nil {
		t.Fatal(err)
	}
	f, e := l.Claim()
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	if _, e = l.Claim(); e != ErrOwned {
		t.Fatal(e)
	}
	if pid, path := l.Owner(); pid != os.Getpid() || path != l.Queue {
		t.Fatal(pid, path)
	}
	f.Close()
	if pid, _ := l.Owner(); pid != 0 {
		t.Fatal(pid)
	}
}

func TestClaimDuringProbe(t *testing.T) {
	l := Locations{Dir: t.TempDir(), Queue: "queue"}
	if e := os.Chmod(l.Dir, 0700); e != nil {
		t.Fatal(e)
	}
	f, e := os.Create(filepath.Join(l.Dir, "nowsync.owner"))
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	if e = tryLock(f); e != nil {
		t.Fatal(e)
	}
	go func() { time.Sleep(5 * time.Millisecond); f.Close() }()
	owner, e := l.Claim()
	if e != nil {
		t.Fatal(e)
	}
	owner.Close()
}

func TestLinuxFallback(t *testing.T) {
	if runtime.GOOS != "linux" {
		return
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("NOWSYNC_ROOT", "")
	t.Setenv("XDG_STATE_HOME", "relative")
	l, e := Resolve()
	if e != nil || l.Queue != filepath.Join(home, ".local/state/nowsync/queue.db") {
		t.Fatal(l, e)
	}
}
