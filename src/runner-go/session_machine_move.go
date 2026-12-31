package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"
)

const sessionMachineMoveCapabilityV1 = "session-machine-move/v1"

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

// The push has to fit in the server's 45 s release wait. The fetch is part of the
// new machine's own 10 minutes (moveCheckoutWaitMs) and leaves half of them to
// the checkout. Do not forward git stderr (which can include remote URLs and
// credentials) to the move dialog: it goes to this machine's log, redacted.
const (
	movePushTimeout  = 30 * time.Second
	moveFetchTimeout = 5 * time.Minute
)

// moveBaseFetchTimeout is what the branch the base is worked out from may take of that fetch. It is a
// variable for the tests.
var moveBaseFetchTimeout = time.Minute

func moveGitError(operation string, err error) string {
	logln("session move — could not", operation+":", moveGitDetail(err))
	switch {
	case errors.Is(err, errGitAuthFailed):
		return "Could not " + operation + " because authentication with origin failed."
	case errors.Is(err, context.DeadlineExceeded):
		return "Timed out trying to " + operation + "."
	default:
		return "Could not " + operation + ". Check the workspace's origin and permissions."
	}
}

// moveGitDetail is what git said, on one line and without the credentials it may have repeated.
func moveGitDetail(err error) string {
	said := redactGitMessage(strings.Join(strings.Fields(err.Error()), " "), nil)
	return newIntegrationOutputRedactor().redact(said)
}

func pushReleasedSession(ctx context.Context, id string, job *ClaimedSession, release *RunFinalizeRequest) MoveSyncReport {
	report := MoveSyncReport{MoveSyncID: id}
	wt := job.WT
	switch {
	case wt == nil || !validMoveSession(job.SessionID) || wt.Branch == "" || isCandidateCommit(job) || isLandingReadOnlySession(job):
		report.MoveSyncError = "This session has no writable Git branch to move."
	case release.CaptureError != "" || release.WorktreeDirty || release.WorktreeDetached || !checkoutWorkIsCaptured(wt):
		report.MoveSyncError = "The session's work could not all be saved on its branch."
	case !checkoutAbsent(wt.Path) && !onSessionBranch(wt):
		report.MoveSyncError = "The checkout is on a different branch. Switch back to the session branch first."
	default:
		// branchSha intentionally omits the park checkpoint. Push the actual
		// commit by ID so the SHA reported is exactly the one we sent.
		report.MoveSyncRef = sessionMoveRef(job.SessionID)
		report.MoveSyncSha, report.MoveSyncError = pushMoveTip(ctx, wt, report.MoveSyncRef)
	}
	return report
}

func onSessionBranch(wt *Worktree) bool {
	common := gitCommonDir(wt.Path)
	return common != "" && common == gitCommonDir(wt.RepoDir) && currentBranch(wt) == wt.Branch
}

func hasMoveOrigin(repo string) bool {
	url, err := git(repo, "remote", "get-url", "origin")
	return err == nil && url != ""
}

func pushMoveTip(ctx context.Context, wt *Worktree, ref string) (string, string) {
	repo := wt.RepoDir
	if !hasMoveOrigin(repo) {
		return "", "The workspace repository has no origin remote."
	}
	tip := unboundedWorktreeGitOps.localBranchSha(repo, wt.Branch)
	if !fullSha.MatchString(tip) {
		return "", "Could not read the session branch on this machine."
	}
	if refusal := secretPushRefusal(repo, tip, "--remotes=origin"); refusal != "" {
		return "", refusal
	}
	ctx, cancel := context.WithTimeout(ctx, movePushTimeout)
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

// The receipt survives a restart between confirmation and the first claim,
// when origin no longer has the ref. It also keeps the received commit reachable.
func receivedMoveRef(id string) string {
	return "refs/orbit/session-move-received/" + decodeSessionID(id)
}

func receivedMoveTip(repo, id string) string {
	tip, _ := git(repo, "rev-parse", "--verify", "--quiet", receivedMoveRef(id))
	return tip
}

// A preflight must actually read origin. A later claim may reuse its verified
// checkout, including work done since that claim was first delivered.
func setupMovedCheckout(ctx context.Context, job *ClaimedSession, dir string, preflight bool) (string, error) {
	id, branch, ref, sha := job.SessionID, job.Branch, job.MoveSyncRef, job.MoveSyncSha
	if !validMoveSession(id) || ref != sessionMoveRef(id) || !fullSha.MatchString(sha) {
		return "", errors.New("Invalid machine switch ref or commit SHA.")
	}
	repo, err := gitPathOut(git(dir, "rev-parse", "--show-toplevel"))
	if err != nil || repo == "" {
		return "", errors.New("The target workspace is not a Git repository.")
	}
	if !validMoveBranch(repo, branch) || isCandidateCommit(job) || isLandingReadOnlySession(job) {
		return "", errors.New("The moved session needs a writable Git branch.")
	}
	received := !preflight && receivedMoveTip(repo, id) == sha
	fetchCtx, cancel := context.WithTimeout(ctx, moveFetchTimeout)
	defer cancel()
	if !received {
		if !hasMoveOrigin(repo) {
			return "", errors.New("Cannot fetch the session branch because the target repository has no origin remote.")
		}
		// Never rely on FETCH_HEAD: other sessions can fetch concurrently.
		local := "refs/orbit/session-move-fetch/" + rand.Text()
		defer git(repo, "update-ref", "-d", local)
		if _, err := networkGitContext(fetchCtx, repo, "fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", ref+":"+local); err != nil {
			return "", errors.New(moveGitError("fetch the session branch from origin", err))
		}
		if got, err := git(repo, "rev-parse", "--verify", local); err != nil || got != sha {
			return "", fmt.Errorf("The fetched session branch did not match the expected SHA %s (received %q).", sha, got)
		}
	}
	against := movedBaseRefAgainst(fetchCtx, repo, id, branch, received)

	if needsSourcePin(job) {
		src := job.Source
		if src.State != sourceStatePinned || !fullSha.MatchString(src.BaseSha) || !gitIsAncestor(repo, src.BaseSha, sha) {
			return "", errors.New("The moved branch does not contain the session's pinned source.")
		}
		for _, required := range src.RequiredContains {
			if !gitIsAncestor(repo, required, src.BaseSha) {
				return "", errors.New("The session's pinned source is missing a prerequisite commit.")
			}
		}
	}
	wt := &Worktree{Path: filepath.Join(worktreesDir(), id), Session: id, RepoDir: repo, Branch: branch}
	creation, err := checkoutMoveTip(wt, sha, received)
	if err != nil {
		return "", err
	}
	recorded, _ := git(repo, "rev-parse", "--verify", "--quiet", baseRefName(id))
	base := recorded
	if needsSourcePin(job) {
		base = job.Source.BaseSha
	}
	wt.BaseSha = unboundedWorktreeGitOps.resolveBaseShaAgainst(repo, id, branch, base, against)
	// resolveBaseSha doesn't record a pin it was given. One recorded since, above the pin, stays.
	if needsSourcePin(job) && (!gitIsAncestor(repo, recorded, "refs/heads/"+branch) || gitIsAncestor(repo, recorded, wt.BaseSha)) {
		_, _ = git(repo, "update-ref", baseRefName(id), wt.BaseSha)
	}
	_, _ = git(repo, "update-ref", "-d", absentRefName(id))
	if err := recordMachineMove(id, preflight, received); err != nil {
		return "", errors.New("Could not record the session's move to this machine.")
	}
	if !received {
		if _, err := git(repo, "update-ref", receivedMoveRef(id), sha); err != nil {
			return "", errors.New("Could not record the moved session's checkout.")
		}
		syncManagedVolume("the moved session's checkout", repo, wt.Path)
		// A cleanup failure must neither undo the checkout nor delete a newer handoff.
		cleanup, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if err := updateMoveRef(cleanup, repo, ref, "", sha); err != nil {
			logln("session", id, "—", moveGitError("delete the session sync ref from origin", err))
		}
	}
	job.WT, job.IsolationStatus = wt, isoWorktree
	job.CheckoutCreation = creation
	rel, _ := filepath.Rel(repo, dir)
	if !filepath.IsLocal(rel) {
		rel = "."
	}
	return filepath.Join(wt.Path, rel), nil
}

// movedBaseRefAgainst is the ref a moved session's base is worked out against: resolveBaseSha's, as origin has it now.
// This machine's own copy can be behind the session's start, and everything since would then count as the session's
// work. Only the remote-tracking ref moves. Where origin can't say, or this machine's branch has commits origin lacks,
// it is this machine's own.
func movedBaseRefAgainst(ctx context.Context, repo, id, branch string, received bool) string {
	against := unboundedWorktreeGitOps.baseRefAgainst(repo, id, branch)
	workspace, _ := git(repo, "symbolic-ref", "--quiet", "--short", "HEAD")
	name := strings.TrimPrefix(against, "refs/heads/")
	if against == "HEAD" {
		name = workspace
	}
	// The preflight has worked it out from the workspace's branch. Only the claim knows the session's merge target.
	if name == "" || name == branch || received && name == workspace || !hasMoveOrigin(repo) {
		return against
	}
	ctx, cancel := context.WithTimeout(ctx, moveBaseFetchTimeout)
	defer cancel()
	remote := "refs/remotes/origin/" + name
	for attempt := 0; ; attempt++ {
		_, err := networkGitContext(ctx, repo, "fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", "+refs/heads/"+name+":"+remote)
		if err == nil {
			break
		}
		// Other sessions fetch the same ref.
		if !isRefLockConflict(err) || attempt == 2 {
			logln("session", id, "—", moveGitError("fetch "+name+" from origin", err))
			return against
		}
	}
	if !gitIsAncestor(repo, against, remote) {
		return against
	}
	return remote
}

func validMoveSession(id string) bool {
	return id != "" && uuidRE.MatchString(decodeSessionID(id))
}

func validMoveBranch(repo, branch string) bool {
	if branch == "" || strings.HasPrefix(branch, "-") {
		return false
	}
	_, err := git(repo, "check-ref-format", "refs/heads/"+branch)
	return err == nil
}

// On a return trip the old checkout can still be here. Only fast-forward it,
// never reset a branch with other commits or discard pending changes.
func checkoutMoveTip(wt *Worktree, sha string, received bool) (string, error) {
	repo, branch, path := wt.RepoDir, wt.Branch, wt.Path
	old := unboundedWorktreeGitOps.localBranchSha(repo, branch)
	if old != "" && old != sha {
		if received && gitIsAncestor(repo, sha, old) {
			sha = old // claim replay after the branch already advanced
		} else if !gitIsAncestor(repo, old, sha) {
			return "", errors.New("The local session branch has conflicting commits.")
		}
	}
	if isGitRepo(path) && !checkoutBelongsTo(path, repo, branch) {
		if err := retireCheckout(wt.Session, path); err != nil {
			return "", errors.New("Could not set aside the session's previous checkout.")
		}
	}
	var creation string
	if checkoutAbsent(path) {
		_, _ = git(repo, "worktree", "prune")
		args := []string{path, branch}
		if old == "" {
			args = []string{"-b", branch, path, sha}
		}
		cloned, err := addSessionCheckout(wt.Session, repo, path, sha, args...)
		if err != nil {
			return "", errors.New("Could not create the moved session's checkout.")
		}
		creation = checkoutCreation(cloned)
	}
	if !onSessionBranch(wt) {
		return "", errors.New("The target checkout is on another repository or branch.")
	}
	if (!received || old != sha) && !checkoutWorkIsCaptured(wt) {
		return "", errors.New("The target checkout has unsaved work.")
	}
	if old != "" && old != sha {
		if _, err := git(path, "merge", "--ff-only", "--no-overwrite-ignore", sha); err != nil {
			return "", errors.New("Could not fast-forward the target session branch.")
		}
	}
	if head, err := git(path, "rev-parse", "--verify", "HEAD"); err != nil || head != sha {
		return "", errors.New("The target checkout did not reach the expected commit.")
	}
	return creation, nil
}
