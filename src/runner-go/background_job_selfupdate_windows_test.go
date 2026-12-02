//go:build windows

package main

import (
	"testing"

	"golang.org/x/sys/windows"
)

// exitedUnreaped reports whether pid has exited while a handle to it is still open — the exec.Cmd of the image
// that handed the job on — so that its exit code can still be read off it.
func exitedUnreaped(pid int) bool {
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	event, _ := windows.WaitForSingleObject(h, 0)
	return event == windows.WAIT_OBJECT_0
}

// requireRunning holds that pid is a running process.
func requireRunning(t *testing.T, pid int, what string) {
	t.Helper()
	if !processAlive(pid) {
		t.Fatalf("%s (pid %d) is not running", what, pid)
	}
}
