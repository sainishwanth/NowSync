package ipc

import (
	"context"
	"os"
	"runtime"
	"testing"
	"time"
)

func private(t *testing.T) string {
	if runtime.GOOS == "windows" {
		return t.TempDir()
	}
	d, e := os.MkdirTemp("/tmp", "ns")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { os.RemoveAll(d) })
	return d
}

func TestLocal(t *testing.T) {
	d := private(t)
	l, e := Listen(d)
	if e != nil {
		t.Fatal(e)
	}
	defer l.Close()
	if second, e := Listen(d); e == nil {
		second.Close()
		t.Fatal("duplicate listener")
	}
	done := make(chan error, 1)
	go func() {
		c, e := l.Accept()
		if e == nil {
			c.SetDeadline(time.Now().Add(5 * time.Second))
			_, e = c.Write([]byte{42})
			c.Close()
		}
		done <- e
	}()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	c, e := Dial(ctx, d)
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(5 * time.Second))
	var b [1]byte
	if _, e = c.Read(b[:]); e != nil || b[0] != 42 {
		t.Fatal("read", e)
	}
	if e = <-done; e != nil {
		t.Fatal(e)
	}
}
