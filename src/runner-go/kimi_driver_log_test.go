package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// kimiDriverFaultLogs are the runner log lines the Kimi server driver writes for a fault it decides on.
var kimiDriverFaultLogs = []string{
	"kimi prompt timed out", "kimi prompt failed", "kimi could not resume", "kimi could not start",
	"kimi PROMPT_ID_CONFLICT", "kimi server lost",
}

// kimiFaultLines are the lines of out that report a driver fault.
func kimiFaultLines(out string) []string {
	var lines []string
	for _, line := range strings.Split(out, "\n") {
		for _, mark := range kimiDriverFaultLogs {
			if strings.Contains(line, mark) {
				lines = append(lines, line)
				break
			}
		}
	}
	return lines
}

// Each fault the Kimi server driver decides on is in the runner log exactly once, naming the session and the turn.
// Before, a prompt timeout and a failed resume reached only the control plane.
func TestKimiServerLogsEachDriverFaultOnce(t *testing.T) {
	cases := []struct {
		name string
		run  func(t *testing.T)
		want []string
	}{
		{
			name: "prompt timeout",
			run: func(t *testing.T) {
				defer func(prev, budget time.Duration) {
					kimiServerPromptTimeout, kimiServerPromptBudget = prev, budget
				}(kimiServerPromptTimeout, kimiServerPromptBudget)
				kimiServerPromptTimeout, kimiServerPromptBudget = 300*time.Millisecond, 700*time.Millisecond
				fake := newFakeKimiEngine(t).withSlowPrompts(3000)
				h := startFakeKimiServerHarness(t, fake, "auto")
				defer h.endAndWait()
				h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "go"}
				if c := h.waitCompletion(10 * time.Second); c.TurnID != "turn-1" || c.Status != stFailed {
					t.Fatalf("completion = %+v, want turn-1 failed", c)
				}
			},
			want: []string{"kimi prompt timed out after 700ms for kimi-proto-test, turn turn-1:", "context deadline exceeded"},
		},
		{
			name: "resume failure",
			run: func(t *testing.T) {
				fake := newFakeKimiEngine(t).withMissingLookups(-1)
				t.Setenv("PATH", fake.Dir+string(os.PathListSeparator)+os.Getenv("PATH"))
				job := &ClaimedSession{
					SessionID:        "kimi-proto-test",
					SessionUUID:      "kimi-proto-test",
					Provider:         providerKimi,
					RuntimeSessionID: fakeKimiACPSession,
					Agent: AgentExecConfig{
						Provider: providerKimi,
						Env: map[string]string{
							"KIMI_CODE_HOME":     filepath.Join(t.TempDir(), ".kimi-code"),
							"KIMI_MODEL_NAME":    "fake-model",
							"KIMI_MODEL_API_KEY": "sk-test",
						},
					},
				}
				ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
				defer cancel()
				nop := func(string, map[string]interface{}) {}
				status, _, _ := runKimiServerSessionProcess(ctx, ctx, NewTransport("http://127.0.0.1:1", "runner-token"),
					job, "1", t.TempDir(), t.TempDir(), nop,
					func(string, string, map[string]interface{}) {}, func(string) {}, false, nil,
					func(TurnCompleteRequest, ...context.Context) error { return nil },
					func(context.Context) bool { return true }, func(error) {})
				if status != stFailed {
					t.Fatalf("status = %s, want %s", status, stFailed)
				}
			},
			want: []string{"kimi could not resume conversation " + fakeKimiACPSession + " for kimi-proto-test, before its first turn:", "is no longer on this machine"},
		},
		{
			name: "resume failure with the conversation on disk",
			run: func(t *testing.T) {
				fake := newFakeKimiEngine(t).withMissingLookups(-1)
				home, _ := kimiHomeWithConversation(t)
				h := startFakeKimiServerHarnessFor(t, fake, "auto", home, fakeKimiACPSession, true)
				h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "go"}
				if c := h.waitCompletion(10 * time.Second); c.TurnID != "turn-1" || c.Status != stFailed {
					t.Fatalf("completion = %+v, want turn-1 failed", c)
				}
				waitKimiRunEnd(t, h)
			},
			want: []string{"kimi could not resume conversation " + fakeKimiACPSession + " for kimi-proto-test, before its first turn, although its files are at", "restarting kimi server to look again:", "does not exist"},
		},
		{
			name: "prompt id conflict",
			run: func(t *testing.T) {
				fake := newFakeKimiEngine(t, map[string]interface{}{
					"sessionUpdate": "agent_message_chunk", "content": map[string]interface{}{"type": "text", "text": "OK"},
				}).withConflictsOn("turn-1")
				h := startFakeKimiServerHarness(t, fake, "auto")
				defer h.endAndWait()
				h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "go"}
				if c := h.waitCompletion(10 * time.Second); c.TurnID != "turn-1" || c.Status != stSucceeded {
					t.Fatalf("completion = %+v, want turn-1 answered under a new id", c)
				}
			},
			want: []string{"kimi PROMPT_ID_CONFLICT for kimi-proto-test, turn turn-1:", "already used"},
		},
		{
			name: "lost server",
			run: func(t *testing.T) {
				fake := newFakeKimiEngine(t,
					map[string]interface{}{
						"sessionUpdate": "agent_message_chunk", "content": map[string]interface{}{"type": "text", "text": "working"},
					},
					map[string]interface{}{"dropWS": true},
				)
				h := startFakeKimiServerHarness(t, fake, "auto")
				h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "go"}
				if c := h.waitCompletion(10 * time.Second); c.TurnID != "turn-1" || c.Status != stFailed {
					t.Fatalf("completion = %+v, want turn-1 failed", c)
				}
				select {
				case <-h.done:
				case <-time.After(10 * time.Second):
					h.cancel()
					<-h.done
				}
			},
			want: []string{"kimi server lost for kimi-proto-test, turn turn-1:", "connection ended during this turn"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			out := captureLogs(t, func() { tc.run(t) })
			lines := kimiFaultLines(out)
			if len(lines) != 1 {
				t.Fatalf("fault log lines = %q, want exactly one", lines)
			}
			for _, w := range tc.want {
				if !strings.Contains(lines[0], w) {
					t.Errorf("log line %q does not contain %q", lines[0], w)
				}
			}
		})
	}
}
