package service

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestLock(t *testing.T) {
	p := filepath.Join(t.TempDir(), "owner.lock")
	f, e := acquire(p)
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	var conflict *AlreadyRunningError
	if _, err := acquire(p); !errors.As(err, &conflict) {
		t.Fatal("untyped contention")
	}
	if _, e = acquire(p); !errors.Is(e, ErrAlreadyRunning) {
		t.Fatal("second owner", e)
	}
	f.Close()
	if _, e = os.Stat(p); e != nil {
		t.Fatal(e)
	}
	f, e = acquire(p)
	if e != nil {
		t.Fatal(e)
	}
	f.Close()
}
