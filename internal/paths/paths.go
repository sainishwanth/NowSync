package paths

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"

	"github.com/sainishwanth/NowSync/internal/ipc"
)

type Locations struct{ Dir, Queue, Endpoint string }

func Resolve() (Locations, error) {
	root := os.Getenv("NOWSYNC_ROOT")
	dir := root
	if root == "" {
		var err error
		dir, err = ipc.RuntimeDir()
		if err != nil {
			return Locations{}, err
		}
		switch runtime.GOOS {
		case "windows":
			root = dir
		case "darwin":
			home, e := os.UserHomeDir()
			if e != nil {
				return Locations{}, e
			}
			root = filepath.Join(home, "Library", "Application Support", "NowSync")
		default:
			base := os.Getenv("XDG_STATE_HOME")
			if !filepath.IsAbs(base) {
				home, e := os.UserHomeDir()
				if e != nil {
					return Locations{}, e
				}
				base = filepath.Join(home, ".local", "state")
			}
			root = filepath.Join(base, "nowsync")
		}
	}
	if !filepath.IsAbs(root) {
		return Locations{}, errors.New("absolute state directory required")
	}
	dir = filepath.Clean(dir)
	endpoint, err := ipc.Address(dir)
	return Locations{dir, filepath.Join(root, "queue.db"), endpoint}, err
}
