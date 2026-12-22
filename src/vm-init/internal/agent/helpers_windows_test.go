//go:build windows

package agent

import (
	"os/exec"
	"testing"

	"golang.org/x/sys/windows"
)

func processGone(pid int) bool {
	h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return true
	}
	defer windows.CloseHandle(h)
	ev, _ := windows.WaitForSingleObject(h, 0)
	return ev == windows.WAIT_OBJECT_0
}

// makeReparsePoint makes link a junction to the directory target, which needs no privilege.
func makeReparsePoint(t *testing.T, link, target string) {
	t.Helper()
	if out, err := exec.Command("cmd", "/c", "mklink", "/J", link, target).CombinedOutput(); err != nil {
		t.Fatalf("mklink /J: %v: %s", err, out)
	}
}

func stdoutIsTerminal() bool {
	var mode uint32
	return windows.GetConsoleMode(windows.Stdout, &mode) == nil
}

// detach does nothing: a Job Object holds every descendant.
func detach(*exec.Cmd) {}
