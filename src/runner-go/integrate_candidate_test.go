package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// TestIntegrateCandidatePrepareCleanSingleAndBatch tests PREPARE_CANDIDATE for both a single
// task holding ref (refs/heads/orbit/task/<id>) and a multi-task batch mixing refs/heads/project/<slug>
// and refs/heads/orbit/task/<id>.
func TestIntegrateCandidatePrepareCleanSingleAndBatch(t *testing.T) {
	t.Parallel()
	r := newIntegrationRepo(t)
	mainSha := r.originRev("refs/heads/main")

	// Task 1 on refs/heads/orbit/task/t1
	r.checkoutNew("orbit/task/t1", "main")
	r.write("t1.txt", "task 1\n")
	r.commit("task 1")
	t1Sha := r.rev("HEAD")
	r.push("orbit/task/t1")

	// Task 2 on refs/heads/project/demo-12345678
	r.checkoutNew("project/demo-12345678", "main")
	r.write("t2.txt", "task 2\n")
	r.commit("task 2")
	t2Sha := r.rev("HEAD")
	r.push("project/demo-12345678")
	r.checkout("main")

	t.Run("single task commit prepares and pushes holding ref", func(t *testing.T) {
		candRef := "refs/heads/orbit/candidate/cand-single"
		cmd := IntegrationJobCommand{
			JobID:           "job-prep-single",
			Kind:            "PREPARE_CANDIDATE",
			ClaimGeneration: "1",
			LeaseOwner:      "lease-1",
			WorkDir:         r.work,
			RemoteName:      "origin",
			RefAuthority:    "REMOTE",
			UpstreamRef:     "refs/heads/main",
			TargetRef:       "refs/heads/main",
			CandidateID:     "cand-single",
			CandidateRef:    candRef,
			CandidateSourceCommits: []IntegrationCandidateSourceCommit{
				{TaskID: "task-1", Sha: t1Sha, Ref: "refs/heads/orbit/task/t1"},
			},
			scratchRoot: t.TempDir(),
		}
		res := runIntegrationJob(cmd, silent)
		if res.State != "READY" || res.Phase != "VERIFY" || res.ErrorCode != "" {
			t.Fatalf("result = %s/%s %s %v, want READY/VERIFY", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if !fullSha.MatchString(res.TestedSha) || !fullSha.MatchString(res.TestedTreeSha) {
			t.Fatalf("missing candidate commit/tree sha: commit=%q tree=%q", res.TestedSha, res.TestedTreeSha)
		}
		if res.UpstreamSha != mainSha {
			t.Fatalf("upstreamSha = %s, want %s", res.UpstreamSha, mainSha)
		}
		if got := r.originRev(candRef); got != res.TestedSha {
			t.Fatalf("origin %s = %q, want %s", candRef, got, res.TestedSha)
		}
		if len(res.ChangedPaths) != 1 || res.ChangedPaths[0] != "t1.txt" {
			t.Fatalf("changedPaths = %v, want [t1.txt]", res.ChangedPaths)
		}
		if !strings.Contains(res.DiffStat, "t1.txt") {
			t.Fatalf("diffStat = %q, want mention of t1.txt", res.DiffStat)
		}
		if !strings.Contains(res.DiffExcerpt, "+task 1") || !strings.Contains(res.DiffExcerpt, "diff --git") {
			t.Fatalf("diffExcerpt = %q, want unified diff containing +task 1", res.DiffExcerpt)
		}
		if !sha256HexRe.MatchString(res.CandidatePatchDigest) {
			t.Fatalf("candidatePatchDigest = %q, want 64-char lowercase hex", res.CandidatePatchDigest)
		}
	})

	t.Run("multi-task batch merges project branch and task ref cleanly", func(t *testing.T) {
		candRef := "refs/heads/orbit/candidate/cand-batch"
		cmd := IntegrationJobCommand{
			JobID:           "job-prep-batch",
			Kind:            "PREPARE_CANDIDATE",
			ClaimGeneration: "1",
			LeaseOwner:      "lease-1",
			WorkDir:         r.work,
			RemoteName:      "origin",
			RefAuthority:    "REMOTE",
			UpstreamRef:     "refs/heads/main",
			TargetRef:       "refs/heads/main",
			CandidateID:     "cand-batch",
			CandidateRef:    candRef,
			CandidateSourceCommits: []IntegrationCandidateSourceCommit{
				{TaskID: "task-2", Sha: t2Sha, Ref: "refs/heads/project/demo-12345678"},
				{TaskID: "task-1", Sha: t1Sha, Ref: "refs/heads/orbit/task/t1"},
			},
			scratchRoot: t.TempDir(),
		}
		res := runIntegrationJob(cmd, silent)
		if res.State != "READY" || res.Phase != "VERIFY" {
			t.Fatalf("result = %s/%s %s %v, want READY/VERIFY", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if got := r.originRev(candRef); got != res.TestedSha {
			t.Fatalf("origin %s = %q, want %s", candRef, got, res.TestedSha)
		}
		if res.FilesChanged == nil || *res.FilesChanged != 2 {
			t.Fatalf("filesChanged = %v, want 2", res.FilesChanged)
		}
		if strings.Join(res.ChangedPaths, ",") != "t1.txt,t2.txt" {
			t.Fatalf("changedPaths = %v, want [t1.txt t2.txt]", res.ChangedPaths)
		}
		if !strings.Contains(res.DiffStat, "t1.txt") || !strings.Contains(res.DiffStat, "t2.txt") {
			t.Fatalf("diffStat = %q, want both t1.txt and t2.txt", res.DiffStat)
		}
		if !strings.Contains(res.DiffExcerpt, "+task 1") || !strings.Contains(res.DiffExcerpt, "+task 2") {
			t.Fatalf("diffExcerpt = %q, want both +task 1 and +task 2", res.DiffExcerpt)
		}
	})

	t.Run("redacts secrets and bounds large diffExcerpt within 24 KiB", func(t *testing.T) {
		const fakeSecret = "prepare_secret_token_987654321"
		r.checkoutNew("orbit/task/t-big", "main")
		var big strings.Builder
		big.WriteString("token=" + fakeSecret + "\n")
		for i := 0; i < 1200; i++ {
			big.WriteString(fmt.Sprintf("line-%04d: 0123456789abcdef0123456789abcdef\n", i))
		}
		r.write("large.txt", big.String())
		r.commit("large diff with secret")
		bigSha := r.rev("HEAD")
		r.push("orbit/task/t-big")
		r.checkout("main")

		candRef := "refs/heads/orbit/candidate/cand-big"
		cmd := IntegrationJobCommand{
			JobID:           "job-prep-big",
			Kind:            "PREPARE_CANDIDATE",
			ClaimGeneration: "1",
			LeaseOwner:      "lease-1",
			WorkDir:         r.work,
			RemoteName:      "origin",
			RefAuthority:    "REMOTE",
			UpstreamRef:     "refs/heads/main",
			TargetRef:       "refs/heads/main",
			CandidateID:     "cand-big",
			CandidateRef:    candRef,
			CandidateSourceCommits: []IntegrationCandidateSourceCommit{
				{TaskID: "task-big", Sha: bigSha, Ref: "refs/heads/orbit/task/t-big"},
			},
			outputRedactor: newIntegrationOutputRedactor(fakeSecret),
			scratchRoot:    t.TempDir(),
		}
		res := runIntegrationJob(cmd, silent)
		if res.State != "READY" {
			t.Fatalf("result = %s/%s %s %v, want READY", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if len(res.ChangedPaths) != 1 || res.ChangedPaths[0] != "large.txt" {
			t.Fatalf("changedPaths = %v, want [large.txt]", res.ChangedPaths)
		}
		if len(res.DiffExcerpt) > prepareCandidateMaxDiffExcerpt {
			t.Fatalf("diffExcerpt length = %d, exceeds %d", len(res.DiffExcerpt), prepareCandidateMaxDiffExcerpt)
		}
		if !strings.HasSuffix(res.DiffExcerpt, prepareCandidateTruncatedMarker) {
			t.Fatalf("expected truncated diffExcerpt to end with %q", prepareCandidateTruncatedMarker)
		}
		if strings.Contains(res.DiffExcerpt, fakeSecret) || !strings.Contains(res.DiffExcerpt, integrationOutputRedacted) {
			t.Fatalf("diffExcerpt failed to redact secret: %q", res.DiffExcerpt[:min(300, len(res.DiffExcerpt))])
		}
	})
}

// TestIntegrateCandidatePrepareConflictAttribution verifies PREPARE_CANDIDATE reports CONFLICT
// with conflicting file paths and offending task/commit attribution without pushing the holding ref.
func TestIntegrateCandidatePrepareConflictAttribution(t *testing.T) {
	t.Parallel()
	r := newIntegrationRepo(t)

	// Task 1 edits README.md cleanly.
	r.checkoutNew("orbit/task/t1", "main")
	r.write("README.md", "task 1 change\n")
	r.commit("task 1 readme")
	t1Sha := r.rev("HEAD")
	r.push("orbit/task/t1")

	// Task 2 edits the same line in README.md -> conflicts with Task 1.
	r.checkoutNew("orbit/task/t2", "main")
	r.write("README.md", "task 2 conflicting change\n")
	r.commit("task 2 readme")
	t2Sha := r.rev("HEAD")
	r.push("orbit/task/t2")
	r.checkout("main")

	candRef := "refs/heads/orbit/candidate/cand-conflict"
	cmd := IntegrationJobCommand{
		JobID:           "job-prep-conflict",
		Kind:            "PREPARE_CANDIDATE",
		ClaimGeneration: "1",
		LeaseOwner:      "lease-1",
		WorkDir:         r.work,
		RemoteName:      "origin",
		RefAuthority:    "REMOTE",
		UpstreamRef:     "refs/heads/main",
		TargetRef:       "refs/heads/main",
		CandidateID:     "cand-conflict",
		CandidateRef:    candRef,
		CandidateSourceCommits: []IntegrationCandidateSourceCommit{
			{TaskID: "task-1", Sha: t1Sha, Ref: "refs/heads/orbit/task/t1"},
			{TaskID: "task-2", Sha: t2Sha, Ref: "refs/heads/orbit/task/t2"},
		},
		scratchRoot: t.TempDir(),
	}
	res := runIntegrationJob(cmd, silent)
	if res.State != "CONFLICT" {
		t.Fatalf("state = %s (%s %s), want CONFLICT", res.State, res.ErrorCode, res.Phase)
	}
	if len(res.Conflicts) != 1 || res.Conflicts[0] != "README.md" {
		t.Fatalf("conflicts = %v, want [README.md]", res.Conflicts)
	}
	if res.ErrorDetail["taskId"] != "task-2" || res.ErrorDetail["conflictTaskId"] != "task-2" || res.ErrorDetail["conflictSha"] != t2Sha {
		t.Fatalf("conflict attribution = %+v, want task-2 / %s", res.ErrorDetail, t2Sha)
	}
	if got := r.originRev(candRef); got != "" {
		t.Fatalf("holding ref %s was pushed despite conflict: %s", candRef, got)
	}
}

// TestIntegrateCandidateLandingStepShellOverlayCwdLogsAndMutatedTree tests LANDING_STEP_SHELL:
// overlay execution, optional cwd (plus path escape refusal), redacted log chunk streaming +
// outputIdleMs heartbeats, custom expectedExitCode, and post-exit CHECK_MUTATED_TREE.
func TestIntegrateCandidateLandingStepShellOverlayCwdLogsAndMutatedTree(t *testing.T) {
	t.Parallel()
	r := newIntegrationRepo(t)
	r.checkoutNew("orbit/task/step", "main")
	r.writeIn("scripts/worktree-overlay.sh", "#!/usr/bin/env bash\nset -eu\nmkdir -p node_modules\necho overlay-ok > node_modules/.ready\n")
	r.writeIn("subpkg/hello.txt", "world\n")
	r.commit("add overlay and subpkg")
	candSha := r.rev("HEAD")
	candTree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", candSha+"^{tree}"))
	candRef := "refs/heads/orbit/candidate/cand-step"
	mustGit(t, r.work, "push", "origin", candSha+":"+candRef)
	r.checkout("main")

	t.Run("runs overlay, cwd, streams redacted logs and heartbeats", func(t *testing.T) {
		const fakeSecret = "super_secret_token_987654321"
		var mu sync.Mutex
		var progressReqs []IntegrationJobProgressRequest
		var uploadedChunks []IntegrationJobOutputRequest

		cmd := IntegrationJobCommand{
			JobID:              "job-step-ok",
			Kind:               "LANDING_STEP_SHELL",
			ClaimGeneration:    "1",
			LeaseOwner:         "lease-1",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			UpstreamRef:        "refs/heads/main",
			TargetRef:          "refs/heads/main",
			CandidateID:        "cand-step",
			CandidateRef:       candRef,
			CandidateCommitSha: candSha,
			CandidateTreeSha:   candTree,
			PlanStepID:         "step-1",
			ShellStep: &IntegrationShellStepSpec{
				Name:    "subpkg check",
				Command: "test -f ../node_modules/.ready && cat hello.txt && echo leak=" + fakeSecret + " && sleep 0.15",
				Cwd:     "subpkg",
			},
			ReportBeforePush: true,
			scratchRoot:      t.TempDir(),
			progressEvery:    40 * time.Millisecond,
			outputEvery:      30 * time.Millisecond,
			outputRedactor:   newIntegrationOutputRedactor(fakeSecret),
			outputSender: func(_ context.Context, req IntegrationJobOutputRequest) error {
				mu.Lock()
				uploadedChunks = append(uploadedChunks, req)
				mu.Unlock()
				return nil
			},
		}
		res := runIntegrationJobUntilWithProgress(context.Background(), cmd, silent, func(_ context.Context, req IntegrationJobProgressRequest) (*IntegrationJobProgressResponse, error) {
			mu.Lock()
			progressReqs = append(progressReqs, req)
			mu.Unlock()
			return &IntegrationJobProgressResponse{Accepted: true}, nil
		})
		if res.State != "READY" || res.Phase != "CHECK" {
			t.Fatalf("result = %s/%s %s %v, want READY/CHECK", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if len(res.Checks) != 1 || res.Checks[0].ExitCode == nil || *res.Checks[0].ExitCode != 0 {
			t.Fatalf("checks = %+v, want exit 0", res.Checks)
		}
		if strings.Contains(res.Checks[0].OutputTail, fakeSecret) || !strings.Contains(res.Checks[0].OutputTail, integrationOutputRedacted) {
			t.Fatalf("output tail was not redacted: %q", res.Checks[0].OutputTail)
		}

		mu.Lock()
		defer mu.Unlock()
		var combined strings.Builder
		for _, ch := range uploadedChunks {
			combined.WriteString(ch.Text)
		}
		if !strings.Contains(combined.String(), "world") || strings.Contains(combined.String(), fakeSecret) {
			t.Fatalf("uploaded chunks = %q, want redacted 'world'", combined.String())
		}
		sawIdleHeartbeat := false
		for _, pr := range progressReqs {
			if pr.Phase == "CHECK" && pr.OutputIdleMs != nil {
				sawIdleHeartbeat = true
				break
			}
		}
		if !sawIdleHeartbeat {
			t.Fatalf("expected CHECK progress heartbeat with OutputIdleMs, got %+v", progressReqs)
		}
	})

	t.Run("rejects cwd escaping candidate worktree", func(t *testing.T) {
		cmd := IntegrationJobCommand{
			JobID:              "job-step-escape",
			Kind:               "LANDING_STEP_SHELL",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			CandidateID:        "cand-step",
			CandidateRef:       candRef,
			CandidateCommitSha: candSha,
			CandidateTreeSha:   candTree,
			PlanStepID:         "step-escape",
			ShellStep: &IntegrationShellStepSpec{
				Name:    "escape",
				Command: "pwd",
				Cwd:     "../../etc",
			},
			scratchRoot: t.TempDir(),
		}
		res := runIntegrationJob(cmd, silent)
		if res.State != "ERROR" || res.ErrorCode != "CHECK_TREE_UNPREPARED" {
			t.Fatalf("result = %s/%s, want ERROR/CHECK_TREE_UNPREPARED", res.State, res.ErrorCode)
		}
	})

	t.Run("enforces post-exit CHECK_MUTATED_TREE even on exit 0", func(t *testing.T) {
		cmd := IntegrationJobCommand{
			JobID:              "job-step-mutated",
			Kind:               "LANDING_STEP_SHELL",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			CandidateID:        "cand-step",
			CandidateRef:       candRef,
			CandidateCommitSha: candSha,
			CandidateTreeSha:   candTree,
			PlanStepID:         "step-mutated",
			ShellStep: &IntegrationShellStepSpec{
				Name:    "mutating step",
				Command: "echo sneaky >> README.md",
			},
			scratchRoot: t.TempDir(),
		}
		res := runIntegrationJob(cmd, silent)
		if res.State != "ERROR" || res.ErrorCode != checkMutatedTreeCode {
			t.Fatalf("result = %s/%s %v, want ERROR/%s", res.State, res.ErrorCode, res.ErrorDetail, checkMutatedTreeCode)
		}
	})
}

// TestIdleOutputKillResetByOutputUntilHardCeiling verifies that periodic output resets the idle
// timer (allowing a chatty command to run past idleOutputTimeout) while the hard wall ceiling
// still stops an infinitely chatty command.
func TestIdleOutputKillResetByOutputUntilHardCeiling(t *testing.T) {
	t.Parallel()
	r := newIntegrationRepo(t)
	candSha := r.originRev("refs/heads/main")
	candTree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", candSha+"^{tree}"))
	candRef := "refs/heads/orbit/candidate/cand-chatty"
	mustGit(t, r.work, "push", "origin", candSha+":"+candRef)

	t.Run("output resets idle timer and completes cleanly", func(t *testing.T) {
		cmd := IntegrationJobCommand{
			JobID:              "job-step-chatty-ok",
			Kind:               "LANDING_STEP_SHELL",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			CandidateID:        "cand-chatty",
			CandidateRef:       candRef,
			CandidateCommitSha: candSha,
			CandidateTreeSha:   candTree,
			PlanStepID:         "step-chatty-ok",
			ShellStep: &IntegrationShellStepSpec{
				Name:    "periodic output",
				Command: "for i in $(seq 1 15); do echo tick-$i; sleep 0.2; done",
			},
			scratchRoot: t.TempDir(),
			// The idle window starts before `bash -l` does, and a loaded CI machine can take a few
			// hundred milliseconds to reach the first echo; ~3 s of ticks still outlasts the window.
			idleOutputTimeout: time.Second,
			hardWallCeiling:   15 * time.Second,
		}
		res := runIntegrationJob(cmd, silent)
		if res.State != "READY" {
			t.Fatalf("chatty command that produced output failed: %s/%s %v", res.State, res.ErrorCode, res.ErrorDetail)
		}
	})

	t.Run("hard wall ceiling terminates infinitely chatty step", func(t *testing.T) {
		cmd := IntegrationJobCommand{
			JobID:              "job-step-hard-ceiling",
			Kind:               "LANDING_STEP_SHELL",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			CandidateID:        "cand-chatty",
			CandidateRef:       candRef,
			CandidateCommitSha: candSha,
			CandidateTreeSha:   candTree,
			PlanStepID:         "step-hard-ceiling",
			ShellStep: &IntegrationShellStepSpec{
				Name:    "infinite ticker",
				Command: "while true; do echo alive; sleep 0.05; done",
			},
			scratchRoot:       t.TempDir(),
			idleOutputTimeout: 500 * time.Millisecond,
			hardWallCeiling:   300 * time.Millisecond,
		}
		res := runIntegrationJob(cmd, silent)
		if res.State != "CHECK_FAILED" || res.ErrorCode != stepWallTimeoutCode {
			t.Fatalf("result = %s/%s %v, want CHECK_FAILED/%s", res.State, res.ErrorCode, res.ErrorDetail, stepWallTimeoutCode)
		}
	})
}

// TestIntegrateCandidateLandDirectJ2SecretScanPRFallbackAndCleanup covers LAND_CANDIDATE:
//   - Direct push + synchronous phase = PUSH + holding ref cleanup on settlement (preserving project/<slug>)
//   - J2 tree SHA mismatch refusal before PUSH
//   - secretPushRefusalOf refusal before PUSH
//   - GH006/GH013 protected-branch fallback to refs/heads/orbit/land/<id> (PULL_REQUEST)
//   - requireGithubPr hard guardrail straight to PULL_REQUEST
//   - TARGET_MOVED when upstream moved before push
func TestIntegrateCandidateLandDirectJ2SecretScanPRFallbackAndCleanup(t *testing.T) {
	t.Run("direct push with synchronous PUSH boundary and holding ref cleanup", func(t *testing.T) {
		r := newIntegrationRepo(t)
		r.checkoutNew("orbit/task/t-land", "main")
		r.write("landed.txt", "clean change\n")
		r.commit("clean change")
		candSha := r.rev("HEAD")
		candTree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", candSha+"^{tree}"))
		taskRef := "refs/heads/orbit/task/t-land"
		projRef := "refs/heads/project/keep-me"
		candRef := "refs/heads/orbit/candidate/cand-land-1"
		mustGit(t, r.work, "push", "origin", candSha+":"+taskRef)
		mustGit(t, r.work, "push", "origin", candSha+":"+projRef)
		mustGit(t, r.work, "push", "origin", candSha+":"+candRef)
		r.checkout("main")

		var sawSyncPush bool
		cmd := IntegrationJobCommand{
			JobID:              "job-land-direct",
			Kind:               "LAND_CANDIDATE",
			ClaimGeneration:    "1",
			LeaseOwner:         "lease-1",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			UpstreamRef:        "refs/heads/main",
			TargetRef:          "refs/heads/main",
			CandidateID:        "cand-land-1",
			CandidateRef:       candRef,
			CandidateCommitSha: candSha,
			CandidateTreeSha:   candTree,
			CandidateSourceCommits: []IntegrationCandidateSourceCommit{
				{TaskID: "t-land", Sha: candSha, Ref: taskRef},
				{TaskID: "t-proj", Sha: candSha, Ref: projRef},
			},
			ReportBeforePush: true,
			scratchRoot:      t.TempDir(),
		}
		res := runIntegrationJobUntilWithProgress(context.Background(), cmd, silent, func(_ context.Context, req IntegrationJobProgressRequest) (*IntegrationJobProgressResponse, error) {
			if req.Phase == "PUSH" && req.TestedSha == candSha && req.TestedTreeSha == candTree {
				sawSyncPush = true
			}
			return &IntegrationJobProgressResponse{Accepted: true}, nil
		})
		if res.State != "LANDED" || res.Phase != "VERIFY" {
			t.Fatalf("result = %s/%s %s %v, want LANDED/VERIFY", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if !sawSyncPush {
			t.Fatal("LAND_CANDIDATE did not send synchronous phase=PUSH report with candidate commit and tree SHAs")
		}
		if res.LandedSha != candSha || res.LandedTreeSha != candTree {
			t.Fatalf("landed = %s/%s, want %s/%s", res.LandedSha, res.LandedTreeSha, candSha, candTree)
		}
		if got := r.originRev("refs/heads/main"); got != candSha {
			t.Fatalf("origin main = %s, want %s", got, candSha)
		}
		// Holding refs must be deleted on settlement, while project/<slug> must stay intact.
		if got := r.originRev(candRef); got != "" {
			t.Fatalf("candidate holding ref %s was not cleaned up: %s", candRef, got)
		}
		if got := r.originRev(taskRef); got != "" {
			t.Fatalf("task holding ref %s was not cleaned up: %s", taskRef, got)
		}
		if got := r.originRev(projRef); got != candSha {
			t.Fatalf("project branch %s was unexpectedly touched: %q", projRef, got)
		}
	})

	t.Run("J2 tree mismatch refused before PUSH", func(t *testing.T) {
		r := newIntegrationRepo(t)
		r.checkoutNew("cand-j2", "main")
		r.write("j2.txt", "j2\n")
		r.commit("j2")
		candSha := r.rev("HEAD")
		candRef := "refs/heads/orbit/candidate/cand-j2"
		mustGit(t, r.work, "push", "origin", candSha+":"+candRef)
		r.checkout("main")
		mainBefore := r.originRev("refs/heads/main")

		cmd := IntegrationJobCommand{
			JobID:              "job-land-j2",
			Kind:               "LAND_CANDIDATE",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			UpstreamRef:        "refs/heads/main",
			TargetRef:          "refs/heads/main",
			CandidateID:        "cand-j2",
			CandidateRef:       candRef,
			CandidateCommitSha: candSha,
			CandidateTreeSha:   strings.Repeat("a", 40),
			scratchRoot:        t.TempDir(),
		}
		res := runIntegrationJob(cmd, silent)
		if res.State != "ERROR" || res.ErrorCode != "LANDED_TREE_MISMATCH" {
			t.Fatalf("result = %s/%s %v, want ERROR/LANDED_TREE_MISMATCH", res.State, res.ErrorCode, res.ErrorDetail)
		}
		if got := r.originRev("refs/heads/main"); got != mainBefore {
			t.Fatalf("main moved despite J2 mismatch: %s -> %s", mainBefore, got)
		}
	})

	t.Run("secretPushRefusalOf blocks candidate carrying held secret", func(t *testing.T) {
		t.Setenv("ORBIT_HOME", t.TempDir())
		holdTestSecret(t, testSecretValue)

		r := newIntegrationRepo(t)
		r.checkoutNew("cand-secret", "main")
		r.write("leaked.env", "SECRET="+testSecretValue+"\n")
		r.commit("accidental secret")
		candSha := r.rev("HEAD")
		candTree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", candSha+"^{tree}"))
		candRef := "refs/heads/orbit/candidate/cand-secret"
		mustGit(t, r.work, "push", "origin", candSha+":"+candRef)
		r.checkout("main")
		mainBefore := r.originRev("refs/heads/main")

		cmd := IntegrationJobCommand{
			JobID:              "job-land-secret",
			Kind:               "LAND_CANDIDATE",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			UpstreamRef:        "refs/heads/main",
			TargetRef:          "refs/heads/main",
			CandidateID:        "cand-secret",
			CandidateRef:       candRef,
			CandidateCommitSha: candSha,
			CandidateTreeSha:   candTree,
			scratchRoot:        t.TempDir(),
		}
		res := runIntegrationJob(cmd, silent)
		if res.State != "ERROR" || res.ErrorCode != "PUSH_REJECTED" {
			t.Fatalf("result = %s/%s %v, want ERROR/PUSH_REJECTED", res.State, res.ErrorCode, res.ErrorDetail)
		}
		if detail := fmt.Sprint(res.ErrorDetail["detail"]); !strings.Contains(detail, "leaked.env") || strings.Contains(detail, testSecretValue) {
			t.Fatalf("secret refusal detail = %q, want leaked.env without raw secret", detail)
		}
		if got := r.originRev("refs/heads/main"); got != mainBefore {
			t.Fatalf("main moved despite held secret: %s -> %s", mainBefore, got)
		}
	})

	t.Run("GH006 and GH013 fallback to refs/heads/orbit/land/<id> (PULL_REQUEST)", func(t *testing.T) {
		for _, words := range []string{gh006Refusal, gh013Refusal} {
			code := strings.SplitN(words, ":", 2)[0]
			t.Run(code, func(t *testing.T) {
				r := newIntegrationRepo(t)
				r.checkoutNew("cand-pr", "main")
				r.write("pr.txt", "pr change\n")
				r.commit("pr change")
				candSha := r.rev("HEAD")
				candTree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", candSha+"^{tree}"))
				candRef := "refs/heads/orbit/candidate/cand-pr-" + strings.ToLower(code)
				mustGit(t, r.work, "push", "origin", candSha+":"+candRef)
				r.checkout("main")
				mainBefore := r.originRev("refs/heads/main")
				protectBranch(t, r.origin, "main", words)

				landRef := "refs/heads/orbit/land/cand-" + strings.ToLower(code)
				cmd := IntegrationJobCommand{
					JobID:              "job-land-" + code,
					Kind:               "LAND_CANDIDATE",
					WorkDir:            r.work,
					RemoteName:         "origin",
					RefAuthority:       "REMOTE",
					UpstreamRef:        "refs/heads/main",
					TargetRef:          "refs/heads/main",
					LandVia:            landViaPullRequest,
					LandingRef:         landRef,
					CandidateID:        "cand-pr-" + strings.ToLower(code),
					CandidateRef:       candRef,
					CandidateCommitSha: candSha,
					CandidateTreeSha:   candTree,
					scratchRoot:        t.TempDir(),
				}
				res := runIntegrationJob(cmd, silent)
				if res.State != "PULL_REQUEST" || res.Phase != "PUSH" {
					t.Fatalf("result = %s/%s %s %v, want PULL_REQUEST/PUSH", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
				}
				if res.LandingRefSha != candSha || r.originRev(landRef) != candSha {
					t.Fatalf("landingRefSha = %q (origin=%q), want %s", res.LandingRefSha, r.originRev(landRef), candSha)
				}
				if !strings.Contains(res.PushRefusal, code) {
					t.Fatalf("pushRefusal = %q, want %s", res.PushRefusal, code)
				}
				if r.originRev("refs/heads/main") != mainBefore {
					t.Fatal("protected main moved")
				}
			})
		}
	})

	t.Run("requireGithubPr skips direct push and lands via PULL_REQUEST", func(t *testing.T) {
		r := newIntegrationRepo(t)
		r.checkoutNew("cand-reqpr", "main")
		r.write("reqpr.txt", "guardrail pr\n")
		r.commit("guardrail pr")
		candSha := r.rev("HEAD")
		candTree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", candSha+"^{tree}"))
		candRef := "refs/heads/orbit/candidate/cand-reqpr"
		mustGit(t, r.work, "push", "origin", candSha+":"+candRef)
		r.checkout("main")
		mainBefore := r.originRev("refs/heads/main")

		landRef := "refs/heads/orbit/land/cand-reqpr"
		cmd := IntegrationJobCommand{
			JobID:              "job-land-reqpr",
			Kind:               "LAND_CANDIDATE",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			UpstreamRef:        "refs/heads/main",
			TargetRef:          "refs/heads/main",
			LandingRef:         landRef,
			RequireGithubPr:    true,
			CandidateID:        "cand-reqpr",
			CandidateRef:       candRef,
			CandidateCommitSha: candSha,
			CandidateTreeSha:   candTree,
			scratchRoot:        t.TempDir(),
		}
		res := runIntegrationJob(cmd, silent)
		if res.State != "PULL_REQUEST" || res.LandingRefSha != candSha {
			t.Fatalf("result = %s/%s landingRefSha=%q, want PULL_REQUEST/%s", res.State, res.ErrorCode, res.LandingRefSha, candSha)
		}
		if r.originRev("refs/heads/main") != mainBefore {
			t.Fatal("main moved despite requireGithubPr=true")
		}
	})

	t.Run("upstream moved reports TARGET_MOVED with UpstreamMovedCommits", func(t *testing.T) {
		r := newIntegrationRepo(t)
		r.checkoutNew("cand-moved", "main")
		r.write("cand.txt", "cand\n")
		r.commit("cand")
		candSha := r.rev("HEAD")
		candTree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", candSha+"^{tree}"))
		candRef := "refs/heads/orbit/candidate/cand-moved"
		mustGit(t, r.work, "push", "origin", candSha+":"+candRef)

		// Advance main on origin independently.
		r.checkout("main")
		r.write("upstream.txt", "concurrent main commit\n")
		r.commit("concurrent main commit")
		r.push("main")

		cmd := IntegrationJobCommand{
			JobID:              "job-land-moved",
			Kind:               "LAND_CANDIDATE",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			UpstreamRef:        "refs/heads/main",
			TargetRef:          "refs/heads/main",
			CandidateID:        "cand-moved",
			CandidateRef:       candRef,
			CandidateCommitSha: candSha,
			CandidateTreeSha:   candTree,
			scratchRoot:        t.TempDir(),
		}
		res := runIntegrationJob(cmd, silent)
		if res.State != "ERROR" || res.ErrorCode != "TARGET_MOVED" {
			t.Fatalf("result = %s/%s %v, want ERROR/TARGET_MOVED", res.State, res.ErrorCode, res.ErrorDetail)
		}
		if res.UpstreamMovedCommits == nil || res.UpstreamMovedCommits.Total != 1 {
			t.Fatalf("upstreamMovedCommits = %+v, want 1 commit", res.UpstreamMovedCommits)
		}
	})
}

// TestLandingStepDeclaredWallCeiling holds a SHELL step's declared timeoutSeconds (agent-first-landing.md §7.3) to what
// the runner enforces: it arrives on the wire as shellStep.timeoutSeconds, it is the ceiling the step is stopped at, and
// the STEP_WALL_TIMEOUT it reports names that ceiling. Left out, or past 3 hours, the 3-hour default applies.
func TestLandingStepDeclaredWallCeiling(t *testing.T) {
	t.Parallel()

	t.Run("the ceiling a step runs under", func(t *testing.T) {
		step := func(seconds int) IntegrationJobCommand {
			return IntegrationJobCommand{ShellStep: &IntegrationShellStepSpec{Name: "s", Command: "true", TimeoutSeconds: seconds}}
		}
		for _, tc := range []struct {
			cmd  IntegrationJobCommand
			want time.Duration
		}{
			{IntegrationJobCommand{}, landingStepHardWallCeiling},
			{step(0), landingStepHardWallCeiling},
			{step(2700), 45 * time.Minute},
			{step(10_800), 3 * time.Hour},
			{step(10_801), landingStepHardWallCeiling},
		} {
			if got := landingStepWallCeiling(tc.cmd); got != tc.want {
				t.Fatalf("timeoutSeconds %v: ceiling %s, want %s", tc.cmd.ShellStep, got, tc.want)
			}
		}
		withTestOverride := step(2700)
		withTestOverride.hardWallCeiling = time.Second
		if got := landingStepWallCeiling(withTestOverride); got != time.Second {
			t.Fatalf("a test's hardWallCeiling must still win, got %s", got)
		}
	})

	t.Run("a declared ceiling from the wire stops the step and is reported", func(t *testing.T) {
		r := newIntegrationRepo(t)
		candSha := r.originRev("refs/heads/main")
		candTree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", candSha+"^{tree}"))
		candRef := "refs/heads/orbit/candidate/cand-declared-ceiling"
		mustGit(t, r.work, "push", "origin", candSha+":"+candRef)

		var cmd IntegrationJobCommand
		wire := `{"jobId":"job-declared-ceiling","kind":"LANDING_STEP_SHELL","planStepId":"step-declared-ceiling",` +
			`"shellStep":{"name":"go suite","command":"while true; do echo alive; sleep 0.1; done","timeoutSeconds":1}}`
		if err := json.Unmarshal([]byte(wire), &cmd); err != nil {
			t.Fatal(err)
		}
		if cmd.ShellStep == nil || cmd.ShellStep.TimeoutSeconds != 1 {
			t.Fatalf("shellStep.timeoutSeconds did not decode: %+v", cmd.ShellStep)
		}
		cmd.WorkDir, cmd.RemoteName, cmd.RefAuthority = r.work, "origin", "REMOTE"
		cmd.CandidateID, cmd.CandidateRef, cmd.CandidateCommitSha, cmd.CandidateTreeSha = "cand-declared-ceiling", candRef, candSha, candTree
		cmd.scratchRoot = t.TempDir()
		// No test override of the ceiling: only the declared timeoutSeconds can stop this chatty command.

		started := time.Now()
		res := runIntegrationJob(cmd, silent)
		if res.State != "CHECK_FAILED" || res.ErrorCode != stepWallTimeoutCode {
			t.Fatalf("result = %s/%s %v, want CHECK_FAILED/%s", res.State, res.ErrorCode, res.ErrorDetail, stepWallTimeoutCode)
		}
		if elapsed := time.Since(started); elapsed > 2*time.Minute {
			t.Fatalf("the step ran %s: the declared 1 s ceiling was not the one enforced", elapsed)
		}
		if got := res.ErrorDetail["wallCeilingSeconds"]; got != 1 {
			t.Fatalf("errorDetail.wallCeilingSeconds = %v, want 1", got)
		}
		if got := res.ErrorDetail["stepName"]; got != "go suite" {
			t.Fatalf("errorDetail.stepName = %v", got)
		}
		if len(res.Checks) != 1 || !res.Checks[0].TimedOut || res.Checks[0].DurationMs < 1000 {
			t.Fatalf("checks = %+v, want one timed-out check that ran at least the 1 s ceiling", res.Checks)
		}
	})
}

// fastCarryLanding is a repository under its own landing scopes (.orbit/landing-scopes.json on main), a candidate that
// was checked on main's tip, and the LAND_CANDIDATE job that lands it with leave to carry it.
type fastCarryLanding struct {
	*integrationRepo
	cmd IntegrationJobCommand
	// The base the candidate was checked on, and the holding ref a carried candidate gets.
	baseSha    string
	carriedRef string
	// What the control plane was asked to record, and its answer.
	attested []IntegrationFastCarryAttestRequest
	answer   func(IntegrationFastCarryAttestRequest) error
}

// newFastCarryLanding lands a candidate that changes files, on a main that holds scopes ("" for none).
func newFastCarryLanding(t *testing.T, scopes string, files map[string]string) *fastCarryLanding {
	t.Helper()
	r := newIntegrationRepo(t)
	if scopes != "" {
		r.writeIn(landingScopesFile, scopes)
	}
	r.writeIn("src/runner-go/existing.go", "package main\n")
	r.writeIn("src/web/src/pages/Existing.tsx", "export {};\n")
	r.writeIn("a/old/one.txt", "one\n")
	r.writeIn("a/old/two.txt", "two\n")
	r.commit("the repository")
	r.push("main")
	l := &fastCarryLanding{integrationRepo: r, baseSha: r.rev("HEAD"), carriedRef: "refs/heads/orbit/candidate/cand-carried"}

	r.checkoutNew("candidate", "main")
	for name, content := range files {
		r.writeIn(name, content)
	}
	r.commit("the candidate")
	l.useCandidate(t)
	return l
}

// useCandidate makes the work checkout's HEAD the candidate this landing was given.
func (l *fastCarryLanding) useCandidate(t *testing.T) {
	t.Helper()
	candidateSha := l.rev("HEAD")
	candidateRef := "refs/heads/orbit/candidate/cand-checked"
	mustGit(t, l.work, "push", "--force", "origin", candidateSha+":"+candidateRef)
	l.checkout("main")
	l.cmd = IntegrationJobCommand{
		JobID: l.jobID(), Kind: "LAND_CANDIDATE", ClaimGeneration: "1", LeaseOwner: "lease-1",
		WorkDir: l.work, RemoteName: "origin", RefAuthority: "REMOTE",
		UpstreamRef: "refs/heads/main", TargetRef: "refs/heads/main",
		CandidateID: "cand-checked", CandidateRef: candidateRef,
		CandidateCommitSha: candidateSha, CandidateTreeSha: l.rev(candidateSha + "^{tree}"),
		ReportBeforePush: true,
		FastCarry:        &IntegrationFastCarryOffer{BaseSha: l.baseSha, CandidateRef: l.carriedRef},
		scratchRoot:      t.TempDir(),
	}
	l.cmd.attestFastCarry = func(_ context.Context, req IntegrationFastCarryAttestRequest) error {
		l.attested = append(l.attested, req)
		// Recorded while the target still stands where it was, and only once the commit is where a runner that takes
		// the job over would fetch it.
		if got := l.originRev("refs/heads/main"); got != req.ToBaseSha {
			t.Errorf("main is at %s while the carry onto %s is recorded", got, req.ToBaseSha)
		}
		if got := l.originRev(l.carriedRef); got != req.CandidateCommitSha {
			t.Errorf("the carried candidate's holding ref reads %q while it is recorded, want %s", got, req.CandidateCommitSha)
		}
		if l.answer != nil {
			return l.answer(req)
		}
		return nil
	}
}

// moveMain is another landing on main, and answers its commit.
func (l *fastCarryLanding) moveMain(files map[string]string) string {
	l.t.Helper()
	l.checkout("main")
	for name, content := range files {
		l.writeIn(name, content)
	}
	sha := l.commit("another landing")
	l.push("main")
	return sha
}

func (l *fastCarryLanding) land(sender integrationProgressSender) integrationResult {
	if sender == nil {
		sender = func(context.Context, IntegrationJobProgressRequest) (*IntegrationJobProgressResponse, error) {
			return &IntegrationJobProgressResponse{Accepted: true}, nil
		}
	}
	return runIntegrationJobUntilWithProgress(context.Background(), l.cmd, silent, sender)
}

// refused checks a landing that was not carried: TARGET_MOVED with why, main where the other landing left it, and
// nothing left behind for a candidate that was never made.
func (l *fastCarryLanding) refused(res integrationResult, movedTo, code string) {
	l.t.Helper()
	if res.State != "ERROR" || res.ErrorCode != "TARGET_MOVED" || res.ErrorDetail["fastCarryRefusal"] != code {
		l.t.Fatalf("result = %s/%s %v, want TARGET_MOVED with %s", res.State, res.ErrorCode, res.ErrorDetail, code)
	}
	if res.UpstreamMovedCommits == nil || res.UpstreamMovedCommits.Total != 1 {
		l.t.Fatalf("upstreamMovedCommits = %+v, want the one commit that moved main", res.UpstreamMovedCommits)
	}
	if res.TestedSha != l.cmd.CandidateCommitSha || res.TestedTreeSha != l.cmd.CandidateTreeSha {
		l.t.Fatalf("tested %s/%s, want the checked candidate %s/%s", res.TestedSha, res.TestedTreeSha, l.cmd.CandidateCommitSha, l.cmd.CandidateTreeSha)
	}
	if got := l.originRev("refs/heads/main"); got != movedTo {
		l.t.Fatalf("main = %s, want it left at %s", got, movedTo)
	}
	if got := l.originRev(l.carriedRef); got != "" {
		l.t.Fatalf("a holding ref was left for a candidate that was never recorded: %s", got)
	}
}

// TestLandCandidateFastCarriesOntoADisjointMain is FAST_REBASE_AND_LAND (parallel-landing-queue.md §1.2): main moved
// under a checked candidate, nothing in the repository depends on both changes, and the candidate lands on the new tip
// with its change byte for byte as it was checked.
func TestLandCandidateFastCarriesOntoADisjointMain(t *testing.T) {
	t.Parallel()
	scopes, _ := orbitLandingScopes(t)

	// change is what a commit changes, as git records it: modes, blobs, status and path.
	change := func(t *testing.T, l *fastCarryLanding, from, to string) string {
		return mustGit(t, l.work, "diff-tree", "-r", "--no-renames", from, to)
	}

	t.Run("linear work is rebased, recorded, then pushed", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{
			"src/runner-go/existing.go": "package main\n\nvar carried = true\n",
			"src/runner-go/new.go":      "package main\n",
			"docs/design/plan.md":       "# Plan\n",
		})
		movedTo := l.moveMain(map[string]string{"src/web/src/pages/Existing.tsx": "export const a = 1;\n", "docs/mocks/x/board.html": "<p>\n"})
		started := time.Now()
		var pushFacts IntegrationJobProgressRequest
		res := l.land(func(_ context.Context, req IntegrationJobProgressRequest) (*IntegrationJobProgressResponse, error) {
			if req.Phase == "PUSH" && req.TestedSha != "" {
				pushFacts = req
				if len(l.attested) != 1 {
					t.Errorf("the push was reported with %d carries recorded, want 1", len(l.attested))
				}
				if got := l.originRev("refs/heads/main"); got != movedTo {
					t.Errorf("main was pushed to before the push was reported: %s", got)
				}
			}
			return &IntegrationJobProgressResponse{Accepted: true}, nil
		})
		if res.State != "LANDED" || res.Phase != "VERIFY" {
			t.Fatalf("result = %s/%s %s %v, want LANDED", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if took := time.Since(started); took > 90*time.Second {
			t.Fatalf("carrying took %s", took)
		}
		mustGit(t, l.work, "fetch", "--quiet", "origin")
		landed := l.originRev("refs/heads/main")
		tree := l.rev(landed + "^{tree}")
		if landed == l.cmd.CandidateCommitSha || l.rev(landed+"^") != movedTo {
			t.Fatalf("main = %s on %s, want the candidate replayed onto %s", landed, l.rev(landed+"^"), movedTo)
		}
		if got, want := change(t, l, movedTo, landed), change(t, l, l.baseSha, l.cmd.CandidateCommitSha); got != want {
			t.Fatalf("the landed change is\n%s\nand the checked one is\n%s", got, want)
		}
		if res.LandedSha != landed || res.LandedTreeSha != tree || res.TestedSha != landed || res.TestedTreeSha != tree || tree == l.cmd.CandidateTreeSha {
			t.Fatalf("landed %s/%s, tested %s/%s, want both %s/%s and not the old tree", res.LandedSha, res.LandedTreeSha, res.TestedSha, res.TestedTreeSha, landed, tree)
		}
		if len(res.Checks) != 0 {
			t.Fatalf("a carried candidate ran checks: %+v", res.Checks)
		}
		if pushFacts.TestedSha != landed || pushFacts.TestedTreeSha != tree || pushFacts.SourceSha != landed || pushFacts.TargetShaBefore != movedTo {
			t.Fatalf("the push was reported as %+v", pushFacts)
		}

		if len(l.attested) != 1 {
			t.Fatalf("%d carries were recorded, want 1", len(l.attested))
		}
		got := l.attested[0]
		if got.FromBaseSha != l.baseSha || got.ToBaseSha != movedTo ||
			got.FromCandidateCommitSha != l.cmd.CandidateCommitSha || got.FromCandidateTreeSha != l.cmd.CandidateTreeSha ||
			got.CandidateCommitSha != landed || got.CandidateTreeSha != tree {
			t.Fatalf("the carry was recorded as %+v", got)
		}
		if !sha256HexRe.MatchString(got.CandidatePatchDigest) {
			t.Fatalf("candidatePatchDigest = %q, want 64-char lowercase hex", got.CandidatePatchDigest)
		}
		proof := got.Proof
		if proof.ScopesBlobSha != l.rev(l.baseSha+":"+landingScopesFile) ||
			strings.Join(proof.CandidateScopes, ",") != "runner-go,docs-design" || proof.CandidateFilesChanged != 3 ||
			strings.Join(proof.UpstreamScopes, ",") != "web,docs-mocks" || proof.UpstreamFilesChanged != 2 ||
			strings.Join(proof.UpstreamPaths, ",") != "docs/mocks/x/board.html,src/web/src/pages/Existing.tsx" {
			t.Fatalf("proof = %+v", proof)
		}
		// Anybody can work the digests out again from the commits.
		for _, d := range []struct{ got, from, to string }{
			{proof.CandidateDeltaDigest, l.baseSha, l.cmd.CandidateCommitSha},
			{proof.CandidateDeltaDigest, movedTo, landed},
			{proof.UpstreamDeltaDigest, l.baseSha, movedTo},
		} {
			raw, err := exec.Command("git", "-C", l.work, "diff-tree", "-r", "-z", "--no-renames", d.from, d.to).Output()
			if err != nil {
				t.Fatal(err)
			}
			if want := fmt.Sprintf("%x", sha256.Sum256(raw)); d.got != want {
				t.Fatalf("digest of %s..%s = %s, want %s", d.from, d.to, d.got, want)
			}
		}
		if got := l.originRev(l.carriedRef); got != "" {
			t.Fatalf("the carried candidate's holding ref outlived its landing: %s", got)
		}
	})

	t.Run("work with a merge in it is merged", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
		// What PREPARE_CANDIDATE makes of a project branch: its work merged onto the base.
		l.checkoutNew("prepared", l.baseSha)
		mustGit(t, l.work, "merge", "--quiet", "--no-ff", "-m", "Prepare candidate cand-checked: merge project/demo", "candidate")
		l.useCandidate(t)
		movedTo := l.moveMain(map[string]string{"src/web/src/pages/Existing.tsx": "export const a = 1;\n"})
		res := l.land(nil)
		if res.State != "LANDED" {
			t.Fatalf("result = %s/%s %s %v, want LANDED", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		mustGit(t, l.work, "fetch", "--quiet", "origin")
		if got := mustGit(t, l.work, "log", "-1", "--format=%P%n%s", res.LandedSha); got != movedTo+" "+l.cmd.CandidateCommitSha+"\nCarry candidate cand-checked onto main" {
			t.Fatalf("landed %q, want a merge of the candidate onto main", got)
		}
	})

	t.Run("a landing by pull request hands over the carried commit", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
		l.cmd.LandVia, l.cmd.RequireGithubPr, l.cmd.LandingRef = landViaPullRequest, true, "refs/heads/orbit/land/carried"
		movedTo := l.moveMain(map[string]string{"src/web/src/pages/Existing.tsx": "export const a = 1;\n"})
		res := l.land(nil)
		if res.State != "PULL_REQUEST" || len(l.attested) != 1 || res.LandingRefSha != l.attested[0].CandidateCommitSha {
			t.Fatalf("result = %s/%s %v at %s, want PULL_REQUEST with the carried commit of %+v", res.State, res.ErrorCode, res.ErrorDetail, res.LandingRefSha, l.attested)
		}
		if got := l.originRev("refs/heads/main"); got != movedTo {
			t.Fatalf("main = %s, want it left at %s", got, movedTo)
		}
	})
}

func TestLandCandidateFastCarryFallsBackToTargetMoved(t *testing.T) {
	t.Parallel()
	scopes, _ := orbitLandingScopes(t)
	const migrations = "src/apiserver/prisma/migrations/"
	for _, tc := range []struct {
		name                string
		candidate, upstream string
		want                string
	}{
		{"the same path", "src/runner-go/existing.go", "src/runner-go/existing.go", fastCarryScopeOverlap},
		{"the same subsystem", "src/runner-go/new.go", "src/runner-go/other.go", fastCarryScopeOverlap},
		{"schema.prisma", "src/runner-go/new.go", "src/apiserver/prisma/schema.prisma", fastCarryGlobalInvalidator},
		{"src/shared", "src/runner-go/new.go", "src/shared/src/enums.ts", fastCarryScopeOverlap},
		{"main changes the scopes", "src/runner-go/new.go", landingScopesFile, fastCarryGlobalInvalidator},
		{"OrbitKit and the web client", "src/macos/OrbitKit/Sources/OrbitKit/A.swift", "src/web/src/pages/New.tsx", fastCarryScopeOverlap},
		{"OrbitKit and a design board", "src/macos/OrbitKit/Sources/OrbitKit/A.swift", "docs/mocks/x/board.html", fastCarryScopeOverlap},
		{"two migrations with different names", migrations + "2400_a/migration.sql", migrations + "2401_b/migration.sql", fastCarryCollisionDir},
		{"a path no scope names", "src/runner-go/new.go", "tools/new.sh", fastCarryUnmappedPath},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			l := newFastCarryLanding(t, scopes, map[string]string{tc.candidate: "the candidate's\n"})
			movedTo := l.moveMain(map[string]string{tc.upstream: "main's\n"})
			res := l.land(nil)
			l.refused(res, movedTo, tc.want)
			if len(l.attested) != 0 {
				t.Fatalf("a refused carry was recorded: %+v", l.attested)
			}
		})
	}

	// The rules are main's, as they stood when the candidate was checked. A candidate that says nothing depends on
	// anything is held to the rules it wanted to change, and one that brings the first rules has none.
	const anythingGoes = `{"version":1,"scopes":[{"id":"mine","match":["src/runner-go/**"]},{"id":"theirs","match":["**"],"exclude":["src/runner-go/**"]}]}`
	t.Run("a candidate cannot narrow the scopes it lands under", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{landingScopesFile: anythingGoes, "src/runner-go/new.go": "package main\n"})
		movedTo := l.moveMain(map[string]string{"src/apiserver/src/main.ts": "export {};\n"})
		l.refused(l.land(nil), movedTo, fastCarryGlobalInvalidator)
	})
	t.Run("a candidate cannot bring the scopes it lands under", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, "", map[string]string{landingScopesFile: anythingGoes, "src/runner-go/new.go": "package main\n"})
		movedTo := l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
		l.refused(l.land(nil), movedTo, fastCarryScopesUnreadable)
	})
	t.Run("scopes that cannot be read carry nothing", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, strings.Replace(scopes, `"version": 1`, `"version": 2`, 1), map[string]string{"src/runner-go/new.go": "package main\n"})
		movedTo := l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
		l.refused(l.land(nil), movedTo, fastCarryScopesUnreadable)
	})
	t.Run("a base main no longer holds carries nothing", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
		l.checkoutNew("rewritten", l.baseSha+"^")
		l.writeIn("src/web/src/pages/New.tsx", "export {};\n")
		movedTo := l.commit("main, rewritten")
		mustGit(t, l.work, "push", "--force", "origin", movedTo+":refs/heads/main")
		l.refused(l.land(nil), movedTo, fastCarryBaseMissing)
	})

	// Paths that do not meet can still not replay: git follows a directory that main renamed, and takes a file the
	// candidate added to the old one along. What lands has to be what was checked, so neither spelling is carried.
	const renamed = `{"version":1,"scopes":[{"id":"mine","match":["a/old/new.txt"]},{"id":"theirs","match":["a/old/one.txt","a/old/two.txt","b/**"]}]}`
	for _, tc := range []struct{ name, directoryRenames, want string }{
		{"a replay that conflicts", "conflict", fastCarryConflict},
		{"a replay that changes the candidate", "true", fastCarryPatchDrift},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			l := newFastCarryLanding(t, renamed, map[string]string{"a/old/new.txt": "new\n"})
			mustGit(t, l.work, "config", "merge.directoryRenames", tc.directoryRenames)
			mustGit(t, l.work, "mv", "a/old", "b")
			movedTo := l.moveMain(nil)
			l.refused(l.land(nil), movedTo, tc.want)
		})
	}

	t.Run("a carry the control plane refuses", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
		l.answer = func(IntegrationFastCarryAttestRequest) error {
			return &transportHTTPError{statusCode: http.StatusConflict, body: `{"code":"FAST_CARRY_REFUSED","message":"the policy changed"}`}
		}
		movedTo := l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
		l.refused(l.land(nil), movedTo, fastCarryNotRecorded)
		if len(l.attested) != 1 {
			t.Fatalf("a refusal was asked about %d times", len(l.attested))
		}
	})
}

// A landing that carries its candidate gives the line up rather than push after its ceiling, whether the time went
// before the carry was recorded or while it was.
func TestLandCandidateFastCarryStopsAtItsCeiling(t *testing.T) {
	scopes, _ := orbitLandingScopes(t)
	if fastCarryWallCeiling != 90*time.Second {
		t.Fatalf("the ceiling is %s, want 90s", fastCarryWallCeiling)
	}
	ceiling := func(t *testing.T, d time.Duration) {
		was := fastCarryWallCeiling
		fastCarryWallCeiling = d
		t.Cleanup(func() { fastCarryWallCeiling = was })
	}
	t.Run("before the carry is recorded", func(t *testing.T) {
		ceiling(t, time.Millisecond)
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
		movedTo := l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
		l.refused(l.land(nil), movedTo, fastCarryTimeout)
		if len(l.attested) != 0 {
			t.Fatalf("recorded after the ceiling: %+v", l.attested)
		}
	})
	t.Run("while it is", func(t *testing.T) {
		ceiling(t, 5*time.Second)
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
		l.answer = func(IntegrationFastCarryAttestRequest) error {
			time.Sleep(5 * time.Second)
			return nil
		}
		movedTo := l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
		res := l.land(nil)
		if res.State != "ERROR" || res.ErrorCode != "TARGET_MOVED" || res.ErrorDetail["fastCarryRefusal"] != fastCarryTimeout || len(l.attested) != 1 {
			t.Fatalf("result = %s/%s %v after %d records, want TARGET_MOVED with %s", res.State, res.ErrorCode, res.ErrorDetail, len(l.attested), fastCarryTimeout)
		}
		if got := l.originRev("refs/heads/main"); got != movedTo {
			t.Fatalf("main = %s, want it left at %s", got, movedTo)
		}
	})
}

// A control plane that cannot answer is asked again with the same carry, as the record may have been made.
func TestLandCandidateFastCarryAsksAgainForItsRecord(t *testing.T) {
	was := integrationResultRetry
	integrationResultRetry.first = 10 * time.Millisecond
	t.Cleanup(func() { integrationResultRetry = was })
	scopes, _ := orbitLandingScopes(t)
	l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
	l.answer = func(IntegrationFastCarryAttestRequest) error {
		if len(l.attested) == 1 {
			return &transportHTTPError{statusCode: http.StatusBadGateway}
		}
		return nil
	}
	l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
	res := l.land(nil)
	if res.State != "LANDED" || len(l.attested) != 2 {
		t.Fatalf("result = %s/%s %v after %d asks, want LANDED after 2", res.State, res.ErrorCode, res.ErrorDetail, len(l.attested))
	}
	if first, second := fmt.Sprintf("%+v", l.attested[0]), fmt.Sprintf("%+v", l.attested[1]); first != second {
		t.Fatalf("asked again with another carry:\n%s\n%s", first, second)
	}

	// The first ask was recorded, its answer was lost, and another runner has taken the job over by the second: that
	// runner lands the carried candidate from its holding ref, so it stays.
	l = newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
	l.answer = func(IntegrationFastCarryAttestRequest) error {
		if len(l.attested) == 1 {
			return &transportHTTPError{statusCode: http.StatusBadGateway}
		}
		return &transportHTTPError{statusCode: http.StatusConflict, body: `{"code":"STALE_CLAIM","message":"another claim holds it"}`}
	}
	movedTo := l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
	res = l.land(nil)
	if res.ErrorCode != "TARGET_MOVED" || res.ErrorDetail["fastCarryRefusal"] != fastCarryNotRecorded || len(l.attested) != 2 {
		t.Fatalf("result = %s/%s %v after %d asks, want TARGET_MOVED after 2", res.State, res.ErrorCode, res.ErrorDetail, len(l.attested))
	}
	if got := l.originRev(l.carriedRef); got != l.attested[0].CandidateCommitSha {
		t.Fatalf("the holding ref of a candidate that may have been recorded reads %q, want %s", got, l.attested[0].CandidateCommitSha)
	}
	if got := l.originRev("refs/heads/main"); got != movedTo {
		t.Fatalf("main = %s, want it left at %s", got, movedTo)
	}
}

// A carried candidate goes through the same secret scan as any other before it reaches the target.
func TestLandCandidateFastCarryScansWhatItLands(t *testing.T) {
	holdTestSecret(t, testSecretValue)
	scopes, _ := orbitLandingScopes(t)
	l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n\nconst key = \"" + testSecretValue + "\"\n"})
	movedTo := l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
	res := l.land(nil)
	if res.State != "ERROR" || res.ErrorCode != "PUSH_REJECTED" {
		t.Fatalf("result = %s/%s %v, want ERROR/PUSH_REJECTED", res.State, res.ErrorCode, res.ErrorDetail)
	}
	if got := l.originRev("refs/heads/main"); got != movedTo {
		t.Fatalf("main = %s, want it left at %s", got, movedTo)
	}
}

// TestLandCandidateFastCarryWallClockStartsAfterFetch proves that slow initial FETCH calls do not consume the
// fastCarryWallCeiling budget, while slow fast-carry execution after FETCH still fails with FAST_CARRY_TIMEOUT.
func TestLandCandidateFastCarryWallClockStartsAfterFetch(t *testing.T) {
	scopes, _ := orbitLandingScopes(t)
	ceiling := func(t *testing.T, d time.Duration) {
		was := fastCarryWallCeiling
		fastCarryWallCeiling = d
		t.Cleanup(func() { fastCarryWallCeiling = was })
	}

	installSlowUploadPack := func(t *testing.T, workDir string, delaySeconds string) {
		t.Helper()
		script := filepath.Join(t.TempDir(), "slow-upload-pack.sh")
		body := "#!/bin/sh\nsleep " + delaySeconds + "\nexec git upload-pack \"$@\"\n"
		if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
		mustGit(t, workDir, "config", "remote.origin.uploadpack", script)
	}

	t.Run("slow FETCH does not count against the ceiling", func(t *testing.T) {
		// Out of reach on any machine: when the clock started is read from the carry's deadline, not from running out of it.
		ceiling(t, time.Hour)
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
		movedTo := l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
		// Two initial fetches (upstreamRef + candidateRef) sleep 1.1s each, so a clock that starts after both starts
		// more than 2s into the landing.
		installSlowUploadPack(t, l.work, "1.1")
		var deadline time.Time
		attest := l.cmd.attestFastCarry
		l.cmd.attestFastCarry = func(ctx context.Context, req IntegrationFastCarryAttestRequest) error {
			deadline, _ = ctx.Deadline()
			return attest(ctx, req)
		}

		started := time.Now()
		res := l.land(nil)
		if res.State != "LANDED" || res.Phase != "VERIFY" {
			t.Fatalf("result = %s/%s %s %v, want LANDED/VERIFY despite slow FETCH", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if len(l.attested) != 1 {
			t.Fatalf("attested %d carries, want 1", len(l.attested))
		}
		if after := deadline.Add(-fastCarryWallCeiling).Sub(started); after < 2*time.Second {
			t.Fatalf("the carry's clock started %s into the landing, want it to start after the slow FETCH", after)
		}
		if got := l.originRev("refs/heads/main"); got != res.LandedSha || got == movedTo || got != l.attested[0].CandidateCommitSha {
			t.Fatalf("origin main = %s, landed = %s, attested = %s, movedTo = %s", got, res.LandedSha, l.attested[0].CandidateCommitSha, movedTo)
		}
		if res.LandedTreeSha != l.attested[0].CandidateTreeSha {
			t.Fatalf("landedTreeSha = %s, want attested %s", res.LandedTreeSha, l.attested[0].CandidateTreeSha)
		}
	})

	t.Run("slow fast-carry execution after FETCH still fails with FAST_CARRY_TIMEOUT", func(t *testing.T) {
		ceiling(t, 1500*time.Millisecond)
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
		movedTo := l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
		installSlowUploadPack(t, l.work, "1.1")
		l.answer = func(IntegrationFastCarryAttestRequest) error {
			time.Sleep(1700 * time.Millisecond)
			return nil
		}

		res := l.land(nil)
		if res.State != "ERROR" || res.ErrorCode != "TARGET_MOVED" || res.ErrorDetail["fastCarryRefusal"] != fastCarryTimeout {
			t.Fatalf("result = %s/%s %v, want ERROR/TARGET_MOVED with %s", res.State, res.ErrorCode, res.ErrorDetail, fastCarryTimeout)
		}
		if got := l.originRev("refs/heads/main"); got != movedTo {
			t.Fatalf("origin main = %s, want untouched at %s", got, movedTo)
		}
	})
}

// TestLandCandidateLazyScratchWorktreeCheckout proves that landCandidateOnce skips scratch worktree checkout for J2
// mismatches, ALREADY_LANDED, unchanged pushes (REMOTE, RUNNER_LOCAL, PULL_REQUEST), and refused fast-carries, and
// lazily creates the scratch worktree only when fast-carry is actually replaying commits.
func TestLandCandidateLazyScratchWorktreeCheckout(t *testing.T) {
	t.Parallel()
	scopes, _ := orbitLandingScopes(t)

	// Git on Windows lists a worktree with forward slashes and long names (C:/Users/runneradmin for RUNNER~1), so only
	// the part of the path under the temporary directory, which is this test's own, is looked for.
	registered := func(t *testing.T, repoRoot, scratch string) (bool, string) {
		t.Helper()
		own, err := filepath.Rel(os.TempDir(), scratch)
		if err != nil {
			t.Fatal(err)
		}
		list := mustGit(t, repoRoot, "worktree", "list", "--porcelain")
		return strings.Contains(list, filepath.ToSlash(own)), list
	}

	assertNoScratch := func(t *testing.T, repoRoot, scratch string) {
		t.Helper()
		if _, err := os.Stat(scratch); !os.IsNotExist(err) {
			t.Fatalf("scratch worktree %s should not have been created (stat err = %v)", scratch, err)
		}
		if found, list := registered(t, repoRoot, scratch); found {
			t.Fatalf("scratch worktree %s was registered in git worktree list:\n%s", scratch, list)
		}
		// Cleanup must remain a safe no-op when scratch was never created.
		removeIntegrationWorktree(repoRoot, scratch)
	}

	assertScratchCreated := func(t *testing.T, repoRoot, scratch string) {
		t.Helper()
		if _, err := os.Stat(filepath.Join(scratch, ".git")); err != nil {
			t.Fatalf("expected lazily checked-out scratch worktree at %s: %v", scratch, err)
		}
		if found, list := registered(t, repoRoot, scratch); !found {
			t.Fatalf("expected scratch worktree %s in git worktree list:\n%s", scratch, list)
		}
	}

	t.Run("J2 tree mismatch skips scratch worktree", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/j2.go": "package main\n"})
		l.cmd.CandidateTreeSha = strings.Repeat("a", 40)
		scratch := filepath.Join(t.TempDir(), "scratch")
		t.Cleanup(func() { removeIntegrationWorktree(l.work, scratch) })

		res := landCandidateOnce(context.Background(), l.cmd, l.work, scratch, silent, nil)
		if res.State != "ERROR" || res.ErrorCode != "LANDED_TREE_MISMATCH" {
			t.Fatalf("result = %s/%s %v, want ERROR/LANDED_TREE_MISMATCH", res.State, res.ErrorCode, res.ErrorDetail)
		}
		assertNoScratch(t, l.work, scratch)
	})

	t.Run("ALREADY_LANDED skips scratch worktree", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/already.go": "package main\n"})
		mustGit(t, l.work, "push", "origin", l.cmd.CandidateCommitSha+":refs/heads/main")
		scratch := filepath.Join(t.TempDir(), "scratch")
		t.Cleanup(func() { removeIntegrationWorktree(l.work, scratch) })

		res := landCandidateOnce(context.Background(), l.cmd, l.work, scratch, silent, nil)
		if res.State != "ALREADY_LANDED" || res.Phase != "VERIFY" {
			t.Fatalf("result = %s/%s %s %v, want ALREADY_LANDED/VERIFY", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if got := l.originRev(l.cmd.CandidateRef); got != "" {
			t.Fatalf("holding ref %s was not cleaned up: %s", l.cmd.CandidateRef, got)
		}
		assertNoScratch(t, l.work, scratch)
	})

	t.Run("unchanged remote push skips scratch worktree", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/direct.go": "package main\n"})
		scratch := filepath.Join(t.TempDir(), "scratch")
		t.Cleanup(func() { removeIntegrationWorktree(l.work, scratch) })

		res := landCandidateOnce(context.Background(), l.cmd, l.work, scratch, silent, nil)
		if res.State != "LANDED" || res.Phase != "VERIFY" {
			t.Fatalf("result = %s/%s %s %v, want LANDED/VERIFY", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if res.LandedSha != l.cmd.CandidateCommitSha || res.LandedTreeSha != l.cmd.CandidateTreeSha {
			t.Fatalf("landed = %s/%s, want %s/%s", res.LandedSha, res.LandedTreeSha, l.cmd.CandidateCommitSha, l.cmd.CandidateTreeSha)
		}
		if got := l.originRev("refs/heads/main"); got != l.cmd.CandidateCommitSha {
			t.Fatalf("origin main = %s, want %s", got, l.cmd.CandidateCommitSha)
		}
		if got := l.originRev(l.cmd.CandidateRef); got != "" {
			t.Fatalf("holding ref %s was not cleaned up: %s", l.cmd.CandidateRef, got)
		}
		assertNoScratch(t, l.work, scratch)
	})

	t.Run("unchanged RUNNER_LOCAL push skips scratch worktree", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/local.go": "package main\n"})
		mustGit(t, l.work, "update-ref", l.cmd.CandidateRef, l.cmd.CandidateCommitSha)
		l.cmd.RefAuthority = "RUNNER_LOCAL"
		scratch := filepath.Join(t.TempDir(), "scratch")
		t.Cleanup(func() { removeIntegrationWorktree(l.work, scratch) })

		res := landCandidateOnce(context.Background(), l.cmd, l.work, scratch, silent, nil)
		if res.State != "LANDED" || res.Phase != "VERIFY" {
			t.Fatalf("result = %s/%s %s %v, want LANDED/VERIFY", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if got := l.rev("refs/heads/main"); got != l.cmd.CandidateCommitSha {
			t.Fatalf("local main = %s, want %s", got, l.cmd.CandidateCommitSha)
		}
		if _, err := git(l.work, "rev-parse", "--verify", "--quiet", l.cmd.CandidateRef); err == nil {
			t.Fatalf("local holding ref %s was not cleaned up", l.cmd.CandidateRef)
		}
		assertNoScratch(t, l.work, scratch)
	})

	t.Run("unchanged PULL_REQUEST push skips scratch worktree", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/pr.go": "package main\n"})
		l.cmd.LandVia = landViaPullRequest
		l.cmd.RequireGithubPr = true
		l.cmd.LandingRef = "refs/heads/orbit/land/lazy-pr"
		scratch := filepath.Join(t.TempDir(), "scratch")
		t.Cleanup(func() { removeIntegrationWorktree(l.work, scratch) })

		res := landCandidateOnce(context.Background(), l.cmd, l.work, scratch, silent, nil)
		if res.State != "PULL_REQUEST" || res.LandingRefSha != l.cmd.CandidateCommitSha {
			t.Fatalf("result = %s/%s landingRefSha=%q, want PULL_REQUEST/%s", res.State, res.ErrorCode, res.LandingRefSha, l.cmd.CandidateCommitSha)
		}
		if got := l.originRev(l.cmd.LandingRef); got != l.cmd.CandidateCommitSha {
			t.Fatalf("origin %s = %s, want %s", l.cmd.LandingRef, got, l.cmd.CandidateCommitSha)
		}
		assertNoScratch(t, l.work, scratch)
	})

	t.Run("refused fast-carry skips scratch worktree", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
		movedTo := l.moveMain(map[string]string{"src/runner-go/other.go": "package main\n"})
		scratch := filepath.Join(t.TempDir(), "scratch")
		t.Cleanup(func() { removeIntegrationWorktree(l.work, scratch) })

		res := landCandidateOnce(context.Background(), l.cmd, l.work, scratch, silent, nil)
		l.refused(res, movedTo, fastCarryScopeOverlap)
		assertNoScratch(t, l.work, scratch)
	})

	t.Run("target moved without fast-carry skips scratch worktree", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
		l.cmd.FastCarry = nil
		l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
		scratch := filepath.Join(t.TempDir(), "scratch")
		t.Cleanup(func() { removeIntegrationWorktree(l.work, scratch) })

		res := landCandidateOnce(context.Background(), l.cmd, l.work, scratch, silent, nil)
		if res.State != "ERROR" || res.ErrorCode != "TARGET_MOVED" {
			t.Fatalf("result = %s/%s %v, want ERROR/TARGET_MOVED", res.State, res.ErrorCode, res.ErrorDetail)
		}
		if res.UpstreamMovedCommits == nil || res.UpstreamMovedCommits.Total != 1 {
			t.Fatalf("upstreamMovedCommits = %+v, want 1", res.UpstreamMovedCommits)
		}
		assertNoScratch(t, l.work, scratch)
	})

	t.Run("eligible linear fast-carry lazily creates scratch worktree and lands", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
		movedTo := l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
		scratch := filepath.Join(t.TempDir(), "scratch")
		t.Cleanup(func() { removeIntegrationWorktree(l.work, scratch) })

		res := landCandidateOnce(context.Background(), l.cmd, l.work, scratch, silent, nil)
		if res.State != "LANDED" || res.Phase != "VERIFY" {
			t.Fatalf("result = %s/%s %s %v, want LANDED/VERIFY", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		assertScratchCreated(t, l.work, scratch)
		if len(l.attested) != 1 {
			t.Fatalf("attested %d carries, want 1", len(l.attested))
		}
		landed := l.originRev("refs/heads/main")
		wantTree := l.rev(landed + "^{tree}")
		if res.LandedSha != landed || res.LandedTreeSha != wantTree || landed != l.attested[0].CandidateCommitSha || wantTree != l.attested[0].CandidateTreeSha {
			t.Fatalf("landed = %s/%s, attested = %s/%s, origin = %s/%s", res.LandedSha, res.LandedTreeSha, l.attested[0].CandidateCommitSha, l.attested[0].CandidateTreeSha, landed, wantTree)
		}
		wantDigest, err := computeCandidatePatchDigest(context.Background(), l.work, l.baseSha, l.cmd.CandidateCommitSha)
		if err != nil {
			t.Fatal(err)
		}
		gotDigest, err := computeCandidatePatchDigest(context.Background(), l.work, movedTo, landed)
		if err != nil {
			t.Fatal(err)
		}
		if gotDigest != wantDigest || l.attested[0].CandidatePatchDigest != wantDigest {
			t.Fatalf("patch digest: landed=%s attested=%s want=%s", gotDigest, l.attested[0].CandidatePatchDigest, wantDigest)
		}
		if got := l.originRev(l.carriedRef); got != "" {
			t.Fatalf("carried holding ref outlived landing: %s", got)
		}
	})

	t.Run("eligible merge fast-carry lazily creates scratch worktree and lands", func(t *testing.T) {
		t.Parallel()
		l := newFastCarryLanding(t, scopes, map[string]string{"src/runner-go/new.go": "package main\n"})
		l.checkoutNew("prepared", l.baseSha)
		mustGit(t, l.work, "merge", "--quiet", "--no-ff", "-m", "Prepare candidate cand-checked: merge project/demo", "candidate")
		l.useCandidate(t)
		movedTo := l.moveMain(map[string]string{"src/web/src/pages/New.tsx": "export {};\n"})
		scratch := filepath.Join(t.TempDir(), "scratch")
		t.Cleanup(func() { removeIntegrationWorktree(l.work, scratch) })

		res := landCandidateOnce(context.Background(), l.cmd, l.work, scratch, silent, nil)
		if res.State != "LANDED" || res.Phase != "VERIFY" {
			t.Fatalf("result = %s/%s %s %v, want LANDED/VERIFY", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		assertScratchCreated(t, l.work, scratch)
		if len(l.attested) != 1 {
			t.Fatalf("attested %d carries, want 1", len(l.attested))
		}
		landed := l.originRev("refs/heads/main")
		wantTree := l.rev(landed + "^{tree}")
		if res.LandedSha != landed || res.LandedTreeSha != wantTree {
			t.Fatalf("landed = %s/%s, origin = %s/%s", res.LandedSha, res.LandedTreeSha, landed, wantTree)
		}
		if got := mustGit(t, l.work, "log", "-1", "--format=%P%n%s", landed); got != movedTo+" "+l.cmd.CandidateCommitSha+"\nCarry candidate cand-checked onto main" {
			t.Fatalf("landed %q, want merge of candidate onto moved main", got)
		}
		wantDigest, err := computeCandidatePatchDigest(context.Background(), l.work, l.baseSha, l.cmd.CandidateCommitSha)
		if err != nil {
			t.Fatal(err)
		}
		gotDigest, err := computeCandidatePatchDigest(context.Background(), l.work, movedTo, landed)
		if err != nil {
			t.Fatal(err)
		}
		if gotDigest != wantDigest || l.attested[0].CandidatePatchDigest != wantDigest {
			t.Fatalf("patch digest: landed=%s attested=%s want=%s", gotDigest, l.attested[0].CandidatePatchDigest, wantDigest)
		}
	})
}
