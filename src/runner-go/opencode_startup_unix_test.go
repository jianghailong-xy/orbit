//go:build linux || darwin

package main

import (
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
}

const openCodeStartupTestKey = "sk-fake-SECRET-0123456789"

// runOpenCodeStartupTurn runs one turn of a session against OpenCode with the start-up limits shortened to limit,
// and ends the session. Another session's error is already in the shared log.
func runOpenCodeStartupTurn(t *testing.T, limit time.Duration, model string, writeBin func(binDir string), env map[string]string) openCodeStartupRun {
	t.Helper()
	binDir := t.TempDir()
	writeBin(binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	resetOpenCodeVersionCache(t)
	dataDir := t.TempDir()
	t.Setenv("XDG_DATA_HOME", dataDir)
	t.Setenv("OPENCODE_PASSWORD", "")
	writeFakeOpenCodeLog("otherrun", "ERROR", "stream error", `session.id=ses_other error.error="another session's failure"`)

	savedID, savedOutput := openCodeSessionIDTimeout, openCodeFirstOutputTimeout
	openCodeSessionIDTimeout, openCodeFirstOutputTimeout = limit, limit
	t.Cleanup(func() { openCodeSessionIDTimeout, openCodeFirstOutputTimeout = savedID, savedOutput })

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
		Title:     "Start-up limits",
		Agent:     AgentExecConfig{Model: model, PermissionMode: "auto", Env: agentEnv},
	}
	api, inbox := startScriptedInboxServer(t, job.SessionID)
	completed := make(chan TurnCompleteRequest, 4)
	ctx, cancel := context.WithTimeout(context.Background(), limit+30*time.Second)
	defer cancel()
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	var mu sync.Mutex
	var events []openCodeStartupEvent
	emit := func(kind string, payload map[string]interface{}) {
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

	started := time.Now()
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
	return openCodeStartupRun{complete: complete, started: started, elapsed: elapsed, events: append([]openCodeStartupEvent(nil), events...), stateDir: stateDir, limit: limit}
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
	if r.elapsed < r.limit || r.elapsed > r.limit+10*time.Second {
		t.Errorf("turn ended after %s, want at the %s limit", r.elapsed, r.limit)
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

func (r openCodeStartupRun) assertInitReportedEarly(t *testing.T) string {
	t.Helper()
	id, at := r.initEvent()
	if !strings.HasPrefix(id, "ses_created_") {
		t.Fatalf("init sessionId = %q, want the session created through the private server", id)
	}
	if at.Sub(r.started) > time.Second {
		t.Errorf("init reported %s after the turn started, want before OpenCode's first output", at.Sub(r.started))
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
	r := runOpenCodeStartupTurn(t, 2*time.Second, "opencode/big-pickle", writeFakeOpenCode2(t), map[string]string{"FAKE_ATTACH_MODE": "silent"})
	r.assertStartupFailure(t, "OpenCode started but gave no output for 2 seconds, so Orbit stopped it.", "Its last log lines:")
	id := r.assertInitReportedEarly(t)
	if !strings.Contains(r.complete.Result, "--session="+id) {
		t.Errorf("log lines lack the turn's own run:\n%s", r.complete.Result)
	}
}

// (b) OpenCode 2 writes only to its error output: each line is shown as it arrives, and the failure carries it.
func TestOpenCode2StderrOnlyTurnFailsWithItsErrorOutput(t *testing.T) {
	const said = "Error: fake provider refused the request: model fake/none does not exist"
	r := runOpenCodeStartupTurn(t, 2*time.Second, "opencode/big-pickle", writeFakeOpenCode2(t), map[string]string{"FAKE_ATTACH_MODE": "stderr_only"})
	r.assertStartupFailure(t, "gave no output for 2 seconds", "Its error output:\n  "+said)
	r.assertInitReportedEarly(t)
	var shownAt time.Time
	for _, ev := range r.events {
		if line, _ := ev.payload["stderr"].(string); strings.Contains(line, said) {
			shownAt = ev.at
			break
		}
	}
	if shownAt.IsZero() || shownAt.Sub(r.started) >= r.limit {
		t.Errorf("error output shown at %v after start, want as it arrived, before the limit", shownAt.Sub(r.started))
	}
}

// (c) OpenCode 2 logs a provider quota error and hangs: the failure leads with that error, without the key, and keeps
// the free-model code the clients offer the next free model on.
func TestOpenCode2QuotaErrorThenHangFailsWithTheLoggedError(t *testing.T) {
	r := runOpenCodeStartupTurn(t, 2*time.Second, "opencode/big-pickle", writeFakeOpenCode2(t), map[string]string{"FAKE_ATTACH_MODE": "quota_hang"})
	r.assertStartupFailure(t, "gave no output for 2 seconds", "Last error it logged: AI_APICallError: Free usage limit reached", "[redacted]")
	r.assertInitReportedEarly(t)
	for _, ev := range r.events {
		if ev.kind == evError && ev.payload["code"] != freeModelUnavailableCode {
			t.Errorf("error event code = %v, want %s", ev.payload["code"], freeModelUnavailableCode)
		}
	}
}

// OpenCode 2's private server never answers the session create: the turn fails at the id limit, before any `run`.
func TestOpenCode2SessionCreateHangFailsAtIDLimit(t *testing.T) {
	r := runOpenCodeStartupTurn(t, 2*time.Second, "opencode/big-pickle", writeFakeOpenCode2(t), map[string]string{"FAKE_SESSION_CREATE_MODE": "hang"})
	r.assertStartupFailure(t, "OpenCode did not create its session within 2 seconds, so Orbit stopped it.")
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
	r := runOpenCodeStartupTurn(t, 2*time.Second, "opencode/big-pickle", func(binDir string) { writeFakeBin(t, binDir, providerOpenCode, script) }, nil)
	r.assertStartupFailure(t, "gave no output for 2 seconds", "Last error it logged: AI_APICallError: Free usage limit reached")
	if id, _ := r.initEvent(); id != "" {
		t.Errorf("OpenCode 1 reported init %q with no output", id)
	}
}

// TestOpenCode2RealBinaryStartupLimits runs the three start-up cases against a real OpenCode 2.x binary (set
// ORBIT_TEST_OPENCODE2_BIN) and a dummy OpenAI-compatible provider, with the limits shortened to 20 seconds:
//   - silent: the provider accepts every request and never answers;
//   - stderr_only: the same, with OPENCODE_PRINT_LOGS=1, so OpenCode writes its log to its error output and nothing
//     to its output;
//   - quota_hang: the provider refuses the first request with OpenCode Zen's quota error and never answers the rest.
func TestOpenCode2RealBinaryStartupLimits(t *testing.T) {
	realBin := strings.TrimSpace(os.Getenv("ORBIT_TEST_OPENCODE2_BIN"))
	if realBin == "" {
		t.Skip("set ORBIT_TEST_OPENCODE2_BIN to run the start-up limits against a real OpenCode 2.x")
	}
	const limit = 20 * time.Second
	for _, tc := range []struct {
		mode string
		env  map[string]string
		want []string
	}{
		{"silent", nil, []string{"gave no output for 20 seconds", "Its last log lines:"}},
		{"stderr_only", map[string]string{"OPENCODE_PRINT_LOGS": "1"}, []string{"gave no output for 20 seconds", "Its error output:\n  timestamp="}},
		{"quota_hang", nil, []string{"gave no output for 20 seconds", "Free usage limit reached"}},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			home := t.TempDir()
			t.Setenv("HOME", home)
			t.Setenv("XDG_CACHE_HOME", filepath.Join(home, ".cache"))
			t.Setenv("XDG_STATE_HOME", filepath.Join(home, ".local", "state"))
			var requests atomic.Int32
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.ReadAll(r.Body)
				n := requests.Add(1)
				t.Logf("provider: request %d %s %s", n, r.Method, r.URL.Path)
				if tc.mode == "quota_hang" && n == 1 {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusTooManyRequests)
					_, _ = w.Write([]byte(`{"error":{"message":"Free usage limit reached","type":"rate_limit","code":"rate_limit_exceeded"}}`))
					return
				}
				<-r.Context().Done()
			}))
			defer provider.CloseClientConnections()
			defer provider.Close()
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
			r := runOpenCodeStartupTurn(t, limit, "mock/mock-model", wrap, env)
			r.assertStartupFailure(t, tc.want...)
			r.assertInitReportedEarly(t)
			if tc.mode == "stderr_only" {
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
