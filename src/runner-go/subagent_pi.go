package main

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sync/atomic"
)

func init() {
	subagentChildRunners[providerPi] = runPiChild
}

// piChildTurnID is the local turn id a PI SubAgent's one prompt runs under; the parent's stream never sees it.
const piChildTurnID = "subagent-turn"

// piChildRoot is a PI SubAgent's own private directory: under the run that opened its conversation (stateDir), so a
// resume, which runs as a new run, finds the conversation where the first run left it.
func piChildRoot(c subagentChild) string {
	return filepath.Join(firstNonEmpty(c.stateDir, c.scratch), "pi")
}

// runPiChild runs PI as a SubAgent: the session's launch, gate and RPC driver in the parent's cwd, in child mode —
// its own private directory and conversation, one prompt, no inbox, no turn ledger, nothing reported as a turn.
// A read-only SubAgent gets PI's read tool and nothing else (`--tools read`), and its gate refuses any other call
// before asking; any other SubAgent's calls are decided by its mode, its cards going to the parent's session as
// the SubAgent's.
func runPiChild(ctx context.Context, c subagentChild) (ExecResult, string, error) {
	engineSession := ""
	if c.resume {
		engineSession = c.engineSession
	}
	child := subagentChildJob(c.parent, c.exec, c.def, c.runID, providerPi, engineSession)
	failed := func(err error) (ExecResult, string, error) { return ExecResult{Status: stFailed}, engineSession, err }
	if msg := ensureEngine(ctx, providerPi, func(string) {}); msg != "" {
		return failed(errors.New(msg))
	}
	in := piLaunchInput{job: child, cwd: c.cwd, root: piChildRoot(c), readOnly: c.def.Readonly}
	var notice string
	if !c.def.Readonly {
		mcp, err := piMCPServers(child)
		if err != nil {
			return failed(err)
		}
		in.mcp = mcp
		if child.Agent.PermissionMode == "auto" {
			in.prepareAuto = func(hidden []string) (*piAutoLauncher, error) {
				auto, why := piPrepareAuto(ctx, child, in.cwd, in.root, hidden)
				notice = why
				return auto, nil
			}
		}
	}
	spec, err := preparePiLaunch(in)
	if err != nil {
		return failed(err)
	}
	if spec.Auto == nil && notice != "" {
		// As a session says it (pi_session.go): Auto without its sandbox runs PI's commands unsandboxed.
		c.emit(evSystem, piSandboxUnavailableNotice(notice))
	}
	emitFor := func(_ string, kind string, payload map[string]interface{}) { c.emit(kind, payload) }
	mapper := newPiEventMapper(engineSession, emitFor, nil)
	settled := make(chan struct{}, 1)
	mapper.onSettled = func(bool) {
		select {
		case settled <- struct{}{}:
		default:
		}
	}
	bridge := newPiPermissionBridge(child, spec.Cwd, func() string { return child.Agent.PermissionMode }, emitFor)
	// The parent's uploads directory, which the parent writes to unasked when it is Claude Code or Codex.
	bridge.uploads = uploadsDir(c.parent.SessionID)
	bridge.card = func(askCtx context.Context, toolName string, input interface{}, toolUseID string) (*ApprovalDecisionResponse, error) {
		// The bridge asks under a context of its own; the card is the SubAgent's (withSubagentApprovals).
		return bridgePiCard(c.t, c.parent.SessionID)(withSubagentApprovals(askCtx, c.runID), toolName, input, toolUseID)
	}
	var grants *autoGrantBroker
	if spec.Auto != nil {
		if grants, err = startAutoGrantBroker(spec.Auto.configPath); err != nil {
			return failed(fmt.Errorf("PI_SANDBOX_UNAVAILABLE: Auto's grant broker could not start: %w", err))
		}
		defer grants.close()
		bridge.grants, bridge.sandboxInForce = grants, true
	}
	client, err := startPiRPC(ctx, piProcess{node: spec.Node, args: spec.Args, env: spec.Env, cwd: spec.Cwd,
		sessionID: c.parent.SessionID, secrets: spec.Secrets}, mapper.handle, bridge.request)
	if err != nil {
		return failed(fmt.Errorf("failed to start PI: %w", err))
	}
	bridge.answer = client.answerDialog
	c.started(client.cmd)
	defer client.dispose()
	defer bridge.close()
	if grants != nil {
		grants.pinProcess(client.cmd.Process.Pid)
		go grants.serve()
	}
	cancelled := func() (ExecResult, string, error) { return ExecResult{Status: stCancelled}, engineSession, nil }
	if err := client.handshake(ctx, spec.Nonce); err != nil {
		if ctx.Err() != nil {
			return cancelled()
		}
		return failed(err)
	}
	stateCtx, stateCancel := context.WithTimeout(ctx, piCallTimeout)
	state, err := client.call(stateCtx, map[string]interface{}{"type": "get_state"})
	stateCancel()
	if err != nil {
		if ctx.Err() != nil {
			return cancelled()
		}
		return failed(fmt.Errorf("PI did not report its session: %w", err))
	}
	sessionID := firstString(state, "sessionId")
	mapper.mu.Lock()
	mapper.runtimeID = sessionID
	mapper.mu.Unlock()
	mapper.begin(piChildTurnID)
	bridge.begin(piChildTurnID)
	var stopping atomic.Bool
	finished := make(chan struct{})
	defer close(finished)
	go func() {
		// A stop of the parent or of this SubAgent aborts the run, which then settles.
		select {
		case <-ctx.Done():
		case <-finished:
			return
		}
		stopping.Store(true)
		bridge.close()
		client.cancelDialogs()
		abortCtx, cancel := context.WithTimeout(context.Background(), piStopGrace)
		defer cancel()
		if err := client.abort(abortCtx); err != nil {
			// A PI that does not settle is ended, which ends the prompt waited on below.
			client.fail(errors.New("PI did not settle a stopped SubAgent"))
		}
	}()
	data, promptErr := client.call(context.Background(), map[string]interface{}{"type": "prompt", "message": c.prompt})
	if promptErr == nil && firstString(data, "disposition") == "started" {
		select {
		case <-settled:
		case <-client.done:
			promptErr = client.closedErr()
		}
	}
	bridge.close()
	statsCtx, statsCancel := context.WithTimeout(context.Background(), piCallTimeout)
	if stats, err := client.call(statsCtx, map[string]interface{}{"type": "get_session_stats"}); err == nil {
		mapper.setContext(stats)
	}
	statsCancel()
	req, _ := mapper.settle(piChildTurnID, stopping.Load() || ctx.Err() != nil, piTurnError(promptErr))
	if ctx.Err() != nil {
		return ExecResult{Status: stCancelled}, sessionID, nil
	}
	return subagentChildResult(req.Status, req.Result, req.Error, req.CostUsd, req.Usage), sessionID, nil
}
