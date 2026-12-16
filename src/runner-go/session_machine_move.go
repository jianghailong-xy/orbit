package main

import (
	"context"
	"errors"
	"time"
)

// The server asks for a push on the final lease confirmation. Both the inbox and
// heartbeat ends pass through it. MOVED alone also covers moving to another
// workspace, which must never publish the session's code.
type MoveSyncReport struct {
	MoveSyncID    string `json:"moveSyncId,omitempty"`
	MoveSyncRef   string `json:"moveSyncRef,omitempty"`
	MoveSyncSha   string `json:"moveSyncSha,omitempty"`
	MoveSyncError string `json:"moveSyncError,omitempty"`
}

func sessionMoveRef(id string) string {
	return "refs/orbit/session-move/" + publicID(id)
}

// Keep network operations inside the server's release wait. Do not forward git
// stderr (which can include remote URLs and credentials) to the move dialog.
const moveGitTimeout = 30 * time.Second

func moveGitError(operation string, err error) string {
	switch {
	case errors.Is(err, errGitAuthFailed):
		return "Could not " + operation + " because authentication with origin failed."
	case errors.Is(err, context.DeadlineExceeded):
		return "Timed out trying to " + operation + "."
	default:
		return "Could not " + operation + ". Check the workspace's origin and permissions."
	}
}

func pushReleasedSession(ctx context.Context, id string, job *ClaimedSession, release *RunFinalizeRequest) MoveSyncReport {
	report := MoveSyncReport{MoveSyncID: id}
	wt := job.WT
	switch {
	case wt == nil || wt.Branch == "" || isCandidateCommit(job) || isLandingReadOnlySession(job):
		report.MoveSyncError = "This session has no writable Git branch to move."
	case release.CaptureError != "" || release.WorktreeDirty || release.WorktreeDetached || !checkoutWorkIsCaptured(wt):
		report.MoveSyncError = "The session's work could not all be saved on its branch."
	case release.WorktreeBranch != "" && release.WorktreeBranch != wt.Branch:
		report.MoveSyncError = "The checkout is on a different branch. Switch back to the session branch first."
	default:
		// branchSha intentionally omits the park checkpoint. Push the actual
		// commit by ID so the SHA reported is exactly the one we sent.
		report.MoveSyncRef = sessionMoveRef(job.SessionID)
		report.MoveSyncSha, report.MoveSyncError = pushMoveTip(ctx, wt, report.MoveSyncRef)
	}
	return report
}

func pushMoveTip(ctx context.Context, wt *Worktree, ref string) (string, string) {
	repo := wt.RepoDir
	if url, err := git(repo, "remote", "get-url", "origin"); err != nil || url == "" {
		return "", "The workspace repository has no origin remote."
	}
	tip := unboundedWorktreeGitOps.localBranchSha(repo, wt.Branch)
	if !fullSha.MatchString(tip) {
		return "", "Could not read the session branch on this machine."
	}
	if refusal := secretPushRefusal(repo, tip, "--remotes=origin"); refusal != "" {
		return "", refusal
	}
	ctx, cancel := context.WithTimeout(ctx, moveGitTimeout)
	defer cancel()
	// A refused switch may have left a ref. Replace only the version we saw.
	out, err := networkGitContext(ctx, repo, "ls-remote", "--refs", "origin", ref)
	if err != nil {
		return "", moveGitError("read the session ref from origin", err)
	}
	if err := updateMoveRef(ctx, repo, ref, tip, lsRemoteSha(out, ref)); err != nil {
		return "", moveGitError("push the session branch to origin", err)
	}
	return tip, ""
}

func updateMoveRef(ctx context.Context, repo, ref, tip, expected string) error {
	_, err := networkGitContext(ctx, repo, "push", "--porcelain", "--no-follow-tags",
		"--force-with-lease="+ref+":"+expected, "origin", tip+":"+ref)
	return err
}
