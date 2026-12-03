//go:build windows

package main

import (
	"os/exec"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// endCommandShellsSince ends the command shells cli started at or after since, each with everything under
// it, and returns how many it ended. shells names the programs the CLI runs an agent's command in, lower
// case. The CLI itself, `orbit mcp` and a shell that started before since are kept.
func endCommandShellsSince(cli *exec.Cmd, since time.Time, shells map[string]bool) int {
	if cli == nil || cli.Process == nil || since.IsZero() {
		return 0
	}
	ended := 0
	for _, pid := range commandShellsSince(uint32(cli.Process.Pid), since.UnixNano(), shells) {
		for _, child := range freezeWindowsDescendants(pid) {
			terminateWindowsProcess(child)
		}
		terminateWindowsProcess(pid)
		ended++
	}
	return ended
}

// commandShellsSince lists the shells directly below cli that started at or after since (Unix ns).
func commandShellsSince(cli uint32, since int64, shells map[string]bool) []uint32 {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil
	}
	defer windows.CloseHandle(snapshot)
	var out []uint32
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		if entry.ParentProcessID != cli || !shells[strings.ToLower(windows.UTF16ToString(entry.ExeFile[:]))] {
			continue
		}
		if started, ok := windowsProcessStart(entry.ProcessID); ok && started >= since {
			out = append(out, entry.ProcessID)
		}
	}
	return out
}

// turnCommandShells are the programs Claude Code and Kimi Code start for an agent's command on Windows,
// each a child of the CLI itself: Git Bash (Kimi Code 2.8.1, and Claude Code's Bash tool), and cmd.exe, which
// Claude Code 2.1.335 runs its PowerShell tool's shell under, with those shells themselves.
var turnCommandShells = map[string]bool{"cmd.exe": true, "pwsh.exe": true, "powershell.exe": true, "bash.exe": true}

// turnCommands are the processes of the commands a stop is about to cut, listed before the CLI is asked to
// stop. Both CLIs end a stopped command's tree with `taskkill /T /F`, which Windows refuses ("Access
// denied") to a user signed in over SSH. Claude Code then ends only the cmd.exe it started, and the shell
// and the command under it run on to their end with no parent to find them by; Kimi Code ends nothing, and
// answers the stop with the whole tree still running (measured on the Windows test runner, 2026-12-03:
// `ping -n 180` and `ping -n 400` ran on after the stop). So the tree is read while it still hangs together.
type turnCommands []windowsProcessRef

// listTurnCommands lists the commands the CLI started at or after since, when the earliest shell call still
// open was made (openShellCalls). The CLI itself, `orbit mcp` and what started before since are not among
// them; a zero since, no shell call open, lists nothing.
func listTurnCommands(cli *exec.Cmd, since time.Time) turnCommands {
	return commandTreesSince(cli, since, turnCommandShells)
}

// end ends what is left of the commands once the CLI has answered the stop, and returns how many processes
// it ended: none where the CLI could end them itself.
func (c turnCommands) end() int { return endWindowsProcesses(c) }

// windowsProcessRef names one process for longer than its id does: Windows hands the id of a process that
// has ended to the next one it starts, and that one started later.
type windowsProcessRef struct {
	pid     uint32
	started int64
}

// commandTreesSince lists every process of the commands cli started at or after since: each command shell
// directly below cli and everything under it, as they run now. Nothing is suspended or ended.
func commandTreesSince(cli *exec.Cmd, since time.Time, shells map[string]bool) []windowsProcessRef {
	if cli == nil || cli.Process == nil || since.IsZero() {
		return nil
	}
	var out []windowsProcessRef
	for _, shell := range commandShellsSince(uint32(cli.Process.Pid), since.UnixNano(), shells) {
		for _, pid := range append([]uint32{shell}, windowsDescendants(shell, nil)...) {
			if started, ok := windowsProcessStart(pid); ok {
				out = append(out, windowsProcessRef{pid: pid, started: started})
			}
		}
	}
	return out
}

// endWindowsProcesses ends each of refs that still runs, with everything under it now, and returns how
// many of them it ended. A process whose id has passed to another since it was listed is left alone.
func endWindowsProcesses(refs []windowsProcessRef) int {
	ended := 0
	for _, ref := range refs {
		if started, ok := windowsProcessStart(ref.pid); !ok || started != ref.started || windowsProcessExited(ref.pid) {
			continue
		}
		for _, child := range freezeWindowsDescendants(ref.pid) {
			terminateWindowsProcess(child)
		}
		terminateWindowsProcess(ref.pid)
		ended++
	}
	return ended
}

// windowsProcessExited reports whether pid has ended: its id and start time stay readable for as long as
// anything holds a handle to it.
func windowsProcessExited(pid uint32) bool {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return true
	}
	defer windows.CloseHandle(h)
	var code uint32
	const stillActive = 259
	return windows.GetExitCodeProcess(h, &code) == nil && code != stillActive
}
