//go:build linux || darwin

package ipc

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
)

func endpoint(dir string) (string, error) {
	info, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	if !filepath.IsAbs(dir) || !info.IsDir() || info.Mode().Perm() != 0700 || info.Sys().(*syscall.Stat_t).Uid != uint32(os.Geteuid()) {
		return "", fmt.Errorf("IPC directory must be absolute, user-owned and 0700: %w", os.ErrPermission)
	}
	return Address(dir)
}

func Address(dir string) (string, error) {
	p := filepath.Join(dir, "nowsync.sock")
	limit := len(syscall.RawSockaddrUnix{}.Path) - 1
	if len(p) > limit {
		return "", fmt.Errorf("IPC socket path exceeds %d bytes", limit)
	}
	return p, nil
}

func Listen(dir string) (net.Listener, error) {
	p, e := endpoint(dir)
	if e != nil {
		return nil, e
	}
	l, e := net.Listen("unix", p)
	if e != nil {
		return nil, e
	}
	return verifiedListener{l}, nil
}

func Dial(ctx context.Context, dir string) (net.Conn, error) {
	p, e := endpoint(dir)
	if e != nil {
		return nil, e
	}
	if _, e = os.Lstat(p); e != nil {
		return nil, e
	}
	c, e := new(net.Dialer).DialContext(ctx, "unix", p)
	if e != nil {
		return nil, e
	}
	if !verified(c) {
		c.Close()
		return nil, os.ErrPermission
	}
	return c, nil
}

// A session-specific XDG_RUNTIME_DIR would split clients across sockets.
func runtimePath(candidate, fallback string) string {
	if _, err := endpoint(candidate); err == nil {
		return candidate
	}
	return fallback
}

func RuntimeDir() (string, error) {
	if runtime.GOOS == "darwin" {
		// macOS may clean /tmp under a running service, which would make it unreachable.
		home, err := os.UserHomeDir()
		return filepath.Join(home, "Library", "Application Support", "NowSync"), err
	}
	uid := os.Geteuid()
	return runtimePath(fmt.Sprintf("/run/user/%d", uid), fmt.Sprintf("/tmp/nowsync-%d", uid)), nil
}

// RemoveStale requires the service ownership lock.
func RemoveStale(dir string) error {
	p, e := endpoint(dir)
	if e != nil {
		return e
	}
	i, e := os.Lstat(p)
	if os.IsNotExist(e) {
		return nil
	}
	if e != nil {
		return e
	}
	if i.Mode()&os.ModeSocket == 0 {
		return errors.New("unexpected IPC file")
	}
	return os.Remove(p)
}

type verifiedListener struct{ net.Listener }

func (l verifiedListener) Accept() (net.Conn, error) {
	for {
		c, e := l.Listener.Accept()
		if e != nil {
			return nil, e
		}
		if verified(c) {
			return c, nil
		}
		c.Close()
	}
}

func verified(c net.Conn) bool {
	raw, e := c.(*net.UnixConn).SyscallConn()
	if e != nil {
		return false
	}
	ok := false
	return raw.Control(func(fd uintptr) { ok = sameUser(int(fd), uint32(os.Geteuid())) }) == nil && ok
}

func CheckDir(dir string) error { _, err := endpoint(dir); return err }
