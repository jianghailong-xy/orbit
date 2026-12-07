//go:build !windows

package main

import (
	"os/exec"
	"time"
)

// turnCommands is empty here: Claude Code and Kimi Code end the command a stopped turn was running
// themselves (Kimi Code 2.8.1 measured on Linux, 2026-12-03: `sleep 417` was gone when it answered the stop).
type turnCommands struct{}

func listTurnCommands(*exec.Cmd, time.Time) turnCommands { return turnCommands{} }

func (turnCommands) end() int { return 0 }
