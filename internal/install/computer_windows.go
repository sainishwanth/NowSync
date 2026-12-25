package install

import (
	"debug/pe"
	"runtime"

	"golang.org/x/sys/windows"
)

func computer() string {
	var process, native uint16
	if windows.IsWow64Process2(windows.CurrentProcess(), &process, &native) == nil {
		switch native {
		case pe.IMAGE_FILE_MACHINE_ARM64:
			return "windows/arm64"
		case pe.IMAGE_FILE_MACHINE_AMD64:
			return "windows/amd64"
		}
	}
	return "windows/" + runtime.GOARCH
}
