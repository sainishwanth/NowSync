package config

import (
	"errors"
	"os/exec"
	"path/filepath"
)

// find resolves a program once, in the user's shell environment. The service may
// later run without that PATH, for example when a browser started it.
func find(name string) (string, error) {
	program, err := exec.LookPath(name)
	if err != nil {
		return "", errors.New("program not found")
	}
	return filepath.Abs(program)
}
