//go:build windows

package main

import (
	"os/exec"
	"slices"
	"testing"
	"time"
)

// A process whose parent has gone keeps its parent's id, which Windows gives to another process later. A walk from
// an id that names no process any more lists nothing: what still carries it as its parent is not known to be below
// the process the caller meant, and the caller suspends and kills what is listed.
func TestAWalkFromAnIDThatNamesNoProcessListsNothing(t *testing.T) {
	cmd := exec.Command("cmd.exe", "/c", "start", "/b", "ping", "-n", "60", "127.0.0.1")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	root := uint32(cmd.Process.Pid)
	// cmd's handle keeps its id and start time readable after it exits, until Wait.
	var below []uint32
	for deadline := time.Now().Add(20 * time.Second); len(below) == 0 && time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		below = windowsDescendants(root, nil)
	}
	t.Cleanup(func() {
		for _, pid := range below {
			terminateWindowsProcess(pid)
		}
	})
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if len(below) == 0 {
		t.Fatal("the process cmd left running was not listed while cmd's id was held")
	}
	for _, pid := range windowsDescendants(root, nil) {
		if slices.Contains(below, pid) {
			t.Fatalf("a walk from an id that names no process any more listed %d", pid)
		}
	}
}
