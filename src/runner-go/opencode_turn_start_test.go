package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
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

// openCodeLinkEvents has the session loop run one delivery on a fake OpenCode, its events numbered for the link as a
// session's are, and returns the durable ones. With diesAtStart the runner is gone the moment OpenCode has reported its
// first step: nothing emitted after it counts.
func openCodeLinkEvents(t *testing.T, script string, delivery RunInboxResponse, diesAtStart bool) []RunEvent {
	t.Helper()
	dir := t.TempDir()
	writeFakeBin(t, dir, providerOpenCode, `if [ "$1" = "--version" ]; then echo 1.19.6; exit 0; fi
cat > /dev/null
`+script)
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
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
		&ClaimedSession{SessionID: "s1", RuntimeSessionID: "ses_1", Agent: AgentExecConfig{Env: map[string]string{}}},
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
	taken := openCodeLinkEvents(t, `printf '%s\n' '{"type":"step_start","timestamp":1,"sessionID":"ses_1","part":{"type":"step-start"}}'
exec tail -f /dev/null`, RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "deploy it"}, true)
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
