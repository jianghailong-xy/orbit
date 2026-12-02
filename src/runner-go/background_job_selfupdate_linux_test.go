//go:build linux

package main

import (
	"fmt"
	"os"
	"strings"
	"testing"
)

// processState is the state letter /proc gives pid — "Z" for a zombie — or "" for no such process.
func processState(pid int) string {
	data, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return ""
	}
	stat := string(data)
	fields := strings.Fields(stat[strings.LastIndexByte(stat, ')')+1:])
	if len(fields) == 0 {
		return ""
	}
	return fields[0]
}

// exitedUnreaped reports whether pid has exited and waits to be reaped: a zombie.
func exitedUnreaped(pid int) bool { return processState(pid) == "Z" }

// requireRunning holds that pid is a running process. A zombie answers signal 0 as well, so it is
// ruled out first.
func requireRunning(t *testing.T, pid int, what string) {
	t.Helper()
	if state := processState(pid); state == "" || state == "Z" {
		t.Fatalf("%s (pid %d) is not running: /proc state %q", what, pid, state)
	}
	if !processAlive(pid) {
		t.Fatalf("%s (pid %d) does not answer signal 0", what, pid)
	}
}
