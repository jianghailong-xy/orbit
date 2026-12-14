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
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

func init() {
	spawnFakeEscapedDescendant = func(fusePath, leakPath string) {
		fuse := `i=0; while [ ! -f "$FUSE_PATH" ] && [ $i -lt 3000 ]; do i=$((i+1)); sleep 0.02; done
if [ -f "$FUSE_PATH" ]; then printf leaked > "$LEAK_PATH"; fi`
		cmd := exec.Command("sh", "-c", fuse)
		cmd.Env = append(os.Environ(), "FUSE_PATH="+fusePath, "LEAK_PATH="+leakPath)
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		_ = cmd.Start()
	}
}

func TestOpenCode2ServerOwnsProcessGroupAndReapsEscapedDescendantOnCancel(t *testing.T) {
	binDir := t.TempDir()
	writeFakeOpenCode2Bin(t, binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

	execDir, scratchDir, stateDir := t.TempDir(), t.TempDir(), t.TempDir()
	fusePath := filepath.Join(stateDir, "fuse")
	leakPath := filepath.Join(stateDir, "leaked")

	api, inbox := startScriptedInboxServer(t, "sess-pgid")
	completed := make(chan TurnCompleteRequest, 4)

	ctx, cancel := context.WithCancel(context.Background())
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	job := &ClaimedSession{
		SessionID: "sess-pgid",
		Agent: AgentExecConfig{
			Env: map[string]string{
				"FAKE_STATE_DIR":          stateDir,
				"FAKE_SERVE_ESCAPED_FUSE": fusePath,
				"FAKE_SERVE_ESCAPED_LEAK": leakPath,
			},
		},
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(api.URL, "token"),
			job, "", execDir, scratchDir,
			func(string, map[string]interface{}) {},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()

	inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "hello"}
	c1 := <-completed
	if c1.Status != stSucceeded {
		t.Fatalf("turn 1 = %#v", c1)
	}

	pids := readFakeServePIDs(t, stateDir)
	if len(pids) != 1 {
		t.Fatalf("serve pids = %v, want 1", pids)
	}
	serverPID := pids[0]
	pgid, err := syscall.Getpgid(serverPID)
	if err != nil {
		t.Fatalf("Getpgid(%d): %v", serverPID, err)
	}
	myPGID, _ := syscall.Getpgid(os.Getpid())
	if pgid != serverPID || pgid == myPGID {
		t.Fatalf("server pgid = %d (pid=%d, runner pgid=%d), want server leading its own process group", pgid, serverPID, myPGID)
	}

	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("session did not exit after cancel")
	}
	waitForPIDDead(t, serverPID, "opencode serve")

	// Light the fuse only after session teardown has returned; if the escaped setsid
	// descendant survived, it writes leakPath within 20ms.
	if err := os.WriteFile(fusePath, []byte("go"), 0o600); err != nil {
		t.Fatal(err)
	}
	time.Sleep(300 * time.Millisecond)
	if _, err := os.Stat(leakPath); !os.IsNotExist(err) {
		t.Fatalf("escaped descendant survived opencode serve teardown; stat err = %v", err)
	}
}

// TestOpenCode2RealBinaryMultiTurnSmoke exercises runOpenCodeSessionProcess end-to-end
// against a real OpenCode 2.x binary (when ORBIT_TEST_OPENCODE2_BIN is set), proving
// --server= attachment, Basic Auth override of ambient OPENCODE_PASSWORD, single-spawn
// MCP warm reuse across Turn 1 -> Turn 2 -> Turn 3, per-session isolation, and clean
// server teardown on session end.
func TestOpenCode2RealBinaryMultiTurnSmoke(t *testing.T) {
	realBin := strings.TrimSpace(os.Getenv("ORBIT_TEST_OPENCODE2_BIN"))
	if realBin == "" {
		t.Skip("set ORBIT_TEST_OPENCODE2_BIN to run real OpenCode 2.x multi-turn smoke test")
	}
	if _, err := os.Stat(realBin); err != nil {
		t.Fatalf("ORBIT_TEST_OPENCODE2_BIN=%q: %v", realBin, err)
	}

	// Wrap the real binary only to record invocations (to prove zero --standalone
	// fallback and zero --version spawns after managed manifest seeding) while
	// exec'ing the real OpenCode 2.x binary directly.
	binDir := t.TempDir()
	invokeLog := filepath.Join(binDir, "invocations.log")
	wrapper := fmt.Sprintf("#!/bin/sh\nprintf '%%s\\n' \"$*\" >> %s\nexec %s \"$@\"\n",
		shellQuote(invokeLog), shellQuote(realBin))
	wrapperPath := filepath.Join(binDir, providerOpenCode)
	if err := os.WriteFile(wrapperPath, []byte(wrapper), 0o755); err != nil {
		t.Fatal(err)
	}

	homeDir := t.TempDir()
	for _, sub := range []string{".local/share", ".cache", ".local/state"} {
		if err := os.MkdirAll(filepath.Join(homeDir, sub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("HOME", homeDir)
	t.Setenv("XDG_DATA_HOME", filepath.Join(homeDir, ".local", "share"))
	t.Setenv("XDG_CACHE_HOME", filepath.Join(homeDir, ".cache"))
	t.Setenv("XDG_STATE_HOME", filepath.Join(homeDir, ".local", "state"))
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("OPENCODE_PASSWORD", "ambient-wrong-password")

	// Seed managed manifest and verify ensureEngine skips opencode --version.
	resetOpenCodeVersionCache(t)
	savedSpecs := engineSpecs
	engineSpecs = []engineSpec{{name: "OpenCode", bin: providerOpenCode, exe: providerOpenCode, installCmd: "true", installAlt: "-"}}
	t.Cleanup(func() { engineSpecs = savedSpecs })
	manifestPath := filepath.Join(t.TempDir(), "tool-versions.json")
	manifestBytes, err := json.Marshal(map[string]any{
		"schemaVersion":  1,
		"orbitVersion":   "smoke-managed",
		"sourceSha":      "9999999999999999999999999999999999999999",
		"actualVersions": map[string]string{providerOpenCode: "opencode v2.5.1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(manifestPath, manifestBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	prevPath, prevVer, prevSHA := toolVersionsManifestPath, version, sourceSHA
	restoreGlobals := func() {
		toolVersionsManifestPath, version, sourceSHA = prevPath, prevVer, prevSHA
	}
	toolVersionsManifestPath = manifestPath
	version = "smoke-managed"
	sourceSHA = "9999999999999999999999999999999999999999"
	t.Setenv("ORBIT_NO_ENGINE_UPDATE", "1")

	if msg := ensureEngine(context.Background(), providerOpenCode, func(string) {}); msg != "" {
		restoreGlobals()
		t.Fatalf("ensureEngine(opencode) = %q", msg)
	}
	// Verify openCodeMajorVersion also resolves major=2 from manifest/cache without spawning --version.
	if major := openCodeMajorVersion(context.Background(), wrapperPath); major != 2 {
		restoreGlobals()
		t.Fatalf("openCodeMajorVersion(wrapperPath) = %d, want 2", major)
	}
	// Restore package globals before Transport goroutines start reading version.
	restoreGlobals()

	// Local mock OpenAI-compatible streaming server.
	var llmCalls atomic.Int32
	mockLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		n := llmCalls.Add(1)
		reply := fmt.Sprintf("real-oc2-reply-%d", n)
		w.Header().Set("Content-Type", "text/event-stream")
		chunk1 := map[string]interface{}{
			"id":      fmt.Sprintf("chatcmpl-%d", n),
			"object":  "chat.completion.chunk",
			"created": time.Now().Unix(),
			"model":   "mock-model",
			"choices": []map[string]interface{}{
				{"index": 0, "delta": map[string]interface{}{"role": "assistant", "content": reply}, "finish_reason": nil},
			},
		}
		chunk2 := map[string]interface{}{
			"id":      fmt.Sprintf("chatcmpl-%d", n),
			"object":  "chat.completion.chunk",
			"created": time.Now().Unix(),
			"model":   "mock-model",
			"choices": []map[string]interface{}{
				{"index": 0, "delta": map[string]interface{}{}, "finish_reason": "stop"},
			},
			"usage": map[string]interface{}{"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
		}
		b1, _ := json.Marshal(chunk1)
		b2, _ := json.Marshal(chunk2)
		_, _ = fmt.Fprintf(w, "data: %s\n\ndata: %s\n\ndata: [DONE]\n\n", b1, b2)
	}))
	t.Cleanup(mockLLM.Close)

	// Tiny stdio MCP server recording every spawn PID across turns.
	mcpScript := filepath.Join(binDir, "mock_mcp.py")
	mcpLog := filepath.Join(binDir, "mcp_spawns.log")
	mcpBody := `import json, os, sys
log_path = sys.argv[1]
with open(log_path, "a") as f:
    f.write(f"pid={os.getpid()}\n")
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    mid = msg.get("id")
    if mid is None:
        continue
    method = msg.get("method", "")
    if method == "initialize":
        res = {"protocolVersion": "2024-11-05", "capabilities": {"tools": {}}, "serverInfo": {"name": "mock-mcp", "version": "1.0"}}
    elif method == "tools/list":
        res = {"tools": [{"name": "ping", "description": "ping", "inputSchema": {"type": "object", "properties": {}}}]}
    else:
        res = {}
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": mid, "result": res}) + "\n")
    sys.stdout.flush()
`
	if err := os.WriteFile(mcpScript, []byte(mcpBody), 0o755); err != nil {
		t.Fatal(err)
	}

	inlineCfg, err := json.Marshal(map[string]interface{}{
		"provider": map[string]interface{}{
			"mock": map[string]interface{}{
				"npm":  "@ai-sdk/openai-compatible",
				"name": "Mock",
				"options": map[string]interface{}{
					"baseURL": mockLLM.URL + "/v1",
					"apiKey":  "test-key",
				},
				"models": map[string]interface{}{
					"mock-model": map[string]interface{}{"name": "Mock Model"},
				},
			},
		},
		"mcp": map[string]interface{}{
			"mockmcp": map[string]interface{}{
				"type":    "local",
				"command": []string{"python3", mcpScript, mcpLog},
			},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	execDir, scratchDir := t.TempDir(), t.TempDir()
	api, inbox := startScriptedInboxServer(t, "sess-real-oc2")
	completed := make(chan TurnCompleteRequest, 8)

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	job := &ClaimedSession{
		SessionID: "sess-real-oc2",
		Title:     "Real OpenCode 2.5.1 Smoke",
		Agent: AgentExecConfig{
			Model:          "mock/mock-model",
			PermissionMode: "auto",
			Env: map[string]string{
				"OPENCODE_CONFIG_CONTENT": string(inlineCfg),
			},
		},
	}

	done := make(chan struct{})
	go func() {
		defer close(done)
		runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(api.URL, "token"),
			job, "", execDir, scratchDir,
			func(string, map[string]interface{}) {},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()

	var durations [3]time.Duration
	var results [3]TurnCompleteRequest
	for i := 0; i < 3; i++ {
		t0 := time.Now()
		inbox <- RunInboxResponse{TurnID: fmt.Sprintf("t%d", i+1), Kind: "message", Content: fmt.Sprintf("turn-%d", i+1)}
		results[i] = <-completed
		durations[i] = time.Since(t0)
		wantReply := fmt.Sprintf("real-oc2-reply-%d", i+1)
		if results[i].Status != stSucceeded || results[i].Result != wantReply {
			t.Fatalf("turn %d = %#v, want succeeded with %q", i+1, results[i], wantReply)
		}
		if results[i].RuntimeSessionID == "" || results[i].RuntimeSessionID != results[0].RuntimeSessionID {
			t.Fatalf("turn %d runtimeSessionId = %q, want %q", i+1, results[i].RuntimeSessionID, results[0].RuntimeSessionID)
		}
	}
	t.Logf("Real OpenCode 2.5.1 turn durations: turn1=%s turn2=%s turn3=%s (session=%s)",
		durations[0].Round(time.Millisecond), durations[1].Round(time.Millisecond), durations[2].Round(time.Millisecond), results[0].RuntimeSessionID)

	inbox <- RunInboxResponse{TurnID: "end1", Kind: "end"}
	<-done

	invocationsBytes, err := os.ReadFile(invokeLog)
	if err != nil {
		t.Fatalf("read invocation log: %v", err)
	}
	invocations := strings.TrimSpace(string(invocationsBytes))
	t.Logf("OpenCode 2.5.1 invocations:\n%s", invocations)
	if strings.Contains(invocations, "--version") {
		t.Fatalf("unexpected --version invocation:\n%s", invocations)
	}
	if strings.Contains(invocations, "--standalone") || strings.Contains(invocations, "--attach") {
		t.Fatalf("unexpected --standalone or --attach invocation:\n%s", invocations)
	}
	lines := strings.Split(invocations, "\n")
	if len(lines) != 4 {
		t.Fatalf("expected 4 invocations (1 serve + 3 run --server=), got %d:\n%s", len(lines), invocations)
	}
	if !strings.HasPrefix(lines[0], "serve --hostname 127.0.0.1 --port 0") {
		t.Fatalf("invocation 0 = %q, want serve", lines[0])
	}
	for i := 1; i <= 3; i++ {
		if !strings.Contains(lines[i], "run --server=http://127.0.0.1:") {
			t.Fatalf("invocation %d = %q, want run --server=http://127.0.0.1:...", i, lines[i])
		}
	}

	mcpBytes, err := os.ReadFile(mcpLog)
	if err != nil {
		t.Fatalf("read mcp spawn log: %v", err)
	}
	mcpLines := strings.Split(strings.TrimSpace(string(mcpBytes)), "\n")
	if len(mcpLines) != 1 {
		t.Fatalf("expected MCP server to spawn exactly once across 3 turns, got %d:\n%s", len(mcpLines), string(mcpBytes))
	}
	var mcpPID int
	if _, err := fmt.Sscanf(mcpLines[0], "pid=%d", &mcpPID); err == nil && mcpPID > 0 {
		waitForPIDDead(t, mcpPID, "real opencode serve MCP child")
	}
}
