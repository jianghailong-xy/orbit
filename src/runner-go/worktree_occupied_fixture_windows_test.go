//go:build windows

package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// What the resumable-sweep tests (worktree_gc_resumable_test.go) stand on here: the system's handle table and its
// list of mounted volumes, made unreadable or faked through systemHandles and volumeMountPoints, and a copy of ping
// as a process that stays put. The Linux twin is worktree_occupied_fixture_linux_test.go.

// standOnFakeProcessTable has the sweep read these as the folders volumes are mounted at, and nothing else: mounting
// a real volume in a folder takes an administrator. The processes stay the machine's own, which a test puts nothing
// in a checkout of.
func standOnFakeProcessTable(t *testing.T, mounts ...string) {
	t.Helper()
	previous := volumeMountPoints
	volumeMountPoints = func() ([]string, error) { return mounts, nil }
	t.Cleanup(func() { volumeMountPoints = previous })
}

// standWithoutMountTable has the sweep stand on a machine that cannot list its mounted volumes.
func standWithoutMountTable(t *testing.T) {
	t.Helper()
	previous := volumeMountPoints
	volumeMountPoints = func() ([]string, error) { return nil, errors.New("FindFirstVolume: Access is denied.") }
	t.Cleanup(func() { volumeMountPoints = previous })
}

// blindToProcesses has the sweep stand on a machine that cannot read its handle table, and answers what gives it its
// sight back.
func blindToProcesses(t *testing.T) func() {
	previous := systemHandles
	systemHandles = func() ([]systemHandle, error) {
		return nil, errors.New("NtQuerySystemInformation: Access is denied.")
	}
	t.Cleanup(func() { systemHandles = previous })
	return func() { systemHandles = previous }
}

// sleeper is a process that stays in dir for ten minutes unless the test ends it.
func sleeper(dir string) *exec.Cmd {
	cmd := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "PING.EXE"), "-n", "600", "127.0.0.1")
	cmd.Dir = dir
	return cmd
}

// sleeperProgram is the executable sleeper runs, and the arguments that keep it there for ten minutes. Windows has no
// sleep that runs without a console; ping, one echo a second, is the usual stand-in, and runs from a copy.
func sleeperProgram(t *testing.T) (string, []string) {
	t.Helper()
	return filepath.Join(os.Getenv("SystemRoot"), "System32", "PING.EXE"), []string{"-n", "600", "127.0.0.1"}
}

// linkDirectory makes link a junction to the directory target: a symbolic link takes a privilege a standard account
// does not have, and a junction is what such an account makes instead.
func linkDirectory(t *testing.T, target, link string) {
	t.Helper()
	if out, err := exec.Command("cmd", "/c", "mklink", "/J", link, target).CombinedOutput(); err != nil {
		t.Fatalf("mklink /J %s %s: %v\n%s", link, target, err, out)
	}
}
