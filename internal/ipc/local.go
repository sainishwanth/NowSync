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
		return "", errors.New("IPC directory must be absolute, user-owned and 0700")
	}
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

func RuntimeDir() (string, error) {
	d := os.Getenv("XDG_RUNTIME_DIR")
	if runtime.GOOS != "linux" || d == "" {
		d = fmt.Sprintf("/tmp/nowsync-%d", os.Geteuid())
		if err := os.Mkdir(d, 0700); err != nil && !os.IsExist(err) {
			return "", err
		}
	}
	_, err := endpoint(d)
	return d, err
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
