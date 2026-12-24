package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

// Grok Build as a SubAgent: reuses prepareGrokLaunch, startGrokACP, grokEventMapper, and
// grokPermissionBridge in single-turn child mode.

func init() {
	subagentChildRunners[providerGrok] = runGrokChild
}

const grokChildTurnID = "subagent"

func grokChildCard(card grokApprovalCard, runID string) grokApprovalCard {
	return func(ctx context.Context, toolName string, input interface{}, toolUseID string) (*ApprovalDecisionResponse, error) {
		if toolName == "AskUserQuestion" || toolName == "ExitPlanMode" {
			return &ApprovalDecisionResponse{Status: "DENIED", Message: subagentAsksNobodyReason}, nil
		}
		return card(withSubagentApprovals(ctx, runID), toolName, input, toolUseID)
	}
}

var grokChildExecutable = func(ctx context.Context) (string, error) {
	if msg := ensureEngine(ctx, providerGrok, func(string) {}); msg != "" {
		return "", errors.New(msg)
	}
	exe, ok := lookEngine(providerGrok)
	if !ok {
		return "", errors.New(engineMissingMessage(providerGrok))
	}
	return exe, nil
}

func runGrokChild(ctx context.Context, c subagentChild) (ExecResult, string, error) {
	conversation := ""
	if c.resume {
		conversation = c.engineSession
	}
	child := subagentChildJob(c.parent, c.exec, c.def, c.runID, providerGrok, conversation)
	fail := func(err error) (ExecResult, string, error) { return ExecResult{Status: stFailed}, conversation, err }

	exe, err := grokChildExecutable(ctx)
	if err != nil {
		return fail(err)
	}
	launch, err := prepareGrokLaunch(child, c.cwd, exe)
	if err != nil {
		return fail(err)
	}
	servers, err := grokMCPServers(child)
	if err != nil {
		return fail(err)
	}

	emitFor := func(_ string, eventType string, payload map[string]interface{}) { c.emit(eventType, payload) }
	mapper := newGrokEventMapper(emitFor, nil)
	preApproved := AgentExecConfig{AllowedTools: append([]string(nil), child.Agent.AllowedTools...)}
	bridge := newGrokPermissionBridge(
		launch.Policy,
		mapper.permissionAsk,
		mapper.refuse,
		mapper.withdraw,
		func(ask grokPermissionAsk) bool { return grokPreApproved(preApproved, ask) },
		grokChildCard(bridgeGrokCard(c.t, child.SessionID), c.runID),
		emitFor,
		launch.Cwd,
	)
	bridge.uploads = uploadsDir(child.SessionID)
	bridge.subagent = child
	bridge.explain = mapper.explain

	app, err := startGrokACP(ctx, launch, mapper, bridge, c.emit)
	if err != nil {
		return fail(fmt.Errorf("failed to start Grok Build: %w", err))
	}
	c.started(app.cmd)
	defer app.dispose()
	defer func() { bridge.close(); bridge.wait() }()

	initCtx, initCancel := context.WithTimeout(ctx, 60*time.Second)
	defer initCancel()
	if _, err := app.initialize(initCtx); err != nil {
		return fail(fmt.Errorf("Grok Build did not start its ACP server: %w", err))
	}

	method := "session/resume"
	if conversation == "" {
		method = "session/new"
		conversation, err = app.open(initCtx, launch.Cwd, servers)
	} else {
		method, err = app.resume(initCtx, conversation, launch.Cwd, servers)
	}
	if err != nil {
		if ctx.Err() != nil {
			return ExecResult{Status: stCancelled}, conversation, nil
		}
		return fail(errors.New(grokOpenFailure(child, method, err)))
	}
	child.RuntimeSessionID = conversation
	if err := app.configure(initCtx, conversation, child.Agent); err != nil {
		return fail(errors.New(grokConfigureFailure(err)))
	}
	if err := app.enterMode(initCtx, conversation, launch.Policy.ACPMode); err != nil {
		return fail(fmt.Errorf("Grok Build did not enter %s mode: %v", launch.Policy.ACPMode, err))
	}
	initCancel()

	instructions := ""
	if method == "session/new" {
		instructions = grokAgentInstructions(child)
	}
	if err := mapper.begin(grokChildTurnID, false); err != nil {
		return fail(err)
	}
	blocks, _ := prepareGrokPrompt(ctx, c.t, child, &RunInboxResponse{TurnID: grokChildTurnID, Content: c.prompt},
		app.images, nil, instructions, false, nil)
	bridge.begin(grokChildTurnID)
	promptDone := make(chan grokPromptResult, 1)
	stopped := false
	var done grokPromptResult
	// A prompt Grok Build ended because Orbit refused a call without asking anyone is followed by one that
	// tells the agent why (modeRefusalPrompt), as the session loop does.
	for prompts := 0; ; prompts++ {
		go func(blocks []map[string]interface{}) {
			result, err := app.prompt(ctx, conversation, blocks)
			promptDone <- grokPromptResult{turnID: grokChildTurnID, result: result, err: err}
		}(blocks)
		select {
		case done = <-promptDone:
		case <-ctx.Done():
			stopped = true
			bridge.stop(func() { app.cancelNotification(conversation) })
			select {
			case done = <-promptDone:
			case <-time.After(grokStopGrace):
				app.fail(errors.New("Grok Build did not answer a stopped prompt"))
				done = <-promptDone
			}
		}
		reasons := bridge.takeUnasked()
		if stopped || !grokRefusalEndedPrompt(done) || len(reasons) == 0 || prompts >= modeRefusalPromptLimit {
			break
		}
		mapper.carry(grokChildTurnID, done.result)
		blocks = []map[string]interface{}{{"type": "text", "text": modeRefusalPrompt("Grok Build", `"User rejected the execution"`, reasons)}}
	}
	bridge.close()
	end := grokTurnEnd{result: done.result, err: done.err, stopped: stopped}
	if !end.answered() && !stopped && app.connectionClosed() {
		end.exit = app.awaitExit(grokExitGrace)
		end.closed = end.exit == ""
	}
	result, err := grokSettlementOutcome(end)
	if err != nil {
		var rpcErr *grokCallError
		if !errors.As(err, &rpcErr) {
			err = errors.New(app.redact(err.Error()))
		}
	}
	req, _ := mapper.settle(grokChildTurnID, result, err)
	if ctx.Err() != nil {
		return ExecResult{Status: stCancelled, Result: req.Result}, conversation, nil
	}
	if req.Status == "" {
		req.Status = stFailed
	}
	res := subagentChildResult(req.Status, strings.TrimSpace(req.Result), req.Error, 0, req.Usage)
	res.Failure, res.Admission = req.Failure, req.Admission
	return res, conversation, nil
}
