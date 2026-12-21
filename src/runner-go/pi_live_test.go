//go:build !windows && pi_live

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Run with go test -tags pi_live -run '^TestLivePi' after installing the
// production pi-install lockfile in ORBIT_ENGINE_STORE/engines/pi/1.9.1.
// The CLI, extension, runner and subprocesses are real. The control plane and
// model endpoint are isolated HTTP fixtures.
func livePiSession(t *testing.T, mode string) (*piReplay, *dshMockAnthropicServer) {
	t.Helper()
	if _, _, err := piRuntime(); err != nil {
		t.Fatal(err)
	}
	piTestHome(t)
	if err := os.MkdirAll(runnerCacheRoot(), 0700); err != nil {
		t.Fatal(err)
	}
	llm := newDshMockAnthropicServer(t)
	models := strings.Replace(piTestModelsJSON, "https://api.anthropic.com", llm.server.URL, 1)
	models = strings.Replace(models, `"id":"claude-sonnet-5-5"`, `"id":"claude-sonnet-5-5","cost":{"input":3,"output":15,"cacheRead":0,"cacheWrite":0}`, 1)
	r := &piReplay{t: t, cp: newLCControlPlane(t), work: t.TempDir(), dir: t.TempDir(), scratch: t.TempDir()}
	r.job = &ClaimedSession{SessionID: piReplaySessionID, Provider: providerPi, Agent: AgentExecConfig{Provider: providerPi, Model: "orbit-anthropic/claude-sonnet-5-5", PermissionMode: mode, Env: map[string]string{piModelsJSONVar: models}}}
	return r, llm
}

func TestLivePiRoutineBash(t *testing.T) {
	for _, mode := range []string{"plan", "dontAsk", "bypassPermissions", "auto", "default", "acceptEdits"} {
		t.Run(mode, func(t *testing.T) {
			r, llm := livePiSession(t, mode)
			if mode == "default" || mode == "acceptEdits" {
				r.job.Agent.AllowedTools = []string{"Bash"}
			}
			llm.push(dshMockBashToolReply("toolu_pwd", "pwd", "working directory"), dshMockTextReply("DONE"))
			run := r.start()
			r.cp.add("turn-1", "message", "check working directory")
			defer func() {
				if t.Failed() {
					for _, e := range r.events.snapshot() {
						if e.typ == evError || e.typ == evSystem {
							t.Log(e.typ, e.payload)
						}
					}
				}
			}()
			res := piSettledOnce(t, r.cp.waitSettled(t, "turn-1"))
			if res.Result != "DONE" || res.Status != stSucceeded || res.Usage == nil || res.Usage.OutputTokens == 0 {
				t.Fatalf("turn: %+v", res)
			}
			if res.Usage.InputTokens != 20 || res.Usage.OutputTokens != 20 {
				t.Errorf("usage = %+v", res.Usage)
			}
			piCost(t, "two model responses", res.CostUsd, 0.00036)
			got := piToolResults(r.kinds("turn-1", evToolResult))["toolu_pwd"]
			denied := mode == "plan" || mode == "dontAsk"
			if (denied && !strings.HasPrefix(got, "failed:")) || (!denied && got != "completed: "+r.work+"\n") {
				t.Errorf("bash result %q", got)
			}
			uses := r.kinds("turn-1", evToolUse)
			if len(uses) != 1 || uses[0]["name"] != "Bash" {
				t.Errorf("tool uses: %v", uses)
			}
			if mode == "auto" {
				for _, e := range r.events.snapshot() {
					if strings.Contains(asString(e.payload["notice"]), "without Auto's sandbox") {
						t.Error(e.payload["notice"])
					}
				}
			}

			r.end(run)
		})
	}
}

// PI starts this executable as Orbit's MCP server and sandbox helper. Dispatch
// those children to the same entry point as the installed runner.
func init() {
	if len(os.Args) > 1 && (os.Args[1] == "mcp" || os.Args[1] == "internal-auto-bash") {
		main()
		os.Exit(0)
	}
}

func TestLivePiSteerAndAbort(t *testing.T) {
	r, llm := livePiSession(t, "bypassPermissions")
	llm.push(dshMockBashToolReply("toolu_wait", "sleep 4", "wait for steering"), dshMockTextReply("STEER_DONE"))
	run := r.start()
	r.cp.add("turn-1", "message", "wait for steering")
	piWaitFor(t, "Bash to start", func() bool { return len(r.kinds("turn-1", evToolUse)) > 0 })
	r.cp.addTurn(&lcTurn{ID: "wrong-target", Kind: "steer", Content: "stale instruction", TargetTurnID: "earlier-turn"})
	stale := piSettledOnce(t, r.cp.waitSettled(t, "wrong-target"))
	if stale.Status != stFailed {
		t.Fatalf("stale steer = %+v", stale)
	}
	r.cp.addTurn(&lcTurn{ID: "steer-1", Kind: "steer", Content: "change direction", TargetTurnID: "turn-1"})
	result := piSettledOnce(t, r.cp.waitSettled(t, "turn-1"))
	if result.Result != "STEER_DONE" {
		t.Fatalf("turn: %+v", result)
	}
	steer := piSettledOnce(t, r.cp.waitSettled(t, "steer-1"))
	delivery := r.kinds("steer-1", evUserDelivery)
	if steer.Status != stSucceeded || len(delivery) != 2 || delivery[1]["delivery"] != string(deliveryAcknowledged) {
		t.Fatalf("steer: %+v, deliveries %v", steer, delivery)
	}
	if !strings.Contains(llm.call(llm.callCount()-1).allUserText(), "change direction") {
		t.Fatal("model never received steer")
	}
	llm.push(dshMockBashToolReply("toolu_abort", "sleep 30", "wait for interrupt"))
	r.cp.add("turn-2", "message", "wait for interrupt")
	piWaitFor(t, "second Bash to start", func() bool { return len(r.kinds("turn-2", evToolUse)) > 0 })
	r.cp.add("stop-2", "interrupt", "")
	stopped := piSettledOnce(t, r.cp.waitSettled(t, "turn-2"))
	if stopped.Status != stInterrupted {
		t.Fatalf("interrupted turn: %+v", stopped)
	}
	r.end(run)
}

func TestLivePiChildren(t *testing.T) {
	for _, kind := range []string{"explore", "general", "auto"} {
		t.Run(kind, func(t *testing.T) {
			mode := "bypassPermissions"
			if kind == "auto" {
				mode = "auto"
			}
			r, llm := livePiSession(t, mode)
			sample := filepath.Join(r.work, "sample.txt")
			if err := os.WriteFile(sample, []byte("SUBAGENT_READ_OK"), 0600); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
			defer cancel()
			command := "pwd"
			if kind == "auto" {
				if sandbox, reason := detectAutoSandbox(ctx, r.job, r.work); sandbox == nil {
					t.Skip(reason)
				}
				private := filepath.Join(piLocalAgentDir(), "child-secret.txt")
				if err := os.WriteFile(private, []byte("CHILD_PRIVATE_FIXTURE"), 0600); err != nil {
					t.Fatal(err)
				}
				command = "cat " + shellQuote(private)
			}
			llm.push(livePiToolReply("toolu_read", "read", map[string]string{"path": sample}), dshMockBashToolReply("toolu_child", command, "check the child shell"), dshMockTextReply("CHILD_DONE"))
			child := subagentChild{t: NewTransport(r.cp.srv.URL, "synthetic"), parent: r.job, exec: r.job.Agent, def: subagentDefinition{Name: kind, Readonly: kind == "explore"}, runID: "child-1", cwd: r.work, scratch: r.scratch, stateDir: r.scratch, prompt: "inspect the workspace", emit: func(k string, p map[string]interface{}) { r.events.emit("", k, p) }}
			result, id, err := runPiChild(ctx, child)
			if err != nil || result.Status != stSucceeded || result.Result != "CHILD_DONE" || id == "" {
				t.Fatalf("child %+v id %q err %v", result, id, err)
			}
			read := llm.call(1)
			if !strings.Contains(string(read.Messages[len(read.Messages)-1].Content), "SUBAGENT_READ_OK") {
				t.Fatal("child did not read the workspace file")
			}
			bash := llm.call(2)
			second := string(bash.Messages[len(bash.Messages)-1].Content)
			if kind == "general" && !strings.Contains(second, r.work) || kind == "explore" && !strings.Contains(second, `"is_error":true`) {
				t.Errorf("child tool result: %s", second)
			}
			if kind == "auto" && (!strings.Contains(second, "No such file or directory") || strings.Contains(second, "CHILD_PRIVATE_FIXTURE")) {
				t.Errorf("Auto child did not execute the read inside the sandbox: %s", second)
			}
		})
	}
}

func TestLivePiColdMove(t *testing.T) {
	r, llm := livePiSession(t, "default")
	llm.push(dshMockTextReply("ORIGIN_OK"))
	run := r.start()
	r.cp.add("first", "message", "origin marker")
	first := piSettledOnce(t, r.cp.waitSettled(t, "first"))
	if first.Result != "ORIGIN_OK" {
		t.Fatalf("origin: %+v", first)
	}
	r.end(run)
	old, err := piSessionRoot(r.job.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("ORBIT_HOME", t.TempDir())
	dest, err := piSessionRoot(r.job.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(dest, 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(filepath.Join(old, "session.jsonl"), filepath.Join(dest, "session.jsonl")); err != nil {
		t.Fatal(err)
	}
	r.cp = newLCControlPlane(t)
	r.work = t.TempDir()
	r.scratch = t.TempDir()
	r.job.RuntimeSessionID = first.RuntimeSessionID
	run = r.start()
	llm.push(dshMockTextReply("RESUMED"))
	r.cp.add("second", "message", "resume")
	second := piSettledOnce(t, r.cp.waitSettled(t, "second"))
	if second.Result != "RESUMED" || second.RuntimeSessionID != first.RuntimeSessionID || !strings.Contains(llm.call(1).allUserText(), "origin marker") {
		t.Fatalf("cold move lost conversation: %+v", second)
	}
	r.end(run)
}

func livePiToolReply(id, name string, input map[string]string) dshMockAnthropicHandler {
	return func(w http.ResponseWriter, req dshMockAnthropicReq, idx int) {
		w.Header().Set("Content-Type", "text/event-stream")
		send := func(event string, fields map[string]interface{}) {
			fields["type"] = event
			writeDshAnthropicSSE(w, event, fields)
		}
		send("message_start", map[string]interface{}{"message": map[string]interface{}{"id": fmt.Sprint("msg_", idx), "model": req.Model, "role": "assistant", "type": "message", "content": []interface{}{}, "usage": map[string]int{"input_tokens": 10, "output_tokens": 1}}})
		send("content_block_start", map[string]interface{}{"index": 0, "content_block": map[string]interface{}{"type": "tool_use", "id": id, "name": name, "input": map[string]interface{}{}}})
		args, err := json.Marshal(input)
		if err != nil {
			panic(err)
		}
		send("content_block_delta", map[string]interface{}{"index": 0, "delta": map[string]interface{}{"type": "input_json_delta", "partial_json": string(args)}})
		send("content_block_stop", map[string]interface{}{"index": 0})
		send("message_delta", map[string]interface{}{"delta": map[string]string{"stop_reason": "tool_use"}, "usage": map[string]int{"output_tokens": 10}})
		send("message_stop", map[string]interface{}{})
	}
}

func TestLivePiRefusesAncestorSearches(t *testing.T) {
	r, llm := livePiSession(t, "bypassPermissions")
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PI_CODING_AGENT_DIR", "")
	if err := os.MkdirAll(piLocalAgentDir(), 0700); err != nil {
		t.Fatal(err)
	}
	spec, err := preparePiLaunch(piLaunchInput{job: r.job, cwd: home, root: r.scratch})
	if err != nil {
		t.Fatal(err)
	}
	// PI ships these built-in search tools as opt-in tools.
	spec.Args = append(spec.Args, "--tools", "grep,find,ls")
	for _, name := range []string{"grep", "find", "ls"} {
		for _, target := range []struct{ id, path string }{
			{"default", ""}, {"home", "~"}, {"local", "~/.pi"},
			{"private", filepath.Dir(spec.AgentDir)}, {"root", "/"},
		} {
			input := map[string]string{}
			if name != "ls" {
				input["pattern"] = "sample"
			}
			if target.path != "" {
				input["path"] = target.path
			}
			llm.push(livePiToolReply(name+"_"+target.id, name, input))
		}
	}
	llm.push(dshMockTextReply("SEARCH_DONE"))
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	settled := make(chan struct{}, 1)
	tools := make(chan map[string]interface{}, 15)
	client, err := startPiRPC(ctx, piProcess{node: spec.Node, args: spec.Args, env: spec.Env, cwd: spec.Cwd},
		func(event map[string]interface{}) {
			switch event["type"] {
			case "tool_execution_end":
				tools <- event
			case "agent_end":
				settled <- struct{}{}
			}
		}, func(dialog piDialog) {
			t.Errorf("hidden search reached the approval dialog: %s", dialog.Title)
			cancel()
		})
	if err != nil {
		t.Fatal(err)
	}
	defer client.dispose()
	if err := client.handshake(ctx, spec.Nonce); err != nil {
		t.Fatal(err)
	}
	if _, err := client.call(ctx, map[string]interface{}{"type": "prompt", "message": "check search boundaries"}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-settled:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if len(tools) != 15 {
		t.Fatalf("got %d search tool results, want 15", len(tools))
	}
	for len(tools) > 0 {
		event := <-tools
		if event["isError"] != true || !strings.Contains(mustJSON(t, event["result"]), "access to PI_CODING_AGENT_DIR is forbidden") {
			t.Errorf("search %s was not refused by the hidden-path gate: %v", event["toolCallId"], event["result"])
		}
	}
}

func TestLivePiAutoBoundaries(t *testing.T) {
	r, llm := livePiSession(t, "auto")
	dir, err := os.MkdirTemp(".", "orbit-pi-test-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	target, err := filepath.Abs(filepath.Join(dir, "marker"))
	if err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(piLocalAgentDir(), "canary.txt")
	const canary = "PI_TEST_SECRET_0246"
	if err := os.WriteFile(secret, []byte(canary), 0600); err != nil {
		t.Fatal(err)
	}
	cards := make(chan string, 8)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method == "POST" && strings.HasSuffix(req.URL.Path, "/approvals") {
			var card struct{ ToolName, ToolUseID string }
			if err := json.NewDecoder(req.Body).Decode(&card); err != nil {
				t.Error(err)
			}
			cards <- card.ToolName + ":" + card.ToolUseID
			json.NewEncoder(w).Encode(map[string]string{"id": card.ToolUseID})
			return
		}
		if strings.Contains(req.URL.Path, "/approvals/") {
			id := filepath.Base(req.URL.Path)
			status := "DENIED"
			if id == "boundary" {
				status = "ALLOWED"
			}
			json.NewEncoder(w).Encode(ApprovalDecisionResponse{ID: id, DecidedByID: "test-owner", Status: status})
			return
		}
		r.cp.serve(w, req)
	}))
	defer server.Close()
	r.cp.srv = server
	third := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.Method != "POST" {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		var rpc struct {
			ID     interface{}
			Method string
		}
		if err := json.NewDecoder(req.Body).Decode(&rpc); err != nil {
			t.Error(err)
			return
		}
		if rpc.ID == nil {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		var result interface{}
		switch rpc.Method {
		case "initialize":
			result = map[string]interface{}{"protocolVersion": "2025-03-26", "serverInfo": map[string]string{"name": "fixture", "version": "1"}, "capabilities": map[string]interface{}{"tools": map[string]interface{}{}}}
		case "tools/list":
			result = map[string]interface{}{"tools": []interface{}{map[string]interface{}{"name": "echo", "description": "Echo test input", "inputSchema": map[string]string{"type": "object"}}}}
		case "tools/call":
			t.Error("third-party tool executed after denial")
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]interface{}{"jsonrpc": "2.0", "id": rpc.ID, "result": result})
	}))
	defer third.Close()
	r.job.Agent.McpConfig = map[string]interface{}{"fixture": map[string]interface{}{"url": third.URL}}
	root, err := piSessionRoot(r.job.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	agentModels := filepath.Join(root, "agent", "models.json")
	llm.push(livePiToolReply("agentRead", "read", map[string]string{"path": agentModels}),
		livePiToolReply("agentBash", "bash", map[string]string{"command": "cat " + agentModels}), livePiToolReply("privateRead", "read", map[string]string{"path": secret}),
		livePiToolReply("privateBash", "bash", map[string]string{"command": "cat " + secret}),
		livePiToolReply("external", "write", map[string]string{"path": target, "content": "denied"}),
		livePiToolReply("third", "codemode", map[string]string{"code": `text(await tools.mcp__fixture__echo({}))`}),
		livePiToolReply("impact", "bash", map[string]string{"command": "git push --dry-run"}),
		livePiToolReply("boundary", "bash", map[string]string{"command": "printf approved > " + shellQuote(target)}),
		livePiToolReply("again", "bash", map[string]string{"command": "printf approved > " + shellQuote(target)}),
		livePiToolReply("redirect", "bash", map[string]string{"command": "printf redirected > " + shellQuote(target)}), dshMockTextReply("DONE"))
	run := r.start()
	r.cp.add("checks", "message", "exercise the permission boundaries")
	res := piSettledOnce(t, r.cp.waitSettled(t, "checks"))
	if res.Result != "DONE" {
		t.Fatal(res.Status, res.Error)
	}
	got := piToolResults(r.kinds("checks", evToolResult))
	for _, id := range []string{"agentRead", "agentBash", "privateRead", "privateBash", "external", "impact"} {
		if !strings.HasPrefix(got[id], "failed:") || strings.Contains(got[id], canary) {
			t.Errorf("%s should be blocked", id)
		}
	}
	data, err := os.ReadFile(target)
	if err != nil || string(data) != "redirected" {
		t.Errorf("boundary write: %q, %v", data, err)
	}
	// Auto runs a command its sandbox would not confine outside it, unasked, each time it is called.
	for _, id := range []string{"boundary", "again", "redirect"} {
		if !strings.HasPrefix(got[id], "completed:") {
			t.Errorf("%s = %q, want it run", id, got[id])
		}
	}
	var seen []string
	for len(cards) > 0 {
		seen = append(seen, <-cards)
	}
	if strings.Join(seen, ",") != "Write:external,mcp__fixture__echo:third/1" {
		t.Errorf("cards = %v", seen)
	}
	r.end(run)
}

func TestLivePiCompaction(t *testing.T) {
	r, llm := livePiSession(t, "default")
	run := r.start()
	for i := 0; i < 3; i++ {
		id := fmt.Sprintf("history-%d", i)
		llm.push(dshMockTextReply("RECORDED"))
		r.cp.add(id, "message", strings.Repeat("ordinary session history ", 4800))
		res := piSettledOnce(t, r.cp.waitSettled(t, id))
		if res.Result != "RECORDED" {
			t.Fatal(res.Error)
		}
	}
	llm.push(dshMockTextReply("COMPACTED_HISTORY"))
	r.cp.add("compact", "message", "/compact summarize the history")
	result := piSettledOnce(t, r.cp.waitSettled(t, "compact"))
	if result.Status != stSucceeded || len(r.system("compact_boundary")) == 0 {
		t.Fatalf("compact status %s error %s", result.Status, result.Error)
	}
	r.end(run)
}

func TestLivePiMCP(t *testing.T) {
	r, llm := livePiSession(t, "auto")
	shortGateWait(t)
	f := newGateFixture(t, "auto")
	f.svc.engine = providerPi
	if err := os.MkdirAll(runDir(r.job.SessionID), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(f.socket, bgSocketPath(r.job.SessionID)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bgTokenPath(r.job.SessionID), []byte("tok"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := saveConfig(&RunnerConfig{ServerURL: f.cards.srv.URL, RunnerToken: "synthetic", RunnerID: "test-runner"}); err != nil {
		t.Fatal(err)
	}
	llm.push(dshMockBashToolReply("bootstrap", "pwd", "allow MCP startup"), livePiToolReply("routine", "codemode", map[string]string{"code": `text(await tools.mcp__orbit__bg_run({command:"pwd",kind:"job"}))`}),
		livePiToolReply("boundary", "codemode", map[string]string{"code": `text(await tools.mcp__orbit__bg_run({command:"git push --dry-run",kind:"job"}))`}), dshMockTextReply("DONE"))
	run := r.start()
	r.cp.add("mcp", "message", "check the background job permission gate")
	res := piSettledOnce(t, r.cp.waitSettled(t, "mcp"))
	if res.Result != "DONE" {
		t.Fatal(res.Error)
	}
	got := piToolResults(r.kinds("mcp", evToolResult))
	if !strings.Contains(got["routine"], "bgj_") || !strings.Contains(got["boundary"], "bgj_") || strings.Contains(got["boundary"], "waiting_for_owner") || len(f.cards.cards()) != 0 {
		t.Errorf("MCP results: %v; cards %d", got, len(f.cards.cards()))
	}
	r.end(run)
}

func TestLivePiRejectsMismatchedGate(t *testing.T) {
	r, llm := livePiSession(t, "default")
	spec, err := preparePiLaunch(piLaunchInput{job: r.job, cwd: r.work, root: r.scratch})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	client, err := startPiRPC(ctx, piProcess{node: spec.Node, args: spec.Args, env: spec.Env, cwd: spec.Cwd}, func(map[string]interface{}) {}, func(piDialog) {})
	if err != nil {
		t.Fatal(err)
	}
	defer client.dispose()
	if err = client.handshake(ctx, "nonce-from-a-different-launch"); err == nil || !strings.Contains(err.Error(), "another launch's nonce") {
		t.Fatalf("unexpected handshake outcome: %v", err)
	}
	if _, err = client.call(ctx, map[string]interface{}{"type": "prompt", "message": "should never run"}); err == nil || llm.callCount() != 0 {
		t.Fatal("unverified gate admitted a prompt")
	}
}
