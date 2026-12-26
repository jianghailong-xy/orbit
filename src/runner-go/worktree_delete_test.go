//go:build linux || windows

package main

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

func blockAsyncDeletes(t *testing.T, deleteErr error) (started <-chan string, unblock func()) {
	t.Helper()
	startedCh := make(chan string, 16)
	releaseCh := make(chan struct{})
	var closeOnce sync.Once
	unblock = func() { closeOnce.Do(func() { close(releaseCh) }) }
	prev := removeAllAsideFn
	removeAllAsideFn = func(path string) error {
		select {
		case startedCh <- path:
		default:
		}
		<-releaseCh
		if deleteErr != nil {
			return deleteErr
		}
		return removeAllForce(path)
	}
	t.Cleanup(func() {
		unblock()
		waitForAsyncWorktreeDeletes()
		removeAllAsideFn = prev
	})
	return startedCh, unblock
}

func awaitPath(t *testing.T, ch <-chan string, what string) string {
	t.Helper()
	select {
	case p := <-ch:
		return p
	case <-time.After(30 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
		return ""
	}
}

// inWorktreeList says whether git lists wtPath in out, `git worktree list --porcelain`. Git writes the long path with
// forward slashes, where a temp directory can be named by an 8.3 short name (Windows CI's RUNNER~1). wtPath itself
// may be gone, so its parent is what is resolved.
func inWorktreeList(t *testing.T, out, wtPath string) bool {
	t.Helper()
	parent, err := filepath.EvalSymlinks(filepath.Dir(wtPath))
	if err != nil {
		t.Fatal(err)
	}
	return containsLine(out, "worktree "+filepath.ToSlash(filepath.Join(parent, filepath.Base(wtPath))))
}

func assertPathNotInWorktreeList(t *testing.T, repo, wtPath string) {
	t.Helper()
	out := mustGit(t, repo, "worktree", "list", "--porcelain")
	if inWorktreeList(t, out, wtPath) {
		t.Fatalf("expected %s to be pruned from git worktree list, got:\n%s", wtPath, out)
	}
}

func TestAllFiveWorktreeDeletionPathsVacateAtomicallyBeforeDeleting(t *testing.T) {
	cases := []struct {
		name        string
		hasGitRepo  bool
		dropBaseRef bool
		setup       func(t *testing.T) (repo, session, wtPath, sentinel string, run func())
	}{
		{
			name:        "removeWorktree",
			hasGitRepo:  true,
			dropBaseRef: true,
			setup: func(t *testing.T) (string, string, string, string, func()) {
				f := newGCFixture(t)
				const session = "sess-del-rm"
				path := f.checkout(t, session)
				wt := &Worktree{Path: path, Branch: "orbit/" + session, RepoDir: f.repo, Session: session}
				return f.repo, session, path, session + ".txt", func() {
					removeWorktree(wt, nil)
				}
			},
		},
		{
			name:        "reclaimResumableCheckout",
			hasGitRepo:  true,
			dropBaseRef: false,
			setup: func(t *testing.T) (string, string, string, string, func()) {
				f := newResumableFixture(t)
				const session = "sess-del-resumable"
				path := f.checkout(t, session)
				return f.repo, session, path, session + ".txt", func() {
					taken, err := reclaimResumableCheckout(f.transport, f.pool, worktreesDir(), session, nil, "under the free-space floor")
					if err != nil || !taken {
						t.Fatalf("reclaimResumableCheckout taken=%v err=%v", taken, err)
					}
				}
			},
		},
		{
			name:        "removePartialCheckout",
			hasGitRepo:  true,
			dropBaseRef: false,
			setup: func(t *testing.T) (string, string, string, string, func()) {
				f := newGCFixture(t)
				const session = "sess-del-partial"
				path := f.checkout(t, session)
				return f.repo, session, path, session + ".txt", func() {
					removePartialCheckout(f.repo, path)
				}
			},
		},
		{
			name:        "gcWorktrees_orphan",
			hasGitRepo:  false,
			dropBaseRef: false,
			setup: func(t *testing.T) (string, string, string, string, func()) {
				f := newGCFixture(t)
				const session = "sess-del-orphan"
				path := filepath.Join(worktreesDir(), session)
				writeUnder(t, path, "orphan.txt", "leftover\n")
				return "", session, path, "orphan.txt", func() {
					gcWorktrees(f.transport, poolSupervising(), diskUnderTheFloor())
				}
			},
		},
		{
			name:        "retireCheckout_clean",
			hasGitRepo:  true,
			dropBaseRef: true,
			setup: func(t *testing.T) (string, string, string, string, func()) {
				f := newGCFixture(t)
				const session = "sess-del-retire"
				path := f.checkout(t, session)
				return f.repo, session, path, session + ".txt", func() {
					if err := retireCheckout(session, path); err != nil {
						t.Fatalf("retireCheckout: %v", err)
					}
				}
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			started, unblock := blockAsyncDeletes(t, nil)
			repo, session, wtPath, sentinel, run := tc.setup(t)

			run()

			aside := awaitPath(t, started, "async delete enqueue")
			if !checkoutAbsent(wtPath) {
				t.Fatalf("wtPath %s still exists while async deleter is blocked", wtPath)
			}
			if filepath.Dir(aside) != filepath.Dir(wtPath) {
				t.Fatalf("aside %s is not a sibling of %s", aside, wtPath)
			}
			prefix := reclaimingCheckoutPrefix + filepath.Base(wtPath) + "-"
			base := filepath.Base(aside)
			if !strings.HasPrefix(base, prefix) || len(base) <= len(prefix) {
				t.Fatalf("aside basename %q does not match %q<nonce>", base, prefix)
			}
			if _, err := os.Stat(filepath.Join(aside, sentinel)); err != nil {
				t.Fatalf("expected sentinel %s to remain intact under %s while blocked: %v", sentinel, aside, err)
			}
			if tc.hasGitRepo {
				assertPathNotInWorktreeList(t, repo, wtPath)
				_, baseErr := git(repo, "rev-parse", "--verify", baseRefName(session))
				if tc.dropBaseRef && baseErr == nil {
					t.Fatalf("expected %s to be deleted after move-aside", baseRefName(session))
				}
				if !tc.dropBaseRef && baseErr != nil {
					t.Fatalf("expected %s to be preserved: %v", baseRefName(session), baseErr)
				}
			}

			unblock()
			waitForAsyncWorktreeDeletes()
			if !checkoutAbsent(aside) {
				t.Fatalf("aside %s still exists after async delete drained", aside)
			}
		})
	}
}

func TestUniqueNonceAvoidsCollisionWithStubbornPriorReclaimingEntry(t *testing.T) {
	f := newResumableFixture(t)
	rmPath := f.checkout(t, "sess-rm")
	resPath := f.checkout(t, "sess-res")
	root := worktreesDir()
	stubborn := []string{
		filepath.Join(root, reclaimingCheckoutPrefix+"sess-rm"),
		filepath.Join(root, reclaimingCheckoutPrefix+"sess-rm-prior"),
		filepath.Join(root, reclaimingCheckoutPrefix+"sess-res"),
		filepath.Join(root, reclaimingCheckoutPrefix+"sess-res-prior"),
	}
	for _, dir := range stubborn {
		writeUnder(t, dir, "left/stubborn.txt", "keep\n")
	}

	removeWorktree(&Worktree{Path: rmPath, Branch: "orbit/sess-rm", RepoDir: f.repo, Session: "sess-rm"}, nil)
	taken, err := reclaimResumableCheckout(f.transport, f.pool, root, "sess-res", nil, "under the free-space floor")
	if err != nil || !taken {
		t.Fatalf("reclaimResumableCheckout taken=%v err=%v", taken, err)
	}
	waitForAsyncWorktreeDeletes()

	requireCheckoutReclaimed(t, rmPath, "unique nonce avoids ENOTEMPTY collision on removeWorktree")
	requireCheckoutReclaimed(t, resPath, "unique nonce avoids ENOTEMPTY collision on reclaimResumableCheckout")
	for _, prefix := range []string{reclaimingCheckoutPrefix + "sess-rm-", reclaimingCheckoutPrefix + "sess-res-"} {
		matches, err := filepath.Glob(filepath.Join(root, prefix+"*"))
		if err != nil {
			t.Fatal(err)
		}
		if len(matches) != 1 || !strings.HasSuffix(matches[0], "-prior") {
			t.Fatalf("expected only pre-existing stubborn -prior dir for %s, got %v", prefix, matches)
		}
	}
}

func TestReadOnly0555SubdirsCleanedByRemoveAllForceAndMoveAsideFailurePreservesBaseRef(t *testing.T) {
	t.Run("0555 read-only tree cleaned by background deleter and gc leftover sweep", func(t *testing.T) {
		if reflect.ValueOf(removeAllAsideFn).Pointer() != reflect.ValueOf(removeAllForce).Pointer() {
			t.Fatalf("expected default removeAllAsideFn to be removeAllForce")
		}
		f := newGCFixture(t)
		extTarget := filepath.Join(t.TempDir(), "outside.txt")
		writeFile(t, extTarget, "do not touch\n")

		makeReadOnlyTree := func(dir string) {
			t.Helper()
			roDir := filepath.Join(dir, "ro-cache", "sub")
			writeUnder(t, roDir, "file.txt", "ro\n")
			if err := os.Symlink(extTarget, filepath.Join(roDir, "ext-link")); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(filepath.Join(roDir, "file.txt"), 0o444); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(roDir, 0o555); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(filepath.Dir(roDir), 0o555); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				_ = os.Chmod(filepath.Dir(roDir), 0o755)
				_ = os.Chmod(roDir, 0o755)
			})
		}

		// Direct removeAllForce check with 0555 dir, 0444 file, and symlink to external file.
		direct := filepath.Join(t.TempDir(), "direct-ro")
		makeReadOnlyTree(direct)
		if err := removeAllForce(direct); err != nil {
			t.Fatalf("removeAllForce failed on 0555 tree: %v", err)
		}
		if !checkoutAbsent(direct) {
			t.Fatalf("direct 0555 tree still exists")
		}
		if got := readFile(t, extTarget); got != "do not touch\n" {
			t.Fatalf("external symlink target was modified: %q", got)
		}

		// Background deleter via removeWorktree.
		path := f.checkout(t, "sess-ro")
		commitFile(t, path, ".gitignore", "ro-cache/\n", "ignore ro-cache")
		makeReadOnlyTree(path)
		removeWorktree(&Worktree{Path: path, Branch: "orbit/sess-ro", RepoDir: f.repo, Session: "sess-ro"}, nil)
		waitForAsyncWorktreeDeletes()
		requireCheckoutReclaimed(t, path, "0555 tree in worktree removed asynchronously")
		matches, _ := filepath.Glob(filepath.Join(worktreesDir(), reclaimingCheckoutPrefix+"sess-ro-*"))
		if len(matches) != 0 {
			t.Fatalf("expected _reclaiming-* dirs drained, found %v", matches)
		}
		if got := readFile(t, extTarget); got != "do not touch\n" {
			t.Fatalf("external symlink target was touched by worktree delete: %q", got)
		}

		// Leftover _reclaiming-* sweep in gcWorktrees.
		leftover := filepath.Join(worktreesDir(), reclaimingCheckoutPrefix+"sess-leftover-ro")
		makeReadOnlyTree(leftover)
		gcWorktrees(f.transport, poolSupervising(), roomyDisk())
		requireCheckoutReclaimed(t, leftover, "gcWorktrees cleans leftover 0555 _reclaiming-* dir")
		if got := readFile(t, extTarget); got != "do not touch\n" {
			t.Fatalf("external symlink target was touched by leftover GC: %q", got)
		}
	})

	t.Run("move-aside failure preserves wtPath, baseRef, and storage budget", func(t *testing.T) {
		f := newGCFixture(t)
		rmPath := f.checkout(t, "sess-fail-rm")
		retirePath := f.checkout(t, "sess-fail-retire")
		storage := smallBudgetUnderItsFloor()
		before := measureWorktreePressure(0, storage).freeBytes

		prevMove := moveCheckoutAsideFn
		moveCheckoutAsideFn = func(string, string) error { return errors.New("simulated rename failure") }
		t.Cleanup(func() { moveCheckoutAsideFn = prevMove })

		removeWorktree(&Worktree{Path: rmPath, Branch: "orbit/sess-fail-rm", RepoDir: f.repo, Session: "sess-fail-rm"}, storage)
		requireCheckoutOnDisk(t, rmPath, "move-aside failure keeps wtPath")
		if _, err := git(f.repo, "rev-parse", "--verify", baseRefName("sess-fail-rm")); err != nil {
			t.Fatalf("move-aside failure dropped baseRef: %v", err)
		}
		if out := mustGit(t, f.repo, "worktree", "list", "--porcelain"); !inWorktreeList(t, out, rmPath) {
			t.Fatalf("move-aside failure pruned worktree registration:\n%s", out)
		}
		if got := measureWorktreePressure(0, storage).freeBytes; got != before {
			t.Fatalf("move-aside failure changed storage freeBytes from %d to %d", before, got)
		}
		storage.mu.Lock()
		pendingLen, removedLen := len(storage.pending), len(storage.removed)
		storage.mu.Unlock()
		if pendingLen != 0 || removedLen != 0 {
			t.Fatalf("expected no pending/removed storage entries, got pending=%d removed=%d", pendingLen, removedLen)
		}

		// retireCheckout falls back to _retired-* when clean-path move-aside fails and preserves baseRef.
		if err := retireCheckout("sess-fail-retire", retirePath); err != nil {
			t.Fatalf("retireCheckout fallback failed: %v", err)
		}
		if _, err := git(f.repo, "rev-parse", "--verify", baseRefName("sess-fail-retire")); err != nil {
			t.Fatalf("retireCheckout clean move-aside failure dropped baseRef: %v", err)
		}
		if aside := retiredCheckouts(t); len(aside) != 1 {
			t.Fatalf("expected retireCheckout fallback to move checkout to _retired-*, got %v", aside)
		}
	})
}

func TestGCWorktreesRespectsBeginWorktreeTakeoverAndReleasesImmediately(t *testing.T) {
	t.Run("skips while manual heartbeatCommit operation is running", func(t *testing.T) {
		f := newGCFixture(t)
		const id = "sess-gc-commit"
		path := f.checkout(t, id)
		pool := newSessionPool(1)
		releaseCommit, _, ok := pool.beginManualWorktreeOperation(id, nil, 0, false, "commit")
		if !ok {
			t.Fatal("failed to start manual commit operation")
		}

		gcWorktrees(f.transport, pool, diskUnderTheFloor())
		requireCheckoutOnDisk(t, path, "gcWorktrees must skip while commit operation is running")
		if _, err := git(f.repo, "rev-parse", "--verify", baseRefName(id)); err != nil {
			t.Fatalf("baseRef dropped while commit held checkout: %v", err)
		}

		releaseCommit()
		gcWorktrees(f.transport, pool, diskUnderTheFloor())
		waitForAsyncWorktreeDeletes()
		requireCheckoutReclaimed(t, path, "gcWorktrees reclaims checkout after commit releases")
	})

	t.Run("skips while takeover fence is held", func(t *testing.T) {
		f := newGCFixture(t)
		const id = "sess-gc-takeover"
		path := f.checkout(t, id)
		pool := newSessionPool(1)
		_, endTakeover := pool.beginWorktreeTakeover(id)

		gcWorktrees(f.transport, pool, diskUnderTheFloor())
		requireCheckoutOnDisk(t, path, "gcWorktrees must skip while takeover fence is held")

		endTakeover()
		gcWorktrees(f.transport, pool, diskUnderTheFloor())
		waitForAsyncWorktreeDeletes()
		requireCheckoutReclaimed(t, path, "gcWorktrees reclaims checkout after takeover fence releases")
	})

	t.Run("fences out commit during GC and releases fence and hold immediately after rename", func(t *testing.T) {
		f := newGCFixture(t)
		const id = "sess-gc-fence-release"
		path := f.checkout(t, id)
		pool := newSessionPool(1)

		inMove := make(chan struct{}, 1)
		allowMove := make(chan struct{})
		var allowMoveOnce sync.Once
		unblockMove := func() { allowMoveOnce.Do(func() { close(allowMove) }) }
		prevMove := moveCheckoutAsideFn
		moveCheckoutAsideFn = func(src, dst string) error {
			select {
			case inMove <- struct{}{}:
			default:
			}
			<-allowMove
			return prevMove(src, dst)
		}
		gcDone := make(chan struct{})
		t.Cleanup(func() {
			unblockMove()
			select {
			case <-gcDone:
			case <-time.After(30 * time.Second):
			}
			moveCheckoutAsideFn = prevMove
		})

		startedDelete, unblockDelete := blockAsyncDeletes(t, nil)

		go func() {
			defer close(gcDone)
			gcWorktrees(f.transport, pool, diskUnderTheFloor())
		}()

		select {
		case <-inMove:
		case <-time.After(30 * time.Second):
			t.Fatal("gcWorktrees never reached moveCheckoutAsideFn")
		}
		if release, _, admitted := pool.beginManualWorktreeOperation(id, nil, 0, false, "commit"); admitted {
			release()
			t.Fatal("manual commit was admitted while gcWorktrees held takeover fence")
		}

		unblockMove()
		select {
		case <-gcDone:
		case <-time.After(30 * time.Second):
			t.Fatal("gcWorktrees blocked on slow async delete")
		}
		aside := awaitPath(t, startedDelete, "async delete started")
		if !checkoutAbsent(path) {
			t.Fatalf("path %s still present after gcWorktrees returned", path)
		}

		releaseCommit, _, admitted := pool.beginManualWorktreeOperation(id, nil, 0, false, "commit")
		if !admitted {
			t.Fatal("takeover fence was still held after atomic rename completed")
		}
		releaseCommit()

		holdDone := make(chan func(), 1)
		go func() { holdDone <- pool.holdCheckout(id) }()
		select {
		case releaseHold := <-holdDone:
			releaseHold()
		case <-time.After(10 * time.Second):
			t.Fatal("checkout hold was still held while async delete was blocked")
		}

		unblockDelete()
		waitForAsyncWorktreeDeletes()
		if !checkoutAbsent(aside) {
			t.Fatalf("aside %s still present after async delete finished", aside)
		}
	})
}

func TestIncomingSessionTurnNotBlockedBySlowBackgroundDeletion(t *testing.T) {
	t.Run("turn restores checkout and storage credits pending removal until delete finishes", func(t *testing.T) {
		started, unblock := blockAsyncDeletes(t, nil)
		f := newResumableFixture(t)
		const id = "sess-slow-turn"
		path := withIgnoredBytes(t, f.checkout(t, id), 3*oneMiB, 20)
		job := &ClaimedSession{
			SessionID: id,
			Branch:    "orbit/" + id,
			WT:        &Worktree{Path: path, Branch: "orbit/" + id, RepoDir: f.repo, Session: id},
		}
		live, added := f.pool.register(job, func() {}, false)
		if !added {
			t.Fatal("register cold supervisor")
		}
		storage := smallBudgetUnderItsFloor()
		before := measureWorktreePressure(0, storage).freeBytes

		gcResumableCheckouts(f.transport, f.pool, measureWorktreePressure(0, storage))
		aside := awaitPath(t, started, "slow background delete start")
		requireCheckoutReclaimed(t, path, "checkout vacated immediately while async delete runs")

		// While delete is still blocked, pending bytes are already credited.
		afterPending := measureWorktreePressure(0, storage).freeBytes
		if afterPending <= before {
			t.Fatalf("expected pending removal to be credited immediately: before=%d after=%d", before, afterPending)
		}

		// Incoming claim acquires hold, restores checkout, and takes a worktree operation without blocking.
		holdDone := make(chan func(), 1)
		go func() { holdDone <- f.pool.holdCheckout(id) }()
		var releaseHold func()
		select {
		case releaseHold = <-holdDone:
		case <-time.After(10 * time.Second):
			t.Fatal("incoming claim blocked on holdCheckout while slow async delete ran")
		}
		defer releaseHold()

		claim := &ClaimedSession{SessionID: id, Branch: "orbit/" + id}
		restoreAbsentCheckout(f.pool, claim)
		if claim.SourceRefusal != nil {
			t.Fatalf("restoreAbsentCheckout refused: %+v", claim.SourceRefusal)
		}
		requireCheckoutOnDisk(t, path, "incoming claim restored checkout while slow delete ran")

		releaseOp, _, admitted := f.pool.beginManualWorktreeOperation(id, live, 0, true, "commit")
		if !admitted {
			t.Fatal("takeover fence remained held during slow async delete")
		}
		releaseOp()

		// Concurrent gcWorktrees must skip both the in-flight _reclaiming-* dir and the live restored checkout.
		gcWorktrees(f.transport, f.pool, diskUnderTheFloor())
		requireCheckoutOnDisk(t, path, "restored checkout survives concurrent gcWorktrees")
		if !worktreeAsyncDeleter.tracks(aside) {
			t.Fatalf("expected async deleter to still track %s while blocked", aside)
		}

		unblock()
		waitForAsyncWorktreeDeletes()
		if !checkoutAbsent(aside) {
			t.Fatalf("aside %s still present after unblock", aside)
		}
		requireCheckoutOnDisk(t, path, "restored checkout untouched when old _reclaiming-* finishes deleting")
		storage.mu.Lock()
		pendingLen, removedLen := len(storage.pending), len(storage.removed)
		storage.mu.Unlock()
		if pendingLen != 0 || removedLen != 1 {
			t.Fatalf("expected pending=0 removed=1 after delete finished, got pending=%d removed=%d", pendingLen, removedLen)
		}
	})

	t.Run("failed async delete aborts pending storage credit", func(t *testing.T) {
		started, unblock := blockAsyncDeletes(t, errors.New("simulated delete error"))
		f := newResumableFixture(t)
		const id = "sess-slow-fail"
		path := withIgnoredBytes(t, f.checkout(t, id), 3*oneMiB, 20)
		storage := smallBudgetUnderItsFloor()
		before := measureWorktreePressure(0, storage).freeBytes

		gcResumableCheckouts(f.transport, f.pool, measureWorktreePressure(0, storage))
		aside := awaitPath(t, started, "slow failing delete start")
		requireCheckoutReclaimed(t, path, "checkout vacated while failing delete ran")

		if afterPending := measureWorktreePressure(0, storage).freeBytes; afterPending <= before {
			t.Fatalf("expected pending removal credit before failure: before=%d after=%d", before, afterPending)
		}

		unblock()
		waitForAsyncWorktreeDeletes()

		storage.mu.Lock()
		pendingLen, removedLen := len(storage.pending), len(storage.removed)
		storage.mu.Unlock()
		if pendingLen != 0 || removedLen != 0 {
			t.Fatalf("expected pending=0 removed=0 after failed delete, got pending=%d removed=%d", pendingLen, removedLen)
		}
		if afterFail := measureWorktreePressure(0, storage).freeBytes; afterFail != before {
			t.Fatalf("expected failed delete to abort storage credit: before=%d after=%d", before, afterFail)
		}
		t.Cleanup(func() { _ = removeAllForce(aside) })
	})
}
