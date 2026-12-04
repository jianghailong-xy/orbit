package main

// A codex thread keeps the model provider it was started on. Session 6YScLcRA5UY9etniHhj52e (2026-12-04) started on a
// configured provider — codexProviderArgs' "orbit" block — and later ran on the built-in one; from then on every turn
// failed at spawn with codex's "This chat uses model provider “orbit”, which is no longer configured", five turns in a
// row, and the session could not be used again. These hold the runner to starting a new thread instead.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCodexThreadProviderGoneMatchesOnlyThatRefusal(t *testing.T) {
	gone := &codexRPCCallError{method: "thread/resume", message: "This chat uses model provider “orbit”, which is no longer configured. Restore this provider’s configuration to continue."}
	if !codexThreadProviderGone(gone) {
		t.Fatal("codex's refusal of a thread whose provider is gone was not recognised")
	}
	if !codexThreadProviderGone(fmt.Errorf("wrapped: %w", gone)) {
		t.Fatal("a wrapped refusal was not recognised")
	}
	for _, err := range []error{
		nil,
		errors.New("This chat uses model provider “orbit”, which is no longer configured."), // not codex's answer
		&codexRPCCallError{method: "thread/resume", message: "no rollout found for thread id abc"},
		&codexRPCCallError{method: "thread/resume", message: "failed to load configuration: Cannot change this thread's model provider from `openai` to `orbit` on resume."},
		context.DeadlineExceeded,
	} {
		if codexThreadProviderGone(err) {
			t.Fatalf("%v read as a thread whose provider is gone: a resume that fails for another reason must not drop the conversation", err)
		}
	}
}

// The real engine: a thread started under the "orbit" provider block and then resumed by a process without it is
// replaced by a new thread, which is told its context was reset; the same resume with the block reopens the thread.
// No login, no network: the provider is a local stub. It skips without a codex.
func TestCodexResumeOnAProviderThatIsGoneStartsANewThread(t *testing.T) {
	if _, err := exec.LookPath("codex"); err != nil {
		t.Skip("no codex on PATH; this check needs the real engine")
	}
	api := httptest.NewServer(http.HandlerFunc(codexStubResponses))
	t.Cleanup(api.Close)
	env, home := isolatedCodexProbeEnv(t)
	env = envWithValue(env, "OPENAI_API_KEY", "sk-orbit-probe")
	dir := t.TempDir()
	custom := map[string]string{"OPENAI_BASE_URL": api.URL + "/v1", "OPENAI_API_KEY": "sk-orbit-probe"}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	// The thread is started, and answered once, on the configured provider.
	first := &ClaimedSession{SessionID: "provider-gone-probe", Agent: AgentExecConfig{Env: custom}}
	app := startCodexProbeAppServer(t, first, home, env)
	original, replaced, err := app.startOrResumeThread(ctx, first, dir, dir)
	if err != nil || replaced || original == "" {
		t.Fatalf("thread/start on the configured provider = %q, replaced %v, %v", original, replaced, err)
	}
	if _, err := app.request(ctx, "turn/start", codexTurnParams(original, first, dir, dir, "probe-turn", "Say DONE.", nil, codexTurnContextOptions{})); err != nil {
		t.Fatalf("turn/start: %v", err)
	}
	waitCodexProbeNotification(t, ctx, app, "turn/completed")
	app.close()

	// With the block, the thread reopens as it was: the control for what follows.
	again := &ClaimedSession{SessionID: first.SessionID, RuntimeSessionID: original, Agent: AgentExecConfig{Env: custom}}
	app = startCodexProbeAppServer(t, again, home, env)
	resumed, replaced, err := app.startOrResumeThread(ctx, again, dir, dir)
	app.close()
	if err != nil || replaced || resumed != original {
		t.Fatalf("resume with the provider still configured = %q, replaced %v, %v; want %q", resumed, replaced, err, original)
	}

	// On the built-in provider, codex refuses the thread; the session goes on in a new one.
	builtin := &ClaimedSession{SessionID: first.SessionID, RuntimeSessionID: original}
	app = startCodexProbeAppServer(t, builtin, home, env)
	defer app.close()
	got, replaced, err := app.startOrResumeThread(ctx, builtin, dir, dir)
	if err != nil {
		t.Fatalf("resume after the provider is gone failed the session: %v", err)
	}
	if !replaced || got == "" || got == original {
		t.Fatalf("resume after the provider is gone = %q, replaced %v; want a new thread in place of %q", got, replaced, original)
	}
	if prompt := app.turnPrompt("Continue.", true); !strings.HasPrefix(prompt, orbitContextResetNote) {
		t.Fatalf("the first turn on the new thread = %q; want it led by the context-reset note", prompt)
	}
}

// startCodexProbeAppServer runs production's app-server argv (without the Orbit MCP server) on the real codex and wires
// it to a codexAppServer the way startCodexAppServer does, then initializes it.
func startCodexProbeAppServer(t *testing.T, job *ClaimedSession, home string, env []string) *codexAppServer {
	t.Helper()
	exe, _ := exec.LookPath("codex")
	procCtx, cancel := context.WithCancel(context.Background())
	cmd := exec.Command(exe, codexAppServerCommandArgs(job, filepath.Join(home, "state"), "")...)
	configureCodexProbeProcess(cmd)
	cmd.Env = env
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stderr = io.Discard
	if err := cmd.Start(); err != nil {
		t.Fatalf("starting codex app-server: %v", err)
	}
	app := &codexAppServer{
		cmd: cmd, ctx: procCtx, cancel: cancel, stdin: stdin,
		emit:          func(string, map[string]interface{}) {},
		pending:       map[string]chan codexRPCMessage{},
		notifications: make(chan codexRPCMessage, 256),
		done:          make(chan struct{}),
	}
	app.ioWg.Add(1)
	go func() {
		defer app.ioWg.Done()
		app.readLoop(stdout)
	}()
	t.Cleanup(func() { _ = stopCodexProbeProcess(cmd, stdin) })
	initCtx, done := context.WithTimeout(context.Background(), 90*time.Second)
	defer done()
	if err := app.initialize(initCtx); err != nil {
		t.Fatalf("initialize: %v", err)
	}
	return app
}

func waitCodexProbeNotification(t *testing.T, ctx context.Context, app *codexAppServer, method string) {
	t.Helper()
	for {
		select {
		case msg := <-app.notifications:
			if msg.Method == method {
				return
			}
		case <-ctx.Done():
			t.Fatalf("no %s before the deadline", method)
		}
	}
}

// codexStubResponses answers every Responses API call with one short assistant message, so a turn completes and its
// thread is written to disk.
func codexStubResponses(w http.ResponseWriter, r *http.Request) {
	_, _ = io.ReadAll(r.Body)
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	for _, event := range []map[string]interface{}{
		{"type": "response.created", "response": map[string]interface{}{"id": "resp-1"}},
		{"type": "response.output_item.done", "item": map[string]interface{}{
			"type": "message", "role": "assistant", "id": "msg-1",
			"content": []interface{}{map[string]interface{}{"type": "output_text", "text": "DONE"}},
		}},
		{"type": "response.completed", "response": map[string]interface{}{
			"id": "resp-1", "usage": map[string]interface{}{"input_tokens": 1, "output_tokens": 1, "total_tokens": 2},
		}},
	} {
		b, _ := json.Marshal(event)
		_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event["type"], b)
	}
}
