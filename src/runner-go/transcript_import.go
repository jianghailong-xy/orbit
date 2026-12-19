package main

// Importing a local Claude Code transcript (`orbit session import`).
//
// The inverse of transcript_rebuild.go's verbatimMessagesFromEvents: where a rebuild turns
// Orbit's stored events back into transcript records, an import turns Claude's transcript
// records back into the events Orbit stores for the transcript UI and search. The two are
// pinned together by a round-trip self-check inside parseImportTranscript, so the inverse
// cannot drift from the forward conversion silently — a conversion whose replay does not
// reproduce the transcript refuses the import instead of showing a garbled history.
//
// The transcript file itself is copied into the session's own ~/.claude/projects/<slug>/
// directory (cwd rewritten to the session checkout) so the `--resume` spawn reads the
// original conversation, thinking blocks and all, not a reconstruction. The original is never
// written: where that copy would be the original file itself, the session forks under a Claude
// session id of its own instead (importForkSessionID).

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"time"
)

// importRecord is one JSONL line of a Claude transcript, cut down to the fields the import
// reads. Everything else is preserved verbatim by the copy, not parsed here.
type importRecord struct {
	Type      string `json:"type"`
	Cwd       string `json:"cwd"`
	AiTitle   string `json:"aiTitle"`
	Timestamp string `json:"timestamp"`
	// Sidechain records are discarded conversation branches; the main chain is the session.
	IsSidechain bool `json:"isSidechain"`
	// The user record Claude writes after a compact_boundary, carrying its own summary.
	IsCompactSummary bool `json:"isCompactSummary"`
	Message          *struct {
		Content interface{} `json:"content"`
	} `json:"message"`
}

// parseImportTranscript reads one Claude transcript and converts it into the run events Orbit
// stores, in transcript order. It returns the recorded cwd, the title Claude gave the session
// ("" if it never did) and the event list. The conversion is refused — with a sentence the CLI
// and the failed-session record both show — when the file holds no real conversation or when
// replaying the events through verbatimMessagesFromEvents would not reproduce the transcript.
// Images in tool results are left out of the events and an oversized record is clipped, so the
// replay can be stored however long the conversation ran.
//
// A line that is not JSON is skipped, and skipped (unless nil) is told its number: Claude Code now
// and then runs two writes together on one line, and one bad record must not refuse a whole
// conversation.
func parseImportTranscript(path string, skipped func(line int)) (cwd, title string, events []StoredEvent, err error) {
	f, err := os.Open(path)
	if err != nil {
		return "", "", nil, err
	}
	defer f.Close()

	var (
		out     []StoredEvent
		direct  []replayMessage // what the transcript says, as stored, with the forward function's normalizations
		called  = map[string]bool{}
		pending []string
		lastTs  time.Time
	)

	// The direct side mirrors verbatimMessagesFromEvents' open-tool flush, so the round-trip
	// check passes for a transcript that ended mid-tool: both sides synthesize the same
	// "no result recorded" answer. Events describe what happened and never invent results.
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
		direct = append(direct, newReplayMessage("user", blocks, ts))
	}
	ev := func(typ string, payload map[string]interface{}) {
		out = append(out, StoredEvent{Seq: len(out) + 1, Type: typ, Payload: payload, Ts: lastTs})
	}

	r := bufio.NewReaderSize(f, transcriptReadBuffer)
	parsed, notJSON := 0, 0
	for lineNo := 1; ; lineNo++ {
		line, readErr := r.ReadString('\n')
		if strings.TrimSpace(line) != "" {
			var rec importRecord
			if json.Unmarshal([]byte(line), &rec) != nil {
				// Skipped before either side of the self-check reads it, so the two stay in step.
				notJSON++
				if skipped != nil {
					skipped(lineNo)
				}
				continue
			}
			parsed++
			if rec.IsSidechain {
				continue
			}
			if rec.Cwd != "" && cwd == "" {
				cwd = rec.Cwd
			}
			if rec.Type == "ai-title" && strings.TrimSpace(rec.AiTitle) != "" {
				title = rec.AiTitle
			}
			if ts, perr := time.Parse(time.RFC3339Nano, rec.Timestamp); perr == nil {
				lastTs = ts
			}
			// Bookkeeping rows (summary, ai-title, …) carry no message; their blocks are nil.
			// Claude writes a single-text content as a bare string ("为什么页面打不开"), not a
			// blocks array — normalize to the block shape the cases below share.
			var blocks []interface{}
			if rec.Message != nil {
				switch c := rec.Message.Content.(type) {
				case string:
					blocks = []interface{}{map[string]interface{}{"type": "text", "text": c}}
				case []interface{}:
					blocks = c
				}
			}
			switch rec.Type {
			case "user":
				if rec.IsCompactSummary {
					// The forward function reads the summary from a system event and turns it
					// into storedSummary, not a message; the direct side skips it the same way.
					flushPending(lastTs)
					ev(evSystem, map[string]interface{}{"subtype": "compact_summary", "text": clipImportValue(compactSummaryText(rec.Message.Content))})
					continue
				}
				for _, b := range blocks {
					m, _ := b.(map[string]interface{})
					switch m["type"] {
					case "text":
						text := asString(m["text"])
						if strings.TrimSpace(text) == "" {
							continue
						}
						text = clipImportValue(text)
						flushPending(lastTs)
						ev(evUser, map[string]interface{}{"text": text})
						direct = append(direct, newReplayMessage("user",
							[]map[string]interface{}{{"type": "text", "text": text}}, lastTs))
					case "tool_result":
						id := asString(m["tool_use_id"])
						if id == "" || !called[id] {
							continue // orphan: replaying it would error, so neither side keeps it
						}
						pending = removeString(pending, id)
						isErr, _ := m["is_error"].(bool)
						content := clipImportValue(importedToolResultContent(m["content"]))
						ev(evToolResult, map[string]interface{}{
							"toolUseId": id,
							"content":   content,
							"isError":   isErr,
						})
						direct = append(direct, newReplayMessage("user", []map[string]interface{}{{
							"type":        "tool_result",
							"tool_use_id": id,
							"content":     clip(toolResultText(content), transcriptToolResultMaxRunes),
							"is_error":    isErr,
						}}, lastTs))
					}
				}
			case "assistant":
				for _, b := range blocks {
					m, _ := b.(map[string]interface{})
					switch m["type"] {
					case "text":
						text := asString(m["text"])
						if strings.TrimSpace(text) == "" {
							continue
						}
						text = clipImportValue(text)
						// The forward function flushes open tool calls before every assistant
						// message, so a tool_use followed by prose in the same row closes the
						// call on both sides.
						flushPending(lastTs)
						ev(evAssistant, map[string]interface{}{"text": text})
						direct = append(direct, newReplayMessage("assistant",
							[]map[string]interface{}{{"type": "text", "text": text}}, lastTs))
					case "tool_use":
						id := asString(m["id"])
						if id == "" {
							continue // unaddressable: no result could ever be matched to it
						}
						name := asString(m["name"])
						if name == "" {
							name = "tool"
						}
						input := m["input"]
						if input == nil {
							input = map[string]interface{}{}
						}
						input = clipImportValue(input)
						called[id] = true
						pending = append(pending, id)
						ev(evToolUse, map[string]interface{}{"id": id, "name": name, "input": input})
						direct = append(direct, newReplayMessage("assistant", []map[string]interface{}{
							{"type": "tool_use", "id": id, "name": name, "input": input},
						}, lastTs))
					}
					// thinking blocks: dropped by the forward function, so dropped here too.
				}
			}
		}
		if readErr != nil {
			break
		}
	}
	if len(direct) > 0 {
		flushPending(direct[len(direct)-1].ts)
	}
	// The forward function trims to the first real user turn; mirror that before comparing.
	for i, m := range direct {
		if isUserTurnStart(m) {
			direct = direct[i:]
			break
		}
	}
	hasConversation := false
	for _, e := range out {
		if e.Type == evUser {
			hasConversation = true
			break
		}
	}
	if !hasConversation {
		why := "no user messages"
		if parsed == 0 && notJSON > 0 {
			why = "none of its lines is JSON"
		}
		return "", "", nil, fmt.Errorf("transcript %s holds no conversation (%s)", path, why)
	}
	replayed := verbatimMessagesFromEvents(out)
	if len(replayed) != len(direct) {
		return "", "", nil, fmt.Errorf("transcript replay self-check failed: %d messages replayed, %d read", len(replayed), len(direct))
	}
	for i := range replayed {
		if replayed[i].role != direct[i].role || !reflect.DeepEqual(replayed[i].blocks, direct[i].blocks) {
			return "", "", nil, fmt.Errorf("transcript replay self-check failed at message %d (%s)", i+1, replayed[i].role)
		}
	}
	return cwd, title, out, nil
}

// compactSummaryText extracts the summary prose from an isCompactSummary user record. Claude
// writes it as text content blocks; the rebuilt-transcript form uses a bare content string.
func compactSummaryText(content interface{}) string {
	switch c := content.(type) {
	case string:
		return c
	case []interface{}:
		var b strings.Builder
		for _, it := range c {
			if m, ok := it.(map[string]interface{}); ok && m["type"] == "text" {
				b.WriteString(asString(m["text"]))
			}
		}
		return strings.TrimSpace(b.String())
	}
	return ""
}

// importEventMaxBytes bounds what one replayed record stores. Once images are left out a
// conversation rarely holds anything near it, but one record too large for a request of its own
// would refuse the whole import, so such a record is clipped instead. Half a request
// (maxEventBatchBytes), so the event around it always fits in one.
const importEventMaxBytes = 1 << 20

// importedToolResultContent is a tool_result's content as an import stores it: each image or
// document block, a base64 screenshot or PDF often hundreds of kilobytes long, is replaced by a
// one-line text note. Those blocks are what made a long conversation's replay too large to store,
// and leaving them out costs the agent nothing: the copy --resume reads keeps them all.
func importedToolResultContent(content interface{}) interface{} {
	blocks, ok := content.([]interface{})
	if !ok {
		return content
	}
	out := make([]interface{}, len(blocks))
	for i, b := range blocks {
		m, _ := b.(map[string]interface{})
		switch m["type"] {
		case "image", "document":
			out[i] = map[string]interface{}{"type": "text", "text": fmt.Sprintf("[%s not imported]", m["type"])}
		default:
			out[i] = b
		}
	}
	return out
}

// clipImportValue is v as an import stores it: unchanged while its JSON is within
// importEventMaxBytes, and otherwise with every string in it clipped, to half the length each
// round, until it is.
func clipImportValue[T any](v T) T {
	for limit := importEventMaxBytes; limit > 0 && jsonLen(v) > importEventMaxBytes; limit /= 2 {
		v, _ = clipStrings(v, limit).(T)
	}
	return v
}

// clipStrings is v with every string in it clipped to at most n runes.
func clipStrings(v interface{}, n int) interface{} {
	switch x := v.(type) {
	case string:
		return clip(x, n)
	case []interface{}:
		out := make([]interface{}, len(x))
		for i, it := range x {
			out[i] = clipStrings(it, n)
		}
		return out
	case map[string]interface{}:
		out := make(map[string]interface{}, len(x))
		for k, it := range x {
			out[k] = clipStrings(it, n)
		}
		return out
	}
	return v
}

func jsonLen(v interface{}) int {
	raw, _ := json.Marshal(v)
	return len(raw)
}

// findClaudeTranscripts is the glob-all sibling of findClaudeTranscript: every project
// directory holding a file for this session id. The first match is not necessarily the one we
// want — a previous import may have left a copy under a dead checkout — so the import step
// tries candidates until one passes the workspace check.
func findClaudeTranscripts(sessionUUID string) []string {
	base, err := effectiveClaudeConfigDir(os.Environ(), "")
	if err != nil {
		return nil
	}
	return findClaudeTranscriptsIn(base, sessionUUID)
}

// findClaudeTranscriptsIn is findClaudeTranscripts within one config directory.
func findClaudeTranscriptsIn(base, sessionUUID string) []string {
	matches, _ := filepath.Glob(filepath.Join(base, "projects", "*", sessionUUID+".jsonl"))
	return matches
}

// insideDir reports whether p is dir itself or a path below it.
func insideDir(dir, p string) bool {
	d := filepath.Clean(dir)
	c := filepath.Clean(p)
	return c == d || strings.HasPrefix(c, d+string(filepath.Separator))
}

// importForkNamespace is the UUID namespace (RFC 9562 §5.5) a forked import's Claude session id
// is derived in. The control plane derives the same id (apiserver sessions/import-fork.ts), which
// is how it still knows which transcript a forked session came from: the fork is the one id an
// import-result may move a session to, and the one a second import of the original is refused by.
var importForkNamespace = [16]byte{0x4f, 0xe3, 0x09, 0xcd, 0xd9, 0x94, 0x45, 0xb0, 0xa2, 0x81, 0xff, 0x98, 0x1e, 0x57, 0xf5, 0xfd}

// importForkSessionID is the Claude session id an import forks the transcript of claudeSessionID
// under: a version-5 UUID of the lowercase id, so every derivation of it agrees.
func importForkSessionID(claudeSessionID string) string {
	h := sha1.New()
	h.Write(importForkNamespace[:])
	h.Write([]byte(strings.ToLower(claudeSessionID)))
	u := h.Sum(nil)[:16]
	u[6] = (u[6] & 0x0f) | 0x50 // version 5
	u[8] = (u[8] & 0x3f) | 0x80 // the RFC variant
	return fmt.Sprintf("%x-%x-%x-%x-%x", u[0:4], u[4:6], u[6:8], u[8:10], u[10:16])
}

// copyTranscriptForSession places a copy of the transcript at dst for the session that resumes it
// there. A record's top-level cwd becomes newCwd, the session checkout, so `--resume` (which reads
// only the directory for the engine's own cwd) finds the conversation; for a fork (forkID set), a
// top-level sessionId naming the conversation it came from (fromID) names the fork instead.
//
// A line that needs neither, or does not parse, is copied byte for byte — the import's events skip
// one that does not parse, and a record we don't understand is not ours to edit — and a rewritten
// line keeps every other value exactly as it was written: no number goes through a float, and no
// `<`, `>` or `&` comes back as a Unicode escape. The copy keeps the source's permissions; Claude
// Code writes its transcripts owner-only.
func copyTranscriptForSession(src, dst, newCwd, fromID, forkID string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	r := bufio.NewReaderSize(in, transcriptReadBuffer)
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	for {
		line, readErr := r.ReadString('\n')
		if strings.TrimSpace(line) != "" {
			// Encode writes nothing when it fails, so the line then goes in as it was.
			rec, changed := rewriteTranscriptRecord(line, newCwd, fromID, forkID)
			if !changed || enc.Encode(rec) != nil {
				b.WriteString(line)
			}
		}
		if readErr != nil {
			break
		}
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	return writeFileAtomically(dst, b.Bytes(), info.Mode().Perm())
}

// rewriteTranscriptRecord is one transcript line as copyTranscriptForSession writes it, and whether
// that differs from the line at all. Values stay raw, so only the two it rewrites are re-encoded.
func rewriteTranscriptRecord(line, newCwd, fromID, forkID string) (map[string]json.RawMessage, bool) {
	var rec map[string]json.RawMessage
	if json.Unmarshal([]byte(line), &rec) != nil {
		return nil, false
	}
	changed := false
	if raw, has := rec["cwd"]; has {
		var cwd string
		if json.Unmarshal(raw, &cwd) != nil || cwd != newCwd {
			rec["cwd"] = jsonStringValue(newCwd)
			changed = true
		}
	}
	if forkID != "" {
		var id string
		if raw, has := rec["sessionId"]; has && json.Unmarshal(raw, &id) == nil && id == fromID {
			rec["sessionId"] = jsonStringValue(forkID)
			changed = true
		}
	}
	return rec, changed
}

// jsonStringValue is s as a JSON string, with no HTML escaping.
func jsonStringValue(s string) json.RawMessage {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s)
	return bytes.TrimRight(b.Bytes(), "\n")
}

// runTranscriptImport is the import step a claim runs once, after the inbox generation is
// activated and before the engine spawns: locate the transcript, verify it belongs to this
// workspace, place a copy where --resume will read it, replay it as run events and settle the
// importSourceCwd marker with the control plane. On any refusal it settles the marker as
// FAILED (the session ends in Trash with the reason) and returns the error, which the
// supervisor turns into a stopped run — an import never leaves a half-created session behind.
//
// Events are flushed before the ok POST, so a crash after the settlement can never strand a
// marker-less session with an empty transcript: the events are already durable, and a reclaim
// skips the stored prefix via job.MaxSeq.
func runTranscriptImport(ctx context.Context, t *Transport, job *ClaimedSession, execDir string, emit emitFn, flush func(context.Context) error) error {
	fail := func(err error) error {
		// Best effort: the lease fence may already refuse us, and the error it carries is the
		// session's record either way.
		if _, postErr := t.importResult(job.SessionID, ImportResultRequest{Ok: false, Error: err.Error()}); postErr != nil {
			logln("import-result (failed) post failed for", job.SessionID+":", postErr)
		}
		return err
	}
	// This session's own account decides which config directory its transcript belongs in — the
	// one it is resumed from — while the transcript being imported comes from whichever directory
	// the CLI that wrote it used (a person's terminal, typically: the runner's default).
	dstBase, baseErr := claudeSessionAccountDir(job.Agent.Env, execDir)
	if baseErr != nil {
		return fail(fmt.Errorf("cannot resolve the claude config dir for the session: %v", baseErr))
	}
	src := ""
	if p, err := claudeTranscriptPath(*job.ImportSourceCwd, job.SessionUUID); err == nil && isRegularFile(p) {
		src = p
	}
	candidates := findClaudeTranscripts(job.SessionUUID)
	if src == "" && len(candidates) > 0 {
		src = candidates[0]
	}
	if src == "" {
		return fail(fmt.Errorf("no transcript found for Claude session %s on this machine", job.SessionUUID))
	}
	// A previous import can leave a copy under a dead checkout; try candidates until one
	// parses and belongs to this workspace, and report the last refusal when none does.
	var lastErr error
	seen := map[string]bool{}
	// The workspace workDir arrives from the claim exactly as the user typed it, so most of them
	// are home-relative (`~/orbit`) while a transcript always records an absolute cwd. Expanded
	// here, once, the way every other consumer of a workDir on this machine already does it.
	workDir := expandTilde(job.WorkDir)
	for _, cand := range append([]string{src}, candidates...) {
		if seen[cand] {
			continue
		}
		seen[cand] = true
		cwd, title, events, err := parseImportTranscript(cand, func(line int) {
			logln("import of", job.SessionID+": line", line, "of", cand, "is not JSON; skipped")
		})
		if err != nil {
			lastErr = err
			continue
		}
		if !insideDir(workDir, cwd) {
			lastErr = fmt.Errorf("the transcript was recorded in %s, outside the workspace %s", cwd, workDir)
			continue
		}
		dst, derr := claudeTranscriptPathIn(dstBase, execDir, job.SessionUUID)
		if derr != nil {
			return fail(fmt.Errorf("cannot place the transcript for the session: %v", derr))
		}
		// Where --resume reads this session can be the transcript itself: a workspace with no
		// worktree runs the session in the directory the conversation was recorded in, and on the
		// same Claude config the terminal used. Resuming it there would have Orbit and whoever still
		// holds the original write one file, so the session forks instead: a copy under its own
		// Claude session id, which the control plane can derive from the original.
		forkID := ""
		if sameFile(cand, dst) {
			forkID = importForkSessionID(job.SessionUUID)
			if dst, derr = claudeTranscriptPathIn(dstBase, execDir, forkID); derr != nil {
				return fail(fmt.Errorf("cannot place the transcript for the session: %v", derr))
			}
		}
		// A fork the session will not resume is a stray conversation in the terminal's own history.
		discardFork := func() {
			if forkID != "" {
				_ = os.Remove(dst)
			}
		}
		if err := copyTranscriptForSession(cand, dst, execDir, job.SessionUUID, forkID); err != nil {
			discardFork()
			return fail(fmt.Errorf("cannot place the transcript for the session: %v", err))
		}
		// The emit closure's seq continues from job.MaxSeq, so skipping the already-stored
		// prefix keeps (sessionId, seq) unique across a mid-import reclaim.
		for i := job.MaxSeq; i < len(events); i++ {
			emit(events[i].Type, events[i].Payload)
		}
		if err := flush(ctx); err != nil {
			discardFork()
			return fail(fmt.Errorf("cannot store the replayed transcript: %v", err))
		}
		resp, err := t.importResult(job.SessionID, ImportResultRequest{Ok: true, Title: title, Forked: forkID != ""})
		if err != nil {
			discardFork()
			return fail(fmt.Errorf("cannot settle the import: %v", err))
		}
		if !resp.Ok {
			discardFork()
			return fail(fmt.Errorf("the control plane refused the import result"))
		}
		if forkID != "" {
			if resp.RuntimeSessionID == forkID {
				job.SessionUUID = forkID
			} else {
				// A control plane that predates forks kept the original id, so the session resumes
				// the transcript where it lies, as imports always did.
				discardFork()
				logln("import of", job.SessionID+": the control plane kept Claude session", job.SessionUUID, "so the session resumes", cand, "itself")
			}
		}
		// The marker is settled: a respawn iteration of this same supervision loop must not
		// re-import (the events are already stored and the seq cursor has moved past them).
		job.ImportSourceCwd = nil
		return nil
	}
	return fail(lastErr)
}

func isRegularFile(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.Mode().IsRegular()
}
