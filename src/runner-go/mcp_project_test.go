package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// project_get rides no gate: reading the goal you are working towards is not an orchestration
// power, and the session that most needs it — a project coordinator — has no session_* tools.
func TestMCPProjectGetIsPartOfTheBaseTools(t *testing.T) {
	tools := toolDescriptors(false, false)
	if !hasMCPTool(tools, "project_get") {
		t.Fatal("project_get missing from the base tools")
	}
	props := mcpToolProps(tools, "project_get")
	projectID, _ := props["projectId"].(map[string]interface{})
	if projectID["type"] != "string" {
		t.Fatalf("project_get projectId schema = %#v", props["projectId"])
	}
	// One input, and it is required: there is no current-project env to default to.
	if len(props) != 1 {
		t.Fatalf("project_get properties = %#v", props)
	}
	for _, tool := range tools {
		if tool["name"] != "project_get" {
			continue
		}
		schema, _ := tool["inputSchema"].(map[string]interface{})
		required, _ := schema["required"].([]string)
		if len(required) != 1 || required[0] != "projectId" {
			t.Fatalf("project_get required = %#v", schema["required"])
		}
	}
	// The tool is only useful if the model can tell it from task_list; the description has to say
	// what it returns and what it deliberately does not.
	for _, tool := range tools {
		if tool["name"] != "project_get" {
			continue
		}
		description, _ := tool["description"].(string)
		for _, want := range []string{"acceptanceCriteria", "instructions", "task_list"} {
			if !strings.Contains(description, want) {
				t.Fatalf("project_get description does not mention %q: %q", want, description)
			}
		}
	}
}

func TestMCPProjectGetReadsTheRunnerProjectRoute(t *testing.T) {
	var method, path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("project_get", map[string]interface{}{"projectId": "proj-1"})
	if res["isError"] == true {
		t.Fatalf("project_get returned an error: %#v", res["content"])
	}
	if method != http.MethodGet || path != "/api/runner/projects/proj-1" {
		t.Fatalf("project_get hit %s %s", method, path)
	}
	// The payload reaches the model whole — goal, acceptance criteria, instructions and tallies.
	content, _ := res["content"].([]map[string]interface{})
	text, _ := content[0]["text"].(string)
	for _, want := range []string{"Index the corpus", "Every shard reported", "tasksByStatus"} {
		if !strings.Contains(text, want) {
			t.Fatalf("project_get result does not carry %q: %q", want, text)
		}
	}
}

func TestMCPProjectGetRequiresAProjectID(t *testing.T) {
	mcp := &mcpServer{taskID: "task-1", t: NewTransport("http://127.0.0.1:1", "tok")}
	res := mcp.callTool("project_get", map[string]interface{}{})
	if res["isError"] != true {
		t.Fatalf("project_get without an id isError = %#v", res["isError"])
	}
	content, _ := res["content"].([]map[string]interface{})
	if len(content) == 0 || !strings.Contains(content[0]["text"].(string), "projectId is required") {
		t.Fatalf("project_get without an id result = %#v", res)
	}
}

func TestMCPProjectGetReportsTheServerError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"statusCode":404,"message":"project not found"}`))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("project_get", map[string]interface{}{"projectId": "proj-1"})
	if res["isError"] != true {
		t.Fatalf("a 404 project read isError = %#v", res["isError"])
	}
	content, _ := res["content"].([]map[string]interface{})
	text, _ := content[0]["text"].(string)
	if !strings.Contains(text, "get project failed") || !strings.Contains(text, "404") {
		t.Fatalf("project_get 404 result = %q", text)
	}
}

func containsString(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func TestMCPProjectIDCannotEscapeTheProjectRoute(t *testing.T) {
	mcp := &mcpServer{t: NewTransport("http://127.0.0.1:1", "tok")}
	for _, id := range []string{"../sessions", "..%2Fsessions", "a/b"} {
		res := mcp.callTool("project_get", map[string]interface{}{"projectId": id})
		if res["isError"] != true {
			t.Fatalf("project_get(%q) isError = %#v", id, res["isError"])
		}
		content, _ := res["content"].([]map[string]interface{})
		if len(content) == 0 || !strings.Contains(content[0]["text"].(string), "single safe path segment") {
			t.Fatalf("project_get(%q) result = %#v", id, res)
		}
	}
}

// The project surface is closed over this explicit tool list. Listing projects, opening a coordinator
// and triggering a coordination run stay the human's door, so another tool appearing here is a
// decision somebody makes rather than something a refactor adds.
//
// project_status joined in unit 20 (contract AC10) and is a READ. The manual trigger that shipped
// beside it deliberately did not: enqueuing a signal attributed to USER is how a person drives a
// MANUAL project, so an agent able to do it would be driving its own coordinator.
//
// project_ensure_coordinator is the one exception to "no agent door opens a coordinator", and a
// narrow one: it opens a replacement ONLY where the standing conversation can no longer be handed a
// message, and hands anything that can receive straight back untouched. It rides the orchestration
// gate rather than sitting with the tools above, because the route behind it spends a live session
// credential — a replacement this caller may not open is a conversation it was never allowed to
// open — so it is offered exactly where the session_* tools are.
//
// project_send is the second project tool on that gate, and it is admitted for the reason it was
// built: ensure answers with a session id, and an id is exactly what a rotation invalidates, so the
// two-call path leaves a window in which the caller's message reaches a reader instead of the
// project. Delivery resolves the conversation at the moment the message is written — rotating only
// when the standing one cannot take it, which is the same rotation ensure performs — so it spends
// the same credential and belongs in the same block. That is a decision, not an inheritance: a
// project tool that appears here without spending orchestration would be one offered under a grant
// it does not use.
//
// The close-redo's D1 (migration 0346) is a decision of the same kind, made the other way: it adds
// NO tool here. Saying that a piece of work produces no code is a fact about the TASK, so it rides
// task_create, task_create_batch and task_update (`codeless`, with `codelessReason` on the edit
// door); and the measurement that lets a zero-commit task's NOTHING_TO_LAND out of its criterion's
// landing is the runner's own, carried on the integration job's result (`sourceOnUpstream`). A
// project-level door for either would let a coordinator exempt work from its criterion without
// touching the task it is exempting, which is the one thing the declaration must not be.
func TestMCPExposesExactlyTheProjectTools(t *testing.T) {
	for _, tc := range []struct {
		tools         []map[string]interface{}
		orchestration bool
	}{
		{toolDescriptors(false, false), false},
		{toolDescriptors(true, true), true},
	} {
		seen := map[string]bool{}
		for _, tool := range tc.tools {
			name, _ := tool["name"].(string)
			if strings.HasPrefix(name, "project_") {
				seen[name] = true
			}
		}
		want := []string{
			"project_get", "project_create",
			"project_update", "project_delete",
			// The agent's read of the integration line: the queue, the generations, the blocking
			// reasons and each candidate's check and merge. Ungated for project_get's reason — it is
			// a READ, and the door that replaces a coordinator querying the production database — and
			// it needs only a session of the project, which is the header the server checks.
			"project_integration_get",
			// What a target branch was observed to contain. Migration 0229 removed the project
			// acceptance JUDGMENT — `project_acceptance`, `project_acceptance_run` and
			// `project_acceptance_verdict` went with the runs and conclusions they read and wrote,
			// and `project_reopen_impact` with the acceptance epoch it previewed. The criteria
			// themselves are authored and read through project_update/project_get.
			"project_merge_evidence",
			// Unit L7: a READ and no write. A coordinator refused CROSS_PROJECT_APPROVAL_REQUIRED is
			// entitled to know what it is waiting on; it is not entitled to answer the crossing
			// (§7 RB2 — the approver is the account owner, never the target project's coordinator).
			"project_crossings",
			// The write project_get's `blockers.open` had no companion for: an agent could read what
			// had stopped its project and had to ask a person to go and click it. It is HERE, rather
			// than beside project_crossings above, because the two are different questions. A
			// crossing is one project signing for another, and nothing an agent is told makes it the
			// other project's owner. A blocker is this project's own wait, and the person it is
			// waiting on is the account owner — who answers `blockerResolveApprovalToolName` before
			// anything is written, which is what keeps this a proposal rather than a self-release.
			"project_blocker_resolve",
			// The coordinator asking the owner to START the project. Ungated like the question it
			// sits beside: asking starts nothing — the owner's press on the start card does — and the
			// server checks the acting session against the project's own coordinator pointer.
			"project_request_start",
			// Its counterpart at the other end, ungated for the same reasons: asking records nothing —
			// the owner's press on the "Is this project done?" card does — and the server checks the
			// acting session against the project's own coordinator pointer.
			"project_request_done",
			// Any session asking the owner to REOPEN a settled project: ungated, it reopens nothing —
			// the owner's press on the card does.
			"project_request_reopen",
			// Recording what the owner ruled (coordinator handoff v2 §2), ungated like the question:
			// it records a fact and starts nothing, and the server checks the acting session against
			// the project's own coordinator pointer and the quote against the turn's owner text.
			"project_ruling_record",
			// Agent-First Landing (§10.3): read-only view of live Landing Candidates, Inspection Plans,
			// step liveness, explicitlySkipped checks, evidence links, and landing receipts.
			"project_landing_get",
		}
		if tc.orchestration {
			want = append(want, "project_ensure_coordinator", "project_send")
		}
		for _, name := range want {
			if !seen[name] {
				t.Fatalf("%s missing from the tools (orchestration=%v)", name, tc.orchestration)
			}
			delete(seen, name)
		}
		if len(seen) != 0 {
			t.Fatalf("unexpected project tools exposed (orchestration=%v): %#v", tc.orchestration, seen)
		}
		// D1's absence from the list above is a decision only while the task doors carry the
		// declaration it would otherwise have been — in every tool set this census reads.
		for _, name := range []string{"task_create", "task_update"} {
			if _, ok := mcpToolProps(tc.tools, name)["codeless"]; !ok {
				t.Fatalf("%s carries no codeless declaration (orchestration=%v)", name, tc.orchestration)
			}
		}
	}
}

// Ungated for the same reason project_get is: the session that most needs to record what a body of
// work is for — a coordinator — has no session_* tools at all.
func TestMCPProjectWritesArePartOfTheBaseTools(t *testing.T) {
	tools := toolDescriptors(false, false)

	createProps := mcpToolProps(tools, "project_create")
	for _, field := range []string{"title", "goal", "instructions"} {
		prop, _ := createProps[field].(map[string]interface{})
		if prop["type"] != "string" {
			t.Fatalf("project_create %s schema = %#v", field, createProps[field])
		}
	}
	createItems, _ := createProps["acceptanceCriteriaItems"].(map[string]interface{})
	if createItems["type"] != "array" || createItems["maxItems"] != maxProjectAcceptanceCriteriaItems {
		t.Fatalf("project_create acceptanceCriteriaItems = %#v", createItems)
	}
	createItem, _ := createItems["items"].(map[string]interface{})
	createItemProps, _ := createItem["properties"].(map[string]interface{})
	// Three properties since migration 0233 took the four wiring fields out of the shape: the
	// assertion, the method that decides it, and the advisory override reason beside them.
	if len(createItemProps) != 3 || createItemProps["text"] == nil ||
		createItemProps["verificationMethod"] == nil ||
		createItemProps["completionCriterionOverrideReason"] == nil {
		t.Fatalf("project_create criterion item = %#v", createItem)
	}
	for _, gone := range []string{"completionCriterion", "acceptanceCommand",
		"acceptanceExpectedExitCode", "evidenceTaskId"} {
		if _, exposed := createItemProps[gone]; exposed {
			t.Fatalf("project_create criterion still offers %s, removed by migration 0233", gone)
		}
	}
	if required, _ := createItem["required"].([]string); strings.Join(required, ",") != "text,verificationMethod" {
		t.Fatalf("project_create criterion required = %#v", createItem["required"])
	}
	if _, exposed := createProps["acceptanceCriteria"]; exposed {
		t.Fatal("project_create exposes legacy acceptanceCriteria as an agent authoring fallback")
	}
	// title, goal, instructions, acceptanceCriteriaItems, workspaceId, requestId — the fifth is where
	// the coordinator opens, the sixth names a repeat of a create whose answer was lost
	// (create_request.go), and they are counted here so a seventh cannot appear unremarked.
	if len(createProps) != 6 {
		t.Fatalf("project_create properties = %#v", createProps)
	}
	if got := mcpToolRequired(t, tools, "project_create"); len(got) != 1 || got[0] != "title" {
		t.Fatalf("project_create required = %#v", got)
	}

	updateProps := mcpToolProps(tools, "project_update")
	// Eight: the seven this tool has always carried, and `integration` — where a project's finished
	// tasks land, which the server refuses from inside a session and accepts at the owner's terminal.
	if len(updateProps) != 8 {
		t.Fatalf("project_update properties = %#v", updateProps)
	}
	// The compare-and-swap fence is a STRING: configRevision is a bigint
	// column served as a decimal string, and a numeric schema would tell a model to round it.
	revisionProp, _ := updateProps["expectedConfigRevision"].(map[string]interface{})
	if revisionProp["type"] != "string" {
		t.Fatalf("project_update expectedConfigRevision type = %#v", revisionProp["type"])
	}
	// The prose fields accept null, and that is not decoration: without it a model following the
	// schema has no way to express "there is no stated goal any more" and would send "" instead.
	for _, field := range []string{"goal", "instructions"} {
		prop, _ := updateProps[field].(map[string]interface{})
		types, _ := prop["type"].([]string)
		if len(types) != 2 || types[0] != "string" || types[1] != "null" {
			t.Fatalf("project_update %s type = %#v", field, prop["type"])
		}
	}
	if _, exposed := updateProps["acceptanceCriteria"]; exposed {
		t.Fatal("project_update exposes legacy acceptanceCriteria as an agent authoring fallback")
	}
	updateItems, _ := updateProps["acceptanceCriteriaItems"].(map[string]interface{})
	if updateItems["type"] != "array" || updateItems["maxItems"] != maxProjectAcceptanceCriteriaItems {
		t.Fatalf("project_update acceptanceCriteriaItems = %#v", updateItems)
	}
	updateItem, _ := updateItems["items"].(map[string]interface{})
	updateItemProps, _ := updateItem["properties"].(map[string]interface{})
	// Four: the create shape's three, plus the stable id only an update may carry.
	if len(updateItemProps) != 4 || updateItemProps["id"] == nil || updateItemProps["text"] == nil ||
		updateItemProps["verificationMethod"] == nil ||
		updateItemProps["completionCriterionOverrideReason"] == nil {
		t.Fatalf("project_update criterion item = %#v", updateItem)
	}
	if required, _ := updateItem["required"].([]string); strings.Join(required, ",") != "text,verificationMethod" {
		t.Fatalf("project_update criterion required = %#v", updateItem["required"])
	}
	// status is a closed request set, and since migration 0229 removed the project acceptance
	// judgment DONE is inside it: nothing derives DONE any more and nothing refuses it, so a
	// schema that still hid it would be describing a gate that no longer exists.
	statusProp, _ := updateProps["status"].(map[string]interface{})
	statusEnum, _ := statusProp["enum"].([]string)
	if strings.Join(statusEnum, ",") != "OPEN,DONE,CANCELLED" {
		t.Fatalf("project_update status enum = %#v", statusProp["enum"])
	}
	if got := mcpToolRequired(t, tools, "project_update"); len(got) != 1 || got[0] != "projectId" {
		t.Fatalf("project_update required = %#v", got)
	}
	deleteProps := mcpToolProps(tools, "project_delete")
	if len(deleteProps) != 1 {
		t.Fatalf("project_delete properties = %#v", deleteProps)
	}
	if got := mcpToolRequired(t, tools, "project_delete"); len(got) != 1 || got[0] != "projectId" {
		t.Fatalf("project_delete required = %#v", got)
	}
	deleteDescription := mcpToolDescription(tools, "project_delete")
	for _, want := range []string{"Permanently", "cannot be undone", "holds tasks", "refused"} {
		if !strings.Contains(deleteDescription, want) {
			t.Fatalf("project_delete description does not mention %q: %q", want, deleteDescription)
		}
	}

	// The descriptions are what a model decides from, so they have to state the scope it writes
	// into and that writing is its call to make — the old wording said these fields were the
	// owner's alone, which is exactly the belief that would stop it recording a goal it was asked
	// for. Nothing may claim they are human-only.
	for _, name := range []string{"project_get", "project_create", "project_update", "project_delete"} {
		description := mcpToolDescription(tools, name)
		if !strings.Contains(description, "account this runner belongs to") {
			t.Fatalf("%s description does not state its owner scope: %q", name, description)
		}
		for _, forbidden := range []string{"Read-only", "human-only", "owner's statement"} {
			if strings.Contains(description, forbidden) {
				t.Fatalf("%s description still claims %q: %q", name, forbidden, description)
			}
		}
	}
	for _, name := range []string{"project_create", "project_update"} {
		if !strings.Contains(mcpToolDescription(tools, name), "authority") {
			t.Fatalf("%s does not tell the model it may write these fields", name)
		}
	}
	for _, name := range []string{"project_create", "project_update"} {
		description := mcpToolDescription(tools, name)
		// "EVIDENCE_JUDGMENT" and "completionCriterion" stood in this list until migration 0233
		// removed both from a project criterion. A description still naming them would be telling
		// a model to send fields that are now refused.
		for _, want := range []string{"user/JWT API", "not an agent fallback", "verificationMethod"} {
			if !strings.Contains(description, want) {
				t.Fatalf("%s does not explain legacy criteria compatibility (%q): %q", name, want, description)
			}
		}
	}
	// The proposal channel is gone and acceptanceCriteriaItems is a write again, so the copy has
	// to say so. A description that still called it a proposal would tell a model the criteria had
	// not changed while the write it just made had already landed — worse than saying nothing.
	property := mcpToolPropertyDescription(t, tools, "project_update", "acceptanceCriteriaItems")
	if !strings.Contains(property, "Whole structured replacement") {
		t.Fatalf("project_update does not say the set is replaced: %q", property)
	}
	// `[]` was documented here as the structured clear, and it is not one: it drops every
	// criterion, and a drop is held like any edit that does not tighten the ruler, with the
	// criteria left in force. Copy that still offered the clear would tell a model it had emptied a
	// standard it is still judged by, so the description and the property both say what `[]` does.
	for _, text := range []string{mcpToolDescription(tools, "project_update"), property} {
		if !strings.Contains(text, "[] drops every criterion rather than clearing the set") {
			t.Fatalf("project_update does not say what [] does to the criteria: %q", text)
		}
		for _, gone := range []string{"[] to clear", "[] clears"} {
			if strings.Contains(text, gone) {
				t.Fatalf("project_update still offers [] as the structured clear (%q): %q", gone, text)
			}
		}
	}
	for _, lie := range []string{"PROPOSAL", "PROPOSING", "approve", "[] is refused"} {
		for _, text := range []string{mcpToolDescription(tools, "project_update"), property} {
			if strings.Contains(text, lie) {
				t.Fatalf("project_update still describes acceptance criteria as a proposal (%q): %q",
					lie, text)
			}
		}
	}
}

func mcpToolRequired(t *testing.T, tools []map[string]interface{}, name string) []string {
	t.Helper()
	for _, tool := range tools {
		if tool["name"] != name {
			continue
		}
		schema, _ := tool["inputSchema"].(map[string]interface{})
		required, _ := schema["required"].([]string)
		return required
	}
	t.Fatalf("%s missing from the tools", name)
	return nil
}

// One input property's own description. The tool-level prose says what the write does; a schema
// property says what the caller may send, and the two can drift apart independently.
func mcpToolPropertyDescription(t *testing.T, tools []map[string]interface{}, name, property string) string {
	t.Helper()
	for _, tool := range tools {
		if tool["name"] != name {
			continue
		}
		schema, _ := tool["inputSchema"].(map[string]interface{})
		properties, _ := schema["properties"].(map[string]interface{})
		field, _ := properties[property].(map[string]interface{})
		description, _ := field["description"].(string)
		return description
	}
	t.Fatalf("%s missing from the tools", name)
	return ""
}

func mcpToolDescription(tools []map[string]interface{}, name string) string {
	for _, tool := range tools {
		if tool["name"] == name {
			description, _ := tool["description"].(string)
			return description
		}
	}
	return ""
}

func TestMCPProjectCreatePostsTheRunnerProjectRoute(t *testing.T) {
	var method, path string
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectCreatedJSON))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("project_create", map[string]interface{}{
		"title":        "Crawl",
		"goal":         "Index the corpus",
		"instructions": "Work shard by shard",
	})
	if res["isError"] == true {
		t.Fatalf("project_create returned an error: %#v", res["content"])
	}
	if method != http.MethodPost || path != "/api/runner/projects" {
		t.Fatalf("project_create hit %s %s", method, path)
	}
	want := map[string]interface{}{
		"title":        "Crawl",
		"goal":         "Index the corpus",
		"instructions": "Work shard by shard",
	}
	if fmt.Sprintf("%v", body) != fmt.Sprintf("%v", want) {
		t.Fatalf("project_create body = %#v", body)
	}
	// The created project reaches the model whole, id included — that id is what task_create then
	// files work under.
	content, _ := res["content"].([]map[string]interface{})
	if text, _ := content[0]["text"].(string); !strings.Contains(text, "proj-2") {
		t.Fatalf("project_create result = %q", text)
	}
}

// Fields the model did not name must not be invented: the server stores blank prose as null, so a
// phantom "" would be recorded as a goal that was stated and left empty.
func TestMCPProjectCreateSendsOnlyWhatWasGiven(t *testing.T) {
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(projectCreatedJSON))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("project_create", map[string]interface{}{"title": "Crawl"})
	if res["isError"] == true {
		t.Fatalf("project_create returned an error: %#v", res["content"])
	}
	if len(body) != 1 || body["title"] != "Crawl" {
		t.Fatalf("project_create body = %#v", body)
	}
}

// Item boundaries and stable ids are data, not prose conventions. Both write tools must carry
// the nested array unchanged; flattening it back into acceptanceCriteria would recreate the
// ambiguity this shape exists to remove.
func TestMCPProjectWritesForwardStructuredAcceptanceItems(t *testing.T) {
	var bodies []map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]interface{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		bodies = append(bodies, body)
		if r.Method == http.MethodPost {
			_, _ = w.Write([]byte(projectCreatedJSON))
			return
		}
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	createItems := []interface{}{
		map[string]interface{}{"text": "Build succeeds", "verificationMethod": "Run npm test"},
		map[string]interface{}{"text": "Image boots", "verificationMethod": "Smoke the image"},
	}
	if res := mcp.callTool("project_create", map[string]interface{}{
		"title": "LFS", "acceptanceCriteriaItems": createItems,
	}); res["isError"] == true {
		t.Fatalf("structured project_create returned an error: %#v", res["content"])
	}
	updateItems := []interface{}{
		map[string]interface{}{"id": "criterion-2", "text": "Image boots", "verificationMethod": "Smoke the image"},
		map[string]interface{}{"id": "criterion-1", "text": "Build succeeds", "verificationMethod": "Run npm test"},
	}
	if res := mcp.callTool("project_update", map[string]interface{}{
		"projectId": "proj-1", "acceptanceCriteriaItems": updateItems,
	}); res["isError"] == true {
		t.Fatalf("structured project_update returned an error: %#v", res["content"])
	}

	if len(bodies) != 2 {
		t.Fatalf("structured project writes = %#v", bodies)
	}
	for index, want := range []interface{}{createItems, updateItems} {
		if got := fmt.Sprintf("%v", bodies[index]["acceptanceCriteriaItems"]); got != fmt.Sprintf("%v", want) {
			t.Fatalf("structured project body %d items = %#v", index, bodies[index])
		}
		if _, legacy := bodies[index]["acceptanceCriteria"]; legacy {
			t.Fatalf("structured project body %d invented legacy criteria: %#v", index, bodies[index])
		}
	}
}

// Migration 0229 removed the legacy `acceptanceCriteria` text from the project API entirely: the
// per-item table is the only representation, and there is no parser left to turn prose into rows.
// A caller that still sends the old key must not have it forwarded as a field the server would
// reject with a validation error naming a shape that no longer exists.
func TestMCPProjectWritesDoNotForwardLegacyAcceptanceCriteria(t *testing.T) {
	var bodies []map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]interface{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		bodies = append(bodies, body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"proj-1"}`))
	}))
	defer srv.Close()
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}

	for _, call := range []struct {
		name string
		args map[string]interface{}
	}{
		{"project_create", map[string]interface{}{"title": "LFS", "acceptanceCriteria": "Build"}},
		{"project_update", map[string]interface{}{"projectId": "proj-1", "acceptanceCriteria": nil, "title": "LFS"}},
	} {
		res := mcp.callTool(call.name, call.args)
		if res["isError"] == true {
			t.Fatalf("%s failed: %#v", call.name, res)
		}
	}
	if len(bodies) != 2 {
		t.Fatalf("expected two requests, got %d", len(bodies))
	}
	for _, body := range bodies {
		if _, present := body["acceptanceCriteria"]; present {
			t.Fatalf("legacy acceptanceCriteria was forwarded: %#v", body)
		}
	}
}

func TestMCPProjectWritesRequireVerificationMethodBeforeHTTP(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hit = true }))
	defer srv.Close()
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}

	for _, call := range []struct {
		name string
		args map[string]interface{}
	}{
		{"project_create", map[string]interface{}{
			"title":                   "LFS",
			"acceptanceCriteriaItems": []interface{}{map[string]interface{}{"text": "Build succeeds"}},
		}},
		{"project_update", map[string]interface{}{
			"projectId": "proj-1",
			"acceptanceCriteriaItems": []interface{}{map[string]interface{}{
				"id": "criterion-1", "text": "Build succeeds", "verificationMethod": "   ",
			}},
		}},
	} {
		res := mcp.callTool(call.name, call.args)
		if res["isError"] != true {
			t.Fatalf("%s accepted a missing method: %#v", call.name, res)
		}
		content, _ := res["content"].([]map[string]interface{})
		if len(content) == 0 || !strings.Contains(content[0]["text"].(string), "verificationMethod") {
			t.Fatalf("%s missing-method result = %#v", call.name, res)
		}
	}
	if hit {
		t.Fatal("a structured project item with no method reached the server")
	}
}

func TestMCPProjectCreateRequiresATitle(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("project_create", map[string]interface{}{"goal": "Index the corpus"})
	if res["isError"] != true {
		t.Fatalf("project_create without a title isError = %#v", res["isError"])
	}
	content, _ := res["content"].([]map[string]interface{})
	if len(content) == 0 || !strings.Contains(content[0]["text"].(string), "title is required") {
		t.Fatalf("project_create without a title result = %#v", res)
	}
	if hit {
		t.Fatal("project_create called the server with no title")
	}
}

func TestMCPProjectDeleteUsesTheGuardedRunnerRoute(t *testing.T) {
	var method, path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("project_delete", map[string]interface{}{"projectId": "proj-1"})
	if res["isError"] == true {
		t.Fatalf("project_delete returned an error: %#v", res["content"])
	}
	if method != http.MethodDelete || path != "/api/runner/projects/proj-1" {
		t.Fatalf("project_delete hit %s %s", method, path)
	}
	content, _ := res["content"].([]map[string]interface{})
	if text, _ := content[0]["text"].(string); !strings.Contains(text, `"ok": true`) {
		t.Fatalf("project_delete result = %q", text)
	}
}

func TestMCPProjectDeleteRequiresASafeProjectID(t *testing.T) {
	mcp := &mcpServer{t: NewTransport("http://127.0.0.1:1", "tok")}
	for _, args := range []map[string]interface{}{{}, {"projectId": "../tasks"}} {
		res := mcp.callTool("project_delete", args)
		if res["isError"] != true {
			t.Fatalf("project_delete(%#v) isError = %#v", args, res["isError"])
		}
	}
}

// Omitted, replaced and cleared are three different instructions, and the difference only survives
// if the handler copies keys rather than reading values: a `goal` read as a string turns an
// explicit null into "", and a nil-skipping copy turns it into "leave the goal alone".
func TestMCPProjectUpdateDistinguishesOmittedFromNull(t *testing.T) {
	var raw string
	var body map[string]interface{}
	var method, path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		b, _ := io.ReadAll(r.Body)
		raw = string(b)
		_ = json.Unmarshal(b, &body)
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("project_update", map[string]interface{}{
		"projectId": "proj-1",
		"goal":      nil,
		"status":    "CANCELLED",
	})
	if res["isError"] == true {
		t.Fatalf("project_update returned an error: %#v", res["content"])
	}
	if method != http.MethodPatch || path != "/api/runner/projects/proj-1" {
		t.Fatalf("project_update hit %s %s", method, path)
	}
	value, present := body["goal"]
	if !present || value != nil {
		t.Fatalf("project_update dropped the null goal clear: %s", raw)
	}
	if body["status"] != "CANCELLED" {
		t.Fatalf("project_update status = %#v", body["status"])
	}
	// acceptanceCriteria and instructions were never mentioned, so they must not appear at all —
	// a key present with any value is an instruction to write that field.
	for _, omitted := range []string{"acceptanceCriteria", "instructions", "title"} {
		if _, present := body[omitted]; present {
			t.Fatalf("project_update sent %s nobody asked for: %s", omitted, raw)
		}
	}
	if len(body) != 2 {
		t.Fatalf("project_update body = %s", raw)
	}
}

func TestMCPProjectUpdateRequiresAnIDAndAField(t *testing.T) {
	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("project_update", map[string]interface{}{"status": "CANCELLED"})
	if res["isError"] != true {
		t.Fatalf("project_update without an id isError = %#v", res["isError"])
	}
	content, _ := res["content"].([]map[string]interface{})
	if !strings.Contains(content[0]["text"].(string), "projectId is required") {
		t.Fatalf("project_update without an id result = %#v", res)
	}

	// An update naming no field would come back 200 having changed nothing, which reads to the
	// model as a successful edit.
	res = mcp.callTool("project_update", map[string]interface{}{"projectId": "proj-1"})
	if res["isError"] != true {
		t.Fatalf("empty project_update isError = %#v", res["isError"])
	}
	content, _ = res["content"].([]map[string]interface{})
	if !strings.Contains(content[0]["text"].(string), "no fields to update") {
		t.Fatalf("empty project_update result = %#v", res)
	}
	if hit {
		t.Fatal("an invalid project_update reached the server")
	}
}

// Migration 0229 removed the DONE gate from the database and the `refuseDirectDone` refusal from
// the API in the same change, on the account owner's explicit instruction. So `status: DONE` is an
// ordinary field value here: it must reach the server rather than be refused locally by a client
// still enforcing a rule nothing else enforces.
func TestMCPProjectUpdateForwardsDirectDone(t *testing.T) {
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"proj-1","status":"DONE"}`))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("project_update", map[string]interface{}{
		"projectId": "proj-1",
		"status":    "DONE",
	})
	if res["isError"] == true {
		t.Fatalf("direct DONE was refused locally: %#v", res)
	}
	if body["status"] != "DONE" {
		t.Fatalf("status did not reach the server: %#v", body)
	}
}

// A failed write is reported as a failure and attempted exactly once: a tool that retried on its
// own could create a second project, or apply an edit twice, on the strength of one call.
func TestMCPProjectWriteFailuresDoNotRetry(t *testing.T) {
	for _, tc := range []struct {
		tool   string
		args   map[string]interface{}
		status int
		want   string
	}{
		{"project_create", map[string]interface{}{"title": "Crawl"}, http.StatusBadRequest, "create project failed"},
		{"project_update", map[string]interface{}{"projectId": "proj-1", "status": "CANCELLED"}, http.StatusNotFound, "update project failed"},
		{"project_delete", map[string]interface{}{"projectId": "proj-1"}, http.StatusConflict, "delete project failed"},
	} {
		calls := 0
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls++
			w.WriteHeader(tc.status)
			_, _ = w.Write([]byte(`{"statusCode":0,"message":"nope"}`))
		}))

		mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
		res := mcp.callTool(tc.tool, tc.args)
		srv.Close()

		if res["isError"] != true {
			t.Fatalf("%s on a %d isError = %#v", tc.tool, tc.status, res["isError"])
		}
		content, _ := res["content"].([]map[string]interface{})
		text, _ := content[0]["text"].(string)
		if !strings.Contains(text, tc.want) || !strings.Contains(text, fmt.Sprint(tc.status)) {
			t.Fatalf("%s result = %q", tc.tool, text)
		}
		if calls != 1 {
			t.Fatalf("%s made %d requests for one call", tc.tool, calls)
		}
	}
}

func TestMCPProjectUpdateIDCannotEscapeTheProjectRoute(t *testing.T) {
	mcp := &mcpServer{t: NewTransport("http://127.0.0.1:1", "tok")}
	for _, id := range []string{"../sessions", "..%2Fsessions", "a/b"} {
		res := mcp.callTool("project_update", map[string]interface{}{"projectId": id, "status": "CANCELLED"})
		if res["isError"] != true {
			t.Fatalf("project_update(%q) isError = %#v", id, res["isError"])
		}
		content, _ := res["content"].([]map[string]interface{})
		if len(content) == 0 || !strings.Contains(content[0]["text"].(string), "single safe path segment") {
			t.Fatalf("project_update(%q) result = %#v", id, res)
		}
	}
}

// The calling session goes with the create, so the server can record this session's workspace as
// the project's coordinator default. This is the MCP half of the same contract `orbit project
// create` holds — both read the one session id the runner injected, and a project created by
// either has to be coordinatable the same way.
func TestMCPProjectCreateCarriesTheCallingSession(t *testing.T) {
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

	// Base62, the spelling the runner injects and the only one a model ever sees. Forwarded
	// verbatim: the server decodes it, and an id re-spelled here would match nothing.
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	res := mcp.callTool("project_create", map[string]interface{}{"title": "Crawl"})
	if res["isError"] == true {
		t.Fatalf("project_create returned an error: %#v", res["content"])
	}
	if method != http.MethodPost || path != "/api/runner/projects" {
		t.Fatalf("project_create hit %s %s", method, path)
	}
	if session != "343dlzsYWKo5z8l2M8tsB" {
		t.Fatalf("project_create session header = %q", session)
	}
	// Context, not content: no workspace field appears in the body, because where the coordinator
	// opens is the server's conclusion about the session rather than this process's request.
	if len(body) != 1 || body["title"] != "Crawl" {
		t.Fatalf("project_create body = %#v", body)
	}
	// The server's transition instruction is the immediate half of promotion: the claim that
	// started this turn cannot be changed retroactively, so the role must survive the transport in
	// this tool result and become part of the provider's current transcript.
	content, _ := res["content"].([]map[string]interface{})
	text, _ := content[0]["text"].(string)
	if !strings.Contains(text, coordinatorInstructions) {
		t.Fatalf("project_create dropped coordinator instructions: %q", text)
	}
}

// `orbit mcp` outside a session (the runner injects nothing) must send no header at all rather
// than an empty one, which the server would look up as a session and refuse.
func TestMCPProjectCreateWithNoSessionSendsNoHeader(t *testing.T) {
	sawSessionHeader := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, sawSessionHeader = r.Header["X-Orbit-Session-Id"]
		_, _ = w.Write([]byte(projectCreatedJSON))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("project_create", map[string]interface{}{"title": "Crawl"})
	if res["isError"] == true {
		t.Fatalf("project_create returned an error: %#v", res["content"])
	}
	if sawSessionHeader {
		t.Fatal("project_create with no session sent a session header")
	}
}

// Reading a project is not an act on it. Nothing about a GET is attributed, so the header would
// name a session no server-side fact is keyed on.
func TestMCPProjectGetCarriesNoSession(t *testing.T) {
	sawSessionHeader := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, sawSessionHeader = r.Header["X-Orbit-Session-Id"]
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1"}
	res := mcp.callTool("project_get", map[string]interface{}{"projectId": "proj-1"})
	if res["isError"] == true {
		t.Fatalf("project_get returned an error: %#v", res["content"])
	}
	if sawSessionHeader {
		t.Fatal("project_get sent a session header")
	}
}

// An edit IS an act on the project, and the server keys two durable facts on who made it: which
// conversation authored each version of the acceptance criteria, and which principal a held
// loosening proposal is filed under. Without this header both are written as the account owner's
// own, so an agent rewriting the exam it is judged against is indistinguishable from the owner
// rewriting it — and the separation-of-duties rule that compares the two has nothing to compare.
//
// This is not a request to move anything: the coordinator a project opens in is settled when the
// project is recorded, and the update door reads no session to change it.
func TestMCPProjectUpdateCarriesTheCallingSession(t *testing.T) {
	var session, method, path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		session = r.Header.Get("X-Orbit-Session-Id")
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	// Base62, the spelling the runner injects and the only one a model ever sees. Forwarded
	// verbatim: the server decodes it, and an id re-spelled here would match nothing.
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	res := mcp.callTool("project_update", map[string]interface{}{
		"projectId": "proj-1",
		"acceptanceCriteriaItems": []interface{}{
			map[string]interface{}{"text": "Every shard is reported", "verificationMethod": "read the report"},
		},
	})
	if res["isError"] == true {
		t.Fatalf("project_update returned an error: %#v", res["content"])
	}
	if method != http.MethodPatch || path != "/api/runner/projects/proj-1" {
		t.Fatalf("project_update hit %s %s", method, path)
	}
	if session != "343dlzsYWKo5z8l2M8tsB" {
		t.Fatalf("project_update session header = %q", session)
	}
}

// `orbit mcp` outside a session (the runner injects nothing) must send no header at all rather
// than an empty one, which the server would try to resolve as a session and refuse.
func TestMCPProjectUpdateWithNoSessionSendsNoHeader(t *testing.T) {
	sawSessionHeader := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, sawSessionHeader = r.Header["X-Orbit-Session-Id"]
		_, _ = w.Write([]byte(projectDetailJSON))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("project_update", map[string]interface{}{
		"projectId": "proj-1", "goal": "Index every shard",
	})
	if res["isError"] == true {
		t.Fatalf("project_update returned an error: %#v", res["content"])
	}
	if sawSessionHeader {
		t.Fatal("project_update with no session sent a session header")
	}
}

// The description is what stops the model reinventing the workaround. "Holds no tasks" on its own
// reads as "so it cannot be coordinated yet", and the model's next move is to file a task purely
// to give the coordinator somewhere to run.
func TestMCPProjectCreateDescriptionStatesTheCoordinatorDefault(t *testing.T) {
	tools := toolDescriptors(false, false)
	var description string
	for _, tool := range tools {
		if tool["name"] == "project_create" {
			description, _ = tool["description"].(string)
		}
	}
	if description == "" {
		t.Fatal("project_create has no description")
	}
	for _, want := range []string{"coordinator", "session", "workspace"} {
		if !strings.Contains(strings.ToLower(description), want) {
			t.Fatalf("project_create description does not mention %q: %q", want, description)
		}
	}
	// The workspace is nameable now, and the description has to say what naming one DOES — it
	// opens the coordinator there, because a landing recorded without a conversation reads back as
	// one that went to Trash. A model told only "you may pass a workspace" would expect the
	// narrower thing.
	props := mcpToolProps(tools, "project_create")
	workspace, ok := props["workspaceId"].(map[string]interface{})
	if !ok {
		t.Fatal("project_create no longer exposes a workspaceId input")
	}
	workspaceDoc, _ := workspace["description"].(string)
	for _, want := range []string{"opens", "orchestration"} {
		if !strings.Contains(strings.ToLower(workspaceDoc), want) {
			t.Fatalf("workspaceId description does not mention %q: %q", want, workspaceDoc)
		}
	}

	// The other two stay out. `sessionId` is the acting session, which is a header the server
	// establishes rather than a claim the caller makes, and a project's coordinator SESSION is
	// never chosen by the create — only the workspace its conversation opens in is.
	for _, name := range []string{"coordinatorWorkspaceId", "sessionId"} {
		if _, ok := props[name]; ok {
			t.Fatalf("project_create exposes a %q input", name)
		}
	}
}

// ── project_status (contract AC10, unit 20) ───────────────────────────────────────────────────

// The fence is forwarded as the caller spelled it, and only when the caller sent it. Dropping it
// would silently turn a compare-and-swap into a last-write-wins; inventing one would refuse writes
// nobody asked to fence.
func TestMCPProjectUpdateForwardsTheFenceOnlyWhenSent(t *testing.T) {
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body = nil
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(`{"id":"proj-1"}`))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	mcp.callTool("project_update", map[string]interface{}{
		"projectId": "proj-1", "title": "Crawl", "expectedConfigRevision": "7",
	})
	if body["expectedConfigRevision"] != "7" {
		t.Fatalf("project_update body = %#v", body)
	}

	mcp.callTool("project_update", map[string]interface{}{"projectId": "proj-1", "title": "Crawl"})
	if _, present := body["expectedConfigRevision"]; present {
		t.Fatalf("project_update invented a fence: %#v", body)
	}
}

// A fence alone names nothing to write. Sending it would be a request the server accepts and that
// changes nothing, which reads back to the model as an edit that went through.
func TestMCPProjectUpdateRefusesAFenceWithNoFields(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("an update with no fields reached the server")
		_, _ = w.Write([]byte(`{"id":"proj-1"}`))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("project_update", map[string]interface{}{
		"projectId": "proj-1", "expectedConfigRevision": "7",
	})
	if res["isError"] != true {
		t.Fatalf("a fence-only update isError = %#v", res["isError"])
	}
}

// A model that only records a project when it is told to will never record one: the person asking
// for a bug fix does not know yet that the fix is three days of dependent work. So the description
// carries the judgement itself — which shapes of work are worth proposing a project for, why it is
// worth it, and that proposing is a question rather than a licence to go ahead and create one.
//
// The bar was deliberately RAISED after the copy proposed on nearly everything: the default answer
// is now stated first and is a task, and the qualifying shape is a plan already worked out and
// counted rather than a forecast — the old "will not finish in this session" trigger is arguable
// about any non-trivial work, which is how it came to fire every time. The call itself is now the
// question: it raises a confirmation card and waits for the answer, because nothing is created on
// the owner's behalf without their yes.
//
// Asserted by keyword rather than by the paragraph: this copy will be reworded, and a test that
// pins the whole of it turns every rewording into a failure that says nothing.
func TestMCPProjectCreateDescriptionProposesDurableCoordination(t *testing.T) {
	description := mcpToolDescription(toolDescriptors(false, false), "project_create")
	for _, want := range []struct{ phrase, why string }{
		{"most work that comes up is one task", "the default answer is a task, and it is said first"},
		{"ALREADY worked out", "the bar is a plan that exists, not one the model foresees"},
		{"3 or more steps that depend on one another", "first qualifying shape, counted"},
		{"several agents", "second qualifying shape: the work wants to be split"},
		{"do not have to be asked", "the proposal is still the model's own move to make"},
		{"task graph", "the reason to say out loud: the plan leaves the conversation"},
		{"context", "and survives the context that would otherwise take it down"},
		{"puts a confirmation card in front of the user", "it asks rather than silently creating"},
		{"nothing is created if they decline", "a no leaves nothing behind"},
		{"do not ask twice", "one answer settles it for this body of work"},
		// The second project from a coordinating session is refused, and the refusal is a chain to
		// follow rather than a closed door: reconcile, ask the user, then one child session that
		// records it, never chased by a session_send.
		{"refused ALREADY_COORDINATING", "the second project is refused by name"},
		{"Reconcile first", "a lost first answer is not a second project"},
		{"ask whether to open a child session", "the user decides before a session is opened"},
		{"session_create once with the refusal's childSessionPrompt", "one child, opened with the prompt the server wrote"},
		{"do not follow it with session_send", "the prompt is already the child's first turn"},
		{"by hand", "without session_create there is a manual fallback"},
	} {
		if !strings.Contains(description, want.phrase) {
			t.Fatalf("project_create description does not mention %q (%s): %q", want.phrase, want.why, description)
		}
	}
}

// Which object a request belongs to is a question across tools, so since guide 1.0.0 it is answered by
// the guide's task-create topic rather than repeated in task_create's description: the description keeps
// what the call itself does and sends the choice to the guide, and the primer's lead (which every agent
// reads first) still says the smaller object wins. The topic has to say the default and the narrow case
// as the description used to.
func TestMCPTaskCreateIsTheDefaultAndNamesTheNarrowProjectCase(t *testing.T) {
	description := mcpToolDescription(toolDescriptors(false, false), "task_create")
	if !strings.Contains(description, "call guide with topic task-create") {
		t.Fatalf("task_create description does not send the choice of object to the guide: %q", description)
	}
	topic := guideTopicByID("task-create")
	if topic == nil {
		t.Fatal("the guide has no task-create topic")
	}
	rules := strings.Join(topic.Rules, " ")
	for _, want := range []string{
		"belongs in one task by default",
		"3+ dependent steps",
		"does not block this call",
		"task-batch",
		"project-create",
	} {
		if !strings.Contains(rules, want) {
			t.Fatalf("the guide's task-create topic does not say %q: %q", want, rules)
		}
	}
	if !strings.Contains(agentPrimerLead, "the smaller wins") {
		t.Fatalf("the primer's lead no longer says the smaller object wins: %q", agentPrimerLead)
	}
}

// ask_owner is how a coordinator reaches the one decider it cannot stand in for. It is not a
// `project_*` tool by name on purpose: the project is what it is ABOUT, while the thing being asked
// is the account owner, and the closed set above is the set of tools that read and write a project.
func TestMCPAskOwnerIsPartOfTheBaseTools(t *testing.T) {
	tools := toolDescriptors(false, false)
	if !hasMCPTool(tools, "ask_owner") {
		t.Fatalf("ask_owner missing from the base tools")
	}
	props := mcpToolProps(tools, "ask_owner")
	for _, want := range []string{
		"projectId", "question", "options", "recommendedOption", "blocksTaskIds",
		"ifUnanswered", "clientQuestionId",
	} {
		if _, ok := props[want]; !ok {
			t.Fatalf("ask_owner does not take %q: %#v", want, props)
		}
	}
	// The one thing a model must not have to discover by trying it: this call returns immediately.
	if desc := mcpToolDescription(tools, "ask_owner"); !strings.Contains(desc, "does NOT block") {
		t.Fatalf("ask_owner's description does not say it returns without waiting: %q", desc)
	}
}

func TestMCPAskOwnerPostsTheQuestionAsTheCallingSession(t *testing.T) {
	var method, path, session string
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		session = r.Header.Get("X-Orbit-Session-Id")
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(`{"itemId":"34ODbP5CnvulADhPzwXNA","state":"OPEN"}`))
	}))
	defer srv.Close()

	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	res := mcp.callTool("ask_owner", map[string]interface{}{
		"projectId": "proj-1",
		"question":  "Which of the two ready tasks goes first?",
		"options": []interface{}{
			map[string]interface{}{"label": "t4 first", "description": "one conflict fewer"},
			map[string]interface{}{"label": "both now"},
		},
		"recommendedOption": float64(0),
		"blocksTaskIds":     []interface{}{"task-4", "task-7"},
		"ifUnanswered":      "nothing starts",
		"clientQuestionId":  "call-1",
	})
	if res["isError"] == true {
		t.Fatalf("ask_owner returned an error: %#v", res["content"])
	}
	if method != http.MethodPost || path != "/api/runner/projects/proj-1/owner-questions" {
		t.Fatalf("ask_owner hit %s %s", method, path)
	}
	// The acting session IS the authority the server checks; a question sent without it is filed
	// under a project nobody proved the caller coordinates.
	if session != "343dlzsYWKo5z8l2M8tsB" {
		t.Fatalf("ask_owner session header = %q", session)
	}
	if body["question"] != "Which of the two ready tasks goes first?" {
		t.Fatalf("ask_owner sent question %#v", body["question"])
	}
	// The options go over as written: which counts as a question is the server's rule, and picking
	// them apart here would be a second opinion about it.
	options, _ := body["options"].([]interface{})
	if len(options) != 2 {
		t.Fatalf("ask_owner sent %d options: %#v", len(options), body["options"])
	}
	first, _ := options[0].(map[string]interface{})
	if first["label"] != "t4 first" || first["description"] != "one conflict fewer" {
		t.Fatalf("ask_owner reshaped an option: %#v", options[0])
	}
	blocked, _ := body["blocksTaskIds"].([]interface{})
	if len(blocked) != 2 || blocked[0] != "task-4" {
		t.Fatalf("ask_owner sent blocksTaskIds %#v", body["blocksTaskIds"])
	}
	for _, key := range []string{"recommendedOption", "ifUnanswered", "clientQuestionId"} {
		if _, present := body[key]; !present {
			t.Fatalf("ask_owner dropped %q: %#v", key, body)
		}
	}
	// What the model reads back says where the answer will arrive, because nothing about this call
	// says it: an empty acknowledgement would read like a question that went nowhere.
	content, _ := res["content"].([]map[string]interface{})
	text, _ := content[0]["text"].(string)
	if !strings.Contains(text, "arrive as a message") {
		t.Fatalf("ask_owner's result does not say where the answer arrives: %q", text)
	}
}

func TestMCPAskOwnerRequiresAProjectAndAQuestion(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("ask_owner reached the server without what it needs")
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	for _, args := range []map[string]interface{}{
		{"question": "who decides?"},
		{"projectId": "proj-1"},
		{"projectId": "proj-1", "question": "   "},
	} {
		if res := mcp.callTool("ask_owner", args); res["isError"] != true {
			t.Fatalf("ask_owner accepted %#v", args)
		}
	}
}

// ensure_coordinator is the one project door that can OPEN a conversation, so it rides the
// orchestration gate the session tools ride rather than sitting with the other project_* reads and
// writes — and a caller without the grant gets no tool rather than one whose every call is refused.
func TestProjectEnsureCoordinatorToolRidesTheOrchestrationGate(t *testing.T) {
	if !hasMCPTool(toolDescriptors(false, true), "project_ensure_coordinator") {
		t.Fatal("project_ensure_coordinator is missing from the orchestration tools")
	}
	if hasMCPTool(toolDescriptors(false, false), "project_ensure_coordinator") {
		t.Fatal("project_ensure_coordinator is offered with no orchestration grant")
	}

	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hit = true
		_, _ = w.Write([]byte(ensureCoordinatorReuseJSON))
	}))
	defer srv.Close()

	// A caller that reaches it anyway is told the same thing the missing tool would have said.
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	res := mcp.callTool("project_ensure_coordinator", map[string]interface{}{"projectId": "proj-1"})
	if res["isError"] != true {
		t.Fatalf("project_ensure_coordinator answered without the grant: %#v", res)
	}
	content, _ := res["content"].([]map[string]interface{})
	if len(content) == 0 || !strings.Contains(content[0]["text"].(string), orchestrationOffMsg) {
		t.Fatalf("project_ensure_coordinator result = %#v", res)
	}
	if hit {
		t.Fatal("a project_ensure_coordinator call without the grant reached the server")
	}
}

// One POST to the ensure route, as the calling session: the header is the authority that makes the
// replacement the caller's own, and a project id that could escape the route never leaves here.
func TestProjectEnsureCoordinatorToolPostsAsTheCallingSession(t *testing.T) {
	var method, path, session, token, body string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		session = r.Header.Get("X-Orbit-Session-Id")
		token = r.Header.Get("X-Orbit-Session-Token")
		b, _ := io.ReadAll(r.Body)
		body = string(b)
		_, _ = w.Write([]byte(ensureCoordinatorRotatedJSON))
	}))
	defer srv.Close()

	// The credential lookup is confined to a temp home; the token the runner injected is what
	// travels, exactly as it does in a real session.
	t.Setenv("ORBIT_HOME", t.TempDir())
	mcp := &mcpServer{
		t:                  NewTransport(srv.URL, "tok"),
		sessionID:          "343dlzsYWKo5z8l2M8tsD",
		orchestrationToken: "session-token",
		allowOrchestration: true,
	}
	res := mcp.callTool("project_ensure_coordinator", map[string]interface{}{"projectId": "343dlzsYWKo5z8l2M8tsA"})
	if res["isError"] == true {
		t.Fatalf("project_ensure_coordinator returned an error: %#v", res["content"])
	}
	if method != http.MethodPost || path != "/api/runner/projects/343dlzsYWKo5z8l2M8tsA/coordinator/ensure" {
		t.Fatalf("project_ensure_coordinator hit %s %s", method, path)
	}
	if session != "343dlzsYWKo5z8l2M8tsD" {
		t.Fatalf("project_ensure_coordinator session header = %q", session)
	}
	if token != "session-token" {
		t.Fatalf("project_ensure_coordinator credential header = %q", token)
	}
	// No body: what a rotation takes and what it lands on is §7.5's fixed strategy, decided by the
	// server's delegation rather than requested here.
	if strings.TrimSpace(body) != "" {
		t.Fatalf("project_ensure_coordinator sent a body: %q", body)
	}
	// The result is the server's document, so a model reads created / replacedSessionId /
	// replaceReason without the tool having an opinion about them.
	content, _ := res["content"].([]map[string]interface{})
	text, _ := content[0]["text"].(string)
	var got map[string]interface{}
	if err := json.Unmarshal([]byte(text), &got); err != nil {
		t.Fatalf("project_ensure_coordinator result is not JSON: %v\n%s", err, text)
	}
	if got["created"] != true || got["replacedSessionId"] != "343dlzsYWKo5z8l2M8tsB" ||
		got["replaceReason"] != "RUNNER_OFFLINE" {
		t.Fatalf("project_ensure_coordinator result = %#v", got)
	}
}

// The refusal that asks for a person travels whole, action included: an agent that read only
// "409" would retry the one thing this door exists to stop it retrying.
func TestProjectEnsureCoordinatorToolCarriesTheOwnerActionOfARefusal(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"statusCode":409,"error":"Conflict","code":"COORDINATOR_UNAVAILABLE",` +
			`"message":"its coordination workspace is disabled — its coordinator cannot be opened anywhere else",` +
			`"owner":"USER","requiredAction":"` + ensureCoordinatorRequiredAction + `"}`))
	}))
	defer srv.Close()

	t.Setenv("ORBIT_HOME", t.TempDir())
	mcp := &mcpServer{
		t:                  NewTransport(srv.URL, "tok"),
		sessionID:          "343dlzsYWKo5z8l2M8tsD",
		orchestrationToken: "session-token",
		allowOrchestration: true,
	}
	res := mcp.callTool("project_ensure_coordinator", map[string]interface{}{"projectId": "proj-1"})
	if res["isError"] != true {
		t.Fatalf("a 409 COORDINATOR_UNAVAILABLE reported success: %#v", res)
	}
	content, _ := res["content"].([]map[string]interface{})
	text, _ := content[0]["text"].(string)
	for _, want := range []string{"COORDINATOR_UNAVAILABLE", ensureCoordinatorRequiredAction, "USER"} {
		if !strings.Contains(text, want) {
			t.Fatalf("project_ensure_coordinator's refusal does not carry %q: %q", want, text)
		}
	}
}

// project_send is the delivery to that same conversation, so it rides the same gate and for the
// same reason: the server resolves the coordinator at the moment of delivery and may open one to
// take the message, which spends the caller's live orchestration credential. A caller without the
// grant gets no tool rather than one whose every call is refused.
func TestProjectSendToolRidesTheOrchestrationGate(t *testing.T) {
	tools := toolDescriptors(false, true)
	if !hasMCPTool(tools, "project_send") {
		t.Fatal("project_send is missing from the orchestration tools")
	}
	if hasMCPTool(toolDescriptors(false, false), "project_send") {
		t.Fatal("project_send is offered with no orchestration grant")
	}
	// The project is the address and the message is the payload: a session id here would be the
	// snapshot the door exists to refuse, and a call without a message would wake a coordinator to
	// read nothing.
	props := mcpToolProps(tools, "project_send")
	for _, field := range []string{"projectId", "message"} {
		prop, _ := props[field].(map[string]interface{})
		if prop["type"] != "string" {
			t.Fatalf("project_send %s schema = %#v", field, props[field])
		}
	}
	if _, present := props["sessionId"]; present {
		t.Fatalf("project_send names a session: %#v", props)
	}

	var hit bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hit = true
		_, _ = w.Write([]byte(projectSendDeliveredJSON))
	}))
	defer srv.Close()

	// A caller that reaches it anyway is told the same thing the missing tool would have said.
	mcp := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "343dlzsYWKo5z8l2M8tsB"}
	res := mcp.callTool("project_send", map[string]interface{}{"projectId": "proj-1", "message": "hello"})
	if res["isError"] != true {
		t.Fatalf("project_send answered without the grant: %#v", res)
	}
	content, _ := res["content"].([]map[string]interface{})
	if len(content) == 0 || !strings.Contains(content[0]["text"].(string), orchestrationOffMsg) {
		t.Fatalf("project_send result = %#v", res)
	}
	if hit {
		t.Fatal("a project_send call without the grant reached the server")
	}
}

// One POST to the coordinator-messages route, as the calling session: the header is the authority
// that makes the delivery the caller's own, and the body carries the message alone.
func TestProjectSendToolPostsAsTheCallingSession(t *testing.T) {
	var method, path, session, token, raw string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path = r.Method, r.URL.Path
		session = r.Header.Get("X-Orbit-Session-Id")
		token = r.Header.Get("X-Orbit-Session-Token")
		b, _ := io.ReadAll(r.Body)
		raw = string(b)
		_, _ = w.Write([]byte(projectSendRotatedJSON))
	}))
	defer srv.Close()

	// The credential lookup is confined to a temp home; the token the runner injected is what
	// travels, exactly as it does in a real session.
	t.Setenv("ORBIT_HOME", t.TempDir())
	mcp := &mcpServer{
		t:                  NewTransport(srv.URL, "tok"),
		sessionID:          "343dlzsYWKo5z8l2M8tsD",
		orchestrationToken: "session-token",
		allowOrchestration: true,
	}
	res := mcp.callTool("project_send", map[string]interface{}{
		"projectId": "343dlzsYWKo5z8l2M8tsA",
		"message":   "the shard is red",
	})
	if res["isError"] == true {
		t.Fatalf("project_send returned an error: %#v", res["content"])
	}
	if method != http.MethodPost || path != "/api/runner/projects/343dlzsYWKo5z8l2M8tsA/coordinator/messages" {
		t.Fatalf("project_send hit %s %s", method, path)
	}
	if session != "343dlzsYWKo5z8l2M8tsD" {
		t.Fatalf("project_send session header = %q", session)
	}
	if token != "session-token" {
		t.Fatalf("project_send credential header = %q", token)
	}
	var body map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &body); err != nil {
		t.Fatalf("project_send body is not JSON: %v\n%s", err, raw)
	}
	key := takeDrawnKey(t, body)
	if len(body) != 1 || body["message"] != "the shard is red" {
		t.Fatalf("project_send body = %#v", body)
	}
	// The result is the server's document, so a model reads created / replacedSessionId /
	// replaceReason without the tool having an opinion about them.
	content, _ := res["content"].([]map[string]interface{})
	text, _ := content[0]["text"].(string)
	var got map[string]interface{}
	if err := json.Unmarshal([]byte(text), &got); err != nil {
		t.Fatalf("project_send result is not JSON: %v\n%s", err, text)
	}
	if got["created"] != true || got["replacedSessionId"] != "343dlzsYWKo5z8l2M8tsB" ||
		got["replaceReason"] != "RUNNER_OFFLINE" || got["clientTurnId"] != key {
		t.Fatalf("project_send result = %#v", got)
	}
}

// clientTurnId is project_send's retry key, offered the way session_send offers it: optional, and
// passed through as given when there is one, so a replay gets back the turn it already filed.
// Without one the runner draws a key for the call (call_identity.go), so a lost answer can still
// be replayed under it.
func TestProjectSendToolTakesAnOptionalClientTurnId(t *testing.T) {
	tools := toolDescriptors(false, true)
	prop, _ := mcpToolProps(tools, "project_send")["clientTurnId"].(map[string]interface{})
	if prop["type"] != "string" {
		t.Fatalf("project_send clientTurnId schema = %#v", prop)
	}
	if got := mcpToolRequired(t, tools, "project_send"); strings.Join(got, ",") != "projectId,message" {
		t.Fatalf("project_send required = %#v", got)
	}

	var bodies []map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		var body map[string]interface{}
		if err := json.Unmarshal(b, &body); err != nil {
			t.Errorf("project_send body is not JSON: %v\n%s", err, b)
		}
		bodies = append(bodies, body)
		_, _ = w.Write([]byte(projectSendDeliveredJSON))
	}))
	defer srv.Close()

	t.Setenv("ORBIT_HOME", t.TempDir())
	mcp := &mcpServer{
		t:                  NewTransport(srv.URL, "tok"),
		sessionID:          "343dlzsYWKo5z8l2M8tsD",
		orchestrationToken: "session-token",
		allowOrchestration: true,
	}
	for _, args := range []map[string]interface{}{
		{"projectId": "343dlzsYWKo5z8l2M8tsA", "message": "the shard is red"},
		{"projectId": "343dlzsYWKo5z8l2M8tsA", "message": "the shard is red", "clientTurnId": "shard-4:Retry/7f3a"},
	} {
		if res := mcp.callTool("project_send", args); res["isError"] == true {
			t.Fatalf("project_send %#v returned an error: %#v", args, res["content"])
		}
	}
	if len(bodies) != 2 {
		t.Fatalf("project_send made %d requests, want 2", len(bodies))
	}
	if key := takeDrawnKey(t, bodies[0]); key == "" || len(bodies[0]) != 1 {
		t.Fatalf("project_send without a key sent %#v", bodies[0])
	}
	if len(bodies[1]) != 2 || bodies[1]["clientTurnId"] != "shard-4:Retry/7f3a" {
		t.Fatalf("project_send with a key sent %#v", bodies[1])
	}
}

// The refusal that asks for a person travels whole, action included — the same refusal the ensure
// door meets, because it is the same landing: an agent that read only "409" would retry the one
// thing this door exists to stop it retrying.
func TestProjectSendToolCarriesTheOwnerActionOfARefusal(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"statusCode":409,"error":"Conflict","code":"COORDINATOR_UNAVAILABLE",` +
			`"message":"its coordination workspace is disabled — its coordinator cannot be opened anywhere else",` +
			`"owner":"USER","requiredAction":"` + ensureCoordinatorRequiredAction + `"}`))
	}))
	defer srv.Close()

	t.Setenv("ORBIT_HOME", t.TempDir())
	mcp := &mcpServer{
		t:                  NewTransport(srv.URL, "tok"),
		sessionID:          "343dlzsYWKo5z8l2M8tsD",
		orchestrationToken: "session-token",
		allowOrchestration: true,
	}
	res := mcp.callTool("project_send", map[string]interface{}{"projectId": "proj-1", "message": "still there?"})
	if res["isError"] != true {
		t.Fatalf("a 409 COORDINATOR_UNAVAILABLE reported success: %#v", res)
	}
	content, _ := res["content"].([]map[string]interface{})
	text, _ := content[0]["text"].(string)
	for _, want := range []string{"COORDINATOR_UNAVAILABLE", ensureCoordinatorRequiredAction, "USER"} {
		if !strings.Contains(text, want) {
			t.Fatalf("project_send's refusal does not carry %q: %q", want, text)
		}
	}
}

func TestProjectSpinOffCLIAndMCPSendConfirmedCard(t *testing.T) {
	props := mcpToolProps(toolDescriptors(false, false), "project_create")
	if props["newCoordinator"].(map[string]interface{})["type"] != "boolean" || props["brief"].(map[string]interface{})["maxLength"] != 10000 {
		t.Fatalf("spin-off schema: %v", props)
	}
	brief := strings.Repeat("é", 9990) + " File work"
	for _, surface := range []string{"MCP", "--brief", "--brief-file"} {
		t.Run(surface, func(t *testing.T) {
			var calls []string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls = append(calls, r.URL.Path)
				switch r.URL.Path {
				case "/api/runner/sessions/sess-1/approvals":
					var card struct {
						ToolName              string
						AcceptsNewCoordinator bool
						Input                 map[string]interface{}
					}
					if err := json.NewDecoder(r.Body).Decode(&card); err != nil || !card.AcceptsNewCoordinator || card.ToolName != projectCreateApprovalToolName || card.Input["newCoordinator"] != true || card.Input["brief"] != brief || card.Input["approvalId"] != nil {
						t.Error("unexpected project confirmation payload")
					}
					fmt.Fprint(w, `{"id":"card1","supportsNewCoordinator":true,"status":"PENDING"}`)
				case "/api/runner/sessions/sess-1/approvals/card1":
					fmt.Fprint(w, `{"status":"ALLOWED","decidedById":"owner"}`)
				case "/api/runner/projects":
					var project map[string]interface{}
					if err := json.NewDecoder(r.Body).Decode(&project); err != nil || project["approvalId"] != "card1" || project["brief"] != brief || project["newCoordinator"] != true || project["acceptsNewCoordinator"] != nil {
						t.Error("create did not spend the approved card on its exact proposal")
					}
					fmt.Fprint(w, projectCreatedJSON)
				default:
					t.Errorf("unexpected request %s", r.URL.Path)
				}
			}))
			defer srv.Close()
			if surface == "MCP" {
				_, receipt := rpcCall(t, contractMCP(srv.URL), "project_create", map[string]interface{}{"title": "Project", "brief": brief, "newCoordinator": true})
				if !receipt.OK {
					t.Fatalf("project create: %v", receipt.Error)
				}
			} else {
				configureCLITestRunner(t, srv.URL)
				t.Setenv("ORBIT_SESSION_ID", "sess-1")
				value := brief
				if surface == "--brief-file" {
					value = "-"
				}
				if err := cmdProjectCLI([]string{"create", "--title", "Project", "--new-coordinator", surface, value}, strings.NewReader(brief), io.Discard); err != nil {
					t.Fatal(err)
				}
			}
			if len(calls) != 3 {
				t.Fatalf("requests: %v", calls)
			}
		})
	}
}

func TestProjectSpinOffRefusesServerWithoutMarker(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || !strings.HasSuffix(r.URL.Path, "/approvals") {
			t.Errorf("unsupported spin-off continued: %s", r.URL.Path)
		}
		fmt.Fprint(w, `{"id":"legacy","status":"ALLOWED"}`)
	}))
	defer srv.Close()
	_, receipt := rpcCall(t, contractMCP(srv.URL), "project_create", map[string]interface{}{"title": "Project", "newCoordinator": true})
	if receipt.OK || receipt.Error == nil || !strings.Contains(receipt.Error.Message, "did not advertise") {
		t.Fatalf("expected local refusal: %+v", receipt)
	}
}

func TestProjectSpinOffRejectsOversizeBrief(t *testing.T) {
	brief := strings.Repeat("é", 10001)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Errorf("oversize brief reached %s", r.URL.Path) }))
	defer srv.Close()
	_, receipt := rpcCall(t, contractMCP(srv.URL), "project_create", map[string]interface{}{"title": "P", "brief": brief})
	if receipt.OK {
		t.Fatal("MCP accepted oversize brief")
	}
	if err := cmdProjectCLI([]string{"create", "--title", "P", "--brief-file", "-"}, strings.NewReader(brief), io.Discard); err == nil || !strings.Contains(err.Error(), "10,000") {
		t.Fatalf("CLI brief limit: %v", err)
	}
}

func TestProjectSpinOffPreCardRecovery(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var card map[string]interface{}
		if !strings.HasSuffix(r.URL.Path, "/approvals") || json.NewDecoder(r.Body).Decode(&card) != nil || card["acceptsNewCoordinator"] != true {
			t.Errorf("unexpected request %s", r.URL.Path)
		}
		w.WriteHeader(409)
		fmt.Fprint(w, `{"code":"ALREADY_COORDINATING","message":"This session already coordinates a project.","recovery":{"effect":"NONE","retryPolicy":"NEVER","actionCode":"RETRY_WITH_NEW_COORDINATOR","actor":"CALLER","userConfirmation":"REQUIRED","resources":[{"type":"PROJECT","id":"P1"}]}}`)
	}))
	defer srv.Close()
	_, receipt := rpcCall(t, contractMCP(srv.URL), "project_create", map[string]interface{}{"title": "Project"})
	report := receipt.Recovery
	if receipt.OK || receipt.Error == nil || strings.Contains(receipt.Error.Message, "could not register approval") || report == nil || report.Error.Code != "ALREADY_COORDINATING" || report.Error.Effect != "NONE" || report.Error.Retry.Policy != "NEVER" || report.Error.UserConfirmation != "REQUIRED" || report.Error.Actor != "CALLER" || len(report.Error.Resources) != 1 || report.Error.Resources[0].ID != "P1" || report.Next.ActionCode == nil || *report.Next.ActionCode != "RETRY_WITH_NEW_COORDINATOR" || report.Next.Type != "ask_user" || !strings.Contains(report.Next.Reason, "newCoordinator: true") {
		t.Fatalf("pre-card refusal: %+v, recovery: %+v", receipt.Error, report)
	}
}

func TestProjectSpinOffLegacyServerDefaultCreateKeepsChildRecovery(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/runner/sessions/sess-1/approvals", "/api/runner/sessions/sess-1/approvals/card1":
			fmt.Fprint(w, `{"id":"card1","status":"ALLOWED"}`)
		case "/api/runner/projects":
			w.WriteHeader(http.StatusConflict)
			fmt.Fprint(w, `{"code":"ALREADY_COORDINATING","message":"Already coordinating.","childSessionPrompt":"Record project B.","recovery":{"effect":"NONE","retryPolicy":"NEVER","actionCode":"CREATE_PROJECT_IN_CHILD_SESSION","userConfirmation":"REQUIRED"}}`)
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
		}
	}))
	defer srv.Close()
	_, receipt := rpcCall(t, contractMCP(srv.URL), "project_create", map[string]interface{}{"title": "B"})
	report := receipt.Recovery
	if receipt.OK || report == nil || report.Error.Effect != "NONE" || report.Next.ActionCode == nil || *report.Next.ActionCode != "CREATE_PROJECT_IN_CHILD_SESSION" || !strings.Contains(report.Next.Reason, "childSessionPrompt") {
		t.Fatalf("expected legacy recovery after the card: %+v", report)
	}
}
