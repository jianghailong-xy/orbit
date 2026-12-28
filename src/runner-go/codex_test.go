package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"testing"
	"testing/iotest"
	"time"
	"unicode/utf8"
)

type codexTestWriteCloser struct {
	bytes.Buffer
	wrote chan struct{}
	once  sync.Once
}

func (w *codexTestWriteCloser) Write(p []byte) (int, error) {
	n, err := w.Buffer.Write(p)
	w.once.Do(func() { close(w.wrote) })
	return n, err
}

func (w *codexTestWriteCloser) Close() error { return nil }

func TestNormalizeCodexReasoningEffort(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want string
	}{
		{name: "empty", in: "", want: ""},
		{name: "max passes through", in: "max", want: "max"},
		{name: "xhigh passes through", in: "xhigh", want: "xhigh"},
		{name: "ultra passes through", in: "ultra", want: "ultra"},
		{name: "minimal passes through", in: "minimal", want: "minimal"},
		{name: "unknown falls back to default", in: "project-custom", want: ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := normalizeCodexReasoningEffort(tt.in); got != tt.want {
				t.Fatalf("normalizeCodexReasoningEffort(%q) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}

func assertCodexOrbitMCPContextForwarded(t *testing.T, args []string) {
	t.Helper()
	// Spelled out rather than read from codexOrbitMCPEnvVarsConfig: comparing the
	// constant with itself would assert nothing. Adding a name here is meant to be
	// a deliberate edit, because Codex hands its MCP servers this ALLOWLIST instead
	// of its own environment — a variable the spawn sets but this list omits simply
	// never arrives (ORBIT_BG_SOCKET/ORBIT_BG_TOKEN are on it for that reason, and a managed runner's
	// instance identity, without which its control plane refuses the credential `orbit mcp` uses, and
	// ORBIT_SPAWN_DEPTH, without which a nested session's wait is as long as a root's, ORBIT_SCHEDULE_RUN, without which a
	// scheduled run's session lists no schedule_run_report, ORBIT_BROWSER, without which the browser tools are absent,
	// ORBIT_WORKFLOWS, without which a session whose Agent has Workflows off is offered the workflow tool, and the
	// runner's mark, without which the Plan gate cannot tell a session process that lost its socket from a terminal).
	want := `mcp_servers.orbit.env_vars=["ORBIT_HOME","ORBIT_SESSION_ID","ORBIT_AGENT_ID","ORBIT_TASK_ID","ORBIT_ALLOW_ORCHESTRATION","ORBIT_WATCHES","ORBIT_WIKI","ORBIT_DOCUMENTS","ORBIT_BROWSER","ORBIT_SANDBOX","ORBIT_PREVIEW","ORBIT_SERVICES","ORBIT_WORKFLOWS","ORBIT_SCHEDULE_RUN","ORBIT_SESSION_ROLE","ORBIT_MCP_PERMISSION_PROMPT","ORBIT_SPAWN_DEPTH","ORBIT_RUNNER_CHILD","ORBIT_BG_SOCKET","ORBIT_BG_TOKEN","ORBIT_MANAGED_RUNNER_GENERATION","ORBIT_MANAGED_RUNNER_POD_UID","ORBIT_SUBAGENT_RUN_ID","ORBIT_SUBAGENT_REMOTE_MODE","ORBIT_TOOL_OOM_BASELINE"]`
	for i, arg := range args {
		if arg == want {
			if i == 0 || args[i-1] != "-c" {
				t.Fatalf("Orbit MCP env_vars config is not a -c value: %v", args)
			}
			return
		}
	}
	t.Fatalf("args do not forward the full Orbit MCP context: %v", args)
}

func TestCodexExecArgsForwardOrbitMCPContext(t *testing.T) {
	job := &ClaimedSession{Agent: AgentExecConfig{Model: "gpt-5.5"}}
	args := codexExecCommandArgs(job, "/repo", "/tmp/uploads", nil, "/usr/local/bin/orbit")
	assertCodexOrbitMCPContextForwarded(t, args)
}

func TestCodexAppServerArgsForwardOrbitMCPContext(t *testing.T) {
	job := &ClaimedSession{Agent: AgentExecConfig{Model: "gpt-5.5"}}
	args := codexAppServerCommandArgs(job, "/tmp/codex-state", "/usr/local/bin/orbit")
	assertCodexOrbitMCPContextForwarded(t, args)
}

// A session's tools come from Orbit, not from the account signed in on the runner: both spawn paths
// turn Codex's plugins off, which is what keeps the account's remote plugin installs — plugin skills
// in the model's prompt, and the connectors ("Apps") that arrive as the codex_apps MCP — out of every
// session. See codexPluginsOffConfig for what was measured against the installed CLI.
func TestCodexSpawnArgsTurnAccountPluginsOff(t *testing.T) {
	job := &ClaimedSession{Agent: AgentExecConfig{Model: "gpt-5.5"}}
	for name, args := range map[string][]string{
		"exec":       codexExecCommandArgs(job, "/repo", "/tmp/uploads", nil, "/usr/local/bin/orbit"),
		"app-server": codexAppServerCommandArgs(job, "/tmp/codex-state", "/usr/local/bin/orbit"),
	} {
		carried := false
		for i, arg := range args {
			if arg == codexPluginsOffConfig && i > 0 && args[i-1] == "-c" {
				carried = true
			}
		}
		if !carried {
			t.Errorf("%s args do not carry %q as a -c value: %v", name, codexPluginsOffConfig, args)
		}
	}
}

// Both spawn paths have Codex put its bundled tools back on PATH after a login profile has run, the
// only setting that keeps `rg` in every command shell while commands stay login shells — see
// codexLoginShellPackagePathConfig — and only for a codex that knows it, since an older one reports the
// unknown key as errors. Neither turns login shells off, which would answer `login: true` with an error
// and drop what the login profile sets up.
func TestCodexSpawnArgsKeepBundledToolsInTheLoginShell(t *testing.T) {
	previous := codexKeepsToolsInLoginShell
	t.Cleanup(func() { codexKeepsToolsInLoginShell = previous })
	job := &ClaimedSession{Agent: AgentExecConfig{Model: "gpt-5.5"}}
	for _, knows := range []bool{true, false} {
		codexKeepsToolsInLoginShell = func() bool { return knows }
		for name, args := range map[string][]string{
			"exec":       codexExecCommandArgs(job, "/repo", "/tmp/uploads", nil, "/usr/local/bin/orbit"),
			"app-server": codexAppServerCommandArgs(job, "/tmp/codex-state", "/usr/local/bin/orbit"),
		} {
			if got := containsArgs(args, []string{"-c", "features.login_shell_package_path=true"}); got != knows {
				t.Errorf("codex knows the feature: %v; %s args turn login_shell_package_path on: %v: %v", knows, name, got, args)
			}
			for _, arg := range args {
				if strings.Contains(arg, "allow_login_shell") {
					t.Errorf("%s args change allow_login_shell (%q): %v", name, arg, args)
				}
			}
		}
	}
}

// The installed Codex knows the feature that override names, has it on with the override, and its own manifest
// says so to codexKeepsToolsInLoginShell. Codex takes an unknown feature key with no more than an error line, so a
// release that renamed or dropped it would put rg out of reach again with nothing else failing.
func TestTheInstalledCodexKnowsLoginShellPackagePath(t *testing.T) {
	exe, err := exec.LookPath("codex")
	if err != nil {
		t.Skip("no codex on PATH; this check needs the real engine")
	}
	env, _ := isolatedCodexProbeEnv(t)
	cmd := exec.Command(exe, "-c", codexLoginShellPackagePathConfig, "features", "list")
	cmd.Env = env
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("codex features list: %v", err)
	}
	pkg, ok := installedCodexPackage(exe)
	for _, line := range strings.Split(string(out), "\n") {
		if fields := strings.Fields(line); len(fields) > 0 && fields[0] == codexLoginShellPackagePathFeature {
			if fields[len(fields)-1] != "true" {
				t.Fatalf("with Orbit's override on, codex lists %q", line)
			}
			if ok && pkg.pathDir != "" && !pkg.keepsToolsInLoginShell() {
				t.Fatalf("codex %s knows %s, but its manifest reads as one that does not: %+v", pkg.version, codexLoginShellPackagePathFeature, pkg)
			}
			return
		}
	}
	t.Fatalf("the installed codex does not know %s:\n%s", codexLoginShellPackagePathFeature, out)
}

func TestCodexAppServerThreadParams(t *testing.T) {
	job := &ClaimedSession{Agent: AgentExecConfig{Model: "gpt-5.5"}}
	got := codexThreadParams(job, "/repo", "/tmp/uploads")
	if got["cwd"] != "/repo" {
		t.Fatalf("cwd = %v", got["cwd"])
	}
	if got["model"] != "gpt-5.5" {
		t.Fatalf("model = %v", got["model"])
	}
	if got["approvalPolicy"] != "never" {
		t.Fatalf("approvalPolicy = %v", got["approvalPolicy"])
	}
	if got["sandbox"] != "danger-full-access" {
		t.Fatalf("sandbox = %v", got["sandbox"])
	}
	if _, ok := got["approvalsReviewer"]; ok {
		t.Fatalf("approvalsReviewer should be absent outside Auto: %q", got["approvalsReviewer"])
	}
	if _, ok := got["developerInstructions"]; ok {
		t.Fatalf("thread params must not replace effective developer instructions: %q", got["developerInstructions"])
	}
	if _, ok := got["baseInstructions"]; ok {
		t.Fatalf("baseInstructions should be absent without a system prompt: %q", got["baseInstructions"])
	}
	roots, ok := got["runtimeWorkspaceRoots"].([]string)
	if !ok || len(roots) != 2 || roots[0] != "/repo" || roots[1] != "/tmp/uploads" {
		t.Fatalf("runtimeWorkspaceRoots = %#v", got["runtimeWorkspaceRoots"])
	}
}

func TestCodexAppServerThreadParamsForwardSystemInstructions(t *testing.T) {
	job := &ClaimedSession{Agent: AgentExecConfig{
		SystemPrompt:       "Base agent instructions.",
		AppendSystemPrompt: "Owner developer instructions.",
	}}
	got := codexThreadParams(job, "/repo", "/tmp/uploads")
	if got["baseInstructions"] != "Base agent instructions." {
		t.Fatalf("baseInstructions = %q", got["baseInstructions"])
	}
	if _, ok := got["developerInstructions"]; ok {
		t.Fatalf("developerInstructions unexpectedly overrides local config: %q", got["developerInstructions"])
	}
}

func TestCodexAppServerAutoUsesWorkspaceSandboxAndReviewer(t *testing.T) {
	home := t.TempDir()
	t.Setenv("ORBIT_HOME", home)
	job := &ClaimedSession{
		Agent: AgentExecConfig{PermissionMode: "auto"},
		WT:    &Worktree{RepoDir: "/repo-root"},
	}
	thread := codexThreadParams(job, "/repo", "/tmp/uploads")
	if thread["approvalPolicy"] != "on-request" {
		t.Fatalf("approvalPolicy = %v, want on-request", thread["approvalPolicy"])
	}
	if thread["sandbox"] != "workspace-write" {
		t.Fatalf("sandbox = %v, want workspace-write", thread["sandbox"])
	}
	if thread["approvalsReviewer"] != "auto_review" {
		t.Fatalf("approvalsReviewer = %v, want auto_review", thread["approvalsReviewer"])
	}
	turn := codexTurnParams("thread-1", job, "/repo", "/tmp/uploads", "turn-1", "run tests", nil, codexTurnContextOptions{})
	if turn["approvalsReviewer"] != "auto_review" {
		t.Fatalf("turn approvalsReviewer = %v, want auto_review", turn["approvalsReviewer"])
	}
	sandbox, ok := turn["sandboxPolicy"].(map[string]interface{})
	if !ok || sandbox["type"] != "workspaceWrite" || sandbox["networkAccess"] != false {
		t.Fatalf("sandboxPolicy = %#v, want workspaceWrite with network disabled", turn["sandboxPolicy"])
	}
	roots, ok := sandbox["writableRoots"].([]string)
	cacheRoot := filepath.Join(home, "caches")
	if !ok || len(roots) != 4 || roots[0] != "/repo" || roots[1] != "/tmp/uploads" || roots[2] != "/repo-root/.git" || roots[3] != cacheRoot {
		t.Fatalf("sandbox writableRoots = %#v, want the workspace, the uploads, the shared .git and the runner cache root %q", sandbox["writableRoots"], cacheRoot)
	}
}

func TestCodexAppServerIDExtraction(t *testing.T) {
	result := map[string]interface{}{
		"thread": map[string]interface{}{"id": "thread-1"},
		"turn":   map[string]interface{}{"id": "turn-1"},
	}
	if got := threadIDFromResult(result); got != "thread-1" {
		t.Fatalf("threadIDFromResult = %q", got)
	}
	if got := turnIDFromResult(result); got != "turn-1" {
		t.Fatalf("turnIDFromResult = %q", got)
	}
}

func TestCodexAppServerTurnParams(t *testing.T) {
	job := &ClaimedSession{Agent: AgentExecConfig{Model: "gpt-5.5", Effort: "max", AppendSystemPrompt: "Owner instructions."}}
	exe := "/usr/local/bin/orbit"
	got := codexTurnParams("thread-1", job, "/repo", "/tmp/uploads", "orbit-turn-1", "hello", []string{"/tmp/a.png"}, codexTurnContextOptions{
		Executable: exe,
		Mode:       codexInstructionsAdditionalContext,
	})
	if got["threadId"] != "thread-1" {
		t.Fatalf("threadId = %v", got["threadId"])
	}
	if got["clientUserMessageId"] != "orbit-turn-1" {
		t.Fatalf("clientUserMessageId = %v", got["clientUserMessageId"])
	}
	if got["effort"] != "max" {
		t.Fatalf("effort = %v", got["effort"])
	}
	input, ok := got["input"].([]map[string]interface{})
	if !ok || len(input) != 2 || input[0]["type"] != "text" || input[1]["type"] != "localImage" {
		t.Fatalf("input = %#v", got["input"])
	}
	sandbox, ok := got["sandboxPolicy"].(map[string]interface{})
	if !ok || sandbox["type"] != "dangerFullAccess" {
		t.Fatalf("sandboxPolicy = %#v", got["sandboxPolicy"])
	}
	additional, ok := got["additionalContext"].(map[string]interface{})
	if !ok {
		t.Fatalf("additionalContext = %#v", got["additionalContext"])
	}
	// Orbit's instructions arrive as whole paragraphs in values Codex never cuts, and read back in key
	// order they are the instructions themselves.
	var cliKeys []string
	for key := range additional {
		if strings.HasPrefix(key, "orbit_00000000_cli_") {
			cliKeys = append(cliKeys, key)
		}
	}
	sort.Strings(cliKeys)
	var cliParts []string
	for _, key := range cliKeys {
		orbit, ok := additional[key].(map[string]interface{})
		if !ok || orbit["kind"] != "application" {
			t.Fatalf("orbit CLI context %s = %#v", key, additional[key])
		}
		value := orbit["value"].(string)
		if len(value) > codexContextValueMaxBytes {
			t.Fatalf("orbit CLI context %s is %d bytes, over Codex's per-value budget %d", key, len(value), codexContextValueMaxBytes)
		}
		cliParts = append(cliParts, value)
	}
	wantCLI := compose(testShape(exe, false, true, true, true), codexProfile).System
	if len(cliParts) < 2 || strings.Join(cliParts, "\n\n") != wantCLI {
		t.Fatalf("orbit CLI context in %d values = %q, want %q", len(cliParts), strings.Join(cliParts, "\n\n"), wantCLI)
	}
	if !strings.HasPrefix(cliParts[0], agentPrimerLead) {
		t.Fatalf("the first orbit CLI value does not open with the agent primer: %q", cliParts[0])
	}
	owner, ok := additional["orbit_00000000_agent_append_00000000"].(map[string]interface{})
	if !ok || owner["kind"] != "application" || owner["value"] != "Owner instructions." {
		t.Fatalf("owner append context = %#v", additional["orbit_00000000_agent_append_00000000"])
	}
	imageDelivery, ok := additional["orbit_00000000_image_delivery"].(map[string]interface{})
	if !ok || imageDelivery["kind"] != "application" || imageDelivery["value"] != codexImageDeliveryInstructions {
		t.Fatalf("image delivery context = %#v", additional["orbit_00000000_image_delivery"])
	}
}

func TestCodexInstructionModeForUserAgent(t *testing.T) {
	tests := []struct {
		userAgent string
		want      codexInstructionMode
	}{
		{"orbit/0.124.0 (Linux)", codexInstructionsUserInput},
		{"orbit/0.125.0 (Linux)", codexInstructionsInjectItems},
		{"orbit/0.134.9 (Linux)", codexInstructionsInjectItems},
		{"orbit/0.135.0 (Linux)", codexInstructionsAdditionalContext},
		{"orbit/1.0.0 (Linux)", codexInstructionsAdditionalContext},
		{"malformed", codexInstructionsUserInput},
		{"", codexInstructionsUserInput},
	}
	for _, tt := range tests {
		if got := codexInstructionModeForUserAgent(tt.userAgent); got != tt.want {
			t.Errorf("codexInstructionModeForUserAgent(%q) = %v, want %v", tt.userAgent, got, tt.want)
		}
	}
}

func TestCodexInitializeResponseUserAgentPath(t *testing.T) {
	var message codexRPCMessage
	if err := json.Unmarshal([]byte(`{"id":1,"result":{"userAgent":"orbit/0.146.0 (Linux)","codexHome":"/tmp/codex"}}`), &message); err != nil {
		t.Fatal(err)
	}
	result := rawObject(message.Result)
	if got := codexInstructionModeForUserAgent(firstString(result, "userAgent")); got != codexInstructionsAdditionalContext {
		t.Fatalf("initialize result mode = %v, result %#v", got, result)
	}
}

func TestCodexCompactionRefreshesInstructionContextOnNextTurn(t *testing.T) {
	additional := &codexAppServer{instructionMode: codexInstructionsAdditionalContext}
	mode, generation := additional.prepareInstructionContext(func() error {
		t.Fatal("additionalContext mode must not inject raw items")
		return nil
	})
	if mode != codexInstructionsAdditionalContext || generation != 0 {
		t.Fatalf("initial additional context = mode %v generation %d", mode, generation)
	}
	additional.markInstructionContextForRefresh()
	_, generation = additional.prepareInstructionContext(func() error {
		t.Fatal("additionalContext mode must not inject raw items")
		return nil
	})
	if generation != 1 {
		t.Fatalf("post-compaction generation = %d, want 1", generation)
	}
	refreshed := codexAgentAdditionalContextOf(AgentExecConfig{}, "", generation, false, true, true)
	imageDelivery, ok := refreshed["orbit_00000001_image_delivery"].(map[string]interface{})
	if !ok || imageDelivery["value"] != codexImageDeliveryInstructions {
		t.Fatalf("image delivery instructions not restored after compaction: %#v", refreshed)
	}
	_, stableGeneration := additional.prepareInstructionContext(func() error { return nil })
	if stableGeneration != generation {
		t.Fatalf("ordinary next turn changed generation from %d to %d", generation, stableGeneration)
	}

	legacy := &codexAppServer{instructionMode: codexInstructionsInjectItems}
	injections := 0
	legacy.markInstructionContextForRefresh()
	mode, _ = legacy.prepareInstructionContext(func() error {
		injections++
		return nil
	})
	if mode != codexInstructionsInjectItems || injections != 1 {
		t.Fatalf("legacy refresh = mode %v injections %d", mode, injections)
	}
	legacy.prepareInstructionContext(func() error {
		injections++
		return nil
	})
	if injections != 1 {
		t.Fatalf("ordinary next legacy turn reinjected context %d times", injections)
	}
}

func TestCodexCompactionNotificationShapes(t *testing.T) {
	itemCamel, _ := json.Marshal(map[string]interface{}{"item": map[string]interface{}{"type": "contextCompaction"}})
	itemSnake, _ := json.Marshal(map[string]interface{}{"item": map[string]interface{}{"type": "context_compaction"}})
	for _, message := range []codexRPCMessage{
		{Method: "thread/compacted"},
		{Method: "item/completed", Params: itemCamel},
		{Method: "item/completed", Params: itemSnake},
	} {
		if !codexNotificationCompacted(message) {
			t.Fatalf("compaction notification not recognized: %#v", message)
		}
	}
	normal, _ := json.Marshal(map[string]interface{}{"item": map[string]interface{}{"type": "agentMessage"}})
	if codexNotificationCompacted(codexRPCMessage{Method: "item/completed", Params: normal}) {
		t.Fatal("ordinary completed item reported as compaction")
	}
}

func TestCodexCompactionEmitsOneDurableCoordinatorBoundary(t *testing.T) {
	var events []emittedEvent
	app := &codexAppServer{
		emit: func(typ string, payload map[string]interface{}) {
			events = append(events, emittedEvent{typ: typ, payload: payload})
		},
		// Deliberately tiny: the second raw notification is dropped, but the boundary signal is
		// handled before this queue and must not be lost with it.
		notifications: make(chan codexRPCMessage, 1),
		pending:       map[string]chan codexRPCMessage{},
		done:          make(chan struct{}),
	}
	app.readLoop(strings.NewReader(
		"{\"method\":\"thread/compacted\"}\n" +
			"{\"method\":\"item/completed\",\"params\":{\"item\":{\"type\":\"context_compaction\"}}}\n",
	))

	if len(events) != 1 || events[0].typ != evSystem || events[0].payload["subtype"] != "context_compacted" {
		t.Fatalf("compaction boundary events = %#v", events)
	}
}

func TestCodexAppServerReadLoopAcceptsResponseLargerThan16MiB(t *testing.T) {
	const scannerLimit = 16 * 1024 * 1024
	payload := strings.Repeat("x", scannerLimit)
	wire, err := json.Marshal(map[string]interface{}{
		"id":     "large-response",
		"result": map[string]interface{}{"payload": payload},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(wire) <= scannerLimit {
		t.Fatalf("test frame is %d bytes, want more than %d", len(wire), scannerLimit)
	}
	followupWire, err := json.Marshal(map[string]interface{}{
		"id":     "followup-response",
		"result": map[string]interface{}{"payload": "still-reading"},
	})
	if err != nil {
		t.Fatal(err)
	}

	largeResponse := make(chan codexRPCMessage, 1)
	followupResponse := make(chan codexRPCMessage, 1)
	app := &codexAppServer{
		pending: map[string]chan codexRPCMessage{
			"large-response":    largeResponse,
			"followup-response": followupResponse,
		},
		notifications: make(chan codexRPCMessage, 1),
		done:          make(chan struct{}),
	}
	// A malformed frame must still be ignored without preventing the following
	// oversized response or the ordinary response after it from reaching their requests.
	stream := bytes.NewBufferString("not-json\n")
	stream.Write(wire)
	stream.WriteByte('\n')
	stream.Write(followupWire)
	app.readLoop(stream)

	msg, ok := <-largeResponse
	if !ok {
		t.Fatal("large response channel closed without a message")
	}
	got := firstString(rawObject(msg.Result), "payload")
	if got != payload {
		t.Fatalf("large response payload length = %d, want %d", len(got), len(payload))
	}
	followup, ok := <-followupResponse
	if !ok {
		t.Fatal("followup response channel closed without a message")
	}
	if got, want := firstString(rawObject(followup.Result), "payload"), "still-reading"; got != want {
		t.Fatalf("followup response payload = %q, want %q", got, want)
	}
}

func TestCodexAppServerRequestReportsStdoutReadError(t *testing.T) {
	writer := &codexTestWriteCloser{wrote: make(chan struct{})}
	app := &codexAppServer{
		ctx:           context.Background(),
		stdin:         writer,
		pending:       map[string]chan codexRPCMessage{},
		notifications: make(chan codexRPCMessage, 1),
		done:          make(chan struct{}),
	}
	requestErr := make(chan error, 1)
	go func() {
		_, err := app.request(context.Background(), "thread/resume", map[string]interface{}{"threadId": "thread-1"})
		requestErr <- err
	}()

	select {
	case <-writer.wrote:
	case <-time.After(time.Second):
		t.Fatal("request was not written")
	}

	stdoutErr := errors.New("synthetic stdout failure")
	app.readLoop(iotest.ErrReader(stdoutErr))
	select {
	case err := <-requestErr:
		if !errors.Is(err, stdoutErr) {
			t.Fatalf("request error = %v, want wrapped stdout error", err)
		}
		if got, want := err.Error(), "codex app-server stdout: synthetic stdout failure"; got != want {
			t.Fatalf("request error = %q, want %q", got, want)
		}
	case <-time.After(time.Second):
		t.Fatal("request did not return after stdout failed")
	}
}

func TestCodexLegacyInstructionDeliveryDoesNotReplaceDeveloperInstructions(t *testing.T) {
	job := &ClaimedSession{Agent: AgentExecConfig{AppendSystemPrompt: "Owner instructions."}}
	got := codexTurnParams("thread-1", job, "/repo", "/tmp/uploads", "turn-1", "hello", nil, codexTurnContextOptions{
		Executable: "/usr/local/bin/orbit",
		Mode:       codexInstructionsUserInput,
	})
	if _, ok := got["additionalContext"]; ok {
		t.Fatalf("legacy params unexpectedly contain additionalContext: %#v", got)
	}
	injectedTurn := codexTurnParams("thread-1", job, "/repo", "/tmp/uploads", "turn-2", "hello", nil, codexTurnContextOptions{
		Executable: "/usr/local/bin/orbit",
		Mode:       codexInstructionsInjectItems,
	})
	if _, ok := injectedTurn["additionalContext"]; ok {
		t.Fatalf("inject-items turn unexpectedly contains additionalContext: %#v", injectedTurn)
	}
	if input := injectedTurn["input"].([]map[string]interface{}); len(input) != 1 || input[0]["text"] != "hello" {
		t.Fatalf("inject-items turn input = %#v", input)
	}
	input := got["input"].([]map[string]interface{})
	if len(input) != 2 || !strings.Contains(input[0]["text"].(string), "<orbit_application_context>") || input[1]["text"] != "hello" {
		t.Fatalf("legacy input = %#v", input)
	}
	if !strings.Contains(input[0]["text"].(string), codexImageDeliveryInstructions) {
		t.Fatalf("legacy input is missing image delivery instructions: %#v", input)
	}
	items := codexInjectedAgentItemsOf(job.Agent, "/usr/local/bin/orbit", false, true, true)
	if len(items) != 1 || items[0]["role"] != "developer" {
		t.Fatalf("injected items = %#v", items)
	}
	content, ok := items[0]["content"].([]map[string]interface{})
	if !ok || len(content) != 1 || content[0]["type"] != "input_text" || !strings.Contains(content[0]["text"].(string), "Owner instructions.") {
		t.Fatalf("injected content = %#v", items[0]["content"])
	}
	if !strings.Contains(content[0]["text"].(string), codexImageDeliveryInstructions) {
		t.Fatalf("developer item is missing image delivery instructions: %#v", content)
	}
	thread := codexThreadParams(job, "/repo", "/tmp/uploads")
	if _, ok := thread["developerInstructions"]; ok {
		t.Fatalf("thread params replace developer instructions: %#v", thread)
	}
}

func TestCodexAdditionalContextChunksLongOwnerInstructionsLosslessly(t *testing.T) {
	want := strings.Repeat("界abc", 900)
	context := codexAgentAdditionalContextOf(AgentExecConfig{AppendSystemPrompt: want}, "/usr/local/bin/orbit", 7, false, true, true)
	keys := make([]string, 0, len(context))
	for key := range context {
		if strings.HasPrefix(key, "orbit_00000007_agent_append_") {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	var got strings.Builder
	for _, key := range keys {
		entry := context[key].(map[string]interface{})
		part := entry["value"].(string)
		if len(part) > 900 || !utf8.ValidString(part) {
			t.Fatalf("invalid context chunk %q: %d bytes", key, len(part))
		}
		got.WriteString(part)
	}
	if got.String() != want || len(keys) < 2 {
		t.Fatalf("chunked owner instructions: %d keys, equal=%v", len(keys), got.String() == want)
	}
}

func TestCodexUsageMapsOnlyTokenCounters(t *testing.T) {
	got := codexUsage(map[string]interface{}{
		"input_tokens":                float64(11),
		"output_tokens":               float64(7),
		"cache_creation_input_tokens": float64(3),
		"cached_input_tokens":         float64(5),
		"cost_usd":                    1.23,
		"modelUsage":                  map[string]interface{}{"gpt-5.5": map[string]interface{}{"costUSD": 1.23}},
	})
	if got == nil {
		t.Fatalf("codexUsage = nil")
	}
	if got.InputTokens != 11 || got.OutputTokens != 7 || got.CacheCreationInputTokens != 3 || got.CacheReadInputTokens != 5 {
		t.Fatalf("codexUsage = %#v", got)
	}
}

func TestCodexTurnEndPayloadIncludesContextTokens(t *testing.T) {
	got := codexTurnEndPayload(codexTurnResult{
		Subtype: "completed",
		Usage: &TokenUsage{
			InputTokens:              1200,
			OutputTokens:             80,
			CacheCreationInputTokens: 300,
			CacheReadInputTokens:     400,
		},
	}, 1, 0, &ClaimedSession{})

	if got["contextTokens"] != 1280 {
		t.Fatalf("contextTokens = %v, want 1280", got["contextTokens"])
	}
	if got["subtype"] != "completed" || got["numTurns"] != 1 {
		t.Fatalf("payload = %#v", got)
	}

	noUsage := codexTurnEndPayload(codexTurnResult{Subtype: "completed"}, 1, 0, &ClaimedSession{})
	if noUsage["contextTokens"] != 0 {
		t.Fatalf("missing usage contextTokens = %v, want 0", noUsage["contextTokens"])
	}
}

// A Codex turn that worked for an hour and then hit "Selected model is at capacity" ends with a
// reply AND an error. Result carries the reply, so the error has to travel on its own: without it
// the control plane recorded the agent's last sentence as the reason the run failed.
func TestCodexTurnErrorTravelsBesideTheReply(t *testing.T) {
	const capacity = "Selected model is at capacity. Please try a different model."
	failed := codexTurnResult{Status: stFailed, Result: "Verified; now running the ledger spec.", Error: capacity}
	if got := codexTurnError(failed); got != capacity {
		t.Fatalf("codexTurnError = %q, want the engine's own error", got)
	}
	body, err := json.Marshal(TurnCompleteRequest{TurnID: "t", Status: stFailed, Result: failed.Result, Error: codexTurnError(failed)})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(body), `"error":"`+capacity+`"`) || !strings.Contains(string(body), `"result":"Verified;`) {
		t.Fatalf("turn-complete body = %s, want both the reply and the error", body)
	}

	// A turn that did not fail has nothing to report, and says nothing.
	done := codexTurnResult{Status: stSucceeded, Result: "done", Error: "Reconnecting... 1/5"}
	if got := codexTurnError(done); got != "" {
		t.Fatalf("codexTurnError on a succeeded turn = %q, want empty", got)
	}
	body, _ = json.Marshal(TurnCompleteRequest{TurnID: "t", Status: stSucceeded, Error: codexTurnError(done)})
	if strings.Contains(string(body), `"error"`) {
		t.Fatalf("turn-complete body = %s, want no error field", body)
	}
}

func TestCodexTurnEndPayloadPrefersAppServerContextTokens(t *testing.T) {
	got := codexTurnEndPayload(codexTurnResult{
		Subtype:       "completed",
		ContextTokens: 91_000,
		Usage: &TokenUsage{
			InputTokens:  1200,
			OutputTokens: 80,
		},
	}, 1, 0, &ClaimedSession{})

	if got["contextTokens"] != 91_000 {
		t.Fatalf("contextTokens = %v, want 91000", got["contextTokens"])
	}
}

func TestCodexAppServerTokenUsageUpdatesActiveTurn(t *testing.T) {
	var mu sync.Mutex
	active := &codexAppActiveTurn{orbitTurnID: "orbit-turn-1", codexTurnID: "codex-turn-1"}
	raw, _ := json.Marshal(map[string]interface{}{
		"threadId": "thread-1",
		"turnId":   "codex-turn-1",
		"tokenUsage": map[string]interface{}{
			"total": map[string]interface{}{
				"totalTokens":           91_000,
				"inputTokens":           70_000,
				"cachedInputTokens":     15_000,
				"outputTokens":          5_000,
				"reasoningOutputTokens": 1_000,
			},
			"last": map[string]interface{}{
				"totalTokens":           1_500,
				"inputTokens":           1_000,
				"cachedInputTokens":     200,
				"outputTokens":          250,
				"reasoningOutputTokens": 50,
			},
			"modelContextWindow": 400_000,
		},
	})

	handleCodexAppNotification("thread-1", codexRPCMessage{Method: "thread/tokenUsage/updated", Params: raw}, nil, &mu, &active, func(codexTurnResult) {}, nil, nil, nil, nil)

	if active.result.ContextTokens != 1_500 {
		t.Fatalf("ContextTokens = %d, want latest request's 1500, not cumulative thread total 91000", active.result.ContextTokens)
	}
	if active.result.Usage == nil {
		t.Fatalf("Usage = nil")
	}
	if active.result.Usage.InputTokens != 1_000 || active.result.Usage.CacheReadInputTokens != 200 || active.result.Usage.OutputTokens != 300 {
		t.Fatalf("Usage = %#v", active.result.Usage)
	}
}

func TestCodexThreadContextTokensDoesNotUseCumulativeThreadUsage(t *testing.T) {
	got := codexThreadContextTokens(map[string]interface{}{
		"total": map[string]interface{}{"totalTokens": float64(15_000_000)},
		"last":  map[string]interface{}{"totalTokens": float64(135_000)},
	})
	if got != 135_000 {
		t.Fatalf("ContextTokens = %d, want latest request's 135000", got)
	}
}

func TestCodexAppServerIgnoresSubagentTurnCompletion(t *testing.T) {
	var mu sync.Mutex
	active := &codexAppActiveTurn{
		orbitTurnID: "orbit-turn-1",
		codexTurnID: "root-turn-1",
		result:      codexTurnResult{Status: stSucceeded},
	}
	finalized := 0
	finalize := func(codexTurnResult) { finalized++ }
	notify := func(threadID, turnID, status string) {
		raw, _ := json.Marshal(map[string]interface{}{
			"threadId": threadID,
			"turn": map[string]interface{}{
				"id":     turnID,
				"status": status,
			},
		})
		handleCodexAppNotification(
			"root-thread", codexRPCMessage{Method: "turn/completed", Params: raw}, nil,
			&mu, &active, finalize, nil, nil, nil, nil,
		)
	}

	// App-server multiplexes spawned-agent notifications onto the root connection. A child
	// completion (including an interrupted audit agent) must not park the still-running root.
	notify("child-thread", "child-turn-1", "interrupted")
	if finalized != 0 {
		t.Fatalf("child turn finalized root %d times, want 0", finalized)
	}
	if active.result.Status != stSucceeded {
		t.Fatalf("child turn changed active result to %q", active.result.Status)
	}

	// A stale completion on the right thread is equally unsafe after a resumed turn starts.
	notify("root-thread", "older-root-turn", "completed")
	if finalized != 0 {
		t.Fatalf("stale root turn finalized current turn %d times, want 0", finalized)
	}

	notify("root-thread", "root-turn-1", "completed")
	if finalized != 1 {
		t.Fatalf("current root completion finalized %d times, want 1", finalized)
	}
}

func TestCodexNotificationThreadIDReadsThreadStartedShape(t *testing.T) {
	raw, _ := json.Marshal(map[string]interface{}{
		"thread": map[string]interface{}{"id": "child-thread", "parentThreadId": "root-thread"},
	})
	got := codexNotificationThreadID(codexRPCMessage{Method: "thread/started", Params: raw})
	if got != "child-thread" {
		t.Fatalf("thread id = %q, want child-thread", got)
	}
}

func TestCodexCurrentWorkStartupAckFollowsExactEngineTurnStart(t *testing.T) {
	var mu sync.Mutex
	active := &codexAppActiveTurn{orbitTurnID: "orbit-turn-1", startSent: true}
	if got, beforeStart := requestCodexAppInterrupt(&mu, &active); got != "" || beforeStart {
		t.Fatalf("requestCodexAppInterrupt before turn id = %q, want empty", got)
	}
	if !active.interruptRequested {
		t.Fatalf("interruptRequested = false, want true")
	}
	if got, acknowledged := markCodexAppTurnStarted(
		&mu, &active, "orbit-turn-1", "codex-turn-1",
	); got != "codex-turn-1" || acknowledged != "orbit-turn-1" {
		t.Fatalf("markCodexAppTurnStarted = (%q, %q), want codex-turn-1/orbit-turn-1", got, acknowledged)
	}
	if _, acknowledged := markCodexAppTurnStarted(
		&mu, &active, "orbit-turn-1", "codex-turn-1",
	); acknowledged != "" {
		t.Fatalf("duplicate engine start acknowledged Orbit turn %q", acknowledged)
	}
	if got, beforeStart := requestCodexAppInterrupt(&mu, &active); got != "" || beforeStart {
		t.Fatalf("duplicate requestCodexAppInterrupt = %q, want empty", got)
	}
}

func TestCodexAppInterruptBeforeStartSkipsTurnStart(t *testing.T) {
	var mu sync.Mutex
	active := &codexAppActiveTurn{orbitTurnID: "orbit-turn-1"}
	if got, beforeStart := requestCodexAppInterrupt(&mu, &active); got != "" || !beforeStart {
		t.Fatalf("requestCodexAppInterrupt before start = %q, want empty", got)
	}
	ok, interrupted := beginCodexAppTurnStart(&mu, &active, "orbit-turn-1")
	if !ok || !interrupted {
		t.Fatalf("beginCodexAppTurnStart = (%v, %v), want (true, true)", ok, interrupted)
	}
	if active.startSent {
		t.Fatalf("startSent = true, want false")
	}
}

func TestCodexAppFinalizeKeepsTurnActiveUntilAckFinishes(t *testing.T) {
	var mu sync.Mutex
	active := &codexAppActiveTurn{
		orbitTurnID: "orbit-turn-1",
		result:      codexTurnResult{Status: stSucceeded},
	}
	active.fullText.WriteString("done")

	finishing, snapshot, ok := beginCodexAppTurnFinalize(&mu, &active)
	if !ok || finishing == nil {
		t.Fatal("first finalizer did not acquire the active turn")
	}
	if snapshot.orbitTurnID != "orbit-turn-1" || snapshot.fullText != "done" {
		t.Fatalf("finalize snapshot = %#v", snapshot)
	}
	if active == nil || !active.finishing {
		t.Fatal("turn became idle before its Orbit ack completed")
	}
	if _, _, duplicate := beginCodexAppTurnFinalize(&mu, &active); duplicate {
		t.Fatal("a duplicate completion acquired the same turn")
	}
	if turnID, beforeStart := requestCodexAppInterrupt(&mu, &active); turnID != "" || beforeStart {
		t.Fatalf("finishing turn was interrupted: (%q, %v)", turnID, beforeStart)
	}

	finishCodexAppTurnFinalize(&mu, &active, finishing)
	if active != nil {
		t.Fatal("turn remained active after its Orbit ack completed")
	}
}

type emittedEvent struct {
	typ     string
	payload map[string]interface{}
}

func captureCodexItem(item map[string]interface{}, completed bool) []emittedEvent {
	var got []emittedEvent
	emit := func(eventType string, payload map[string]interface{}) {
		got = append(got, emittedEvent{eventType, payload})
	}
	var result codexTurnResult
	var last strings.Builder
	handleCodexItem(map[string]interface{}{"item": item}, emit, &result, &last, completed, nil)
	return got
}

// The app-server (thread) protocol tags a completed reply item with the
// camelCase type "agentMessage" (see item/agentMessage/delta), not the CLI's
// snake_case "agent_message". handleCodexItem must emit a durable `assistant`
// event for it — otherwise the reply is only ever streamed and vanishes at
// turn end / on reload.
func TestHandleCodexItemAppServerAgentMessage(t *testing.T) {
	for _, itemType := range []string{"agentMessage", "agent_message", "message"} {
		t.Run(itemType, func(t *testing.T) {
			var got []string
			var result codexTurnResult
			var last strings.Builder
			emit := func(eventType string, payload map[string]interface{}) {
				if eventType == evAssistant {
					got = append(got, payload["text"].(string))
				}
			}
			item := map[string]interface{}{"type": itemType, "id": "msg_1", "text": "hello world"}
			handleCodexItem(map[string]interface{}{"item": item}, emit, &result, &last, true, nil)
			if len(got) != 1 || got[0] != "hello world" {
				t.Fatalf("assistant events = %v, want [\"hello world\"]", got)
			}
			if result.Result != "hello world" {
				t.Fatalf("result.Result = %q, want %q", result.Result, "hello world")
			}
		})
	}
}

func TestHandleCodexItemProcessesCompletedAssistantText(t *testing.T) {
	var got []string
	var result codexTurnResult
	var last strings.Builder
	emit := func(eventType string, payload map[string]interface{}) {
		if eventType == evAssistant {
			got = append(got, payload["text"].(string))
		}
	}
	item := map[string]interface{}{"type": "agentMessage", "id": "msg_1", "text": "see ![x](/tmp/x.png)"}
	handleCodexItem(map[string]interface{}{"item": item}, emit, &result, &last, true, func(text string) string {
		return strings.ReplaceAll(text, "/tmp/x.png", "orbit-attachment:att-1")
	})
	want := "see ![x](orbit-attachment:att-1)"
	if len(got) != 1 || got[0] != want {
		t.Fatalf("assistant events = %v, want [%q]", got, want)
	}
	if result.Result != want {
		t.Fatalf("result.Result = %q, want %q", result.Result, want)
	}
}

// Codex's built-in image generation reports the file it wrote as `savedPath` and nothing else
// links it, so the item is the only chance to surface the image. Shape confirmed against a real
// app-server thread/resume: {type, id, status, revisedPrompt, result, transparentBackground,
// failure, savedPath} — `result` is a multi-MB base64 PNG, which is why the durable event
// carries an attachment ref instead.
func TestHandleCodexItemImageGenerationAttachesSavedPath(t *testing.T) {
	item := map[string]interface{}{
		"type": "imageGeneration", "id": "exec-1", "status": "completed",
		"savedPath": "/root/.codex/generated_images/th-1/exec-1.png",
	}
	var got []emittedEvent
	var result codexTurnResult
	var last strings.Builder
	emit := func(eventType string, payload map[string]interface{}) {
		got = append(got, emittedEvent{eventType, payload})
	}
	handleCodexItem(map[string]interface{}{"item": item}, emit, &result, &last, true, func(text string) string {
		return strings.ReplaceAll(text, "/root/.codex/generated_images/th-1/exec-1.png", "orbit-attachment:att-1")
	})
	if len(got) != 1 || got[0].typ != evAssistant {
		t.Fatalf("events = %+v, want one assistant event", got)
	}
	if want := "![generated image](orbit-attachment:att-1)"; got[0].payload["text"] != want {
		t.Fatalf("text = %q, want %q", got[0].payload["text"], want)
	}
	// The session's last-reply preview is prose, not an attachment ref.
	if result.Result != "" || last.Len() != 0 {
		t.Fatalf("image folded into the reply preview: result=%q last=%q", result.Result, last.String())
	}
}

// A started item carries no savedPath yet. Emitting anything for it would either duplicate the
// image or leave a tool_result that latches onto the previous tool card.
func TestHandleCodexItemImageGenerationIgnoresStarted(t *testing.T) {
	item := map[string]interface{}{"type": "imageGeneration", "id": "exec-1", "status": "inProgress"}
	if got := captureCodexItem(item, false); len(got) != 0 {
		t.Fatalf("events = %+v, want none", got)
	}
}

// Failed generation (failure instead of a path) and a file that could not be uploaded are both
// "the model said it drew something and there is nothing here" — say which one it was.
func TestHandleCodexItemImageGenerationNoticesWhenNoImage(t *testing.T) {
	for _, tc := range []struct {
		name     string
		saved    string
		rewrite  assistantTextProcessor
		wantKind string
	}{
		{"failed", "", nil, "codex-image-generation-failed"},
		{"unattached", "/root/.codex/generated_images/th-1/exec-1.png", nil, "codex-image-generation-unattached"},
		{"upload-failed", "/root/.codex/generated_images/th-1/exec-1.png", func(s string) string { return s }, "codex-image-generation-unattached"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			item := map[string]interface{}{"type": "imageGeneration", "id": "exec-1", "status": "completed"}
			if tc.saved != "" {
				item["savedPath"] = tc.saved
			}
			var got []emittedEvent
			var result codexTurnResult
			var last strings.Builder
			emit := func(eventType string, payload map[string]interface{}) {
				got = append(got, emittedEvent{eventType, payload})
			}
			handleCodexItem(map[string]interface{}{"item": item}, emit, &result, &last, true, tc.rewrite)
			if len(got) != 1 || got[0].typ != evSystem {
				t.Fatalf("events = %+v, want one system notice", got)
			}
			if got[0].payload["noticeKind"] != tc.wantKind {
				t.Fatalf("noticeKind = %v, want %q", got[0].payload["noticeKind"], tc.wantKind)
			}
			if s, _ := got[0].payload["notice"].(string); s == "" {
				t.Fatal("notice text is empty")
			}
		})
	}
}

// The CLI/exec stream spells it snake_case, the app-server camelCase (see the casing note in
// handleCodexItem) — both must reach the same branch.
func TestHandleCodexItemImageGenerationCasing(t *testing.T) {
	for _, itemType := range []string{"imageGeneration", "image_generation"} {
		t.Run(itemType, func(t *testing.T) {
			item := map[string]interface{}{
				"type": itemType, "id": "exec-1", "status": "completed",
				"savedPath": "/gen/x.png",
			}
			var got []emittedEvent
			var result codexTurnResult
			var last strings.Builder
			emit := func(eventType string, payload map[string]interface{}) {
				got = append(got, emittedEvent{eventType, payload})
			}
			handleCodexItem(map[string]interface{}{"item": item}, emit, &result, &last, true, func(text string) string {
				return strings.ReplaceAll(text, "/gen/x.png", "orbit-attachment:att-1")
			})
			if len(got) != 1 || got[0].typ != evAssistant {
				t.Fatalf("events = %+v, want one assistant event", got)
			}
		})
	}
}

// The app-server carries shell output under `aggregatedOutput`, not
// output/stdout/stderr — the tool_result must read it or the shell card is blank.
func TestHandleCodexItemAppServerCommand(t *testing.T) {
	item := map[string]interface{}{
		"type": "commandExecution", "id": "call_1",
		"command": "/bin/bash -lc 'echo hi'", "aggregatedOutput": "hi\n", "exitCode": float64(0),
	}
	got := captureCodexItem(item, true)
	if len(got) != 1 || got[0].typ != evToolResult {
		t.Fatalf("events = %+v, want one tool_result", got)
	}
	if got[0].payload["content"] != "hi\n" {
		t.Fatalf("content = %q, want %q", got[0].payload["content"], "hi\n")
	}
}

// mcpToolCall (camelCase, capital T) must still hit the tool branch — a
// case-sensitive Contains(itemType, "tool") missed it entirely.
func TestHandleCodexItemAppServerMcpTool(t *testing.T) {
	item := map[string]interface{}{
		"type": "mcpToolCall", "id": "call_9", "toolName": "orbit__task_create",
		"arguments": map[string]interface{}{"title": "x"},
	}
	started := captureCodexItem(item, false)
	if len(started) != 1 || started[0].typ != evToolUse || started[0].payload["name"] != "orbit__task_create" {
		t.Fatalf("started events = %+v, want tool_use named orbit__task_create", started)
	}
}

// Codex 0.147 splits that name across `server` and `tool`, and dropped `toolName`. Reading only
// the old field left every MCP tool card in the transcript with a blank name.
func TestHandleCodexItemAppServerMcpToolSplitName(t *testing.T) {
	item := map[string]interface{}{
		"type": "mcpToolCall", "id": "exec-9", "server": "orbit", "tool": "task_list",
		"arguments": map[string]interface{}{"status": "CANCELLED"},
	}
	started := captureCodexItem(item, false)
	if len(started) != 1 || started[0].payload["name"] != "orbit__task_list" {
		t.Fatalf("started events = %+v, want tool_use named orbit__task_list", started)
	}
}

// fileChange renders as an apply_patch tool: paths on the call, diff on the result.
func TestHandleCodexItemAppServerFileChange(t *testing.T) {
	item := map[string]interface{}{
		"type": "fileChange", "id": "call_2",
		"changes": []interface{}{
			map[string]interface{}{"path": "/tmp/a.txt", "kind": map[string]interface{}{"type": "add"}, "diff": "hello\n"},
		},
	}
	started := captureCodexItem(item, false)
	if len(started) != 1 || started[0].typ != evToolUse || started[0].payload["name"] != "apply_patch" {
		t.Fatalf("started = %+v, want apply_patch tool_use", started)
	}
	files, _ := started[0].payload["input"].(map[string]interface{})["files"].([]string)
	if len(files) != 1 || files[0] != "/tmp/a.txt" {
		t.Fatalf("files = %v, want [/tmp/a.txt]", files)
	}
	done := captureCodexItem(item, true)
	if len(done) != 1 || done[0].typ != evToolResult || done[0].payload["content"] != "hello\n" {
		t.Fatalf("completed = %+v, want tool_result with the diff", done)
	}
}

// The thread protocol streams reasoning only as deltas; the completed reasoning
// item carries no text. The deltas must animate live (thinking_delta, ephemeral)
// and be flushed as ONE durable `thinking` on completion — not one persisted row
// per delta, and not lost entirely.
func TestCodexAppServerReasoningFlushesOnceOnComplete(t *testing.T) {
	var mu sync.Mutex
	active := &codexAppActiveTurn{orbitTurnID: "t1"}
	var events []emittedEvent
	emit := func(typ string, payload map[string]interface{}) {
		events = append(events, emittedEvent{typ, payload})
	}
	notify := func(method string, params interface{}) {
		raw, _ := json.Marshal(params)
		handleCodexAppNotification("thread-1", codexRPCMessage{Method: method, Params: raw}, emit, &mu, &active, func(codexTurnResult) {}, nil, nil, nil, nil)
	}

	notify("item/reasoning/summaryTextDelta", map[string]interface{}{"delta": "Think"})
	notify("item/reasoning/summaryTextDelta", map[string]interface{}{"delta": "ing…"})
	notify("item/completed", map[string]interface{}{"item": map[string]interface{}{"type": "reasoning", "id": "rs_1", "summary": []interface{}{}, "content": []interface{}{}}})

	var deltas, thinking []string
	for _, e := range events {
		switch e.typ {
		case evThinkingDelta:
			deltas = append(deltas, e.payload["text"].(string))
		case evThinking:
			thinking = append(thinking, e.payload["text"].(string))
		default:
			t.Fatalf("unexpected event %q", e.typ)
		}
	}
	if len(deltas) != 2 {
		t.Fatalf("thinking_delta count = %d, want 2", len(deltas))
	}
	if len(thinking) != 1 || thinking[0] != "Thinking…" {
		t.Fatalf("durable thinking = %v, want [\"Thinking…\"]", thinking)
	}
	if active.thinkText.Len() != 0 {
		t.Fatalf("thinkText not reset after flush: %q", active.thinkText.String())
	}
}

func TestCodexAppServerForwardsRateLimitUpdates(t *testing.T) {
	var mu sync.Mutex
	var active *codexAppActiveTurn
	var got map[string]interface{}
	raw, _ := json.Marshal(map[string]interface{}{
		"rateLimits": map[string]interface{}{
			"limitId": "codex-other",
			"primary": map[string]interface{}{
				"usedPercent":        7,
				"windowDurationMins": 300,
			},
		},
	})
	handleCodexAppNotification(
		"thread-1",
		codexRPCMessage{Method: "account/rateLimits/updated", Params: raw},
		func(string, map[string]interface{}) {},
		&mu,
		&active,
		func(codexTurnResult) {},
		nil,
		nil,
		func(snapshot map[string]interface{}) { got = snapshot },
		nil,
	)

	if got == nil || firstString(got, "limitId") != "codex-other" {
		t.Fatalf("forwarded snapshot = %#v", got)
	}
	window := mapValue(got["primary"])
	if mins, _ := int64Value(window["windowDurationMins"]); mins != 300 {
		t.Fatalf("window duration = %d, want 300", mins)
	}
}

func TestRewriteLocalMarkdownImagesUploadsAllowedImage(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "mockup.png")
	if err := os.WriteFile(path, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, 0o644); err != nil {
		t.Fatal(err)
	}
	var uploadedPath, uploadedMime string
	got := rewriteLocalMarkdownImagesWithUploader(
		context.Background(),
		"preview ![mock]("+path+" \"full\")",
		[]string{dir},
		func(ctx context.Context, file *os.File, path, mimeType string) (string, error) {
			uploadedPath = path
			uploadedMime = mimeType
			return "att-1", nil
		},
	)
	if uploadedPath != path {
		t.Fatalf("uploaded path = %q, want %q", uploadedPath, path)
	}
	if uploadedMime != "image/png" {
		t.Fatalf("uploaded mime = %q, want image/png", uploadedMime)
	}
	if got != `preview ![mock](orbit-attachment:att-1 "full")` {
		t.Fatalf("rewritten = %q", got)
	}
}

func TestRewriteLocalMarkdownImagesUploadsAllowedFileLink(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "tool-group-success-mockup.svg")
	if err := os.WriteFile(path, []byte("<svg></svg>"), 0o644); err != nil {
		t.Fatal(err)
	}
	var uploadedPath, uploadedMime string
	got := rewriteLocalMarkdownImagesWithUploader(
		context.Background(),
		"files: [SVG source]("+path+")",
		[]string{dir},
		func(ctx context.Context, file *os.File, path, mimeType string) (string, error) {
			uploadedPath = path
			uploadedMime = mimeType
			return "att-1", nil
		},
	)
	if uploadedPath != path {
		t.Fatalf("uploaded path = %q, want %q", uploadedPath, path)
	}
	if uploadedMime != "image/svg+xml" {
		t.Fatalf("uploaded mime = %q, want image/svg+xml", uploadedMime)
	}
	if got != `files: [SVG source](orbit-attachment:att-1 "tool-group-success-mockup.svg")` {
		t.Fatalf("rewritten = %q", got)
	}
}

func TestCodexGeneratedImagesDirFollowsCodexHome(t *testing.T) {
	got := codexGeneratedImagesDir([]string{"HOME=/home/agent", "CODEX_HOME=/custom/codex"}, "/work")
	if want := filepath.Join("/custom", "codex", "generated_images"); got != want {
		t.Fatalf("generated images dir = %q, want %q", got, want)
	}
}

func TestCodexGeneratedImagesDirFallsBackToHome(t *testing.T) {
	got := codexGeneratedImagesDir([]string{"HOME=/home/agent"}, "/work")
	if want := filepath.Join("/home/agent", ".codex", "generated_images"); got != want {
		t.Fatalf("generated images dir = %q, want %q", got, want)
	}
}

// The imagegen tool writes outside the worktree, so its directory has to be an upload root of its
// own — otherwise the reply keeps a path only the runner can read.
func TestRewriteLocalMarkdownImagesUploadsGeneratedImage(t *testing.T) {
	home := t.TempDir()
	genDir := filepath.Join(home, ".codex", "generated_images", "thread-1")
	if err := os.MkdirAll(genDir, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(genDir, "exec-1.png")
	if err := os.WriteFile(path, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, 0o644); err != nil {
		t.Fatal(err)
	}
	roots := []string{t.TempDir(), codexGeneratedImagesDir([]string{"HOME=" + home}, "/work")}
	got := rewriteLocalMarkdownImagesWithUploader(
		context.Background(),
		"[download PNG]("+path+")",
		roots,
		func(ctx context.Context, file *os.File, path, mimeType string) (string, error) { return "att-1", nil },
	)
	if got != `[download PNG](orbit-attachment:att-1 "exec-1.png")` {
		t.Fatalf("rewritten = %q", got)
	}
}

// The two halves of the fix composed: the synthesized markdown handleCodexItem builds for a
// generated image has to survive the rewrite's own regex and root check, which is the seam a
// unit test of either half alone would miss. Uses the real rewriter, not a stub.
func TestHandleCodexItemImageGenerationThroughRealRewrite(t *testing.T) {
	home := t.TempDir()
	genDir := filepath.Join(home, ".codex", "generated_images", "thread-1")
	if err := os.MkdirAll(genDir, 0o755); err != nil {
		t.Fatal(err)
	}
	saved := filepath.Join(genDir, "exec-1.png")
	if err := os.WriteFile(saved, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, 0o644); err != nil {
		t.Fatal(err)
	}
	roots := []string{t.TempDir(), codexGeneratedImagesDir([]string{"HOME=" + home}, "/work")}

	// Both the generated file and one outside every root, which must not be uploaded.
	outside := filepath.Join(t.TempDir(), "elsewhere.png")
	if err := os.WriteFile(outside, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, 0o644); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name       string
		path       string
		wantEvent  string
		wantUpload bool
	}{
		{"generated", saved, evAssistant, true},
		{"outside roots", outside, evSystem, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			uploaded := 0
			rewrite := func(text string) string {
				return rewriteLocalMarkdownImagesWithUploader(context.Background(), text, roots,
					func(ctx context.Context, file *os.File, path, mimeType string) (string, error) {
						uploaded++
						if mimeType != "image/png" {
							t.Fatalf("mime = %q, want image/png", mimeType)
						}
						return "att-1", nil
					})
			}
			var got []emittedEvent
			var result codexTurnResult
			var last strings.Builder
			emit := func(eventType string, payload map[string]interface{}) {
				got = append(got, emittedEvent{eventType, payload})
			}
			item := map[string]interface{}{
				"type": "imageGeneration", "id": "exec-1", "status": "completed", "savedPath": tc.path,
			}
			handleCodexItem(map[string]interface{}{"item": item}, emit, &result, &last, true, rewrite)
			if len(got) != 1 || got[0].typ != tc.wantEvent {
				t.Fatalf("events = %+v, want one %s", got, tc.wantEvent)
			}
			if want := 0; !tc.wantUpload && uploaded != want {
				t.Fatalf("uploads = %d, want %d", uploaded, want)
			}
			if tc.wantUpload {
				if uploaded != 1 {
					t.Fatalf("uploads = %d, want 1", uploaded)
				}
				if want := "![generated image](orbit-attachment:att-1)"; got[0].payload["text"] != want {
					t.Fatalf("text = %q, want %q", got[0].payload["text"], want)
				}
			}
		})
	}
}

func TestStageCodexGeneratedImageCopiesIntoSessionUploads(t *testing.T) {
	root := filepath.Join(t.TempDir(), "generated_images")
	threadDir := filepath.Join(root, "thread-1")
	if err := os.MkdirAll(threadDir, 0o755); err != nil {
		t.Fatal(err)
	}
	saved := filepath.Join(threadDir, "exec-1.png")
	wantBytes := []byte{0x89, 'P', 'N', 'G'}
	if err := os.WriteFile(saved, wantBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	uploadRoot := filepath.Join(t.TempDir(), "uploads", "session-1")
	staged := stageCodexGeneratedImage(saved, root, uploadRoot)
	if staged == "" {
		t.Fatal("stageCodexGeneratedImage returned an empty path")
	}
	gotBytes, err := os.ReadFile(staged)
	if err != nil {
		t.Fatal(err)
	}
	if string(gotBytes) != string(wantBytes) {
		t.Fatalf("staged bytes = %v, want %v", gotBytes, wantBytes)
	}
	if want := filepath.Join(uploadRoot, "exec-1.png"); staged != want {
		t.Fatalf("staged path = %q, want %q", staged, want)
	}

	outside := filepath.Join(t.TempDir(), "outside.png")
	if err := os.WriteFile(outside, wantBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if got := stageCodexGeneratedImage(outside, root, uploadRoot); got != "" {
		t.Fatalf("outside-root image staged at %q", got)
	}
}

func TestHandleCodexItemImageGenerationFallsBackToSessionUpload(t *testing.T) {
	root := filepath.Join(t.TempDir(), "generated_images")
	threadDir := filepath.Join(root, "thread-1")
	if err := os.MkdirAll(threadDir, 0o755); err != nil {
		t.Fatal(err)
	}
	saved := filepath.Join(threadDir, "exec-1.png")
	wantBytes := []byte{0x89, 'P', 'N', 'G'}
	if err := os.WriteFile(saved, wantBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	uploadRoot := filepath.Join(t.TempDir(), "uploads", "session-1")
	var got []emittedEvent
	emit := func(eventType string, payload map[string]interface{}) {
		got = append(got, emittedEvent{eventType, payload})
	}
	var result codexTurnResult
	var last strings.Builder
	handleCodexItemWithImageFallback(
		map[string]interface{}{"item": map[string]interface{}{
			"type": "imageGeneration", "id": "exec-1", "status": "completed", "savedPath": saved,
		}},
		emit, &result, &last, true,
		func(text string) string { return text }, // Simulate a failed control-plane upload.
		func(path string) string {
			staged := stageCodexGeneratedImage(path, root, uploadRoot)
			if staged == "" {
				return ""
			}
			return fmt.Sprintf("![generated image](%s)", staged)
		},
	)
	if len(got) != 1 || got[0].typ != evAssistant {
		t.Fatalf("events = %+v, want one assistant event", got)
	}
	text, _ := got[0].payload["text"].(string)
	if !strings.Contains(text, "![generated image](") || !strings.Contains(text, uploadRoot) {
		t.Fatalf("fallback text = %q, want a session upload path", text)
	}
	staged := filepath.Join(uploadRoot, "exec-1.png")
	if gotBytes, err := os.ReadFile(staged); err != nil || string(gotBytes) != string(wantBytes) {
		t.Fatalf("staged image = (%v, %v), want %v", gotBytes, err, wantBytes)
	}
}

func TestHandleCodexItemImageGenerationNoticesWhenFallbackCannotStage(t *testing.T) {
	item := map[string]interface{}{
		"type": "imageGeneration", "id": "exec-1", "status": "completed",
		"savedPath": "/root/.codex/generated_images/thread-1/exec-1.png",
	}
	var got []emittedEvent
	var result codexTurnResult
	var last strings.Builder
	handleCodexItemWithImageFallback(
		map[string]interface{}{"item": item},
		func(eventType string, payload map[string]interface{}) {
			got = append(got, emittedEvent{eventType, payload})
		},
		&result, &last, true,
		func(text string) string { return text },
		func(string) string { return "" },
	)
	if len(got) != 1 || got[0].typ != evSystem || got[0].payload["noticeKind"] != "codex-image-generation-unattached" {
		t.Fatalf("events = %+v, want one unattached-image notice", got)
	}
}

func TestRewriteLocalMarkdownImagesSkipsOutsideRoot(t *testing.T) {
	dir := t.TempDir()
	outside := filepath.Join(t.TempDir(), "mockup.png")
	if err := os.WriteFile(outside, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, 0o644); err != nil {
		t.Fatal(err)
	}
	called := false
	text := "preview ![mock](" + outside + ")"
	got := rewriteLocalMarkdownImagesWithUploader(context.Background(), text, []string{dir}, func(ctx context.Context, file *os.File, path, mimeType string) (string, error) {
		called = true
		return "att-1", nil
	})
	if called {
		t.Fatalf("uploader called for outside-root image")
	}
	if got != text {
		t.Fatalf("rewritten = %q, want unchanged", got)
	}
}

func TestRewriteLocalMarkdownImagesSkipsOutsideRootFileLink(t *testing.T) {
	dir := t.TempDir()
	outside := filepath.Join(t.TempDir(), "mockup.svg")
	if err := os.WriteFile(outside, []byte("<svg></svg>"), 0o644); err != nil {
		t.Fatal(err)
	}
	called := false
	text := "files: [SVG](" + outside + ")"
	got := rewriteLocalMarkdownImagesWithUploader(context.Background(), text, []string{dir}, func(ctx context.Context, file *os.File, path, mimeType string) (string, error) {
		called = true
		return "att-1", nil
	})
	if called {
		t.Fatalf("uploader called for outside-root file link")
	}
	if got != text {
		t.Fatalf("rewritten = %q, want unchanged", got)
	}
}

// An agent may link its files as file:// URLs. Left as written, the web drops the scheme and shows a broken image, so
// each goes the way of the absolute path it names: uploaded inside the session, refused outside it, reported when gone.
func TestRewriteLocalMarkdownLinksHandlesFileURLs(t *testing.T) {
	dir := t.TempDir()
	png := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	image := filepath.Join(dir, "shot.png")
	encoded := filepath.Join(dir, "桌面端 预览.png")
	svg := filepath.Join(dir, "concept.svg")
	outsideImage := filepath.Join(t.TempDir(), "secret.png")
	for path, body := range map[string][]byte{image: png, encoded: png, svg: []byte("<svg></svg>"), outsideImage: png} {
		if err := os.WriteFile(path, body, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	ids := map[string]string{image: "att-image", encoded: "att-encoded", svg: "att-svg"}
	rewrite := func(text string) (string, []string, []string) {
		return rewriteLocalMarkdownLinks(context.Background(), text, []string{dir},
			func(ctx context.Context, file *os.File, path, mimeType string) (string, error) {
				id, ok := ids[path]
				if !ok {
					t.Fatalf("uploader called for %q", path)
				}
				return id, nil
			}, nil, nil)
	}
	encodedURL := "file://" + filepath.ToSlash(dir) + "/" + url.PathEscape("桌面端 预览.png")
	gone := "file://" + filepath.Join(dir, "gone.png")
	for _, tc := range []struct {
		name, text, want string
		outside, missing []string
	}{
		{name: "image", text: "![mock](file://" + image + ")", want: "![mock](orbit-attachment:att-image)"},
		{name: "localhost", text: "![mock](file://localhost" + image + ")", want: "![mock](orbit-attachment:att-image)"},
		{name: "percent-encoded", text: "![mock](" + encodedURL + ")", want: "![mock](orbit-attachment:att-encoded)"},
		{name: "file link", text: "[the logo](file://" + svg + ")", want: `[the logo](orbit-attachment:att-svg "concept.svg")`},
		{name: "outside", text: "![mock](file://" + outsideImage + ")", want: "![mock](file://" + outsideImage + ")",
			outside: []string{"file://" + outsideImage}},
		{name: "missing", text: "![mock](" + gone + ")", want: "![mock](" + gone + ")", missing: []string{gone}},
		{name: "single slash", text: "![mock](file:" + image + ")", want: "![mock](orbit-attachment:att-image)"},
		{name: "fragment", text: "[the logo](file://" + svg + "#symbol)", want: `[the logo](orbit-attachment:att-svg "concept.svg")`},
		{name: "query", text: "![mock](file://" + image + "?v=2)", want: "![mock](orbit-attachment:att-image)"},
		{name: "drive letter", text: "![mock](file:///C:/work/shot.png)", want: "![mock](file:///C:/work/shot.png)",
			missing: []string{"file:///C:/work/shot.png"}},
		{name: "other host", text: "![mock](file://otherhost" + image + ")", want: "![mock](file://otherhost" + image + ")"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, outside, missing := rewrite(tc.text)
			if got != tc.want {
				t.Fatalf("rewritten = %q, want %q", got, tc.want)
			}
			if !slices.Equal(outside, tc.outside) || !slices.Equal(missing, tc.missing) {
				t.Fatalf("outside = %q, missing = %q, want %q and %q", outside, missing, tc.outside, tc.missing)
			}
		})
	}
}

func TestFileURLPath(t *testing.T) {
	for src, want := range map[string]string{
		"file:///abs/a.png":           "/abs/a.png",
		"FILE://LOCALHOST/abs/a.png":  "/abs/a.png",
		"file:/abs/a.png":             "/abs/a.png",
		"file:///abs/a%20b.png":       "/abs/a%20b.png",
		"file:///abs/p.html#logo":     "/abs/p.html",
		"file:///abs/p.html?v=1#logo": "/abs/p.html",
		"file:///abs/a%23b.png":       "/abs/a%23b.png",
		"file:///C:/work/a.png":       "C:/work/a.png",
		"file:///c:":                  "c:",
		"file:///Cx:/work/a.png":      "/Cx:/work/a.png",
		"file://otherhost/abs/a.png":  "",
		"file://localhost":            "",
		"file:relative/a.png":         "",
		"files:///abs/a.png":          "",
		"/abs/a.png":                  "",
		"https://example.com/a.png":   "",
	} {
		got, ok := fileURLPath(src)
		if want == "" {
			if ok || got != src {
				t.Errorf("fileURLPath(%q) = %q, %v; want it left as written", src, got, ok)
			}
			continue
		}
		if !ok || got != want {
			t.Errorf("fileURLPath(%q) = %q, %v; want %q", src, got, ok, want)
		}
	}
}

// update_plan is codex's scratch checklist, and Orbit cannot deny the tool. Dropping
// the item left a task recorded there invisible in the transcript AND absent from
// tool_call, so there was nothing to diagnose with. Both stream casings must render.
func TestHandleCodexItemRendersPlanUpdate(t *testing.T) {
	for _, itemType := range []string{"todo_list", "todoList"} {
		t.Run(itemType, func(t *testing.T) {
			item := map[string]interface{}{
				"type": itemType, "id": "plan_1",
				"items": []interface{}{
					map[string]interface{}{"text": "ship the fix", "completed": true},
					map[string]interface{}{"text": "write the test", "status": "in_progress"},
				},
			}
			started := captureCodexItem(item, false)
			if len(started) != 1 || started[0].typ != evToolUse || started[0].payload["name"] != "update_plan" {
				t.Fatalf("started = %+v, want an update_plan tool_use", started)
			}
			done := captureCodexItem(item, true)
			if len(done) != 1 || done[0].typ != evToolResult {
				t.Fatalf("completed = %+v, want one tool_result", done)
			}
			want := "- [x] ship the fix\n- [ ] write the test"
			if done[0].payload["content"] != want {
				t.Fatalf("content = %q, want %q", done[0].payload["content"], want)
			}
		})
	}
}

// webSearch has no result body — render the query/opened page as the summary.
func TestHandleCodexItemAppServerWebSearch(t *testing.T) {
	item := map[string]interface{}{
		"type": "webSearch", "id": "ws_1", "query": "latest Go release",
		"action": map[string]interface{}{"type": "search", "query": "latest Go release"},
	}
	done := captureCodexItem(item, true)
	if len(done) != 1 || done[0].typ != evToolResult {
		t.Fatalf("completed = %+v, want one tool_result", done)
	}
	if done[0].payload["content"] != "Searched: latest Go release" {
		t.Fatalf("content = %q", done[0].payload["content"])
	}
}

// Codex's fast lane is a service tier, stated on every request that builds or drives the thread.
//
// Paired with the same job not in fast mode, which must say nothing at all: the schema documents
// turn/start's serviceTier as sticking for "this turn and subsequent turns", so a key sent on an
// off-session would be a setting the thread keeps after Orbit stopped asking for it.
// TestRealCodexFastServiceTierReachesTheResponsesRequest holds the id to what a real engine sends.
func TestCodexFastModeRidesEveryCodexRequest(t *testing.T) {
	for _, fast := range []bool{true, false} {
		job := &ClaimedSession{Agent: AgentExecConfig{Model: "gpt-6-astra", FastMode: fast}}
		thread := codexThreadParams(job, "/repo", "/tmp/uploads")
		turn := codexTurnParams("thread-1", job, "/repo", "/tmp/uploads", "turn-1", "hello", nil, codexTurnContextOptions{})
		exec := codexExecCommandArgs(job, "/repo", "/tmp/uploads", nil, "")

		for name, params := range map[string]map[string]interface{}{"thread/start": thread, "turn/start": turn} {
			got, said := params["serviceTier"]
			if fast && got != codexFastServiceTier {
				t.Errorf("fast mode on: %s serviceTier = %v, want %q", name, got, codexFastServiceTier)
			}
			if !fast && said {
				t.Errorf("fast mode off: %s says serviceTier %v; an off-session must not name a tier at all", name, got)
			}
		}
		want := []string{"-c", `service_tier="priority"`}
		if fast != containsArgs(exec, want) {
			t.Errorf("fast mode %v: exec args %v contain %v = %v", fast, exec, want, !fast)
		}
	}
}

// A reload names fast mode only when it moved it, and the Codex loop applies what it names to the
// job its next turn/start is built from — no re-spawn, since the tier is a per-turn parameter.
func TestCodexReloadAppliesFastModeOnlyWhenItIsStated(t *testing.T) {
	job := &ClaimedSession{Agent: AgentExecConfig{Model: "gpt-6-astra"}}
	applyRuntimeReload(job, `{"fastMode":true}`)
	if !job.Agent.FastMode {
		t.Fatalf("a reload stating fastMode true left the job at %v", job.Agent.FastMode)
	}
	applyRuntimeReload(job, `{"model":"gpt-5.6-sol"}`)
	if !job.Agent.FastMode || job.Agent.Model != "gpt-5.6-sol" {
		t.Fatalf("a model-only reload moved fast mode or lost the model: %#v", job.Agent)
	}
	applyRuntimeReload(job, `{"fastMode":false}`)
	if job.Agent.FastMode {
		t.Fatal("a reload stating fastMode false did not turn it off")
	}
}
