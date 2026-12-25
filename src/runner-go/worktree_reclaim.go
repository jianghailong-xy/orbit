package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const worktreeReclaimCapabilityV1 = "worktree-reclaim/v1"

type WorktreeReclaimCommand struct {
	OperationID string `json:"operationId"`
	IncludeIdle bool   `json:"includeIdle,omitempty"`
	RequestedAt string `json:"requestedAt,omitempty"`
}

type WorktreeReclaimSkip struct {
	ID     string `json:"id"`
	Reason string `json:"reason"`
	Detail string `json:"detail,omitempty"`
}

type WorktreeReclaimResult struct {
	OperationID     string                `json:"operationId"`
	Status          string                `json:"status"`
	Reclaimed       []string              `json:"reclaimed"`
	ReclaimedCount  int                   `json:"reclaimedCount"`
	Skipped         []WorktreeReclaimSkip `json:"skipped"`
	SkippedCount    int                   `json:"skippedCount"`
	FreeBytesBefore *uint64               `json:"freeBytesBefore"`
	FreeBytesAfter  *uint64               `json:"freeBytesAfter"`
	QueuedBytes     uint64                `json:"queuedBytes"`
	Error           string                `json:"error,omitempty"`
}

type worktreeReclaimCandidate struct {
	name        string
	branch      string
	removable   bool
	ended       bool
	resumable   bool
	includeIdle bool
}

// reclaimWorktreesOnDemand runs one forced sweep inside the live runner. Unlike the scheduled
// sweep, disk pressure and retention caps do not select candidates; every safety gate still does.
func reclaimWorktreesOnDemand(t *Transport, pool *sessionPool, sweeper *worktreeSweeper, storage *checkoutStorage, cmd WorktreeReclaimCommand) (out WorktreeReclaimResult) {
	out = WorktreeReclaimResult{
		OperationID: cmd.OperationID,
		Status:      "done",
		Reclaimed:   []string{},
		Skipped:     []WorktreeReclaimSkip{},
	}
	defer func() {
		out.FreeBytesAfter = worktreeReclaimFreeBytes()
		out.QueuedBytes = storage.pendingBytes()
		out.ReclaimedCount = len(out.Reclaimed)
		out.SkippedCount = len(out.Skipped)
	}()

	sweeper.sweeping.Lock()
	defer sweeper.sweeping.Unlock()
	out.FreeBytesBefore = worktreeReclaimFreeBytes()

	root := worktreesDir()
	entries, err := os.ReadDir(root)
	if err != nil {
		out.Status, out.Error = "failed", err.Error()
		return out
	}
	var names []string
	for _, entry := range entries {
		name := entry.Name()
		if !entry.IsDir() {
			continue
		}
		if strings.HasPrefix(name, reclaimingCheckoutPrefix) {
			out.Skipped = append(out.Skipped, WorktreeReclaimSkip{ID: name, Reason: "already-queued", Detail: "checkout is already renamed aside for asynchronous deletion"})
			continue
		}
		if isScratchCheckoutName(name) {
			out.Skipped = append(out.Skipped, WorktreeReclaimSkip{ID: name, Reason: "scratch", Detail: "not a session checkout"})
			continue
		}
		names = append(names, name)
	}
	for len(names) > 0 {
		batch := names[:min(len(names), worktreesRemovableBatch)]
		names = names[len(batch):]
		judgement, err := t.worktreesJudgement(batch)
		if err != nil {
			out.Status = "failed"
			out.Error = fmt.Sprintf("worktrees-removable query failed; every checkout in this batch was kept: %v", err)
			for _, name := range batch {
				out.Skipped = append(out.Skipped, WorktreeReclaimSkip{ID: name, Reason: "judgement-unavailable", Detail: err.Error()})
			}
			continue
		}
		removable := make(map[string]bool, len(judgement.Removable))
		for _, name := range judgement.Removable {
			removable[name] = true
		}
		resumable := make(map[string]string, len(judgement.Resumable))
		for _, session := range judgement.Resumable {
			resumable[session.ID] = session.Branch
		}
		ended := make(map[string]string, len(judgement.Ended))
		for _, session := range judgement.Ended {
			if session.Branch != "" {
				ended[session.ID] = session.Branch
			}
		}
		for _, name := range batch {
			branch, canResume := resumable[name]
			endedBranch, isEnded := ended[name]
			if isEnded {
				branch = endedBranch
			}
			candidate := worktreeReclaimCandidate{
				name: name, branch: branch, removable: removable[name], ended: isEnded, resumable: canResume, includeIdle: cmd.IncludeIdle,
			}
			reclaimed, skip := reclaimWorktreeCandidateOnDemand(t, pool, root, storage, candidate)
			if reclaimed {
				out.Reclaimed = append(out.Reclaimed, name)
			} else {
				out.Skipped = append(out.Skipped, WorktreeReclaimSkip{ID: name, Reason: skip.reason, Detail: skip.detail})
			}
		}
	}
	return out
}

type worktreeReclaimSkipReason struct {
	reason string
	detail string
}

func reclaimWorktreeCandidateOnDemand(t *Transport, pool *sessionPool, root string, storage *checkoutStorage, c worktreeReclaimCandidate) (bool, worktreeReclaimSkipReason) {
	if worktreeReclaimCandidateActive(pool, c) {
		return false, worktreeReclaimSkipReason{reason: "active", detail: "a supervisor, turn, resident engine, job, or worktree operation owns this checkout"}
	}
	if !c.removable && !c.ended && !c.resumable {
		return false, worktreeReclaimSkipReason{reason: "not-eligible", detail: "the control plane did not mark this checkout ended or resumable"}
	}
	if c.resumable && !c.ended && !c.removable && !c.includeIdle {
		return false, worktreeReclaimSkipReason{reason: "resumable-kept", detail: "idle resumable checkout kept; request includeIdle to reclaim it"}
	}
	release, ok := pool.holdCheckoutForSweep(c.name)
	if !ok {
		return false, worktreeReclaimSkipReason{reason: "checkout-held", detail: "a session start or another sweep holds this checkout"}
	}
	defer release()
	if worktreeReclaimCandidateActive(pool, c) {
		return false, worktreeReclaimSkipReason{reason: "active", detail: "the checkout became active before reclamation"}
	}
	if !c.removable && (c.resumable || c.ended) {
		path := filepath.Join(root, c.name)
		occupied, err := occupiedCheckouts(root)
		if err != nil {
			return false, worktreeReclaimSkipReason{reason: "occupancy-unknown", detail: err.Error()}
		}
		if occupied[c.name] {
			return false, worktreeReclaimSkipReason{reason: "occupied", detail: "a process or mount still uses this checkout"}
		}
		if reason := checkoutHasNothingToLoseReason(path, c.branch, true, false); reason != "" {
			return false, worktreeReclaimSkipReason{reason: reason, detail: "manual reclamation requires a clean, fully pushed, regenerable checkout"}
		}
		if _, idle := checkoutIdleSinceFn(path, 0); !idle {
			return false, worktreeReclaimSkipReason{reason: "recently-written", detail: "the checkout changed during the idle scan"}
		}
		taken, err := reclaimResumableCheckoutWithBranchPolicy(t, pool, root, c.name, storage, "requested by the operator", false)
		switch {
		case err != nil:
			return false, worktreeReclaimSkipReason{reason: "reclaim-failed", detail: err.Error()}
		case taken:
			return true, worktreeReclaimSkipReason{}
		default:
			return false, worktreeReclaimSkipReason{reason: "safety-recheck", detail: "the checkout no longer passed the resumable safety checks"}
		}
	}
	return reclaimEndedCheckoutOnDemand(pool, root, c.name, storage)
}

func worktreeReclaimCandidateActive(pool *sessionPool, c worktreeReclaimCandidate) bool {
	if pool.checkoutDriven(c.name) {
		return true
	}
	// A cold supervisor is safe to reclaim only when the control plane says the session is resumable or ended.
	return !(c.resumable || c.ended) && pool.ids()[c.name]
}

func reclaimEndedCheckoutOnDemand(pool *sessionPool, root, name string, storage *checkoutStorage) (bool, worktreeReclaimSkipReason) {
	operation, endFence := pool.beginWorktreeTakeover(name)
	defer endFence()
	if operation != nil {
		return false, worktreeReclaimSkipReason{reason: "worktree-operation", detail: "a commit, merge, finalization, or takeover is in flight"}
	}
	path := filepath.Join(root, name)
	occupied, err := occupiedCheckouts(root)
	if err != nil {
		return false, worktreeReclaimSkipReason{reason: "occupancy-unknown", detail: err.Error()}
	}
	if occupied[name] {
		return false, worktreeReclaimSkipReason{reason: "occupied", detail: "a process or mount still uses this checkout"}
	}
	branch, err := unboundedWorktreeGitOps.checkedOutBranch(&Worktree{Path: path})
	if err != nil || branch == "" {
		return false, worktreeReclaimSkipReason{reason: "branch-mismatch", detail: "the checkout is not on a readable session branch"}
	}
	if reason := checkoutHasNothingToLoseReason(path, branch, true, false); reason != "" {
		return false, worktreeReclaimSkipReason{reason: reason, detail: "manual reclamation requires a clean, fully pushed, regenerable checkout"}
	}
	wt := &Worktree{Path: path, Branch: branch, Session: name}
	if !checkoutWorkIsCaptured(wt) || !checkoutHeadIsCaptured(wt) {
		return false, worktreeReclaimSkipReason{reason: "dirty", detail: "work in the checkout is not captured on a branch"}
	}
	common := gitCommonDir(path)
	if common == "" {
		return false, worktreeReclaimSkipReason{reason: "not-a-worktree", detail: "the checkout's repository could not be resolved"}
	}
	wt.RepoDir = filepath.Dir(common)
	aside, err := vacateWorktreeForDeletion(path, worktreeDeleteOptions{
		repoDir: wt.RepoDir,
		baseRef: baseRefName(name),
		storage: storage,
	})
	if err != nil {
		return false, worktreeReclaimSkipReason{reason: "reclaim-failed", detail: err.Error()}
	}
	if aside == "" {
		return false, worktreeReclaimSkipReason{reason: "already-absent", detail: "the checkout disappeared before it could be renamed aside"}
	}
	logln("worktree reclaim: reclaimed ended checkout", name)
	return true, worktreeReclaimSkipReason{}
}

func worktreeReclaimFreeBytes() *uint64 {
	free, _, ok := diskUsageFn(worktreesDir())
	if !ok {
		return nil
	}
	return &free
}
