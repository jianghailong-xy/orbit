package main

import (
	"context"
	"os"
)

func init() {
	subagentChildRunners[providerOpenCode] = runOpenCodeChild
}

// runOpenCodeChild runs OpenCode as a SubAgent: one `opencode run` of the session's own turn code (runOpenCodeTurn,
// handleOpenCodeEvent) in the parent's cwd, with its config dir, agent and instructions under the run's own scratch
// dir. No inbox, no turn completion, no diff report and nothing committed. A resume continues the run's OpenCode
// session (--session), which OpenCode keeps in its own data dir, not under the scratch dir.
func runOpenCodeChild(ctx context.Context, c subagentChild) (ExecResult, string, error) {
	conversation := ""
	if c.resume {
		conversation = c.engineSession
	}
	child := subagentChildJob(c.parent, c.exec, c.def, c.runID, providerOpenCode, conversation)
	openCodeReadonlyFollowsParent(child)
	// A new OpenCode session is titled by --title; the SubAgent's is not the parent's.
	child.Title = "SubAgent " + c.runID
	if err := os.MkdirAll(c.scratch, 0o700); err != nil {
		return ExecResult{Status: stFailed}, conversation, err
	}
	res := runOpenCodeTurn(withSubagentSpawned(ctx, c.spawned), child, c.cwd, c.scratch, c.prompt, nil, c.emit)
	if res.RuntimeSessionID != "" {
		conversation = res.RuntimeSessionID
	}
	if res.Status == stCancelled || res.Status == stInterrupted {
		return ExecResult{Status: stCancelled, Result: res.Result, CostUsd: res.CostUSD, Usage: res.Usage}, conversation, nil
	}
	out := subagentChildResult(res.Status, res.Result, res.Error, res.CostUSD, res.Usage)
	if res.NumTurns > 0 {
		out.NumTurns = res.NumTurns
	}
	out.Failure = openCodeTurnFailureOf(res).wire()
	return out, conversation, nil
}

// openCodeReadonlyFollowsParent sets a read-only SubAgent up from its parent's mode, once: OpenCode answers nothing
// while it runs (its "ask" is refused), so readonlySubagentAnswer cannot be asked per request. Under an Auto or Bypass
// parent the child runs in that mode with its edit tools and its own subagents denied, as a read-only Claude child goes
// without its edit tools; under any other it keeps plan mode (subagentChildJob). Any other claim is left as it is.
func openCodeReadonlyFollowsParent(child *ClaimedSession) {
	if allowed, decided := readonlySubagentAnswer(child, "Bash"); !decided || !allowed {
		return
	}
	child.Agent.PermissionMode = child.readonlyParentMode()
	child.Agent.DisallowedTools = appendUnique(child.Agent.DisallowedTools, subagentReadonlyDisallowed...)
	child.Agent.DisallowedTools = appendUnique(child.Agent.DisallowedTools, "Task")
}
