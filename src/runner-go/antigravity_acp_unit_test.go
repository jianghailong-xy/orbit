package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

// These tests drive only in-memory ACP driver state and a mock ACP client, so
// unlike antigravity_acp_test.go they carry no build constraint and run on Windows.

func newMockAgyACPClient(t *testing.T, handler func(msg agyACPRPCMessage) (interface{}, *agyACPRPCError)) (*agyACPClient, chan agyACPRPCMessage) {
	t.Helper()
	writes := make(chan agyACPWrite, 16)
	done := make(chan struct{})
	seen := make(chan agyACPRPCMessage, 16)
	c := &agyACPClient{
		cancel:     func() {},
		pending:    map[string]chan agyACPReply{},
		promptReqs: map[string]bool{},
		writes:     writes,
		updates:    make(chan map[string]interface{}, 16),
		permReqs:   make(chan agyACPPermReq, 16),
		promptDone: make(chan agyACPPromptSettled, 16),
		done:       done,
		exited:     make(chan struct{}),
	}
	go func() {
		defer close(c.exited)
		for {
			select {
			case w := <-writes:
				if w.ack != nil {
					w.ack <- nil
				}
				var msg agyACPRPCMessage
				if err := json.Unmarshal(w.wire, &msg); err != nil {
					continue
				}
				seen <- msg
				if msg.Method != "" && handler != nil {
					res, rpcErr := handler(msg)
					key := agyACPIDKey(msg.ID)
					c.mu.Lock()
					ch := c.pending[key]
					delete(c.pending, key)
					c.mu.Unlock()
					if ch != nil {
						if rpcErr != nil {
							ch <- agyACPReply{Err: &agyACPCallError{Code: rpcErr.Code, Message: rpcErr.Message}}
						} else {
							raw, _ := json.Marshal(res)
							ch <- agyACPReply{Result: raw}
						}
					}
				}
			case <-done:
				return
			}
		}
	}()
	t.Cleanup(func() { c.closeOnce.Do(func() { close(done) }) })
	return c, seen
}

func TestAgyACPFinishTurnReportsZeroNumTurnsWhenNoPromptSent(t *testing.T) {
	var turnEndNumTurns int = -1
	var completed []TurnCompleteRequest
	d := &agyACPDriver{
		ctx: context.Background(),
		job: &ClaimedSession{SessionID: "s-preprompt", Provider: providerAntigravity},
		emit: func(evType string, payload map[string]interface{}) {
			if evType == evTurnEnd {
				turnEndNumTurns = toInt(payload["numTurns"])
			}
		},
		setTurn: func(string) {},
		completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
			completed = append(completed, req)
			return nil
		},
		turn: newAgyACPActiveTurn(context.Background(), "t1", ""),
	}

	d.finishTurn(nil, "failed to start Antigravity: session/new: context deadline exceeded")

	if len(completed) != 1 {
		t.Fatalf("completions = %d, want 1", len(completed))
	}
	if completed[0].NumTurns != 0 {
		t.Fatalf("TurnCompleteRequest.NumTurns = %d, want 0 when no prompt was sent", completed[0].NumTurns)
	}
	if turnEndNumTurns != 0 {
		t.Fatalf("evTurnEnd numTurns = %d, want 0 when no prompt was sent", turnEndNumTurns)
	}
	if completed[0].Admission == nil || !*completed[0].Admission {
		t.Fatalf("TurnCompleteRequest.Admission = %v, want true (admission failure)", completed[0].Admission)
	}
}

func TestAgyACPStartupFailureCarriesModelCapacity(t *testing.T) {
	var completed []TurnCompleteRequest
	d := &agyACPDriver{
		ctx:     context.Background(),
		job:     &ClaimedSession{SessionID: "s-unknown-model", Provider: providerAntigravity, Agent: AgentExecConfig{Model: "gemini-4-neon"}},
		emit:    func(string, map[string]interface{}) {},
		setTurn: func(string) {},
		completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
			completed = append(completed, req)
			return nil
		},
		turn: newAgyACPActiveTurn(context.Background(), "t1", ""),
	}

	d.finishTurn(nil, agyUnknownModel)

	if len(completed) != 1 {
		t.Fatalf("completions = %d, want 1", len(completed))
	}
	failure := completed[0].Failure
	if failure == nil || failure.Kind != failureCapacity || failure.Scope != failureScopeModel {
		t.Fatalf("failure = %+v, want CAPACITY with model scope", failure)
	}
	if completed[0].Admission == nil || !*completed[0].Admission {
		t.Fatalf("admission = %v, want true", completed[0].Admission)
	}
}

func TestAgyFinishTurnReportsZeroNumTurnsBeforeInit(t *testing.T) {
	var turnEndNumTurns int = -1
	var completed []TurnCompleteRequest
	d := &agyDriver{
		ctx: context.Background(),
		job: &ClaimedSession{SessionID: "s-preinit", Provider: providerAntigravity},
		emit: func(evType string, payload map[string]interface{}) {
			if evType == evTurnEnd {
				turnEndNumTurns = toInt(payload["numTurns"])
			}
		},
		setTurn: func(string) {},
		completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
			completed = append(completed, req)
			return nil
		},
		turn: newAgyTurn("t1"),
	}

	d.failTurn("failed to start Antigravity: session/new: context deadline exceeded")

	if len(completed) != 1 {
		t.Fatalf("completions = %d, want 1", len(completed))
	}
	if completed[0].NumTurns != 0 || turnEndNumTurns != 0 {
		t.Fatalf("NumTurns = (%d, %d), want (0, 0) when turn was never sent", completed[0].NumTurns, turnEndNumTurns)
	}
}

func TestAgyACPApplySessionConfigDistinguishesTimeoutFromModelRejection(t *testing.T) {
	t.Run("set_mode_timeout", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
		defer cancel()
		client, _ := newMockAgyACPClient(t, func(msg agyACPRPCMessage) (interface{}, *agyACPRPCError) {
			<-ctx.Done()
			time.Sleep(30 * time.Millisecond)
			return nil, nil
		})
		d := &agyACPDriver{
			job:       &ClaimedSession{Agent: AgentExecConfig{PermissionMode: "acceptEdits", Model: "gemini-4-neon"}},
			client:    client,
			sessionID: "acp-s1",
		}
		err := d.applySessionConfig(ctx)
		if err == nil || !strings.HasPrefix(err.Error(), "session/set_mode(accept-edits): ") || !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("applySessionConfig = %v, want session/set_mode(accept-edits): context deadline exceeded", err)
		}
	})

	t.Run("set_model_timeout", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
		defer cancel()
		client, _ := newMockAgyACPClient(t, func(msg agyACPRPCMessage) (interface{}, *agyACPRPCError) {
			if msg.Method == "session/set_mode" {
				return map[string]interface{}{}, nil
			}
			<-ctx.Done()
			time.Sleep(30 * time.Millisecond)
			return nil, nil
		})
		d := &agyACPDriver{
			job:       &ClaimedSession{Agent: AgentExecConfig{PermissionMode: "acceptEdits", Model: "gemini-4-neon"}},
			client:    client,
			sessionID: "acp-s1",
		}
		err := d.applySessionConfig(ctx)
		if err == nil || !strings.HasPrefix(err.Error(), "session/set_model: ") || !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("applySessionConfig = %v, want session/set_model: context deadline exceeded", err)
		}
	})

	t.Run("set_model_rejected", func(t *testing.T) {
		client, _ := newMockAgyACPClient(t, func(msg agyACPRPCMessage) (interface{}, *agyACPRPCError) {
			if msg.Method == "session/set_mode" {
				return map[string]interface{}{}, nil
			}
			return nil, &agyACPRPCError{Code: -32602, Message: "unknown model"}
		})
		d := &agyACPDriver{
			job:       &ClaimedSession{Agent: AgentExecConfig{PermissionMode: "acceptEdits", Model: "bad-model"}},
			client:    client,
			sessionID: "acp-s1",
		}
		err := d.applySessionConfig(context.Background())
		if err == nil || !strings.HasPrefix(err.Error(), `set model "bad-model": `) {
			t.Fatalf("applySessionConfig = %v, want set model \"bad-model\": ...", err)
		}
	})
}
