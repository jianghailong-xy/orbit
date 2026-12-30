//go:build linux || darwin

package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The failed-turn census: every engine of AgentProvider, failed after the agent replied, reports what the turn
// failed with as `error`. An engine that sends a failed turn with no error leaves the control plane only `result`,
// the agent's last reply, to store as the reason the session failed (session-failure-reasons plan §2).
//
// Each case drives the code that builds its engine's failed turn-complete: the session loop against a fake engine
// where the tests have one (Claude, Codex, Kimi's two drivers, OpenCode), else the driver's or the event mapper's
// settlement, which the session loop sends on as it is (Antigravity, Cursor, Grok, DeepSeek Harness, Pi).

// failedTurnCase is one way an engine's turn fails after a reply.
type failedTurnCase struct {
	name  string
	run   func(t *testing.T) TurnCompleteRequest
	error string // what the turn must be reported as having failed with
	// result is what `result` must still hold, when the case says.
	result string
}

// claudeCensusAPIError is an API error as Claude Code reports one: as the turn's reply, with a successful result.
const claudeCensusAPIError = `API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}`

func failedTurnCensus() map[string][]failedTurnCase {
	return map[string][]failedTurnCase{
		// The API error is the reply itself, so it is the one case whose error and result are the same text: sent as
		// the error explicitly, it no longer depends on the control plane reading `result`.
		providerClaude: {{name: "an API error as the reply", run: censusClaudeAPIError,
			error: claudeCensusAPIError, result: claudeCensusAPIError}},
		providerCodex: {{name: "a failed turn after a reply", run: censusCodexFailedTurn,
			error: "stream disconnected before completion", result: openCodeFailedReply}},
		providerKimi: {
			{name: "server: a turn ended filtered", run: censusKimiTurn(false, fakeKimiPromptEnd{EndReason: "filtered"}),
				error: "Kimi Code refused this turn (filtered)", result: openCodeFailedReply},
			{name: "server: a turn ended blocked", run: censusKimiTurn(false, fakeKimiPromptEnd{EndReason: "blocked"}),
				error: "Kimi Code refused this turn (blocked)", result: openCodeFailedReply},
			{name: "acp: a refused prompt", run: censusKimiTurn(true, fakeKimiPromptEnd{StopReason: "refusal"}),
				error: "Kimi Code refused this turn", result: openCodeFailedReply},
			{name: "acp: a prompt that failed", run: censusKimiTurn(true, fakeKimiPromptEnd{
				Error: map[string]interface{}{"code": -32603, "message": "Internal error"}}),
				error: "session/prompt: Internal error"},
		},
		providerOpenCode: {{name: "a non-zero exit after a reply", run: func(t *testing.T) TurnCompleteRequest {
			req, _ := runOpenCodeSessionTurn(t, openCodeReplyEvents+"exit 3")
			return req
		}, error: "exit status 3", result: openCodeFailedReply}},
		providerAntigravity: {{name: "a prompt that failed after a reply", run: censusAntigravityFailedPrompt,
			error: "agy acp exited before answering the prompt", result: openCodeFailedReply}},
		providerCursor: {{name: "a prompt that failed after a reply", run: censusCursorFailedPrompt,
			error: "cursor-agent exited before answering the prompt", result: openCodeFailedReply}},
		providerGrok: {{name: "a prompt that failed after a reply", run: censusGrokFailedPrompt,
			error: "grok exited before answering the prompt", result: openCodeFailedReply}},
		providerDsh: {{name: "a prompt that failed after a reply", run: censusDshFailedPrompt,
			error: "dsh exited before answering the prompt", result: openCodeFailedReply}},
		providerPi: {{name: "a model call that failed after a reply", run: censusPiFailedCall,
			error: "upstream 500", result: openCodeFailedReply}},
	}
}

func TestFailedTurnCensusEveryEngineSendsItsError(t *testing.T) {
	census := failedTurnCensus()
	engines := agentProviderEngines(t)
	known := map[string]bool{}
	for _, engine := range engines {
		known[engine] = true
		if len(census[engine]) == 0 {
			t.Errorf("engine %q of AgentProvider has no failed-turn case: add one that fails a turn after a reply", engine)
		}
	}
	for engine := range census {
		if !known[engine] {
			t.Errorf("the census has cases for %q, which AgentProvider does not name", engine)
		}
	}
	for _, engine := range engines {
		for _, c := range census[engine] {
			t.Run(engine+"/"+c.name, func(t *testing.T) {
				req := c.run(t)
				if req.Status != stFailed {
					t.Fatalf("turn-complete status = %s, want FAILED (%+v)", req.Status, req)
				}
				if strings.TrimSpace(req.Error) == "" {
					t.Fatalf("a failed turn was sent with no error: the control plane would store its result %q as the reason", req.Result)
				}
				if req.Error != c.error {
					t.Fatalf("turn-complete error = %q, want %q", req.Error, c.error)
				}
				if c.result != "" && req.Result != c.result {
					t.Fatalf("turn-complete result = %q, want %q", req.Result, c.result)
				}
			})
		}
	}
}

func censusClaudeAPIError(t *testing.T) TurnCompleteRequest {
	isolateClaudeRegionEnv(t)
	rig := newRegionRig(t, regionAnswerAllowed, anthropicKey(), func(TurnCompleteRequest) string { return stAwaitingInput },
		fakeStep{Await: "user"}, fakeStep{Emit: "replay_user"}, fakeStep{Emit: "system_init"},
		fakeStep{Emit: "assistant", Text: openCodeFailedReply},
		fakeStep{Emit: "assistant", Text: claudeCensusAPIError},
		fakeStep{Emit: "result", Text: claudeCensusAPIError},
	)
	return *rig.awaitSettled("turn-1")
}

func censusCodexFailedTurn(t *testing.T) TurnCompleteRequest {
	req, _ := runCodexCapacitySession(t, []map[string]interface{}{
		{"method": "item/agentMessage/delta", "params": map[string]interface{}{"threadId": "thread-fake-session", "delta": openCodeFailedReply}},
		{"method": "turn/completed", "params": map[string]interface{}{
			"threadId": "thread-fake-session",
			"turn": map[string]interface{}{"id": "turn-fake-session", "status": "failed",
				"error": map[string]interface{}{"message": "stream disconnected before completion"}},
		}},
	})
	return req
}

// censusKimiTurn runs one Kimi turn through the supervisor, on the ACP driver or the Kimi Server one, against a
// fake that replies and then ends the prompt as end says.
func censusKimiTurn(acp bool, end fakeKimiPromptEnd) func(t *testing.T) TurnCompleteRequest {
	return func(t *testing.T) TurnCompleteRequest {
		if acp {
			useKimiACPRuntime(t)
		}
		fake := newFakeKimiEngine(t, map[string]interface{}{
			"sessionUpdate": "agent_message_chunk",
			"content":       map[string]interface{}{"type": "text", "text": openCodeFailedReply},
		}).withPromptEnd(end)
		t.Setenv("PATH", fake.Dir+string(os.PathListSeparator)+os.Getenv("PATH"))
		home, err := os.MkdirTemp("", "ors") // a short ORBIT_HOME: the session's socket path is capped
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.RemoveAll(home) })
		t.Setenv("ORBIT_HOME", home)
		job := &ClaimedSession{
			SessionID:   "sess-kimi-census",
			SessionUUID: "11111111-2222-3333-4444-555555555557",
			Title:       "fail after a reply",
			Provider:    providerKimi,
			Agent: AgentExecConfig{
				Provider: providerKimi,
				Env: map[string]string{
					"KIMI_CODE_HOME":     filepath.Join(t.TempDir(), ".kimi-code"),
					"KIMI_MODEL_NAME":    "test-model",
					"KIMI_MODEL_API_KEY": "test-key",
				},
			},
		}
		api := newRunnerStopControlPlane()
		api.queue(RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "go"})
		superviseUntilRunnerStop(t, job, true, api)
		awaitCondition(t, 30*time.Second, "turn-1 was never answered", func() bool { return api.settled("turn-1") })
		for _, c := range api.turnCompletions() {
			if c.TurnID == "turn-1" {
				return c
			}
		}
		t.Fatal("turn-1 settled with no turn-complete")
		return TurnCompleteRequest{}
	}
}

func censusAntigravityFailedPrompt(t *testing.T) TurnCompleteRequest {
	var completed []TurnCompleteRequest
	d := &agyACPDriver{
		ctx:     context.Background(),
		job:     &ClaimedSession{SessionID: "s-census", Provider: providerAntigravity},
		emit:    func(string, map[string]interface{}) {},
		emitFor: func(string, string, map[string]interface{}) {},
		setTurn: func(string) {},
		completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
			completed = append(completed, req)
			return nil
		},
		turn: newAgyACPActiveTurn(context.Background(), "t1", "req-1"),
	}
	d.handleUpdate(map[string]interface{}{"update": map[string]interface{}{
		"sessionUpdate": "agent_message_chunk", "content": map[string]interface{}{"type": "text", "text": openCodeFailedReply}}})
	d.finishTurn(&agyACPPromptSettled{reqID: "req-1", err: errors.New("agy acp exited before answering the prompt")}, "")
	if len(completed) != 1 {
		t.Fatalf("turn-completes = %+v, want one", completed)
	}
	return completed[0]
}

// acpReplyChunk is an ACP session/update carrying the agent's reply.
func acpReplyChunk(sessionID string) map[string]interface{} {
	return map[string]interface{}{"sessionId": sessionID, "update": map[string]interface{}{
		"sessionUpdate": "agent_message_chunk", "messageId": "m1",
		"content": map[string]interface{}{"type": "text", "text": openCodeFailedReply}}}
}

func censusCursorFailedPrompt(t *testing.T) TurnCompleteRequest {
	var events cursorEvents
	m := newCursorEventMapper(events.emitFor)
	m.bind("s")
	if err := m.begin("t1"); err != nil {
		t.Fatal(err)
	}
	m.update(acpReplyChunk("s"))
	req, ok := m.settle("t1", nil, errors.New("cursor-agent exited before answering the prompt"))
	if !ok {
		t.Fatal("the turn did not settle")
	}
	return req
}

func censusGrokFailedPrompt(t *testing.T) TurnCompleteRequest {
	emitFor, _ := collectGrokEvents()
	m := newGrokEventMapper(emitFor, nil)
	m.bind("s")
	if err := m.begin("t1", false); err != nil {
		t.Fatal(err)
	}
	m.update(acpReplyChunk("s"))
	req, ok := m.settle("t1", nil, errors.New("grok exited before answering the prompt"))
	if !ok {
		t.Fatal("the turn did not settle")
	}
	return req
}

func censusDshFailedPrompt(t *testing.T) TurnCompleteRequest {
	m := newDshEventMapper("s", func(string, string, map[string]interface{}) {})
	if err := m.begin("t1"); err != nil {
		t.Fatal(err)
	}
	if err := m.update(acpReplyChunk("s")); err != nil {
		t.Fatal(err)
	}
	req, ok := m.settle("t1", nil, errors.New("dsh exited before answering the prompt"))
	if !ok {
		t.Fatal("the turn did not settle")
	}
	return req
}

func censusPiFailedCall(t *testing.T) TurnCompleteRequest {
	m, _ := piTestMapper()
	m.begin("t1")
	for _, ev := range []map[string]interface{}{
		{"type": "turn_start"},
		{"type": "message_update", "assistantMessageEvent": map[string]interface{}{"type": "text_end", "content": openCodeFailedReply}},
		{"type": "message_end", "message": map[string]interface{}{"role": "assistant", "stopReason": "error", "errorMessage": "upstream 500"}},
	} {
		m.handle(ev)
	}
	req, ok := m.settle("t1", false, nil)
	if !ok {
		t.Fatal("the turn did not settle")
	}
	return req
}
