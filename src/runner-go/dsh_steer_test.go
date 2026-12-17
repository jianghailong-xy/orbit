package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestDshSteerFailureClassification(t *testing.T) {
	cases := []struct {
		err       error
		code      string
		requeue   bool
		retryable bool
	}{
		{errDshSteerDuplicate, "E-DUPLICATE", false, false},
		{errNoTurnToSteer, "E-NO-ACTIVE-TURN", true, true},
		{errDshSteerTargetExpired, "E-TARGET-MISMATCH", true, true},
		{errDshSteerWaitingApproval, "E-WAITING-APPROVAL", true, true},
		{errDshSteerEngineGone, "E-ENGINE-GONE", true, true},
		{errDshSteerDropped, "E-TURN-ENDED", false, true},
		{errors.New("boom"), "E-STEER-FAILED", false, true},
	}
	for _, tc := range cases {
		got := classifyDshSteerFailure(tc.err)
		if got.code != tc.code || got.requeue != tc.requeue || got.retryable != tc.retryable {
			t.Errorf("classify(%v) = %+v, want code=%q requeue=%v retryable=%v", tc.err, got, tc.code, tc.requeue, tc.retryable)
		}
	}
}

func TestDshSteerEngineWiringAndPluginOverlay(t *testing.T) {
	rt := providerRuntimeFor(providerDsh)
	if rt.transport != transportJSONRPC || !rt.steersMidTurn || rt.steerCapability != sessionDshSteerV1 {
		t.Fatalf("dsh runtime = %+v, want json-rpc + steersMidTurn + %q", rt, sessionDshSteerV1)
	}
	if !strings.Contains(","+runnerCapabilitiesV1+",", ","+sessionDshSteerV1+",") {
		t.Fatalf("runnerCapabilitiesV1 %q missing %q", runnerCapabilitiesV1, sessionDshSteerV1)
	}

	home := t.TempDir()
	raw, err := dshAgentOverlayPatch(home, DshAgentOverlay{})
	if err != nil {
		t.Fatalf("dshAgentOverlayPatch: %v", err)
	}
	var rows []map[string]interface{}
	if err := json.Unmarshal(raw, &rows); err != nil {
		t.Fatalf("unmarshal overlay: %v", err)
	}
	found := false
	for _, row := range rows {
		inserts, _ := row["insert"].([]interface{})
		for _, item := range inserts {
			if m := mapValue(item); m != nil && m["id"] == "orbit-steer" {
				found = true
			}
		}
	}
	if !found {
		t.Fatalf("orbit-steer plugin missing from dshAgentOverlayPatch: %s", string(raw))
	}
}

func TestDshSteerClientAuthAndClaimFlow(t *testing.T) {
	dir := t.TempDir()
	client := newDshSteerClient(dir)
	defer client.cleanup()

	var authHeader string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authHeader = r.Header.Get("Authorization")
		if authHeader != "Bearer "+client.token {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"ok":false,"code":"E-UNAUTHORIZED"}`))
			return
		}
		var body map[string]interface{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		switch r.URL.Path {
		case "/steer":
			if body["text"] == "idle" {
				w.WriteHeader(http.StatusConflict)
				_, _ = w.Write([]byte(`{"ok":false,"code":"E-NO-ACTIVE-TURN","message":"no turn is running"}`))
				return
			}
			_, _ = w.Write([]byte(`{"ok":true,"messageId":"msg-42"}`))
		case "/steer/await":
			if body["messageId"] == "msg-42" {
				_, _ = w.Write([]byte(`{"ok":true,"status":"claimed"}`))
				return
			}
			_, _ = w.Write([]byte(`{"ok":true,"status":"unclaimed"}`))
		}
	}))
	defer srv.Close()

	// Write port info file as the plugin does.
	portStr := srv.URL[strings.LastIndex(srv.URL, ":")+1:]
	if err := os.WriteFile(client.infoFile, []byte(`{"port":`+portStr+`}`), 0o600); err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()
	if _, err := client.steer(ctx, "sess-1", "idle"); !errors.Is(err, errNoTurnToSteer) {
		t.Fatalf("idle steer err = %v, want errNoTurnToSteer", err)
	}
	msgID, err := client.steer(ctx, "sess-1", "redirect now")
	if err != nil || msgID != "msg-42" {
		t.Fatalf("steer = (%q, %v), want (msg-42, nil)", msgID, err)
	}
	status, err := client.awaitClaim(ctx, "sess-1", msgID)
	if err != nil || status != "claimed" {
		t.Fatalf("awaitClaim = (%q, %v), want (claimed, nil)", status, err)
	}
}

// --- Real `dsh 0.2.0-rc.2` integration tests against an in-process mock Anthropic server ---

type dshMockAnthropicReq struct {
	Model    string `json:"model"`
	Messages []struct {
		Role    string          `json:"role"`
		Content json.RawMessage `json:"content"`
	} `json:"messages"`
}

func (r dshMockAnthropicReq) allUserText() string {
	var parts []string
	for _, m := range r.Messages {
		if m.Role != "user" {
			continue
		}
		var s string
		if json.Unmarshal(m.Content, &s) == nil {
			parts = append(parts, s)
			continue
		}
		var blocks []map[string]interface{}
		if json.Unmarshal(m.Content, &blocks) == nil {
			for _, b := range blocks {
				if b["type"] == "text" {
					if txt, ok := b["text"].(string); ok {
						parts = append(parts, txt)
					}
				}
			}
		}
	}
	return strings.Join(parts, "\n")
}

type dshMockAnthropicHandler func(w http.ResponseWriter, req dshMockAnthropicReq, callIdx int)

type dshMockAnthropicServer struct {
	server *httptest.Server
	mu     sync.Mutex
	calls  []dshMockAnthropicReq
	script []dshMockAnthropicHandler
}

func newDshMockAnthropicServer(t *testing.T) *dshMockAnthropicServer {
	t.Helper()
	m := &dshMockAnthropicServer{}
	m.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req dshMockAnthropicReq
		if r.Method != http.MethodPost || json.NewDecoder(r.Body).Decode(&req) != nil {
			http.NotFound(w, r)
			return
		}
		m.mu.Lock()
		idx := len(m.calls)
		m.calls = append(m.calls, req)
		var fn dshMockAnthropicHandler
		if len(m.script) > 0 {
			fn = m.script[0]
			m.script = m.script[1:]
		}
		m.mu.Unlock()
		if fn == nil {
			fn = dshMockTextReply("DEFAULT_DSH_OK")
		}
		fn(w, req, idx)
	}))
	t.Cleanup(m.server.Close)
	return m
}

func (m *dshMockAnthropicServer) push(fns ...dshMockAnthropicHandler) {
	m.mu.Lock()
	m.script = append(m.script, fns...)
	m.mu.Unlock()
}

func (m *dshMockAnthropicServer) callCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.calls)
}

func (m *dshMockAnthropicServer) call(i int) dshMockAnthropicReq {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.calls[i]
}

func writeDshAnthropicSSE(w http.ResponseWriter, event string, data map[string]interface{}) {
	b, _ := json.Marshal(data)
	_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
}

func dshMockTextReply(text string) dshMockAnthropicHandler {
	return func(w http.ResponseWriter, req dshMockAnthropicReq, idx int) {
		w.Header().Set("Content-Type", "text/event-stream")
		model := req.Model
		if model == "" {
			model = "deepseek-v4-pro"
		}
		writeDshAnthropicSSE(w, "message_start", map[string]interface{}{
			"type": "message_start",
			"message": map[string]interface{}{
				"id": fmt.Sprintf("msg_%d", idx), "type": "message", "role": "assistant", "model": model,
				"content": []interface{}{}, "stop_reason": nil, "usage": map[string]interface{}{"input_tokens": 10, "output_tokens": 1},
			},
		})
		writeDshAnthropicSSE(w, "content_block_start", map[string]interface{}{
			"type": "content_block_start", "index": 0, "content_block": map[string]interface{}{"type": "text", "text": ""},
		})
		writeDshAnthropicSSE(w, "content_block_delta", map[string]interface{}{
			"type": "content_block_delta", "index": 0, "delta": map[string]interface{}{"type": "text_delta", "text": text},
		})
		writeDshAnthropicSSE(w, "content_block_stop", map[string]interface{}{"type": "content_block_stop", "index": 0})
		writeDshAnthropicSSE(w, "message_delta", map[string]interface{}{
			"type": "message_delta", "delta": map[string]interface{}{"stop_reason": "end_turn"}, "usage": map[string]interface{}{"output_tokens": 10},
		})
		writeDshAnthropicSSE(w, "message_stop", map[string]interface{}{"type": "message_stop"})
	}
}

func dshMockBashToolReply(callID, command, description string) dshMockAnthropicHandler {
	return func(w http.ResponseWriter, req dshMockAnthropicReq, idx int) {
		w.Header().Set("Content-Type", "text/event-stream")
		model := req.Model
		if model == "" {
			model = "deepseek-v4-pro"
		}
		argsJSON, _ := json.Marshal(map[string]interface{}{
			"command":     command,
			"description": description,
		})
		writeDshAnthropicSSE(w, "message_start", map[string]interface{}{
			"type": "message_start",
			"message": map[string]interface{}{
				"id": fmt.Sprintf("msg_%d", idx), "type": "message", "role": "assistant", "model": model,
				"content": []interface{}{}, "stop_reason": nil, "usage": map[string]interface{}{"input_tokens": 10, "output_tokens": 1},
			},
		})
		writeDshAnthropicSSE(w, "content_block_start", map[string]interface{}{
			"type": "content_block_start", "index": 0,
			"content_block": map[string]interface{}{"type": "tool_use", "id": callID, "name": "bash", "input": map[string]interface{}{}},
		})
		writeDshAnthropicSSE(w, "content_block_delta", map[string]interface{}{
			"type": "content_block_delta", "index": 0,
			"delta": map[string]interface{}{"type": "input_json_delta", "partial_json": string(argsJSON)},
		})
		writeDshAnthropicSSE(w, "content_block_stop", map[string]interface{}{"type": "content_block_stop", "index": 0})
		writeDshAnthropicSSE(w, "message_delta", map[string]interface{}{
			"type": "message_delta", "delta": map[string]interface{}{"stop_reason": "tool_use"}, "usage": map[string]interface{}{"output_tokens": 10},
		})
		writeDshAnthropicSSE(w, "message_stop", map[string]interface{}{"type": "message_stop"})
	}
}

type dshRealSteerHarness struct {
	t              *testing.T
	ctx            context.Context
	cancel         context.CancelFunc
	inbox          chan RunInboxResponse
	completions    chan TurnCompleteRequest
	done           chan string
	approvalSeen   chan map[string]interface{}
	approvalAnswer chan ApprovalDecisionResponse

	evMu   sync.Mutex
	events []struct {
		turnID  string
		typ     string
		payload map[string]interface{}
	}
}

func requireInstalledDshRuntime(t *testing.T) (nodeBin, dshBin string) {
	t.Helper()
	node, exe, err := dshRuntime()
	if err != nil {
		t.Skipf("pinned dsh %s not installed on this runner (%v); skipping real-dsh steer test", dshSupportedVersion, err)
	}
	return node, exe
}

func startRealDshSteerHarness(t *testing.T, llm *dshMockAnthropicServer, permMode string) *dshRealSteerHarness {
	t.Helper()
	nodeBin, dshBin := requireInstalledDshRuntime(t)
	h := &dshRealSteerHarness{
		t:              t,
		inbox:          make(chan RunInboxResponse, 16),
		completions:    make(chan TurnCompleteRequest, 16),
		done:           make(chan string, 1),
		approvalSeen:   make(chan map[string]interface{}, 8),
		approvalAnswer: make(chan ApprovalDecisionResponse, 8),
	}
	h.ctx, h.cancel = context.WithTimeout(context.Background(), 90*time.Second)
	t.Cleanup(h.cancel)

	// Isolate machineHome so dsh-sessions stays inside t.TempDir().
	root := t.TempDir()
	work := filepath.Join(root, "work")
	scratch := filepath.Join(root, "scratch")
	dshHome := filepath.Join(root, "dsh-home")
	for _, d := range []string{work, scratch, dshHome} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}

	policy, err := dshPermissionPolicyFor(permMode)
	if err != nil {
		t.Fatal(err)
	}
	spec, err := prepareDshAgentConfigAt(DshLaunchInput{
		OrbitSessionID: "dsh-steer-real",
		ExecutionDir:   work,
		APIKey:         "sk-dsh-steer-synthetic",
		BaseURL:        llm.server.URL,
		FileMode:       policy.FileMode,
	}, &DshAgentOverlay{}, dshBin, dshHome)
	if err != nil {
		t.Fatalf("prepareDshAgentConfigAt: %v", err)
	}
	spec.Executable, spec.Args = dshCommand(nodeBin, spec.Executable, spec.Args...)
	spec.Env = append(spec.Env, "NO_PROXY=127.0.0.1,localhost")

	control := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/inbox"):
			select {
			case resp := <-h.inbox:
				_ = json.NewEncoder(w).Encode(resp)
			case <-time.After(100 * time.Millisecond):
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
			_, _ = w.Write([]byte(`{"id":"appr-dsh-1"}`))
		case strings.Contains(r.URL.Path, "/approvals/"):
			select {
			case dec := <-h.approvalAnswer:
				_ = json.NewEncoder(w).Encode(dec)
			case <-time.After(100 * time.Millisecond):
				_, _ = w.Write([]byte(`{"status":"PENDING"}`))
			case <-r.Context().Done():
			}
		default:
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	t.Cleanup(control.Close)

	job := &ClaimedSession{
		SessionID:   "dsh-steer-real",
		SessionUUID: "dsh-steer-real",
		Provider:    providerDsh,
		Agent: AgentExecConfig{
			Provider:       providerDsh,
			PermissionMode: permMode,
			Model:          "deepseek-v4-pro",
			Effort:         "low",
			Env: map[string]string{
				"ORBIT_DSH_API_KEY":  "sk-dsh-steer-synthetic",
				"ORBIT_DSH_BASE_URL": llm.server.URL,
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
		status, _, _ := runDshSessionProcess(sessionProcessArgs{
			ctx:             h.ctx,
			shutdownCtx:     h.ctx,
			t:               NewTransport(control.URL, "runner-token"),
			job:             job,
			leaseGeneration: "1",
			execDir:         work,
			scratchDir:      scratch,
			emit:            func(typ string, payload map[string]interface{}) { record("", typ, payload) },
			emitFor:         func(turnID, typ string, payload map[string]interface{}) { record(turnID, typ, payload) },
			setTurn:         func(string) {},
			completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
				h.completions <- req
				return nil
			},
			waitTurnPermit: func(context.Context) bool { return true },
			onLeaseLost:    func(err error) { t.Errorf("unexpected lease loss: %v", err) },
			dshLaunchSpec:  &spec,
		})
		h.done <- status
	}()

	h.waitForEvent(25*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
		return typ == evSystem && p["subtype"] == "init"
	})
	return h
}

func (h *dshRealSteerHarness) waitForEvent(timeout time.Duration, pred func(turnID, typ string, payload map[string]interface{}) bool) {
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
		dump = append(dump, fmt.Sprintf("%s/%s:%v", e.turnID, e.typ, e.payload))
	}
	h.evMu.Unlock()
	h.t.Fatalf("timed out waiting for event; seen=%v", dump)
}

func (h *dshRealSteerHarness) waitCompletion(timeout time.Duration) TurnCompleteRequest {
	h.t.Helper()
	select {
	case req := <-h.completions:
		return req
	case <-time.After(timeout):
		h.t.Fatalf("timed out waiting for turn completion")
		return TurnCompleteRequest{}
	}
}

func (h *dshRealSteerHarness) endAndWait() {
	h.t.Helper()
	h.inbox <- RunInboxResponse{TurnID: "end-turn", Kind: "end"}
	select {
	case <-h.done:
	case <-time.After(15 * time.Second):
		h.cancel()
		<-h.done
	}
}

func TestDshRealMidTurnSteerAndChainedDoubleSteer(t *testing.T) {
	llm := newDshMockAnthropicServer(t)
	// Step 1: check that ORBIT_DSH_STEER_TOKEN is stripped from child bash env and sleep 0.8s.
	llm.push(
		dshMockBashToolReply("toolu_step1", `test -z "${ORBIT_DSH_STEER_TOKEN:-}" && sleep 0.8 && echo TOKEN_STRIPPED_OK`, "check env and sleep"),
		dshMockBashToolReply("toolu_step2", `sleep 0.8 && echo STEP2_OK`, "second step sleep"),
		dshMockTextReply("CHAINED_DSH_STEERS_DONE"),
	)

	h := startRealDshSteerHarness(t, llm, "auto")
	defer h.endAndWait()

	h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "start step 1"}
	h.waitForEvent(15*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
		return typ == evToolUse && p["id"] == "toolu_step1"
	})

	// Mid-turn steer #1 during Step 1 bash execution.
	h.inbox <- RunInboxResponse{
		TurnID: "steer-1", Kind: "steer", Content: "FIRST_DSH_STEER",
		TargetTurnID: "turn-1", SteerRequeue: true,
	}
	// Verify written -> acknowledged 2-stage receipt on steer-1!
	h.waitForEvent(10*time.Second, func(tid, typ string, p map[string]interface{}) bool {
		return tid == "steer-1" && typ == evUserDelivery && p["delivery"] == string(deliveryWritten)
	})
	h.waitForEvent(10*time.Second, func(tid, typ string, p map[string]interface{}) bool {
		return tid == "steer-1" && typ == evUserDelivery && p["delivery"] == string(deliveryAcknowledged)
	})
	cSteer1 := h.waitCompletion(10 * time.Second)
	if cSteer1.TurnID != "steer-1" || cSteer1.Status != stSucceeded || cSteer1.Subtype != subtypeSteer {
		t.Fatalf("steer-1 = %+v, want succeeded steer", cSteer1)
	}

	// Wait for Step 2 bash tool, then send chained steer #2!
	h.waitForEvent(15*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
		return typ == evToolUse && p["id"] == "toolu_step2"
	})
	h.inbox <- RunInboxResponse{
		TurnID: "steer-2", Kind: "steer", Content: "SECOND_DSH_STEER",
		TargetTurnID: "turn-1", SteerRequeue: true,
	}

	var gotSteer2, gotBase *TurnCompleteRequest
	for i := 0; i < 2; i++ {
		c := h.waitCompletion(15 * time.Second)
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
	if gotBase == nil || gotBase.Status != stSucceeded || !strings.Contains(gotBase.Result, "CHAINED_DSH_STEERS_DONE") {
		t.Fatalf("base turn = %+v, want CHAINED_DSH_STEERS_DONE", gotBase)
	}
	// Verify child bash saw ORBIT_DSH_STEER_TOKEN stripped, and LLM calls saw both steers!
	if llm.callCount() != 3 {
		t.Fatalf("expected 3 LLM calls, got %d", llm.callCount())
	}
	if !strings.Contains(llm.call(1).allUserText(), "FIRST_DSH_STEER") {
		t.Fatalf("LLM call #2 missing FIRST_DSH_STEER: %q", llm.call(1).allUserText())
	}
	if !strings.Contains(llm.call(2).allUserText(), "SECOND_DSH_STEER") {
		t.Fatalf("LLM call #3 missing SECOND_DSH_STEER: %q", llm.call(2).allUserText())
	}
	// Verify toolu_step1 succeeded (meaning ORBIT_DSH_STEER_TOKEN was empty in child env).
	h.waitForEvent(5*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
		return typ == evToolResult && p["toolUseId"] == "toolu_step1" && strings.Contains(fmt.Sprint(p["content"]), "TOKEN_STRIPPED_OK")
	})
}

func TestDshRealSteerRequeuesOnIdleMismatchAndPendingApproval(t *testing.T) {
	llm := newDshMockAnthropicServer(t)
	// `git push` triggers orbit-tool-gate -> session/request_permission! Default puts it on a card; Auto has allowed
	// every shell command unasked since 2026-12-16, so it would never wait.
	llm.push(
		dshMockBashToolReply("toolu_gate", `git push origin HEAD`, "push branch"),
		dshMockTextReply("AFTER_GATE_DENIED"),
	)
	h := startRealDshSteerHarness(t, llm, "default")
	defer h.endAndWait()

	// 1. Steer while idle -> requeues without touching LLM.
	h.inbox <- RunInboxResponse{
		TurnID: "steer-idle", Kind: "steer", Content: "idle steer",
		TargetTurnID: "turn-0", SteerRequeue: true,
	}
	cIdle := h.waitCompletion(10 * time.Second)
	if cIdle.TurnID != "steer-idle" || cIdle.Subtype != subtypeSteerRequeue {
		t.Fatalf("idle steer = %+v, want %q", cIdle, subtypeSteerRequeue)
	}
	if llm.callCount() != 0 {
		t.Fatalf("idle steer must not call LLM, got %d", llm.callCount())
	}

	// 2. Start turn that blocks on an Orbit approval card.
	h.inbox <- RunInboxResponse{TurnID: "turn-gate", Kind: "message", Content: "push"}
	select {
	case <-h.approvalSeen:
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for orbit-tool-gate approval card")
	}

	// 3. Target mismatch -> requeues.
	h.inbox <- RunInboxResponse{
		TurnID: "steer-mis", Kind: "steer", Content: "wrong target",
		TargetTurnID: "turn-other", SteerRequeue: true,
	}
	cMis := h.waitCompletion(10 * time.Second)
	if cMis.TurnID != "steer-mis" || cMis.Subtype != subtypeSteerRequeue {
		t.Fatalf("mismatch steer = %+v, want %q", cMis, subtypeSteerRequeue)
	}

	// 4. Pending approval -> requeues (E-WAITING-APPROVAL).
	h.inbox <- RunInboxResponse{
		TurnID: "steer-appr", Kind: "steer", Content: "wait for approval",
		TargetTurnID: "turn-gate", SteerRequeue: true,
	}
	cWait := h.waitCompletion(10 * time.Second)
	if cWait.TurnID != "steer-appr" || cWait.Subtype != subtypeSteerRequeue {
		t.Fatalf("approval-blocked steer = %+v, want %q", cWait, subtypeSteerRequeue)
	}

	// 5. Deny the push card -> base turn settles cleanly.
	h.approvalAnswer <- ApprovalDecisionResponse{Status: "DENIED", Message: "not yet"}
	cBase := h.waitCompletion(15 * time.Second)
	if cBase.TurnID != "turn-gate" || cBase.Status != stSucceeded || !strings.Contains(cBase.Result, "AFTER_GATE_DENIED") {
		t.Fatalf("base turn = %+v, want AFTER_GATE_DENIED", cBase)
	}
}

func TestDshRealSteerInterruptedBeforeClaimSettlesFailed(t *testing.T) {
	llm := newDshMockAnthropicServer(t)
	llm.push(
		dshMockBashToolReply("toolu_sleep", `sleep 10`, "long sleep"),
	)
	h := startRealDshSteerHarness(t, llm, "auto")
	defer h.endAndWait()

	h.inbox <- RunInboxResponse{TurnID: "turn-cancel", Kind: "message", Content: "sleep long"}
	h.waitForEvent(15*time.Second, func(_ string, typ string, p map[string]interface{}) bool {
		return typ == evToolUse && p["id"] == "toolu_sleep"
	})

	// Inject steer -> enters next-step inbox (`written`).
	h.inbox <- RunInboxResponse{
		TurnID: "steer-dropped", Kind: "steer", Content: "NEVER_CLAIMED",
		TargetTurnID: "turn-cancel", SteerRequeue: true,
	}
	h.waitForEvent(10*time.Second, func(tid, typ string, p map[string]interface{}) bool {
		return tid == "steer-dropped" && typ == evUserDelivery && p["delivery"] == string(deliveryWritten)
	})

	// Interrupt before sleep completes -> DSH cancels & clears next-step inbox -> unclaimed -> failed!
	h.inbox <- RunInboxResponse{TurnID: "int-1", Kind: "interrupt"}

	var gotSteer, gotBase *TurnCompleteRequest
	for i := 0; i < 2; i++ {
		c := h.waitCompletion(15 * time.Second)
		cp := c
		switch c.TurnID {
		case "steer-dropped":
			gotSteer = &cp
		case "turn-cancel":
			gotBase = &cp
		default:
			t.Fatalf("unexpected completion %+v", c)
		}
	}
	if gotSteer == nil || gotSteer.Status != stFailed || gotSteer.Subtype != subtypeSteer {
		t.Fatalf("dropped steer = %+v, want failed steer", gotSteer)
	}
	if gotBase == nil || gotBase.Status != stInterrupted {
		t.Fatalf("interrupted base turn = %+v, want stInterrupted", gotBase)
	}
}
