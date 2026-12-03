//go:build !windows

package main

import (
	"os/exec"
	"time"
)

// claudeTurnCommands is empty here: Claude Code ends the command a stopped turn was running itself, by its
// process group.
type claudeTurnCommands struct{}

func listClaudeTurnCommands(*exec.Cmd, time.Time) claudeTurnCommands { return claudeTurnCommands{} }

func (claudeTurnCommands) end() int { return 0 }
