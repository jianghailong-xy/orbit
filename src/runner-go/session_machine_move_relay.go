package main

import (
	"context"
	"path/filepath"
	"sync"
)

// A server may ask for a push after the session has already been released
// (including a retry). It waits for the target's fetch before changing owners.
type SessionMoveCommand struct {
	MoveSyncID  string `json:"moveSyncId"`
	LeaseOwner  string `json:"leaseOwner"`
	Action      string `json:"action"`
	SessionID   string `json:"sessionId"`
	WorkDir     string `json:"workDir"`
	Branch      string `json:"branch"`
	MoveSyncRef string `json:"moveSyncRef,omitempty"`
	MoveSyncSha string `json:"moveSyncSha,omitempty"`
	// cf. ClaimedSession.MoveSyncBaseSha.
	MoveSyncBaseSha string `json:"moveSyncBaseSha,omitempty"`
	// With a push, cf. ClaimedSession.MergeTarget: the session has ended here, and this process no longer knows it.
	MergeTarget string `json:"mergeTarget,omitempty"`
}

type SessionMoveResult struct {
	SessionID string `json:"sessionId"`
	Status    string `json:"status"` // pushed, fetched or failed
	MoveSyncReport
}

// Each command stays on the heartbeat until its result has been accepted.
// A nil entry is running. A completed entry is replayed on a lost answer
// without repeating the push or trying to fetch a ref already cleaned up.
type sessionMoves struct {
	mu      sync.Mutex
	pending map[string]*SessionMoveResult
}

func (m *sessionMoves) results() []SessionMoveResult {
	m.mu.Lock()
	defer m.mu.Unlock()
	var results []SessionMoveResult
	for _, r := range m.pending {
		if r != nil {
			results = append(results, *r)
		}
	}
	return results
}

func (m *sessionMoves) reconcile(ctx context.Context, pool *sessionPool, owner string, cmds []SessionMoveCommand, sent []SessionMoveResult, ops *countedOps, beatNow func()) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pending == nil {
		m.pending = make(map[string]*SessionMoveResult)
	}
	for _, cmd := range cmds {
		id := cmd.MoveSyncID
		if id == "" || cmd.LeaseOwner != owner || ctx.Err() != nil {
			continue
		}
		if _, ok := m.pending[id]; ok {
			continue
		}
		m.pending[id] = nil
		ops.Add(1)
		go func() {
			defer ops.Done()
			result := runSessionMove(ctx, pool, cmd)
			m.mu.Lock()
			m.pending[id] = &result
			m.mu.Unlock()
			beatNow()
		}()
	}
	for _, r := range sent {
		if !moveStillRequested(cmds, r.MoveSyncID) {
			delete(m.pending, r.MoveSyncID)
		}
	}
}

func moveStillRequested(cmds []SessionMoveCommand, id string) bool {
	for _, cmd := range cmds {
		if cmd.MoveSyncID == id {
			return true
		}
	}
	return false
}

func runSessionMove(ctx context.Context, pool *sessionPool, cmd SessionMoveCommand) SessionMoveResult {
	id, dir := cmd.SessionID, expandTilde(cmd.WorkDir)
	res := SessionMoveResult{SessionID: id, Status: "failed", MoveSyncReport: MoveSyncReport{MoveSyncID: cmd.MoveSyncID}}
	fail := func(reason string) SessionMoveResult {
		res.MoveSyncError = reason
		return res
	}
	if !validMoveSession(id) || dir == "" || !awaitStartupVolume(ctx, "a session move") {
		return fail("The machine switch has no usable session or workspace.")
	}
	// Only released sessions. Exclude a concurrent claim, another writer and the
	// checkout sweep for the entire operation, including creation of a new tree.
	defer pool.holdCheckout(id)()
	release, ok := pool.beginHeartbeatWorktreeOperation(id, nil, 0, false)
	if !ok {
		return fail("The session is still in use on this machine.")
	}
	defer release()
	for _, holder := range pool.worktreeHolders(id) {
		if holder.kind == worktreeHeldByBackgroundJob {
			return fail("The session still has background work on this machine.")
		}
	}
	if reason := managedCheckoutDamage(dir, id); reason != "" {
		return fail(reason + repositoryDamagedAdvice)
	}
	job := &ClaimedSession{SessionID: id, Branch: cmd.Branch, MoveSyncRef: cmd.MoveSyncRef, MoveSyncSha: cmd.MoveSyncSha, MoveSyncBaseSha: cmd.MoveSyncBaseSha, MergeTarget: cmd.MergeTarget}
	switch cmd.Action {
	case "fetch":
		if _, err := setupMovedCheckout(ctx, job, dir, true); err != nil {
			return fail(err.Error())
		}
		res.Status, res.MoveSyncRef, res.MoveSyncSha = "fetched", cmd.MoveSyncRef, cmd.MoveSyncSha
	case "push":
		runnerSecrets().waitReady(ctx, secretStartupWait)
		repo, err := gitPathOut(git(dir, "rev-parse", "--show-toplevel"))
		if err != nil || repo == "" || !validMoveBranch(repo, cmd.Branch) {
			return fail("Could not find the released session's repository or branch.")
		}
		wt := &Worktree{Path: filepath.Join(worktreesDir(), id), Session: id, RepoDir: repo, Branch: cmd.Branch}
		if !checkoutAbsent(wt.Path) {
			if !onSessionBranch(wt) {
				return fail("The checkout no longer belongs to the released session branch.")
			}
			if !checkoutWorkIsCaptured(wt) {
				if err := commitForFinalize(wt, true); err != nil {
					return fail("Could not commit the released session's changes.")
				}
				syncManagedVolume("the released session's checkpoint", wt.Path)
			}
		}
		wt.BaseSha, _ = git(repo, "rev-parse", "--verify", "--quiet", baseRefName(id))
		job.WT = wt
		res.MoveSyncReport = pushReleasedSession(ctx, cmd.MoveSyncID, job, &RunFinalizeRequest{})
		if res.MoveSyncError != "" {
			if r := runnerSecrets().scrubber(); r != nil {
				res.MoveSyncError = r.redact(res.MoveSyncError)
			}
			return res
		}
		res.Status = "pushed"
	default:
		return fail("Unknown machine switch action.")
	}
	return res
}
