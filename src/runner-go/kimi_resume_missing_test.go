package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// kimiHomeWithConversation is a Kimi home holding the fake's conversation on disk, as kimiSessionDirIn reads it.
func kimiHomeWithConversation(t *testing.T) (home, dir string) {
	t.Helper()
	home = t.TempDir()
	dir = filepath.Join(home, "sessions", "b", fakeKimiACPSession)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "state.json"), []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	return home, dir
}

func waitKimiRunEnd(t *testing.T, h *kimiServerTestHarness) string {
	t.Helper()
	select {
	case status := <-h.done:
		return status
	case <-time.After(15 * time.Second):
		t.Fatal("the Kimi run did not end")
		return ""
	}
}

// Kimi misses a conversation whose files are on disk, and finds it once restarted: the turn runs as usual.
func TestKimiServerResumeMissingOnceThenFound(t *testing.T) {
	fake := newFakeKimiEngine(t, map[string]interface{}{
		"sessionUpdate": "agent_message_chunk",
		"content":       map[string]interface{}{"type": "text", "text": "RESUMED_AFTER_RESTART"},
	}).withMissingLookups(1)
	home, _ := kimiHomeWithConversation(t)
	h := startFakeKimiServerHarnessFor(t, fake, "auto", home, fakeKimiACPSession, true)
	defer h.endAndWait()

	h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "continue"}
	c := h.waitCompletion(10 * time.Second)
	if c.TurnID != "turn-1" || c.Status != stSucceeded || !strings.Contains(c.Result, "RESUMED_AFTER_RESTART") {
		t.Fatalf("turn = %+v, want it to succeed after the restart", c)
	}
	if got := fake.starts(); got != "2" {
		t.Fatalf("kimi server started %s times, want 2 (one restart)", got)
	}
	if got := fake.lookups(); got != "2" {
		t.Fatalf("conversation looked up %s times, want 2", got)
	}
}

// Kimi never finds a conversation whose files are on disk: after one restart, the next message fails as no engine
// turn ran — the shape the control plane re-sends on its retry ladder — saying the files are there, and the run ends.
func TestKimiServerResumeAlwaysMissingWithFilesPresentEndsRetryable(t *testing.T) {
	fake := newFakeKimiEngine(t).withMissingLookups(-1)
	home, dir := kimiHomeWithConversation(t)
	h := startFakeKimiServerHarnessFor(t, fake, "auto", home, fakeKimiACPSession, true)

	h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "continue"}
	c := h.waitCompletion(10 * time.Second)
	if c.TurnID != "turn-1" || c.Status != stFailed {
		t.Fatalf("turn = %+v, want it failed", c)
	}
	if c.NumTurns != 0 || c.CostUsd != 0 {
		t.Fatalf("turn reported numTurns=%d costUsd=%v, want 0 and 0: no engine turn ran, which is what arms the retry", c.NumTurns, c.CostUsd)
	}
	if c.Admission == nil || !*c.Admission {
		t.Fatalf("admission = %v, want true: Kimi produced nothing", c.Admission)
	}
	if c.Failure != nil {
		t.Fatalf("failure = %+v, want none: this is no account's or provider's fault", c.Failure)
	}
	for _, want := range []string{fakeKimiACPSession, "files are on this machine", dir, "try again"} {
		if !strings.Contains(c.Error, want) {
			t.Fatalf("error = %q, want it to contain %q", c.Error, want)
		}
	}
	if status := waitKimiRunEnd(t, h); status != stFailed {
		t.Fatalf("run ended %q, want %q", status, stFailed)
	}
	if got := fake.starts(); got != "2" {
		t.Fatalf("kimi server started %s times, want 2 (exactly one restart)", got)
	}
	if got := fake.prompts(); got != "" {
		t.Fatalf("kimi was sent %s prompts, want none", got)
	}
}

// The conversation's files are gone: nothing is restarted or re-sent, and the run ends saying so.
func TestKimiServerResumeFilesGoneEndsWithoutRetry(t *testing.T) {
	fake := newFakeKimiEngine(t).withMissingLookups(-1)
	home := t.TempDir()
	h := startFakeKimiServerHarnessFor(t, fake, "auto", home, fakeKimiACPSession, false)

	if status := waitKimiRunEnd(t, h); status != stFailed {
		t.Fatalf("run ended %q, want %q", status, stFailed)
	}
	select {
	case c := <-h.completions:
		t.Fatalf("turn completed %+v; want no turn taken, so nothing is re-sent", c)
	default:
	}
	var msg string
	h.evMu.Lock()
	for _, e := range h.events {
		if e.typ == evError {
			msg, _ = e.payload["message"].(string)
		}
	}
	h.evMu.Unlock()
	for _, want := range []string{fakeKimiACPSession, "no longer on this machine", filepath.Join(home, "sessions"), "Start a new session"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("error = %q, want it to contain %q", msg, want)
		}
	}
	if got := fake.starts(); got != "1" {
		t.Fatalf("kimi server started %s times, want 1 (no restart)", got)
	}
	if got := fake.lookups(); got != "1" {
		t.Fatalf("conversation looked up %s times, want 1", got)
	}
}
