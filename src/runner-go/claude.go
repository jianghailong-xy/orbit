package main

import (
	"context"
	"strings"
)

// ExecResult is the normalized outcome of one Claude Code run.
type ExecResult struct {
	Status          string
	Result          string
	Subtype         string
	LocalCommand    string
	ErrorMsg        string
	ClaudeSessionID string
	NumTurns        int
	DurationMs      int
	CostUsd         float64
	Usage           *TokenUsage
	ModelUsage      map[string]interface{}
	// Failure and Admission are what a SubAgent child failed with, as its engine's adapter classified it, and
	// whether it produced anything first (engine_failure.go): carried on the fallback ask. Nil when not known.
	Failure   *RunFailure
	Admission *bool
}

type emitFn func(eventType string, payload map[string]interface{})

// emitTurnFn files an event against a named conversation turn rather than the session's
// current attribution. See the emitFor closure in session.go for the one case that needs it.
type emitTurnFn func(turnID, eventType string, payload map[string]interface{})

func handleMessage(msg map[string]interface{}, emit emitFn, bg *bgTailer) {
	// A sub-agent's messages (spawned by the Task tool) carry the spawning Task's
	// tool_use id here; stamp it onto every event so the UI can nest the sub-agent's
	// transcript under that call. "" for the top-level agent.
	parentID, _ := msg["parent_tool_use_id"].(string)
	withParent := func(p map[string]interface{}) map[string]interface{} {
		if parentID != "" {
			p["parentToolUseId"] = parentID
		}
		return p
	}
	switch msg["type"] {
	case "system":
		// The init handshake carries the CLI's own slash registry — built-in skills, plugin
		// skills and namespaced commands the .claude/ scan can't see. Learn it so the
		// composer stops rejecting them (see slash_registry.go).
		if msg["subtype"] == "init" {
			slashReg.learn(stringsFromJSON(msg["slash_commands"]), stringsFromJSON(msg["skills"]))
			if bg != nil {
				bg.noteEngineSession(asString(msg["session_id"]))
			}
		}
		// A background agent or workflow reporting how far it has got: relayed live on its own
		// event rather than as a bare system ping (claude_task_progress.go).
		if p := taskProgressPayload(msg); p != nil {
			if bg != nil {
				p = bg.noteTaskProgress(p)
			}
			emit(evTaskProgress, p)
			break
		}
		sys := map[string]interface{}{
			"subtype":   msg["subtype"],
			"model":     msg["model"],
			"sessionId": msg["session_id"],
		}
		// A compaction boundary is the one system message carrying something worth storing: it
		// marks where Claude dropped history, which a transcript rebuild has to replay around
		// (transcript_rebuild.go). The wire spells these snake_case; the on-disk transcript
		// spells the same fields camelCase, and the rest of Orbit is camelCase, so normalize here.
		if md := msg["compact_metadata"]; md != nil {
			sys["compactMetadata"] = md
		}
		// What the engine is doing in a stretch where it produces nothing else. Carried on the
		// same event because it IS the same frame; see claudeEnginePhase for why only one phase
		// is named. A named phase also lifts the event out of the control plane's system-noise
		// filter, which drops anything holding nothing but subtype/model/sessionId.
		if phase := claudeEnginePhase(msg); phase != "" {
			sys["enginePhase"] = phase
		}
		emit(evSystem, sys)
	case "assistant":
		message, _ := msg["message"].(map[string]interface{})
		content, _ := message["content"].([]interface{})
		for _, c := range content {
			block, _ := c.(map[string]interface{})
			switch block["type"] {
			case "text":
				emit(evAssistant, withParent(map[string]interface{}{"text": block["text"]}))
			case "thinking":
				emit(evThinking, withParent(map[string]interface{}{"text": block["thinking"]}))
			case "redacted_thinking":
				// Encrypted reasoning (block["data"]) the user can't read — surface a
				// placeholder so the block isn't silently missing, like Claude Code Web.
				emit(evThinking, withParent(map[string]interface{}{"text": "[redacted thinking]", "redacted": true}))
			case "tool_use":
				if bg != nil {
					bg.noteToolUse(asString(block["id"]), asString(block["name"]), block["input"])
				}
				emit(evToolUse, withParent(map[string]interface{}{
					"id": block["id"], "name": block["name"], "input": block["input"],
				}))
			}
		}
	case "user":
		// Tool results arrive as user-role messages (the Anthropic SSE protocol puts
		// tool_result blocks in a `user` message, not an assistant one). Emit only
		// those: the user's own typed turns are emitted from the inbox and echoed back
		// here by --replay-user-messages, so re-emitting their text would double them.
		message, _ := msg["message"].(map[string]interface{})
		// A background-task lifecycle notification arrives as a user message whose content is
		// a plain "<task-notification>…</task-notification>" string (not tool_result blocks) —
		// turn it into a durable background_task event and stop that task's output tail.
		if s, ok := message["content"].(string); ok {
			if bgTaskFromNotification(s, emit, bg) {
				break
			}
			// Claude's own compaction summary arrives the same way — a synthetic user message
			// holding a plain string. It is the only record of what the dropped history said, so
			// store it: a later rebuild replays this instead of paying to summarize that history
			// again. Filed as a system event rather than a new event type because no client
			// renders it and unknown system subtypes are already ignored everywhere.
			if isCompactSummaryMessage(msg, s) {
				emit(evSystem, map[string]interface{}{"subtype": "compact_summary", "text": s})
				break
			}
		}
		content, _ := message["content"].([]interface{})
		for _, c := range content {
			block, _ := c.(map[string]interface{})
			if block["type"] == "tool_result" {
				emit(evToolResult, withParent(map[string]interface{}{
					"toolUseId": block["tool_use_id"],
					"content":   block["content"],
					"isError":   block["is_error"],
				}))
				// A Bash(run_in_background) result confirms "running in background with ID…"
				// and the output file path — start tailing it for live output.
				if bg != nil {
					if cs, ok := block["content"].(string); ok {
						bg.onToolResult(asString(block["tool_use_id"]), cs)
					}
					// A background Agent's async ack: remember which call launched that agentId,
					// so its notifications can be reported under it whatever call they name.
					if parentID == "" {
						bg.noteAgentLaunch(asString(block["tool_use_id"]), block["content"])
					}
				}
			}
		}
	case "stream_event":
		// Partial-message deltas (--include-partial-messages) drive live typing. Only
		// the text/thinking deltas are surfaced as streaming animation; the durable
		// assistant/thinking events carry the authoritative full text.
		event, _ := msg["event"].(map[string]interface{})
		delta, _ := event["delta"].(map[string]interface{})
		switch delta["type"] {
		case "text_delta":
			emit(evTextDelta, map[string]interface{}{"text": delta["text"]})
		case "thinking_delta":
			emit(evThinkingDelta, map[string]interface{}{"text": delta["thinking"]})
		}
	}
}

// Engine phases Orbit names. Deliberately its own small vocabulary rather than the CLI's: the
// clients read this, and passing a provider's internal spinner states straight through would make
// every one of them a compatibility surface.
const (
	enginePhaseCompacting = "compacting"
	enginePhaseNone       = "none"
)

// claudeEnginePhase reads the engine-phase ping the CLI emits as a `system`/`status` frame and
// returns the phase Orbit names for it, or "" for the ones it does not name.
//
// Most phases — `requesting`, `responding` — fire on every turn and say nothing the transcript is
// not about to say anyway, so they stay unnamed and their bare three-key event keeps being
// filtered as noise. Compaction is the one that has to cross: when a conversation no longer fits,
// the CLI summarizes it BEFORE reading the message it was sent, and for those minutes it emits
// nothing else at all. That silence is the whole window the clients had to describe blind, and
// what they used to say about it was that a workspace was being checked out.
//
// The frame that ENDS a compaction reports `status: null` and carries the outcome, so it is
// matched on `compact_result` rather than on a phase name. The outcome itself is not forwarded —
// only that the phase is over. A compaction that ends by succeeding is followed immediately by
// real engine output, which ends the starting state on its own; this exists for the one that
// ends without any.
func claudeEnginePhase(msg map[string]interface{}) string {
	if msg["subtype"] != "status" {
		return ""
	}
	if _, ended := msg["compact_result"]; ended {
		return enginePhaseNone
	}
	if status, _ := msg["status"].(string); status == enginePhaseCompacting {
		return enginePhaseCompacting
	}
	return ""
}

// compactSummaryMarker opens the summary Claude writes after compacting a conversation.
const compactSummaryMarker = "This session is being continued from a previous conversation"

// isCompactSummaryMessage reports whether a string-content user message is Claude's post-compaction
// summary rather than a replayed user turn. `isSynthetic` alone would trust a flag we don't own for
// a message that silently changes what the agent remembers; the marker alone would misread a user
// who pastes that sentence. Both together is the conservative reading.
func isCompactSummaryMessage(msg map[string]interface{}, content string) bool {
	synthetic, _ := msg["isSynthetic"].(bool)
	return synthetic && strings.HasPrefix(strings.TrimSpace(content), compactSummaryMarker)
}

// isAPIError reports whether a result/assistant text carries a Claude Code API error
// (e.g. content filtering, a 4xx/5xx). Such errors come back as an assistant text block
// plus a `result` with subtype "success" and no `is_error`, so they slip past the
// is_error/subtype check in resultFrom. We key on the stable "API Error" prefix Claude
// Code uses. Heuristic; keep in sync with isApiErrorText in @orbit/shared.
func isAPIError(s string) bool {
	return strings.HasPrefix(strings.TrimSpace(s), "API Error")
}

// isResumeCarrierResult reports whether a `result` closes a turn claude invented for itself
// rather than one Orbit fed it.
//
// A `--resume` with a queued `<task-notification>` to hand over — a background shell that was
// still running when the previous process died — wraps it in a synthetic carrier turn of its
// own: the meta prompt "Continue from where you left off." answered locally with "No response
// requested." That turn ends with a `result` like any other, but no fed message asked for it,
// so completing a turn on it retires the message the user has just sent before the model has
// even read it (and puts every later result one turn out of step).
//
// The carrier is the one result that produced nothing at all: no API round trip (numTurns 0)
// and not a word on the wire. A slash command claude resolves client-side (`/help`) is also
// numTurns 0, but it streams its answer as assistant text and repeats it in `result`, and it
// IS a real turn that must be acked — hence both text checks. A `/compact` looks the same on
// the result (numTurns 0, empty result, nothing streamed: its "Compacted" comes back as a
// <local-command-stdout> user message), so a compaction boundary since the last result rules
// the carrier out too; dropping it left the session RUNNING with its turn never completed.
// Errors are excluded outright: a failed turn reports no work either, and must still reach
// the control plane.
func isResumeCarrierResult(r ExecResult, streamedText string, compacted bool) bool {
	return r.Subtype == "success" && r.Status == stSucceeded &&
		r.NumTurns == 0 && r.Result == "" && r.LocalCommand == "" && streamedText == "" && !compacted
}

// connectionFailureMarkers mirrors CONNECTION_FAILURE_MARKERS in @orbit/shared: every marker of a
// group must appear for the text to be the connection's failure rather than the credential's.
var connectionFailureMarkers = [][]string{
	{"attention required", "cloudflare"}, // Cloudflare's block page in front of the API
	{"econnreset"},                       // the socket dropped mid-request
	{"read: connection timed out"},       // a provider's gateway timed out on its upstream (DashScope 406)
}

// isConnectionFailure reports whether a runtime's text carries a failure of the connection to the
// API — Cloudflare's block page at the edge, or a socket the request died on ("Failed to
// authenticate. API Error: 403 Attention Required! | Cloudflare", "Failed to authenticate. API
// Error: 403 ECONNRESET: The socket connection was closed unexpectedly. …"). Claude Code wraps both
// in "Failed to authenticate", so without this the failure reads as a sign-in and the control plane
// moves the session off an account whose credentials are intact (2026-11-13: two dozen sessions on
// three machines inside one 4.5-minute window, all signed in). The connection clears on its own, so
// the turn still fails here but is retried rather than handed to a human as a sign-in. Anchored at
// the start of the text, like the other classifications: a reply that merely quotes one is an
// ordinary reply. Heuristic; keep in sync with isConnectionFailureText in @orbit/shared.
func isConnectionFailure(s string) bool {
	low := strings.ToLower(strings.TrimSpace(s))
	// The runtime's wrapper, or the raw line when nothing wrapped it.
	if !strings.HasPrefix(low, "failed to authenticate") && !strings.HasPrefix(low, "api error") {
		return false
	}
	for _, markers := range connectionFailureMarkers {
		all := true
		for _, marker := range markers {
			if !strings.Contains(low, marker) {
				all = false
				break
			}
		}
		if all {
			return true
		}
	}
	return false
}

// isAuthError reports whether a result/assistant text carries a sign-in failure — this
// machine's stored credentials being gone, expired or rejected ("Failed to authenticate:
// OAuth session expired and could not be refreshed"). It arrives the same way an API error
// does (assistant text + a "success" result), so it needs the same rescue from resultFrom;
// it's split out because the control plane renders it as sign-in guidance rather than a bare
// error. A failure of the connection carries the same prefix and is not one: isConnectionFailure
// excludes it. Heuristic; keep in sync with isAuthErrorText in @orbit/shared.
func isAuthError(s string) bool {
	if isConnectionFailure(s) {
		return false
	}
	return strings.HasPrefix(strings.TrimSpace(s), "Failed to authenticate")
}

// claudeFailureRules is Claude Code's table (§5.3), first match wins; each row's recorded sample is in
// claude_failure_test.go. Most rows keep the reply as it is; "Not logged in" prefixes "Failed to authenticate: "
// so older servers and clients still read it as a sign-in failure.
//   - a spent window opens with "You've hit your … limit" (USAGE_LIMIT_ERROR_MARKERS);
//   - "Failed to authenticate" wraps a refused credential, and also a failure of the connection — Cloudflare's
//     block page, a dropped socket — which says nothing of the account (isConnectionFailure): those two come
//     first, and claudeTurnFailureOf keeps the carve-out whatever the table says.
//
// Not mapped: an overloaded API error (no sample of Claude Code's own words for one is recorded here; the
// shapes in the repository are a fake model's).
var claudeFailureRules = []failureRule{
	{Prefix: "You've hit your session limit", Kind: failureUsageLimit},
	{Prefix: "You've hit your 5-hour limit", Kind: failureUsageLimit},
	{Prefix: "You've hit your weekly limit", Kind: failureUsageLimit},
	// One model's own allowance ("You've hit your Fable limit · resets Dec 9, 6am (…)"): the name is the model's, so the
	// rule keys on the limit and its reset (events.ts 'limit · resets').
	{Prefix: "You've hit your Fable limit", Kind: failureUsageLimit, Scope: failureScopeModel},
	// Any other model's own allowance ("You've hit your Opus 5.5 limit · resets …"): the same, scoped to its model.
	{Prefix: "You've hit your ", AndContains: " limit · resets", Kind: failureUsageLimit, Scope: failureScopeModel},
	// Anthropic put the account on hold: signed in, and refused until a person settles it with Anthropic.
	{Prefix: "Your account is on hold", Kind: failureAccountAction},
	{Prefix: "Failed to authenticate", AndContains: "ECONNRESET", Kind: failureTransport},
	{Prefix: "Failed to authenticate", AndContains: "Attention Required! | Cloudflare", Kind: failureTransport},
	// A gateway that answers an unpaid account with 401, so Claude Code words it as a sign-in: the key is good and the
	// account has to be paid. Worded without "Failed to authenticate", which a server that reads only the text takes
	// for a sign-in failure.
	{Prefix: "Failed to authenticate", AndContains: "account overdue bills", Kind: failureAccountAction, Text: func(string) string {
		return "The gateway refused this request because its account is overdue. Pay the account's outstanding bill with the gateway, then try again."
	}},
	{Prefix: "Failed to authenticate", Kind: failureCredentialRefused},
	// Claude Code's signed-out reply ("Not logged in · Please run /login"): classified directly so account health
	// blocks the signed-out login without relying on legacy text fallback, and worded with the "Failed to
	// authenticate" prefix so older servers and clients still show the sign-in prompt.
	{Prefix: "Not logged in", Kind: failureCredentialRefused, Text: func(said string) string {
		return "Failed to authenticate: " + said
	}},
}

// claudeTurnFailureOf is what a failed Claude turn failed with: the first of texts (its result, its last reply)
// that claudeFailureRules classifies; unclassified when none is. A text isConnectionFailure reads as the
// connection's is never a refused credential.
func claudeTurnFailureOf(texts ...string) engineFailure {
	for _, text := range texts {
		failure := matchFailure(claudeFailureRules, text, "")
		if failure.Kind == failureCredentialRefused && isConnectionFailure(failure.Said) {
			failure.Kind = failureTransport
		}
		if failure.Kind != "" {
			return failure
		}
	}
	return engineFailure{}
}

// claudeTurnError is what a failed Claude turn failed with, for /turn-complete's `error`. Claude reports an API
// error, an expired sign-in or a dropped connection as the turn's reply, so that reply is sent as the error
// explicitly instead of being left for the control plane to take from `result`, which for every other engine is the
// agent's last reply. failure is the turn's classification and result its result frame.
func claudeTurnError(failure engineFailure, result ExecResult, lastAssistantText string) string {
	if failure.Text != "" {
		return failure.Text
	}
	for _, text := range []string{result.Result, lastAssistantText} {
		if isAPIError(text) || isAuthError(text) || isConnectionFailure(text) {
			return strings.TrimSpace(text)
		}
	}
	// A result frame marked as an error: its own words, else the subtype it ended with, never the agent's last reply.
	if text := strings.TrimSpace(result.Result); text != "" {
		return text
	}
	return "Claude Code ended the turn with " + firstNonEmpty(result.Subtype, "an error")
}

// asAuthError puts a rejected-credentials error into the shape the clients recognise.
//
// Claude Code says "Failed to authenticate" itself; codex reports the same condition as a
// bare transport failure from its own API call ("unexpected status 401 Unauthorized: Missing
// bearer or basic authentication in header"), which renders as one red line about a network
// hiccup and offers the user nothing. Prefixing it earns the sign-in card, and the original
// text is kept — which credential was rejected is the useful part, and the card picks the
// remedy from the session's provider (this machine's login, or an API key in Providers).
//
// Deliberately narrow: this runs only on the engine's own protocol errors, never on tool
// output, so a 401 here is always the engine's credentials being refused.
func asAuthError(msg string) string {
	if isAuthError(msg) {
		return msg
	}
	low := strings.ToLower(msg)
	if !strings.Contains(low, "401") && !strings.Contains(low, "missing bearer") {
		return msg
	}
	if !strings.Contains(low, "unauthorized") && !strings.Contains(low, "missing bearer") {
		return msg
	}
	return "Failed to authenticate: " + msg
}

// contextTokensFromAssistant returns the context-window occupancy after a *top-level*
// assistant message: the tokens sent to produce it (fresh input + cache reads + cache
// writes) plus the tokens it generated — the same figure Claude Code's own context
// gauge shows. Sub-agent messages (a Task tool's own thread, `parent_tool_use_id` set)
// run in a separate context, so they're ignored. Returns 0 when the message isn't a
// top-level assistant turn or carries no usage.
//
// Deliberately NOT the turn's trailing result.usage: that SUMS usage across every step
// of the turn, so cache_read alone dwarfs the real window. The latest assistant
// message's own usage is the actual current occupancy. (Claude's input_tokens excludes
// cached tokens — cache_read/creation are counted separately — so all four add up.)
func contextTokensFromAssistant(msg map[string]interface{}) int {
	if p, _ := msg["parent_tool_use_id"].(string); p != "" {
		return 0
	}
	message, _ := msg["message"].(map[string]interface{})
	u, ok := message["usage"].(map[string]interface{})
	if !ok {
		return 0
	}
	return toInt(u["input_tokens"]) + toInt(u["cache_read_input_tokens"]) +
		toInt(u["cache_creation_input_tokens"]) + toInt(u["output_tokens"])
}

// assistantText concatenates the text blocks of an `assistant` stream-json message.
func assistantText(msg map[string]interface{}) string {
	message, _ := msg["message"].(map[string]interface{})
	content, _ := message["content"].([]interface{})
	var b strings.Builder
	for _, c := range content {
		block, _ := c.(map[string]interface{})
		if block["type"] == "text" {
			if t, ok := block["text"].(string); ok {
				b.WriteString(t)
			}
		}
	}
	return b.String()
}

// claudeTurnOutput is what a Claude turn put out before its result, for §5.2's admission: how many replies
// carried text, the last of them, and whether any carried anything else (a tool call, thinking).
type claudeTurnOutput struct {
	texts int
	last  string
	other bool
}

// observe counts one stream message of the turn; only assistant messages put anything out.
func (o *claudeTurnOutput) observe(msg map[string]interface{}) {
	if msg["type"] != "assistant" {
		return
	}
	message, _ := msg["message"].(map[string]interface{})
	content, _ := message["content"].([]interface{})
	for _, c := range content {
		if block, _ := c.(map[string]interface{}); block["type"] != "text" {
			o.other = true
		}
	}
	if text := strings.TrimSpace(assistantText(msg)); text != "" {
		o.texts++
		o.last = text
	}
}

// produced: the turn put out something other than failureText, the failure's own words, as its one reply.
func (o claudeTurnOutput) produced(failureText string) bool {
	return o.other || o.texts > 1 || (o.texts == 1 && o.last != strings.TrimSpace(failureText))
}

// admission is §5.2's measurement of a Claude turn that failed with failureText.
func (o claudeTurnOutput) admission(r ExecResult, failureText string) *bool {
	return turnAdmission(o.produced(failureText), r.Usage, r.CostUsd)
}

func resultFrom(msg map[string]interface{}, ctx context.Context) ExecResult {
	subtype, _ := msg["subtype"].(string)
	isErr := false
	if b, ok := msg["is_error"].(bool); ok && b {
		isErr = true
	}
	if strings.HasPrefix(subtype, "error") {
		isErr = true
	}
	status := stSucceeded
	if ctx.Err() != nil {
		status = stCancelled
	} else if isErr {
		status = stFailed
	}
	r := ExecResult{Status: status, Subtype: subtype}
	r.Result, _ = msg["result"].(string)
	r.LocalCommand, _ = msg["local_command"].(string)
	r.ClaudeSessionID, _ = msg["session_id"].(string)
	r.NumTurns = toInt(msg["num_turns"])
	r.DurationMs = toInt(msg["duration_ms"])
	r.CostUsd = toFloat(msg["total_cost_usd"])
	if u, ok := msg["usage"].(map[string]interface{}); ok {
		r.Usage = &TokenUsage{
			InputTokens:              toInt(u["input_tokens"]),
			OutputTokens:             toInt(u["output_tokens"]),
			CacheCreationInputTokens: toInt(u["cache_creation_input_tokens"]),
			CacheReadInputTokens:     toInt(u["cache_read_input_tokens"]),
		}
	}
	if mu, ok := msg["modelUsage"].(map[string]interface{}); ok {
		r.ModelUsage = mu
	}
	return r
}

func toInt(v interface{}) int {
	if f, ok := v.(float64); ok {
		return int(f)
	}
	return 0
}

func toFloat(v interface{}) float64 {
	if f, ok := v.(float64); ok {
		return f
	}
	return 0
}
