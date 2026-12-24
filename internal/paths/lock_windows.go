package paths

import (
	"os"

	"golang.org/x/sys/windows"
)

func tryLock(f *os.File) error {
	// Windows byte locks also block reads. Keep metadata outside the locked byte.
	e := windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &windows.Overlapped{Offset: 65536})
	if e == windows.ERROR_LOCK_VIOLATION {
		return ErrOwned
	}
	return e
}
