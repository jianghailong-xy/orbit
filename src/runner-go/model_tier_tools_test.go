package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

// model_tier_add is in the catalogue as a write, listed with and without orchestration, refused in Plan, and described
// as the tool for newly released models found by research.
func TestModelTierAddIsInTheToolCatalogue(t *testing.T) {
	op := operationCatalog().ByTool["model_tier_add"]
	if op == nil || op.MCP == nil {
		t.Fatal("model_tier_add is not in the operation catalogue")
	}
	if !op.Mutates || op.Gate != gateAlways || op.Plan != planRefused {
		t.Errorf("model_tier_add = mutates %v, gate %v, plan %v; want a write, always listed, refused in Plan", op.Mutates, op.Gate, op.Plan)
	}
	for _, want := range []string{"newly released model", "found by research", "admin", "only adds one row"} {
		if !strings.Contains(op.MCP.Description, want) {
			t.Errorf("model_tier_add's description does not say %q: %s", want, op.MCP.Description)
		}
	}
	required, _ := op.MCP.InputSchema["required"].([]string)
	if !reflect.DeepEqual(required, []string{"name", "ids", "tiers", "sourceUrl"}) {
		t.Errorf("model_tier_add requires %v", required)
	}
}

// model_tier_list is in the catalogue as a read, listed with and without orchestration, run in Plan, and described as
// the check to make before model_tier_add.
func TestModelTierListIsInTheToolCatalogue(t *testing.T) {
	if !mcpToolNames(t, &mcpServer{sessionID: "s1"})["model_tier_list"] {
		t.Fatal("model_tier_list is not listed")
	}
	op := operationCatalog().ByTool["model_tier_list"]
	if op == nil || op.MCP == nil {
		t.Fatal("model_tier_list is not in the operation catalogue")
	}
	if op.Mutates || op.Gate != gateAlways || op.Plan != planRuns {
		t.Errorf("model_tier_list = mutates %v, gate %v, plan %v; want a read, always listed, run in Plan", op.Mutates, op.Gate, op.Plan)
	}
	for _, want := range []string{"already have or inherit a row", "before model_tier_add", "admin", "Reads only"} {
		if !strings.Contains(op.MCP.Description, want) {
			t.Errorf("model_tier_list's description does not say %q: %s", want, op.MCP.Description)
		}
	}
}

// A call is one GET as the calling session, answered with what the server said; outside a session nothing is sent.
func TestMCPModelTierListReadsAsTheSession(t *testing.T) {
	var requests []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests = append(requests, r.Method+" "+r.URL.Path+" "+r.Header.Get("X-Orbit-Session-Id"))
		_, _ = w.Write([]byte(`{"rows":[{"name":"Kimi K3"}],"onServer":[]}`))
	}))
	defer srv.Close()
	outside := &mcpServer{t: NewTransport(srv.URL, "runner-token")}
	if res := outside.invokeTool("model_tier_list", map[string]interface{}{}); res["isError"] != true {
		t.Fatalf("model_tier_list outside a session answered: %#v", res["content"])
	}
	mcp := &mcpServer{t: NewTransport(srv.URL, "runner-token"), sessionID: "caller-session"}
	res := mcp.invokeTool("model_tier_list", map[string]interface{}{})
	if res["isError"] == true || !strings.Contains(fmt.Sprint(res["content"]), "Kimi K3") {
		t.Fatalf("model_tier_list answered: %#v", res["content"])
	}
	if want := []string{"GET /api/runner/model-tiers caller-session"}; !reflect.DeepEqual(requests, want) {
		t.Errorf("model_tier_list sent %v, want %v", requests, want)
	}
}

// A call is one POST as the calling session, carrying the four arguments and nothing else.
func TestMCPModelTierAddPostsAsTheSession(t *testing.T) {
	var method, path, session string
	var body map[string]interface{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method, path, session = r.Method, r.URL.Path, r.Header.Get("X-Orbit-Session-Id")
		_ = json.NewDecoder(r.Body).Decode(&body)
		_, _ = w.Write([]byte(`{"id":"row-1","addedBy":"schedule"}`))
	}))
	defer srv.Close()
	mcp := &mcpServer{t: NewTransport(srv.URL, "runner-token"), sessionID: "caller-session"}
	args := map[string]interface{}{"name": "Kimi K4", "ids": []interface{}{"kimi-k4"},
		"tiers": map[string]interface{}{"L": "high"}, "sourceUrl": "https://moonshot.example/k4"}
	res := mcp.invokeTool("model_tier_add", args)
	if res["isError"] == true {
		t.Fatalf("model_tier_add failed: %#v", res["content"])
	}
	if method != http.MethodPost || path != "/api/runner/model-tiers" || session != "caller-session" {
		t.Fatalf("model_tier_add sent %s %s as session %q", method, path, session)
	}
	if !reflect.DeepEqual(body, args) {
		t.Errorf("model_tier_add body = %#v, want %#v", body, args)
	}
}
