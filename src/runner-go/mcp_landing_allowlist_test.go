package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func sortedMCPToolNames(tools []map[string]interface{}) []string {
	names := make([]string, 0, len(tools))
	for _, tool := range tools {
		if name, _ := tool["name"].(string); name != "" {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	return names
}

func callMCPJSONRPC(srv *mcpServer, method string, params interface{}) rpcResponse {
	raw, _ := json.Marshal(params)
	resp, _ := srv.handle(&rpcRequest{
		JSONRPC: "2.0",
		ID:      json.RawMessage(`1`),
		Method:  method,
		Params:  raw,
	})
	return resp
}

// TestMCPPolicyGateAllowlistEnforced verifies that POLICY_GATE sessions list and execute ONLY
// read-only system/resource/project/task/wiki/storage tools plus policy_gate_submit_plan,
// policy_gate_record_verdict and policy_gate_amend_plan (plus Claude Code's permission_prompt bridge when
// ORBIT_MCP_PERMISSION_PROMPT is enabled, and never for non-Claude engines with
// ORBIT_MCP_PERMISSION_PROMPT=0), block all mutations/execution/orchestration/owner/cross-session
// tools locally, and refuse push attempts via read-only git credentials.
func TestMCPPolicyGateAllowlistEnforced(t *testing.T) {
	var hits atomic.Int32
	var lastMethod, lastPath, lastSession string
	var lastBody map[string]interface{}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		lastMethod = r.Method
		lastPath = r.URL.Path
		lastSession = r.Header.Get("X-Orbit-Session-Id")
		lastBody = nil
		_ = json.NewDecoder(r.Body).Decode(&lastBody)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer api.Close()

	t.Setenv(envSessionRole, openedByPolicyGate)
	t.Setenv("ORBIT_SESSION_ID", "sess-policy-gate-1")
	t.Setenv(envMCPOrchestration, "1")
	t.Setenv(envBrowser, "on")
	t.Setenv(envSandbox, "on")
	t.Setenv(envWiki, "on")

	expectedNoPrompt := expectedPolicyGateMCPToolNames(false)
	expectedWithPrompt := expectedPolicyGateMCPToolNames(true)

	// Claude Code default (ORBIT_MCP_PERMISSION_PROMPT enabled): permission_prompt is listed and
	// callable alongside ONLY the allowlisted POLICY_GATE tools.
	srv := mcpServerFromEnv(NewTransport(api.URL, "runner-token"))
	listed := sortedMCPToolNames(srv.listedToolDescriptors())
	if strings.Join(listed, ",") != strings.Join(expectedWithPrompt, ",") {
		t.Fatalf("POLICY_GATE (Claude) tools/list = %v, want %v", listed, expectedWithPrompt)
	}

	// Non-Claude engines spawn with ORBIT_MCP_PERMISSION_PROMPT=0: permission_prompt is omitted
	// from tools/list and denied on tools/call with zero control-plane requests.
	t.Run("non_claude_omits_permission_prompt", func(t *testing.T) {
		t.Setenv(envMCPPermissionPrompt, "0")
		nonClaude := mcpServerFromEnv(NewTransport(api.URL, "runner-token"))
		got := sortedMCPToolNames(nonClaude.listedToolDescriptors())
		if strings.Join(got, ",") != strings.Join(expectedNoPrompt, ",") {
			t.Fatalf("POLICY_GATE (non-Claude) tools/list = %v, want %v", got, expectedNoPrompt)
		}
		resp := callMCPJSONRPC(nonClaude, "tools/call", map[string]interface{}{
			"name":      "permission_prompt",
			"arguments": map[string]interface{}{"tool_name": "ToolSearch", "input": map[string]interface{}{}},
		})
		res, _ := resp.Result.(map[string]interface{})
		if !strings.Contains(permissionPromptText(t, res), `"behavior":"deny"`) {
			t.Fatalf("non-Claude permission_prompt = %+v, want deny", res)
		}
	})

	// Disallowed tools (mutations, compute/execution, orchestration, cross-session reads, owner
	// channels) must be refused locally with ZERO control-plane requests.
	for _, disallowed := range []string{
		"session_send", "session_list", "session_search", "session_get", "session_turns",
		"task_create", "task_update", "task_delete", "task_start",
		"project_create", "project_update", "project_delete", "project_merge_evidence",
		"wiki_propose", "wiki_note", "wiki_draft",
		"merge_receipt", "delegate", "subagent_send",
		"bg_run", "bg_kill", "file_upload", "file_pin",
		"drive_put", "drive_move", "drive_delete", "drive_sync",
		"browser_open", "browser_clear_logins", "browser_request_sign_in",
		"sandbox_create", "sandbox_wake", "sandbox_stop", "sandbox_delete", "sandbox_mount", "sandbox_unmount", "sandbox_extend",
		"runner_delete", "runner_engine_install", "agent_create", "agent_update", "agent_delete",
		"provider_create", "provider_list", "settings_propose",
		"ask_owner", "request_owner_action", "notify",
		"verifier_report_step_result",
		"landing_submit_candidate", "landing_policy_propose_change", "landing_hold_request", "landing_hold_release",
	} {
		resp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
			"name":      disallowed,
			"arguments": map[string]interface{}{},
		})
		res, _ := resp.Result.(map[string]interface{})
		if res["isError"] != true {
			t.Errorf("POLICY_GATE allowed %q: %+v", disallowed, res)
		}
	}

	// Claude Code permission_prompt bridge in POLICY_GATE:
	//   - allowlisted read-only built-ins and POLICY_GATE MCP tools are auto-allowed with ZERO HTTP hits
	//   - disallowed Orbit MCP tools, mutating edit tools, and interactive prompts are denied with ZERO HTTP hits
	for _, autoAllowed := range []string{
		"ToolSearch", "Read", "Grep", "Glob",
		claudeToolName("wiki_search"),
		claudeToolName("wiki_read"),
		claudeToolName("wiki_get"),
		claudeToolName("runner_list"),
		claudeToolName("agent_list"),
		claudeToolName("sandbox_list"),
		claudeToolName("browser_status"),
		claudeToolName("settings_get"),
		claudeToolName("file_list"),
		claudeToolName("file_fetch"),
		claudeToolName("drive_list"),
		claudeToolName("drive_get"),
		claudeToolName("project_get"),
		claudeToolName(projectLandingGetTool),
		claudeToolName("task_list"),
		claudeToolName(policyGateSubmitPlanTool),
		claudeToolName(policyGateRecordVerdictTool),
		claudeToolName(policyGateAmendPlanTool),
	} {
		resp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
			"name": "permission_prompt",
			"arguments": map[string]interface{}{
				"tool_name":   autoAllowed,
				"input":       map[string]interface{}{},
				"tool_use_id": "toolu_pg_allow",
			},
		})
		res, _ := resp.Result.(map[string]interface{})
		if res["isError"] == true {
			t.Fatalf("POLICY_GATE permission_prompt(%q) returned tool error: %+v", autoAllowed, res)
		}
		if text := permissionPromptText(t, res); !strings.Contains(text, `"behavior":"allow"`) {
			t.Errorf("POLICY_GATE permission_prompt(%q) = %s, want allow", autoAllowed, text)
		}
	}
	for _, autoDenied := range []string{
		"Edit", "MultiEdit", "Write", "NotebookEdit", "AskUserQuestion", "ExitPlanMode",
		claudeToolName("task_create"),
		claudeToolName("session_send"),
		claudeToolName("wiki_propose"),
		claudeToolName("drive_put"),
		claudeToolName("drive_delete"),
		claudeToolName("sandbox_create"),
		claudeToolName("runner_delete"),
		claudeToolName(verifierReportStepResultTool),
	} {
		resp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
			"name": "permission_prompt",
			"arguments": map[string]interface{}{
				"tool_name":   autoDenied,
				"input":       map[string]interface{}{},
				"tool_use_id": "toolu_pg_deny",
			},
		})
		res, _ := resp.Result.(map[string]interface{})
		if text := permissionPromptText(t, res); !strings.Contains(text, `"behavior":"deny"`) {
			t.Errorf("POLICY_GATE permission_prompt(%q) = %s, want deny", autoDenied, text)
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("disallowed POLICY_GATE tool calls or permission prompts reached the server %d times", hits.Load())
	}

	// Allowed read-only system & storage tools reach their expected runner endpoints.
	for _, tc := range []struct {
		tool       string
		args       map[string]interface{}
		wantMethod string
		wantPath   string
	}{
		{tool: "runner_list", args: map[string]interface{}{}, wantMethod: http.MethodGet, wantPath: "/api/runner/runners"},
		{tool: "agent_list", args: map[string]interface{}{}, wantMethod: http.MethodGet, wantPath: "/api/runner/agents"},
		{tool: "sandbox_list", args: map[string]interface{}{}, wantMethod: http.MethodGet, wantPath: "/api/runner/sandboxes/page"},
		{tool: "browser_status", args: map[string]interface{}{}, wantMethod: http.MethodGet, wantPath: "/api/runner/browser"},
		{tool: "settings_get", args: map[string]interface{}{}, wantMethod: http.MethodGet, wantPath: "/api/runner/settings"},
		{tool: "file_list", args: map[string]interface{}{}, wantMethod: http.MethodGet, wantPath: "/api/runner/files"},
		{tool: "drive_list", args: map[string]interface{}{"path": "/"}, wantMethod: http.MethodGet, wantPath: "/api/runner/drive/list"},
		{tool: projectLandingGetTool, args: map[string]interface{}{"projectId": "proj-1"}, wantMethod: http.MethodGet, wantPath: "/api/runner/projects/proj-1/landings"},
	} {
		resp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{"name": tc.tool, "arguments": tc.args})
		res, _ := resp.Result.(map[string]interface{})
		if res["isError"] == true {
			t.Fatalf("POLICY_GATE allowed tool %s failed: %+v", tc.tool, res)
		}
		if lastMethod != tc.wantMethod || lastPath != tc.wantPath {
			t.Fatalf("POLICY_GATE %s hit %s %s, want %s %s", tc.tool, lastMethod, lastPath, tc.wantMethod, tc.wantPath)
		}
	}

	// Allowed: policy_gate_submit_plan.
	planResp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
		"name": policyGateSubmitPlanTool,
		"arguments": map[string]interface{}{
			"projectId":   "proj-1",
			"candidateId": "cand-123",
			"riskLevel":   "LOW",
			"rationale":   "Docs only diff; fast check sufficient.",
			"stages": []interface{}{
				map[string]interface{}{"stageIndex": 0, "steps": []interface{}{}},
			},
			"scopeWidenedToAll": true,
		},
	})
	planRes, _ := planResp.Result.(map[string]interface{})
	if planRes["isError"] == true {
		t.Fatalf("policy_gate_submit_plan failed: %+v", planRes)
	}
	if lastMethod != http.MethodPost || lastPath != "/api/runner/projects/proj-1/landings/cand-123/policy-gate/plan" || lastSession != "sess-policy-gate-1" {
		t.Fatalf("submit plan hit %s %s (session=%q)", lastMethod, lastPath, lastSession)
	}
	if lastBody["scopeWidenedToAll"] != true {
		t.Fatalf("submit plan did not pass on scopeWidenedToAll: %+v", lastBody)
	}

	// Allowed: policy_gate_record_verdict.
	verdictResp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
		"name": policyGateRecordVerdictTool,
		"arguments": map[string]interface{}{
			"projectId":   "proj-1",
			"candidateId": "cand-123",
			"verdict":     "PASS",
			"summary":     "All steps passed cleanly.",
		},
	})
	verdictRes, _ := verdictResp.Result.(map[string]interface{})
	if verdictRes["isError"] == true {
		t.Fatalf("policy_gate_record_verdict failed: %+v", verdictRes)
	}
	if lastMethod != http.MethodPost || lastPath != "/api/runner/projects/proj-1/landings/cand-123/policy-gate/verdict" || lastBody["verdict"] != "PASS" {
		t.Fatalf("record verdict hit %s %s body=%+v", lastMethod, lastPath, lastBody)
	}

	// A NEEDS_OWNER without needsOwnerReason is refused before it reaches the server: silence cannot
	// mean injection (docs/landing-agent-first-design.md §3.3).
	before := hits.Load()
	noReasonResp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
		"name": policyGateRecordVerdictTool,
		"arguments": map[string]interface{}{
			"projectId": "proj-1", "candidateId": "cand-123", "verdict": "NEEDS_OWNER", "summary": "A person must decide.",
		},
	})
	noReasonRes, _ := noReasonResp.Result.(map[string]interface{})
	if noReasonRes["isError"] != true || hits.Load() != before {
		t.Fatalf("NEEDS_OWNER without needsOwnerReason = %+v (server hits %d -> %d), want a local refusal", noReasonRes, before, hits.Load())
	}
	// With its reason it goes through, carrying the owner brief (§3.4).
	ownerResp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
		"name": policyGateRecordVerdictTool,
		"arguments": map[string]interface{}{
			"projectId": "proj-1", "candidateId": "cand-123", "verdict": "NEEDS_OWNER", "summary": "A person must decide.",
			"needsOwnerReason": "OWNER_JUDGMENT", "ownerBrief": "Sign-in now asks for a second factor.",
		},
	})
	ownerRes, _ := ownerResp.Result.(map[string]interface{})
	if ownerRes["isError"] == true || lastBody["needsOwnerReason"] != "OWNER_JUDGMENT" || lastBody["ownerBrief"] != "Sign-in now asks for a second factor." {
		t.Fatalf("NEEDS_OWNER with reason and brief = %+v body=%+v", ownerRes, lastBody)
	}

	// Allowed: policy_gate_amend_plan (Turn 2 self-repair, §3.2) reaches its door with the amendment.
	amendResp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
		"name": policyGateAmendPlanTool,
		"arguments": map[string]interface{}{
			"projectId":   "proj-1",
			"candidateId": "cand-123",
			"reason":      "gofmt ran on whole files; the check must judge changed lines only.",
			"replace": []interface{}{map[string]interface{}{
				"stepId": "step-gofmt",
				"with": map[string]interface{}{
					"kind": "SHELL", "id": "gofmt-changed", "name": "gofmt on changed files",
					"command": "git diff --name-only origin/main -- '*.go' | xargs -r gofmt -l", "why": "Changed lines only",
				},
				"why": "Whole-file gofmt trips on drift already on main.",
			}},
			"add": []interface{}{map[string]interface{}{
				"kind": "SHELL", "id": "vet", "name": "go vet", "command": "go vet ./...", "why": "Extra coverage", "stageIndex": 1,
			}},
		},
	})
	amendRes, _ := amendResp.Result.(map[string]interface{})
	if amendRes["isError"] == true {
		t.Fatalf("policy_gate_amend_plan failed: %+v", amendRes)
	}
	if lastMethod != http.MethodPost || lastPath != "/api/runner/projects/proj-1/landings/cand-123/policy-gate/amend" || lastSession != "sess-policy-gate-1" {
		t.Fatalf("amend plan hit %s %s (session=%q)", lastMethod, lastPath, lastSession)
	}
	if lastBody["reason"] == nil || lastBody["replace"] == nil || lastBody["add"] == nil || lastBody["projectId"] != nil {
		t.Fatalf("amend plan body = %+v, want reason, replace and add without the path ids", lastBody)
	}
	// An amendment that names no step is refused locally.
	before = hits.Load()
	emptyResp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
		"name":      policyGateAmendPlanTool,
		"arguments": map[string]interface{}{"projectId": "proj-1", "candidateId": "cand-123", "reason": "nothing"},
	})
	emptyRes, _ := emptyResp.Result.(map[string]interface{})
	if emptyRes["isError"] != true || hits.Load() != before {
		t.Fatalf("empty amendment = %+v, want a local refusal", emptyRes)
	}
}

// TestPolicyGateVerdictSchemaRequiresReasonAndOffersOwnerBrief holds the verdict and amend schemas to
// docs/landing-agent-first-design.md §3.3, §3.4 and §8.4.
func TestPolicyGateVerdictSchemaRequiresReasonAndOffersOwnerBrief(t *testing.T) {
	obj := func(props map[string]interface{}, required ...string) map[string]interface{} {
		return map[string]interface{}{"type": "object", "properties": props, "required": required}
	}
	var verdict, amend map[string]interface{}
	for _, tool := range landingToolDescriptors(obj) {
		switch tool["name"] {
		case policyGateRecordVerdictTool:
			verdict = tool
		case policyGateAmendPlanTool:
			amend = tool
		}
	}
	if verdict == nil || amend == nil {
		t.Fatalf("landing tools lack %s or %s", policyGateRecordVerdictTool, policyGateAmendPlanTool)
	}
	props := verdict["inputSchema"].(map[string]interface{})["properties"].(map[string]interface{})
	reason := props["needsOwnerReason"].(map[string]interface{})["description"].(string)
	if !strings.Contains(reason, "Required with NEEDS_OWNER") || strings.Contains(reason, "treated as PROMPT_INJECTION") {
		t.Errorf("needsOwnerReason description = %q", reason)
	}
	brief, ok := props["ownerBrief"].(map[string]interface{})
	if !ok || brief["maxLength"] != 600 {
		t.Errorf("ownerBrief schema = %+v, want a string of at most 600", props["ownerBrief"])
	}
	amendProps := amend["inputSchema"].(map[string]interface{})["properties"].(map[string]interface{})
	for _, field := range []string{"reason", "replace", "add"} {
		if amendProps[field] == nil {
			t.Errorf("policy_gate_amend_plan schema lacks %q", field)
		}
	}
	addItem := amendProps["add"].(map[string]interface{})["items"].(map[string]interface{})["properties"].(map[string]interface{})
	if addItem["stageIndex"] == nil || addItem["command"] == nil || addItem["reusedStepId"] != nil {
		t.Errorf("an added step's schema = %+v, want the plan step's fields and stageIndex, and no reuse", addItem)
	}
	encoded, _ := json.Marshal(amend)
	if strings.Contains(string(encoded), "anyOf") {
		t.Errorf("policy_gate_amend_plan schema uses anyOf, which some engines refuse: %s", encoded)
	}
}

// TestLandingToolsSchemasSeparateOwnerBriefFromRequiresOwnerReview ensures Turn 1's requiresOwnerReview
// is documented strictly for fresh-review escalations while routine ASK_OWNER "What changes for you"
// summaries are directed to Turn 2's ownerBrief.
func TestLandingToolsSchemasSeparateOwnerBriefFromRequiresOwnerReview(t *testing.T) {
	obj := func(props map[string]interface{}, required ...string) map[string]interface{} {
		return map[string]interface{}{"type": "object", "properties": props, "required": required}
	}
	var submitPlan, recordVerdict map[string]interface{}
	for _, tool := range landingToolDescriptors(obj) {
		switch tool["name"] {
		case policyGateSubmitPlanTool:
			submitPlan = tool
		case policyGateRecordVerdictTool:
			recordVerdict = tool
		}
	}
	if submitPlan == nil || recordVerdict == nil {
		t.Fatalf("landing tools lack %s or %s", policyGateSubmitPlanTool, policyGateRecordVerdictTool)
	}
	planProps := submitPlan["inputSchema"].(map[string]interface{})["properties"].(map[string]interface{})
	rev := planProps["requiresOwnerReview"].(map[string]interface{})
	revDesc, _ := rev["description"].(string)
	for _, want := range []string{"fresh-review escalation", "durable approval carry-over", "ownerBrief", "ASK_OWNER"} {
		if !strings.Contains(revDesc, want) {
			t.Errorf("requiresOwnerReview description = %q, want substring %q", revDesc, want)
		}
	}

	verdictProps := recordVerdict["inputSchema"].(map[string]interface{})["properties"].(map[string]interface{})
	brief := verdictProps["ownerBrief"].(map[string]interface{})
	briefDesc, _ := brief["description"].(string)
	if brief["maxLength"] != 600 {
		t.Errorf("ownerBrief maxLength = %v, want 600", brief["maxLength"])
	}
	for _, want := range []string{"What changes for you", "ASK_OWNER", "without blocking durable approval carry-over"} {
		if !strings.Contains(briefDesc, want) {
			t.Errorf("ownerBrief description = %q, want substring %q", briefDesc, want)
		}
	}
}

// TestMCPPolicyGateAllowlistGitReadOnlyCredentials verifies read-only git credential isolation
// for POLICY_GATE and LANDING_VERIFIER sessions (agent-first-landing.md §9.2).
func TestMCPPolicyGateAllowlistGitReadOnlyCredentials(t *testing.T) {
	// 1. networkGitReadOnly refuses push/send-pack before spawning git.
	if _, err := networkGitReadOnly(t.TempDir(), 5*time.Second, "push", "origin", "HEAD:main"); !errors.Is(err, errGitPushForbiddenInReadOnlySession) {
		t.Fatalf("networkGitReadOnly(push) = %v, want errGitPushForbiddenInReadOnlySession", err)
	}
	if _, err := networkGitReadOnly(t.TempDir(), 5*time.Second, "-c", "foo=bar", "push", "origin", "main"); !errors.Is(err, errGitPushForbiddenInReadOnlySession) {
		t.Fatalf("networkGitReadOnly(-c ... push) = %v, want errGitPushForbiddenInReadOnlySession", err)
	}

	// 2. askOrbitGitCredentialWith refuses write/PUSH_AS_ME credentials for POLICY_GATE & LANDING_VERIFIER.
	for _, role := range []string{openedByPolicyGate, openedByLandingVerifier} {
		t.Run("credential_refusal_"+role, func(t *testing.T) {
			t.Setenv(envSessionRole, role)
			if _, err := askOrbitGitCredentialWith(RunnerGitCredentialRequest{
				WorkspaceID: "ws-1", Host: "github.com", Path: "org/repo", Purpose: pushAsMePurpose,
			}); !errors.Is(err, errGitPushForbiddenInReadOnlySession) {
				t.Fatalf("role %s PUSH_AS_ME credential = %v, want errGitPushForbiddenInReadOnlySession", role, err)
			}
			if _, err := askOrbitGitCredentialWith(RunnerGitCredentialRequest{
				WorkspaceID: "ws-1", Host: "github.com", Path: "org/repo",
			}); !errors.Is(err, errGitPushForbiddenInReadOnlySession) {
				t.Fatalf("role %s default write credential = %v, want errGitPushForbiddenInReadOnlySession", role, err)
			}
		})
	}

	// 3. readOnlySessionGitEnv allows git log/diff/status while blocking git push.
	origin := t.TempDir()
	mustGit(t, origin, "init", "--bare", "-b", "main")
	work := t.TempDir()
	mustGit(t, work, "clone", origin, ".")
	mustGit(t, work, "config", "user.email", "test@orbit.local")
	mustGit(t, work, "config", "user.name", "Test")
	if err := os.WriteFile(filepath.Join(work, "f.txt"), []byte("one\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, work, "add", ".")
	mustGit(t, work, "commit", "-m", "one")
	mustGit(t, work, "push", "-u", "origin", "main")
	if err := os.WriteFile(filepath.Join(work, "f.txt"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustGit(t, work, "add", ".")
	mustGit(t, work, "commit", "-m", "two")

	env := append(withoutOrbitGitCredential(os.Environ()), readOnlySessionGitEnv()...)
	logCmd := exec.Command("git", "-C", work, "log", "-n", "1", "--oneline")
	logCmd.Env = env
	if out, err := logCmd.CombinedOutput(); err != nil {
		t.Fatalf("git log failed under readOnlySessionGitEnv: %v (%s)", err, string(out))
	}
	pushCmd := exec.Command("git", "-C", work, "push", "origin", "HEAD:main")
	pushCmd.Env = env
	if out, err := pushCmd.CombinedOutput(); err == nil {
		t.Fatalf("git push unexpectedly succeeded under readOnlySessionGitEnv: %s", string(out))
	}

	// 4. sessionContextEnvKey strips ORBIT_SESSION_ROLE so agent env cannot spoof a role.
	if !sessionContextEnvKey(envSessionRole) {
		t.Fatalf("sessionContextEnvKey(%q) = false, want true", envSessionRole)
	}
}

// TestMCPLandingVerifierAllowlistEnforced verifies that LANDING_VERIFIER sessions ONLY list and
// execute file_upload, browser_*, sandbox_*, bg_*, and verifier_report_step_result, and that
// ordinary sessions see coordinator/read tools without internal gate/verifier tools.
func TestMCPLandingVerifierAllowlistEnforced(t *testing.T) {
	var hits atomic.Int32
	var lastMethod, lastPath, lastQuery, lastSession string
	var lastBody map[string]interface{}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		lastMethod = r.Method
		lastPath = r.URL.Path
		lastQuery = r.URL.RawQuery
		lastSession = r.Header.Get("X-Orbit-Session-Id")
		lastBody = nil
		_ = json.NewDecoder(r.Body).Decode(&lastBody)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer api.Close()

	t.Setenv(envSessionRole, openedByLandingVerifier)
	t.Setenv("ORBIT_SESSION_ID", "sess-verifier-1")
	t.Setenv(envMCPOrchestration, "1")
	t.Setenv(envBrowser, "on")
	t.Setenv(envSandbox, "on")
	t.Setenv(envWiki, "on")

	srv := mcpServerFromEnv(NewTransport(api.URL, "runner-token"))
	listed := sortedMCPToolNames(srv.listedToolDescriptors())
	for _, name := range listed {
		allowed := name == "permission_prompt" ||
			name == "file_upload" || name == "file_list" || name == "file_fetch" ||
			name == verifierReportStepResultTool ||
			(strings.HasPrefix(name, "browser_") && name != "browser_request_sign_in") ||
			strings.HasPrefix(name, "sandbox_") ||
			strings.HasPrefix(name, "bg_")
		if !allowed {
			t.Errorf("LANDING_VERIFIER listed disallowed tool %q (all: %v)", name, listed)
		}
	}
	listedSet := map[string]bool{}
	for _, name := range listed {
		listedSet[name] = true
	}
	for _, required := range []string{
		"permission_prompt",
		"file_upload", "file_list", "file_fetch",
		"browser_open", "browser_status", "browser_clear_logins",
		"sandbox_create", "sandbox_stop", "bg_run", "bg_output", "bg_kill", "bg_list",
		verifierReportStepResultTool,
	} {
		if !listedSet[required] {
			t.Errorf("LANDING_VERIFIER missing required tool %q (listed: %v)", required, listed)
		}
	}

	t.Run("non_claude_omits_permission_prompt", func(t *testing.T) {
		t.Setenv(envMCPPermissionPrompt, "0")
		nonClaude := mcpServerFromEnv(NewTransport(api.URL, "runner-token"))
		for _, name := range sortedMCPToolNames(nonClaude.listedToolDescriptors()) {
			if name == "permission_prompt" {
				t.Fatalf("LANDING_VERIFIER (non-Claude) unexpectedly listed permission_prompt")
			}
		}
	})

	// Disallowed tools must be refused locally with ZERO HTTP hits.
	for _, disallowed := range []string{
		"session_send", "task_create", "merge_receipt", "wiki_propose", "wiki_search",
		"browser_request_sign_in",
		"policy_gate_submit_plan", "policy_gate_record_verdict", "policy_gate_amend_plan",
		"delegate", "subagent_send", "landing_submit_candidate", "landing_policy_propose_change", "landing_hold_request", "landing_hold_release",
	} {
		resp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
			"name":      disallowed,
			"arguments": map[string]interface{}{},
		})
		res, _ := resp.Result.(map[string]interface{})
		if res["isError"] != true {
			t.Errorf("LANDING_VERIFIER allowed %q: %+v", disallowed, res)
		}
	}

	// Claude Code permission_prompt bridge in LANDING_VERIFIER: auto-allows read-only built-ins and
	// allowlisted verifier MCP tools without raising an owner card; denies disallowed tools locally.
	for _, autoAllowed := range []string{
		"ToolSearch", "Read", "Grep", "Glob",
		claudeToolName("file_upload"),
		claudeToolName("bg_run"),
		claudeToolName("sandbox_create"),
		claudeToolName("browser_open"),
		claudeToolName(verifierReportStepResultTool),
	} {
		resp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
			"name": "permission_prompt",
			"arguments": map[string]interface{}{
				"tool_name":   autoAllowed,
				"input":       map[string]interface{}{},
				"tool_use_id": "toolu_lv_allow",
			},
		})
		res, _ := resp.Result.(map[string]interface{})
		if text := permissionPromptText(t, res); !strings.Contains(text, `"behavior":"allow"`) {
			t.Errorf("LANDING_VERIFIER permission_prompt(%q) = %s, want allow", autoAllowed, text)
		}
	}
	for _, autoDenied := range []string{
		"AskUserQuestion", "ExitPlanMode",
		claudeToolName("task_create"),
		claudeToolName("wiki_search"),
		claudeToolName(policyGateSubmitPlanTool),
	} {
		resp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
			"name": "permission_prompt",
			"arguments": map[string]interface{}{
				"tool_name":   autoDenied,
				"input":       map[string]interface{}{},
				"tool_use_id": "toolu_lv_deny",
			},
		})
		res, _ := resp.Result.(map[string]interface{})
		if text := permissionPromptText(t, res); !strings.Contains(text, `"behavior":"deny"`) {
			t.Errorf("LANDING_VERIFIER permission_prompt(%q) = %s, want deny", autoDenied, text)
		}
	}
	if hits.Load() != 0 {
		t.Fatalf("disallowed LANDING_VERIFIER calls or permission prompts reached server %d times", hits.Load())
	}

	// Verify agent_tools_report.go ignores permission_prompt in family counts for both landing roles.
	for _, role := range []string{openedByPolicyGate, openedByLandingVerifier} {
		job := &ClaimedSession{OpenedBy: role, BrowserEnabled: true, SandboxEnabled: true}
		tools := []interface{}{claudeToolName("permission_prompt")}
		expectedCount := 0
		for _, op := range operationCatalog().Ops {
			if agentToolsFamilyOf(op) != "" && landingRoleAllowsTool(role, op.Tool) {
				tools = append(tools, claudeToolName(op.Tool))
				expectedCount++
			}
		}
		report := claudeAgentToolsReport(job, map[string]interface{}{
			"mcp_servers": []interface{}{map[string]interface{}{"name": "orbit", "status": "connected"}},
			"tools":       tools,
		})
		if report.MCP.Tools != expectedCount {
			t.Errorf("role %s agentToolsReport MCP.Tools = %d, want %d (permission_prompt must not be counted)", role, report.MCP.Tools, expectedCount)
		}
	}

	// Allowed: verifier_report_step_result.
	verResp := callMCPJSONRPC(srv, "tools/call", map[string]interface{}{
		"name": verifierReportStepResultTool,
		"arguments": map[string]interface{}{
			"projectId":       "proj-1",
			"candidateId":     "cand-9",
			"stepId":          "step-4",
			"result":          "PASS",
			"summary":         "Settings and Start Card rendered cleanly.",
			"evidenceFileIds": []interface{}{"file-1", "file-2"},
		},
	})
	verRes, _ := verResp.Result.(map[string]interface{})
	if verRes["isError"] == true {
		t.Fatalf("verifier_report_step_result failed: %+v", verRes)
	}
	if lastMethod != http.MethodPost || lastPath != "/api/runner/projects/proj-1/landings/cand-9/steps/step-4/verifier-result" || lastSession != "sess-verifier-1" || lastBody["result"] != "PASS" {
		t.Fatalf("verifier report hit %s %s (session=%q, body=%+v)", lastMethod, lastPath, lastSession, lastBody)
	}

	// Ordinary session: sees landing_policy_propose_change, landing_submit_candidate, landing_hold_*, project_landing_get;
	// does NOT see or execute internal POLICY_GATE / LANDING_VERIFIER tools.
	t.Setenv(envSessionRole, "")
	t.Setenv("ORBIT_SESSION_ID", "sess-coordinator-1")
	ordinary := mcpServerFromEnv(NewTransport(api.URL, "runner-token"))
	ordSet := map[string]bool{}
	for _, name := range sortedMCPToolNames(ordinary.listedToolDescriptors()) {
		ordSet[name] = true
	}
	for _, expected := range []string{landingPolicyProposeChangeTool, landingSubmitCandidateTool, landingHoldRequestTool, landingHoldReleaseTool, projectLandingGetTool} {
		if !ordSet[expected] {
			t.Errorf("ordinary session missing %q", expected)
		}
	}
	for _, hidden := range []string{policyGateSubmitPlanTool, policyGateRecordVerdictTool, policyGateAmendPlanTool, verifierReportStepResultTool} {
		if ordSet[hidden] {
			t.Errorf("ordinary session should not list internal tool %q", hidden)
		}
		resp := callMCPJSONRPC(ordinary, "tools/call", map[string]interface{}{
			"name": hidden, "arguments": map[string]interface{}{},
		})
		res, _ := resp.Result.(map[string]interface{})
		if res["isError"] != true {
			t.Errorf("ordinary session was allowed to call internal tool %q", hidden)
		}
	}

	// Verify coordinator/read tools route to expected runner HTTP endpoints.
	for _, tc := range []struct {
		tool       string
		args       map[string]interface{}
		wantMethod string
		wantPath   string
		wantQuery  string
	}{
		{
			tool: landingPolicyProposeChangeTool,
			args: map[string]interface{}{
				"projectId":  "proj-1",
				"policyText": "Run targeted web tests and browser smoke.",
				"reason":     "Tighten UI coverage.",
			},
			wantMethod: http.MethodPost,
			wantPath:   "/api/runner/projects/proj-1/landing-policy/propose-change",
		},
		{
			tool: landingSubmitCandidateTool,
			args: map[string]interface{}{
				"projectId": "proj-1",
				"taskIds":   []interface{}{"task-a", "task-b"},
				"note":      "Milestone 1 batch",
			},
			wantMethod: http.MethodPost,
			wantPath:   "/api/runner/projects/proj-1/landings/candidates",
		},
		{
			tool:       landingHoldRequestTool,
			args:       map[string]interface{}{"projectId": "proj-1", "candidateId": "cand-7"},
			wantMethod: http.MethodPost,
			wantPath:   "/api/runner/projects/proj-1/landings/cand-7/hold/request",
		},
		{
			tool:       landingHoldReleaseTool,
			args:       map[string]interface{}{"holdId": "hold-3"},
			wantMethod: http.MethodPost,
			wantPath:   "/api/runner/landing-holds/hold-3/release",
		},
		{
			tool: projectLandingGetTool,
			// The candidate is a query parameter: the server has no GET under /landings/:candidateId.
			args:       map[string]interface{}{"projectId": "proj-1", "candidateId": "cand-7", "state": "LANDED"},
			wantMethod: http.MethodGet,
			wantPath:   "/api/runner/projects/proj-1/landings",
			wantQuery:  "candidateId=cand-7&state=LANDED",
		},
	} {
		resp := callMCPJSONRPC(ordinary, "tools/call", map[string]interface{}{"name": tc.tool, "arguments": tc.args})
		res, _ := resp.Result.(map[string]interface{})
		if res["isError"] == true {
			t.Fatalf("%s failed: %+v", tc.tool, res)
		}
		if lastMethod != tc.wantMethod || lastPath != tc.wantPath || lastQuery != tc.wantQuery {
			t.Fatalf("%s hit %s %s?%s, want %s %s?%s", tc.tool, lastMethod, lastPath, lastQuery, tc.wantMethod, tc.wantPath, tc.wantQuery)
		}
	}
}

// TestMCPPolicyGateSubmitPlanStepSchemaMatchesServerValidator holds the declared
// stages[].steps[] schema of policy_gate_submit_plan to the server's Turn 1 validator
// (validateShellStep / validateAgentStep in src/apiserver/src/projects/policy-gate.ts): every
// field the validator reads is declared, nothing else is, and the enums are the server's.
func TestMCPPolicyGateSubmitPlanStepSchemaMatchesServerValidator(t *testing.T) {
	obj := func(props map[string]interface{}, required ...string) map[string]interface{} {
		return map[string]interface{}{"type": "object", "properties": props, "required": required}
	}
	var plan map[string]interface{}
	for _, d := range landingToolDescriptors(obj) {
		if d["name"] == policyGateSubmitPlanTool {
			plan = d
		}
	}
	if plan == nil {
		t.Fatal("policy_gate_submit_plan descriptor missing")
	}
	stages := plan["inputSchema"].(map[string]interface{})["properties"].(map[string]interface{})["stages"].(map[string]interface{})
	steps := stages["items"].(map[string]interface{})["properties"].(map[string]interface{})["steps"].(map[string]interface{})
	item := steps["items"].(map[string]interface{})
	props, _ := item["properties"].(map[string]interface{})
	if item["type"] != "object" || len(props) == 0 {
		t.Fatalf("steps[] items must be a typed object, got %+v", item)
	}
	declared := map[string]bool{}
	for name := range props {
		declared[name] = true
	}

	src, err := os.ReadFile(filepath.Join("..", "apiserver", "src", "projects", "policy-gate.ts"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(src)
	start := strings.Index(text, "function validateShellStep(")
	end := strings.Index(text, "export function validateSubmittedInspectionPlan(")
	if start < 0 || end < start {
		t.Fatalf("validator functions not found in policy-gate.ts (start=%d end=%d)", start, end)
	}
	read := map[string]bool{"kind": true} // kind is checked by the caller before dispatching on it
	for _, m := range regexp.MustCompile(`raw\.([A-Za-z]+)`).FindAllStringSubmatch(text[start:end], -1) {
		read[m[1]] = true
	}
	for name := range read {
		if !declared[name] {
			t.Errorf("server validator reads %q but the MCP step schema does not declare it", name)
		}
	}
	for name := range declared {
		if !read[name] {
			t.Errorf("MCP step schema declares %q but the server validator never reads it", name)
		}
	}

	required := strings.Join(item["required"].([]string), ",")
	if required != "kind,id,name,why" {
		t.Errorf("required = %q, want the fields every kind needs: kind,id,name,why", required)
	}
	kinds := strings.Join(props["kind"].(map[string]interface{})["enum"].([]string), ",")
	if kinds != "SHELL,AGENT_CHECK" {
		t.Errorf("kind enum = %q", kinds)
	}

	// sandbox's own fields are validateShellStepSandbox's (§6.4.1): the schema is closed, so one it leaves out is
	// refused here before the server ever sees it, as `tree` was in 0.2.2-beta.12.
	sandbox := props["sandbox"].(map[string]interface{})
	sbProps := sandbox["properties"].(map[string]interface{})
	sbDeclared := make([]string, 0, len(sbProps))
	for name := range sbProps {
		sbDeclared = append(sbDeclared, name)
	}
	sort.Strings(sbDeclared)
	sbStart := strings.Index(text, "export function validateShellStepSandbox(")
	sbEnd := strings.Index(text, "export function sameShellStepPlacement(")
	if sbStart < 0 || sbEnd < sbStart {
		t.Fatal("validateShellStepSandbox not found in policy-gate.ts")
	}
	sbRead := map[string]bool{}
	for _, m := range regexp.MustCompile(`obj\.([A-Za-z]+)`).FindAllStringSubmatch(text[sbStart:sbEnd], -1) {
		sbRead[m[1]] = true
	}
	sbReadNames := make([]string, 0, len(sbRead))
	for name := range sbRead {
		sbReadNames = append(sbReadNames, name)
	}
	sort.Strings(sbReadNames)
	if strings.Join(sbDeclared, ",") != strings.Join(sbReadNames, ",") {
		t.Errorf("sandbox schema declares %v, validateShellStepSandbox reads %v", sbDeclared, sbReadNames)
	}
	if trees := strings.Join(sbProps["tree"].(map[string]interface{})["enum"].([]string), ","); trees != "copy,mount" {
		t.Errorf("sandbox.tree enum = %q, want copy,mount (SHELL_STEP_SANDBOX_TREES)", trees)
	}

	enums, err := os.ReadFile(filepath.Join("..", "shared", "src", "enums.ts"))
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`AGENT_INSPECTION_STEP_MODES = \[([^\]]*)\]`).FindStringSubmatch(string(enums))
	if m == nil {
		t.Fatal("AGENT_INSPECTION_STEP_MODES not found in enums.ts")
	}
	serverModes := strings.ReplaceAll(strings.ReplaceAll(m[1], "'", ""), " ", "")
	modes := strings.Join(props["mode"].(map[string]interface{})["enum"].([]string), ",")
	if modes != serverModes {
		t.Errorf("mode enum = %q, server AGENT_INSPECTION_STEP_MODES = %q", modes, serverModes)
	}
}

func expectedPolicyGateMCPToolNames(includePermissionPrompt bool) []string {
	names := make([]string, 0, len(policyGateAllowedMCPTools)+1)
	for name := range policyGateAllowedMCPTools {
		names = append(names, name)
	}
	if includePermissionPrompt {
		names = append(names, "permission_prompt")
	}
	sort.Strings(names)
	return names
}

// TestMCPPolicyGateAllowlistMatchesServerGuard keeps policyGateAllowedMCPTools in runner-go
// strictly aligned with POLICY_GATE_MCP_TOOLS in src/apiserver/src/runner-api/landing-mcp-allowlist.guard.ts.
func TestMCPPolicyGateAllowlistMatchesServerGuard(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "apiserver", "src", "runner-api", "landing-mcp-allowlist.guard.ts"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(src)
	start := strings.Index(text, "const POLICY_GATE_MCP_TOOLS")
	if start < 0 {
		t.Fatal("POLICY_GATE_MCP_TOOLS not found in landing-mcp-allowlist.guard.ts")
	}
	end := strings.Index(text[start:], "]);")
	if end < 0 {
		t.Fatal("end of POLICY_GATE_MCP_TOOLS not found in landing-mcp-allowlist.guard.ts")
	}
	serverSet := map[string]bool{}
	for _, m := range regexp.MustCompile(`'([a-z0-9_]+)'`).FindAllStringSubmatch(text[start:start+end], -1) {
		serverSet[m[1]] = true
	}
	if len(serverSet) == 0 {
		t.Fatal("parsed zero tools from POLICY_GATE_MCP_TOOLS")
	}
	for name := range serverSet {
		if !policyGateAllowedMCPTools[name] {
			t.Errorf("server POLICY_GATE_MCP_TOOLS allows %q but runner policyGateAllowedMCPTools omits it", name)
		}
	}
	for name := range policyGateAllowedMCPTools {
		if !serverSet[name] {
			t.Errorf("runner policyGateAllowedMCPTools allows %q but server POLICY_GATE_MCP_TOOLS omits it", name)
		}
	}
}
