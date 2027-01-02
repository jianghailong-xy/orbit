package main

import (
	"bytes"
	"encoding/json"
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

func TestMCPTaskToolsIgnoreCodeless(t *testing.T) {
	srv, bodies := captureCreateBody(t, "/api/runner/tasks")
	mcp := &mcpServer{agentID: "agent-1", sessionID: "sess-1", t: NewTransport(srv.URL, "tok")}
	res := mcp.callTool("task_create", map[string]interface{}{
		"title": "Roll it out", "codeless": true, "completionCriterion": "OWNER_CONFIRMED",
	})
	if res["isError"] == true || len(*bodies) != 1 {
		t.Fatalf("task_create = %#v after %d requests", res["content"], len(*bodies))
	}
	assertNoCodelessFields(t, (*bodies)[0])

	updates, raws := captureUpdateRawBody(t)
	mcp = &mcpServer{agentID: "agent-1", t: NewTransport(updates.URL, "tok")}
	res = mcp.callTool("task_update", map[string]interface{}{
		"taskId": "t1", "codeless": true, "codelessReason": "it deploys",
	})
	if res["isError"] == true || len(*raws) != 1 {
		t.Fatalf("task_update = %#v after %d requests", res["content"], len(*raws))
	}
	if got := strings.TrimSpace(string((*raws)[0])); got != "{}" {
		t.Fatalf("task_update sent %s, want nothing", got)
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
