package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// SubAgent (docs/subagent-design.md §2, §5.1, §6.3): a parent session's `delegate` call, run by the runner as a
// child engine in the parent session's own working directory.
//
// The two halves meet over the session's background-job socket, as bg_run's do (background_socket.go). `orbit
// mcp` is a child of the parent's engine, so it only forwards the call: the runner, which hosts the session,
// opens the run on the server (POST /runner/sessions/:id/subagents), starts the child engine under the session's
// lifetime, writes every child event into the parent's event stream nested under the delegate call, and reports
// the end (PATCH …/subagents/:runId). A foreground call then waits for the end in slices short enough for one
// socket exchange; a background one, or a foreground one whose wait ran out, is woken through the same
// background-wake door a bg_run job wakes its session through.
//
// The wake for a run's end is the server's (docs/subagent-design.md §2, §5.2): the PATCH that ends the run says
// whether one is owed, and the server files it in the run's own words, `<orbit-subagent-finished>`. A foreground
// call that stops waiting records that on the server first (subagent_detach), so a runner that restarts in the
// meantime cannot lose the wake: the server ends a run its runner left RUNNING when the next runner process takes
// the session over, and wakes the parent with why.
//
// Lifecycle (§5.2): the parent's engine may end its turn and be recycled while a SubAgent runs, but the idle
// park is deferred until none runs (the pool's subagentProbe). The parent's end stops every SubAgent first —
// SIGINT to its process group, subagentStopGrace, then the kill — and they are reported STOPPED before
// finalizeWorktree runs, which leaves what a stopped SubAgent touched out of the commit (holdSubagentPaths). A
// runner that stops ends them the same way, as INTERRUPTED, and the server wakes the parent with the reason.

const (
	// envSubagentRunID marks an engine started as a SubAgent. Its `orbit mcp` offers no delegate tool:
	// a SubAgent cannot hand work on again (§0).
	envSubagentRunID = "ORBIT_SUBAGENT_RUN_ID"
	// envSubagentRemoteMode is the permission mode a remote SubAgent was claimed in (docs/subagent-design.md §10.2).
	// Its machine hosts no socket for the parent session, so this is the mode Orbit's Plan gate reads for it
	// (sessionPermissionMode).
	envSubagentRemoteMode = "ORBIT_SUBAGENT_REMOTE_MODE"

	delegateToolName = "delegate"
	// The tool's name as the parent's engine reports it, which the events ingest counts (RUNTIME_SUBAGENT_TOOLS).
	delegateEngineToolName = "mcp__orbit__delegate"

	subagentStatusRunning     = "RUNNING"
	subagentStatusDone        = "DONE"
	subagentStatusFailed      = "FAILED"
	subagentStatusInterrupted = "INTERRUPTED"
	subagentStatusStopped     = "STOPPED"

	// Why the runner stops a SubAgent: the parent session ended (STOPPED), or the runner process hosting it is
	// stopping (INTERRUPTED).
	subagentStopSessionEnded  = "session_ended"
	subagentStopRunnerStopped = bgRunnerShutdownReason
	// The session moved to another runner process (ownership lost): STOPPED, and the parent is owed a wake there.
	subagentStopHandedOver = "session_moved"
	// The owner pressed Stop on this SubAgent in the app: STOPPED, and a background parent is owed a wake.
	subagentStopOwner = "owner_stopped"
	// The person pressed Stop on the session (bgTailer.stopBackgroundWork), which goes on: STOPPED, and no wake is
	// owed, which would restart what they just stopped.
	subagentStopSessionStopped = "session_stopped"
)

// subagentStopGrace is how long a SubAgent asked to stop has to exit before it is killed (§5.2: 10 s), and
// subagentStopReportWait how long its stop then waits for the run to be reported before the session goes on
// ending. Variables only so a test need not sit them out.
var (
	subagentStopGrace      = 10 * time.Second
	subagentStopReportWait = 30 * time.Second
)

// subagentPreamble is the fixed English text every SubAgent's prompt starts with (§3).
const subagentPreamble = "You are a SubAgent: another agent handed you the task below, and you are working in that agent's own " +
	"working tree, beside its uncommitted changes. Edit files directly where the task asks for it. Do not commit, do not " +
	"switch or create branches, do not run git stash, reset or checkout, and do not revert changes you did not make: " +
	"other agents may be working in this tree at the same time. You cannot ask the user anything; when something is " +
	"unclear, decide sensibly and say so in your result. When you are done, reply with one paragraph of result: what " +
	"you found or changed, and anything the agent that sent you should check."

// subagentWaitSlice is how long one subagent_wait exchange holds the socket: well inside bgSocketTimeout.
var subagentWaitSlice = 20 * time.Second

// subagentSteerFollowUpWait is how long a Claude child whose turn ended with a subagent_send message unechoed is
// given to open the turn that message starts (runClaudeChildProcess). The CLI has already read the frame, so the
// echo comes at once when it does; a variable only so a test need not sit it out.
var subagentSteerFollowUpWait = 30 * time.Second

// subagentEditTool is how a child tool's input names the files it writes.
type subagentEditTool struct {
	// fields are the input fields that may name the file, tried in order: a string names one, a list of strings
	// several (Codex's apply_patch card lists every file of its patch).
	fields []string
	// patchField is an input field holding an apply_patch text, whose "*** Add File:" style headers name the files.
	patchField string
	// writes, when set, says whether this call writes at all (DSH's str_replace_editor also views).
	writes func(input map[string]interface{}) bool
}

// subagentEditTools are the child tools that write files, by the name each engine's event parser gives them:
//   - Claude Code, Cursor (cursorEditCall) and Antigravity (canonicalAgyTool): Edit, MultiEdit, Write, NotebookEdit
//     with file_path / notebook_path;
//   - Kimi: Edit and Write, whose input names the file `path`;
//   - Codex: apply_patch, the card of a fileChange item, with the paths in `files`;
//   - DSH: write and edit (file_path), and str_replace_editor (path) unless it only views;
//   - OpenCode: Write, Edit and MultiEdit (canonicalOpenCodeToolName, file_path), and ApplyPatch with the patch text.
var subagentEditTools = map[string]subagentEditTool{
	"Edit":         {fields: []string{"file_path", "path"}},
	"MultiEdit":    {fields: []string{"file_path", "path"}},
	"Write":        {fields: []string{"file_path", "path"}},
	"NotebookEdit": {fields: []string{"notebook_path"}},
	"apply_patch":  {fields: []string{"files"}},
	"ApplyPatch":   {patchField: "patch_text"},
	"write":        {fields: []string{"file_path", "path"}},
	"edit":         {fields: []string{"file_path", "path"}},
	"str_replace_editor": {fields: []string{"path"}, writes: func(input map[string]interface{}) bool {
		return asString(input["command"]) != "view"
	}},
}

// paths is what one call of the tool writes, as its input names them.
func (t subagentEditTool) paths(input map[string]interface{}) []string {
	if input == nil || (t.writes != nil && !t.writes(input)) {
		return nil
	}
	var out []string
	for _, field := range t.fields {
		switch v := input[field].(type) {
		case string:
			if strings.TrimSpace(v) != "" {
				out = append(out, v)
			}
		case []interface{}:
			for _, item := range v {
				if s := asString(item); strings.TrimSpace(s) != "" {
					out = append(out, s)
				}
			}
		case []string:
			for _, s := range v {
				if strings.TrimSpace(s) != "" {
					out = append(out, s)
				}
			}
		}
		if len(out) > 0 {
			return out
		}
	}
	if t.patchField != "" {
		return applyPatchPaths(asString(input[t.patchField]))
	}
	return nil
}

// applyPatchPaths are the files an apply_patch text adds, updates, deletes or moves to.
func applyPatchPaths(patch string) []string {
	var out []string
	for _, line := range strings.Split(patch, "\n") {
		line = strings.TrimSpace(line)
		for _, header := range []string{"*** Add File:", "*** Update File:", "*** Delete File:", "*** Move to:"} {
			if rest, ok := strings.CutPrefix(line, header); ok {
				if p := strings.TrimSpace(rest); p != "" {
					out = append(out, p)
				}
			}
		}
	}
	return out
}

// ── The MCP half ─────────────────────────────────────────────────────────────────────────────────────────

// delegateToolDescriptor is the tool's contract (§2). Offered only to a top-level session (callers check
// envSubagentRunID).
func delegateToolDescriptor(obj func(map[string]interface{}, ...string) map[string]interface{}, defs []subagentDefinition) map[string]interface{} {
	str := func(desc string) map[string]interface{} {
		return map[string]interface{}{"type": "string", "description": desc}
	}
	return map[string]interface{}{
		"name": delegateToolName,
		// Not alwaysLoad since design D2 (step 6): behind ToolSearch, delegate and its one-line rule passed I3 10/10 and 10/10
		// without the mark (it had cost about 692 o200k tokens per request on Claude Code 2.1.325).
		// It says delegate needs no Session orchestration: since step 5 left the orchestration-off paragraph saying only to
		// name the switch and claim no delegation, Codex 0.172.0 read it as covering delegate and answered "the background
		// investigation can't start" in I3-delegate-subagent/background (84/100 from step 5 on, against 40/40 before it;
		// 20/20 with this sentence, 2026-11-25).
		"description": "Hand a self-contained piece of work to a SubAgent: another coding engine that Orbit starts in this" +
			" session's own working directory by default. Use it instead of your engine's built-in subagent or Agent tool whenever" +
			" you would start a subagent or run work in the background: Orbit picks its model (or runs the one you name)," +
			" records its cost and brings its result back even if this engine is recycled. It needs no Session" +
			" orchestration: it is served, and works, with the session_* tools off." +
			" A local SubAgent sees your uncommitted changes, edits files directly and never commits;" +
			" its edits stay in your working tree for you to review and commit. Its progress is shown nested under this" +
			" call. In the foreground (the default) the call returns { runId, status, result, changedFiles, model, costUsd, rate }" +
			" when it ends; if it runs longer than this call may wait, the call returns status \"running\" and Orbit starts" +
			" a turn in this session with the result when it ends: end your turn then instead of polling. With" +
			" background: true it returns { runId, status: \"running\" } at once and Orbit wakes this session with the" +
			" result when it ends. To steer a SubAgent while it runs (align on its plan, correct course, add what it" +
			" needs), call subagent_send with its runId and your message: it reads the message at its next tool round" +
			" and keeps going, without being stopped; resume is for a SubAgent that has ended." +
			" Local SubAgents share your working tree; give parallel ones disjoint files. A SubAgent cannot" +
			" ask the user anything and cannot delegate further. " + delegatePlacementGuide +
			" Synced runs need an isolated session worktree and sync support on both runners. Orbit checks for secrets and" +
			" oversized files before publishing the checkpoint, then fast-forwards a clean, unchanged parent or reports" +
			" the fetched commit for you to apply. A legacy remote agent can still return artifacts with file_upload." +
			" Before naming another workspace, provider_list with that workspace says which provider × engine" +
			" its runner can run, with the reason for each it cannot. " + subagentTypesDescription(defs),
		"inputSchema": obj(map[string]interface{}{
			"description": str("3 to 8 words saying what the SubAgent does; shown on its block."),
			"prompt":      str("The complete brief. The SubAgent has none of your context: say what to do, where, and what to hand back."),
			"type":        str("One of the types listed in this tool's description; default \"general\"."),
			"size": map[string]interface{}{
				"type": "string", "enum": []string{"S", "M", "L", "XL"},
				"description": "How hard the work is: S mechanical, M a well-specified change, L cross-module or unknown cause, XL design-level.",
			},
			"sizeReason": str("One sentence on why that size."),
			"model": str("A model id to run on, skipping Orbit's choice. With machine, workspace or needs it runs on the selected" +
				" runner, or the call is refused at once with what that runner can run; it is never swapped for another model."),
			"background": map[string]interface{}{
				"type":        "boolean",
				"description": "Return at once and be woken with the result when the SubAgent ends (default false, or the type's is_background).",
			},
			"resume":    str("The runId of a finished SubAgent of this session to continue: it keeps its own conversation and gets prompt as its next message. To message one still running, use subagent_send instead. A remote one continues on its original target. A synced run gets a fresh parent checkpoint. A legacy remote run starts from the target workspace's HEAD with its old edits discarded. Leave out machine, workspace and needs."),
			"machine":   str("Select an attached machine of this GitHub workspace by name or id. Do not combine with workspace or needs."),
			"workspace": str("Run on any workspace of this account, by name (e.g. one on a Mac). Runs on that workspace's own HEAD in its own repository and returns text only. Check it first with provider_list(workspace): it says which providers and models that workspace's runner can run, and why not."),
			"needs": map[string]interface{}{
				"type": "array", "items": map[string]interface{}{"type": "string"},
				"description": "Runner capabilities the work needs, e.g. [\"os:darwin\"]: Orbit prefers the current runner, then eligible attached GitHub machines. On a one-machine GitHub or local-folder workspace, Orbit can fall back to a separate workspace of the same repository.",
			},
		}, "description", "prompt"),
	}
}

// schemaObject is an object schema, as toolDescriptors builds its own.
func schemaObject(props map[string]interface{}, required ...string) map[string]interface{} {
	schema := map[string]interface{}{"type": "object", "properties": props}
	if len(required) > 0 {
		schema["required"] = required
	}
	return schema
}

// callDelegate forwards one delegate call to the runner and, in the foreground, waits for its end.
func (s *mcpServer) callDelegate(args map[string]interface{}, toolUseID string) map[string]interface{} {
	if os.Getenv(envSubagentRunID) != "" {
		return toolResult("delegate: a SubAgent cannot start another SubAgent. Do the work yourself.", true)
	}
	socket, token := os.Getenv(envBgSocket), os.Getenv(envBgToken)
	if socket == "" || token == "" {
		return toolResult(bgTransportUnavailable+": this session has no runner-hosted job service, so delegate is unavailable. Do the work yourself.", true)
	}
	// Claude Code says which call this is (_meta "claudecode/toolUseId"); for an engine that does not, the runner
	// reads the call from the session's own stream (delegateCallLog).
	forward := map[string]interface{}{"toolUseId": toolUseID}
	for _, key := range []string{"description", "prompt", "type", "size", "sizeReason", "model", "background", "resume", "machine", "workspace", "needs"} {
		if v, ok := args[key]; ok {
			forward[key] = v
		}
	}
	raw, err := bgSocketCall(socket, token, "subagent_start", forward)
	if err != nil {
		return toolResult("delegate failed: "+err.Error(), true)
	}
	var started subagentReport
	if err := json.Unmarshal(raw, &started); err != nil {
		return toolResult("delegate failed: "+err.Error(), true)
	}
	if getBool(args, "background") {
		return toolResult(prettyJSON(subagentJSON(map[string]interface{}{"runId": started.RunID, "status": "running"})), false)
	}
	budget := time.Duration(sessionWaitPolls(spawnDepthFromEnv())) * sessionWaitInterval
	deadline := time.Now().Add(budget)
	for {
		left := time.Until(deadline)
		if left <= 0 {
			break
		}
		slice := subagentWaitSlice
		if left < slice {
			slice = left
		}
		raw, err := bgSocketCall(socket, token, "subagent_wait", map[string]interface{}{
			"runId": started.RunID, "waitMs": float64(slice.Milliseconds()),
		})
		if err != nil {
			break
		}
		var report subagentReport
		if json.Unmarshal(raw, &report) == nil && report.Status != subagentStatusRunning {
			return delegateResult(report)
		}
	}
	// Out of time: the runner wakes this session when the run ends. Asked as one exchange, so a run that ended
	// meanwhile is answered with its result instead.
	raw, err = bgSocketCall(socket, token, "subagent_detach", map[string]interface{}{"runId": started.RunID})
	if err == nil {
		var report subagentReport
		if json.Unmarshal(raw, &report) == nil && report.Status != subagentStatusRunning {
			return delegateResult(report)
		}
	}
	return toolResult(prettyJSON(subagentJSON(map[string]interface{}{
		"runId":  started.RunID,
		"status": "running",
		"note": fmt.Sprintf("SubAgent %s is still running after the %s this call may wait. Orbit starts a turn in this"+
			" session with its result when it ends: end your turn now; do not poll for it.", started.RunID, budget),
	})), false)
}

func delegateResult(r subagentReport) map[string]interface{} {
	out := map[string]interface{}{
		"runId":        r.RunID,
		"status":       r.Status,
		"result":       r.Result,
		"changedFiles": nonNilStrings(r.ChangedFiles),
		"model":        r.Model,
		"costUsd":      r.CostUsd,
	}
	if r.Workspace != "" {
		out["workspace"] = r.Workspace
	}
	if r.Status != subagentStatusRunning {
		out["rate"] = "Once you have used this result, rate it with subagent_rate (runId, score 1-5, optional note): 1 discarded or redone, 3 usable after fixes, 5 used as-is. Optional; nothing waits on it."
	}
	return toolResult(prettyJSON(subagentJSON(out)), r.Status == subagentStatusFailed)
}

func subagentJSON(v interface{}) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}

func nonNilStrings(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

// ── The runner half ──────────────────────────────────────────────────────────────────────────────────────

// subagentReport is one run as the socket answers it.
type subagentReport struct {
	RunID        string   `json:"runId"`
	Status       string   `json:"status"`
	Result       string   `json:"result,omitempty"`
	ChangedFiles []string `json:"changedFiles,omitempty"`
	Model        string   `json:"model,omitempty"`
	CostUsd      float64  `json:"costUsd"`
	// Workspace is the workspace a remote run runs on; empty for one on this machine.
	Workspace string `json:"workspace,omitempty"`
}

// subagentRun is one SubAgent the runner hosts for a session.
type subagentRun struct {
	parentSync  *parentSync
	id          string
	toolUseID   string
	description string
	background  bool
	model       string
	engine      string
	kind        string
	// The child engine's own conversation id, which resume continues, and the dir whose engine state holds it.
	engineSession string
	stateDir      string
	done          chan struct{}

	// Written under subagentRegistry.mu.
	startedAt time.Time
	endedAt   time.Time
	status    string
	result    string
	changed   []string
	costUsd   float64
	// detached marks a foreground run whose call stopped waiting: its end wakes the session.
	detached bool
	// cmd is the child engine once spawned, and stopReason why the runner stopped it (subagentStop…), empty
	// while nothing has. cancel kills it.
	cmd        *exec.Cmd
	stopReason string
	cancel     context.CancelFunc
	// steer writes a subagent_send message into the turn the child engine is running (subagent_send.go): set by its
	// engine's child runner once a turn is running, and nil before and after, and on an engine that takes none.
	steer subagentSteerFn
	// workspace names the workspace a remote run runs on (§10): its child is another runner's, and this one only
	// follows its events. Empty for a run on this machine.
	workspace string
	// workflowID is the workflow run whose agent() call this run is (subagent_workflow.go), empty for a delegate
	// call's. Its end is answered to the workflow's script, never as a wake or a background_task of its own.
	workflowID string
}

func (r *subagentRun) reportLocked() subagentReport {
	return subagentReport{
		RunID: r.id, Status: r.status, Result: r.result, ChangedFiles: append([]string(nil), r.changed...),
		Model: r.model, CostUsd: r.costUsd, Workspace: r.workspace,
	}
}

// subagentRegistry is one session's SubAgents, kept after they end: resume and the same-file note read them.
type subagentRegistry struct {
	syncMu sync.Mutex // Serialize handoff and pull-back in this session worktree.
	mu     sync.Mutex
	runs   map[string]*subagentRun
}

func (g *subagentRegistry) get(runID string) *subagentRun {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.runs[runID]
}

func (g *subagentRegistry) add(r *subagentRun) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.runs == nil {
		g.runs = map[string]*subagentRun{}
	}
	g.runs[r.id] = r
}

// subagentSpan is what the same-file note reads of a run: when it ran and what it changed.
type subagentSpan struct {
	ID      string
	Started time.Time
	Ended   time.Time // zero while it runs
	Changed []string
}

// sameFileNotes is what a run that just ended adds to its result about files another run changed while their
// lifetimes overlapped (§5.4: no lock, so the parent checks). Only runs that ended before this one are named:
// one still running is named in its own result when it ends, so each pair is told once, by the later of the two.
func sameFileNotes(self subagentSpan, others []subagentSpan) []string {
	mine := map[string]bool{}
	for _, p := range self.Changed {
		mine[p] = true
	}
	var notes []string
	for _, o := range others {
		if o.ID == self.ID || o.Ended.IsZero() || o.Ended.After(self.Ended) {
			continue
		}
		if !o.Ended.After(self.Started) {
			continue // it had ended before this one began: not parallel
		}
		for _, p := range o.Changed {
			if mine[p] {
				notes = append(notes, fmt.Sprintf("Also changed by %s: %s", o.ID, p))
			}
		}
	}
	sort.Strings(notes)
	return notes
}

// subagentToolID is a child's tool id as its parent's session knows it: prefixed with the run id. The events and
// the child's approval cards (approvalBodyOfPrompt) spell it alike, so a card names the call drawn in the block.
func subagentToolID(runID, id string) string {
	if id == "" {
		return ""
	}
	return runID + ":" + id
}

// rewriteSubagentEvent is a child engine event as the parent session's stream carries it, or false for one the
// parent must not see. Every kept event nests under the delegate call (parentToolUseId), and every tool id the
// child minted is prefixed with the run id, so a child's toolu_1 never collides with the parent's or another
// child's. A child's own nested call (its own Agent tool) keeps its nesting, one level further down.
//
// Dropped: live deltas (they carry no parent and would animate the parent's own text), system frames (an init or
// a resume of the child would read as the parent's engine restarting), and the child's background lifecycle and
// progress events, whose ids would clear or add the parent's own running work. The exception is the notice that a
// checkout's .agents configuration refused an Antigravity child, which is the owner's to act on.
func rewriteSubagentEvent(runID, parentToolUseID, eventType string, payload map[string]interface{}) (map[string]interface{}, bool) {
	switch eventType {
	case evAssistant, evThinking, evToolUse, evToolResult, evToolOutput, evError:
	case evSystem:
		if payload["noticeKind"] != agySubagentRefusedNoticeKind {
			return nil, false
		}
		// The one notice for the parent's owner (antigravity_refusal_notice.go): a line of the parent's own, so it
		// is not folded away inside the delegate call.
		return map[string]interface{}{
			"noticeKind": agySubagentRefusedNoticeKind, "notice": payload["notice"], "subagentRunId": runID,
		}, true
	default:
		return nil, false
	}
	prefix := func(id string) string { return subagentToolID(runID, id) }
	out := make(map[string]interface{}, len(payload)+1)
	for k, v := range payload {
		out[k] = v
	}
	if inner := asString(payload["parentToolUseId"]); inner != "" {
		out["parentToolUseId"] = prefix(inner)
	} else {
		out["parentToolUseId"] = parentToolUseID
	}
	if eventType == evToolUse {
		out["id"] = prefix(asString(payload["id"]))
	}
	if id := asString(payload["toolUseId"]); id != "" {
		out["toolUseId"] = prefix(id)
	}
	out["subagentRunId"] = runID
	return out, true
}

// evSubagentToolInput is a child engine's tool input that came after its tool_use (Kimi's ACP opens a call with
// rawInput null and completes its arguments in a tool_call_update): {toolUseId, input}. Only the changedFiles
// collector reads it; rewriteSubagentEvent drops it, so it never reaches the parent's stream.
const evSubagentToolInput = "subagent_tool_input"

// subagentFileCollector gathers changedFiles from the child's edit tools: a path counts once its call's
// result came back without an error.
type subagentFileCollector struct {
	cwd     string
	names   map[string]string   // child tool id → its tool's name
	pending map[string][]string // child tool id → the paths it writes
	changed []string
	seen    map[string]bool
}

func newSubagentFileCollector(cwd string) *subagentFileCollector {
	return &subagentFileCollector{cwd: cwd, names: map[string]string{}, pending: map[string][]string{}, seen: map[string]bool{}}
}

// note reads one child event, before it is rewritten.
func (c *subagentFileCollector) note(eventType string, payload map[string]interface{}) {
	switch eventType {
	case evToolUse:
		id := asString(payload["id"])
		c.names[id] = asString(payload["name"])
		c.expect(id, payload["input"])
	case evSubagentToolInput:
		c.expect(asString(payload["toolUseId"]), payload["input"])
	case evToolResult:
		id := asString(payload["toolUseId"])
		paths, ok := c.pending[id]
		if !ok {
			return
		}
		delete(c.pending, id)
		if failed, _ := payload["isError"].(bool); failed {
			return
		}
		for _, path := range paths {
			if !c.seen[path] {
				c.seen[path] = true
				c.changed = append(c.changed, path)
			}
		}
	}
}

// touched is every path the child changed or was changing when it stopped: an edit whose result never came back
// may have left its file half-written.
func (c *subagentFileCollector) touched() []string {
	paths := append([]string(nil), c.changed...)
	seen := map[string]bool{}
	for _, p := range paths {
		seen[p] = true
	}
	for _, pending := range c.pending {
		for _, p := range pending {
			if !seen[p] {
				seen[p] = true
				paths = append(paths, p)
			}
		}
	}
	sort.Strings(paths)
	return paths
}

// addTreeChanges adds paths the working tree says changed while the child ran (absolute, from
// subagentTreeSnapshot.changedSince) to changedFiles, after those its edit tools named.
func (c *subagentFileCollector) addTreeChanges(paths []string) {
	// git names the tree by its resolved path (/private/var on macOS for /var), which cwd may not be.
	resolved := c.cwd
	if real, err := filepath.EvalSymlinks(c.cwd); err == nil {
		resolved = real
	}
	for _, p := range paths {
		rel := c.relative(p)
		if filepath.IsAbs(filepath.FromSlash(rel)) && resolved != c.cwd {
			if r, err := filepath.Rel(resolved, p); err == nil && !strings.HasPrefix(r, "..") {
				rel = filepath.ToSlash(r)
			}
		}
		if !c.seen[rel] {
			c.seen[rel] = true
			c.changed = append(c.changed, rel)
		}
	}
}

// expect records the files a call of an edit tool writes, from its input.
func (c *subagentFileCollector) expect(id string, rawInput interface{}) {
	tool, ok := subagentEditTools[c.names[id]]
	if !ok {
		return
	}
	input, _ := rawInput.(map[string]interface{})
	var paths []string
	for _, p := range tool.paths(input) {
		paths = append(paths, c.relative(p))
	}
	if len(paths) > 0 {
		c.pending[id] = paths
	}
}

func (c *subagentFileCollector) relative(path string) string {
	if c.cwd == "" || !filepath.IsAbs(path) {
		return filepath.ToSlash(filepath.Clean(path))
	}
	if rel, err := filepath.Rel(c.cwd, path); err == nil && !strings.HasPrefix(rel, "..") {
		return filepath.ToSlash(rel)
	}
	return filepath.ToSlash(path)
}

// subagentCreateResponse is the server's answer to the POST (SubagentRunCreateResponse).
type subagentCreateResponse struct {
	RunID    string          `json:"runId"`
	Status   string          `json:"status"`
	Decision json.RawMessage `json:"decision"`
	Exec     AgentExecConfig `json:"exec"`
	// Remote is set, and Exec empty, for a run the server placed on another workspace (§10).
	Remote *struct {
		WorkspaceID              string `json:"workspaceId"`
		WorkspaceName            string `json:"workspaceName"`
		TargetWorkspaceMachineID string `json:"targetWorkspaceMachineId"`
		SyncRef                  string `json:"syncRef"`
		SyncBaseSHA              string `json:"syncBaseSha"`
	} `json:"remote,omitempty"`
}

// remoteSubagentModel is the model a remote run runs on, as the server's decision names it: the target workspace's
// own default, which the target's claim is built from (§10.2). A remote run has no exec here to read it from.
func remoteSubagentModel(decision json.RawMessage) string {
	var d struct {
		Model string `json:"model"`
	}
	_ = json.Unmarshal(decision, &d)
	return d.Model
}

// subagentRecord is what the runner keeps on disk of a finished run so resume finds its conversation after a
// restart of this process.
type subagentRecord struct {
	RunID         string `json:"runId"`
	Engine        string `json:"engine"`
	EngineSession string `json:"engineSession"`
	// Type is the definition the run ran as, which a resume without a type runs as again.
	Type string `json:"type,omitempty"`
	// StateDir is the directory whose engine state holds the conversation: the scratch dir of the run that opened
	// it, which every resume of it runs its engine state from again ("" for an engine that keeps none there).
	StateDir string `json:"stateDir,omitempty"`
	// Workspace is the workspace a remote run ran on, whose runner keeps its conversation; a resume goes there.
	Workspace string `json:"workspace,omitempty"`
}

func subagentDir(sessionID, runID string) string {
	return filepath.Join(runDir(sessionID), "subagents", runID)
}

// gcSubagentRuns removes the SubAgent records (run.json and each attempt's engine state) and Antigravity
// brain/*/scratch temporary outputs of sessions the control plane says are over: Completed, deleted, missing or moved
// off this runner, the same answer that frees their checkouts. Nothing resumes a SubAgent of such a session. A live
// one, and any session the query cannot answer for, keeps them. The rest of the session's run dir (meta.json, which
// `orbit resume` reads, and Antigravity conversations) stays.
func gcSubagentRuns(t *Transport, pool *sessionPool) {
	live := pool.ids()
	entries, err := os.ReadDir(runsDir())
	if err != nil {
		return
	}
	var ids []string
	for _, e := range entries {
		if !e.IsDir() || live[e.Name()] {
			continue
		}
		dir := filepath.Join(runsDir(), e.Name())
		if info, err := os.Stat(filepath.Join(dir, "subagents")); (err == nil && info.IsDir()) || hasAntigravityBrainScratch(dir) {
			ids = append(ids, e.Name())
		}
	}
	// The control plane answers for at most 1000 ids a call.
	for len(ids) > 0 {
		batch := ids[:min(len(ids), 1000)]
		ids = ids[len(batch):]
		removable, err := t.worktreesRemovable(batch)
		if err != nil {
			logln("gc: worktrees-removable query failed, keeping all SubAgent records:", err)
			return
		}
		remove := func(id string) {
			// As gcWorktrees: the session may have started since the list was made, and starts while this runs.
			release, ok := pool.holdCheckoutForSweep(id)
			if !ok {
				return
			}
			defer release()
			if pool.ids()[id] {
				return
			}
			dir := filepath.Join(runsDir(), id)
			subDir := filepath.Join(dir, "subagents")
			if info, err := os.Stat(subDir); err == nil && info.IsDir() {
				if err := os.RemoveAll(subDir); err != nil {
					logln("gc: removing SubAgent records of", id, "failed:", err)
				} else {
					logln("gc: removed SubAgent records of ended session", id)
				}
			}
			if pruneAntigravityBrainScratch(dir, nil) {
				logln("gc: pruned Antigravity brain scratch of ended session", id)
			}
		}
		for _, id := range removable {
			remove(id)
		}
	}
}

func (s *bgJobService) handleSubagent(op string, args map[string]interface{}) bgSocketResponse {
	switch op {
	case "subagent_start":
		report, err := s.startSubagent(args)
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		return bgSocketResponse{OK: true, Result: report}
	case "subagent_wait":
		run := s.subagents.get(getString(args, "runId"))
		if run == nil {
			return bgSocketResponse{Error: "no SubAgent run " + getString(args, "runId") + " in this session"}
		}
		wait, _ := bgOptionalInt(args, "waitMs")
		if wait <= 0 || time.Duration(wait)*time.Millisecond > subagentWaitSlice {
			wait = int(subagentWaitSlice / time.Millisecond)
		}
		select {
		case <-run.done:
		case <-time.After(time.Duration(wait) * time.Millisecond):
		}
		s.subagents.mu.Lock()
		defer s.subagents.mu.Unlock()
		return bgSocketResponse{OK: true, Result: run.reportLocked()}
	case "subagent_send":
		sent, err := s.sendToSubagent(args)
		if err != nil {
			return bgSocketResponse{Error: err.Error()}
		}
		return bgSocketResponse{OK: true, Result: sent}
	case "subagent_detach":
		run := s.subagents.get(getString(args, "runId"))
		if run == nil {
			return bgSocketResponse{Error: "no SubAgent run " + getString(args, "runId") + " in this session"}
		}
		s.subagents.mu.Lock()
		if run.status == subagentStatusRunning {
			run.detached = true
		}
		report := run.reportLocked()
		s.subagents.mu.Unlock()
		s.pool.detachSubagentSlot(run.id)
		if report.Status == subagentStatusRunning {
			// The server holds the wake from here, whatever happens to this runner before the run ends.
			s.recordSubagentDetach(run.id)
		}
		return bgSocketResponse{OK: true, Result: report}
	}
	return bgSocketResponse{Error: "unknown SubAgent operation: " + op}
}

// startSubagent opens the run on the server and starts its child engine. Returns once the child is running.
func (s *bgJobService) startSubagent(args map[string]interface{}) (subagentReport, error) {
	if s.currentJob() == nil || s.t == nil || s.bg == nil {
		return subagentReport{}, errors.New("this session's runner cannot host a SubAgent")
	}
	toolUseID := getString(args, "toolUseId")
	prompt := getString(args, "prompt")
	if strings.TrimSpace(prompt) == "" {
		return subagentReport{}, errors.New("prompt is required")
	}
	kind := strings.TrimSpace(getString(args, "type"))
	// Resume continues a finished run's own conversation, on the engine it ran on.
	var resumeFrom *subagentRecord
	if resumeID := strings.TrimSpace(getString(args, "resume")); resumeID != "" {
		rec, err := s.subagentRecord(resumeID)
		if err != nil {
			return subagentReport{}, err
		}
		resumeFrom = rec
		if kind == "" {
			kind = rec.Type
		}
	}
	// Read from the directory the child runs in, so a definition on the session's own branch is found.
	def, err := findSubagentDefinition(sessionSubagentDefinitions(s.execDir), kind)
	if err != nil {
		return subagentReport{}, err
	}
	background, err := subagentBackground(args, def)
	if err != nil {
		return subagentReport{}, err
	}
	// A resume continues the run's own conversation, which only its engine holds and not every engine reopens.
	if resumeFrom != nil {
		if err := subagentResumeRefusal(resumeFrom); err != nil {
			return subagentReport{}, err
		}
		if subagentWantsRemote(args) {
			return subagentReport{}, errors.New("resume continues a SubAgent where it ran; leave out workspace and needs, or start a new SubAgent with the full brief")
		}
	}
	workflowID := strings.TrimSpace(getString(args, "workflowRunId"))
	if workflowID != "" {
		// A workflow's agent() call: the workflow names it, and nothing waits for it inline or owes a wake for it.
		background = false
	} else if strings.TrimSpace(toolUseID) == "" {
		// An engine that does not say which call this is: the call its engine announced in the session's stream.
		toolUseID = delegateCalls.take(s.sessionID, delegateToolName, getString(args, "prompt"), getString(args, "description"), delegateCallWait)
	} else {
		delegateCalls.claim(s.sessionID, toolUseID)
	}
	if strings.TrimSpace(toolUseID) == "" {
		// Nothing announced it either; the run still works, its events nest under an id no call carries.
		id, err := newBgJobID()
		if err != nil {
			return subagentReport{}, err
		}
		toolUseID = "delegate_" + strings.TrimPrefix(id, "bgj_")
	}
	body := subagentStartBody(args, def, toolUseID, background)
	if resumeFrom != nil {
		// The server opens it where it ran: on another workspace's runner (§10.2), or here on the engine, provider and model
		// its last attempt ran on, which hold its conversation, rather than routing it again.
		body["resumeOf"] = resumeFrom.RunID
		if resumeFrom.Workspace != "" {
			body["prompt"] = prompt
		}
	}
	if description := strings.TrimSpace(getString(args, "description")); description != "" {
		body["description"] = description
	}
	if workflowID != "" {
		body["workflowRunId"] = workflowID
		body["callIndex"] = args["callIndex"]
		for _, key := range []string{"label", "phase"} {
			if v := strings.TrimSpace(getString(args, key)); v != "" {
				body[key] = v
			}
		}
	}
	var created subagentCreateResponse
	if err := s.t.do(nil, "POST", "/runner/sessions/"+s.sessionID+"/subagents", body, &created, 30*time.Second); err != nil {
		return subagentReport{}, err
	}
	if created.RunID == "" {
		return subagentReport{}, errors.New("the server opened no SubAgent run")
	}
	if created.Remote != nil && (created.Remote.TargetWorkspaceMachineID != "" || created.Remote.SyncRef != "") {
		s.subagents.syncMu.Lock()
		defer s.subagents.syncMu.Unlock()
	}
	if existing := s.subagents.get(created.RunID); existing != nil {
		// A retried call: the run it opened is already hosted here.
		s.subagents.mu.Lock()
		defer s.subagents.mu.Unlock()
		return existing.reportLocked(), nil
	}
	if created.Remote == nil && resumeFrom != nil && resumeFrom.Workspace != "" {
		// A control plane from before remote resume opened a run here, with no conversation to continue.
		why := "the control plane cannot continue a SubAgent that ran on another workspace yet. Start a new SubAgent with the full brief instead"
		s.patchSubagent(created.RunID, subagentReport{RunID: created.RunID, Status: subagentStatusFailed, Result: "The SubAgent failed: " + why + "."}, nil, false)
		return subagentReport{}, errors.New(why)
	}
	if created.Remote != nil {
		// Another workspace's runner runs it (§10): this one follows its events into the session's stream.
		ctx, cancel := context.WithCancel(context.Background())
		run := &subagentRun{
			id: created.RunID, toolUseID: toolUseID, description: getString(args, "description"), background: background,
			kind: def.Name, done: make(chan struct{}), startedAt: time.Now(), status: subagentStatusRunning, cancel: cancel,
			workspace:  firstNonEmpty(created.Remote.WorkspaceName, created.Remote.WorkspaceID),
			model:      remoteSubagentModel(created.Decision),
			workflowID: workflowID,
		}
		if created.Remote.TargetWorkspaceMachineID != "" || created.Remote.SyncRef != "" {
			if err := s.prepareParentSync(run, created); err != nil {
				cancel()
				s.requestRemoteStop(run.id, true)
				return subagentReport{}, err
			}
		}
		s.subagents.add(run)
		s.bg.subagentsLive.Add(1)
		// So a resume after this process restarts still knows where it ran.
		dir := subagentDir(s.sessionID, run.id)
		_ = os.MkdirAll(dir, 0o700)
		_ = writeJSONFile(filepath.Join(dir, "run.json"), subagentRecord{RunID: run.id, Type: run.kind, Workspace: run.workspace})
		go s.followRemoteSubagent(ctx, run)
		s.subagents.mu.Lock()
		defer s.subagents.mu.Unlock()
		return run.reportLocked(), nil
	}
	engine := subagentEngine(created.Exec, s.currentJob())
	if resumeFrom != nil && resumeFrom.Engine != "" {
		if engine != resumeFrom.Engine {
			// A control plane that routed the resume afresh, onto another engine: that engine would get the model and
			// credential without the conversation, and the conversation's engine a model it cannot run.
			why := fmt.Sprintf("the control plane would resume it on %s, but its conversation is %s's. Start a new SubAgent with the full brief instead",
				engine, resumeFrom.Engine)
			s.patchSubagent(created.RunID, subagentReport{RunID: created.RunID, Status: subagentStatusFailed, Result: "The SubAgent failed: " + why + "."}, nil, false)
			return subagentReport{}, errors.New(why)
		}
		engine = resumeFrom.Engine
	}
	engineSession, stateDir := "", subagentDir(s.sessionID, created.RunID)
	if resumeFrom != nil {
		engineSession = resumeFrom.EngineSession
		if resumeFrom.StateDir != "" {
			stateDir = resumeFrom.StateDir
		}
	} else if engine == providerClaude {
		// Claude Code is told its conversation's id; every other engine names the one it opens.
		if engineSession, err = randomUUID(); err != nil {
			return subagentReport{}, err
		}
	}
	// Not the session's context: cancelling that would kill the child at once, and its end is stopSubagents'
	// to make, with its grace, before the session's finalize (stopAll calls it first).
	ctx, cancel := context.WithCancel(context.Background())
	run := &subagentRun{
		id: created.RunID, toolUseID: toolUseID, description: getString(args, "description"),
		background: background, model: created.Exec.Model, engine: engine, engineSession: engineSession, stateDir: stateDir, kind: def.Name,
		done: make(chan struct{}), startedAt: time.Now(), status: subagentStatusRunning, cancel: cancel, workflowID: workflowID,
	}
	s.subagents.add(run)
	s.bg.subagentsLive.Add(1)
	go s.runSubagent(ctx, run, created.Exec, def, prompt, resumeFrom != nil)
	s.subagents.mu.Lock()
	defer s.subagents.mu.Unlock()
	return run.reportLocked(), nil
}

func (s *bgJobService) subagentRecord(runID string) (*subagentRecord, error) {
	if run := s.subagents.get(runID); run != nil {
		s.subagents.mu.Lock()
		status := run.status
		s.subagents.mu.Unlock()
		if status == subagentStatusRunning {
			return nil, fmt.Errorf("SubAgent %s is still running; resume it once it has ended", runID)
		}
		return &subagentRecord{RunID: run.id, Engine: run.engine, EngineSession: run.engineSession, Type: run.kind, StateDir: run.stateDir, Workspace: run.workspace}, nil
	}
	raw, err := os.ReadFile(filepath.Join(subagentDir(s.sessionID, runID), "run.json"))
	if err != nil {
		return nil, fmt.Errorf("no finished SubAgent run %s in this session to resume", runID)
	}
	var rec subagentRecord
	if err := json.Unmarshal(raw, &rec); err != nil || (rec.EngineSession == "" && rec.Workspace == "") {
		return nil, fmt.Errorf("SubAgent run %s left no conversation to resume", runID)
	}
	return &rec, nil
}

// runSubagent runs the child to its end, then reports it: the PATCH (which says whether the server owes the parent
// a wake), and for a run nobody is waiting on inline, the terminal background_task that clears it from the
// session's running SubAgents.
func (s *bgJobService) runSubagent(ctx context.Context, run *subagentRun, target AgentExecConfig, def subagentDefinition,
	prompt string, resume bool) {
	defer run.cancel()
	defer s.pool.releaseSubagentSlot(run.id)
	dir := subagentDir(s.sessionID, run.id)
	_ = os.MkdirAll(dir, 0o700)
	_ = writeJSONFile(filepath.Join(dir, "run.json"), subagentRecord{RunID: run.id, Engine: run.engine, EngineSession: run.engineSession, Type: run.kind, StateDir: run.stateDir})
	files := newSubagentFileCollector(s.execDir)
	stderr := &subagentStderrTail{}
	// Acquire a slot in the runner's shared maxConcurrent pool before spawning the child engine.
	// Direct foreground delegate calls reuse their active parent session's turn slot so a full runner
	// never deadlocks; background and workflow calls wait in FIFO order until a slot frees.
	foreground := !run.background && run.workflowID == ""
	waited, slotErr := s.pool.acquireSubagentSlotTracked(ctx, run.id, s.sessionID, foreground)
	var before subagentTreeSnapshot
	treeKnown := false
	if slotErr == nil {
		if waited {
			s.subagents.mu.Lock()
			run.startedAt = time.Now()
			s.subagents.mu.Unlock()
			go s.reportSubagentStarted(run.id)
		}
		// The tree as the child found it once admitted, so a stop can tell what changed while it ran (subagent_tree.go).
		before, treeKnown = takeSubagentTreeSnapshot(s.execDir)
	}
	emit := func(eventType string, payload map[string]interface{}) {
		files.note(eventType, payload)
		if line, ok := payload["stderr"].(string); ok && eventType == evSystem {
			// An engine that reports its stderr as events (Codex's app-server): kept for a failed end.
			stderr.write(line)
		}
		if out, ok := rewriteSubagentEvent(run.id, run.toolUseID, eventType, payload); ok {
			s.bg.emit(eventType, out)
		}
	}
	spawned := func(cmd *exec.Cmd) {
		s.subagents.mu.Lock()
		run.cmd = cmd
		stopping := run.stopReason != ""
		s.subagents.mu.Unlock()
		if stopping {
			// Asked to stop while it was starting.
			_ = interruptSessionProcessGroup(cmd)
		}
	}
	var res ExecResult
	var err error
	// A child that fails on a usage limit, capacity or a failed login is started again, with the same prompt, on the next
	// candidate the server names (§4.3), as often as the server moves it (it holds the bound, which a refused trial is
	// not counted against); any other end is the run's result.
	limit, limitNote := "", ""
	scratch := dir
	// Every attempt's spend is the run's: a limit failure can still have cost something.
	spent := 0.0
	for attempt := 1; slotErr == nil && ctx.Err() == nil; attempt++ {
		res, err = s.runSubagentChild(ctx, run, target, def, prompt, resume, scratch, dir, emit, spawned, stderr)
		spent += res.CostUsd
		s.subagents.mu.Lock()
		stopping := run.stopReason != ""
		s.subagents.mu.Unlock()
		// A stopped run ends here, whatever its child's end looked like: it does not move to another candidate.
		if ctx.Err() != nil || stopping {
			break
		}
		var limited bool
		if limit, limited = subagentLimitFailure(res, err); !limited {
			break
		}
		if (isSubagentLoginFailure(limit) || (res.Failure != nil && res.Failure.Kind == failureCredentialRefused)) &&
			!hasInjectedCredentials(subagentEngine(target, s.currentJob()), target.Env) {
			noteEngineSignedOut()
		}
		next, ferr := s.nextSubagentCandidate(run.id, limit, res, def)
		if ferr != nil {
			limitNote = "It was not moved to another candidate: " + ferr.Error()
			break
		}
		// A new conversation on the next candidate, in a scratch dir of its own; a resume continues it.
		scratch = subagentAttemptDir(dir, next.Attempt)
		_ = os.MkdirAll(scratch, 0o700)
		engineSession := ""
		engine := subagentEngine(next.Exec, s.currentJob())
		if engine == providerClaude {
			if engineSession, err = randomUUID(); err != nil {
				break
			}
		}
		s.subagents.mu.Lock()
		run.engine, run.model, run.engineSession, run.stateDir = engine, next.Exec.Model, engineSession, scratch
		s.subagents.mu.Unlock()
		_ = writeJSONFile(filepath.Join(dir, "run.json"), subagentRecord{RunID: run.id, Engine: engine, EngineSession: engineSession, Type: run.kind, StateDir: scratch})
		target, resume, limit = next.Exec, false, ""
	}
	s.subagents.mu.Lock()
	stopReason := run.stopReason
	s.subagents.mu.Unlock()
	status, result := subagentStatusDone, strings.TrimSpace(res.Result)
	switch {
	case stopReason == subagentStopRunnerStopped:
		status = subagentStatusInterrupted
		result = strings.TrimSpace("The SubAgent was interrupted: the runner process hosting it stopped (a restart or an" +
			" update). What it changed so far is in the working tree, uncommitted.\n" + result)
	case stopReason == subagentStopHandedOver:
		status = subagentStatusStopped
		result = strings.TrimSpace("The SubAgent was stopped when this session moved to another runner process. What it" +
			" changed so far is in the working tree, uncommitted.\n" + result)
	case stopReason == subagentStopOwner:
		status = subagentStatusStopped
		if result == "" {
			if slotErr != nil {
				result = "The SubAgent was stopped before it started."
			} else {
				result = "The SubAgent was stopped by the owner."
			}
		}
	case stopReason == subagentStopSessionStopped:
		status = subagentStatusStopped
		if result == "" {
			result = "The SubAgent was stopped because its session was stopped."
		}
	case stopReason != "" || ctx.Err() != nil:
		status = subagentStatusStopped
		if result == "" {
			result = "The SubAgent was stopped because the session ended."
		}
	case limit != "":
		status = subagentStatusFailed
		// A failed end whose words are not the engine's own error (a refusal at admission, read off the reply) says
		// that error first, as any other failed end does.
		why := limit
		if engineWhy := firstNonEmpty(strings.TrimSpace(res.ErrorMsg), res.Subtype); res.Status != stSucceeded &&
			engineWhy != "" && !strings.Contains(limit, engineWhy) {
			why = engineWhy + "\n" + limit
		}
		result = strings.TrimSpace("The SubAgent failed: " + why + "\n" + limitNote)
	case err != nil:
		status = subagentStatusFailed
		result = strings.TrimSpace("The SubAgent failed: " + err.Error() + "\n" + result)
	case res.Status != stSucceeded || isAPIError(result) || isAuthError(result):
		status = subagentStatusFailed
		why := firstNonEmpty(strings.TrimSpace(res.ErrorMsg), res.Subtype, "no result")
		if result == "" {
			result = "The SubAgent failed: " + why
		} else if !strings.Contains(result, why) {
			// What the model last wrote is not why its turn ended: the engine's own error comes first.
			result = "The SubAgent failed: " + why + "\n" + result
		}
	}
	if status == subagentStatusFailed {
		// So the next failure like this is diagnosable after the engine and its records are gone.
		tail := stderr.String()
		if tail != "" && !strings.Contains(result, tail) {
			result = strings.TrimSpace(result + "\n\nThe engine's stderr ended with:\n" + tail)
		}
		logln(fmt.Sprintf("SubAgent %s of session %s FAILED: %s", run.id, s.sessionID,
			strings.ReplaceAll(firstNonEmpty(strings.TrimSpace(res.ErrorMsg), errString(err), limit, res.Subtype, "no result"), "\n", " | ")))
		if tail != "" {
			logln(fmt.Sprintf("SubAgent %s stderr tail: %s", run.id, strings.ReplaceAll(tail, "\n", " | ")))
		}
	}
	if status == subagentStatusStopped || status == subagentStatusInterrupted {
		// What a stopped SubAgent touched may be half-written: the session's finalize commit leaves it out. That is
		// every file its edit tools named, and every file of the tree that changed while it ran — through Bash as
		// much as through those tools — except what the parent's own edit tools wrote meanwhile.
		held := map[string]bool{}
		for _, p := range files.touched() {
			if !filepath.IsAbs(p) {
				p = filepath.Join(s.execDir, filepath.FromSlash(p))
			}
			held[filepath.Clean(p)] = true
		}
		root := s.execDir
		if treeKnown {
			if after, ok := takeSubagentTreeSnapshot(s.execDir); ok {
				for _, p := range after.changedSince(before, s.bg.parentEdits.since(run.startedAt)) {
					held[p] = true
				}
			}
			root = before.root
		}
		paths := make([]string, 0, len(held))
		for p := range held {
			paths = append(paths, p)
		}
		holdSubagentPaths(s.sessionID, s.execDir, paths)
		if note := subagentHeldNote(run.id, root, paths); note != "" {
			result = strings.TrimSpace(result + "\n\n" + note)
		}
	}

	if status != subagentStatusStopped && status != subagentStatusInterrupted && treeKnown {
		// changedFiles also names what the child wrote through a shell rather than an edit tool (a Codex child's
		// printf, a codegen run): every path of the tree that changed while it ran, less the parent's own edits.
		if after, ok := takeSubagentTreeSnapshot(s.execDir); ok {
			files.addTreeChanges(after.changedSince(before, s.bg.parentEdits.since(run.startedAt)))
		}
	}

	s.subagents.mu.Lock()
	run.endedAt = time.Now()
	run.changed = files.changed
	self := subagentSpan{ID: run.id, Started: run.startedAt, Ended: run.endedAt, Changed: run.changed}
	var others []subagentSpan
	for _, o := range s.subagents.runs {
		if o != run {
			others = append(others, subagentSpan{ID: o.id, Started: o.startedAt, Ended: o.endedAt, Changed: o.changed})
		}
	}
	if notes := sameFileNotes(self, others); len(notes) > 0 {
		result = strings.TrimSpace(result + "\n\n" + strings.Join(notes, "\n"))
	}
	run.status, run.result, run.costUsd = status, result, spent
	report := run.reportLocked()
	// A wake is owed to a parent nobody answers inline: a background run, a foreground one whose call stopped
	// waiting, and any run the runner's stop interrupted, whose call (if any) went with the parent's engine. Not
	// to a run stopped because its session ended: there is nobody left to wake.
	// A run stopped because the session moved owes one too: the session goes on in its new home.
	answeredElsewhere := run.background || run.detached || status == subagentStatusInterrupted
	// And a run its session left running when the coordinator handed over: its parent's engine has gone, and the
	// server forwards the wake to the successor (session_keep_work.go).
	wake := (answeredElsewhere && (status != subagentStatusStopped || stopReason == subagentStopOwner)) || stopReason == subagentStopHandedOver ||
		(s.keptPastEnd.Load() && stopReason == "")
	if run.workflowID != "" {
		// Its end is the workflow script's to read; the workflow's own end is what wakes the parent.
		answeredElsewhere, wake = false, false
	}
	s.subagents.mu.Unlock()

	_ = os.WriteFile(filepath.Join(dir, "result.txt"), []byte(result), 0o600)
	s.patchSubagent(run.id, report, res.Usage, wake)
	if run.workflowID == "" && (answeredElsewhere || status == subagentStatusStopped) {
		// The terminal background_task clears the delegate call from the session's running SubAgents, as a
		// background Agent's does.
		bgStatus := map[string]string{subagentStatusDone: bgStatusCompleted, subagentStatusFailed: bgStatusFailed}[status]
		if bgStatus == "" {
			bgStatus = bgStatusKilled
		}
		s.bg.emit(evBackgroundTask, map[string]interface{}{
			"toolUseId": run.toolUseID, "status": bgStatus, "summary": "SubAgent " + run.id + " " + strings.ToLower(status),
			"output": result, "subagentRunId": run.id,
		})
	}
	s.bg.subagentsLive.Add(-1)
	s.pool.releaseSubagentSlot(run.id)
	s.subagents.mu.Lock()
	close(run.done)
	s.subagents.mu.Unlock()
}

// stopSubagents ends every SubAgent of the session still running, for reason (subagentStop…): SIGINT to its
// process group, subagentStopGrace to exit, then the kill. Returns once each has been reported, or
// subagentStopReportWait after the kill. Run before the session's finalize commit (§5.2), so nothing a
// SubAgent is still writing is captured by it.
func (s *bgJobService) stopSubagents(reason string) {
	// A workflow's script first, so it starts no call while its running ones are stopped; it reports its own end
	// once they have (subagent_workflow.go).
	workflows := s.stopWorkflows(reason)
	defer func() {
		if len(workflows) == 0 {
			return
		}
		deadline := time.After(subagentStopGrace + subagentStopReportWait)
		for _, w := range workflows {
			select {
			case <-w.done:
			case <-deadline:
				logln("workflows of session", s.sessionID, "were stopped but not all reported in time")
				return
			}
		}
	}()
	s.subagents.mu.Lock()
	var running []*subagentRun
	for _, r := range s.subagents.runs {
		if r.status != subagentStatusRunning {
			continue
		}
		if r.stopReason == "" {
			r.stopReason = reason
		}
		running = append(running, r)
		if r.workspace != "" {
			// Another runner hosts its child: the server tells it to stop, with the same grace.
			go s.requestRemoteStop(r.id, reason != subagentStopSessionStopped)
		} else if r.cmd != nil {
			_ = interruptSessionProcessGroup(r.cmd)
		} else {
			// Queued waiting for a runner slot (not spawned yet): unblock immediately.
			r.cancel()
		}
	}
	s.subagents.mu.Unlock()
	if len(running) == 0 {
		return
	}
	logln(fmt.Sprintf("stopping %d SubAgent(s) of session %s (%s)", len(running), s.sessionID, reason))
	waitAll := func(limit time.Duration) bool {
		deadline := time.After(limit)
		for _, r := range running {
			select {
			case <-r.done:
			case <-deadline:
				return false
			}
		}
		return true
	}
	if waitAll(subagentStopGrace) {
		return
	}
	for _, r := range running {
		if r.workspace != "" && reason == subagentStopSessionStopped {
			continue // The session goes on, so it follows the run to the end its target reports.
		}
		r.cancel()
	}
	if !waitAll(subagentStopReportWait) {
		logln("SubAgents of session", s.sessionID, "were killed but not all reported in time")
	}
}

// stopSingleSubagent stops one local SubAgent of this session (for an owner's Stop press), unblocking a queued
// run immediately or sending SIGINT + grace kill to a spawned child. Returns false if this session does not host it.
func (s *bgJobService) stopSingleSubagent(runID, reason string) bool {
	s.subagents.mu.Lock()
	run := s.subagents.runs[runID]
	if run == nil || run.status != subagentStatusRunning || run.workspace != "" {
		s.subagents.mu.Unlock()
		return false
	}
	first := run.stopReason == ""
	if first {
		run.stopReason = reason
	}
	cmd := run.cmd
	s.subagents.mu.Unlock()
	if !first {
		return true
	}
	logln("stopping local SubAgent", runID, "of session", s.sessionID, "("+reason+")")
	if cmd != nil {
		_ = interruptSessionProcessGroup(cmd)
		time.AfterFunc(subagentStopGrace, run.cancel)
	} else {
		// Queued waiting for a runner slot or before child spawn: unblock immediately.
		run.cancel()
	}
	return true
}

// stopLocalSubagentForOwner stops one local SubAgent requested by the owner via heartbeat StopSubagentRunIDs.
func stopLocalSubagentForOwner(runID string) bool {
	found := false
	bgSessionServices.Range(func(_, value interface{}) bool {
		if svc, ok := value.(*bgJobService); ok && svc.stopSingleSubagent(runID, subagentStopOwner) {
			found = true
			return false
		}
		return true
	})
	return found
}

// reportSubagentStarted stamps startedAt on the control plane when a local SubAgent leaves the slot queue
// and begins executing. Best-effort: an older control plane ignores or refuses RUNNING without wake.
func (s *bgJobService) reportSubagentStarted(runID string) {
	if s.t == nil || s.sessionID == "" || runID == "" {
		return
	}
	body := map[string]interface{}{
		"status":  subagentStatusRunning,
		"started": true,
	}
	_ = s.t.do(nil, "PATCH", "/runner/sessions/"+s.sessionID+"/subagents/"+runID, body, nil, 10*time.Second)
}

// announceSubagents reports every SubAgent still running again, behind a `resumed` handshake: the control plane
// empties the session's running set on that handshake (runner-api.controller bgReset), and these runs did not end
// with the replaced engine. A foreground run's call did, though — it was the replaced engine's — so its end is now
// owed as a wake, recorded on the server as a detach would be.
// runningSubagentCalls is the launch call id of every delegate run still running in the registry, a remote one
// followed here included: what the heartbeat states beside the event fold (executingProbeFor), so a run whose launch
// call came back as an error (its socket exchange timed out while the run started) still reads as running. A
// workflow's calls are left out, as announceSubagents leaves them.
func (s *bgJobService) runningSubagentCalls() []string {
	s.subagents.mu.Lock()
	defer s.subagents.mu.Unlock()
	var ids []string
	for _, r := range s.subagents.runs {
		if r.status == subagentStatusRunning && r.workflowID == "" && r.toolUseID != "" {
			ids = append(ids, r.toolUseID)
		}
	}
	return ids
}

func (s *bgJobService) announceSubagents() {
	s.subagents.mu.Lock()
	var running []subagentReport
	var toolUseIDs []string
	var orphaned []string
	for _, r := range s.subagents.runs {
		if r.status != subagentStatusRunning || r.workflowID != "" {
			// A workflow's call is announced as its workflow (announceWorkflows), whose end answers for it.
			continue
		}
		if !r.background && !r.detached {
			r.detached = true
			orphaned = append(orphaned, r.id)
		}
		running = append(running, r.reportLocked())
		toolUseIDs = append(toolUseIDs, r.toolUseID)
	}
	s.subagents.mu.Unlock()
	for i, r := range running {
		s.bg.emit(evBackgroundTask, map[string]interface{}{
			"toolUseId": toolUseIDs[i], "status": "running", "kind": "subagent", "subagentRunId": r.RunID,
		})
	}
	for _, id := range orphaned {
		s.pool.detachSubagentSlot(id)
		go s.recordSubagentDetach(id)
	}
	s.announceWorkflows()
}

// recordSubagentDetach tells the server that the call waiting for a run has stopped waiting, so the run's end
// wakes the parent (§2). A failure is logged and survived: the run's own report says the same.
func (s *bgJobService) recordSubagentDetach(runID string) {
	body := map[string]interface{}{"status": subagentStatusRunning, "wake": true}
	for attempt := 1; attempt <= 3; attempt++ {
		err := s.t.do(nil, "PATCH", "/runner/sessions/"+s.sessionID+"/subagents/"+runID, body, nil, 15*time.Second)
		if err == nil {
			return
		}
		if !isRetryableTransportError(err) || attempt == 3 {
			logln("could not record that the call for SubAgent", runID, "stopped waiting:", err)
			return
		}
		time.Sleep(time.Duration(attempt) * time.Second)
	}
}

// runSubagentChild runs one attempt of a run: its engine's child runner in the parent's cwd, with scratch as the
// attempt's own dir, and records the conversation the engine opened, which a resume continues.
func (s *bgJobService) runSubagentChild(ctx context.Context, run *subagentRun, exec AgentExecConfig, def subagentDefinition,
	prompt string, resume bool, scratch, dir string, emit emitFn, spawned func(*exec.Cmd), stderr *subagentStderrTail) (ExecResult, error) {
	s.subagents.mu.Lock()
	engine, engineSession, stateDir := run.engine, run.engineSession, run.stateDir
	s.subagents.mu.Unlock()
	runChild, ok := subagentChildRunners[engine]
	if !ok {
		return ExecResult{}, fmt.Errorf("SubAgents cannot run on the %s engine on this runner", engine)
	}
	setSteer := func(steer subagentSteerFn) {
		s.subagents.mu.Lock()
		run.steer = steer
		s.subagents.mu.Unlock()
	}
	res, conversation, err := runChild(withSubagentApprovals(ctx, run.id), subagentChild{
		t: s.t, parent: s.currentJob(), exec: exec, def: def, runID: run.id, description: run.description, engineSession: engineSession, resume: resume,
		cwd: s.execDir, scratch: scratch, stateDir: stateDir, prompt: prompt, emit: emit, spawned: spawned, stderr: stderr,
		onSteer: setSteer,
	})
	// Whatever the engine registered went with its turn.
	setSteer(nil)
	if conversation != "" && conversation != engineSession {
		// The conversation the engine opened, which a resume continues.
		s.subagents.mu.Lock()
		run.engineSession = conversation
		s.subagents.mu.Unlock()
		_ = writeJSONFile(filepath.Join(dir, "run.json"), subagentRecord{RunID: run.id, Engine: engine, EngineSession: conversation, Type: run.kind, StateDir: stateDir})
	}
	return res, err
}

// patchSubagent reports a run's end. Asked again while the control plane does not answer: the run's cost reaches
// the parent session only through it, and a repeated report is applied once.
func (s *bgJobService) patchSubagent(runID string, report subagentReport, usage *TokenUsage, wake bool) {
	body := map[string]interface{}{
		"status":        report.Status,
		"resultSummary": report.Result,
		"changedFiles":  nonNilStrings(report.ChangedFiles),
		"costUsd":       report.CostUsd,
		"wake":          wake,
	}
	if usage != nil {
		body["usage"] = usage
	}
	_ = reportRunEnd("SubAgent "+runID, func() error {
		return s.t.do(nil, "PATCH", "/runner/sessions/"+s.sessionID+"/subagents/"+runID, body, nil, 15*time.Second)
	})
}

// subagentBackground is the call's background, or the definition's is_background when the call leaves it out.
func subagentBackground(args map[string]interface{}, def subagentDefinition) (bool, error) {
	if _, set := args["background"]; !set && def.Background != nil {
		return *def.Background, nil
	}
	return bgOptionalBool(args, "background")
}

// claudeChildSession is the session a Claude SubAgent is spawned as, and its argv: the parent's, in child mode,
// with the definition applied — the preamble and the definition's body as its appended system prompt, no edit
// tools when it is read-only, and its tools (--tools) and disallowedTools.
func claudeChildSession(parent *ClaimedSession, target AgentExecConfig, def subagentDefinition, runID, engineSession string,
	resume bool, scratch string) (*ClaimedSession, []string) {
	child := subagentChildJob(parent, target, def, runID, providerClaude, "")
	child.SessionUUID = engineSession
	args := claudeCommandArgs(child, scratch, !resume)
	if len(def.Tools) > 0 {
		args = append(args, "--tools", strings.Join(def.Tools, ","))
	}
	return child, args
}

// runClaudeChild runs Claude Code as a SubAgent: launched by the session's own argv and spawn code in the parent's
// cwd, in child mode — its own scratch dir, its own conversation, one prompt, no checkout of its own, nothing
// finalized and nothing committed. Every stream message is parsed by the session's own handleMessage.
func runClaudeChild(ctx context.Context, c subagentChild) (ExecResult, string, error) {
	res, err := runClaudeChildProcess(ctx, c.parent, c.exec, c.def, c.runID, c.engineSession, c.resume, c.cwd, c.scratch, c.prompt, c.emit, c.spawned, c.stderr, c.onSteer)
	return res, c.engineSession, err
}

func runClaudeChildProcess(ctx context.Context, parent *ClaimedSession, exec AgentExecConfig, def subagentDefinition, runID,
	engineSession string, resume bool, cwd, scratch, prompt string, emit emitFn, spawned func(*exec.Cmd), tail *subagentStderrTail,
	onSteer func(subagentSteerFn)) (ExecResult, error) {
	child, args := claudeChildSession(parent, exec, def, runID, engineSession, resume, scratch)
	sp, err := spawnClaude(ctx, child, cwd, args)
	if err != nil {
		return ExecResult{}, err
	}
	if spawned != nil {
		spawned(sp.cmd)
	}
	var stderrTail strings.Builder
	stderrDone := make(chan struct{})
	go func() {
		defer close(stderrDone)
		sc := bufio.NewScanner(sp.stderr)
		for sc.Scan() {
			if stderrTail.Len() < 4000 {
				stderrTail.WriteString(sc.Text() + "\n")
			}
			tail.write(sc.Text())
		}
	}()
	frame := userFrame(engineSession, []map[string]interface{}{{"type": "text", "text": prompt}})
	if _, err := io.WriteString(sp.stdin, frame); err != nil {
		_ = sp.stdin.Close()
		_, _ = io.Copy(io.Discard, sp.stdout)
		<-stderrDone
		_ = waitSessionProcessTree(sp.cmd)
		return ExecResult{}, err
	}
	// A subagent_send message (subagent_send.go) is one more user frame on the stdin that stays open across the turn,
	// as a session's steer is: the CLI reads it at once, folds it into the conversation at its next tool round and
	// echoes it back (--replay-user-messages) under the uuid it was written with. One the CLI still holds when its
	// turn ends opens a turn of its own on the same conversation, whose result is then the run's (total_cost_usd and
	// usage are the process's running totals): the read goes on while a message is unechoed, for as long as
	// subagentSteerFollowUpWait passes without that echo.
	var steerMu sync.Mutex
	steerClosed := false
	unechoed := map[string]bool{}
	steer := func(message string) (deliveryState, error) {
		uuid, err := randomUUID()
		if err != nil {
			return "", err
		}
		steerMu.Lock()
		defer steerMu.Unlock()
		if steerClosed {
			return "", errSubagentTurnOver
		}
		if _, err := io.WriteString(sp.stdin, userTurnFrame(engineSession, uuid, []map[string]interface{}{{"type": "text", "text": message}})); err != nil {
			return "", err
		}
		unechoed[uuid] = true
		return deliveryWritten, nil
	}
	lines := make(chan string)
	go func() {
		defer close(lines)
		sc := bufio.NewScanner(sp.stdout)
		sc.Buffer(make([]byte, 0, 1024*1024), 16*1024*1024)
		for sc.Scan() {
			lines <- sc.Text()
		}
		// Drain what is left so the CLI can exit.
		_, _ = io.Copy(io.Discard, sp.stdout)
	}()
	var res ExecResult
	got := false
	var output claudeTurnOutput
	var followUp <-chan time.Time // armed by a result that left a message unechoed
	offerSteer := func(steer subagentSteerFn) {
		if onSteer != nil {
			onSteer(steer)
		}
	}
	offerSteer(steer)
read:
	for {
		select {
		case line, ok := <-lines:
			if !ok {
				break read
			}
			var msg map[string]interface{}
			if json.Unmarshal([]byte(strings.TrimSpace(line)), &msg) != nil {
				continue
			}
			if _, ok := parseControlResponse(msg); ok {
				continue
			}
			if isReplayedUserTurn(msg) {
				steerMu.Lock()
				if unechoed[echoUUID(msg)] {
					delete(unechoed, echoUUID(msg))
					// The turn it opened, if the last one had ended, is under way: its result ends the run.
					followUp = nil
				}
				steerMu.Unlock()
			}
			if msg["type"] == "result" {
				res, got = resultFrom(msg, ctx), true
				// Claude Code ends a spent window or a refused sign-in with a "success" result whose reply is the
				// failure: what it was is read off that reply, for the fallback ask (subagentLimitFailure).
				if failure := claudeTurnFailureOf(res.Result); failure.Kind != "" || res.Status == stFailed {
					res.Failure = failure.wire()
					res.Admission = output.admission(res, firstNonEmpty(failure.Said, strings.TrimSpace(res.Result)))
				}
				steerMu.Lock()
				waiting := len(unechoed)
				if waiting == 0 {
					steerClosed = true
				}
				steerMu.Unlock()
				if waiting == 0 {
					break read
				}
				followUp = time.After(subagentSteerFollowUpWait)
				continue
			}
			output.observe(msg)
			handleMessage(msg, emit, nil)
		case <-followUp:
			break read
		}
	}
	offerSteer(nil)
	steerMu.Lock()
	steerClosed = true
	dropped := len(unechoed)
	_ = sp.stdin.Close()
	steerMu.Unlock()
	if got && dropped > 0 {
		res.Result = strings.TrimSpace(res.Result + fmt.Sprintf("\n\n%d message(s) sent with subagent_send reached the"+
			" SubAgent's engine but were not read before it ended.", dropped))
	}
	for range lines {
	}
	// Reap the CLI and anything it left in its process group.
	<-stderrDone
	waitErr := waitSessionProcessTree(sp.cmd)
	if !got {
		if ctx.Err() != nil {
			return ExecResult{Status: stCancelled}, nil
		}
		msg := strings.TrimSpace(stderrTail.String())
		if msg == "" && waitErr != nil {
			msg = waitErr.Error()
		}
		return ExecResult{Status: stFailed}, fmt.Errorf("the engine ended without a result: %s", firstNonEmpty(msg, "no output"))
	}
	return res, nil
}

func writeJSONFile(path string, v interface{}) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o600)
}

// subagentHeld is, by session, the absolute paths a stopped SubAgent touched that its session's next finalize
// commit leaves out (holdSubagentPaths, unstageSubagentPaths).
var subagentHeld = struct {
	sync.Mutex
	paths map[string]map[string]bool
}{paths: map[string]map[string]bool{}}

// holdSubagentPaths records what a stopped SubAgent touched, relative to cwd, for the session's finalize commit to
// leave out: the file may be half-written, and a commit — a park checkpoint included — would make it look like
// work. It stays in the working tree, uncommitted, where the parent finds it on resume.
func holdSubagentPaths(sessionID, cwd string, paths []string) {
	if len(paths) == 0 {
		return
	}
	key := decodeSessionID(sessionID)
	subagentHeld.Lock()
	defer subagentHeld.Unlock()
	held := subagentHeld.paths[key]
	if held == nil {
		held = map[string]bool{}
		subagentHeld.paths[key] = held
	}
	for _, p := range paths {
		if !filepath.IsAbs(p) {
			p = filepath.Join(cwd, filepath.FromSlash(p))
		}
		held[filepath.Clean(p)] = true
	}
}

// takeSubagentHeldPaths hands over, once, the paths held for a session, relative to the checkout root dir. A
// path outside it is dropped: git has nothing to say about it.
func takeSubagentHeldPaths(sessionID, dir string) []string {
	key := decodeSessionID(sessionID)
	subagentHeld.Lock()
	held := subagentHeld.paths[key]
	delete(subagentHeld.paths, key)
	subagentHeld.Unlock()
	root := dir
	if resolved, err := filepath.EvalSymlinks(dir); err == nil {
		root = resolved
	}
	var rel []string
	for p := range held {
		r, err := filepath.Rel(dir, p)
		if err != nil || r == ".." || strings.HasPrefix(r, ".."+string(filepath.Separator)) {
			r, err = filepath.Rel(root, p)
			if err != nil || r == ".." || strings.HasPrefix(r, ".."+string(filepath.Separator)) {
				continue
			}
		}
		rel = append(rel, filepath.ToSlash(r))
	}
	sort.Strings(rel)
	return rel
}

// unstageSubagentPaths takes the paths a stopped SubAgent of the session touched out of what finalize staged, so
// the commit does not hold them. Called after staging and before the commit.
func unstageSubagentPaths(dir, sessionID string) {
	paths := takeSubagentHeldPaths(sessionID, dir)
	if len(paths) == 0 {
		return
	}
	args := append([]string{"rm", "--cached", "--quiet", "--ignore-unmatch", "--"}, paths...)
	if _, err := git(dir, "rev-parse", "--verify", "--quiet", "HEAD"); err == nil {
		args = append([]string{"reset", "--quiet", "--"}, paths...)
	}
	if _, err := git(dir, args...); err != nil {
		logln("could not leave the files of a stopped SubAgent out of the commit of session", sessionID+":", err)
		return
	}
	logln(fmt.Sprintf("session %s — left %d file(s) a stopped SubAgent touched out of the commit: %s",
		sessionID, len(paths), strings.Join(paths, ", ")))
}

// ── Child mode, by engine ────────────────────────────────────────────────────────────────────────────────

// subagentChild is one SubAgent's child engine as its runner gets it: the parent's claim, the execution target the
// server answered, and where it runs — the parent's own cwd, with a scratch dir of its own.
type subagentChild struct {
	t      *Transport
	parent *ClaimedSession
	exec   AgentExecConfig
	def    subagentDefinition
	runID  string
	// description is the delegate call's own, which a notice about the run names it by.
	description string
	// engineSession is the conversation to continue (resume) or, for Claude Code, the id to open one under; ""
	// lets the engine name the one it opens.
	engineSession string
	resume        bool
	cwd, scratch  string
	// stateDir is where engine state that holds the conversation lives: scratch for a new conversation, the
	// opening run's scratch for a resume of it.
	stateDir string
	prompt   string
	emit     emitFn
	// spawned is told the child's process once it is started, so a stop can interrupt its process group before
	// the kill (stopSubagents). Every engine's runner calls it through started.
	spawned func(*exec.Cmd)
	// stderr keeps the end of what the child's engine wrote to stderr, for a failed end's result. An engine whose
	// runner reports stderr as events (Codex) fills it through emit; one that reads it itself writes here. May be nil.
	stderr *subagentStderrTail
	// onSteer is how an engine that can take a message mid-turn (subagentSteerable) offers subagent_send its way in
	// once its turn is running, and withdraws it (nil) when the turn can take none. May be nil.
	onSteer func(subagentSteerFn)
}

// offerSteer hands subagent_send the child's way into its running turn, when there is a run to hand it to.
func (c subagentChild) offerSteer(steer subagentSteerFn) {
	if c.onSteer != nil {
		c.onSteer(steer)
	}
}

// subagentStderrTailBytes is how much of a child engine's stderr a failed run keeps: its last lines.
const subagentStderrTailBytes = 2000

// subagentStderrTail is the last subagentStderrTailBytes of a child engine's stderr, whole lines where it can.
type subagentStderrTail struct {
	mu  sync.Mutex
	buf []byte
}

func (t *subagentStderrTail) write(line string) {
	if t == nil || strings.TrimSpace(line) == "" {
		return
	}
	if !strings.HasSuffix(line, "\n") {
		line += "\n"
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, line...)
	if over := len(t.buf) - subagentStderrTailBytes; over > 0 {
		cut := over
		if i := bytes.IndexByte(t.buf[over:], '\n'); i >= 0 && over+i+1 < len(t.buf) {
			cut = over + i + 1
		}
		t.buf = append([]byte(nil), t.buf[cut:]...)
	}
}

func (t *subagentStderrTail) String() string {
	if t == nil {
		return ""
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	return strings.TrimSpace(string(t.buf))
}

type subagentSpawnedKey struct{}

// withSubagentSpawned carries spawned to an engine whose child process is started inside code the session shares
// (runOpenCodeTurn), which takes no hook of its own.
func withSubagentSpawned(ctx context.Context, spawned func(*exec.Cmd)) context.Context {
	if spawned == nil {
		return ctx
	}
	return context.WithValue(ctx, subagentSpawnedKey{}, spawned)
}

// subagentSpawnedHook is the hook withSubagentSpawned put on ctx, else nil: a session's own turn has none.
func subagentSpawnedHook(ctx context.Context) func(*exec.Cmd) {
	spawned, _ := ctx.Value(subagentSpawnedKey{}).(func(*exec.Cmd))
	return spawned
}

// started tells the run the child's process, when there is one to tell.
func (c subagentChild) started(cmd *exec.Cmd) {
	if c.spawned != nil && cmd != nil {
		c.spawned(cmd)
	}
}

// subagentChildRunner runs one SubAgent to its end in child mode: the engine's own launch and event parsing, under
// ctx (the session's lifetime), one prompt, no checkout of its own, nothing finalized and nothing committed. It
// returns the engine's final result, cost and usage, and the id of the conversation it ran in, which a resume
// continues.
type subagentChildRunner func(ctx context.Context, c subagentChild) (ExecResult, string, error)

// subagentChildRunners are the engines a SubAgent can run on. Each engine's runner sits beside its session code
// (subagent_<engine>.go) and registers itself here.
var subagentChildRunners = map[string]subagentChildRunner{
	providerClaude: runClaudeChild,
}

// subagentResumeless are the engines whose child mode cannot reopen a finished conversation, with why.
var subagentResumeless = map[string]string{}

// subagentResumeRefusal refuses a resume the run's engine cannot do, before any run is opened for it.
func subagentResumeRefusal(rec *subagentRecord) error {
	if rec.Workspace != "" {
		// Its conversation is on that workspace's runner, which answers for it.
		return nil
	}
	if why, ok := subagentResumeless[rec.Engine]; ok {
		return fmt.Errorf("SubAgent %s ran on %s, which cannot resume a SubAgent's conversation (%s). Start a new SubAgent with the full brief instead", rec.RunID, rec.Engine, why)
	}
	if rec.Engine != providerClaude && rec.EngineSession == "" {
		return fmt.Errorf("SubAgent run %s left no conversation to resume", rec.RunID)
	}
	return nil
}

// subagentEngine is the engine the server's execution target names, else the parent's own.
func subagentEngine(exec AgentExecConfig, parent *ClaimedSession) string {
	return runtimeProvider(&ClaimedSession{Provider: exec.Provider, Agent: AgentExecConfig{Provider: parent.Provider}})
}

// readonlySubagentRefusesEdit reports whether job is a read-only SubAgent on an engine other than Claude and toolName
// one of the edit tools a read-only Claude child goes without (subagentReadonlyDisallowed), under any engine's
// spelling: such a request is refused, whatever the parent's mode or a rule says.
func readonlySubagentRefusesEdit(job *ClaimedSession, toolName string) bool {
	if job == nil || !job.readonlySubagent || job.readonlyParentMode == nil {
		return false
	}
	for _, edit := range subagentReadonlyDisallowed {
		if strings.EqualFold(toolName, edit) {
			return true
		}
	}
	return false
}

// readonlySubagentAnswer is how a read-only SubAgent on an engine other than Claude has a request answered: the way
// its parent's mode answers it, read now (docs/subagent-design.md §5.3). Auto and Bypass allow it, Don't Ask refuses
// it, and under any other mode decided is false: the engine files the card it files for its own session. Its edits
// are refused before this is asked (readonlySubagentRefusesEdit). Nothing here reads the command: a shell call that
// writes runs too under an Auto parent, so such a child is read-only by its engine's edit lock and its instructions
// alone (owner, 2026-11-20).
func readonlySubagentAnswer(job *ClaimedSession, toolName string) (allowed, decided bool) {
	if job == nil || !job.readonlySubagent || job.readonlyParentMode == nil || readonlySubagentRefusesEdit(job, toolName) {
		return false, false
	}
	switch job.readonlyParentMode() {
	case "auto", "bypassPermissions":
		return true, true
	case "dontAsk":
		return false, true
	}
	return false, false
}

// subagentChildJob is the claim a child engine is launched from: the parent's, in child mode, on the server's
// execution target, with the definition applied — the preamble and the definition's body as its appended system
// prompt, no delegate, and when it is read-only no edit tools on Claude, its engine's read-only setup elsewhere. engineSession is the conversation a
// resume continues (RuntimeSessionID, which every engine's open-or-resume reads), "" for a new one.
func subagentChildJob(parent *ClaimedSession, exec AgentExecConfig, def subagentDefinition, runID, provider, engineSession string) *ClaimedSession {
	child := *parent
	child.Provider = provider
	child.Agent = exec
	child.Agent.Provider = provider
	child.Agent.McpConfig = parent.Agent.McpConfig
	child.Agent.PromptSuggestions = false
	child.Agent.FastMode = false
	child.Agent.Env = map[string]string{}
	for k, v := range exec.Env {
		child.Agent.Env[k] = v
	}
	// Every engine's `orbit mcp` reads it: a SubAgent is neither offered nor served delegate (§0).
	child.Agent.Env[envSubagentRunID] = runID
	child.Agent.AppendSystemPrompt = subagentSystemPrompt(def)
	child.Agent.DisallowedTools = appendUnique(exec.DisallowedTools, def.DisallowedTools...)
	if provider == providerClaude {
		// No delegate: a SubAgent cannot hand work on (§5.1 step 3). Its `orbit mcp` offers none either; this keeps
		// Claude Code's own tool list without it too. Not on the other engines: Kimi and DSH refuse any denylist,
		// and their `orbit mcp` already leaves delegate out.
		child.Agent.DisallowedTools = appendUnique(child.Agent.DisallowedTools, delegateEngineToolName)
	}
	if def.Readonly {
		child.readonlySubagent = true
		if provider == providerClaude {
			// A Claude child keeps the server's mode, the parent's: without its edit tools it cannot write through
			// them, and plan mode would ask about every Bash call, however the parent runs (§5.3).
			child.Agent.DisallowedTools = appendUnique(child.Agent.DisallowedTools, subagentReadonlyDisallowed...)
		} else {
			// No other engine takes a denylist of edit tools, so each keeps its own read-only setup — plan mode here,
			// or what its launcher sets instead (Codex's and DSH's read-only sandboxes, OpenCode's edit denial,
			// Antigravity's approval hook) — and what the child asks is answered by the parent's mode, read when it
			// is asked (readonlySubagentAnswer; owner, 2026-11-20 and 2026-11-23).
			// Not in a run its schedule's condition started, on an engine that holds one (condition_run.go): there it
			// keeps the server's Default, where every command it runs reaches the approval door, and its edits are
			// refused all the same (readonlySubagentRefusesEdit). Antigravity's Plan is agy's own, with no Orbit hook.
			if !conditionRunHoldsChild(exec, provider) {
				child.Agent.PermissionMode = "plan"
			}
			parentLive, parentMode := parent.liveMode, parent.Agent.PermissionMode
			child.readonlyParentMode = func() string {
				if parentLive != nil {
					if mode := parentLive.current(); mode != "" {
						return mode
					}
				}
				return parentMode
			}
		}
	}
	child.RuntimeSessionID = engineSession
	// The session's own business, which a child has no part in: naming it, and its live mode (the server's
	// answer is the child's mode).
	child.Naming = nil
	child.liveMode = nil
	return &child
}

// subagentChildResult is a child turn's end as an ExecResult.
func subagentChildResult(status, result, errText string, costUsd float64, usage *TokenUsage) ExecResult {
	if status == "" {
		status = stSucceeded
	}
	res := ExecResult{Status: status, Result: strings.TrimSpace(result), CostUsd: costUsd, Usage: usage, NumTurns: 1}
	if status != stSucceeded {
		res.ErrorMsg = strings.TrimSpace(errText)
		res.Subtype = status
		if res.Result == "" {
			res.Result = res.ErrorMsg
		}
	}
	return res
}

// ── Approvals of a child engine ──────────────────────────────────────────────────────────────────────────

type subagentApprovalKey struct{}

// withSubagentApprovals marks ctx as a SubAgent's: an approval card a runner-side bridge files under it (Codex, Kimi,
// Cursor, DSH, Antigravity ask through Transport.createApproval with the child's context) names the run, and its
// call's id carries the run id as a prefix, as the parent's transcript writes it (rewriteSubagentEvent) — the same
// card approvalBodyOfPrompt files for a Claude child.
func withSubagentApprovals(ctx context.Context, runID string) context.Context {
	return context.WithValue(ctx, subagentApprovalKey{}, runID)
}

// subagentApprovalBody is body as a SubAgent files it, when ctx is one's; body otherwise.
func subagentApprovalBody(ctx context.Context, body interface{}) interface{} {
	if ctx == nil {
		return body
	}
	runID, _ := ctx.Value(subagentApprovalKey{}).(string)
	m, ok := body.(map[string]interface{})
	if runID == "" || !ok {
		return body
	}
	out := make(map[string]interface{}, len(m)+1)
	for k, v := range m {
		out[k] = v
	}
	if id := asString(m["toolUseId"]); id != "" && !strings.HasPrefix(id, runID+":") {
		out["toolUseId"] = subagentToolID(runID, id)
	}
	out["subagentRunId"] = runID
	return out
}

// ── The delegate call's id, for engines that do not send it ─────────────────────────────────────────────

// delegateCallWait is how long a delegate call with no id waits for its engine's tool_use to reach the stream: an
// engine announces the call as it makes it, so the two cross on their way to the runner.
var delegateCallWait = 3 * time.Second

// delegateCall is a delegate tool call one session's engine announced.
type delegateCall struct {
	// tool is the Orbit tool the call is: delegate, or workflow (subagent_workflow.go).
	tool                    string
	id, prompt, description string
	taken                   bool
}

// delegateCallLog is each session's delegate calls as its engine announced them in the session's event stream.
// Claude Code tells `orbit mcp` which call a tools/call is (_meta "claudecode/toolUseId"); Codex and the ACP
// engines do not, so the runner, which sees every event the session emits, takes the id from the call's tool_use:
// the one whose prompt is the call's, else the oldest one not yet taken.
type delegateCallLog struct {
	mu       sync.Mutex
	changed  chan struct{}
	sessions map[string][]*delegateCall
}

var delegateCalls = &delegateCallLog{changed: make(chan struct{}), sessions: map[string][]*delegateCall{}}

// delegateCallLogCap bounds what one session keeps: the most recent calls.
const delegateCallLogCap = 32

// isDelegateToolName reports whether an engine's name for a tool is Orbit's delegate: mcp__orbit__delegate
// (Claude Code, Cursor, DSH, Antigravity, OpenCode), orbit__delegate (Codex), or a bare one.
func isDelegateToolName(name string) bool {
	n := strings.ToLower(strings.TrimSpace(name))
	return n == delegateToolName || n == delegateEngineToolName || n == "orbit__delegate" || n == "orbit_delegate" ||
		strings.HasSuffix(n, "orbit__delegate") || strings.HasSuffix(n, "orbit.delegate") || strings.HasSuffix(n, "orbit/delegate")
}

// note reads one event the session emitted.
func (l *delegateCallLog) note(sessionID, eventType string, payload map[string]interface{}) {
	// A workflow's own agent() calls are drawn as delegate calls, and are no engine's: skipped by their workflowRunId.
	if eventType != evToolUse || asString(payload["subagentRunId"]) != "" || asString(payload["workflowRunId"]) != "" {
		return
	}
	tool := ""
	switch name := asString(payload["name"]); {
	case isDelegateToolName(name):
		tool = delegateToolName
	case isWorkflowToolName(name):
		tool = workflowToolName
	default:
		return
	}
	id := asString(payload["id"])
	if id == "" {
		return
	}
	input, _ := payload["input"].(map[string]interface{})
	if input == nil {
		// An input as JSON text (an MCP call's arguments, as some engines carry them).
		if raw := asString(payload["input"]); raw != "" {
			_ = json.Unmarshal([]byte(raw), &input)
		}
	}
	key := decodeSessionID(sessionID)
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, c := range l.sessions[key] {
		if c.id == id {
			return
		}
	}
	calls := append(l.sessions[key], &delegateCall{tool: tool, id: id, prompt: asString(input["prompt"]), description: asString(input["description"])})
	if len(calls) > delegateCallLogCap {
		calls = calls[len(calls)-delegateCallLogCap:]
	}
	l.sessions[key] = calls
	close(l.changed)
	l.changed = make(chan struct{})
}

// claim marks a call as taken by the id its engine sent.
func (l *delegateCallLog) claim(sessionID, id string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, c := range l.sessions[decodeSessionID(sessionID)] {
		if c.id == id {
			c.taken = true
		}
	}
}

// announcedFieldMatches reports whether a value an engine announced in its tool_use event matches the full
// argument the MCP server received. Engines that stream a display subset truncate long parameters with "…"
// or "..." (Antigravity truncates at 512 chars + "…").
func announcedFieldMatches(announced, actual string) bool {
	if announced == "" || actual == "" {
		return false
	}
	if announced == actual {
		return true
	}
	for _, ellipsis := range []string{"…", "..."} {
		if prefix, ok := strings.CutSuffix(announced, ellipsis); ok && prefix != "" && strings.HasPrefix(actual, prefix) {
			return true
		}
	}
	return false
}

// take is the id of the call of tool (delegate or workflow) with this prompt, waiting up to wait for it to be
// announced; "" when none was. A workflow call has no prompt: its description picks it.
func (l *delegateCallLog) take(sessionID, tool, prompt, description string, wait time.Duration) string {
	key := decodeSessionID(sessionID)
	deadline := time.Now().Add(wait)
	for {
		l.mu.Lock()
		var exact, truncated, byDesc, oldest *delegateCall
		for _, c := range l.sessions[key] {
			if c.taken || c.tool != tool {
				continue
			}
			if oldest == nil {
				oldest = c
			}
			descOK := description == "" || c.description == "" || announcedFieldMatches(c.description, description)
			if c.prompt != "" {
				if c.prompt == prompt && descOK {
					if exact == nil {
						exact = c
					}
				} else if announcedFieldMatches(c.prompt, prompt) && descOK {
					if truncated == nil {
						truncated = c
					}
				}
			} else if description != "" && announcedFieldMatches(c.description, description) {
				if byDesc == nil {
					byDesc = c
				}
			}
		}
		var match *delegateCall
		switch {
		case exact != nil:
			match = exact
		case truncated != nil:
			match = truncated
		case byDesc != nil:
			match = byDesc
		case oldest != nil && oldest.prompt == "" && (description == "" || oldest.description == "" || announcedFieldMatches(oldest.description, description)):
			// A call announced without its input (or a workflow with no description to match): the oldest open one.
			match = oldest
		}
		if match != nil {
			match.taken = true
			l.mu.Unlock()
			return match.id
		}
		changed := l.changed
		l.mu.Unlock()
		left := time.Until(deadline)
		if left <= 0 {
			return ""
		}
		select {
		case <-changed:
		case <-time.After(left):
		}
	}
}

// forget drops a session's calls when it ends.
func (l *delegateCallLog) forget(sessionID string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.sessions, decodeSessionID(sessionID))
}
