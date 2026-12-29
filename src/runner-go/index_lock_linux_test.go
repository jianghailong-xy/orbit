//go:build linux

package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestIndexLockHolderFindsAProcessOnTheWholeHostProcessTable is the index-lock path's one case
// against the real host process table. Other tests may narrow procDir with standOnFocusedProcessTable.
func TestIndexLockHolderFindsAProcessOnTheWholeHostProcessTable(t *testing.T) {
	if procDir != "/proc" {
		t.Skip("whole-host index.lock lookup needs /proc")
	}
	dir := t.TempDir()
	lock := filepath.Join(dir, "index.lock")
	held, err := os.Create(lock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = held.Close()
	})
	holder, err := indexLockHolder(lock)
	if err != nil {
		t.Fatalf("indexLockHolder: %v", err)
	}
	if holder == nil {
		t.Fatal("expected a lock holder on the whole host process table")
	}
}

// TestMeasureProcHolderScanOnWholeHostProcessTable logs a procHolder scan with no matching fd.
// Run only when ORBIT_MEASURE_PROC_HOLDER=1.
func TestMeasureProcHolderScanOnWholeHostProcessTable(t *testing.T) {
	if os.Getenv("ORBIT_MEASURE_PROC_HOLDER") == "" {
		t.Skip("ORBIT_MEASURE_PROC_HOLDER not set")
	}
	if procDir != "/proc" {
		t.Skip("whole-host measurement needs /proc")
	}
	lock := filepath.Join(t.TempDir(), "index.lock")
	if err := os.WriteFile(lock, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	_, err := indexLockHolder(lock)
	elapsed := time.Since(start)
	t.Logf("indexLockHolder(procHolder) on %s: %v (err=%v)", procDir, elapsed, err)
}
