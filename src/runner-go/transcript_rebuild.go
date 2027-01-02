package main

// Rebuilding a Claude Code transcript from Orbit's event archive.
//
// `claude --resume <uuid>` reads ~/.claude/projects/<cwd-slug>/<uuid>.jsonl and nothing else. On
// a machine that never ran the session — a different runner, a wiped ~/.claude, a moved
// worktree — it fails with "No conversation found with session ID" and the whole conversation is
// gone even though Orbit still has every event. This rebuilds that file first.
//
// The replay is bounded. Orbit's log is the history BEFORE any of Claude's own compactions, so
// replaying a long session whole would not fit the context window. Everything past the budget is
// summarized behind a synthetic `compact_boundary` — the same record Claude writes when it
// compacts itself. Its `parentUuid: null` cuts the chain the CLI walks back from the tail, so
// the pre-boundary records stay in the file (and in the transcript UI) without entering the
// model's context.

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// Estimated tokens of verbatim history allowed back into the model's context. Sized well
	// under a 200k window so the agent's system prompt, its tool definitions and the turn that
	// triggered the resume still fit alongside the replay.
	transcriptReplayTokenBudget = 100000
	// Ceiling on what the one-shot summarizer is fed, so condensing a million-token session
	// stays a single bounded call. History older than this is dropped with a note in the digest.
	transcriptSummaryInputTokenBudget = 60000
	// A fast, cheap tier: the summary is prose about a conversation, not fresh reasoning over
	// the code. Same reasoning as commitMsgModel.
	transcriptSummaryModel   = "sonnet"
	transcriptSummaryTimeout = 3 * time.Minute
	// Stored tool payloads reach ~1MB, so ask for modest pages rather than the server's cap.
	transcriptFetchPageSize = 300
	// Backstop so a runaway log can't make a rebuild page forever.
	transcriptFetchMaxEvents = 20000
	// Per-tool-result cap where results are kept verbatim: the unslimmed replay an import checks
	// its round trip against (transcript_import.go). A rebuild keeps no successful output at all.
	transcriptToolResultMaxRunes = 20000
	// What a rebuild keeps of past tool traffic, which would otherwise fill the replay budget and
	// push the conversation itself behind the summary. A call keeps what says what it did (a
	// path, a command, a pattern) within replayToolInputMaxRunes; an Edit's strings and a failed
	// call's error, the two things later turns reason from, get replayToolDetailMaxRunes; a
	// successful result is replaced by replayToolOutputOmitted.
	replayToolInputMaxRunes  = 300
	replayToolDetailMaxRunes = 1500
	replayToolOutputOmitted  = "[output not carried over]"
	// How far into an existing transcript to look for a conversation record before calling it
	// empty. A real one opens on a user turn within the first few lines; this is only a bound on
	// how much bookkeeping a degenerate file can make us read.
	transcriptConversationScanCap = 4 << 20
)

// ensureClaudeTranscript rebuilds the session's local Claude transcript when this machine does
// not have it where the CLI will read it, so the caller's `--resume` finds a conversation.
// Best-effort throughout: every failure is logged and returned, never raised, so a rebuild that
// cannot happen still leaves the spawn to be made.
//
// It reports one thing to its caller — whether this machine provably has nothing to resume, in
// which case the spawn must open the conversation instead. That is a question about the disk, not
// about the claim: `--resume` on a conversation no machine holds is fatal in a way the caller
// cannot otherwise see coming (claude exits without a reply, the turn ends as
// error_during_execution, and every later claim repeats it), while the reverse mistake is already
// recovered from. False is returned only for the case that is KNOWABLE: Orbit has no replayable
// message to rebuild from, so no retry and no other machine will find a conversation either. A
// failure that leaves the question open — the events could not be read, the rebuilt file could
// not be written — answers true and keeps the resume, because that failure is the recoverable
// one: a later attempt can rebuild a history this one merely failed to fetch, whereas reopening
// would drop it for good.
//
// "Where the CLI will read it" is the whole of the first question, so it is asked of that path and
// never of a glob over every project directory: a worktree that moved leaves the conversation
// under the old cwd's slug, which `--resume` cannot read. Finding it there is the reason to
// rebuild here, never a reason to skip the rebuild and resume into nothing. The one other directory
// read is the exact one runs/<id>/meta.json records this session last running in: a session moved
// to another workspace on this machine has its conversation there, and copies it over whole.
func ensureClaudeTranscript(ctx context.Context, t *Transport, job *ClaimedSession, execDir string, emit emitFn) bool {
	// The account the session runs on decides where its conversation lives: `--resume` reads the
	// transcript out of the CLI's own config directory, so a rebuild into the runner's default one
	// would write a file that session never reads.
	base, err := claudeSessionAccountDir(job.Agent.Env, execDir)
	if err != nil {
		logln("transcript rebuild: cannot resolve the claude config dir:", err)
		return true
	}
	path, err := claudeTranscriptPathIn(base, execDir, job.SessionUUID)
	if err != nil {
		logln("transcript rebuild: cannot resolve transcript path:", err)
		return true
	}
	// A session switched to this machine from another, or moved here from another runner's workspace, had
	// its last turns there, so a conversation found here is one it left behind on an earlier stay: set
	// aside, never resumed, and rebuilt below whole.
	arrived := arrivedByMachineMove(job.SessionID) || conversationRanElsewhere(job.SessionID)
	if arrived {
		if err := os.Rename(path, path+".before-move"); err != nil && !os.IsNotExist(err) {
			logln("transcript rebuild: cannot set aside the conversation left here before", job.SessionID, "moved:", err)
		}
	}
	// A session moved to another of this machine's workspaces left its conversation under the
	// directory it last ran in: carry that across whole, where the rebuild below would shorten a long
	// one. Asked before the conversation here is trusted, because a session moved back finds the copy
	// it left here, without the turns it had since.
	if !arrived && carryMovedClaudeConversation(base, job, execDir, path) {
		return true
	}
	// A session moved to another of this machine's Claude accounts left its conversation in the one it
	// ran on: carry that across whole, where the rebuild below would shorten a long one. Asked before the
	// conversation here is trusted for the same reason: a session moved back to an account finds the copy
	// it left here, without the turns it had on the other account since.
	if !arrived && carryClaudeConversation(base, execDir, job.SessionUUID, path) {
		return true
	}
	if !arrived && claudeTranscriptHasConversation(path) {
		return true
	}
	events, err := fetchStoredEvents(ctx, t, job.SessionID)
	if err != nil {
		logln("transcript rebuild: cannot fetch stored events:", err)
		return true
	}
	msgs, storedSummary, storedCut := replayMessagesFromEvents(events)
	if len(msgs) == 0 {
		logln("transcript rebuild: no replayable history for session", job.SessionID)
		settleMachineMoveArrival(job.SessionID)
		return false
	}
	cut, summary := planReplay(msgs, storedSummary, storedCut, func(head []replayMessage) string {
		return summarizeSessionHead(ctx, job, head)
	})
	data, err := renderTranscriptJSONL(msgs, cut, summary, job, execDir)
	if err != nil {
		logln("transcript rebuild: cannot render transcript:", err)
		return true
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		logln("transcript rebuild: cannot create project dir:", err)
		return true
	}
	if err := writeFileAtomically(path, data, 0o644); err != nil {
		logln("transcript rebuild: cannot write transcript:", err)
		return true
	}
	settleMachineMoveArrival(job.SessionID)
	logln("transcript rebuild: restored", len(msgs), "messages for", job.SessionID,
		"("+strconv.Itoa(cut), "summarized behind a compact boundary)")
	// No client renders this, but it is the durable answer to "why did the agent forget the
	// earlier part of this session" — the one question a silently-degraded resume provokes.
	emit(evSystem, map[string]interface{}{
		"subtype":    "transcript_rebuilt",
		"messages":   len(msgs),
		"summarized": cut,
	})
	return true
}

// claudeTranscriptPath is where Claude Code keeps one session's transcript. `--resume` looks ONLY
// in the directory for the process's own cwd — the same session id under a different project
// directory comes back as "No conversation found" — so the escaping has to match Claude's
// exactly: every character outside [A-Za-z0-9] becomes '-', with runs left uncollapsed
// (/root/.orbit/x → -root--orbit-x). Non-ASCII path segments are the one untested corner; they
// degrade to a directory Claude won't read, which is the same failure as not rebuilding at all.
func claudeTranscriptPath(cwd, sessionUUID string) (string, error) {
	base, err := effectiveClaudeConfigDir(os.Environ(), cwd)
	if err != nil {
		return "", err
	}
	return claudeTranscriptPathIn(base, cwd, sessionUUID)
}

// claudeTranscriptPathIn is claudeTranscriptPath for one config directory: the CLI writes a
// session's transcript under <base>/projects/<slug>/, so a session dispatched onto an account keeps
// its conversation in that account's directory and nowhere else.
func claudeTranscriptPathIn(base, cwd, sessionUUID string) (string, error) {
	// A session's cwd can be a workspace workDir straight off the claim, which is stored as the
	// user typed it: filepath.Abs would hang a leading `~` off this process's own cwd and name a
	// project directory that has never existed.
	abs, err := filepath.Abs(expandTilde(cwd))
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "projects", claudeProjectSlug(abs), sessionUUID+".jsonl"), nil
}

// claudeTranscriptHasConversation reports whether a transcript file holds an actual conversation.
// The file merely existing is not enough, and assuming it was is how a rebuild silently skips the
// case it exists for: a claude whose transcript disappeared under it rewrites one on exit holding
// nothing but bookkeeping (`last-prompt`, `ai-title`), and `--resume` rejects that with the very
// same "No conversation found with session ID" as a missing file. Verified in production.
//
// A file with SOME conversation is left alone: telling a truncated transcript from a complete one
// would mean pulling the whole event log on every single resume, which is a different and far
// rarer failure than this one.
func claudeTranscriptHasConversation(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	r := bufio.NewReaderSize(f, transcriptReadBuffer)
	for read := 0; read < transcriptConversationScanCap; {
		line, err := r.ReadString('\n')
		read += len(line)
		var rec struct {
			Type string `json:"type"`
		}
		if json.Unmarshal([]byte(line), &rec) == nil && (rec.Type == "user" || rec.Type == "assistant") {
			return true
		}
		if err != nil {
			return false
		}
	}
	return false
}

func claudeProjectSlug(path string) string {
	var b strings.Builder
	for _, r := range path {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('-')
	}
	return b.String()
}

func fetchStoredEvents(ctx context.Context, t *Transport, sessionID string) ([]StoredEvent, error) {
	var all []StoredEvent
	after := 0
	for len(all) < transcriptFetchMaxEvents {
		page, err := t.sessionEvents(ctx, sessionID, after, transcriptFetchPageSize)
		if err != nil {
			return nil, err
		}
		if len(page.Events) == 0 {
			break
		}
		all = append(all, page.Events...)
		after = page.Events[len(page.Events)-1].Seq
		if !page.HasMore {
			break
		}
	}
	return all, nil
}

// replayMessage is one message to put back into the rebuilt transcript: a role plus the content
// blocks Claude stores under `message.content`. Orbit records one event per content block, which
// is also how Claude writes its own transcript, so the mapping is 1:1.
type replayMessage struct {
	role   string // "user" | "assistant"
	blocks []map[string]interface{}
	ts     time.Time
	tokens int
}

func newReplayMessage(role string, blocks []map[string]interface{}, ts time.Time) replayMessage {
	b, _ := json.Marshal(blocks)
	// ~3 bytes per token is right for CJK and deliberately pessimistic for English, so the
	// budget errs toward summarizing a little more rather than overflowing the window.
	return replayMessage{role: role, blocks: blocks, ts: ts, tokens: len(b)/3 + 1}
}

// replayMessagesFromEvents turns Orbit's stored events into the message sequence to replay, plus
// the most recent summary Claude itself wrote when it compacted this session and the index where
// the history it replaced ends. That pair lets a rebuild reuse Claude's own summary instead of
// paying to write a new one; it is empty for sessions recorded before the runner learned to store
// it, and for sessions that never compacted.
//
// Thinking blocks are deliberately dropped: Orbit keeps their text but not the server-issued
// `signature`, and they cost context without saying anything the assistant text and the tool
// calls don't already carry.
//
// Tool calls stay paired with their results but are hollowed out (slimToolInput,
// replayToolOutputOmitted): the agent keeps the record of what it did and re-reads what it needs.
// The slimming happens here, before newReplayMessage estimates tokens, so the replay budget is
// spent on conversation rather than on tool output.
//
// Tool pairing is repaired on the way through. The API rejects a tool_use with no matching
// tool_result — which is exactly what a session killed mid-tool leaves behind — so an unanswered
// call gets a synthetic result, and a result whose call never reached the log is dropped.
func replayMessagesFromEvents(events []StoredEvent) (msgs []replayMessage, storedSummary string, storedCut int) {
	return messagesFromEvents(events, true)
}

// verbatimMessagesFromEvents is replayMessagesFromEvents with tool inputs whole and results
// clipped only at transcriptToolResultMaxRunes. Nothing is rebuilt from it: an import compares
// it with the transcript it read, which a slimmed replay could not vouch for.
func verbatimMessagesFromEvents(events []StoredEvent) []replayMessage {
	msgs, _, _ := messagesFromEvents(events, false)
	return msgs
}

// replayToolUnsafe is what the API refuses in a tool's name and in a tool call's id.
var replayToolUnsafe = regexp.MustCompile(`[^a-zA-Z0-9_-]`)

// replayToolName is a recorded tool's name as the API takes one: Claude's own unchanged, another engine's with what it
// refuses replaced.
func replayToolName(name string) string {
	return clipBytes(replayToolUnsafe.ReplaceAllString(name, "_"), 128)
}

// replayToolID is the id a recorded call has in the replay: its own, unless the API would refuse it or the replay has it
// already, as it can once two engines numbered their own. at tells two such calls apart, the same on every rebuild.
func replayToolID(id string, at int, used map[string]bool) string {
	if !used[id] && !replayToolUnsafe.MatchString(id) {
		return id
	}
	sum := sha256.Sum256([]byte(id + "\x00" + strconv.Itoa(at)))
	return fmt.Sprintf("toolu_%x", sum[:12])
}

func clipBytes(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

func messagesFromEvents(events []StoredEvent, slim bool) (msgs []replayMessage, storedSummary string, storedCut int) {
	var out []replayMessage
	called := map[string]bool{} // tool_use ids that made it into the replay
	var pending []string        // emitted but not yet answered, in call order
	// A rebuilt call's id as the replay has it: another engine's may be one the API refuses, or one it used before.
	replayID := map[string]string{}

	// flushPending answers every still-open tool call before a message that isn't its result,
	// keeping the user/assistant alternation the API requires.
	flushPending := func(ts time.Time) {
		if len(pending) == 0 {
			return
		}
		blocks := make([]map[string]interface{}, 0, len(pending))
		for _, id := range pending {
			blocks = append(blocks, map[string]interface{}{
				"type":        "tool_result",
				"tool_use_id": id,
				"content":     "[no result recorded: the session ended before this tool returned]",
				"is_error":    true,
			})
		}
		pending = nil
		out = append(out, newReplayMessage("user", blocks, ts))
	}

	for _, e := range events {
		// A subagent's own text and tool calls (stamped with the launching call's id, see
		// claude.go's withParent) were never part of the main conversation: Claude keeps them
		// out of the session's transcript, and replaying them here would interleave them with
		// the still-open parent call. The parent's Task/Agent call and its result carry no
		// parentToolUseId and stay, slimmed like any other call.
		if asString(e.Payload["parentToolUseId"]) != "" {
			continue
		}
		switch e.Type {
		case evSystem:
			// Claude compacted here: everything up to this point is what its summary replaced.
			// A later compaction supersedes an earlier one, so the last one wins.
			if e.Payload["subtype"] == "compact_summary" {
				if text := strings.TrimSpace(asString(e.Payload["text"])); text != "" {
					flushPending(e.Ts)
					storedSummary, storedCut = text, len(out)
				}
			}
		case evUser:
			text := asString(e.Payload["text"])
			if strings.TrimSpace(text) == "" {
				continue
			}
			flushPending(e.Ts)
			out = append(out, newReplayMessage("user",
				[]map[string]interface{}{{"type": "text", "text": text}}, e.Ts))
		case evAssistant:
			text := asString(e.Payload["text"])
			if strings.TrimSpace(text) == "" {
				continue
			}
			flushPending(e.Ts)
			out = append(out, newReplayMessage("assistant",
				[]map[string]interface{}{{"type": "text", "text": text}}, e.Ts))
		case evToolUse:
			id := asString(e.Payload["id"])
			if id == "" {
				continue // unaddressable: no result could ever be matched to it
			}
			name := asString(e.Payload["name"])
			if name == "" {
				name = "tool" // Codex records some calls without one; the API needs something
			}
			input := e.Payload["input"]
			if slim {
				input = slimToolInput(name, input)
				name = replayToolName(name)
				recorded := id
				id = replayToolID(recorded, len(out), called)
				replayID[recorded] = id
			} else if input == nil {
				input = map[string]interface{}{}
			}
			called[id] = true
			pending = append(pending, id)
			out = append(out, newReplayMessage("assistant", []map[string]interface{}{
				{"type": "tool_use", "id": id, "name": name, "input": input},
			}, e.Ts))
		case evToolResult:
			id := asString(e.Payload["toolUseId"])
			if as, ok := replayID[id]; ok {
				id = as
			}
			if id == "" || !called[id] {
				continue // orphan: its call never reached the log, so replaying it would error
			}
			pending = removeString(pending, id)
			isErr, _ := e.Payload["isError"].(bool)
			content := replayToolOutputOmitted
			if !slim {
				content = clip(toolResultText(e.Payload["content"]), transcriptToolResultMaxRunes)
			} else if isErr {
				// Why a call failed is what the turns after it were about.
				content = clip(toolResultText(e.Payload["content"]), replayToolDetailMaxRunes)
			}
			out = append(out, newReplayMessage("user", []map[string]interface{}{{
				"type":        "tool_result",
				"tool_use_id": id,
				"content":     content,
				"is_error":    isErr,
			}}, e.Ts))
		}
	}
	if len(out) > 0 {
		flushPending(out[len(out)-1].ts)
	}
	// The conversation has to open on a real user turn — not on a tool_result whose call is
	// behind the start — which is also the invariant splitForReplay relies on when it snaps a
	// budget cut forward. Trimming shifts every index, storedCut included.
	for i, m := range out {
		if isUserTurnStart(m) {
			return out[i:], storedSummary, max(0, storedCut-i)
		}
	}
	return nil, "", 0
}

// slimToolInput is what a rebuilt transcript keeps of a past tool call's input: the fields that say
// what the call did, each clipped, and never the payload it carried. A file written is a path and
// a line count, since the file itself is on disk to be read again. A tool not listed keeps its
// input when that is short and the opening of it otherwise.
func slimToolInput(name string, input interface{}) map[string]interface{} {
	in := mapValue(input)
	slim := map[string]interface{}{}
	keep := func(limit int, keys ...string) {
		for _, k := range keys {
			if s, ok := in[k].(string); ok {
				slim[k] = clip(s, limit)
			}
		}
	}
	switch name {
	case "Read":
		keep(replayToolInputMaxRunes, "file_path")
	case "Grep", "Glob":
		keep(replayToolInputMaxRunes, "pattern", "path")
	case "Bash":
		keep(replayToolInputMaxRunes, "command")
	case "Edit":
		keep(replayToolInputMaxRunes, "file_path")
		keep(replayToolDetailMaxRunes, "old_string", "new_string")
	case "Write":
		keep(replayToolInputMaxRunes, "file_path")
		if s, ok := in["content"].(string); ok {
			lines := 0
			if s != "" {
				lines = strings.Count(strings.TrimSuffix(s, "\n"), "\n") + 1
			}
			slim["content"] = fmt.Sprintf("[%d lines]", lines)
		}
	default:
		if input == nil {
			break
		}
		b, _ := json.Marshal(input)
		if in != nil && len([]rune(string(b))) <= replayToolInputMaxRunes {
			return in
		}
		slim["input"] = clip(string(b), replayToolInputMaxRunes)
	}
	return slim
}

// replayToolTrace is the one line a replayed tool block comes to wherever the history is shown as
// text: the call with its slimmed input, or the error it came back with. A successful result has
// no line of its own (""), because nothing of it was carried over.
func replayToolTrace(blk map[string]interface{}) string {
	switch blk["type"] {
	case "tool_use":
		in, _ := json.Marshal(blk["input"])
		return fmt.Sprintf("assistant called %s(%s)", asString(blk["name"]), in)
	case "tool_result":
		if isErr, _ := blk["is_error"].(bool); isErr {
			return "tool error: " + strings.Join(strings.Fields(asString(blk["content"])), " ")
		}
	}
	return ""
}

// toolResultText flattens a tool result to text. Content is usually already a string; the block
// form is reduced to its text parts, so an image returned by a tool is not replayed.
func toolResultText(v interface{}) string {
	switch c := v.(type) {
	case string:
		return c
	case []interface{}:
		var b strings.Builder
		for _, it := range c {
			if m, ok := it.(map[string]interface{}); ok && m["type"] == "text" {
				b.WriteString(asString(m["text"]))
			}
		}
		return b.String()
	case nil:
		return ""
	default:
		b, _ := json.Marshal(c)
		return string(b)
	}
}

func removeString(xs []string, want string) []string {
	for i, x := range xs {
		if x == want {
			return append(xs[:i:i], xs[i+1:]...)
		}
	}
	return xs
}

// planReplay decides where the verbatim replay starts and what stands in for the history before
// it. When the whole history fits the budget it is replayed verbatim with no stand-in at all: a
// summary would only throw away context that could have been kept. Otherwise Claude's own
// compaction summary wins when the runner captured one and what follows it still fits the budget:
// it costs nothing, and it is the very text the live session was running on. Failing that, the
// budget picks the cut and `summarize` writes the stand-in — passed in so the decision can be
// tested without spending a model call on it.
func planReplay(msgs []replayMessage, storedSummary string, storedCut int, summarize func([]replayMessage) string) (int, string) {
	if splitForReplay(msgs, transcriptReplayTokenBudget) == 0 {
		return 0, ""
	}
	if storedSummary != "" && storedCut > 0 && storedCut <= len(msgs) {
		tail := 0
		for _, m := range msgs[storedCut:] {
			tail += m.tokens
		}
		if tail <= transcriptReplayTokenBudget {
			return storedCut, storedSummary
		}
	}
	cut := splitForReplay(msgs, transcriptReplayTokenBudget)
	if cut == 0 {
		return 0, ""
	}
	return cut, summarize(msgs[:cut])
}

// splitForReplay picks the first message to replay verbatim. It walks back from the newest until
// the token budget is spent, then snaps FORWARD to the start of a user turn, so the replayed
// segment never opens on a tool_result whose call was left behind the boundary. 0 means the whole
// history fits and no compaction is needed.
func splitForReplay(msgs []replayMessage, budget int) int {
	total := 0
	for _, m := range msgs {
		total += m.tokens
	}
	if total <= budget {
		return 0
	}
	spent, cut := 0, len(msgs)
	for i := len(msgs) - 1; i >= 0; i-- {
		if spent+msgs[i].tokens > budget {
			break
		}
		spent += msgs[i].tokens
		cut = i
	}
	for i := cut; i < len(msgs); i++ {
		if isUserTurnStart(msgs[i]) {
			return i
		}
	}
	// One enormous final turn: nothing inside the budget starts a turn. Keeping that whole turn
	// is the only split that doesn't orphan its tool results, so take it and accept the overrun.
	for i := len(msgs) - 1; i >= 0; i-- {
		if isUserTurnStart(msgs[i]) {
			return i
		}
	}
	return 0
}

func isUserTurnStart(m replayMessage) bool {
	return m.role == "user" && len(m.blocks) > 0 && m.blocks[0]["type"] == "text"
}

const transcriptSummaryPrompt = `Below is the earlier part of a coding session between a user and an AI agent, which no longer fits in the context window.

Write a summary the agent can use to continue the work. Cover, in this order:
1. What the user asked for, in their own terms, including any later corrections.
2. Decisions taken and the reasoning behind them.
3. Files created or changed, and what changed in each.
4. What is verified working, and what is still open or broken.
5. Anything the user explicitly asked to avoid or to remember.

Be specific — keep file paths, identifiers, commands and error text. No preamble, no closing remarks, just the summary.

Conversation:
`

// summarizeSessionHead is summarizeReplayHead for a session whose requester may use the login of this machine itself, which
// is the one it asks a model on, and the mechanical digest for any other (ClaimedSession.NoMachineLogin).
func summarizeSessionHead(ctx context.Context, job *ClaimedSession, head []replayMessage) string {
	if job.NoMachineLogin {
		return replayDigest(head, transcriptSummaryInputTokenBudget)
	}
	return summarizeReplayHead(ctx, head)
}

// summarizeReplayHead condenses the history that did not fit into the prose that goes after the
// compact boundary. Best-effort and one-shot: on any failure (claude missing, not signed in,
// timeout, empty reply) the mechanical digest is used as the summary instead, so a rebuild is
// never blocked on the summarizer. Runs in a throwaway temp dir so the target repo's CLAUDE.md
// and MCP config can't slow it down or pull in tools.
func summarizeReplayHead(ctx context.Context, head []replayMessage) string {
	digest := replayDigest(head, transcriptSummaryInputTokenBudget)
	// No model call while Claude's connection is in a region Anthropic does not offer Claude in (claude_region.go).
	if claudeStartBlocked(ctx, nil) {
		logln("transcript rebuild: " + errClaudeStartRegionBlocked.Error() + "; replaying a mechanical digest")
		return digest
	}
	tmp, err := os.MkdirTemp("", "orbit-tsum-")
	if err != nil {
		return digest
	}
	defer os.RemoveAll(tmp)
	cctx, cancel := context.WithTimeout(ctx, transcriptSummaryTimeout)
	defer cancel()
	cmd := engineCommandContext(cctx, "claude", "-p", transcriptSummaryPrompt+digest,
		"--model", transcriptSummaryModel, "--output-format", "text")
	cmd.Dir = tmp
	cmd.Env = claudeQuietEnv(nil, nil)
	out, err := cmd.Output()
	if err == nil {
		if s := strings.TrimSpace(string(out)); s != "" {
			return s
		}
	}
	logln("transcript rebuild: summarizer unavailable, replaying a mechanical digest:", err)
	return digest
}

// replayDigest renders the summarized-away history as plain text, bounded to `budget` estimated
// tokens by dropping the OLDEST messages — the recent end of what got cut is what the next turn
// is most likely to need. Doubles as the summarizer's input and as the fallback summary.
func replayDigest(msgs []replayMessage, budget int) string {
	start, spent := 0, 0
	for i := len(msgs) - 1; i >= 0; i-- {
		if spent+msgs[i].tokens > budget {
			start = i + 1
			break
		}
		spent += msgs[i].tokens
	}
	var b strings.Builder
	if start > 0 {
		fmt.Fprintf(&b, "(%d earlier messages omitted)\n\n", start)
	}
	for _, m := range msgs[start:] {
		for _, blk := range m.blocks {
			switch blk["type"] {
			case "text":
				fmt.Fprintf(&b, "%s: %s\n\n", m.role, asString(blk["text"]))
			case "tool_use", "tool_result":
				if line := replayToolTrace(blk); line != "" {
					fmt.Fprintf(&b, "%s\n\n", line)
				}
			}
		}
	}
	return b.String()
}

// rebuiltSummaryPreamble opens a summary this rebuild had to write itself. Claude's own compaction
// says the session "ran out of context"; this says what actually happened, since the agent reads it
// and a wrong explanation of its own missing memory is worse than none.
const rebuiltSummaryPreamble = "This session is being continued from a previous conversation " +
	"whose local transcript was no longer on this machine and has been reconstructed from Orbit's " +
	"event archive. The summary below covers the earlier portion of the conversation.\n\nSummary:\n"

// withCompactPreamble leaves a summary Claude wrote alone — it already opens with its own
// explanation — and introduces one we generated.
func withCompactPreamble(summary string) string {
	s := strings.TrimSpace(summary)
	if strings.HasPrefix(s, compactSummaryMarker) {
		return s
	}
	return rebuiltSummaryPreamble + s
}

// movedSessionNote tells the agent of a rebuilt conversation that the session is not where that
// conversation happened: what it read there may not be what is on disk here. "" when this machine's
// record of the session shows no change of directory. After a machine switch the branch is here too
// (session_machine_move_conversation.go).
func movedSessionNote(job *ClaimedSession, cwd string) string {
	if seed := job.SeedFromRecord; seed.switchedEngineOnly() {
		return "Note from Orbit: " + engineSwitchNote(seed.Engine) + ". The conversation here was rebuilt from Orbit's " +
			"history of the session, so re-read files before relying on what it says about them."
	}
	if arrivedByMachineMove(job.SessionID) {
		return "Note from Orbit: this session was moved here from another machine of the same workspace. Its working " +
			"directory is now " + cwd + ". " + movedBranchNote(job.Branch) + ". File contents shown earlier in this " +
			"conversation may be stale, so re-read files before relying on their contents."
	}
	meta := readSessionMeta(filepath.Join(runDir(job.SessionID), "meta.json"))
	if meta == nil || !meta.ArrivedWithHistory && !conversationRanElsewhere(job.SessionID) && (meta.PreviousWorkDir == "" || meta.PreviousWorkDir == cwd) {
		return ""
	}
	earlier := "Changes you made earlier were left in the previous workspace"
	if job.Branch != "" {
		earlier = "Changes you made earlier are on branch " + job.Branch + " in the previous workspace"
	}
	return "Note from Orbit: the working directory of this session has changed. It is now " + cwd + ". " +
		earlier + " and may not be present here. File contents shown earlier in this conversation may be " +
		"stale, so re-read files before relying on their contents."
}

// renderTranscriptJSONL writes the replay as Claude Code's transcript format: one JSON record per
// line, each pointing at its predecessor through parentUuid. When `cut` > 0 the records before it
// are still written — the transcript UI shows the whole history — but a compact boundary sits
// between them and the rest with parentUuid: null, so the CLI's walk back from the tail stops at
// the summary and the older records never reach the model.
func renderTranscriptJSONL(msgs []replayMessage, cut int, summary string, job *ClaimedSession, cwd string) ([]byte, error) {
	compacting := cut > 0 && strings.TrimSpace(summary) != ""
	if !compacting {
		cut = 0
	}
	// The note goes where the model starts reading: after the summary when there is one, else ahead
	// of the first replayed message.
	note := movedSessionNote(job, cwd)
	if note != "" && !compacting {
		msgs = append([]replayMessage(nil), msgs...)
		msgs[0].blocks = append([]map[string]interface{}{{"type": "text", "text": note}}, msgs[0].blocks...)
	}
	base := map[string]interface{}{
		"isSidechain": false,
		"userType":    "external",
		"cwd":         cwd,
		"sessionId":   job.SessionUUID,
		"version":     claudeCLIVersion(),
		"gitBranch":   job.Branch,
	}
	rec := func(extra map[string]interface{}) map[string]interface{} {
		r := make(map[string]interface{}, len(base)+len(extra))
		for k, v := range base {
			r[k] = v
		}
		for k, v := range extra {
			r[k] = v
		}
		return r
	}

	var records []map[string]interface{}
	var parent interface{} // nil renders as the JSON null that opens a chain
	n := 0
	nextUUID := func() string {
		n++
		return recordUUID(job.SessionUUID, n)
	}
	appendMessages := func(ms []replayMessage) {
		for _, m := range ms {
			id := nextUUID()
			records = append(records, rec(map[string]interface{}{
				"parentUuid": parent,
				"type":       m.role,
				"uuid":       id,
				"timestamp":  m.ts.UTC().Format(time.RFC3339Nano),
				"message":    replayMessageBody(m, job.Agent.Model, id),
			}))
			parent = id
		}
	}

	appendMessages(msgs[:cut])
	if compacting {
		headTokens := 0
		for _, m := range msgs[:cut] {
			headTokens += m.tokens
		}
		content := withCompactPreamble(summary)
		if note != "" {
			content += "\n\n" + note
		}
		boundaryID, summaryID := nextUUID(), nextUUID()
		// cut == len(msgs) when the session compacted and then ended: a summary with no tail.
		boundaryAt := msgs[len(msgs)-1]
		if cut < len(msgs) {
			boundaryAt = msgs[cut]
		}
		ts := boundaryAt.ts.UTC().Format(time.RFC3339Nano)
		records = append(records, rec(map[string]interface{}{
			"parentUuid":        nil, // cuts the chain: everything above stays out of context
			"logicalParentUuid": parent,
			"type":              "system",
			"subtype":           "compact_boundary",
			"content":           "Conversation compacted",
			"isMeta":            false,
			"level":             "info",
			"uuid":              boundaryID,
			"timestamp":         ts,
			"compactMetadata": map[string]interface{}{
				"trigger":           "auto",
				"preTokens":         headTokens,
				"preservedSegment":  map[string]interface{}{"headUuid": summaryID, "anchorUuid": summaryID, "tailUuid": summaryID},
				"preservedMessages": map[string]interface{}{"anchorUuid": summaryID, "uuids": []string{summaryID}},
			},
		}))
		records = append(records, rec(map[string]interface{}{
			"parentUuid":                boundaryID,
			"type":                      "user",
			"isCompactSummary":          true,
			"isVisibleInTranscriptOnly": true,
			"uuid":                      summaryID,
			"timestamp":                 ts,
			"message": map[string]interface{}{
				"role":    "user",
				"content": content,
			},
		}))
		parent = summaryID
	}
	appendMessages(msgs[cut:])

	var b strings.Builder
	for _, r := range records {
		line, err := json.Marshal(r)
		if err != nil {
			return nil, err
		}
		b.Write(line)
		b.WriteByte('\n')
	}
	return []byte(b.String()), nil
}

func replayMessageBody(m replayMessage, model, recordID string) map[string]interface{} {
	if m.role != "assistant" {
		return map[string]interface{}{"role": "user", "content": m.blocks}
	}
	stop := "end_turn"
	if len(m.blocks) > 0 && m.blocks[len(m.blocks)-1]["type"] == "tool_use" {
		stop = "tool_use"
	}
	return map[string]interface{}{
		"id":            "msg_" + strings.ReplaceAll(recordID, "-", "")[:24],
		"type":          "message",
		"role":          "assistant",
		"model":         model,
		"content":       m.blocks,
		"stop_reason":   stop,
		"stop_sequence": nil,
		// Replayed history is not re-billed, but the field is part of the record shape.
		"usage": map[string]interface{}{
			"input_tokens": 0, "output_tokens": m.tokens,
			"cache_creation_input_tokens": 0, "cache_read_input_tokens": 0,
		},
	}
}

// recordUUID derives a record's id from the session and its position, so rebuilding the same
// history twice produces a byte-identical file. Shaped like a v4 UUID because that is what
// Claude writes and reads back as the parent/child chain.
func recordUUID(sessionUUID string, i int) string {
	sum := sha256.Sum256([]byte(sessionUUID + ":transcript:" + strconv.Itoa(i)))
	var id [16]byte
	copy(id[:], sum[:16])
	id[6] = (id[6] & 0x0f) | 0x40 // UUID v4
	id[8] = (id[8] & 0x3f) | 0x80 // RFC 4122 variant
	return fmt.Sprintf("%x-%x-%x-%x-%x", id[0:4], id[4:6], id[6:8], id[8:10], id[10:16])
}

var (
	claudeVersionOnce sync.Once
	claudeVersionVal  string
)

// claudeCLIVersion is the `version` field Claude stamps on every record. Read from the CLI rather
// than hardcoded: it is metadata we don't own, and a made-up version is exactly the kind of thing
// a future CLI would branch a migration on.
func claudeCLIVersion() string {
	claudeVersionOnce.Do(func() {
		claudeVersionVal = "0.0.0"
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		out, err := engineCommandContext(ctx, "claude", "--version").Output()
		if err != nil {
			return
		}
		if f := strings.Fields(strings.TrimSpace(string(out))); len(f) > 0 && f[0] != "" {
			claudeVersionVal = f[0]
		}
	})
	return claudeVersionVal
}
