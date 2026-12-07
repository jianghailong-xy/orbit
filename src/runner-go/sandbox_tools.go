package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"orbit/mountfs"
	"os"
	"strings"
)

// The Orbit Cloud sandbox tools (docs/sandbox-design.md §7.1): sandbox_create, sandbox_wake, sandbox_list,
// sandbox_extend, sandbox_stop and sandbox_delete, each a call on the apiserver's /runner/sandboxes routes.
//
// The gate is the browser's (browser_tools.go). The apiserver says on every claim whether sandboxes are switched on
// (`sandboxEnabled`, managed-runner-sandbox-gate.ts sandboxClaimFields); the runner writes that into the engine's
// environment as ORBIT_SANDBOX, and `orbit mcp` reads it from there. Off means absent: the six tools are not in the
// tool list. An explicit on turns them on, so a runner or server that predates the switch offers none. A call that
// reaches a process with them off anyway is refused with sandboxesOffMessage.
const envSandbox = "ORBIT_SANDBOX"

// sandboxesOffMessage is what a sandbox call says on a server without sandboxes, from the switch or from the
// server's own 404 (it answers the routes as a path it does not have while the switch is off).
const sandboxesOffMessage = "This Orbit server has no sandboxes."

// sandboxEnv renders the ORBIT_SANDBOX value the runner injects at spawn.
func sandboxEnv(enabled bool) string {
	if enabled {
		return "on"
	}
	return "off"
}

// sandboxToolsEnabledFromEnv reads ORBIT_SANDBOX: the one place the sandbox tools ask whether they exist.
func sandboxToolsEnabledFromEnv() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(envSandbox))) {
	case "on", "1", "true", "yes":
		return true
	default:
		return false
	}
}

// sandboxCLIOffered says whether this process lists the sandbox operations: in a session, as the switch it was
// spawned with says; outside one, always, since that is the owner's own shell (S17) and a server without sandboxes
// answers so itself.
func sandboxCLIOffered() bool {
	return strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")) == "" || sandboxToolsEnabledFromEnv()
}

// sandboxToolNames is the set callSandboxTool answers for, and what `orbit mcp` leaves out while the switch is off.
var sandboxToolNames = map[string]bool{
	"sandbox_create": true, "sandbox_wake": true, "sandbox_list": true,
	"sandbox_mount": true, "sandbox_unmount": true,
	"sandbox_extend": true, "sandbox_stop": true, "sandbox_delete": true,
}

// withoutSandboxTools is tools without the sandbox tools: what `orbit mcp` lists while sandboxes are off.
func withoutSandboxTools(tools []map[string]interface{}) []map[string]interface{} {
	kept := make([]map[string]interface{}, 0, len(tools))
	for _, tool := range tools {
		if name, _ := tool["name"].(string); sandboxToolNames[name] {
			continue
		}
		kept = append(kept, tool)
	}
	return kept
}

// sandboxInstructionLine is §7.4's line in the agent instructions, for every session whose tools include the sandbox
// ones (the sandbox.check unit of the instruction registry, guarded by I10-sandbox-check).
const sandboxInstructionLine = "When a check needs root, another OS, or a service such as Postgres, create a sandbox and run the check there " +
	"with `bg_run {sandbox}`. Stop it when you are done; it is kept for 30 days and `sandbox_wake` brings it back as it was, " +
	"but you must start its services again. On your own machine, its Docker is usually faster when it has one. " +
	"Run services as root or on high ports: file capabilities are not kept."

// sandboxLimitsAdvice is the limit an account's sandboxes are held to (docs/sandbox-design.md §5): there is no
// per-account running cap, and the kept limit recycles instead (the owner's decisions of 2026-12-04 and 2026-12-06).
const sandboxLimitsAdvice = "An account keeps at most 1000 sandboxes, running and stopped, and no create is refused while any stopped one can be recycled: " +
	"at 1000 kept, sandbox_create deletes the account's oldest stopped sandbox (by its last stop) with its files to make room, " +
	"never a running or queued one, and sandbox_wake deletes nothing. So a stopped sandbox is kept for its 30 days only while the account stays under 1000."

// sandboxQueueAdvice is what a caller is told about the no-room queue (docs/sandbox-design.md §16.5): in both tools'
// descriptions and the guide's sandbox topic.
const sandboxQueueAdvice = "When Orbit Cloud is full, a create or a wake is queued until room frees, and you are told when it starts. " +
	"Do not create a duplicate while you wait; stop a queued sandbox if you no longer need it."

// sandboxKeptLimitNote is the same, in one sentence, in sandbox_create's description.
const sandboxKeptLimitNote = "An account keeps at most 1000 sandboxes: at that limit a create deletes the account's oldest stopped one to make room, never a running one."

// sandboxPurposeAdvice is what sandbox_create's required purpose is, in the tool's description, its input's and the
// CLI's refusal: the owner reads it as the sandbox's title (docs/sandbox-design.md §5, §9).
const sandboxPurposeAdvice = "say what you will do in the sandbox, in one short sentence, for example \"Run the apiserver pg specs for the canary fix\""

// sandboxPurposeMax is the longest purpose the server keeps, in characters.
const sandboxPurposeMax = 200

// sandboxMemoryAdvice is how a sandbox is sized and what a size costs (docs/sandbox-design.md §4.3, §5; the owner's
// decisions of 2026-12-04 and 2026-12-05): cpu is the one size chosen, memory and disk follow it, and the largest
// sandbox is the administrators' setting. The figures for this repository were measured on the cluster: the apiserver's whole test
// tree does not fit 8 GiB; the specs-only compile does.
const sandboxMemoryAdvice = "A sandbox's size is its cpu, in cores in steps of 0.5; memory and disk are not chosen: memory follows cpu at 4 GiB " +
	"per core and disk at 10 GiB per core, so the default cpu 1 has 4 GiB of memory and a 10 GiB disk, cpu 2 has 8 GiB and 20 GiB, " +
	"and cpu 4 has 16 GiB and 40 GiB. The disk is fixed when the sandbox is created: a wake with more cpu brings more memory, " +
	"never more disk, so create one with enough cpu for the disk it needs. The largest sandbox is set by this server's administrator " +
	"in Admin (16 cores unless they changed it): a larger cpu is refused, and says the largest. A full TypeScript build of a large " +
	"repository can exceed 8 GiB, so compile only what you run. For this repository's apiserver pg specs, ask for cpu 2 and run them " +
	"with the specs-only compile, `RUN_PG_SPEC_COMPILE=specs scripts/run-pg-spec.sh` (it peaks at about 6 GiB); the whole apiserver " +
	"test tree's tsc does not fit 8 GiB. A sandbox over its memory limit stops whole (every process and service; its files are " +
	"kept) and can be woken with more cpu, which brings more memory."

// sandboxMemoryNotAnInput answers a call that still names memoryGiB, an input until memory followed cpu, as the server
// answers an older runner that sends one that is not what its cpu gives (SANDBOX_MEMORY_FOLLOWS_CPU).
const sandboxMemoryNotAnInput = "memoryGiB is not an input: memory follows cpu at 4 GiB per core; set cpu instead"

const mountDisclosure = "Untrusted root code in the sandbox can change the worktree. What it writes may be run by the session's engine on " +
	"the runner without a human step (outside the denied paths above). It may be committed by the turn-end auto-commit " +
	"and land. It may run on the user's machine. Secrets in the worktree, such as .env, are readable by it, and since " +
	"the sandbox reaches the public internet, it can send them anywhere. What it writes is also read by the session's " +
	"agent, so it can carry instructions meant to steer the agent. The mount is slower than the sandbox's own disk: " +
	"every created file and every MiB written waits for the runner (5,000 small files take minutes; a 500 MB write takes " +
	"25–40 s), and a first read waits for its bytes at the relay's rate. Bulk file generation and large writes belong in " +
	"the sandbox's local directories, whose contents never reach the worktree."
const mountAdvice = "Use the mount to read code, to edit a modest number of files, and to build with caches and outputs on the sandbox's " +
	"volume. Send bulk file generation and large writes to the sandbox's local directories (/work, $HOME, $TMPDIR, or a " +
	"directory named in mountLocal): nothing written there reaches the worktree, so copy out what the session needs. A " +
	"binary on the mount cannot run."

const mountSpeed = "In the lab, creating a file took about 50 ms at the Cloud latency and 80 ms at the Mac latency. " +
	"Creating 5,000 small files took about 4 to 10 minutes. Writing took about 47 ms and 75 ms per MiB, respectively. " +
	"A first read waits for the bytes over the relay, a few tenths of a second for a package of source files. Later reads can use the cache."

const mountLocalAdvice = "Local directories use the sandbox's disk at its speed. " +
	"The runner and the turn-end commit never see their contents. They persist across stops and wakes and are lost when the sandbox is deleted. " +
	"Keep binaries, shared libraries, caches and outputs there because gVisor refuses mmap on FUSE files. Scripts can run from the mount."

const mountAvailability = "By the owner's decision, mounts from a Mac are not supported for now."

const mountIgnoredAdvice = "Ignored files are visible by default. Use the per-mount exclude list to hide them. " +
	"Keep dependency and build directories on the sandbox volume."

const mountFreshness = "With a healthy relay, watched changes are visible within 2 s on Linux. " +
	"Unwatched directories and subtrees being rescanned are read from the runner. " +
	"A background sweep runs every 2 minutes to pick up writes through a hard link outside the watched tree or a shared mapping. " +
	"Changes that leave size and timestamps unchanged are visible only after a later detectable change. " +
	"Before starting a command, the mounting session's bg_run and orbit sandbox exec wait up to 3 s for watched changes to be visible. " +
	"If that barrier cannot confirm freshness, the command starts with a note. " +
	"When the relay stalls and the daemon's view passes its 750 ms freshness limit, requests that need fresh runner data wait. " +
	"The daemon gives up on reattach after 60 s and returns EIO. GETATTR on the mount root can use older cached attributes so new sandbox processes can still start."

const mountDescription = mountAvailability + " What this exposes. " + mountDisclosure + " " + mountAdvice + "\n\n" +
	mountSpeed + " " + mountLocalAdvice + "\n\n" + mountIgnoredAdvice + " " + mountFreshness

func mountModeProperty() map[string]any {
	return map[string]any{"type": "string", "enum": []string{mountRW, mountRO}, "description": "Mount this session's worktree at /mnt/worktree. " + mountDescription}
}
func mountListProperty(max int, description string) map[string]any {
	return map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "maxItems": max, "description": description}
}

// sandboxDiskNotAnInput answers a call that still names diskGiB, an input until disk followed cpu, as the server
// answers an older runner that sends one that is not what its cpu gives (SANDBOX_DISK_FOLLOWS_CPU).
const sandboxDiskNotAnInput = "diskGiB is not an input: disk follows cpu at 10 GiB per core; set cpu instead"

func sandboxToolDescriptors(obj func(map[string]interface{}, ...string) map[string]interface{}) []map[string]interface{} {
	str := map[string]interface{}{"type": "string"}
	idProp := map[string]interface{}{"type": "string", "description": "The sandbox's id, from sandbox_create or sandbox_list."}
	num := func(desc string) map[string]interface{} {
		return map[string]interface{}{"type": "number", "description": desc}
	}
	integer := func(desc string) map[string]interface{} {
		return map[string]interface{}{"type": "integer", "description": desc}
	}
	view := map[string]interface{}{
		"id":            str,
		"purpose":       map[string]interface{}{"type": []string{"string", "null"}, "description": "What the sandbox is for, as whoever created it said; null on one made before create asked."},
		"state":         map[string]interface{}{"type": "string", "description": "RESOLVING, QUEUED, STARTING, SEEDING, RUNNING, STOPPING, STOPPED, WAKING, FAILED, LOST or DELETING. QUEUED: Orbit Cloud has no room for it yet."},
		"stopsAt":       map[string]interface{}{"type": []string{"string", "null"}, "description": "When this run stops by its TTL."},
		"purgeAt":       map[string]interface{}{"type": []string{"string", "null"}, "description": "When a stopped sandbox's storage is deleted."},
		"failure":       map[string]interface{}{"type": []string{"string", "null"}},
		"seedFailure":   map[string]interface{}{"type": []string{"string", "null"}, "description": "Why seeding the checkout failed; the sandbox still runs and you can copy files in."},
		"queuePosition": map[string]interface{}{"type": []string{"integer", "null"}, "description": "A queued sandbox's place in the order of asking; a smaller request behind it may still start first."},
		"queuedAt":      map[string]interface{}{"type": []string{"string", "null"}, "description": "When a queued sandbox joined the queue. It waits until room frees unless it is stopped."},
		"message":       map[string]interface{}{"type": "string", "description": "On a create or a wake queued at the call: that it is queued, and its position."},
	}
	view["kind"] = map[string]any{"type": "string", "enum": []string{"LINUX", "ANDROID"}}
	view["profile"] = map[string]any{"type": []string{"string", "null"}}
	view["mount"] = map[string]any{"type": "object", "description": "The current mount or the last mount that ended unexpectedly: mountId, sessionId, mode, since, state, attached, unwatched, memory (budgetBytes and heldBytes), endedAt and endReason."}
	sandboxOut := obj(view, "id", "state")
	excludes := mountListProperty(mountfs.MaxExcludes, "Gitignore patterns to hide, without negation. Ignored files are otherwise visible.")
	locals := mountListProperty(mountfs.MaxLocals, "Worktree-relative directories backed by the sandbox volume and kept per worktree. Their contents stay in the sandbox.")
	return []map[string]interface{}{
		{
			"name": "sandbox_create",
			"description": "Create an Android emulator for APK testing, or a Linux machine with root, Docker-free services such as Postgres, and its own " +
				"disk, for a check that needs root, another OS or a service. Returns at once with state RESOLVING and its id; this " +
				"session is woken when it is RUNNING (or FAILED). For Android, run orbit sandbox adb ID on the runner and use the printed serial. For Linux, run commands with bg_run {sandbox: id}, which records " +
				"the job you cite as evidence. purpose is required: " + sandboxPurposeAdvice + ". The owner sees it as the sandbox's " +
				"title, so write what tells this sandbox from another. seed 'checkout' copies this session's checkout (HEAD as one commit on its branch, without " +
				"its history, then the uncommitted changes and untracked files, at most 2 GiB) into /work once it runs. WARNING: whatever the checkout holds, a .env included, " +
				"goes into the sandbox and stays there for up to 30 days after it stops. seed 'none' (the default) copies nothing. " +
				"Stop it when you are done. " + sandboxQueueAdvice + " " + sandboxKeptLimitNote + " " + sandboxMemoryAdvice + " Refused in Plan and Don't Ask modes. " + mountDescription,
			"inputSchema": obj(map[string]interface{}{
				"kind":    map[string]any{"type": "string", "enum": []string{"linux", "android"}, "default": "linux"},
				"profile": map[string]any{"type": "string", "enum": []string{"api36-phone", "api36-tablet"}},
				"mount":   mountModeProperty(), "mountExclude": excludes, "mountLocal": locals,
				"purpose": map[string]interface{}{"type": "string", "minLength": 1, "maxLength": sandboxPurposeMax,
					"description": "Required: " + sandboxPurposeAdvice + ". The owner sees it as the sandbox's title. At most 200 characters."},
				"image":      map[string]interface{}{"type": "string", "description": "The image to start from. Default orbit-sandbox."},
				"cpu":        num("Cores, in steps of 0.5. Default 1. Memory follows at 4 GiB per core and disk at 10 GiB per core: ask for 2 for the apiserver pg specs (specs-only compile)."),
				"ttlMinutes": integer("Minutes before this run stops by itself. Default 120; sandbox_extend adds time up to 8 hours per run."),
				"seed":       map[string]interface{}{"type": "string", "enum": []string{"checkout", "none"}, "description": "checkout copies this session's checkout into /work (read the warning above); none, the default, copies nothing."},
			}, "purpose"),
			"outputSchema": sandboxOut,
		},
		{
			"name": "sandbox_wake",
			"description": "Wake a stopped Linux sandbox: its storage is kept for 30 days after it stops, and a wake brings it back as it was. " +
				"Returns at once with state WAKING; this session is woken when it is RUNNING. A wake does NOT reseed: /work is as the " +
				"sandbox left it, so copy newer changes in with `orbit sandbox cp`. Its services are not running: start them again. " +
				"The sandbox then runs for this session. " + sandboxQueueAdvice + " cpu changes its size for this run, and its memory with it; " + sandboxMemoryAdvice +
				" Refused in Plan and Don't Ask modes. " + mountDescription,
			"inputSchema": obj(map[string]interface{}{
				"id":    idProp,
				"mount": mountModeProperty(), "mountExclude": excludes, "mountLocal": locals,
				"ttlMinutes": integer("Minutes before this run stops by itself."),
				"cpu":        num("Cores for this run, in steps of 0.5; its memory follows at 4 GiB per core. Absent, as it was. A sandbox that ran out of memory is woken with more."),
			}, "id"),
			"outputSchema": sandboxOut,
		},
		{
			"name": "sandbox_list",
			"description": "List this account's sandboxes, running and stopped, this session's first: each with its purpose, state, disk used, " +
				"the date its storage is purged and the session it runs for. Its mount shows the mounting session, mode, start time, unwatched directories, memory budget and use, and the reason a mount ended. Read-only.",
			"inputSchema": obj(map[string]interface{}{}),
			"outputSchema": obj(map[string]interface{}{
				"sandboxes": map[string]interface{}{"type": "array", "items": obj(view, "id", "state")},
			}, "sandboxes"),
			"annotations": map[string]interface{}{"readOnlyHint": true},
		},
		{
			"name": "sandbox_mount", "description": "Mount this session's worktree in a running sandbox at /mnt/worktree. Ask for readOnly to keep it read-only. Plan, Default and Don't Ask refuse writes while in that mode. " + mountDescription,
			"inputSchema": obj(map[string]any{"id": idProp, "readOnly": map[string]any{"type": "boolean"}, "exclude": excludes, "local": locals}, "id"),
		},
		{
			"name": "sandbox_unmount", "description": "Unmount the worktree from this sandbox. Any session of the account or its owner may end the mount.",
			"inputSchema": obj(map[string]any{"id": idProp}, "id"),
		},
		{
			"name":        "sandbox_extend",
			"description": "Add minutes to a running sandbox's TTL. Returns the new stop time, or a refusal when the run would pass 8 hours.",
			"inputSchema": obj(map[string]interface{}{
				"id":      idProp,
				"minutes": integer("Minutes to add."),
			}, "id", "minutes"),
			"outputSchema": sandboxOut,
		},
		{
			"name": "sandbox_stop",
			"description": "Stopping Android discards its apps and data. Stopping Linux ends every process and service, and its files are kept until the purge date the receipt names " +
				"(30 days). sandbox_wake brings it back. Stop a sandbox when you are done with it.",
			"inputSchema":  obj(map[string]interface{}{"id": idProp}, "id"),
			"outputSchema": sandboxOut,
			"annotations":  map[string]interface{}{"readOnlyHint": false, "idempotentHint": true},
		},
		{
			"name":         "sandbox_delete",
			"description":  "Delete a sandbox: stops it if it is running, then deletes its storage. Nothing can be woken afterwards.",
			"inputSchema":  obj(map[string]interface{}{"id": idProp}, "id"),
			"outputSchema": sandboxOut,
			"annotations":  map[string]interface{}{"readOnlyHint": false, "destructiveHint": true},
		},
	}
}

// callSandboxTool runs one sandbox tool for the session this server runs in, and reports whether it handled the name.
func (s *mcpServer) callSandboxTool(name string, args map[string]interface{}) (map[string]interface{}, bool) {
	if !sandboxToolNames[name] {
		return nil, false
	}
	if !s.sandboxOn {
		return toolResult(sandboxesOffMessage, true), true
	}
	data, err := runSandboxTool(s.t, s.sessionID, name, args)
	if err != nil {
		return toolResult(err.Error(), true), true
	}
	text, _ := json.MarshalIndent(data, "", "  ")
	return toolResultWithData(string(text), data, false), true
}

// sandboxRequest is the route one tool calls: its method, path and JSON body.
func sandboxRequest(name string, args map[string]interface{}) (method, path string, body map[string]interface{}, err error) {
	pick := func(keys ...string) map[string]interface{} {
		out := map[string]interface{}{}
		for _, key := range keys {
			if v, ok := args[key]; ok && v != nil {
				out[key] = v
			}
		}
		return out
	}
	id := strings.TrimSpace(getString(args, "id"))
	if name != "sandbox_create" && name != "sandbox_list" && id == "" {
		return "", "", nil, fmt.Errorf("%s needs the sandbox's id", name)
	}
	if _, named := args["memoryGiB"]; named && (name == "sandbox_create" || name == "sandbox_wake") {
		return "", "", nil, errors.New(name + ": " + sandboxMemoryNotAnInput)
	}
	if _, named := args["diskGiB"]; named && (name == "sandbox_create" || name == "sandbox_wake") {
		return "", "", nil, errors.New(name + ": " + sandboxDiskNotAnInput)
	}
	base := "/runner/sandboxes"
	switch name {
	case "sandbox_create":
		// Refused here, before anything is sent, as the server refuses it (SANDBOX_PURPOSE_REQUIRED, sandbox-control.ts).
		purpose := strings.Join(strings.Fields(getString(args, "purpose")), " ")
		if purpose == "" {
			return "", "", nil, errors.New("sandbox_create needs purpose: " + sandboxPurposeAdvice)
		}
		if n := len([]rune(purpose)); n > sandboxPurposeMax {
			return "", "", nil, fmt.Errorf("sandbox_create's purpose is one short sentence of at most %d characters; this one has %d", sandboxPurposeMax, n)
		}
		body := pick("image", "cpu", "ttlMinutes", "seed", "profile")
		kind := "linux"
		if _, ok := args["kind"]; ok {
			kind = getString(args, "kind")
			if kind != "linux" && kind != "android" {
				return "", "", nil, errors.New("kind must be linux or android")
			}
			body["kind"] = strings.ToUpper(kind)
		}
		if _, ok := args["profile"]; ok {
			profile := getString(args, "profile")
			if kind != "android" || (profile != "api36-phone" && profile != "api36-tablet") {
				return "", "", nil, errors.New("profile requires kind android and must be api36-phone or api36-tablet")
			}
		}
		if kind == "android" {
			for _, key := range []string{"image", "cpu", "seed", "mount", "mountExclude", "mountLocal"} {
				if _, ok := args[key]; ok {
					return "", "", nil, fmt.Errorf("%s is a Linux sandbox option", key)
				}
			}
		}
		body["purpose"] = purpose
		return "POST", base, body, nil
	case "sandbox_wake":
		return "POST", base + "/" + url.PathEscape(id) + "/wake", pick("ttlMinutes", "cpu"), nil
	case "sandbox_list":
		return "GET", base, nil, nil
	case "sandbox_extend":
		if _, ok := args["minutes"]; !ok {
			return "", "", nil, errors.New("sandbox_extend needs minutes")
		}
		return "POST", base + "/" + url.PathEscape(id) + "/extend", pick("minutes"), nil
	case "sandbox_stop":
		return "POST", base + "/" + url.PathEscape(id) + "/stop", map[string]interface{}{}, nil
	default:
		return "DELETE", base + "/" + url.PathEscape(id), nil, nil
	}
}

// runSandboxTool is one sandbox call, from the MCP door. The session header names the calling session; the server
// holds the session rule and the mode gate (docs/sandbox-design.md §7.1).
func runSandboxTool(t *Transport, sessionID, name string, args map[string]interface{}) (interface{}, error) {
	if name == "sandbox_mount" || name == "sandbox_unmount" {
		id := strings.TrimSpace(getString(args, "id"))
		if !sandboxIDPattern.MatchString(id) {
			return nil, fmt.Errorf("%s needs the sandbox's id", name)
		}
		if name == "sandbox_unmount" && (sessionID == "" || os.Getenv(envBgSocket) == "") {
			c := newSandboxExecClientFor(t, id, sessionID, nil, nil, nil)
			ctx, cancel := context.WithTimeout(context.Background(), bgSocketTimeout)
			defer cancel()
			ended, err := unmountSandbox(ctx, c, "")
			return map[string]string{"unmounted": ended}, err
		}
		if sessionID == "" {
			return nil, errors.New("Only a session with its own worktree can mount that worktree in a sandbox.")
		}
		return mountSocketCall(name, args)
	}
	method, path, body, err := sandboxRequest(name, args)
	if err != nil {
		return nil, err
	}
	config := map[string]any{}
	if name == "sandbox_create" || name == "sandbox_wake" {
		for from, to := range map[string]string{"mount": "mount", "mountExclude": "exclude", "mountLocal": "local"} {
			if v, ok := args[from]; ok {
				config[to] = v
			}
		}
		if len(config) > 0 {
			if sessionID == "" {
				return nil, errors.New("Mount options require a session with its own worktree.")
			}
			if _, err := mountSocketCall(mountCheckOp, config); err != nil {
				return nil, err
			}
		}
	}

	seedCheckout := name == "sandbox_create" && getString(args, "seed") == "checkout"
	if seedCheckout && strings.TrimSpace(sessionID) == "" {
		// The seed is a session's checkout, copied by the runner hosting it (§7.1). Not one from the owner's own shell.
		return nil, errors.New("seed checkout copies a session's checkout, and this is not a session: create it without --seed and copy files in with orbit sandbox cp")
	}
	var raw json.RawMessage
	var reqBody interface{}
	if body != nil {
		reqBody = body
	}
	err = t.doHeaders(nil, method, path, reqBody, &raw, taskOpTimeout, sessionHeader(strings.TrimSpace(sessionID)))
	var httpErr *transportHTTPError
	// The collection routes answer 404 only while the server's switch is off; a sandbox id's 404 is "not yours".
	if errors.As(err, &httpErr) && httpErr.statusCode == http.StatusNotFound && (name == "sandbox_create" || name == "sandbox_list") {
		return nil, errors.New(sandboxesOffMessage)
	}
	if err != nil {
		return nil, fmt.Errorf("%s failed: %w", name, err)
	}
	var data interface{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &data)
	}
	if name == "sandbox_list" {
		if sessionID != "" && os.Getenv(envBgSocket) != "" {
			raw, err := mountSocketCall(mountNotesOp, nil)
			var notes map[string]string
			if err == nil && json.Unmarshal(raw, &notes) == nil {
				rows, _ := data.([]any)
				for _, r := range rows {
					row, _ := r.(map[string]any)
					if n := notes[getString(row, "id")]; n != "" {
						row["mountNote"] = n
					}
				}
			}
		}
		return map[string]interface{}{"sandboxes": data}, nil
	}
	if view, ok := data.(map[string]interface{}); ok && seedCheckout {
		if id, _ := view["id"].(string); id != "" {
			view["seed"] = requestSandboxSeed(id)
		}
	}
	if view, ok := data.(map[string]any); ok && (len(config) > 0 || name == "sandbox_wake" && sessionID != "" && os.Getenv(envBgSocket) != "") {
		config["id"] = view["id"]
		if note, err := mountSocketCall(mountConfigOp, config); err != nil {
			view["mountNote"] = "The sandbox request succeeded. Its mount options could not be saved: " + err.Error()
		} else if len(config) > 1 {
			view["mountNote"] = note
		}
	}
	return data, nil
}
