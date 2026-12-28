//go:build !windows

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// A Stop while a `!` shell command runs, through each engine's real session loop (shell_turn_stop.go).
//
// The command used to run to its end: it ran on the goroutine that reads the inbox, or on the loop that acts on what
// the inbox hands it, so the interrupt was acted on only once the command had returned. A `sleep 30` here outlives
// every wait these tests make, so on that code they fail on the first one.

// shellStopPlane is the control plane of one session: it hands out the turns a test queues, in order, one a fetch.
type shellStopPlane struct {
	mu    sync.Mutex
	queue []RunInboxResponse
	srv   *httptest.Server
}

func newShellStopPlane(t *testing.T) *shellStopPlane {
	p := &shellStopPlane{}
	p.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/inbox") {
			_, _ = w.Write([]byte(`{}`))
			return
		}
		deadline := time.Now().Add(50 * time.Millisecond)
		for time.Now().Before(deadline) && r.Context().Err() == nil {
			p.mu.Lock()
			if len(p.queue) > 0 {
				turn := p.queue[0]
				p.queue = p.queue[1:]
				p.mu.Unlock()
				_ = json.NewEncoder(w).Encode(turn)
				return
			}
			p.mu.Unlock()
			time.Sleep(2 * time.Millisecond)
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	t.Cleanup(p.srv.Close)
	return p
}

func (p *shellStopPlane) hand(turn RunInboxResponse) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.queue = append(p.queue, turn)
}

// shellStopSession is one engine's session loop, with what it emitted and the turns it settled.
type shellStopSession struct {
	t     *testing.T
	plane *shellStopPlane
	ctx   context.Context
	tr    *Transport

	// forward, when set, sends a turn's completion on to the control plane before it counts as settled.
	forward func(TurnCompleteRequest) error

	mu      sync.Mutex
	cursor  string
	events  []RunEvent
	settled []TurnCompleteRequest
}

func (s *shellStopSession) emitFor(turnID, kind string, payload map[string]interface{}) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, RunEvent{Type: kind, TurnID: turnID, Payload: payload})
}

func (s *shellStopSession) emit(kind string, payload map[string]interface{}) {
	s.mu.Lock()
	turnID := s.cursor
	s.mu.Unlock()
	s.emitFor(turnID, kind, payload)
}

func (s *shellStopSession) setTurn(turnID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cursor = turnID
}

func (s *shellStopSession) complete(req TurnCompleteRequest, _ ...context.Context) error {
	if s.forward != nil {
		if err := s.forward(req); err != nil {
			return err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.settled = append(s.settled, req)
	return nil
}

func (s *shellStopSession) permit(context.Context) bool { return true }

func (s *shellStopSession) snapshot() []RunEvent {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]RunEvent(nil), s.events...)
}

func (s *shellStopSession) markers() []RunEvent {
	var out []RunEvent
	for _, e := range s.snapshot() {
		if e.Type == evInterrupt {
			out = append(out, e)
		}
	}
	return out
}

func (s *shellStopSession) turnResult(turnID string) *TurnCompleteRequest {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.settled {
		if s.settled[i].TurnID == turnID {
			return &s.settled[i]
		}
	}
	return nil
}

func (s *shellStopSession) waitSettled(turnID string) TurnCompleteRequest {
	s.t.Helper()
	waitUntil(s.t, func() bool { return s.turnResult(turnID) != nil }, "turn "+turnID+" was never settled")
	return *s.turnResult(turnID)
}

// shellStopEngine starts one engine's session loop on s, and checks what only that engine can show.
type shellStopEngine struct {
	name string
	// start readies the engine's stand-in and returns the loop to run, and what to check once the Stop has been acted on.
	start func(t *testing.T, s *shellStopSession) (run func(), after func(t *testing.T))
}

const shellStopSessionID = "sess-shell-stop"

var shellStopEngines = []shellStopEngine{
	{name: providerClaude, start: func(t *testing.T, s *shellStopSession) (func(), func(*testing.T)) {
		fake := newFakeClaude(t, fakeStep{Emit: "system_init"}, fakeStep{Await: "user"})
		t.Setenv("PATH", fake.Dir+string(os.PathListSeparator)+os.Getenv("PATH"))
		job, dir := claudeSpawnJob(t), t.TempDir()
		job.SessionID = shellStopSessionID
		return func() {
				runClaudeSessionProcess(s.ctx, context.Background(), s.tr, job, "gen-1", dir, dir, s.emit, s.emitFor, s.setTurn,
					true, nil, s.complete, s.permit, func(error) {})
			}, func(t *testing.T) {
				// The engine was idle: the Stop was the command's, and nothing was asked of the CLI.
				if reqs := interruptRequests(fake); len(reqs) != 0 {
					t.Errorf("the idle CLI was sent %d interrupt control_request(s) for a Stop that ended a shell command", len(reqs))
				}
			}
	}},
	{name: providerCodex, start: func(t *testing.T, s *shellStopSession) (func(), func(*testing.T)) {
		fake := newFakeCodexBinary(t, map[string]interface{}{}, map[string]interface{}{})
		fake.useAsRunnerDefault(t)
		fake.answerSessionsWith(t)
		fake.answerTurnsWith(t)
		job := &ClaimedSession{SessionID: shellStopSessionID, Provider: providerCodex, Agent: AgentExecConfig{Provider: providerCodex}}
		dir, scratch := t.TempDir(), t.TempDir()
		return func() {
				runCodexAppServerSessionProcess(s.ctx, context.Background(), s.tr, job, "gen-1", dir, scratch, s.emit, s.emitFor,
					s.setTurn, false, nil, nil, s.complete, s.permit, func(error) {})
			}, func(t *testing.T) {
				for _, e := range s.snapshot() {
					if notice, _ := e.Payload["notice"].(string); strings.Contains(notice, "no running turn to stop") {
						t.Errorf("a Stop that ended a shell command was also answered with %q", notice)
					}
				}
			}
	}},
	{name: providerKimi, start: func(t *testing.T, s *shellStopSession) (func(), func(*testing.T)) {
		fake := newFakeKimiEngine(t)
		t.Setenv("PATH", fake.Dir+string(os.PathListSeparator)+os.Getenv("PATH"))
		home, err := os.MkdirTemp("", "ors") // short: sockets live under it
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.RemoveAll(home) })
		t.Setenv("ORBIT_HOME", home)
		job := &ClaimedSession{SessionID: shellStopSessionID, SessionUUID: "11111111-2222-3333-4444-555555555558",
			Provider: providerKimi, Agent: AgentExecConfig{Provider: providerKimi, Env: map[string]string{
				"KIMI_CODE_HOME": filepath.Join(t.TempDir(), ".kimi-code"), "KIMI_MODEL_NAME": "test-model", "KIMI_MODEL_API_KEY": "test-key",
			}}}
		dir, scratch := t.TempDir(), t.TempDir()
		return func() {
			runKimiSessionProcess(s.ctx, context.Background(), s.tr, job, "gen-1", dir, scratch, s.emit, s.emitFor, s.setTurn,
				false, nil, s.complete, s.permit, func(error) {})
		}, nil
	}},
	{name: providerOpenCode, start: func(t *testing.T, s *shellStopSession) (func(), func(*testing.T)) {
		// A shell turn starts no OpenCode process.
		job := &ClaimedSession{SessionID: shellStopSessionID, Provider: providerOpenCode}
		dir, scratch := t.TempDir(), t.TempDir()
		return func() {
			runOpenCodeSessionProcess(s.ctx, context.Background(), s.tr, job, "gen-1", dir, scratch, s.emit, s.emitFor, s.setTurn,
				false, nil, s.complete, s.permit, func(error) {})
		}, nil
	}},
	{name: providerAntigravity, start: func(t *testing.T, s *shellStopSession) (func(), func(*testing.T)) {
		bin := t.TempDir()
		writeFakeBin(t, bin, agyExecutable, fakeAgy)
		t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
		t.Setenv("ORBIT_HOME", t.TempDir())
		job := &ClaimedSession{SessionID: shellStopSessionID, Provider: providerAntigravity,
			Agent: AgentExecConfig{Env: map[string]string{"AGY_FAKE_DIR": t.TempDir()}}}
		scratch := t.TempDir()
		return func() {
			runAntigravitySessionProcess(s.ctx, context.Background(), s.tr, job, "gen-1", scratch, scratch, s.emit, s.emitFor,
				s.setTurn, false, nil, s.complete, s.permit, func(error) {})
		}, nil
	}},
}

// startShellStopSession runs engine's session loop, against a control plane of its own, until the test ends.
func startShellStopSession(t *testing.T, engine shellStopEngine) (*shellStopSession, func(*testing.T)) {
	t.Helper()
	s := &shellStopSession{t: t, plane: newShellStopPlane(t)}
	s.tr = NewTransport(s.plane.srv.URL, "runner-token")
	return s, runShellStopSession(t, engine, s)
}

// runShellStopSession runs engine's session loop over s's transport until the test ends.
func runShellStopSession(t *testing.T, engine shellStopEngine, s *shellStopSession) func(*testing.T) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	s.ctx = ctx
	run, after := engine.start(t, s)
	done := make(chan struct{})
	go func() {
		defer close(done)
		run()
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(30 * time.Second):
			t.Error("the session loop did not return once cancelled")
		}
	})
	if after == nil {
		after = func(*testing.T) {}
	}
	return after
}

// longShellCommand is a `!` command that would run for 30 seconds: a shell with a child of its own, whose two pids it
// writes to pidFile once both exist. It prints first: a test may stop it the moment pidFile is there, and what it had
// printed by then is part of what the test checks.
func longShellCommand(pidFile string) string {
	return fmt.Sprintf(`sleep 30 & echo "$$ $!" > %[1]s.tmp; echo started; mv %[1]s.tmp %[1]s; wait; echo finished-on-its-own`, pidFile)
}

// awaitShellPIDs waits for the command to have started, and returns the pids it wrote.
func awaitShellPIDs(t *testing.T, pidFile string) []int {
	t.Helper()
	waitUntil(t, func() bool { _, err := os.Stat(pidFile); return err == nil }, "the shell command never started")
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatal(err)
	}
	var pids []int
	for _, field := range strings.Fields(string(raw)) {
		pid, err := strconv.Atoi(field)
		if err != nil {
			t.Fatalf("the shell command wrote %q for its pids", raw)
		}
		pids = append(pids, pid)
	}
	if len(pids) != 2 {
		t.Fatalf("the shell command wrote %q for its pids, want the shell's and its child's", raw)
	}
	// Whatever a failing test leaves running is ended with it.
	t.Cleanup(func() {
		for _, pid := range pids {
			if lcProcessAlive(pid) {
				_ = terminateProcessTree(pid)
			}
		}
	})
	return pids
}

// awaitShellKilled waits for every one of pids to be gone, and returns how long that took from since.
func awaitShellKilled(t *testing.T, pids []int, since time.Time) time.Duration {
	t.Helper()
	waitUntil(t, func() bool {
		for _, pid := range pids {
			if lcProcessAlive(pid) {
				return false
			}
		}
		return true
	}, "the shell command was still running "+fakeClaudeTimeout.String()+" after the Stop")
	return time.Since(since)
}

// checkStoppedShellTurn is what a stopped `!` turn settles as: INTERRUPTED, with what the command had printed.
func checkStoppedShellTurn(t *testing.T, settled TurnCompleteRequest) {
	t.Helper()
	if settled.Status != stInterrupted || settled.Subtype != "interrupted" {
		t.Errorf("the stopped shell turn settled %s/%s (%q), want %s/interrupted", settled.Status, settled.Subtype, settled.Result, stInterrupted)
	}
	if settled.ShellOutput == nil {
		t.Fatal("the stopped shell turn settled with no output")
	}
	if out := *settled.ShellOutput; !strings.Contains(out, "started") || strings.Contains(out, "finished-on-its-own") ||
		!strings.Contains(out, "[orbit: stopped") {
		t.Errorf("the stopped shell turn's output is %q, want what it printed before the Stop and the note that it was stopped", out)
	}
}

// The Stop is acted on while the command runs: its process tree is gone within about a second, its turn settles
// INTERRUPTED with the output so far, the transcript carries one interrupt marker, on that turn, and the session goes
// on to its next turn.
func TestAStopKillsARunningShellCommand(t *testing.T) {
	for _, engine := range shellStopEngines {
		t.Run(engine.name, func(t *testing.T) {
			s, after := startShellStopSession(t, engine)
			pidFile := filepath.Join(t.TempDir(), "pids")
			s.plane.hand(RunInboxResponse{TurnID: "sh-1", Kind: "shell", Content: longShellCommand(pidFile)})
			pids := awaitShellPIDs(t, pidFile)

			stopped := time.Now()
			s.plane.hand(RunInboxResponse{TurnID: "stop-1", Kind: "interrupt"})
			if took := awaitShellKilled(t, pids, stopped); took > 2*time.Second {
				t.Errorf("the command's processes were gone %s after the Stop, want within about a second", took)
			}
			checkStoppedShellTurn(t, s.waitSettled("sh-1"))

			// The session runs its next turn, behind the interrupt the loop was handed after the command: whatever
			// the loop made of that interrupt is in the transcript by the time this one settles.
			s.plane.hand(RunInboxResponse{TurnID: "sh-2", Kind: "shell", Content: "echo after-the-stop"})
			next := s.waitSettled("sh-2")
			if next.Status != stSucceeded || next.ShellExitCode == nil || *next.ShellExitCode != 0 ||
				next.ShellOutput == nil || !strings.Contains(*next.ShellOutput, "after-the-stop") {
				t.Errorf("the shell turn after the Stop settled %s (%q), want it run to exit 0", next.Status, next.Result)
			}
			markers := s.markers()
			if len(markers) != 1 {
				t.Fatalf("the transcript carries %d interrupt marker(s), want exactly 1: %s", len(markers), describeRunEvents(s.snapshot()))
			}
			if markers[0].TurnID != "sh-1" {
				t.Errorf("the interrupt marker is on turn %q, want the stopped sh-1", markers[0].TurnID)
			}
			after(t)
		})
	}
}

// A task's EXECUTABLE acceptance command is not a person's `!` command: an interrupt waits for it, as before, and the
// turn reports the exit code the task is judged by.
func TestAStopLeavesAnAcceptanceCommandToFinish(t *testing.T) {
	for _, engine := range shellStopEngines {
		if engine.name != providerClaude && engine.name != providerCodex && engine.name != providerOpenCode {
			continue
		}
		t.Run(engine.name, func(t *testing.T) {
			s, _ := startShellStopSession(t, engine)
			started := filepath.Join(t.TempDir(), "started")
			s.plane.hand(RunInboxResponse{TurnID: "accept-1", Kind: "shell", TaskAcceptance: true,
				Content: "touch " + started + "; sleep 1; echo ran-to-its-end; exit 0"})
			waitUntil(t, func() bool { _, err := os.Stat(started); return err == nil }, "the acceptance command never started")
			s.plane.hand(RunInboxResponse{TurnID: "stop-1", Kind: "interrupt"})

			settled := s.waitSettled("accept-1")
			if settled.Status != stSucceeded || settled.ShellExitCode == nil || *settled.ShellExitCode != 0 ||
				settled.ShellOutput == nil || !strings.Contains(*settled.ShellOutput, "ran-to-its-end") {
				t.Fatalf("the acceptance command settled %s (%q), want its own exit 0: an interrupt must not end it", settled.Status, settled.Result)
			}
		})
	}
}

// The Claude engine also runs turns nobody sent it, and a Stop reaches those whatever else it stopped: with the engine
// in a turn of its own while the `!` command runs, the command is killed and the engine is still asked.
func TestSessionStopDuringAShellCommandStillAsksAnEngineInATurnOfItsOwn(t *testing.T) {
	fake := newFakeClaude(t,
		fakeStep{Emit: "system_init"},
		// A turn the engine opened itself: a background task reporting in.
		fakeStep{Emit: "assistant", Text: "a background task reported in"},
		fakeStep{Await: "control_request", Subtype: ctrlInterrupt},
		fakeStep{Emit: "control_response"},
		fakeStep{Emit: "result", Subtype: "error_during_execution", Text: "interrupted"},
		fakeStep{Await: "user"},
	)
	t.Setenv("PATH", fake.Dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	job, dir := claudeSpawnJob(t), t.TempDir()
	s, _ := startShellStopSession(t, shellStopEngine{start: func(t *testing.T, s *shellStopSession) (func(), func(*testing.T)) {
		return func() {
			runClaudeSessionProcess(s.ctx, context.Background(), s.tr, job, "gen-1", dir, dir, s.emit, s.emitFor, s.setTurn,
				true, nil, s.complete, s.permit, func(error) {})
		}, nil
	}})
	waitUntil(t, func() bool {
		for _, e := range s.snapshot() {
			if raw, _ := json.Marshal(e.Payload); strings.Contains(string(raw), "a background task reported in") {
				return true
			}
		}
		return false
	}, "the engine's own turn never reached the transcript")

	pidFile := filepath.Join(t.TempDir(), "pids")
	s.plane.hand(RunInboxResponse{TurnID: "sh-1", Kind: "shell", Content: longShellCommand(pidFile)})
	pids := awaitShellPIDs(t, pidFile)
	stopped := time.Now()
	s.plane.hand(RunInboxResponse{TurnID: "stop-1", Kind: "interrupt"})
	if took := awaitShellKilled(t, pids, stopped); took > 2*time.Second {
		t.Errorf("the command's processes were gone %s after the Stop, want within about a second", took)
	}
	checkStoppedShellTurn(t, s.waitSettled("sh-1"))
	waitUntil(t, func() bool { return len(interruptRequests(fake)) == 1 },
		"the engine, in a turn of its own, was never asked to stop")
}

// The same on dsh, whose loop takes its turns from a queue of its own, against the synthetic engine and control plane
// of its lifecycle tests.
func TestDshStopKillsARunningShellCommand(t *testing.T) {
	h := newLCHarness(t)
	pidFile := filepath.Join(t.TempDir(), "pids")
	h.cp.add("sh-1", "shell", longShellCommand(pidFile))
	run := h.start(h.job())
	pids := awaitShellPIDs(t, pidFile)

	stopped := time.Now()
	h.cp.add("stop-1", "interrupt", "")
	if took := awaitShellKilled(t, pids, stopped); took > 2*time.Second {
		t.Errorf("the command's processes were gone %s after the Stop, want within about a second", took)
	}
	settled := h.cp.waitSettled(t, "sh-1")
	if len(settled.Completions) != 1 {
		t.Fatalf("the stopped shell turn settled %d time(s): %+v", len(settled.Completions), settled)
	}
	checkStoppedShellTurn(t, settled.Completions[0])

	h.cp.add("sh-2", "shell", "printf after-the-stop")
	if next := h.cp.waitSettled(t, "sh-2"); next.Status != stSucceeded {
		t.Errorf("the shell turn after the Stop settled %+v, want it run", next)
	}
	h.end(run, "end")
	var markers []string
	for _, event := range h.events.snapshot() {
		if event.typ == evInterrupt {
			markers = append(markers, event.turn)
		}
	}
	lcEqual(t, "interrupt markers, by turn", markers, []string{"sh-1"})
	h.cp.checkClean(t)
}

// The same on Cursor, against the replayed CLI of its driver tests. The Stop is handed over once the command's first
// output has gone out and its pids are written, and the turn must settle within about a second of it.
func TestCursorStopKillsARunningShellCommand(t *testing.T) {
	pidFile := filepath.Join(t.TempDir(), "pids")
	var mu sync.Mutex
	var stopped, settled time.Time
	run := runCursorSession(t, cursorRunOptions{recording: "background-shell-and-commit/background",
		first: []RunInboxResponse{{TurnID: "sh-1", Kind: "shell", Content: longShellCommand(pidFile)}},
		onEvent: func(event cursorEvent) []RunInboxResponse {
			content, _ := event.payload["content"].(string)
			mu.Lock()
			defer mu.Unlock()
			if event.turn != "sh-1" || event.typ != evToolOutput || !strings.Contains(content, "started") || !stopped.IsZero() {
				return nil
			}
			if _, err := os.Stat(pidFile); err != nil {
				return nil // its pids are written just after: stopped on the replay of this output instead
			}
			stopped = time.Now()
			return []RunInboxResponse{{TurnID: "stop-1", Kind: "interrupt"}}
		},
		then: func(completed int, _ TurnCompleteRequest) []RunInboxResponse {
			switch completed {
			case 1:
				mu.Lock()
				settled = time.Now()
				mu.Unlock()
				return []RunInboxResponse{{TurnID: "sh-2", Kind: "shell", Content: "echo after-the-stop"}}
			case 2:
				return []RunInboxResponse{{TurnID: "end-session", Kind: "end"}}
			}
			return nil
		}})
	if len(run.completions) != 2 {
		t.Fatalf("completions = %+v", run.completions)
	}
	checkStoppedShellTurn(t, run.completions[0])
	if stopped.IsZero() || settled.Sub(stopped) > 2*time.Second {
		t.Errorf("the stopped shell turn settled %s after the Stop, want within about a second", settled.Sub(stopped))
	}
	for _, pid := range awaitShellPIDs(t, pidFile) {
		if lcProcessAlive(pid) {
			t.Errorf("the command's process %d outlived the Stop", pid)
		}
	}
	if next := run.completions[1]; next.Status != stSucceeded || next.ShellExitCode == nil || *next.ShellExitCode != 0 {
		t.Errorf("the shell turn after the Stop settled %+v, want it run to exit 0", next)
	}
	var markers []string
	for _, event := range run.events {
		if event.typ == evInterrupt {
			markers = append(markers, event.turn)
		}
	}
	if len(markers) != 1 || markers[0] != "sh-1" {
		t.Errorf("interrupt markers, by turn: %v, want one, on the stopped sh-1", markers)
	}
}

// Over the runner link, which is how every runner's inbox is read outside these tests: nothing is fetched until a hint
// says there is something to fetch, and the Stop's hint has to be acted on while the command runs. Run on the two loops
// that read the inbox on the goroutine that runs the command, and on one that does not.
func TestAStopOverTheRunnerLinkKillsARunningShellCommand(t *testing.T) {
	for _, engine := range shellStopEngines {
		if engine.name != providerClaude && engine.name != providerCodex && engine.name != providerOpenCode {
			continue
		}
		t.Run(engine.name, func(t *testing.T) {
			r := newLinkWorkRig(t)
			in := newFakeLinkInbox()
			r.g.backend = in.serve
			r.useLink(t)
			s := &shellStopSession{t: t, tr: r.t}
			s.forward = func(req TurnCompleteRequest) error {
				_, err := r.t.turnComplete(context.Background(), shellStopSessionID, req)
				return err
			}
			pidFile := filepath.Join(t.TempDir(), "pids")
			in.queue(shellStopSessionID, RunInboxResponse{TurnID: "sh-1", Kind: "shell", Content: longShellCommand(pidFile)})
			after := runShellStopSession(t, engine, s)
			pids := awaitShellPIDs(t, pidFile)

			stopped := time.Now()
			in.queue(shellStopSessionID, RunInboxResponse{TurnID: "stop-1", Kind: "interrupt"})
			sendInboxHint(r.currentConn(t), shellStopSessionID)
			if took := awaitShellKilled(t, pids, stopped); took > 2*time.Second {
				t.Errorf("the command's processes were gone %s after the Stop, want within about a second", took)
			}
			checkStoppedShellTurn(t, s.waitSettled("sh-1"))

			in.queue(shellStopSessionID, RunInboxResponse{TurnID: "sh-2", Kind: "shell", Content: "echo after-the-stop"})
			sendInboxHint(r.currentConn(t), shellStopSessionID)
			if next := s.waitSettled("sh-2"); next.Status != stSucceeded || next.ShellExitCode == nil || *next.ShellExitCode != 0 {
				t.Errorf("the shell turn after the Stop settled %s (%q), want it run to exit 0", next.Status, next.Result)
			}
			if markers := s.markers(); len(markers) != 1 || markers[0].TurnID != "sh-1" {
				t.Fatalf("the transcript's interrupt markers are %v, want exactly one, on the stopped sh-1", markers)
			}
			for id, want := range map[string]int{"sh-1": 1, "stop-1": 1, "sh-2": 1} {
				if n := in.handedOut(id); n != want {
					t.Errorf("%s was handed out %d time(s), want %d", id, n, want)
				}
			}
			after(t)
		})
	}
}
