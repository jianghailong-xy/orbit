package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

func newCodexStartupPipe(t *testing.T) *fakeCodexAppServer {
	t.Helper()
	fake := newFakeCodexAppServer(t)
	// close() reaps the process too. This fake owns pipes without an OS child.
	fake.app.cmd = &exec.Cmd{}
	fake.app.cancel = func() { _ = fake.out.Close() }
	return fake
}

func TestCodexStartupTwoFiveMinuteTimeouts(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		_, timing, err := startReadyCodexAppServer(t.Context(), "hung", codexStateSelection{}, func() (*codexAppServer, error) {
			return newCodexStartupPipe(t).app, nil // reads initialize and never answers
		})
		if !errors.Is(err, context.DeadlineExceeded) || timing != (codexStartupTiming{handshake: 10 * time.Minute, attempts: 2}) {
			t.Fatalf("two hung starts = %+v, %v", timing, err)
		}
	})
}

func TestCodexStartupPartitionWait(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	state := codexStateSelection{Shared: true, Partition: codexStatePartition("test")}
	path, err := codexStateInitLockPath(state.Partition)
	if err != nil {
		t.Fatal(err)
	}
	holdPartition := func(t *testing.T) func() {
		t.Helper()
		unlock, err := acquireCodexStateInitFileLock(t.Context(), path)
		if err != nil {
			t.Fatal(err)
		}
		return unlock
	}

	t.Run("cancelled while queued", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			defer holdPartition(t)()
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			time.AfterFunc(10*time.Second, cancel)
			_, timing, err := startReadyCodexAppServer(ctx, "cancelled", state, func() (*codexAppServer, error) {
				t.Fatal("spawned after cancellation in the lock queue")
				return nil, nil
			})
			if !errors.Is(err, context.Canceled) || timing != (codexStartupTiming{lockWait: 10 * time.Second}) {
				t.Fatalf("cancelled start = %+v, %v", timing, err)
			}
		})
	})

	t.Run("40s wait then 4m50s handshake", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			unlock := holdPartition(t)
			defer unlock()
			time.AfterFunc(40*time.Second, unlock)
			const answerAfter = 4*time.Minute + 50*time.Second
			app, timing, err := startReadyCodexAppServer(t.Context(), "slow", state, func() (*codexAppServer, error) {
				fake := newCodexStartupPipe(t)
				go func() {
					request := fake.take("initialize")
					select {
					case <-time.After(answerAfter):
						fake.answer(request, map[string]interface{}{})
					case <-fake.app.done:
					}
				}()
				return fake.app, nil
			})
			if err != nil {
				t.Fatal(err)
			}
			defer app.close()
			if timing.lockWait < 40*time.Second || timing.lockWait > 40*time.Second+100*time.Millisecond ||
				timing.handshake != answerAfter || timing.attempts != 1 {
				t.Fatalf("startup timing = %+v", timing)
			}
		})
	})
}

// Exercise the session boundary too: the first user message is already in the inbox when the
// process starts. A transient handshake failure must never reach the control plane as an error.
func TestCodexStartupSession(t *testing.T) {
	if codexConnectionInitTimeout != 5*time.Minute {
		t.Fatalf("production handshake deadline = %s", codexConnectionInitTimeout)
	}
	// On Windows the runner asks Codex once whether its sandbox starts (`codex sandbox ...`), and the fake records that
	// process beside the app-servers counted here.
	sandboxStarts := codexUnelevatedSandboxStarts
	codexUnelevatedSandboxStarts = func() bool { return false }
	t.Cleanup(func() { codexUnelevatedSandboxStarts = sandboxStarts })
	for _, tc := range []struct {
		name, fault, status string
		attempts            int
	}{
		{"hang once then answer", "hang once", stSucceeded, 2},
		{"hang twice", "hang", stFailed, 2},
		{"process exits", "exit", stFailed, 1},
		{"cancel during initialize", "hang", stCancelled, 1},
		{"shutdown during initialize", "hang", stCancelled, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.attempts == 2 {
				saved := codexConnectionInitTimeout
				codexConnectionInitTimeout = 4 * time.Second
				t.Cleanup(func() { codexConnectionInitTimeout = saved })
			}
			fake := newFakeCodexBinary(t, nil, nil)
			testShellScriptLauncher(t, filepath.Join(fake.bin, "codex"))
			fake.useAsRunnerDefault(t)
			fake.answerSessionsWith(t)
			fake.answerTurnsWith(t, codexCompletedAttempt("queued message answered"))
			if err := os.WriteFile(filepath.Join(fake.dir, "initialize-fault"), []byte(tc.fault), 0o600); err != nil {
				t.Fatal(err)
			}

			var ready atomic.Bool
			queue := make(chan string, 2)
			queue <- `{"kind":"message","turnId":"queued","content":"already queued"}`
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if !strings.Contains(r.URL.Path, "/inbox") {
					fmt.Fprint(w, "{}")
					return
				}
				if !ready.Load() {
					t.Error("runner requested the queued message before init")
				}
				select {
				case body := <-queue:
					fmt.Fprint(w, body)
				case <-r.Context().Done():
				}
			}))
			defer server.Close()

			// This outer guard includes filesystem setup and process-tree teardown on a busy runner.
			ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
			defer cancel()
			shutdownCtx, shutdown := context.WithCancel(t.Context())
			defer shutdown()
			var init, failure map[string]interface{}
			emit := func(kind string, p map[string]interface{}) {
				switch {
				case kind == evSystem && p["subtype"] == "init":
					init = p
					ready.Store(true)
				case kind == evError:
					if failure != nil {
						t.Error("multiple terminal errors during startup")
					}
					failure = p
				case tc.status == stCancelled && p["stderr"] == "fake Codex waiting in initialize\n":
					if tc.name == "shutdown during initialize" {
						shutdown()
					} else {
						cancel()
					}
				}
			}
			// Isolated credentials keep the independent shared-state bootstrap out of this session.
			job := &ClaimedSession{SessionID: "startup-test", Provider: providerCodex, Agent: AgentExecConfig{
				Provider: providerCodex, Env: map[string]string{"OPENAI_API_KEY": "test"},
			}}
			var completed []TurnCompleteRequest
			log := captureLogs(t, func() {
				status, ended, _ := runCodexAppServerSessionProcess(ctx, shutdownCtx, NewTransport(server.URL, "test"), job,
					"", t.TempDir(), t.TempDir(), emit, func(string, string, map[string]interface{}) {}, func(string) {}, false, nil, nil,
					func(req TurnCompleteRequest, _ ...context.Context) error {
						completed = append(completed, req)
						queue <- `{"kind":"end","turnId":"end"}`
						return nil
					}, func(context.Context) bool { return true }, func(error) {})
				if status != tc.status || !ended || errors.Is(ctx.Err(), context.DeadlineExceeded) {
					t.Errorf("session ended = %v, status = %s, ctx = %v", ended, status, ctx.Err())
				}
			})
			spawns := len(fake.spawns(t))
			_, summary, _ := strings.Cut(log, "session "+job.SessionID+" codex app-server startup ")
			var lockMS, handshakeMS int64
			var attempts int
			if _, err := fmt.Sscanf(summary, "lockWaitMs=%d handshakeMs=%d attempts=%d", &lockMS, &handshakeMS, &attempts); err != nil {
				t.Fatalf("missing startup timing in runner log:\n%s", log)
			}
			t.Logf("processes=%d handshakeMs=%d init=%v finalError=%v queued=%d completed=%d", spawns, handshakeMS, init, failure["detail"], len(queue), len(completed))
			if spawns != tc.attempts || attempts != spawns || lockMS != 0 {
				t.Errorf("spawns = %d, want %d; runner log:\n%s", spawns, tc.attempts, log)
			}
			if tc.status == stSucceeded {
				if failure != nil || init["attempts"] != attempts || init["lockWaitMs"] != lockMS || init["handshakeMs"] != handshakeMS {
					t.Fatalf("init = %v, error = %v", init, failure)
				}
				if handshakeMS < codexConnectionInitTimeout.Milliseconds() {
					t.Errorf("handshake total %d ms missed the first timeout", handshakeMS)
				}
				if len(completed) != 1 || completed[0].TurnID != "queued" || completed[0].Status != stSucceeded ||
					completed[0].Result != "queued message answered" {
					t.Errorf("queued turn completions = %+v", completed)
				}
				return
			}
			if init != nil || len(completed) != 0 || len(queue) != 1 {
				t.Errorf("init = %v, completions = %v, queued = %d", init, completed, len(queue))
			}
			if tc.status == stCancelled {
				if failure != nil {
					t.Errorf("emitted a failure for cancellation: %v", failure)
				}
				return
			}
			want := "failed to initialize codex app-server: codex app-server closed"
			// A start that ran out of time is ENGINE_START_TIMEOUT (failure_code.go), a process that exited ENGINE_EXITED.
			wantCode := failureCodeEngineExited
			if tc.fault == "hang" {
				want = "failed to initialize codex app-server: context deadline exceeded"
				wantCode = failureCodeEngineStartTimeout
				if handshakeMS < 2*codexConnectionInitTimeout.Milliseconds() {
					t.Errorf("two hung attempts spent only %d ms handshaking", handshakeMS)
				}
			}
			if failure["detail"] != want || failure["message"] != want {
				t.Errorf("final error = %v, want %q", failure, want)
			}
			if failure[failureCodeKey] != wantCode {
				t.Errorf("failure code = %v, want %v", failure[failureCodeKey], wantCode)
			}
		})
	}
}

// The whole session, to the run's last word: a start that timed out twice ends the run FAILED through /finalize, with
// the code and with `admission` true, because the engine never produced anything. That pair is what the control plane
// reads to send the waiting message once more (failure_code.go runStartAdmission).
func TestCodexStartTimeoutFinalizeSaysNothingRan(t *testing.T) {
	saved := codexConnectionInitTimeout
	codexConnectionInitTimeout = 2 * time.Second
	t.Cleanup(func() { codexConnectionInitTimeout = saved })
	fake := newFakeCodexBinary(t, nil, nil)
	testShellScriptLauncher(t, filepath.Join(fake.bin, "codex"))
	fake.useAsRunnerDefault(t)
	fake.answerSessionsWith(t)
	if err := os.WriteFile(filepath.Join(fake.dir, "initialize-fault"), []byte("hang"), 0o600); err != nil {
		t.Fatal(err)
	}

	api := newRunnerStopControlPlane()
	api.inbox = []RunInboxResponse{{TurnID: "queued", Kind: "message", Content: "already queued"}}
	job := &ClaimedSession{SessionID: "start-timeout", Provider: providerCodex, Agent: AgentExecConfig{
		Provider: providerCodex, Env: map[string]string{"OPENAI_API_KEY": "test"},
	}}
	s := superviseUntilRunnerStop(t, job, true, api)
	s.awaitReturn(t, 2*time.Minute)

	api.mu.Lock()
	finalizes, completions := api.finalizes, api.completions
	api.mu.Unlock()
	if len(completions) != 0 {
		t.Errorf("turn completions = %+v, want none: the engine never took the message", completions)
	}
	if len(finalizes) != 1 {
		t.Fatalf("finalizes = %+v, want one", finalizes)
	}
	end := finalizes[0]
	if end.Status != stFailed || end.FailureCode != failureCodeEngineStartTimeout {
		t.Errorf("finalize = %s with code %q, want %s with %q", end.Status, end.FailureCode, stFailed, failureCodeEngineStartTimeout)
	}
	if end.Admission == nil || !*end.Admission {
		t.Errorf("finalize admission = %v, want true: nothing ran", end.Admission)
	}
}
