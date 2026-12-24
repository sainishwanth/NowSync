package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"syscall"

	"github.com/sainishwanth/NowSync/internal/client"
	"github.com/sainishwanth/NowSync/internal/paths"
	"github.com/sainishwanth/NowSync/internal/service"
)

func daemon(l paths.Locations, stderr io.Writer) int {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	defer consoleClose(stop)()
	f, e := l.Claim()
	claimed := e == nil
	if claimed {
		defer f.Close()
		e = service.Run(ctx, service.Options{Dir: l.Dir, Queue: l.Queue, Config: l.Config, Workspace: l.Workspace, Version: version})
	}
	switch {
	case e == nil:
		return 0
	case errors.Is(e, service.ErrAlreadyRunning), errors.Is(e, paths.ErrOwned):
		fmt.Fprintln(stderr, paths.ErrOwned)
		return client.ExitOwned
	case errors.Is(e, os.ErrPermission):
		fmt.Fprintln(stderr, client.ErrPermission)
		return client.ExitPermission
	default:
		var op *net.OpError
		if claimed && !errors.As(e, &op) && e.Error() != "unexpected IPC file" {
			fmt.Fprintln(stderr, client.ErrQueue)
			return client.ExitQueue
		}
		fmt.Fprintln(stderr, client.ErrFailed)
		return client.ExitStart
	}
}
