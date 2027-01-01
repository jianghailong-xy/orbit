//go:build linux

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// What the resumable-sweep tests (worktree_gc_resumable_test.go) stand on here: Linux's /proc, faked or made
// unreadable through procDir, and sleep(1) as a process that stays put. The Windows twin is
// worktree_occupied_fixture_windows_test.go.

// suiteProcDir is the process table isolateProcessTable made.
var suiteProcDir string

// isolateProcessTable has the sweeps and the lock checks read, at dir, a process table of this process alone and of
// what showProcess adds, each entry the kernel's own. The machine's whole table is every open file of every process
// on it: half a minute a walk on a busy runner host (3.5 million files, 2026-12-29), where one sweep test walks it
// many times and the volume check's tests give it ten seconds.
func isolateProcessTable(dir string) {
	if err := os.Mkdir(dir, 0o755); err != nil {
		panic(err)
	}
	for _, name := range []string{"self", strconv.Itoa(os.Getpid())} {
		if err := os.Symlink(filepath.Join("/proc", name), filepath.Join(dir, name)); err != nil {
			panic(err)
		}
	}
	suiteProcDir, procDir = dir, dir
}

// showProcess puts a process a test started in the suite's process table until the test ends.
func showProcess(t *testing.T, pid int) {
	t.Helper()
	entry := filepath.Join(suiteProcDir, strconv.Itoa(pid))
	if err := os.Symlink(filepath.Join("/proc", strconv.Itoa(pid)), entry); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(entry) })
}

// standOnFakeProcessTable has the sweep read a process table with no processes, and these mount points.
func standOnFakeProcessTable(t *testing.T, mounts ...string) {
	t.Helper()
	fake := t.TempDir()
	if err := os.MkdirAll(filepath.Join(fake, "self"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/", filepath.Join(fake, "self", "cwd")); err != nil {
		t.Fatal(err)
	}
	var table strings.Builder
	table.WriteString("22 1 8:3 / / rw,relatime shared:1 - ext4 /dev/sda3 rw\n")
	for i, mount := range mounts {
		table.WriteString(strconv.Itoa(100+i) + " 22 8:3 /scratch " + strings.ReplaceAll(mount, " ", `\040`) + " rw,relatime shared:1 - ext4 /dev/sda3 rw\n")
	}
	if err := os.WriteFile(filepath.Join(fake, "self", "mountinfo"), []byte(table.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	previous := procDir
	procDir = fake
	t.Cleanup(func() { procDir = previous })
}

// standWithoutMountTable has the sweep read a process table with no processes and no mount table.
func standWithoutMountTable(t *testing.T) {
	t.Helper()
	standOnFakeProcessTable(t)
	if err := os.Remove(filepath.Join(procDir, "self", "mountinfo")); err != nil {
		t.Fatal(err)
	}
}

// blindToProcesses has the sweep stand on a machine that cannot say which processes are in a checkout, and
// answers what gives it its sight back.
func blindToProcesses(t *testing.T) func() {
	previous := procDir
	procDir = filepath.Join(t.TempDir(), "no-proc")
	t.Cleanup(func() { procDir = previous })
	return func() { procDir = previous }
}

// sleeper is a process that stays in dir for ten minutes unless the test ends it.
func sleeper(dir string) *exec.Cmd {
	cmd := exec.Command("sleep", "600")
	cmd.Dir = dir
	return cmd
}

// sleeperProgram is the executable sleeper runs, and the arguments that keep it there for ten minutes.
func sleeperProgram(t *testing.T) (string, []string) {
	t.Helper()
	sleep, err := exec.LookPath("sleep")
	if err != nil {
		t.Fatal(err)
	}
	return sleep, []string{"600"}
}

// linkDirectory makes link a symbolic link to the directory target.
func linkDirectory(t *testing.T, target, link string) {
	t.Helper()
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
}
