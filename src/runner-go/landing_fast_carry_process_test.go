//go:build landingfastcarrye2e

package main

import (
	"context"
	"io"
	"os"
	"sync"
	"testing"
	"time"
)

// TestLandingFastCarryRunnerProcess is the runner of the fast-carry end-to-end spec
// (src/apiserver/src/runner-api/landing-fast-carry-e2e.pg.spec.ts): this repository's own Transport and integration
// jobs against a live control plane and real git repositories. As runLoop does, it beats and runs every job a beat hands
// it on a goroutine of its own. It ends when its stdin closes.
//
// Built only with -tags landingfastcarrye2e, so `go test ./...` neither runs nor skips it.
func TestLandingFastCarryRunnerProcess(t *testing.T) {
	tr := NewTransport(os.Getenv("ORBIT_FAST_CARRY_E2E_URL"), os.Getenv("ORBIT_FAST_CARRY_E2E_TOKEN"))
	ctx, stop := context.WithCancel(context.Background())
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		stop()
	}()
	var jobs sync.WaitGroup
	defer jobs.Wait()
	var running sync.Map
	for ctx.Err() == nil {
		resp, err := tr.heartbeat(HeartbeatRequest{Status: "ONLINE", LeaseOwner: tr.leaseOwner})
		if err != nil {
			t.Fatal("heartbeat:", err)
		}
		for _, job := range resp.IntegrationJobs {
			if _, busy := running.LoadOrStore(job.JobID, true); busy {
				continue
			}
			jobs.Add(1)
			go func() {
				defer jobs.Done()
				defer running.Delete(job.JobID)
				runIntegrationJobAndReport(ctx, context.Background(), tr, job)
			}()
		}
		select {
		case <-ctx.Done():
		case <-time.After(250 * time.Millisecond):
		}
	}
}
