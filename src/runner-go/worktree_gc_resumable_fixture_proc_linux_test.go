//go:build linux

package main

import (
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// installFocusedProcessTable has sweeps in this fixture read only /proc/self and processes the
// fixture starts, not every process on a busy host.
func (f *resumableFixture) installFocusedProcessTable(t *testing.T) {
	t.Helper()
	if procDir != "/proc" {
		return
	}
	f.procTableDir = t.TempDir()
	if err := os.Symlink(filepath.Join("/proc", "self"), filepath.Join(f.procTableDir, "self")); err != nil {
		t.Fatal(err)
	}
	f.procTableRestore = procDir
	procDir = f.procTableDir
	t.Cleanup(func() {
		procDir = f.procTableRestore
		f.procTableDir = ""
		f.procTableRestore = ""
	})
}

func (f *resumableFixture) trackProcTablePID(t *testing.T, pid int) {
	t.Helper()
	if f.procTableDir == "" || pid <= 0 {
		return
	}
	f.procTableMu.Lock()
	defer f.procTableMu.Unlock()
	name := strconv.Itoa(pid)
	if _, err := os.Lstat(filepath.Join(f.procTableDir, name)); err == nil {
		return
	}
	if err := os.Symlink(filepath.Join("/proc", name), filepath.Join(f.procTableDir, name)); err != nil {
		t.Fatal(err)
	}
}

// useWholeHostProcessTable restores the real process table for this test only.
func (f *resumableFixture) useWholeHostProcessTable(t *testing.T) {
	t.Helper()
	if f.procTableRestore == "" {
		return
	}
	procDir = "/proc"
	focused := f.procTableDir
	f.procTableDir = ""
	t.Cleanup(func() {
		f.procTableDir = focused
		if f.procTableDir != "" {
			procDir = f.procTableDir
		}
	})
}
