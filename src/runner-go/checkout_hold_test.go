//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// stickGitStatus makes `git status` hang in this checkout alone, as it does on a disk that has stopped answering, until
// release. entered reports that one has begun.
func stickGitStatus(t *testing.T, repo, checkout string) (entered func() bool, release func()) {
	t.Helper()
	dir := t.TempDir()
	began, held := filepath.Join(dir, "began"), filepath.Join(dir, "held")
	writeFile(t, held, "")
	hook := filepath.Join(dir, "fsmonitor")
	must(t, os.WriteFile(hook, []byte("#!/bin/sh\n: > '"+began+"'\nwhile [ -e '"+held+"' ]; do sleep 0.02; done\nexit 1\n"), 0o755))
	mustGit(t, repo, "config", "extensions.worktreeConfig", "true")
	mustGit(t, checkout, "config", "--worktree", "core.fsmonitor", hook)
	release = func() { _ = os.Remove(held) }
	t.Cleanup(release)
	return func() bool { return onDisk(began) }, release
}

func ended(done <-chan struct{}) func() bool {
	return func() bool {
		select {
		case <-done:
			return true
		default:
			return false
		}
	}
}

// What queued three sessions on an idle runner on 2026-12-15: the sweep stuck on one old checkout. The claim loop goes
// on, a session of another checkout starts at once, and the session of that very checkout waits for it and then gets a
// whole one back from its branch.
func TestASweepStuckOnOneCheckoutHoldsUpOnlyThatSession(t *testing.T) {
	f := newGCFixture(t)
	stuck := f.checkout(t, "sess-stuck")
	entered, release := stickGitStatus(t, f.repo, stuck)
	pool := newSessionPool(4)
	sweeper := worktreeSweeper{interval: worktreeGCInterval, armed: true}
	now := time.Now()
	if !sweeper.due(now) {
		t.Fatal("the first sweep is due at once")
	}
	sweeper.start(func() { gcWorktrees(f.transport, pool, diskUnderTheFloor()) })
	waitFor(t, "the sweep to reach its first checkout", entered)
	if sweeper.due(now.Add(2 * worktreeGCInterval)) {
		t.Error("a second sweep started beside one still going")
	}
	if sweeper.waitUntil(time.Now().Add(10 * time.Millisecond)) {
		t.Error("a sweep still removing a checkout reads as ended")
	}

	start := func(id string) (string, <-chan struct{}) {
		done := make(chan struct{})
		go func() {
			defer close(done)
			defer pool.holdCheckout(id)()
			job := &ClaimedSession{SessionID: id, Branch: "orbit/" + id}
			setupWorktree(job, f.repo)
			pool.register(job, func() {}, true)
		}()
		return filepath.Join(worktreesDir(), id), done
	}
	other, otherDone := start("sess-other")
	waitFor(t, "a session whose checkout the sweep is not on", ended(otherDone))
	requireCheckoutOnDisk(t, other, "it started while the sweep was stuck")

	_, stuckDone := start("sess-stuck")
	select {
	case <-stuckDone:
		t.Fatal("a session started in the checkout the sweep was removing")
	case <-time.After(200 * time.Millisecond):
	}
	release()
	waitFor(t, "the session whose checkout was being removed", ended(stuckDone))
	if !sweeper.waitUntil(time.Now().Add(20 * time.Second)) {
		t.Fatal("the sweep did not end")
	}
	if got := readFile(t, filepath.Join(stuck, "sess-stuck.txt")); got != "work by sess-stuck\n" {
		t.Errorf("the session's checkout came back with %q", got)
	}
	if status := mustGit(t, stuck, "status", "--porcelain"); status != "" {
		t.Errorf("the session's checkout came back dirty: %q", status)
	}
	if !sweeper.due(now.Add(2 * worktreeGCInterval)) {
		t.Error("the schedule did not go on once the sweep had ended")
	}
}

// A session that starts after the sweep listed its candidates is no candidate any more, in either half, and neither is
// one whose start has the checkout now. A stopping run loop hands the sweep nothing further.
func TestTheSweepPassesOverACheckoutASessionHasTaken(t *testing.T) {
	f := newGCFixture(t)
	first := f.checkout(t, "sess-a")
	late := f.checkout(t, "sess-b")
	held := f.checkout(t, "sess-c")
	old := time.Now().Add(-time.Hour)
	must(t, os.Chtimes(first, old, old))
	entered, release := stickGitStatus(t, f.repo, first)
	pool := newSessionPool(4)
	endStart := pool.holdCheckout("sess-c")
	done := make(chan struct{})
	go func() {
		defer close(done)
		gcWorktrees(f.transport, pool, diskUnderTheFloor())
	}()
	waitFor(t, "the sweep to reach its first checkout", entered)
	pool.register(&ClaimedSession{SessionID: "sess-b"}, func() {}, true)
	release()
	waitFor(t, "the sweep", ended(done))
	requireCheckoutReclaimed(t, first, "nobody wanted it")
	requireCheckoutOnDisk(t, late, "its session started after the candidates were listed")
	requireCheckoutOnDisk(t, held, "its session was starting")

	endStart()
	pool.stopSweeping()
	gcWorktrees(f.transport, pool, diskUnderTheFloor())
	requireCheckoutOnDisk(t, held, "the run loop is stopping")
}

func TestTheResumableSweepPassesOverACheckoutASessionIsStartingIn(t *testing.T) {
	f := newResumableFixture(t)
	path := f.checkout(t, "sess-resting")
	end := f.pool.holdCheckout("sess-resting")
	gcResumableCheckouts(f.transport, f.pool, diskUnderTheFloor())
	requireCheckoutOnDisk(t, path, "its session is starting")
	end()
	gcResumableCheckouts(f.transport, f.pool, diskUnderTheFloor())
	requireCheckoutReclaimed(t, path, "nothing has it any more")
}

// Asked of the source, as the run loop cannot be run here: a start takes the hold before it looks at the checkout, and
// the stop tells the sweep and waits for it.
func TestTheRunLoopHoldsACheckoutForItsStartAndWaitsForTheSweepAtItsEnd(t *testing.T) {
	source, err := os.ReadFile("runloop.go")
	must(t, err)
	body := string(source)
	body = body[strings.Index(body, "func runLoop("):]
	last := -1
	for _, want := range []string{
		"startSession := func(job *ClaimedSession, initiallyActive bool) {",
		"defer pool.holdCheckout(job.SessionID)()",
		"restoreAbsentCheckout(pool, job)",
		"pool.setupSupervisorCheckout(job,",
		"pool.register(job, cancel, initiallyActive)",
		"for loopCtx.Err() == nil {",
		"pool.stopSweeping()",
		"worktreeGC.waitUntil(drainDeadline)",
		"restartForUpdate(",
	} {
		at := strings.Index(body, want)
		if at <= last {
			t.Fatalf("the run loop has %q at %d, want it after %d", want, at, last)
		}
		last = at
	}
}
