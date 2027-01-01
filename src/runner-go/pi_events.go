package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
)

// How PI's RPC events become Orbit's run events (docs/pi-runtime-contract.md §6): a text or thinking block streams
// as deltas and ends as one assistant or thinking event, a tool is opened by tool_execution_start and closed by
// tool_execution_end, and every assistant message's usage and cost add up to the turn's. agent_settled is the
// turn's end: the next prompt may follow it.

// piToolOutputEvery is the most often one tool's running output is reported.
const piToolOutputEvery = time.Second

type piTurnState struct {
	id        string
	replies   []string
	tools     map[string]bool // false until the tool's end arrives
	toolOrder []string
	lastOut   map[string]time.Time
	usage     TokenUsage
	reasoning int
	cost      float64
	calls     int
	stop      string
	errorText string
	produced  bool
}

// add counts one model call's usage (pi-ai's Usage: cacheWrite includes cacheWrite1h, output includes reasoning).
func (t *piTurnState) add(usage map[string]interface{}) {
	t.usage.InputTokens += toInt(usage["input"])
	t.usage.OutputTokens += toInt(usage["output"])
	t.usage.CacheReadInputTokens += toInt(usage["cacheRead"])
	t.usage.CacheCreationInputTokens += toInt(usage["cacheWrite"])
	t.reasoning += toInt(usage["reasoning"])
	t.cost += toFloat(mapValue(usage["cost"])["total"])
}

type piEventMapper struct {
	mu        sync.Mutex
	runtimeID string
	emitFor   emitTurnFn
	turn      *piTurnState
	// The context's occupancy as the last stats read it, and its window.
	contextTokens int
	contextWindow int

	compaction *acpCompactionTracker
	// onTool sees a tool open (done=false) and end, for the turn ledger.
	onTool func(turnID, toolID string, done bool)
	// onReceipt is the gate's claim receipt for a user message PI read into the conversation (pi_steer.go).
	onReceipt func(text string)
	// onSettled is agent_settled: PI is idle again.
	onSettled func(aborted bool)
}

func newPiEventMapper(runtimeID string, emitFor emitTurnFn, onCompacted func()) *piEventMapper {
	return &piEventMapper{runtimeID: runtimeID, emitFor: emitFor, compaction: newACPCompactionTracker(providerPi, onCompacted)}
}

func (m *piEventMapper) emit(turnID, kind string, payload map[string]interface{}) {
	payload["runtimeSessionId"] = m.runtimeID
	if turnID != "" {
		payload["localTurnId"] = turnID
	}
	m.emitFor(turnID, kind, payload)
}

// begin starts mapping a turn.
func (m *piEventMapper) begin(turnID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.turn = &piTurnState{id: turnID, tools: map[string]bool{}, lastOut: map[string]time.Time{}}
}

func (m *piEventMapper) activeTurn() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.turn == nil {
		return ""
	}
	return m.turn.id
}

// handle maps one event; it runs on the RPC reader, in wire order.
func (m *piEventMapper) handle(ev map[string]interface{}) {
	kind := firstString(ev, "type")
	switch kind {
	case "agent_settled":
		if m.onSettled != nil {
			aborted, _ := ev["aborted"].(bool)
			m.onSettled(aborted)
		}
		return
	case "extension_ui_request":
		if firstString(ev, "method") == "setStatus" && firstString(ev, "statusKey") == "orbit-claim-receipt" && m.onReceipt != nil {
			var receipt struct {
				Kind string `json:"kind"`
				Text string `json:"text"`
			}
			if json.Unmarshal([]byte(firstString(ev, "statusText")), &receipt) == nil && receipt.Kind == "orbit_input_claim_receipt" {
				m.onReceipt(receipt.Text)
			}
		}
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	turn := m.turn
	turnID := ""
	if turn != nil {
		turnID = turn.id
	}
	switch kind {
	case "compaction_start":
		trigger := "auto"
		if firstString(ev, "reason") == "manual" {
			trigger = "manual"
		}
		m.compaction.Start(turnID, m.compactionEmit, acpCompactionStart{Trigger: trigger, Reason: firstString(ev, "reason"),
			TokensUsed: m.contextTokens, ContextWindow: m.contextWindow})
		return
	case "compaction_end":
		result := mapValue(ev["result"])
		switch aborted, _ := ev["aborted"].(bool); {
		case aborted:
			m.compaction.Cancel(turnID, m.compactionEmit, "compaction was aborted")
		case result == nil:
			m.compaction.Fail(turnID, m.compactionEmit, firstString(ev, "errorMessage"))
		default:
			// The summary is a model call of its own, paid for by the turn it ran in.
			if turn != nil {
				turn.add(mapValue(result["usage"]))
			}
			m.compaction.Complete(turnID, m.compactionEmit, acpCompactionComplete{
				TokensBefore: toInt(result["tokensBefore"]), TokensAfter: toInt(result["estimatedTokensAfter"]),
				ContextWindow: m.contextWindow, Summary: firstString(result, "summary"), Reason: firstString(ev, "reason"),
			})
		}
		return
	}
	if turn == nil {
		return
	}
	switch kind {
	case "turn_start":
		turn.calls++
	case "message_update":
		event := mapValue(ev["assistantMessageEvent"])
		switch firstString(event, "type") {
		case "text_delta":
			if delta := firstString(event, "delta"); delta != "" {
				m.emit(turnID, evTextDelta, map[string]interface{}{"text": delta})
			}
		case "text_end":
			if text := strings.TrimSpace(firstString(event, "content")); text != "" {
				turn.replies = append(turn.replies, text)
				turn.produced = true
				m.emit(turnID, evAssistant, map[string]interface{}{"text": text})
			}
		case "thinking_delta":
			if delta := firstString(event, "delta"); delta != "" {
				m.emit(turnID, evThinkingDelta, map[string]interface{}{"text": delta})
			}
		case "thinking_end":
			if text := strings.TrimSpace(firstString(event, "content")); text != "" {
				m.emit(turnID, evThinking, map[string]interface{}{"text": text})
			}
		}
	case "message_end":
		msg := mapValue(ev["message"])
		if firstString(msg, "role") != "assistant" {
			return
		}
		turn.add(mapValue(msg["usage"]))
		turn.stop = firstString(msg, "stopReason")
		if text := strings.TrimSpace(firstString(msg, "errorMessage")); text != "" {
			turn.errorText = text
		}
	case "tool_execution_start":
		id := firstString(ev, "toolCallId")
		if id == "" || turn.tools[id] {
			return
		}
		if _, open := turn.tools[id]; !open {
			turn.tools[id] = false
			turn.toolOrder = append(turn.toolOrder, id)
			if m.onTool != nil {
				m.onTool(turnID, id, false)
			}
		}
		tool := firstString(ev, "toolName")
		name := piCanonicalTool(tool)
		payload := map[string]interface{}{"id": id, "toolCallId": id, "name": name,
			"input": piCanonicalInput(tool, mapValue(ev["args"]), "")}
		if parent := firstString(ev, "parentToolCallId"); parent != "" {
			payload["parentToolUseId"] = parent
		}
		if server, mcpTool, ok := strings.Cut(strings.TrimPrefix(name, "mcp__"), "__"); ok && strings.HasPrefix(name, "mcp__") {
			payload["mcpServer"], payload["mcpTool"] = server, mcpTool
		}
		turn.produced = true
		m.emit(turnID, evToolUse, payload)
	case "tool_execution_update":
		id := firstString(ev, "toolCallId")
		if done, open := turn.tools[id]; !open || done || time.Since(turn.lastOut[id]) < piToolOutputEvery {
			return
		}
		if text := piToolText(mapValue(ev["partialResult"])); text != "" {
			turn.lastOut[id] = time.Now()
			m.emit(turnID, evToolOutput, map[string]interface{}{"toolUseId": id, "content": text})
		}
	case "tool_execution_end":
		id := firstString(ev, "toolCallId")
		if done, open := turn.tools[id]; !open || done {
			return
		}
		turn.tools[id] = true
		if m.onTool != nil {
			m.onTool(turnID, id, true)
		}
		isError, _ := ev["isError"].(bool)
		status := "completed"
		if isError {
			status = "failed"
		}
		m.emit(turnID, evToolResult, map[string]interface{}{"toolUseId": id, "toolCallId": id, "status": status,
			"content": piToolText(mapValue(ev["result"])), "isError": isError})
	}
}

func (m *piEventMapper) compactionEmit(turnID, kind string, payload map[string]interface{}) {
	m.emit(turnID, kind, payload)
}

// piToolText is a tool result's text content.
func piToolText(result map[string]interface{}) string {
	var texts []string
	for _, raw := range sliceValue(result["content"]) {
		block := mapValue(raw)
		switch firstString(block, "type") {
		case "text":
			texts = append(texts, firstString(block, "text"))
		case "image":
			texts = append(texts, "[image]")
		}
	}
	return strings.Join(texts, "\n")
}

// setContext records the context's occupancy from get_session_stats (contextUsage), for turn_end and compaction.
func (m *piEventMapper) setContext(stats map[string]interface{}) {
	usage := mapValue(stats["contextUsage"])
	if usage == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	// tokens is null right after a compaction until the next call measures it.
	if tokens, ok := usage["tokens"].(float64); ok {
		m.contextTokens = int(tokens)
	}
	if window := toInt(usage["contextWindow"]); window > 0 {
		m.contextWindow = window
	}
}

// settle ends the turn: its tools still open are closed as failed, and its report is built. stopped is a stop
// Orbit made (an interrupt, an end, a lost lease); err a failure of the prompt or the process.
func (m *piEventMapper) settle(turnID string, stopped bool, err error) (TurnCompleteRequest, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	turn := m.turn
	if turn == nil || turn.id != turnID {
		return TurnCompleteRequest{}, false
	}
	m.turn = nil
	usage := turn.usage
	req := TurnCompleteRequest{TurnID: turnID, Status: stSucceeded, Subtype: "completed", NumTurns: 1,
		CostUsd: turn.cost, Usage: &usage, RuntimeSessionID: m.runtimeID}
	if len(turn.replies) > 0 {
		req.Result = turn.replies[len(turn.replies)-1]
	}
	switch {
	case stopped || turn.stop == "aborted":
		req.Status, req.Subtype = stInterrupted, "interrupted"
	case err != nil:
		failure := piTurnFailureOf(err)
		req.Status, req.Subtype, req.Error, req.Failure = stFailed, "error", failure.Text, failure.wire()
		req.FailureCode = errorCode(err)
	case turn.stop == "error":
		req.Status, req.Subtype, req.Error = stFailed, "error", firstNonEmpty(turn.errorText, "Pi's model call failed")
	case turn.stop == "length":
		req.Status, req.Subtype, req.Error = stFailed, "max_tokens", "Pi's reply reached the model's output token limit"
	}
	for _, id := range turn.toolOrder {
		if turn.tools[id] {
			continue
		}
		m.emit(turnID, evToolResult, map[string]interface{}{"toolUseId": id, "toolCallId": id, "status": "failed", "isError": true,
			"content": "Pi ended before this tool returned a final status; side effects may have occurred"})
	}
	if req.Status == stFailed {
		req.Admission = turnAdmission(turn.produced, &usage, turn.cost)
		m.emit(turnID, evError, errorEvent(req.Error, req.FailureCode))
	}
	end := map[string]interface{}{"subtype": req.Subtype, "numTurns": 1, "costUsd": turn.cost, "contextTokens": m.contextTokens}
	if m.contextWindow > 0 {
		end["contextWindow"] = m.contextWindow
	}
	if turn.stop != "" {
		end["stopReason"] = turn.stop
	}
	if turn.reasoning > 0 {
		end["reasoningTokens"] = turn.reasoning
	}
	m.emit(turnID, evTurnEnd, end)
	return req.promptTaken(), true
}

// piTurnError is a prompt that PI refused or that never reached it.
func piTurnError(err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("Pi did not take the prompt: %w", err)
}

// piSignInHint is where a Pi session gets a model credential from in Orbit.
const piSignInHint = "connect a model provider key for Pi in Orbit, or configure ~/.pi/agent on this runner"

// piFailureRules is Pi's table (§5.3), matched against the reason Pi refused a prompt with. Pi 1.9.1 ends its
// credential refusals with its terminal's sign-in help (core/auth-guidance.js: "Use /login to log into a provider via
// OAuth or API key. See:" and two doc paths on the runner), which nobody in Orbit can follow:
//   - "No API key found for <provider>.": the session's model has no credential, a sign-in in the words Orbit reads
//     as one (isAuthError).
//
// Not mapped: "No model selected." and "No models available.", which end in the same help; piTurnFailureOf swaps it
// for Orbit's and leaves them unclassified.
var piFailureRules = []failureRule{
	{Prefix: "No API key found for ", Kind: failureCredentialRefused, Text: func(said string) string {
		provider := strings.TrimSuffix(strings.TrimPrefix(piFirstSentence(said), "No API key found for "), ".")
		return "Failed to authenticate: Pi has no API key for " + provider + ". " + piSignInHintSentence()
	}},
}

// piLoginHelp opens the sign-in help Pi ends a refusal with (core/auth-guidance.js getProviderLoginHelp).
const piLoginHelp = "Use /login "

// piFirstSentence is said up to and with its first full stop.
func piFirstSentence(said string) string {
	if i := strings.Index(said, "."); i >= 0 {
		return said[:i+1]
	}
	return said
}

func piSignInHintSentence() string {
	return strings.ToUpper(piSignInHint[:1]) + piSignInHint[1:] + "."
}

// piTurnFailureOf is what a turn Pi did not take failed with: a refusal piFailureRules knows in Orbit's words, one
// that ends in Pi's sign-in help with Orbit's in its place, anything else as it was said.
func piTurnFailureOf(err error) engineFailure {
	var refused *piCommandError
	if errors.As(err, &refused) {
		if failure := matchFailure(piFailureRules, refused.Message, ""); failure.Said != "" {
			return failure
		}
		if strings.Contains(refused.Message, piLoginHelp) {
			return engineFailure{Text: "Pi did not take the prompt: " + piFirstSentence(strings.TrimSpace(refused.Message)) + " " + piSignInHintSentence()}
		}
	}
	return engineFailure{Text: err.Error()}
}
