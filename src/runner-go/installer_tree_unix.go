//go:build linux || darwin

package main

import (
	"os/exec"
	"strconv"
	"strings"
	"syscall"
)

// installerProcessTree lists rootPID and its descendants, each as "pid command", taken just before a
// timed-out installer is torn down: what the installer's shell was still waiting for is the one
// fact a timeout leaves no other trace of. Nil when ps cannot answer.
func installerProcessTree(rootPID int) []installerProcess {
	out, err := exec.Command("ps", "-A", "-o", "pid=,ppid=,command=").Output()
	if err != nil {
		return nil
	}
	children := map[int][]int{}
	command := map[int]string{}
	// Not a bufio.Scanner: it stops at a line over 64 KiB, and a command line can be longer.
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 3 {
			continue
		}
		pid, pidErr := strconv.Atoi(fields[0])
		ppid, ppidErr := strconv.Atoi(fields[1])
		if pidErr != nil || ppidErr != nil || pid <= 0 {
			continue
		}
		children[ppid] = append(children[ppid], pid)
		command[pid] = strings.Join(fields[2:], " ")
	}
	if _, ok := command[rootPID]; !ok {
		return nil
	}
	var tree []installerProcess
	queue, seen := []int{rootPID}, map[int]bool{}
	for len(queue) > 0 {
		pid := queue[0]
		queue = queue[1:]
		if seen[pid] {
			continue
		}
		seen[pid] = true
		tree = append(tree, installerProcess{pid: pid, command: command[pid]})
		queue = append(queue, children[pid]...)
	}
	return tree
}

// installerProcessAlive reports whether pid still exists after the teardown that should have ended
// it. A zombie does not count: it was killed and is only waiting for whoever adopted it to reap it.
func installerProcessAlive(pid int) bool {
	if syscall.Kill(pid, 0) != nil {
		return false
	}
	out, err := exec.Command("ps", "-o", "stat=", "-p", strconv.Itoa(pid)).Output()
	if err != nil {
		return false
	}
	stat := strings.TrimSpace(string(out))
	return stat != "" && !strings.HasPrefix(stat, "Z")
}
