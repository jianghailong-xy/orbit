package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The payload is returned as the server sent it — a coordinator reads goal/acceptanceCriteria/
// instructions and the tallies off this, so anything the CLI reshaped here would be a second,
// disagreeing definition of what a project is.
const projectDetailJSON = `{"id":"proj-1","title":"Crawl","goal":"Index the corpus",` +
	`"acceptanceCriteria":"Every shard reported","instructions":"Work shard by shard",` +
	`"status":"OPEN","coordinatorSessionId":"sess-1","coordinatorWorkspaceId":"ws-1",` +
	`"_count":{"tasks":3},"tasksByStatus":{"OPEN":2,"DONE":1}}`

func TestProjectGetReadsTheRunnerProjectRoute(t *testing.T) {
	var method, path, auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		auth = r.Header.Get("Authorization")
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"get", "proj-1", "--json"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("project get: %v", err)
	}
	if method != http.MethodGet || path != "/api/runner/projects/proj-1" {
		t.Fatalf("project get hit %s %s", method, path)
	}
	// The runner credential is what authenticates this: the user-facing /api/projects/:id is
	// behind a JWT the runner does not have, which is why the bridge route exists.
	if auth != "Bearer runner-secret" {
		t.Fatalf("project get sent authorization %q", auth)
	}
	if out.String() != projectDetailJSON+"\n" {
		t.Fatalf("project get output = %q", out.String())
	}
}

// A base62 public id is what a person copies out of a /projects/<id> URL and what every payload
// encodes ids as. It reaches the server verbatim (the server decodes it), exactly as the task
// commands pass theirs through.
func TestProjectGetPassesAPublicIDThroughUntouched(t *testing.T) {
	var path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path = r.URL.Path
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"get", "343dlzsYWKo5z8l2M8tsB"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("project get: %v", err)
	}
	if path != "/api/runner/projects/343dlzsYWKo5z8l2M8tsB" {
		t.Fatalf("project get hit %s", path)
	}
	// Without --json the body is indented for a person, and still the same document.
	var got map[string]interface{}
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatalf("project get output is not JSON: %v\n%s", err, out.String())
	}
	if got["goal"] != "Index the corpus" || got["status"] != "OPEN" {
		t.Fatalf("project get output = %#v", got)
	}
	if !strings.Contains(out.String(), "\n  \"goal\"") {
		t.Fatalf("project get did not indent for a person: %q", out.String())
	}
}

// No ORBIT_PROJECT_ID fallback exists, so a missing id has to be refused here rather than turned
// into a request for whichever project the server would pick.
func TestProjectGetRequiresAProjectID(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"get", "--json"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "project id is required") {
		t.Fatalf("project get without an id = %v", err)
	}
	if hit {
		t.Fatal("project get called the server with no id")
	}
}

func TestProjectGetPropagatesTheServerError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"statusCode":404,"message":"project not found"}`))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"get", "proj-1", "--json"}, strings.NewReader(""), &out)
	if err == nil {
		t.Fatal("a 404 project read reported success")
	}
	if !strings.Contains(err.Error(), "get project") || !strings.Contains(err.Error(), "404") {
		t.Fatalf("project get error = %v", err)
	}
	if out.Len() != 0 {
		t.Fatalf("project get printed a body for a failed read: %q", out.String())
	}
}

// `orbit project integration` is the agent's read of the line. Inside a session it sends that
// session's header — the server checks it against the project's membership — and the page
// selectors travel as the query the server reserved them under.
func TestProjectIntegrationReadsTheLineAsTheActingSession(t *testing.T) {
	var method, path, jobID, cursor, session string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		jobID = r.URL.Query().Get("jobId")
		cursor = r.URL.Query().Get("cursor")
		session = r.Header.Get("X-Orbit-Session-Id")
		_, _ = w.Write([]byte(`{"projectId":"proj-1","queue":[],"generations":[]}`))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "coordinator")

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{
		"integration", "proj-1", "--job-id", "job-1", "--cursor", "page-2", "--json",
	}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("project integration: %v", err)
	}
	if method != http.MethodGet || path != "/api/runner/projects/proj-1/integration" {
		t.Fatalf("project integration hit %s %s", method, path)
	}
	if jobID != "job-1" || cursor != "page-2" {
		t.Fatalf("the page selectors sent = jobId %q, cursor %q", jobID, cursor)
	}
	if session != "coordinator" {
		t.Fatalf("the session header = %q", session)
	}
	if out.Len() == 0 {
		t.Fatal("project integration printed nothing")
	}
}

// With the machine's credential and no session there is no membership the server could check, and
// the command says so instead of sending a request that can only be refused.
func TestProjectIntegrationNeedsASessionOrALogin(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "")

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"integration", "proj-1"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "orbit login") {
		t.Fatalf("project integration outside a session = %v", err)
	}
	if hit {
		t.Fatal("project integration sent a read with no session to check")
	}
}

// An id carrying a path separator must never be able to address another route.
func TestProjectGetIDCannotEscapeTheProjectRoute(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"get", "../runner/tasks"}, strings.NewReader(""), &out); err == nil {
		t.Fatal("an unsafe project id was accepted")
	}
	if hit {
		t.Fatal("an unsafe project id reached the server")
	}
}

func TestProjectCLIHelpAndUnknownCommand(t *testing.T) {
	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"get", "--help"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("project get --help: %v", err)
	}
	// What the command is for, in the words the payload uses.
	for _, want := range []string{"acceptanceCriteria", "instructions", "tasksByStatus"} {
		if !strings.Contains(out.String(), want) {
			t.Fatalf("project get --help does not mention %q: %q", want, out.String())
		}
	}

	out.Reset()
	if err := cmdProjectCLI([]string{"nope"}, strings.NewReader(""), &out); err == nil {
		t.Fatal("unknown project command was accepted")
	}

	// The verbs that exist, each reachable as `orbit project <verb> --help` — leaf help that the
	// family does not route to is text nobody can read.
	for _, action := range []string{
		"get", "integration", "create", "update", "delete",
		"crossings", "merge-evidence", "resolve-blocker", "request-start", "request-done", "skip-merge-check",
	} {
		out.Reset()
		if err := cmdProjectCLI([]string{action, "--help"}, strings.NewReader(""), &out); err != nil {
			t.Fatalf("project %s --help: %v", action, err)
		}
		if !strings.Contains(out.String(), "orbit project "+action) {
			t.Fatalf("project %s --help = %q", action, out.String())
		}
	}
	// Listing, opening a coordinator and triggering a coordination run stay the human's door —
	// `status` reads that loop, it does not drive it.
	for _, forbidden := range []string{"list", "coordinator", "trigger"} {
		if _, exists := projectActionHelp[forbidden]; exists {
			t.Fatalf("project family grew a %q action", forbidden)
		}
	}
	if !ownsLeafHelp("project") {
		t.Fatal("the project family no longer owns its leaf help")
	}
}

// The capability document is how an agent discovers the command, so its argv, usage and schema
// have to be the ones that actually work — and it must say this command writes nothing.
func TestProjectCLICapabilitiesAreAccurate(t *testing.T) {
	specs := map[string]cliCapabilitySpec{}
	for _, spec := range projectCLICapabilities {
		specs[spec.Tool] = spec
	}
	// One per read/write the project family exposes. Unit L7's read is here — what has been asked
	// about work crossing this project's line. It has no companion that WRITES, and that absence
	// is the point. Migration 0229 took the four acceptance-judgment entries with the judgment.
	// The seventh is `resolve-blocker`, which DOES write: a blocker is this project's own wait,
	// and the owner it waits on answers a card before the write rather than being sent to go and
	// click the same thing in the web UI.
	// The eighth is `ensure-coordinator`, the one project verb that OPENS a conversation: the
	// coordinator of a project whose own conversation can no longer be handed a message had no way
	// to open the next one, and it is admitted here — not beside the four the commands above cover
	// — because it is the only one that spends the orchestration credential, and it is advertised
	// under that grant alone (RequiresOrchestration), exactly where its tool is offered.
	// The ninth is `send`, the delivery to that same conversation: resolving a coordinator and then
	// sending to the id that came back is two calls with a rotation-sized hole between them, and
	// addressing the project instead closes it. It spends the same credential and is advertised
	// under the same grant, so it is the one other entry a caller without orchestration cannot see.
	// The tenth is `request-start`, the coordinator asking the owner to start the project: it writes
	// a request and starts nothing, so it needs no grant beyond being the project's coordinator.
	// The eleventh is `request-done`, the same coordinator asking the owner to record the project
	// done: a request again, which records nothing, for the same reason.
	// The twelfth is `skip-merge-check`, the door for the red that is about the CHECK rather than
	// the delivery — a command that cannot pass where the runner runs it. It is the owner's: it
	// queues ONE landing with the check not run, after a card naming the check and the task, and
	// writes the reason and the approval onto the generation it queues. Mutating for that reason
	// alone — the project does not change, and one landing does.
	// The thirteenth is `integration`, the read of the queue itself: the generations, why each job
	// waits or stopped, and each candidate's newest check and merge. It is what replaces a
	// coordinator querying the production database, and it writes nothing.
	// K7 adds request-promotion: one durable request, consumed by one candidate.
	if len(specs) != 15 {
		t.Fatalf("project capabilities = %#v", projectCLICapabilities)
	}
	spec, ok := specs["project_get"]
	if !ok {
		t.Fatalf("project capabilities lost project_get: %#v", projectCLICapabilities)
	}
	if got := strings.Join(spec.Argv, " "); got != "orbit project get" {
		t.Fatalf("project capability argv = %q", got)
	}
	if spec.Usage != "orbit project get PROJECT_ID [--json]" {
		t.Fatalf("project capability usage = %q", spec.Usage)
	}
	if spec.Mutates {
		t.Fatal("project_get is advertised as mutating")
	}
	// The judgment tools are gone with the judgment, and a capability table that still advertised
	// them would send an agent at four routes the server no longer serves.
	for _, gone := range []string{
		"project_acceptance", "project_acceptance_run", "project_acceptance_verdict",
		"project_reopen_impact",
	} {
		if _, present := specs[gone]; present {
			t.Fatalf("%s survives 0229 in the CLI capability table: %#v", gone, projectCLICapabilities)
		}
	}
	// The write verbs must say so: an agent reads `mutates` to decide whether a command is
	// safe to run while exploring, and a write advertised as a read is the wrong answer.
	for _, tool := range []string{
		"project_create", "project_update", "project_delete",
		"project_merge_evidence", "project_ensure_coordinator", "project_send",
		"project_request_start", "project_request_done", "project_request_reopen",
	} {
		write, ok := specs[tool]
		if !ok {
			t.Fatalf("%s has no CLI capability: %#v", tool, projectCLICapabilities)
		}
		if !write.Mutates {
			t.Fatalf("%s is not advertised as mutating", tool)
		}
		// The MCP name is snake_case and the CLI verb is kebab-case — `project_merge_evidence` is
		// `orbit project merge-evidence`. One mechanical mapping, so a new verb cannot quietly
		// advertise an argv nobody can type.
		verb := strings.ReplaceAll(strings.TrimPrefix(tool, "project_"), "_", "-")
		if got := strings.Join(write.Argv, " "); got != "orbit project "+verb {
			t.Fatalf("%s argv = %q", tool, got)
		}
	}

	t.Setenv("ORBIT_HOME", t.TempDir())
	t.Setenv(envMCPOrchestration, "")
	t.Setenv("ORBIT_SESSION_ID", "session-1")
	var out bytes.Buffer
	if err := cmdCapabilitiesCLI([]string{"--json"}, &out); err != nil {
		t.Fatal(err)
	}
	var doc cliCapabilitiesDocument
	if err := json.Unmarshal(out.Bytes(), &doc); err != nil {
		t.Fatalf("capabilities output is not JSON: %v\n%s", err, out.String())
	}
	var found *cliCapability
	var deleteFound *cliCapability
	for i := range doc.Capabilities {
		if doc.Capabilities[i].ID == "project_get" {
			found = &doc.Capabilities[i]
		}
		if doc.Capabilities[i].ID == "project_delete" {
			deleteFound = &doc.Capabilities[i]
		}
	}
	if found == nil {
		t.Fatalf("project_get missing from capabilities: %#v", doc.Capabilities)
	}
	if found.Mutates {
		t.Fatal("capabilities advertises project_get as mutating")
	}
	if found.Description == "" || found.MCPInputSchema == nil {
		t.Fatalf("project_get did not reuse the MCP description/schema: %#v", found)
	}
	// The schema an agent reads must be the tool's own, required projectId included.
	props, _ := found.MCPInputSchema["properties"].(map[string]interface{})
	if _, ok := props["projectId"]; !ok {
		t.Fatalf("project_get schema has no projectId: %#v", found.MCPInputSchema)
	}
	required, _ := found.MCPInputSchema["required"].([]interface{})
	if len(required) != 1 || required[0] != "projectId" {
		t.Fatalf("project_get required = %#v", found.MCPInputSchema["required"])
	}
	if strings.Join(found.Argv[1:], " ") != "project get" {
		t.Fatalf("project_get argv = %#v", found.Argv)
	}
	if last := found.HelpArgv[len(found.HelpArgv)-1]; last != "--help" {
		t.Fatalf("project_get help argv = %#v", found.HelpArgv)
	}
	if deleteFound == nil {
		t.Fatalf("project_delete missing from capabilities: %#v", doc.Capabilities)
	}
	if !deleteFound.Mutates {
		t.Fatal("capabilities advertises project_delete as read-only")
	}
	if strings.Join(deleteFound.Argv[1:], " ") != "project delete" {
		t.Fatalf("project_delete argv = %#v", deleteFound.Argv)
	}
	deleteProps, _ := deleteFound.MCPInputSchema["properties"].(map[string]interface{})
	if _, ok := deleteProps["projectId"]; !ok {
		t.Fatalf("project_delete schema has no projectId: %#v", deleteFound.MCPInputSchema)
	}
}

// The command capabilities advertises must also be pre-approved, or the agent hits a permission
// prompt for something the document just told it to run.
func TestProjectCommandsArePreApprovedForAgents(t *testing.T) {
	rules := strings.Join(orbitCLIAllowedTools("/usr/local/bin/orbit", false, false, sandboxToolsEnabledFromEnv()), "\n")
	// Every verb capabilities advertises, individually. A write the document names but that is not
	// pre-approved stalls on a permission prompt the agent cannot answer headless. The three reads
	// and writes that joined the family later — crossings, resolve-blocker, merge-evidence — are
	// listed here for the same reason they are in the allowlist; neither ensure-coordinator nor
	// send is, because both are advertised under the orchestration grant alone and never appear in
	// this list — they are pre-approved in the orchestrated one, which is the only list whose
	// readers can see them.
	// TestEveryAdvertisedCapabilityIsPreApproved walks the specs themselves and reddens the moment
	// this list and that one fall out of step, which is how the three came to be added here.
	for _, action := range []string{"get", "create", "update", "delete", "crossings", "resolve-blocker", "merge-evidence", "request-start", "request-done", "skip-merge-check"} {
		if !strings.Contains(rules, "Bash(/usr/local/bin/orbit project "+action+" *)") {
			t.Fatalf("project %s is not pre-approved: %q", action, rules)
		}
	}
	// Enumerated, never wholesale: a verb added later must be a decision, not an inheritance.
	if strings.Contains(rules, " project *)") {
		t.Fatalf("the project family is pre-approved wholesale: %q", rules)
	}
}

// ── delete ────────────────────────────────────────────────────────────────────────────────────

func TestProjectDeleteUsesTheGuardedRunnerRoute(t *testing.T) {
	var method, path, auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		auth = r.Header.Get("Authorization")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"delete", "343dlzsYWKo5z8l2M8tsB", "--json"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("project delete: %v", err)
	}
	if method != http.MethodDelete || path != "/api/runner/projects/343dlzsYWKo5z8l2M8tsB" {
		t.Fatalf("project delete hit %s %s", method, path)
	}
	if auth != "Bearer runner-secret" {
		t.Fatalf("project delete sent authorization %q", auth)
	}
	if out.String() != "{\"ok\":true}\n" {
		t.Fatalf("project delete output = %q", out.String())
	}
}

func TestProjectDeleteRequiresASafeProjectID(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)

	for _, argv := range [][]string{{"delete", "--json"}, {"delete", "../tasks", "--json"}} {
		var out bytes.Buffer
		err := cmdProjectCLI(argv, strings.NewReader(""), &out)
		if err == nil {
			t.Fatalf("project delete accepted %#v", argv)
		}
	}
	if hit {
		t.Fatal("an invalid project delete reached the server")
	}
}

func TestProjectDeletePropagatesANonEmptyRefusal(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"statusCode":409,"message":"This project still holds 2 task(s) and cannot be deleted"}`))
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"delete", "proj-1", "--json"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "delete project") || !strings.Contains(err.Error(), "409") {
		t.Fatalf("non-empty project delete = %v", err)
	}
	if out.Len() != 0 {
		t.Fatalf("failed project delete printed output: %q", out.String())
	}
}

// ── create ────────────────────────────────────────────────────────────────────────────────────

const projectCreatedJSON = `{"id":"proj-2","title":"Crawl","goal":"Index the corpus",` +
	`"acceptanceCriteria":null,"instructions":null,"status":"OPEN"}`

// The exact verb, path and body: a create that landed on the task route, or that renamed a field
// on the way, would still look like a success to whoever typed it.
func TestProjectCreatePostsTheRunnerProjectRoute(t *testing.T) {
	var method, path, auth string
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		auth = r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectCreatedJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{
		"create", "--title", "Crawl", "--goal", "Index the corpus",
		"--instructions", "Work shard by shard",
		"--json",
	}, strings.NewReader(""), &out)
	if err != nil {
		t.Fatalf("project create: %v", err)
	}
	if method != http.MethodPost || path != "/api/runner/projects" {
		t.Fatalf("project create hit %s %s", method, path)
	}
	if auth != "Bearer runner-secret" {
		t.Fatalf("project create sent authorization %q", auth)
	}
	// The server's own field names, carried through unrenamed — the CLI holds no second opinion
	// about what a project has.
	want := map[string]interface{}{
		"title":        "Crawl",
		"goal":         "Index the corpus",
		"instructions": "Work shard by shard",
	}
	if fmt.Sprintf("%v", body) != fmt.Sprintf("%v", want) {
		t.Fatalf("project create body = %#v", body)
	}
	if out.String() != projectCreatedJSON+"\n" {
		t.Fatalf("project create output = %q", out.String())
	}
}

// Migration 0229 removed the legacy prose authoring shape from the project API. The flags that
// carried it are gone too, so naming one is an unknown flag rather than a refusal explaining a
// path that still exists somewhere else.
func TestProjectCreateHasNoLegacyAcceptanceFlags(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hit = true }))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)

	for _, args := range [][]string{
		{"create", "--title", "LFS", "--acceptance-criteria", "Build succeeds"},
		{"create", "--title", "LFS", "--acceptance-criteria-file", "-"},
	} {
		var out bytes.Buffer
		err := cmdProjectCLI(args, strings.NewReader("Build succeeds"), &out)
		if err == nil || !strings.Contains(err.Error(), "flag provided but not defined") {
			t.Fatalf("legacy project create = %v", err)
		}
	}
	if hit {
		t.Fatal("legacy project create reached HTTP")
	}
}

// Fields nobody named must not be invented as empty strings: the server stores blank prose as
// null, so a phantom "" is indistinguishable from a stated-and-empty goal in the payload that
// comes back.
func TestProjectCreateSendsOnlyTheFieldsGiven(t *testing.T) {
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectCreatedJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"create", "--title", "Crawl", "--json"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("project create: %v", err)
	}
	if len(body) != 1 || body["title"] != "Crawl" {
		t.Fatalf("project create body = %#v", body)
	}
}

func TestProjectCreateSendsStructuredAcceptanceItems(t *testing.T) {
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectCreatedJSON))
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{
		"create", "--title", "LFS", "--acceptance-criteria-items",
		`[{"text":" Build succeeds ","verificationMethod":" Run npm test "},{"text":"Image boots","verificationMethod":"Smoke the image"}]`, "--json",
	}, strings.NewReader(""), &out)
	if err != nil {
		t.Fatalf("structured project create: %v", err)
	}
	items, _ := body["acceptanceCriteriaItems"].([]interface{})
	if len(items) != 2 || items[0].(map[string]interface{})["text"] != "Build succeeds" ||
		items[0].(map[string]interface{})["verificationMethod"] != "Run npm test" ||
		items[1].(map[string]interface{})["text"] != "Image boots" ||
		items[1].(map[string]interface{})["verificationMethod"] != "Smoke the image" {
		t.Fatalf("structured project create body = %#v", body)
	}
	// Migration 0233 removed the four wiring fields; the CLI must not invent one back.
	for _, item := range items {
		for _, gone := range []string{"completionCriterion", "acceptanceCommand",
			"acceptanceExpectedExitCode", "evidenceTaskId"} {
			if _, present := item.(map[string]interface{})[gone]; present {
				t.Fatalf("structured project create sent removed field %s: %#v", gone, item)
			}
		}
	}
	if _, legacy := body["acceptanceCriteria"]; legacy {
		t.Fatalf("structured project create invented legacy criteria: %#v", body)
	}
}

func TestProjectCreateRejectsAmbiguousAcceptanceAuthoring(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hit = true }))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)

	for _, args := range [][]string{
		{"create", "--title", "LFS", "--acceptance-criteria", "Build", "--acceptance-criteria-items", `[{"text":"Build"}]`},
		{"create", "--title", "LFS", "--acceptance-criteria-items", `[{"id":"not-allowed","text":"Build"}]`},
		{"create", "--title", "LFS", "--acceptance-criteria-items", `[{"text":"   "}]`},
		{"create", "--title", "LFS", "--acceptance-criteria-items", `[{"text":"Build\nBoot"}]`},
		{"create", "--title", "LFS", "--acceptance-criteria-items", `[{"text":"Build"}]`},
		{"create", "--title", "LFS", "--acceptance-criteria-items", `[{"text":"Build","verificationMethod":"   "}]`},
	} {
		var out bytes.Buffer
		if err := cmdProjectCLI(args, strings.NewReader(""), &out); err == nil {
			t.Fatalf("project create accepted ambiguous criteria: %#v", args)
		}
	}
	if hit {
		t.Fatal("an invalid structured project create reached the server")
	}
}

// A project with no title has nothing to identify it by, and the server refuses one — so the CLI
// says which flag is missing rather than spending a round trip to be told.
func TestProjectCreateRequiresATitle(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	for _, args := range [][]string{
		{"create", "--json"},
		{"create", "--title", "   ", "--json"},
	} {
		var out bytes.Buffer
		err := cmdProjectCLI(args, strings.NewReader(""), &out)
		if err == nil || !strings.Contains(err.Error(), "--title is required") {
			t.Fatalf("project %v = %v", args, err)
		}
	}
	if hit {
		t.Fatal("project create called the server with no title")
	}
}

// One stdin, three fields that can read it. The first read drains the stream and the second comes
// back empty, which nothing downstream can notice — so naming two is refused before either read.
func TestProjectCreateRejectsTwoStdinFlags(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{
		"create", "--title", "Crawl", "--goal-file", "-", "--instructions-file", "-",
	}, strings.NewReader("from stdin"), &out)
	if err == nil || !strings.Contains(err.Error(), "cannot be used together") {
		t.Fatalf("two stdin flags = %v", err)
	}
	if hit {
		t.Fatal("two stdin flags reached the server")
	}

	// One of them alone is the point of the flag, and stays legal alongside inline values.
	out.Reset()
	var body map[string]interface{}
	srv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectCreatedJSON))
	}))
	defer srv2.Close()
	configureCLITestRunner(t, srv2.URL)
	err = cmdProjectCLI([]string{
		"create", "--title", "Crawl", "--goal-file", "-", "--instructions", "Work shard by shard",
	}, strings.NewReader("Index the corpus"), &out)
	if err != nil {
		t.Fatalf("project create with one stdin flag: %v", err)
	}
	if body["goal"] != "Index the corpus" || body["instructions"] != "Work shard by shard" {
		t.Fatalf("project create body = %#v", body)
	}
}

func TestProjectCreatePropagatesTheServerError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"statusCode":400,"message":"goal must be shorter than or equal to 4000 characters"}`))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"create", "--title", "Crawl", "--goal", "x", "--json"}, strings.NewReader(""), &out)
	if err == nil {
		t.Fatal("a rejected project create reported success")
	}
	if !strings.Contains(err.Error(), "create project") || !strings.Contains(err.Error(), "400") {
		t.Fatalf("project create error = %v", err)
	}
	if out.Len() != 0 {
		t.Fatalf("project create printed a body for a failed write: %q", out.String())
	}
}

// ── update ────────────────────────────────────────────────────────────────────────────────────

func TestProjectUpdatePatchesTheRunnerProjectRoute(t *testing.T) {
	var method, path string
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{
		"update", "343dlzsYWKo5z8l2M8tsB", "--title", "Crawl the archive",
		"--goal", "Index every shard", "--status", "CANCELLED", "--json",
	}, strings.NewReader(""), &out)
	if err != nil {
		t.Fatalf("project update: %v", err)
	}
	// PATCH, not POST: a POST to this path is the create route and would file a second project
	// rather than change this one. The base62 id reaches the server verbatim.
	if method != http.MethodPatch || path != "/api/runner/projects/343dlzsYWKo5z8l2M8tsB" {
		t.Fatalf("project update hit %s %s", method, path)
	}
	want := map[string]interface{}{"title": "Crawl the archive", "goal": "Index every shard", "status": "CANCELLED"}
	if fmt.Sprintf("%v", body) != fmt.Sprintf("%v", want) {
		t.Fatalf("project update body = %#v", body)
	}
}

// The headless half of the same contract `orbit mcp` holds. `orbit project update` is the
// owner-operated path — there is no conversation behind it — so it names none, and the server
// reads that absence as the owner-authenticated channel rather than as an agent it failed to
// identify. An empty header would be neither.
func TestProjectUpdateFromTheCLICarriesNoSession(t *testing.T) {
	sawSessionHeader := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, sawSessionHeader = r.Header["X-Orbit-Session-Id"]
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"update", "proj-1", "--goal", "Index every shard", "--json"},
		strings.NewReader(""), &out); err != nil {
		t.Fatalf("project update: %v", err)
	}
	if sawSessionHeader {
		t.Fatal("`orbit project update` sent a session header")
	}
}

// Only what was named. A partial edit that also carried the fields nobody mentioned would blank
// them, because the server treats a present key as an instruction.
func TestProjectUpdateSendsOnlyTheFlagsGiven(t *testing.T) {
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"update", "proj-1", "--status", "CANCELLED", "--json"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("project update: %v", err)
	}
	if len(body) != 1 || body["status"] != "CANCELLED" {
		t.Fatalf("project update body = %#v", body)
	}
}

// The delivery mode (contract §10.5 O-L1) travels inside `integration`, the object the server holds
// to the owner-only rule, with no session header: typed at a terminal, the owner chose it.
func TestProjectUpdateSendsTheDeliveryModeAsAnIntegrationSetting(t *testing.T) {
	var body map[string]interface{}
	sawSessionHeader := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, sawSessionHeader = r.Header["X-Orbit-Session-Id"]
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"update", "proj-1", "--delivery-mode", "AGENT_PUSH", "--json"},
		strings.NewReader(""), &out); err != nil {
		t.Fatalf("project update: %v", err)
	}
	want := map[string]interface{}{"integration": map[string]interface{}{"deliveryMode": "AGENT_PUSH"}}
	if fmt.Sprintf("%v", body) != fmt.Sprintf("%v", want) {
		t.Fatalf("project update body = %#v", body)
	}
	if sawSessionHeader {
		t.Fatal("`orbit project update --delivery-mode` sent a session header")
	}
}

func TestProjectUpdateRefusesAnUnknownDeliveryMode(t *testing.T) {
	called := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"update", "proj-1", "--delivery-mode", "agent_push"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "--delivery-mode must be PLATFORM or AGENT_PUSH") {
		t.Fatalf("project update with an unknown delivery mode = %v", err)
	}
	if called {
		t.Fatal("an unknown delivery mode reached the server")
	}
}

func TestProjectUpdateSendsTheNonCodeMarkAsTheOwner(t *testing.T) {
	for _, tc := range []struct {
		flag string
		want bool
	}{{"true", true}, {"false", false}} {
		var body map[string]interface{}
		sawSessionHeader := true
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, sawSessionHeader = r.Header["X-Orbit-Session-Id"]
			_ = json.NewDecoder(r.Body).Decode(&body)
			_, _ = w.Write([]byte(projectDetailJSON))
		}))
		configureCLITestRunner(t, srv.URL)
		var out bytes.Buffer
		err := cmdProjectCLI([]string{"update", "proj-1", "--non-code", tc.flag, "--json"}, strings.NewReader(""), &out)
		srv.Close()
		if err != nil {
			t.Fatalf("project update --non-code %s: %v", tc.flag, err)
		}
		if len(body) != 1 || body["nonCode"] != tc.want {
			t.Fatalf("project update --non-code %s body = %#v", tc.flag, body)
		}
		if sawSessionHeader {
			t.Fatal("`orbit project update --non-code` sent a session header")
		}
	}
	err := cmdProjectCLI([]string{"update", "proj-1", "--non-code", "yes"}, strings.NewReader(""), &bytes.Buffer{})
	if err == nil || !strings.Contains(err.Error(), "--non-code must be true or false") {
		t.Fatalf("project update --non-code yes = %v", err)
	}
}

func TestProjectUpdateSendsTheNonCodeReasonOnlyWithTheMark(t *testing.T) {
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	err := cmdProjectCLI([]string{"update", "proj-1", "--non-code", "true", "--non-code-reason", "Vendor accounts only.", "--json"},
		strings.NewReader(""), &bytes.Buffer{})
	if err != nil {
		t.Fatalf("project update --non-code-reason: %v", err)
	}
	if len(body) != 2 || body["nonCode"] != true || body["nonCodeReason"] != "Vendor accounts only." {
		t.Fatalf("project update --non-code-reason body = %#v", body)
	}
	err = cmdProjectCLI([]string{"update", "proj-1", "--non-code-reason", "alone"}, strings.NewReader(""), &bytes.Buffer{})
	if err == nil || !strings.Contains(err.Error(), "--non-code-reason goes with --non-code") {
		t.Fatalf("project update --non-code-reason alone = %v", err)
	}
}

func TestProjectUpdatePreservesStructuredAcceptanceIdentity(t *testing.T) {
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{
		"update", "proj-1", "--acceptance-criteria-items",
		`[{"id":"criterion-2","text":"Image boots","verificationMethod":"Smoke the image"},{"id":"criterion-1","text":"Build succeeds","verificationMethod":"Run npm test"}]`,
		"--json",
	}, strings.NewReader(""), &out)
	if err != nil {
		t.Fatalf("structured project update: %v", err)
	}
	items, _ := body["acceptanceCriteriaItems"].([]interface{})
	if len(items) != 2 || items[0].(map[string]interface{})["id"] != "criterion-2" ||
		items[0].(map[string]interface{})["verificationMethod"] != "Smoke the image" ||
		items[1].(map[string]interface{})["id"] != "criterion-1" ||
		items[1].(map[string]interface{})["verificationMethod"] != "Run npm test" {
		t.Fatalf("structured project update body = %#v", body)
	}
	if len(body) != 1 {
		t.Fatalf("structured project update sent unrelated fields: %#v", body)
	}

	// An empty structured array is the unambiguous structured clear spelling.
	body = nil
	if err := cmdProjectCLI([]string{
		"update", "proj-1", "--acceptance-criteria-items", "[]", "--json",
	}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("structured project clear: %v", err)
	}
	cleared, present := body["acceptanceCriteriaItems"].([]interface{})
	if !present || len(cleared) != 0 {
		t.Fatalf("structured project clear body = %#v", body)
	}
}

// --clear-<field> removes ordinary prose as JSON null. Acceptance criteria use the structured []
// spelling tested above, because a legacy null is still the implicit-EVIDENCE_JUDGMENT authoring shape.
func TestProjectUpdateClearsOrdinaryProseWithAnExplicitNull(t *testing.T) {
	var raw string
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		raw = string(b)
		_ = json.Unmarshal(b, &body)
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{
		"update", "proj-1", "--clear-goal", "--clear-instructions", "--json",
	}, strings.NewReader(""), &out)
	if err != nil {
		t.Fatalf("project update: %v", err)
	}
	for _, field := range []string{"goal", "instructions"} {
		value, present := body[field]
		if !present {
			t.Fatalf("project update dropped the %s clear: %s", field, raw)
		}
		if value != nil {
			t.Fatalf("project update sent %s = %#v, not null: %s", field, value, raw)
		}
	}
	if len(body) != 2 {
		t.Fatalf("project update body = %s", raw)
	}
}

// The update side of the same removal, including the legacy clear spelling.
func TestProjectUpdateHasNoLegacyAcceptanceFlags(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hit = true }))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)

	for _, args := range [][]string{
		{"update", "proj-1", "--acceptance-criteria", "Build succeeds"},
		{"update", "proj-1", "--acceptance-criteria-file", "-"},
		{"update", "proj-1", "--clear-acceptance-criteria"},
	} {
		var out bytes.Buffer
		err := cmdProjectCLI(args, strings.NewReader("Build succeeds"), &out)
		if err == nil || !strings.Contains(err.Error(), "flag provided but not defined") {
			t.Fatalf("legacy project update = %v", err)
		}
	}
	if hit {
		t.Fatal("legacy project update reached HTTP")
	}
}

// Clearing and replacing are opposite instructions about one field, so naming both is refused
// rather than resolved by a preference order — including when the replacement is on stdin, which
// is why it is caught before anything reads it.
func TestProjectUpdateRejectsContradictoryFlags(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	for _, args := range [][]string{
		{"update", "proj-1", "--clear-goal", "--goal", "Index the corpus"},
		{"update", "proj-1", "--clear-goal", "--goal-file", "-"},
		{"update", "proj-1", "--clear-instructions", "--instructions", "Shard by shard"},
		{"update", "proj-1", "--clear-instructions", "--instructions-file", "-"},
	} {
		var out bytes.Buffer
		err := cmdProjectCLI(args, strings.NewReader("from stdin"), &out)
		if err == nil || !strings.Contains(err.Error(), "cannot be used together") {
			t.Fatalf("project %v = %v", args, err)
		}
	}
	if hit {
		t.Fatal("a contradictory update reached the server")
	}
}

// An update naming no field is a request that would change nothing and come back 200, which reads
// as "the edit went through". Refused locally instead — same rule as `orbit task update`.
func TestProjectUpdateRejectsAnEmptyEdit(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"update", "proj-1", "--json"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "no fields to update") {
		t.Fatalf("empty project update = %v", err)
	}
	if hit {
		t.Fatal("an empty project update reached the server")
	}
}

func TestProjectUpdateValidatesIDAndStatus(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	// No ORBIT_PROJECT_ID to fall back on, so a missing id cannot be guessed.
	var out bytes.Buffer
	err := cmdProjectCLI([]string{"update", "--status", "DONE"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "project id is required") {
		t.Fatalf("project update without an id = %v", err)
	}
	// An id that could address another route never leaves the process.
	out.Reset()
	if err := cmdProjectCLI([]string{"update", "../tasks/x", "--status", "CANCELLED"}, strings.NewReader(""), &out); err == nil {
		t.Fatal("an unsafe project id was accepted")
	}
	// A status the server would reject is named here, with the alternatives. DONE is NOT among
	// them since 0229: the gate that derived it is gone, so it is an ordinary value.
	for _, status := range []string{"IN_PROGRESS", "done", ""} {
		out.Reset()
		err := cmdProjectCLI([]string{"update", "proj-1", "--status", status}, strings.NewReader(""), &out)
		if err == nil || !strings.Contains(err.Error(), "--status must be one of") {
			t.Fatalf("project update --status %q = %v", status, err)
		}
	}
	// An empty title is a typo, not an instruction: the server's DTO has MinLength(1).
	out.Reset()
	err = cmdProjectCLI([]string{"update", "proj-1", "--title", "  "}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "--title cannot be empty") {
		t.Fatalf("project update --title '' = %v", err)
	}
	if hit {
		t.Fatal("an invalid project update reached the server")
	}
}

func TestProjectUpdatePropagatesTheServerError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"statusCode":404,"message":"project not found"}`))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"update", "someone-elses-project", "--status", "CANCELLED", "--json"}, strings.NewReader(""), &out)
	if err == nil {
		t.Fatal("a 404 project update reported success")
	}
	if !strings.Contains(err.Error(), "update project") || !strings.Contains(err.Error(), "404") {
		t.Fatalf("project update error = %v", err)
	}
	if out.Len() != 0 {
		t.Fatalf("project update printed a body for a failed write: %q", out.String())
	}
}

// The session the CLI ran in reaches the server as context, which is what lets the new project
// remember where its coordinator is to be opened. Verbatim: the runner injects ORBIT_SESSION_ID
// already spelled base62 (that is the spelling everything a model can see uses), and the server
// decodes it — a CLI that re-spelled it here would produce an id neither end recognises.
func TestProjectCreateCarriesTheSessionItRanIn(t *testing.T) {
	var session, method, path string
	var body map[string]interface{}
	coordinatorInstructions := "你现在是这个项目的协调会话，不是用来替它干活的。"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Inside a session the create asks first; answer yes so what is recorded is the write.
		if strings.Contains(r.URL.Path, "/approvals") {
			_, _ = w.Write([]byte(`{"id":"ap1","status":"ALLOWED"}`))
			return
		}
		method, path = r.Method, r.URL.Path
		session = r.Header.Get("X-Orbit-Session-Id")
		_ = json.NewDecoder(r.Body).Decode(&body)
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"coordinatorInstructions": coordinatorInstructions,
			"id":                      "proj-2",
			"title":                   "Crawl",
		})
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "343dlzsYWKo5z8l2M8tsB")

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"create", "--title", "Crawl"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("project create: %v", err)
	}
	if method != http.MethodPost || path != "/api/runner/projects" {
		t.Fatalf("project create hit %s %s", method, path)
	}
	if session != "343dlzsYWKo5z8l2M8tsB" {
		t.Fatalf("project create session header = %q", session)
	}
	// The session is context, never content: a workspace in the body would be this process's own
	// claim about where a coordinator should run, and the server does not accept one.
	if len(body) != 1 || body["title"] != "Crawl" {
		t.Fatalf("project create body = %#v", body)
	}
	if !strings.Contains(out.String(), coordinatorInstructions) {
		t.Fatalf("project create dropped coordinator instructions: %q", out.String())
	}
}

// A launchd/cron bridge belongs to no session and has no workspace to inherit. The header has to
// be ABSENT rather than empty: an empty one is a session id the server would look up and refuse,
// turning a legitimate headless create into a 403.
func TestProjectCreateHeadlessSendsNoSessionHeader(t *testing.T) {
	sawSessionHeader := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, sawSessionHeader = r.Header["X-Orbit-Session-Id"]
		_, _ = w.Write([]byte(projectCreatedJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "")

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"create", "--title", "Nightly sweep"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("project create: %v", err)
	}
	if sawSessionHeader {
		t.Fatal("a headless project create sent a session header")
	}
}

// A shell that exports ORBIT_SESSION_ID from something empty leaves whitespace, which is not a
// session — and padding around a real id is not a different id.
func TestProjectCreateTrimsTheSessionFromTheEnvironment(t *testing.T) {
	for _, tc := range []struct{ env, want string }{
		{"  sess-1  ", "sess-1"},
		{"   ", ""},
	} {
		var session string
		sawSessionHeader := true
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.Contains(r.URL.Path, "/approvals") {
				_, _ = w.Write([]byte(`{"id":"ap1","status":"ALLOWED"}`))
				return
			}
			session = r.Header.Get("X-Orbit-Session-Id")
			_, sawSessionHeader = r.Header["X-Orbit-Session-Id"]
			_, _ = w.Write([]byte(projectCreatedJSON))
		}))

		configureCLITestRunner(t, srv.URL)
		t.Setenv("ORBIT_SESSION_ID", tc.env)

		var out bytes.Buffer
		if err := cmdProjectCLI([]string{"create", "--title", "Crawl"}, strings.NewReader(""), &out); err != nil {
			t.Fatalf("project create %q: %v", tc.env, err)
		}
		srv.Close()
		if session != tc.want {
			t.Fatalf("ORBIT_SESSION_ID=%q sent session header %q, want %q", tc.env, session, tc.want)
		}
		if tc.want == "" && sawSessionHeader {
			t.Fatalf("ORBIT_SESSION_ID=%q sent an empty session header instead of none", tc.env)
		}
	}
}

// Reading, revising and deleting a project are not "where am I" questions. A coordinator default
// is settled when the project is created; none of these requests may reinterpret the calling
// session as a coordinator binding.
func TestProjectReadUpdateAndDeleteCarryNoSession(t *testing.T) {
	for _, tc := range []struct {
		name string
		argv []string
	}{
		{"get", []string{"get", "proj-1", "--json"}},
		{"update", []string{"update", "proj-1", "--status", "CANCELLED", "--json"}},
		{"delete", []string{"delete", "proj-1", "--json"}},
	} {
		sawSessionHeader := true
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, sawSessionHeader = r.Header["X-Orbit-Session-Id"]
			_, _ = w.Write([]byte(projectDetailJSON))
		}))

		configureCLITestRunner(t, srv.URL)
		t.Setenv("ORBIT_SESSION_ID", "sess-1")

		var out bytes.Buffer
		if err := cmdProjectCLI(tc.argv, strings.NewReader(""), &out); err != nil {
			t.Fatalf("project %s: %v", tc.name, err)
		}
		srv.Close()
		if sawSessionHeader {
			t.Fatalf("project %s sent a session header", tc.name)
		}
	}
}

// Whoever reads the help or the capability document is deciding whether a project they create can
// be coordinated. The old text said it "holds no tasks yet" and stopped there, which read as "so
// there is nothing to coordinate from" — the exact belief that produced the file-a-task-first
// workaround.
func TestProjectCreateHelpStatesTheCoordinatorDefault(t *testing.T) {
	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"create", "--help"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("project create --help: %v", err)
	}
	for _, want := range []string{"coordinator", "session", "headless"} {
		if !strings.Contains(strings.ToLower(out.String()), want) {
			t.Fatalf("project create help does not mention %q:\n%s", want, out.String())
		}
	}

	var found bool
	for _, cmd := range projectCLICapabilities {
		if cmd.Tool != "project_create" {
			continue
		}
		found = true
		for _, want := range []string{"coordinator", "session", "headless"} {
			if !strings.Contains(strings.ToLower(cmd.Description), want) {
				t.Fatalf("project_create capability description does not mention %q: %q", want, cmd.Description)
			}
		}
	}
	if !found {
		t.Fatal("project_create is missing from the capability document")
	}
}

// The project write help names the ONE authoring shape there is, and nothing that no longer
// exists: 0229 removed the legacy prose input, its parser and its flags together.
func TestProjectWriteHelpNamesOnlyTheStructuredAuthoringShape(t *testing.T) {
	for _, action := range []string{"create", "update"} {
		var out bytes.Buffer
		if err := cmdProjectCLI([]string{action, "--help"}, strings.NewReader(""), &out); err != nil {
			t.Fatalf("project %s --help: %v", action, err)
		}
		text := out.String()
		if !strings.Contains(text, "--acceptance-criteria-items") {
			t.Fatalf("project %s help does not name the structured shape:\n%s", action, text)
		}
		if strings.Contains(text, "--acceptance-criteria TEXT") ||
			strings.Contains(text, "--clear-acceptance-criteria") {
			t.Fatalf("project %s help still advertises the removed legacy write:\n%s", action, text)
		}
	}

	for _, command := range projectCLICapabilities {
		if command.Tool != "project_create" && command.Tool != "project_update" {
			continue
		}
		joined := strings.Join(command.Arguments, " ")
		if strings.Contains(joined, "--acceptance-criteria <") ||
			strings.Contains(joined, "--clear-acceptance-criteria") {
			t.Fatalf("%s capability still advertises the removed legacy write: %#v", command.Tool, command.Arguments)
		}
		if !strings.Contains(command.Description, "verificationMethod") {
			t.Fatalf("%s capability does not describe the structured shape: %q", command.Tool, command.Description)
		}
	}
}

// ── `orbit project status` (contract AC10, unit 20) ───────────────────────────────────────────

// No id, no request. The task commands default to ORBIT_TASK_ID; there is no ORBIT_PROJECT_ID and
// guessing one would read a different project than the caller meant.
func TestProjectStatusRequiresAnID(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("project status without an id reached the server")
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"status"}, strings.NewReader(""), &out); err == nil {
		t.Fatal("project status without an id was accepted")
	}
}

// ── The compare-and-swap fence on `orbit project update` ──────────────────────────────────────

func TestProjectUpdateSendsTheExpectedConfigRevision(t *testing.T) {
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI(
		[]string{"update", "proj-1", "--title", "Crawl", "--expected-config-revision", "7"},
		strings.NewReader(""), &out)
	if err != nil {
		t.Fatalf("project update: %v", err)
	}
	// A string on the wire, not a number: configRevision is a bigint served as decimal text, and a
	// JSON number would stop being able to tell two revisions apart past 2^53 — which is exactly
	// the comparison the fence exists to make.
	if body["expectedConfigRevision"] != "7" {
		t.Fatalf("update body = %#v", body)
	}
}

// The fence names nothing to write, so an invocation carrying only it is the no-op the command
// already refuses. Accepting it would send a request that changes nothing and report success.
func TestProjectUpdateRefusesAFenceWithNoFields(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("an update with no fields reached the server")
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	err := cmdProjectCLI(
		[]string{"update", "proj-1", "--expected-config-revision", "7"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "no fields to update") {
		t.Fatalf("update with only a fence = %v", err)
	}
}

func TestProjectUpdateRejectsANonDecimalRevision(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("a malformed fence reached the server")
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	for _, bad := range []string{"", "7.0", "-1", "seven", "0x7", "999999999999999999999"} {
		var out bytes.Buffer
		err := cmdProjectCLI(
			[]string{"update", "proj-1", "--title", "Crawl", "--expected-config-revision", bad},
			strings.NewReader(""), &out)
		if err == nil {
			t.Fatalf("--expected-config-revision %q was accepted", bad)
		}
	}
}

// Omitting it keeps the behaviour every existing script has: the write goes as it always did.
func TestProjectUpdateWithoutAFenceSendsNoSuchField(t *testing.T) {
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"update", "proj-1", "--title", "Crawl"},
		strings.NewReader(""), &out); err != nil {
		t.Fatalf("project update: %v", err)
	}
	if _, present := body["expectedConfigRevision"]; present {
		t.Fatalf("update body carried a fence nobody asked for: %#v", body)
	}
}

// ── ensure-coordinator ────────────────────────────────────────────────────────────────────────

// The reuse answer and the rotation answer, as the server writes them. The second is what a caller
// reads to know a conversation was left behind, so the CLI may not reshape either one.
const (
	ensureCoordinatorReuseJSON   = `{"sessionId":"343dlzsYWKo5z8l2M8tsC","created":false,"workspaceId":"ws-1"}`
	ensureCoordinatorRotatedJSON = `{"sessionId":"343dlzsYWKo5z8l2M8tsC","created":true,"workspaceId":"ws-1",` +
		`"replacedSessionId":"343dlzsYWKo5z8l2M8tsB","replaceReason":"RUNNER_OFFLINE"}`
	ensureCoordinatorRequiredAction = "rebind this project’s coordination workspace (or restore/enable " +
		"the one it names), then open the coordinator again"
)

// ensureCoordinatorSession is the context this door has and the only one it has: a live session
// with orchestration on, the same pair of facts `session send` sends with.
func ensureCoordinatorSession(t *testing.T, sessionID string) {
	t.Helper()
	t.Setenv(envMCPOrchestration, "true")
	t.Setenv("ORBIT_SESSION_ID", sessionID)
	t.Setenv(envOrchestrationToken, "session-token")
	t.Setenv("ORBIT_SERVICE_TOKEN", "")
}

// One POST to the ensure route, with the calling session and its credential — the header is not a
// field here: it is what makes the ask the caller's, and the server refuses without it.
func TestProjectEnsureCoordinatorPostsTheEnsureRouteAsTheCallingSession(t *testing.T) {
	var method, path, session, token, body string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		session = r.Header.Get("X-Orbit-Session-Id")
		token = r.Header.Get("X-Orbit-Session-Token")
		b, _ := io.ReadAll(r.Body)
		body = string(b)
		_, _ = w.Write([]byte(ensureCoordinatorReuseJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsB")

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"ensure-coordinator", "343dlzsYWKo5z8l2M8tsA", "--json"},
		strings.NewReader(""), &out)
	if err != nil {
		t.Fatalf("project ensure-coordinator: %v", err)
	}
	// POST, not a GET of the project: this is the one project door that may OPEN a conversation, and
	// the base62 id reaches the server verbatim — it decodes it, and a re-spelling here would match
	// no project at all.
	if method != http.MethodPost || path != "/api/runner/projects/343dlzsYWKo5z8l2M8tsA/coordinator/ensure" {
		t.Fatalf("project ensure-coordinator hit %s %s", method, path)
	}
	if session != "343dlzsYWKo5z8l2M8tsB" {
		t.Fatalf("project ensure-coordinator session header = %q", session)
	}
	if token != "session-token" {
		t.Fatalf("project ensure-coordinator credential header = %q", token)
	}
	// No body: §7.5 freezes a rotation as "the SESSION is replaced; the agent and the workspace are
	// not", so there is nothing to name here that the server's own delegation does not decide.
	if strings.TrimSpace(body) != "" {
		t.Fatalf("project ensure-coordinator sent a body: %q", body)
	}
	// created:false is the whole answer a caller needs — this session is the one to send to — and it
	// goes through exactly as the server wrote it.
	if out.String() != ensureCoordinatorReuseJSON+"\n" {
		t.Fatalf("project ensure-coordinator output = %q, want %q", out.String(), ensureCoordinatorReuseJSON)
	}
}

// A rotation says what it left behind. Without these two fields the caller cannot tell a
// replacement from a first-ever coordinator, and one of those is a conversation it just ended.
func TestProjectEnsureCoordinatorPrintsWhatAReplacementLeftBehind(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(ensureCoordinatorRotatedJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsD")

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"ensure-coordinator", "proj-1", "--json"},
		strings.NewReader(""), &out); err != nil {
		t.Fatalf("project ensure-coordinator: %v", err)
	}
	var got map[string]interface{}
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatalf("project ensure-coordinator output is not JSON: %v\n%s", err, out.String())
	}
	if got["created"] != true || got["replacedSessionId"] != "343dlzsYWKo5z8l2M8tsB" ||
		got["replaceReason"] != "RUNNER_OFFLINE" {
		t.Fatalf("project ensure-coordinator output = %#v", got)
	}
}

// The refusal that stays. COORDINATOR_UNAVAILABLE asks for a PERSON — where a project's
// coordination lives is the account owner's decision — so the CLI fails and prints the code and
// the action, and never an answer of its own.
func TestProjectEnsureCoordinatorFailsAndPrintsTheOwnerAction(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"statusCode":409,"error":"Conflict","code":"COORDINATOR_UNAVAILABLE",` +
			`"message":"its coordination workspace is disabled — its coordinator cannot be opened anywhere else",` +
			`"owner":"USER","requiredAction":"` + ensureCoordinatorRequiredAction + `"}`))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsB")

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"ensure-coordinator", "proj-1", "--json"}, strings.NewReader(""), &out)
	if err == nil {
		t.Fatal("a 409 COORDINATOR_UNAVAILABLE reported success")
	}
	for _, want := range []string{"COORDINATOR_UNAVAILABLE", ensureCoordinatorRequiredAction, "USER"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("project ensure-coordinator error does not carry %q: %v", want, err)
		}
	}
	if out.Len() != 0 {
		t.Fatalf("project ensure-coordinator printed a body for a refused call: %q", out.String())
	}
}

// Every precondition is refused before the request, so a call that cannot work is a sentence rather
// than a round trip: no project named, no session to act for, and no orchestration grant to spend
// on a door that opens a conversation.
func TestProjectEnsureCoordinatorRequiresAProjectASessionAndAGrant(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hit = true
		_, _ = w.Write([]byte(ensureCoordinatorReuseJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsB")
	err := cmdProjectCLI([]string{"ensure-coordinator", "--json"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "project id is required") {
		t.Fatalf("project ensure-coordinator without an id = %v", err)
	}

	t.Setenv("ORBIT_SESSION_ID", "")
	err = cmdProjectCLI([]string{"ensure-coordinator", "proj-1", "--json"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "ORBIT_SESSION_ID") {
		t.Fatalf("a headless project ensure-coordinator = %v", err)
	}

	ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsB")
	t.Setenv(envMCPOrchestration, "0")
	err = cmdProjectCLI([]string{"ensure-coordinator", "proj-1", "--json"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), orchestrationOffMsg) {
		t.Fatalf("a project ensure-coordinator without the grant = %v", err)
	}
	if hit {
		t.Fatal("a project ensure-coordinator that cannot work reached the server")
	}
}

// The two doors travel together. `orbit capabilities` is what an agent reads to find the CLI one,
// and it takes each command's schema from the MCP descriptor — so this command is advertised
// exactly where its tool is offered, and never as a capability with nothing behind it.
func TestProjectEnsureCoordinatorIsAdvertisedWhereItsToolIsOffered(t *testing.T) {
	for _, orchestration := range []bool{true, false} {
		t.Run(fmt.Sprintf("orchestration=%v", orchestration), func(t *testing.T) {
			t.Setenv("ORBIT_HOME", t.TempDir())
			t.Setenv("ORBIT_SESSION_ID", "session-1")
			t.Setenv("ORBIT_AGENT_ID", "")
			t.Setenv("ORBIT_TASK_ID", "")
			t.Setenv("ORBIT_SERVICE_TOKEN", "")
			if orchestration {
				t.Setenv(envMCPOrchestration, "1")
			} else {
				t.Setenv(envMCPOrchestration, "0")
			}

			var out bytes.Buffer
			if err := cmdCapabilitiesCLI([]string{"--json"}, &out); err != nil {
				t.Fatal(err)
			}
			var doc cliCapabilitiesDocument
			if err := json.Unmarshal(out.Bytes(), &doc); err != nil {
				t.Fatalf("capabilities output is not JSON: %v\n%s", err, out.String())
			}
			var advertised *cliCapability
			for i := range doc.Capabilities {
				if doc.Capabilities[i].ID == "project_ensure_coordinator" {
					advertised = &doc.Capabilities[i]
				}
			}
			if (advertised != nil) != orchestration {
				t.Fatalf("advertised with orchestration=%v: %v", orchestration, advertised != nil)
			}
			if advertised != nil && advertised.MCPInputSchema == nil {
				t.Fatal("the advertised command carries no MCP schema to act on")
			}
		})
	}
}

// ── send ──────────────────────────────────────────────────────────────────────────────────────

// The two answers the delivery door gives, as the server writes them: the conversation the message
// went to, and — only when this call rotated to reach it — what it left behind. A caller reads
// these to tell "delivered to the coordinator that was there" from "delivered to the one opened in
// its place", so the CLI may not reshape either.
const (
	projectSendDeliveredJSON = `{"sessionId":"343dlzsYWKo5z8l2M8tsC","created":false,"workspaceId":"ws-1",` +
		`"turn":{"clientTurnId":"turn-1"}}`
	projectSendRotatedJSON = `{"sessionId":"343dlzsYWKo5z8l2M8tsC","created":true,"workspaceId":"ws-1",` +
		`"replacedSessionId":"343dlzsYWKo5z8l2M8tsB","replaceReason":"RUNNER_OFFLINE",` +
		`"turn":{"clientTurnId":"turn-1"}}`
)

// One POST to the coordinator-messages route, as the calling session. The project is the ADDRESS —
// never a session id in the body — which is the whole reason this command exists beside
// ensure-coordinator: the conversation is resolved at the moment of delivery, so a rotation between
// two calls cannot send the message to a reader instead of to the project.
func TestProjectSendPostsTheCoordinatorMessagesRouteAsTheCallingSession(t *testing.T) {
	var method, path, session, token, raw string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		session = r.Header.Get("X-Orbit-Session-Id")
		token = r.Header.Get("X-Orbit-Session-Token")
		b, _ := io.ReadAll(r.Body)
		raw = string(b)
		_, _ = w.Write([]byte(projectSendDeliveredJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	// The same context the other delivery has: a live session with orchestration on and the
	// credential the runner injected.
	ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsB")

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"send", "343dlzsYWKo5z8l2M8tsA", "--message", "the shard is red", "--json"},
		strings.NewReader(""), &out)
	if err != nil {
		t.Fatalf("project send: %v", err)
	}
	if method != http.MethodPost || path != "/api/runner/projects/343dlzsYWKo5z8l2M8tsA/coordinator/messages" {
		t.Fatalf("project send hit %s %s", method, path)
	}
	if session != "343dlzsYWKo5z8l2M8tsB" {
		t.Fatalf("project send session header = %q", session)
	}
	if token != "session-token" {
		t.Fatalf("project send credential header = %q", token)
	}
	// The body carries the message and the key drawn for this call, nothing else: an id here would
	// be a conversation named by the caller, which is exactly the snapshot this door refuses to take.
	var body map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &body); err != nil {
		t.Fatalf("project send body is not JSON: %v\n%s", err, raw)
	}
	takeDrawnKey(t, body)
	if len(body) != 1 || body["message"] != "the shard is red" {
		t.Fatalf("project send body = %#v", body)
	}
	// The result is the server's document, so a model reads created / replacedSessionId /
	// replaceReason without the command having an opinion about them.
	if out.String() == "" {
		t.Fatal("project send printed nothing")
	}
	var got map[string]interface{}
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatalf("project send output is not JSON: %v\n%s", err, out.String())
	}
	if got["created"] != false || got["sessionId"] != "343dlzsYWKo5z8l2M8tsC" {
		t.Fatalf("project send output = %#v", got)
	}
}

// The rotation answer is what tells a caller a conversation was replaced to take its message, and
// it travels whole — a delivery reported as `created: false` would hide the one thing this door
// exists to make visible.
func TestProjectSendPrintsWhatTheDeliveryResolved(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(projectSendRotatedJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsB")

	var out bytes.Buffer
	if err := cmdProjectCLI([]string{"send", "343dlzsYWKo5z8l2M8tsA", "--message", "shard 4 lost", "--json"},
		strings.NewReader(""), &out); err != nil {
		t.Fatalf("project send: %v", err)
	}
	var got map[string]interface{}
	if err := json.Unmarshal(out.Bytes(), &got); err != nil {
		t.Fatalf("project send output is not JSON: %v\n%s", err, out.String())
	}
	if got["created"] != true || got["replacedSessionId"] != "343dlzsYWKo5z8l2M8tsB" ||
		got["replaceReason"] != "RUNNER_OFFLINE" {
		t.Fatalf("project send output = %#v", got)
	}
}

// --message-file - is the same message through stdin, for a body a shell would mangle.
func TestProjectSendReadsTheMessageFromStdin(t *testing.T) {
	var raw string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		raw = string(b)
		_, _ = w.Write([]byte(projectSendDeliveredJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsB")

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"send", "proj-1", "--message-file", "-", "--json"},
		strings.NewReader("line one\nline two with \"quotes\"\n"), &out)
	if err != nil {
		t.Fatalf("project send: %v", err)
	}
	var body map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &body); err != nil {
		t.Fatalf("project send body is not JSON: %v\n%s", err, raw)
	}
	if body["message"] != "line one\nline two with \"quotes\"\n" {
		t.Fatalf("project send sent %#v", body["message"])
	}
}

// --client-turn-id is what makes a retry safe: the key the message is written under travels exactly
// as it was given, beside the message, so a call whose answer was lost can be repeated with it and
// get the same turn back instead of a second copy.
func TestProjectSendCarriesTheClientTurnId(t *testing.T) {
	var raw string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		raw = string(b)
		_, _ = w.Write([]byte(projectSendDeliveredJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsB")

	const key = "shard-4:Retry/7f3a"
	var out bytes.Buffer
	err := cmdProjectCLI([]string{"send", "343dlzsYWKo5z8l2M8tsA", "--message", "the shard is red",
		"--client-turn-id", key, "--json"}, strings.NewReader(""), &out)
	if err != nil {
		t.Fatalf("project send: %v", err)
	}
	var body map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &body); err != nil {
		t.Fatalf("project send body is not JSON: %v\n%s", err, raw)
	}
	if len(body) != 2 || body["message"] != "the shard is red" || body["clientTurnId"] != key {
		t.Fatalf("project send body = %#v", body)
	}
}

// Without a key the command draws one for this call and prints it, so a lost answer can be replayed
// under it. An empty or blank --client-turn-id is no key either, exactly as for `session send`: it
// is never sent as "", which the route would refuse (it floors the field at one character).
func TestProjectSendDrawsAClientTurnIdWhenNoneIsGiven(t *testing.T) {
	for _, tc := range []struct {
		name string
		args []string
	}{
		{"omitted", nil},
		{"empty", []string{"--client-turn-id", ""}},
		{"blank", []string{"--client-turn-id", "   "}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var raw string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				b, _ := io.ReadAll(r.Body)
				raw = string(b)
				// The route answers with turn.clientTurnId, the key the message was written under. This
				// one mints none and answers with exactly the key it was sent, so a key the command
				// made up — an empty one included — would come back out in what it prints.
				var req map[string]interface{}
				_ = json.Unmarshal(b, &req)
				resp := map[string]interface{}{"sessionId": "343dlzsYWKo5z8l2M8tsC", "created": false, "workspaceId": "ws-1"}
				if key, sent := req["clientTurnId"]; sent {
					resp["turn"] = map[string]interface{}{"clientTurnId": key}
				}
				_ = json.NewEncoder(w).Encode(resp)
			}))
			defer srv.Close()

			configureCLITestRunner(t, srv.URL)
			ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsB")

			args := append([]string{"send", "343dlzsYWKo5z8l2M8tsA", "--message", "the shard is red"}, tc.args...)
			var out bytes.Buffer
			if err := cmdProjectCLI(append(args, "--json"), strings.NewReader(""), &out); err != nil {
				t.Fatalf("project send: %v", err)
			}
			var body map[string]interface{}
			if err := json.Unmarshal([]byte(raw), &body); err != nil {
				t.Fatalf("project send body is not JSON: %v\n%s", err, raw)
			}
			key := takeDrawnKey(t, body)
			if key == "" || len(body) != 1 || body["message"] != "the shard is red" {
				t.Fatalf("project send body = %#v", body)
			}
			if !strings.Contains(out.String(), `"clientTurnId":"`+key+`"`) {
				t.Fatalf("project send printed %q, without the key %s", out.String(), key)
			}
		})
	}
}

// The refusal that asks for a PERSON travels whole, action included: an agent that read only "409"
// would retry the one thing this door exists to stop it retrying.
func TestProjectSendFailsAndPrintsTheOwnerAction(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"statusCode":409,"error":"Conflict","code":"COORDINATOR_UNAVAILABLE",` +
			`"message":"its coordination workspace is disabled — its coordinator cannot be opened anywhere else",` +
			`"owner":"USER","requiredAction":"` + ensureCoordinatorRequiredAction + `"}`))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)
	ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsB")

	var out bytes.Buffer
	err := cmdProjectCLI([]string{"send", "proj-1", "--message", "still there?", "--json"},
		strings.NewReader(""), &out)
	if err == nil {
		t.Fatal("a refused project send reported success")
	}
	for _, want := range []string{"COORDINATOR_UNAVAILABLE", ensureCoordinatorRequiredAction, "USER"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("project send error does not carry %q: %v", want, err)
		}
	}
	if out.String() != "" {
		t.Fatalf("project send printed a body for a refused call: %q", out.String())
	}
}

// Every precondition is refused before the request, so a call that cannot work is a sentence rather
// than a round trip: no project named, no message to deliver, no session to deliver FROM, and no
// orchestration grant to spend on a door that may open a conversation.
func TestProjectSendRequiresAProjectAMessageASessionAndAGrant(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hit = true
		_, _ = w.Write([]byte(projectSendDeliveredJSON))
	}))
	defer srv.Close()

	configureCLITestRunner(t, srv.URL)

	var out bytes.Buffer
	ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsB")
	err := cmdProjectCLI([]string{"send", "--message", "hello", "--json"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "project id is required") {
		t.Fatalf("project send without an id = %v", err)
	}

	err = cmdProjectCLI([]string{"send", "proj-1", "--json"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "--message or --message-file - is required") {
		t.Fatalf("project send without a message = %v", err)
	}
	// An empty message is not a message: the server's own floor is MinLength(1), and a blank turn
	// would wake a coordinator to read nothing.
	err = cmdProjectCLI([]string{"send", "proj-1", "--message", "   ", "--json"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "--message or --message-file - is required") {
		t.Fatalf("project send with a blank message = %v", err)
	}
	// Both spellings at once is the same stdin read twice, as everywhere else a --*-file flag
	// exists beside its direct form.
	err = cmdProjectCLI([]string{"send", "proj-1", "--message", "hi", "--message-file", "-", "--json"},
		strings.NewReader("hi"), &out)
	if err == nil || !strings.Contains(err.Error(), "cannot be used together") {
		t.Fatalf("project send with both message forms = %v", err)
	}

	t.Setenv("ORBIT_SESSION_ID", "")
	err = cmdProjectCLI([]string{"send", "proj-1", "--message", "hi", "--json"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), "ORBIT_SESSION_ID") {
		t.Fatalf("a headless project send = %v", err)
	}

	ensureCoordinatorSession(t, "343dlzsYWKo5z8l2M8tsB")
	t.Setenv(envMCPOrchestration, "0")
	err = cmdProjectCLI([]string{"send", "proj-1", "--message", "hi", "--json"}, strings.NewReader(""), &out)
	if err == nil || !strings.Contains(err.Error(), orchestrationOffMsg) {
		t.Fatalf("a project send without the grant = %v", err)
	}
	if hit {
		t.Fatal("a project send that cannot work reached the server")
	}
}

// The two doors travel together, exactly as the ensure pair does: `orbit capabilities` takes each
// command's schema from the MCP descriptor, so this is advertised where its tool is offered and
// never as a capability with nothing behind it.
func TestProjectSendIsAdvertisedWhereItsToolIsOffered(t *testing.T) {
	for _, orchestration := range []bool{true, false} {
		t.Run(fmt.Sprintf("orchestration=%v", orchestration), func(t *testing.T) {
			t.Setenv("ORBIT_HOME", t.TempDir())
			t.Setenv("ORBIT_SESSION_ID", "session-1")
			t.Setenv("ORBIT_AGENT_ID", "")
			t.Setenv("ORBIT_TASK_ID", "")
			t.Setenv("ORBIT_SERVICE_TOKEN", "")
			if orchestration {
				t.Setenv(envMCPOrchestration, "1")
			} else {
				t.Setenv(envMCPOrchestration, "0")
			}

			var out bytes.Buffer
			if err := cmdCapabilitiesCLI([]string{"--json"}, &out); err != nil {
				t.Fatal(err)
			}
			var doc cliCapabilitiesDocument
			if err := json.Unmarshal(out.Bytes(), &doc); err != nil {
				t.Fatalf("capabilities output is not JSON: %v\n%s", err, out.String())
			}
			var advertised *cliCapability
			for i := range doc.Capabilities {
				if doc.Capabilities[i].ID == "project_send" {
					advertised = &doc.Capabilities[i]
				}
			}
			if (advertised != nil) != orchestration {
				t.Fatalf("advertised with orchestration=%v: %v", orchestration, advertised != nil)
			}
			if advertised == nil {
				return
			}
			if advertised.MCPInputSchema == nil {
				t.Fatal("the advertised command carries no MCP schema to act on")
			}
			props, _ := advertised.MCPInputSchema["properties"].(map[string]interface{})
			for _, field := range []string{"projectId", "message"} {
				if _, ok := props[field]; !ok {
					t.Fatalf("project_send schema has no %s: %#v", field, advertised.MCPInputSchema)
				}
			}
		})
	}
}
