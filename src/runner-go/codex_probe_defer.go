package main

import (
	"errors"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
)

// The usage probe is optional work that takes the same partition handshake lock a session start
// does, for up to its whole 30 s budget on a slow disk. It stands aside instead: when a session
// start is waiting for that lock, or the disk is already under heavy pressure, the probe skips its
// turn and the last reading stays until the next one.

// errPlanUsageDeferred means a probe chose not to run. It is not a failure and is never logged.
var errPlanUsageDeferred = errors.New("plan usage read deferred")

// codexSessionStartsWaiting counts session starts between asking for the partition lock and
// getting it (or giving up). Probes and reset steps do not count.
var codexSessionStartsWaiting atomic.Int64

// Files that report I/O pressure, the container's own first. A var so a test can point elsewhere.
var ioPressurePaths = []string{"/sys/fs/cgroup/io.pressure", "/proc/pressure/io"}

// A 60 s average of time every task was stalled on I/O, in percent. The plan's hold threshold.
const planUsageDiskPressureFullPercent = 60.0

func deferCodexProbe() error {
	if codexSessionStartsWaiting.Load() > 0 || diskPressureHigh() {
		return errPlanUsageDeferred
	}
	return nil
}

func diskPressureHigh() bool {
	for _, path := range ioPressurePaths {
		b, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		if full, ok := parseIOPressureFullAvg60(string(b)); ok {
			return full >= planUsageDiskPressureFullPercent
		}
	}
	return false
}

// parseIOPressureFullAvg60 reads "full avg10=… avg60=… …" from a pressure file.
func parseIOPressureFullAvg60(text string) (float64, bool) {
	for _, line := range strings.Split(text, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 || fields[0] != "full" {
			continue
		}
		for _, f := range fields[1:] {
			if v, ok := strings.CutPrefix(f, "avg60="); ok {
				n, err := strconv.ParseFloat(v, 64)
				return n, err == nil
			}
		}
	}
	return 0, false
}
