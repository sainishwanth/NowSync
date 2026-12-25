//go:build !darwin && !linux && !windows

package install

import "runtime"

func computer() string { return runtime.GOOS + "/" + runtime.GOARCH }
