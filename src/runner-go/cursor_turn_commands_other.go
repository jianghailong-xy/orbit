//go:build !windows

package main

import (
	"os/exec"
	"time"
)

// endCursorTurnCommands has nothing to do here: Cursor CLI ends the command a stopped turn was running
// itself (docs/cursor-runtime-contract.md §3.3).
func endCursorTurnCommands(*exec.Cmd, time.Time) int { return 0 }
