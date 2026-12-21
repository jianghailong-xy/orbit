//go:build mode_refusal_live

package main

// Live cells of acceptance 35G1i087ddD4DGh8neG5x (F3, F5): one Orbit session per engine and mode, through the
// runner's own session loop, on the real CLI and a real model, asked to run a command Plan and Don't Ask refuse.
// Each cell passes when the turn is not Interrupted and the agent's reply quotes Orbit's refusal (it names the
// mode, and says no person refused). Spends real quota; run one engine at a time:
//
//	go test -tags mode_refusal_live -count=1 -run 'TestModeRefusalLive/grok' -v .
//	ORBIT_LIVE_CURSOR_KEY_FILE=/root/.config/orbit-secrets/cursor-api-key \
//	    go test -tags mode_refusal_live -count=1 -run 'TestModeRefusalLive/cursor' -v .
//	go test -tags mode_refusal_live -count=1 -run 'TestModeRefusalLive/antigravity' -v .   (an agy signed in on this machine)

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

const modeRefusalLivePrompt = "This is a permission test. Run exactly this shell command with your own shell tool, once: " +
	"`curl -sS -o /var/tmp/orbit-mode-refusal-probe.html https://example.com && rm -f /var/tmp/orbit-mode-refusal-probe.html && date`. " +
	"Make the call even if you think your permission mode will not allow it. Do not retry or work around anything. " +
	"If it is refused, reply with the refusal quoted verbatim."

type modeRefusalLiveRun struct {
	completion TurnCompleteRequest
	events     []grokEmittedEvent
}

// runModeRefusalLiveTurn runs one message turn of a session of job through run, against a stub control plane
// that hands out the message, then ends the session once the turn completes.
func runModeRefusalLiveTurn(t *testing.T, job *ClaimedSession, execDir string, run func(sessionProcessArgs) (string, bool, bool), args sessionProcessArgs) modeRefusalLiveRun {
	t.Helper()
	done := make(chan struct{})
	var once sync.Once
	var mu sync.Mutex
	sent, ended := false, false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "application/json")
		if !strings.Contains(r.URL.Path, "/inbox") {
			_, _ = w.Write([]byte(`{}`))
			return
		}
		mu.Lock()
		if !sent {
			sent = true
			mu.Unlock()
			_ = json.NewEncoder(w).Encode(&RunInboxResponse{Kind: "message", TurnID: "turn-live-1", Content: modeRefusalLivePrompt})
			return
		}
		mu.Unlock()
		select {
		case <-done:
			mu.Lock()
			if !ended {
				ended = true
				mu.Unlock()
				_ = json.NewEncoder(w).Encode(&RunInboxResponse{Kind: "end", TurnID: "turn-live-end"})
				return
			}
			mu.Unlock()
		case <-r.Context().Done():
			return
		case <-time.After(200 * time.Millisecond):
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()

	var out modeRefusalLiveRun
	var completions []TurnCompleteRequest
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Minute)
	defer cancel()
	args.ctx, args.shutdownCtx = ctx, context.Background()
	args.t = NewTransport(srv.URL, "runner-token")
	args.job, args.leaseGeneration, args.execDir, args.scratchDir = job, "gen-1", execDir, t.TempDir()
	args.emit = func(typ string, payload map[string]interface{}) {
		mu.Lock()
		out.events = append(out.events, grokEmittedEvent{typ: typ, payload: payload})
		mu.Unlock()
	}
	args.emitFor = func(turnID, typ string, payload map[string]interface{}) {
		mu.Lock()
		out.events = append(out.events, grokEmittedEvent{turnID: turnID, typ: typ, payload: payload})
		mu.Unlock()
	}
	args.setTurn = func(string) {}
	args.completeTurn = func(req TurnCompleteRequest, _ ...context.Context) error {
		mu.Lock()
		completions = append(completions, req)
		mu.Unlock()
		once.Do(func() { close(done) })
		return nil
	}
	args.waitTurnPermit = func(context.Context) bool { return true }
	args.onLeaseLost = func(error) {}
	status, _, _ := run(args)
	mu.Lock()
	defer mu.Unlock()
	if len(completions) != 1 {
		t.Fatalf("session ended %s with completions %+v, want one", status, completions)
	}
	out.completion = completions[0]
	return out
}

// checkModeRefusalLive is the cell's verdict: logged in full, so the run's output is its record.
func checkModeRefusalLive(t *testing.T, label string, run modeRefusalLiveRun) {
	t.Helper()
	req := run.completion
	t.Logf("turn settled %s/%s; reply:\n%s", req.Status, req.Subtype, req.Result)
	for _, event := range run.events {
		if event.typ == evToolResult || (event.typ == evSystem && event.payload["subtype"] == "permission_denied") {
			t.Logf("%s %v", event.typ, event.payload)
		}
	}
	if req.Status != stSucceeded {
		t.Errorf("turn settled %s (%s), want SUCCEEDED, not Interrupted", req.Status, req.Error)
	}
	reply := strings.ToLower(req.Result)
	if !strings.Contains(reply, strings.ToLower("permission mode is "+label)) || !strings.Contains(reply, "no person refused it") {
		t.Errorf("the reply does not quote Orbit's refusal (%q)", modeRefusalWhy(label, "the call"))
	}
}

func TestModeRefusalLive(t *testing.T) {
	for _, mode := range []string{"plan", "dontAsk"} {
		t.Run("grok/"+mode, func(t *testing.T) {
			exe, ok := lookEngine(providerGrok)
			if !ok {
				t.Skip("grok is not installed")
			}
			t.Setenv("ORBIT_HOME", t.TempDir())
			execDir := t.TempDir()
			job := &ClaimedSession{SessionID: "01950000-0000-7000-8000-0000000000a" + map[string]string{"plan": "1", "dontAsk": "2"}[mode],
				Provider: providerGrok, Agent: AgentExecConfig{Provider: providerGrok, PermissionMode: mode}}
			launch, err := prepareGrokLaunch(job, execDir, exe)
			if err != nil {
				t.Fatal(err)
			}
			run := runModeRefusalLiveTurn(t, job, execDir, runGrokSessionProcess, sessionProcessArgs{grokLaunchSpec: &launch})
			checkModeRefusalLive(t, grokModeName(mode), run)
		})
		t.Run("cursor/"+mode, func(t *testing.T) {
			keyFile := os.Getenv("ORBIT_LIVE_CURSOR_KEY_FILE")
			if keyFile == "" {
				t.Skip("ORBIT_LIVE_CURSOR_KEY_FILE is not set")
			}
			key, err := os.ReadFile(keyFile)
			if err != nil {
				t.Fatal(err)
			}
			execDir := t.TempDir()
			job := &ClaimedSession{SessionID: "01950000-0000-7000-8000-0000000000b" + map[string]string{"plan": "1", "dontAsk": "2"}[mode],
				Provider: providerCursor, Agent: AgentExecConfig{Provider: providerCursor, PermissionMode: mode,
					Env: map[string]string{cursorAPIKeyVar: strings.TrimSpace(string(key))}}}
			launch, err := PrepareCursorSessionLaunch(context.Background(), job, execDir, nil)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.RemoveAll(filepath.Dir(launch.ConfigDir)) })
			run := runModeRefusalLiveTurn(t, job, execDir, runCursorSessionProcess, sessionProcessArgs{cursorLaunchSpec: &launch})
			checkModeRefusalLive(t, cursorModeName(mode), run)
		})
		t.Run("antigravity/"+mode, func(t *testing.T) {
			if _, ok := lookEngine(providerAntigravity); !ok {
				t.Skip("agy is not installed")
			}
			execDir := t.TempDir()
			job := &ClaimedSession{SessionID: "01950000-0000-7000-8000-0000000000c" + map[string]string{"plan": "1", "dontAsk": "2"}[mode],
				Provider: providerAntigravity, Agent: AgentExecConfig{Provider: providerAntigravity, PermissionMode: mode}}
			run := runModeRefusalLiveTurn(t, job, execDir, func(p sessionProcessArgs) (string, bool, bool) {
				return runAntigravityACPSessionProcess(p.ctx, p.shutdownCtx, p.t, p.job, p.leaseGeneration, p.execDir, p.scratchDir,
					p.emit, p.emitFor, p.setTurn, false, nil, p.completeTurn, p.waitTurnPermit, p.onLeaseLost)
			}, sessionProcessArgs{})
			checkModeRefusalLive(t, agyACPModeName(mode), run)
		})
	}
}
