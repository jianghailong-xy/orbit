package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// session_turns reads the named session's turns through the runner door, as the calling session:
// GET /runner/sessions/:id/turns with around and limit in the query, the session's own credential in
// the headers, and the server's page returned to the agent as it came.
func TestMCPSessionTurnsReadsTheNamedSessionsTurns(t *testing.T) {
	var gotMethod, gotPath, gotQuery, gotSession, gotToken string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMethod, gotPath, gotQuery = r.Method, r.URL.Path, r.URL.RawQuery
		gotSession, gotToken = r.Header.Get("X-Orbit-Session-Id"), r.Header.Get("X-Orbit-Session-Token")
		_, _ = w.Write([]byte(`{"sessionId":"other","turns":[{"id":"T2","sender":{"kind":"PERSON","client":"web"},"text":"why did it fail?","reply":"It ran out of disk.","outcome":"ANSWERED","createdAt":"2026-11-28T09:02:00.000Z"}],"olderRemain":true,"newerRemain":false}`))
	}))
	defer srv.Close()

	mcp := &mcpServer{
		t:                  NewTransport(srv.URL, "runner-token"),
		sessionID:          "caller-session",
		orchestrationToken: "session-token",
		allowOrchestration: true,
	}
	res := mcp.callTool("session_turns", map[string]interface{}{"sessionId": "other-session", "around": "T2", "limit": float64(5)})
	if res["isError"] == true {
		t.Fatalf("session_turns returned an error: %#v", res["content"])
	}
	if gotMethod != http.MethodGet || gotPath != "/api/runner/sessions/other-session/turns" {
		t.Fatalf("session_turns hit %s %s", gotMethod, gotPath)
	}
	if gotQuery != "around=T2&limit=5" {
		t.Fatalf("session_turns query = %q", gotQuery)
	}
	if gotSession != "caller-session" || gotToken != "session-token" {
		t.Fatalf("session_turns sent session %q token %q, want the calling session's own", gotSession, gotToken)
	}
	text := resultText(res)
	for _, want := range []string{`"sender"`, `"PERSON"`, `"why did it fail?"`, `"It ran out of disk."`, `"outcome": "ANSWERED"`, `"createdAt"`} {
		if !strings.Contains(text, want) {
			t.Errorf("session_turns result lacks %s: %s", want, text)
		}
	}
}

// A session of another owner is the server's 404, and the agent is told so as an error naming it —
// never an empty page it could take for a session with nothing said.
func TestMCPSessionTurnsAnotherOwnersSessionIsNotFound(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"statusCode":404,"message":"session not found","error":"Not Found"}`))
	}))
	defer srv.Close()

	mcp := &mcpServer{
		t:                  NewTransport(srv.URL, "runner-token"),
		sessionID:          "caller-session",
		orchestrationToken: "session-token",
		allowOrchestration: true,
	}
	res := mcp.callTool("session_turns", map[string]interface{}{"sessionId": "strangers-session"})
	if res["isError"] != true {
		t.Fatalf("session_turns on another owner's session: isError = %#v", res["isError"])
	}
	if text := resultText(res); !strings.Contains(text, "session not found") {
		t.Fatalf("session_turns refusal = %q, want the server's not found", text)
	}
}

// Nothing is sent without a session to read, nor with orchestration off.
func TestMCPSessionTurnsRefusedLocally(t *testing.T) {
	called := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { called = true }))
	defer srv.Close()

	on := &mcpServer{t: NewTransport(srv.URL, "runner-token"), sessionID: "s1", orchestrationToken: "tok", allowOrchestration: true}
	if res := on.callTool("session_turns", map[string]interface{}{}); res["isError"] != true {
		t.Fatalf("session_turns with no sessionId: isError = %#v", res["isError"])
	}
	off := &mcpServer{t: NewTransport(srv.URL, "runner-token"), sessionID: "s1", orchestrationToken: "tok", allowOrchestration: false}
	if res := off.callTool("session_turns", map[string]interface{}{"sessionId": "x"}); res["isError"] != true {
		t.Fatalf("session_turns with orchestration off: isError = %#v", res["isError"])
	}
	if called {
		t.Fatalf("a refused session_turns still reached the server")
	}
}

func TestSessionTurnsQuery(t *testing.T) {
	if q := sessionTurnsQuery(map[string]interface{}{}); q != "" {
		t.Fatalf("empty-args query = %q, want empty (the server's newest page)", q)
	}
	if q := sessionTurnsQuery(map[string]interface{}{"limit": "7"}); q != "?limit=7" {
		t.Fatalf("quoted limit query = %q", q)
	}
	// An unusable limit is left off, so the server's own default applies; the bound is the server's.
	if q := sessionTurnsQuery(map[string]interface{}{"around": "T1", "limit": float64(0)}); q != "?around=T1" {
		t.Fatalf("zero limit query = %q", q)
	}
}

// The tool is advertised with the other session tools, behind the orchestration gate, as a read.
func TestSessionTurnsIsAnOrchestrationRead(t *testing.T) {
	if !hasMCPTool(toolDescriptors(false, true), "session_turns") {
		t.Fatalf("session_turns missing when orchestration enabled")
	}
	if hasMCPTool(toolDescriptors(false, false), "session_turns") {
		t.Fatalf("session_turns present when orchestration disabled")
	}
	props := mcpToolProps(toolDescriptors(false, true), "session_turns")
	for _, name := range []string{"sessionId", "around", "limit"} {
		if _, ok := props[name]; !ok {
			t.Errorf("session_turns schema lacks %s", name)
		}
	}
	if mutates, ok := catalogMCPOnlyMutations["session_turns"]; !ok || mutates {
		t.Fatalf("session_turns is recorded as a write (or not at all): %v %v", mutates, ok)
	}
}
