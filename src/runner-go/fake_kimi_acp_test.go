package main

// A scripted stand-in for the `kimi` CLI speaking ACP over stdio, the fake_claude_test.go
// pattern for the Kimi engine: TestMain re-enters this binary as the child when the shim's
// env var is set, so the runner's exec.CommandContext("kimi", "acp") lands here.
//
// The script is the list of session/update payloads to stream when a session/prompt arrives,
// in order; {"sleepMs": N} is not an update but a beat of silence between two of them, which
// a test times a stretch of reasoning against. On the same prompt the child also writes the
// main agent's wire (turn.prompt + turn.ended) under the KIMI_CODE_HOME it was spawned with —
// through the overlay's sessions link, so it lands in the account home the runner reads the
// turn's outcome from (kimiTurnUsageLimit). A wires.json beside the script, when there is one,
// is the records each prompt appends instead, the nth prompt the nth entry (the last one past
// its end); prompts.json counts the prompts the fake was sent. An ownturn.json ({"ms": N}) has
// the fake open a turn of its own as a session resumes and end it N ms later, as kimi 2.6.0 does
// for a background task its previous process lost: a prompt sent meanwhile is answered end_turn at
// once with nothing streamed, and runs — on the wire only — when that turn ends.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// fakeKimiACPDirEnv starts this test binary as a scripted `kimi` CLI (TestMain).
const fakeKimiACPDirEnv = "ORBIT_FAKE_KIMI_ACP_DIR"

// The session id the fake's handshake hands back; the wire is written under it.
const fakeKimiACPSession = "kimi-fake-acp-session"

func runFakeKimiACP(dir string) int {
	if len(os.Args) >= 2 && os.Args[1] == "server" {
		return runFakeKimiServer(dir)
	}
	if len(os.Args) < 2 || os.Args[1] != "acp" {
		// Anything but an ACP/server session (a version probe) answers like the CLI would.
		fmt.Println("kimi 0.0.0-test")
		return 0
	}
	var updates []map[string]interface{}
	if data, err := os.ReadFile(filepath.Join(dir, "script.json")); err == nil {
		_ = json.Unmarshal(data, &updates)
	}
	var wires [][]map[string]interface{}
	if data, err := os.ReadFile(filepath.Join(dir, "wires.json")); err == nil {
		_ = json.Unmarshal(data, &wires)
	}
	var ownTurn struct {
		Ms         int    `json:"ms"`
		RejectBusy bool   `json:"rejectBusy"`
		StreamText string `json:"streamText"`
	}
	if data, err := os.ReadFile(filepath.Join(dir, "ownturn.json")); err == nil {
		_ = json.Unmarshal(data, &ownTurn)
	}
	home := os.Getenv("KIMI_CODE_HOME")
	var mu sync.Mutex // the wire, and what is queued behind the fake's own turn
	ownOpen, queued := false, false
	prompts := 0
	countPrompt := func() {
		prompts++
		_ = os.WriteFile(filepath.Join(dir, "prompts.json"), []byte(fmt.Sprint(prompts)), 0o644)
	}
	var writeMu sync.Mutex
	out := bufio.NewWriter(os.Stdout)
	write := func(msg map[string]interface{}) {
		writeMu.Lock()
		defer writeMu.Unlock()
		line, err := json.Marshal(msg)
		if err == nil {
			_, _ = out.Write(line)
			_ = out.WriteByte('\n')
			_ = out.Flush()
		}
	}
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1<<20), 1<<20)
	for scanner.Scan() {
		var msg map[string]interface{}
		if json.Unmarshal(scanner.Bytes(), &msg) != nil {
			continue
		}
		id, isRequest := msg["id"]
		if !isRequest {
			continue // a notification (session/cancel): nothing to answer
		}
		method, _ := msg["method"].(string)
		result := map[string]interface{}{}
		switch method {
		case "initialize":
			result["protocolVersion"] = 1
		case "authenticate", "session/set_config_option":
		case "session/new", "session/resume":
			result["sessionId"] = fakeKimiACPSession
			// Kimi makes the session's directory as it opens it, before any prompt.
			writeFakeKimiACPWire(home, []map[string]interface{}{})
			if method == "session/resume" && ownTurn.Ms > 0 {
				mu.Lock()
				ownOpen = true
				writeFakeKimiACPWire(home, []map[string]interface{}{{"type": "turn.prompt", "agentId": "main", "turnId": 50,
					"origin": map[string]interface{}{"kind": "task", "status": "lost"}}})
				mu.Unlock()
				go func() {
					if ownTurn.StreamText != "" {
						time.Sleep(time.Duration(ownTurn.Ms/3) * time.Millisecond)
						write(map[string]interface{}{
							"jsonrpc": "2.0",
							"method":  "session/update",
							"params": map[string]interface{}{
								"sessionId": fakeKimiACPSession,
								"update": map[string]interface{}{
									"sessionUpdate": "agent_message_chunk",
									"content":       map[string]interface{}{"type": "text", "text": ownTurn.StreamText},
								},
							},
						})
						time.Sleep(time.Duration(ownTurn.Ms-ownTurn.Ms/3) * time.Millisecond)
					} else {
						time.Sleep(time.Duration(ownTurn.Ms) * time.Millisecond)
					}
					mu.Lock()
					defer mu.Unlock()
					ownOpen = false
					writeFakeKimiACPWire(home, []map[string]interface{}{{"type": "turn.ended", "agentId": "main", "turnId": 50, "reason": "completed"}})
					if queued {
						writeFakeKimiACPWire(home, []map[string]interface{}{
							{"type": "turn.prompt", "agentId": "main", "turnId": 51, "origin": map[string]interface{}{"kind": "user"}},
							{"type": "context.append_loop_event", "agentId": "main", "event": map[string]interface{}{
								"type": "content.part", "turnId": "51", "part": map[string]interface{}{"type": "text", "text": "ran after the own turn"}}},
							{"type": "turn.ended", "agentId": "main", "turnId": 51, "reason": "completed"},
						})
					}
				}()
			}
		case "session/prompt":
			mu.Lock()
			if ownOpen {
				countPrompt()
				if ownTurn.RejectBusy {
					mu.Unlock()
					write(map[string]interface{}{
						"jsonrpc": "2.0",
						"id":      id,
						"error": map[string]interface{}{
							"code":    -32600,
							"message": "Invalid request: another turn is already in progress",
							"data":    map[string]interface{}{"code": "turn.agent_busy"},
						},
					})
					continue
				}
				queued = true
				mu.Unlock()
				result["stopReason"] = "end_turn"
				break
			}
			mu.Unlock()
			for _, update := range updates {
				if ms := update["sleepMs"]; ms != nil {
					if f, ok := ms.(float64); ok {
						time.Sleep(time.Duration(f) * time.Millisecond)
					}
					continue
				}
				write(map[string]interface{}{
					"jsonrpc": "2.0",
					"method":  "session/update",
					"params": map[string]interface{}{
						"sessionId": fakeKimiACPSession,
						"update":    update,
					},
				})
			}
			var records []map[string]interface{}
			if len(wires) > 0 {
				records = wires[min(prompts, len(wires)-1)]
			}
			mu.Lock()
			countPrompt()
			writeFakeKimiACPWire(home, records)
			mu.Unlock()
			result["stopReason"] = "end_turn"
			if end := readFakeKimiPromptEnd(dir); end.Error != nil {
				write(map[string]interface{}{"jsonrpc": "2.0", "id": id, "error": end.Error})
				continue
			} else if end.StopReason != "" {
				result["stopReason"] = end.StopReason
			}
		default:
			write(map[string]interface{}{
				"jsonrpc": "2.0",
				"id":      id,
				"error":   map[string]interface{}{"code": -32601, "message": "no such method: " + method},
			})
			continue
		}
		write(map[string]interface{}{"jsonrpc": "2.0", "id": id, "result": result})
	}
	return 0
}

// writeFakeKimiACPWire appends the records the runner reads the turn's outcome from — a turn that
// completed when records is nil. state.json is what makes the session's directory real to
// kimiSessionDirIn.
func writeFakeKimiACPWire(home string, records []map[string]interface{}) {
	if home == "" {
		return
	}
	dir := filepath.Join(home, "sessions", "b", fakeKimiACPSession)
	wireDir := filepath.Join(dir, "agents", "main")
	if err := os.MkdirAll(wireDir, 0o755); err != nil {
		return
	}
	_ = os.WriteFile(filepath.Join(dir, "state.json"), []byte(`{}`), 0o600)
	if records == nil { // nil, not empty: an empty list writes no records
		records = []map[string]interface{}{
			{"type": "turn.prompt", "agentId": "main", "turnId": "t-1"},
			{"type": "turn.ended", "agentId": "main", "turnId": "t-1", "reason": "completed"},
		}
	}
	var wire []byte
	for _, rec := range records {
		line, err := json.Marshal(rec)
		if err == nil {
			wire = append(wire, line...)
			wire = append(wire, '\n')
		}
	}
	f, err := os.OpenFile(filepath.Join(wireDir, "wire.jsonl"), os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return
	}
	_, _ = f.Write(wire)
	_ = f.Close()
}

type fakeKimiEngine struct {
	t   *testing.T
	Dir string // holds the `kimi` shim; prepend to PATH to have it spawned as the CLI
	rec string // the fake's own files: script.json, wires.json, prompts.json
}

// withHeartbeat has the fake (kimi server) ping every ms and drop a connection that stays silent.
func (f *fakeKimiEngine) withHeartbeat(ms int) *fakeKimiEngine {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.rec, "heartbeat.json"), []byte(fmt.Sprintf(`{"ms":%d}`, ms)), 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// withWires has the nth prompt append wires[n] to the main agent's wire (the last entry past the end).
func (f *fakeKimiEngine) withWires(wires ...[]map[string]interface{}) *fakeKimiEngine {
	f.t.Helper()
	data, err := json.Marshal(wires)
	if err != nil {
		f.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.rec, "wires.json"), data, 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// withOwnTurn has the fake open a turn of its own as the session resumes, ending it after ms.
func (f *fakeKimiEngine) withOwnTurn(ms int) *fakeKimiEngine {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.rec, "ownturn.json"), []byte(fmt.Sprintf(`{"ms":%d}`, ms)), 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// withBusyOwnTurn simulates kimi 2.9.0's own-turn behaviour: the fake opens a turn of its own on
// session/resume, optionally streams own-turn text over ACP, and rejects any session/prompt that
// arrives while it runs with turn.agent_busy.
func (f *fakeKimiEngine) withBusyOwnTurn(ms int, streamText string) *fakeKimiEngine {
	f.t.Helper()
	cfg, err := json.Marshal(map[string]interface{}{
		"ms":         ms,
		"rejectBusy": true,
		"streamText": streamText,
	})
	if err != nil {
		f.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.rec, "ownturn.json"), cfg, 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// withConflictsOn has the fake (kimi server) answer 40927 to every POST under these prompt ids,
// whatever their body.
func (f *fakeKimiEngine) withConflictsOn(promptIDs ...string) *fakeKimiEngine {
	f.t.Helper()
	data, err := json.Marshal(promptIDs)
	if err != nil {
		f.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.rec, "conflicts.json"), data, 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// withMissingLookups has the fake (kimi server) answer the first n lookups of its session, counted across its
// restarts, with kap-server's 40401 "does not exist" and without touching the session's files; n < 0 answers every
// lookup that way.
func (f *fakeKimiEngine) withMissingLookups(n int) *fakeKimiEngine {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.rec, "missing.json"), []byte(fmt.Sprintf(`{"n":%d}`, n)), 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// withSignedOutAt has the fake (kimi server) answer 40101, as with no sign-in it accepts, to the request that opens a
// session ("session") or to every prompt ("prompt").
func (f *fakeKimiEngine) withSignedOutAt(request string) *fakeKimiEngine {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.rec, "signed-out-at"), []byte(request), 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// fakeKimiPromptEnd is how every prompt ends instead of completing (promptEnd.json): StopReason is the ACP prompt's
// stop reason, Error a JSON-RPC error the ACP answers the prompt with, EndReason the end_reason of the kimi server's
// turn.
type fakeKimiPromptEnd struct {
	StopReason string                 `json:"stopReason,omitempty"`
	Error      map[string]interface{} `json:"error,omitempty"`
	EndReason  string                 `json:"endReason,omitempty"`
}

// withPromptEnd has every prompt end as end says, after its scripted updates.
func (f *fakeKimiEngine) withPromptEnd(end fakeKimiPromptEnd) *fakeKimiEngine {
	f.t.Helper()
	data, err := json.Marshal(end)
	if err != nil {
		f.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.rec, "promptEnd.json"), data, 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

func readFakeKimiPromptEnd(dir string) fakeKimiPromptEnd {
	var end fakeKimiPromptEnd
	if data, err := os.ReadFile(filepath.Join(dir, "promptEnd.json")); err == nil {
		_ = json.Unmarshal(data, &end)
	}
	return end
}

// withSlowPrompts has the fake (kimi server) take ms to answer POST .../prompts, and run nothing for it.
func (f *fakeKimiEngine) withSlowPrompts(ms int) *fakeKimiEngine {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.rec, "slowprompts.json"), []byte(fmt.Sprintf(`{"ms":%d}`, ms)), 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// withStalledPrompts has the fake (kimi server) stand still for ms from the first POST .../prompts, as a process that
// is paused or swapped out does: no request is handled before then, and then each is handled as it would have been,
// the first launching its turn though its sender may have stopped waiting for the answer.
func (f *fakeKimiEngine) withStalledPrompts(ms int) *fakeKimiEngine {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.rec, "stallprompts.json"), []byte(fmt.Sprintf(`{"ms":%d}`, ms)), 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// withSilentPrompts has the fake (kimi server) run each prompt as usual but never answer a POST .../prompts: the
// turn's events are the only sign Kimi took it.
func (f *fakeKimiEngine) withSilentPrompts() *fakeKimiEngine {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.rec, "silentprompts.json"), []byte(`true`), 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// promptBodies are the bodies of every POST .../prompts the fake (kimi server) received, in order.
func (f *fakeKimiEngine) promptBodies() []string {
	data, _ := os.ReadFile(filepath.Join(f.rec, "prompt-bodies.json"))
	var bodies []string
	_ = json.Unmarshal(data, &bodies)
	return bodies
}

// steerBodies are the bodies of every POST .../steer the fake (kimi server) received, in order.
func (f *fakeKimiEngine) steerBodies() []string {
	data, _ := os.ReadFile(filepath.Join(f.rec, "steer-bodies.json"))
	var bodies []string
	_ = json.Unmarshal(data, &bodies)
	return bodies
}

// withRejectImagePath has the fake (kimi server) refuse image blocks with source.kind == "path" using 40001.
func (f *fakeKimiEngine) withRejectImagePath() *fakeKimiEngine {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.rec, "reject-image-path.json"), []byte(`true`), 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// withBodyLimit overrides the fake (kimi server) 1 MiB request body limit for testing 50001 responses.
func (f *fakeKimiEngine) withBodyLimit(limit int) *fakeKimiEngine {
	f.t.Helper()
	if err := os.WriteFile(filepath.Join(f.rec, "bodylimit.json"), []byte(fmt.Sprintf(`{"limit":%d}`, limit)), 0o644); err != nil {
		f.t.Fatal(err)
	}
	return f
}

// lookups is how many times the fake (kimi server) was asked for its session, counted across its restarts.
func (f *fakeKimiEngine) lookups() string {
	data, _ := os.ReadFile(filepath.Join(f.rec, "lookups.json"))
	return string(data)
}

// starts is how many times the fake (kimi server) was started.
func (f *fakeKimiEngine) starts() string {
	data, _ := os.ReadFile(filepath.Join(f.rec, "starts.json"))
	return string(data)
}

// prompts is how many session/prompt requests the fake was sent.
func (f *fakeKimiEngine) prompts() string {
	data, _ := os.ReadFile(filepath.Join(f.rec, "prompts.json"))
	return string(data)
}

// queuedRan is the prompt_id of a prompt the fake (kimi server) queued behind its own turn and
// then ran, or "" if none ran.
func (f *fakeKimiEngine) queuedRan() string {
	data, _ := os.ReadFile(filepath.Join(f.rec, "queued-ran.json"))
	return string(data)
}

// aborted is the prompt_id the fake (kimi server) withdrew from its queue on
// POST .../prompts/{prompt_id}:abort, or "" if none.
func (f *fakeKimiEngine) aborted() string {
	data, _ := os.ReadFile(filepath.Join(f.rec, "aborted.json"))
	return string(data)
}

// newFakeKimi writes a `kimi` shim streaming the scripted session/update entries on each
// session/prompt, then answering end_turn.
func newFakeKimiEngine(t *testing.T, updates ...map[string]interface{}) *fakeKimiEngine {
	t.Helper()
	base := t.TempDir()
	binDir, rec := filepath.Join(base, "bin"), filepath.Join(base, "rec")
	for _, d := range []string{binDir, rec} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	script, err := json.Marshal(updates)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rec, "script.json"), script, 0o644); err != nil {
		t.Fatal(err)
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// The env var is set by the shim, not exported into the test process, so no other
	// subprocess a test spawns can be turned into a fake CLI by accident.
	shim := "#!/bin/sh\n" + fakeKimiACPDirEnv + "='" + rec + "' exec '" + self + "' \"$@\"\n"
	if err := os.WriteFile(filepath.Join(binDir, "kimi"), []byte(shim), 0o755); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "windows" {
		placeFakeExe(t, binDir, "kimi", rec)
	}
	return &fakeKimiEngine{t: t, Dir: binDir, rec: rec}
}

// runFakeKimiServer serves the scripted fake engine over Kimi Server HTTP+WS so
// supervisor-level tests (stream order, dropped compaction, own-turn ledger) run
// end-to-end against `runKimiServerSessionProcess`.
func runFakeKimiServer(dir string) int {
	var updates []map[string]interface{}
	if data, err := os.ReadFile(filepath.Join(dir, "script.json")); err == nil {
		_ = json.Unmarshal(data, &updates)
	}
	var wires [][]map[string]interface{}
	if data, err := os.ReadFile(filepath.Join(dir, "wires.json")); err == nil {
		_ = json.Unmarshal(data, &wires)
	}
	var ownTurn struct{ Ms int }
	if data, err := os.ReadFile(filepath.Join(dir, "ownturn.json")); err == nil {
		_ = json.Unmarshal(data, &ownTurn)
	}
	// heartbeat.json ({"ms": N}) has the fake ping every N ms and close the connection with
	// 1001 "heartbeat timeout" once nothing has come in for two intervals, as kimi server 2.10 does.
	var heartbeat struct{ Ms int }
	if data, err := os.ReadFile(filepath.Join(dir, "heartbeat.json")); err == nil {
		_ = json.Unmarshal(data, &heartbeat)
	}
	var conflictIDs []string
	if data, err := os.ReadFile(filepath.Join(dir, "conflicts.json")); err == nil {
		_ = json.Unmarshal(data, &conflictIDs)
	}
	var slowPrompts struct{ Ms int }
	if data, err := os.ReadFile(filepath.Join(dir, "slowprompts.json")); err == nil {
		_ = json.Unmarshal(data, &slowPrompts)
	}
	var stallPrompts struct{ Ms int }
	if data, err := os.ReadFile(filepath.Join(dir, "stallprompts.json")); err == nil {
		_ = json.Unmarshal(data, &stallPrompts)
	}
	_, silentErr := os.Stat(filepath.Join(dir, "silentprompts.json"))
	silentPrompts := silentErr == nil
	_, rejectImagePathErr := os.Stat(filepath.Join(dir, "reject-image-path.json"))
	rejectImagePath := rejectImagePathErr == nil
	bodyLimit := 1048576
	var bodyLimitCfg struct{ Limit int }
	if data, err := os.ReadFile(filepath.Join(dir, "bodylimit.json")); err == nil {
		_ = json.Unmarshal(data, &bodyLimitCfg)
		if bodyLimitCfg.Limit > 0 {
			bodyLimit = bodyLimitCfg.Limit
		}
	}
	var stallUntil time.Time
	var promptBodies []string
	var steerBodies []string
	var missing struct{ N int }
	if data, err := os.ReadFile(filepath.Join(dir, "missing.json")); err == nil {
		_ = json.Unmarshal(data, &missing)
	}
	signedOutAt, _ := os.ReadFile(filepath.Join(dir, "signed-out-at"))
	refusedSignedOut := func(w http.ResponseWriter, request string) bool {
		if string(signedOutAt) != request {
			return false
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"code": 40101, "msg": "Login required", "data": nil, "request_id": "fake-req",
		})
		return true
	}
	bump := func(name string) int {
		n := 0
		if data, err := os.ReadFile(filepath.Join(dir, name)); err == nil {
			_, _ = fmt.Sscan(string(data), &n)
		}
		n++
		_ = os.WriteFile(filepath.Join(dir, name), []byte(fmt.Sprint(n)), 0o644)
		return n
	}
	bump("starts.json")
	home := os.Getenv("KIMI_CODE_HOME")

	var mu sync.Mutex
	var wsMu sync.Mutex
	var wsConn *websocket.Conn
	ownOpen, queued := false, false
	var ownCancel chan struct{} // closed by :cancel while the own turn runs
	queuedPromptID := ""        // the prompt_id queued behind the own turn
	prompts := 0
	turnNo := 0
	var activeCancel chan struct{}
	var steerWake chan struct{}
	var pendingSteers []string
	var pendingInteractions = map[string]chan map[string]interface{}{}
	var turnRunning bool
	var interactionsLog []map[string]interface{}
	var profileLog []map[string]interface{}

	recordFile := func(name string, v interface{}) {
		if b, err := json.Marshal(v); err == nil {
			_ = os.WriteFile(filepath.Join(dir, name), b, 0o644)
		}
	}

	sendWS := func(msg map[string]interface{}) {
		raw, err := json.Marshal(msg)
		if err != nil {
			return
		}
		wsMu.Lock()
		conn := wsConn
		if conn != nil {
			_ = conn.Write(context.Background(), websocket.MessageText, raw)
		}
		wsMu.Unlock()
	}
	countPrompt := func() int {
		prompts++
		_ = os.WriteFile(filepath.Join(dir, "prompts.json"), []byte(fmt.Sprint(prompts)), 0o644)
		return prompts
	}
	writeOK := func(w http.ResponseWriter, data interface{}) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"code":       0,
			"msg":        "success",
			"data":       data,
			"request_id": "fake-req",
		})
	}

	// beginPrompt is kap-server's beginPromptAttempt (kimi 2.10): per prompt_id it keeps the route and body first
	// sent under it. Another route or body is 40927 PROMPT_ID_CONFLICT; the same request again is answered as the
	// first was, and runs nothing. True when the request is a new one.
	attempts := map[string]string{}
	beginPrompt := func(w http.ResponseWriter, r *http.Request, route string, into interface{}) bool {
		if refusedSignedOut(w, "prompt") {
			return false
		}
		raw, _ := io.ReadAll(r.Body)
		if len(raw) > bodyLimit {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"code": 50001, "msg": "Request body is too large",
				"data": nil, "request_id": "fake-req",
			})
			return false
		}
		_ = json.Unmarshal(raw, into)
		var body map[string]interface{}
		_ = json.Unmarshal(raw, &body)
		if rejectImagePath {
			if parts, ok := body["content"].([]interface{}); ok {
				for idx, part := range parts {
					pm, _ := part.(map[string]interface{})
					if firstString(pm, "type") == "image" {
						if src, ok := pm["source"].(map[string]interface{}); ok && firstString(src, "kind") == "path" {
							pathStr := fmt.Sprintf("content.%d.source.kind", idx)
							w.Header().Set("Content-Type", "application/json")
							_ = json.NewEncoder(w).Encode(map[string]interface{}{
								"code": 40001, "msg": pathStr + ": Invalid input",
								"data": nil, "request_id": "fake-req",
								"details": []map[string]interface{}{{"path": pathStr, "message": "Invalid input"}},
							})
							return false
						}
					}
				}
			}
		}
		canonical, _ := json.Marshal(map[string]interface{}{"route": route, "body": body})
		id := firstString(body, "prompt_id")
		mu.Lock()
		earlier, seen := attempts[id]
		if !seen {
			attempts[id] = string(canonical)
		}
		mu.Unlock()
		if slices.Contains(conflictIDs, id) || (seen && earlier != string(canonical)) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]interface{}{
				"code": 40927, "msg": "prompt_id '" + id + "' is already used by a different request",
				"data": nil, "request_id": "fake-req",
			})
			return false
		}
		if seen {
			writeOK(w, map[string]interface{}{"prompt_id": id, "status": "running"})
			return false
		}
		return true
	}

	type fakeSteerEntry struct {
		promptID string
		text     string
		launched chan struct{}
	}
	var steerQueue []*fakeSteerEntry

	popSteer := func() *fakeSteerEntry {
		mu.Lock()
		defer mu.Unlock()
		if len(steerQueue) == 0 {
			return nil
		}
		s := steerQueue[0]
		steerQueue = steerQueue[1:]
		return s
	}

	var runSteerContinuation func(st *fakeSteerEntry)
	// openerItem is the user_message kimi server 2.10 opens a prompt's turn with: prompt_ids names the prompt.
	openerItem := func(tid, promptID string) map[string]interface{} {
		return map[string]interface{}{
			"type": "item.ended", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": tid,
			"item": map[string]interface{}{"type": "user_message", "item_id": "u_" + tid, "status": "ended", "outcome": "completed",
				"placement": "opener", "prompt_ids": []string{promptID}, "origin": map[string]interface{}{"kind": "user"}},
		}
	}
	streamTurn := func(promptIdx int, promptID string) {
		mu.Lock()
		n := turnNo
		turnNo++
		turnRunning = true
		cancelCh := make(chan struct{})
		activeCancel = cancelCh
		wakeCh := make(chan struct{}, 1)
		steerWake = wakeCh
		mu.Unlock()
		defer func() {
			mu.Lock()
			turnRunning = false
			if activeCancel == cancelCh {
				activeCancel = nil
			}
			if steerWake == wakeCh {
				steerWake = nil
			}
			mu.Unlock()
		}()
		tid := fmt.Sprintf("t_fake_%d", n)
		sendWS(map[string]interface{}{
			"type":       "turn.started",
			"session_id": fakeKimiACPSession,
			"agent_id":   "main",
			"turn":       map[string]interface{}{"turn_id": tid, "turn_number": n, "status": "running"},
		})
		sendWS(openerItem(tid, promptID))
		itemSeq := 0
		openReasonID, openReasonText := "", ""
		closeOpenReason := func() {
			if openReasonID == "" {
				return
			}
			sendWS(map[string]interface{}{
				"type": "item.ended", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": tid,
				"item": map[string]interface{}{"type": "reasoning", "item_id": openReasonID, "status": "ended", "outcome": "completed", "text": openReasonText},
			})
			openReasonID, openReasonText = "", ""
		}
		cancelled := false
		for _, upd := range updates {
			if ms := upd["sleepMs"]; ms != nil {
				if f, ok := ms.(float64); ok {
					select {
					case <-time.After(time.Duration(f) * time.Millisecond):
					case <-cancelCh:
						cancelled = true
					}
				}
				if cancelled {
					break
				}
				continue
			}
			if ms := upd["waitSteerMs"]; ms != nil {
				if f, ok := ms.(float64); ok {
					select {
					case <-wakeCh:
					case <-time.After(time.Duration(f) * time.Millisecond):
					case <-cancelCh:
						cancelled = true
					}
				}
				if cancelled {
					break
				}
				continue
			}
			if upd["dropWS"] != nil {
				// The connection ends while the process goes on running.
				wsMu.Lock()
				conn := wsConn
				wsMu.Unlock()
				if conn != nil {
					_ = conn.Close(websocket.StatusInternalError, "fake drop")
				}
				select {}
			}
			if code := upd["exitCode"]; code != nil {
				// The process writes stderrLines lines to stderr and exits with exitCode.
				n, _ := upd["stderrLines"].(float64)
				for i := 1; i <= int(n); i++ {
					fmt.Fprintf(os.Stderr, "fake stderr line %d\n", i)
				}
				os.Exit(int(code.(float64)))
			}
			if upd["killSelf"] != nil {
				killFakeKimiSelf()
				select {}
			}
			if iKind := firstString(upd, "interaction"); iKind != "" {
				closeOpenReason()
				iid := firstNonEmpty(firstString(upd, "interactionId"), "int_fake_1")
				ch := make(chan map[string]interface{}, 1)
				mu.Lock()
				pendingInteractions[iid] = ch
				mu.Unlock()
				sendWS(map[string]interface{}{
					"type":           "interaction",
					"session_id":     fakeKimiACPSession,
					"agent_id":       "main",
					"interaction_id": iid,
					"status":         "pending",
					"kind":           iKind,
					"tool_call_id":   firstString(upd, "toolCallId"),
					"request":        upd["request"],
				})
				select {
				case ans := <-ch:
					mu.Lock()
					interactionsLog = append(interactionsLog, map[string]interface{}{"id": iid, "body": ans})
					recordFile("interactions.json", interactionsLog)
					delete(pendingInteractions, iid)
					mu.Unlock()
					sendWS(map[string]interface{}{
						"type":           "interaction",
						"session_id":     fakeKimiACPSession,
						"agent_id":       "main",
						"interaction_id": iid,
						"status":         "ended",
						"kind":           iKind,
						"outcome":        "approved",
					})
				case <-cancelCh:
					cancelled = true
					mu.Lock()
					delete(pendingInteractions, iid)
					mu.Unlock()
				}
				if cancelled {
					break
				}
				continue
			}
			kind, _ := upd["sessionUpdate"].(string)
			if kind != "agent_thought_chunk" {
				closeOpenReason()
			}
			switch kind {
			case "agent_thought_chunk":
				text := kimiContentText(upd["content"])
				if openReasonID == "" {
					itemSeq++
					openReasonID = fmt.Sprintf("r_%d", itemSeq)
					openReasonText = text
					sendWS(map[string]interface{}{
						"type": "item.started", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": tid,
						"item": map[string]interface{}{"type": "reasoning", "item_id": openReasonID, "status": "running", "text": text},
					})
				} else {
					openReasonText += text
					sendWS(map[string]interface{}{
						"type": "item.delta", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": tid,
						"item_id": openReasonID, "field": "text", "delta": text,
					})
				}
			case "agent_message_chunk":
				itemSeq++
				id := fmt.Sprintf("a_%d", itemSeq)
				text := kimiContentText(upd["content"])
				sendWS(map[string]interface{}{
					"type": "item.started", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": tid,
					"item": map[string]interface{}{"type": "assistant_message", "item_id": id, "status": "running", "text": text},
				})
				sendWS(map[string]interface{}{
					"type": "item.ended", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": tid,
					"item": map[string]interface{}{"type": "assistant_message", "item_id": id, "status": "ended", "outcome": "completed", "text": text},
				})
			case "tool_call":
				id := firstString(upd, "toolCallId", "tool_call_id")
				sendWS(map[string]interface{}{
					"type": "item.started", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": tid,
					"item": map[string]interface{}{"type": "tool_call", "item_id": id, "name": firstString(upd, "title"), "status": "running", "input": firstPresent(upd, "rawInput", "raw_input")},
				})
			case "tool_call_update":
				id := firstString(upd, "toolCallId", "tool_call_id")
				status := strings.ToLower(firstString(upd, "status"))
				if status == "completed" || status == "failed" {
					sendWS(map[string]interface{}{
						"type": "item.ended", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": tid,
						"item": map[string]interface{}{"type": "tool_call", "item_id": id, "status": "ended", "outcome": status, "output": kimiToolOutput(upd)},
					})
				}
			}
		}
		closeOpenReason()
		if cancelled {
			sendWS(map[string]interface{}{
				"type": "turn.ended", "session_id": fakeKimiACPSession, "agent_id": "main",
				"turn": map[string]interface{}{
					"turn_id": tid, "turn_number": n, "status": "ended",
					"outcome": "interrupted", "end_reason": "user_cancelled", "continuation": "none",
				},
			})
			return
		}
		if st := popSteer(); st != nil {
			sendWS(map[string]interface{}{
				"type": "turn.ended", "session_id": fakeKimiACPSession, "agent_id": "main",
				"turn": map[string]interface{}{
					"turn_id": tid, "turn_number": n, "status": "ended",
					"outcome": "completed", "continuation": "turn",
				},
			})
			runSteerContinuation(st)
			return
		}
		var records []map[string]interface{}
		if len(wires) > 0 {
			records = wires[min(promptIdx-1, len(wires)-1)]
		}
		mu.Lock()
		writeFakeKimiACPWire(home, records)
		mu.Unlock()
		outcome := "completed"
		var turnErr map[string]interface{}
		for _, rec := range records {
			if rec["type"] == "turn.ended" && rec["reason"] == "failed" {
				outcome = "failed"
				if e := mapValue(rec["error"]); e != nil {
					turnErr = e
				}
			}
		}
		turnPayload := map[string]interface{}{
			"turn_id":      tid,
			"turn_number":  n,
			"status":       "ended",
			"outcome":      outcome,
			"continuation": "none",
		}
		if turnErr != nil {
			turnPayload["error"] = turnErr
		}
		if end := readFakeKimiPromptEnd(dir); end.EndReason != "" {
			turnPayload["end_reason"] = end.EndReason
		}
		sendWS(map[string]interface{}{
			"type": "turn.ended", "session_id": fakeKimiACPSession, "agent_id": "main", "turn": turnPayload,
		})
	}

	runSteerContinuation = func(st *fakeSteerEntry) {
		mu.Lock()
		n := turnNo
		turnNo++
		pendingSteers = append(pendingSteers, st.text)
		recordFile("steers.json", pendingSteers)
		mu.Unlock()
		tid := fmt.Sprintf("t_fake_steer_%d", n)
		sendWS(map[string]interface{}{
			"type":       "turn.started",
			"session_id": fakeKimiACPSession,
			"agent_id":   "main",
			"turn":       map[string]interface{}{"turn_id": tid, "turn_number": n, "status": "running"},
		})
		sendWS(map[string]interface{}{
			"type": "item.ended", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": tid,
			"item": map[string]interface{}{"type": "user_message", "item_id": st.promptID, "status": "ended", "outcome": "completed", "placement": "opener", "prompt_ids": []string{st.promptID}, "text": st.text},
		})
		close(st.launched)
		// Allow a second chained steer to arrive during the continuation turn.
		time.Sleep(150 * time.Millisecond)
		replyText := "STEER_ACK:" + st.text
		aid := fmt.Sprintf("a_steer_%d", n)
		sendWS(map[string]interface{}{
			"type": "item.started", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": tid,
			"item": map[string]interface{}{"type": "assistant_message", "item_id": aid, "status": "running", "text": replyText},
		})
		sendWS(map[string]interface{}{
			"type": "item.ended", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": tid,
			"item": map[string]interface{}{"type": "assistant_message", "item_id": aid, "status": "ended", "outcome": "completed", "text": replyText},
		})
		if next := popSteer(); next != nil {
			sendWS(map[string]interface{}{
				"type": "turn.ended", "session_id": fakeKimiACPSession, "agent_id": "main",
				"turn": map[string]interface{}{"turn_id": tid, "turn_number": n, "status": "ended", "outcome": "completed", "continuation": "turn"},
			})
			runSteerContinuation(next)
			return
		}
		sendWS(map[string]interface{}{
			"type": "turn.ended", "session_id": fakeKimiACPSession, "agent_id": "main",
			"turn": map[string]interface{}{"turn_id": tid, "turn_number": n, "status": "ended", "outcome": "completed", "continuation": "none"},
		})
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/auth", func(w http.ResponseWriter, r *http.Request) {
		writeOK(w, map[string]interface{}{"models_ready": true, "providers_count": 1})
	})
	mux.HandleFunc("/api/v1/ws", func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		wsMu.Lock()
		wsConn = conn
		wsMu.Unlock()
		defer func() {
			wsMu.Lock()
			if wsConn == conn {
				wsConn = nil
			}
			wsMu.Unlock()
			_ = conn.Close(websocket.StatusNormalClosure, "")
		}()
		var inboundMu sync.Mutex
		lastInbound := time.Now()
		if heartbeat.Ms > 0 {
			interval := time.Duration(heartbeat.Ms) * time.Millisecond
			go func() {
				tick := time.NewTicker(interval)
				defer tick.Stop()
				for {
					select {
					case <-r.Context().Done():
						return
					case <-tick.C:
					}
					inboundMu.Lock()
					silent := time.Since(lastInbound)
					inboundMu.Unlock()
					if silent >= 2*interval {
						_ = conn.Close(websocket.StatusGoingAway, "heartbeat timeout")
						return
					}
					sendWS(map[string]interface{}{"type": "ping"})
				}
			}()
		}
		for {
			_, data, err := conn.Read(r.Context())
			if err != nil {
				return
			}
			var msg map[string]interface{}
			if json.Unmarshal(data, &msg) != nil {
				continue
			}
			if _, ok := msg["type"].(string); ok {
				inboundMu.Lock()
				lastInbound = time.Now()
				inboundMu.Unlock()
			}
			if firstString(msg, "type") == "subscribe" {
				sendWS(map[string]interface{}{
					"type":       "response",
					"request_id": firstString(msg, "request_id"),
					"code":       0,
				})
			}
		}
	})
	mux.HandleFunc("/api/v1/sessions", func(w http.ResponseWriter, r *http.Request) {
		if refusedSignedOut(w, "session") {
			return
		}
		mu.Lock()
		writeFakeKimiACPWire(home, []map[string]interface{}{})
		mu.Unlock()
		writeOK(w, map[string]interface{}{"id": fakeKimiACPSession})
	})
	mux.HandleFunc("/api/v1/sessions/", func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		switch {
		case r.Method == http.MethodGet && path == "/api/v1/sessions/"+fakeKimiACPSession:
			if n := bump("lookups.json"); missing.N < 0 || n <= missing.N {
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]interface{}{
					"code": 40401, "msg": "session " + fakeKimiACPSession + " does not exist", "data": nil, "request_id": "fake-req",
				})
				return
			}
			mu.Lock()
			writeFakeKimiACPWire(home, []map[string]interface{}{})
			if ownTurn.Ms > 0 && !ownOpen {
				ownOpen = true
				ownCancel = make(chan struct{})
				writeFakeKimiACPWire(home, []map[string]interface{}{{"type": "turn.prompt", "agentId": "main", "turnId": 50,
					"origin": map[string]interface{}{"kind": "task", "status": "lost"}}})
				go func(cancelled <-chan struct{}) {
					// kimi server 2.10.1 opens the turn with a notification item, not a user_message,
					// and ends it with continuation "turn" when a prompt waits behind it.
					sendWS(map[string]interface{}{
						"type": "turn.started", "session_id": fakeKimiACPSession, "agent_id": "main",
						"turn": map[string]interface{}{"turn_id": "t_fake_own", "turn_number": 50, "status": "running"},
					})
					sendWS(map[string]interface{}{
						"type": "item.ended", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": "t_fake_own",
						"item": map[string]interface{}{"type": "notification", "item_id": "n_own", "status": "ended", "outcome": "completed"},
					})
					reason := "completed"
					select {
					case <-time.After(time.Duration(ownTurn.Ms) * time.Millisecond):
					case <-cancelled:
						// :cancel on the own turn: Kimi's cancelActiveTurn aborts the loop with
						// continue: hasUserContinuation, so a queued user prompt still runs next.
						reason = "cancelled"
					}
					mu.Lock()
					ownOpen = false
					wasQueued, qid := queued, queuedPromptID
					queued = false
					writeFakeKimiACPWire(home, []map[string]interface{}{{"type": "turn.ended", "agentId": "main", "turnId": 50, "reason": reason}})
					if wasQueued {
						_ = os.WriteFile(filepath.Join(dir, "queued-ran.json"), []byte(queuedPromptID), 0o644)
						writeFakeKimiACPWire(home, []map[string]interface{}{
							{"type": "turn.prompt", "agentId": "main", "turnId": 51, "origin": map[string]interface{}{"kind": "user"}},
							{"type": "context.append_loop_event", "agentId": "main", "event": map[string]interface{}{
								"type": "content.part", "turnId": "51", "part": map[string]interface{}{"type": "text", "text": "ran after the own turn"}}},
							{"type": "turn.ended", "agentId": "main", "turnId": 51, "reason": "completed"},
						})
					}
					mu.Unlock()
					outcome, continuation := "completed", "none"
					if reason == "cancelled" {
						outcome = "interrupted"
					}
					if wasQueued {
						continuation = "turn"
					}
					sendWS(map[string]interface{}{
						"type": "item.ended", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": "t_fake_own",
						"item": map[string]interface{}{"type": "assistant_message", "item_id": "a_own", "status": "ended", "outcome": "completed", "text": "own turn chatter"},
					})
					sendWS(map[string]interface{}{
						"type": "turn.ended", "session_id": fakeKimiACPSession, "agent_id": "main",
						"turn": map[string]interface{}{"turn_id": "t_fake_own", "turn_number": 50, "status": "ended", "outcome": outcome, "continuation": continuation},
					})
					if wasQueued {
						sendWS(map[string]interface{}{
							"type": "turn.started", "session_id": fakeKimiACPSession, "agent_id": "main",
							"turn": map[string]interface{}{"turn_id": "t_fake_queued", "turn_number": 51, "status": "running"},
						})
						sendWS(openerItem("t_fake_queued", qid))
						sendWS(map[string]interface{}{
							"type": "item.started", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": "t_fake_queued",
							"item": map[string]interface{}{"type": "assistant_message", "item_id": "a_queued", "status": "running", "text": "ran after the own turn"},
						})
						sendWS(map[string]interface{}{
							"type": "item.ended", "session_id": fakeKimiACPSession, "agent_id": "main", "turn_id": "t_fake_queued",
							"item": map[string]interface{}{"type": "assistant_message", "item_id": "a_queued", "status": "ended", "outcome": "completed", "text": "ran after the own turn"},
						})
						sendWS(map[string]interface{}{
							"type": "turn.ended", "session_id": fakeKimiACPSession, "agent_id": "main",
							"turn": map[string]interface{}{"turn_id": "t_fake_queued", "turn_number": 51, "status": "ended", "outcome": "completed", "continuation": "none"},
						})
					}
				}(ownCancel)
			}
			mu.Unlock()
			writeOK(w, map[string]interface{}{"id": fakeKimiACPSession})

		case strings.HasSuffix(path, "/profile"):
			var body map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			profileLog = append(profileLog, body)
			recordFile("profiles.json", profileLog)
			mu.Unlock()
			writeOK(w, map[string]interface{}{"session": map[string]interface{}{"id": fakeKimiACPSession}})

		case strings.HasSuffix(path, "/steer"):
			raw, _ := io.ReadAll(r.Body)
			r.Body = io.NopCloser(bytes.NewReader(raw))
			mu.Lock()
			steerBodies = append(steerBodies, string(raw))
			recordFile("steer-bodies.json", steerBodies)
			mu.Unlock()
			var body struct {
				PromptID string                   `json:"prompt_id"`
				Content  []map[string]interface{} `json:"content"`
			}
			if !beginPrompt(w, r, "steer", &body) {
				return
			}
			text := ""
			for _, p := range body.Content {
				if firstString(p, "type") == "text" {
					text += firstString(p, "text")
				}
			}
			entry := &fakeSteerEntry{promptID: body.PromptID, text: text, launched: make(chan struct{})}
			mu.Lock()
			running := turnRunning
			if running {
				steerQueue = append(steerQueue, entry)
				if steerWake != nil {
					select {
					case steerWake <- struct{}{}:
					default:
					}
				}
			}
			mu.Unlock()
			if running {
				<-entry.launched
			} else {
				go runSteerContinuation(entry)
				<-entry.launched
			}
			writeOK(w, map[string]interface{}{"prompt_id": body.PromptID, "status": "running"})

		case strings.Contains(path, "/interactions/"):
			iid := path[strings.LastIndex(path, "/")+1:]
			var body map[string]interface{}
			_ = json.NewDecoder(r.Body).Decode(&body)
			mu.Lock()
			ch := pendingInteractions[iid]
			mu.Unlock()
			if ch != nil {
				ch <- body
			}
			writeOK(w, map[string]interface{}{"outcome": "approved", "ended_at": time.Now().UTC().Format(time.RFC3339)})

		case strings.Contains(path, "/prompts/") && strings.HasSuffix(path, ":abort"):
			// kap-server's abortPromptAction: a queued prompt is dropped from the queue, an
			// unknown or finished one is prompt.not_found (40402).
			id := strings.TrimSuffix(path[strings.LastIndex(path, "/prompts/")+len("/prompts/"):], ":abort")
			mu.Lock()
			found := queued && id == queuedPromptID
			if found {
				queued = false
				_ = os.WriteFile(filepath.Join(dir, "aborted.json"), []byte(id), 0o644)
			}
			mu.Unlock()
			if !found {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusNotFound)
				_ = json.NewEncoder(w).Encode(map[string]interface{}{"code": 40402, "msg": "prompt " + id + " not found", "request_id": "fake-req"})
				return
			}
			writeOK(w, map[string]interface{}{"aborted": true})

		case strings.HasSuffix(path, "/prompts"):
			raw, _ := io.ReadAll(r.Body)
			r.Body = io.NopCloser(bytes.NewReader(raw))
			mu.Lock()
			promptBodies = append(promptBodies, string(raw))
			recordFile("prompt-bodies.json", promptBodies)
			if stallPrompts.Ms > 0 && stallUntil.IsZero() {
				stallUntil = time.Now().Add(time.Duration(stallPrompts.Ms) * time.Millisecond)
			}
			until := stallUntil
			mu.Unlock()
			time.Sleep(time.Until(until))
			var body struct {
				PromptID string                   `json:"prompt_id"`
				Content  []map[string]interface{} `json:"content"`
			}
			if silentPrompts {
				_ = json.Unmarshal(raw, &body)
				mu.Lock()
				_, seen := attempts[body.PromptID]
				mu.Unlock()
				if seen {
					<-r.Context().Done()
					return
				}
			}
			if slowPrompts.Ms > 0 {
				select {
				case <-time.After(time.Duration(slowPrompts.Ms) * time.Millisecond):
				case <-r.Context().Done():
				}
				return
			}
			if !beginPrompt(w, r, "prompts", &body) {
				return
			}
			mu.Lock()
			idx := countPrompt()
			recordFile(fmt.Sprintf("prompt-%d.json", idx), body.Content)
			if ownOpen {
				queued = true
				queuedPromptID = body.PromptID
				mu.Unlock()
				writeOK(w, map[string]interface{}{"prompt_id": fmt.Sprintf("p-%d", idx), "status": "queued"})
				return
			}
			mu.Unlock()
			if silentPrompts {
				go streamTurn(idx, body.PromptID)
				<-r.Context().Done()
				return
			}
			writeOK(w, map[string]interface{}{"prompt_id": fmt.Sprintf("p-%d", idx), "status": "running"})
			go streamTurn(idx, body.PromptID)

		case strings.HasSuffix(path, ":cancel"):
			mu.Lock()
			ch := activeCancel
			activeCancel = nil
			if ownOpen && ownCancel != nil {
				ch, ownCancel = ownCancel, nil
			}
			mu.Unlock()
			if ch != nil {
				close(ch)
			}
			writeOK(w, map[string]interface{}{"cancelled": true})

		default:
			writeOK(w, map[string]interface{}{})
		}
	})

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 1
	}
	origin := "http://" + ln.Addr().String()
	wsURL := "ws://" + ln.Addr().String() + "/api/v1/ws"
	ready, _ := json.Marshal(map[string]interface{}{
		"origin":                      origin,
		"ws_url":                      wsURL,
		"token":                       "fake-token",
		"kimi_agent_protocol_version": "1.0.0",
	})
	fmt.Println(string(ready))

	srv := &http.Server{Handler: mux}
	_ = srv.Serve(ln)
	return 0
}

// killFakeKimiSelf ends the fake the way an outside kill would: SIGKILL on Unix, no stderr, no exit path.
func killFakeKimiSelf() {
	if p, err := os.FindProcess(os.Getpid()); err == nil {
		_ = p.Kill()
	}
}
