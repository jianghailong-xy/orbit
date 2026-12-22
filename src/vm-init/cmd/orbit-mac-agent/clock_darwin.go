package main

import (
	"fmt"
	"os"
	"time"

	"orbit/vm-init/internal/agent"
)

// setClock is the half of set-time that sudo runs (agent.SetClockArg).
func setClock(verb string, args []string) bool {
	if verb != agent.SetClockArg || len(args) != 1 {
		return false
	}
	t, err := time.Parse(time.RFC3339Nano, args[0])
	if err == nil {
		err = agent.SetClock(t)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "orbit-mac-agent:", err)
		os.Exit(1)
	}
	return true
}
