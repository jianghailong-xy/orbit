//go:build linux

// Copied into a throwaway copy of src/runner-go by build-payload.sh, never into the repository's own: the microVM
// spike's 32-checkout measurement (docs/cloud-runner-microvm-spike.md).

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// TestSpikeThirtyTwoCheckouts makes 32 session checkouts of one workspace with the runner's own creation path,
// setupWorktree, as the reflink baseline in docs/managed-runner-k3s-xfs-deployment.md did (32 checkouts, 3m44s):
//
//	ORBIT_SPIKE_REPO=<repository> ORBIT_SPIKE_DIR=<directory on the volume> \
//	  ./checkouts.test -test.count=1 -test.v -test.run '^TestSpikeThirtyTwoCheckouts$'
//
// Under ORBIT_SPIKE_DIR it checks the repository's HEAD out as the workspace (git clone --shared, timed apart), then
// times each of the 32 checkouts and their total, and prints the bytes the filesystem lost (statfs, synced). Every
// checkout must come out cloned and clean. Everything it made is removed afterwards.
//
// ORBIT_SPIKE_WORKSPACE names a workspace made beforehand, which is used instead of a new one. The checkouts are then
// left where they are. That lets two runners start the timed part at the same moment (bench.sh checkoutsws).
func TestSpikeThirtyTwoCheckouts(t *testing.T) {
	repo, dir := os.Getenv("ORBIT_SPIKE_REPO"), os.Getenv("ORBIT_SPIKE_DIR")
	if repo == "" || dir == "" {
		t.Skip("ORBIT_SPIKE_REPO and ORBIT_SPIKE_DIR are not both set")
	}
	scratch, err := os.MkdirTemp(dir, "orbit-spike-checkouts-")
	if err != nil {
		t.Fatal(err)
	}
	workspace := os.Getenv("ORBIT_SPIKE_WORKSPACE")
	if workspace == "" {
		t.Cleanup(func() { _ = os.RemoveAll(scratch) })
		workspace = filepath.Join(scratch, "workspace")
		start := time.Now()
		if out, err := exec.Command("git", "clone", "-q", "--shared", repo, workspace).CombinedOutput(); err != nil {
			t.Fatalf("git clone --shared %s: %v\n%s", repo, err, out)
		}
		t.Logf("workspace checkout (git clone --shared): %.1f s", time.Since(start).Seconds())
	}
	mustGit(t, workspace, "config", "user.email", "measure@orbit")
	mustGit(t, workspace, "config", "user.name", "Orbit measurement")
	t.Setenv("ORBIT_HOME", filepath.Join(scratch, "home"))
	forgetCloneProbes()
	t.Cleanup(forgetCloneProbes)

	syscall.Sync()
	before, _, ok := diskUsage(scratch)
	if !ok {
		t.Fatalf("no free space reported for %s", scratch)
	}
	var total time.Duration
	var first, last *ClaimedSession
	for i := 1; i <= 32; i++ {
		job := &ClaimedSession{SessionID: fmt.Sprintf("spike-%02d", i), Branch: fmt.Sprintf("orbit/spike-%02d", i)}
		start := time.Now()
		logs := captureLogs(t, func() { setupWorktree(job, workspace) })
		took := time.Since(start)
		if job.WT == nil {
			t.Fatalf("checkout %d was not made:\n%s", i, logs)
		}
		if job.CheckoutCreation != checkoutCloned {
			t.Fatalf("checkout %d was made %q, not cloned:\n%s", i, job.CheckoutCreation, logs)
		}
		total += took
		t.Logf("checkout %02d: %.2f s", i, took.Seconds())
		if first == nil {
			first = job
		}
		last = job
	}
	syscall.Sync()
	after, _, _ := diskUsage(scratch)
	for _, job := range []*ClaimedSession{first, last} {
		if status := mustGit(t, job.WT.Path, "status", "--porcelain"); status != "" {
			t.Fatalf("checkout %s should read as clean, got %q", job.SessionID, status)
		}
	}
	t.Logf("32 checkouts: %.1f s total, %.1f MiB of the filesystem", total.Seconds(), float64(int64(before)-int64(after))/(1<<20))
}
