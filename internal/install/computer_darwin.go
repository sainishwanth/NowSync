package install

import (
	"runtime"

	"golang.org/x/sys/unix"
)

// computer sees through Rosetta, which runs Intel programs on Apple silicon.
// Intel computers do not know this setting.
func computer() string {
	if translated, err := unix.SysctlUint32("sysctl.proc_translated"); err == nil && translated == 1 {
		return "darwin/arm64"
	}
	return runtime.GOOS + "/" + runtime.GOARCH
}
