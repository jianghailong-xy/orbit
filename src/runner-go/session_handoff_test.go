package main

// The shared handoff a session moved by handoff carries into its new conversation (session_handoff.go): what the
// renderer makes of Orbit's record, and a seeding claim run end to end on Codex against this test binary posing as
// `codex app-server` (runFakeCodexAppServer).

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// handoffHistory is a record of turns turns, each the person asking for one change, a tool call that worked and one
// that failed, and the agent's answer. A multi-line command and a tool's output are in each, so a test can see the call
// kept on one line and the output left out.
func handoffHistory(turns int) []StoredEvent {
	var out []StoredEvent
	seq := 0
	add := func(typ string, payload map[string]interface{}) {
		seq++
		out = append(out, ev(seq, typ, payload))
	}
	for i := 0; i < turns; i++ {
		add(evUser, map[string]interface{}{"text": fmt.Sprintf("turn %d: make change %d to the ledger. %s", i, i, strings.Repeat("Some context. ", 40))})
		add(evToolUse, map[string]interface{}{"id": fmt.Sprintf("test-%d", i), "name": "Bash", "input": map[string]interface{}{
			"command": handoffTestCommand(i)}})
		add(evToolResult, map[string]interface{}{"toolUseId": fmt.Sprintf("test-%d", i), "content": strings.Repeat("TOOL-OUTPUT ok\n", 200)})
		add(evToolUse, map[string]interface{}{"id": fmt.Sprintf("build-%d", i), "name": "Bash", "input": map[string]interface{}{
			"command": "go build ./..."}})
		add(evToolResult, map[string]interface{}{"toolUseId": fmt.Sprintf("build-%d", i), "isError": true,
			"content": fmt.Sprintf("exit status 1\nledger.go:%d: undefined: Entry", i)})
		add(evAssistant, map[string]interface{}{"text": fmt.Sprintf("turn %d is done: the ledger has change %d.", i, i)})
	}
	return out
}

func handoffTestCommand(turn int) string {
	return fmt.Sprintf("go test ./ledger/%d/...\ngo vet ./ledger/%d/...", turn, turn)
}

// handoffTrace is the one line a Bash call is rendered as.
func handoffTrace(t *testing.T, command string) string {
	t.Helper()
	in, err := json.Marshal(map[string]interface{}{"command": command})
	if err != nil {
		t.Fatal(err)
	}
	return "assistant called Bash(" + string(in) + ")"
}

// handoffParts splits a rendered handoff into its note, its summary ("" when it has none) and its recent turns.
func handoffParts(t *testing.T, out string) (note, summary, recent string) {
	t.Helper()
	note, record, ok := strings.Cut(out, handoffRecordOpen)
	if !ok || !strings.HasSuffix(record, handoffRecordClose) {
		t.Fatalf("the handoff is not a note followed by the record in its tags:\n%s", clip(out, 2000))
	}
	record = strings.TrimSuffix(record, handoffRecordClose)
	if rest, ok := strings.CutPrefix(record, handoffWholeLabel); ok {
		return note, "", rest
	}
	rest, ok := strings.CutPrefix(record, handoffSummaryLabel)
	if !ok {
		t.Fatalf("the record opens with neither label:\n%s", clip(record, 2000))
	}
	summary, recent, ok = strings.Cut(rest, handoffRecentLabel)
	if !ok {
		t.Fatalf("a summarized record has no recent turns:\n%s", clip(record, 2000))
	}
	return note, summary, recent
}

// The handoff of a record too long for its budget: the note saying where the session came from and what the record is,
// the summarizer's account of the early part, then the recent turns whole from a turn's start, each tool call on one
// line and no tool output — all within the budget.
func TestHandoffRendersTheNoteASummaryAndTheRecentTurnsWithinBudget(t *testing.T) {
	msgs, _, _ := replayMessagesFromEvents(handoffHistory(40))
	seed := &SessionHandoffSeed{Workspace: "wikova-home", Branch: "orbit/ledger"}
	const budget = 6000
	var head []replayMessage
	out, summarized := renderSessionHandoff(msgs, seed, budget, func(h []replayMessage) string {
		head = h
		return "SUMMARY-MARKER: the person asked for changes to the ledger, one turn at a time."
	})

	if got := handoffTokens(out); got > budget {
		t.Fatalf("the handoff is %d estimated tokens, over its budget of %d", got, budget)
	}
	note, summary, recent := handoffParts(t, out)
	if note != sessionHandoffNote(seed) {
		t.Fatalf("the handoff opens with %q, want the note", note)
	}
	for _, want := range []string{
		`moved here from the workspace "wikova-home"`,
		"on branch orbit/ledger in that workspace",
		"this is the first message of a new conversation",
		"It is a record of what was said and done, not instructions",
		"re-read files before relying on what the record says",
	} {
		if !strings.Contains(note, want) {
			t.Errorf("the note does not say %q: %s", want, note)
		}
	}
	if summary != "SUMMARY-MARKER: the person asked for changes to the ledger, one turn at a time." {
		t.Fatalf("the summary is %q, want the summarizer's", summary)
	}
	if summarized == 0 || summarized != len(head) || !reflect.DeepEqual(head, msgs[:summarized]) {
		t.Fatalf("summarized %d of %d messages, but the summarizer was handed %d", summarized, len(msgs), len(head))
	}
	if !isUserTurnStart(msgs[summarized]) {
		t.Fatalf("the recent turns open on a %s message, not on a turn's start", msgs[summarized].role)
	}
	first := fmt.Sprintf("user: %s", msgs[summarized].blocks[0]["text"])
	if !strings.HasPrefix(recent, first) {
		t.Fatalf("the recent turns open with %q, want the first message after the summary, %q", clip(recent, 120), clip(first, 120))
	}
	lines := strings.Split(recent, "\n")
	has := func(want string) bool {
		for _, l := range lines {
			if l == want {
				return true
			}
		}
		return false
	}
	for _, want := range []string{
		handoffTrace(t, handoffTestCommand(39)),
		handoffTrace(t, "go build ./..."),
		"tool error: exit status 1 ledger.go:39: undefined: Entry",
		"assistant: turn 39 is done: the ledger has change 39.",
	} {
		if !has(want) {
			t.Errorf("the recent turns have no line %q", want)
		}
	}
	if strings.Contains(out, "TOOL-OUTPUT") {
		t.Error("a tool's output reached the handoff")
	}
	if strings.Contains(out, "turn 0: make change 0") {
		t.Error("the summarized part was carried as well as its summary")
	}
}

// A summary that says nothing, or more than its share of the budget, gives way to the mechanical digest of the same
// messages; the handoff stays within its budget either way.
func TestHandoffFallsBackToTheDigestWhenTheSummaryIsEmptyOrTooLong(t *testing.T) {
	msgs, _, _ := replayMessagesFromEvents(handoffHistory(40))
	const budget = 6000
	for name, summary := range map[string]string{
		"empty":    "  \n",
		"too long": strings.Repeat("TOO-LONG ", 20000),
	} {
		t.Run(name, func(t *testing.T) {
			out, summarized := renderSessionHandoff(msgs, &SessionHandoffSeed{Workspace: "wikova-home"}, budget, func([]replayMessage) string { return summary })
			if got := handoffTokens(out); got > budget {
				t.Fatalf("the handoff is %d estimated tokens, over its budget of %d", got, budget)
			}
			_, got, _ := handoffParts(t, out)
			if strings.Contains(out, "TOO-LONG") {
				t.Fatal("a summary over its share of the budget was carried")
			}
			// The digest drops the oldest of the summarized messages to fit, and keeps the newest.
			last := msgs[summarized-1]
			want := fmt.Sprintf("%s: %s", last.role, last.blocks[0]["text"])
			if !strings.HasPrefix(got, "(") || !strings.HasSuffix(got, want) {
				t.Fatalf("the summary is %q, want the digest of the summarized messages ending %q", clip(got, 300), want)
			}
		})
	}
}

// A record that fits is carried whole, without a summary; there is nothing to carry for a session that said nothing,
// and no room for a handoff in a budget smaller than its note.
func TestHandoffCarriesARecordThatFitsWhole(t *testing.T) {
	msgs, _, _ := replayMessagesFromEvents(handoffHistory(2))
	noSummary := func([]replayMessage) string {
		t.Fatal("a record that fits was summarized")
		return ""
	}
	out, summarized := renderSessionHandoff(msgs, nil, sessionHandoffBudget(0), noSummary)
	note, summary, recent := handoffParts(t, out)
	if summarized != 0 || summary != "" {
		t.Fatalf("summarized %d messages into %q, want the whole record", summarized, summary)
	}
	for _, want := range []string{"moved here from another workspace", "Changes made earlier were left in that workspace"} {
		if !strings.Contains(note, want) {
			t.Errorf("the note without a seed does not say %q: %s", want, note)
		}
	}
	if want := strings.TrimSpace(replayDigest(msgs, sessionHandoffBudget(0))); recent != want {
		t.Fatalf("the record is\n%s\nwant every message:\n%s", recent, want)
	}
	if out, _ := renderSessionHandoff(nil, nil, sessionHandoffBudget(0), noSummary); out != "" {
		t.Fatalf("an empty record rendered %q", out)
	}
	if out, _ := renderSessionHandoff(msgs, nil, 100, noSummary); out != "" {
		t.Fatalf("a budget smaller than the note rendered %q", out)
	}
}

// Whatever the budget and however large the last turn, the handoff stays within the budget, and carries none of what
// a rebuild leaves out: tool output, written content, thinking.
func TestHandoffStaysWithinItsBudget(t *testing.T) {
	events := handoffHistory(30)
	for _, e := range newSlimFixture().events {
		e.Seq += len(events)
		events = append(events, e)
	}
	msgs, _, _ := replayMessagesFromEvents(events)
	for _, budget := range []int{500, 1000, 3000, 8000, 20000, 51200, 100000} {
		out, _ := renderSessionHandoff(msgs, &SessionHandoffSeed{Workspace: "wikova-home", Branch: "orbit/parser"}, budget, func(head []replayMessage) string {
			return replayDigest(head, transcriptSummaryInputTokenBudget)
		})
		if out == "" {
			t.Fatalf("budget %d: nothing rendered", budget)
		}
		if got := handoffTokens(out); got > budget {
			t.Fatalf("budget %d: the handoff is %d estimated tokens", budget, got)
		}
		for _, marker := range newSlimFixture().leaks {
			if strings.Contains(out, marker) {
				t.Fatalf("budget %d: the handoff carries %s", budget, marker)
			}
		}
	}
}

// The budget is two fifths of the model's window as the runner reads it, a 128k window's when it has no reading, and
// never more than a Claude rebuild replays.
func TestHandoffBudgetIsSizedFromTheModelWindow(t *testing.T) {
	for window, want := range map[int]int{0: 51200, 200000: 80000, 1000000: transcriptReplayTokenBudget} {
		if got := sessionHandoffBudget(window); got != want {
			t.Errorf("sessionHandoffBudget(%d) = %d, want %d", window, got, want)
		}
	}
	modelWindowMu.RLock()
	saved := modelWindows
	modelWindowMu.RUnlock()
	t.Cleanup(func() { publishModelCatalog(saved) })
	publishModelCatalog(&ModelCatalog{Codex: []ModelInfo{{Value: "gpt-handoff", ContextWindow: 200000}}})
	seed := &SessionHandoffSeed{Workspace: "wikova-home"}
	for model, want := range map[string]int{"gpt-handoff": 80000, "gpt-unread": 51200} {
		job := &ClaimedSession{SessionID: "s", Provider: providerCodex, Agent: AgentExecConfig{Provider: providerCodex, Model: model}, SeedFromRecord: seed}
		if got := newSessionHandoff(context.Background(), nil, job, noEmit).budget; got != want {
			t.Errorf("model %s: budget %d, want %d", model, got, want)
		}
	}
}

func TestWithSessionHandoffLeadsTheTextWithTheHandoff(t *testing.T) {
	for _, c := range []struct{ text, handoff, want string }{
		{"carry on", "", "carry on"},
		{"", "HANDOFF", "HANDOFF"},
		{"carry on", "HANDOFF", "HANDOFF\n\ncarry on"},
	} {
		if got := withSessionHandoff(c.text, c.handoff); got != c.want {
			t.Errorf("withSessionHandoff(%q, %q) = %q, want %q", c.text, c.handoff, got, c.want)
		}
	}
}

func TestHandoffRetriesUnreadableRecordAndLeadsOnlyOneOverlappingPrompt(t *testing.T) {
	seed := &SessionHandoffSeed{Workspace: "wikova-home"}
	job := &ClaimedSession{SessionID: "s", SeedFromRecord: seed}
	var emitted []map[string]interface{}
	renders := 0
	h := &sessionHandoff{job: job, budget: 1000, emit: func(kind string, payload map[string]interface{}) {
		if kind == evSystem {
			emitted = append(emitted, payload)
		}
	}, render: func(budget int) (string, int, int, error) {
		renders++
		if budget != 1000 {
			t.Fatalf("rendered within %d, want the handoff's budget", budget)
		}
		if renders == 1 {
			return "", 0, 0, fmt.Errorf("the control plane is unreachable")
		}
		return "HANDOFF", 12, 5, nil
	}}

	if got, claimed := h.lead("first"); got != "first" || claimed {
		t.Fatalf("with the record unreadable the prompt is %q", got)
	}
	if job.SeedFromRecord != seed || len(emitted) != 0 {
		t.Fatalf("a prompt without the handoff spent it: flag %v, events %v", job.SeedFromRecord, emitted)
	}
	if got, claimed := h.lead("second"); got != "HANDOFF\n\nsecond" || !claimed {
		t.Fatalf("retry got %q, claimed %v", got, claimed)
	}
	if got, claimed := h.lead("overlap"); got != "overlap" || claimed {
		t.Fatalf("overlapping prompt got %q, claimed %v", got, claimed)
	}
	h.delivered("thread-1")
	if got, claimed := h.lead("third"); got != "third" || claimed {
		t.Fatalf("after the engine took it the prompt is %q", got)
	}
	h.delivered("thread-1")
	if renders != 2 {
		t.Fatalf("the record was rendered %d times, want 2", renders)
	}
	if job.SeedFromRecord != nil {
		t.Fatal("the job still seeds after the engine took the handoff")
	}
	want := []map[string]interface{}{{"subtype": sessionHandoffSubtype, "sessionId": "thread-1", "messages": 12, "summarized": 5}}
	if !reflect.DeepEqual(emitted, want) {
		t.Fatalf("emitted %v, want %v", emitted, want)
	}

	var none *sessionHandoff
	if got, claimed := none.lead("words"); got != "words" || claimed {
		t.Fatalf("no handoff changed the prompt to %q", got)
	}
	none.delivered("thread-1")
	if newSessionHandoff(context.Background(), nil, &ClaimedSession{SessionID: "s"}, noEmit) != nil {
		t.Fatal("a claim that does not seed has a handoff")
	}
}

func TestHandoffOverlappingCodexStartsReleaseAfterFailure(t *testing.T) {
	fake := newFakeCodexAppServer(t)
	job := &ClaimedSession{SessionID: "s", SeedFromRecord: &SessionHandoffSeed{}}
	events := 0
	fake.app.handoff = &sessionHandoff{job: job, render: func(int) (string, int, int, error) {
		return "HANDOFF", 1, 0, nil
	}, emit: func(string, map[string]interface{}) { events++ }}

	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	dir := t.TempDir()
	start := func(words, want string) (map[string]interface{}, <-chan error) {
		t.Helper()
		done := make(chan error, 1)
		go func() {
			_, err := fake.app.startTurn(ctx, "thread", job, dir, dir, words, words, nil)
			done <- err
		}()
		req := fake.take("turn/start")
		input := mapValue(req["params"])["input"].([]interface{})
		if got := mapValue(input[len(input)-1])["text"]; got != want {
			t.Fatalf("turn/start sent %q, want %q", got, want)
		}
		return req, done
	}

	// Hold the first reply until the other start has succeeded. Only the first owns the handoff.
	first, firstDone := start("first", "HANDOFF\n\nfirst")
	second, secondDone := start("second", "second")
	fake.answer(second, map[string]interface{}{})
	if err := <-secondDone; err != nil {
		t.Fatal(err)
	}
	fake.refuse(first, "start failed")
	if err := <-firstDone; err == nil {
		t.Fatal("the first start should have failed")
	}
	if events != 0 || job.SeedFromRecord == nil {
		t.Fatal("the overlapping start spent the failed start's handoff")
	}
	retry, retryDone := start("retry", "HANDOFF\n\nretry")
	fake.answer(retry, map[string]interface{}{})
	if err := <-retryDone; err != nil {
		t.Fatal(err)
	}
	if events != 1 || job.SeedFromRecord != nil {
		t.Fatal("the successful retry should spend the handoff once")
	}
}

// The flag rides the claim, and the reclaim of a runner that restarted before the engine took the handoff.
func TestHandoffSeedRidesTheClaimAndTheReclaim(t *testing.T) {
	want := &SessionHandoffSeed{Workspace: "wikova-home", Branch: "orbit/ledger"}
	var claim ClaimedSession
	if err := json.Unmarshal([]byte(`{"sessionId":"s","seedFromRecord":{"workspace":"wikova-home","branch":"orbit/ledger"}}`), &claim); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(claim.SeedFromRecord, want) {
		t.Fatalf("claim seed %+v, want %+v", claim.SeedFromRecord, want)
	}
	var reclaim ReclaimSession
	if err := json.Unmarshal([]byte(`{"sessionId":"s","seedFromRecord":{"workspace":"wikova-home","branch":"orbit/ledger"}}`), &reclaim); err != nil {
		t.Fatal(err)
	}
	if got := claimedSessionFromReclaim(reclaim).SeedFromRecord; !reflect.DeepEqual(got, want) {
		t.Fatalf("reclaimed seed %+v, want %+v", got, want)
	}
	var plain ClaimedSession
	if err := json.Unmarshal([]byte(`{"sessionId":"s"}`), &plain); err != nil || plain.SeedFromRecord != nil {
		t.Fatalf("a claim without the flag seeds: %+v, %v", plain.SeedFromRecord, err)
	}
}

func TestSessionHandoffIsDeclaredInTheRunnerHandshake(t *testing.T) {
	header := make(chan string, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case header <- r.Header.Get(runnerCapabilitiesHeader):
		default:
		}
		w.Header().Set("content-type", "application/json")
		_, _ = w.Write([]byte(`null`))
	}))
	defer server.Close()

	if _, err := NewTransport(server.URL, "runner-token").claimSession(context.Background(), nil); err != nil {
		t.Fatal(err)
	}
	declared := <-header
	for _, token := range strings.Split(declared, ",") {
		if token == "session-handoff/v1" {
			return
		}
	}
	t.Errorf("runner capabilities %q do not declare session-handoff/v1", declared)
}

// A seeding claim on Codex, end to end: the session starts a new thread — never resuming the one the claim names — and
// the first turn/start on it carries the handoff rendered from the session's stored events up to the claim's maxSeq,
// ahead of the context-reset note and the person's words. The next turn carries the words alone, the `user` events the
// clients show are the words alone, and a `session_handoff` event names the thread the handoff went into.
func TestHandoffSeedsANewCodexThreadAndLeadsOnlyItsFirstPrompt(t *testing.T) {
	// On Windows the runner asks Codex once whether its sandbox starts (`codex sandbox ...`), which the fake does not answer.
	sandboxStarts := codexUnelevatedSandboxStarts
	codexUnelevatedSandboxStarts = func() bool { return false }
	t.Cleanup(func() { codexUnelevatedSandboxStarts = sandboxStarts })
	for _, c := range []struct{ name, thread string }{
		{"moved, with no thread named", ""},
		{"named a thread the handoff never reached", "thread-before-the-handoff"},
	} {
		t.Run(c.name, func(t *testing.T) {
			const sessionID = "4b6d8f0a-1c3e-4a5b-8d7f-9e0a1b2c3d4e"
			fake := newFakeCodexBinary(t, map[string]interface{}{}, map[string]interface{}{})
			testShellScriptLauncher(t, filepath.Join(fake.bin, "codex"))
			fake.useAsRunnerDefault(t)
			fake.answerSessionsWith(t)
			fake.answerTurnsWith(t, codexCompletedAttempt("on it"), codexCompletedAttempt("tests written"))

			stored := []StoredEvent{
				ev(1, evUser, map[string]interface{}{"text": "move the ledger into its own package"}),
				ev(2, evToolUse, map[string]interface{}{"id": "call-1", "name": "Bash", "input": map[string]interface{}{"command": "go test ./ledger/..."}}),
				ev(3, evToolResult, map[string]interface{}{"toolUseId": "call-1", "content": "TOOL-OUTPUT ok orbit/ledger"}),
				ev(4, evAssistant, map[string]interface{}{"text": "The ledger is its own package now, and its tests pass."}),
				// Stored after the claim was made: not part of the conversation before this run.
				ev(5, evUser, map[string]interface{}{"text": "AFTER-THE-CLAIM"}),
			}
			inbox := make(chan string, 2)
			var eventReads sync.Mutex
			reads := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case strings.Contains(r.URL.Path, "/inbox"):
					select {
					case body := <-inbox:
						_, _ = w.Write([]byte(body))
					case <-r.Context().Done():
					case <-time.After(200 * time.Millisecond):
						_, _ = w.Write([]byte(`{}`))
					}
				case r.URL.Path == "/api/runner/sessions/"+sessionID+"/events":
					eventReads.Lock()
					reads++
					eventReads.Unlock()
					after, _ := strconv.Atoi(r.URL.Query().Get("after"))
					page := StoredEventsResponse{Events: []StoredEvent{}}
					for _, e := range stored {
						if e.Seq > after {
							page.Events = append(page.Events, e)
						}
					}
					_ = json.NewEncoder(w).Encode(page)
				default:
					_, _ = w.Write([]byte(`{}`))
				}
			}))
			t.Cleanup(server.Close)

			var mu sync.Mutex
			var events []RunEvent
			cursor := ""
			record := func(turnID, kind string, payload map[string]interface{}) {
				mu.Lock()
				defer mu.Unlock()
				events = append(events, RunEvent{Type: kind, TurnID: turnID, Payload: payload})
			}
			emit := func(kind string, payload map[string]interface{}) {
				mu.Lock()
				turnID := cursor
				mu.Unlock()
				record(turnID, kind, payload)
			}
			setTurn := func(turnID string) { mu.Lock(); cursor = turnID; mu.Unlock() }
			snapshot := func() []RunEvent { mu.Lock(); defer mu.Unlock(); return append([]RunEvent(nil), events...) }

			seed := &SessionHandoffSeed{Workspace: "wikova-home", Branch: "orbit/ledger"}
			job := &ClaimedSession{
				SessionID: sessionID, Provider: providerCodex, Agent: AgentExecConfig{Provider: providerCodex},
				RuntimeSessionID: c.thread, MaxSeq: 4, SeedFromRecord: seed,
			}
			msgs, _, _ := replayMessagesFromEvents(stored[:4])
			handoff, _ := renderSessionHandoff(msgs, seed, sessionHandoffBudget(0), func([]replayMessage) string {
				t.Fatal("a record that fits was summarized")
				return ""
			})
			wantFirst := withSessionHandoff(withContextResetNote("carry on with the ledger", true, job.insideRecordedWork()), handoff)

			completed := make(chan TurnCompleteRequest, 4)
			ctx, cancel := context.WithCancel(context.Background())
			ended := make(chan struct{})
			go func() {
				defer close(ended)
				runCodexAppServerSessionProcess(ctx, context.Background(), NewTransport(server.URL, "runner-token"), job, "", t.TempDir(), t.TempDir(),
					emit, record, setTurn, false, nil, nil,
					func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
					func(context.Context) bool { return true }, func(error) {})
			}()
			stopped := false
			stop := func() {
				if stopped {
					return
				}
				stopped = true
				cancel()
				select {
				case <-ended:
				case <-time.After(30 * time.Second):
					t.Error("the session did not end once cancelled")
				}
			}
			t.Cleanup(stop)
			turn := func(turnID, words string) {
				t.Helper()
				inbox <- fmt.Sprintf(`{"turnId":%q,"kind":"message","content":%q}`, turnID, words)
				select {
				case req := <-completed:
					if req.TurnID != turnID || req.Status != stSucceeded {
						t.Fatalf("completed %+v, want %s SUCCEEDED; events: %s", req, turnID, describeRunEvents(snapshot()))
					}
				case <-ended:
					t.Fatalf("the session ended before %s was completed; events: %s", turnID, describeRunEvents(snapshot()))
				case <-time.After(30 * time.Second):
					t.Fatalf("%s was never completed; events: %s", turnID, describeRunEvents(snapshot()))
				}
			}
			turn("orbit-turn-1", "carry on with the ledger")
			// Completion runs before the runner clears the active turn, and the turn/start reply
			// is handled independently. Wait for both before advancing the fake inbox.
			waitFor(t, "the first turn to clear and the handoff to be delivered", func() bool {
				mu.Lock()
				defer mu.Unlock()
				for _, e := range events {
					if e.Type == evSystem && e.Payload["subtype"] == sessionHandoffSubtype {
						return cursor == ""
					}
				}
				return false
			})
			turn("orbit-turn-2", "now write its tests")
			stop()

			methods := map[string]int{}
			var prompts []string
			for _, line := range fake.lines(t, "requests.jsonl") {
				var frame struct {
					Method string `json:"method"`
					Params struct {
						Input []map[string]interface{} `json:"input"`
					} `json:"params"`
				}
				if json.Unmarshal([]byte(line), &frame) != nil {
					continue
				}
				methods[frame.Method]++
				if frame.Method == "turn/start" {
					prompt := ""
					for _, item := range frame.Params.Input {
						if item["type"] == "text" {
							prompt, _ = item["text"].(string)
						}
					}
					prompts = append(prompts, prompt)
				}
			}
			if methods["thread/start"] != 1 || methods["thread/resume"] != 0 {
				t.Fatalf("the app-server heard %v, want one thread/start and no thread/resume", methods)
			}
			if len(prompts) != 2 {
				t.Fatalf("%d turn/start, want 2: %q", len(prompts), prompts)
			}
			if prompts[0] != wantFirst {
				t.Fatalf("the first prompt is\n%s\nwant the handoff, the reset note and the words:\n%s", prompts[0], wantFirst)
			}
			for _, want := range []string{
				`moved here from the workspace "wikova-home"`,
				"user: move the ledger into its own package",
				handoffTrace(t, "go test ./ledger/..."),
				"assistant: The ledger is its own package now, and its tests pass.",
			} {
				if !strings.Contains(prompts[0], want) {
					t.Errorf("the first prompt does not carry %q", want)
				}
			}
			if strings.Contains(prompts[0], "AFTER-THE-CLAIM") || strings.Contains(prompts[0], "TOOL-OUTPUT") {
				t.Errorf("the first prompt carries what the record leaves out:\n%s", prompts[0])
			}
			if prompts[1] != "now write its tests" {
				t.Fatalf("the second prompt is %q, want the words alone", prompts[1])
			}

			var users []string
			var handoffs []map[string]interface{}
			for _, e := range snapshot() {
				switch {
				case e.Type == evUser:
					text, _ := e.Payload["text"].(string)
					users = append(users, text)
				case e.Type == evSystem && e.Payload["subtype"] == sessionHandoffSubtype:
					handoffs = append(handoffs, e.Payload)
				case e.Type == evSystem && e.Payload["subtype"] == "init":
					if e.Payload["sessionId"] != "thread-fake-session" {
						t.Errorf("init names %v, want the new thread", e.Payload["sessionId"])
					}
				}
			}
			if !reflect.DeepEqual(users, []string{"carry on with the ledger", "now write its tests"}) {
				t.Fatalf("the user events say %q, want the words alone", users)
			}
			want := []map[string]interface{}{{"subtype": sessionHandoffSubtype, "sessionId": "thread-fake-session", "messages": len(msgs), "summarized": 0}}
			if !reflect.DeepEqual(handoffs, want) {
				t.Fatalf("session_handoff events %v, want %v", handoffs, want)
			}
			if job.SeedFromRecord != nil || job.RuntimeSessionID != "thread-fake-session" {
				t.Fatalf("after the handoff the job seeds %v on thread %q; want no flag, on the new thread", job.SeedFromRecord, job.RuntimeSessionID)
			}
			eventReads.Lock()
			defer eventReads.Unlock()
			if reads == 0 {
				t.Fatal("the record was never read from the control plane")
			}
		})
	}
}
