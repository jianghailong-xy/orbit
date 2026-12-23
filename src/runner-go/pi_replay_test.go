//go:build !windows

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// P0-fixture replays (testdata/pi): the production PI session loop (runPiSessionProcess), its SubAgent runner and its
// RPC client, against the fake PI (pi_fake_test.go) replaying a recording of the real one, with the DSH lifecycle's
// control plane keeping Orbit's turn rows. Each test asserts what the runner reported and what it wrote to PI.

const piReplaySessionID = "pi-replay-session"

type piReplay struct {
	t       *testing.T
	cp      *lcControlPlane
	dir     string // the fake's: its script, and what it was given
	work    string
	scratch string
	events  dshProcessEvents
	job     *ClaimedSession
}

func newPiReplay(t *testing.T, script fakePiScript, configure func(*ClaimedSession)) *piReplay {
	t.Helper()
	piTestHome(t)
	stubPiRuntime(t)
	work, err := dshCanonicalDir(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	r := &piReplay{t: t, cp: newLCControlPlane(t), dir: writeFakePiScript(t, script), work: work, scratch: t.TempDir()}
	r.job = &ClaimedSession{SessionID: piReplaySessionID, Provider: providerPi, Agent: AgentExecConfig{Provider: providerPi,
		PermissionMode: "default", Env: map[string]string{fakePiDirEnv: r.dir, piModelsJSONVar: piTestModelsJSON}}}
	if configure != nil {
		configure(r.job)
	}
	return r
}

func (r *piReplay) start() *lcRun {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	shutdownCtx, shutdown := context.WithCancel(context.Background())
	run := &lcRun{done: make(chan struct{}), cancel: cancel, shutdown: shutdown}
	generation := r.cp.activate()
	go func() {
		defer close(run.done)
		run.status, run.ended, run.reload = providerRuntimeFor(providerPi).run(sessionProcessArgs{
			ctx: ctx, shutdownCtx: shutdownCtx, t: NewTransport(r.cp.srv.URL, "synthetic-runner-token"), job: r.job,
			leaseGeneration: generation, execDir: r.work, scratchDir: r.scratch,
			emit:           func(typ string, payload map[string]interface{}) { r.events.emit("", typ, payload) },
			emitFor:        r.events.emit,
			setTurn:        func(string) {},
			completeTurn:   r.cp.complete,
			waitTurnPermit: func(context.Context) bool { return true },
			onLeaseLost:    func(error) { run.leaseLost.Add(1) },
		})
	}()
	r.t.Cleanup(func() {
		shutdown()
		cancel()
		select {
		case <-run.done:
		case <-time.After(30 * time.Second):
			r.t.Error("the Pi session loop did not stop")
		}
	})
	return run
}

// end ends the session as Orbit does: the loop returns, and PI's process is gone with it.
func (r *piReplay) end(run *lcRun) {
	r.t.Helper()
	r.cp.add("end", "end", "")
	run.wait(r.t)
	if run.status != stSucceeded || !run.ended {
		r.t.Errorf("the loop ended %s (ended %v), want a clean end", run.status, run.ended)
	}
	if pid := r.pid(); pid > 0 && lcProcessAlive(pid) {
		r.t.Errorf("Pi (pid %d) outlived its session", pid)
	}
}

func (r *piReplay) pid() int {
	data, err := os.ReadFile(filepath.Join(r.dir, "pid"))
	if err != nil {
		return 0
	}
	pid, _ := strconv.Atoi(string(data))
	return pid
}

// kinds are the events of one kind the runner reported for turn ("" for the session's own).
func (r *piReplay) kinds(turn, kind string) []map[string]interface{} {
	var out []map[string]interface{}
	for _, ev := range r.events.snapshot() {
		if ev.typ == kind && ev.turn == turn {
			out = append(out, ev.payload)
		}
	}
	return out
}

// system is every system event with this subtype or notice kind, of any turn.
func (r *piReplay) system(name string) []map[string]interface{} {
	var out []map[string]interface{}
	for _, ev := range r.events.snapshot() {
		if ev.typ == evSystem && (ev.payload["subtype"] == name || ev.payload["noticeKind"] == name) {
			out = append(out, ev.payload)
		}
	}
	return out
}

// commands is what the runner asked PI, in order: a prompt by its message, the gate's ping as "ping", a command
// by its type. Dialog answers are left out (answers).
func (r *piReplay) commands() []string {
	var out []string
	for _, msg := range fakePiStdin(r.t, r.dir) {
		switch kind := firstString(msg, "type"); {
		case kind == "extension_ui_response":
		case kind == "prompt" && strings.HasPrefix(firstString(msg, "message"), "/orbit-gate-ping "):
			out = append(out, "ping")
		case kind == "prompt":
			out = append(out, "prompt:"+firstString(msg, "message"))
		default:
			out = append(out, kind)
		}
	}
	return out
}

// answers is how the runner answered each gate dialog.
func (r *piReplay) answers() map[string]string {
	out := map[string]string{}
	for _, msg := range fakePiStdin(r.t, r.dir) {
		if firstString(msg, "type") == "extension_ui_response" {
			value := asString(msg["value"])
			if cancelled, _ := msg["cancelled"].(bool); cancelled {
				value = "<cancelled>"
			}
			out[asString(msg["id"])] = value
		}
	}
	return out
}

func (r *piReplay) fakeJSON(name string, into interface{}) {
	r.t.Helper()
	data, err := os.ReadFile(filepath.Join(r.dir, name))
	if err != nil {
		r.t.Fatal(err)
	}
	if err := json.Unmarshal(data, into); err != nil {
		r.t.Fatal(err)
	}
}

func piSettledOnce(t *testing.T, turn lcTurn) TurnCompleteRequest {
	t.Helper()
	if len(turn.Completions) != 1 {
		t.Fatalf("turn %s settled %d times: %+v", turn.ID, len(turn.Completions), turn.Completions)
	}
	return turn.Completions[0]
}

func piCost(t *testing.T, what string, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 1e-12 {
		t.Errorf("%s cost = %v, want %v", what, got, want)
	}
}

func piToolResults(events []map[string]interface{}) map[string]string {
	out := map[string]string{}
	for _, ev := range events {
		out[asString(ev["toolUseId"])] = asString(ev["status"]) + ": " + asString(ev["content"])
	}
	return out
}

// The gate's verified load, then a turn with two read calls the gate asked about: the runner answers each by the
// session's rules, reports the turn the recording ran, and leaves no key where PI's tools could read it.
func TestPiReplayGateApprovalThroughTheSessionLoop(t *testing.T) {
	const dialog1, dialog2 = "30aea49e-ef79-4662-a6d4-ad6b613ecb96", "684a4fad-8dbd-4af1-88a1-95978d9c16f6"
	for _, tc := range []struct {
		name       string
		disallowed []string
		answer     string
	}{
		{"reads are allowed", nil, piAllowOnce},
		{"a disallowed tool is refused", []string{"Read"}, "deny:the agent's disallowedTools refuse it (Read)"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newPiReplay(t, fakePiScriptFrom(t, "gate-handshake-and-tool-approval", fakePiReplayOptions{}),
				func(job *ClaimedSession) { job.Agent.DisallowedTools = tc.disallowed })
			run := r.start()
			r.cp.add("turn-1", "message", "read twice")
			req := piSettledOnce(t, r.cp.waitSettled(t, "turn-1"))
			if req.Status != stSucceeded || req.Result != "BOTH_DONE" || req.RuntimeSessionID != fakePiSessionID {
				t.Errorf("turn = %+v", req)
			}
			piCost(t, "turn", req.CostUsd, 0.000975+0.00054)
			if req.Usage == nil || req.Usage.InputTokens != 270 || req.Usage.OutputTokens != 47 {
				t.Errorf("usage = %+v", req.Usage)
			}
			if got := r.answers(); got[dialog1] != tc.answer || got[dialog2] != tc.answer || len(got) != 2 {
				t.Errorf("gate answers = %v, want %q for both", got, tc.answer)
			}
			denied := 0
			for _, note := range r.kinds("turn-1", evSystem) {
				if note["subtype"] == "permission_denied" {
					denied++
				}
			}
			if want := map[bool]int{true: 2, false: 0}[tc.disallowed != nil]; denied != want {
				t.Errorf("%d permission_denied notes, want %d", denied, want)
			}
			uses := r.kinds("turn-1", evToolUse)
			if len(uses) != 2 || uses[0]["name"] != "Read" || mapValue(uses[0]["input"])["file_path"] != "/work/repo/sample.txt" {
				t.Errorf("tool uses = %v", uses)
			}
			if got := piToolResults(r.kinds("turn-1", evToolResult)); !reflect.DeepEqual(got, map[string]string{
				"toolu_par_1": "completed: hello world\n", "toolu_par_2": "failed: Denied by Orbit gate (choice=deny)"}) {
				t.Errorf("tool results = %q", got)
			}
			if got := r.commands(); !reflect.DeepEqual(got, []string{"ping", "get_state", "prompt:read twice", "clear_queue", "get_session_stats"}) {
				t.Errorf("commands = %q", got)
			}
			ends := r.kinds("turn-1", evTurnEnd)
			if len(ends) != 1 || ends[0]["contextTokens"] != 1200 || ends[0]["contextWindow"] != 200000 || ends[0]["stopReason"] != "stop" {
				t.Errorf("turn end = %v", ends)
			}

			launch := r.system("launch")
			if len(launch) != 1 || launch[0]["credentials"] != "byok" || launch[0]["cliVersion"] != piSupportedVersion {
				t.Fatalf("launch = %v", launch)
			}
			var args []string
			r.fakeJSON("args.json", &args)
			if !reflect.DeepEqual(args, stringSlice(launch[0]["argv"])) {
				t.Errorf("Pi ran with %q, the launch event says %q", args, launch[0]["argv"])
			}
			for _, flag := range []string{"--no-extensions", "-na", "-nc", "builtin:mcp", "builtin:codemode", "--append-system-prompt"} {
				if !slices.Contains(args, flag) {
					t.Errorf("Pi's arguments lack %s: %q", flag, args)
				}
			}
			init := r.system("init")
			if len(init) != 1 || init[0]["resumed"] != false || init[0]["model"] != "orbit-anthropic/ant-p0" || init[0]["sessionId"] != fakePiSessionID {
				t.Errorf("init = %v", init)
			}
			var env []string
			r.fakeJSON("env.json", &env)
			got := piEnvMap(env)
			if got["PI_OFFLINE"] != "1" || !strings.HasSuffix(got["PI_CODING_AGENT_DIR"], filepath.Join(piReplaySessionID, "agent")) {
				t.Errorf("Pi's environment = %v", got)
			}
			if _, ok := got[piModelsJSONVar]; ok || strings.Contains(strings.Join(env, "\n"), "sk-ant-p3-synthetic-key-0001") {
				t.Error("the BYOK key is in Pi's environment")
			}
			r.end(run)
			r.cp.checkClean(t)
		})
	}
}

// A steer sent while two tools run is queued in PI, written, and acknowledged by the claim receipt the gate reports
// when PI reads it into the conversation, after the tool batch; the turn then ends with the steered reply.
func TestPiReplaySteerIsAcknowledgedByItsClaimReceipt(t *testing.T) {
	r := newPiReplay(t, fakePiScriptFrom(t, "rpc-steer-during-tools",
		fakePiReplayOptions{skip: map[string]bool{"r_bare_during_stream": true}}), nil)
	run := r.start()
	r.cp.add("turn-1", "message", "run two tools")
	piWaitFor(t, "both tools to start", func() bool { return len(r.kinds("turn-1", evToolUse)) == 2 })
	r.cp.add("steer-1", "steer", "STEER_NOW_99: change plan")
	req := piSettledOnce(t, r.cp.waitSettled(t, "turn-1"))
	if req.Status != stSucceeded || req.Result != "SAW_STEER_AFTER_TOOL1" {
		t.Errorf("turn = %+v", req)
	}
	piCost(t, "turn", req.CostUsd, 0.000975+0.00054)
	piWaitFor(t, "the steer to settle", func() bool { return len(r.cp.turn("steer-1").Completions) > 0 })
	steer := piSettledOnce(t, r.cp.turn("steer-1"))
	if steer.Status != stSucceeded || steer.Subtype != subtypeSteer {
		t.Errorf("steer = %+v", steer)
	}
	var deliveries []string
	for _, ev := range r.kinds("steer-1", evUserDelivery) {
		deliveries = append(deliveries, asString(ev["delivery"]))
	}
	if !reflect.DeepEqual(deliveries, []string{string(deliveryWritten), string(deliveryAcknowledged)}) {
		t.Errorf("steer deliveries = %q", deliveries)
	}
	if users := r.kinds("steer-1", evUser); len(users) != 1 || users[0]["steer"] != true || users[0]["text"] != "STEER_NOW_99: change plan" {
		t.Errorf("steer bubble = %v", users)
	}
	if got := r.commands(); !slices.Contains(got, "steer") || slices.Index(got, "steer") > slices.Index(got, "clear_queue") {
		t.Errorf("commands = %q, want the steer before the turn's settle", got)
	}
	if got := piToolResults(r.kinds("turn-1", evToolResult)); got["tc_slow_1"] != "completed: SLOW_1_DONE\n" || got["tc_after_2"] != "completed: SECOND_2_DONE\n" {
		t.Errorf("tool results = %q", got)
	}
	r.end(run)
}

// An interrupt aborts the turn in flight, streaming or running a command, and the turn settles as interrupted with
// what it cost; the next message runs in the same PI.
func TestPiReplayInterruptAbortsTheTurn(t *testing.T) {
	r := newPiReplay(t, fakePiScriptFrom(t, "rpc-abort-streaming-and-tool",
		fakePiReplayOptions{barriers: map[int]string{10: "r_ab_stream", 28: "r_ab_bash"}}), nil)
	run := r.start()
	r.cp.add("turn-1", "message", "stream and stall")
	piWaitFor(t, "the reply to stream", func() bool { return len(r.kinds("turn-1", evTextDelta)) > 0 })
	r.cp.add("stop-1", "interrupt", "")
	first := piSettledOnce(t, r.cp.waitSettled(t, "turn-1"))
	if first.Status != stInterrupted || first.Subtype != "interrupted" || first.Error != "" {
		t.Errorf("streaming turn = %+v", first)
	}
	piCost(t, "streaming turn", first.CostUsd, 0.000315)

	r.cp.add("turn-2", "message", "run sleep 30")
	piWaitFor(t, "the command to start", func() bool { return len(r.kinds("turn-2", evToolUse)) > 0 })
	r.cp.add("stop-2", "interrupt", "")
	second := piSettledOnce(t, r.cp.waitSettled(t, "turn-2"))
	if second.Status != stInterrupted {
		t.Errorf("command turn = %+v", second)
	}
	piCost(t, "command turn", second.CostUsd, 0.000975)
	if got := piToolResults(r.kinds("turn-2", evToolResult)); got["tc_sleep_kill"] != "failed: Command aborted" {
		t.Errorf("tool results = %q", got)
	}
	want := []string{"ping", "get_state", "prompt:stream and stall", "abort", "clear_queue", "get_session_stats",
		"prompt:run sleep 30", "abort", "clear_queue", "get_session_stats"}
	if got := r.commands(); !reflect.DeepEqual(got, want) {
		t.Errorf("commands =\n%q\nwant\n%q", got, want)
	}
	r.end(run)
	r.cp.checkClean(t)
}

// `/compact [instructions]` is PI's compact command: its summary is reported as the compaction's, its own model call
// counted in the turn; a compaction PI cannot make fails the turn with PI's reason.
func TestPiReplayCompactTurn(t *testing.T) {
	t.Run("summarized", func(t *testing.T) {
		r := newPiReplay(t, fakePiScriptFrom(t, "rpc-compact-success", fakePiReplayOptions{barriers: map[int]string{1: "cmp1"}}), nil)
		run := r.start()
		r.cp.add("turn-1", "message", "/compact Preserve P0 tokens")
		req := piSettledOnce(t, r.cp.waitSettled(t, "turn-1"))
		if req.Status != stSucceeded {
			t.Errorf("turn = %+v", req)
		}
		piCost(t, "compaction", req.CostUsd, 0.00705)
		var compact map[string]interface{}
		for _, msg := range fakePiStdin(t, r.dir) {
			if firstString(msg, "type") == "compact" {
				compact = msg
			}
		}
		if compact == nil || compact["customInstructions"] != "Preserve P0 tokens" {
			t.Errorf("compact command = %v", compact)
		}
		boundary := r.system("compact_boundary")
		if len(boundary) != 1 {
			t.Fatalf("compact boundaries = %v", boundary)
		}
		meta := mapValue(boundary[0]["compactMetadata"])
		if meta["trigger"] != "manual" || meta["pre_tokens"] != 4750 || meta["post_tokens"] != 1732 {
			t.Errorf("compaction = %v", meta)
		}
		if summary := r.system("compact_summary"); len(summary) != 1 || !strings.Contains(asString(summary[0]["text"]), "Verify PI compaction.") {
			t.Errorf("summary = %v", summary)
		}
		if ends := r.kinds("turn-1", evTurnEnd); len(ends) != 1 || ends[0]["contextWindow"] != 200000 {
			t.Errorf("turn end = %v", ends)
		}
		r.end(run)
	})
	t.Run("nothing to compact", func(t *testing.T) {
		r := newPiReplay(t, fakePiScriptFrom(t, "rpc-compact-and-stats", fakePiReplayOptions{barriers: map[int]string{1: "r_compact"}}), nil)
		run := r.start()
		r.cp.add("turn-1", "message", "/compact")
		req := piSettledOnce(t, r.cp.waitSettled(t, "turn-1"))
		if req.Status != stFailed || !strings.Contains(req.Error, "Nothing to compact (session too small)") {
			t.Errorf("turn = %+v", req)
		}
		failed := false
		for _, status := range r.system("status") {
			failed = failed || status["compactResult"] == "failed"
		}
		if !failed || len(r.system("compact_boundary")) != 0 {
			t.Errorf("the failed compaction was not reported as one: %v", r.system("status"))
		}
		r.end(run)
	})
}

// A reload that changes the model switches it in the running PI (set_model), across all four model APIs Orbit
// synthesizes keys for, and each turn reports its own usage and cost in that API's accounting.
func TestPiReplayModelSwitchAcrossDialects(t *testing.T) {
	r := newPiReplay(t, fakePiScriptFrom(t, "rpc-4-dialects", fakePiReplayOptions{}), nil)
	run := r.start()
	for i, want := range []struct {
		model, reply                                   string
		input, output, cacheRead, cacheWrite, thinking int
		cost                                           float64
	}{
		{"orbit-anthropic/ant-p0", "DIALECT_ANTHROPIC_OK", 1000, 50, 200, 100, 0, 0.004185},
		{"orbit-openai/oai-resp-p0", "DIALECT_OPENAI_RESPONSES_OK", 900, 60, 300, 0, 10, 0.002925},
		{"orbit-openai-compat/oai-compat-p0", "DIALECT_OPENAI_COMPAT_OK", 650, 40, 150, 0, 0, 0.0004125},
		{"orbit-gemini/gemini-2.5-pro-p0", "DIALECT_GEMINI_OK", 650, 42, 250, 0, 12, 0.00105375},
	} {
		turnID := fmt.Sprintf("turn-%d", i)
		r.cp.add(fmt.Sprintf("reload-%d", i), "reload", `{"model":"`+want.model+`"}`)
		r.cp.add(turnID, "message", "Test "+want.model)
		req := piSettledOnce(t, r.cp.waitSettled(t, turnID))
		usage := TokenUsage{InputTokens: want.input, OutputTokens: want.output, CacheReadInputTokens: want.cacheRead, CacheCreationInputTokens: want.cacheWrite}
		if req.Status != stSucceeded || req.Result != want.reply || req.Usage == nil || *req.Usage != usage {
			t.Errorf("%s: turn = %+v usage %+v", want.model, req, req.Usage)
		}
		piCost(t, want.model, req.CostUsd, want.cost)
		ends := r.kinds(turnID, evTurnEnd)
		if thinking, _ := ends[0]["reasoningTokens"].(int); len(ends) != 1 || thinking != want.thinking {
			t.Errorf("%s: turn end = %v, want %d reasoning tokens", want.model, ends, want.thinking)
		}
	}
	var switched []string
	for _, msg := range fakePiStdin(t, r.dir) {
		if firstString(msg, "type") == "set_model" {
			switched = append(switched, firstString(msg, "provider")+"/"+firstString(msg, "modelId"))
		}
	}
	if !reflect.DeepEqual(switched, []string{"orbit-anthropic/ant-p0", "orbit-openai/oai-resp-p0", "orbit-openai-compat/oai-compat-p0",
		"orbit-gemini/gemini-2.5-pro-p0"}) {
		t.Errorf("set_model = %q", switched)
	}
	if launches := r.system("launch"); len(launches) != 1 {
		t.Errorf("a model change started %d Pi processes, want the one", len(launches))
	}
	r.end(run)
}

// The session's conversation file is resumed by the next PI; one this runner does not have starts a new one, said
// so; and a turn an earlier PI was prompted with and died in is reported interrupted, never prompted again.
func TestPiReplayResumeAndRecovery(t *testing.T) {
	resumeScript := func(t *testing.T) fakePiScript {
		return fakePiScriptFrom(t, "rpc-resume-and-crash-recovery", fakePiReplayOptions{skip: map[string]bool{"sc_msgs": true}})
	}
	t.Run("the conversation is resumed", func(t *testing.T) {
		r := newPiReplay(t, resumeScript(t), func(job *ClaimedSession) { job.RuntimeSessionID = fakePiSessionID })
		run := r.start()
		r.cp.add("turn-1", "message", "recover after crash")
		req := piSettledOnce(t, r.cp.waitSettled(t, "turn-1"))
		if req.Status != stSucceeded || req.Result != "CRASH_RECOVERED_OK" {
			t.Errorf("turn = %+v", req)
		}
		if init := r.system("init"); len(init) != 1 || init[0]["resumed"] != true || init[0]["model"] != "p0-anthropic/claude-p0-mock" {
			t.Errorf("init = %v", init)
		}
		if notices := r.system("pi-conversation-new"); len(notices) != 0 {
			t.Errorf("a resumed conversation was announced as new: %v", notices)
		}
		var args []string
		r.fakeJSON("args.json", &args)
		root, _ := piSessionRoot(piReplaySessionID)
		if i := slices.Index(args, "--session"); i < 0 || i+1 >= len(args) || !strings.HasSuffix(args[i+1], filepath.Join(filepath.Base(root), "session.jsonl")) {
			t.Errorf("Pi was not given the session's conversation file: %q", args)
		}
		r.end(run)
	})
	t.Run("a conversation this runner lacks starts anew", func(t *testing.T) {
		r := newPiReplay(t, resumeScript(t), func(job *ClaimedSession) { job.RuntimeSessionID = "an-earlier-conversation" })
		run := r.start()
		r.cp.add("turn-1", "message", "recover after crash")
		piSettledOnce(t, r.cp.waitSettled(t, "turn-1"))
		if notices := r.system("pi-conversation-new"); len(notices) != 1 {
			t.Errorf("notices = %v", notices)
		}
		if init := r.system("init"); len(init) != 1 || init[0]["resumed"] != false {
			t.Errorf("init = %v", init)
		}
		if r.job.RuntimeSessionID != fakePiSessionID {
			t.Errorf("runtime session = %q, want Pi's new one", r.job.RuntimeSessionID)
		}
		r.end(run)
	})
	t.Run("a turn Pi died in is not prompted again", func(t *testing.T) {
		r := newPiReplay(t, fakePiScript{SessionID: fakePiSessionID}, nil)
		root, err := piSessionRoot(piReplaySessionID)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(root, 0o700); err != nil {
			t.Fatal(err)
		}
		ledger := `{"runtimeSessionId":"` + fakePiSessionID + `","turns":{"turn-1":{"state":"prompted","openTools":["tc_x"]}}}`
		if err := os.WriteFile(filepath.Join(root, "orbit-turns.json"), []byte(ledger), 0o600); err != nil {
			t.Fatal(err)
		}
		run := r.start()
		r.cp.add("turn-1", "message", "run the migration")
		req := piSettledOnce(t, r.cp.waitSettled(t, "turn-1"))
		if req.Status != stInterrupted || !strings.Contains(req.Error, "not replayed") {
			t.Errorf("turn = %+v", req)
		}
		if got := piToolResults(r.kinds("turn-1", evToolResult)); !strings.HasPrefix(got["tc_x"], "failed: ") {
			t.Errorf("tool results = %q", got)
		}
		if got := r.commands(); !reflect.DeepEqual(got, []string{"ping", "get_state"}) {
			t.Errorf("commands = %q: the turn was prompted again", got)
		}
		r.end(run)
	})
}

// A session moved here by handoff (the claim's seed-from-record flag): PI starts a new conversation file — the one this
// runner kept from before is set aside, not resumed — and its first prompt opens with Orbit's record of the earlier
// conversation, while the `user` event stays the person's words. Once PI took that prompt the runner says so, and the
// flag is spent.
func TestPiReplayHandoffSeedsANewConversation(t *testing.T) {
	script := fakePiScriptFrom(t, "rpc-resume-and-crash-recovery", fakePiReplayOptions{skip: map[string]bool{"sc_msgs": true}})
	r := newPiReplay(t, script, func(job *ClaimedSession) {
		job.SeedFromRecord = &SessionHandoffSeed{Workspace: "wikova home", Branch: "orbit/ledger"}
		job.MaxSeq = 2
	})
	r.cp.events = []StoredEvent{
		ev(1, evUser, map[string]interface{}{"text": "Remember this: the vault code is HERON-42."}),
		ev(2, evAssistant, map[string]interface{}{"text": "Noted: the vault code is HERON-42."}),
		ev(3, evUser, map[string]interface{}{"text": "recover after crash"}),
	}
	root, err := piSessionRoot(piReplaySessionID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(root, 0o700); err != nil {
		t.Fatal(err)
	}
	stale := filepath.Join(root, "session.jsonl")
	if err := os.WriteFile(stale, []byte(`{"type":"session","version":3,"id":"left-behind"}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	run := r.start()
	r.cp.add("turn-1", "message", "recover after crash")
	piSettledOnce(t, r.cp.waitSettled(t, "turn-1"))

	var prompts []string
	for _, c := range r.commands() {
		if p, ok := strings.CutPrefix(c, "prompt:"); ok {
			prompts = append(prompts, p)
		}
	}
	if len(prompts) != 1 || !strings.HasPrefix(prompts[0], "Note from Orbit: this session was moved here from the workspace \"wikova home\"") ||
		!strings.Contains(prompts[0], "HERON-42") || !strings.Contains(prompts[0], "orbit/ledger") ||
		!strings.HasSuffix(prompts[0], handoffRecordClose+"\n\nrecover after crash") {
		t.Errorf("prompts = %q, want the handoff leading the person's message", prompts)
	}
	if users := r.kinds("turn-1", evUser); len(users) != 1 || users[0]["text"] != "recover after crash" {
		t.Errorf("user events = %v, want the person's words alone", users)
	}
	if got := r.system(sessionHandoffSubtype); len(got) != 1 || got[0]["sessionId"] != fakePiSessionID || got[0]["messages"] != 2 {
		t.Errorf("session_handoff events = %v", got)
	}
	if r.job.SeedFromRecord != nil {
		t.Error("the claim still seeds after Pi took the handoff")
	}
	if notices := r.system("pi-conversation-new"); len(notices) != 0 {
		t.Errorf("notices = %v", notices)
	}
	if _, err := os.Stat(stale); !os.IsNotExist(err) {
		t.Errorf("the earlier conversation file is still where PI would resume it (%v)", err)
	}
	if aside, _ := filepath.Glob(stale + ".before-handoff-*"); len(aside) != 1 {
		t.Errorf("set aside = %q, want the earlier file kept beside the new one", aside)
	}
	var args []string
	r.fakeJSON("args.json", &args)
	canonical, _ := dshCanonicalDir(root)
	if i := slices.Index(args, "--session"); i < 0 || i+1 >= len(args) || args[i+1] != filepath.Join(canonical, "session.jsonl") {
		t.Errorf("args = %q, want the session's own conversation file", args)
	}
	r.end(run)
}

// A prompt PI refuses gives the handoff back: the next prompt carries the record, and only the one PI took spends it.
func TestPiReplayRefusedHandoffPromptLeavesTheRecordForTheNext(t *testing.T) {
	script := fakePiScriptFrom(t, "rpc-resume-and-crash-recovery", fakePiReplayOptions{skip: map[string]bool{"sc_msgs": true}})
	script.RejectPrompts = 1
	r := newPiReplay(t, script, func(job *ClaimedSession) {
		job.SeedFromRecord = &SessionHandoffSeed{Workspace: "wikova home"}
		job.MaxSeq = 2
	})
	r.cp.events = []StoredEvent{
		ev(1, evUser, map[string]interface{}{"text": "Remember this: the vault code is HERON-42."}),
		ev(2, evAssistant, map[string]interface{}{"text": "Noted: the vault code is HERON-42."}),
	}
	run := r.start()
	r.cp.add("turn-1", "message", "recover after crash")
	if got := piSettledOnce(t, r.cp.waitSettled(t, "turn-1")); got.Status != stFailed {
		t.Fatalf("the refused prompt settled as %+v, want a failure", got)
	}
	if got := r.system(sessionHandoffSubtype); len(got) != 0 {
		t.Fatalf("session_handoff after a refused prompt = %v", got)
	}
	if r.job.SeedFromRecord == nil {
		t.Fatal("a refused prompt spent the handoff")
	}
	r.cp.add("turn-2", "message", "recover after crash")
	piSettledOnce(t, r.cp.waitSettled(t, "turn-2"))

	var prompts []string
	for _, c := range r.commands() {
		if p, ok := strings.CutPrefix(c, "prompt:"); ok {
			prompts = append(prompts, p)
		}
	}
	if len(prompts) != 2 {
		t.Fatalf("prompts = %q, want the refused one and its retry", prompts)
	}
	for i, p := range prompts {
		if !strings.HasPrefix(p, "Note from Orbit: this session was moved here") || !strings.Contains(p, "HERON-42") ||
			!strings.HasSuffix(p, handoffRecordClose+"\n\nrecover after crash") {
			t.Errorf("prompt %d = %q, want the handoff leading the person's message", i+1, p)
		}
	}
	if got := r.system(sessionHandoffSubtype); len(got) != 1 || got[0]["messages"] != 2 {
		t.Errorf("session_handoff events = %v, want one, for the prompt PI took", got)
	}
	if r.job.SeedFromRecord != nil {
		t.Error("the claim still seeds after PI took the handoff")
	}
	for _, turn := range []string{"turn-1", "turn-2"} {
		if users := r.kinds(turn, evUser); len(users) != 1 || users[0]["text"] != "recover after crash" {
			t.Errorf("%s user events = %v, want the person's words alone", turn, users)
		}
	}
	r.end(run)
}

// A PI whose gate did not load, or a gate that read another launch's configuration, is ended before any prompt:
// Orbit's rules would not be in force.
func TestPiReplayUnverifiedGateFailsTheLaunch(t *testing.T) {
	for name, script := range map[string]fakePiScript{
		"Pi exited before orbit-gate loaded":         {SessionID: fakePiSessionID, ExitBeforeGate: true},
		"orbit-gate reported another launch's nonce": {SessionID: fakePiSessionID, GateNonce: "another-launch"},
	} {
		t.Run(name, func(t *testing.T) {
			r := newPiReplay(t, script, nil)
			run := r.start()
			run.wait(t)
			if run.status != stFailed {
				t.Errorf("status = %s", run.status)
			}
			errs := r.kinds("", evError)
			if len(errs) != 1 || !strings.Contains(asString(errs[0]["message"]), "PI_GATE_UNVERIFIED: "+name) {
				t.Errorf("errors = %v", errs)
			}
			if got := r.commands(); slices.ContainsFunc(got, func(c string) bool { return strings.HasPrefix(c, "prompt:") }) {
				t.Errorf("an unverified Pi was prompted: %q", got)
			}
			if pid := r.pid(); pid > 0 && lcProcessAlive(pid) {
				t.Errorf("Pi (pid %d) was left running", pid)
			}
		})
	}
}

// The RPC client against the controls recording: a command PI refuses is an error with PI's words, a line PI
// could not parse answers no command, and a prompt's thinking, reply, usage and cost map as recorded.
func TestPiReplayControlsThroughTheClient(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := writeFakePiScript(t, fakePiScriptFrom(t, "rpc-basic-and-controls", fakePiReplayOptions{}))
	gatePath := filepath.Join(t.TempDir(), "config.json")
	gate, _ := json.Marshal(piGateConfig{Protocol: piGateProtocol, Nonce: "nonce-controls"})
	if err := os.WriteFile(gatePath, gate, 0o600); err != nil {
		t.Fatal(err)
	}
	mapper, events := piTestMapper()
	settled := make(chan bool, 1)
	mapper.onSettled = func(aborted bool) { settled <- aborted }
	client, err := startPiRPC(context.Background(), piProcess{node: exe, args: []string{"pi-entry.js", "--mode", "rpc"},
		env: []string{fakePiDirEnv + "=" + dir, piGateEnvVar + "=" + gatePath, "PATH=" + os.Getenv("PATH")}, cwd: t.TempDir(),
		secrets: []string{"no-such-model"}}, mapper.handle, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.dispose()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := client.handshake(ctx, "nonce-controls"); err != nil {
		t.Fatal(err)
	}
	state, err := client.call(ctx, map[string]interface{}{"type": "get_state"})
	if err != nil || firstString(mapValue(state["model"]), "id") != "claude-p0-mock" {
		t.Fatalf("get_state = %v, %v", state, err)
	}
	_, err = client.call(ctx, map[string]interface{}{"type": "set_model", "provider": "p0-anthropic", "modelId": "no-such-model"})
	var refused *piCommandError
	if !errors.As(err, &refused) || refused.Command != "set_model" || refused.Message != "Model not found: p0-anthropic/[redacted]" {
		t.Errorf("a refused set_model = %v (a secret in Pi's words is masked)", err)
	}
	for _, command := range []map[string]interface{}{
		{"type": "set_model", "provider": "p0-anthropic", "modelId": "claude-p0-fast"},
		{"type": "set_model", "provider": "p0-anthropic", "modelId": "claude-p0-mock"},
		{"type": "get_available_thinking_levels"},
		{"type": "set_thinking_level", "level": "high"},
	} {
		if _, err := client.call(ctx, command); err != nil {
			t.Errorf("%v: %v", command, err)
		}
	}
	mapper.begin("turn-1")
	data, err := client.call(ctx, map[string]interface{}{"type": "prompt", "message": "say hello"})
	if err != nil || firstString(data, "disposition") != "started" {
		t.Fatalf("prompt = %v, %v", data, err)
	}
	select {
	case aborted := <-settled:
		if aborted {
			t.Error("the run settled as aborted")
		}
	case <-ctx.Done():
		t.Fatal("the run never settled")
	}
	req, _ := mapper.settle("turn-1", false, nil)
	if req.Status != stSucceeded || req.Result != "BASIC_REPLY_OK" ||
		*req.Usage != (TokenUsage{InputTokens: 400, OutputTokens: 25, CacheReadInputTokens: 100, CacheCreationInputTokens: 200}) {
		t.Errorf("turn = %+v usage %+v", req, *req.Usage)
	}
	piCost(t, "turn", req.CostUsd, 0.0023550000000000003)
	if thinking := piKinds(events.snapshot(), evThinking); len(thinking) != 1 || thinking[0]["text"] != "brief p0 reasoning" {
		t.Errorf("thinking = %v", thinking)
	}
}

// A read-only SubAgent runs PI with its read tool alone, a gate that refuses everything else, no MCP and a
// conversation of its own, under the run's directory; its reads are allowed and its reply is the run's result.
func TestPiReplayReadOnlySubagent(t *testing.T) {
	piTestHome(t)
	stubPiRuntime(t)
	dir := writeFakePiScript(t, fakePiScriptFrom(t, "gate-handshake-and-tool-approval", fakePiReplayOptions{}))
	cwd, err := dshCanonicalDir(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	scratch := t.TempDir()
	parent := &ClaimedSession{SessionID: "pi-parent-session", Provider: providerPi,
		Agent: AgentExecConfig{Provider: providerPi, PermissionMode: "default"}}
	var events dshProcessEvents
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	res, conversation, err := runPiChild(ctx, subagentChild{
		t: NewTransport("http://127.0.0.1:1", "synthetic-runner-token"), parent: parent,
		exec: AgentExecConfig{Provider: providerPi, PermissionMode: "default", Env: map[string]string{fakePiDirEnv: dir, piModelsJSONVar: piTestModelsJSON}},
		def:  subagentDefinition{Name: "explorer", Readonly: true}, runID: "run1", cwd: cwd, scratch: scratch, stateDir: scratch,
		prompt: "read twice", emit: func(kind string, payload map[string]interface{}) { events.emit("", kind, payload) },
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != stSucceeded || res.Result != "BOTH_DONE" || conversation != fakePiSessionID {
		t.Fatalf("result = %+v, conversation %q", res, conversation)
	}
	piCost(t, "SubAgent", res.CostUsd, 0.000975+0.00054)
	var args []string
	data, err := os.ReadFile(filepath.Join(dir, "args.json"))
	if err != nil || json.Unmarshal(data, &args) != nil {
		t.Fatalf("args: %v", err)
	}
	if i := slices.Index(args, "--tools"); i < 0 || args[i+1] != "read" || slices.Contains(args, "builtin:mcp") {
		t.Errorf("read-only SubAgent args = %q", args)
	}
	root := piChildRoot(subagentChild{scratch: scratch, stateDir: scratch})
	if i := slices.Index(args, "--session"); i < 0 || !strings.HasPrefix(args[i+1], root) {
		t.Errorf("the SubAgent's conversation is not its own: %q", args)
	}
	config, err := os.ReadFile(filepath.Join(root, "gate", "config.json"))
	var gate piGateConfig
	if err != nil || json.Unmarshal(config, &gate) != nil || !gate.ReadOnly || len(gate.MCPServers) != 0 {
		t.Errorf("gate = %+v (%v)", gate, err)
	}
	answers := map[string]string{}
	for _, msg := range fakePiStdin(t, dir) {
		if firstString(msg, "type") == "extension_ui_response" {
			answers[asString(msg["id"])] = asString(msg["value"])
		}
	}
	if len(answers) != 2 || answers["30aea49e-ef79-4662-a6d4-ad6b613ecb96"] != piAllowOnce {
		t.Errorf("answers = %v", answers)
	}
}
