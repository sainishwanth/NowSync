package service

import "os/exec"

// launch starts an editor that outlives the service. No shell is involved, so
// every argument arrives as it was configured. failed is called if the editor
// ends with an error.
func launch(argv []string, dir string, failed func()) error {
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = dir
	separate(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() {
		if cmd.Wait() != nil {
			failed()
		}
	}()
	return nil
}
