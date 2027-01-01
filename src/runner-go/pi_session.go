package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
)

// One resident `pi --mode rpc` per session (docs/pi-runtime-contract.md §6): the loop prompts it one turn at a
// time, steers a running turn, stops one with abort, changes the model and thinking level live, compacts on
// `/compact`, and settles a turn at agent_settled. The conversation is the session's --session file, which the next
// process resumes; a process that died mid-turn is not prompted again for that turn (the turn ledger), since its
// tools may already have run.

const (
	// How long a stopped turn may take to settle before its process is ended instead.
	piStopGrace = 10 * time.Second
	// How long one control command (state, stats, model, thinking level, queue) may take.
	piCallTimeout = 30 * time.Second
)

// piLaunchIdentity is what a launch fixes: changing any of it needs a new process. The model, thinking level and
// permission mode (but Auto's sandbox) change live.
func piLaunchIdentity(job *ClaimedSession) string {
	mcp, _ := json.Marshal(job.Agent.McpConfig)
	return strings.Join([]string{job.Agent.Env[piModelsJSONVar], fmt.Sprint(job.Agent.PermissionMode == "auto"), string(mcp),
		job.Agent.SystemPrompt, job.Agent.AppendSystemPrompt}, "\x00")
}

func loadPiTurnLedger(root string) (*dshTurnLedger, error) {
	l := &dshTurnLedger{path: filepath.Join(root, "orbit-turns.json"), Turns: map[string]*dshTurnRecord{}}
	data, err := os.ReadFile(l.path)
	if os.IsNotExist(err) {
		return l, nil
	}
	if err != nil || json.Unmarshal(data, l) != nil {
		return nil, errors.New("PI_CONFIG_CONFLICT: the session's turn ledger cannot be read; recovery data retained")
	}
	if l.Turns == nil {
		l.Turns = map[string]*dshTurnRecord{}
	}
	return l, nil
}

// piSetAsideConversation moves the session's conversation file, if it has one, out of the way of a new one: renamed
// beside it, so nothing is lost.
func piSetAsideConversation(root string) error {
	file := filepath.Join(root, "session.jsonl")
	if _, err := os.Stat(file); os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	return os.Rename(file, fmt.Sprintf("%s.before-handoff-%d", file, time.Now().UnixNano()))
}

// piCompactInstructions is a `/compact [instructions]` message's instructions, or false for any other message.
func piCompactInstructions(content string) (string, bool) {
	rest, ok := strings.CutPrefix(strings.TrimSpace(content), "/compact")
	if !ok || (rest != "" && !unicode.IsSpace(rune(rest[0]))) {
		return "", false
	}
	return strings.TrimSpace(rest), true
}

// piPrepareAuto readies Auto's sandbox for PI's bash, or says why it cannot be: PI's commands then run unsandboxed.
func piPrepareAuto(ctx context.Context, job *ClaimedSession, cwd, root string, hidden []string) (*piAutoLauncher, string) {
	sandbox, notice := detectAutoSandbox(ctx, job, cwd)
	if sandbox == nil {
		return nil, notice
	}
	if !autoEscapeAuthSupported() {
		return nil, "Auto's sandbox cannot authenticate its escape grants on this system"
	}
	configPath, helper, err := prepareAutoLauncher(sandbox, cwd, filepath.Join(root, "auto"),
		autoLauncherOptions{EngineDir: piVersionDir(), ExtraHidden: hidden})
	if err != nil {
		return nil, "Auto's sandbox could not be prepared: " + err.Error()
	}
	return &piAutoLauncher{sandbox: sandbox, configPath: configPath, helper: helper}, ""
}

// piSandboxUnavailableNotice is the session note that says PI's commands run without Auto's sandbox, and why.
func piSandboxUnavailableNotice(why string) map[string]interface{} {
	return map[string]interface{}{"noticeKind": "pi-sandbox-unavailable", "provider": providerPi,
		"notice": "Pi's commands run without Auto's sandbox here (" + why + ")."}
}

type piPromptResult struct {
	turnID string
	err    error
}

func runPiSessionProcess(p sessionProcessArgs) (string, bool, bool) {
	p.setTurn("")
	job := p.job
	fail := func(message, code string) (string, bool, bool) {
		p.emit(evError, errorEvent(message, code))
		return stFailed, true, false
	}
	root, err := piSessionRoot(job.SessionID)
	if err != nil {
		return fail(err.Error(), failureCodeEngineStateUnusable)
	}
	cwd, err := dshCanonicalDir(p.execDir)
	if err != nil {
		return fail("PI_CONFIG_CONFLICT: the session's workspace cannot be resolved: "+err.Error(), failureCodeWorkDirUnusable)
	}
	mcp, err := piMCPServers(job)
	if err != nil {
		return fail(err.Error(), errorCode(err))
	}
	// A claim that seeds from Orbit's record (a move to this runner by handoff) starts a new conversation file, and its
	// first prompt carries the handoff (session_handoff.go). A file this runner kept from before the session left it is
	// set aside, not resumed: the conversation went on elsewhere since.
	handoff := newSessionHandoff(p.ctx, p.t, job, p.emit)
	if handoff != nil {
		if err := piSetAsideConversation(root); err != nil {
			return fail("PI_CONFIG_CONFLICT: the session's earlier conversation file cannot be set aside: "+err.Error(), failureCodeEngineStateUnusable)
		}
	}
	in := piLaunchInput{job: job, cwd: cwd, root: root, mcp: mcp}
	var notice string
	if job.Agent.PermissionMode == "auto" {
		in.prepareAuto = func(hidden []string) (*piAutoLauncher, error) {
			auto, why := piPrepareAuto(p.ctx, job, cwd, root, hidden)
			notice = why
			return auto, nil
		}
	}
	spec, err := preparePiLaunch(in)
	if err != nil {
		return fail(err.Error(), errorCode(err))
	}
	ledger, err := loadPiTurnLedger(root)
	if err != nil {
		return fail(err.Error(), failureCodeEngineStateUnusable)
	}
	var mode atomic.Value
	mode.Store(job.Agent.PermissionMode)
	currentMode := func() string { return mode.Load().(string) }

	mapper := newPiEventMapper(job.RuntimeSessionID, p.emitFor, nil)
	mapper.onTool = func(turnID, toolID string, done bool) {
		err := ledger.update(func() {
			rec := ledger.Turns[turnID]
			if rec == nil || rec.State != dshTurnPrompted {
				return
			}
			if !done {
				rec.OpenTools = append(rec.OpenTools, toolID)
				return
			}
			for i, id := range rec.OpenTools {
				if id == toolID {
					rec.OpenTools = append(rec.OpenTools[:i:i], rec.OpenTools[i+1:]...)
					break
				}
			}
		})
		if err != nil {
			logln("pi turn ledger:", err)
		}
	}
	settled := make(chan bool, 1)
	mapper.onSettled = func(aborted bool) {
		select {
		case settled <- aborted:
		default:
		}
	}
	bridge := newPiPermissionBridge(job, spec.Cwd, currentMode, p.emitFor)
	bridge.card = bridgePiCard(p.t, job.SessionID)
	var grants *autoGrantBroker
	if spec.Auto != nil {
		if grants, err = startAutoGrantBroker(spec.Auto.configPath); err != nil {
			return fail("PI_SANDBOX_UNAVAILABLE: Auto's grant broker could not start: "+err.Error(), failureCodeSettingsNotEnforceable)
		}
		defer grants.close()
		bridge.grants, bridge.sandboxInForce = grants, true
	}
	var steerer *piSteerCoordinator
	var client *piClient
	client, err = startPiRPC(p.ctx, piProcess{node: spec.Node, args: spec.Args, env: spec.Env, cwd: spec.Cwd,
		sessionID: job.SessionID, secrets: spec.Secrets}, func(ev map[string]interface{}) { mapper.handle(ev) }, bridge.request)
	if err != nil {
		return fail("failed to start Pi: "+err.Error(), failureCodeEngineStartFailed)
	}
	bridge.answer = client.answerDialog
	defer client.dispose()
	if grants != nil {
		// The helper Auto's commands run through is authenticated as this process's direct child (auto_grant_broker.go).
		grants.pinProcess(client.cmd.Process.Pid)
		go grants.serve()
	}
	p.emit(evSystem, map[string]interface{}{"subtype": "launch", "provider": providerPi, "runtime": "rpc",
		"executable": spec.Node, "argv": spec.Args, "cliVersion": piSupportedVersion, "credentials": spec.credentialSource()})
	if job.Agent.PermissionMode == "auto" && spec.Auto == nil && notice != "" {
		p.emit(evSystem, piSandboxUnavailableNotice(notice))
	}
	if err := client.handshake(p.ctx, spec.Nonce); err != nil {
		return fail(err.Error(), handshakeErrorCode(err))
	}
	stateCtx, stateCancel := context.WithTimeout(p.ctx, piCallTimeout)
	state, err := client.call(stateCtx, map[string]interface{}{"type": "get_state"})
	stateCancel()
	if err != nil {
		return fail("Pi did not report its session: "+err.Error(), handshakeErrorCode(err))
	}
	sessionID := firstString(state, "sessionId")
	if sessionID == "" {
		return fail("Pi did not report its session id", failureCodeEngineProtocol)
	}
	resumed := job.RuntimeSessionID != "" && job.RuntimeSessionID == sessionID
	if job.RuntimeSessionID != "" && !resumed {
		// A cold move to a runner without the session's conversation file, or a file lost here: PI starts anew.
		p.emit(evSystem, map[string]interface{}{"noticeKind": "pi-conversation-new", "provider": providerPi,
			"notice": "Pi's earlier conversation is not on this runner, so this session continues in a new Pi conversation."})
	}
	if err := ledger.update(func() { ledger.RuntimeSessionID = sessionID }); err != nil {
		return fail("PI_CONFIG_CONFLICT: cannot persist the runtime session id: "+err.Error(), failureCodeEngineStateUnusable)
	}
	job.RuntimeSessionID = sessionID
	mapper.mu.Lock()
	mapper.runtimeID = sessionID
	mapper.mu.Unlock()
	writeSessionMeta(p.scratchDir, job, p.execDir)
	model := mapValue(state["model"])
	p.emit(evSystem, map[string]interface{}{"subtype": "init", "provider": providerPi, "runtime": "rpc",
		"sessionId": sessionID, "runtimeSessionId": sessionID, "cliVersion": piSupportedVersion, "resumed": resumed,
		"model":         strings.Trim(firstString(model, "provider")+"/"+firstString(model, "id"), "/"),
		"thinkingLevel": firstString(state, "thinkingLevel")})
	call := func(command map[string]interface{}) (map[string]interface{}, error) {
		ctx, cancel := context.WithTimeout(p.ctx, piCallTimeout)
		defer cancel()
		return client.call(ctx, command)
	}

	pollCtx, pollCancel := context.WithCancel(p.ctx)
	defer pollCancel()
	poller := newInboxPoller(p.t, job.SessionID, p.leaseGeneration)
	poller.holdTurns(p.waitTurnPermit, job, p.completeTurn)
	defer poller.close()
	inbox := make(chan *RunInboxResponse, 8)
	pollErrors := make(chan error, 1)
	var pollWG sync.WaitGroup
	pollWG.Add(1)
	defer func() { pollCancel(); pollWG.Wait() }()
	go func() {
		defer pollWG.Done()
		for pollCtx.Err() == nil {
			resp, err := poller.next(pollCtx)
			if err != nil {
				if pollCtx.Err() == nil && isLeaseOwnershipError(err) {
					select {
					case pollErrors <- err:
					case <-pollCtx.Done():
					}
				}
				return
			}
			select {
			case inbox <- resp:
			case <-pollCtx.Done():
				return
			}
		}
	}()

	promptDone := make(chan piPromptResult, 1)
	var promptWG sync.WaitGroup
	defer func() { client.fail(errors.New("Pi session loop stopped")); promptWG.Wait(); bridge.wait() }()
	var stateMu sync.Mutex
	var activeID string
	stopped := false
	setActive := func(id string, isStopped bool) {
		stateMu.Lock()
		activeID, stopped = id, isStopped
		stateMu.Unlock()
	}
	setStopped := func(isStopped bool) {
		stateMu.Lock()
		stopped = isStopped
		stateMu.Unlock()
	}
	steerer = newPiSteerCoordinator(p.ctx, p.t, job, sessionID, func(ctx context.Context, text string) error {
		_, err := client.call(ctx, map[string]interface{}{"type": "steer", "message": text})
		return err
	}, p.emitFor, p.completeTurn, func() piSteerState {
		stateMu.Lock()
		defer stateMu.Unlock()
		return piSteerState{activeID: activeID, stopped: stopped, waitingApproval: bridge.hasPending()}
	})
	mapper.onReceipt = steerer.receipt
	defer steerer.wait()
	var queued []*RunInboxResponse
	var shellContext []string
	worktree := func(req *TurnCompleteRequest) {
		req.IsolationStatus = job.IsolationStatus
		req.ChangedFiles, req.ChangedDiff = liveDiff(job.WT)
		req.BaseSha = job.WT.baseSha()
		req.WorktreeDirty = worktreeIsDirty(job.WT)
		req.BranchSha, req.BranchMerged = effectiveBranchSha(job.WT), branchMergedInto(job.WT)
		req.WorktreeBranch = currentBranch(job.WT)
	}
	// report=false settles only locally: after a lease loss the turn belongs to the new owner.
	settle := func(done piPromptResult, report bool) string {
		bridge.close()
		client.cancelDialogs()
		// A steer PI queued but never read must not reach the next turn: it is taken back and fails as retryable.
		if _, err := call(map[string]interface{}{"type": "clear_queue"}); err != nil && !errors.Is(err, errPiClosed) {
			logln("pi clear_queue:", err)
		}
		steerer.settleUnclaimed()
		if stats, err := call(map[string]interface{}{"type": "get_session_stats"}); err == nil {
			mapper.setContext(stats)
		}
		stateMu.Lock()
		wasStopped := stopped
		stateMu.Unlock()
		req, ok := mapper.settle(done.turnID, wasStopped, done.err)
		if ok && report {
			if err := ledger.update(func() {
				ledger.Turns[req.TurnID] = &dshTurnRecord{State: dshTurnSettled, Status: req.Status, Subtype: req.Subtype,
					Result: req.Result, Error: req.Error}
			}); err != nil {
				logln("pi turn ledger:", err)
			}
			worktree(&req)
			if err := p.completeTurn(req); err != nil {
				logln("pi turn-complete failed:", err)
			}
		}
		setActive("", false)
		p.setTurn("")
		return req.Status
	}
	awaitPrompt := func() piPromptResult {
		select {
		case done := <-promptDone:
			return done
		case <-time.After(piStopGrace):
			client.fail(errors.New("Pi did not settle a stopped turn"))
			return <-promptDone
		}
	}
	// stopTurn stops the running turn: the cards still open are withdrawn, the gate's dialogs cancelled (an abort
	// waits behind one), and PI is told to abort; the turn settles at agent_settled.
	stopTurn := func() {
		setStopped(true)
		bridge.close()
		client.cancelDialogs()
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), piStopGrace)
			defer cancel()
			if err := client.abort(ctx); err != nil && !errors.Is(err, errPiClosed) {
				logln("pi abort:", err)
			}
		}()
	}
	recoverTurn := func(resp *RunInboxResponse, rec dshTurnRecord) {
		req := TurnCompleteRequest{TurnID: resp.TurnID, Status: rec.Status, Subtype: rec.Subtype, Result: rec.Result,
			Error: rec.Error, NumTurns: 1, RuntimeSessionID: sessionID}
		if rec.State != dshTurnSettled {
			attribution := func(payload map[string]interface{}) map[string]interface{} {
				payload["runtimeSessionId"], payload["localTurnId"] = sessionID, resp.TurnID
				return payload
			}
			for _, id := range rec.OpenTools {
				p.emitFor(resp.TurnID, evToolResult, attribution(map[string]interface{}{
					"toolUseId": id, "toolCallId": id, "status": "failed", "isError": true,
					"content": "Pi stopped before this tool returned a final status; side effects may have occurred",
				}))
			}
			req.Status, req.Subtype = stInterrupted, "interrupted"
			req.Error = "Pi stopped during this turn; it was not replayed because its tools may already have run"
			p.emitFor(resp.TurnID, evError, attribution(map[string]interface{}{"message": req.Error}))
			p.emitFor(resp.TurnID, evTurnEnd, attribution(map[string]interface{}{"subtype": req.Subtype, "numTurns": 1, "recovered": true}))
			if err := ledger.update(func() {
				ledger.Turns[req.TurnID] = &dshTurnRecord{State: dshTurnSettled, Status: req.Status, Subtype: req.Subtype, Error: req.Error}
			}); err != nil {
				logln("pi turn ledger:", err)
			}
		}
		worktree(&req)
		if err := p.completeTurn(req); err != nil {
			logln("pi turn-complete failed:", err)
		}
	}
	start := func(resp *RunInboxResponse) bool {
		if !p.waitTurnPermit(p.ctx) {
			return false
		}
		rec, recorded := ledger.get(resp.TurnID)
		cut := recorded && ((rec.State == dshTurnPrompted && rec.Cut) || (rec.State == dshTurnSettled && rec.Status == stInterrupted))
		if recorded && !cut {
			p.setTurn(resp.TurnID)
			recoverTurn(resp, rec)
			p.setTurn("")
			return true
		}
		if cut {
			for _, id := range rec.OpenTools {
				p.emitFor(resp.TurnID, evToolResult, map[string]interface{}{
					"toolUseId": id, "toolCallId": id, "status": "failed", "isError": true,
					"content":          "Pi stopped before this tool returned a final status; side effects may have occurred",
					"runtimeSessionId": sessionID, "localTurnId": resp.TurnID,
				})
			}
		}
		setActive(resp.TurnID, false)
		turnID := resp.TurnID
		p.setTurn(turnID)
		mapper.begin(turnID)
		instructions, compact := piCompactInstructions(resp.Content)
		var command map[string]interface{}
		claimed := false // this prompt carries the handoff: it alone settles it, delivered or released
		userEvent := map[string]interface{}{"text": resp.Content, "runtimeSessionId": sessionID, "localTurnId": turnID}
		if compact {
			command = map[string]interface{}{"type": "compact"}
			if instructions != "" {
				command["customInstructions"] = instructions
			}
		} else {
			// Attachments are saved as files and named in the prompt; PI's read tool opens images too.
			text, refs := prepareTextOnlyPrompt(p.ctx, p.t, job, resp, shellContext, p.emit)
			shellContext = nil
			if len(refs) > 0 {
				userEvent["attachments"] = refs
			}
			// The handoff leads what PI reads; the `user` event above stays the person's words.
			var message string
			message, claimed = handoff.lead(text)
			command = map[string]interface{}{"type": "prompt", "message": message}
		}
		p.emitFor(turnID, evUser, userEvent)
		bridge.begin(turnID)
		if err := ledger.update(func() { ledger.Turns[turnID] = &dshTurnRecord{State: dshTurnPrompted} }); err != nil {
			if claimed {
				handoff.release()
			}
			settle(piPromptResult{turnID: turnID, err: fmt.Errorf("cannot record the turn before prompting Pi: %v", err)}, true)
			return true
		}
		select { // a settle left from an earlier run is not this turn's
		case <-settled:
		default:
		}
		promptWG.Add(1)
		go func() {
			defer promptWG.Done()
			data, err := client.call(p.ctx, command)
			if claimed {
				if err == nil {
					handoff.delivered(sessionID)
				} else { // not sent, or PI refused it: the next prompt carries the record
					handoff.release()
				}
			}
			if err == nil && !compact && firstString(data, "disposition") == "started" {
				select {
				case <-settled:
				case <-client.done:
					err = client.closedErr()
				}
			}
			if !compact {
				err = piTurnError(err)
			}
			// A compaction PI could not make fails with PI's own reason ("Nothing to compact ...").
			promptDone <- piPromptResult{turnID: turnID, err: err}
		}()
		return true
	}
	// cutForRunnerStop ends the running turn as a runner stop that outlasted its drain does on every engine: marked
	// interrupted for the runner's restart and left unsettled, so the next process is handed it back to continue.
	cutForRunnerStop := func() {
		turnID := activeID
		if err := ledger.update(func() {
			if rec := ledger.Turns[turnID]; rec != nil && rec.State == dshTurnPrompted {
				rec.Cut = true
			}
		}); err != nil {
			logln("pi turn ledger:", err)
		}
		p.emitFor(turnID, evInterrupt, stopInterruptPayload(p.shutdownCtx))
		logln("runner stop for", job.SessionID+"; cutting the Pi turn in flight, which the next process continues")
		stopTurn()
		awaitPrompt()
		setActive("", false)
		p.setTurn("")
	}
	runShell := func(resp *RunInboxResponse) bool {
		if !p.waitTurnPermit(p.ctx) {
			return false
		}
		p.setTurn(resp.TurnID)
		emit := func(typ string, payload map[string]interface{}) { p.emitFor(resp.TurnID, typ, payload) }
		var req TurnCompleteRequest
		if command, background := shellTurnBackgroundCommand(resp); background {
			runShellTurnBackground(p.bg, p.execDir, p.scratchDir, command, resp.TurnID, emit, job.Agent.Env)
			req = TurnCompleteRequest{TurnID: resp.TurnID, Status: stSucceeded, Result: "started in background", Subtype: "shell"}
		} else {
			var err error
			req, err = runSynchronousShellTurn(p.ctx, p.t, job, p.execDir, resp, emit, poller)
			if err != nil {
				req = TurnCompleteRequest{TurnID: resp.TurnID, Status: stFailed, Result: err.Error(), Subtype: "shell"}
			}
			if req.ShellOutput != nil && !resp.TaskAcceptance {
				shellContext = append(shellContext,
					fmt.Sprintf("<bash-input>%s</bash-input>\n<bash-stdout>%s</bash-stdout>", resp.Content, *req.ShellOutput))
			}
		}
		req.RuntimeSessionID = sessionID
		req.BranchSha = effectiveBranchSha(job.WT)
		if err := p.completeTurn(req); err != nil {
			logln("pi shell turn-complete failed:", err)
		}
		p.setTurn("")
		return true
	}
	// reload applies a new dispatch: the model and thinking level change in the running process, anything the
	// launch fixed needs a new one.
	reload := func(resp *RunInboxResponse) bool {
		before := piLaunchIdentity(job)
		oldModel, oldEffort := job.Agent.Model, job.Agent.Effort
		applyRuntimeReload(job, resp.Content)
		applyProviderEnv(job, resp)
		mode.Store(job.Agent.PermissionMode)
		if piLaunchIdentity(job) != before {
			return false
		}
		if model := strings.TrimSpace(job.Agent.Model); model != "" && model != strings.TrimSpace(oldModel) {
			provider, id := piModelRef(model)
			if _, err := call(map[string]interface{}{"type": "set_model", "provider": provider, "modelId": id}); err != nil {
				p.emit(evError, map[string]interface{}{"message": "Pi could not switch to model " + model + ": " + err.Error()})
			}
		}
		if level := piThinkingLevel(job.Agent.Effort); level != "" && job.Agent.Effort != oldEffort {
			if _, err := call(map[string]interface{}{"type": "set_thinking_level", "level": level}); err != nil {
				p.emit(evError, map[string]interface{}{"message": "Pi could not set thinking level " + level + ": " + err.Error()})
			}
		}
		return true
	}
	for {
		if activeID == "" && len(queued) > 0 {
			next := queued[0]
			queued = queued[1:]
			if next.Kind == "shell" {
				if !runShell(next) {
					return stCancelled, true, false
				}
				continue
			}
			if !start(next) {
				return stCancelled, true, false
			}
			continue
		}
		select {
		case <-p.ctx.Done():
			bridge.close()
			if activeID != "" {
				setStopped(true)
				settle(awaitPrompt(), true)
			}
			return stCancelled, true, false
		case <-p.shutdownCtx.Done():
			pollCancel()
			if activeID != "" {
				select {
				case done := <-promptDone:
					settle(done, true)
				case <-time.After(stopDrainBudget(p.shutdownCtx, shutdownDrainTimeout)):
					cutForRunnerStop()
				case <-p.ctx.Done():
					stopTurn()
					settle(awaitPrompt(), true)
					return stCancelled, true, false
				}
			}
			return stCancelled, true, false
		case err := <-pollErrors:
			// Another owner holds the lease: end the process tree first, then settle locally.
			bridge.close()
			client.fail(err)
			if activeID != "" {
				setStopped(true)
				settle(<-promptDone, false)
			}
			p.onLeaseLost(err)
			return stFailed, true, false
		case <-client.done:
			exited := map[string]interface{}{"subtype": "process_exited", "provider": providerPi, "runtimeSessionId": sessionID}
			if tail := client.stderrTail(); tail != "" {
				exited["stderr"] = clipRunes(tail, 1000)
			}
			if activeID == "" {
				p.emit(evSystem, exited)
				// An idle exit loses nothing: the next message resumes the conversation in a new process.
				return stFailed, false, false
			}
			status := settle(<-promptDone, true)
			p.emit(evSystem, exited)
			return stFailed, status == stFailed, false
		case done := <-promptDone:
			settle(done, true)
		case resp := <-inbox:
			switch resp.Kind {
			case "message":
				if poller.markInflight(resp.TurnID) {
					queued = append(queued, resp)
				}
			case "steer":
				steerer.deliver(resp)
			case "interrupt":
				if poller.stoppedShellTurn(resp) && activeID == "" {
					continue
				}
				p.emit(evInterrupt, map[string]interface{}{})
				if activeID != "" {
					stopTurn()
				}
			case "end":
				if activeID != "" {
					stopTurn()
					settle(awaitPrompt(), true)
				}
				return stSucceeded, true, false
			case "reload":
				if !reload(resp) {
					// Fixed at launch: end this process and prepare again from the latest dispatch. Nothing is replayed.
					if activeID != "" {
						stopTurn()
						settle(awaitPrompt(), true)
					}
					p.emit(evSystem, map[string]interface{}{"subtype": "reload", "reason": "launch_changed", "provider": providerPi})
					return stCancelled, false, true
				}
			case "diff":
				files, patches := liveDiff(job.WT)
				if err := p.t.diffResult(job.SessionID, DiffResultRequest{
					ChangedFiles: files, ChangedDiff: patches, BaseSha: job.WT.baseSha(),
					WorktreeDirty: worktreeIsDirty(job.WT), BranchMerged: branchMergedInto(job.WT),
					BranchSha: effectiveBranchSha(job.WT), BranchCommits: branchCommits(job.WT), WorktreeBranch: currentBranch(job.WT),
				}); err != nil {
					logln("diff-result failed for", job.SessionID+":", err)
				}
			case "shell":
				if poller.markInflight(resp.TurnID) {
					queued = append(queued, resp)
				}
			default:
				reportUnknownInboxKind(resp, job, p.completeTurn)
			}
		}
	}
}
