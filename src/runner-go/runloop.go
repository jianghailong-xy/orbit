package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// runsAsRoot is whether this process is root, which the heartbeat reports because it withdraws one
// permission mode (see HeartbeatRequest.RunsAsRoot). Evaluated once: a process does not change euid
// under us, and every beat sending the same answer should not re-ask the OS for it.
var runsAsRoot = os.Geteuid() == 0

const (
	heartbeatInterval                   = 30 * time.Second
	selfUpdateCheckInterval             = 10 * time.Minute
	runtimeDefaultRefreshHeartbeatTicks = 10 // ~5 minutes
	// Refreshed once at startup and every hour after that. What a pass costs is process spawns, not
	// model calls: Claude Code takes three per tier alias (`/model <alias>`, `/context`, and the
	// `/fast` capability probe) — 12 for the four aliases — plus one each for codex, kimi and
	// opencode, all local slash commands that spend no tokens. Measured on vmi3129740 on 2026-09-24
	// at load 39 on 8 cores: 15 spawns, 96s wall (~2m on a quieter pass of the same box), in a
	// background goroutine nothing waits on.
	//
	// Hourly is the cadence the owner asked for. Four hours — the compromise, made on that spawn
	// cost when it was the only thing being weighed — meant a model released this morning could
	// stay invisible most of the day. The CLI is what changes the list, so a CLI this runner
	// installs is re-read on the spot instead of waiting for this ticker (see
	// refreshCatalogAfterEngineUpdate). The control plane can also ask for a pass now
	// (HeartbeatResponse.RefreshModelCatalog).
	modelCatalogRefreshHeartbeatTicks = 120 // ~1 hour
)

const (
	// How long a release may wait for a busy runner before the runner stops taking new work so that
	// it runs out (updateWhenNoTurnInFlight). Six check intervals: a runner idle at any of six checks
	// updates without draining, and one that never is gets the release within the hour plus the
	// longest turn it was running when the limit came (docs/runner-link-design.md §15.14).
	selfUpdateDeferralLimit = time.Hour
	// A busy runner's automatic update does not drain at selfUpdateDeferralLimit (owner, 2026-11-14):
	// a drain starting an hour after a release came out landed while the owner was at work, and their
	// new session waited behind it. It waits for idle for selfUpdateIdleWait instead, then drains at
	// the first check inside the low hours, selfUpdateLowHoursFrom to selfUpdateLowHoursTo on the
	// runner's local clock. A window rather than one moment, so a wait that runs out at 03:00 still
	// drains that night. Worst case: the wait runs out just past the window, and the drain comes the
	// next night, about 26 hours after the release. A release the owner put off (Later) keeps
	// selfUpdateDeferralLimit and no window: the owner chose its time.
	selfUpdateIdleWait     = 6 * time.Hour
	selfUpdateLowHoursFrom = 2
	selfUpdateLowHoursTo   = 6
	// How often a draining runner looks again whether its turns have run out: the drain holds work
	// back, so it should not outlast them by a whole check interval.
	selfUpdateDrainCheckInterval = 15 * time.Second
	// How long a drain waits for the turns in flight before it interrupts them, as the owner's Update
	// Now does (owner, 2026-11-14: "wait at most 5 minutes"). Holding every new session and follow-up
	// behind a turn that runs for hours cost more than cutting it: the cut turn is handed back as the
	// update's continuation and goes on on the updated runner.
	selfUpdateDrainLimit = 5 * time.Minute
	// How long the runner must have been quiet — no turn ended, no session or turn claimed — before an
	// automatic update installs (closeForUpdate). A conversation between two turns has nothing in
	// flight, and an update taken then makes the owner's next message wait behind the restart and
	// the reclaim (owner, 2026-11-12). It never outlasts selfUpdateDeferralLimit: the drain asks only
	// for the turns in flight, and so does the owner's Update Runner Now.
	selfUpdateQuietWindow = 10 * time.Minute
)

// On shutdown the runner stops claiming, signals each session to drain, and waits up
// to this long for in-flight turns to finish + ack before exiting. Idle sessions detach
// immediately; only a mid-turn session consumes any of this budget. The service manager's
// stop limit stays above the whole stop (shutdown_drain.go, THE BUDGETS) so we exit before
// any SIGKILL.
var shutdownDrainTimeout = hostStopBudget.drain

type runLoopStopReason uint8

const (
	runLoopStopNone runLoopStopReason = iota
	runLoopStopSignal
	runLoopStopUpdate
)

type selfUpdateChecker func(context.Context, string) (string, bool)

// waitForRunLoopStop owns the two reasons a healthy runner deliberately leaves
// its claim loop. It is kept independent of the rest of runLoop so update timing
// and signal precedence can be exercised without starting sessions or heartbeats.
// A receive on checkNow runs the update check at once, between ticks: the
// owner's "Update Runner Now" (HeartbeatResponse.CheckSelfUpdate).
func waitForRunLoopStop(ctx context.Context, signals <-chan os.Signal, server string, interval time.Duration, check selfUpdateChecker, checkNow <-chan struct{}) (runLoopStopReason, string) {
	var ticker *time.Ticker
	var ticks <-chan time.Time
	if check != nil {
		ticker = time.NewTicker(interval)
		ticks = ticker.C
		defer ticker.Stop()
	} else {
		// No updater to run: a request for a check is left unread, as a tick would be.
		checkNow = nil
	}
	for {
		select {
		case <-ctx.Done():
			return runLoopStopNone, ""
		case <-signals:
			return runLoopStopSignal, ""
		case <-ticks:
		case <-checkNow:
		}
		if remote, ok := check(ctx, server); ok {
			// The manifest request may have overlapped an operator/service stop.
			// Prefer that explicit signal to an automatic restart when both are
			// ready, rather than turning SIGTERM into an update by select lottery.
			select {
			case <-signals:
				return runLoopStopSignal, ""
			default:
			}
			return runLoopStopUpdate, remote
		}
	}
}

// updateWhenNoTurnInFlight reports an update check's release only once the pool has closed for it,
// which it does only while no turn is in flight (closeForUpdate). While any turn runs, the check
// reports nothing and logs one line, and the next tick asks again: the release stays published, so
// waiting loses nothing. The heartbeat reports the wait as waitingForIdle.
//
// The work the heartbeat started is waited out the same way (operations): a landing's checks can run
// for an hour, and the stop an update makes would give them only its operations budget before
// stopping them and handing the landing back to be run again (shutdownSequence).
//
// The wait is bounded (limit, selfUpdateDeferralLimit in runLoop). A runner that is busy at every
// check used to stay on its release for as long as it stayed busy — workstation-gpu sat on 0.1.246
// for days, without the link heartbeat fix 0.1.248 shipped. Once a release has been deferred for
// limit, measured on the pool's clock from the first check that found it wanted and the runner busy,
// the pool drains for it (drainForUpdate): this runner claims no new session or turn and the
// heartbeat says it is draining, so the control plane hands it no merge, commit, landing or
// repository operation either, and a follow-up the control plane hands a session's permit to as its
// turn ends does not start (holdFollowUpForUpdate). The drain waits for the turns and operations in
// flight to end by themselves, and the first check that finds none takes the update — for drainLimit
// at most (selfUpdateDrainLimit): the first check past it takes the update as the owner's Update Now
// does, interrupting the turns still in flight.
// Draining, a check does not read the release again: one that failed would otherwise reopen the
// pool, and the install that follows the stop reads the assigned release anyway (selfUpdate). The
// clock is not restarted by a check that finds nothing, a failed one included: the runner has been
// behind a release since it started.
//
// In runLoop the gate waits longer and at night (lowHours, drainIsDue): selfUpdateIdleWait, then the
// first check in the low hours, so the drain does not land while the owner works.
//
// An automatic update also waits for the runner to be quiet (quiet, selfUpdateQuietWindow in
// runLoop): no turn ended and nothing claimed within it. Neither the drain nor the owner's Update
// Runner Now (sessionPool.askForUpdateNow) waits for that: past the limit the drain has already
// stopped new work, and the owner asked for the update now. Nor does a release the owner postponed
// (Later) once its time comes: the owner chose that time. The quiet window counts toward the limit
// like a turn in flight does, so it cannot put an update off for longer than limit.
func updateWhenNoTurnInFlight(check selfUpdateChecker, pool *sessionPool, operations func() int, interval, limit, quiet time.Duration) selfUpdateChecker {
	return newSelfUpdateGate(check, pool, operations, interval, limit, quiet).take
}

// selfUpdateGate is updateWhenNoTurnInFlight's state, which the owner's Later changes too
// (postpone, docs/runner-update-drain-design.md §4).
type selfUpdateGate struct {
	check                  selfUpdateChecker
	pool                   *sessionPool
	operations             func() int
	interval, limit, quiet time.Duration
	// drainLimit: how long a drain waits for its turns before interrupting them (selfUpdateDrainLimit).
	drainLimit time.Duration
	// lowHours: an automatic update drains after selfUpdateIdleWait and only in the low hours
	// (inUpdateLowHours), not at limit. runLoop sets it.
	lowHours bool

	mu                                           sync.Mutex
	deferredSince, drainingSince, postponedUntil time.Time
	// draining is the release the pool drains for; target the last release a check found waiting.
	draining, target string
	turnsAtDrain     int
	// restarting: a check has handed the release to the stop; a Later then comes too late.
	restarting bool
	// cameDue: a postponement ran out, so this release waits for the turns in flight only, not for
	// the quiet window, until it is taken or postponed again.
	cameDue bool
	// nowAsked: the owner's Update Now waits for the next check (updateNow); interrupting: that
	// check took the release with turns in flight, which the stop interrupts (stopsForUpdateNow).
	nowAsked, interrupting bool
}

func newSelfUpdateGate(check selfUpdateChecker, pool *sessionPool, operations func() int, interval, limit, quiet time.Duration) *selfUpdateGate {
	return &selfUpdateGate{check: check, pool: pool, operations: operations, interval: interval, limit: limit, quiet: quiet, drainLimit: selfUpdateDrainLimit}
}

// take is updateWhenNoTurnInFlight's check. While the owner's postponement lasts it reports the
// release postponed and asks nothing; the first check at or after postponedUntil re-arms it under
// a fresh deferral limit, measured from then: idle, the release installs (closeForUpdate(0), no
// quiet window); busy, it waits for idle again, and drains only once limit has passed since.
func (g *selfUpdateGate) take(ctx context.Context, server string) (string, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.pool.clock.Now()
	if !g.postponedUntil.IsZero() {
		if now.Before(g.postponedUntil) {
			g.notePostponedLocked()
			return "", false
		}
		logln(fmt.Sprintf("orbit %s update postponed until %s; waiting for idle again, under a fresh %s limit",
			g.target, g.postponedUntil.Format(time.RFC3339), g.limit))
		g.postponedUntil = time.Time{}
		g.deferredSince = now
		g.cameDue = true
	}
	remote := g.draining
	if remote == "" {
		var ok bool
		if remote, ok = g.check(ctx, server); !ok {
			g.pool.forgetUpdateAskedByOwner()
			if g.nowAsked {
				logln("runner update now requested by the control plane; no update is waiting to install")
			}
			g.nowAsked = false
			g.target = ""
			return "", false
		}
	}
	g.target = remote
	if g.nowAsked || (g.draining != "" && now.Sub(g.drainingSince) >= g.drainLimit) {
		// The owner's Update Now, or a drain past drainLimit: the turns in flight are interrupted, not
		// waited for — nor the quiet window or the heartbeat's operations, which the stop gives their
		// own budget and hands back.
		asked := g.nowAsked
		g.nowAsked = false
		turns := g.pool.closeForUpdateNow()
		g.restarting, g.interrupting = true, true
		updateNowTarget.Store(&remote)
		noteUpdateRestart(now, turns)
		noteSelfUpdatePhase(selfUpdateStateEnabled, "", selfUpdatePhase{
			phase: selfUpdatePhaseRestarting, targetVersion: remote,
			availableSince: g.deferredSince, drainingSince: g.drainingSince,
			interruptedTurns: turns,
		})
		if asked {
			logln(fmt.Sprintf("orbit %s update now, as the owner asked; interrupting the %d turn(s) in flight, then updating", remote, turns))
		} else {
			logln(fmt.Sprintf("orbit %s update drained for %s, the limit; interrupting the %d turn(s) in flight, then updating",
				remote, now.Sub(g.drainingSince).Round(time.Second), turns))
		}
		return remote, true
	}
	window := g.quiet
	if g.draining != "" || g.cameDue || g.pool.updateIsAskedByOwner() {
		window = 0
	}
	ops := g.operations()
	turns := 0
	var quietLeft time.Duration
	if ops == 0 {
		turns, quietLeft = g.pool.closeForUpdate(window)
	}
	if ops == 0 && turns == 0 && quietLeft == 0 {
		g.restarting = true
		noteUpdateRestart(now, 0)
		// The heartbeat the check rides says so before the stop: the Update card's Restarting.
		noteSelfUpdatePhase(selfUpdateStateEnabled, "", selfUpdatePhase{
			phase: selfUpdatePhaseRestarting, targetVersion: remote,
			availableSince: g.deferredSince, drainingSince: g.drainingSince,
		})
		return remote, true
	}
	if ops > 0 {
		// The pool was not asked (closeForUpdate is for an update about to be taken); the card
		// still counts the turns.
		turns = g.pool.turnsInFlight()
	}
	if g.deferredSince.IsZero() {
		g.deferredSince = now
	}
	busy := fmt.Sprintf("%d turn(s)", turns)
	if ops > 0 {
		busy = fmt.Sprintf("%d heartbeat operation(s)", ops)
	}
	if quietLeft > 0 {
		logln(fmt.Sprintf("orbit %s update available; deferred — a turn ended or was claimed in the last %s, checking again in %s",
			remote, g.quiet, g.interval))
	}
	if g.draining == "" && g.drainIsDue(now) {
		g.draining = remote
		g.drainingSince = now
		g.turnsAtDrain = turns
		g.pool.drainForUpdate()
		logln(fmt.Sprintf("orbit %s update deferred for %s; taking no new work until the %s in flight end, then updating",
			remote, now.Sub(g.deferredSince).Round(time.Second), busy))
	}
	if g.draining != "" {
		g.turnsAtDrain = max(g.turnsAtDrain, turns)
		noteSelfUpdatePhase(selfUpdateStateWaitingForIdle,
			fmt.Sprintf("deferred for %s, the limit; taking no new work until the %s in flight end",
				now.Sub(g.deferredSince).Round(time.Second), busy),
			selfUpdatePhase{
				phase: selfUpdatePhaseDraining, targetVersion: remote,
				availableSince: g.deferredSince, drainingSince: g.drainingSince,
				turnsInFlight: turns, turnsAtDrain: g.turnsAtDrain,
			})
		return "", false
	}
	if quietLeft == 0 {
		logln(fmt.Sprintf("orbit %s update available; deferred — %s in flight, checking again in %s",
			remote, busy, g.interval))
	}
	noteSelfUpdatePhase(selfUpdateStateWaitingForIdle, "", selfUpdatePhase{
		phase: selfUpdatePhaseAvailable, targetVersion: remote, availableSince: g.deferredSince,
		turnsInFlight: turns,
	})
	return "", false
}

// drainIsDue is whether a busy runner's wait for idle is over, so the pool drains for the release.
func (g *selfUpdateGate) drainIsDue(now time.Time) bool {
	waited := now.Sub(g.deferredSince)
	if !g.lowHours || g.cameDue {
		return waited >= g.limit
	}
	return waited >= selfUpdateIdleWait && inUpdateLowHours(now)
}

// inUpdateLowHours is whether t, on its own clock, falls in the hours an automatic update drains in.
func inUpdateLowHours(t time.Time) bool {
	h := t.Hour()
	return h >= selfUpdateLowHoursFrom && h < selfUpdateLowHoursTo
}

// postpone is the owner's Later (HeartbeatResponse.PostponeSelfUpdateUntil): the drain ends at
// once — the pool claims again and the follow-ups it held start (endDrainForUpdate) — and the
// deferral clock stops until until, when take re-arms it. It reports the release postponed. With
// no release waiting, or one already handed to the stop, there is nothing to put off.
func (g *selfUpdateGate) postpone(until time.Time) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.target == "" || g.restarting {
		logln("runner update postpone requested by the control plane; no update is waiting to postpone")
		return false
	}
	wasDraining := g.draining != ""
	g.draining, g.drainingSince, g.turnsAtDrain = "", time.Time{}, 0
	g.postponedUntil, g.cameDue = until, false
	g.pool.endDrainForUpdate()
	g.notePostponedLocked()
	logln(fmt.Sprintf("orbit %s update postponed by the owner until %s (was draining: %t); taking work again",
		g.target, until.Format(time.RFC3339), wasDraining))
	return true
}

// updateNow is the owner's Update Now (HeartbeatResponse.SelfUpdateNow): the next check installs the
// waiting release with the turns in flight interrupted (take), ending a postponement first. Reports
// false once a release is already handed to the stop.
func (g *selfUpdateGate) updateNow() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.restarting {
		return false
	}
	g.nowAsked = true
	if now := g.pool.clock.Now(); !g.postponedUntil.IsZero() && now.Before(g.postponedUntil) {
		g.postponedUntil = now
	}
	return true
}

// stopsForUpdateNow is whether the release the last check took is the owner's Update Now, whose stop
// interrupts the turns in flight (errRunnerUpdateNow).
func (g *selfUpdateGate) stopsForUpdateNow() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.interrupting
}

// endPostponement is the owner's Update Runner Now while the release is postponed: the
// postponement ends now, and the check that request asks for re-arms the release as it would at
// postponedUntil — idle, it installs; busy, it waits for idle under a fresh limit.
func (g *selfUpdateGate) endPostponement() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if now := g.pool.clock.Now(); !g.postponedUntil.IsZero() && now.Before(g.postponedUntil) {
		g.postponedUntil = now
	}
}

func (g *selfUpdateGate) notePostponedLocked() {
	noteSelfUpdatePhase(selfUpdateStateWaitingForIdle, "", selfUpdatePhase{
		phase: selfUpdatePhasePostponed, targetVersion: g.target,
		availableSince: g.deferredSince, postponedUntil: g.postponedUntil,
	})
}

// drainClaimScope is what a pool with no capacity to admit work may still claim: while it drains for an
// update, a claim for the sessions whose engine is running a turn here (liveEngineTurnSessionIDs), and
// nothing else. Such a session's row read AWAITING_INPUT while its engine ran a turn Orbit did not
// hand it — a <task-notification>, a Monitor event — and a message queued to it moved the row to
// PENDING. Unclaimed, the row stayed PENDING for as long as the drain lasted, while its engine was
// visibly at work. The claim makes it RUNNING; activate holds the message it brings for the update
// (heldForUpdate), so the drain still waits only for the turns already running, and the updated runner
// reclaims the RUNNING row and delivers it.
//
// Nil when the pool is not draining (it is full, and claims nothing), when no engine is at work, or when
// the control plane does not take a scoped claim (serverScopes false: an older one would ignore the
// scope and hand over any session), so the pool claims nothing, as before.
func drainClaimScope(pool *sessionPool, serverScopes bool) []string {
	// Below the data volume's free-space reserve nothing new is claimed, a drain's message included.
	if !serverScopes || !pool.isDrainingForUpdate() || pool.admissionHoldReason() != "" {
		return nil
	}
	return pool.liveEngineTurnSessionIDs()
}

// nudgeWhileDrainingForUpdate asks for an update check every interval while the pool drains for an
// update, so the update follows the last turn in flight within interval rather than within a whole
// check interval. A check already owed is not asked for twice.
func nudgeWhileDrainingForUpdate(ctx context.Context, pool *sessionPool, interval time.Duration, checkNow chan<- struct{}) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		if pool.isDrainingForUpdate() {
			select {
			case checkNow <- struct{}{}:
			default:
			}
		}
	}
}

// restartForUpdate gives a stop signal received during session drain the final
// say. signal.Stop is called before this in runLoop, so an empty channel is a
// stable result rather than a race with a later signal delivery.
func restartForUpdate(updateRequested, drainTimedOut bool, signals <-chan os.Signal) bool {
	if !updateRequested || drainTimedOut {
		return false
	}
	select {
	case <-signals:
		return false
	default:
		return true
	}
}

// coalescingRefresh returns the trigger for a background refresh that never loses a request.
//
// Its one caller is the model catalog, where a refresh spawns a CLI per runtime and takes tens of
// seconds to two minutes — longer than the gap between the events that ask for one. Triggers arrive
// in bursts: two engines can move in the same pass a few seconds apart (a pass asks once per engine
// that moved), the hourly ticker can land in the middle of one, and the Engines panel's buttons are
// pressed by a person. Dropping those arrivals was what a TryLock did, and it lost exactly the
// request carrying the newest models: the second engine's CLI was re-read only at the next hourly
// tick, if at all.
//
// So a request arriving during a refresh is remembered and served by one more run of the same
// refresh once the current one finishes. However many arrive, they cost one extra run: what all of
// them want is a catalog that reflects the last of them, and re-reading the CLIs N times over would
// spend minutes producing the answer the last read already has. A request arriving after the run
// finished is an ordinary refresh, not a catch-up.
//
// Runs the refresh on the caller's own goroutine — callers want it off their own, so they say so
// (see refreshCatalogAfterEngineUpdate).
func coalescingRefresh(refresh func()) func() {
	var mu sync.Mutex
	// running is held across the whole cycle — the refresh and the decision that follows it — so a
	// request arriving at any point in it is either seen by the pending check below or, if it lands
	// after running is cleared, becomes the refresh itself. Neither is dropped.
	var running, pending bool
	return func() {
		mu.Lock()
		if running {
			pending = true
			mu.Unlock()
			return
		}
		running = true
		mu.Unlock()
		for {
			refresh()
			mu.Lock()
			again := pending
			pending = false
			if !again {
				running = false
				mu.Unlock()
				return
			}
			mu.Unlock()
		}
	}
}

// catalogRuntime is where one runtime's model list comes from: the engine it belongs to (as the
// engine probe names it), whether its CLI is on this machine, and how to ask that CLI.
type catalogRuntime struct {
	engine    string
	available func() bool
	fetch     func(context.Context) ([]ModelInfo, error)
}

// catalogRuntimes are the runtimes a catalog refresh asks, in order.
var catalogRuntimes = []catalogRuntime{
	{providerCodex, codexCLIAvailable, fetchCodexModelCatalog},
	{providerClaude, claudeCLIAvailable, fetchClaudeModelCatalog},
	{providerKimi, kimiCLIAvailable, fetchKimiModelCatalog},
	// A heartbeat catalog is runner-wide, while OpenCode project config is workDir-scoped. Report
	// only globally available models from a neutral directory; unioning project catalogs would
	// offer agent A a model that exists only in agent B's checkout. The empty-model picker sentinel
	// still leaves selection to OpenCode; guarded modes use its global/current choice, while
	// Auto/Bypass may also opt into project configuration.
	{providerOpenCode, openCodeCLIAvailable, fetchGlobalOpenCodeModelCatalog},
	// agy lists the models built into its binary: the same on every machine and for every key.
	{providerAntigravity, antigravityCLIAvailable, fetchAntigravityModelCatalog},
	{providerDsh, dshCLIAvailable, fetchDshModelCatalog},
	// ACP's own list, with each model's parameters, read with the Default account's sign-in: it can
	// differ by account, and there is none while that account is signed out (cursor_models.go).
	{providerCursor, cursorCLIAvailable, fetchCursorModelCatalog},
	// Live Grok Build models probed via ACP `session/new` (configOptions + models.availableModels)
	// with fallback to `grok models` (grok_models.go).
	{providerGrok, grokCLIAvailable, fetchGrokModelCatalog},
	// PI's built-in models: what the runner's own ~/.pi/agent signs in to and defines, read with that
	// configuration (pi_models.go). A BYOK key's models come with its dispatch, never from here.
	{providerPi, piCLIAvailable, fetchPiModelCatalog},
}

// models is where c keeps engine's list.
func (c *ModelCatalog) models(engine string) *[]ModelInfo {
	switch engine {
	case providerCodex:
		return &c.Codex
	case providerClaude:
		return &c.Claude
	case providerKimi:
		return &c.Kimi
	case providerOpenCode:
		return &c.OpenCode
	case providerAntigravity:
		return &c.Antigravity
	case providerDsh:
		return &c.Dsh
	case providerCursor:
		return &c.Cursor
	case providerGrok:
		return &c.Grok
	case providerPi:
		return &c.Pi
	}
	return nil
}

// readModelCatalog asks every runtime CLI on this machine for its model list, and names the engines
// that came back empty because they are signed out.
//
// A signed-out engine is still asked. Claude Code and Codex read their lists locally and answer
// whether or not anyone is signed in — measured 2026-09-25 on an empty home, Claude Code 2.1.282's
// `claude -p "/model opus"` still resolved Opus 5.5 and codex-cli 0.156.1's `codex debug models`
// still printed every model — and those lists aren't only the engine's own: a configured Anthropic
// or OpenAI provider runs on the same CLI with its own key, signed out or not, and its picker
// follows this catalog (modelsFromRuntime).
//
// What the sign-out settles is what an empty answer means. Kimi's list is what its sign-in brings
// (plus any provider imported by hand), so a Kimi nobody signed into has nothing to list — `kimi
// provider list --json` is `{"providers":{},"models":{}}`. A signed-out engine that comes back empty
// has said something true rather than failed: it isn't worth a log line on every refresh, and it
// mustn't be covered over with the list it had while signed in (see mergeModelCatalog). Only the
// probe's conclusive "no" counts — an engine whose sign-in is unknown, or not probed yet, that can't
// list its models is a fault, and is logged as one. So is Claude Code or Codex coming back empty
// signed out: their lists never came from the sign-in, so the empty answer is a failed probe, and
// treating it as a sign-out left a signed-out Mac mini's picker with no Claude list and no log line —
// the composer showed the bare `claude-opus-5-5` where it reads "Opus 5.5".
//
// A signed-out Claude's fast-lane answer is dropped to unknown: with no account, `/fast` answers
// "Fast mode has been disabled by your organization" for every model (Claude Code 2.1.325), which
// says nothing about the model, and a catalog row's "no" outranks the clients' fallback.
func readModelCatalog(ctx context.Context, runtimes []catalogRuntime, signedOut func(engine string) bool, logf func(...interface{})) (*ModelCatalog, map[string]bool) {
	catalog := &ModelCatalog{}
	empty := map[string]bool{}
	for _, rt := range runtimes {
		if ctx.Err() != nil {
			break // the runner is stopping, and waits for this
		}
		if !rt.available() {
			continue
		}
		models, err := rt.fetch(ctx)
		listsSignedOut := rt.engine == providerClaude || rt.engine == providerCodex
		if len(models) == 0 && signedOut(rt.engine) && !listsSignedOut {
			empty[rt.engine] = true
			continue
		}
		if err != nil {
			logf(rt.engine, "model catalog refresh failed:", err)
			continue
		}
		if rt.engine == providerClaude && signedOut(rt.engine) {
			for i := range models {
				models[i].FastMode = nil
				// The probe ran under no account, while the sessions run under theirs. Its "no Auto"
				// is not an answer about the accounts that will run the model, so it is unknown; a
				// signed-out "auto" (what Claude Code 2.1.329 settles on with an empty config) stands.
				if !slices.Contains(models[i].PermissionModes, "auto") {
					models[i].PermissionModes = nil
				}
			}
		}
		*catalog.models(rt.engine) = models
	}
	return catalog, empty
}

// mergeModelCatalog is the catalog a refresh leaves behind: this round's lists, the last good list of
// a runtime that failed this round (carryOverModelCatalog), and nothing for an engine that came back
// empty because it is signed out — the list it had while signed in included, which is the one thing
// carrying over must not keep. A first round that read nothing reports nothing, as before.
func mergeModelCatalog(prev, next *ModelCatalog, signedOut map[string]bool) *ModelCatalog {
	if prev == nil && len(next.Codex) == 0 && len(next.Claude) == 0 && len(next.Kimi) == 0 &&
		len(next.OpenCode) == 0 && len(next.Antigravity) == 0 && len(next.Dsh) == 0 && len(next.Cursor) == 0 {
		return nil
	}
	merged := carryOverModelCatalog(prev, next)
	for engine := range signedOut {
		*merged.models(engine) = nil
	}
	return merged
}

// carryOverModelCatalog keeps a provider's last good model list when this round's refresh produced
// nothing for it. The heartbeat replaces the server's stored catalog wholesale, so a half-failed
// round — `codex debug models` erroring mid-`codex update`, one CLI briefly off PATH — would
// otherwise blank the other provider until the next hourly refresh. The clients read Codex context
// windows from this catalog and nowhere else, so a blanked list is a visibly wrong context gauge.
func carryOverModelCatalog(prev, next *ModelCatalog) *ModelCatalog {
	if next == nil {
		return next
	}
	if prev == nil {
		// The first round after a start has nothing to carry, but its "no Auto" is still one reading.
		next.Claude = carryOverModelCapabilities(nil, next.Claude)
		return next
	}
	if len(next.Codex) == 0 {
		next.Codex = prev.Codex
	}
	if len(next.Claude) == 0 {
		next.Claude = prev.Claude
	} else {
		next.Claude = carryOverModelCapabilities(prev.Claude, next.Claude)
	}
	if len(next.Kimi) == 0 {
		next.Kimi = prev.Kimi
	}
	if len(next.OpenCode) == 0 {
		next.OpenCode = prev.OpenCode
	}
	if len(next.Antigravity) == 0 {
		next.Antigravity = prev.Antigravity
	}
	if len(next.Dsh) == 0 {
		next.Dsh = prev.Dsh
	}
	if len(next.Cursor) == 0 {
		next.Cursor = prev.Cursor
	}
	return next
}

// carryOverModelCapabilities keeps a model row's last good permission-mode / fast-lane answer when
// this round could not read it. Those two come from an extra `claude` spawn per model, so unlike
// the list itself they can go missing one model at a time — and a single timed-out probe would
// otherwise take Auto and the fast lane away from a model that has both, for the four hours until
// the next refresh. That silent downgrade is the thing the per-model report exists to end, so it
// must not be reintroduced by the report's own flakiness. A fast-lane answer that DID come back
// always wins, including a "no". Auto is the exception (see claudeAutoWithdrawReadings): a reading
// with Auto wins at once, but a reading without it is reported only once enough trusted readings in
// a row agree. Until then the row keeps what it reported before, or stays unknown if it had nothing.
func carryOverModelCapabilities(prev, next []ModelInfo) []ModelInfo {
	previous := make(map[string]ModelInfo, len(prev))
	for _, model := range prev {
		previous[model.Value] = model
	}
	for i, model := range next {
		was := previous[model.Value]
		next[i].PermissionModes, next[i].autoMissStreak = settleAutoReading(was, model.PermissionModes)
		if model.FastMode == nil {
			next[i].FastMode = was.FastMode
		}
	}
	return next
}

// claudeAutoWithdrawReadings is how many trusted probe readings in a row must find a model without
// Auto before its catalog row stops listing Auto.
//
// Why 3. The server and every client treat the row as authoritative: both claim paths lower an Auto
// session to Default from it (queue.service.ts and runner-api.controller.ts read the same
// runner.model_catalog), so one wrong "no" puts every Claude session on the runner in Default until
// the next round. The root-cause report for 2026-11-18/19 (task 350TVt0PlVghUxkABob6z, file
// 350dC0p6DSsC4gjJdgl2Z) shows how costly that is: ~31 Default first starts in 12 hours and 22 Auto
// switches made by hand. It also shows there is no record of the probe's readings to fit a rate to
// (its U5: the runner does not log them, the server keeps no catalog history), so the number is set
// by cost, not by a measured flip rate:
//   - Withdrawing late costs almost nothing: a model that really lost Auto settles on Default when
//     asked for Auto (the CLI downgrades silently), which is what an early withdrawal would have
//     given it anyway.
//   - Withdrawing early costs every session on the runner.
//   - Rounds are hourly, but an engine update or a sign-in also triggers one (refreshModelCatalog),
//     so two readings can be seconds apart and see the same passing state. Three in a row spans at
//     least one hourly tick, and a lasting change is still reported within about two hours.
//
// A reading with Auto is trusted at once and resets the count: wrongly granting Auto lets the
// session ask for it and settle on Default, which is no worse than the withdrawal.
const claudeAutoWithdrawReadings = 3

// settleAutoReading is the permission modes a model row reports after this round's reading, and the
// row's new count of consecutive readings without Auto. A nil reading is unknown: it neither counts
// nor resets, and the row keeps its previous answer.
func settleAutoReading(was ModelInfo, reading []string) ([]string, int) {
	if reading == nil {
		return was.PermissionModes, was.autoMissStreak
	}
	if slices.Contains(reading, "auto") {
		return reading, 0
	}
	streak := was.autoMissStreak + 1
	if streak >= claudeAutoWithdrawReadings {
		return reading, streak
	}
	return was.PermissionModes, streak
}

// Older servers omitted status and reclaimed RUNNING sessions only. Newer
// servers return every open session so its checkout remains protected across a
// runner restart; only an explicitly RUNNING session owns an active-turn permit.
func reclaimInitiallyActive(status string) bool {
	return status == "" || status == stRunning
}

// reclaimStatusOpen is a second, runner-side terminal fence. Current servers
// reject takeover for terminal rows, but an older server may return a status from
// the row lock; never build a worktree/supervisor for one of those rows.
// SUCCEEDED, FAILED and CANCELLED are therefore closed whatever else is known.
//
// A status word this binary does not know is not read as terminal, which would
// drop every session a newer server describes with a new word at each restart.
// It is open only when leaseHeld: the server's own answer says this process
// holds the session. On every reclaim path that is the takeover-leases answer
// itself, which a server gives only after making this process the session's
// inbox lease owner under the row lock (a refusal comes back as an error, and
// the status is never judged). An older server that answers a takeover of a
// terminal row knows only the seven words, so it never reaches the unknown case.
func reclaimStatusOpen(status string, leaseHeld bool) bool {
	switch status {
	case "", stPending, stRunning, stAwaitingInput, stInterrupted:
		return true
	case stSucceeded, stFailed, stCancelled:
		return false
	default:
		return leaseHeld
	}
}

// reclaimStatusEnded says a snapshot row, not taken over yet, names one of the
// terminal words. A word this binary does not know is not ended here: the row
// stays waiting for its takeover, whose answer decides it (reclaimStatusOpen).
func reclaimStatusEnded(status string) bool {
	return status == stSucceeded || status == stFailed || status == stCancelled
}

func claimedSessionFromReclaim(r ReclaimSession) *ClaimedSession {
	agent := r.Agent
	if agent.Provider == "" {
		agent.Provider = r.Provider
	}
	return &ClaimedSession{
		SessionID:          r.SessionID,
		Title:              r.Title,
		Provider:           r.Provider,
		Agent:              agent,
		WorkDir:            r.WorkDir,
		Branch:             r.Branch,
		MoveSyncRef:        r.MoveSyncRef,
		MoveSyncSha:        r.MoveSyncSha,
		MoveSyncBaseSha:    r.MoveSyncBaseSha,
		AutoInitGit:        r.AutoInitGit,
		CodelessCheckout:   r.CodelessCheckout,
		CodelessBranch:     r.CodelessBranch,
		CreateWorkDir:      r.CreateWorkDir,
		DriveChat:          r.DriveChat,
		WorkSubdir:         r.WorkSubdir,
		MergeTarget:        r.MergeTarget,
		AgentID:            r.AgentID,
		TaskID:             r.TaskID,
		AllowOrchestration: r.AllowOrchestration,
		WatchesDisabled:    r.WatchesDisabled,
		WikiDisabled:       r.WikiDisabled,
		DocumentsDisabled:  r.DocumentsDisabled,
		BrowserEnabled:     r.BrowserEnabled,
		SandboxEnabled:     r.SandboxEnabled,
		PreviewEnabled:     r.PreviewEnabled,
		ServicesEnabled:    r.ServicesEnabled,
		WorkflowsDisabled:  r.WorkflowsDisabled,
		NoMachineLogin:     r.NoMachineLogin,
		NoMachineSetup:     r.NoMachineSetup,
		ScheduleRun:        r.ScheduleRun,
		OpenedBy:           r.OpenedBy,
		OrchestrationToken: r.OrchestrationToken,
		Reclaimed:          true,
		SessionUUID:        r.SessionUUID,
		RuntimeSessionID:   r.RuntimeSessionID,
		SeedFromRecord:     r.SeedFromRecord,
		LeaseOwner:         r.LeaseOwner,
		MaxSeq:             r.MaxSeq,
		RanElsewhere:       r.RanElsewhere,
		Source:             r.Source,
	}
}

type reclaimedStart struct {
	job             *ClaimedSession
	initiallyActive bool
	// endTakeover ends the takeover prepared for this row. The caller calls it once the
	// supervisor is started; reclaim itself calls it for every row it hands to nobody.
	endTakeover func()
	// status is the row's status in the reclaim snapshot, which orders the starts
	// (orderReclaimedStarts).
	status string
}

// orderReclaimedStarts puts the starts a reclaim hands back in the order they are worth starting in:
// the sessions somebody is most likely waiting on first. A RUNNING row (or a legacy server's statusless
// one, which is RUNNING) had a turn in flight, a PENDING row has a turn queued, and anything else
// (AWAITING_INPUT, INTERRUPTED) is idle until somebody speaks to it. Within each tier the newest
// session goes first: the snapshot carries no recency field, but session ids are UUIDv7, so a
// greater id is a later session. Deterministic for a given snapshot. Only the starts are ordered:
// takeovers still run in ascending id order, the one order every process agrees on.
func orderReclaimedStarts(starts []reclaimedStart) {
	tier := func(status string) int {
		switch status {
		case "", stRunning:
			return 0
		case stPending:
			return 1
		default:
			return 2
		}
	}
	sort.SliceStable(starts, func(i, j int) bool {
		if ti, tj := tier(starts[i].status), tier(starts[j].status); ti != tj {
			return ti < tj
		}
		return starts[i].job.SessionID > starts[j].job.SessionID
	})
}

// takeoverConflictLimit caps how many snapshot refreshes one session's takeover
// conflict may force before that session is set aside for the current reclaim. A
// snapshot-owner race resolves within a round or two; a row the server keeps
// fail-closing (e.g. a fenced worktree operation left behind by a dead process)
// would otherwise retry-loop this function forever — silently, since the claim
// loop never starts — starving every queued session on the machine.
const takeoverConflictLimit = 5

// A reclaim that set sessions aside leaves them unsupervised on the server (their
// rows stay RUNNING/PENDING with no local process). Retry on this cadence until
// the conflict clears — e.g. the server fails the abandoned operation over.
const reclaimRetryInterval = 45 * time.Second

// How long after its request was given up on a claim can still commit. The control plane's claim long
// poll runs for 25s, and the claim it tries last waits up to 20s for a database connection and runs
// under a 5s transaction timeout. It stops early when it sees the runner hang up — but not behind a
// proxy that keeps the connection open, and a claim committed then is RUNNING with nobody told.
const lateClaimWindow = time.Minute

// How long to wait before retry number N of a claim that failed at the transport, in the shape
// `reclaimMissingSessions` uses: the first retry is quick so a blip costs nothing, and doubling to a
// cap keeps a long outage to a handful of attempts a minute instead of a storm.
const (
	claimRetryInitialDelay = 250 * time.Millisecond
	claimRetryMaxDelay     = 5 * time.Second
)

// The wait before the `failures`-th consecutive claim retry (1-based), doubling from the initial
// delay to the cap.
func claimRetryDelayAfter(failures int) time.Duration {
	delay := claimRetryInitialDelay
	for i := 1; i < failures && delay < claimRetryMaxDelay; i++ {
		delay *= 2
	}
	if delay > claimRetryMaxDelay {
		return claimRetryMaxDelay
	}
	return delay
}

// Waits out that backoff, and reports false when the loop's context ended instead: a shutdown must
// not be held up by a retry wait.
func claimRetryWait(ctx context.Context, failures int) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(claimRetryDelayAfter(failures)):
		return true
	}
}

// worktreeGCInterval is how often a RUNNING runner re-sweeps its session checkouts. Startup used
// to be the only sweep, so a checkout finalization could not remove — a lease loss returns before
// finalization even reports — leaked until the process restarted. Five minutes is far shorter than
// the time it takes a disk to fill and far longer than the sweep costs, which is one server round
// trip plus a directory listing when there is nothing to do.
const worktreeGCInterval = 5 * time.Minute

// worktreeSweeper schedules the run loop's checkout reclamation (gcWorktrees).
//
// `armed` carries the existing reclaim gate rather than re-deriving it: until a reclaim has
// actually answered, every session this runner is about to resume looks like an orphan and the
// sweep would delete the checkouts it is about to reattach to. A reclaim that set sessions aside
// is the same hazard — those rows have no local supervisor either — so the deferred retry is
// what arms it.
//
// That schedule is the first half's, and it does not change. The second half (gcResumableCheckouts) runs on it
// too, except while resumableWaitUntil is ahead (sweepResumable). That is in memory on purpose: a restart looks
// at once.
type worktreeSweeper struct {
	interval           time.Duration
	armed              bool
	nextAt             time.Time
	resumableWaitUntil time.Time
	// When the storage budget was measured that the look starting the wait was judged on; zero without a budget.
	resumableWaitMeasured time.Time
	// Whether the wait started while strictly below the dispatch-blocking floor (short backoff) rather
	// than only in the proactive high-watermark headroom band.
	resumableWaitBelowFloor bool
	// pool.checkoutIdleSeq when the look that started the wait began; a higher sequence means an engine
	// recycled or a session parked since, so a previously busy checkout may now be reclaimable.
	resumableWaitIdleSeq uint64
	// resumableWaiting mirrors whether sweepResumable currently holds a pending wait so nudgeResumable
	// only wakes the schedule when the runner is under disk pressure.
	resumableWaiting atomic.Bool
	// nudged lets an engine recycle or idle park wake due() early while a resumable wait is pending.
	nudged atomic.Bool
	// sweeping is held by the sweep under way, the schedule's or makeRoom's: one at a time, and the wait above is its.
	sweeping sync.Mutex
	// running is the schedule's last sweep, closed when it has ended; nil before the first. The run loop's alone.
	running chan struct{}
}

// nudgeResumable requests an early sweep when a resumable-checkout wait is currently pending under
// disk pressure, so a checkout whose engine just recycled or parked is reclaimed without waiting out
// the full backoff or sweep interval. No-op when not waiting.
func (s *worktreeSweeper) nudgeResumable() {
	if s != nil && s.resumableWaiting.Load() {
		s.nudged.Store(true)
	}
}

// start runs one of the schedule's sweeps on a goroutine of its own: a removal takes as long as the disk does, and
// the claim loop must go on starting sessions meanwhile (checkout_hold.go).
func (s *worktreeSweeper) start(sweep func()) {
	done := make(chan struct{})
	s.running = done
	go func() {
		defer close(done)
		s.sweeping.Lock()
		defer s.sweeping.Unlock()
		sweep()
	}()
}

// idle reports whether the schedule's last sweep has ended.
func (s *worktreeSweeper) idle() bool {
	if s.running == nil {
		return true
	}
	select {
	case <-s.running:
		return true
	default:
		return false
	}
}

// waitUntil waits for the schedule's last sweep to end, until deadline at most, and reports whether it has.
func (s *worktreeSweeper) waitUntil(deadline time.Time) bool {
	if s.idle() {
		return true
	}
	select {
	case <-s.running:
		return true
	case <-time.After(time.Until(deadline)):
		return false
	}
}

// due reports whether a sweep should run now, advancing the schedule when it says yes. An unarmed
// sweeper never runs one and never banks a backlog to run the moment it is armed: the schedule
// only moves on a sweep that actually happened. Nor while the last one is still going, nor while the startup volume check is still looking
// at the checkouts a sweep removes (startupVolume): the claim loop asks again on its next pass.
// A pending nudgeResumable (set only when an engine recycled/parked during a disk-pressure wait)
// wakes the schedule before nextAt.
func (s *worktreeSweeper) due(now time.Time) bool {
	if !s.armed || !s.idle() || !startupVolume.ready() {
		return false
	}
	if now.Before(s.nextAt) && !s.nudged.Swap(false) {
		return false
	}
	s.nudged.Store(false)
	s.nextAt = now.Add(s.interval)
	return true
}

// sweepResumable runs the second half of a sweep, unless a look that found nothing is still waiting out its
// backoff, which a disk back above its watermark, an engine recycle/idle park, or (under a proactive
// watermark-only wait) crossing below the dispatch floor ends early. A reading that failed says nothing about
// the disk, so it leaves the wait as it is. This decides when anybody looks and never what may go.
//
// A look that found nothing while strictly below the floor — either a Docker storage budget's floor or a
// Kubernetes/self-managed statfs floor (last.belowFloor()) — waits resumableBudgetSweepWait instead of an
// hour. Any wait also ends early on a reading under a budget's floor that was judged on a newer measurement
// of the budget than the look was, if the look had one at all: the volume's usage has moved since, which
// nothing else tells the schedule. The 1-hour resumableSweepWait is reserved for the non-urgent proactive
// headroom band above the dispatch floor (belowGCWatermark() && !belowFloor()).
//
// forCheckout is a sweep making room for a session checkout about to be made (makeRoom). It does not wait:
// that checkout is the change the wait assumes has not happened, and the look stays within the sweep's own
// budget (resumableSweepBudget). A look of its that finds nothing starts a wait as any other does.
func (s *worktreeSweeper) sweepResumable(t *Transport, pool *sessionPool, pressure worktreeGCPressure, forCheckout bool) {
	if !forCheckout && pool.clock.Now().Before(s.resumableWaitUntil) {
		pressure = pressure.again()
		escalatedToFloor := pressure.belowFloor() && !s.resumableWaitBelowFloor
		engineRecycled := pool.checkoutIdleSeq.Load() != s.resumableWaitIdleSeq
		if !pressure.measured || (pressure.belowGCWatermark() && !pressure.measuredAfter(s.resumableWaitMeasured) && !escalatedToFloor && !engineRecycled) {
			return
		}
		s.resumableWaitUntil = time.Time{}
		s.resumableWaitBelowFloor = false
		s.resumableWaiting.Store(false)
	}
	idleSeqBefore := pool.checkoutIdleSeq.Load()
	foundNothing, last := gcResumableCheckouts(t, pool, pressure)
	if !foundNothing {
		s.resumableWaitUntil = time.Time{}
		s.resumableWaitBelowFloor = false
		s.resumableWaiting.Store(false)
		return
	}
	s.resumableWaitIdleSeq = idleSeqBefore
	s.resumableWaiting.Store(true)
	if pool.checkoutIdleSeq.Load() != idleSeqBefore {
		s.nudged.Store(true)
	}
	if last.belowFloor() {
		s.resumableWaitUntil = pool.clock.Now().Add(resumableBudgetSweepWait)
		s.resumableWaitBelowFloor = true
		if last.budget != nil {
			s.resumableWaitMeasured, _ = last.budget.measuredAt()
			logln(fmt.Sprintf("gc: no resumable checkout can go and the storage budget is still under its floor; not looking again until %s, or sooner once a newer measurement of the volume comes in, an engine recycles, or the budget is back above its floor",
				s.resumableWaitUntil.UTC().Format(time.RFC3339)))
		} else {
			s.resumableWaitMeasured = time.Time{}
			logln(fmt.Sprintf("gc: no resumable checkout can go and the disk is still under its floor; not looking again until %s, or sooner once an engine recycles or the disk is back above its floor",
				s.resumableWaitUntil.UTC().Format(time.RFC3339)))
		}
		return
	}
	s.resumableWaitUntil, s.resumableWaitMeasured, s.resumableWaitBelowFloor = pool.clock.Now().Add(resumableSweepWait), time.Time{}, false
	logln(fmt.Sprintf("gc: no resumable checkout can go and the disk is still under its high watermark; not looking again until %s, or sooner once an engine recycles, free space drops under the floor, or the disk is back above its watermark",
		s.resumableWaitUntil.UTC().Format(time.RFC3339)))
}

// makeRoom runs a sweep off the schedule for a session checkout about to be made under a storage budget or
// statfs disk floor (checkoutRoom): both halves as the schedule runs them, on a reading that counts that
// checkout as made already, so that it stops once the checkout fits above the floor/watermark, and without
// waiting out a look that found nothing (sweepResumable). The schedule does not move. Not armed, it runs
// nothing, as the schedule does not: until a reclaim has answered, a checkout about to be re-attached reads
// as an orphan. While the schedule's sweep is going it waits for that one, which is freeing the same disk,
// and sweeps only if the checkout still does not fit.
func (s *worktreeSweeper) makeRoom(t *Transport, pool *sessionPool, pressure worktreeGCPressure) {
	if !s.armed || !startupVolume.ready() {
		return
	}
	if !s.sweeping.TryLock() {
		s.sweeping.Lock()
		if pressure = pressure.again(); !pressure.belowGCWatermark() {
			s.sweeping.Unlock()
			return
		}
	}
	defer s.sweeping.Unlock()
	gcWorktrees(t, pool, pressure)
	gcRemoteSubagentConversations(pool.clock.Now(), pressure)
	s.sweepResumable(t, pool, pressure, true)
}

// reclaimMissingSessions repairs both startup state and an ambiguous claim
// response (the server may have committed PENDING -> RUNNING before the HTTP
// response was lost). Every process takes rows over in stable session-id order,
// and no supervisor starts until the whole snapshot's CAS operations succeed.
// The starts come back in orderReclaimedStarts' order, not the takeovers'.
// The ids returned are the conflicted sessions it set aside; the caller must
// schedule another reclaim of them so they do not stay unsupervised.
func reclaimMissingSessions(
	ctx context.Context,
	t *Transport,
	knownStates func() map[string]bool,
	prepareTakeover func(*ClaimedSession) (func(), error),
) ([]reclaimedStart, []string, error) {
	starts, _, setAside, err := reclaimSessions(ctx, t, knownStates, prepareTakeover, reclaimReadWhere(t, nil), nil, false)
	return starts, setAside, err
}

// reclaimRead is one read of the reclaim snapshot as reclaimSessions makes it, and makes again when a takeover
// conflict refreshes the snapshot.
type reclaimRead func(ctx context.Context) (*ReclaimResponse, error)

// reclaimReadWhere reads the open rows whose status is one of statuses, every open row with none (Transport.reclaimWhere).
func reclaimReadWhere(t *Transport, statuses []string) reclaimRead {
	return func(ctx context.Context) (*ReclaimResponse, error) { return t.reclaimWhere(ctx, statuses) }
}

// reclaimNeededSessions is the startup reclaim of a runner that supervises by need (session-attach/v1, design §5.2):
// the open sessions a supervisor is needed for (scope=needed), then by id those of named it did not list, the ones
// only this process knows need a host (sessionsNeedingAHost). Nothing else is read: a dormant session gets no row, no
// takeover and no supervisor, and its claim takes it on as a claim takes on any session the pool does not hold. The
// rows are taken over as reclaimWaitedOnSessions takes its own: the RUNNING and PENDING ones before the claim loop
// opens, and the rest handed back untaken for the idle phase.
//
// A control plane older than the filter answers scope=needed with every open row and no scope echo, and ids= with every
// row: then nothing is taken over and errReclaimUnfiltered is returned, and the run loop reads the whole snapshot as
// it did before (reclaimWaitedOnSessions, the rest in the background). So is one page from such a replica during a
// rolling upgrade, in the first read or in a refresh.
func reclaimNeededSessions(
	ctx context.Context,
	t *Transport,
	knownStates func() map[string]bool,
	prepareTakeover func(*ClaimedSession) (func(), error),
	named []string,
) ([]reclaimedStart, []*ClaimedSession, []string, error) {
	read := func(ctx context.Context) (*ReclaimResponse, error) {
		rec, err := t.reclaimNeeded(ctx)
		if err != nil {
			return nil, err
		}
		listed := make(map[string]bool, len(rec.Sessions))
		for _, row := range rec.Sessions {
			listed[decodeSessionID(row.SessionID)] = true
		}
		var rest []string
		for _, id := range named {
			if key := decodeSessionID(id); !listed[key] {
				listed[key] = true
				rest = append(rest, id)
			}
		}
		more, err := t.reclaimNamed(ctx, rest)
		if err != nil {
			return nil, err
		}
		rec.Sessions = append(rec.Sessions, more.Sessions...)
		return rec, nil
	}
	return reclaimSessions(ctx, t, knownStates, prepareTakeover, read, nil, true)
}

// reclaimNamedSessions is reclaimMissingSessions over the named sessions alone, read by id (ids=): an attach list's
// (attachSessionIds, design §5.3), and the deferred retry's of the sessions set aside. Every row goes through the rules
// every reclaim keeps: one the pool holds active under this process's lease is passed over, and so is one it holds
// idle unless its row is RUNNING. A control plane that does not read by id answers every row (errReclaimUnfiltered):
// with orWhole the named rows are then taken from the whole snapshot (readNamedOrWhole); without it nothing is taken
// over and the error is returned.
func reclaimNamedSessions(
	ctx context.Context,
	t *Transport,
	knownStates func() map[string]bool,
	prepareTakeover func(*ClaimedSession) (func(), error),
	ids []string,
	orWhole bool,
) ([]reclaimedStart, []string, error) {
	read := func(ctx context.Context) (*ReclaimResponse, error) { return t.reclaimNamed(ctx, ids) }
	if orWhole {
		read = func(ctx context.Context) (*ReclaimResponse, error) { return readNamedOrWhole(ctx, t, ids) }
	}
	starts, _, setAside, err := reclaimSessions(ctx, t, knownStates, prepareTakeover, read, nil, false)
	return starts, setAside, err
}

// readNamedOrWhole reads the named sessions by id, and from a control plane that does not read by id the rows of the
// whole snapshot that name them: what the deferred retry and the idle phase's refresh need answered whatever the
// replica, at the cost of the whole snapshot from an old one.
func readNamedOrWhole(ctx context.Context, t *Transport, ids []string) (*ReclaimResponse, error) {
	rec, err := t.reclaimNamed(ctx, ids)
	if !errors.Is(err, errReclaimUnfiltered) {
		return rec, err
	}
	whole, err := t.reclaim(ctx)
	if err != nil {
		return nil, err
	}
	named := make(map[string]bool, len(ids))
	for _, id := range ids {
		named[decodeSessionID(id)] = true
	}
	out := &ReclaimResponse{}
	for _, row := range whole.Sessions {
		if named[decodeSessionID(row.SessionID)] {
			out.Sessions = append(out.Sessions, row)
		}
	}
	return out, nil
}

// reclaimClaimedSessions is reclaimMissingSessions over the RUNNING rows alone: what a claim committed without this
// process being told is (lateClaimWindow), and the only row a claim's reconciliation has to find. The control plane
// is asked for those rows only, so the check costs a page however many idle sessions the runner holds: on 2026-11-29
// the late check of a runner holding 65,535 read the whole snapshot again, inside the claim loop, for four minutes.
// A control plane older than the filter answers every open row; the rows that are not RUNNING are passed over here.
func reclaimClaimedSessions(
	ctx context.Context,
	t *Transport,
	knownStates func() map[string]bool,
	prepareTakeover func(*ClaimedSession) (func(), error),
) ([]reclaimedStart, []string, error) {
	starts, _, setAside, err := reclaimSessions(ctx, t, knownStates, prepareTakeover, reclaimReadWhere(t, claimedStatuses), claimedStatuses, false)
	return starts, setAside, err
}

// The statuses the startup reclaim's priority phase asks for (reclaimWaitedOn), and the one a claim's reconciliation
// asks for (reclaimClaimedSessions).
var (
	waitedOnStatuses = []string{stRunning, stPending}
	claimedStatuses  = []string{stRunning}
)

// reclaimStatusIn says whether a snapshot row's status is one of statuses; a legacy server's statusless row is RUNNING.
func reclaimStatusIn(status string, statuses []string) bool {
	if status == "" {
		status = stRunning
	}
	return slices.Contains(statuses, status)
}

// reclaimWaitedOnSessions is the startup reclaim's priority phase: reclaimMissingSessions over the
// sessions somebody may be waiting on, RUNNING (or a legacy server's statusless row, which is RUNNING)
// and PENDING, and nothing else. The control plane is asked for those rows alone, and the claim loop
// opens once they are taken over: the idle rest of the snapshot is read by the idle phase, in the
// background (reclaimStarter.expectRest), and taken over there (reclaimStarter.takeOverIdle). On
// 2026-11-13 the takeovers of 339 mostly idle sessions held the claim loop for three minutes; on
// 2026-11-29 reading the snapshot of 65,535 idle ones held it for four. A control plane older than the
// filter answers every open row, and the idle ones come back untaken, in ascending id order.
//
// Each phase takes its rows over in ascending id order. Two overlapping processes therefore each take
// the waited-on rows over before the idle ones, every row of a tier in the one order they agree on; a
// row whose status changed between their snapshots can put it in different phases for each, and that
// conflict is bounded as every other is: takeoverConflictLimit refreshes per session, then it is set
// aside for the deferred retry. Nothing either phase has handed over is ever taken over again by it,
// so no refresh undoes progress.
func reclaimWaitedOnSessions(
	ctx context.Context,
	t *Transport,
	knownStates func() map[string]bool,
	prepareTakeover func(*ClaimedSession) (func(), error),
) ([]reclaimedStart, []*ClaimedSession, []string, error) {
	return reclaimSessions(ctx, t, knownStates, prepareTakeover, reclaimReadWhere(t, waitedOnStatuses), waitedOnStatuses, true)
}

// reclaimWaitedOn says whether a snapshot row is one the startup reclaim's priority phase takes over.
func reclaimWaitedOn(status string) bool {
	return status == "" || status == stRunning || status == stPending
}

// reclaimSessions reads the snapshot with read, and takes its rows over. statuses, when read asks for some, are the
// only ones taken over: a row outside them, from a control plane older than the filter, is passed over. leaveIdle hands
// back the rows that are not waited on untaken (reclaimWaitedOnSessions, reclaimNeededSessions) and ignores statuses.
// The ids returned are the sessions set aside over takeover conflicts. A read answered without its filter
// (errReclaimUnfiltered) is returned at once, nothing taken over.
func reclaimSessions(
	ctx context.Context,
	t *Transport,
	knownStates func() map[string]bool,
	prepareTakeover func(*ClaimedSession) (func(), error),
	read reclaimRead,
	statuses []string,
	leaveIdle bool,
) ([]reclaimedStart, []*ClaimedSession, []string, error) {
	delay := 250 * time.Millisecond
	conflicts := map[string]int{}
	failing := newPersistentFailure("reclaim", "GET /runner/sessions/reclaim")
	for ctx.Err() == nil {
		rec, err := read(ctx)
		if err != nil {
			if errors.Is(err, errReclaimUnfiltered) || !isRetryableTransportError(err) {
				return nil, nil, nil, err
			}
			failing.note(err)
			select {
			case <-ctx.Done():
				return nil, nil, nil, ctx.Err()
			case <-time.After(delay):
			}
			if delay < 5*time.Second {
				delay *= 2
			}
			continue
		}

		sessions := append([]ReclaimSession(nil), rec.Sessions...)
		sort.SliceStable(sessions, func(i, j int) bool {
			return sessions[i].SessionID < sessions[j].SessionID
		})
		localStates := knownStates()
		pending := make([]reclaimedStart, 0, len(sessions))
		// The rows left to the idle phase (leaveIdle), in ascending id order.
		var idle []*ClaimedSession
		// Every takeover this pass began. A row it hands to no supervisor — terminal,
		// conflicted, or dropped when the snapshot is refreshed — ends its takeover here, or
		// its checkout stays fenced against merges with nothing left to lift the fence.
		begun := map[string]func(){}
		endTakeoversExcept := func(started []reclaimedStart) {
			keep := make(map[string]bool, len(started))
			for _, s := range started {
				keep[s.job.SessionID] = true
			}
			for id, endTakeover := range begun {
				if !keep[id] {
					endTakeover()
				}
			}
		}
		retrySnapshot := false
		// The sessions this pass sets aside: every one whose takeover conflicted takeoverConflictLimit times.
		var setAside []string
		lastID := ""
		// The rows this pass takes over, in ascending id order. They are taken over in chunks of
		// takeoverBatchSize, one request each, and each row's answer is judged in that order as the
		// one request per row was judged; a conflict that refreshes the snapshot leaves the rest of
		// its chunk's answers unread, and their takeovers are ended with the pass's.
		type takeoverCandidate struct {
			job          *ClaimedSession
			locallyKnown bool
			status       string
		}
		var candidates []takeoverCandidate
		for i := range sessions {
			r := sessions[i]
			if r.SessionID == "" || r.SessionID == lastID {
				continue
			}
			lastID = r.SessionID
			if !leaveIdle && statuses != nil && !reclaimStatusIn(r.Status, statuses) {
				continue
			}
			if conflicts[r.SessionID] >= takeoverConflictLimit {
				setAside = append(setAside, r.SessionID)
				continue
			}
			knownActive, locallyKnown := localStates[r.SessionID]
			// A rotated owner marks a fresh terminal-revive epoch. Even if the old
			// local supervisor still looks active, it cannot represent this RUNNING
			// claim and must be drained before takeover.
			ownerChanged := !strings.EqualFold(r.LeaseOwner, t.leaseOwner)
			if knownActive && !ownerChanged {
				continue
			}
			// Only a RUNNING (or legacy RUNNING-only) reclaim can represent a
			// response-lost follow-up for an existing warm/cold supervisor.
			// Do not steal an idle local supervisor back from a newer process.
			if locallyKnown && !reclaimInitiallyActive(r.Status) {
				continue
			}
			job := claimedSessionFromReclaim(r)
			if leaveIdle && !reclaimWaitedOn(r.Status) {
				idle = append(idle, job)
				continue
			}
			candidates = append(candidates, takeoverCandidate{job: job, locallyKnown: locallyKnown, status: r.Status})
		}
	chunks:
		for start := 0; start < len(candidates); {
			end := start + t.takeoverBatchSize()
			if end > len(candidates) {
				end = len(candidates)
			}
			chunk := candidates[start:end]
			jobs := make([]*ClaimedSession, len(chunk))
			endTakeovers := make([]func(), len(chunk))
			for k, c := range chunk {
				jobs[k] = c.job
				endTakeovers[k] = func() {}
				if prepareTakeover != nil {
					prepared, prepareErr := prepareTakeover(c.job)
					if prepareErr != nil {
						endTakeoversExcept(nil)
						return nil, nil, nil, prepareErr
					}
					endTakeovers[k] = prepared
					begun[c.job.SessionID] = prepared
				}
			}
			rows, chunkErr := takeoverChunk(ctx, t, jobs)
			if errors.Is(chunkErr, errTakeoverBatchUnsupported) {
				// A control plane older than the batch takeover: nothing was taken over. The chunk is
				// taken over again one session at a time, as it was before there was one.
				for k, c := range chunk {
					endTakeovers[k]()
					delete(begun, c.job.SessionID)
				}
				continue
			}
			if chunkErr != nil {
				endTakeoversExcept(nil)
				return nil, nil, nil, chunkErr
			}
			for k, c := range chunk {
				job := c.job
				status, takeoverErr := rows[k].status, rows[k].err
				if takeoverErr != nil {
					// 409 means another process advanced the snapshot owner or the server
					// is fail-closing the row (e.g. a fenced worktree operation); 403 means
					// the assignment changed after reclaim. Refresh the whole ordered set —
					// a bounded number of times per session, so one persistently rejected
					// row cannot livelock this loop and starve the claim loop.
					if isTransportHTTPStatus(takeoverErr, 409) || isTransportHTTPStatus(takeoverErr, 403) {
						conflicts[job.SessionID]++
						if conflicts[job.SessionID] >= takeoverConflictLimit {
							logln(fmt.Sprintf("reclaim: setting session %s aside after %d takeover conflicts (last: %v); retrying on a later reclaim",
								job.SessionID, conflicts[job.SessionID], takeoverErr))
							setAside = append(setAside, job.SessionID)
							continue
						}
						logln(fmt.Sprintf("reclaim: takeover conflict for %s: %v; refreshing snapshot", job.SessionID, takeoverErr))
						retrySnapshot = true
						break chunks
					}
					endTakeoversExcept(nil)
					return nil, nil, nil, takeoverErr
				}
				// Answered without an error: the takeover made this process the lease owner.
				if !reclaimStatusOpen(status, true) {
					continue
				}
				if c.locallyKnown && !reclaimInitiallyActive(status) {
					continue
				}
				pending = append(pending, reclaimedStart{
					job:             job,
					initiallyActive: reclaimInitiallyActive(status),
					endTakeover:     endTakeovers[k],
					status:          c.status,
				})
			}
			start = end
		}
		if !retrySnapshot {
			endTakeoversExcept(pending)
			orderReclaimedStarts(pending)
			return pending, idle, setAside, nil
		}
		// The refreshed snapshot prepares its own takeovers; end this pass's first.
		endTakeoversExcept(nil)
		select {
		case <-ctx.Done():
			return nil, nil, nil, ctx.Err()
		case <-time.After(delay):
		}
		if delay < 5*time.Second {
			delay *= 2
		}
	}
	return nil, nil, nil, ctx.Err()
}

// reclaimSnapshot reads the reclaim snapshot, retrying a transport failure with reclaimMissingSessions'
// backoff, and returns its rows.
func reclaimSnapshot(ctx context.Context, t *Transport) ([]ReclaimSession, error) {
	return reclaimRows(ctx, reclaimReadWhere(t, nil))
}

// reclaimRows is reclaimSnapshot of any read: the idle phase's refresh of a reclaim by need reads by id
// (readNamedOrWhole).
func reclaimRows(ctx context.Context, read reclaimRead) ([]ReclaimSession, error) {
	delay := 250 * time.Millisecond
	failing := newPersistentFailure("reclaim", "GET /runner/sessions/reclaim")
	for {
		rec, err := read(ctx)
		if err == nil {
			return rec.Sessions, nil
		}
		if errors.Is(err, errReclaimUnfiltered) || !isRetryableTransportError(err) {
			return nil, err
		}
		failing.note(err)
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(delay):
		}
		if delay < 5*time.Second {
			delay *= 2
		}
	}
}

// A terminal revive rotates the Session owner before it can be claimed. If this
// process still has the predecessor supervisor, drain it while that rotated owner
// fences every old write, then let takeover restore the process owner. Waiting for
// full cleanup prevents two epochs sharing a credential file or worktree.
//
// The returned func ends the takeover and lowers the fence it raised. Callers must call it
// once they have either started the replacement supervisor or given the row up: it is the
// only thing that can lower a fence for a session that never gets one.
func prepareLocalSupervisorTakeover(
	ctx context.Context,
	pool *sessionPool,
	job *ClaimedSession,
	processOwner string,
) (func(), error) {
	if job == nil {
		return func() {}, nil
	}
	// Close manual Commit/Merge admission before inspecting the supervisor.
	// This also covers a completed session with no supervisor: a heartbeat op
	// that linearized first must finish before setupWorktree/takeover begins.
	operationDone, endTakeover := pool.beginWorktreeTakeover(job.SessionID)
	var done <-chan struct{}
	var starting <-chan struct{}
	if strings.EqualFold(job.LeaseOwner, processOwner) {
		// Normally this is a warm reuse. If a heartbeat already began detaching
		// the advertised epoch, however, join that cleanup instead of reviving it.
		done, _ = pool.detachingDone(job.SessionID)
		if job.startCtx == nil {
			starting, _ = pool.startingDone(job.SessionID)
		}
	} else {
		done, _ = pool.detachForTakeover(job.SessionID)
		if job.startCtx == nil {
			starting, _ = pool.cancelStarting(job.SessionID)
		}
	}
	for _, barrier := range []<-chan struct{}{operationDone, done, starting} {
		if barrier == nil {
			continue
		}
		select {
		case <-barrier:
		case <-ctx.Done():
			endTakeover()
			return func() {}, ctx.Err()
		}
	}
	return endTakeover, nil
}

// Modern manual-worktree commands are bound to this exact runner process.
// A fieldless pair is accepted only for a command decoded from an older control
// plane during runner-first rollout; a partial pair always fails closed.
func manualWorktreeCommandAllowed(operationID, leaseOwner, processOwner string) bool {
	if operationID == "" && leaseOwner == "" {
		return true
	}
	return operationID != "" && leaseOwner != "" && strings.EqualFold(leaseOwner, processOwner)
}

// settleSessionCheckout finishes the checkout setupWorktree stood the session in (execDir) before an
// engine works in it. A resumed/reclaimed session whose last act was a park checkpoint has it undone,
// so the agent continues from an uncommitted working tree, not a committed snapshot — no stray
// checkpoint left in history; a no-op for fresh sessions and permanent ends. On a managed runner the
// checkout is then on the volume: Git fsyncs none of HEAD, its worktree metadata or the files it
// checked out.
func settleSessionCheckout(job *ClaimedSession, execDir string) {
	if job.WT != nil {
		if worktreeState(job.WT.Path) != ValidWorktree {
			return // a session at rest: its next claim does this (restoreAbsentCheckout)
		}
		uncommitParkCheckpoint(job.WT)
	}
	syncManagedVolume("the session's checkout", execDir)
}

// heartbeatMerge performs one heartbeat-delivered merge. merge is mergeToMain.
//
// It does not ask the session's checkout for admission: a merge reads only the commit the branch
// is at when it starts, replays it in the repository's scratch worktree and never touches the
// checkout. So a turn running in the checkout, a supervisor being handed over or a background job
// neither holds a merge up nor is held up by one (session-merge-beside-turn-v1). What the
// merge must not overlap — another merge of the same repository — mergeToMain's own lock keeps
// out, and the control plane hands this process only an operation it claimed for it.
// pool and advertised are kept for the call site's shape; nothing here reads them.
func heartbeatMerge(
	_ *sessionPool,
	req MergeCommand,
	_ heartbeatSupervisorSnapshot,
	merge func(MergeCommand) mergeOutcome,
) mergeOutcome {
	res := merge(req)
	syncManagedVolume("a merge", expandTilde(req.WorkDir))
	// Record where this session's work went.
	rememberMergeTarget(req.SessionID, req.TargetBranch)
	return res
}

// heartbeatCommit is heartbeatMerge for a commit. commit is commitWorktree.
//
// Admitted on the same terms as a merge, ended sessions included. A commit used to insist on a
// live supervisor, on the reasoning that a finished session had already committed its work at
// finalization — which is true right up until finalization is the thing that failed, and then the
// checkout holds the only copy of the session's output and this is the one operation that can put
// it on the branch. `expected` still pins the exact supervisor the heartbeat advertised, so a
// session that has since been resumed is refused here as it always was; commitWorktree itself
// refuses a checkout that is no longer on disk.
func heartbeatCommit(
	pool *sessionPool,
	req CommitCommand,
	advertised heartbeatSupervisorSnapshot,
	commit func(CommitCommand) commitOutcome,
) commitOutcome {
	release, receipt, admitted := pool.beginManualWorktreeOperation(
		req.SessionID,
		advertised.supervisor,
		advertised.permitGeneration,
		false,
		"commit",
	)
	if !admitted {
		logln("not committing", req.SessionID+":", receipt)
		return commitOutcome{Status: "error", Message: receipt}
	}
	if receipt != "" {
		logln("committing", req.SessionID+":", receipt)
	}
	res := commit(req)
	syncManagedVolume("a commit")
	release()
	res.Message = appendWorktreeReceipt(res.Message, receipt)
	return res
}

type manualWorktreeOperationKey struct {
	kind        string
	sessionID   string
	operationID string
	leaseOwner  string
}

// answeredOperations is, per session, the last operation whose result the control plane took. The
// heartbeat redelivers an operation until its result is stored, so an answer drained before that —
// on a slow link it arrives after the result was posted (2026-11-13: answers 11.7 s late) — still
// names it. Run again, a merge recovery check runs with the record the first run was handed, and
// its answer is refused as no longer current. One entry per session: a session's next operation
// has a new id.
type answeredOperations map[string]manualWorktreeOperationKey

func (a answeredOperations) answered(key manualWorktreeOperationKey) bool {
	return key.operationID != "" && a[key.sessionID] == key
}

func (a answeredOperations) answer(key manualWorktreeOperationKey) {
	if key.operationID != "" {
		a[key.sessionID] = key
	}
}

// unstartedWorktreeCommands picks the merge/commit commands a draining process must hand
// back instead of strand. The server claims heartbeat-delivered git work before it returns
// the response, so a drain beginning mid-cycle leaves commands owned by an epoch that will
// never run them: pending, fencing takeover/messages/resume for their session until the
// staleness backstop expires minutes later. A released command is simply unclaimed again,
// so the successor process performs it.
//
// Excluded: commands this process is already executing or whose local outcome it still owes
// the server (`started`), and legacy commands that carry no claim to give back. Handing back
// half-applied git work so another process can repeat it is exactly what the owner fence
// exists to prevent.
func unstartedWorktreeCommands(
	resp *HeartbeatResponse,
	processOwner string,
	started func(manualWorktreeOperationKey) bool,
) []worktreeCommandRelease {
	if resp == nil {
		return nil
	}
	var out []worktreeCommandRelease
	add := func(kind, sessionID, operationID, leaseOwner string) {
		if operationID == "" || leaseOwner == "" {
			return
		}
		if !manualWorktreeCommandAllowed(operationID, leaseOwner, processOwner) {
			return
		}
		key := manualWorktreeOperationKey{
			kind: kind, sessionID: sessionID,
			operationID: operationID, leaseOwner: leaseOwner,
		}
		if started(key) {
			return
		}
		out = append(out, worktreeCommandRelease(key))
	}
	for _, m := range resp.MergeRequests {
		add("merge", m.SessionID, m.OperationID, m.LeaseOwner)
	}
	for _, c := range resp.CommitRequests {
		add("commit", c.SessionID, c.OperationID, c.LeaseOwner)
	}
	return out
}

// worktreeCommandRelease is one claimed-but-unexecuted git command to hand back.
type worktreeCommandRelease manualWorktreeOperationKey

// runnerAgentList is this machine's agents as `GET /runner/me` last listed them. The slash-asset
// and repo-health scans cover their workDirs, and a plan-usage probe keeps polling its provider
// while idle if one of them runs that provider, as it does while that engine is signed in here
// (idleUsage).
type runnerAgentList struct {
	mu     sync.Mutex
	agents []RunnerAgent
	// sessionDirs are workDirs of sessions started here that the last listing did not have: a
	// workspace made after that listing (which repeats only every five minutes). Kept until a listing
	// read after they were noted replaces them, so its main checkout is on the heartbeat as soon as
	// its first session runs rather than minutes later.
	sessionDirs []notedWorkDir
}

type notedWorkDir struct {
	agentWorkDir
	at time.Time
}

// refresh re-reads the list; a failed read keeps the last one.
func (l *runnerAgentList) refresh(t *Transport) {
	asked := time.Now()
	me, err := t.me()
	if err != nil {
		return
	}
	l.set(me.Agents, asked)
}

// set replaces the list with one read at asked, dropping the session dirs noted before then: that
// listing has their workspace if it still exists.
func (l *runnerAgentList) set(agents []RunnerAgent, asked time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.agents = append([]RunnerAgent(nil), agents...)
	kept := l.sessionDirs[:0]
	for _, d := range l.sessionDirs {
		if d.at.After(asked) {
			kept = append(kept, d)
		}
	}
	l.sessionDirs = kept
}

// noteSessionDir adds a starting session's workDir to what the repo-health scan reads, reporting
// whether it is new to the list — a workspace the last listing did not have.
func (l *runnerAgentList) noteSessionDir(agentID, dir string) bool {
	if dir == "" {
		return false
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, a := range l.agents {
		if a.ID == agentID && a.WorkDir == dir {
			return false
		}
	}
	for _, d := range l.sessionDirs {
		if d.AgentID == agentID && d.Dir == dir {
			return false
		}
	}
	l.sessionDirs = append(l.sessionDirs, notedWorkDir{agentWorkDir{AgentID: agentID, Dir: dir}, time.Now()})
	return true
}

// reportSessionCheckout makes a starting session's main checkout known to the control plane at once
// when its workspace is new to this runner: the turn-end card offers Move straight away, and the
// apiserver acts only on a checkout a heartbeat has reported.
func reportSessionCheckout(agents *runnerAgentList, probe *repoHealthProbe, beatNow func(), agentID, dir string) {
	if !agents.noteSessionDir(agentID, dir) {
		return
	}
	go func() {
		probe.refreshNow()
		beatNow()
	}()
}

func (l *runnerAgentList) snapshot() []RunnerAgent {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]RunnerAgent(nil), l.agents...)
}

// assetRoots is what the slash-asset scan reads: each agent's workDir, tagged with the agent. Never
// the runner's own workDir (see RunnerConfig.WorkDir): this scan repeats every five minutes. Nor the
// drive (drive_chat_cwd.go, S7d): its commands and skills are nobody's configuration, and a walk of it
// would go over the mount every time.
func (l *runnerAgentList) assetRoots() []assetRoot {
	var roots []assetRoot
	for _, a := range l.snapshot() {
		if onDrive(a.WorkDir) {
			continue
		}
		roots = append(roots, assetRoot{base: a.WorkDir, agentID: a.ID})
	}
	return roots
}

// repoDirs is what the shared-checkout health scan reads: each agent's workDir, and for the reason
// assetRoots gives, never the runner's own. This scan repeats every minute. Never the drive either
// (drive_chat_cwd.go, S7d): a .git at its top level is no repository of the workspace's.
func (l *runnerAgentList) repoDirs() []agentWorkDir {
	var dirs []agentWorkDir
	for _, a := range l.snapshot() {
		if !onDrive(a.WorkDir) {
			dirs = append(dirs, agentWorkDir{AgentID: a.ID, Dir: a.WorkDir})
		}
	}
	l.mu.Lock()
	for _, d := range l.sessionDirs {
		if !onDrive(d.Dir) {
			dirs = append(dirs, d.agentWorkDir)
		}
	}
	l.mu.Unlock()
	return dirs
}

// providerConfigured reports whether any listed agent runs provider; one that names none runs Claude.
func (l *runnerAgentList) providerConfigured(provider string) bool {
	for _, a := range l.snapshot() {
		p := strings.ToLower(strings.TrimSpace(a.Provider))
		if p == "" {
			p = providerClaude
		}
		if p == provider {
			return true
		}
	}
	return false
}

// idleUsage is whether an idle runner keeps reading provider's usage: while one of its workspaces runs
// provider (configured), or while the engine probe finds that engine signed in here at all. A
// workspace's provider is only the one its last session ran on, so the first alone left a machine
// whose workspaces last ran something else reading an engine only while one of its sessions ran
// there — and since the reading lives in this process, every restart took it, leaving the runner
// page to say "No quota reported" over a signed-in login (Codex on HPC, 2026-10-09).
func idleUsage(provider string, configured func(string) bool, engines *engineHealthProbe) func() bool {
	return func() bool { return configured(provider) || engines.signedIn(provider) }
}

// runLoop returns true only when it drained because a newer runner release was
// published. The caller performs the existing atomic self-update after all live
// sessions have detached; SIGINT/SIGTERM continue to return false and exit. The
// func returned beside true ends the jobs the sessions handed on to the image the
// update re-executes into, for a caller whose re-exec failed.
func runLoop(cfg *RunnerConfig) (bool, func()) {
	t := NewTransport(cfg.ServerURL, cfg.RunnerToken)
	// The image an update restarted into is back: the Updated card's "Took 34 s" ends here.
	stepBegan := time.Now()
	markSelfUpdateBack(stepBegan)
	logStartupStep("reading the self-update record", stepBegan)

	// Claude Code's cwd is per session: the server hands each claimed/reclaimed
	// session the project directory of its agent. sessionExecDir resolves it, falling
	// back to the config's workDir (the last dir registered) then the process cwd.
	sessionExecDir := func(workDir string) string {
		dir := workDir
		if dir == "" {
			dir = cfg.WorkDir
		}
		if dir == "" {
			dir, _ = os.Getwd()
		}
		// Agent/config workDirs may carry a leading ~; chdir won't expand it.
		return expandTilde(dir)
	}

	// Server-authoritative concurrency cap. Seeded from the local config (the value
	// `orbit register --max-concurrent` baked in), then kept in sync with the DB value
	// the control plane returns on each heartbeat — so editing a runner's max-concurrent
	// in the UI takes effect within one heartbeat, no restart. The local config value is
	// only the initial seed; the DB value is authoritative once the first heartbeat lands.
	startupConcurrency := cfg.MaxConcurrent
	if currentManagedInstance() != nil {
		// Startup reclaim can start a turn before the first heartbeat supplies the
		// mapping's cap. Until then, admit at most one turn.
		startupConcurrency = 1
	}
	pool := newSessionPool(startupConcurrency)
	if previewMountsSupported() {
		pool.previewMounts = newPreviewMountManager(t, pool)
	}
	t.draining = pool.isDrainingForUpdate // every inbox fetch says whether the pool drains for an update
	// A slot with nothing running under it is given back while the pool drains (§7.3). Its callers run it on a
	// goroutine of its own: it waits for the control plane's answer.
	// A full runner names the claims it can still start, and gives back one it cannot (session_pool.go claimScope,
	// waitActive), where the control plane says it takes them (HeartbeatResponse.CapacityClaims).
	t.fullClaimScope = pool.claimScope
	t.fullClaimRefused = pool.claimRefusedForCapacity
	pool.capacityFreed = func() {
		if t.link != nil {
			t.link.gates.markClaim()
		}
	}
	// A claim and a reclaim name the engines running here, whose own report of their mode a claim must not overwrite.
	t.residentEngines = pool.residentEngineSessionIDs
	pool.returnFullSlot = t.returnFullSlot
	t.returnHeldSlot = func(sessionID string) {
		pool.returnHeldSlot(sessionID, func() (string, error) {
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			return t.returnSlot(ctx, sessionID)
		})
	}
	// A managed instance claims nothing, and starts no reclaimed RUNNING session, while its container has less than one
	// more turn's memory left (memory_reserve.go). Nil anywhere else: it admits.
	turnMemory := newTurnMemoryGate(currentManagedInstance() != nil)
	// Before this image does anything else — spawns a probe, reclaims a session, sweeps a checkout: the jobs the image
	// before handed on are adopted (until the pool holds one again, the sweep takes its checkout for one nobody is
	// using), the Antigravity sign-in copies a crash or a kill left in session directories go before any session starts
	// again, and every owner-request secret past its expiry goes before any session is reclaimed, whether or not the
	// control plane can be reached (secret_store.go). A managed runner does them beside the link and the first heartbeat,
	// on the startup volume gate, and the startup reclaim waits for them (startStartupReads).
	secrets := newSecretStore(t, secretLedgerPath())
	// Asked before anything here starts a process: only a child can be a job handed on (adoptRecordedJobs).
	mayAdoptJobs := hasChildProcess()
	startupReads := startStartupReads(pool, secrets)
	runnerSecretStore.Store(secrets)
	defer runnerSecretStore.Store(nil)
	// A managed runner's volume check (managed_repo_recovery.go) and the emptying of its /tmp, a directory of its data
	// volume that outlives the container (managed_tmp.go). Started now, before anything here runs Git on the volume or
	// writes in /tmp, and not waited for: the link and the first heartbeat go beside them, and what uses a checkout
	// waits for them (startupVolume).
	stepBegan = time.Now()
	startManagedVolumeWork(pool)
	logStartupStep("starting the volume check and the /tmp emptying", stepBegan)
	// Remote SubAgents a previous process was hosting when it ended unreported: worktrees removed, runs INTERRUPTED.
	// Once the startup volume check is done with those worktrees.
	go func() {
		awaitStartupVolume(context.Background(), "the recovery of remote SubAgents")
		recoverRemoteSubagents(t)
	}()
	// Heartbeat answers are applied here, and the ledger's expiries are checked every minute.
	secretSync := newSecretReconciler(secrets)
	forkRefs := newForkRefSweeper()
	var syncRefs syncRefSweeper
	secretCtx, stopSecrets := context.WithCancel(context.Background())
	defer stopSecrets()
	// Not before the ledger has been read again (startStartupReads): an answer applied first would deliver again what
	// the ledger still holds.
	go func() {
		if awaitStartupReads(secretCtx, startupReads, "the secret reconciler") {
			secretSync.run(secretCtx, secretExpiryInterval)
		}
	}()
	// The runner link (link_mode.go), which carries t's daemon calls. Started before anything sends on t.
	// Closed by the stop, or on the way out of an early return. Once: a close the stop stopped waiting for is not
	// waited for again on the way out.
	closeLink := startLink(t)
	var linkClosed atomic.Bool
	stopLink := func() {
		if linkClosed.CompareAndSwap(false, true) {
			closeLink()
		}
	}
	defer stopLink()

	// This machine's free-space floor (Runner.minFreeDiskMb), kept in sync the same way and for
	// the same reason as max-concurrent above: the worktree sweep reclaims checkouts against it,
	// and an edit in the UI should reach the sweep within a heartbeat rather than at the next
	// restart. Written by the heartbeat goroutine, read by the claim loop's sweep — hence atomic.
	// Zero is "no floor", which is what both a machine with none configured and a control plane
	// too old to send one mean, and what the sweep reads as "no disk-pressure gate".
	var diskFloorMb atomic.Int64
	// The storage budget a managed runner's checkouts are held to (StorageBudget), kept in sync the
	// same way and stored beside the floor, with the checkouts the sweep has removed since it was
	// measured (checkoutStorage). No budget is the floor's rule as it was.
	var storage checkoutStorage
	var worktreeGCForReclaim *worktreeSweeper
	var worktreeReclaimReady atomic.Bool
	worktreeReclaims := newWorktreeReclaimRelay(
		func() bool {
			return worktreeReclaimReady.Load() && startupVolume.ready() && !pool.isDrainingForUpdate()
		},
		func(cmd WorktreeReclaimCommand) WorktreeReclaimResult {
			return reclaimWorktreesOnDemand(t, pool, worktreeGCForReclaim, &storage, cmd)
		},
		t.worktreeReclaimResult,
	)
	// Whether session checkouts here are cloned from their workspace's checkout or written out by git: the worktrees
	// root's filesystem is probed at start, so that the log says which before the first checkout is made. A checkout
	// made later probes again only on a filesystem not probed yet (clone_checkout.go).
	// A managed runner's probe writes on its data volume, so it runs beside the link and the first heartbeat, and with it
	// the one for the sharing of duplicate files on that volume while it is idle (managed_dedupe.go).
	var dedupe atomic.Pointer[homeDedupe]
	probeCloning := func() {
		began := time.Now()
		_, _ = clonableFilesystem(worktreesDir())
		logStartupStep("probing whether checkouts can be cloned", began)
	}
	if currentManagedInstance() == nil {
		probeCloning()
	} else {
		go func() {
			probeCloning()
			if home, err := os.UserHomeDir(); err == nil {
				dedupe.Store(newHomeDedupe(home))
			}
		}()
	}

	loopCtx, stopLoop := context.WithCancelCause(context.Background())
	loopCancel := func() { stopLoop(nil) }
	// The stop's budget counts from here, the moment it is asked for, not from the end of the claim loop
	// (THE BUDGETS, shutdown_drain.go).
	context.AfterFunc(loopCtx, func() { beginRunnerStop() })
	defer startMemoryWatchdog(loopCtx, currentManagedInstance() != nil)()
	// A managed runner takes no new work while its data volume is below its free-space reserve
	// (managed_disk_reserve.go). Checked once now, before the reclaim and the first claim.
	if currentManagedInstance() != nil {
		stepBegan = time.Now()
		watchDataVolumeReserve(loopCtx, pool, func() string { return measureDataVolumeHold(&storage) }, dataVolumeCheckInterval)
		logStartupStep("measuring the data volume's free space", stepBegan)
	}
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	// On Windows nothing sends a background runner SIGTERM: `orbit unregister` asks over a pipe instead,
	// and the request starts the same drain (stop_channel_windows.go).
	defer listenForStopRequests(machineHome(), func() {
		select {
		case sig <- syscall.SIGTERM:
		default:
		}
	})()
	monitorCtx, stopMonitor := context.WithCancel(context.Background())
	monitorDone := make(chan struct{})
	var updateRequested atomic.Bool
	// One beat right away, between ticks (runHeartbeatTicks). Buffered by one and never waited on:
	// asking while a beat is already owed leaves exactly that one owed.
	hbNow := make(chan struct{}, 1)
	beatNow := func() {
		select {
		case hbNow <- struct{}{}:
		default:
		}
	}
	pool.onSubagentQueueChange = beatNow
	if pool.previewMounts != nil {
		pool.previewMounts.wake = beatNow
	}
	// The merges and commits a beat left for later because their session's reclaim start had not ended.
	var reclaimDeferred reclaimDeferredOps
	// The sessions heartbeat answers named for this process to attach (attachSessionIds), which the claim loop takes.
	var attachments sessionAttachments
	// The owner's "Update Runner Now" (HeartbeatResponse.CheckSelfUpdate) runs the release check
	// below without waiting for its next tick. Buffered by one, like hbNow.
	checkSelfUpdateNow := make(chan struct{}, 1)
	// Whether the control plane said, on its last heartbeat answer, that it takes a claim scoped to
	// named sessions (HeartbeatResponse.DrainScopedClaims, drainClaimScope).
	var drainScopedClaims atomic.Bool
	// Heartbeat-delivered work may spawn git subprocesses that outlive the heartbeat
	// goroutine itself. Stop dispatching it as soon as drain begins; what is already running is
	// waited for, within the stop's budget (shutdownSequence), before this process exits or a
	// self-update replaces its image.
	// Counted as well as joined: a managed instance reports how much of it is running (managed_sleep.go).
	var heartbeatOps countedOps
	// The sign-in relay reclaims the slot an add-account attempt leaves empty; a slot one of this
	// runner's live sessions is stuck to is not one it may take away.
	login := &loginRelay{liveSessionIDs: pool.sessionIDs}
	// The account's other runners' sign-ins the owner finishes in this runner's browser (login_cloud_browser.go).
	cloudSignIns := newCloudSignIns(func() loginBrowser {
		if b := runnerBrowser(); b != nil {
			return b
		}
		return nil
	}, t.cloudBrowserSignInResult)
	install := &installRelay{}
	// What the stop waits for besides the sessions (shutdownSequence), and what a self-update waits
	// out first: the heartbeat's operations and an engine install.
	operationsInFlight := func() int { return heartbeatOps.inFlight() + install.inFlight() }
	// The heartbeat's operations are stopped when the stop's budget for them runs out
	// (shutdownSequence), not when the claim loop ends; what is handed back then is sent until the
	// stop's deadline. The cause says it was THIS runner stopping, which is a different fact from a
	// landing cancelled on the control plane's request (integrate.go's context causes).
	opsCtx, stopOps := context.WithCancelCause(context.Background())
	interruptOps := func() { stopOps(errIntegrationInterrupted) }
	defer interruptOps()
	handBackCtx, stopHandBacks := context.WithCancel(context.Background())
	defer stopHandBacks()
	var check selfUpdateChecker
	var updateGate *selfUpdateGate
	if selfUpdateEnabled() {
		updateGate = newSelfUpdateGate(availableSelfUpdate, pool, operationsInFlight, selfUpdateCheckInterval, selfUpdateDeferralLimit, selfUpdateQuietWindow)
		updateGate.lowHours = true
		gated := updateGate.take
		check = func(ctx context.Context, server string) (string, bool) {
			remote, ok := gated(ctx, server)
			// What the check found rides a beat now rather than up to half a minute from now: after
			// an Update Runner Now, somebody is watching for it.
			beatNow()
			return remote, ok
		}
	}
	if check != nil {
		go nudgeWhileDrainingForUpdate(monitorCtx, pool, selfUpdateDrainCheckInterval, checkSelfUpdateNow)
	}
	go func() {
		defer close(monitorDone)
		reason, remote := waitForRunLoopStop(monitorCtx, sig, cfg.ServerURL, selfUpdateCheckInterval, check, checkSelfUpdateNow)
		if reason == runLoopStopNone {
			return
		}
		if reason == runLoopStopUpdate {
			updateRequested.Store(true)
			// The cause tells each session's drain that this stop re-executes, so its jobs are handed
			// on rather than ended (handOffJobs) — and, for the owner's Update Now, that the turns in
			// flight are cut at once (stopDrainBudget).
			if updateGate != nil && updateGate.stopsForUpdateNow() {
				logln(fmt.Sprintf("orbit %s update now; stopping claims and interrupting the turns in flight", remote))
				stopLoop(errRunnerUpdateNow)
				return
			}
			logln(fmt.Sprintf("orbit %s update available and no turn in flight; stopping claims and draining sessions", remote))
			stopLoop(errRunnerSelfUpdate)
			return
		}
		loopCancel()
	}()
	defer func() {
		stopMonitor()
		signal.Stop(sig)
		<-monitorDone
		loopCancel()
	}()

	// Slash assets (commands/skills) discovered on this machine, surfaced to the web
	// composer's `/` autocomplete. A background scan refreshes the cache every ~5 min;
	// filesystem or control-plane latency must never delay runner liveness. Roots = the
	// user's ~/.claude (host-level) plus each agent's workDir, tagged with the agent's id
	// so the composer can scope the `/` menu to the session's agent (host-level assets
	// show for every agent).
	var runnerAgents runnerAgentList
	refreshRunnerAgents := func() { runnerAgents.refresh(t) }
	providerConfigured := runnerAgents.providerConfigured
	// The agents' workDirs again, for the shared-checkout health scan the heartbeat carries. Read
	// fresh each scan so an agent added after startup is covered without a restart.
	repoHealth := &repoHealthProbe{dirs: runnerAgents.repoDirs}
	go repoHealth.run(loopCtx)
	hostTools := &hostToolsProbe{}
	go hostTools.run(loopCtx)
	var assetMu sync.Mutex
	var hbCommands, hbSkills []SlashCommandInfo
	refreshHeartbeatAssets := func() {
		refreshRunnerAgents()
		commands, skills := slashAssetsForHeartbeat(runnerAgents.assetRoots())
		assetMu.Lock()
		hbCommands, hbSkills = commands, skills
		assetMu.Unlock()
	}
	// Which engines are installed and signed in here (started below). Made before the quota probes,
	// since they read by it while idle, and before the startup work below that spawns engine CLIs of its
	// own: that work waits for the first probe (awaitFirstEngineProbe).
	engineHealth := &engineHealthProbe{}
	firstProbe := engineHealth.probed()
	go func() {
		// After the first engine probe, as below: this spawns `claude`, and beside the probe that starts a second
		// CLI on a Cloud runner's two CPUs for what the probe alone does in a second.
		awaitFirstEngineProbe(loopCtx, firstProbe)
		// Publish the disk scan first — it's local and instant, so the first heartbeat carries
		// the machine's own commands/skills without waiting on a process spawn. The CLI's own
		// registry (built-ins, plugin skills, namespaced commands) is invisible to that scan and
		// is learned right after, then re-published; retried on each tick while it stays empty,
		// since engines install on demand and `claude` may not be on PATH yet.
		refreshHeartbeatAssets()
		if ensureClaudeSlashRegistry(loopCtx) {
			refreshHeartbeatAssets()
		}
		ticker := time.NewTicker(5 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-loopCtx.Done():
				return
			case <-ticker.C:
				ensureClaudeSlashRegistry(loopCtx)
				refreshHeartbeatAssets()
			}
		}
	}()

	// Sign-outs in flight, one per engine (default_sign_out.go).
	var signOuts accountSignOuts
	// Set as default for Claude Code (claude_account_swap_relay.go): once a swap has ended either way the
	// Claude engine is probed again and the runner beats at once, as after a removal, so the page shows
	// the exchanged accounts now.
	claudeSwaps := newClaudeAccountSwapRelay(pool, t.claudeAccountSwapResult, func() {
		engineHealth.refreshEngine(providerClaude)
		beatNow()
	})

	// Where Claude's connection to Anthropic comes out (claude_region.go): checked at the start and
	// on the engine probe's clock, on the owner's Check again, and by any Anthropic-bound Claude turn
	// whose last answer is a minute old. A flip to blocked is checked again a minute on, for as long
	// as this loop runs, and a second blocked answer stops the running Anthropic-bound Claude turns. It
	// starts from the decided answers kept on disk before this start, so a runner restarted on a blocked
	// verdict carries it over as one that kept running would, and says so once.
	stepBegan = time.Now()
	regionCheck := newClaudeRegionCheck(t, cfg.Name, claudeRegionStorePath())
	logln(regionCheck.kept)
	logStartupStep("reading the kept Claude region answers", stepBegan)
	regionCheck.lifetime = loopCtx
	claudeRegion.Store(regionCheck)
	defer claudeRegion.Store(nil)
	engineHealth.checkRegion = func() { regionCheck.check(loopCtx) }

	// Provider quota for this machine's logins, refreshed in the background so the
	// heartbeat attaches the latest snapshot without ever blocking on external calls.
	// Each probe refreshes quickly while active and slowly while an agent for that
	// provider exists or the engine is signed in here (idleUsage), so idle reset
	// windows do not leave stale UI gauges behind.
	activeProviderCount := func(provider string) int {
		return pool.providerCount(provider, true)
	}
	residentProviderCount := func(provider string) int { return pool.providerCount(provider, false) }
	// Claude keeps one snapshot per account too now: Default's — the login the runner's own
	// environment selects — and every added account's own.
	claudeUsage := newClaudeAccountUsage()
	claudeActive := func() int { return activeProviderCount(providerClaude) }
	claudeIdle := idleUsage(providerClaude, providerConfigured, engineHealth)
	go claudeUsage.run(loopCtx, claudeActive, claudeIdle)
	// Codex keeps one snapshot per account slot: Default's and every added slot's own, each with its
	// own reset block, and the reset steps read and consume through the probe of the slot they name.
	codexUsage := newCodexAccountUsage(t.leaseOwner)
	codexActive := func() int { return activeProviderCount(providerCodex) }
	codexIdle := idleUsage(providerCodex, providerConfigured, engineHealth)
	go codexUsage.run(loopCtx, codexActive, codexIdle)
	// Kimi Code keeps one snapshot per account as Claude does: Default's and every added account's own.
	kimiUsage := newKimiAccountUsage()
	kimiActive := func() int { return activeProviderCount(providerKimi) }
	kimiIdle := idleUsage(providerKimi, providerConfigured, engineHealth)
	go kimiUsage.run(loopCtx, kimiActive, kimiIdle)
	// Cursor CLI keeps one snapshot per account too, each read with that account's own sign-in, with the
	// usage limit its sessions met (cursor_usage.go).
	cursorUsage := newCursorAccountUsage()
	cursorActive := func() int { return activeProviderCount(providerCursor) }
	cursorIdle := idleUsage(providerCursor, providerConfigured, engineHealth)
	go cursorUsage.run(loopCtx, cursorActive, cursorIdle)

	// Runtime model catalogs and effective defaults, reported by the runtimes themselves. Catalogs
	// change rarely and are expensive to discover; defaults are cheap config reads that users may
	// change deliberately, so independent background refreshers update the two cached snapshots.
	var modelSnapshotMu sync.Mutex
	var hbModelCatalog *ModelCatalog
	var hbRuntimeDefaultModels map[string]string
	// Let the UI follow the runner's own CLIs (Codex `codex debug models`, Claude `claude -p
	// "/model"`, which auto-track new releases) instead of a hardcoded web/mobile list. Refreshed
	// hourly in the background: model lineups change rarely, and the Claude fetch spawns a
	// few `claude -p` processes, so there's no reason to run it often — which is also why the one
	// event that does change the lineup, an engine this runner just updated, refreshes it on the
	// spot instead (see refreshCatalogAfterEngineUpdate below).
	//
	// coalescingRefresh, because those two triggers now overlap by design: a pass that moves two
	// engines asks at 09:38:50 and again at 09:38:58, and a refresh takes tens of seconds to two
	// minutes. A request that arrives during one is served by one more run after it, so the second
	// engine's new models are in the list seconds later rather than at the next hourly tick.
	//
	// The engine probe (started below) is what tells a signed-out engine's empty list from a failure.
	//
	// catalogReading is held while the CLIs are read, for the stop to wait on: the cancelled loop context kills the CLI
	// being read, but first freezes its process tree (terminateProcessTree), and a runner that exited in between left it
	// stopped for good, holding every file it had open.
	var catalogReading sync.Mutex
	refreshModelCatalog := coalescingRefresh(func() {
		catalogReading.Lock()
		defer catalogReading.Unlock()
		catalog, signedOut := readModelCatalog(loopCtx, catalogRuntimes, engineHealth.signedOut, logln)
		modelSnapshotMu.Lock()
		hbModelCatalog = mergeModelCatalog(hbModelCatalog, catalog, signedOut)
		published := hbModelCatalog
		modelSnapshotMu.Unlock()
		// Same catalog the heartbeat reports, handed to the running sessions: it carries each
		// model's context window, which is the denominator they ship with every occupancy reading.
		publishModelCatalog(published)
	})
	// Signing in is the other thing that changes what the catalog should hold: a signed-out engine
	// can be empty in it, so the probe that finds it signed in — after a sign-in from the web or one
	// made in a terminal here — has the list re-read now, not at the next hourly tick.
	engineHealth.onSignIn = func() { go refreshModelCatalog() }
	// The engines the probe's first answer took from their stored sign-ins (probeEnginesFirst) ride a beat of their
	// own once asked in full, rather than the next tick half a minute on.
	engineHealth.onDeferredAnswer = beatNow
	// The third: an Antigravity account changing plans, which changes the list it may run. The
	// probe's /usage read every five minutes carries the plan in its bucket set (a free account has
	// its weekly bucket; a Pro one adds the 5-hour and third-party groups), so when that set is not
	// the last reading's the account changed plans — re-read now rather than up to an hour from now.
	engineHealth.onPlanChange = func() { go refreshModelCatalog() }
	// The other way the catalog goes stale: this runner installs a newer engine, whose point is
	// often a model the old CLI did not have. Every path that updates one ends in updateEngine, so
	// they all report a version that really moved — the periodic pass, the idle retry, and the Engines
	// panel's Update button (see updateEngines) — and the picker re-reads the CLI now instead of up
	// to an hour from now, which on 2026-09-24 left Opus 5.5 missing from a runner that had been
	// running 2.1.280 since 16:20Z.
	//
	// Off the reporter's own goroutine, and that is a precondition now rather than a courtesy: the
	// pass calls this between engines (see updateEngines), so it has to hand the refresh off and
	// return — a pass spawns a dozen CLIs and takes seconds, and the updater that just finished, a
	// loop that still has engines to walk or a relay with a person waiting on it, has nothing to
	// gain by waiting for it. Overlap is no longer a loss either: a request arriving during one is
	// served by one more run after it (see coalescingRefresh).
	refreshCatalogAfterEngineUpdate := func() { go refreshModelCatalog() }
	// Runtime defaults come from user-owned config/environment only, so refresh them more often
	// without paying the catalog's process-spawn cost. Probe errors remain visible in logs, while
	// mergeRuntimeDefaultModels applies the null/empty/last-good heartbeat semantics.
	refreshRuntimeDefaults := func() {
		results := probeRuntimeDefaultModels()
		for _, result := range results {
			if result.err != nil {
				logln(result.runtime, "default model refresh failed:", result.err)
			}
		}
		modelSnapshotMu.Lock()
		hbRuntimeDefaultModels = mergeRuntimeDefaultModels(hbRuntimeDefaultModels, results)
		modelSnapshotMu.Unlock()
	}
	go func() {
		awaitFirstEngineProbe(loopCtx, firstProbe)
		refreshModelCatalog()
		ticker := time.NewTicker(time.Duration(modelCatalogRefreshHeartbeatTicks) * heartbeatInterval)
		defer ticker.Stop()
		for {
			select {
			case <-loopCtx.Done():
				return
			case <-ticker.C:
				refreshModelCatalog()
			}
		}
	}()
	go func() {
		awaitFirstEngineProbe(loopCtx, firstProbe)
		refreshRuntimeDefaults()
		ticker := time.NewTicker(time.Duration(runtimeDefaultRefreshHeartbeatTicks) * heartbeatInterval)
		defer ticker.Stop()
		for {
			select {
			case <-loopCtx.Done():
				return
			case <-ticker.C:
				refreshRuntimeDefaults()
			}
		}
	}()

	// Keep the machine's coding-engine CLIs current: the runner execs whatever engine
	// binary is on PATH, and the control plane pins new model slugs a stale CLI rejects.
	// Every 30 min, best-effort, skips any engine with a live session its update could disturb (see
	// engineUpdateLoop). An engine whose version really moved re-reads the model catalog on
	// the spot — the CLI is what the list is made of, and its new release may be the reason
	// the update happened.
	go engineUpdateLoop(loopCtx, residentProviderCount, doctorProxyVars(cfg.ServerURL), refreshCatalogAfterEngineUpdate)

	// Engines are installed on demand rather than at register time; this is the consent
	// that was collected there (see ensureEngine).
	configureEngineInstall(cfg.AutoInstallEngines, doctorProxyVars(cfg.ServerURL))

	// Orbit's own ripgrep, last on every engine's PATH, under the same consent (managed_rg.go).
	go keepManagedRg(loopCtx, cfg.AutoInstallEngines, doctorProxyVars(cfg.ServerURL))

	// Which engine CLIs this machine has, and whether they're signed in — the Providers page's
	// "On your runners" section. Probed in the background: it spawns a couple of processes per
	// engine, so the heartbeat only ever reads the last completed snapshot.
	go engineHealth.run(loopCtx)

	telemetry := newHeartbeatTelemetryProbe(heartbeatTelemetryTimeout, nil)
	go telemetry.run(loopCtx)

	// Agent working-directory state for the web's config form, on the same cached, off-path
	// footing: the control plane names the directories in its heartbeat response, we stat them
	// in the background, and the answer rides the next heartbeat.
	agentDirs := newAgentDirProbe(agentDirProbeTimeout)
	go agentDirs.run(loopCtx)
	// The GitHub workspaces the control plane asks this runner to clone (clone_workdir.go). A clone that starts or
	// ends has its work directory probed again and is reported at once. Their credential, and the landing's in
	// such a checkout, is Orbit's when the machine's own cannot authenticate (github_credential.go).
	clones := newCloner(loopCtx, cfg.Name, func() {
		agentDirs.rescan()
		beatNow()
	})
	clones.progressed = beatNow
	// Condition probes (condition_probe.go): the heartbeat answer names them, each runs on its own interval, and
	// what they read rides the next beat.
	conditions := newConditionProber(loopCtx)
	var moves sessionMoves
	setOrbitGitCredentialSource(t.gitCredential)
	defer setOrbitGitCredentialSource(nil)

	// The root this machine reports as where it keeps checkouts. A fact of the account this
	// process runs as, so it is resolved once rather than on every beat.
	machineReposRoot := reposRoot()
	// The CPU reading is a difference between two beats: this one primes it, so the first beat has one.
	machineResources(nil, "")

	// Before the heartbeat, which is what claims work: a result an earlier process of this image ran
	// and could not deliver is offered to the control plane first, so a job this machine is holding a
	// finished answer for is settled rather than claimed and run again (integration_result_spool.go).
	stepBegan = time.Now()
	replaySpooledIntegrationResults(loopCtx, t)
	logStartupStep("offering spooled integration results", stepBegan)

	// A scratch worktree a process killed mid-landing left under the worktrees directory is
	// nobody's work; it goes before this process can claim a job. The ones builds before the move
	// staged beside their workspace are swept once the first heartbeat names the workspaces (the
	// beat function below), because only the control plane knows those directories.
	stepBegan = time.Now()
	sweepIntegrationScratch([]string{worktreesDir()}, nil)
	logStartupStep("sweeping leftover integration scratch checkouts", stepBegan)

	// Heartbeat every 30s, and first right after the reclaim below; honor server-requested cancellations.
	hbStop := make(chan struct{})
	hbDone := make(chan struct{})
	// A session that finds its engine signed out as it starts it says so (noteEngineSignedOut): the
	// probe confirms it and the next beat carries it at once. Coalesced, since every session started on
	// the same refused sign-in says the same thing.
	reprobeAfterSignOut := coalescingRefresh(func() {
		engineHealth.refresh()
		beatNow()
	})
	engineSignedOut := func() { go reprobeAfterSignOut() }
	// The control plane wakes this runner when a sign-in it is driving needs the next heartbeat now.
	go runWakeLoop(loopCtx, t.waitForWake, beatNow)
	engineSignedOutSeen.Store(&engineSignedOut)
	defer engineSignedOutSeen.Store(nil)
	// Codex rate-limit reset steps outlive the drain signal (a started step still reports), and are
	// stopped once the sessions have drained (shutdownSequence): the control plane hands a draining
	// process nothing, so nothing more can be delivered to it.
	resetCtx, stopResets := context.WithCancel(context.Background())
	defer stopResets()
	resetConsumer := newCodexResetConsumer(codexUsage)
	resetConsumer.wakeHeartbeat = beatNow
	resets := newCodexResetRelay(resetCtx, t, resetConsumer.execute, &heartbeatOps)
	// A managed instance's side of idle sleep (managed_sleep.go); unused by a self-managed runner.
	sleeper := newManagedSleep()
	defer func() { dedupe.Load().stop() }()
	// What the workload report says, the dedupe pass included (withDedupe).
	managedWorkload := func() ManagedWorkload {
		return withDedupe(managedWorkloadCounts(pool, &heartbeatOps, login, install), dedupe.Load())
	}
	// Closed once a managed instance's first heartbeat has been taken, or given up on
	// (managedStartupBeat); its claims wait for it.
	startupBeatDone := make(chan struct{})
	go func() {
		defer close(hbDone)
		ticker := time.NewTicker(heartbeatInterval)
		defer ticker.Stop()
		// Sessions whose "merge to main" / "commit" is in flight, so the at-least-once
		// heartbeat redelivery doesn't kick off the same operation twice before its result
		// is recorded.
		var mergeMu sync.Mutex
		mergingNow := map[string]bool{}
		committingNow := map[string]bool{}
		mergeOutcomes := map[manualWorktreeOperationKey]mergeOutcome{}
		mergesAnswered := answeredOperations{}
		commitOutcomes := map[manualWorktreeOperationKey]commitOutcome{}
		artifactNow := map[string]bool{}
		// Integration jobs this process has in flight. A claim is already exclusive in the control
		// plane, but the heartbeat that carries it is at-least-once: without this, a redelivery
		// after a slow claim would stage a second worktree for the same job.
		integratingNow := map[string]bool{}
		// Repository operations this process has in flight, for the same reason: the claim is exclusive
		// in the control plane, but a redelivered heartbeat must not start the same snapshot twice.
		repoOpsNow := map[string]bool{}
		// Whether the last beat was answered: what a managed instance's first beat is retried on.
		beatTaken := false
		// Whether the legacy half of the integration-scratch sweep has run (the beat function).
		legacyScratchSwept := false
		// The one browser-less sign-in this runner may have in flight — it writes the machine's
		// single credentials file, so it guards itself rather than keying off a request id.
		beat := func() {
			beatTaken = false
			// Draining for an update (drainForUpdate) is said too: the control plane then hands this
			// process no merge, commit, landing or repository operation to hold the update up.
			draining := loopCtx.Err() != nil || pool.isDrainingForUpdate()
			assetMu.Lock()
			cmds, skills := hbCommands, hbSkills
			assetMu.Unlock()
			modelSnapshotMu.Lock()
			modelCatalog := hbModelCatalog
			runtimeDefaultModels := hbRuntimeDefaultModels
			modelSnapshotMu.Unlock()
			sent := time.Now()
			var workload *ManagedWorkload
			if currentManagedInstance() != nil {
				report := managedBeatWorkload(sleeper, dedupe.Load(), managedWorkloadCounts(pool, &heartbeatOps, login, install), draining,
					func() bool { return !managedWorkloadCounts(pool, &heartbeatOps, login, install).idle() })
				workload = &report
			}
			probes := agentDirs.snapshot()
			resources := machineResources(probes, machineReposRoot)
			cloneReports, cloneSeq := clones.snapshot()
			storage.diskResources(&resources)
			conditionSamples := conditions.take()
			moveResults := moves.results()
			resp, supervisors, err := sendHeartbeatCycle(pool, telemetry, HeartbeatRequest{
				Status: "ONLINE", Version: version,
				LeaseOwner: t.leaseOwner, Draining: draining,
				Commands: cmds, Skills: skills,
				PlanUsage:            combinePlanUsage(claudeUsage.snapshot(), codexUsage.snapshot(), kimiUsage.snapshot(), cursorUsage.snapshot()),
				ModelCatalog:         modelCatalog,
				RuntimeDefaultModels: runtimeDefaultModels,
				Engines:              withCodexAccountFingerprints(engineHealth.snapshotNow(), codexUsage),
				AgentDirProbes:       probes,
				Resources:            &resources,
				Repos:                repoHealth.snapshotNow(),
				RunsAsRoot:           &runsAsRoot,
				HostTools:            hostTools.snapshotNow(),
				ReposRoot:            machineReposRoot,
				SelfUpdate:           selfUpdateReport(),
				ManagedWorkload:      workload,
				Browser:              runnerBrowser().Report(),
				CloneReports:         cloneReports,
				ConditionSamples:     conditionSamples,
				SessionMoveResults:   moveResults,
				PreviewMountRefusals: pool.previewMounts.refusals(),
			}, t.heartbeat)
			if err != nil {
				// Kept for the next beat (bounded per condition).
				conditions.requeue(conditionSamples)
				// No reconcile is coming from this beat; sessions do not wait on one (secretStore.waitReady).
				secrets.markReady()
				logln("heartbeat failed:", err)
				// A managed instance the control plane will never accept again (superseded, fenced,
				// its credential replaced) stops claiming and drains rather than beat on forever.
				if isManagedInstanceRevoked(err) {
					managedInstanceRevokedSeen.Store(true)
					logln("this managed runner instance is no longer authorized; stopping claims and draining sessions")
					loopCancel()
				}
				return
			}
			beatTaken = true
			// Whether the control plane takes a claim scoped to named sessions (drainClaimScope).
			drainScopedClaims.Store(resp.DrainScopedClaims)
			pool.setCapacityClaims(resp.CapacityClaims)
			// A person waits on a session queued here: the next free slot goes to a claim, not a queued SubAgent.
			pool.setPersonWaiting(resp.PersonWaiting)
			// Whether this runner reports a failed turn and the release separately (session_release.go): this answer's word.
			t.noteSessionReleaseOffer(resp)
			// Idle sleep: accept the manager's request while there is still nothing to do here, and stop
			// once the control plane confirms that acceptance — never on the request alone, which the
			// manager may still withdraw. A process already draining for another reason accepts nothing.
			if currentManagedInstance() != nil {
				stop, beat := sleeper.answer(resp.ManagedSleep, managedWorkload().idle() && loopCtx.Err() == nil)
				if beat {
					beatNow()
				}
				if stop {
					logln("the control plane confirmed this managed runner's sleep; stopping claims and draining before exit")
					loopCancel()
				}
			}
			// The Codex rate-limit reset step a claim holds for this process, if any. Its freshness
			// counts from when this heartbeat was sent, which is no later than the renewal of the
			// claim it carries. It never blocks, and a process that has begun draining since it sent
			// the heartbeat hands an unstarted claim back.
			resets.handle(resp.CodexRateLimitResetRequest, sent, loopCtx.Err() != nil)
			// Scan the directories this response named, ready for the next heartbeat. An older
			// control plane sends none, which parks the scanner rather than clearing what it
			// last found.
			// Clones: start what is newly listed, stop what is no longer. A draining process starts none.
			clones.reconcile(resp.CloneRequests, cloneSeq, !draining)
			// Condition probes: start what is newly listed, stop what is no longer.
			conditions.reconcile(resp.ConditionProbes)
			if resp.AgentDirs != nil {
				agentDirs.trigger(resp.AgentDirs)
				// Where an owner-request secret file may not go (secret_path.go).
				setSecretWorkspaceDirs(resp.AgentDirs)
				// The folders a guide workspace check may look at (guide_probe.go).
				setGuideWorkspaces(resp.AgentDirs)
			}
			// Owner-request secrets: fetch what is newly listed and remove what is not. Off this goroutine, which
			// the fetches must not hold up; one reconcile runs at a time, in the order the answers came.
			secretSync.post(resp.SecretGrants, resp.SecretGrantsRemoving)
			if !draining {
				moves.reconcile(loopCtx, pool, t.leaseOwner, resp.SessionMoveRequests, moveResults, &heartbeatOps, beatNow)
			}
			// Fork keep-alive refs no open task names any more (design §2.6). Only on a beat that states
			// both the open snapshots and the workspaces' directories, which is a full reconcile.
			forkRefs.post(resp.ForkSnapshotsOpen, resp.AgentDirs)
			syncRefs.post(t, resp.AgentDirs, time.Now())
			// The legacy half of the scratch sweep: builds before the move staged a job's
			// throwaway worktree beside its workspace, and only the control plane knows those
			// directories. Once, before this response's jobs are launched, the parent of every
			// named workspace is swept. A job already integrating here is left alone; at the
			// first answered beat there is none.
			if resp.AgentDirs != nil && !legacyScratchSwept {
				legacyScratchSwept = true
				roots := make([]string, 0, len(resp.AgentDirs))
				for _, target := range resp.AgentDirs {
					if target.WorkDir != "" {
						roots = append(roots, filepath.Dir(expandTilde(target.WorkDir)))
					}
				}
				sweepIntegrationScratch(roots, func(jobID string) bool {
					mergeMu.Lock()
					defer mergeMu.Unlock()
					return integratingNow[jobID]
				})
			}
			// Apply both limits together so a claim never sees a mix of two heartbeat answers.
			prev := pool.maxConcurrent()
			pool.applyConcurrency(resp.MaxConcurrent, resp.BurstConcurrent)
			if resp.MaxConcurrent > 0 && resp.MaxConcurrent != prev {
				logln(fmt.Sprintf("max-concurrent updated %d -> %d (from control plane)", prev, resp.MaxConcurrent))
			}
			// The machine's free-space floor. Absence REPLACES rather than preserves, unlike
			// max-concurrent: null is what a runner with no floor configured legitimately has,
			// so "no field" and "no floor" are the same answer and must not leave the sweep
			// gating on a number the owner has since cleared.
			var floorMb int64
			if resp.MinFreeDiskMb != nil {
				floorMb = int64(*resp.MinFreeDiskMb)
			}
			diskFloorMb.Store(floorMb)
			// The storage budget is replaced the same way: an answer without one means there is none.
			storage.budget.Store(resp.StorageBudget)
			// Process ownership loss first. A terminal row can appear in both lists;
			// marking its exact advertised epoch detaching before a durable cancel
			// makes that overlap take the no-finalize path.
			if !draining && loopCtx.Err() == nil {
				pool.previewMounts.reconcile(resp.PreviewMounts)
			}
			applyLeaseLoss(pool, supervisors, resp)
			// Before the cancel: a coordinator handing over may be heard of here before its inbox hands over the
			// end turn that says the same (session_keep_work.go). Only a session this process supervises.
			for _, id := range resp.KeepWorkSessionIDs {
				if _, ok := supervisors[id]; ok {
					markSessionKeepsWork(id)
				}
			}
			for _, id := range resp.CancelSessionIDs {
				if snapshot, ok := supervisors[id]; ok && snapshot.cancel != nil {
					snapshot.cancel()
				}
				pool.cancelStarting(id)
			}
			// Needed sessions this process does not supervise (session_attach.go): the claim loop attaches them, where
			// every reconciliation runs. A name not kept yet makes its claim gate due, so that loop comes round now,
			// not once a claim's wait for a hint has run out.
			if attachments.add(resp.AttachSessionIDs) && t.link != nil {
				t.link.gates.markClaim()
			}
			// Local SubAgents the owner asked to stop; anything not hosted locally falls through to remoteSubagents.
			var remoteStops []string
			for _, id := range resp.StopSubagentRunIDs {
				if !stopLocalSubagentForOwner(id) {
					remoteStops = append(remoteStops, id)
				}
			}
			// Remote SubAgents this runner is the target of: claimed while it takes work, stopped whenever asked.
			remoteSubagents.onHeartbeat(t, resp.RemoteSubagentRuns, remoteStops, draining, pool)
			// The owner's stop of single bg_run jobs, carried out as bg_kill does under its own reason.
			stopBackgroundJobsForOwner(resp.StopBackgroundJobs)
			if loopCtx.Err() != nil {
				// Drain began after the server claimed this cycle's git commands, so nothing
				// below will run them and this process image is about to be replaced. Hand
				// each one back rather than strand it under a dead epoch.
				startedLocally := func(key manualWorktreeOperationKey) bool {
					mergeMu.Lock()
					defer mergeMu.Unlock()
					if key.kind == "merge" {
						_, owed := mergeOutcomes[key]
						return mergingNow[key.sessionID] || owed
					}
					_, owed := commitOutcomes[key]
					return committingNow[key.sessionID] || owed
				}
				for _, r := range unstartedWorktreeCommands(resp, t.leaseOwner, startedLocally) {
					var err error
					if r.kind == "merge" {
						err = t.mergeResult(r.sessionID, MergeResultRequest{
							OperationID: r.operationID, LeaseOwner: r.leaseOwner, Status: "released",
						})
					} else {
						err = t.commitResult(r.sessionID, CommitResultRequest{
							OperationID: r.operationID, LeaseOwner: r.leaseOwner, Status: "released",
						})
					}
					if err != nil {
						logln("releasing claimed "+r.kind+" for", r.sessionID+":", err)
					}
				}
				// The same for a landing this answer claimed for this process (§2.2 J-T11).
				handBackUnstartedIntegrationJobs(resp.IntegrationJobs, t.leaseOwner, func(jobID string) bool {
					mergeMu.Lock()
					defer mergeMu.Unlock()
					return integratingNow[jobID]
				}, &heartbeatOps, func(job IntegrationJobCommand) { handBackIntegrationJob(handBackCtx, t, job) })
				return
			}
			// The platform's own git work: put a task's branch onto its project's integration
			// line (docs/project-integration-line-contract.md §2.4). Each job is already claimed
			// for THIS process in the control plane — the claim is the serialisation — so the map
			// below only guards against the heartbeat's at-least-once redelivery of one claim.
			// Its own goroutine for the reason the merges have one: a job runs the task's whole
			// acceptance command on the merged tree, which can take an hour, and the heartbeat
			// that keeps the reaper off this runner's sessions cannot wait for it.
			for _, job := range resp.IntegrationJobs {
				if job.LeaseOwner != "" && t.leaseOwner != "" && job.LeaseOwner != t.leaseOwner {
					logln("ignoring integration job claimed for another process:", job.JobID)
					continue
				}
				mergeMu.Lock()
				busy := integratingNow[job.JobID]
				if !busy {
					integratingNow[job.JobID] = true
				}
				mergeMu.Unlock()
				if busy {
					continue
				}
				heartbeatOps.Add(1)
				go func(job IntegrationJobCommand) {
					defer heartbeatOps.Done()
					defer func() {
						mergeMu.Lock()
						delete(integratingNow, job.JobID)
						mergeMu.Unlock()
					}()
					awaitStartupVolume(opsCtx, "integration job "+job.JobID)
					runIntegrationJobAndReport(opsCtx, handBackCtx, t, job)
				}(job)
			}
			// The wiki's repository operations (contracts/wiki.contract.json `repoOps`, design §7):
			// reading a checkout for a pipeline that runs on the server. Its own goroutine and the same
			// join as the integration jobs above, because a snapshot of a large repository is minutes of
			// git — and because none of this takes a session slot.
			for _, op := range resp.WikiRepoOps {
				if op.LeaseOwner != "" && t.leaseOwner != "" && op.LeaseOwner != t.leaseOwner {
					logln("ignoring repository operation claimed for another process:", op.ID)
					continue
				}
				mergeMu.Lock()
				busy := repoOpsNow[op.ID]
				if !busy {
					repoOpsNow[op.ID] = true
				}
				mergeMu.Unlock()
				if busy {
					continue
				}
				heartbeatOps.Add(1)
				go func(op WikiRepoOpCommand) {
					defer heartbeatOps.Done()
					defer func() {
						mergeMu.Lock()
						delete(repoOpsNow, op.ID)
						mergeMu.Unlock()
					}()
					awaitStartupVolume(loopCtx, "repository operation "+op.ID)
					runWikiRepoOpAndReport(loopCtx, t, op)
				}(op)
			}
			// Honor "merge to main" requests: merge each session's branch into main on
			// our local repo and report the outcome. Each runs once (guarded against the
			// heartbeat's at-least-once redelivery) in its own goroutine, so a slow merge
			// never stalls the heartbeat that keeps the reaper off our sessions.
			for _, m := range resp.MergeRequests {
				if !manualWorktreeCommandAllowed(m.OperationID, m.LeaseOwner, t.leaseOwner) {
					logln("ignoring unfenced merge command for", m.SessionID)
					continue
				}
				snapshot := supervisors[m.SessionID]
				if reclaimDeferred.deferForReclaim(pool, m.SessionID, "merge", snapshot, beatNow) {
					continue
				}
				answeredKey := manualWorktreeOperationKey{
					kind: "merge", sessionID: m.SessionID,
					operationID: m.OperationID, leaseOwner: m.LeaseOwner,
				}
				mergeMu.Lock()
				busy := mergingNow[m.SessionID] || mergesAnswered.answered(answeredKey)
				if !busy {
					mergingNow[m.SessionID] = true
				}
				mergeMu.Unlock()
				if busy {
					continue
				}
				heartbeatOps.Add(1)
				go func(req MergeCommand, advertised heartbeatSupervisorSnapshot) {
					defer heartbeatOps.Done()
					defer func() {
						mergeMu.Lock()
						delete(mergingNow, req.SessionID)
						mergeMu.Unlock()
					}()
					awaitStartupVolume(opsCtx, "the merge of session "+req.SessionID)
					key := manualWorktreeOperationKey{
						kind: "merge", sessionID: req.SessionID,
						operationID: req.OperationID, leaseOwner: req.LeaseOwner,
					}
					mergeMu.Lock()
					res, cached := mergeOutcomes[key]
					mergeMu.Unlock()
					if !cached {
						res = heartbeatMerge(pool, req, advertised, mergeToMain)
						if req.OperationID != "" {
							mergeMu.Lock()
							for old := range mergeOutcomes {
								if old.sessionID == req.SessionID && old != key {
									delete(mergeOutcomes, old)
								}
							}
							mergeOutcomes[key] = res
							mergeMu.Unlock()
						}
					}
					if err := t.mergeResult(req.SessionID, MergeResultRequest{
						OperationID: req.OperationID, LeaseOwner: req.LeaseOwner,
						Status: res.Status, MergedSha: res.MergedSha, SourceSha: res.SourceSha, Message: res.Message,
						Code: res.Code, Root: res.Root,
						TargetBranch: res.TargetBranch, TargetShaBefore: res.TargetShaBefore,
						RebaseBaseSha: res.RebaseBase, Conflicts: res.Conflicts,
						AlreadyMerged: res.AlreadyMerged,
						Recovery:      res.Recovery,
						PushedSha:     res.PushedSha,
						PushRefusal:   res.PushRefusal,
						LandVia:       res.LandVia,
						PushedAs:      res.PushedAs,
						BypassedRules: res.BypassedRules,
					}); err != nil {
						logln("merge-result POST failed for", req.SessionID+":", err)
						if !isRetryableTransportError(err) {
							mergeMu.Lock()
							delete(mergeOutcomes, key)
							mergeMu.Unlock()
						}
					} else {
						mergeMu.Lock()
						delete(mergeOutcomes, key)
						mergesAnswered.answer(key)
						mergeMu.Unlock()
					}
				}(m, snapshot)
			}
			// Honor "commit" requests: commit each live session's uncommitted worktree
			// changes onto its branch (guarded against redelivery, in its own goroutine).
			for _, c := range resp.CommitRequests {
				if !manualWorktreeCommandAllowed(c.OperationID, c.LeaseOwner, t.leaseOwner) {
					logln("ignoring unfenced commit command for", c.SessionID)
					continue
				}
				snapshot := supervisors[c.SessionID]
				if reclaimDeferred.deferForReclaim(pool, c.SessionID, "commit", snapshot, beatNow) {
					continue
				}
				mergeMu.Lock()
				busy := committingNow[c.SessionID]
				if !busy {
					committingNow[c.SessionID] = true
				}
				mergeMu.Unlock()
				if busy {
					continue
				}
				heartbeatOps.Add(1)
				go func(req CommitCommand, advertised heartbeatSupervisorSnapshot) {
					defer heartbeatOps.Done()
					defer func() {
						mergeMu.Lock()
						delete(committingNow, req.SessionID)
						mergeMu.Unlock()
					}()
					awaitStartupVolume(opsCtx, "the commit of session "+req.SessionID)
					key := manualWorktreeOperationKey{
						kind: "commit", sessionID: req.SessionID,
						operationID: req.OperationID, leaseOwner: req.LeaseOwner,
					}
					mergeMu.Lock()
					res, cached := commitOutcomes[key]
					mergeMu.Unlock()
					if !cached {
						res = heartbeatCommit(pool, req, advertised, commitWorktree)
						if req.OperationID != "" {
							mergeMu.Lock()
							for old := range commitOutcomes {
								if old.sessionID == req.SessionID && old != key {
									delete(commitOutcomes, old)
								}
							}
							commitOutcomes[key] = res
							mergeMu.Unlock()
						}
					}
					if err := t.commitResult(req.SessionID, CommitResultRequest{
						OperationID: req.OperationID, LeaseOwner: req.LeaseOwner,
						Status: res.Status, Message: res.Message, Summary: res.Summary,
						Code: res.Code, Root: res.Root,
					}); err != nil {
						logln("commit-result POST failed for", req.SessionID+":", err)
						if !isRetryableTransportError(err) {
							mergeMu.Lock()
							delete(commitOutcomes, key)
							mergeMu.Unlock()
						}
					} else {
						mergeMu.Lock()
						delete(commitOutcomes, key)
						mergeMu.Unlock()
					}
				}(c, snapshot)
			}
			for _, a := range resp.ArtifactRequests {
				mergeMu.Lock()
				busy := artifactNow[a.RequestID]
				if !busy {
					artifactNow[a.RequestID] = true
				}
				mergeMu.Unlock()
				if busy {
					continue
				}
				heartbeatOps.Add(1)
				go func(req ArtifactCommand) {
					defer heartbeatOps.Done()
					res := uploadLegacyArtifact(loopCtx, t, req)
					if err := t.artifactResult(req.SessionID, res); err != nil {
						logln("artifact-result POST failed for", req.SessionID+":", err)
					}
					mergeMu.Lock()
					delete(artifactNow, req.RequestID)
					mergeMu.Unlock()
				}(a)
			}
			// The owner's Check again (claude_region.go): checked at once, once per request. Off the
			// heartbeat goroutine, which must not wait on a proxy that does not answer.
			if rr := resp.RegionCheckRequest; rr != nil && regionCheck.takeCheckAgain(rr.RequestedAt) {
				go regionCheck.check(loopCtx)
			}
			// Drive the browser-less sign-in the user started from the web. Both actions are
			// idempotent: the server redelivers each one until a status report moves it on,
			// and the relay itself refuses to start a second CLI while one is running.
			if lr := resp.LoginRequest; lr != nil {
				report := func(res LoginResultRequest) {
					if err := t.loginResult(res); err != nil {
						logln("login-result POST failed:", err)
					}
					// A sign-in that just landed changes what the engine probe would say, and
					// the Providers page shouldn't keep calling this engine signed out for the
					// rest of the refresh interval — nor for the half minute until the next
					// heartbeat, under a card that already says this runner is ready. So
					// re-probe, and send what it found at once. Only this engine: it is the one
					// that changed, and asking every other CLI first kept the answer back for
					// seconds, longer on a loaded machine.
					if res.Status == loginDone {
						go func() {
							engineHealth.refreshEngine(loginFlowFor(lr.Engine).engine)
							beatNow()
						}()
					}
				}
				switch lr.Action {
				case "start":
					login.start(*lr, report)
				case "code":
					login.submitCode(*lr, report)
				case "cancel":
					login.cancelLogin(*lr)
				case "browser":
					go login.openInBrowser(loopCtx, *lr, runnerBrowser())
				}
			}
			// Install an engine CLI the user asked for from the web. Idempotent for the same
			// reason: the server redelivers until our first report moves it on, and the relay
			// refuses to start a second installer while one is running.
			if ir := resp.InstallRequest; ir != nil {
				report := func(res InstallResultRequest) {
					if err := t.installResult(res); err != nil {
						logln("install-result POST failed:", err)
					}
				}
				// The same slot also carries "update every engine now" (the engine loop's work,
				// on demand). Live sessions are visible from here, so unlike `orbit
				// engine-update` this one won't swap a binary mid-turn.
				if ir.Mode == "update" {
					install.startUpdate(residentProviderCount, doctorProxyVars(cfg.ServerURL), report, engineHealth.refresh, refreshCatalogAfterEngineUpdate)
				} else {
					install.start(ir.Engine, report, engineHealth, beatNow)
				}
			}
			// Re-read the runtime CLIs' model lists because someone asked from the UI. On its
			// own goroutine: a pass spawns several CLIs and can take seconds, and nothing here
			// waits for it — the refreshed catalog rides a later heartbeat. A request that lands
			// mid-pass is served by one more run once that one ends, rather than dropped.
			if resp.RefreshModelCatalog {
				logln("model catalog refresh requested by the control plane")
				go refreshModelCatalog()
			}
			// Check for a runner release now: the owner pressed Update Runner Now. Handed to the
			// monitor, which runs the periodic check through the same turn gate — a turn in flight
			// still defers the update, and the next beat reports waitingForIdle.
			if resp.CheckSelfUpdate {
				if check == nil {
					logln("runner update check requested by the control plane; self-update is off:", selfUpdateDisabledReason())
				} else {
					logln("runner update check requested by the control plane")
					// The owner's update waits for the turns in flight, not for the quiet window, and ends
					// a postponement.
					pool.askForUpdateNow()
					updateGate.endPostponement()
					select {
					case checkSelfUpdateNow <- struct{}{}:
					default:
					}
				}
			}
			// Other runners' sign-ins to finish in this runner's browser: the whole list, each beat that carries one.
			if list := resp.CloudBrowserSignIns; list != nil {
				cloudSignIns.apply(*list)
			}
			// The owner's Clear saved logins: stop the browser and delete its profile. On its own goroutine, since
			// stopping Chrome waits for it to exit; the beat it asks for right after reports profileClearedAt.
			if resp.ClearBrowserProfile {
				logln("clear saved logins requested by the control plane")
				go func() {
					if err := runnerBrowser().ClearProfile(); err != nil {
						logln("clear saved logins:", err)
					}
					beatNow()
				}()
			}
			// A session's browser_open: start the browser and open the page asked for, on its own goroutine like the
			// clear, since a Chrome just started takes a moment to answer; the beat it asks for reports it running.
			if resp.OpenBrowser != nil {
				go func(cmd BrowserOpenCommand) {
					handleBrowserOpen(context.Background(), runnerBrowser(), cmd)
					beatNow()
				}(*resp.OpenBrowser)
			}
			// The owner's Update Now: install the waiting release now, interrupting the turns in flight
			// (selfUpdateGate.updateNow). The check it asks for takes it.
			if resp.SelfUpdateNow {
				switch {
				case updateGate == nil:
					logln("runner update now requested by the control plane; self-update is off:", selfUpdateDisabledReason())
				case updateGate.updateNow():
					logln("runner update now requested by the control plane; interrupting the turns in flight")
					select {
					case checkSelfUpdateNow <- struct{}{}:
					default:
					}
				default:
					logln("runner update now requested by the control plane; already restarting")
				}
			}
			// The owner's Later: end the drain now and put the release off until the time named
			// (selfUpdateGate.postpone). A check at that time re-arms it under a fresh limit.
			if resp.PostponeSelfUpdateUntil != "" {
				until, err := time.Parse(time.RFC3339, resp.PostponeSelfUpdateUntil)
				switch {
				case err != nil:
					logln("runner update postpone requested by the control plane with an unreadable time:", resp.PostponeSelfUpdateUntil)
				case updateGate == nil:
					logln("runner update postpone requested by the control plane; self-update is off:", selfUpdateDisabledReason())
				case updateGate.postpone(until):
					time.AfterFunc(time.Until(until), func() {
						select {
						case checkSelfUpdateNow <- struct{}{}:
						default:
						}
					})
					beatNow()
				}
			}
			// Repair a shared checkout the user saw reported as wedged. Runs here, on the
			// heartbeat's own goroutine, because it's short and must not overlap the next one:
			// the request is redelivered until we report, and a second repair racing the first
			// would rescue the tree the first one already cleared. Only paths this runner's
			// agents actually work in are accepted — the control plane names the root, but the
			// machine decides what it will rewrite.
			// Not before the startup volume check has finished with the checkouts: the request is delivered again on
			// every beat until it is answered.
			if rc := resp.RepoCleanupRequest; rc != nil && rc.Root != "" && startupVolume.ready() {
				out := cleanupRepoRoot(rc.Root, func(root string) bool {
					for _, r := range scanRepoHealth(repoHealth.dirs()) {
						if r.Root == root {
							return true
						}
					}
					return false
				})
				syncManagedVolume("a checkout cleanup", expandTilde(rc.Root))
				if err := t.repoCleanupResult(RepoCleanupResultRequest{
					Root: rc.Root, Status: out.Status, State: out.State,
					RescueBranch: out.RescueBranch, Message: out.Message, Code: out.Code,
				}); err != nil {
					logln("repo-cleanup-result POST failed:", err)
				}
				repoHealth.refresh() // report the repaired state on the next heartbeat, not in a minute
			}
			// A requested reclaim runs beside the heartbeat under the same sweeper mutex as the schedule.
			worktreeReclaims.start(resp.WorktreeReclaimRequest, &heartbeatOps)
			// Main checkout reads and actions (main_checkout_actions.go). Each is handed out once
			// and runs on its own goroutine, so a Move of many files never holds the heartbeat up;
			// the checkout's lock serializes the ones on one checkout, and with merges into it.
			for _, mr := range resp.MainCheckoutRequests {
				go func(mr MainCheckoutRunnerRequest) {
					awaitStartupVolume(loopCtx, "a main checkout request")
					handleMainCheckoutRequest(t, mr, mainCheckoutDeps{
						owns:        func(root string) bool { return runnerOwnsCheckout(repoHealth.dirs(), root) },
						turnRunning: pool.turnRunning,
					})
					if mr.Op == "action" {
						repoHealth.refresh() // the bar shows the new state on the next heartbeat
					}
				}(mr)
			}
			// Remove an account slot the user asked to be rid of. Carried out here, on the
			// heartbeat's own goroutine, for the reason the repair above is: it is a directory
			// removal, and the request is redelivered until we report, so a second one racing the
			// first would only fight over a directory that is already going. A slot one of this
			// runner's live sessions is stuck to is refused inside — the session's thread lives in
			// that directory.
			//
			// Two fields carry the same request: `accountRemoveRequest` names the engine, and the
			// codex-named one is what a control plane older than accounts-per-engine sends. A
			// runner that answered a Claude request on the codex field would remove a path that
			// never existed and report "done".
			//
			// A sign-out (default_sign_out.go) rides on the engine-named field and runs off this
			// goroutine: it may wait on a `codex logout`, a Keychain dialog or an engine to stop.
			if rr := resp.AccountRemoveRequest; rr != nil && rr.Action == accountRemoveActionSignOut {
				signOuts.handle(*rr, &heartbeatOps, pool, login, t.accountRemoveResult, engineHealth.refreshEngine, beatNow)
			} else if rr := resp.AccountRemoveRequest; rr != nil {
				kind, ok := accountSlotKindFor(rr.Engine)
				if !ok {
					logln("account-remove: unknown engine", rr.Engine)
				} else {
					res := AccountRemoveResultRequest{Engine: rr.Engine, Account: rr.Account, Attempt: rr.Attempt, Status: "done"}
					if err := removeAccount(kind, claudeUsage, codexUsage, kimiUsage, cursorUsage, rr.Account, accountLiveDirsAfterColdCarry(kind, rr, pool)); err != nil {
						res.Status, res.Message, res.SessionIDs = "failed", firstLine(err.Error()), accountInUseSessions(err)
					} else {
						// Re-probe this engine and beat at once, so the account leaves the page's list
						// now rather than a heartbeat — or five minutes — later.
						go func() {
							engineHealth.refreshEngine(kind.engine)
							beatNow()
						}()
					}
					if err := t.accountRemoveResult(res); err != nil {
						logln("account-remove-result POST failed:", err)
					}
				}
			} else if rr := resp.CodexAccountRemoveRequest; rr != nil {
				res := AccountRemoveResultRequest{Engine: providerCodex, Account: rr.Account, Attempt: rr.Attempt, Status: "done"}
				if err := removeAccount(codexAccountKind, claudeUsage, codexUsage, kimiUsage, cursorUsage, rr.Account, accountLiveDirsAfterColdCarry(codexAccountKind, rr, pool)); err != nil {
					res.Status, res.Message, res.SessionIDs = "failed", firstLine(err.Error()), accountInUseSessions(err)
				} else {
					go func() {
						engineHealth.refreshEngine(providerCodex)
						beatNow()
					}()
				}
				if err := t.codexAccountRemoveResult(res); err != nil {
					logln("codex-account-remove-result POST failed:", err)
				}
			}
			// Make an added Claude account the Default. Never waited for here: the swap waits for the turns on
			// both folders off this goroutine, and each redelivery is answered with where it stands.
			if sr := resp.ClaudeAccountSwapRequest; sr != nil {
				claudeSwaps.handle(*sr)
			}
			// Report what Claude Code history sits under a directory someone is typing into the
			// new-workspace form. On its own goroutine: reading a directory's transcripts takes a
			// second or two and the heartbeat it arrived on must not wait for it — the answer
			// travels by its own POST rather than on the next beat. Delivered exactly once (the
			// control plane hands it over instead of redelivering), so there is no in-flight guard
			// to keep: someone who retypes the path asks again.
			if ch := resp.ClaudeHistoryRequest; ch != nil && ch.WorkDir != "" {
				heartbeatOps.Add(1)
				go func(workDir string) {
					defer heartbeatOps.Done()
					if err := t.claudeHistoryResult(scanClaudeHistory(workDir)); err != nil {
						logln("claude-history-result POST failed:", err)
					}
				}(ch.WorkDir)
			}
			// Say what is at a path someone is choosing as a machine's first workspace folder
			// (dir_probe.go), off this goroutine for the reason the history scan is.
			startDirProbe(resp.DirProbeRequest, &heartbeatOps, t.dirProbeResult)
			// Check the Cursor API keys somebody is waiting on (cursor_key_check.go), off this goroutine for
			// the reason the history scan is.
			startCursorKeyChecks(resp.CursorKeyChecks, &heartbeatOps, t.cursorKeyCheckResult)
			// Collect the checks someone asked for in the guide's panel (guide_probe.go), off this goroutine too.
			startGuideProbe(resp.GuideProbeRequest, &heartbeatOps, guideProbeSources{
				logLines:   guideLog.snapshot,
				engines:    engineHealth.snapshotNow,
				workspaces: knownGuideWorkspaces,
				look:       lookAtGuideWorkspace,
				names:      guideMachineNames,
			}, t.guideProbeResult)
		}
		// A managed instance beats before it claims anything: as soon as the engine probe has answered,
		// rather than at the first tick, so that the control plane sees it online, with its engines,
		// before its first claim. The ticker keeps its cadence from the start.
		if currentManagedInstance() != nil {
			probed := engineHealth.probed()
			waitStarted := time.Now()
			var timing startupBeatTiming
			timing.taken = managedStartupBeat(loopCtx, probed, managedStartupProbeWait, managedStartupBeatRetry, heartbeatInterval,
				func() bool {
					if timing.attempts == 0 {
						timing.waited = time.Since(waitStarted)
						select {
						case <-probed:
							timing.probed = true
						default:
						}
					}
					timing.attempts++
					sent := time.Now()
					beat()
					timing.lastRoundTrip = time.Since(sent)
					return beatTaken
				})
			timing.sinceStart = time.Since(runnerProcessStarted)
			logln(startupBeatLine(timing))
		}
		close(startupBeatDone)
		beatUntilStopped(hbStop, ticker.C, hbNow, beat)
	}()

	logln(fmt.Sprintf("runner %q online -> %s (max %d concurrent)", cfg.Name, cfg.ServerURL, cfg.MaxConcurrent))

	takeoverSession := func(job *ClaimedSession) (string, error) {
		return takeoverClaimedSession(loopCtx, t, job)
	}
	prepareTakeover := func(job *ClaimedSession) (func(), error) {
		return prepareLocalSupervisorTakeover(loopCtx, pool, job, t.leaseOwner)
	}

	// startSession creates a lightweight supervisor for a newly-known session, or
	// activates an existing warm/cold supervisor when a new turn claim arrives.
	// A supervisor that was silently engine-evicted remains registered cold; its
	// next claim wakes it without creating a duplicate supervisor.
	startSession := func(job *ClaimedSession, initiallyActive bool) {
		noteDocumentsDisabled(job.DocumentsDisabled)
		// Only a reclaim starts a session cold, and its row's config is the claim's to give (configOnClaim).
		job.configOnClaim = !initiallyActive
		// §6.3 steps 2–3, and the only place they can go: BEFORE anything is staged, before a
		// worktree exists and before an engine could be spawned. SR33 makes engine start a
		// conjunction — the SOURCE is PINNED *and* the checkout stands on that commit — so a run
		// that cannot reach the first half must not begin the second. A Legacy session returns from
		// here immediately without a single network call, and one that is already PINNED does too:
		// resume, reclaim and takeover READ the pin, they never resolve again (SR29).
		//
		// Bailing out leaves this session unstarted rather than started from somewhere else. That is
		// the entire point (§0): every failure on the old path degraded — to the shared checkout, to
		// `git init`, to whatever HEAD happened to be — and each degradation let an agent write
		// files against code nobody chose. Reporting the refusal so a person sees WHY belongs with
		// the rest of the fail-closed behaviour on the worktree task (34D2Ag9O0KnLGxLXifk39); what
		// may not wait for it is the refusal itself.
		if err := ensureSourcePinned(loopCtx, t, job); err != nil {
			logln("session", job.SessionID, "— not starting:", err)
			return
		}
		stageCredential := func() {
			// Keep the signed proof out of the provider environment. New MCP/CLI calls read
			// this private file for every operation, so a refreshed proof becomes visible
			// without respawning Claude/Codex. A storage failure safely disables discovery
			// for this process; the control plane remains the authorization boundary.
			if err := stageOrchestrationCredential(job); err != nil {
				logln("cannot stage orchestration credential for", job.SessionID+":", err)
				job.AllowOrchestration = false
			}
		}
		// The sweep runs beside this loop: it leaves this session's checkout alone from here until the supervisor is
		// registered or active, which is what it goes by after (checkout_hold.go).
		defer pool.holdCheckout(job.SessionID)()
		if initiallyActive {
			// A cold supervisor may stand on a checkout that is not on disk (setupSupervisorCheckout, or
			// the sweep took it since): it comes back before the supervisor wakes in it.
			restoreAbsentCheckout(pool, job)
			if err := job.checkoutContext().Err(); err != nil {
				logln("session", job.SessionID, "— checkout restore aborted:", err)
				return
			}
			if _, ok := pool.activatePrepared(job, stageCredential); ok {
				return // warm reuse, or wake a cold supervisor for transparent resume
			}
			// A lease-loss heartbeat can start detaching a cold supervisor in the
			// narrow interval after the claim's prepare step. Join its exact cleanup
			// before staging resources or registering the replacement epoch.
			endTakeover, err := prepareTakeover(job)
			if err != nil {
				logln("local supervisor activation barrier failed for", job.SessionID+":", err)
				loopCancel()
				return
			}
			// Held until this call returns — by then the replacement supervisor is registered,
			// or this session was not started at all and the fence has to come down.
			defer endTakeover()
			if _, ok := pool.activatePrepared(job, stageCredential); ok {
				return
			}
		}
		// No predecessor remains. Stage before registering/waking the new supervisor;
		// stale heartbeat responses are pointer-bound and cannot remove this credential.
		stageCredential()
		// Per-session git worktree isolation: when the agent's workDir is a git repo, run
		// claude in its own checkout on job.Branch instead of the shared dir. Falls back to
		// the shared dir (recording why on job.IsolationStatus) for non-git workDirs.
		// The branch this session merges into, so branchMergedInto's "already merged" check
		// judges the target the Merge button names rather than main (see mergeTargetBySession).
		rememberMergeTarget(job.SessionID, job.MergeTarget)
		var execDir string
		if job.HelpAsk != nil {
			// An Ask runs in no workspace and no repository: a scratch folder of help articles (help_ask.go).
			execDir = prepareHelpAskDir(cfg.ServerURL, job)
		} else if isDriveChat(job) {
			// A Drive chat works in the mounted drive, which is never made, checked out or probed here; its uploads
			// directory is made now, before any engine or job of it starts (drive_chat_cwd.go).
			execDir = prepareDriveChatDir(job, sessionExecDir(job.WorkDir))
		} else {
			execDir = pool.setupSupervisorCheckout(job, sessionExecDir(job.WorkDir), initiallyActive)
			if err := job.checkoutContext().Err(); err != nil {
				logln("session", job.SessionID, "— checkout setup aborted:", err)
				return
			}
			settleSessionCheckout(job, execDir)
			reportSessionCheckout(&runnerAgents, repoHealth, beatNow, job.AgentID, job.WorkDir)
		}
		if err := job.checkoutContext().Err(); err != nil {
			logln("session", job.SessionID, "— start aborted:", err)
			return
		}
		jobCtx, cancel := context.WithCancel(context.Background())
		s, added := pool.register(job, cancel, initiallyActive)
		if !added {
			cancel()
			if initiallyActive {
				pool.activate(job)
			}
			return
		}
		go func(j *ClaimedSession, dir string, live *liveSession, activeAtRegister bool) {
			// loopCtx doubles as the shutdown signal: cancelled on SIGTERM/SIGINT, it tells
			// the session to drain (finish its turn, then detach) rather than be killed.
			defer func() {
				if err := removeOrchestrationCredential(j.SessionID); err != nil {
					logln("cannot remove orchestration credential for", j.SessionID+":", err)
				}
				forgetMergeTarget(j.SessionID)
				pool.finish(live)
				// A session's end: what the work left in a managed runner's /tmp goes once nothing else runs.
				sweepManagedTmpWhenIdle(pool)
			}()

			// An OPEN reclaim can contain many idle sessions. Keep those supervisors
			// lightweight until their first real claim instead of starting one flush
			// ticker, background tailer, and transcript watcher per cold session.
			// Jobs adopted for the session across a self-update need their host now, not at its next claim.
			// What an earlier process left in the session's spool goes now too (link_events_idle.go).
			if !activeAtRegister && !pool.hasAdoptedJobs(j.SessionID) && !waitActiveSendingHeld(t, pool, live, j.SessionID, jobCtx, loopCtx) {
				if loopCtx.Err() != nil || jobCtx.Err() == nil {
					return
				}
				if pool.isDetaching(live) {
					// A cold supervisor of a released session ran no engine, but its checkout may hold what an earlier
					// process left there: that is committed too, as runInteractiveSession does for an active one.
					if pool.releasedOnDetach(live) {
						saveReleasedWorkLogged(j.SessionID, j.WT)
					}
					return
				}
				// A real cancel of a never-activated cold supervisor still needs the
				// normal worktree/server finalization below. Its cancelled context makes
				// runInteractiveSession take that path without spawning an engine.
			}
			// After a restart, not before the first heartbeat answer has given back the live owner-request
			// secrets: until then the scrubber does not know them (secretStore.waitReady). Bounded, so a control
			// plane that does not answer holds nothing up for long.
			secrets.waitReady(loopCtx, secretStartupWait)
			runInteractiveSession(t, j, jobCtx, loopCtx, dir, codexUsage.mergeCodexRateLimits, pool, live)
		}(job, execDir, s, initiallyActive)
	}

	// Rebuild supervisors for every open session before garbage-collecting old
	// checkouts. Only sessions that were RUNNING re-acquire an active-turn permit;
	// PENDING/AWAITING_INPUT/INTERRUPTED sessions remain registered cold until a
	// normal claim activates them.
	// Retried with backoff: on a joint restart the apiserver is often still down when
	// we come up, and a single failed attempt would orphan every resumable session for
	// the rest of this process — their queued turns then sit PENDING forever.
	// A RUNNING session a reclaim after the startup one hands back (the deferred retry, the late claim check, a failed
	// claim's reconciliation) takes its turn permit as the startup reclaim's do: once a slot and the memory reserve are
	// free (sessionPool.waitReclaimPermit). Those reclaims start their sessions one after another, so one at a time.
	admitReclaimed := func(pending reclaimedStart) {
		if pending.initiallyActive {
			pool.waitReclaimPermit(loopCtx, turnMemory)
		}
	}
	reclaimed := false
	// When a reclaim sets conflicted sessions aside, retry at this time so they do
	// not stay unsupervised; zero means nothing is waiting.
	var reclaimRetryAt time.Time
	// The sessions set aside, which the deferred retry reads again by id, and nothing else.
	setAside := map[string]bool{}
	retrySetAside := func(ids []string) {
		for _, id := range ids {
			setAside[id] = true
		}
		if len(ids) > 0 {
			reclaimRetryAt = time.Now().Add(reclaimRetryInterval)
		}
	}
	// A claim that commits after the request asking for it was given up on is RUNNING with no
	// supervisor: the process this one replaced may have stopped with a claim open, and a failed claim
	// of this process's own may still be committing. The reclaim each of those is followed by runs too
	// early to see it, so look once more when it has had time to land; zero means nothing is owed. On
	// 2026-10-03 a session claimed while this reclaim was still running read "Starting" for 15 minutes.
	lateClaimCheckAt := time.Now().Add(lateClaimWindow)
	// The startup reclaim's sessions start in the background once their takeovers have answered
	// (reclaimStarter); nil until then, and if the reclaim never answers. Only the sessions a supervisor is
	// needed for are read, and the ones only this process knows need one (reclaimNeededSessions): the
	// RUNNING and PENDING ones are taken over before the claim loop opens, the rest in the background. A
	// dormant session is not read at all; its claim takes it on. A control plane that does not read by need
	// gets today's read of the whole snapshot instead: the RUNNING and PENDING rows before the claim loop
	// opens, the idle rest read and taken over in the background (reclaimWaitedOnSessions,
	// reclaimStarter.expectRest), and every open session supervised, since such a control plane names
	// nothing to attach.
	var startupStarts *reclaimStarter
	// The last attach's sessions, started in the background too (startAttached); nil until there is one. The claim
	// loop's alone, which makes no other attach until these have ended.
	var attachStarts *reclaimStarter
	// startsEnded is the reconciliations' gate: a session still to be started has no supervisor in the pool, so a
	// reclaim made meanwhile would start it a second time.
	startsEnded := func() bool { return startupStarts.finished() && attachStarts.finished() }
	startAttachedSession := func(pending reclaimedStart) {
		// The runner is stopping: the next process takes the session over.
		if loopCtx.Err() != nil {
			return
		}
		pending.job.startCtx = loopCtx
		logln(fmt.Sprintf("attaching session %s — %s", pending.job.SessionID, pending.job.Title))
		startSession(pending.job, pending.initiallyActive)
	}
	// Not before the jobs the image before handed on are adopted, the leftover Antigravity sign-in copies removed and
	// the expired owner secrets gone (startStartupReads): every session start, claim and sweep comes after this reclaim.
	awaitStartupReads(loopCtx, startupReads, "the startup reclaim")
	reclaimBegan := time.Now()
	hostNeeded := sessionsNeedingAHost(pool, t)
	byNeed := true
	pendingStarts, idleReclaims, reclaimSetAside, reclaimErr := reclaimNeededSessions(loopCtx, t, pool.reclaimStates, prepareTakeover, hostNeeded)
	if errors.Is(reclaimErr, errReclaimUnfiltered) {
		byNeed = false
		logln("startup reclaim: the control plane does not read the reclaim by need (an answer had no scope echo, or rows it was not asked for); reading the whole snapshot and supervising every open session, as before")
		pendingStarts, idleReclaims, reclaimSetAside, reclaimErr = reclaimWaitedOnSessions(loopCtx, t, pool.reclaimStates, prepareTakeover)
	}
	reclaimSkipped := len(reclaimSetAside) > 0
	if reclaimErr != nil && loopCtx.Err() == nil {
		logln("reclaim permanently failed; stopping runner:", reclaimErr)
		loopCancel()
	} else if reclaimErr == nil {
		retrySetAside(reclaimSetAside)
		// Prune a crashed store's temporary file before any reclaimed provider can start and refresh its
		// credential, which would race cleanup against the temporary file a live refresh writes. The
		// credentials of sessions the reclaim no longer lists are pruned once every session it holds is
		// known: now, by need, and once the idle phase has read the rest of the snapshot otherwise
		// (onRestRead below).
		if err := pruneOrchestrationTemporaries(); err != nil {
			logln("credential cleanup failed:", err)
		}
		// Every waited-on session's takeover has answered and holds its fence; each start ends its own
		// (reclaimStarter). The rest of the snapshot is read in the background, and its sessions are
		// counted as being reclaimed from then on and taken over there. The claim loop and the first
		// heartbeat wait for none of it.
		answeredIn := time.Since(reclaimBegan)
		if byNeed {
			logln(fmt.Sprintf("startup reclaim: read by need in %s: %d session(s) to supervise, %d of them RUNNING or PENDING and taken over, %d to take over in the background; %d named by this runner for adopted jobs or held events; dormant sessions are left to their claims",
				answeredIn.Round(time.Millisecond), len(pendingStarts)+len(idleReclaims), len(pendingStarts), len(idleReclaims), len(hostNeeded)))
		}
		startupStarts = newReclaimStarter(pool, pendingStarts, idleReclaims, func(pending reclaimedStart) {
			logln(fmt.Sprintf("reclaiming session %s — %s", pending.job.SessionID, pending.job.Title))
			startSession(pending.job, pending.initiallyActive)
		})
		if byNeed {
			// Every session the reclaim holds is one of these: the credentials of every other session are a
			// dormant one's, whose claim stages it again (startSession), or crash leftovers. Pruned before
			// any session starts, so no start or live refresh has written one yet.
			held := make(map[string]bool, len(pendingStarts)+len(idleReclaims))
			for _, pending := range pendingStarts {
				held[pending.job.SessionID] = true
			}
			for _, job := range idleReclaims {
				held[job.SessionID] = true
			}
			if err := pruneOrchestrationCredentials(held); err != nil {
				logln("credential cleanup failed:", err)
			}
		} else {
			startupStarts.expectRest()
			// The credentials of every session the reclaim does not hold are crash leftovers. A start stages its
			// session's own, so none is pruned under a session being started: those are all held, and a claim's
			// start settles first (reclaimStarter.onRestRead). What a live refresh writes first is left alone.
			startupStarts.onRestRead = func(reclaimed map[string]bool) {
				for id := range pool.ids() {
					reclaimed[id] = true
				}
				if err := pruneOrchestrationCredentials(reclaimed); err != nil {
					logln("credential cleanup failed:", err)
				}
			}
		}
		startupStarts.takeover = func(job *ClaimedSession) (func(), string, error) {
			endTakeover, err := prepareTakeover(job)
			if err != nil {
				return nil, "", err
			}
			status, err := takeoverClaimedSession(loopCtx, t, job)
			if err != nil {
				endTakeover()
				return nil, "", err
			}
			return endTakeover, status, nil
		}
		// The idle phase takes its sessions over a chunk per request (takeoverClaimedSessions), each
		// prepared locally first as the single takeover above prepares one.
		startupStarts.batchSize = t.takeoverBatchSize
		startupStarts.takeoverMany = batchIdleTakeover(loopCtx, t, prepareTakeover)
		// A RUNNING session takes its turn permit as a claim does, one at a time: a free slot, and the memory reserve.
		startupStarts.admit = func() { pool.waitReclaimPermit(loopCtx, turnMemory) }
		startupStarts.onStarted = func(id string) { reclaimDeferred.started(id, beatNow) }
		startupStarts.run(reclaimStartWorkers, func() {
			idleHanded, idleTook, restTook := startupStarts.idlePhase()
			logln(startupReclaimFinishedLine(time.Since(reclaimBegan), len(pendingStarts), answeredIn, idleHanded, idleTook, restTook))
		})
		// The idle phase's refresh after a takeover conflict, and its read of the rest: the whole snapshot, or
		// by need, the rows of the sessions still waiting for their takeovers, by id.
		refreshIdle := func(ctx context.Context) ([]ReclaimSession, error) {
			return reclaimSnapshot(ctx, t)
		}
		if byNeed {
			refreshIdle = func(ctx context.Context) ([]ReclaimSession, error) {
				return reclaimRows(ctx, func(ctx context.Context) (*ReclaimResponse, error) {
					return readNamedOrWhole(ctx, t, startupStarts.awaitingIDs())
				})
			}
		}
		go func() {
			if err := startupStarts.takeOverIdle(loopCtx, refreshIdle); err != nil && loopCtx.Err() == nil {
				logln("reclaim of idle sessions permanently failed; stopping runner:", err)
				loopCancel()
			}
		}()
		reclaimed = true
	}

	// A self-managed runner's first heartbeat, now rather than at the first tick half a minute on: until
	// it lands, this machine reads offline with nothing reported, and someone may be watching it come up
	// (a machine just approved has never been heard from at all). Not before the reclaim above has
	// answered: a beat hands out work against the supervisors it advertises. It no longer waits for the
	// reclaimed sessions to be started (startupStarts), so it may hand out a merge or commit for one whose
	// supervisor does not exist yet. The snapshot flags such a session (heartbeatSupervisorSnapshot's
	// reclaiming), and the operation is left unanswered rather than refused by the session's takeover
	// fence. The control plane delivers it again on every beat until it has an outcome, and the beat
	// asked for when the session's start ends carries it to the supervisor that start made
	// (reclaimDeferredOps). Nothing is advertised as supervised before its supervisor exists. The engines
	// are a probe away, so what it finds gets a beat of its own. A managed instance has beaten already,
	// or is waiting for that probe to (managedStartupBeat).
	if currentManagedInstance() == nil {
		beatNow()
		go beatOnceProbed(loopCtx, engineHealth.probed(), beatNow)
	}

	// Reap orphan worktrees from a previous process — any checkout whose session we did
	// not just reclaim (a crash mid-finalize, or a cancelled session never resumed). The
	// branches are kept; only the stray checkout dirs are removed. Skipped unless the
	// reclaim above actually answered: without that list every live session looks like
	// an orphan and we would delete the checkouts we are about to resume. A session set
	// aside over a takeover conflict is not in the pool either, so its checkout would
	// look orphaned too — defer GC to a later clean start rather than remove it.
	//
	// This is now the FIRST sweep rather than the only one: the claim loop below repeats it on
	// worktreeGCInterval, sharing this same gate through the sweeper's `armed` flag.
	//
	// The reclaim's sessions are still being started in the background (startupStarts), and one not
	// started yet has no supervisor either: the claim loop arms the sweeper once they all have.
	worktreeGC := worktreeSweeper{interval: worktreeGCInterval, armed: reclaimed && !reclaimSkipped && startupStarts.finished()}
	worktreeGCForReclaim = &worktreeGC
	worktreeReclaimReady.Store(worktreeGC.armed)
	pool.setOnCheckoutIdle(worktreeGC.nudgeResumable)
	defer pool.setOnCheckoutIdle(nil)
	armOnceStarted := reclaimed && !reclaimSkipped && !worktreeGC.armed
	// From here on, a session checkout made under a storage budget is counted on it until the channel measures it, and
	// makes room for itself first, with this sweeper, when it would take the budget under its floor (checkoutRoom).
	sessionCheckoutRoom.Store(&checkoutRoom{storage: &storage,
		measure: func() worktreeGCPressure { return measureWorktreePressure(diskFloorMb.Load(), &storage) },
		sweep:   func(pressure worktreeGCPressure) { worktreeGC.makeRoom(t, pool, pressure) }})
	defer sessionCheckoutRoom.Store(nil)
	// The same answer says which sessions' adopted jobs no supervisor is coming for.
	if worktreeGC.armed {
		pool.endUnclaimedHostlessJobs()
	}
	sweepWorktrees := func() {
		now := time.Now()
		pressure := measureWorktreePressure(diskFloorMb.Load(), &storage)
		gcWorktrees(t, pool, pressure)
		gcRemoteSubagentConversations(now, pressure)
		worktreeGC.sweepResumable(t, pool, pressure, false)
		gcSubagentRuns(t, pool)
		gcUploads(t, pool.ids())
		gcEndedRuns(t, pool, now)
		gcClaudeAccountProjects(t, pool, now)
	}
	if worktreeGC.due(time.Now()) {
		gcUploads(t, pool.ids())
		worktreeGC.start(sweepWorktrees)
	}

	// A managed instance claims nothing before its first heartbeat (managedStartupBeat): the manager's
	// READY waits for one, and an instance that claimed first served turns while its mapping read
	// STARTING. A self-managed runner claims at once, as it always has.
	if currentManagedInstance() != nil {
		select {
		case <-startupBeatDone:
		case <-loopCtx.Done():
		}
	}

	// Consecutive claim failures at the transport, which is what the retry backoff below is paced by.
	claimFailures := 0
	// The request id claims go under over the runner link (linkRequestIDs): a claim that got no answer there goes again
	// under it, and the control plane answers it with the session it claimed, if it claimed one (task B2b). While one
	// waits for its answer nothing reconciles: a reclaim would start that session, and the answer would start it again.
	var claims linkRequestIDs
	retireAfter := cfg.supervisorRetireAfter()
	retireNeeded := supervisorNeededOutsidePool(t)
	retireCheckedAt := time.Now()
	retireSaid := ""
	for loopCtx.Err() == nil {
		// The startup reclaim's last start has ended: every session it took over now has its supervisor,
		// so the sweep, and the end of adopted jobs nobody is coming for, may run as they would have at
		// startup (worktreeSweeper's `armed`).
		if armOnceStarted && startupStarts.finished() {
			armOnceStarted = false
			if idleSetAside := startupStarts.setAside(); len(idleSetAside) > 0 {
				// The idle phase set sessions aside over takeover conflicts: as when the startup reclaim
				// sets one aside, the deferred retry takes them over, and arms the sweep once nothing is left.
				retrySetAside(idleSetAside)
			} else {
				worktreeGC.armed = true
				pool.endUnclaimedHostlessJobs()
				gcUploads(t, pool.ids())
				worktreeReclaimReady.Store(true)
			}
		}
		// Sessions set aside by an earlier reclaim have authoritative rows but no local
		// supervisor; their inbox is never polled until a takeover succeeds. Keep retrying
		// here — the server fails an abandoned worktree operation over after its staleness
		// window, at which point the takeover passes and the session re-attaches.
		//
		// Not while the startup reclaim's sessions are still starting: one not started yet is missing from
		// the pool, so this reclaim would take it over and start it a second time. So for the late check
		// below and the reconciliations after a failed claim, which wait for the late check meanwhile.
		//
		// It reads the sessions set aside, by id, and nothing else: the whole snapshot of a runner holding
		// 65,535 sessions held this loop for four minutes on 2026-11-29. From a control plane that does not
		// read by id, it takes them from the whole snapshot (readNamedOrWhole).
		if !reclaimRetryAt.IsZero() && time.Now().After(reclaimRetryAt) && !claims.kept() && startsEnded() {
			retryIDs := make([]string, 0, len(setAside))
			for id := range setAside {
				retryIDs = append(retryIDs, id)
			}
			sort.Strings(retryIDs)
			recovered, skipped, recoverErr := reclaimNamedSessions(loopCtx, t, pool.reclaimStates, prepareTakeover, retryIDs, true)
			if recoverErr != nil {
				if loopCtx.Err() == nil {
					logln("deferred reclaim retry failed; stopping runner:", recoverErr)
					loopCancel()
				}
				break
			}
			for _, pending := range recovered {
				logln(fmt.Sprintf("reclaiming session %s — %s", pending.job.SessionID, pending.job.Title))
				admitReclaimed(pending)
				startSession(pending.job, pending.initiallyActive)
				pending.endTakeover()
			}
			reclaimRetryAt = time.Time{}
			setAside = map[string]bool{}
			retrySetAside(skipped)
			// A reclaim that finally answered with nothing set aside is the gate the startup
			// sweep failed: every session the reclaims took on now has a local supervisor, so an
			// orphan checkout can be told apart from one about to resume. Never disarmed again — a
			// later partial retry cannot take those supervisors back out of the pool.
			if len(skipped) == 0 {
				worktreeGC.armed = true
				pool.endUnclaimedHostlessJobs()
				worktreeReclaimReady.Store(true)
			}
		}
		// It reads the RUNNING rows alone, which a late claim is (reclaimClaimedSessions): a page, where the whole
		// snapshot of 65,535 idle sessions held the claim loop for four minutes on 2026-11-29.
		if !lateClaimCheckAt.IsZero() && time.Now().After(lateClaimCheckAt) && !claims.kept() && startsEnded() {
			lateClaimCheckAt = time.Time{}
			checkBegan := time.Now()
			recovered, skipped, recoverErr := reclaimClaimedSessions(loopCtx, t, pool.reclaimStates, prepareTakeover)
			if recoverErr != nil {
				if loopCtx.Err() == nil {
					logln("late claim reconciliation failed; stopping runner:", recoverErr)
					loopCancel()
				}
				break
			}
			logln(fmt.Sprintf("late claim check: %d session(s) to start, read and taken over in %s",
				len(recovered), time.Since(checkBegan).Round(time.Millisecond)))
			retrySetAside(skipped)
			for _, pending := range recovered {
				logln(fmt.Sprintf("reclaiming session %s — %s (late claim check)", pending.job.SessionID, pending.job.Title))
				admitReclaimed(pending)
				startSession(pending.job, pending.initiallyActive)
				pending.endTakeover()
			}
		}
		// The sessions heartbeat answers named to attach (attachSessionIds, session_attach.go): needed, and not
		// supervised here when their beat went out. Under the gates the reconciliations above wait for, so that
		// neither a startup start still to come nor a claim whose answer is still owed is started a second time.
		// Their rows are read by id and taken over by reclaimSessions' rules, which pass over a session a claim
		// has started meanwhile, and one held idle here unless its row is RUNNING; one attached here and claimed
		// later is the supervisor its claim wakes (startSession). A read that fails, or a control plane that does
		// not read by id, leaves them to the next full reconcile, which names them again.
		if attachments.waiting() && !claims.kept() && startsEnded() {
			attachIDs := attachments.take()
			attachBegan := time.Now()
			recovered, skipped, attachErr := reclaimNamedSessions(loopCtx, t, pool.reclaimStates, prepareTakeover, attachIDs, false)
			if attachErr != nil && loopCtx.Err() != nil {
				break
			}
			if attachErr != nil {
				logln(fmt.Sprintf("attach of %d session(s) the control plane named failed: %v; the next heartbeat names them again", len(attachIDs), attachErr))
			} else {
				logln(fmt.Sprintf("attach: %d session(s) named, %d to start, read and taken over in %s",
					len(attachIDs), len(recovered), time.Since(attachBegan).Round(time.Millisecond)))
			}
			retrySetAside(skipped)
			if len(recovered) > 0 {
				// Not on this loop: each start may make a checkout, and no claim waits for that.
				attachStarts = startAttached(pool, recovered, startAttachedSession,
					func() { pool.waitReclaimPermit(loopCtx, turnMemory) },
					func(id string) { reclaimDeferred.started(id, beatNow) },
					func() {
						logln(fmt.Sprintf("attach finished: %d session(s) in %s", len(recovered), time.Since(attachBegan).Round(time.Millisecond)))
						// The beat that names them supervised carries what they were attached for: now, not a tick away.
						beatNow()
					})
			}
		}
		// Supervisors cold for supervisorRetireAfter with nothing needing them retire (session_retire.go), here on the
		// claim loop, between claims, and under the gates the reconciliations above wait for: no claim's answer is
		// owed, and no startup start is still to come.
		if !claims.kept() && startsEnded() && time.Since(retireCheckedAt) >= supervisorRetireCheckInterval {
			retireCheckedAt = time.Now()
			sweep := pool.retireCold(retireAfter, retireNeeded)
			if len(sweep.retired) > 0 {
				logln(fmt.Sprintf("retired %d supervisor(s) cold for %s with nothing needing them; their next message is a claim: %s",
					len(sweep.retired), retireAfter, strings.Join(sweep.retired, ", ")))
			}
			// What the supervised set holds, said when it changes: the steady count, and what keeps each one.
			if said := sweep.String(); said != retireSaid {
				retireSaid = said
				logln("supervisors: " + said)
			}
		}
		// Re-sweep leftover checkouts on the way round the loop. Finalization no longer removes
		// any checkout, so this is where every reclamation happens — including of a checkout
		// finalization could not remove at all, which is how a lease loss stops leaking one until
		// the next restart. Ahead of the saturation check below on purpose: a machine running flat
		// out is exactly when its disk gets tight. Only started here: it runs beside the loop, so
		// that no claim waits for a slow disk to give up another session's checkout.
		if worktreeGC.due(time.Now()) {
			worktreeGC.start(sweepWorktrees)
		}
		// Saturation, counted against everything this machine is doing rather than
		// against turn permits alone: a parked session whose runner-hosted build is
		// still going holds no permit and no engine, and claiming another session on
		// top of it is how a host with a global-OOM history ends up running three
		// builds it never counted. When only burst room is left, a server claim
		// needs the Run now flag to acquire a turn permit here.
		//
		// Draining for an update, the pool admits nothing, with one exception (drainClaimScope): a session
		// whose engine is running a turn here and whose queued message moved its row to PENDING.
		//
		// And no claim while memory has no room for one more turn (turnMemoryReserveBytes): the session waits queued.
		if !turnMemory.admits() {
			select {
			case <-loopCtx.Done():
			case <-time.After(500 * time.Millisecond):
			}
			continue
		}
		var scope []string
		if !pool.canClaim() {
			if scope = drainClaimScope(pool, drainScopedClaims.Load()); len(scope) == 0 {
				select {
				case <-loopCtx.Done():
				case <-time.After(500 * time.Millisecond):
				}
				continue
			}
		}
		pool.setClaimInFlight(true)
		// The person hold this claim is asked under: its answer ends that hold, and no later one (claimAnswered).
		personHold := pool.personHold()
		job, err := t.claimSession(loopCtx, &claims, scope...)
		pool.setClaimInFlight(claims.kept())
		if err != nil {
			// A claim that failed takes no slot for anyone: the SubAgents are not kept waiting through an outage.
			pool.claimAnswered(personHold)
			if loopCtx.Err() != nil {
				break
			}
			logln("claim failed:", err)
			if isManagedInstanceRevoked(err) {
				managedInstanceRevokedSeen.Store(true)
			}
			if !isRetryableTransportError(err) {
				logln("claim failure is permanent; stopping runner")
				loopCancel()
				break
			}
			if claims.kept() {
				// No answer over the link: the claim goes again under its request id, and its answer is the session
				// it claimed, if it claimed one. The reconciliation it owes is the late check's, once it is answered.
				lateClaimCheckAt = time.Now()
			} else if !startsEnded() {
				// The reconciliation would start the startup reclaim's unstarted sessions again; the late
				// check runs it once they have all started, and no sooner than the failed request's claim
				// may still commit (lateClaimWindow), so one check covers both.
				lateClaimCheckAt = time.Now().Add(lateClaimWindow)
			} else {
				// The claim transaction may have committed before its response was lost.
				// Reclaim the runner's RUNNING rows and attach any authoritative one
				// missing from the local pool before issuing another claim.
				recovered, skipped, recoverErr := reclaimClaimedSessions(loopCtx, t, pool.reclaimStates, prepareTakeover)
				if recoverErr != nil {
					if loopCtx.Err() == nil {
						logln("ambiguous claim reconciliation failed; stopping runner:", recoverErr)
						loopCancel()
					}
					break
				}
				retrySetAside(skipped)
				for _, pending := range recovered {
					logln(fmt.Sprintf("recovering ambiguously claimed session %s — %s", pending.job.SessionID, pending.job.Title))
					admitReclaimed(pending)
					startSession(pending.job, pending.initiallyActive)
					pending.endTakeover()
				}
				// The failed request's claim may still be committing (lateClaimWindow).
				lateClaimCheckAt = time.Now().Add(lateClaimWindow)
			}
			// Back off before trying again. Retrying a broken claim immediately turns one bad request
			// into a storm, and it is worse here than anywhere else: every attempt above also runs
			// the reclaim reconciliation, so each failed claim costs two requests against a link
			// that is already failing. On 2026-09-21, while the edge in front of the control plane
			// flapped, this loop produced bursts of hundreds of `claim failed` + `inbox poll failed`
			// lines an hour, none of it the control plane's doing. Capped, so a long outage is a
			// handful of attempts a minute while a recovery is still noticed within the cap.
			claimFailures++
			if !claimRetryWait(loopCtx, claimFailures) {
				break
			}
			continue
		}
		// The control plane answered — with work or without — so the link is healthy and the next
		// failure starts its wait over.
		claimFailures = 0
		if job == nil {
			// Nobody this runner can take is waiting after all: the slot kept for a person goes back to the SubAgents.
			pool.claimAnswered(personHold)
			if len(scope) > 0 {
				// A drain-scoped claim that found nothing: the queue may hold other sessions for this runner,
				// which it is not taking, so it waits as a pool with no capacity does rather than ask again at once.
				select {
				case <-loopCtx.Done():
				case <-time.After(500 * time.Millisecond):
				}
			}
			continue
		}
		// A session the startup reclaim has not started yet starts first, or its start is waited for:
		// the claim then meets the supervisor the reclaim made, and never makes a second one.
		// An idle session the startup reclaim had not taken over when this claim was answered is taken over
		// by settle, or by the idle phase meanwhile: the claim still names the owner that takeover replaced,
		// and takes the session over from this process instead.
		if replaced, tookOver := startupStarts.settle(job.SessionID); tookOver && strings.EqualFold(job.LeaseOwner, replaced) {
			job.LeaseOwner = t.leaseOwner
		}
		// Likewise a session the last attach has not started yet.
		attachStarts.settle(job.SessionID)
		// A successful claim response can narrowly win the race with loopCtx
		// cancellation. Register it rather than orphaning an already-claimed session;
		// startSession observes the cancelled shutdown context and detaches without
		// activating a lease generation or spawning an engine.
		if loopCtx.Err() != nil {
			startSession(job, true)
			continue
		}
		endTakeover, prepareErr := prepareTakeover(job)
		if prepareErr != nil {
			logln("local supervisor takeover drain failed for", job.SessionID+":", prepareErr)
			loopCancel()
			break
		}
		status, err := takeoverSession(job)
		if err != nil {
			if loopCtx.Err() != nil {
				startSession(job, true)
				endTakeover()
				continue
			}
			endTakeover()
			logln("claim lease takeover failed for", job.SessionID+":", err)
			if !isRetryableTransportError(err) && !isTransportHTTPStatus(err, 409) && !isTransportHTTPStatus(err, 403) {
				logln("lease takeover failure is permanent; stopping runner")
				loopCancel()
				break
			}
			if !startsEnded() {
				// As after a failed claim: the late check reconciles once the startup starts have ended.
				lateClaimCheckAt = time.Now()
				continue
			}
			recovered, skipped, recoverErr := reclaimClaimedSessions(loopCtx, t, pool.reclaimStates, prepareTakeover)
			if recoverErr != nil {
				if loopCtx.Err() == nil {
					logln("claim lease reconciliation failed for", job.SessionID+":", recoverErr)
					loopCancel()
				}
				break
			}
			retrySetAside(skipped)
			for _, pending := range recovered {
				admitReclaimed(pending)
				startSession(pending.job, pending.initiallyActive)
				pending.endTakeover()
			}
			continue
		}
		// The takeover answered without an error: this process holds the lease.
		// Warm/cold supervisors whose checkout is already on disk activate synchronously in microseconds;
		// creating or restoring a checkout runs on its own goroutine so one slow clone never blocks the
		// claim loop (and can be cancelled mid-clone if the session is cancelled or loses its lease).
		if reclaimStatusOpen(status, true) {
			initiallyActive := reclaimInitiallyActive(status)
			if pool.canStartSynchronously(job.SessionID) {
				startSession(job, initiallyActive)
				endTakeover()
				// The claimed session holds its slot now (or never needed one): the hold has done its work.
				pool.claimAnswered(personHold)
			} else {
				startCtx, startCancel := context.WithCancel(loopCtx)
				job.startCtx = startCtx
				finishStarting := pool.beginStarting(job.SessionID, initiallyActive, startCancel)
				pool.claimAnswered(personHold)
				go func(j *ClaimedSession, active bool, finish, end func(), cancel context.CancelFunc) {
					defer cancel()
					defer end()
					defer finish()
					startSession(j, active)
				}(job, initiallyActive, finishStarting, endTakeover, startCancel)
			}
		} else {
			endTakeover()
			// The claimed session holds its slot now (or never needed one): the hold has done its work.
			pool.claimAnswered(personHold)
		}
	}

	// The sweep stops after the checkout it is on, which is waited for below: killed halfway, that would be left half
	// there under its session's name.
	pool.stopSweeping()
	endHandedOn := func() { pool.endHostlessJobs(bgRunnerShutdownReason) }
	// Keep the heartbeat goroutine alive through the drain: the server's reaper force-fails
	// any live session whose runner has been silent >90s, so going quiet while we finish an
	// in-flight turn would get the very session we're trying to preserve marked FAILED.
	// Cover provider drain, both release backstops, the final event flush, and a racing
	// terminal finalization — and the heartbeat's own operations, which keep it beating too
	// until they are done or stopped (shutdownSequence). The service manager's stop limit
	// remains above this whole envelope (THE BUDGETS, shutdown_drain.go).
	stop := runnerStop{
		phases:     beginRunnerStop(),
		waitStarts: func() { startupStarts.wait(); attachStarts.wait() },
		// The remote SubAgents this process hosts end with it, reported INTERRUPTED; beside the sessions' drain, which
		// keeps the heartbeat beating meanwhile. One not reported in time is reported by the next start.
		stopRemoteSubagents: func() { go remoteSubagents.stopAll(subagentStopRunnerStopped) },
		sessions:            pool.count,
		operations:          operationsInFlight,
		// A reset step still waiting on a receipt gives up once the sessions have drained rather than
		// holding the stop: this process is handed nothing more, and its claim goes to the successor
		// under the same key.
		stopResets: stopResets,
		interrupt:  interruptOps,
		stopHeartbeat: func() bool {
			close(hbStop)
			select {
			case <-hbDone:
				return true
			case <-time.After(shutdownLastBeatWait):
				logln("the last heartbeat did not finish within", shutdownLastBeatWait, "; stopping without waiting for it")
				return false
			}
		},
		stopHandBacks: stopHandBacks,
		sweep:         worktreeGC.waitUntil,
		joins: []stopJoin{
			{"preview mounts", pool.previewMounts.stop},
			{"session telemetry", telemetry.wait},
			{"agent directories", agentDirs.wait},
			{"sign-ins", login.stop},
			{"model catalog", func() {
				catalogReading.Lock()
				defer catalogReading.Unlock()
			}},
		},
		stopInstall: func() {
			install.stop()
			heartbeatOps.Wait()
		},
		stopSignals: func() { signal.Stop(sig) },
		restart: func(drainTimedOut bool) bool {
			return restartForUpdate(updateRequested.Load(), drainTimedOut, sig)
		},
		endHandedOn: endHandedOn,
		closeLink:   stopLink,
	}
	if mayAdoptJobs {
		stop.awaitAdoption = func(ctx context.Context) { awaitStartupReads(ctx, startupReads, "the stop") }
	}
	return stop.run(), endHandedOn
}

func uploadLegacyArtifact(ctx context.Context, t *Transport, req ArtifactCommand) ArtifactResultRequest {
	out := ArtifactResultRequest{RequestID: req.RequestID}
	if req.RequestID == "" || req.SessionID == "" || req.Path == "" {
		out.Status = "error"
		out.Message = "invalid artifact request"
		return out
	}
	if req.Source == "worktree" {
		return uploadWorktreeArtifact(ctx, t, req)
	}
	if req.Source != "" {
		out.Status = "error"
		out.Message = "unsupported artifact source"
		return out
	}
	clean := filepath.Clean(req.Path)
	file, _, err := newLocalFileScope(artifactRequestRoots(req.SessionID)).open(clean)
	if err != nil {
		out.Status = "missing"
		out.Message = "artifact is outside the session's own directories or missing"
		return out
	}
	defer file.Close()
	id, err := t.uploadSessionAttachmentFile(ctx, req.SessionID, file, attachmentMimeOf(file, clean), filepath.Base(clean))
	if err != nil {
		out.Status = "error"
		out.Message = err.Error()
		return out
	}
	out.Status = "uploaded"
	out.AttachmentID = id
	return out
}

// artifactRequestRoots are the directories a control-plane artifact request may read from, and
// they are the whole boundary: a file is only ever read because a session's own transcript named
// it AND it lives in one of these.
//
// The uploads dir is where this started — the scratch a legacy session wrote into. The checkout is
// the one that matters now: an agent writes its mocks inside the session's worktree, and a client
// that runs into such a path (a reply from before the runner uploaded them, reply_attachments.go)
// asks for it by that path. Every spelling of the id is offered because the worktree is created
// under whichever one the claim carried (setupWorktree), while the request names the session the
// way the control plane stores it — and the path in the middle came from the agent, i.e. from the
// checkout's own name.
func artifactRequestRoots(sessionID string) []string {
	roots := []string{uploadsDir(sessionID)}
	seen := map[string]bool{}
	for _, id := range []string{sessionID, decodeSessionID(sessionID), publicID(sessionID)} {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		roots = append(roots, filepath.Join(machineHome(), "worktrees", id))
	}
	return roots
}

func logln(args ...interface{}) {
	stamp := nowISO()
	fmt.Print("[orbit-runner ", stamp, "] ")
	fmt.Println(args...)
	// The newest lines, for the guide's log check (guide_probe.go), which reads them from here and opens no file.
	guideLog.add(stamp + " " + strings.TrimSuffix(fmt.Sprintln(args...), "\n"))
}

func nowISO() string {
	return time.Now().UTC().Format("2006-01-02T15:04:05.000Z07:00")
}

// applyLeaseLoss detaches, without finalizing, the supervisor of every session a heartbeat answer says this process
// no longer holds the lease of: each exact epoch the beat advertised (supervisors), so a delayed answer cannot detach
// a replacement. A session the answer also names released (releasedSessionIds, session-released-v1) was released by
// the control plane for a replacement run rather than taken over by a newer process: its supervisor is detached for
// release, and WIP-commits its checkout onto its branch before it returns. Every other lease loss is a takeover, which
// commits nothing. A released id the answer does not also name lost is still a lease this process no longer holds.
func applyLeaseLoss(pool *sessionPool, supervisors map[string]heartbeatSupervisorSnapshot, resp *HeartbeatResponse) {
	released := make(map[string]bool, len(resp.ReleasedSessionIDs))
	for _, id := range resp.ReleasedSessionIDs {
		if released[id] {
			continue
		}
		released[id] = true
		pool.cancelStarting(id)
		if snapshot, ok := supervisors[id]; ok {
			if _, detached := pool.detachExpectedForRelease(snapshot.supervisor); detached {
				logln("detaching supervisor after its session was released for a replacement run:", id)
			}
		}
	}
	for _, id := range resp.LeaseLostSessionIDs {
		if released[id] {
			continue
		}
		pool.cancelStarting(id)
		if snapshot, ok := supervisors[id]; ok {
			if _, detached := pool.detachExpectedForTakeover(snapshot.supervisor); detached {
				logln("detaching supervisor after lease ownership changed:", id)
			}
		}
	}
}
