package main

import "os/exec"

func waitSessionProcessTree(cmd *exec.Cmd) error {
	err := cmd.Wait()
	terminateErr := terminateSessionProcessTree(cmd)
	if err != nil {
		return err
	}
	return terminateErr
}

func combinedOutputSessionProcessTree(cmd *exec.Cmd) ([]byte, error) {
	out, err := cmd.CombinedOutput()
	terminateErr := terminateSessionProcessTree(cmd)
	if err != nil {
		return out, err
	}
	return out, terminateErr
}

// startSessionProcessTree starts cmd, configured by configureSessionProcessTree, so that its whole tree can be
// ended with terminateSessionProcessTree: on Windows inside a job object of its own (startProcessTree).
func startSessionProcessTree(cmd *exec.Cmd) error { return startProcessTree(cmd) }
