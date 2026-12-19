package main

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestPlanUsageProbeSkipsWhileSessionStartWaits(t *testing.T) {
	ioPressurePaths = []string{filepath.Join(t.TempDir(), "none")}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var locked atomic.Int64
	p := &planUsageProbe{name: "test plan-usage"}
	p.store(&PlanUsage{Provider: providerCodex, FetchedAt: "kept"})
	p.fetch = func(context.Context, *http.Client) (*PlanUsage, error) {
		if err := deferCodexProbe(); err != nil {
			return nil, err
		}
		locked.Add(1) // stands for taking the partition lock
		return &PlanUsage{Provider: providerCodex, FetchedAt: "fresh"}, nil
	}
	codexSessionStartsWaiting.Add(1)
	go p.runWithIntervals(ctx, func() int { return 0 }, func() bool { return true }, 5*time.Millisecond, time.Hour, 10*time.Millisecond)
	time.Sleep(80 * time.Millisecond)
	if n := locked.Load(); n != 0 {
		t.Fatalf("probe took the lock %d times while a session start waited", n)
	}
	if got := p.snapshot(); got == nil || got.FetchedAt != "kept" {
		t.Fatalf("last reading lost: %#v", got)
	}
	// The session start gets its lock: the next check refreshes, without waiting a full interval.
	codexSessionStartsWaiting.Add(-1)
	waitForPlanUsageCalls(t, &locked, 1)
}

func TestPlanUsageProbeRefreshesOnIdleMachine(t *testing.T) {
	ioPressurePaths = []string{filepath.Join(t.TempDir(), "none")}
	if err := deferCodexProbe(); err != nil {
		t.Fatalf("idle machine deferred: %v", err)
	}
}

func TestPlanUsageProbeSkipsUnderDiskPressure(t *testing.T) {
	path := filepath.Join(t.TempDir(), "io.pressure")
	ioPressurePaths = []string{path}
	write := func(full string) {
		body := "some avg10=1.00 avg60=70.00 avg300=1.00 total=1\nfull avg10=1.00 avg60=" + full + " avg300=1.00 total=1\n"
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("64.00")
	if deferCodexProbe() == nil {
		t.Fatal("probe ran at 64% full pressure")
	}
	write("39.00")
	if err := deferCodexProbe(); err != nil {
		t.Fatalf("probe deferred at 39%% full pressure: %v", err)
	}
}
