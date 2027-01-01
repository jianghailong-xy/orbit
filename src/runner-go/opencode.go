package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var (
	errOpenCodeInterrupted     = errors.New("OpenCode turn interrupted")
	errOpenCodeEndRequested    = errors.New("OpenCode session ended")
	errOpenCodeShutdownTimeout = errors.New("OpenCode shutdown drain timed out")
)

type openCodeTurnResult struct {
	// Model is the id the turn ran with (job.Agent.Model), read when it fails (opencode_free_models.go).
	Model            string
	Status           string
	Result           string
	Subtype          string
	Error            string
	RuntimeSessionID string
	// Started is whether a model step began: the prompt is in the conversation then, however the turn ends.
	Started       bool
	Usage         *TokenUsage
	ContextTokens int
	NumTurns      int
	CostUSD       float64
	// code is the code the failure was decided with (failure_code.go); handed is whether a process was given the prompt.
	code   string
	handed bool
	// Produced is whether the turn put out a reply or a tool call, for a failed turn's admission (§5.2).
	Produced bool
	// RetryAt is when the error event said to try again (OpenCode 2's retryAfterMs, the provider's Retry-After); zero
	// when it named no time.
	RetryAt time.Time
}

// openCodeTurnError is what a failed turn failed with, for /turn-complete's `error`: an error event, a broken output
// stream, a non-zero exit or a refused start. Result is the agent's last reply whenever it said anything first, so
// without this the control plane recorded that reply as the failure's reason. Empty for a turn that did not fail.
func openCodeTurnError(result openCodeTurnResult) string {
	if result.Status != stFailed {
		return ""
	}
	return result.Error
}

// openCodeFailureRules is OpenCode's table (§5.3), matched on the provider's own words, which OpenCode relays as they
// are. Each row's recorded sample is in opencode_failure_session_test.go.
var openCodeFailureRules = []failureRule{
	// The key works, but its account has no money left (DeepSeek's 402): a person has to top it up.
	{Prefix: "Insufficient Balance", Kind: failureAccountAction},
	// OpenCode's free models have one allowance between them, and it is spent.
	{Prefix: "Free usage limit reached", Kind: failureUsageLimit},
}

// openCodeTurnFailureOf is a failed turn's error as OpenCode's table classifies it; unclassified for any other turn.
func openCodeTurnFailureOf(result openCodeTurnResult) engineFailure {
	if result.Status != stFailed {
		return engineFailure{}
	}
	failure := matchFailure(engineFailureRules[providerOpenCode], result.Error, "")
	if failure.Kind == failureUsageLimit {
		failure.Until = result.RetryAt
	}
	return failure
}

type openCodePreparedTurn struct {
	Prompt            string
	AttachmentRefs    []map[string]interface{}
	FilePaths         []string
	FailedAttachments []string
}

type openCodeInboxResult struct {
	response *RunInboxResponse
	err      error
}

// runOpenCodeSessionProcess keeps inbox polling independent from the one-shot
// `opencode run` process. Unlike the legacy Codex exec loop, this lets an interrupt
// cancel the active child immediately while keeping the Orbit session available for
// another turn. Runner shutdown stops polling but drains an active turn.
func runOpenCodeSessionProcess(ctx context.Context, shutdownCtx context.Context, t *Transport, job *ClaimedSession, leaseGeneration, execDir, scratchDir string, emit emitFn, emitFor emitTurnFn, setTurn func(string), _ bool, bg *bgTailer, completeTurn turnCompleter, waitTurnPermit turnPermitWaiter, onLeaseLost leaseLossHandler) (string, bool, bool) {
	setTurn("")
	// A claim that seeds from Orbit's record starts a new conversation, whatever id it names: the one it
	// names is not here to resume, or the handoff never reached it (session_handoff.go).
	handoff := newSessionHandoff(ctx, t, job, emit)
	if handoff != nil {
		job.RuntimeSessionID = ""
	}
	server := newOpenCodeSessionServer(ctx, job.SessionID)
	defer server.close()
	inboxCtx, stopInbox := contextUntilEither(ctx, shutdownCtx)
	defer stopInbox()
	// The generation's inbox: what fetches its turns, and the turnIds already taken on, which a
	// redelivery of one is dropped against for the generation's whole life.
	inbox := newInboxPoller(t, job.SessionID, leaseGeneration)
	inbox.holdTurns(waitTurnPermit, job, completeTurn) // a turn waiting for its permit does not stop the inbox being read
	defer inbox.close()
	inboxCh := make(chan openCodeInboxResult, 16)
	go func() {
		for {
			resp, err := inbox.next(inboxCtx)
			if err != nil && !isLeaseOwnershipError(err) {
				return // the inbox is stopped
			}
			select {
			case inboxCh <- openCodeInboxResult{response: resp, err: err}:
			case <-inboxCtx.Done():
				return
			}
			// A superseded generation never regains ownership, so stop polling instead of
			// spinning on 409s; the main loop hands this session back below.
			if err != nil {
				return
			}
		}
	}()

	var pendingShellCtx []string
	var pendingReloads []*RunInboxResponse
	var queued []*RunInboxResponse
	queuedIDs := map[string]bool{}
	var activeID string
	var activeCancel context.CancelCauseFunc
	var activeDone <-chan openCodeTurnResult
	// Whether the active turn's prompt leads with the handoff. Its goroutine writes it before it sends on
	// activeDone, and finishTurn reads it after.
	leading := false
	endRequested := false
	draining := false
	ctxDone := ctx.Done()
	shutdownDone := shutdownCtx.Done()
	// Start the drain budget at the actual shutdown signal, even if the inbox
	// goroutine is briefly busy finishing a synchronous control operation.
	drainWatchCtx, stopDrainWatch := context.WithCancel(ctx)
	defer stopDrainWatch()
	shutdownExpired := make(chan struct{}, 1)
	go func() {
		select {
		case <-shutdownCtx.Done():
			timer := time.NewTimer(stopDrainBudget(shutdownCtx, shutdownDrainTimeout))
			defer timer.Stop()
			select {
			case <-timer.C:
				shutdownExpired <- struct{}{}
			case <-drainWatchCtx.Done():
			}
		case <-drainWatchCtx.Done():
		}
	}()

	startMessage := func(resp *RunInboxResponse) {
		// A long-poll response can already be buffered when turn-complete parks the
		// session. Reject settled redeliveries before waiting for a fresh permit, or
		// they can block control handling and later replay completed side effects.
		if inbox.isInflight(resp.TurnID) {
			return
		}
		if !waitTurnPermit(ctx) {
			return
		}
		if !inbox.markInflight(resp.TurnID) {
			return
		}
		activeID = resp.TurnID
		setTurn(resp.TurnID)

		turnCtx, cancel := context.WithCancelCause(ctx)
		activeCancel = cancel
		done := make(chan openCodeTurnResult, 1)
		activeDone = done
		respCopy := *resp
		respCopy.Attachments = append([]TurnAttachment(nil), resp.Attachments...)
		shellCtx := append([]string(nil), pendingShellCtx...)
		pendingShellCtx = nil
		userEv := map[string]interface{}{"text": resp.Content}
		if refs := turnAttachmentRefs(resp.Attachments); len(refs) > 0 {
			userEv["attachments"] = refs
		}
		emit(evUser, userEv)

		go func() {
			// Attachment fetches can each take tens of seconds. Keep them off the
			// inbox goroutine so interrupt/end/shutdown can cancel this turn at once.
			prepared := prepareOpenCodeTurn(turnCtx, t, job, &respCopy, shellCtx)
			// The handoff leads what OpenCode reads; the `user` event above stays the person's words alone.
			if turnCtx.Err() == nil {
				prepared.Prompt, leading = handoff.lead(prepared.Prompt)
			}
			if turnCtx.Err() != nil {
				done <- cancelledOpenCodeTurn(turnCtx, job.RuntimeSessionID)
				return
			}
			emitAttachmentFailureNotice(emit, prepared.FailedAttachments)
			done <- runOpenCodeTurnWithServer(turnCtx, job, execDir, scratchDir, prepared.Prompt, prepared.FilePaths,
				openCodeTurnStartEmit(emit, resp.RuntimeStarted), server)
		}()
	}

	finishTurn := func(result openCodeTurnResult) {
		turnID := activeID
		if activeCancel != nil {
			activeCancel(nil)
		}
		if leading {
			leading = false
			if result.RuntimeSessionID != "" && (result.Started || result.Status == stSucceeded) {
				handoff.delivered(result.RuntimeSessionID)
			} else {
				// OpenCode never worked on the prompt. The next message carries the handoff again, into a new
				// conversation: this one may hold the record already, and twice could overflow the model's window.
				handoff.release()
				result.RuntimeSessionID = ""
			}
		}
		if result.RuntimeSessionID != "" {
			job.RuntimeSessionID = result.RuntimeSessionID
			writeSessionMeta(scratchDir, job, execDir)
		}
		numTurns := result.NumTurns
		if numTurns < 1 && !(result.Status == stFailed && currentRuntimeSessionID(job) == "") {
			numTurns = 1
		}
		emit(evTurnEnd, withContextWindow(map[string]interface{}{
			"subtype":       result.Subtype,
			"numTurns":      numTurns,
			"costUsd":       result.CostUSD,
			"contextTokens": result.ContextTokens,
		}, job))
		liveFiles, livePatches := liveDiff(job.WT)
		liveBaseSha := job.WT.baseSha()
		request := TurnCompleteRequest{
			TurnID:           turnID,
			Status:           result.Status,
			Result:           result.Result,
			Error:            openCodeTurnError(result),
			Subtype:          result.Subtype,
			NumTurns:         numTurns,
			CostUsd:          result.CostUSD,
			Usage:            result.Usage,
			RuntimeSessionID: currentRuntimeSessionID(job),
			IsolationStatus:  job.IsolationStatus,
			ChangedFiles:     liveFiles,
			ChangedDiff:      livePatches,
			BaseSha:          liveBaseSha,
			WorktreeDirty:    worktreeIsDirty(job.WT),
			BranchMerged:     branchMergedInto(job.WT),
			WorktreeBranch:   currentBranch(job.WT),
		}.withFailure(openCodeTurnFailureOf(result), turnAdmission(result.Produced, result.Usage, result.CostUSD)).withFailureCode(result.code)
		if result.handed {
			request = request.promptTaken()
		}
		if err := completeTurn(request); err != nil {
			logln("turn-complete failed for", job.SessionID+":", err)
		}
		activeID = ""
		activeCancel = nil
		activeDone = nil
		setTurn("")
		if len(pendingReloads) > 0 {
			prevMode := job.Agent.PermissionMode
			envChanged := false
			for _, reload := range pendingReloads {
				applyRuntimeReload(job, reload.Content)
				if applyProviderEnv(job, reload) {
					envChanged = true
				}
			}
			pendingReloads = nil
			if prevMode != job.Agent.PermissionMode || envChanged {
				server.invalidate()
			}
			emit(evSystem, map[string]interface{}{"subtype": "resumed", "reason": "config_changed"})
		}
	}

	handleIdle := func(resp *RunInboxResponse) (ended bool) {
		switch resp.Kind {
		case "message":
			startMessage(resp)
		case "steer":
			// Nothing is running to steer here, and each turn is its own process anyway.
			refuseUnsupportedSteer(resp.TurnID, resp.Content, providerOpenCode, job, emitFor, completeTurn)
		case "shell":
			if inbox.isInflight(resp.TurnID) || !waitTurnPermit(ctx) {
				return false
			}
			inbox.markInflight(resp.TurnID)
			setTurn(resp.TurnID)
			if shCmd, isBg := shellTurnBackgroundCommand(resp); isBg {
				runShellTurnBackground(bg, execDir, scratchDir, shCmd, resp.TurnID, emit, job.Agent.Env)
				if err := completeTurn(TurnCompleteRequest{TurnID: resp.TurnID, Status: stSucceeded, Result: "started in background", Subtype: "shell", RuntimeSessionID: currentRuntimeSessionID(job)}); err != nil {
					logln("shell turn-complete failed for", job.SessionID+":", err)
				}
			} else {
				// A runner stop leaves the command the drain budget an active turn gets, not an
				// immediate kill that would force an acceptance check to start over.
				shellCtx, stopShell := contextWithStopGrace(ctx, shutdownCtx, shutdownDrainTimeout)
				req, shellErr := runSynchronousShellTurn(shellCtx, t, job, execDir, resp, emit, inbox)
				stopShell()
				if shellErr != nil {
					logln("executable shell start failed for", job.SessionID+":", shellErr)
					req = TurnCompleteRequest{TurnID: resp.TurnID, Status: stFailed, Result: shellErr.Error(), Subtype: "shell"}
				}
				if req.ShellOutput != nil {
					pendingShellCtx = append(pendingShellCtx, fmt.Sprintf("<bash-input>%s</bash-input>\n<bash-stdout>%s</bash-stdout>", resp.Content, *req.ShellOutput))
				}
				req.RuntimeSessionID = currentRuntimeSessionID(job)
				if err := completeTurn(req); err != nil {
					logln("shell turn-complete failed for", job.SessionID+":", err)
				}
			}
			setTurn("")
		case "interrupt":
			// RunInterruptRequest.stopBackgroundWork — the composer's Stop ends this session's
			// background work with the turn; see bgTailer.stopBackgroundWork.
			stopBackgroundWorkForTurn(bg, resp)
			server.stopFollowed()
			// A Stop that ended a `!` shell command wrote its marker with that turn (shell_turn_stop.go).
			if !inbox.stoppedShellTurn(resp) {
				emit(evInterrupt, map[string]interface{}{})
			}
		case "reload":
			prevMode := job.Agent.PermissionMode
			applyRuntimeReload(job, resp.Content)
			envChanged := applyProviderEnv(job, resp)
			if prevMode != job.Agent.PermissionMode || envChanged {
				// Tear down any warm per-session OpenCode 2 loopback server so the
				// next turn starts a fresh server with the new permission mode / env.
				server.invalidate()
			}
			emit(evSystem, map[string]interface{}{"subtype": "resumed", "reason": "config_changed"})
		case "diff":
			reportOpenCodeDiff(inboxCtx, t, job)
		case "end":
			return true
		}
		return false
	}

	for {
		if activeID == "" {
			if endRequested {
				return stSucceeded, true, false
			}
			if ctx.Err() != nil || draining {
				return stCancelled, true, false
			}
			if len(queued) > 0 {
				resp := queued[0]
				queued = queued[1:]
				delete(queuedIDs, resp.TurnID)
				if handleIdle(resp) {
					return stSucceeded, true, false
				}
				continue
			}
		}

		select {
		case <-ctxDone:
			ctxDone = nil
			stopInbox()
			if activeCancel != nil {
				activeCancel(context.Canceled)
			}
		case <-shutdownDone:
			shutdownDone = nil
			draining = true
			stopInbox()
		case <-shutdownExpired:
			draining = true
			stopInbox()
			logln("OpenCode drain timeout for", job.SessionID+"; cancelling active turn")
			if activeCancel != nil {
				// Marked, as the Claude drain marks its own (watchShutdownDrain).
				emit(evInterrupt, stopInterruptPayload(shutdownCtx))
				activeCancel(errOpenCodeShutdownTimeout)
			}
		case result := <-activeDone:
			finishTurn(result)
		case item := <-inboxCh:
			if item.err != nil {
				// The lease: the poller retries every other failure itself.
				stopInbox()
				if activeCancel != nil {
					activeCancel(context.Canceled)
				}
				onLeaseLost(item.err)
				return stCancelled, true, false
			}
			resp := item.response
			if activeID == "" {
				if handleIdle(resp) {
					return stSucceeded, true, false
				}
				continue
			}
			switch resp.Kind {
			case "interrupt":
				// RunInterruptRequest.stopBackgroundWork — see bgTailer.stopBackgroundWork.
				stopBackgroundWorkForTurn(bg, resp)
				activeCancel(errOpenCodeInterrupted)
				emit(evInterrupt, map[string]interface{}{})
			case "steer":
				// One process per turn: the running child took its whole prompt at spawn and
				// there is no stdin to add to. Refuse it where the sender can see it.
				refuseUnsupportedSteer(resp.TurnID, resp.Content, providerOpenCode, job, emitFor, completeTurn)
			case "end":
				endRequested = true
				queued = nil
				queuedIDs = map[string]bool{}
				activeCancel(errOpenCodeEndRequested)
			case "reload":
				// The active child reads job.Agent while it builds args/config. Defer
				// mutations until it finishes so this turn has one immutable snapshot
				// and the next turn receives every queued partial reload in order.
				pendingReloads = append(pendingReloads, resp)
			case "diff":
				reportOpenCodeDiff(inboxCtx, t, job)
			case "message", "shell":
				if resp.TurnID != activeID && !inbox.isInflight(resp.TurnID) && !queuedIDs[resp.TurnID] && !endRequested {
					queued = append(queued, resp)
					queuedIDs[resp.TurnID] = true
				}
			}
		}
	}
}

func reportOpenCodeDiff(ctx context.Context, t *Transport, job *ClaimedSession) {
	liveFiles, livePatches := liveDiff(job.WT)
	liveBaseSha := job.WT.baseSha()
	if err := t.diffResultContext(ctx, job.SessionID, DiffResultRequest{
		ChangedFiles: liveFiles, ChangedDiff: livePatches,
		BaseSha:       liveBaseSha,
		WorktreeDirty: worktreeIsDirty(job.WT), BranchMerged: branchMergedInto(job.WT),
		WorktreeBranch: currentBranch(job.WT),
	}); err != nil && ctx.Err() == nil {
		logln("diff-result failed for", job.SessionID+":", err)
	}
}

func prepareOpenCodeTurn(ctx context.Context, t *Transport, job *ClaimedSession, resp *RunInboxResponse, pendingShellCtx []string) openCodePreparedTurn {
	prompt := resp.Content
	if len(pendingShellCtx) > 0 {
		prompt = strings.Join(pendingShellCtx, "\n") + "\n\n" + prompt
	}
	prepared := openCodePreparedTurn{Prompt: leadWithReplyFileCorrection(job.SessionID, resp, prompt)}
	for _, att := range resp.Attachments {
		data, err := t.fetchAttachment(ctx, job.SessionID, att.ID)
		if err != nil {
			logln("attachment fetch failed for", job.SessionID, att.ID+":", err)
			prepared.FailedAttachments = append(prepared.FailedAttachments, attachmentFailureName(att))
			continue
		}
		path, err := writeUpload(job.SessionID, att.FileName, att.ID, data)
		if err != nil {
			logln("attachment write failed for", job.SessionID, att.ID+":", err)
			prepared.FailedAttachments = append(prepared.FailedAttachments, attachmentFailureName(att))
			continue
		}
		prepared.FilePaths = append(prepared.FilePaths, path)
		prepared.AttachmentRefs = append(prepared.AttachmentRefs, map[string]interface{}{"id": att.ID, "mime": att.MimeType, "name": att.FileName})
	}
	if strings.TrimSpace(prepared.Prompt) == "" && len(prepared.FilePaths) > 0 {
		prepared.Prompt = "Please review the attached file(s)."
	}
	prepared.Prompt = prependPromptNote(attachmentFailurePromptNote(prepared.FailedAttachments), prepared.Prompt)
	return prepared
}

// openCodeVersionCache remembers the major version of the opencode binary last asked about, keyed
// by its path, size and mtime: `--version` costs a cold start of a 214 MB binary (seconds on a
// loaded box), and the answer only changes when the binary does.
var openCodeVersionCache struct {
	sync.Mutex
	key   string
	major int
}

// seedOpenCodeVersionCache records the major version from a verified version string
// (such as tool-versions.json) for binPath so the first OpenCode turn does not spawn
// `opencode --version`.
func seedOpenCodeVersionCache(binPath, version string) {
	major, ok := openCodeMajorFromVersion(firstLine(version))
	if !ok {
		return
	}
	info, err := os.Stat(binPath)
	if err != nil {
		return
	}
	key := fmt.Sprintf("%s|%d|%d", binPath, info.Size(), info.ModTime().UnixNano())
	openCodeVersionCache.Lock()
	openCodeVersionCache.key, openCodeVersionCache.major = key, major
	openCodeVersionCache.Unlock()
}

// openCodeMajorVersion reports which OpenCode CLI generation binPath is. OpenCode 2 (GitHub
// releases from v2.3.0, 2026-11) rewrote the CLI: `--pure`, `--dir`, `--variant` and
// `models --verbose` are gone, and every command talks to a shared background service unless
// told `--standalone`. An unreadable version answers 1, the CLI this runner was written against,
// and is not remembered, so the next turn asks again. That fails closed: 1.x flags on a 2.x binary
// stop at "Unrecognized flag: --pure" before any repository code loads.
//
// ctx bounds the probe (with engineVersionTimeout), so an interrupted turn stops waiting for it;
// the probe runs outside the lock, so one slow answer does not queue every other caller behind it.
func openCodeMajorVersion(ctx context.Context, binPath string) int {
	info, err := os.Stat(binPath)
	if err != nil {
		return 1
	}
	key := fmt.Sprintf("%s|%d|%d", binPath, info.Size(), info.ModTime().UnixNano())
	openCodeVersionCache.Lock()
	if openCodeVersionCache.key == key {
		major := openCodeVersionCache.major
		openCodeVersionCache.Unlock()
		return major
	}
	openCodeVersionCache.Unlock()
	if ver, ok := manifestEngineVersion(providerOpenCode, binPath); ok {
		if major, ok := openCodeMajorFromVersion(firstLine(ver)); ok {
			openCodeVersionCache.Lock()
			openCodeVersionCache.key, openCodeVersionCache.major = key, major
			openCodeVersionCache.Unlock()
			return major
		}
	}
	pctx, cancel := context.WithTimeout(ctx, engineVersionTimeout)
	defer cancel()
	out, err := engineCommandContext(pctx, binPath, "--version").Output()
	if err != nil {
		return 1
	}
	major, ok := openCodeMajorFromVersion(firstLine(string(out)))
	if !ok {
		return 1
	}
	openCodeVersionCache.Lock()
	openCodeVersionCache.key, openCodeVersionCache.major = key, major
	openCodeVersionCache.Unlock()
	return major
}

// openCodeMajorFromVersion reads the major number out of `opencode --version`: "1.19.6" from
// OpenCode 1, "opencode v2.4.4" from OpenCode 2.
func openCodeMajorFromVersion(version string) (int, bool) {
	number := versionNumber(version)
	if number == "" {
		return 0, false
	}
	major, err := strconv.Atoi(strings.SplitN(number, ".", 2)[0])
	if err != nil || major < 1 {
		return 0, false
	}
	return major, true
}

func openCodeCommandArgs(job *ClaimedSession, execDir string, filePaths []string, agentName string, major int) []string {
	return openCodeCommandArgsWithAttach(job, execDir, filePaths, agentName, major, "")
}

func openCodeCommandArgsWithAttach(job *ClaimedSession, execDir string, filePaths []string, agentName string, major int, attachURL string) []string {
	var args []string
	if major >= 2 {
		if attachURL != "" {
			// Attach to this session supervisor's private loopback `opencode serve`
			// so the Bun runtime and MCP connections stay warm across turn 2+ while
			// preserving strict per-session isolation. OpenCode 2 takes `--server=<url>`
			// (global flag), not `--attach=`.
			args = []string{"run", "--server=" + attachURL, "--format=json", "--thinking", "--agent=" + agentName}
		} else {
			// OpenCode 2 has no --pure: repository plugins are kept out by OPENCODE_DISABLE_PROJECT_CONFIG
			// (openCodeProjectConfigFlag). --standalone gives the turn a private server that reads this
			// process's environment and dies with it; without it the turn runs inside a background
			// service shared by every caller, which outlives the session's process tree and never sees
			// the session's own XDG_CONFIG_HOME or OPENCODE_CONFIG_CONTENT. There is no --dir either:
			// the working directory, which the caller sets to execDir, is the directory it runs in.
			args = []string{"run", "--standalone", "--format=json", "--thinking", "--agent=" + agentName}
		}
	} else {
		// --pure prevents repository plugins from executing outside Orbit's tool policy.
		args = []string{"--pure", "run", "--format=json", "--thinking", "--agent=" + agentName, "--dir=" + execDir}
	}
	if job.RuntimeSessionID != "" {
		args = append(args, "--session="+job.RuntimeSessionID)
	} else if strings.TrimSpace(job.Title) != "" {
		args = append(args, "--title="+job.Title)
	}
	model, effort := strings.TrimSpace(job.Agent.Model), strings.TrimSpace(job.Agent.Effort)
	if major >= 2 {
		if model == "" && effort != "" {
			model = openCodeBaseConfigModel(job)
		}
		if value := openCode2ModelValue(model, effort); value != "" {
			args = append(args, "--model="+value)
		}
	} else {
		if model != "" {
			args = append(args, "--model="+job.Agent.Model)
		}
		if effort != "" {
			args = append(args, "--variant="+job.Agent.Effort)
		}
	}
	permissionMode := strings.TrimSpace(job.Agent.PermissionMode)
	if permissionMode == "auto" || permissionMode == "bypassPermissions" {
		// This compatibility spelling works in both current OpenCode and releases
		// predating the public --auto alias. AcceptEdits remains narrowly expressed
		// in the agent permissions; only Auto/Bypass approve every asked permission.
		args = append(args, "--dangerously-skip-permissions")
	}
	for _, path := range filePaths {
		args = append(args, "--file="+path)
	}
	return args
}

// openCode2Catalog is what the last OpenCode 2 model probe (fetchOpenCode2ModelCatalog) found:
// each model's variants, and the model OpenCode runs when it is given none.
var openCode2Catalog struct {
	sync.Mutex
	levels       map[string][]string
	defaultModel string
}

func rememberOpenCode2Catalog(models []ModelInfo, defaultModel string) {
	levels := make(map[string][]string, len(models))
	for _, m := range models {
		levels[m.Value] = m.ReasoningLevels
	}
	openCode2Catalog.Lock()
	openCode2Catalog.levels, openCode2Catalog.defaultModel = levels, defaultModel
	openCode2Catalog.Unlock()
}

// openCode2ModelValue is the --model an OpenCode 2 turn runs with. OpenCode 2 names the variant
// inside the model (provider/model#variant; there is no --variant), and fails the turn outright on
// a variant the model lacks ("Variant unavailable for opencode/big-pickle: high", 2.4.4), where
// OpenCode 1 ran the model at its default. So:
//   - an effort with no model goes on the model OpenCode would run anyway, the probe's default,
//     when that model has it; otherwise no --model, and the default runs at its default;
//   - an effort a catalogued model lacks is dropped, so the model runs at its default;
//   - a model the catalog does not list (one only this session's config defines) keeps its effort.
func openCode2ModelValue(model, effort string) string {
	openCode2Catalog.Lock()
	defer openCode2Catalog.Unlock()
	fromDefault := false
	if model == "" {
		if effort == "" {
			return ""
		}
		model, fromDefault = openCode2Catalog.defaultModel, true
		if model == "" {
			return ""
		}
	}
	if effort == "" || strings.Contains(model, "#") {
		// A model that already names its variant keeps it.
		return model
	}
	levels, known := openCode2Catalog.levels[model]
	if known && !slices.Contains(levels, effort) {
		if fromDefault {
			return ""
		}
		return model
	}
	return model + "#" + effort
}

// openCodeBaseConfigModel is the "model" of the configuration a turn starts from (the agent's
// OPENCODE_CONFIG_CONTENT, else the runner's: the same base openCodeConfigContent builds on). It
// outranks the probe's default, which never saw that configuration.
func openCodeBaseConfigModel(job *ClaimedSession) string {
	base := strings.TrimSpace(job.Agent.Env["OPENCODE_CONFIG_CONTENT"])
	if base == "" {
		base = strings.TrimSpace(os.Getenv("OPENCODE_CONFIG_CONTENT"))
	}
	var config struct {
		Model string `json:"model"`
	}
	if base == "" || json.Unmarshal([]byte(base), &config) != nil {
		return ""
	}
	return strings.TrimSpace(config.Model)
}

func openCodeBaseEnv(job *ClaimedSession, execDir, scratchDir, configContent string, major int) []string {
	// A session's configuration directory is its own. OpenCode always merges the machine's global
	// configuration (~/.config/opencode/opencode.json…), which can carry mcp servers, plugins
	// (npm modules — arbitrary code), instructions and agents: capability that belongs to whoever
	// set the machine up, not to the session, and the same session would offer different tools on
	// another machine. OPENCODE_CONFIG_DIR is not the lever — 1.18.35 ignores it (`opencode debug
	// paths` keeps reporting the global directory) — and OPENCODE_CONFIG only adds a layer.
	// XDG_CONFIG_HOME moves the configuration directory; the data directory, where the sign-in
	// lives, is a different variable and stays put (but see openCodeOrbitDataHome).
	_ = os.MkdirAll(openCodeConfigDir(scratchDir), machineHomePerm)
	env := replaceEnv(envWithAgent(job.Agent.Env), map[string]string{
		"PWD":                          execDir,
		"XDG_CONFIG_HOME":              openCodeConfigDir(scratchDir),
		"OPENCODE_CONFIG_CONTENT":      configContent,
		"OPENCODE_CLIENT":              "orbit",
		"OPENCODE_DISABLE_AUTOUPDATE":  "1",
		"OPENCODE_DISABLE_FILEWATCHER": "1",
		// Orbit conversations must never be published through OpenCode's sharing
		// service. The disable flag also stops an already-shared resumed session
		// from syncing new messages; the auto flag is cleared for older releases.
		// OpenCode 2 reads neither variable: there only the inline config's
		// "share": "disabled" (openCodeConfigContent) applies.
		"OPENCODE_DISABLE_SHARE": "1",
		"OPENCODE_AUTO_SHARE":    "0",
		// Project MCP servers start before OpenCode asks agent permissions. Disable
		// all repository config in guarded modes so an untrusted checkout cannot
		// execute a local MCP process outside Orbit's policy. Inline, agent-owned
		// config above remains enabled and supplies Orbit's authorized MCP servers.
		"OPENCODE_DISABLE_PROJECT_CONFIG": openCodeProjectConfigFlag(job.Agent.PermissionMode, major),
		"ORBIT_SESSION_ID":                publicID(job.SessionID),
		"ORBIT_AGENT_ID":                  publicID(job.AgentID),
		"ORBIT_TASK_ID":                   publicID(job.TaskID),
		"ORBIT_ALLOW_ORCHESTRATION":       orchestrationEnv(job.AllowOrchestration),
		envWatches:                        watchesEnv(job.WatchesDisabled),
		envWiki:                           wikiEnv(job.WikiDisabled),
		envDocuments:                      documentsEnv(job.DocumentsDisabled),
		envBrowser:                        browserEnv(job.BrowserEnabled),
		envSandbox:                        sandboxEnv(job.SandboxEnabled),
		envPreview:                        previewEnv(job.PreviewEnabled),
		envServices:                       servicesEnv(job.ServicesEnabled),
		envWorkflows:                      workflowsEnv(job.WorkflowsDisabled),
		envScheduleRun:                    scheduleRunEnv(job.ScheduleRun),
		envOrchestrationToken:             job.OrchestrationToken,
		envMCPPermissionPrompt:            "0",
		envSpawnDepth:                     strconv.Itoa(job.SpawnDepth),
	})
	if job.NoMachineSetup {
		_ = os.MkdirAll(openCodeOrbitDataHome(), machineHomePerm)
		env = envWithValue(env, "XDG_DATA_HOME", openCodeOrbitDataHome())
	}
	if isLandingReadOnlySession(job) {
		env = append(withoutOrbitGitCredential(env), envSessionRole+"="+job.OpenedBy)
		env = append(env, readOnlySessionGitEnv()...)
	}
	// Runner-hosted background jobs (mcp__orbit__bg_run), for `orbit mcp` to
	// inherit; also written into the MCP server's own environment block by
	// openCodeConfigContent, since that is the one OpenCode passes it.
	//
	// OpenCode gets the transport and no guard. OpenCode 1's bash tool has no
	// background mode to refuse. OpenCode 2's shell tool has one ("background":
	// true), which lives and dies with the session's private server
	// (opencode_background.go); bg_run is what outlasts it.
	// An agent's `cmd &` still dies with the engine, and note that OpenCode spawns
	// its shell tool with detached:true (its own process group), which is the case
	// terminateSessionProcessTree's ppid walk exists to catch. Stage 4 verdict.
	env = append(env, bgJobEnvPairs(job.SessionID)...)
	// On the Orbit Cloud runner with the browser on, a tool the agent runs opens its pages there (browser_opener.go).
	return browserOpenerEnv(openCodeLoopbackProxyEnv(env), job.BrowserEnabled)
}

// OpenCode's private server and standalone mode both use loopback HTTP.
func openCodeLoopbackProxyEnv(env []string) []string {
	for _, key := range []string{"HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"} {
		if envValue(env, key) == "" {
			continue
		}
		lower, upper := envValue(env, "no_proxy"), envValue(env, "NO_PROXY")
		if lower == "" {
			lower = upper
		}
		if upper == "" {
			upper = lower
		}
		replacements := map[string]string{}
		for key, list := range map[string]string{"no_proxy": lower, "NO_PROXY": upper} {
			if !noProxyCovers(list, "127.0.0.1") {
				if list != "" {
					list += ","
				}
				replacements[key] = list + "127.0.0.1"
			}
		}
		if len(replacements) != 0 {
			return replaceEnv(append([]string(nil), env...), replacements)
		}
		break
	}
	return env
}

func runOpenCodeTurn(ctx context.Context, job *ClaimedSession, execDir, scratchDir, prompt string, filePaths []string, emit emitFn) openCodeTurnResult {
	return runOpenCodeTurnWithServer(ctx, job, execDir, scratchDir, prompt, filePaths, emit, nil)
}

func runOpenCodeTurnWithServer(ctx context.Context, job *ClaimedSession, execDir, scratchDir, prompt string, filePaths []string, emit emitFn, server *openCodeSessionServer) openCodeTurnResult {
	// The start-up limits (opencode_startup.go) run from here: the turn's OpenCode start, private server included.
	started := time.Now()
	result := openCodeTurnResult{Status: stSucceeded, Subtype: "success", RuntimeSessionID: job.RuntimeSessionID, Model: job.Agent.Model}
	if ctx.Err() != nil {
		return cancelledOpenCodeTurn(ctx, result.RuntimeSessionID)
	}
	var escaping []string
	if openCodeGuardedMode(job.Agent.PermissionMode) {
		var err error
		if escaping, err = openCodeEscapingWorkspacePaths(execDir); err != nil {
			message := "refusing unsafe OpenCode workspace: " + err.Error()
			result.Status, result.Subtype, result.Error, result.Result = stFailed, "config_error", message, message
			result.code = failureCodeWorkDirUnusable
			emit(evError, errorEvent(message, result.code))
			return result
		}
		if len(escaping) > 0 {
			// Denied below in the agent's permission map rather than failing the turn: a
			// checkout may legitimately link a vendor dir (Orbit's own worktrees symlink
			// node_modules), and refusing outright would make those sessions unusable.
			emit(evSystem, map[string]interface{}{
				"subtype": "workspace_symlinks_denied",
				"paths":   escaping,
			})
		}
	}
	// The turn runs the binary whose version was read, not whatever PATH names a moment later.
	binPath, err := exec.LookPath(providerOpenCode)
	if err != nil {
		binPath = providerOpenCode
	}
	major := openCodeMajorVersion(ctx, binPath)
	if ctx.Err() != nil {
		return cancelledOpenCodeTurn(ctx, result.RuntimeSessionID)
	}

	buildConfig := func(agentName string) (string, []string, error) {
		configContent, cfgErr := openCodeConfigContent(job, scratchDir, agentName, escaping)
		if cfgErr == nil && major >= 2 && !openCodeGuardedMode(job.Agent.PermissionMode) {
			configContent, cfgErr = openCodeWithProjectInstructions(configContent, execDir)
		}
		if cfgErr != nil {
			return "", nil, cfgErr
		}
		return configContent, openCodeBaseEnv(job, execDir, scratchDir, configContent, major), nil
	}

	var agentName string
	var baseEnv []string

	if major >= 2 && server != nil {
		reusedName := server.reuseAgentName()
		if reusedName != "" {
			agentName = reusedName
		} else {
			agentName, err = newOpenCodeAgentName()
			if err != nil {
				message := "create isolated OpenCode agent name: " + err.Error()
				result.Status, result.Subtype, result.Error, result.Result = stFailed, "config_error", message, message
				result.code = failureCodeEngineStateUnusable
				emit(evError, errorEvent(message, result.code))
				return result
			}
		}
		_, baseEnv, err = buildConfig(agentName)
		if err != nil {
			result.Status, result.Subtype, result.Error, result.Result = stFailed, "config_error", err.Error(), err.Error()
			result.code = errorCode(err)
			emit(evError, errorEvent(err.Error(), result.code))
			return result
		}
		fingerprint := openCodeServerFingerprint(binPath, execDir, scratchDir, job, escaping, baseEnv)
		running, srvErr := server.acquire(ctx, fingerprint, func(reuseMismatch bool) (openCodeServerSpec, error) {
			if reuseMismatch && reusedName != "" {
				freshName, nameErr := newOpenCodeAgentName()
				if nameErr != nil {
					return openCodeServerSpec{}, fmt.Errorf("create isolated OpenCode agent name: %w", nameErr)
				}
				_, freshEnv, cfgErr := buildConfig(freshName)
				if cfgErr != nil {
					return openCodeServerSpec{}, cfgErr
				}
				agentName = freshName
				baseEnv = freshEnv
				fingerprint = openCodeServerFingerprint(binPath, execDir, scratchDir, job, escaping, baseEnv)
			}
			return openCodeServerSpec{
				BinPath:     binPath,
				ExecDir:     execDir,
				AgentName:   agentName,
				BaseEnv:     baseEnv,
				Fingerprint: fingerprint,
			}, nil
		})
		if ctx.Err() != nil {
			if running != nil {
				server.release(running, false)
			}
			return cancelledOpenCodeTurn(ctx, result.RuntimeSessionID)
		}
		if srvErr == nil && running != nil {
			attachEnv := openCodeServerAuthEnv(baseEnv, running.password)
			if job.RuntimeSessionID == "" {
				// Create the session before `run`, so its id is reported now rather than with OpenCode's first output
				// event, which a provider that never answers holds back indefinitely.
				idCtx, cancelID := context.WithDeadline(ctx, started.Add(openCodeSessionIDTimeout))
				id, idErr := createOpenCodeServerSession(idCtx, running, job.Title)
				idTimedOut := idErr != nil && errors.Is(idCtx.Err(), context.DeadlineExceeded)
				cancelID()
				if ctx.Err() != nil {
					server.release(running, false)
					return cancelledOpenCodeTurn(ctx, result.RuntimeSessionID)
				}
				if idTimedOut {
					server.release(running, false)
					what := fmt.Sprintf("OpenCode did not create its session within %s, so Orbit stopped it.", openCodeSilentFor(openCodeSessionIDTimeout))
					return failOpenCodeStartup(result, newOpenCodeStartupFailure(what, nil, attachEnv, started, "", execDir), emit)
				}
				if idErr != nil {
					// Not a limit: the id then comes with the first output event, as before.
					logln("opencode session create failed for", job.SessionID+"; its id comes with the first output:", idErr)
				} else {
					turnJob := *job
					turnJob.RuntimeSessionID = id
					job = &turnJob
					result.RuntimeSessionID = id
					emit(evSystem, map[string]interface{}{"subtype": "init", "sessionId": id, "provider": providerOpenCode})
				}
			}
			attachArgs := openCodeCommandArgsWithAttach(job, execDir, filePaths, running.agentName, major, running.url)
			outcome := execOpenCodeProcess(ctx, job, binPath, attachArgs, execDir, attachEnv, prompt, emit, running.url, true, true, started, server, running)
			if ctx.Err() != nil {
				// Interrupt/cancel/end must also reap the private server so no tool
				// subprocess spawned by the server can outlive the cancelled turn.
				server.release(running, false)
				return outcome.result
			}
			if outcome.failedBefore {
				logln("opencode attach failed for", job.SessionID+"; falling back to --standalone:", outcome.failReason)
				server.release(running, false)
			} else {
				keepWarm := running.alive() && outcome.scannerErr == nil && (outcome.waitErr == nil || outcome.result.Subtype == "error")
				server.release(running, keepWarm)
				return outcome.result
			}
		} else if srvErr != nil {
			logln("opencode private server startup failed for", job.SessionID+"; falling back to --standalone:", srvErr)
		}
	} else {
		if server != nil {
			server.invalidate()
		}
		agentName, err = newOpenCodeAgentName()
		if err != nil {
			message := "create isolated OpenCode agent name: " + err.Error()
			result.Status, result.Subtype, result.Error, result.Result = stFailed, "config_error", message, message
			result.code = failureCodeEngineStateUnusable
			emit(evError, errorEvent(message, result.code))
			return result
		}
		_, baseEnv, err = buildConfig(agentName)
		if err != nil {
			result.Status, result.Subtype, result.Error, result.Result = stFailed, "config_error", err.Error(), err.Error()
			result.code = errorCode(err)
			emit(evError, errorEvent(err.Error(), result.code))
			return result
		}
	}

	args := openCodeCommandArgsWithAttach(job, execDir, filePaths, agentName, major, "")
	return execOpenCodeProcess(ctx, job, binPath, args, execDir, baseEnv, prompt, emit, "", false, false, started, nil, nil).result
}

// openCodeAttachStderrHold is how long an attached run's first error output waits, in case the attach fails at once.
const openCodeAttachStderrHold = 500 * time.Millisecond

type openCodeExecOutcome struct {
	result       openCodeTurnResult
	sawEvent     bool
	failedBefore bool
	failReason   string
	waitErr      error
	scannerErr   error
}

func execOpenCodeProcess(ctx context.Context, job *ClaimedSession, binPath string, args []string, execDir string, env []string, prompt string, emit emitFn, attachURL string, attached bool, allowFallback bool, started time.Time, server *openCodeSessionServer, running *openCodeRunningServer) openCodeExecOutcome {
	result := openCodeTurnResult{Status: stSucceeded, Subtype: "success", RuntimeSessionID: job.RuntimeSessionID, Model: job.Agent.Model}
	// procCtx is the process's own: cancelled with errOpenCodeNoOutput when the first-output limit passes, which
	// kills its process tree as a cancelled turn's would (configureSessionProcessTree). It ends with the turn's, unless
	// the turn is over before the process is (opencode_background.go).
	procCtx, cancelProc := context.WithCancelCause(context.WithoutCancel(ctx))
	untie := context.AfterFunc(ctx, func() { cancelProc(context.Cause(ctx)) })
	followed := false
	defer func() {
		if !followed {
			cancelProc(nil)
		}
	}()
	cmd := engineCommandContext(procCtx, binPath, args...)
	cmd.Dir = execDir
	cmd.Env = env
	cmd.Stdin = strings.NewReader(prompt)
	configureSessionProcessTree(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		if allowFallback {
			return openCodeExecOutcome{failedBefore: true, failReason: "stdout pipe: " + err.Error()}
		}
		return openCodeExecOutcome{result: failedOpenCodeSpawn("stdout", err, emit)}
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		if allowFallback {
			return openCodeExecOutcome{failedBefore: true, failReason: "stderr pipe: " + err.Error()}
		}
		return openCodeExecOutcome{result: failedOpenCodeSpawn("stderr", err, emit)}
	}
	if attached {
		err = startSessionProcess(cmd)
		if err == nil {
			trackMemoryRoots(job.SessionID, false, cmd.Process.Pid)
		}
	} else {
		err = startSessionEngine(cmd, job.SessionID)
	}
	if err != nil {
		if ctx.Err() != nil {
			return openCodeExecOutcome{result: cancelledOpenCodeTurn(ctx, result.RuntimeSessionID)}
		}
		if allowFallback {
			return openCodeExecOutcome{failedBefore: true, failReason: err.Error()}
		}
		return openCodeExecOutcome{result: failedOpenCodeSpawn("process", err, emit)}
	}
	result.handed = true
	if spawned := subagentSpawnedHook(ctx); spawned != nil {
		spawned(cmd)
	}

	var gotOutput atomic.Bool
	silence := time.AfterFunc(time.Until(started.Add(openCodeFirstOutputTimeout)), func() {
		if !gotOutput.Load() {
			cancelProc(errOpenCodeNoOutput)
		}
	})
	defer silence.Stop()

	// Error output is shown as it arrives: held back until the first event, it was lost whenever the turn ended
	// before one. Its tail is also kept for a failure's reason. While an attach may still fall back to --standalone its
	// first lines wait up to openCodeAttachStderrHold, or for its end once it reported an attach error, and only that
	// fallback drops them: the turn goes on without it.
	var stderrMu sync.Mutex
	var stderrTail, stderrHeld []string
	stderrLive := !allowFallback
	var attachFailed atomic.Bool
	showStderr := func() {
		stderrMu.Lock()
		defer stderrMu.Unlock()
		stderrLive = true
		for _, line := range stderrHeld {
			emit(evSystem, map[string]interface{}{"stderr": line})
		}
		stderrHeld = nil
	}
	var stderrWG sync.WaitGroup
	stderrWG.Add(1)
	go func() {
		defer stderrWG.Done()
		scanner := bufio.NewScanner(stderr)
		scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
		for scanner.Scan() {
			line := stripANSI(scanner.Text()) + "\n"
			stderrMu.Lock()
			stderrTail = lastN(append(stderrTail, line), openCodeDiagLines)
			if stderrLive {
				emit(evSystem, map[string]interface{}{"stderr": line})
			} else if stderrHeld = append(stderrHeld, line); len(stderrHeld) == 1 {
				time.AfterFunc(openCodeAttachStderrHold, func() {
					if !attachFailed.Load() {
						showStderr()
					}
				})
			}
			stderrMu.Unlock()
		}
	}()

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 0, 1024*1024), 16*1024*1024)
	// Occupancy accumulates over the turn's steps but only ships with turn_end; report it as it
	// moves so a long turn's gauge isn't stuck at its pre-turn reading.
	var ctxPing contextPinger
	sawEvent := false
	var attachErrMsg string
	lines := readOpenCodeLines(scanner)
	// A `background_wait` of this turn, until its last events are in too (openCodeWaitSettle).
	var wait map[string]interface{}
	var settled <-chan time.Time
	lastStepClosed := false
	for {
		if wait != nil && (lastStepClosed || settled == nil) {
			if openCodeTurnOverAtWait(ctx, running, wait, emit, &result) && untie() {
				followed = true
				server.follow(running, cmd, cancelProc, lines, &stderrWG, emit, job)
				if result.Result == "" {
					result.Result = result.Error
				}
				return openCodeExecOutcome{result: result, sawEvent: true}
			}
			wait = nil
		}
		var line string
		open := true
		select {
		case line, open = <-lines:
		case <-settled:
			settled = nil
			continue
		}
		if !open {
			break
		}
		var event map[string]interface{}
		if err := json.Unmarshal([]byte(line), &event); err != nil {
			logln("opencode emitted invalid JSON:", firstLine(line))
			continue
		}
		if allowFallback && !sawEvent {
			if msg := openCodeAttachError(event, attachURL, job.RuntimeSessionID); msg != "" {
				attachErrMsg = msg
				attachFailed.Store(true)
				continue
			}
		}
		if !sawEvent {
			sawEvent = true
			gotOutput.Store(true)
			silence.Stop()
			showStderr()
		}
		switch eventType := firstString(event, "type"); {
		case eventType == "background_wait" && running != nil:
			wait, settled = event, time.After(openCodeWaitSettle)
		case eventType == "step_start" || eventType == "step_finish":
			lastStepClosed = openCodeLastStepClosed(event)
		}
		handleOpenCodeEvent(event, emit, &result)
		ctxPing.ping(emit, result.ContextTokens, job)
	}
	waitErr := waitSessionProcessTree(cmd)
	stderrWG.Wait()
	scanErr := scanner.Err()
	if ctx.Err() != nil {
		showStderr()
		applyOpenCodeCancellation(ctx, &result)
		return openCodeExecOutcome{result: result, sawEvent: sawEvent, waitErr: waitErr, scannerErr: scanErr}
	}
	stderrMu.Lock()
	stderrLines := append([]string(nil), stderrTail...)
	stderrMu.Unlock()
	if errors.Is(context.Cause(procCtx), errOpenCodeNoOutput) && !sawEvent {
		showStderr()
		what := fmt.Sprintf("OpenCode started but gave no output for %s, so Orbit stopped it.", openCodeSilentFor(openCodeFirstOutputTimeout))
		failure := newOpenCodeStartupFailure(what, stderrLines, env, started, result.RuntimeSessionID, execDir)
		return openCodeExecOutcome{result: failOpenCodeStartup(result, failure, emit), waitErr: waitErr, scannerErr: scanErr}
	}
	if attachErrMsg != "" || (allowFallback && !sawEvent && (scanErr != nil || waitErr != nil)) {
		var reasonParts []string
		if attachErrMsg != "" {
			reasonParts = append(reasonParts, attachErrMsg)
		}
		if scanErr != nil {
			reasonParts = append(reasonParts, scanErr.Error())
		}
		if waitErr != nil {
			reasonParts = append(reasonParts, waitErr.Error())
		}
		if tail := strings.TrimSpace(strings.Join(lastN(stderrLines, 5), "")); tail != "" {
			reasonParts = append(reasonParts, tail)
		}
		stderrMu.Lock()
		stderrHeld = nil
		stderrMu.Unlock()
		return openCodeExecOutcome{
			failedBefore: true,
			failReason:   strings.Join(reasonParts, ": "),
			waitErr:      waitErr,
			scannerErr:   scanErr,
		}
	}
	showStderr()
	if scanErr != nil && result.Status == stSucceeded {
		result.Status, result.Subtype, result.Error = stFailed, "stream_error", scanErr.Error()
		result.code = failureCodeEngineProtocol
		emit(evError, errorEvent(result.Error, result.code))
	} else if waitErr != nil && result.Status == stSucceeded {
		result.Status, result.Subtype, result.Error = stFailed, "process_error", waitErr.Error()
		result.code = failureCodeEngineExited
		emit(evError, errorEvent(result.Error, result.code))
	}
	if result.Result == "" {
		result.Result = result.Error
	}
	return openCodeExecOutcome{result: result, sawEvent: sawEvent, waitErr: waitErr, scannerErr: scanErr}
}

// openCodeAttachError identifies a connection failure for the server of this turn.
func openCodeAttachError(event map[string]interface{}, attachURL, runtimeSessionID string) string {
	if attachURL == "" || firstString(event, "type") != "error" {
		return ""
	}
	sessionID := firstString(event, "sessionID", "sessionId")
	if sessionID != "" && sessionID != runtimeSessionID {
		return ""
	}
	msg, _ := openCodeError(event["error"])
	if msg == "Could not reach server at "+attachURL ||
		strings.HasPrefix(msg, "Could not reach server at "+attachURL+":") ||
		strings.HasPrefix(msg, "Server at "+attachURL+" ") {
		return msg
	}
	return ""
}

func cancelledOpenCodeTurn(ctx context.Context, runtimeSessionID string) openCodeTurnResult {
	result := openCodeTurnResult{RuntimeSessionID: runtimeSessionID}
	applyOpenCodeCancellation(ctx, &result)
	return result
}

func applyOpenCodeCancellation(ctx context.Context, result *openCodeTurnResult) {
	if errors.Is(context.Cause(ctx), errOpenCodeInterrupted) {
		result.Status = stInterrupted
		result.Subtype = "interrupted"
		return
	}
	result.Status = stCancelled
	result.Subtype = "cancelled"
}

func failedOpenCodeSpawn(stage string, err error, emit emitFn) openCodeTurnResult {
	message := "failed to start OpenCode " + stage + ": " + err.Error()
	emit(evError, errorEvent(message, failureCodeEngineStartFailed))
	return openCodeTurnResult{Status: stFailed, Subtype: "spawn_failed", Error: message, Result: message, code: failureCodeEngineStartFailed}
}

// openCodeTurnStartEmit is emit for one delivery of a turn, the first step_start going with "provider": that makes it an
// event the control plane stores (link_events_kind.go). OpenCode reports tool_use only after the tool has finished, so
// this row is what says, until then, that the turn has started and must be resumed rather than replayed when it is
// handed out again (RUNTIME_STARTED_SYSTEM_SUBTYPE, resume-continuation.ts). A crash before the event is sent or
// spooled leaves the turn replayable. One row a turn: the later steps stay pings, and so does every step of a turn
// handed out again with its start already recorded.
//
// The stderr reader emits through this too, from a goroutine of its own, so the flag is atomic: it holds whichever
// goroutine calls, with or without -race.
func openCodeTurnStartEmit(emit emitFn, recorded bool) emitFn {
	var started atomic.Bool
	started.Store(recorded)
	return func(eventType string, payload map[string]interface{}) {
		if eventType == evSystem && payload["subtype"] == "step_start" && started.CompareAndSwap(false, true) {
			payload = linkWithProvider(payload, providerOpenCode)
		}
		emit(eventType, payload)
	}
}

func handleOpenCodeEvent(event map[string]interface{}, emit emitFn, result *openCodeTurnResult) {
	sessionID := firstString(event, "sessionID", "sessionId")
	if sessionID != "" && result.RuntimeSessionID == "" {
		result.RuntimeSessionID = sessionID
		emit(evSystem, map[string]interface{}{"subtype": "init", "sessionId": sessionID, "provider": providerOpenCode})
	}
	eventType := firstString(event, "type")
	part := mapValue(event["part"])
	switch eventType {
	case "step_start":
		// Bare, this is a progress ping, which nothing stores. The turn's first one goes
		// as its start marker (openCodeTurnStartEmit).
		result.Started = true
		emit(evSystem, map[string]interface{}{"subtype": "step_start", "sessionId": sessionID})
	case "text":
		if text := firstString(part, "text"); text != "" {
			emit(evAssistant, map[string]interface{}{"text": text})
			result.Result = text
			result.Produced = true
		}
	case "reasoning":
		if text := firstString(part, "text"); text != "" {
			emit(evThinking, map[string]interface{}{"text": text})
		}
	case "tool_use":
		result.Produced = true
		handleOpenCodeTool(part, emit)
	case "step_finish":
		result.NumTurns++
		result.CostUSD += toFloat(firstPresent(part, "cost"))
		if usage, contextTokens := openCodeUsage(part["tokens"]); usage != nil {
			if result.Usage == nil {
				result.Usage = &TokenUsage{}
			}
			result.Usage.InputTokens += usage.InputTokens
			result.Usage.OutputTokens += usage.OutputTokens
			result.Usage.CacheCreationInputTokens += usage.CacheCreationInputTokens
			result.Usage.CacheReadInputTokens += usage.CacheReadInputTokens
			result.ContextTokens = contextTokens
		}
	case "error":
		message, auth := openCodeError(event["error"])
		if auth && !isAuthError(message) {
			message = "Failed to authenticate: " + message
		} else {
			message = asAuthError(message)
		}
		if message == "" {
			// The failure still needs a reason: without one, the control plane fell back to the agent's last reply.
			message = "OpenCode reported an error without a message."
		}
		result.Status, result.Subtype, result.Error = stFailed, "error", message
		if ms := toFloat(mapValue(event["error"])["retryAfterMs"]); ms > 0 {
			result.RetryAt = time.Now().Add(time.Duration(ms) * time.Millisecond)
		}
		payload := map[string]interface{}{"message": message}
		if isOpenCodeFreeModelFailure(result.Model, message) {
			payload["code"], payload["model"] = freeModelUnavailableCode, result.Model
		}
		emit(evError, payload)
	}
}

func handleOpenCodeTool(part map[string]interface{}, emit emitFn) {
	if part == nil {
		return
	}
	state := mapValue(part["state"])
	if state == nil {
		return
	}
	id := firstString(part, "callID", "id")
	rawName := firstString(part, "tool")
	name := canonicalOpenCodeToolName(rawName)
	input := normalizeOpenCodeToolInput(rawName, firstPresent(state, "input"))
	emit(evToolUse, map[string]interface{}{"id": fallbackID(id, "opencode-tool"), "name": name, "input": input})
	status := strings.ToLower(firstString(state, "status"))
	content := firstPresent(state, "output", "error")
	emit(evToolResult, map[string]interface{}{"toolUseId": fallbackID(id, "opencode-tool"), "content": content, "isError": status == "error" || status == "failed"})
}

func canonicalOpenCodeToolName(name string) string {
	if strings.HasPrefix(name, "orbit_") {
		return "mcp__orbit__" + strings.TrimPrefix(name, "orbit_")
	}
	switch strings.ToLower(name) {
	case "bash":
		return "Bash"
	case "read":
		return "Read"
	case "write":
		return "Write"
	case "edit":
		return "Edit"
	case "multiedit", "multi_edit":
		return "MultiEdit"
	case "apply_patch", "applypatch", "patch":
		return "ApplyPatch"
	case "glob":
		return "Glob"
	case "grep":
		return "Grep"
	case "todowrite", "todo_write":
		return "TodoWrite"
	case "todoread", "todo_read":
		return "TodoRead"
	case "webfetch", "web_fetch":
		return "WebFetch"
	case "websearch", "web_search":
		return "WebSearch"
	case "task":
		return "Task"
	case "agent":
		return "Agent"
	case "question", "askuserquestion", "ask_user_question":
		return "AskUserQuestion"
	case "toolsearch", "tool_search":
		return "ToolSearch"
	case "exitplanmode", "exit_plan_mode":
		return "ExitPlanMode"
	case "skill":
		return "Skill"
	case "lsp":
		return "LSP"
	case "list":
		return "List"
	}
	return name
}

func normalizeOpenCodeToolInput(name string, value interface{}) interface{} {
	if strings.HasPrefix(name, "orbit_") {
		return value
	}
	switch strings.ToLower(name) {
	case "bash", "read", "write", "edit", "multiedit", "multi_edit", "apply_patch", "applypatch", "patch",
		"glob", "grep", "todowrite", "todo_write", "todoread", "todo_read", "webfetch", "web_fetch",
		"websearch", "web_search", "task", "agent", "question", "askuserquestion", "ask_user_question",
		"toolsearch", "tool_search", "exitplanmode", "exit_plan_mode", "skill", "lsp", "list":
		value = normalizeOpenCodeInputKeys(value)
	default:
		return value
	}
	if strings.EqualFold(name, "grep") {
		if input := mapValue(value); input != nil && input["glob"] == nil && input["include"] != nil {
			input["glob"] = input["include"]
			delete(input, "include")
		}
	}
	return value
}

func normalizeOpenCodeInputKeys(value interface{}) interface{} {
	switch current := value.(type) {
	case map[string]interface{}:
		out := make(map[string]interface{}, len(current))
		for key, item := range current {
			out[key] = normalizeOpenCodeInputKeys(item)
		}
		for old, canonical := range map[string]string{
			"filePath":             "file_path",
			"oldString":            "old_string",
			"newString":            "new_string",
			"replaceAll":           "replace_all",
			"patchText":            "patch_text",
			"numResults":           "num_results",
			"contextMaxCharacters": "context_max_characters",
			"subagentType":         "subagent_type",
			"taskId":               "task_id",
		} {
			if item, ok := current[old]; ok {
				if _, exists := current[canonical]; !exists {
					out[canonical] = normalizeOpenCodeInputKeys(item)
				}
				delete(out, old)
			}
		}
		return out
	case []interface{}:
		out := make([]interface{}, len(current))
		for i, item := range current {
			out[i] = normalizeOpenCodeInputKeys(item)
		}
		return out
	default:
		return value
	}
}

func openCodeUsage(v interface{}) (*TokenUsage, int) {
	tokens := mapValue(v)
	if tokens == nil {
		return nil, 0
	}
	cache := mapValue(tokens["cache"])
	input := toInt(tokens["input"])
	output := toInt(tokens["output"])
	reasoning := toInt(tokens["reasoning"])
	read, write := 0, 0
	if cache != nil {
		read, write = toInt(cache["read"]), toInt(cache["write"])
	}
	// Current OpenCode releases report visible output and reasoning separately.
	// Older releases included reasoning in output; a present total lets us retain
	// compatibility without double-counting their payloads.
	reportedTotal := toInt(tokens["total"])
	outputTokens := output + reasoning
	if reportedTotal > 0 && reportedTotal <= input+output+read+write {
		outputTokens = output
	}
	usage := &TokenUsage{InputTokens: input, OutputTokens: outputTokens, CacheCreationInputTokens: write, CacheReadInputTokens: read}
	contextTokens := reportedTotal
	if contextTokens <= 0 {
		contextTokens = input + outputTokens + read + write
	}
	return usage, contextTokens
}

func openCodeError(v interface{}) (message string, providerAuth bool) {
	errValue := mapValue(v)
	if errValue == nil {
		return asString(v), false
	}
	name := firstString(errValue, "name", "type")
	data := mapValue(errValue["data"])
	message = firstString(data, "message", "responseBody")
	if message == "" {
		message = firstString(errValue, "message", "error")
	}
	if provider := firstString(data, "providerID", "providerId"); provider != "" {
		message = "[" + provider + "] " + message
	}
	if message == "" {
		if raw, err := json.Marshal(errValue); err == nil {
			message = string(raw)
		}
	}
	// OpenCode can report a rejected API key as an APIError with the 401 only in data.
	statusCode, _ := data["statusCode"].(float64)
	return message, name == "ProviderAuthError" || (name == "APIError" && statusCode == 401)
}

func newOpenCodeAgentName() (string, error) {
	var entropy [16]byte
	if _, err := rand.Read(entropy[:]); err != nil {
		return "", err
	}
	return "orbit" + hex.EncodeToString(entropy[:]), nil
}

// openCodeConfigDir is the configuration directory a session's OpenCode runs with (XDG_CONFIG_HOME):
// a directory of the session's own, so the machine's global opencode.json(c) never reaches it.
// Measured on 1.18.35: with a global config naming an MCP server, `opencode debug config` lists the
// server before this and not after, while `opencode debug paths` shows `data` — where the sign-in
// lives — unchanged.
func openCodeConfigDir(scratchDir string) string {
	return filepath.Join(scratchDir, "opencode-config")
}

// openCodeOrbitDataHome is where OpenCode keeps its data for the sessions that run without what it is set up with on the
// machine (ClaimedSession.NoMachineSetup): beside the machine's own, with their conversations in it and nobody signed in.
// OpenCode sends the sign-ins it finds in its data folder as it starts, whatever key it runs on, and runs a free model on
// one; no variable of its own keeps it from that.
func openCodeOrbitDataHome() string {
	return filepath.Join(machineHome(), "opencode-data")
}

func openCodeConfigContent(job *ClaimedSession, scratchDir, agentName string, escapingPaths []string) (string, error) {
	base := strings.TrimSpace(job.Agent.Env["OPENCODE_CONFIG_CONTENT"])
	if base == "" {
		base = strings.TrimSpace(os.Getenv("OPENCODE_CONFIG_CONTENT"))
	}
	config := map[string]interface{}{}
	if base != "" {
		if err := json.Unmarshal([]byte(base), &config); err != nil {
			return "", fmt.Errorf("invalid OPENCODE_CONFIG_CONTENT: %w", err)
		}
		if config == nil {
			return "", fmt.Errorf("invalid OPENCODE_CONFIG_CONTENT: expected a JSON object")
		}
	}
	// An Orbit runtime must not inherit `share:auto` from the runner account or
	// agent environment. OPENCODE_DISABLE_SHARE is also forced on the child, but
	// keeping the resolved config disabled protects older OpenCode releases.
	config["share"] = "disabled"
	// OpenCode's own workspace snapshot runs `git add --all` over the whole checkout before
	// the first event or session id. On 1.19.6 that took 57-169 s of CPU on checkouts of
	// 40,704 and 99,126 files, and the turns were failed as never started; without it they
	// start in 1.9 s and 3.9 s. OpenCode 2 reads the same key, as `snapshots`.
	config["snapshot"] = false
	if openCodeGuardedMode(job.Agent.PermissionMode) {
		// OpenCode's read/edit implementations can start LSP servers and formatters
		// without a separate tool permission. Both may resolve executables from the
		// checkout, so disable them at the config layer in guarded modes.
		config["lsp"] = false
		config["formatter"] = false
	}

	executable := orbitCLIExecutable()
	agents := ensureObject(config, "agent")
	orbitAgent := ensureObject(agents, agentName)
	orbitAgent["description"] = "Orbit runtime agent"
	orbitAgent["mode"] = "primary"
	// An OpenCode agent.prompt replaces the provider-specific system prompt. Set it
	// only for Orbit's explicit replacement prompt; append instructions live in the
	// top-level instructions list so the provider default remains intact otherwise.
	if strings.TrimSpace(job.Agent.SystemPrompt) != "" {
		systemPath := filepath.Join(scratchDir, "opencode-system-prompt.txt")
		if err := os.WriteFile(systemPath, []byte(job.Agent.SystemPrompt), 0o600); err != nil {
			return "", withErrorCode(failureCodeEngineStateUnusable, fmt.Errorf("write OpenCode system prompt: %w", err))
		}
		orbitAgent["prompt"] = "{file:" + systemPath + "}"
	} else {
		delete(orbitAgent, "prompt")
	}
	appendPrompt := strings.TrimSpace(strings.Join(nonEmptyStrings(
		job.appendSystemPrompt(),
		compose(job.sessionShape(executable), openCodeProfile).System,
	), "\n\n"))
	if appendPrompt != "" {
		instructionsPath := filepath.Join(scratchDir, "opencode-instructions.txt")
		if err := os.WriteFile(instructionsPath, []byte(appendPrompt), 0o600); err != nil {
			return "", withErrorCode(failureCodeEngineStateUnusable, fmt.Errorf("write OpenCode instructions: %w", err))
		}
		config["instructions"] = appendConfigString(config["instructions"], instructionsPath)
	}
	if job.Agent.MaxTurns != nil && *job.Agent.MaxTurns > 0 {
		orbitAgent["steps"] = *job.Agent.MaxTurns
	} else {
		delete(orbitAgent, "steps")
	}
	// Orbit owns the `orbit` agent's permission policy. Do not inherit an exact
	// allow from OPENCODE_CONFIG_CONTENT that could outrank dontAsk's wildcard deny.
	permission := map[string]interface{}{}
	orbitAgent["permission"] = permission
	permission["todowrite"] = "deny"
	applyOpenCodePermissions(permission, job.Agent, escapingPaths)

	mcp := ensureObject(config, "mcp")
	for name, raw := range job.Agent.McpConfig {
		if converted := openCodeMCPServer(raw); converted != nil {
			mcp[name] = converted
		}
	}
	if executable != "" {
		environment := map[string]string{
			"ORBIT_SESSION_ID":          publicID(job.SessionID),
			"ORBIT_AGENT_ID":            publicID(job.AgentID),
			"ORBIT_TASK_ID":             publicID(job.TaskID),
			"ORBIT_ALLOW_ORCHESTRATION": orchestrationEnv(job.AllowOrchestration),
			envWatches:                  watchesEnv(job.WatchesDisabled),
			envWiki:                     wikiEnv(job.WikiDisabled),
			envDocuments:                documentsEnv(job.DocumentsDisabled),
			envBrowser:                  browserEnv(job.BrowserEnabled),
			envSandbox:                  sandboxEnv(job.SandboxEnabled),
			envPreview:                  previewEnv(job.PreviewEnabled),
			envServices:                 servicesEnv(job.ServicesEnabled),
			envWorkflows:                workflowsEnv(job.WorkflowsDisabled),
			envScheduleRun:              scheduleRunEnv(job.ScheduleRun),
			envOrchestrationToken:       job.OrchestrationToken,
			envMCPPermissionPrompt:      "0",
			envSpawnDepth:               strconv.Itoa(job.SpawnDepth),
			envRunnerChild:              "1",
		}
		if isLandingReadOnlySession(job) {
			environment[envSessionRole] = job.OpenedBy
		}
		// A SubAgent's `orbit mcp` neither offers nor serves delegate (subagentChildJob).
		if runID := strings.TrimSpace(job.Agent.Env[envSubagentRunID]); runID != "" {
			environment[envSubagentRunID] = runID
		}
		// A SubAgent's `orbit mcp` neither offers nor serves delegate (subagentChildJob).
		if runID := strings.TrimSpace(job.Agent.Env[envSubagentRunID]); runID != "" {
			environment[envSubagentRunID] = runID
		}
		// A remote SubAgent's mode, which its Plan gate reads (sessionPermissionMode).
		if mode := strings.TrimSpace(job.Agent.Env[envSubagentRemoteMode]); mode != "" {
			environment[envSubagentRemoteMode] = mode
		}
		// Where `orbit mcp` reaches the runner to start a background job the runner
		// owns. Written here as well as into the OpenCode process env, because this
		// block is what OpenCode hands its local MCP servers.
		for name, value := range bgJobEnv(job.SessionID) {
			environment[name] = value
		}
		// A managed runner's instance, which `orbit mcp` sends with the runner credential.
		for _, pair := range managedInstanceEnv() {
			name, value, _ := strings.Cut(pair, "=")
			environment[name] = value
		}
		mcp["orbit"] = map[string]interface{}{
			"type":        "local",
			"command":     []string{executable, "mcp"},
			"enabled":     true,
			"timeout":     30000,
			"environment": environment,
		}
	}
	encoded, err := json.Marshal(config)
	if err != nil {
		return "", fmt.Errorf("encode OpenCode config: %w", err)
	}
	return string(encoded), nil
}

func nonEmptyStrings(values ...string) []string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			out = append(out, value)
		}
	}
	return out
}

func appendConfigString(value interface{}, addition string) []string {
	var result []string
	switch values := value.(type) {
	case []string:
		result = append(result, values...)
	case []interface{}:
		for _, item := range values {
			if text := asString(item); text != "" {
				result = append(result, text)
			}
		}
	}
	for _, existing := range result {
		if existing == addition {
			return result
		}
	}
	return append(result, addition)
}

func ensureObject(parent map[string]interface{}, key string) map[string]interface{} {
	if value := mapValue(parent[key]); value != nil {
		return value
	}
	value := map[string]interface{}{}
	parent[key] = value
	return value
}

func applyOpenCodePermissions(permission map[string]interface{}, agent AgentExecConfig, escapingPaths []string) {
	mode := strings.TrimSpace(agent.PermissionMode)
	guarded := openCodeGuardedMode(mode)
	if guarded {
		decision := "ask"
		if mode == "dontAsk" {
			decision = "deny"
		}
		// OpenCode is permissive by default. Orbit's Don't Ask means an
		// unapproved tool is denied; the other guarded modes ask (which the
		// non-interactive runner rejects). Repository inspection remains usable in
		// every mode so the coding agent can understand the checkout safely.
		permission["*"] = decision
		// A bare read=allow would be appended after OpenCode's built-in sensitive-file
		// rules and reopen .env files. Re-state that path policy inside Orbit's rule.
		permission["read"] = map[string]interface{}{
			"*":             "allow",
			"*.env":         decision,
			"*.env.*":       decision,
			"*.env.example": "allow",
			// OpenCode exposes MCP resources through the read permission. Keep
			// inherited/global servers behind the guarded default rather than
			// letting read:* bypass MCP tool policy.
			"mcp:*": decision,
		}
		// grep can target a specific hidden file and return its contents without
		// going through read permission, so it is not part of this safe baseline.
		for _, name := range []string{"glob", "list", "todoread", "skill"} {
			permission[name] = "allow"
		}
		permission["lsp"] = "deny"
		// OpenCode's built-in subagents have their own, broader permission sets.
		// Letting a guarded primary agent call Task would therefore bypass Orbit's
		// shell/edit/read policy instead of inheriting it.
		permission["task"] = "deny"
		if mode == "acceptEdits" {
			// Accept file edits automatically; everything else keeps the guarded
			// baseline above.
			permission["edit"] = "allow"
		}
	} else {
		permission["*"] = "allow"
	}

	// Explicit allow/deny lists refine the mode baseline. Deny is applied last so
	// an administrator's block always wins over an allow for the same tool.
	for _, tool := range agent.AllowedTools {
		if name := openCodePermissionTool(tool, false); name != "" {
			// Guarded modes already allow ordinary reads. Do not let a legacy/common
			// AllowedTools:[Read] collapse the path map and reopen .env files.
			if name == "read" && permission["read"] != nil {
				continue
			}
			if name == "task" && guarded {
				continue
			}
			permission[name] = "allow"
		}
		if guarded {
			if pattern := openCodeMCPResourceServerPattern(tool); pattern != "" {
				mapValue(permission["read"])[pattern] = "allow"
			}
		}
	}
	for _, tool := range agent.DisallowedTools {
		if name := openCodePermissionTool(tool, true); name != "" {
			permission[name] = "deny"
		}
		if guarded {
			if pattern := openCodeMCPResourceServerPattern(tool); pattern != "" {
				mapValue(permission["read"])[pattern] = "deny"
			}
		}
	}
	if mode == "plan" {
		for _, name := range []string{"edit", "write", "patch"} {
			permission[name] = "deny"
		}
		// Non-interactive OpenCode rejects an "ask" decision, preserving plan mode
		// even for shell commands that could otherwise mutate the checkout.
		permission["bash"] = "ask"
	}

	// The drive is a workspace root: outside the checkout, so its external-directory check is told. Plan
	// keeps its denial of every edit above, so there the drive is only read (design §7.2).
	if guarded {
		if roots := driveGrantRoots(); len(roots) > 0 {
			external := map[string]interface{}{"*": permission["*"]}
			for _, root := range roots {
				external[root] = "allow"
				external[root+"/**"] = "allow"
			}
			permission["external_directory"] = external
		}
	}

	// A workspace symlink whose target resolves outside the checkout: OpenCode's lexical
	// boundary check passes but the kernel walks out of the workspace. Deny those paths
	// explicitly, last, so neither the mode baseline nor an AllowedTools entry reopens them.
	// `edit` collapses Edit/Write/ApplyPatch, so it has to become a map wherever a plain
	// decision would otherwise allow the whole tool (acceptEdits, and the ungated modes).
	if guarded && len(escapingPaths) > 0 {
		read := mapValue(permission["read"])
		edit, ok := permission["edit"].(map[string]interface{})
		if !ok {
			edit = map[string]interface{}{}
			if current := asString(permission["edit"]); current != "" {
				edit["*"] = current
			}
			permission["edit"] = edit
		}
		for _, rel := range escapingPaths {
			for _, pattern := range []string{rel, rel + "/**"} {
				if read != nil {
					read[pattern] = "deny"
				}
				edit[pattern] = "deny"
			}
		}
	}
}

func openCodeGuardedMode(mode string) bool {
	mode = strings.TrimSpace(mode)
	return mode != "auto" && mode != "bypassPermissions"
}

// openCodeProjectConfigFlag is OPENCODE_DISABLE_PROJECT_CONFIG for a turn. OpenCode 2 has no --pure,
// and with project config on it runs the JavaScript in a checkout's .opencode/plugin(s)/ — and in
// any .opencode/ above it up to the home directory — the moment it starts (measured on 2.4.4). This
// flag is the only thing that keeps those out, so on OpenCode 2 it is on in every mode.
func openCodeProjectConfigFlag(mode string, major int) string {
	if major >= 2 || openCodeGuardedMode(mode) {
		return "1"
	}
	return "0"
}

// openCodeWithProjectInstructions gives an Auto or Bypass turn on OpenCode 2 back the checkout's own
// instruction files, which it loads only with project config on (openCodeProjectConfigFlag turns
// that off there). It picks them as OpenCode 1 does in those modes: AGENTS.md files from the working
// directory up to the checkout root, or CLAUDE.md where there is none (1.19.6 found a root AGENTS.md
// from a subdirectory, and read CLAUDE.md in a checkout without AGENTS.md).
func openCodeWithProjectInstructions(configContent, execDir string) (string, error) {
	files := openCodeProjectInstructionFiles(execDir)
	if len(files) == 0 {
		return configContent, nil
	}
	config := map[string]interface{}{}
	if err := json.Unmarshal([]byte(configContent), &config); err != nil {
		return "", fmt.Errorf("add project instructions to OpenCode config: %w", err)
	}
	for _, file := range files {
		config["instructions"] = appendConfigString(config["instructions"], file)
	}
	out, err := json.Marshal(config)
	if err != nil {
		return "", fmt.Errorf("add project instructions to OpenCode config: %w", err)
	}
	return string(out), nil
}

// openCodeProjectInstructionFiles walks from execDir up to the checkout root (the first directory
// holding .git); with no checkout above it, execDir alone is searched.
func openCodeProjectInstructionFiles(execDir string) []string {
	var dirs []string
	for dir := filepath.Clean(execDir); ; {
		dirs = append(dirs, dir)
		if _, err := os.Lstat(filepath.Join(dir, ".git")); err == nil {
			break
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			dirs = dirs[:1]
			break
		}
		dir = parent
	}
	for _, name := range []string{"AGENTS.md", "CLAUDE.md"} {
		var found []string
		for _, dir := range dirs {
			path := filepath.Join(dir, name)
			if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
				found = append(found, path)
			}
		}
		if len(found) > 0 {
			return found
		}
	}
	return nil
}

// openCodeEscapingWorkspacePaths closes a gap in OpenCode's lexical external-directory check:
// its read/edit tools follow symlinks after permission evaluation, so a link whose resolved
// target sits outside the checkout passes that check and then walks out of the workspace.
//
// It reports the workspace-relative paths to deny rather than failing the session: a checkout may
// legitimately link a vendor directory to a shared location (Orbit's own worktrees symlink
// node_modules back to the main repo), and refusing those outright would make every guarded
// OpenCode session on such a checkout unusable. A dangling link is reported too — a later edit
// could otherwise materialize its target outside the checkout.
//
// `.git` is skipped: it holds no agent-authored content, is never reachable through a tool the
// permission map gates by path, and dominates the walk cost on a large repository. Note that
// WalkDir does not follow symlinks, so a symlinked vendor tree costs a single entry here.
func openCodeEscapingWorkspacePaths(root string) ([]string, error) {
	absolute, err := filepath.Abs(root)
	if err != nil {
		return nil, fmt.Errorf("resolve checkout: %w", err)
	}
	resolvedRoot, err := filepath.EvalSymlinks(absolute)
	if err != nil {
		return nil, fmt.Errorf("resolve checkout: %w", err)
	}
	resolvedRoot = filepath.Clean(resolvedRoot)
	var escaping []string
	walkErr := filepath.WalkDir(resolvedRoot, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return fmt.Errorf("inspect checkout: %w", walkErr)
		}
		if entry.IsDir() && entry.Name() == ".git" && path != resolvedRoot {
			return fs.SkipDir
		}
		if entry.Type()&os.ModeSymlink == 0 {
			return nil
		}
		rel, relErr := filepath.Rel(resolvedRoot, path)
		if relErr != nil {
			rel = entry.Name()
		}
		rel = filepath.ToSlash(rel)
		target, targetErr := filepath.EvalSymlinks(path)
		if targetErr != nil {
			// Dangling: nothing to compare against, so treat it as escaping.
			escaping = append(escaping, rel)
			return nil
		}
		target = filepath.Clean(target)
		targetRel, targetRelErr := filepath.Rel(resolvedRoot, target)
		if targetRelErr != nil || filepath.IsAbs(targetRel) || targetRel == ".." || strings.HasPrefix(targetRel, ".."+string(os.PathSeparator)) {
			escaping = append(escaping, rel)
			return nil
		}
		// A directory link placed deeper than its target can combine with `..` segments so
		// OpenCode's lexical boundary check sees an in-workspace path while the kernel walks
		// above the checkout after resolving the link.
		info, statErr := os.Stat(path)
		if statErr != nil {
			escaping = append(escaping, rel)
			return nil
		}
		if info.IsDir() && openCodePathDepth(filepath.ToSlash(targetRel)) < openCodePathDepth(rel) {
			escaping = append(escaping, rel)
		}
		return nil
	})
	if walkErr != nil {
		return nil, walkErr
	}
	sort.Strings(escaping)
	return escaping, nil
}

func openCodePathDepth(path string) int {
	if path == "." || path == "" {
		return 0
	}
	depth := 0
	for _, part := range strings.Split(path, "/") {
		if part != "" && part != "." {
			depth++
		}
	}
	return depth
}

func openCodePermissionTool(tool string, deny bool) string {
	tool = strings.TrimSpace(tool)
	if tool == "" {
		return ""
	}
	if i := strings.IndexByte(tool, '('); i >= 0 {
		if !deny {
			return "" // do not broaden a scoped allow rule to the whole tool
		}
		tool = tool[:i]
	}
	tool = strings.TrimSpace(tool)
	if server, name, ok := openCodeMCPToolParts(tool); ok {
		return sanitizeOpenCodeMCPPermissionPart(server, false) + "_" + sanitizeOpenCodeMCPPermissionPart(name, true)
	}
	switch strings.ToLower(tool) {
	case "bash":
		return "bash"
	case "read":
		return "read"
	// OpenCode's Edit, Write, and ApplyPatch tools all ask the single `edit`
	// permission. Collapse legacy/runtime aliases so explicit denies cannot miss
	// a mutation path (and explicit allows match what OpenCode actually checks).
	case "edit", "multiedit", "write", "patch", "applypatch", "apply_patch":
		return "edit"
	case "webfetch":
		return "webfetch"
	case "websearch":
		return "websearch"
	}
	return strings.ToLower(tool)
}

func openCodeMCPToolParts(tool string) (server, name string, ok bool) {
	if !strings.HasPrefix(tool, "mcp__") {
		return "", "", false
	}
	parts := strings.SplitN(strings.TrimPrefix(tool, "mcp__"), "__", 2)
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return "", "", false
	}
	return parts[0], parts[1], true
}

func sanitizeOpenCodeMCPPermissionPart(value string, preserveWildcard bool) string {
	var out strings.Builder
	for _, char := range value {
		if char >= 'a' && char <= 'z' || char >= 'A' && char <= 'Z' || char >= '0' && char <= '9' || char == '_' || char == '-' || preserveWildcard && char == '*' {
			out.WriteRune(char)
		} else {
			out.WriteByte('_')
		}
	}
	return out.String()
}

func openCodeMCPResourceServerPattern(tool string) string {
	server, name, ok := openCodeMCPToolParts(strings.TrimSpace(tool))
	if !ok || name != "*" || strings.Contains(server, "*") {
		return ""
	}
	return "mcp:" + server + ":*"
}

func openCodeMCPServer(raw interface{}) map[string]interface{} {
	server := mapValue(raw)
	if server == nil {
		return nil
	}
	out := map[string]interface{}{}
	for key, value := range server {
		out[key] = value
	}
	kind := strings.ToLower(strings.TrimSpace(firstString(server, "type")))
	if kind == "" && len(openCodeMCPCommand(server["command"])) > 0 {
		kind = "stdio"
	}
	if kind == "" && firstString(server, "url") != "" {
		kind = "http"
	}
	switch kind {
	case "local", "stdio":
		argv := openCodeMCPCommand(server["command"])
		for _, arg := range openCodeMCPCommand(server["args"]) {
			argv = append(argv, arg)
		}
		if len(argv) == 0 {
			return nil
		}
		out["type"], out["command"] = "local", argv
		if env, ok := out["env"]; ok {
			out["environment"] = env
			delete(out, "env")
		}
		delete(out, "args")
		return out
	case "remote", "http", "sse":
		if firstString(server, "url") == "" {
			return nil
		}
		out["type"] = "remote"
		return out
	default:
		return nil
	}
}

func openCodeMCPCommand(value interface{}) []string {
	switch parts := value.(type) {
	case string:
		if strings.TrimSpace(parts) != "" {
			return []string{parts}
		}
	case []string:
		return append([]string(nil), parts...)
	case []interface{}:
		out := make([]string, 0, len(parts))
		for _, part := range parts {
			if text := asString(part); text != "" {
				out = append(out, text)
			}
		}
		return out
	}
	return nil
}

func replaceEnv(env []string, replacements map[string]string) []string {
	for key, value := range replacements {
		prefix := key + "="
		filtered := env[:0]
		for _, entry := range env {
			if !strings.HasPrefix(entry, prefix) {
				filtered = append(filtered, entry)
			}
		}
		env = append(filtered, prefix+value)
	}
	return env
}
