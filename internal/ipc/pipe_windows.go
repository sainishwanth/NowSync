package ipc

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net"
	"os"
	"path/filepath"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
)

func RuntimeDir() (string, error) {
	d, e := os.UserCacheDir()
	if e != nil {
		return "", e
	}
	return filepath.Join(d, "NowSync"), nil
}

func RemoveStale(string) error { return nil }
func pipe(dir string) (string, *windows.SID, error) {
	u, e := windows.GetCurrentProcessToken().GetTokenUser()
	if e != nil {
		return "", nil, e
	}
	sid := u.User.Sid
	// The default pipe follows the account, even across different environment blocks.
	if base, err := RuntimeDir(); err == nil && dir == base && os.Getenv("NOWSYNC_ROOT") == "" {
		dir = ""
	}
	return fmt.Sprintf(`\\.\pipe\NowSync-%x`, sha256.Sum256([]byte(sid.String()+":"+dir))), sid, nil
}

func Listen(dir string) (net.Listener, error) {
	p, s, e := pipe(dir)
	if e != nil {
		return nil, e
	}
	id := s.String()
	// go-winio creates the first instance exclusively and rejects remote clients.
	return winio.ListenPipe(p, &winio.PipeConfig{SecurityDescriptor: "O:" + id + "D:P(A;;GA;;;" + id + ")"})
}

func Dial(ctx context.Context, dir string) (net.Conn, error) {
	p, s, e := pipe(dir)
	if e != nil {
		return nil, e
	}
	c, e := winio.DialPipeContext(ctx, p)
	if e != nil {
		return nil, e
	}
	if !verified(windows.Handle(c.(interface{ Fd() uintptr }).Fd()), s) {
		c.Close()
		return nil, os.ErrPermission
	}
	return c, nil
}

func verified(h windows.Handle, s *windows.SID) bool {
	sd, e := windows.GetSecurityInfo(h, windows.SE_KERNEL_OBJECT, windows.OWNER_SECURITY_INFORMATION)
	if e != nil {
		return false
	}
	owner, _, e := sd.Owner()
	if e != nil || !s.Equals(owner) {
		return false
	}
	var pid uint32
	if windows.GetNamedPipeServerProcessId(h, &pid) != nil {
		return false
	}
	proc, e := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if e != nil {
		return false
	}
	defer windows.CloseHandle(proc)
	var tok windows.Token
	if windows.OpenProcessToken(proc, windows.TOKEN_QUERY, &tok) != nil {
		return false
	}
	defer tok.Close()
	u, e := tok.GetTokenUser()
	return e == nil && s.Equals(u.User.Sid)
}

func Address(dir string) (string, error) { p, _, err := pipe(dir); return p, err }

func CheckDir(dir string) error {
	i, e := os.Lstat(dir)
	if e != nil {
		return e
	}
	if !i.IsDir() {
		return os.ErrPermission
	}
	return nil
}
