//go:build !windows

package main

import (
	"fmt"
	"os"
	"syscall"
)

// selfUpdateHandsOnJobs: the restart into a self-update is an exec, which keeps the pid, so the jobs
// the sessions host are handed on to the next image rather than ended (background_job_handoff.go).
const selfUpdateHandsOnJobs = true

// execCurrentProcess starts a clean runner process image. In particular, it is
// used after a live-update attempt returns so a partially stopped runLoop is
// never reused in-process.
func execCurrentProcess() error {
	exe, err := resolvedExecutable()
	if err != nil {
		return err
	}
	return syscall.Exec(exe, os.Args, os.Environ())
}

// stagedReleasePath is where a downloaded release is written and tested before it replaces exe.
func stagedReleasePath(exe string) string { return fmt.Sprintf("%s.new-%d", exe, os.Getpid()) }

// replaceExecutable moves the tested release at staged over exe: a rename, which a running binary
// does not stand in the way of here.
func replaceExecutable(staged, exe string) error { return os.Rename(staged, exe) }

// retryWhileFileBusy runs op once: nothing here holds a file just written the way a Windows virus
// scanner does.
func retryWhileFileBusy(op func() error) error { return op() }

// removeReplacedExecutables has nothing to remove here: a rename over the binary leaves no old copy.
func removeReplacedExecutables() {}
