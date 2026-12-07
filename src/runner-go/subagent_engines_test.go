package main

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// Each engine's file-write tools, as its event parser names them and spells their input, count in changedFiles
// once their call came back without an error; their reads do not.
func TestSubagentFileCollectorReadsEveryEnginesEditTools(t *testing.T) {
	const cwd = "/work/tree"
	type call struct {
		name  string
		input map[string]interface{}
	}
	cases := []struct {
		engine string
		calls  []call
		want   []string
	}{
		{providerClaude, []call{
			{"Edit", map[string]interface{}{"file_path": cwd + "/a.go"}},
			{"MultiEdit", map[string]interface{}{"file_path": cwd + "/b.go"}},
			{"Write", map[string]interface{}{"file_path": cwd + "/c.go"}},
			{"NotebookEdit", map[string]interface{}{"notebook_path": cwd + "/n.ipynb"}},
			{"Read", map[string]interface{}{"file_path": cwd + "/r.go"}},
		}, []string{"a.go", "b.go", "c.go", "n.ipynb"}},
		// A fileChange item's card (codex.go): every file of the patch, in `files`.
		{providerCodex, []call{
			{"apply_patch", map[string]interface{}{"files": []interface{}{cwd + "/a.go", "docs/b.md"}}},
			{"commandExecution", map[string]interface{}{"command": "cat a.go"}},
		}, []string{"a.go", "docs/b.md"}},
		// Kimi's Edit and Write name the file `path`.
		{providerKimi, []call{
			{"Edit", map[string]interface{}{"path": "src/a.go", "old_string": "x", "new_string": "y"}},
			{"Write", map[string]interface{}{"path": cwd + "/NOTES.md", "content": "n"}},
			{"Read", map[string]interface{}{"path": "src/r.go"}},
		}, []string{"src/a.go", "NOTES.md"}},
		// cursorEditCall: Edit or Write with file_path.
		{providerCursor, []call{
			{"Edit", map[string]interface{}{"file_path": cwd + "/a.go", "old_string": "x", "new_string": "y"}},
			{"Write", map[string]interface{}{"file_path": cwd + "/new.go", "content": "package x"}},
			{"Read", map[string]interface{}{"file_path": cwd + "/r.go"}},
		}, []string{"a.go", "new.go"}},
		// DSH: write and edit with file_path; str_replace_editor with path, except a view.
		{providerDsh, []call{
			{"write", map[string]interface{}{"file_path": cwd + "/w.go", "content": "x"}},
			{"edit", map[string]interface{}{"file_path": cwd + "/e.go", "old_string": "x", "new_string": "y"}},
			{"str_replace_editor", map[string]interface{}{"command": "str_replace", "path": cwd + "/s.go"}},
			{"str_replace_editor", map[string]interface{}{"command": "view", "path": cwd + "/v.go"}},
			{"read", map[string]interface{}{"file_path": cwd + "/r.go"}},
		}, []string{"w.go", "e.go", "s.go"}},
		// canonicalOpenCodeToolName + normalizeOpenCodeInputKeys: Write/Edit/MultiEdit with file_path, and
		// ApplyPatch with the patch text.
		{providerOpenCode, []call{
			{"Write", map[string]interface{}{"file_path": cwd + "/w.go"}},
			{"Edit", map[string]interface{}{"file_path": cwd + "/e.go"}},
			{"MultiEdit", map[string]interface{}{"file_path": cwd + "/m.go"}},
			{"ApplyPatch", map[string]interface{}{"patch_text": "*** Begin Patch\n*** Add File: added.txt\n+hi\n" +
				"*** Update File: src/u.go\n*** Move to: src/moved.go\n@@\n-a\n+b\n*** Delete File: gone.txt\n*** End Patch\n"}},
			{"Read", map[string]interface{}{"file_path": cwd + "/r.go"}},
		}, []string{"w.go", "e.go", "m.go", "added.txt", "src/u.go", "src/moved.go", "gone.txt"}},
		// canonicalAgyTool: write_to_file → Write, replace_file_content → Edit, both with file_path.
		{providerAntigravity, []call{
			{"Write", map[string]interface{}{"file_path": cwd + "/w.go"}},
			{"Edit", map[string]interface{}{"file_path": cwd + "/e.go"}},
			{"Read", map[string]interface{}{"file_path": cwd + "/r.go"}},
		}, []string{"w.go", "e.go"}},
	}
	for _, tc := range cases {
		t.Run(tc.engine, func(t *testing.T) {
			c := newSubagentFileCollector(cwd)
			for i, k := range tc.calls {
				id := tc.engine + "-" + string(rune('a'+i))
				c.note(evToolUse, map[string]interface{}{"id": id, "name": k.name, "input": k.input})
				c.note(evToolResult, map[string]interface{}{"toolUseId": id, "isError": false})
			}
			// A failed write counts nothing.
			first := tc.calls[0]
			c.note(evToolUse, map[string]interface{}{"id": "failed", "name": first.name, "input": map[string]interface{}{
				"file_path": cwd + "/failed.go", "path": cwd + "/failed.go", "files": []interface{}{"failed.go"},
			}})
			c.note(evToolResult, map[string]interface{}{"toolUseId": "failed", "isError": true})
			if !reflect.DeepEqual(c.changed, tc.want) {
				t.Fatalf("changed = %v, want %v", c.changed, tc.want)
			}
		})
	}
}

// Every engine but Claude Code is told nothing of the delegate call's id by its `orbit mcp`; the runner takes it
// from the tool_use the engine announced in the session's stream, by the call's prompt.
func TestDelegateCallLogTakesTheAnnouncedCall(t *testing.T) {
	log := &delegateCallLog{changed: make(chan struct{}), sessions: map[string][]*delegateCall{}}
	const sess = "sess-1"
	log.note(sess, evToolUse, map[string]interface{}{"id": "call_a", "name": "orbit__delegate",
		"input": map[string]interface{}{"description": "A", "prompt": "do A"}})
	log.note(sess, evToolUse, map[string]interface{}{"id": "call_b", "name": "mcp__orbit__delegate",
		"input": `{"description":"B","prompt":"do B"}`})
	// Not a delegate, and a SubAgent's own (rewritten) call: neither is a candidate.
	log.note(sess, evToolUse, map[string]interface{}{"id": "call_c", "name": "Bash", "input": map[string]interface{}{"prompt": "do B"}})
	log.note(sess, evToolUse, map[string]interface{}{"id": "run:x", "name": "mcp__orbit__delegate", "subagentRunId": "run",
		"input": map[string]interface{}{"prompt": "do B"}})

	if got := log.take(sess, delegateToolName, "do B", "B", 0); got != "call_b" {
		t.Fatalf("take(do B) = %q, want call_b", got)
	}
	if got := log.take(sess, delegateToolName, "do B", "B", 0); got != "" {
		t.Fatalf("a call taken once was taken again: %q", got)
	}
	if got := log.take("other", delegateToolName, "do A", "A", 0); got != "" {
		t.Fatalf("another session's call was taken: %q", got)
	}
	// One whose id the engine sent is claimed, so a call without one does not take it.
	log.claim(sess, "call_a")
	if got := log.take(sess, delegateToolName, "do A", "A", 0); got != "" {
		t.Fatalf("a claimed call was taken: %q", got)
	}

	// The call crosses its tool_use on the way in: take waits for it.
	go func() {
		time.Sleep(50 * time.Millisecond)
		log.note(sess, evToolUse, map[string]interface{}{"id": "call_late", "name": "orbit__delegate",
			"input": map[string]interface{}{"prompt": "late"}})
	}()
	if got := log.take(sess, delegateToolName, "late", "", 2*time.Second); got != "call_late" {
		t.Fatalf("take(late) = %q, want call_late", got)
	}

	// A call announced with no input (an engine that sends the arguments later) is the oldest open one.
	log.note(sess, evToolUse, map[string]interface{}{"id": "call_bare", "name": "delegate"})
	if got := log.take(sess, delegateToolName, "anything", "", 0); got != "call_bare" {
		t.Fatalf("take(bare) = %q, want call_bare", got)
	}
	log.forget(sess)
	if len(log.sessions) != 0 {
		t.Fatalf("forget left %v", log.sessions)
	}
}

// Antigravity streams tool_info.parameters as a display subset that truncates long strings at 512 chars + "…",
// so a delegate call's announced prompt is a truncated prefix of what `orbit mcp` received. Taking it must still
// match the real call id — otherwise the SubAgent falls back to a synthetic `delegate_*` id and its terminal
// background_task never removes the engine's launch id from runningSubagents.
func TestDelegateCallLogMatchesTruncatedPromptsAndDescriptions(t *testing.T) {
	log := &delegateCallLog{changed: make(chan struct{}), sessions: map[string][]*delegateCall{}}
	const sess = "sess-trunc"
	sharedPrefix := strings.Repeat("build and test ", 40) // > 512 chars
	promptA := sharedPrefix + "macOS target details"
	promptB := sharedPrefix + "iOS simulator details"
	truncated := sharedPrefix[:512] + "…"

	log.note(sess, evToolUse, map[string]interface{}{"id": "conv:2", "name": "mcp__orbit__delegate",
		"input": map[string]interface{}{"description": "Build macOS", "prompt": truncated}})
	log.note(sess, evToolUse, map[string]interface{}{"id": "conv:3", "name": "mcp__orbit__delegate",
		"input": map[string]interface{}{"description": "Build iOS", "prompt": truncated}})

	// Two parallel calls with the same truncated prompt prefix are still distinguished by description.
	if got := log.take(sess, delegateToolName, promptB, "Build iOS", 0); got != "conv:3" {
		t.Fatalf("take(promptB) = %q, want conv:3", got)
	}
	if got := log.take(sess, delegateToolName, promptA, "Build macOS", 0); got != "conv:2" {
		t.Fatalf("take(promptA) = %q, want conv:2", got)
	}

	// ASCII "..." truncation and truncated descriptions also match, while an unrelated prefix does not.
	log.note(sess, evToolUse, map[string]interface{}{"id": "conv:4", "name": "mcp__orbit__delegate",
		"input": map[string]interface{}{"description": "Long desc...", "prompt": "Start of task..."}})
	if got := log.take(sess, delegateToolName, "Different task entirely", "Long desc full", 0); got != "" {
		t.Fatalf("unrelated truncated prompt matched %q", got)
	}
	if got := log.take(sess, delegateToolName, "Start of task with full body", "Long desc full", 0); got != "conv:4" {
		t.Fatalf("take(ascii ellipsis) = %q, want conv:4", got)
	}

	// Workflow calls have no prompt: description picks the matching one rather than blindly taking oldest.
	log.note(sess, evToolUse, map[string]interface{}{"id": "wf:1", "name": "mcp__orbit__workflow",
		"input": map[string]interface{}{"description": "Audit"}})
	log.note(sess, evToolUse, map[string]interface{}{"id": "wf:2", "name": "mcp__orbit__workflow",
		"input": map[string]interface{}{"description": "Review"}})
	if got := log.take(sess, workflowToolName, "", "Review", 0); got != "wf:2" {
		t.Fatalf("workflow take(Review) = %q, want wf:2", got)
	}
	if got := log.take(sess, workflowToolName, "", "Audit", 0); got != "wf:1" {
		t.Fatalf("workflow take(Audit) = %q, want wf:1", got)
	}
}

func TestIsDelegateToolNameReadsEachEnginesSpelling(t *testing.T) {
	for _, name := range []string{"mcp__orbit__delegate", "orbit__delegate", "delegate", "orbit_delegate"} {
		if !isDelegateToolName(name) {
			t.Errorf("%s is not read as delegate", name)
		}
	}
	for _, name := range []string{"mcp__orbit__task_get", "Task", "delegate_work", "mcp__other__delegates"} {
		if isDelegateToolName(name) {
			t.Errorf("%s is read as delegate", name)
		}
	}
}

// An approval a runner-side bridge (Codex, Kimi, Cursor, DSH, Antigravity) files under a SubAgent's context is the
// card approvalBodyOfPrompt files for a Claude child: it names the run and its call id carries the run's prefix.
func TestSubagentApprovalBodyNamesTheRun(t *testing.T) {
	body := map[string]interface{}{"toolName": "Bash", "input": map[string]interface{}{"command": "ls"}, "toolUseId": "call_1"}
	if got := subagentApprovalBody(context.Background(), body); !reflect.DeepEqual(got, body) {
		t.Fatalf("a session's own card was changed: %v", got)
	}
	ctx, cancel := context.WithCancel(withSubagentApprovals(context.Background(), "run7"))
	defer cancel()
	got, _ := subagentApprovalBody(ctx, body).(map[string]interface{})
	if got["toolUseId"] != "run7:call_1" || got["subagentRunId"] != "run7" || got["toolName"] != "Bash" {
		t.Fatalf("SubAgent card = %v", got)
	}
	if body["toolUseId"] != "call_1" || body["subagentRunId"] != nil {
		t.Fatalf("the bridge's body was modified: %v", body)
	}
	again, _ := subagentApprovalBody(ctx, got).(map[string]interface{})
	if again["toolUseId"] != "run7:call_1" {
		t.Fatalf("a prefixed id was prefixed again: %v", again["toolUseId"])
	}
}

// Every engine of the task has a child runner, and the claim it is launched from carries the run id (which every
// engine's `orbit mcp` reads to leave delegate out), the preamble and no delegate.
func TestEveryEngineHasAChildRunner(t *testing.T) {
	for _, engine := range []string{providerClaude, providerCodex, providerKimi, providerCursor, providerDsh, providerOpenCode, providerAntigravity} {
		if subagentChildRunners[engine] == nil {
			t.Errorf("no child runner for %s", engine)
		}
	}
	parent := &ClaimedSession{SessionID: "s", Provider: providerCodex, RuntimeSessionID: "parent-thread",
		Agent: AgentExecConfig{Provider: providerCodex, PermissionMode: "acceptEdits", Env: map[string]string{"A": "1"}}}
	child := subagentChildJob(parent, AgentExecConfig{Provider: providerCodex, Env: map[string]string{"B": "2"}, PermissionMode: "acceptEdits"},
		subagentDefinition{Name: "explore", Readonly: true}, "run9", providerCodex, "")
	if child.Agent.Env[envSubagentRunID] != "run9" || child.Agent.Env["B"] != "2" || child.Agent.Env["A"] != "" {
		t.Fatalf("child env = %v", child.Agent.Env)
	}
	if child.RuntimeSessionID != "" || child.Agent.PermissionMode != "plan" {
		t.Fatalf("child continues %q in %q", child.RuntimeSessionID, child.Agent.PermissionMode)
	}
	if !strings.HasPrefix(child.Agent.AppendSystemPrompt, subagentPreamble) {
		t.Fatalf("child system prompt = %q", child.Agent.AppendSystemPrompt)
	}
	// Only Claude Code takes a denylist for it: Kimi and DSH refuse any, and every `orbit mcp` leaves delegate out.
	if len(child.Agent.DisallowedTools) != 0 {
		t.Fatalf("a Codex child was given a denylist: %v", child.Agent.DisallowedTools)
	}
	claudeChild := subagentChildJob(parent, AgentExecConfig{}, subagentDefinition{Readonly: true}, "run9", providerClaude, "")
	if !containsString(claudeChild.Agent.DisallowedTools, delegateEngineToolName) || !containsString(claudeChild.Agent.DisallowedTools, "Write") {
		t.Fatalf("a Claude child may delegate or write: %v", claudeChild.Agent.DisallowedTools)
	}
	if parent.Agent.Env[envSubagentRunID] != "" || parent.RuntimeSessionID != "parent-thread" {
		t.Fatalf("the parent's claim was changed: %+v", parent)
	}
	if got := subagentEngine(AgentExecConfig{Provider: "kimi"}, parent); got != providerKimi {
		t.Fatalf("engine of a kimi target = %s", got)
	}
	if got := subagentEngine(AgentExecConfig{}, parent); got != providerCodex {
		t.Fatalf("engine with no target = %s, want the parent's", got)
	}
}

func TestSubagentResumeRefusalSaysWhy(t *testing.T) {
	subagentResumeless["test-engine"] = "it keeps no conversation"
	defer delete(subagentResumeless, "test-engine")
	err := subagentResumeRefusal(&subagentRecord{RunID: "r1", Engine: "test-engine", EngineSession: "x"})
	if err == nil || !strings.Contains(err.Error(), "cannot resume") || !strings.Contains(err.Error(), "it keeps no conversation") {
		t.Fatalf("refusal = %v", err)
	}
	if err := subagentResumeRefusal(&subagentRecord{RunID: "r2", Engine: providerCodex}); err == nil {
		t.Fatal("a Codex run with no thread was resumed")
	}
	if err := subagentResumeRefusal(&subagentRecord{RunID: "r3", Engine: providerCodex, EngineSession: "thr"}); err != nil {
		t.Fatalf("a Codex run with its thread was refused: %v", err)
	}
	// A remote run's conversation is on its workspace's runner, which answers for it.
	if err := subagentResumeRefusal(&subagentRecord{RunID: "r4", Workspace: "orbit-op"}); err != nil {
		t.Fatalf("a remote run was refused here: %v", err)
	}
}

// Kimi opens a call with rawInput null and completes its arguments in a tool_call_update: the child runner tells
// the collector through evSubagentToolInput, which never reaches the parent's stream.
func TestSubagentFileCollectorTakesKimisLateToolInput(t *testing.T) {
	c := newSubagentFileCollector("/work/tree")
	c.note(evToolUse, map[string]interface{}{"id": "0:tool_1", "name": "Edit", "input": nil})
	c.note(evSubagentToolInput, map[string]interface{}{"toolUseId": "0:tool_1", "input": map[string]interface{}{"path": "demo.go"}})
	c.note(evToolResult, map[string]interface{}{"toolUseId": "0:tool_1", "isError": false})
	c.note(evToolUse, map[string]interface{}{"id": "0:tool_2", "name": "Read", "input": nil})
	c.note(evSubagentToolInput, map[string]interface{}{"toolUseId": "0:tool_2", "input": map[string]interface{}{"path": "other.go"}})
	c.note(evToolResult, map[string]interface{}{"toolUseId": "0:tool_2", "isError": false})
	if want := []string{"demo.go"}; !reflect.DeepEqual(c.changed, want) {
		t.Fatalf("changed = %v, want %v", c.changed, want)
	}
	if out, ok := rewriteSubagentEvent("run1", "toolu_parent", evSubagentToolInput, map[string]interface{}{"toolUseId": "0:tool_1"}); ok {
		t.Fatalf("a tool input reached the parent's stream: %v", out)
	}

	got := kimiChildToolInput(kimiRPCMessage{Method: "session/update", Params: []byte(`{"sessionId":"s","update":{"sessionUpdate":"tool_call_update","toolCallId":"0:tool_1","status":"in_progress","rawInput":{"path":"demo.go"}}}`)})
	if got["toolUseId"] != "0:tool_1" || got["kind"] != "tool_call_update" || asString(mapValue(got["input"])["path"]) != "demo.go" {
		t.Fatalf("kimiChildToolInput = %v", got)
	}
	if kimiChildToolInput(kimiRPCMessage{Method: "session/update", Params: []byte(`{"update":{"sessionUpdate":"tool_call","toolCallId":"x","rawInput":null}}`)}) != nil {
		t.Fatal("a call with no arguments yet was reported")
	}
}

// Kimi lets a call of Orbit's own server run past the longest wait `orbit mcp` holds, and `orbit mcp` is told that
// deadline, so a foreground delegate is not cut off at Kimi's 60-second default.
func TestKimiOrbitMCPToolTimeoutCoversTheLongestWait(t *testing.T) {
	entry, _ := kimiMCPConfigRecord(AgentExecConfig{}, "/usr/bin/orbit")["orbit"].(map[string]interface{})
	ms, _ := entry["toolTimeoutMs"].(int)
	longest := time.Duration(maxSessionWaitPolls) * sessionWaitInterval
	if time.Duration(ms)*time.Millisecond < longest || longestInlineWait(kimiOrbitMCPToolTimeout) < longest {
		t.Fatalf("toolTimeoutMs = %d, longest wait %s", ms, longest)
	}
}

// Codex splits an MCP call's name into server and tool; its delegate call takes the name the control plane counts a
// running SubAgent by and the clients draw a SubAgent block for. Its other Orbit tools keep Codex's own spelling.
func TestCodexDelegateCardTakesTheCanonicalName(t *testing.T) {
	if got := codexToolItemName(map[string]interface{}{"server": "orbit", "tool": "delegate"}); got != delegateEngineToolName {
		t.Fatalf("delegate card = %q", got)
	}
	if got := codexToolItemName(map[string]interface{}{"server": "orbit", "tool": "task_list"}); got != "orbit__task_list" {
		t.Fatalf("task_list card = %q", got)
	}
}

// A remote run's record names where it ran, whether this process still holds it or only its run.json is left after a
// restart, so its resume goes there.
func TestSubagentRecordOfARemoteRunNamesItsWorkspace(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	s := &bgJobService{sessionID: "sess1"}
	s.subagents.add(&subagentRun{id: "run1", kind: "general", workspace: "orbit-op", status: subagentStatusDone, done: make(chan struct{})})
	dir := subagentDir("sess1", "run2")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := writeJSONFile(filepath.Join(dir, "run.json"), subagentRecord{RunID: "run2", Type: "general", Workspace: "orbit-op"}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"run1", "run2"} {
		rec, err := s.subagentRecord(id)
		if err != nil {
			t.Fatalf("%s: %v", id, err)
		}
		if rec.Workspace != "orbit-op" || subagentResumeRefusal(rec) != nil {
			t.Fatalf("%s: record %+v, refusal %v", id, rec, subagentResumeRefusal(rec))
		}
	}
}
