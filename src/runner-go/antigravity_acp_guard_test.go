//go:build linux || darwin

package main

// The .agents guard on every agy an ACP session starts, against a scripted `agy acp`: TestMain re-enters this
// binary as the child when fakeAgyACPDirEnv is set (the fake_kimi_acp_test.go pattern), so the runner's
// exec.CommandContext("agy", "acp", …) lands here. Each start appends its argv to spawns.log; an exit-on-prompt
// file has the next prompt end the process without an answer, and is spent by doing so. Each prompt it is sent
// appends a line to prompts.log.

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

const fakeAgyACPDirEnv = "ORBIT_FAKE_AGY_ACP_DIR"

func runFakeAgyACP(dir string) int {
	if len(os.Args) < 2 || os.Args[1] != "acp" {
		return 0 // a models or version probe: nothing to say
	}
	if f, err := os.OpenFile(filepath.Join(dir, "spawns.log"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644); err == nil {
		_, _ = fmt.Fprintln(f, strings.Join(os.Args[1:], " "))
		_ = f.Close()
	}
	var mu sync.Mutex
	out := bufio.NewWriter(os.Stdout)
	write := func(msg map[string]interface{}) {
		mu.Lock()
		defer mu.Unlock()
		msg["jsonrpc"] = "2.0"
		if line, err := json.Marshal(msg); err == nil {
			_, _ = out.Write(append(line, '\n'))
			_ = out.Flush()
		}
	}
	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		var msg map[string]interface{}
		if json.Unmarshal(sc.Bytes(), &msg) != nil {
			continue
		}
		id, ok := msg["id"]
		if !ok {
			continue
		}
		result := map[string]interface{}{}
		switch msg["method"] {
		case "initialize":
			result["protocolVersion"] = 1
		case "session/new", "session/resume":
			result["sessionId"] = "agy-fake-session"
		case "session/prompt":
			if f, err := os.OpenFile(filepath.Join(dir, "prompts.log"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644); err == nil {
				_, _ = fmt.Fprintln(f, "prompt")
				_ = f.Close()
			}
			if f, err := os.OpenFile(filepath.Join(dir, "prompt-params.jsonl"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644); err == nil {
				_ = json.NewEncoder(f).Encode(msg["params"])
				_ = f.Close()
			}
			if os.Remove(filepath.Join(dir, "exit-on-prompt")) == nil {
				return 1
			}
			write(map[string]interface{}{"method": "session/update", "params": map[string]interface{}{
				"sessionId": "agy-fake-session",
				"update": map[string]interface{}{"sessionUpdate": "agent_message_chunk",
					"content": map[string]interface{}{"type": "text", "text": "done"}},
			}})
			result["stopReason"] = "end_turn"
		}
		write(map[string]interface{}{"id": id, "result": result})
	}
	return 0
}

// newFakeAgyACPHarness is newAgyACPHarness with the scripted agy first on PATH.
func newFakeAgyACPHarness(t *testing.T) (*agyACPHarness, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake agy is a POSIX shell shim")
	}
	base := t.TempDir()
	binDir, rec := filepath.Join(base, "bin"), filepath.Join(base, "rec")
	for _, d := range []string{binDir, rec} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	shim := "#!/bin/sh\n" + fakeAgyACPDirEnv + "='" + rec + "' exec '" + self + "' \"$@\"\n"
	if err := os.WriteFile(filepath.Join(binDir, agyExecutable), []byte(shim), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	return newAgyACPHarness(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNotFound) }), rec
}

func fakeAgySpawns(t *testing.T, rec string) []string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(rec, "spawns.log"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(data)) == "" {
		return nil
	}
	return strings.Split(strings.TrimSpace(string(data)), "\n")
}

func writeAgentsHooks(t *testing.T, execDir string) string {
	t.Helper()
	dir := filepath.Join(execDir, ".agents")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "hooks.json")
	if err := os.WriteFile(path, []byte(`{}`), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

// The refusal a turn ends on: the guard's own text, as the turn's error and as the error event it emits.
func requireGuardRefusal(t *testing.T, h *agyACPHarness, got TurnCompleteRequest, turnID string) {
	t.Helper()
	want := guardAntigravityProjectConfig(h.execDir, "auto")
	if want == nil {
		t.Fatal("the guard lets Auto start on this checkout")
	}
	if got.TurnID != turnID || got.Status != stFailed || got.Error != want.Error() || got.FailureCode != failureCodeWorkDirUnusable {
		t.Fatalf("turn %s ended %s with %q (code %q), want %s refused with %q", got.TurnID, got.Status, got.Error, got.FailureCode, turnID, want.Error())
	}
	for _, ev := range h.snapshotEvents() {
		if ev.turnID == turnID && ev.kind == evError && ev.payload["message"] == want.Error() && ev.payload[failureCodeKey] == failureCodeWorkDirUnusable {
			return
		}
	}
	t.Fatalf("turn %s emitted no error event with the guard's text and code", turnID)
}

// A session started in Bypass on a checkout with .agents/hooks.json, then switched to Auto, starts no agy on its
// next turn: the turn fails with the guard's refusal, and the session goes on — back in Bypass it runs again.
func TestAntigravityACPGuardsTheRespawnAfterAModeReload(t *testing.T) {
	h, rec := newFakeAgyACPHarness(t)
	writeAgentsHooks(t, h.execDir)
	_, done := h.start(h.job("s-guard-reload", "bypassPermissions", ""))

	h.inbox <- RunInboxResponse{Kind: "message", TurnID: "t1", Content: "hi"}
	if c := h.nextCompletion(10 * time.Second); c.TurnID != "t1" || c.Status != stSucceeded {
		t.Fatalf("Bypass turn = %+v, want t1 succeeded", c)
	}
	if spawns := fakeAgySpawns(t, rec); len(spawns) != 1 || !strings.Contains(spawns[0], "--dangerously-skip-permissions") {
		t.Fatalf("spawns = %q, want one Bypass agy", spawns)
	}

	h.inbox <- RunInboxResponse{TurnID: "r1", Kind: "reload", Content: `{"permissionMode":"auto"}`}
	h.inbox <- RunInboxResponse{Kind: "message", TurnID: "t2", Content: "again"}
	requireGuardRefusal(t, h, h.nextCompletion(10*time.Second), "t2")
	if spawns := fakeAgySpawns(t, rec); len(spawns) != 1 {
		t.Fatalf("spawns = %q, want no agy started in Auto", spawns)
	}
	select {
	case <-done:
		t.Fatal("the refusal ended the session; it should fail only the turn")
	default:
	}

	h.inbox <- RunInboxResponse{TurnID: "r2", Kind: "reload", Content: `{"permissionMode":"bypassPermissions"}`}
	h.inbox <- RunInboxResponse{Kind: "message", TurnID: "t3", Content: "and again"}
	if c := h.nextCompletion(10 * time.Second); c.TurnID != "t3" || c.Status != stSucceeded || c.FailureCode != "" {
		t.Fatalf("turn back in Bypass = %+v, want t3 succeeded", c)
	}
	if spawns := fakeAgySpawns(t, rec); len(spawns) != 2 {
		t.Fatalf("spawns = %q, want a second Bypass agy", spawns)
	}
}

// A move onto Default carries an empty environment, and agy reads its sign-in as it starts: the next turn runs on
// a new agy, while a reload that carries no environment keeps the running one.
func TestAntigravityACPMoveToDefaultStartsANewAgy(t *testing.T) {
	h, rec := newFakeAgyACPHarness(t)
	h.start(h.job("s-to-default", "bypassPermissions", ""))
	turn := func(id string, spawns int) {
		t.Helper()
		h.inbox <- RunInboxResponse{Kind: "message", TurnID: id, Content: "hi"}
		if c := h.nextCompletion(10 * time.Second); c.TurnID != id || c.Status != stSucceeded {
			t.Fatalf("turn = %+v, want %s succeeded", c, id)
		}
		if got := fakeAgySpawns(t, rec); len(got) != spawns {
			t.Fatalf("after %s: spawns = %q, want %d", id, got, spawns)
		}
	}
	turn("t1", 1)
	h.inbox <- RunInboxResponse{TurnID: "r1", Kind: "reload", Content: `{}`}
	turn("t2", 1)
	h.inbox <- RunInboxResponse{TurnID: "r2", Kind: "reload", Content: `{"provider":"antigravity"}`, Env: map[string]string{}}
	turn("t3", 2)
}

// agy exits mid-turn in Auto, and .agents/hooks.json appears before the next message: the agy that turn would start
// is refused.
func TestAntigravityACPGuardsTheRespawnAfterAgyExits(t *testing.T) {
	h, rec := newFakeAgyACPHarness(t)
	if err := os.WriteFile(filepath.Join(rec, "exit-on-prompt"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	_, done := h.start(h.job("s-guard-exit", "auto", ""))

	h.inbox <- RunInboxResponse{Kind: "message", TurnID: "t1", Content: "hi"}
	if c := h.nextCompletion(10 * time.Second); c.TurnID != "t1" || c.Status != stFailed || c.FailureCode != failureCodeEngineExited || c.NothingRan != nil {
		t.Fatalf("turn agy exited in = %+v, want t1 failed as an exit, its admission to decide the re-send", c)
	}
	writeAgentsHooks(t, h.execDir)

	h.inbox <- RunInboxResponse{Kind: "message", TurnID: "t2", Content: "again"}
	requireGuardRefusal(t, h, h.nextCompletion(10*time.Second), "t2")
	if spawns := fakeAgySpawns(t, rec); len(spawns) != 1 {
		t.Fatalf("spawns = %q, want no agy started after the exit", spawns)
	}
	select {
	case <-done:
		t.Fatal("the refusal ended the session; it should fail only the turn")
	default:
	}
}

// The first agy is guarded too: Auto on a checkout with .agents/hooks.json never starts one and the session fails
// with the guard's text, while Bypass starts.
func TestAntigravityACPGuardsTheFirstSpawn(t *testing.T) {
	h, rec := newFakeAgyACPHarness(t)
	path := writeAgentsHooks(t, h.execDir)
	_, done := h.start(h.job("s-guard-first", "auto", ""))
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("the Auto session did not end")
	}
	if spawns := fakeAgySpawns(t, rec); len(spawns) != 0 {
		t.Fatalf("spawns = %q, want none", spawns)
	}
	want := guardAntigravityProjectConfig(h.execDir, "auto").Error()
	found := false
	for _, ev := range h.snapshotEvents() {
		found = found || (ev.kind == evError && ev.payload["message"] == want && ev.payload[failureCodeKey] == failureCodeWorkDirUnusable)
	}
	if !found || !strings.Contains(want, path) {
		t.Fatalf("no error event %q naming %s", want, path)
	}

	h2, rec2 := newFakeAgyACPHarness(t)
	writeAgentsHooks(t, h2.execDir)
	h2.start(h2.job("s-guard-bypass", "bypassPermissions", ""))
	h2.inbox <- RunInboxResponse{Kind: "message", TurnID: "t1", Content: "hi"}
	if c := h2.nextCompletion(10 * time.Second); c.TurnID != "t1" || c.Status != stSucceeded {
		t.Fatalf("Bypass turn = %+v, want t1 succeeded", c)
	}
	if spawns := fakeAgySpawns(t, rec2); len(spawns) != 1 {
		t.Fatalf("spawns = %q, want one Bypass agy", spawns)
	}
}
