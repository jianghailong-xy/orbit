package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// project_request_start: a project's coordinator asks the account owner to start the project, and
// the server checks the plan first. What is tested here is the runner's half — the tool is offered,
// the request is sent as the calling session with the settings as given, a refusal comes back as a
// list a model can act on line by line, and the CLI twin sends the same request.

// startRequestNotReadyBody is a refusal as the server words it, every finding at once.
const startRequestNotReadyBody = `{
  "code": "START_REQUEST_NOT_READY",
  "message": "this plan is not ready to start: 2 checks refused it, and nothing was filed",
  "written": 0,
  "findings": [
    {"severity": "REFUSE", "code": "START_CRITERION_UNSERVED",
     "message": "no task serves criterion 2, so nothing would ever satisfy it",
     "requiredAction": "File a task for it, or point one at it: criterionKey 50RtdT7hcp2b0PzhjbSRYR on task_create or task_update.",
     "criterion": {"key": "50RtdT7hcp2b0PzhjbSRYR", "ordinal": 2, "text": "a plan that is not ready is refused"},
     "tasks": []},
    {"severity": "REFUSE", "code": "START_TASK_HAS_NO_RUNNER",
     "message": "1 task is not assigned to an enabled workspace bound to a runner, so nothing would start them",
     "requiredAction": "Assign each one to a workspace on a runner (task_update assigneeId), then ask again.",
     "criterion": null,
     "tasks": [{"taskId": "34X0Dq5lZ1bVEtGtglygk", "title": "B · the web card"}]},
    {"severity": "WARN", "code": "START_TASKS_START_BY_HAND",
     "message": "1 task is set to start by hand (autoRunWhenReady=false): they wait for the coordinator even after the project starts",
     "requiredAction": "Set autoRunWhenReady on the ones Orbit should start by itself, or start them with task_start once the project has started.",
     "criterion": null,
     "tasks": [{"taskId": "34X0DqI36auFRW9PTr9Rj", "title": "C · the native card"}]}
  ]
}`

// startRequestFiledBody is a filed request, with the one warning it carries.
const startRequestFiledBody = `{
  "itemId": "34XstartReq0000000001",
  "state": "OPEN",
  "alreadyOpen": false,
  "superseded": null,
  "settings": {"line": "PROJECT_BRANCH", "automatic": true, "maxConcurrentTasks": 3, "mergeCheckCommand": null},
  "why": "B and C both build on A",
  "criteriaDigest": "c2b4e16c4b59",
  "planDigest": "9f1c",
  "repository": "https://example.invalid/orbit",
  "warnings": [
    {"severity": "WARN", "code": "START_NO_MERGE_CHECK",
     "message": "Tasks land on a project branch with no merge check: the branch would merge into main with nothing run on the combined tree",
     "requiredAction": "Suggest a mergeCheckCommand — the command that proves the combined tree works.",
     "criterion": null, "tasks": []}
  ]
}`

// startRequestServer answers the start-request route with status and body, and records what it was
// sent. Any other path is a failure: the tool has exactly one door.
func startRequestServer(t *testing.T, status int, answer string) (*httptest.Server, *[]startRequestSeen) {
	t.Helper()
	seen := &[]startRequestSeen{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]interface{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		*seen = append(*seen, startRequestSeen{
			method:  r.Method,
			path:    r.URL.Path,
			session: r.Header.Get("X-Orbit-Session-Id"),
			body:    body,
		})
		if r.URL.Path != "/api/runner/projects/proj-1/start-requests" {
			t.Errorf("project_request_start reached %s %s", r.Method, r.URL.Path)
		}
		w.Header().Set("content-type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(answer))
	}))
	t.Cleanup(srv.Close)
	return srv, seen
}

type startRequestSeen struct {
	method, path, session string
	body                  map[string]interface{}
}

func toolText(t *testing.T, res map[string]interface{}) string {
	t.Helper()
	content, _ := res["content"].([]map[string]interface{})
	if len(content) == 0 {
		t.Fatalf("tool result has no content: %#v", res)
	}
	text, _ := content[0]["text"].(string)
	return text
}

// Offered to every session, like ask_owner: it starts nothing, so it rides no orchestration gate —
// and the description has to say when to call it and what happens, because a coordinator that
// learns either by trying has already told the owner something untrue.
func TestProjectRequestStartIsABaseToolThatSaysWhenToCallIt(t *testing.T) {
	for _, tools := range [][]map[string]interface{}{toolDescriptors(false, false), toolDescriptors(true, true)} {
		if !hasMCPTool(tools, "project_request_start") {
			t.Fatal("project_request_start is missing from the tools")
		}
	}
	tools := toolDescriptors(false, false)
	props := mcpToolProps(tools, "project_request_start")
	for _, want := range []string{
		"projectId", "line", "projectBranchName", "upstreamRef", "maxConcurrentTasks",
		"mergeCheckCommand", "mergeCheckTimeoutSeconds", "why",
	} {
		if _, ok := props[want]; !ok {
			t.Fatalf("project_request_start does not take %q: %#v", want, props)
		}
	}
	// Every project is Automatic: the retired switch is no property of the request.
	if _, ok := props["automatic"]; ok {
		t.Fatalf("project_request_start still offers the retired automatic property: %#v", props["automatic"])
	}
	for _, tool := range tools {
		if tool["name"] != "project_request_start" {
			continue
		}
		schema, _ := tool["inputSchema"].(map[string]interface{})
		required, _ := schema["required"].([]string)
		if strings.Join(required, ",") != "projectId,maxConcurrentTasks,why" {
			t.Fatalf("project_request_start requires %v", required)
		}
	}
	description := mcpToolDescription(tools, "project_request_start")
	for _, want := range []string{
		// When: after the plan is written and every criterion is served.
		"once the plan is written",
		"EVERY acceptance criterion served by at least one task",
		// What a refusal is: every reason, and nothing filed.
		"every reason listed at once",
		"nothing is filed",
		// What success is: immediate, with the id and the warnings.
		"returns AT ONCE",
		"itemId and any warnings",
		// Why it matters: task_start is refused until the start.
		"task_start is refused",
	} {
		if !strings.Contains(description, want) {
			t.Fatalf("project_request_start's description does not say %q: %q", want, description)
		}
	}
}

func TestProjectRequestStartPostsTheSettingsAsTheCallingSession(t *testing.T) {
	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}

	res := mcp.callTool("project_request_start", map[string]interface{}{
		"projectId":          "proj-1",
		"line":               "PROJECT_BRANCH",
		"projectBranchName":  "refs/heads/project/next",
		"maxConcurrentTasks": float64(3),
		"mergeCheckCommand":  " npm test ",
		"why":                " B and C both build on A ",
	})
	if res["isError"] == true {
		t.Fatalf("project_request_start returned an error: %s", toolText(t, res))
	}
	if len(*seen) != 1 {
		t.Fatalf("project_request_start made %d requests", len(*seen))
	}
	sent := (*seen)[0]
	if sent.method != http.MethodPost {
		t.Fatalf("project_request_start used %s", sent.method)
	}
	// The acting session IS the authority the server checks.
	if sent.session != "343dlzsYWKo5z8l2M8tsB" {
		t.Fatalf("project_request_start session header = %q", sent.session)
	}
	want := map[string]interface{}{
		"line":               "PROJECT_BRANCH",
		"projectBranchName":  "refs/heads/project/next",
		"maxConcurrentTasks": float64(3),
		"mergeCheckCommand":  "npm test",
		"why":                "B and C both build on A",
	}
	for key, value := range want {
		if sent.body[key] != value {
			t.Fatalf("project_request_start sent %s = %#v, want %#v (body %#v)", key, sent.body[key], value, sent.body)
		}
	}
	if len(sent.body) != len(want) {
		t.Fatalf("project_request_start sent fields it was not given: %#v", sent.body)
	}

	text := toolText(t, res)
	for _, want := range []string{
		"34XstartReq0000000001", // the request, by the id the start door takes
		"nothing is waiting on this call",
		"task_start is refused",
		"START_NO_MERGE_CHECK", // the warning, which is the coordinator's and not on the owner's card
		"do: Suggest a mergeCheckCommand",
		"the owner's card does not show them",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("project_request_start's result does not say %q:\n%s", want, text)
		}
	}
}

// A merge check left out suggests none, and a blank one is the same: neither is sent.
func TestProjectRequestStartLeavesOutWhatWasNotSuggested(t *testing.T) {
	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	res := mcp.callTool("project_request_start", map[string]interface{}{
		"projectId":          "proj-1",
		"line":               "MAIN",
		"maxConcurrentTasks": "2",
		"mergeCheckCommand":  "   ",
		"why":                "one urgent fix",
	})
	if res["isError"] == true {
		t.Fatalf("project_request_start returned an error: %s", toolText(t, res))
	}
	body := (*seen)[0].body
	if _, sent := body["mergeCheckCommand"]; sent {
		t.Fatalf("a blank merge check was sent: %#v", body)
	}
	if _, sent := body["projectBranchName"]; sent {
		t.Fatalf("a branch nobody named was sent: %#v", body)
	}
	if body["maxConcurrentTasks"] != float64(2) || body["line"] != "MAIN" {
		t.Fatalf("project_request_start sent %#v", body)
	}
}

// The retired switch is never sent: every project is Automatic, so the request carries no
// `automatic` whether the caller left it out or sent an old-shaped true.
func TestProjectRequestStartNeverSendsAutomatic(t *testing.T) {
	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	for name, args := range map[string]map[string]interface{}{
		"left out": {
			"projectId": "proj-1", "line": "PROJECT_BRANCH",
			"maxConcurrentTasks": float64(3), "why": "B and C both build on A",
		},
		"an old-shaped true": {
			"projectId": "proj-1", "line": "PROJECT_BRANCH", "automatic": true,
			"maxConcurrentTasks": float64(3), "why": "B and C both build on A",
		},
	} {
		res := mcp.callTool("project_request_start", args)
		if res["isError"] == true {
			t.Fatalf("%s: project_request_start returned an error: %s", name, toolText(t, res))
		}
		if got, sent := (*seen)[len(*seen)-1].body["automatic"]; sent {
			t.Fatalf("%s: project_request_start sent automatic = %#v", name, got)
		}
	}
}

// An old-shaped `automatic: false` is refused before the round trip with the server's own 409
// PROJECT_ALWAYS_AUTOMATIC sentence (apiserver PROJECT_ALWAYS_AUTOMATIC_REQUEST_MESSAGE).
func TestProjectRequestStartRefusesAnAutomaticOffWithTheServersSentence(t *testing.T) {
	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	res := mcp.callTool("project_request_start", map[string]interface{}{
		"projectId": "proj-1", "line": "PROJECT_BRANCH", "automatic": false,
		"maxConcurrentTasks": float64(3), "why": "B and C both build on A",
	})
	if res["isError"] != true {
		t.Fatalf("an automatic off reads as filed: %#v", res)
	}
	text := toolText(t, res)
	for _, want := range []string{
		"Every project is Automatic now: its coordinator decides when tasks are done, handles " +
			"failed checks and merges a project branch into main.",
		"Leave `automatic` out and send the request again: nothing was filed.",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("the refusal does not say %q:\n%s", want, text)
		}
	}
	if len(*seen) != 0 {
		t.Fatalf("an automatic off reached the server: %#v", *seen)
	}
}

// The main branch is a suggestion with either line, sent as given; left out or blank, nothing is
// sent and the project keeps the main branch it stands on.
func TestProjectRequestStartSendsASuggestedMainBranchAsGiven(t *testing.T) {
	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	request := func(line string, upstream interface{}) map[string]interface{} {
		t.Helper()
		args := map[string]interface{}{
			"projectId": "proj-1", "line": line, "maxConcurrentTasks": float64(3), "why": "ready",
		}
		if upstream != nil {
			args["upstreamRef"] = upstream
		}
		if res := mcp.callTool("project_request_start", args); res["isError"] == true {
			t.Fatalf("project_request_start returned an error: %s", toolText(t, res))
		}
		return (*seen)[len(*seen)-1].body
	}

	if got := request("PROJECT_BRANCH", "refs/heads/release/2026")["upstreamRef"]; got != "refs/heads/release/2026" {
		t.Fatalf("project_request_start sent upstreamRef = %#v, want refs/heads/release/2026", got)
	}
	if got := request("MAIN", "refs/heads/master")["upstreamRef"]; got != "refs/heads/master" {
		t.Fatalf("project_request_start on MAIN sent upstreamRef = %#v, want refs/heads/master", got)
	}
	for name, upstream := range map[string]interface{}{"left out": nil, "blank": "   "} {
		body := request("PROJECT_BRANCH", upstream)
		if _, sent := body["upstreamRef"]; sent {
			t.Fatalf("a main branch %s was sent: %#v", name, body)
		}
	}
}

func TestProjectRequestStartCLISendsASuggestedMainBranchAsGiven(t *testing.T) {
	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv("ORBIT_SERVICE_TOKEN", "")

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{
		"request-start", "proj-1", "--line", "PROJECT_BRANCH", "--max-concurrent-tasks", "3",
		"--upstream-ref", "refs/heads/master", "--why", "ready",
	}, strings.NewReader(""), &out); err != nil {
		t.Fatal(err)
	}
	if got := (*seen)[0].body["upstreamRef"]; got != "refs/heads/master" {
		t.Fatalf("--upstream-ref sent upstreamRef = %#v, want refs/heads/master (body %#v)", got, (*seen)[0].body)
	}
	if err := cmdProjectCLI([]string{
		"request-start", "proj-1", "--line", "PROJECT_BRANCH", "--max-concurrent-tasks", "3", "--why", "ready",
	}, strings.NewReader(""), &out); err != nil {
		t.Fatal(err)
	}
	if _, sent := (*seen)[1].body["upstreamRef"]; sent {
		t.Fatalf("request-start with no --upstream-ref sent a main branch: %#v", (*seen)[1].body)
	}
}

// The coordinator suggests a main branch only for a repository the owner has not chosen one for, and
// reads it from the repository rather than guessing: the tool, the CLI help and the capabilities
// listing each say when to leave it out, how to read it, and that the owner's press decides.
func TestProjectRequestStartSaysWhenToSuggestAMainBranch(t *testing.T) {
	props := mcpToolProps(toolDescriptors(false, false), "project_request_start")
	upstream, _ := props["upstreamRef"].(map[string]interface{})
	description, _ := upstream["description"].(string)
	var arguments string
	for _, spec := range projectCLICapabilities {
		if spec.Tool == "project_request_start" {
			for _, argument := range spec.Arguments {
				if strings.HasPrefix(argument, "--upstream-ref ") {
					arguments = argument
				}
			}
		}
	}
	help := projectActionHelp["request-start"]
	says := func(where, text string, wants ...string) {
		t.Helper()
		// The help wraps its lines; a phrase is the same phrase across a line break.
		flat := strings.ToLower(strings.Join(strings.Fields(text), " "))
		for _, want := range wants {
			if !strings.Contains(flat, strings.ToLower(want)) {
				t.Errorf("%s does not say %q: %q", where, want, text)
			}
		}
	}
	everywhere := []string{
		"main branch",
		// Not when the owner has already chosen one for this repository.
		"integration.lastMainBranch",
		"leave it out",
		// Otherwise read from the repository, and sent as a full ref.
		"git symbolic-ref --short refs/remotes/origin/HEAD",
		"refs/heads/<name>",
	}
	whatItIs := []string{
		"tasks start from",
		"merged into",
		"origin/master becomes refs/heads/master",
		"only a suggestion",
		"last choice for this repository ahead of it",
		"nothing is written until they press Start",
	}
	for where, text := range map[string]string{
		"the upstreamRef parameter":            description,
		"`orbit project request-start --help`": help,
		"the capabilities argument":            arguments,
	} {
		says(where, text, everywhere...)
	}
	says("the upstreamRef parameter", description, whatItIs...)
	says("`orbit project request-start --help`", help, append(whatItIs, "--upstream-ref REF")...)
}

// Every reason the server gave, one per line with what to do — the whole point of returning them at
// once is that the caller fixes the plan in one pass.
func TestProjectRequestStartListsEveryReasonTheServerGave(t *testing.T) {
	srv, _ := startRequestServer(t, http.StatusConflict, startRequestNotReadyBody)
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	res := mcp.callTool("project_request_start", map[string]interface{}{
		"projectId": "proj-1", "line": "PROJECT_BRANCH", "automatic": true,
		"maxConcurrentTasks": float64(3), "why": "ready",
	})
	if res["isError"] != true {
		t.Fatalf("a refused request reads as filed: %#v", res)
	}
	text := toolText(t, res)
	for _, want := range []string{
		"not ready to start, and nothing was filed",
		"- START_CRITERION_UNSERVED: no task serves criterion 2",
		"criterion 2 (50RtdT7hcp2b0PzhjbSRYR): a plan that is not ready is refused",
		"do: File a task for it, or point one at it: criterionKey 50RtdT7hcp2b0PzhjbSRYR",
		"- START_TASK_HAS_NO_RUNNER:",
		"task 34X0Dq5lZ1bVEtGtglygk: B · the web card",
		"do: Assign each one to a workspace on a runner",
		"- START_TASKS_START_BY_HAND:",
		"task 34X0DqI36auFRW9PTr9Rj: C · the native card",
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("the refusal does not say %q:\n%s", want, text)
		}
	}
	// The refusals come first, and the warning is said to be one.
	if strings.Index(text, "START_TASKS_START_BY_HAND") < strings.Index(text, "START_TASK_HAS_NO_RUNNER") {
		t.Fatalf("a warning is listed among the refusals:\n%s", text)
	}
	if !strings.Contains(text, "would not refuse it") {
		t.Fatalf("the warnings are not told apart from the refusals:\n%s", text)
	}
}

// Any other refusal — the wrong session, a started project — travels as the server raised it.
func TestProjectRequestStartPassesOtherRefusalsThrough(t *testing.T) {
	srv, _ := startRequestServer(t, http.StatusForbidden,
		`{"code":"START_REQUEST_COORDINATOR_ONLY","message":"only the conversation coordinating this project may ask its owner to start it."}`)
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "not-the-coordinator"}
	res := mcp.callTool("project_request_start", map[string]interface{}{
		"projectId": "proj-1", "line": "MAIN",
		"maxConcurrentTasks": float64(1), "why": "ready",
	})
	if res["isError"] != true {
		t.Fatalf("a refused request reads as filed: %#v", res)
	}
	if text := toolText(t, res); !strings.Contains(text, "START_REQUEST_COORDINATOR_ONLY") {
		t.Fatalf("the refusal's code is lost:\n%s", text)
	}
}

// A shape the server would only refuse is refused before the round trip.
func TestProjectRequestStartRefusesABadShapeBeforeARoundTrip(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("a malformed request reached the server: %s %s", r.Method, r.URL.Path)
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	valid := func() map[string]interface{} {
		return map[string]interface{}{
			"projectId": "proj-1", "line": "PROJECT_BRANCH",
			"maxConcurrentTasks": float64(3), "why": "ready",
		}
	}
	for name, mutate := range map[string]func(map[string]interface{}){
		"no project":               func(a map[string]interface{}) { delete(a, "projectId") },
		"an unknown line":          func(a map[string]interface{}) { a["line"] = "SOMEWHERE" },
		"automatic as a string":    func(a map[string]interface{}) { a["automatic"] = "yes" },
		"no concurrency":           func(a map[string]interface{}) { delete(a, "maxConcurrentTasks") },
		"zero concurrency":         func(a map[string]interface{}) { a["maxConcurrentTasks"] = float64(0) },
		"too much concurrency":     func(a map[string]interface{}) { a["maxConcurrentTasks"] = float64(101) },
		"no reason":                func(a map[string]interface{}) { delete(a, "why") },
		"a blank reason":           func(a map[string]interface{}) { a["why"] = "   " },
		"a branch for a main line": func(a map[string]interface{}) { a["line"] = "MAIN"; a["projectBranchName"] = "refs/heads/x" },
		"zero budget":              func(a map[string]interface{}) { a["mergeCheckTimeoutSeconds"] = float64(0) },
		"a negative budget":        func(a map[string]interface{}) { a["mergeCheckTimeoutSeconds"] = float64(-60) },
		"half a second":            func(a map[string]interface{}) { a["mergeCheckTimeoutSeconds"] = float64(1.5) },
		"a budget in words":        func(a map[string]interface{}) { a["mergeCheckTimeoutSeconds"] = "an hour" },
	} {
		args := valid()
		mutate(args)
		if res := mcp.callTool("project_request_start", args); res["isError"] != true {
			t.Fatalf("%s was accepted: %#v", name, args)
		}
	}
}

// The check's budget is a suggestion like the command, under the same name on both doors: whatever
// the session suggests — 90 seconds, or nothing at all — comes out of the tool and out of the CLI as
// the same request body, field for field.
func TestProjectRequestStartSendsASuggestedMergeCheckBudget(t *testing.T) {
	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv("ORBIT_SERVICE_TOKEN", "")

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1"}
	mcpBody := func(seconds interface{}) map[string]interface{} {
		t.Helper()
		args := map[string]interface{}{
			"projectId": "proj-1", "line": "PROJECT_BRANCH", "maxConcurrentTasks": float64(3),
			"mergeCheckCommand": "npm test", "why": "ready",
		}
		if seconds != nil {
			args["mergeCheckTimeoutSeconds"] = seconds
		}
		if res := mcp.callTool("project_request_start", args); res["isError"] == true {
			t.Fatalf("project_request_start returned an error: %s", toolText(t, res))
		}
		return (*seen)[len(*seen)-1].body
	}
	if got := mcpBody(float64(90))["mergeCheckTimeoutSeconds"]; got != float64(90) {
		t.Fatalf("project_request_start sent mergeCheckTimeoutSeconds = %#v, want 90", got)
	}
	// A model that sends the number quoted means what the flag means.
	if got := mcpBody("90")["mergeCheckTimeoutSeconds"]; got != float64(90) {
		t.Fatalf("a quoted budget went out as %#v, want 90", got)
	}
	if _, sent := mcpBody(nil)["mergeCheckTimeoutSeconds"]; sent {
		t.Fatal("a budget nobody suggested was sent")
	}

	var out bytes.Buffer
	cliBody := func(extra ...string) map[string]interface{} {
		t.Helper()
		argv := append([]string{
			"request-start", "proj-1", "--line", "PROJECT_BRANCH", "--max-concurrent-tasks", "3",
			"--merge-check-command", "npm test", "--why", "ready",
		}, extra...)
		if err := cmdProjectCLI(argv, strings.NewReader(""), &out); err != nil {
			t.Fatal(err)
		}
		return (*seen)[len(*seen)-1].body
	}
	sameBody := func(name string, want, got map[string]interface{}) {
		t.Helper()
		wantJSON, _ := json.Marshal(want)
		gotJSON, _ := json.Marshal(got)
		if string(wantJSON) != string(gotJSON) {
			t.Fatalf("%s: the CLI and the tool sent different requests:\n tool %s\n  cli %s",
				name, wantJSON, gotJSON)
		}
	}
	named := cliBody("--merge-check-timeout-seconds", "90")
	if named["mergeCheckTimeoutSeconds"] != float64(90) {
		t.Fatalf("--merge-check-timeout-seconds 90 sent %#v", named)
	}
	sameBody("a suggested budget", mcpBody(float64(90)), named)
	sameBody("no suggested budget", mcpBody(nil), cliBody())

	// A budget the door would only refuse costs no round trip, whichever door typed it: the flag
	// parser rejects what is not a number, and the body builder the numbers the door will not take.
	for _, flag := range []string{"0", "-30", "an hour"} {
		err := cmdProjectCLI([]string{
			"request-start", "proj-1", "--line", "PROJECT_BRANCH", "--max-concurrent-tasks", "3",
			"--why", "ready", "--merge-check-timeout-seconds", flag,
		}, strings.NewReader(""), &out)
		refusal := strings.ToLower(strings.ReplaceAll(fmt.Sprint(err), "-", ""))
		if err == nil || !strings.Contains(refusal, "mergechecktimeoutseconds") {
			t.Fatalf("--merge-check-timeout-seconds %s: %v", flag, err)
		}
	}
}

// Both doors say what the budget is and when to leave it out, the way the merge check's command does.
func TestProjectRequestStartSaysWhatTheMergeCheckBudgetIs(t *testing.T) {
	props := mcpToolProps(toolDescriptors(false, false), "project_request_start")
	budget, _ := props["mergeCheckTimeoutSeconds"].(map[string]interface{})
	description, _ := budget["description"].(string)
	var arguments string
	for _, spec := range projectCLICapabilities {
		if spec.Tool == "project_request_start" {
			for _, argument := range spec.Arguments {
				if strings.HasPrefix(argument, "--merge-check-timeout-seconds ") {
					arguments = argument
				}
			}
		}
	}
	help := projectActionHelp["request-start"]
	for where, text := range map[string]string{
		"the mergeCheckTimeoutSeconds parameter": description,
		"`orbit project request-start --help`":   help,
		"the capabilities argument":              arguments,
	} {
		flat := strings.ToLower(strings.Join(strings.Fields(text), " "))
		for _, want := range []string{"budget", "seconds", "one-hour default"} {
			if !strings.Contains(flat, want) {
				t.Errorf("%s does not say %q: %q", where, want, text)
			}
		}
	}
	for where, text := range map[string]string{
		"`orbit project request-start --help`": help,
		"the capabilities argument":            arguments,
	} {
		if !strings.Contains(text, "--merge-check-timeout-seconds") {
			t.Errorf("%s does not name the flag: %q", where, text)
		}
	}
}

// The CLI twin sends the same request as the session it runs in, and renders a refusal the same way.
func TestProjectRequestStartCLISendsTheSameRequest(t *testing.T) {
	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv("ORBIT_SERVICE_TOKEN", "")

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{
		"request-start", "proj-1", "--line", "PROJECT_BRANCH",
		"--max-concurrent-tasks", "3", "--merge-check-command", "npm test",
		"--landing-check-command", "npm run landing", "--landing-check-timeout-seconds", "120",
		"--why", "B and C both build on A", "--json",
	}, strings.NewReader(""), &out); err != nil {
		t.Fatal(err)
	}
	if len(*seen) != 1 || (*seen)[0].session != "sess-1" {
		t.Fatalf("request-start sent %#v", *seen)
	}
	body := (*seen)[0].body
	if body["line"] != "PROJECT_BRANCH" ||
		body["maxConcurrentTasks"] != float64(3) || body["mergeCheckCommand"] != "npm test" ||
		body["landingCheckCommand"] != "npm run landing" || body["landingCheckTimeoutSeconds"] != float64(120) ||
		body["why"] != "B and C both build on A" {
		t.Fatalf("request-start sent %#v", body)
	}
	if _, sent := body["automatic"]; sent {
		t.Fatalf("request-start sent the retired automatic: %#v", body)
	}
	if _, sent := body["projectBranchName"]; sent {
		t.Fatalf("request-start sent a branch nobody named: %#v", body)
	}
	if !strings.Contains(out.String(), "34XstartReq0000000001") {
		t.Fatalf("request-start printed %q", out.String())
	}

	// The retired --automatic flag is gone too: an old-shaped command line fails on it.
	out.Reset()
	if err := cmdProjectCLI([]string{
		"request-start", "proj-1", "--line", "MAIN", "--automatic=false",
		"--max-concurrent-tasks", "1", "--why", "one fix",
	}, strings.NewReader(""), &out); err == nil {
		t.Fatal("--automatic=false was accepted")
	}
	if len(*seen) != 1 {
		t.Fatalf("an old-shaped command line reached the server: %#v", *seen)
	}
}

func TestProjectRequestStartCLIRendersEveryReason(t *testing.T) {
	srv, _ := startRequestServer(t, http.StatusConflict, startRequestNotReadyBody)
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv("ORBIT_SERVICE_TOKEN", "")

	var out bytes.Buffer
	err := cmdProjectCLI([]string{
		"request-start", "proj-1", "--line", "PROJECT_BRANCH",
		"--max-concurrent-tasks", "3", "--why", "ready",
	}, strings.NewReader(""), &out)
	if err == nil {
		t.Fatal("a refused request exited cleanly")
	}
	for _, want := range []string{"START_CRITERION_UNSERVED", "START_TASK_HAS_NO_RUNNER", "do: "} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("the refusal does not say %q:\n%v", want, err)
		}
	}
}

// A terminal outside a session has no conversation to ask as: told here, not by a 403.
func TestProjectRequestStartCLINeedsTheSession(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("request-start reached the server with no session: %s %s", r.Method, r.URL.Path)
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "")

	var out bytes.Buffer
	err := cmdProjectCLI([]string{
		"request-start", "proj-1", "--line", "MAIN",
		"--max-concurrent-tasks", "1", "--why", "one fix",
	}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "ORBIT_SESSION_ID") {
		t.Fatalf("request-start without a session: %v", err)
	}
}

func TestProjectRequestStartCLICarriesLandingSettings(t *testing.T) {
	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv("ORBIT_SERVICE_TOKEN", "")
	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"request-start", "proj-1", "--line", "PROJECT_BRANCH",
		"--max-concurrent-tasks", "1", "--landing-check-command", "npm run landing",
		"--landing-check-timeout-seconds", "180", "--why", "ready", "--json"}, strings.NewReader(""), &out); err != nil {
		t.Fatal(err)
	}
	body := (*seen)[0].body
	if body["landingCheckCommand"] != "npm run landing" || body["landingCheckTimeoutSeconds"] != float64(180) {
		t.Fatalf("request lost landing settings: %#v", body)
	}
}

// P-M2: a request with no line is a request, and carries none.
func TestProjectRequestStartWithoutALineSendsNone(t *testing.T) {
	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	res := mcp.callTool("project_request_start", map[string]interface{}{
		"projectId": "proj-1", "maxConcurrentTasks": float64(3), "why": "ready",
	})
	if res["isError"] == true {
		t.Fatalf("project_request_start without a line returned an error: %s", toolText(t, res))
	}
	if _, sent := (*seen)[len(*seen)-1].body["line"]; sent {
		t.Fatalf("a request with no line sent one: %#v", (*seen)[len(*seen)-1].body)
	}
	if res := mcp.callTool("project_request_start", map[string]interface{}{
		"projectId": "proj-1", "line": "SIDEWAYS", "maxConcurrentTasks": float64(3), "why": "ready",
	}); res["isError"] != true {
		t.Fatal("a line that is neither PROJECT_BRANCH nor MAIN was accepted")
	}
}

// A coordinator suggests the project's landing policy at Start: the tool offers it, says when to
// send it, and forwards it trimmed to the fields the server reads; the CLI sends the same body.
func TestProjectRequestStartOffersAndForwardsALandingPolicy(t *testing.T) {
	tools := toolDescriptors(false, false)
	props := mcpToolProps(tools, "project_request_start")
	policy, ok := props["landingPolicy"].(map[string]interface{})
	if !ok {
		t.Fatalf("project_request_start does not take landingPolicy: %#v", props)
	}
	policyProps, _ := policy["properties"].(map[string]interface{})
	for _, want := range []string{"policyText", "authority", "hardGuardrails", "upstreamRef"} {
		if _, ok := policyProps[want]; !ok {
			t.Fatalf("landingPolicy has no %q: %#v", want, policyProps)
		}
	}
	if required, _ := policy["required"].([]string); strings.Join(required, ",") != "policyText" {
		t.Fatalf("landingPolicy requires %v, want policyText", required)
	}
	description := mcpToolDescription(tools, "project_request_start")
	for _, want := range []string{"repository-backed project", "send a landingPolicy", "legacy mergeCheckCommand"} {
		if !strings.Contains(description, want) {
			t.Fatalf("project_request_start's description does not say %q: %q", want, description)
		}
	}

	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv("ORBIT_SERVICE_TOKEN", "")
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1"}
	res := mcp.callTool("project_request_start", map[string]interface{}{
		"projectId": "proj-1", "line": "PROJECT_BRANCH", "maxConcurrentTasks": float64(3), "why": "ready",
		"landingPolicy": map[string]interface{}{
			"policyText":  "  Run the unit suites; land when green.  ",
			"authority":   "AUTOMATIC",
			"upstreamRef": "refs/heads/main",
			"hardGuardrails": []interface{}{
				map[string]interface{}{"kind": "SHELL", "name": " Unit ", "command": " npm test ", "extra": 1},
				map[string]interface{}{"kind": "REQUIRE_GITHUB_PR", "name": "ignored"},
			},
			"unknown": "dropped",
		},
	})
	if res["isError"] == true {
		t.Fatalf("project_request_start returned an error: %s", toolText(t, res))
	}
	want := `{"authority":"AUTOMATIC","hardGuardrails":[{"command":"npm test","kind":"SHELL","name":"Unit"},` +
		`{"kind":"REQUIRE_GITHUB_PR"}],"policyText":"Run the unit suites; land when green.","upstreamRef":"refs/heads/main"}`
	if got, _ := json.Marshal((*seen)[0].body["landingPolicy"]); string(got) != want {
		t.Fatalf("project_request_start sent landingPolicy\n got %s\nwant %s", got, want)
	}
	if _, sent := (*seen)[0].body["mergeCheckCommand"]; sent {
		t.Fatalf("a merge check nobody suggested was sent: %#v", (*seen)[0].body)
	}

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{
		"request-start", "proj-1", "--line", "PROJECT_BRANCH", "--max-concurrent-tasks", "3", "--why", "ready",
		"--landing-policy", `{"policyText":"Run the unit suites; land when green.","authority":"AUTOMATIC",` +
			`"upstreamRef":"refs/heads/main","hardGuardrails":[{"kind":"SHELL","name":"Unit","command":"npm test"},` +
			`{"kind":"REQUIRE_GITHUB_PR"}]}`,
	}, strings.NewReader(""), &out); err != nil {
		t.Fatal(err)
	}
	if got, _ := json.Marshal((*seen)[1].body["landingPolicy"]); string(got) != want {
		t.Fatalf("--landing-policy sent landingPolicy\n got %s\nwant %s", got, want)
	}
}

// A landing policy the server would only refuse costs no round trip.
func TestProjectRequestStartRefusesABadLandingPolicyBeforeARoundTrip(t *testing.T) {
	srv, seen := startRequestServer(t, http.StatusCreated, startRequestFiledBody)
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1"}
	for name, case_ := range map[string]struct {
		policy interface{}
		says   string
	}{
		"not an object":         {[]interface{}{"x"}, "landingPolicy must be an object"},
		"no words":              {map[string]interface{}{"policyText": "  "}, "policyText is required"},
		"too many words":        {map[string]interface{}{"policyText": strings.Repeat("a", maxLandingPolicyText+1)}, "at most 16000"},
		"an unknown authority":  {map[string]interface{}{"policyText": "x", "authority": "SOMETIMES"}, "authority must be AUTOMATIC"},
		"a short ref":           {map[string]interface{}{"policyText": "x", "upstreamRef": "main"}, "full branch ref"},
		"guardrails not a list": {map[string]interface{}{"policyText": "x", "hardGuardrails": "npm test"}, "must be an array"},
		"an unknown kind": {map[string]interface{}{"policyText": "x",
			"hardGuardrails": []interface{}{map[string]interface{}{"kind": "LINT"}}}, "hardGuardrails[0].kind"},
		"a nameless shell": {map[string]interface{}{"policyText": "x",
			"hardGuardrails": []interface{}{map[string]interface{}{"kind": "SHELL", "command": "npm test"}}}, "hardGuardrails[0].name"},
		"a shell with no command": {map[string]interface{}{"policyText": "x",
			"hardGuardrails": []interface{}{map[string]interface{}{"kind": "SHELL", "name": "Unit"}}}, "hardGuardrails[0].command"},
		"a cwd that climbs": {map[string]interface{}{"policyText": "x",
			"hardGuardrails": []interface{}{map[string]interface{}{"kind": "SHELL", "name": "U", "command": "c", "cwd": "a/../.."}}}, "cwd must be a relative path"},
		"an exit code out of range": {map[string]interface{}{"policyText": "x",
			"hardGuardrails": []interface{}{map[string]interface{}{"kind": "SHELL", "name": "U", "command": "c", "expectedExitCode": float64(300)}}}, "expectedExitCode"},
	} {
		res := mcp.callTool("project_request_start", map[string]interface{}{
			"projectId": "proj-1", "line": "PROJECT_BRANCH", "maxConcurrentTasks": float64(3), "why": "ready",
			"landingPolicy": case_.policy,
		})
		if res["isError"] != true {
			t.Fatalf("%s: project_request_start accepted %#v", name, case_.policy)
		}
		if text := toolText(t, res); !strings.Contains(text, case_.says) {
			t.Fatalf("%s: refusal %q does not say %q", name, text, case_.says)
		}
	}
	if len(*seen) != 0 {
		t.Fatalf("a bad landing policy reached the server %d times", len(*seen))
	}
}
