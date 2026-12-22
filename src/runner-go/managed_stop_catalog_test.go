//go:build linux

package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// A runner stopped while it reads Grok's model catalog, from a Grok that never answers and has a child of its own, ends
// both before it exits. Killing the probe's process tree freezes it, lists the machine's processes and then kills it: the
// listing is held here, as a loaded machine holds it, and the rest of an idle runner's stop takes milliseconds. A runner
// that did not wait for the kill exited and left the tree behind.
//
// Neither process holds the file this test was started with either, as flock(1) hands on its lock.
func TestManagedRunnerStopEndsTheCatalogProbeItInterrupts(t *testing.T) {
	if testing.Short() {
		t.Skip("starts a runner process")
	}
	v := newWakeVolume(t, t.TempDir())
	bin := t.TempDir()
	pidFile, fdFile := filepath.Join(bin, "pids"), filepath.Join(bin, "fds")
	grok := filepath.Join(bin, "fake-grok")
	must(t, os.WriteFile(grok, []byte("#!/bin/sh\ntrap '' HUP\nls -l /proc/$$/fd >'"+fdFile+"'\nsleep 300 &\necho $$ $! >'"+pidFile+".new'\n"+
		"mv '"+pidFile+".new' '"+pidFile+"'\nwait\n"), 0o755))
	release := filepath.Join(bin, "release")
	must(t, os.WriteFile(filepath.Join(bin, "ps"), []byte("#!/bin/sh\nuntil [ -e '"+release+"' ]; do sleep 0.1; done\nPATH=/usr/bin:/bin exec ps \"$@\"\n"), 0o755))
	lock := filepath.Join(bin, "heavy-job.lock")
	fd, err := syscall.Open(lock, syscall.O_CREAT|syscall.O_RDWR, 0o600) // without O_CLOEXEC, as a file inherited is
	must(t, err)
	defer syscall.Close(fd)

	p := startManagedRunner(t, v, "", "ORBIT_TEST_CATALOG_GROK="+grok, "PATH="+bin+":/usr/bin:/bin")
	p.waitFor(t, 60*time.Second, "the catalog read to start Grok", func() bool { return onDisk(pidFile) })
	recorded, err := os.ReadFile(pidFile)
	must(t, err)
	var pids []int
	for _, field := range strings.Fields(string(recorded)) {
		pid, err := strconv.Atoi(field)
		must(t, err)
		pids = append(pids, pid)
	}
	if len(pids) != 2 {
		t.Fatalf("the fake Grok recorded %q, want its pid and its child's", recorded)
	}
	t.Cleanup(func() { _ = syscall.Kill(-pids[0], syscall.SIGKILL) })

	must(t, syscall.Kill(p.cmd.Process.Pid, syscall.SIGTERM))
	select {
	case <-p.exited:
		t.Errorf("the runner exited before the catalog probe it interrupts was killed:\n%s", p.logText())
	case <-time.After(3 * time.Second):
	}
	must(t, os.WriteFile(release, nil, 0o600))
	select {
	case <-p.exited:
	case <-time.After(30 * time.Second):
		t.Fatalf("the runner was still there 30s after the catalog probe could be killed:\n%s", p.logText())
	}
	for _, pid := range pids {
		state := processState(pid)
		// A process killed is still there until it has exited; one left stopped stays.
		for deadline := time.Now().Add(10 * time.Second); state != "" && state != "Z" && time.Now().Before(deadline); state = processState(pid) {
			time.Sleep(20 * time.Millisecond)
		}
		if state != "" && state != "Z" {
			t.Errorf("process %d of the catalog probe outlived the runner, in state %s:\n%s", pid, state, p.logText())
		}
	}
	if fds, err := os.ReadFile(fdFile); err != nil || strings.Contains(string(fds), lock) {
		t.Errorf("the engine was handed a file its test was started with (%v):\n%s", err, fds)
	}
}
