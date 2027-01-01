package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// A reply that links a file the runner cannot attach is followed, without a message from anybody, by a turn in
// which the agent puts the file where a reply can carry it: the person sees the picture. These run a Claude
// session under its real supervisor, on a fake CLI and a stub control plane (regionRig).

// selfFixRig is a session whose first reply links a picture outside its directories as a file:// URL, and whose
// second links copy, a picture in its uploads directory: what an agent told to copy the file does. second is the
// link the second reply makes instead, when it is not "". next is a message the person has sent by the time the
// first turn is reported complete, when there is one.
func selfFixRig(t *testing.T, mode string, second string, next *RunInboxResponse) (rig *regionRig, outside, copy string) {
	t.Helper()
	isolateClaudeRegionEnv(t)
	rig = prepareRegionRig(t, regionAnswerAllowed, func(req TurnCompleteRequest) string {
		rig.mu.Lock()
		if req.TurnID == "turn-1" && next != nil {
			rig.inbox = append(rig.inbox, *next)
		}
		rig.inbox, rig.behind = append(rig.inbox, rig.behind...), nil
		queued := len(rig.inbox) > 0
		rig.mu.Unlock()
		// As the control plane answers: RUNNING while a turn is queued behind the one that ended.
		if queued {
			return stRunning
		}
		return stAwaitingInput
	})
	job := claudeSpawnJob(t)
	// A short home: the session's socket path has to fit a unix socket's (bgSocketPathCap).
	t.Setenv("ORBIT_HOME", shortSocketDir(t))
	job.Agent.Env = anthropicKey()
	job.Agent.PermissionMode = mode
	png := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	outside = filepath.Join(t.TempDir(), "桌面端 预览.png")
	copy = filepath.Join(uploadsDir(job.SessionID), "shot.png")
	if err := os.MkdirAll(filepath.Dir(copy), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{outside, copy} {
		if err := os.WriteFile(path, png, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	first := "The mock: ![mock](file://" + strings.ReplaceAll(outside, " ", "%20") + ")"
	if second == "" {
		second = "![mock](" + copy + ")"
	}
	rig.start(job,
		fakeStep{Await: "user"}, fakeStep{Emit: "replay_user"}, fakeStep{Emit: "system_init"},
		fakeStep{Emit: "assistant", Text: first}, fakeStep{Emit: "result", Text: first},
		fakeStep{Await: "user"}, fakeStep{Emit: "replay_user"},
		fakeStep{Emit: "assistant", Text: second}, fakeStep{Emit: "result", Text: second},
	)
	return rig, outside, copy
}

// queueTheFix answers a reply-file wake as the control plane does: the turn is queued, once per reply, behind the
// turn in flight, and is not handed out until that turn is complete.
func (r *regionRig) queueTheFix() *[]string {
	var messages []string
	r.mu.Lock()
	r.fileWake = func(turnID, message string) replyFileWakeReceipt {
		messages = append(messages, message)
		r.behind = append(r.behind, RunInboxResponse{TurnID: "fix-of-" + turnID, Kind: "message", Content: message})
		return replyFileWakeReceipt{Outcome: replyFileWakeQueued, TurnID: "fix-of-" + turnID}
	}
	r.mu.Unlock()
	return &messages
}

func (r *regionRig) assistantTexts() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, e := range r.events {
		if e.Type == evAssistant {
			text, _ := e.Payload["text"].(string)
			out = append(out, text)
		}
	}
	return out
}

func (r *regionRig) wakesAskedFor() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.fileWakes)
}

func TestAReplyLinkingAFileOutsideTheSessionIsFixedInATurnNobodySent(t *testing.T) {
	rig, outside, _ := selfFixRig(t, "acceptEdits", "", nil)
	messages := rig.queueTheFix()

	rig.awaitSettled("turn-1")
	rig.awaitSettled("fix-of-turn-1")
	waitUntil(t, func() bool { return len(rig.assistantTexts()) == 2 }, "the two replies never reached the control plane")

	replies := rig.assistantTexts()
	link := "file://" + strings.ReplaceAll(outside, " ", "%20")
	if !strings.Contains(replies[0], "![mock]("+link+")") || !strings.Contains(replies[0], "_Not attached: `"+link+"` is outside") {
		t.Errorf("the first reply does not keep its link and say why it was not attached: %q", replies[0])
	}
	if replies[1] != "![mock](orbit-attachment:att-1)" {
		t.Errorf("the reply that follows = %q, want the picture attached", replies[1])
	}
	if wakes := rig.wakesAskedFor(); !slices.Equal(wakes, []string{"turn-1"}) {
		t.Fatalf("wakes asked for = %q, want one, for the turn whose reply linked the file", wakes)
	}
	message := (*messages)[0]
	for _, want := range []string{"`" + link + "` is outside", "`" + uploadsDir(rig.job.SessionID) + "`", "corrected links only"} {
		if !strings.Contains(message, want) {
			t.Errorf("the agent is not told %q: %s", want, message)
		}
	}
	if !rig.engineRead(message) {
		t.Error("the engine never read the turn that tells it which file to move")
	}
}

// One fix turn per reply: an agent that links a file it cannot attach again ends its turn with the line under its
// reply, and is told at its next turn, as before.
func TestAFixTurnThatLinksAnUnattachableFileAgainIsNotFixedAgain(t *testing.T) {
	gone := "![mock](never-written.png)"
	rig, _, _ := selfFixRig(t, "acceptEdits", gone, nil)
	rig.queueTheFix()

	rig.awaitSettled("fix-of-turn-1")
	waitUntil(t, func() bool { return len(rig.assistantTexts()) == 2 }, "the two replies never reached the control plane")
	if reply := rig.assistantTexts()[1]; !strings.Contains(reply, "_Not attached: `never-written.png` does not exist") {
		t.Errorf("the second reply does not say its file was not attached: %q", reply)
	}
	if wakes := rig.wakesAskedFor(); !slices.Equal(wakes, []string{"turn-1"}) {
		t.Fatalf("wakes asked for = %q, want none for the turn that answered the first", wakes)
	}
	if note := replyFilesOf(rig.job.SessionID).takeCorrection(); !strings.Contains(note, "`never-written.png` does not exist") {
		t.Errorf("the next turn's correction does not name the file the fix turn linked: %q", note)
	}
}

// A control plane without the route answers 404: the turn ends as it always has, and the agent is told when the
// person next writes.
func TestAControlPlaneWithoutTheWakeLeavesTheCorrectionForTheNextTurn(t *testing.T) {
	rig, outside, _ := selfFixRig(t, "acceptEdits", "", &RunInboxResponse{TurnID: "turn-2", Kind: "message", Content: secondMessage})

	rig.awaitSettled("turn-2")
	if wakes := rig.wakesAskedFor(); !slices.Equal(wakes, []string{"turn-1"}) {
		t.Fatalf("wakes asked for = %q, want one", wakes)
	}
	link := "file://" + strings.ReplaceAll(outside, " ", "%20")
	head := "[Orbit: your last reply linked a file the user cannot open: `" + link + "` is outside"
	read := false
	for _, line := range rig.fake.readLines("stdin.jsonl") {
		var frame struct {
			Message struct {
				Content []struct{ Text string } `json:"content"`
			} `json:"message"`
		}
		if json.Unmarshal([]byte(line), &frame) != nil {
			continue
		}
		for _, block := range frame.Message.Content {
			read = read || (strings.HasPrefix(block.Text, head) && strings.HasSuffix(block.Text, "\n\n"+secondMessage))
		}
	}
	if !read {
		t.Error("the next message did not carry the correction")
	}
}

// A session in plan mode cannot copy a file, so no turn is asked of it.
func TestAPlanModeSessionIsNotWokenToFixItsReplyFiles(t *testing.T) {
	rig, _, _ := selfFixRig(t, "plan", "", nil)
	rig.queueTheFix()

	rig.awaitSettled("turn-1")
	if wakes := rig.wakesAskedFor(); len(wakes) != 0 {
		t.Fatalf("wakes asked for = %q, want none in plan mode", wakes)
	}
}

func TestRequestReplyFileSelfFixAsksOnlyForATurnThatCanBeFixed(t *testing.T) {
	roots := []string{"/work/checkout", "/work/uploads"}
	writes := &ClaimedSession{SessionID: "s1", Agent: AgentExecConfig{PermissionMode: "acceptEdits"}}
	for _, c := range []struct {
		name     string
		job      *ClaimedSession
		req      TurnCompleteRequest
		stopping bool
		want     bool
	}{
		{name: "a finished turn", job: writes, req: TurnCompleteRequest{TurnID: "turn-1", Status: stSucceeded}, want: true},
		{name: "an interrupted turn", job: writes, req: TurnCompleteRequest{TurnID: "turn-1", Status: stInterrupted}},
		{name: "a failed turn", job: writes, req: TurnCompleteRequest{TurnID: "turn-1", Status: stFailed}},
		{name: "a shell turn", job: writes, req: TurnCompleteRequest{TurnID: "turn-1", Status: stSucceeded, Subtype: "shell"}},
		{name: "another turn's completion", job: writes, req: TurnCompleteRequest{TurnID: "steer-9", Status: stSucceeded}},
		{name: "a runner stopping", job: writes, req: TurnCompleteRequest{TurnID: "turn-1", Status: stSucceeded}, stopping: true},
		{name: "plan mode", job: &ClaimedSession{Agent: AgentExecConfig{PermissionMode: "plan"}}, req: TurnCompleteRequest{TurnID: "turn-1", Status: stSucceeded}},
		{name: "a scheduled check-only run", job: &ClaimedSession{Agent: AgentExecConfig{PermissionMode: "default", ScheduledCheckOnly: true}},
			req: TurnCompleteRequest{TurnID: "turn-1", Status: stSucceeded}},
	} {
		t.Run(c.name, func(t *testing.T) {
			memo := newReplyAttachmentIDs()
			memo.remember("turn-1", roots, []string{"file:///tmp/shot.png"}, nil)
			asked := false
			requestReplyFileSelfFix(memo, c.job, c.req, c.stopping, func(turnID, message string) (replyFileWakeReceipt, error) {
				asked = true
				if turnID != "turn-1" || !strings.Contains(message, "`file:///tmp/shot.png` is outside") || !strings.Contains(message, "Prefer `/work/uploads`") {
					t.Errorf("asked for %q with %q", turnID, message)
				}
				return replyFileWakeReceipt{Outcome: replyFileWakeQueued, TurnID: "fix-1"}, nil
			})
			if asked != c.want {
				t.Fatalf("asked = %v, want %v", asked, c.want)
			}
			// Told in a turn of its own, the agent is not told again at its next; not told, it still is.
			if note := memo.takeCorrection(); (note == "") != c.want {
				t.Errorf("the next turn's correction = %q", note)
			}
		})
	}
}

func TestAReplyFileWakeThatIsNotQueuedKeepsTheNextTurnsCorrection(t *testing.T) {
	job := &ClaimedSession{SessionID: "s1", Agent: AgentExecConfig{PermissionMode: "default"}}
	done := TurnCompleteRequest{TurnID: "turn-1", Status: stSucceeded}
	for name, answer := range map[string]func() (replyFileWakeReceipt, error){
		"dropped":   func() (replyFileWakeReceipt, error) { return replyFileWakeReceipt{Outcome: "DROPPED"}, nil },
		"not found": func() (replyFileWakeReceipt, error) { return replyFileWakeReceipt{}, errors.New("404 Not Found") },
	} {
		t.Run(name, func(t *testing.T) {
			memo := newReplyAttachmentIDs()
			memo.remember("turn-1", []string{"/w"}, nil, []string{"gone.png"})
			requestReplyFileSelfFix(memo, job, done, false, func(string, string) (replyFileWakeReceipt, error) { return answer() })
			if note := memo.takeCorrection(); !strings.Contains(note, "`gone.png` does not exist") {
				t.Errorf("the correction was lost with the wake: %q", note)
			}
		})
	}
}
