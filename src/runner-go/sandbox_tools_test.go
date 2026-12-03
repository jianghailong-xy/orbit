package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

var sandboxToolList = []string{"sandbox_create", "sandbox_wake", "sandbox_list", "sandbox_extend", "sandbox_stop", "sandbox_delete"}

// §12.13's tool half: the tools are absent while the claim field is off and present when it is on.
func TestSandboxToolsAreListedOnlyWithTheSwitchOn(t *testing.T) {
	for _, env := range []string{"", "off", "0", "nonsense"} {
		t.Setenv(envSandbox, env)
		s := &mcpServer{sessionID: "s", sandboxOn: sandboxToolsEnabledFromEnv()}
		for _, name := range sandboxToolList {
			if listsTool(s, name) {
				t.Errorf("ORBIT_SANDBOX=%q: %s is listed", env, name)
			}
		}
	}
	for _, env := range []string{"on", "1", "true"} {
		t.Setenv(envSandbox, env)
		s := &mcpServer{sessionID: "s", sandboxOn: sandboxToolsEnabledFromEnv()}
		for _, name := range sandboxToolList {
			if !listsTool(s, name) {
				t.Errorf("ORBIT_SANDBOX=%s: %s is not listed", env, name)
			}
		}
	}
}

// A claim says sandboxEnabled and the runner writes it into the engine's environment as ORBIT_SANDBOX.
func TestSandboxEnvFollowsTheClaimField(t *testing.T) {
	if sandboxEnv(true) != "on" || sandboxEnv(false) != "off" {
		t.Fatalf("sandboxEnv: %q %q", sandboxEnv(true), sandboxEnv(false))
	}
	pairs := strings.Join(codexOrbitSessionEnv(&ClaimedSession{SandboxEnabled: true}), "\n")
	if !strings.Contains(pairs, envSandbox+"=on") {
		t.Errorf("a claim with the field on gives the engine no %s=on", envSandbox)
	}
	if pairs = strings.Join(codexOrbitSessionEnv(&ClaimedSession{}), "\n"); !strings.Contains(pairs, envSandbox+"=off") {
		t.Errorf("a claim without the field gives the engine no %s=off", envSandbox)
	}
}

// A process spawned with sandboxes off still refuses a stray call, in the words §7.1 gives.
func TestSandboxToolRefusesWhenOff(t *testing.T) {
	var reached bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached = true }))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "s", sandboxOn: false}
	for _, name := range sandboxToolList {
		result := s.callTool(name, map[string]interface{}{"id": "sb1", "minutes": 5})
		if result["isError"] != true || !strings.Contains(sandboxResultText(result), "This Orbit server has no sandboxes.") {
			t.Errorf("%s: %#v", name, result)
		}
	}
	if reached {
		t.Error("an off call reached the server")
	}
}

func sandboxResultText(result map[string]interface{}) string {
	content, _ := result["content"].([]map[string]interface{})
	var out []string
	for _, c := range content {
		out = append(out, asString(c["text"]))
	}
	return strings.Join(out, "\n")
}

// Each tool is one call on the apiserver's route (sandbox.controller.ts), naming the calling session.
func TestSandboxToolsCallTheRoutes(t *testing.T) {
	type hit struct{ method, path, session, body string }
	var hits []hit
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		hits = append(hits, hit{r.Method, r.URL.Path, r.Header.Get("X-Orbit-Session-Id"), string(raw)})
		if r.Method == "GET" {
			_, _ = w.Write([]byte(`[{"id":"sb1","state":"RUNNING"}]`))
			return
		}
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte(`{"id":"sb1","state":"RESOLVING"}`))
	}))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", sandboxOn: true}
	calls := []struct {
		tool   string
		args   map[string]interface{}
		method string
		path   string
		body   string
	}{
		{"sandbox_create", map[string]interface{}{"memoryGiB": 8, "seed": "checkout"}, "POST", "/api/runner/sandboxes", `{"memoryGiB":8,"seed":"checkout"}`},
		{"sandbox_wake", map[string]interface{}{"id": "sb1", "memoryGiB": 8, "ttlMinutes": 60}, "POST", "/api/runner/sandboxes/sb1/wake", `{"memoryGiB":8,"ttlMinutes":60}`},
		{"sandbox_list", map[string]interface{}{}, "GET", "/api/runner/sandboxes", ""},
		{"sandbox_extend", map[string]interface{}{"id": "sb1", "minutes": 30}, "POST", "/api/runner/sandboxes/sb1/extend", `{"minutes":30}`},
		{"sandbox_stop", map[string]interface{}{"id": "sb1"}, "POST", "/api/runner/sandboxes/sb1/stop", `{}`},
		{"sandbox_delete", map[string]interface{}{"id": "sb1"}, "DELETE", "/api/runner/sandboxes/sb1", ""},
	}
	for _, c := range calls {
		hits = nil
		result := s.callTool(c.tool, c.args)
		if result["isError"] == true {
			t.Errorf("%s: %s", c.tool, sandboxResultText(result))
			continue
		}
		if len(hits) != 1 || hits[0].method != c.method || hits[0].path != c.path || hits[0].session != "sess-1" {
			t.Errorf("%s: hits %+v, want %s %s for sess-1", c.tool, hits, c.method, c.path)
			continue
		}
		if c.body != "" && strings.TrimSpace(hits[0].body) != c.body {
			t.Errorf("%s: body %q, want %q", c.tool, hits[0].body, c.body)
		}
	}
	// A list is an object, as every output schema is.
	var data struct {
		Sandboxes []map[string]interface{} `json:"sandboxes"`
	}
	raw, _ := json.Marshal(s.callTool("sandbox_list", map[string]interface{}{})["structuredContent"])
	if json.Unmarshal(raw, &data) != nil || len(data.Sandboxes) != 1 {
		t.Errorf("sandbox_list structured content: %s", raw)
	}
}

// A server with the switch off answers the collection routes 404; the tool says so in §7.1's words.
func TestSandboxCreateOnAServerWithoutSandboxes(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "s", sandboxOn: true}
	for _, name := range []string{"sandbox_create", "sandbox_list"} {
		if text := sandboxResultText(s.callTool(name, map[string]interface{}{})); !strings.Contains(text, "This Orbit server has no sandboxes.") {
			t.Errorf("%s: %q", name, text)
		}
	}
}

// §7.1: the tool descriptions carry the warnings the design asks for.
func TestSandboxToolDescriptionsCarryTheWarnings(t *testing.T) {
	text := map[string]string{}
	for _, tool := range toolDescriptors(true, true) {
		if name := tool["name"].(string); sandboxToolNames[name] {
			text[name] = tool["description"].(string)
		}
	}
	for tool, parts := range map[string][]string{
		"sandbox_create": {"a .env included", "30 days", "8 GiB", "4 GiB"},
		"sandbox_wake":   {"does NOT reseed", "orbit sandbox cp", "30 days", "memoryGiB", "8 GiB"},
		"sandbox_stop":   {"30 days"},
	} {
		for _, part := range parts {
			if !strings.Contains(text[tool], part) {
				t.Errorf("%s does not say %q: %s", tool, part, text[tool])
			}
		}
	}
	topic := guideTopicByID("sandbox")
	if topic == nil {
		t.Fatal("no guide topic sandbox")
	}
	rules := strings.Join(topic.Rules, "\n")
	for _, part := range []string{"30 days", "does not reseed", "8 GiB", "4 GiB", "memory limit"} {
		if !strings.Contains(rules, part) {
			t.Errorf("the sandbox topic does not say %q", part)
		}
	}
}

// §7.4's line reaches a session served the sandbox tools, and no other.
func TestSandboxInstructionLineIsForSessionsServedTheTools(t *testing.T) {
	cli := filepath.Join(t.TempDir(), "orbit") // absolute on Windows too, which the instructions require
	with := SessionShape{Role: roleTopLevel, Tools: map[string]bool{"sandbox_create": true}, CLI: cli}
	without := SessionShape{Role: roleTopLevel, Tools: map[string]bool{"task_create": true}, CLI: cli}
	nilTools := SessionShape{Role: roleTopLevel, CLI: cli}
	for _, profile := range engineProfiles {
		if got := compose(with, profile); !strings.Contains(got.System, sandboxInstructionLine) {
			t.Errorf("%s: a session with the tools is not told the line", profile.Engine)
		}
		for name, shape := range map[string]SessionShape{"without": without, "nil tools": nilTools} {
			if got := compose(shape, profile); strings.Contains(got.System, "bg_run {sandbox}") || strings.Contains(got.MCP, "bg_run {sandbox}") {
				t.Errorf("%s: a session %s is told the line", profile.Engine, name)
			}
		}
	}
}
