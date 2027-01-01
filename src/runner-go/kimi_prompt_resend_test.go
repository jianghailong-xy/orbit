package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

// Session 3yrL5eAcX8RSzEyJa1eGrb (2026-12-16): Kimi recorded the prompt and started its turn, but on a host short of
// memory it answered POST .../prompts later than kimiServerPromptTimeout, and the runner failed the running turn.
// Kimi answers that POST only once the turn has launched, and the same id and body again runs nothing twice, so the
// driver sends it again under the same id for kimiServerPromptBudget before it gives the turn up.

// withShortPromptWaits shortens the wait for one answer and the budget for all of them, for one test.
func withShortPromptWaits(t *testing.T, wait, budget time.Duration) {
	t.Helper()
	prevWait, prevBudget := kimiServerPromptTimeout, kimiServerPromptBudget
	kimiServerPromptTimeout, kimiServerPromptBudget = wait, budget
	t.Cleanup(func() { kimiServerPromptTimeout, kimiServerPromptBudget = prevWait, prevBudget })
}

// sentKimiPrompts records the body of every POST .../prompts as the driver sends it, through http.DefaultTransport:
// what the fake has recorded so far depends on how fast its process gets to a request.
type sentKimiPrompts struct {
	next http.RoundTripper
	// endFirstWait, when set, ends the wait for the first request's answer once it closes, as the timeout would.
	endFirstWait <-chan struct{}
	mu           sync.Mutex
	sent         []string
}

func withSentKimiPrompts(t *testing.T, endFirstWait <-chan struct{}) *sentKimiPrompts {
	t.Helper()
	s := &sentKimiPrompts{next: http.DefaultTransport, endFirstWait: endFirstWait}
	http.DefaultTransport = s
	t.Cleanup(func() { http.DefaultTransport = s.next })
	return s
}

func (s *sentKimiPrompts) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Method != http.MethodPost || !strings.HasSuffix(req.URL.Path, "/prompts") {
		return s.next.RoundTrip(req)
	}
	raw, err := io.ReadAll(req.Body)
	if err != nil {
		return nil, err
	}
	req.Body = io.NopCloser(bytes.NewReader(raw))
	s.mu.Lock()
	s.sent = append(s.sent, string(raw))
	first := len(s.sent) == 1
	s.mu.Unlock()
	if !first || s.endFirstWait == nil {
		return s.next.RoundTrip(req)
	}
	ctx, cancel := context.WithCancelCause(req.Context())
	defer cancel(nil)
	go func() {
		select {
		case <-s.endFirstWait:
			cancel(context.DeadlineExceeded)
		case <-ctx.Done():
		}
	}()
	resp, err := s.next.RoundTrip(req.WithContext(ctx))
	if err != nil && context.Cause(ctx) == context.DeadlineExceeded {
		err = context.DeadlineExceeded
	}
	return resp, err
}

func (s *sentKimiPrompts) bodies() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.sent...)
}

// requireOnePromptSentAgain checks that the prompt went more than once and every time under the turn's own id with the
// same body.
func requireOnePromptSentAgain(t *testing.T, sent *sentKimiPrompts, turnID string) {
	t.Helper()
	bodies := sent.bodies()
	if len(bodies) < 2 {
		t.Fatalf("POST .../prompts went %d time(s), want it sent again: %q", len(bodies), bodies)
	}
	for i, b := range bodies {
		if b != bodies[0] {
			t.Errorf("request %d body = %s, want the first request's %s", i+1, b, bodies[0])
		}
		var body map[string]interface{}
		_ = json.Unmarshal([]byte(b), &body)
		if id := firstString(body, "prompt_id"); id != turnID {
			t.Errorf("request %d prompt_id = %q, want %q", i+1, id, turnID)
		}
	}
}

// (1) Kimi stands still past several waits, then takes the prompt and answers: the turn succeeds, every request was
// the same, and the prompt ran once. Also when no POST is ever answered and only the turn's events show Kimi took it:
// the turn runs to its end, and the prompt is not sent again. There the first wait ends when the driver has shown the
// running turn, not on a clock: a wait that ends before the turn is seen rightly sends the prompt again.
func TestKimiServerSlowPromptIsSentAgainUnderTheSameID(t *testing.T) {
	for _, c := range []struct {
		name string
		fake func(*fakeKimiEngine) *fakeKimiEngine
		// resent: Kimi stood still past the first wait. A turn already seen running when it ends is Kimi's acceptance,
		// and the prompt is not sent again.
		resent bool
	}{
		{"answered late", func(f *fakeKimiEngine) *fakeKimiEngine { return f.withStalledPrompts(1300) }, true},
		{"never answered, its turn runs", func(f *fakeKimiEngine) *fakeKimiEngine { return f.withSilentPrompts() }, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			var turnSeen chan struct{}
			if c.resent {
				withShortPromptWaits(t, 300*time.Millisecond, 20*time.Second)
			} else {
				turnSeen = make(chan struct{})
			}
			sent := withSentKimiPrompts(t, turnSeen)
			fake := c.fake(newFakeKimiEngine(t,
				map[string]interface{}{
					"sessionUpdate": "agent_message_chunk", "content": map[string]interface{}{"type": "text", "text": "DONE_ONCE"},
				},
				map[string]interface{}{"sleepMs": 800},
			))
			h := startFakeKimiServerHarness(t, fake, "auto")
			defer h.endAndWait()

			h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "go"}
			if turnSeen != nil {
				h.waitForEvent(15*time.Second, func(_, typ string, _ map[string]interface{}) bool { return typ == evTextDelta })
				close(turnSeen)
			}
			got := h.waitCompletion(15 * time.Second)
			if got.TurnID != "turn-1" || got.Status != stSucceeded || got.Result != "DONE_ONCE" {
				t.Fatalf("completion = %+v, want turn-1 succeeded with DONE_ONCE", got)
			}
			if got.NumTurns != 1 {
				t.Errorf("NumTurns = %d, want 1", got.NumTurns)
			}
			if n := fake.prompts(); n != "1" {
				t.Errorf("the prompt ran %s time(s), want once", n)
			}
			if c.resent {
				requireOnePromptSentAgain(t, sent, "turn-1")
			} else if n := len(sent.bodies()); n != 1 {
				t.Errorf("POST .../prompts went %d times, want once: the running turn showed Kimi took it", n)
			}

			// The session goes on: the next turn runs on the same process.
			h.inbox <- RunInboxResponse{TurnID: "turn-2", Kind: "message", Content: "again"}
			if next := h.waitCompletion(15 * time.Second); next.TurnID != "turn-2" || next.Status != stSucceeded {
				t.Fatalf("next completion = %+v, want turn-2 succeeded", next)
			}
		})
	}
}

// (2) Kimi never answers and never shows the turn: once the budget is spent the process is stopped and the turn ends
// FAILED with 0 engine turns and nothing said or billed, the shape the control plane sends again on its retry ladder
// (runner-api.controller.ts noEngineTurnRan) instead of failing the session for good.
func TestKimiServerUnansweredPromptEndsTheTurnRetryable(t *testing.T) {
	withShortPromptWaits(t, 300*time.Millisecond, 1200*time.Millisecond)
	sent := withSentKimiPrompts(t, nil)
	fake := newFakeKimiEngine(t).withSlowPrompts(60000)
	h := startFakeKimiServerHarness(t, fake, "auto")

	began := time.Now()
	h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "go"}
	got := h.waitCompletion(10 * time.Second)
	if got.TurnID != "turn-1" || got.Status != stFailed {
		t.Fatalf("completion = %+v, want turn-1 failed", got)
	}
	if took := time.Since(began); took < kimiServerPromptBudget {
		t.Errorf("the turn was given up after %s, before the budget of %s", took, kimiServerPromptBudget)
	}
	if got.NumTurns != 0 {
		t.Errorf("NumTurns = %d, want 0: no engine turn ran, which is what the control plane retries", got.NumTurns)
	}
	if got.Admission == nil || !*got.Admission {
		t.Errorf("Admission = %v, want true: the engine produced nothing", got.Admission)
	}
	if !strings.Contains(got.Error, "did not answer this message") || !strings.Contains(got.Error, "Nothing ran") {
		t.Errorf("error = %q, want it to say Kimi did not answer and nothing ran", got.Error)
	}
	if got.FailureCode != failureCodeEngineProtocol || got.NothingRan != nil {
		t.Errorf("code %q, nothingRan %v, want ENGINE_PROTOCOL with its admission to decide the re-send", got.FailureCode, got.NothingRan)
	}
	h.evMu.Lock()
	for _, ev := range h.events {
		if ev.typ == evAssistant || ev.typ == "result" {
			t.Errorf("event %s %v answers the turn; the control plane retries only an unanswered one", ev.typ, ev.payload)
		}
	}
	h.evMu.Unlock()
	requireOnePromptSentAgain(t, sent, "turn-1")
	select {
	case status := <-h.done:
		if status != stFailed {
			t.Errorf("session process ended %s, want %s", status, stFailed)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the Kimi process was not stopped after the turn was given up")
	}
}

// (3) A Stop while the prompt waits for its answer ends the turn interrupted, at once, and the session goes on.
func TestKimiServerStopWhilePromptWaitsEndsTheTurnInterrupted(t *testing.T) {
	withShortPromptWaits(t, 300*time.Millisecond, time.Minute)
	defer func(prev time.Duration) { kimiServerInterruptGrace = prev }(kimiServerInterruptGrace)
	kimiServerInterruptGrace = 30 * time.Second // the Stop must not need the grace timer to end the turn
	sent := withSentKimiPrompts(t, nil)
	fake := newFakeKimiEngine(t).withSlowPrompts(60000)
	h := startFakeKimiServerHarness(t, fake, "auto")
	defer h.endAndWait()

	h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "go"}
	deadline := time.Now().Add(5 * time.Second)
	for len(sent.bodies()) < 2 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if n := len(sent.bodies()); n < 2 {
		t.Fatalf("POST .../prompts went %d time(s), want the Stop to come while it is sent again", n)
	}
	stopped := time.Now()
	h.inbox <- RunInboxResponse{TurnID: "int-1", Kind: "interrupt"}
	got := h.waitCompletion(5 * time.Second)
	if got.TurnID != "turn-1" || got.Status != stInterrupted {
		t.Fatalf("completion = %+v, want turn-1 interrupted", got)
	}
	if took := time.Since(stopped); took > 3*time.Second {
		t.Errorf("the Stop took %s to end the turn", took)
	}
	if turnCompletionEndsSession(got) {
		t.Errorf("the interrupted turn ends the session")
	}
	before := len(sent.bodies())
	time.Sleep(3 * kimiServerPromptTimeout)
	if after := len(sent.bodies()); after != before {
		t.Errorf("the prompt was sent %d more time(s) after the Stop", after-before)
	}
	requireOnePromptSentAgain(t, sent, "turn-1")
}
