//go:build linux

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A managed runner restarted on a volume of 95 checkouts in 7 repositories held every reclaimed session's checkout for
// the whole startup volume check, 25.2–25.6 s each (production, 2026-12-16), although a session needs only its own
// repository and checkouts checked. These tests stand in for that volume: many checkouts, each of which the check
// cannot get past until the test lets it (volumeCheckHook).

// addCheckouts puts repos more repositories beside v's, each with worktrees session worktrees, and returns every path
// the volume check passes to its hook for them: each repository's common directory and each checkout.
func addCheckouts(t *testing.T, repos, worktrees int) []string {
	t.Helper()
	var paths []string
	for r := 0; r < repos; r++ {
		repo := filepath.Join(reposRoot(), fmt.Sprintf("repo-%02d", r))
		must(t, os.MkdirAll(repo, 0o755))
		mustGit(t, repo, "init", "-q", "-b", "main")
		mustGit(t, repo, "config", "user.email", "test@orbit")
		mustGit(t, repo, "config", "user.name", "Test")
		commitFile(t, repo, "base.txt", "base\n", "base")
		paths = append(paths, filepath.Join(repo, ".git"), repo)
		for w := 0; w < worktrees; w++ {
			id := fmt.Sprintf("other-%02d-%d", r, w)
			wt := filepath.Join(worktreesDir(), id)
			mustGit(t, repo, "worktree", "add", "-q", "-b", "orbit/"+id, wt)
			paths = append(paths, wt)
		}
	}
	return paths
}

// holdVolumeCheck makes the volume check stop before each of rest until releaseRest is called, and before each of own
// until releaseOwn is (nil: own is not held). Everything is let go, and the startup volume work waited for, at the end
// of the test.
func holdVolumeCheck(t *testing.T, own, rest []string, holdOwn bool) (releaseOwn, releaseRest func()) {
	t.Helper()
	ownGate, restGate := make(chan struct{}), make(chan struct{})
	if !holdOwn {
		close(ownGate)
	}
	gates := map[string]chan struct{}{}
	for _, p := range own {
		gates[filepath.Clean(p)] = ownGate
	}
	for _, p := range rest {
		gates[filepath.Clean(p)] = restGate
	}
	previous := volumeCheckHook
	volumeCheckHook = func(path string) {
		if gate, ok := gates[filepath.Clean(path)]; ok {
			<-gate
		}
	}
	once := func(ch chan struct{}) func() {
		done := false
		return func() {
			if !done {
				done = true
				select {
				case <-ch:
				default:
					close(ch)
				}
			}
		}
	}
	releaseOwn, releaseRest = once(ownGate), once(restGate)
	t.Cleanup(func() {
		releaseOwn()
		releaseRest()
		startupVolume.wait(nil)
		volumeCheckHook = previous
	})
	return releaseOwn, releaseRest
}

// setupInBackground makes job's checkout on a goroutine, as a reclaimed session's start does.
func setupInBackground(job *ClaimedSession, baseDir string) <-chan string {
	made := make(chan string, 1)
	go func() { made <- setupWorktree(job, baseDir) }()
	return made
}

// A reclaimed session's checkout is usable once its own repository and checkouts have been checked, while the check
// of every other checkout on the volume is still held back; the rest of the volume is checked, and summed up, after.
func TestVolumeCheckLetsAReclaimedSessionUseItsCheckoutBeforeTheWholeScanEnds(t *testing.T) {
	standOnFocusedProcessTable(t)
	withManagedInstance(t, "4", testManagedPodUID)
	v := newManagedVolume(t)
	recordVolumeSyncs(t)
	rest := addCheckouts(t, 16, 2)
	_, releaseRest := holdVolumeCheck(t, []string{v.gitDir, v.repo, v.worktree}, rest, false)

	logs := captureLogs(t, func() {
		startManagedVolumeWork(newSessionPool(2))
		job := &ClaimedSession{SessionID: "sess-1", Branch: "orbit/sess-1"}
		made := setupInBackground(job, v.repo)
		var dir string
		select {
		case dir = <-made:
		case <-time.After(10 * time.Second):
			releaseRest()
			<-made
			t.Fatal("the reclaimed session's checkout waited for the check of every other checkout on the volume")
		}
		if dir == "" || job.SourceRefusal != nil || job.WT == nil || job.WT.Path != v.worktree {
			t.Fatalf("the reclaimed session did not get its own checkout back: dir %q, refusal %+v, worktree %+v", dir, job.SourceRefusal, job.WT)
		}
		if startupVolume.ready() {
			t.Fatal("the volume check ended although the check of the other checkouts is held back")
		}
		commitFile(t, v.worktree, "after.txt", "after\n", "work in the reclaimed checkout")

		releaseRest()
		if !startupVolume.wait(nil) {
			t.Fatal("the startup volume work did not end")
		}
	})

	if want := "volume check: 50 checkouts in 17 repositories after start; 0 stale lock files removed, 0 branches restored, 0 checkouts damaged"; !strings.Contains(logs, want) {
		t.Errorf("the log does not say %q:\n%s", want, logs)
	}
	if strings.Index(logs, "startup volume work finished") < strings.Index(logs, "session sess-1's checkout") {
		t.Errorf("the startup volume work finished before the reclaimed session's checkout was made:\n%s", logs)
	}
}

// A reclaimed session whose own checkout needs repair (a stale index.lock, an empty branch) still waits for that repair
// before it uses the checkout, and only for that; a damaged checkout elsewhere on the volume is still reported.
func TestVolumeCheckHoldsAReclaimedSessionUntilItsOwnCheckoutIsRepaired(t *testing.T) {
	standOnFocusedProcessTable(t)
	withManagedInstance(t, "4", testManagedPodUID)
	v := newManagedVolume(t)
	recordVolumeSyncs(t)
	sessionTip := mustGit(t, v.repo, "rev-parse", "orbit/sess-1")
	staleLock := filepath.Join(v.gitDir, "worktrees", "sess-1", "index.lock")
	writeFile(t, staleLock, "left behind")
	an := time.Now().Add(-time.Hour)
	must(t, os.Chtimes(staleLock, an, an))
	writeFile(t, filepath.Join(v.gitDir, "refs", "heads", "orbit", "sess-1"), "") // a cut left the branch empty
	rest := addCheckouts(t, 16, 2)
	damagedRepo := filepath.Join(reposRoot(), "repo-03")
	writeFile(t, filepath.Join(damagedRepo, ".git", "HEAD"), "")
	releaseOwn, releaseRest := holdVolumeCheck(t, []string{v.gitDir, v.repo, v.worktree}, rest, true)

	logs := captureLogs(t, func() {
		startManagedVolumeWork(newSessionPool(2))
		job := &ClaimedSession{SessionID: "sess-1", Branch: "orbit/sess-1"}
		made := setupInBackground(job, v.repo)
		select {
		case dir := <-made:
			t.Fatalf("the session's checkout was made before its own repair: dir %q, refusal %+v", dir, job.SourceRefusal)
		case <-time.After(300 * time.Millisecond):
		}
		if !onDisk(staleLock) {
			t.Fatal("the stale lock went although the check of the session's repository is held back")
		}

		releaseOwn()
		var dir string
		select {
		case dir = <-made:
		case <-time.After(10 * time.Second):
			releaseRest()
			<-made
			t.Fatal("the session's checkout waited for the check of every other checkout once its own was repaired")
		}
		if dir == "" || job.SourceRefusal != nil {
			t.Fatalf("the session was refused after its own checkout was repaired: dir %q, refusal %+v", dir, job.SourceRefusal)
		}
		if onDisk(staleLock) {
			t.Error("the session's checkout was made with its stale index.lock still there")
		}
		if got := mustGit(t, v.repo, "rev-parse", "orbit/sess-1"); got != sessionTip {
			t.Errorf("orbit/sess-1 is at %s, want it restored to %s", got, sessionTip)
		}
		if startupVolume.ready() {
			t.Fatal("the volume check ended although the check of the other checkouts is held back")
		}

		releaseRest()
		if !startupVolume.wait(nil) {
			t.Fatal("the startup volume work did not end")
		}
	})

	for _, want := range []string{
		"removed " + staleLock + ", a lock no process held",
		"restored branch orbit/sess-1 of " + v.worktree + " to " + sessionTip,
		"the Git repository at " + damagedRepo + " cannot be read: its HEAD is empty",
		"volume check: 50 checkouts in 17 repositories after start; 1 stale lock files removed, 1 branches restored, 1 checkouts damaged",
	} {
		if !strings.Contains(logs, want) {
			t.Errorf("the log does not say %q:\n%s", want, logs)
		}
	}
}
