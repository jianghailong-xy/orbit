package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"
)

// FAST_REBASE_AND_LAND (docs/design/parallel-landing-queue.md §1.2, §3.9): the target moved from the base a candidate
// was checked on (M1) to a new tip (M2), and the repository's own landingScopesFile, as it stood at M1, says nothing
// depends on both changes. The candidate (C1) is then replayed onto M2 (C2) and lands without running its checks again.
//
// What makes that safe to call checked:
//
//   - every path the candidate changed comes out of the replay with the same blobs, modes and status it had, so C2's
//     tree is M2 with exactly the change that was checked;
//   - before anything reaches the target, the control plane records C2 as a candidate of its own, carried from C1, and
//     this job as that candidate's landing. What is pushed and read back is held to C2's tree, as any landing is (J2).
//
// Any doubt ends in a refusal, and the job reports TARGET_MOVED as it always did: the line is given up at once and the
// candidate is checked again outside it.

// landingFastCarryCapabilityV1 says this runner can do that. A control plane offers it (IntegrationJobCommand.FastCarry)
// to no other.
const landingFastCarryCapabilityV1 = "landing-fast-carry/v1"

// fastCarryWallCeiling is how long a landing that carries its candidate may hold the line before its push, counted from
// when the fast-carry phase begins (after the initial FETCH). A variable so that a test can run out of it.
var fastCarryWallCeiling = 90 * time.Second

const (
	// fastCarryRefused is the control plane's answer to a carry that it does not record.
	fastCarryRefused = "FAST_CARRY_REFUSED"

	fastCarryBaseMissing = "FAST_CARRY_BASE_NOT_IN_TARGET"
	fastCarryConflict    = "FAST_CARRY_CONFLICT"
	fastCarryPatchDrift  = "FAST_CARRY_PATCH_DRIFT"
	fastCarryNotRecorded = "FAST_CARRY_NOT_RECORDED"
	fastCarryTimeout     = "FAST_CARRY_TIMEOUT"
	fastCarryGitFailed   = "FAST_CARRY_GIT_FAILED"

	// fastCarryMaxPaths bounds the target's changed paths a proof lists; its count and digest cover all of them.
	fastCarryMaxPaths = 200
	// fastCarryCleanupTimeout bounds taking an unused holding ref back while the landing still holds the line.
	fastCarryCleanupTimeout = 15 * time.Second
)

// carriedCandidate is the commit a carry made, once the control plane has recorded it as what this job lands.
type carriedCandidate struct {
	ref       string
	commitSha string
	treeSha   string
}

// landingDelta is what changed from one commit to another: git's raw record of every path (both modes, both blobs and
// the status), and the paths alone.
type landingDelta struct {
	raw   string
	paths []string
}

func (d landingDelta) digest() string {
	sum := sha256.Sum256([]byte(d.raw))
	return hex.EncodeToString(sum[:])
}

func readLandingDelta(ctx context.Context, dir, from, to string) (landingDelta, error) {
	// No renames: a moved file is a path removed and a path added, and both have to be in a scope.
	raw, err := gitCtx(ctx, dir, "diff-tree", "-r", "-z", "--no-renames", "--ignore-submodules=none", from, to)
	if err != nil {
		return landingDelta{}, err
	}
	delta := landingDelta{raw: raw}
	if raw == "" {
		return delta, nil
	}
	// ":<mode> <mode> <blob> <blob> <status>" NUL "<path>" NUL, over and over.
	fields := strings.Split(strings.TrimSuffix(raw, "\x00"), "\x00")
	if len(fields)%2 != 0 {
		return landingDelta{}, fmt.Errorf("git diff-tree answered %d fields, not pairs", len(fields))
	}
	for i := 0; i < len(fields); i += 2 {
		if !strings.HasPrefix(fields[i], ":") {
			return landingDelta{}, fmt.Errorf("git diff-tree answered %q where a change record belongs", clip(fields[i], 80))
		}
		delta.paths = append(delta.paths, fields[i+1])
	}
	return delta, nil
}

func fastCarryOverdue() *fastCarryRefusal {
	return refuseFastCarry(fastCarryTimeout, "the candidate was not carried within %s", fastCarryWallCeiling)
}

// fastCarryCandidate evaluates whether cmd's candidate may be carried onto upstreamSha using repoRoot's object DB,
// checks out scratch lazily only when it is ready to replay commits, and answers the carried candidate recorded by
// the control plane and on its holding ref — or why the candidate has to be checked again.
// started is when the fast-carry phase began (after initial FETCH). A job that stops ends it too, as a refusal: the
// caller looks at stop first.
func fastCarryCandidate(stop context.Context, started time.Time, cmd IntegrationJobCommand, repoRoot, scratch, remote, upstreamRef, upstreamSha string, local bool) (*carriedCandidate, *fastCarryRefusal) {
	deadline := started.Add(fastCarryWallCeiling)
	ctx, cancel := context.WithDeadline(stop, deadline)
	defer cancel()
	offer := *cmd.FastCarry
	baseSha := strings.ToLower(strings.TrimSpace(offer.BaseSha))
	candidateSha := strings.ToLower(strings.TrimSpace(cmd.CandidateCommitSha))
	refuse := func(code string, err error) (*carriedCandidate, *fastCarryRefusal) {
		if ctx.Err() != nil {
			return nil, fastCarryOverdue()
		}
		return nil, refuseFastCarry(code, "%s", clip(gitStderr(err), 2000))
	}
	if !isValidCandidateHoldingRef(offer.CandidateRef) {
		return refuse(fastCarryNotRecorded, fmt.Errorf("%q is not a candidate's holding ref", offer.CandidateRef))
	}
	if !fullSha.MatchString(baseSha) || !isAncestor(repoRoot, baseSha, upstreamSha) || !isAncestor(repoRoot, baseSha, candidateSha) {
		return refuse(fastCarryBaseMissing, fmt.Errorf("%s, which the candidate was checked on, is not in both %s and the candidate",
			firstNonEmpty(shortSha(baseSha), "the base"), upstreamRef))
	}

	// The rules, as they stood on the target when the candidate was checked.
	rulesBlob, err := gitCtx(ctx, repoRoot, "rev-parse", "--verify", baseSha+":"+landingScopesFile)
	if err != nil {
		return refuse(fastCarryScopesUnreadable, err)
	}
	rules, err := gitCtx(ctx, repoRoot, "cat-file", "blob", rulesBlob)
	if err != nil {
		return refuse(fastCarryScopesUnreadable, err)
	}
	scopes, err := parseLandingScopes(rules)
	if err != nil {
		return refuse(fastCarryScopesUnreadable, fmt.Errorf("%s at %s: %w", landingScopesFile, shortSha(baseSha), err))
	}
	checked, err := readLandingDelta(ctx, repoRoot, baseSha, candidateSha)
	if err != nil {
		return refuse(fastCarryGitFailed, err)
	}
	checkedPatchDigest, err := computeCandidatePatchDigest(ctx, repoRoot, baseSha, candidateSha)
	if err != nil {
		return refuse(fastCarryGitFailed, err)
	}
	moved, err := readLandingDelta(ctx, repoRoot, baseSha, upstreamSha)
	if err != nil {
		return refuse(fastCarryGitFailed, err)
	}
	candidateScopes, upstreamScopes, refusal := scopes.compare(checked.paths, moved.paths)
	if refusal != nil {
		return nil, refusal
	}

	// The replay, the way PREPARE_CANDIDATE built the candidate: linear work is rebased, anything with a merge in it is
	// merged. The commits are the user's, as those were. Only now — after every pre-replay check has passed — stage the
	// scratch worktree.
	if err := requireGitIdentity(repoRoot); err != nil {
		return refuse(fastCarryGitFailed, err)
	}
	merges, err := gitCtx(ctx, repoRoot, "rev-list", "--merges", "-n", "1", baseSha+".."+candidateSha)
	if err != nil {
		return refuse(fastCarryGitFailed, err)
	}
	startSha := candidateSha
	if merges != "" {
		startSha = upstreamSha
	}
	if err := addIntegrationWorktree(ctx, repoRoot, scratch, startSha); err != nil {
		return refuse(fastCarryGitFailed, err)
	}
	if merges == "" {
		_, err = gitCtx(ctx, scratch, "rebase", "--onto", upstreamSha, baseSha)
	} else {
		_, err = gitCtx(ctx, scratch, "merge", "--no-ff", "-m",
			fmt.Sprintf("Carry candidate %s onto %s", firstNonEmpty(cmd.CandidateID, cmd.JobID), strings.TrimPrefix(upstreamRef, "refs/heads/")), candidateSha)
	}
	if err != nil {
		return refuse(fastCarryConflict, err)
	}
	carriedSha, err := gitCtx(ctx, scratch, "rev-parse", "HEAD")
	if err != nil {
		return refuse(fastCarryGitFailed, err)
	}
	carriedTree, err := gitCtx(ctx, scratch, "rev-parse", "HEAD^{tree}")
	if err != nil {
		return refuse(fastCarryGitFailed, err)
	}
	carried, err := readLandingDelta(ctx, scratch, upstreamSha, carriedSha)
	if err != nil {
		return refuse(fastCarryGitFailed, err)
	}
	if carried.raw != checked.raw {
		return refuse(fastCarryPatchDrift, fmt.Errorf("the candidate changes %d paths on %s and %d on %s, or not to the same content",
			len(checked.paths), shortSha(baseSha), len(carried.paths), shortSha(upstreamSha)))
	}
	carriedPatchDigest, err := computeCandidatePatchDigest(ctx, scratch, upstreamSha, carriedSha)
	if err != nil {
		return refuse(fastCarryGitFailed, err)
	}
	if carriedPatchDigest != checkedPatchDigest {
		return refuse(fastCarryPatchDrift, fmt.Errorf("the candidate patch digest changed from %s on %s to %s on %s",
			checkedPatchDigest[:min(12, len(checkedPatchDigest))], shortSha(baseSha),
			carriedPatchDigest[:min(12, len(carriedPatchDigest))], shortSha(upstreamSha)))
	}

	// On its holding ref before it is recorded: the runner that takes this job over, should this one die after the
	// record, fetches it from there. Forced, because a claim that died before the record may have left its own there.
	if local {
		_, err = gitCtx(ctx, repoRoot, "update-ref", offer.CandidateRef, carriedSha)
	} else {
		_, err = networkGit(scratch, time.Until(deadline), "push", remote, "+"+carriedSha+":"+offer.CandidateRef)
	}
	if err != nil {
		return refuse(fastCarryNotRecorded, err)
	}
	request := IntegrationFastCarryAttestRequest{
		FromBaseSha: baseSha, ToBaseSha: upstreamSha,
		FromCandidateCommitSha: candidateSha, FromCandidateTreeSha: strings.ToLower(strings.TrimSpace(cmd.CandidateTreeSha)),
		CandidateCommitSha: carriedSha, CandidateTreeSha: carriedTree,
		CandidatePatchDigest: carriedPatchDigest,
		Proof: IntegrationFastCarryProof{
			ScopesBlobSha:         rulesBlob,
			CandidateScopes:       candidateScopes,
			CandidateFilesChanged: len(checked.paths),
			CandidateDeltaDigest:  checked.digest(),
			UpstreamScopes:        upstreamScopes,
			UpstreamFilesChanged:  len(moved.paths),
			UpstreamDeltaDigest:   moved.digest(),
			UpstreamPaths:         append([]string{}, moved.paths[:min(len(moved.paths), fastCarryMaxPaths)]...),
		},
	}
	for attempt := 1; ; attempt++ {
		if err = cmd.attestFastCarry(ctx, request); err == nil {
			logln("integration job", cmd.JobID, "carried its candidate from", shortSha(baseSha), "onto", shortSha(upstreamSha), "as", shortSha(carriedSha))
			return &carriedCandidate{ref: offer.CandidateRef, commitSha: carriedSha, treeSha: carriedTree}, nil
		}
		if ctx.Err() != nil || !integrationResultWorthSendingAgain(err) {
			break
		}
		// Asking again is safe: the same carry answers as it did the first time.
		integrationResultRetry.sleep(ctx, integrationResultRetry.wait(attempt))
	}
	// This carry was refused, so nothing will ever fetch the holding ref: it goes, if it is still this carry's. After
	// anything else, a claim that moved on included, an earlier ask may have been recorded without its answer arriving.
	// Whoever lands the candidate then fetches it from there, and the ref is retired with the candidate.
	var answered *transportHTTPError
	if errors.As(err, &answered) && answered.code() == fastCarryRefused {
		if local {
			_, _ = git(repoRoot, "update-ref", "-d", offer.CandidateRef, carriedSha)
		} else {
			_, _ = networkGit(scratch, fastCarryCleanupTimeout, "push", "--force-with-lease="+offer.CandidateRef+":"+carriedSha,
				remote, ":"+offer.CandidateRef)
		}
	}
	return refuse(fastCarryNotRecorded, err)
}
