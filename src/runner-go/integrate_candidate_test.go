package main

import (
	"context"
	"encoding/json"
	"fmt"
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
