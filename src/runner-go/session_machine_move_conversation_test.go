package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

// notLeftBehind fails on any of what the notes say of a move that leaves the code in the old workspace.
func notLeftBehind(t *testing.T, note string) {
	t.Helper()
	for _, false_ := range []string{"in that workspace", "previous workspace", "may not be present here", "moved here from the workspace"} {
		if strings.Contains(note, false_) {
			t.Errorf("after a machine switch the note says %q: %s", false_, note)
		}
	}
}

// What a handoff engine reads after a machine switch: the machine it came from, and the branch that came along.
func TestHandoffNoteAfterAMachineMoveSaysTheBranchCameAlong(t *testing.T) {
	var claim ClaimedSession
	if err := json.Unmarshal([]byte(`{"sessionId":"s","seedFromRecord":{"machine":"wikova","branch":"orbit/ledger"}}`), &claim); err != nil {
		t.Fatal(err)
	}
	msgs, _, _ := replayMessagesFromEvents(handoffHistory(2))
	out, _ := renderSessionHandoff(msgs, claim.SeedFromRecord, 6000, func([]replayMessage) string { return "" })
	note, _, _ := handoffParts(t, out)
	t.Log(note)
	for _, want := range []string{
		`moved here from another machine of the same workspace, "wikova"`,
		"The session's branch orbit/ledger came along and is checked out here",
		"uncommitted on the other machine now committed on it",
		"Files git ignores were left on the other machine",
		"this is the first message of a new conversation",
		"re-read files before relying on what the record says",
	} {
		if !strings.Contains(note, want) {
			t.Errorf("the note does not say %q: %s", want, note)
		}
	}
	notLeftBehind(t, note)
}

// A Claude session switched to this machine, on its first stay and on a return: the conversation is rebuilt from Orbit's
// record, never resumed from what an earlier stay left here, and it opens with a note that is true of its branch.
func TestMachineMoveRebuildsTheClaudeConversation(t *testing.T) {
	for _, returning := range []bool{false, true} {
		t.Run(map[bool]string{false: "first stay", true: "return"}[returning], func(t *testing.T) {
			t.Setenv("ORBIT_HOME", t.TempDir())
			t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
			execDir := t.TempDir()
			job := moveJob()
			job.Resume, job.MaxSeq = true, 4
			path, err := claudeTranscriptPath(execDir, job.SessionUUID)
			if err != nil {
				t.Fatal(err)
			}
			scratch := runDir(job.SessionID)
			if err := os.MkdirAll(scratch, 0o755); err != nil {
				t.Fatal(err)
			}
			if returning {
				first := *job
				first.Resume, first.MaxSeq = false, 0
				writeSessionMeta(scratch, &first, execDir)
				putFile(t, path, moveTranscript(t, job.SessionUUID, execDir, "rename the widget", "done"), time.Now())
			}
			events := []StoredEvent{
				ev(1, evUser, map[string]interface{}{"text": "rename the widget"}),
				ev(2, evAssistant, map[string]interface{}{"text": "done"}),
				ev(3, evUser, map[string]interface{}{"text": "said on the other machine"}),
				ev(4, evAssistant, map[string]interface{}{"text": "answered on the other machine"}),
			}
			failing := true
			api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if failing {
					http.Error(w, "down", http.StatusBadGateway)
					return
				}
				_ = json.NewEncoder(w).Encode(StoredEventsResponse{Events: events})
			}))
			t.Cleanup(api.Close)
			ensure := func() string {
				t.Helper()
				if !ensureClaudeTranscript(context.Background(), NewTransport(api.URL, "runner-token"), job, execDir, noEmit) {
					t.Fatal("nothing to resume")
				}
				data, _ := os.ReadFile(path)
				return string(data)
			}

			// The fetch the server confirms the switch on, then the claim, delivered twice.
			for _, step := range []struct{ preflight, received bool }{{true, false}, {false, true}, {false, true}} {
				if err := recordMachineMove(job.SessionID, step.preflight, step.received); err != nil {
					t.Fatal(err)
				}
			}
			writeSessionMeta(scratch, job, execDir)
			// Orbit's record cannot be read: what an earlier stay left is still not resumed.
			if got := ensure(); got != "" {
				t.Fatalf("without the record, the conversation left here before is resumed:\n%s", got)
			}
			failing = false
			got := ensure()
			if !strings.Contains(got, "answered on the other machine") {
				t.Fatalf("the turns on the other machine are missing:\n%s", got)
			}
			for _, want := range []string{
				// As the transcript, which is JSON, spells the path: a Windows one has its backslashes escaped.
				"moved here from another machine of the same workspace. Its working directory is now " + strings.Trim(quoteJSON(execDir), `"`),
				"The session's branch orbit/moved came along and is checked out here",
				"re-read files before relying on their contents",
			} {
				if strings.Count(got, want) != 1 {
					t.Errorf("the rebuilt conversation says %q %d times, want once", want, strings.Count(got, want))
				}
			}
			notLeftBehind(t, got)

			// Continued here, it is this machine's: neither a respawn nor a repeated claim rebuilds it again.
			putFile(t, path, moveTranscript(t, job.SessionUUID, execDir, "continued here", "yes"), time.Now())
			if err := recordMachineMove(job.SessionID, false, true); err != nil {
				t.Fatal(err)
			}
			if got := ensure(); !strings.Contains(got, "continued here") {
				t.Fatalf("the conversation continued here was replaced:\n%s", got)
			}
			// Lost later, it is rebuilt without claiming that the branch was left anywhere.
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			notLeftBehind(t, ensure())
		})
	}
}

// A switch whose fetch was confirmed and then failed is no arrival: the session is still on the other machine.
func TestMachineMoveThatFailedAfterTheFetchIsNoArrival(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	if err := recordMachineMove(sessionMoveID, true, false); err != nil {
		t.Fatal(err)
	}
	if arrivedByMachineMove(sessionMoveID) {
		t.Fatal("a fetch alone counts as an arrival")
	}
}
