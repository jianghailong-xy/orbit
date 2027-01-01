//go:build linux || darwin

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type openCodeStartupEvent struct {
	at      time.Time
	kind    string
	payload map[string]interface{}
}

type openCodeStartupRun struct {
	complete TurnCompleteRequest
	started  time.Time
	elapsed  time.Duration
	events   []openCodeStartupEvent
	stateDir string
	limit    time.Duration
	// limitFrom is when the first-output limit's time began, and limitSaid that limit as the failure words it.
	limitFrom time.Time
	limitSaid string
}

const openCodeStartupTestKey = "sk-fake-SECRET-0123456789"

// runOpenCodeStartupTurn runs one turn of a session against OpenCode with the start-up limits shortened to limit,
// and ends the session. Another session's error is already in the shared log.
func runOpenCodeStartupTurn(t *testing.T, limit time.Duration, model, title string, writeBin func(binDir string), env map[string]string) openCodeStartupRun {
	t.Helper()
	return runOpenCodeStartupTurnFrom(t, false, limit, model, title, writeBin, env)
}

// runSilentOpenCode2 is a turn of the fake OpenCode 2 whose `run` never gives an output event, in the way mode names.
// The first-output limit's time begins when the session id is reported: before that two processes start one after the
// other, which on a busy machine took longer than any limit a test can wait for.
func runSilentOpenCode2(t *testing.T, limit time.Duration, mode string) openCodeStartupRun {
	t.Helper()
	return runOpenCodeStartupTurnFrom(t, true, limit, "opencode/big-pickle", "Start-up limits", writeFakeOpenCode2(t), map[string]string{"FAKE_ATTACH_MODE": mode})
}

func runOpenCodeStartupTurnFrom(t *testing.T, fromID bool, limit time.Duration, model, title string, writeBin func(binDir string), env map[string]string) openCodeStartupRun {
	t.Helper()
	binDir := t.TempDir()
	writeBin(binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	resetOpenCodeVersionCache(t)
	dataDir := t.TempDir()
	t.Setenv("XDG_DATA_HOME", dataDir)
	t.Setenv("OPENCODE_PASSWORD", "")
	writeFakeOpenCodeLog("otherrun", "ERROR", "stream error", `session.id=ses_other error.error="another session's failure"`)

	savedServer, savedID, savedOutput := openCodeServerStartTimeout, openCodeSessionIDTimeout, openCodeFirstOutputTimeout
	openCodeSessionIDTimeout, openCodeFirstOutputTimeout = limit, limit
	if fromID {
		openCodeServerStartTimeout, openCodeSessionIDTimeout = time.Minute, time.Minute
	}
	t.Cleanup(func() {
		openCodeServerStartTimeout, openCodeSessionIDTimeout, openCodeFirstOutputTimeout = savedServer, savedID, savedOutput
	})

	stateDir := t.TempDir()
	agentEnv := map[string]string{
		"FAKE_STATE_DIR":          stateDir,
		"OPENCODE_CONFIG_CONTENT": `{"provider":{"opencode":{"options":{"apiKey":"` + openCodeStartupTestKey + `"}}}}`,
	}
	for k, v := range env {
		agentEnv[k] = v
	}
	job := &ClaimedSession{
		SessionID: "sess-startup",
		Title:     title,
		Agent:     AgentExecConfig{Model: model, PermissionMode: "auto", Env: agentEnv},
	}
	api, inbox := startScriptedInboxServer(t, job.SessionID)
	completed := make(chan TurnCompleteRequest, 4)
	ctx, cancel := context.WithTimeout(context.Background(), limit+time.Minute)
	defer cancel()
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	var mu sync.Mutex
	var events []openCodeStartupEvent
	started := time.Now()
	limitFrom := started
	emit := func(kind string, payload map[string]interface{}) {
		if fromID && kind == evSystem && payload["subtype"] == "init" {
			// The turn reports the id, then starts `run` and reads its limit, one after the other.
			limitFrom = time.Now()
			openCodeFirstOutputTimeout = limitFrom.Sub(started) + limit
		}
		mu.Lock()
		events = append(events, openCodeStartupEvent{time.Now(), kind, payload})
		mu.Unlock()
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		runOpenCodeSessionProcess(ctx, shutdownCtx, NewTransport(api.URL, "token"), job, "", t.TempDir(), t.TempDir(),
			emit, func(string, string, map[string]interface{}) {}, func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
			func(context.Context) bool { return true }, func(error) {})
	}()

	inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "hello"}
	var complete TurnCompleteRequest
	select {
	case complete = <-completed:
	case <-ctx.Done():
		t.Fatal("the turn did not end")
	}
	elapsed := time.Since(started)
	inbox <- RunInboxResponse{TurnID: "end1", Kind: "end"}
	<-done
	mu.Lock()
	defer mu.Unlock()
	return openCodeStartupRun{complete: complete, started: started, elapsed: elapsed, events: append([]openCodeStartupEvent(nil), events...), stateDir: stateDir, limit: limit,
		limitFrom: limitFrom, limitSaid: openCodeSilentFor(openCodeFirstOutputTimeout)}
}

// assertStartupFailure checks a turn ended at its limit, failed with want in its reason, kept the provider
// key and the other session's log out of it, and left none of the processes it started.
func (r openCodeStartupRun) assertStartupFailure(t *testing.T, want ...string) {
	t.Helper()
	c := r.complete
	t.Logf("turn ended after %s: status=%s subtype=%s\n%s", r.elapsed.Round(time.Millisecond), c.Status, c.Subtype, c.Result)
	if c.Status != stFailed || c.Subtype != openCodeStartupSubtype {
		t.Fatalf("turn = %s/%s, want %s/%s", c.Status, c.Subtype, stFailed, openCodeStartupSubtype)
	}
	if took := r.elapsed - r.limitFrom.Sub(r.started); took < r.limit || took > r.limit+10*time.Second {
		t.Errorf("turn ended %s after its limit's time began, want at the %s limit", took, r.limit)
	}
	for _, w := range want {
		if !strings.Contains(c.Result, w) {
			t.Errorf("result lacks %q:\n%s", w, c.Result)
		}
	}
	for _, leak := range []string{openCodeStartupTestKey, "another session's failure"} {
		if strings.Contains(c.Result, leak) {
			t.Errorf("result carries %q:\n%s", leak, c.Result)
		}
	}
	var sawError bool
	for _, ev := range r.events {
		if ev.kind == evError && ev.payload["message"] == c.Result {
			sawError = true
		}
	}
	if !sawError {
		t.Errorf("no error event carries the result")
	}
	r.assertNoProcessLeft(t)
}

// assertCode checks the code the turn and its error event were sent with.
func (r openCodeStartupRun) assertCode(t *testing.T, want string) {
	t.Helper()
	if r.complete.FailureCode != want || r.complete.Admission == nil || !*r.complete.Admission {
		t.Errorf("turn sent with code %q and admission %v, want %q and true", r.complete.FailureCode, r.complete.Admission, want)
	}
	for _, ev := range r.events {
		if code, _ := ev.payload[failureCodeKey].(string); ev.kind == evError && code != want {
			t.Errorf("error event code = %q, want %q", code, want)
		}
	}
}

// assertNoProcessLeft checks every OpenCode the turn started, and the fake's children, are gone.
func (r openCodeStartupRun) assertNoProcessLeft(t *testing.T) {
	t.Helper()
	for _, name := range []string{"hang-pids.log", "serve-pids.log"} {
		raw, _ := os.ReadFile(filepath.Join(r.stateDir, name))
		for _, field := range strings.Fields(string(raw)) {
			if pid, err := strconv.Atoi(field); err == nil {
				waitForPIDDead(t, pid, name+" process")
			}
		}
	}
}

// initEvent is the init event the turn reported, and when.
func (r openCodeStartupRun) initEvent() (string, time.Time) {
	for _, ev := range r.events {
		if ev.kind == evSystem && ev.payload["subtype"] == "init" {
			id, _ := ev.payload["sessionId"].(string)
			return id, ev.at
		}
	}
	return "", time.Time{}
}

// assertInitReportedEarly checks the id was reported although OpenCode gave no output event, which it used to come with.
func (r openCodeStartupRun) assertInitReportedEarly(t *testing.T) string {
	t.Helper()
	id, _ := r.initEvent()
	if !strings.HasPrefix(id, "ses_") {
		t.Fatalf("init sessionId = %q, want the session created through the private server", id)
	}
	if r.complete.RuntimeSessionID != id {
		t.Errorf("turn runtimeSessionId = %q, want %q", r.complete.RuntimeSessionID, id)
	}
	return id
}

func writeFakeOpenCode2(t *testing.T) func(string) {
	return func(binDir string) { writeFakeOpenCode2Bin(t, binDir) }
}

// (a) OpenCode 2 stays silent: the id is reported at once, and the turn fails at the first-output limit.
func TestOpenCode2SilentTurnFailsAtFirstOutputLimit(t *testing.T) {
	r := runSilentOpenCode2(t, 2*time.Second, "silent")
	r.assertStartupFailure(t, "OpenCode started but gave no output for "+r.limitSaid+", so Orbit stopped it.", "Its last log lines:")
	r.assertCode(t, failureCodeEngineStartTimeout)
	id := r.assertInitReportedEarly(t)
	if !strings.Contains(r.complete.Result, "--session="+id) {
		t.Errorf("log lines lack the turn's own run:\n%s", r.complete.Result)
	}
}

// (b) OpenCode 2 writes only to its error output: each line is shown as it arrives, and the failure carries it.
// The limit leaves a busy machine time to start `run` and for the line to be held (openCodeAttachStderrHold).
func TestOpenCode2StderrOnlyTurnFailsWithItsErrorOutput(t *testing.T) {
	const said = "Error: fake provider refused the request: model fake/none does not exist"
	r := runSilentOpenCode2(t, 10*time.Second, "stderr_only")
	r.assertStartupFailure(t, "gave no output for "+r.limitSaid, "Its error output:\n  "+said)
	r.assertInitReportedEarly(t)
	var shownAt time.Time
	for _, ev := range r.events {
		if line, _ := ev.payload["stderr"].(string); strings.Contains(line, said) {
			shownAt = ev.at
			break
		}
	}
	if shownAt.IsZero() || shownAt.Sub(r.limitFrom) >= r.limit {
		t.Errorf("error output shown %v after the limit's time began, want as it arrived, before the limit", shownAt.Sub(r.limitFrom))
	}
}

// (c) OpenCode 2 logs a provider quota error and hangs: the failure leads with that error, without the key, and keeps
// the free-model code the clients offer the next free model on.
func TestOpenCode2QuotaErrorThenHangFailsWithTheLoggedError(t *testing.T) {
	r := runSilentOpenCode2(t, 2*time.Second, "quota_hang")
	r.assertStartupFailure(t, "gave no output for "+r.limitSaid, "Last error it logged: AI_APICallError: Free usage limit reached", "[redacted]")
	r.assertCode(t, "") // the error it logged is the cause, not the limit
	r.assertInitReportedEarly(t)
	for _, ev := range r.events {
		if ev.kind == evError && ev.payload["code"] != freeModelUnavailableCode {
			t.Errorf("error event code = %v, want %s", ev.payload["code"], freeModelUnavailableCode)
		}
	}
}

// OpenCode 2's private server never answers the session create: the turn fails at the id limit, before any `run`.
func TestOpenCode2SessionCreateHangFailsAtIDLimit(t *testing.T) {
	r := runOpenCodeStartupTurn(t, 2*time.Second, "opencode/big-pickle", "Start-up limits", writeFakeOpenCode2(t), map[string]string{"FAKE_SESSION_CREATE_MODE": "hang"})
	r.assertStartupFailure(t, "OpenCode did not create its session within 2 seconds, so Orbit stopped it.")
	r.assertCode(t, failureCodeEngineStartTimeout)
	if runs := readFakeRunRecords(t, r.stateDir); len(runs) != 0 {
		t.Errorf("run invocations = %d, want none", len(runs))
	}
}

// OpenCode 1 has no session create: only the first-output limit applies, and the log lines are found by the
// session's directory.
func TestOpenCode1QuotaErrorThenHangFailsAtFirstOutputLimit(t *testing.T) {
	script := `case "$1" in --version) echo 1.19.6; exit 0;; esac
echo $$ >> "$FAKE_STATE_DIR/hang-pids.log"
mkdir -p "$XDG_DATA_HOME/opencode/log"
now() { date -u +%Y-%m-%dT%H:%M:%S.000Z; }
printf 'timestamp=%s level=INFO run=fake1x message="creating instance" directory=%s\n' "$(now)" "$PWD" >> "$XDG_DATA_HOME/opencode/log/opencode.log"
printf 'timestamp=%s level=ERROR run=fake1x message="stream error" session.id=ses_1x error.error="AI_APICallError: Free usage limit reached"\n' "$(now)" >> "$XDG_DATA_HOME/opencode/log/opencode.log"
sleep 300 &
echo $! >> "$FAKE_STATE_DIR/hang-pids.log"
wait`
	r := runOpenCodeStartupTurn(t, 2*time.Second, "opencode/big-pickle", "Start-up limits", func(binDir string) { writeFakeBin(t, binDir, providerOpenCode, script) }, nil)
	r.assertStartupFailure(t, "gave no output for 2 seconds", "Last error it logged: AI_APICallError: Free usage limit reached")
	if id, _ := r.initEvent(); id != "" {
		t.Errorf("OpenCode 1 reported init %q with no output", id)
	}
}

// TestOpenCodeRealBinaryStartupLimits runs the start-up cases against real OpenCode binaries and a dummy
// OpenAI-compatible provider, with the limits shortened to 20 seconds. OpenCode 2.x (ORBIT_TEST_OPENCODE2_BIN):
//   - silent: the provider accepts every request and never answers;
//   - stderr_only: the same, with OPENCODE_PRINT_LOGS=1, so OpenCode writes its log to its error output and nothing
//     to its output;
//   - quota_refused: the provider refuses every request with OpenCode Zen's quota error, which 2.x reports at once;
//   - title_quota_then_hang: the session has no title, the provider refuses the title request with that error and
//     never answers the turn's own request; 2.x logs nothing about the refusal.
//
// OpenCode 1.x (ORBIT_TEST_OPENCODE1_BIN):
//   - quota_then_hang: the provider refuses every request with that error; 1.x logs each refusal and retries without
//     a word on its output, the failure the runtime-not-initialized plan found in session gZnC.
func TestOpenCodeRealBinaryStartupLimits(t *testing.T) {
	const limit = 20 * time.Second
	const quota = `{"error":{"message":"Free usage limit reached","type":"rate_limit","code":"rate_limit_exceeded"}}`
	for _, tc := range []struct {
		name, binEnv, title string
		refuse              func(body []byte) bool
		env                 map[string]string
		startup             bool
		want                []string
	}{
		{"2x/silent", "ORBIT_TEST_OPENCODE2_BIN", "Silent", nil, nil, true,
			[]string{"gave no output for 20 seconds", "Its last log lines:"}},
		{"2x/stderr_only", "ORBIT_TEST_OPENCODE2_BIN", "Stderr only", nil, map[string]string{"OPENCODE_PRINT_LOGS": "1"}, true,
			[]string{"gave no output for 20 seconds", "Its error output:\n  timestamp="}},
		{"2x/quota_refused", "ORBIT_TEST_OPENCODE2_BIN", "Quota refused", func([]byte) bool { return true }, nil, false,
			[]string{"Free usage limit reached"}},
		{"2x/title_quota_then_hang", "ORBIT_TEST_OPENCODE2_BIN", "", func(body []byte) bool { return bytes.Contains(body, []byte("You name conversations")) }, nil, true,
			[]string{"gave no output for 20 seconds", "Its last log lines:"}},
		{"1x/quota_then_hang", "ORBIT_TEST_OPENCODE1_BIN", "Quota then hang", func([]byte) bool { return true }, nil, true,
			[]string{"gave no output for 20 seconds", "Last error it logged: AI_APICallError: Free usage limit reached"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			realBin := strings.TrimSpace(os.Getenv(tc.binEnv))
			if realBin == "" {
				t.Skip("set " + tc.binEnv + " to run this case against a real OpenCode")
			}
			home := t.TempDir()
			t.Setenv("HOME", home)
			t.Setenv("XDG_CACHE_HOME", filepath.Join(home, ".cache"))
			t.Setenv("XDG_STATE_HOME", filepath.Join(home, ".local", "state"))
			var requests atomic.Int32
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				n := requests.Add(1)
				refused := tc.refuse != nil && tc.refuse(body)
				t.Logf("provider: request %d %s refused=%v: %.100q", n, r.URL.Path, refused, body)
				if refused {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusTooManyRequests)
					_, _ = w.Write([]byte(quota))
					return
				}
				<-r.Context().Done()
			}))
			defer provider.Close()
			defer provider.CloseClientConnections()
			config, _ := json.Marshal(map[string]interface{}{"provider": map[string]interface{}{"mock": map[string]interface{}{
				"npm": "@ai-sdk/openai-compatible", "name": "Mock",
				"options": map[string]interface{}{"baseURL": provider.URL + "/v1", "apiKey": openCodeStartupTestKey},
				"models":  map[string]interface{}{"mock-model": map[string]interface{}{"name": "Mock Model"}},
			}}})
			env := map[string]string{"OPENCODE_CONFIG_CONTENT": string(config)}
			for k, v := range tc.env {
				env[k] = v
			}
			// The wrapper records every OpenCode it starts, then is that OpenCode.
			wrap := func(binDir string) {
				writeFakeBin(t, binDir, providerOpenCode, `echo $$ >> "$FAKE_STATE_DIR/hang-pids.log"
exec `+shellQuote(realBin)+` "$@"`)
			}
			r := runOpenCodeStartupTurn(t, limit, "mock/mock-model", tc.title, wrap, env)
			if tc.startup {
				r.assertStartupFailure(t, tc.want...)
			} else {
				r.assertRefusedAtOnce(t, tc.want...)
			}
			if strings.HasPrefix(tc.name, "2x/") {
				r.assertInitReportedEarly(t)
			}
			if tc.name == "2x/stderr_only" {
				var shown int
				for _, ev := range r.events {
					if _, ok := ev.payload["stderr"].(string); ok && ev.at.Sub(r.started) < limit {
						shown++
					}
				}
				if shown == 0 {
					t.Errorf("no error output shown before the limit")
				}
			}
		})
	}
}

// assertRefusedAtOnce checks a turn OpenCode failed itself failed before the limit with want in its reason, and left
// none of the processes it started.
func (r openCodeStartupRun) assertRefusedAtOnce(t *testing.T, want ...string) {
	t.Helper()
	c := r.complete
	t.Logf("turn ended after %s: status=%s subtype=%s\n%s", r.elapsed.Round(time.Millisecond), c.Status, c.Subtype, c.Result)
	if c.Status != stFailed || c.Subtype == openCodeStartupSubtype || r.elapsed >= r.limit {
		t.Fatalf("turn = %s/%s after %s, want OpenCode's own failure before the %s limit", c.Status, c.Subtype, r.elapsed, r.limit)
	}
	for _, w := range want {
		if !strings.Contains(c.Result, w) {
			t.Errorf("result lacks %q:\n%s", w, c.Result)
		}
	}
	r.assertNoProcessLeft(t)
}
