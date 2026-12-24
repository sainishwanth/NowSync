//go:build linux || darwin

package main

import (
	"os"
	"os/exec"
	"testing"

	"golang.org/x/sys/unix"
)

func TestInheritedSocket(t *testing.T) {
	if os.Getenv("NOWSYNC_SOCKET_CHILD") == "1" {
		closeInheritedSockets()
		var st unix.Stat_t
		if unix.Fstat(3, &st) == nil && st.Mode&unix.S_IFMT == unix.S_IFSOCK {
			t.Fatal("socket inherited")
		}
		return
	}
	pair, e := unix.Socketpair(unix.AF_UNIX, unix.SOCK_STREAM, 0)
	if e != nil {
		t.Fatal(e)
	}
	defer unix.Close(pair[0])
	f := os.NewFile(uintptr(pair[1]), "socket")
	defer f.Close()
	exe, e := os.Executable()
	if e != nil {
		t.Fatal(e)
	}
	cmd := exec.Command(exe, "-test.run=^TestInheritedSocket$")
	cmd.Env = append(os.Environ(), "NOWSYNC_SOCKET_CHILD=1")
	cmd.ExtraFiles = []*os.File{f}
	if out, e := cmd.CombinedOutput(); e != nil {
		t.Fatal(e, string(out))
	}
}
