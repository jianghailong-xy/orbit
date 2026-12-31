package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// A turn that leaves a background shell running (opencode_background.go), through the real session loop. Each case
// runs against the fake OpenCode 2, which waits for the shell as `opencode run` does, and against real OpenCode 2
// binaries with a stand-in model on loopback when ORBIT_TEST_OPENCODE2_BIN names them (os.PathListSeparator between).
//
// The prompt says what the turn does: "serve" starts a shell that never ends, "build" one that ends after 6 seconds,
// anything else none; "limit" makes the provider refuse the turn's last model request with its usage limit.

const openCodeLimitMessage = "Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models."

// openCodeFreeLimitEvent is the error event `opencode run --format json` 2.7.0 prints for Zen's 429, recorded against a
// loopback provider that answered with that body and `Retry-After: 3780`.
const openCodeFreeLimitEvent = `{"type":"error","timestamp":1798673284741,"sessionID":"ses_fail","error":{"type":"provider.free-limit","message":"Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.","status":429,"response":{"body":"{\"type\":\"error\",\"error\":{\"type\":\"FreeUsageLimitError\",\"message\":\"Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go\"}}"},"retryAfterMs":3780000}}`

// openCodeTurnEndsWithin is how soon a turn has to be reported, counted from OpenCode's own end of it.
const openCodeTurnEndsWithin = 8 * time.Second

func fakeBackgroundCommand(prompt string) string {
	switch {
	case strings.Contains(prompt, "serve"):
		return "echo $$ > bg.pid; exec sleep 600"
	case strings.Contains(prompt, "build"):
		return "echo $$ > bg.pid; sleep 6; echo built"
	}
	return ""
}

// serveFakeOpenCodeBackground adds what `run` and the runner read of background shells: the shell starts as a child of
// the server, and the session's messages hold the outcome last recorded.
func serveFakeOpenCodeBackground(mux *http.ServeMux) {
	var mu sync.Mutex
	idle := map[string]interface{}{}
	mux.HandleFunc("/fake/shell", func(w http.ResponseWriter, r *http.Request) {
		command, _ := io.ReadAll(r.Body)
		cmd := exec.Command("sh", "-c", string(command))
		_ = cmd.Start()
		_ = cmd.Wait()
	})
	mux.HandleFunc("/fake/idle", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		idle = map[string]interface{}{}
		_ = json.NewDecoder(r.Body).Decode(&idle)
	})
	mux.HandleFunc("/api/session/{id}/message", func(w http.ResponseWriter, r *http.Request) {
		if _, _, ok := r.BasicAuth(); !ok {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		mu.Lock()
		defer mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"data": []interface{}{idle, map[string]interface{}{"type": "assistant"}}})
	})
}

func runFakeOpenCodeBackground(serverURL, sessionID, prompt string) int {
	say := func(kind string, fields map[string]interface{}) {
		fields["type"], fields["sessionID"], fields["timestamp"] = kind, sessionID, time.Now().UnixMilli()
		raw, _ := json.Marshal(fields)
		fmt.Println(string(raw))
	}
	part := func(kind string, fields map[string]interface{}) { say(kind, map[string]interface{}{"part": fields}) }
	reply := func(text string) {
		part("step_start", map[string]interface{}{})
		part("text", map[string]interface{}{"text": text})
		part("step_finish", map[string]interface{}{"reason": "stop"})
	}
	record := func(idle map[string]interface{}) {
		idle["type"] = "idle"
		raw, _ := json.Marshal(idle)
		if resp, err := http.Post(serverURL+"/fake/idle", "application/json", strings.NewReader(string(raw))); err == nil {
			resp.Body.Close()
		}
	}
	command := fakeBackgroundCommand(prompt)
	shell := make(chan struct{})
	if command != "" {
		part("step_start", map[string]interface{}{})
		go func() {
			defer close(shell)
			if resp, err := http.Post(serverURL+"/fake/shell", "text/plain", strings.NewReader(command)); err == nil {
				resp.Body.Close()
			}
		}()
		part("tool_use", map[string]interface{}{"tool": "shell", "id": "call_1", "state": map[string]interface{}{"status": "completed"}})
		part("step_finish", map[string]interface{}{"reason": "tool-calls"})
	}
	failure := map[string]interface{}{"type": "provider.free-limit", "message": openCodeLimitMessage, "status": 429}
	failed := strings.Contains(prompt, "limit")
	if failed {
		part("step_start", map[string]interface{}{})
		record(map[string]interface{}{"outcome": "failed", "error": failure})
	} else {
		record(map[string]interface{}{"outcome": "succeeded"})
	}
	wait := func() {
		say("background_wait", map[string]interface{}{"jobs": []interface{}{map[string]interface{}{"id": "sh_1", "kind": "shell", "title": command}}})
	}
	// OpenCode 2.6.7 can say that it waits before it prints the turn's last reply.
	early := !failed && strings.Contains(prompt, "serve")
	if early {
		part("step_start", map[string]interface{}{})
		wait()
		time.Sleep(300 * time.Millisecond)
		part("text", map[string]interface{}{"text": "answer to " + prompt})
		part("step_finish", map[string]interface{}{"reason": "stop"})
	} else if !failed {
		reply("answer to " + prompt)
	}
	if command != "" {
		if !early {
			wait()
		}
		<-shell
		reply("woken after " + prompt)
	}
	if failed {
		say("error", map[string]interface{}{"error": failure})
		return 1
	}
	return 0
}

// startOpenCodeStandInModel is an OpenAI-compatible model that plays the prompts above for a real OpenCode.
func startOpenCodeStandInModel(t *testing.T) string {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []struct {
				Role    string      `json:"role"`
				Content interface{} `json:"content"`
			} `json:"messages"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		prompt, last, woken := "", "", false
		for _, m := range req.Messages {
			raw, _ := json.Marshal(m.Content)
			last = m.Role
			if m.Role == "user" {
				if woken = strings.Contains(string(raw), "background-result"); !woken {
					prompt = strings.Trim(string(raw), `"`)
					if parts, ok := m.Content.([]interface{}); ok && len(parts) > 0 {
						prompt = firstString(mapValue(parts[0]), "text")
					}
				}
			}
		}
		delta, finish := map[string]interface{}{"role": "assistant", "content": "answer to " + prompt}, "stop"
		command := fakeBackgroundCommand(prompt)
		switch {
		case woken:
			delta["content"] = "woken after " + prompt
		case command != "" && last != "tool":
			args, _ := json.Marshal(map[string]interface{}{"command": command, "background": true, "description": "bg"})
			delta = map[string]interface{}{"role": "assistant", "tool_calls": []interface{}{map[string]interface{}{
				"index": 0, "id": "call_1", "type": "function", "function": map[string]interface{}{"name": "shell", "arguments": string(args)}}}}
			finish = "tool_calls"
		case strings.Contains(prompt, "limit"):
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, `{"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached"}}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, choice := range []map[string]interface{}{{"index": 0, "delta": delta}, {"index": 0, "delta": map[string]interface{}{}, "finish_reason": finish}} {
			raw, _ := json.Marshal(map[string]interface{}{"id": "c", "object": "chat.completion.chunk", "created": 1, "model": "mock-model",
				"choices": []interface{}{choice}, "usage": map[string]interface{}{"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}})
			_, _ = fmt.Fprintf(w, "data: %s\n\n", raw)
		}
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(srv.Close)
	config, _ := json.Marshal(map[string]interface{}{"provider": map[string]interface{}{"mock": map[string]interface{}{
		"npm": "@ai-sdk/openai-compatible", "name": "Mock",
		"options": map[string]interface{}{"baseURL": srv.URL + "/v1", "apiKey": "test-key"},
		"models":  map[string]interface{}{"mock-model": map[string]interface{}{"name": "Mock Model"}},
	}}})
	return string(config)
}

type openCodeBackgroundEvent struct {
	turn, kind string
	payload    map[string]interface{}
	at         time.Time
}

type openCodeBackgroundSession struct {
	t         *testing.T
	inbox     chan RunInboxResponse
	completed chan TurnCompleteRequest
	execDir   string
	turns     int
	mu        sync.Mutex
	turn      string
	log       []openCodeBackgroundEvent
}

// eachOpenCodeBackgroundEngine runs test in a session on the fake OpenCode and on each real one named.
func eachOpenCodeBackgroundEngine(t *testing.T, test func(*testing.T, *openCodeBackgroundSession)) {
	start := func(t *testing.T, install func(binDir string), env map[string]string) *openCodeBackgroundSession {
		binDir, home := t.TempDir(), t.TempDir()
		install(binDir)
		t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
		t.Setenv("HOME", home)
		for _, name := range []string{"XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME"} {
			t.Setenv(name, filepath.Join(home, name))
		}
		s := &openCodeBackgroundSession{t: t, completed: make(chan TurnCompleteRequest, 8), execDir: t.TempDir()}
		api, inbox := startScriptedInboxServer(t, "sess-bg")
		s.inbox = inbox
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		go func() {
			defer close(done)
			runOpenCodeSessionProcess(ctx, context.Background(), NewTransport(api.URL, "token"),
				&ClaimedSession{SessionID: "sess-bg", Title: "bg", Agent: AgentExecConfig{Model: "mock/mock-model", PermissionMode: "auto", Env: env}},
				"", s.execDir, t.TempDir(),
				func(kind string, payload map[string]interface{}) {
					s.mu.Lock()
					defer s.mu.Unlock()
					s.log = append(s.log, openCodeBackgroundEvent{s.turn, kind, payload, time.Now()})
				},
				func(string, string, map[string]interface{}) {},
				func(turn string) { s.mu.Lock(); s.turn = turn; s.mu.Unlock() }, false, nil,
				func(req TurnCompleteRequest, _ ...context.Context) error { s.completed <- req; return nil },
				func(context.Context) bool { return true }, func(error) {})
		}()
		t.Cleanup(func() {
			cancel()
			<-done
			if pid := s.shellPID(); pid != 0 {
				waitForPIDDead(t, pid, "background shell of an ended session")
			}
		})
		return s
	}
	t.Run("fake", func(t *testing.T) {
		test(t, start(t, func(binDir string) { writeFakeOpenCode2Bin(t, binDir) }, map[string]string{"FAKE_ATTACH_MODE": "background"}))
	})
	for _, bin := range filepath.SplitList(os.Getenv("ORBIT_TEST_OPENCODE2_BIN")) {
		version, _ := exec.Command(bin, "--version").Output()
		t.Run("real "+strings.TrimSpace(string(version)), func(t *testing.T) {
			test(t, start(t, func(binDir string) {
				writeFakeBin(t, binDir, providerOpenCode, "exec "+shellQuote(bin)+` "$@"`)
			}, map[string]string{"OPENCODE_CONFIG_CONTENT": startOpenCodeStandInModel(t)}))
		})
	}
}

func (s *openCodeBackgroundSession) events(match func(openCodeBackgroundEvent) bool) (out []openCodeBackgroundEvent) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, ev := range s.log {
		if match(ev) {
			out = append(out, ev)
		}
	}
	return out
}

func (s *openCodeBackgroundSession) said(text string) []openCodeBackgroundEvent {
	return s.events(func(ev openCodeBackgroundEvent) bool { return ev.kind == evAssistant && ev.payload["text"] == text })
}

func (s *openCodeBackgroundSession) eventually(within time.Duration, what string, ok func() bool) {
	s.t.Helper()
	for deadline := time.Now().Add(within); !ok(); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			s.t.Fatalf("not within %s: %s", within, what)
		}
	}
}

// run sends one message and returns its turn-complete, which has to come within openCodeTurnEndsWithin of the last
// model step OpenCode began in it. The step's reply, or its refusal, follows at once.
func (s *openCodeBackgroundSession) run(prompt string) TurnCompleteRequest {
	s.t.Helper()
	s.turns++
	turn := fmt.Sprintf("t%d", s.turns)
	steps := 1
	if fakeBackgroundCommand(prompt) != "" {
		steps = 2
	}
	began := func() []openCodeBackgroundEvent {
		return s.events(func(ev openCodeBackgroundEvent) bool { return ev.turn == turn && ev.payload["subtype"] == "step_start" })
	}
	s.inbox <- RunInboxResponse{TurnID: turn, Kind: "message", Content: prompt}
	s.eventually(60*time.Second, "OpenCode's last step of "+turn, func() bool { return len(began()) >= steps })
	select {
	case req := <-s.completed:
		s.t.Logf("%s %q: %s %s after its last step began", turn, prompt, req.Status, time.Since(began()[steps-1].at).Round(time.Millisecond))
		if req.TurnID != turn {
			s.t.Fatalf("completed %q, want %q", req.TurnID, turn)
		}
		return req
	case <-time.After(openCodeTurnEndsWithin):
		s.t.Fatalf("%s %q still runs %s after OpenCode ended it; background shell alive: %v", turn, prompt, openCodeTurnEndsWithin, s.shellAlive())
		return TurnCompleteRequest{}
	}
}

func (s *openCodeBackgroundSession) shellPID() int {
	raw, _ := os.ReadFile(filepath.Join(s.execDir, "bg.pid"))
	pid := 0
	_, _ = fmt.Sscan(string(raw), &pid)
	return pid
}

func (s *openCodeBackgroundSession) shellAlive() bool {
	pid := s.shellPID()
	return pid != 0 && processAlive(pid)
}

func TestOpenCodeTurnThatAnsweredEndsWhileItsBackgroundShellRuns(t *testing.T) {
	eachOpenCodeBackgroundEngine(t, func(t *testing.T, s *openCodeBackgroundSession) {
		req := s.run("serve")
		if req.Status != stSucceeded || req.Result != "answer to serve" || req.Error != "" {
			t.Fatalf("turn = %s result %q error %q, want it answered", req.Status, req.Result, req.Error)
		}
		s.eventually(5*time.Second, "the background shell runs on", s.shellAlive)

		// The next message is a turn of its own on the same server, reported once and ended as soon.
		if req = s.run("hello"); req.Status != stSucceeded || req.Result != "answer to hello" {
			t.Fatalf("next turn = %s %q", req.Status, req.Result)
		}
		time.Sleep(time.Second)
		if got := s.said("answer to hello"); len(got) != 1 {
			t.Fatalf("the next turn's reply was shown %d times, want once", len(got))
		}
		if !s.shellAlive() {
			t.Fatal("the next turn ended the background shell")
		}

		// So is one that leaves a second shell beside the first.
		first := s.shellPID()
		if req = s.run("serve again"); req.Status != stSucceeded || req.Result != "answer to serve again" {
			t.Fatalf("third turn = %s %q", req.Status, req.Result)
		}
		s.eventually(5*time.Second, "both background shells run on", func() bool {
			return s.shellPID() != first && s.shellAlive() && processAlive(first)
		})

		// A Stop between turns ends what the turns left running, as it did while that held a turn open.
		second := s.shellPID()
		s.inbox <- RunInboxResponse{TurnID: "stop", Kind: "interrupt"}
		waitForPIDDead(t, first, "first background shell after a Stop")
		waitForPIDDead(t, second, "second background shell after a Stop")
	})
}

func TestOpenCodeTurnThatHitTheProviderLimitFailsWhileItsBackgroundShellRuns(t *testing.T) {
	eachOpenCodeBackgroundEngine(t, func(t *testing.T, s *openCodeBackgroundSession) {
		req := s.run("serve limit")
		if req.Status != stFailed || req.Error != openCodeLimitMessage {
			t.Fatalf("turn = %s error %q, want FAILED with the provider's reason", req.Status, req.Error)
		}
		if req.Failure == nil || req.Failure.Kind != failureUsageLimit {
			t.Fatalf("failure = %+v, want %s", req.Failure, failureUsageLimit)
		}
		shown := s.events(func(ev openCodeBackgroundEvent) bool { return ev.kind == evError })
		if len(shown) != 1 || shown[0].payload["message"] != openCodeLimitMessage {
			t.Fatalf("error events = %v, want the provider's reason once", shown)
		}
		s.eventually(5*time.Second, "the background shell runs on", s.shellAlive)
	})
}

// OpenCode wakes the agent when a background shell ends. What it says then is shown, once, between Orbit's turns.
func TestOpenCodeReplyAfterABackgroundShellIsShownBetweenTurns(t *testing.T) {
	eachOpenCodeBackgroundEngine(t, func(t *testing.T, s *openCodeBackgroundSession) {
		if req := s.run("build"); req.Status != stSucceeded || req.Result != "answer to build" {
			t.Fatalf("turn = %s %q", req.Status, req.Result)
		}
		s.eventually(20*time.Second, "the reply the shell's end woke", func() bool { return len(s.said("woken after build")) > 0 })
		ended := func() []openCodeBackgroundEvent {
			return s.events(func(ev openCodeBackgroundEvent) bool { return ev.kind == evTurnEnd && ev.turn == "" })
		}
		s.eventually(5*time.Second, "the end of the engine's own turn", func() bool { return len(ended()) == 1 })
		if said := s.said("woken after build"); len(said) != 1 || said[0].turn != "" {
			t.Fatalf("woken reply = %v, want it once and in no Orbit turn", said)
		}
		if req := s.run("hello"); req.Status != stSucceeded || req.Result != "answer to hello" {
			t.Fatalf("next turn = %s %q", req.Status, req.Result)
		}
	})
}

// While a turn Orbit delivered runs, and for what is stamped up to its end, the follower repeats nothing: that turn's
// own `run` reports it. Nor does it repeat the failure of a turn already reported.
func TestOpenCodeFollowerRepeatsNoTurnOrbitDelivered(t *testing.T) {
	event := func(at int64, kind, part string) string {
		return fmt.Sprintf(`{"type":%q,"timestamp":%d,"sessionID":"ses_1","error":{"message":"old failure"},"part":%s}`+"\n", kind, at, part)
	}
	turn := func(at int64, text string) string {
		return event(at, "step_start", `{}`) + event(at, "text", fmt.Sprintf(`{"text":%q}`, text)) + event(at, "step_finish", `{"reason":"stop"}`)
	}
	for _, c := range []struct {
		quietUntil int64
		want       string
	}{{0, "delivered turn_end woken turn_end"}, {100, "woken turn_end"}, {math.MaxInt64, ""}} {
		f := &openCodeFollower{}
		f.quietUntil.Store(c.quietUntil)
		running := &openCodeRunningServer{}
		running.follower.Store(f)
		var got []string
		f.read(running, readOpenCodeLines(bufio.NewScanner(strings.NewReader(turn(100, "delivered")+turn(200, "woken")+event(300, "error", `{}`)))),
			func(kind string, payload map[string]interface{}) {
				switch kind {
				case evAssistant:
					got = append(got, asString(payload["text"]))
				case evTurnEnd, evError:
					got = append(got, kind)
				}
			}, &ClaimedSession{})
		if strings.Join(got, " ") != c.want {
			t.Errorf("quiet until %d: shown %q, want %q", c.quietUntil, got, c.want)
		}
	}
}

// Only shells are left running. A subagent's result is still part of the turn, unless the turn has failed.
func TestOpenCodeTurnWaitsForItsSubagents(t *testing.T) {
	outcome := `{"type":"idle","outcome":"succeeded"}`
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = fmt.Fprintf(w, `{"data":[%s]}`, outcome)
	})}
	go srv.Serve(ln)
	defer srv.Close()
	running := &openCodeRunningServer{url: "http://" + ln.Addr().String()}
	for _, c := range []struct {
		outcome, jobs string
		over          bool
	}{
		{`{"type":"idle","outcome":"succeeded"}`, `[{"kind":"shell"}]`, true},
		{`{"type":"idle","outcome":"succeeded"}`, `[{"kind":"shell"},{"kind":"subagent"}]`, false},
		{`{"type":"idle","outcome":"failed","error":{"type":"provider.free-limit","message":"limit"}}`, `[{"kind":"subagent"}]`, true},
		{`{"type":"assistant"}`, `[{"kind":"shell"}]`, false}, // no outcome recorded: wait, as before
	} {
		outcome = c.outcome
		var event map[string]interface{}
		_ = json.Unmarshal([]byte(`{"type":"background_wait","sessionID":"ses_1","jobs":`+c.jobs+`}`), &event)
		result := openCodeTurnResult{Status: stSucceeded}
		if over := openCodeTurnOverAtWait(context.Background(), running, event, func(string, map[string]interface{}) {}, &result); over != c.over {
			t.Errorf("%s with %s: over = %v, want %v", c.outcome, c.jobs, over, c.over)
		}
	}
}
