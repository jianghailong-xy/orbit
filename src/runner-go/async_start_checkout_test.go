package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func initCheckoutTestRepo(t *testing.T, files map[string]string) (string, string) {
	t.Helper()
	repo := t.TempDir()
	mustGit(t, repo, "init", "-b", "main")
	mustGit(t, repo, "config", "user.email", "test@orbit.local")
	mustGit(t, repo, "config", "user.name", "Test")
	for rel, content := range files {
		p := filepath.Join(repo, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mustGit(t, repo, "add", "-A")
	mustGit(t, repo, "commit", "-m", "initial")
	sha := mustGit(t, repo, "rev-parse", "HEAD")
	return repo, sha
}

func TestPopulateByCloningCtxAbortsOnCancel(t *testing.T) {
	repo, sha := initCheckoutTestRepo(t, map[string]string{
		"a.txt": "a\n",
		"b.txt": "b\n",
		"c.txt": "c\n",
		"d.txt": "d\n",
	})
	wt := filepath.Join(t.TempDir(), "wt")
	mustGit(t, repo, "worktree", "add", "--no-checkout", "--detach", wt, sha)

	ctx, cancel := context.WithCancel(context.Background())
	var cloned atomic.Int32
	recordClones(t, func(src, dst string, perm os.FileMode) error {
		if err := copyAsAClone(src, dst, perm); err != nil {
			return err
		}
		if cloned.Add(1) == 1 {
			cancel()
		}
		return nil
	})

	n, err := populateByCloningCtx(ctx, repo, wt)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("populateByCloningCtx err = %v, want context.Canceled", err)
	}
	if n != 1 {
		t.Fatalf("cloned %d files before stopping, want 1", n)
	}
}

func TestAddSessionCheckoutCtxRemovesPartialOnCancelWithoutPlainFallback(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	repo, sha := initCheckoutTestRepo(t, map[string]string{
		"a.txt": "a\n",
		"b.txt": "b\n",
		"c.txt": "c\n",
	})
	if err := os.MkdirAll(worktreesDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	wt := filepath.Join(worktreesDir(), "sess-cancel-clone")

	ctx, cancel := context.WithCancel(context.Background())
	var nonProbeClones atomic.Int32
	recordClones(t, func(src, dst string, perm os.FileMode) error {
		if err := copyAsAClone(src, dst, perm); err != nil {
			return err
		}
		if filepath.Dir(dst) == wt && nonProbeClones.Add(1) == 1 {
			cancel()
		}
		return nil
	})

	cloned, err := addSessionCheckoutCtx(ctx, "sess-cancel-clone", repo, wt, sha, "-b", "orbit/sess-cancel-clone", wt, sha)
	if cloned {
		t.Fatal("cancelled checkout reported cloned=true")
	}
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("addSessionCheckoutCtx err = %v, want context.Canceled", err)
	}
	if _, statErr := os.Stat(wt); !os.IsNotExist(statErr) {
		t.Fatalf("partial checkout %s still exists after cancellation (err=%v)", wt, statErr)
	}
}

func TestAddIntegrationWorktreeUsesCloningAndAbortsOnCancel(t *testing.T) {
	repo, sha := initCheckoutTestRepo(t, map[string]string{
		".orbit/checkout-exclude": "docs/mocks/\n",
		"docs/mocks/board.html":   "<html>mock</html>\n",
		"src/app.go":              "package app\n",
		"README.md":               "hello\n",
	})

	rec := useFakeClones(t)
	scratch := filepath.Join(t.TempDir(), "_integrate-job-1")
	if err := addIntegrationWorktree(context.Background(), repo, scratch, sha); err != nil {
		t.Fatalf("addIntegrationWorktree failed: %v", err)
	}
	// Integration checkouts must stay full (never sparse), even when .orbit/checkout-exclude exists.
	if got := readFile(t, filepath.Join(scratch, "docs/mocks/board.html")); got != "<html>mock</html>\n" {
		t.Fatalf("docs/mocks/board.html = %q, want full checkout", got)
	}
	if status := mustGit(t, scratch, "status", "--porcelain"); status != "" {
		t.Fatalf("integration worktree dirty: %q", status)
	}
	rec.mu.Lock()
	clonedCount := len(rec.made)
	rec.mu.Unlock()
	if clonedCount < 4 {
		t.Fatalf("expected cloneFile to populate the 4 tracked files, got %d", clonedCount)
	}

	// Mid-clone cancellation removes the partial scratch directory and returns context.Canceled.
	ctx, cancel := context.WithCancel(context.Background())
	scratch2 := filepath.Join(t.TempDir(), "_integrate-job-2")
	var cloned atomic.Int32
	recordClones(t, func(src, dst string, perm os.FileMode) error {
		if err := copyAsAClone(src, dst, perm); err != nil {
			return err
		}
		if filepath.HasPrefix(dst, scratch2) && cloned.Add(1) == 1 {
			cancel()
		}
		return nil
	})
	err := addIntegrationWorktree(ctx, repo, scratch2, sha)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled addIntegrationWorktree err = %v, want context.Canceled", err)
	}
	if _, statErr := os.Stat(scratch2); !os.IsNotExist(statErr) {
		t.Fatalf("partial integration worktree %s still exists after cancel", scratch2)
	}
}

func TestSessionPoolStartingOccupancyCancelAndTakeover(t *testing.T) {
	pool := newSessionPool(2)
	if pool.canStartSynchronously("sess-new") {
		t.Fatal("new session without supervisor must not report canStartSynchronously")
	}

	startCtx, startCancel := context.WithCancel(context.Background())
	finish := pool.beginStarting("sess-new", true, startCancel)

	if idle, _ := pool.admissionOccupancy(); idle != 1 {
		t.Fatalf("idle capacity with 1 active starting session = %d, want 1", idle)
	}
	if pool.count() != 1 {
		t.Fatalf("pool.count() = %d, want 1", pool.count())
	}
	if !pool.ids()["sess-new"] {
		t.Fatal("starting session missing from pool.ids()")
	}
	if !pool.reclaimStates()["sess-new"] {
		t.Fatal("active starting session missing from pool.reclaimStates()")
	}
	if snap, _ := pool.heartbeatSnapshot(); !snap["sess-new"].reclaiming {
		t.Fatal("starting session not marked reclaiming in heartbeatSnapshot()")
	}
	if pool.idleForTmpSweep() {
		t.Fatal("idleForTmpSweep returned true while a session is starting")
	}

	// Self-call inside the starting goroutine (job.startCtx != nil) must not deadlock on its own starting entry.
	selfEnd, err := prepareLocalSupervisorTakeover(context.Background(), pool, &ClaimedSession{
		SessionID:  "sess-new",
		LeaseOwner: "owner-1",
		startCtx:   startCtx,
	}, "owner-1")
	if err != nil {
		t.Fatalf("self prepareLocalSupervisorTakeover failed: %v", err)
	}
	selfEnd()

	// A takeover from a different lease owner cancels the in-progress start and waits for finish().
	takeoverDone := make(chan error, 1)
	go func() {
		end, err := prepareLocalSupervisorTakeover(context.Background(), pool, &ClaimedSession{
			SessionID:  "sess-new",
			LeaseOwner: "owner-other",
		}, "owner-1")
		if err == nil {
			end()
		}
		takeoverDone <- err
	}()

	select {
	case <-startCtx.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("takeover from different lease owner did not cancel starting context")
	}
	select {
	case err := <-takeoverDone:
		t.Fatalf("takeover returned before starting finished (err=%v)", err)
	case <-time.After(50 * time.Millisecond):
	}

	finish()
	select {
	case err := <-takeoverDone:
		if err != nil {
			t.Fatalf("takeover returned error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("takeover did not resume after starting finished")
	}
	if idle, _ := pool.admissionOccupancy(); idle != 2 {
		t.Fatalf("idle capacity after finish = %d, want 2", idle)
	}
	if pool.count() != 0 {
		t.Fatalf("pool.count() after finish = %d, want 0", pool.count())
	}

	// Registered supervisor with existing checkout can start synchronously; absent checkout cannot.
	wtDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(wtDir, ".git"), []byte("gitdir: /tmp/x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	pool.register(&ClaimedSession{SessionID: "sess-warm", WT: &Worktree{Path: wtDir}}, func() {}, false)
	if !pool.canStartSynchronously("sess-warm") {
		t.Fatal("registered supervisor with checkout on disk should start synchronously")
	}
	if err := os.Remove(filepath.Join(wtDir, ".git")); err != nil {
		t.Fatal(err)
	}
	if pool.canStartSynchronously("sess-warm") {
		t.Fatal("registered supervisor with absent checkout must not start synchronously on claim loop")
	}
}
