//go:build linux || windows

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorktreeStateParentGitAncestorSafety(t *testing.T) {
	parentRepo := initRepo(t)

	missing := filepath.Join(parentRepo, "does-not-exist")
	if got := worktreeState(missing); got != Absent {
		t.Fatalf("worktreeState(missing) = %v, want Absent", got)
	}

	plainDir := filepath.Join(parentRepo, "plain-subdir")
	if err := os.MkdirAll(plainDir, 0o755); err != nil {
		t.Fatal(err)
	}
	// Sanity check: naive isGitRepo walks up to parentRepo/.git and says true.
	if !isGitRepo(plainDir) {
		t.Fatal("test precondition: expected isGitRepo to walk up to parent repo")
	}
	if got := worktreeState(plainDir); got != NonGitResidue {
		t.Fatalf("worktreeState(plainDir under parent git repo) = %v, want NonGitResidue", got)
	}

	emptyGitDir := filepath.Join(parentRepo, "empty-dot-git-dir")
	if err := os.MkdirAll(filepath.Join(emptyGitDir, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := worktreeState(emptyGitDir); got != NonGitResidue {
		t.Fatalf("worktreeState(empty .git dir under parent git repo) = %v, want NonGitResidue", got)
	}

	danglingGitFile := filepath.Join(parentRepo, "dangling-dot-git-file")
	writeUnder(t, danglingGitFile, ".git", "gitdir: /nonexistent/worktree/admin/dir\n")
	if got := worktreeState(danglingGitFile); got != NonGitResidue {
		t.Fatalf("worktreeState(dangling .git file) = %v, want NonGitResidue", got)
	}

	regularFile := filepath.Join(parentRepo, "not-a-dir")
	if err := os.WriteFile(regularFile, []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := worktreeState(regularFile); got != NonGitResidue {
		t.Fatalf("worktreeState(regular file) = %v, want NonGitResidue", got)
	}

	nestedWT := filepath.Join(parentRepo, "real-linked-wt")
	otherRepo := initRepo(t)
	mustGit(t, otherRepo, "worktree", "add", "-b", "orbit/nested-real", nestedWT, "HEAD")
	if got := worktreeState(nestedWT); got != ValidWorktree {
		t.Fatalf("worktreeState(real linked worktree inside parent repo) = %v, want ValidWorktree", got)
	}

	// End-to-end: when ORBIT_HOME itself sits inside an enclosing git repository,
	// setupWorktree must not mistake a plain non-git residue dir for a valid checkout.
	t.Setenv("ORBIT_HOME", filepath.Join(parentRepo, ".orbit-nested"))
	wtPath := filepath.Join(worktreesDir(), "sess-nested")
	writeUnder(t, wtPath, "left/inside.txt", "nested\n")
	job := &ClaimedSession{SessionID: "sess-nested", Branch: "orbit/sess-nested"}
	execDir := setupWorktree(job, otherRepo)
	if execDir != wtPath || job.SourceRefusal != nil || worktreeState(wtPath) != ValidWorktree {
		t.Fatalf("execDir=%q refusal=%+v state=%v", execDir, job.SourceRefusal, worktreeState(wtPath))
	}
	if got := mustGit(t, wtPath, "symbolic-ref", "--short", "HEAD"); got != "orbit/sess-nested" {
		t.Fatalf("HEAD = %q, want orbit/sess-nested", got)
	}
	if matches, _ := filepath.Glob(filepath.Join(worktreesDir(), retiredCheckoutPrefix+"sess-nested-*")); len(matches) != 1 {
		t.Fatalf("expected residue inside parent git repo to be quarantined, got %v", matches)
	}
}

func TestColdBootAtRestDefersNonGitResidueWithoutPoisoningSupervisor(t *testing.T) {
	for _, pinned := range []bool{false, true} {
		name := "ordinary"
		if pinned {
			name = "pinned"
		}
		t.Run(name+"/wake-restores-after-quarantine", func(t *testing.T) {
			f := newResumableFixture(t)
			path := f.checkout(t, "sess-cold-res")
			base := mustGit(t, f.repo, "rev-parse", baseRefName("sess-cold-res"))
			removeThroughGit(t, f, path)
			writeUnder(t, path, "left/behind.txt", "keep-me\n")

			cold := &ClaimedSession{SessionID: "sess-cold-res", Branch: "orbit/sess-cold-res"}
			if pinned {
				cold.Source = &SessionSource{State: sourceStatePinned, BaseSha: base}
			}
			execDir := f.pool.setupSupervisorCheckout(cold, f.repo, false)
			if execDir != path || cold.WT == nil || cold.SourceRefusal != nil || cold.IsolationStatus != isoWorktree {
				t.Fatalf("cold boot poisoned or misconfigured supervisor: execDir=%q wt=%+v refusal=%+v iso=%q",
					execDir, cold.WT, cold.SourceRefusal, cold.IsolationStatus)
			}
			if worktreeState(path) != NonGitResidue {
				t.Fatalf("cold boot must leave NonGitResidue untouched at rest, got state %v", worktreeState(path))
			}
			if _, err := git(f.repo, "rev-parse", "--verify", "--quiet", absentRefName("sess-cold-res")); err != nil {
				t.Fatalf("cold boot must record absentRefName: %v", err)
			}
			// settleSessionCheckout must not touch NonGitResidue at rest.
			settleSessionCheckout(cold, execDir)

			if _, added := f.pool.register(cold, func() {}, false); !added {
				t.Fatal("register cold supervisor")
			}

			// Active claim wakes the cold supervisor: quarantines residue and restores cleanly.
			claim := &ClaimedSession{SessionID: "sess-cold-res", Branch: "orbit/sess-cold-res"}
			restoreAbsentCheckout(f.pool, claim)
			if _, ok := f.pool.activatePrepared(claim, nil); !ok {
				t.Fatal("activatePrepared must reuse cold supervisor")
			}
			if claim.SourceRefusal != nil || worktreeState(path) != ValidWorktree {
				t.Fatalf("active claim failed after cold deferral: refusal=%+v state=%v", claim.SourceRefusal, worktreeState(path))
			}
			if got := mustGit(t, path, "symbolic-ref", "--short", "HEAD"); got != "orbit/sess-cold-res" {
				t.Fatalf("HEAD = %q, want orbit/sess-cold-res", got)
			}
			if _, err := os.Stat(filepath.Join(path, "left/behind.txt")); !os.IsNotExist(err) {
				t.Fatalf("restored checkout must not contain quarantined residue: %v", err)
			}
			matches, err := filepath.Glob(filepath.Join(worktreesDir(), retiredCheckoutPrefix+"sess-cold-res-*"))
			if err != nil || len(matches) != 1 {
				t.Fatalf("expected quarantined _retired-sess-cold-res-*, got %v (err %v)", matches, err)
			}
			if data, err := os.ReadFile(filepath.Join(matches[0], "left/behind.txt")); err != nil || string(data) != "keep-me\n" {
				t.Fatalf("quarantined data = %q (err %v), want keep-me\\n", string(data), err)
			}
		})

		t.Run(name+"/end-at-rest-produces-no-spurious-capture-error", func(t *testing.T) {
			parentRepo := initRepo(t)
			f := newResumableFixture(t)
			// Pin ORBIT_HOME inside parentRepo so finalizeWorktree is also tested against parent-.git leakage.
			t.Setenv("ORBIT_HOME", filepath.Join(parentRepo, ".orbit-home"))
			path := f.checkout(t, "sess-cold-end")
			base := mustGit(t, f.repo, "rev-parse", baseRefName("sess-cold-end"))
			removeThroughGit(t, f, path)
			writeUnder(t, path, "node_modules/pkg/index.js", "1\n")

			cold := &ClaimedSession{SessionID: "sess-cold-end", Branch: "orbit/sess-cold-end"}
			if pinned {
				cold.Source = &SessionSource{State: sourceStatePinned, BaseSha: base}
			}
			if execDir := f.pool.setupSupervisorCheckout(cold, f.repo, false); execDir != path || cold.SourceRefusal != nil {
				t.Fatalf("setupSupervisorCheckout failed: execDir=%q refusal=%+v", execDir, cold.SourceRefusal)
			}

			var req RunFinalizeRequest
			finalizeWorktreeReport(&req, "sess-cold-end", cold.WT, stCancelled)
			if req.CaptureError != "" {
				t.Fatalf("ending a cold session with NonGitResidue and absentRef must not produce CaptureError, got %q", req.CaptureError)
			}
			if len(req.ChangedFiles) != 1 || req.ChangedFiles[0].Path != "sess-cold-end.txt" {
				t.Fatalf("expected branch diff to be reported, got %+v", req.ChangedFiles)
			}
			if req.WorktreeBranch != "" {
				t.Fatalf("finalizeWorktreeReport must not read parent repo branch for NonGitResidue, got %q", req.WorktreeBranch)
			}
		})
	}
}

func TestFinalizeWorktreeRefusesNonGitResidueWithoutAbsentRefAndNeverTouchesParentRepo(t *testing.T) {
	parentRepo := initRepo(t)
	parentBefore := mustGit(t, parentRepo, "rev-parse", "HEAD")
	f := newResumableFixture(t)
	t.Setenv("ORBIT_HOME", filepath.Join(parentRepo, ".orbit-home"))
	path := f.checkout(t, "sess-unmarked-residue")
	base := mustGit(t, f.repo, "rev-parse", baseRefName("sess-unmarked-residue"))
	removeThroughGit(t, f, path)
	writeUnder(t, path, "untracked.txt", "dirty\n")

	wt := &Worktree{Path: path, Branch: "orbit/sess-unmarked-residue", BaseSha: base, RepoDir: f.repo, Session: "sess-unmarked-residue"}
	_, _, err := finalizeWorktree(wt, false)
	if err == nil {
		t.Fatal("expected finalizeWorktree to fail when NonGitResidue has no absentRefName")
	}
	if parentAfter := mustGit(t, parentRepo, "rev-parse", "HEAD"); parentAfter != parentBefore {
		t.Fatalf("finalizeWorktree mutated enclosing parent repo: before %s, after %s", parentBefore, parentAfter)
	}
}

func TestRestoreAbsentCheckoutClearsPriorSourceRefusalOnRetry(t *testing.T) {
	f := newResumableFixture(t)
	path := f.checkout(t, "sess-retry-refusal")
	removeThroughGit(t, f, path)
	cold := &ClaimedSession{SessionID: "sess-retry-refusal", Branch: "orbit/sess-retry-refusal"}
	if execDir := f.pool.setupSupervisorCheckout(cold, f.repo, false); execDir != path {
		t.Fatalf("setupSupervisorCheckout: execDir=%q refusal=%+v", execDir, cold.SourceRefusal)
	}
	if _, added := f.pool.register(cold, func() {}, false); !added {
		t.Fatal("register cold supervisor")
	}

	// First attempt fails because the branch is checked out in f.repo, latching SourceRefusal.
	mustGit(t, f.repo, "checkout", "-q", "orbit/sess-retry-refusal")
	claim1 := &ClaimedSession{SessionID: "sess-retry-refusal", Branch: "orbit/sess-retry-refusal"}
	restoreAbsentCheckout(f.pool, claim1)
	if _, ok := f.pool.activatePrepared(claim1, nil); !ok {
		t.Fatal("activatePrepared first claim")
	}
	if claim1.SourceRefusal == nil || claim1.SourceRefusal.Code != sourceRefusalCheckoutFailed {
		t.Fatalf("expected CHECKOUT_FAILED on first attempt, got %+v", claim1.SourceRefusal)
	}

	// Free the branch and retry: restore must succeed AND clear the latched SourceRefusal on the supervisor.
	defaultBranch := mustGit(t, f.repo, "for-each-ref", "--format=%(refname:short)", "refs/heads/")
	for _, b := range strings.Split(defaultBranch, "\n") {
		b = strings.TrimSpace(b)
		if b != "" && !strings.HasPrefix(b, "orbit/") {
			mustGit(t, f.repo, "checkout", "-q", b)
			break
		}
	}
	claim2 := &ClaimedSession{SessionID: "sess-retry-refusal", Branch: "orbit/sess-retry-refusal"}
	restoreAbsentCheckout(f.pool, claim2)
	if _, ok := f.pool.activatePrepared(claim2, nil); !ok {
		t.Fatal("activatePrepared second claim")
	}
	if claim2.SourceRefusal != nil {
		t.Fatalf("prior SourceRefusal stuck on supervisor after successful restore: %+v", claim2.SourceRefusal)
	}
	if worktreeState(path) != ValidWorktree {
		t.Fatalf("expected ValidWorktree after retry, got %v", worktreeState(path))
	}
	if got := mustGit(t, path, "symbolic-ref", "--short", "HEAD"); got != "orbit/sess-retry-refusal" {
		t.Fatalf("HEAD = %q, want orbit/sess-retry-refusal", got)
	}
}

func TestTwoTierResidueMoveAsideSymlinkSafetyAndCandidateSetup(t *testing.T) {
	t.Run("symlink named node_modules is quarantined without following target", func(t *testing.T) {
		f := newResumableFixture(t)
		outside := t.TempDir()
		outsideFile := writeUnder(t, outside, "precious.txt", "do-not-delete\n")
		wtPath := filepath.Join(worktreesDir(), "sess-symlink")
		if err := os.MkdirAll(wtPath, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outside, filepath.Join(wtPath, "node_modules")); err != nil {
			t.Fatal(err)
		}

		job := &ClaimedSession{SessionID: "sess-symlink", Branch: "orbit/sess-symlink"}
		execDir := setupWorktree(job, f.repo)
		waitForAsyncWorktreeDeletes()
		if execDir != wtPath || job.SourceRefusal != nil || worktreeState(wtPath) != ValidWorktree {
			t.Fatalf("execDir=%q refusal=%+v state=%v", execDir, job.SourceRefusal, worktreeState(wtPath))
		}
		// Outside target must be completely intact and residue quarantined under _retired-*.
		if data, err := os.ReadFile(outsideFile); err != nil || string(data) != "do-not-delete\n" {
			t.Fatalf("symlink target modified or deleted: %q (err %v)", string(data), err)
		}
		if matches, _ := filepath.Glob(filepath.Join(worktreesDir(), retiredCheckoutPrefix+"sess-symlink-*")); len(matches) != 1 {
			t.Fatalf("expected symlink residue quarantined under _retired-*, got %v", matches)
		}
	})

	t.Run("candidate commit worktree moves aside disposable residue and restores cleanly", func(t *testing.T) {
		started, unblock := blockAsyncDeletes(t, nil)
		f := newResumableFixture(t)
		pin := mustGit(t, f.repo, "rev-parse", "HEAD")
		wtPath := filepath.Join(worktreesDir(), "sess-cand-res")
		writeUnder(t, wtPath, "node_modules/pkg/a.js", "1\n")

		job := &ClaimedSession{
			SessionID: "sess-cand-res",
			Source: &SessionSource{
				Kind:        sourceKindCandidateCommit,
				State:       sourceStatePinned,
				BaseSha:     pin,
				RevisionSha: pin,
				Ref:         candidateHoldingRefPrefix + "cand-1",
			},
		}
		execDir := setupWorktree(job, f.repo)
		aside := awaitPath(t, started, "candidate disposable residue async delete")
		if execDir != wtPath || job.SourceRefusal != nil || job.Detached == nil || worktreeState(wtPath) != ValidWorktree {
			t.Fatalf("execDir=%q refusal=%+v detached=%v state=%v", execDir, job.SourceRefusal, job.Detached, worktreeState(wtPath))
		}
		if !strings.HasPrefix(filepath.Base(aside), reclaimingCheckoutPrefix+"sess-cand-res-") {
			t.Fatalf("expected _reclaiming-sess-cand-res-*, got %s", aside)
		}
		unblock()
		waitForAsyncWorktreeDeletes()
	})
}
