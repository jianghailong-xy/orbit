package main

import (
	"fmt"
	"testing"
)

type grokEmittedEvent struct {
	turnID  string
	typ     string
	payload map[string]interface{}
}

func collectGrokEvents() (emitTurnFn, *[]grokEmittedEvent) {
	var events []grokEmittedEvent
	return func(turnID, typ string, payload map[string]interface{}) {
		events = append(events, grokEmittedEvent{turnID: turnID, typ: typ, payload: payload})
	}, &events
}

func TestACPCompactionTrackerLifecycle(t *testing.T) {
	emitFor, events := collectGrokEvents()
	compactedCount := 0
	tracker := newACPCompactionTracker(providerGrok, func() { compactedCount++ })

	tracker.Start("turn-1", emitFor, acpCompactionStart{
		Trigger:       "auto",
		TokensUsed:    253019,
		ContextWindow: 256000,
		Percentage:    99,
		Reason:        "Context window 99% full",
	})
	if !tracker.Active() {
		t.Fatal("tracker should be active after Start")
	}
	tracker.Complete("turn-1", emitFor, acpCompactionComplete{
		TokensBefore: 253019,
		TokensAfter:  253003,
		Summary:      "Conversation summary after compaction.",
	})
	if tracker.Active() {
		t.Fatal("tracker should not be active after Complete")
	}
	if compactedCount != 1 {
		t.Fatalf("onCompacted called %d times, want 1", compactedCount)
	}

	if len(*events) != 4 {
		t.Fatalf("got %d events, want 4: %+v", len(*events), *events)
	}
	if (*events)[0].typ != evSystem || (*events)[0].payload["enginePhase"] != enginePhaseCompacting {
		t.Errorf("event 0 = %+v, want compacting phase", (*events)[0])
	}
	if (*events)[1].typ != evSystem || (*events)[1].payload["enginePhase"] != enginePhaseNone {
		t.Errorf("event 1 = %+v, want none phase", (*events)[1])
	}
	if (*events)[2].typ != evSystem || (*events)[2].payload["subtype"] != "compact_boundary" {
		t.Errorf("event 2 = %+v, want compact_boundary", (*events)[2])
	}
	if !coordinatorContextBoundaryEvent((*events)[2].typ, (*events)[2].payload) {
		t.Errorf("compact_boundary must satisfy coordinatorContextBoundaryEvent: %+v", (*events)[2])
	}
	meta := mapValue((*events)[2].payload["compactMetadata"])
	if meta["trigger"] != "auto" || meta["pre_tokens"] != 253019 || meta["post_tokens"] != 253003 || meta["context_window"] != 256000 {
		t.Errorf("compactMetadata = %+v", meta)
	}
	if (*events)[3].typ != evSystem || (*events)[3].payload["subtype"] != "compact_summary" || (*events)[3].payload["text"] != "Conversation summary after compaction." {
		t.Errorf("event 3 = %+v, want compact_summary", (*events)[3])
	}
	if !coordinatorContextBoundaryEvent((*events)[3].typ, (*events)[3].payload) {
		t.Errorf("compact_summary must satisfy coordinatorContextBoundaryEvent: %+v", (*events)[3])
	}
}

func TestACPCompactionTrackerFailAndCancel(t *testing.T) {
	for _, mode := range []string{"fail", "cancel"} {
		t.Run(mode, func(t *testing.T) {
			emitFor, events := collectGrokEvents()
			compacted := false
			tracker := newACPCompactionTracker(providerGrok, func() { compacted = true })
			tracker.Start("turn-1", emitFor, acpCompactionStart{Trigger: "auto", TokensUsed: 1000})
			if mode == "fail" {
				tracker.Fail("turn-1", emitFor, "upstream timeout")
			} else {
				tracker.Cancel("turn-1", emitFor, "user interrupted")
			}
			if tracker.Active() {
				t.Fatal("tracker still active after " + mode)
			}
			if compacted {
				t.Fatal("onCompacted must not run on " + mode)
			}
			if len(*events) != 2 {
				t.Fatalf("events = %+v, want start + end status only (no boundary)", *events)
			}
			if (*events)[1].payload["enginePhase"] != enginePhaseNone {
				t.Errorf("end event = %+v, want enginePhase=none", (*events)[1])
			}
		})
	}
}

func TestGrokCompactionNotificationsAndInterrupt(t *testing.T) {
	emitFor, events := collectGrokEvents()
	compactedCount := 0
	mapper := newGrokEventMapper(emitFor, func() { compactedCount++ })
	mapper.bind("5bb8c19f-5857-47b0-9776-6de310a02971")

	// Automatic compaction from exact P0 wire frames.
	if err := mapper.begin("turn-auto", false); err != nil {
		t.Fatal(err)
	}
	mapper.notification(map[string]interface{}{
		"sessionId": "5bb8c19f-5857-47b0-9776-6de310a02971",
		"update": map[string]interface{}{
			"sessionUpdate":  "auto_compact_started",
			"tokens_used":    float64(253019),
			"context_window": float64(256000),
			"percentage":     float64(99),
			"reason":         "Context window 99% full",
		},
	})
	mapper.notification(map[string]interface{}{
		"sessionId": "5bb8c19f-5857-47b0-9776-6de310a02971",
		"update": map[string]interface{}{
			"sessionUpdate":   "auto_compact_completed",
			"tokens_before":   float64(253019),
			"tokens_after":    float64(253003),
			"summary_preview": nil,
		},
	})
	if compactedCount != 1 {
		t.Fatalf("compactedCount = %d, want 1", compactedCount)
	}
	// Null summary_preview emits status(compacting), status(none), compact_boundary — no compact_summary.
	if len(*events) != 3 {
		t.Fatalf("events = %+v, want 3", *events)
	}
	if (*events)[2].payload["subtype"] != "compact_boundary" {
		t.Fatalf("event 2 = %+v, want compact_boundary", (*events)[2])
	}
	if _, ok := mapper.settle("turn-auto", map[string]interface{}{"stopReason": "end_turn"}, nil); !ok {
		t.Fatal("settle turn-auto failed")
	}

	// Manual /compact turn with summary_preview.
	*events = nil
	if err := mapper.begin("turn-manual", true); err != nil {
		t.Fatal(err)
	}
	mapper.notification(map[string]interface{}{
		"sessionId": "5bb8c19f-5857-47b0-9776-6de310a02971",
		"update": map[string]interface{}{
			"sessionUpdate":  "auto_compact_started",
			"tokens_used":    float64(15),
			"context_window": float64(256000),
			"percentage":     float64(0),
			"reason":         "Compacting to fit the context window",
			"no_estimate":    true,
		},
	})
	mapper.notification(map[string]interface{}{
		"sessionId": "5bb8c19f-5857-47b0-9776-6de310a02971",
		"update": map[string]interface{}{
			"sessionUpdate":   "auto_compact_completed",
			"tokens_before":   float64(15),
			"tokens_after":    float64(15),
			"summary_preview": "Key facts preserved.",
		},
	})
	if len(*events) != 4 {
		t.Fatalf("manual events = %+v, want 4", *events)
	}
	if mapValue((*events)[2].payload["compactMetadata"])["trigger"] != "manual" {
		t.Errorf("manual compact trigger = %v, want manual", (*events)[2].payload["compactMetadata"])
	}
	if (*events)[3].payload["subtype"] != "compact_summary" || (*events)[3].payload["text"] != "Key facts preserved." {
		t.Errorf("manual summary event = %+v", (*events)[3])
	}
	reqManual, okManual := mapper.settle("turn-manual", map[string]interface{}{"stopReason": "end_turn"}, nil)
	if !okManual || reqManual.Status != stSucceeded || reqManual.Result != "Conversation compacted (15 -> 15 tokens)." {
		t.Fatalf("manual settle = %+v ok=%v", reqManual, okManual)
	}
	sawManualAssistant := false
	for _, ev := range *events {
		if ev.typ == evAssistant && ev.payload["text"] == "Conversation compacted (15 -> 15 tokens)." {
			sawManualAssistant = true
		}
	}
	if !sawManualAssistant {
		t.Fatalf("manual /compact did not emit evAssistant so control plane can settle ANSWERED: %+v", *events)
	}

	// Interrupted mid-compaction must clear enginePhase without emitting compact_boundary.
	*events = nil
	if err := mapper.begin("turn-cancel", false); err != nil {
		t.Fatal(err)
	}
	mapper.notification(map[string]interface{}{
		"sessionId": "5bb8c19f-5857-47b0-9776-6de310a02971",
		"update": map[string]interface{}{
			"sessionUpdate": "auto_compact_started",
			"tokens_used":   float64(200000),
		},
	})
	req, ok := mapper.settle("turn-cancel", map[string]interface{}{"stopReason": "cancelled"}, nil)
	if !ok || req.Status != stInterrupted {
		t.Fatalf("cancelled settle = %+v ok=%v", req, ok)
	}
	sawNone, sawBoundary := false, false
	for _, ev := range *events {
		if ev.typ == evSystem && ev.payload["enginePhase"] == enginePhaseNone {
			sawNone = true
		}
		if ev.typ == evSystem && ev.payload["subtype"] == "compact_boundary" {
			sawBoundary = true
		}
	}
	if !sawNone || sawBoundary {
		t.Fatalf("mid-compaction cancel: sawNone=%v sawBoundary=%v events=%+v", sawNone, sawBoundary, *events)
	}
}

func TestGrokEventsStreamingToolsPlanUsageAndReplay(t *testing.T) {
	emitFor, events := collectGrokEvents()
	mapper := newGrokEventMapper(emitFor, nil)
	mapper.bind("6ae2093a-9c70-4048-b53b-5cf7d410f239")

	if err := mapper.begin("turn-1", false); err != nil {
		t.Fatal(err)
	}

	// Replay updates (from session/load) must be dropped.
	mapper.update(map[string]interface{}{
		"sessionId": "6ae2093a-9c70-4048-b53b-5cf7d410f239",
		"_meta":     map[string]interface{}{"isReplay": true},
		"update": map[string]interface{}{
			"sessionUpdate": "agent_message_chunk",
			"content":       map[string]interface{}{"type": "text", "text": "old replay"},
		},
	})
	if len(*events) != 0 {
		t.Fatalf("replay frame was not dropped: %+v", *events)
	}

	// Thought + text + Write tool + plan + usage.
	mapper.update(map[string]interface{}{
		"sessionId": "6ae2093a-9c70-4048-b53b-5cf7d410f239",
		"update": map[string]interface{}{
			"sessionUpdate": "agent_thought_chunk",
			"content":       map[string]interface{}{"type": "text", "text": "probe thought"},
		},
	})
	mapper.update(map[string]interface{}{
		"sessionId": "6ae2093a-9c70-4048-b53b-5cf7d410f239",
		"update": map[string]interface{}{
			"sessionUpdate": "tool_call",
			"toolCallId":    "call_p0",
			"kind":          "edit",
			"status":        "in_progress",
			"title":         "Write `/tmp/grok-work/probe.txt`",
			"rawInput":      map[string]interface{}{"variant": "Write", "file_path": "/tmp/grok-work/probe.txt", "content": "ok"},
			"_meta":         map[string]interface{}{"x.ai/tool": map[string]interface{}{"name": "write", "namespace": "grok_build", "label": "Write"}},
		},
	})
	mapper.update(map[string]interface{}{
		"sessionId": "6ae2093a-9c70-4048-b53b-5cf7d410f239",
		"update": map[string]interface{}{
			"sessionUpdate": "tool_call_update",
			"toolCallId":    "call_p0",
			"status":        "completed",
			"rawOutput":     map[string]interface{}{"content": "wrote 2 bytes"},
		},
	})
	mapper.update(map[string]interface{}{
		"sessionId": "6ae2093a-9c70-4048-b53b-5cf7d410f239",
		"update": map[string]interface{}{
			"sessionUpdate": "plan",
			"entries": []interface{}{
				map[string]interface{}{"content": "Verify probe", "priority": "medium", "status": "in_progress"},
			},
		},
	})
	mapper.update(map[string]interface{}{
		"sessionId": "6ae2093a-9c70-4048-b53b-5cf7d410f239",
		"update": map[string]interface{}{
			"sessionUpdate": "agent_message_chunk",
			"content":       map[string]interface{}{"type": "text", "text": "OK"},
		},
	})

	req, ok := mapper.settle("turn-1", map[string]interface{}{
		"stopReason": "end_turn",
		"_meta": map[string]interface{}{
			"modelId":     "grok-4.6",
			"totalTokens": float64(15),
			"usage": map[string]interface{}{
				"inputTokens":         float64(12),
				"outputTokens":        float64(3),
				"cachedReadTokens":    float64(0),
				"cacheCreationTokens": float64(0),
				"numTurns":            float64(1),
			},
		},
	}, nil)
	if !ok {
		t.Fatal("settle returned false")
	}
	if req.Status != stSucceeded || req.Result != "OK" {
		t.Fatalf("req = %+v", req)
	}
	if req.Usage == nil || req.Usage.InputTokens != 12 || req.Usage.OutputTokens != 3 {
		t.Fatalf("usage = %+v", req.Usage)
	}
	// Verify Write tool normalized properly.
	foundWrite := false
	for _, ev := range *events {
		if ev.typ == evToolUse && ev.payload["name"] == "Write" {
			in := mapValue(ev.payload["input"])
			if in["file_path"] == "/tmp/grok-work/probe.txt" && in["content"] == "ok" {
				foundWrite = true
			}
		}
	}
	if !foundWrite {
		t.Fatalf("expected normalized Write tool_use in events: %+v", *events)
	}
}

func TestGrokFailureRulesSampled(t *testing.T) {
	samples := []failureSample{
		{
			where: "P0 bgj_84ed03aa6baa session/new unauthenticated",
			said:  "no auth method id provided",
			code:  "-32000",
			kind:  failureCredentialRefused,
		},
		{
			where: "P0 bgj_23f226712c00 HTTP 401",
			said:  "Unauthorized (401) from http://127.0.0.1:19401/v1/responses: P0 controlled upstream failure",
			code:  "http_401",
			kind:  failureCredentialRefused,
		},
		{
			where: "HTTP 403 upstream refusal",
			said:  "Forbidden (403)",
			code:  "http_403",
			kind:  failureAccessDenied,
		},
		{
			where: "P0 bgj_23f226712c00 JSON-RPC -32003 rate limited",
			said:  "API error (status 429 Too Many Requests): P0 controlled upstream failure",
			code:  "-32003",
			kind:  failureUsageLimit,
		},
		{
			where: "HTTP 429 wrapped in -32603",
			said:  "API error (status 429 Too Many Requests)",
			code:  "http_429",
			kind:  failureUsageLimit,
		},
		{
			where: "P0 bgj_23f226712c00 HTTP 404",
			said:  "API error (status 404 Not Found): P0 controlled upstream failure",
			code:  "http_404",
			kind:  failureRequestRefused,
			scope: failureScopeModel,
		},
		{
			where: "P0 bgj_080490acbc1d invalid model selection",
			said:  "Cannot use this model: missing-probe-model. Available models: grok-4.6, grok-4.5",
			code:  "-32602",
			kind:  failureRequestRefused,
			scope: failureScopeModel,
		},
		{
			where: "HTTP 503 upstream failure",
			said:  "Service Unavailable (503)",
			code:  "http_5xx",
			kind:  failureCapacity,
		},
	}

	assertEveryRuleSampled(t, grokFailureRules, samples, func(s failureSample) engineFailure {
		return matchFailure(grokFailureRules, s.said, s.code)
	})

	// Verify classifyGrokError integrates with grokCallError.
	err401 := &grokCallError{
		code:       -32603,
		text:       "Grok Build's session/prompt failed (-32603): Internal error",
		detail:     "Unauthorized (401) from http://127.0.0.1:19401/v1/responses",
		httpStatus: 401,
	}
	if got := classifyGrokError(fmt.Errorf("wrap: %w", err401)); got.Kind != failureCredentialRefused {
		t.Fatalf("classifyGrokError(401) = %+v, want CREDENTIAL_REFUSED", got)
	}
}
