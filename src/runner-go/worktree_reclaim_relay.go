package main

import "sync"

// worktreeReclaimRelay runs each heartbeat request once in this process. A result whose POST
// failed is kept and reported again on redelivery instead of running the sweep again.
type worktreeReclaimRelay struct {
	ready   func() bool
	execute func(WorktreeReclaimCommand) WorktreeReclaimResult
	report  func(WorktreeReclaimResult) error

	mu        sync.Mutex
	active    map[string]bool
	completed map[string]bool
	results   map[string]WorktreeReclaimResult
}

func newWorktreeReclaimRelay(
	ready func() bool,
	execute func(WorktreeReclaimCommand) WorktreeReclaimResult,
	report func(WorktreeReclaimResult) error,
) *worktreeReclaimRelay {
	return &worktreeReclaimRelay{
		ready: ready, execute: execute, report: report,
		active: map[string]bool{}, completed: map[string]bool{}, results: map[string]WorktreeReclaimResult{},
	}
}

func (r *worktreeReclaimRelay) start(cmd *WorktreeReclaimCommand, ops *countedOps) {
	if cmd == nil || cmd.OperationID == "" || !r.ready() {
		return
	}
	r.mu.Lock()
	if r.active[cmd.OperationID] || r.completed[cmd.OperationID] {
		r.mu.Unlock()
		return
	}
	r.active[cmd.OperationID] = true
	r.mu.Unlock()

	ops.Add(1)
	go func() {
		defer ops.Done()
		defer func() {
			r.mu.Lock()
			delete(r.active, cmd.OperationID)
			r.mu.Unlock()
		}()

		r.mu.Lock()
		result, answered := r.results[cmd.OperationID]
		r.mu.Unlock()
		if !answered {
			result = r.execute(*cmd)
			result.OperationID = cmd.OperationID
			r.mu.Lock()
			r.results[cmd.OperationID] = result
			r.mu.Unlock()
		}
		if err := r.report(result); err != nil {
			logln("worktree-reclaim-result POST failed for", cmd.OperationID+":", err)
			return
		}
		r.mu.Lock()
		r.completed[cmd.OperationID] = true
		delete(r.results, cmd.OperationID)
		r.mu.Unlock()
	}()
}
