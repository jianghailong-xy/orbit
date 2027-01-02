package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

type codexRPCError struct {
	Code    int         `json:"code"`
	Message string      `json:"message"`
	Data    interface{} `json:"data,omitempty"`
}

type codexRPCMessage struct {
	ID     interface{}     `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
	Params json.RawMessage `json:"params,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  *codexRPCError  `json:"error,omitempty"`
}

// codexRPCCallError is the app-server's JSON-RPC error answer to one request: a server that answered no,
// as distinct from a request that never got an answer.
type codexRPCCallError struct {
	method  string
	message string
}

func (e *codexRPCCallError) Error() string {
	return e.method + ": " + e.message
}

type codexInstructionMode uint8

const (
	codexInstructionsUserInput codexInstructionMode = iota
	codexInstructionsInjectItems
	codexInstructionsAdditionalContext
)

// codexClientName is the name a session's codex app-server is initialized with, which codex carries as
// the `originator` header and the product token of its User-Agent on every model request. It is the
// official CLI's own name, not Orbit's, so a session on a pool gateway reaches the model backend with
// the identity a stock CLI sends there. The version segment codex appends is codex's own, and
// codexInstructionModeForUserAgent reads only that segment, so the name here does not affect it.
const codexClientName = "codex_cli_rs"

// codexApprovalFn answers one inbound approval request. nil keeps the fail-closed behaviour that
// predates the bridge, which is also what the protocol tests exercise.
type codexApprovalFn func(context.Context, codexApprovalRequest, map[string]interface{}) bool

type codexAppServer struct {
	cmd     *exec.Cmd
	ctx     context.Context // cancelled with the process; bounds a pending approval poll
	cancel  context.CancelFunc
	stdin   io.WriteCloser
	ioWg    sync.WaitGroup
	approve codexApprovalFn
	emit    emitFn

	writeMu sync.Mutex
	mu      sync.Mutex
	nextID  int64
	pending map[string]chan codexRPCMessage
	// stdoutErr is set before done/pending are closed so a request interrupted by a
	// framing or pipe error reports that cause instead of the generic process closure.
	stdoutErr error

	notifications chan codexRPCMessage
	done          chan struct{}
	doneOnce      sync.Once
	// sideThreads routes the notifications of a thread Orbit opened for itself — the naming thread
	// (codex_naming.go) — to the one goroutine waiting on it, rather than to the session's handler,
	// which drops every thread but the session's own. Guarded by mu.
	sideThreads map[string]chan codexRPCMessage
	// orbitMCP is whether this process was started with Orbit's own MCP server
	// (codexOrbitMCPServer), which a side thread turns off for itself.
	orbitMCP bool
	// consentScope tells this process's JSON-RPC ids from another's (mcpConsentToolUseID).
	consentScope string
	// windowsSandbox is the sandbox this process runs commands in on Windows (codex_windows_sandbox.go).
	windowsSandbox codexWindowsSandbox

	orbitExecutable string
	// resetNotePending says the conversation was compacted or resumed since the last turn/start: the next one leads
	// with orbitContextResetNote (context_reset_note.go).
	resetNotePending    atomic.Bool
	instructionMode     codexInstructionMode
	instructionMu       sync.Mutex
	contextGeneration   uint64
	contextRefreshEpoch uint64
	contextNeedsRefresh bool

	// Set from stderr when Codex died bringing up its SQLite state. Read after close() joins the reader.
	stateInitFailed atomic.Bool

	// engineVersion is the Codex version its initialize answer names (codexVersionFromUserAgent), for the
	// session's Agent Tools report.
	engineVersion string
	// The latest startup state Codex reported for Orbit's own MCP server (mcpServer/startupStatus/updated),
	// read off the wire before the notification channel so that none is dropped, and who is told of the
	// next one (onOrbitMCP, which the session's Agent Tools report sets). Guarded by mu.
	orbitMCPState string
	orbitMCPError string
	onOrbitMCP    func(state, errText string)

	// Set the first time this build answers a turn/steer with "unknown variant", which is the
	// authoritative signal that it predates the method. It is a property of the process, not of
	// a version guess, so once it is set no later steer spends a round trip finding out again
	// (docs/codex-turn-steer-contract.md §5.2).
	steerUnsupported atomic.Bool

	// handoff leads the first turn/start of a thread started for a claim that seeds from Orbit's record
	// (session_handoff.go); nil for any other claim.
	handoff *sessionHandoff
}

type codexAppActiveTurn struct {
	orbitTurnID         string
	codexTurnID         string
	startSent           bool
	finishing           bool
	interruptRequested  bool
	interruptSent       bool
	runtimeAcknowledged bool
	result              codexTurnResult
	fullText            strings.Builder
	deltaText           strings.Builder
	thinkText           strings.Builder
	// steers: the mid-turn messages written into this turn, keyed by the Orbit turn id sent as
	// clientUserMessageId — the only key Codex echoes back (codex_steer.go).
	steers map[string]*codexSteerDelivery
	// prepared is the input turn/start was sent, kept so a capacity retry replays it unchanged.
	prepared *codexPreparedTurn
	// capacityRetries counts the replays spent on "at capacity" (codexCapacityRetryDelays).
	capacityRetries int
	// retryWake is open while a capacity retry waits out its backoff; an interrupt closes it so
	// the wait ends at once instead of holding a Stop or an `end` for up to two minutes.
	retryWake chan struct{}
	// reviewAtCapacity: Codex's auto_review approvals reviewer could not review an action of this
	// turn because its model was at capacity. Codex then refuses the action and tells the model
	// not to go on without asking, so the turn ends normally with its work undone — replayed
	// like a turn that failed "at capacity" itself, which has the action reviewed again.
	reviewAtCapacity bool
}

type codexCapacityRetry struct {
	// reviewAtCapacity: replayed for an auto review that found its model at capacity, rather than
	// for the turn's own failure.
	reviewAtCapacity bool
	orbitTurnID      string
	prepared         codexPreparedTurn
	attempt          int
	delay            time.Duration
	wake             chan struct{}
	openSteers       []string
}

// beginCodexCapacityRetry turns a finalize of a turn that failed "at capacity" — or that ended
// after an auto review of one of its actions found the reviewer's model at capacity — into a replay
// of the same turn, while retries remain: the active turn goes back to its not-yet-started state — no
// Codex turn id, so an interrupt in the backoff finalizes it as interrupted rather than addressing
// a turn that is over — and the reply text the failed attempt left behind is dropped. Steers the
// failed attempt still held are claimed for the caller to answer: Codex discarded them with it.
func beginCodexCapacityRetry(activeMu *sync.Mutex, active **codexAppActiveTurn, result codexTurnResult, threadID string) (codexCapacityRetry, bool) {
	activeMu.Lock()
	defer activeMu.Unlock()
	a := *active
	if a == nil || a.finishing || a.interruptRequested || a.prepared == nil || a.capacityRetries >= len(codexCapacityRetryDelays) {
		return codexCapacityRetry{}, false
	}
	status, errText := result.Status, result.Error
	if status == "" {
		status = a.result.Status
	}
	if errText == "" {
		errText = a.result.Error
	}
	turnAtCapacity := status == stFailed && isCodexCapacityError(errText)
	// A turn that failed for some other reason keeps that failure: replaying it would only
	// repeat it.
	reviewAtCapacity := a.reviewAtCapacity && status == stSucceeded
	if !turnAtCapacity && !reviewAtCapacity {
		return codexCapacityRetry{}, false
	}
	retry := codexCapacityRetry{
		reviewAtCapacity: !turnAtCapacity,
		orbitTurnID:      a.orbitTurnID,
		prepared:         *a.prepared,
		attempt:          a.capacityRetries + 1,
		delay:            codexCapacityRetryDelays[a.capacityRetries],
		wake:             make(chan struct{}),
		openSteers:       takeOpenCodexSteers(a),
	}
	a.capacityRetries++
	a.reviewAtCapacity = false
	a.retryWake = retry.wake
	a.codexTurnID = ""
	a.startSent = false
	a.interruptSent = false
	a.result = codexTurnResult{Status: stSucceeded, Subtype: "completed", RuntimeSessionID: threadID}
	a.fullText.Reset()
	a.deltaText.Reset()
	a.thinkText.Reset()
	return retry, true
}

type codexAppTurnSnapshot struct {
	orbitTurnID string
	result      codexTurnResult
	fullText    string
	deltaText   string
	// openSteers: mid-turn messages this turn was still holding when it ended. Codex discards a
	// steer it never got to inject, silently, so they are this turn's to answer for.
	openSteers []string
}

// beginCodexAppTurnFinalize makes completion single-flight while deliberately
// leaving active non-nil. Shutdown waits for active to clear, so the supervisor
// cannot tear down the event/turn-ack contexts after Codex reports completion but
// before Orbit durably records it.
func beginCodexAppTurnFinalize(activeMu *sync.Mutex, active **codexAppActiveTurn) (*codexAppActiveTurn, codexAppTurnSnapshot, bool) {
	activeMu.Lock()
	defer activeMu.Unlock()
	if *active == nil || (*active).finishing {
		return nil, codexAppTurnSnapshot{}, false
	}
	a := *active
	a.finishing = true
	return a, codexAppTurnSnapshot{
		orbitTurnID: a.orbitTurnID,
		result:      a.result,
		fullText:    a.fullText.String(),
		deltaText:   a.deltaText.String(),
		openSteers:  takeOpenCodexSteers(a),
	}, true
}

// mergeCodexFailure gives result what the turn gathered of its failure when its end said none of its own: the
// words and code of the error that came before it, and whether it did any work.
func mergeCodexFailure(result codexTurnResult, snapshot codexAppTurnSnapshot) codexTurnResult {
	if result.failureSaid == "" {
		result.failureSaid = snapshot.result.failureSaid
	}
	if result.failureCode == "" {
		result.failureCode = snapshot.result.failureCode
	}
	result.sawWork = result.sawWork || snapshot.result.sawWork
	return result
}

// codexTurnAdmission is §5.2's measurement of a Codex turn: no reply text, no item of work, no billed token.
func codexTurnAdmission(result codexTurnResult, snapshot codexAppTurnSnapshot) *bool {
	said := strings.TrimSpace(snapshot.fullText) != "" || strings.TrimSpace(snapshot.deltaText) != ""
	return turnAdmission(said || result.sawWork, result.Usage, 0)
}

// codexItemIsWork reports an item that is neither the conversation's text nor the model's reasoning: a command,
// an edit, a tool call — anything that means the turn got past admission.
func codexItemIsWork(item map[string]interface{}) bool {
	switch firstString(item, "type", "kind") {
	case "", "userMessage", "agentMessage", "reasoning":
		return false
	}
	return true
}

func finishCodexAppTurnFinalize(activeMu *sync.Mutex, active **codexAppActiveTurn, finishing *codexAppActiveTurn) {
	activeMu.Lock()
	if *active == finishing {
		*active = nil
	}
	activeMu.Unlock()
}

func runCodexAppServerSessionProcess(ctx context.Context, shutdownCtx context.Context, t *Transport, job *ClaimedSession, leaseGeneration, execDir, scratchDir string, emit emitFn, emitFor emitTurnFn, setTurn func(string), firstSpawn bool, bg *bgTailer, onRateLimits codexRateLimitSink, completeTurn turnCompleter, waitTurnPermit turnPermitWaiter, onLeaseLost leaseLossHandler) (string, bool, bool) {
	setTurn("")
	upDir := uploadsDir(job.SessionID)
	_ = os.MkdirAll(upDir, 0o755)

	processEnv := envWithAgent(job.Agent.Env)
	meta := readSessionMeta(filepath.Join(scratchDir, "meta.json"))
	state, err := codexStateFor(scratchDir, job, meta, processEnv, execDir)
	if err != nil {
		emit(evError, errorEvent("failed to prepare codex state: "+err.Error(), failureCodeEngineStateUnusable))
		return stFailed, true, false
	}
	if state.CodexHome != "" {
		// Once selected, both the SQLite partition and the rollout/config source
		// remain sticky. This prevents a later HOME change from backfilling a new
		// account's history into the existing partition. A credential-isolated
		// session's is the home of its own (isolatedCodexStateForEnv).
		processEnv = envWithValue(processEnv, "CODEX_HOME", state.CodexHome)
	}
	if job.Agent.ConditionRun {
		if refusal := codexConditionRunRulesRefusalFor(processEnv, execDir); refusal != "" {
			emit(evError, errorEvent(refusal, failureCodeSettingsNotEnforceable))
			return stFailed, true, false
		}
	}
	// Plan usage is kept per account slot. A session's rolling rate limits refresh the windows of the
	// slot it runs on and no other's; one on no slot's subscription keeps them out of every account's.
	var sessionRateLimits func(map[string]interface{})
	if slot, ok := codexSessionAccountSlot(job.Agent.Env, processEnv, execDir); ok && onRateLimits != nil {
		sessionRateLimits = func(snapshot map[string]interface{}) { onRateLimits(slot, snapshot) }
	}
	// Persist the layout before spawning. A pre-thread failure can leave a directory
	// behind; the marker prevents a later resume from mistaking shared state for an
	// old session-local runtime (or vice versa).
	writeSessionMetaWithCodexState(scratchDir, job, execDir, state.Layout, state.Partition, state.CodexHome)
	if state.Shared {
		if err := ensureSharedCodexStateReady(ctx, shutdownCtx, state, processEnv); err != nil {
			if ctx.Err() != nil || shutdownCtx.Err() != nil {
				return stCancelled, true, false
			}
			emit(evError, errorEvent("failed to initialize shared codex state: "+err.Error(), failureCodeEngineStateUnusable))
			return stFailed, true, false
		}
	}
	if state.Layout == codexStateLayoutIsolated {
		// A home of the session's own shares the runner's Windows sandbox SIDs (codex_windows_sandbox.go).
		seedCodexSandboxSIDs(state.CodexHome)
		defer keepCodexSandboxSIDs(state.CodexHome)
	}
	startupCtx, cancelStartup := contextUntilEither(ctx, shutdownCtx)
	app, startup, err := startReadyCodexAppServer(startupCtx, job.SessionID, state, func() (*codexAppServer, error) {
		return startCodexAppServer(ctx, job, execDir, state.Dir, processEnv, emit,
			func(approvalCtx context.Context, request codexApprovalRequest, params map[string]interface{}) bool {
				autoContext := codexAutoApprovalContextFor(execDir, upDir)
				if job.WT != nil && job.WT.RepoDir != "" {
					autoContext = codexAutoApprovalContextFor(execDir, upDir, job.WT.RepoDir)
				}
				return bridgeCodexApprovalWithContext(approvalCtx, t, job, request, params, autoContext)
			})
	})
	cancelStartup()
	if err != nil {
		if ctx.Err() != nil || shutdownCtx.Err() != nil {
			return stCancelled, true, false
		}
		failure := map[string]interface{}{"message": err.Error(), "detail": err.Error()}
		// The handshake ran out of time (codexConnectionInitTimeout, retried once): the engine did not come up.
		if errors.Is(err, context.DeadlineExceeded) {
			failure[failureCodeKey] = failureCodeEngineStartTimeout
		} else if code := errorCode(err); code != "" {
			failure[failureCodeKey] = code
		}
		emit(evError, failure)
		return stFailed, true, false
	}
	workerCtx, cancelWorkers := context.WithCancel(ctx)
	var asyncWg sync.WaitGroup
	defer func() {
		// Stop attachment preparation and RPC helpers first, then close the process
		// so every pending request/notification unblocks. No worker that can emit or
		// complete a turn may outlive this provider generation.
		cancelWorkers()
		app.close()
		asyncWg.Wait()
	}()

	// The session's Agent Tools report (agent_tools_report.go): Codex's own word on Orbit's MCP server, and
	// the playbooks skill handed to it as a skill root of this session's own. A root it does not take is
	// reported and changes nothing else: no step depends on the skill.
	agentTools := newCodexAgentTools(job, app, emit)
	if root := writeCodexManagedSkillRoot(scratchDir); root != "" {
		_, rootErr := app.request(ctx, "skills/extraRoots/set", map[string]interface{}{"extraRoots": []string{root}})
		agentTools.skillRoot(rootErr, root)
	} else {
		agentTools.skillRoot(nil, "")
	}
	app.listenOrbitMCP(agentTools.mcpStatus)

	// A resumed thread already carries the developer message an earlier generation
	// injected, and inject_items appends rather than replaces. Injecting again on every
	// warm restart / LRU reload would accumulate a copy of the agent context per
	// generation. Compaction still replays it through prepareInstructionContext.
	// The assumption only breaks for a thread first created under a different
	// instruction mode, which needs the engine to cross 0.125 mid-session; the
	// inject_items band is itself a narrow compatibility window, so prefer the
	// bounded transcript over a per-generation copy.
	// A claim that seeds from Orbit's record starts a new thread whatever thread it names, and its first turn carries
	// the handoff (session_handoff.go).
	app.handoff = newSessionHandoff(workerCtx, t, job, emit)
	resumedThread := job.RuntimeSessionID != "" && app.handoff == nil
	requestedThread := job.RuntimeSessionID
	threadID, replaced, err := app.startOrResumeThread(ctx, job, execDir, upDir)
	if err != nil {
		emit(evError, errorEvent("failed to start codex thread: "+err.Error(), errorCode(err)))
		return stFailed, true, false
	}
	if replaced {
		resumedThread = false
		emit(evSystem, codexConversationLostNotice(requestedThread))
	}
	if !resumedThread && app.currentInstructionMode() == codexInstructionsInjectItems {
		if err := app.injectAgentContext(ctx, threadID, job.Agent, job.sessionShape(app.orbitExecutable)); err != nil {
			// Some downstream builds can report a newer-looking user agent while
			// omitting the experimental method. Preserve discoverability through
			// the lower-priority user-input fallback instead of failing the session.
			logln("codex thread/inject_items unavailable; using user context:", err)
			app.setInstructionMode(codexInstructionsUserInput)
		}
	}
	job.RuntimeSessionID = threadID
	writeSessionMetaWithCodexState(scratchDir, job, execDir, state.Layout, state.Partition, state.CodexHome)
	emit(evSystem, app.windowsSandbox.record(map[string]interface{}{
		"subtype": "init", "sessionId": threadID, "provider": providerCodex, "runtime": "app-server",
		"lockWaitMs":  startup.lockWait.Milliseconds(),
		"handshakeMs": startup.handshake.Milliseconds(),
		"attempts":    startup.attempts,
	}))
	agentTools.carrier(app.currentInstructionMode())

	var activeMu sync.Mutex
	var active *codexAppActiveTurn
	// The Codex turn running whoever started it, and the Stop waiting on Codex (codex_stop.go).
	var stop codexStopState
	// answerStop writes a Stop's answer on the turn it was pressed on: Interrupted once Codex has
	// confirmed, the failure otherwise — the turn is still running and the person who pressed Stop
	// needs to know it did not take.
	answerStop := func(orbitTurnID string, err error) {
		if err != nil {
			emitFor(orbitTurnID, evError, map[string]interface{}{"message": interruptFailureMessage(err)})
			return
		}
		emitFor(orbitTurnID, evInterrupt, map[string]interface{}{})
	}
	// The generation's inbox: what fetches its turns, and the turnIds being processed.
	inbox := newInboxPoller(t, job.SessionID, leaseGeneration)
	inbox.holdTurns(waitTurnPermit, job, completeTurn) // a turn waiting for its permit does not stop the inbox being read
	defer inbox.close()

	steerDispatch := &codexSteerDispatcher{
		app: app, t: t, job: job, threadID: threadID,
		activeMu: &activeMu, active: &active, emitFor: emitFor, completeTurn: completeTurn,
		// Read once per generation rather than on each delivery, as a Claude process reads it once.
		fileWritten: fileWrittenReport,
	}

	// sendTurn sends the active turn's turn/start; assigned below, once what it calls exists.
	var sendTurn func(orbitTurnID string, prepared codexPreparedTurn)
	// turnStart is closed once sendTurn is done with the turn/start it sent last, its failure reported included.
	// Guarded by activeMu.
	var turnStart chan struct{}
	// An engine that exits with a turn/start unanswered fails that turn. sendTurn reports it, unless workerCtx is
	// cancelled, which is how it knows a detach, whose turn is handed out again. So the report goes first here, ahead
	// of the cleanup above that cancels workerCtx: whichever of the two saw the exit first used to decide whether the
	// turn failed or its message was sent to the engine a second time.
	defer func() {
		select {
		case <-app.done:
		default:
			return
		}
		if ctx.Err() != nil || shutdownCtx.Err() != nil {
			return
		}
		activeMu.Lock()
		sent := turnStart
		activeMu.Unlock()
		if sent != nil {
			<-sent
		}
	}()

	// retryAtCapacity replays a turn that failed "at capacity", or whose auto review did,
	// instead of finalizing it, after a backoff an interrupt cuts short. Every Codex turn of the
	// session ends through finalizeActive, so all of them get it.
	retryAtCapacity := func(result codexTurnResult) bool {
		retry, ok := beginCodexCapacityRetry(&activeMu, &active, result, threadID)
		if !ok {
			return false
		}
		for _, steerTurnID := range retry.openSteers {
			steerDispatch.fail(steerTurnID, errCodexSteerDropped)
		}
		what := "codex model at capacity for"
		if retry.reviewAtCapacity {
			what = "codex auto review model at capacity for"
		}
		logln(what, job.SessionID+"; retrying turn", retry.orbitTurnID,
			fmt.Sprintf("in %s (retry %d of %d)", retry.delay, retry.attempt, len(codexCapacityRetryDelays)))
		asyncWg.Add(1)
		go func() {
			defer asyncWg.Done()
			timer := time.NewTimer(retry.delay)
			defer timer.Stop()
			select {
			case <-timer.C:
			case <-retry.wake:
			case <-workerCtx.Done():
				return
			}
			sendTurn(retry.orbitTurnID, retry.prepared)
		}()
		return true
	}

	finalizeActive := func(result codexTurnResult) {
		if retryAtCapacity(result) {
			return
		}
		a, snapshot, ok := beginCodexAppTurnFinalize(&activeMu, &active)
		if !ok {
			return
		}
		// Every steer this turn was still holding is answered before the turn itself is, and
		// individually: a failed turn seals the session's event stream, so a report filed after
		// that settlement would be dropped and the message would go unaccounted for in the one
		// place a person reads.
		for _, steerTurnID := range snapshot.openSteers {
			steerDispatch.fail(steerTurnID, errCodexSteerDropped)
		}
		if result.Status == "" {
			result.Status = snapshot.result.Status
		}
		if result.Subtype == "" {
			result.Subtype = snapshot.result.Subtype
		}
		if result.Result == "" {
			result.Result = snapshot.result.Result
		}
		if result.Result == "" {
			result.Result = strings.TrimSpace(snapshot.fullText)
		}
		if result.Result == "" {
			result.Result = strings.TrimSpace(snapshot.deltaText)
		}
		if result.Error == "" {
			result.Error = snapshot.result.Error
		}
		if result.Usage == nil {
			result.Usage = snapshot.result.Usage
		}
		result = mergeCodexFailure(result, snapshot)

		if result.Status == "" {
			result.Status = stSucceeded
		}
		if result.Subtype == "" {
			result.Subtype = "completed"
		}
		if result.Status == stFailed && result.Result == "" {
			result.Result = result.Error
		}
		// A Stop pressed on this turn is answered by how it ended, ahead of its end: Interrupted
		// when it was, nothing more when it ended on its own first.
		if orbitTurnID, ok := takeCodexStop(&activeMu, &stop, snapshot.orbitTurnID, false); ok && result.Status == stInterrupted {
			answerStop(orbitTurnID, nil)
		}
		emit(evTurnEnd, codexTurnEndPayload(result, 1, 0, job))
		liveFiles, livePatches := liveDiff(job.WT)
		liveBaseSha := job.WT.baseSha()
		if err := completeTurn(TurnCompleteRequest{
			TurnID:           snapshot.orbitTurnID,
			Status:           result.Status,
			Result:           result.Result,
			Error:            codexTurnError(result),
			Subtype:          result.Subtype,
			NumTurns:         1,
			CostUsd:          0,
			Usage:            result.Usage,
			RuntimeSessionID: currentRuntimeSessionID(job),
			IsolationStatus:  job.IsolationStatus,
			ChangedFiles:     liveFiles,
			ChangedDiff:      livePatches,
			BaseSha:          liveBaseSha,
			WorktreeDirty:    worktreeIsDirty(job.WT),
			BranchSha:        effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
			BranchMerged:   branchMergedInto(job.WT),
			WorktreeBranch: currentBranch(job.WT),
		}.withFailure(codexTurnFailureOf(result), codexTurnAdmission(result, snapshot)).withFailureCode(result.orbitCode).promptTaken(), workerCtx); err != nil {
			logln("turn-complete failed for", job.SessionID+":", err)
		}
		finishCodexAppTurnFinalize(&activeMu, &active, a)
		inbox.clearInflight(snapshot.orbitTurnID)
		setTurn("")
	}

	// Codex's answer to turn/interrupt settles the Stop waiting on it, whichever way it went; it
	// leaves nothing in flight either way, so a Stop after a refused or unanswered one asks again.
	sendInterrupt := func(codexTurnID string) {
		if codexTurnID == "" {
			return
		}
		asyncWg.Add(1)
		go func(turnID string) {
			defer asyncWg.Done()
			deadline := time.Now().Add(codexInterruptTimeout)
			reqCtx, cancel := context.WithDeadline(workerCtx, deadline)
			defer cancel()
			_, err := app.request(reqCtx, "turn/interrupt", map[string]interface{}{"threadId": threadID, "turnId": turnID})
			if err != nil && workerCtx.Err() != nil {
				// The process is going away; its teardown owns that account.
				return
			}
			forgetCodexInterrupt(&activeMu, &active, &stop, turnID)
			if err != nil {
				logln("codex turn/interrupt failed for", job.SessionID+":", err)
				if errors.Is(err, context.DeadlineExceeded) {
					err = fmt.Errorf("Codex did not confirm it within %s", codexInterruptTimeout)
				} else if awaitCodexTurnEnd(workerCtx, &activeMu, &stop, turnID, deadline) {
					// Refused because the turn ended on its own: its end answered the Stop
					// (finalizeActive, or the hook for a turn Codex started itself), with the
					// marker if it ended interrupted. No failure to tell; nothing left waiting.
					takeCodexStop(&activeMu, &stop, "", true)
					return
				} else if workerCtx.Err() != nil {
					return
				}
			}
			if orbitTurnID, ok := takeCodexStop(&activeMu, &stop, "", true); ok {
				answerStop(orbitTurnID, err)
			}
		}(codexTurnID)
	}

	recordCodexTurnID := func(orbitTurnID, codexTurnID string) {
		interruptID, acknowledgedOrbitID := markCodexAppTurnStarted(
			&activeMu, &active, orbitTurnID, codexTurnID,
		)
		if acknowledgedOrbitID != "" {
			emitFor(acknowledgedOrbitID, evUserDelivery, map[string]interface{}{
				"turnId": acknowledgedOrbitID, "delivery": string(deliveryAcknowledged),
			})
		}
		sendInterrupt(interruptID)
	}

	// Resolved from the env the app-server process was spawned with, so it tracks the same
	// CODEX_HOME the tool writes under (see codexGeneratedImagesDir).
	genImagesDir := codexGeneratedImagesDir(processEnv, execDir)

	asyncWg.Add(1)
	go func() {
		defer asyncWg.Done()
		// app-server reports token usage mid-turn (thread/tokenUsage/updated), but the figure
		// only leaves the runner on turn_end — report it to the clients' gauge as it moves.
		var ctxPing contextPinger
		for {
			select {
			case <-workerCtx.Done():
				return
			case <-app.done:
				return
			case msg := <-app.notifications:
				// A turn Codex started itself has no Orbit turn to finalize: a Stop pressed on it is
				// answered here, by how it ended.
				if ended, interrupted := trackCodexRunningTurn(threadID, msg, &activeMu, &stop); ended {
					if orbitTurnID, ok := takeCodexStop(&activeMu, &stop, "", false); ok && interrupted {
						answerStop(orbitTurnID, nil)
					}
				}
				handleCodexAppNotificationWithImageFallback(threadID, msg, emit, &activeMu, &active, finalizeActive, func(codexTurnID string) {
					recordCodexTurnID("", codexTurnID)
				}, func(text string) string {
					return rewriteLocalMarkdownImages(workerCtx, t, job.SessionID, text, []string{execDir, upDir, genImagesDir})
				}, func(path string) string {
					staged := stageCodexGeneratedImage(path, genImagesDir, upDir)
					if staged == "" {
						return ""
					}
					return fmt.Sprintf("![generated image](%s)", staged)
				}, sessionRateLimits, steerDispatch.acknowledge)
				activeMu.Lock()
				tokens := 0
				if active != nil {
					tokens = active.result.ContextTokens
				}
				activeMu.Unlock()
				ctxPing.ping(emit, tokens, job)
			}
		}
	}()

	pollCtx, pollCancel := context.WithCancel(workerCtx)
	defer pollCancel()
	asyncWg.Add(1)
	go func() {
		defer asyncWg.Done()
		select {
		case <-app.done:
			pollCancel()
		case <-shutdownCtx.Done():
			pollCancel()
		case <-workerCtx.Done():
		}
	}()

	// Steers are delivered off the inbox loop, which has to stay free to take `interrupt` and
	// `end` — a stop button that waits out a delivery is a broken stop button — but through a
	// single worker, so they reach Codex in the order the inbox handed them out. Codex inserts
	// them in arrival order, so two deliveries racing would reorder what the user wrote.
	steerQueue := make(chan *RunInboxResponse, codexSteerQueueDepth)
	asyncWg.Add(1)
	go func() {
		defer asyncWg.Done()
		// Whatever is still queued when this generation ends is answered rather than dropped:
		// the control plane never re-delivers a steer, so an unanswered one is simply gone.
		defer func() {
			for {
				select {
				case resp := <-steerQueue:
					steerDispatch.refuse(resp, errCodexSteerEngineGone)
				default:
					return
				}
			}
		}()
		for {
			select {
			case <-workerCtx.Done():
				return
			case resp := <-steerQueue:
				steerDispatch.deliver(workerCtx, resp)
			}
		}
	}()

	var namingOnce sync.Once
	startTurn := func(resp *RunInboxResponse, pendingShellCtx []string) {
		activeMu.Lock()
		if active != nil {
			activeMu.Unlock()
			emit(evError, map[string]interface{}{"message": "codex app-server already has an active turn"})
			inbox.clearInflight(resp.TurnID)
			setTurn("")
			return
		}
		active = &codexAppActiveTurn{
			orbitTurnID: resp.TurnID,
			result:      codexTurnResult{Status: stSucceeded, Subtype: "completed", RuntimeSessionID: threadID},
		}
		activeMu.Unlock()

		userEv := map[string]interface{}{"text": resp.Content}
		if refs := turnAttachmentRefs(resp.Attachments); len(refs) > 0 {
			userEv["attachments"] = refs
		}
		emit(evUser, userEv)

		respCopy := *resp
		shellCtx := append([]string(nil), pendingShellCtx...)
		asyncWg.Add(1)
		go func() {
			defer asyncWg.Done()
			prepared := prepareCodexTurn(workerCtx, t, job, &respCopy, shellCtx)
			if workerCtx.Err() != nil {
				return
			}
			emitAttachmentFailureNotice(emit, prepared.FailedAttachments)
			activeMu.Lock()
			if active != nil && active.orbitTurnID == respCopy.TurnID {
				active.prepared = &prepared
			}
			activeMu.Unlock()
			sendTurn(respCopy.TurnID, prepared)
		}()
	}

	sendTurn = func(orbitTurnID string, prepared codexPreparedTurn) {
		ok, interrupted := beginCodexAppTurnStart(&activeMu, &active, orbitTurnID)
		if !ok {
			return
		}
		if interrupted {
			finalizeActive(codexTurnResult{Status: stInterrupted, Subtype: "interrupted"})
			return
		}

		sent := make(chan struct{})
		defer close(sent)
		activeMu.Lock()
		turnStart = sent
		activeMu.Unlock()
		codexTurnID, err := app.startTurn(workerCtx, threadID, job, execDir, upDir, orbitTurnID, prepared.Prompt, prepared.ImagePaths)
		if err != nil {
			// Cleanup cancellation is a resumable detach, not a failed turn. In
			// particular, never synthesize FAILED after a shutdown drain timeout.
			if workerCtx.Err() != nil {
				return
			}
			activeMu.Lock()
			same := active != nil && active.orbitTurnID == orbitTurnID
			interrupted := same && active.interruptRequested
			activeMu.Unlock()
			if !same {
				return
			}
			if interrupted {
				finalizeActive(codexTurnResult{Status: stInterrupted, Subtype: "interrupted"})
				return
			}
			emit(evError, errorEvent("failed to start codex turn: "+err.Error(), errorCode(err)))
			finalizeActive(codexTurnResult{
				Status:    stFailed,
				Subtype:   "turn_start_failed",
				Error:     err.Error(),
				Result:    err.Error(),
				orbitCode: errorCode(err),
			})
			return
		}
		recordCodexTurnID(orbitTurnID, codexTurnID)
		// The opening turn is underway: name the session in a side thread of this same
		// app-server, once, when the control plane asked for it (codex_naming.go).
		if firstSpawn && !resumedThread && job.Naming != nil {
			namingOnce.Do(func() {
				asyncWg.Add(1)
				go func() {
					defer asyncWg.Done()
					nameCodexSession(workerCtx, t, app, job)
				}()
			})
		}
	}

	waitForIdle := func() {
		tk := time.NewTicker(150 * time.Millisecond)
		defer tk.Stop()
		// The owner's Update Now cuts the turn at once (stopDrainBudget); any other stop gives it the drain.
		deadline := time.After(stopDrainBudget(shutdownCtx, shutdownDrainTimeout))
		for {
			activeMu.Lock()
			idle := active == nil
			cut := ""
			if active != nil {
				cut = active.orbitTurnID
			}
			activeMu.Unlock()
			if idle {
				return
			}
			select {
			case <-tk.C:
			case <-deadline:
				// Marked interrupted, as the Claude drain marks its own (watchShutdownDrain): without it the
				// transcript stops mid-call with nothing to say why. The turn is not acked, so the control
				// plane hands it back as the continuation once the session is reclaimed.
				emitFor(cut, evInterrupt, stopInterruptPayload(shutdownCtx))
				if stoppingForUpdateNow(shutdownCtx) {
					logln("codex app-server update now for", job.SessionID+"; interrupting the turn in flight")
				} else {
					logln("codex app-server drain timeout for", job.SessionID)
				}
				return
			case <-ctx.Done():
				return
			}
		}
	}

	var pendingShellCtx []string
	for {
		select {
		case <-ctx.Done():
			return stCancelled, true, false
		case <-shutdownCtx.Done():
			pollCancel()
			waitForIdle()
			return stCancelled, true, false
		case <-app.done:
			select {
			case <-shutdownCtx.Done():
				return stCancelled, true, false
			default:
				return stFailed, false, false
			}
		default:
		}

		resp, err := inbox.next(pollCtx)
		if err != nil {
			if pollCtx.Err() != nil {
				continue
			}
			if isLeaseOwnershipError(err) {
				onLeaseLost(err)
			}
			return stCancelled, true, false
		}
		// A warm timer/LRU eviction may cancel the engine while its inbox
		// long-poll response is in flight. Never feed a newly-claimed message to
		// the process generation that just lost that race.
		if pollCtx.Err() != nil || ctx.Err() != nil {
			return stCancelled, true, false
		}

		switch resp.Kind {
		case "message":
			if !waitTurnPermit(ctx) {
				return stCancelled, true, false
			}
			setTurn(resp.TurnID)
			if !inbox.markInflight(resp.TurnID) {
				continue
			}
			startTurn(resp, pendingShellCtx)
			pendingShellCtx = nil

		case "steer":
			// A message meant to join the turn already running. Codex takes one natively —
			// turn/steer writes it into the turn in progress, which produces no second turn and
			// no reply of its own (codex_steer.go). It consumes no turn permit and never moves
			// the session's turn cursor: the turn it joins owns both.
			select {
			case steerQueue <- resp:
			default:
				steerDispatch.refuse(resp, errCodexSteerBacklogged)
			}

		case "shell":
			if !waitTurnPermit(ctx) {
				return stCancelled, true, false
			}
			if !inbox.markInflight(resp.TurnID) {
				continue
			}
			setTurn(resp.TurnID)
			if shCmd, isBg := shellTurnBackgroundCommand(resp); isBg {
				runShellTurnBackground(bg, execDir, scratchDir, shCmd, resp.TurnID, emit, job.Agent.Env)
				if err := completeTurn(TurnCompleteRequest{
					TurnID: resp.TurnID, Status: stSucceeded,
					Result: "started in background", Subtype: "shell",
					RuntimeSessionID: currentRuntimeSessionID(job),
					BranchSha:        effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
				}); err != nil {
					logln("shell turn-complete failed for", job.SessionID+":", err)
				}
			} else {
				// Off this goroutine, which goes on reading the inbox meanwhile: an interrupt stops the
				// command (shell_turn_stop.go). Whatever else is read waits for this turn to settle.
				var req TurnCompleteRequest
				var shellErr error
				inbox.readWhile(pollCtx, func() {
					req, shellErr = runSynchronousShellTurn(ctx, t, job, execDir, resp, emit, inbox)
				})
				if shellErr != nil {
					logln("executable shell start failed for", job.SessionID+":", shellErr)
					req = TurnCompleteRequest{TurnID: resp.TurnID, Status: stFailed, Result: shellErr.Error(), Subtype: "shell"}
				}
				if req.ShellOutput != nil {
					pendingShellCtx = append(pendingShellCtx,
						fmt.Sprintf("<bash-input>%s</bash-input>\n<bash-stdout>%s</bash-stdout>", resp.Content, *req.ShellOutput))
				}
				req.RuntimeSessionID = currentRuntimeSessionID(job)
				req.BranchSha = effectiveBranchSha(job.WT)
				if err := completeTurn(req); err != nil {
					logln("shell turn-complete failed for", job.SessionID+":", err)
				}
			}
			inbox.clearInflight(resp.TurnID)
			setTurn("")

		case "interrupt":
			// RunInterruptRequest.stopBackgroundWork — the composer's Stop ends this session's
			// background work with the turn; see bgTailer.stopBackgroundWork.
			stopBackgroundWorkForTurn(bg, resp)
			// Asked of Codex whether or not a turn of OURS is in flight: Codex also runs turns nobody
			// handed it, and those are the ones somebody reaches for Stop over. The marker is not
			// written here: it goes up once Codex confirms (answerStop), and a stop that does not
			// take says so instead.
			plan := planCodexStop(&activeMu, &active, &stop)
			switch {
			case plan.idle && inbox.stoppedShellTurn(resp):
				// The Stop ended a `!` shell command, and that turn carries its marker (shell_turn_stop.go).
			case plan.idle:
				// Nothing was stopped, which is not the Interrupted marker's to say — but the
				// person who pressed Stop still gets an answer.
				logln("stop for", job.SessionID, "found no codex turn running")
				emit(evSystem, codexStopNothingRunningPayload())
			case plan.beforeStart:
				// Codex never had the turn: finalizing it interrupted is the confirmation.
				finalizeActive(codexTurnResult{Status: stInterrupted, Subtype: "interrupted"})
			default:
				sendInterrupt(plan.interrupt)
			}

		case "reload":
			applyRuntimeReload(job, resp.Content)
			if applyProviderEnv(job, resp) {
				// Model and effort are per-turn request params, but the endpoint and key are
				// this app-server process's environment. Hand the outer loop a re-spawn so the
				// next turn actually reaches the provider the session was just moved to; the
				// thread id is on the job, so it comes back on the same conversation.
				return stCancelled, false, true
			}
			emit(evSystem, map[string]interface{}{"subtype": "resumed", "reason": "config_changed", "runtime": "app-server"})

		case "diff":
			liveFiles, livePatches := liveDiff(job.WT)
			liveBaseSha := job.WT.baseSha()
			if err := t.diffResult(job.SessionID, DiffResultRequest{
				ChangedFiles:  liveFiles,
				ChangedDiff:   livePatches,
				BaseSha:       liveBaseSha,
				WorktreeDirty: worktreeIsDirty(job.WT),
				BranchSha:     effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT),
				BranchMerged:   branchMergedInto(job.WT),
				WorktreeBranch: currentBranch(job.WT),
			}); err != nil {
				logln("diff-result failed for", job.SessionID+":", err)
			}

		case "end":
			codexTurnID, _ := requestCodexAppInterrupt(&activeMu, &active)
			sendInterrupt(codexTurnID)
			// A turn/completed notification may already be flushing turn_end and
			// /turn-complete on the notification goroutine. Keep the app-server and
			// its ack context alive until that finalizer clears active.
			waitForIdle()
			return stSucceeded, true, false
		}
	}
}

func requestCodexAppInterrupt(activeMu *sync.Mutex, active **codexAppActiveTurn) (string, bool) {
	activeMu.Lock()
	defer activeMu.Unlock()
	return requestCodexAppInterruptLocked(*active)
}

// requestCodexAppInterruptLocked marks a interrupted and returns the Codex turn to send
// turn/interrupt for, if one is to be sent now; beforeStart when the turn never reached Codex.
// interruptSent stays set only while a turn/interrupt is on its way (forgetCodexInterrupt), so a
// Stop after one that went unanswered or was refused sends another. Called with activeMu held.
func requestCodexAppInterruptLocked(a *codexAppActiveTurn) (string, bool) {
	if a == nil || a.finishing {
		return "", false
	}
	a.interruptRequested = true
	if a.retryWake != nil {
		close(a.retryWake)
		a.retryWake = nil
	}
	if !a.startSent && a.codexTurnID == "" {
		return "", true
	}
	if a.codexTurnID == "" || a.interruptSent {
		return "", false
	}
	a.interruptSent = true
	return a.codexTurnID, false
}

func markCodexAppTurnStarted(activeMu *sync.Mutex, active **codexAppActiveTurn, orbitTurnID, codexTurnID string) (string, string) {
	if codexTurnID == "" {
		return "", ""
	}
	activeMu.Lock()
	defer activeMu.Unlock()
	// !startSent: a capacity retry is waiting out its backoff, and this id names the attempt that
	// already failed.
	if *active == nil || (*active).finishing || !(*active).startSent {
		return "", ""
	}
	if orbitTurnID != "" && (*active).orbitTurnID != orbitTurnID {
		return "", ""
	}
	(*active).codexTurnID = codexTurnID
	acknowledgedOrbitID := ""
	if !(*active).runtimeAcknowledged {
		(*active).runtimeAcknowledged = true
		acknowledgedOrbitID = (*active).orbitTurnID
	}
	if !(*active).interruptRequested || (*active).interruptSent {
		return "", acknowledgedOrbitID
	}
	(*active).interruptSent = true
	return codexTurnID, acknowledgedOrbitID
}

func beginCodexAppTurnStart(activeMu *sync.Mutex, active **codexAppActiveTurn, orbitTurnID string) (bool, bool) {
	activeMu.Lock()
	defer activeMu.Unlock()
	if *active == nil || (*active).finishing || (*active).orbitTurnID != orbitTurnID {
		return false, false
	}
	(*active).retryWake = nil
	if (*active).interruptRequested {
		return true, true
	}
	(*active).startSent = true
	return true, false
}

func turnAttachmentRefs(atts []TurnAttachment) []map[string]interface{} {
	if len(atts) == 0 {
		return nil
	}
	refs := make([]map[string]interface{}, 0, len(atts))
	for _, att := range atts {
		refs = append(refs, map[string]interface{}{"id": att.ID, "mime": att.MimeType, "name": att.FileName})
	}
	return refs
}

// codexStderrIsExpectedRefusal recognizes the internal log Codex writes when a tool call was
// refused. Answering "decline" is the approval bridge working, not a fault, but Codex reports it
// at ERROR level and the runner mirrors stderr into the transcript — so a user who had just
// pressed Deny was shown a red Rust panic-looking line for the outcome they chose. The refusal
// itself stays visible: the tool card now reads "Denied — the command did not run".
//
// Deliberately narrow. It matches only a rejection that names the user, so a genuine exec failure
// (permissions, missing binary, sandbox) still reaches the transcript intact.
func codexStderrIsExpectedRefusal(line string) bool {
	if !strings.Contains(line, "ERROR") {
		return false
	}
	lower := strings.ToLower(line)
	return strings.Contains(lower, "rejected by user") || strings.Contains(lower, "rejected(\\\"rejected by user")
}

// codexStderrIsStateInitFailure recognizes Codex refusing to bring up the SQLite state it keeps
// under `sqlite_home`, which it reports on stderr and then exits — leaving the runner holding
// nothing but its own "codex app-server closed" from the unanswered initialize.
//
// This is the start failure worth retrying: Codex opens that home per process, so a start racing
// another one can lose a directory that is in fact healthy. Keyed on Codex's own line so that
// configuration, permission and data damage keep failing on the first attempt.
func codexStderrIsStateInitFailure(line string) bool {
	return strings.Contains(strings.ToLower(line), "failed to initialize sqlite state runtime")
}

// codexStderrDiagnostic recognizes diagnostics that do not prevent the app-server from serving
// turns. Keep this deliberately narrow: stderr is also where the runtime reports genuine startup
// and turn failures, and unknown lines must retain their existing treatment.
// The diagnostic is nested under `diagnostic` while `stderr` remains the compatibility field used
// by older clients and transcript exports.
//
// A failed model-catalog refresh is non-fatal whatever its cause: Codex logs it and keeps the
// catalog it already had. It refreshes again on every model request after a failure, so the line
// repeats through a session, and the turns themselves still complete.
func codexStderrDiagnostic(line string) (map[string]interface{}, bool) {
	lower := strings.ToLower(line)
	// Codex's sandbox setup logs this at ERROR and then runs with its bundled copy, so the turn
	// still works: a degraded sandbox, not a failed run. Matched on Codex's own sentence, not the
	// URL or the word "bubblewrap", so another sandbox line keeps its existing treatment.
	if strings.Contains(lower, "could not find bubblewrap on path") {
		return map[string]interface{}{
			"component":   "sandbox",
			"phase":       "startup",
			"severity":    "WARN",
			"impact":      "degraded",
			"recoverable": true,
			"code":        "bubblewrap_missing",
		}, true
	}
	tokenInvalidated := strings.Contains(lower, "token_invalidated") || strings.Contains(lower, "token has been invalidated")
	if strings.Contains(lower, "codex_models_manager") &&
		strings.Contains(lower, "failed to refresh available models") {
		if strings.Contains(lower, "401") && tokenInvalidated {
			return map[string]interface{}{
				"component":   "model_catalog",
				"phase":       "startup",
				"severity":    "WARN",
				"impact":      "degraded",
				"recoverable": true,
				"code":        "token_invalidated",
			}, true
		}
		// No phase: the refresh also runs in the middle of a turn, not only at startup.
		code := "refresh_failed"
		if strings.Contains(lower, "timed out") || strings.Contains(lower, "timeout") {
			code = "timeout"
		}
		return map[string]interface{}{
			"component":   "model_catalog",
			"severity":    "WARN",
			"impact":      "degraded",
			"recoverable": true,
			"code":        code,
		}, true
	}
	if strings.Contains(lower, "rmcp::transport::worker") &&
		strings.Contains(lower, "401") && tokenInvalidated {
		return map[string]interface{}{
			"component":   "mcp_transport",
			"phase":       "startup",
			"severity":    "WARN",
			"impact":      "degraded",
			"recoverable": true,
			"code":        "token_invalidated",
		}, true
	}
	return nil, false
}

// codexReadonlySubagentMode is the mode a read-only SubAgent's Codex child runs in, in place of plan. Plan on
// Codex refuses every command, and Codex reads a repository only through its shell, so a read-only child
// could read nothing. This mode runs every command in Codex's own read-only sandbox (no writes, no network)
// without asking. A session's plan mode keeps its meaning: only a child claim carries readonlySubagent, and
// only a scheduled CHECK_ONLY run's claim carries scheduledCheckOnly (codexScheduledCheckOnly).
const codexReadonlySubagentMode = "orbitReadonlySubagent"

// codexPermissionMode is the permission mode Codex is configured from for this claim.
func codexPermissionMode(job *ClaimedSession) string {
	// A condition run, and its read-only SubAgent, keep the mode they were claimed in (Default): Codex's read-only
	// sandbox runs every command unasked, and on Orbit Cloud with no sandbox at all (condition_run.go).
	if job.Agent.ConditionRun {
		return job.Agent.PermissionMode
	}
	if job.readonlySubagent || codexScheduledCheckOnly(job) {
		return codexReadonlySubagentMode
	}
	return job.Agent.PermissionMode
}

// codexScheduledCheckOnly is a scheduled CHECK_ONLY run's Plan session, as the control plane says on the
// claim (agent.scheduledCheckOnly). Under the `untrusted` policy every other Plan session runs on, Codex asks
// about every command, `ls` included, and Plan declines them all, so a check could fetch but not read its
// checkout. This one session runs in the read-only sandbox instead: commands run without asking, the OS
// refuses every write, the shell has no network, and the built-in web search still fetches
// (docs/scheduled-tasks-engine-modes.md §8).
func codexScheduledCheckOnly(job *ClaimedSession) bool {
	return job.Agent.ScheduledCheckOnly && job.Agent.PermissionMode == "plan"
}

// codexApprovalPolicy is the `approvalPolicy` Codex is started with, derived from the session's
// permission mode. This is what makes an "ask me first" mode mean that on Codex too: `untrusted`
// auto-approves only known-safe read-only commands and asks about everything else, which Orbit
// then routes to the same approval card Claude and Kimi use.
//
// Auto maps to `on-request` plus a workspace-write sandbox, which lets Codex route boundary
// crossings through its native reviewer before Orbit falls back to a human card. The approval
// bridge remains a compatibility fallback and automatically accepts routine requests inside the
// workspace.
//
// dontAsk deliberately stays on `never`. Orbit's Don't Ask is fail-closed ("deny anything not
// pre-approved"), but Codex is never handed an allowlist — so switching it to `untrusted` would
// deny every command in the mode agents default to, breaking task-launched runs wholesale. Codex
// therefore still does not enforce Don't Ask; the session payload says so (permissionSemantics)
// rather than the UI implying otherwise. Closing that gap needs an allowlist plumbed to Codex,
// which is a separate change.
func codexApprovalPolicy(permissionMode string) string {
	switch permissionMode {
	case "default", "acceptEdits", "plan":
		return "untrusted"
	case codexReadonlySubagentMode:
		// Nothing to ask: the read-only sandbox is the boundary (codexSandboxPolicy).
		return "never"
	case "auto":
		return "on-request"
	default:
		return "never"
	}
}

// codexApprovalsReviewer selects Codex's native automatic reviewer for Auto. `on-request`
// otherwise routes every eligible approval to the user; the reviewer keeps the boundary and
// risk checks in Codex while removing routine human interruptions. The request-level bridge
// remains the compatibility path for app-server builds without this reviewer.
func codexApprovalsReviewer(permissionMode string) string {
	if permissionMode == "auto" {
		return "auto_review"
	}
	return ""
}

// codexAutomaticApproval applies the parts of a permission mode that need no human, mirroring
// kimiAutomaticPermissionOption. The second result reports whether the mode decided at all;
// otherwise the request goes to the user.
func codexAutomaticApproval(permissionMode string, request codexApprovalRequest) (allowed, decided bool) {
	// Orbit's own tools, each recognized by its name in the operation catalogue, are consented to in every mode.
	// Every session may call them without a card (ALWAYS_ALLOWED_TOOLS, apiserver common/permission-mode.ts: the
	// rule Claude Code is given as its mcp__orbit__* allow rule), so a consent card would only ask the owner to let
	// Orbit talk to Orbit. What a call may do is decided by the gates behind it, each of which says what to do
	// instead, where a declined consent tells the model only that it was declined: a write that needs the owner
	// files its own card, Plan's refusal of a write is Orbit's Plan gate's (plan_gate.go), and bg_run's is the
	// background-job gate's (background_gate.go). Codex itself asks about an Orbit call only when its annotations
	// say it may destroy something or reach beyond Orbit (withCatalogAnnotations), so the consents that still reach
	// this are the destructive writes and bg_run.
	if request.mcpTool && request.server == codexOrbitMCPServer && catalogMCPTool(request.tool) {
		return true, true
	}
	if permissionMode == codexReadonlySubagentMode {
		// Under `never` Codex asks nothing about a command: each runs in the read-only sandbox, which refuses
		// writes and network. What still comes here asks to go beyond it (an escalation, a grant, an edit), or is
		// another server's tool, which could write: refused, as Plan refuses them.
		return false, true
	}
	// Codex has asked for MCP tool-call consent under the `never` policy the non-asking modes run on as
	// well (measured on 0.166; 0.167.2 answers it itself under full disk access, which is what those
	// modes run with). Decide any that still come here: a card in a mode that promises not to interrupt
	// would be a new prompt, and the task runs that mode exists for would wait on a human forever.
	if request.mcpTool && codexApprovalPolicy(permissionMode) == "never" {
		return true, true
	}
	// An Orbit consent whose tool could not be read (codexMCPConsentTool) is still Orbit's own server's, scoped to
	// this owner: Auto, which lets the model decide when to ask, answers it, and the modes whose point is being
	// consulted (Default, Accept Edits) put it on the card, as they do a third-party server's.
	if request.mcpTool && permissionMode == "auto" && request.server == codexOrbitMCPServer {
		return true, true
	}
	switch permissionMode {
	case "plan":
		// Plan mode is read-only by definition: nothing it proposes may execute or edit. That includes an Orbit
		// consent whose tool could not be read, which cannot be told apart from a write.
		return false, true
	case "acceptEdits":
		if request.fileChange {
			return true, true
		}
	}
	return false, false
}

// catalogMCPTool reports whether a name is one of the MCP tools the operation catalogue declares.
func catalogMCPTool(name string) bool {
	entry, declared := planGateTable()[name]
	return declared && entry.mcp
}

// bridgeCodexApproval answers one Codex approval request: the agent's own policy first, then a
// human via the same approval card the other runtimes use. Fails CLOSED on every error path —
// a control-plane outage must never auto-approve a command.
func bridgeCodexApproval(ctx context.Context, t *Transport, job *ClaimedSession, request codexApprovalRequest, params map[string]interface{}) bool {
	return bridgeCodexApprovalWithContext(ctx, t, job, request, params, codexAutoApprovalContext{})
}

func bridgeCodexApprovalWithContext(ctx context.Context, t *Transport, job *ClaimedSession, request codexApprovalRequest, params map[string]interface{}, autoContext codexAutoApprovalContext) bool {
	if ctx.Err() != nil || t == nil || job == nil {
		return false
	}
	if allowed, decided := codexAutomaticApproval(codexPermissionMode(job), request); decided {
		return allowed
	}
	if job.Agent.PermissionMode == "auto" {
		if allowed, decided := codexAutoApproval(request, params, autoContext); decided {
			return allowed
		}
	}
	input := map[string]interface{}{}
	if request.mcpTool {
		// The elicitation's own wording ("Allow the orbit MCP server to run tool …?") is what the
		// card should read; the rest of its params are transport detail.
		if message := firstString(params, "message"); message != "" {
			input["message"] = message
		}
		if meta := mapValue(params["_meta"]); meta != nil {
			if args, ok := meta["tool_params"]; ok {
				input["arguments"] = args
			}
		}
	}
	for _, key := range []string{"command", "cwd", "reason", "grantRoot"} {
		if value := firstString(params, key); value != "" {
			input[key] = value
		}
	}
	if command, ok := input["command"].(string); ok && job.Agent.ConditionRun {
		// The approval door matches a condition run's command exactly against its owner's diagnostic commands, as
		// written: hand it the command Codex's shell wrapper runs (condition_run.go).
		input["command"] = codexConditionRunCommand(command)
	}
	if len(input) == 0 {
		input["detail"] = params
	}
	approvalID, err := t.createApproval(ctx, job.SessionID, map[string]interface{}{
		"toolName":  request.toolName(),
		"input":     input,
		"toolUseId": firstNonEmpty(request.toolUseID, firstString(params, "itemId", "item_id")),
	})
	if err != nil {
		return false
	}
	// Poll without a wall-clock cap, as the MCP and Kimi bridges do: an unanswered approval is a
	// human who has not looked yet, not a denial. Cancelling the session cancels ctx and unblocks.
	decision, err := awaitApprovalDecision(ctx, t, job.SessionID, approvalID)
	return err == nil && decision.Status == "ALLOWED"
}

// codexStateHandshakeRetries is how many further starts Codex gets after dying on its SQLite
// state. Two collided starters only need one to step back, so a couple of short retries covers
// the contention this exists for, while a state directory that is genuinely broken still fails
// in seconds instead of minutes.
const codexStateHandshakeRetries = 2

func shouldRetryCodexHandshake(retriesLeft int, stateInitFailed bool, handshakeErr, sessionErr error) bool {
	return retriesLeft > 0 && sessionErr == nil && (stateInitFailed || errors.Is(handshakeErr, context.DeadlineExceeded))
}

type codexStartupTiming struct {
	lockWait, handshake time.Duration // totals across attempts, excluding cleanup and retry delays
	attempts            int
}

// spawn uses the session context so a ready process survives its handshake deadline.
func startReadyCodexAppServer(ctx context.Context, sessionID string, state codexStateSelection, spawn func() (*codexAppServer, error)) (*codexAppServer, codexStartupTiming, error) {
	var timing codexStartupTiming
	defer func() {
		logln("session", sessionID, "codex app-server startup", fmt.Sprintf("lockWaitMs=%d handshakeMs=%d attempts=%d",
			timing.lockWait.Milliseconds(), timing.handshake.Milliseconds(), timing.attempts))
	}()
	for retriesLeft := codexStateHandshakeRetries; ; retriesLeft-- {
		unlock := func() {}
		if state.Shared {
			waitStarted := time.Now()
			codexSessionStartsWaiting.Add(1)
			unlock = lockCodexStateHandshake(ctx, state)
			codexSessionStartsWaiting.Add(-1)
			timing.lockWait += time.Since(waitStarted)
		}
		if err := ctx.Err(); err != nil {
			unlock()
			return nil, timing, fmt.Errorf("failed to initialize codex app-server: %w", err)
		}

		timing.attempts++
		started := time.Now()
		initCtx, cancelInit := context.WithTimeout(ctx, codexConnectionInitTimeout)
		app, spawnErr := spawn()
		var err error
		if spawnErr == nil {
			err = app.initialize(initCtx)
		}
		cancelInit()
		timing.handshake += time.Since(started)
		if err != nil {
			// Stop the failed process before another starter opens this partition. close also
			// joins the stderr reader, so the SQLite diagnosis is complete before we retry.
			app.close()
		}
		unlock()
		if spawnErr != nil {
			return nil, timing, withErrorCode(failureCodeEngineStartFailed, fmt.Errorf("failed to spawn codex app-server: %w", spawnErr))
		}
		if err == nil {
			return app, timing, nil
		}
		if !shouldRetryCodexHandshake(retriesLeft, app.stateInitFailed.Load(), err, ctx.Err()) {
			return nil, timing, fmt.Errorf("failed to initialize codex app-server: %w", err)
		}
		logln("session", sessionID, "codex app-server handshake retrying:", err)
		if errors.Is(err, context.DeadlineExceeded) {
			// A timeout gets one final attempt, even if it then reports a SQLite collision.
			retriesLeft = 1
			continue
		}
		timer := time.NewTimer(codexStateRetryDelay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, timing, fmt.Errorf("failed to initialize codex app-server: %w", ctx.Err())
		case <-timer.C:
		}
	}
}

func startCodexAppServer(ctx context.Context, job *ClaimedSession, execDir, stateDir string, processEnv []string, emit emitFn, approve codexApprovalFn) (*codexAppServer, error) {
	consentScope, err := randomUUID()
	if err != nil {
		return nil, err
	}
	procCtx, cancel := context.WithCancel(ctx)
	exe, err := os.Executable()
	if err != nil {
		exe = ""
	}
	args := codexAppServerCommandArgs(job, stateDir, exe)
	var windowsSandbox codexWindowsSandbox
	if codexHome, err := effectiveCodexHome(processEnv, execDir); err == nil {
		windowsSandbox = codexWindowsSandboxFor(codexHome)
	}
	args = windowsSandbox.appendConfig(args)
	if windowsSandbox.Mode != "" {
		logln("session", job.SessionID, "— Codex Windows sandbox:", windowsSandbox.Mode)
	}
	cmd := engineCommandContext(procCtx, "codex", args...)
	configureSessionProcessTree(cmd)
	cmd.Dir = execDir
	// processEnv is the caller's (envWithAgent plus CODEX_HOME), and this is where the session's
	// ORBIT_* go on, so a person's own credential is dropped, and the runner's mark put on, here
	// whatever the caller handed in.
	cmd.Env = runnerChildEnv(processEnv)
	// The session's own Go and npm caches: one runner-owned root shared by every session of this
	// machine, instead of $HOME/.cache (read-only under the sandbox) or a directory the agent
	// invents (cache_root.go). The cache root is also a writable root of the sandbox policy
	// (codexRuntimeWorkspaceRoots), so a confined command may write it.
	cmd.Env = append(cmd.Env, runnerCacheEnv()...)
	cmd.Env = append(cmd.Env, codexOrbitSessionEnv(job)...)
	// Runner-hosted background jobs (mcp__orbit__bg_run). Codex also needs the two
	// names on the MCP env allowlist — see codexOrbitMCPEnvVarsConfig.
	//
	// Codex gets the transport but no guard, and needs none: as Orbit configures
	// it, Codex HAS no agent-facing background mechanism to route away from. Its
	// `shell` tool runs to completion and returns; the PTY sessions that would be
	// the equivalent (exec_command/write_stdin, "returning output or a session ID
	// for ongoing interaction") exist in codex-cli 0.153.4 but only behind
	// `experimental_use_unified_exec_tool`, which Orbit never sets. What is left is
	// an agent writing `cmd &` inside a shell call, which is a descendant of this
	// process and dies with it — deliberately, since terminateSessionProcessTree
	// walks the ppid table precisely to catch escapees. Stage 4 verdict.
	cmd.Env = append(cmd.Env, bgJobEnvPairs(job.SessionID)...)
	// On the Orbit Cloud runner with the browser on, a tool the agent runs opens its pages there (browser_opener.go).
	cmd.Env = browserOpenerEnv(cmd.Env, job.BrowserEnabled)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	app := &codexAppServer{
		cmd:             cmd,
		ctx:             procCtx,
		cancel:          cancel,
		stdin:           stdin,
		approve:         approve,
		emit:            emit,
		pending:         map[string]chan codexRPCMessage{},
		notifications:   make(chan codexRPCMessage, 256),
		done:            make(chan struct{}),
		orbitExecutable: orbitCLIExecutable(),
		orbitMCP:        exe != "",
		consentScope:    consentScope,
		windowsSandbox:  windowsSandbox,
	}
	if err := startSessionEngine(cmd, job.SessionID); err != nil {
		cancel()
		return nil, err
	}
	app.ioWg.Add(2)
	go func() {
		defer app.ioWg.Done()
		app.readLoop(stdout)
	}()
	go func() {
		defer app.ioWg.Done()
		s := bufio.NewScanner(stderr)
		s.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for s.Scan() {
			line := stripANSI(s.Text())
			if codexStderrIsStateInitFailure(line) {
				app.stateInitFailed.Store(true)
			}
			if codexStderrIsExpectedRefusal(line) {
				continue
			}
			payload := map[string]interface{}{"stderr": line + "\n"}
			if diagnostic, ok := codexStderrDiagnostic(line); ok {
				payload["diagnostic"] = diagnostic
			}
			emit(evSystem, payload)
		}
	}()
	return app, nil
}

func codexAppServerCommandArgs(job *ClaimedSession, stateDir, exe string) []string {
	args := []string{"app-server", "--stdio", "-c", fmt.Sprintf("sqlite_home=%q", stateDir)}
	args = appendCodexSessionToolConfig(args)
	args = appendCodexCloudSandboxConfig(args)
	args = appendCodexOrbitMCPConfig(args, exe)
	args = appendCodexBrowserMCPConfig(args, exe)
	return append(args, codexProviderArgs(job.Agent.Env)...)
}

func (a *codexAppServer) initialize(ctx context.Context) error {
	result, err := a.request(ctx, "initialize", map[string]interface{}{
		"clientInfo": map[string]interface{}{
			"name":    codexClientName,
			"title":   "Codex CLI",
			"version": "0.1.0",
		},
		"capabilities": map[string]interface{}{"experimentalApi": true},
	})
	if err != nil {
		return err
	}
	a.setInstructionMode(codexInstructionModeForUserAgent(firstString(result, "userAgent")))
	a.engineVersion = codexVersionFromUserAgent(firstString(result, "userAgent"))
	return a.notify("initialized", map[string]interface{}{})
}

// startOrResumeThread starts the session's thread, or resumes the one it ran on. replaced reports that the thread asked
// for was one codex will not reopen under this session's provider (codexThreadProviderGone) or reopened on another one
// (codexThreadOnOtherProvider), and a new one was started in its place: the caller says so in the transcript and gives the new thread the agent's context.
// A claim that seeds from Orbit's record (SeedFromRecord) starts a new thread whatever thread it names: the one it names
// is not here to resume, or the handoff never reached it.
func (a *codexAppServer) startOrResumeThread(ctx context.Context, job *ClaimedSession, execDir, upDir string) (threadID string, replaced bool, err error) {
	params := codexThreadParams(job, execDir, upDir)
	method := "thread/start"
	seeded := job.SeedFromRecord != nil
	if job.RuntimeSessionID != "" && !seeded {
		method = "thread/resume"
		params["threadId"] = job.RuntimeSessionID
	}
	result, err := a.request(ctx, method, params)
	if method == "thread/resume" {
		gone := codexThreadProviderGone(err)
		elsewhere := err == nil && codexThreadOnOtherProvider(job, result)
		if gone || elsewhere {
			why := fmt.Sprint(err)
			if elsewhere {
				why = "it runs on provider " + strconv.Quote(firstString(result, "modelProvider")) + ", this session on " + strconv.Quote(codexOrbitProviderID)
			}
			logln("codex thread", job.RuntimeSessionID, "of session", job.SessionID, "cannot be resumed here, starting a new one:", why)
			delete(params, "threadId")
			method, replaced = "thread/start", true
			result, err = a.request(ctx, method, params)
		}
	}
	if err != nil {
		return "", false, err
	}
	// A SubAgent resume (`delegate` with resume) starts a fresh app-server to continue its thread as a
	// normal follow-up turn, not a crash-recovery or compaction reset (matching Claude and Grok). Arm the
	// context-reset note only for a non-SubAgent resume, when the thread had to be replaced, or when a new
	// thread is seeded from Orbit's record.
	if (method == "thread/resume" && agentDelegates(job.Agent)) || replaced || seeded {
		a.resetNotePending.Store(true)
	}
	if id := threadIDFromResult(result); id != "" {
		return id, replaced, nil
	}
	if method == "thread/resume" {
		return job.RuntimeSessionID, false, nil
	}
	return "", false, fmt.Errorf("%s response did not include thread.id", method)
}

// codexThreadProviderGone reports codex's refusal to resume a thread recorded under a model provider this process does
// not configure. A thread keeps the provider it was started on, and codex reopens it under that one only: a session
// that started on a configured provider (codexProviderArgs' "orbit") and runs on the built-in one now is refused on
// every resume, and no thread/resume override gets past it — measured on codex-cli 0.174.0, `modelProvider: "openai"`
// on the resume is refused with the same words. The conversation cannot be carried over; a new thread can.
func codexThreadProviderGone(err error) bool {
	var call *codexRPCCallError
	return errors.As(err, &call) && strings.Contains(call.message, "model provider") &&
		strings.Contains(call.message, "no longer configured")
}

// codexThreadOnOtherProvider reports a resume codex accepted on a provider other than the one this session runs on: a
// thread started on the built-in provider, in a session that now runs on a configured one (codexProviderArgs). Codex
// keeps the thread on the provider it was started on and says so in the answer's modelProvider; it neither refuses nor
// follows the configured provider, and asking for it on the resume is refused ("Cannot change this thread's model
// provider", codex-cli 0.174.0). Left alone, every turn would run on the built-in login, not the session's provider.
// An answer that names no provider (an older codex) is taken as it is.
func codexThreadOnOtherProvider(job *ClaimedSession, result map[string]interface{}) bool {
	if len(codexProviderArgs(job.Agent.Env)) == 0 {
		return false
	}
	got := firstString(result, "modelProvider")
	return got != "" && got != codexOrbitProviderID
}

// codexConversationLostNotice is what the transcript says when startOrResumeThread replaced the thread it was asked for.
func codexConversationLostNotice(lostThreadID string) map[string]interface{} {
	return map[string]interface{}{
		"noticeKind": "codex-conversation-lost",
		"provider":   providerCodex,
		"notice": "Codex could not reopen this session's earlier conversation (" + lostThreadID + "): it was recorded " +
			"under a model provider this session no longer runs on. A new conversation started; what was said before " +
			"is not in its context.",
	}
}

func (a *codexAppServer) startTurn(ctx context.Context, threadID string, job *ClaimedSession, execDir, upDir, orbitTurnID, prompt string, imagePaths []string) (string, error) {
	mode, generation := a.prepareInstructionContext(func() error {
		return a.injectAgentContext(ctx, threadID, job.instructionAgent(), job.sessionShape(a.orbitExecutable))
	})
	// The handoff leads what the engine reads, ahead of the reset note and the person's words; the `user` event the
	// clients show was emitted from the words alone.
	prompt, claimed := a.handoff.lead(a.turnPrompt(prompt, job.insideRecordedWork()))
	result, err := a.request(ctx, "turn/start", codexTurnParams(
		threadID, job, execDir, upDir, orbitTurnID, prompt, imagePaths,
		codexTurnContextOptions{
			Executable:     a.orbitExecutable,
			Mode:           mode,
			Generation:     generation,
			WindowsSandbox: a.windowsSandbox,
		},
	))
	if err != nil {
		if claimed {
			a.handoff.release()
		}
		return "", err
	}
	if claimed {
		a.handoff.delivered(threadID)
	}
	return turnIDFromResult(result), nil
}

// turnPrompt is the person's words as the next turn/start sends them: led by orbitContextResetNote, once, after a
// compaction or a resume (context_reset_note.go).
func (a *codexAppServer) turnPrompt(prompt string, taskSession bool) string {
	return withContextResetNote(prompt, a.resetNotePending.Swap(false), taskSession)
}

// injectAgentContext gives the thread agent's context as a developer message; shape names the CLI as a.orbitExecutable.
func (a *codexAppServer) injectAgentContext(ctx context.Context, threadID string, agent AgentExecConfig, shape SessionShape) error {
	items := codexInjectedAgentItems(agent, shape)
	if len(items) == 0 {
		return nil
	}
	_, err := a.request(ctx, "thread/inject_items", map[string]interface{}{
		"threadId": threadID,
		"items":    items,
	})
	return err
}

func codexAgentContext(agent AgentExecConfig, shape SessionShape) string {
	context := withOrbitInstructions(agent.AppendSystemPrompt, compose(shape, codexProfile).System)
	if strings.TrimSpace(context) == "" {
		return codexImageDeliveryInstructions
	}
	return context + "\n\n" + codexImageDeliveryInstructions
}

func codexInjectedAgentItems(agent AgentExecConfig, shape SessionShape) []map[string]interface{} {
	context := codexAgentContext(agent, shape)
	return []map[string]interface{}{
		{
			"type": "message",
			"role": "developer",
			"content": []map[string]interface{}{
				{"type": "input_text", "text": context},
			},
		},
	}
}

type codexTurnContextOptions struct {
	Executable string
	Mode       codexInstructionMode
	Generation uint64
	// WindowsSandbox is the sandbox the turn's commands run in on Windows (codex_windows_sandbox.go).
	WindowsSandbox codexWindowsSandbox
}

func (a *codexAppServer) setInstructionMode(mode codexInstructionMode) {
	a.instructionMu.Lock()
	a.instructionMode = mode
	a.contextNeedsRefresh = false
	a.instructionMu.Unlock()
}

func (a *codexAppServer) currentInstructionMode() codexInstructionMode {
	a.instructionMu.Lock()
	defer a.instructionMu.Unlock()
	return a.instructionMode
}

func (a *codexAppServer) markInstructionContextForRefresh() bool {
	a.resetNotePending.Store(true)
	a.instructionMu.Lock()
	newlyInvalidated := !a.contextNeedsRefresh
	a.contextNeedsRefresh = true
	a.contextRefreshEpoch++
	a.instructionMu.Unlock()
	return newlyInvalidated
}

// prepareInstructionContext runs immediately before turn/start. Compaction
// notifications only mark state; refresh work is delayed until here so raw
// history is never injected while Codex still has an active turn.
func (a *codexAppServer) prepareInstructionContext(inject func() error) (codexInstructionMode, uint64) {
	a.instructionMu.Lock()
	mode := a.instructionMode
	needsRefresh := a.contextNeedsRefresh
	epoch := a.contextRefreshEpoch
	if mode == codexInstructionsAdditionalContext && needsRefresh {
		a.contextGeneration++
		a.contextNeedsRefresh = false
	} else if mode == codexInstructionsUserInput {
		// User-input fallback is included on every turn, so compaction requires no
		// special replay beyond the normal turn payload.
		a.contextNeedsRefresh = false
	}
	generation := a.contextGeneration
	a.instructionMu.Unlock()

	if mode != codexInstructionsInjectItems || !needsRefresh {
		return mode, generation
	}
	if err := inject(); err != nil {
		logln("codex instruction refresh failed; using user context:", err)
		a.setInstructionMode(codexInstructionsUserInput)
		return codexInstructionsUserInput, generation
	}
	a.instructionMu.Lock()
	if a.contextRefreshEpoch == epoch {
		a.contextNeedsRefresh = false
	}
	mode = a.instructionMode
	generation = a.contextGeneration
	a.instructionMu.Unlock()
	return mode, generation
}

func codexNotificationCompacted(msg codexRPCMessage) bool {
	if msg.Method == "thread/compacted" {
		return true
	}
	if msg.Method != "item/completed" {
		return false
	}
	params := rawObject(msg.Params)
	item := mapValue(firstPresent(params, "item"))
	kind := strings.ToLower(firstString(item, "type", "kind"))
	kind = strings.ReplaceAll(kind, "_", "")
	return kind == "contextcompaction"
}

func codexInstructionModeForUserAgent(userAgent string) codexInstructionMode {
	fields := strings.Fields(userAgent)
	if len(fields) == 0 {
		return codexInstructionsUserInput
	}
	slash := strings.IndexByte(fields[0], '/')
	if slash < 0 || slash == len(fields[0])-1 {
		return codexInstructionsUserInput
	}
	parts := strings.Split(fields[0][slash+1:], ".")
	if len(parts) < 2 {
		return codexInstructionsUserInput
	}
	major, err := strconv.Atoi(parts[0])
	if err != nil {
		return codexInstructionsUserInput
	}
	minor, err := strconv.Atoi(parts[1])
	if err != nil {
		return codexInstructionsUserInput
	}
	if major > 0 || major == 0 && minor >= 135 {
		return codexInstructionsAdditionalContext
	}
	if major == 0 && minor >= 125 {
		return codexInstructionsInjectItems
	}
	return codexInstructionsUserInput
}

func splitUTF8ByBytes(value string, maxBytes int) []string {
	if value == "" || maxBytes <= 0 {
		return nil
	}
	parts := []string{}
	for len(value) > maxBytes {
		end := maxBytes
		for end > 0 && !utf8.RuneStart(value[end]) {
			end--
		}
		if end == 0 {
			end = maxBytes
		}
		parts = append(parts, value[:end])
		value = value[end:]
	}
	if value != "" {
		parts = append(parts, value)
	}
	return parts
}

// codexContextValueMaxBytes is the most one application-context value carries. Codex caps each
// value at 1,000 tokens; a UTF-8 byte budget is conservative because a token cannot encode less
// than one byte, so a value this size is never cut short.
const codexContextValueMaxBytes = 900

// codexContextParagraphs packs text's paragraphs into values of at most maxBytes, in order: as many
// whole paragraphs as fit in each, so every value reads on its own, and a paragraph longer than one
// value split at rune boundaries rather than cut.
func codexContextParagraphs(text string, maxBytes int) []string {
	var values []string
	current := ""
	for _, paragraph := range strings.Split(strings.TrimSpace(text), "\n\n") {
		if paragraph = strings.TrimSpace(paragraph); paragraph == "" {
			continue
		}
		if current != "" && len(current)+len("\n\n")+len(paragraph) <= maxBytes {
			current += "\n\n" + paragraph
			continue
		}
		if current != "" {
			values = append(values, current)
			current = ""
		}
		if len(paragraph) <= maxBytes {
			current = paragraph
			continue
		}
		values = append(values, splitUTF8ByBytes(paragraph, maxBytes)...)
	}
	if current != "" {
		values = append(values, current)
	}
	return values
}

func codexAgentAdditionalContext(agent AgentExecConfig, shape SessionShape, generation uint64) map[string]interface{} {
	context := map[string]interface{}{}
	prefix := fmt.Sprintf("orbit_%08d_", generation)
	context[prefix+"image_delivery"] = map[string]interface{}{
		"kind":  "application",
		"value": codexImageDeliveryInstructions,
	}
	// Orbit's instructions, the agent primer first, as whole paragraphs: one value of their length
	// would pass the 1,000-token cap, and Codex would keep only part of it.
	for i, part := range codexContextParagraphs(compose(shape, codexProfile).System, codexProfile.ValueCapBytes) {
		context[fmt.Sprintf("%scli_%08d", prefix, i)] = map[string]interface{}{
			"kind":  "application",
			"value": part,
		}
	}
	for i, part := range splitUTF8ByBytes(agent.AppendSystemPrompt, codexProfile.ValueCapBytes) {
		context[fmt.Sprintf("%sagent_append_%08d", prefix, i)] = map[string]interface{}{
			"kind":  "application",
			"value": part,
		}
	}
	return context
}

func codexLegacyAgentContext(agent AgentExecConfig, shape SessionShape) string {
	context := codexAgentContext(agent, shape)
	return "<orbit_application_context>\n" + context + "\n</orbit_application_context>"
}

func codexTurnParams(threadID string, job *ClaimedSession, execDir, upDir, orbitTurnID, prompt string, imagePaths []string, contextOptions codexTurnContextOptions) map[string]interface{} {
	input := []map[string]interface{}{}
	if contextOptions.Mode == codexInstructionsUserInput {
		if context := codexLegacyAgentContext(job.instructionAgent(), job.sessionShape(contextOptions.Executable)); context != "" {
			input = append(input, map[string]interface{}{"type": "text", "text": context})
		}
	}
	if strings.TrimSpace(prompt) != "" || len(imagePaths) == 0 {
		input = append(input, map[string]interface{}{"type": "text", "text": prompt})
	}
	for _, p := range imagePaths {
		input = append(input, map[string]interface{}{"type": "localImage", "path": p})
	}
	params := map[string]interface{}{
		"threadId":              threadID,
		"clientUserMessageId":   orbitTurnID,
		"input":                 input,
		"cwd":                   execDir,
		"approvalPolicy":        codexApprovalPolicy(codexPermissionMode(job)),
		"runtimeWorkspaceRoots": codexRuntimeWorkspaceRoots(codexPermissionMode(job), job, execDir, upDir),
		"sandboxPolicy":         codexSandboxPolicy(codexPermissionMode(job), job, execDir, upDir),
	}
	if reviewer := codexApprovalsReviewer(codexPermissionMode(job)); reviewer != "" {
		params["approvalsReviewer"] = reviewer
	}
	if contextOptions.Mode == codexInstructionsAdditionalContext {
		if additional := codexAgentAdditionalContext(
			job.instructionAgent(), job.sessionShape(contextOptions.Executable), contextOptions.Generation,
		); len(additional) > 0 {
			if note := contextOptions.WindowsSandbox.gitNote(codexPermissionMode(job)); note != "" {
				additional[fmt.Sprintf("orbit_%08d_windows_sandbox_git", contextOptions.Generation)] = map[string]interface{}{
					"kind":  "application",
					"value": note,
				}
			}
			// Application context becomes developer-role fragments without replacing
			// local/project developer_instructions. Keys stay stable across ordinary
			// turns and advance a generation after history compaction so the context
			// is restored when Codex has discarded prior developer messages.
			params["additionalContext"] = additional
		}
	}
	if job.Agent.Model != "" {
		params["model"] = job.Agent.Model
	}
	if effort := normalizeCodexReasoningEffort(job.Agent.Effort); effort != "" {
		params["effort"] = effort
	}
	// Stated on every turn, like model and effort, and never as an explicit null for "off": the
	// schema documents turn/start's serviceTier as applying to "this turn and subsequent turns",
	// so an Orbit session that turned fast mode off is a thread whose next turn must say nothing
	// — the thread/start that built it said nothing either (see codexThreadParams).
	if job.Agent.FastMode {
		params["serviceTier"] = codexFastServiceTier
	}
	return params
}

func codexThreadParams(job *ClaimedSession, execDir, upDir string) map[string]interface{} {
	params := map[string]interface{}{
		"cwd":                   execDir,
		"approvalPolicy":        codexApprovalPolicy(codexPermissionMode(job)),
		"sandbox":               codexThreadSandboxMode(codexPermissionMode(job)),
		"runtimeWorkspaceRoots": codexRuntimeWorkspaceRoots(codexPermissionMode(job), job, execDir, upDir),
		// The thread's own source: a user's turn, as the CLI reports one, not Orbit's "orbit" — the
		// backend sees `thread_source: user` in the turn metadata.
		"threadSource": "user",
	}
	if reviewer := codexApprovalsReviewer(codexPermissionMode(job)); reviewer != "" {
		params["approvalsReviewer"] = reviewer
	}
	if job.Agent.Model != "" {
		params["model"] = job.Agent.Model
	}
	if job.Agent.FastMode {
		params["serviceTier"] = codexFastServiceTier
	}
	if job.Agent.SystemPrompt != "" {
		params["baseInstructions"] = job.Agent.SystemPrompt
	}
	return params
}

func (a *codexAppServer) request(ctx context.Context, method string, params map[string]interface{}) (map[string]interface{}, error) {
	id := a.nextRequestID()
	ch := make(chan codexRPCMessage, 1)
	a.mu.Lock()
	a.pending[id] = ch
	a.mu.Unlock()
	if err := a.write(map[string]interface{}{"id": id, "method": method, "params": params}); err != nil {
		a.forget(id)
		return nil, err
	}
	select {
	case msg, ok := <-ch:
		if !ok {
			return nil, a.closedError()
		}
		if msg.Error != nil {
			return nil, &codexRPCCallError{method: method, message: msg.Error.Message}
		}
		return rawObject(msg.Result), nil
	case <-ctx.Done():
		a.forget(id)
		return nil, ctx.Err()
	case <-a.done:
		a.forget(id)
		return nil, a.closedError()
	}
}

func (a *codexAppServer) closedError() error {
	a.mu.Lock()
	err := a.stdoutErr
	a.mu.Unlock()
	if err != nil {
		return fmt.Errorf("codex app-server stdout: %w", err)
	}
	return withErrorCode(failureCodeEngineExited, fmt.Errorf("codex app-server closed"))
}

func (a *codexAppServer) recordStdoutError(err error) {
	if err == nil || errors.Is(err, io.EOF) {
		return
	}
	a.mu.Lock()
	if a.stdoutErr == nil {
		a.stdoutErr = err
	}
	a.mu.Unlock()
}

func (a *codexAppServer) notify(method string, params map[string]interface{}) error {
	return a.write(map[string]interface{}{"method": method, "params": params})
}

func (a *codexAppServer) nextRequestID() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.nextID++
	return fmt.Sprintf("orbit-%d", a.nextID)
}

func (a *codexAppServer) forget(id string) {
	a.mu.Lock()
	delete(a.pending, id)
	a.mu.Unlock()
}

func (a *codexAppServer) write(msg map[string]interface{}) error {
	b, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	a.writeMu.Lock()
	defer a.writeMu.Unlock()
	if _, err := a.stdin.Write(append(b, '\n')); err != nil {
		return err
	}
	return nil
}

func (a *codexAppServer) readLoop(r io.Reader) {
	var readErr error
	defer func() {
		a.recordStdoutError(readErr)
		a.closeDone()
	}()

	// App-server speaks one JSON-RPC message per line. Responses can include an
	// entire resumed thread and legitimately exceed Scanner's fixed token limit, so
	// use a dynamically growing line reader instead of imposing a framing ceiling.
	rd := bufio.NewReaderSize(r, 64*1024)
	for {
		line, err := rd.ReadBytes('\n')
		line = bytes.TrimSpace(line)
		if len(line) == 0 {
			if err != nil {
				readErr = err
				return
			}
			continue
		}
		var msg codexRPCMessage
		if json.Unmarshal(line, &msg) == nil {
			if msg.Method != "" && msg.ID != nil {
				a.handleServerRequest(msg)
			} else if msg.ID != nil {
				a.deliverResponse(msg)
			} else if msg.Method != "" && !a.routeSideThread(msg) {
				// Never lose this state transition even if the high-volume notification
				// channel is full; the next turn must restore compacted instructions. The
				// durable system event is the control plane's matching boundary for sparse
				// project-coordinator context, emitted only once when two protocol shapes
				// describe the same compaction before another turn starts.
				if codexNotificationCompacted(msg) {
					if a.markInstructionContextForRefresh() && a.emit != nil {
						a.emit(evSystem, map[string]interface{}{"subtype": "context_compacted"})
					}
				}
				if msg.Method == "mcpServer/startupStatus/updated" {
					params := rawObject(msg.Params)
					if name, _ := params["name"].(string); name == codexOrbitMCPServer {
						state, _ := params["status"].(string)
						errText, _ := params["error"].(string)
						a.noteOrbitMCP(state, errText)
					}
				}
				select {
				case a.notifications <- msg:
				default:
					logln("codex app-server notification dropped:", msg.Method)
				}
			}
		}
		if err != nil {
			readErr = err
			return
		}
	}
}

// noteOrbitMCP keeps the startup state Codex reported for Orbit's MCP server and tells the listener.
func (a *codexAppServer) noteOrbitMCP(state, errText string) {
	a.mu.Lock()
	a.orbitMCPState, a.orbitMCPError = state, errText
	listener := a.onOrbitMCP
	a.mu.Unlock()
	if listener != nil {
		listener(state, errText)
	}
}

// listenOrbitMCP has listener told every startup state Codex reports for Orbit's MCP server from now on,
// starting with the latest one if Codex has reported any.
func (a *codexAppServer) listenOrbitMCP(listener func(state, errText string)) {
	a.mu.Lock()
	a.onOrbitMCP = listener
	state, errText := a.orbitMCPState, a.orbitMCPError
	a.mu.Unlock()
	if state != "" && listener != nil {
		listener(state, errText)
	}
}

func (a *codexAppServer) deliverResponse(msg codexRPCMessage) {
	id := rpcIDKey(msg.ID)
	a.mu.Lock()
	ch := a.pending[id]
	delete(a.pending, id)
	a.mu.Unlock()
	if ch != nil {
		ch <- msg
		close(ch)
	}
}

// codexMCPElicitationMethod is how Codex forwards an MCP server's `elicitation/create`. Codex
// asks for its own MCP tool-call consent through it — see isCodexMCPToolConsent.
const codexMCPElicitationMethod = "mcpServer/elicitation/request"

// codexApprovalRequest classifies an inbound approval so the answer uses the vocabulary that
// request family expects. Codex ships three: the v2 thread protocol
// (`item/commandExecution/requestApproval`, `item/fileChange/requestApproval`) answers with
// accept/decline, the older exec/apply-patch requests answer with approved/denied, and MCP
// tool-call consent answers with an elicitation result (see codexElicitationResult).
type codexApprovalRequest struct {
	fileChange bool
	legacy     bool
	mcpTool    bool
	// server and tool are what an mcpTool request asks to run, for the card's name.
	server string
	tool   string
	// toolUseID names the card of a request whose params carry no id of its call
	// (mcpConsentToolUseID). Every other request is named by its itemId.
	toolUseID string
}

func classifyCodexApproval(method string) (codexApprovalRequest, bool) {
	lower := strings.ToLower(method)
	switch {
	case strings.Contains(lower, "commandexecution"):
		return codexApprovalRequest{}, true
	case strings.Contains(lower, "filechange"):
		return codexApprovalRequest{fileChange: true}, true
	case strings.Contains(lower, "execcommand"):
		return codexApprovalRequest{legacy: true}, true
	case strings.Contains(lower, "applypatch"):
		return codexApprovalRequest{fileChange: true, legacy: true}, true
	}
	return codexApprovalRequest{}, false
}

func (r codexApprovalRequest) decision(allowed bool) string {
	if r.legacy {
		if allowed {
			return "approved"
		}
		return "denied"
	}
	if allowed {
		return "accept"
	}
	return "decline"
}

// toolName mirrors what codexEmitItem already calls these in the transcript, so an approval card
// and the tool card it authorizes name the same thing. An MCP consent is named as every other
// runtime names the tool, because that name is what "always allow" on the card remembers. One whose
// tool could not be read names only its server (codexMCPConsentTool), and the control plane keeps no
// rule from a card like that: it would cover every tool of the server.
func (r codexApprovalRequest) toolName() string {
	switch {
	case r.mcpTool && r.server != "" && r.tool != "":
		return "mcp__" + r.server + "__" + r.tool
	case r.mcpTool && r.server != "":
		return "mcp__" + r.server
	case r.mcpTool:
		return "mcp"
	case r.fileChange:
		return "apply_patch"
	}
	return "Bash"
}

// isCodexMCPToolConsent reports whether an elicitation is Codex's own "Allow the X MCP server to
// run tool Y?" prompt: a form whose requested schema is empty because the only answer wanted is
// accept or decline. Codex raises it for an MCP tool call that needs approval by its annotations
// (codex-rs 0.167.2: not read-only, and destructive or open-world, which a tool that declares
// nothing is), whatever the turn's approvalPolicy, so this is the one elicitation Orbit can answer
// with the approval card it already has.
func isCodexMCPToolConsent(params map[string]interface{}) bool {
	return firstString(mapValue(params["_meta"]), "codex_approval_kind") == "mcp_tool_call"
}

// codexMCPConsentTool reads which tool a consent is about out of its message, the one place Codex
// says: `Allow the orbit MCP server to run tool "bg_run"?`. It is the tool's own name even when the
// tool declares a title, which goes in _meta.tool_title (measured on 0.166.0). Nothing else in the
// request says it: item/started names the tool too, but parallel calls raise their consents in a
// different order from their items, so an item cannot be paired with a consent by arrival.
//
// A message in any other wording reads as no name, and so does a name holding the wildcard of Orbit's
// rule grammar, since a rule remembered from it would cover the whole server.
func codexMCPConsentTool(params map[string]interface{}) string {
	const opening, closing = ` to run tool "`, `"?`
	message := firstString(params, "message")
	at := strings.LastIndex(message, opening)
	if at < 0 {
		return ""
	}
	tool, closed := strings.CutSuffix(message[at+len(opening):], closing)
	if !closed || strings.Contains(tool, "*") {
		return ""
	}
	return tool
}

// codexElicitationResult is the McpServerElicitationRequestResponse Codex expects. An accepted
// consent form answers with an empty object because its schema asked for no fields; content is
// null only for decline.
func codexElicitationResult(allowed bool) map[string]interface{} {
	if allowed {
		return map[string]interface{}{"action": "accept", "content": map[string]interface{}{}}
	}
	return map[string]interface{}{"action": "decline", "content": nil}
}

// mcpConsentToolUseID names one tool-call consent for the approval table, which holds one card per
// name in a session. Consent carries no id of its call (Codex 0.166 sends the tool's description and
// arguments in _meta, and nothing else that could tell two calls apart), so its identity is the
// request's own JSON-RPC id. That survives a resend: thread/resume replays a consent still open under
// the same id, which then finds the card already filed. But the id is a counter that starts at 0 in
// each process, and the next process resumes the same thread, so the process has to be in the name:
// otherwise its first call finds the last process's card and takes that card's yes, for a call nobody
// was asked about. A process that has gone takes its open requests with it, so nothing needs the
// name to outlive it.
func (a *codexAppServer) mcpConsentToolUseID(rpcID interface{}) string {
	return fmt.Sprintf("%s:mcp_consent:%s", a.consentScope, rpcIDKey(rpcID))
}

// answerElicitation replies to an MCP elicitation. Tool-call consent goes to the same approval
// card commands use; anything else — a real input form, or a URL the server wants opened — has no
// card that can collect it and is declined. Both beat the JSON-RPC error this used to return,
// which failed the tool call outright.
func (a *codexAppServer) answerElicitation(msg codexRPCMessage) {
	params := rawObject(msg.Params)
	if !isCodexMCPToolConsent(params) {
		logln("codex elicitation declined; Orbit cannot render", firstString(params, "mode"), "elicitations")
		_ = a.write(map[string]interface{}{"id": msg.ID, "result": codexElicitationResult(false)})
		return
	}
	request := codexApprovalRequest{mcpTool: true, server: firstString(params, "serverName"), tool: codexMCPConsentTool(params), toolUseID: a.mcpConsentToolUseID(msg.ID)}
	if request.tool == "" {
		logln("codex MCP consent names no tool Orbit can read; its card names only the server:", firstString(params, "message"))
	}
	// Same reason approvals answer on a goroutine: this runs inline on the only reader of codex's
	// stdout, and the card blocks on a human.
	go func() {
		allowed := false
		if a.approve != nil {
			allowed = a.approve(a.ctx, request, params)
		}
		_ = a.write(map[string]interface{}{"id": msg.ID, "result": codexElicitationResult(allowed)})
	}()
}

func (a *codexAppServer) handleServerRequest(msg codexRPCMessage) {
	// A thread Orbit opened for itself asks nobody: whatever it raises is declined here, so none of
	// it reaches the session's permission mode or puts a card in front of its owner.
	side := a.isSideThread(codexNotificationThreadID(msg))
	if msg.Method == codexMCPElicitationMethod {
		if side {
			_ = a.write(map[string]interface{}{"id": msg.ID, "result": codexElicitationResult(false)})
			return
		}
		a.answerElicitation(msg)
		return
	}
	request, isApproval := classifyCodexApproval(msg.Method)
	if !isApproval {
		_ = a.write(map[string]interface{}{
			"id": msg.ID,
			"error": map[string]interface{}{
				"code":    -32601,
				"message": "Orbit runner does not implement app-server request " + msg.Method,
			},
		})
		return
	}
	if side {
		_ = a.write(map[string]interface{}{"id": msg.ID, "result": map[string]interface{}{"decision": request.decision(false)}})
		return
	}
	// Answer on a goroutine: readLoop calls this inline, and an approval blocks on a human who
	// may take minutes. Blocking here would stall the only reader of codex's stdout — no
	// notifications, no responses to our own requests, a wedged session. write() is mutex-guarded.
	go func() {
		allowed := false
		if a.approve != nil {
			allowed = a.approve(a.ctx, request, rawObject(msg.Params))
		}
		_ = a.write(map[string]interface{}{
			"id":     msg.ID,
			"result": map[string]interface{}{"decision": request.decision(allowed)},
		})
	}()
}

func (a *codexAppServer) closeDone() {
	a.doneOnce.Do(func() {
		close(a.done)
		a.mu.Lock()
		for id, ch := range a.pending {
			delete(a.pending, id)
			close(ch)
		}
		a.mu.Unlock()
	})
}

func (a *codexAppServer) close() {
	a.cancel()
	_ = a.stdin.Close()
	_ = waitSessionProcessTree(a.cmd)
	// Join both raw pipe readers here. The owning provider then joins the
	// notification/start workers they feed before it reaches the final flush.
	a.ioWg.Wait()
	a.closeDone()
}

// codexNotificationThreadID returns the thread a notification belongs to. App-server uses one
// connection for the root thread and every Codex sub-agent it spawns, so treating the stream as a
// single thread lets a child's item/turn events leak into the parent transcript. In particular, a
// child turn/completed used to finalize the active Orbit turn while the root Codex turn was still
// working, exposing AWAITING_INPUT and Commit over a live worktree.
func codexNotificationThreadID(msg codexRPCMessage) string {
	params := rawObject(msg.Params)
	if id := firstString(params, "threadId", "thread_id"); id != "" {
		return id
	}
	if msg.Method == "thread/started" {
		return nestedString(params, "thread", "id")
	}
	return ""
}

// onSteerAck is called with the Orbit turn id of a mid-turn message Codex has just echoed back,
// which is that message's only answer — it has no result of its own (codex_steer.go).
func handleCodexAppNotification(threadID string, msg codexRPCMessage, emit emitFn, activeMu *sync.Mutex, active **codexAppActiveTurn, finalize func(codexTurnResult), onTurnStarted func(string), processAssistant assistantTextProcessor, onRateLimits func(map[string]interface{}), onSteerAck func(string)) {
	handleCodexAppNotificationWithImageFallback(threadID, msg, emit, activeMu, active, finalize, onTurnStarted, processAssistant, nil, onRateLimits, onSteerAck)
}

func handleCodexAppNotificationWithImageFallback(threadID string, msg codexRPCMessage, emit emitFn, activeMu *sync.Mutex, active **codexAppActiveTurn, finalize func(codexTurnResult), onTurnStarted func(string), processAssistant assistantTextProcessor, imageFallback generatedImageFallback, onRateLimits func(map[string]interface{}), onSteerAck func(string)) {
	// Empty is accepted for compatibility with older app-server notifications that were not
	// thread-scoped. Current turn/item notifications always carry threadId; when present it is
	// authoritative and child-thread activity must stay out of the Orbit root session.
	if notificationThreadID := codexNotificationThreadID(msg); threadID != "" && notificationThreadID != "" && notificationThreadID != threadID {
		return
	}
	params := rawObject(msg.Params)
	switch msg.Method {
	case "account/rateLimits/updated":
		if snapshot := mapValue(firstPresent(params, "rateLimits", "rate_limits")); snapshot != nil && onRateLimits != nil {
			onRateLimits(snapshot)
		}
	case "thread/started":
		if threadID := nestedString(params, "thread", "id"); threadID != "" {
			emit(evSystem, map[string]interface{}{"subtype": "resumed", "sessionId": threadID, "provider": providerCodex, "runtime": "app-server"})
		}
	case "turn/started":
		turnID := nestedString(params, "turn", "id")
		if turnID != "" {
			if onTurnStarted != nil {
				onTurnStarted(turnID)
			} else {
				activeMu.Lock()
				if *active != nil {
					(*active).codexTurnID = turnID
				}
				activeMu.Unlock()
			}
		}
	case "item/agentMessage/delta":
		if delta := firstString(params, "delta"); delta != "" {
			emit(evTextDelta, map[string]interface{}{"text": delta})
			activeMu.Lock()
			if *active != nil {
				(*active).deltaText.WriteString(delta)
			}
			activeMu.Unlock()
		}
	case "item/reasoning/textDelta", "item/reasoning/summaryTextDelta":
		// Streaming increment: animate it live via thinking_delta (ephemeral, not
		// persisted) and accumulate it — the completed reasoning item carries no
		// text of its own, so the durable `thinking` event is flushed from here.
		if delta := firstString(params, "delta"); delta != "" {
			emit(evThinkingDelta, map[string]interface{}{"text": delta})
			activeMu.Lock()
			if *active != nil {
				(*active).thinkText.WriteString(delta)
			}
			activeMu.Unlock()
		}
	case "item/started":
		item := mapValue(firstPresent(params, "item"))
		activeMu.Lock()
		if *active != nil {
			if codexItemIsWork(item) {
				(*active).result.sawWork = true
			}
			handleCodexItemWithImageFallback(map[string]interface{}{"item": item}, emit, &(*active).result, &(*active).fullText, false, processAssistant, imageFallback)
		}
		activeMu.Unlock()
		reportCodexSteerEcho(activeMu, active, item, onSteerAck)
	case "item/completed":
		item := mapValue(firstPresent(params, "item"))
		// item/started and item/completed carry the same item id. Acknowledgement is
		// single-flight, and the steer record remembers that id so this normal lifecycle pair is
		// distinct from two actual items carrying one clientUserMessageId.
		reportCodexSteerEcho(activeMu, active, item, onSteerAck)
		activeMu.Lock()
		if *active != nil {
			if strings.Contains(strings.ToLower(firstString(item, "type", "kind")), "reasoning") {
				// Flush the streamed reasoning as ONE durable thinking event so it
				// survives turn end / reload, instead of a persisted row per delta.
				text := strings.TrimSpace((*active).thinkText.String())
				(*active).thinkText.Reset()
				if text == "" {
					text = codexText(item)
				}
				if text != "" {
					emit(evThinking, map[string]interface{}{"text": text})
				}
			} else {
				handleCodexItemWithImageFallback(map[string]interface{}{"item": item}, emit, &(*active).result, &(*active).fullText, true, processAssistant, imageFallback)
			}
		}
		activeMu.Unlock()
	case "error":
		rawSaid := nestedString(params, "error", "message")
		rawCode := codexErrorInfoName(mapValue(params["error"])["codexErrorInfo"])
		said, code := normalizeCodexError(rawSaid, rawCode)
		errMsg := said
		if errMsg == "" {
			errMsg = "codex app-server error"
		}
		errMsg = asAuthError(errMsg)
		emit(evError, map[string]interface{}{"message": errMsg})
		activeMu.Lock()
		if *active != nil {
			(*active).result.Status = stFailed
			(*active).result.Subtype = "error"
			(*active).result.Error = errMsg
			(*active).result.failureSaid = said
			(*active).result.failureCode = code
		}
		activeMu.Unlock()
	case "item/autoApprovalReview/completed":
		// [UNSTABLE] in the app-server schema. Which status a reviewer that could not run reports
		// is not documented, so anything but an approval whose rationale says "at capacity" counts.
		review := mapValue(params["review"])
		status, rationale := firstString(review, "status"), firstString(review, "rationale")
		if status == "approved" || status == "inProgress" {
			return
		}
		logln("codex auto review", status+":", clip(rationale, 300))
		if !isCodexCapacityError(rationale) {
			return
		}
		activeMu.Lock()
		if *active != nil {
			(*active).reviewAtCapacity = true
		}
		activeMu.Unlock()
	case "thread/tokenUsage/updated":
		turnID := firstString(params, "turnId", "turn_id")
		tokenUsage := firstPresent(params, "tokenUsage", "token_usage")
		activeMu.Lock()
		if *active != nil && ((*active).codexTurnID == "" || turnID == "" || (*active).codexTurnID == turnID) {
			if contextTokens := codexThreadContextTokens(tokenUsage); contextTokens > 0 {
				(*active).result.ContextTokens = contextTokens
			}
			if usage := codexThreadLastUsage(tokenUsage); usage != nil {
				(*active).result.Usage = usage
			}
		}
		activeMu.Unlock()
	case "turn/completed":
		turn := mapValue(params["turn"])
		// A delayed completion from an older turn on the same resumed thread must not finish the
		// current Orbit turn. Normally app-server serializes turns, but this guard also makes retry
		// and reconnect ordering harmless. An empty id remains accepted for older protocol builds.
		completedTurnID := firstString(turn, "id")
		activeMu.Lock()
		matchesActive := *active != nil && (completedTurnID == "" || (*active).codexTurnID == "" || (*active).codexTurnID == completedTurnID)
		activeMu.Unlock()
		if !matchesActive {
			return
		}
		status := strings.ToLower(firstString(turn, "status"))
		errMsg := nestedString(turn, "error", "message")
		result := codexTurnResult{RuntimeSessionID: firstString(params, "threadId")}
		switch status {
		case "failed":
			said, code := normalizeCodexError(errMsg, codexErrorInfoName(mapValue(turn["error"])["codexErrorInfo"]))
			result.Status = stFailed
			result.Subtype = "failed"
			result.Error = asAuthError(said)
			result.failureSaid = said
			result.failureCode = code
		case "interrupted":
			result.Status = stInterrupted
			result.Subtype = "interrupted"
		default:
			result.Status = stSucceeded
			result.Subtype = "completed"
		}
		if usage := codexUsage(firstPresent(params, "usage")); usage != nil {
			result.Usage = usage
		} else if usage := codexUsage(firstPresent(turn, "usage")); usage != nil {
			result.Usage = usage
		}
		finalize(result)
	}
}

func rawObject(raw json.RawMessage) map[string]interface{} {
	if len(raw) == 0 {
		return map[string]interface{}{}
	}
	var m map[string]interface{}
	if json.Unmarshal(raw, &m) != nil || m == nil {
		return map[string]interface{}{}
	}
	return m
}

func rpcIDKey(id interface{}) string {
	switch v := id.(type) {
	case string:
		return v
	default:
		return fmt.Sprintf("%v", v)
	}
}

func threadIDFromResult(result map[string]interface{}) string {
	return nestedString(result, "thread", "id")
}

func turnIDFromResult(result map[string]interface{}) string {
	return nestedString(result, "turn", "id")
}

func nestedString(m map[string]interface{}, path ...string) string {
	cur := m
	for i, p := range path {
		if i == len(path)-1 {
			return asString(cur[p])
		}
		next := mapValue(cur[p])
		if next == nil {
			return ""
		}
		cur = next
	}
	return ""
}
