package main

import (
	"context"

	"golang.org/x/sys/windows"
)

// Windows terminates a process when its console-close handler returns.
// Hold that callback until the service has released its queue.
func consoleClose(cancel context.CancelFunc) func() {
	done := make(chan struct{})
	proc := windows.NewLazySystemDLL("kernel32.dll").NewProc("SetConsoleCtrlHandler")
	handler := windows.NewCallback(func(event uint32) uintptr {
		if event != windows.CTRL_CLOSE_EVENT {
			return 0
		}
		cancel()
		<-done
		return 1
	})
	proc.Call(handler, 1)
	return func() { close(done); proc.Call(handler, 0) }
}

func closeInheritedSockets() {}
