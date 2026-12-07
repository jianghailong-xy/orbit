package main

// Shared ACP compaction lifecycle tracker.
//
// Normalizes provider-specific ACP compaction notifications (such as Grok Build's private
// `_x.ai/session_notification` frames `auto_compact_started` and `auto_compact_completed`) into
// Orbit's canonical system event sequence:
//   - Start:    system {subtype: "status", enginePhase: "compacting", provider}
//   - Complete: system {subtype: "status", enginePhase: "none", provider}
//               system {subtype: "compact_boundary", provider, compactMetadata: {...}}
//               system {subtype: "compact_summary", provider, text: summary} (when summary non-empty)
//   - Fail/Cancel/Abort:
//               system {subtype: "status", enginePhase: "none", provider} (no boundary/summary)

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

// acpCompactionTracker emits Orbit's normalized compaction lifecycle events for one ACP session.
// It is safe for concurrent use by the stream reader and the session loop.
type acpCompactionTracker struct {
	mu       sync.Mutex
	provider string
	active   bool
	started  acpCompactionStart
	// onCompacted is called once a compaction completes (outside the tracker's lock), so the
	// session loop can arm Orbit's context reset note for the next turn.
	onCompacted func()
}

func newACPCompactionTracker(provider string, onCompacted func()) *acpCompactionTracker {
	return &acpCompactionTracker{
		provider:    provider,
		onCompacted: onCompacted,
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
