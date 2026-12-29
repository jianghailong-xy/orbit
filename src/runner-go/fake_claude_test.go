package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// A scripted stand-in for the `claude` CLI, so the stream-json protocol can be exercised
// without an account, a network or a real model. The fake is this very test binary
// re-executed through a tiny shim named `claude`: point PATH (or exec.Command) at
// fakeClaude.Dir and the code under test spawns it exactly as it spawns the real CLI.
//
// What it gives a test:
//   - every spawn's argv/cwd/pid recorded in spawns.jsonl (so "did it spawn twice?" is answerable)
//   - every stdin JSONL frame recorded in stdin.jsonl, in order, as received
//   - a script of frames to emit and frames to wait for, so timing is driven by the
//     protocol itself rather than by sleeps
//   - life after `result`: result is only a turn boundary, so the process keeps running
//     until stdin closes or the script says eof
const fakeClaudeDirEnv = "ORBIT_FAKE_CLAUDE_DIR"

// fakeExeDirFile is the file beside a fake <name>.exe on Windows that names its recordings, as the shim's variable
// does elsewhere (placeFakeExe).
func fakeExeDirFile(name string) string { return name + ".fake-dir" }

// fakeExeDir is the recordings directory of this binary running as the fake <name>.exe, "" when it is not that.
func fakeExeDir(name string) string {
	exe, err := os.Executable()
	if err != nil || !strings.EqualFold(filepath.Base(exe), name+".exe") {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(filepath.Dir(exe), fakeExeDirFile(name)))
	if err != nil {
		return ""
	}
	return string(data)
}

// placeFakeExe puts this test binary in binDir as <name>.exe, with rec in the file beside it (fakeExeDir): how a
// fake CLI runs on Windows, which runs no #! script as a program, and where a .cmd launcher would hand the arguments
// to cmd.exe to rewrite. TestMain dispatches on the name.
func placeFakeExe(t *testing.T, binDir, name, rec string) {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(binDir, name+".exe")
	if err := os.Link(self, exe); err != nil {
		data, readErr := os.ReadFile(self)
		if readErr != nil || os.WriteFile(exe, data, 0o755) != nil {
			t.Fatalf("could not put the fake %s.exe in place: %v", name, err)
		}
	}
	if err := os.WriteFile(filepath.Join(binDir, fakeExeDirFile(name)), []byte(rec), 0o644); err != nil {
		t.Fatal(err)
	}
}

// testOrbitMCPEnv makes this test binary serve as `orbit mcp` (TestMain), so a real engine that starts the
// orbit server a test's MCP config names gets the real one, with the real tool list.
const testOrbitMCPEnv = "ORBIT_TEST_AS_ORBIT_MCP"

// How long the fake waits on an `await` step, and how long the parent side waits for a
// frame or a recording, before giving up. Only ever hit when something is wedged: a
// bounded failure beats a ten-minute test timeout with no output.
const fakeClaudeTimeout = 10 * time.Second

// fakeClaudeWaitEnv, set to a duration, is how long the scripted CLI waits for its next stdin frame before it gives up,
// in place of fakeClaudeTimeout: a staging drill whose link is down for longer than that between two turns keeps its
// engine (/mnt/data/b8-drill).
const fakeClaudeWaitEnv = "ORBIT_FAKE_CLAUDE_WAIT"

// fakeClaudeWait is how long the scripted CLI waits for a frame.
func fakeClaudeWait() time.Duration {
	if d, err := time.ParseDuration(os.Getenv(fakeClaudeWaitEnv)); err == nil && d > 0 {
		return d
	}
	return fakeClaudeTimeout
}

// TestMain doubles as the fake CLI's entry point. The shim sets fakeClaudeDirEnv, so the
// dispatch happens before the testing flags are parsed — claude's own argv (`-p`,
// `--input-format`…) never reaches the test framework. fakeCodexDirEnv does the same for the
// fake `codex app-server` in codex_rate_limit_reset_read_test.go, fakeCodexResetProviderEnv for
// the programmable one in codex_rate_limit_reset_consume_test.go, and fakeKimiACPDirEnv for the
// scripted `kimi acp` in fake_kimi_acp_test.go.
func TestMain(m *testing.M) {
	// This binary as a session process's keeper, which the runner starts as /proc/self/exe
	// (session_scope_linux.go) — under test, this binary — ahead of the fakes the process may be.
	if len(os.Args) > 1 && os.Args[1] == sessionScopeCommand {
		os.Exit(runSessionScope(os.Args[2:]))
	}
	// This binary as a background job's keeper on Windows, which the runner starts as its own executable
	// (background_job_keeper_windows.go).
	if len(os.Args) > 1 && os.Args[1] == bgJobKeeperCommand {
		os.Exit(runBgJobKeeper(os.Args[2:]))
	}
	// This binary as the host of a sign-in's terminal on Windows, which the runner starts as its own executable
	// (pty_host_windows.go).
	if len(os.Args) > 1 && os.Args[1] == ptyHostCommand {
		os.Exit(runPTYHost(os.Args[2:]))
	}
	// This binary as the read-only credential helper every network git command names by the runner's own
	// executable (network_git.go), which under test is this one.
	if len(os.Args) > 1 && os.Args[1] == gitCredentialReadOnlyCommand {
		os.Exit(runGitCredentialReadOnly(os.Args[2:]))
	}
	// What the scripted Cursor CLI's commands leave running (fake_cursor_acp_test.go).
	if mode := os.Getenv(fakeCursorScopeProcessEnv); mode != "" {
		os.Exit(runFakeCursorScopeProcess(mode))
	}
	if dir := os.Getenv(fakeClaudeDirEnv); dir != "" {
		os.Exit(runFakeClaude(dir))
	}
	if dir := fakeExeDir("claude"); dir != "" {
		os.Exit(runFakeClaude(dir))
	}
	if dir := os.Getenv(fakeCodexDirEnv); dir != "" {
		os.Exit(runFakeCodexAppServer(dir))
	}
	if dir := os.Getenv(fakeCodexResetProviderEnv); dir != "" {
		os.Exit(runFakeCodexResetProvider(dir))
	}
	// The scripted `agy acp` (antigravity_acp_guard_test.go).
	if dir := os.Getenv(fakeAgyACPDirEnv); dir != "" {
		os.Exit(runFakeAgyACP(dir))
	}
	// The scripted `kimi acp` (fake_kimi_acp_test.go).
	if dir := os.Getenv(fakeKimiACPDirEnv); dir != "" {
		os.Exit(runFakeKimiACP(dir))
	}
	if dir := fakeExeDir("kimi"); dir != "" {
		os.Exit(runFakeKimiACP(dir))
	}
	// The recording git (wiki_plan_repo_cap_test.go).
	if dir := fakeExeDir("git"); dir != "" {
		os.Exit(runRecordingGit(dir))
	}
	// The scripted Cursor CLI, in the version directory of a fake release (cursor_install_test.go).
	if dir := os.Getenv(fakeCursorAgentEnv); dir != "" {
		os.Exit(runFakeCursorAgent(dir))
	}
	// A Cursor CLI `agent acp` replaying a P0 recording (fake_cursor_acp_test.go).
	if dir := os.Getenv(fakeCursorACPDirEnv); dir != "" {
		os.Exit(runFakeCursorACP(dir))
	}
	// A `pi --mode rpc` replaying a P0 recording (pi_fake_test.go).
	if dir := os.Getenv(fakePiDirEnv); dir != "" {
		os.Exit(runFakePiReplay(dir))
	}
	// A Kimi Code process refreshing its token under Kimi's lock, beside the runner's own refresh
	// (kimi_refresh_lock_test.go).
	if os.Getenv(fakeKimiCLIEnv) != "" {
		os.Exit(runFakeKimiCLI())
	}
	// This binary as the real `orbit hook …`, when a real agy runs an Antigravity session's approval
	// gate (antigravity_approval_contract_test.go): the hooks name the runner's own executable, which
	// under test is this one. Ahead of the MCP stand-in, whose variable the hooks inherit through agy.
	if len(os.Args) > 1 && os.Args[1] == "hook" {
		cmdHook(os.Args[2:])
		os.Exit(0)
	}
	// This binary as the real `orbit mcp`, when a real engine starts it from the MCP config a test hands it
	// (testOrbitMCPEnv) — rather than the whole suite again.
	if os.Getenv(testOrbitMCPEnv) != "" {
		cmdMcp()
		os.Exit(0)
	}
	// This binary as the `orbit` CLI itself, when a shell turn runs `orbit task …`, `orbit token …` or
	// `orbit whoami` (runner_child_identity_test.go), or any command at all for an agent-contract eval's session
	// (evalCLIEnv, agent_eval_session_test.go). `go test` never starts it with a subcommand.
	if len(os.Args) > 1 && (os.Args[1] == "task" || os.Args[1] == "token" || os.Args[1] == "whoami" || evalCLIDispatch(os.Args[1])) {
		main()
		os.Exit(0)
	}
	leaveHost := standOffTheHost()
	clearCallingSession()
	// The suite's many create fixtures predate D3 and say nothing of autoRunWhenReady; the processes above, which the
	// eval's engines run as `orbit`, keep the refusal, and task_create_autorun_test.go turns it on where it is the subject.
	autoRunDeclarationRequired = false
	// A spawn under test would record its temp folder as trusted in the real ~/.claude.json or in the account
	// CLAUDE_CONFIG_DIR names (claude_workspace_trust.go); claude_workspace_trust_test.go tests it on files of its own.
	recordClaudeWorkspaceTrust = func([]string, string) error { return nil }
	// Every mount reads a fixed, roomy file system instead of TMPDIR's, whose free space would put the
	// mount tests under the free-space floor (mountfs/bounds.go) on a small or busy host
	// (sandbox_mount_space_test.go).
	mountSpace = fixedMountSpace
	// The PATH the runner service runs with (resolveRunnerEnv): the engine installers' own
	// directories, which a bare shell need not have. The probes of a real engine run in parallel,
	// and a parallel test may not set PATH itself.
	_ = os.Setenv("PATH", runnerEnginePath(userHome(), os.Getenv("PATH")))
	// The temp area by the path the runner sees from inside it: macOS's /tmp and /var/folders are links
	// into /private, which a launched engine's cwd reports and dsh's launch canonicalizes to.
	if tmp, err := filepath.EvalSymlinks(os.TempDir()); err == nil {
		_ = os.Setenv("TMPDIR", tmp)
	}
	code := m.Run()
	leaveHost()
	os.Exit(code)
}

// suiteOrbitHome is the ORBIT_HOME a test that sets none of its own runs with, "" in a child a test re-executes.
var suiteOrbitHome string

// standOffTheHost keeps the suite off the machine it runs on: on a runner's host the ORBIT_HOME it inherits, or
// ~/.orbit without one, holds real sessions' checkouts, and the sweeps under test remove checkouts. It also has them
// read a process table of the suite's own processes (isolateProcessTable), not of every process on the machine. A
// child a test re-executes keeps the home its test gave it. The function returned removes what this made.
func standOffTheHost() func() {
	if os.Getenv(suiteSessionClearedEnv) != "" {
		return func() {}
	}
	dir, err := os.MkdirTemp("", "orbit-suite-")
	if err != nil {
		panic(err)
	}
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		dir = real // as TestMain names TMPDIR
	}
	suiteOrbitHome = filepath.Join(dir, "home")
	if err := os.Setenv("ORBIT_HOME", suiteOrbitHome); err != nil {
		panic(err)
	}
	if err := os.Mkdir(suiteOrbitHome, 0o700); err != nil {
		panic(err)
	}
	isolateProcessTable(filepath.Join(dir, "proc"))
	return func() { _ = os.RemoveAll(dir) }
}

// callingSessionEnv is the session context the runner exports into everything a session runs
// (spawnClaude, bgJobEnvPairs): which session, agent and task, what it may orchestrate, and the
// socket that hosts its background jobs. `go test` started from inside a session inherits all of
// it, and the code under test reads it: a CLI create there raises its approval card and waits for
// a human to answer it (askBeforeCreate), which against a stub control plane never happens. So is
// the mark of a process the runner started, which `go test` run as an acceptance command or from
// a `!` shell inherits too, and which passes over the login the CLI tests save.
var callingSessionEnv = []string{
	"ORBIT_SESSION_ID", "ORBIT_AGENT_ID", "ORBIT_TASK_ID", envSpawnDepth, envMCPOrchestration,
	envOrchestrationToken, envMCPPermissionPrompt, envWatches, envWiki, envWorkflows, envScheduleRun, envScheduledCheckOnly, envBgSocket,
	envBgToken, envBgJobID, envRunnerChild,
}

// suiteSessionClearedEnv marks a process tree the calling session was already cleared from. A test
// that re-executes this binary (project_cli_*_exit_linux_test.go) hands its child exactly the
// session context it means the child to have, and the child's own TestMain must leave that alone.
// Not ORBIT_-prefixed: those children drop every inherited ORBIT_ variable.
const suiteSessionClearedEnv = "GO_TEST_ORBIT_SESSION_CLEARED"

// clearCallingSession runs the suite the same inside a session as outside one. A test that needs
// a session sets its own.
func clearCallingSession() {
	if os.Getenv(suiteSessionClearedEnv) != "" {
		return
	}
	for _, key := range callingSessionEnv {
		_ = os.Unsetenv(key)
	}
	_ = os.Setenv(suiteSessionClearedEnv, "1")
}

// fakeStep is one instruction of a fake CLI script: emit a frame, or block until one
// arrives. Steps run in order; the process outlives the last one.
type fakeStep struct {
	// Emit: system_init | system_status | assistant | text_delta | thinking_delta | thinking |
	// tool_use | tool_result | result | prompt_suggestion | control_request | control_response |
	// replay_user | local_command_stdout | task_notification | stop_reading | eof (eof exits,
	// closing stdout).
	//
	// system_status is a bare system message, a progress ping the control plane stores nowhere
	// (subtype "status", or Subtype); text_delta one chunk of the reply as
	// --include-partial-messages streams it.
	//
	// task_notification is a background task's lifecycle report, which Claude sends as a
	// user-role message holding one bare string — the same shape as its local-command output.
	//
	// replay_user is what --replay-user-messages does: echo the user frame just awaited
	// back on stdout, verbatim, as the CLI does when it reads one off stdin.
	//
	// stop_reading stands in for a CLI busy inside a tool call: the process stays up and
	// keeps writing to stdout, but never takes another byte off stdin, so its pipe fills
	// and stays full. It must be the whole script's decision — it is read before the
	// reader starts — and a script that uses it has no `await` steps to run.
	Emit string `json:"emit,omitempty"`
	// Await: user | control_request | control_response, optionally narrowed by Subtype
	// (control_request) or RequestID (control_response); or release, which waits for the
	// test to call Release(Text) — a moment only the test can name, such as the engine
	// starting a turn of its own after its session has parked.
	Await     string                 `json:"await,omitempty"`
	Subtype   string                 `json:"subtype,omitempty"`
	Text      string                 `json:"text,omitempty"`
	ToolUseID string                 `json:"toolUseId,omitempty"`
	ToolName  string                 `json:"toolName,omitempty"`
	Input     map[string]interface{} `json:"input,omitempty"`
	// Version is the CLI version a system_init frame announces (`claude_code_version`).
	// Omitted leaves the key out entirely, which is a real shape too: it is what a runner
	// sees from a process that has emitted an init handshake with nothing in it to gate on.
	Version string `json:"version,omitempty"`
	// PermissionMode is the mode a system_init or system_status frame names (`permissionMode`): the mode
	// the CLI settled on, which need not be the one it was spawned with. Omitted leaves the key out.
	PermissionMode string `json:"permissionMode,omitempty"`
	// RequestID of a control_request to emit, or of the control_response to await. Empty
	// on an emitted control_response means "answer the last control_request awaited".
	RequestID string                 `json:"requestId,omitempty"`
	Request   map[string]interface{} `json:"request,omitempty"`
	Response  map[string]interface{} `json:"response,omitempty"`
	IsError   bool                   `json:"isError,omitempty"`
	// NumTurns is the `num_turns` a result frame reports. Omitted keeps the default of one turn,
	// which is what a scripted engine that got as far as answering did; 0 is the shape an engine
	// that never got going reports — a `--resume` of a conversation nothing holds is the incident's
	// own, and it is the counter the control plane reads to tell "the engine stopped" from "the
	// engine ran". A pointer because 0 is a value here and not an absence.
	NumTurns *int `json:"numTurns,omitempty"`
	// CostUsd and ModelUsage are a result frame's `total_cost_usd` and `modelUsage`: the running
	// totals of the process, as the real CLI reports them. Omitted leaves both keys out.
	CostUsd    *float64               `json:"costUsd,omitempty"`
	ModelUsage map[string]interface{} `json:"modelUsage,omitempty"`
}

type fakeSpawn struct {
	PID  int      `json:"pid"`
	Argv []string `json:"argv"`
	Cwd  string   `json:"cwd"`
	// Probe is fakeSpawnProbeEnv as this process saw it: which environment a spawn was given.
	Probe string `json:"probe,omitempty"`
}

// fakeSpawnProbeEnv is a variable a test puts in the session's env to read back, per spawn, which
// environment the engine was started with.
const fakeSpawnProbeEnv = "ORBIT_FAKE_SPAWN_PROBE"

// ---------------------------------------------------------------------------
// child side: the fake CLI itself
// ---------------------------------------------------------------------------

func runFakeClaude(dir string) int {
	argv := os.Args[1:]
	// A `--version` is not a spawn. The runner asks an engine it is about to use whether it can run
	// at all (engineRunnable), every session engine is spawned with a flag never bare, and
	// recording this would make "did the engine spawn twice?" answer yes for a machine that only
	// asked its name.
	if len(argv) == 1 && argv[0] == "--version" {
		_, _ = os.Stdout.WriteString("0.0.0 (Fake Claude)\n")
		return 0
	}
	cwd, _ := os.Getwd()
	appendJSONL(filepath.Join(dir, "spawns.jsonl"), fakeSpawn{PID: os.Getpid(), Argv: argv, Cwd: cwd, Probe: os.Getenv(fakeSpawnProbeEnv)})

	// A `--resume` is a continuation of a conversation this machine is supposed to hold, and the
	// real CLI refuses one it cannot find ("No conversation found with session ID") instead of
	// starting a fresh one. That refusal is a property of the flag, which a single script cannot
	// express, so a test that needs it writes script-resume.json beside script.json and gets that
	// script for a --resume spawn and the ordinary one for every other. Absent — which is every
	// other test — nothing changes.
	scriptName := "script.json"
	if argValue(argv, "--resume") != "" {
		if _, statErr := os.Stat(filepath.Join(dir, "script-resume.json")); statErr == nil {
			scriptName = "script-resume.json"
		}
	}
	var steps []fakeStep
	b, err := os.ReadFile(filepath.Join(dir, scriptName))
	if err == nil {
		err = json.Unmarshal(b, &steps)
	}
	if err != nil {
		io.WriteString(os.Stderr, "fake claude: bad script: "+err.Error()+"\n")
		return 2
	}

	// One channel per frame kind so a frame nobody is waiting for yet (an interrupt during
	// a turn, say) never blocks the reader.
	users := make(chan map[string]interface{}, 64)
	ctrlReqs := make(chan map[string]interface{}, 64)
	ctrlResps := make(chan map[string]interface{}, 64)
	closed := make(chan struct{})
	if !scriptStopsReading(steps) {
		go readFakeStdin(filepath.Join(dir, "stdin.jsonl"), users, ctrlReqs, ctrlResps, closed)
	}

	sessionID := argValue(argv, "--session-id")
	if sessionID == "" {
		sessionID = argValue(argv, "--resume")
	}
	lastReqID := ""
	// The user frame most recently read off stdin, kept so a replay_user step can echo the
	// real thing rather than a reconstruction — that is what --replay-user-messages emits.
	var lastUser map[string]interface{}
	for _, s := range steps {
		if s.Await != "" {
			var msg map[string]interface{}
			var ok bool
			switch s.Await {
			case "user":
				msg, ok = awaitFrame(users, closed, func(map[string]interface{}) bool { return true })
				if ok {
					lastUser = msg
				}
			case "control_request":
				msg, ok = awaitFrame(ctrlReqs, closed, func(m map[string]interface{}) bool {
					req, _ := m["request"].(map[string]interface{})
					return s.Subtype == "" || (req != nil && req["subtype"] == s.Subtype)
				})
				if ok {
					lastReqID, _ = msg["request_id"].(string)
				}
			case "control_response":
				msg, ok = awaitFrame(ctrlResps, closed, func(m map[string]interface{}) bool {
					resp, _ := m["response"].(map[string]interface{})
					return s.RequestID == "" || (resp != nil && resp["request_id"] == s.RequestID)
				})
			case "release":
				ok = awaitRelease(filepath.Join(dir, "release-"+s.Text), closed)
			default:
				io.WriteString(os.Stderr, "fake claude: unknown await "+s.Await+"\n")
				return 2
			}
			if !ok {
				return 0 // stdin closed or timed out: nothing left to answer
			}
			continue
		}
		if s.Emit == "eof" {
			return 0
		}
		if s.Emit == "stop_reading" {
			continue // stdin is simply never read; see scriptStopsReading
		}
		if s.Emit == "replay_user" {
			if lastUser == nil {
				io.WriteString(os.Stderr, "fake claude: replay_user with no user frame read\n")
				return 2
			}
			if _, err := io.WriteString(os.Stdout, marshalFrame(lastUser)); err != nil {
				return 1
			}
			continue
		}
		frame, err := fakeFrame(s, sessionID, lastReqID, argValue(argv, "--model"))
		if err != nil {
			io.WriteString(os.Stderr, "fake claude: "+err.Error()+"\n")
			return 2
		}
		if _, err := io.WriteString(os.Stdout, frame); err != nil {
			return 1
		}
	}
	// `result` is a turn boundary, not the end of the process: stay up for the next turn
	// until the driver closes stdin.
	<-closed
	return 0
}

func scriptStopsReading(steps []fakeStep) bool {
	for _, s := range steps {
		if s.Emit == "stop_reading" {
			return true
		}
	}
	return false
}

// readFakeStdin records every frame verbatim, in arrival order, then routes it by type.
func readFakeStdin(recordPath string, users, ctrlReqs, ctrlResps chan<- map[string]interface{}, closed chan<- struct{}) {
	defer close(closed)
	rec, err := os.OpenFile(recordPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return
	}
	defer rec.Close()
	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 0, 64*1024), 8*1024*1024) // image blocks are large
	for sc.Scan() {
		line := sc.Text()
		if strings.TrimSpace(line) == "" {
			continue
		}
		rec.WriteString(line + "\n") // unbuffered: the parent may be polling this file
		var msg map[string]interface{}
		if json.Unmarshal([]byte(line), &msg) != nil {
			continue
		}
		switch msg["type"] {
		case frameUser:
			users <- msg
		case frameControlRequest:
			ctrlReqs <- msg
		case frameControlResponse:
			ctrlResps <- msg
		}
	}
}

func awaitFrame(ch <-chan map[string]interface{}, closed <-chan struct{}, match func(map[string]interface{}) bool) (map[string]interface{}, bool) {
	deadline := time.After(fakeClaudeWait())
	for {
		select {
		case msg := <-ch:
			if match(msg) {
				return msg, true
			}
		case <-closed:
			// Drain what already arrived before stdin ended, then give up.
			for {
				select {
				case msg := <-ch:
					if match(msg) {
						return msg, true
					}
				default:
					return nil, false
				}
			}
		case <-deadline:
			io.WriteString(os.Stderr, "fake claude: timed out waiting for a frame\n")
			return nil, false
		}
	}
}

// awaitRelease blocks until the test creates path (fakeClaude.Release), stdin closes, or
// fakeClaudeTimeout passes.
func awaitRelease(path string, closed <-chan struct{}) bool {
	deadline := time.After(fakeClaudeWait())
	for {
		if _, err := os.Stat(path); err == nil {
			return true
		}
		select {
		case <-closed:
			return false
		case <-deadline:
			io.WriteString(os.Stderr, "fake claude: timed out waiting for "+filepath.Base(path)+"\n")
			return false
		case <-time.After(5 * time.Millisecond):
		}
	}
}

// fakeFrame renders the CLI-side wire shape for one emit step. Written from literals
// rather than through claude_protocol.go so the two sides of the contract stay
// independent: a test that passes proves agreement, not shared code.
func fakeFrame(s fakeStep, sessionID, lastReqID, model string) (string, error) {
	switch s.Emit {
	case "system_init":
		init := map[string]interface{}{
			"type": "system", "subtype": "init", "session_id": sessionID,
			"model": model, "slash_commands": []interface{}{}, "skills": []interface{}{},
		}
		if s.Version != "" {
			init["claude_code_version"] = s.Version
		}
		if s.PermissionMode != "" {
			init["permissionMode"] = s.PermissionMode
		}
		return marshalFrame(init), nil
	case "system_status":
		subtype := s.Subtype
		if subtype == "" {
			subtype = "status"
		}
		status := map[string]interface{}{"type": "system", "subtype": subtype, "session_id": sessionID, "model": model}
		if s.PermissionMode != "" {
			status["permissionMode"] = s.PermissionMode
		}
		return marshalFrame(status), nil
	case "assistant":
		return assistantFrame(sessionID, map[string]interface{}{"type": "text", "text": s.Text}), nil
	case "text_delta":
		return marshalFrame(map[string]interface{}{
			"type": "stream_event", "session_id": sessionID, "parent_tool_use_id": nil,
			"event": map[string]interface{}{
				"type": "content_block_delta", "index": 0,
				"delta": map[string]interface{}{"type": "text_delta", "text": s.Text},
			},
		}), nil
	case "thinking_delta":
		// One chunk of reasoning as --include-partial-messages streams it.
		return marshalFrame(map[string]interface{}{
			"type": "stream_event", "session_id": sessionID, "parent_tool_use_id": nil,
			"event": map[string]interface{}{
				"type": "content_block_delta", "index": 0,
				"delta": map[string]interface{}{"type": "thinking_delta", "thinking": s.Text},
			},
		}), nil
	case "thinking":
		// The block that closes it. Claude's own carries no text and a signature in its place.
		return assistantFrame(sessionID, map[string]interface{}{
			"type": "thinking", "thinking": s.Text, "signature": "EqQBCkYIBxgCKkA",
		}), nil
	case "tool_use":
		input := s.Input
		if input == nil {
			input = map[string]interface{}{}
		}
		return assistantFrame(sessionID, map[string]interface{}{
			"type": "tool_use", "id": s.ToolUseID, "name": s.ToolName, "input": input,
		}), nil
	case "local_command_stdout":
		// What the CLI writes after it services a set_model control_request: a user-role
		// message whose content is one bare string, not a list of blocks. Its own traffic,
		// not a turn anybody sent — and the shape is the point, so it is written out here
		// rather than assembled from anything the runner shares.
		return marshalFrame(map[string]interface{}{
			"type": "user", "session_id": sessionID, "parent_tool_use_id": nil,
			"message": map[string]interface{}{
				"role": "user", "content": "<local-command-stdout>" + s.Text + "</local-command-stdout>",
			},
		}), nil
	case "task_notification":
		// What the CLI writes when it hands a background task's lifecycle report to the model:
		// a user-role message whose content is the bare "<task-notification>…</task-notification>"
		// string. Written out here for the same reason as local_command_stdout above: the shape is
		// what the runner routes on, so the two sides of that contract stay independent.
		return marshalFrame(map[string]interface{}{
			"type": "user", "session_id": sessionID, "parent_tool_use_id": nil,
			"message": map[string]interface{}{"role": "user", "content": s.Text},
		}), nil
	case "tool_result":
		// Tool results come back as a user-role message, per the Anthropic message protocol.
		return marshalFrame(map[string]interface{}{
			"type": "user", "session_id": sessionID, "parent_tool_use_id": nil,
			"message": map[string]interface{}{"role": "user", "content": []interface{}{
				map[string]interface{}{
					"type": "tool_result", "tool_use_id": s.ToolUseID,
					"content": s.Text, "is_error": s.IsError,
				},
			}},
		}), nil
	case "result":
		subtype := s.Subtype
		if subtype == "" {
			subtype = "success"
		}
		numTurns := 1
		if s.NumTurns != nil {
			numTurns = *s.NumTurns
		}
		frame := map[string]interface{}{
			"type": "result", "subtype": subtype, "is_error": s.IsError,
			"num_turns": numTurns, "result": s.Text, "session_id": sessionID,
		}
		if s.CostUsd != nil {
			frame["total_cost_usd"] = *s.CostUsd
		}
		if s.ModelUsage != nil {
			frame["modelUsage"] = s.ModelUsage
		}
		return marshalFrame(frame), nil
	case "prompt_suggestion":
		// What --prompt-suggestions writes after a turn's result: the CLI's guess at the next
		// user message, in Text.
		return marshalFrame(map[string]interface{}{
			"type": "prompt_suggestion", "suggestion": s.Text,
			"uuid": "00000000-0000-4000-8000-000000000001", "session_id": sessionID,
		}), nil
	case "control_request":
		req := map[string]interface{}{"subtype": s.Subtype}
		for k, v := range s.Request {
			req[k] = v
		}
		return marshalFrame(map[string]interface{}{
			"type": "control_request", "request_id": s.RequestID, "request": req,
		}), nil
	case "control_response":
		id := s.RequestID
		if id == "" {
			id = lastReqID // answer whatever we last waited for
		}
		resp := map[string]interface{}{"subtype": "success", "request_id": id, "response": s.Response}
		if s.IsError {
			resp = map[string]interface{}{"subtype": "error", "request_id": id, "error": s.Text}
		}
		return marshalFrame(map[string]interface{}{"type": "control_response", "response": resp}), nil
	}
	return "", errors.New("unknown emit " + s.Emit)
}

func assistantFrame(sessionID string, block map[string]interface{}) string {
	return marshalFrame(map[string]interface{}{
		"type": "assistant", "session_id": sessionID, "parent_tool_use_id": nil,
		"message": map[string]interface{}{
			"role": "assistant", "content": []interface{}{block},
		},
	})
}

func argValue(argv []string, flag string) string {
	for i, a := range argv {
		if a == flag && i+1 < len(argv) {
			return argv[i+1]
		}
		if v, ok := strings.CutPrefix(a, flag+"="); ok {
			return v
		}
	}
	return ""
}

func appendJSONL(path string, v interface{}) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	b, _ := json.Marshal(v)
	f.Write(append(b, '\n'))
}

// ---------------------------------------------------------------------------
// parent side: the fixture a test holds
// ---------------------------------------------------------------------------

type fakeClaude struct {
	t   *testing.T
	Dir string // holds the `claude` shim; prepend to PATH to have it spawned as the CLI
	rec string // recordings + script
}

// newFakeClaude writes a `claude` shim running the given script.
func newFakeClaude(t *testing.T, steps ...fakeStep) *fakeClaude {
	t.Helper()
	base := t.TempDir()
	binDir, rec := filepath.Join(base, "bin"), filepath.Join(base, "rec")
	for _, d := range []string{binDir, rec} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	script, err := json.Marshal(steps)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rec, "script.json"), script, 0o644); err != nil {
		t.Fatal(err)
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// The env var is set by the shim, not exported into the test process, so no other
	// subprocess a test spawns can be turned into a fake CLI by accident.
	shim := "#!/bin/sh\n" + fakeClaudeDirEnv + "='" + rec + "' exec '" + self + "' \"$@\"\n"
	if err := os.WriteFile(filepath.Join(binDir, "claude"), []byte(shim), 0o755); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		placeFakeExe(t, binDir, "claude", rec)
	}
	return &fakeClaude{t: t, Dir: binDir, rec: rec}
}

func (f *fakeClaude) Path() string { return filepath.Join(f.Dir, "claude") }

// Spawns returns one record per exec of the fake, oldest first.
func (f *fakeClaude) Spawns() []fakeSpawn {
	f.t.Helper()
	var out []fakeSpawn
	for _, line := range f.readLines("spawns.jsonl") {
		var s fakeSpawn
		if err := json.Unmarshal([]byte(line), &s); err != nil {
			f.t.Fatalf("bad spawn record %q: %v", line, err)
		}
		out = append(out, s)
	}
	return out
}

// Stdin returns the frames written to the fake's stdin so far, in arrival order.
func (f *fakeClaude) Stdin() []map[string]interface{} {
	f.t.Helper()
	var out []map[string]interface{}
	for _, line := range f.readLines("stdin.jsonl") {
		var m map[string]interface{}
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			f.t.Fatalf("bad stdin record %q: %v", line, err)
		}
		out = append(out, m)
	}
	return out
}

// WaitStdin blocks until at least n frames have been recorded, then returns them. Bounded
// by fakeClaudeTimeout and returning the moment the count is reached, so a test never
// waits on a fixed duration.
func (f *fakeClaude) WaitStdin(n int) []map[string]interface{} {
	f.t.Helper()
	deadline := time.Now().Add(fakeClaudeTimeout)
	for {
		got := f.Stdin()
		if len(got) >= n {
			return got
		}
		if time.Now().After(deadline) {
			f.t.Fatalf("only %d stdin frame(s) recorded, want %d", len(got), n)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// Release lets the script past its `release` await of that name.
func (f *fakeClaude) Release(name string) {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.rec, "release-"+name), nil, 0o644); err != nil {
		f.t.Fatal(err)
	}
}

func (f *fakeClaude) readLines(name string) []string {
	b, err := os.ReadFile(filepath.Join(f.rec, name))
	if err != nil {
		return nil // not spawned yet, or nothing recorded
	}
	// Only lines whose newline is down. The fake appends a record in one write, but that is
	// not atomic to a reader polling alongside it: a record that crosses a page — a spawn's
	// argv carries the whole system prompt — can be read cut short. Whatever follows the last
	// newline is that record still arriving, left for the next poll.
	s := string(b)
	s = s[:strings.LastIndexByte(s, '\n')+1]
	var out []string
	for _, line := range strings.Split(s, "\n") {
		if strings.TrimSpace(line) != "" {
			out = append(out, line)
		}
	}
	return out
}

// fakeClaudeRun is a running fake, driven directly (no session loop in between).
type fakeClaudeRun struct {
	t      *testing.T
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	frames chan map[string]interface{}
}

func (f *fakeClaude) start(args ...string) *fakeClaudeRun {
	f.t.Helper()
	cmd := exec.Command(f.Path(), args...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		f.t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		f.t.Fatal(err)
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		f.t.Fatal(err)
	}
	r := &fakeClaudeRun{t: f.t, cmd: cmd, stdin: stdin, frames: make(chan map[string]interface{}, 64)}
	go func() {
		defer close(r.frames)
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
		for sc.Scan() {
			var m map[string]interface{}
			if json.Unmarshal(sc.Bytes(), &m) == nil {
				r.frames <- m
			}
		}
	}()
	f.t.Cleanup(func() {
		stdin.Close()
		cmd.Process.Kill()
		cmd.Wait()
	})
	return r
}

func (r *fakeClaudeRun) send(line string) {
	r.t.Helper()
	if _, err := io.WriteString(r.stdin, line); err != nil {
		r.t.Fatalf("write to fake claude: %v", err)
	}
}

// next returns the next frame the fake emitted; ok=false means its stdout hit EOF.
func (r *fakeClaudeRun) next() (map[string]interface{}, bool) {
	r.t.Helper()
	select {
	case m, ok := <-r.frames:
		return m, ok
	case <-time.After(fakeClaudeTimeout):
		r.t.Fatal("timed out waiting for a frame from the fake claude")
		return nil, false
	}
}

// nextOfType skips frames until one of the given type arrives (partial/streaming frames
// are not this fixture's business, but callers should not have to care about order noise).
func (r *fakeClaudeRun) nextOfType(frameType string) map[string]interface{} {
	r.t.Helper()
	for {
		m, ok := r.next()
		if !ok {
			r.t.Fatalf("stdout closed before a %q frame", frameType)
		}
		if m["type"] == frameType {
			return m
		}
	}
}

func (r *fakeClaudeRun) closeStdin() { r.stdin.Close() }

// waitExit asserts the process exits (i.e. stdin EOF is terminal) and returns its error.
func (r *fakeClaudeRun) waitExit() error {
	r.t.Helper()
	done := make(chan error, 1)
	go func() { done <- r.cmd.Wait() }()
	select {
	case err := <-done:
		return err
	case <-time.After(fakeClaudeTimeout):
		r.t.Fatal("fake claude did not exit after stdin closed")
		return nil
	}
}
