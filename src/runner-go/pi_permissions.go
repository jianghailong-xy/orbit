package main

import (
	"context"
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"sync"
)

// How a PI session's tool calls are decided (docs/pi-runtime-contract.md §3, §4). orbit-gate.ts stops every tool
// call PI makes, a codemode script's inner calls included, and asks the runner on a select dialog whose title is
// the call; nothing runs until the answer is "allow_once", and any other answer, a cancel or a gate that cannot
// ask, refuses it. The gate itself refuses, before asking, any path into PI's private directories and, for a
// read-only SubAgent, every tool but read. The runner answers here, by the session's permission mode read at
// each call, and puts on Orbit's approval card what the mode leaves to a person.

const (
	piAllowOnce = "allow_once"
	// piDenyPrefix carries the reason the model is told ("deny:<reason>").
	piDenyPrefix = "deny:"
)

type piVerdict int

const (
	piAsk piVerdict = iota
	piAllow
	piDeny
)

// piToolAsk is one tool call the gate asks about, as the Orbit tool it is.
type piToolAsk struct {
	ToolCallID string
	ParentID   string
	// Tool is PI's own name for it; Name the canonical one (Read, Write, Edit, Bash, mcp__<server>__<tool>).
	Tool  string
	Name  string
	Input map[string]interface{}
	// ReadOnly is the MCP tool's own readOnlyHint.
	ReadOnly bool
}

// piCanonicalTool is PI's tool name as Orbit's cards and rules spell it.
func piCanonicalTool(tool string) string {
	switch tool {
	case "read":
		return "Read"
	case "write":
		return "Write"
	case "edit":
		return "Edit"
	case "bash", "powershell":
		return "Bash"
	case "grep":
		return "Grep"
	case "find":
		return "Glob"
	case "ls":
		return "LS"
	}
	return tool
}

// piCanonicalInput is a call's input as the canonical tool's: file_path for a path, old_string/new_string for a
// single edit. path is where the gate resolved a path tool's path to, when it did.
func piCanonicalInput(tool string, input map[string]interface{}, path string) map[string]interface{} {
	out := map[string]interface{}{}
	for k, v := range input {
		out[k] = v
	}
	switch tool {
	case "read", "write", "edit":
		delete(out, "path")
		out["file_path"] = firstNonEmpty(path, firstString(input, "path"))
		if tool == "edit" {
			edits := sliceValue(input["edits"])
			if len(edits) == 0 && (input["oldText"] != nil || input["newText"] != nil) {
				// The single-edit form edit also takes.
				edits = []interface{}{map[string]interface{}{"oldText": input["oldText"], "newText": input["newText"]}}
				delete(out, "oldText")
				delete(out, "newText")
			}
			converted := make([]interface{}, 0, len(edits))
			for _, raw := range edits {
				edit := mapValue(raw)
				converted = append(converted, map[string]interface{}{"old_string": firstString(edit, "oldText"), "new_string": firstString(edit, "newText")})
			}
			out["edits"] = converted
			if len(converted) == 1 {
				only := converted[0].(map[string]interface{})
				out["old_string"], out["new_string"] = only["old_string"], only["new_string"]
			}
		}
	case "grep", "find", "ls":
		if path != "" {
			out["path"] = path
		}
	}
	return out
}

// piParseToolDialog reads the call out of a gate dialog's title, or false when it is not one.
func piParseToolDialog(d piDialog) (piToolAsk, bool) {
	if d.Method != "select" || !slices.Contains(d.Options, piAllowOnce) {
		return piToolAsk{}, false
	}
	var call struct {
		Kind             string                 `json:"kind"`
		ToolCallID       string                 `json:"toolCallId"`
		ParentToolCallID string                 `json:"parentToolCallId"`
		ToolName         string                 `json:"toolName"`
		Input            map[string]interface{} `json:"input"`
		Path             string                 `json:"path"`
		ReadOnlyHint     bool                   `json:"readOnlyHint"`
	}
	if json.Unmarshal([]byte(d.Title), &call) != nil || call.ToolName == "" || (call.Kind != "" && call.Kind != "orbit_tool_call") {
		return piToolAsk{}, false
	}
	if call.Input == nil {
		call.Input = map[string]interface{}{}
	}
	return piToolAsk{ToolCallID: call.ToolCallID, ParentID: call.ParentToolCallID, Tool: call.ToolName,
		Name: piCanonicalTool(call.ToolName), Input: piCanonicalInput(call.ToolName, call.Input, call.Path), ReadOnly: call.ReadOnlyHint}, true
}

// piReadTools only read.
var piReadTools = map[string]bool{"Read": true, "Grep": true, "Glob": true, "LS": true}

// piReachTools reach other tools without acting themselves: codemode runs a script whose every call is asked
// about on its own, and tool_search loads a tool's declaration.
var piReachTools = map[string]bool{"codemode": true, "tool_search": true}

// piDisallowed is whether one of the agent's disallowedTools rules names the call. A denylist fails closed: a
// rule whose subject cannot be read is taken to name the tool, and a shell rule names any command containing its
// prefix.
func piDisallowed(rules []string, ask piToolAsk) (string, bool) {
	for _, rule := range rules {
		rule = strings.TrimSpace(rule)
		if rule == "" {
			continue
		}
		name, subject, scoped := rule, "", false
		if open := strings.IndexByte(rule, '('); open > 0 && strings.HasSuffix(rule, ")") {
			name, subject, scoped = strings.TrimSpace(rule[:open]), strings.TrimSpace(rule[open+1:len(rule)-1]), true
		}
		if !kimiRuleValueMatches(name, ask.Name) && !strings.EqualFold(name, ask.Tool) {
			continue
		}
		if !scoped || subject == "" || subject == "*" {
			return rule, true
		}
		if ask.Name == "Bash" {
			prefix := strings.TrimSpace(strings.TrimSuffix(strings.TrimSuffix(subject, "*"), ":"))
			if prefix == "" || strings.Contains(firstString(ask.Input, "command"), prefix) {
				return rule, true
			}
			continue
		}
		value := kimiToolRuleSubject(ask.Name, ask.Input)
		prefix := strings.TrimSuffix(subject, "*")
		if value == "" || kimiRuleValueMatches(subject, value) || strings.HasPrefix(value, prefix) {
			return rule, true
		}
	}
	return "", false
}

// piPermissionBridge answers the gate's dialogs for one PI process.
type piPermissionBridge struct {
	mu      sync.Mutex
	open    bool
	turnID  string
	pending map[string]context.CancelFunc
	wg      sync.WaitGroup

	job *ClaimedSession
	// mode is the session's permission mode, read at each call: a reload can change it without a new process.
	mode func() string
	// workspace is the session's canonical checkout; uploads its uploads directory.
	workspace string
	uploads   string
	// Auto's sandbox, when it is in force for PI's bash, and the escape grants for the commands it would not confine.
	sandboxInForce bool
	grants         *autoGrantBroker

	card   func(ctx context.Context, toolName string, input interface{}, toolUseID string) (*ApprovalDecisionResponse, error)
	answer func(dialogID, value string) error
	emit   emitTurnFn
}

func newPiPermissionBridge(job *ClaimedSession, workspace string, mode func() string, emit emitTurnFn) *piPermissionBridge {
	return &piPermissionBridge{pending: map[string]context.CancelFunc{}, job: job, mode: mode, workspace: workspace,
		uploads: uploadsDir(job.SessionID), emit: emit}
}

// begin opens the bridge for a turn.
func (b *piPermissionBridge) begin(turnID string) {
	b.mu.Lock()
	b.open, b.turnID = true, turnID
	b.mu.Unlock()
}

// close refuses everything from here on and withdraws the cards still open. A grant left for Auto's sandbox ends
// with the turn it was given in.
func (b *piPermissionBridge) close() {
	b.mu.Lock()
	b.open = false
	for id, cancel := range b.pending {
		cancel()
		delete(b.pending, id)
	}
	if b.grants != nil {
		b.grants.revoke()
	}
	b.mu.Unlock()
}

// wait returns once every card's answer has been sent.
func (b *piPermissionBridge) wait() { b.wg.Wait() }

func (b *piPermissionBridge) hasPending() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.pending) > 0
}

func (b *piPermissionBridge) note(turnID, subtype string, ask piToolAsk, reason string) {
	if b.emit == nil {
		return
	}
	b.emit(turnID, evSystem, map[string]interface{}{"subtype": subtype, "provider": providerPi,
		"toolUseId": ask.ToolCallID, "name": ask.Name, "reason": reason})
}

func (b *piPermissionBridge) reply(dialogID string, verdict piVerdict, reason string) {
	value := piAllowOnce
	if verdict != piAllow {
		value = piDenyPrefix + reason
	}
	if err := b.answer(dialogID, value); err != nil {
		logln("pi gate answer:", err)
	}
}

// decide is the mode's answer to a call, before any person: allow, refuse (with the reason the model is told), or
// ask.
func (b *piPermissionBridge) decide(mode string, ask piToolAsk) (piVerdict, string) {
	if rule, ok := piDisallowed(b.job.Agent.DisallowedTools, ask); ok {
		return piDeny, "the agent's disallowedTools refuse it (" + rule + ")"
	}
	if readonlySubagentRefusesEdit(b.job, ask.Name) || (b.job.readonlySubagent && !piReadTools[ask.Name]) {
		return piDeny, "a read-only SubAgent only reads files"
	}
	if mode == "plan" {
		switch {
		case planDriveWrite(ask.Name, ask.Input):
			return piDeny, planDriveRefusal
		case piReadTools[ask.Name], piReachTools[ask.Name], strings.HasPrefix(ask.Name, "mcp__orbit__"):
			// Orbit's own tools hold Plan themselves (plan_gate.go).
			return piAllow, ""
		case strings.HasPrefix(ask.Name, "mcp__") && ask.ReadOnly:
			return piAllow, ""
		}
		return piDeny, "Plan mode is read-only: " + ask.Name + " was not run. Describe the change in your plan instead."
	}
	for _, rule := range b.job.Agent.AllowedTools {
		if kimiToolMatchesRule(rule, ask.Name, ask.Input) {
			return piAllow, ""
		}
	}
	if allowed, decided := readonlySubagentAnswer(b.job, ask.Name); decided {
		if allowed {
			return piAllow, "the parent session's mode allows it"
		}
		return piDeny, "the parent session's mode refuses without asking"
	}
	if piReadTools[ask.Name] || piReachTools[ask.Name] || strings.HasPrefix(ask.Name, "mcp__orbit__") {
		return piAllow, ""
	}
	switch mode {
	case "dontAsk":
		return piDeny, "Don't Ask refuses without asking"
	case "bypassPermissions":
		return piAllow, ""
	case "acceptEdits", "auto":
		if b.editInWorkspace(ask) {
			return piAllow, cursorModeName(mode) + " allows an edit in the session's workspace"
		}
		if mode == "auto" && ask.Name == "Bash" {
			return piAllow, "Auto allows a shell command without asking"
		}
	}
	return piAsk, ""
}

// editInWorkspace is whether ask writes one file in the workspace, the uploads directory or a granted Drive root,
// once links are resolved.
func (b *piPermissionBridge) editInWorkspace(ask piToolAsk) bool {
	if ask.Name != "Write" && ask.Name != "Edit" {
		return false
	}
	path := firstString(ask.Input, "file_path")
	if !filepath.IsAbs(path) {
		return false
	}
	return pathWithin(path, b.workspace) || pathWithin(path, b.uploads) || pathWithinAny(path, driveGrantRoots())
}

// grantEscape lets a command Auto's routine rule would not confine to the sandbox leave it, once, as an owner's Allow
// on its card does. Every other command stays in the sandbox.
func (b *piPermissionBridge) grantEscape(ask piToolAsk) {
	command := firstString(ask.Input, "command")
	if !b.sandboxInForce || b.grants == nil || autoRoutineCommand(command, b.workspace, true, b.uploads) {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.open {
		b.grants.add("auto:"+ask.ToolCallID, autoGrantKey{Conversation: ask.ToolCallID, Cwd: b.workspace, Command: command})
	}
}

// request answers one dialog. It runs on the RPC reader, so a card is waited for on a goroutine of its own.
func (b *piPermissionBridge) request(d piDialog) {
	ask, ok := piParseToolDialog(d)
	b.mu.Lock()
	open, turnID := b.open, b.turnID
	b.mu.Unlock()
	if !ok {
		b.reply(d.ID, piDeny, "Orbit could not tell what Pi asked to run")
		return
	}
	if !open {
		b.reply(d.ID, piDeny, "the turn is ending")
		return
	}
	mode := b.mode()
	verdict, reason := b.decide(mode, ask)
	switch verdict {
	case piAllow:
		if mode == "auto" && ask.Name == "Bash" {
			b.grantEscape(ask)
		}
		if reason != "" {
			b.note(turnID, "permission_auto_allowed", ask, reason)
		}
		b.reply(d.ID, piAllow, "")
		return
	case piDeny:
		b.note(turnID, "permission_denied", ask, reason)
		b.reply(d.ID, piDeny, reason)
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	b.mu.Lock()
	if !b.open {
		b.mu.Unlock()
		cancel()
		b.reply(d.ID, piDeny, "the turn is ending")
		return
	}
	b.pending[d.ID] = cancel
	b.wg.Add(1)
	b.mu.Unlock()
	go func() {
		defer b.wg.Done()
		defer cancel()
		verdict, reason := piDeny, "the request was withdrawn before anyone answered it"
		decision, err := b.card(ctx, ask.Name, ask.Input, ask.ToolCallID)
		if err == nil && decision != nil {
			switch decision.Status {
			case "ALLOWED":
				verdict = piAllow
			case "DENIED":
				reason = firstNonEmpty(strings.TrimSpace(decision.Message), "the owner denied it")
			}
		}
		b.mu.Lock()
		_, still := b.pending[d.ID]
		delete(b.pending, d.ID)
		if !still || !b.open {
			verdict, reason = piDeny, "the turn ended before anyone answered"
		}
		// An Allow a person gave lets this one command leave Auto's sandbox; the grant is consumed by its run.
		if verdict == piAllow && b.grants != nil && mode == "auto" && ask.Name == "Bash" &&
			(decision.DecidedByID != "" || decision.StandingGrant) && decision.ID != "" {
			b.grants.add(decision.ID, autoGrantKey{Conversation: ask.ToolCallID, Cwd: b.workspace, Command: firstString(ask.Input, "command")})
		}
		b.mu.Unlock()
		// Not under the lock: PI's stdout and stdin share one event loop, and the reader must never wait on it.
		b.reply(d.ID, verdict, reason)
	}()
}

// bridgePiCard files a card on the control plane and waits for a person's answer, for as long as it takes or until
// ctx ends.
func bridgePiCard(t *Transport, sessionID string) func(context.Context, string, interface{}, string) (*ApprovalDecisionResponse, error) {
	return func(ctx context.Context, toolName string, input interface{}, toolUseID string) (*ApprovalDecisionResponse, error) {
		approvalID, err := t.createApproval(ctx, sessionID, map[string]interface{}{"toolName": toolName, "input": input, "toolUseId": toolUseID})
		if err != nil {
			return nil, err
		}
		return awaitApprovalDecision(ctx, t, sessionID, approvalID)
	}
}
