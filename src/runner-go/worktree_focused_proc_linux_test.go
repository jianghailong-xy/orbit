//go:build linux

package main

import (
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"testing"
)

// focusedProcessTable limits procDir to /proc/self and processes the test links in.
type focusedProcessTable struct {
	dir     string
	restore string
	mu      sync.Mutex
}

// standOnWholeHostProcessTable has the test read the machine's own process table, not the suite's (isolateProcessTable).
func standOnWholeHostProcessTable(t *testing.T) {
	t.Helper()
	previous := procDir
	procDir = "/proc"
	t.Cleanup(func() { procDir = previous })
}

// standOnFocusedProcessTable installs a focused process table for the rest of the test.
func standOnFocusedProcessTable(t *testing.T) *focusedProcessTable {
	t.Helper()
	if procDir != "/proc" {
		return nil
	}
	f := &focusedProcessTable{dir: t.TempDir()}
	if err := os.Symlink(filepath.Join("/proc", "self"), filepath.Join(f.dir, "self")); err != nil {
		t.Fatal(err)
	}
	f.restore = procDir
	procDir = f.dir
	t.Cleanup(func() {
		procDir = f.restore
	})
	return f
}

func (f *focusedProcessTable) trackPID(t *testing.T, pid int) {
	t.Helper()
	if f == nil || f.dir == "" || pid <= 0 {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	name := strconv.Itoa(pid)
	if _, err := os.Lstat(filepath.Join(f.dir, name)); err == nil {
		return
	}
	if err := os.Symlink(filepath.Join("/proc", name), filepath.Join(f.dir, name)); err != nil {
		t.Fatal(err)
	}
}

func (f *focusedProcessTable) useWholeHost(t *testing.T) {
	t.Helper()
	if f == nil || f.restore == "" {
		return
	}
	procDir = "/proc"
	focused := f.dir
	f.dir = ""
	t.Cleanup(func() {
		f.dir = focused
		if f.dir != "" {
			procDir = f.dir
		}
	})
}
