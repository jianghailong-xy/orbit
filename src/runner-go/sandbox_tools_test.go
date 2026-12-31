package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var sandboxToolList = []string{"sandbox_create", "sandbox_wake", "sandbox_list", "sandbox_extend", "sandbox_stop", "sandbox_delete", "sandbox_mount", "sandbox_unmount"}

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
		{"sandbox_create", map[string]interface{}{"purpose": "Run the pg specs", "cpu": 2, "seed": "checkout"}, "POST", "/api/runner/sandboxes", `{"cpu":2,"purpose":"Run the pg specs","seed":"checkout"}`},
		{"sandbox_wake", map[string]interface{}{"id": "sb1", "cpu": 2.5, "ttlMinutes": 60}, "POST", "/api/runner/sandboxes/sb1/wake", `{"cpu":2.5,"ttlMinutes":60}`},
		{"sandbox_list", map[string]interface{}{}, "GET", "/api/runner/sandboxes/page", ""},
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
		if c.tool == "sandbox_wake" {
			if len(hits) != 2 || hits[0].method != "GET" || hits[0].path != "/api/runner/sandboxes/page" || hits[1].method != c.method || hits[1].path != c.path || hits[1].session != "sess-1" {
				t.Errorf("%s: hits %+v, want GET /api/runner/sandboxes/page then %s %s for sess-1", c.tool, hits, c.method, c.path)
				continue
			}
			if c.body != "" && strings.TrimSpace(hits[1].body) != c.body {
				t.Errorf("%s: body %q, want %q", c.tool, hits[1].body, c.body)
			}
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
		if text := sandboxResultText(s.callTool(name, map[string]interface{}{"purpose": "Run the pg specs"})); !strings.Contains(text, "This Orbit server has no sandboxes.") {
			t.Errorf("%s: %q", name, text)
		}
	}
}

// The account's owner turned sandboxes off in Settings (docs/sandbox-design.md §3): the server refuses a create and a
// wake 403 SANDBOXES_TURNED_OFF, and the tool says the code, the server's sentence and the Settings row, not a status.
func TestSandboxCreateAndWakeSayTheAccountTurnedSandboxesOff(t *testing.T) {
	const refusal = `{"code":"SANDBOXES_TURNED_OFF","message":"Sandboxes are turned off for this account in Settings (Sandboxes). No sandbox is created or woken until the account's owner turns them on there; an agent cannot turn them on.","settings":[{"key":"sandboxesEnabled","title":"Sandboxes","path":"/settings/sandboxes","link":"orbit-settings:sandboxesEnabled"}]}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(refusal))
	}))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", sandboxOn: true}
	for name, args := range map[string]map[string]interface{}{
		"sandbox_create": {"purpose": "Run the pg specs"},
		"sandbox_wake":   {"id": "sb1"},
	} {
		result := s.callTool(name, args)
		text := sandboxResultText(result)
		if result["isError"] != true {
			t.Errorf("%s: a refusal is an error: %s", name, text)
		}
		for _, part := range []string{
			name + " failed:",
			"  refused: SANDBOXES_TURNED_OFF\n",
			"  what:    Sandboxes are turned off for this account in Settings (Sandboxes). No sandbox is created or woken until the account's owner turns them on there; an agent cannot turn them on.\n",
			"orbit-settings:sandboxesEnabled",
		} {
			if !strings.Contains(text, part) {
				t.Errorf("%s does not say %q: %s", name, part, text)
			}
		}
		if strings.Contains(text, "has no sandboxes") {
			t.Errorf("%s reads the account's switch as the server's: %s", name, text)
		}
	}
	rules := strings.Join(guideTopicByID("sandbox").Rules, "\n")
	for _, part := range []string{"SANDBOXES_TURNED_OFF", "TURNED_OFF_IN_SETTINGS", "orbit-settings:sandboxesEnabled", "do not retry"} {
		if !strings.Contains(rules, part) {
			t.Errorf("the sandbox topic does not say %q", part)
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
		"sandbox_create": {"a .env included", "30 days", "8 GiB", "follows cpu at 4 GiB per core", "disk at 8 GiB per core", "ask for cpu 2", "set by this server's administrator in Admin (16 cores unless they changed it)"},
		"sandbox_wake":   {"does NOT reseed", "orbit sandbox cp", "30 days", "follows cpu at 4 GiB per core", "grows the disk to what that cpu gives", "never shrinks the disk", "woken with more cpu"},
		"sandbox_stop":   {"30 days", "Stopping one that has not run yet cancels it: nothing is kept and it cannot be woken."},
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
	if steps, err := json.Marshal(topic.Steps); err == nil {
		if !strings.Contains(string(steps), "cancels it: nothing is kept and it cannot be woken") {
			t.Errorf("the sandbox topic's sandbox_stop step does not warn of cancelling before first run: %s", steps)
		}
	}
	for _, part := range []string{"30 days", "does not reseed", "8 GiB", "follows cpu at 4 GiB", "disk at 8 GiB per core", "grows the disk to what that cpu gives", "never shrinks the disk", "memory limit", "woken with more cpu", "16 cores unless they changed it"} {
		if !strings.Contains(rules, part) {
			t.Errorf("the sandbox topic does not say %q", part)
		}
	}
	// Memory and disk are not inputs, and no fixed ceiling is told: neither the tools nor the topic name memoryGiB,
	// diskGiB or a ceiling.
	for name, said := range map[string]string{"sandbox_create": text["sandbox_create"], "sandbox_wake": text["sandbox_wake"], "the sandbox topic": rules} {
		for _, gone := range []string{"memoryGiB", "diskGiB", "ceiling", "more memory, up to"} {
			if strings.Contains(said, gone) {
				t.Errorf("%s still says %q", name, gone)
			}
		}
	}
}

// §7.1: cpu is the one size sandbox_create and sandbox_wake take. memoryGiB and diskGiB are in neither schema, and a
// call that still names one is refused before anything is sent, with what to set instead.
func TestSandboxToolsTakeCpuAndNoMemory(t *testing.T) {
	for _, tool := range toolDescriptors(true, true) {
		name := tool["name"].(string)
		if name != "sandbox_create" && name != "sandbox_wake" {
			continue
		}
		props := tool["inputSchema"].(map[string]interface{})["properties"].(map[string]interface{})
		for _, gone := range []string{"memoryGiB", "diskGiB"} {
			if _, ok := props[gone]; ok {
				t.Errorf("%s still offers %s", name, gone)
			}
		}
		cpu, ok := props["cpu"].(map[string]interface{})
		if !ok || cpu["type"] != "number" || !strings.Contains(cpu["description"].(string), "steps of 0.5") || !strings.Contains(cpu["description"].(string), "4 GiB per core") {
			t.Errorf("%s's cpu: %#v", name, props["cpu"])
		}
	}
	sent := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { sent++ }))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", sandboxOn: true}
	for tool, args := range map[string]map[string]interface{}{
		"sandbox_create": {"purpose": "Run the pg specs", "memoryGiB": 8},
		"sandbox_wake":   {"id": "sb1", "memoryGiB": 8, "cpu": 2},
	} {
		result := s.callTool(tool, args)
		want := tool + ": memoryGiB is not an input: memory follows cpu at 4 GiB per core; set cpu instead"
		if result["isError"] != true || sandboxResultText(result) != want {
			t.Errorf("%s with memoryGiB: %#v", tool, result)
		}
	}
	for tool, args := range map[string]map[string]interface{}{
		"sandbox_create": {"purpose": "Run the pg specs", "diskGiB": 20},
		"sandbox_wake":   {"id": "sb1", "diskGiB": 20, "cpu": 2},
	} {
		result := s.callTool(tool, args)
		want := tool + ": diskGiB is not an input: disk follows cpu at 8 GiB per core; set cpu instead"
		if result["isError"] != true || sandboxResultText(result) != want {
			t.Errorf("%s with diskGiB: %#v", tool, result)
		}
	}
	if sent != 0 {
		t.Errorf("a call naming memoryGiB or diskGiB reached the server %d times", sent)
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

// sandbox_create's schema asks for a purpose and says what to write: one short sentence, with the example, that the
// owner sees as the sandbox's title. sandbox_list's rows carry it.
func TestSandboxCreateSchemaRequiresAPurpose(t *testing.T) {
	tools := map[string]map[string]interface{}{}
	for _, tool := range toolDescriptors(true, true) {
		if name := tool["name"].(string); sandboxToolNames[name] {
			tools[name] = tool
		}
	}
	create := tools["sandbox_create"]
	input := create["inputSchema"].(map[string]interface{})
	required, _ := input["required"].([]string)
	if len(required) != 1 || required[0] != "purpose" {
		t.Errorf("sandbox_create requires %v, want purpose alone", input["required"])
	}
	purpose, _ := input["properties"].(map[string]interface{})["purpose"].(map[string]interface{})
	if purpose["type"] != "string" || purpose["maxLength"] != 200 {
		t.Errorf("purpose is %+v, want a string of at most 200 characters", purpose)
	}
	example := `"Run the apiserver pg specs for the canary fix"`
	for where, text := range map[string]string{"the tool": create["description"].(string), "the input": asString(purpose["description"])} {
		for _, part := range []string{"one short sentence", "what you will do in the sandbox", example, "title"} {
			if !strings.Contains(text, part) {
				t.Errorf("%s's description does not say %q: %s", where, part, text)
			}
		}
	}
	// No other sandbox tool takes one: a wake keeps the purpose the sandbox was created with.
	for _, name := range sandboxToolList[1:] {
		if _, has := tools[name]["inputSchema"].(map[string]interface{})["properties"].(map[string]interface{})["purpose"]; has {
			t.Errorf("%s takes a purpose", name)
		}
	}
	// What the tools answer names it: the receipt, and each row of the list.
	receipt := create["outputSchema"].(map[string]interface{})["properties"].(map[string]interface{})
	rows := tools["sandbox_list"]["outputSchema"].(map[string]interface{})["properties"].(map[string]interface{})["sandboxes"].(map[string]interface{})["items"].(map[string]interface{})["properties"].(map[string]interface{})
	for where, props := range map[string]map[string]interface{}{"sandbox_create's receipt": receipt, "sandbox_list's rows": rows} {
		if _, has := props["purpose"]; !has {
			t.Errorf("%s has no purpose", where)
		}
	}
	if text := tools["sandbox_list"]["description"].(string); !strings.Contains(text, "its purpose") {
		t.Errorf("sandbox_list does not say it shows the purpose: %s", text)
	}
	topic := guideTopicByID("sandbox")
	for _, step := range topic.Steps {
		if step.Op == "sandbox_create" && !strings.Contains(step.Why, "purpose is required") {
			t.Errorf("the guide's sandbox_create step does not ask for a purpose: %s", step.Why)
		}
	}
}

// A sandbox_create with no purpose, or a blank one, is refused by the tool in English before anything is sent; one
// over 200 characters too. A given purpose goes to the route on one line, trimmed.
func TestSandboxCreateToolRefusesWithoutAPurpose(t *testing.T) {
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		bodies = append(bodies, string(raw))
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte(`{"id":"sb1","state":"RESOLVING","purpose":"Run the pg specs for the canary fix"}`))
	}))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", sandboxOn: true}
	want := `sandbox_create needs purpose: say what you will do in the sandbox, in one short sentence, for example "Run the apiserver pg specs for the canary fix"`
	for name, args := range map[string]map[string]interface{}{
		"none":         {"cpu": 2},
		"empty":        {"purpose": ""},
		"blank":        {"purpose": " \t\n "},
		"not a string": {"purpose": 42},
		"null":         {"purpose": nil},
	} {
		result := s.callTool("sandbox_create", args)
		if result["isError"] != true || sandboxResultText(result) != want {
			t.Errorf("%s: %#v", name, result)
		}
	}
	long := s.callTool("sandbox_create", map[string]interface{}{"purpose": strings.Repeat("x", 201)})
	if text := sandboxResultText(long); long["isError"] != true || text != "sandbox_create's purpose is one short sentence of at most 200 characters; this one has 201" {
		t.Errorf("201 characters: %#v", long)
	}
	if len(bodies) != 0 {
		t.Fatalf("a refused create reached the server: %v", bodies)
	}
	result := s.callTool("sandbox_create", map[string]interface{}{"purpose": "  Run the pg specs\n for the canary fix ", "cpu": 2})
	if result["isError"] == true {
		t.Fatalf("with a purpose: %s", sandboxResultText(result))
	}
	if len(bodies) != 1 || strings.TrimSpace(bodies[0]) != `{"cpu":2,"purpose":"Run the pg specs for the canary fix"}` {
		t.Errorf("sent %v", bodies)
	}
	if !strings.Contains(sandboxResultText(result), `"purpose": "Run the pg specs for the canary fix"`) {
		t.Errorf("the receipt does not show the purpose: %s", sandboxResultText(result))
	}
	// 200 characters, counted as characters and not bytes, is allowed.
	if result := s.callTool("sandbox_create", map[string]interface{}{"purpose": strings.Repeat("é", 200)}); result["isError"] == true {
		t.Errorf("200 characters: %s", sandboxResultText(result))
	}
}

// sandbox_list shows each sandbox's purpose as the server answers it, null for one made before create asked.
func TestSandboxListShowsThePurpose(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`[{"id":"sb1","state":"RUNNING","purpose":"Run the pg specs for the canary fix"},{"id":"sb0","state":"STOPPED","purpose":null}]`))
	}))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", sandboxOn: true}
	result := s.callTool("sandbox_list", map[string]interface{}{})
	var data struct {
		Sandboxes []struct {
			ID      string  `json:"id"`
			Purpose *string `json:"purpose"`
		} `json:"sandboxes"`
	}
	raw, _ := json.Marshal(result["structuredContent"])
	if err := json.Unmarshal(raw, &data); err != nil || len(data.Sandboxes) != 2 {
		t.Fatalf("sandbox_list structured content: %s", raw)
	}
	if data.Sandboxes[0].Purpose == nil || *data.Sandboxes[0].Purpose != "Run the pg specs for the canary fix" || data.Sandboxes[1].Purpose != nil {
		t.Errorf("purposes: %s", raw)
	}
	if text := sandboxResultText(result); !strings.Contains(text, `"purpose":"Run the pg specs for the canary fix"`) {
		t.Errorf("the text an agent reads has no purpose: %s", text)
	}
}

// §16.5: a create or a wake queued at the call answers QUEUED with its position, since when it waits and the message,
// as the server sent them; the schema names QUEUED and the queue's fields, and since S35 no time it stops waiting;
// both descriptions and the guide's topic say what the queue asks of an agent.
func TestSandboxToolsCarryTheQueue(t *testing.T) {
	const message = "Orbit Cloud has no room for this sandbox right now, so it is queued: position 2. It starts when room frees, and this session is told. " +
		"It waits until then unless it is stopped. Nothing is stopped to make room."
	receipt := map[string]interface{}{"id": "sb1", "state": "QUEUED", "queuePosition": 2, "queuedAt": "2026-12-05T14:02:00.000Z", "message": message}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			_ = json.NewEncoder(w).Encode([]interface{}{receipt})
			return
		}
		_ = json.NewEncoder(w).Encode(receipt)
	}))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", sandboxOn: true}
	for name, args := range map[string]map[string]interface{}{
		"sandbox_create": {"purpose": "Run the pg specs"},
		"sandbox_wake":   {"id": "sb1"},
		"sandbox_list":   {},
	} {
		result := s.callTool(name, args)
		text := sandboxResultText(result)
		if result["isError"] == true {
			t.Errorf("%s: a queued sandbox is not an error: %s", name, text)
		}
		wantParts := []string{`"state": "QUEUED"`, `"queuePosition": 2`, `"queuedAt": "2026-12-05T14:02:00.000Z"`, message}
		if name == "sandbox_list" {
			wantParts = []string{`"state":"QUEUED"`, `"queuePosition":2`, `"queuedAt":"2026-12-05T14:02:00.000Z"`, message}
		}
		for _, part := range wantParts {
			if !strings.Contains(text, part) {
				t.Errorf("%s does not show %s: %s", name, part, text)
			}
		}
	}

	const advice = "When Orbit Cloud is full, a create or a wake is queued until room frees, and you are told when it starts. " +
		"Do not create a duplicate while you wait; stop a queued sandbox if you no longer need it."
	for _, tool := range toolDescriptors(true, true) {
		name := tool["name"].(string)
		if !sandboxToolNames[name] {
			continue
		}
		if says := strings.Contains(tool["description"].(string), advice); says != (name == "sandbox_create" || name == "sandbox_wake") {
			t.Errorf("%s says the queue's advice: %v", name, says)
		}
		schema, ok := tool["outputSchema"].(map[string]interface{})
		if !ok || sandboxPreviewToolNames[name] {
			continue // mount and preview tools answer about the mount/preview, not with a sandbox's view
		}
		out := schema["properties"].(map[string]interface{})
		if name == "sandbox_list" {
			out = out["sandboxes"].(map[string]interface{})["items"].(map[string]interface{})["properties"].(map[string]interface{})
		}
		if state := out["state"].(map[string]interface{})["description"].(string); !strings.Contains(state, "QUEUED") {
			t.Errorf("%s's schema does not name QUEUED among the states: %s", name, state)
		}
		for _, field := range []string{"queuePosition", "queuedAt"} {
			if _, ok := out[field]; !ok {
				t.Errorf("%s's schema has no %s", name, field)
			}
		}
		if _, ok := out["queueEndsAt"]; ok {
			t.Errorf("%s's schema still names queueEndsAt: nothing fills it since S35", name)
		}
		if strings.Contains(tool["description"].(string), "30 minutes") {
			t.Errorf("%s still names the queue's removed limit", name)
		}
	}
	topic := guideTopicByID("sandbox")
	if topic == nil || !strings.Contains(strings.Join(topic.Rules, "\n"), advice) {
		t.Errorf("the sandbox topic does not say the queue's advice")
	}
	if rules := strings.Join(topic.Rules, "\n"); strings.Contains(rules, "stops waiting") || strings.Contains(rules, "30 minutes") {
		t.Errorf("the sandbox topic still names a time the queue stops waiting: %s", rules)
	}
}

func TestSandboxListSendsFiltersAndPaginationToPageRoute(t *testing.T) {
	var seenPath, seenQuery string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPath = r.URL.Path
		seenQuery = r.URL.RawQuery
		_, _ = w.Write([]byte(`{"items":[{"id":"sb1","state":"STOPPED","purpose":"Postgres pg specs","imageRef":"orbit-sandbox","imageDigest":"sha256:` + strings.Repeat("a", 64) + `","createdBySessionId":"sess-0","ttlMinutes":120,"stopsAt":null,"runsForSessionId":"sess-1","diskGiB":20}],"nextCursor":"cur-2","total":42}`))
	}))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", sandboxOn: true}

	result := s.callTool("sandbox_list", map[string]interface{}{
		"query":  "postgres",
		"state":  "wakeable",
		"mine":   true,
		"limit":  float64(15),
		"cursor": "cur-1",
	})
	if result["isError"] == true {
		t.Fatalf("sandbox_list error: %s", sandboxResultText(result))
	}
	if seenPath != "/api/runner/sandboxes/page" {
		t.Fatalf("path = %q, want /api/runner/sandboxes/page", seenPath)
	}
	for _, part := range []string{"query=postgres", "state=wakeable", "mine=true", "limit=15", "cursor=cur-1"} {
		if !strings.Contains(seenQuery, part) {
			t.Errorf("query %q missing %q", seenQuery, part)
		}
	}
	text := sandboxResultText(result)
	if !strings.Contains(text, `Showing 1 of 42 sandbox(es)`) || !strings.Contains(text, `cursor="cur-2"`) {
		t.Errorf("summary header missing count/cursor: %s", text)
	}
	// Summary omits bulky/redundant fields and nulls.
	for _, omitted := range []string{"imageDigest", "createdBySessionId", "ttlMinutes", "stopsAt"} {
		if strings.Contains(text, omitted) {
			t.Errorf("summary text still includes %q: %s", omitted, text)
		}
	}
	// summary=false returns the full record including imageDigest.
	full := s.callTool("sandbox_list", map[string]interface{}{"summary": false, "limit": float64(5)})
	if full["isError"] == true {
		t.Fatalf("sandbox_list summary=false error: %s", sandboxResultText(full))
	}
	if !strings.Contains(sandboxResultText(full), `"imageDigest"`) {
		t.Errorf("summary=false omitted imageDigest: %s", sandboxResultText(full))
	}
}

func TestSandboxListFallsBackToLegacyRouteAndPagesClientSide(t *testing.T) {
	var paths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		if r.URL.Path == "/api/runner/sandboxes/page" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`[
			{"id":"sb-failed","state":"FAILED","purpose":"Old failed postgres","imageRef":"orbit-sandbox","runsForSessionId":"sess-2","diskGiB":0},
			{"id":"sb-stop1","state":"STOPPED","purpose":"Postgres integration 1","imageRef":"orbit-sandbox","runsForSessionId":"sess-2","diskGiB":20},
			{"id":"sb-stop2","state":"STOPPED","purpose":"Postgres integration 2","imageRef":"orbit-sandbox","runsForSessionId":"sess-2","diskGiB":20},
			{"id":"sb-mine","state":"RUNNING","purpose":"Postgres mine","imageRef":"orbit-sandbox","runsForSessionId":"sess-1","diskGiB":20},
			{"id":"sb-other","state":"STOPPED","purpose":"Web vitest","imageRef":"orbit-sandbox","runsForSessionId":"sess-2","diskGiB":10}
		]`))
	}))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", sandboxOn: true}

	first := s.callTool("sandbox_list", map[string]interface{}{"query": "postgres", "limit": float64(2)})
	if first["isError"] == true {
		t.Fatalf("first page: %s", sandboxResultText(first))
	}
	if len(paths) != 2 || paths[0] != "/api/runner/sandboxes/page" || paths[1] != "/api/runner/sandboxes" {
		t.Fatalf("paths = %v, want /page then legacy fallback", paths)
	}
	sc, _ := first["structuredContent"].(map[string]interface{})
	rows, _ := sc["sandboxes"].([]any)
	if sc["total"] != 4 || len(rows) != 2 {
		t.Fatalf("first page total=%v len=%d", sc["total"], len(rows))
	}
	// Bucket order: mine first, then stopped, then failed.
	if rows[0].(map[string]any)["id"] != "sb-mine" || rows[1].(map[string]any)["id"] != "sb-stop1" {
		t.Fatalf("unexpected order on page 1: %#v", rows)
	}
	nextCursor, _ := sc["nextCursor"].(string)
	if nextCursor == "" {
		t.Fatalf("expected nextCursor on page 1")
	}

	second := s.callTool("sandbox_list", map[string]interface{}{"query": "postgres", "limit": float64(2), "cursor": nextCursor})
	sc2, _ := second["structuredContent"].(map[string]interface{})
	rows2, _ := sc2["sandboxes"].([]any)
	if len(rows2) != 2 || rows2[0].(map[string]any)["id"] != "sb-stop2" || rows2[1].(map[string]any)["id"] != "sb-failed" {
		t.Fatalf("unexpected page 2: %#v", rows2)
	}
	if _, hasMore := sc2["nextCursor"]; hasMore {
		t.Errorf("last page still carried nextCursor: %v", sc2["nextCursor"])
	}
}

func TestSandboxListSummaryShrinksToStayUnderBudget(t *testing.T) {
	all := make([]map[string]interface{}, 100)
	for i := range all {
		all[i] = map[string]interface{}{
			"id":               "sb-" + strings.Repeat("0", 3) + string(rune('a'+i%26)) + string(rune('a'+(i/26)%26)),
			"state":            "STOPPED",
			"purpose":          strings.Repeat("Run integration specs for service ", 5),
			"imageRef":         "10.66.0.3:30500/orbit-sandbox@sha256:" + strings.Repeat("b", 64),
			"cpuMillis":        2000,
			"memoryMiB":        8192,
			"diskGiB":          20,
			"runsForSessionId": "sess-1",
			"stopReason":       "AGENT",
			"purgeAt":          "2027-01-06T00:00:00.000Z",
			"createdAt":        "2026-12-07T00:00:00.000Z",
		}
	}
	var limits []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		limits = append(limits, r.URL.Query().Get("limit"))
		lim := 100
		if v := r.URL.Query().Get("limit"); v != "" {
			_ = json.Unmarshal([]byte(v), &lim)
		}
		if lim > len(all) {
			lim = len(all)
		}
		var next interface{}
		if lim < len(all) {
			next = "next-page"
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"items": all[:lim], "total": len(all), "nextCursor": next})
	}))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", sandboxOn: true}

	result := s.callTool("sandbox_list", map[string]interface{}{"limit": float64(100)})
	if result["isError"] == true {
		t.Fatalf("budgeted sandbox_list error: %s", sandboxResultText(result))
	}
	text := sandboxResultText(result)
	if len(text) > toolResultBudget {
		t.Fatalf("sandbox_list summary = %d bytes, over budget %d", len(text), toolResultBudget)
	}
	if len(limits) < 2 {
		t.Errorf("expected sandbox_list to shrink limit from 100, saw limits %v", limits)
	}
	if !strings.Contains(text, `cursor="next-page"`) {
		t.Errorf("shrunk page missing nextCursor: %s", text[:200])
	}
}

func TestSandboxListValidatesInputsBeforeSending(t *testing.T) {
	sent := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { sent++ }))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", sandboxOn: true}

	for name, args := range map[string]map[string]interface{}{
		"limit zero":  {"limit": float64(0)},
		"limit huge":  {"limit": float64(101)},
		"limit float": {"limit": 1.5},
		"bad state":   {"state": "PURGED"},
		"bad mine":    {"mine": "true"},
		"long query":  {"query": strings.Repeat("x", maxSandboxListQuery+1)},
	} {
		res := s.callTool("sandbox_list", args)
		if res["isError"] != true {
			t.Errorf("%s: expected error, got %#v", name, res)
		}
	}
	if sent != 0 {
		t.Errorf("invalid sandbox_list calls reached server %d times", sent)
	}
}

func TestSandboxListAndFallbackHandleCancelledState(t *testing.T) {
	var seenQuery string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/runner/sandboxes/page" {
			seenQuery = r.URL.RawQuery
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`[
			{"id":"sb-cancel","state":"CANCELLED","purpose":"Cancelled pre-run","imageRef":"orbit-sandbox","runsForSessionId":"sess-2","stopReason":"AGENT","diskGiB":0},
			{"id":"sb-stopped","state":"STOPPED","purpose":"Stopped kept","imageRef":"orbit-sandbox","runsForSessionId":"sess-2","diskGiB":20}
		]`))
	}))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", sandboxOn: true}

	filtered := s.callTool("sandbox_list", map[string]interface{}{"state": "CANCELLED"})
	if filtered["isError"] == true {
		t.Fatalf("sandbox_list state=CANCELLED failed: %s", sandboxResultText(filtered))
	}
	if !strings.Contains(seenQuery, "state=CANCELLED") {
		t.Errorf("query %q missing state=CANCELLED", seenQuery)
	}
	sc := filtered["structuredContent"].(map[string]any)
	rows := sc["sandboxes"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["id"] != "sb-cancel" {
		t.Fatalf("state=CANCELLED fallback returned %#v", rows)
	}

	wakeable := s.callTool("sandbox_list", map[string]interface{}{"state": "wakeable"})
	if wrows := wakeable["structuredContent"].(map[string]any)["sandboxes"].([]any); len(wrows) != 1 || wrows[0].(map[string]any)["id"] != "sb-stopped" {
		t.Fatalf("state=wakeable must exclude CANCELLED: %#v", wrows)
	}

	active := s.callTool("sandbox_list", map[string]interface{}{"state": "active"})
	if arows := active["structuredContent"].(map[string]any)["sandboxes"].([]any); len(arows) != 0 {
		t.Fatalf("state=active must exclude CANCELLED: %#v", arows)
	}

	all := s.callTool("sandbox_list", map[string]interface{}{})
	allRows := all["structuredContent"].(map[string]any)["sandboxes"].([]any)
	if len(allRows) != 2 || allRows[0].(map[string]any)["id"] != "sb-stopped" || allRows[1].(map[string]any)["id"] != "sb-cancel" {
		t.Fatalf("expected stopped (bucket 2) before cancelled (bucket 3): %#v", allRows)
	}
}

func TestSandboxPreviewToolsListedOnlyWhenClaimOn(t *testing.T) {
	for _, env := range []string{"", "off", "0", "nonsense"} {
		t.Setenv(envPreview, env)
		s := &mcpServer{sessionID: "s", sandboxOn: true, previewOn: previewToolsEnabledFromEnv()}
		for _, name := range []string{"sandbox_expose", "sandbox_unexpose"} {
			if listsTool(s, name) {
				t.Errorf("ORBIT_PREVIEW=%q: %s is listed", env, name)
			}
		}
		if !listsTool(s, "sandbox_create") {
			t.Errorf("ORBIT_PREVIEW=%q: sandbox_create missing while sandboxOn=true", env)
		}
	}
	for _, env := range []string{"on", "1", "true"} {
		t.Setenv(envPreview, env)
		s := &mcpServer{sessionID: "s", sandboxOn: true, previewOn: previewToolsEnabledFromEnv()}
		for _, name := range []string{"sandbox_expose", "sandbox_unexpose"} {
			if !listsTool(s, name) {
				t.Errorf("ORBIT_PREVIEW=%s: %s is not listed", env, name)
			}
		}
	}
	// When sandboxes are off, previews are off too.
	s := &mcpServer{sessionID: "s", sandboxOn: false, previewOn: true}
	for _, name := range []string{"sandbox_expose", "sandbox_unexpose"} {
		if listsTool(s, name) {
			t.Errorf("sandboxOn=false: %s is listed", name)
		}
	}
}

func TestSandboxPreviewEnvFollowsClaimField(t *testing.T) {
	if previewEnv(true) != "on" || previewEnv(false) != "off" {
		t.Fatalf("previewEnv: %q %q", previewEnv(true), previewEnv(false))
	}
	pairs := strings.Join(codexOrbitSessionEnv(&ClaimedSession{PreviewEnabled: true}), "\n")
	if !strings.Contains(pairs, envPreview+"=on") {
		t.Errorf("a claim with PreviewEnabled=true gives no %s=on", envPreview)
	}
	if pairs = strings.Join(codexOrbitSessionEnv(&ClaimedSession{}), "\n"); !strings.Contains(pairs, envPreview+"=off") {
		t.Errorf("a claim with PreviewEnabled=false gives no %s=off", envPreview)
	}
}

func TestSandboxPreviewSchemasAndDescriptions(t *testing.T) {
	tools := map[string]map[string]interface{}{}
	for _, tool := range toolDescriptors(true, true) {
		tools[tool["name"].(string)] = tool
	}
	expose := tools["sandbox_expose"]
	if expose == nil {
		t.Fatal("sandbox_expose missing")
	}
	props := expose["inputSchema"].(map[string]interface{})["properties"].(map[string]interface{})
	for _, field := range []string{"id", "port", "command", "cwd", "name", "visibility", "publicMinutes"} {
		if _, ok := props[field]; !ok {
			t.Errorf("sandbox_expose missing input %q", field)
		}
	}
	outProps := expose["outputSchema"].(map[string]interface{})["properties"].(map[string]interface{})
	if _, ok := outProps["preview"]; !ok {
		t.Errorf("sandbox_expose outputSchema missing preview")
	}
	commandDesc := asString(props["command"].(map[string]interface{})["description"])
	for _, want := range []string{"shown to the owner", "file inside the sandbox"} {
		if !strings.Contains(commandDesc, want) {
			t.Errorf("sandbox_expose's command does not say %q: %s", want, commandDesc)
		}
	}
	unexpose := tools["sandbox_unexpose"]
	if unexpose == nil {
		t.Fatal("sandbox_unexpose missing")
	}
	unProps := unexpose["inputSchema"].(map[string]interface{})["properties"].(map[string]interface{})
	for _, field := range []string{"id", "port"} {
		if _, ok := unProps[field]; !ok {
			t.Errorf("sandbox_unexpose missing input %q", field)
		}
	}
	// sandbox_list view schema includes previews[].
	listOut := tools["sandbox_list"]["outputSchema"].(map[string]interface{})["properties"].(map[string]interface{})
	rowProps := listOut["sandboxes"].(map[string]interface{})["items"].(map[string]interface{})["properties"].(map[string]interface{})
	if _, ok := rowProps["previews"]; !ok {
		t.Errorf("sandbox_list outputSchema row missing previews[]")
	}
	// Descriptions and sandbox guide topic carry §5.1 guidance.
	desc := expose["description"].(string)
	rules := strings.Join(guideTopicByID("sandbox").Rules, "\n")
	for _, want := range []string{"127.0.0.1", "1024-65535", "orbit sandbox exec <id> -- curl localhost:<port>", "owner-only"} {
		if !strings.Contains(desc, want) {
			t.Errorf("sandbox_expose description missing %q: %s", want, desc)
		}
		if !strings.Contains(rules, want) {
			t.Errorf("sandbox guide rules missing %q", want)
		}
	}
}

func TestSandboxExposeAndUnexposeRequestsAndReceipts(t *testing.T) {
	// Invalid ports and visibility are refused before hitting the server.
	for _, bad := range []map[string]interface{}{
		{"id": "sb1"},
		{"id": "sb1", "port": 80},
		{"id": "sb1", "port": 65536},
		{"id": "sb1", "port": 3000, "visibility": "anyone"},
		{"id": "sb1", "port": 3000, "publicMinutes": 0},
		{"id": "sb1", "port": 3000, "publicMinutes": 10081},
	} {
		if _, _, _, err := sandboxRequest("sandbox_expose", bad); err == nil {
			t.Errorf("sandbox_expose accepted invalid args %+v", bad)
		}
	}
	if _, _, _, err := sandboxRequest("sandbox_unexpose", map[string]interface{}{"id": "sb1", "port": 80}); err == nil {
		t.Error("sandbox_unexpose accepted port 80")
	}

	// Old runner (previewOn=false) refuses stray calls without hitting the server.
	var reached bool
	offSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { reached = true }))
	defer offSrv.Close()
	offMCP := &mcpServer{t: NewTransport(offSrv.URL, "tok"), sessionID: "s", sandboxOn: true, previewOn: false}
	for _, name := range []string{"sandbox_expose", "sandbox_unexpose"} {
		res := offMCP.callTool(name, map[string]interface{}{"id": "sb1", "port": 3000})
		if res["isError"] != true || !strings.Contains(sandboxResultText(res), previewsOffMessage) {
			t.Errorf("old runner %s: %#v", name, res)
		}
	}
	if reached {
		t.Error("off preview call reached the server")
	}

	// Request building, pendingPublicApproval receipt, and sandbox_list previews[].
	type hit struct{ method, path, session, body string }
	var hits []hit
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		hits = append(hits, hit{r.Method, r.URL.Path, r.Header.Get("X-Orbit-Session-Id"), string(raw)})
		switch r.URL.Path {
		case "/api/runner/sandboxes/sb1/expose":
			_, _ = w.Write([]byte(`{"preview":{"id":"p1","sandboxId":"sb1","url":"https://p1.preview.invalid","port":3000,"visibility":"owner","state":"LIVE","publicUntil":null,"pendingPublicApproval":true}}`))
		case "/api/runner/sandboxes/sb1/unexpose":
			_, _ = w.Write([]byte(`{"sandboxId":"sb1","port":3000,"unexposed":true}`))
		case "/api/runner/sandboxes/page":
			_, _ = w.Write([]byte(`{"items":[{"id":"sb1","state":"RUNNING","previews":[{"id":"p1","url":"https://p1.preview.invalid","port":3000,"visibility":"owner","state":"LIVE"}]}],"total":1}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	s := &mcpServer{t: NewTransport(srv.URL, "tok"), sessionID: "sess-1", sandboxOn: true, previewOn: true}

	res := s.callTool("sandbox_expose", map[string]interface{}{"id": "sb1", "port": 3000, "name": "web", "visibility": "public", "publicMinutes": 60,
		"command": "python3 -m http.server 3000", "cwd": "/work/dist"})
	if res["isError"] == true {
		t.Fatalf("sandbox_expose failed: %s", sandboxResultText(res))
	}
	if len(hits) != 1 || hits[0].method != "POST" || hits[0].path != "/api/runner/sandboxes/sb1/expose" || hits[0].session != "sess-1" {
		t.Fatalf("expose hits = %+v", hits)
	}
	var sent map[string]interface{}
	if err := json.Unmarshal([]byte(hits[0].body), &sent); err != nil {
		t.Fatal(err)
	}
	if sent["port"] != float64(3000) || sent["name"] != "web" || sent["visibility"] != "public" || sent["publicMinutes"] != float64(60) ||
		sent["command"] != "python3 -m http.server 3000" || sent["cwd"] != "/work/dist" {
		t.Errorf("expose body = %+v", sent)
	}
	txt := sandboxResultText(res)
	if !strings.Contains(txt, "pendingPublicApproval") || !strings.Contains(txt, "confirm a card") {
		t.Errorf("pending public approval receipt missing card note: %s", txt)
	}

	hits = nil
	unres := s.callTool("sandbox_unexpose", map[string]interface{}{"id": "sb1", "port": 3000})
	if unres["isError"] == true {
		t.Fatalf("sandbox_unexpose failed: %s", sandboxResultText(unres))
	}
	if len(hits) != 1 || hits[0].method != "POST" || hits[0].path != "/api/runner/sandboxes/sb1/unexpose" || strings.TrimSpace(hits[0].body) != `{"port":3000}` {
		t.Fatalf("unexpose hits = %+v", hits)
	}

	listRes := s.callTool("sandbox_list", map[string]interface{}{})
	if listRes["isError"] == true || !strings.Contains(sandboxResultText(listRes), "https://p1.preview.invalid") {
		t.Errorf("sandbox_list summary missing previews[]: %s", sandboxResultText(listRes))
	}

	// Old base image refusal (409 PREVIEW_BASE_IMAGE_TOO_OLD) is surfaced clearly.
	oldSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"code":"PREVIEW_BASE_IMAGE_TOO_OLD","message":"This sandbox runs an older base image without previews. Stop and wake it to expose a port."}`))
	}))
	defer oldSrv.Close()
	oldMCP := &mcpServer{t: NewTransport(oldSrv.URL, "tok"), sessionID: "sess-1", sandboxOn: true, previewOn: true}
	oldRes := oldMCP.callTool("sandbox_expose", map[string]interface{}{"id": "sb1", "port": 3000})
	if oldRes["isError"] != true || !strings.Contains(sandboxResultText(oldRes), "PREVIEW_BASE_IMAGE_TOO_OLD") || !strings.Contains(sandboxResultText(oldRes), "Stop and wake it") {
		t.Errorf("old base image refusal = %s", sandboxResultText(oldRes))
	}
	if sandboxExposeTimeout <= taskOpTimeout || sandboxExposeTimeout < 90*time.Second {
		t.Errorf("sandboxExposeTimeout = %s, must give clear headroom above the server's answer to a slow start (60s) and taskOpTimeout (%s)", sandboxExposeTimeout, taskOpTimeout)
	}
}
