package main

import (
	"context"
	"encoding/json"
	"os"
	"os/user"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

// failureWireFields are the fields of a failed report the control plane reads a failure's class from.
var failureWireFields = []string{"status", "subtype", "result", "error", "failure", "failureCode", "admission", "nothingRan"}

// assertFailureWire holds a report this runner sends to its entry in testdata/failure-reason-wire.json. The server's
// spec (runner-api/failure-code.pg.spec.ts) posts the same entries and reads the failure's class back.
func assertFailureWire(t *testing.T, name string, report interface{}) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "failure-reason-wire.json"))
	if err != nil {
		t.Fatal(err)
	}
	var all map[string]map[string]interface{}
	if err := json.Unmarshal(raw, &all); err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	var sent map[string]interface{}
	if err := json.Unmarshal(encoded, &sent); err != nil {
		t.Fatal(err)
	}
	got := map[string]interface{}{}
	for _, field := range failureWireFields {
		if v, ok := sent[field]; ok {
			got[field] = v
		}
	}
	if !reflect.DeepEqual(got, all[name]) {
		t.Errorf("%s: the runner sends\n  %v\nwant\n  %v", name, got, all[name])
	}
}

// A Claude process that ended without echoing a message it was handed: the engine exited (HARNESS). No admission goes
// with it, so the control plane does not take the message for one that never ran.
func TestUnconfirmedDeliveryIsSentAsEngineExited(t *testing.T) {
	l := &deliveryLedger{}
	l.accept(newMessageDelivery("turn-1", false), writtenReceipt())
	var sent []TurnCompleteRequest
	settleUndeliveredMessages(l, &ClaimedSession{}, func(r TurnCompleteRequest, _ ...context.Context) error {
		sent = append(sent, r)
		return nil
	}, recordingReporter(&[]reportedDelivery{}))
	if len(sent) != 1 {
		t.Fatalf("settled %+v, want the one turn", sent)
	}
	assertFailureWire(t, "unconfirmedDelivery", sent[0])
}

// useFakeEngineOnPath puts a fake engine where the runner resolves it: ahead of this account's installer directories,
// which hold a development machine's real one.
func useFakeEngineOnPath(t *testing.T, name, body string) string {
	t.Helper()
	t.Setenv("HOME", t.TempDir()) // no stored credentials to answer before the CLI is asked
	bin := t.TempDir()
	path := writeFakeBin(t, bin, name, body)
	u, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", strings.Join(append(append([]string{bin}, engineInstallerDirs(u.HomeDir)...), os.Getenv("PATH")), ":"))
	if got, ok := lookEngine(name); !ok || got != path {
		t.Fatalf("the runner resolves %s to %q, not the fake", name, got)
	}
	return path
}

// signedOutFinalize runs a session of provider to its end and answers the finalize it sent.
func signedOutFinalize(t *testing.T, provider string) RunFinalizeRequest {
	t.Helper()
	api := newRunnerStopControlPlane()
	api.inbox = []RunInboxResponse{{TurnID: "queued", Kind: "message", Content: "already queued"}}
	s := superviseUntilRunnerStop(t, &ClaimedSession{
		SessionID: "signed-out-" + provider, Provider: provider, Agent: AgentExecConfig{Provider: provider},
	}, true, api)
	s.awaitReturn(t, 2*time.Minute)
	api.mu.Lock()
	defer api.mu.Unlock()
	if len(api.completions) != 0 || len(api.finalizes) != 1 {
		t.Fatalf("completions = %+v, finalizes = %+v, want only one finalize", api.completions, api.finalizes)
	}
	return api.finalizes[0]
}

// A session whose engine is not signed in ends with a refused credential (AUTH), whichever engine it is: the refusal is
// one place for all of them (runSessionProcess).
func TestSignedOutEngineFinalizesAsARefusedCredential(t *testing.T) {
	for _, c := range []struct{ provider, body string }{
		{providerClaude, `case "$1" in
  --version) echo '2.1.295 (Claude Code)' ;;
  auth) echo '{"loggedIn":false}' ;;
  *) exit 2 ;;
esac`},
		{providerCodex, `case "$1" in
  --version) echo 'codex-cli 0.162.0' ;;
  *) exit 1 ;;
esac`},
		{providerGrok, `case "$1" in
  --version) echo 'grok 1.0.0' ;;
  *) echo 'Not logged in'; exit 1 ;;
esac`},
	} {
		t.Run(c.provider, func(t *testing.T) {
			for _, name := range []string{"CLAUDE_CONFIG_DIR", "CODEX_HOME", "GROK_HOME", "XAI_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL",
				"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN"} {
				t.Setenv(name, "")
			}
			useFakeEngineOnPath(t, c.provider, c.body)
			end := signedOutFinalize(t, c.provider)
			if end.Error != engineSignedOutMessage(c.provider) {
				t.Fatalf("finalize error = %q, want the signed-out refusal", end.Error)
			}
			if end.Failure == nil || end.Failure.Kind != failureCredentialRefused || end.FailureCode != "" {
				t.Errorf("finalize failure = %+v with code %q, want %s and no code", end.Failure, end.FailureCode, failureCredentialRefused)
			}
			if c.provider == providerClaude {
				assertFailureWire(t, "engineSignedOut", end)
			}
		})
	}
}

// An engine installed for the session, which nobody has signed in yet, says the same as one found signed out. It is not
// ENGINE_NOT_INSTALLED: it is installed.
func TestEngineInstalledSignedOutFinalizesAsARefusedCredential(t *testing.T) {
	t.Setenv("CODEX_HOME", "")
	t.Setenv("OPENAI_API_KEY", "")
	t.Setenv("OPENAI_BASE_URL", "")
	path := useFakeEngineOnPath(t, providerCodex, "exit 3") // there, and does not run: the installer replaces it
	saved := engineSpecs
	engineSpecs = append([]engineSpec(nil), saved...)
	for i := range engineSpecs {
		if engineSpecs[i].bin == providerCodex {
			engineSpecs[i].installCmd = `printf '#!/bin/sh\n[ "$1" = --version ] && echo codex-cli 0.162.0 && exit 0\nexit 1\n' > ` + path + ` && chmod 755 ` + path
		}
	}
	configureEngineInstall(true, nil)
	t.Cleanup(func() { engineSpecs = saved; configureEngineInstall(false, nil) })
	end := signedOutFinalize(t, providerCodex)
	if end.Error != engineSignedOutMessage(providerCodex) {
		t.Fatalf("finalize error = %q, want the signed-out refusal", end.Error)
	}
	if end.Failure == nil || end.Failure.Kind != failureCredentialRefused || end.FailureCode != "" {
		t.Errorf("finalize failure = %+v with code %q, want %s and no code", end.Failure, end.FailureCode, failureCredentialRefused)
	}
}

// The pool gateway's refusal of an account OpenAI signed out, as Codex's app-server reports it. Both of the gateway's
// sentences are read from its source, so a change of its wording that the rule no longer matches fails here.
func TestPoolAccountSignedOutIsARefusedCredential(t *testing.T) {
	source, err := os.ReadFile(filepath.Join("..", "apiserver", "src", "providers", "codex-login-gateway.ts"))
	if err != nil {
		t.Fatal(err)
	}
	sentence := regexp.MustCompile("return `(The ChatGPT account [^`]*was signed out by OpenAI[^`]*)`").FindSubmatch(source)
	ways := regexp.MustCompile(`'(only [^']*can sign in again)'`).FindAllSubmatch(source, -1)
	if sentence == nil || len(ways) != 2 {
		t.Fatal("loginSignedOutNotice is not where this test reads it")
	}
	for i, way := range ways {
		notice := strings.NewReplacer("${accountName(login)}", "owner@example.invalid", "${poolLabel}", "Codex Pool", "${way}", string(way[1])).
			Replace(string(sentence[1]))
		said := "unexpected status 403 Forbidden: " + notice + ", url: https://orbit.example.invalid/api/pool-gateway/v1/responses"

		report := codexTurnFailingWith(t, said)
		if report.Failure == nil || report.Failure.Kind != failureCredentialRefused || report.Failure.Scope != failureScopeRequest {
			t.Errorf("%q: failure = %+v, want %s scoped to the request", said, report.Failure, failureCredentialRefused)
		}
		if i == 0 {
			assertFailureWire(t, "poolAccountSignedOut", report)
		}
	}
}

// codexTurnFailingWith is what the runner sends for a turn Codex's app-server ended with said.
func codexTurnFailingWith(t *testing.T, said string) TurnCompleteRequest {
	t.Helper()
	var mu sync.Mutex
	active := &codexAppActiveTurn{orbitTurnID: "turn-1", result: codexTurnResult{Status: stSucceeded}}
	var ended codexTurnResult
	finalize := func(result codexTurnResult) { ended = result }
	for _, msg := range []struct{ method, params string }{
		{"error", `{"threadId":"thread-1","willRetry":false,"error":{"message":` + jsonString(t, said) + `,"codexErrorInfo":"other"}}`},
		{"turn/completed", `{"threadId":"thread-1","turn":{"id":"t1","status":"failed","error":{"message":` + jsonString(t, said) + `,"codexErrorInfo":"other"}}}`},
	} {
		handleCodexAppNotification("thread-1", codexRPCMessage{Method: msg.method, Params: json.RawMessage(msg.params)},
			func(string, map[string]interface{}) {}, &mu, &active, finalize, nil, nil, nil, nil)
	}
	return TurnCompleteRequest{Status: ended.Status, Error: codexTurnError(ended)}.withFailure(codexTurnFailureOf(ended), nil)
}

// The gateway's refusal on a pool that holds no account, its sentence read from the gateway's source too.
func TestPoolWithoutAccountIsARefusedCredential(t *testing.T) {
	source, err := os.ReadFile(filepath.Join("..", "apiserver", "src", "providers", "codex-login-gateway.ts"))
	if err != nil {
		t.Fatal(err)
	}
	sentence := regexp.MustCompile("return `([^`]*has no ChatGPT account signed in[^`]*)`").FindSubmatch(source)
	if sentence == nil {
		t.Fatal("loginMissingReason is not where this test reads it")
	}
	notice := strings.ReplaceAll(string(sentence[1]), "${poolLabel}", "Codex Pool")
	assertFailureWire(t, "poolWithoutAccount", codexTurnFailingWith(t,
		"unexpected status 403 Forbidden: "+notice+", url: https://orbit.example.invalid/api/pool-gateway/v1/responses"))
}

// An engine that answers it has no sign-in it accepts, when its conversation opens, ends the session with the kind
// beside today's sentence. Cursor's and Antigravity's own tests hold theirs.
func TestEngineRefusingToOpenSignedOutSaysTheKind(t *testing.T) {
	type refusal struct {
		message string
		kind    interface{}
	}
	runs := map[string]func(t *testing.T, emit emitFn) string{
		"grok": func(t *testing.T, emit emitFn) string {
			previous := grokOrbitMCPCommand
			grokOrbitMCPCommand = func() (string, []string) { return testOrbitExe, []string{} }
			t.Cleanup(func() { grokOrbitMCPCommand = previous })
			cwd := t.TempDir()
			spec := fakeGrokLaunchSpec(t, cwd, "signed_out", "default")
			status, _, _ := runGrokSessionProcess(sessionProcessArgs{
				ctx: context.Background(), shutdownCtx: context.Background(), t: NewTransport("http://127.0.0.1:1", "runner-token"),
				job:     &ClaimedSession{SessionID: "signed-out-open", Provider: providerGrok, Agent: AgentExecConfig{Provider: providerGrok}},
				execDir: cwd, scratchDir: t.TempDir(), emit: emit, emitFor: func(string, string, map[string]interface{}) {}, setTurn: func(string) {}, grokLaunchSpec: &spec,
			})
			return status
		},
		"kimi acp": func(t *testing.T, emit emitFn) string {
			useFakeEngineOnPath(t, providerKimi, `while IFS= read -r line; do
  case "$line" in
  *'"method":"initialize"'*) echo '{"jsonrpc":"2.0","id":"orbit-kimi-1","result":{"protocolVersion":1}}' ;;
  *'"method":"authenticate"'*) echo '{"jsonrpc":"2.0","id":"orbit-kimi-2","error":{"code":-32000,"message":"Authentication required"}}' ;;
  esac
done`)
			status, _, _ := runKimiSessionProcess(context.Background(), context.Background(), NewTransport("http://127.0.0.1:1", "runner-token"),
				&ClaimedSession{SessionID: "signed-out-open", SessionUUID: "signed-out-open", Provider: providerKimi, Agent: AgentExecConfig{
					Provider: providerKimi, Env: map[string]string{"KIMI_CODE_HOME": t.TempDir()}}},
				"1", t.TempDir(), t.TempDir(), emit, nil, func(string) {}, false, nil, nil, nil, nil)
			return status
		},
		"kimi server": func(t *testing.T, emit emitFn) string {
			h := startFakeKimiServerHarnessFor(t, newFakeKimiEngine(t).withSignedOutAt("session"), "auto", t.TempDir(), "", false)
			status := <-h.done
			h.evMu.Lock()
			defer h.evMu.Unlock()
			for _, e := range h.events {
				if e.turnID == "" {
					emit(e.typ, e.payload)
				}
			}
			return status
		},
	}
	for name, run := range runs {
		t.Run(name, func(t *testing.T) {
			t.Setenv("ORBIT_HOME", t.TempDir())
			var mu sync.Mutex
			var said []refusal
			status := run(t, func(typ string, payload map[string]interface{}) {
				if typ == evError {
					mu.Lock()
					said = append(said, refusal{asString(payload["message"]), payload[failureKindKey]})
					mu.Unlock()
				}
			})
			mu.Lock()
			defer mu.Unlock()
			if status != stFailed || len(said) != 1 || !isAuthError(said[0].message) || said[0].kind != failureCredentialRefused {
				t.Fatalf("ended %s saying %+v, want one sign-in failure of kind %s", status, said, failureCredentialRefused)
			}
		})
	}
}

// Kimi's server refusing one prompt for want of a sign-in fails that turn with the kind.
func TestKimiServerPromptRefusedSignedOutSaysTheKind(t *testing.T) {
	h := startFakeKimiServerHarnessFor(t, newFakeKimiEngine(t).withSignedOutAt("prompt"), "auto", t.TempDir(), "", true)
	defer h.endAndWait()
	h.inbox <- RunInboxResponse{Kind: "message", TurnID: "turn-1", Content: "hello"}
	got := h.waitCompletion(15 * time.Second)
	if got.Status != stFailed || !isAuthError(got.Error) || got.Failure == nil || got.Failure.Kind != failureCredentialRefused {
		t.Fatalf("turn-1 = %s %q, failure %+v, want kind %s", got.Status, got.Error, got.Failure, failureCredentialRefused)
	}
}

// Antigravity's ACP driver, on a Google sign-in agy refuses: between turns the session says the kind, in one the turn.
func TestAntigravityACPSignedOutSaysTheKind(t *testing.T) {
	for _, inTurn := range []bool{false, true} {
		client, _ := newMockAgyACPClient(t, nil)
		var errors []map[string]interface{}
		var completed []TurnCompleteRequest
		d := &agyACPDriver{
			ctx: context.Background(), job: &ClaimedSession{SessionID: "s-out", Provider: providerAntigravity}, client: client,
			inbox: newInboxPoller(NewTransport("http://127.0.0.1:0", "tok"), "s-out", ""), sessionID: "acp-s1",
			emit: func(typ string, payload map[string]interface{}) {
				if typ == evError {
					errors = append(errors, payload)
				}
			},
			emitFor: func(string, string, map[string]interface{}) {}, setTurn: func(string) {},
			completeTurn: func(req TurnCompleteRequest, _ ...context.Context) error {
				completed = append(completed, req)
				return nil
			},
		}
		if inTurn {
			d.turn = newAgyACPActiveTurn(context.Background(), "t1", "1")
		}
		d.signOut()
		if inTurn {
			if len(completed) != 1 || completed[0].Error != antigravityGoogleSignedOutMessage || completed[0].Failure == nil ||
				completed[0].Failure.Kind != failureCredentialRefused {
				t.Errorf("completions = %+v, want t1 failed with kind %s", completed, failureCredentialRefused)
			}
		} else if len(errors) != 1 || errors[0]["message"] != antigravityGoogleSignedOutMessage || errors[0][failureKindKey] != failureCredentialRefused {
			t.Errorf("errors = %v, want one of kind %s", errors, failureCredentialRefused)
		}
	}
}

func jsonString(t *testing.T, s string) string {
	t.Helper()
	b, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
