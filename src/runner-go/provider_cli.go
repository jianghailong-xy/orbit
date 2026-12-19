package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
)

// `orbit provider` — the CLI half of the MCP provider_* tools. `--provider` on a session or a
// task names where its credential comes from (docs/provider-engine-contract.md §1.3) — an engine's
// own sign-in, OpenCode's own configuration, an account pool or one of the owner's keys — and a
// key's slug is derived from its label rather than typed by anyone, so the only way to learn one
// used to be to guess and read the refusal back. `list` is that list, with the engines each runs.
//
// Plain runner auth, no orchestration gate: `orbit task create --provider` is available to every
// agent, so the discovery of what to pass has to be too. The writes ride the same auth and reach
// only the runner owner's own providers; from inside a session each first puts a confirmation card
// in front of the owner (askBeforeCreate), exactly as `orbit task create` does.

// engineNames are the engines a session or a task can name (docs/provider-engine-contract.md §0):
// the CLI on the runner that runs it, beside the provider its credential comes from. One list, so the
// CLI flags, the MCP schemas and the help all name the same seven.
var engineNames = []string{providerClaude, providerCodex, providerKimi, providerAntigravity, providerOpenCode, providerDsh, providerCursor, providerGrok, providerPi}

// engineArgument is how capabilities spell an --engine value: claude|codex|kimi|antigravity|opencode|dsh|cursor.
func engineArgument() string { return "--engine <" + strings.Join(engineNames, "|") + ">" }

// providerProtocols are the protocols a provider's `runtime` names (the field keeps its old name), which
// decide the engines its key runs on: what `--runtime` and the MCP schemas accept.
var providerProtocols = []string{providerClaude, providerCodex, providerKimi, providerAntigravity, providerCursor, providerGrok}

// cursorKeyPreset and cursorAPIBaseURL are @orbit/shared's Cursor preset (providerPresets.ts): a Cursor User
// API Key, which Cursor CLI alone runs on, and the API that CLI trades it for a token at.
const (
	cursorKeyPreset  = "cursor-api"
	cursorAPIBaseURL = "https://api2.cursor.sh"
)

// providerCreateRequired completes a provider create's body and names the fields it must then carry. A
// Cursor key goes in under the Cursor preset, as the web's connect form puts one in, on Cursor's own API
// unless an endpoint is given; its models are Cursor CLI's own on each runner, so it lists none. Every other
// key names its endpoint and the models it serves.
func providerCreateRequired(body map[string]interface{}) []string {
	if body["runtime"] != providerCursor {
		return []string{"label", "baseUrl", "apiKey", "models"}
	}
	body["presetSlug"] = cursorKeyPreset
	if _, ok := body["baseUrl"]; !ok {
		body["baseUrl"] = cursorAPIBaseURL
	}
	return []string{"label", "apiKey"}
}

// nullableEngineEnum is engineNames as a JSON-schema enum that also takes null: what a task's engine
// pin accepts, null clearing it.
func nullableEngineEnum() []interface{} {
	enum := make([]interface{}, 0, len(engineNames)+1)
	for _, engine := range engineNames {
		enum = append(enum, engine)
	}
	return append(enum, nil)
}

const providerHelp = `orbit provider — list and configure the providers sessions and tasks get their credentials from

Usage:
  orbit provider list [--workspace NAME_OR_ID] [--json]
  orbit provider create --label LABEL --base-url URL (--api-key KEY | --api-key-file -) --models JSON [options]
  orbit provider create --label LABEL --runtime cursor (--api-key KEY | --api-key-file -) [--json]
  orbit provider update SLUG [options]
  orbit provider test SLUG [--model ID] [--json]
  orbit provider delete SLUG [--json]

Run 'orbit provider <command> --help' for options.
`

var providerActionHelp = map[string]string{
	"list": `orbit provider list — list the provider slugs this owner may dispatch with

Usage:
  orbit provider list [--workspace NAME_OR_ID] [--json]

A provider is where a session's credential comes from; the engine is the CLI that runs it
(--engine: claude for Claude Code, codex for Codex, kimi for Kimi Code, antigravity for
Antigravity CLI, opencode for OpenCode, dsh for DeepSeek Harness, cursor for Cursor CLI,
pi for Pi).
This reports every slug accepted by --provider on 'orbit session create', 'orbit task
create', 'orbit task update' and 'orbit task batch-pin', each with "engines": the engines it
can run, the one it runs on when no engine is named first.

The built-in entries (builtin true) are each engine's own sign-in on the runner; opencode is
OpenCode's own configuration, and dsh is DeepSeek Harness on the account's first enabled
DeepSeek key. The rest are the account's API keys, each with the protocol its endpoint speaks
("runtime") and the models it offers, and its account pools. One key can run on several
engines: a DeepSeek key on Claude Code, OpenCode and DeepSeek Harness. A slug that is not on
this list is refused with "provider not available".

--workspace NAME_OR_ID answers instead for one workspace of the account: every provider ×
engine with "usable" true or false, as SubAgent routing judges it on that workspace's runner
(installed, signed in, quota, the SubAgent block list), a one-line "reason" when false, and the
models usable there. The pair the workspace's sessions start on is marked "default", and
"default" at the top says whether that one can run. Check a workspace this way before
delegating to it or opening a session on it. A workspace that is not the account's is refused.
`,
	"create": `orbit provider create — configure a provider on this account, e.g. a self-hosted endpoint

Usage:
  orbit provider create --label LABEL --base-url URL (--api-key KEY | --api-key-file -) --models JSON [options]
  orbit provider create --label LABEL --runtime cursor (--api-key KEY | --api-key-file -) [--json]

Options:
  --label TEXT        (required) Display name. The slug sessions and tasks name it by is derived
                      from it — read it back from this command's output.
  --runtime PROTOCOL  The protocol the endpoint speaks (the flag keeps its old name): claude
                      (default; the Anthropic Messages API, e.g. vLLM's /v1/messages), codex (the
                      OpenAI Responses API), kimi (Moonshot's API), antigravity (the Gemini API)
                      or cursor (a Cursor User API Key).
                      It decides which engines can run the key, not one engine: the protocol's
                      own CLI and OpenCode, DeepSeek Harness too for a DeepSeek key, only
                      Claude Code for a Claude subscription token, and only Cursor CLI for a
                      Cursor key. A Cursor key goes in under the Cursor preset and needs neither
                      --base-url (Cursor's own API) nor --models (Cursor CLI's own, on each
                      runner).
  --base-url URL      (required, but for a Cursor key) The endpoint as an engine running on the key
                      will call it. It is resolved on the machine the session runs on:
                      http://127.0.0.1:8000 is that runner's own port.
  --api-key KEY       The key the endpoint expects. An endpoint that checks none still needs a
                      non-empty placeholder.
  --api-key-file -    Read the key from stdin instead, keeping it out of argv and shell history.
  --models JSON       (required, but for a Cursor key) The models it serves, as a JSON array:
                        [{"value":"<model id>","label":"<name>","contextWindow":<tokens>,
                          "reasoningLevels":["low","medium","xhigh"]}]
                      contextWindow reaches Claude Code as the model's real window, which it
                      otherwise assumes is 200k. reasoningLevels (Claude Code only) lists the
                      efforts the model accepts, of low, medium, high, xhigh and max: every
                      session's effort is moved onto the nearest of them (no effort counts as
                      high, the level Claude Code sends by default), and [] means the model takes
                      no effort at all. Omit it and effort is passed through unchanged.
  --default-model ID  The model a session that names none runs on; defaults to the first.
  --json

Inside a session this first puts the provider on a confirmation card in front of the account
owner — the key shown only as set — and writes nothing if they decline. The key is stored
encrypted and never returned: this command's output, like every read, reports only hasApiKey.
`,
	"update": `orbit provider update — change one of this account's own providers

Usage:
  orbit provider update SLUG [options]

Options:
  --label TEXT
  --runtime PROTOCOL  claude, codex, kimi, antigravity or cursor: the protocol the endpoint speaks,
                      as on create. Refused while an open session or a task pin uses the key on an
                      engine the new protocol cannot run
  --base-url URL
  --api-key KEY       Replace the stored key; omit to keep it.
  --api-key-file -    Read the replacement key from stdin.
  --models JSON       REPLACES the whole model list (same shape as on create).
  --default-model ID
  --json

SLUG is the one 'orbit provider list' shows. Only the account's own providers can be changed,
never a shared one. Inside a session the change is put on a confirmation card first, exactly as
a create is. A running session keeps the endpoint it was started with until it next restarts.
`,
	"test": `orbit provider test — test one of this account's own keys with the key it holds

Usage:
  orbit provider test SLUG [--model ID] [--json]

Options:
  --model ID  The model to ask with; defaults to the key's own default.
  --json

Sends one minimal request to the key's endpoint on its protocol, as a session would, whether the
key is turned on or off. The key never leaves the server: the answer is the endpoint's verdict
(ok, status, message) with any copy of the key taken out, and whether the key is on (enabled).
It changes nothing and asks nobody; turning a key back on is the owner's, from its page.
`,
	"delete": `orbit provider delete — remove one of this account's own providers

Usage:
  orbit provider delete SLUG [--json]

SLUG is the one 'orbit provider list' shows. New sessions and tasks can no longer name it, and
nothing already on it moves to another engine or to the runner's own sign-in: its sessions keep
their engine and wait, as on a disabled provider, until they are switched to another provider
that engine runs, and a task pinned to it cannot start again until it is re-pinned. Inside a
session this is put on a confirmation card first.
`,
}

func cmdProviderCLI(args []string, in io.Reader, out io.Writer) error {
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" {
		_, err := fmt.Fprint(out, providerHelp)
		return err
	}
	if args[0] == "help" {
		if len(args) == 1 {
			_, err := fmt.Fprint(out, providerHelp)
			return err
		}
		h, ok := providerActionHelp[args[1]]
		if !ok {
			return fmt.Errorf("unknown command %q", args[1])
		}
		_, err := fmt.Fprint(out, h)
		return err
	}
	action := args[0]
	h, known := providerActionHelp[action]
	if !known {
		return fmt.Errorf("unknown command %q\n\n%s", action, providerHelp)
	}
	if wantsHelp(args[1:]) {
		_, err := fmt.Fprint(out, h)
		return err
	}
	switch action {
	case "list":
		return cliProviderList(args[1:], out)
	case "create":
		return cliProviderCreate(args[1:], in, out)
	case "update":
		return cliProviderUpdate(args[1:], in, out)
	case "test":
		return cliProviderTest(args[1:], out)
	case "delete":
		return cliProviderDelete(args[1:], out)
	default:
		panic("unreachable provider command")
	}
}

func cliProviderList(args []string, out io.Writer) error {
	fs := newCLIFlagSet("orbit provider list")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	workspace := fs.String("workspace", "", "judge every provider × engine against this workspace's runner (name or id)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if flagWasSet(fs, "workspace") && strings.TrimSpace(*workspace) == "" {
		return fmt.Errorf("--workspace cannot be empty")
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	raw, err := t.listProviders(strings.TrimSpace(*workspace))
	if err != nil {
		return fmt.Errorf("list providers: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

// providerCLIWriteFlags are the provider fields create and update both take, in MCP's spelling
// once rendered by body().
type providerCLIWriteFlags struct {
	label        *string
	runtime      *string
	baseURL      *string
	apiKey       *string
	apiKeyFile   *string
	models       *string
	defaultModel *string
}

func registerProviderWriteFlags(fs *flag.FlagSet) *providerCLIWriteFlags {
	return &providerCLIWriteFlags{
		label:        fs.String("label", "", "display name; the slug is derived from it"),
		runtime:      fs.String("runtime", "", "the protocol the endpoint speaks: claude, codex, kimi, antigravity or cursor"),
		baseURL:      fs.String("base-url", "", "the endpoint, resolved on the runner the session runs on"),
		apiKey:       fs.String("api-key", "", "the key the endpoint expects"),
		apiKeyFile:   fs.String("api-key-file", "", "read the key from stdin (-)"),
		models:       fs.String("models", "", "JSON array of {value,label,contextWindow?,reasoningLevels?}"),
		defaultModel: fs.String("default-model", "", "the model a session that names none runs on"),
	}
}

// body renders the flags that were given. An empty value is refused rather than sent: the server
// takes whatever it receives, so a bare --base-url would point every session at nothing.
func (f *providerCLIWriteFlags) body(fs *flag.FlagSet, in io.Reader) (map[string]interface{}, error) {
	body := map[string]interface{}{}
	for flagName, field := range map[string]struct {
		key   string
		value *string
	}{
		"label":         {"label", f.label},
		"runtime":       {"runtime", f.runtime},
		"base-url":      {"baseUrl", f.baseURL},
		"default-model": {"defaultModel", f.defaultModel},
	} {
		if !flagWasSet(fs, flagName) {
			continue
		}
		if strings.TrimSpace(*field.value) == "" {
			return nil, fmt.Errorf("--%s cannot be empty", flagName)
		}
		body[field.key] = strings.TrimSpace(*field.value)
	}
	key, keySet, err := readCLIText(in, *f.apiKey, flagWasSet(fs, "api-key"), *f.apiKeyFile, flagWasSet(fs, "api-key-file"), "api-key")
	if err != nil {
		return nil, err
	}
	if keySet {
		// A key read from a file or a pipe usually ends in a newline no endpoint means.
		if key = strings.TrimSpace(key); key == "" {
			return nil, fmt.Errorf("--api-key cannot be empty")
		}
		body["apiKey"] = key
	}
	if flagWasSet(fs, "models") {
		var models []interface{}
		if err := json.Unmarshal([]byte(*f.models), &models); err != nil || len(models) == 0 {
			return nil, fmt.Errorf("--models must be a non-empty JSON array of {\"value\":\"<model id>\",\"label\":\"<name>\",...}")
		}
		body["models"] = models
	}
	return body, nil
}

// providerCard is the confirmation card a provider write puts in front of the owner: the body about
// to be sent, with the key reduced to the fact that one is being set. A card is stored, pushed to
// every client of the account and rendered as it stands, so the key itself is never on it.
func providerCard(slug string, body map[string]interface{}) map[string]interface{} {
	card := map[string]interface{}{}
	if slug != "" {
		card["slug"] = slug
	}
	for field, value := range body {
		if field == "apiKey" {
			card["apiKey"] = "(set — not shown)"
			continue
		}
		card[field] = value
	}
	return card
}

const (
	providerCreateApprovalToolName = "orbit_provider_create"
	providerUpdateApprovalToolName = "orbit_provider_update"
	providerDeleteApprovalToolName = "orbit_provider_delete"
)

func cliProviderCreate(args []string, in io.Reader, out io.Writer) error {
	fs := newCLIFlagSet("orbit provider create")
	fields := registerProviderWriteFlags(fs)
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	body, err := fields.body(fs, in)
	if err != nil {
		return err
	}
	flags := map[string]string{"label": "--label", "baseUrl": "--base-url", "apiKey": "--api-key or --api-key-file", "models": "--models"}
	for _, required := range providerCreateRequired(body) {
		if _, ok := body[required]; !ok {
			return fmt.Errorf("%s is required", flags[required])
		}
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	// The same card provider_create raises over MCP; headless there is no session and nobody to ask.
	sessionID := strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID"))
	if declined, err := askBeforeCreate(t, sessionID, providerCreateApprovalToolName, providerCard("", body)); err != nil {
		return fmt.Errorf("create provider: %w", err)
	} else if declined != "" {
		return fmt.Errorf("create provider: %s", declinedText("the human rejected this provider", declined))
	}
	raw, err := t.createProvider(body)
	if err != nil {
		return fmt.Errorf("create provider: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliProviderUpdate(args []string, in io.Reader, out io.Writer) error {
	slug, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit provider update")
	fields := registerProviderWriteFlags(fs)
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if slug == "" {
		return fmt.Errorf("provider slug is required")
	}
	body, err := fields.body(fs, in)
	if err != nil {
		return err
	}
	if len(body) == 0 {
		return fmt.Errorf("no fields to update")
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	sessionID := strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID"))
	if declined, err := askBeforeCreate(t, sessionID, providerUpdateApprovalToolName, providerCard(slug, body)); err != nil {
		return fmt.Errorf("update provider: %w", err)
	} else if declined != "" {
		return fmt.Errorf("update provider: %s", declinedText("the human rejected this change", declined))
	}
	raw, err := t.updateProvider(slug, body)
	if err != nil {
		return fmt.Errorf("update provider: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliProviderTest(args []string, out io.Writer) error {
	slug, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit provider test")
	model := fs.String("model", "", "the model to ask with; defaults to the key's own default")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if slug == "" {
		return fmt.Errorf("provider slug is required")
	}
	body := map[string]interface{}{}
	if flagWasSet(fs, "model") {
		if strings.TrimSpace(*model) == "" {
			return fmt.Errorf("--model cannot be empty")
		}
		body["model"] = strings.TrimSpace(*model)
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	raw, err := t.testProvider(slug, body)
	if err != nil {
		return fmt.Errorf("test provider: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

func cliProviderDelete(args []string, out io.Writer) error {
	slug, rest := peelLeadingID(args)
	fs := newCLIFlagSet("orbit provider delete")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if slug == "" {
		return fmt.Errorf("provider slug is required")
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	sessionID := strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID"))
	if declined, err := askBeforeCreate(t, sessionID, providerDeleteApprovalToolName, providerCard(slug, nil)); err != nil {
		return fmt.Errorf("delete provider: %w", err)
	} else if declined != "" {
		return fmt.Errorf("delete provider: %s", declinedText("the human rejected this deletion", declined))
	}
	raw, err := t.deleteProvider(slug)
	if err != nil {
		return fmt.Errorf("delete provider: %w", err)
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}
