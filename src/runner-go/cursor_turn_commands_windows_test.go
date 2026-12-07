//go:build windows

package main

import (
	"os"
	"os/exec"
	"testing"
	"time"
)

// A stopped Cursor turn's commands end with it on Windows: the shells the CLI started during the turn and
// what runs under them, while a shell an earlier turn left is kept. This test process stands in for the CLI.
func TestCursorStoppedTurnEndsItsCommandsOnWindows(t *testing.T) {
	shell := func() *exec.Cmd {
		cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "ping -n 120 127.0.0.1 | Out-Null")
		if err := cmd.Start(); err != nil {
			t.Skipf("powershell.exe cannot start here: %v", err)
		}
		t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
		return cmd
	}
	earlier := shell()
	time.Sleep(50 * time.Millisecond)
	since := time.Now()
	turn := shell()
	var pings []uint32
	for deadline := time.Now().Add(15 * time.Second); len(pings) == 0 && time.Now().Before(deadline); time.Sleep(100 * time.Millisecond) {
		pings = windowsDescendants(uint32(turn.Process.Pid), nil)
	}
	if len(pings) == 0 {
		t.Fatal("the turn's shell started no ping")
	}

	self, _ := os.FindProcess(os.Getpid())
	if n := endCursorTurnCommands(&exec.Cmd{Process: self}, since); n != 1 {
		t.Fatalf("ended %d command(s), want the turn's one", n)
	}
	exited := make(chan error, 1)
	go func() { exited <- turn.Wait() }()
	select {
	case <-exited:
	case <-time.After(10 * time.Second):
		t.Fatal("the turn's shell still runs")
	}
	for _, pid := range pings {
		if _, alive := windowsProcessStart(pid); alive {
			t.Fatalf("the turn's ping %d still runs", pid)
		}
	}
	if _, alive := windowsProcessStart(uint32(earlier.Process.Pid)); !alive {
		t.Fatal("the earlier turn's shell was ended too")
	}
	if n := endCursorTurnCommands(nil, since); n != 0 {
		t.Fatalf("no CLI ended %d command(s)", n)
	}
}
