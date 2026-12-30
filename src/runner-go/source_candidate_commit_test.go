package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestSourceCandidateCommitResolvesAndChecksOutDetached verifies CANDIDATE_COMMIT source resolution
// and isolated detached worktree checkout (agent-first-landing.md §10.2).
func TestSourceCandidateCommitResolvesAndChecksOutDetached(t *testing.T) {
	origin := t.TempDir()
	mustGit(t, origin, "init", "--bare", "-b", "main")
	author := t.TempDir()
	mustGit(t, author, "clone", origin, ".")
	mustGit(t, author, "config", "user.email", "test@orbit.local")
	mustGit(t, author, "config", "user.name", "Test")
	if err := os.WriteFile(filepath.Join(author, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, author, "add", ".")
	mustGit(t, author, "commit", "-m", "initial")
	mustGit(t, author, "push", "-u", "origin", "main")

	// Prepare a candidate commit pushed ONLY to refs/heads/orbit/candidate/cand-1.
	mustGit(t, author, "checkout", "-b", "cand-work")
	if err := os.WriteFile(filepath.Join(author, "feature.txt"), []byte("candidate\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, author, "add", ".")
	mustGit(t, author, "commit", "-m", "candidate commit")
	candSha := strings.ToLower(strings.TrimSpace(mustGit(t, author, "rev-parse", "HEAD")))
	holdingRef := "refs/heads/orbit/candidate/cand-1"
	mustGit(t, author, "push", "origin", candSha+":"+holdingRef)

	// Separate runner clone (does NOT yet have candSha locally).
	runnerRepo := t.TempDir()
	mustGit(t, runnerRepo, "clone", origin, ".")
	mainBefore := strings.TrimSpace(mustGit(t, runnerRepo, "rev-parse", "HEAD"))
	t.Setenv("ORBIT_HOME", t.TempDir())

	job := &ClaimedSession{
		SessionID: "sess-cand-1",
		OpenedBy:  openedByPolicyGate,
		WorkDir:   runnerRepo,
		Source: &SessionSource{
			State:        sourceStateSelected,
			Kind:         sourceKindCandidateCommit,
			Ref:          holdingRef,
			RevisionSha:  candSha,
			RefAuthority: refAuthorityRemote,
			RemoteName:   "origin",
		},
	}

	gotSha, refusal := resolveSourceSha(job)
	if refusal != nil {
		t.Fatalf("resolveSourceSha refused: %+v", refusal)
	}
	if gotSha != candSha {
		t.Fatalf("resolveSourceSha = %s, want %s", gotSha, candSha)
	}

	// Simulate server freeze -> PINNED, then create isolated detached worktree without a branch.
	job.Source.State = sourceStatePinned
	job.Source.BaseSha = candSha
	execDir := setupWorktree(job, runnerRepo)
	if execDir == "" || job.SourceRefusal != nil {
		t.Fatalf("setupWorktree failed: execDir=%q refusal=%+v", execDir, job.SourceRefusal)
	}
	if job.Detached == nil || job.WT != nil {
		t.Fatalf("expected isolated detached worktree (Detached!=nil, WT==nil), got Detached=%+v WT=%+v", job.Detached, job.WT)
	}
	if got := strings.ToLower(strings.TrimSpace(mustGit(t, execDir, "rev-parse", "HEAD"))); got != candSha {
		t.Fatalf("detached worktree HEAD = %s, want %s", got, candSha)
	}
	if _, err := git(execDir, "symbolic-ref", "--quiet", "HEAD"); err == nil {
		t.Fatal("candidate worktree is on a branch; expected detached HEAD")
	}
	// Shared checkout HEAD must remain completely untouched.
	if got := strings.TrimSpace(mustGit(t, runnerRepo, "rev-parse", "HEAD")); got != mainBefore {
		t.Fatalf("shared checkout HEAD moved from %s to %s", mainBefore, got)
	}
}

// TestSourceCandidateCommitRefusals verifies malformed SHA, mismatched holding ref tip, missing ref,
// and cross-runner lazy fetch when already PINNED.
func TestSourceCandidateCommitRefusals(t *testing.T) {
	origin := t.TempDir()
	mustGit(t, origin, "init", "--bare", "-b", "main")
	author := t.TempDir()
	mustGit(t, author, "clone", origin, ".")
	mustGit(t, author, "config", "user.email", "test@orbit.local")
	mustGit(t, author, "config", "user.name", "Test")
	if err := os.WriteFile(filepath.Join(author, "a.txt"), []byte("a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, author, "add", ".")
	mustGit(t, author, "commit", "-m", "init")
	mustGit(t, author, "push", "-u", "origin", "main")
	mainSha := strings.ToLower(strings.TrimSpace(mustGit(t, author, "rev-parse", "HEAD")))

	if err := os.WriteFile(filepath.Join(author, "b.txt"), []byte("b\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, author, "add", ".")
	mustGit(t, author, "commit", "-m", "cand")
	candSha := strings.ToLower(strings.TrimSpace(mustGit(t, author, "rev-parse", "HEAD")))
	holdingRef := "refs/heads/orbit/candidate/cand-2"
	mustGit(t, author, "push", "origin", candSha+":"+holdingRef)

	runnerRepo := t.TempDir()
	mustGit(t, runnerRepo, "clone", origin, ".")
	t.Setenv("ORBIT_HOME", t.TempDir())

	t.Run("non-40-hex SHA refused", func(t *testing.T) {
		job := &ClaimedSession{
			SessionID: "sess-bad-sha",
			WorkDir:   runnerRepo,
			Source: &SessionSource{
				State: sourceStateSelected, Kind: sourceKindCandidateCommit,
				Ref: holdingRef, RevisionSha: "not-a-sha", RefAuthority: refAuthorityRemote,
			},
		}
		_, ref := resolveSourceSha(job)
		if ref == nil || ref.Code != sourceRefusalShaUnavailable {
			t.Fatalf("refusal = %+v, want %s", ref, sourceRefusalShaUnavailable)
		}
	})

	t.Run("invalid holding ref prefix refused", func(t *testing.T) {
		job := &ClaimedSession{
			SessionID: "sess-bad-ref",
			WorkDir:   runnerRepo,
			Source: &SessionSource{
				State: sourceStateSelected, Kind: sourceKindCandidateCommit,
				Ref: "refs/heads/main", RevisionSha: candSha, RefAuthority: refAuthorityRemote,
			},
		}
		_, ref := resolveSourceSha(job)
		if ref == nil || ref.Code != sourceRefusalRefNotFound {
			t.Fatalf("refusal = %+v, want %s", ref, sourceRefusalRefNotFound)
		}
	})

	t.Run("missing holding ref refused", func(t *testing.T) {
		job := &ClaimedSession{
			SessionID: "sess-missing-ref",
			WorkDir:   runnerRepo,
			Source: &SessionSource{
				State: sourceStateSelected, Kind: sourceKindCandidateCommit,
				Ref: "refs/heads/orbit/candidate/does-not-exist", RevisionSha: candSha, RefAuthority: refAuthorityRemote,
			},
		}
		_, ref := resolveSourceSha(job)
		if ref == nil || ref.Code != sourceRefusalRefNotFound {
			t.Fatalf("refusal = %+v, want %s", ref, sourceRefusalRefNotFound)
		}
	})

	t.Run("holding ref SHA mismatch refused", func(t *testing.T) {
		job := &ClaimedSession{
			SessionID: "sess-mismatch",
			WorkDir:   runnerRepo,
			Source: &SessionSource{
				State: sourceStateSelected, Kind: sourceKindCandidateCommit,
				Ref: holdingRef, RevisionSha: mainSha, RefAuthority: refAuthorityRemote,
			},
		}
		_, ref := resolveSourceSha(job)
		if ref == nil || ref.Code != sourceRefusalShaUnavailable {
			t.Fatalf("refusal = %+v, want %s", ref, sourceRefusalShaUnavailable)
		}
	})

	t.Run("cross-runner already PINNED fetches holding ref lazily", func(t *testing.T) {
		freshClone := t.TempDir()
		mustGit(t, freshClone, "clone", origin, ".")
		job := &ClaimedSession{
			SessionID: "sess-cross-runner",
			OpenedBy:  openedByLandingVerifier,
			WorkDir:   freshClone,
			Source: &SessionSource{
				State: sourceStatePinned, Kind: sourceKindCandidateCommit,
				Ref: holdingRef, RevisionSha: candSha, BaseSha: candSha,
				RefAuthority: refAuthorityRemote, RemoteName: "origin",
			},
		}
		execDir := setupWorktree(job, freshClone)
		if execDir == "" || job.SourceRefusal != nil {
			t.Fatalf("cross-runner setupWorktree failed: execDir=%q refusal=%+v", execDir, job.SourceRefusal)
		}
		if got := strings.ToLower(strings.TrimSpace(mustGit(t, execDir, "rev-parse", "HEAD"))); got != candSha {
			t.Fatalf("HEAD = %s, want %s", got, candSha)
		}
	})
}

// TestCheckMutatedTreeEnforcesCleanCandidateCheckout verifies post-turn and finalize
// CHECK_MUTATED_TREE enforcement for POLICY_GATE and LANDING_VERIFIER sessions.
func TestCheckMutatedTreeEnforcesCleanCandidateCheckout(t *testing.T) {
	repo := t.TempDir()
	mustGit(t, repo, "init", "-b", "main")
	mustGit(t, repo, "config", "user.email", "test@orbit.local")
	mustGit(t, repo, "config", "user.name", "Test")
	if err := os.WriteFile(filepath.Join(repo, ".gitignore"), []byte("ignored.log\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, "app.go"), []byte("package app\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, repo, "add", ".")
	mustGit(t, repo, "commit", "-m", "candidate")
	candSha := strings.ToLower(strings.TrimSpace(mustGit(t, repo, "rev-parse", "HEAD")))
	holdingRef := "refs/heads/orbit/candidate/cand-mutate"
	mustGit(t, repo, "update-ref", holdingRef, candSha)

	t.Setenv("ORBIT_HOME", t.TempDir())

	makeSession := func(id, role string) (*ClaimedSession, string) {
		job := &ClaimedSession{
			SessionID: id,
			OpenedBy:  role,
			WorkDir:   repo,
			Source: &SessionSource{
				State: sourceStatePinned, Kind: sourceKindCandidateCommit,
				Ref: holdingRef, RevisionSha: candSha, BaseSha: candSha,
				RefAuthority: refAuthorityRunnerLocal,
			},
		}
		dir := setupWorktree(job, repo)
		if dir == "" || job.SourceRefusal != nil {
			t.Fatalf("setupWorktree failed: %+v", job.SourceRefusal)
		}
		return job, dir
	}

	t.Run("clean tree and gitignored file pass POLICY_GATE post-turn check", func(t *testing.T) {
		job, dir := makeSession("sess-clean", openedByPolicyGate)
		if err := os.WriteFile(filepath.Join(dir, "ignored.log"), []byte("temp\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		req := TurnCompleteRequest{Status: stSucceeded}
		if v := enforceCandidatePostTurnClean(job, &req); v != nil {
			t.Fatalf("unexpected violation on clean tree: %v", v)
		}
		if req.Status != stSucceeded || req.WorktreeDirty {
			t.Fatalf("req = %+v, want clean SUCCEEDED", req)
		}
	})

	t.Run("tracked file modification triggers CHECK_MUTATED_TREE on LANDING_VERIFIER", func(t *testing.T) {
		job, dir := makeSession("sess-tracked", openedByLandingVerifier)
		if err := os.WriteFile(filepath.Join(dir, "app.go"), []byte("package app // mutated\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		req := TurnCompleteRequest{Status: stSucceeded}
		v := enforceCandidatePostTurnClean(job, &req)
		if v == nil {
			t.Fatal("expected CHECK_MUTATED_TREE violation on modified tracked file")
		}
		if req.Status != stFailed || req.Subtype != checkMutatedTreeCode || !req.WorktreeDirty || !strings.Contains(req.Error, checkMutatedTreeCode) {
			t.Fatalf("req = %+v, want FAILED with CHECK_MUTATED_TREE", req)
		}
		fin := RunFinalizeRequest{Status: stSucceeded}
		if fv := finalizeCandidateCheckout(job, &fin); fv == nil {
			t.Fatal("expected finalize CHECK_MUTATED_TREE violation")
		}
		if fin.Status != stFailed || fin.CaptureErrorCode != checkMutatedTreeCode || !fin.WorktreeDirty {
			t.Fatalf("finalize = %+v, want FAILED with CaptureErrorCode=CHECK_MUTATED_TREE", fin)
		}
	})

	t.Run("untracked non-ignored file triggers CHECK_MUTATED_TREE", func(t *testing.T) {
		job, dir := makeSession("sess-untracked", openedByPolicyGate)
		if err := os.WriteFile(filepath.Join(dir, "stray.txt"), []byte("oops\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		req := TurnCompleteRequest{Status: stSucceeded}
		if v := enforceCandidatePostTurnClean(job, &req); v == nil {
			t.Fatal("expected CHECK_MUTATED_TREE on untracked file")
		}
		if req.Status != stFailed || req.Subtype != checkMutatedTreeCode {
			t.Fatalf("req = %+v, want FAILED / CHECK_MUTATED_TREE", req)
		}
	})

	t.Run("moved HEAD triggers CHECK_MUTATED_TREE", func(t *testing.T) {
		job, dir := makeSession("sess-head-moved", openedByLandingVerifier)
		mustGit(t, dir, "config", "user.email", "test@orbit.local")
		mustGit(t, dir, "config", "user.name", "Test")
		mustGit(t, dir, "commit", "--allow-empty", "-m", "sneaky commit")
		req := TurnCompleteRequest{Status: stSucceeded}
		v := enforceCandidatePostTurnClean(job, &req)
		if v == nil || !strings.Contains(v.Error(), "HEAD moved") {
			t.Fatalf("violation = %+v, want HEAD moved", v)
		}
		if req.Status != stFailed || req.Subtype != checkMutatedTreeCode {
			t.Fatalf("req = %+v, want FAILED / CHECK_MUTATED_TREE", req)
		}
	})
}

// A candidate session at rest whose checkout is not on disk gets none: 200 cancelled Verify sessions attached at once
// each had one made only to be removed (2026-12-29). Ending it then is no CHECK_MUTATED_TREE, and a claim that comes
// instead makes the checkout, after which the check is as strict as ever.
func TestACandidateSessionAtRestGetsItsCheckoutAtItsClaim(t *testing.T) {
	repo, sha := initCheckoutTestRepo(t, map[string]string{"app.go": "package app\n"})
	t.Setenv("ORBIT_HOME", t.TempDir())
	atRest := func(pool *sessionPool, id string) (*ClaimedSession, string) {
		job := candidateRestJob(id, repo, sha)
		dir := pool.setupSupervisorCheckout(job, repo, false)
		if dir == "" || job.SourceRefusal != nil || job.Detached == nil || job.WT != nil {
			t.Fatalf("execDir %q, refusal %+v, Detached %+v, WT %+v", dir, job.SourceRefusal, job.Detached, job.WT)
		}
		if !checkoutAbsent(dir) {
			t.Fatalf("a session at rest had its checkout made at %s", dir)
		}
		return job, dir
	}

	t.Run("ended before a claim", func(t *testing.T) {
		job, _ := atRest(newSessionPool(2), "sess-rest-ended")
		fin := RunFinalizeRequest{Status: stCancelled}
		if v := finalizeCandidateCheckout(job, &fin); v != nil || fin.Status != stCancelled || fin.WorktreeDirty || fin.CaptureErrorCode != "" {
			t.Fatalf("violation %v, finalize %+v, want a clean CANCELLED", v, fin)
		}
		if _, err := git(repo, "rev-parse", "--verify", "--quiet", absentRefName(job.SessionID)); err == nil {
			t.Fatal("the ended session's absent mark was left behind")
		}
	})

	t.Run("claimed", func(t *testing.T) {
		pool := newSessionPool(2)
		job, dir := atRest(pool, "sess-rest-claimed")
		pool.register(job, func() {}, false)
		if pool.canStartSynchronously(job.SessionID) {
			t.Fatal("a claim that has a checkout to make would make it on the claim loop")
		}
		claim := candidateRestJob(job.SessionID, repo, sha)
		restoreAbsentCheckout(pool, claim)
		if claim.SourceRefusal != nil || mustGit(t, dir, "rev-parse", "HEAD") != sha {
			t.Fatalf("the claim did not bring the checkout back: refusal %+v", claim.SourceRefusal)
		}
		if !pool.canStartSynchronously(job.SessionID) {
			t.Fatal("a session whose checkout is back still counts as absent")
		}
		// Made, and gone since: that is not the mark's to excuse.
		if err := os.RemoveAll(dir); err != nil {
			t.Fatal(err)
		}
		fin := RunFinalizeRequest{Status: stSucceeded}
		if v := finalizeCandidateCheckout(job, &fin); v == nil || fin.CaptureErrorCode != checkMutatedTreeCode {
			t.Fatalf("violation %v, finalize %+v, want CHECK_MUTATED_TREE for a checkout that went away", v, fin)
		}
	})
}

func candidateRestJob(id, repo, sha string) *ClaimedSession {
	return &ClaimedSession{SessionID: id, OpenedBy: openedByLandingVerifier, WorkDir: repo, Source: &SessionSource{
		State: sourceStatePinned, Kind: sourceKindCandidateCommit, Ref: "refs/heads/orbit/candidate/cand-rest",
		RevisionSha: sha, BaseSha: sha, RefAuthority: refAuthorityRunnerLocal,
	}}
}
