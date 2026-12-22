package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Layer 3 Agent-First Landing primitives on ProjectIntegrationJob
// (docs/design/agent-first-landing.md §6.4, §7.1, §7.3, §7.5):
//
//   - PREPARE_CANDIDATE: fetches upstreamRef (baseSha) and all sourceCommits[] (refs/heads/project/<slug>
//     or refs/heads/orbit/task/<id>), merges/rebases cleanly in a scratch worktree, computes
//     candidateCommitSha + candidateTreeSha, pushes candidateCommitSha to
//     refs/heads/orbit/candidate/<candidateId>, or reports CONFLICT with conflicting paths and task attribution.
//   - LANDING_STEP_SHELL: fetches refs/heads/orbit/candidate/<candidateId>, checks out candidateCommitSha,
//     runs scripts/worktree-overlay.sh, executes the step command in optional cwd, streams redacted logs to
//     ProjectIntegrationJobLog + 30s outputMovedAt heartbeats, enforces the deterministic 30m zero-output
//     process-group kill (STEP_OUTPUT_STALLED) + 3h hard wall-clock ceiling, and enforces post-exit
//     CHECK_MUTATED_TREE.
//   - LAND_CANDIDATE: fetches the holding ref, asserts candidateCommitSha^{tree} == candidateTreeSha (J2),
//     carries the candidate onto a target that moved when the repository's rules allow it
//     (landing_fast_carry.go), runs secretPushRefusalOf, executes synchronous phase = PUSH + direct push /
//     PUSH_AS_ME (retiring the owner token right after the attempt) / GH006/GH013 or requireGithubPr fallback
//     to refs/heads/orbit/land/<landingId> (PULL_REQUEST), and cleans up holding refs on settlement.

const (
	// Operational constants for LANDING_STEP_SHELL (agent-first-landing.md §7.3): never a project form field.
	landingStepIdleOutputTimeout = 30 * time.Minute
	landingStepHardWallCeiling   = 3 * time.Hour

	stepOutputStalledCode = "STEP_OUTPUT_STALLED"
	stepWallTimeoutCode   = "STEP_WALL_TIMEOUT"

	taskHoldingRefPrefix = "refs/heads/orbit/task/"

	// Bounded diff metadata emitted by PREPARE_CANDIDATE for Policy Gate Turn 1.
	prepareCandidateMaxChangedPaths = 500
	prepareCandidateMaxDiffStat     = 8 * 1024
	prepareCandidateMaxDiffExcerpt  = 24 * 1024
	prepareCandidateTruncatedMarker = "\n... [diff truncated]"
)

// candidateHoldingRefFor returns the holding ref `refs/heads/orbit/candidate/<candidateId>` named by cmd.
func candidateHoldingRefFor(cmd IntegrationJobCommand) string {
	if ref := strings.TrimSpace(cmd.CandidateRef); ref != "" {
		return ref
	}
	if id := strings.TrimSpace(cmd.CandidateID); id != "" {
		return candidateHoldingRefPrefix + id
	}
	return ""
}

func isValidCandidateHoldingRef(ref string) bool {
	return strings.HasPrefix(ref, candidateHoldingRefPrefix) && len(ref) > len(candidateHoldingRefPrefix)
}

// prepareCandidateOnce executes one PREPARE_CANDIDATE job (agent-first-landing.md §7.1).
func prepareCandidateOnce(stop context.Context, cmd IntegrationJobCommand, repoRoot, scratch string, report integrationReporter, progress *integrationProgress) integrationResult {
	remote := cmd.RemoteName
	if remote == "" {
		remote = "origin"
	}
	local := cmd.RefAuthority == "RUNNER_LOCAL"
	upstreamRef := firstNonEmpty(strings.TrimSpace(cmd.UpstreamRef), strings.TrimSpace(cmd.TargetRef))
	candidateRef := candidateHoldingRefFor(cmd)
	if !isValidCandidateHoldingRef(candidateRef) {
		return errorResult("FETCH", "FETCH_FAILED", map[string]any{
			"candidateId":  cmd.CandidateID,
			"candidateRef": candidateRef,
			"detail":       "PREPARE_CANDIDATE requires a holding ref under refs/heads/orbit/candidate/",
		})
	}
	if upstreamRef == "" {
		return errorResult("FETCH", "BASE_REF_NOT_FOUND", map[string]any{
			"detail": "PREPARE_CANDIDATE requires upstreamRef",
		})
	}

	sources := cmd.CandidateSourceCommits
	if len(sources) == 0 && (strings.TrimSpace(cmd.SourceSha) != "" || strings.TrimSpace(cmd.SourceRef) != "") {
		sources = []IntegrationCandidateSourceCommit{{
			Sha: strings.TrimSpace(cmd.SourceSha),
			Ref: strings.TrimSpace(cmd.SourceRef),
		}}
	}
	if len(sources) == 0 {
		return errorResult("FETCH", "SOURCE_BRANCH_MISSING", map[string]any{
			"detail": "PREPARE_CANDIDATE requires at least one source commit or ref",
		})
	}

	// ── FETCH ────────────────────────────────────────────────────────────────────────────────
	report("FETCH", nil)
	if !local {
		if err := integrationFetch(repoRoot, remote, upstreamRef); err != nil {
			return fetchRefFailure("FETCH", repoRoot, remote, upstreamRef, err, "BASE_REF_NOT_FOUND")
		}
	}
	baseSha, err := integrationTip(repoRoot, remote, upstreamRef, local)
	if err != nil || !fullSha.MatchString(strings.ToLower(strings.TrimSpace(baseSha))) {
		return errorResult("FETCH", "BASE_REF_NOT_FOUND", map[string]any{
			"ref": upstreamRef, "detail": errText(err),
		})
	}
	baseSha = strings.ToLower(strings.TrimSpace(baseSha))

	type resolvedSource struct {
		taskID string
		sha    string
		ref    string
	}
	fetchedRefs := map[string]bool{}
	resolved := make([]resolvedSource, 0, len(sources))
	for _, src := range sources {
		ref := strings.TrimSpace(src.Ref)
		sha := strings.ToLower(strings.TrimSpace(src.Sha))
		if !local && ref != "" && !fetchedRefs[ref] {
			if err := integrationFetch(repoRoot, remote, ref); err != nil {
				return fetchRefFailure("FETCH", repoRoot, remote, ref, err, "SOURCE_BRANCH_MISSING")
			}
			fetchedRefs[ref] = true
		}
		if sha != "" {
			if !fullSha.MatchString(sha) {
				return errorResult("FETCH", "WORK_COMMIT_MISSING", map[string]any{
					"sha": src.Sha, "ref": ref, "taskId": src.TaskID,
					"detail": fmt.Sprintf("source commit %q is not a 40-hex commit SHA", src.Sha),
				})
			}
			if _, probe := git(repoRoot, "rev-parse", "--verify", "--quiet", sha+"^{commit}"); probe != nil {
				return errorResult("FETCH", "WORK_COMMIT_MISSING", map[string]any{
					"sha": sha, "ref": ref, "taskId": src.TaskID,
					"detail": "source commit " + sha + " is not in this runner's repository",
				})
			}
		} else {
			if ref == "" {
				return errorResult("FETCH", "SOURCE_BRANCH_MISSING", map[string]any{
					"taskId": src.TaskID,
					"detail": "source entry has neither sha nor ref",
				})
			}
			tip, tipErr := integrationTip(repoRoot, remote, ref, local)
			if tipErr != nil || !fullSha.MatchString(strings.ToLower(strings.TrimSpace(tip))) {
				return errorResult("FETCH", "SOURCE_BRANCH_MISSING", map[string]any{
					"ref": ref, "taskId": src.TaskID, "detail": errText(tipErr),
				})
			}
			sha = strings.ToLower(strings.TrimSpace(tip))
		}
		resolved = append(resolved, resolvedSource{taskID: src.TaskID, sha: sha, ref: ref})
	}

	result := integrationResult{
		SourceSha:       resolved[len(resolved)-1].sha,
		TargetShaBefore: baseSha,
		UpstreamSha:     baseSha,
	}

	if err := addIntegrationWorktree(stop, repoRoot, scratch, baseSha); err != nil {
		if stop.Err() != nil {
			return integrationStoppedResult(stop, "FETCH")
		}
		return errorResult("FETCH", "FETCH_FAILED", map[string]any{
			"detail": "could not stage a candidate scratch worktree: " + gitStderr(err),
		})
	}

	// ── MERGE / REBASE ───────────────────────────────────────────────────────────────────────
	current := baseSha
	appliedAny := false
	for _, src := range resolved {
		if stop.Err() != nil {
			return integrationStoppedResult(stop, "MERGE")
		}
		if isAncestor(scratch, src.sha, current) {
			continue
		}
		fork, _ := git(scratch, "merge-base", src.sha, current)
		merges, _ := git(scratch, "rev-list", "--merges", fork+".."+src.sha)
		useRebase := len(resolved) == 1 && !strings.HasPrefix(src.ref, "refs/heads/project/") && strings.TrimSpace(merges) == "" && fork != ""
		if useRebase {
			report("REBASE", nil)
			rebased, conflicts, rebaseErr := integrationRebase(scratch, current, fork, src.sha)
			if rebaseErr != nil {
				result.State, result.Phase, result.Conflicts = "CONFLICT", "REBASE", conflicts
				result.ErrorDetail = candidateConflictDetail(src.taskID, src.sha, src.ref, conflicts)
				return result
			}
			if rebased != current {
				current = strings.ToLower(strings.TrimSpace(rebased))
				appliedAny = true
			}
		} else {
			report("MERGE", nil)
			label := firstNonEmpty(src.ref, shortSha(src.sha))
			merged, conflicts, mergeErr := integrationMerge(scratch, src.sha,
				fmt.Sprintf("Prepare candidate %s: merge %s", firstNonEmpty(cmd.CandidateID, cmd.JobID), label))
			if mergeErr != nil {
				result.State, result.Phase, result.Conflicts = "CONFLICT", "MERGE", conflicts
				result.ErrorDetail = candidateConflictDetail(src.taskID, src.sha, src.ref, conflicts)
				return result
			}
			current = strings.ToLower(strings.TrimSpace(merged))
			appliedAny = true
		}
	}

	if !appliedAny || current == baseSha {
		result.State, result.Phase = "ALREADY_LANDED", "MERGE"
		return result
	}

	treeSha, err := git(scratch, "rev-parse", current+"^{tree}")
	if err != nil || !fullSha.MatchString(strings.ToLower(strings.TrimSpace(treeSha))) {
		result.State, result.Phase, result.ErrorCode = "ERROR", "MERGE", "CHECK_MUTATED_TREE"
		result.ErrorDetail = map[string]any{"detail": "could not read candidate tree: " + errText(err)}
		return result
	}
	treeSha = strings.ToLower(strings.TrimSpace(treeSha))
	patchDigest, err := computeCandidatePatchDigest(stop, scratch, baseSha, current)
	if err != nil {
		result.State, result.Phase, result.ErrorCode = "ERROR", "MERGE", "PREPARE_ERROR"
		result.ErrorDetail = map[string]any{"detail": "could not compute candidate patch digest: " + errText(err)}
		return result
	}
	result.TestedSha = current
	result.TestedTreeSha = treeSha
	result.CandidatePatchDigest = patchDigest
	if ahead, err := git(scratch, "rev-list", "--count", baseSha+".."+current); err == nil {
		if n, convErr := strconv.Atoi(strings.TrimSpace(ahead)); convErr == nil {
			result.AheadOfUpstream = &n
		}
	}
	redactor := cmd.outputRedactor
	if redactor == nil {
		redactor = progress.redactor()
	}
	changedPaths, filesChanged, diffStat, diffExcerpt := prepareCandidateDiffMetadata(scratch, baseSha, current, redactor)
	if filesChanged > 0 || len(changedPaths) > 0 {
		result.FilesChanged = &filesChanged
		result.ChangedPaths = changedPaths
	}
	if diffStat != "" {
		result.DiffStat = diffStat
	}
	if diffExcerpt != "" {
		result.DiffExcerpt = diffExcerpt
	}

	// ── PUSH holding ref `refs/heads/orbit/candidate/<candidateId>` ──────────────────────────
	report("PUSH", nil)
	if stopped, ok := askBeforePush(stop, progress, integrationPushFacts{
		TestedSha: current, TestedTreeSha: treeSha,
		SourceSha: result.SourceSha, TargetShaBefore: baseSha,
	}); !ok {
		return stopped
	}
	if local {
		if _, err := git(repoRoot, "update-ref", candidateRef, current); err != nil {
			result.State, result.Phase, result.ErrorCode = "ERROR", "PUSH", "PUSH_REJECTED"
			result.ErrorDetail = map[string]any{"candidateRef": candidateRef, "detail": clip(gitStderr(err), 2000)}
			return result
		}
	} else {
		if _, err := networkGit(scratch, networkGitTimeout, "push", remote, current+":"+candidateRef); err != nil {
			result.State, result.Phase, result.ErrorCode = "ERROR", "PUSH", "PUSH_REJECTED"
			result.ErrorDetail = map[string]any{"candidateRef": candidateRef, "detail": clip(gitStderr(err), 2000)}
			return result
		}
	}

	// ── VERIFY holding ref read-back ─────────────────────────────────────────────────────────
	report("VERIFY", nil)
	var readBack string
	if local {
		readBack, err = git(repoRoot, "rev-parse", "--verify", "--quiet", candidateRef+"^{commit}")
	} else {
		readBack, err = remoteRefSha(scratch, remote, candidateRef)
	}
	readBack = strings.ToLower(strings.TrimSpace(readBack))
	if err != nil || readBack != current {
		result.State, result.Phase, result.ErrorCode = "ERROR", "VERIFY", "LANDED_TREE_MISMATCH"
		result.ErrorDetail = map[string]any{
			"candidateRef": candidateRef,
			"expectedSha":  current,
			"actualSha":    readBack,
			"detail":       errText(err),
		}
		return result
	}
	result.State, result.Phase = "READY", "VERIFY"
	return result
}

func candidateConflictDetail(taskID, sha, ref string, conflicts []string) map[string]any {
	detail := map[string]any{
		"conflictSha": sha,
		"conflicts":   conflicts,
	}
	if ref != "" {
		detail["conflictRef"] = ref
	}
	if taskID != "" {
		detail["taskId"] = taskID
		detail["conflictTaskId"] = taskID
	}
	return detail
}

// prepareCandidateDiffMetadata computes changedPaths, diffStat, and a redacted, cleanly bounded
// unified diff excerpt between baseSha and candidateSha for Policy Gate Turn 1 context.
func prepareCandidateDiffMetadata(
	scratch, baseSha, candidateSha string,
	redactor *integrationOutputRedactor,
) (changedPaths []string, filesChanged int, diffStat string, diffExcerpt string) {
	if filesOut, err := git(scratch, "diff", "--name-only", baseSha, candidateSha); err == nil && filesOut != "" {
		seen := map[string]bool{}
		for _, line := range strings.Split(filesOut, "\n") {
			p := strings.TrimSpace(strings.TrimSuffix(line, "\r"))
			if p == "" || seen[p] {
				continue
			}
			seen[p] = true
			filesChanged++
			if len(changedPaths) < prepareCandidateMaxChangedPaths {
				changedPaths = append(changedPaths, p)
			}
		}
	}
	if statOut, err := git(scratch, "diff", "--stat", "--no-color", baseSha, candidateSha); err == nil && statOut != "" {
		cleaned := strings.ReplaceAll(statOut, "\x00", "")
		if redactor != nil {
			cleaned = redactor.redact(cleaned)
		}
		diffStat = truncateDiffUTF8(cleaned, prepareCandidateMaxDiffStat)
	}
	if rawDiff, err := git(scratch, "diff", "--unified=3", "--no-color", baseSha, candidateSha); err == nil && rawDiff != "" {
		cleaned := strings.ReplaceAll(rawDiff, "\x00", "")
		if redactor != nil {
			cleaned = redactor.redact(cleaned)
		}
		diffExcerpt = truncateDiffUTF8(cleaned, prepareCandidateMaxDiffExcerpt)
	}
	return changedPaths, filesChanged, diffStat, diffExcerpt
}

// truncateDiffUTF8 caps s to at most maxBytes bytes without splitting a UTF-8 rune, preferring a
// newline boundary when possible and appending prepareCandidateTruncatedMarker when truncated.
func truncateDiffUTF8(s string, maxBytes int) string {
	if len(s) <= maxBytes || maxBytes <= 0 {
		return s
	}
	budget := maxBytes - len(prepareCandidateTruncatedMarker)
	if budget <= 0 {
		return prepareCandidateTruncatedMarker[:maxBytes]
	}
	cut := budget
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	if nl := strings.LastIndexByte(s[:cut], '\n'); nl > budget/2 {
		cut = nl
	}
	return s[:cut] + prepareCandidateTruncatedMarker
}

// landingStepShellOnce executes one LANDING_STEP_SHELL job (agent-first-landing.md §6.4, §7.1, §7.3).
func landingStepShellOnce(stop context.Context, cmd IntegrationJobCommand, repoRoot, scratch string, report integrationReporter, progress *integrationProgress) integrationResult {
	remote := cmd.RemoteName
	if remote == "" {
		remote = "origin"
	}
	local := cmd.RefAuthority == "RUNNER_LOCAL"
	candidateRef := candidateHoldingRefFor(cmd)
	candidateCommitSha := strings.ToLower(strings.TrimSpace(cmd.CandidateCommitSha))
	if !fullSha.MatchString(candidateCommitSha) {
		return errorResult("FETCH", "WORK_COMMIT_MISSING", map[string]any{
			"candidateCommitSha": cmd.CandidateCommitSha,
			"detail":             "LANDING_STEP_SHELL requires an exact 40-hex candidateCommitSha",
		})
	}
	if cmd.ShellStep == nil || strings.TrimSpace(cmd.ShellStep.Command) == "" {
		return errorResult("CHECK", "CHECK_TREE_UNPREPARED", map[string]any{
			"planStepId": cmd.PlanStepID,
			"detail":     "LANDING_STEP_SHELL requires a non-empty shellStep.command",
		})
	}

	// ── FETCH ────────────────────────────────────────────────────────────────────────────────
	report("FETCH", nil)
	if candidateRef != "" && !local {
		if err := integrationFetch(repoRoot, remote, candidateRef); err != nil {
			return fetchRefFailure("FETCH", repoRoot, remote, candidateRef, err, "BASE_REF_NOT_FOUND")
		}
	}
	if _, err := git(repoRoot, "rev-parse", "--verify", "--quiet", candidateCommitSha+"^{commit}"); err != nil {
		return errorResult("FETCH", "WORK_COMMIT_MISSING", map[string]any{
			"candidateRef":       candidateRef,
			"candidateCommitSha": candidateCommitSha,
			"detail":             "candidate commit " + candidateCommitSha + " is not in this runner's repository",
		})
	}
	actualTreeSha, err := git(repoRoot, "rev-parse", candidateCommitSha+"^{tree}")
	if err != nil || !fullSha.MatchString(strings.ToLower(strings.TrimSpace(actualTreeSha))) {
		return errorResult("FETCH", "LANDED_TREE_MISMATCH", map[string]any{
			"candidateCommitSha": candidateCommitSha,
			"detail":             "could not read candidate tree: " + errText(err),
		})
	}
	actualTreeSha = strings.ToLower(strings.TrimSpace(actualTreeSha))
	if expectedTree := strings.ToLower(strings.TrimSpace(cmd.CandidateTreeSha)); expectedTree != "" && actualTreeSha != expectedTree {
		return errorResult("FETCH", "LANDED_TREE_MISMATCH", map[string]any{
			"candidateCommitSha": candidateCommitSha,
			"expectedTree":       expectedTree,
			"actualTree":         actualTreeSha,
		})
	}

	result := integrationResult{
		SourceSha:     candidateCommitSha,
		TestedSha:     candidateCommitSha,
		TestedTreeSha: actualTreeSha,
	}

	// §6.4.1: a step the plan put in a sandbox runs there, on the commit's bare tree, and never on this host.
	if cmd.ShellStep.Sandbox != nil {
		return landingStepShellInSandbox(stop, cmd, repoRoot, scratch, result, report, progress)
	}

	if err := addIntegrationWorktree(stop, repoRoot, scratch, candidateCommitSha); err != nil {
		if stop.Err() != nil {
			return integrationStoppedResult(stop, "FETCH")
		}
		return errorResult("FETCH", "FETCH_FAILED", map[string]any{
			"detail": "could not stage candidate step worktree: " + gitStderr(err),
		})
	}

	// ── CHECK: worktree-overlay.sh + step command ────────────────────────────────────────────
	report("CHECK", nil)
	if err := prepareIntegrationTree(stop, scratch, progress); err != nil {
		if stopped, ok := integrationStopResult(err, "CHECK"); ok {
			return stopped
		}
		markUnprepared(&result, err)
		return result
	}

	execDir, err := resolveCandidateStepCwd(scratch, cmd.ShellStep.Cwd)
	if err != nil {
		result.State, result.Phase, result.ErrorCode = "ERROR", "CHECK", "CHECK_TREE_UNPREPARED"
		result.ErrorDetail = map[string]any{
			"planStepId": cmd.PlanStepID,
			"cwd":        cmd.ShellStep.Cwd,
			"detail":     err.Error(),
		}
		return result
	}

	expectedExit := 0
	if cmd.ShellStep.ExpectedExitCode != nil {
		expectedExit = *cmd.ShellStep.ExpectedExitCode
	}
	idleLimit := cmd.idleOutputTimeout
	if idleLimit <= 0 {
		idleLimit = landingStepIdleOutputTimeout
	}
	hardCeiling := landingStepWallCeiling(cmd)

	started := time.Now()
	const wireCheckName = "LANDING_CHECK"
	currentCheck := &IntegrationJobCurrentCheck{
		Name:          wireCheckName,
		Index:         1,
		Count:         1,
		BudgetSeconds: int(hardCeiling / time.Second),
		StartedAt:     started.UTC().Format(time.RFC3339Nano),
	}
	output, runErr, stopErr, limitCause := runIntegrationCommandWithIdleLimit(
		stop, execDir, cmd.ShellStep.Command, idleLimit, hardCeiling,
		func(out *integrationOutput) {
			if progress != nil {
				progress.beginStep("CHECK", "", currentCheck, out)
				progress.uploadOutput(out, IntegrationJobOutputCheck{Name: wireCheckName, Index: 1})
			}
		},
	)
	if progress != nil {
		progress.endStep()
	}

	outcome := IntegrationCheckResult{
		Name:             wireCheckName,
		Command:          cmd.ShellStep.Command,
		ExpectedExitCode: expectedExit,
		DurationMs:       time.Since(started).Milliseconds(),
		OutputTail:       output.text(progress.redactor()),
	}
	if stopErr != nil {
		return integrationStepEnded(stopErr, "CHECK")
	}

	if limited, ok := landingStepLimitResult(cmd, result, &outcome, output, limitCause, idleLimit, hardCeiling, progress); ok {
		return limited
	}

	var exitErr *exec.ExitError
	switch {
	case runErr == nil:
		zero := 0
		outcome.ExitCode = &zero
	case errors.As(runErr, &exitErr):
		code := exitErr.ExitCode()
		if code >= 0 {
			outcome.ExitCode = &code
		}
	default:
		outcome.OutputTail = tailOf(outcome.OutputTail+"\n"+runErr.Error(), integrationOutputTail)
	}
	addFailureLines(&outcome, output, 1, progress)
	result.Checks = []IntegrationCheckResult{outcome}

	// Post-exit CHECK_MUTATED_TREE (agent-first-landing.md §6.4, §9.2): verify HEAD and tracked tree
	// are completely untouched by the shell step before accepting a pass (or even a failure).
	head, _ := git(scratch, "rev-parse", "HEAD")
	head = strings.ToLower(strings.TrimSpace(head))
	dirty, _ := git(scratch, "status", "--porcelain", "--untracked-files=no")
	if head != candidateCommitSha || strings.TrimSpace(dirty) != "" {
		result.State, result.Phase, result.ErrorCode = "ERROR", "CHECK", checkMutatedTreeCode
		result.ErrorDetail = map[string]any{
			"planStepId": cmd.PlanStepID,
			"head":       head,
			"expected":   candidateCommitSha,
			"dirty":      clip(dirty, 2000),
		}
		return result
	}

	if outcome.ExitCode == nil || *outcome.ExitCode != expectedExit {
		// §3.1: a command that ran and exited wrong is run again in the baseline view, so the control plane can tell
		// a red already on the base from one this candidate brought. One that never produced an exit code is not.
		if outcome.ExitCode != nil && strings.TrimSpace(cmd.BaselineSha) != "" {
			baseline, stopErr := landingStepBaseline(stop, cmd, scratch, expectedExit, idleLimit, hardCeiling, progress)
			if stopErr != nil {
				return integrationStepEnded(stopErr, "CHECK")
			}
			result.Checks[0].Baseline = baseline
		}
		result.State, result.Phase = "CHECK_FAILED", "CHECK"
		return result
	}
	result.State, result.Phase = "READY", "CHECK"
	return result
}

// landingStepBaseline runs the failed step's command again in the baseline view
// (docs/landing-agent-first-design.md §3.1): in the same scratch worktree, HEAD stays the candidate commit while the
// index and the files become the base commit's tree. A plain checkout of the base would not ask the same question:
// a command scoped to "the files the candidate changed" reads them from `git diff <base> HEAD`, which is empty there,
// so it would pass vacuously and every red would look new. Here that diff still names the candidate's files, and
// their content is the base's.
//
// It answers why there is nothing to compare (Error) rather than failing the job: the step failed either way, and
// a baseline that could not be built only means the control plane cannot call it pre-existing. stopErr is set
// when the job itself was stopped while the baseline ran.
func landingStepBaseline(stop context.Context, cmd IntegrationJobCommand, scratch string, expectedExit int, idleLimit, hardCeiling time.Duration, progress *integrationProgress) (baseline *IntegrationCheckBaseline, stopErr error) {
	baseSha := strings.ToLower(strings.TrimSpace(cmd.BaselineSha))
	baseline = &IntegrationCheckBaseline{BaseSha: baseSha}
	notComparable := func(detail string) (*IntegrationCheckBaseline, error) {
		baseline.Error = clip(detail, 1000)
		return baseline, nil
	}
	if !fullSha.MatchString(baseSha) {
		return notComparable("baselineSha is not an exact 40-hex commit")
	}
	baseTree, err := git(scratch, "rev-parse", "--verify", "--quiet", baseSha+"^{tree}")
	if err != nil {
		return notComparable("base commit " + baseSha + " is not in this runner's repository")
	}
	baseTree = strings.ToLower(strings.TrimSpace(baseTree))
	if _, err := git(scratch, "read-tree", "--reset", "-u", baseTree); err != nil {
		return notComparable("could not stage the base tree under the candidate HEAD: " + gitStderr(err))
	}
	if detail := landingBaselineViewDrift(scratch, cmd.CandidateCommitSha, baseTree); detail != "" {
		return notComparable("the baseline view does not hold the base tree: " + detail)
	}
	execDir, err := resolveCandidateStepCwd(scratch, cmd.ShellStep.Cwd)
	if err != nil {
		return notComparable("in the base tree, " + err.Error())
	}

	started := time.Now()
	const wireCheckName = "LANDING_CHECK"
	currentCheck := &IntegrationJobCurrentCheck{
		Name:          wireCheckName,
		Index:         1,
		Count:         1,
		BudgetSeconds: int(hardCeiling / time.Second),
		StartedAt:     started.UTC().Format(time.RFC3339Nano),
	}
	output, runErr, stopErr, limitCause := runIntegrationCommandWithIdleLimit(
		stop, execDir, cmd.ShellStep.Command, idleLimit, hardCeiling,
		func(out *integrationOutput) {
			if progress != nil {
				uploadBaselineHeading(progress, baseSha)
				progress.beginStep("CHECK", "", currentCheck, out)
				progress.uploadOutput(out, IntegrationJobOutputCheck{Name: wireCheckName, Index: 1})
			}
		},
	)
	if progress != nil {
		progress.endStep()
	}
	if stopErr != nil {
		return nil, stopErr
	}
	switch {
	case errors.Is(limitCause, errStepOutputStalled):
		return notComparable(fmt.Sprintf("the baseline run produced no output for %s and was killed", idleLimit))
	case errors.Is(limitCause, errStepHardCeiling):
		return notComparable(fmt.Sprintf("the baseline run exceeded the %s ceiling and was killed", hardCeiling))
	}
	var exitErr *exec.ExitError
	run := IntegrationCheckResult{Name: wireCheckName, ExpectedExitCode: expectedExit, OutputTail: output.text(progress.redactor())}
	switch {
	case runErr == nil:
		zero := 0
		run.ExitCode = &zero
	case errors.As(runErr, &exitErr) && exitErr.ExitCode() >= 0:
		code := exitErr.ExitCode()
		run.ExitCode = &code
	default:
		return notComparable("the baseline run produced no exit code: " + runErr.Error())
	}
	// The same failure section the candidate's tail ends with, so the two tails are read alike.
	addFailureLines(&run, output, 1, progress)
	if detail := landingBaselineViewDrift(scratch, cmd.CandidateCommitSha, baseTree); detail != "" {
		return notComparable("the command changed the baseline view: " + detail)
	}
	baseline.ExitCode = run.ExitCode
	baseline.DurationMs = time.Since(started).Milliseconds()
	baseline.OutputTail = run.OutputTail
	return baseline, nil
}

// landingBaselineHeading opens the baseline run's part of a step's log.
const landingBaselineHeading = "Baseline view: the same command with the base tree's files under the candidate HEAD, base"

// uploadBaselineHeading puts the heading in the step's log, so the baseline's output reads apart from the candidate's.
func uploadBaselineHeading(progress *integrationProgress, baseSha string) {
	if progress == nil {
		return
	}
	heading := newIntegrationOutput()
	progress.uploadOutput(heading, IntegrationJobOutputCheck{Name: "LANDING_CHECK", Index: 1})
	_, _ = heading.Write([]byte("\n" + landingBaselineHeading + " " + shortSha(baseSha) + "\n"))
	heading.closeSink()
}

// landingBaselineViewDrift is how the scratch worktree differs from the baseline view, or "" when it is the view:
// HEAD the candidate commit, the index the base tree, and no tracked file changed against the index.
func landingBaselineViewDrift(scratch, candidateCommitSha, baseTree string) string {
	head, _ := git(scratch, "rev-parse", "HEAD")
	if !strings.EqualFold(strings.TrimSpace(head), strings.TrimSpace(candidateCommitSha)) {
		return "HEAD is " + strings.TrimSpace(head) + ", not the candidate commit"
	}
	index, err := git(scratch, "write-tree")
	if err != nil {
		return "could not read the index: " + gitStderr(err)
	}
	if strings.ToLower(strings.TrimSpace(index)) != baseTree {
		return "the index holds tree " + strings.TrimSpace(index) + ", not the base tree " + baseTree
	}
	// A file touched but not changed is not a change: refresh the index's stat data before asking.
	_, _ = git(scratch, "update-index", "-q", "--refresh")
	if changed, _ := git(scratch, "diff-files", "--name-only"); strings.TrimSpace(changed) != "" {
		return "tracked files differ from the base tree: " + clip(strings.TrimSpace(changed), 500)
	}
	return ""
}

// landingStepWallCeiling is the wall-clock ceiling a LANDING_STEP_SHELL runs under (§7.3): the step's declared
// timeoutSeconds when it has one, never past the 3-hour default, which applies when it declares none. A test's
// hardWallCeiling still overrides both.
func landingStepWallCeiling(cmd IntegrationJobCommand) time.Duration {
	if cmd.hardWallCeiling > 0 {
		return cmd.hardWallCeiling
	}
	if cmd.ShellStep != nil && cmd.ShellStep.TimeoutSeconds > 0 {
		declared := time.Duration(cmd.ShellStep.TimeoutSeconds) * time.Second
		if declared < landingStepHardWallCeiling {
			return declared
		}
	}
	return landingStepHardWallCeiling
}

// landingStepLimitResult is a step the idle-output kill or the wall-clock ceiling ended (§7.3), wherever it ran: on the
// host its process group was killed, in a sandbox its command was (landingStepShellInSandbox). ok is false when
// neither limit ended it.
func landingStepLimitResult(cmd IntegrationJobCommand, result integrationResult, outcome *IntegrationCheckResult, output *integrationOutput, limitCause error, idleLimit, hardCeiling time.Duration, progress *integrationProgress) (integrationResult, bool) {
	switch {
	case errors.Is(limitCause, errStepOutputStalled):
		outcome.TimedOut = true
		addFailureLines(outcome, output, 1, progress)
		result.Checks = []IntegrationCheckResult{*outcome}
		result.State, result.Phase, result.ErrorCode = "CHECK_FAILED", "CHECK", stepOutputStalledCode
		result.ErrorDetail = map[string]any{
			"planStepId":         cmd.PlanStepID,
			"stepName":           cmd.ShellStep.Name,
			"idleTimeoutSeconds": int(idleLimit / time.Second),
			"idleTimeoutMs":      idleLimit.Milliseconds(),
			"outputTail":         outcome.OutputTail,
			"detail":             fmt.Sprintf("step produced zero stdout/stderr bytes for %s; process group killed", idleLimit),
		}
		return result, true
	case errors.Is(limitCause, errStepHardCeiling):
		outcome.TimedOut = true
		addFailureLines(outcome, output, 1, progress)
		result.Checks = []IntegrationCheckResult{*outcome}
		result.State, result.Phase, result.ErrorCode = "CHECK_FAILED", "CHECK", stepWallTimeoutCode
		result.ErrorDetail = map[string]any{
			"planStepId":         cmd.PlanStepID,
			"stepName":           cmd.ShellStep.Name,
			"wallCeilingSeconds": int(hardCeiling / time.Second),
			"outputTail":         outcome.OutputTail,
			"detail":             fmt.Sprintf("step exceeded %s hard wall-clock ceiling; process group killed", hardCeiling),
		}
		return result, true
	}
	return result, false
}

// resolveCandidateStepCwd resolves optional shellStep.cwd relative to the candidate scratch worktree,
// rejecting paths that escape the scratch root or do not exist as directories.
func resolveCandidateStepCwd(scratch, cwd string) (string, error) {
	cwd = strings.TrimSpace(cwd)
	if cwd == "" || cwd == "." {
		return scratch, nil
	}
	if filepath.IsAbs(cwd) {
		return "", fmt.Errorf("shellStep.cwd must be relative to the repository root, got %q", cwd)
	}
	absScratch, err := filepath.Abs(scratch)
	if err != nil {
		return "", err
	}
	joined := filepath.Join(absScratch, filepath.FromSlash(cwd))
	rel, err := filepath.Rel(absScratch, joined)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("shellStep.cwd %q escapes the candidate worktree", cwd)
	}
	info, err := os.Stat(joined)
	if err != nil || !info.IsDir() {
		return "", fmt.Errorf("shellStep.cwd %q is not an existing directory in the candidate worktree", cwd)
	}
	return joined, nil
}

// runIntegrationCommandWithIdleLimit runs a shell step command with deterministic zero-output
// process-group kill (idleLimit) and an absolute wall-clock ceiling (hardCeiling). Every byte
// written to stdout or stderr resets the idle timer; silence for idleLimit or total duration past
// hardCeiling cancels the step context and kills the entire process group.
func runIntegrationCommandWithIdleLimit(
	stop context.Context,
	dir, command string,
	idleLimit, hardCeiling time.Duration,
	onStart func(*integrationOutput),
) (*integrationOutput, error, error, error) {
	return runStepWithIdleLimit(stop, idleLimit, hardCeiling, onStart,
		func(ctx context.Context, onStart func(*integrationOutput)) (*integrationOutput, error, error) {
			return runIntegrationCommand(ctx, dir, command, onStart)
		})
}

// runStepWithIdleLimit is the two limits around any step command: run is handed the step's context, which the idle
// timer or the ceiling cancels, and must end the command when it is cancelled.
func runStepWithIdleLimit(
	stop context.Context,
	idleLimit, hardCeiling time.Duration,
	onStart func(*integrationOutput),
	run func(ctx context.Context, onStart func(*integrationOutput)) (*integrationOutput, error, error),
) (*integrationOutput, error, error, error) {
	stepCtx, cancelStep := context.WithCancelCause(stop)
	defer cancelStep(nil)

	if hardCeiling > 0 {
		hardTimer := time.AfterFunc(hardCeiling, func() {
			cancelStep(errStepHardCeiling)
		})
		defer hardTimer.Stop()
	}

	doneWatch := make(chan struct{})
	var watchDone chan struct{}
	output, runErr, stopErr := run(stepCtx, func(out *integrationOutput) {
		if onStart != nil {
			onStart(out)
		}
		if idleLimit > 0 {
			watchDone = make(chan struct{})
			go func() {
				defer close(watchDone)
				timer := time.NewTimer(idleLimit)
				defer timer.Stop()
				for {
					select {
					case <-doneWatch:
						return
					case <-stepCtx.Done():
						return
					case <-out.writeNotify:
						if !timer.Stop() {
							select {
							case <-timer.C:
							default:
							}
						}
						timer.Reset(idleLimit)
					case <-timer.C:
						cancelStep(errStepOutputStalled)
						return
					}
				}
			}()
		}
	})
	close(doneWatch)
	if watchDone != nil {
		<-watchDone
	}
	cause := context.Cause(stepCtx)
	if errors.Is(cause, errStepOutputStalled) || errors.Is(cause, errStepHardCeiling) {
		return output, runErr, stopErr, cause
	}
	return output, runErr, stopErr, nil
}

// landCandidateOnce executes one LAND_CANDIDATE job (agent-first-landing.md §7.1, §7.5).
func landCandidateOnce(stop context.Context, cmd IntegrationJobCommand, repoRoot, scratch string, report integrationReporter, progress *integrationProgress) integrationResult {
	started := time.Now()
	remote := cmd.RemoteName
	if remote == "" {
		remote = "origin"
	}
	local := cmd.RefAuthority == "RUNNER_LOCAL"
	upstreamRef := firstNonEmpty(strings.TrimSpace(cmd.UpstreamRef), strings.TrimSpace(cmd.TargetRef))
	candidateRef := candidateHoldingRefFor(cmd)
	candidateCommitSha := strings.ToLower(strings.TrimSpace(cmd.CandidateCommitSha))
	candidateTreeSha := strings.ToLower(strings.TrimSpace(cmd.CandidateTreeSha))

	if !isValidCandidateHoldingRef(candidateRef) {
		return errorResult("FETCH", "FETCH_FAILED", map[string]any{
			"candidateId":  cmd.CandidateID,
			"candidateRef": candidateRef,
			"detail":       "LAND_CANDIDATE requires a holding ref under refs/heads/orbit/candidate/",
		})
	}
	if upstreamRef == "" {
		return errorResult("FETCH", "BASE_REF_NOT_FOUND", map[string]any{
			"detail": "LAND_CANDIDATE requires upstreamRef",
		})
	}
	if !fullSha.MatchString(candidateCommitSha) || !fullSha.MatchString(candidateTreeSha) {
		return errorResult("FETCH", "LANDED_TREE_MISMATCH", map[string]any{
			"candidateCommitSha": cmd.CandidateCommitSha,
			"candidateTreeSha":   cmd.CandidateTreeSha,
			"detail":             "LAND_CANDIDATE requires exact 40-hex candidateCommitSha and candidateTreeSha",
		})
	}

	// ── FETCH ────────────────────────────────────────────────────────────────────────────────
	report("FETCH", nil)
	if !local {
		if err := integrationFetch(repoRoot, remote, upstreamRef); err != nil {
			return fetchRefFailure("FETCH", repoRoot, remote, upstreamRef, err, "BASE_REF_NOT_FOUND")
		}
		if err := integrationFetch(repoRoot, remote, candidateRef); err != nil {
			return fetchRefFailure("FETCH", repoRoot, remote, candidateRef, err, "SOURCE_BRANCH_MISSING")
		}
	}
	upstreamSha, err := integrationTip(repoRoot, remote, upstreamRef, local)
	if err != nil || !fullSha.MatchString(strings.ToLower(strings.TrimSpace(upstreamSha))) {
		return errorResult("FETCH", "BASE_REF_NOT_FOUND", map[string]any{
			"ref": upstreamRef, "detail": errText(err),
		})
	}
	upstreamSha = strings.ToLower(strings.TrimSpace(upstreamSha))

	holdingTip, err := integrationTip(repoRoot, remote, candidateRef, local)
	if err != nil || !fullSha.MatchString(strings.ToLower(strings.TrimSpace(holdingTip))) {
		return errorResult("FETCH", "SOURCE_BRANCH_MISSING", map[string]any{
			"ref": candidateRef, "detail": errText(err),
		})
	}
	holdingTip = strings.ToLower(strings.TrimSpace(holdingTip))
	if holdingTip != candidateCommitSha {
		return errorResult("FETCH", "LANDED_TREE_MISMATCH", map[string]any{
			"candidateRef": candidateRef,
			"expectedSha":  candidateCommitSha,
			"actualSha":    holdingTip,
			"detail":       "holding ref does not point to the verified candidateCommitSha",
		})
	}

	result := integrationResult{
		SourceSha:       candidateCommitSha,
		TargetShaBefore: upstreamSha,
		UpstreamSha:     upstreamSha,
		TestedSha:       candidateCommitSha,
	}
	result.UnknownPushes = checkUnknownPushes(repoRoot, upstreamSha, cmd.UnknownPushes)

	if err := addIntegrationWorktree(stop, repoRoot, scratch, candidateCommitSha); err != nil {
		if stop.Err() != nil {
			return integrationStoppedResult(stop, "FETCH")
		}
		return errorResult("FETCH", "FETCH_FAILED", map[string]any{
			"detail": "could not stage candidate land worktree: " + gitStderr(err),
		})
	}

	// ── J2: verified tree == landed tree ─────────────────────────────────────────────────────
	actualTreeSha, err := git(scratch, "rev-parse", candidateCommitSha+"^{tree}")
	actualTreeSha = strings.ToLower(strings.TrimSpace(actualTreeSha))
	if err != nil || actualTreeSha != candidateTreeSha {
		result.State, result.Phase, result.ErrorCode = "ERROR", "VERIFY", "LANDED_TREE_MISMATCH"
		result.ErrorDetail = map[string]any{
			"candidateCommitSha": candidateCommitSha,
			"expectedTree":       candidateTreeSha,
			"actualTree":         actualTreeSha,
		}
		return result
	}
	result.TestedTreeSha = candidateTreeSha

	// Already on upstream: settle without pushing and clean up holding refs.
	if isAncestor(scratch, candidateCommitSha, upstreamSha) {
		cleanupCandidateHoldingRefs(repoRoot, scratch, remote, candidateRef, cmd.CandidateSourceCommits, local)
		result.State, result.Phase = "ALREADY_LANDED", "VERIFY"
		return result
	}

	// Upstream moved out from under candidateCommitSha before push: carry the candidate onto the new tip when
	// nothing depends on both changes, and otherwise report TARGET_MOVED so Smart Catch-Up (D3) creates a child
	// candidate there, saying why it was not carried.
	targetMoved := func(refusal *fastCarryRefusal) integrationResult {
		result.State, result.Phase, result.ErrorCode = "ERROR", "PUSH", "TARGET_MOVED"
		fromSha := strings.TrimSpace(cmd.UpstreamShaChecked)
		if fromSha == "" {
			fromSha, _ = git(scratch, "merge-base", candidateCommitSha, upstreamSha)
			fromSha = strings.TrimSpace(fromSha)
		}
		if fromSha != "" && fromSha != upstreamSha {
			result.UpstreamMovedCommits = movedCommits(repoRoot, fromSha, upstreamSha)
		}
		result.ErrorDetail = map[string]any{
			"detail": fmt.Sprintf("%s moved to %s and is no longer an ancestor of candidate %s",
				upstreamRef, shortSha(upstreamSha), shortSha(candidateCommitSha)),
		}
		if refusal != nil {
			logln("integration job", cmd.JobID, "did not carry its candidate:", refusal.Code, refusal.Detail)
			result.ErrorDetail["fastCarryRefusal"] = refusal.Code
			result.ErrorDetail["fastCarryDetail"] = refusal.Detail
		}
		return result
	}
	var carried *carriedCandidate
	if !isAncestor(scratch, upstreamSha, candidateCommitSha) {
		if cmd.FastCarry == nil || cmd.attestFastCarry == nil {
			return targetMoved(nil)
		}
		report("REBASE", nil)
		var refusal *fastCarryRefusal
		carried, refusal = fastCarryCandidate(stop, started, cmd, repoRoot, scratch, remote, upstreamRef, upstreamSha, local)
		if stop.Err() != nil {
			return integrationStoppedResult(stop, "REBASE")
		}
		if refusal != nil {
			return targetMoved(refusal)
		}
		// From here on this job lands the carried candidate, held to its own tree like any other.
		candidateRef, candidateCommitSha, candidateTreeSha = carried.ref, carried.commitSha, carried.treeSha
		result.SourceSha, result.TestedSha, result.TestedTreeSha = candidateCommitSha, candidateCommitSha, candidateTreeSha
	}

	// ── Synchronous PUSH boundary ────────────────────────────────────────────────────────────
	report("PUSH", nil)
	if stopped, ok := askBeforePush(stop, progress, integrationPushFacts{
		TestedSha: candidateCommitSha, TestedTreeSha: candidateTreeSha,
		SourceSha: candidateCommitSha, TargetShaBefore: upstreamSha,
	}); !ok {
		return stopped
	}

	// Secret scan before any push (direct or PR branch).
	if refusal := landingSecretPushRefusal(repoRoot, remote, local, upstreamSha, []string{candidateCommitSha}, upstreamSha); refusal != "" {
		result.State, result.Phase, result.ErrorCode = "ERROR", "PUSH", "PUSH_REJECTED"
		result.ErrorDetail = map[string]any{"detail": refusal}
		return result
	}

	// The last look at the clock before anything reaches the target. The carried candidate is checked again too.
	if carried != nil && time.Since(started) > fastCarryWallCeiling {
		overdue := fastCarryOverdue()
		result.State, result.Phase, result.ErrorCode = "ERROR", "PUSH", "TARGET_MOVED"
		result.ErrorDetail = map[string]any{"detail": overdue.Detail, "fastCarryRefusal": overdue.Code}
		return result
	}

	viaPullRequest := landsCandidateThroughPullRequest(cmd, local)
	// Hard guardrail requireGithubPr (§7.5) or already-open Orbit PR goes straight to landingRef.
	if cmd.RequireGithubPr && !local {
		if strings.TrimSpace(cmd.LandingRef) == "" {
			result.State, result.Phase, result.ErrorCode = "ERROR", "PUSH", "PUSH_PROTECTED"
			result.ErrorDetail = map[string]any{
				"detail": "requireGithubPr is enabled but no landingRef was provided",
			}
			return result
		}
		return toLandingBranch(result, cmd, scratch, remote, candidateCommitSha, candidateTreeSha, upstreamSha, "")
	}
	if viaPullRequest && cmd.PullRequestOpen {
		return toLandingBranch(result, cmd, scratch, remote, candidateCommitSha, candidateTreeSha, upstreamSha, "")
	}

	// Direct push (or PUSH_AS_ME with immediate token retirement after the single push attempt).
	owner, refusal := ownerCredentialForJob(cmd, scratch, remote, viaPullRequest, progress)
	if refusal != "" {
		return toLandingBranch(result, cmd, scratch, remote, candidateCommitSha, candidateTreeSha, upstreamSha, refusal)
	}
	usedOwner := owner != nil
	mergeLock.Lock()
	unlockCheckout := lockMainCheckout(repoRoot)
	ownerSaid, pushErr := pushIntegrationTarget(owner, repoRoot, scratch, remote, upstreamRef, candidateCommitSha, upstreamSha, local)
	if pushErr == nil {
		advanceLocalRef(repoRoot, upstreamRef, candidateCommitSha)
	}
	unlockCheckout()
	mergeLock.Unlock()
	// Retire the owner's token immediately after the push attempt completes.
	retireOwnerCredential(owner, progress)

	if pushErr != nil && usedOwner {
		if refusal, ok := ownerPushRefusal(ownerSaid, pushErr); ok {
			return toLandingBranch(result, cmd, scratch, remote, candidateCommitSha, candidateTreeSha, upstreamSha, refusal)
		}
	}
	if pushErr != nil {
		stderr := gitStderr(pushErr)
		if (cmd.LandVia != "" || viaPullRequest) && isProtectedRefusal(stderr) {
			if viaPullRequest {
				return toLandingBranch(result, cmd, scratch, remote, candidateCommitSha, candidateTreeSha, upstreamSha, githubRefusalWords(stderr))
			}
			return protectedPushResult(result, stderr)
		}
		result.State, result.Phase = "ERROR", "PUSH"
		if isNonFastForward(stderr) {
			result.ErrorCode = "TARGET_MOVED"
			if movedTo := refreshedUpstreamTip(repoRoot, remote, upstreamRef, local); movedTo != "" && movedTo != upstreamSha {
				result.UpstreamMovedCommits = movedCommits(repoRoot, upstreamSha, movedTo)
			}
		} else {
			result.ErrorCode = "PUSH_REJECTED"
		}
		result.ErrorDetail = map[string]any{"detail": clip(stderr, 2000)}
		return result
	}

	// ── VERIFY ───────────────────────────────────────────────────────────────────────────────
	report("VERIFY", nil)
	if !local {
		if err := integrationFetch(repoRoot, remote, upstreamRef); err != nil {
			result.State, result.Phase, result.ErrorCode = "ERROR", "VERIFY", "LANDED_TREE_MISMATCH"
			result.ErrorDetail = map[string]any{"detail": "could not read the upstream back: " + gitStderr(err)}
			return result
		}
	}
	landed, _ := integrationTip(repoRoot, remote, upstreamRef, local)
	landed = strings.ToLower(strings.TrimSpace(landed))
	landedTree, _ := git(repoRoot, "rev-parse", landed+"^{tree}")
	landedTree = strings.ToLower(strings.TrimSpace(landedTree))
	if landed != candidateCommitSha || landedTree != candidateTreeSha {
		result.State, result.Phase, result.ErrorCode = "ERROR", "VERIFY", "LANDED_TREE_MISMATCH"
		result.ErrorDetail = map[string]any{
			"expectedSha":  candidateCommitSha,
			"actualSha":    landed,
			"expectedTree": candidateTreeSha,
			"actualTree":   landedTree,
		}
		return result
	}

	// Best-effort cleanup of holding refs on settlement (never fails an already-verified LANDED result).
	cleanupCandidateHoldingRefs(repoRoot, scratch, remote, candidateRef, cmd.CandidateSourceCommits, local)

	result.LandedSha = landed
	result.LandedTreeSha = landedTree
	if usedOwner {
		result.PushedAs, result.BypassedRules = pushedAsOwner, bypassedRulesOf(ownerSaid)
	}
	result.State, result.Phase = "LANDED", "VERIFY"
	return result
}

// retireOwnerCredential scrubs the owner's Push-as-me token from memory immediately after its
// single LAND_CANDIDATE push attempt so the secret cannot outlive the push boundary.
func retireOwnerCredential(owner *orbitGitCredential, progress *integrationProgress) {
	if owner != nil {
		owner.Password = ""
	}
	if progress != nil {
		if progress.owner != nil {
			progress.owner.Password = ""
		}
		progress.owner = nil
	}
}

// cleanupCandidateHoldingRefs removes refs/heads/orbit/candidate/<id> and any task holding refs
// (refs/heads/orbit/task/<id>) once a candidate has settled. Never touches upstream or project refs.
func cleanupCandidateHoldingRefs(repoRoot, scratch, remote, candidateRef string, sources []IntegrationCandidateSourceCommit, local bool) {
	refs := make([]string, 0, 1+len(sources))
	seen := map[string]bool{}
	add := func(ref string) {
		ref = strings.TrimSpace(ref)
		if ref == "" || seen[ref] {
			return
		}
		if !strings.HasPrefix(ref, candidateHoldingRefPrefix) && !strings.HasPrefix(ref, taskHoldingRefPrefix) {
			return
		}
		seen[ref] = true
		refs = append(refs, ref)
	}
	add(candidateRef)
	for _, src := range sources {
		add(src.Ref)
	}
	for _, ref := range refs {
		if local {
			_, _ = git(repoRoot, "update-ref", "-d", ref)
			continue
		}
		_, _ = networkGit(scratch, networkGitTimeout, "push", remote, ":"+ref)
		branch := strings.TrimPrefix(ref, "refs/heads/")
		_, _ = git(repoRoot, "update-ref", "-d", "refs/remotes/"+remote+"/"+branch)
	}
}

// prepareCandidateAndRetireRefs is a PREPARE_CANDIDATE job: the prepare itself, then the deletion of the
// holding refs of candidates that settled without landing, which the command names (RetiredCandidateRefs).
// Nothing else deletes those refs: a LANDED candidate's are removed by its LAND_CANDIDATE, but a candidate
// superseded by a policy re-gate or a catch-up, cancelled, declined or failed never runs another job. The
// deletion runs whatever the prepare came to, so a conflict does not keep the refs alive, and never for a
// job that will not be answered.
func prepareCandidateAndRetireRefs(stop context.Context, cmd IntegrationJobCommand, repoRoot, scratch string, report integrationReporter, progress *integrationProgress) integrationResult {
	result := prepareCandidateOnce(stop, cmd, repoRoot, scratch, report, progress)
	if result.Interrupted || result.Stopped || stop.Err() != nil || len(cmd.RetiredCandidateRefs) == 0 {
		return result
	}
	remote := cmd.RemoteName
	if remote == "" {
		remote = "origin"
	}
	result.RetiredCandidateRefsDeleted = deleteRetiredCandidateRefs(repoRoot, remote, cmd.RetiredCandidateRefs, candidateHoldingRefFor(cmd), cmd.RefAuthority == "RUNNER_LOCAL")
	return result
}

// deleteRetiredCandidateRefs deletes refs from the remote (or, RUNNER_LOCAL, from repoRoot) and answers the
// ones that are gone afterwards, deleted now or already absent. Only refs under refs/heads/orbit/candidate/
// are touched, never own (the job's own holding ref). A ref the remote could not be asked about, or
// still holds, is left out of the answer, so the control plane names it again on a later prepare.
func deleteRetiredCandidateRefs(repoRoot, remote string, refs []string, own string, local bool) []string {
	wanted := make([]string, 0, len(refs))
	seen := map[string]bool{}
	for _, ref := range refs {
		ref = strings.TrimSpace(ref)
		if !isValidCandidateHoldingRef(ref) || ref == own || seen[ref] {
			continue
		}
		seen[ref] = true
		wanted = append(wanted, ref)
	}
	if len(wanted) == 0 {
		return nil
	}
	if local {
		gone := make([]string, 0, len(wanted))
		for _, ref := range wanted {
			_, _ = git(repoRoot, "update-ref", "-d", ref)
			if _, err := git(repoRoot, "rev-parse", "--verify", "--quiet", ref); err != nil {
				gone = append(gone, ref)
			}
		}
		return gone
	}
	present, err := remoteRefsPresent(repoRoot, remote, wanted)
	if err != nil {
		return nil
	}
	deletions := make([]string, 0, len(present))
	for _, ref := range wanted {
		if present[ref] {
			deletions = append(deletions, ":"+ref)
		}
	}
	if len(deletions) > 0 {
		// Not atomic: one ref the remote refuses leaves the others deleted, and the read-back says which.
		_, _ = networkGit(repoRoot, networkGitTimeout, append([]string{"push", remote}, deletions...)...)
		if present, err = remoteRefsPresent(repoRoot, remote, wanted); err != nil {
			return nil
		}
	}
	gone := make([]string, 0, len(wanted))
	for _, ref := range wanted {
		if present[ref] {
			continue
		}
		gone = append(gone, ref)
		_, _ = git(repoRoot, "update-ref", "-d", "refs/remotes/"+remote+"/"+strings.TrimPrefix(ref, "refs/heads/"))
	}
	return gone
}

// remoteRefsPresent reads which of refs the remote holds, in one ls-remote.
func remoteRefsPresent(dir, remote string, refs []string) (map[string]bool, error) {
	out, err := networkGit(dir, networkGitTimeout, append([]string{"ls-remote", remote}, refs...)...)
	if err != nil {
		return nil, err
	}
	asked := map[string]bool{}
	for _, ref := range refs {
		asked[ref] = true
	}
	present := map[string]bool{}
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 2 && asked[fields[1]] {
			present[fields[1]] = true
		}
	}
	return present, nil
}
