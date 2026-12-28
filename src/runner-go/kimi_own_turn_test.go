package main

import (
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

// The real `kimi server` 2.10.1 opens a turn of its own when a background task ends. Orbit's next
// message arrives while that turn runs. The message must be sent once, and its Orbit turn answered
// with the reply to its own text, not with what Kimi said in its own turn.
func TestKimiServerRealOwnTurnEndingWhileAMessageWaits(t *testing.T) {
	for _, tc := range []struct {
		name string
		wait time.Duration // kimiForeignTurnWait: 0 sends at once, so Kimi queues it behind its own turn
	}{
		{"waits the own turn out", kimiForeignTurnWait},
		{"queued behind it", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			defer func(prev time.Duration) { kimiForeignTurnWait = prev }(kimiForeignTurnWait)
			kimiForeignTurnWait = tc.wait

			llm := newKimiMockLLMServer(t)
			ownTurnRunning := make(chan struct{})
			var ownOnce sync.Once
			var mu sync.Mutex
			var answered []string
			reply := func(w http.ResponseWriter, req kimiMockChatReq, idx int) {
				last := req.Messages[len(req.Messages)-1]
				texts := req.userTexts()
				lastText := ""
				if len(texts) > 0 {
					lastText = texts[len(texts)-1]
				}
				switch {
				case last.Role == "tool":
					kimiMockTextReply("STARTED_THE_JOB", "")(w, req, idx)
				case strings.Contains(lastText, "START_BG"):
					kimiMockToolCallReply("Bash", map[string]interface{}{
						"command":           "sleep 2 && echo BG_DONE",
						"run_in_background": true,
						"description":       "short background job",
					}, "call_bg", "", "")(w, req, idx)
				case strings.Contains(lastText, "REPLY_P2"):
					mu.Lock()
					answered = append(answered, lastText)
					mu.Unlock()
					kimiMockTextReply("ANSWER_TO_P2", "")(w, req, idx)
				default:
					// Kimi's own turn, opened by the background task's notification: slow enough that
					// Orbit's message arrives while it runs.
					ownOnce.Do(func() { close(ownTurnRunning) })
					time.Sleep(3 * time.Second)
					kimiMockTextReply("OWN_TURN_CHATTER", "")(w, req, idx)
				}
			}
			for i := 0; i < 12; i++ {
				llm.push(reply)
			}

			h := startRealKimiServerHarness(t, llm, t.TempDir(), t.TempDir(), "", "auto")
			defer h.endAndWait()

			h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "START_BG"}
			c1 := h.waitCompletion(30 * time.Second)
			if c1.TurnID != "turn-1" || c1.Status != stSucceeded {
				t.Fatalf("turn-1 = %+v, want it to succeed", c1)
			}

			select {
			case <-ownTurnRunning:
			case <-time.After(30 * time.Second):
				t.Fatal("Kimi never opened a turn of its own after the background task ended")
			}
			h.inbox <- RunInboxResponse{TurnID: "turn-2", Kind: "message", Content: "REPLY_P2"}
			c2 := h.waitCompletion(40 * time.Second)
			if c2.TurnID != "turn-2" || c2.Status != stSucceeded || c2.Result != "ANSWER_TO_P2" {
				t.Fatalf("turn-2 = %+v, want it answered with ANSWER_TO_P2", c2)
			}
			mu.Lock()
			defer mu.Unlock()
			if len(answered) != 1 {
				t.Fatalf("the model was asked to answer REPLY_P2 %d times, want once", len(answered))
			}
		})
	}
}
