//go:build linux || darwin

package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// What the runner says of a failure whose cause it knows (failure_code.go), read off what it sends. The codes and the
// wire fields are spelled out here, as the control plane reads them.

// badInterpreter is an engine whose process cannot be started.
func badInterpreter(t *testing.T, path string) string {
	t.Helper()
	if err := os.WriteFile(path, []byte("#!/no/such/interpreter\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

// acpAnswering is an ACP engine that answers every request with result.
func acpAnswering(t *testing.T, name, result string) string {
	t.Helper()
	return writeFakeBin(t, t.TempDir(), name, `while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\("[^"]*"\|[0-9]*\).*/\1/p')
  [ -n "$id" ] && printf '{"jsonrpc":"2.0","id":%s,"result":`+result+`}\n' "$id"
done`)
}

func putTestFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

// failedStart runs p's engine, which has to fail to start, and answers the one error it said.
func failedStart(t *testing.T, run func(sessionProcessArgs) (string, bool, bool), p sessionProcessArgs) map[string]interface{} {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var mu sync.Mutex
	var said []map[string]interface{}
	p.ctx, p.shutdownCtx, p.t = ctx, context.Background(), NewTransport("http://127.0.0.1:1", "runner-token")
	p.emit = func(typ string, payload map[string]interface{}) {
		if typ == evError {
			mu.Lock()
			said = append(said, payload)
			mu.Unlock()
		}
	}
	p.emitFor = func(string, string, map[string]interface{}) {}
	p.setTurn = func(string) {}
	p.completeTurn = func(req TurnCompleteRequest, _ ...context.Context) error {
		t.Errorf("a turn was completed: %+v", req)
		return nil
	}
	p.waitTurnPermit = func(context.Context) bool { return true }
	p.onLeaseLost = func(error) {}
	status, ended, _ := run(p)
	mu.Lock()
	defer mu.Unlock()
	if status != stFailed || !ended || len(said) != 1 {
		t.Fatalf("ended %v with %s, errors %v; want one failed start", ended, status, said)
	}
	return said[0]
}

// Every cause a failed engine start has a code for, in each engine, and the ones beside them that have none.
func TestFailedEngineStartNamesItsCause(t *testing.T) {
	type start struct {
		name, code, message string
		prepare             func(t *testing.T, p *sessionProcessArgs)
	}
	engines := []struct {
		name  string
		run   func(sessionProcessArgs) (string, bool, bool)
		setup func(t *testing.T, p *sessionProcessArgs)
		cases []start
	}{
		{providerCursor, runCursorSessionProcess, func(t *testing.T, p *sessionProcessArgs) {
			useCursorSlashRegistry(t)
			previous := cursorOrbitMCPCommand
			cursorOrbitMCPCommand = func() (string, []string) { return testOrbitExe, []string{} }
			t.Cleanup(func() { cursorOrbitMCPCommand = previous })
			p.job.Agent.Env, p.job.Agent.PermissionMode = map[string]string{"CURSOR_API_KEY": "synthetic"}, "acceptEdits"
			spec, err := prepareCursorLaunch(p.job, p.execDir, acpAnswering(t, "cursor", `{"protocolVersion":99}`), filepath.Join(runDir(p.job.SessionID), "cursor"))
			if err != nil {
				t.Fatal(err)
			}
			p.cursorLaunchSpec = &spec
		}, []start{
			{"another protocol version", "ENGINE_PROTOCOL", "another ACP protocol version", nil},
			{"not started", "ENGINE_START_FAILED", "failed to start Cursor CLI: ", func(t *testing.T, p *sessionProcessArgs) {
				p.cursorLaunchSpec.Executable = badInterpreter(t, filepath.Join(t.TempDir(), "cursor"))
			}},
			{"turn record unreadable", "ENGINE_STATE_UNUSABLE", "turn ledger", func(t *testing.T, p *sessionProcessArgs) {
				dir, err := cursorSessionDir(p.job.SessionID)
				if err != nil {
					t.Fatal(err)
				}
				putTestFile(t, filepath.Join(dir, "orbit-turns.json"), "{")
			}},
			{"hooks it would run unasked", "SETTINGS_NOT_ENFORCEABLE", "CURSOR_CONFIG_UNSAFE: ", func(t *testing.T, p *sessionProcessArgs) {
				putTestFile(t, filepath.Join(p.cursorLaunchSpec.Home, ".cursor", "hooks.json"), "{}")
			}},
			// The session's own setting: the machine has nothing to fix, which is what the SETUP card would say.
			{"a denylist it cannot hold", "", "", func(t *testing.T, p *sessionProcessArgs) {
				p.job.Agent.DisallowedTools = []string{"Bash"}
			}},
		}},
		{providerGrok, runGrokSessionProcess, func(t *testing.T, p *sessionProcessArgs) {
			previous := grokOrbitMCPCommand
			grokOrbitMCPCommand = func() (string, []string) { return testOrbitExe, []string{} }
			t.Cleanup(func() { grokOrbitMCPCommand = previous })
			spec := fakeGrokLaunchSpec(t, p.execDir, "", "default")
			spec.Executable, spec.Args = acpAnswering(t, "grok", `{"protocolVersion":99}`), nil
			p.grokLaunchSpec = &spec
		}, []start{
			{"another protocol version", "ENGINE_PROTOCOL", "unsupported ACP protocol version", nil},
			{"not started", "ENGINE_START_FAILED", "failed to start Grok Build: ", func(t *testing.T, p *sessionProcessArgs) {
				p.grokLaunchSpec.Executable = badInterpreter(t, filepath.Join(t.TempDir(), "grok"))
			}},
			{"session directory not made", "ENGINE_STATE_UNUSABLE", "", func(t *testing.T, p *sessionProcessArgs) {
				putTestFile(t, filepath.Join(runDir(p.job.SessionID), "grok"), "a file")
			}},
			{"turn record unreadable", "ENGINE_STATE_UNUSABLE", "turn ledger", func(t *testing.T, p *sessionProcessArgs) {
				putTestFile(t, filepath.Join(runDir(p.job.SessionID), "grok", "orbit-turns.json"), "{")
			}},
			{"orbit's own executable not found", "ENGINE_STATE_UNUSABLE", "GROK_MCP_UNAVAILABLE: ", func(t *testing.T, p *sessionProcessArgs) {
				grokOrbitMCPCommand = func() (string, []string) { return "", nil }
			}},
			{"not installed", "ENGINE_NOT_INSTALLED", engineMissingMessage(providerGrok), func(t *testing.T, p *sessionProcessArgs) {
				if _, found := lookEngine(providerGrok); found {
					t.Skip("this machine has Grok installed where the runner looks")
				}
				p.grokLaunchSpec = nil
			}},
		}},
		{providerDsh, runDshSessionProcess, func(t *testing.T, p *sessionProcessArgs) {
			previous := dshOrbitMCPCommand
			dshOrbitMCPCommand = func() (string, []string) { return testOrbitExe, []string{} }
			t.Cleanup(func() { dshOrbitMCPCommand = previous })
			spec, _ := dshMockLaunchSpec(t, "wrong-protocol-version")
			p.dshLaunchSpec, p.execDir = &spec, spec.Cwd
		}, []start{
			{"another protocol version", "ENGINE_PROTOCOL", "unsupported ACP protocol version", nil},
			{"output that is not JSON-RPC", "ENGINE_PROTOCOL", "invalid JSON-RPC", func(t *testing.T, p *sessionProcessArgs) {
				spec, _ := dshMockLaunchSpec(t, "malformed-stdout")
				p.dshLaunchSpec, p.execDir = &spec, spec.Cwd
			}},
			{"not started", "ENGINE_START_FAILED", "failed to start DeepSeek Harness: ", func(t *testing.T, p *sessionProcessArgs) {
				p.dshLaunchSpec.Executable = badInterpreter(t, filepath.Join(t.TempDir(), "dsh"))
			}},
			{"directory gone", "WORK_DIR_UNUSABLE", "launch cwd differs", func(t *testing.T, p *sessionProcessArgs) {
				p.execDir = filepath.Join(t.TempDir(), "gone")
			}},
			{"turn record unreadable", "ENGINE_STATE_UNUSABLE", "turn ledger", func(t *testing.T, p *sessionProcessArgs) {
				putTestFile(t, filepath.Join(p.dshLaunchSpec.DshHome, "orbit-turns.json"), "{")
			}},
			{"another conversation on record", "ENGINE_STATE_UNUSABLE", "runtime session id differs", func(t *testing.T, p *sessionProcessArgs) {
				putTestFile(t, filepath.Join(p.dshLaunchSpec.DshHome, "orbit-turns.json"), `{"runtimeSessionId":"one"}`)
				p.job.RuntimeSessionID = "two"
			}},
			{"a mode it has no equivalent of", "", "", func(t *testing.T, p *sessionProcessArgs) { p.job.Agent.PermissionMode = "plan" }},
		}},
		{providerPi, runPiSessionProcess, func(t *testing.T, p *sessionProcessArgs) {
			stubPiRuntime(t)
			p.job.Agent.Env = map[string]string{fakePiDirEnv: writeFakePiScript(t, fakePiScript{}), piModelsJSONVar: piTestModelsJSON}
		}, []start{
			{"no session id in its answer", "ENGINE_PROTOCOL", "Pi did not report its session id", nil},
			{"not started", "ENGINE_START_FAILED", "failed to start Pi: ", func(t *testing.T, p *sessionProcessArgs) {
				bad := badInterpreter(t, filepath.Join(t.TempDir(), "node"))
				piRuntime = func() (string, string, error) { return bad, "pi.js", nil }
			}},
			{"directory gone", "WORK_DIR_UNUSABLE", "workspace cannot be resolved", func(t *testing.T, p *sessionProcessArgs) {
				p.execDir = filepath.Join(t.TempDir(), "gone")
			}},
			{"private directory not made", "ENGINE_STATE_UNUSABLE", "", func(t *testing.T, p *sessionProcessArgs) {
				putTestFile(t, filepath.Join(machineHome(), "pi"), "a file")
			}},
			{"turn record unreadable", "ENGINE_STATE_UNUSABLE", "turn ledger", func(t *testing.T, p *sessionProcessArgs) {
				putTestFile(t, filepath.Join(machineHome(), "pi", "sessions", p.job.SessionID, "orbit-turns.json"), "{")
			}},
			{"a provider key that is not one", "", "", func(t *testing.T, p *sessionProcessArgs) { p.job.Agent.Env[piModelsJSONVar] = "{" }},
			{"the gate refused, in Pi's words", "", "PI_GATE_UNVERIFIED: Pi exited before orbit-gate loaded", func(t *testing.T, p *sessionProcessArgs) {
				p.job.Agent.Env[fakePiDirEnv] = writeFakePiScript(t, fakePiScript{ExitBeforeGate: true})
			}},
		}},
		{providerCodex, providerRuntimeFor(providerCodex).run, func(t *testing.T, p *sessionProcessArgs) {
			// Credentials of its own keep the shared state's own bootstrap out of this start.
			p.job.Agent.Env = map[string]string{"OPENAI_API_KEY": "synthetic"}
			bin := t.TempDir()
			badInterpreter(t, filepath.Join(bin, providerCodex))
			t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
		}, []start{
			{"not started", "ENGINE_START_FAILED", "failed to spawn codex app-server: ", nil},
			{"state directory not made", "ENGINE_STATE_UNUSABLE", "failed to prepare codex state: ", func(t *testing.T, p *sessionProcessArgs) {
				p.scratchDir = filepath.Join(t.TempDir(), "file")
				putTestFile(t, p.scratchDir, "a file")
			}},
			{"rules a condition run cannot be held to", "SETTINGS_NOT_ENFORCEABLE", "Not started: this run was started by its schedule's condition", func(t *testing.T, p *sessionProcessArgs) {
				p.job.Agent.ConditionRun = true
				putTestFile(t, filepath.Join(p.execDir, ".codex", "rules", "allow.rules"), "prefix_rule()")
			}},
		}},
	}
	for name, run := range map[string]func(sessionProcessArgs) (string, bool, bool){
		"kimi server": providerRuntimeFor(providerKimi).run,
		"kimi acp": func(p sessionProcessArgs) (string, bool, bool) {
			return runKimiSessionProcess(p.ctx, p.shutdownCtx, p.t, p.job, "", p.execDir, p.scratchDir, p.emit, p.emitFor,
				p.setTurn, false, nil, p.completeTurn, p.waitTurnPermit, p.onLeaseLost)
		},
	} {
		engines = append(engines, struct {
			name  string
			run   func(sessionProcessArgs) (string, bool, bool)
			setup func(t *testing.T, p *sessionProcessArgs)
			cases []start
		}{name, run, func(t *testing.T, p *sessionProcessArgs) {
			bin := t.TempDir()
			badInterpreter(t, filepath.Join(bin, providerKimi))
			t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
			p.job.Agent.Env = map[string]string{"KIMI_CODE_HOME": t.TempDir()}
		}, []start{
			{"not started", "ENGINE_START_FAILED", "failed to spawn kimi ", nil},
			{"project MCP configuration refused", "WORK_DIR_UNUSABLE", "refusing to start Kimi", func(t *testing.T, p *sessionProcessArgs) {
				putTestFile(t, filepath.Join(p.execDir, ".kimi-code", "mcp.json"), "{}")
			}},
			{"home not made", "ENGINE_STATE_UNUSABLE", "failed to prepare the Kimi home: ", func(t *testing.T, p *sessionProcessArgs) {
				file := filepath.Join(t.TempDir(), "file")
				putTestFile(t, file, "")
				p.job.Agent.Env["KIMI_CODE_HOME"] = filepath.Join(file, "home")
			}},
			{"private home not made", "ENGINE_STATE_UNUSABLE", "failed to prepare the private Kimi home: ", func(t *testing.T, p *sessionProcessArgs) {
				p.scratchDir = filepath.Join(t.TempDir(), "file")
				putTestFile(t, p.scratchDir, "a file")
			}},
			{"conversation not carried", "CONVERSATION_NOT_RESUMABLE", "failed to bring this session's Kimi conversation", func(t *testing.T, p *sessionProcessArgs) {
				p.job.RuntimeSessionID = kimiTestSessionID
				root, err := accountSlotsDir(kimiAccountKind)
				if err != nil {
					t.Fatal(err)
				}
				putTestFile(t, root, "a file")
			}},
			// The person picks another account or signs in again; the machine's files are not what is wrong.
			{"account removed", "", "this runner has no Kimi account at", func(t *testing.T, p *sessionProcessArgs) {
				root, err := accountSlotsDir(kimiAccountKind)
				if err != nil {
					t.Fatal(err)
				}
				p.job.Agent.Env["KIMI_CODE_HOME"] = filepath.Join(root, "gone")
			}},
			{"a denylist it cannot hold", "", "", func(t *testing.T, p *sessionProcessArgs) { p.job.Agent.DisallowedTools = []string{"Bash(rm:*)"} }},
		}})
	}
	for _, engine := range engines {
		for _, c := range engine.cases {
			t.Run(engine.name+"/"+c.name, func(t *testing.T) {
				t.Setenv("ORBIT_HOME", t.TempDir())
				t.Setenv("HOME", t.TempDir())
				provider := strings.Fields(engine.name)[0]
				p := sessionProcessArgs{execDir: t.TempDir(), scratchDir: t.TempDir(), job: &ClaimedSession{
					SessionID: "failed-start", SessionUUID: "failed-start", Provider: provider,
					Agent: AgentExecConfig{Provider: provider, PermissionMode: "default"}}}
				engine.setup(t, &p)
				if c.prepare != nil {
					c.prepare(t, &p)
				}
				said := failedStart(t, engine.run, p)
				if code, _ := said["failureCode"].(string); code != c.code || !strings.Contains(asString(said["message"]), c.message) {
					t.Errorf("said %v, want %q with code %q", said, c.message, c.code)
				}
			})
		}
	}
}

// An engine that says nothing when it is started ran out of its time to start, in each driver that shakes hands.
func TestSilentEngineRunsOutOfItsTimeToStart(t *testing.T) {
	silent := writeFakeBin(t, t.TempDir(), "silent", "while read -r line; do :; done")
	noTurn := func(string, string, map[string]interface{}) {}
	for name, handshake := range map[string]func(t *testing.T, ctx context.Context) error{
		"cursor": func(t *testing.T, ctx context.Context) error {
			useCursorSlashRegistry(t)
			spec, err := prepareCursorLaunch(&ClaimedSession{SessionID: "silent", Provider: providerCursor, Agent: AgentExecConfig{Provider: providerCursor, PermissionMode: "acceptEdits",
				Env: map[string]string{"CURSOR_API_KEY": "synthetic"}}}, t.TempDir(), silent, t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			client, err := startCursorACP(context.Background(), spec, newCursorEventMapper(noTurn), nil, noEmit)
			if err != nil {
				t.Fatal(err)
			}
			defer client.dispose()
			return client.initialize(ctx)
		},
		"grok": func(t *testing.T, ctx context.Context) error {
			client, err := startGrokACP(context.Background(), GrokLaunchSpec{Executable: silent, Cwd: t.TempDir(), Env: os.Environ()}, newGrokEventMapper(noTurn, nil), nil, noEmit)
			if err != nil {
				t.Fatal(err)
			}
			defer client.dispose()
			_, err = client.initialize(ctx)
			return err
		},
		"dsh": func(t *testing.T, ctx context.Context) error {
			spec, _ := dshMockLaunchSpec(t, "")
			spec.Executable = silent
			client, err := startDshACP(context.Background(), spec, nil, nil, noEmit)
			if err != nil {
				t.Fatal(err)
			}
			defer client.dispose()
			return client.initialize(ctx)
		},
		"pi": func(t *testing.T, ctx context.Context) error {
			client, err := startPiRPC(context.Background(), piProcess{node: silent, cwd: t.TempDir(), env: os.Environ()}, func(map[string]interface{}) {}, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer client.dispose()
			return client.handshake(ctx, "nonce")
		},
	} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
			defer cancel()
			err := handshake(t, ctx)
			if code := handshakeErrorCode(err); code != "ENGINE_START_TIMEOUT" {
				t.Errorf("the handshake failed with %v, code %q, want ENGINE_START_TIMEOUT", err, code)
			}
		})
	}
}

// sentCause is what a failed turn's report says of its cause, as the control plane reads it.
type sentCause struct {
	code, kind, scope string
	nothingRan        interface{} // nil when it is not sent
}

func sentCauseOf(t *testing.T, req TurnCompleteRequest) sentCause {
	t.Helper()
	raw, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	var sent map[string]interface{}
	if err := json.Unmarshal(raw, &sent); err != nil {
		t.Fatal(err)
	}
	failure := mapValue(sent["failure"])
	return sentCause{asString(sent["failureCode"]), asString(failure["kind"]), asString(failure["scope"]), sent["nothingRan"]}
}

// A turn that ended under the engine: the cause where the driver knows it, and never that nothing ran once the prompt
// was handed over. What an engine says in its own words, and a stop reason its protocol defines, name no code.
func TestTurnEndedUnderTheEngineNamesItsCause(t *testing.T) {
	type outcome struct {
		name string
		stop string
		err  error
		open bool // a tool was still running
		want sentCause
	}
	engineWords := errors.New("session/prompt: upstream 500")
	shared := []outcome{
		{"a stop reason nobody knows", "future_value", nil, false, sentCause{"ENGINE_PROTOCOL", "", "", false}},
		{"max_turn_requests", "max_turn_requests", nil, false, sentCause{}},
		{"the engine's words", "", engineWords, false, sentCause{}},
	}
	settle := map[string]func(t *testing.T, o outcome) TurnCompleteRequest{
		"cursor": func(t *testing.T, o outcome) TurnCompleteRequest {
			var events cursorEvents
			m := newCursorEventMapper(events.emitFor)
			m.bind("s")
			if err := m.begin("turn"); err != nil {
				t.Fatal(err)
			}
			req, _ := m.settle("turn", map[string]interface{}{"stopReason": o.stop}, o.err)
			return req
		},
		"grok": func(t *testing.T, o outcome) TurnCompleteRequest {
			emitFor, _ := collectGrokEvents()
			m := newGrokEventMapper(emitFor, func() {})
			if err := m.begin("turn", false); err != nil {
				t.Fatal(err)
			}
			req, _ := m.settle("turn", map[string]interface{}{"stopReason": o.stop}, o.err)
			return req
		},
		"dsh": func(t *testing.T, o outcome) TurnCompleteRequest {
			m := newDshEventMapper("session", func(string, string, map[string]interface{}) {})
			if err := m.begin("turn"); err != nil {
				t.Fatal(err)
			}
			if o.open {
				if err := m.update(dshMappingParams("session", "tool_call", map[string]interface{}{"toolCallId": "tool", "title": "write", "status": "in_progress"})); err != nil {
					t.Fatal(err)
				}
			}
			req, _ := m.settle("turn", map[string]interface{}{"stopReason": o.stop}, o.err)
			return req
		},
	}
	own := map[string][]outcome{
		"dsh": {
			{"refusal", "refusal", nil, false, sentCause{"", "REQUEST_REFUSED", "request", nil}},
			{"max_tokens", "max_tokens", nil, false, sentCause{}},
			{"a tool left unfinished", "end_turn", nil, true, sentCause{"ENGINE_PROTOCOL", "", "", false}},
		},
		"cursor": {{"refusal", "refusal", nil, false, sentCause{}}, {"max_tokens", "max_tokens", nil, false, sentCause{}}},
		"grok":   {{"refusal", "refusal", nil, false, sentCause{}}},
	}
	for engine, run := range settle {
		for _, o := range append(append([]outcome(nil), shared...), own[engine]...) {
			t.Run(engine+"/"+o.name, func(t *testing.T) {
				req := run(t, o)
				if req.Status != stFailed {
					t.Fatalf("settled %+v, want a failure", req)
				}
				if got := sentCauseOf(t, req); got != o.want {
					t.Errorf("sent %+v, want %+v", got, o.want)
				}
			})
		}
	}
}

// The engine's process ending under a turn, with the real process of each resident driver: ENGINE_EXITED, and never that
// nothing ran, though no event of the turn came first.
func TestEngineExitUnderATurnIsEngineExited(t *testing.T) {
	want := sentCause{"ENGINE_EXITED", "", "", false}
	t.Run("dsh", func(t *testing.T) {
		client, mapper, ctx, _ := dshProcessClient(t, "eof-zero", func(string, string, map[string]interface{}) {})
		if err := mapper.begin("turn"); err != nil {
			t.Fatal(err)
		}
		result, err := client.prompt(ctx, dshMockSessionID, "turn", "hello")
		req, _ := mapper.settle("turn", result, err)
		if got := sentCauseOf(t, req); got != want {
			t.Errorf("sent %+v (%q), want %+v", got, req.Error, want)
		}
		assertFailureWire(t, "engineExitedUnderTurn", req)
	})
	t.Run("pi", func(t *testing.T) {
		mapper, _ := piTestMapper()
		client, err := startPiRPC(context.Background(), piProcess{node: writeFakeBin(t, t.TempDir(), "node", "read line; exit 0"), cwd: t.TempDir()}, mapper.handle, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer client.dispose()
		mapper.begin("turn")
		_, err = client.call(context.Background(), map[string]interface{}{"type": "prompt", "message": "hello"})
		req, _ := mapper.settle("turn", false, piTurnError(err))
		if got := sentCauseOf(t, req); got != want {
			t.Errorf("sent %+v (%q), want %+v", got, req.Error, want)
		}
	})
	t.Run("grok", func(t *testing.T) {
		t.Setenv("ORBIT_HOME", t.TempDir())
		previous := grokOrbitMCPCommand
		grokOrbitMCPCommand = func() (string, []string) { return testOrbitExe, []string{} }
		t.Cleanup(func() { grokOrbitMCPCommand = previous })
		api, inbox := startScriptedInboxServer(t, "grok-exit")
		inbox <- RunInboxResponse{TurnID: "turn", Kind: "message", Content: "hello"}
		cwd := t.TempDir()
		spec := fakeGrokLaunchSpec(t, cwd, "exit_on_prompt", "default")
		var sent []TurnCompleteRequest
		runGrokSessionProcess(sessionProcessArgs{
			ctx: context.Background(), shutdownCtx: context.Background(), t: NewTransport(api.URL, "token"),
			job:     &ClaimedSession{SessionID: "grok-exit", Provider: providerGrok, Agent: AgentExecConfig{Provider: providerGrok}},
			execDir: cwd, scratchDir: t.TempDir(), emit: noEmit, emitFor: func(string, string, map[string]interface{}) {}, setTurn: func(string) {},
			completeTurn:   func(req TurnCompleteRequest, _ ...context.Context) error { sent = append(sent, req); return nil },
			waitTurnPermit: func(context.Context) bool { return true }, onLeaseLost: func(error) {}, grokLaunchSpec: &spec,
		})
		if len(sent) != 1 || !strings.Contains(sent[0].Error, "exited during this turn") || sentCauseOf(t, sent[0]) != want {
			t.Errorf("sent %+v, want %+v", sent, want)
		}
	})
	t.Run("codex app-server", func(t *testing.T) {
		req, _ := runCodexCapacitySession(t, []map[string]interface{}{fakeCodexExit})
		if got := sentCauseOf(t, req); got != want || req.Subtype != "turn_start_failed" {
			t.Errorf("sent %+v (%s %q), want %+v", got, req.Subtype, req.Error, want)
		}
	})
	t.Run("codex exec", func(t *testing.T) {
		for name, c := range map[string]struct {
			script     string
			start      bool
			code       string
			nothingRan interface{}
		}{
			"exited":                  {"cat >/dev/null; echo '{\"type\":\"thread.started\",\"thread_id\":\"t\"}'; exit 3", true, "ENGINE_EXITED", false},
			"output that is too long": {"cat >/dev/null; echo '{\"type\":\"thread.started\",\"thread_id\":\"t\"}'; head -c 16777280 /dev/zero | tr '\\0' x", true, "ENGINE_PROTOCOL", false},
			"not started":             {"", false, "ENGINE_START_FAILED", true},
		} {
			t.Run(name, func(t *testing.T) {
				bin := t.TempDir()
				if c.start {
					writeFakeBin(t, bin, providerCodex, c.script)
				} else {
					badInterpreter(t, filepath.Join(bin, providerCodex))
				}
				t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
				t.Setenv("ORBIT_HOME", t.TempDir())
				api, inbox := startScriptedInboxServer(t, "exec")
				inbox <- RunInboxResponse{TurnID: "turn", Kind: "message", Content: "hello"}
				inbox <- RunInboxResponse{TurnID: "end", Kind: "end"}
				var sent []TurnCompleteRequest
				runCodexExecSessionProcess(context.Background(), context.Background(), NewTransport(api.URL, "token"),
					&ClaimedSession{SessionID: "exec", Provider: providerCodex, Agent: AgentExecConfig{Provider: providerCodex}}, "", t.TempDir(), t.TempDir(),
					noEmit, func(string) {}, false, nil, func(req TurnCompleteRequest, _ ...context.Context) error { sent = append(sent, req); return nil },
					func(context.Context) bool { return true }, func(error) {})
				if len(sent) != 1 || sent[0].Status != stFailed {
					t.Fatalf("completions %+v, want one failed turn", sent)
				}
				if got := sentCauseOf(t, sent[0]); got != (sentCause{c.code, "", "", c.nothingRan}) {
					t.Errorf("sent %+v (%q), want %s with nothingRan %v", got, sent[0].Error, c.code, c.nothingRan)
				}
			})
		}
	})
	t.Run("antigravity", func(t *testing.T) {
		// Sent again today whatever had run; its one re-send is now the admission's to allow.
		f := startFakeAgySession(t, &ClaimedSession{SessionID: "s-exit", Provider: providerAntigravity})
		putTestFile(t, filepath.Join(f.dir, "exit"), "")
		f.inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "first"}
		req := f.completion(t)
		if got := sentCauseOf(t, req); got != (sentCause{"ENGINE_EXITED", "", "", nil}) || req.Admission == nil {
			t.Errorf("sent %+v, admission %v (%q), want ENGINE_EXITED with its admission", got, req.Admission, req.Error)
		}
	})
}

// An Antigravity turn stopped because its approval hook was lost: its own code, and nothing of it is sent again.
func TestAntigravityLostApprovalHookIsItsOwnCode(t *testing.T) {
	for _, inTurn := range []bool{true, false} {
		var said []map[string]interface{}
		var sent []TurnCompleteRequest
		d := &agyDriver{ctx: context.Background(), job: &ClaimedSession{SessionID: "s-gate", Provider: providerAntigravity, RuntimeSessionID: "conv"},
			emit: func(typ string, payload map[string]interface{}) {
				if typ == evError {
					said = append(said, payload)
				}
			},
			setTurn:      func(string) {},
			completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error { sent = append(sent, req); return nil },
		}
		if inTurn {
			d.turn = newAgyTurn("t1")
			d.turn.sent = true
		}
		d.breakGate("hooks.json changed")
		if len(said) != 1 || said[0]["failureCode"] != "APPROVAL_GATE_LOST" {
			t.Errorf("in a turn %v: said %v, want APPROVAL_GATE_LOST", inTurn, said)
		}
		if inTurn && (len(sent) != 1 || sentCauseOf(t, sent[0]) != (sentCause{"APPROVAL_GATE_LOST", "", "", false})) {
			t.Errorf("completions %+v, want APPROVAL_GATE_LOST and not that nothing ran", sent)
		}
	}
}

// OpenCode's turns run a process each: what it could not be given, what ended it, and what a limit ended.
func TestOpenCodeTurnNamesItsCause(t *testing.T) {
	for _, c := range []struct {
		name, script string
		want         sentCause
	}{
		{"exited after its session opened", openCodeReplyEvents + "exit 3", sentCause{"ENGINE_EXITED", "", "", false}},
		{"a broken stream", openCodeReplyEvents + "head -c 16777280 /dev/zero | tr '\\0' x", sentCause{"ENGINE_PROTOCOL", "", "", false}},
		// Counted as no engine turn, so it is one the control plane re-sends already: its admission decides.
		{"exited before its session opened", "exit 3", sentCause{"ENGINE_EXITED", "", "", nil}},
		{"its own error", openCodeErrorEvent + "exit 1", sentCause{}},
	} {
		t.Run(c.name, func(t *testing.T) {
			req, _ := runOpenCodeSessionTurn(t, c.script)
			if got := sentCauseOf(t, req); got != c.want {
				t.Errorf("sent %+v (%q), want %+v", got, req.Error, c.want)
			}
		})
	}
	t.Run("not started", func(t *testing.T) {
		said := []map[string]interface{}{}
		result := failedOpenCodeSpawn("process", errors.New("no such file"), func(_ string, payload map[string]interface{}) { said = append(said, payload) })
		if len(said) != 1 || said[0]["failureCode"] != "ENGINE_START_FAILED" || result.Status != stFailed {
			t.Errorf("said %v", said)
		}
	})
	turn := func(t *testing.T, config string, scratch string) map[string]interface{} {
		t.Helper()
		bin := t.TempDir()
		writeFakeBin(t, bin, providerOpenCode, "echo 1.19.6")
		t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
		var said []map[string]interface{}
		runOpenCodeTurn(context.Background(), &ClaimedSession{SessionID: "s", Agent: AgentExecConfig{SystemPrompt: "x", PermissionMode: "default",
			Env: map[string]string{"OPENCODE_CONFIG_CONTENT": config}}}, scratch, scratch, "hello", nil, func(typ string, payload map[string]interface{}) {
			if typ == evError {
				said = append(said, payload)
			}
		})
		if len(said) != 1 {
			t.Fatalf("errors %v, want one", said)
		}
		return said[0]
	}
	t.Run("directory gone", func(t *testing.T) {
		if said := turn(t, "", filepath.Join(t.TempDir(), "gone")); said["failureCode"] != "WORK_DIR_UNUSABLE" {
			t.Errorf("said %v", said)
		}
	})
	t.Run("a configuration that is not one", func(t *testing.T) {
		if said := turn(t, "{", t.TempDir()); said["failureCode"] != nil {
			t.Errorf("said %v, want no code: it is the agent's setting", said)
		}
	})
	t.Run("instructions not written", func(t *testing.T) {
		dir := t.TempDir()
		if err := os.Mkdir(filepath.Join(dir, "opencode-system-prompt.txt"), 0o700); err != nil {
			t.Fatal(err)
		}
		if said := turn(t, "", dir); said["failureCode"] != "ENGINE_STATE_UNUSABLE" {
			t.Errorf("said %v", said)
		}
	})
}

// Kimi's refusals of a message, by stop reason (ACP) and by end reason (server), are the request's.
func TestKimiRefusedMessageIsARefusedRequest(t *testing.T) {
	want := sentCause{"", "REQUEST_REFUSED", "request", nil}
	for _, end := range []string{"filtered", "blocked"} {
		t.Run(end, func(t *testing.T) {
			h := startFakeKimiServerHarness(t, newFakeKimiEngine(t).withPromptEnd(fakeKimiPromptEnd{EndReason: end}), "auto")
			defer h.endAndWait()
			h.inbox <- RunInboxResponse{Kind: "message", TurnID: "turn-1", Content: "hello"}
			req := h.waitCompletion(15 * time.Second)
			if got := sentCauseOf(t, req); got != want || req.Subtype != "refusal" {
				t.Errorf("sent %+v (%s %q), want %+v", got, req.Subtype, req.Error, want)
			}
		})
	}
	t.Run("acp", func(t *testing.T) {
		got := kimiTurnFailure(kimiRefused, kimiPromptResult{result: map[string]interface{}{"stopReason": "refusal"}})
		if got.Kind != "REQUEST_REFUSED" || got.Scope != "request" {
			t.Errorf("failure %+v, want REQUEST_REFUSED scoped to the request", got)
		}
	})
}

// A run that ends because the control plane refuses its inbox generation: no message goes with it, so the code is all
// it has to say. What the activation was refused for is the control plane's.
func TestRefusedActivationIsALinkFailure(t *testing.T) {
	job := runnerStopJob(t, "refused-activation")
	api := newRunnerStopControlPlane()
	s := superviseUntilRunnerStopOn(t, job, true, api, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/activate-leases") {
			http.Error(w, `{"message":"bad request"}`, http.StatusBadRequest)
			return
		}
		api.serve(w, r)
	}))
	s.awaitReturn(t, time.Minute)
	api.mu.Lock()
	defer api.mu.Unlock()
	if len(api.finalizes) != 1 {
		t.Fatalf("finalizes = %+v, want one", api.finalizes)
	}
	if end := api.finalizes[0]; end.Status != stFailed || end.Error != "" || end.FailureCode != "RUNNER_LINK_FAILED" {
		t.Errorf("finalize = %s %q code %q, want RUNNER_LINK_FAILED and no message", end.Status, end.Error, end.FailureCode)
	}
}

// endedRun is the one finalize of a session that ends by itself with inbox waiting for it, and the turns it reported.
func endedRun(t *testing.T, job *ClaimedSession, inbox ...RunInboxResponse) (RunFinalizeRequest, []TurnCompleteRequest) {
	t.Helper()
	api := newRunnerStopControlPlane()
	api.inbox = inbox
	superviseUntilRunnerStop(t, job, true, api).awaitReturn(t, time.Minute)
	api.mu.Lock()
	defer api.mu.Unlock()
	if len(api.finalizes) != 1 {
		t.Fatalf("finalizes = %+v, want one", api.finalizes)
	}
	return api.finalizes[0], api.completions
}

// A run whose engine could not be started says that its message was handed to nobody: what the control plane needs to
// send it once more.
func TestRunWhoseEngineNeverStartedSaysNothingRan(t *testing.T) {
	stubPiRuntime(t)
	bad := badInterpreter(t, filepath.Join(t.TempDir(), "node"))
	piRuntime = func() (string, string, error) { return bad, "pi.js", nil }
	job := runnerStopJob(t, "never-started")
	job.Provider, job.Agent.Provider, job.Agent.PermissionMode = providerPi, providerPi, "default"
	job.Agent.Env = map[string]string{piModelsJSONVar: piTestModelsJSON}
	end, turns := endedRun(t, job, RunInboxResponse{TurnID: "turn", Kind: "message", Content: "hello"})
	if len(turns) != 0 || end.Status != stFailed || end.Admission != nil {
		t.Fatalf("turns %+v, finalize %+v, want one failed run with no turn and no admission", turns, end)
	}
	end.Error = strings.Replace(strings.Replace(end.Error, bad, "ENGINE", 1), "start Pi", "start DeepSeek Harness", 1)
	assertFailureWire(t, "engineNotStarted", end)
}

// An engine that exits each time it is started, before it takes the message, ends the run once its restarts are spent.
func TestEngineExitingEachTimeIsEngineExited(t *testing.T) {
	old := crashRespawnBackoff
	crashRespawnBackoff = time.Millisecond
	t.Cleanup(func() { crashRespawnBackoff = old })
	job := runnerStopJob(t, "exits-each-time")
	bin := t.TempDir()
	writeFakeBin(t, bin, providerClaude, `[ "$1" = --version ] && { echo '2.1.295 (Claude Code)'; exit 0; }
kill -9 $$`)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	end, _ := endedRun(t, job)
	if end.Status != stFailed || end.FailureCode != "ENGINE_EXITED" || end.NothingRan != nil || end.Admission != nil {
		t.Errorf("finalize %+v, want ENGINE_EXITED and nothing said of what ran", end)
	}
}

// A turn whose engine exited with its prompt, having produced nothing, and whose own report the control plane never
// recorded: the run's end is all it has of the turn, so that has to say the engine may have acted on the message.
// Without it the turn's admission would have the message sent again.
func TestRunEndSaysWhatItsUnrecordedFailedTurnSaid(t *testing.T) {
	for _, c := range []struct {
		name             string
		offered, release bool
		lose             func(api *releaseControlPlane, end func())
	}{
		{"finalize, the report refused", false, false, func(api *releaseControlPlane, _ func()) { api.refuseFailedTurn = true }},
		{"release, the report refused", true, true, func(api *releaseControlPlane, _ func()) { api.refuseFailedTurn = true }},
		{"release, the report's answer lost", true, true, func(api *releaseControlPlane, end func()) { api.onHold, api.answerLost = end, true }},
	} {
		t.Run(c.name, func(t *testing.T) {
			shortDrainWait(t)
			previous := endTurnAckGrace
			endTurnAckGrace = time.Second
			t.Cleanup(func() { endTurnAckGrace = previous })
			fake := newFakeCodexBinary(t, map[string]interface{}{}, map[string]interface{}{})
			fake.useAsRunnerDefault(t)
			fake.answerSessionsWith(t)
			fake.answerTurnsWith(t, []map[string]interface{}{fakeCodexExit})
			api := newReleaseControlPlane(c.offered)
			job := &ClaimedSession{SessionID: "unrecorded", Provider: providerCodex, Agent: AgentExecConfig{
				Provider: providerCodex, Env: map[string]string{"OPENAI_API_KEY": "test"},
			}}
			job.WT, job.IsolationStatus = sessionWorktree(t, job.SessionID), isoWorktree
			s := superviseJobForRelease(t, job, true, c.offered, api)
			api.mu.Lock()
			c.lose(api, s.sup.end)
			api.mu.Unlock()
			api.queue(RunInboxResponse{TurnID: "turn", Kind: "message", Content: "hello"})
			s.sup.awaitReturn(t, 2*time.Minute)

			releases, finalizes := api.releaseBodies(), api.finalizeCount()
			var end map[string]json.RawMessage
			if c.release {
				if len(releases) != 1 || finalizes != 0 {
					t.Fatalf("%d releases and %d finalizes, want one release", len(releases), finalizes)
				}
				end = releases[0]
			} else {
				if len(releases) != 0 || finalizes != 1 {
					t.Fatalf("%d releases and %d finalizes, want one finalize", len(releases), finalizes)
				}
				raw, err := json.Marshal(api.finalizes[0])
				if err != nil {
					t.Fatal(err)
				}
				if err := json.Unmarshal(raw, &end); err != nil {
					t.Fatal(err)
				}
			}
			// The admission is what would have it sent again: the turn produced nothing.
			if string(end["failureCode"]) != `"ENGINE_EXITED"` || string(end["admission"]) != "true" || string(end["nothingRan"]) != "false" {
				t.Errorf("the run ended with failureCode %s, admission %s, nothingRan %s; want ENGINE_EXITED, true, false",
					end["failureCode"], end["admission"], end["nothingRan"])
			}
		})
	}
}

// A Drive chat's turn the drive went away under has the code the same sentence has at an engine's start.
func TestDriveGoneUnderATurnIsAnUnusableDirectory(t *testing.T) {
	var sent []TurnCompleteRequest
	stopDriveTurn("turn", &ClaimedSession{}, func(req TurnCompleteRequest, _ ...context.Context) error { sent = append(sent, req); return nil })
	if len(sent) != 1 || sentCauseOf(t, sent[0]).code != "WORK_DIR_UNUSABLE" {
		t.Errorf("sent %+v, want WORK_DIR_UNUSABLE", sent)
	}
}
