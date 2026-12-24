package service

import (
	"os"
)

type AlreadyRunningError struct{}

func (*AlreadyRunningError) Error() string { return "NowSync already running" }

var ErrAlreadyRunning = &AlreadyRunningError{}

func acquire(path string) (*os.File, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = lock(f); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}
