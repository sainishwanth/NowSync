//go:build linux || darwin

package ipc

import (
	"os"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

func TestPrivateEndpoint(t *testing.T) {
	d := private(t)
	if err := os.Chmod(d, 0755); err != nil {
		t.Fatal(err)
	}
	if _, err := Listen(d); err == nil || !strings.Contains(err.Error(), "0700") {
		t.Fatal("expected privacy refusal", err)
	}
}

func TestByteLimit(t *testing.T) {
	d := private(t) + "/" + strings.Repeat("λ", 55)
	if err := os.Mkdir(d, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := endpoint(d); err == nil || !strings.Contains(err.Error(), "bytes") {
		t.Fatal("expected byte limit", err)
	}
}

func TestRuntime(t *testing.T) {
	d := private(t)
	t.Setenv("XDG_RUNTIME_DIR", d)
	if got := runtimePath(d, "fallback"); got != d {
		t.Fatal(got)
	}
	if err := os.Chmod(d, 0755); err != nil {
		t.Fatal(err)
	}
	if got := runtimePath(d, "fallback"); got != "fallback" {
		t.Fatal(got)
	}
	if err := os.Chmod(d, 0700); err != nil {
		t.Fatal(err)
	}
	p, _ := endpoint(d)
	if e := os.WriteFile(p, nil, 0600); e != nil {
		t.Fatal(e)
	}
	if RemoveStale(d) == nil {
		t.Fatal("removed regular file")
	}
}

func TestPeer(t *testing.T) {
	fds, e := unix.Socketpair(unix.AF_UNIX, unix.SOCK_STREAM, 0)
	if e != nil {
		t.Fatal(e)
	}
	defer unix.Close(fds[0])
	defer unix.Close(fds[1])
	if !sameUser(fds[0], uint32(os.Geteuid())) || sameUser(fds[0], uint32(os.Geteuid()+1)) {
		t.Fatal("peer UID")
	}
}
