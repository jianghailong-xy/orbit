package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func setTreeTime(t *testing.T, path string, when time.Time) {
	t.Helper()
	err := filepath.Walk(path, func(p string, _ os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		return os.Chtimes(p, when, when)
	})
	if err != nil {
		t.Fatalf("chtimes %s: %v", path, err)
	}
	if err := os.Chtimes(path, when, when); err != nil {
		t.Fatalf("chtimes root %s: %v", path, err)
	}
}

func TestSweepReclaimsDetachedRemovableCheckoutOnRoomyDiskWithoutEatingBranchSlots(t *testing.T) {
	f := newGCFixture(t)
	branchWT := f.checkout(t, "sess-branch")
	detached := filepath.Join(worktreesDir(), "sess-detached")
	mustGit(t, f.repo, "worktree", "add", "-q", "--detach", detached, "HEAD")
	openDetached := filepath.Join(worktreesDir(), "sess-detached-open")
	mustGit(t, f.repo, "worktree", "add", "-q", "--detach", openDetached, "HEAD")
	f.resumable["sess-detached-open"] = true

	gcWorktrees(f.transport, poolSupervising(), roomyDisk())

	requireCheckoutReclaimed(t, detached, "a detached removable checkout should go even on a roomy disk")
	requireCheckoutOnDisk(t, branchWT, "a branch checkout under the retention cap stays on a roomy disk")
	requireCheckoutOnDisk(t, openDetached, "an open detached checkout stays")
}

func TestGCEndedRunsPrunesOnlyOldConfirmedRemovableRunDirs(t *testing.T) {
	f := newGCFixture(t)
	now := time.Now()
	oldTime := now.Add(-endedRunRetention - time.Hour)
	recentTime := now.Add(-time.Hour)

	const (
		oldEnded    = "11111111-1111-4111-8111-111111111111"
		recentEnded = "22222222-2222-4222-8222-222222222222"
		oldOpen     = "33333333-3333-4333-8333-333333333333"
		oldLive     = "44444444-4444-4444-8444-444444444444"
	)
	for _, tc := range []struct {
		id   string
		when time.Time
	}{
		{oldEnded, oldTime},
		{recentEnded, recentTime},
		{oldOpen, oldTime},
		{oldLive, oldTime},
	} {
		dir := runDir(tc.id)
		if err := os.MkdirAll(filepath.Join(dir, "antigravity"), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "meta.json"), []byte("{}"), 0o600); err != nil {
			t.Fatal(err)
		}
		setTreeTime(t, dir, tc.when)
	}
	f.resumable[oldOpen] = true
	exists := func(p string) bool { _, err := os.Stat(p); return err == nil }

	// Fail closed when control plane is unreachable.
	f.unavailable = true
	gcEndedRuns(f.transport, poolSupervising(oldLive), now)
	if !exists(runDir(oldEnded)) {
		t.Fatal("failed query removed an ended run dir")
	}

	f.unavailable = false
	gcEndedRuns(f.transport, poolSupervising(oldLive), now)
	if exists(runDir(oldEnded)) {
		t.Fatal("old ended run dir should have been pruned")
	}
	if !exists(runDir(recentEnded)) {
		t.Fatal("recent ended run dir should have been kept")
	}
	if !exists(runDir(oldOpen)) {
		t.Fatal("old open session run dir should have been kept")
	}
	if !exists(runDir(oldLive)) {
		t.Fatal("old live session run dir should have been kept")
	}
}

func TestGCClaudeAccountProjectsPrunesOnlyOldEndedWorktreeProjects(t *testing.T) {
	f := newGCFixture(t)
	now := time.Now()
	oldTime := now.Add(-endedRunRetention - time.Hour)
	recentTime := now.Add(-time.Hour)

	absWorktrees, err := filepath.Abs(worktreesDir())
	if err != nil {
		t.Fatal(err)
	}
	prefix := claudeProjectSlug(absWorktrees) + "-"

	const (
		oldEnded    = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
		recentEnded = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
		oldOpen     = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
		oldLive     = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
	)
	slotDir := filepath.Join(machineHome(), claudeAccountKind.dirName, "slot01")
	projRoot := filepath.Join(slotDir, "projects")
	if err := os.MkdirAll(projRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	credsPath := filepath.Join(slotDir, ".credentials.json")
	if err := os.WriteFile(credsPath, []byte(`{"token":"keep"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	mkProj := func(name string, when time.Time) string {
		p := filepath.Join(projRoot, name)
		if err := os.MkdirAll(p, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(p, "transcript.jsonl"), []byte("{}\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		setTreeTime(t, p, when)
		return p
	}

	pOldEnded := mkProj(prefix+oldEnded, oldTime)
	pOldEndedSub := mkProj(prefix+oldEnded+"-src-web", oldTime)
	pRecentEnded := mkProj(prefix+recentEnded, recentTime)
	pOldOpen := mkProj(prefix+oldOpen, oldTime)
	pOldLive := mkProj(prefix+oldLive, oldTime)
	pNonWorktree := mkProj("-root-orbit", oldTime)
	f.resumable[oldOpen] = true

	exists := func(p string) bool { _, err := os.Stat(p); return err == nil }

	f.unavailable = true
	gcClaudeAccountProjects(f.transport, poolSupervising(oldLive), now)
	if !exists(pOldEnded) {
		t.Fatal("failed query removed Claude project dir")
	}

	f.unavailable = false
	gcClaudeAccountProjects(f.transport, poolSupervising(oldLive), now)
	if exists(pOldEnded) || exists(pOldEndedSub) {
		t.Fatal("old ended worktree Claude project dirs should have been pruned")
	}
	if !exists(pRecentEnded) {
		t.Fatal("recent ended Claude project dir should have been kept")
	}
	if !exists(pOldOpen) {
		t.Fatal("open session Claude project dir should have been kept")
	}
	if !exists(pOldLive) {
		t.Fatal("live session Claude project dir should have been kept")
	}
	if !exists(pNonWorktree) {
		t.Fatal("non-worktree Claude project dir should never be touched")
	}
	if !exists(credsPath) {
		t.Fatal("account credentials should never be touched")
	}
}
