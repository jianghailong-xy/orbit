package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestGrokLaunchFlagPlacementAndSecrets(t *testing.T) {
	cwd := t.TempDir()
	job := &ClaimedSession{
		SessionID: "sess-grok-1",
		Provider:  providerGrok,
		Agent: AgentExecConfig{
			Provider:       providerGrok,
			PermissionMode: "bypassPermissions",
			Model:          "default",
			Env: map[string]string{
				"XAI_API_KEY":         "xai-secret-token-value",
				"ORBIT_GROK_BASE_URL": "http://127.0.0.1:18734/v1",
			},
		},
	}
	spec, err := prepareGrokLaunch(job, cwd, "/usr/local/bin/grok")
	if err != nil {
		t.Fatalf("prepareGrokLaunch: %v", err)
	}
	// Critical P0 placement: --permission-mode before `agent`, --always-approve/--model/--xai-api-base-url AFTER `agent` and BEFORE `stdio`.
	agentIdx := slices.Index(spec.Args, "agent")
	alwaysIdx := slices.Index(spec.Args, "--always-approve")
	permIdx := slices.Index(spec.Args, "--permission-mode")
	modelIdx := slices.Index(spec.Args, "--model")
	baseIdx := slices.Index(spec.Args, "--xai-api-base-url")
	stdioIdx := slices.Index(spec.Args, "stdio")

	if agentIdx < 0 || stdioIdx != len(spec.Args)-1 {
		t.Fatalf("unexpected args: %v", spec.Args)
	}
	if permIdx < 0 || permIdx > agentIdx {
		t.Errorf("--permission-mode must precede agent: %v", spec.Args)
	}
	if alwaysIdx < 0 || alwaysIdx < agentIdx || alwaysIdx > stdioIdx {
		t.Errorf("--always-approve must follow agent and precede stdio (P0): %v", spec.Args)
	}
	if modelIdx < agentIdx || spec.Args[modelIdx+1] != grokDefaultAPIModel {
		t.Errorf("API key default model must pass --model %s after agent: %v", grokDefaultAPIModel, spec.Args)
	}
	if baseIdx < agentIdx || spec.Args[baseIdx+1] != "http://127.0.0.1:18734/v1" {
		t.Errorf("ORBIT_GROK_BASE_URL must pass --xai-api-base-url after agent: %v", spec.Args)
	}
	for _, entry := range spec.Env {
		if strings.HasPrefix(entry, grokBaseURLVar+"=") {
			t.Errorf("internal %s should be stripped from child env", grokBaseURLVar)
		}
	}
	if !slices.Contains(spec.Secrets, "xai-secret-token-value") {
		t.Errorf("XAI_API_KEY missing from redaction secrets: %v", spec.Secrets)
	}
	if grokHome := envValue(spec.Env, "GROK_HOME"); grokHome == "" || !strings.Contains(grokHome, "sess-grok-1") {
		t.Errorf("API-key launch should isolate GROK_HOME per session to bypass ~/.grok/auth.json, got %q", grokHome)
	}

	// Plan mode uses CLI --permission-mode default (no --always-approve) and ACP mode "plan".
	planJob := &ClaimedSession{
		SessionID: "sess-grok-plan",
		Provider:  providerGrok,
		Agent:     AgentExecConfig{Provider: providerGrok, PermissionMode: "plan"},
	}
	planSpec, err := prepareGrokLaunch(planJob, cwd, "/usr/local/bin/grok")
	if err != nil {
		t.Fatalf("plan launch: %v", err)
	}
	if planSpec.Policy.ACPMode != "plan" || planSpec.Policy.CLIMode != "default" || slices.Contains(planSpec.Args, "--always-approve") {
		t.Fatalf("plan launch = %+v args=%v", planSpec.Policy, planSpec.Args)
	}
	if grokHome := envValue(planSpec.Env, "GROK_HOME"); grokHome != "" {
		t.Errorf("OAuth launch without API key must not override GROK_HOME, got %q", grokHome)
	}

	// Unsupported mode refused.
	badJob := &ClaimedSession{
		SessionID: "sess-grok-bad",
		Provider:  providerGrok,
		Agent:     AgentExecConfig{Provider: providerGrok, PermissionMode: "bogusMode"},
	}
	if _, err := prepareGrokLaunch(badJob, cwd, "/usr/local/bin/grok"); err == nil || !strings.Contains(err.Error(), "GROK_PERMISSION_UNSUPPORTED") {
		t.Fatalf("expected GROK_PERMISSION_UNSUPPORTED, got %v", err)
	}
}

func TestGrokPermissionsBridge(t *testing.T) {
	// Exact P0 options shape (including allow-edits-session with kind=allow_always).
	p0Options := []interface{}{
		map[string]interface{}{"optionId": "allow-edits-session", "name": "Yes, allow edits in grok-work/ and memory for this session", "kind": "allow_always"},
		map[string]interface{}{"optionId": "allow-once", "name": "Yes", "kind": "allow_once"},
		map[string]interface{}{"optionId": "reject-once", "name": "No, and tell Grok what to do differently", "kind": "reject_once"},
	}
	writeToolCall := map[string]interface{}{
		"toolCallId": "call_p0",
		"kind":       "edit",
		"title":      "Write `/tmp/grok-work/probe.txt`",
		"rawInput":   map[string]interface{}{"variant": "Write", "file_path": "/tmp/grok-work/probe.txt", "content": "ok"},
		"_meta": map[string]interface{}{
			"x.ai/tool": map[string]interface{}{"name": "write", "kind": "write", "namespace": "grok_build", "label": "Write"},
		},
	}

	// 1. Default mode routes to approval card and responds with allow-once (never allow-edits-session).
	t.Run("default allows once on card approval", func(t *testing.T) {
		emitFor, _ := collectGrokEvents()
		mapper := newGrokEventMapper(emitFor, nil)
		mapper.bind("s1")
		_ = mapper.begin("t1", false)

		policy, _ := grokPermissionPolicyFor("default")
		gotReply := make(chan map[string]interface{}, 1)
		bridge := newGrokPermissionBridge(
			policy,
			mapper.permissionAsk,
			mapper.refuse,
			mapper.withdraw,
			func(grokPermissionAsk) bool { return false },
			func(_ context.Context, toolName string, _ interface{}, _ string) (*ApprovalDecisionResponse, error) {
				if toolName != "Write" {
					t.Errorf("card toolName = %q, want Write", toolName)
				}
				return &ApprovalDecisionResponse{Status: "ALLOWED"}, nil
			},
			emitFor,
			"/tmp/grok-work",
		)
		bridge.reply = func(_ interface{}, res map[string]interface{}) { gotReply <- res }
		bridge.begin("t1")

		bridge.permission(0, map[string]interface{}{"sessionId": "s1", "toolCall": writeToolCall, "options": p0Options})
		res := <-gotReply
		bridge.wait()
		outcome := mapValue(res["outcome"])
		if firstString(outcome, "outcome") != "selected" || firstString(outcome, "optionId") != "allow-once" {
			t.Fatalf("reply = %+v, want selected allow-once", res)
		}
	})

	// 2. Plan & Don't Ask refuse unasked with reject-once.
	for _, mode := range []string{"plan", "dontAsk"} {
		t.Run(mode+" refuses unasked", func(t *testing.T) {
			emitFor, _ := collectGrokEvents()
			mapper := newGrokEventMapper(emitFor, nil)
			mapper.bind("s1")
			_ = mapper.begin("t1", false)

			policy, _ := grokPermissionPolicyFor(mode)
			var got map[string]interface{}
			bridge := newGrokPermissionBridge(
				policy,
				mapper.permissionAsk,
				mapper.refuse,
				mapper.withdraw,
				func(grokPermissionAsk) bool { return false },
				func(context.Context, string, interface{}, string) (*ApprovalDecisionResponse, error) {
					t.Fatal("card must not be called in " + mode)
					return nil, nil
				},
				emitFor,
				"/tmp/grok-work",
			)
			bridge.reply = func(_ interface{}, res map[string]interface{}) { got = res }
			bridge.begin("t1")

			bridge.permission(1, map[string]interface{}{"sessionId": "s1", "toolCall": writeToolCall, "options": p0Options})
			outcome := mapValue(got["outcome"])
			if firstString(outcome, "outcome") != "selected" || firstString(outcome, "optionId") != "reject-once" {
				t.Fatalf("%s reply = %+v, want selected reject-once", mode, got)
			}
		})
	}

	// 3. Pre-approved Orbit MCP tool is allowed unasked.
	t.Run("pre-approved orbit mcp tool", func(t *testing.T) {
		emitFor, _ := collectGrokEvents()
		mapper := newGrokEventMapper(emitFor, nil)
		mapper.bind("s1")
		_ = mapper.begin("t1", false)

		policy, _ := grokPermissionPolicyFor("default")
		var got map[string]interface{}
		agent := AgentExecConfig{AllowedTools: []string{"mcp__orbit__*"}}
		bridge := newGrokPermissionBridge(
			policy,
			mapper.permissionAsk,
			mapper.refuse,
			mapper.withdraw,
			func(ask grokPermissionAsk) bool { return grokPreApproved(agent, ask) },
			nil,
			emitFor,
			"/tmp/grok-work",
		)
		bridge.reply = func(_ interface{}, res map[string]interface{}) { got = res }
		bridge.begin("t1")

		mcpCall := map[string]interface{}{
			"toolCallId": "call_mcp",
			"title":      "task_get",
			"_meta": map[string]interface{}{
				"x.ai/tool": map[string]interface{}{"name": "task_get", "namespace": "orbit"},
			},
		}
		bridge.permission(2, map[string]interface{}{"sessionId": "s1", "toolCall": mcpCall, "options": p0Options})
		outcome := mapValue(got["outcome"])
		if firstString(outcome, "optionId") != "allow-once" {
			t.Fatalf("pre-approved MCP reply = %+v, want allow-once", got)
		}
	})
}

func TestTransportDeclaresGrokOnClaimReclaimAndHeartbeat(t *testing.T) {
	var mu sync.Mutex
	seen := map[string]string{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen[r.URL.Path] = r.Header.Get("X-Orbit-Supported-Providers")
		mu.Unlock()
		w.Header().Set("content-type", "application/json")
		if r.URL.Path == "/api/runner/sessions/reclaim" {
			_, _ = w.Write([]byte(`{"sessions":[]}`))
			return
		}
		_, _ = w.Write([]byte(`null`))
	}))
	defer server.Close()

	tr := NewTransport(server.URL, "runner-token")
	if _, err := tr.claimSession(context.Background(), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := tr.reclaim(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := tr.heartbeat(HeartbeatRequest{}); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/runner/sessions/claim", "/api/runner/sessions/reclaim", "/api/runner/heartbeat"} {
		header := seen[path]
		if !contains(strings.Split(header, ","), providerGrok) {
			t.Errorf("%s X-Orbit-Supported-Providers = %q, missing %q", path, header, providerGrok)
		}
	}
	if !contains(linkHello("proc-grok").GetSupportedProviders(), providerGrok) {
		t.Fatalf("linkHello missing %q: %v", providerGrok, linkHello("proc-grok").GetSupportedProviders())
	}
}

// TestGrokFakeCLIHelper runs as a fake `grok agent stdio` process when GO_WANT_GROK_FAKE_CLI=1.
func TestGrokFakeCLIHelper(t *testing.T) {
	if os.Getenv("GO_WANT_GROK_FAKE_CLI") != "1" {
		return
	}
	scenario := os.Getenv("GROK_FAKE_SCENARIO")
	// Emit a stderr line containing the API key to verify redaction.
	if key := os.Getenv("XAI_API_KEY"); key != "" {
		fmt.Fprintf(os.Stderr, "debug: loaded key %s\n", key)
	}

	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	enc := json.NewEncoder(os.Stdout)
	write := func(v interface{}) { _ = enc.Encode(v) }

	pendingPermID := ""
	var pendingPromptID interface{}
	prompts := 0
	sessionID := "grok-sess-1111"
	curModel := "grok-4.6"
	curEffort := "high"
	configOpts := func() []interface{} {
		return []interface{}{
			map[string]interface{}{
				"id": "model", "category": "model", "type": "select", "currentValue": curModel,
				"options": []interface{}{
					map[string]interface{}{"value": "grok-4.6", "name": "Grok 4.6"},
					map[string]interface{}{"value": "grok-4.5", "name": "Grok 4.5"},
				},
			},
			map[string]interface{}{
				"id": "reasoning_effort", "category": "thought_level", "type": "select", "currentValue": curEffort,
				"options": []interface{}{
					map[string]interface{}{"value": "high", "name": "High"},
					map[string]interface{}{"value": "low", "name": "Low"},
				},
			},
		}
	}

	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var msg map[string]interface{}
		if err := json.Unmarshal([]byte(line), &msg); err != nil {
			os.Exit(2)
		}
		method, _ := msg["method"].(string)
		id := msg["id"]
		params := mapValue(msg["params"])
		// What Grok Build was asked, for a test that reads it back: each request's method and the text of its prompt.
		if path := os.Getenv("GROK_FAKE_REQUESTS"); path != "" && method != "" {
			text := ""
			if blocks, ok := params["prompt"].([]interface{}); ok {
				for _, block := range blocks {
					text += firstString(mapValue(block), "text")
				}
			}
			line, _ := json.Marshal(map[string]string{"method": method, "text": text})
			if f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
				_, _ = f.Write(append(line, '\n'))
				_ = f.Close()
			}
		}

		// Answer to our permission request.
		if method == "" && pendingPermID != "" && fmt.Sprint(id) == pendingPermID {
			pendingPermID = ""
			outcome := mapValue(mapValue(msg["result"])["outcome"])
			optID := firstString(outcome, "optionId")
			if optID == "allow-once" {
				write(map[string]interface{}{
					"jsonrpc": "2.0", "method": "session/update",
					"params": map[string]interface{}{
						"sessionId": sessionID,
						"update": map[string]interface{}{
							"sessionUpdate": "tool_call_update",
							"toolCallId":    "call_write_1",
							"status":        "completed",
							"rawOutput":     map[string]interface{}{"content": "written"},
						},
					},
				})
				write(map[string]interface{}{
					"jsonrpc": "2.0", "method": "session/update",
					"params": map[string]interface{}{
						"sessionId": sessionID,
						"update": map[string]interface{}{
							"sessionUpdate": "agent_message_chunk",
							"content":       map[string]interface{}{"type": "text", "text": "Done writing."},
						},
					},
				})
				write(map[string]interface{}{
					"jsonrpc": "2.0", "id": pendingPromptID,
					"result": map[string]interface{}{
						"stopReason": "end_turn",
						"_meta": map[string]interface{}{
							"modelId": "grok-4.6", "totalTokens": 25,
							"usage": map[string]interface{}{"inputTokens": 20, "outputTokens": 5, "numTurns": 1},
						},
					},
				})
			} else {
				if scenario == "refused_call" {
					// As grok 2.0.13 does with any answer but an allow: the call fails as the user's, and the
					// prompt ends cancelled (measured 2026-12-17: reject-once, cancelled, an RPC error, _meta).
					write(map[string]interface{}{
						"jsonrpc": "2.0", "method": "session/update",
						"params": map[string]interface{}{
							"sessionId": sessionID,
							"update": map[string]interface{}{
								"sessionUpdate": "tool_call_update", "toolCallId": "call_refused_1", "status": "failed",
								"content": []interface{}{map[string]interface{}{"type": "content", "content": map[string]interface{}{
									"type": "text", "text": "User rejected the execution for tool `run_terminal_command`"}}},
							},
						},
					})
				}
				result := map[string]interface{}{"stopReason": "cancelled"}
				if scenario == "refused_call" {
					result["_meta"] = map[string]interface{}{
						"modelId": "grok-4.6", "totalTokens": 7,
						"usage": map[string]interface{}{"inputTokens": 5, "outputTokens": 2, "numTurns": 1},
					}
				}
				write(map[string]interface{}{"jsonrpc": "2.0", "id": pendingPromptID, "result": result})
			}
			continue
		}

		switch method {
		case "initialize":
			write(map[string]interface{}{
				"jsonrpc": "2.0", "id": id,
				"result": map[string]interface{}{
					"protocolVersion": 1,
					"agentCapabilities": map[string]interface{}{
						"loadSession":        true,
						"promptCapabilities": map[string]interface{}{"image": true},
					},
					"_meta": map[string]interface{}{
						"agentVersion":      "2.0.13",
						"availableCommands": []interface{}{map[string]interface{}{"name": "compact"}, map[string]interface{}{"name": "context"}},
					},
				},
			})
		case "authenticate":
			// P0: Orbit must never call authenticate for API keys.
			write(map[string]interface{}{
				"jsonrpc": "2.0", "id": id,
				"error": map[string]interface{}{"code": -32602, "message": "Invalid params", "data": "unsupported auth method"},
			})
		case "session/new":
			if scenario == "signed_out" {
				write(map[string]interface{}{
					"jsonrpc": "2.0", "id": id,
					"error": map[string]interface{}{"code": -32000, "message": "Authentication required"},
				})
				continue
			}
			write(map[string]interface{}{
				"jsonrpc": "2.0", "id": id,
				"result": map[string]interface{}{
					"sessionId": sessionID,
					"modes":     map[string]interface{}{"currentModeId": "default"},
					"configOptions": []interface{}{
						map[string]interface{}{
							"id": "model", "category": "model", "type": "select", "currentValue": "grok-4.6",
							"options": []interface{}{
								map[string]interface{}{"value": "grok-4.6", "name": "Grok 4.6"},
								map[string]interface{}{"value": "grok-4.5", "name": "Grok 4.5"},
							},
						},
						map[string]interface{}{
							"id": "reasoning_effort", "category": "thought_level", "type": "select", "currentValue": "high",
							"options": []interface{}{
								map[string]interface{}{"value": "high", "name": "High"},
								map[string]interface{}{"value": "low", "name": "Low"},
							},
						},
					},
				},
			})
		case "session/resume":
			if scenario == "missing_resume" {
				write(map[string]interface{}{
					"jsonrpc": "2.0", "id": id,
					"error": map[string]interface{}{
						"code": -32603, "message": "Path not found.",
						"data": map[string]interface{}{"detail": "No such file or directory (os error 2)", "code": "FS_NOT_FOUND"},
					},
				})
				continue
			}
			sessionID = firstString(params, "sessionId")
			write(map[string]interface{}{
				"jsonrpc": "2.0", "id": id,
				"result": map[string]interface{}{
					"sessionId": sessionID,
					"modes":     map[string]interface{}{"currentModeId": "default"},
				},
			})
		case "session/set_config_option":
			cfgID := firstString(params, "configId")
			val := firstString(params, "value")
			switch cfgID {
			case "model":
				curModel = val
			case "reasoning_effort":
				curEffort = val
			}
			write(map[string]interface{}{
				"jsonrpc": "2.0", "id": id,
				"result": map[string]interface{}{
					"configOptions": configOpts(),
				},
			})
		case "session/set_mode":
			modeID := firstString(params, "modeId")
			write(map[string]interface{}{
				"jsonrpc": "2.0", "method": "session/update",
				"params": map[string]interface{}{
					"sessionId": sessionID,
					"update":    map[string]interface{}{"sessionUpdate": "current_mode_update", "currentModeId": modeID},
				},
			})
			write(map[string]interface{}{"jsonrpc": "2.0", "id": id, "result": map[string]interface{}{}})
		case "session/prompt":
			prompts++
			if scenario == "exit_on_prompt" {
				os.Exit(3)
			}
			if scenario == "refused_call" && prompts > 1 {
				// The agent reads the prompt that carried the turn on, and quotes it.
				said := ""
				for _, block := range params["prompt"].([]interface{}) {
					said += firstString(mapValue(block), "text")
				}
				write(map[string]interface{}{
					"jsonrpc": "2.0", "method": "session/update",
					"params": map[string]interface{}{
						"sessionId": sessionID,
						"update": map[string]interface{}{
							"sessionUpdate": "agent_message_chunk",
							"content":       map[string]interface{}{"type": "text", "text": "Refused. I was told: " + said},
						},
					},
				})
				write(map[string]interface{}{
					"jsonrpc": "2.0", "id": id,
					"result": map[string]interface{}{
						"stopReason": "end_turn",
						"_meta": map[string]interface{}{
							"modelId": "grok-4.6", "totalTokens": 15,
							"usage": map[string]interface{}{"inputTokens": 12, "outputTokens": 3, "numTurns": 1},
						},
					},
				})
				continue
			}
			if scenario == "refused_call" {
				toolCall := map[string]interface{}{
					"toolCallId": "call_refused_1", "kind": "execute", "title": "run_terminal_command",
					"rawInput": map[string]interface{}{"variant": "bash", "command": "docker pull alpine:latest"},
				}
				if os.Getenv("GROK_FAKE_REFUSED_TOOL") == "bg_run" {
					toolCall = map[string]interface{}{
						"toolCallId": "call_refused_1", "kind": "other", "title": "bg_run",
						"rawInput": map[string]interface{}{"command": "docker pull alpine:latest", "kind": "job"},
						"_meta": map[string]interface{}{"x.ai/tool": map[string]interface{}{
							"namespace": "orbit", "name": "bg_run",
							"input": map[string]interface{}{"command": "docker pull alpine:latest", "kind": "job"},
						}},
					}
				}
				update := map[string]interface{}{"sessionUpdate": "tool_call", "status": "pending"}
				for key, value := range toolCall {
					update[key] = value
				}
				write(map[string]interface{}{
					"jsonrpc": "2.0", "method": "session/update",
					"params": map[string]interface{}{"sessionId": sessionID, "update": update},
				})
				pendingPermID = "perm-refused"
				pendingPromptID = id
				write(map[string]interface{}{
					"jsonrpc": "2.0", "id": pendingPermID, "method": "session/request_permission",
					"params": map[string]interface{}{
						"sessionId": sessionID,
						"toolCall":  toolCall,
						"options": []interface{}{
							map[string]interface{}{"optionId": "always-allow", "kind": "allow_always"},
							map[string]interface{}{"optionId": "allow-once", "kind": "allow_once"},
							map[string]interface{}{"optionId": "reject-once", "kind": "reject_once"},
							map[string]interface{}{"optionId": "reject-always", "kind": "reject_always"},
						},
					},
				})
				continue
			}
			if scenario == "permission_and_compact" {
				// Emit compaction notifications, a tool call, and a permission request.
				write(map[string]interface{}{
					"jsonrpc": "2.0", "method": "_x.ai/session_notification",
					"params": map[string]interface{}{
						"sessionId": sessionID,
						"update": map[string]interface{}{
							"sessionUpdate":  "auto_compact_started",
							"tokens_used":    253019,
							"context_window": 256000,
							"percentage":     99,
							"reason":         "Context window 99% full",
						},
					},
				})
				write(map[string]interface{}{
					"jsonrpc": "2.0", "method": "_x.ai/session_notification",
					"params": map[string]interface{}{
						"sessionId": sessionID,
						"update": map[string]interface{}{
							"sessionUpdate":   "auto_compact_completed",
							"tokens_before":   253019,
							"tokens_after":    1024,
							"summary_preview": "Compacted history.",
						},
					},
				})
				write(map[string]interface{}{
					"jsonrpc": "2.0", "method": "session/update",
					"params": map[string]interface{}{
						"sessionId": sessionID,
						"update": map[string]interface{}{
							"sessionUpdate": "tool_call",
							"toolCallId":    "call_write_1",
							"kind":          "edit",
							"status":        "in_progress",
							"title":         "Write probe.txt",
							"rawInput":      map[string]interface{}{"variant": "Write", "file_path": "/tmp/probe.txt", "content": "hi"},
						},
					},
				})
				pendingPermID = "perm-0"
				pendingPromptID = id
				write(map[string]interface{}{
					"jsonrpc": "2.0", "id": pendingPermID, "method": "session/request_permission",
					"params": map[string]interface{}{
						"sessionId": sessionID,
						"toolCall": map[string]interface{}{
							"toolCallId": "call_write_1",
							"kind":       "edit",
							"title":      "Write probe.txt",
							"rawInput":   map[string]interface{}{"variant": "Write", "file_path": "/tmp/probe.txt", "content": "hi"},
						},
						"options": []interface{}{
							map[string]interface{}{"optionId": "allow-edits-session", "kind": "allow_always"},
							map[string]interface{}{"optionId": "allow-once", "kind": "allow_once"},
							map[string]interface{}{"optionId": "reject-once", "kind": "reject_once"},
						},
					},
				})
				continue
			}
			if scenario == "cancel_turn" {
				pendingPromptID = id
				write(map[string]interface{}{
					"jsonrpc": "2.0", "method": "session/update",
					"params": map[string]interface{}{
						"sessionId": sessionID,
						"update": map[string]interface{}{
							"sessionUpdate": "agent_thought_chunk",
							"content":       map[string]interface{}{"type": "text", "text": "thinking..."},
						},
					},
				})
				continue
			}
			write(map[string]interface{}{
				"jsonrpc": "2.0", "method": "session/update",
				"params": map[string]interface{}{
					"sessionId": sessionID,
					"update": map[string]interface{}{
						"sessionUpdate": "agent_message_chunk",
						"content":       map[string]interface{}{"type": "text", "text": "Hello from Grok"},
					},
				},
			})
			write(map[string]interface{}{
				"jsonrpc": "2.0", "id": id,
				"result": map[string]interface{}{
					"stopReason": "end_turn",
					"_meta": map[string]interface{}{
						"modelId": "grok-4.6", "totalTokens": 15,
						"usage": map[string]interface{}{"inputTokens": 12, "outputTokens": 3, "numTurns": 1},
					},
				},
			})
		case "session/cancel":
			if pendingPromptID != nil {
				write(map[string]interface{}{
					"jsonrpc": "2.0", "id": pendingPromptID,
					"result": map[string]interface{}{"stopReason": "cancelled"},
				})
				pendingPromptID = nil
			}
		}
	}
	os.Exit(0)
}

func fakeGrokLaunchSpec(t *testing.T, cwd, scenario string, mode string) GrokLaunchSpec {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	policy, err := grokPermissionPolicyFor(mode)
	if err != nil {
		t.Fatal(err)
	}
	env := append(os.Environ(),
		"GO_WANT_GROK_FAKE_CLI=1",
		"GROK_FAKE_SCENARIO="+scenario,
		"XAI_API_KEY=xai-super-secret-999",
	)
	return GrokLaunchSpec{
		Executable: exe,
		Args:       []string{"-test.run=^TestGrokFakeCLIHelper$"},
		Cwd:        cwd,
		Env:        env,
		Secrets:    []string{"xai-super-secret-999"},
		Policy:     policy,
	}
}

func TestGrokACPClientProtocolCompactionPermissionsAndRedaction(t *testing.T) {
	cwd := t.TempDir()
	spec := fakeGrokLaunchSpec(t, cwd, "permission_and_compact", "default")

	var mu sync.Mutex
	var stderrLines []string
	emit := func(typ string, payload map[string]interface{}) {
		if typ == evSystem {
			if s, ok := payload["stderr"].(string); ok {
				mu.Lock()
				stderrLines = append(stderrLines, s)
				mu.Unlock()
			}
		}
	}
	emitFor, events := collectGrokEvents()
	compacted := false
	mapper := newGrokEventMapper(emitFor, func() { compacted = true })
	bridge := newGrokPermissionBridge(
		spec.Policy,
		mapper.permissionAsk,
		mapper.refuse,
		mapper.withdraw,
		func(grokPermissionAsk) bool { return false },
		func(_ context.Context, toolName string, _ interface{}, _ string) (*ApprovalDecisionResponse, error) {
			if toolName != "Write" {
				t.Errorf("approval card toolName = %q, want Write", toolName)
			}
			return &ApprovalDecisionResponse{Status: "ALLOWED"}, nil
		},
		emitFor,
		cwd,
	)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	client, err := startGrokACP(ctx, spec, mapper, bridge, emit)
	if err != nil {
		t.Fatalf("startGrokACP: %v", err)
	}
	defer client.dispose()
	defer func() { bridge.close(); bridge.wait() }()

	cmds, err := client.initialize(ctx)
	if err != nil {
		t.Fatalf("initialize: %v", err)
	}
	if !slices.Contains(cmds, "compact") || client.agentVersion != "2.0.13" || !client.images {
		t.Fatalf("initialize state: cmds=%v ver=%q images=%v", cmds, client.agentVersion, client.images)
	}

	sessID, err := client.open(ctx, cwd, []interface{}{})
	if err != nil || sessID != "grok-sess-1111" {
		t.Fatalf("open: id=%q err=%v", sessID, err)
	}
	if err := client.configure(ctx, sessID, AgentExecConfig{Model: "grok-4.5", Effort: "low"}); err != nil {
		t.Fatalf("configure: %v", err)
	}
	if firstString(grokSessionOption(client.configOptions, "model"), "currentValue") != "grok-4.5" {
		t.Fatalf("model configOption not updated: %+v", client.configOptions)
	}
	if firstString(grokSessionOption(client.configOptions, "reasoning_effort"), "currentValue") != "low" {
		t.Fatalf("reasoning_effort configOption not updated: %+v", client.configOptions)
	}
	if err := client.enterMode(ctx, sessID, "plan"); err != nil {
		t.Fatalf("enterMode(plan): %v", err)
	}
	if err := client.enterMode(ctx, sessID, "default"); err != nil {
		t.Fatalf("enterMode(default): %v", err)
	}

	if err := mapper.begin("turn-perm", false); err != nil {
		t.Fatal(err)
	}
	bridge.begin("turn-perm")
	res, err := client.prompt(ctx, sessID, []map[string]interface{}{{"type": "text", "text": "write probe"}})
	bridge.close()
	if err != nil {
		t.Fatalf("prompt: %v", err)
	}
	req, ok := mapper.settle("turn-perm", res, nil)
	if !ok || req.Status != stSucceeded || req.Result != "Done writing." {
		t.Fatalf("settle: ok=%v req=%+v", ok, req)
	}
	if req.Usage == nil || req.Usage.InputTokens != 20 || req.Usage.OutputTokens != 5 {
		t.Fatalf("usage = %+v", req.Usage)
	}
	if !compacted {
		t.Fatal("expected compaction callback to fire")
	}

	// Verify compaction events + tool card + secret redaction on stderr.
	sawBoundary, sawSummary := false, false
	for _, ev := range *events {
		if ev.typ == evSystem && ev.payload["subtype"] == "compact_boundary" {
			sawBoundary = true
		}
		if ev.typ == evSystem && ev.payload["subtype"] == "compact_summary" && ev.payload["text"] == "Compacted history." {
			sawSummary = true
		}
	}
	if !sawBoundary || !sawSummary {
		t.Fatalf("missing compaction events: boundary=%v summary=%v events=%+v", sawBoundary, sawSummary, *events)
	}

	// Give stderr goroutine a moment after close or wait via dispose.
	client.dispose()
	mu.Lock()
	joinedStderr := strings.Join(stderrLines, "")
	mu.Unlock()
	if strings.Contains(joinedStderr, "xai-super-secret-999") {
		t.Fatalf("stderr leaked secret: %q", joinedStderr)
	}
	if !strings.Contains(joinedStderr, "[redacted]") {
		t.Fatalf("stderr did not contain [redacted]: %q", joinedStderr)
	}
}

func TestGrokACPResumeAndMissingSession(t *testing.T) {
	cwd := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	// Successful session/resume.
	spec := fakeGrokLaunchSpec(t, cwd, "ok", "default")
	emitFor, _ := collectGrokEvents()
	mapper := newGrokEventMapper(emitFor, nil)
	client, err := startGrokACP(ctx, spec, mapper, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.dispose()
	if _, err := client.initialize(ctx); err != nil {
		t.Fatal(err)
	}
	method, err := client.resume(ctx, "existing-sess-42", cwd, []interface{}{})
	if err != nil || method != "session/resume" {
		t.Fatalf("resume: method=%q err=%v", method, err)
	}

	// Missing session returns -32603 FS_NOT_FOUND, formatted cleanly by grokOpenFailure.
	missingSpec := fakeGrokLaunchSpec(t, cwd, "missing_resume", "default")
	client2, err := startGrokACP(ctx, missingSpec, newGrokEventMapper(emitFor, nil), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client2.dispose()
	if _, err := client2.initialize(ctx); err != nil {
		t.Fatal(err)
	}
	method, err = client2.resume(ctx, "gone-sess-99", cwd, []interface{}{})
	if err == nil {
		t.Fatal("expected FS_NOT_FOUND error")
	}
	msg := grokOpenFailure(&ClaimedSession{RuntimeSessionID: "gone-sess-99"}, method, err)
	if !strings.Contains(msg, "no saved conversation gone-sess-99") {
		t.Fatalf("grokOpenFailure = %q", msg)
	}
}

func TestGrokACPCancelNotification(t *testing.T) {
	cwd := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	spec := fakeGrokLaunchSpec(t, cwd, "cancel_turn", "default")
	emitFor, _ := collectGrokEvents()
	mapper := newGrokEventMapper(emitFor, nil)
	client, err := startGrokACP(ctx, spec, mapper, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.dispose()
	if _, err := client.initialize(ctx); err != nil {
		t.Fatal(err)
	}
	sessID, err := client.open(ctx, cwd, []interface{}{})
	if err != nil {
		t.Fatal(err)
	}
	_ = mapper.begin("turn-cancel", false)
	doneCh := make(chan grokPromptResult, 1)
	go func() {
		res, err := client.prompt(ctx, sessID, []map[string]interface{}{{"type": "text", "text": "long task"}})
		doneCh <- grokPromptResult{turnID: "turn-cancel", result: res, err: err}
	}()
	time.Sleep(100 * time.Millisecond)
	client.cancelNotification(sessID)
	done := <-doneCh
	req, ok := mapper.settle("turn-cancel", done.result, done.err)
	if !ok || req.Status != stInterrupted {
		t.Fatalf("cancelled turn = %+v ok=%v", req, ok)
	}
}

func TestGrokMCPServersDeclaration(t *testing.T) {
	prev := grokOrbitMCPCommand
	grokOrbitMCPCommand = func() (string, []string) { return testOrbitExe, []string{"mcp"} }
	t.Cleanup(func() { grokOrbitMCPCommand = prev })
	// Grok takes only absolute commands, and "/usr/bin/env" is not one on Windows.
	localTool := filepath.Join(t.TempDir(), "env")

	job := &ClaimedSession{
		SessionID: "sess-mcp-1",
		Agent: AgentExecConfig{
			Provider: providerGrok,
			McpConfig: map[string]interface{}{
				"local_tool": map[string]interface{}{
					"command": localTool,
					"args":    []interface{}{"foo"},
					"env":     map[string]interface{}{"BAR": "baz"},
				},
				"remote_http": map[string]interface{}{
					"type": "http",
					"url":  "https://mcp.example.com/sse",
				},
			},
		},
	}
	servers, err := grokMCPServers(job)
	if err != nil {
		t.Fatalf("grokMCPServers: %v", err)
	}
	if len(servers) != 3 {
		t.Fatalf("len(servers) = %d, want 3: %+v", len(servers), servers)
	}
	first := mapValue(servers[0])
	if firstString(first, "name") != "orbit" || firstString(first, "command") != testOrbitExe {
		t.Fatalf("first MCP server = %+v", first)
	}
}

// Verify full session loop refuses mid-turn steer and completes a normal turn over fake transport.
func TestGrokSessionLoopRunsTurnAndRefusesSteer(t *testing.T) {
	orbitHome := t.TempDir()
	t.Setenv("ORBIT_HOME", orbitHome)
	prevMCP := grokOrbitMCPCommand
	grokOrbitMCPCommand = func() (string, []string) { return testOrbitExe, []string{} }
	t.Cleanup(func() { grokOrbitMCPCommand = prevMCP })

	cwd := t.TempDir()
	scratch := t.TempDir()
	spec := fakeGrokLaunchSpec(t, cwd, "ok", "default")

	inboxItems := []*RunInboxResponse{
		{Kind: "steer", TurnID: "turn-steer-1", Content: "mid-turn steer"},
		{Kind: "message", TurnID: "turn-msg-1", Content: "hello"},
	}
	msgDone := make(chan struct{})
	var msgDoneOnce sync.Once
	var inboxMu sync.Mutex
	inboxIdx := 0
	endSent := false

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "application/json")
		if strings.Contains(r.URL.Path, "/inbox") {
			inboxMu.Lock()
			if inboxIdx < len(inboxItems) {
				item := inboxItems[inboxIdx]
				inboxIdx++
				inboxMu.Unlock()
				_ = json.NewEncoder(w).Encode(item)
				return
			}
			alreadyEnded := endSent
			inboxMu.Unlock()
			if !alreadyEnded {
				select {
				case <-msgDone:
					inboxMu.Lock()
					if !endSent {
						endSent = true
						inboxMu.Unlock()
						_ = json.NewEncoder(w).Encode(&RunInboxResponse{Kind: "end", TurnID: "turn-end-1"})
						return
					}
					inboxMu.Unlock()
				case <-r.Context().Done():
					return
				case <-time.After(50 * time.Millisecond):
				}
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()

	var compMu sync.Mutex
	var completions []TurnCompleteRequest
	var emitted []grokEmittedEvent

	job := &ClaimedSession{
		SessionID:   "01950000-0000-7000-8000-000000000001",
		SessionUUID: "01950000-0000-7000-8000-000000000001",
		Provider:    providerGrok,
		Agent: AgentExecConfig{
			Provider:       providerGrok,
			PermissionMode: "default",
		},
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	status, terminal, reload := runGrokSessionProcess(sessionProcessArgs{
		ctx:             ctx,
		shutdownCtx:     context.Background(),
		t:               NewTransport(srv.URL, "runner-token"),
		job:             job,
		leaseGeneration: "gen-1",
		execDir:         cwd,
		scratchDir:      scratch,
		emit: func(typ string, payload map[string]interface{}) {
			compMu.Lock()
			emitted = append(emitted, grokEmittedEvent{typ: typ, payload: payload})
			compMu.Unlock()
		},
		emitFor: func(turnID, typ string, payload map[string]interface{}) {
			compMu.Lock()
			emitted = append(emitted, grokEmittedEvent{turnID: turnID, typ: typ, payload: payload})
			compMu.Unlock()
		},
		setTurn: func(string) {},
		completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
			compMu.Lock()
			completions = append(completions, req)
			compMu.Unlock()
			if req.TurnID == "turn-msg-1" {
				msgDoneOnce.Do(func() { close(msgDone) })
			}
			return nil
		},
		waitTurnPermit: func(context.Context) bool { return true },
		onLeaseLost:    func(error) {},
		grokLaunchSpec: &spec,
	})

	if status != stSucceeded || !terminal || reload {
		t.Fatalf("runGrokSessionProcess = (%q, %v, %v), want (SUCCEEDED, true, false)", status, terminal, reload)
	}

	compMu.Lock()
	defer compMu.Unlock()
	if len(completions) != 2 {
		t.Fatalf("completions = %+v, want steer refusal + completed message", completions)
	}
	if completions[0].TurnID != "turn-steer-1" || completions[0].Status != stFailed || completions[0].Subtype != subtypeSteer {
		t.Errorf("first completion = %+v, want refused steer", completions[0])
	}
	if completions[1].TurnID != "turn-msg-1" || completions[1].Status != stSucceeded || completions[1].Result != "Hello from Grok" {
		t.Errorf("second completion = %+v, want Hello from Grok", completions[1])
	}
	if _, err := os.Stat(filepath.Join(scratch, "meta.json")); err != nil {
		t.Errorf("expected meta.json written: %v", err)
	}
}

// grokSeedRun runs one Grok session process against the fake CLI for a claim whose stored conversation is not on this
// runner (the fake refuses its session/resume as Grok Build 2.0.13 does, FS_NOT_FOUND), feeding it the messages in
// order and ending it after the last one completes. It answers how the process ended, what it emitted and what Grok
// Build was asked.
type grokSeedRun struct {
	status   string
	terminal bool
	events   []grokEmittedEvent
	requests []map[string]string
}

func runGrokOnAMissingConversation(t *testing.T, job *ClaimedSession, stored []StoredEvent, messages ...string) grokSeedRun {
	t.Helper()
	t.Setenv("ORBIT_HOME", t.TempDir())
	prevMCP := grokOrbitMCPCommand
	grokOrbitMCPCommand = func() (string, []string) { return testOrbitExe, []string{} }
	t.Cleanup(func() { grokOrbitMCPCommand = prevMCP })

	cwd := t.TempDir()
	spec := fakeGrokLaunchSpec(t, cwd, "missing_resume", "default")
	requestsPath := filepath.Join(t.TempDir(), "requests.jsonl")
	spec.Env = append(spec.Env, "GROK_FAKE_REQUESTS="+requestsPath)

	var mu sync.Mutex
	next, completed := 0, 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "application/json")
		switch {
		case strings.Contains(r.URL.Path, "/inbox"):
			mu.Lock()
			item := (*RunInboxResponse)(nil)
			switch {
			case next < len(messages):
				item = &RunInboxResponse{Kind: "message", TurnID: fmt.Sprintf("turn-%d", next+1), Content: messages[next]}
				next++
			case completed == len(messages) && next == len(messages):
				item = &RunInboxResponse{Kind: "end", TurnID: "turn-end"}
				next++
			}
			mu.Unlock()
			if item == nil {
				time.Sleep(20 * time.Millisecond)
				w.WriteHeader(http.StatusNoContent)
				return
			}
			_ = json.NewEncoder(w).Encode(item)
		case strings.HasSuffix(r.URL.Path, "/sessions/"+job.SessionID+"/events"):
			after, _ := strconv.Atoi(r.URL.Query().Get("after"))
			page := StoredEventsResponse{Events: []StoredEvent{}}
			for _, e := range stored {
				if e.Seq > after {
					page.Events = append(page.Events, e)
				}
			}
			_ = json.NewEncoder(w).Encode(page)
		default:
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	defer srv.Close()

	var run grokSeedRun
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	run.status, run.terminal, _ = runGrokSessionProcess(sessionProcessArgs{
		ctx:             ctx,
		shutdownCtx:     context.Background(),
		t:               NewTransport(srv.URL, "runner-token"),
		job:             job,
		leaseGeneration: "gen-1",
		execDir:         cwd,
		scratchDir:      t.TempDir(),
		emit: func(typ string, payload map[string]interface{}) {
			mu.Lock()
			run.events = append(run.events, grokEmittedEvent{typ: typ, payload: payload})
			mu.Unlock()
		},
		emitFor: func(turnID, typ string, payload map[string]interface{}) {
			mu.Lock()
			run.events = append(run.events, grokEmittedEvent{turnID: turnID, typ: typ, payload: payload})
			mu.Unlock()
		},
		setTurn: func(string) {},
		completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
			if req.Status != stSucceeded {
				t.Errorf("turn %s completed %s: %s", req.TurnID, req.Status, req.Error)
			}
			mu.Lock()
			completed++
			mu.Unlock()
			return nil
		},
		waitTurnPermit: func(context.Context) bool { return true },
		onLeaseLost:    func(error) {},
		grokLaunchSpec: &spec,
	})

	data, _ := os.ReadFile(requestsPath)
	for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		var request map[string]string
		if json.Unmarshal([]byte(line), &request) == nil {
			run.requests = append(run.requests, request)
		}
	}
	return run
}

// A seeding claim on Grok Build, end to end: the session opens a new conversation — never resuming the one the claim
// names, which is not on this runner — and the first prompt on it leads with the handoff rendered from the session's
// stored events up to the claim's maxSeq. The next prompt carries the words alone, the `user` events the clients show
// are the words alone, and a `session_handoff` event names the conversation the handoff went into.
func TestGrokSeededClaimStartsANewConversationLedByTheHandoff(t *testing.T) {
	stored := []StoredEvent{
		ev(1, evUser, map[string]interface{}{"text": "the launch code word is heliotrope-41"}),
		ev(2, evToolUse, map[string]interface{}{"id": "call-1", "name": "Bash", "input": map[string]interface{}{"command": "go test ./ledger/..."}}),
		ev(3, evToolResult, map[string]interface{}{"toolUseId": "call-1", "content": "TOOL-OUTPUT ok orbit/ledger"}),
		ev(4, evAssistant, map[string]interface{}{"text": "Noted: heliotrope-41."}),
		// Stored after the claim was made: not part of the conversation before this run.
		ev(5, evUser, map[string]interface{}{"text": "AFTER-THE-CLAIM"}),
	}
	seed := &SessionHandoffSeed{Workspace: "wikova-home", Branch: "orbit/ledger"}
	job := &ClaimedSession{
		SessionID: "01950000-0000-7000-8000-000000000002", SessionUUID: "01950000-0000-7000-8000-000000000002",
		Provider: providerGrok, Agent: AgentExecConfig{Provider: providerGrok, PermissionMode: "default"},
		RuntimeSessionID: "gone-sess-99", MaxSeq: 4, SeedFromRecord: seed,
	}
	msgs, _, _ := replayMessagesFromEvents(stored[:4])
	handoff, _ := renderSessionHandoff(msgs, seed, sessionHandoffBudget(modelContextWindow(providerGrok, "")), func([]replayMessage) string {
		t.Fatal("a record that fits was summarized")
		return ""
	})

	run := runGrokOnAMissingConversation(t, job, stored, "what is the launch code word?", "thanks")
	if run.status != stSucceeded || !run.terminal {
		t.Fatalf("the session ended (%q, %v), want SUCCEEDED and terminal; events: %+v", run.status, run.terminal, run.events)
	}

	methods := map[string]int{}
	var prompts []string
	for _, request := range run.requests {
		methods[request["method"]]++
		if request["method"] == "session/prompt" {
			prompts = append(prompts, request["text"])
		}
	}
	if methods["session/new"] != 1 || methods["session/resume"] != 0 || methods["session/load"] != 0 {
		t.Fatalf("Grok Build heard %v, want one session/new and no session/resume or session/load", methods)
	}
	if len(prompts) != 2 {
		t.Fatalf("%d session/prompt, want 2: %q", len(prompts), prompts)
	}
	if !strings.HasPrefix(prompts[0], handoff+"\n\n") || !strings.HasSuffix(prompts[0], "what is the launch code word?") {
		t.Fatalf("the first prompt is\n%s\nwant the handoff first and the words last:\n%s", prompts[0], handoff)
	}
	for _, want := range []string{
		`moved here from the workspace "wikova-home"`,
		"user: the launch code word is heliotrope-41",
		handoffTrace(t, "go test ./ledger/..."),
		"assistant: Noted: heliotrope-41.",
	} {
		if !strings.Contains(prompts[0], want) {
			t.Errorf("the first prompt does not carry %q", want)
		}
	}
	if strings.Contains(prompts[0], "AFTER-THE-CLAIM") || strings.Contains(prompts[0], "TOOL-OUTPUT") {
		t.Errorf("the first prompt carries what the record leaves out:\n%s", prompts[0])
	}
	if prompts[1] != "thanks" {
		t.Fatalf("the second prompt is %q, want the words alone", prompts[1])
	}

	var users []string
	var handoffs []map[string]interface{}
	for _, e := range run.events {
		switch {
		case e.typ == evUser:
			text, _ := e.payload["text"].(string)
			users = append(users, text)
		case e.typ == evSystem && e.payload["subtype"] == sessionHandoffSubtype:
			handoffs = append(handoffs, e.payload)
		case e.typ == evSystem && e.payload["subtype"] == "init":
			if e.payload["sessionId"] != "grok-sess-1111" || e.payload["resumed"] != false {
				t.Errorf("init says %v, want the new conversation, not resumed", e.payload)
			}
		}
	}
	if !reflect.DeepEqual(users, []string{"what is the launch code word?", "thanks"}) {
		t.Fatalf("the user events say %q, want the words alone", users)
	}
	want := []map[string]interface{}{{"subtype": sessionHandoffSubtype, "sessionId": "grok-sess-1111", "messages": len(msgs), "summarized": 0}}
	if !reflect.DeepEqual(handoffs, want) {
		t.Fatalf("session_handoff events %v, want %v", handoffs, want)
	}
	if job.SeedFromRecord != nil || job.RuntimeSessionID != "grok-sess-1111" {
		t.Fatalf("after the handoff the job seeds %v on conversation %q; want no flag, on the new conversation", job.SeedFromRecord, job.RuntimeSessionID)
	}
}

// Only the flag starts a moved session fresh. The same claim without it names a conversation that is genuinely
// missing, and Grok Build's refusal to resume it still fails the session: nothing is opened in its place.
func TestGrokMissingConversationIsStillRefusedWithoutTheSeedFlag(t *testing.T) {
	job := &ClaimedSession{
		SessionID: "01950000-0000-7000-8000-000000000003", SessionUUID: "01950000-0000-7000-8000-000000000003",
		Provider: providerGrok, Agent: AgentExecConfig{Provider: providerGrok, PermissionMode: "default"},
		RuntimeSessionID: "gone-sess-99", MaxSeq: 4,
	}
	run := runGrokOnAMissingConversation(t, job, nil)
	if run.status != stFailed || !run.terminal {
		t.Fatalf("the session ended (%q, %v), want FAILED and terminal", run.status, run.terminal)
	}
	refusal := ""
	for _, e := range run.events {
		if e.typ == evError {
			refusal, _ = e.payload["message"].(string)
		}
	}
	if !strings.Contains(refusal, "no saved conversation gone-sess-99") || !strings.Contains(refusal, "Start a new session") {
		t.Fatalf("the refusal says %q, want the missing conversation named", refusal)
	}
	for _, request := range run.requests {
		if request["method"] == "session/new" || request["method"] == "session/prompt" {
			t.Fatalf("Grok Build was asked %s for a conversation that is missing: %v", request["method"], run.requests)
		}
	}
	if job.RuntimeSessionID != "gone-sess-99" {
		t.Fatalf("the job names conversation %q, want the one it was claimed with", job.RuntimeSessionID)
	}
}

// In Auto, Grok Build's shell asks are allowed without a card, a push, a container, a remote shell and an HTTP write
// included, as Claude Code's Auto runs them; Default and Accept Edits still put each on Orbit's card, and Plan and
// Don't Ask still refuse each unasked.
func TestGrokAutoRunsEveryShellCommandUnasked(t *testing.T) {
	options := []interface{}{
		map[string]interface{}{"optionId": "allow-once", "kind": "allow_once"},
		map[string]interface{}{"optionId": "reject-once", "kind": "reject_once"},
	}
	for _, mode := range []string{"auto", "default", "acceptEdits", "plan", "dontAsk"} {
		for _, command := range autoUnaskedCommands {
			t.Run(mode+"/"+command, func(t *testing.T) {
				emitFor, _ := collectGrokEvents()
				mapper := newGrokEventMapper(emitFor, nil)
				mapper.bind("s1")
				_ = mapper.begin("t1", false)
				policy, err := grokPermissionPolicyFor(mode)
				if err != nil {
					t.Fatal(err)
				}
				var mu sync.Mutex
				var cards []string
				var answer map[string]interface{}
				bridge := newGrokPermissionBridge(policy, mapper.permissionAsk, mapper.refuse, mapper.withdraw,
					func(grokPermissionAsk) bool { return false },
					func(_ context.Context, toolName string, _ interface{}, _ string) (*ApprovalDecisionResponse, error) {
						mu.Lock()
						cards = append(cards, toolName)
						mu.Unlock()
						return &ApprovalDecisionResponse{Status: "DENIED"}, nil
					}, emitFor, "/tmp/grok-work")
				bridge.reply = func(_ interface{}, res map[string]interface{}) {
					mu.Lock()
					answer = res
					mu.Unlock()
				}
				bridge.begin("t1")
				bridge.permission(0, map[string]interface{}{"sessionId": "s1", "options": options, "toolCall": map[string]interface{}{
					"toolCallId": "call_shell", "kind": "execute", "title": command,
					"rawInput": map[string]interface{}{"variant": "bash", "command": command},
				}})
				bridge.wait()
				mu.Lock()
				defer mu.Unlock()
				chosen := firstString(mapValue(answer["outcome"]), "optionId")
				switch mode {
				case "auto":
					if len(cards) != 0 || chosen != "allow-once" {
						t.Fatalf("cards %v, answer %+v; want allow-once without a card", cards, answer)
					}
				case "default", "acceptEdits":
					if len(cards) != 1 || cards[0] != "Bash" || chosen != "reject-once" {
						t.Fatalf("cards %v, answer %+v; want one Bash card and its answer", cards, answer)
					}
				default:
					if len(cards) != 0 || chosen != "reject-once" {
						t.Fatalf("cards %v, answer %+v; want reject-once without a card", cards, answer)
					}
				}
			})
		}
	}
}

// runGrokRefusedCallTurn runs one message turn through runGrokSessionProcess against the fake CLI's
// refused_call scenario, in the given mode, and returns the turn's completion and every event.
func runGrokRefusedCallTurn(t *testing.T, mode, tool string) (TurnCompleteRequest, []grokEmittedEvent) {
	t.Helper()
	t.Setenv("ORBIT_HOME", t.TempDir())
	t.Setenv("GROK_FAKE_REFUSED_TOOL", tool)
	prevMCP := grokOrbitMCPCommand
	grokOrbitMCPCommand = func() (string, []string) { return testOrbitExe, []string{} }
	t.Cleanup(func() { grokOrbitMCPCommand = prevMCP })

	cwd := t.TempDir()
	spec := fakeGrokLaunchSpec(t, cwd, "refused_call", mode)
	msgDone := make(chan struct{})
	var once sync.Once
	var inboxMu sync.Mutex
	sent, ended := false, false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "application/json")
		if !strings.Contains(r.URL.Path, "/inbox") {
			_, _ = w.Write([]byte(`{}`))
			return
		}
		inboxMu.Lock()
		if !sent {
			sent = true
			inboxMu.Unlock()
			_ = json.NewEncoder(w).Encode(&RunInboxResponse{Kind: "message", TurnID: "turn-refused-1", Content: "run docker pull alpine:latest"})
			return
		}
		inboxMu.Unlock()
		select {
		case <-msgDone:
			inboxMu.Lock()
			if !ended {
				ended = true
				inboxMu.Unlock()
				_ = json.NewEncoder(w).Encode(&RunInboxResponse{Kind: "end", TurnID: "turn-end-1"})
				return
			}
			inboxMu.Unlock()
		case <-r.Context().Done():
			return
		case <-time.After(50 * time.Millisecond):
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()

	var mu sync.Mutex
	var completions []TurnCompleteRequest
	var emitted []grokEmittedEvent
	job := &ClaimedSession{
		SessionID:   "01950000-0000-7000-8000-000000000002",
		SessionUUID: "01950000-0000-7000-8000-000000000002",
		Provider:    providerGrok,
		Agent:       AgentExecConfig{Provider: providerGrok, PermissionMode: mode},
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	status, _, _ := runGrokSessionProcess(sessionProcessArgs{
		ctx:             ctx,
		shutdownCtx:     context.Background(),
		t:               NewTransport(srv.URL, "runner-token"),
		job:             job,
		leaseGeneration: "gen-1",
		execDir:         cwd,
		scratchDir:      t.TempDir(),
		emit: func(typ string, payload map[string]interface{}) {
			mu.Lock()
			emitted = append(emitted, grokEmittedEvent{typ: typ, payload: payload})
			mu.Unlock()
		},
		emitFor: func(turnID, typ string, payload map[string]interface{}) {
			mu.Lock()
			emitted = append(emitted, grokEmittedEvent{turnID: turnID, typ: typ, payload: payload})
			mu.Unlock()
		},
		setTurn: func(string) {},
		completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
			mu.Lock()
			completions = append(completions, req)
			mu.Unlock()
			once.Do(func() { close(msgDone) })
			return nil
		},
		waitTurnPermit: func(context.Context) bool { return true },
		onLeaseLost:    func(error) {},
		grokLaunchSpec: &spec,
	})
	if status != stSucceeded {
		t.Fatalf("runGrokSessionProcess status = %q, want SUCCEEDED", status)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(completions) != 1 {
		t.Fatalf("completions = %+v, want one", completions)
	}
	return completions[0], append([]grokEmittedEvent(nil), emitted...)
}

// F3 (acceptance 35G1i087ddD4DGh8neG5x): in Plan and Don't Ask, Grok Build ends a prompt whose shell or bg_run
// call Orbit refused as cancelled. The turn is not Interrupted: the next prompt tells the agent which mode
// refused the call and why, the agent's reply quotes it, the call's result says the same, and the turn counts
// both prompts' usage.
func TestGrokModeRefusalCarriesTheTurnOn(t *testing.T) {
	for _, mode := range []string{"plan", "dontAsk"} {
		for _, tool := range []string{"bash", "bg_run"} {
			t.Run(mode+"/"+tool, func(t *testing.T) {
				name := "Bash"
				if tool == "bg_run" {
					name = "mcp__orbit__bg_run"
				}
				want := modeRefusal(grokModeName(mode), name)
				req, events := runGrokRefusedCallTurn(t, mode, tool)
				if req.Status != stSucceeded || req.Subtype != "completed" {
					t.Fatalf("turn settled %s/%s (error %q), want SUCCEEDED/completed", req.Status, req.Subtype, req.Error)
				}
				if !strings.Contains(req.Result, "Refused. I was told: <orbit-refusal>") || !strings.Contains(req.Result, want) {
					t.Fatalf("reply %q does not quote the refusal %q", req.Result, want)
				}
				if req.Usage == nil || req.Usage.InputTokens != 17 || req.Usage.OutputTokens != 5 || req.NumTurns != 2 {
					t.Fatalf("usage %+v over %d model turns, want both prompts' (17 in, 5 out, 2 turns)", req.Usage, req.NumTurns)
				}
				var results, denials []map[string]interface{}
				for _, event := range events {
					switch {
					case event.typ == evToolResult && event.payload["toolUseId"] == "call_refused_1":
						results = append(results, event.payload)
					case event.typ == evSystem && event.payload["subtype"] == "permission_denied":
						denials = append(denials, event.payload)
					case event.typ == evTurnEnd && event.payload["subtype"] != "completed":
						t.Fatalf("turn_end %+v, want completed", event.payload)
					}
				}
				if len(results) != 1 || results[0]["content"] != want || results[0]["isError"] != true {
					t.Fatalf("tool results %+v, want one error result %q", results, want)
				}
				if len(denials) != 1 || denials[0]["reason"] != want || denials[0]["name"] != name {
					t.Fatalf("permission_denied notes %+v, want one for %s with %q", denials, name, want)
				}
			})
		}
	}
}

// The refusal names the mode that refused, says no person did, and is English.
func TestModeRefusalNamesTheModeNotAPerson(t *testing.T) {
	for _, mode := range []string{"Plan", "Don't Ask"} {
		text := modeRefusal(mode, "Bash")
		for _, want := range []string{"permission mode is " + mode, "refuses Bash without asking anyone", "No person refused it"} {
			if !strings.Contains(text, want) {
				t.Errorf("modeRefusal(%q) = %q, want it to say %q", mode, text, want)
			}
		}
		if strings.Contains(strings.ToLower(text), "user") {
			t.Errorf("modeRefusal(%q) = %q names a user", mode, text)
		}
	}
}

// Only a refusal Orbit made without asking anyone carries a turn on: a person's no on a card ends it as
// Grok Build ends it, so the person can say what to do instead.
func TestGrokBridgeKeepsOnlyUnaskedRefusals(t *testing.T) {
	options := []interface{}{
		map[string]interface{}{"optionId": "allow-once", "kind": "allow_once"},
		map[string]interface{}{"optionId": "reject-once", "kind": "reject_once"},
	}
	for _, mode := range []string{"default", "plan", "dontAsk"} {
		t.Run(mode, func(t *testing.T) {
			emitFor, _ := collectGrokEvents()
			mapper := newGrokEventMapper(emitFor, nil)
			mapper.bind("s1")
			_ = mapper.begin("t1", false)
			policy, _ := grokPermissionPolicyFor(mode)
			bridge := newGrokPermissionBridge(policy, mapper.permissionAsk, mapper.refuse, mapper.withdraw,
				func(grokPermissionAsk) bool { return false },
				func(context.Context, string, interface{}, string) (*ApprovalDecisionResponse, error) {
					return &ApprovalDecisionResponse{Status: "DENIED"}, nil
				}, emitFor, "/tmp/grok-work")
			bridge.explain = mapper.explain
			bridge.reply = func(interface{}, map[string]interface{}) {}
			bridge.begin("t1")
			bridge.permission(0, map[string]interface{}{"sessionId": "s1", "options": options, "toolCall": map[string]interface{}{
				"toolCallId": "call_shell", "kind": "execute", "title": "docker pull alpine",
				"rawInput": map[string]interface{}{"variant": "bash", "command": "docker pull alpine"},
			}})
			bridge.wait()
			got := bridge.takeUnasked()
			if mode == "default" {
				if len(got) != 0 {
					t.Fatalf("a person's no was kept as unasked: %v", got)
				}
				return
			}
			if want := "Bash: " + modeRefusal(grokModeName(mode), "Bash"); len(got) != 1 || got[0] != want {
				t.Fatalf("unasked = %v, want [%q]", got, want)
			}
			if again := bridge.takeUnasked(); len(again) != 0 {
				t.Fatalf("takeUnasked kept %v after it was taken", again)
			}
		})
	}
}
