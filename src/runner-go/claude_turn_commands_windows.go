//go:build windows

package main

import (
	"os/exec"
	"time"
)

// claudeCommandShells are the programs Claude Code starts for an agent's command on Windows, each a child
// of the CLI itself: cmd.exe, which it runs the command's PowerShell or Git Bash under (Claude Code 2.1.335),
// and those shells themselves.
var claudeCommandShells = map[string]bool{"cmd.exe": true, "pwsh.exe": true, "powershell.exe": true, "bash.exe": true}

// claudeTurnCommands are the processes of the commands a stop is about to cut, listed before the CLI is
// asked to stop. Claude Code ends a stopped command's tree with `taskkill /T /F`, which Windows refuses
// ("Access denied") to a user signed in over SSH; it then ends only the cmd.exe it started, and the shell
// and the command under it run on to their end with no parent to find them by (measured on the Windows test
// runner, 2026-12-03: `ping -n 180` ran on after the stop). So the tree is read while it still hangs together.
type claudeTurnCommands []windowsProcessRef

// listClaudeTurnCommands lists the commands the CLI started at or after since, when the earliest shell call
// still open was made (claudeShellCalls). The CLI itself, `orbit mcp` and what started before since are not
// among them; a zero since, no shell call open, lists nothing.
func listClaudeTurnCommands(cli *exec.Cmd, since time.Time) claudeTurnCommands {
	return commandTreesSince(cli, since, claudeCommandShells)
}

// end ends what is left of the commands once the CLI has confirmed the stop, and returns how many processes
// it ended: none where the CLI could end them itself.
func (c claudeTurnCommands) end() int { return endWindowsProcesses(c) }
