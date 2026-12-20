package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

// openCodeTurnStartFixture is every durable event the runner has put on the link for an OpenCode turn whose first step
// has started and which has produced nothing yet. The server's half reads it: runner-link-events.pg.spec.ts sends these
// events through the link's ingest and has the turn handed out again.
const openCodeTurnStartFixture = "testdata/opencode-turn-start.json"

type openCodeTurnStartEvent struct {
	Type    string                 `json:"type"`
	Payload map[string]interface{} `json:"payload"`
}

// fakeOpenCode1 is an OpenCode 1 on PATH that reads its prompt and then runs script.
func fakeOpenCode1(t *testing.T, script string) string {
	t.Helper()
	dir := t.TempDir()
	writeFakeBin(t, dir, providerOpenCode, `if [ "$1" = "--version" ]; then echo 1.19.6; exit 0; fi
cat > /dev/null
`+script)
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	return dir
}

// openCodeLinkEvents has the session loop run one delivery on the OpenCode on PATH, its events numbered for the link as
// a session's are, and returns the durable ones. With diesAtStart the runner is gone the moment OpenCode has reported
// its first step: nothing emitted after it counts.
func openCodeLinkEvents(t *testing.T, env map[string]string, delivery RunInboxResponse, diesAtStart bool) []RunEvent {
	t.Helper()
	dir := t.TempDir()
	completed := make(chan struct{})
	var handed sync.Once
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var next *RunInboxResponse
		handed.Do(func() { next = &delivery })
		if next == nil {
			select {
			case <-completed:
				next = &RunInboxResponse{TurnID: "end-1", Kind: "end"}
			case <-r.Context().Done():
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(next)
	}))
	t.Cleanup(srv.Close)

	rig, _ := newLinkEventsRig(t)
	rig.useLink(t)
	stream, buf := linkSessionBuffer(rig, "session-opencode")
	t.Cleanup(stream.release)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	var mu sync.Mutex
	dead := false
	emit := func(typ string, payload map[string]interface{}) {
		mu.Lock()
		defer mu.Unlock()
		if dead {
			return
		}
		buf.add(delivery.TurnID, typ, payload, nil)
		if diesAtStart && typ == evSystem && payload["subtype"] == "step_start" {
			dead = true
			cancel()
		}
	}
	runOpenCodeSessionProcess(ctx, context.Background(), NewTransport(srv.URL, "token"),
		&ClaimedSession{SessionID: "s1", RuntimeSessionID: "ses_1", Agent: AgentExecConfig{Env: env}},
		"", dir, dir, emit, func(_, typ string, payload map[string]interface{}) { emit(typ, payload) }, func(string) {}, false, nil,
		func(TurnCompleteRequest, ...context.Context) error { close(completed); return nil },
		func(context.Context) bool { return true }, func(error) {})
	mu.Lock()
	defer mu.Unlock()
	if diesAtStart && !dead {
		t.Fatal("OpenCode never reported its first step")
	}
	return buf.take()
}

// Regenerate with ORBIT_UPDATE_OPENCODE_TURN_START=1 go test -run TestOpenCodeTurnStartOverTheLink .
func TestOpenCodeTurnStartOverTheLink(t *testing.T) {
	fakeOpenCode1(t, `printf '%s\n' '{"type":"step_start","timestamp":1,"sessionID":"ses_1","part":{"type":"step-start"}}'
exec tail -f /dev/null`)
	taken := openCodeLinkEvents(t, map[string]string{}, RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "deploy it"}, true)
	events := []openCodeTurnStartEvent{}
	for _, ev := range taken {
		events = append(events, openCodeTurnStartEvent{Type: ev.Type, Payload: ev.Payload})
	}
	got, err := json.MarshalIndent(map[string]interface{}{
		"generatedBy": "src/runner-go/opencode_turn_start_test.go, with ORBIT_UPDATE_OPENCODE_TURN_START=1",
		"events":      events,
	}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	got = append(got, '\n')
	if os.Getenv("ORBIT_UPDATE_OPENCODE_TURN_START") == "1" {
		if err := os.WriteFile(openCodeTurnStartFixture, got, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(openCodeTurnStartFixture)
	if err != nil {
		t.Fatal(err)
	}
	var gotJSON, wantJSON interface{}
	if err := json.Unmarshal(got, &gotJSON); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(want, &wantJSON); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(gotJSON, wantJSON) {
		t.Errorf("%s is not what the runner sends now (regenerate with ORBIT_UPDATE_OPENCODE_TURN_START=1):\n%s", openCodeTurnStartFixture, got)
	}
}

// One row a turn says it started: the first step of a turn of several steps, and none of a turn handed out again with
// its start already recorded. Every other step stays a progress ping, which takes no seq.
func TestOpenCodeRecordsATurnsStartOnce(t *testing.T) {
	const twoSteps = `printf '%s\n' '{"type":"step_start","sessionID":"ses_1","part":{"type":"step-start"}}'
printf '%s\n' '{"type":"tool_use","sessionID":"ses_1","part":{"callID":"call_1","tool":"bash","state":{"status":"completed","input":{"command":"ls"},"output":"a"}}}'
printf '%s\n' '{"type":"step_start","sessionID":"ses_1","part":{"type":"step-start"}}'
printf '%s\n' '{"type":"text","sessionID":"ses_1","part":{"type":"text","text":"done"}}'`
	for _, c := range []struct {
		name           string
		runtimeStarted bool
		want           []string
	}{
		{"first delivery", false, []string{evUser, "step_start", evToolUse, evToolResult, evAssistant, evTurnEnd}},
		{"handed out again", true, []string{evUser, evToolUse, evToolResult, evAssistant, evTurnEnd}},
	} {
		t.Run(c.name, func(t *testing.T) {
			fakeOpenCode1(t, twoSteps)
			var got []string
			for i, ev := range openCodeLinkEvents(t, map[string]string{}, RunInboxResponse{TurnID: "turn-1", Kind: "message",
				Content: "deploy it", RuntimeStarted: c.runtimeStarted}, false) {
				if ev.Seq != i+1 {
					t.Errorf("event %d (%s) took seq %d", i+1, ev.Type, ev.Seq)
				}
				name := ev.Type
				if name == evSystem {
					name = stringField(ev.Payload, "subtype")
				}
				got = append(got, name)
			}
			if !reflect.DeepEqual(got, c.want) {
				t.Errorf("durable events %v, want %v", got, c.want)
			}
		})
	}
}

// The engine's stderr is emitted from a goroutine of its own, through the same emit as the turn's step_start: with
// stderr written around each step, the turn still records its start once, and every stderr line is kept. Run it with
// -race: the start's flag must be touched by the stdout loop alone.
func TestOpenCodeRecordsATurnsStartOnceBesideItsStderr(t *testing.T) {
	fakeOpenCode1(t, `for i in 1 2 3 4 5 6 7 8; do echo "warming $i" >&2; done
printf '%s\n' '{"type":"step_start","sessionID":"ses_1","part":{"type":"step-start"}}'
for i in 1 2 3 4 5 6 7 8; do echo "step $i" >&2; done
printf '%s\n' '{"type":"step_start","sessionID":"ses_1","part":{"type":"step-start"}}'
for i in 1 2 3 4 5 6 7 8; do echo "done $i" >&2; done
printf '%s\n' '{"type":"text","sessionID":"ses_1","part":{"type":"text","text":"done"}}'`)
	starts, stderr := 0, 0
	for _, ev := range openCodeLinkEvents(t, map[string]string{}, RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "deploy it"}, false) {
		if ev.Type != evSystem {
			continue
		}
		if ev.Payload["subtype"] == "step_start" {
			starts++
			if ev.Payload["provider"] != providerOpenCode {
				t.Errorf("the start goes as %v", ev.Payload)
			}
		}
		if _, ok := ev.Payload["stderr"]; ok {
			stderr++
		}
	}
	if starts != 1 || stderr != 24 {
		t.Errorf("%d starts and %d stderr lines stored, want 1 and 24", starts, stderr)
	}
}

// OpenCode 2, the version the runner installs, takes the attach branch: each turn's run attaches to the session's own
// loopback server. Its first step is recorded the same way. (The context gauge is the fake reporting its tokens.)
func TestOpenCode2RecordsATurnsStartOnTheAttachBranch(t *testing.T) {
	binDir := t.TempDir()
	writeFakeOpenCode2Bin(t, binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	stateDir := t.TempDir()
	var got []string
	for _, ev := range openCodeLinkEvents(t, map[string]string{"FAKE_STATE_DIR": stateDir},
		RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "deploy it"}, false) {
		name := ev.Type
		if name == evSystem {
			name = stringField(ev.Payload, "subtype") + "/" + stringField(ev.Payload, "provider")
		}
		if name == evAssistant && !strings.HasPrefix(stringField(ev.Payload, "text"), "attach:") {
			t.Errorf("the reply did not come through the server: %v", ev.Payload)
		}
		got = append(got, name)
	}
	if want := []string{evUser, "step_start/opencode", evAssistant, "context/", evTurnEnd}; !reflect.DeepEqual(got, want) {
		t.Errorf("durable events %v, want %v", got, want)
	}
	runs := readFakeRunRecords(t, stateDir)
	if len(runs) != 1 || runs[0].Mode != "attach" {
		t.Fatalf("the turn ran as %+v, want one attached run", runs)
	}
}
