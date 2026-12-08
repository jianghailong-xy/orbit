package main

// Shared ACP compaction lifecycle tracker.
//
// Normalizes provider-specific ACP and server-backed compaction signals into Orbit's canonical
// durable system-event lifecycle:
//   - Started:
//       system {subtype: "status", enginePhase: "compacting", ...}
//   - Completed:
//       system {subtype: "compact_boundary", ...} (clearing enginePhase back to "none")
//       system {subtype: "compact_summary", text: summary, ...} (when summary is non-empty)
//   - Failed / Cancelled:
//       system {subtype: "status", enginePhase: "none", ...} (never emits compact_boundary)
//
// Supports both explicit provider-driven lifecycle calls (Start/Complete/Fail/Cancel, used by
// Grok Build's `_x.ai/session_notification` frames) and generic ACP/server update streams
// (handleACPUpdate/start/addSummaryChunk/complete/terminate/clearIfActive, used by Antigravity,
// Cursor, DeepSeek Harness, and Kimi). Safe for concurrent use.

import (
	"strings"
	"sync"
)

// acpCompactionStart holds metadata reported when an ACP engine begins compacting context.
type acpCompactionStart struct {
	Trigger       string // "auto" or "manual"
	TokensUsed    int
	ContextWindow int
	Percentage    int
	Reason        string
	NoEstimate    bool
}

// acpCompactionComplete holds metadata reported when an ACP engine finishes compacting context.
type acpCompactionComplete struct {
	Trigger       string // overrides Start.Trigger when non-empty
	TokensBefore  int
	TokensAfter   int
	ContextWindow int
	Percentage    int
	Reason        string
	Summary       string
}

// acpCompactionOutcome holds normalized facts for a completed or terminated compaction across
// ACP and server-backed resident engines (Antigravity, Cursor, DeepSeek Harness, Kimi).
type acpCompactionOutcome struct {
	CompactionID   string
	Trigger        string
	Summary        string
	Error          string
	TokensBefore   int
	TokensAfter    int
	CompactedCount int
	HasBefore      bool
	HasAfter       bool
	HasCount       bool
}

// acpCompactionTracker emits Orbit's normalized compaction lifecycle events for one session.
// It is safe for concurrent use by the stream reader and the session loop.
type acpCompactionTracker struct {
	mu       sync.Mutex
	provider string
	emit     func(eventType string, payload map[string]interface{})
	// onCompacted is called once a compaction completes (outside the tracker's lock), so the
	// session loop can arm Orbit's context reset note for the next turn.
	onCompacted  func()
	active       bool
	started      acpCompactionStart
	activeID     string
	activeTrig   string
	summaryBufs  map[string]*strings.Builder
	completedIDs map[string]bool
}

// newACPCompactionTracker constructs a provider-scoped tracker driven by explicit Start/Complete/
// Fail/Cancel calls with per-turn emit callbacks (used by Grok Build).
func newACPCompactionTracker(provider string, onCompacted func()) *acpCompactionTracker {
	return &acpCompactionTracker{
		provider:     provider,
		onCompacted:  onCompacted,
		summaryBufs:  map[string]*strings.Builder{},
		completedIDs: map[string]bool{},
	}
}

// newACPUpdateCompactionTracker constructs a stream-scoped tracker bound to a single emit callback,
// driven by handleACPUpdate/start/addSummaryChunk/complete/terminate/clearIfActive.
func newACPUpdateCompactionTracker(emit func(eventType string, payload map[string]interface{})) *acpCompactionTracker {
	return &acpCompactionTracker{
		emit:         emit,
		summaryBufs:  map[string]*strings.Builder{},
		completedIDs: map[string]bool{},
	}
}

// Active reports whether a compaction is currently in progress.
func (t *acpCompactionTracker) Active() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.active
}

// Start marks compaction as running and emits Orbit's `enginePhase: "compacting"` status event.
func (t *acpCompactionTracker) Start(turnID string, emitFor emitTurnFn, info acpCompactionStart) {
	t.mu.Lock()
	if info.Trigger == "" {
		info.Trigger = "auto"
	}
	t.active = true
	t.started = info
	provider := t.provider
	t.mu.Unlock()

	if emitFor == nil {
		return
	}
	payload := map[string]interface{}{
		"subtype":     "status",
		"enginePhase": enginePhaseCompacting,
		"provider":    provider,
	}
	if info.TokensUsed > 0 {
		payload["tokensUsed"] = info.TokensUsed
	}
	if info.ContextWindow > 0 {
		payload["contextWindow"] = info.ContextWindow
	}
	if info.Percentage > 0 {
		payload["percentage"] = info.Percentage
	}
	if reason := strings.TrimSpace(info.Reason); reason != "" {
		payload["reason"] = reason
	}
	emitFor(turnID, evSystem, payload)
}

// Complete closes an active (or standalone) compaction, clearing `enginePhase`, emitting a
// `compact_boundary` system event with `compactMetadata`, and emitting `compact_summary` when a
// non-empty summary was provided.
func (t *acpCompactionTracker) Complete(turnID string, emitFor emitTurnFn, info acpCompactionComplete) {
	t.mu.Lock()
	wasActive := t.active
	started := t.started
	t.active = false
	t.started = acpCompactionStart{}
	provider := t.provider
	onCompacted := t.onCompacted
	t.mu.Unlock()

	trigger := firstNonEmpty(strings.TrimSpace(info.Trigger), strings.TrimSpace(started.Trigger), "auto")
	preTokens := info.TokensBefore
	if preTokens == 0 {
		preTokens = started.TokensUsed
	}
	contextWindow := info.ContextWindow
	if contextWindow == 0 {
		contextWindow = started.ContextWindow
	}
	percentage := info.Percentage
	if percentage == 0 {
		percentage = started.Percentage
	}
	reason := firstNonEmpty(strings.TrimSpace(info.Reason), strings.TrimSpace(started.Reason))

	if emitFor != nil {
		if wasActive {
			emitFor(turnID, evSystem, map[string]interface{}{
				"subtype":     "status",
				"enginePhase": enginePhaseNone,
				"provider":    provider,
			})
		}
		meta := map[string]interface{}{
			"trigger": trigger,
		}
		if preTokens > 0 {
			meta["pre_tokens"] = preTokens
		}
		if info.TokensAfter > 0 {
			meta["post_tokens"] = info.TokensAfter
		}
		if contextWindow > 0 {
			meta["context_window"] = contextWindow
		}
		if percentage > 0 {
			meta["percentage"] = percentage
		}
		if reason != "" {
			meta["reason"] = reason
		}
		emitFor(turnID, evSystem, map[string]interface{}{
			"subtype":         "compact_boundary",
			"provider":        provider,
			"compactMetadata": meta,
		})
		if summary := strings.TrimSpace(info.Summary); summary != "" {
			emitFor(turnID, evSystem, map[string]interface{}{
				"subtype":  "compact_summary",
				"provider": provider,
				"text":     summary,
			})
		}
	}
	if onCompacted != nil {
		onCompacted()
	}
}

// Fail ends an active compaction without emitting a boundary or summary.
func (t *acpCompactionTracker) Fail(turnID string, emitFor emitTurnFn, reason string) {
	t.endWithoutBoundary(turnID, emitFor, "failed", reason)
}

// Cancel ends an active compaction (for example when a turn is interrupted or exits mid-compaction)
// without emitting a boundary or summary.
func (t *acpCompactionTracker) Cancel(turnID string, emitFor emitTurnFn, reason string) {
	t.endWithoutBoundary(turnID, emitFor, "cancelled", reason)
}

func (t *acpCompactionTracker) endWithoutBoundary(turnID string, emitFor emitTurnFn, outcome, reason string) {
	t.mu.Lock()
	wasActive := t.active
	t.active = false
	t.started = acpCompactionStart{}
	provider := t.provider
	t.mu.Unlock()

	if !wasActive || emitFor == nil {
		return
	}
	payload := map[string]interface{}{
		"subtype":       "status",
		"enginePhase":   enginePhaseNone,
		"provider":      provider,
		"compactResult": outcome,
	}
	if r := strings.TrimSpace(reason); r != "" {
		payload["reason"] = r
	}
	emitFor(turnID, evSystem, payload)
}

// isACPCompactionUpdate reports whether an ACP sessionUpdate kind belongs to the compaction lifecycle.
func isACPCompactionUpdate(kind string) bool {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "compaction_update", "compaction_summary_chunk",
		"compaction", "context_compaction",
		"compaction_started", "compaction_completed", "compaction_failed", "compaction_cancelled",
		"checkpoint":
		return true
	default:
		return false
	}
}

// handleACPUpdate normalizes one ACP session/update notification. It returns true if the update
// was recognized as a compaction event.
func (t *acpCompactionTracker) handleACPUpdate(kind string, update map[string]interface{}) bool {
	if !isACPCompactionUpdate(kind) || update == nil {
		return false
	}
	normKind := strings.ToLower(strings.TrimSpace(kind))
	id := firstString(update, "compactionId", "compaction_id", "id")

	switch normKind {
	case "compaction_summary_chunk":
		text := acpCompactionText(firstPresent(update, "content", "text", "delta"))
		if text != "" {
			t.addSummaryChunk(id, text)
		}
		return true

	case "compaction_started":
		t.start(id, acpCompactionTrigger(update))
		return true

	case "compaction_completed", "checkpoint":
		outcome := acpCompactionOutcomeFromMap(id, update)
		t.complete(outcome)
		return true

	case "compaction_failed":
		outcome := acpCompactionOutcomeFromMap(id, update)
		t.terminate("failed", outcome)
		return true

	case "compaction_cancelled":
		outcome := acpCompactionOutcomeFromMap(id, update)
		t.terminate("cancelled", outcome)
		return true
	}

	// Standard ACP `compaction_update` (and generic `compaction` / `context_compaction`).
	status := strings.ToLower(strings.TrimSpace(firstString(update, "status", "state", "phase")))
	switch status {
	case "in_progress", "in-progress", "running", "started", "starting", "pending", "compacting":
		t.start(id, acpCompactionTrigger(update))
	case "completed", "complete", "done", "succeeded", "success":
		t.complete(acpCompactionOutcomeFromMap(id, update))
	case "failed", "error":
		t.terminate("failed", acpCompactionOutcomeFromMap(id, update))
	case "cancelled", "canceled", "aborted":
		t.terminate("cancelled", acpCompactionOutcomeFromMap(id, update))
	default:
		// If a generic update omits status but carries a summary or error, infer safely.
		outcome := acpCompactionOutcomeFromMap(id, update)
		switch {
		case outcome.Error != "":
			t.terminate("failed", outcome)
		case outcome.Summary != "" || outcome.HasBefore || outcome.HasAfter || outcome.HasCount:
			t.complete(outcome)
		default:
			t.start(id, outcome.Trigger)
		}
	}
	return true
}

// start marks compaction in progress and emits enginePhase="compacting" once per active window.
func (t *acpCompactionTracker) start(compactionID, trigger string) {
	if t == nil {
		return
	}
	t.mu.Lock()
	if compactionID != "" && t.completedIDs[compactionID] {
		t.mu.Unlock()
		return
	}
	alreadyActive := t.active && (compactionID == "" || t.activeID == "" || t.activeID == compactionID)
	t.active = true
	if compactionID != "" {
		t.activeID = compactionID
	}
	if trigger != "" {
		t.activeTrig = trigger
	}
	emit := t.emit
	t.mu.Unlock()

	if alreadyActive || emit == nil {
		return
	}
	payload := map[string]interface{}{
		"subtype":     "status",
		"enginePhase": enginePhaseCompacting,
	}
	if compactionID != "" {
		payload["compactionId"] = compactionID
	}
	if trigger != "" {
		payload["trigger"] = trigger
	}
	emit(evSystem, payload)
}

// addSummaryChunk buffers streaming summary text for the active or named compaction.
func (t *acpCompactionTracker) addSummaryChunk(compactionID, text string) {
	if t == nil || text == "" {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	key := compactionID
	if key == "" {
		key = t.activeID
	}
	if key != "" && t.completedIDs[key] {
		return
	}
	buf := t.summaryBufs[key]
	if buf == nil {
		buf = &strings.Builder{}
		t.summaryBufs[key] = buf
	}
	buf.WriteString(text)
}

// complete emits Orbit's durable compact_boundary (clearing enginePhase to "none") and, when a
// summary was produced, compact_summary. Duplicate completions for the same compactionID are dropped.
func (t *acpCompactionTracker) complete(outcome acpCompactionOutcome) {
	if t == nil {
		return
	}
	t.mu.Lock()
	id := outcome.CompactionID
	if id == "" {
		id = t.activeID
	}
	if id != "" && t.completedIDs[id] {
		t.mu.Unlock()
		return
	}
	if id != "" {
		t.completedIDs[id] = true
	}
	trigger := outcome.Trigger
	if trigger == "" {
		trigger = t.activeTrig
	}
	buffered := t.popSummaryLocked(id)
	t.active = false
	t.activeID = ""
	t.activeTrig = ""
	emit := t.emit
	onCompacted := t.onCompacted
	t.mu.Unlock()

	if onCompacted != nil {
		onCompacted()
	}
	if emit == nil {
		return
	}

	summary := strings.TrimSpace(outcome.Summary)
	if summary == "" {
		summary = strings.TrimSpace(buffered)
	}

	meta := map[string]interface{}{}
	if trigger != "" {
		meta["trigger"] = trigger
	}
	if id != "" {
		meta["compactionId"] = id
	}
	if outcome.HasBefore {
		meta["preTokens"] = outcome.TokensBefore
	}
	if outcome.HasAfter {
		meta["postTokens"] = outcome.TokensAfter
	}
	if outcome.HasCount {
		meta["compactedCount"] = outcome.CompactedCount
	}

	boundary := map[string]interface{}{
		"subtype":     "compact_boundary",
		"enginePhase": enginePhaseNone,
	}
	if len(meta) > 0 {
		boundary["compactMetadata"] = meta
	}
	emit(evSystem, boundary)

	if summary != "" {
		sumPayload := map[string]interface{}{
			"subtype": "compact_summary",
			"text":    summary,
		}
		if id != "" {
			sumPayload["compactionId"] = id
		}
		emit(evSystem, sumPayload)
	}
}

// terminate closes a failed or cancelled compaction without emitting compact_boundary, clearing
// enginePhase back to "none".
func (t *acpCompactionTracker) terminate(status string, outcome acpCompactionOutcome) {
	if t == nil {
		return
	}
	t.mu.Lock()
	id := outcome.CompactionID
	if id == "" {
		id = t.activeID
	}
	if id != "" && t.completedIDs[id] {
		t.mu.Unlock()
		return
	}
	wasActive := t.active
	trigger := outcome.Trigger
	if trigger == "" {
		trigger = t.activeTrig
	}
	t.popSummaryLocked(id)
	t.active = false
	t.activeID = ""
	t.activeTrig = ""
	emit := t.emit
	t.mu.Unlock()

	if emit == nil || (!wasActive && outcome.Error == "" && id == "") {
		return
	}
	info := map[string]interface{}{"status": status}
	if id != "" {
		info["compactionId"] = id
	}
	if trigger != "" {
		info["trigger"] = trigger
	}
	if outcome.Error != "" {
		info["error"] = outcome.Error
	}
	emit(evSystem, map[string]interface{}{
		"subtype":     "status",
		"enginePhase": enginePhaseNone,
		"compaction":  info,
	})
}

// clearIfActive releases an open compacting phase (e.g. when a turn settles, a cancel clears
// state, or the engine disconnects mid-compaction) so Session.enginePhase never stays stuck.
func (t *acpCompactionTracker) clearIfActive() {
	if t == nil {
		return
	}
	t.mu.Lock()
	if !t.active {
		t.mu.Unlock()
		return
	}
	id := t.activeID
	t.popSummaryLocked(id)
	t.active = false
	t.activeID = ""
	t.activeTrig = ""
	emit := t.emit
	t.mu.Unlock()

	if emit == nil {
		return
	}
	payload := map[string]interface{}{
		"subtype":     "status",
		"enginePhase": enginePhaseNone,
	}
	if id != "" {
		payload["compactionId"] = id
	}
	emit(evSystem, payload)
}

func (t *acpCompactionTracker) popSummaryLocked(id string) string {
	var parts []string
	if id != "" {
		if buf, ok := t.summaryBufs[id]; ok {
			parts = append(parts, buf.String())
			delete(t.summaryBufs, id)
		}
	}
	if buf, ok := t.summaryBufs[""]; ok {
		parts = append(parts, buf.String())
		delete(t.summaryBufs, "")
	}
	return strings.Join(parts, "")
}

func acpCompactionOutcomeFromMap(id string, m map[string]interface{}) acpCompactionOutcome {
	out := acpCompactionOutcome{
		CompactionID: id,
		Trigger:      acpCompactionTrigger(m),
		Summary:      acpCompactionText(firstPresent(m, "summary", "text")),
		Error:        acpCompactionErrorText(m["error"]),
	}
	if v, ok := acpCompactionInt(m, "tokensBefore", "tokens_before", "preTokens", "pre_tokens", "shadowedTokenCount"); ok {
		out.TokensBefore = v
		out.HasBefore = true
	}
	if v, ok := acpCompactionInt(m, "tokensAfter", "tokens_after", "postTokens", "post_tokens"); ok {
		out.TokensAfter = v
		out.HasAfter = true
	}
	if v, ok := acpCompactionInt(m, "compactedCount", "compacted_count"); ok {
		out.CompactedCount = v
		out.HasCount = true
	}
	if meta := mapValue(m["_meta"]); meta != nil {
		if out.Trigger == "" {
			out.Trigger = acpCompactionTrigger(meta)
		}
		if !out.HasBefore {
			if v, ok := acpCompactionInt(meta, "tokensBefore", "tokens_before", "preTokens", "pre_tokens", "shadowedTokenCount"); ok {
				out.TokensBefore = v
				out.HasBefore = true
			}
		}
		if !out.HasAfter {
			if v, ok := acpCompactionInt(meta, "tokensAfter", "tokens_after", "postTokens", "post_tokens"); ok {
				out.TokensAfter = v
				out.HasAfter = true
			}
		}
		if !out.HasCount {
			if v, ok := acpCompactionInt(meta, "compactedCount", "compacted_count"); ok {
				out.CompactedCount = v
				out.HasCount = true
			}
		}
	}
	return out
}

func acpCompactionTrigger(m map[string]interface{}) string {
	trigger := strings.ToLower(strings.TrimSpace(firstString(m, "trigger", "source")))
	switch trigger {
	case "manual", "auto":
		return trigger
	default:
		return ""
	}
}

func acpCompactionText(v interface{}) string {
	switch x := v.(type) {
	case string:
		return x
	case map[string]interface{}:
		if s, ok := x["text"].(string); ok {
			return s
		}
		if nested := x["content"]; nested != nil {
			return acpCompactionText(nested)
		}
	case []interface{}:
		var parts []string
		for _, item := range x {
			if s := acpCompactionText(item); s != "" {
				parts = append(parts, s)
			}
		}
		return strings.Join(parts, "\n")
	}
	return ""
}

func acpCompactionErrorText(v interface{}) string {
	switch x := v.(type) {
	case string:
		return strings.TrimSpace(x)
	case map[string]interface{}:
		msg := strings.TrimSpace(firstString(x, "message", "detail", "error"))
		code := strings.TrimSpace(firstString(x, "code"))
		switch {
		case msg != "" && code != "":
			return code + ": " + msg
		case msg != "":
			return msg
		default:
			return code
		}
	}
	return ""
}

func acpCompactionInt(m map[string]interface{}, keys ...string) (int, bool) {
	for _, k := range keys {
		raw, ok := m[k]
		if !ok || raw == nil {
			continue
		}
		switch v := raw.(type) {
		case int:
			if v >= 0 {
				return v, true
			}
		case int64:
			if v >= 0 {
				return int(v), true
			}
		case float64:
			if v >= 0 {
				return int(v), true
			}
		}
	}
	return 0, false
}
