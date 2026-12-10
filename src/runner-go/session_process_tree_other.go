//go:build !linux && !darwin && !windows

package main

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
	"time"
)

// Unsupported runner platforms retain Go's direct-process cancellation.
func configureSessionProcessTree(cmd *exec.Cmd) {
	if cmd != nil {
		cmd.WaitDelay = 5 * time.Second
	}
}

func detachControllingTerminal(*exec.Cmd) {}

func terminateSessionProcessTree(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return os.ErrProcessDone
	}
	err := cmd.Process.Kill()
	if errors.Is(err, os.ErrProcessDone) {
		return nil
	}
	return err
}

// interruptSessionProcessGroup signals the engine alone: these platforms get no process group.
func interruptSessionProcessGroup(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return os.ErrProcessDone
	}
	return cmd.Process.Signal(os.Interrupt)
}

// askProcessToStop sends SIGTERM, where these platforms have it.
func askProcessToStop(cmd *exec.Cmd) error {
	if cmd == nil || cmd.Process == nil {
		return os.ErrProcessDone
	}
	return cmd.Process.Signal(syscall.SIGTERM)
}

// startProcessTree starts cmd: its process group is the tree.
func startProcessTree(cmd *exec.Cmd) error { return cmd.Start() }
