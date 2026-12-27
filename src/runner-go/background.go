package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Background shells the agent launches with Bash(run_in_background) write their output to a
// file (…/tasks/<id>.output) and Claude reports completion via a <task-notification> user
// message. The runner already forwards the tool_use/tool_result verbatim; this adds the two
// things it didn't surface before:
//   • bgTailer watches the output file so the UI gets LIVE output, independent of the agent's
//     own Read polling (broadcast-only background_output events).
//   • bgTaskFromNotification turns the <task-notification> into a durable background_task
//     event — the reliable "this background process finished" signal — and stops the tail.

// Parsed from the Bash(run_in_background) tool_result, e.g.
// "Command running in background with ID: bei75180m. Output is being written to: /…/bei75180m.output. …"
var (
	bgLaunchID   = regexp.MustCompile(`running in background with ID:\s+(\S+?)[.\s]`)
	bgLaunchPath = regexp.MustCompile(`written to:\s+(\S+\.output)`)
)

// Parsed from the Monitor tool_result, which names the task and how long it may run. A deadline
// is stated one of two ways — the same instant, in whichever form the CLI's own flag selects —
// and a Monitor with no deadline says "persistent" instead:
// "Monitor started (task bbairyimf, expires in 5m unless the source ends first; you get one
// notice at expiry — re-arm if you still need the watch). You will be notified on each event. …"
// "Monitor started (task b97q4j1iy, timeout 2400000ms). You will be notified on each event. …"
// "Monitor started (task blltn4ypz, persistent — runs until TaskStop or session end). …"
// Anchored: the receipt is the whole result, and text that merely quotes one is not a Monitor.
var monitorStarted = regexp.MustCompile(`^Monitor started \(task ([A-Za-z0-9_-]+), (?:timeout ([0-9]+)ms|expires in ([^;)]+)|(persistent)\b)`)

// monitorDeadline finds the deadline inside the duration a receipt states it as. Claude's own
// formatter writes whole units, alone or run together: "5m", "45s", "1h 30m", "1d 2h". Anything
// it does not understand reads as no deadline (0), which leaves the Monitor with the one defence
// that does not need one (killEngineShells) rather than reporting a watch over while it still runs.
var monitorDeadline = regexp.MustCompile(`([0-9]+)\s*([dhms])`)

func monitorTimeoutMs(text string) int64 {
	var ms int64
	for _, part := range monitorDeadline.FindAllStringSubmatch(text, -1) {
		n, _ := strconv.ParseInt(part[1], 10, 64)
		switch part[2] {
		case "d":
			ms += n * 24 * 60 * 60 * 1000
		case "h":
			ms += n * 60 * 60 * 1000
		case "m":
			ms += n * 60 * 1000
		case "s":
			ms += n * 1000
		}
	}
	return ms
}

// Text that only DESCRIBES that format matches both regexes as readily as a
// launch does, and production carried three shells scraped out of such text
// (`${shellId}` once, `<id>…` twice). Since b.live became the set of worktree
// writers, each was a hold with no process behind it: nothing would ever end it,
// so the session's merges and commits stayed fenced until its engine stopped.
//
// bgLaunchIsPlausible is the check an INFERRED identity gets, on a call that did
// ask for a shell (onToolResult), before it is registered as a writer. It asks
// only whether this pair could have been issued
// rather than typed — a shell id is a single identifier token, and an output
// path is absolute and spelled out in full. Placeholder text fails that;
// `${shellId}`, `<id>` and an elided `/…/` are not things an id generator or a
// filesystem produces. Every real launch passes, which is the point: the native
// run_in_background the agent falls back to when the hook is unavailable writes
// in the checkout for real, and has to go on being held.
var (
	bgShellIDShape = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	// Markers of a described path rather than a path: template/shell
	// interpolation, angle-bracket placeholders, and the ellipsis of an elided
	// one. A marker set rather than a permitted set, so a checkout living under a
	// directory this code has no opinion about still passes.
	bgPathPlaceholders = "${}<>…"
)

func bgLaunchIsPlausible(shellID, outputPath string) bool {
	return bgShellIDShape.MatchString(shellID) &&
		filepath.IsAbs(outputPath) &&
		!strings.ContainsAny(outputPath, bgPathPlaceholders)
}

// Fields of the <task-notification> user message Claude injects on a background state change.
var (
	bgNotifTaskID  = regexp.MustCompile(`<task-id>([^<]+)</task-id>`)
	bgNotifToolUse = regexp.MustCompile(`<tool-use-id>([^<]+)</tool-use-id>`)
	bgNotifStatus  = regexp.MustCompile(`<status>([^<]+)</status>`)
	bgNotifFile    = regexp.MustCompile(`<output-file>([^<]+)</output-file>`)
	bgNotifSummary = regexp.MustCompile(`(?s)<summary>(.*?)</summary>`)
)

// The receipt Claude Code returns the instant a background Agent (Task) starts, and the agentId it
// names — the id that agent's <task-notification>s later report as <task-id>. Anchored at the start:
// the receipt is the whole result, and output that merely quotes one is not a launch.
var (
	asyncAgentAckPrefix = "Async agent launched successfully"
	asyncAgentAckID     = regexp.MustCompile(`\bagentId:\s*([A-Za-z0-9_-]+)`)
)

const (
	bgPollInterval            = 2 * time.Second
	bgTailCap                 = 16 * 1024 // emit at most the last 16 KB of a (possibly huge) output file
	transcriptReadBuffer      = 64 * 1024
	transcriptRelevantLineCap = 1024 * 1024
)

// bgJobHeartbeatInterval is how often a running job re-states itself (heartbeatJobs). It is the
// cadence of the FRESHNESS a job carries, not of its liveness: the control plane decides that a job
// has stopped moving by measuring how long it has produced nothing from the last report it got, so
// a job that is producing must keep saying so within the threshold the control plane applies
// (BG_JOB_ACTIVITY_STALE_AFTER_MS, ten minutes — this is ten reports per threshold). Longer would
// still be correct for the detection, and would only delay a job that resumed after a stall getting
// its marker back; shorter would spend events saying nothing new.
const bgJobHeartbeatInterval = time.Minute

// worktreeHoldRegistry is where something that starts a long-lived writer
// declares it, so the worktree GC and a merge or commit receipt can see it. A background
// shell holds the checkout for as long as it runs, which is routinely past the
// end of the turn that launched it.
//
// The doors record the same hold and differ in what the pool keeps beside it:
// whether the runner spawned this writer itself. A runner-hosted one outlives
// engine eviction, so it is also the one a capacity ledger has to count — unless
// it is a watch, which only waits and costs the machine nothing (bgKindWatch).
type worktreeHoldRegistry interface {
	holdWorktree(jobID, name string)
	holdRunnerJob(jobID, name string)
	holdRunnerWatch(jobID, name string)
	releaseWorktree(jobID string)
}

type bgTailer struct {
	ctx    context.Context    // session lifetime; all tails + the transcript watcher stop when cancelled
	cancel context.CancelFunc // cancels ctx (invoked by stopAll on session teardown)
	emit   emitFn
	holds  worktreeHoldRegistry // nil only where no checkout is at stake (parsing tests)
	mu     sync.Mutex
	wg     sync.WaitGroup
	// sandboxCalls is the credential and session a bg_run {sandbox} job's kill calls the sandbox with
	// (killSandboxCommand). Set once, before any job starts (sandboxCallsVia); nil makes no call.
	sandboxCalls *sandboxCaller
	// stopping is protected by mu and closes the WaitGroup registration gate.
	// stopAll sets it before Wait, so no goroutine can Add concurrently with Wait.
	stopping bool
	live     map[string]liveShell // toolUseId → its running tail
	seen     map[string]bool      // "<toolUseId>\x00<status>" already emitted (dedupe across sources)
	terminal map[string]bool      // toolUseId already reported in a terminal state
	// agentLaunches maps a background Agent's agentId to the tool_use id that launched it, read from
	// its async ack (noteAgentLaunch). A notification does not always name that call: one Claude
	// injects after a restart carries no <tool-use-id>, and one for an agent revived by SendMessage
	// carries the SendMessage call's. The launch id is what the control plane holds in
	// runningSubagents, so a terminal notification is reported under it (bgTaskFromNotification).
	// Rebuilt from the transcript's first full pass, so it survives engine and runner restarts.
	agentLaunches map[string]string
	// progress is the latest progress relayed for each background agent/workflow, keyed by its
	// launching tool_use id (claude_task_progress.go) — kept for the durable event that ends it.
	progress          map[string]map[string]interface{}
	workflows         map[string]*workflowTranscript
	claudeSessionUUID string
	claudeConfigDir   string
	// stopTranscriptWatch ends the transcript watcher running, which a watcher started for another directory replaces.
	stopTranscriptWatch context.CancelFunc
	// backgroundCalls are the engine's tool calls that asked for a background shell and have no result yet: the only
	// results read as a launch (onToolResult). engineSessions are the ids the engine has said it runs under.
	backgroundCalls map[string]bool
	engineSessions  map[string]bool
	// monitors are the Claude Monitors the engine is running, keyed by the launching tool_use id.
	// A Monitor only watches, so it is no writer of the checkout: it holds nothing and nothing
	// counts it. It is kept so the engine's stop can say the Monitor stopped with it, and so the
	// warm pool can decline to recycle an engine one is still watching from (hasLiveMonitors).
	monitors map[string]engineMonitor
	// monitorsLive is len(monitors), maintained beside every edit of the map. The pool asks this
	// question while holding p.mu, and this tailer reaches into the pool from under b.mu
	// (holdFor/releaseHold, which call the worktree hold registry), so a probe that took b.mu
	// under p.mu would close that cycle. It reads no lock at all.
	monitorsLive atomic.Int64
	// subagentsLive is how many SubAgents of this session are running (subagent.go): the pool's probe defers the
	// idle park on it, lock-free for the reason monitorsLive is. stopSubagents ends them, for a reason
	// (subagentStop…); installed once by startSessionBgJobService, nil where no job service is at stake.
	subagentsLive atomic.Int64
	stopSubagents func(reason string)
	// announceSubagents reports every SubAgent still running again, behind a `resumed` handshake, as
	// announceRunningJobs does a job (subagent.go); installed with stopSubagents. subagentHandoff reports
	// whether the session is ending because another runner process took it over, which stops its SubAgents
	// owing the parent a wake; nil reads as no. parentEdits is what the parent's own edit tools wrote, and when,
	// which a stopped SubAgent's hold leaves to the parent (subagent_tree.go).
	announceSubagents func()
	subagentHandoff   func() bool
	// runningSubagentCalls answers the launch call ids of the SubAgents this runner is running or following for the
	// session, from its own registry; installed with stopSubagents, nil where no job service is at stake.
	runningSubagentCalls func() []string
	// endKeepsWork reports whether the session is ending because its coordinator handed over, which leaves its
	// SubAgents and jobs running (session_keep_work.go); nil reads as no. keepSubagents is how that leaves the
	// SubAgents, installed with stopSubagents.
	endKeepsWork  func() bool
	keepSubagents func(shutdown context.Context)
	parentEdits   parentEditLog
	// jobs are the background processes this runner spawned and waits on itself
	// (background_job.go), keyed by the id the runner issued. Retained after they
	// finish: an agent that comes back to a job asks by that id, and "no such job"
	// and "that job exited 7" are different answers.
	jobs map[string]*bgJob
	// shutdown is the runner process's own stop (runLoop's loopCtx), and stopShutdownDrain
	// deregisters the drain that stop starts — see drainOnRunnerShutdown. Protected by mu;
	// shutdown stays nil where no runner is at stake.
	shutdown          context.Context
	stopShutdownDrain func() bool
	// wake asks the control plane to wake this session for one of its jobs (sendWake). Installed
	// once by wakeSessionVia, before any job can start, so it stays immutable for the tailer's
	// life; nil where no control plane is at stake, and then no job wakes anybody.
	wake func(wake bgWake) error
	// sessionID, pool and reportStopped let a job outlive this runner image across a self-update
	// (background_job_handoff.go): the session its records are filed under, the pool that keeps a job
	// no supervisor hosts, and how an end is reported once the supervisor has returned. Installed once
	// by recordJobs, before any job can start; a tailer without them records nothing and hands nothing on.
	sessionID     string
	pool          *sessionPool
	reportStopped func(payload map[string]interface{}) error
}

// liveShell is a background shell with a tail running. engineOwned separates the agent's
// Bash(run_in_background) shells — children of the provider process, so they die with it —
// from user `!cmd &` shells, which the runner owns and which outlive an engine restart.
type liveShell struct {
	cancel      context.CancelFunc
	shellID     string
	engineOwned bool
}

// engineMonitor is what a Monitor's start receipt says about it: which task it is, and whether it
// runs until a timeout or until something stops it.
type engineMonitor struct {
	taskID     string
	timeoutMs  int64
	persistent bool
}

func newBgTailer(ctx context.Context, emit emitFn, holds worktreeHoldRegistry) *bgTailer {
	// Own a cancellable child so stopAll reliably ends the watcher goroutine even when the
	// parent context outlives a normally-ended session run.
	ctx, cancel := context.WithCancel(ctx)
	tailer := &bgTailer{
		ctx:      ctx,
		cancel:   cancel,
		emit:     emit,
		holds:    holds,
		live:     map[string]liveShell{},
		seen:     map[string]bool{},
		terminal: map[string]bool{},
		monitors: map[string]engineMonitor{},
		jobs:     map[string]*bgJob{},

		backgroundCalls: map[string]bool{},
		engineSessions:  map[string]bool{},
		agentLaunches:   map[string]string{},
	}
	// Every running job states its freshness on a ticker, for as long as this tailer lives — see
	// heartbeatJobs for why a job that is producing has to keep saying so. Started here so no caller
	// has to remember it, and stopped by cancel with every other goroutine this ctx owns.
	go tailer.heartbeatJobs()
	return tailer
}

// wakeSessionVia installs how a job that asked to wake its session reaches the control plane.
// Called once, before any job can be started, so the field stays immutable for the tailer's life.
func (b *bgTailer) wakeSessionVia(wake func(bgWake) error) {
	b.wake = wake
}

// sandboxCallsVia installs the credential and session a sandbox job's kill calls with. Called once, before any job
// can be started or adopted, so the field stays immutable for the tailer's life.
func (b *bgTailer) sandboxCallsVia(t *Transport, sessionID string) {
	if t != nil {
		b.sandboxCalls = &sandboxCaller{t: t, session: publicID(sessionID)}
	}
}

// holdFor / releaseHold declare this tailer's shells to whoever keeps the
// checkout's holders. Both are called under b.mu, alongside the b.live edit they describe,
// so the registry never disagrees with what is actually running.
//
// A shell the engine owns dies with it; one the runner owns does not, and is
// declared through the door that says so.
func (b *bgTailer) holdFor(toolUseID, shellID string, engineOwned bool) {
	if b.holds == nil {
		return
	}
	if engineOwned {
		b.holds.holdWorktree(toolUseID, shellID)
		return
	}
	// A job the runner hosts is in b.jobs before its tail starts. One that costs this machine nothing
	// (bgJobTakesNoSlot) holds the checkout through the door that costs no capacity.
	if job := b.jobs[toolUseID]; job != nil && bgJobTakesNoSlot(job.kind, job.sandbox) {
		b.holds.holdRunnerWatch(toolUseID, shellID)
		return
	}
	b.holds.holdRunnerJob(toolUseID, shellID)
}

func (b *bgTailer) releaseHold(toolUseID string) {
	if b.holds != nil {
		b.holds.releaseWorktree(toolUseID)
	}
}

// markSeen records a (toolUseId, status) transition, returning true only the first time it's
// seen. It de-dupes background_task emissions across the two sources that both carry the same
// <task-notification> — the stdout stream and the transcript tail (watchJSONL) — so a
// notification observed both ways is emitted once.
func (b *bgTailer) markSeen(toolUseID, status string) bool {
	key := toolUseID + "\x00" + status
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.seen[key] {
		return false
	}
	b.seen[key] = true
	return true
}

// markTerminal records that a shell reached a terminal state, returning true only for the
// first report. A shell terminalizes exactly once: whichever of its own <task-notification>
// and killEngineShells lands first wins, so a shell that finished just as its engine stopped
// isn't also reported as killed.
func (b *bgTailer) markTerminal(toolUseID string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.terminal[toolUseID] {
		return false
	}
	b.terminal[toolUseID] = true
	return true
}

// noteAgentLaunch records which top-level call launched a background Agent, when content is that
// call's async ack. content is the tool_result's content as the engine wrote it: a string or an
// array of text blocks. Callers pass only top-level results; a sub-agent's own launches are its own.
func (b *bgTailer) noteAgentLaunch(toolUseID string, content interface{}) {
	text := strings.TrimSpace(toolResultContentText(content))
	if toolUseID == "" || !strings.HasPrefix(text, asyncAgentAckPrefix) {
		return
	}
	m := asyncAgentAckID.FindStringSubmatch(text)
	if m == nil {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.agentLaunches[m[1]] = toolUseID
}

// agentLaunch returns the tool_use id that launched the background Agent agentID, or "".
func (b *bgTailer) agentLaunch(agentID string) string {
	if agentID == "" {
		return ""
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.agentLaunches[agentID]
}

// toolResultContentText flattens a tool_result's content (a string, or an array of
// {type: "text", text} blocks) into one string.
func toolResultContentText(content interface{}) string {
	switch c := content.(type) {
	case string:
		return c
	case []interface{}:
		var sb strings.Builder
		for _, x := range c {
			if block, ok := x.(map[string]interface{}); ok && block["type"] == "text" {
				sb.WriteString(asString(block["text"]))
			}
		}
		return sb.String()
	}
	return ""
}

// noteEngineSession records an id the engine says it runs under (system/init). Nothing but the engine writes those frames,
// and the directory it keeps a shell's output in is named after that id (engineOutputPath). A /clear gives it a new one
// while it may go on writing under the old, so every id it has said counts.
func (b *bgTailer) noteEngineSession(sessionID string) {
	if sessionID == "" {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.engineSessions[sessionID] = true
}

// noteToolUse records a call of the engine's that asks for a background shell. Which call a result answers is the engine's
// own word, and what a result says is not: a command's output, or a file being read, can say anything.
func (b *bgTailer) noteToolUse(toolUseID, name string, input interface{}) {
	fields, _ := input.(map[string]interface{})
	if toolUseID == "" || (name != "Bash" && name != "PowerShell") || !asBool(fields["run_in_background"]) {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.backgroundCalls[toolUseID] = true
}

// takeBackgroundCall reports whether this result answers a call that asked for a background shell.
func (b *bgTailer) takeBackgroundCall(toolUseID string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	asked := b.backgroundCalls[toolUseID]
	delete(b.backgroundCalls, toolUseID)
	return asked
}

// onToolResult starts tailing the output file a background call's result names. toolUseID correlates the tail (and the
// later completion) with the launching call. A result of any other call says nothing about a launch, whatever its text
// reads. A Monitor's start receipt is registered instead (noteMonitorStart).
//
// The tail reads only the engine's own file for that shell (engineOutputPath). A launch that names any other file still
// holds the checkout and is reported when the engine stops, because the shell may well be running, and that file is not read.
func (b *bgTailer) onToolResult(toolUseID, content string) {
	if toolUseID == "" || content == "" {
		return
	}
	asked := b.takeBackgroundCall(toolUseID)
	if b.noteMonitorStart(toolUseID, content) {
		return
	}
	if b.startWorkflowTranscript(toolUseID, content) {
		return
	}
	if !asked {
		return
	}
	idM := bgLaunchID.FindStringSubmatch(content)
	pathM := bgLaunchPath.FindStringSubmatch(content)
	if idM == nil || pathM == nil {
		return
	}
	if !bgLaunchIsPlausible(idM[1], pathM[1]) {
		return // text describing the launch format, not a shell that exists
	}
	root, rel, ok := b.engineOutputPath(idM[1], pathM[1])
	if !ok {
		b.noteEngineBackgroundShell(toolUseID, idM[1])
		return
	}
	b.startTailReading(toolUseID, idM[1], true, func() (string, int64) { return readEngineOutput(root, rel) })
}

// engineOutputPath splits path at the engine's temporary directory, when it is the file this session's engine keeps that
// shell's output in: <temp>/claude-<uid>/<working directory's name>/<session id>/tasks/<shell id>.output. <temp> is the
// engine's to choose (CLAUDE_CODE_TMPDIR, TMPDIR, /tmp; measured on Claude Code 2.1.316), so it is not held to one place:
// what makes this file the engine's is the session id, which belongs to no other session, with no link anywhere on the way
// to it. A directory of that shape made elsewhere holds only what its maker wrote there, and that is theirs.
func (b *bgTailer) engineOutputPath(shellID, path string) (root, rel string, ok bool) {
	tasks := filepath.Dir(path)
	session := filepath.Dir(tasks)
	root = filepath.Dir(filepath.Dir(session))
	if filepath.Clean(path) != path || filepath.Base(path) != shellID+".output" || filepath.Base(tasks) != "tasks" ||
		filepath.Base(root) != "claude-"+strconv.Itoa(os.Getuid()) || realPath(root) != root {
		return "", "", false
	}
	b.mu.Lock()
	known := b.engineSessions[filepath.Base(session)]
	b.mu.Unlock()
	if !known {
		return "", "", false
	}
	rel, err := filepath.Rel(root, path)
	if err != nil {
		return "", "", false
	}
	return root, rel, true
}

// noteMonitorStart registers a Monitor from its start receipt, reporting whether content was one.
// A Monitor runs its watch command inside the engine and wakes the agent on each event, so it ends
// when the engine is recycled — and Claude writes a <task-notification> only for a Monitor that
// ends on its own. Registering it is what lets killEngineShells say so, and, for the deadline the
// receipt states, what lets the runner report the expiry itself. It writes nothing in the
// checkout, so it is deliberately not declared to b.holds: a watcher left waiting on CI must neither
// hold the checkout nor take an admission slot.
func (b *bgTailer) noteMonitorStart(toolUseID, content string) bool {
	m := monitorStarted.FindStringSubmatch(content)
	if m == nil {
		return false
	}
	monitor := engineMonitor{taskID: m[1], persistent: m[4] != ""}
	switch {
	case monitor.persistent: // no deadline of its own
	case m[2] != "":
		monitor.timeoutMs, _ = strconv.ParseInt(m[2], 10, 64)
	default:
		monitor.timeoutMs = monitorTimeoutMs(m[3])
	}
	b.mu.Lock()
	if b.stopping {
		b.mu.Unlock()
		return true
	}
	if _, reregistered := b.monitors[toolUseID]; !reregistered {
		b.monitorsLive.Add(1)
	}
	b.monitors[toolUseID] = monitor
	// A Monitor with a deadline ends on its own at it, and Claude's notice of that event names the
	// Monitor's task id and nothing else — no tool_use id to retire the launch with. Waiting the
	// deadline out here is what reports it. Registered under the same lock as the Monitor it
	// belongs to: stopAll closes this gate before it waits.
	expires := monitor.timeoutMs > 0
	if expires {
		b.wg.Add(1)
	}
	b.mu.Unlock()
	if expires {
		go func() {
			defer b.wg.Done()
			b.expireMonitor(toolUseID, time.Duration(monitor.timeoutMs)*time.Millisecond)
		}()
	}
	return true
}

// expireMonitor waits out the deadline the Monitor's receipt stated and then reports the watch
// over, in a background_task naming the tool_use that launched it. That id is what
// Session.runningBgShells holds, and only a terminal report naming it takes it out — so without
// this the launch stays "running" for the rest of the session's life, and every later look at the
// session reads "N background processes running" long after the wait it was doing is over.
func (b *bgTailer) expireMonitor(toolUseID string, after time.Duration) {
	deadline := time.NewTimer(after)
	defer deadline.Stop()
	select {
	case <-b.ctx.Done():
		return // the session is over; what its tailer knew goes with it
	case <-deadline.C:
	}
	b.mu.Lock()
	monitor, live := b.monitors[toolUseID]
	if live {
		delete(b.monitors, toolUseID)
		b.monitorsLive.Add(-1)
	}
	b.mu.Unlock()
	if !live {
		return // it ended before its deadline, and whatever ended it said so
	}
	if !b.markTerminal(toolUseID) {
		return
	}
	b.emit(evBackgroundTask, map[string]interface{}{
		"shellId":   monitor.taskID,
		"toolUseId": toolUseID,
		"status":    "completed",
		"tool":      "Monitor",
		"timeoutMs": monitor.timeoutMs,
		"summary":   "Monitor reached its timeout and stopped; it will send no more events",
	})
}

// hasLiveMonitors reports whether any Monitor the engine started is still running. Called by
// the pool under p.mu, so it takes no lock: b.mu would invert against holdFor.
func (b *bgTailer) hasLiveMonitors() bool {
	return b.monitorsLive.Load() > 0
}

// hasRunningSubagents reports whether a SubAgent of this session is running. Lock-free, as hasLiveMonitors is.
func (b *bgTailer) hasRunningSubagents() bool {
	return b.subagentsLive.Load() > 0
}

// startTail begins tailing path for the given background shell (no-op if already tailing
// toolUseID). Shared by agent shells (engineOwned: file parsed from a tool_result) and user
// `!`-shells (file the runner owns).
func (b *bgTailer) startTail(toolUseID, shellID, path string, engineOwned bool) {
	b.startTailReading(toolUseID, shellID, engineOwned, func() (string, int64) { return readCappedThrough(path) })
}

// startTailReading is startTail with how to read the output, and the offset that read ended at.
func (b *bgTailer) startTailReading(toolUseID, shellID string, engineOwned bool, readOutput func() (string, int64)) {
	b.mu.Lock()
	if b.stopping {
		b.mu.Unlock()
		return
	}
	if _, ok := b.live[toolUseID]; ok {
		b.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(b.ctx)
	b.live[toolUseID] = liveShell{cancel: cancel, shellID: shellID, engineOwned: engineOwned}
	b.holdFor(toolUseID, shellID, engineOwned)
	b.wg.Add(1)
	b.mu.Unlock()
	go func() {
		defer b.wg.Done()
		b.tail(ctx, toolUseID, shellID, readOutput)
	}()
}

// noteEngineBackgroundShell registers a background shell the ENGINE owns and
// whose output Orbit cannot read — it lives in that engine's own task registry,
// not in a file the runner can tail. Registering it buys exactly one thing, and
// it is the thing the user needs: when the engine is recycled, killEngineShells
// reports this shell as killed, so the job appears in the session's background
// tray and then visibly stops, with the reason. Without it the process dies the
// same way and the user is told nothing at all.
//
// This is the honest half of a provider Orbit could not fit with a guard (Kimi;
// see startKimiACP). It is deliberately NOT a tail: inventing an output path we
// cannot read would produce an empty live pane that looks like a job producing
// no output, which is a different and worse lie than "no output available".
func (b *bgTailer) noteEngineBackgroundShell(toolUseID, shellID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.stopping {
		return
	}
	if _, ok := b.live[toolUseID]; ok {
		return
	}
	// A no-op cancel rather than a nil one: there is no goroutine to stop on this
	// side (the shell ends when its engine does, which is the fact being recorded),
	// but stop/stopAll/killEngineShells all call cancel on every entry, and an
	// entry that cannot be cancelled like the others would be a trap for whoever
	// adds the fourth caller.
	b.live[toolUseID] = liveShell{cancel: func() {}, shellID: shellID, engineOwned: true}
	b.holdFor(toolUseID, shellID, true)
}

// startTranscriptWatcher tails the transcript of one session, in the config directory that session
// runs in: a session dispatched onto one of the machine's Claude accounts keeps its transcript in
// that account's directory, so the default one would simply never match. Started again for another
// directory — the claim a cold session adopts names the account its reclaim row did not — it stops
// the watcher it replaces; for the same one it leaves it running.
func (b *bgTailer) startTranscriptWatcher(sessionUUID, configDir string) {
	b.mu.Lock()
	if b.stopping {
		b.mu.Unlock()
		return
	}
	if b.stopTranscriptWatch != nil {
		if b.claudeSessionUUID == sessionUUID && b.claudeConfigDir == configDir {
			b.mu.Unlock()
			return
		}
		b.stopTranscriptWatch()
	}
	ctx, stop := context.WithCancel(b.ctx)
	b.claudeSessionUUID, b.claudeConfigDir, b.stopTranscriptWatch = sessionUUID, configDir, stop
	b.wg.Add(1)
	b.mu.Unlock()
	go func() {
		defer b.wg.Done()
		b.watchJSONL(ctx, sessionUUID, configDir)
	}()
}

// startUserShell runs a user `!cmd &` shell in the background: it spawns the process with its
// output going to a file, tails that file for live output, and emits a background_task on exit
// (the runner owns the process, so completion + exit code are exact — no notification needed).
// Bound to the session context, so the process is killed when the session ends.
func (b *bgTailer) startUserShell(execDir, command, toolUseID, shellID, outputPath string, env map[string]string) error {
	// Reserve the waiter before doing any slow setup. stopAll closes this
	// registration gate under the same mutex before it starts waiting.
	b.mu.Lock()
	if b.stopping {
		b.mu.Unlock()
		return context.Canceled
	}
	b.wg.Add(1)
	b.mu.Unlock()
	waiterStarted := false
	defer func() {
		if !waiterStarted {
			b.wg.Done()
		}
	}()
	if err := os.MkdirAll(filepath.Dir(outputPath), 0o755); err != nil {
		return err
	}
	f, err := os.Create(outputPath)
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(b.ctx, agentBash(), "-lc", command)
	configureSessionProcessTree(cmd)
	cmd.Dir = execDir
	cmd.Env = envWithAgent(env)
	cmd.Stdout = f
	cmd.Stderr = f
	if err := startSessionProcessTree(cmd); err != nil {
		f.Close()
		return err
	}
	b.startTail(toolUseID, shellID, outputPath, false)
	waiterStarted = true
	go func() {
		defer b.wg.Done()
		werr := waitSessionProcessTree(cmd)
		f.Close()
		b.stop(toolUseID) // stop the live tail
		if b.ctx.Err() != nil {
			return // session ending — the kill isn't a real completion, don't report it
		}
		exit := 0
		if werr != nil {
			if ee, ok := werr.(*exec.ExitError); ok {
				exit = ee.ExitCode()
			} else {
				exit = -1
			}
		}
		status := "completed"
		if exit != 0 {
			status = "failed"
		}
		// `output` carries the final snapshot so it survives a reload (background_output is
		// broadcast-only); for agent shells this field is absent and the agent's Read snapshots
		// persist instead.
		b.emit(evBackgroundTask, map[string]interface{}{
			"shellId":   shellID,
			"toolUseId": toolUseID,
			"status":    status,
			"summary":   fmt.Sprintf("Background command completed (exit code %d)", exit),
			"output":    readCapped(outputPath),
		})
	}()
	return nil
}

// readCapped reads a file, returning at most the last bgTailCap bytes ("" on any error).
func readCapped(path string) string {
	s, _ := readCappedThrough(path)
	return s
}

// readCappedThrough is readCapped with the offset its read ended at: how much of the file the text it
// returns accounts for, taken from the read itself so the two always agree.
func readCappedThrough(path string) (string, int64) {
	f, err := openRegularFile(path)
	if err != nil {
		return "", 0
	}
	defer f.Close()
	return readCappedFile(f)
}

// readEngineOutput is readCappedThrough for the engine's own output file. The open goes down from the engine's temporary
// directory a directory handle at a time and fails closed on a link anywhere below it: all of that is the session's to
// write in.
func readEngineOutput(root, rel string) (string, int64) {
	rootInfo, err := os.Lstat(root)
	if err != nil || !rootInfo.IsDir() {
		return "", 0
	}
	f, err := openWorktreeArtifactFile(root, rel, rootInfo)
	if err != nil {
		return "", 0
	}
	defer f.Close()
	if err := requireRegularFile(f); err != nil {
		return "", 0
	}
	return readCappedFile(f)
}

// openRegularFile opens a file a session could have got at (a job's output, the engine's transcript) to read it for the
// control plane. Nothing else stands in for it: a link is not followed, and a named pipe fails at once rather than holding
// the caller, and with it the session's stop, until a writer comes.
func openRegularFile(path string) (*os.File, error) {
	f, err := openReadNoFollow(path)
	if err != nil {
		return nil, err
	}
	if err := requireRegularFile(f); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func requireRegularFile(f *os.File) error {
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("not a regular file")
	}
	return nil
}

func readCappedFile(f *os.File) (string, int64) {
	var start int64
	if info, statErr := f.Stat(); statErr == nil && info.Size() > bgTailCap {
		start = info.Size() - bgTailCap
		if _, err := f.Seek(start, io.SeekStart); err != nil {
			return "", 0
		}
	}
	data, err := io.ReadAll(io.LimitReader(f, bgTailCap))
	if err != nil {
		return "", 0
	}
	return string(data), start + int64(len(data))
}

// stop ends the tail for a completed/failed/killed background task, and retires a Monitor that
// reached a terminal state on its own.
func (b *bgTailer) stop(toolUseID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if _, live := b.monitors[toolUseID]; live {
		delete(b.monitors, toolUseID)
		b.monitorsLive.Add(-1)
	}
	if s, ok := b.live[toolUseID]; ok {
		s.cancel()
		delete(b.live, toolUseID)
		b.releaseHold(toolUseID)
	}
}

// killEngineShells reports every still-running shell and Monitor of the provider process as
// killed and stops its tail. Those shells are children of that process, so they're gone the moment it
// stops — but Claude only writes a <task-notification> for a shell that ends on its own, so
// without this a left-up dev server or watcher stays "running" for the rest of the session:
// the tray never resolves it, and Session.runningBgShells keeps painting a parked session as
// busy until it's resumed or ended, which may never happen. Runner-owned `!`-shells are left
// alone — they survive an engine restart and report their own exit.
func (b *bgTailer) killEngineShells() {
	type killedShell struct{ toolUseID, shellID string }
	b.mu.Lock()
	killed := make([]killedShell, 0, len(b.live))
	for id, s := range b.live {
		if !s.engineOwned {
			continue
		}
		s.cancel()
		delete(b.live, id)
		b.releaseHold(id)
		killed = append(killed, killedShell{toolUseID: id, shellID: s.shellID})
	}
	monitors := b.monitors
	b.monitors = map[string]engineMonitor{}
	b.monitorsLive.Add(-int64(len(monitors)))
	workflowIDs := make([]string, 0, len(b.workflows))
	for id := range b.workflows {
		workflowIDs = append(workflowIDs, id)
	}
	b.mu.Unlock()
	for _, id := range workflowIDs {
		b.finishWorkflowTranscript(id, "killed")
	}
	for _, s := range killed {
		if !b.markTerminal(s.toolUseID) {
			continue // its own notification already reported a terminal state
		}
		b.emit(evBackgroundTask, map[string]interface{}{
			"shellId":   s.shellID,
			"toolUseId": s.toolUseID,
			"status":    "killed",
			"summary":   "Background command stopped with the session runtime that launched it",
		})
	}
	// A Monitor ran inside the same process, and nothing else will ever say it stopped: the agent's
	// wait is simply gone. `tool` is how the control plane tells it from a shell and lists it for
	// the engine that replaces this one (apiserver background-jobs-context.ts).
	for toolUseID, m := range monitors {
		if !b.markTerminal(toolUseID) {
			continue // its own notification already reported a terminal state
		}
		payload := map[string]interface{}{
			"shellId":   m.taskID,
			"toolUseId": toolUseID,
			"status":    "killed",
			"tool":      "Monitor",
			"summary":   "Monitor stopped with the session runtime that ran it; it will send no more events",
		}
		if m.persistent {
			payload["persistent"] = true
		} else {
			payload["timeoutMs"] = m.timeoutMs
		}
		b.emit(evBackgroundTask, payload)
	}
}

// stopBackgroundWork ends the background work this session still has running, because somebody
// pressed Stop in front of it — an interrupt carrying RunInterruptRequest.stopBackgroundWork.
// It is the ONE way an interrupt ends anything: a plain one (the engine's own `session_interrupt`,
// the MCP tool, the CLI, every other caller of the browser door) leaves all of this running,
// which is what the contract's "no kill anywhere on this path" still means.
//
// What it ends, and how:
//   - the engine-owned shells this tailer is watching: their tails end and they are reported
//     killed. These are the engine's own Bash(run_in_background) shells (for a provider whose
//     guard cannot deny them) and, for Kimi, the engine's background tool calls — work that runs
//     in the engine's process tree, which this runner cannot address by pid. What it can do, and
//     does, is end their standing in the session: the tray resolves, and the session stops
//     painting itself busy over work nobody can see any more. The turn stop is what actually ends
//     them: an engine that is mid-teardown of its own turn takes its children with it, and the
//     ones that outlive a turn (a persistent Monitor) keep running in the engine until the engine
//     is recycled — reported here rather than left as a row that says "running" forever.
//   - the Monitors it registered, reported the same way killEngineShells reports them.
//   - the background Workflows, whose agent transcripts are finished as killed
//     (finishWorkflowTranscript) so a workflow's agents do not stay "running" in the transcript.
//   - the runner-hosted jobs (bg_run) — and this is the real kill. All of them, `kind:'service'`
//     included: a dev server or a watcher started by the turn the person just stopped is taken
//     down with it. That cost was accepted deliberately (2026-10-05) rather than softened with an
//     allow-list, because a Stop that spares the dev server is a Stop that has to explain why the
//     tray still says something is running. Each is marked with bgStopReason BEFORE it is
//     cancelled, so its own waiter reports the terminal event (finishJob) with the reason on it —
//     and a job that had already finished is not relabelled, exactly as in killJob.
//   - the SubAgents (delegate) and Orbit workflows, local and remote: SIGINT, the grace, the kill, as the
//     session's end stops them (docs/subagent-design.md §5.2), but owing no wake.
//
// Deliberately NOT ended: the `!cmd &` shells the person started themselves. They are the runner's
// own processes (not the engine's), nothing else in this codebase can end one except the session's
// own end, and ending them here would also need their exit reporting to grow a "killed" arm it does
// not have. Left running is the honest reading of today's design: the tray still shows them, so
// nothing claims they stopped.
//
// Called before the interrupt control request is even queued (see the interrupt arm): the engine's
// answer decides whether the TURN stopped, and nothing about ending the session's own background
// work waits on it. Returns nothing and blocks on nothing — the kills are cancels, and each job's
// terminal event is emitted by the waiter that owns it.
func (b *bgTailer) stopBackgroundWork() {
	type killedShell struct{ toolUseID, shellID string }
	b.mu.Lock()
	killed := make([]killedShell, 0, len(b.live))
	for id, s := range b.live {
		if !s.engineOwned {
			continue // a `!cmd &` shell: see the note above
		}
		s.cancel()
		delete(b.live, id)
		b.releaseHold(id)
		killed = append(killed, killedShell{toolUseID: id, shellID: s.shellID})
	}
	monitors := b.monitors
	b.monitors = map[string]engineMonitor{}
	b.monitorsLive.Add(-int64(len(monitors)))
	workflowIDs := make([]string, 0, len(b.workflows))
	for id := range b.workflows {
		workflowIDs = append(workflowIDs, id)
	}
	var jobs []*bgJob
	for _, job := range b.jobs {
		if job.status != bgStatusRunning || job.killReason != "" {
			continue
		}
		job.killReason = bgStopReason
		jobs = append(jobs, job)
	}
	stopSubagents := b.stopSubagents
	b.mu.Unlock()
	if stopSubagents != nil {
		go stopSubagents(subagentStopSessionStopped) // it waits out the grace
	}
	for _, id := range workflowIDs {
		b.finishWorkflowTranscript(id, "killed")
	}
	for _, s := range killed {
		if !b.markTerminal(s.toolUseID) {
			continue // its own notification already reported a terminal state
		}
		b.emit(evBackgroundTask, map[string]interface{}{
			"shellId":   s.shellID,
			"toolUseId": s.toolUseID,
			"status":    "killed",
			"summary":   "Background command stopped by Stop",
		})
	}
	for toolUseID, m := range monitors {
		if !b.markTerminal(toolUseID) {
			continue
		}
		payload := map[string]interface{}{
			"shellId":   m.taskID,
			"toolUseId": toolUseID,
			"status":    "killed",
			"tool":      "Monitor",
			"summary":   "Monitor stopped by Stop; it will send no more events",
		}
		if m.persistent {
			payload["persistent"] = true
		} else {
			payload["timeoutMs"] = m.timeoutMs
		}
		b.emit(evBackgroundTask, payload)
	}
	for _, job := range jobs {
		job.cancel() // its waiter reaps and reports it; nothing here waits for that
	}
}

// stopBackgroundWorkRequested reads the flag a turn carries, from the JSON payload the control
// plane writes into an interrupt turn's `content` (sessions.service.interrupt). Absent, empty or
// unparseable all read as "no": an interrupt that says nothing extra must stay the interrupt that
// kills nothing, so the parse failure that matters is the one that would invent a kill. An older
// control plane sends the follow-up payload alone ({content, attachmentIds}) and reads as false.
func stopBackgroundWorkRequested(content string) bool {
	if strings.TrimSpace(content) == "" {
		return false
	}
	var payload struct {
		StopBackgroundWork bool `json:"stopBackgroundWork"`
	}
	if err := json.Unmarshal([]byte(content), &payload); err != nil {
		return false
	}
	return payload.StopBackgroundWork
}

// stopBackgroundWorkForTurn is the interrupt arm's one line: end this session's background work
// when — and only when — the turn that arrived asked for it.
func stopBackgroundWorkForTurn(bg *bgTailer, resp *RunInboxResponse) {
	if bg == nil || resp == nil || !stopBackgroundWorkRequested(resp.Content) {
		return
	}
	bg.stopBackgroundWork()
}

// stopAll ends and joins every tail, transcript watcher, and runner-owned
// background shell. Returning is the supervisor handoff barrier: no old epoch
// goroutine may emit or retain the worktree after it completes.
func (b *bgTailer) stopAll() {
	// Session end is one of the three things allowed to end a runner-hosted job,
	// and the kind decides how: a service is killed at once, a job is given
	// bgDrainWaitCap to land its own exit code. Before the gate closes, because a
	// drained job still has a terminal event to emit. (A runner that has begun to stop
	// is already draining — drainOnRunnerShutdown — and this drain's kills are filed as
	// that stop's too.)
	//
	// SubAgents first: they write the checkout as the engine does, and the finalize that follows must not
	// capture what one is half-way through (docs/subagent-design.md §5.2). A runner that is stopping
	// interrupts them; anything else is the session ending, which stops them.
	//
	// Except when the session ends because its coordinator handed over: its SubAgents and its jobs (not its
	// services) are left to end by themselves, and the wake their end owes goes to the successor
	// (session_keep_work.go). The drain below then has only the services left to end.
	b.mu.Lock()
	stopSubagents, keepSubagents, shutdown := b.stopSubagents, b.keepSubagents, b.shutdown
	reason := subagentStopSessionEnded
	if b.runnerStoppingLocked() {
		reason = subagentStopRunnerStopped
	} else if b.subagentHandoff != nil && b.subagentHandoff() {
		reason = subagentStopHandedOver
	}
	keep := reason == subagentStopSessionEnded && b.endKeepsWork != nil && b.endKeepsWork()
	b.mu.Unlock()
	switch {
	case keep:
		if keepSubagents != nil {
			keepSubagents(shutdown)
		}
		b.keepJobsPastEnd()
	case stopSubagents != nil:
		stopSubagents(reason)
	}
	b.drainJobs(bgDrainWaitCap)
	b.mu.Lock()
	// A job started while that drain was waiting is in no snapshot of it, and cancelling b.ctx
	// below is what ends it. Name that end first, as the drain names what it could not wait out:
	// once the context is cancelled, an end nobody named reads as the session's cancellation
	// (finishJob). Under the lock that closes the registration gate, so none can start in between.
	service, overBudget := b.drainReasonsLocked()
	for _, job := range b.jobs {
		if job.status != bgStatusRunning || job.killReason != "" {
			continue
		}
		job.killReason = overBudget
		if job.kind == bgKindService {
			job.killReason = service
		}
	}
	b.stopping = true
	stopShutdownDrain := b.stopShutdownDrain
	for id, s := range b.live {
		s.cancel()
		delete(b.live, id)
		b.releaseHold(id)
	}
	b.monitorsLive.Add(-int64(len(b.monitors)))
	b.monitors = map[string]engineMonitor{}
	workflowIDs := make([]string, 0, len(b.workflows))
	for id := range b.workflows {
		workflowIDs = append(workflowIDs, id)
	}
	b.mu.Unlock()
	for _, id := range workflowIDs {
		b.finishWorkflowTranscript(id, "stopped")
	}
	if stopShutdownDrain != nil {
		stopShutdownDrain()
	}
	if b.cancel != nil {
		b.cancel() // ends watchJSONL (and anything else bound to b.ctx)
	}
	b.wg.Wait()
}

func (b *bgTailer) tail(ctx context.Context, toolUseID, shellID string, readOutput func() (string, int64)) {
	tk := time.NewTicker(bgPollInterval)
	defer tk.Stop()
	var last string
	read := func() {
		s, size := readOutput()
		if s == "" {
			return // file not there yet / transient — try again next tick
		}
		// Whether the output moved, which for a runner-hosted job is the fact its freshness is made
		// of: recorded before the event so a reader that sees the output also sees the job as moving.
		// Judged by how far the file has grown since it was last seen, not by this tail's own memory —
		// so the first read of a tail that starts over is not new output, and a job adopted across a
		// self-update keeps the silence it had (noteOutput).
		b.noteOutput(toolUseID, size)
		if s == last {
			return // unchanged — don't spam an identical snapshot
		}
		last = s
		b.emit(evBackgroundOutput, map[string]interface{}{
			"shellId": shellID, "toolUseId": toolUseID, "content": s,
		})
	}
	read() // emit an initial snapshot promptly rather than waiting a full tick
	for {
		select {
		case <-ctx.Done():
			return
		case <-tk.C:
			read()
		}
	}
}

// bgTaskFromNotification parses a <task-notification> user message into a durable
// background_task event and stops the tail on a terminal status. Returns true if the string
// was a task-notification (so the caller skips the normal user-message handling).
func bgTaskFromNotification(s string, emit emitFn, bg *bgTailer) bool {
	if !strings.Contains(s, "<task-notification>") {
		return false
	}
	get := func(re *regexp.Regexp) string {
		if m := re.FindStringSubmatch(s); m != nil {
			return strings.TrimSpace(m[1])
		}
		return ""
	}
	notifiedID := get(bgNotifToolUse)
	status := get(bgNotifStatus)
	terminal := isTerminalBgStatus(status)
	toolUseID := notifiedID
	// dedupeKey identifies this notification for the seen and terminal sets. It is the reported id,
	// plus the call the notification itself named when the two differ: a background Agent stops once
	// per run, and a run revived by SendMessage ends under its own call, so each of those ends is
	// reported once (a stdout and a transcript copy are byte-identical and share the key) without
	// the revived run's end being swallowed as a repeat of the earlier one.
	dedupeKey := toolUseID
	if bg != nil && terminal {
		if launch := bg.agentLaunch(get(bgNotifTaskID)); launch != "" && launch != notifiedID {
			toolUseID = launch
			dedupeKey = launch + "\x00" + notifiedID
		}
	}
	if bg != nil && toolUseID != "" {
		// Skip a notification we've already turned into an event (the same <task-notification>
		// reaches us via both the stdout stream and the transcript tail — see watchJSONL).
		if !bg.markSeen(dedupeKey, status) {
			return true
		}
		// A shell already reported as killed with its engine must not terminalize twice.
		if terminal && !bg.markTerminal(dedupeKey) {
			return true
		}
	}
	ended := map[string]interface{}{
		"shellId":    get(bgNotifTaskID),
		"toolUseId":  toolUseID,
		"status":     status,
		"summary":    get(bgNotifSummary),
		"outputFile": get(bgNotifFile),
	}
	// A background agent or workflow ends with the last progress relayed for it, so what it did —
	// which agents ran, how far each got — outlives the live-only frames that reported it.
	if bg != nil && toolUseID != "" && terminal {
		bg.finishWorkflowTranscript(toolUseID, status)
		if p := bg.takeTaskProgress(toolUseID); p != nil {
			ended["progress"] = p
		}
	}
	emit(evBackgroundTask, ended)
	if bg != nil && toolUseID != "" && terminal {
		bg.stop(toolUseID)
	}
	return true
}

// isTerminalBgStatus reports whether a <task-notification> status ends the shell's life
// (mirrors the server's own terminal set in runner-api.controller).
func isTerminalBgStatus(status string) bool {
	switch status {
	case "completed", "failed", "killed", "stopped":
		return true
	}
	return false
}

func asString(v interface{}) string {
	s, _ := v.(string)
	return s
}

// watchJSONL tails Claude's own session transcript for <task-notification> user messages and
// turns each into a background_task event — the reliable "this background process finished"
// signal for agent Bash(run_in_background) shells (and sub-agents).
//
// Why the stdout stream isn't enough: when a background shell finishes, Claude records the
// notification in its transcript (~/.claude/projects/<cwd>/<sessionUUID>.jsonl) promptly — even
// while the session sits idle between turns — but it only *streams* that notification to stdout
// when it's consumed at the start of the next turn. So a shell that completes while the user is
// away is written here yet never reaches the runner's stdout reader, leaving Session.runningBgShells
// (and the "Background processes" tray) stuck at "N running" until the next turn, which may never
// come. Reading the transcript closes that gap. Emissions are de-duped against the stdout path via
// the shared seen set, so a notification delivered both ways produces one event.
//
// The first pass reads the whole file (self-healing any shell already stale from a prior runner);
// later passes read only what was appended. Bound to ctx, the session context or a shorter one — it stops with the run.
func (b *bgTailer) watchJSONL(ctx context.Context, sessionUUID, configDir string) {
	if sessionUUID == "" {
		return
	}
	tk := time.NewTicker(bgPollInterval)
	defer tk.Stop()
	var path string
	var offset int64
	for {
		if path == "" {
			path = findClaudeTranscriptIn(configDir, sessionUUID) // may not exist until the first turn writes it
		}
		if path != "" {
			offset = b.scanTranscript(path, offset)
		}
		select {
		case <-ctx.Done():
			return
		case <-tk.C:
		}
	}
}

// scanTranscript reads newline-terminated JSONL entries from offset to EOF, emitting a
// background_task for each new <task-notification>, and returns the offset past the last complete
// line (a partial trailing line is left to be re-read on the next tick). A shrunken file (rotated
// or truncated on resume) is rescanned from the start.
func (b *bgTailer) scanTranscript(path string, offset int64) int64 {
	f, err := openRegularFile(path)
	if err != nil {
		return offset
	}
	defer f.Close()
	if fi, err := f.Stat(); err == nil && fi.Size() < offset {
		offset = 0
	}
	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return offset
	}
	r := bufio.NewReaderSize(f, transcriptReadBuffer)
	completeOffset := offset
	var line []byte
	var lineBytes int64
	truncated := false
	for {
		select {
		case <-b.ctx.Done():
			return completeOffset
		default:
		}
		fragment, readErr := r.ReadSlice('\n')
		lineBytes += int64(len(fragment))
		if !truncated {
			remaining := transcriptRelevantLineCap - len(line)
			if remaining > 0 {
				if len(fragment) <= remaining {
					line = append(line, fragment...)
				} else {
					line = append(line, fragment[:remaining]...)
					truncated = true
				}
			} else {
				truncated = true
			}
		}
		switch {
		case readErr == nil:
			completeOffset += lineBytes
			if !truncated {
				b.notificationFromLine(string(line))
			}
			line = line[:0]
			lineBytes = 0
			truncated = false
		case errors.Is(readErr, bufio.ErrBufferFull):
			continue
		default:
			// EOF leaves a partial trailing entry unconsumed for the next tick.
			return completeOffset
		}
	}
}

// notificationFromLine emits a background_task if the JSONL entry is a user message carrying a
// <task-notification> (de-duped via bgTaskFromNotification's shared seen set).
func (b *bgTailer) notificationFromLine(line string) {
	// An async Agent's ack precedes its notifications in the transcript, so a first full pass
	// learns every launch before the notifications that need it.
	if strings.Contains(line, asyncAgentAckPrefix) {
		b.agentLaunchFromLine(line)
	}
	if !strings.Contains(line, "task-notification") {
		return // cheap pre-filter before the JSON parse
	}
	if txt := userTextFromJSONL(line); strings.Contains(txt, "<task-notification>") {
		bgTaskFromNotification(txt, b.emit, b)
	}
}

// agentLaunchFromLine records the launches a top-level transcript entry's tool_results acknowledge
// (noteAgentLaunch). A sidechain entry is a sub-agent's own, and its launches are not the parent's.
func (b *bgTailer) agentLaunchFromLine(line string) {
	var entry struct {
		Type        string `json:"type"`
		IsSidechain bool   `json:"isSidechain"`
		Message     struct {
			Content json.RawMessage `json:"content"`
		} `json:"message"`
	}
	if json.Unmarshal([]byte(line), &entry) != nil || entry.Type != "user" || entry.IsSidechain {
		return
	}
	var blocks []struct {
		Type      string      `json:"type"`
		ToolUseID string      `json:"tool_use_id"`
		Content   interface{} `json:"content"`
	}
	if json.Unmarshal(entry.Message.Content, &blocks) != nil {
		return
	}
	for _, bl := range blocks {
		if bl.Type == "tool_result" {
			b.noteAgentLaunch(bl.ToolUseID, bl.Content)
		}
	}
}

// userTextFromJSONL pulls the text of a transcript entry's `message.content`, which Claude writes
// either as a plain string or as an array of content blocks.
func userTextFromJSONL(line string) string {
	var entry struct {
		Message struct {
			Content json.RawMessage `json:"content"`
		} `json:"message"`
	}
	if json.Unmarshal([]byte(line), &entry) != nil {
		return ""
	}
	var s string
	if json.Unmarshal(entry.Message.Content, &s) == nil {
		return s
	}
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(entry.Message.Content, &blocks) == nil {
		var sb strings.Builder
		for _, bl := range blocks {
			if bl.Type == "text" {
				sb.WriteString(bl.Text)
				sb.WriteByte('\n')
			}
		}
		return sb.String()
	}
	return ""
}

// findClaudeTranscript resolves the transcript path for a Claude session by its UUID. Globbing
// on the filename avoids reproducing Claude's cwd→directory escaping; the UUID is unique.
func findClaudeTranscript(sessionUUID string) string {
	base, err := effectiveClaudeConfigDir(os.Environ(), "")
	if err != nil {
		return ""
	}
	return findClaudeTranscriptIn(base, sessionUUID)
}

// findClaudeTranscriptIn is findClaudeTranscript within one config directory: the account a session
// runs on keeps its transcript in that account's directory.
func findClaudeTranscriptIn(base, sessionUUID string) string {
	matches, _ := filepath.Glob(filepath.Join(base, "projects", "*", sessionUUID+".jsonl"))
	if len(matches) > 0 {
		return matches[0]
	}
	return ""
}
