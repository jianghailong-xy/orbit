package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
)

// A scripted `pi --mode rpc` that replays a P0 recording from testdata/pi (this test binary, started by
// TestMain when fakePiDirEnv names its directory). It plays script.json step by step: a recorded line is
// written as it was, a response under the id the runner gave its command; a command is waited for by its type,
// anything else the runner asks meanwhile answered as PI would; a gate dialog's answer is waited for before the
// recording goes on past its tool. The handshake is its own, with the nonce of the gate configuration the
// runner wrote. It keeps what it was given in the same directory: every stdin line (stdin.log), its arguments
// (args.json), its environment (env.json) and its pid.

const fakePiDirEnv = "FAKE_PI_REPLAY_DIR"

// The session id the recordings were normalized to.
const fakePiSessionID = "00000000-0000-7000-8000-000000000001"

type fakePiStep struct {
	Emit   json.RawMessage `json:"emit,omitempty"`
	Await  *fakePiAwait    `json:"await,omitempty"`
	Answer string          `json:"answer,omitempty"`
}

// fakePiAwait is a command of the recording's (its id there) the runner has to send before the replay goes on.
type fakePiAwait struct {
	ID   string `json:"id"`
	Type string `json:"type"`
}

type fakePiScript struct {
	SessionID string       `json:"sessionId"`
	Steps     []fakePiStep `json:"steps"`
	// ExitBeforeGate is a PI that exits before its extensions load; GateNonce, when set, the nonce its gate
	// reports instead of the configuration's.
	ExitBeforeGate bool   `json:"exitBeforeGate,omitempty"`
	GateNonce      string `json:"gateNonce,omitempty"`
	// RejectPrompts is how many of the runner's prompts PI refuses before it takes one, as it refuses a prompt
	// while busy: a failed response, and nothing of the recording played.
	RejectPrompts int `json:"rejectPrompts,omitempty"`
}

// fakePiReplayOptions adapt a recording to what the runner sends.
type fakePiReplayOptions struct {
	// skip are the recording's commands the runner never sends; their responses are left out too.
	skip map[string]bool
	// barriers hold a stdout line (1-based) until the runner has sent the recording's command with this id: what
	// PI wrote only once that command arrived (an abort's aborted message).
	barriers map[int]string
}

// fakePiScriptFrom turns a recording into a script.
func fakePiScriptFrom(t *testing.T, scenario string, opts fakePiReplayOptions) fakePiScript {
	t.Helper()
	dir := filepath.Join("testdata", "pi", scenario)
	commands := map[string]string{}
	pings := map[string]bool{}
	for _, line := range fakePiLines(t, filepath.Join(dir, "stdin.jsonl")) {
		var msg map[string]interface{}
		if json.Unmarshal(line, &msg) != nil {
			continue // the recording's malformed line, which the runner never writes
		}
		id := asString(msg["id"])
		switch {
		case strings.HasPrefix(firstString(msg, "message"), "/orbit-gate-ping "):
			pings[id] = true
		case id != "" && firstString(msg, "type") != "extension_ui_response":
			commands[id] = firstString(msg, "type")
		}
	}
	script := fakePiScript{SessionID: fakePiSessionID}
	awaited := map[string]bool{}
	await := func(id string) {
		if awaited[id] {
			return
		}
		if commands[id] == "" {
			t.Fatalf("%s: no recorded command %q to wait for", scenario, id)
		}
		awaited[id] = true
		script.Steps = append(script.Steps, fakePiStep{Await: &fakePiAwait{ID: id, Type: commands[id]}})
	}
	dialogs := map[string]string{}
	answered := map[string]bool{}
	for i, line := range fakePiLines(t, filepath.Join(dir, "stdout.jsonl")) {
		var msg map[string]interface{}
		if err := json.Unmarshal(line, &msg); err != nil {
			t.Fatalf("%s stdout line %d: %v", scenario, i+1, err)
		}
		kind, id := firstString(msg, "type"), asString(msg["id"])
		if kind == "extension_ui_request" && (firstString(msg, "statusKey") == "orbit-gate" ||
			strings.HasPrefix(firstString(msg, "message"), "ORBIT_GATE_PONG:")) {
			continue
		}
		if kind == "response" && (pings[id] || opts.skip[id]) {
			continue
		}
		if barrier, ok := opts.barriers[i+1]; ok {
			await(barrier)
		}
		if kind == "response" && id != "" {
			await(id)
		}
		if kind == "tool_execution_end" {
			if dialog, ok := dialogs[firstString(msg, "toolCallId")]; ok && !answered[dialog] {
				answered[dialog] = true
				script.Steps = append(script.Steps, fakePiStep{Answer: dialog})
			}
		}
		if kind == "extension_ui_request" && firstString(msg, "method") == "select" {
			var call struct {
				ToolCallID string `json:"toolCallId"`
			}
			if json.Unmarshal([]byte(firstString(msg, "title")), &call) == nil && call.ToolCallID != "" {
				dialogs[call.ToolCallID] = id
			}
		}
		script.Steps = append(script.Steps, fakePiStep{Emit: append(json.RawMessage(nil), line...)})
	}
	return script
}

func fakePiLines(t *testing.T, path string) [][]byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var lines [][]byte
	for _, line := range strings.Split(string(data), "\n") {
		if strings.TrimSpace(line) != "" {
			lines = append(lines, []byte(line))
		}
	}
	return lines
}

// writeFakePiScript puts a script where the fake reads it, in a directory of its own.
func writeFakePiScript(t *testing.T, script fakePiScript) string {
	t.Helper()
	dir := t.TempDir()
	data, err := json.Marshal(script)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "script.json"), data, 0o600); err != nil {
		t.Fatal(err)
	}
	return dir
}

// fakePiStdin is every line the runner wrote to the fake, parsed.
func fakePiStdin(t *testing.T, dir string) []map[string]interface{} {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, "stdin.log"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	var out []map[string]interface{}
	for _, line := range strings.Split(string(data), "\n") {
		var msg map[string]interface{}
		if json.Unmarshal([]byte(line), &msg) == nil {
			out = append(out, msg)
		}
	}
	return out
}

// fakePiAnswer is what PI answers to a command the recording does not script.
func fakePiAnswer(script fakePiScript, cmd map[string]interface{}) map[string]interface{} {
	kind := firstString(cmd, "type")
	resp := map[string]interface{}{"id": cmd["id"], "type": "response", "command": kind, "success": true}
	switch kind {
	case "get_state":
		resp["data"] = map[string]interface{}{"sessionId": script.SessionID, "thinkingLevel": "medium", "isStreaming": false,
			"model": map[string]interface{}{"provider": "orbit-anthropic", "id": "ant-p0"}}
	case "get_session_stats":
		resp["data"] = map[string]interface{}{"sessionId": script.SessionID,
			"contextUsage": map[string]interface{}{"tokens": 1200, "contextWindow": 200000}}
	case "clear_queue":
		resp["data"] = map[string]interface{}{"steering": []interface{}{}, "followUp": []interface{}{}}
	case "prompt":
		resp["data"] = map[string]interface{}{"disposition": "handled"}
	}
	return resp
}

func runFakePiReplay(dir string) int {
	data, err := os.ReadFile(filepath.Join(dir, "script.json"))
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake pi:", err)
		return 2
	}
	var script fakePiScript
	if err := json.Unmarshal(data, &script); err != nil {
		fmt.Fprintln(os.Stderr, "fake pi:", err)
		return 2
	}
	args, _ := json.Marshal(os.Args[1:])
	env, _ := json.Marshal(os.Environ())
	_ = os.WriteFile(filepath.Join(dir, "args.json"), args, 0o600)
	_ = os.WriteFile(filepath.Join(dir, "env.json"), env, 0o600)
	_ = os.WriteFile(filepath.Join(dir, "pid"), []byte(strconv.Itoa(os.Getpid())), 0o600)
	if script.ExitBeforeGate {
		fmt.Fprintln(os.Stderr, "Error: failed to load extension orbit-gate.ts")
		return 1
	}
	log, err := os.OpenFile(filepath.Join(dir, "stdin.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake pi:", err)
		return 2
	}
	defer log.Close()

	var outMu sync.Mutex
	writeLine := func(line []byte) {
		outMu.Lock()
		defer outMu.Unlock()
		_, _ = os.Stdout.Write(append(append([]byte(nil), line...), '\n'))
	}
	write := func(value map[string]interface{}) {
		line, _ := json.Marshal(value)
		writeLine(line)
	}

	var gate piGateConfig
	raw, err := os.ReadFile(os.Getenv(piGateEnvVar))
	if err != nil || json.Unmarshal(raw, &gate) != nil {
		fmt.Fprintln(os.Stderr, "fake pi: no gate configuration")
		return 3
	}
	status, _ := json.Marshal(map[string]interface{}{"protocol": gate.Protocol, "nonce": firstNonEmpty(script.GateNonce, gate.Nonce),
		"pid": os.Getpid(), "mode": "rpc", "hasUI": true, "sessionId": script.SessionID})
	write(map[string]interface{}{"type": "extension_ui_request", "id": "fake-gate-status", "method": "setStatus",
		"statusKey": "orbit-gate", "statusText": string(status)})

	commands := make(chan map[string]interface{}, 64)
	var answersMu sync.Mutex
	answers := map[string]bool{}
	answered := make(chan struct{}, 1)
	stdinDone := make(chan struct{})
	rejected := 0
	go func() {
		defer close(stdinDone)
		defer close(commands)
		sc := bufio.NewScanner(os.Stdin)
		sc.Buffer(make([]byte, 64*1024), 16*1024*1024)
		for sc.Scan() {
			line := sc.Bytes()
			_, _ = log.Write(append(append([]byte(nil), line...), '\n'))
			var msg map[string]interface{}
			if json.Unmarshal(line, &msg) != nil {
				write(map[string]interface{}{"type": "response", "command": "parse", "success": false, "error": "Failed to parse command"})
				continue
			}
			switch firstString(msg, "type") {
			case "extension_ui_response":
				answersMu.Lock()
				answers[asString(msg["id"])] = true
				answersMu.Unlock()
				select {
				case answered <- struct{}{}:
				default:
				}
				continue
			case "prompt":
				if nonce, ok := strings.CutPrefix(firstString(msg, "message"), "/orbit-gate-ping "); ok {
					write(map[string]interface{}{"type": "extension_ui_request", "id": "fake-pong", "method": "notify",
						"message": "ORBIT_GATE_PONG:" + nonce, "notifyType": "info"})
					write(map[string]interface{}{"id": msg["id"], "type": "response", "command": "prompt", "success": true,
						"data": map[string]interface{}{"disposition": "handled"}})
					continue
				}
				if rejected < script.RejectPrompts {
					rejected++
					write(map[string]interface{}{"id": msg["id"], "type": "response", "command": "prompt", "success": false,
						"error": "Agent is already processing."})
					continue
				}
			}
			commands <- msg
		}
	}()
	hasAnswer := func(id string) bool {
		answersMu.Lock()
		defer answersMu.Unlock()
		return answers[id]
	}
	waitAnswer := func(id string) bool {
		for !hasAnswer(id) {
			select {
			case <-answered:
			case <-stdinDone:
				return hasAnswer(id)
			}
		}
		return true
	}
	generic := func(cmd map[string]interface{}) {
		if firstString(cmd, "type") == "abort" {
			// PI answers an abort once the run it stopped has settled.
			write(map[string]interface{}{"type": "agent_settled", "aborted": true})
		}
		write(fakePiAnswer(script, cmd))
	}

	ids := map[string]string{}
	for _, step := range script.Steps {
		switch {
		case step.Await != nil:
			for {
				cmd, ok := <-commands
				if !ok {
					return 0
				}
				if firstString(cmd, "type") == step.Await.Type {
					ids[step.Await.ID] = asString(cmd["id"])
					break
				}
				generic(cmd)
			}
		case step.Answer != "":
			if !waitAnswer(step.Answer) {
				return 0
			}
		default:
			var line map[string]interface{}
			if json.Unmarshal(step.Emit, &line) == nil && firstString(line, "type") == "response" {
				if id, ok := ids[asString(line["id"])]; ok {
					line["id"] = id
					write(line)
					continue
				}
			}
			writeLine(step.Emit)
		}
	}
	for cmd := range commands {
		generic(cmd)
	}
	return 0
}
