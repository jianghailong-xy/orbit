package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/url"
	"strings"
)

// `orbit agent` — the CLI half of the MCP agent_* tools, for an in-session agent that reaches
// Orbit through a shell instead of through MCP. Same routes, same bodies, same gate: these are
// orchestration verbs, so they need a live session while its account has Session orchestration
// on. No service-token scope names them, which requireCLIOrchestrationContext reports for us.

const agentHelp = `orbit agent — inspect and configure Orbit agents

Usage:
  orbit agent list [--json]
  orbit agent create --name NAME [options]
  orbit agent update AGENT_ID [options]
  orbit agent delete AGENT_ID [--json]
  orbit agent machine-{list,attach,update,detach,reorder} AGENT_ID [options]

An agent is a machine plus a project directory. It has no provider of its own — pass
--provider to 'orbit session create' when a session needs a specific one. Session
orchestration cannot be switched here: it is one switch for the whole account, in Settings.

These commands run inside a live Orbit session while the account's Session orchestration
switch is on: the switch that grants managing other sessions grants managing agents too.
Run 'orbit agent <command> --help' for options.
`

// agentCardHelp is what the create and update help say about the card, in the words of the MCP tools.
const agentCardHelp = `--env, --work-dir, --system-prompt, --append-system-prompt, --runner-id and --enable-worktree
first put the write on a confirmation card in front of the account owner, in every permission
mode, and wait for their answer: nothing is written if they decline. The other options need no card.
`

var agentActionHelp = map[string]string{
	"list": `orbit agent list — list this owner's agents

Usage:
  orbit agent list [--json]

Reports id, name, workDir, runner and the provider each project last ran on — enough to resolve
an @mention to the --agent-id / --agent-name of 'orbit session create'.
`,
	"create": `orbit agent create — create an agent

Usage:
  orbit agent create --name NAME [options]

Options:
  --name NAME                    (required)
  --description TEXT
  --system-prompt TEXT
  --append-system-prompt TEXT
  --work-dir PATH                Project directory on the runner
  --runner-id ID                 Defaults to the current runner; 'orbit runner list' shows the ids
  --enable-worktree[=BOOL]       Run each of the agent's sessions in its own git worktree
  --env KEY=VALUE                Repeatable; REPLACES the whole environment map
  --default-merge-target BRANCH  Branch this agent's sessions merge into by default
  --json

` + agentCardHelp,
	"update": `orbit agent update — update an agent's configuration

Usage:
  orbit agent update AGENT_ID [options]

Options:
  --name NAME
  --description TEXT
  --system-prompt TEXT
  --append-system-prompt TEXT
  --work-dir PATH
  --runner-id ID                 'orbit runner list' shows the ids
  --enable-worktree[=BOOL]
  --env KEY=VALUE                Repeatable; REPLACES the whole environment map
  --default-merge-target BRANCH
  --json

Existing env values are secret and never returned by 'orbit agent list', so pass the
complete desired map whenever --env is used at all. For GitHub workspaces with multiple
machines, use the machine commands instead of --runner-id or --work-dir.

` + agentCardHelp,
	"machine-list":    "orbit agent machine-list AGENT_ID [--json] — list attached machines without env values.\n",
	"machine-attach":  "orbit agent machine-attach AGENT_ID --runner-id ID [--folder NAME | --work-dir PATH] [--env KEY=VALUE ...] [--json] — requires owner approval.\n",
	"machine-update":  "orbit agent machine-update AGENT_ID --machine-id ID [--work-dir PATH] [--env KEY=VALUE ...] [--json] — replaces the machine env when provided and requires owner approval. Scheduling mode is owner-only.\n",
	"machine-detach":  "orbit agent machine-detach AGENT_ID --machine-id ID [--json] — requires owner approval.\n",
	"machine-reorder": "orbit agent machine-reorder AGENT_ID --machine-id ID ... [--json] — list every active machine in the new order. No approval card.\n",
	"delete": `orbit agent delete — delete an agent

Usage:
  orbit agent delete AGENT_ID [--json]

The agent leaves the account's list but is not erased: its sessions and tasks are kept and
stay linked to it, as when it is deleted from its runner's page in the Orbit app. An agent
that still coordinates a project is refused, and so is the agent this session runs in.

It first puts the agent — its name, its folder and its runner — on a confirmation card in
front of the account owner, and waits for their answer: nothing is deleted if they decline.
Prints what was deleted.

Options:
  --json                         Emit compact JSON
`,
}

// agentDeleteApprovalToolName keys the card an agent delete is asked on. The server matches the delete
// against it by this name (apiserver runner-api/runner-delete-approval.ts), so both ends spell it alike.
const agentDeleteApprovalToolName = "orbit_agent_delete"

// agentCreateApprovalToolName and agentUpdateApprovalToolName key the cards a workspace write is asked
// on. The server files them with its own reading of the workspace and writes only against one a person
// answered (apiserver runner-api/runner-workspace-approval.ts), so both ends spell them alike.
const (
	agentCreateApprovalToolName = "orbit_agent_create"
	agentUpdateApprovalToolName = "orbit_agent_update"
)

// agentCardFields are the workspace fields a session writes only on the owner's card, in every mode:
// what the workspace's next session starts under, and where. WORKSPACE_WRITE_CARD_FIELDS on the server
// is the rule; asking here is what lets a write that follows it through.
var agentCardFields = []string{"env", "workDir", "systemPrompt", "appendSystemPrompt", "runnerId", "enableWorktree"}

// agentWriteNeedsCard says whether a write of these fields waits for the owner. A null names nothing:
// the server reads it as absent or refuses it, whatever anybody answers.
func agentWriteNeedsCard(fields map[string]interface{}) bool {
	for _, field := range agentCardFields {
		if value, named := fields[field]; named && value != nil {
			return true
		}
	}
	return false
}

// askBeforeAgentWrite puts a workspace write on the owner's card when it needs one and waits. It returns
// the reason a declined write hands back; id is empty on a create. The card carries the whole write,
// values included, on the way to the server, which is the one place that stores it. Nothing here logs it.
func askBeforeAgentWrite(t *Transport, sessionID, id string, body map[string]interface{}) (declined string, err error) {
	if !agentWriteNeedsCard(body) {
		return "", nil
	}
	card := make(map[string]interface{}, len(body)+1)
	for field, value := range body {
		card[field] = value
	}
	toolName := agentCreateApprovalToolName
	if id != "" {
		toolName = agentUpdateApprovalToolName
		card["agentId"] = id
	}
	return askBeforeCreate(t, sessionID, toolName, card)
}

func cmdAgentCLI(args []string, out io.Writer) error {
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" {
		_, err := fmt.Fprint(out, agentHelp)
		return err
	}
	if args[0] == "help" {
		if len(args) == 1 {
			_, err := fmt.Fprint(out, agentHelp)
			return err
		}
		h, ok := agentActionHelp[args[1]]
		if !ok {
			return fmt.Errorf("unknown command %q", args[1])
		}
		_, err := fmt.Fprint(out, h)
		return err
	}
	action := args[0]
	h, known := agentActionHelp[action]
	if !known {
		return fmt.Errorf("unknown command %q\n\n%s", action, agentHelp)
	}
	if wantsHelp(args[1:]) {
		_, err := fmt.Fprint(out, h)
		return err
	}
	// Named "agent <verb>" so no service-token scope can match it: these verbs exist only inside
	// a session, and the gate says so instead of pointing at a scope nobody can mint.
	ctx, err := requireCLIOrchestrationContext("agent " + action)
	if err != nil {
		return err
	}

	switch action {
	case "list":
		return cliAgentList(args[1:], out, ctx)
	case "create":
		return cliAgentCreate(args[1:], out, ctx)
	case "update":
		return cliAgentUpdate(args[1:], out, ctx)
	case "delete":
		return cliAgentDelete(args[1:], out, ctx)
	case "machine-list", "machine-attach", "machine-update", "machine-detach", "machine-reorder":
		return cliAgentMachine(strings.TrimPrefix(action, "machine-"), args[1:], out, ctx)
	default:
		panic("unreachable agent command")
	}
}

// envFlag collects repeated --env KEY=VALUE into the flat map the API stores. Split on the first
// '=' only, so a value may contain as many as it likes.
type envFlag map[string]string

func (v *envFlag) String() string { return "" }
func (v *envFlag) Set(s string) error {
	key, value, found := strings.Cut(s, "=")
	if key = strings.TrimSpace(key); !found || key == "" {
		return fmt.Errorf("--env expects KEY=VALUE, got %q", s)
	}
	if *v == nil {
		*v = envFlag{}
	}
	(*v)[key] = value
	return nil
}

// The safe workspace write fields, in MCP's own spelling.
type agentCLIWriteFlags struct {
	name               *string
	description        *string
	systemPrompt       *string
	appendSystemPrompt *string
	workDir            *string
	runnerID           *string
	enableWorktree     *bool
	defaultMergeTarget *string
	env                envFlag
}

func registerAgentWriteFlags(fs *flag.FlagSet) *agentCLIWriteFlags {
	f := &agentCLIWriteFlags{
		name:               fs.String("name", "", "agent name"),
		description:        fs.String("description", "", "agent description"),
		systemPrompt:       fs.String("system-prompt", "", "the agent's base instructions, in place of the engine's own prompt"),
		appendSystemPrompt: fs.String("append-system-prompt", "", "the agent's runtime instructions, added to every run"),
		workDir:            fs.String("work-dir", "", "project directory on the runner"),
		runnerID:           fs.String("runner-id", "", "runner to bind the agent to"),
		enableWorktree:     fs.Bool("enable-worktree", false, "run each session in its own git worktree"),
		defaultMergeTarget: fs.String("default-merge-target", "", "default merge target branch"),
	}
	fs.Var(&f.env, "env", "environment variable KEY=VALUE (repeatable; replaces the whole map)")
	return f
}

// agentWriteBody renders the flags that were actually given. An empty string is refused rather
// than sent: the API replaces whatever it receives, so a bare --name would silently blank a field.
func (f *agentCLIWriteFlags) body(fs *flag.FlagSet, body map[string]interface{}) error {
	for flagName, target := range map[string]*string{
		"name":                 f.name,
		"description":          f.description,
		"system-prompt":        f.systemPrompt,
		"append-system-prompt": f.appendSystemPrompt,
		"work-dir":             f.workDir,
		"runner-id":            f.runnerID,
		"default-merge-target": f.defaultMergeTarget,
	} {
		if !flagWasSet(fs, flagName) {
			continue
		}
		if strings.TrimSpace(*target) == "" {
			return fmt.Errorf("--%s cannot be empty", flagName)
		}
		body[agentCLIBodyField[flagName]] = *target
	}
	if flagWasSet(fs, "enable-worktree") {
		body["enableWorktree"] = *f.enableWorktree
	}
	if f.env != nil {
		body["env"] = map[string]string(f.env)
	}
	return nil
}

// agentCLIBodyField maps a flag to the API field it writes, so the two spellings stay together.
var agentCLIBodyField = map[string]string{
	"name":                 "name",
	"description":          "description",
	"system-prompt":        "systemPrompt",
	"append-system-prompt": "appendSystemPrompt",
	"work-dir":             "workDir",
	"runner-id":            "runnerId",
	"default-merge-target": "defaultMergeTarget",
}

func cliAgentList(args []string, out io.Writer, ctx cliOrchestrationContext) error {
	fs := newCLIFlagSet("orbit agent list")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	t, err := cliSessionTransport(ctx)
	if err != nil {
		return err
	}
	raw, err := t.listAgents(ctx.sessionID, ctx.token)
	if err != nil {
		return fmt.Errorf("list agents: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliAgentCreate(args []string, out io.Writer, ctx cliOrchestrationContext) error {
	fs := newCLIFlagSet("orbit agent create")
	fields := registerAgentWriteFlags(fs)
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if strings.TrimSpace(*fields.name) == "" {
		return fmt.Errorf("--name is required")
	}
	body := map[string]interface{}{}
	if err := fields.body(fs, body); err != nil {
		return err
	}
	t, err := cliSessionTransport(ctx)
	if err != nil {
		return err
	}
	if declined, err := askBeforeAgentWrite(t, ctx.sessionID, "", body); err != nil {
		return fmt.Errorf("create agent: %w", err)
	} else if declined != "" {
		return fmt.Errorf("create agent: %s", declinedText("the human rejected this write, and nothing was written", declined))
	}
	cliRecord().sentBody(body)
	raw, err := t.createAgent(ctx.sessionID, ctx.token, body)
	if err != nil {
		return fmt.Errorf("create agent: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliAgentUpdate(args []string, out io.Writer, ctx cliOrchestrationContext) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit agent update")
	fields := registerAgentWriteFlags(fs)
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveAgentCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	body := map[string]interface{}{}
	if err := fields.body(fs, body); err != nil {
		return err
	}
	if len(body) == 0 {
		return fmt.Errorf("no fields to update")
	}
	t, err := cliSessionTransport(ctx)
	if err != nil {
		return err
	}
	if declined, err := askBeforeAgentWrite(t, ctx.sessionID, id, body); err != nil {
		return fmt.Errorf("update agent: %w", err)
	} else if declined != "" {
		return fmt.Errorf("update agent: %s", declinedText("the human rejected this write, and nothing was written", declined))
	}
	cliRecord().sentBody(body)
	raw, err := t.updateAgent(ctx.sessionID, ctx.token, id, body)
	if err != nil {
		return fmt.Errorf("update agent: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

// cliAgentDelete asks the account owner on a confirmation card, then deletes on their yes. The card names
// the agent by id alone: what the owner reads about it is the server's to fill in.
func cliAgentDelete(args []string, out io.Writer, ctx cliOrchestrationContext) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit agent delete")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveAgentCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	t, err := cliSessionTransport(ctx)
	if err != nil {
		return err
	}
	if declined, err := askBeforeCreate(t, ctx.sessionID, agentDeleteApprovalToolName, map[string]interface{}{"agentId": id}); err != nil {
		return fmt.Errorf("delete agent: %w", err)
	} else if declined != "" {
		return fmt.Errorf("delete agent: %s", declinedText("the human rejected this deletion, and nothing was deleted", declined))
	}
	raw, err := t.deleteAgent(ctx.sessionID, ctx.token, id)
	if err != nil {
		return fmt.Errorf("delete agent: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

// resolveAgentCLIId mirrors the session id rules: one id, taken from either position, and never
// something that could steer the request off the agent route.
func resolveAgentCLIId(leading string, trailing []string) (string, error) {
	if leading != "" && len(trailing) > 0 {
		return "", fmt.Errorf("unexpected arguments: %s", strings.Join(trailing, " "))
	}
	if leading == "" {
		if len(trailing) > 1 {
			return "", fmt.Errorf("expected one agent id, got: %s", strings.Join(trailing, " "))
		}
		if len(trailing) == 1 {
			leading = trailing[0]
		}
	}
	if leading == "" {
		return "", fmt.Errorf("agent id is required")
	}
	if err := validatePathSegmentID(leading); err != nil {
		return "", fmt.Errorf("agent %w", err)
	}
	return leading, nil
}

func cliAgentMachine(action string, args []string, out io.Writer, ctx cliOrchestrationContext) error {
	id, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit agent machine-" + action)
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	fields := map[string]*string{}
	if action == "attach" {
		fields["runnerId"] = fs.String("runner-id", "", "runner id")
		fields["folder"] = fs.String("folder", "", "clone folder")
	}
	if action == "update" || action == "detach" {
		fields["machineId"] = fs.String("machine-id", "", "machine id")
	}
	var ids repeatableFlag
	if action == "reorder" {
		fs.Var(&ids, "machine-id", "machine id (repeat in the desired order)")
	}
	var env envFlag
	if action == "attach" || action == "update" {
		fields["workDir"] = fs.String("work-dir", "", "working directory")
		fs.Var(&env, "env", "environment variable KEY=VALUE (repeatable; replaces the whole map)")
	}
	if err := fs.Parse(rest); err != nil {
		return err
	}
	id, err := resolveAgentCLIId(id, fs.Args())
	if err != nil {
		return err
	}
	input := map[string]interface{}{"agentId": id}
	for name, value := range fields {
		if *value != "" {
			input[name] = *value
		}
	}
	if env != nil {
		input["env"] = map[string]string(env)
	}
	if len(ids) != 0 {
		input["machineIds"] = []string(ids)
	}
	t, err := cliSessionTransport(ctx)
	if err != nil {
		return err
	}
	raw, declined, err := agentMachine(t, ctx.sessionID, ctx.token, action, input)
	if err != nil {
		return err
	}
	if declined != "" {
		return fmt.Errorf("%s", declinedText("the human rejected this write, and nothing was written", declined))
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

// Both runner clients send the exact same machine proposal and mutation.
func agentMachine(t *Transport, sessionID, token, action string, input map[string]interface{}) (raw json.RawMessage, declined string, err error) {
	id := getString(input, "agentId")
	if err = validatePathSegmentID(id); err != nil {
		return
	}
	if _, ok := input["schedulingMode"]; ok {
		err = fmt.Errorf("HUMAN_ONLY_WORKSPACE_FIELD: schedulingMode can only be set by the owner")
		return
	}
	path := "/runner/workspaces/" + url.PathEscape(id) + "/machines"
	method := "GET"
	var body map[string]interface{}
	switch action {
	case "list":
	case "attach":
		if getString(input, "runnerId") == "" {
			return nil, "", fmt.Errorf("runnerId is required")
		}
		method, body = "POST", map[string]interface{}{}
		copyIfPresent(body, input, "runnerId", "folder", "workDir", "env")
	case "update", "detach":
		machineID := getString(input, "machineId")
		if err = validatePathSegmentID(machineID); err != nil {
			return
		}
		path += "/" + url.PathEscape(machineID)
		method = "DELETE"
		if action == "update" {
			method, body = "PATCH", map[string]interface{}{}
			copyIfPresent(body, input, "workDir", "env")
		}
	case "reorder":
		method, path, body = "POST", path+"/reorder", map[string]interface{}{"machineIds": input["machineIds"]}
	default:
		return nil, "", fmt.Errorf("unknown machine action %q", action)
	}
	if action == "attach" || action == "update" || action == "detach" {
		card := map[string]interface{}{"agentId": id, "machineAction": action}
		copyIfPresent(card, input, "machineId")
		for key, value := range body {
			card[key] = value
		}
		if declined, err = askBeforeCreate(t, sessionID, agentUpdateApprovalToolName, card); declined != "" || err != nil {
			return
		}
	}
	if body == nil {
		err = t.doOrchestration(method, path, nil, &raw, sessionID, token)
	} else {
		err = t.doOrchestration(method, path, body, &raw, sessionID, token)
	}
	return
}
