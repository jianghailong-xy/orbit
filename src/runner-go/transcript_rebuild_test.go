package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func ev(seq int, typ string, payload map[string]interface{}) StoredEvent {
	return StoredEvent{Seq: seq, Type: typ, Payload: payload, Ts: time.Unix(int64(1700000000+seq), 0).UTC()}
}

// `--resume` reads only the project directory for the process's own cwd, so this escaping is
// load-bearing: get it wrong and the rebuilt file lands somewhere claude never looks. Verified
// against the CLI — every character outside [A-Za-z0-9] becomes '-', runs are NOT collapsed.
func TestClaudeProjectSlug(t *testing.T) {
	cases := map[string]string{
		"/root/.orbit/worktrees/019fc789-9751": "-root--orbit-worktrees-019fc789-9751",
		"/tmp/slug_a.b c-d+e@f":                "-tmp-slug-a-b-c-d-e-f",
		"/root":                                "-root",
	}
	for in, want := range cases {
		if got := claudeProjectSlug(in); got != want {
			t.Fatalf("slug(%q) = %q, want %q", in, got, want)
		}
	}
}

// Reproduces a production failure: the transcript vanished, the claude that was holding it wrote
// a fresh one on exit containing only bookkeeping, and because a file now existed the rebuild
// skipped itself — so `--resume` still died on "No conversation found with session ID" and the
// turn failed. Existence is not the question; holding a conversation is.
func TestShellTranscriptCountsAsMissing(t *testing.T) {
	dir := t.TempDir()
	write := func(name, body string) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	// Verbatim shape of the 655-byte file the dying claude left behind in production.
	shell := write("shell.jsonl",
		`{"type":"last-prompt","lastPrompt":"remember the passphrase","sessionId":"s"}`+"\n"+
			`{"type":"ai-title","aiTitle":"memory test","sessionId":"s"}`+"\n")
	if claudeTranscriptHasConversation(shell) {
		t.Fatal("a transcript with no conversation must count as missing")
	}
	real := write("real.jsonl",
		`{"type":"last-prompt","lastPrompt":"x","sessionId":"s"}`+"\n"+
			`{"type":"user","message":{"role":"user","content":[{"type":"text","text":"hi"}]}}`+"\n")
	if !claudeTranscriptHasConversation(real) {
		t.Fatal("a transcript holding a real turn must be left alone")
	}
	if claudeTranscriptHasConversation(write("empty.jsonl", "")) {
		t.Fatal("an empty file is not a conversation")
	}
	if claudeTranscriptHasConversation(filepath.Join(dir, "absent.jsonl")) {
		t.Fatal("a missing file is not a conversation")
	}
	// A line longer than the read buffer must not be mistaken for the end of the file.
	long := write("long.jsonl",
		`{"type":"ai-title","aiTitle":"`+strings.Repeat("z", transcriptReadBuffer*2)+`"}`+"\n"+
			`{"type":"assistant","message":{"role":"assistant","content":[]}}`+"\n")
	if !claudeTranscriptHasConversation(long) {
		t.Fatal("a conversation record after an oversized line was missed")
	}
}

func TestReplayMessagesFromEvents(t *testing.T) {
	msgs, _, _ := replayMessagesFromEvents([]StoredEvent{
		// Leading assistant chatter has no user turn to answer — the replay must open on a user.
		ev(1, evAssistant, map[string]interface{}{"text": "orphan opener"}),
		ev(2, evUser, map[string]interface{}{"text": "list the files"}),
		// Thinking is dropped: Orbit has the text but not its signature.
		ev(3, evThinking, map[string]interface{}{"text": "let me think"}),
		ev(4, evToolUse, map[string]interface{}{"id": "t1", "name": "Bash", "input": map[string]interface{}{"command": "ls"}}),
		ev(5, evToolResult, map[string]interface{}{"toolUseId": "t1", "content": "a.txt"}),
		// A result whose call never reached the log would make the API reject the replay.
		ev(6, evToolResult, map[string]interface{}{"toolUseId": "ghost", "content": "?"}),
		ev(7, evAssistant, map[string]interface{}{"text": "just a.txt"}),
		// Killed mid-tool: this call never got its result.
		ev(8, evToolUse, map[string]interface{}{"id": "t2", "name": "", "input": nil}),
	})

	var got []string
	for _, m := range msgs {
		for _, b := range m.blocks {
			got = append(got, m.role+"/"+b["type"].(string))
		}
	}
	want := []string{
		"user/text",          // opens on the user turn; the leading assistant text is gone
		"assistant/tool_use", // thinking dropped
		"user/tool_result",
		"assistant/text", // the ghost result was skipped
		"assistant/tool_use",
		"user/tool_result", // synthesized so t2 isn't left unanswered
	}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("blocks = %v, want %v", got, want)
	}
	// An unnamed call (Codex records some) still needs a name the API will accept.
	if name := msgs[4].blocks[0]["name"]; name != "tool" {
		t.Fatalf("unnamed tool_use name = %v, want \"tool\"", name)
	}
	last := msgs[5].blocks[0]
	if last["tool_use_id"] != "t2" || last["is_error"] != true {
		t.Fatalf("synthetic result = %v, want an error result for t2", last)
	}
}

// A subagent's events nest under the Task call that launched it (parentToolUseId). None of them
// belongs in the main conversation; the Task call and its result do, answered by each other
// rather than by a synthetic result forced out by the subagent's interleaved text.
func TestReplayDropsSubagentEvents(t *testing.T) {
	sub := func(p map[string]interface{}) map[string]interface{} {
		p["parentToolUseId"] = "task1"
		return p
	}
	msgs, _, _ := replayMessagesFromEvents([]StoredEvent{
		ev(1, evUser, map[string]interface{}{"text": "investigate the parser"}),
		ev(2, evToolUse, map[string]interface{}{"id": "task1", "name": "Task", "input": map[string]interface{}{
			"description": "Find the parser", "prompt": "SUBAGENT-PROMPT find it"}}),
		ev(3, evAssistant, sub(map[string]interface{}{"text": "SUBAGENT-TEXT looking"})),
		ev(4, evThinking, sub(map[string]interface{}{"text": "SUBAGENT-THINKING"})),
		ev(5, evToolUse, sub(map[string]interface{}{"id": "subgrep", "name": "Grep", "input": map[string]interface{}{"pattern": "SUBAGENT-PATTERN"}})),
		ev(6, evToolResult, sub(map[string]interface{}{"toolUseId": "subgrep", "content": "SUBAGENT-RESULT parser.go"})),
		ev(7, evToolResult, map[string]interface{}{"toolUseId": "task1", "content": "TASK-RESULT it is in parser.go"}),
		ev(8, evAssistant, map[string]interface{}{"text": "it is in parser.go"}),
	})

	var got []string
	for _, m := range msgs {
		b := m.blocks[0]
		got = append(got, m.role+"/"+b["type"].(string))
		raw, _ := json.Marshal(m.blocks)
		for _, marker := range []string{"SUBAGENT-TEXT", "SUBAGENT-THINKING", "SUBAGENT-PATTERN", "SUBAGENT-RESULT", "subgrep"} {
			if strings.Contains(string(raw), marker) {
				t.Fatalf("subagent event leaked into the replay: %s", raw)
			}
		}
	}
	want := []string{"user/text", "assistant/tool_use", "user/tool_result", "assistant/text"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("blocks = %v, want %v", got, want)
	}
	if call := msgs[1].blocks[0]; call["id"] != "task1" || call["name"] != "Task" {
		t.Fatalf("parent call = %v, want the Task call", call)
	}
	// The real result answers the Task call, slimmed like any other: not a synthetic error.
	if res := msgs[2].blocks[0]; res["tool_use_id"] != "task1" || res["is_error"] != false ||
		res["content"] != replayToolOutputOmitted {
		t.Fatalf("parent result = %v, want task1's slimmed result", res)
	}
}

// A log that opens mid-tool-call (the tail of an older run) must not start the replay on the
// tool_result: splitForReplay snaps budget cuts forward to a user turn and would have nowhere to
// land, and the API rejects a conversation that doesn't open on a user message.
func TestReplayOpensOnAUserTurn(t *testing.T) {
	msgs, _, _ := replayMessagesFromEvents([]StoredEvent{
		ev(1, evToolUse, map[string]interface{}{"id": "t1", "name": "Bash", "input": map[string]interface{}{}}),
		ev(2, evToolResult, map[string]interface{}{"toolUseId": "t1", "content": "done"}),
		ev(3, evUser, map[string]interface{}{"text": "carry on"}),
		ev(4, evAssistant, map[string]interface{}{"text": "ok"}),
	})
	if len(msgs) != 2 || !isUserTurnStart(msgs[0]) {
		t.Fatalf("replay must open on the user turn, got %d messages starting %v", len(msgs), msgs[0].blocks)
	}
	// Nothing replayable at all is a rebuild that must not happen, not an empty transcript.
	if got, _, _ := replayMessagesFromEvents([]StoredEvent{
		ev(1, evAssistant, map[string]interface{}{"text": "orphaned"}),
	}); got != nil {
		t.Fatalf("history with no user turn = %v, want nil", got)
	}
}

func TestSplitForReplaySnapsToUserTurn(t *testing.T) {
	mk := func(role, typ, text string) replayMessage {
		return newReplayMessage(role, []map[string]interface{}{{"type": typ, "text": text}}, time.Unix(0, 0))
	}
	big := strings.Repeat("x", 3000) // ~1000 estimated tokens
	msgs := []replayMessage{
		mk("user", "text", big),
		mk("assistant", "text", big),
		mk("user", "text", "second turn"),
		mk("assistant", "tool_use", "call"),
		mk("user", "tool_result", "result"),
	}
	// A budget that reaches back into the middle of turn two must snap forward to its start,
	// never leave the replay opening on the tool_result at index 4.
	if got := splitForReplay(msgs, 1200); got != 2 {
		t.Fatalf("cut = %d, want 2 (start of the second user turn)", got)
	}
	// Everything fits → no compaction.
	if got := splitForReplay(msgs, 100000); got != 0 {
		t.Fatalf("cut = %d, want 0 when the history fits", got)
	}
}

// Claude's own compaction summary is the cheapest possible stand-in for the history it replaced:
// no summarizer call, and it is the same text the live session was actually running on.
func TestStoredCompactSummaryIsReusedAndPositioned(t *testing.T) {
	msgs, summary, cut := replayMessagesFromEvents([]StoredEvent{
		// Dropped by the open-on-a-user-turn trim, which also has to shift `cut` back by one.
		ev(1, evAssistant, map[string]interface{}{"text": "leftover"}),
		// Oversized so the whole history does not fit: the stored summary is only the choice when
		// the history has to be cut, and this test is about that choice.
		ev(2, evUser, map[string]interface{}{"text": strings.Repeat("x", transcriptReplayTokenBudget*8)}),
		ev(3, evAssistant, map[string]interface{}{"text": "done"}),
		ev(4, evSystem, map[string]interface{}{"subtype": "compact_boundary"}),
		ev(5, evSystem, map[string]interface{}{"subtype": "compact_summary", "text": "claude's own summary"}),
		ev(6, evUser, map[string]interface{}{"text": "keep going"}),
	})
	if summary != "claude's own summary" {
		t.Fatalf("stored summary = %q", summary)
	}
	if cut != 2 {
		t.Fatalf("cut = %d, want 2 (the two pre-boundary messages after the trim)", cut)
	}
	// It is preferred over paying to write a new one: the summarizer must not be reached.
	gotCut, gotSummary := planReplay(msgs, summary, cut, func([]replayMessage) string {
		t.Fatal("a stored summary must not trigger a summarizer call")
		return ""
	})
	if gotCut != 2 || gotSummary != "claude's own summary" {
		t.Fatalf("planReplay = (%d, %q), want (2, claude's own summary)", gotCut, gotSummary)
	}
	// A later compaction supersedes an earlier one.
	_, latest, _ := replayMessagesFromEvents([]StoredEvent{
		ev(1, evUser, map[string]interface{}{"text": "start"}),
		ev(2, evSystem, map[string]interface{}{"subtype": "compact_summary", "text": "first"}),
		ev(3, evUser, map[string]interface{}{"text": "more"}),
		ev(4, evSystem, map[string]interface{}{"subtype": "compact_summary", "text": "second"}),
	})
	if latest != "second" {
		t.Fatalf("latest stored summary = %q, want \"second\"", latest)
	}
}

// A stored compact summary is not reached for while the whole history still fits verbatim, even
// with one. The tool results here are what make the unslimmed history overflow the budget (each
// is clipped to transcriptToolResultMaxRunes, so it takes many of them); once slimmed they are
// gone and the history fits, so the replay keeps all of it and writes no summary.
func TestPlanReplayPrefersWholeHistoryOverStoredSummary(t *testing.T) {
	events := []StoredEvent{ev(1, evUser, map[string]interface{}{"text": "old work"})}
	for i := 0; i < 20; i++ {
		id := fmt.Sprintf("t%d", i)
		events = append(events,
			ev(len(events)+1, evToolUse, map[string]interface{}{"id": id, "name": "Bash", "input": map[string]interface{}{"command": "cat big.log"}}),
			ev(len(events)+2, evToolResult, map[string]interface{}{"toolUseId": id, "content": strings.Repeat("x", transcriptToolResultMaxRunes)}),
		)
	}
	events = append(events,
		ev(len(events)+1, evAssistant, map[string]interface{}{"text": "done"}),
		ev(len(events)+2, evSystem, map[string]interface{}{"subtype": "compact_boundary"}),
		ev(len(events)+3, evSystem, map[string]interface{}{"subtype": "compact_summary", "text": "claude's own summary"}),
		ev(len(events)+4, evUser, map[string]interface{}{"text": "keep going"}),
	)
	if raw, _, _ := messagesFromEvents(events, false); splitForReplay(raw, transcriptReplayTokenBudget) == 0 {
		t.Fatal("test setup: the unslimmed history must overflow the budget")
	}
	msgs, summary, cut := replayMessagesFromEvents(events)
	if summary == "" || cut == 0 {
		t.Fatalf("test setup: want a stored summary with a pre-boundary cut, got (%d, %q)", cut, summary)
	}
	if splitForReplay(msgs, transcriptReplayTokenBudget) != 0 {
		t.Fatal("test setup: the slimmed history must fit the budget")
	}
	gotCut, gotSummary := planReplay(msgs, summary, cut, func([]replayMessage) string {
		t.Fatal("a history that fits verbatim must not reach the summarizer")
		return ""
	})
	if gotCut != 0 || gotSummary != "" {
		t.Fatalf("planReplay = (%d, %q), want (0, \"\") — replay the whole history, no summary", gotCut, gotSummary)
	}
}

// A stored summary only helps if what came AFTER it still fits; otherwise the budget has to pick
// the split itself, and reusing the stale boundary would replay straight past the window.
func TestOversizedTailFallsBackToBudgetSplit(t *testing.T) {
	mk := func(role, typ, text string) replayMessage {
		return newReplayMessage(role, []map[string]interface{}{{"type": typ, "text": text}}, time.Unix(0, 0))
	}
	huge := strings.Repeat("y", transcriptReplayTokenBudget*4) // comfortably over budget
	msgs := []replayMessage{
		mk("user", "text", "before the compaction"),
		mk("user", "text", huge),
		mk("user", "text", "the newest turn"),
	}
	cut, summary := planReplay(msgs, "stale summary", 1, func([]replayMessage) string { return "freshly written" })
	if cut == 1 || summary == "stale summary" {
		t.Fatalf("an over-budget tail must not reuse the stored boundary, got (%d, %q)", cut, summary)
	}
	if cut != 2 {
		t.Fatalf("cut = %d, want 2 (the only turn that fits)", cut)
	}
}

// Claude's summary already opens with its own explanation; only one we wrote needs introducing.
func TestSummaryPreambleIsNotDoubled(t *testing.T) {
	own := compactSummaryMarker + " that ran out of context.\n\nSummary:\nstuff"
	if got := withCompactPreamble(own); got != own {
		t.Fatalf("claude's own summary was rewritten:\n%s", got)
	}
	ours := withCompactPreamble("we wrote this")
	if !strings.HasPrefix(ours, rebuiltSummaryPreamble) || strings.Count(ours, "Summary:") != 1 {
		t.Fatalf("generated summary preamble is wrong:\n%s", ours)
	}
}

// The compact boundary is what keeps a rebuilt long session inside the context window: the
// pre-boundary records stay in the file for the transcript UI, but parentUuid: null cuts the
// chain the CLI walks back from the tail, so only the summary and what follows reach the model.
func TestRenderTranscriptJSONLCompactBoundary(t *testing.T) {
	job := &ClaimedSession{SessionUUID: "11111111-2222-4333-8444-555555555555", Branch: "feat/x"}
	job.Agent.Model = "claude-opus-4-5"
	mk := func(role, text string) replayMessage {
		return newReplayMessage(role, []map[string]interface{}{{"type": "text", "text": text}}, time.Unix(1700000000, 0))
	}
	msgs := []replayMessage{mk("user", "old"), mk("assistant", "older reply"), mk("user", "recent")}

	data, err := renderTranscriptJSONL(msgs, 2, "the summary", job, "/work")
	if err != nil {
		t.Fatal(err)
	}
	var recs []map[string]interface{}
	for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		var r map[string]interface{}
		if err := json.Unmarshal([]byte(line), &r); err != nil {
			t.Fatal(err)
		}
		recs = append(recs, r)
	}
	if len(recs) != 5 {
		t.Fatalf("records = %d, want 5 (2 head + boundary + summary + 1 tail)", len(recs))
	}
	boundary, summary, tail := recs[2], recs[3], recs[4]
	if boundary["subtype"] != "compact_boundary" || boundary["parentUuid"] != nil {
		t.Fatalf("boundary must cut the chain: %v", boundary)
	}
	if boundary["logicalParentUuid"] != recs[1]["uuid"] {
		t.Fatalf("boundary lost its lineage to the pre-compact tail")
	}
	if summary["isCompactSummary"] != true || summary["parentUuid"] != boundary["uuid"] {
		t.Fatalf("summary must hang off the boundary: %v", summary)
	}
	if !strings.Contains(summary["message"].(map[string]interface{})["content"].(string), "the summary") {
		t.Fatalf("summary text missing")
	}
	if tail["parentUuid"] != summary["uuid"] {
		t.Fatalf("replayed tail must chain from the summary, got %v", tail["parentUuid"])
	}
	// Every record still carries the identity claude expects to read back.
	for i, r := range recs {
		if r["sessionId"] != job.SessionUUID || r["cwd"] != "/work" || r["gitBranch"] != "feat/x" {
			t.Fatalf("record %d lost its session identity: %v", i, r)
		}
	}
	// Rebuilding twice must produce the same file.
	again, _ := renderTranscriptJSONL(msgs, 2, "the summary", job, "/work")
	if string(again) != string(data) {
		t.Fatalf("rebuild is not deterministic")
	}
}

// Without a summary there is no boundary at all — one unbroken chain from the first record.
func TestRenderTranscriptJSONLNoCompaction(t *testing.T) {
	job := &ClaimedSession{SessionUUID: "11111111-2222-4333-8444-555555555555"}
	msgs := []replayMessage{
		newReplayMessage("user", []map[string]interface{}{{"type": "text", "text": "hi"}}, time.Unix(0, 0)),
		newReplayMessage("assistant", []map[string]interface{}{{"type": "text", "text": "hello"}}, time.Unix(0, 0)),
	}
	data, err := renderTranscriptJSONL(msgs, 0, "", job, "/work")
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 2 {
		t.Fatalf("records = %d, want 2", len(lines))
	}
	var first, second map[string]interface{}
	_ = json.Unmarshal([]byte(lines[0]), &first)
	_ = json.Unmarshal([]byte(lines[1]), &second)
	if first["parentUuid"] != nil {
		t.Fatalf("first record must open the chain")
	}
	if second["parentUuid"] != first["uuid"] {
		t.Fatalf("chain broken")
	}
	if body := second["message"].(map[string]interface{}); body["model"] == nil || body["stop_reason"] != "end_turn" {
		t.Fatalf("assistant record is missing its message envelope: %v", body)
	}
}

// slimFixture is one session's worth of stored events with every kind of tool traffic a rebuild
// hollows out. Each payload that must NOT survive carries a marker of its own, so a test can ask
// the rebuilt file whether any of it leaked.
type slimFixture struct {
	events                          []StoredEvent
	userText, assistantText         string
	longCommand, oldString, newText string
	errorText                       string
	leaks                           []string // markers of tool output, written content and thinking
}

func newSlimFixture() slimFixture {
	f := slimFixture{
		// Longer than the old 20,000-rune result cap: conversation text is never clipped.
		userText:      "fix the parser. " + strings.Repeat("the spec says so. ", 2000),
		assistantText: "the parser is fixed. " + strings.Repeat("here is why. ", 2000),
		longCommand:   "go test ./... " + strings.Repeat("-run TestParser ", 60),
		oldString:     "OLD-HEAD " + strings.Repeat("o", 5000) + " OLD-TAIL",
		newText:       "NEW-HEAD " + strings.Repeat("n", 5000) + " NEW-TAIL",
		errorText:     "ERR-HEAD exit status 1\n" + strings.Repeat("stack frame\n", 1000) + "ERR-TAIL",
		leaks: []string{
			"THINKING-MARKER", "READ-OUTPUT", "BASH-OUTPUT", "EDIT-OUTPUT", "WRITE-OUTPUT",
			"WRITE-CONTENT", "OTHER-OUTPUT", "OTHER-TAIL", "OLD-TAIL", "NEW-TAIL", "ERR-TAIL",
		},
	}
	big := func(marker string) string { return strings.Repeat(marker+" line of tool output\n", 20000) }
	f.events = []StoredEvent{
		ev(1, evUser, map[string]interface{}{"text": f.userText}),
		ev(2, evThinking, map[string]interface{}{"text": "THINKING-MARKER where is the parser"}),
		ev(3, evToolUse, map[string]interface{}{"id": "read", "name": "Read", "input": map[string]interface{}{
			"file_path": "/repo/parser.go", "offset": float64(10), "limit": float64(2000)}}),
		ev(4, evToolResult, map[string]interface{}{"toolUseId": "read", "content": big("READ-OUTPUT")}),
		ev(5, evToolUse, map[string]interface{}{"id": "bash", "name": "Bash", "input": map[string]interface{}{
			"command": f.longCommand, "description": "Run the parser tests"}}),
		// The block form a tool returns its output in is flattened and dropped like any other.
		ev(6, evToolResult, map[string]interface{}{"toolUseId": "bash", "content": []interface{}{
			map[string]interface{}{"type": "text", "text": big("BASH-OUTPUT")}}}),
		ev(7, evToolUse, map[string]interface{}{"id": "edit", "name": "Edit", "input": map[string]interface{}{
			"file_path": "/repo/parser.go", "old_string": f.oldString, "new_string": f.newText}}),
		ev(8, evToolResult, map[string]interface{}{"toolUseId": "edit", "content": "EDIT-OUTPUT the file was updated"}),
		ev(9, evToolUse, map[string]interface{}{"id": "write", "name": "Write", "input": map[string]interface{}{
			"file_path": "/repo/parser_test.go", "content": strings.Repeat("WRITE-CONTENT\n", 40)}}),
		ev(10, evToolResult, map[string]interface{}{"toolUseId": "write", "content": "WRITE-OUTPUT file created"}),
		ev(11, evToolUse, map[string]interface{}{"id": "fail", "name": "Bash", "input": map[string]interface{}{
			"command": "go vet ./..."}}),
		ev(12, evToolResult, map[string]interface{}{"toolUseId": "fail", "content": f.errorText, "isError": true}),
		ev(13, evToolUse, map[string]interface{}{"id": "other", "name": "mcp__orbit__task_comment", "input": map[string]interface{}{
			"body": "OTHER-HEAD " + strings.Repeat("b", 5000) + " OTHER-TAIL"}}),
		ev(14, evToolResult, map[string]interface{}{"toolUseId": "other", "content": big("OTHER-OUTPUT")}),
		ev(15, evToolUse, map[string]interface{}{"id": "short", "name": "TodoWrite", "input": map[string]interface{}{
			"todos": []interface{}{"fix the parser"}}}),
		ev(16, evToolResult, map[string]interface{}{"toolUseId": "short", "content": "OTHER-OUTPUT todos saved"}),
		ev(17, evAssistant, map[string]interface{}{"text": f.assistantText}),
	}
	return f
}

// The whole point of a rebuild is the conversation, and tool output used to crowd it out of the
// replay budget. This reads back the file a rebuild writes: the user's and the assistant's words
// are whole, every tool call is still there and still answered, and what each one read or printed
// is gone, along with the thinking.
func TestRebuiltTranscriptKeepsConversationAndSlimsToolTraffic(t *testing.T) {
	f := newSlimFixture()
	msgs, _, _ := replayMessagesFromEvents(f.events)
	// Slimmed before the tokens are estimated: megabytes of tool output no longer cost budget.
	if cut := splitForReplay(msgs, transcriptReplayTokenBudget); cut != 0 {
		t.Fatalf("cut = %d, want 0: the slimmed history fits the replay budget whole", cut)
	}
	job := &ClaimedSession{SessionUUID: "11111111-2222-4333-8444-555555555555"}
	data, err := renderTranscriptJSONL(msgs, 0, "", job, "/work")
	if err != nil {
		t.Fatal(err)
	}
	for _, marker := range f.leaks {
		if strings.Contains(string(data), marker) {
			t.Fatalf("the rebuilt transcript carries %s", marker)
		}
	}

	// Read the file back the way the CLI does: one record per line, blocks under message.content.
	type block = map[string]interface{}
	var texts []string
	calls := map[string]block{}   // tool_use id → block
	results := map[string]block{} // tool_use id → the tool_result in the record right after it
	var awaiting string
	for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		var rec struct {
			Type    string `json:"type"`
			Message struct {
				Content []block `json:"content"`
			} `json:"message"`
		}
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatal(err)
		}
		if len(rec.Message.Content) != 1 {
			t.Fatalf("record holds %d blocks, want 1: %s", len(rec.Message.Content), clip(line, 200))
		}
		b := rec.Message.Content[0]
		if awaiting != "" && (b["type"] != "tool_result" || b["tool_use_id"] != awaiting) {
			t.Fatalf("call %s is not answered by the next record, got %v", awaiting, b["type"])
		}
		awaiting = ""
		switch b["type"] {
		case "text":
			texts = append(texts, rec.Type+": "+b["text"].(string))
		case "tool_use":
			awaiting = b["id"].(string)
			calls[awaiting] = b
		case "tool_result":
			if _, called := calls[b["tool_use_id"].(string)]; !called || rec.Type != "user" {
				t.Fatalf("result %v does not follow its call", b["tool_use_id"])
			}
			results[b["tool_use_id"].(string)] = b
		default:
			t.Fatalf("unexpected %v block in a rebuilt transcript", b["type"])
		}
	}
	if awaiting != "" {
		t.Fatalf("call %s was left unanswered", awaiting)
	}

	if len(texts) != 2 || texts[0] != "user: "+f.userText || texts[1] != "assistant: "+f.assistantText {
		t.Fatalf("user and assistant text must come back whole, got %d text blocks", len(texts))
	}
	if len(calls) != 7 || len(results) != 7 {
		t.Fatalf("calls = %d, results = %d, want 7 of each", len(calls), len(results))
	}
	clipped := func(s string, n int) string { return string([]rune(s)[:n]) + "…" }
	wantInputs := map[string]block{
		"read": {"file_path": "/repo/parser.go"},
		"bash": {"command": clipped(f.longCommand, replayToolInputMaxRunes)},
		"edit": {
			"file_path":  "/repo/parser.go",
			"old_string": clipped(f.oldString, replayToolDetailMaxRunes),
			"new_string": clipped(f.newText, replayToolDetailMaxRunes),
		},
		"write": {"file_path": "/repo/parser_test.go", "content": "[40 lines]"},
		"fail":  {"command": "go vet ./..."},
		// A short input of any other tool is kept as it was.
		"short": {"todos": []interface{}{"fix the parser"}},
	}
	wantNames := map[string]string{"read": "Read", "bash": "Bash", "edit": "Edit", "write": "Write",
		"fail": "Bash", "other": "mcp__orbit__task_comment", "short": "TodoWrite"}
	for id, name := range wantNames {
		if calls[id]["name"] != name {
			t.Fatalf("call %s is named %v, want %s", id, calls[id]["name"], name)
		}
	}
	for id, want := range wantInputs {
		got, _ := json.Marshal(calls[id]["input"])
		w, _ := json.Marshal(want)
		if string(got) != string(w) {
			t.Fatalf("%s input = %s\nwant %s", id, clip(string(got), 400), clip(string(w), 400))
		}
	}
	// A long input of any other tool keeps its opening, inside an object the API still accepts.
	other, _ := calls["other"]["input"].(block)
	opening, _ := other["input"].(string)
	if len(other) != 1 || !strings.HasPrefix(opening, `{"body":"OTHER-HEAD bbb`) ||
		len([]rune(opening)) != replayToolInputMaxRunes+1 {
		t.Fatalf("other input = %s", clip(opening, 400))
	}

	for id, r := range results {
		if id == "fail" {
			continue
		}
		if r["content"] != "[output not carried over]" || r["is_error"] != false {
			t.Fatalf("%s result = %v (is_error %v), want the one-line stand-in", id, r["content"], r["is_error"])
		}
	}
	// A failure is what the turns after it were about: its opening is kept, and only that.
	failed := results["fail"]
	if failed["is_error"] != true || failed["content"] != clipped(f.errorText, replayToolDetailMaxRunes) {
		t.Fatalf("error result = %s (is_error %v)", clip(asString(failed["content"]), 200), failed["is_error"])
	}
	if n := len([]rune(asString(failed["content"]))); n < 1000 || n > 2001 {
		t.Fatalf("error result keeps %d runes, want its first 1-2k", n)
	}
}

// Each slim rule on its own, at the edges the end-to-end case does not reach.
func TestSlimToolInput(t *testing.T) {
	long := strings.Repeat("p", 1000)
	cases := []struct {
		name  string
		input interface{}
		want  string
	}{
		// A search is its pattern as much as its path.
		{"Grep", map[string]interface{}{"pattern": "func main", "path": "/repo", "output_mode": "content", "-n": true},
			`{"path":"/repo","pattern":"func main"}`},
		{"Glob", map[string]interface{}{"pattern": "**/*.go"}, `{"pattern":"**/*.go"}`},
		{"Read", map[string]interface{}{"file_path": long},
			`{"file_path":"` + long[:replayToolInputMaxRunes] + `…"}`},
		// Short strings are kept whole, with no ellipsis.
		{"Edit", map[string]interface{}{"file_path": "/a", "old_string": "x", "new_string": "y", "replace_all": true},
			`{"file_path":"/a","new_string":"y","old_string":"x"}`},
		{"Write", map[string]interface{}{"file_path": "/a", "content": ""}, `{"content":"[0 lines]","file_path":"/a"}`},
		{"Write", map[string]interface{}{"file_path": "/a", "content": "one\ntwo"}, `{"content":"[2 lines]","file_path":"/a"}`},
		{"Write", map[string]interface{}{"file_path": "/a", "content": "one\ntwo\n"}, `{"content":"[2 lines]","file_path":"/a"}`},
		// The API needs an object for an input, whatever was recorded.
		{"Bash", nil, `{}`},
		{"tool", nil, `{}`},
		{"tool", "a bare string", `{"input":"\"a bare string\""}`},
	}
	for _, c := range cases {
		got, _ := json.Marshal(slimToolInput(c.name, c.input))
		if string(got) != c.want {
			t.Fatalf("slimToolInput(%s, %v) = %s, want %s", c.name, c.input, got, c.want)
		}
	}
}

// The digest is what the summarizer reads and what stands in for it when it is unavailable, so it
// shows tool traffic the way the rebuilt transcript does: one line for a call, one for a failure,
// nothing for output that was not carried over.
func TestReplayDigestTracesToolCallsOnOneLine(t *testing.T) {
	f := newSlimFixture()
	msgs, _, _ := replayMessagesFromEvents(f.events)
	digest := replayDigest(msgs, transcriptSummaryInputTokenBudget)
	for _, marker := range f.leaks {
		if strings.Contains(digest, marker) {
			t.Fatalf("the digest carries %s", marker)
		}
	}
	if !strings.Contains(digest, "user: "+f.userText) || !strings.Contains(digest, "assistant: "+f.assistantText) {
		t.Fatal("the digest must keep user and assistant text whole")
	}
	var lines []string
	for _, line := range strings.Split(digest, "\n") {
		if strings.HasPrefix(line, "assistant called ") || strings.HasPrefix(line, "tool ") {
			lines = append(lines, line)
		}
	}
	// What each line opens with, in call order; the two whole ones are given whole.
	want := []string{
		`assistant called Read({"file_path":"/repo/parser.go"})`,
		`assistant called Bash({"command":"go test ./... -run TestParser `,
		`assistant called Edit({"file_path":"/repo/parser.go","new_string":"NEW-HEAD nnn`,
		`assistant called Write({"content":"[40 lines]","file_path":"/repo/parser_test.go"})`,
		`assistant called Bash({"command":"go vet ./..."})`,
		// The failure's many lines come to one.
		`tool error: ERR-HEAD exit status 1 stack frame stack frame `,
		`assistant called mcp__orbit__task_comment({"input":"{\"body\":\"OTHER-HEAD bbb`,
		`assistant called TodoWrite({"todos":["fix the parser"]})`,
	}
	if len(lines) != len(want) {
		t.Fatalf("digest has %d tool lines, want %d:\n%s", len(lines), len(want), clip(strings.Join(lines, "\n"), 2000))
	}
	for i, w := range want {
		whole := strings.HasSuffix(w, ")")
		if whole && lines[i] != w || !strings.HasPrefix(lines[i], w) {
			t.Fatalf("digest tool line %d = %s\nwant %s", i+1, clip(lines[i], 200), w)
		}
	}
	if strings.Contains(digest, replayToolOutputOmitted) {
		t.Fatal("a successful result has no line of its own in the digest")
	}
}

// An import vouches for its events by replaying them and comparing with the transcript it read,
// which only works on the whole tool traffic: that replay is not the slimmed one.
func TestVerbatimMessagesKeepToolTrafficWhole(t *testing.T) {
	f := newSlimFixture()
	msgs := verbatimMessagesFromEvents(f.events)
	slim, _, _ := replayMessagesFromEvents(f.events)
	if len(msgs) != len(slim) {
		t.Fatalf("verbatim = %d messages, slimmed = %d: slimming must not change the sequence", len(msgs), len(slim))
	}
	edit, written := msgs[5].blocks[0], msgs[6].blocks[0]
	if in := edit["input"].(map[string]interface{}); in["old_string"] != f.oldString || in["new_string"] != f.newText {
		t.Fatal("the verbatim replay must keep an Edit's strings whole")
	}
	if written["content"] != "EDIT-OUTPUT the file was updated" {
		t.Fatalf("the verbatim replay must keep a result's output, got %v", written["content"])
	}
}

// A moved session's rebuilt conversation tells the model the directory changed, names the branch its
// earlier work is on and says to re-read files — in what the model reads, with or without a summary,
// whether the session came from another runner or from another directory on this one.
func TestRebuiltTranscriptTellsAMovedSessionToReReadFiles(t *testing.T) {
	// Over the replay budget, so the stored compaction summary stands in for what came before it.
	long := []StoredEvent{
		ev(1, evUser, map[string]interface{}{"text": strings.Repeat("y", transcriptReplayTokenBudget*4)}),
		ev(2, evSystem, map[string]interface{}{"subtype": "compact_summary", "text": "we renamed the widget"}),
		ev(3, evUser, map[string]interface{}{"text": "now the gadget"}),
	}
	short := []StoredEvent{
		ev(1, evUser, map[string]interface{}{"text": "rename the widget"}),
		ev(2, evAssistant, map[string]interface{}{"text": "done"}),
	}
	for _, tc := range []struct {
		name          string
		events        []StoredEvent
		otherRunner   bool
		otherDir      bool
		wantNote      bool
		wantInSummary bool
	}{
		{name: "from another runner, whole history", events: short, otherRunner: true, wantNote: true},
		{name: "from another runner, summarized", events: long, otherRunner: true, wantNote: true, wantInSummary: true},
		{name: "from another directory, whole history", events: short, otherDir: true, wantNote: true},
		{name: "from another directory, summarized", events: long, otherDir: true, wantNote: true, wantInSummary: true},
		{name: "not moved", events: short},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("ORBIT_HOME", t.TempDir())
			t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
			execDir := t.TempDir()
			job := moveJob()
			job.Branch = "orbit/rename-the-widget"
			job.Resume, job.MaxSeq = true, len(tc.events)

			scratch := runDir(job.SessionID)
			if err := os.MkdirAll(scratch, 0o755); err != nil {
				t.Fatal(err)
			}
			switch {
			case tc.otherDir:
				writeSessionMeta(scratch, job, t.TempDir())
			case !tc.otherRunner:
				// The session's first run was here, before it had any history.
				first := *job
				first.Resume, first.MaxSeq = false, 0
				writeSessionMeta(scratch, &first, execDir)
			}
			// As a run does: its directory is recorded before its engine starts.
			writeSessionMeta(scratch, job, execDir)

			api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_ = json.NewEncoder(w).Encode(StoredEventsResponse{Events: tc.events})
			}))
			t.Cleanup(api.Close)
			if !ensureClaudeTranscript(context.Background(), NewTransport(api.URL, "runner-token"), job, execDir, noEmit) {
				t.Fatal("nothing to resume")
			}
			path, _ := claudeTranscriptPath(execDir, job.SessionUUID)
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			// The model reads from the last compact boundary on.
			read := string(data)
			if i := strings.LastIndex(read, `"subtype":"compact_boundary"`); i >= 0 {
				read = read[i:]
			} else if tc.wantInSummary {
				t.Fatal("expected a summarized rebuild")
			}
			for _, want := range []string{
				// As the transcript, which is JSON, spells the path: a Windows one has its backslashes escaped.
				"the working directory of this session has changed. It is now " + strings.Trim(quoteJSON(execDir), `"`),
				"on branch orbit/rename-the-widget in the previous workspace",
				"re-read files before relying on their contents",
			} {
				if got := strings.Count(read, want); tc.wantNote && got != 1 || !tc.wantNote && got != 0 {
					t.Errorf("%q appears %d times in what the model reads", want, got)
				}
			}
		})
	}
}
