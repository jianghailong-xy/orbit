package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The correction for a reply's unattached links leads the agent's next message on every engine, not only on
// Claude, whose loop feeds it itself (runClaudeSessionProcess): each of these builds the text one engine reads.

// replyFileMemoFor is the memo a running supervisor keeps for sessionID, holding one link that could not be
// attached, and the correction it owes the agent.
func replyFileMemoFor(t *testing.T, sessionID string) string {
	t.Helper()
	roots := []string{"/work/checkout", "/work/uploads"}
	replyFilesOf(sessionID).remember("turn-0", roots, []string{"file:///tmp/shot.png"}, nil)
	t.Cleanup(func() { replyFileMemos.Delete(sessionID) })
	return replyFileCorrection(roots, []string{"file:///tmp/shot.png"}, nil)
}

func TestEveryEnginesNextMessageIsLedByTheReplyFileCorrectionOnce(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	cursorText := func(blocks []map[string]interface{}) string {
		for _, block := range blocks {
			if block["type"] == "text" {
				return fmt.Sprint(block["text"])
			}
		}
		return ""
	}
	for name, read := range map[string]func(job *ClaimedSession, resp *RunInboxResponse, shell []string) string{
		"antigravity and dsh": func(job *ClaimedSession, resp *RunInboxResponse, shell []string) string {
			text, _ := prepareTextOnlyPrompt(context.Background(), nil, job, resp, shell, nil)
			return text
		},
		"codex": func(job *ClaimedSession, resp *RunInboxResponse, shell []string) string {
			return prepareCodexTurn(context.Background(), nil, job, resp, shell).Prompt
		},
		"cursor": func(job *ClaimedSession, resp *RunInboxResponse, shell []string) string {
			blocks, _ := prepareCursorPrompt(context.Background(), nil, job, resp, true, shell, "", nil)
			return cursorText(blocks)
		},
		"kimi": func(job *ClaimedSession, resp *RunInboxResponse, shell []string) string {
			// Orbit's instructions go ahead of everything on a prompt that carries them; what follows is the turn.
			text := cursorText(prepareKimiPrompt(context.Background(), nil, job, resp, shell, nil).blocks)
			if _, turn, carried := strings.Cut(text, "\n</orbit-agent-instructions>\n\n"); carried {
				return turn
			}
			return text
		},
		"opencode": func(job *ClaimedSession, resp *RunInboxResponse, shell []string) string {
			return prepareOpenCodeTurn(context.Background(), nil, job, resp, shell).Prompt
		},
	} {
		t.Run(name, func(t *testing.T) {
			job := &ClaimedSession{SessionID: "s-" + strings.ReplaceAll(name, " ", "-")}
			note := replyFileMemoFor(t, job.SessionID)
			// A steer joins a turn already running, and a SubAgent's prompt has no kind: neither is led, and
			// neither spends the correction.
			for _, other := range []*RunInboxResponse{{Kind: "steer", Content: "join in"}, {Content: "a SubAgent's task"}} {
				if got := read(job, other, nil); strings.Contains(got, "[Orbit: your last reply") {
					t.Fatalf("a %q turn was led by the correction: %q", other.Kind, got)
				}
			}
			message := &RunInboxResponse{Kind: "message", Content: "now the logo"}
			shell := []string{"<bash-input>ls</bash-input>"}
			if got, want := read(job, message, shell), note+"\n\n<bash-input>ls</bash-input>\n\nnow the logo"; got != want {
				t.Fatalf("the next message = %q, want %q", got, want)
			}
			if got := read(job, message, nil); got != "now the logo" {
				t.Fatalf("the message after it = %q, want it as written", got)
			}
		})
	}
}

// A session no supervisor runs has no memo, and reading its prompt makes none.
func TestAPromptBuiltOutsideARunningSessionKeepsNoMemo(t *testing.T) {
	job := &ClaimedSession{SessionID: "s-no-supervisor"}
	text, _ := prepareTextOnlyPrompt(context.Background(), nil, job, &RunInboxResponse{Kind: "message", Content: "hi"}, nil, nil)
	if _, kept := replyFileMemos.Load(job.SessionID); text != "hi" || kept {
		t.Fatalf("text = %q, memo kept = %v", text, kept)
	}
}

// The frame agy reads: the message after a reply whose link could not be attached opens with the correction,
// and the one after that does not.
func TestAntigravityNextMessageCarriesTheReplyFileCorrectionOnce(t *testing.T) {
	f := startFakeAgySession(t, &ClaimedSession{SessionID: "s-reply-files", Provider: providerAntigravity})
	note := replyFileMemoFor(t, "s-reply-files")
	if err := os.WriteFile(filepath.Join(f.dir, "release"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{note + "\n\nwhere is the picture?", "thanks"} {
		turn := fmt.Sprintf("t%d", i+1)
		f.inbox <- RunInboxResponse{TurnID: turn, Kind: "message", Content: strings.TrimPrefix(want, note+"\n\n")}
		if done := f.completion(t); done.TurnID != turn || done.Status != stSucceeded {
			t.Fatalf("completion = %+v, want %s", done, turn)
		}
		var frame struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		}
		line := f.waitLines(t, "stdin", i+1)[i]
		if err := json.Unmarshal([]byte(line), &frame); err != nil || frame.Message.Content != want {
			t.Fatalf("frame %d = %q (%v), want the content %q", i+1, line, err, want)
		}
	}
}
