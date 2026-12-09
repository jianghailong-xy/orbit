package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// newGrokLoopbackResponsesServer serves minimal OpenAI/xAI `/v1/models` and `/v1/responses`
// endpoints so real `grok agent stdio` binaries can be verified without live provider credentials.
func newGrokLoopbackResponsesServer(t *testing.T) *httptest.Server {
	t.Helper()
	var mu sync.Mutex
	turn := 0
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/models"):
			w.Header().Set("content-type", "application/json")
			_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"grok-4.6","object":"model"},{"id":"grok-4.5","object":"model"}]}`))
			return
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/responses"):
			var req map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&req)
			mu.Lock()
			turn++
			n := turn
			mu.Unlock()
			respID := fmt.Sprintf("resp_real_%d", n)
			itemID := fmt.Sprintf("msg_real_%d", n)
			replyText := "REAL_GROK_OK"

			w.Header().Set("content-type", "text/event-stream")
			w.Header().Set("cache-control", "no-cache")
			flusher, _ := w.(http.Flusher)
			writeSSE := func(event string, data interface{}) {
				b, _ := json.Marshal(data)
				_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, string(b))
				if flusher != nil {
					flusher.Flush()
				}
			}

			writeSSE("response.created", map[string]interface{}{
				"type": "response.created",
				"response": map[string]interface{}{
					"id":     respID,
					"object": "response",
					"status": "in_progress",
					"model":  "grok-4.6",
					"output": []interface{}{},
				},
			})
			writeSSE("response.output_item.added", map[string]interface{}{
				"type":         "response.output_item.added",
				"output_index": 0,
				"item": map[string]interface{}{
					"id":      itemID,
					"type":    "message",
					"role":    "assistant",
					"status":  "in_progress",
					"content": []interface{}{},
				},
			})
			writeSSE("response.output_text.delta", map[string]interface{}{
				"type":          "response.output_text.delta",
				"item_id":       itemID,
				"output_index":  0,
				"content_index": 0,
				"delta":         replyText,
			})
			writeSSE("response.output_text.done", map[string]interface{}{
				"type":          "response.output_text.done",
				"item_id":       itemID,
				"output_index":  0,
				"content_index": 0,
				"text":          replyText,
			})
			writeSSE("response.output_item.done", map[string]interface{}{
				"type":         "response.output_item.done",
				"output_index": 0,
				"item": map[string]interface{}{
					"id":     itemID,
					"type":   "message",
					"role":   "assistant",
					"status": "completed",
					"content": []interface{}{
						map[string]interface{}{"type": "output_text", "text": replyText},
					},
				},
			})
			writeSSE("response.completed", map[string]interface{}{
				"type": "response.completed",
				"response": map[string]interface{}{
					"id":     respID,
					"object": "response",
					"status": "completed",
					"model":  "grok-4.6",
					"output": []interface{}{
						map[string]interface{}{
							"id":     itemID,
							"type":   "message",
							"role":   "assistant",
							"status": "completed",
							"content": []interface{}{
								map[string]interface{}{"type": "output_text", "text": replyText},
							},
						},
					},
					"usage": map[string]interface{}{
						"input_tokens":  12,
						"output_tokens": 3,
						"total_tokens":  15,
					},
				},
			})
			return
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
}

func TestGrokRealCLIAcpSessionCompactionAndCatalog(t *testing.T) {
	exe, ok := lookEngine(providerGrok)
	if !ok {
		if os.Getenv("ORBIT_REQUIRE_GROK_REAL_CLI") == "1" {
			t.Fatal("grok CLI not found on PATH while ORBIT_REQUIRE_GROK_REAL_CLI=1")
		}
		t.Skip("grok CLI not installed on this machine")
	}

	home := t.TempDir()
	cwd := t.TempDir()
	loopback := newGrokLoopbackResponsesServer(t)
	defer loopback.Close()

	// 1. Verify auth probe on clean home (signed out) vs XAI_API_KEY (signed in).
	cleanEnv := []string{"HOME=" + home, "PATH=" + os.Getenv("PATH")}
	if got := probeGrokAuth(context.Background(), exe, cleanEnv); got != authNo {
		t.Fatalf("clean home probeGrokAuth = %v, want authNo", got)
	}
	keyEnv := append(append([]string{}, cleanEnv...),
		"XAI_API_KEY=orbit-real-cli-probe-key",
		grokBaseURLVar+"="+loopback.URL+"/v1",
	)
	if got := probeGrokAuth(context.Background(), exe, keyEnv); got != authYes {
		t.Fatalf("XAI_API_KEY probeGrokAuth = %v, want authYes", got)
	}

	// 2. Verify live model catalog probe against real `grok agent stdio`.
	models, err := fetchGrokModelCatalogWith(context.Background(), exe, keyEnv)
	if err != nil {
		t.Fatalf("fetchGrokModelCatalogWith(real grok): %v", err)
	}
	if len(models) == 0 {
		t.Fatal("real grok model catalog returned 0 models")
	}

	// 3. Drive a resident `grok agent stdio` ACP session: initialize, session/new, prompt, /compact, session/resume.
	job := &ClaimedSession{
		SessionID: "real-grok-session",
		Provider:  providerGrok,
		Agent: AgentExecConfig{
			Provider:       providerGrok,
			PermissionMode: "default",
			Model:          "grok-4.6",
			Env: map[string]string{
				"HOME":         home,
				"XAI_API_KEY":  "orbit-real-cli-probe-key",
				grokBaseURLVar: loopback.URL + "/v1",
			},
		},
	}
	launch, err := prepareGrokLaunch(job, cwd, exe)
	if err != nil {
		t.Fatalf("prepareGrokLaunch: %v", err)
	}

	emitFor, events := collectGrokEvents()
	compacted := false
	mapper := newGrokEventMapper(emitFor, func() { compacted = true })
	bridge := newGrokPermissionBridge(launch.Policy, mapper.permissionAsk, mapper.refuse, mapper.withdraw, nil, nil, emitFor, launch.Cwd)

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	client, err := startGrokACP(ctx, launch, mapper, bridge, nil)
	if err != nil {
		t.Fatalf("startGrokACP(real): %v", err)
	}
	defer client.dispose()

	cmds, err := client.initialize(ctx)
	if err != nil {
		t.Fatalf("real initialize: %v", err)
	}
	if len(cmds) == 0 {
		t.Errorf("real initialize returned no availableCommands")
	}
	sessID, err := client.open(ctx, launch.Cwd, []interface{}{})
	if err != nil || sessID == "" {
		t.Fatalf("real session/new: id=%q err=%v", sessID, err)
	}
	if err := client.enterMode(ctx, sessID, "plan"); err != nil {
		t.Fatalf("real enterMode(plan): %v", err)
	}
	if err := client.enterMode(ctx, sessID, "default"); err != nil {
		t.Fatalf("real enterMode(default): %v", err)
	}

	// Turn 1: normal prompt against loopback Responses API.
	if err := mapper.begin("real-turn-1", false); err != nil {
		t.Fatal(err)
	}
	bridge.begin("real-turn-1")
	res, err := client.prompt(ctx, sessID, []map[string]interface{}{{"type": "text", "text": "Reply REAL_GROK_OK"}})
	bridge.close()
	if err != nil {
		t.Fatalf("real prompt 1: %v", err)
	}
	req1, ok := mapper.settle("real-turn-1", res, nil)
	if !ok || req1.Status != stSucceeded || !strings.Contains(req1.Result, "REAL_GROK_OK") {
		t.Fatalf("real turn 1 settle: ok=%v req=%+v", ok, req1)
	}
	if req1.Usage == nil || req1.Usage.InputTokens != 12 || req1.Usage.OutputTokens != 3 {
		t.Fatalf("real turn 1 usage = %+v, want 12/3", req1.Usage)
	}

	// Turn 2: `/compact` triggers private `_x.ai/session_notification` compaction frames.
	if err := mapper.begin("real-turn-2", true); err != nil {
		t.Fatal(err)
	}
	bridge.begin("real-turn-2")
	res2, err := client.prompt(ctx, sessID, []map[string]interface{}{{"type": "text", "text": "/compact"}})
	bridge.close()
	if err != nil {
		t.Fatalf("real /compact prompt: %v", err)
	}
	req2, ok := mapper.settle("real-turn-2", res2, nil)
	if !ok || req2.Status != stSucceeded {
		t.Fatalf("real /compact settle: ok=%v req=%+v", ok, req2)
	}
	if !compacted {
		t.Fatalf("expected real /compact to trigger acpCompactionTracker; events=%+v", *events)
	}

	// Verify session/resume on the same live session ID succeeds without replay.
	method, err := client.resume(ctx, sessID, launch.Cwd, []interface{}{})
	if err != nil || method != "session/resume" {
		t.Fatalf("real session/resume: method=%q err=%v", method, err)
	}

	// Verify missing session ID returns FS_NOT_FOUND cleanly.
	missingMethod, missingErr := client.resume(ctx, "00000000-0000-4000-8000-000000000000", launch.Cwd, []interface{}{})
	if missingErr == nil {
		t.Fatal("expected error for missing session ID")
	}
	if msg := grokOpenFailure(&ClaimedSession{RuntimeSessionID: "00000000-0000-4000-8000-000000000000"}, missingMethod, missingErr); !strings.Contains(msg, "no saved conversation") {
		t.Fatalf("missing session message = %q", msg)
	}
	_ = filepath.Clean(cwd)
}
