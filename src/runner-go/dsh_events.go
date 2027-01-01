package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
)

type dshActiveTurn struct {
	id        string
	text      strings.Builder
	seen      map[string]bool
	tools     map[string]bool // false until a terminal tool update arrives
	toolOrder []string
	// What each call asked for, as normalized onto its tool_use event. An approval request names
	// only the toolCallId, so this is what the approval card shows.
	toolCalls map[string]dshPermissionAsk
	messages  map[string]bool
}

// dsh projects committed message blocks onto ACP. Their chunk names do not mean
// provider token deltas, so each block becomes one assistant/thinking event.
type dshEventMapper struct {
	mu        sync.Mutex
	sessionID string
	emitFor   emitTurnFn
	active    *dshActiveTurn
	settled   map[string]bool
	// Wire ids of settled turns. An update naming one arrived after its turn's response
	// barrier; it belongs to no live turn and is dropped instead of joining the next one.
	retired     map[string]bool
	contextUsed *int
	contextSize *int
	// onTool, when set, observes a tool opening (done=false) or reaching a terminal status, so
	// the session loop can keep a durable record of tools a crash would leave unfinished.
	onTool func(turnID, toolID string, done bool)

	activeTurn atomic.Value
	compaction *acpCompactionTracker
}

func newDshEventMapper(sessionID string, emitFor emitTurnFn) *dshEventMapper {
	m := &dshEventMapper{sessionID: sessionID, emitFor: emitFor, settled: map[string]bool{}, retired: map[string]bool{}}
	m.activeTurn.Store("")
	m.compaction = newACPUpdateCompactionTracker(func(eventType string, payload map[string]interface{}) {
		turnID, _ := m.activeTurn.Load().(string)
		m.emit(turnID, eventType, payload)
	})
	return m
}

// handleCompaction feeds a bridged Cordis compaction update into the shared ACP compaction tracker.
func (m *dshEventMapper) handleCompaction(update map[string]interface{}) {
	if m == nil || update == nil {
		return
	}
	kind := firstString(update, "sessionUpdate")
	if kind == "" {
		kind = "compaction_update"
	}
	m.compaction.handleACPUpdate(kind, update)
}

func (m *dshEventMapper) begin(turnID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if turnID == "" {
		return fmt.Errorf("dsh turn id is empty")
	}
	if m.active != nil {
		return fmt.Errorf("dsh turn %s is still active", m.active.id)
	}
	if m.settled[turnID] {
		return fmt.Errorf("dsh turn %s has already settled", turnID)
	}
	m.active = &dshActiveTurn{id: turnID, seen: map[string]bool{}, tools: map[string]bool{}, messages: map[string]bool{},
		toolCalls: map[string]dshPermissionAsk{}}
	m.activeTurn.Store(turnID)
	return nil
}

func (m *dshEventMapper) emit(turnID, kind string, payload map[string]interface{}) {
	payload["runtimeSessionId"] = m.sessionID
	if turnID != "" {
		payload["localTurnId"] = turnID
	}
	m.emitFor(turnID, kind, payload)
}

func (m *dshEventMapper) context(payload map[string]interface{}) map[string]interface{} {
	if m.contextUsed != nil {
		payload["contextTokens"] = *m.contextUsed
	}
	if m.contextSize != nil {
		payload["contextWindow"] = *m.contextSize
	}
	return payload
}

func (m *dshEventMapper) update(params map[string]interface{}) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if id := firstString(params, "sessionId"); id != m.sessionID {
		return fmt.Errorf("dsh update belongs to session %q, expected %q", id, m.sessionID)
	}
	update := mapValue(params["update"])
	if update == nil {
		return fmt.Errorf("dsh session update is missing")
	}
	kind := firstString(update, "sessionUpdate")
	turnID := ""
	if m.active != nil {
		turnID = m.active.id
	}
	switch kind {
	case "usage_update":
		if used, ok := dshUsageCount(update["used"]); ok {
			m.contextUsed = &used
		}
		if size, ok := dshUsageCount(update["size"]); ok && size > 0 {
			m.contextSize = &size
		}
		if turnID != "" && (m.contextUsed != nil || m.contextSize != nil) {
			m.emit(turnID, evSystem, m.context(map[string]interface{}{"subtype": "context"}))
		}
		return nil
	case "config_option_update":
		m.emit(turnID, evSystem, map[string]interface{}{
			"subtype": "config_changed", "configOptions": update["configOptions"],
		})
		return nil
	}
	if isACPCompactionUpdate(kind) {
		m.compaction.handleACPUpdate(kind, update)
		return nil
	}
	if m.active == nil {
		return nil
	}
	a := m.active
	switch kind {
	case "agent_message_chunk", "agent_thought_chunk":
		id := firstString(update, "messageId")
		if id == "" {
			return fmt.Errorf("dsh %s is missing messageId", kind)
		}
		if m.retired["message:"+id] {
			return nil
		}
		a.messages[id] = true
		content := mapValue(update["content"])
		if firstString(content, "type") != "text" {
			return nil
		}
		text := firstString(content, "text")
		if text == "" {
			return nil
		}
		wire, err := json.Marshal(update)
		if err != nil {
			return fmt.Errorf("dsh message block: %w", err)
		}
		key := string(wire)
		if a.seen[key] {
			return nil
		}
		a.seen[key] = true
		event := evThinking
		if kind == "agent_message_chunk" {
			event = evAssistant
			a.text.WriteString(text)
		}
		m.emit(turnID, event, map[string]interface{}{"text": text, "messageId": id})
	case "tool_call", "tool_call_update":
		id := firstString(update, "toolCallId")
		if id == "" {
			return fmt.Errorf("dsh %s is missing toolCallId", kind)
		}
		done, known := a.tools[id]
		if kind == "tool_call_update" && !known && m.retired["tool:"+id] {
			return nil // a settled turn's tool; model-chosen ids may still open a new tool later
		}
		if kind == "tool_call" && !known {
			a.tools[id] = false
			a.toolOrder = append(a.toolOrder, id)
			if m.onTool != nil {
				m.onTool(turnID, id, false)
			}
			call := dshPermissionAsk{TurnID: turnID, ToolCallID: id, Name: firstString(update, "title"), Input: update["rawInput"]}
			a.toolCalls[id] = call
			payload := map[string]interface{}{
				"id": id, "toolCallId": id, "name": call.Name,
				"input": call.Input, "kind": update["kind"], "status": update["status"],
			}
			// mcp__<server>__<tool>: dsh's model-facing name for an MCP tool, the same spelling Orbit's
			// other runtimes use. The parts are kept so a server's own tool name is not reparsed.
			if server, tool, ok := strings.Cut(strings.TrimPrefix(call.Name, "mcp__"), "__"); ok && strings.HasPrefix(call.Name, "mcp__") {
				payload["mcpServer"], payload["mcpTool"] = server, tool
			}
			m.emit(turnID, evToolUse, payload)
		} else if !known {
			return fmt.Errorf("dsh tool update references unknown tool %q", id)
		} else if raw, ok := update["rawInput"]; ok && !done {
			// Arguments completed after the call opened: an approval must show the final ones.
			call := a.toolCalls[id]
			call.Input = raw
			a.toolCalls[id] = call
		}
		status := firstString(update, "status")
		if !done && (status == "completed" || status == "failed") {
			a.tools[id] = true
			if m.onTool != nil {
				m.onTool(turnID, id, true)
			}
			m.emit(turnID, evToolResult, map[string]interface{}{
				"toolUseId": id, "toolCallId": id, "status": status,
				"content": dshToolOutput(update), "isError": status == "failed",
			})
		}
	}
	return nil
}

// toolCall returns an open call of the active turn, for the approval that names it.
func (m *dshEventMapper) toolCall(id string) (dshPermissionAsk, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.active == nil || id == "" || m.active.tools[id] {
		return dshPermissionAsk{}, false
	}
	call, ok := m.active.toolCalls[id]
	return call, ok
}

func dshUsageCount(value interface{}) (int, bool) {
	switch value := value.(type) {
	case int:
		return value, value >= 0
	case float64:
		count := int(value)
		return count, count >= 0 && float64(count) == value
	}
	return 0, false
}

func dshToolOutput(update map[string]interface{}) string {
	var texts []string
	rows, _ := update["content"].([]interface{})
	for _, value := range rows {
		row := mapValue(value)
		content := mapValue(row["content"])
		if firstString(content, "type") == "text" {
			texts = append(texts, firstString(content, "text"))
		}
	}
	if len(texts) > 0 {
		return strings.Join(texts, "\n")
	}
	if raw, ok := update["rawOutput"].(string); ok {
		return raw
	}
	if raw := update["rawOutput"]; raw != nil {
		if wire, err := json.Marshal(raw); err == nil {
			return string(wire)
		}
	}
	return ""
}

// The client applies preceding notifications through its response barrier before
// settling. This lock then closes tools and the turn atomically, once per local id.
func (m *dshEventMapper) settle(turnID string, result map[string]interface{}, err error) (TurnCompleteRequest, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.active == nil || m.active.id != turnID {
		return TurnCompleteRequest{}, false
	}
	a := m.active
	request := TurnCompleteRequest{
		TurnID: turnID, Status: stSucceeded, Subtype: "completed", NumTurns: 1,
		Result: strings.TrimSpace(a.text.String()), RuntimeSessionID: m.sessionID,
	}
	stop := firstString(result, "stopReason")
	if err != nil {
		request.Status, request.Subtype, request.Error = stFailed, "error", dshTurnError(err)
		request.FailureCode = errorCode(err)
	} else {
		switch stop {
		case "end_turn":
		case "cancelled":
			request.Status, request.Subtype = stInterrupted, "interrupted"
		case "max_tokens":
			request.Status, request.Subtype, request.Error = stFailed, "max_tokens", "dsh prompt reached the output token limit"
		case "refusal":
			request.Status, request.Subtype, request.Error = stFailed, "refusal", "dsh prompt refused"
			request.Failure = &RunFailure{Kind: failureRequestRefused, Scope: failureScopeRequest}
		default:
			request.Status, request.Subtype, request.Error = stFailed, "error", fmt.Sprintf("dsh prompt returned unsupported stopReason %q", stop)
			request.FailureCode = stopReasonCode(stop)
		}
	}
	for _, id := range a.toolOrder {
		if a.tools[id] {
			continue
		}
		if request.Status == stSucceeded {
			request.Status, request.Subtype, request.Error = stFailed, "error", "dsh prompt ended with unfinished tool calls"
			request.FailureCode = failureCodeEngineProtocol
		}
		m.emit(turnID, evToolResult, map[string]interface{}{
			"toolUseId": id, "toolCallId": id, "status": "failed", "isError": true,
			"content": "dsh ended before this tool returned a final status; side effects may have occurred",
		})
	}
	m.compaction.clearIfActive()
	if request.Error != "" {
		m.emit(turnID, evError, errorEvent(request.Error, request.FailureCode))
	}
	end := m.context(map[string]interface{}{"subtype": request.Subtype, "numTurns": 1})
	if stop != "" {
		end["stopReason"] = stop
	}
	m.emit(turnID, evTurnEnd, end)
	for _, id := range a.toolOrder {
		m.retired["tool:"+id] = true
	}
	for id := range a.messages {
		m.retired["message:"+id] = true
	}
	m.active = nil
	m.activeTurn.Store("")
	m.settled[turnID] = true
	return request.promptTaken(), true
}
