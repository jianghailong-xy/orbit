//go:build linux || darwin

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// ── Unit tests for Antigravity ACP helpers ───────────────────────────────────────────────────────

func TestAntigravityACPModeMapping(t *testing.T) {
	cases := map[string]string{
		"":                  "default",
		"default":           "default",
		"dontAsk":           "default",
		"acceptEdits":       "accept-edits",
		"plan":              "plan",
		"auto":              "accept-edits",
		"bypassPermissions": "",
	}
	for in, want := range cases {
		if got := agyACPModeID(in); got != want {
			t.Errorf("agyACPModeID(%q) = %q, want %q", in, got, want)
		}
	}
}

// A mode change restarts agy only when it changes what agy was started with: Bypass's flag, or Plan's narrower
// settings.json. Between the other modes set_mode suffices, and they write the same settings.json.
func TestAntigravityACPModeChangeRestartsOnlyAcrossLaunchClasses(t *testing.T) {
	asks := []string{"", "default", "acceptEdits", "auto", "dontAsk"}
	for _, from := range asks {
		for _, to := range asks {
			if agyACPModeNeedsRestart(from, to) {
				t.Errorf("%q -> %q restarts agy; set_mode suffices", from, to)
			}
		}
		for _, to := range []string{"bypassPermissions", "plan"} {
			if !agyACPModeNeedsRestart(from, to) || !agyACPModeNeedsRestart(to, from) {
				t.Errorf("%q <-> %q keeps agy; its launch differs", from, to)
			}
		}
	}
	if !agyACPModeNeedsRestart("plan", "bypassPermissions") || agyACPModeNeedsRestart("plan", " plan") {
		t.Error("plan/bypass restart rule wrong")
	}
	settingsFor := func(mode string) map[string]interface{} {
		return antigravitySettings(&ClaimedSession{Agent: AgentExecConfig{PermissionMode: mode, AllowedTools: []string{"Bash(git status:*)"}}}, "/usr/local/bin/orbit", true)
	}
	for _, mode := range asks {
		if !reflect.DeepEqual(settingsFor(mode), settingsFor("auto")) {
			t.Errorf("settings.json for %q differs from Auto's, so a live switch would keep stale rules", mode)
		}
	}
}

func TestAntigravityACPSteerFailureClassification(t *testing.T) {
	cases := []struct {
		err     error
		code    string
		requeue bool
	}{
		{errNoTurnToSteer, "E-NO-ACTIVE", true},
		{errAgySteerTargetExpired, "E-MISMATCH", true},
		{errAgySteerBacklogged, "E-UNSENT", true},
		{errAgySteerEngineGone, "E-UNSENT", true},
		{errors.New("Can't add this prompt: the running prompt is waiting for a permission or question answer"), "E-WAITING-APPROVAL", true},
		{errAgySteerDuplicate, "E-DUPLICATE", false},
		{errAgySteerDropped, "E-DROPPED", false},
		{errors.New("unexpected upstream error"), "E-UNKNOWN", false},
	}
	for _, tc := range cases {
		got := classifyAgyACPSteerFailure(tc.err)
		if got.code != tc.code || got.requeue != tc.requeue {
			t.Errorf("classify(%q) = %+v, want code=%q requeue=%v", tc.err, got, tc.code, tc.requeue)
		}
	}
}

func TestAntigravityACPExtractInlineError(t *testing.T) {
	msg, ok := extractAgyACPInlineError("\n⚠ agent executor error: generating and executing: Error 400, Message: API key not valid.\n")
	if !ok || !strings.HasPrefix(msg, "agent executor error:") {
		t.Fatalf("extractAgyACPInlineError = (%q, %v)", msg, ok)
	}
	quotaLine := "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 40m27s."
	if got, ok := extractAgyACPInlineError("⚠ " + quotaLine); !ok || got != quotaLine {
		t.Fatalf("extractAgyACPInlineError(quota) = (%q, %v)", got, ok)
	}
	if got, ok := extractAgyACPInlineError("⚠\ufe0f " + quotaLine); !ok || got != quotaLine {
		t.Fatalf("extractAgyACPInlineError(quota emoji) = (%q, %v)", got, ok)
	}
	if _, ok := extractAgyACPInlineError("Normal assistant text mentioning ⚠ warning."); ok {
		t.Fatal("normal assistant text was misclassified as an inline error")
	}
	if _, ok := extractAgyACPInlineError("The model replied: ⚠ " + quotaLine); ok {
		t.Fatal("quoted warning mid-sentence was misclassified as an inline error")
	}
}

// Google's "<STATUS> (code <n>): <message>" wording, as agy 1.6.0 printed it in production (2026-12-18), fails the
// turn instead of passing as the reply.
func TestAntigravityACPExtractInlineGoogleStatusError(t *testing.T) {
	invalid := "INVALID_ARGUMENT (code 400): Request contains an invalid argument."
	for _, chunk := range []string{"\n⚠ " + invalid + "\n", "⚠\ufe0f " + invalid} {
		if got, ok := extractAgyACPInlineError(chunk); !ok || got != invalid {
			t.Fatalf("extractAgyACPInlineError(%q) = (%q, %v)", chunk, got, ok)
		}
	}
	if got, ok := extractAgyACPInlineError("⚠ " + agyEntityNotFound); !ok || got != agyEntityNotFound {
		t.Fatalf("extractAgyACPInlineError(404) = (%q, %v)", got, ok)
	}
	if got := antigravityTurnFailureOf(nil, agyEntityNotFound, time.Now()).Text; got != agyEntityNotFoundText {
		t.Fatalf("404 turn failure text = %q", got)
	}
	if got := antigravityTurnFailureOf(nil, invalid, time.Now()).Text; got != invalid {
		t.Fatalf("400 turn failure text = %q", got)
	}
	for _, text := range []string{
		"⚠ Note: INVALID_ARGUMENT (code 400): is what Google answers a bad request with.",
		"⚠ invalid_argument (code 400): lowercase is not Google's status.",
		"INVALID_ARGUMENT (code 400): Request contains an invalid argument.",
	} {
		if _, ok := extractAgyACPInlineError(text); ok {
			t.Fatalf("%q was misclassified as an inline error", text)
		}
	}
}

func TestAntigravityACPPermissionOptions(t *testing.T) {
	allow, deny := agyACPPermissionOptions([]interface{}{
		map[string]interface{}{"optionId": "permit", "kind": "allow_once"},
		map[string]interface{}{"optionId": "reject", "kind": "reject_once"},
	})
	if allow != "permit" || deny != "reject" {
		t.Fatalf("options = (%q, %q), want (permit, reject)", allow, deny)
	}
}

func TestAntigravityACPAllowsOrbitMCP(t *testing.T) {
	orbitCall := map[string]interface{}{"ServerName": "orbit", "ToolName": "agent_list", "Arguments": map[string]interface{}{}}
	docsCall := map[string]interface{}{"ServerName": "docs", "ToolName": "search", "Arguments": map[string]interface{}{}}
	if !agyACPAllowsOrbitMCP("call_mcp_tool", orbitCall, "mcp__orbit__agent_list", map[string]interface{}{}, nil) {
		t.Fatal("Orbit call_mcp_tool must be auto-allowed")
	}
	if !agyACPAllowsOrbitMCP("list_resources", map[string]interface{}{"ServerName": "orbit"}, "list_resources", map[string]interface{}{"ServerName": "orbit"}, nil) {
		t.Fatal("Orbit list_resources must be auto-allowed")
	}
	if !agyACPAllowsOrbitMCP("mcp__orbit__session_get", nil, "mcp__orbit__session_get", nil, nil) {
		t.Fatal("canonical mcp__orbit__* must be auto-allowed")
	}
	if !agyACPAllowsOrbitMCP("mcp_orbit_task_create_batch", map[string]interface{}{"dryRun": true}, "mcp__orbit__task_create_batch", map[string]interface{}{"dryRun": true}, nil) {
		t.Fatal("eager mcp_orbit_* tool must be auto-allowed")
	}
	if agyACPAllowsOrbitMCP("mcp_orbit_task_create_batch", nil, "mcp__orbit__task_create_batch", nil, []string{"mcp__orbit__task_create_batch"}) {
		t.Fatal("disallowed eager Orbit MCP tool must not be auto-allowed")
	}
	if agyACPAllowsOrbitMCP("call_mcp_tool", docsCall, "mcp__docs__search", map[string]interface{}{}, nil) {
		t.Fatal("third-party MCP call must not be auto-allowed")
	}
	if agyACPAllowsOrbitMCP("run_command", map[string]interface{}{"CommandLine": "ls"}, "Bash", map[string]interface{}{"command": "ls"}, nil) {
		t.Fatal("shell command must not be auto-allowed as Orbit MCP")
	}
	if agyACPAllowsOrbitMCP("call_mcp_tool", orbitCall, "mcp__orbit__agent_list", map[string]interface{}{}, []string{"mcp__orbit__agent_list"}) {
		t.Fatal("disallowed Orbit MCP tool must not be auto-allowed")
	}
}

func TestAntigravityACPHandlePermissionRequestAutoAllowsOrbitMCP(t *testing.T) {
	client, seen := newMockAgyACPClient(t, nil)
	d := &agyACPDriver{
		ctx:    context.Background(),
		job:    &ClaimedSession{SessionID: "s-acp-mcp", Agent: AgentExecConfig{PermissionMode: "auto"}},
		client: client,
		turn:   newAgyACPActiveTurn(context.Background(), "t1", "req-1"),
	}
	// Pre-register a toolCallId so toolCallId-only permission requests also resolve cleanly.
	d.turn.toolsInfo["tc-lookup"] = agyACPToolInfo{
		id:      "tc-lookup",
		rawName: "call_mcp_tool",
		name:    "mcp__orbit__session_get",
		input:   map[string]interface{}{"sessionId": "abc"},
	}

	options := []interface{}{
		map[string]interface{}{"optionId": "allow-1", "kind": "allow_once"},
		map[string]interface{}{"optionId": "deny-1", "kind": "reject_once"},
	}

	for _, tc := range []struct {
		id       int
		toolCall map[string]interface{}
	}{
		{
			id: 10,
			toolCall: map[string]interface{}{
				"toolCallId": "tc-1",
				"name":       "call_mcp_tool",
				"rawInput":   map[string]interface{}{"ServerName": "orbit", "ToolName": "agent_list", "Arguments": map[string]interface{}{}},
			},
		},
		{
			id: 11,
			toolCall: map[string]interface{}{
				"toolCallId": "tc-lookup",
			},
		},
	} {
		d.handlePermissionRequest(agyACPPermReq{
			id: tc.id,
			params: map[string]interface{}{
				"toolCall": tc.toolCall,
				"options":  options,
			},
		})
		select {
		case msg := <-seen:
			var resp struct {
				Outcome struct {
					Outcome  string `json:"outcome"`
					OptionID string `json:"optionId"`
				} `json:"outcome"`
			}
			if err := json.Unmarshal(msg.Result, &resp); err != nil {
				t.Fatalf("case %d: unmarshal response: %v", tc.id, err)
			}
			if resp.Outcome.Outcome != "selected" || resp.Outcome.OptionID != "allow-1" {
				t.Fatalf("case %d: outcome = %+v, want selected/allow-1", tc.id, resp.Outcome)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("case %d: timed out waiting for auto-allow response", tc.id)
		}
	}
}

func TestAntigravityACPApplySessionConfigAutoUsesAcceptEdits(t *testing.T) {
	var modes []string
	client, _ := newMockAgyACPClient(t, func(msg agyACPRPCMessage) (interface{}, *agyACPRPCError) {
		if msg.Method == "session/set_mode" {
			var p struct {
				ModeID string `json:"modeId"`
			}
			_ = json.Unmarshal(msg.Params, &p)
			modes = append(modes, p.ModeID)
		}
		return map[string]interface{}{}, nil
	})
	var sysEvents []map[string]interface{}
	d := &agyACPDriver{
		ctx:       context.Background(),
		job:       &ClaimedSession{SessionID: "s-auto-mode", Agent: AgentExecConfig{PermissionMode: "auto"}},
		client:    client,
		sessionID: "acp-s1",
		emit: func(kind string, payload map[string]interface{}) {
			if kind == evSystem {
				sysEvents = append(sysEvents, payload)
			}
		},
	}

	if err := d.applySessionConfig(context.Background()); err != nil {
		t.Fatalf("applySessionConfig: %v", err)
	}
	if len(modes) != 1 || modes[0] != "accept-edits" {
		t.Fatalf("set_mode sequence = %v, want [accept-edits]", modes)
	}
	if len(sysEvents) != 0 {
		t.Fatalf("unexpected system events for auto mode config: %+v", sysEvents)
	}
}

func agyACPReadPermOutcome(t *testing.T, seen <-chan agyACPRPCMessage) (outcome, optionID string) {
	t.Helper()
	select {
	case msg := <-seen:
		var resp struct {
			Outcome struct {
				Outcome  string `json:"outcome"`
				OptionID string `json:"optionId"`
			} `json:"outcome"`
		}
		if err := json.Unmarshal(msg.Result, &resp); err != nil {
			t.Fatalf("unmarshal permission response: %v", err)
		}
		return resp.Outcome.Outcome, resp.Outcome.OptionID
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for permission response")
		return "", ""
	}
}

func TestAntigravityACPHandlePermissionRequestAuto(t *testing.T) {
	base := t.TempDir()
	workDir := filepath.Join(base, "work")
	uploads := filepath.Join(base, "uploads")
	outside := filepath.Join(base, "outside")
	for _, dir := range []string{filepath.Join(workDir, "subdir"), uploads, outside} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}

	options := []interface{}{
		map[string]interface{}{"optionId": "allow-1", "kind": "allow_once"},
		map[string]interface{}{"optionId": "deny-1", "kind": "reject_once"},
	}

	newEnv := func(t *testing.T, disallowed []string) (*agyACPDriver, chan agyACPRPCMessage, chan map[string]interface{}, *[]agyACPTestEvent, *sync.Mutex) {
		t.Helper()
		client, seen := newMockAgyACPClient(t, nil)
		asked := make(chan map[string]interface{}, 8)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case strings.HasSuffix(r.URL.Path, "/approvals") && r.Method == http.MethodPost:
				var body map[string]interface{}
				_ = json.NewDecoder(r.Body).Decode(&body)
				asked <- body
				_ = json.NewEncoder(w).Encode(map[string]interface{}{"id": "appr-1"})
			case strings.Contains(r.URL.Path, "/approvals/") && r.Method == http.MethodGet:
				_ = json.NewEncoder(w).Encode(ApprovalDecisionResponse{ID: "appr-1", Status: "ALLOWED"})
			default:
				_, _ = w.Write([]byte(`{}`))
			}
		}))
		t.Cleanup(srv.Close)

		var evMu sync.Mutex
		var events []agyACPTestEvent
		d := &agyACPDriver{
			ctx:     context.Background(),
			t:       NewTransport(srv.URL, "tok"),
			execDir: workDir,
			uploads: uploads,
			job: &ClaimedSession{
				SessionID: "s-acp-auto",
				Agent: AgentExecConfig{
					PermissionMode:  "auto",
					DisallowedTools: disallowed,
				},
			},
			client: client,
			turn:   newAgyACPActiveTurn(context.Background(), "t1", "req-1"),
			emit: func(kind string, payload map[string]interface{}) {
				evMu.Lock()
				events = append(events, agyACPTestEvent{turnID: "t1", kind: kind, payload: payload})
				evMu.Unlock()
			},
		}
		return d, seen, asked, &events, &evMu
	}

	t.Run("routine git status allowed without card", func(t *testing.T) {
		d, seen, asked, events, evMu := newEnv(t, nil)
		d.handlePermissionRequest(agyACPPermReq{
			id: 1,
			params: map[string]interface{}{
				"toolCall": map[string]interface{}{
					"toolCallId": "tc-git-status",
					"name":       "run_command",
					"rawInput":   map[string]interface{}{"CommandLine": "git status"},
				},
				"options": options,
			},
		})
		outcome, opt := agyACPReadPermOutcome(t, seen)
		if outcome != "selected" || opt != "allow-1" {
			t.Fatalf("outcome = (%q, %q), want (selected, allow-1)", outcome, opt)
		}
		if len(asked) != 0 {
			t.Fatalf("unexpected approval card filed for git status: %d", len(asked))
		}
		evMu.Lock()
		gotEvents := append([]agyACPTestEvent(nil), (*events)...)
		evMu.Unlock()
		if len(gotEvents) != 1 {
			t.Fatalf("events = %+v, want 1 permission_auto_allowed event", gotEvents)
		}
		p := gotEvents[0].payload
		if gotEvents[0].kind != evSystem || p["subtype"] != "permission_auto_allowed" ||
			p["provider"] != providerAntigravity || p["toolUseId"] != "tc-git-status" ||
			p["name"] != "Bash" || firstString(p, "reason") == "" {
			t.Fatalf("unexpected auto-allow event shape: %+v", gotEvents[0])
		}
	})

	// Auto runs a shell command unasked wherever it runs, as Claude Code's Auto does.
	for _, tc := range []struct {
		name, cwdKey, cwd, command string
		wantCard                   bool
	}{
		{"stored workspace Cwd", "Cwd", workDir, "git status", false},
		{"stored outside Cwd", "Cwd", outside, "git status", false},
		{"stored outside lowercase cwd", "cwd", outside, "git status", false},
		{"stored relative subdirectory cwd", "cwd", "subdir", "git -C .. status", false},
		{"workspace root with the same relative command", "cwd", workDir, "git -C .. status", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d, seen, asked, _, _ := newEnv(t, nil)
			d.handleToolUpdate(d.turn, map[string]interface{}{
				"toolCallId": "tc-stored",
				"name":       "run_command",
				"rawInput":   map[string]interface{}{"CommandLine": tc.command, tc.cwdKey: tc.cwd},
			})
			d.handlePermissionRequest(agyACPPermReq{
				id: 1, params: map[string]interface{}{
					"toolCall": map[string]interface{}{"toolCallId": "tc-stored"},
					"options":  options,
				},
			})
			outcome, opt := agyACPReadPermOutcome(t, seen)
			if outcome != "selected" || opt != "allow-1" || (len(asked) > 0) != tc.wantCard {
				t.Fatalf("outcome = (%q, %q), cards = %d, want card = %v", outcome, opt, len(asked), tc.wantCard)
			}
		})
	}

	t.Run("routine command referencing uploads allowed without card", func(t *testing.T) {
		d, seen, asked, _, _ := newEnv(t, nil)
		d.handlePermissionRequest(agyACPPermReq{
			id: 2,
			params: map[string]interface{}{
				"toolCall": map[string]interface{}{
					"toolCallId": "tc-cp-uploads",
					"name":       "run_command",
					"rawInput":   map[string]interface{}{"CommandLine": "cp report.txt " + filepath.Join(uploads, "report.txt")},
				},
				"options": options,
			},
		})
		outcome, opt := agyACPReadPermOutcome(t, seen)
		if outcome != "selected" || opt != "allow-1" {
			t.Fatalf("outcome = (%q, %q), want (selected, allow-1)", outcome, opt)
		}
		if len(asked) != 0 {
			t.Fatalf("unexpected approval card filed for uploads copy: %d", len(asked))
		}
	})

	// Every shell command Auto's routine rule used to leave to a person runs unasked now, as in Claude Code's Auto.
	for _, command := range []string{"git push origin main", "git push", "git apply --unsafe-paths x.diff", "docker ps",
		"docker pull alpine:latest", "docker run --rm alpine:latest true", "ssh host", "curl -X POST -d x https://example.com/hook"} {
		t.Run("auto allows "+command+" without a card", func(t *testing.T) {
			d, seen, asked, events, evMu := newEnv(t, nil)
			d.handlePermissionRequest(agyACPPermReq{
				id: 3,
				params: map[string]interface{}{
					"toolCall": map[string]interface{}{"toolCallId": "tc-unasked", "name": "run_command",
						"rawInput": map[string]interface{}{"CommandLine": command}},
					"options": options,
				},
			})
			outcome, opt := agyACPReadPermOutcome(t, seen)
			if outcome != "selected" || opt != "allow-1" || len(asked) != 0 {
				t.Fatalf("outcome = (%q, %q), cards = %d, want allow-1 without a card", outcome, opt, len(asked))
			}
			evMu.Lock()
			gotEvents := append([]agyACPTestEvent(nil), (*events)...)
			evMu.Unlock()
			if len(gotEvents) != 1 || gotEvents[0].payload["subtype"] != "permission_auto_allowed" || gotEvents[0].payload["name"] != "Bash" {
				t.Fatalf("events = %+v, want one permission_auto_allowed for Bash", gotEvents)
			}
		})
	}

	// The modes that ask still put the same commands on a card, and the modes that refuse still refuse them unasked.
	for _, mode := range []string{"default", "acceptEdits", "plan", "dontAsk"} {
		for _, command := range []string{"git push origin main", "docker pull alpine:latest", "docker run --rm alpine:latest true", "ssh host", "curl -X POST -d x https://example.com/hook"} {
			t.Run(mode+" still decides "+command, func(t *testing.T) {
				d, seen, asked, events, evMu := newEnv(t, nil)
				d.job.Agent.PermissionMode = mode
				d.handlePermissionRequest(agyACPPermReq{
					id: 5,
					params: map[string]interface{}{
						"toolCall": map[string]interface{}{"toolCallId": "tc-" + mode, "name": "run_command",
							"rawInput": map[string]interface{}{"CommandLine": command}},
						"options": options,
					},
				})
				if mode == "plan" || mode == "dontAsk" {
					if outcome, opt := agyACPReadPermOutcome(t, seen); outcome != "selected" || opt != "deny-1" || len(asked) != 0 {
						t.Fatalf("outcome = (%q, %q), cards = %d, want deny-1 without a card", outcome, opt, len(asked))
					}
					// agy tells the agent "user denied permission"; the call's result and the note name the mode.
					want := modeRefusal(agyACPModeName(mode), "Bash")
					d.turn.permMu.Lock()
					recorded := d.turn.refusedTools["tc-"+mode]
					d.turn.permMu.Unlock()
					if recorded != want {
						t.Fatalf("refusal recorded %q, want %q", recorded, want)
					}
					d.handleToolUpdate(d.turn, map[string]interface{}{"toolCallId": "tc-" + mode, "name": "run_command",
						"rawInput": map[string]interface{}{"CommandLine": command}, "status": "failed",
						"content": []interface{}{map[string]interface{}{"type": "content", "content": map[string]interface{}{
							"type": "text", "text": "permission check failed: user denied permission to run command"}}}})
					evMu.Lock()
					defer evMu.Unlock()
					var results, notes []string
					for _, ev := range *events {
						switch {
						case ev.kind == evToolResult:
							results = append(results, asString(ev.payload["content"]))
						case ev.payload["subtype"] == "permission_denied":
							notes = append(notes, asString(ev.payload["reason"]))
						}
					}
					if len(results) != 1 || results[0] != want || len(notes) != 1 || notes[0] != want {
						t.Fatalf("results %q, notes %q; want each to be %q", results, notes, want)
					}
					return
				}
				select {
				case card := <-asked:
					if card["toolName"] != "Bash" {
						t.Fatalf("card toolName = %v, want Bash", card["toolName"])
					}
				case <-time.After(2 * time.Second):
					t.Fatalf("%s: expected an approval card for %q", mode, command)
				}
				if outcome, opt := agyACPReadPermOutcome(t, seen); outcome != "selected" || opt != "allow-1" {
					t.Fatalf("outcome after card approval = (%q, %q), want (selected, allow-1)", outcome, opt)
				}
				evMu.Lock()
				defer evMu.Unlock()
				for _, ev := range *events {
					if ev.payload["subtype"] == "permission_auto_allowed" {
						t.Fatalf("%s emitted permission_auto_allowed: %+v", mode, ev)
					}
				}
			})
		}
	}

	for _, tc := range []struct {
		name     string
		toolCall map[string]interface{}
		wantTool string
	}{
		{
			name: "outside-workspace write files card",
			toolCall: map[string]interface{}{
				"toolCallId": "tc-outside-write",
				"name":       "write_file",
				"rawInput":   map[string]interface{}{"Path": filepath.Join(outside, "escape.txt"), "Content": "nope"},
			},
			wantTool: "Write",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d, seen, asked, events, evMu := newEnv(t, nil)
			d.handlePermissionRequest(agyACPPermReq{
				id: 3,
				params: map[string]interface{}{
					"toolCall": tc.toolCall,
					"options":  options,
				},
			})
			select {
			case card := <-asked:
				if card["toolName"] != tc.wantTool {
					t.Fatalf("card toolName = %v, want %q", card["toolName"], tc.wantTool)
				}
			case <-time.After(2 * time.Second):
				t.Fatalf("expected approval card for %s", tc.name)
			}
			outcome, opt := agyACPReadPermOutcome(t, seen)
			if outcome != "selected" || opt != "allow-1" {
				t.Fatalf("outcome after card approval = (%q, %q), want (selected, allow-1)", outcome, opt)
			}
			evMu.Lock()
			gotEvents := append([]agyACPTestEvent(nil), (*events)...)
			evMu.Unlock()
			for _, ev := range gotEvents {
				if ev.payload["subtype"] == "permission_auto_allowed" {
					t.Fatalf("carded call emitted permission_auto_allowed: %+v", ev)
				}
			}
		})
	}

	t.Run("uploads edit allowed without card", func(t *testing.T) {
		for _, tc := range []struct {
			rawName  string
			wantName string
			rawInput map[string]interface{}
		}{
			{"write_file", "Write", map[string]interface{}{"Path": filepath.Join(uploads, "report.md"), "Content": "ok"}},
			{"edit_file", "Edit", map[string]interface{}{"Path": filepath.Join(uploads, "report.md"), "Target": "a", "Replacement": "b"}},
		} {
			d, seen, asked, events, evMu := newEnv(t, nil)
			d.handlePermissionRequest(agyACPPermReq{
				id: 4,
				params: map[string]interface{}{
					"toolCall": map[string]interface{}{
						"toolCallId": "tc-uploads-" + tc.rawName,
						"name":       tc.rawName,
						"rawInput":   tc.rawInput,
					},
					"options": options,
				},
			})
			outcome, opt := agyACPReadPermOutcome(t, seen)
			if outcome != "selected" || opt != "allow-1" {
				t.Fatalf("%s: outcome = (%q, %q), want (selected, allow-1)", tc.rawName, outcome, opt)
			}
			if len(asked) != 0 {
				t.Fatalf("%s: unexpected approval card for uploads edit", tc.rawName)
			}
			evMu.Lock()
			gotEvents := append([]agyACPTestEvent(nil), (*events)...)
			evMu.Unlock()
			if len(gotEvents) != 1 || gotEvents[0].payload["subtype"] != "permission_auto_allowed" ||
				gotEvents[0].payload["provider"] != providerAntigravity || gotEvents[0].payload["name"] != tc.wantName {
				t.Fatalf("%s: unexpected events: %+v", tc.rawName, gotEvents)
			}
		}
	})

	t.Run("drive edit allowed without card when mounted", func(t *testing.T) {
		fakeDriveMount(t, true)
		d, seen, asked, events, evMu := newEnv(t, nil)
		d.handlePermissionRequest(agyACPPermReq{
			id: 5,
			params: map[string]interface{}{
				"toolCall": map[string]interface{}{
					"toolCallId": "tc-drive-write",
					"name":       "write_file",
					"rawInput":   map[string]interface{}{"Path": filepath.Join(driveMountPath, "notes.md"), "Content": "drive"},
				},
				"options": options,
			},
		})
		outcome, opt := agyACPReadPermOutcome(t, seen)
		if outcome != "selected" || opt != "allow-1" {
			t.Fatalf("drive write outcome = (%q, %q), want (selected, allow-1)", outcome, opt)
		}
		if len(asked) != 0 {
			t.Fatalf("unexpected approval card for drive write")
		}
		evMu.Lock()
		gotEvents := append([]agyACPTestEvent(nil), (*events)...)
		evMu.Unlock()
		if len(gotEvents) != 1 || gotEvents[0].payload["subtype"] != "permission_auto_allowed" || gotEvents[0].payload["name"] != "Write" {
			t.Fatalf("drive write events = %+v", gotEvents)
		}
	})

	t.Run("disallowed tools win over Auto and uploads allow", func(t *testing.T) {
		for _, tc := range []struct {
			name       string
			disallowed []string
			toolCall   map[string]interface{}
		}{
			{
				name:       "disallowed routine bash command",
				disallowed: []string{"Bash(git status:*)"},
				toolCall: map[string]interface{}{
					"toolCallId": "tc-deny-git",
					"name":       "run_command",
					"rawInput":   map[string]interface{}{"CommandLine": "git status"},
				},
			},
			{
				name:       "disallowed push, which Auto would run unasked",
				disallowed: []string{"Bash(git push:*)"},
				toolCall: map[string]interface{}{
					"toolCallId": "tc-deny-push",
					"name":       "run_command",
					"rawInput":   map[string]interface{}{"CommandLine": "git push origin main"},
				},
			},
			{
				name:       "disallowed uploads write",
				disallowed: []string{"Write"},
				toolCall: map[string]interface{}{
					"toolCallId": "tc-deny-write",
					"name":       "write_file",
					"rawInput":   map[string]interface{}{"Path": filepath.Join(uploads, "blocked.txt"), "Content": "x"},
				},
			},
			{
				name:       "disallowed orbit mcp tool",
				disallowed: []string{"mcp__orbit__agent_list"},
				toolCall: map[string]interface{}{
					"toolCallId": "tc-deny-mcp",
					"name":       "call_mcp_tool",
					"rawInput":   map[string]interface{}{"ServerName": "orbit", "ToolName": "agent_list", "Arguments": map[string]interface{}{}},
				},
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				d, seen, asked, events, evMu := newEnv(t, tc.disallowed)
				d.handlePermissionRequest(agyACPPermReq{
					id: 6,
					params: map[string]interface{}{
						"toolCall": tc.toolCall,
						"options":  options,
					},
				})
				outcome, opt := agyACPReadPermOutcome(t, seen)
				if outcome != "selected" || opt != "deny-1" {
					t.Fatalf("%s: outcome = (%q, %q), want (selected, deny-1)", tc.name, outcome, opt)
				}
				if len(asked) != 0 {
					t.Fatalf("%s: disallowed tool must not file an approval card", tc.name)
				}
				evMu.Lock()
				gotEvents := append([]agyACPTestEvent(nil), (*events)...)
				evMu.Unlock()
				if len(gotEvents) != 1 || gotEvents[0].payload["subtype"] != "permission_denied" {
					t.Fatalf("%s: events = %+v, want single permission_denied", tc.name, gotEvents)
				}
				toolID := firstString(tc.toolCall, "toolCallId")
				if d.turn.refusedTools[toolID] == "" {
					t.Fatalf("%s: expected refusedTools[%q] to be recorded", tc.name, toolID)
				}
			})
		}
	})
}

// ── Real `agy acp` end-to-end integration tests ──────────────────────────────────────────────────

type agyACPTestEvent struct {
	turnID  string
	kind    string
	payload map[string]interface{}
}

type agyACPTestApproval struct {
	id   string
	body map[string]interface{}
}

type agyACPHarness struct {
	t           *testing.T
	dir         string
	execDir     string
	scratch     string
	geminiSrv   *httptest.Server
	planeSrv    *httptest.Server
	inbox       chan RunInboxResponse
	completions chan TurnCompleteRequest
	asked       chan agyACPTestApproval

	mu        sync.Mutex
	events    []agyACPTestEvent
	decisions map[string]ApprovalDecisionResponse
	stored    []StoredEvent
	nextAppID int
}

func newAgyACPHarness(t *testing.T, geminiHandler http.HandlerFunc) *agyACPHarness {
	t.Helper()
	requireRealAgy(t)
	dir := t.TempDir()
	execDir := filepath.Join(dir, "work")
	scratch := filepath.Join(dir, "scratch")
	orbitHome := filepath.Join(dir, "orbit-home")
	for _, d := range []string{execDir, scratch, orbitHome} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("ORBIT_HOME", orbitHome)

	h := &agyACPHarness{
		t:           t,
		dir:         dir,
		execDir:     execDir,
		scratch:     scratch,
		inbox:       make(chan RunInboxResponse, 16),
		completions: make(chan TurnCompleteRequest, 16),
		asked:       make(chan agyACPTestApproval, 16),
		decisions:   map[string]ApprovalDecisionResponse{},
	}

	h.geminiSrv = httptest.NewServer(geminiHandler)
	t.Cleanup(h.geminiSrv.Close)

	h.planeSrv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/inbox"):
			select {
			case resp := <-h.inbox:
				if resp.Env != nil && len(resp.Env) == 0 {
					// The control plane sends an empty environment as {}, which omitempty would leave out.
					_ = json.NewEncoder(w).Encode(struct {
						RunInboxResponse
						Env map[string]string `json:"env"`
					}{resp, resp.Env})
					return
				}
				_ = json.NewEncoder(w).Encode(resp)
			case <-time.After(15 * time.Second):
				_, _ = w.Write([]byte(`{}`))
			case <-r.Context().Done():
			}
		case strings.HasSuffix(r.URL.Path, "/events"):
			after, _ := strconv.Atoi(r.URL.Query().Get("after"))
			h.mu.Lock()
			page := StoredEventsResponse{Events: []StoredEvent{}}
			for _, e := range h.stored {
				if e.Seq > after {
					page.Events = append(page.Events, e)
				}
			}
			h.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(page)
		case strings.HasSuffix(r.URL.Path, "/approvals") && r.Method == http.MethodPost:
			var body map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&body)
			h.mu.Lock()
			h.nextAppID++
			id := fmt.Sprintf("appr-%d", h.nextAppID)
			h.mu.Unlock()
			h.asked <- agyACPTestApproval{id: id, body: body}
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"id": id})
		case strings.Contains(r.URL.Path, "/approvals/") && r.Method == http.MethodGet:
			parts := strings.Split(strings.TrimSuffix(r.URL.Path, "/poll"), "/")
			id := parts[len(parts)-1]
			h.mu.Lock()
			dec, ok := h.decisions[id]
			h.mu.Unlock()
			if ok {
				_ = json.NewEncoder(w).Encode(dec)
				return
			}
			_ = json.NewEncoder(w).Encode(ApprovalDecisionResponse{ID: id, Status: "PENDING"})
		default:
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	t.Cleanup(h.planeSrv.Close)
	return h
}

func (h *agyACPHarness) decide(id, status, message string) {
	h.mu.Lock()
	h.decisions[id] = ApprovalDecisionResponse{ID: id, Status: status, Message: message}
	h.mu.Unlock()
}

func (h *agyACPHarness) job(sessionID, mode, runtimeSessionID string) *ClaimedSession {
	return &ClaimedSession{
		SessionID:        sessionID,
		Provider:         providerAntigravity,
		RuntimeSessionID: runtimeSessionID,
		Agent: AgentExecConfig{
			Provider:       providerAntigravity,
			PermissionMode: mode,
			Env: map[string]string{
				"GEMINI_API_KEY":         "AIzaSyDummyKeyForOrbitACPTest123456",
				"GOOGLE_GEMINI_BASE_URL": h.geminiSrv.URL,
			},
		},
	}
}

func (h *agyACPHarness) start(job *ClaimedSession) (cancel func(), done <-chan struct{}) {
	ctx, cancelFn := context.WithCancel(context.Background())
	doneCh := make(chan struct{})
	var curTurnMu sync.Mutex
	curTurn := ""
	setTurn := func(id string) {
		curTurnMu.Lock()
		curTurn = id
		curTurnMu.Unlock()
	}
	emitFor := func(turnID, kind string, payload map[string]interface{}) {
		h.mu.Lock()
		h.events = append(h.events, agyACPTestEvent{turnID: turnID, kind: kind, payload: payload})
		h.mu.Unlock()
	}
	emit := func(kind string, payload map[string]interface{}) {
		curTurnMu.Lock()
		tid := curTurn
		curTurnMu.Unlock()
		emitFor(tid, kind, payload)
	}
	go func() {
		defer close(doneCh)
		runAntigravityACPSessionProcess(
			ctx, context.Background(), NewTransport(h.planeSrv.URL, "runner-token"), job, "",
			h.execDir, h.scratch, emit, emitFor, setTurn, true, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error {
				h.completions <- req
				return nil
			},
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()
	h.t.Cleanup(func() {
		cancelFn()
		select {
		case <-doneCh:
		case <-time.After(15 * time.Second):
		}
	})
	return cancelFn, doneCh
}

func (h *agyACPHarness) nextCompletion(timeout time.Duration) TurnCompleteRequest {
	h.t.Helper()
	select {
	case c := <-h.completions:
		return c
	case <-time.After(timeout):
		h.t.Fatalf("timed out waiting for turn completion; events=%d", len(h.snapshotEvents()))
		return TurnCompleteRequest{}
	}
}

func (h *agyACPHarness) snapshotEvents() []agyACPTestEvent {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make([]agyACPTestEvent, len(h.events))
	copy(out, h.events)
	return out
}

func writeGeminiSSE(w http.ResponseWriter, r *http.Request, resp map[string]interface{}) {
	raw, _ := json.Marshal(resp)
	w.WriteHeader(http.StatusOK)
	if strings.Contains(r.URL.RawQuery, "alt=sse") {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write(append([]byte("data: "), append(raw, '\n', '\n')...))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func geminiUserTexts(body []byte) []string {
	var parsed struct {
		Contents []struct {
			Role  string `json:"role"`
			Parts []struct {
				Text string `json:"text"`
			} `json:"parts"`
		} `json:"contents"`
	}
	_ = json.Unmarshal(body, &parsed)
	var out []string
	for _, c := range parsed.Contents {
		if c.Role != "user" {
			continue
		}
		for _, p := range c.Parts {
			if p.Text != "" {
				out = append(out, p.Text)
			}
		}
	}
	return out
}

func TestAntigravityACPRealMidTurnSteer(t *testing.T) {
	var (
		mu          sync.Mutex
		mainCalls   int
		secondUsers []string
	)
	req1Started := make(chan struct{})
	releaseReq1 := make(chan struct{})
	var helloPath string

	h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(r.URL.Path, "lite") {
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Steer title"}}},
					"finishReason": "STOP",
				}},
			})
			return
		}
		mu.Lock()
		mainCalls++
		call := mainCalls
		if call == 2 {
			secondUsers = geminiUserTexts(body)
		}
		mu.Unlock()

		if call == 1 {
			close(req1Started)
			<-releaseReq1
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content": map[string]interface{}{"role": "model", "parts": []map[string]interface{}{
						{"text": "Reading file."},
						{"functionCall": map[string]interface{}{"name": "read_file", "args": map[string]interface{}{"Path": helloPath}}},
					}},
					"finishReason": "STOP",
				}},
				"usageMetadata": map[string]interface{}{"promptTokenCount": 100, "candidatesTokenCount": 20, "totalTokenCount": 120},
			})
			return
		}
		writeGeminiSSE(w, r, map[string]interface{}{
			"candidates": []map[string]interface{}{{
				"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Steer applied."}}},
				"finishReason": "STOP",
			}},
			"usageMetadata": map[string]interface{}{"promptTokenCount": 150, "candidatesTokenCount": 15, "totalTokenCount": 165},
		})
	})

	helloPath = filepath.Join(h.execDir, "hello.txt")
	if err := os.WriteFile(helloPath, []byte("hello world\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	job := h.job("acp-steer-1", "bypassPermissions", "")
	_, _ = h.start(job)

	h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "Read hello.txt"}
	select {
	case <-req1Started:
	case <-time.After(30 * time.Second):
		t.Fatal("turn 1 never reached mock Gemini")
	}

	// Send mid-turn steer while turn 1 is in flight.
	h.inbox <- RunInboxResponse{TurnID: "s1", Kind: "steer", TargetTurnID: "t1", Content: "MID_TURN_STEER_ALPHA", SteerRequeue: true}

	// Steer handoff should settle s1 BEFORE releaseReq1 is even closed!
	c1 := h.nextCompletion(15 * time.Second)
	if c1.TurnID != "s1" || c1.Status != stSucceeded || c1.Subtype != subtypeSteer {
		t.Fatalf("first completion = %+v, want steer s1 succeeded", c1)
	}

	// Now let turn 1's first model call finish -> tool runs -> second model call sees steer -> turn 1 finishes.
	close(releaseReq1)
	c2 := h.nextCompletion(20 * time.Second)
	if c2.TurnID != "t1" || c2.Status != stSucceeded || c2.Subtype != "success" {
		t.Fatalf("second completion = %+v, want t1 succeeded", c2)
	}
	if !strings.Contains(c2.Result, "Steer applied.") {
		t.Fatalf("t1 result = %q, want 'Steer applied.'", c2.Result)
	}
	if c2.Usage == nil || c2.Usage.InputTokens == 0 || c2.Usage.OutputTokens == 0 {
		t.Fatalf("t1 usage = %+v, want combined non-zero usage", c2.Usage)
	}

	mu.Lock()
	users := append([]string(nil), secondUsers...)
	mu.Unlock()
	joined := strings.Join(users, "\n")
	if !strings.Contains(joined, "MID_TURN_STEER_ALPHA") {
		t.Fatalf("2nd model request in t1 did not contain steer message; user texts = %v", users)
	}
}

func TestAntigravityACPRealChainedDoubleSteer(t *testing.T) {
	var (
		mu          sync.Mutex
		mainCalls   int
		secondUsers []string
	)
	req1Started := make(chan struct{})
	releaseReq1 := make(chan struct{})
	var helloPath string

	h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(r.URL.Path, "lite") {
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Double"}}},
					"finishReason": "STOP",
				}},
			})
			return
		}
		mu.Lock()
		mainCalls++
		call := mainCalls
		if call == 2 {
			secondUsers = geminiUserTexts(body)
		}
		mu.Unlock()
		if call == 1 {
			close(req1Started)
			<-releaseReq1
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content": map[string]interface{}{"role": "model", "parts": []map[string]interface{}{
						{"functionCall": map[string]interface{}{"name": "read_file", "args": map[string]interface{}{"Path": helloPath}}},
					}},
					"finishReason": "STOP",
				}},
				"usageMetadata": map[string]interface{}{"promptTokenCount": 80, "candidatesTokenCount": 10, "totalTokenCount": 90},
			})
			return
		}
		writeGeminiSSE(w, r, map[string]interface{}{
			"candidates": []map[string]interface{}{{
				"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Both steers seen."}}},
				"finishReason": "STOP",
			}},
			"usageMetadata": map[string]interface{}{"promptTokenCount": 140, "candidatesTokenCount": 12, "totalTokenCount": 152},
		})
	})

	helloPath = filepath.Join(h.execDir, "hello.txt")
	_ = os.WriteFile(helloPath, []byte("hi\n"), 0o600)

	_, _ = h.start(h.job("acp-double-steer", "bypassPermissions", ""))
	h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "Base turn"}
	select {
	case <-req1Started:
	case <-time.After(30 * time.Second):
		t.Fatal("t1 never started")
	}

	h.inbox <- RunInboxResponse{TurnID: "s1", Kind: "steer", TargetTurnID: "t1", Content: "STEER_ONE", SteerRequeue: true}
	h.inbox <- RunInboxResponse{TurnID: "s2", Kind: "steer", TargetTurnID: "t1", Content: "STEER_TWO", SteerRequeue: true}

	c1 := h.nextCompletion(15 * time.Second)
	c2 := h.nextCompletion(15 * time.Second)
	if c1.TurnID != "s1" || c1.Subtype != subtypeSteer || c2.TurnID != "s2" || c2.Subtype != subtypeSteer {
		t.Fatalf("steer completions = (%+v, %+v), want s1 then s2", c1, c2)
	}

	close(releaseReq1)
	c3 := h.nextCompletion(20 * time.Second)
	if c3.TurnID != "t1" || c3.Status != stSucceeded {
		t.Fatalf("base turn completion = %+v, want t1 succeeded", c3)
	}

	mu.Lock()
	joined := strings.Join(secondUsers, "\n")
	mu.Unlock()
	if !strings.Contains(joined, "STEER_ONE") || !strings.Contains(joined, "STEER_TWO") {
		t.Fatalf("2nd model call missing chained steers: %q", joined)
	}
}

func TestAntigravityACPRealSteerBlockedOnPermissionRequeues(t *testing.T) {
	var mu sync.Mutex
	mainCalls := 0

	h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		if strings.Contains(r.URL.Path, "lite") {
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Perm"}}},
					"finishReason": "STOP",
				}},
			})
			return
		}
		mu.Lock()
		mainCalls++
		call := mainCalls
		mu.Unlock()
		if call == 1 {
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content": map[string]interface{}{"role": "model", "parts": []map[string]interface{}{
						{"functionCall": map[string]interface{}{"name": "run_command", "args": map[string]interface{}{
							"CommandLine": "echo perm_check", "WaitMsBeforeAsync": 5000, "toolSummary": "Echo",
						}}},
					}},
					"finishReason": "STOP",
				}},
				"usageMetadata": map[string]interface{}{"promptTokenCount": 60, "candidatesTokenCount": 15, "totalTokenCount": 75},
			})
			return
		}
		writeGeminiSSE(w, r, map[string]interface{}{
			"candidates": []map[string]interface{}{{
				"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Command done."}}},
				"finishReason": "STOP",
			}},
			"usageMetadata": map[string]interface{}{"promptTokenCount": 90, "candidatesTokenCount": 10, "totalTokenCount": 100},
		})
	})

	_, _ = h.start(h.job("acp-perm-steer", "default", ""))
	h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "Run echo"}

	var card agyACPTestApproval
	select {
	case card = <-h.asked:
	case <-time.After(30 * time.Second):
		t.Fatal("expected permission approval card")
	}
	if card.body["toolName"] != "Bash" {
		t.Fatalf("approval card toolName = %v, want Bash", card.body["toolName"])
	}

	// Send a steer while the permission card is pending: agy acp refuses it cleanly, so Orbit requeues it.
	h.inbox <- RunInboxResponse{TurnID: "s-perm", Kind: "steer", TargetTurnID: "t1", Content: "wait for this", SteerRequeue: true}
	requeued := h.nextCompletion(15 * time.Second)
	if requeued.TurnID != "s-perm" || requeued.Subtype != subtypeSteerRequeue {
		t.Fatalf("blocked steer completion = %+v, want subtype %q", requeued, subtypeSteerRequeue)
	}

	// Now allow the command — t1 must still finish cleanly.
	h.decide(card.id, "ALLOWED", "")
	done := h.nextCompletion(20 * time.Second)
	if done.TurnID != "t1" || done.Status != stSucceeded {
		t.Fatalf("t1 completion = %+v, want succeeded", done)
	}
}

func TestAntigravityACPRealSteerIdleAndMismatchRequeue(t *testing.T) {
	req1Started := make(chan struct{})
	releaseReq1 := make(chan struct{})

	h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		if strings.Contains(r.URL.Path, "lite") {
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Idle"}}},
					"finishReason": "STOP",
				}},
			})
			return
		}
		select {
		case <-req1Started:
		default:
			close(req1Started)
		}
		<-releaseReq1
		writeGeminiSSE(w, r, map[string]interface{}{
			"candidates": []map[string]interface{}{{
				"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Done"}}},
				"finishReason": "STOP",
			}},
			"usageMetadata": map[string]interface{}{"promptTokenCount": 50, "candidatesTokenCount": 5, "totalTokenCount": 55},
		})
	})

	_, _ = h.start(h.job("acp-requeue", "bypassPermissions", ""))

	// 1) Steer arriving while idle -> requeued cleanly.
	h.inbox <- RunInboxResponse{TurnID: "s-idle", Kind: "steer", TargetTurnID: "t0", Content: "too late", SteerRequeue: true}
	cIdle := h.nextCompletion(15 * time.Second)
	if cIdle.TurnID != "s-idle" || cIdle.Subtype != subtypeSteerRequeue {
		t.Fatalf("idle steer = %+v, want requeue", cIdle)
	}

	// 2) Steer with wrong TargetTurnID while t1 runs -> requeued cleanly without hitting agy.
	h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "Run t1"}
	select {
	case <-req1Started:
	case <-time.After(30 * time.Second):
		t.Fatal("t1 never started")
	}
	h.inbox <- RunInboxResponse{TurnID: "s-wrong", Kind: "steer", TargetTurnID: "t-other", Content: "wrong target", SteerRequeue: true}
	cWrong := h.nextCompletion(15 * time.Second)
	if cWrong.TurnID != "s-wrong" || cWrong.Subtype != subtypeSteerRequeue {
		t.Fatalf("mismatch steer = %+v, want requeue", cWrong)
	}

	close(releaseReq1)
	cT1 := h.nextCompletion(15 * time.Second)
	if cT1.TurnID != "t1" || cT1.Status != stSucceeded {
		t.Fatalf("t1 = %+v, want succeeded", cT1)
	}
}

func TestAntigravityACPRealInterruptAndResumeLegacyConversation(t *testing.T) {
	req1Started := make(chan struct{})
	holdReq1 := make(chan struct{})
	var mu sync.Mutex
	mainCalls := 0

	h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		if strings.Contains(r.URL.Path, "lite") {
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Resume"}}},
					"finishReason": "STOP",
				}},
			})
			return
		}
		mu.Lock()
		mainCalls++
		call := mainCalls
		mu.Unlock()
		if call == 2 {
			close(req1Started)
			select {
			case <-holdReq1:
			case <-r.Context().Done():
				return
			}
		}
		writeGeminiSSE(w, r, map[string]interface{}{
			"candidates": []map[string]interface{}{{
				"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": fmt.Sprintf("Reply #%d", call)}}},
				"finishReason": "STOP",
			}},
			"usageMetadata": map[string]interface{}{"promptTokenCount": 40, "candidatesTokenCount": 5, "totalTokenCount": 45},
		})
	})

	// Seed a legacy conversation using `agy --print=` in the session's Gemini directory.
	geminiDir, err := antigravityGeminiDir(h.scratch)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(geminiDir, "antigravity-cli"), 0o700); err != nil {
		t.Fatal(err)
	}
	_ = writeAntigravityJSON(filepath.Join(geminiDir, "antigravity-cli", "settings.json"), map[string]interface{}{
		"modelProvider": "gemini", "enableTelemetry": false,
	})
	seedCmd := exec.Command(agyExecutable, "--gemini_dir="+geminiDir, "--print=Seed legacy", "--output-format", "stream-json", "--dangerously-skip-permissions")
	seedCmd.Dir = h.execDir
	seedCmd.Env = append(os.Environ(), "GEMINI_API_KEY=AIzaSyDummyKeyForOrbitACPTest123456", "GOOGLE_GEMINI_BASE_URL="+h.geminiSrv.URL, "AGY_CLI_DISABLE_AUTO_UPDATE=true")
	seedOut, err := seedCmd.Output()
	if err != nil {
		t.Fatalf("seed legacy conversation failed: %v", err)
	}
	legacyID := ""
	for _, line := range strings.Split(string(seedOut), "\n") {
		var ev map[string]interface{}
		if json.Unmarshal([]byte(line), &ev) == nil && ev["event"] == "init" {
			legacyID = firstString(ev, "conversation_id")
		}
	}
	if legacyID == "" {
		t.Fatalf("no conversation_id from legacy seed:\n%s", string(seedOut))
	}

	// Resume that legacy conversation via `agy acp`, interrupt t1, then run t2 on the SAME process.
	job := h.job("acp-legacy-resume", "bypassPermissions", legacyID)
	_, _ = h.start(job)

	h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "Will be cancelled"}
	select {
	case <-req1Started:
	case <-time.After(30 * time.Second):
		t.Fatal("t1 never started")
	}
	h.inbox <- RunInboxResponse{TurnID: "int-1", Kind: "interrupt"}
	c1 := h.nextCompletion(15 * time.Second)
	close(holdReq1)
	if c1.TurnID != "t1" || c1.Status != stInterrupted {
		t.Fatalf("interrupted turn = %+v, want stInterrupted", c1)
	}
	if c1.RuntimeSessionID != legacyID {
		t.Fatalf("RuntimeSessionID = %q, want resumed legacy %q", c1.RuntimeSessionID, legacyID)
	}

	h.inbox <- RunInboxResponse{TurnID: "t2", Kind: "message", Content: "After cancel"}
	c2 := h.nextCompletion(20 * time.Second)
	if c2.TurnID != "t2" || c2.Status != stSucceeded {
		t.Fatalf("turn after cancel = %+v, want succeeded", c2)
	}
	for _, ev := range h.snapshotEvents() {
		if ev.kind == evSystem && ev.payload["noticeKind"] == "antigravity-conversation-lost" {
			t.Fatalf("unexpected conversation-lost notice when resuming legacy session: %+v", ev)
		}
	}
}

func TestAntigravityACPRealInlineAPIErrorFailsTurn(t *testing.T) {
	h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		if strings.Contains(r.URL.Path, "lite") {
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Err"}}},
					"finishReason": "STOP",
				}},
			})
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}`))
	})

	_, _ = h.start(h.job("acp-err", "bypassPermissions", ""))
	h.inbox <- RunInboxResponse{TurnID: "t-err", Kind: "message", Content: "Trigger bad key"}
	c := h.nextCompletion(20 * time.Second)
	if c.TurnID != "t-err" || c.Status != stFailed {
		t.Fatalf("error turn = %+v, want stFailed", c)
	}
	if c.Failure == nil || c.Failure.Kind != string(failureCredentialRefused) {
		t.Fatalf("failure = %+v, want %q", c.Failure, failureCredentialRefused)
	}
}

// Regression test for the production wedge where a mid-turn steer arrives after at least one
// model/tool step has already accrued usage: `agy acp` resolves the previous `session/prompt`
// with `stopReason: "end_turn"` AND a non-nil `usage` object, and continues streaming under the
// steer prompt. Ownership must transfer cleanly without prematurely finishing the base turn or
// dropping `evTurnEnd`, and usage must sum across the handoff.
func TestAntigravityACPRealMidTurnSteerAfterToolCallWithUsage(t *testing.T) {
	var (
		mu         sync.Mutex
		mainCalls  int
		thirdUsers []string
	)
	call2Started := make(chan struct{})
	releaseCall2 := make(chan struct{})
	var helloPath string

	h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(r.URL.Path, "lite") {
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "ToolSteer"}}},
					"finishReason": "STOP",
				}},
			})
			return
		}
		mu.Lock()
		mainCalls++
		call := mainCalls
		if call == 3 {
			thirdUsers = geminiUserTexts(body)
		}
		mu.Unlock()

		switch call {
		case 1:
			// Step 1: tool call ONLY (no assistant text yet), with non-zero usage.
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content": map[string]interface{}{"role": "model", "parts": []map[string]interface{}{
						{"functionCall": map[string]interface{}{"name": "read_file", "args": map[string]interface{}{"Path": helloPath}}},
					}},
					"finishReason": "STOP",
				}},
				"usageMetadata": map[string]interface{}{"promptTokenCount": 100, "candidatesTokenCount": 20, "totalTokenCount": 120},
			})
		case 2:
			// Step 2: block while the steer arrives so `agy acp` hands off `t1` WITH step 1's usage.
			close(call2Started)
			<-releaseCall2
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content": map[string]interface{}{"role": "model", "parts": []map[string]interface{}{
						{"functionCall": map[string]interface{}{"name": "read_file", "args": map[string]interface{}{"Path": helloPath}}},
					}},
					"finishReason": "STOP",
				}},
				"usageMetadata": map[string]interface{}{"promptTokenCount": 150, "candidatesTokenCount": 25, "totalTokenCount": 175},
			})
		case 3:
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Rebase and steer complete."}}},
					"finishReason": "STOP",
				}},
				"usageMetadata": map[string]interface{}{"promptTokenCount": 200, "candidatesTokenCount": 30, "totalTokenCount": 230},
			})
		default:
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Follow-up turn works."}}},
					"finishReason": "STOP",
				}},
				"usageMetadata": map[string]interface{}{"promptTokenCount": 60, "candidatesTokenCount": 10, "totalTokenCount": 70},
			})
		}
	})

	helloPath = filepath.Join(h.execDir, "hello.txt")
	if err := os.WriteFile(helloPath, []byte("hello world\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	_, _ = h.start(h.job("acp-steer-usage", "bypassPermissions", ""))
	h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "Rebase this branch"}
	select {
	case <-call2Started:
	case <-time.After(30 * time.Second):
		t.Fatal("step 2 never reached mock Gemini")
	}

	// Steer after step 1 has already accrued usage.
	h.inbox <- RunInboxResponse{TurnID: "s1", Kind: "steer", TargetTurnID: "t1", Content: "STEER_AFTER_TOOL_STEP", SteerRequeue: true}

	// Steer MUST settle BEFORE t1 finishes (and before call 2 is even released).
	c1 := h.nextCompletion(15 * time.Second)
	if c1.TurnID != "s1" || c1.Status != stSucceeded || c1.Subtype != subtypeSteer {
		t.Fatalf("first completion = %+v, want steer s1 succeeded", c1)
	}

	close(releaseCall2)
	c2 := h.nextCompletion(20 * time.Second)
	if c2.TurnID != "t1" || c2.Status != stSucceeded || c2.Subtype != "success" {
		t.Fatalf("second completion = %+v, want t1 succeeded", c2)
	}
	if !strings.Contains(c2.Result, "Rebase and steer complete.") {
		t.Fatalf("t1 result = %q, want 'Rebase and steer complete.'", c2.Result)
	}
	// Usage must sum pre-handoff (100/20) and post-handoff (150+200 / 25+30) calls.
	if c2.Usage == nil || c2.Usage.InputTokens != 450 || c2.Usage.OutputTokens != 75 {
		t.Fatalf("t1 usage = %+v, want InputTokens=450 OutputTokens=75", c2.Usage)
	}

	// Transcript must record assistant reply and turn_end under t1, not under s1.
	var sawT1Assistant, sawT1TurnEnd, sawS1Assistant bool
	for _, ev := range h.snapshotEvents() {
		if ev.turnID == "t1" && ev.kind == evAssistant && strings.Contains(firstString(ev.payload, "text"), "Rebase and steer complete.") {
			sawT1Assistant = true
		}
		if ev.turnID == "t1" && ev.kind == evTurnEnd {
			sawT1TurnEnd = true
		}
		if ev.turnID == "s1" && ev.kind == evAssistant {
			sawS1Assistant = true
		}
	}
	if !sawT1Assistant || !sawT1TurnEnd || sawS1Assistant {
		t.Fatalf("transcript attribution wrong: sawT1Assistant=%v sawT1TurnEnd=%v sawS1Assistant=%v",
			sawT1Assistant, sawT1TurnEnd, sawS1Assistant)
	}

	mu.Lock()
	joined := strings.Join(thirdUsers, "\n")
	mu.Unlock()
	if !strings.Contains(joined, "STEER_AFTER_TOOL_STEP") {
		t.Fatalf("3rd model call missing steer text: %q", joined)
	}

	// Subsequent ordinary turn must run cleanly on the same resident process.
	h.inbox <- RunInboxResponse{TurnID: "t2", Kind: "message", Content: "go with recommendations"}
	c3 := h.nextCompletion(20 * time.Second)
	if c3.TurnID != "t2" || c3.Status != stSucceeded || !strings.Contains(c3.Result, "Follow-up turn works.") {
		t.Fatalf("follow-up completion = %+v, want t2 succeeded", c3)
	}
}

func initLinkedGitWorktreeForTest(t *testing.T, base string) (mainRepo, wtDir string) {
	t.Helper()
	mainRepo = filepath.Join(base, "main-repo")
	wtDir = filepath.Join(base, "linked-worktree")
	if err := os.MkdirAll(mainRepo, 0o700); err != nil {
		t.Fatal(err)
	}
	runGit := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v in %s failed: %v\n%s", args, dir, err, string(out))
		}
		return strings.TrimSpace(string(out))
	}
	runGit(mainRepo, "init")
	runGit(mainRepo, "config", "user.email", "orbit-test@example.com")
	runGit(mainRepo, "config", "user.name", "Orbit Test")
	if err := os.WriteFile(filepath.Join(mainRepo, "README.md"), []byte("seed\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	runGit(mainRepo, "add", "README.md")
	runGit(mainRepo, "commit", "-m", "initial commit")
	runGit(mainRepo, "worktree", "add", "-b", "feat/auto-worktree", wtDir)

	info, err := os.Stat(filepath.Join(wtDir, ".git"))
	if err != nil || info.IsDir() {
		t.Fatalf("expected linked worktree .git to be a regular file, stat=(%v, %v)", info, err)
	}
	return mainRepo, wtDir
}

func findHostAntigravityGoogleToken() ([]byte, bool) {
	candidates := []string{antigravityGoogleTokenPath()}
	if root, err := accountSlotsDir(antigravityAccountKind); err == nil {
		if entries, err := os.ReadDir(root); err == nil {
			for _, e := range entries {
				if e.IsDir() {
					candidates = append(candidates, antigravityTokenFile(filepath.Join(root, e.Name())))
				}
			}
		}
	}
	for _, p := range candidates {
		body, err := os.ReadFile(p)
		if err == nil && len(bytes.TrimSpace(body)) > 0 {
			return body, true
		}
	}
	return nil, false
}

func TestAntigravityACPRealAutoLinkedWorktreeGitCommit(t *testing.T) {
	t.Run("api_key", func(t *testing.T) {
		var (
			mu        sync.Mutex
			mainCalls int
			notePath  string
		)
		h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.ReadAll(r.Body)
			if strings.Contains(r.URL.Path, "lite") {
				writeGeminiSSE(w, r, map[string]interface{}{
					"candidates": []map[string]interface{}{{
						"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Worktree"}}},
						"finishReason": "STOP",
					}},
				})
				return
			}
			mu.Lock()
			mainCalls++
			call := mainCalls
			mu.Unlock()
			switch call {
			case 1:
				writeGeminiSSE(w, r, map[string]interface{}{
					"candidates": []map[string]interface{}{{
						"content": map[string]interface{}{"role": "model", "parts": []map[string]interface{}{
							{"functionCall": map[string]interface{}{"name": "write_file", "args": map[string]interface{}{
								"Path":    notePath,
								"Content": "hello linked worktree\n",
							}}},
						}},
						"finishReason": "STOP",
					}},
					"usageMetadata": map[string]interface{}{"promptTokenCount": 50, "candidatesTokenCount": 10, "totalTokenCount": 60},
				})
			case 2:
				writeGeminiSSE(w, r, map[string]interface{}{
					"candidates": []map[string]interface{}{{
						"content": map[string]interface{}{"role": "model", "parts": []map[string]interface{}{
							{"functionCall": map[string]interface{}{"name": "run_command", "args": map[string]interface{}{
								"CommandLine": "git status", "WaitMsBeforeAsync": 5000, "toolSummary": "Git status",
							}}},
						}},
						"finishReason": "STOP",
					}},
					"usageMetadata": map[string]interface{}{"promptTokenCount": 60, "candidatesTokenCount": 10, "totalTokenCount": 70},
				})
			case 3:
				writeGeminiSSE(w, r, map[string]interface{}{
					"candidates": []map[string]interface{}{{
						"content": map[string]interface{}{"role": "model", "parts": []map[string]interface{}{
							{"functionCall": map[string]interface{}{"name": "run_command", "args": map[string]interface{}{
								"CommandLine": `git add note.txt && git commit -m "worktree commit"`, "WaitMsBeforeAsync": 5000, "toolSummary": "Git commit",
							}}},
						}},
						"finishReason": "STOP",
					}},
					"usageMetadata": map[string]interface{}{"promptTokenCount": 70, "candidatesTokenCount": 12, "totalTokenCount": 82},
				})
			default:
				writeGeminiSSE(w, r, map[string]interface{}{
					"candidates": []map[string]interface{}{{
						"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Linked worktree commit succeeded."}}},
						"finishReason": "STOP",
					}},
					"usageMetadata": map[string]interface{}{"promptTokenCount": 80, "candidatesTokenCount": 10, "totalTokenCount": 90},
				})
			}
		})

		_, wtDir := initLinkedGitWorktreeForTest(t, h.dir)
		h.execDir = wtDir
		notePath = filepath.Join(wtDir, "note.txt")

		_, _ = h.start(h.job("acp-auto-wt-apikey", "auto", ""))
		h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "Write note.txt, check git status, and commit it."}

		c := h.nextCompletion(30 * time.Second)
		if c.TurnID != "t1" || c.Status != stSucceeded {
			t.Fatalf("turn completion = %+v, want t1 succeeded; events=%+v", c, h.snapshotEvents())
		}
		if len(h.asked) != 0 {
			var cards []agyACPTestApproval
			for len(h.asked) > 0 {
				cards = append(cards, <-h.asked)
			}
			t.Fatalf("expected zero approval cards in Auto mode, got %d: %+v", len(cards), cards)
		}

		autoAllowedBash := 0
		toolResults := 0
		for _, ev := range h.snapshotEvents() {
			if ev.kind == evSystem && ev.payload["noticeKind"] == "antigravity-auto-unavailable" {
				t.Fatalf("unexpected fallback notice: %+v", ev)
			}
			if ev.kind == evSystem && ev.payload["subtype"] == "permission_auto_allowed" &&
				ev.payload["provider"] == providerAntigravity && ev.payload["name"] == "Bash" {
				autoAllowedBash++
			}
			if ev.kind == evToolResult {
				toolResults++
				if isErr, _ := ev.payload["isError"].(bool); isErr {
					t.Fatalf("tool failed on first attempt: %+v", ev)
				}
			}
		}
		if autoAllowedBash != 2 {
			t.Fatalf("permission_auto_allowed Bash count = %d, want 2 (git status + git add && git commit); events=%+v", autoAllowedBash, h.snapshotEvents())
		}
		if toolResults != 3 {
			t.Fatalf("toolResults = %d, want 3 (write_file + git status + git commit)", toolResults)
		}

		logOut, err := exec.Command("git", "-C", wtDir, "log", "-1", "--format=%s").CombinedOutput()
		if err != nil || strings.TrimSpace(string(logOut)) != "worktree commit" {
			t.Fatalf("git log -1 = (%q, %v), want \"worktree commit\"", strings.TrimSpace(string(logOut)), err)
		}
		statusOut, err := exec.Command("git", "-C", wtDir, "status", "--porcelain").CombinedOutput()
		if err != nil || strings.TrimSpace(string(statusOut)) != "" {
			t.Fatalf("git status --porcelain = (%q, %v), want clean worktree", strings.TrimSpace(string(statusOut)), err)
		}
	})

	t.Run("google", func(t *testing.T) {
		requireRealAgy(t)
		token, ok := findHostAntigravityGoogleToken()
		if !ok {
			t.Skip("no Antigravity Google credentials available")
		}

		h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "mock Gemini endpoint must not be called in Google mode", http.StatusInternalServerError)
		})
		t.Setenv("GEMINI_API_KEY", "")
		tokenDst := antigravityGoogleTokenPath()
		if err := os.MkdirAll(filepath.Dir(tokenDst), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(tokenDst, token, 0o600); err != nil {
			t.Fatal(err)
		}

		_, wtDir := initLinkedGitWorktreeForTest(t, h.dir)
		h.execDir = wtDir

		job := &ClaimedSession{
			SessionID: "acp-auto-wt-google",
			Provider:  providerAntigravity,
			Agent: AgentExecConfig{
				Provider:       providerAntigravity,
				PermissionMode: "auto",
			},
		}
		_, _ = h.start(job)
		h.inbox <- RunInboxResponse{
			TurnID: "t1",
			Kind:   "message",
			Content: "Do these three steps in the current directory and nothing else: " +
				"1) create note.txt containing 'hello google worktree', " +
				"2) run `git status`, " +
				"3) run `git add note.txt && git commit -m \"google worktree commit\"`. " +
				"Then reply DONE.",
		}

		c := h.nextCompletion(90 * time.Second)
		if c.Status != stSucceeded {
			if c.Failure != nil && (c.Failure.Kind == string(failureCredentialRefused) || c.Failure.Kind == string(failureUsageLimit) || c.Failure.Kind == string(failureTransport)) {
				t.Skipf("Antigravity Google mode unavailable in this environment (%s): %s", c.Failure.Kind, c.Error)
			}
			if isAuthError(c.Error) || strings.Contains(c.Error, antigravityGoogleUnreachableMessage) {
				t.Skipf("Antigravity Google mode unavailable in this environment: %s", c.Error)
			}
			t.Fatalf("Google-mode turn completion = %+v, want succeeded", c)
		}
		if len(h.asked) != 0 {
			var cards []agyACPTestApproval
			for len(h.asked) > 0 {
				cards = append(cards, <-h.asked)
			}
			t.Fatalf("expected zero approval cards in Google Auto mode, got %d: %+v", len(cards), cards)
		}

		autoAllowedBashIDs := map[string]bool{}
		var bashToolIDs []string
		sawGitStatus := false
		sawGitCommit := false
		for _, ev := range h.snapshotEvents() {
			if ev.kind == evSystem && ev.payload["noticeKind"] == "antigravity-auto-unavailable" {
				t.Fatalf("unexpected fallback notice in Google Auto mode: %+v", ev)
			}
			if ev.kind == evSystem && ev.payload["subtype"] == "permission_auto_allowed" &&
				ev.payload["provider"] == providerAntigravity && ev.payload["name"] == "Bash" {
				autoAllowedBashIDs[firstString(ev.payload, "toolUseId")] = true
			}
			if ev.kind == evToolUse && ev.payload["name"] == "Bash" {
				id := firstString(ev.payload, "id")
				bashToolIDs = append(bashToolIDs, id)
				cmd := firstString(mapValue(ev.payload["input"]), "command")
				if strings.Contains(cmd, "git status") {
					sawGitStatus = true
				}
				if strings.Contains(cmd, "git commit") {
					sawGitCommit = true
				}
			}
			if ev.kind == evToolResult {
				if isErr, _ := ev.payload["isError"].(bool); isErr {
					t.Fatalf("Google-mode tool failed on first attempt: %+v", ev)
				}
			}
		}
		if !sawGitStatus || !sawGitCommit {
			t.Fatalf("Google-mode Bash calls missing git status (%v) or git commit (%v)", sawGitStatus, sawGitCommit)
		}
		for _, id := range bashToolIDs {
			if !autoAllowedBashIDs[id] {
				t.Fatalf("Google-mode Bash tool %q was not recorded as permission_auto_allowed (autoAllowed=%v)", id, autoAllowedBashIDs)
			}
		}

		logOut, err := exec.Command("git", "-C", wtDir, "log", "-1", "--format=%s").CombinedOutput()
		if err != nil || strings.TrimSpace(string(logOut)) == "initial commit" || strings.TrimSpace(string(logOut)) == "" {
			t.Fatalf("git log -1 = (%q, %v), want new commit", strings.TrimSpace(string(logOut)), err)
		}
		statusOut, err := exec.Command("git", "-C", wtDir, "status", "--porcelain").CombinedOutput()
		if err != nil || strings.TrimSpace(string(statusOut)) != "" {
			t.Fatalf("git status --porcelain = (%q, %v), want clean worktree", strings.TrimSpace(string(statusOut)), err)
		}
	})
}

func TestAntigravityACPClearsInflightOnTurnComplete(t *testing.T) {
	poller := newInboxPoller(NewTransport("http://127.0.0.1:0", "tok"), "s-clear", "")
	poller.markInflight("t1")
	if !poller.isInflight("t1") {
		t.Fatal("expected t1 to be marked inflight")
	}

	var completed []TurnCompleteRequest
	d := &agyACPDriver{
		ctx:     context.Background(),
		job:     &ClaimedSession{SessionID: "s-clear", Provider: providerAntigravity},
		inbox:   poller,
		emit:    func(string, map[string]interface{}) {},
		emitFor: func(string, string, map[string]interface{}) {},
		setTurn: func(string) {},
		completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
			completed = append(completed, req)
			return nil
		},
		turn: newAgyACPActiveTurn(context.Background(), "t1", "req-1"),
	}

	d.finishTurn(&agyACPPromptSettled{reqID: "req-1", result: json.RawMessage(`{"stopReason":"end_turn"}`)}, "")
	if len(completed) != 1 || completed[0].TurnID != "t1" {
		t.Fatalf("completions = %+v, want t1", completed)
	}
	if poller.isInflight("t1") {
		t.Fatal("expected t1 to be cleared from inflight after finishTurn")
	}
}

func TestAntigravityACPHandlePromptSettledBaseErrorRetiresWithPendingSteer(t *testing.T) {
	client, _ := newMockAgyACPClient(t, nil)
	poller := newInboxPoller(NewTransport("http://127.0.0.1:0", "tok"), "s-err-steer", "")
	poller.markInflight("t1")

	var completed []TurnCompleteRequest
	d := &agyACPDriver{
		ctx:       context.Background(),
		job:       &ClaimedSession{SessionID: "s-err-steer", Provider: providerAntigravity},
		client:    client,
		inbox:     poller,
		sessionID: "acp-s1",
		emit:      func(string, map[string]interface{}) {},
		emitFor:   func(string, string, map[string]interface{}) {},
		setTurn:   func(string) {},
		completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
			completed = append(completed, req)
			return nil
		},
		turn: newAgyACPActiveTurn(context.Background(), "t1", "1"),
	}
	steerDone := make(chan struct{})
	d.turn.pendingSteer = &agyACPSteer{
		orbitTurnID: "s1",
		targetTurn:  "t1",
		text:        "steer text",
		reqID:       "2",
		prevReqID:   "1",
		state:       deliveryEnqueued,
		done:        steerDone,
	}

	d.handlePromptSettled(agyACPPromptSettled{reqID: "1", err: errors.New("upstream error")})

	select {
	case <-steerDone:
	default:
		t.Fatal("pending steer worker channel was not closed")
	}
	if d.turn != nil {
		t.Fatalf("expected active turn to be cleared, got %+v", d.turn)
	}
	if d.client != nil {
		t.Fatal("expected ACP client to be retired when base prompt fails with a pending steer")
	}
	if poller.isInflight("t1") {
		t.Fatal("expected t1 to be cleared from inflight")
	}
	if len(completed) != 2 {
		t.Fatalf("completions = %+v, want steer failure then base turn failure", completed)
	}
	if completed[0].TurnID != "s1" || completed[0].Subtype != subtypeSteer || completed[0].Status != stFailed {
		t.Fatalf("first completion = %+v, want failed steer s1", completed[0])
	}
	if completed[1].TurnID != "t1" || completed[1].Status != stFailed {
		t.Fatalf("second completion = %+v, want failed base turn t1", completed[1])
	}
}

// agy tells the agent "user denied permission" whoever refused a call, and takes no reason with a reject: in
// Plan and Don't Ask every prompt is led by a note that names the mode as what refuses, in words to quote.
func TestAntigravityACPPromptNamesTheRefusingMode(t *testing.T) {
	for mode, label := range map[string]string{"plan": "Plan", "dontAsk": "Don't Ask", "default": "", "auto": ""} {
		t.Run(mode, func(t *testing.T) {
			client, seen := newMockAgyACPClient(t, nil)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`{}`)) }))
			t.Cleanup(srv.Close)
			d := &agyACPDriver{
				ctx:       context.Background(),
				t:         NewTransport(srv.URL, "tok"),
				job:       &ClaimedSession{SessionID: "s-acp-note", Agent: AgentExecConfig{PermissionMode: mode}},
				client:    client,
				sessionID: "agy-sess",
				emit:      func(string, map[string]interface{}) {},
				setTurn:   func(string) {},
			}
			d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t1", Content: "run docker pull alpine:latest"}, nil)
			var text string
			select {
			case msg := <-seen:
				var params map[string]interface{}
				_ = json.Unmarshal(msg.Params, &params)
				if msg.Method != "session/prompt" {
					t.Fatalf("sent %s, want session/prompt", msg.Method)
				}
				text = firstString(mapValue(params["prompt"].([]interface{})[0]), "text")
			case <-time.After(2 * time.Second):
				t.Fatal("no prompt was sent")
			}
			if label == "" {
				if strings.Contains(text, "<orbit-permission-mode>") {
					t.Fatalf("%s prompt carries the refusal note: %q", mode, text)
				}
				return
			}
			want := modeRefusalNote(label, agyRefusalWords)
			if !strings.HasPrefix(text, want+"\n\n") || !strings.HasSuffix(text, "run docker pull alpine:latest") {
				t.Fatalf("prompt %q, want it led by %q", text, want)
			}
			for _, says := range []string{"permission mode is " + label, "no person refused it", `"user denied permission"`, modeRefusalWhy(label, "the call")} {
				if !strings.Contains(want, says) {
					t.Fatalf("note %q does not say %q", want, says)
				}
			}
		})
	}
}

// agy ends a turn at a call it was refused and says nothing (acceptance 35G1i087ddD4DGh8neG5x, F5: Antigravity's
// Plan and Don't Ask shell turns ended with an empty reply). When the mode refused it, the turn goes on: the next
// prompt tells the agent which mode refused and why, the turn settles on the agent's reply to it with both
// prompts' usage, and a turn the agent already answered, or one that was stopped, is not carried on.
func TestAntigravityACPModeRefusalCarriesTheTurnOn(t *testing.T) {
	options := []interface{}{
		map[string]interface{}{"optionId": "allow-1", "kind": "allow_once"},
		map[string]interface{}{"optionId": "deny-1", "kind": "reject_once"},
	}
	endTurn := func(in, out int) json.RawMessage {
		raw, _ := json.Marshal(map[string]interface{}{"stopReason": "end_turn", "usage": map[string]interface{}{"inputTokens": in, "outputTokens": out}})
		return raw
	}
	for _, tc := range []struct {
		name, mode string
		saidAfter  string // what the agent says after the refusal, before the prompt ends
		stopped    bool
		carried    bool
	}{
		{name: "plan", mode: "plan", carried: true},
		{name: "dontAsk", mode: "dontAsk", carried: true},
		{name: "answered", mode: "plan", saidAfter: "Plan mode refused it."},
		{name: "stopped", mode: "dontAsk", stopped: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client, seen := newMockAgyACPClient(t, nil)
			var completed []TurnCompleteRequest
			d := &agyACPDriver{
				ctx:       context.Background(),
				job:       &ClaimedSession{SessionID: "s-carry", Provider: providerAntigravity, Agent: AgentExecConfig{PermissionMode: tc.mode}},
				client:    client,
				inbox:     newInboxPoller(NewTransport("http://127.0.0.1:0", "tok"), "s-carry", ""),
				sessionID: "acp-s1",
				emit:      func(string, map[string]interface{}) {},
				emitFor:   func(string, string, map[string]interface{}) {},
				setTurn:   func(string) {},
				completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
					completed = append(completed, req)
					return nil
				},
				turn: newAgyACPActiveTurn(context.Background(), "t1", "1"),
			}
			d.handleUpdate(map[string]interface{}{"update": map[string]interface{}{"sessionUpdate": "agent_message_chunk",
				"content": map[string]interface{}{"type": "text", "text": "I'll run it."}}})
			d.handlePermissionRequest(agyACPPermReq{id: 5, params: map[string]interface{}{
				"toolCall": map[string]interface{}{"toolCallId": "tc-1", "name": "run_command",
					"rawInput": map[string]interface{}{"CommandLine": "docker pull alpine:latest"}},
				"options": options,
			}})
			if outcome, opt := agyACPReadPermOutcome(t, seen); outcome != "selected" || opt != "deny-1" {
				t.Fatalf("permission answered (%q, %q), want deny-1", outcome, opt)
			}
			if tc.saidAfter != "" {
				d.handleUpdate(map[string]interface{}{"update": map[string]interface{}{"sessionUpdate": "agent_message_chunk",
					"content": map[string]interface{}{"type": "text", "text": tc.saidAfter}}})
			}
			if tc.stopped {
				d.turn.interrupted = true
			}
			d.handlePromptSettled(agyACPPromptSettled{reqID: "1", result: endTurn(10, 2)})
			if !tc.carried {
				if len(completed) != 1 {
					t.Fatalf("completions = %+v, want the turn settled without carrying it on", completed)
				}
				select {
				case msg := <-seen:
					t.Fatalf("sent %s %s, want nothing more", msg.Method, msg.Params)
				default:
				}
				return
			}
			if len(completed) != 0 || d.turn == nil {
				t.Fatalf("the turn settled (%+v) instead of going on", completed)
			}
			var prompt string
			select {
			case msg := <-seen:
				var params map[string]interface{}
				_ = json.Unmarshal(msg.Params, &params)
				if msg.Method != "session/prompt" {
					t.Fatalf("sent %s, want session/prompt", msg.Method)
				}
				prompt = firstString(mapValue(params["prompt"].([]interface{})[0]), "text")
			case <-time.After(2 * time.Second):
				t.Fatal("no prompt carried the turn on")
			}
			want := modeRefusal(agyACPModeName(tc.mode), "Bash")
			if !strings.HasPrefix(prompt, "<orbit-refusal>") || !strings.Contains(prompt, "- Bash: "+want) || !strings.Contains(prompt, agyRefusalWords) {
				t.Fatalf("carry-on prompt %q, want Orbit's refusal %q", prompt, want)
			}
			next := d.turn.ownerReqID
			d.handleUpdate(map[string]interface{}{"update": map[string]interface{}{"sessionUpdate": "agent_message_chunk",
				"content": map[string]interface{}{"type": "text", "text": " Refused: " + want}}})
			d.handlePromptSettled(agyACPPromptSettled{reqID: next, result: endTurn(30, 5)})
			if len(completed) != 1 {
				t.Fatalf("completions = %+v, want one", completed)
			}
			req := completed[0]
			if req.Status != stSucceeded || !strings.Contains(req.Result, "Refused: "+want) {
				t.Fatalf("turn settled %s with %q, want SUCCEEDED quoting %q", req.Status, req.Result, want)
			}
			if req.Usage == nil || req.Usage.InputTokens != 40 || req.Usage.OutputTokens != 7 {
				t.Fatalf("usage %+v, want both prompts' (40 in, 7 out)", req.Usage)
			}
		})
	}
}

func TestAntigravityACPSeededOpenStartsFreshIgnoringRuntimeSessionID(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	var mu sync.Mutex
	var methods []string
	var resumeID string
	var nextNew string
	var failResume bool
	client, _ := newMockAgyACPClient(t, func(msg agyACPRPCMessage) (interface{}, *agyACPRPCError) {
		mu.Lock()
		defer mu.Unlock()
		methods = append(methods, msg.Method)
		switch msg.Method {
		case "session/resume":
			var params map[string]interface{}
			_ = json.Unmarshal(msg.Params, &params)
			resumeID = firstString(params, "sessionId")
			if failResume {
				return nil, &agyACPRPCError{Code: agyACPNotFoundErr, Message: "session not found"}
			}
			return map[string]interface{}{"sessionId": resumeID}, nil
		case "session/new":
			return map[string]interface{}{"sessionId": nextNew}, nil
		default:
			return map[string]interface{}{}, nil
		}
	})

	var events []agyACPTestEvent
	emit := func(kind string, payload map[string]interface{}) {
		events = append(events, agyACPTestEvent{kind: kind, payload: payload})
	}
	job := &ClaimedSession{
		SessionID:        "s-agy-open",
		Provider:         providerAntigravity,
		RuntimeSessionID: "old-conv-99",
		SeedFromRecord:   &SessionHandoffSeed{Workspace: "old-ws", Branch: "orbit/ledger"},
	}
	d := &agyACPDriver{
		ctx:        context.Background(),
		job:        job,
		execDir:    t.TempDir(),
		scratchDir: t.TempDir(),
		emit:       emit,
	}

	// 1. Seeded claim opens a brand-new conversation without attempting session/resume or emitting lost notice.
	nextNew = "new-conv-1"
	got, err := d.openSession(context.Background(), client, false)
	if err != nil || got != "new-conv-1" {
		t.Fatalf("seeded openSession = (%q, %v), want (new-conv-1, nil)", got, err)
	}
	if !reflect.DeepEqual(methods, []string{"session/new"}) {
		t.Fatalf("seeded methods = %v, want [session/new]", methods)
	}
	if job.RuntimeSessionID != "new-conv-1" {
		t.Fatalf("job.RuntimeSessionID = %q, want new-conv-1", job.RuntimeSessionID)
	}
	sawInit := false
	for _, ev := range events {
		if ev.payload["noticeKind"] == "antigravity-conversation-lost" {
			t.Fatalf("seeded openSession emitted lost notice: %+v", ev)
		}
		if ev.kind == evSystem && ev.payload["subtype"] == "init" && ev.payload["sessionId"] == "new-conv-1" {
			sawInit = true
		}
	}
	if !sawInit {
		t.Fatalf("seeded openSession did not emit init for new-conv-1: %+v", events)
	}

	// 2. After delivery clears SeedFromRecord, a respawn resumes the newly seeded conversation.
	job.SeedFromRecord = nil
	methods = nil
	events = nil
	got, err = d.openSession(context.Background(), client, false)
	if err != nil || got != "new-conv-1" {
		t.Fatalf("post-delivery openSession = (%q, %v), want (new-conv-1, nil)", got, err)
	}
	if !reflect.DeepEqual(methods, []string{"session/resume"}) || resumeID != "new-conv-1" {
		t.Fatalf("post-delivery methods=%v resumeID=%q, want [session/resume] new-conv-1", methods, resumeID)
	}

	// 3. Without SeedFromRecord, a missing conversation still tries session/resume, emits the lost notice, and falls back.
	job.RuntimeSessionID = "missing-conv"
	methods = nil
	events = nil
	failResume = true
	nextNew = "fresh-2"
	got, err = d.openSession(context.Background(), client, false)
	if err != nil || got != "fresh-2" {
		t.Fatalf("missing-conv openSession = (%q, %v), want (fresh-2, nil)", got, err)
	}
	if !reflect.DeepEqual(methods, []string{"session/resume", "session/new"}) || resumeID != "missing-conv" {
		t.Fatalf("missing-conv methods=%v resumeID=%q, want [session/resume session/new] missing-conv", methods, resumeID)
	}
	sawLost := false
	for _, ev := range events {
		if ev.payload["noticeKind"] == "antigravity-conversation-lost" {
			sawLost = true
		}
	}
	if !sawLost {
		t.Fatalf("missing-conv openSession did not emit antigravity-conversation-lost: %+v", events)
	}
}

func newTestAgySeedEventsServer(t *testing.T, sessionID string, stored []StoredEvent) *Transport {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/sessions/"+sessionID+"/events") {
			after, _ := strconv.Atoi(r.URL.Query().Get("after"))
			page := StoredEventsResponse{Events: []StoredEvent{}}
			for _, e := range stored {
				if e.Seq > after {
					page.Events = append(page.Events, e)
				}
			}
			_ = json.NewEncoder(w).Encode(page)
			return
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	t.Cleanup(srv.Close)
	return NewTransport(srv.URL, "runner-token")
}

func readNextAgyPromptText(t *testing.T, seen <-chan agyACPRPCMessage) string {
	t.Helper()
	select {
	case msg := <-seen:
		if msg.Method != "session/prompt" {
			t.Fatalf("sent %s, want session/prompt", msg.Method)
		}
		var params map[string]interface{}
		if err := json.Unmarshal(msg.Params, &params); err != nil {
			t.Fatal(err)
		}
		blocks, _ := params["prompt"].([]interface{})
		if len(blocks) == 0 {
			t.Fatalf("prompt has no blocks: %s", msg.Params)
		}
		return firstString(mapValue(blocks[0]), "text")
	case <-time.After(2 * time.Second):
		t.Fatal("no session/prompt was sent")
		return ""
	}
}

func TestAntigravityACPSeededTurnPrependsHandoffAndConsumesOnSuccess(t *testing.T) {
	stored := []StoredEvent{
		ev(1, evUser, map[string]interface{}{"text": "the launch code word is cobalt-77"}),
		ev(2, evToolUse, map[string]interface{}{"id": "call-1", "name": "Bash", "input": map[string]interface{}{"command": "go test ./ledger/..."}}),
		ev(3, evToolResult, map[string]interface{}{"toolUseId": "call-1", "content": "TOOL-OUTPUT ok orbit/ledger"}),
		ev(4, evAssistant, map[string]interface{}{"text": "Noted: cobalt-77."}),
		ev(5, evUser, map[string]interface{}{"text": "AFTER-THE-CLAIM"}),
	}
	seed := &SessionHandoffSeed{Workspace: "ws-origin", Branch: "orbit/ledger"}
	job := &ClaimedSession{
		SessionID:        "01950000-0000-7000-8000-000000000101",
		Provider:         providerAntigravity,
		Agent:            AgentExecConfig{Provider: providerAntigravity, PermissionMode: "default"},
		RuntimeSessionID: "agy-new-1",
		MaxSeq:           4,
		SeedFromRecord:   seed,
	}
	msgs, _, _ := replayMessagesFromEvents(stored[:4])
	wantHandoff, _ := renderSessionHandoff(msgs, seed, sessionHandoffBudget(modelContextWindow(providerAntigravity, "")), func([]replayMessage) string {
		t.Fatal("a record that fits was summarized")
		return ""
	})

	tr := newTestAgySeedEventsServer(t, job.SessionID, stored)
	client, seen := newMockAgyACPClient(t, nil)
	var events []agyACPTestEvent
	var completed []TurnCompleteRequest
	emit := func(kind string, payload map[string]interface{}) {
		events = append(events, agyACPTestEvent{kind: kind, payload: payload})
	}
	d := &agyACPDriver{
		ctx:       context.Background(),
		t:         tr,
		job:       job,
		client:    client,
		sessionID: "agy-new-1",
		emit:      emit,
		emitFor:   func(_, kind string, payload map[string]interface{}) { emit(kind, payload) },
		setTurn:   func(string) {},
		completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
			completed = append(completed, req)
			return nil
		},
	}
	d.handoff = newSessionHandoff(context.Background(), tr, job, emit)

	d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t1", Content: "What is the launch code word?"}, nil)
	prompt1 := readNextAgyPromptText(t, seen)
	if !strings.HasPrefix(prompt1, wantHandoff+"\n\n") || !strings.HasSuffix(prompt1, "What is the launch code word?") {
		t.Fatalf("first prompt =\n%s\nwant prefix:\n%s", prompt1, wantHandoff)
	}
	for _, want := range []string{`moved here from the workspace "ws-origin"`, "user: the launch code word is cobalt-77", handoffTrace(t, "go test ./ledger/..."), "assistant: Noted: cobalt-77."} {
		if !strings.Contains(prompt1, want) {
			t.Errorf("first prompt missing %q", want)
		}
	}
	if strings.Contains(prompt1, "AFTER-THE-CLAIM") || strings.Contains(prompt1, "TOOL-OUTPUT") {
		t.Errorf("first prompt carried excluded content:\n%s", prompt1)
	}
	if job.SeedFromRecord == nil {
		t.Fatal("SeedFromRecord was cleared before turn 1 settled")
	}

	d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, result: json.RawMessage(`{"stopReason":"end_turn"}`)})
	if job.SeedFromRecord != nil {
		t.Fatal("SeedFromRecord was not cleared after turn 1 succeeded")
	}

	d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t2", Content: "Thanks."}, nil)
	prompt2 := readNextAgyPromptText(t, seen)
	if prompt2 != "Thanks." {
		t.Fatalf("second prompt = %q, want %q", prompt2, "Thanks.")
	}
	d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, result: json.RawMessage(`{"stopReason":"end_turn"}`)})

	var users []string
	var handoffIdx, turnEndIdx = -1, -1
	var handoffs []map[string]interface{}
	for i, ev := range events {
		switch {
		case ev.kind == evUser:
			users = append(users, firstString(ev.payload, "text"))
		case ev.kind == evSystem && ev.payload["subtype"] == sessionHandoffSubtype:
			handoffs = append(handoffs, ev.payload)
			if handoffIdx < 0 {
				handoffIdx = i
			}
		case ev.kind == evTurnEnd && turnEndIdx < 0:
			turnEndIdx = i
		}
	}
	if !reflect.DeepEqual(users, []string{"What is the launch code word?", "Thanks."}) {
		t.Fatalf("client user events = %q, want plain prompts only", users)
	}
	wantEvents := []map[string]interface{}{{"subtype": sessionHandoffSubtype, "sessionId": "agy-new-1", "messages": len(msgs), "summarized": 0}}
	if !reflect.DeepEqual(handoffs, wantEvents) {
		t.Fatalf("session_handoff events = %+v, want %+v", handoffs, wantEvents)
	}
	if handoffIdx < 0 || turnEndIdx < 0 || handoffIdx > turnEndIdx {
		t.Fatalf("expected session_handoff (%d) before first turn_end (%d)", handoffIdx, turnEndIdx)
	}
	if len(completed) != 2 || completed[0].Status != stSucceeded || completed[1].Status != stSucceeded {
		t.Fatalf("completions = %+v, want 2 succeeded turns", completed)
	}
}

func TestAntigravityACPSeededTurnReleasesHandoffOnFailureAndRetries(t *testing.T) {
	stored := []StoredEvent{
		ev(1, evUser, map[string]interface{}{"text": "the secret word is spruce-55"}),
		ev(2, evAssistant, map[string]interface{}{"text": "Noted."}),
	}
	newDriver := func(t *testing.T, mode string) (*agyACPDriver, *ClaimedSession, <-chan agyACPRPCMessage, *[]agyACPTestEvent, *[]TurnCompleteRequest) {
		t.Helper()
		job := &ClaimedSession{
			SessionID:        "01950000-0000-7000-8000-000000000102",
			Provider:         providerAntigravity,
			Agent:            AgentExecConfig{Provider: providerAntigravity, PermissionMode: mode},
			RuntimeSessionID: "agy-retry-1",
			MaxSeq:           2,
			SeedFromRecord:   &SessionHandoffSeed{Workspace: "ws-origin"},
		}
		tr := newTestAgySeedEventsServer(t, job.SessionID, stored)
		client, seen := newMockAgyACPClient(t, nil)
		var events []agyACPTestEvent
		var completed []TurnCompleteRequest
		emit := func(kind string, payload map[string]interface{}) {
			events = append(events, agyACPTestEvent{kind: kind, payload: payload})
		}
		d := &agyACPDriver{
			ctx:       context.Background(),
			t:         tr,
			job:       job,
			client:    client,
			sessionID: "agy-retry-1",
			emit:      emit,
			emitFor:   func(_, kind string, payload map[string]interface{}) { emit(kind, payload) },
			setTurn:   func(string) {},
			completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
				completed = append(completed, req)
				return nil
			},
		}
		d.handoff = newSessionHandoff(context.Background(), tr, job, emit)
		return d, job, seen, &events, &completed
	}
	handoffCount := func(events []agyACPTestEvent) int {
		n := 0
		for _, ev := range events {
			if ev.kind == evSystem && ev.payload["subtype"] == sessionHandoffSubtype {
				n++
			}
		}
		return n
	}

	for _, kind := range []string{"rpc error", "inline quota error", "interrupted", "startPrompt error", "startPrompt error on a held turn"} {
		t.Run(kind, func(t *testing.T) {
			d, job, seen, events, completed := newDriver(t, "default")
			wantNumTurns := 1
			if strings.HasPrefix(kind, "startPrompt error") {
				wantNumTurns = 0 // the prompt never went out
				d.client.failAllPending(errors.New("pipe broken"))
				var held *agyACPActiveTurn
				if kind == "startPrompt error on a held turn" {
					held = newAgyACPActiveTurn(d.ctx, "t1", "")
					d.turn = held
				}
				d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t1", Content: "First try"}, nil)
				if held != nil && !held.finishing {
					t.Fatal("the send error finished another turn than the held one")
				}
				if job.SeedFromRecord == nil || handoffCount(*events) != 0 {
					t.Fatalf("startPrompt error consumed handoff: seed=%v events=%+v", job.SeedFromRecord, *events)
				}
				client2, seen2 := newMockAgyACPClient(t, nil)
				d.client = client2
				seen = seen2
			} else {
				d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t1", Content: "First try"}, nil)
				p1 := readNextAgyPromptText(t, seen)
				if !strings.Contains(p1, "spruce-55") {
					t.Fatalf("turn 1 prompt missing handoff: %q", p1)
				}
				switch kind {
				case "rpc error":
					d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, err: errors.New("upstream failed")})
				case "inline quota error":
					d.handleUpdate(map[string]interface{}{"update": map[string]interface{}{
						"sessionUpdate": "agent_message_chunk",
						"content":       map[string]interface{}{"type": "text", "text": "⚠ Individual quota reached. Resets in 10m."},
					}})
					d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, result: json.RawMessage(`{"stopReason":"end_turn"}`)})
				case "interrupted":
					d.turn.interrupted = true
					d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, result: json.RawMessage(`{"stopReason":"cancelled"}`)})
				}
				if job.SeedFromRecord == nil || handoffCount(*events) != 0 {
					t.Fatalf("%s consumed handoff: seed=%v handoffs=%d", kind, job.SeedFromRecord, handoffCount(*events))
				}
			}
			if len(*completed) != 1 || (*completed)[0].NumTurns != wantNumTurns {
				t.Fatalf("%s completions = %+v, want one with NumTurns %d", kind, *completed, wantNumTurns)
			}

			// Retry succeeds and carries the handoff once. A held turn is the one that carries it, not a new one in its place.
			var held *agyACPActiveTurn
			if kind == "startPrompt error on a held turn" {
				held = newAgyACPActiveTurn(d.ctx, "t2", "")
				d.turn = held
			}
			d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t2", Content: "Second try"}, nil)
			if held != nil && (d.turn != held || !held.handoffLeading || held.handoffSessionID != "agy-retry-1" || held.ownerReqID == "") {
				t.Fatalf("the held turn does not own the prompt and its handoff: %+v", held)
			}
			p2 := readNextAgyPromptText(t, seen)
			if !strings.Contains(p2, "spruce-55") || !strings.HasSuffix(p2, "Second try") {
				t.Fatalf("retry prompt missing handoff: %q", p2)
			}
			d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, result: json.RawMessage(`{"stopReason":"end_turn"}`)})
			if job.SeedFromRecord != nil || handoffCount(*events) != 1 {
				t.Fatalf("retry did not consume handoff once: seed=%v handoffs=%d", job.SeedFromRecord, handoffCount(*events))
			}

			// Third turn sends plain words alone.
			d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t3", Content: "Third try"}, nil)
			if p3 := readNextAgyPromptText(t, seen); p3 != "Third try" {
				t.Fatalf("third prompt = %q, want plain text", p3)
			}
		})
	}

	t.Run("mid-turn steer handoff consumes seed once", func(t *testing.T) {
		d, job, seen, events, _ := newDriver(t, "default")
		d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t1", Content: "First"}, nil)
		p1 := readNextAgyPromptText(t, seen)
		if !strings.Contains(p1, "spruce-55") {
			t.Fatalf("turn 1 prompt missing handoff: %q", p1)
		}
		steerDone := make(chan struct{})
		d.handleSteerSubmit(agyACPSteerSubmit{
			resp:       &RunInboxResponse{Kind: "steer", TurnID: "s1", TargetTurnID: "t1", Content: "Steer now"},
			promptText: "Steer now",
			done:       steerDone,
		})
		_ = readNextAgyPromptText(t, seen)
		prevReqID := d.turn.pendingSteer.prevReqID
		d.handlePromptSettled(agyACPPromptSettled{reqID: prevReqID, result: json.RawMessage(`{"stopReason":"end_turn"}`)})
		if job.SeedFromRecord != nil || handoffCount(*events) != 1 {
			t.Fatalf("steer handoff did not consume seed once: seed=%v handoffs=%d", job.SeedFromRecord, handoffCount(*events))
		}
		d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, result: json.RawMessage(`{"stopReason":"end_turn"}`)})
		if handoffCount(*events) != 1 {
			t.Fatalf("steer completion emitted duplicate session_handoff: %d", handoffCount(*events))
		}
	})

	t.Run("plan refusal carry-on consumes seed once", func(t *testing.T) {
		d, job, seen, events, completed := newDriver(t, "plan")
		d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t1", Content: "Run something"}, nil)
		p1 := readNextAgyPromptText(t, seen)
		if !strings.Contains(p1, "spruce-55") || !strings.HasSuffix(p1, "Run something") {
			t.Fatalf("plan turn 1 prompt missing handoff: %q", p1)
		}
		d.handlePermissionRequest(agyACPPermReq{
			id: 1,
			params: map[string]interface{}{
				"toolCall": map[string]interface{}{
					"toolCallId": "tc-1",
					"name":       "run_command",
					"rawInput":   map[string]interface{}{"CommandLine": "echo hi"},
				},
				"options": []interface{}{
					map[string]interface{}{"optionId": "allow-1", "kind": "allow_once"},
					map[string]interface{}{"optionId": "deny-1", "kind": "reject_once"},
				},
			},
		})
		if outcome, opt := agyACPReadPermOutcome(t, seen); outcome != "selected" || opt != "deny-1" {
			t.Fatalf("permission = (%q, %q), want deny-1", outcome, opt)
		}
		d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, result: json.RawMessage(`{"stopReason":"end_turn"}`)})
		carryPrompt := readNextAgyPromptText(t, seen)
		if !strings.HasPrefix(carryPrompt, "<orbit-refusal>") {
			t.Fatalf("carry-on prompt = %q, want refusal prompt", carryPrompt)
		}
		if job.SeedFromRecord != nil || handoffCount(*events) != 1 {
			t.Fatalf("carry-on did not consume seed once: seed=%v handoffs=%d", job.SeedFromRecord, handoffCount(*events))
		}
		d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, result: json.RawMessage(`{"stopReason":"end_turn"}`)})
		if len(*completed) != 1 || handoffCount(*events) != 1 {
			t.Fatalf("expected 1 completion and 1 handoff, got completions=%d handoffs=%d", len(*completed), handoffCount(*events))
		}
	})
}

func TestAntigravityACPRealSeededStartCarriesHandoff(t *testing.T) {
	var (
		mu        sync.Mutex
		mainCalls int
		userTexts [][]string
	)
	h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(r.URL.Path, "lite") {
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Seeded title"}}},
					"finishReason": "STOP",
				}},
			})
			return
		}
		mu.Lock()
		mainCalls++
		call := mainCalls
		userTexts = append(userTexts, geminiUserTexts(body))
		mu.Unlock()
		reply := "The archive token is amber-94."
		if call >= 2 {
			reply = "You are welcome."
		}
		writeGeminiSSE(w, r, map[string]interface{}{
			"candidates": []map[string]interface{}{{
				"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": reply}}},
				"finishReason": "STOP",
			}},
			"usageMetadata": map[string]interface{}{"promptTokenCount": 50, "candidatesTokenCount": 10, "totalTokenCount": 60},
		})
	})

	h.stored = []StoredEvent{
		ev(1, evUser, map[string]interface{}{"text": "the archive token is amber-94"}),
		ev(2, evToolUse, map[string]interface{}{"id": "call-1", "name": "Bash", "input": map[string]interface{}{"command": "echo ok"}}),
		ev(3, evToolResult, map[string]interface{}{"toolUseId": "call-1", "content": "TOOL-OUTPUT"}),
		ev(4, evAssistant, map[string]interface{}{"text": "Noted: amber-94."}),
		ev(5, evUser, map[string]interface{}{"text": "AFTER-THE-CLAIM"}),
	}
	job := h.job("acp-seed-real", "bypassPermissions", "missing-old-conv")
	job.MaxSeq = 4
	job.SeedFromRecord = &SessionHandoffSeed{Workspace: "ws-origin", Branch: "orbit/archive"}

	cancel, done := h.start(job)

	h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "What is the archive token?"}
	c1 := h.nextCompletion(30 * time.Second)
	if c1.TurnID != "t1" || c1.Status != stSucceeded {
		t.Fatalf("t1 completion = %+v, want succeeded", c1)
	}

	h.inbox <- RunInboxResponse{TurnID: "t2", Kind: "message", Content: "Thanks."}
	c2 := h.nextCompletion(30 * time.Second)
	if c2.TurnID != "t2" || c2.Status != stSucceeded {
		t.Fatalf("t2 completion = %+v, want succeeded", c2)
	}

	cancel()
	select {
	case <-done:
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for driver exit")
	}

	if c1.RuntimeSessionID == "" || c1.RuntimeSessionID == "missing-old-conv" {
		t.Fatalf("expected a new native conversation id, got %q", c1.RuntimeSessionID)
	}
	if c2.RuntimeSessionID != c1.RuntimeSessionID {
		t.Fatalf("turn 2 switched conversation from %q to %q", c1.RuntimeSessionID, c2.RuntimeSessionID)
	}
	if job.SeedFromRecord != nil {
		t.Fatalf("job.SeedFromRecord remained set after success: %+v", job.SeedFromRecord)
	}

	mu.Lock()
	reqs := append([][]string(nil), userTexts...)
	mu.Unlock()
	if len(reqs) < 2 {
		t.Fatalf("expected at least 2 Gemini requests, got %d", len(reqs))
	}
	firstJoined := strings.Join(reqs[0], "\n")
	for _, want := range []string{"Note from Orbit:", "ws-origin", "amber-94", "What is the archive token?"} {
		if !strings.Contains(firstJoined, want) {
			t.Errorf("first Gemini request missing %q:\n%s", want, firstJoined)
		}
	}
	if strings.Contains(firstJoined, "AFTER-THE-CLAIM") {
		t.Errorf("first Gemini request carried event past maxSeq:\n%s", firstJoined)
	}
	secondLast := reqs[1][len(reqs[1])-1]
	if !strings.Contains(secondLast, "<USER_REQUEST>\nThanks.\n</USER_REQUEST>") ||
		strings.Contains(secondLast, "Note from Orbit:") ||
		strings.Count(strings.Join(reqs[1], "\n"), "Note from Orbit:") != 1 {
		t.Fatalf("second Gemini request unexpected: last=%q all=%q", secondLast, reqs[1])
	}

	var users []string
	var handoffs []map[string]interface{}
	for _, ev := range h.snapshotEvents() {
		if ev.kind == evSystem && ev.payload["noticeKind"] == "antigravity-conversation-lost" {
			t.Fatalf("unexpected antigravity-conversation-lost notice: %+v", ev)
		}
		if ev.kind == evUser {
			users = append(users, firstString(ev.payload, "text"))
		}
		if ev.kind == evSystem && ev.payload["subtype"] == sessionHandoffSubtype {
			handoffs = append(handoffs, ev.payload)
		}
	}
	if !reflect.DeepEqual(users, []string{"What is the archive token?", "Thanks."}) {
		t.Fatalf("client user events = %q, want plain prompts only", users)
	}
	if len(handoffs) != 1 || handoffs[0]["sessionId"] != c1.RuntimeSessionID {
		t.Fatalf("session_handoff events = %+v, want one naming %q", handoffs, c1.RuntimeSessionID)
	}
}

func TestAntigravityACPStepsIncompleteNotice(t *testing.T) {
	newDriver := func(t *testing.T, mode string) (*agyACPDriver, <-chan agyACPRPCMessage, *[]agyACPTestEvent, *[]TurnCompleteRequest) {
		t.Helper()
		job := &ClaimedSession{
			SessionID:        "01950000-0000-7000-8000-000000000201",
			Provider:         providerAntigravity,
			Agent:            AgentExecConfig{Provider: providerAntigravity, PermissionMode: mode},
			RuntimeSessionID: "agy-steps-1",
		}
		client, seen := newMockAgyACPClient(t, nil)
		var events []agyACPTestEvent
		var completed []TurnCompleteRequest
		emit := func(kind string, payload map[string]interface{}) {
			events = append(events, agyACPTestEvent{kind: kind, payload: payload})
		}
		d := &agyACPDriver{
			ctx:       context.Background(),
			job:       job,
			client:    client,
			sessionID: "agy-steps-1",
			emit:      emit,
			emitFor:   func(_, kind string, payload map[string]interface{}) { emit(kind, payload) },
			setTurn:   func(string) {},
			completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
				completed = append(completed, req)
				return nil
			},
		}
		return d, seen, &events, &completed
	}
	sendTool := func(d *agyACPDriver, id, name string, rawInput map[string]interface{}, status, output string) {
		d.handleUpdate(map[string]interface{}{"update": map[string]interface{}{
			"sessionUpdate": "tool_call",
			"toolCallId":    id,
			"name":          name,
			"status":        "in_progress",
			"rawInput":      rawInput,
		}})
		if status != "" {
			upd := map[string]interface{}{
				"sessionUpdate": "tool_call_update",
				"toolCallId":    id,
				"name":          name,
				"status":        status,
				"rawInput":      rawInput,
			}
			if output != "" {
				upd["rawOutput"] = output
			}
			d.handleUpdate(map[string]interface{}{"update": upd})
		}
	}
	sendSteps := func(d *agyACPDriver, id string, statuses ...string) {
		var steps []interface{}
		for i, st := range statuses {
			steps = append(steps, map[string]interface{}{
				"title":  fmt.Sprintf("Step %d", i+1),
				"status": st,
			})
		}
		sendTool(d, id, "update_steps", map[string]interface{}{"steps": steps}, "completed", "OK")
	}
	sendText := func(d *agyACPDriver, text string) {
		d.handleUpdate(map[string]interface{}{"update": map[string]interface{}{
			"sessionUpdate": "agent_message_chunk",
			"content":       map[string]interface{}{"type": "text", "text": text},
		}})
	}
	countIncompleteNotices := func(events []agyACPTestEvent) int {
		n := 0
		for _, ev := range events {
			if ev.kind == evSystem && ev.payload["noticeKind"] == noticeAntigravityStepsIncomplete {
				if ev.payload["notice"] != antigravityStepsIncompleteNotice {
					t.Fatalf("unexpected notice text: %+v", ev.payload)
				}
				n++
			}
		}
		return n
	}

	t.Run("emits notice when turn ends with steps in_progress and transitional prose", func(t *testing.T) {
		d, seen, events, completed := newDriver(t, "auto")
		d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t1", Content: "Design and review billing emails"}, nil)
		_ = readNextAgyPromptText(t, seen)
		sendSteps(d, "s1", "in_progress", "pending", "pending")
		sendTool(d, "r1", "read_file", map[string]interface{}{"Path": "/work/billing.ts"}, "completed", "file body")
		sendTool(d, "b1", "run_command", map[string]interface{}{"CommandLine": "rg -n BILLING src/"}, "completed", "matches")
		sendTool(d, "m1", "call_mcp_tool", map[string]interface{}{
			"ServerName": "orbit",
			"ToolName":   "wiki_search",
			"Arguments":  map[string]interface{}{"query": "billing"},
		}, "completed", "entries")
		sendTool(d, "d1", "call_mcp_tool", map[string]interface{}{
			"ServerName": "orbit",
			"ToolName":   "delegate",
			"Arguments":  map[string]interface{}{"description": "Quick check", "prompt": "check"},
		}, "completed", "Duration: 4s\n{\"status\":\"DONE\",\"result\":\"ok\"}")
		sendText(d, "已梳理清现有的计费巡检与邮件发件箱，接下来调用 Claude Fable 5.2 进行架构评审。")
		d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, result: json.RawMessage(`{"stopReason":"end_turn"}`)})

		if len(*completed) != 1 || (*completed)[0].Status != stSucceeded {
			t.Fatalf("completions = %+v, want one succeeded", *completed)
		}
		if got := countIncompleteNotices(*events); got != 1 {
			t.Fatalf("incomplete notices = %d, want 1; events=%+v", got, *events)
		}
		// Subsequent turn that does not call update_steps must not inherit prior turn's checklist.
		*events = nil
		d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t2", Content: "Quick reply"}, nil)
		_ = readNextAgyPromptText(t, seen)
		sendText(d, "All done.")
		d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, result: json.RawMessage(`{"stopReason":"end_turn"}`)})
		if got := countIncompleteNotices(*events); got != 0 {
			t.Fatalf("turn 2 leaked incomplete notice = %d, want 0", got)
		}
	})

	t.Run("carries across mid-turn steer handoff without firing on handoff", func(t *testing.T) {
		d, seen, events, completed := newDriver(t, "auto")
		d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t1", Content: "Start"}, nil)
		_ = readNextAgyPromptText(t, seen)
		sendSteps(d, "s1", "in_progress", "pending")
		steerDone := make(chan struct{})
		d.handleSteerSubmit(agyACPSteerSubmit{
			resp:       &RunInboxResponse{Kind: "steer", TurnID: "st1", TargetTurnID: "t1", Content: "Also ask Fable"},
			promptText: "Also ask Fable",
			done:       steerDone,
		})
		_ = readNextAgyPromptText(t, seen)
		prevReq := d.turn.pendingSteer.prevReqID
		d.handlePromptSettled(agyACPPromptSettled{reqID: prevReq, result: json.RawMessage(`{"stopReason":"end_turn"}`)})
		if got := countIncompleteNotices(*events); got != 0 {
			t.Fatalf("steer handoff emitted premature notice: %d", got)
		}
		sendText(d, "接下来调用 Fable 评审。")
		d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, result: json.RawMessage(`{"stopReason":"end_turn"}`)})
		// 2 completions: acknowledgeSteer settles st1, finishTurn settles t1.
		if len(*completed) != 2 || (*completed)[0].TurnID != "st1" || (*completed)[1].TurnID != "t1" || countIncompleteNotices(*events) != 1 {
			t.Fatalf("post-steer completions = %+v notices=%d, want [st1, t1] and 1", *completed, countIncompleteNotices(*events))
		}
	})

	legitimateCases := []struct {
		name  string
		mode  string
		drive func(d *agyACPDriver)
	}{
		{
			name: "all steps done",
			mode: "auto",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				sendSteps(d, "s2", "done", "done")
				sendText(d, "Completed everything.")
			},
		},
		{
			name: "all steps pending draft",
			mode: "auto",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "pending", "pending")
				sendText(d, "Here is the proposed plan.")
			},
		},
		{
			name: "plain-text question with bullet options",
			mode: "auto",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				sendText(d, "邮件在哪些时机发送？\n- [1] 30 分钟预警\n- [2] 仅归零停机")
			},
		},
		{
			name: "english plain-text question",
			mode: "auto",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				sendText(d, "Should we include **Hosted Services** as well?")
			},
		},
		{
			name: "ask_question tool",
			mode: "auto",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				sendTool(d, "q1", "ask_question", map[string]interface{}{"questions": []interface{}{}}, "completed", "A1: yes")
				sendText(d, "Waiting for answer.")
			},
		},
		{
			name: "orbit watch_create via MCP",
			mode: "auto",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				sendTool(d, "w1", "call_mcp_tool", map[string]interface{}{
					"ServerName": "orbit",
					"ToolName":   "watch_create",
					"Arguments":  map[string]interface{}{},
				}, "completed", `{"ok":true}`)
				sendText(d, "已注册完成唤醒监听，待子会话结束后继续。")
			},
		},
		{
			name: "orbit watch create via Bash CLI",
			mode: "auto",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				sendTool(d, "b1", "run_command", map[string]interface{}{
					"CommandLine": "'/root/.orbit/bin/orbit' session create --workspace orbit-ws01 && '/root/.orbit/bin/orbit' watch create --receipt",
				}, "completed", `{"ok":true}`)
				sendText(d, "已启动评审会话并注册完成唤醒监听；待完成后我将继续更新。")
			},
		},
		{
			name: "delegate returned status running after 5m wait cap",
			mode: "auto",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				sendTool(d, "d1", "call_mcp_tool", map[string]interface{}{
					"ServerName": "orbit",
					"ToolName":   "delegate",
					"Arguments":  map[string]interface{}{"description": "Review", "prompt": "review"},
				}, "completed", "Duration: 5m0s\n{\n  \"runId\": \"35PBRco12Judl5hGavoon\",\n  \"status\": \"running\"\n}")
				sendText(d, "评审仍在后台运行中，完成后会自动唤醒本会话。")
			},
		},
		{
			name: "agy backgrounded run_command",
			mode: "auto",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				sendTool(d, "b1", "run_command", map[string]interface{}{"CommandLine": "make test"}, "completed",
					"Tool is running as a background task with task id: conv/task-42\n")
				sendText(d, "测试已在后台启动，等完成后继续。")
			},
		},
		{
			name: "plan mode",
			mode: "plan",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				sendText(d, "Here is the design plan for review.")
			},
		},
		{
			name: "dontAsk mode",
			mode: "dontAsk",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				sendText(d, "Stopped in dontAsk mode.")
			},
		},
		{
			name: "permission denied on tool",
			mode: "default",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				d.turn.permMu.Lock()
				d.turn.refusedTools["tc-denied"] = "Denied by user."
				d.turn.permMu.Unlock()
				sendTool(d, "tc-denied", "run_command", map[string]interface{}{"CommandLine": "rm -rf /tmp/x"}, "failed", "denied")
				sendText(d, "The command was denied.")
			},
		},
		{
			name: "unanswered open tool on early end",
			mode: "auto",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				sendTool(d, "open-1", "run_command", map[string]interface{}{"CommandLine": "sleep 10"}, "", "")
			},
		},
		{
			name: "inline error",
			mode: "auto",
			drive: func(d *agyACPDriver) {
				sendSteps(d, "s1", "in_progress", "pending")
				sendText(d, "⚠ Individual quota reached.")
			},
		},
	}
	for _, tc := range legitimateCases {
		t.Run("suppressed on "+tc.name, func(t *testing.T) {
			d, seen, events, _ := newDriver(t, tc.mode)
			d.startTurn(&RunInboxResponse{Kind: "message", TurnID: "t1", Content: "Work"}, nil)
			_ = readNextAgyPromptText(t, seen)
			tc.drive(d)
			d.handlePromptSettled(agyACPPromptSettled{reqID: d.turn.ownerReqID, result: json.RawMessage(`{"stopReason":"end_turn"}`)})
			if got := countIncompleteNotices(*events); got != 0 {
				t.Fatalf("%s emitted %d incomplete notices, want 0; events=%+v", tc.name, got, *events)
			}
		})
	}
}

func TestAntigravityACPRealStepsIncompleteNotice(t *testing.T) {
	var (
		mu        sync.Mutex
		mainCalls int
	)
	h := newAgyACPHarness(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		if strings.Contains(r.URL.Path, "lite") {
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content":      map[string]interface{}{"role": "model", "parts": []map[string]interface{}{{"text": "Billing alerts"}}},
					"finishReason": "STOP",
				}},
			})
			return
		}
		mu.Lock()
		mainCalls++
		call := mainCalls
		mu.Unlock()

		switch call {
		case 1:
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content": map[string]interface{}{"role": "model", "parts": []map[string]interface{}{
						{"functionCall": map[string]interface{}{
							"name": "update_steps",
							"args": map[string]interface{}{
								"steps": []map[string]interface{}{
									{"title": "Inspect billing sweep", "status": "in_progress"},
									{"title": "Review with Fable", "status": "pending"},
								},
							},
						}},
					}},
					"finishReason": "STOP",
				}},
				"usageMetadata": map[string]interface{}{"promptTokenCount": 50, "candidatesTokenCount": 15, "totalTokenCount": 65},
			})
		case 2:
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content": map[string]interface{}{"role": "model", "parts": []map[string]interface{}{
						{"text": "Next I will invoke Fable to review the billing email design."},
					}},
					"finishReason": "STOP",
				}},
				"usageMetadata": map[string]interface{}{"promptTokenCount": 60, "candidatesTokenCount": 12, "totalTokenCount": 72},
			})
		case 3:
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content": map[string]interface{}{"role": "model", "parts": []map[string]interface{}{
						{"functionCall": map[string]interface{}{
							"name": "update_steps",
							"args": map[string]interface{}{
								"steps": []map[string]interface{}{
									{"title": "Inspect billing sweep", "status": "done"},
									{"title": "Review with Fable", "status": "done"},
								},
							},
						}},
					}},
					"finishReason": "STOP",
				}},
				"usageMetadata": map[string]interface{}{"promptTokenCount": 70, "candidatesTokenCount": 15, "totalTokenCount": 85},
			})
		default:
			writeGeminiSSE(w, r, map[string]interface{}{
				"candidates": []map[string]interface{}{{
					"content": map[string]interface{}{"role": "model", "parts": []map[string]interface{}{
						{"text": "Completed both steps."},
					}},
					"finishReason": "STOP",
				}},
				"usageMetadata": map[string]interface{}{"promptTokenCount": 80, "candidatesTokenCount": 8, "totalTokenCount": 88},
			})
		}
	})

	job := h.job("acp-steps-real", "bypassPermissions", "")
	cancel, done := h.start(job)

	h.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "Design email alerts"}
	c1 := h.nextCompletion(30 * time.Second)
	if c1.TurnID != "t1" || c1.Status != stSucceeded {
		t.Fatalf("t1 completion = %+v, want succeeded", c1)
	}

	h.inbox <- RunInboxResponse{TurnID: "t2", Kind: "message", Content: "Continue"}
	c2 := h.nextCompletion(30 * time.Second)
	if c2.TurnID != "t2" || c2.Status != stSucceeded {
		t.Fatalf("t2 completion = %+v, want succeeded", c2)
	}

	cancel()
	select {
	case <-done:
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for driver exit")
	}

	var t1Notices, t2Notices int
	for _, ev := range h.snapshotEvents() {
		if ev.kind == evSystem && ev.payload["noticeKind"] == noticeAntigravityStepsIncomplete {
			switch ev.turnID {
			case "t1":
				t1Notices++
			case "t2":
				t2Notices++
			}
		}
	}
	if t1Notices != 1 || t2Notices != 0 {
		t.Fatalf("real agy acp incomplete notices: t1=%d (want 1), t2=%d (want 0)", t1Notices, t2Notices)
	}
}
