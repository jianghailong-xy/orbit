package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
)

// `orbit service` (docs/cloud-services-design.md §5.2, milestone S4): the CLI companion to the
// twelve hosted service MCP tools (service_tools.go). Offered only when the services switch is on.
// Deliberately provides no `exec` or `cp` subcommand: hosted services forbid agent shell/file access.

const serviceHelp = `orbit service — Orbit Cloud persistent hosted services

Usage:
  orbit service create --name NAME (--components FILE | --command CMD --port PORT (--from-sandbox ID | --from-image REF)) [--purpose TEXT] [--cpu N] [--disk GIB] [--health-path PATH] [--visibility owner|public] [--public-minutes N] [--user USER] [--stop-signal SIGNAL] [--env NAME=VALUE]... [--secret NAME]... [--folder NAME=PATH]... [--json]
  orbit service deploy <id> (--components FILE | --from-sandbox ID | --from-image REF) [--command CMD] [--health-path PATH] [--user USER] [--stop-signal SIGNAL] [--env NAME=VALUE]... [--secret NAME]... [[--folder NAME=PATH]... | --no-folders] [--json]
  orbit service rollback <id> [--json]
  orbit service list [--json]
  orbit service get <id> [--json]
  orbit service logs <id> [--component NAME] [--tail N | --offset N | --tail-bytes N] [--limit N] [--json]
  orbit service restart <id> [--json]
  orbit service stop <id> [--json]
  orbit service start <id> [--json]
  orbit service grow-disk <id> --disk GIB [--json]
  orbit service delete <id> [--json]
  orbit service secret-request <id> [--component NAME] --why TEXT --name NAME [--name NAME]... [--json]

A deploy keeps the folders the image declares with VOLUME and those listed with --folder, and nothing else.
--components takes a JSON file, or - for standard input, with the list the service_create tool takes, for an app of several programs.

Beta limits: single node, no backups, shared egress address; max 3 services per account; 0.25 to 2 CPU cores
metered in core-hours. There is no exec or cp into a hosted service — use ` + "`orbit service logs`" + ` for
bounded, secret-redacted output and ` + "`orbit service secret-request`" + ` for write-only secrets.

Run ` + "`orbit service <command> --help`" + ` for one command's help.
`

var serviceActionHelp = map[string]string{
	"create": `orbit service create — create a persistent hosted service (always requires an owner confirmation card)

Usage:
  orbit service create --name NAME (--components FILE | --command CMD --port PORT (--from-sandbox ID | --from-image REF)) [--purpose TEXT] [--cpu N] [--disk GIB] [--health-path PATH] [--visibility owner|public] [--public-minutes N] [--user USER] [--stop-signal SIGNAL] [--env NAME=VALUE]... [--secret NAME]... [--folder NAME=PATH]... [--json]

--folder names a folder a deploy keeps, for example --folder uploads=/app/uploads. The folders the image declares with VOLUME
are kept without being named, and nothing else is.
--disk is the size of the app's one disk in whole GiB, from 4; without it, 4 GiB for each 0.25 core. It can grow later and never shrink.
--env gives a plain variable that everyone who reads the app sees; a credential is a --secret.
--components takes a JSON file, or - for standard input, with every program of the app, for example:
  [{"name": "db", "preset": "postgres"},
   {"name": "web", "from": {"image": "ghcr.io/example/photos:1"}, "command": "node server.js", "port": 8080}]
Refused in Plan and Don't Ask modes. Public visibility files the Phase 1 owner confirmation card.
`,
	"deploy": `orbit service deploy — deploy a new release, or return to the previous one with its data if it does not become healthy

Usage:
  orbit service deploy <id> (--components FILE | --from-sandbox ID | --from-image REF) [--command CMD] [--health-path PATH] [--user USER] [--stop-signal SIGNAL] [--env NAME=VALUE]... [--secret NAME]... [[--folder NAME=PATH]... | --no-folders] [--json]

--folder lists every folder the app keeps from now on, and replaces the current list; without it the list stays as it is.
--no-folders empties the list. A folder left out is no longer mounted, and its data stays on the disk.
--env replaces every variable. --components takes a JSON file, or - for standard input, with only the components that change, by name.
Requires an owner card in Default and Accept Edits modes; runs directly in Auto and Bypass; refused in Plan and Don't Ask.
`,
	"rollback": `orbit service rollback — run the previous version again, with its variables (the app keeps the data and the secrets it has now)

Usage:
  orbit service rollback <id> [--json]

Requires an owner card in Default and Accept Edits modes; runs directly in Auto and Bypass; refused in Plan and Don't Ask.
`,
	"list": `orbit service list — list hosted services (read-only; write-only secret names and status only)

Usage:
  orbit service list [--json]
`,
	"get": `orbit service get — inspect one hosted service (read-only; write-only secret names and status only)

Usage:
  orbit service get <id> [--json]
`,
	"logs": `orbit service logs — read bounded, secret-redacted service logs (read-only)

Usage:
  orbit service logs <id> [--component NAME] [--tail N | --offset N | --tail-bytes N] [--limit N] [--json]
`,
	"restart": `orbit service restart — restart a hosted service on a fresh Pod

Usage:
  orbit service restart <id> [--json]

Requires an owner card in Default and Accept Edits modes; runs directly in Auto and Bypass; refused in Plan and Don't Ask.
`,
	"stop": `orbit service stop — stop a hosted service (preserves volume and secrets)

Usage:
  orbit service stop <id> [--json]

Requires an owner card in Default and Accept Edits modes; runs directly in Auto and Bypass; refused in Plan and Don't Ask.
`,
	"start": `orbit service start — start a stopped, failed, or crash-looped hosted service

Usage:
  orbit service start <id> [--json]

Requires an owner card in Default and Accept Edits modes; runs directly in Auto and Bypass; refused in Plan and Don't Ask.
`,
	"grow-disk": `orbit service grow-disk — make the app's disk larger, and restart the app (always requires an owner confirmation card)

Usage:
  orbit service grow-disk <id> --disk GIB [--json]

--disk is the size the disk is to have, not what is added to it. The data stays, and a disk can never shrink.
Refused in Plan and Don't Ask modes, above the administrator's limit, and when the cluster has no room.
`,
	"delete": `orbit service delete — permanently delete a hosted service, its volume, route, and secrets (always requires an owner card)

Usage:
  orbit service delete <id> [--json]

Refused in Plan and Don't Ask modes.
`,
	"secret-request": `orbit service secret-request — file a write-only SECRET owner card storing values in ManagedServiceSecret

Usage:
  orbit service secret-request <id> [--component NAME] --why TEXT --name NAME [--name NAME]... [--json]

Agents see secret names and set/missing status only; values are never returned. Refused in Plan and Don't Ask modes.
`,
}

var serviceCLICapabilities = []cliCapabilitySpec{
	{
		Tool:  "service_create",
		Argv:  []string{"orbit", "service", "create"},
		Usage: "orbit service create --name NAME (--components FILE | --command CMD --port PORT (--from-sandbox ID | --from-image REF)) [--purpose TEXT] [--cpu N] [--disk GIB] [--health-path PATH] [--visibility owner|public] [--public-minutes N] [--user USER] [--stop-signal SIGNAL] [--env NAME=VALUE]... [--secret NAME]... [--folder NAME=PATH]... [--json]",
		Arguments: []string{
			"--name <name> (required)",
			"--components <file|-> (components, a JSON list; replaces the fields of a single program)",
			"--command <cmd> (needed without --components)",
			"--port <1024-65535> (needed without --components)",
			"--from-sandbox <sandboxId> (from.sandboxId; mutually exclusive with --from-image)",
			"--from-image <imageRef> (from.image; mutually exclusive with --from-sandbox)",
			"--purpose <text>",
			"--cpu <0.25..2>",
			"--disk <GiB> (diskGiB; 4 GiB per 0.25 core when left out)",
			"--health-path </path>",
			"--visibility owner|public (--public)",
			"--public-minutes <n> (--minutes)",
			"--user <name|number> (user; the image's own when left out)",
			"--stop-signal <SIGNAL> (stopSignal)",
			"--env <NAME=VALUE> (environment; repeatable, plain values and never a credential)",
			"--secret <NAME> (requiredSecrets; repeatable, required secret names only)",
			"--folder <NAME=PATH> (folders; repeatable, a folder kept across deploys)",
			"--json",
		},
		Mutates: true,
	},
	{
		Tool:  "service_deploy",
		Argv:  []string{"orbit", "service", "deploy"},
		Usage: "orbit service deploy <id> (--components FILE | --from-sandbox ID | --from-image REF) [--command CMD] [--health-path PATH] [--user USER] [--stop-signal SIGNAL] [--env NAME=VALUE]... [--secret NAME]... [[--folder NAME=PATH]... | --no-folders] [--json]",
		Arguments: []string{
			"[id] (required)",
			"--components <file|-> (components, a JSON list of those that change)",
			"--from-sandbox <sandboxId> (from.sandboxId; mutually exclusive with --from-image)",
			"--from-image <imageRef> (from.image; mutually exclusive with --from-sandbox)",
			"--command <cmd>",
			"--health-path </path>",
			"--user <name|number> (user)",
			"--stop-signal <SIGNAL> (stopSignal)",
			"--env <NAME=VALUE> (environment; repeatable, replaces every variable)",
			"--secret <NAME> (requiredSecrets; repeatable, replaces the list)",
			"--folder <NAME=PATH> (folders; repeatable, replaces the list)",
			"--no-folders (folders, empty: nothing is kept)",
			"--json",
		},
		Mutates: true,
	},
	{
		Tool:      "service_rollback",
		Argv:      []string{"orbit", "service", "rollback"},
		Usage:     "orbit service rollback <id> [--json]",
		Arguments: []string{"[id] (required)", "--json"},
		Mutates:   true,
	},
	{
		Tool:      "service_list",
		Argv:      []string{"orbit", "service", "list"},
		Usage:     "orbit service list [--json]",
		Arguments: []string{"--json"},
	},
	{
		Tool:      "service_get",
		Argv:      []string{"orbit", "service", "get"},
		Usage:     "orbit service get <id> [--json]",
		Arguments: []string{"[id] (required)", "--json"},
	},
	{
		Tool:  "service_logs",
		Argv:  []string{"orbit", "service", "logs"},
		Usage: "orbit service logs <id> [--component NAME] [--tail N | --offset N | --tail-bytes N] [--limit N] [--json]",
		Arguments: []string{
			"[id] (required)",
			"--component <name> (the one with the URL when left out)",
			"--tail <lines>",
			"--offset <bytes>",
			"--tail-bytes <bytes>",
			"--limit <bytes>",
			"--json",
		},
	},
	{
		Tool:      "service_restart",
		Argv:      []string{"orbit", "service", "restart"},
		Usage:     "orbit service restart <id> [--json]",
		Arguments: []string{"[id] (required)", "--json"},
		Mutates:   true,
	},
	{
		Tool:      "service_stop",
		Argv:      []string{"orbit", "service", "stop"},
		Usage:     "orbit service stop <id> [--json]",
		Arguments: []string{"[id] (required)", "--json"},
		Mutates:   true,
	},
	{
		Tool:      "service_start",
		Argv:      []string{"orbit", "service", "start"},
		Usage:     "orbit service start <id> [--json]",
		Arguments: []string{"[id] (required)", "--json"},
		Mutates:   true,
	},
	{
		Tool:      "service_grow_disk",
		Argv:      []string{"orbit", "service", "grow-disk"},
		Usage:     "orbit service grow-disk <id> --disk GIB [--json]",
		Arguments: []string{"[id] (required)", "--disk <GiB> (diskGiB; required, the size the disk is to have)", "--json"},
		Mutates:   true,
	},
	{
		Tool:      "service_delete",
		Argv:      []string{"orbit", "service", "delete"},
		Usage:     "orbit service delete <id> [--json]",
		Arguments: []string{"[id] (required)", "--json"},
		Mutates:   true,
	},
	{
		Tool:  "service_secret_request",
		Argv:  []string{"orbit", "service", "secret-request"},
		Usage: "orbit service secret-request <id> [--component NAME] --why TEXT --name NAME [--name NAME]... [--json]",
		Arguments: []string{
			"[id] (required)",
			"--component <name> (the one with the URL when left out)",
			"--why <text> (required)",
			"--name <NAME> (names; required, repeatable, up to 8 names)",
			"--json",
		},
		Mutates: true,
	},
}

type repeatableStrings []string

func (r *repeatableStrings) String() string { return strings.Join(*r, ",") }
func (r *repeatableStrings) Set(v string) error {
	*r = append(*r, v)
	return nil
}
func (r repeatableStrings) list() []interface{} {
	out := make([]interface{}, 0, len(r))
	for _, v := range r {
		out = append(out, v)
	}
	return out
}

// cmdServiceCLI handles `orbit service <command>`.
func cmdServiceCLI(args []string, out io.Writer) error {
	if !serviceCLIOffered() {
		return errors.New(servicesOffMessage)
	}
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" || args[0] == "help" {
		if len(args) > 1 && args[0] == "help" {
			h, ok := serviceActionHelp[args[1]]
			if !ok {
				return fmt.Errorf("unknown command %q", args[1])
			}
			_, err := fmt.Fprint(out, h)
			return err
		}
		_, err := fmt.Fprint(out, serviceHelp)
		return err
	}
	action := args[0]
	if action == "exec" || action == "cp" {
		return fmt.Errorf("orbit service %s is not supported: hosted services forbid exec and cp; use `orbit service logs <id>` to inspect redacted logs or develop inside a sandbox before promoting", action)
	}
	h, known := serviceActionHelp[action]
	if !known {
		return fmt.Errorf("unknown command %q\n\n%s", action, serviceHelp)
	}
	rest := args[1:]
	for _, a := range rest {
		if a == "--help" || a == "-h" {
			_, err := fmt.Fprint(out, h)
			return err
		}
	}

	var toolName string
	toolArgs := map[string]interface{}{}
	asJSON := false

	switch action {
	case "create":
		toolName = "service_create"
		fs := flag.NewFlagSet("service create", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		name := fs.String("name", "", "")
		purpose := fs.String("purpose", "", "")
		fromSandbox := fs.String("from-sandbox", "", "")
		fromImage := fs.String("from-image", "", "")
		components := fs.String("components", "", "")
		var environment repeatableStrings
		fs.Var(&environment, "env", "")
		user := fs.String("user", "", "")
		stopSignal := fs.String("stop-signal", "", "")
		command := fs.String("command", "", "")
		port := fs.Int("port", 0, "")
		cpu := fs.Float64("cpu", 0, "")
		disk := fs.Int("disk", 0, "")
		healthPath := fs.String("health-path", "", "")
		visibility := fs.String("visibility", "", "")
		publicFlag := fs.Bool("public", false, "")
		publicMinutes := fs.Int("public-minutes", 0, "")
		minutesFlag := fs.Int("minutes", 0, "")
		var secrets repeatableStrings
		fs.Var(&secrets, "secret", "")
		var folders repeatableStrings
		fs.Var(&folders, "folder", "")
		jsonOut := fs.Bool("json", false, "")
		if err := fs.Parse(rest); err != nil {
			return err
		}
		if *publicFlag && strings.TrimSpace(*visibility) == "" {
			*visibility = "public"
		}
		if *minutesFlag != 0 && *publicMinutes == 0 {
			*publicMinutes = *minutesFlag
		}
		asJSON = *jsonOut
		if strings.TrimSpace(*name) == "" {
			return errors.New("orbit service create: --name is required")
		}
		toolArgs["name"] = strings.TrimSpace(*name)
		if *components != "" {
			list, err := cliServiceComponents(*components)
			if err != nil {
				return fmt.Errorf("orbit service create: %w", err)
			}
			toolArgs["components"] = list
		}
		if *components == "" || *fromSandbox != "" || *fromImage != "" {
			from, err := cliServiceSource(*fromSandbox, *fromImage)
			if err != nil {
				return fmt.Errorf("orbit service create: %w", err)
			}
			toolArgs["from"] = from
		}
		if strings.TrimSpace(*command) != "" {
			toolArgs["command"] = *command
		} else if *components == "" {
			return errors.New("orbit service create: --command is required")
		}
		if *port != 0 {
			toolArgs["port"] = *port
		} else if *components == "" {
			return errors.New("orbit service create: --port is required")
		}
		if len(environment) > 0 {
			variables, err := cliServiceEnvironment(environment)
			if err != nil {
				return fmt.Errorf("orbit service create: %w", err)
			}
			toolArgs["environment"] = variables
		}
		if *user != "" {
			toolArgs["user"] = *user
		}
		if *stopSignal != "" {
			toolArgs["stopSignal"] = *stopSignal
		}
		if strings.TrimSpace(*purpose) != "" {
			toolArgs["purpose"] = strings.TrimSpace(*purpose)
		}
		if *cpu != 0 {
			toolArgs["cpu"] = *cpu
		}
		if *disk != 0 {
			toolArgs["diskGiB"] = *disk
		}
		if strings.TrimSpace(*healthPath) != "" {
			toolArgs["healthPath"] = strings.TrimSpace(*healthPath)
		}
		if strings.TrimSpace(*visibility) != "" {
			toolArgs["visibility"] = strings.TrimSpace(*visibility)
		}
		if *publicMinutes != 0 {
			toolArgs["publicMinutes"] = *publicMinutes
		}
		if len(secrets) > 0 {
			toolArgs["requiredSecrets"] = secrets.list()
		}
		if len(folders) > 0 {
			list, err := cliServiceFolders(folders)
			if err != nil {
				return fmt.Errorf("orbit service create: %w", err)
			}
			toolArgs["folders"] = list
		}

	case "deploy":
		toolName = "service_deploy"
		fs := flag.NewFlagSet("service deploy", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		fromSandbox := fs.String("from-sandbox", "", "")
		fromImage := fs.String("from-image", "", "")
		components := fs.String("components", "", "")
		var environment repeatableStrings
		fs.Var(&environment, "env", "")
		user := fs.String("user", "", "")
		stopSignal := fs.String("stop-signal", "", "")
		command := fs.String("command", "", "")
		healthPath := fs.String("health-path", "", "")
		var secrets repeatableStrings
		fs.Var(&secrets, "secret", "")
		var folders repeatableStrings
		fs.Var(&folders, "folder", "")
		noFolders := fs.Bool("no-folders", false, "")
		jsonOut := fs.Bool("json", false, "")
		id, err := parseServiceFlagsWithID(action, fs, rest)
		if err != nil {
			return err
		}
		asJSON = *jsonOut
		toolArgs["id"] = id
		if *components != "" {
			list, err := cliServiceComponents(*components)
			if err != nil {
				return fmt.Errorf("orbit service deploy: %w", err)
			}
			toolArgs["components"] = list
		}
		if *components == "" || *fromSandbox != "" || *fromImage != "" {
			from, err := cliServiceSource(*fromSandbox, *fromImage)
			if err != nil {
				return fmt.Errorf("orbit service deploy: %w", err)
			}
			toolArgs["from"] = from
		}
		if len(environment) > 0 {
			variables, err := cliServiceEnvironment(environment)
			if err != nil {
				return fmt.Errorf("orbit service deploy: %w", err)
			}
			toolArgs["environment"] = variables
		}
		if *user != "" {
			toolArgs["user"] = *user
		}
		if *stopSignal != "" {
			toolArgs["stopSignal"] = *stopSignal
		}
		if strings.TrimSpace(*command) != "" {
			toolArgs["command"] = *command
		}
		if strings.TrimSpace(*healthPath) != "" {
			toolArgs["healthPath"] = strings.TrimSpace(*healthPath)
		}
		if len(secrets) > 0 {
			toolArgs["requiredSecrets"] = secrets.list()
		}
		if *noFolders && len(folders) > 0 {
			return errors.New("orbit service deploy: --folder and --no-folders exclude each other")
		}
		if *noFolders || len(folders) > 0 {
			list, err := cliServiceFolders(folders)
			if err != nil {
				return fmt.Errorf("orbit service deploy: %w", err)
			}
			toolArgs["folders"] = list
		}

	case "list":
		toolName = "service_list"
		fs := flag.NewFlagSet("service list", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		jsonOut := fs.Bool("json", false, "")
		if err := fs.Parse(rest); err != nil {
			return err
		}
		asJSON = *jsonOut

	case "get", "rollback", "restart", "stop", "start", "delete":
		toolName = "service_" + action
		fs := flag.NewFlagSet("service "+action, flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		jsonOut := fs.Bool("json", false, "")
		id, err := parseServiceFlagsWithID(action, fs, rest)
		if err != nil {
			return err
		}
		asJSON = *jsonOut
		toolArgs["id"] = id

	case "grow-disk":
		toolName = "service_grow_disk"
		fs := flag.NewFlagSet("service grow-disk", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		disk := fs.Int("disk", 0, "")
		jsonOut := fs.Bool("json", false, "")
		id, err := parseServiceFlagsWithID(action, fs, rest)
		if err != nil {
			return err
		}
		if *disk == 0 {
			return errors.New("orbit service grow-disk: --disk is required")
		}
		asJSON = *jsonOut
		toolArgs["id"] = id
		toolArgs["diskGiB"] = *disk

	case "logs":
		toolName = "service_logs"
		fs := flag.NewFlagSet("service logs", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		component := fs.String("component", "", "")
		tail := fs.Int("tail", 0, "")
		offset := fs.String("offset", "", "")
		tailBytes := fs.Int("tail-bytes", 0, "")
		limit := fs.Int("limit", 0, "")
		jsonOut := fs.Bool("json", false, "")
		id, err := parseServiceFlagsWithID(action, fs, rest)
		if err != nil {
			return err
		}
		asJSON = *jsonOut
		toolArgs["id"] = id
		if *component != "" {
			toolArgs["component"] = *component
		}
		if *tail > 0 {
			toolArgs["tail"] = *tail
		}
		if strings.TrimSpace(*offset) != "" {
			n, err := strconv.Atoi(strings.TrimSpace(*offset))
			if err != nil || n < 0 {
				return errors.New("orbit service logs: --offset must be a non-negative integer")
			}
			toolArgs["offset"] = n
		}
		if *tailBytes > 0 {
			toolArgs["tailBytes"] = *tailBytes
		}
		if *limit > 0 {
			toolArgs["limit"] = *limit
		}

	case "secret-request":
		toolName = "service_secret_request"
		fs := flag.NewFlagSet("service secret-request", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		component := fs.String("component", "", "")
		why := fs.String("why", "", "")
		var names repeatableStrings
		fs.Var(&names, "name", "")
		jsonOut := fs.Bool("json", false, "")
		id, err := parseServiceFlagsWithID(action, fs, rest)
		if err != nil {
			return err
		}
		asJSON = *jsonOut
		if len(names) == 0 {
			return errors.New("orbit service secret-request: at least one --name is required")
		}
		if strings.TrimSpace(*why) == "" {
			return errors.New("orbit service secret-request: --why is required")
		}
		toolArgs["id"] = id
		toolArgs["names"] = names.list()
		if *component != "" {
			toolArgs["component"] = *component
		}
		toolArgs["why"] = strings.TrimSpace(*why)
	}

	t, err := cliTransport()
	if err != nil {
		return err
	}
	sessionID := strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID"))

	data, declined, err := runServiceTool(t, sessionID, toolName, toolArgs)
	if err != nil {
		return err
	}
	if declined != "" {
		return errors.New(declined)
	}
	if action == "logs" && !asJSON {
		if m, ok := data.(map[string]interface{}); ok {
			if logStr, ok := m["data"].(string); ok {
				_, err := io.WriteString(out, logStr)
				return err
			}
		}
	}
	var b []byte
	if asJSON {
		b, _ = json.Marshal(data)
	} else {
		b, _ = json.MarshalIndent(data, "", "  ")
	}
	_, err = fmt.Fprintln(out, string(b))
	return err
}

func cliServiceSource(sandboxID, imageRef string) (map[string]interface{}, error) {
	sb := strings.TrimSpace(sandboxID)
	img := strings.TrimSpace(imageRef)
	if (sb == "") == (img == "") {
		return nil, errors.New("specify exactly one of --from-sandbox or --from-image")
	}
	if sb != "" {
		return map[string]interface{}{"sandboxId": sb}, nil
	}
	return map[string]interface{}{"image": img}, nil
}

// cliServiceComponents reads the list of components from a JSON file, or from standard input. The server checks it.
func cliServiceComponents(path string) ([]interface{}, error) {
	var raw []byte
	var err error
	if path == "-" {
		raw, err = io.ReadAll(os.Stdin)
	} else {
		raw, err = os.ReadFile(path)
	}
	if err != nil {
		return nil, fmt.Errorf("--components: %w", err)
	}
	var list []interface{}
	if err := json.Unmarshal(raw, &list); err != nil {
		return nil, fmt.Errorf("--components takes a JSON list of components: %w", err)
	}
	return list, nil
}

// cliServiceEnvironment reads each --env NAME=VALUE.
func cliServiceEnvironment(raw []string) (map[string]interface{}, error) {
	variables := map[string]interface{}{}
	for _, variable := range raw {
		name, value, ok := strings.Cut(variable, "=")
		if !ok || name == "" {
			return nil, fmt.Errorf("--env takes NAME=VALUE, not %q", name)
		}
		variables[name] = value
	}
	return variables, nil
}

// cliServiceFolders reads each --folder NAME=PATH. The server checks the names and the paths.
func cliServiceFolders(raw []string) ([]interface{}, error) {
	list := make([]interface{}, 0, len(raw))
	for _, folder := range raw {
		name, path, ok := strings.Cut(folder, "=")
		if !ok || strings.TrimSpace(name) == "" || path == "" {
			return nil, fmt.Errorf("--folder takes NAME=PATH, for example uploads=/app/uploads, not %q", folder)
		}
		list = append(list, map[string]interface{}{"name": strings.TrimSpace(name), "path": path})
	}
	return list, nil
}

// parseServiceFlagsWithID parses flags whether <id> appears before or after them, so undefined flags always
// reach the flag parser before positional validation runs.
func parseServiceFlagsWithID(action string, fs *flag.FlagSet, args []string) (string, error) {
	var id string
	flagArgs := args
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		id = strings.TrimSpace(args[0])
		flagArgs = args[1:]
	}
	if err := fs.Parse(flagArgs); err != nil {
		return "", err
	}
	if id == "" && fs.NArg() > 0 {
		id = strings.TrimSpace(fs.Arg(0))
	}
	if id == "" {
		return "", fmt.Errorf("orbit service %s requires a service <id> argument", action)
	}
	return id, nil
}
