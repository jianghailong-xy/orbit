package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// The decision vocabulary is verified against codex's own protocol crate: the v2 thread requests
// (item/commandExecution|fileChange/requestApproval) answer with accept/decline, while the older
// exec/apply-patch requests answer with approved/denied. Sending the wrong word for the family
// either denies an approval the user granted or, worse, is read as something else entirely.
func TestClassifyCodexApprovalAndDecisionVocabulary(t *testing.T) {
	for _, tc := range []struct {
		method     string
		fileChange bool
		legacy     bool
		allow      string
		deny       string
		tool       string
	}{
		{"item/commandExecution/requestApproval", false, false, "accept", "decline", "Bash"},
		{"item/fileChange/requestApproval", true, false, "accept", "decline", "apply_patch"},
		{"execCommandApproval", false, true, "approved", "denied", "Bash"},
		{"applyPatchApproval", true, true, "approved", "denied", "apply_patch"},
	} {
		request, ok := classifyCodexApproval(tc.method)
		if !ok {
			t.Fatalf("%s was not recognized as an approval request", tc.method)
		}
		if request.fileChange != tc.fileChange || request.legacy != tc.legacy {
			t.Fatalf("%s classified as %+v", tc.method, request)
		}
		if got := request.decision(true); got != tc.allow {
			t.Errorf("%s allow decision = %q, want %q", tc.method, got, tc.allow)
		}
		if got := request.decision(false); got != tc.deny {
			t.Errorf("%s deny decision = %q, want %q", tc.method, got, tc.deny)
		}
		if got := request.toolName(); got != tc.tool {
			t.Errorf("%s tool name = %q, want %q", tc.method, got, tc.tool)
		}
	}
	if _, ok := classifyCodexApproval("thread/started"); ok {
		t.Fatal("a notification method was treated as an approval request")
	}
}

// Only the modes whose whole point is being consulted turn approvals on. Auto is one of them on
// Codex too — "on-request" is its name for letting the model decide when to ask. Don't Ask stays
// on "never" until Codex is handed an allowlist: it is the agent default, and fail-closed with no
// allowlist would deny every command in a task-launched run.
func TestCodexApprovalPolicyPerMode(t *testing.T) {
	for mode, want := range map[string]string{
		"default":           "untrusted",
		"acceptEdits":       "untrusted",
		"plan":              "untrusted",
		"auto":              "on-request",
		"dontAsk":           "never",
		"bypassPermissions": "never",
		"":                  "never",
	} {
		if got := codexApprovalPolicy(mode); got != want {
			t.Errorf("codexApprovalPolicy(%q) = %q, want %q", mode, got, want)
		}
	}
}

func TestCodexAutomaticApprovalAppliesModeWithoutAHuman(t *testing.T) {
	fileChange := codexApprovalRequest{fileChange: true}
	command := codexApprovalRequest{}
	// Plan mode is read-only: nothing executes or edits, no prompt needed.
	if allowed, decided := codexAutomaticApproval("plan", command); !decided || allowed {
		t.Errorf("plan/command = (%v, %v), want denied without asking", allowed, decided)
	}
	if allowed, decided := codexAutomaticApproval("plan", fileChange); !decided || allowed {
		t.Errorf("plan/fileChange = (%v, %v), want denied without asking", allowed, decided)
	}
	// Accept Edits pre-approves file changes but still asks about commands.
	if allowed, decided := codexAutomaticApproval("acceptEdits", fileChange); !decided || !allowed {
		t.Errorf("acceptEdits/fileChange = (%v, %v), want allowed without asking", allowed, decided)
	}
	if _, decided := codexAutomaticApproval("acceptEdits", command); decided {
		t.Error("acceptEdits/command must reach the user")
	}
	// Default consults the user for both.
	if _, decided := codexAutomaticApproval("default", command); decided {
		t.Error("default/command must reach the user")
	}
}

// readLoop calls handleServerRequest inline, so an approval that blocks on a human must not be
// answered on that goroutine: doing so stalls the only reader of codex's stdout and wedges the
// session. This proves a slow approval still lets other traffic through, and that the response
// eventually lands.
func TestHandleServerRequestDoesNotBlockTheReadLoop(t *testing.T) {
	clientReader, serverWriter := io.Pipe() // codex -> Orbit
	serverReader, clientWriter := io.Pipe() // Orbit -> codex
	release := make(chan struct{})
	app := &codexAppServer{
		ctx:           context.Background(),
		stdin:         clientWriter,
		pending:       map[string]chan codexRPCMessage{},
		notifications: make(chan codexRPCMessage, 8),
		done:          make(chan struct{}),
		approve: func(context.Context, codexApprovalRequest, map[string]interface{}) bool {
			<-release // a human taking their time
			return true
		},
	}
	go app.readLoop(clientReader)

	var wg sync.WaitGroup
	wg.Add(1)
	var replies []map[string]interface{}
	go func() {
		defer wg.Done()
		sc := bufio.NewScanner(serverReader)
		for sc.Scan() {
			var msg map[string]interface{}
			if json.Unmarshal(sc.Bytes(), &msg) == nil {
				replies = append(replies, msg)
			}
			return // one reply is all this test needs
		}
	}()

	_, _ = io.WriteString(serverWriter, `{"id":1,"method":"item/commandExecution/requestApproval","params":{"command":"rm -rf /","cwd":"/tmp"}}`+"\n")
	// While that approval is pending, a notification must still be delivered.
	_, _ = io.WriteString(serverWriter, `{"method":"thread/started","params":{"thread":{"id":"t1"}}}`+"\n")
	select {
	case msg := <-app.notifications:
		if msg.Method != "thread/started" {
			t.Fatalf("notification = %q", msg.Method)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the read loop was blocked by a pending approval")
	}

	close(release)
	wg.Wait()
	if len(replies) != 1 {
		t.Fatalf("replies = %#v", replies)
	}
	result, _ := replies[0]["result"].(map[string]interface{})
	if result["decision"] != "accept" {
		t.Fatalf("decision = %#v, want accept", result["decision"])
	}
	_ = serverWriter.Close()
	_ = clientWriter.Close()
}

// Without a bridge (and on every error path inside it) the answer must be a refusal, never an
// approval: a control-plane outage must not become a silent yes.
func TestHandleServerRequestFailsClosedWithoutABridge(t *testing.T) {
	serverReader, clientWriter := io.Pipe()
	app := &codexAppServer{
		ctx:           context.Background(),
		stdin:         clientWriter,
		pending:       map[string]chan codexRPCMessage{},
		notifications: make(chan codexRPCMessage, 4),
		done:          make(chan struct{}),
	}
	go app.handleServerRequest(codexRPCMessage{
		ID:     float64(7),
		Method: "item/fileChange/requestApproval",
		Params: json.RawMessage(`{"itemId":"i1"}`),
	})
	line := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(serverReader)
		if sc.Scan() {
			line <- sc.Text()
		}
	}()
	select {
	case got := <-line:
		if !strings.Contains(got, `"decision":"decline"`) {
			t.Fatalf("reply = %s, want a decline", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no reply")
	}
	_ = clientWriter.Close()
}

// Captured from codex 0.147 answering a real `orbit` MCP tool call: consent is an empty form
// whose _meta says what it really is. Answering it with the old -32601 catch-all failed the tool
// call outright ("user rejected MCP tool call"), which is how every Orbit MCP tool broke inside a
// Codex session.
const codexMCPConsentParams = `{
  "threadId": "01a000bf-452d-7450-bd1b-f0199ec16026",
  "turnId": "01a000bf-47d7-71e3-a06c-54eceae1ddbf",
  "serverName": "orbit",
  "mode": "form",
  "_meta": {
    "codex_approval_kind": "mcp_tool_call",
    "tool_description": "List the caller's tasks.",
    "tool_params": {"status": "CANCELLED"}
  },
  "message": "Allow the orbit MCP server to run tool \"task_list\"?",
  "requestedSchema": {"type": "object", "properties": {}}
}`

func codexElicitationReply(t *testing.T, params string, approve codexApprovalFn) map[string]interface{} {
	t.Helper()
	serverReader, clientWriter := io.Pipe()
	app := &codexAppServer{
		ctx:           context.Background(),
		stdin:         clientWriter,
		pending:       map[string]chan codexRPCMessage{},
		notifications: make(chan codexRPCMessage, 4),
		done:          make(chan struct{}),
		approve:       approve,
	}
	defer func() { _ = clientWriter.Close() }()
	go app.handleServerRequest(codexRPCMessage{
		ID:     float64(3),
		Method: codexMCPElicitationMethod,
		Params: json.RawMessage(params),
	})
	line := make(chan string, 1)
	go func() {
		sc := bufio.NewScanner(serverReader)
		if sc.Scan() {
			line <- sc.Text()
		}
	}()
	select {
	case got := <-line:
		var reply map[string]interface{}
		if err := json.Unmarshal([]byte(got), &reply); err != nil {
			t.Fatalf("reply %s: %v", got, err)
		}
		if reply["error"] != nil {
			t.Fatalf("reply = %s, want an elicitation result rather than a JSON-RPC error", got)
		}
		result, _ := reply["result"].(map[string]interface{})
		return result
	case <-time.After(2 * time.Second):
		t.Fatal("no reply")
		return nil
	}
}

func TestHandleServerRequestAnswersMCPToolConsent(t *testing.T) {
	var gotRequest codexApprovalRequest
	var gotParams map[string]interface{}
	result := codexElicitationReply(t, codexMCPConsentParams,
		func(_ context.Context, request codexApprovalRequest, params map[string]interface{}) bool {
			gotRequest, gotParams = request, params
			return true
		})
	if result["action"] != "accept" {
		t.Fatalf("action = %#v, want accept", result["action"])
	}
	// The consent form asked for no fields, so an accepted one answers with an empty object;
	// null content is reserved for decline.
	if content, ok := result["content"].(map[string]interface{}); !ok || len(content) != 0 {
		t.Fatalf("content = %#v, want an empty object", result["content"])
	}
	if !gotRequest.mcpTool || gotRequest.toolName() != "mcp__orbit__task_list" {
		t.Fatalf("approval request = %+v", gotRequest)
	}
	if gotParams["serverName"] != "orbit" {
		t.Fatalf("the card was not given the elicitation params: %#v", gotParams)
	}

	denied := codexElicitationReply(t, codexMCPConsentParams,
		func(context.Context, codexApprovalRequest, map[string]interface{}) bool { return false })
	if denied["action"] != "decline" || denied["content"] != nil {
		t.Fatalf("denied reply = %#v", denied)
	}
}

// An elicitation Orbit has no card for (a real input form, or a URL to open) is still answered —
// declining leaves the MCP server free to report that itself, where an error reply fails the call.
func TestHandleServerRequestDeclinesUnrenderableElicitation(t *testing.T) {
	result := codexElicitationReply(t,
		`{"serverName":"acme","mode":"url","message":"Sign in","url":"https://example.com","elicitationId":"e1"}`,
		func(context.Context, codexApprovalRequest, map[string]interface{}) bool {
			t.Error("a form Orbit cannot render must not reach the approval card")
			return true
		})
	if result["action"] != "decline" {
		t.Fatalf("action = %#v, want decline", result["action"])
	}
}

// Codex asks for MCP consent even under "never", the policy the non-asking modes run on. Those
// modes have to answer it themselves: an unattended task run has no human to wait for. The request
// names no tool, as one in a wording Orbit cannot read does (codexMCPConsentTool), so this is the
// mode's own answer and not the one Orbit gives each of its tools by name
// (TestCodexAutomaticApprovalAnswersEveryOrbitToolByName).
func TestCodexAutomaticApprovalAnswersMCPConsentInSilentModes(t *testing.T) {
	mcpTool := codexApprovalRequest{mcpTool: true, server: codexOrbitMCPServer}
	for _, mode := range []string{"dontAsk", "bypassPermissions", ""} {
		if allowed, decided := codexAutomaticApproval(mode, mcpTool); !decided || !allowed {
			t.Errorf("%q/mcpTool = (%v, %v), want allowed without asking", mode, allowed, decided)
		}
	}
	for _, mode := range []string{"default", "acceptEdits"} {
		if _, decided := codexAutomaticApproval(mode, mcpTool); decided {
			t.Errorf("%q/mcpTool must reach the user", mode)
		}
	}
	if allowed, decided := codexAutomaticApproval("plan", mcpTool); !decided || allowed {
		t.Errorf("plan/mcpTool = (%v, %v), want denied without asking", allowed, decided)
	}
}

// Under Auto — "the model decides when to ask" — a consent of Orbit's own server is answered even
// when its tool could not be read; another server's tools still reach the user, and so does an
// unreadable Orbit consent in the modes whose point is being consulted.
func TestCodexAutomaticApprovalAnswersOrbitMCPConsentUnderAuto(t *testing.T) {
	orbit := codexApprovalRequest{mcpTool: true, server: codexOrbitMCPServer}
	if allowed, decided := codexAutomaticApproval("auto", orbit); !decided || !allowed {
		t.Errorf("auto/orbit mcpTool = (%v, %v), want allowed without asking", allowed, decided)
	}
	thirdParty := codexApprovalRequest{mcpTool: true, server: "acme"}
	if _, decided := codexAutomaticApproval("auto", thirdParty); decided {
		t.Error("auto/third-party mcpTool must reach the user")
	}
	// The exemption is for MCP consent, not for Auto at large: commands still follow the policy
	// Codex was started with.
	if _, decided := codexAutomaticApproval("auto", codexApprovalRequest{}); decided {
		t.Error("auto/command must not be auto-approved")
	}
	if _, decided := codexAutomaticApproval("default", orbit); decided {
		t.Error("default/orbit mcpTool must still reach the user")
	}
}

// Orbit's own tools, recognized by name in the operation catalogue, need no consent card in any mode:
// every session may call them without one (ALWAYS_ALLOWED_TOOLS), as Claude Code's mcp__orbit__* allow
// rule already says, and what a call may then do is the gates' behind it to say — a write that needs the
// owner files its own card, and Plan's refusal of a write is Orbit's Plan gate's (plan_gate_test.go). A
// read, an ordinary write and a destructive one alike, so the bridge does not have to judge which is
// which; the name has to be the catalogue's, so a third-party tool of the same name, or an Orbit name the
// catalogue does not declare, is answered the way the mode answers any other.
func TestCodexAutomaticApprovalAnswersEveryOrbitToolByName(t *testing.T) {
	modes := []string{"default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions", ""}
	for _, mode := range modes {
		for _, tool := range []string{"task_list", "task_update", "task_delete", "task_create", "bg_run"} {
			request := codexApprovalRequest{mcpTool: true, server: codexOrbitMCPServer, tool: tool}
			if allowed, decided := codexAutomaticApproval(mode, request); !decided || !allowed {
				t.Errorf("%q/orbit %s = (%v, %v), want allowed without a card", mode, tool, allowed, decided)
			}
		}
	}
	for _, request := range []codexApprovalRequest{
		{mcpTool: true, server: "acme", tool: "task_list"},
		{mcpTool: true, server: codexOrbitMCPServer, tool: "not_a_catalogue_tool"},
	} {
		if allowed, decided := codexAutomaticApproval("plan", request); !decided || allowed {
			t.Errorf("plan/%s = (%v, %v), want declined", request.toolName(), allowed, decided)
		}
		for _, mode := range []string{"default", "acceptEdits"} {
			if _, decided := codexAutomaticApproval(mode, request); decided {
				t.Errorf("%s/%s must reach the user", mode, request.toolName())
			}
		}
	}
}

func TestCodexAutoApprovalAllowsRoutineWorkspaceRequests(t *testing.T) {
	auto := codexAutoApprovalContextFor("/repo", "/tmp/uploads/session-1")
	for _, tc := range []struct {
		name    string
		request codexApprovalRequest
		params  map[string]interface{}
	}{
		{
			name:    "local command",
			request: codexApprovalRequest{},
			params:  map[string]interface{}{"command": "go test ./...", "cwd": "/repo"},
		},
		{
			name:    "workspace patch",
			request: codexApprovalRequest{fileChange: true},
			params:  map[string]interface{}{"reason": "update the implementation"},
		},
		{
			name:    "temporary cleanup",
			request: codexApprovalRequest{},
			params: map[string]interface{}{
				"command": "SMOKE_DIR=/tmp/uploads/session-1/smoke; rm -rf \"$SMOKE_DIR\"",
				"cwd":     "/repo",
			},
		},
	} {
		if tc.name == "temporary cleanup" && runtime.GOOS == "windows" {
			// A bare command runs in PowerShell on Windows, where a recursive delete is asked about
			// (TestCodexAutoReadsWindowsCommandsOnWindows).
			continue
		}
		t.Run(tc.name, func(t *testing.T) {
			allowed, decided := codexAutoApproval(tc.request, tc.params, auto)
			if !decided || !allowed {
				t.Fatalf("codexAutoApproval = (%v, %v), want allowed without asking", allowed, decided)
			}
		})
	}
}

func TestCodexAutoApprovalAllowsBoundedLocalHealthProbe(t *testing.T) {
	auto := codexAutoApprovalContextFor("/repo", "/tmp/uploads/session-1")
	command := `/bin/bash -lc 'for i in $(seq 1 10); do code=$(curl --max-time 5 -sS -o /dev/null -w '"'"'%{http_code}'"'"' http://127.0.0.1:2086/api/health 2>/dev/null || printf '"'"'000'"'"'); printf '"'"'%02d %s\n'"'"' "$i" "$code"; done'`
	allowed, decided := codexAutoApproval(codexApprovalRequest{}, map[string]interface{}{
		"command": command,
		"cwd":     "/repo",
	}, auto)
	if !allowed || !decided {
		t.Fatalf("local health probe = (%v, %v), want allowed without asking", allowed, decided)
	}
}

func TestCodexAutoApprovalKeepsRemoteOrMutatingHealthProbesForReview(t *testing.T) {
	auto := codexAutoApprovalContextFor("/repo", "/tmp/uploads/session-1")
	for _, command := range []string{
		"curl --max-time 5 http://example.com/health",
		"curl --max-time 5 -X POST http://127.0.0.1:2086/api/health",
		"for i in $(seq 1 100); do curl --max-time 5 http://127.0.0.1:2086/api/health; done",
	} {
		allowed, decided := codexAutoApproval(codexApprovalRequest{}, map[string]interface{}{
			"command": command,
			"cwd":     "/repo",
		}, auto)
		if allowed || decided {
			t.Errorf("command %q = (%v, %v), want approval card", command, allowed, decided)
		}
	}
}

func TestCodexAutoApprovalLeavesBoundariesAndHighRiskRequestsForOwner(t *testing.T) {
	auto := codexAutoApprovalContextFor("/repo", "/tmp/uploads/session-1")
	for _, tc := range []struct {
		name   string
		params map[string]interface{}
	}{
		{
			name:   "outside workspace",
			params: map[string]interface{}{"command": "ls", "cwd": "/etc"},
		},
		{
			name:   "network overlay",
			params: map[string]interface{}{"command": "npm install", "cwd": "/repo", "additionalPermissions": map[string]interface{}{"network": map[string]interface{}{"enabled": true}}},
		},
		{
			name:   "network command",
			params: map[string]interface{}{"command": "curl https://example.com", "cwd": "/repo"},
		},
		{
			name:   "extra write root",
			params: map[string]interface{}{"command": "go test ./...", "cwd": "/repo", "grantRoot": "/tmp"},
		},
		{
			name:   "unscoped recursive delete",
			params: map[string]interface{}{"command": "rm -rf /", "cwd": "/repo"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			allowed, decided := codexAutoApproval(codexApprovalRequest{}, tc.params, auto)
			if decided || allowed {
				t.Fatalf("codexAutoApproval = (%v, %v), want approval card", allowed, decided)
			}
		})
	}
	if allowed, decided := codexAutoApproval(codexApprovalRequest{mcpTool: true, server: "acme"}, nil, auto); decided || allowed {
		t.Fatalf("third-party MCP = (%v, %v), want approval card", allowed, decided)
	}
}

func TestCodexAutoApprovalTreatsGitPathOverridesAsWorkspaceBoundaries(t *testing.T) {
	auto := codexAutoApprovalContextFor("/repo", "/tmp/uploads/session-1")
	for _, tc := range []struct {
		name    string
		command string
		cwd     string
		want    bool
		decided bool
	}{
		{name: "ordinary git uses cwd", command: "git status --short", want: true, decided: true},
		{name: "workspace git -C", command: "git -C /repo status --short", want: true, decided: true},
		{name: "wrapped workspace git", command: "/bin/bash -lc 'git -C /repo status --short && git -C /repo log -1 --oneline'", want: true, decided: true},
		{name: "deployment checkout outside session", command: "/bin/bash -lc 'git -C /root/orbit status --short --branch && git -C /root/orbit log -1 --oneline --decorate'"},
		{name: "successive relative directories", command: "git -C /repo/sub -C .. status", want: true, decided: true},
		{name: "successive directory escapes", cwd: "/repo/sub", command: "git -C /repo -C .. status"},
		{name: "config before outside directory", command: "git -c color.ui=never -C /other status"},
		{name: "quoted executable outside directory", command: "\"git\" -C /other status"},
		{name: "second git outside directory", command: "git -C /repo status && git -C /other log -1"},
		{name: "git dir relative to selected directory", command: "git -C /repo/sub --git-dir=.. status", want: true, decided: true},
		{name: "git dir before directory selection", command: "git --git-dir=.. -C /repo/sub status", want: true, decided: true},
		{name: "git dir before escaping directory selection", cwd: "/repo/sub", command: "git --git-dir=.. -C /repo status"},
		{name: "work tree before directory selection", command: "git --work-tree=.. -C /repo/sub status", want: true, decided: true},
		{name: "git dir between directory selectors", command: "git -C /repo/sub --git-dir=.git -C .. status", want: true, decided: true},
		{name: "wrapper with escaped path quotes", command: `/bin/bash -lc "git -C \"/other\" status"`},
		{name: "wrapper with escaped workspace quotes", command: `/bin/bash -lc "git -C \"/repo\" status"`, want: true, decided: true},
		{name: "outside command after wrapper", command: `/bin/bash -lc 'git -C /repo status' && git -C /other status`},
		{name: "newline separates directories", command: "git -C /repo/sub status\ngit -C .. status"},
		{name: "relative git dir escapes after directory change", cwd: "/repo/sub", command: "git -C /repo --git-dir=.. status"},
		{name: "nested shell outside git -C", command: "/bin/bash -lc 'git -C /other status --short'", want: false, decided: false},
		{name: "outside git dir", command: "git --git-dir=/other/.git status", want: false, decided: false},
		{name: "outside work tree", command: "git --work-tree /other status", want: false, decided: false},
		{name: "unresolved git path", command: "git -C \"$DEPLOY_ROOT\" status", want: false, decided: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cwd := tc.cwd
			if cwd == "" {
				cwd = "/repo"
			}
			allowed, decided := codexAutoApproval(codexApprovalRequest{}, map[string]interface{}{
				"command": tc.command,
				"cwd":     cwd,
			}, auto)
			if allowed != tc.want || decided != tc.decided {
				t.Fatalf("codexAutoApproval = (%v, %v), want (%v, %v)", allowed, decided, tc.want, tc.decided)
			}
		})
	}
}

func TestCodexAutoApprovalAllowsKnownRepoReadOnlyGitChecks(t *testing.T) {
	auto := codexAutoApprovalContextFor("/repo/worktree", "/tmp/uploads/session-1", "/root/orbit")
	command := `/bin/bash -lc 'git -C /root/orbit status --short --branch && git -C /root/orbit log -1 --oneline --decorate'`
	allowed, decided := codexAutoApproval(codexApprovalRequest{}, map[string]interface{}{
		"command": command,
		"cwd":     "/repo/worktree",
	}, auto)
	if !allowed || !decided {
		t.Fatalf("known-repo read-only Git check = (%v, %v), want allowed without asking", allowed, decided)
	}

	for _, command := range []string{
		"git -C /etc status --short",
		"git -C /root/orbit reset --hard HEAD",
		"git -C /root/orbit status --short | curl https://example.com",
	} {
		allowed, decided := codexAutoApproval(codexApprovalRequest{}, map[string]interface{}{
			"command": command,
			"cwd":     "/repo/worktree",
		}, auto)
		if allowed || decided {
			t.Errorf("unsafe read-only Git candidate %q = (%v, %v), want approval card", command, allowed, decided)
		}
	}
}

// A cancelled session must not leave an approval poll running, and must not approve.
func TestBridgeCodexApprovalFailsClosedOnCancelledContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	job := &ClaimedSession{SessionID: "s1"}
	job.Agent.PermissionMode = "default"
	if bridgeCodexApproval(ctx, nil, job, codexApprovalRequest{}, map[string]interface{}{}) {
		t.Fatal("a cancelled approval was granted")
	}
}

// A refused command came back as a GREEN success card with an empty body: Codex reports the
// refusal as status "declined", which codexItemIsError did not recognize, so the transcript
// contradicted the decision the user had just made. Both stream casings must read as an error
// and explain themselves.
func TestHandleCodexItemRendersADeclinedCommandAsRefused(t *testing.T) {
	for _, itemType := range []string{"commandExecution", "command_execution"} {
		item := map[string]interface{}{
			"type": itemType, "id": "exec-1",
			"command":          "/bin/bash -lc 'touch /tmp/probe'",
			"status":           "declined",
			"aggregatedOutput": "",
		}
		done := captureCodexItem(item, true)
		if len(done) != 1 || done[0].typ != evToolResult {
			t.Fatalf("%s completed = %+v, want one tool_result", itemType, done)
		}
		if done[0].payload["isError"] != true {
			t.Fatalf("%s isError = %#v, want true", itemType, done[0].payload["isError"])
		}
		if content, _ := done[0].payload["content"].(string); !strings.Contains(content, "did not run") {
			t.Fatalf("%s content = %q, want an explanation", itemType, content)
		}
	}
}

// A declined patch has no diff to show, for the same reason.
func TestHandleCodexItemRendersADeclinedPatchAsRefused(t *testing.T) {
	item := map[string]interface{}{"type": "fileChange", "id": "patch-1", "status": "declined"}
	done := captureCodexItem(item, true)
	if len(done) != 1 || done[0].payload["isError"] != true {
		t.Fatalf("completed = %+v, want an errored tool_result", done)
	}
	if content, _ := done[0].payload["content"].(string); !strings.Contains(content, "not applied") {
		t.Fatalf("content = %q, want an explanation", content)
	}
}

// A real failure must keep its own output; only the empty declined case is substituted.
func TestHandleCodexItemKeepsRealFailureOutput(t *testing.T) {
	item := map[string]interface{}{
		"type": "commandExecution", "id": "exec-2",
		"status": "failed", "aggregatedOutput": "bash: nope: command not found\n",
	}
	done := captureCodexItem(item, true)
	if done[0].payload["isError"] != true || done[0].payload["content"] != "bash: nope: command not found\n" {
		t.Fatalf("failure result = %#v", done[0].payload)
	}
}

// Codex logs an ERROR line for a refusal the user chose. That is the bridge working, so it must
// not surface as a red error block — while genuine failures still do.
func TestCodexStderrRefusalFilter(t *testing.T) {
	refusal := `2026-08-14T08:02:28.299610Z ERROR codex_core::tools::router: error=exec_command failed for ` +
		"`/bin/bash -lc 'touch /tmp/probe'`" + `: CreateProcess { message: "Rejected(\"rejected by user\")" }`
	if !codexStderrIsExpectedRefusal(refusal) {
		t.Fatal("the user's own refusal was not recognized")
	}
	for _, keep := range []string{
		`2026-08-14T08:02:28Z ERROR codex_core::tools::router: error=exec_command failed: Permission denied`,
		`2026-08-14T08:02:28Z ERROR codex_core: stream disconnected`,
		`2026-08-14T08:02:28Z  INFO codex_core: rejected by user`, // not an ERROR line
	} {
		if codexStderrIsExpectedRefusal(keep) {
			t.Fatalf("a line that must stay visible was filtered: %s", keep)
		}
	}
}
