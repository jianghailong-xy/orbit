//go:build linux

package main

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// TestLandingStepMountSlowTree is the drill's fault of 2026-12-14 (candidate 54qGEUcgSjx1Wup235de44): a landing step
// served on a mount whose sandbox is slow to take the tree. The step's mount runs as a landing step's does
// (transportLandingStepSandbox.mount: the runner's mount client and file server), against the real sandbox-init daemon
// on a real /dev/fuse mount, through a relay that brings the daemon what the runner sends at a sandbox's slow pace
// (ORBIT_W3_LINKCUT_RATE_MBPS). The command reads the tree every second, as the drill's script did, and leaves one file
// for the drain to bring back. No stream of the mount may be taken as lost.
//
// ORBIT_SLOW_TREE_RUNS runs that many mount + command runs in a row on the same harness (default 1).
func TestLandingStepMountSlowTree(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("a real /dev/fuse mount needs root")
	}
	if _, err := os.Stat("/dev/fuse"); err != nil {
		t.Skip("/dev/fuse is not available:", err)
	}
	runs := 1
	if v := os.Getenv("ORBIT_SLOW_TREE_RUNS"); v != "" {
		runs, _ = strconv.Atoi(v)
	}
	daemonBin := buildW3DaemonBinary(t)
	h := startW3Harness(t, daemonBin, false)
	// 48,000 entries in 12,000 directories at 0.15 MB/s. A directory costs the runner's walk far more than a file, so
	// its 5 ms groups make TREE chunks of tens of KB, as the drill's did (84 messages, 92 KB on average), and the tree
	// takes the daemon about 20 s, as 7.7 MB at 0.33 MB/s did on the drill.
	h.rateMBps = "0.15"
	writeSlowTree(t, h.wt.Path, 12000, 3)
	sb := transportLandingStepSandbox{t: h.svc.t}
	for i := 1; i <= runs; i++ {
		start, before := time.Now(), h.reattaches.Load()
		out, code, drainErr := runSlowTreeStep(t, h, sb, i)
		lost := h.reattaches.Load() - before
		t.Logf("run %d/%d: %s, exit %d, %d reattaches, drain %v", i, runs, time.Since(start).Round(100*time.Millisecond), code, lost, drainErr)
		if code != 0 || drainErr != nil || lost != 0 {
			t.Fatalf("run %d: exit %d, drain %v, %d streams lost and reattached; the command said:\n%s", i, code, drainErr, lost, out)
		}
		want := fmt.Sprintf("run %d\n", i)
		if got, err := os.ReadFile(filepath.Join(h.wt.Path, "out", fmt.Sprintf("run-%d.txt", i))); err != nil || string(got) != want {
			t.Fatalf("run %d: the command's file on the runner = %q, %v", i, got, err)
		}
	}
}

// slowTreeReadLimit bounds one read of the mounted tree, which may wait for the tree to come in.
const slowTreeReadLimit = 90 * time.Second

// answerWithin runs f and gives up on it after d: a read stuck on the mount stays stuck until the mount goes.
func answerWithin(d time.Duration, f func() error) error {
	done := make(chan error, 1)
	go func() { done <- f() }()
	select {
	case err := <-done:
		return err
	case <-time.After(d):
		return fmt.Errorf("no answer within %s", d)
	}
}

// writeSlowTree makes dirs directories of files files each under root.
func writeSlowTree(t *testing.T, root string, dirs, files int) {
	t.Helper()
	for d := 0; d < dirs; d++ {
		dir := filepath.Join(root, fmt.Sprintf("pkg-%05d", d))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		for f := 0; f < files; f++ {
			if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("source-file-%05d.go", f)), []byte(fmt.Sprintf("%d/%d\n", d, f)), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// runSlowTreeStep mounts the worktree as a landing step does, runs the command, drains and unmounts. It answers what
// the command printed, its exit code, and the drain's error.
func runSlowTreeStep(t *testing.T, h *w3Harness, sb transportLandingStepSandbox, run int) (string, int, error) {
	t.Helper()
	h.setWorkload(func(root string) (string, int) {
		var log strings.Builder
		for i := 0; i < 6; i++ {
			if i > 0 {
				time.Sleep(time.Second)
			}
			var entries []os.DirEntry
			var got []byte
			err := answerWithin(slowTreeReadLimit, func() (err error) {
				if entries, err = os.ReadDir(root); err != nil {
					return fmt.Errorf("the tree: %w", err)
				}
				if got, err = os.ReadFile(filepath.Join(root, "pkg-00007", "source-file-00002.go")); err == nil && string(got) != "7/2\n" {
					err = fmt.Errorf("a file reads %q", got)
				}
				return err
			})
			if err != nil {
				fmt.Fprintf(&log, "tree lost after %d s: %v\n", i, err)
				return log.String(), 1
			}
			fmt.Fprintf(&log, "%d s: %d entries\n", i, len(entries))
		}
		if err := os.MkdirAll(filepath.Join(root, "out"), 0o755); err != nil {
			return log.String() + err.Error(), 1
		}
		if err := os.WriteFile(filepath.Join(root, "out", fmt.Sprintf("run-%d.txt", run)), []byte(fmt.Sprintf("run %d\n", run)), 0o644); err != nil {
			return log.String() + err.Error(), 1
		}
		return log.String(), 0
	})
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Minute)
	defer cancel()
	mounted, err := sb.mount(ctx, testSandbox, h.wt.Path)
	if err != nil {
		t.Fatalf("run %d: the mount: %v", run, err)
	}
	defer mounted.end()
	var out bytes.Buffer
	code, err := sb.run(ctx, testSandbox, []string{"slow-tree-workload"}, landingStepSandboxMountDir, &out, &out)
	if err != nil {
		t.Fatalf("run %d: the command: %v", run, err)
	}
	return out.String(), code, mounted.drain(ctx)
}
