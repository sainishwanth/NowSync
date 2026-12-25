//go:build linux || darwin

package store

import "os"

func protectBackup(path string) error { return os.Chmod(path, 0600) }
