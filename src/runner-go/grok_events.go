package main

// Grok Build ACP event normalization, compaction wiring, and error classification
// (docs/grok-build-runtime-contract.md).
//
// Maps Grok's newline-delimited JSON-RPC 2.0 notifications (`session/update` and private
// `_x.ai/session_notification`) into Orbit's canonical transcript events:
//   - `agent_thought_chunk` / `agent_message_chunk` -> thinking/text deltas + durable blocks
//   - `tool_call` / `tool_call_update` -> canonical Orbit tool cards (Write, Edit, Read, Bash, ...)
//   - `plan` -> checklist tool card
//   - `_x.ai/session_notification` (`auto_compact_started`, `auto_compact_completed`,
//     `auto_compact_failed`, `auto_compact_cancelled`) -> Orbit's shared acpCompactionTracker
//   - `session/prompt` result `_meta.usage` -> TokenUsage + turn_end context reading
//   - `params._meta.isReplay == true` updates are dropped so `session/load` never duplicates history.

import (
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
)

type grokStretch struct {
	event string // evAssistant or evThinking
	text  strings.Builder
}

type grokTool struct {
	id, kind, title string
	metaTool        map[string]interface{}
	rawInput        map[string]interface{}
	rawOutput       interface{}
	content         []interface{}
	toolNotRun      string
	emitted, done   bool
	refused         bool
	refusal         string // why Orbit refused it without asking anyone (explain); "" for a person's no
	withdrawn       bool
}

type grokTurn struct {
	id            string
	manualCompact bool
	compacted     bool
	compactBefore int
	compactAfter  int
	main          grokStretch
	replies       []string
	tools         map[string]*grokTool
	order         []string
	plans         int
	produced      bool
	contextWindow int
	// carried is what the turn's earlier prompts used: a prompt Grok Build ended because Orbit refused a
	// call is followed, in the same turn, by one that tells the agent why (carry).
	carried      *TokenUsage
	carriedTurns int
}

type grokEventMapper struct {
	mu         sync.Mutex
	sessionID  string
	emitFor    emitTurnFn
	compaction *acpCompactionTracker
	active     *grokTurn
	settled    map[string]bool
	retired    map[string]bool
	title      string
	loading    bool

	onTitle    func(title string)
	onCommands func(names []string)
	onTool     func(turnID, toolID string, open bool)
	onMode     func(modeID string)
}

func newGrokEventMapper(emitFor emitTurnFn, onCompacted func()) *grokEventMapper {
	return &grokEventMapper{
		emitFor:    emitFor,
		compaction: newACPCompactionTracker(providerGrok, onCompacted),
		settled:    map[string]bool{},
		retired:    map[string]bool{},
	}
}

func (m *grokEventMapper) bind(sessionID string) {
	m.mu.Lock()
	m.sessionID = sessionID
	m.mu.Unlock()
}

func (m *grokEventMapper) load(sessionID string) {
	m.mu.Lock()
	m.sessionID, m.loading = sessionID, true
	m.mu.Unlock()
}

func (m *grokEventMapper) loaded() {
	m.mu.Lock()
	m.loading = false
	m.mu.Unlock()
}

func (m *grokEventMapper) begin(turnID string, manualCompact bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	switch {
	case turnID == "":
		return errors.New("grok turn id is empty")
	case m.active != nil:
		return fmt.Errorf("grok turn %s is still active", m.active.id)
	case m.settled[turnID]:
		return fmt.Errorf("grok turn %s has already settled", turnID)
	}
	m.active = &grokTurn{
		id:            turnID,
		manualCompact: manualCompact,
		tools:         map[string]*grokTool{},
	}
	return nil
}

// update handles a standard ACP `session/update` notification.
func (m *grokEventMapper) update(params map[string]interface{}) {
	if mapValue(params["_meta"])["isReplay"] == true {
		return
	}
	update := mapValue(params["update"])
	session := firstString(params, "sessionId")
	kind := firstString(update, "sessionUpdate")

	m.mu.Lock()
	if m.loading {
		m.mu.Unlock()
		return
	}
	own := session == "" || m.sessionID == "" || session == m.sessionID
	if !own {
		m.mu.Unlock()
		return
	}

	switch kind {
	case "session_info_update":
		title := strings.TrimSpace(firstString(update, "title"))
		report := m.onTitle
		if title == "" || title == m.title {
			report = nil
		} else {
			m.title = title
		}
		m.mu.Unlock()
		if report != nil {
			report(title)
		}
		return
	case "available_commands_update":
		var names []string
		rows, _ := update["availableCommands"].([]interface{})
		for _, row := range rows {
			if name := strings.TrimSpace(firstString(mapValue(row), "name")); name != "" {
				names = append(names, name)
			}
		}
		report := m.onCommands
		m.mu.Unlock()
		if report != nil && len(names) > 0 {
			report(names)
		}
		return
	case "current_mode_update":
		report := m.onMode
		m.mu.Unlock()
		if mode := firstString(update, "currentModeId"); report != nil && mode != "" {
			report(mode)
		}
		return
	}

	defer m.mu.Unlock()
	turn := m.active
	if turn == nil {
		return
	}
	switch kind {
	case "agent_message_chunk", "agent_thought_chunk":
		m.chunk(turn, kind, update)
	case "tool_call", "tool_call_update":
		m.tool(turn, update)
	case "plan":
		m.plan(turn, update)
	default:
		logUnhandledStreamKind(providerGrok, kind, "user_message_chunk", "config_option_update", "usage_update")
	}
}

// notification handles Grok's private `_x.ai/session_notification` frames, including compaction
// lifecycle events (`auto_compact_started`, `auto_compact_completed`, failure/cancel).
func (m *grokEventMapper) notification(params map[string]interface{}) {
	if mapValue(params["_meta"])["isReplay"] == true {
		return
	}
	update := mapValue(params["update"])
	if update == nil {
		return
	}
	session := firstString(params, "sessionId")
	kind := firstString(update, "sessionUpdate")

	m.mu.Lock()
	if m.loading {
		m.mu.Unlock()
		return
	}
	if session != "" && m.sessionID != "" && session != m.sessionID {
		m.mu.Unlock()
		return
	}
	turnID := ""
	manual := false
	if m.active != nil {
		turnID = m.active.id
		manual = m.active.manualCompact
		if cw := toInt(update["context_window"]); cw > 0 {
			m.active.contextWindow = cw
		}
		if kind == "auto_compact_completed" {
			m.active.compacted = true
			m.active.compactBefore = toInt(update["tokens_before"])
			m.active.compactAfter = toInt(update["tokens_after"])
		}
	}
	m.mu.Unlock()

	switch kind {
	case "auto_compact_started":
		trigger := "auto"
		if manual {
			trigger = "manual"
		}
		m.compaction.Start(turnID, m.emitFor, acpCompactionStart{
			Trigger:       trigger,
			TokensUsed:    toInt(update["tokens_used"]),
			ContextWindow: toInt(update["context_window"]),
			Percentage:    toInt(update["percentage"]),
			Reason:        firstString(update, "reason"),
			NoEstimate:    asBool(update["no_estimate"]),
		})
	case "auto_compact_completed":
		trigger := ""
		if manual {
			trigger = "manual"
		}
		m.compaction.Complete(turnID, m.emitFor, acpCompactionComplete{
			Trigger:       trigger,
			TokensBefore:  toInt(update["tokens_before"]),
			TokensAfter:   toInt(update["tokens_after"]),
			ContextWindow: toInt(update["context_window"]),
			Percentage:    toInt(update["percentage"]),
			Reason:        firstString(update, "reason"),
			Summary:       firstString(update, "summary_preview", "summary"),
		})
	case "auto_compact_failed", "auto_compact_error":
		m.compaction.Fail(turnID, m.emitFor, firstString(update, "reason", "error", "message"))
	case "auto_compact_cancelled", "auto_compact_canceled":
		m.compaction.Cancel(turnID, m.emitFor, firstString(update, "reason", "message"))
	}
}

func (m *grokEventMapper) chunk(turn *grokTurn, kind string, update map[string]interface{}) {
	content := mapValue(update["content"])
	text := firstString(content, "text")
	if firstString(content, "type") != "text" || text == "" {
		return
	}
	event, delta := evAssistant, evTextDelta
	if kind == "agent_thought_chunk" {
		event, delta = evThinking, evThinkingDelta
	}
	if turn.main.event != event {
		m.flushMain(turn)
		turn.main.event = event
	}
	turn.main.text.WriteString(text)
	m.emitFor(turn.id, delta, map[string]interface{}{"text": text})
}

func (m *grokEventMapper) flushMain(turn *grokTurn) {
	event, text := turn.main.event, strings.TrimSpace(turn.main.text.String())
	turn.main.event = ""
	turn.main.text.Reset()
	if text == "" {
		return
	}
	turn.produced = true
	if event == evAssistant {
		turn.replies = append(turn.replies, text)
	}
	m.emitFor(turn.id, event, map[string]interface{}{"text": text})
}

func (m *grokEventMapper) tool(turn *grokTurn, update map[string]interface{}) {
	id := firstString(update, "toolCallId")
	if id == "" || m.retired[id] {
		return
	}
	tool := turn.tools[id]
	if tool == nil {
		tool = &grokTool{id: id}
		turn.tools[id] = tool
		turn.order = append(turn.order, id)
	}
	if tool.done {
		return
	}
	if title := firstString(update, "title"); title != "" {
		tool.title = title
	}
	if kind := firstString(update, "kind"); kind != "" {
		tool.kind = kind
	}
	if meta := mapValue(mapValue(update["_meta"])["x.ai/tool"]); meta != nil {
		tool.metaTool = meta
	}
	if input := mapValue(update["rawInput"]); input != nil {
		tool.rawInput = input
	}
	if output := update["rawOutput"]; output != nil {
		tool.rawOutput = output
	}
	if content, _ := update["content"].([]interface{}); len(content) > 0 {
		tool.content = content
	}
	if notRun := firstString(update, "toolNotRun"); notRun != "" {
		tool.toolNotRun = notRun
	}
	if notRun := firstString(mapValue(update["_meta"]), "toolNotRun"); notRun != "" {
		tool.toolNotRun = notRun
	}

	status := firstString(update, "status")
	switch status {
	case "in_progress":
		if tool.kind != "edit" || len(tool.rawInput) > 0 {
			m.emitToolUse(turn, tool)
		}
	case "completed", "failed":
		if !tool.withdrawn {
			m.emitToolUse(turn, tool)
			content, isError := grokToolResult(tool, status == "failed")
			m.emitToolResult(turn, tool, content, isError)
		}
	default:
		// Initial tool_call with populated rawInput can open immediately when non-edit.
		if tool.kind != "edit" && len(tool.rawInput) > 0 && status == "pending" {
			m.emitToolUse(turn, tool)
		}
	}
}

func (m *grokEventMapper) emitToolUse(turn *grokTurn, tool *grokTool) {
	if tool.emitted {
		return
	}
	tool.emitted = true
	if m.onTool != nil {
		m.onTool(turn.id, tool.id, true)
	}
	m.flushMain(turn)
	name, input, extra := grokToolCall(tool)
	payload := map[string]interface{}{"id": tool.id, "name": name, "input": input}
	for k, v := range extra {
		payload[k] = v
	}
	m.emitFor(turn.id, evToolUse, payload)
}

func (m *grokEventMapper) emitToolResult(turn *grokTurn, tool *grokTool, content string, isError bool) {
	tool.done = true
	if m.onTool != nil {
		m.onTool(turn.id, tool.id, false)
	}
	m.emitFor(turn.id, evToolResult, map[string]interface{}{
		"toolUseId": tool.id,
		"content":   content,
		"isError":   isError,
	})
}

func (m *grokEventMapper) plan(turn *grokTurn, update map[string]interface{}) {
	rows := planEntries(update)
	if len(rows) == 0 {
		return
	}
	m.flushMain(turn)
	turn.plans++
	id := fmt.Sprintf("grok-plan-%s-%d", turn.id, turn.plans)
	m.emitFor(turn.id, evToolUse, map[string]interface{}{
		"id":    id,
		"name":  "plan",
		"input": map[string]interface{}{"entries": rows},
	})
	m.emitFor(turn.id, evToolResult, map[string]interface{}{
		"toolUseId": id,
		"content":   planChecklist(rows),
		"isError":   false,
	})
}

func (m *grokEventMapper) refuse(turnID, toolUseID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.active != nil && m.active.id == turnID {
		if tool := m.active.tools[toolUseID]; tool != nil {
			tool.refused = true
		}
	}
}

// explain records why Orbit refused the active turn's call toolUseID without asking anyone: its result
// says so in place of Grok Build's "User rejected the execution".
func (m *grokEventMapper) explain(turnID, toolUseID, reason string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.active != nil && m.active.id == turnID {
		if tool := m.active.tools[toolUseID]; tool != nil {
			tool.refusal = reason
		}
	}
}

// carry keeps the usage of one of the turn's prompts that ended without settling it, so the turn's
// settlement counts every prompt it sent.
func (m *grokEventMapper) carry(turnID string, result map[string]interface{}) {
	m.mu.Lock()
	defer m.mu.Unlock()
	turn := m.active
	if turn == nil || turn.id != turnID {
		return
	}
	usage, _, _, numTurns := grokExtractUsage(result)
	turn.carriedTurns += max(numTurns, 1)
	if usage == nil {
		return
	}
	if turn.carried == nil {
		turn.carried = &TokenUsage{}
	}
	turn.carried.InputTokens += usage.InputTokens
	turn.carried.OutputTokens += usage.OutputTokens
	turn.carried.CacheReadInputTokens += usage.CacheReadInputTokens
	turn.carried.CacheCreationInputTokens += usage.CacheCreationInputTokens
}

func (m *grokEventMapper) withdraw(turnID, toolUseID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.active != nil && m.active.id == turnID {
		if tool := m.active.tools[toolUseID]; tool != nil {
			tool.withdrawn = true
		}
	}
}

func (m *grokEventMapper) permissionAsk(toolCall map[string]interface{}) (grokPermissionAsk, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	turn := m.active
	if turn == nil || toolCall == nil {
		return grokPermissionAsk{}, false
	}
	id := firstString(toolCall, "toolCallId")
	card := turn.tools[id]
	tool := card
	if tool == nil {
		tool = &grokTool{
			id:       firstNonEmpty(id, fmt.Sprintf("%s:perm:%d", turn.id, len(turn.order)+1)),
			kind:     firstString(toolCall, "kind"),
			title:    firstString(toolCall, "title"),
			rawInput: mapValue(toolCall["rawInput"]),
			metaTool: mapValue(mapValue(toolCall["_meta"])["x.ai/tool"]),
		}
		if content, _ := toolCall["content"].([]interface{}); len(content) > 0 {
			tool.content = content
		}
	} else {
		// Fill any fields the permission request carries that the earlier tool_call lacked.
		if tool.rawInput == nil {
			tool.rawInput = mapValue(toolCall["rawInput"])
		}
		if tool.metaTool == nil {
			tool.metaTool = mapValue(mapValue(toolCall["_meta"])["x.ai/tool"])
		}
		if tool.title == "" {
			tool.title = firstString(toolCall, "title")
		}
		if tool.kind == "" {
			tool.kind = firstString(toolCall, "kind")
		}
	}
	name, input, _ := grokToolCall(tool)
	if name == "" {
		return grokPermissionAsk{}, false
	}
	return grokPermissionAsk{
		TurnID:    turn.id,
		ToolUseID: tool.id,
		Name:      name,
		Input:     input,
	}, true
}

// settle closes the active turn once, normalizing usage, unfinished tools, active compaction,
// and classified failures.
func (m *grokEventMapper) settle(turnID string, result map[string]interface{}, err error) (TurnCompleteRequest, bool) {
	m.mu.Lock()
	turn := m.active
	if turn == nil || turn.id != turnID {
		m.mu.Unlock()
		return TurnCompleteRequest{}, false
	}
	m.flushMain(turn)

	stop := firstString(result, "stopReason")
	usage, contextTokens, modelID, numTurns := grokExtractUsage(result)
	if numTurns <= 0 {
		numTurns = 1
	}
	numTurns += turn.carriedTurns
	if carried := turn.carried; carried != nil {
		if usage == nil {
			usage = &TokenUsage{}
		}
		usage.InputTokens += carried.InputTokens
		usage.OutputTokens += carried.OutputTokens
		usage.CacheReadInputTokens += carried.CacheReadInputTokens
		usage.CacheCreationInputTokens += carried.CacheCreationInputTokens
	}

	request := TurnCompleteRequest{
		TurnID:           turnID,
		Status:           stSucceeded,
		Subtype:          "completed",
		NumTurns:         numTurns,
		Result:           strings.Join(turn.replies, "\n\n"),
		RuntimeSessionID: m.sessionID,
		Usage:            usage,
	}
	if usage == nil {
		request.UsageUnknown = true
	}

	switch {
	case err != nil:
		classified := classifyGrokError(err)
		request.Status, request.Subtype = stFailed, "error"
		request.Error = classified.Text
		if request.Error == "" {
			request.Error = err.Error()
		}
		request.Failure = classified.wire()
		request.FailureCode = errorCode(err)
	case stop == "end_turn" || stop == "max_tokens":
		// Completed normally.
	case stop == "cancelled":
		request.Status, request.Subtype = stInterrupted, "interrupted"
	default:
		request.Status, request.Subtype = stFailed, "error"
		request.Error = fmt.Sprintf("Grok Build ended the turn with an unknown stop reason: %q", stop)
		request.FailureCode = stopReasonCode(stop)
	}

	// Grok Build completes manual `/compact` turns with `_x.ai/session_notification` frames and
	// `stopReason: "end_turn"` without emitting `agent_message_chunk`. Emit a concise durable
	// assistant confirmation so Orbit's control plane settles the turn as ANSWERED (ANSWERS_USER_TURN)
	// instead of requeuing it as unanswered.
	if turn.manualCompact && request.Status == stSucceeded && len(turn.replies) == 0 {
		summary := "Conversation compacted."
		if turn.compacted && turn.compactBefore > 0 && turn.compactAfter > 0 {
			summary = fmt.Sprintf("Conversation compacted (%d -> %d tokens).", turn.compactBefore, turn.compactAfter)
		}
		turn.produced = true
		turn.replies = append(turn.replies, summary)
		request.Result = summary
		m.emitFor(turnID, evAssistant, map[string]interface{}{"text": summary})
	}

	// If compaction was still active when the turn ended, cancel it so enginePhase clears cleanly.
	if m.compaction.Active() {
		reason := request.Error
		if reason == "" && request.Status == stInterrupted {
			reason = "turn interrupted during compaction"
		}
		m.compaction.Cancel(turnID, m.emitFor, reason)
	}

	for _, id := range turn.order {
		tool := turn.tools[id]
		if !tool.done {
			content, isError := grokUnfinishedTool(request.Status), true
			switch {
			case tool.refusal != "":
				content, isError = tool.refusal, true
			case tool.refused:
				content, isError = "Not run: the tool call was rejected.", true
			case tool.withdrawn:
				content = grokWithdrawnTool(request.Status)
			}
			m.emitToolUse(turn, tool)
			m.emitToolResult(turn, tool, content, isError)
		}
		m.retired[id] = true
	}

	if request.Status == stFailed {
		request.Admission = turnAdmission(turn.produced || len(turn.order) > 0 || turn.plans > 0, usage, 0)
	}
	if request.Error != "" {
		m.emitFor(turnID, evError, errorEvent(request.Error, request.FailureCode))
	}

	end := map[string]interface{}{"subtype": request.Subtype, "numTurns": numTurns}
	if stop != "" && err == nil {
		end["stopReason"] = stop
	}
	if usage != nil {
		end["usage"] = usage
	}
	if contextTokens > 0 {
		end["contextTokens"] = contextTokens
		if cw := firstPositive(turn.contextWindow, modelContextWindow(providerGrok, modelID)); cw > 0 {
			end["contextWindow"] = cw
		}
	}
	m.emitFor(turnID, evTurnEnd, end)

	m.active = nil
	m.settled[turnID] = true
	m.mu.Unlock()
	return request.promptTaken(), true
}

func (m *grokEventMapper) abandon(turnID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	turn := m.active
	if turn == nil || turn.id != turnID {
		return
	}
	for _, id := range turn.order {
		m.retired[id] = true
	}
	m.active = nil
	m.settled[turnID] = true
}

func grokUnfinishedTool(status string) string {
	if status == stInterrupted {
		return "Interrupted: the turn was stopped before this tool finished; it may have run in part."
	}
	return "Grok Build ended the turn before this tool reported a result; it may have run."
}

func grokWithdrawnTool(status string) string {
	if status == stInterrupted {
		return "Not run: the turn was stopped before this tool call was approved."
	}
	return "Not run: the turn ended before this tool call was approved."
}

func firstPositive(values ...int) int {
	for _, v := range values {
		if v > 0 {
			return v
		}
	}
	return 0
}

// grokExtractUsage reads token counts from a Grok `session/prompt` result's `_meta.usage` or `_meta`.
func grokExtractUsage(result map[string]interface{}) (usage *TokenUsage, contextTokens int, modelID string, numTurns int) {
	meta := mapValue(result["_meta"])
	if meta == nil {
		return nil, 0, "", 0
	}
	modelID = firstString(meta, "modelId")
	u := mapValue(meta["usage"])
	src := u
	if src == nil {
		src = meta
	}
	in := toInt(src["inputTokens"])
	out := toInt(src["outputTokens"])
	cacheRead := toInt(src["cachedReadTokens"])
	cacheCreate := toInt(src["cacheCreationTokens"])
	numTurns = toInt(src["numTurns"])
	if in == 0 && out == 0 && cacheRead == 0 && cacheCreate == 0 && toInt(meta["totalTokens"]) == 0 {
		return nil, 0, modelID, numTurns
	}
	usage = &TokenUsage{
		InputTokens:              in,
		OutputTokens:             out,
		CacheReadInputTokens:     cacheRead,
		CacheCreationInputTokens: cacheCreate,
	}
	contextTokens = in + cacheRead + cacheCreate
	return usage, contextTokens, modelID, numTurns
}

// grokToolCall normalizes a Grok ACP tool call into Orbit's canonical tool name and input shape.
func grokToolCall(tool *grokTool) (string, interface{}, map[string]interface{}) {
	in := tool.rawInput
	meta := tool.metaTool

	// Check MCP tools from x.ai/tool metadata or rawInput.
	if ns := firstString(meta, "namespace"); ns != "" && ns != "grok_build" {
		toolName := firstNonEmpty(firstString(meta, "name"), firstString(in, "toolName"), strings.TrimSpace(tool.title))
		if toolName != "" {
			args := mapValue(meta["input"])
			if args == nil {
				args = in
			}
			if args == nil {
				args = map[string]interface{}{}
			}
			return "mcp__" + ns + "__" + toolName, args, map[string]interface{}{"mcpServer": ns, "mcpTool": toolName}
		}
	}
	if server, name := firstString(in, "server"), firstString(in, "tool"); server != "" && name != "" {
		args := in["arguments"]
		if args == nil {
			args = map[string]interface{}{}
		}
		return "mcp__" + server + "__" + name, args, map[string]interface{}{"mcpServer": server, "mcpTool": name}
	}

	variant := firstNonEmpty(firstString(in, "variant"), firstString(meta, "label"), firstString(meta, "name"))
	switch strings.ToLower(variant) {
	case "write", "write_file", "create_file":
		path := firstNonEmpty(firstString(in, "file_path"), firstString(in, "path"), firstString(mapValue(meta["input"]), "path"))
		out := map[string]interface{}{"file_path": path}
		if content, ok := in["content"].(string); ok {
			out["content"] = content
		}
		return "Write", out, nil
	case "edit", "edit_file", "str_replace", "patch":
		name, out := grokEditCall(tool)
		return name, out, nil
	case "read", "read_file", "view":
		path := firstNonEmpty(firstString(in, "file_path"), firstString(in, "path"), firstString(mapValue(meta["input"]), "path"))
		return "Read", map[string]interface{}{"file_path": path}, nil
	case "bash", "shell", "execute", "run_command":
		cmd := firstNonEmpty(firstString(in, "command"), firstString(mapValue(meta["input"]), "command"))
		return "Bash", map[string]interface{}{"command": cmd}, nil
	case "todowrite", "todo_write":
		return "TodoWrite", map[string]interface{}{"todos": in["todos"]}, nil
	case "webfetch", "web_fetch", "fetch":
		url := firstNonEmpty(firstString(in, "url"), firstString(mapValue(meta["input"]), "url"))
		return "WebFetch", map[string]interface{}{"url": url}, nil
	case "websearch", "web_search", "search":
		query := firstNonEmpty(firstString(in, "query"), firstString(mapValue(meta["input"]), "query"))
		return "WebSearch", map[string]interface{}{"query": query}, nil
	}

	switch tool.kind {
	case "edit":
		name, out := grokEditCall(tool)
		return name, out, nil
	case "read":
		path := firstNonEmpty(firstString(in, "file_path"), firstString(in, "path"), firstString(mapValue(meta["input"]), "path"))
		return "Read", map[string]interface{}{"file_path": path}, nil
	case "execute":
		cmd := firstNonEmpty(firstString(in, "command"), firstString(mapValue(meta["input"]), "command"))
		return "Bash", map[string]interface{}{"command": cmd}, nil
	case "fetch":
		url := firstNonEmpty(firstString(in, "url"), firstString(mapValue(meta["input"]), "url"))
		return "WebFetch", map[string]interface{}{"url": url}, nil
	}

	name := firstNonEmpty(strings.TrimSpace(tool.title), variant, tool.kind, "tool")
	if in == nil {
		return name, map[string]interface{}{}, nil
	}
	return name, in, nil
}

func grokEditCall(tool *grokTool) (string, map[string]interface{}) {
	in := tool.rawInput
	path := firstNonEmpty(firstString(in, "file_path"), firstString(in, "path"), firstString(mapValue(tool.metaTool["input"]), "path"))
	for _, block := range tool.content {
		diff := mapValue(block)
		if firstString(diff, "type") != "diff" {
			continue
		}
		path = firstNonEmpty(firstString(diff, "path"), path)
		oldText, newText := asString(diff["oldText"]), asString(diff["newText"])
		if diff["oldText"] == nil || oldText == "" {
			return "Write", map[string]interface{}{"file_path": path, "content": newText}
		}
		return "Edit", map[string]interface{}{"file_path": path, "old_string": oldText, "new_string": newText}
	}
	if content, ok := in["content"].(string); ok {
		return "Write", map[string]interface{}{"file_path": path, "content": content}
	}
	out := map[string]interface{}{"file_path": path}
	if oldStr, ok := in["old_string"].(string); ok {
		out["old_string"] = oldStr
	}
	if newStr, ok := in["new_string"].(string); ok {
		out["new_string"] = newStr
	}
	return "Edit", out
}

func grokToolResult(tool *grokTool, statusFailed bool) (string, bool) {
	if tool.refusal != "" {
		return tool.refusal, true
	}
	if tool.refused || tool.toolNotRun == "cancelled" || tool.toolNotRun == "rejected" {
		return "Not run: the tool call was rejected.", true
	}
	out := mapValue(tool.rawOutput)
	if out["rejected"] == true {
		return "Not run: the tool call was rejected.", true
	}
	if failure := out["error"]; failure != nil && failure != false {
		if text := asString(failure); text != "" {
			return text, true
		}
		if text := firstString(mapValue(failure), "message"); text != "" {
			return text, true
		}
		wire, _ := json.Marshal(failure)
		return string(wire), true
	}
	if _, ok := out["exitCode"]; ok {
		var lines []string
		for _, stream := range []string{"stdout", "stderr"} {
			if text := strings.TrimRight(firstString(out, stream), "\n"); text != "" {
				lines = append(lines, text)
			}
		}
		code := toInt(out["exitCode"])
		if code != 0 {
			lines = append(lines, fmt.Sprintf("Exit code %d", code))
		}
		return strings.Join(lines, "\n"), statusFailed || code != 0
	}
	if text, ok := out["content"].(string); ok {
		return text, statusFailed
	}
	var texts []string
	for _, block := range tool.content {
		if text := kimiContentText(mapValue(block)["content"]); text != "" {
			texts = append(texts, text)
		}
	}
	if len(texts) > 0 {
		return strings.Join(texts, "\n"), statusFailed
	}
	if text, ok := tool.rawOutput.(string); ok {
		return text, statusFailed
	}
	if tool.rawOutput != nil {
		if wire, err := json.Marshal(tool.rawOutput); err == nil {
			return string(wire), statusFailed
		}
	}
	if statusFailed {
		return "The tool call failed.", true
	}
	return "", false
}

// grokFailureRules maps Grok Build's P0-measured JSON-RPC/HTTP error codes and messages to Orbit's
// structured RunFailure kinds (engine_failure.go).
var grokFailureRules = []failureRule{
	{Code: "-32000", Kind: failureCredentialRefused, Text: func(said string) string {
		return "Failed to authenticate: Grok Build requires sign-in (" + said + "). Sign in with `grok login --device-auth` or configure an xAI API key."
	}},
	{Code: "http_401", Kind: failureCredentialRefused, Text: func(said string) string {
		return "Failed to authenticate: Grok Build rejected the credential (" + firstLine(said) + "). Check your xAI API key or Grok sign-in."
	}},
	{Code: "http_403", Kind: failureAccessDenied, Text: func(said string) string {
		return "Grok Build access denied: " + firstLine(said)
	}},
	{Code: "-32003", Kind: failureUsageLimit, Text: func(said string) string {
		return "Grok Build rate limited this request: " + firstLine(said)
	}},
	{Code: "http_429", Kind: failureUsageLimit, Text: func(said string) string {
		return "Grok Build rate limited this request: " + firstLine(said)
	}},
	{Code: "http_404", Kind: failureRequestRefused, Scope: failureScopeModel, Text: func(said string) string {
		return "Grok Build endpoint or model was not found (404): " + firstLine(said)
	}},
	{Prefix: "Cannot use this model:", Kind: failureRequestRefused, Scope: failureScopeModel, Text: func(said string) string {
		return "Grok Build does not offer the requested model: " + firstLine(said)
	}},
	{Code: "http_5xx", Kind: failureCapacity, Text: func(said string) string {
		return "Grok Build upstream service error: " + firstLine(said)
	}},
}

// grokErrorCodeKey normalizes a Grok JSON-RPC error code and optional upstream HTTP status into the
// rule key matched by grokFailureRules.
func grokErrorCodeKey(rpcCode, httpStatus int) string {
	switch {
	case rpcCode == -32000:
		return "-32000"
	case rpcCode == -32003:
		return "-32003"
	case httpStatus == 401:
		return "http_401"
	case httpStatus == 403:
		return "http_403"
	case httpStatus == 404:
		return "http_404"
	case httpStatus == 429:
		return "http_429"
	case httpStatus >= 500 && httpStatus < 600:
		return "http_5xx"
	}
	if rpcCode != 0 {
		return strconv.Itoa(rpcCode)
	}
	return ""
}

func classifyGrokError(err error) engineFailure {
	if err == nil {
		return engineFailure{}
	}
	var rpcErr *grokCallError
	if errors.As(err, &rpcErr) {
		said := firstNonEmpty(rpcErr.detail, rpcErr.text)
		codeKey := grokErrorCodeKey(rpcErr.code, rpcErr.httpStatus)
		return matchFailure(grokFailureRules, said, codeKey)
	}
	return matchFailure(grokFailureRules, err.Error(), "")
}
