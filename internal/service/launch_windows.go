package service

import (
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

// The service has no visible console that a terminal editor could use.
func separate(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NEW_CONSOLE | windows.CREATE_NEW_PROCESS_GROUP, NoInheritHandles: true}
}
