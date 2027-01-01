package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// The two surfaces are one policy.
//
// An agent reaches the same writes over MCP and over the in-session CLI. These pin that the SAME
// input produces the same card, the same write and the same attribution whichever door it used —
// and that the DAG batch, whose CLI door used to write with no approval at all, now asks exactly
// where the MCP tool does (docs/orbit-agent-contract.md §2.4, gap G4).

type surfaceCall struct {
	method  string
	path    string
	headers http.Header
	body    map[string]interface{}
}

type surfaceRecorder struct {
	mu    sync.Mutex
	calls []surfaceCall
}

func (r *surfaceRecorder) add(call surfaceCall) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.calls = append(r.calls, call)
}

// callsMatching returns the recorded requests whose path contains `fragment`.
func (r *surfaceRecorder) callsMatching(fragment string) []surfaceCall {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []surfaceCall
	for _, call := range r.calls {
		if strings.Contains(call.path, fragment) {
			out = append(out, call)
		}
	}
	return out
}

// parityServer answers the three doors the task and DAG writes use. The preview says one edge is
// effective; the card is answered with `decision`; every other request answers `writeBody`.
func parityServer(t *testing.T, decision, writeBody string) (*httptest.Server, *surfaceRecorder) {
	t.Helper()
	recorder := &surfaceRecorder{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := map[string]interface{}{}
		if r.Body != nil {
			_ = json.NewDecoder(r.Body).Decode(&body)
		}
		recorder.add(surfaceCall{r.Method, r.URL.Path, r.Header.Clone(), body})
		switch {
		case strings.Contains(r.URL.Path, "/approvals/"):
			_, _ = w.Write([]byte(decision))
		case strings.HasSuffix(r.URL.Path, "/approvals"):
			_, _ = w.Write([]byte(`{"id":"ap1","status":"PENDING"}`))
		case strings.Contains(r.URL.Path, "/dag-preview"):
			_, _ = w.Write([]byte(`{"effectiveCount":1,"noopCount":0}`))
		default:
			_, _ = w.Write([]byte(writeBody))
		}
	}))
	t.Cleanup(srv.Close)
	return srv, recorder
}

// cardAndWrite returns the one card the surface filed and the one write it made, failing when
// either is missing or made twice. Everything under /approvals and every preview is not a write.
func cardAndWrite(t *testing.T, recorder *surfaceRecorder) (card map[string]interface{}, write surfaceCall) {
	t.Helper()
	var filed []map[string]interface{}
	for _, call := range recorder.calls {
		if strings.HasSuffix(call.path, "/approvals") {
			filed = append(filed, call.body)
		}
	}
	if len(filed) != 1 {
		t.Fatalf("filed %d cards, want one: %+v", len(filed), recorder.calls)
	}
	var writes []surfaceCall
	for _, call := range recorder.calls {
		if call.method != "POST" && call.method != "PATCH" {
			continue
		}
		if strings.Contains(call.path, "/approvals") || strings.Contains(call.path, "preview") {
			continue
		}
		writes = append(writes, call)
	}
	if len(writes) != 1 {
		t.Fatalf("made %d writes, want one: %+v", len(writes), recorder.calls)
	}
	return filed[0], writes[0]
}

// dropDerivedKey removes the key `orbit mcp` derived from a recorded request, at its top level or in a batch's body.
func dropDerivedKey(v interface{}) {
	if m, ok := v.(map[string]interface{}); ok {
		if key, _ := m["idempotencyKey"].(string); strings.HasPrefix(key, "auto-") {
			delete(m, "idempotencyKey")
		}
	}
}

// sameOnBothSurfaces compares what the two doors asked and what they wrote, field by field.
func sameOnBothSurfaces(t *testing.T, mcpCard map[string]interface{}, mcpWrite surfaceCall, cliCard map[string]interface{}, cliWrite surfaceCall) {
	t.Helper()
	// `orbit mcp` alone derives an idempotency key for a create that carries none (D4, task_create_autorun.go).
	dropDerivedKey(mcpCard["input"])
	dropDerivedKey(mcpWrite.body)
	mcpCardJSON, _ := json.Marshal(mcpCard)
	cliCardJSON, _ := json.Marshal(cliCard)
	if string(mcpCardJSON) != string(cliCardJSON) {
		t.Errorf("card differs: MCP %s, CLI %s", mcpCardJSON, cliCardJSON)
	}
	if mcpWrite.method != cliWrite.method || mcpWrite.path != cliWrite.path {
		t.Errorf("write differs: MCP %s %s, CLI %s %s", mcpWrite.method, mcpWrite.path, cliWrite.method, cliWrite.path)
	}
	mcpBody, _ := json.Marshal(mcpWrite.body)
	cliBody, _ := json.Marshal(cliWrite.body)
	if string(mcpBody) != string(cliBody) {
		t.Errorf("write body differs: MCP %s, CLI %s", mcpBody, cliBody)
	}
	for _, header := range []string{"X-Orbit-Session-Id", "X-Orbit-Agent-Id"} {
		if got, want := cliWrite.headers.Get(header), mcpWrite.headers.Get(header); got != want {
			t.Errorf("%s differs: MCP %q, CLI %q", header, want, got)
		}
	}
}

func TestTaskCreateAsksTheSameQuestionOnBothSurfaces(t *testing.T) {
	input := map[string]interface{}{"title": "Fix login redirect", "completionCriterion": "EVIDENCE_JUDGMENT"}

	mcpSrv, mcpRecorder := parityServer(t, `{"status":"ALLOWED"}`, `{"id":"t1"}`)
	mcp := &mcpServer{agentID: "agent-1", sessionID: "sess-1", t: NewTransport(mcpSrv.URL, "tok")}
	if res := mcp.callTool("task_create", input); res["isError"] == true {
		t.Fatalf("MCP task_create: %s", resultText(res))
	}
	mcpCard, mcpWrite := cardAndWrite(t, mcpRecorder)

	cliSrv, cliRecorder := parityServer(t, `{"status":"ALLOWED"}`, `{"id":"t1"}`)
	configureCLITestRunner(t, cliSrv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv("ORBIT_AGENT_ID", "agent-1")
	var out bytes.Buffer
	if err := cmdTaskCLI([]string{"create", "--title", "Fix login redirect",
		"--completion-criterion", "EVIDENCE_JUDGMENT", "--json"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("CLI task create: %v", err)
	}
	cliCard, cliWrite := cardAndWrite(t, cliRecorder)

	sameOnBothSurfaces(t, mcpCard, mcpWrite, cliCard, cliWrite)
	if mcpCard["toolName"] != taskCreateApprovalToolName || mcpWrite.path != "/api/runner/tasks" {
		t.Fatalf("card=%v write=%+v", mcpCard["toolName"], mcpWrite.path)
	}
}

func TestTaskCreateBatchAsksTheSameQuestionOnBothSurfaces(t *testing.T) {
	tasks := []interface{}{map[string]interface{}{"title": "a", "completionCriterion": "EVIDENCE_JUDGMENT"}}

	mcpSrv, mcpRecorder := parityServer(t, `{"status":"ALLOWED"}`, `[{"id":"t1"}]`)
	mcp := &mcpServer{agentID: "agent-1", sessionID: "sess-1", t: NewTransport(mcpSrv.URL, "tok")}
	if res := mcp.callTool("task_create_batch", map[string]interface{}{"tasks": tasks}); res["isError"] == true {
		t.Fatalf("MCP task_create_batch: %s", resultText(res))
	}
	mcpCard, mcpWrite := cardAndWrite(t, mcpRecorder)

	cliSrv, cliRecorder := parityServer(t, `{"status":"ALLOWED"}`, `[{"id":"t1"}]`)
	configureCLITestRunner(t, cliSrv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv("ORBIT_AGENT_ID", "agent-1")
	var out bytes.Buffer
	if err := cmdTaskCLI([]string{"create-batch",
		"--tasks", `[{"title":"a","completionCriterion":"EVIDENCE_JUDGMENT"}]`, "--json"},
		strings.NewReader(""), &out); err != nil {
		t.Fatalf("CLI task create-batch: %v", err)
	}
	cliCard, cliWrite := cardAndWrite(t, cliRecorder)

	sameOnBothSurfaces(t, mcpCard, mcpWrite, cliCard, cliWrite)
	if mcpCard["toolName"] != batchApprovalToolName || mcpWrite.path != "/api/runner/tasks/batch-create" {
		t.Fatalf("card=%v write=%+v", mcpCard["toolName"], mcpWrite.path)
	}
}
