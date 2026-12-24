//go:build !windows

package store

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPrivacy(t *testing.T) {
	p := pathFor(t)
	d := filepath.Dir(p)
	s := openTest(t, p)
	if _, err := s.db.Exec("pragma user_version=0"); err != nil {
		t.Fatal(err)
	}
	for path, mode := range map[string]os.FileMode{d: 0700, p: 0600, p + "-wal": 0600, p + "-shm": 0600} {
		info, e := os.Stat(path)
		if e != nil || info.Mode().Perm() != mode {
			t.Errorf("unsafe mode %s", path)
		}
	}
	s.Close()
	link := d + "link"
	if err := os.Symlink(d, link); err != nil {
		t.Fatal(err)
	}
	if x, e := Open(filepath.Join(link, "other")); e == nil {
		x.Close()
		t.Error("accepted symlink directory")
	}
	if err := os.Chmod(d, 0750); err != nil {
		t.Fatal(err)
	}
	if x, e := Open(p); e == nil {
		x.Close()
		t.Error("accepted group access")
	}
}

// Home directories are symlinks on some systems, so only the queue's own
// directory has to be a real one.
func TestSymlinkAncestor(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "home")
	if err := os.Mkdir(filepath.Join(root, "real"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("real", link); err != nil {
		t.Fatal(err)
	}
	openTest(t, filepath.Join(link, "nowsync", "queue.db"))
}
