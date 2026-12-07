//go:build linux || darwin

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// subagent_send (subagent_send.go): the parent's message into a SubAgent's running turn.

// subagentSteeredChildScript is a child engine in the middle of a tool call (a long `go test`) when the parent's
// message comes: it reads the frame off its stdin, echoes it back at the next tool round as the CLI does
// (--replay-user-messages), finishes the tool call, and ends its turn once the test lets it.
const subagentSteeredChildScript = `#!/bin/sh
read -r frame
echo "$$" > "$SUBAGENT_MARKS/pid"
printf '%s\n' '{"type":"system","subtype":"init","session_id":"child"}'
printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_t","name":"Bash","input":{"command":"go test ./..."}}]}}'
touch "$SUBAGENT_MARKS/started"
read -r steer
printf '%s' "$steer" > "$SUBAGENT_MARKS/steer"
printf '%s\n' '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"toolu_t","content":"ok"}]}}'
printf '%s\n' "$steer"
touch "$SUBAGENT_MARKS/steered"
while [ ! -f "$SUBAGENT_MARKS/finish" ]; do sleep 0.05; done
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"the tests pass, and the plan is as you asked","total_cost_usd":0.02}'
`

// send is one subagent_send exchange on the session's job socket, as `orbit mcp` makes it.
func (r *subagentRig) send(runID, message string) (map[string]interface{}, error) {
	r.t.Helper()
	token, err := os.ReadFile(bgTokenPath(r.job.SessionID))
	if err != nil {
		r.t.Fatalf("the session's job socket has no token: %v", err)
	}
	raw, err := bgSocketCall(bgSocketPath(r.job.SessionID), string(token), "subagent_send", map[string]interface{}{"runId": runID, "message": message})
	if err != nil {
		return nil, err
	}
	var out map[string]interface{}
	if err := json.Unmarshal(raw, &out); err != nil {
		r.t.Fatalf("subagent_send answered %s", raw)
	}
	return out, nil
}

func (r *subagentRig) mark(name string) string {
	raw, _ := os.ReadFile(filepath.Join(r.marks, name))
	return string(raw)
}

// A background SubAgent in the middle of a tool call is sent a message: the message is written into its running turn,
// it reads it at its next tool round, and it goes on — its run is not stopped, and its end is an ordinary DONE with
// its result. Once it has ended, a message to it is refused and pointed at delegate's resume.
func TestSubagentSendSteersARunningSubagentWithoutStoppingIt(t *testing.T) {
	pool := newSessionPoolWithClock(1, newFakePoolClock())
	s := superviseClaudeSession(t, pool, oneTurn()...)
	s.awaitParked("turn-1")
	r := installSubagentChildScript(t, s, subagentSteeredChildScript)
	run := r.delegate(true)

	sent, err := r.send(run.RunID, "Before you edit anything, list your plan in your result.")
	if err != nil {
		t.Fatalf("the message to a running SubAgent was refused: %v", err)
	}
	if sent["runId"] != run.RunID || sent["placement"] != "steer" || sent["delivery"] != string(deliveryWritten) {
		t.Fatalf("subagent_send answered %v, want run %s placed as a steer and written", sent, run.RunID)
	}
	waitUntil(t, func() bool { _, err := os.Stat(filepath.Join(r.marks, "steered")); return err == nil },
		"the SubAgent never read the message")
	var frame map[string]interface{}
	if err := json.Unmarshal([]byte(r.mark("steer")), &frame); err != nil || !isReplayedUserTurn(frame) {
		t.Fatalf("the SubAgent was sent %q, want one user frame of the conversation (%v)", r.mark("steer"), err)
	}
	if !strings.Contains(r.mark("steer"), "list your plan in your result") || echoUUID(frame) == "" {
		t.Fatalf("the frame %q does not carry the message under a uuid of its own", r.mark("steer"))
	}

	// It goes on: the child engine is alive, the run is RUNNING and nothing reported it ended.
	if !childAlive(t, r.marks) {
		t.Fatal("the SubAgent's child engine stopped after the message")
	}
	if got := r.call("subagent_wait", map[string]interface{}{"runId": run.RunID, "waitMs": float64(50)}); got.Status != subagentStatusRunning {
		t.Fatalf("the run is %s after the message, want RUNNING", got.Status)
	}
	if len(r.reports()) != 0 {
		t.Fatalf("the SubAgent was reported ended after the message: %v", r.reports())
	}

	r.finishChild()
	done := r.awaitReport(subagentStatusDone)
	result := asString(done["resultSummary"])
	if done["runId"] != run.RunID || !strings.Contains(result, "the plan is as you asked") || strings.Contains(result, "were not read") {
		t.Fatalf("the end was reported as %v, want run %s DONE with the turn's own result", done, run.RunID)
	}

	// Ended: refused, with the way to continue it.
	_, err = r.send(run.RunID, "one more thing")
	if err == nil || !strings.Contains(err.Error(), "has ended (DONE)") || !strings.Contains(err.Error(), "delegate with resume set to "+run.RunID) {
		t.Fatalf("a message to the ended run answered %v, want a refusal naming delegate resume", err)
	}
}

// subagentLateSteerChildScript ends its turn with the message still unread, then — as the CLI does with a frame it
// holds when its turn ends — opens a turn of its own for it: the echo, then a result, which is the run's.
// SUBAGENT_NO_FOLLOW_UP makes it never open that turn: it waits for its stdin to close instead.
const subagentLateSteerChildScript = `#!/bin/sh
read -r frame
echo "$$" > "$SUBAGENT_MARKS/pid"
printf '%s\n' '{"type":"system","subtype":"init","session_id":"child"}'
touch "$SUBAGENT_MARKS/started"
read -r steer
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"first turn","total_cost_usd":0.01}'
if [ -n "$SUBAGENT_NO_FOLLOW_UP" ]; then read -r more; exit 0; fi
printf '%s\n' "$steer"
printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"text","text":"read your message"}]}}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"second turn read your message","total_cost_usd":0.03}'
`

// A message the child had not read when its turn ended runs as the turn after, on the same conversation, and that
// turn's result (and the process's running cost) is the run's. A child that never reads it ends the run with the
// result saying the message went unread.
func TestSubagentSendUnreadAtTheTurnsEnd(t *testing.T) {
	for _, c := range []struct {
		name, noFollowUp, want string
		cost                   float64
	}{
		{"read as the next turn", "", "second turn read your message", 0.03},
		{"never read", "1", "1 message(s) sent with subagent_send reached the SubAgent's engine but were not read", 0.01},
	} {
		t.Run(c.name, func(t *testing.T) {
			prev := subagentSteerFollowUpWait
			subagentSteerFollowUpWait = 300 * time.Millisecond
			t.Cleanup(func() { subagentSteerFollowUpWait = prev })
			t.Setenv("SUBAGENT_NO_FOLLOW_UP", c.noFollowUp)
			pool := newSessionPoolWithClock(1, newFakePoolClock())
			s := superviseClaudeSession(t, pool, oneTurn()...)
			s.awaitParked("turn-1")
			r := installSubagentChildScript(t, s, subagentLateSteerChildScript)
			run := r.delegate(true)
			if _, err := r.send(run.RunID, "also check the docs"); err != nil {
				t.Fatalf("the message was refused: %v", err)
			}
			done := r.awaitReport(subagentStatusDone)
			if !strings.Contains(asString(done["resultSummary"]), c.want) || done["costUsd"] != c.cost {
				t.Fatalf("the end was reported as %v, want a result with %q and cost %v", done, c.want, c.cost)
			}
		})
	}
}

// Only the session that started a run can message it: another session's socket holds no such run, and is refused
// without the message reaching the run. The run's own session reaches it.
func TestSubagentSendRefusesARunOfAnotherSession(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	var got []string
	owner := &bgJobService{sessionID: "sess-owner"}
	owner.subagents.add(&subagentRun{id: "run1", engine: providerClaude, status: subagentStatusRunning, done: make(chan struct{}),
		steer: func(message string) (deliveryState, error) { got = append(got, message); return deliveryWritten, nil }})
	other := &bgJobService{sessionID: "sess-other"}

	resp := other.handleSubagent("subagent_send", map[string]interface{}{"runId": "run1", "message": "stop editing"})
	if resp.OK || !strings.Contains(resp.Error, "no SubAgent run run1 was started by this session") ||
		!strings.Contains(resp.Error, "only the session that started a SubAgent can message it") {
		t.Fatalf("another session's message answered %+v, want it refused", resp)
	}
	if len(got) != 0 {
		t.Fatalf("another session's message reached the run: %v", got)
	}
	resp = owner.handleSubagent("subagent_send", map[string]interface{}{"runId": "run1", "message": "align on the plan"})
	if !resp.OK || len(got) != 1 || got[0] != "align on the plan" {
		t.Fatalf("the owner's message answered %+v and reached %v", resp, got)
	}
}

// What cannot be messaged is refused with why, and an ended run with the way to continue it.
func TestSubagentSendRefusals(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	s := &bgJobService{sessionID: "sess1"}
	steer := func(string) (deliveryState, error) { return deliveryWritten, nil }
	s.subagents.add(&subagentRun{id: "ended", engine: providerClaude, status: subagentStatusStopped, done: make(chan struct{})})
	s.subagents.add(&subagentRun{id: "remote", workspace: "orbit-mac", status: subagentStatusRunning, done: make(chan struct{})})
	s.subagents.add(&subagentRun{id: "kimi", engine: providerKimi, status: subagentStatusRunning, done: make(chan struct{})})
	s.subagents.add(&subagentRun{id: "starting", engine: providerCodex, status: subagentStatusRunning, done: make(chan struct{})})
	s.subagents.add(&subagentRun{id: "over", engine: providerClaude, status: subagentStatusRunning, done: make(chan struct{}),
		steer: func(string) (deliveryState, error) { return "", errSubagentTurnOver }})
	s.subagents.add(&subagentRun{id: "ok", engine: providerCodex, status: subagentStatusRunning, done: make(chan struct{}), steer: steer})
	// One of this session's from before a restart of this process: only its run.json is left.
	dir := subagentDir("sess1", "before")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := writeJSONFile(filepath.Join(dir, "run.json"), subagentRecord{RunID: "before", Engine: providerClaude, EngineSession: "u"}); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct{ run, want string }{
		{"ended", "has ended (STOPPED), so there is no running turn to message. To continue it, call delegate with resume set to ended"},
		{"before", "has ended, so there is no running turn to message. To continue it, call delegate with resume set to before"},
		{"remote", "runs on workspace orbit-mac, and a remote SubAgent cannot be messaged while it runs"},
		{"kimi", "runs on kimi, which cannot take a message while it runs"},
		{"starting", "is starting its engine and cannot take a message yet"},
		{"over", "call delegate with resume set to over"},
		{"", "runId and message are required"},
	} {
		_, err := s.sendToSubagent(map[string]interface{}{"runId": c.run, "message": "hello"})
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%q: answered %v, want %q", c.run, err, c.want)
		}
	}
	if sent, err := s.sendToSubagent(map[string]interface{}{"runId": "ok", "message": "hello"}); err != nil || sent["placement"] != "steer" {
		t.Fatalf("a running Codex SubAgent answered %v, %v", sent, err)
	}
	if _, err := s.sendToSubagent(map[string]interface{}{"runId": "ok", "message": "  "}); err == nil {
		t.Fatal("an empty message was sent")
	}
}

// subagent_send is offered where delegate is, and a SubAgent is offered neither; delegate's description says how to
// steer a running SubAgent.
func TestSubagentSendIsListedBesideDelegate(t *testing.T) {
	list := func() map[string]map[string]interface{} {
		resp, _ := (&mcpServer{}).handle(&rpcRequest{JSONRPC: "2.0", ID: []byte("1"), Method: "tools/list"})
		tools := map[string]map[string]interface{}{}
		for _, tool := range resp.Result.(map[string]interface{})["tools"].([]map[string]interface{}) {
			tools[asString(tool["name"])] = tool
		}
		return tools
	}
	tools := list()
	if tools[subagentSendToolName] == nil || tools[delegateToolName] == nil {
		t.Fatal("a top-level session is not offered subagent_send beside delegate")
	}
	if desc := asString(tools[delegateToolName]["description"]); !strings.Contains(desc, "call subagent_send with its runId and your message") {
		t.Fatalf("delegate's description does not say how to steer a running SubAgent: %q", desc)
	}
	if desc := asString(tools[subagentSendToolName]["description"]); !strings.Contains(desc, "without stopping it") ||
		!strings.Contains(desc, "delegate and resume") {
		t.Fatalf("subagent_send's description: %q", desc)
	}
	t.Setenv(envSubagentRunID, "run1")
	if list()[subagentSendToolName] != nil {
		t.Fatal("a SubAgent is offered subagent_send")
	}
	res := (&mcpServer{}).callSubagentSend(map[string]interface{}{"runId": "run2", "message": "hi"})
	if res["isError"] != true {
		t.Fatalf("a SubAgent's subagent_send was not refused: %v", res)
	}
}
