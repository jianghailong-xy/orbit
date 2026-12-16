package main

import (
	"context"
	"fmt"
	"runtime"
	"time"
)

// What a stopping runner waits for once its claim loop is over, how long, and in what order (runLoop).
//
// Two kinds of work outlive the claim loop. The session supervisors drain their turns, as they always
// have. And the heartbeat has started work of its own that holds no session: a landing's merge check
// above all, which can run for an hour, then repository operations, merges, commits, uploads, an engine
// install. Until 2026-10-17 the heartbeat stopped as soon as the sessions had drained, and the runner
// then waited for that work with no limit. In the managed-runner lab (task T03) a landing's check was
// running when the Pod was stopped: the runner went silent at once and the kubelet killed it 240 s
// later. The job then stayed RUNNING under the dead process's claim until its lease expired, and the
// next Pod ran it again 10 min 26 s after its last report. A session torn down at the drain deadline
// would have fared worse: the control plane's reaper fails a RUNNING session whose runner is silent for
// 90 s, where the next process would otherwise have reclaimed it.
//
// So the heartbeat now beats until both kinds of work are over, the second kind gets a budget, and what
// is left of it when the budget runs out is stopped and handed back — a landing stops its checks, gives
// its claim back to be run again at once and removes its scratch worktree (integrate.go,
// handBackIntegrationJob).
//
// THE BUDGETS. Everything stays inside the supervisor envelope, shutdownSupervisorTimeout, which is below
// the deadline the service manager holds a stop to. That deadline is not the same everywhere, so the
// pieces are too (stopBudgetFor):
//   - systemd's TimeoutStopSec of a self-managed runner, 180 s (service.go, host_setup.go);
//   - a managed runner Pod's termination grace, 240 s (MANAGED_POD_TERMINATION_GRACE_SECONDS in
//     src/apiserver/src/managed-runners/managed-runner-resources.ts);
//   - launchd's ExitTimeOut on a Mac, 60 s at most, whatever a plist asks for (launchdExitTimeOutSeconds in
//     service.go, which has the measurements).
//
// On Linux the envelope is 170 s. Heartbeat work gets what an in-flight turn gets, shutdownDrainTimeout
// (100 s), to finish on its own. That leaves 70 s of the envelope for what is stopped then: ending a
// check's process tree (5 s at most), the hand-back request (15 s per attempt, tried again while time
// remains), and removing the check's worktree. The last beat is waited for at most shutdownLastBeatWait
// (5 s), so the runner is gone 175 s after the stop at the very latest: 5 s inside systemd's limit, 65 s
// inside the Pod's.
//
// On a Mac the envelope is 45 s, in the same order. Turns and heartbeat work get 25 s to finish on their
// own, which leaves 20 s for one whole hand-back attempt after the check's tree has ended, and a jobs drain
// that kills at bgDrainWaitCap (30 s) has reported by 35 s. The releases, the last flush and a racing
// finalization keep the limits they have everywhere, which add up to more than a Mac has left when the
// control plane does not answer: there, the envelope is what ends them. When it answers they take a moment.
// Past the envelope come the last beat (5 s at most) and the link's close (linkCloseWait, 5 s at most), so the
// runner is gone 55 s after the stop at the very latest, 5 s inside launchd's limit. macOS 15 would
// allow more, but one budget for every Mac is one thing to reason about, and the runner cannot tell who
// sent its SIGTERM anyway.
//
// A worktree is removed beside the hand-back rather than ahead of it, because a project's scratch tree
// can take longer to delete than a Mac's stop has left. What did not go in time is cleared by the next
// attempt at the job, or by the sweep at the next start.
//
// An idle runner is gone as soon as it has drained, everywhere.

// stopBudget is what a stop is held to on one operating system.
type stopBudget struct {
	// drain is what an in-flight turn gets to finish, and what heartbeat work gets before it is stopped.
	drain time.Duration
	// envelope is how long the stop waits for sessions and operations before it leaves without them.
	envelope time.Duration
}

// stopBudgetFor is the budget a runner on this operating system stops under.
func stopBudgetFor(goos string) stopBudget {
	if goos == "darwin" {
		return stopBudget{drain: 25 * time.Second, envelope: 45 * time.Second}
	}
	return stopBudget{drain: 100 * time.Second, envelope: 170 * time.Second}
}

var (
	hostStopBudget = stopBudgetFor(runtime.GOOS)

	shutdownOperationsTimeout = shutdownDrainTimeout
)

const (
	shutdownLastBeatWait = 5 * time.Second
	shutdownPollInterval = 200 * time.Millisecond
)

// shutdownSequence is the stop, in order, with each piece the run loop owns passed in.
type shutdownSequence struct {
	// sessions is how many session supervisors are still attached.
	sessions func() int
	// operations is how much heartbeat-delivered work is still running: the heartbeat's operations
	// and an engine install.
	operations func() int
	// stopResets ends the Codex rate-limit reset steps once the sessions have drained, where the stop
	// always ended them: the control plane hands a draining process no claim, so a step waiting for
	// one would only hold the stop.
	stopResets func()
	// interrupt stops the operations still running when their budget runs out. Called once at most.
	interrupt func()
	// stopHeartbeat sends the last beat and stops the heartbeat. Called once, after both waits: until
	// then the control plane keeps hearing from this process, and a session it is still RUNNING here
	// is not failed for silence.
	stopHeartbeat func()
	poll          time.Duration
}

// shutdownLeft is what was still running when the stop gave up waiting.
type shutdownLeft struct {
	sessions, operations int
}

// run waits for the sessions, then the operations, each until deadline at the latest, interrupting the
// operations at operationsDeadline even while the sessions are still draining.
func (s shutdownSequence) run(operationsDeadline, deadline time.Time) shutdownLeft {
	var left shutdownLeft
	interrupted := false
	interruptWhenDue := func(now time.Time) {
		if interrupted || now.Before(operationsDeadline) {
			return
		}
		if n := s.operations(); n > 0 {
			interrupted = true
			logln(fmt.Sprintf("%d heartbeat operation(s) still running %s into the stop; stopping them, and a landing hands its claim back",
				n, shutdownOperationsTimeout))
			s.interrupt()
		}
	}
	for {
		n := s.sessions()
		if n == 0 {
			break
		}
		now := time.Now()
		if now.After(deadline) {
			logln(fmt.Sprintf("drain deadline reached; %d session supervisor(s) still attached, exiting", n))
			left.sessions = n
			break
		}
		interruptWhenDue(now)
		time.Sleep(s.poll)
	}
	s.stopResets()
	for {
		n := s.operations()
		if n == 0 {
			break
		}
		now := time.Now()
		if now.After(deadline) {
			logln(fmt.Sprintf("drain deadline reached; %d heartbeat operation(s) still running, exiting without them", n))
			left.operations = n
			break
		}
		interruptWhenDue(now)
		time.Sleep(s.poll)
	}
	s.stopHeartbeat()
	return left
}

// beatUntilStopped is the heartbeat goroutine's loop: a beat on every tick and on every request until
// stop closes, then one last beat. The control plane's reaper fails a session still RUNNING here once
// this runner has been silent for 90 s; beating once more as the stop ends starts that clock at this
// process's exit rather than at its last tick, up to 30 s earlier — time the next process has to come
// back and reclaim the session.
func beatUntilStopped(stop <-chan struct{}, ticks <-chan time.Time, now <-chan struct{}, beat func()) {
	runHeartbeatTicks(stop, ticks, now, beat)
	beat()
}

// handBackUnstartedIntegrationJobs hands back the landings a heartbeat answer claimed for this process
// after its stop began (§2.2 J-T11): the answer was asked for before the stop, so the control plane
// handed them over, and nothing here will start them. Held RUNNING, each would wait out its lease
// before anything ran it. A landing this process is already running is left to its own end, and one
// claimed for another process is not this one's to give back. Each hand-back is counted with the
// heartbeat's operations, so the stop waits for it as for any of them.
func handBackUnstartedIntegrationJobs(jobs []IntegrationJobCommand, leaseOwner string, running func(jobID string) bool,
	ops *countedOps, handBack func(IntegrationJobCommand)) {
	for _, job := range jobs {
		if job.LeaseOwner != "" && leaseOwner != "" && job.LeaseOwner != leaseOwner {
			continue
		}
		if running(job.JobID) {
			continue
		}
		ops.Add(1)
		go func(job IntegrationJobCommand) {
			defer ops.Done()
			handBack(job)
		}(job)
	}
}

// runnerStop is the whole of the stop runLoop makes once its claim loop is over, from the starts it still waits for
// to the link's close, with each piece the run loop owns passed in.
type runnerStop struct {
	// waitStarts waits for the startup reclaim's starts still running: each registers its supervisor (it observes
	// the cancelled loop context and detaches), and the sessions' drain must see it.
	waitStarts func()
	// stopRemoteSubagents starts ending the remote SubAgents this process hosts, without waiting for them.
	stopRemoteSubagents func()
	sessions            func() int
	operations          func() int
	stopResets          func()
	interrupt           func()
	// stopHeartbeat sends the last beat and stops the heartbeat, waiting shutdownLastBeatWait at most, and reports
	// whether the heartbeat ended in that time.
	stopHeartbeat func() bool
	// stopHandBacks ends the hand-backs of the landings the stop interrupted: sent until the deadline, and no longer.
	stopHandBacks func()
	// sweep waits for the worktree sweep's last checkout, until the deadline it is given at most.
	sweep func(deadline time.Time) bool
	// joins are the heartbeat's helpers, joined once it has stopped: the session telemetry and agent directory
	// scans, and the sign-in relay.
	joins []stopJoin
	// stopInstall joins an engine install already running and what the heartbeat's last answers started, once
	// the operations wait saw them all end.
	stopInstall func()
	// stopSignals stops signal forwarding, before restart reads the signal channel for the last time.
	stopSignals func()
	// awaitAdoption waits for the adoption of the jobs the image before handed on, until ctx ends; nil when
	// this process adopts none.
	awaitAdoption func(ctx context.Context)
	// restart says whether the stop re-executes into a self-update, given whether its drain ran out of time.
	restart func(drainTimedOut bool) bool
	// endHandedOn ends the jobs the sessions handed on for a re-exec that is not coming.
	endHandedOn func()
	// closeLink closes the runner link and keeps its unacknowledged events for the next process.
	closeLink func()
}

// stopJoin is one helper the stop joins.
type stopJoin struct {
	name string
	join func()
}

// run makes the stop and reports whether the process re-executes into a self-update.
func (r runnerStop) run() bool {
	r.waitStarts()
	r.stopRemoteSubagents()
	logln("runner stopping; draining session supervisors...")
	drainStart := time.Now()
	drainDeadline := drainStart.Add(shutdownSupervisorTimeout)
	// A landing being handed back is sent until the deadline and no longer: past it, the lease
	// hands the job on, as it did before there were hand-backs.
	handBacksEnd := time.AfterFunc(time.Until(drainDeadline), r.stopHandBacks)
	defer handBacksEnd.Stop()
	heartbeatStopped := false
	left := shutdownSequence{
		sessions:   r.sessions,
		operations: r.operations,
		stopResets: r.stopResets,
		interrupt:  r.interrupt,
		stopHeartbeat: func() {
			heartbeatStopped = r.stopHeartbeat()
		},
		poll: shutdownPollInterval,
	}.run(drainStart.Add(shutdownOperationsTimeout), drainDeadline)
	sweepEnded := r.sweep(drainDeadline)
	if !sweepEnded {
		logln("the worktree sweep is still removing a checkout; stopping without waiting for it")
	}
	drainTimedOut := left.sessions > 0 || left.operations > 0 || !sweepEnded
	for _, j := range r.joins {
		j.join()
	}
	if left.operations == 0 && heartbeatStopped {
		// An installer already running is joined, not killed: a half-applied `curl | bash` is worse
		// than one that finishes while the runner shuts down. Joined only once the wait above has
		// seen it finish: past the drain deadline, the runner's own stop is what is at stake. What
		// the heartbeat's last answers started since is a hand-back, sent until the deadline.
		r.stopInstall()
	}
	r.stopHandBacks()
	// A SIGTERM delivered after update discovery still means "stop", not
	// "install". Stop signal forwarding first so this final channel check cannot
	// miss a delivery racing with the return value.
	r.stopSignals()
	// A managed runner may stop before its adoption of the jobs the image before handed on has ended
	// (startStartupReads): what it adopts is ended with the rest, so the stop waits for it, until its deadline. With no
	// job to adopt, as after every start of a container, it does not wait.
	if r.awaitAdoption != nil {
		adoptWait, adoptWaitDone := context.WithDeadline(context.Background(), drainDeadline)
		r.awaitAdoption(adoptWait)
		adoptWaitDone()
	}
	// Never enter another run loop in this process while an old session goroutine
	// may still own its credential or worktree. The service manager can restart a
	// timed-out daemon; foreground mode exits cleanly for operator intervention.
	restart := r.restart(drainTimedOut)
	if !restart {
		// No re-exec after all — a signal came during the drain, or the drain ran out of time. What the
		// sessions handed on for one is ended now, as a runner stop ends every job it hosts.
		r.endHandedOn()
	}
	logln(fmt.Sprintf("stop finished after %s: %d session supervisor(s) and %d heartbeat operation(s) left behind",
		time.Since(drainStart).Round(100*time.Millisecond), left.sessions, left.operations))
	r.closeLink()
	return restart
}
