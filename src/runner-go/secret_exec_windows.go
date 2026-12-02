package main

import (
	"os/exec"
	"syscall"
)

// secretExecPrepare leaves the command in the console's process group, so a Ctrl+C typed there reaches it as
// it reaches orbit.
func secretExecPrepare(*exec.Cmd) {}

// secretExecSignal ends the command and everything it started, whatever the signal: Windows delivers no
// signal to another process (Process.Signal answers an error and the command runs on), so a revocation's
// SIGTERM, its SIGKILL after the grace and a signal orbit itself received all end the tree.
func secretExecSignal(cmd *exec.Cmd, _ syscall.Signal) { _ = terminateSessionProcessTree(cmd) }
