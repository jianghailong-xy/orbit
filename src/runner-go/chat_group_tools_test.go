package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

// chat_group_create and `orbit chat-group create` send one request for the session they run in, and say of an answer that
// made nothing, and of a refusal, that nothing was written and not to try again.
func TestChatGroupCreateAsksForItsOwnSessionAndPassesTheAnswerThrough(t *testing.T) {
	var session, body string
	status, answer := http.StatusOK, ""
	requests := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/runner/chat-group" {
			t.Errorf("sent %s %s", r.Method, r.URL.Path)
		}
		requests++
		raw, _ := io.ReadAll(r.Body)
		session, body = r.Header.Get("X-Orbit-Session-Id"), strings.TrimSpace(string(raw))
		w.WriteHeader(status)
		_, _ = io.WriteString(w, answer)
	}))
	defer srv.Close()
	mcp := &mcpServer{t: NewTransport(srv.URL, "runner-token"), sessionID: "caller-session"}

	answer = `{"ok":true,"platform":"FEISHU","group":{"name":"Release watch","state":"READY"},"message":"I made the group."}`
	for name, want := range map[string]string{" Release watch ": `{"name":"Release watch"}`, "": `{}`} {
		r := settingsReceipt(t, mcp.invokeTool(chatGroupCreateTool, map[string]interface{}{"name": name}))
		if session != "caller-session" || body != want {
			t.Errorf("name %q: sent %s as session %q, want %s", name, body, session, want)
		}
		if !r.OK || r.Outcome != outcomeWritten || !strings.Contains(string(r.Entity), "I made the group.") {
			t.Errorf("name %q: receipt = ok %v outcome %q entity %s", name, r.OK, r.Outcome, r.Entity)
		}
	}

	for _, tc := range []struct {
		status        int
		answer, words string
	}{
		{http.StatusOK, `{"ok":false,"platform":"DINGTALK","group":null,"message":"No group was made. Access denied."}`, "Access denied"},
		{http.StatusForbidden, `{"code":"CHAT_GROUP_NOT_ASKED","message":"No group was made: ask in the direct chat."}`, "ask in the direct chat"},
	} {
		status, answer = tc.status, tc.answer
		r := settingsReceipt(t, mcp.invokeTool(chatGroupCreateTool, map[string]interface{}{}))
		if r.OK || r.Outcome != outcomeRefused || r.Error == nil || r.Error.Retry != retryDoNot || !strings.Contains(r.Error.Message, tc.words) {
			t.Errorf("%s: receipt = ok %v outcome %q error %+v", tc.answer, r.OK, r.Outcome, r.Error)
		}
	}

	status, answer = http.StatusOK, `{"ok":true,"message":"From the command."}`
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "cli-session")
	var out bytes.Buffer
	if err := cmdChatGroupCLI([]string{"create", "--name", "By hand", "--json"}, &out); err != nil {
		t.Fatal(err)
	}
	var got map[string]interface{}
	if err := json.Unmarshal(out.Bytes(), &got); err != nil || !reflect.DeepEqual(got["message"], "From the command.") {
		t.Errorf("the command printed %s (%v)", out.String(), err)
	}
	if session != "cli-session" || body != `{"name":"By hand"}` {
		t.Errorf("the command sent %s as session %q", body, session)
	}

	sent := requests
	mcp.sessionID = ""
	if r := settingsReceipt(t, mcp.invokeTool(chatGroupCreateTool, map[string]interface{}{})); r.OK || requests != sent {
		t.Errorf("without a session: ok %v, %d requests", r.OK, requests-sent)
	}
}
