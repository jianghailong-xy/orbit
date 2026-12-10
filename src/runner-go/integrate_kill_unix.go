//go:build linux || darwin

package main

import (
	"os/exec"
	"syscall"
)

// isSigkillExit reports whether err came from a process terminated directly by SIGKILL.
func isSigkillExit(err *exec.ExitError) bool {
	if err == nil || err.ProcessState == nil {
		return false
	}
	status, ok := err.ProcessState.Sys().(syscall.WaitStatus)
	return ok && status.Signaled() && status.Signal() == syscall.SIGKILL
}
