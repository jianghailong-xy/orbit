//go:build windows

package main

import (
	"os"
	"os/exec"
	"testing"
	"time"
)

// A stopped Claude Code turn's commands end with it on Windows, where the CLI cannot end them itself: it ends
// the cmd.exe it started and leaves the shell and the command under it. The runner lists the tree before the
// stop and ends what is left of it after. A shell an earlier call left, and a child that is not a command
// shell (as `orbit mcp` is), are kept. This test process stands in for the CLI.
func TestClaudeStoppedTurnEndsItsCommandsOnWindows(t *testing.T) {
	start := func(name string, args ...string) *exec.Cmd {
		cmd := exec.Command(name, args...)
		if err := cmd.Start(); err != nil {
			t.Skipf("%s cannot start here: %v", name, err)
		}
		t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
		return cmd
	}
	// The command as Claude Code starts it: cmd.exe, the shell under it, the command under that.
	command := func() *exec.Cmd {
		return start("cmd.exe", "/d", "/c", "powershell.exe -NoProfile -NonInteractive -Command ping -n 120 127.0.0.1")
	}
	running := func(pid uint32) bool { return !windowsProcessExited(pid) }
	tree := func(cmd *exec.Cmd) []uint32 {
		var below []uint32
		for deadline := time.Now().Add(20 * time.Second); len(below) < 2 && time.Now().Before(deadline); time.Sleep(100 * time.Millisecond) {
			below = windowsDescendants(uint32(cmd.Process.Pid), nil)
		}
		if len(below) < 2 {
			t.Fatalf("the command started %d process(es) under its cmd.exe, want its shell and its ping", len(below))
		}
		return below
	}
	earlier := command()
	earlierTree := tree(earlier)
	time.Sleep(50 * time.Millisecond)
	since := time.Now()
	turn := command()
	turnTree := tree(turn)
	// Not a command shell: what the CLI keeps beside its commands.
	kept := start("ping.exe", "-n", "120", "127.0.0.1")

	self, _ := os.FindProcess(os.Getpid())
	cli := &exec.Cmd{Process: self}
	// No shell call open when the stop comes, or no CLI: nothing is the stop's to end.
	if cut := listTurnCommands(cli, time.Time{}); len(cut) != 0 || cut.end() != 0 {
		t.Fatalf("a stop that cut no shell call listed %d process(es)", len(cut))
	}
	if cut := listTurnCommands(nil, since); len(cut) != 0 {
		t.Fatalf("no CLI listed %d process(es)", len(cut))
	}

	cut := listTurnCommands(cli, since)
	listed := map[uint32]bool{}
	for _, ref := range cut {
		listed[ref.pid] = true
	}
	for _, pid := range append([]uint32{uint32(turn.Process.Pid)}, turnTree...) {
		if !listed[pid] {
			t.Fatalf("the turn's process %d is not listed: %v", pid, cut)
		}
	}
	for _, pid := range append([]uint32{uint32(earlier.Process.Pid), uint32(kept.Process.Pid)}, earlierTree...) {
		if listed[pid] {
			t.Fatalf("process %d is not the turn's command and is listed: %v", pid, cut)
		}
	}
	// What the CLI does where taskkill is refused: it ends its own child, and the rest runs on.
	_ = turn.Process.Kill()
	_ = turn.Wait()
	for _, pid := range turnTree {
		if !running(pid) {
			t.Fatalf("the turn's process %d ended with its cmd.exe; this test needs it to run on", pid)
		}
	}

	if n := cut.end(); n == 0 {
		t.Fatal("nothing was ended")
	}
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		left := 0
		for _, pid := range turnTree {
			if running(pid) {
				left++
			}
		}
		if left == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d of the turn's processes still run", left)
		}
	}
	for _, pid := range append([]uint32{uint32(earlier.Process.Pid), uint32(kept.Process.Pid)}, earlierTree...) {
		if !running(pid) {
			t.Fatalf("process %d, not the turn's command, was ended too", pid)
		}
	}
	// Ended once: a second pass, or one after the CLI ended them itself, finds nothing.
	if n := cut.end(); n != 0 {
		t.Fatalf("a second pass ended %d more", n)
	}
}

// A stopped Kimi Code turn's commands end with it on Windows too, where the CLI ends none of them: it
// answers the stop with the command's shell, and everything under it, still running. The runner ends the
// whole tree it listed before the stop. This test process stands in for the CLI.
func TestKimiStoppedTurnEndsItsCommandsOnWindows(t *testing.T) {
	since := time.Now()
	turn := exec.Command("cmd.exe", "/d", "/c", "powershell.exe -NoProfile -NonInteractive -Command ping -n 120 127.0.0.1")
	if err := turn.Start(); err != nil {
		t.Skipf("cmd.exe cannot start here: %v", err)
	}
	t.Cleanup(func() { _ = turn.Process.Kill(); _ = turn.Wait() })
	var below []uint32
	for deadline := time.Now().Add(20 * time.Second); len(below) < 2 && time.Now().Before(deadline); time.Sleep(100 * time.Millisecond) {
		below = windowsDescendants(uint32(turn.Process.Pid), nil)
	}
	if len(below) < 2 {
		t.Fatalf("the command started %d process(es) under its shell, want two", len(below))
	}
	self, _ := os.FindProcess(os.Getpid())
	cut := listTurnCommands(&exec.Cmd{Process: self}, since)
	// The stop is answered and nothing was ended: the whole tree is the runner's to end.
	if n := cut.end(); n == 0 {
		t.Fatal("nothing was ended")
	}
	tree := append([]uint32{uint32(turn.Process.Pid)}, below...)
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		left := 0
		for _, pid := range tree {
			if !windowsProcessExited(pid) {
				left++
			}
		}
		if left == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d of the turn's processes still run", left)
		}
	}
}
