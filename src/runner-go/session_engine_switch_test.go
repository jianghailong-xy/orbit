package main

import (
	"encoding/json"
	"strings"
	"testing"
)

// switchedRecord is what two engines left of one session: ids the API refuses or has seen, and a tool's name with a space.
func switchedRecord() []StoredEvent {
	return []StoredEvent{
		ev(1, evUser, map[string]interface{}{"text": "Remember the codeword PELICAN. List the files."}),
		ev(2, evToolUse, map[string]interface{}{"id": "call.1:0", "name": "List Directory", "input": map[string]interface{}{"path": "."}}),
		ev(3, evToolResult, map[string]interface{}{"toolUseId": "call.1:0", "content": "a.go"}),
		ev(4, evToolUse, map[string]interface{}{"id": "1", "name": "mcp.orbit/task_list", "input": map[string]interface{}{}}),
		ev(5, evToolResult, map[string]interface{}{"toolUseId": "1", "content": "none"}),
		ev(6, evAssistant, map[string]interface{}{"text": "There is one file, a.go."}),
		ev(7, evToolUse, map[string]interface{}{"id": "1", "name": "run_command", "input": map[string]interface{}{"command": "cat a.go"}}),
		ev(8, evToolResult, map[string]interface{}{"toolUseId": "1", "isError": true, "content": "cut off"}),
		ev(9, evToolUse, map[string]interface{}{"id": "call.1:0", "name": "run_command", "input": map[string]interface{}{"command": "ls"}}),
	}
}

// The API takes a tool's name and a call's id in [a-zA-Z0-9_-] alone, and an id once in a conversation.
func TestAnotherEnginesToolCallsAreRebuiltAsClaudeTakesThem(t *testing.T) {
	msgs, _, _ := replayMessagesFromEvents(switchedRecord())
	calls, results := map[string]string{}, map[string]string{}
	for _, m := range msgs {
		for _, b := range m.blocks {
			switch b["type"] {
			case "tool_use":
				id, name := asString(b["id"]), asString(b["name"])
				if replayToolUnsafe.MatchString(id) || replayToolUnsafe.MatchString(name) {
					t.Errorf("call %q of %q is not one the API takes", id, name)
				}
				if _, twice := calls[id]; twice {
					t.Errorf("the id %q is used twice", id)
				}
				calls[id] = name
			case "tool_result":
				results[asString(b["tool_use_id"])] = asString(b["content"])
			}
		}
	}
	if len(calls) != 4 {
		t.Fatalf("%d calls were rebuilt, want 4: %v", len(calls), calls)
	}
	if calls["1"] != "mcp_orbit_task_list" {
		t.Errorf("a first id the API takes was changed: %v", calls)
	}
	failed := 0
	for id, name := range calls {
		content, ok := results[id]
		if !ok && name != "run_command" {
			t.Errorf("%s (%s) has no result", id, name)
		}
		if content == "cut off" {
			failed++
			if name != "run_command" {
				t.Errorf("the failed result went to %s", name)
			}
		}
	}
	if failed != 1 {
		t.Errorf("the failed call's error is on %d calls, want its own alone", failed)
	}
	again, _, _ := replayMessagesFromEvents(switchedRecord())
	a, _ := json.Marshal(blocksOf(msgs))
	b, _ := json.Marshal(blocksOf(again))
	if string(a) != string(b) {
		t.Error("the same record was rebuilt with other ids")
	}
}

func blocksOf(msgs []replayMessage) (out []interface{}) {
	for _, m := range msgs {
		out = append(out, m.blocks)
	}
	return out
}

// Switched where it was, the session's work is here: neither note may send the engine to another workspace for it.
func TestTheNewEngineIsToldTheCheckoutIsTheSameOne(t *testing.T) {
	seed := &SessionHandoffSeed{Engine: "Antigravity CLI"}
	job := &ClaimedSession{SessionID: "switched", SessionUUID: "11111111-2222-4333-8444-555555555555", SeedFromRecord: seed}
	for name, note := range map[string]string{
		"handoff": sessionHandoffNote(seed),
		"rebuild": movedSessionNote(job, "/work"),
	} {
		if !strings.Contains(note, "ran on Antigravity CLI until now") || !strings.Contains(note, "uncommitted changes are as") {
			t.Errorf("the %s note does not say what happened: %s", name, note)
		}
		if strings.Contains(note, "another workspace") || strings.Contains(note, "may not be present") {
			t.Errorf("the %s note says the work is elsewhere: %s", name, note)
		}
	}
	// A move not taken yet still says where the code was left.
	moved := sessionHandoffNote(&SessionHandoffSeed{Engine: "Codex", Workspace: "home"})
	if !strings.Contains(moved, `the workspace "home"`) {
		t.Errorf("the moved session's note lost its workspace: %s", moved)
	}
}
