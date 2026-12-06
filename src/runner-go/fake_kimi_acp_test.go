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
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// fakeKimiACPDirEnv starts this test binary as a scripted `kimi` CLI (TestMain).
const fakeKimiACPDirEnv = "ORBIT_FAKE_KIMI_ACP_DIR"

// The session id the fake's handshake hands back; the wire is written under it.
const fakeKimiACPSession = "kimi-fake-acp-session"

func runFakeKimiACP(dir string) int {
	if len(os.Args) < 2 || os.Args[1] != "acp" {
		// Anything but an ACP session (a version probe) answers like the CLI would.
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

// prompts is how many session/prompt requests the fake was sent.
func (f *fakeKimiEngine) prompts() string {
	data, _ := os.ReadFile(filepath.Join(f.rec, "prompts.json"))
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
	return &fakeKimiEngine{t: t, Dir: binDir, rec: rec}
}
