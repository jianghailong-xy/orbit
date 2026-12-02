package main

import (
	"encoding/json"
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
