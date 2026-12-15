package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

// Kimi keeps, per session and for its process's life, the route and body first sent under each prompt_id
// (kap-server's beginPromptAttempt), and answers 40927 PROMPT_ID_CONFLICT to another request under the same id.
// Session 47ENBSbNiShGr693M1pvRR ended on one (2026-12-14): the completion of turn 15 waited three minutes for its
// answer, the turn's lease ran out meanwhile, the inbox handed the turn out again with the restart note before its
// text, and once the completion was answered that copy was sent to POST .../prompts as a new turn.

// kimiPromptRequest is one POST .../prompts or .../steer as it went out, and the code Kimi answered it with.
type kimiPromptRequest struct {
	route, promptID, text string
	code                  int
}

// recordKimiPrompts records every prompt and steer this process posts, through http.DefaultTransport.
type recordKimiPrompts struct {
	next http.RoundTripper
	mu   sync.Mutex
	sent []kimiPromptRequest
}

func withRecordedKimiPrompts(t *testing.T) *recordKimiPrompts {
	t.Helper()
	r := &recordKimiPrompts{next: http.DefaultTransport}
	http.DefaultTransport = r
	t.Cleanup(func() { http.DefaultTransport = r.next })
	return r
}

func (r *recordKimiPrompts) RoundTrip(req *http.Request) (*http.Response, error) {
	route := req.URL.Path[strings.LastIndex(req.URL.Path, "/")+1:]
	if req.Method != http.MethodPost || (route != "prompts" && route != "steer") {
		return r.next.RoundTrip(req)
	}
	raw, err := io.ReadAll(req.Body)
	if err != nil {
		return nil, err
	}
	req.Body = io.NopCloser(bytes.NewReader(raw))
	resp, err := r.next.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	answer, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	if err != nil {
		return nil, err
	}
	resp.Body = io.NopCloser(bytes.NewReader(answer))
	var body struct {
		PromptID string `json:"prompt_id"`
		Content  []struct {
			Text string `json:"text"`
		} `json:"content"`
	}
	var env kimiServerEnvelope
	_ = json.Unmarshal(raw, &body)
	_ = json.Unmarshal(answer, &env)
	text := ""
	for _, part := range body.Content {
		text += part.Text
	}
	if _, after, ok := strings.Cut(text, "</orbit-agent-instructions>"); ok {
		text = strings.TrimSpace(after)
	}
	r.mu.Lock()
	r.sent = append(r.sent, kimiPromptRequest{route: route, promptID: body.PromptID, text: text, code: env.Code})
	r.mu.Unlock()
	return resp, nil
}

func (r *recordKimiPrompts) requests() []kimiPromptRequest {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]kimiPromptRequest(nil), r.sent...)
}

const (
	redeliveredTurnText = "[Orbit] The last message you were working on was interrupted because its runner restarted\n\nstart work"
	wakeAsSteerText     = "a job ended; this message was added to the turn you are in"
	wakeAsMessageText   = "a job ended; the control plane opened this turn for it"
)

// redeliverWhileCompletionWaits plays the incident: a steer Kimi takes into turn-1, the completion of turn-1 waiting
// for its answer, and meanwhile turn-1 handed out again and a wake aimed at it as a steer, which the completion then
// makes a message of its own. The session has to go on, and the wake to run.
func redeliverWhileCompletionWaits(t *testing.T, h *kimiServerTestHarness, sent *recordKimiPrompts, startTimeout time.Duration) {
	t.Helper()
	defer func() {
		if t.Failed() {
			h.evMu.Lock()
			defer h.evMu.Unlock()
			t.Logf("requests sent: %+v", sent.requests())
			for _, e := range h.events {
				t.Logf("event %s: %s", e.typ, clip(fmt.Sprint(e.payload), 300))
			}
		}
	}()
	answerCompletion := h.holdCompletion("turn-1")
	h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "start work"}
	h.waitForEvent(startTimeout, func(_ string, typ string, p map[string]interface{}) bool {
		return typ == evToolUse && p["name"] == "Bash"
	})
	h.inbox <- RunInboxResponse{
		TurnID: "steer-1", Kind: "steer", Content: "FIRST_STEER", TargetTurnID: "turn-1", SteerRequeue: true,
	}
	for base := false; !base; {
		c := h.waitCompletion(30 * time.Second)
		if c.Status != stSucceeded {
			t.Fatalf("completion %+v, want succeeded", c)
		}
		base = c.TurnID == "turn-1"
	}

	// turn-1 is over for Kimi and still open for the control plane.
	h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: redeliveredTurnText}
	h.inbox <- RunInboxResponse{
		TurnID: "wake-1", Kind: "steer", Content: wakeAsSteerText, TargetTurnID: "turn-1", SteerRequeue: true,
	}
	for len(h.inbox) > 0 {
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond) // both fetched, and waiting behind the completion
	answerCompletion()
	h.inbox <- RunInboxResponse{TurnID: "wake-1", Kind: "message", Content: wakeAsMessageText}

	for ran := false; !ran; {
		select {
		case c := <-h.completions:
			if c.Status == stFailed {
				t.Errorf("turn %s was reported FAILED, which ends the session: %s", c.TurnID, c.Error)
				ran = true
				break
			}
			ran = c.TurnID == "wake-1" && c.Subtype == "completed"
		case status := <-h.done:
			h.done <- status
			t.Fatalf("the session ended %s; requests sent: %+v", status, sent.requests())
		case <-time.After(20 * time.Second):
			t.Errorf("the wake never ran")
			ran = true
		}
	}
	for _, r := range sent.requests() {
		t.Logf("POST .../%s prompt_id=%s answered code=%d body text=%q", r.route, r.promptID, r.code, clip(r.text, 160))
		if r.code == 40927 {
			t.Errorf("Kimi answered 40927 PROMPT_ID_CONFLICT to POST .../%s prompt_id=%s body text=%q", r.route, r.promptID, clip(r.text, 160))
		}
	}
}

func TestKimiServerRealTurnHandedOutAgainWhileItsCompletionWaits(t *testing.T) {
	requireRealKimiCLI(t)
	sent := withRecordedKimiPrompts(t)
	llm := newKimiMockLLMServer(t)
	llm.push(kimiMockToolCallReply("Bash", map[string]interface{}{"command": "sleep 1.2 && echo TOOL_OK"}, "call_s1", "", "running tool"))
	h := startRealKimiServerHarness(t, llm, t.TempDir(), t.TempDir(), "", "auto")
	defer h.endAndWait()
	redeliverWhileCompletionWaits(t, h, sent, 20*time.Second)
}

func TestKimiServerTurnHandedOutAgainWhileItsCompletionWaits(t *testing.T) {
	sent := withRecordedKimiPrompts(t)
	fake := newFakeKimiEngine(t,
		map[string]interface{}{
			"sessionUpdate": "tool_call", "toolCallId": "call_1", "title": "Bash",
			"rawInput": map[string]interface{}{"command": "sleep 1"},
		},
		map[string]interface{}{"waitSteerMs": 500},
		map[string]interface{}{
			"sessionUpdate": "tool_call_update", "toolCallId": "call_1", "status": "completed", "rawOutput": "tool done",
		},
	)
	h := startFakeKimiServerHarness(t, fake, "auto")
	defer h.endAndWait()
	redeliverWhileCompletionWaits(t, h, sent, 5*time.Second)
}

// A turn that finished and is handed out again by a fetch of its own is one the control plane put back in its queue:
// it runs, under a prompt id Kimi has not seen. A 40927 all the same costs at most that turn. The session goes on.
func TestKimiServerPromptConflictOnAFinishedTurnLeavesTheSessionRunning(t *testing.T) {
	for _, c := range []struct {
		name      string
		conflicts []string
		want      string
	}{
		{"handed out again", nil, stSucceeded},
		{"refused once", []string{"turn-1-retry-1"}, stSucceeded},
		{"refused twice", []string{"turn-1-retry-1", "turn-1-retry-2"}, stInterrupted},
	} {
		t.Run(c.name, func(t *testing.T) {
			sent := withRecordedKimiPrompts(t)
			fake := newFakeKimiEngine(t, map[string]interface{}{
				"sessionUpdate": "agent_message_chunk", "content": map[string]interface{}{"type": "text", "text": "OK"},
			}).withConflictsOn(c.conflicts...)
			h := startFakeKimiServerHarness(t, fake, "auto")
			defer h.endAndWait()
			run := func(turnID, content, want string) {
				t.Helper()
				h.inbox <- RunInboxResponse{TurnID: turnID, Kind: "message", Content: content}
				got := h.waitCompletion(10 * time.Second)
				if got.TurnID != turnID || got.Status != want {
					t.Errorf("completion of %s = %+v, want %s; requests sent: %+v", turnID, got, want, sent.requests())
				}
				if turnCompletionEndsSession(got) {
					t.Errorf("the completion of %s ends the session: %s", turnID, got.Error)
				}
			}
			run("turn-1", "start work", stSucceeded)
			time.Sleep(200 * time.Millisecond) // a fetch begun after the completion brings the next one
			run("turn-1", redeliveredTurnText, c.want)
			run("turn-2", "next", stSucceeded)
		})
	}
}

// What a real Kimi does with a prompt_id it has seen: the fake's beginPrompt is written from this.
func TestKimiServerRealPromptIDIsBoundToItsFirstRequest(t *testing.T) {
	requireRealKimiCLI(t)
	llm := newKimiMockLLMServer(t)
	job := &ClaimedSession{SessionID: "kimi-conflict", SessionUUID: "kimi-conflict", Provider: providerKimi,
		Agent: AgentExecConfig{Provider: providerKimi, PermissionMode: "auto", Env: map[string]string{
			"KIMI_MODEL_NAME": "fake-model", "KIMI_MODEL_API_KEY": "sk-test",
			"KIMI_MODEL_PROVIDER_TYPE": "kimi", "KIMI_MODEL_BASE_URL": llm.server.URL + "/v1",
		}}}
	ctx := t.Context()
	execDir := t.TempDir()
	client, err := startKimiServer(ctx, job, execDir, t.TempDir(), func(string, map[string]interface{}) {})
	if err != nil {
		t.Fatal(err)
	}
	defer client.close()
	d := &kimiServerDriver{ctx: ctx, job: job, execDir: execDir, client: client}
	sid, err := d.startOrResumeSession(ctx)
	if err != nil {
		t.Fatal(err)
	}
	post := func(route, id, text string) int {
		_, err := client.doJSON(ctx, http.MethodPost, "/api/v1/sessions/"+sid+"/"+route, map[string]interface{}{
			"prompt_id": id, "content": []map[string]interface{}{{"type": "text", "text": text}},
		}, kimiServerRequestTimeout)
		var apiErr *kimiServerAPIError
		if errors.As(err, &apiErr) {
			return apiErr.Code
		}
		if err != nil {
			t.Fatal(err)
		}
		return 0
	}
	for _, c := range []struct {
		what, route, id, text string
		want                  int
	}{
		{"a first prompt", "prompts", "turn-1", "start work", 0},
		{"the same request again", "prompts", "turn-1", "start work", 0},
		{"the same id, another body", "prompts", "turn-1", redeliveredTurnText, 40927},
		{"the same id and body, another route", "steer", "turn-1", "start work", 40927},
		{"a steer", "steer", "wake-1", wakeAsSteerText, 0},
		{"the steer's id as a prompt", "prompts", "wake-1", wakeAsMessageText, 40927},
		{"another id", "prompts", "turn-1-retry-1", redeliveredTurnText, 0},
	} {
		got := post(c.route, c.id, c.text)
		t.Logf("%s: POST .../%s prompt_id=%s -> code %d", c.what, c.route, c.id, got)
		if got != c.want {
			t.Errorf("%s: code %d, want %d", c.what, got, c.want)
		}
	}
}
