//go:build windows

package main

import "golang.org/x/sys/windows"

// awaitChildExit blocks until the process pid has exited. Waiting reaps nothing on Windows: the exit code
// stays readable for as long as anyone holds a handle to the process — the exec.Cmd that started it, or
// the adoption that took it on (background_job_adopt_windows.go) — and that handle is also what keeps
// pid from naming another process meanwhile. A pid that cannot be opened has gone already.
//
// It has to block: the waiter marks a job it returns for as being reaped, and a job being reaped is no
// longer killed by anything (killable), so a wait that returned at once left every running job beyond
// bg_kill, the session's end and the runner's stop.
func awaitChildExit(pid int) {
	h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return
	}
	defer windows.CloseHandle(h)
	_, _ = windows.WaitForSingleObject(h, windows.INFINITE)
}
