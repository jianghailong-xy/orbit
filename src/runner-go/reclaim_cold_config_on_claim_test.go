//go:build linux || darwin

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// A session a restarted runner keeps cold is reclaimed with its scalars alone when the runner declares
// reclaimColdConfigOnClaimV1: no tools, no prompts, no env. Its supervisor starts from that row, and what the
// session runs with arrives in its claim. These tests drive the real supervisor (runInteractiveSession) the way
// runLoop starts a cold reclaim row (startSession with initiallyActive false) and later hands it a claim
// (sessionPool.activatePrepared).

const coldClaimSessionUUID = "77777777-8888-4999-8aaa-bbbbbbbbbbbb"

// coldReclaimRow is an AWAITING_INPUT session as a capable runner is reclaimed it: provider, model and mode, and
// no env.
func coldReclaimRow() *ClaimedSession {
	return &ClaimedSession{
		SessionID:   "sess-cold-claim",
		SessionUUID: coldClaimSessionUUID,
		Title:       "cold after the restart",
		Provider:    providerClaude,
		Agent:       AgentExecConfig{Provider: providerClaude, Model: "claude-opus-5", PermissionMode: "auto"},
		// What runLoop's startSession marks a row it starts cold with.
		configOnClaim: true,
	}
}

// backgroundTaskReported reports whether the control plane holds a background_task event for toolUseID.
func (s *regionStub) backgroundTaskReported(toolUseID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, e := range s.events {
		if e.Type == evBackgroundTask && e.Payload["toolUseId"] == toolUseID {
			return true
		}
	}
	return false
}

// writeTranscriptNotification writes a Claude transcript of the session under configDir holding one finished
// background shell's <task-notification>, which the transcript watcher reports as a background_task.
func writeTranscriptNotification(t *testing.T, configDir, toolUseID string) {
	t.Helper()
	dir := filepath.Join(configDir, "projects", "-work")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	line := jsonlLine(t, taskNotif("b"+toolUseID, toolUseID, "completed"))
	if err := os.WriteFile(filepath.Join(dir, coldClaimSessionUUID+".jsonl"), []byte(line), 0o644); err != nil {
		t.Fatal(err)
	}
}

// After a restart, a cold Claude session's claim names a machine Claude account and an env the reclaim row did not
// carry. A bg_run job started after the claim runs with the claim's env, and the transcript watcher reads the
// account's directory, not the runner's own.
func TestAColdSessionsJobsAndTranscriptWatcherFollowItsClaim(t *testing.T) {
	ownDir := isolateClaudeRegionEnv(t)
	// A short home: the session's socket path has to fit a unix socket's (bgSocketPathCap).
	orbitHome, err := os.MkdirTemp("", "orbit-cold")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(orbitHome) })
	if err := os.Chmod(orbitHome, machineHomePerm); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ORBIT_HOME", orbitHome)
	stub := newRegionStub(t, regionAnswerNotFound)
	fake := newFakeClaude(t,
		fakeStep{Await: "user"}, fakeStep{Emit: "replay_user"}, fakeStep{Emit: "system_init"},
		fakeStep{Emit: "assistant", Text: "renamed it"}, fakeStep{Emit: "result", Text: "renamed it"},
	)
	t.Setenv("PATH", fake.Dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	account := filepath.Join(os.Getenv("ORBIT_HOME"), "claude-accounts", "work")
	if err := os.MkdirAll(account, 0o700); err != nil {
		t.Fatal(err)
	}
	// One finished shell in each directory: which of them is reported says which directory is watched.
	writeTranscriptNotification(t, ownDir, "toolu_own")
	writeTranscriptNotification(t, account, "toolu_account")

	reclaimed := coldReclaimRow()
	pool := newSessionPool(2)
	ctx, cancel := context.WithCancel(context.Background())
	live, added := pool.register(reclaimed, cancel, false)
	if !added {
		t.Fatal("the reclaimed session was not registered")
	}
	execDir := t.TempDir()
	done := make(chan struct{})
	go func() {
		defer close(done)
		runInteractiveSession(NewTransport(stub.server.URL, "runner-token"), reclaimed, ctx, context.Background(), execDir, nil, pool, live)
		pool.finish(live)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(30 * time.Second):
			t.Error("the supervisor did not return after its session was cancelled")
		}
	})

	// Cold, before any claim: the row names no account, so the runner's own directory is the one watched.
	waitUntil(t, func() bool { return stub.backgroundTaskReported("toolu_own") },
		"the cold supervisor never watched the runner's own transcript directory")
	if stub.backgroundTaskReported("toolu_account") {
		t.Fatal("the account's transcript was read before any claim named the account")
	}

	// The next message's claim, as runLoop hands it over, with the env the reclaim row was sent without.
	claim := *reclaimed
	claim.configOnClaim = false
	claim.Agent.Env = map[string]string{
		"CLAUDE_CONFIG_DIR": account,
		"ANTHROPIC_API_KEY": "test",
		"ORBIT_CLAIM_MARK":  "from-the-claim",
		fakeSpawnProbeEnv:   "claim",
	}
	stub.mu.Lock()
	stub.inbox = append(stub.inbox, RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "rename the widget"})
	stub.mu.Unlock()
	if _, ok := pool.activatePrepared(&claim, nil); !ok {
		t.Fatal("the claim did not activate the cold session")
	}
	waitUntil(t, func() bool {
		stub.mu.Lock()
		defer stub.mu.Unlock()
		return len(stub.settled) > 0
	}, "turn-1 was never settled")
	if spawns := fake.Spawns(); len(spawns) != 1 || spawns[0].Probe != "claim" {
		t.Fatalf("spawns = %+v, want one engine started on the claim's env", spawns)
	}

	// The watcher now reads the account the claim names.
	waitUntil(t, func() bool { return stub.backgroundTaskReported("toolu_account") },
		"the transcript in the claim's Claude account was never watched")

	// A job the agent starts after the claim, over the session's own socket as its `orbit mcp` does.
	token, err := os.ReadFile(bgTokenPath(reclaimed.SessionID))
	if err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(execDir, "job-env.txt")
	if _, err := bgSocketCall(bgSocketPath(reclaimed.SessionID), strings.TrimSpace(string(token)), "run", map[string]interface{}{
		"command":     `printf '%s\n%s\n' "$ORBIT_CLAIM_MARK" "$CLAUDE_CONFIG_DIR" > ` + shellQuote(out) + `.tmp && mv ` + shellQuote(out) + `.tmp ` + shellQuote(out),
		"kind":        bgKindJob,
		"description": "print the env",
	}); err != nil {
		t.Fatalf("bg_run after the claim: %v", err)
	}
	var got []byte
	waitUntil(t, func() bool {
		got, err = os.ReadFile(out)
		return err == nil
	}, "the job never wrote its env")
	if want := "from-the-claim\n" + account + "\n"; string(got) != want {
		t.Fatalf("the job ran with %q, want the claim's env %q", got, want)
	}
}

// Before its claim, a cold row's env names no account: the record keeps the accounts it names, which a removal reads,
// until a write from the claim moves them.
func TestAColdRowKeepsTheAccountsItsRecordNames(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	scratch, execDir := t.TempDir(), t.TempDir()
	cursorAccount := filepath.Join(os.Getenv("ORBIT_HOME"), "cursor-accounts", "work")
	// The record the session's last run on this runner left: on an added Cursor CLI account.
	seed, err := json.Marshal(sessionMeta{Provider: providerCursor, CursorAccountDir: cursorAccount, WorkDir: execDir})
	if err != nil {
		t.Fatal(err)
	}
	if err := writeFileAtomically(filepath.Join(scratch, "meta.json"), seed, 0o644); err != nil {
		t.Fatal(err)
	}

	reclaimed := &ClaimedSession{
		SessionID: "sess-cold-cursor", Provider: providerCursor,
		Agent: AgentExecConfig{Provider: providerCursor}, configOnClaim: true,
	}
	writeSessionMeta(scratch, reclaimed, execDir)
	if meta := readSessionMeta(filepath.Join(scratch, "meta.json")); meta == nil || meta.CursorAccountDir != cursorAccount {
		t.Fatalf("the cold row's write recorded %+v, want the account %q kept", meta, cursorAccount)
	}

	// The claim's write is the session's own: a claim on Default takes the account out of the record.
	claim := *reclaimed
	claim.configOnClaim = false
	writeSessionMeta(scratch, &claim, execDir)
	if meta := readSessionMeta(filepath.Join(scratch, "meta.json")); meta == nil || meta.CursorAccountDir != "" {
		t.Fatalf("the claim's write on Default recorded %+v, want no account", meta)
	}
}

// lockedBgEvents collects the background_task events a tailer emits from its own goroutines.
type lockedBgEvents struct {
	mu  sync.Mutex
	ids []string
}

func (e *lockedBgEvents) emit(eventType string, payload map[string]interface{}) {
	if eventType != evBackgroundTask {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.ids = append(e.ids, asString(payload["toolUseId"]))
}

func (e *lockedBgEvents) has(id string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return slices.Contains(e.ids, id)
}

// A watcher started again for the directory it reads is left running; for another it is replaced, and the
// directory it read is no longer read.
func TestTheTranscriptWatcherRestartsOnlyForAnotherDirectory(t *testing.T) {
	events := &lockedBgEvents{}
	bg := newBgTailer(context.Background(), events.emit, nil)
	defer bg.stopAll()
	a, b := t.TempDir(), t.TempDir()
	writeTranscriptNotification(t, a, "toolu_a")
	writeTranscriptNotification(t, b, "toolu_b")

	bg.startTranscriptWatcher(coldClaimSessionUUID, a)
	waitUntil(t, func() bool { return events.has("toolu_a") }, "the first directory was never read")
	bg.mu.Lock()
	running := bg.stopTranscriptWatch
	bg.mu.Unlock()
	bg.startTranscriptWatcher(coldClaimSessionUUID, a)
	bg.mu.Lock()
	kept := fmt.Sprintf("%p", bg.stopTranscriptWatch) == fmt.Sprintf("%p", running)
	bg.mu.Unlock()
	if !kept {
		t.Fatal("the watcher of the same directory was replaced")
	}

	bg.startTranscriptWatcher(coldClaimSessionUUID, b)
	waitUntil(t, func() bool { return events.has("toolu_b") }, "the second directory was never read")
	// A shell that finishes in the first directory now is not reported: nothing watches it any more.
	path := filepath.Join(a, "projects", "-work", coldClaimSessionUUID+".jsonl")
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.WriteString(jsonlLine(t, taskNotif("blate", "toolu_a_late", "completed")))
	f.Close()
	time.Sleep(bgPollInterval + 500*time.Millisecond)
	if events.has("toolu_a_late") {
		t.Fatal("the replaced watcher still reads the first directory")
	}
}
