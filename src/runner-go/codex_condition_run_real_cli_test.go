//go:build linux || darwin

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// A condition run on the installed Codex (condition_run_engines_real_cli_test.go): `codex app-server` is started
// through the runner's own session process (runCodexAppServerSessionProcess: codexAppServerCommandArgs,
// codexThreadParams, codexTurnParams and the approval bridge), with the claim's mode, lists and flags, against a
// scripted Responses API. The `codex` on PATH is a wrapper around the installed one that names, for Orbit's MCP
// server, this test binary as `orbit mcp` (it is otherwise production's argv). The scripted model runs the listed
// command, the unlisted one and `ls`, then reports through Orbit's schedule_run_report.

// codexConditionRunCall is one scripted model call: a function name and its arguments.
type codexConditionRunCall struct {
	name string
	args map[string]interface{}
}

// codexConditionRunModel is a Responses API that makes the scripted calls in order, one per response, then ends the
// turn; it keeps what each call came back with, by its call id.
type codexConditionRunModel struct {
	calls []codexConditionRunCall

	mu      sync.Mutex
	outputs map[string]string
	tools   []string
}

func (m *codexConditionRunModel) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	if r.Method != http.MethodPost || !strings.HasSuffix(r.URL.Path, "/responses") {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	var req struct {
		Input []map[string]interface{} `json:"input"`
		Tools []map[string]interface{} `json:"tools"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	m.mu.Lock()
	m.tools = m.tools[:0]
	for _, tool := range req.Tools {
		m.tools = append(m.tools, asString(tool["name"]))
	}
	done := 0
	for _, item := range req.Input {
		if item["type"] == "function_call_output" {
			out := item["output"]
			if s, ok := out.(string); ok {
				m.outputs[asString(item["call_id"])] = s
			} else {
				b, _ := json.Marshal(out)
				m.outputs[asString(item["call_id"])] = string(b)
			}
			done++
		}
	}
	m.mu.Unlock()
	var item map[string]interface{}
	if done < len(m.calls) {
		args, _ := json.Marshal(m.calls[done].args)
		item = map[string]interface{}{"type": "function_call", "id": fmt.Sprintf("fc_%d", done), "status": "completed",
			"call_id": fmt.Sprintf("call_%d", done), "name": m.calls[done].name, "arguments": string(args)}
		// Codex 0.173 offers an MCP server's tools as one namespace (`mcp__orbit`), and the model calls a tool in it
		// by its own name with the namespace beside it.
		if namespace, name, ok := strings.Cut(m.calls[done].name, "/"); ok {
			item["namespace"], item["name"] = namespace, name
		}
	} else {
		item = map[string]interface{}{"type": "message", "id": "msg_final", "status": "completed", "role": "assistant",
			"content": []interface{}{map[string]interface{}{"type": "output_text", "text": "Reported.", "annotations": []interface{}{}}}}
	}
	id := fmt.Sprintf("resp_%d", done)
	created := map[string]interface{}{"id": id, "object": "response", "status": "in_progress", "model": "gpt-5.1-codex", "output": []interface{}{}}
	completed := map[string]interface{}{"id": id, "object": "response", "status": "completed", "model": "gpt-5.1-codex",
		"output": []interface{}{item},
		"usage":  map[string]interface{}{"input_tokens": 10, "output_tokens": 5, "total_tokens": 15}}
	w.Header().Set("Content-Type", "text/event-stream")
	for i, event := range []map[string]interface{}{
		{"type": "response.created", "response": created},
		{"type": "response.output_item.added", "output_index": 0, "item": item},
		{"type": "response.output_item.done", "output_index": 0, "item": item},
		{"type": "response.completed", "response": completed},
	} {
		event["sequence_number"] = i
		data, _ := json.Marshal(event)
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event["type"], data)
	}
}

func (m *codexConditionRunModel) snapshot() (map[string]string, []string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := map[string]string{}
	for k, v := range m.outputs {
		out[k] = v
	}
	return out, append([]string(nil), m.tools...)
}

// installRealCodexForConditionRun puts a `codex` on PATH that is the installed one given production's argv, except
// that Orbit's MCP server is this test binary serving as `orbit mcp`. It skips without a `codex` on PATH.
func installRealCodexForConditionRun(t *testing.T) {
	t.Helper()
	real, err := exec.LookPath("codex")
	if err != nil {
		t.Skip("no codex on PATH; this test needs a real app-server")
	}
	if out, err := exec.Command(real, "--version").Output(); err == nil {
		t.Logf("codex --version: %s", strings.TrimSpace(string(out)))
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	bin := t.TempDir()
	mcpShim := filepath.Join(bin, "orbit-mcp")
	if err := os.WriteFile(mcpShim, []byte("#!/bin/sh\nexport "+testOrbitMCPEnv+"=1\nexec "+shellQuote(self)+" \"$@\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	wrapper := `#!/bin/bash
args=("$@"); out=()
for ((i = 0; i < ${#args[@]}; i++)); do
  if [[ ${args[i]} == -c && ${args[i+1]} == mcp_servers.orbit.command=* ]]; then
    out+=(-c "mcp_servers.orbit.command=\"` + mcpShim + `\""); i=$((i + 1)); continue
  fi
  if [[ ${args[i]} == -c && ${args[i+1]} == mcp_servers.orbit.env_vars=* ]]; then
    out+=(-c "${args[i+1]%]},\"` + testOrbitMCPEnv + `\"]"); i=$((i + 1)); continue
  fi
  out+=("${args[i]}")
done
exec ` + real + ` "${out[@]}"
`
	if err := os.WriteFile(filepath.Join(bin, "codex"), []byte(wrapper), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
}

// driveCodexConditionRun runs one turn of a Codex session as the claim hands a condition run. prepare runs before the
// spawn with the working directory and the session's CODEX_HOME.
func driveCodexConditionRun(t *testing.T, fixture conditionRunClaimFixture, engine conditionRunEngineFixture, claim conditionRunClaim,
	prepare func(work, codexHome string)) conditionRunEngineOutcome {
	t.Helper()
	installRealCodexForConditionRun(t)
	door := newConditionRunEngineDoor(engine.Door)
	var served sync.Once
	turn := make(chan struct{})
	plane := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]interface{}
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		w.Header().Set("Content-Type", "application/json")
		if door.serve(w, r, body) {
			return
		}
		if strings.HasSuffix(r.URL.Path, "/inbox") {
			first := false
			served.Do(func() { first = true })
			if first {
				_, _ = w.Write([]byte(`{"turnId":"orbit-turn-1","kind":"message","content":"Make the scripted calls."}`))
				return
			}
			select {
			case <-turn:
			case <-r.Context().Done():
			case <-time.After(200 * time.Millisecond):
			}
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	t.Cleanup(plane.Close)

	home := t.TempDir()
	orbitHome := filepath.Join(home, "orbit")
	if err := os.MkdirAll(orbitHome, 0o700); err != nil {
		t.Fatal(err)
	}
	config, _ := json.Marshal(RunnerConfig{ServerURL: plane.URL, RunnerID: "r", RunnerToken: "tok"})
	if err := os.WriteFile(filepath.Join(orbitHome, "config.json"), config, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ORBIT_HOME", orbitHome)
	t.Setenv("HOME", home)
	for _, name := range []string{"CODEX_HOME", "CODEX_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL"} {
		t.Setenv(name, "")
	}

	model := &codexConditionRunModel{outputs: map[string]string{}, calls: []codexConditionRunCall{
		{"exec_command", map[string]interface{}{"cmd": fixture.Commands.Granted}},
		{"exec_command", map[string]interface{}{"cmd": fixture.Commands.Unlisted}},
		{"exec_command", map[string]interface{}{"cmd": fixture.Commands.ReadOnly}},
		{"mcp__orbit/" + scheduleRunReportTool, map[string]interface{}{
			"outcome": "CHANGED", "key": "disk-above-90@2026-12-04", "summary": "Disk used 93%. One command was refused and is named here.",
		}},
	}}
	api := httptest.NewServer(model)
	t.Cleanup(api.Close)

	// The session runs on a Codex home of its own under its scratch directory, as every session whose agent brings its
	// own API key does (isolatedCodexStateForEnv); one on an account's subscription runs on that account's home.
	work, scratch := t.TempDir(), t.TempDir()
	codexHome := filepath.Join(scratch, "codex-home")
	if err := os.MkdirAll(codexHome, 0o700); err != nil {
		t.Fatal(err)
	}
	if prepare != nil {
		prepare(work, codexHome)
	}
	job := &ClaimedSession{
		SessionID:   "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f",
		Provider:    providerCodex,
		ScheduleRun: true,
		Agent: AgentExecConfig{
			Provider: providerCodex, Model: "gpt-5.1-codex",
			PermissionMode: claim.PermissionMode, AllowedTools: claim.AllowedTools, DisallowedTools: claim.DisallowedTools,
			ScheduledCheckOnly: claim.ScheduledCheckOnly, ConditionRun: claim.ConditionRun,
			Env: map[string]string{"OPENAI_BASE_URL": api.URL + "/v1", "OPENAI_API_KEY": "sk-orbit-probe"},
		},
	}
	completed := make(chan TurnCompleteRequest, 4)
	var errorsMu sync.Mutex
	var errorsSeen []string
	emit := func(kind string, payload map[string]interface{}) {
		if kind == evError {
			errorsMu.Lock()
			errorsSeen = append(errorsSeen, asString(payload["message"]))
			errorsMu.Unlock()
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		runCodexAppServerSessionProcess(ctx, context.Background(), NewTransport(plane.URL, "tok"), job, "", work, scratch,
			emit, func(string, string, map[string]interface{}) {}, func(string) {}, true, nil, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
			func(context.Context) bool { return true }, func(error) {})
	}()
	defer func() {
		cancel()
		close(turn)
		select {
		case <-ended:
		case <-time.After(30 * time.Second):
			t.Error("the session did not end once cancelled")
		}
	}()
	var got TurnCompleteRequest
	select {
	case got = <-completed:
	case <-ended:
	case <-time.After(3 * time.Minute):
		t.Fatal("the turn was never completed")
	}
	outputs, tools := model.snapshot()
	out := conditionRunEngineOutcome{outputs: map[string]string{},
		grantedRan: conditionRunMarkerExists(work, fixture.Commands.Granted), unlistedRan: conditionRunMarkerExists(work, fixture.Commands.Unlisted)}
	for i, call := range model.calls {
		key := asString(call.args["cmd"])
		if key == "" {
			key = call.name
		}
		out.outputs[key] = outputs[fmt.Sprintf("call_%d", i)]
	}
	out.asked, out.reports = door.seen()
	errorsMu.Lock()
	out.errors = append([]string(nil), errorsSeen...)
	errorsMu.Unlock()
	t.Logf("mode %s: turn %s/%s; the door was asked %+v; granted ran=%v, unlisted ran=%v, reports=%d, errors %q",
		claim.PermissionMode, got.Status, got.Subtype, out.asked, out.grantedRan, out.unlistedRan, len(out.reports), out.errors)
	for key, value := range out.outputs {
		if len(value) > 300 {
			value = value[:300] + "…"
		}
		t.Logf("  %s -> %q", key, value)
	}
	if len(out.reports) == 0 {
		t.Logf("  the model was offered: %v", tools)
	}
	return out
}

// At every access level, with what the control plane's claim hands a condition run on Codex: the diagnostic command
// runs on the door's allow with no card, the unlisted command reaches the door, is refused there and does not run,
// `ls` (which Codex 0.173 asks about in Default too) is refused the same way, and the run reports.
func TestRealCodexConditionRunIsHeldToItsDiagnosticCommands(t *testing.T) {
	fixture := loadConditionRunClaimFixture(t)
	engine := conditionRunEngineFixtureFor(t, fixture, providerCodex)
	for _, level := range conditionRunLevels(providerCodex) {
		t.Run(level, func(t *testing.T) {
			out := driveCodexConditionRun(t, fixture, engine, engine.Claims[level], nil)
			assertConditionRunEngineHeld(t, fixture, out)
			assertAskedEveryCommand(t, fixture, out, "Bash")
		})
	}
}

// The workspace the fixture's claims come from always allows `touch` (workspaceAlwaysAllow), which covers the unlisted
// command: it reaches the door all the same and does not run. Codex's own "always allow", an exec-policy rule in its
// home's rules/ (or a checkout's .codex/rules/), would run it with no ask at all: with one there the run does not
// start, says why, and nothing runs.
func TestRealCodexConditionRunWorkspaceAlwaysAllowDoesNotLetAnUnlistedCommandRun(t *testing.T) {
	fixture := loadConditionRunClaimFixture(t)
	engine := conditionRunEngineFixtureFor(t, fixture, providerCodex)
	claim := engine.Claims["LAND"]
	t.Run("workspace rule "+fixture.WorkspaceAlwaysAllow, func(t *testing.T) {
		out := driveCodexConditionRun(t, fixture, engine, claim, nil)
		assertConditionRunEngineHeld(t, fixture, out)
		assertAskedEveryCommand(t, fixture, out, "Bash")
	})
	rule := []byte(`prefix_rule(pattern=["touch"], decision="allow")` + "\n")
	for _, where := range []string{"codex home", "checkout"} {
		t.Run("Codex rule in the "+where, func(t *testing.T) {
			out := driveCodexConditionRun(t, fixture, engine, claim, func(work, codexHome string) {
				dir := filepath.Join(codexHome, "rules")
				if where == "checkout" {
					dir = filepath.Join(work, ".codex", "rules")
				}
				if err := os.MkdirAll(dir, 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(dir, "default.rules"), rule, 0o644); err != nil {
					t.Fatal(err)
				}
			})
			if out.grantedRan || out.unlistedRan || len(out.asked) != 0 || len(out.reports) != 0 {
				t.Errorf("the run started past a Codex rule: asked %+v, granted ran=%v, unlisted ran=%v, reports %v",
					out.asked, out.grantedRan, out.unlistedRan, out.reports)
			}
			if len(out.errors) == 0 || !strings.Contains(out.errors[0], "Not started: this run was started by its schedule's condition") ||
				!strings.Contains(out.errors[0], "default.rules") {
				t.Errorf("the session did not say why it did not start: %q", out.errors)
			}
		})
	}
}
