//go:build linux

package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// holdStartupVolumeWork holds every piece of startup volume work started from now on until the returned release is
// called, and leaves the gate open again at the end of the test.
func holdStartupVolumeWork(t *testing.T) (release func()) {
	t.Helper()
	held := make(chan struct{})
	previous := startupVolumeWorkHook
	startupVolumeWorkHook = func() { <-held }
	released := false
	release = func() {
		if !released {
			released = true
			close(held)
		}
	}
	t.Cleanup(func() {
		release()
		startupVolume.wait(nil)
		startupVolumeWorkHook = previous
	})
	return release
}

// managedTmpIn makes home/.orbit-tmp the managed runner's /tmp for the test, filled as a session leaves it.
func managedTmpIn(t *testing.T, home string) string {
	t.Helper()
	tmp := filepath.Join(home, managedTmpSubdir)
	must(t, os.MkdirAll(filepath.Join(tmp, "go-build1", "b001"), 0o700))
	must(t, os.WriteFile(filepath.Join(tmp, "go-build1", "b001", "a.out"), []byte("binary"), 0o700))
	must(t, os.WriteFile(filepath.Join(tmp, "scratch.txt"), []byte("left"), 0o600))
	must(t, os.MkdirAll(filepath.Join(tmp, ".X11-unix"), 0o700))
	noChildProcesses(t)
	previous := managedTmpDir
	managedTmpDir = tmp
	t.Cleanup(func() { managedTmpDir = previous })
	return tmp
}

// The gate is open until work starts, shut until every piece started beside it has ended, and a wait given up on
// says so.
func TestStartupVolumeGateHoldsUntilEveryPieceEnds(t *testing.T) {
	g := newStartupVolumeGate()
	if !g.ready() || !g.wait(context.Background()) {
		t.Fatal("a gate with no work is not open")
	}
	first, second := make(chan struct{}), make(chan struct{})
	g.start(func() { <-first })
	g.start(func() { <-second })
	if g.ready() {
		t.Fatal("the gate is open while its work runs")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if g.wait(ctx) {
		t.Fatal("a wait whose context ended says the work is done")
	}
	close(first)
	time.Sleep(50 * time.Millisecond)
	if g.ready() {
		t.Fatal("the gate opened with one piece of its work still running")
	}
	close(second)
	if !g.wait(nil) || !g.ready() {
		t.Fatal("the gate did not open once all of its work had ended")
	}
}

// A managed runner's start does not wait for its volume check or the emptying of its /tmp: both are started and the
// start goes on at once, with /tmp already empty of what the container before left (moved aside, its removal still
// running). Held back, neither has ended, and what makes a session's checkout waits for the check of its own
// repository: it is neither made beside that check nor refused for a branch the check is about to restore. Released,
// both run to the end, repair and remove what they always did, and say so.
func TestManagedStartGoesOnWhileTheVolumeWorkRunsAndCheckoutsWaitForIt(t *testing.T) {
	withManagedInstance(t, "4", testManagedPodUID)
	v := newManagedVolume(t)
	recordVolumeSyncs(t)
	mainTip := mustGit(t, v.repo, "rev-parse", "main")
	staleLock := filepath.Join(v.gitDir, "refs", "heads", "orbit", "sess-1.lock")
	writeFile(t, staleLock, mainTip+"\n")
	writeFile(t, filepath.Join(v.gitDir, "refs", "heads", "main"), "") // a cut left the branch empty
	tmp := managedTmpIn(t, userHome())
	release := holdStartupVolumeWork(t)

	logs := captureLogs(t, func() {
		began := time.Now()
		startManagedVolumeWork(newSessionPool(2))
		if took := time.Since(began); took > time.Second {
			t.Errorf("the start waited %s for its volume work", took)
		}
		if startupVolume.ready() {
			t.Fatal("the startup volume gate is open while the volume check is held back")
		}
		names := tmpNames(t, tmp)
		if len(names) != 1 || !strings.HasPrefix(names[0], tmpEmptiedAtStartPrefix) {
			t.Fatalf("/tmp holds %v as the start goes on, want only the directory its entries were moved into", names)
		}
		if !onDisk(staleLock) || checkoutDamage(v.repo) == "" {
			t.Fatal("the volume check ran although it was held back")
		}

		// A session's checkout, made now, waits for the check rather than being refused for the empty branch.
		job := &ClaimedSession{SessionID: "sess-2", Branch: "orbit/sess-2", AutoInitGit: true}
		made := make(chan string, 1)
		go func() { made <- setupWorktree(job, v.repo) }()
		select {
		case dir := <-made:
			t.Fatalf("a session's checkout was made while the volume check was held back: %q, refusal %+v", dir, job.SourceRefusal)
		case <-time.After(300 * time.Millisecond):
		}

		release()
		var dir string
		select {
		case dir = <-made:
		case <-time.After(30 * time.Second):
			t.Fatal("the session's checkout was not made once the volume work ended")
		}
		if dir == "" || job.SourceRefusal != nil {
			t.Fatalf("the session was refused after the check restored its branch: dir %q, refusal %+v", dir, job.SourceRefusal)
		}
		if !startupVolume.wait(nil) {
			t.Fatal("the startup volume gate did not open")
		}
	})

	if got := mustGit(t, v.repo, "rev-parse", "main"); got != mainTip {
		t.Errorf("main is at %s, want it restored to %s", got, mainTip)
	}
	if onDisk(staleLock) {
		t.Error("the stale lock is still there")
	}
	if names := tmpNames(t, tmp); len(names) != 0 {
		t.Errorf("/tmp holds %v once its emptying has ended", names)
	}
	for _, want := range []string{
		"1 stale lock files removed, 1 branches restored, 0 checkouts damaged",
		"temporary directory " + tmp + " emptied at start: removed 3 entries (3 moved aside in ",
		"session sess-2's checkout waits for the volume check of its own repository and checkouts",
		"startup volume work finished",
	} {
		if !strings.Contains(logs, want) {
			t.Errorf("the log does not say %q:\n%s", want, logs)
		}
	}
	// It waits for the check of its own repository only, not for the whole startup volume work
	// (TestVolumeCheckLetsAReclaimedSessionUseItsCheckoutBeforeTheWholeScanEnds).
	if !strings.Contains(logs, "session sess-2's checkout waited ") {
		t.Errorf("the session's checkout did not wait for the volume check of its own repository:\n%s", logs)
	}
}

// What the volume check cannot repair, and what the emptying cannot remove, is still said, now after the start.
func TestStartupVolumeWorkStillReportsItsFailures(t *testing.T) {
	withManagedInstance(t, "4", testManagedPodUID)
	v := newManagedVolume(t)
	recordVolumeSyncs(t)
	tip := mustGit(t, v.repo, "rev-parse", "main")
	object := filepath.Join(v.gitDir, "objects", tip[:2], tip[2:])
	must(t, os.Chmod(object, 0o644))
	writeFile(t, object, "")
	tmp := managedTmpIn(t, userHome())
	previous := removeTmpEntry
	removeTmpEntry = func(path string) error {
		if filepath.Base(path) == "scratch.txt" {
			return errors.New("operation not permitted")
		}
		return os.RemoveAll(path)
	}
	t.Cleanup(func() { removeTmpEntry = previous })
	release := holdStartupVolumeWork(t)

	logs := captureLogs(t, func() {
		startManagedVolumeWork(newSessionPool(2))
		release()
		startupVolume.wait(nil)
	})

	for _, want := range []string{
		"commit " + tip + ", where its branch main points, cannot be read",
		"0 stale lock files removed, 0 branches restored, 1 checkouts damaged",
		"temporary directory " + tmp + " emptied at start: removed 2 entries, could not remove 1 (operation not permitted)",
	} {
		if !strings.Contains(logs, want) {
			t.Errorf("the log does not say %q:\n%s", want, logs)
		}
	}
	// What could not go stays aside, under a name the idle sweep keeps, for the next start to take again.
	if names := tmpNames(t, tmp); len(names) != 1 || !strings.HasPrefix(names[0], tmpEmptiedAtStartPrefix) {
		t.Errorf("/tmp holds %v, want the directory of what could not be removed", names)
	}
}

// The volume check runs beside this process's own Git now, and a lock written since it began is such a Git's, between
// closing its lock and renaming it into place: it is left alone. One written before is a leftover and goes.
func TestVolumeCheckLeavesALockWrittenSinceItBegan(t *testing.T) {
	v := newManagedVolume(t)
	lock := filepath.Join(v.gitDir, "refs", "heads", "main.lock")
	writeFile(t, lock, "")
	if removed := clearStaleGitLocks(v.gitDir, time.Now().Add(-time.Minute)); len(removed) != 0 || !onDisk(lock) {
		t.Fatalf("a lock written after the check began was removed: %v", removed)
	}
	if removed := clearStaleGitLocks(v.gitDir, time.Now().Add(time.Second)); len(removed) != 1 || onDisk(lock) {
		t.Fatalf("a lock written before the check began was kept: %v", removed)
	}
}

// The other consumers of the volume's checkouts wait as a session's does: the worktree sweep is not due, the checkout
// health scan does not read its directories, and a clone of a new workspace is not started, until the work has ended.
func TestCheckoutConsumersWaitForTheStartupVolumeWork(t *testing.T) {
	release := holdStartupVolumeWork(t)
	startupVolume.start(func() {})

	sweeper := worktreeSweeper{interval: time.Hour, armed: true}
	if sweeper.due(time.Now()) {
		t.Fatal("the worktree sweep is due while the startup volume work runs")
	}
	scanned := make(chan struct{}, 1)
	probe := &repoHealthProbe{dirs: func() []agentWorkDir {
		select {
		case scanned <- struct{}{}:
		default:
		}
		return nil
	}}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go probe.run(ctx)
	select {
	case <-scanned:
		t.Fatal("the checkout health scan read its directories while the startup volume work runs")
	case <-time.After(200 * time.Millisecond):
	}

	release()
	startupVolume.wait(nil)
	if !sweeper.due(time.Now()) {
		t.Fatal("the worktree sweep is not due once the startup volume work has ended")
	}
	select {
	case <-scanned:
	case <-time.After(10 * time.Second):
		t.Fatal("the checkout health scan did not run once the startup volume work had ended")
	}
}

// The wiring in runLoop: the volume work is started once the start's reads are (startStartupReads), before the link, and
// nothing between the two waits for either; cmdRun no longer runs the volume check before runLoop.
func TestRunLoopStartsTheVolumeWorkWithoutWaitingForIt(t *testing.T) {
	body := runLoopSource(t)
	adopt := strings.Index(body, "startupReads := startStartupReads(pool, secrets)")
	start := strings.Index(body, "startManagedVolumeWork(pool)")
	link := strings.Index(body, "stopLink := startLink(t)")
	beat := strings.Index(body, "close(startupBeatDone)")
	if adopt < 0 || start < adopt || link < start || beat < link {
		t.Fatal("the volume work is not started between adopting handed-on jobs and the link")
	}
	for _, wait := range []string{"startupVolume.wait(", "recoverManagedRepositories()", "sweepTmp(",
		"pool.adoptRecordedJobs()", "pruneAntigravityTokenCopies()", "secrets.startup()"} {
		if i := strings.Index(body[:beat], wait); i >= 0 {
			t.Errorf("runLoop calls %s before its first heartbeat", wait)
		}
	}
	main, err := os.ReadFile("main.go")
	must(t, err)
	if strings.Contains(string(main), "\trecoverManagedRepositories()") {
		t.Error("cmdRun still runs the volume check before the run loop")
	}
}
