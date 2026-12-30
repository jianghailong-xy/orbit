//go:build linux

package main

import (
	"os"
	"testing"
	"time"
)

// TestMeasureOccupiedCheckoutsOnWholeHostProcessTable logs how long occupiedCheckouts takes
// against the real host process table. Run only when ORBIT_MEASURE_OCCUPIED=1.
func TestMeasureOccupiedCheckoutsOnWholeHostProcessTable(t *testing.T) {
	if os.Getenv("ORBIT_MEASURE_OCCUPIED") == "" {
		t.Skip("ORBIT_MEASURE_OCCUPIED not set")
	}
	if procDir != "/proc" {
		t.Skip("whole-host measurement needs /proc")
	}
	root := t.TempDir()
	start := time.Now()
	_, err := occupiedCheckouts(root)
	elapsed := time.Since(start)
	t.Logf("occupiedCheckouts on %s: %v (err=%v)", procDir, elapsed, err)
}
