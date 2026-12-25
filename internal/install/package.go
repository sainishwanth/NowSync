package install

import (
	"debug/buildinfo"
	"fmt"
	"runtime"
	"slices"
	"strconv"
	"strings"
)

// suits refuses the program that runs when it was built for another computer.
// Emulation hides that at first, but the program is slower and fails without it.
func (f *Folder) suits(source string) error {
	// Older binaries may lack build settings. For a self-install the running
	// program also identifies the package.
	system, arch := runtime.GOOS, runtime.GOARCH
	if info, err := buildinfo.ReadFile(source); err == nil {
		for _, setting := range info.Settings {
			switch setting.Key {
			case "GOOS":
				system = setting.Value
			case "GOARCH":
				arch = setting.Value
			}
		}
	}
	program := system + "/" + arch
	if program == f.computer {
		return nil
	}
	dashed := func(system string) string { return strings.ReplaceAll(system, "/", "-") }
	return fmt.Errorf("this package is for %s and this computer is %s; nothing was changed. Use the package with %[2]s in its name", dashed(program), dashed(f.computer))
}

// newer returns old when that is a newer version than next. A version without
// three numbers, such as dev, is neither newer nor older.
func newer(old, next string) string {
	a, b := numbers(old), numbers(next)
	if a == nil || b == nil || slices.Compare(a, b) <= 0 {
		return ""
	}
	return old
}

func numbers(version string) []uint64 {
	parts := strings.Split(version, ".")
	if len(parts) != 3 {
		return nil
	}
	var list []uint64
	for _, part := range parts {
		n, err := strconv.ParseUint(part, 10, 32)
		if err != nil {
			return nil
		}
		list = append(list, n)
	}
	return list
}

func linuxComputer(machine string) string {
	switch machine {
	case "x86_64":
		return "linux/amd64"
	case "aarch64":
		return "linux/arm64"
	}
	return "linux/" + runtime.GOARCH
}
