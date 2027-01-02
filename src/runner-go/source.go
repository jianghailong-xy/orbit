package main

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

// The SOURCE handshake's runner half (docs/project-source-contract.md §6.3).
//
// The control plane has no checkout, so it cannot turn a ref into a commit; this process has one,
// so it must not be the only place the answer lives. Hence the three steps: the server hands over
// the frozen selector, this machine RESOLVES it, and the server FREEZES the result by
// compare-and-set. Only then may a worktree be created, and only then may an engine be spawned
// (SR33).
//
// The admission gate's later levels are not here. Object availability (G4), dependency containment
// (G5) and isolation (G6) run where the pinned commit becomes a checkout — setupSourceWorktree in
// worktree.go, which forks from BaseSha instead of HEAD and fails the run closed with one of
// §10.1's codes. Repository identity (G1) is not run by this build.

const (
	sourceStateUnbound  = "UNBOUND"
	sourceStateSelected = "SELECTED"
	sourceStatePinned   = "PINNED"
	sourceStateRefused  = "REFUSED"

	refAuthorityRemote      = "REMOTE"
	refAuthorityRunnerLocal = "RUNNER_LOCAL"

	// The one selector kind that executes no task (SR54): a wiki chat starts from origin's main, frozen
	// like a project task's line but with no codebase behind it, so its snapshot carries no codebaseId.
	sourceKindChatUpstream = "CHAT_UPSTREAM"

	// Row PF (SR55): a task forked from a session starts from that session's snapshot, a commit that
	// exists only in this machine's repository (docs/task-fork-from-session-design.md §2.2, §2.4).
	sourceKindSessionFork = "SESSION_FORK"

	// Agent-First Landing (§10.2): an immutable landing candidate commit fetched from its holding
	// ref `refs/heads/orbit/candidate/<candidateId>` and verified against exact 40-hex candidateCommitSha.
	sourceKindCandidateCommit = "CANDIDATE_COMMIT"
	candidateHoldingRefPrefix = "refs/heads/orbit/candidate/"

	// Session.opened_by values for Agent-First Landing read-only gate and verifier sessions (§10.2).
	openedByPolicyGate      = "POLICY_GATE"
	openedByLandingVerifier = "LANDING_VERIFIER"

	// §10.1's codes, spelled here only where the runner can actually report one: a resolution refusal
	// is sent to /source/pin, a checkout refusal is setupSourceWorktree's.
	sourceRefusalAuthorityUnreachable = "SOURCE_AUTHORITY_UNREACHABLE"
	sourceRefusalRemoteMissing        = "SOURCE_REMOTE_MISSING"
	sourceRefusalWorkDirNotGit        = "SOURCE_WORK_DIR_NOT_GIT"
	sourceRefusalRefNotFound          = "BASE_REF_NOT_FOUND"
	sourceRefusalShaUnavailable       = "BASE_SHA_UNAVAILABLE"
	sourceRefusalDependencyNotLanded  = "DEPENDENCY_BASE_NOT_LANDED"
	sourceRefusalWorktreeRequired     = "WORKTREE_REQUIRED"
	// G7 (§10.1): the isolation configuration was fine but the checkout itself would not stand —
	// a full disk, a stale path in the way, a `git worktree add` error, an old checkout that
	// could not be retired or restored. Split from WORKTREE_REQUIRED (G6, the configuration
	// causes) because the fix differs: making room on this machine, not enabling isolation.
	sourceRefusalCheckoutFailed       = "CHECKOUT_FAILED"
)

var fullSha = regexp.MustCompile(`^[0-9a-f]{40}$`)

// needsSourcePin reports whether this job must complete the handshake before it may run at all.
//
// Nil source, or UNBOUND, is the Legacy path and answers false: those sessions behave exactly as
// they did before migration 0231, down to the three degradations in §0 that new-style sessions are
// forbidden (SR45/SR46).
func needsSourcePin(job *ClaimedSession) bool {
	return job != nil && job.Source != nil && job.Source.State != "" && job.Source.State != sourceStateUnbound
}

// isWikiChat reports whether job is a wiki chat (wiki contract chat.binding): the session the server
// froze a CHAT_UPSTREAM selector for when it made it. Nothing else on the claim says so, and nothing
// needs to — the kind is frozen in the session row's own INSERT and never rewritten (SR28, SR54).
func isWikiChat(job *ClaimedSession) bool {
	return job != nil && job.Source != nil && job.Source.Kind == sourceKindChatUpstream
}

// isCandidateCommit reports whether job is checked out from an immutable landing candidate commit
// (docs/design/agent-first-landing.md §10.2).
func isCandidateCommit(job *ClaimedSession) bool {
	return job != nil && job.Source != nil && job.Source.Kind == sourceKindCandidateCommit
}

// isLandingReadOnlySession reports whether job is a read-only POLICY_GATE or LANDING_VERIFIER
// session whose worktree must stay clean at candidateCommitSha (CHECK_MUTATED_TREE) and whose MCP
// tools and git credentials are strictly allowlisted (§6.1, §6.4, §9.2).
func isLandingReadOnlySession(job *ClaimedSession) bool {
	if job == nil {
		return false
	}
	return job.OpenedBy == openedByPolicyGate || job.OpenedBy == openedByLandingVerifier
}

// ensureSourcePinned runs steps 2 and 3 for one job and reports whether the run may proceed.
//
// On success job.Source.State is PINNED and job.Source.BaseSha is the commit the whole run is about
// — the value the CONTROL PLANE holds, which is not always the one this machine computed: a runner
// that lost the race adopts the winner's pin, because a worktree already stands on it (SR30).
//
// A session that arrives already PINNED does no resolution at all. That is the entire content of
// "resume, reclaim and takeover reuse the same snapshot" (SR29): the recovery paths read, and a
// ref that has moved, a binding that was reconfigured or a `configRevision` that was bumped since
// change nothing about where this run started.
func ensureSourcePinned(ctx context.Context, t *Transport, job *ClaimedSession) error {
	if !needsSourcePin(job) {
		return nil
	}
	src := job.Source
	switch src.State {
	case sourceStatePinned:
		if !fullSha.MatchString(src.BaseSha) {
			return fmt.Errorf("session %s is pinned to %q, which is not a commit SHA", job.SessionID, src.BaseSha)
		}
		return nil
	case sourceStateRefused:
		// Terminal (SR34). Recovery is a NEW session, frozen against the configuration as it is
		// then — never a second resolution of this one, which would quietly give the run a
		// different meaning than the one it was refused for.
		return fmt.Errorf("session %s refused its SOURCE (%s); recovery is a new run", job.SessionID, src.RefusalCode)
	case sourceStateSelected:
	default:
		return fmt.Errorf("session %s has an unknown SOURCE state %q", job.SessionID, src.State)
	}

	sha, refusal := resolveSourceSha(job)
	var req SourcePinRequest
	if refusal != nil {
		req = SourcePinRequest{Refusal: refusal}
	} else {
		req = SourcePinRequest{BaseSha: sha}
	}
	res, err := t.pinSessionSource(ctx, job.SessionID, req)
	if err != nil {
		// The pin never happened, so nothing is frozen and nothing may start. A later claim
		// resolves again from scratch, and is ALLOWED to reach a different commit — the ref moving
		// between two attempts that both failed to freeze is legal (§6.4, first row).
		return fmt.Errorf("cannot freeze SOURCE for session %s: %w", job.SessionID, err)
	}
	if res.State != sourceStatePinned || !fullSha.MatchString(res.BaseSha) {
		return fmt.Errorf("session %s did not reach a pinned SOURCE (state %s, refusal %s)",
			job.SessionID, res.State, res.RefusalCode)
	}
	if !res.WonRace && res.BaseSha != sha {
		// Not an error and not something to correct: another claim froze first and a checkout may
		// already exist on its commit. One session, one baseline — this one adopts it and says so,
		// because a divergence nobody recorded is one nobody can investigate.
		logln(fmt.Sprintf("session %s — SOURCE already pinned to %s by %s; this runner resolved %s and is using the pinned one",
			job.SessionID, shortSha(res.BaseSha), res.ResolvedByRunnerID, shortSha(sha)))
	}
	src.State = res.State
	src.BaseSha = res.BaseSha
	src.ResolvedAt = res.ResolvedAt
	src.ResolvedByRunnerID = res.ResolvedByRunnerID
	return nil
}

// resolveSourceSha turns the frozen selector into a commit, or into one of §10.1's refusal codes.
//
// SHA-valued selectors are already the answer and are returned untouched — deliberately without
// checking that the object is present here, because that check is gate G4 and belongs with the rest
// of the gate on the worktree task; reporting "unavailable" from two places would be two answers.
//
// Ref-valued selectors are FETCHED and THEN resolved, as one sequence (SR38). Reading a local ref
// that some earlier operation happened to leave behind is not allowed: that value may be a commit
// which was never the authority's tip at any moment, and a baseline has to be something that
// really existed. There is no time window that excuses skipping the fetch (SR39) — fetching IS
// what "fresh" means here.
func resolveSourceSha(job *ClaimedSession) (string, *SourcePinRefusal) {
	src := job.Source
	if src.Kind == sourceKindCandidateCommit {
		return resolveCandidateCommitSha(job)
	}
	if src.RevisionSha != "" {
		sha := strings.ToLower(strings.TrimSpace(src.RevisionSha))
		if !fullSha.MatchString(sha) {
			return "", &SourcePinRefusal{
				Code:   sourceRefusalShaUnavailable,
				Detail: map[string]interface{}{"sha": src.RevisionSha, "sourceKind": src.Kind},
			}
		}
		return sha, nil
	}
	if src.Ref == "" {
		return "", &SourcePinRefusal{
			Code:   sourceRefusalRefNotFound,
			Detail: map[string]interface{}{"ref": "", "refAuthority": src.RefAuthority},
		}
	}
	// An agent's workDir may carry a leading ~, which the session path expands before the engine
	// chdirs into it (sessionExecDir, runloop.go). Gate G2 has to expand it too, or the answer stops
	// being about this machine and starts being about how the directory was spelled: as written,
	// "~/orbit" is not a path that exists, so every project task on an agent configured that way was
	// refused SOURCE_AUTHORITY_UNREACHABLE by a repository this machine holds (2026-10-07).
	dir := expandTilde(job.WorkDir)
	if dir == "" || !isGitRepo(dir) {
		return "", workDirNotGitRefusal(dir, src)
	}
	switch src.RefAuthority {
	case refAuthorityRunnerLocal:
		// This machine's own checkout IS the authority (SR31 guarantees the binding names exactly
		// one machine, and the WHERE chain is what keeps the work on it). No fetch: there is no
		// remote to be fresh against, and the local ref is the authoritative answer by definition.
		out, err := git(dir, "rev-parse", "--verify", src.Ref+"^{commit}")
		if err != nil || !fullSha.MatchString(strings.ToLower(out)) {
			return "", &SourcePinRefusal{
				Code: sourceRefusalRefNotFound,
				Detail: map[string]interface{}{
					"ref": src.Ref, "refAuthority": src.RefAuthority, "stderr": gitStderr(err),
				},
			}
		}
		return strings.ToLower(out), nil
	case refAuthorityRemote:
	default:
		// A vocabulary this build does not know. Refusing beats guessing REMOTE: guessing would
		// resolve against something the binding did not name, which is a baseline nobody chose.
		return "", &SourcePinRefusal{
			Code: sourceRefusalAuthorityUnreachable,
			Detail: map[string]interface{}{
				"refAuthority": src.RefAuthority,
				"reason":       "this runner does not understand that ref authority",
			},
		}
	}
	remote := src.RemoteName
	if remote == "" {
		remote = "origin"
	}
	// The fetch lands in a ref of this session's own, and that ref is what is read — not FETCH_HEAD,
	// one file per checkout that every fetch here rewrites: an integration job's, another session's
	// resolution. A fetch empties it when it starts and fills it when it ends, so one that fell
	// between this fetch and the read left it either empty — a ref that existed was refused
	// BASE_REF_NOT_FOUND, "Needed a single revision" — or holding its own answer, and the session was
	// pinned to another line's commit. Both happened on 2026-10-08 (runner workstation-gpu, project
	// 34bmzOkov3xN2yLPrnsCk), each seconds after a landing or a promotion check fetched in this
	// checkout. The `+` lets the fetch overwrite whatever an attempt that died before its cleanup left
	// under this name; the ref is only ever read right after this fetch wrote it (SR38).
	//
	// The fetch still moves `refs/remotes/<remote>/<branch>` too, as git does for a branch the
	// remote's refspec maps, and that ref is shared with every other fetch of the line here: losing
	// its lock to one of them is retried the way an integration job's fetch retries it.
	if remoteErr := checkSourceRemoteExists(dir, remote); remoteErr != nil {
		return "", &SourcePinRefusal{
			Code: sourceRefusalRemoteMissing,
			Detail: map[string]interface{}{
				"ref": src.Ref, "refAuthority": src.RefAuthority, "remoteName": remote,
				"stderr": gitStderr(remoteErr),
			},
		}
	}
	pinRef := sourcePinRefName(job.SessionID)
	defer func() { _, _ = git(dir, "update-ref", "-d", pinRef) }()
	if err := fetchSourcePin(dir, remote, src.Ref, pinRef); err != nil {
		return "", classifySourceFetchRefusal(dir, remote, src.Ref, src.RefAuthority, err)
	}
	out, err := git(dir, "rev-parse", "--verify", pinRef+"^{commit}")
	if err != nil || !fullSha.MatchString(strings.ToLower(out)) {
		return "", &SourcePinRefusal{
			Code: sourceRefusalRefNotFound,
			Detail: map[string]interface{}{
				"ref": src.Ref, "refAuthority": src.RefAuthority, "remoteName": remote,
				"stderr": gitStderr(err),
			},
		}
	}
	return strings.ToLower(out), nil
}

// resolveCandidateCommitSha resolves a CANDIDATE_COMMIT selector (agent-first-landing.md §10.2):
// validates the exact 40-hex candidateCommitSha and holding ref `refs/heads/orbit/candidate/<id>`,
// fetches the holding ref into this session's own pin ref (never shared FETCH_HEAD) when REMOTE,
// and verifies the holding ref points to the exact expected candidateCommitSha.
func resolveCandidateCommitSha(job *ClaimedSession) (string, *SourcePinRefusal) {
	src := job.Source
	expectedSha := strings.ToLower(strings.TrimSpace(src.RevisionSha))
	if !fullSha.MatchString(expectedSha) {
		return "", &SourcePinRefusal{
			Code: sourceRefusalShaUnavailable,
			Detail: map[string]interface{}{
				"sha": src.RevisionSha, "ref": src.Ref, "sourceKind": src.Kind,
				"reason": "CANDIDATE_COMMIT requires an exact 40-hex candidateCommitSha",
			},
		}
	}
	if !strings.HasPrefix(src.Ref, candidateHoldingRefPrefix) || len(src.Ref) <= len(candidateHoldingRefPrefix) {
		return "", &SourcePinRefusal{
			Code: sourceRefusalRefNotFound,
			Detail: map[string]interface{}{
				"ref": src.Ref, "sourceKind": src.Kind, "refAuthority": src.RefAuthority,
				"reason": "CANDIDATE_COMMIT requires a holding ref under refs/heads/orbit/candidate/",
			},
		}
	}
	dir := expandTilde(job.WorkDir)
	if dir == "" || !isGitRepo(dir) {
		return "", workDirNotGitRefusal(dir, src)
	}
	switch src.RefAuthority {
	case refAuthorityRunnerLocal:
		out, err := git(dir, "rev-parse", "--verify", src.Ref+"^{commit}")
		if err != nil || !fullSha.MatchString(strings.ToLower(out)) {
			return "", &SourcePinRefusal{
				Code: sourceRefusalRefNotFound,
				Detail: map[string]interface{}{
					"ref": src.Ref, "refAuthority": src.RefAuthority, "stderr": gitStderr(err),
				},
			}
		}
		got := strings.ToLower(strings.TrimSpace(out))
		if got != expectedSha {
			return "", &SourcePinRefusal{
				Code: sourceRefusalShaUnavailable,
				Detail: map[string]interface{}{
					"ref": src.Ref, "expectedSha": expectedSha, "actualSha": got, "sourceKind": src.Kind,
					"reason": "candidate holding ref does not point to the expected candidateCommitSha",
				},
			}
		}
		return expectedSha, nil
	case refAuthorityRemote:
	default:
		return "", &SourcePinRefusal{
			Code: sourceRefusalAuthorityUnreachable,
			Detail: map[string]interface{}{
				"ref": src.Ref, "refAuthority": src.RefAuthority,
				"reason": "this runner does not understand that ref authority",
			},
		}
	}
	remote := src.RemoteName
	if remote == "" {
		remote = "origin"
	}
	if remoteErr := checkSourceRemoteExists(dir, remote); remoteErr != nil {
		return "", &SourcePinRefusal{
			Code: sourceRefusalRemoteMissing,
			Detail: map[string]interface{}{
				"ref": src.Ref, "refAuthority": src.RefAuthority, "remoteName": remote,
				"stderr": gitStderr(remoteErr),
			},
		}
	}
	pinRef := sourcePinRefName(job.SessionID)
	defer func() { _, _ = git(dir, "update-ref", "-d", pinRef) }()
	if err := fetchSourcePin(dir, remote, src.Ref, pinRef); err != nil {
		return "", classifySourceFetchRefusal(dir, remote, src.Ref, src.RefAuthority, err)
	}
	out, err := git(dir, "rev-parse", "--verify", pinRef+"^{commit}")
	if err != nil || !fullSha.MatchString(strings.ToLower(out)) {
		return "", &SourcePinRefusal{
			Code: sourceRefusalRefNotFound,
			Detail: map[string]interface{}{
				"ref": src.Ref, "refAuthority": src.RefAuthority, "remoteName": remote,
				"stderr": gitStderr(err),
			},
		}
	}
	got := strings.ToLower(strings.TrimSpace(out))
	if got != expectedSha {
		return "", &SourcePinRefusal{
			Code: sourceRefusalShaUnavailable,
			Detail: map[string]interface{}{
				"ref": src.Ref, "remoteName": remote, "expectedSha": expectedSha, "actualSha": got, "sourceKind": src.Kind,
				"reason": "fetched candidate holding ref does not match candidateCommitSha",
			},
		}
	}
	return expectedSha, nil
}

func workDirNotGitRefusal(dir string, src *SessionSource) *SourcePinRefusal {
	folder := fmt.Sprintf("The work folder %q", dir)
	if dir == "" {
		folder = "The workspace's unset work folder"
	}
	return &SourcePinRefusal{
		Code: sourceRefusalWorkDirNotGit,
		Detail: map[string]interface{}{
			"workDir": dir, "repoUrl": src.RepoURL, "ref": src.Ref, "refAuthority": src.RefAuthority,
			"reason": fmt.Sprintf("%s is not a git checkout of the project's repository (%s).", folder, src.RepoURL),
		},
	}
}

var (
	sourceFetchNetworkAttempts = 3
	sourceFetchNetworkWait     = 500 * time.Millisecond
	sourceFetchNetworkPause    = time.Sleep
)

// fetchSourcePin is resolveSourceSha's fetch: ref, from remote, into the session's own pinRef.
// Transient network faults are retried; missing remotes, missing refs, and refused credentials fail at once.
func fetchSourcePin(dir, remote, ref, pinRef string) error {
	var err error
	for attempt := 0; attempt < sourceFetchNetworkAttempts; attempt++ {
		if attempt > 0 {
			sourceFetchNetworkPause(sourceFetchNetworkWait << (attempt - 1))
		}
		err = fetchRetryingRefLock(dir, "--no-tags", remote, "+"+ref+":"+pinRef)
		if err == nil || isRefLockConflict(err) || isMissingRemote(err) || mentionsMissingRef(err) || remoteLacksObject(err) || errors.Is(err, errGitAuthFailed) {
			return err
		}
	}
	return err
}

// fetchMissingPin brings a REMOTE pin this repository does not hold, as an object, into the session's own
// pin ref; the caller deletes that ref once something else holds the commit. A remote that answered and
// does not have the commit is no refusal here: the caller finds the object still missing and says so
// (G4). A missing remote, refused credentials and an unreachable remote keep the codes a ref's fetch has.
func fetchMissingPin(job *ClaimedSession, repoRoot, pin string) *SourcePinRefusal {
	remote := job.Source.RemoteName
	if remote == "" {
		remote = "origin"
	}
	err := fetchSourcePin(repoRoot, remote, pin, sourcePinRefName(job.SessionID))
	if err == nil || remoteLacksObject(err) || (mentionsMissingRef(err) && !isRefLockConflict(err)) {
		return nil
	}
	return classifySourceFetchRefusal(repoRoot, remote, pin, job.Source.RefAuthority, err)
}

// remoteLacksObject distinguishes "the remote answered and will not serve that commit" (it has no such
// object, or no ref reaches it) from a fetch that got no answer.
func remoteLacksObject(err error) bool {
	text := strings.ToLower(gitStderr(err))
	return strings.Contains(text, "not our ref") ||
		strings.Contains(text, "does not allow request for unadvertised object")
}

func checkSourceRemoteExists(dir, remote string) error {
	_, err := git(dir, "remote", "get-url", remote)
	return err
}

func isMissingRemote(err error) bool {
	if err == nil {
		return false
	}
	text := strings.ToLower(gitStderr(err))
	return strings.Contains(text, "does not appear to be a git repository") ||
		strings.Contains(text, "no such remote")
}

func classifySourceFetchRefusal(dir, remote, ref, refAuthority string, err error) *SourcePinRefusal {
	code := sourceRefusalAuthorityUnreachable
	detail := map[string]interface{}{
		"ref":          ref,
		"refAuthority": refAuthority,
		"remoteName":   remote,
		"stderr":       gitStderr(err),
	}
	switch {
	case checkSourceRemoteExists(dir, remote) != nil:
		code = sourceRefusalRemoteMissing
	case mentionsMissingRef(err) && !isRefLockConflict(err):
		code = sourceRefusalRefNotFound
	case errors.Is(err, errGitAuthFailed):
		detail["cause"] = "credentials_refused"
	default:
		detail["cause"] = "network"
	}
	return &SourcePinRefusal{Code: code, Detail: detail}
}

// sourcePinRefName is the ref one session's resolution fetches into: the session's own, so no other
// fetch in the checkout writes it, and normalized like baseRefName so one session has one name.
func sourcePinRefName(sessionID string) string {
	return "refs/orbit-source-pin/" + decodeSessionID(sessionID)
}

// mentionsMissingRef distinguishes "the remote answered and does not have that ref" from every
// other reason a fetch fails (no network, bad credentials, no such remote).
func mentionsMissingRef(err error) bool {
	text := strings.ToLower(gitStderr(err))
	return strings.Contains(text, "couldn't find remote ref") ||
		strings.Contains(text, "could not find remote ref") ||
		strings.Contains(text, "no such ref")
}
