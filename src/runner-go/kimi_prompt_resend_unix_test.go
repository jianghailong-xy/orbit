//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// kimiServerChildPID is the pid of the `kimi server` this test process started, read off /proc. Kimi rewrites its
// argv (to "kimi-code"), so it is found by its process name.
func kimiServerChildPID(t *testing.T) int {
	t.Helper()
	stats, _ := filepath.Glob("/proc/[0-9]*/stat")
	self := os.Getpid()
	for _, stat := range stats {
		raw, err := os.ReadFile(stat)
		if err != nil {
			continue
		}
		// pid (comm) state ppid ...: comm may hold spaces, so read past its closing parenthesis.
		fields := strings.Fields(string(raw[strings.LastIndexByte(string(raw), ')')+1:]))
		if len(fields) < 2 || fields[1] != strconv.Itoa(self) {
			continue
		}
		pid, _ := strconv.Atoi(filepath.Base(filepath.Dir(stat)))
		comm, _ := os.ReadFile(filepath.Join(filepath.Dir(stat), "comm"))
		if strings.HasPrefix(strings.TrimSpace(string(comm)), "kimi") {
			return pid
		}
	}
	t.Fatal("no `kimi server` child of this test process found in /proc")
	return 0
}

// (4) A real Kimi paused past several waits for its answer, then resumed: the prompt it was sent again under the
// same id runs once, with one model call, and the turn succeeds.
func TestKimiServerRealPausedPastThePromptWaitRunsThePromptOnce(t *testing.T) {
	requireRealKimiCLI(t)
	withShortPromptWaits(t, 2*time.Second, time.Minute)
	sent := withRecordedKimiPrompts(t)
	llm := newKimiMockLLMServer(t)
	llm.push(kimiMockTextReply("ANSWERED_ONCE", ""))
	h := startRealKimiServerHarness(t, llm, t.TempDir(), t.TempDir(), "", "auto")
	defer h.endAndWait()

	pid := kimiServerChildPID(t)
	pgid, err := syscall.Getpgid(pid)
	if err != nil || pgid != pid {
		t.Fatalf("kimi server %d is not the leader of its own process group (pgid %d, %v)", pid, pgid, err)
	}
	if err := syscall.Kill(-pgid, syscall.SIGSTOP); err != nil {
		t.Fatal(err)
	}
	resumed := false
	resume := func() {
		if !resumed {
			resumed = true
			_ = syscall.Kill(-pgid, syscall.SIGCONT)
		}
	}
	defer resume()

	h.inbox <- RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "say it once"}
	// Kimi's own heartbeat closes a connection silent for 20 s, so the pause stays below that.
	time.Sleep(3*kimiServerPromptTimeout + time.Second)
	resume()

	got := h.waitCompletion(45 * time.Second)
	if got.TurnID != "turn-1" || got.Status != stSucceeded || !strings.Contains(got.Result, "ANSWERED_ONCE") {
		t.Fatalf("completion = %+v, want turn-1 succeeded with ANSWERED_ONCE", got)
	}
	if n := llm.callCount(); n != 1 {
		t.Errorf("model calls = %d, want exactly 1", n)
	}
	for i, r := range sent.requests() {
		t.Logf("answered request %d: %s prompt_id=%s code=%d", i+1, r.route, r.promptID, r.code)
		if r.route != "prompts" || r.promptID != "turn-1" || r.code != 0 {
			t.Errorf("answered request %d = %+v, want POST .../prompts turn-1 answered 0", i+1, r)
		}
	}
	if len(sent.requests()) == 0 {
		t.Error("no POST .../prompts was answered")
	}
}
