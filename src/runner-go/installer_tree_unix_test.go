//go:build linux || darwin

package main

import (
	"bufio"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"testing"
)

// The long line is the root's own, so it is in the way wherever ps lists it.
func TestInstallerProcessTreeReadsPastAVeryLongCommandLine(t *testing.T) {
	// Several arguments, because Linux limits a single one to 128 KiB.
	arg := strings.Repeat("x", 30*1024)
	cmd := exec.Command("/bin/sh", "-c", "sleep 60 & echo $!; wait", "sh", arg, arg, arg)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	root, child := cmd.Process.Pid, 0
	t.Cleanup(func() {
		// Ending the child lets the shell reap it and exit; without a child pid, end the shell.
		if child > 0 {
			_ = syscall.Kill(child, syscall.SIGKILL)
		} else {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
	})
	line, err := bufio.NewReader(stdout).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	if child, err = strconv.Atoi(strings.TrimSpace(line)); err != nil {
		t.Fatal(err)
	}

	var pids []int
	for _, p := range installerProcessTree(root) {
		pids = append(pids, p.pid)
	}
	if len(pids) != 2 || pids[0] != root || pids[1] != child {
		t.Fatalf("want the shell %d and its child %d, got %v", root, child, pids)
	}
}
