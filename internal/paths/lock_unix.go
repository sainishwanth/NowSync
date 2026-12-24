//go:build linux || darwin

package paths

import (
	"os"
	"syscall"
)

func tryLock(f *os.File) error {
	e := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
	if e == syscall.EWOULDBLOCK {
		return ErrOwned
	}
	return e
}
