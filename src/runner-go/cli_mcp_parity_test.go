package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// Operations that deliberately have no CLI command are declared in the operation catalogue
// (operation_catalog.go, CLIExempt) rather than listed here: the catalogue row is what the tool
// description, the capability document and the parity checks all read. TestEveryDeliberateSurfaceGapIsRecorded
// holds that table to the advertised surfaces.

// Params whose CLI spelling is not the mechanical --kebab-case of the MCP name.
var cliParityParamAlias = map[string]string{
	"dependsOnTaskId":  "--depends-on",
	"dependsOnTaskIds": "--depends-on",
	"attachmentIds":    "--attachment-id",
	// Singular at a terminal, like --depends-on above: one flag carries one label and repeats,
	// which is also what makes a label containing a comma expressible.
	"labels": "--label",
	// settings_propose's changes map is one --set KEY=VALUE per setting.
	"changes": "--set",
	// session_create's worktree only ever turns isolation off, so at a terminal it is the switch
	// that says so.
	"worktree": "--no-worktree",
	// One array of {op, taskId, dependsOnTaskId} over MCP; at a terminal the same batch is typed
	// as repeated --add A:B / --remove C:D, because nobody hand-writes JSON into a flag.
	"ops": "--add",
	// `orbit task create --project-id` files new work; the edit door spells the same field
	// `--project`, because there it is one half of a pair — `--no-project` is the detach, and
	// `--project-id`/`--no-project-id` would name the id in one and the relation in the other.
	"projectId":     "--project",
	"visibility":    "--public",
	"publicMinutes": "--minutes",
	"diskGiB":       "--disk",
	// Singular at a terminal for the same reason --label is: one flag carries one path and
	// repeats, and a separator that can occur inside a value is a parser that would silently split
	// a filename in half.
	"conflicts": "--conflict",
	// One flag per target or id at a terminal, repeatable, for the same reason as --label: a watch's
	// targets are typed as --target TASK:<id>, and an await's ids as --task-id / --session-id.
	"targets":    "--target",
	"taskIds":    "--task-id",
	"sessionIds": "--session-id",
	"machineIds": "--machine-id",
	// Singular at a terminal for the same reason: --kind carries one kind and repeats, and --path
	// carries one repo-relative path, which is also what keeps a comma inside a path from being read
	// as a separator.
	"kinds": "--kind",
	"paths": "--path",
	// One section per flag at a terminal, repeatable, as doc/key: wiki_draft's sections are { doc, section } objects.
	"sections": "--section",
	// A CHANGE request's one object is typed as the two flags that fill it; blocksTaskIds repeats one id per flag.
	"change":          "--runner",
	"blocksTaskIds":   "--blocks-task-id",
	"from":            "--from-image",
	"requiredSecrets": "--secret",
	"environment":     "--env",
	"names":           "--name",
	// Singular at a terminal: --folder carries one NAME=PATH and repeats.
	"folders": "--folder",
}

// Tools whose command takes the whole MCP input as ONE JSON document (`--input JSON | --input-file -`),
// because that is the input's shape: a confirmation review is four lists of structured lines, which
// nobody types as flags (docs/owner-confirmation-review-contract.md §3.5, §8 B1). Every parameter is
// then a key of that document, and is documented by its own name inside the --input argument.
var cliParityJSONInputTools = map[string]bool{
	"task_confirmation_review": true,
	"task_confirmation_return": true,
}

// The CLI and the MCP server are two doors onto the same API, and `orbit capabilities` is what an
// agent reads to find the CLI one. So every tool must have a command, and every parameter must be
// named in that command's documented arguments — this is exactly what drifted when session_create
// grew `provider` and `permissionMode` and the hand-written argument list kept quiet about them.
func TestCLICapabilitiesCoverEveryMCPToolAndParameter(t *testing.T) {
	specs := map[string]cliCapabilitySpec{}
	// One direction only: every MCP tool needs a command, and a command needs no tool. The person's
	// own commands (userCLICapabilities: login, logout, whoami, api) have none — MCP runs only inside
	// sessions, where the CLI never acts as the person (docs/personal-access-token-design.md §7.4).
	for _, list := range [][]cliCapabilitySpec{baseCLICapabilities, providerCLICapabilities, projectCLICapabilities, notifyCLICapabilities, ownerRequestCLICapabilities, mergeReceiptCLICapabilities, sessionCLICapabilities, agentCLICapabilities, runnerCLICapabilities, watchCLICapabilities, wikiCLICapabilities, wikiImportCLICapabilities, fileCLICapabilities, driveCLICapabilities, subagentCLICapabilities, settingsCLICapabilities, chatGroupCLICapabilities, browserCLICapabilities, sandboxCLICapabilities, serviceCLICapabilities, userCLICapabilities, guideCLICapabilities} {
		for _, spec := range list {
			specs[spec.Tool] = spec
		}
	}

	for _, descriptor := range toolDescriptors(true, true) {
		name, _ := descriptor["name"].(string)
		if op := catalogOperation(name); op != nil && op.CLIExempt != "" {
			if _, present := specs[name]; present {
				t.Errorf("%s is declared CLI-exempt in the catalogue but has a command", name)
			}
			continue
		}
		spec, ok := specs[name]
		if !ok {
			t.Errorf("MCP tool %q has no CLI command; add one or record why it is exempt", name)
			continue
		}
		documented := strings.Join(spec.Arguments, " ")
		schema, _ := descriptor["inputSchema"].(map[string]interface{})
		props, _ := schema["properties"].(map[string]interface{})
		input := ""
		if cliParityJSONInputTools[name] {
			for _, argument := range spec.Arguments {
				if strings.HasPrefix(argument, "--input ") {
					input = argument
				}
			}
			if input == "" {
				t.Errorf("%s takes its input as one JSON document but documents no --input argument: %v", name, spec.Arguments)
			}
		}
		for _, param := range sortedParamNames(props) {
			if input != "" && regexp.MustCompile(`\b`+param+`\b`).MatchString(input) {
				continue
			}
			if !cliDriveParam(documented, param) {
				t.Errorf("%s does not document MCP parameter %q: %v", name, param, spec.Arguments)
			}
		}
	}
}

// Workspace create has three public doors and one internal HTTP contract. This is the regression
// gate for the failure mode where CreateWorkspaceDto grows a field while the runner HTTP
// whitelist, MCP schema/dispatcher or CLI parser/body silently stays behind. The HTTP whitelist is
// an exported literal that sanitize itself iterates; reading that literal here lets the Go and
// TypeScript halves meet without inventing a second protocol file.
func TestWorkspaceCreateParametersStayInParityAcrossHTTPMCPAndCLI(t *testing.T) {
	httpFields := typescriptStringLiteralArray(t,
		filepath.Join("..", "apiserver", "src", "runner-api", "runner-agents.controller.ts"),
		"ORCHESTRATOR_WORKSPACE_CREATE_FIELDS",
	)

	// The user-facing HTTP DTO is wider by design (human-only authorization/routing fields and
	// rolling-client compatibility fields), but every agent-safe HTTP field must still be accepted
	// there. A field can only be MCP/CLI-portable if the underlying workspace create route knows it.
	publicHTTPFields := typescriptClassFields(t,
		filepath.Join("..", "apiserver", "src", "workspaces", "dto.ts"),
		"CreateWorkspaceDto",
		"UpdateWorkspaceDto",
	)
	publicSet := stringSet(publicHTTPFields)
	for _, field := range httpFields {
		if !publicSet[field] {
			t.Errorf("runner HTTP create field %q is missing from CreateWorkspaceDto", field)
		}
	}

	mcpFields := sortedParamNames(mcpToolProps(toolDescriptors(false, true), "agent_create"))
	assertSameStringSet(t, "MCP agent_create schema vs runner HTTP create", httpFields, mcpFields)

	values := map[string]interface{}{
		"name":               "parity",
		"description":        "every create field",
		"systemPrompt":       "system",
		"appendSystemPrompt": "append",
		"workDir":            "/srv/existing",
		"runnerId":           "runner-2",
		"enableWorktree":     true,
		"env":                map[string]interface{}{"REGION": "eu"},
		"defaultMergeTarget": "main",
	}
	var mcpBody map[string]interface{}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// These fields are put on the owner's card first (agent_write_card_test.go).
		if strings.Contains(r.URL.Path, "/approvals") {
			_, _ = w.Write([]byte(`{"id":"ap1","status":"ALLOWED"}`))
			return
		}
		if r.Method != http.MethodPost || r.URL.Path != "/api/runner/agents" {
			t.Errorf("agent_create hit %s %s", r.Method, r.URL.Path)
		}
		if err := json.NewDecoder(r.Body).Decode(&mcpBody); err != nil {
			t.Errorf("decode MCP create body: %v", err)
		}
		_, _ = w.Write([]byte(`{"id":"workspace-1"}`))
	}))
	defer api.Close()
	mcp := &mcpServer{
		t:                  NewTransport(api.URL, "runner-token"),
		sessionID:          "caller-session",
		orchestrationToken: "session-token",
		allowOrchestration: true,
	}
	if result := mcp.callTool("agent_create", values); result["isError"] == true {
		t.Fatalf("agent_create returned an error: %#v", result["content"])
	}
	assertSameStringSet(t, "MCP forwarded body vs runner HTTP create", httpFields, mapKeys(mcpBody))

	fs := newCLIFlagSet("orbit agent create")
	flags := registerAgentWriteFlags(fs)
	cliFields := []string{}
	fs.VisitAll(func(cliFlag *flag.Flag) {
		switch cliFlag.Name {
		case "enable-worktree":
			cliFields = append(cliFields, "enableWorktree")
		case "env":
			cliFields = append(cliFields, "env")
		default:
			field, ok := agentCLIBodyField[cliFlag.Name]
			if !ok {
				t.Errorf("CLI create flag --%s has no HTTP field mapping", cliFlag.Name)
				return
			}
			cliFields = append(cliFields, field)
		}
	})
	assertSameStringSet(t, "CLI create flags vs runner HTTP create", httpFields, cliFields)
	if err := fs.Parse([]string{
		"--name", "parity",
		"--description", "every create field",
		"--system-prompt", "system",
		"--append-system-prompt", "append",
		"--work-dir", "/srv/existing",
		"--runner-id", "runner-2",
		"--enable-worktree=true",
		"--env", "REGION=eu",
		"--default-merge-target", "main",
	}); err != nil {
		t.Fatal(err)
	}
	cliBody := map[string]interface{}{}
	if err := flags.body(fs, cliBody); err != nil {
		t.Fatal(err)
	}
	assertSameStringSet(t, "CLI forwarded body vs runner HTTP create", httpFields, mapKeys(cliBody))
}

func typescriptStringLiteralArray(t *testing.T, path, name string) []string {
	t.Helper()
	source, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	startMarker := "export const " + name + " = ["
	start := strings.Index(string(source), startMarker)
	if start < 0 {
		t.Fatalf("%s has no %s literal", path, name)
	}
	rest := string(source)[start+len(startMarker):]
	end := strings.Index(rest, "] as const;")
	if end < 0 {
		t.Fatalf("%s has no end for %s literal", path, name)
	}
	matches := regexp.MustCompile(`'([A-Za-z][A-Za-z0-9]*)'`).FindAllStringSubmatch(rest[:end], -1)
	fields := make([]string, 0, len(matches))
	for _, match := range matches {
		fields = append(fields, match[1])
	}
	if len(fields) == 0 {
		t.Fatalf("%s %s has no fields", path, name)
	}
	return fields
}

func typescriptClassFields(t *testing.T, path, className, nextClassName string) []string {
	t.Helper()
	source, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	startMarker := "export class " + className + " {"
	start := strings.Index(string(source), startMarker)
	if start < 0 {
		t.Fatalf("%s has no %s", path, className)
	}
	rest := string(source)[start+len(startMarker):]
	end := strings.Index(rest, "export class "+nextClassName+" {")
	if end < 0 {
		t.Fatalf("%s has no %s after %s", path, nextClassName, className)
	}
	// Decorators and the property often share one line (`@IsOptional() @IsString() workDir?:`),
	// so anchor on the TypeScript property punctuation rather than the beginning of the line.
	matches := regexp.MustCompile(`\b([A-Za-z][A-Za-z0-9]*)[!?]:`).FindAllStringSubmatch(rest[:end], -1)
	fields := make([]string, 0, len(matches))
	for _, match := range matches {
		fields = append(fields, match[1])
	}
	return fields
}

func stringSet(values []string) map[string]bool {
	out := make(map[string]bool, len(values))
	for _, value := range values {
		out[value] = true
	}
	return out
}

func mapKeys(values map[string]interface{}) []string {
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	return keys
}

func assertSameStringSet(t *testing.T, label string, want, got []string) {
	t.Helper()
	want = append([]string{}, want...)
	got = append([]string{}, got...)
	sort.Strings(want)
	sort.Strings(got)
	if strings.Join(want, "\x00") != strings.Join(got, "\x00") {
		t.Errorf("%s:\nwant %v\n got %v", label, want, got)
	}
}

// A parameter counts as documented when the arguments name its flag (--kebab-case), its
// positional form ([kebab-case]), or the alias the CLI deliberately uses instead.
func cliDriveParam(documented, param string) bool {
	kebab := kebabCase(param)
	if strings.Contains(documented, "--"+kebab) || strings.Contains(documented, "["+kebab+"]") {
		return true
	}
	alias, ok := cliParityParamAlias[param]
	return ok && strings.Contains(documented, alias)
}

func kebabCase(s string) string {
	var b strings.Builder
	for i, r := range s {
		if r >= 'A' && r <= 'Z' {
			if i > 0 {
				b.WriteByte('-')
			}
			b.WriteRune(r + ('a' - 'A'))
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func sortedParamNames(m map[string]interface{}) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// T5 (docs/provider-engine-contract.md §6.1–6.2): the five doors that write a provider take an engine
// on both sides — the MCP tool's schema and the command's documented arguments — and the command's
// parser really accepts it: a flag documented but undefined fails the parse below, as one defined but
// undocumented fails TestPerActionHelpDocumentsEveryAdvertisedFlag.
func TestEngineParameterStaysInParityAcrossCLIAndMCP(t *testing.T) {
	specs := map[string]cliCapabilitySpec{}
	for _, list := range [][]cliCapabilitySpec{baseCLICapabilities, sessionCLICapabilities} {
		for _, spec := range list {
			specs[spec.Tool] = spec
		}
	}
	tools := toolDescriptors(false, true)
	for _, tc := range []struct {
		tool  string
		flags []string
	}{
		{tool: "session_create", flags: []string{"--engine"}},
		{tool: "task_create", flags: []string{"--engine"}},
		{tool: "task_update", flags: []string{"--engine", "--clear-engine"}},
		{tool: "task_batch_pin", flags: []string{"--engine", "--clear-engine"}},
	} {
		t.Run(tc.tool, func(t *testing.T) {
			if _, ok := mcpToolProps(tools, tc.tool)["engine"]; !ok {
				t.Fatalf("MCP %s has no engine property", tc.tool)
			}
			spec, ok := specs[tc.tool]
			if !ok {
				t.Fatalf("no CLI command for %s", tc.tool)
			}
			documented := strings.Join(spec.Arguments, " ")
			if !strings.Contains(documented, engineArgument()) {
				t.Fatalf("%s documents no %s: %v", strings.Join(spec.Argv, " "), engineArgument(), spec.Arguments)
			}
			for _, flag := range tc.flags {
				if !strings.Contains(documented, flag) {
					t.Fatalf("%s documents no %s: %v", strings.Join(spec.Argv, " "), flag, spec.Arguments)
				}
			}
		})
	}
	// The batch door's items are task_create's: the engine is a key of each JSON item at a terminal.
	props := mcpToolProps(tools, "task_create_batch")
	tasks, _ := props["tasks"].(map[string]interface{})
	items, _ := tasks["items"].(map[string]interface{})
	if itemProps, _ := items["properties"].(map[string]interface{}); itemProps["engine"] == nil {
		t.Fatal("MCP task_create_batch items have no engine property")
	}
	if !regexp.MustCompile(`\bengine, provider, model\b`).MatchString(taskActionHelp["create-batch"]) {
		t.Fatal("orbit task create-batch --help does not name an item's engine")
	}

	// Each parser takes the flags it documents: a server that answers every request, so only an
	// undefined flag can fail these.
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"id":"x","changed":0}`))
	}))
	defer api.Close()
	configureCLITestRunner(t, api.URL)
	t.Setenv(envMCPOrchestration, "1")
	t.Setenv("ORBIT_SESSION_ID", "")
	t.Setenv("ORBIT_AGENT_ID", "")
	var out strings.Builder
	for _, args := range [][]string{
		{"create", "--title", "t", "--completion-criterion", "EVIDENCE_JUDGMENT", "--engine", "dsh"},
		{"update", "task-1", "--engine", "dsh"},
		{"update", "task-1", "--clear-engine"},
		{"batch-pin", "--project", "p-1", "--engine", "dsh"},
		{"batch-pin", "--project", "p-1", "--clear-engine"},
	} {
		if err := cmdTaskCLI(args, strings.NewReader(""), &out); err != nil {
			t.Fatalf("orbit task %v: %v", args, err)
		}
	}
	t.Setenv("ORBIT_SESSION_ID", "caller-session")
	t.Setenv(envOrchestrationToken, "session-token")
	if err := cmdSessionCLI([]string{"create", "--prompt", "p", "--engine", "dsh"}, strings.NewReader(""), &out); err != nil {
		t.Fatalf("orbit session create --engine: %v", err)
	}
}

func TestWorkspaceMachineCLIAndMCPShareAuthority(t *testing.T) {
	const path = "/api/runner/workspaces/workspace-1/machines"
	for _, tc := range []struct {
		action, request string
		flags           []string
		args            map[string]interface{}
		gated           bool
	}{
		{"list", "GET " + path, nil, nil, false},
		{"attach", "POST " + path, []string{"--runner-id", "runner-2", "--folder", "repo"}, map[string]interface{}{"runnerId": "runner-2", "folder": "repo"}, true},
		{"update", "PATCH " + path + "/m2", []string{"--machine-id", "m2", "--work-dir", "/srv/repo", "--env", "REGION=eu"}, map[string]interface{}{"machineId": "m2", "workDir": "/srv/repo", "env": map[string]interface{}{"REGION": "eu"}}, true},
		{"detach", "DELETE " + path + "/m2", []string{"--machine-id", "m2"}, map[string]interface{}{"machineId": "m2"}, true},
		{"reorder", "POST " + path + "/reorder", []string{"--machine-id", "m2", "--machine-id", "m1"}, map[string]interface{}{"machineIds": []interface{}{"m2", "m1"}}, false},
	} {
		t.Run(tc.action, func(t *testing.T) {
			srv, cliHits, cliCard, cliWrite := agentWriteServer(t, `{"status":"ALLOWED"}`)
			orchestratingCLISession(t, srv.URL)
			argv := append([]string{"machine-" + tc.action, "workspace-1"}, tc.flags...)
			if err := cmdAgentCLI(argv, &bytes.Buffer{}); err != nil {
				t.Fatal(err)
			}

			srv, mcpHits, mcpCard, mcpWrite := agentWriteServer(t, `{"status":"ALLOWED"}`)
			args := map[string]interface{}{"agentId": "workspace-1"}
			for k, v := range tc.args {
				args[k] = v
			}
			name := "agent_machine_" + tc.action
			if waitsForTheOwner(name, args) != tc.gated {
				t.Fatalf("%s has the wrong owner wait policy", name)
			}
			if res := orchestratingMCP(srv.URL).callTool(name, args); res["isError"] == true {
				t.Fatal(res)
			}
			if mustJSON(t, cliHits) != mustJSON(t, mcpHits) || mustJSON(t, cliCard) != mustJSON(t, mcpCard) || mustJSON(t, cliWrite) != mustJSON(t, mcpWrite) {
				t.Fatal("CLI and MCP sent different requests")
			}
			if len(*cliHits) == 0 || (*cliHits)[len(*cliHits)-1] != tc.request {
				t.Fatalf("requests = %v, want %s", *cliHits, tc.request)
			}
			if !tc.gated {
				if len(*cliHits) != 1 {
					t.Fatalf("card-free request sent %v", *cliHits)
				}
				return
			}
			proposal, _ := cliCard["input"].(map[string]interface{})
			if len(*cliHits) != 3 || !strings.HasSuffix((*cliHits)[0], "/approvals") ||
				cliCard["toolName"] != "orbit_agent_update" || proposal["agentId"] != "workspace-1" || proposal["machineAction"] != tc.action {
				t.Fatalf("wrong requests or card: %v, %v", *cliHits, cliCard)
			}
			for k, v := range tc.args {
				if mustJSON(t, proposal[k]) != mustJSON(t, v) {
					t.Fatalf("card missing field %s", k)
				}
				if k != "machineId" && mustJSON(t, cliWrite[k]) != mustJSON(t, v) {
					t.Fatalf("write missing field %s", k)
				}
			}
		})
	}
}
