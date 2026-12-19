package main

// Orbit permission modes and ACP `session/request_permission` bridge for Grok Build
// (docs/grok-build-runtime-contract.md).
//
// P0 measured flag placement and mode behavior:
//   - Top-level `--permission-mode <default|acceptEdits|auto|dontAsk|bypassPermissions>` precedes `agent`.
//   - `--always-approve` MUST follow `agent` (before `stdio`); placing it before `agent` still prompts.
//   - ACP `session/set_mode` accepts only `default`, `plan`, and `ask` (not CLI permission names).
//   - `session/request_permission` offers options with `kind`: `allow_always` (e.g. `allow-edits-session`),
//     `allow_once` (`allow-once`), and `reject_once` (`reject-once`). Orbit never selects `allow_always`
//     so standing grants stay under Orbit control.

import (
	"context"
	"fmt"
	"strings"
	"sync"
)

const (
	grokAnswerAsk    = "ask"
	grokAnswerReview = "review"
	grokAnswerRefuse = "refuse"
	grokAnswerAllow  = "allow"
)

type grokPermissionPolicy struct {
	Mode          string
	CLIMode       string // value passed to root `--permission-mode`
	AlwaysApprove bool   // passed as `agent --always-approve` (strictly after `agent`)
	ACPMode       string // value passed to ACP `session/set_mode` ("default" or "plan")
	Answer        string // grokAnswerAsk, grokAnswerReview, grokAnswerRefuse, grokAnswerAllow
}

// grokPermissionPolicyFor maps an Orbit permission mode to Grok Build's launch flags, ACP session
// mode, and permission-bridge policy. Matches GROK_PERMISSION_MODES in @orbit/shared.
func grokPermissionPolicyFor(mode string) (grokPermissionPolicy, error) {
	switch mode {
	case "", "default":
		return grokPermissionPolicy{
			Mode:    "default",
			CLIMode: "default",
			ACPMode: "default",
			Answer:  grokAnswerAsk,
		}, nil
	case "acceptEdits":
		return grokPermissionPolicy{
			Mode:    "acceptEdits",
			CLIMode: "acceptEdits",
			ACPMode: "default",
			Answer:  grokAnswerAsk,
		}, nil
	case "auto":
		return grokPermissionPolicy{
			Mode:    "auto",
			CLIMode: "auto",
			ACPMode: "default",
			Answer:  grokAnswerReview,
		}, nil
	case "dontAsk":
		return grokPermissionPolicy{
			Mode:    "dontAsk",
			CLIMode: "dontAsk",
			ACPMode: "default",
			Answer:  grokAnswerRefuse,
		}, nil
	case "plan":
		return grokPermissionPolicy{
			Mode:    "plan",
			CLIMode: "default",
			ACPMode: "plan",
			Answer:  grokAnswerRefuse,
		}, nil
	case "bypassPermissions":
		return grokPermissionPolicy{
			Mode:          "bypassPermissions",
			CLIMode:       "bypassPermissions",
			AlwaysApprove: true,
			ACPMode:       "default",
			Answer:        grokAnswerAllow,
		}, nil
	}
	return grokPermissionPolicy{}, fmt.Errorf("GROK_PERMISSION_UNSUPPORTED: Grok Build does not support permission mode %q; "+
		"use Default, Accept Edits, Auto, Plan, Don't Ask, or Bypass", mode)
}

// grokToolPolicyError rejects a disallowedTools denylist when Grok Build cannot enforce it ahead
// of auto-approved built-in tools.
func grokToolPolicyError(agent AgentExecConfig) error {
	for _, rule := range agent.DisallowedTools {
		if strings.TrimSpace(rule) != "" {
			return fmt.Errorf("GROK_TOOL_POLICY_UNSUPPORTED: Grok Build cannot enforce disallowedTools (%s); "+
				"remove the denylist or use another runtime", rule)
		}
	}
	return nil
}

// grokPickPermissionOption finds the optionId for a given ACP option kind ("allow_once" or "reject_once").
// It prefers the canonical id ("allow-once" / "reject-once") if multiple match, and never picks allow_always.
func grokPickPermissionOption(value interface{}, wantKind string) string {
	rows, _ := value.([]interface{})
	preferred := ""
	switch wantKind {
	case "allow_once":
		preferred = "allow-once"
	case "reject_once":
		preferred = "reject-once"
	}
	fallback := ""
	for _, row := range rows {
		opt := mapValue(row)
		id := firstString(opt, "optionId")
		kind := firstString(opt, "kind")
		if id == "" || kind != wantKind {
			continue
		}
		if id == preferred {
			return id
		}
		if fallback == "" {
			fallback = id
		}
	}
	return fallback
}

func grokSelected(optionID string) map[string]interface{} {
	return map[string]interface{}{"outcome": map[string]interface{}{"outcome": "selected", "optionId": optionID}}
}

func grokCancelled() map[string]interface{} {
	return map[string]interface{}{"outcome": map[string]interface{}{"outcome": "cancelled"}}
}

type grokPermissionAsk struct {
	TurnID    string
	ToolUseID string
	Name      string
	Input     interface{}
}

type grokApprovalCard func(ctx context.Context, toolName string, input interface{}, toolUseID string) (*ApprovalDecisionResponse, error)

type grokPendingAnswer struct {
	cancel context.CancelFunc
	card   string
}

type grokPermissionBridge struct {
	mu      sync.Mutex
	open    bool
	turnID  string
	next    int
	pending map[int]grokPendingAnswer
	wg      sync.WaitGroup
	mode    grokPermissionPolicy

	subagent *ClaimedSession
	ask      func(toolCall map[string]interface{}) (grokPermissionAsk, bool)
	refused  func(turnID, toolUseID string)
	// explain gives a call Orbit refused without asking anyone the words its result says (the mapper's
	// explain), and unasked keeps those words for the turn: Grok Build ends a prompt whose call was
	// refused as cancelled, whatever the answer, so the runner hands them back in a prompt of its own
	// (takeUnasked) and the turn goes on.
	explain     func(turnID, toolUseID, reason string)
	unasked     []string
	withdrawn   func(turnID, toolUseID string)
	preApproved func(ask grokPermissionAsk) bool
	card        grokApprovalCard
	reply       func(id interface{}, result map[string]interface{})
	emit        emitTurnFn
	workspace   string
	uploads     string
}

func newGrokPermissionBridge(
	policy grokPermissionPolicy,
	ask func(map[string]interface{}) (grokPermissionAsk, bool),
	refused, withdrawn func(turnID, toolUseID string),
	preApproved func(grokPermissionAsk) bool,
	card grokApprovalCard,
	emit emitTurnFn,
	workspace string,
) *grokPermissionBridge {
	return &grokPermissionBridge{
		pending:     map[int]grokPendingAnswer{},
		mode:        policy,
		ask:         ask,
		refused:     refused,
		withdrawn:   withdrawn,
		preApproved: preApproved,
		card:        card,
		emit:        emit,
		workspace:   workspace,
	}
}

func (b *grokPermissionBridge) policy() grokPermissionPolicy {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.mode
}

func (b *grokPermissionBridge) setPolicy(policy grokPermissionPolicy) {
	b.mu.Lock()
	b.mode = policy
	b.mu.Unlock()
}

func (b *grokPermissionBridge) begin(turnID string) {
	b.mu.Lock()
	b.open, b.turnID, b.unasked = true, turnID, nil
	b.mu.Unlock()
}

func (b *grokPermissionBridge) close() {
	b.mu.Lock()
	b.open = false
	for key, waiting := range b.pending {
		waiting.cancel()
		if waiting.card != "" && b.withdrawn != nil {
			b.withdrawn(b.turnID, waiting.card)
		}
		delete(b.pending, key)
	}
	b.mu.Unlock()
}

func (b *grokPermissionBridge) stop(tell func()) {
	tell()
	b.close()
}

func (b *grokPermissionBridge) wait() { b.wg.Wait() }

// takeUnasked returns, and forgets, what Orbit refused without asking anyone since the turn began or
// since the last call; nothing once the turn is closed (stopped, ended, or its process gone).
func (b *grokPermissionBridge) takeUnasked() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.open {
		return nil
	}
	reasons := b.unasked
	b.unasked = nil
	return reasons
}

// refuseUnasked answers a request Orbit refuses on its own — the mode, a read-only SubAgent, the parent's
// mode — with reject-once, and says why: on the call's result, in a permission_denied note, and in what
// the turn's next prompt tells the agent (takeUnasked).
func (b *grokPermissionBridge) refuseUnasked(id interface{}, ask grokPermissionAsk, allowID, rejectID, reason string) {
	b.mu.Lock()
	if !b.open {
		b.answerClosed(id, ask.ToolUseID)
		b.mu.Unlock()
		return
	}
	if ask.ToolUseID != "" && b.explain != nil {
		b.explain(b.turnID, ask.ToolUseID, reason)
	}
	b.mark(ask.ToolUseID, grokSelected(rejectID), allowID)
	b.unasked = append(b.unasked, firstNonEmpty(ask.Name, "A tool call")+": "+reason)
	if b.reply != nil {
		b.reply(id, grokSelected(rejectID))
	}
	b.mu.Unlock()
	b.note(ask.TurnID, "permission_denied", ask.ToolUseID, ask.Name, reason)
}

func (b *grokPermissionBridge) current() (bool, string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.open, b.turnID
}

func (b *grokPermissionBridge) answerClosed(id interface{}, card string) {
	if card != "" && b.withdrawn != nil {
		b.withdrawn(b.turnID, card)
	}
	if b.reply != nil {
		b.reply(id, grokCancelled())
	}
}

func (b *grokPermissionBridge) mark(card string, result map[string]interface{}, allowID string) {
	if card == "" || b.refused == nil {
		return
	}
	outcome := mapValue(result["outcome"])
	if firstString(outcome, "outcome") != "selected" || firstString(outcome, "optionId") != allowID {
		b.refused(b.turnID, card)
	}
}

func (b *grokPermissionBridge) now(id interface{}, card, allowID string, result map[string]interface{}) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.open {
		b.answerClosed(id, card)
		return false
	}
	b.mark(card, result, allowID)
	if b.reply != nil {
		b.reply(id, result)
	}
	return true
}

func (b *grokPermissionBridge) later(id interface{}, card, allowID string, decide func(ctx context.Context) map[string]interface{}) {
	ctx, cancel := context.WithCancel(context.Background())
	b.mu.Lock()
	if !b.open {
		b.answerClosed(id, card)
		b.mu.Unlock()
		cancel()
		return
	}
	b.next++
	key := b.next
	b.pending[key] = grokPendingAnswer{cancel: cancel, card: card}
	b.wg.Add(1)
	b.mu.Unlock()
	go func() {
		defer b.wg.Done()
		result := decide(ctx)
		b.mu.Lock()
		defer b.mu.Unlock()
		withdrawn := ctx.Err() != nil || !b.open
		if result == nil || withdrawn {
			result = grokCancelled()
		}
		if !withdrawn {
			b.mark(card, result, allowID)
		}
		delete(b.pending, key)
		cancel()
		if b.reply != nil {
			b.reply(id, result)
		}
	}()
}

func (b *grokPermissionBridge) note(turnID, subtype, toolUseID, name, reason string) {
	if b.emit == nil {
		return
	}
	b.emit(turnID, evSystem, map[string]interface{}{
		"subtype":   subtype,
		"provider":  providerGrok,
		"toolUseId": toolUseID,
		"name":      name,
		"reason":    reason,
	})
}

func (b *grokPermissionBridge) permission(id interface{}, params map[string]interface{}) {
	toolCall := mapValue(params["toolCall"])
	open, turnID := b.current()
	if !open {
		ask, _ := b.ask(toolCall)
		b.mu.Lock()
		b.answerClosed(id, ask.ToolUseID)
		b.mu.Unlock()
		return
	}
	allowID := grokPickPermissionOption(params["options"], "allow_once")
	rejectID := grokPickPermissionOption(params["options"], "reject_once")
	if allowID == "" || rejectID == "" {
		b.note(turnID, "permission_denied", firstString(toolCall, "toolCallId"), firstString(toolCall, "title"),
			"Grok Build offered approval options Orbit does not know")
		b.now(id, firstString(toolCall, "toolCallId"), allowID, grokCancelled())
		return
	}
	ask, known := b.ask(toolCall)
	if !known {
		b.note(turnID, "permission_denied", firstString(toolCall, "toolCallId"), firstString(toolCall, "title"),
			"Orbit could not tell what Grok Build asked to run")
		b.now(id, firstNonEmpty(ask.ToolUseID, firstString(toolCall, "toolCallId")), allowID, grokSelected(rejectID))
		return
	}

	policy := b.policy()
	parentAllows, parentDecided := readonlySubagentAnswer(b.subagent, ask.Name)
	switch {
	case policy.Mode == "plan" && planDriveWrite(ask.Name, mapValue(ask.Input)):
		b.refuseUnasked(id, ask, allowID, rejectID, planDriveRefusal)
	case readonlySubagentRefusesEdit(b.subagent, ask.Name):
		b.refuseUnasked(id, ask, allowID, rejectID, "Not run: a read-only SubAgent does not edit files. No person refused it.")
	case b.preApproved != nil && b.preApproved(ask):
		b.now(id, ask.ToolUseID, allowID, grokSelected(allowID))
	case parentDecided && parentAllows:
		if b.now(id, ask.ToolUseID, allowID, grokSelected(allowID)) {
			b.note(ask.TurnID, "permission_auto_allowed", ask.ToolUseID, ask.Name, "the parent session's mode allows it")
		}
	case parentDecided:
		b.refuseUnasked(id, ask, allowID, rejectID, "Not run: the parent session's permission mode refuses "+ask.Name+" without asking anyone. No person refused it.")
	case policy.Answer == grokAnswerAllow:
		b.now(id, ask.ToolUseID, allowID, grokSelected(allowID))
	case policy.Answer == grokAnswerRefuse && !(b.subagent != nil && b.subagent.readonlySubagent && b.subagent.readonlyParentMode != nil):
		b.refuseUnasked(id, ask, allowID, rejectID, modeRefusal(grokModeName(policy.Mode), ask.Name))
	case (policy.Mode == "auto" || policy.Mode == "acceptEdits") && b.uploadsEdit(ask):
		if b.now(id, ask.ToolUseID, allowID, grokSelected(allowID)) {
			b.note(ask.TurnID, "permission_auto_allowed", ask.ToolUseID, ask.Name, grokModeName(policy.Mode)+" allows an edit in the session's uploads directory")
		}
	// Auto runs every shell command unasked, as Claude Code's Auto does.
	case policy.Answer == grokAnswerReview && ask.Name == "Bash":
		if b.now(id, ask.ToolUseID, allowID, grokSelected(allowID)) {
			b.note(ask.TurnID, "permission_auto_allowed", ask.ToolUseID, ask.Name, "Auto allows a shell command without asking")
		}
	default:
		if b.card == nil {
			b.now(id, ask.ToolUseID, allowID, grokCancelled())
			return
		}
		b.later(id, ask.ToolUseID, allowID, func(ctx context.Context) map[string]interface{} {
			decision, err := b.card(ctx, ask.Name, ask.Input, ask.ToolUseID)
			if err != nil {
				return nil
			}
			switch decision.Status {
			case "ALLOWED":
				// Always allow once: Orbit tracks standing grants on the control plane.
				return grokSelected(allowID)
			case "DENIED":
				return grokSelected(rejectID)
			}
			return nil
		})
	}
}

func (b *grokPermissionBridge) uploadsEdit(ask grokPermissionAsk) bool {
	if ask.Name != "Write" && ask.Name != "Edit" {
		return false
	}
	path := firstString(mapValue(ask.Input), "file_path")
	return pathWithin(path, b.uploads) || pathWithinAny(path, driveGrantRoots())
}

func bridgeGrokCard(t *Transport, sessionID string) grokApprovalCard {
	return func(ctx context.Context, toolName string, input interface{}, toolUseID string) (*ApprovalDecisionResponse, error) {
		approvalID, err := t.createApproval(ctx, sessionID, map[string]interface{}{
			"toolName":  toolName,
			"input":     input,
			"toolUseId": toolUseID,
		})
		if err != nil {
			return nil, err
		}
		return awaitApprovalDecision(ctx, t, sessionID, approvalID)
	}
}

func grokPreApproved(agent AgentExecConfig, ask grokPermissionAsk) bool {
	for _, rule := range agent.AllowedTools {
		if kimiToolMatchesRule(rule, ask.Name, ask.Input) {
			return true
		}
	}
	return false
}

func grokModeName(mode string) string {
	switch mode {
	case "plan":
		return "Plan"
	case "dontAsk":
		return "Don't Ask"
	case "auto":
		return "Auto"
	case "bypassPermissions":
		return "Bypass"
	case "acceptEdits":
		return "Accept Edits"
	}
	return "Default"
}
