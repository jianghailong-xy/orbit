package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"testing"
)

// The guide (agent_guide.go) is the catalogue arranged by what a person asks for. These tests hold its
// routes and objects to the contract, every step to the catalogue, and its two doors to one document; and
// they check that it is there, read-only, in every session, so an agent missing a tool can learn why.

func TestGuideRoutesAreTheContractsRoutes(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "contracts", "orbit-agent.contract.json"))
	if err != nil {
		t.Fatal(err)
	}
	var contract struct {
		Objects []struct {
			ID       string `json:"id"`
			Question string `json:"question"`
		} `json:"objects"`
		IntentRoutes []struct {
			ID     string  `json:"id"`
			Object *string `json:"object"`
			MCP    *string `json:"mcp"`
		} `json:"intentRoutes"`
		RoutingRules []struct {
			ID   string `json:"id"`
			Rule string `json:"rule"`
		} `json:"routingRules"`
	}
	if err := json.Unmarshal(raw, &contract); err != nil {
		t.Fatal(err)
	}
	if len(contract.Objects) != len(guideObjects) {
		t.Fatalf("the contract has %d objects, the guide %d", len(contract.Objects), len(guideObjects))
	}
	for i, object := range contract.Objects {
		if guideObjects[i].ID != object.ID || guideObjects[i].Question != object.Question {
			t.Errorf("guide object %d = %+v, the contract's is %+v", i, guideObjects[i], object)
		}
	}
	if len(contract.IntentRoutes) != len(guideRoutes) {
		t.Fatalf("the contract has %d intent routes, the guide %d", len(contract.IntentRoutes), len(guideRoutes))
	}
	tool := regexp.MustCompile(`\b[a-z]+(?:_[a-z]+)+\b`)
	built := operationCatalog()
	answer, err := guideAnswer(guideFacts{context: guideContext{Surface: "mcp", Orchestration: true, Watches: true, Wiki: true}}, "")
	if err != nil {
		t.Fatal(err)
	}
	index := answer.(guideIndexDocument)
	for i, route := range contract.IntentRoutes {
		got := guideRoutes[i]
		if got.Route != route.ID {
			t.Errorf("guide route %d is %s, the contract's is %s", i, got.Route, route.ID)
			continue
		}
		object := "none"
		if route.Object != nil {
			object = *route.Object
		}
		if got.Object != object {
			t.Errorf("%s: the guide routes to %q, the contract to %q", route.ID, got.Object, object)
		}
		if route.MCP == nil {
			if len(got.Ops) != 0 || got.Topic != "" {
				t.Errorf("%s answers nothing in the contract, and the guide routes it to %v", route.ID, got.Ops)
			}
			continue
		}
		// Every catalogued tool the contract names for the route is one the guide names for it.
		for _, name := range tool.FindAllString(*route.MCP, -1) {
			if built.ByTool[name] == nil {
				continue
			}
			if !containsOp(got.Ops, name) {
				t.Errorf("%s: the contract routes to %s and the guide does not (%v)", route.ID, name, got.Ops)
			}
		}
		if guideTopicByID(got.Topic) == nil {
			t.Errorf("%s routes to topic %q, which the guide does not have", route.ID, got.Topic)
		}
		// The route says whether it writes and who must approve: its first operation's.
		first := built.ByTool[got.Ops[0]]
		for _, view := range index.Routes {
			if view.Route == got.Route && (view.Mutates != first.Mutates || view.Approval != first.Approval) {
				t.Errorf("%s says mutates=%v approval=%q, its first operation %s says %v %q", got.Route,
					view.Mutates, view.Approval, first.Tool, first.Mutates, first.Approval)
			}
		}
	}
	if len(contract.RoutingRules) != len(guideRules) {
		t.Fatalf("the contract has %d routing rules, the guide %d", len(contract.RoutingRules), len(guideRules))
	}
	for i, rule := range contract.RoutingRules {
		if want := rule.ID + ": " + rule.Rule; guideRules[i] != want {
			t.Errorf("guide rule %d = %q, the contract's is %q", i, guideRules[i], want)
		}
	}
}

// Every step, route and related topic names something that exists, and every topic says what it is for
// and what proves it done.
func TestEveryGuideStepIsACatalogOperation(t *testing.T) {
	built := operationCatalog()
	seen := map[string]bool{}
	for _, topic := range guideTopics {
		if seen[topic.ID] {
			t.Errorf("topic %s is declared twice", topic.ID)
		}
		seen[topic.ID] = true
		if strings.TrimSpace(topic.Intent) == "" || strings.TrimSpace(topic.Done) == "" || len(topic.Rules) == 0 || len(topic.Steps) == 0 {
			t.Errorf("topic %s does not say what it is for, its steps, its rules and what proves it done", topic.ID)
		}
		required := 0
		for _, step := range topic.Steps {
			op := built.ByTool[step.Op]
			if op == nil {
				t.Errorf("topic %s names %s, which the catalogue does not declare", topic.ID, step.Op)
				continue
			}
			if op.Gate == gatePermissionPrompt {
				t.Errorf("topic %s sends an agent to %s, the engine's own bridge", topic.ID, step.Op)
			}
			if strings.TrimSpace(step.Why) == "" {
				t.Errorf("topic %s step %s does not say why it is there", topic.ID, step.Op)
			}
			if !step.Optional {
				required++
			}
		}
		if required == 0 {
			t.Errorf("topic %s has no step that is not optional", topic.ID)
		}
		for _, related := range topic.Related {
			if guideTopicByID(related) == nil {
				t.Errorf("topic %s relates to %q, which is not a topic", topic.ID, related)
			}
		}
	}
	for _, route := range guideRoutes {
		for _, op := range route.Ops {
			if built.ByTool[op] == nil {
				t.Errorf("route %s names %s, which the catalogue does not declare", route.Route, op)
			}
		}
	}
	enum := mcpToolProps(toolDescriptors(false, false), "guide")["topic"].(map[string]interface{})["enum"]
	if !reflect.DeepEqual(enum, guideTopicIDs()) {
		t.Errorf("the guide tool's topic enum %v is not the guide's topics %v", enum, guideTopicIDs())
	}
}

// The guide index lists the deploy/preview route that sends an agent to Orbit Cloud hosting.
func TestGuideIndexListsThePreviewAndHostRoute(t *testing.T) {
	facts := guideFacts{context: guideContext{Surface: "mcp", Orchestration: true, Watches: true, Wiki: true}}
	answer, err := guideAnswer(facts, "")
	if err != nil {
		t.Fatal(err)
	}
	var route *guideRouteView
	for i, r := range answer.(guideIndexDocument).Routes {
		if r.Route == "R1.16" {
			route = &answer.(guideIndexDocument).Routes[i]
		}
	}
	if route == nil {
		t.Fatal("the guide's index has no route R1.16")
	}
	if route.Topic != "service" || strings.Join(route.Operations, ",") != "sandbox_expose,service_create,service_deploy" {
		t.Fatalf("R1.16 = %+v", *route)
	}
}

// The guide is listed in every session, whatever its switches, and says of itself that it only reads.
func TestGuideToolIsAlwaysListedAndReadOnly(t *testing.T) {
	op := catalogOperation("guide")
	if op == nil || op.MCP == nil || op.CLI == nil {
		t.Fatal("the guide is not an operation with both doors")
	}
	if op.Mutates || op.Gate != gateAlways || op.Approval != approvalKindNone || op.Risk != riskLow ||
		op.Idempotency != idempotencyRead || op.Object != objectCatalog {
		t.Errorf("the guide is not an always-listed read: %+v", op)
	}
	if annotations, _ := op.MCP.Extra["annotations"].(map[string]interface{}); annotations["readOnlyHint"] != true {
		t.Errorf("the guide does not declare itself read-only to the client: %v", op.MCP.Extra)
	}
	for _, permissionPrompt := range []bool{false, true} {
		for _, orchestration := range []bool{false, true} {
			tools := toolDescriptors(permissionPrompt, orchestration)
			for _, listed := range [][]map[string]interface{}{tools, withoutWatchTools(withoutWikiTools(tools))} {
				if mcpToolDescription(listed, "guide") == "" {
					t.Errorf("guide is missing from tools/list (permissionPrompt=%v, orchestration=%v)", permissionPrompt, orchestration)
				}
			}
		}
	}
	for _, c := range discoveryContexts {
		enterDiscoveryContext(t, c)
		found := false
		for _, capability := range buildCLICapabilities("/opt/orbit").Capabilities {
			if capability.ID == "guide" {
				found = capability.Available
			}
		}
		if !found {
			t.Errorf("orbit guide is not offered in the %s context", c.name)
		}
	}
}

// The two doors answer one document: the MCP tool's structured content and `orbit guide --json` differ
// only in which surface answered.
func TestGuideAnswersTheSameDocumentOnBothDoors(t *testing.T) {
	catalogFullestCLIContext(t)
	t.Setenv("ORBIT_TASK_ID", "catalog-test-task")
	srv := &mcpServer{sessionID: "catalog-test-session", agentID: "catalog-test-agent", taskID: "catalog-test-task", allowOrchestration: true}
	for _, topic := range append([]string{""}, guideTopicIDs()...) {
		args := map[string]interface{}{}
		cliArgs := []string{"guide", "--json"}
		if topic != "" {
			args["topic"] = topic
			cliArgs = []string{"guide", topic, "--json"}
		}
		result := srv.invokeTool("guide", args)
		if result["isError"] == true {
			t.Fatalf("MCP guide %q: %s", topic, mcpResultText(result))
		}
		viaMCP, _ := result["structuredContent"].(map[string]interface{})
		var text map[string]interface{}
		if err := json.Unmarshal([]byte(mcpResultText(result)), &text); err != nil || !reflect.DeepEqual(text, viaMCP) {
			t.Fatalf("MCP guide %q: the text is not the structured content: %v", topic, err)
		}
		var out, errOut bytes.Buffer
		if err := runOrbitCLI(cliArgs, strings.NewReader(""), &out, &errOut); err != nil {
			t.Fatalf("orbit %s: %v", strings.Join(cliArgs, " "), err)
		}
		var viaCLI map[string]interface{}
		if err := json.Unmarshal(out.Bytes(), &viaCLI); err != nil {
			t.Fatal(err)
		}
		mcpContext, _ := viaMCP["context"].(map[string]interface{})
		cliContext, _ := viaCLI["context"].(map[string]interface{})
		if mcpContext["surface"] != "mcp" || cliContext["surface"] != "cli" {
			t.Errorf("guide %q: the doors do not say which answered: %v / %v", topic, mcpContext, cliContext)
		}
		for _, key := range []string{"actor", "sessionId", "agentId", "taskId", "orchestration", "watches", "wiki"} {
			if !reflect.DeepEqual(mcpContext[key], cliContext[key]) {
				t.Errorf("guide %q: context %s is %v over MCP and %v at the CLI", topic, key, mcpContext[key], cliContext[key])
			}
		}
		for _, key := range []string{"view", "guideVersion", "catalogVersion", "catalogHash", "objects", "routes", "rules", "topics", "topic", "intent", "done", "related"} {
			if !reflect.DeepEqual(viaMCP[key], viaCLI[key]) {
				t.Errorf("guide %q: %s differs between the doors", topic, key)
			}
		}
		mcpSteps, _ := viaMCP["steps"].([]interface{})
		cliSteps, _ := viaCLI["steps"].([]interface{})
		if len(mcpSteps) != len(cliSteps) {
			t.Fatalf("guide %q: %d steps over MCP, %d at the CLI", topic, len(mcpSteps), len(cliSteps))
		}
		for i := range mcpSteps {
			m, _ := mcpSteps[i].(map[string]interface{})
			c, _ := cliSteps[i].(map[string]interface{})
			if op := catalogOperation(fmt.Sprint(m["id"])); op == nil || m["planMode"] != string(op.Plan) {
				t.Errorf("guide %q step %d: planMode %v is not the catalogue's", topic, i+1, m["planMode"])
			}
			for _, key := range []string{"step", "id", "why", "optional", "mutates", "approval", "approvalKey", "planMode", "successEvidence", "mcp"} {
				if !reflect.DeepEqual(m[key], c[key]) {
					t.Errorf("guide %q step %d: %s differs between the doors: %v / %v", topic, i+1, key, m[key], c[key])
				}
			}
		}
	}
	if result := srv.invokeTool("guide", map[string]interface{}{"topic": "no-such-topic"}); result["isError"] != true {
		t.Errorf("an unknown topic was answered: %v", result)
	}
	if result := srv.invokeTool("guide", map[string]interface{}{"topik": "task-create"}); result["isError"] != true {
		t.Errorf("an unknown argument was answered: %v", result)
	}
}

// A step the session cannot take is answered with why, in the words the door itself would refuse with,
// while the guide itself keeps answering.
func TestGuideSaysWhyAStepIsUnavailable(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	srv := &mcpServer{sessionID: "s", agentID: "a", allowOrchestration: false, watchesOff: true, wikiOff: true}
	steps := func(topic string) map[string]guideStepView {
		doc, err := guideAnswer(srv.guideFacts(), topic)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]guideStepView{}
		for _, step := range doc.(guideTopicDocument).Steps {
			out[step.ID] = step
		}
		return out
	}
	for _, tc := range []struct {
		topic, step, want string
	}{
		{"delegate", "session_create", orchestrationOffMsg},
		{"agent", "agent_list", orchestrationOffMsg},
		{"wait", "task_await", "Watch is switched off for this session"},
		{"wiki", "wiki_search", "the Orbit wiki is switched off for this session"},
	} {
		step := steps(tc.topic)[tc.step]
		if step.MCP == nil || step.MCP.Available || !strings.Contains(step.MCP.UnavailableReason, tc.want) {
			t.Errorf("%s/%s: %+v, want it unavailable saying %q", tc.topic, tc.step, step.MCP, tc.want)
		}
	}
	if step := steps("task-create")["task_create"]; step.MCP == nil || !step.MCP.Available {
		t.Errorf("task_create is unavailable with orchestration off: %+v", step.MCP)
	}
	index, _ := guideAnswer(srv.guideFacts(), "")
	for _, route := range index.(guideIndexDocument).Routes {
		if route.Route == "R1.7" && (route.Available || route.UnavailableReason != orchestrationOffMsg) {
			t.Errorf("R1.7 (delegate) is offered with orchestration off: %+v", route)
		}
	}
	if result := srv.invokeTool("guide", map[string]interface{}{}); result["isError"] == true {
		t.Errorf("the guide does not answer in a session with every switch off: %s", mcpResultText(result))
	}
}

// The landing topic walks Agent-First Landing end to end: read the policy, suggest it at Start, propose
// a change, submit a candidate and follow it. The owner-interactive doors have no step.
func TestGuideLandingTopicCoversAgentFirstLanding(t *testing.T) {
	topic := guideTopicByID("landing")
	if topic == nil {
		t.Fatal("the guide has no landing topic")
	}
	var ops []string
	for _, step := range topic.Steps {
		ops = append(ops, step.Op)
	}
	want := []string{"project_get", "project_request_start", "landing_policy_propose_change", "landing_submit_candidate", "landing_hold_request", "project_landing_get"}
	if !reflect.DeepEqual(ops, want) {
		t.Errorf("landing topic steps = %v, want %v", ops, want)
	}
	text := strings.Join(topic.Rules, " ") + " " + topic.Steps[0].Why
	for _, phrase := range []string{"landingPolicy", "Only the account owner edits the policy", "no landingCheckCommand"} {
		if !strings.Contains(text, phrase) {
			t.Errorf("landing topic does not say %q", phrase)
		}
	}
	answer, err := guideAnswer(guideFacts{context: guideContext{Surface: "mcp"}}, "landing")
	if err != nil {
		t.Fatal(err)
	}
	if doc := answer.(guideTopicDocument); doc.Topic != "landing" {
		t.Errorf("guide landing answered %q", doc.Topic)
	}
}

func TestGuideSandboxesTopicFormatsSandboxesEnabledLink(t *testing.T) {
	topic := guideTopicByID("sandbox")
	if topic == nil {
		t.Fatal("the guide has no sandbox topic")
	}
	text := strings.Join(topic.Rules, "\n")
	if !strings.Contains(text, "[Sandboxes](orbit-settings:sandboxesEnabled)") {
		t.Errorf("sandboxes topic missing Markdown link [Sandboxes](orbit-settings:sandboxesEnabled):\n%s", text)
	}
	if strings.Contains(text, "at orbit-settings:sandboxesEnabled") {
		t.Errorf("sandboxes topic still contains bare orbit-settings:sandboxesEnabled URI:\n%s", text)
	}
}

// The sandbox topic's two ways to show the user a web app, and who it says can open the link.
func TestGuideSandboxTopicHasTheTwoPreviewRecipes(t *testing.T) {
	topic := guideTopicByID("sandbox")
	rules := strings.Join(topic.Rules, "\n")
	inOrder := func(name, recipe string, steps ...string) {
		t.Helper()
		if !strings.Contains(rules, recipe) {
			t.Errorf("the sandbox topic does not carry the %s recipe", name)
		}
		if strings.Contains(recipe, "seed checkout") || strings.Contains(recipe, "seed: checkout") {
			t.Errorf("the %s recipe seeds the checkout: %s", name, recipe)
		}
		at := 0
		for _, step := range steps {
			i := strings.Index(recipe[at:], step)
			if i < 0 {
				t.Errorf("the %s recipe lacks %q, or has it out of order: %s", name, step, recipe)
				return
			}
			at += i + len(step)
		}
	}
	inOrder("static", staticPreviewRecipe, "build it on this machine", "sandbox_create with no seed", "copy only the build output",
		"orbit sandbox cp dist <id>:/work", "sandbox_expose with port 8080", "python3 -m http.server 8080 --directory /work/dist")
	inOrder("server", serverPreviewRecipe, "sandbox_create with no seed", "without .env and .git", "--exclude='.env*' --exclude=.git",
		"install and build inside the sandbox", "one start script", "starts the database, then runs the server", "sandbox_expose", "that script as the command")
	for _, want := range []string{"\"Only you can open this link, signed in to Orbit.\"", "Call a link public only when a tool result says",
		"PREVIEW_PUBLIC_OFF", "never a localhost link", previewCommandSecretAdvice} {
		if !strings.Contains(rules, want) {
			t.Errorf("the sandbox topic's rules do not say %q", want)
		}
	}
	if strings.Contains(rules, "unless the owner approves public access") {
		t.Error("the sandbox topic still promises public access for the owner's approval")
	}
}

// A preview text that keeps its own words can still gain a sentence against them. Outside the phrases approved for it,
// none says "public" or "checkout", or copies the project root. The server recipe is not here: it copies the source.
func TestPreviewTextsAddNoPublicLinkOrCheckoutCopy(t *testing.T) {
	var createStep string
	for _, step := range guideTopicByID("sandbox").Steps {
		if step.Op == "sandbox_create" {
			createStep = step.Why
		}
	}
	if createStep == "" {
		t.Fatal("the sandbox topic has no sandbox_create step")
	}
	rootCopy := regexp.MustCompile(`\bcp (-\S+ )*\./?([\s\x60]|$)`)
	for _, text := range []struct {
		name, body string
		approved   []string
	}{
		{"the static recipe", staticPreviewRecipe, nil},
		{"the guide's sandbox_create step", createStep, []string{"seed checkout copies into /work"}},
		{"the preview line", sandboxPreviewInstructionLine, []string{"call it public only when a tool result says so"}},
		{"the Cloud runner line", cloudLocalhostInstructionLine, nil},
		{"orbit sandbox expose --help", sandboxActionHelp["expose"], []string{
			"[--public]",
			"unless the answer says its visibility is public.",
			"--public Ask the owner to confirm a card for public access (reports pendingPublicApproval until confirmed).",
			"The server may refuse public access altogether (PREVIEW_PUBLIC_OFF).",
			"Minutes a public preview stays public once approved",
		}},
	} {
		rest := strings.Join(strings.Fields(text.body), " ")
		for _, phrase := range text.approved {
			rest = strings.Replace(rest, phrase, "", 1)
		}
		for _, word := range []string{"public", "checkout"} {
			if strings.Contains(strings.ToLower(rest), word) {
				t.Errorf("%s says %q outside its approved phrases: %s", text.name, word, text.body)
			}
		}
		if rootCopy.MatchString(rest) {
			t.Errorf("%s copies the project root: %s", text.name, text.body)
		}
	}
}

// liveEditCommand is the start command of the guide's live-edit recipe.
const liveEditCommand = "exec env CHOKIDAR_USEPOLLING=1 CHOKIDAR_INTERVAL=300 __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=.orbitd.app " +
	"node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173 --strictPort"

// The sandbox topic's live-edit recipe: what the check of a mounted worktree proved necessary, in the order it is done, and
// what ends it. The live test of 2026-12-29 took the text as it stands here.
func TestGuideSandboxTopicHasTheLiveEditRecipe(t *testing.T) {
	topic := guideTopicByID("sandbox")
	for _, recipe := range []string{liveEditRecipe, liveEditRecovery} {
		if !slices.Contains(topic.Rules, recipe) {
			t.Errorf("the sandbox topic does not carry %q", recipe)
		}
	}
	if !slices.Contains(topic.Asks, "I want to see my changes as I edit.") {
		t.Error("the sandbox topic does not list the person's own words for a live edit")
	}
	inOrder := func(name, text string, steps ...string) {
		t.Helper()
		at := 0
		for _, step := range steps {
			i := strings.Index(text[at:], step)
			if i < 0 {
				t.Errorf("the live-edit %s lacks %q, or has it out of order: %s", name, step, text)
				return
			}
			at += i + len(step)
		}
	}
	inOrder("recipe", liveEditRecipe,
		"see changes as they are made", "For a finished result use the recipes above",
		"first look for secret files", "ignored ones too", "sandbox_create with no seed",
		"sandbox_mount with readOnly true", "local [`APP/node_modules`]", "exclude [`.env`, `.env.*`, `*.pem`, `*.key`]", "every other secret file found, by name",
		"install with bg_run {sandbox}", "npm ci", "sandbox_expose with port 5173", "command `"+liveEditCommand+"`",
		"No file events reach a mount", "1000 for a large app", "are Vite's", "another dev server its own polling and allowed-host settings",
		"Never run `python3 -m http.server` on a mount")
	inOrder("recovery", liveEditRecovery, "On Orbit Cloud runners", "survive failed runs", "Start again reconnects",
		"the same link", "older previews or other runners", "sandbox_wake if stopped", "sandbox_mount and sandbox_expose",
		"After an unmount", "Start again needs the agent to mount read-only again")
	// What the recipe leaves to the rule every recipe shares.
	rules := strings.Join(topic.Rules, "\n")
	for _, want := range []string{"In every recipe", previewCommandSecretAdvice, "The link is owner-only."} {
		if !strings.Contains(rules, want) {
			t.Errorf("the sandbox topic's rules do not say %q", want)
		}
	}
	if !strings.Contains(cloudLocalhostInstructionLine, "live-edit recipe in guide topic sandbox") {
		t.Error("the Cloud runner line does not point to the live-edit recipe")
	}
}

// The recipe's search for secret files finds each kind by name, in the worktree and ignored alike, and passes the rest.
func TestLiveEditSecretSearchFindsSecretFilesByName(t *testing.T) {
	command := regexp.MustCompile("`(find [^`]+)`").FindStringSubmatch(liveEditRecipe)
	if command == nil {
		t.Fatalf("the recipe gives no find command: %s", liveEditRecipe)
	}
	if _, err := exec.LookPath("sh"); err != nil || runtime.GOOS == "windows" {
		t.Skip("needs a POSIX shell")
	}
	dir := t.TempDir()
	secret := []string{".env", ".env.local", "app/prod.env", "app/credentials.json", "app/client_secret.json", "app/.npmrc", "app/server.pem", "app/server.key", "app/cert.p12", "app/token.txt"}
	for _, file := range append([]string{"app/main.jsx", "app/index.html", "app/node_modules/x/.env"}, secret...) {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, file)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, file), nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	cmd := exec.Command("sh", "-c", command[1])
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	found := strings.Split(strings.ReplaceAll(strings.TrimSpace(string(out)), "./", ""), "\n")
	slices.Sort(found)
	slices.Sort(secret)
	if !slices.Equal(found, secret) {
		t.Errorf("the search found %v, want %v", found, secret)
	}
}

// The sandbox topic, the longest a preview's agent reads, comes back whole on both doors.
func TestGuideSandboxTopicFitsOneAnswer(t *testing.T) {
	catalogFullestCLIContext(t)
	doc, err := guideAnswer(cliGuideFacts(discoveryLongExe), "sandbox")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	checkDiscoveryAnswer(t, "guide sandbox", raw)
}
