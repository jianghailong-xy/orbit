package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type recordedCompactionEvent struct {
	turnID  string
	kind    string
	payload map[string]interface{}
}

func TestACPCompactionTrackerLifecycleAndDeduplication(t *testing.T) {
	var mu sync.Mutex
	var events []recordedCompactionEvent
	compactedCallbacks := 0
	tracker := newACPUpdateCompactionTracker(func(eventType string, payload map[string]interface{}) {
		mu.Lock()
		events = append(events, recordedCompactionEvent{kind: eventType, payload: payload})
		mu.Unlock()
	})
	tracker.onCompacted = func() { compactedCallbacks++ }

	// 1. Start + duplicate in_progress ping should emit only one status/compacting event.
	if !tracker.handleACPUpdate("compaction_update", map[string]interface{}{
		"sessionUpdate": "compaction_update",
		"compactionId":  "cmp-1",
		"status":        "in_progress",
		"trigger":       "auto",
	}) {
		t.Fatal("expected compaction_update to be handled")
	}
	tracker.handleACPUpdate("compaction_update", map[string]interface{}{
		"sessionUpdate": "compaction_update",
		"compactionId":  "cmp-1",
		"status":        "in_progress",
	})

	// 2. Streaming summary chunks buffer until completion.
	tracker.handleACPUpdate("compaction_summary_chunk", map[string]interface{}{
		"sessionUpdate": "compaction_summary_chunk",
		"compactionId":  "cmp-1",
		"content":       map[string]interface{}{"type": "text", "text": "Part 1. "},
	})
	tracker.handleACPUpdate("compaction_summary_chunk", map[string]interface{}{
		"sessionUpdate": "compaction_summary_chunk",
		"compactionId":  "cmp-1",
		"content":       map[string]interface{}{"type": "text", "text": "Part 2."},
	})

	// 3. Completion emits compact_boundary (clearing enginePhase) + compact_summary once.
	tracker.handleACPUpdate("compaction_update", map[string]interface{}{
		"sessionUpdate":  "compaction_update",
		"compactionId":   "cmp-1",
		"status":         "completed",
		"tokensBefore":   120000,
		"tokensAfter":    18000,
		"compactedCount": 42,
	})
	// Duplicate completion for same id must be ignored.
	tracker.handleACPUpdate("compaction_update", map[string]interface{}{
		"sessionUpdate": "compaction_update",
		"compactionId":  "cmp-1",
		"status":        "completed",
		"summary":       "duplicate summary",
	})

	if compactedCallbacks != 1 {
		t.Fatalf("onCompacted called %d times, want 1", compactedCallbacks)
	}
	if len(events) != 3 {
		t.Fatalf("got %d events, want 3 (start, boundary, summary): %+v", len(events), events)
	}
	if events[0].kind != evSystem || events[0].payload["subtype"] != "status" || events[0].payload["enginePhase"] != enginePhaseCompacting {
		t.Fatalf("event[0] = %+v, want status/compacting", events[0])
	}
	if events[1].kind != evSystem || events[1].payload["subtype"] != "compact_boundary" || events[1].payload["enginePhase"] != enginePhaseNone {
		t.Fatalf("event[1] = %+v, want compact_boundary/none", events[1])
	}
	meta := mapValue(events[1].payload["compactMetadata"])
	if meta["trigger"] != "auto" || meta["compactionId"] != "cmp-1" || meta["preTokens"] != 120000 || meta["postTokens"] != 18000 || meta["compactedCount"] != 42 {
		t.Fatalf("unexpected compactMetadata: %+v", meta)
	}
	if events[2].kind != evSystem || events[2].payload["subtype"] != "compact_summary" || events[2].payload["text"] != "Part 1. Part 2." {
		t.Fatalf("event[2] = %+v, want compact_summary with buffered chunks", events[2])
	}

	// Verify link-mode durability and coordinator-context flush barrier alignment.
	for i, ev := range events {
		fate, _ := linkEventFateOf(ev.kind, ev.payload, providerDsh)
		if fate != linkDurable {
			t.Fatalf("event[%d] (%v) has link fate %v, want linkDurable", i, ev.payload, fate)
		}
	}
	if coordinatorContextBoundaryEvent(events[0].kind, events[0].payload) {
		t.Fatal("status/compacting must not trigger coordinatorContextBoundaryEvent")
	}
	if !coordinatorContextBoundaryEvent(events[1].kind, events[1].payload) {
		t.Fatal("compact_boundary must trigger coordinatorContextBoundaryEvent")
	}
	if !coordinatorContextBoundaryEvent(events[2].kind, events[2].payload) {
		t.Fatal("compact_summary must trigger coordinatorContextBoundaryEvent")
	}

	// 4. Failed compaction clears enginePhase without emitting compact_boundary.
	events = nil
	tracker.handleACPUpdate("compaction_update", map[string]interface{}{
		"compactionId": "cmp-2",
		"status":       "in_progress",
		"trigger":      "manual",
	})
	tracker.handleACPUpdate("compaction_update", map[string]interface{}{
		"compactionId": "cmp-2",
		"status":       "failed",
		"error":        map[string]interface{}{"code": "COMPACTION_FAILED", "message": "context too small"},
	})
	if len(events) != 2 {
		t.Fatalf("failed lifecycle got %d events, want 2: %+v", len(events), events)
	}
	if events[1].payload["subtype"] != "status" || events[1].payload["enginePhase"] != enginePhaseNone {
		t.Fatalf("failed event = %+v, want status/none", events[1])
	}
	if coordinatorContextBoundaryEvent(events[1].kind, events[1].payload) {
		t.Fatal("failed compaction must not trigger coordinatorContextBoundaryEvent")
	}
	compInfo := mapValue(events[1].payload["compaction"])
	if compInfo["status"] != "failed" || !strings.Contains(firstString(compInfo, "error"), "context too small") {
		t.Fatalf("failed compaction metadata = %+v", compInfo)
	}

	// 5. clearIfActive clears a stuck compacting phase exactly once.
	events = nil
	tracker.start("cmp-3", "auto")
	tracker.clearIfActive()
	tracker.clearIfActive()
	if len(events) != 2 || events[1].payload["enginePhase"] != enginePhaseNone {
		t.Fatalf("clearIfActive events = %+v, want start + single none", events)
	}
}

func TestAntigravityACPCompactionLifecycle(t *testing.T) {
	var events []recordedCompactionEvent
	emit := func(kind string, payload map[string]interface{}) {
		events = append(events, recordedCompactionEvent{kind: kind, payload: payload})
	}
	d := &agyACPDriver{
		emit:       emit,
		compaction: newACPUpdateCompactionTracker(emit),
	}

	// Standalone checkpoint while idle (d.turn == nil) still records a compact_boundary.
	d.handleUpdate(map[string]interface{}{
		"update": map[string]interface{}{
			"sessionUpdate": "checkpoint",
			"compactionId":  "agy-ckpt-1",
			"summary":       "Checkpoint summary from agy.",
		},
	})
	if len(events) != 2 || events[0].payload["subtype"] != "compact_boundary" || events[1].payload["subtype"] != "compact_summary" {
		t.Fatalf("idle agy checkpoint events = %+v, want compact_boundary + compact_summary", events)
	}

	// Mid-turn compaction flushes pending assistant text before status/compacting.
	events = nil
	d.turn = &agyACPActiveTurn{orbitTurnID: "turn-1"}
	d.turn.textBuf.WriteString("Working on it")
	d.handleUpdate(map[string]interface{}{
		"update": map[string]interface{}{
			"sessionUpdate": "compaction_update",
			"compactionId":  "agy-cmp-2",
			"status":        "in_progress",
		},
	})
	d.handleUpdate(map[string]interface{}{
		"update": map[string]interface{}{
			"sessionUpdate": "compaction_update",
			"compactionId":  "agy-cmp-2",
			"status":        "completed",
			"summary":       []interface{}{map[string]interface{}{"type": "text", "text": "Compacted turn state."}},
		},
	})
	if len(events) != 4 {
		t.Fatalf("mid-turn agy compaction events = %+v, want assistant + compacting + boundary + summary", events)
	}
	if events[0].kind != evAssistant || events[0].payload["text"] != "Working on it" {
		t.Fatalf("expected assistant text flushed first, got %+v", events[0])
	}
	if events[1].payload["enginePhase"] != enginePhaseCompacting || events[2].payload["subtype"] != "compact_boundary" || events[3].payload["text"] != "Compacted turn state." {
		t.Fatalf("unexpected mid-turn agy compaction sequence: %+v", events)
	}
}

func TestCursorACPCompactionLifecycle(t *testing.T) {
	var events []recordedCompactionEvent
	mapper := newCursorEventMapper(func(turnID, kind string, payload map[string]interface{}) {
		events = append(events, recordedCompactionEvent{turnID: turnID, kind: kind, payload: payload})
	})

	// Replay during session/load must drop compaction updates.
	mapper.load("cur-1")
	mapper.update(map[string]interface{}{
		"sessionId": "cur-1",
		"update":    map[string]interface{}{"sessionUpdate": "compaction_update", "compactionId": "replayed", "status": "completed"},
	})
	mapper.loaded()
	if len(events) != 0 {
		t.Fatalf("session/load replay emitted compaction events: %+v", events)
	}

	// Subagent compaction updates must be ignored.
	if err := mapper.begin("turn-cur-1"); err != nil {
		t.Fatal(err)
	}
	mapper.update(map[string]interface{}{
		"sessionId": "cur-1",
		"update": map[string]interface{}{
			"sessionUpdate":     "subagent_spawned",
			"subagentSessionId": "sub-1",
			"_meta":             map[string]interface{}{"cursor": map[string]interface{}{"toolCallId": "tc-1"}},
		},
	})
	mapper.update(map[string]interface{}{
		"sessionId": "sub-1",
		"update":    map[string]interface{}{"sessionUpdate": "compaction_update", "compactionId": "sub-cmp", "status": "completed"},
	})
	if len(events) != 0 {
		t.Fatalf("subagent compaction leaked into main session: %+v", events)
	}

	// Main session compaction mid-turn emits normalized events tagged with turnID.
	mapper.update(map[string]interface{}{
		"sessionId": "cur-1",
		"update":    map[string]interface{}{"sessionUpdate": "compaction_update", "compactionId": "cur-cmp-1", "status": "in_progress"},
	})
	mapper.update(map[string]interface{}{
		"sessionId": "cur-1",
		"update":    map[string]interface{}{"sessionUpdate": "compaction_summary_chunk", "compactionId": "cur-cmp-1", "content": map[string]interface{}{"type": "text", "text": "Cursor summary"}},
	})
	mapper.update(map[string]interface{}{
		"sessionId": "cur-1",
		"update":    map[string]interface{}{"sessionUpdate": "compaction_update", "compactionId": "cur-cmp-1", "status": "completed"},
	})
	if len(events) != 3 {
		t.Fatalf("cursor compaction events = %+v, want 3", events)
	}
	for i, ev := range events {
		if ev.turnID != "turn-cur-1" {
			t.Fatalf("event[%d] turnID = %q, want turn-cur-1", i, ev.turnID)
		}
	}
	if events[0].payload["enginePhase"] != enginePhaseCompacting || events[1].payload["subtype"] != "compact_boundary" || events[2].payload["text"] != "Cursor summary" {
		t.Fatalf("unexpected cursor compaction events: %+v", events)
	}

	// Starting compaction and settling the turn without completion clears enginePhase.
	events = nil
	mapper.update(map[string]interface{}{
		"sessionId": "cur-1",
		"update":    map[string]interface{}{"sessionUpdate": "compaction_update", "compactionId": "cur-cmp-2", "status": "in_progress"},
	})
	_, ok := mapper.settle("turn-cur-1", map[string]interface{}{"stopReason": "cancelled"}, nil)
	if !ok {
		t.Fatal("settle returned ok=false")
	}
	sawClear := false
	for _, ev := range events {
		if ev.kind == evSystem && ev.payload["subtype"] == "status" && ev.payload["enginePhase"] == enginePhaseNone {
			sawClear = true
		}
	}
	if !sawClear {
		t.Fatalf("settle did not clear active compaction phase: %+v", events)
	}
}

func TestKimiACPCompactionLifecycle(t *testing.T) {
	var events []recordedCompactionEvent
	emit := func(kind string, payload map[string]interface{}) {
		events = append(events, recordedCompactionEvent{kind: kind, payload: payload})
	}
	var mu sync.Mutex
	var active *kimiActiveTurn
	gauge := &kimiUsageGauge{}
	compaction := newACPUpdateCompactionTracker(emit)

	// Works even when no turn is active (standalone compaction).
	handleKimiNotification("kimi-s1", kimiNotification(t, "kimi-s1", map[string]interface{}{
		"sessionUpdate": "compaction_update",
		"compactionId":  "k-cmp-1",
		"status":        "in_progress",
		"trigger":       "manual",
	}), emit, &mu, &active, gauge, nil, compaction)
	handleKimiNotification("kimi-s1", kimiNotification(t, "kimi-s1", map[string]interface{}{
		"sessionUpdate": "compaction_update",
		"compactionId":  "k-cmp-1",
		"status":        "completed",
		"summary":       []interface{}{map[string]interface{}{"type": "text", "text": "Kimi ACP summary"}},
	}), emit, &mu, &active, gauge, nil, compaction)

	if len(events) != 3 {
		t.Fatalf("kimi acp compaction events = %+v, want 3", events)
	}
	if events[0].payload["enginePhase"] != enginePhaseCompacting || events[1].payload["subtype"] != "compact_boundary" || events[2].payload["text"] != "Kimi ACP summary" {
		t.Fatalf("unexpected kimi acp compaction events: %+v", events)
	}
}

func TestKimiServerCompactionLifecycle(t *testing.T) {
	var events []recordedCompactionEvent
	emit := func(kind string, payload map[string]interface{}) {
		events = append(events, recordedCompactionEvent{kind: kind, payload: payload})
	}
	d := &kimiServerDriver{
		sessionID:  "ks-1",
		emit:       emit,
		observed:   emit,
		gauge:      &kimiUsageGauge{},
		compaction: newACPUpdateCompactionTracker(emit),
	}

	// Subagent compacting state must be ignored.
	d.handleWSEvent(map[string]interface{}{
		"type":       "agent",
		"session_id": "ks-1",
		"agent_id":   "sub-1",
		"compacting": true,
	})
	if len(events) != 0 {
		t.Fatalf("subagent agent.compacting emitted events: %+v", events)
	}

	// 1. Main agent starts compacting -> item.ended completed -> agent compacting: false.
	d.handleWSEvent(map[string]interface{}{
		"type":       "agent",
		"session_id": "ks-1",
		"agent_id":   "main",
		"compacting": true,
	})
	d.handleWSEvent(map[string]interface{}{
		"type":       "item.ended",
		"session_id": "ks-1",
		"agent_id":   "main",
		"item": map[string]interface{}{
			"type":            "system",
			"kind":            "compaction",
			"item_id":         "item-cmp-1",
			"status":          "ended",
			"outcome":         "completed",
			"trigger":         "auto",
			"tokens_before":   98000,
			"tokens_after":    14000,
			"compacted_count": 19,
			"summary":         "Kimi server summary.",
		},
	})
	d.handleWSEvent(map[string]interface{}{
		"type":       "agent",
		"session_id": "ks-1",
		"agent_id":   "main",
		"compacting": false,
	})

	if len(events) != 3 {
		t.Fatalf("kimi server completed compaction events = %+v, want 3 (no redundant clear)", events)
	}
	if events[0].payload["enginePhase"] != enginePhaseCompacting {
		t.Fatalf("event[0] = %+v, want compacting", events[0])
	}
	if events[1].payload["subtype"] != "compact_boundary" || events[1].payload["enginePhase"] != enginePhaseNone {
		t.Fatalf("event[1] = %+v, want compact_boundary/none", events[1])
	}
	meta := mapValue(events[1].payload["compactMetadata"])
	if meta["trigger"] != "auto" || meta["preTokens"] != 98000 || meta["postTokens"] != 14000 || meta["compactedCount"] != 19 {
		t.Fatalf("unexpected kimi server compactMetadata: %+v", meta)
	}
	if events[2].payload["subtype"] != "compact_summary" || events[2].payload["text"] != "Kimi server summary." {
		t.Fatalf("event[2] = %+v, want compact_summary", events[2])
	}

	// 2. Failed compaction clears enginePhase without emitting compact_boundary.
	events = nil
	d.handleWSEvent(map[string]interface{}{
		"type":       "agent",
		"session_id": "ks-1",
		"agent_id":   "main",
		"compacting": true,
	})
	d.handleWSEvent(map[string]interface{}{
		"type":       "item.ended",
		"session_id": "ks-1",
		"agent_id":   "main",
		"item": map[string]interface{}{
			"type":    "system",
			"kind":    "compaction",
			"item_id": "item-cmp-2",
			"status":  "ended",
			"outcome": "failed",
			"trigger": "manual",
			"error":   map[string]interface{}{"code": "compaction.failed", "message": "upstream 503"},
		},
	})
	if len(events) != 2 {
		t.Fatalf("kimi server failed compaction events = %+v, want 2", events)
	}
	if events[1].payload["subtype"] != "status" || events[1].payload["enginePhase"] != enginePhaseNone {
		t.Fatalf("failed event = %+v, want status/none", events[1])
	}
	if coordinatorContextBoundaryEvent(events[1].kind, events[1].payload) {
		t.Fatal("failed kimi compaction must not emit a coordinator boundary")
	}
}

func TestDshCompactionBridgeAndMapper(t *testing.T) {
	// 1. Validate the embedded orbit-steer plugin JS compiles cleanly with Node if available.
	if nodePath, err := exec.LookPath("node"); err == nil {
		tmpPlugin := filepath.Join(t.TempDir(), "orbit-steer.mjs")
		if err := os.WriteFile(tmpPlugin, []byte(dshSteerPlugin), 0o600); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command(nodePath, "--check", tmpPlugin).CombinedOutput(); err != nil {
			t.Fatalf("dshSteerPlugin failed node --check: %v\n%s", err, out)
		}
	}

	// 2. Test dshSteerClient.subscribeCompaction + dshEventMapper deduplication end-to-end.
	token := "dsh-compact-test-token"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if r.URL.Path != "/events" || r.URL.Query().Get("sessionId") != "dsh-s1" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/x-ndjson")
		flusher, _ := w.(http.Flusher)
		writeLine := func(v map[string]interface{}) {
			b, _ := json.Marshal(v)
			_, _ = w.Write(append(b, '\n'))
			if flusher != nil {
				flusher.Flush()
			}
		}
		writeLine(map[string]interface{}{
			"sessionUpdate": "compaction_update",
			"compactionId":  "dsh-cmp-1",
			"status":        "in_progress",
			"trigger":       "auto",
		})
		writeLine(map[string]interface{}{
			"sessionUpdate": "compaction_update",
			"compactionId":  "dsh-cmp-1",
			"status":        "completed",
			"trigger":       "auto",
			"tokensBefore":  84000,
			"summary":       "DSH bridged compaction summary.",
		})
		<-r.Context().Done()
	}))
	defer srv.Close()

	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatal(err)
	}
	infoFile := filepath.Join(t.TempDir(), "orbit-steer.json")
	if err := os.WriteFile(infoFile, []byte(`{"port":`+strconv.Itoa(port)+`}`), 0o600); err != nil {
		t.Fatal(err)
	}
	client := &dshSteerClient{token: token, infoFile: infoFile, http: srv.Client()}

	var mu sync.Mutex
	var events []recordedCompactionEvent
	done := make(chan struct{})
	mapper := newDshEventMapper("dsh-s1", func(turnID, kind string, payload map[string]interface{}) {
		mu.Lock()
		events = append(events, recordedCompactionEvent{turnID: turnID, kind: kind, payload: payload})
		n := len(events)
		mu.Unlock()
		if n == 3 {
			select {
			case <-done:
			default:
				close(done)
			}
		}
	})
	if err := mapper.begin("turn-dsh-1"); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	stop := client.subscribeCompaction(ctx, "dsh-s1", mapper.handleCompaction)
	defer stop()

	select {
	case <-done:
	case <-ctx.Done():
		t.Fatalf("timed out waiting for bridged DSH compaction events; got %+v", events)
	}
	stop()

	// If ACP also delivers the exact same completed compactionId later, mapper deduplicates it.
	if err := mapper.update(map[string]interface{}{
		"sessionId": "dsh-s1",
		"update": map[string]interface{}{
			"sessionUpdate": "compaction_update",
			"compactionId":  "dsh-cmp-1",
			"status":        "completed",
			"summary":       "duplicate",
		},
	}); err != nil {
		t.Fatal(err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(events) != 3 {
		t.Fatalf("got %d DSH compaction events, want 3: %+v", len(events), events)
	}
	if events[0].turnID != "turn-dsh-1" || events[0].payload["enginePhase"] != enginePhaseCompacting {
		t.Fatalf("event[0] = %+v", events[0])
	}
	if events[1].payload["subtype"] != "compact_boundary" || events[1].payload["runtimeSessionId"] != "dsh-s1" {
		t.Fatalf("event[1] = %+v", events[1])
	}
	meta := mapValue(events[1].payload["compactMetadata"])
	if meta["preTokens"] != 84000 || meta["trigger"] != "auto" {
		t.Fatalf("DSH compactMetadata = %+v", meta)
	}
	if events[2].payload["subtype"] != "compact_summary" || events[2].payload["text"] != "DSH bridged compaction summary." {
		t.Fatalf("event[2] = %+v", events[2])
	}
}
