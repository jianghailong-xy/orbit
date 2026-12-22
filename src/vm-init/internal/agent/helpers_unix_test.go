//go:build !windows

package agent

import (
	"os"
	"os/exec"
	"syscall"
	"testing"

	"golang.org/x/sys/unix"
)

func processGone(pid int) bool {
	for _, p := range liveProcesses() {
		if p.pid == pid {
			return false
		}
	}
	return true
}

// detach makes cmd start in a session and process group of its own.
func detach(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true} }

// makeReparsePoint makes link a symbolic link to the directory target, the Linux build's reparse point.
func makeReparsePoint(t *testing.T, link, target string) {
	t.Helper()
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
}

func stdoutIsTerminal() bool {
	_, err := unix.IoctlGetWinsize(1, unix.TIOCGWINSZ)
	return err == nil
}
