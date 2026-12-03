//go:build windows

package main

import (
	"os/exec"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// cursorCommandShells are the programs Cursor CLI runs an agent's command in on Windows: `pwsh -File
// <script>`, or Windows PowerShell where PowerShell 7 is not installed, each a child of the CLI itself.
var cursorCommandShells = map[string]bool{"pwsh.exe": true, "powershell.exe": true}

// endCursorTurnCommands ends the commands a stopped turn left running and returns how many it ended. On
// Windows, Cursor CLI 2026.10.14 answers session/cancel but leaves the command's shell and everything under it
// running to its end (measured on the Windows test runner, 2026-12-02: `ping -n 120` ran on after the stop).
// A command of the turn is a shell the CLI started at or after since; the CLI itself, `orbit mcp` and a
// command an earlier turn left are kept.
func endCursorTurnCommands(cli *exec.Cmd, since time.Time) int {
	if cli == nil || cli.Process == nil || since.IsZero() {
		return 0
	}
	ended := 0
	for _, pid := range cursorTurnShells(uint32(cli.Process.Pid), since.UnixNano()) {
		for _, child := range freezeWindowsDescendants(pid) {
			terminateWindowsProcess(child)
		}
		terminateWindowsProcess(pid)
		ended++
	}
	return ended
}

// cursorTurnShells lists the command shells directly below cli that started at or after since (Unix ns).
func cursorTurnShells(cli uint32, since int64) []uint32 {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil
	}
	defer windows.CloseHandle(snapshot)
	var out []uint32
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		if entry.ParentProcessID != cli || !cursorCommandShells[strings.ToLower(windows.UTF16ToString(entry.ExeFile[:]))] {
			continue
		}
		if started, ok := windowsProcessStart(entry.ProcessID); ok && started >= since {
			out = append(out, entry.ProcessID)
		}
	}
	return out
}
