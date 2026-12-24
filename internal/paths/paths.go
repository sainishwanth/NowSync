package paths

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"

	"github.com/sainishwanth/NowSync/internal/ipc"
)

type Locations struct{ Dir, Queue, Endpoint, Config, Workspace string }

func Resolve() (Locations, error) {
	root := os.Getenv("NOWSYNC_ROOT")
	dir := root
	settings, workspace := root, filepath.Join(root, "workspace")
	if root == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return Locations{}, err
		}
		workspace = filepath.Join(home, "NowSync")
		if settings, err = os.UserConfigDir(); err != nil {
			return Locations{}, err
		}
		if runtime.GOOS == "linux" {
			settings = filepath.Join(settings, "nowsync")
		} else {
			settings = filepath.Join(settings, "NowSync")
		}
		dir, err = ipc.RuntimeDir()
		if err != nil {
			return Locations{}, err
		}
		switch runtime.GOOS {
		case "windows":
			root = dir
		case "darwin":
			root = filepath.Join(home, "Library", "Application Support", "NowSync")
		default:
			base := os.Getenv("XDG_STATE_HOME")
			if !filepath.IsAbs(base) {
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
	return Locations{dir, filepath.Join(root, "queue.db"), endpoint, filepath.Join(settings, "config.json"), workspace}, err
}
