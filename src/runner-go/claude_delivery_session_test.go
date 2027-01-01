package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// End-to-end delivery states, driven through the real session loop: the inbox hands out
// turns, the fake CLI reads them off its stdin and echoes them back the way
// --replay-user-messages does, and what the transcript ends up saying about each message
// is the assertion.
//
// Running the whole loop rather than the ledger alone is the point. The fake send this
// task removes lived in the wiring — the user bubble was emitted before the frame had been
// offered to anybody — and no unit test of either half would have caught it.

// deliverySession records one scripted run of runClaudeSessionProcess.
type deliverySession struct {
	mu      sync.Mutex
	events  []RunEvent
	settled []TurnCompleteRequest
	fake    *fakeClaude
	// Whether the run asked its supervisor to re-spawn. This is the whole difference between
	// a config change that landed in the running process and one that cost the session that
	// process: it is what makes the outer loop bring another claude up and emit `resumed`.
	// Written once, before the run's goroutine closes `done`, and read only after it has.
	reload bool
	// The claim the run was driven with. Its Agent is what the NEXT process would be built
	// from, so a test that changed a setting mid-session reads the result here.
	job *ClaimedSession
}

func (r *deliverySession) record(turnID, eventType string, payload map[string]interface{}) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, RunEvent{Type: eventType, TurnID: turnID, Payload: payload})
}

// userBubbles maps each turn to the delivery state its user event claimed. A turn absent
// from it never entered the transcript at all.
func (r *deliverySession) userBubbles() map[string]string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := map[string]string{}
	for _, e := range r.events {
		if e.Type == evUser {
			state, _ := e.Payload["delivery"].(string)
			out[e.TurnID] = state
		}
	}
	return out
}

// steeredTurns is the set of turns whose user event says it was written into a turn that was
// already running. The clients show a steer's delivery and nothing for an ordinary message, so
// this flag is what a reloaded transcript reads to tell them apart.
func (r *deliverySession) steeredTurns() map[string]bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := map[string]bool{}
	for _, e := range r.events {
		if e.Type == evUser {
			if flag, _ := e.Payload["steer"].(bool); flag {
				out[e.TurnID] = true
			}
		}
	}
	return out
}

// deliveryStates lists the transitions reported for one turn, in order.
func (r *deliverySession) deliveryStates(turnID string) []string {
	var out []string
	for _, p := range r.deliveryReports() {
		if p["turnId"] == turnID {
			out = append(out, p["delivery"].(string))
		}
	}
	return out
}

func (r *deliverySession) deliveryReports() []map[string]interface{} {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []map[string]interface{}
	for _, e := range r.events {
		if e.Type == evUserDelivery {
			out = append(out, e.Payload)
		}
	}
	return out
}

func (r *deliverySession) eventsOfType(eventType string) []RunEvent {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []RunEvent
	for _, e := range r.events {
		if e.Type == eventType {
			out = append(out, e)
		}
	}
	return out
}

// engineRead reports whether the CLI has read the frame carrying `text` off its stdin. It is
// the only signal the harness has that a turn is RUNNING rather than merely handed over: a
// frame is written asynchronously, so a turn is accepted, its slot committed and its delivery
// reported while its bytes are still on their way to the engine.
//
// Read raw rather than through Stdin(), which fatals on a malformed line: this runs on the
// inbox server's goroutine, where a t.Fatal would not fail the test.
func (r *deliverySession) engineRead(text string) bool {
	for _, line := range r.fake.readLines("stdin.jsonl") {
		var frame map[string]interface{}
		if json.Unmarshal([]byte(line), &frame) != nil {
			continue // a line still being appended: it will be whole on the next poll
		}
		message, _ := frame["message"].(map[string]interface{})
		content, _ := message["content"].([]interface{})
		for _, block := range content {
			b, _ := block.(map[string]interface{})
			if b["type"] == "text" && b["text"] == text {
				return true
			}
		}
	}
	return false
}

func (r *deliverySession) turnResult(turnID string) *TurnCompleteRequest {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i, s := range r.settled {
		if s.TurnID == turnID {
			return &r.settled[i]
		}
	}
	return nil
}

// runDeliverySession feeds `turns` to the session loop, one inbox response each. The run
// ends when the CLI's stdout does — or, for a CLI scripted to stay up, as soon as `until`
// reports that what the test was waiting for has happened.
func runDeliverySession(t *testing.T, script []fakeStep, turns []scriptedTurn, until func(*deliverySession) bool) *deliverySession {
	t.Helper()
	return runDeliverySessionWith(t, script, turns, until, deliveryOptions{})
}

// deliveryOptions are what a test changes about runDeliverySession's run: the claim it starts
// from, and a look at what the runner sends the control plane besides its inbox polls.
type deliveryOptions struct {
	claim     func(*ClaimedSession)
	onRequest func(path string, body []byte)
	// started is handed the run before the session starts, for a seam that has to read what the run
	// has recorded so far (holdWrittenReport).
	started func(*deliverySession)
	// numbered, when set, numbers every event the run emits as the supervisor does (session.go's eventBuf), so a test
	// can read the seqs the session's events took.
	numbered *sessionEventBuffer
}

func runDeliverySessionWith(t *testing.T, script []fakeStep, turns []scriptedTurn, until func(*deliverySession) bool, opts deliveryOptions) *deliverySession {
	t.Helper()
	fake := newFakeClaude(t, script...)
	t.Setenv("PATH", fake.Dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("ORBIT_HOME", t.TempDir())

	run := &deliverySession{fake: fake}
	if opts.started != nil {
		opts.started(run)
	}
	// The inbox hands turns out under the same rule dequeueTurn applies, because that rule
	// is half of what is being tested: an executable turn waits for the slot, and a steer
	// is deliverable only BECAUSE something holds it. A harness that simply handed over
	// whatever was queued would prove the runner works against a control plane Orbit does
	// not have.
	var queueMu sync.Mutex
	queued := append([]scriptedTurn(nil), turns...)
	// What each scripted turn's frame will say, so afterEngineRead below can recognise the
	// moment the engine read it. Built here rather than looked up in the gate because the
	// gate runs on the server's goroutine.
	frameText := map[string]string{}
	for _, s := range turns {
		frameText[s.turn.TurnID] = s.turn.Content
	}
	inFlight := ""
	nextTurn := func() (RunInboxResponse, bool) {
		queueMu.Lock()
		defer queueMu.Unlock()
		if inFlight != "" && run.turnResult(inFlight) != nil {
			inFlight = "" // its result came back: the slot is free again
		}
		if len(queued) == 0 {
			return RunInboxResponse{}, false
		}
		next := queued[0]
		if next.after != "" && run.turnResult(next.after) == nil {
			return RunInboxResponse{}, false // it is not this turn's moment yet
		}
		if next.afterEngineRead != "" && !run.engineRead(frameText[next.afterEngineRead]) {
			return RunInboxResponse{}, false // the turn it must arrive behind has not started
		}
		if next.afterAcknowledged != "" && !slices.Contains(run.deliveryStates(next.afterAcknowledged), string(deliveryAcknowledged)) {
			return RunInboxResponse{}, false // the runner has not seen that turn read yet
		}
		if next.afterHeld != nil {
			select {
			case <-next.afterHeld:
			default:
				return RunInboxResponse{}, false // the watcher it must arrive behind is not held yet
			}
		}
		switch {
		case next.ungated:
		case next.turn.Kind == "steer":
			if inFlight == "" {
				return RunInboxResponse{}, false // nothing running to steer: it waits
			}
		default:
			if inFlight != "" {
				return RunInboxResponse{}, false // the single in-flight slot is taken
			}
			inFlight = next.turn.TurnID
		}
		queued = queued[1:]
		return next.turn, true
	}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/inbox") {
			if opts.onRequest != nil {
				body, _ := io.ReadAll(r.Body)
				opts.onRequest(r.URL.Path, body)
			}
			_, _ = w.Write([]byte(`{}`))
			return
		}
		deadline := time.Now().Add(20 * time.Millisecond)
		for time.Now().Before(deadline) && r.Context().Err() == nil {
			if turn, ok := nextTurn(); ok {
				_ = json.NewEncoder(w).Encode(turn)
				return
			}
			time.Sleep(2 * time.Millisecond)
		}
		_, _ = w.Write([]byte(`{}`)) // long-poll timeout: the runner re-polls
	}))
	t.Cleanup(api.Close)

	// The loop stamps a turn onto every event through setTurn, which the supervisor owns
	// in production; here the harness owns it, so each recorded event knows its turn.
	var turnMu sync.Mutex
	current := ""
	setTurn := func(id string) {
		turnMu.Lock()
		current = id
		turnMu.Unlock()
	}
	emitFor := func(turnID, eventType string, payload map[string]interface{}) {
		run.record(turnID, eventType, payload)
		if opts.numbered != nil {
			opts.numbered.add(turnID, eventType, payload, nil)
		}
	}
	emit := func(eventType string, payload map[string]interface{}) {
		turnMu.Lock()
		id := current
		turnMu.Unlock()
		emitFor(id, eventType, payload)
	}
	complete := func(r TurnCompleteRequest, _ ...context.Context) error {
		run.mu.Lock()
		defer run.mu.Unlock()
		run.settled = append(run.settled, r)
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), fakeClaudeTimeout)
	defer cancel()
	dir, job := t.TempDir(), claudeSpawnJob(t)
	if opts.claim != nil {
		opts.claim(job)
	}
	run.job = job
	// As the supervisor does (session.go): a main checkout notice is written through the session's emitter.
	defer registerMainCheckoutNotices(job.SessionID, emitFor)()
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _, run.reload = runClaudeSessionProcess(ctx, context.Background(),
			NewTransport(api.URL, "runner-token"),
			job, "11111111-1111-4111-8111-111111111111", dir, dir, emit, emitFor, setTurn, true, nil,
			complete, func(context.Context) bool { return true }, func(error) {})
	}()
	if until != nil {
		waitUntil(t, func() bool { return until(run) }, "the session never reached the state under test")
		cancel() // a CLI that stays up on purpose is taken down here, as a runner shutdown would
	}
	select {
	case <-done:
	case <-time.After(fakeClaudeTimeout):
		t.Fatal("the session never finished")
	}
	return run
}

func waitUntil(t *testing.T, ok func() bool, whenNot string) {
	t.Helper()
	deadline := time.Now().Add(fakeClaudeTimeout)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatal(whenNot)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// scriptedTurn is one inbox response and whether the harness's gate applies to it.
type scriptedTurn struct {
	turn RunInboxResponse
	// ungated hands the turn over whatever the in-flight rule says. Its only use is the
	// one thing the rule cannot produce: the gap between the server judging a steer
	// deliverable and the runner reading it, in which the turn it was aimed at ended.
	ungated bool
	// after holds the turn back until the named turn has settled. The rule above says
	// what the server WILL hand over; this says when the runner gets round to reading it,
	// which for a control turn aimed at a turn that has just ended is the whole question.
	after string
	// afterEngineRead holds the turn back until the ENGINE has read the named turn's frame.
	// Neither of the two rules above says that much: the in-flight slot is taken when the
	// server hands a turn over, and `after` waits for a turn to end — but a turn whose frame
	// is still in the write queue is one the runner will refuse a steer against for having
	// nothing to steer. A test whose assertions are about which turn was running has to wait
	// for this signal, not for either of those. Empty leaves the turn ungated by it.
	afterEngineRead string
	// afterAcknowledged holds the turn back until the RUNNER has reported the named turn's frame
	// read: the CLI's echo of it has come through the stdout reader. That reader takes the CLI's
	// output in order, so by then it has handled everything the CLI wrote before the echo too —
	// the init handshake, which is where the runner learns which CLI it is writing to.
	// afterEngineRead cannot say that much: the fake's own stdin reader answers it, however far
	// the runner has got through the CLI's output. Empty leaves the turn ungated by it.
	afterAcknowledged string
	// afterHeld holds the turn back until the channel is closed: a receipt watcher held by
	// holdWrittenReport has recorded its frame written and is waiting to say so. Nil leaves the turn
	// ungated by it.
	afterHeld <-chan struct{}
}

func messageTurn(id, text string) scriptedTurn {
	return scriptedTurn{turn: RunInboxResponse{TurnID: id, Kind: "message", Content: text}}
}

func steerTurn(id, text string) scriptedTurn {
	return scriptedTurn{turn: RunInboxResponse{TurnID: id, Kind: "steer", Content: text}}
}

func currentWorkSteerTurn(id, targetTurnID, text string) scriptedTurn {
	return scriptedTurn{turn: RunInboxResponse{
		TurnID: id, TargetTurnID: targetTurnID, Kind: "steer", Content: text,
	}}
}

// refilableCurrentWorkSteerTurn is the same message from a control plane that will take it back
// and run it as an ordinary turn if the runner can prove it never reached the engine.
func refilableCurrentWorkSteerTurn(id, targetTurnID, text string) scriptedTurn {
	s := currentWorkSteerTurn(id, targetTurnID, text)
	s.turn.SteerRequeue = true
	return s
}

// raceySteerTurn is a steer that reaches the runner after its turn is already over.
func raceySteerTurn(id, text string) scriptedTurn {
	s := steerTurn(id, text)
	s.ungated = true
	return s
}

// seqOf reports the position of the first event matching `match`, or -1.
func (r *deliverySession) seqOf(match func(RunEvent) bool) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i, e := range r.events {
		if match(e) {
			return i
		}
	}
	return -1
}

func isDelivery(turnID string, state deliveryState) func(RunEvent) bool {
	return func(e RunEvent) bool {
		return e.Type == evUserDelivery && e.Payload["turnId"] == turnID &&
			e.Payload["delivery"] == string(state)
	}
}

// The normal path, end to end: the message is shown as enqueued the moment the writer
// takes it, reported written when its bytes reach the CLI, and acknowledged when the CLI
// echoes it back — the first moment it is really part of the conversation.
func TestSessionReportsAMessageEnqueuedThenWrittenThenAcknowledged(t *testing.T) {
	// Written and acknowledged come from two goroutines, and an echo handled first leaves the written
	// report unsaid (orderedDeliveryReports). So the CLI echoes only once the write has been reported.
	var session *deliverySession
	restore := fileWrittenReport
	t.Cleanup(func() { fileWrittenReport = restore })
	fileWrittenReport = func(_ string, file func()) {
		file()
		session.fake.Release("echo")
	}
	run := runDeliverySessionWith(t,
		[]fakeStep{
			{Await: "user"},
			{Await: "release", Text: "echo"},
			{Emit: "replay_user"},
			{Emit: "system_init"},
			{Emit: "assistant", Text: "on it"},
			{Emit: "result", Text: "done"},
			{Emit: "eof"},
		},
		[]scriptedTurn{messageTurn("turn-1", "rename the widget")}, nil,
		deliveryOptions{started: func(r *deliverySession) { session = r }})

	if got := run.userBubbles()["turn-1"]; got != string(deliveryEnqueued) {
		t.Fatalf("the user bubble opened at %q, want %q — a bubble may not claim more than the writer promised", got, deliveryEnqueued)
	}
	want := []string{string(deliveryWritten), string(deliveryAcknowledged)}
	if got := run.deliveryStates("turn-1"); !equalStrings(got, want) {
		t.Fatalf("delivery reported %v, want %v", got, want)
	}
	for _, p := range run.deliveryReports() {
		if p["reason"] != nil {
			t.Errorf("a message that arrived reported a failure reason: %v", p)
		}
	}
}

// Two messages carrying the very same text: only their order can tell the replays apart,
// which is exactly what the ledger correlates on.
func TestSessionCorrelatesIdenticalMessagesInOrder(t *testing.T) {
	run := runDeliverySession(t,
		[]fakeStep{
			{Await: "user"},
			{Emit: "replay_user"},
			{Emit: "result", Text: "done"},
			{Await: "user"},
			{Emit: "replay_user"},
			{Emit: "result", Text: "done again"},
			{Emit: "eof"},
		},
		[]scriptedTurn{
			messageTurn("turn-1", "carry on"),
			messageTurn("turn-2", "carry on"),
		}, nil)

	var acked []string
	for _, p := range run.deliveryReports() {
		if p["delivery"] == string(deliveryAcknowledged) {
			acked = append(acked, p["turnId"].(string))
		}
	}
	if !equalStrings(acked, []string{"turn-1", "turn-2"}) {
		t.Fatalf("replays were correlated to %v, want turn-1 then turn-2", acked)
	}
}

// A message the CLI was handed and never echoed back, on a CLI that demonstrably echoes:
// nobody can say whether it ran. The turn is settled as failed rather than left for the
// next process to feed again, so the work behind it is never repeated by accident.
func TestSessionSettlesAnUnconfirmedMessageInsteadOfRepeatingIt(t *testing.T) {
	run := runDeliverySession(t,
		[]fakeStep{
			{Await: "user"},
			{Emit: "replay_user"},
			{Emit: "result", Text: "done"},
			{Await: "user"}, // read off stdin, and then the CLI dies without echoing it
			{Emit: "eof"},
		},
		[]scriptedTurn{
			messageTurn("turn-1", "first"),
			messageTurn("turn-2", "second"),
		}, nil)

	var failure map[string]interface{}
	for _, p := range run.deliveryReports() {
		if p["turnId"] == "turn-2" && p["delivery"] == string(deliveryFailed) {
			failure = p
		}
	}
	if failure == nil {
		t.Fatalf("the unconfirmed message was never reported as failed: %v", run.deliveryReports())
	}
	if failure["retryable"] != false {
		t.Errorf("an unconfirmed message was reported retryable: %v", failure)
	}
	if !strings.Contains(failure["reason"].(string), "unconfirmed") {
		t.Errorf("the reason %q does not name the ambiguity", failure["reason"])
	}
	settled := run.turnResult("turn-2")
	if settled == nil || settled.Status != stFailed {
		t.Fatalf("turn-2 settled as %v, want a failure so it is never re-delivered", settled)
	}
	if settled.Subtype != subtypeDeliveryUnconfirmed {
		t.Errorf("turn-2 settled subtype = %q, want %q", settled.Subtype, subtypeDeliveryUnconfirmed)
	}
	if settled.Admission != nil {
		t.Errorf("turn-2 settled admission = %v, want nil", *settled.Admission)
	}
	if !strings.Contains(settled.Result, "unconfirmed") {
		t.Errorf("the turn result %q does not name the ambiguity", settled.Result)
	}
}

// A message the CLI answered without echoing it. Slash commands are the everyday case:
// `/upgrade` and `/compact` reach the transcript as `<command-name>` strings, not as a replay
// of our frame. Left for an echo that never comes, the message sat at the head of the
// correlation queue: the next message's echo acknowledged it, every later message was answered
// one place off, and the last one was reported "Not delivered" when the process went away —
// on a message that had been answered.
func TestSessionLetsAResultAnswerAMessageTheCLINeverEchoed(t *testing.T) {
	run := runDeliverySession(t,
		[]fakeStep{
			{Await: "user"}, // run, answered, never replayed
			{Emit: "result", Text: "upgraded"},
			{Await: "user"},
			{Emit: "replay_user"},
			{Emit: "result", Text: "done"},
			{Emit: "eof"},
		},
		[]scriptedTurn{
			messageTurn("turn-1", "/upgrade"),
			messageTurn("turn-2", "carry on"),
		}, nil)

	var acked []string
	for _, p := range run.deliveryReports() {
		switch p["delivery"] {
		case string(deliveryAcknowledged):
			acked = append(acked, p["turnId"].(string))
		case string(deliveryFailed):
			t.Errorf("an answered message was reported undelivered: %v", p)
		}
	}
	if !equalStrings(acked, []string{"turn-1", "turn-2"}) {
		t.Fatalf("acknowledged %v, want turn-1 by its result and then turn-2 by its own echo", acked)
	}
	run.mu.Lock()
	defer run.mu.Unlock()
	for _, s := range run.settled {
		if s.Status != stSucceeded {
			t.Errorf("%s settled %q, want both answered turns to stay succeeded", s.TurnID, s.Status)
		}
	}
}

// The engine is on its way out, so the message cannot reach it. However far it got, it is
// never reported written or acknowledged, its bubble never claims to be delivered, and the
// turn settles as a failure instead of sitting unanswered behind a message the user
// believes was sent.
func TestSessionNeverShowsAMessageIntoADeadEngineAsSent(t *testing.T) {
	run := runDeliverySession(t,
		[]fakeStep{{Emit: "system_init"}, {Await: "user"}, {Emit: "eof"}},
		[]scriptedTurn{messageTurn("turn-1", "too late")}, nil)

	// Synchronize the exit to the frame reaching stdin. If the CLI exits before the inbox
	// poller has claimed the turn, this process owes no delivery report: the still-pending
	// turn belongs to the next generation. Here the runner has taken responsibility, so
	// the missing replay must end in a visible failure and never look acknowledged.
	states := run.deliveryStates("turn-1")
	for _, state := range states {
		if state == string(deliveryAcknowledged) {
			t.Errorf("a message into an exited CLI was reported %q", state)
		}
	}
	if len(states) == 0 || states[len(states)-1] != string(deliveryFailed) {
		t.Fatalf("delivery reported %v, want it to end in %q", states, deliveryFailed)
	}
	if state, ok := run.userBubbles()["turn-1"]; ok && state != string(deliveryEnqueued) {
		t.Errorf("the bubble for an undelivered message claims %q", state)
	}
	settled := run.turnResult("turn-1")
	if settled == nil || settled.Status != stFailed {
		t.Fatalf("the undelivered turn settled as %v, want a failure", settled)
	}
	if settled.Subtype != subtypeDeliveryUnconfirmed {
		t.Errorf("the undelivered turn subtype = %q, want %q", settled.Subtype, subtypeDeliveryUnconfirmed)
	}
	if !strings.Contains(settled.Result, "not delivered") {
		t.Errorf("the turn result %q does not say the message was not delivered", settled.Result)
	}
}

// A CLI that emits a stdout line exceeding claudeStdoutMaxTokenSize trips bufio.ErrTooLong
// and leaves the child still alive. Teardown must cancel and drain stdout before rt.wait()
// instead of hanging, emit a non-retryable evError, and settle the unconfirmed turn with
// subtype delivery_unconfirmed.
func TestSessionTearsDownPromptlyOnScannerError(t *testing.T) {
	prev := claudeStdoutMaxTokenSize
	claudeStdoutMaxTokenSize = 1024
	t.Cleanup(func() { claudeStdoutMaxTokenSize = prev })

	start := time.Now()
	run := runDeliverySession(t,
		[]fakeStep{
			{Emit: "system_init"},
			{Await: "user"},
			{Emit: "assistant", Text: strings.Repeat("x", 4096)},
			{Await: "release"},
		},
		[]scriptedTurn{messageTurn("turn-1", "trigger oversized frame")}, nil)
	if elapsed := time.Since(start); elapsed >= 2*time.Second {
		t.Fatalf("teardown after scanner error took %v, want < 2s", elapsed)
	}

	errEvents := run.eventsOfType(evError)
	if len(errEvents) == 0 {
		t.Fatalf("expected evError on scanner failure, got none")
	}
	msg, _ := errEvents[0].Payload["message"].(string)
	if !strings.Contains(msg, "claude stdout read failed") {
		t.Errorf("evError message = %q, want claude stdout read failed prefix", msg)
	}
	if code := errEvents[0].Payload["failureCode"]; code != "ENGINE_PROTOCOL" {
		t.Errorf("evError failure code = %v, want ENGINE_PROTOCOL", code)
	}

	settled := run.turnResult("turn-1")
	if settled == nil || settled.Status != stFailed {
		t.Fatalf("turn-1 settled as %v, want failed", settled)
	}
	if settled.Subtype != subtypeDeliveryUnconfirmed {
		t.Errorf("turn-1 settled subtype = %q, want %q", settled.Subtype, subtypeDeliveryUnconfirmed)
	}
	if settled.Admission != nil {
		t.Errorf("turn-1 settled admission = %v, want nil", *settled.Admission)
	}
}

// A turn refused at rt.reserve() (e.g. a child that stopped reading stdin until the queue
// filled or closed) is provably unwritten and must settle with subtype delivery_failed.
func TestSessionProvablyUnwrittenTurnEmitsDeliveryFailed(t *testing.T) {
	var settled []settledTurn
	failUndeliveredTurn("turn-unwritten", errWriteQueueFull, &ClaimedSession{}, recordingCompleter(&settled))
	if len(settled) != 1 || settled[0].status != stFailed || settled[0].subtype != subtypeDeliveryFailed {
		t.Fatalf("failUndeliveredTurn settled %+v, want status=%s subtype=%s", settled, stFailed, subtypeDeliveryFailed)
	}
	var sent TurnCompleteRequest
	failUndeliveredTurn("turn-unwritten", errWriteQueueFull, &ClaimedSession{}, func(r TurnCompleteRequest, _ ...context.Context) error {
		sent = r
		return nil
	})
	assertFailureWire(t, "undeliveredMessage", sent)
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// ---------------------------------------------------------------------------
// steering a turn that is already running
// ---------------------------------------------------------------------------

// The point of the whole thing: a message sent while the engine is inside a tool call
// reaches that engine, on the stdin it is already reading, before the turn it is steering
// produces its result — and it does so without a second process, without taking the ack
// queue's answer, and without moving the running turn's output onto its own turn.
func TestSessionWritesASteerIntoTheRunningTurn(t *testing.T) {
	run := runDeliverySession(t,
		[]fakeStep{
			{Await: "user"},       // the message that opens the turn
			{Emit: "replay_user"}, // …echoed back: it is in the conversation
			{Emit: "system_init"},
			{Emit: "tool_use", ToolUseID: "toolu_1", ToolName: "Bash", Input: map[string]interface{}{"command": "ls"}},
			{Await: "user"},       // the steer, read while the tool call is open
			{Emit: "replay_user"}, // …echoed back: folded into this same turn
			{Emit: "tool_result", ToolUseID: "toolu_1", Text: "widget.go"},
			{Emit: "result", Text: "renamed"}, // the ONE result of that turn — the steer adds none
			{Await: "user"},                   // an ordinary follow-up, queued the ordinary way
			{Emit: "replay_user"},
			{Emit: "result", Text: "reverted"},
			{Emit: "eof"},
		},
		[]scriptedTurn{
			messageTurn("turn-1", "rename the widget"),
			steerTurn("steer-1", "actually, call it gadget"),
			messageTurn("turn-2", "and now revert it"),
		}, nil)

	// One process for both. A steer that spawned its own engine would be a new
	// conversation, not a redirection of this one.
	if spawns := run.fake.Spawns(); len(spawns) != 1 {
		t.Fatalf("claude was spawned %d time(s), want 1 — the steer must reach the running process", len(spawns))
	}
	frames := run.fake.WaitStdin(3)
	for i, want := range []string{"rename the widget", "actually, call it gadget", "and now revert it"} {
		if got := userFrameText(t, frames[i]); got != want {
			t.Errorf("stdin frame %d carried %q, want %q", i, got, want)
		}
	}

	// Written before the result it was aimed at, which is the entire difference between
	// steering a turn and queueing behind it.
	acked := run.seqOf(isDelivery("steer-1", deliveryAcknowledged))
	ended := run.seqOf(func(e RunEvent) bool { return e.Type == evTurnEnd })
	if acked < 0 {
		t.Fatalf("the steer was never acknowledged: %v", run.deliveryReports())
	}
	if ended < 0 || acked > ended {
		t.Fatalf("the steer landed at %d and the turn ended at %d — it must reach the engine first", acked, ended)
	}
	// And the ordinary follow-up is NOT: it waited for the slot the running turn held, which
	// is what makes the steer a different thing rather than the gate quietly removed.
	followUp := run.seqOf(func(e RunEvent) bool { return e.Type == evUser && e.TurnID == "turn-2" })
	if followUp < 0 || followUp < ended {
		t.Fatalf("the queued message entered the transcript at %d, before the running turn ended at %d", followUp, ended)
	}

	// Its own turn, not the one it joined: the bubble is the steer's, and everything the
	// engine streamed stays with the message that started the turn.
	if got := run.userBubbles()["steer-1"]; got != string(deliveryEnqueued) {
		t.Errorf("the steer's bubble was filed as %q under turn steer-1", got)
	}
	// …and the event says which kind it was, since after a reload that event is all a client
	// has: a steer is reported by how far it got, an ordinary message by the reply to it.
	steered := run.steeredTurns()
	if !steered["steer-1"] {
		t.Error("the steer's user event does not say it was steered into the running turn")
	}
	if steered["turn-1"] || steered["turn-2"] {
		t.Errorf("an ordinary message was filed as a steer: %v", steered)
	}
	for _, e := range run.eventsOfType(evToolResult) {
		if e.TurnID != "turn-1" {
			t.Errorf("a tool_result of the steered turn was filed under %q, want turn-1", e.TurnID)
		}
	}

	// A steer never enters the queue a `result` pops, so each result still answers the
	// message that asked for it. Were the steer in that queue, the follow-up's result would
	// be handed to the steer and the follow-up would never be answered at all.
	if n := len(run.eventsOfType(evTurnEnd)); n != 2 {
		t.Errorf("the session reported %d turn boundaries, want one per message", n)
	}
	settled := run.turnResult("turn-1")
	if settled == nil || settled.Status != stSucceeded || settled.Result != "renamed" {
		t.Fatalf("turn-1 settled as %v, want the engine's own result", settled)
	}
	if followUp := run.turnResult("turn-2"); followUp == nil || followUp.Result != "reverted" {
		t.Fatalf("the follow-up settled as %v, want its own result", followUp)
	}
	steer := run.turnResult("steer-1")
	if steer == nil || steer.Status != stSucceeded || steer.Subtype != "steer" {
		t.Fatalf("the steer's turn settled as %v, want a steer completion of its own", steer)
	}
	if steer.NumTurns != 0 || steer.CostUsd != 0 {
		t.Errorf("the steer's completion claims work of its own: %+v", steer)
	}
}

// CURRENT_WORK has stricter semantics than a legacy Claude steer: it may join A or fail, but an
// unread stdin frame must never survive A's result and become B. When the result wins the replay
// race, the runner fails the authored receipt and kills that exact provider generation.
func TestSessionCurrentWorkSteerTargetFenceStopsResultBeforeReplay(t *testing.T) {
	run := runDeliverySession(t,
		[]fakeStep{
			{Await: "user"},
			{Emit: "replay_user"},
			{Await: "user"}, // CURRENT_WORK bytes reached stdin, but Claude has not replayed them
			{Emit: "result", Text: "A done"},
			{Await: "user"}, // B must never reach this fenced process
		},
		[]scriptedTurn{
			messageTurn("turn-A", "do A"),
			currentWorkSteerTurn("current-work", "turn-A", "adjust A only"),
			messageTurn("turn-B", "do B"),
		}, nil)

	frames := run.fake.Stdin()
	if len(frames) != 2 {
		t.Fatalf("fenced Claude generation received %d frames, want A + CURRENT_WORK only: %v", len(frames), frames)
	}
	for _, frame := range frames {
		if userFrameText(t, frame) == "do B" {
			t.Fatal("B was written into the Claude generation fenced at A's result")
		}
	}
	states := run.deliveryStates("current-work")
	if len(states) == 0 || states[len(states)-1] != string(deliveryFailed) {
		t.Fatalf("CURRENT_WORK delivery states = %v, want terminal failed", states)
	}
	if settled := run.turnResult("current-work"); settled == nil || settled.Status != stFailed || settled.Subtype != subtypeSteer {
		t.Fatalf("CURRENT_WORK settled as %+v, want failed steer receipt", settled)
	}
	if settled := run.turnResult("turn-A"); settled == nil || settled.Status != stSucceeded {
		t.Fatalf("target A settled as %+v, want its valid result preserved", settled)
	}
	if settled := run.turnResult("turn-B"); settled != nil {
		t.Fatalf("B ran on the fenced generation: %+v", settled)
	}
}

// A delayed inbox response can be selected while A is live but reach the runner after A ended and
// B started. The local Orbit target check is the second fence after the server SQL predicate.
func TestSessionCurrentWorkSteerTargetFenceRejectsARolloverIntoB(t *testing.T) {
	// The steer is held until the engine has actually read B's frame, which is the premise of
	// everything below: B is the running turn, and the steer names A. Holding it only until the
	// server hands B over is not enough — B's bytes are still in the write queue at that point,
	// and a steer let out in that window is refused for having NOTHING to steer. That refusal
	// settles the steer identically, so `until` fires, the harness cancels the session, and B's
	// frame is never read: one frame, and a test that checked a fence it never reached.
	late := currentWorkSteerTurn("late-current-work", "turn-A", "A only, too late")
	late.afterEngineRead = "turn-B"
	run := runDeliverySession(t,
		[]fakeStep{
			{Await: "user"},
			{Emit: "replay_user"},
			{Emit: "result", Text: "A done"},
			{Await: "user"},
			{Emit: "replay_user"},
			{Emit: "tool_use", ToolUseID: "toolu_B", ToolName: "Bash", Input: map[string]interface{}{"command": "work"}},
			{Await: "user"}, // stale A-targeted CURRENT_WORK must never be written here
		},
		[]scriptedTurn{
			messageTurn("turn-A", "do A"),
			messageTurn("turn-B", "do B"),
			late,
		},
		func(r *deliverySession) bool { return r.turnResult("late-current-work") != nil })

	frames := run.fake.Stdin()
	if len(frames) != 2 {
		t.Fatalf("rollover wrote %d frames, want only A and B: %v", len(frames), frames)
	}
	// WHY it was refused, not just that it was. The runner logs the same line for either
	// refusal and settles the steer the same way, so a test that only asks whether the steer
	// failed keeps passing while checking nothing: "nothing was running" is the answer this
	// test must never accept, because the fence it exists for is the target comparison.
	refusal := ""
	for _, report := range run.deliveryReports() {
		if report["turnId"] == "late-current-work" && report["delivery"] == string(deliveryFailed) {
			refusal, _ = report["reason"].(string)
		}
	}
	if refusal != errCurrentWorkTargetEnded.Error() {
		t.Fatalf("late CURRENT_WORK was refused as %q, want the target fence %q",
			refusal, errCurrentWorkTargetEnded)
	}
	if got := run.turnResult("late-current-work"); got == nil || got.Status != stFailed {
		t.Fatalf("late CURRENT_WORK settled as %+v, want visible failure", got)
	}
	for _, state := range run.deliveryStates("late-current-work") {
		if state == string(deliveryAcknowledged) {
			t.Fatalf("late CURRENT_WORK was acknowledged inside B: %v", run.deliveryReports())
		}
	}
}

// A steer that arrives with nothing running has nothing to fold into. Writing it anyway
// would open a turn no queued turn is waiting to answer, so it is refused: no user bubble,
// and its own turn is settled rather than left in flight.
func TestSessionRefusesASteerWhenNoTurnIsRunning(t *testing.T) {
	run := runDeliverySession(t,
		[]fakeStep{
			{Emit: "system_init"},
			{Await: "user"}, // never satisfied: the only turn offered is a steer
			{Emit: "eof"},
		},
		[]scriptedTurn{raceySteerTurn("steer-1", "too early")},
		func(r *deliverySession) bool { return r.turnResult("steer-1") != nil })

	// It enters the transcript as the failure it is: the sender has an optimistic bubble
	// waiting on this turn, and nothing else reports a steer that could not land.
	if got := run.userBubbles()["steer-1"]; got != string(deliveryFailed) {
		t.Errorf("the refused steer's bubble says %q, want %q", got, deliveryFailed)
	}
	if !run.steeredTurns()["steer-1"] {
		t.Error("the refused steer's event does not say it was a steer, so no client can explain it")
	}
	if len(run.fake.Stdin()) != 0 {
		t.Errorf("a steer with no turn to steer was written to the engine: %v", run.fake.Stdin())
	}
	settled := run.turnResult("steer-1")
	if settled == nil || settled.Status != stFailed || settled.Subtype != "steer" {
		t.Fatalf("the refused steer settled as %v, want a failed steer completion", settled)
	}
	if !strings.Contains(settled.Result, "no turn was running") {
		t.Errorf("the result %q does not say why the steer could not land", settled.Result)
	}
}

// The same fence as above, answered by a control plane that can take the message back. The
// generation still dies — a written frame cannot be retracted from Claude — but the message is
// not lost with it: nothing read it, and that is exactly the proof re-filing requires.
func TestSessionCurrentWorkSteerTargetFenceRefilesInsteadOfFailing(t *testing.T) {
	run := runDeliverySession(t,
		[]fakeStep{
			{Await: "user"},
			{Emit: "replay_user"},
			{Await: "user"}, // CURRENT_WORK bytes reached stdin, but Claude has not replayed them
			{Emit: "result", Text: "A done"},
			{Await: "user"}, // B must never reach this fenced process
		},
		[]scriptedTurn{
			messageTurn("turn-A", "do A"),
			refilableCurrentWorkSteerTurn("current-work", "turn-A", "adjust A only"),
			messageTurn("turn-B", "do B"),
		}, nil)

	// The fence itself is unchanged: this generation is dead, and B is not written into it.
	for _, frame := range run.fake.Stdin() {
		if userFrameText(t, frame) == "do B" {
			t.Fatal("B was written into the Claude generation fenced at A's result")
		}
	}
	settled := run.turnResult("current-work")
	if settled == nil || settled.Status != stSucceeded || settled.Subtype != subtypeSteerRequeue {
		t.Fatalf("CURRENT_WORK settled as %+v, want a re-file, not a failure", settled)
	}
	// Said out loud: this message already has a bubble open, and leaving it on "Delivering…"
	// until the re-delivery lands is the silence every one of these states exists to prevent.
	states := run.deliveryStates("current-work")
	if len(states) == 0 || states[len(states)-1] != string(deliveryRequeued) {
		t.Fatalf("CURRENT_WORK delivery states = %v, want terminal requeued", states)
	}
	for _, state := range states {
		if state == string(deliveryFailed) {
			t.Fatalf("a re-filed message was also reported undelivered: %v", states)
		}
	}
	if settled := run.turnResult("turn-A"); settled == nil || settled.Status != stSucceeded {
		t.Fatalf("target A settled as %+v, want its valid result preserved", settled)
	}
}

// The same unread frame when the turn it was aimed at is STOPPED (owner, 2026-10-16: option A). The
// fence still kills the generation, but the message does not go back to the queue: run as a turn of
// its own, it would start the work the person just stopped. It is reported undelivered, saying the
// Stop is why, and its own turn settles as a failed steer.
func TestSessionCurrentWorkSteerUnreadWhenItsTurnIsStoppedIsNotDelivered(t *testing.T) {
	// The Stop arrives once the engine holds the steer's frame: the "Waiting to be read" moment.
	stop := interruptTurn("stop")
	stop.afterEngineRead = "current-work"
	run := runDeliverySession(t,
		[]fakeStep{
			{Await: "user"},
			{Emit: "replay_user"},
			{Emit: "tool_use", ToolUseID: "toolu_A", ToolName: "Bash", Input: map[string]interface{}{"command": "make"}},
			{Await: "user"}, // CURRENT_WORK bytes reached stdin, but Claude has not replayed them
			{Await: "control_request", Subtype: ctrlInterrupt},
			{Emit: "control_response"},
			{Emit: "result", Subtype: "error_during_execution", Text: "interrupted"},
			{Await: "user"}, // nothing may reach this fenced process
		},
		[]scriptedTurn{
			messageTurn("turn-A", "do A"),
			refilableCurrentWorkSteerTurn("current-work", "turn-A", "adjust A only"),
			stop,
		}, nil)

	settled := run.turnResult("current-work")
	if settled == nil || settled.Status != stFailed || settled.Subtype != subtypeSteer {
		t.Fatalf("CURRENT_WORK settled as %+v, want a failed steer receipt, not a re-file", settled)
	}
	states := run.deliveryStates("current-work")
	if len(states) == 0 || states[len(states)-1] != string(deliveryFailed) {
		t.Fatalf("CURRENT_WORK delivery states = %v, want terminal failed", states)
	}
	for _, state := range states {
		if state == string(deliveryRequeued) {
			t.Fatalf("a steer the person stopped was handed back to run as a turn of its own: %v", states)
		}
	}
	reason := ""
	for _, report := range run.deliveryReports() {
		if report["turnId"] == "current-work" && report["delivery"] == string(deliveryFailed) {
			reason, _ = report["reason"].(string)
		}
	}
	if reason != errCurrentWorkTargetInterrupted.Error() || !strings.Contains(reason, "Stop") ||
		!strings.Contains(settled.Result, reason) {
		t.Fatalf("the undelivered steer says %q (settled with %q); want the Stop named as the reason", reason, settled.Result)
	}
	if got := run.turnResult("turn-A"); got == nil || got.Status != stInterrupted {
		t.Fatalf("target A settled as %+v, want %s", got, stInterrupted)
	}
}

// A steer that arrives with nothing to join, from a control plane that can re-file it. Nothing
// has been said about this message yet, so the re-file says nothing either: the delivery that
// runs it writes the one bubble it gets, and a bubble here would show it twice.
func TestSessionRefilesASteerWithNoTurnToJoinSilently(t *testing.T) {
	steer := raceySteerTurn("steer-1", "too early")
	steer.turn.SteerRequeue = true
	run := runDeliverySession(t,
		[]fakeStep{
			{Emit: "system_init"},
			{Await: "user"}, // never satisfied: the only turn offered is a steer
			{Emit: "eof"},
		},
		[]scriptedTurn{steer},
		func(r *deliverySession) bool { return r.turnResult("steer-1") != nil })

	settled := run.turnResult("steer-1")
	if settled == nil || settled.Status != stSucceeded || settled.Subtype != subtypeSteerRequeue {
		t.Fatalf("the re-filed steer settled as %+v, want a re-file receipt", settled)
	}
	if _, opened := run.userBubbles()["steer-1"]; opened {
		t.Error("the re-file opened a bubble; the delivery that runs the message writes that one")
	}
	if reports := run.deliveryStates("steer-1"); len(reports) != 0 {
		t.Errorf("the re-file reported delivery states %v, want none before it is delivered", reports)
	}
	if len(run.fake.Stdin()) != 0 {
		t.Errorf("a steer with no turn to steer was written to the engine: %v", run.fake.Stdin())
	}
}

// `/compact` ends with the same result the resume carrier does — success, num_turns 0, an empty
// result and no assistant text — because its "Compacted" comes back as a <local-command-stdout>
// user message (captured off Claude Code 2.1.325). Dropped as a carrier, the turn never completed
// and the session sat RUNNING for good. The compact_boundary ahead of it is what tells them apart.
func TestCompactTurnCompletesDespiteCarrierShapedResult(t *testing.T) {
	zero := 0
	run := runDeliverySession(t,
		[]fakeStep{
			{Await: "user"},
			{Emit: "system_status", Subtype: "compact_boundary"},
			{Emit: "local_command_stdout", Text: "Compacted "},
			{Emit: "result", NumTurns: &zero},
			{Emit: "eof"},
		},
		[]scriptedTurn{messageTurn("turn-1", "/compact")}, nil)

	if got := run.turnResult("turn-1"); got == nil || got.Status != stSucceeded {
		t.Fatalf("turn-1 = %+v, want it completed as succeeded", got)
	}
}
