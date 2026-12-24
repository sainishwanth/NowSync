package paths

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/sainishwanth/NowSync/internal/ipc"
)

var ErrOwned = errors.New("service already running")

type owner struct {
	PID   int
	Queue string
}

// The queue lock alone cannot protect a shared endpoint when XDG_STATE_HOME differs.
func (l Locations) Claim() (*os.File, error) {
	if e := os.MkdirAll(l.Dir, 0700); e != nil {
		return nil, e
	}
	if e := ipc.CheckDir(l.Dir); e != nil {
		return nil, e
	}
	f, e := os.OpenFile(filepath.Join(l.Dir, "nowsync.owner"), os.O_CREATE|os.O_RDWR, 0600)
	if e != nil {
		return nil, e
	}
	// A passive probe briefly takes this lock to distinguish stale metadata.
	e = tryLock(f)
	if e == ErrOwned {
		time.Sleep(25 * time.Millisecond)
		e = tryLock(f)
	}
	if e == nil {
		if e = f.Truncate(0); e == nil {
			e = json.NewEncoder(f).Encode(owner{os.Getpid(), l.Queue})
		}
	}
	if e != nil {
		f.Close()
		return nil, e
	}
	return f, nil
}

func (l Locations) Owner() (int, string) {
	f, e := os.OpenFile(filepath.Join(l.Dir, "nowsync.owner"), os.O_RDWR, 0)
	if e != nil {
		return 0, ""
	}
	defer f.Close()
	if tryLock(f) != ErrOwned {
		return 0, ""
	}
	var o owner
	if json.NewDecoder(io.LimitReader(f, 65536)).Decode(&o) != nil {
		return -1, ""
	}
	return o.PID, o.Queue
}
