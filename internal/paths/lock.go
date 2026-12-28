package paths

import (
	"os"
	"path/filepath"
	"time"
)

// Lock waits up to patience until no other process holds this lock file. Closing the file
// gives the lock back, and so does the end of the process. The file stays: if it were
// deleted, two processes could each lock one of the same name.
func Lock(file string, patience time.Duration) (*os.File, error) {
	if e := os.MkdirAll(filepath.Dir(file), 0700); e != nil {
		return nil, e
	}
	f, e := os.OpenFile(file, os.O_CREATE|os.O_RDWR, 0600)
	if e != nil {
		return nil, e
	}
	end := time.Now().Add(patience)
	for e = tryLock(f); e == ErrOwned && time.Now().Before(end); e = tryLock(f) {
		time.Sleep(10 * time.Millisecond)
	}
	if e != nil {
		f.Close()
		return nil, e
	}
	return f, nil
}
