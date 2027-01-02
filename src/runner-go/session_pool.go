package main

import (
	"context"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// warmEngineTTL is how long an idle interactive engine is kept for a zero-startup
// continuation. The Orbit session itself remains resumable after this expires; only
// the local coding-runtime supervisor is recycled.
//
// The value is the owner's decision, not something derived here: on 2026-09-12 the
// owner set it to four hours. A warm engine saves the next turn's startup and holds
// its resident memory while it waits, but this TTL is not what bounds that memory —
// the pool is. Resident engines, active and warm together, are capped at
// maxConcurrent, and warm ones only hold capacity no active turn is promised: a turn
// that needs the slot evicts the least-recently-active warm engine first. A longer
// TTL therefore means fewer cold starts, and once the pool is full it is LRU eviction,
// not this timer, that recycles engines.
//
// Measured on this host on 2026-09-12: nine engines at 1826 MB PSS together (~200 MB
// each), 13.4 GB of memory available, all 8191 MB of swap in use. maxConcurrent is 16
// in this host's config and the control plane lowers it to 12, so resident engines
// top out near 2.4 GB here, and near 3.2 GB at 16.
const warmEngineTTL = 4 * time.Hour

// warmResidencyHardCap is the absolute ceiling on one idle engine's warm residency, every
// renewal for a live Monitor included. A Monitor runs its watch command inside the engine
// process, so recycling the engine ends a watch the agent asked for and is waiting on, and
// Claude writes a <task-notification> only for a Monitor that ends by itself: the wait is
// simply gone (stage 1 reports it; this is the part that does not do it in the first place).
//
// The pin is a deferral, not an exemption. But a deferral that a running process renews is a
// deferral a Monitor that watches forever renews forever, and this host has a global-OOM
// history (2026-08-31: five runner drops in one day, swap fully consumed). Peak memory is
// bounded elsewhere — warm engines never exceed the resident cap — so what this bounds is how
// long one watch may hold a slot: 12h, measured from the end of the last turn Orbit delivered
// (liveSession.lastOrbitTurnAt). Long enough to outlive a watch somebody still has a session
// open for, and the slot comes back inside a day.
const warmResidencyHardCap = 12 * time.Hour

type poolTimer interface {
	Stop() bool
}

type poolClock interface {
	Now() time.Time
	AfterFunc(time.Duration, func()) poolTimer
}

type realPoolClock struct{}

func (realPoolClock) Now() time.Time { return time.Now() }
func (realPoolClock) AfterFunc(d time.Duration, f func()) poolTimer {
	return time.AfterFunc(d, f)
}

// liveSession is the runner-side supervisor for one Orbit session. A supervisor
// may be active (holding a turn permit), warm (idle with a resident engine), or
// cold (idle without an engine). These are deliberately runner-internal states;
// the control-plane status remains AWAITING_INPUT while both warm and cold.
//
// Every field below is protected by sessionPool.mu. engineGeneration identifies
// one concrete runtime generation so a late Wait from an evicted process cannot
// clear a replacement process that has already started.
type liveSession struct {
	id     string
	cancel context.CancelFunc // whole supervisor: real end/cancel only
	job    *ClaimedSession    // newest claim payload; consumed before a cold spawn
	wake   chan struct{}
	done   chan struct{} // closed after supervisor cleanup completes

	// A process-owner takeover must not reuse a supervisor from the predecessor
	// epoch. detaching distinguishes that no-finalize handoff from a real UI cancel.
	detaching bool
	detach    context.CancelFunc
	// released: this detach is the control plane's release of the session for a replacement run
	// (detachExpectedForRelease), not a takeover, so the supervisor WIP-commits its checkout before it returns.
	released bool
	doneOnce sync.Once

	active        bool // owns a turn permit
	permitPending bool // server claim is installed but still waiting for local capacity
	// returningSlot: waitActive is giving this session's pending claim back (returnFullSlot); no permit is granted
	// under it meanwhile, since the control plane may already have put the session back in its queue.
	returningSlot bool
	// slotReturnRefused is the permit generation whose claim the control plane would not take back (a turn was
	// already leased under it, or another process of this runner holds its lease): that claim waits here for its slot,
	// and the control plane, refusing, names the wait on the session (enginePhase waiting_for_slot).
	slotReturnRefused uint64
	// Incremented for every server claim, including a claim that races the tail
	// of the prior turn while active is still true locally. A late ack may release
	// only the exact permit generation under which its turn ran.
	permitGeneration uint64
	// heldForUpdate: this session's turn ended while the pool drained for an update, and the
	// control plane handed its permit straight to a queued follow-up (holdFollowUpForUpdate). The
	// follow-up does not start here (waitActive) and is not a turn in flight: it stays RUNNING for
	// the updated runner to reclaim, as a claim that races closeForUpdate does.
	heldForUpdate bool
	// completingTurn: this permit's turn has ended and its /turn-complete is out
	// (beginTurnCompletion), so the control plane may already have handed the permit to a queued
	// follow-up and woken the inbox before its answer arrives. startedWhileCompleting: in that window
	// the follow-up passed waitActive and went to the engine, so it is a turn in flight and is not
	// held for an update (holdFollowUpForUpdate).
	completingTurn         bool
	startedWhileCompleting bool
	// heldForSwap: this session's turn is held back by a Claude login swap on the folder it runs in
	// (claude_account_swap_relay.go): its permit is here, but waitActive does not let the turn start
	// until the swap ends, and the swap does not count it as a turn to wait for. jobAfterSwap: its
	// claim arrived after the swap was reported, so it already names the account's new folder.
	heldForSwap  bool
	jobAfterSwap bool

	resident         bool // an engine is starting/running/being reaped
	engineGeneration uint64
	engineCancel     context.CancelFunc
	evictRequested   bool
	// selfDrivenTurn: this resident engine is running a turn Orbit did not deliver — a
	// Monitor event, a <task-notification>, a ScheduleWakeup. It holds no permit, and it
	// is not idle either, so nothing that recycles warm engines takes it (engineTurnEvent).
	selfDrivenTurn bool

	idleGeneration uint64
	warmTimer      poolTimer
	// coldSince is when this supervisor last went cold (coldLocked), zero while it is not: what retireCold measures
	// supervisorRetireAfter from. Kept by noteColdLocked, which every state change passes through (signalLocked).
	coldSince  time.Time
	lastActive time.Time // LRU key: when active -> warm most recently
	// lastOrbitTurnAt is when the last turn ORBIT delivered ended — park, and nothing else. The
	// warm timer moves lastActive at the end of a turn the engine started on its own, and the
	// Monitor pin must not move with it: an engine a Monitor keeps waking would otherwise push
	// its own ceiling forward on every wake and never reach it.
	lastOrbitTurnAt time.Time

	// monitorProbe is this run's read-only "does the engine still have a Monitor running"
	// query, and nil where no tailer is at stake. A plain func keeps the tailer out of the
	// pool. It is called under p.mu, and the tailer calls into the pool from under its own
	// lock (bgTailer.holdFor), so it must be lock-free on the tailer's side.
	monitorProbe func() bool
	// subagentProbe is this run's "is a SubAgent of this session still running" query
	// (subagent.go), nil where no job service is at stake. Lock-free on the service's side, like
	// monitorProbe, because it is called under p.mu.
	subagentProbe func() bool
	// executingProbe is this run's "what is executing in it" (session_executing.go), nil until the run has its
	// tailer and adopted jobs. Unlike the two above it is never called under p.mu (executingEntries).
	executingProbe func(resident bool) executingSnapshot
}

// heartbeatSupervisorSnapshot binds a heartbeat response to the exact local
// supervisor that was advertised in its request. The pointer is the epoch token:
// a delayed lease-loss response must never detach a replacement with the same id.
type heartbeatSupervisorSnapshot struct {
	supervisor       *liveSession
	permitGeneration uint64
	cancel           context.CancelFunc
	// reclaiming says a reclaim's background start of this session had not ended when the request
	// was made (reclaimStarter): its takeover fence may still be up, and its supervisor may not exist
	// yet (supervisor nil). A merge or commit the answer delivers for it is left for a later beat.
	reclaiming bool
}

// worktreeOperationState serializes heartbeat-delivered Commit/Merge work with
// provider activation, finalization, and terminal Resume takeover. A fence stops
// new operations; done joins the one operation that may already have linearized.
type worktreeOperationState struct {
	fenced  bool
	running bool
	done    chan struct{}
	// takeovers counts the supervisor takeovers holding the fence open. A takeover that meets a
	// detaching predecessor holds it across the gap where this session has no supervisor at all —
	// from the predecessor's cleanup to the replacement's registration — and that one has no
	// supervisor to belong to, so each takeover releases its own hold. A takeover that reuses a
	// live supervisor holds it with that supervisor still active and parkable, which is why no
	// supervisor's lifecycle may lower the fence while this is non-zero: the count lives in this
	// entry, and the park that lowered the fence would take the entry — and the hold — with it.
	takeovers int
}

// worktreeHolder is one reason a session's checkout is not free right now. A
// refused merge or commit names the holders that refused it, and one that runs
// names the live background jobs it ran beside; the turn permit alone used to
// stand in for the set, which made every writer that outlives its turn invisible.
type worktreeHolder struct {
	kind string // one of the worktreeHeldBy* kinds
	name string // what a refusal calls this holder
}

const (
	worktreeHeldByEngine        = "engine"
	worktreeHeldByBackgroundJob = "background job"
	worktreeHeldByOperation     = "worktree operation"
)

func (h worktreeHolder) String() string { return h.kind + " " + h.name }

// bgHold is one live background writer of a checkout. runnerHosted is the fact a
// capacity ledger needs and a fence does not: a shell the engine owns dies with
// it, so it is never the reason a parked session still costs anything, while a
// runner-hosted job goes on running across an engine eviction.
type bgHold struct {
	name         string
	runnerHosted bool
	// watch marks a runner-hosted job that costs this machine nothing (bgJobTakesNoSlot): it holds
	// the checkout like any other, and is no capacity.
	watch bool
}

// subagentSlot tracks one SubAgent's place in the runner's shared maxConcurrent pool: local SubAgents
// (sessionID != "") and remote SubAgents hosted on this runner (sessionID == ""). A direct foreground
// delegate call (foreground == true) may reuse its active parent session's turn slot so a full runner
// (or maxConcurrent == 1) never deadlocks waiting for a child to finish; every other SubAgent (background,
// detached, workflow, remote, or a 2nd+ parallel foreground call) takes a slot of its own and queues FIFO
// until one frees.
type subagentSlot struct {
	id         string
	sessionID  string
	foreground bool
	granted    bool
	ready      chan struct{}
}

// sessionPool owns both concurrency resources:
//   - at most max active turn permits;
//   - at most max resident engines (active + warm).
//
// Warm engines only consume capacity not promised to active turns. Activating a
// cold session therefore evicts the least-recently-active warm engine first. The
// victim remains counted as resident until its process Wait completes, so a new
// process can never transiently push resident engines past its claim's limit.
type startingSession struct {
	active bool
	cancel context.CancelFunc
	done   chan struct{}
}

type sessionPool struct {
	previewMounts *previewMountManager // set before the run loop starts its workers

	mu          sync.Mutex
	max         int
	burst       int // extra permits and engines available to over-capacity claims
	clock       poolClock
	sessions    map[string]*liveSession
	worktreeOps map[string]*worktreeOperationState
	// bgJobs is sessionID → live background shell id → what is known about it: the
	// name a receipt calls it, and whether the runner hosts it. A shell is a writer
	// of the checkout for exactly as long as it runs, and it routinely outlives the
	// turn that launched it.
	bgJobs map[string]map[string]bgHold
	// hostless is sessionID → the runner-hosted jobs of that session no supervisor hosts right now:
	// handed on by a supervisor whose runner is re-executing into a self-update, or adopted from their
	// records before any supervisor started (background_job_handoff.go). The pool keeps them because it
	// outlives supervisors, and a session that stays cold has none.
	hostless map[string][]*bgJob
	// reclaiming is sessionID → whether its reclaim starts it active: the sessions a reclaim has taken
	// over whose supervisor its background start (reclaimStarter) has not made yet. Such a session has
	// no supervisor to advertise, and its takeover's fence keeps every merge and commit out of its
	// checkout until the start ends; what this map adds is that a RUNNING one already holds its slot
	// (admissionIdleCapacity) and that its checkout is live (ids).
	reclaiming map[string]bool
	// starting is sessionID → an asynchronous claimed-session start whose checkout is being set up
	// off the claim loop (runloop.go). Like reclaiming, an active entry holds its slot in
	// admissionOccupancyLocked, keeps its checkout live in ids and reclaimStates, and defers
	// heartbeat worktree ops in heartbeatSnapshot; unlike reclaiming, it carries a cancel hook so
	// CancelSessionIDs, lease loss, or takeover aborts a slow clone immediately instead of waiting
	// for tens of thousands of files to finish.
	starting map[string]*startingSession
	// checkoutHolds is sessionID → closed when the sweep, or the start, that has the session's checkout is done with it
	// (checkout_hold.go). sweepStopped: the run loop is stopping and the sweep takes no further checkout.
	checkoutHolds map[string]chan struct{}
	sweepStopped  bool
	// subagents is runID → slot entry for every local or remote SubAgent queued or executing on this runner;
	// subagentQueue holds the ones still waiting for a slot in FIFO order.
	subagents             map[string]*subagentSlot
	subagentQueue         []*subagentSlot
	onSubagentQueueChange func()
	changed       chan struct{}
	// capacityClaims: the control plane takes a full runner's claim scope (fullScope, claimScope) and gives back a
	// claim the runner has no slot for (return-slot reason runner_full). Set from each heartbeat answer; false for an
	// older control plane, which gets the claims it always got.
	capacityClaims bool
	// claimRefusedFull: the last claim went out with a full runner's claim scope and came back empty, so sessions
	// may be queued for this runner that it had no room for. The next release of capacity (signalLocked) says
	// capacityFreed once and clears it; a runner whose last claim was not refused for capacity never does.
	claimRefusedFull bool
	// capacityFreed makes the claim gate due (linkGates.markClaim). Called under p.mu: it must not block. Nil where
	// no link stands behind the pool.
	capacityFreed func()
	// holdForPerson: the control plane's last heartbeat answer said a person is waiting on a session queued for this
	// runner (HeartbeatResponse.PersonWaiting), and no claim has been answered since. While it holds, one free slot is
	// kept from the SubAgent queue (canAdmitSubagentLocked) and a claim is asked for instead, which the control plane
	// answers person first. It ends with the next claim's answer, whatever it is (claimAnswered): an empty one, or one
	// whose session has taken its slot. So a word that is stale — the session already claimed, or one no claim can take
	// — costs the SubAgents one claim, never more. personHoldGeneration tells a later word from the one a claim was
	// asked under, so a claim answered after a new word does not end it.
	holdForPerson        bool
	personHoldGeneration uint64
	// returnFullSlot gives back to the control plane the claim of a session this runner has no slot for
	// (POST /runner/sessions/:id/return-slot, reason runner_full), answering the session's status after it and whether
	// the slot was given back. Set by runLoop; nil in a pool no control plane stands behind.
	returnFullSlot func(ctx context.Context, sessionID string) (status string, returned bool, err error)

	// closedForUpdate is set once, by closeForUpdate, when this runner has decided to re-execute
	// into a newer release; from then on no turn begins here (waitActive).
	closedForUpdate bool
	// drainingForUpdate is set by drainForUpdate once a release has waited out
	// selfUpdateDeferralLimit: this runner claims nothing more (admissionIdleCapacity) and tells
	// the control plane it is draining, so the turns in flight run out and the update can follow.
	drainingForUpdate bool
	// lastActivityAt is when a turn last ended or a session or turn was last claimed here
	// (markActivityLocked). An automatic update waits until it is selfUpdateQuietWindow behind
	// (closeForUpdate): the gap between two turns of a conversation is not idle.
	lastActivityAt time.Time
	// updateAskedByOwner: the owner pressed Update Runner Now. Their update waits only for the turns
	// in flight, not for the quiet window (updateWhenNoTurnInFlight).
	updateAskedByOwner bool
	// accountSwap is the Claude login swap in progress, nil when none is: every session on one of its
	// two folders starts no turn until it ends (claude_account_swap_relay.go).
	accountSwap *poolAccountSwap

	// admissionHold is why this runner takes no new work now, or "" (managed_disk_reserve.go). Read
	// without p.mu, so whoever sets it never measures anything under the pool's lock.
	admissionHold atomic.Pointer[string]

	// claimInFlight: a claim has been asked for and its answer, which may name any session, has not been taken on yet
	// (setClaimInFlight). No supervisor retires meanwhile (retireCold).
	claimInFlight bool

	// checkoutIdleSeq increments whenever a resident engine stops/recycles, a turn parks, or a
	// supervisor exits so a waiting worktreeSweeper.sweepResumable knows a previously busy
	// checkout may now be reclaimable.
	checkoutIdleSeq atomic.Uint64
	// onCheckoutIdle, when set by runLoop, nudges worktreeSweeper when a checkout transitions
	// idle while a resumable-sweep wait is pending. Called outside p.mu.
	onCheckoutIdle atomic.Pointer[func()]
}

func (p *sessionPool) setOnCheckoutIdle(fn func()) {
	if fn == nil {
		p.onCheckoutIdle.Store(nil)
		return
	}
	p.onCheckoutIdle.Store(&fn)
}

func (p *sessionPool) notifyCheckoutIdle() {
	p.checkoutIdleSeq.Add(1)
	if fp := p.onCheckoutIdle.Load(); fp != nil && *fp != nil {
		(*fp)()
	}
}

func newSessionPool(max int) *sessionPool {
	return newSessionPoolWithClock(max, realPoolClock{})
}

func newSessionPoolWithClock(max int, clock poolClock) *sessionPool {
	if max < 1 {
		max = 1
	}
	return &sessionPool{
		max:         max,
		clock:       clock,
		sessions:    map[string]*liveSession{},
		worktreeOps: map[string]*worktreeOperationState{},
		bgJobs:      map[string]map[string]bgHold{},
		reclaiming:  map[string]bool{},
		starting:    map[string]*startingSession{},
		subagents:   map[string]*subagentSlot{},
		changed:     make(chan struct{}),
	}
}

// markReclaiming records a session a reclaim has taken over and not started yet (reclaiming).
func (p *sessionPool) markReclaiming(id string, active bool) {
	p.mu.Lock()
	p.reclaiming[id] = active
	p.mu.Unlock()
}

// unmarkReclaiming ends that record once the session's start has ended, started or not.
func (p *sessionPool) unmarkReclaiming(id string) {
	p.mu.Lock()
	delete(p.reclaiming, id)
	p.mu.Unlock()
}

// isReclaiming reports whether a reclaim's start of id has yet to end.
func (p *sessionPool) isReclaiming(id string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	_, ok := p.reclaiming[id]
	return ok
}

// sessionIDs is every session this process supervises right now, in whatever state: a cold
// supervisor holds no engine, but it is still this runner's session and the next claim resumes it in
// the account its state was opened under.
func (p *sessionPool) sessionIDs() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	ids := make([]string, 0, len(p.sessions))
	for id := range p.sessions {
		ids = append(ids, id)
	}
	return ids
}

// isCold reports whether the pool holds session id with no engine of it starting, running or being
// reaped, no turn permit, and no takeover or reclaim under way: a session whose conversation only its
// next claim would touch (carryColdSessionsOff).
func (p *sessionPool) isCold(id string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	s := p.sessions[id]
	return s != nil && !s.resident && !s.active && !s.detaching && !p.reclaiming[id]
}

func (p *sessionPool) worktreeOpLocked(id string) *worktreeOperationState {
	state := p.worktreeOps[id]
	if state == nil {
		state = &worktreeOperationState{}
		p.worktreeOps[id] = state
	}
	return state
}

// worktreeHoldersLocked enumerates everything that holds this session's
// checkout: the engine while a turn runs in it, every live background job, and a
// manual operation that has already linearized. It says who is there, not who may
// proceed — the fence and `running` decide that (beginHeartbeatWorktreeOperation).
//
// The turn's engine and a running operation are what refuse a commit, and the refusal
// names them (worktreeOperationRefusal). A background job refuses nothing: a commit runs
// beside it and names it in its receipt (beginManualWorktreeOperation). None of them
// holds a merge, which replays committed work in a scratch worktree (heartbeatMerge).
// The worktree GC, which deletes the directory, is the one thing a live job holds off (ids).
//
// A parked engine is no holder at all, whatever it left running: between turns
// neither it nor its MCP servers — Orbit's own, or any the agent configured — are
// waited on or stopped for a commit.
func (p *sessionPool) worktreeHoldersLocked(id string) []worktreeHolder {
	names := make([]string, 0, len(p.bgJobs[id]))
	for _, hold := range p.bgJobs[id] {
		names = append(names, hold.name)
	}
	sort.Strings(names) // a receipt reads the same twice
	var holders []worktreeHolder
	if s := p.sessions[id]; s != nil && s.resident && s.active {
		holders = append(holders, worktreeHolder{kind: worktreeHeldByEngine, name: id})
	}
	for _, name := range names {
		holders = append(holders, worktreeHolder{kind: worktreeHeldByBackgroundJob, name: name})
	}
	if state := p.worktreeOps[id]; state != nil && state.running {
		holders = append(holders, worktreeHolder{kind: worktreeHeldByOperation, name: id})
	}
	return holders
}

// worktreeHolders answers "who holds this checkout" from outside the pool.
func (p *sessionPool) worktreeHolders(id string) []worktreeHolder {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.worktreeHoldersLocked(id)
}

// backgroundJobCounts reports, per session, how many runner-hosted background jobs
// are alive right now. This is the capacity account, and it is a number rather than
// a bit because it is spent as one: a runner-hosted job goes on running with no turn
// permit and no engine, so activeCount() cannot see it, and a runner that admits work
// against permits alone admits it onto a machine that is already busy.
//
// What it is not for is keeping an engine resident. Eviction is lossless now — that
// is the whole of stages 1 and 2 — so a live job is a reason to take less new work,
// never a reason to hold 200 MB of parked engine.
func (p *sessionPool) backgroundJobCounts() map[string]int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.backgroundJobCountsLocked()
}

func (p *sessionPool) backgroundJobCountsLocked() map[string]int {
	counts := map[string]int{}
	for sessionID, jobs := range p.bgJobs {
		n := 0
		for _, hold := range jobs {
			if hold.runnerHosted && !hold.watch {
				n++
			}
		}
		if n > 0 {
			counts[sessionID] = n
		}
	}
	return counts
}

// admissionIdleCapacity reports the number of ordinary slots available. A shared
// checkout with several runner-hosted jobs still takes just one slot.
func (p *sessionPool) admissionIdleCapacity() int {
	idle, _ := p.admissionOccupancy()
	return idle
}

// admissionOccupancy reports ordinary idle capacity and sessions that occupy a slot only
// through background jobs of their own — no turn permit, no reclaim under way — which
// the heartbeat reports as backgroundJobSessionIds, so the control plane can show them
// as running (sorted). A draining runner offers no capacity, and its job holders still
// hold their slots.
func (p *sessionPool) admissionOccupancy() (int, []string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	occupied, backgroundOnly := p.admissionOccupancyLocked()
	if p.drainingForUpdate || p.admissionHoldReason() != "" {
		return 0, backgroundOnly
	}
	return max(0, p.max-occupied), backgroundOnly
}

func (p *sessionPool) admissionOccupancyLocked() (int, []string) {
	occupied := make(map[string]bool, len(p.sessions))
	for id, s := range p.sessions {
		if s.active || s.permitPending {
			occupied[id] = true
		}
	}
	// A RUNNING session still being reclaimed takes its slot the moment it starts.
	for id, active := range p.reclaiming {
		if active {
			occupied[id] = true
		}
	}
	// An active claimed session whose checkout is being prepared off the claim loop holds its slot too.
	for id, st := range p.starting {
		if st.active {
			occupied[id] = true
		}
	}
	var backgroundOnly []string
	for sessionID := range p.backgroundJobCountsLocked() {
		if !occupied[sessionID] {
			occupied[sessionID] = true
			backgroundOnly = append(backgroundOnly, sessionID)
		}
	}
	sort.Strings(backgroundOnly)
	return len(occupied) + p.subagentSlotsLocked(), backgroundOnly
}

// canClaim says whether this runner asks for a claim at all. It reads admissionOccupancyLocked — permits, claims still
// pending, reclaims under way and background-only holders, the count the heartbeat reports as idleCapacity — which is
// at least canAdmitTurnLocked's (permits plus other sessions' holders) for every session but a holder itself, whose
// own job canAdmitTurnLocked leaves out. So: below max, any claim; at or over it, only one claimScope names — a Run now
// claim while burst room is left, or a message for one of those holders, which the slot its own job holds admits —
// and a claim it is handed anyway is given back (waitActive). An older control plane takes no scope: there, as before,
// the runner asks while burst room is left, and a claim it cannot start waits here for its slot.
func (p *sessionPool) canClaim() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.drainingForUpdate || p.closedForUpdate || p.admissionHoldReason() != "" {
		return false
	}
	occupied, holders := p.admissionOccupancyLocked()
	if occupied < p.max {
		return true
	}
	if !p.capacityClaims {
		return occupied-p.max < p.burst
	}
	scope, _ := p.fullClaimScopeLocked(occupied, holders)
	return len(scope) > 0 || occupied-p.max < p.burst
}

// claimScope is what a claim from a full runner may take (GET /runner/sessions/claim?fullScope=): full is false while a
// slot is free, or for an older control plane, and the claim is ordinary. On a full runner, an ordinary claim may take
// only the sessions scope names — those held by a background job alone, whose message the slot their own job holds
// admits (canAdmitTurnLocked leaves a session's own jobs out), and only while the runner is not past max — and a Run
// now claim may take any session while burst room is left. An empty scope takes no ordinary claim at all.
func (p *sessionPool) claimScope() (scope []string, full bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	occupied, holders := p.admissionOccupancyLocked()
	if !p.capacityClaims || occupied < p.max {
		return nil, false
	}
	return p.fullClaimScopeLocked(occupied, holders)
}

func (p *sessionPool) fullClaimScopeLocked(occupied int, holders []string) ([]string, bool) {
	if occupied > p.max {
		return []string{}, true
	}
	return append([]string{}, holders...), true
}

// setCapacityClaims records whether the control plane takes a full runner's claim scope and its returned claims. A
// change wakes every waiter: a claim that landed before the first heartbeat answer said so — a cold supervisor's
// included — is given back now rather than at some later change of the pool.
func (p *sessionPool) setCapacityClaims(on bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.capacityClaims == on {
		return
	}
	p.capacityClaims = on
	p.signalLocked(nil)
}

// idleForTmpSweep says whether nothing is running here that could be using /tmp: no session holds a turn, an
// engine, a self-driven turn or a reclaim, and no background job runs (managed_tmp.go).
func (p *sessionPool) idleForTmpSweep() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, s := range p.sessions {
		if s.active || s.resident || s.selfDrivenTurn {
			return false
		}
	}
	for _, active := range p.reclaiming {
		if active {
			return false
		}
	}
	if len(p.starting) > 0 {
		return false
	}
	for _, jobs := range p.bgJobs {
		if len(jobs) > 0 {
			return false
		}
	}
	return len(p.hostless) == 0 && len(p.subagents) == 0
}

// setAdmissionHold sets why this runner takes no new work ("" for none) and returns what it was before.
func (p *sessionPool) setAdmissionHold(reason string) string {
	if before := p.admissionHold.Swap(&reason); before != nil {
		return *before
	}
	return ""
}

// admissionHoldReason is why this runner takes no new work now, or "" when it takes work: while it is set the
// pool offers no capacity (admissionOccupancy) and no reclaimed RUNNING session starts (waitReclaimPermit).
func (p *sessionPool) admissionHoldReason() string {
	if reason := p.admissionHold.Load(); reason != nil {
		return *reason
	}
	return ""
}

// waitReclaimPermit holds the start of a reclaimed RUNNING session until it can take a turn permit as a claim takes
// one: fewer sessions hold a slot than max, counted as admissionOccupancy counts them but without the sessions still
// being reclaimed, this one among them (a claim counts those as holding their slots, so none can take the slot meanwhile),
// memory has room for one more turn (mem), and the data volume is above its free-space reserve (admissionHoldReason,
// managed_disk_reserve.go). The reclaim's starts call it one at a time (reclaimStarter.run), so each one started is a
// permit holder the next one counts. It returns when the permit is free, or when ctx ends: a start then still runs, and
// detaches on the cancelled loop. Each reserve says in the log when it refuses and when it lifts, once per change.
func (p *sessionPool) waitReclaimPermit(ctx context.Context, mem *turnMemoryGate) {
	for {
		p.mu.Lock()
		free := p.reclaimSlotsTakenLocked() < p.max
		changed := p.changed
		p.mu.Unlock()
		if free && p.admissionHoldReason() == "" && mem.admits() {
			return
		}
		// A permit coming free signals the pool; memory coming back signals nothing, so it is read again.
		recheck := time.NewTimer(mem.recheckEvery())
		select {
		case <-ctx.Done():
			recheck.Stop()
			return
		case <-changed:
		case <-recheck.C:
		}
		recheck.Stop()
	}
}

// reclaimSlotsTakenLocked is how many sessions hold a slot for a reclaimed start: every turn permit holder, and every
// session whose runner-hosted jobs still run.
func (p *sessionPool) reclaimSlotsTakenLocked() int {
	occupied := make(map[string]bool, len(p.sessions))
	for id, s := range p.sessions {
		if s.active {
			occupied[id] = true
		}
	}
	for id := range p.backgroundJobCountsLocked() {
		occupied[id] = true
	}
	return len(occupied) + p.subagentSlotsLocked()
}

// holdWorktreeForBackgroundJob records one background shell as a live writer of
// the session's checkout. The hold raises no fence: a merge or commit runs beside a
// live writer and names it in its receipt. jobID is the launching tool_use id; name
// is what that receipt will call it.
func (p *sessionPool) holdWorktreeForBackgroundJob(sessionID, jobID, name string) {
	p.holdWorktreeWriter(sessionID, jobID, bgHold{name: name})
}

// holdWorktreeForRunnerJob records the same hold for a job the RUNNER spawned and
// owns. It holds the checkout identically — a writer is a writer — and is
// additionally counted, because this is the work that survives engine eviction
// and therefore the work a capacity account has to know about.
func (p *sessionPool) holdWorktreeForRunnerJob(sessionID, jobID, name string) {
	p.holdWorktreeWriter(sessionID, jobID, bgHold{name: name, runnerHosted: true})
}

// holdWorktreeForRunnerWatch records the hold of a watch the runner hosts: the checkout
// is held as for any runner-hosted job, and the watch is not counted, because a job
// that only waits costs this machine nothing.
func (p *sessionPool) holdWorktreeForRunnerWatch(sessionID, jobID, name string) {
	p.holdWorktreeWriter(sessionID, jobID, bgHold{name: name, runnerHosted: true, watch: true})
}

func (p *sessionPool) holdWorktreeWriter(sessionID, jobID string, hold bgHold) {
	if sessionID == "" || jobID == "" {
		return
	}
	if hold.name == "" {
		hold.name = jobID
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	jobs := p.bgJobs[sessionID]
	if jobs == nil {
		jobs = map[string]bgHold{}
		p.bgJobs[sessionID] = jobs
	}
	jobs[jobID] = hold
}

// releaseWorktreeBackgroundJob retires one background shell's hold.
func (p *sessionPool) releaseWorktreeBackgroundJob(sessionID, jobID string) {
	if sessionID == "" || jobID == "" {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	jobs := p.bgJobs[sessionID]
	hold, held := jobs[jobID]
	if !held {
		return
	}
	delete(jobs, jobID)
	if len(jobs) == 0 {
		delete(p.bgJobs, sessionID)
	}
	if hold.runnerHosted && !hold.watch {
		p.signalLocked(nil)
	}
}

// worktreeHoldsFor binds this registry to one session, so a component that knows
// shells but not sessions can declare its writers.
func (p *sessionPool) worktreeHoldsFor(sessionID string) worktreeHoldRegistry {
	return sessionWorktreeHolds{pool: p, sessionID: sessionID}
}

type sessionWorktreeHolds struct {
	pool      *sessionPool
	sessionID string
}

func (h sessionWorktreeHolds) holdWorktree(jobID, name string) {
	h.pool.holdWorktreeForBackgroundJob(h.sessionID, jobID, name)
}

func (h sessionWorktreeHolds) holdRunnerJob(jobID, name string) {
	h.pool.holdWorktreeForRunnerJob(h.sessionID, jobID, name)
}

func (h sessionWorktreeHolds) holdRunnerWatch(jobID, name string) {
	h.pool.holdWorktreeForRunnerWatch(h.sessionID, jobID, name)
}

func (h sessionWorktreeHolds) releaseWorktree(jobID string) {
	h.pool.releaseWorktreeBackgroundJob(h.sessionID, jobID)
}

// worktreeOperationRefusal is the sentence a refused merge or commit sends back to
// the control plane in place of doing the work. It names what refuses one — a
// turn's engine, an operation already running — and never a background job, which
// refuses nothing. It is read immediately after the refusal, in the same goroutine:
// a holder that ended in between only downgrades the message to the supersession
// wording — it can never turn a refusal into a pass, because
// beginHeartbeatWorktreeOperation already decided.
func (p *sessionPool) worktreeOperationRefusal(id, operation string) string {
	p.mu.Lock()
	holders := p.worktreeHoldersLocked(id)
	p.mu.Unlock()
	names := make([]string, 0, len(holders))
	for _, h := range holders {
		if h.kind != worktreeHeldByBackgroundJob {
			names = append(names, h.String())
		}
	}
	if len(names) == 0 {
		// Nothing that refuses holds it: the server claimed this exact epoch before
		// returning the heartbeat, which is a different fact and reads differently.
		return operation + " was superseded before local execution"
	}
	return operation + " was refused: this checkout is still held by " + strings.Join(names, ", ")
}

func (p *sessionPool) fenceWorktreeOperationLocked(id string) <-chan struct{} {
	state := p.worktreeOpLocked(id)
	state.fenced = true
	if state.running {
		return state.done
	}
	return nil
}

// beginWorktreeTakeover closes admission before a claim/takeover. It returns the exact
// in-flight operation's completion barrier, if any, and the release that ends the takeover.
//
// The release is what keeps this fence from outliving its reason. A fence a supervisor
// raises is lowered by that same supervisor's lifecycle (park, register, finish); this one is
// not a supervisor's — it is raised for a row whose supervisor is being replaced, and for as
// long as it is held even a live supervisor may not lower it (releaseWorktreeFenceLocked) —
// so the takeover lowers its own, for whatever supervisor the map holds by then or for none.
// Callers release once they have started the replacement supervisor or given the row up —
// both, because a row given up is exactly the case that used to leave a checkout fenced for
// the life of the process.
func (p *sessionPool) beginWorktreeTakeover(id string) (<-chan struct{}, func()) {
	p.mu.Lock()
	done := p.fenceWorktreeOperationLocked(id)
	state := p.worktreeOps[id]
	state.takeovers++
	p.mu.Unlock()

	var once sync.Once
	return done, func() {
		once.Do(func() {
			p.mu.Lock()
			if current := p.worktreeOps[id]; current == state && state.takeovers > 0 {
				state.takeovers--
				// A supervisor that is ACTIVE meanwhile owns the fence under its own rules and
				// lowers it in its own lifecycle; releaseWorktreeFenceLocked lowers it for an id
				// nobody took. A parked or cold one took nothing: it already lowered the fence it
				// raised, and it will not run another park until a turn gives it one, so this hold
				// has to come down here or it stays up until that turn ends or the engine is
				// evicted — the fence-outliving-its-reason shape of the 2026-09-15 incident.
				if state.takeovers == 0 {
					if supervisor := p.sessions[id]; supervisor == nil || (!supervisor.active && !supervisor.permitPending) {
						p.releaseWorktreeFenceLocked(id, supervisor)
					}
				}
			}
			p.mu.Unlock()
		})
	}
}

func (p *sessionPool) releaseWorktreeFenceLocked(id string, expected *liveSession) {
	if p.sessions[id] != expected {
		return
	}
	state := p.worktreeOps[id]
	if state == nil {
		return
	}
	// A takeover is holding this fence open, and only that takeover's own release ends it. A
	// supervisor's lifecycle runs inside the same window — a takeover that matches the process
	// owner leaves its supervisor alive, so the turn that was already ending when the claim
	// arrived still parks — and lowering here takes the takeover's hold down with it: the count
	// lives in this entry, so the delete below loses it, and the release that was going to
	// lower the fence finds no entry to lower and no way to raise another.
	if state.takeovers > 0 {
		return
	}
	state.fenced = false
	if !state.running {
		delete(p.worktreeOps, id)
	}
}

// takeoverPendingLocked reports whether a supervisor takeover is holding this checkout's
// fence open right now. It is the difference between a fence something is still coming for
// and one nobody is.
func (p *sessionPool) takeoverPendingLocked(id string) bool {
	state := p.worktreeOps[id]
	return state != nil && state.takeovers > 0
}

// beginHeartbeatWorktreeOperation binds a command to the exact supervisor map
// captured in its heartbeat request. expected=nil is meaningful: it permits a
// completed session only while no replacement supervisor has since appeared.
func (p *sessionPool) beginHeartbeatWorktreeOperation(
	id string,
	expected *liveSession,
	expectedPermit uint64,
	requireSupervisor bool,
) (func(), bool) {
	p.mu.Lock()
	current := p.sessions[id]
	if current != expected ||
		(requireSupervisor && current == nil) ||
		(current != nil &&
			(current.active || current.detaching || current.permitGeneration != expectedPermit)) {
		p.mu.Unlock()
		return nil, false
	}
	if requireSupervisor && (current.job == nil || current.job.WT == nil) {
		p.mu.Unlock()
		return nil, false
	}
	if state := p.worktreeOps[id]; state != nil && (state.fenced || state.running) {
		p.mu.Unlock()
		return nil, false
	}
	// A live background job is deliberately not asked about: a commit runs beside it
	// (beginManualWorktreeOperation).
	state := p.worktreeOpLocked(id)
	state.running = true
	state.done = make(chan struct{})
	p.mu.Unlock()

	var once sync.Once
	return func() {
		once.Do(func() {
			p.mu.Lock()
			if currentState := p.worktreeOps[id]; currentState == state && state.running {
				state.running = false
				close(state.done)
				state.done = nil
				if !state.fenced && p.sessions[id] == nil {
					delete(p.worktreeOps, id)
				}
			}
			p.mu.Unlock()
		})
	}, true
}

// beginManualWorktreeOperation is how a commit (or a discard) enters a checkout. It admits the
// operation exactly as beginHeartbeatWorktreeOperation does — no turn in the checkout, the epoch
// the heartbeat advertised — and nothing else running in the checkout comes into that. A live
// background job is a test run, a build or a dev server, not an edit of the work, so it holds no
// commit up; the receipt names it instead. A parked engine is not stopped for it, whatever MCP
// servers it runs. A merge does not come through here at all (heartbeatMerge).
//
// Admitted, it returns the release func and the operation's receipt note, which names the live
// background jobs it ran beside ("" when there are none). Refused, it returns a nil release and
// the refusal itself.
func (p *sessionPool) beginManualWorktreeOperation(
	id string,
	expected *liveSession,
	expectedPermit uint64,
	requireSupervisor bool,
	operation string,
) (func(), string, bool) {
	release, admitted := p.beginHeartbeatWorktreeOperation(id, expected, expectedPermit, requireSupervisor)
	if !admitted {
		return nil, p.worktreeOperationRefusal(id, operation), false
	}
	p.mu.Lock()
	holders := p.worktreeHoldersLocked(id)
	p.mu.Unlock()
	var jobs []string
	for _, h := range holders {
		if h.kind == worktreeHeldByBackgroundJob {
			jobs = append(jobs, h.name)
		}
	}
	if len(jobs) == 0 {
		return release, "", true
	}
	return release, "this " + operation + " ran while background jobs were still running in the checkout (" +
		strings.Join(jobs, ", ") + ")", true
}

// appendWorktreeReceipt puts an operation's receipt note after the operation's own message,
// so git's output stays the first thing a failed merge or commit says.
func appendWorktreeReceipt(message, note string) string {
	switch {
	case note == "":
		return message
	case message == "":
		return note
	}
	return message + "\n" + note
}

func (p *sessionPool) signalLocked(s *liveSession) {
	p.drainSubagentQueueLocked()
	p.noteCapacityLocked()
	p.offerHeldSlotLocked()
	if s != nil {
		p.noteColdLocked(s)
		close(s.wake)
		s.wake = make(chan struct{})
	}
	close(p.changed)
	p.changed = make(chan struct{})
}

// noteCapacityLocked asks for a claim once a slot is free after a claim was refused for want of one: a turn that
// completed, a warm engine evicted, or a raised maxConcurrent all pass through signalLocked.
func (p *sessionPool) noteCapacityLocked() {
	if !p.claimRefusedFull {
		return
	}
	if occupied, _ := p.admissionOccupancyLocked(); occupied < p.max {
		p.claimRefusedFull = false
		if p.capacityFreed != nil {
			p.capacityFreed()
		}
	}
}

// claimRefusedForCapacity records that a claim sent with a full runner's scope came back empty. A slot that freed
// while that claim was in flight is not lost: it is noted at once.
func (p *sessionPool) claimRefusedForCapacity() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.claimRefusedFull = true
	p.noteCapacityLocked()
}

func (p *sessionPool) activeCountLocked() int {
	n := 0
	for _, s := range p.sessions {
		if s.active {
			n++
		}
	}
	return n
}

// canAdmitTurnLocked counts actual permits, background holders other than this session,
// and executing SubAgents. A pending claim or reclaim has yet to acquire its own permit.
func (p *sessionPool) canAdmitTurnLocked(job *ClaimedSession) bool {
	occupied := p.activeCountLocked() + p.otherBackgroundHoldersLocked(job) + p.subagentSlotsLocked()
	if job.OverCapacity {
		return occupied-p.max < p.burst
	}
	return occupied < p.max
}

// subagentSlotsLocked counts the slots executing SubAgents occupy beyond active session turns:
// each granted SubAgent takes 1 slot, except the first granted foreground SubAgent of an active
// parent session, which reuses its parent's turn slot while the parent blocks waiting for it.
func (p *sessionPool) subagentSlotsLocked() int {
	total := 0
	exemptParent := map[string]bool{}
	for _, sa := range p.subagents {
		if !sa.granted {
			continue
		}
		if sa.foreground && sa.sessionID != "" && !exemptParent[sa.sessionID] {
			if s := p.sessions[sa.sessionID]; s != nil && s.active {
				exemptParent[sa.sessionID] = true
				continue
			}
		}
		total++
	}
	return total
}

// subagentSlots reports how many runner slots executing SubAgents currently occupy beyond active
// session turns, for the heartbeat's presence report.
func (p *sessionPool) subagentSlots() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.subagentSlotsLocked()
}

// maxQueuedSubagentRunIDs caps the FIFO queue list reported on each heartbeat.
const maxQueuedSubagentRunIDs = 64

// queuedSubagentRunIDs returns the run IDs waiting in FIFO order for a slot on this runner.
func (p *sessionPool) queuedSubagentRunIDs() []string {
	if p == nil {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.subagentQueue) == 0 {
		return nil
	}
	n := len(p.subagentQueue)
	if n > maxQueuedSubagentRunIDs {
		n = maxQueuedSubagentRunIDs
	}
	ids := make([]string, 0, n)
	for i := 0; i < n; i++ {
		if id := p.subagentQueue[i].id; id != "" {
			ids = append(ids, id)
		}
	}
	return ids
}

func (p *sessionPool) notifySubagentQueueChangeLocked() {
	if p.onSubagentQueueChange != nil {
		p.onSubagentQueueChange()
	}
}

// parentHasExemptForegroundSubagentLocked reports whether sessionID already has a granted foreground
// SubAgent reusing its active turn slot.
func (p *sessionPool) parentHasExemptForegroundSubagentLocked(sessionID string) bool {
	for _, sa := range p.subagents {
		if sa.granted && sa.foreground && sa.sessionID == sessionID {
			return true
		}
	}
	return false
}

// canAdmitSubagentLocked reports whether queued SubAgent sa can start now: immediately if it is a
// foreground call whose active parent has not lent its turn slot to another foreground SubAgent yet,
// otherwise whenever total occupied slots are below max — less the one slot kept for a claim while a person
// waits (holdForPerson).
func (p *sessionPool) canAdmitSubagentLocked(sa *subagentSlot) bool {
	if sa.foreground && sa.sessionID != "" {
		if s := p.sessions[sa.sessionID]; s != nil && s.active && !p.parentHasExemptForegroundSubagentLocked(sa.sessionID) {
			return true
		}
	}
	occupied, _ := p.admissionOccupancyLocked()
	if p.holdForPerson {
		return occupied+1 < p.max
	}
	return occupied < p.max
}

// setPersonWaiting records the heartbeat answer's personWaiting (holdForPerson). A new word starts a new hold, which
// only a claim asked after it can end; a slot already free is offered to a claim at once. Its end lets the SubAgent
// queue take what is free.
func (p *sessionPool) setPersonWaiting(on bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !on {
		if p.holdForPerson {
			p.holdForPerson = false
			p.signalLocked(nil)
		}
		return
	}
	p.personHoldGeneration++
	p.holdForPerson = true
	p.offerHeldSlotLocked()
}

// personHold is the hold a claim about to be asked is asked under (claimAnswered).
func (p *sessionPool) personHold() uint64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.personHoldGeneration
}

// claimAnswered ends the hold a claim was asked under (personHold), once its answer is settled: an empty claim, or a
// claimed session registered with its slot. A later word (a new generation) stands.
func (p *sessionPool) claimAnswered(generation uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.holdForPerson || generation != p.personHoldGeneration {
		return
	}
	p.holdForPerson = false
	p.signalLocked(nil)
}

// offerHeldSlotLocked asks for a claim while the slot kept for a person is free, so the claim, not the next SubAgent,
// decides who takes it.
func (p *sessionPool) offerHeldSlotLocked() {
	if !p.holdForPerson || p.capacityFreed == nil {
		return
	}
	if occupied, _ := p.admissionOccupancyLocked(); occupied < p.max {
		p.capacityFreed()
	}
}

// drainSubagentQueueLocked grants slots in FIFO order to every queued SubAgent that can now start.
// A foreground SubAgent eligible for its parent's exempt slot is not head-of-line blocked by an earlier
// non-exempt SubAgent waiting for a free slot.
func (p *sessionPool) drainSubagentQueueLocked() {
	if len(p.subagentQueue) == 0 {
		return
	}
	admitted := false
	kept := p.subagentQueue[:0]
	for _, sa := range p.subagentQueue {
		if p.canAdmitSubagentLocked(sa) {
			sa.granted = true
			close(sa.ready)
			admitted = true
		} else {
			kept = append(kept, sa)
		}
	}
	for i := len(kept); i < len(p.subagentQueue); i++ {
		p.subagentQueue[i] = nil
	}
	p.subagentQueue = kept
	if admitted {
		p.notifySubagentQueueChangeLocked()
	}
}

// acquireSubagentSlot waits until runID holds a concurrency slot in this runner's shared pool, or ctx ends.
// A nil pool admits immediately (for unit tests without a pool).
func (p *sessionPool) acquireSubagentSlot(ctx context.Context, runID, sessionID string, foreground bool) error {
	_, err := p.acquireSubagentSlotTracked(ctx, runID, sessionID, foreground)
	return err
}

// acquireSubagentSlotTracked is acquireSubagentSlot and also reports whether the run had to wait in subagentQueue.
func (p *sessionPool) acquireSubagentSlotTracked(ctx context.Context, runID, sessionID string, foreground bool) (bool, error) {
	if p == nil {
		return false, nil
	}
	if err := ctx.Err(); err != nil {
		return false, err
	}
	p.mu.Lock()
	if existing := p.subagents[runID]; existing != nil {
		if existing.granted {
			p.mu.Unlock()
			return false, nil
		}
		ready := existing.ready
		p.mu.Unlock()
		select {
		case <-ready:
			return true, nil
		case <-ctx.Done():
			p.releaseSubagentSlot(runID)
			return true, ctx.Err()
		}
	}
	sa := &subagentSlot{
		id:         runID,
		sessionID:  sessionID,
		foreground: foreground,
		ready:      make(chan struct{}),
	}
	p.subagents[runID] = sa
	if p.canAdmitSubagentLocked(sa) {
		sa.granted = true
		close(sa.ready)
		p.mu.Unlock()
		return false, nil
	}
	p.subagentQueue = append(p.subagentQueue, sa)
	p.notifySubagentQueueChangeLocked()
	p.mu.Unlock()
	select {
	case <-sa.ready:
		return true, nil
	case <-ctx.Done():
		p.releaseSubagentSlot(runID)
		return true, ctx.Err()
	}
}

// releaseSubagentSlot frees runID's granted or queued SubAgent slot and wakes any waiting sessions or SubAgents.
func (p *sessionPool) releaseSubagentSlot(runID string) {
	if p == nil {
		return
	}
	p.mu.Lock()
	sa, ok := p.subagents[runID]
	if !ok {
		p.mu.Unlock()
		return
	}
	delete(p.subagents, runID)
	wasGranted := sa.granted
	removedQueued := false
	for i, q := range p.subagentQueue {
		if q == sa {
			p.subagentQueue = append(p.subagentQueue[:i], p.subagentQueue[i+1:]...)
			removedQueued = true
			break
		}
	}
	if removedQueued {
		p.notifySubagentQueueChangeLocked()
	}
	if wasGranted {
		p.markActivityLocked()
		p.signalLocked(nil)
	}
	p.mu.Unlock()
}

// detachSubagentSlot ends a foreground SubAgent's parent-slot exemption once the parent stops waiting inline
// (subagent_detach or engine restart). Already-running SubAgents keep running and now count as their own slot;
// queued ones wait for a regular slot.
func (p *sessionPool) detachSubagentSlot(runID string) {
	if p == nil {
		return
	}
	p.mu.Lock()
	if sa := p.subagents[runID]; sa != nil && sa.foreground {
		sa.foreground = false
		p.signalLocked(nil)
	}
	p.mu.Unlock()
}

// otherBackgroundHoldersLocked is how many sessions other than job's, with no permit, hold a slot through
// background jobs alone: what canAdmitTurnLocked counts beside the permits.
func (p *sessionPool) otherBackgroundHoldersLocked(job *ClaimedSession) int {
	holders := 0
	for id := range p.backgroundJobCountsLocked() {
		if s := p.sessions[id]; id != job.SessionID && (s == nil || !s.active) {
			holders++
		}
	}
	return holders
}

// turnsInFlightLocked counts the sessions a turn is running in right now: every permit holder — a
// permit is taken at the claim and handed back only once the turn's /turn-complete has landed, so a
// message, a `!` shell and an EXECUTABLE acceptance command are all counted from claim to settle —
// and every engine running a turn of its own, which holds no permit (selfDrivenTurn).
func (p *sessionPool) turnsInFlightLocked() int {
	n := 0
	for _, s := range p.sessions {
		if (s.active && !s.heldForUpdate) || s.selfDrivenTurn {
			n++
		}
	}
	return n
}

// turnRunning reports whether a turn is running in the session id names (an Orbit or a public id)
// right now, counted as turnsInFlightLocked counts it. A Move into its worktree is refused while one
// is (TARGET_BUSY): the agent would be writing the same files.
func (p *sessionPool) turnRunning(id string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, key := range []string{id, decodeSessionID(id)} {
		if s := p.sessions[key]; s != nil && ((s.active && !s.heldForUpdate) || s.selfDrivenTurn) {
			return true
		}
	}
	return false
}

// turnsInFlight is turnsInFlightLocked for a caller that does not hold the lock: the managed
// workload report (managed_sleep.go).
func (p *sessionPool) turnsInFlight() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.turnsInFlightLocked()
}

// backgroundJobTotal counts every background process this pool knows of: the shells an engine started,
// the jobs, services and watches this runner hosts, and the hosted jobs no supervisor holds right now.
// The managed workload report treats any of them as work a sleep would end.
func (p *sessionPool) backgroundJobTotal() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	n := 0
	for _, jobs := range p.bgJobs {
		n += len(jobs)
	}
	for _, jobs := range p.hostless {
		n += len(jobs)
	}
	return n
}

// closeForUpdate is the only way a self-update gets to stop this runner: it succeeds only while no
// turn is in flight, and from then on no turn begins here. Otherwise it reports how many turns are
// running and changes nothing, and the update waits for a later check.
//
// The owner's rule (2026-09-25): an automatic update never evicts a running turn — the drain is
// for the water to run out by itself, not for pouring out what is still running. Stopping first
// and draining after had torn EXECUTABLE acceptance commands down within seconds of "update
// available", each reported as exit -1 and judged FAILED.
//
// Both halves are decided under one lock, so "nothing is running" is still true when the runner
// stops. A claim that lands after this gets its permit, but waitActive holds its turn back until
// the stop that follows, and the turn stays RUNNING for the updated runner to reclaim — the path
// a claim racing any runner stop already takes. It never starts, so there is nothing to tear down.
//
// quiet is the quiet window an automatic update also waits for (selfUpdateQuietWindow): while the
// last turn end or claim here (lastActivityAt) is less than quiet ago, it refuses and reports how
// much of the window is left. A conversation between two turns has nothing in flight, but its next
// message is seconds away. A zero quiet asks only about the turns in flight: the owner's update and
// a drain past selfUpdateDeferralLimit.
func (p *sessionPool) closeForUpdate(quiet time.Duration) (turnsInFlight int, quietLeft time.Duration) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if n := p.turnsInFlightLocked(); n > 0 {
		return n, 0
	}
	if quiet > 0 && !p.lastActivityAt.IsZero() {
		if left := p.lastActivityAt.Add(quiet).Sub(p.clock.Now()); left > 0 {
			return 0, left
		}
	}
	p.closedForUpdate = true
	return 0, 0
}

// closeForUpdateNow is closeForUpdate for the owner's Update Now: the pool closes with the turns in
// flight, which the stop that follows interrupts at once (stopDrainBudget), and reports how many there
// were. Only the owner's explicit word gets here; an automatic update still waits (closeForUpdate).
func (p *sessionPool) closeForUpdateNow() (turnsInFlight int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.closedForUpdate = true
	return p.turnsInFlightLocked()
}

// markActivityLocked records a turn ending or a session or turn claimed now, for the quiet window
// an automatic update waits for (closeForUpdate).
func (p *sessionPool) markActivityLocked() {
	p.lastActivityAt = p.clock.Now()
}

// askForUpdateNow records that the owner pressed Update Runner Now; it holds until a check finds
// no release to install (takeUpdateAskedByOwner).
func (p *sessionPool) askForUpdateNow() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.updateAskedByOwner = true
}

// updateIsAskedByOwner is whether the owner's Update Runner Now is still waiting to be served.
func (p *sessionPool) updateIsAskedByOwner() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.updateAskedByOwner
}

// forgetUpdateAskedByOwner drops the owner's request once a check found no release: it was answered.
func (p *sessionPool) forgetUpdateAskedByOwner() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.updateAskedByOwner = false
}

// drainForUpdate stops this runner taking new work so that the turns in flight can run out: from
// now on canClaim is false and the heartbeat says it is draining, which keeps merges, commits, landings and
// repository operations for later. Nothing running is touched, and nothing takes it back: the
// drain ends in the update's stop.
func (p *sessionPool) drainForUpdate() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.drainingForUpdate = true
}

// endDrainForUpdate undoes drainForUpdate: the owner put the release off (selfUpdateGate.postpone).
// The claim loop claims again at once, and every follow-up held for the update starts now — its
// permit is still this runner's, so waitActive lets it through.
func (p *sessionPool) endDrainForUpdate() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.drainingForUpdate = false
	for _, s := range p.sessions {
		if s.heldForUpdate {
			s.heldForUpdate = false
			close(s.wake)
			s.wake = make(chan struct{})
		}
	}
	p.signalLocked(nil) // the claim loop waiting for capacity looks again
}

// holdFollowUpForUpdate is what a turn's completion does instead of parking when the control plane
// kept its permit for a queued follow-up (retainsTurnPermit): while the pool drains for an update,
// the follow-up is held back (heldForUpdate), so that a session with a message queued at the end of
// every turn cannot keep the drain going for ever. Otherwise, and for any permit but the one the
// turn ran under, it changes nothing.
//
// A follow-up the engine already took is not held: the control plane wakes the inbox before it
// answers the /turn-complete, so the follow-up can pass waitActive while that answer is still on its
// way (startedWhileCompleting). Held, it would be a turn the engine runs that the update does not
// count, and closeForUpdate could stop the runner in the middle of it.
func (p *sessionPool) holdFollowUpForUpdate(s *liveSession, expectedPermit uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !p.drainingForUpdate || p.sessions[s.id] != s || !s.active || s.permitGeneration != expectedPermit {
		return
	}
	if s.completingTurn && s.startedWhileCompleting {
		return
	}
	s.heldForUpdate = true
}

// beginTurnCompletion is permitGeneration for a turn whose /turn-complete is about to be sent: it
// also marks the window in which the answer may hand the permit to a follow-up that has already
// started (holdFollowUpForUpdate). endTurnCompletion closes it once the answer has been acted on.
func (p *sessionPool) beginTurnCompletion(s *liveSession) uint64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sessions[s.id] != s || !s.active || s.detaching {
		return 0
	}
	s.completingTurn = true
	s.startedWhileCompleting = false
	return s.permitGeneration
}

// endTurnCompletion closes the window beginTurnCompletion opened, whatever the answer was.
func (p *sessionPool) endTurnCompletion(s *liveSession) {
	p.mu.Lock()
	defer p.mu.Unlock()
	s.completingTurn = false
	s.startedWhileCompleting = false
}

// residentEngineSessionIDs are the sessions whose engine process runs in this process now and is not on its way out
// (GET /runner/sessions/claim and /reclaim, residentEngines=): a claim of one hands its turn to that engine, which is
// not spawned again in the claim's mode, so the control plane does not record the claim's mode over what the engine
// itself reported. An engine recycled after this is read spawns again and reports the mode it settles on.
func (p *sessionPool) residentEngineSessionIDs() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	var ids []string
	for id, s := range p.sessions {
		if s.resident && !s.evictRequested && !s.detaching {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	return ids
}

// liveEngineTurnSessionIDs are the sessions whose engine is running a turn in this process right now:
// one Orbit handed it (a permit not held for an update) or one the engine started by itself
// (selfDrivenTurn). While the pool drains for an update these are the only sessions it claims
// (drainClaimScope): such a session's queued message moved its row to PENDING although its engine is
// at work, and a claim is what makes the row RUNNING again. A session with no engine at work is new
// work, and the drain takes none.
func (p *sessionPool) liveEngineTurnSessionIDs() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	var ids []string
	for id, s := range p.sessions {
		if s.resident && !s.detaching && (s.selfDrivenTurn || (s.active && !s.heldForUpdate)) {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	return ids
}

// isDrainingForUpdate is whether drainForUpdate is in force, for the heartbeat's draining flag.
func (p *sessionPool) isDrainingForUpdate() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.drainingForUpdate
}

func (p *sessionPool) residentCountLocked() int {
	n := 0
	for _, s := range p.sessions {
		if s.resident {
			n++
		}
	}
	return n
}

func (p *sessionPool) warmCountLocked() int {
	n := 0
	for _, s := range p.sessions {
		if s.resident && !s.active && !s.evictRequested {
			n++
		}
	}
	return n
}

// setMonitorProbe installs one session run's Monitor liveness query and returns the
// deregistration func. The supervisor pointer is the epoch token: a probe belonging to a
// superseded run can neither install onto nor uninstall from its replacement.
func (p *sessionPool) setMonitorProbe(s *liveSession, probe func() bool) func() {
	p.mu.Lock()
	if p.sessions[s.id] == s {
		s.monitorProbe = probe
	}
	p.mu.Unlock()
	return func() {
		p.mu.Lock()
		if p.sessions[s.id] == s {
			s.monitorProbe = nil
		}
		p.mu.Unlock()
	}
}

// setSubagentProbe installs one session run's SubAgent liveness query and returns the
// deregistration func, under the same epoch rule as setMonitorProbe.
func (p *sessionPool) setSubagentProbe(s *liveSession, probe func() bool) func() {
	p.mu.Lock()
	if p.sessions[s.id] == s {
		s.subagentProbe = probe
	}
	p.mu.Unlock()
	return func() {
		p.mu.Lock()
		if p.sessions[s.id] == s {
			s.subagentProbe = nil
		}
		p.mu.Unlock()
	}
}

// subagentRunningLocked reports whether a SubAgent of this session is still running.
func subagentRunningLocked(s *liveSession) bool {
	return s.subagentProbe != nil && s.subagentProbe()
}

// monitorPinDeadlineLocked returns the instant after which this warm engine stops being held
// for its Monitor, or the zero time when nothing is holding it at all: no probe registered, no
// Monitor running, or the cap already spent. Past the cap a Monitor that is still running no
// longer defers anything, which is what makes the pin bounded.
//
// This is the only place the cap is expressed. Every path that can recycle a warm engine reads
// it — the timer (expireWarm, through warmTimerDelayLocked) and the victim search
// (oldestWarmLocked) — so no engine can be held by one and taken by the other.
//
// The window starts at the last turn Orbit delivered, never at lastActive: engineTurnEvent
// moves lastActive when a Monitor's own wake ends, and a pin measured from there would be
// renewed by the very Monitor it is bounding.
func (p *sessionPool) monitorPinDeadlineLocked(s *liveSession) time.Time {
	if s.monitorProbe == nil || !s.monitorProbe() {
		return time.Time{}
	}
	deadline := s.lastOrbitTurnAt.Add(warmResidencyHardCap)
	if !p.clock.Now().Before(deadline) {
		return time.Time{}
	}
	return deadline
}

// warmTimerDelayLocked is how long this engine's next warm timer runs: one warmEngineTTL, or
// whatever a live Monitor's pin has left of it when that is shorter. A pin is a deferral that
// is re-decided at every one of those timers, never a single long nap to the cap.
func (p *sessionPool) warmTimerDelayLocked(s *liveSession) time.Duration {
	delay := warmEngineTTL
	if deadline := p.monitorPinDeadlineLocked(s); !deadline.IsZero() {
		if remaining := deadline.Sub(p.clock.Now()); remaining < delay {
			delay = remaining
		}
	}
	return delay
}

// oldestWarmLocked returns the LRU warm process that is not already on its way
// out. Stable id ordering breaks equal-timestamp ties, making behavior and tests
// deterministic.
//
// Strict least-recently-active, with no exemption for any kind of work. The one
// exemption there ever was — a deferral for a supervisor with a live background job —
// is gone: that job is the runner's own child now, and survives the eviction it used
// to have to be spared from. An engine running a turn of its own is passed over like an
// active one, and for the same reason — a turn is running in it — never for anything it
// has left running in the background (engineTurnEvent).
//
// An engine still holding a live Monitor sorts after every engine that is not, so it is
// chosen only when nothing else is left. That is a deprioritization, not an exemption:
// capacity pressure still recycles it — a session waiting to start is never starved by a
// watch — and so does warmResidencyHardCap, which ends the pin outright. Either way the
// Monitor goes through killEngineShells and is reported killed, so the agent is told on
// resume rather than left waiting on events that will never come.
func (p *sessionPool) oldestWarmLocked(except string) *liveSession {
	var oldest *liveSession
	oldestPinned := false
	for _, s := range p.sessions {
		if s.id == except || !s.resident || s.active || s.evictRequested || s.selfDrivenTurn {
			continue
		}
		pinned := !p.monitorPinDeadlineLocked(s).IsZero()
		if oldest == nil || (oldestPinned && !pinned) ||
			(pinned == oldestPinned &&
				(s.lastActive.Before(oldest.lastActive) ||
					(s.lastActive.Equal(oldest.lastActive) && s.id < oldest.id))) {
			oldest, oldestPinned = s, pinned
		}
	}
	return oldest
}

// requestEvictLocked marks one concrete resident engine for silent recycling.
// The returned cancel must run after releasing p.mu: process teardown can call
// engineStopped and must never re-enter the pool under this lock. An engine with a
// turn running in it — Orbit's, or one of its own — is not recycled, and gets nil.
func (p *sessionPool) requestEvictLocked(s *liveSession) context.CancelFunc {
	if s == nil || !s.resident || s.active || s.evictRequested || s.selfDrivenTurn {
		return nil
	}
	s.evictRequested = true
	s.idleGeneration++
	if s.warmTimer != nil {
		s.warmTimer.Stop()
		s.warmTimer = nil
	}
	p.signalLocked(s)
	return s.engineCancel
}

// retireEngines stops the idle engines of these sessions, and answers which of them still have one: it is on its
// way out, or a turn is running in it, which runs to its end.
func (p *sessionPool) retireEngines(ids []string) []string {
	p.mu.Lock()
	var cancels []context.CancelFunc
	var resident []string
	for _, id := range ids {
		s := p.sessions[id]
		if s == nil || !s.resident {
			continue
		}
		resident = append(resident, id)
		if cancel := p.requestEvictLocked(s); cancel != nil {
			cancels = append(cancels, cancel)
		}
	}
	p.mu.Unlock()
	runCancels(cancels)
	return resident
}

// evictWarmExcessLocked enforces "warm uses idle capacity" after an active
// permit is acquired or maxConcurrent is lowered. A nil cancel is intentional:
// the engine may only be reserved/starting; engineStarted observes
// evictRequested and cancels it as soon as the cancel func exists.
func (p *sessionPool) evictWarmExcessLocked() []context.CancelFunc {
	allowed := p.max - p.activeCountLocked()
	if allowed < 0 {
		allowed = 0
	}
	var cancels []context.CancelFunc
	for p.warmCountLocked() > allowed {
		victim := p.oldestWarmLocked("")
		if victim == nil {
			break
		}
		if cancel := p.requestEvictLocked(victim); cancel != nil {
			cancels = append(cancels, cancel)
		}
	}
	return cancels
}

func runCancels(cancels []context.CancelFunc) {
	for _, cancel := range cancels {
		if cancel != nil {
			cancel()
		}
	}
}

// register adds a new supervisor. Reclaimed AWAITING_INPUT sessions register
// cold/inactive; a claim registers with a permit or waits for one in waitActive.
func (p *sessionPool) register(job *ClaimedSession, cancel context.CancelFunc, claimed bool) (*liveSession, bool) {
	p.mu.Lock()
	if existing := p.sessions[job.SessionID]; existing != nil {
		p.mu.Unlock()
		return existing, false
	}
	s := &liveSession{
		id:               job.SessionID,
		cancel:           cancel,
		job:              job,
		permitGeneration: 0,
		wake:             make(chan struct{}),
		done:             make(chan struct{}),
		lastActive:       p.clock.Now(),
		// A registered session has no engine yet; park sets the real anchor. Well-defined
		// rather than zero so a pin can never be measured from the year 1.
		lastOrbitTurnAt: p.clock.Now(),
	}
	if claimed {
		s.active = p.canAdmitTurnLocked(job)
		s.permitPending = !s.active
		s.permitGeneration = 1
		p.markActivityLocked()
	}
	p.sessions[s.id] = s
	if claimed {
		p.fenceWorktreeOperationLocked(s.id)
	} else {
		p.releaseWorktreeFenceLocked(s.id, s)
	}
	cancels := p.evictWarmExcessLocked()
	p.signalLocked(s)
	p.mu.Unlock()
	runCancels(cancels)
	return s, true
}

// installDetach gives an active supervisor a no-finalize cancellation path. A
// cold supervisor has not entered runInteractiveSession yet; detachForTakeover
// falls back to its whole-supervisor cancel and the cold wrapper checks detaching.
func (p *sessionPool) installDetach(s *liveSession, detach context.CancelFunc) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sessions[s.id] != s {
		return true
	}
	s.detach = detach
	return s.detaching
}

func (p *sessionPool) startDetachLocked(s *liveSession) (<-chan struct{}, context.CancelFunc) {
	p.fenceWorktreeOperationLocked(s.id)
	if !s.detaching {
		s.detaching = true
		if s.warmTimer != nil {
			s.warmTimer.Stop()
			s.warmTimer = nil
		}
		p.signalLocked(s)
	}
	cancel := s.detach
	if cancel == nil {
		cancel = s.cancel
	}
	return s.done, cancel
}

// detachForTakeover retires one local supervisor epoch without finalizing the
// control-plane Session. The caller must wait for done before restoring the
// process owner or starting a replacement against the same worktree/credential.
func (p *sessionPool) detachForTakeover(id string) (<-chan struct{}, bool) {
	p.mu.Lock()
	s := p.sessions[id]
	if s == nil {
		p.mu.Unlock()
		return nil, false
	}
	done, cancel := p.startDetachLocked(s)
	p.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return done, true
}

// detachExpectedForTakeover is the heartbeat form of detachForTakeover. It acts
// only when the advertised supervisor is still current, closing the response-ABA
// race where an old heartbeat returns after a replacement epoch was registered.
func (p *sessionPool) detachExpectedForTakeover(expected *liveSession) (<-chan struct{}, bool) {
	if expected == nil {
		return nil, false
	}
	p.mu.Lock()
	if p.sessions[expected.id] != expected {
		p.mu.Unlock()
		return nil, false
	}
	done, cancel := p.startDetachLocked(expected)
	p.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return done, true
}

// detachExpectedForRelease is detachExpectedForTakeover for a session the heartbeat names released
// (releasedSessionIds, session-released-v1): the control plane released it because a replacement run took its place,
// and no newer process takes its checkout over. The supervisor still detaches without finalizing (the control plane
// has already settled the session), but it is marked released, and on its way out it WIP-commits what its checkout
// holds onto its branch (saveReleasedWork) before pool.finish lowers its worktree fence. A supervisor already
// detaching for a takeover is left to that takeover: it commits nothing, as before.
func (p *sessionPool) detachExpectedForRelease(expected *liveSession) (<-chan struct{}, bool) {
	if expected == nil {
		return nil, false
	}
	p.mu.Lock()
	if p.sessions[expected.id] != expected {
		p.mu.Unlock()
		return nil, false
	}
	if !expected.detaching {
		expected.released = true
	}
	done, cancel := p.startDetachLocked(expected)
	p.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	return done, true
}

// releasedOnDetach is whether this supervisor is detaching because the control plane released its session
// (detachExpectedForRelease), and so is to WIP-commit its checkout before it returns.
func (p *sessionPool) releasedOnDetach(s *liveSession) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return s.detaching && s.released
}

func (p *sessionPool) isDetaching(s *liveSession) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.sessions[s.id] != s || s.detaching
}

func (p *sessionPool) detachingDone(id string) (<-chan struct{}, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	s := p.sessions[id]
	if s == nil || !s.detaching {
		return nil, false
	}
	return s.done, true
}

// beginFinalization linearizes local git finalization against a takeover detach.
// If this check wins, a later takeover still waits for done before touching the
// worktree; if detach won, the predecessor must perform no local finalization.
func (p *sessionPool) beginFinalization(ctx context.Context, s *liveSession) bool {
	p.mu.Lock()
	if p.sessions[s.id] != s || s.detaching {
		p.mu.Unlock()
		return false
	}
	done := p.fenceWorktreeOperationLocked(s.id)
	p.mu.Unlock()
	if done == nil {
		return true
	}
	if ctx == nil {
		ctx = context.Background()
	}
	select {
	case <-done:
		return true
	case <-ctx.Done():
		return false
	}
}

// activate installs a server-side claim. A warm engine can be reused once its
// turn permit is available. A cold supervisor also reserves an engine slot.
func (p *sessionPool) activate(job *ClaimedSession) (*liveSession, bool) {
	return p.activatePrepared(job, nil)
}

// activatePrepared runs prepare while the exact reusable supervisor is locked,
// then publishes the claim and wakeup. Credential staging uses this hook so a
// heartbeat cannot begin detaching the epoch between staging and activation.
func (p *sessionPool) activatePrepared(job *ClaimedSession, prepare func()) (*liveSession, bool) {
	// A warm Claude engine is not reused for a turn the region check refuses (claude_region.go): it
	// is recycled instead, and the cold start that takes its place refuses the turn before any
	// engine is spawned (runSessionProcess). Asked before the lock, since the check can go to the
	// network, and only of a session with an idle engine to reuse.
	regionRefused := p.idleEngineFor(job.SessionID) && claudeRegionRefusal(context.Background(), job) != ""
	// Nor a Drive chat's warm engine standing on a drive that was mounted again since it started, or on a connection
	// that died (drive_chat_cwd.go, S7b): it is recycled the same way, and the cold start that takes its place resumes
	// the conversation in a fresh process in the drive as it is now, or refuses the turn while it is not mounted.
	remounted := isDriveChat(job) && p.idleEngineFor(job.SessionID) &&
		driveEngineCwdStale(sessionEnginePID(job.SessionID), expandTilde(job.WorkDir))
	p.mu.Lock()
	s := p.sessions[job.SessionID]
	if s == nil || s.detaching {
		p.mu.Unlock()
		return nil, false
	}
	if state := p.worktreeOps[job.SessionID]; state != nil && state.running {
		p.mu.Unlock()
		return nil, false
	}
	if prepare != nil {
		prepare()
	}
	// Runner-local worktree state is not present in a claim payload. Carry it
	// across so heartbeats and the cold-resume process keep using the same checkout,
	// and a checkout setupWorktree refused stays refused: its supervisor has no dir
	// to run an engine in, and a claim's fresh payload must not start one anyway.
	if s.job != nil {
		job.WT = s.job.WT
		job.IsolationStatus = s.job.IsolationStatus
		job.CheckoutCreation = s.job.CheckoutCreation
		job.SourceRefusal = s.job.SourceRefusal
		// The session's live mode, too: the job service started for this run (startSessionBgJobService) keeps the
		// first claim's job and reads the mode from this holder, for its Plan gate and for what a read-only Kimi
		// SubAgent's shell calls follow. A mode the owner chose while the engine was cold arrives only in this
		// claim, so it is published here; left alone, the holder would go on saying the mode the run began in.
		job.liveMode = s.job.liveMode
		job.notePermissionMode(job.Agent.PermissionMode)
	}
	s.job = job
	var cancels []context.CancelFunc
	if regionRefused || remounted {
		// Before the permit below: an engine that holds one is not recycled.
		cancels = append(cancels, p.requestEvictLocked(s))
	}
	// A claim can arrive before the prior turn's completion has released its
	// permit. Retain the existing permit and engine protection in that case.
	s.active = s.active || p.canAdmitTurnLocked(job)
	s.permitPending = !s.active
	p.markActivityLocked()
	// A claim taken while the pool drains for an update is one for a session whose engine is already
	// running a turn here (drainClaimScope): its message waits for the update, as a held follow-up
	// does, and the row stays RUNNING for the updated runner to reclaim.
	s.heldForUpdate = p.drainingForUpdate
	s.jobAfterSwap = p.accountSwap != nil && p.accountSwap.reported
	p.fenceWorktreeOperationLocked(s.id)
	s.permitGeneration++
	s.idleGeneration++
	if s.warmTimer != nil {
		s.warmTimer.Stop()
		s.warmTimer = nil
	}
	cancels = append(cancels, p.evictWarmExcessLocked()...)
	p.signalLocked(s)
	p.mu.Unlock()
	runCancels(cancels)
	return s, true
}

// idleEngineFor reports whether the session's supervisor holds an engine a claim would reuse: one
// that is resident, idle and not already on its way out, which is what requestEvictLocked recycles.
func (p *sessionPool) idleEngineFor(id string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	s := p.sessions[id]
	return s != nil && s.resident && !s.active && !s.evictRequested && !s.selfDrivenTurn && !s.detaching
}

// park releases the active-turn permit only after /turn-complete has durably
// moved the control-plane session to AWAITING_INPUT. The engine remains resident
// and warm until its timer or LRU pressure recycles it.
//
// The timer wound here is one warmEngineTTL, and nothing this session left running
// renews it: that work does not belong to the engine any more. A turn the engine
// runs on its own holds recycling off, and the end of that turn winds a fresh timer
// (engineTurnEvent). A Monitor still running in the engine defers it too, and re-defers at
// every timer, up to warmResidencyHardCap from this park (monitorPinDeadlineLocked).
// lastActive, set with the timer, is the LRU order.
func (p *sessionPool) park(s *liveSession, expectedPermit uint64) {
	p.mu.Lock()
	if p.sessions[s.id] != s || !s.active || s.permitGeneration != expectedPermit {
		p.mu.Unlock()
		return
	}
	s.active = false
	s.heldForUpdate = false // the mark belongs to the permit that just ended
	s.lastOrbitTurnAt = p.clock.Now()
	p.markActivityLocked()
	p.releaseWorktreeFenceLocked(s.id, s)
	p.armWarmTimerLocked(s)
	var cancels []context.CancelFunc
	if p.residentCountLocked() > p.max {
		cancels = p.evictWarmExcessLocked()
	}
	p.signalLocked(s)
	p.mu.Unlock()
	runCancels(cancels)
	p.notifyCheckoutIdle()
}

// armWarmTimerLocked starts the warm TTL of an engine that has just gone idle, and makes
// now its LRU position.
func (p *sessionPool) armWarmTimerLocked(s *liveSession) {
	s.lastActive = p.clock.Now()
	p.rewarmLocked(s)
}

// rewarmLocked winds the next warm timer without moving the LRU position, which a renewal
// did not earn: a timer that fired is replaced by whatever the session's Monitor pin has
// left of it (warmTimerDelayLocked).
func (p *sessionPool) rewarmLocked(s *liveSession) {
	s.idleGeneration++
	idleGeneration := s.idleGeneration
	if s.warmTimer != nil {
		s.warmTimer.Stop()
	}
	if s.resident && !s.evictRequested {
		s.warmTimer = p.clock.AfterFunc(p.warmTimerDelayLocked(s), func() {
			p.expireWarm(s, idleGeneration)
		})
	} else {
		s.warmTimer = nil
	}
}

// engineTurnSignal reads one event the way the control plane's engineTurnActiveAfter
// (apiserver runner-api/engine-turn.ts) does. Assistant, thinking, tool_use and
// tool_result are output only a generating engine produces; a turn_end, or a system
// init/resumed handshake, says no turn is running. A Bash pair the runner ran itself — a
// `!cmd`, an EXECUTABLE acceptance (shell.go) — wears the engine's tool shape under a
// `shell-` id, and says nothing about the engine. Nor does a SubAgent's event (subagent.go): its child engine
// writes into the parent's stream nested under the delegate call, while the parent's own engine sits idle.
func engineTurnSignal(eventType string, payload map[string]interface{}) (generating, ended bool) {
	if id, _ := payload["subagentRunId"].(string); id != "" {
		return false, false
	}
	switch eventType {
	case evAssistant, evThinking:
		return true, false
	case evToolUse, evToolResult:
		id, _ := payload["id"].(string)
		if id == "" {
			id, _ = payload["toolUseId"].(string)
		}
		return !strings.HasPrefix(id, "shell-"), false
	case evTurnEnd:
		return false, true
	case evSystem:
		subtype, _ := payload["subtype"].(string)
		if subtype == evSubtypeStreamStart {
			return true, false
		}
		return false, subtype == "init" || subtype == "resumed"
	}
	return false, false
}

// engineTurnEvent is how the pool sees a turn the engine runs on its own: a Monitor event,
// a <task-notification>, a ScheduleWakeup. Such a turn holds no permit, and to the warm
// TTL, requestEvictLocked and LRU alike a resident engine without one was idle, so it was
// recycled mid-tool-call warmEngineTTL after the last turn Orbit delivered. The event
// stream is the one place that turn shows up; the supervisor reports every event here.
//
// Output from a parked engine marks the turn; the turn's end, or the engine stopping,
// clears the mark. Only a running turn is protected, never background work that might
// start one. A turn that ends parked leaves an idle engine, whose warm TTL starts over
// from that moment the way park starts it; one that a claim took over in the meantime
// ends with the permit protecting the engine, and park still to come.
//
// It reports whether the slot is to be given back (returnHeldSlot): the engine's own turn ended while the pool drains
// for an update, under a claim taken for that turn (drainClaimScope) whose message waits for the update. Nothing runs
// under that permit any more, so it is not kept for the follow-up (docs/runner-update-drain-design.md §7.1, §7.3).
func (p *sessionPool) engineTurnEvent(s *liveSession, eventType string, payload map[string]interface{}) (returnSlot bool) {
	generating, ended := engineTurnSignal(eventType, payload)
	if !generating && !ended {
		return false
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sessions[s.id] != s || !s.resident {
		return false
	}
	if generating {
		if !s.active && !s.evictRequested {
			s.selfDrivenTurn = true
		}
		return false
	}
	if !s.selfDrivenTurn {
		return false
	}
	s.selfDrivenTurn = false
	p.markActivityLocked()
	if !s.active {
		p.armWarmTimerLocked(s)
	}
	// A cold start waiting at the resident cap may take this engine now.
	p.signalLocked(s)
	return p.drainingForUpdate && s.active && !s.completingTurn && !s.detaching
}

// returnHeldSlot gives back, while the pool drains for an update, the slot a session holds with nothing running under
// it (docs/runner-update-drain-design.md §7.3): the claim taken for an engine's own turn once that turn has ended
// (engineTurnEvent), or a permit whose session was stopped while its queued message waited for the update (the
// poller, on an interrupt). send asks the control plane, which decides from the session's turns: a turn in flight
// answers RUNNING and the permit is kept; otherwise the session is queued behind the update or idle, and the permit is
// parked, its engine warm and its background work untouched. Only the permit asked about is parked, so a claim that
// came in the meantime keeps its own. Nothing is asked when the pool is not draining, the session holds no permit, its
// engine is at work on a turn of its own, or a turn's completion is already out.
func (p *sessionPool) returnHeldSlot(id string, send func() (string, error)) {
	p.mu.Lock()
	s := p.sessions[id]
	if s == nil || !p.drainingForUpdate || !s.active || s.detaching || s.completingTurn || s.selfDrivenTurn {
		p.mu.Unlock()
		return
	}
	permit := s.permitGeneration
	p.mu.Unlock()
	status, err := send()
	if err != nil {
		logln(fmt.Sprintf("the slot of %s, under which nothing runs while the runner drains for an update, was not given back: %v", id, err))
		return
	}
	if status == stRunning || status == "" {
		return
	}
	logln(fmt.Sprintf("gave back the slot of %s while draining for an update: nothing ran under it (now %s)", id, status))
	p.park(s, permit)
}

func (p *sessionPool) permitGeneration(s *liveSession) uint64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sessions[s.id] != s || !s.active || s.detaching {
		return 0
	}
	return s.permitGeneration
}

// expireWarm recycles a warm engine when its TTL elapses. Background work never defers
// it: a supervisor's background jobs are the runner's own children and keep running. A
// turn the engine is running on its own does — requestEvictLocked declines — and the end
// of that turn winds the next timer. A Monitor still running inside the engine does too,
// and is the one deferral that has to re-arm the timer here: the engine is genuinely idle,
// so nothing else will come along to wind it. So does a SubAgent of the session still running.
func (p *sessionPool) expireWarm(s *liveSession, idleGeneration uint64) {
	p.mu.Lock()
	if p.sessions[s.id] != s || s.active || !s.resident || s.evictRequested ||
		s.idleGeneration != idleGeneration {
		p.mu.Unlock()
		return
	}
	// A SubAgent still running defers the idle park outright, with no cap (docs/subagent-design.md §5.2, §9 C):
	// the session is still at work, and its end wakes the parent, which this engine is then still here to take.
	if !p.monitorPinDeadlineLocked(s).IsZero() || subagentRunningLocked(s) {
		p.rewarmLocked(s)
		p.mu.Unlock()
		return
	}
	cancel := p.requestEvictLocked(s)
	p.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// canReturnFullSlotLocked says whether s's pending claim is one to give back (waitActive): the control plane takes
// such returns, the claim is no Run now claim, no turn of the engine's own and no completion is under way, the pool is
// not draining or closed for an update, and the claim still cannot start.
func (p *sessionPool) canReturnFullSlotLocked(s *liveSession) bool {
	return p.capacityClaims && p.returnFullSlot != nil && s.job != nil && !s.job.OverCapacity &&
		!s.selfDrivenTurn && !s.completingTurn && !s.heldForUpdate &&
		!p.closedForUpdate && !p.drainingForUpdate && !p.canAdmitTurnLocked(s.job)
}

// giveBackFullSlot asks the control plane to take back s's claim under permit, retrying a control plane it cannot
// reach until the session or the runner ends. Taken back — or no longer held there at all — the claim is withdrawn
// here and the session waits cold for its next claim. Refused (a turn was already leased under the claim, or another
// process holds its lease), the claim stays and waits here for its slot; the control plane names that wait.
func (p *sessionPool) giveBackFullSlot(s *liveSession, permit uint64, ret func(context.Context, string) (string, bool, error), sessionCtx, shutdown context.Context) {
	status, returned, err := "", false, error(nil)
	for delay := time.Second; ; delay = min(2*delay, 30*time.Second) {
		ctx, cancel := context.WithTimeout(sessionCtx, 30*time.Second)
		status, returned, err = ret(ctx, s.id)
		cancel()
		if err == nil || !isRetryableTransportError(err) || sessionCtx.Err() != nil || shutdown.Err() != nil {
			break
		}
		select {
		case <-time.After(delay):
		case <-sessionCtx.Done():
		case <-shutdown.Done():
		}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	s.returningSlot = false
	defer p.signalLocked(s)
	if s.permitGeneration != permit || !s.permitPending {
		return // a newer claim came meanwhile, or this one started: it is that claim's now
	}
	if err != nil || (!returned && status == stRunning) {
		s.slotReturnRefused = permit
		if err != nil {
			logln(fmt.Sprintf("the claim of %s, which this full runner cannot start, was not given back (%v); it waits here for a slot", s.id, err))
		} else {
			logln(fmt.Sprintf("the claim of %s, which this full runner cannot start, stays: a turn was already handed out under it; it waits here for a slot", s.id))
		}
		return
	}
	// Withdrawn as park ends a permit: the checkout's fence is lifted, and an engine left warm winds its idle timer.
	s.permitPending = false
	p.markActivityLocked()
	p.releaseWorktreeFenceLocked(s.id, s)
	p.armWarmTimerLocked(s)
	logln(fmt.Sprintf("gave back the claim of %s: every slot here is taken (now %s)", s.id, status))
}

// waitActive keeps a cold supervisor cheap while its Orbit session remains
// AWAITING_INPUT. shutdown is separate from session cancellation: shutdown must
// detach without /complete, while a real cancel must finalize normally.
//
// Once the pool is closed for an update, a permit no longer starts a turn: the
// wait goes on until the stop that follows, and ends on shutdown like any other.
func (p *sessionPool) waitActive(s *liveSession, sessionCtx, shutdown context.Context) bool {
	for {
		p.mu.Lock()
		if p.sessions[s.id] != s || s.detaching {
			p.mu.Unlock()
			return false
		}
		if s.permitPending && !s.returningSlot && !p.closedForUpdate && !p.drainingForUpdate && p.canAdmitTurnLocked(s.job) {
			s.active = true
			s.permitPending = false
			cancels := p.evictWarmExcessLocked()
			p.signalLocked(s)
			p.mu.Unlock()
			runCancels(cancels)
			continue
		}
		// A claim this runner has no slot for goes back to the control plane's queue rather than waiting here: the
		// session reads queued behind a full runner there, and is claimed again once a slot is free. Not a Run now
		// claim (its burst room is gone, and its pass is the owner's), not while the pool drains for an update (that
		// wait is the update's), and only once per claim.
		if s.permitPending && !s.returningSlot && s.slotReturnRefused != s.permitGeneration && p.canReturnFullSlotLocked(s) {
			s.returningSlot = true
			permit, ret := s.permitGeneration, p.returnFullSlot
			p.mu.Unlock()
			p.giveBackFullSlot(s, permit, ret, sessionCtx, shutdown)
			continue
		}
		ready := s.active && !s.evictRequested && !p.closedForUpdate && !s.heldForUpdate
		if ready && p.accountSwapHoldsLocked(s) {
			if !s.heldForSwap {
				s.heldForSwap = true
				p.signalLocked(nil) // the swap waiting on this session's turn looks again
			}
		} else if ready {
			s.heldForSwap = false
			if s.completingTurn {
				s.startedWhileCompleting = true
			}
			p.mu.Unlock()
			return true
		}
		wake := s.wake
		if s.permitPending {
			wake = p.changed
		}
		p.mu.Unlock()
		select {
		case <-wake:
		case <-sessionCtx.Done():
			return false
		case <-shutdown.Done():
			return false
		}
	}
}

// reserveEngine waits until starting this cold active session cannot exceed the
// resident-engine cap. It requests LRU warm eviction as needed, then counts the
// new engine as resident before the process is spawned.
func (p *sessionPool) reserveEngine(s *liveSession, sessionCtx, shutdown context.Context) (uint64, *ClaimedSession, bool) {
	for {
		p.mu.Lock()
		if p.sessions[s.id] != s || !s.active || s.detaching {
			p.mu.Unlock()
			return 0, nil, false
		}
		if s.resident {
			gen, job := s.engineGeneration, s.job
			p.mu.Unlock()
			return gen, job, true
		}
		resident := p.residentCountLocked()
		var cancel context.CancelFunc
		if resident >= p.max {
			cancel = p.requestEvictLocked(p.oldestWarmLocked(s.id))
		}
		if resident < p.max || (s.job.OverCapacity && resident-p.max < p.burst && !p.evictionPendingLocked()) {
			s.resident = true
			s.engineGeneration++
			s.engineCancel = nil
			s.evictRequested = false
			gen, job := s.engineGeneration, s.job
			p.signalLocked(s)
			p.mu.Unlock()
			return gen, job, true
		}

		changed := p.changed
		p.mu.Unlock()
		if cancel != nil {
			cancel()
		}
		select {
		case <-changed:
		case <-sessionCtx.Done():
			return 0, nil, false
		case <-shutdown.Done():
			return 0, nil, false
		}
	}
}

// Evicting engines still use memory until Wait returns. Give them time to
// release it before using an extra resident slot.
func (p *sessionPool) evictionPendingLocked() bool {
	for _, s := range p.sessions {
		if s.evictRequested {
			return true
		}
	}
	return false
}

// engineStarted installs the cancel func for the exact reserved generation. If
// timer/LRU eviction won the race while exec.Cmd was starting, it asks the caller
// to cancel immediately.
func (p *sessionPool) engineStarted(s *liveSession, generation uint64, cancel context.CancelFunc) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sessions[s.id] != s || !s.resident || s.engineGeneration != generation || s.detaching {
		return true
	}
	s.engineCancel = cancel
	return s.evictRequested
}

// engineStopped releases resident capacity only after cmd.Wait/app.close has
// completed. The return value identifies a silent warm eviction, which must not
// finalize the Orbit session.
func (p *sessionPool) engineStopped(s *liveSession, generation uint64) bool {
	p.mu.Lock()
	if p.sessions[s.id] != s || !s.resident || s.engineGeneration != generation {
		p.mu.Unlock()
		return false
	}
	evicted := s.evictRequested
	s.resident = false
	s.engineCancel = nil
	s.evictRequested = false
	s.selfDrivenTurn = false
	if s.warmTimer != nil {
		s.warmTimer.Stop()
		s.warmTimer = nil
	}
	p.signalLocked(s)
	p.mu.Unlock()
	p.notifyCheckoutIdle()
	return evicted
}

func (p *sessionPool) latestJob(s *liveSession) *ClaimedSession {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.sessions[s.id] != s {
		return nil
	}
	return s.job
}

func (p *sessionPool) isActive(s *liveSession) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.sessions[s.id] == s && s.active && !s.detaching
}

// engineResident reports whether this supervisor currently has an engine process,
// which is the difference between warm and cold. A cold session has nobody to read
// what its background jobs did, so it is the one that has to be told out of band.
//
// Takes p.mu, so a caller holding another lock must not be one the pool calls back
// into under p.mu. The pool holds no callback into the tailer any more, so nothing
// inverts today — see finishJob, which asks after releasing the tailer's anyway.
func (p *sessionPool) engineResident(s *liveSession) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.sessions[s.id] == s && s.resident
}

func (p *sessionPool) remove(s *liveSession) {
	removed := false
	p.mu.Lock()
	if p.sessions[s.id] == s {
		if s.warmTimer != nil {
			s.warmTimer.Stop()
			s.warmTimer = nil
		}
		if s.active || s.selfDrivenTurn {
			p.markActivityLocked() // a turn ends with its supervisor
		}
		delete(p.sessions, s.id)
		p.signalLocked(s)
		removed = true
	}
	p.mu.Unlock()
	if removed {
		p.notifyCheckoutIdle()
	}
}

// finish publishes supervisor completion only after its map entry has been
// removed. A takeover waiter may then safely stage credentials and touch the
// worktree for the replacement epoch.
func (p *sessionPool) finish(s *liveSession) {
	removed := false
	p.mu.Lock()
	if p.sessions[s.id] == s {
		if s.warmTimer != nil {
			s.warmTimer.Stop()
			s.warmTimer = nil
		}
		if s.active || s.selfDrivenTurn {
			p.markActivityLocked() // a turn ends with its supervisor
		}
		delete(p.sessions, s.id)
		// A session that ends holds no browser lease (browser_supervisor.go).
		if !s.detaching {
			runnerBrowser().Release(s.id)
		}
		// A detached supervisor's fence is the takeover's to lower — but only while there is
		// one. Left raised without a takeover it can never come down: this id is out of the
		// pool, so no register, park or finish will ever run for it again, and every later
		// merge is refused as superseded for the life of the process. That is the 2026-09-15
		// incident: a self-update re-exec reclaimed an already-ended session, a heartbeat
		// detached it 28 seconds later when its lease moved, and its merge was wedged for good.
		if !s.detaching || !p.takeoverPendingLocked(s.id) {
			p.releaseWorktreeFenceLocked(s.id, nil)
		}
		p.signalLocked(s)
		removed = true
	}
	p.mu.Unlock()
	s.doneOnce.Do(func() { close(s.done) })
	if removed {
		p.notifyCheckoutIdle()
	}
}

func (p *sessionPool) applyConcurrency(maxConcurrent int, burstConcurrent *int) {
	p.mu.Lock()
	if maxConcurrent <= 0 {
		maxConcurrent = p.max
	}
	burst := p.burst
	if burstConcurrent != nil {
		burst = max(0, *burstConcurrent)
	}
	if p.max == maxConcurrent && p.burst == burst {
		p.mu.Unlock()
		return
	}
	p.max, p.burst = maxConcurrent, burst
	cancels := p.evictWarmExcessLocked()
	p.signalLocked(nil)
	p.mu.Unlock()
	runCancels(cancels)
}

func (p *sessionPool) maxConcurrent() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.max
}

func (p *sessionPool) activeCount() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.activeCountLocked()
}

func (p *sessionPool) residentCount() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.residentCountLocked()
}

// beginStarting records an asynchronous claimed-session start whose checkout is being set up off
// the claim loop. The returned finish func removes it and closes its done channel.
func (p *sessionPool) beginStarting(id string, active bool, cancel context.CancelFunc) func() {
	st := &startingSession{active: active, cancel: cancel, done: make(chan struct{})}
	p.mu.Lock()
	if p.starting == nil {
		p.starting = map[string]*startingSession{}
	}
	p.starting[id] = st
	p.signalLocked(nil)
	p.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			p.mu.Lock()
			if p.starting[id] == st {
				delete(p.starting, id)
			}
			p.signalLocked(nil)
			p.mu.Unlock()
			close(st.done)
		})
	}
}

// cancelStarting cancels an asynchronous start in progress for id, if any, and returns its done channel.
func (p *sessionPool) cancelStarting(id string) (<-chan struct{}, bool) {
	p.mu.Lock()
	st := p.starting[id]
	p.mu.Unlock()
	if st == nil {
		return nil, false
	}
	if st.cancel != nil {
		st.cancel()
	}
	return st.done, true
}

// startingDone returns the done channel of an asynchronous start in progress for id, if any.
func (p *sessionPool) startingDone(id string) (<-chan struct{}, bool) {
	p.mu.Lock()
	st := p.starting[id]
	p.mu.Unlock()
	if st == nil {
		return nil, false
	}
	return st.done, true
}

// canStartSynchronously reports whether a claim for id can activate an existing supervisor whose
// checkout is already on disk, without needing to create or restore a checkout on the claim loop.
func (p *sessionPool) canStartSynchronously(id string) bool {
	p.mu.Lock()
	s := p.sessions[id]
	var wt *Worktree
	ok := s != nil && !s.detaching
	if ok && s.job != nil {
		wt = s.job.WT
		if wt == nil && isCandidateCommit(s.job) {
			wt = s.job.Detached
		}
	}
	p.mu.Unlock()
	if !ok {
		return false
	}
	if wt != nil && checkoutAbsent(filepath.Join(wt.Path, ".git")) {
		return false
	}
	return true
}

func (p *sessionPool) count() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.sessions) + len(p.starting)
}

// heartbeatSnapshot retains every supervisor in the control/lease snapshot, but
// returns only active turns for live worktree telemetry. Cold and warm sessions
// keep their lease without paying for a full Git scan every 30 seconds.
func (p *sessionPool) heartbeatSnapshot() (map[string]heartbeatSupervisorSnapshot, []heartbeatTelemetryTarget) {
	p.mu.Lock()
	defer p.mu.Unlock()
	supervisors := make(map[string]heartbeatSupervisorSnapshot, len(p.sessions))
	targets := make([]heartbeatTelemetryTarget, 0, p.activeCountLocked())
	for id, s := range p.sessions {
		supervisors[id] = heartbeatSupervisorSnapshot{
			supervisor:       s,
			permitGeneration: s.permitGeneration,
			cancel:           s.cancel,
		}
		if s.active && s.job != nil {
			targets = append(targets, heartbeatTelemetryTarget{
				supervisor:       s,
				sessionID:        s.job.SessionID,
				isolationStatus:  s.job.IsolationStatus,
				worktree:         s.job.WT.heartbeatCopy(),
				permitGeneration: s.permitGeneration,
			})
		}
	}
	// A session still being reclaimed is in the snapshot too, flagged, under the same lock as the
	// supervisors: what the answer hands out for it is judged by what was true when it was asked for.
	for id := range p.reclaiming {
		snap := supervisors[id]
		snap.reclaiming = true
		supervisors[id] = snap
	}
	for id := range p.starting {
		snap := supervisors[id]
		snap.reclaiming = true
		supervisors[id] = snap
	}
	return supervisors, targets
}

func (p *sessionPool) ids() map[string]bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	ids := make(map[string]bool, len(p.sessions))
	for id := range p.sessions {
		ids[id] = true
	}
	// GC is the third destructive operation, and the bluntest: it deletes the
	// directory. A checkout with a live writer is never a candidate, supervisor
	// or no supervisor.
	for id := range p.bgJobs {
		ids[id] = true
	}
	// Nor is the checkout of a session whose reclaimed supervisor is still being started.
	for id := range p.reclaiming {
		ids[id] = true
	}
	for id := range p.starting {
		ids[id] = true
	}
	return ids
}

// reclaimStates snapshots whether each locally known supervisor has already
// installed its server claim. An ambiguous claim must revive a known cold/warm
// session when reclaim says RUNNING, while an installed claim must not be replaced.
func (p *sessionPool) reclaimStates() map[string]bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	states := make(map[string]bool, len(p.sessions)+len(p.starting))
	for id, session := range p.sessions {
		states[id] = session.active || session.permitPending
	}
	for id, st := range p.starting {
		if st.active || !states[id] {
			states[id] = st.active
		}
	}
	return states
}

func (p *sessionPool) providerCount(provider string, activeOnly bool) int {
	p.mu.Lock()
	defer p.mu.Unlock()
	n := 0
	for _, s := range p.sessions {
		if activeOnly && !s.active {
			continue
		}
		if !activeOnly && !s.resident {
			continue
		}
		if runtimeProvider(s.job) == provider {
			n++
		}
	}
	return n
}
