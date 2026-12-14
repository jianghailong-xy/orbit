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
	"syscall"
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
	// 48,000 entries in 12,120 directories at 0.15 MB/s. A directory costs the runner's walk far more than a file, so
	// its 5 ms groups make TREE chunks of tens of KB, as the drill's did (84 messages, 92 KB on average), and the tree
	// takes the daemon about 20 s, as 7.7 MB at 0.33 MB/s did on the drill.
	h.rateMBps = "0.15"
	writeSlowTree(t, h.wt.Path)
	sb := transportLandingStepSandbox{t: h.svc.t}
	for i := 1; i <= runs; i++ {
		start, before := time.Now(), h.reattaches.Load()
		out, code, drainErr := runSlowTreeStep(t, h, sb, i, nil)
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

// writeSlowTree makes 120 directories of 100 directories of three files each under root: no listing is large, so
// no one TREE message is slow to cross.
func writeSlowTree(t *testing.T, root string) {
	t.Helper()
	for d := 0; d < 12000; d++ {
		dir := filepath.Join(root, fmt.Sprintf("pkg-%03d", d/100), fmt.Sprintf("mod-%02d", d%100))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		for f := 0; f < 3; f++ {
			if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("source-file-%d.go", f)), []byte(fmt.Sprintf("%d/%d\n", d, f)), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// runSlowTreeStep mounts the worktree as a landing step does, runs the command, drains and unmounts. It answers what
// the command printed, its exit code, and the drain's error. during, if any, runs beside it from the mount's start.
func runSlowTreeStep(t *testing.T, h *w3Harness, sb transportLandingStepSandbox, run int, during func()) (string, int, error) {
	t.Helper()
	if during != nil {
		go during()
	}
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
				if got, err = os.ReadFile(filepath.Join(root, "pkg-000", "mod-07", "source-file-2.go")); err == nil && string(got) != "7/2\n" {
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

// TestLandingStepMountSlowTreeReattach: the link is cut once while the slow tree crosses. The daemon asks the TREE
// again on the new stream, and the runner walks it again from the start. That walk must come in like the first, so
// the mount is back after one reattach and the step runs, where the drill's mount was dropped, reattached and
// dropped again, every TREE resent and every stream superseded, until it was lost.
func TestLandingStepMountSlowTreeReattach(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("a real /dev/fuse mount needs root")
	}
	if _, err := os.Stat("/dev/fuse"); err != nil {
		t.Skip("/dev/fuse is not available:", err)
	}
	daemonBin := buildW3DaemonBinary(t)
	h := startW3Harness(t, daemonBin, false)
	h.rateMBps = "0.15"
	writeSlowTree(t, h.wt.Path)
	sb := transportLandingStepSandbox{t: h.svc.t}
	start := time.Now()
	out, code, drainErr := runSlowTreeStep(t, h, sb, 1, func() {
		time.Sleep(8 * time.Second) // a third of the way through the tree
		h.cutFor(250 * time.Millisecond)
	})
	n := h.reattaches.Load()
	t.Logf("%s, exit %d, %d reattaches, drain %v", time.Since(start).Round(100*time.Millisecond), code, n, drainErr)
	if code != 0 || drainErr != nil || n != 1 {
		t.Fatalf("exit %d, drain %v, %d reattaches (want 1); the command said:\n%s", code, drainErr, n, out)
	}
}

// TestLandingStepMountStoppedDaemonIsLost: a daemon that stops (SIGSTOP) while the slow tree crosses says nothing
// more, and the runner still takes its stream as lost at its 10 s limit; once it runs again, the mount comes back.
func TestLandingStepMountStoppedDaemonIsLost(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("a real /dev/fuse mount needs root")
	}
	if _, err := os.Stat("/dev/fuse"); err != nil {
		t.Skip("/dev/fuse is not available:", err)
	}
	daemonBin := buildW3DaemonBinary(t)
	h := startW3Harness(t, daemonBin, false)
	h.rateMBps = "0.15"
	writeSlowTree(t, h.wt.Path)
	sb := transportLandingStepSandbox{t: h.svc.t}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Minute)
	defer cancel()
	type result struct {
		m   landingStepMount
		err error
	}
	done := make(chan result, 1)
	go func() {
		m, err := sb.mount(ctx, testSandbox, h.wt.Path)
		done <- result{m, err}
	}()
	time.Sleep(8 * time.Second) // the tree is on its way
	h.mu.Lock()
	daemon := h.daemon
	h.mu.Unlock()
	if daemon == nil {
		t.Fatal("no daemon was started")
	}
	if err := daemon.Process.Signal(syscall.SIGSTOP); err != nil {
		t.Fatal(err)
	}
	stopped := time.Now()
	resumed := false
	resume := func() {
		if !resumed {
			resumed = true
			_ = daemon.Process.Signal(syscall.SIGCONT)
		}
	}
	defer resume()
	for h.reattaches.Load() == 0 && time.Since(stopped) < 30*time.Second {
		time.Sleep(50 * time.Millisecond)
	}
	took := time.Since(stopped)
	if h.reattaches.Load() == 0 || took < 8*time.Second || took > 16*time.Second {
		t.Fatalf("the runner took the stopped daemon's stream as lost after %s (%d reattaches), want about 10 s", took, h.reattaches.Load())
	}
	t.Logf("the stopped daemon's stream was taken as lost after %s", took.Round(100*time.Millisecond))
	resume()
	r := <-done
	if r.err != nil {
		t.Fatalf("the mount did not come back once the daemon ran again: %v", r.err)
	}
	r.m.end()
}

// TestLandingStepMountLostSaysWhy: the daemon stops for good after the command wrote a file, as the drill's mount went
// once it could not reattach. The step's drain must say that the mount was lost and why, not only that a change did
// not reach the runner.
func TestLandingStepMountLostSaysWhy(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("a real /dev/fuse mount needs root")
	}
	if _, err := os.Stat("/dev/fuse"); err != nil {
		t.Skip("/dev/fuse is not available:", err)
	}
	limit := mountReattachLimit
	t.Cleanup(func() { mountReattachLimit = limit })
	mountReattachLimit = 3 * time.Second
	daemonBin := buildW3DaemonBinary(t)
	h := startW3Harness(t, daemonBin, false)
	if err := os.WriteFile(filepath.Join(h.wt.Path, "README"), []byte("tree\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	h.setWorkload(func(root string) (string, int) {
		if err := os.WriteFile(filepath.Join(root, "made-by-the-step.txt"), []byte("x\n"), 0o644); err != nil {
			return err.Error(), 1
		}
		h.mu.Lock()
		daemon := h.daemon
		h.mu.Unlock()
		_ = daemon.Process.Signal(syscall.SIGSTOP)
		t.Cleanup(func() { _ = daemon.Process.Signal(syscall.SIGCONT) })
		return "", 0
	})
	sb := transportLandingStepSandbox{t: h.svc.t}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	mounted, err := sb.mount(ctx, testSandbox, h.wt.Path)
	if err != nil {
		t.Fatal(err)
	}
	defer mounted.end()
	var out bytes.Buffer
	if code, err := sb.run(ctx, testSandbox, []string{"lost-mount-workload"}, landingStepSandboxMountDir, &out, &out); err != nil || code != 0 {
		t.Fatalf("the command: exit %d, %v: %s", code, err, out.String())
	}
	err = mounted.drain(ctx)
	t.Logf("the drain: %v", err)
	if err == nil {
		t.Fatal("the drain says every change arrived from a daemon that stopped")
	}
	for _, want := range []string{"the mount to the sandbox was lost", "could not reattach within", "nothing came from the sandbox for 10s"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("the drain's error %q does not say %q", err, want)
		}
	}
}
