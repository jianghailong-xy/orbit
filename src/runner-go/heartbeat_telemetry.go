package main

import (
	"context"
	"sort"
	"sync"
	"time"
)

// Live worktree state is useful UI telemetry, but it is not runner liveness.
// Keep the whole best-effort scan comfortably inside one heartbeat interval and
// never let it delay the control heartbeat itself.
const (
	heartbeatTelemetryTimeout         = 10 * time.Second
	heartbeatTelemetryMaxChangedFiles = 256
	heartbeatTelemetryMaxMergeTargets = 128
)

type heartbeatTelemetryTarget struct {
	// supervisor is identity-only. All fields read by the async collector are
	// immutable DTO values captured while sessionPool.mu is held.
	supervisor       *liveSession
	sessionID        string
	isolationStatus  string
	worktree         *Worktree
	permitGeneration uint64
}

type heartbeatTelemetrySample struct {
	target heartbeatTelemetryTarget
	state  SessionLiveState
	// reportSeq is worktreeReports' sequence when the scan of this session began: a turn-complete,
	// finalize or diff report sent after it carries newer state than this sample does.
	reportSeq uint64
}

// worktreeReportClock orders the scan of a session's worktree against the reports that carry its
// state on their own (turn-complete, finalize, diff). A scan's result is published on the NEXT
// heartbeat, up to a heartbeat interval later, and while a session stays active from one turn to the
// next (an agent turn followed by its task's acceptance shell turn) its permit generation does not
// move, so the generation check in snapshotFor cannot tell a sample scanned before a report from
// one scanned after it. The control plane writes a heartbeat's snapshot over the session's columns
// with no ordering of its own, so a sample older than a turn-complete put that turn's state back to
// before it: a branch tip from before the turn's commit, which a DONE task's delivered identity was
// then frozen from.
type worktreeReportClock struct {
	mu  sync.Mutex
	seq uint64
	// One entry per session this process has reported on: a session id and a counter, kept for the
	// process's life (a runner restarts at every upgrade).
	last map[string]uint64
}

var worktreeReports = &worktreeReportClock{last: map[string]uint64{}}

// now is the sequence a scan starting at this moment is ordered by.
func (c *worktreeReportClock) now() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.seq
}

// reported records that the session's worktree state has just been sent by a report of its own.
// Called once the report's git reads are done, so a scan begun before it is ordered before it.
func (c *worktreeReportClock) reported(sessionID string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.seq++
	c.last[sessionID] = c.seq
}

// supersedes reports whether a report of the session was sent after a scan ordered at seq.
func (c *worktreeReportClock) supersedes(sessionID string, seq uint64) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.last[sessionID] > seq
}

type heartbeatTelemetryCollector func(context.Context, []heartbeatTelemetryTarget) []heartbeatTelemetrySample

// heartbeatTelemetryProbe is a single-flight, latest-wins background cache. A
// blocked/slow scan can consume at most one worker and one pending refresh; the
// heartbeat goroutine only reads the last completed snapshot.
type heartbeatTelemetryProbe struct {
	collect heartbeatTelemetryCollector
	timeout time.Duration
	wake    chan struct{}
	done    chan struct{}

	pendingMu sync.Mutex
	pending   []heartbeatTelemetryTarget

	stateMu sync.RWMutex
	state   []heartbeatTelemetrySample
}

func newHeartbeatTelemetryProbe(timeout time.Duration, collect heartbeatTelemetryCollector) *heartbeatTelemetryProbe {
	if timeout <= 0 {
		timeout = heartbeatTelemetryTimeout
	}
	if collect == nil {
		collect = collectHeartbeatSessionStates
	}
	return &heartbeatTelemetryProbe{
		collect: collect,
		timeout: timeout,
		wake:    make(chan struct{}, 1),
		done:    make(chan struct{}),
	}
}

// trigger replaces any queued work with the newest active-session snapshot and
// never waits for the collector. This is safe to call directly on a heartbeat tick.
func (p *heartbeatTelemetryProbe) trigger(targets []heartbeatTelemetryTarget) {
	p.pendingMu.Lock()
	p.pending = append(p.pending[:0], targets...)
	p.pendingMu.Unlock()
	select {
	case p.wake <- struct{}{}:
	default:
	}
}

func (p *heartbeatTelemetryProbe) takePending() []heartbeatTelemetryTarget {
	p.pendingMu.Lock()
	defer p.pendingMu.Unlock()
	return append([]heartbeatTelemetryTarget(nil), p.pending...)
}

func (p *heartbeatTelemetryProbe) run(ctx context.Context) {
	defer close(p.done)
	for {
		select {
		case <-ctx.Done():
			return
		case <-p.wake:
			jobs := p.takePending()
			scanCtx, cancel := context.WithTimeout(ctx, p.timeout)
			state := p.collect(scanCtx, jobs)
			cancel()
			if ctx.Err() != nil {
				return
			}
			p.stateMu.Lock()
			p.state = append(p.state[:0], state...)
			p.stateMu.Unlock()
		}
	}
}

func (p *heartbeatTelemetryProbe) wait() { <-p.done }

// snapshotFor filters the cache against the current active set. A session that
// parked after its last scan must not have stale mid-turn state replayed after its
// turn-complete update, and neither must one still active whose turn-complete, finalize
// or diff report was sent after its scan began (worktreeReportClock). The result is
// sorted by SessionID: the heartbeat's sessions fact is digested over its bytes, so
// the same states in another order would be sent whole again. The scan keeps the
// pool's random order, so a scan that times out does not always miss the same sessions.
func (p *heartbeatTelemetryProbe) snapshotFor(activeTargets []heartbeatTelemetryTarget) []SessionLiveState {
	active := make(map[string]heartbeatTelemetryTarget, len(activeTargets))
	for _, target := range activeTargets {
		if target.sessionID != "" {
			active[target.sessionID] = target
		}
	}
	p.stateMu.RLock()
	defer p.stateMu.RUnlock()
	out := make([]SessionLiveState, 0, len(p.state))
	for _, sample := range p.state {
		current, ok := active[sample.state.SessionID]
		if ok && current.supervisor == sample.target.supervisor && current.permitGeneration == sample.target.permitGeneration &&
			!worktreeReports.supersedes(sample.state.SessionID, sample.reportSeq) {
			out = append(out, sample.state)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SessionID < out[j].SessionID })
	return out
}

// collectHeartbeatSessionStates is the only live-status path that uses bounded
// Git commands. A shared deadline caps the whole batch rather than multiplying a
// timeout by the number of sessions. If it expires mid-session, that incomplete
// row is omitted and the server retains the last complete state for it.
func collectHeartbeatSessionStates(ctx context.Context, targets []heartbeatTelemetryTarget) []heartbeatTelemetrySample {
	ops := contextWorktreeGitOps(ctx)
	state := make([]heartbeatTelemetrySample, 0, len(targets))
	for _, target := range targets {
		if ctx.Err() != nil {
			break
		}
		if target.sessionID == "" || target.isolationStatus == "" {
			continue
		}
		// Before the first git read: a report sent after this point may carry newer state.
		reportSeq := worktreeReports.now()
		// Base-SHA healing is intentionally local to the immutable worktree copy
		// captured by heartbeatSnapshot. The collector never reads ClaimedSession.
		changedFiles := ops.liveDiffStat(target.worktree)
		changedFiles = nonNilChangedFiles(changedFiles)
		if len(changedFiles) > heartbeatTelemetryMaxChangedFiles {
			changedFiles = changedFiles[:heartbeatTelemetryMaxChangedFiles]
		}
		mergeTargets := ops.mergeTargetsForWT(target.worktree)
		if len(mergeTargets) > heartbeatTelemetryMaxMergeTargets {
			mergeTargets = mergeTargets[:heartbeatTelemetryMaxMergeTargets]
		}
		entry := SessionLiveState{
			SessionID:       target.sessionID,
			IsolationStatus: target.isolationStatus,
			ChangedFiles:    changedFiles,
			// liveDiffStat may heal the telemetry copy's stale fork point. Report that exact
			// post-computation value so the control plane persists the base these files used.
			BaseSha:        target.worktree.baseSha(),
			BranchSha:      ops.effectiveBranchSha(target.worktree),
			WorktreeDirty:  ops.worktreeIsDirty(target.worktree),
			MergeTargets:   mergeTargets,
			BranchMerged:   ops.branchMergedInto(target.worktree),
			WorktreeBranch: ops.currentBranch(target.worktree),

			DefaultMergeTarget: ops.defaultMergeTargetForWT(target.worktree),
		}
		if ctx.Err() != nil {
			break
		}
		state = append(state, heartbeatTelemetrySample{target: target, state: entry, reportSeq: reportSeq})
	}
	return state
}

// heartbeatSessionSnapshot keeps lease supervision over every local supervisor,
// while worktree telemetry is restricted to active turns and read from cache.
func heartbeatSessionSnapshot(pool *sessionPool, telemetry *heartbeatTelemetryProbe) (
	map[string]heartbeatSupervisorSnapshot,
	[]string,
	[]SessionLiveState,
	[]heartbeatTelemetryTarget,
) {
	supervisors, activeTargets := pool.heartbeatSnapshot()
	ids := make([]string, 0, len(supervisors))
	for id, s := range supervisors {
		// Supervised means a supervisor exists: a session still being reclaimed has none yet.
		if s.supervisor == nil {
			continue
		}
		ids = append(ids, id)
	}
	sort.Strings(ids)
	live := telemetry.snapshotFor(activeTargets)
	return supervisors, ids, live, activeTargets
}

type heartbeatSendFunc func(HeartbeatRequest) (*HeartbeatResponse, error)

// sendHeartbeatCycle owns the session-related portion of the real heartbeat
// critical path. It always attempts the POST before kicking off the next telemetry
// scan, and returns the exact cancellation snapshot paired with that request.
//
// The advertised capacity is computed here, from the pool, rather than handed in by
// the caller: what this runner is doing includes background jobs that hold no turn
// permit, and a caller counting permits cannot see them. A draining runner offers
// nothing whatever the account says — it keeps heartbeating only so the reaper spares
// its sessions.
func sendHeartbeatCycle(
	pool *sessionPool,
	telemetry *heartbeatTelemetryProbe,
	request HeartbeatRequest,
	send heartbeatSendFunc,
) (*HeartbeatResponse, map[string]heartbeatSupervisorSnapshot, error) {
	supervisors, supervised, sessions, targets := heartbeatSessionSnapshot(pool, telemetry)
	request.SupervisedSessionIDs = supervised
	request.Sessions = sessions
	request.IdleCapacity, request.BackgroundJobSessionIDs = pool.admissionOccupancy()
	request.SubagentSlots = pool.subagentSlots()
	request.QueuedSubagentRunIDs = pool.queuedSubagentRunIDs()
	// Taken before the probes are read: an event the probes miss was observed after them, so its TS is no earlier
	// than this (session_executing.go).
	executingAt := time.Now().UnixMilli()
	request.Executing = pool.executingEntries()
	if request.Executing != nil {
		request.ExecutingAt = executingAt
	}
	if request.Draining {
		request.IdleCapacity = 0
	}
	// Failed commits whose reason has gone away since. Bounded: this is the heartbeat's critical
	// path, and each check can be a git process.
	expiryCtx, cancelExpiry := context.WithTimeout(context.Background(), time.Second)
	request.ExpiredCommitErrors = failedCommits.expired(expiryCtx)
	cancelExpiry()
	response, err := send(request)
	if err == nil {
		failedCommits.forget(request.ExpiredCommitErrors)
	}
	telemetry.trigger(targets)
	return response, supervisors, err
}

// runHeartbeatTicks makes cadence deterministic in tests. Production passes a
// real ticker; a tick handler must remain bounded by the heartbeat HTTP timeout.
// A receive on now beats between ticks, for news that shouldn't wait up to half
// a minute for the next one; beats still never overlap.
func runHeartbeatTicks(stop <-chan struct{}, ticks <-chan time.Time, now <-chan struct{}, heartbeat func()) {
	for {
		select {
		case <-stop:
			return
		case <-ticks:
			heartbeat()
		case <-now:
			heartbeat()
		}
	}
}
