//go:build linux || darwin

package main

import (
	"context"
	"os"
	"strconv"

	"golang.org/x/sys/unix"
)

func consoleClose(context.CancelFunc) func() { return func() {} }

// A launcher outside Go can leave sockets without FD_CLOEXEC.
func closeInheritedSockets() {
	files, e := os.ReadDir("/dev/fd")
	if e != nil {
		files, _ = os.ReadDir("/proc/self/fd")
	}
	for _, file := range files {
		fd, e := strconv.Atoi(file.Name())
		if e != nil || fd < 3 {
			continue
		}
		var st unix.Stat_t
		if unix.Fstat(fd, &st) == nil && st.Mode&unix.S_IFMT == unix.S_IFSOCK {
			unix.Close(fd)
		}
	}
}
