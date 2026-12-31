package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const sessionMachineMoveCapabilityV1 = "session-machine-move/v1"

// moveReflogAction marks a return trip's fast-forward in the branch's reflog (ownCommits).
const moveReflogAction = "orbit-machine-move"

// The server asks for a push on the final lease confirmation. Both the inbox and
// heartbeat ends pass through it. MOVED alone also covers moving to another
// workspace, which must never publish the session's code.
type MoveSyncReport struct {
	MoveSyncID    string `json:"moveSyncId,omitempty"`
	MoveSyncRef   string `json:"moveSyncRef,omitempty"`
	MoveSyncSha   string `json:"moveSyncSha,omitempty"`
	MoveSyncError string `json:"moveSyncError,omitempty"`
	// The commit this machine compares the session's work with. Empty when it has none to vouch for.
	MoveSyncBaseSha string `json:"moveSyncBaseSha,omitempty"`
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
		if base := wt.baseSha(); report.MoveSyncError == "" && usableMoveBase(wt.RepoDir, base, report.MoveSyncSha) {
			// This workspace can be on a branch that holds some of the session's commits, and the base
			// has then moved up past them. The new machine can't tell, and would leave them out.
			report.MoveSyncBaseSha = unboundedWorktreeGitOps.belowOwnCommits(wt.RepoDir, job.SessionID, wt.Branch, base)
		}
	}
	return report
}

func onSessionBranch(wt *Worktree) bool {
	common := gitCommonDir(wt.Path)
	return common != "" && common == gitCommonDir(wt.RepoDir) && currentBranch(wt) == wt.Branch
}

func usableMoveBase(repo, base, tip string) bool {
	return fullSha.MatchString(base) && gitIsAncestor(repo, base, tip)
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

// movedBaseRef is the base a session arrived with. Its commits from there to the received one are
// its own, though this machine's reflogs did not see them made.
func movedBaseRef(id string) string {
	return "refs/orbit/session-move-base/" + decodeSessionID(id)
}

func (ops worktreeGitOps) arrivedByMove(repo, id string) bool {
	_, err := ops.run(repo, "rev-parse", "--verify", "--quiet", movedBaseRef(id))
	return err == nil
}

// belowOwnCommits is base, or the last commit before it that contains none of the session's own
// commits main lacks. A branch other than main can hold those, and a base worked out from it moves
// past them: they are then missing from the diff, from what a merge replays and from the check that
// the work is in main. Other people's commits are no reason to hold the base back.
func (ops worktreeGitOps) belowOwnCommits(repo, id, branch, base string) string {
	main := "main"
	if !ops.branchExists(repo, main) {
		main = "master"
	}
	main = "refs/heads/" + main
	if ops.isAncestor(repo, base, main) {
		return base
	}
	from, err := ops.run(repo, "merge-base", main, base)
	if err != nil || from == "" {
		return base
	}
	out, err := ops.run(repo, "rev-list", "--topo-order", "--reverse", "--parents", base, "^"+main)
	if err != nil {
		return from
	}
	holds := ops.ownCommits(repo, id, branch, main) // grows to every commit that contains one
	last, after := from, map[string]bool{from: true}
	for _, line := range strings.Split(out, "\n") {
		commit, parents, _ := strings.Cut(line, " ")
		for _, parent := range strings.Fields(parents) {
			holds[commit] = holds[commit] || holds[parent]
			after[commit] = after[commit] || after[parent]
		}
		if after[commit] && !holds[commit] {
			last = commit
		}
	}
	return last
}

// ownCommits are the commits the session answers for: what it arrived with after a switch, and what
// the reflogs of its branch and its checkout say it made or took in here. Only what it took from a
// shared branch is other people's: main, the workspace's branch or the merge target. A helper's branch
// is not one, nor is anything the reflog does not name. That can list too much, but loses no work.
func (ops worktreeGitOps) ownCommits(repo, id, branch, main string) map[string]bool {
	own := map[string]bool{}
	add := func(from, to string) {
		out, _ := ops.run(repo, "rev-list", from+".."+to)
		for _, sha := range strings.Fields(out) {
			own[sha] = true
		}
	}
	if ops.arrivedByMove(repo, id) {
		add(movedBaseRef(id), receivedMoveRef(id))
	}
	workspace, _ := ops.run(repo, "symbolic-ref", "--quiet", "--short", "HEAD")
	shared := func(name string) bool {
		name = strings.TrimPrefix(strings.TrimPrefix(name, "refs/remotes/"), "refs/heads/")
		name = strings.TrimPrefix(name, "origin/")
		return name != "" && name != branch && slices.Contains([]string{"main", "master", workspace, mergeTargetFor(id)}, name)
	}
	for _, log := range [][2]string{{repo, "refs/heads/" + branch}, {filepath.Join(worktreesDir(), id), "HEAD"}} {
		out, _ := ops.run(log[0], "reflog", "show", "--format=%H %gs", log[1], "--")
		entries := strings.Split(out, "\n")
		slices.Reverse(entries)
		before, been := "", map[string]bool{}
		for _, entry := range entries {
			sha, message, _ := strings.Cut(entry, " ")
			from := before
			before = sha
			if from == "" && log[1] != "HEAD" && !strings.HasPrefix(message, "branch: Created from ") {
				add(main, "refs/heads/"+branch) // the start is not on record: all of it may be the session's
			}
			if from == "" || been[sha] {
				been[sha] = true
				continue // where it began, or back at a commit it was on
			}
			been[sha] = true
			action, detail, _ := strings.Cut(message, ": ")
			verb, _, _ := strings.Cut(action, " ")
			last := detail[strings.LastIndex(detail, " ")+1:]
			names := strings.Fields(action) // "merge develop", "pull --rebase origin develop (start)"
			switch {
			case action == "commit (merge)": // "Merge branch 'develop'"
				names = strings.Split(detail, "'")
			case verb == "checkout": // "moving from a to b", and b can be new: "branch: Created from develop"
				made, _ := ops.run(repo, "reflog", "show", "--format=%gs", "refs/heads/"+last, "--")
				names = append(names, last, made[strings.LastIndex(made, " ")+1:])
			case verb == "reset", strings.HasSuffix(action, "(start)"): // "moving to develop", "checkout develop"
				names = append(names, last)
			}
			_, onto, finished := strings.Cut(detail, " onto ")
			switch {
			case strings.HasSuffix(action, "(finish)"):
				if finished {
					add(onto, sha)
				}
			case verb == moveReflogAction: // counted above
			case !slices.ContainsFunc(names, shared):
				add(from, sha)
			case strings.HasPrefix(detail, "Merge") || verb == "commit":
				own[sha] = true // the merge itself
			}
		}
	}
	return own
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
	if !received {
		if !hasMoveOrigin(repo) {
			return "", errors.New("Cannot fetch the session branch because the target repository has no origin remote.")
		}
		// Never rely on FETCH_HEAD: other sessions can fetch concurrently.
		local := "refs/orbit/session-move-fetch/" + rand.Text()
		defer git(repo, "update-ref", "-d", local)
		fetchCtx, cancel := context.WithTimeout(ctx, moveFetchTimeout)
		defer cancel()
		if _, err := networkGitContext(fetchCtx, repo, "fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", ref+":"+local); err != nil {
			return "", errors.New(moveGitError("fetch the session branch from origin", err))
		}
		if got, err := git(repo, "rev-parse", "--verify", local); err != nil || got != sha {
			return "", fmt.Errorf("The fetched session branch did not match the expected SHA %s (received %q).", sha, got)
		}
	}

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
	if usableMoveBase(repo, job.MoveSyncBaseSha, sha) {
		// As it was on the old machine. resolveBaseSha would judge it by this repository's HEAD,
		// which can be behind the session's start or on another branch.
		wt.BaseSha = job.MoveSyncBaseSha
		if _, err := git(repo, "update-ref", movedBaseRef(id), wt.BaseSha); err != nil {
			return "", errors.New("Could not record the moved session's base.")
		}
	} else {
		_, _ = git(repo, "update-ref", "-d", movedBaseRef(id))
		base, _ := git(repo, "rev-parse", "--verify", "--quiet", baseRefName(id))
		if needsSourcePin(job) {
			base = job.Source.BaseSha
		}
		wt.BaseSha = resolveBaseSha(repo, id, branch, base)
	}
	if wt.BaseSha != "" {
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
		if _, err := gitEnv(path, append(os.Environ(), "GIT_REFLOG_ACTION="+moveReflogAction), "merge", "--ff-only", "--no-overwrite-ignore", sha); err != nil {
			return "", errors.New("Could not fast-forward the target session branch.")
		}
	}
	if head, err := git(path, "rev-parse", "--verify", "HEAD"); err != nil || head != sha {
		return "", errors.New("The target checkout did not reach the expected commit.")
	}
	return creation, nil
}
