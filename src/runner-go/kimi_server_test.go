package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestKimiServerModeAndConfigMapping(t *testing.T) {
	cases := []struct {
		mode     string
		wantPerm string
		wantPlan bool
	}{
		{"plan", "manual", true},
		{"auto", "auto", false},
		{"bypassPermissions", "yolo", false},
		{"dontAsk", "manual", false},
		{"acceptEdits", "manual", false},
		{"default", "manual", false},
		{"", "manual", false},
	}
	for _, tc := range cases {
		perm, plan := kimiServerModesForPermission(tc.mode)
		if perm != tc.wantPerm || plan != tc.wantPlan {
			t.Errorf("mode %q => (%q, %v), want (%q, %v)", tc.mode, perm, plan, tc.wantPerm, tc.wantPlan)
		}
	}

	// KIMI_MODEL_* suppresses explicit agent.Model so the env-backed alias stays selected.
	cfgEnv := kimiServerAgentConfig(AgentExecConfig{
		Model:          "kimi-k3",
		Effort:         "high",
		PermissionMode: "auto",
		Env: map[string]string{
			"KIMI_MODEL_NAME":    "fake-model",
			"KIMI_MODEL_API_KEY": "sk-test",
		},
	}, "high")
	if _, hasModel := cfgEnv["model"]; hasModel {
		t.Fatalf("expected env-backed model to omit agent_config.model, got %+v", cfgEnv)
	}
	if cfgEnv["thinking"] != "high" || cfgEnv["permission_mode"] != "auto" || cfgEnv["plan_mode"] != false {
		t.Fatalf("unexpected env agent_config: %+v", cfgEnv)
	}

	// MCP config record carries stdio, http, sse, and orbit into mcp.json.
	mcp := kimiServerMCPConfigRecord(AgentExecConfig{
		McpConfig: map[string]interface{}{
			"local": map[string]interface{}{"command": "/bin/tool", "args": []string{"--serve"}},
			"docs":  map[string]interface{}{"url": "https://example.test/mcp", "headers": map[string]string{"X-Key": "abc"}},
			"feed":  map[string]interface{}{"type": "sse", "url": "https://example.test/sse"},
		},
	}, "/usr/local/bin/orbit")
	if _, ok := mcp["orbit"]; !ok {
		t.Fatalf("missing orbit MCP server in %+v", mcp)
	}
	if _, ok := mcp["local"]; !ok {
		t.Fatalf("missing stdio MCP server in %+v", mcp)
	}
	docs := mapValue(mcp["docs"])
	if docs == nil || docs["transport"] != "http" || docs["url"] != "https://example.test/mcp" {
		t.Fatalf("unexpected http MCP entry: %+v", docs)
	}
	feed := mapValue(mcp["feed"])
	if feed == nil || feed["transport"] != "sse" || feed["url"] != "https://example.test/sse" {
		t.Fatalf("unexpected sse MCP entry: %+v", feed)
	}
}

func TestKimiServerSteerFailureClassification(t *testing.T) {
	cases := []struct {
		err       error
		code      string
		requeue   bool
		retryable bool
	}{
		{errKimiSteerDuplicate, "E-DUPLICATE", false, false},
		{errNoTurnToSteer, "E-NO-ACTIVE-TURN", true, true},
		{errKimiSteerTargetExpired, "E-TARGET-MISMATCH", true, true},
		{errKimiSteerWaitingApproval, "E-WAITING-APPROVAL", true, true},
		{errKimiSteerEngineGone, "E-ENGINE-GONE", true, true},
		{errKimiSteerDropped, "E-TURN-ENDED", true, true},
		{errors.New("boom"), "E-STEER-FAILED", false, true},
	}
	for _, tc := range cases {
		got := classifyKimiServerSteerFailure(tc.err)
		if got.code != tc.code || got.requeue != tc.requeue || got.retryable != tc.retryable {
			t.Errorf("classify(%v) = %+v, want code=%q requeue=%v retryable=%v", tc.err, got, tc.code, tc.requeue, tc.retryable)
		}
	}
}

func TestKimiServerInteractionHelpers(t *testing.T) {
	// Single-plan review maps to ExitPlanMode.
	tool, input, hasChoices, ok := kimiServerPlanReviewCard(map[string]interface{}{
		"tool_name": "ExitPlanMode",
		"tool_input_display": map[string]interface{}{
			"kind": "plan_review",
			"plan": "1. Do X\n2. Do Y",
		},
	})
	if !ok || tool != "ExitPlanMode" || hasChoices || input["plan"] != "1. Do X\n2. Do Y" {
		t.Fatalf("single plan card = (%q, %+v, %v, %v)", tool, input, hasChoices, ok)
	}

	// Multi-option plan review maps to AskUserQuestion.
	tool, input, hasChoices, ok = kimiServerPlanReviewCard(map[string]interface{}{
		"tool_name": "ExitPlanMode",
		"tool_input_display": map[string]interface{}{
			"kind": "plan_review",
			"plan": "Pick an approach",
			"options": []interface{}{
				map[string]interface{}{"label": "Option A", "description": "Fast"},
				map[string]interface{}{"label": "Option B", "description": "Safe"},
			},
		},
	})
	if !ok || tool != "AskUserQuestion" || !hasChoices {
		t.Fatalf("multi-choice plan card = (%q, %+v, %v, %v)", tool, input, hasChoices, ok)
	}

	// Question card and answer mapping.
	_, metas := kimiServerQuestionCard([]interface{}{
		map[string]interface{}{
			"id":       "q1",
			"question": "Pick a color?",
			"options": []interface{}{
				map[string]interface{}{"id": "opt_r", "label": "Red"},
				map[string]interface{}{"id": "opt_b", "label": "Blue"},
			},
		},
	})
	resp := kimiServerQuestionResponseBody(metas, &ApprovalDecisionResponse{
		Status:  "ALLOWED",
		Answers: map[string][]string{"Pick a color?": {"Blue"}},
	})
	answers := mapValue(resp["answers"])
	q1 := mapValue(answers["q1"])
	if q1 == nil || q1["kind"] != "single" || q1["option_id"] != "opt_b" {
		t.Fatalf("unexpected question answer body: %+v", resp)
	}

	dismissed := kimiServerQuestionResponseBody(metas, &ApprovalDecisionResponse{Status: "DENIED"})
	if dismissed["dismissed"] != true {
		t.Fatalf("expected dismissed=true on denial, got %+v", dismissed)
	}

	// Automatic decisions: acceptEdits approves Edit, dontAsk rejects Bash.
	if dec, ok := kimiServerAutomaticDecision(&ClaimedSession{
		Agent: AgentExecConfig{PermissionMode: "acceptEdits"},
	}, "Edit", map[string]interface{}{}); !ok || dec != "approved" {
		t.Fatalf("acceptEdits Edit = (%q, %v), want (approved, true)", dec, ok)
	}
	if dec, ok := kimiServerAutomaticDecision(&ClaimedSession{
		Agent: AgentExecConfig{PermissionMode: "dontAsk"},
	}, "Bash", map[string]interface{}{"command": "rm -rf /tmp/x"}); !ok || dec != "rejected" {
		t.Fatalf("dontAsk Bash = (%q, %v), want (rejected, true)", dec, ok)
	}
}

func TestKimiServerEngineWiring(t *testing.T) {
	rt := providerRuntimeFor(providerKimi)
	if rt.transport != transportJSONRPC || !rt.steersMidTurn || rt.steerCapability != sessionKimiSteerV1 {
		t.Fatalf("kimi runtime = %+v, want json-rpc + steersMidTurn + %q", rt, sessionKimiSteerV1)
	}
	if !strings.Contains(","+runnerCapabilitiesV1+",", ","+sessionKimiSteerV1+",") {
		t.Fatalf("runnerCapabilitiesV1 %q missing %q", runnerCapabilitiesV1, sessionKimiSteerV1)
	}
}

// --- Real `kimi server --json` integration harness against an in-process mock LLM ---

type kimiMockLLMHandler func(w http.ResponseWriter, req kimiMockChatReq, callIdx int)

type kimiMockChatReq struct {
	Messages []struct {
		Role    string          `json:"role"`
		Content json.RawMessage `json:"content"`
	} `json:"messages"`
}

func (r kimiMockChatReq) userTexts() []string {
	var out []string
	for _, m := range r.Messages {
		if m.Role != "user" {
			continue
		}
		var text string
		if json.Unmarshal(m.Content, &text) != nil {
			var parts []struct {
				Text string `json:"text"`
			}
			_ = json.Unmarshal(m.Content, &parts)
			for _, p := range parts {
				text += p.Text
			}
		}
		trimmed := strings.TrimSpace(text)
		if strings.HasPrefix(trimmed, "<system-reminder>") {
			continue
		}
		if _, after, ok := strings.Cut(trimmed, "</orbit-agent-instructions>"); ok {
			trimmed = strings.TrimSpace(after)
		}
		if trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

type kimiMockLLMServer struct {
	server *httptest.Server
	mu     sync.Mutex
	calls  []kimiMockChatReq
	script []kimiMockLLMHandler
}

func newKimiMockLLMServer(t *testing.T) *kimiMockLLMServer {
	t.Helper()
	m := &kimiMockLLMServer{}
	m.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req kimiMockChatReq
		if r.Method != http.MethodPost || json.NewDecoder(r.Body).Decode(&req) != nil {
			http.NotFound(w, r)
			return
		}
		m.mu.Lock()
		idx := len(m.calls)
		m.calls = append(m.calls, req)
		var fn kimiMockLLMHandler
		if len(m.script) > 0 {
			fn = m.script[0]
			m.script = m.script[1:]
		}
		m.mu.Unlock()
		if fn == nil {
			fn = kimiMockTextReply("DEFAULT_OK", "")
		}
		fn(w, req, idx)
	}))
	t.Cleanup(m.server.Close)
	return m
}

func (m *kimiMockLLMServer) push(fns ...kimiMockLLMHandler) {
	m.mu.Lock()
	m.script = append(m.script, fns...)
	m.mu.Unlock()
}

func (m *kimiMockLLMServer) callCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.calls)
}

func (m *kimiMockLLMServer) call(i int) kimiMockChatReq {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.calls[i]
}

func writeKimiSSEChunk(w http.ResponseWriter, delta map[string]interface{}, finish interface{}, usage map[string]interface{}) {
	obj := map[string]interface{}{
		"id":      "chatcmpl-test",
		"object":  "chat.completion.chunk",
		"created": 1,
		"model":   "fake-model",
		"choices": []interface{}{
			map[string]interface{}{"index": 0, "delta": delta, "finish_reason": finish},
		},
	}
	if usage != nil {
		obj["usage"] = usage
	}
	b, _ := json.Marshal(obj)
	_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
}

func kimiMockTextReply(text, reasoning string) kimiMockLLMHandler {
	return func(w http.ResponseWriter, _ kimiMockChatReq, _ int) {
		w.Header().Set("Content-Type", "text/event-stream")
		writeKimiSSEChunk(w, map[string]interface{}{"role": "assistant", "content": ""}, nil, nil)
		if reasoning != "" {
			writeKimiSSEChunk(w, map[string]interface{}{"reasoning_content": reasoning}, nil, nil)
		}
		writeKimiSSEChunk(w, map[string]interface{}{"content": text}, nil, nil)
		writeKimiSSEChunk(w, map[string]interface{}{}, "stop", map[string]interface{}{
			"prompt_tokens": 50, "completion_tokens": 10, "total_tokens": 60,
		})
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}
}

func kimiMockToolCallReply(name string, args map[string]interface{}, callID, reasoning, preText string) kimiMockLLMHandler {
	return func(w http.ResponseWriter, _ kimiMockChatReq, _ int) {
		argsJSON, _ := json.Marshal(args)
		w.Header().Set("Content-Type", "text/event-stream")
		writeKimiSSEChunk(w, map[string]interface{}{"role": "assistant", "content": ""}, nil, nil)
		if reasoning != "" {
			writeKimiSSEChunk(w, map[string]interface{}{"reasoning_content": reasoning}, nil, nil)
		}
		if preText != "" {
			writeKimiSSEChunk(w, map[string]interface{}{"content": preText}, nil, nil)
		}
		writeKimiSSEChunk(w, map[string]interface{}{
			"tool_calls": []interface{}{
				map[string]interface{}{
					"index": 0,
					"id":    callID,
					"type":  "function",
					"function": map[string]interface{}{
						"name":      name,
						"arguments": string(argsJSON),
					},
				},
			},
		}, nil, nil)
		writeKimiSSEChunk(w, map[string]interface{}{}, "tool_calls", map[string]interface{}{
			"prompt_tokens": 80, "completion_tokens": 15, "total_tokens": 95,
		})
		_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	}
}

func requireRealKimiCLI(t *testing.T) string {
	t.Helper()
	if os.Getenv("ORBIT_REAL_KIMI") != "1" {
		t.Skip("set ORBIT_REAL_KIMI=1 to run real Kimi CLI integration tests")
	}
	bin, err := exec.LookPath(providerKimi)
	if err != nil {
		t.Skip("kimi CLI not found on PATH; skipping real-CLI integration test")
	}
	return bin
}

type kimiServerTestHarness struct {
	t           *testing.T
	ctx         context.Context
	cancel      context.CancelFunc
	inbox       chan RunInboxResponse
	completions chan TurnCompleteRequest
	done        chan string

	evMu   sync.Mutex
	events []struct {
		turnID  string
		typ     string
		payload map[string]interface{}
	}
	// held are the turns whose completion answers only once its channel closes, under evMu (holdCompletion).
	held           map[string]chan struct{}
	approvalMu     sync.Mutex
	approvalSeen   chan map[string]interface{}
	approvalAnswer chan ApprovalDecisionResponse

	attMu       sync.Mutex
	attachments map[string][]byte
}

func (h *kimiServerTestHarness) setAttachment(id string, data []byte) {
	h.attMu.Lock()
	defer h.attMu.Unlock()
	if h.attachments == nil {
		h.attachments = map[string][]byte{}
	}
	h.attachments[id] = data
}

func (h *kimiServerTestHarness) serveAttachment(w http.ResponseWriter, r *http.Request) bool {
	const marker = "/attachments/"
	idx := strings.Index(r.URL.Path, marker)
	if idx < 0 {
		return false
	}
	attID := r.URL.Path[idx+len(marker):]
	h.attMu.Lock()
	data, ok := h.attachments[attID]
	h.attMu.Unlock()
	if !ok {
		http.NotFound(w, r)
		return true
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	_, _ = w.Write(data)
	return true
}

func startRealKimiServerHarness(t *testing.T, llm *kimiMockLLMServer, kimiHome, execDir, runtimeID, permMode string) *kimiServerTestHarness {
	t.Helper()
	requireRealKimiCLI(t)
	h := &kimiServerTestHarness{
		t:              t,
		inbox:          make(chan RunInboxResponse, 16),
		completions:    make(chan TurnCompleteRequest, 16),
		done:           make(chan string, 1),
		approvalSeen:   make(chan map[string]interface{}, 8),
		approvalAnswer: make(chan ApprovalDecisionResponse, 8),
	}
	h.ctx, h.cancel = context.WithTimeout(context.Background(), 90*time.Second)
	t.Cleanup(h.cancel)

	control := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/inbox"):
			select {
			case resp := <-h.inbox:
				_ = json.NewEncoder(w).Encode(resp)
			case <-time.After(200 * time.Millisecond):
				_, _ = w.Write([]byte(`{}`))
			case <-r.Context().Done():
			}
		case strings.HasSuffix(r.URL.Path, "/approvals") && r.Method == http.MethodPost:
			var body map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&body)
			select {
			case h.approvalSeen <- body:
			default:
			}
			_, _ = w.Write([]byte(`{"id":"appr-1"}`))
		case strings.Contains(r.URL.Path, "/approvals/"):
			select {
			case dec := <-h.approvalAnswer:
				_ = json.NewEncoder(w).Encode(dec)
			case <-time.After(200 * time.Millisecond):
				_, _ = w.Write([]byte(`{"status":"PENDING"}`))
			case <-r.Context().Done():
			}
		case h.serveAttachment(w, r):
		default:
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	t.Cleanup(control.Close)

	scratch := t.TempDir()
	job := &ClaimedSession{
		SessionID:        "kimi-srv-test",
		SessionUUID:      "kimi-srv-test",
		Provider:         providerKimi,
		RuntimeSessionID: runtimeID,
		Agent: AgentExecConfig{
			Provider:       providerKimi,
			PermissionMode: permMode,
			Env: map[string]string{
				"KIMI_CODE_HOME":           kimiHome,
				"KIMI_MODEL_NAME":          "fake-model",
				"KIMI_MODEL_API_KEY":       "sk-test",
				"KIMI_MODEL_PROVIDER_TYPE": "kimi",
				"KIMI_MODEL_BASE_URL":      llm.server.URL + "/v1",
				testOrbitMCPEnv:            "1",
			},
		},
	}

	record := func(turnID, typ string, payload map[string]interface{}) {
		h.evMu.Lock()
		h.events = append(h.events, struct {
			turnID  string
			typ     string
			payload map[string]interface{}
		}{turnID: turnID, typ: typ, payload: payload})
		h.evMu.Unlock()
	}

	go func() {
		status, _, _ := runKimiServerSessionProcess(
			h.ctx, h.ctx, NewTransport(control.URL, "runner-token"),
			job, "1", execDir, scratch,
			func(typ string, payload map[string]interface{}) { record("", typ, payload) },
			func(turnID, typ string, payload map[string]interface{}) { record(turnID, typ, payload) },
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error {
				h.completions <- req
				h.awaitHeld(req.TurnID)
				return nil
			},
			func(context.Context) bool { return true },
			func(err error) { t.Errorf("unexpected lease loss: %v", err) },
		)
		h.done <- status
	}()

	// Wait for init event so the server is ready before sending prompts.
	h.waitForEvent(45*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
		return typ == evSystem && p["subtype"] == "init"
	})
	return h
}

func (h *kimiServerTestHarness) waitForEvent(timeout time.Duration, pred func(turnID, typ string, payload map[string]interface{}) bool) {
	h.t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		h.evMu.Lock()
		for _, e := range h.events {
			if pred(e.turnID, e.typ, e.payload) {
				h.evMu.Unlock()
				return
			}
		}
		h.evMu.Unlock()
		time.Sleep(25 * time.Millisecond)
	}
	h.evMu.Lock()
	var dump []string
	for _, e := range h.events {
		dump = append(dump, fmt.Sprintf("%s:%v", e.typ, e.payload))
	}
	h.evMu.Unlock()
	h.t.Fatalf("timed out waiting for expected event; events=%v", dump)
}

func (h *kimiServerTestHarness) waitCompletion(timeout time.Duration) TurnCompleteRequest {
	h.t.Helper()
	select {
	case req := <-h.completions:
		return req
	case <-time.After(timeout):
		h.t.Fatalf("timed out waiting for turn completion")
		return TurnCompleteRequest{}
	}
}

// holdCompletion has the completion of turnID wait for its answer until release is called, as one does while the
// control plane cannot be reached.
func (h *kimiServerTestHarness) holdCompletion(turnID string) (release func()) {
	answered := make(chan struct{})
	h.evMu.Lock()
	defer h.evMu.Unlock()
	if h.held == nil {
		h.held = map[string]chan struct{}{}
	}
	h.held[turnID] = answered
	return func() { close(answered) }
}

func (h *kimiServerTestHarness) awaitHeld(turnID string) {
	h.evMu.Lock()
	answered := h.held[turnID]
	h.evMu.Unlock()
	if answered != nil {
		select {
		case <-answered:
		case <-h.ctx.Done():
		}
	}
}

func (h *kimiServerTestHarness) endAndWait() {
	h.t.Helper()
	h.inbox <- RunInboxResponse{TurnID: "end-turn", Kind: "end"}
	select {
	case <-h.done:
	case <-time.After(15 * time.Second):
		h.cancel()
		<-h.done
	}
}

func TestKimiServerRealMidTurnSteerDuringToolExecution(t *testing.T) {
	llm := newKimiMockLLMServer(t)
	llm.push(
		kimiMockToolCallReply("Bash", map[string]interface{}{"command": "sleep 1.2 && echo TOOL_OK"}, "call_s1", "thinking first", "running tool"),
		kimiMockTextReply("STEER_FOLLOWED_OK", ""),
	)
	h := startRealKimiServerHarness(t, llm, t.TempDir(), t.TempDir(), "", "auto")
	defer h.endAndWait()

	h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "start slow tool"}
	// Wait until the tool_call event is emitted, then steer mid-turn.
	h.waitForEvent(15*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
		return typ == evToolUse && p["name"] == "Bash"
	})
	h.inbox <- RunInboxResponse{
		TurnID:       "steer-1",
		Kind:         "steer",
		Content:      "SWITCH_TO_PLAN_B",
		TargetTurnID: "turn-1",
		SteerRequeue: true,
	}

	var gotSteer, gotBase *TurnCompleteRequest
	for i := 0; i < 2; i++ {
		c := h.waitCompletion(20 * time.Second)
		cp := c
		switch c.TurnID {
		case "steer-1":
			gotSteer = &cp
		case "turn-1":
			gotBase = &cp
		default:
			t.Fatalf("unexpected completion turnID %q: %+v", c.TurnID, c)
		}
	}
	if gotSteer == nil || gotSteer.Status != stSucceeded || gotSteer.Subtype != subtypeSteer {
		t.Fatalf("steer completion = %+v, want succeeded steer", gotSteer)
	}
	if gotBase == nil || gotBase.Status != stSucceeded || !strings.Contains(gotBase.Result, "STEER_FOLLOWED_OK") {
		t.Fatalf("base turn completion = %+v, want succeeded containing STEER_FOLLOWED_OK", gotBase)
	}
	// Verify the second LLM call received the steered user message.
	if llm.callCount() < 2 {
		t.Fatalf("expected >= 2 LLM calls, got %d", llm.callCount())
	}
	joined := strings.Join(llm.call(1).userTexts(), "\n")
	if !strings.Contains(joined, "SWITCH_TO_PLAN_B") {
		t.Fatalf("continuation LLM call did not see steer text; userTexts=%q", joined)
	}
}

func TestKimiServerRealMidTurnSteerDuringStreamingAndChained(t *testing.T) {
	llm := newKimiMockLLMServer(t)
	streamStarted := make(chan struct{})
	// Call 0: slow streaming response that holds open for 4s unless aborted by steer #1.
	llm.push(
		func(w http.ResponseWriter, _ kimiMockChatReq, _ int) {
			w.Header().Set("Content-Type", "text/event-stream")
			writeKimiSSEChunk(w, map[string]interface{}{"role": "assistant", "content": ""}, nil, nil)
			writeKimiSSEChunk(w, map[string]interface{}{"content": "PARTIAL_STREAM "}, nil, nil)
			select {
			case <-streamStarted:
			default:
				close(streamStarted)
			}
			select {
			case <-time.After(4 * time.Second):
			}
			writeKimiSSEChunk(w, map[string]interface{}{"content": "UNREACHED"}, nil, nil)
			writeKimiSSEChunk(w, map[string]interface{}{}, "stop", nil)
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
		},
		// Call 1 (after steer #1 aborts call 0): runs a tool so steer #2 can chain into it.
		kimiMockToolCallReply("Bash", map[string]interface{}{"command": "sleep 0.8 && echo STEP2"}, "call_s2", "", ""),
		// Call 2 (after steer #2): finishes cleanly.
		kimiMockTextReply("CHAINED_DOUBLE_STEER_DONE", ""),
	)

	h := startRealKimiServerHarness(t, llm, t.TempDir(), t.TempDir(), "", "auto")
	defer h.endAndWait()

	h.inbox <- RunInboxResponse{TurnID: "turn-chain", Kind: "message", Content: "begin slow stream"}
	select {
	case <-streamStarted:
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for slow LLM stream to start")
	}
	h.waitForEvent(10*time.Second, func(_ string, typ string, _ map[string]interface{}) bool {
		return typ == evTextDelta
	})

	t0 := time.Now()
	h.inbox <- RunInboxResponse{
		TurnID:       "steer-a",
		Kind:         "steer",
		Content:      "ABORT_STREAM_STEER_1",
		TargetTurnID: "turn-chain",
		SteerRequeue: true,
	}
	c1 := h.waitCompletion(10 * time.Second)
	if c1.TurnID != "steer-a" || c1.Status != stSucceeded || c1.Subtype != subtypeSteer {
		t.Fatalf("first steer completion = %+v, want steer-a succeeded", c1)
	}
	if elapsed := time.Since(t0); elapsed > 3*time.Second {
		t.Fatalf("stream steer took %v; expected immediate abort of 4s stream", elapsed)
	}

	// Wait for the continuation turn's Bash tool to start, then send chained steer #2.
	h.waitForEvent(15*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
		return typ == evToolUse && p["name"] == "Bash"
	})
	h.inbox <- RunInboxResponse{
		TurnID:       "steer-b",
		Kind:         "steer",
		Content:      "CHAINED_STEER_2",
		TargetTurnID: "turn-chain",
		SteerRequeue: true,
	}

	var gotB, gotBase *TurnCompleteRequest
	for i := 0; i < 2; i++ {
		c := h.waitCompletion(15 * time.Second)
		cp := c
		switch c.TurnID {
		case "steer-b":
			gotB = &cp
		case "turn-chain":
			gotBase = &cp
		default:
			t.Fatalf("unexpected completion %+v", c)
		}
	}
	if gotB == nil || gotB.Status != stSucceeded || gotB.Subtype != subtypeSteer {
		t.Fatalf("second steer = %+v, want succeeded steer", gotB)
	}
	if gotBase == nil || gotBase.Status != stSucceeded || !strings.Contains(gotBase.Result, "CHAINED_DOUBLE_STEER_DONE") {
		t.Fatalf("base turn = %+v, want CHAINED_DOUBLE_STEER_DONE", gotBase)
	}
}

func TestKimiServerRealSteerBlockedOnApprovalAndIdleMismatchRequeues(t *testing.T) {
	llm := newKimiMockLLMServer(t)
	llm.push(
		kimiMockToolCallReply("Bash", map[string]interface{}{"command": "rm -f /tmp/kimi_orbit_test_nonexistent_xyz"}, "call_appr", "", ""),
		kimiMockTextReply("APPROVED_AND_DONE", ""),
	)
	h := startRealKimiServerHarness(t, llm, t.TempDir(), t.TempDir(), "", "default")
	defer h.endAndWait()

	// 1. Steer while idle -> must requeue cleanly without hitting LLM.
	h.inbox <- RunInboxResponse{
		TurnID:       "steer-idle",
		Kind:         "steer",
		Content:      "nobody home",
		TargetTurnID: "turn-0",
		SteerRequeue: true,
	}
	cIdle := h.waitCompletion(10 * time.Second)
	if cIdle.TurnID != "steer-idle" || cIdle.Subtype != subtypeSteerRequeue {
		t.Fatalf("idle steer = %+v, want subtype=%q", cIdle, subtypeSteerRequeue)
	}
	if llm.callCount() != 0 {
		t.Fatalf("idle steer must not invoke LLM, got %d calls", llm.callCount())
	}

	// 2. Start a turn that triggers an approval card in manual mode.
	h.inbox <- RunInboxResponse{TurnID: "turn-appr", Kind: "message", Content: "run gated rm"}
	select {
	case card := <-h.approvalSeen:
		if card["toolName"] != "Bash" {
			t.Fatalf("approval card = %+v, want Bash", card)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for approval card")
	}

	// 3. Target mismatch while active -> must requeue.
	h.inbox <- RunInboxResponse{
		TurnID:       "steer-wrong-target",
		Kind:         "steer",
		Content:      "wrong target",
		TargetTurnID: "turn-other",
		SteerRequeue: true,
	}
	cMis := h.waitCompletion(10 * time.Second)
	if cMis.TurnID != "steer-wrong-target" || cMis.Subtype != subtypeSteerRequeue {
		t.Fatalf("mismatch steer = %+v, want subtype=%q", cMis, subtypeSteerRequeue)
	}

	// 4. Steer while waiting on pending approval -> must requeue immediately (E-WAITING-APPROVAL).
	h.inbox <- RunInboxResponse{
		TurnID:       "steer-during-approval",
		Kind:         "steer",
		Content:      "wait for approval",
		TargetTurnID: "turn-appr",
		SteerRequeue: true,
	}
	cWait := h.waitCompletion(10 * time.Second)
	if cWait.TurnID != "steer-during-approval" || cWait.Subtype != subtypeSteerRequeue {
		t.Fatalf("approval-blocked steer = %+v, want subtype=%q", cWait, subtypeSteerRequeue)
	}

	// 5. Approve the card -> original turn completes cleanly.
	h.approvalAnswer <- ApprovalDecisionResponse{Status: "ALLOWED"}
	cBase := h.waitCompletion(15 * time.Second)
	if cBase.TurnID != "turn-appr" || cBase.Status != stSucceeded || !strings.Contains(cBase.Result, "APPROVED_AND_DONE") {
		t.Fatalf("approved turn = %+v, want APPROVED_AND_DONE", cBase)
	}
}

func TestKimiServerRealInterruptAndResumeLegacyACPConversation(t *testing.T) {
	bin := requireRealKimiCLI(t)
	llm := newKimiMockLLMServer(t)
	kimiHome := t.TempDir()
	workDir := t.TempDir()

	// Step 1: Create a legacy conversation using `kimi acp`, through a per-session home as the ACP driver ran it
	// (kimi_acp.go: the real home's stores, then an overlay under the run's scratch dir, removed when the run ends).
	// The server below resumes it through an overlay of its own, after that one is gone — production's path for a
	// conversation's first resume over the server transport.
	if err := ensureKimiHomeStores(kimiHome); err != nil {
		t.Fatal(err)
	}
	acpHome, err := prepareKimiHomeOverlay(t.TempDir(), kimiHome)
	if err != nil {
		t.Fatal(err)
	}
	llm.push(kimiMockTextReply("ACP_TURN_ONE_OK", ""))
	acpCtx, acpCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer acpCancel()
	cmd := exec.CommandContext(acpCtx, bin, "acp")
	cmd.Dir = workDir
	cmd.Env = append(os.Environ(),
		"KIMI_CODE_HOME="+acpHome,
		"KIMI_MODEL_NAME=fake-model",
		"KIMI_MODEL_API_KEY=sk-test",
		"KIMI_MODEL_PROVIDER_TYPE=kimi",
		"KIMI_MODEL_BASE_URL="+llm.server.URL+"/v1",
	)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 0, 1024*1024), 4*1024*1024)
	rpc := func(id int, method string, params map[string]interface{}) map[string]interface{} {
		t.Helper()
		b, _ := json.Marshal(map[string]interface{}{"jsonrpc": "2.0", "id": id, "method": method, "params": params})
		_, _ = stdin.Write(append(b, '\n'))
		for sc.Scan() {
			var msg map[string]interface{}
			if json.Unmarshal(sc.Bytes(), &msg) != nil {
				continue
			}
			if toInt(msg["id"]) == id {
				return mapValue(msg["result"])
			}
		}
		t.Fatalf("kimi acp EOF waiting for %s", method)
		return nil
	}
	rpc(1, "initialize", map[string]interface{}{"protocolVersion": 1, "clientCapabilities": map[string]interface{}{}, "clientInfo": map[string]interface{}{"name": "test", "version": "0.1"}})
	rpc(2, "authenticate", map[string]interface{}{"methodId": "login"})
	newRes := rpc(3, "session/new", map[string]interface{}{"cwd": workDir, "mcpServers": []interface{}{}})
	legacySID := firstString(newRes, "sessionId")
	if legacySID == "" {
		t.Fatalf("kimi acp session/new returned no sessionId: %+v", newRes)
	}
	rpc(4, "session/prompt", map[string]interface{}{
		"sessionId": legacySID,
		"prompt":    []map[string]interface{}{{"type": "text", "text": "LEGACY_ACP_SECRET_TOKEN"}},
	})
	_ = stdin.Close()
	acpCancel()
	_ = cmd.Wait()
	if err := removeKimiHomeOverlay(acpHome); err != nil {
		t.Fatal(err)
	}
	dir := kimiSessionDirIn(kimiHome, legacySID)
	if dir == "" {
		t.Fatalf("legacy conversation %s is not in the real Kimi home %s: the overlay kept it", legacySID, kimiHome)
	}
	if state, err := os.ReadFile(kimiSessionStatePath(dir)); err == nil && strings.Contains(string(state), acpHome) {
		t.Logf("legacy conversation's record names the removed ACP overlay %s, as production's did", acpHome)
	}

	// Step 2: Resume the legacy ACP session in `kimi server` and verify history + :cancel!
	llm.push(
		kimiMockTextReply("RESUMED_FROM_ACP_OK", ""),
		kimiMockToolCallReply("Bash", map[string]interface{}{"command": "sleep 10"}, "call_long", "", ""),
		kimiMockTextReply("ALIVE_AFTER_CANCEL", ""),
	)
	h := startRealKimiServerHarness(t, llm, kimiHome, workDir, legacySID, "auto")
	defer h.endAndWait()

	h.inbox <- RunInboxResponse{TurnID: "turn-resume", Kind: "message", Content: "continue on server"}
	cRes := h.waitCompletion(20 * time.Second)
	if cRes.Status != stSucceeded || !strings.Contains(cRes.Result, "RESUMED_FROM_ACP_OK") {
		t.Fatalf("resumed turn = %+v, want RESUMED_FROM_ACP_OK", cRes)
	}
	if cRes.RuntimeSessionID != legacySID {
		t.Fatalf("resumed turn ran in conversation %q, want the legacy one %q", cRes.RuntimeSessionID, legacySID)
	}
	if llm.callCount() < 2 {
		t.Fatalf("expected >= 2 LLM calls, got %d", llm.callCount())
	}
	if hist := strings.Join(llm.call(1).userTexts(), "\n"); !strings.Contains(hist, "LEGACY_ACP_SECRET_TOKEN") {
		t.Fatalf("resumed server session missed legacy ACP history: %q", hist)
	}

	// Step 3: Start a long tool call, interrupt it with :cancel, and verify process stays alive.
	h.inbox <- RunInboxResponse{TurnID: "turn-cancel", Kind: "message", Content: "run long sleep"}
	h.waitForEvent(15*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
		return typ == evToolUse && p["name"] == "Bash"
	})
	h.inbox <- RunInboxResponse{TurnID: "int-1", Kind: "interrupt"}
	cInt := h.waitCompletion(15 * time.Second)
	if cInt.TurnID != "turn-cancel" || cInt.Status != stInterrupted {
		t.Fatalf("interrupted turn = %+v, want stInterrupted", cInt)
	}

	// Step 4: Follow-up turn on the same resident server process.
	h.inbox <- RunInboxResponse{TurnID: "turn-after-cancel", Kind: "message", Content: "still alive?"}
	cAfter := h.waitCompletion(15 * time.Second)
	if cAfter.TurnID != "turn-after-cancel" || cAfter.Status != stSucceeded || !strings.Contains(cAfter.Result, "ALIVE_AFTER_CANCEL") {
		t.Fatalf("post-cancel turn = %+v, want ALIVE_AFTER_CANCEL", cAfter)
	}
}

func TestKimiServerRealQuotaErrorClassifiesUsageLimit(t *testing.T) {
	llm := newKimiMockLLMServer(t)
	llm.push(func(w http.ResponseWriter, _ kimiMockChatReq, _ int) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"error":{"message":"You exceeded your current token quota: 0 1000000","type":"exceeded_current_quota_error"}}`))
	})
	h := startRealKimiServerHarness(t, llm, t.TempDir(), t.TempDir(), "", "auto")
	defer h.endAndWait()

	h.inbox <- RunInboxResponse{TurnID: "turn-quota", Kind: "message", Content: "trigger quota"}
	c := h.waitCompletion(15 * time.Second)
	if c.TurnID != "turn-quota" || c.Status != stFailed {
		t.Fatalf("quota turn = %+v, want stFailed", c)
	}
	if !strings.Contains(strings.ToLower(c.Error), "usage limit") {
		t.Fatalf("quota error = %q, want usage limit wording", c.Error)
	}
	if c.Failure == nil || c.Failure.Kind != string(failureUsageLimit) {
		t.Fatalf("quota failure = %+v, want kind=%q", c.Failure, failureUsageLimit)
	}
}

// --- Deterministic HTTP+WS protocol integration tests (run by default without real kimi CLI) ---

func startFakeKimiServerHarness(t *testing.T, fake *fakeKimiEngine, permMode string) *kimiServerTestHarness {
	t.Helper()
	return startFakeKimiServerHarnessFor(t, fake, permMode, t.TempDir(), "", true)
}

// startFakeKimiServerHarnessFor is startFakeKimiServerHarness on Kimi home kimiHome, resuming conversation runtimeID
// when it is set, and waiting for the run's init event only when waitInit is.
func startFakeKimiServerHarnessFor(t *testing.T, fake *fakeKimiEngine, permMode, kimiHome, runtimeID string, waitInit bool) *kimiServerTestHarness {
	t.Helper()
	return startFakeKimiServerClaim(t, fake, permMode, kimiHome, &ClaimedSession{RuntimeSessionID: runtimeID}, nil, waitInit)
}

// startFakeKimiServerClaim is the harness for a claim of its own, whose session has history on record.
func startFakeKimiServerClaim(t *testing.T, fake *fakeKimiEngine, permMode, kimiHome string, job *ClaimedSession, history []StoredEvent, waitInit bool) *kimiServerTestHarness {
	t.Helper()
	t.Setenv("PATH", fake.Dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	h := &kimiServerTestHarness{
		t:              t,
		inbox:          make(chan RunInboxResponse, 16),
		completions:    make(chan TurnCompleteRequest, 16),
		done:           make(chan string, 1),
		approvalSeen:   make(chan map[string]interface{}, 8),
		approvalAnswer: make(chan ApprovalDecisionResponse, 8),
	}
	h.ctx, h.cancel = context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(h.cancel)

	control := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/inbox"):
			select {
			case resp := <-h.inbox:
				_ = json.NewEncoder(w).Encode(resp)
			case <-time.After(50 * time.Millisecond):
				_, _ = w.Write([]byte(`{}`))
			case <-r.Context().Done():
			}
		case strings.HasSuffix(r.URL.Path, "/events"):
			_ = json.NewEncoder(w).Encode(StoredEventsResponse{Events: history})
		case strings.HasSuffix(r.URL.Path, "/approvals") && r.Method == http.MethodPost:
			var body map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&body)
			select {
			case h.approvalSeen <- body:
			default:
			}
			_, _ = w.Write([]byte(`{"id":"appr-1"}`))
		case strings.Contains(r.URL.Path, "/approvals/"):
			select {
			case dec := <-h.approvalAnswer:
				_ = json.NewEncoder(w).Encode(dec)
			case <-time.After(50 * time.Millisecond):
				_, _ = w.Write([]byte(`{"status":"PENDING"}`))
			case <-r.Context().Done():
			}
		case h.serveAttachment(w, r):
		default:
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	t.Cleanup(control.Close)

	job.SessionID, job.SessionUUID, job.Provider = "kimi-proto-test", "kimi-proto-test", providerKimi
	job.Agent = AgentExecConfig{
		Provider:       providerKimi,
		PermissionMode: permMode,
		Env: map[string]string{
			"KIMI_CODE_HOME":     kimiHome,
			"KIMI_MODEL_NAME":    "fake-model",
			"KIMI_MODEL_API_KEY": "sk-test",
		},
	}

	record := func(turnID, typ string, payload map[string]interface{}) {
		h.evMu.Lock()
		h.events = append(h.events, struct {
			turnID  string
			typ     string
			payload map[string]interface{}
		}{turnID: turnID, typ: typ, payload: payload})
		h.evMu.Unlock()
	}

	go func() {
		status, _, _ := runKimiServerSessionProcess(
			h.ctx, h.ctx, NewTransport(control.URL, "runner-token"),
			job, "1", t.TempDir(), t.TempDir(),
			func(typ string, payload map[string]interface{}) { record("", typ, payload) },
			func(turnID, typ string, payload map[string]interface{}) { record(turnID, typ, payload) },
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error {
				h.completions <- req
				h.awaitHeld(req.TurnID)
				return nil
			},
			func(context.Context) bool { return true },
			func(err error) { t.Errorf("unexpected lease loss: %v", err) },
		)
		h.done <- status
	}()

	if waitInit {
		h.waitForEvent(10*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
			return typ == evSystem && p["subtype"] == "init" && p["runtime"] == "server"
		})
	}
	return h
}

func TestKimiServerSeedsNewSessionOnFirstAcceptedPrompt(t *testing.T) {
	const fact = "The ledger is called Blue Finch."
	job := &ClaimedSession{RuntimeSessionID: "old-session", SeedFromRecord: &SessionHandoffSeed{Workspace: "source"}, MaxSeq: 1}
	fake := newFakeKimiEngine(t).withConflictsOn("refused", "refused-retry-1")
	h := startFakeKimiServerClaim(t, fake, "auto", t.TempDir(), job, []StoredEvent{ev(1, evUser, map[string]interface{}{"text": fact})}, true)
	defer h.endAndWait()

	turn := func(id, message, status string) {
		t.Helper()
		h.inbox <- RunInboxResponse{Kind: "message", TurnID: id, Content: message}
		c := h.waitCompletion(5 * time.Second)
		if c.TurnID != id || c.Status != status || c.RuntimeSessionID != fakeKimiACPSession {
			t.Fatalf("turn %s completed as %+v", id, c)
		}
	}
	turn("refused", "Try this first.", stInterrupted)
	if job.SeedFromRecord == nil {
		t.Fatal("a rejected prompt consumed the handoff")
	}
	const question = "What is the ledger called?"
	turn("ask", question, stSucceeded)
	turn("follow-up", "Thanks.", stSucceeded)
	if job.SeedFromRecord != nil {
		t.Fatal("Kimi took the handoff but the claim still seeds on respawn")
	}
	readPrompt := func(n int) string {
		t.Helper()
		b, err := os.ReadFile(filepath.Join(fake.rec, fmt.Sprintf("prompt-%d.json", n)))
		if err != nil {
			t.Fatal(err)
		}
		var blocks []struct{ Text string }
		if err := json.Unmarshal(b, &blocks); err != nil {
			t.Fatal(err)
		}
		var text strings.Builder
		for _, block := range blocks {
			text.WriteString(block.Text)
		}
		return text.String()
	}
	if prompt := readPrompt(1); !strings.HasPrefix(prompt, "Note from Orbit:") || !strings.Contains(prompt, fact) || !strings.HasSuffix(prompt, question) {
		t.Errorf("first accepted prompt lacks the handoff before the question: %q", prompt)
	}
	if prompt := readPrompt(2); strings.Contains(prompt, fact) || !strings.HasSuffix(prompt, "Thanks.") {
		t.Errorf("unexpected follow-up prompt: %q", prompt)
	}
	h.evMu.Lock()
	defer h.evMu.Unlock()
	handoffs, questions := 0, 0
	for _, event := range h.events {
		if event.typ == evUser && event.payload["text"] == question {
			questions++
		}
		if event.typ == evSystem && event.payload["subtype"] == sessionHandoffSubtype {
			handoffs++
			if event.payload["sessionId"] != fakeKimiACPSession {
				t.Errorf("handoff named the wrong conversation: %v", event.payload)
			}
		}
	}
	if handoffs != 1 || questions != 1 {
		t.Errorf("got %d handoff events and %d plain questions, want one each", handoffs, questions)
	}
}

func TestKimiServerProtocolMidTurnSteerAndChainedHandoff(t *testing.T) {
	fake := newFakeKimiEngine(t,
		map[string]interface{}{
			"sessionUpdate": "tool_call", "toolCallId": "call_1", "title": "Bash",
			"rawInput": map[string]interface{}{"command": "sleep 1"},
		},
		map[string]interface{}{"waitSteerMs": 2000},
		map[string]interface{}{
			"sessionUpdate": "tool_call_update", "toolCallId": "call_1",
			"status": "completed", "rawOutput": "tool done",
		},
	)
	h := startFakeKimiServerHarness(t, fake, "auto")
	defer h.endAndWait()

	h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "start work"}
	h.waitForEvent(5*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
		return typ == evToolUse && p["name"] == "Bash"
	})

	h.inbox <- RunInboxResponse{
		TurnID: "steer-1", Kind: "steer", Content: "FIRST_REDIRECT",
		TargetTurnID: "turn-1", SteerRequeue: true,
	}
	cSteer1 := h.waitCompletion(5 * time.Second)
	if cSteer1.TurnID != "steer-1" || cSteer1.Status != stSucceeded || cSteer1.Subtype != subtypeSteer {
		t.Fatalf("steer-1 completion = %+v, want succeeded steer", cSteer1)
	}

	// Chain a second steer during the continuation turn.
	h.inbox <- RunInboxResponse{
		TurnID: "steer-2", Kind: "steer", Content: "SECOND_REDIRECT",
		TargetTurnID: "turn-1", SteerRequeue: true,
	}

	var gotSteer2, gotBase *TurnCompleteRequest
	for i := 0; i < 2; i++ {
		c := h.waitCompletion(5 * time.Second)
		cp := c
		switch c.TurnID {
		case "steer-2":
			gotSteer2 = &cp
		case "turn-1":
			gotBase = &cp
		default:
			t.Fatalf("unexpected completion %+v", c)
		}
	}
	if gotSteer2 == nil || gotSteer2.Status != stSucceeded || gotSteer2.Subtype != subtypeSteer {
		t.Fatalf("steer-2 = %+v, want succeeded steer", gotSteer2)
	}
	if gotBase == nil || gotBase.Status != stSucceeded ||
		!strings.Contains(gotBase.Result, "STEER_ACK:FIRST_REDIRECT") ||
		!strings.Contains(gotBase.Result, "STEER_ACK:SECOND_REDIRECT") {
		t.Fatalf("base turn = %+v, want both chained steer replies", gotBase)
	}
}

func TestKimiServerProtocolSteerRequeuesOnIdleMismatchAndPendingApproval(t *testing.T) {
	fake := newFakeKimiEngine(t,
		map[string]interface{}{
			"sessionUpdate": "tool_call", "toolCallId": "call_rm", "title": "Bash",
			"rawInput": map[string]interface{}{"command": "rm -f /tmp/nope"},
		},
		map[string]interface{}{
			"interaction": "approval", "interactionId": "appr-wire-1", "toolCallId": "call_rm",
			"request": map[string]interface{}{
				"tool_name": "Bash", "action": "Running: rm -f /tmp/nope",
				"tool_input_display": map[string]interface{}{"kind": "command", "command": "rm -f /tmp/nope"},
			},
		},
		map[string]interface{}{
			"sessionUpdate": "tool_call_update", "toolCallId": "call_rm",
			"status": "completed", "rawOutput": "ok",
		},
		map[string]interface{}{
			"sessionUpdate": "agent_message_chunk",
			"content":       map[string]interface{}{"type": "text", "text": "APPROVED_OK"},
		},
	)
	h := startFakeKimiServerHarness(t, fake, "default")
	defer h.endAndWait()

	// 1. Steer while idle -> requeues cleanly.
	h.inbox <- RunInboxResponse{
		TurnID: "steer-idle", Kind: "steer", Content: "idle steer",
		TargetTurnID: "turn-0", SteerRequeue: true,
	}
	cIdle := h.waitCompletion(5 * time.Second)
	if cIdle.TurnID != "steer-idle" || cIdle.Subtype != subtypeSteerRequeue {
		t.Fatalf("idle steer = %+v, want %q", cIdle, subtypeSteerRequeue)
	}

	// 2. Start turn that blocks on approval.
	h.inbox <- RunInboxResponse{TurnID: "turn-appr", Kind: "message", Content: "run rm"}
	select {
	case card := <-h.approvalSeen:
		if card["toolName"] != "Bash" {
			t.Fatalf("approval card = %+v, want Bash", card)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for approval card")
	}

	// 3. Target mismatch -> requeues.
	h.inbox <- RunInboxResponse{
		TurnID: "steer-mis", Kind: "steer", Content: "wrong target",
		TargetTurnID: "turn-other", SteerRequeue: true,
	}
	cMis := h.waitCompletion(5 * time.Second)
	if cMis.TurnID != "steer-mis" || cMis.Subtype != subtypeSteerRequeue {
		t.Fatalf("mismatch steer = %+v, want %q", cMis, subtypeSteerRequeue)
	}

	// 4. Blocked on approval -> requeues immediately without hanging.
	h.inbox <- RunInboxResponse{
		TurnID: "steer-wait", Kind: "steer", Content: "blocked by approval",
		TargetTurnID: "turn-appr", SteerRequeue: true,
	}
	cWait := h.waitCompletion(5 * time.Second)
	if cWait.TurnID != "steer-wait" || cWait.Subtype != subtypeSteerRequeue {
		t.Fatalf("approval-blocked steer = %+v, want %q", cWait, subtypeSteerRequeue)
	}

	// 5. Approve -> base turn finishes.
	h.approvalAnswer <- ApprovalDecisionResponse{Status: "ALLOWED"}
	cBase := h.waitCompletion(5 * time.Second)
	if cBase.TurnID != "turn-appr" || cBase.Status != stSucceeded || cBase.Result != "APPROVED_OK" {
		t.Fatalf("base turn = %+v, want APPROVED_OK", cBase)
	}
}

func TestKimiServerProtocolInterruptAndQuotaError(t *testing.T) {
	// Part 1: :cancel interrupts a running turn and keeps the server alive.
	fake := newFakeKimiEngine(t,
		map[string]interface{}{
			"sessionUpdate": "tool_call", "toolCallId": "call_slow", "title": "Bash",
			"rawInput": map[string]interface{}{"command": "sleep 10"},
		},
		map[string]interface{}{"sleepMs": 5000},
	)
	h := startFakeKimiServerHarness(t, fake, "auto")
	h.inbox <- RunInboxResponse{TurnID: "turn-int", Kind: "message", Content: "slow"}
	h.waitForEvent(5*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
		return typ == evToolUse && p["name"] == "Bash"
	})
	h.inbox <- RunInboxResponse{TurnID: "int-1", Kind: "interrupt"}
	cInt := h.waitCompletion(5 * time.Second)
	if cInt.TurnID != "turn-int" || cInt.Status != stInterrupted {
		t.Fatalf("interrupted turn = %+v, want stInterrupted", cInt)
	}
	h.endAndWait()

	// Part 2: Quota 429 error classifies as failureUsageLimit.
	fakeQuota := newFakeKimiEngine(t).withWires([]map[string]interface{}{
		{"type": "turn.prompt", "agentId": "main", "turnId": 1},
		{
			"type": "turn.ended", "agentId": "main", "turnId": 1, "reason": "failed",
			"error": map[string]interface{}{
				"name":    kimiQuotaExhaustedError,
				"code":    "provider.api_error",
				"message": "You exceeded your current token quota",
			},
		},
	})
	h2 := startFakeKimiServerHarness(t, fakeQuota, "auto")
	defer h2.endAndWait()
	h2.inbox <- RunInboxResponse{TurnID: "turn-q", Kind: "message", Content: "quota"}
	cQ := h2.waitCompletion(5 * time.Second)
	if cQ.Status != stFailed || cQ.Failure == nil || cQ.Failure.Kind != string(failureUsageLimit) {
		t.Fatalf("quota turn = %+v, want failureUsageLimit", cQ)
	}
}

// kimi server 2.10 pings every 10 s and closes a connection that sent nothing for two intervals.
// A turn that outlasts that (here: ~6 intervals) only survives if the runner answers the pings.
func TestKimiServerProtocolAnswersHeartbeatPings(t *testing.T) {
	fake := newFakeKimiEngine(t,
		map[string]interface{}{"sleepMs": 1500},
		map[string]interface{}{
			"sessionUpdate": "agent_message_chunk",
			"content":       map[string]interface{}{"type": "text", "text": "STILL_HERE"},
		},
	).withHeartbeat(250)
	h := startFakeKimiServerHarness(t, fake, "auto")
	defer h.endAndWait()

	h.inbox <- RunInboxResponse{TurnID: "turn-long", Kind: "message", Content: "take a while"}
	c := h.waitCompletion(10 * time.Second)
	if c.TurnID != "turn-long" || c.Status != stSucceeded || c.Result != "STILL_HERE" {
		t.Fatalf("long turn = %+v, want it to outlast the heartbeat and succeed", c)
	}
}

// A lost server is ENGINE_EXITED whatever the turn had done, and `admission` says whether it had done anything: that
// pair is all the control plane reads to send the message once more (true) or never again (false).
func TestKimiServerLostServerSaysWhetherAnythingRan(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows reports a terminated process as an exit status, not a signal")
	}
	kill := map[string]interface{}{"killSelf": true}
	cases := []struct {
		name      string
		before    []map[string]interface{}
		admission bool
	}{
		{name: "nothing ran", admission: true},
		{
			name: "after a reply",
			before: []map[string]interface{}{{
				"sessionUpdate": "agent_message_chunk",
				"content":       map[string]interface{}{"type": "text", "text": "working"},
			}},
		},
		{
			name: "after a tool call",
			before: []map[string]interface{}{{
				"sessionUpdate": "tool_call", "toolCallId": "call_1", "title": "Bash",
				"rawInput": map[string]interface{}{"command": "touch made-by-the-turn"},
			}},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fake := newFakeKimiEngine(t, append(append([]map[string]interface{}{}, tc.before...), kill)...)
			h := startFakeKimiServerHarness(t, fake, "auto")
			h.inbox <- RunInboxResponse{TurnID: "turn-lost", Kind: "message", Content: "go"}
			c := h.waitCompletion(10 * time.Second)
			if c.TurnID != "turn-lost" || c.Status != stFailed {
				t.Fatalf("completion = %+v, want the turn failed", c)
			}
			if c.FailureCode != failureCodeEngineExited {
				t.Errorf("failure code = %q, want %q", c.FailureCode, failureCodeEngineExited)
			}
			if c.Admission == nil || *c.Admission != tc.admission {
				t.Errorf("admission = %v, want %v", c.Admission, tc.admission)
			}
			select {
			case <-h.done:
			case <-time.After(10 * time.Second):
				h.cancel()
				<-h.done
			}
		})
	}
}

// Losing kimi server mid-turn fails the turn with what actually happened: how the process exited
// (with its last stderr lines), or that the connection ended while the process kept running. A server
// that exited is the ENGINE_EXITED code (failure_code.go); a dropped connection names none.
func TestKimiServerProtocolLostServerSaysWhy(t *testing.T) {
	cases := []struct {
		name     string
		step     map[string]interface{}
		want     []string
		notWant  []string
		wantCode string
	}{
		{
			name: "connection drops, process lives",
			step: map[string]interface{}{"dropWS": true},
			want: []string{"connection ended during this turn while the process kept running", "fake drop"},
		},
		{
			name:     "killed",
			step:     map[string]interface{}{"killSelf": true},
			want:     []string{"kimi server exited during this turn (", "killed"},
			wantCode: failureCodeEngineExited,
		},
		{
			name:     "exits with stderr",
			step:     map[string]interface{}{"exitCode": 3, "stderrLines": 30},
			want:     []string{"kimi server exited during this turn (exit status 3)", "fake stderr line 11", "fake stderr line 30"},
			notWant:  []string{"fake stderr line 10\n"},
			wantCode: failureCodeEngineExited,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.step["killSelf"] != nil && runtime.GOOS == "windows" {
				t.Skip("Windows reports a terminated process as an exit status, not a signal")
			}
			fake := newFakeKimiEngine(t,
				map[string]interface{}{
					"sessionUpdate": "agent_message_chunk",
					"content":       map[string]interface{}{"type": "text", "text": "working"},
				},
				tc.step,
			)
			h := startFakeKimiServerHarness(t, fake, "auto")
			h.inbox <- RunInboxResponse{TurnID: "turn-lost", Kind: "message", Content: "go"}
			c := h.waitCompletion(10 * time.Second)
			if c.TurnID != "turn-lost" || c.Status != stFailed {
				t.Fatalf("completion = %+v, want the turn failed", c)
			}
			if c.FailureCode != tc.wantCode {
				t.Errorf("failure code = %q, want %q", c.FailureCode, tc.wantCode)
			}
			for _, w := range tc.want {
				if !strings.Contains(c.Error, w) {
					t.Errorf("error %q does not contain %q", c.Error, w)
				}
			}
			for _, w := range tc.notWant {
				if strings.Contains(c.Error, w) {
					t.Errorf("error %q contains %q", c.Error, w)
				}
			}
			select {
			case <-h.done:
			case <-time.After(10 * time.Second):
				h.cancel()
				<-h.done
			}
		})
	}
}
