package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Orbit no longer reads `codeless` / `codelessReason`. For one release a script or a running agent that still
// passes them is not refused: the CLI flags parse, no help names them, and neither field is sent.

func assertNoCodelessFields(t *testing.T, body map[string]interface{}) {
	t.Helper()
	for _, field := range []string{"codeless", "codelessReason"} {
		if _, present := body[field]; present {
			t.Fatalf("%s was sent: %#v", field, body)
		}
	}
}

func TestMCPTaskToolsOfferNoCodeless(t *testing.T) {
	tools := toolDescriptors(false, false)
	batch := mcpToolProps(tools, "task_create_batch")
	tasks, _ := batch["tasks"].(map[string]interface{})
	items, _ := tasks["items"].(map[string]interface{})
	itemProps, _ := items["properties"].(map[string]interface{})
	if len(itemProps) == 0 {
		t.Fatal("task_create_batch items declare no properties")
	}
	assertNoCodelessFields(t, itemProps)
	assertNoCodelessFields(t, mcpToolProps(tools, "task_create"))
	assertNoCodelessFields(t, mcpToolProps(tools, "task_update"))
	raw, err := json.Marshal(tools)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.ToLower(string(raw)), "codeless") {
		t.Fatal("a tool's schema or description still says codeless")
	}
}

// Through tools/call, as an engine calls it: the strict input check comes before the handler.
func TestMCPTaskToolsIgnoreCodeless(t *testing.T) {
	retired := map[string]interface{}{"codeless": true, "codelessReason": "it deploys"}
	item := func(more map[string]interface{}) map[string]interface{} {
		out := map[string]interface{}{"title": "Roll it out", "completionCriterion": "OWNER_CONFIRMED"}
		for key, value := range more {
			out[key] = value
		}
		return out
	}
	call := func(t *testing.T, url, tool string, args map[string]interface{}) {
		t.Helper()
		params, err := json.Marshal(map[string]interface{}{"name": tool, "arguments": args})
		if err != nil {
			t.Fatal(err)
		}
		mcp := &mcpServer{agentID: "agent-1", sessionID: "sess-1", t: NewTransport(url, "tok")}
		resp, _ := mcp.handle(&rpcRequest{ID: json.RawMessage("1"), Method: "tools/call", Params: params})
		raw, err := json.Marshal(resp)
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(raw, []byte(`"isError":true`)) || bytes.Contains(raw, []byte("unknown field")) {
			t.Fatalf("%s = %s", tool, raw)
		}
	}

	srv, bodies := captureCreateBody(t, "/api/runner/tasks")
	call(t, srv.URL, "task_create", item(retired))
	if len(*bodies) != 1 {
		t.Fatalf("task_create made %d requests", len(*bodies))
	}
	assertNoCodelessFields(t, (*bodies)[0])

	// A batch item goes to the server as it is written, which ignores both fields.
	var creates int
	batch := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/tasks/batch-create") {
			creates++
		}
		_, _ = w.Write([]byte(`{"id":"ap1","status":"ALLOWED"}`))
	}))
	defer batch.Close()
	call(t, batch.URL, "task_create_batch", map[string]interface{}{"tasks": []interface{}{item(retired)}})
	if creates != 1 {
		t.Fatalf("task_create_batch made %d creates", creates)
	}

	for _, fields := range []map[string]interface{}{
		{"codeless": true, "codelessReason": "it deploys"}, {"codeless": false}, {"codelessReason": nil},
	} {
		updates, raws := captureUpdateRawBody(t)
		args := map[string]interface{}{"taskId": "t1"}
		for key, value := range fields {
			args[key] = value
		}
		call(t, updates.URL, "task_update", args)
		if len(*raws) != 1 || strings.TrimSpace(string((*raws)[0])) != "{}" {
			t.Fatalf("task_update %v sent %q, want one empty body", fields, *raws)
		}
	}
}

func TestCLIBatchDocumentMayStillSayCodeless(t *testing.T) {
	batch, batches := captureCreateBody(t, "/api/runner/tasks/batch-create")
	configureCLITestRunner(t, batch.URL)
	t.Setenv("ORBIT_SESSION_ID", "")
	var out, errOut bytes.Buffer
	doc := `[{"title":"Roll it out","completionCriterion":"OWNER_CONFIRMED","codeless":true,"codelessReason":"it deploys"}]`
	if err := runOrbitCLI([]string{"task", "create-batch", "--tasks", doc}, strings.NewReader(""), &out, &errOut); err != nil {
		t.Fatal(err)
	}
	if len(*batches) != 1 {
		t.Fatalf("requests = %d", len(*batches))
	}
}

func TestCLITaskTakesCodelessFlagsAndSendsNothing(t *testing.T) {
	srv, bodies := captureCreateBody(t, "/api/runner/tasks")
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "")
	var out bytes.Buffer
	if err := cmdTaskCLI([]string{"create", "--title", "Roll it out", "--completion-criterion", "OWNER_CONFIRMED",
		"--codeless", "--codeless-reason", "it deploys", "--json"}, strings.NewReader(""), &out); err != nil {
		t.Fatal(err)
	}
	if len(*bodies) != 1 {
		t.Fatalf("requests = %d", len(*bodies))
	}
	assertNoCodelessFields(t, (*bodies)[0])

	for _, flags := range [][]string{
		{"--codeless", "--codeless-reason", "it deploys"}, {"--codeless=false"}, {"--codeless-reason", ""},
	} {
		updates, raws := captureUpdateRawBody(t)
		configureCLITestRunner(t, updates.URL)
		if err := cmdTaskCLI(append([]string{"update", "task-1", "--json"}, flags...), strings.NewReader(""), &out); err != nil {
			t.Fatalf("%v: %v", flags, err)
		}
		if len(*raws) != 1 || strings.TrimSpace(string((*raws)[0])) != "{}" {
			t.Fatalf("%v sent %q, want one empty body", flags, *raws)
		}
	}
}

func TestTaskHelpNamesNoCodeless(t *testing.T) {
	for _, action := range []string{"create", "create-batch", "update"} {
		var out bytes.Buffer
		if err := cmdTaskCLI([]string{action, "--help"}, strings.NewReader(""), &out); err != nil {
			t.Fatal(err)
		}
		if out.Len() == 0 || strings.Contains(strings.ToLower(out.String()), "codeless") {
			t.Fatalf("orbit task %s --help says codeless or nothing", action)
		}
	}
}
