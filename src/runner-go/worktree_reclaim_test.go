//go:build linux || windows

package main

import (
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"sync"
	"testing"
	"time"
)

func TestWorktreeReclaimOnDemandReportsReclaimedAndSkipped(t *testing.T) {
	_, unblock := blockAsyncDeletes(t, nil)
	f := newResumableFixture(t)
	idle := f.checkout(t, "sess-idle")
	ended := f.checkout(t, "sess-ended")
	f.set(func() { f.answers["sess-ended"] = "ended" })
	removable := f.checkout(t, "sess-removable")
	f.set(func() { delete(f.answers, "sess-removable") })
	dirty := f.checkout(t, "sess-dirty")
	f.set(func() { f.answers["sess-dirty"] = "ended" })
	writeUnder(t, dirty, "uncommitted.txt", "keep me\n")
	unpushed := f.checkout(t, "sess-unpushed")
	f.set(func() { f.answers["sess-unpushed"] = "ended" })
	commitFile(t, unpushed, "local-only.txt", "keep this commit\n", "local only")
	active := f.checkout(t, "sess-active")
	f.set(func() { f.answers["sess-active"] = "kept" })
	f.pool.register(&ClaimedSession{SessionID: "sess-active", Branch: "orbit/sess-active"}, func() {}, true)

	previousDiskUsage := diskUsageFn
	diskUsageFn = func(string) (uint64, uint64, bool) { return 1234, 5678, true }
	t.Cleanup(func() { diskUsageFn = previousDiskUsage })
	storage := &checkoutStorage{}
	result := reclaimWorktreesOnDemand(f.transport, f.pool, &worktreeSweeper{}, storage, WorktreeReclaimCommand{
		OperationID: "op-reclaim-report",
		IncludeIdle: true,
	})

	if result.Status != "done" || result.OperationID != "op-reclaim-report" {
		t.Fatalf("unexpected result header: %+v", result)
	}
	if !slices.Equal(result.Reclaimed, []string{"sess-ended", "sess-idle", "sess-removable"}) || result.ReclaimedCount != 3 {
		t.Fatalf("reclaimed = %v (count %d), want the ended, idle, and removable checkouts", result.Reclaimed, result.ReclaimedCount)
	}
	wantReasons := map[string]string{
		"sess-active":   "active",
		"sess-dirty":    "dirty",
		"sess-unpushed": "unpushed",
	}
	if result.SkippedCount != len(wantReasons) {
		t.Fatalf("skipped = %+v, want %d entries", result.Skipped, len(wantReasons))
	}
	for _, skip := range result.Skipped {
		if want := wantReasons[skip.ID]; skip.Reason != want {
			t.Errorf("skip %s reason = %q, want %q (detail %q)", skip.ID, skip.Reason, want, skip.Detail)
		}
		delete(wantReasons, skip.ID)
	}
	for id := range wantReasons {
		t.Errorf("no skip reported for %s", id)
	}
	requireCheckoutReclaimed(t, idle, "clean idle checkout reclaimed above the floor")
	requireCheckoutReclaimed(t, ended, "clean ended checkout reclaimed above the floor")
	requireCheckoutReclaimed(t, removable, "clean removable checkout reclaimed above the floor")
	for _, path := range []string{dirty, unpushed, active} {
		requireCheckoutOnDisk(t, path, "unsafe checkout preserved")
	}
	if got := readFile(t, filepath.Join(dirty, "uncommitted.txt")); got != "keep me\n" {
		t.Fatalf("dirty content changed: %q", got)
	}
	if _, err := git(f.repo, "rev-parse", "--verify", absentRefName("sess-idle")); err != nil {
		t.Fatalf("idle checkout did not get its absent ref: %v", err)
	}
	if _, err := git(f.repo, "rev-parse", "--verify", absentRefName("sess-ended")); err != nil {
		t.Fatalf("ended checkout did not get its absent ref: %v", err)
	}
	if _, err := git(f.repo, "rev-parse", "--verify", "--quiet", baseRefName("sess-ended")); err != nil {
		t.Fatalf("ended checkout's base ref was dropped after reclamation: %v", err)
	}
	if _, err := git(f.repo, "rev-parse", "--verify", "--quiet", baseRefName("sess-removable")); err == nil {
		t.Fatal("removable checkout's base ref was kept after reclamation")
	}
	if result.FreeBytesBefore == nil || *result.FreeBytesBefore != 1234 || result.FreeBytesAfter == nil || *result.FreeBytesAfter != 1234 {
		t.Fatalf("free bytes were not reported: before=%v after=%v", result.FreeBytesBefore, result.FreeBytesAfter)
	}
	if result.QueuedBytes == 0 || storage.pendingBytes() != result.QueuedBytes {
		t.Fatalf("queued bytes = %d, storage pending = %d; want the same nonzero total", result.QueuedBytes, storage.pendingBytes())
	}
	unblock()
	waitForAsyncWorktreeDeletes()
}

func TestWorktreeReclaimOnDemandRequiresIncludeIdle(t *testing.T) {
	f := newResumableFixture(t)
	path := f.checkout(t, "sess-resumable")

	kept := reclaimWorktreesOnDemand(f.transport, f.pool, &worktreeSweeper{}, &checkoutStorage{}, WorktreeReclaimCommand{})
	if kept.ReclaimedCount != 0 || kept.SkippedCount != 1 || kept.Skipped[0].Reason != "resumable-kept" {
		t.Fatalf("without includeIdle: %+v", kept)
	}
	requireCheckoutOnDisk(t, path, "idle checkout kept until explicitly included")

	reclaimed := reclaimWorktreesOnDemand(f.transport, f.pool, &worktreeSweeper{}, &checkoutStorage{}, WorktreeReclaimCommand{IncludeIdle: true})
	if reclaimed.ReclaimedCount != 1 || reclaimed.SkippedCount != 0 {
		t.Fatalf("with includeIdle: %+v", reclaimed)
	}
	requireCheckoutReclaimed(t, path, "idle checkout explicitly included")
	waitForAsyncWorktreeDeletes()
}

func TestWorktreeReclaimOnDemandReclaimsEndedWithoutIncludeIdle(t *testing.T) {
	f := newResumableFixture(t)
	resumablePath := f.checkout(t, "sess-resumable")
	endedPath := f.checkout(t, "sess-ended")
	f.set(func() { f.answers["sess-ended"] = "ended" })
	endedForGoodPath := f.checkout(t, "sess-ended-for-good")
	f.set(func() { f.answers["sess-ended-for-good"] = "ended for good" })
	f.pool.register(&ClaimedSession{
		SessionID: "sess-ended-for-good",
		Branch:    "orbit/sess-ended-for-good",
		WT:        &Worktree{Path: endedForGoodPath, Branch: "orbit/sess-ended-for-good", RepoDir: f.repo, Session: "sess-ended-for-good"},
	}, func() {}, false)

	result := reclaimWorktreesOnDemand(f.transport, f.pool, &worktreeSweeper{}, &checkoutStorage{}, WorktreeReclaimCommand{
		OperationID: "op-ended-no-idle",
		IncludeIdle: false,
	})
	if result.Status != "done" {
		t.Fatalf("unexpected status: %+v", result)
	}
	if !slices.Equal(result.Reclaimed, []string{"sess-ended", "sess-ended-for-good"}) || result.ReclaimedCount != 2 {
		t.Fatalf("reclaimed = %v (count %d), want both ended checkouts", result.Reclaimed, result.ReclaimedCount)
	}
	if result.SkippedCount != 1 || result.Skipped[0].ID != "sess-resumable" || result.Skipped[0].Reason != "resumable-kept" {
		t.Fatalf("skipped = %+v, want sess-resumable kept with resumable-kept", result.Skipped)
	}
	requireCheckoutReclaimed(t, endedPath, "clean ended checkout reclaimed without includeIdle")
	requireCheckoutReclaimed(t, endedForGoodPath, "clean ended-for-good checkout reclaimed without includeIdle")
	requireCheckoutOnDisk(t, resumablePath, "idle resumable checkout kept without includeIdle")
	for _, id := range []string{"sess-ended", "sess-ended-for-good"} {
		if _, err := git(f.repo, "rev-parse", "--verify", absentRefName(id)); err != nil {
			t.Fatalf("%s did not get its absent ref: %v", id, err)
		}
		if _, err := git(f.repo, "rev-parse", "--verify", "--quiet", baseRefName(id)); err != nil {
			t.Fatalf("%s base ref was dropped after reclamation: %v", id, err)
		}
	}
	waitForAsyncWorktreeDeletes()
}

func TestWorktreeReclaimOnDemandSkipsOccupiedEndedCheckout(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fixture uses a Unix sleeper")
	}
	f := newResumableFixture(t)
	path := f.checkout(t, "sess-occupied")
	f.set(func() { f.answers["sess-occupied"] = "ended" })
	cmd := exec.Command("sleep", "30")
	cmd.Dir = path
	f.startProcess(t, cmd)

	result := reclaimWorktreesOnDemand(f.transport, f.pool, &worktreeSweeper{}, &checkoutStorage{}, WorktreeReclaimCommand{})

	if result.ReclaimedCount != 0 || result.SkippedCount != 1 || result.Skipped[0].Reason != "occupied" {
		t.Fatalf("occupied result: %+v", result)
	}
	requireCheckoutOnDisk(t, path, "an occupied ended checkout is never torn down")
}

func TestWorktreeReclaimOnDemandFencesConcurrentTurn(t *testing.T) {
	startedDelete, unblockDelete := blockAsyncDeletes(t, nil)
	f := newResumableFixture(t)
	const id = "sess-concurrent-turn"
	path := f.checkout(t, id)
	job := &ClaimedSession{
		SessionID: id,
		Branch:    "orbit/" + id,
		WT:        &Worktree{Path: path, Branch: "orbit/" + id, RepoDir: f.repo, Session: id},
	}
	if _, added := f.pool.register(job, func() {}, false); !added {
		t.Fatal("register the cold supervisor")
	}

	inMove := make(chan struct{})
	allowMove := make(chan struct{})
	var moveOnce sync.Once
	unblockMove := func() { moveOnce.Do(func() { close(allowMove) }) }
	previousMove := moveCheckoutAsideFn
	moveCheckoutAsideFn = func(src, dst string) error {
		close(inMove)
		<-allowMove
		return previousMove(src, dst)
	}
	t.Cleanup(func() {
		unblockMove()
		moveCheckoutAsideFn = previousMove
	})
	result := make(chan WorktreeReclaimResult, 1)
	go func() {
		result <- reclaimWorktreesOnDemand(f.transport, f.pool, &worktreeSweeper{}, &checkoutStorage{}, WorktreeReclaimCommand{IncludeIdle: true})
	}()
	select {
	case <-inMove:
	case <-time.After(30 * time.Second):
		t.Fatal("reclaim never reached the atomic rename")
	}

	holdResult := make(chan func(), 1)
	go func() { holdResult <- f.pool.holdCheckout(id) }()
	select {
	case release := <-holdResult:
		release()
		t.Fatal("the incoming turn acquired the checkout while its rename was fenced")
	case <-time.After(100 * time.Millisecond):
	}
	unblockMove()
	var report WorktreeReclaimResult
	select {
	case report = <-result:
	case <-time.After(30 * time.Second):
		t.Fatal("reclaim did not finish after the atomic rename")
	}
	if report.ReclaimedCount != 1 {
		t.Fatalf("reclaim result: %+v", report)
	}

	var releaseHold func()
	select {
	case releaseHold = <-holdResult:
	case <-time.After(10 * time.Second):
		t.Fatal("the incoming turn stayed blocked after reclamation")
	}
	claim := &ClaimedSession{SessionID: id, Branch: "orbit/" + id}
	restoreAbsentCheckout(f.pool, claim)
	if claim.SourceRefusal != nil {
		t.Fatalf("restore refused: %+v", claim.SourceRefusal)
	}
	releaseHold()
	if worktreeState(path) != ValidWorktree {
		t.Fatalf("the turn did not receive a complete restored worktree: %s", worktreeState(path))
	}
	if got := readFile(t, filepath.Join(path, id+".txt")); got != "work by "+id+"\n" {
		t.Fatalf("restored checkout content = %q", got)
	}
	aside := awaitPath(t, startedDelete, "old checkout's asynchronous deletion")
	if aside == path {
		t.Fatal("the asynchronous delete is removing the live checkout path")
	}
	unblockDelete()
	waitForAsyncWorktreeDeletes()
	requireCheckoutOnDisk(t, path, "restored checkout survives deletion of the old rename-aside")
}
