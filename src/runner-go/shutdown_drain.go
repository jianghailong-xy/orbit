package main

import (
	"context"
	"fmt"
	"runtime"
	"sync"
	"sync/atomic"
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
// inside the Pod's. The link's close (linkCloseWait) has what the last beat leaves of those 5 s, and more
// only when the sessions drained early.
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
//
// Every one of these counts from the moment the stop was asked for, not from the end of the claim loop, and
// every wait of the stop ends by the latest moment, stopBudget.exit, however slow what it waits for is
// (runnerStop). Until 2026-12-16 the envelope began only once the startup reclaim's starts had been joined,
// and what came after the sequence was joined without a limit: the heartbeat's scans and the sign-in relay,
// the jobs handed on for a re-exec that did not come, and the link's close, which waits 5 s for its connection
// and then fsyncs each session's unacknowledged events to the volume. On an Orbit Cloud runner whose volume
// was under heavy I/O pressure (syncs taking 5 to 25 s), an Update Now's stop took 214 s.

// stopBudget is what a stop is held to on one operating system.
type stopBudget struct {
	// drain is what an in-flight turn gets to finish, and what heartbeat work gets before it is stopped.
	drain time.Duration
	// envelope is how long the stop waits for sessions and operations before it leaves without them.
	envelope time.Duration
	// exit is the latest the process is still here after the stop was asked for: the envelope, the last
	// beat and, on a Mac, the link's close.
	exit time.Duration
}

// stopBudgetFor is the budget a runner on this operating system stops under.
func stopBudgetFor(goos string) stopBudget {
	if goos == "darwin" {
		return stopBudget{drain: 25 * time.Second, envelope: 45 * time.Second, exit: 55 * time.Second}
	}
	return stopBudget{drain: 100 * time.Second, envelope: 170 * time.Second, exit: 175 * time.Second}
}

var (
	hostStopBudget = stopBudgetFor(runtime.GOOS)

	shutdownOperationsTimeout = shutdownDrainTimeout
	shutdownExitTimeout       = hostStopBudget.exit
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
	// phases times the sessions' wait, the operations' and the last beat; nil times nothing.
	phases *stopPhases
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
	sessionsEnded := s.phases.begin("sessions")
	for {
		n := s.sessions()
		if n == 0 {
			sessionsEnded()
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
	operationsEnded := s.phases.begin("operations")
	for {
		n := s.operations()
		if n == 0 {
			operationsEnded()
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
	beatEnded := s.phases.begin("last beat")
	s.stopHeartbeat()
	beatEnded()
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
// to the link's close, with each piece the run loop owns passed in. Each wait in it ends by a deadline counted from
// the stop's request, so the process is gone stopBudget.exit after it at the latest, however slow its volume is:
//   - the starts, the sessions, the operations, the worktree sweep and the adoption of handed-on jobs by the
//     envelope's end;
//   - what follows the sequence (the heartbeat's helpers, an engine install, the jobs handed on for a re-exec that
//     is not coming) by linkCloseWait before the exit, so the link's close keeps its own wait;
//   - the link's close by the exit.
//
// What is not waited for is left as at the envelope's end: a supervisor still attached leaves its turn for the next
// process to resume, a job still ending has been sent its stop and is reported by whoever sees it end, and nothing
// is reported finished that has not finished. As it ends, the stop says what each phase took (stopPhases).
type runnerStop struct {
	// phases times the stop from when it was asked for (beginRunnerStop); nil starts it as run begins.
	phases *stopPhases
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
	phases := r.phases
	if phases == nil {
		phases = newStopPhases(time.Now())
	}
	began := phases.began
	drainDeadline := began.Add(shutdownSupervisorTimeout)
	exitBy := began.Add(shutdownExitTimeout)
	joinBy := exitBy.Add(-linkCloseWait)
	phases.beginAt("claim loop", began)()
	startsEnded := phases.within("starts", drainDeadline, r.waitStarts)
	r.stopRemoteSubagents()
	logln("runner stopping; draining session supervisors...")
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
		poll:   shutdownPollInterval,
		phases: phases,
	}.run(began.Add(shutdownOperationsTimeout), drainDeadline)
	sweepTimed := phases.begin("worktree sweep")
	sweepEnded := r.sweep(drainDeadline)
	sweepTimed()
	if !sweepEnded {
		logln("the worktree sweep is still removing a checkout; stopping without waiting for it")
	}
	drainTimedOut := !startsEnded || left.sessions > 0 || left.operations > 0 || !sweepEnded
	for _, j := range r.joins {
		phases.within(j.name, joinBy, j.join)
	}
	if left.operations == 0 && heartbeatStopped {
		// An installer already running is joined, not killed: a half-applied `curl | bash` is worse
		// than one that finishes while the runner shuts down. Joined only once the wait above has
		// seen it finish: past the drain deadline, the runner's own stop is what is at stake. What
		// the heartbeat's last answers started since is a hand-back, sent until the deadline.
		phases.within("engine install", joinBy, r.stopInstall)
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
		adoptionTimed := phases.begin("job adoption")
		r.awaitAdoption(adoptWait)
		adoptionTimed()
		adoptWaitDone()
	}
	// Never enter another run loop in this process while an old session goroutine
	// may still own its credential or worktree. The service manager can restart a
	// timed-out daemon; foreground mode exits cleanly for operator intervention.
	restart := r.restart(drainTimedOut)
	if !restart {
		// No re-exec after all — a signal came during the drain, or the drain ran out of time. What the
		// sessions handed on for one is ended now, as a runner stop ends every job it hosts: each is sent its
		// stop at once, and its end is reported when it comes, if this process is still here.
		phases.within("handed-on jobs", joinBy, r.endHandedOn)
	}
	phases.within("link close", exitBy, r.closeLink)
	for _, line := range phases.lines(time.Now()) {
		logln(line)
	}
	logln(fmt.Sprintf("stop finished after %s: %d session supervisor(s) and %d heartbeat operation(s) left behind",
		roundedDuration(time.Since(began)), left.sessions, left.operations))
	return restart
}

// stopPhases is what each phase of this process's stop took, said once as the stop ends so that a slow stop names
// its own cause: the run loop's phases, timed by runnerStop, and the sessions' own teardown beside them, timed where
// it runs (stopPhaseBegin): the jobs' drain, the mounts' end and the volume syncs.
type stopPhases struct {
	began  time.Time // when the stop was asked for
	mu     sync.Mutex
	order  []string
	phases map[string]*stopPhase
}

// stopPhase is one phase: how many pieces of it began, the longest that ended, and when each still running began.
type stopPhase struct {
	began   int
	longest time.Duration
	running map[int]time.Time
}

func newStopPhases(began time.Time) *stopPhases {
	return &stopPhases{began: began, phases: map[string]*stopPhase{}}
}

// runnerStopPhases is this process's stop, once it has been asked for.
var runnerStopPhases atomic.Pointer[stopPhases]

// beginRunnerStop is this process's stop, timed from the first call: the run loop calls it the moment its loop
// context ends, and a session's jobs drain, which starts at that same moment, may come first.
func beginRunnerStop() *stopPhases {
	runnerStopPhases.CompareAndSwap(nil, newStopPhases(time.Now()))
	return runnerStopPhases.Load()
}

// stopPhaseBegin starts timing one piece of phase if this process is stopping, and returns what ends it.
func stopPhaseBegin(phase string) func() {
	return runnerStopPhases.Load().begin(phase)
}

// begin starts timing one piece of phase now, and returns what ends it. A nil stopPhases times nothing.
func (p *stopPhases) begin(phase string) func() {
	if p == nil {
		return func() {}
	}
	return p.beginAt(phase, time.Now())
}

func (p *stopPhases) beginAt(phase string, began time.Time) func() {
	p.mu.Lock()
	defer p.mu.Unlock()
	ph := p.phases[phase]
	if ph == nil {
		ph = &stopPhase{running: map[int]time.Time{}}
		p.phases[phase] = ph
		p.order = append(p.order, phase)
	}
	id := ph.began
	ph.began++
	ph.running[id] = began
	return sync.OnceFunc(func() {
		took := time.Since(began)
		p.mu.Lock()
		defer p.mu.Unlock()
		delete(ph.running, id)
		ph.longest = max(ph.longest, took)
	})
}

// within runs step, timed as phase, and waits for it until by at the latest. It reports whether step ended; one
// that did not goes on unwaited for, and the phase's line (lines) says it is still running.
func (p *stopPhases) within(phase string, by time.Time, step func()) bool {
	ended := p.begin(phase)
	done := make(chan struct{})
	go func() {
		defer close(done)
		step()
		ended()
	}()
	select {
	case <-done:
		return true
	case <-time.After(time.Until(by)):
		select {
		case <-done:
			return true
		default:
			return false
		}
	}
}

// lines says what each phase took, in the order the phases began: "stop: <phase> took <duration>".
func (p *stopPhases) lines(now time.Time) []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := make([]string, 0, len(p.order))
	for _, name := range p.order {
		ph := p.phases[name]
		if len(ph.running) == 0 {
			line := fmt.Sprintf("stop: %s took %s", name, roundedDuration(ph.longest))
			if ph.began > 1 {
				line += fmt.Sprintf(" (the longest of %d)", ph.began)
			}
			out = append(out, line)
			continue
		}
		var first time.Time
		for _, began := range ph.running {
			if first.IsZero() || began.Before(first) {
				first = began
			}
		}
		out = append(out, fmt.Sprintf("stop: %s took %s and is still running (%d of %d)",
			name, roundedDuration(now.Sub(first)), len(ph.running), ph.began))
	}
	return out
}
