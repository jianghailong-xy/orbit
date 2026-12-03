//go:build windows

package main

import (
	"os/exec"
	"time"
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
	return endCommandShellsSince(cli, since, cursorCommandShells)
}
