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
	"strconv"
	"strings"
	"time"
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
const envPreview = "ORBIT_PREVIEW"

// sandboxExposeTimeout gives clear headroom above the 60s after which the apiserver answers an expose whose app is still
// starting with state STARTING (EXPOSE_ANSWER_MS), while staying below the 120s gateway read timeout.
const sandboxExposeTimeout = 90 * time.Second

// sandboxesOffMessage is what a sandbox call says on a server without sandboxes, from the switch or from the
// server's own 404 (it answers the routes as a path it does not have while the switch is off).
const sandboxesOffMessage = "This Orbit server has no sandboxes."

// previewsOffMessage is what a preview call says on a server or runner without sandbox previews.
const previewsOffMessage = "This Orbit server has no sandbox previews."

// sandboxEnv renders the ORBIT_SANDBOX value the runner injects at spawn.
func sandboxEnv(enabled bool) string {
	if enabled {
		return "on"
	}
	return "off"
}

// previewEnv renders the ORBIT_PREVIEW value the runner injects at spawn.
func previewEnv(enabled bool) string {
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

// previewToolsEnabledFromEnv reads ORBIT_PREVIEW: whether sandbox_expose / sandbox_unexpose are offered.
func previewToolsEnabledFromEnv() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(envPreview))) {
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

// previewCLIOffered says whether this process lists `orbit sandbox expose` and `orbit sandbox unexpose`.
func previewCLIOffered() bool {
	return strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")) == "" || (sandboxToolsEnabledFromEnv() && previewToolsEnabledFromEnv())
}

// sandboxToolNames is the set callSandboxTool answers for, and what `orbit mcp` leaves out while the switch is off.
var sandboxToolNames = map[string]bool{
	"sandbox_create": true, "sandbox_wake": true, "sandbox_list": true,
	"sandbox_mount": true, "sandbox_unmount": true,
	"sandbox_expose": true, "sandbox_unexpose": true,
	"sandbox_extend": true, "sandbox_stop": true, "sandbox_delete": true,
}

var sandboxPreviewToolNames = map[string]bool{
	"sandbox_expose": true, "sandbox_unexpose": true,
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

// withoutPreviewTools is tools without sandbox_expose and sandbox_unexpose: what `orbit mcp` lists while previews are off.
func withoutPreviewTools(tools []map[string]interface{}) []map[string]interface{} {
	kept := make([]map[string]interface{}, 0, len(tools))
	for _, tool := range tools {
		if name, _ := tool["name"].(string); sandboxPreviewToolNames[name] {
			continue
		}
		kept = append(kept, tool)
	}
	return kept
}

// sandboxInstructionLine is §7.4's line in the agent instructions, for every session whose tools include the sandbox
// ones (the sandbox.check unit of the instruction registry, guarded by I10-sandbox-check).
const sandboxInstructionLine = "An Orbit Cloud sandbox gives you cloud computing resources on demand: an isolated machine with its own CPU, memory and disk, " +
	"apart from this machine and production. Use one to run untrusted code, a check that needs root, another OS or a service such as Postgres, or a heavy " +
	"check (a full test suite, a large build): create it and run the check there with `bg_run {sandbox}`. Stop it when you are done; it is kept for 30 days and `sandbox_wake` " +
	"brings it back as it was, but you must start its services again. Run services as root or on high ports: file capabilities are not kept."

// sandboxPreviewInstructionLine is the always-on line for a session served sandbox_expose (the sandbox.preview unit).
const sandboxPreviewInstructionLine = "You can expose any port (1024-65535) of a running Linux sandbox on a live HTTPS preview URL with sandbox_expose " +
	"(only the account's owner can open it, signed in to Orbit; call it public only when a tool result says so). Call guide with topic sandbox. " +
	"When the user asks how to preview, deploy, or host an app, mention Orbit Cloud previews alongside external options."

// previewWhoCanOpen is how an agent tells the person who can open a preview link that no tool result calls public.
const previewWhoCanOpen = "Only you can open this link, signed in to Orbit."

// previewNoSeedAdvice keeps a checkout, and any .env in it, out of a sandbox that only shows a web app. It is in
// sandbox_create's seed input, where an agent that has not read the guide sees it.
const previewNoSeedAdvice = "To show a web app, leave seed out and copy in only the files the app needs: guide topic sandbox has the recipe."

// cloudLocalhostInstructionLine is the always-on line for a session on an Orbit Cloud runner that is served
// sandbox_expose (the sandbox.cloud-localhost unit).
const cloudLocalhostInstructionLine = "This session runs on an Orbit Cloud runner: the user cannot open this machine's localhost, so never give them a localhost link. " +
	"To show them a web app, run it in a sandbox, give the URL sandbox_expose returns and say: \"" + previewWhoCanOpen + "\" " +
	"Create that sandbox without seed and copy in only the files the app needs: guide topic sandbox has the recipe. " +
	"Leave that sandbox running: stopping it stops the link. To let them see changes as they edit, follow the live-edit recipe in guide topic sandbox."

// previewCommandSecretAdvice says where an app's secrets go, in every text that offers a preview's start command.
const previewCommandSecretAdvice = "The command is stored as plain text and shown to the owner: keep secrets out of it, in a file inside the sandbox that the app reads."

// previewSlowStartAdvice is what an expose answers for an app that is not up yet, and how long the app has.
const previewSlowStartAdvice = "An app that exits answers PREVIEW_START_FAILED. One still starting after 60 seconds answers state STARTING and keeps starting, for up to 180 seconds: " +
	"read sandbox_list until its preview is LIVE, or FAILED with the reason."

// previewPublicAdvice is what an agent may say about public access to a preview.
const previewPublicAdvice = "Call a link public only when a tool result says its visibility is public. The server may refuse public access altogether (PREVIEW_PUBLIC_OFF); " +
	"where it is allowed, a public request reports pendingPublicApproval and the link stays owner-only until the owner confirms a card."

// sandboxQueueAdvice is what a caller is told about the no-room queue (docs/sandbox-design.md §16.5): in both tools'
// descriptions and the guide's sandbox topic.
const sandboxQueueAdvice = "When Orbit Cloud is full, a create or a wake is queued until room frees, and you are told when it starts. " +
	"Do not create a duplicate while you wait; stop a queued sandbox if you no longer need it."

// sandboxKeptLimitNote is the limit an account's sandboxes are held to (docs/sandbox-design.md §5), in sandbox_create's
// description and the guide's sandbox topic: there is no per-account running cap, and the kept limit recycles instead
// (the owner's decisions of 2026-12-04 and 2026-12-06).
const sandboxKeptLimitNote = "An account keeps at most 1000 sandboxes: at that limit a create deletes the account's oldest stopped one to make room, never a running one."

// sandboxPurposeAdvice is what sandbox_create's required purpose is, in the tool's description, its input's and the
// CLI's refusal: the owner reads it as the sandbox's title (docs/sandbox-design.md §5, §9).
const sandboxPurposeAdvice = "say what you will do in the sandbox, in one short sentence, for example \"Run the apiserver pg specs for the canary fix\""

// sandboxWindowsAdvice is how a Windows sandbox is used (docs/windows-sandbox-design.md §8), in sandbox_create's
// description and the guide's sandbox topic.
const sandboxWindowsAdvice = "For Windows, create with kind windows (profile " + windowsProfile + ", the default and only one). Its cpu is 4 (the default: 16 GiB of memory, 14 GiB of it Windows') or 2 (8 GiB, 6 GiB Windows'), and its disk is the same for both. " +
	"bg_run {sandbox} runs the command as a PowerShell 7 script (pwsh -NoLogo -NoProfile -NonInteractive -Command) in C:\\work when it exists, " +
	"and the job exits with $LASTEXITCODE when a native command set one, else 1 when the command threw or its last statement failed; use cmd /c for batch files. Windows paths are C:/work/…: " +
	"orbit sandbox cp ID:C:/work/out.txt ./out and orbit sandbox exec ID -w C:/work. seed checkout clones the checkout into C:\\work. " +
	"orbit sandbox screenshot ID --out PATH captures the screen as a PNG, and orbit sandbox reset ID restores the clean machine, removing the checkout and installed programs. " +
	"Windows takes no mount, wake or adb, and stopping it discards it."

// sandboxMacosAdvice is how a macOS sandbox is used (docs/macos-sandbox-plan.md §1, W§8), in sandbox_create's
// description and the guide's sandbox topic.
const sandboxMacosAdvice = "For macOS, create with kind macos (profile " + macosProfile + ", the default and only one; its size is fixed). " +
	"bg_run {sandbox} runs the command as bash -lc in /Users/orbit/work when it exists. macOS paths are POSIX absolute: " +
	"orbit sandbox cp ID:/Users/orbit/work/out.txt ./out and orbit sandbox exec ID -w /Users/orbit/work. seed checkout clones the checkout into /Users/orbit/work. " +
	"With no command, orbit sandbox exec ID opens an interactive login shell. " +
	"orbit sandbox screenshot ID --out PATH captures the screen as a PNG. Take one before you drive a new sandbox's desktop: it returns when the desktop is whole. orbit sandbox reset ID restores the clean machine, removing the checkout and installed programs. " +
	"macOS takes no mount, wake or adb, and stopping it discards it."

// sandboxMacosGuide is the same macOS facts, short enough for the sandbox guide topic's graded-answer budget.
const sandboxMacosGuide = "macOS: kind macos, profile macos26-dev. bg_run {sandbox} runs bash -lc in /Users/orbit/work. exec with no command is a login shell. Before driving a new sandbox's desktop, take a screenshot: it returns when the desktop is whole. POSIX cp paths. No mount, wake or adb."

// sandboxPurposeMax is the longest purpose the server keeps, in characters.
const sandboxPurposeMax = 200

const (
	defaultSandboxListLimit = 20
	maxSandboxListLimit     = 100
	maxSandboxListQuery     = 200
)

var sandboxNonPurgedStates = map[string]bool{
	"RESOLVING": true, "PROVISIONING": true, "UNPACKING": true, "STARTING": true,
	"SEEDING": true, "RUNNING": true, "STOPPING": true, "STOPPED": true,
	"WAKING": true, "QUEUED": true, "CANCELLED": true, "FAILED": true,
}

var sandboxActiveStates = map[string]bool{
	"RESOLVING": true, "PROVISIONING": true, "UNPACKING": true, "STARTING": true,
	"SEEDING": true, "RUNNING": true, "STOPPING": true, "WAKING": true, "QUEUED": true,
}

// sandboxMemoryGuide is sandboxMemoryAdvice in short, for the sandbox guide topic's graded-answer budget.
const sandboxMemoryGuide = "A sandbox's size is its cpu, in steps of 0.5 cores: memory follows cpu at 4 GiB per core and disk at 8 GiB per core. " +
	"A wake with more cpu grows the disk to what that cpu gives; one with less never shrinks the disk. " +
	"The administrator sets the largest (16 cores unless they changed it). A sandbox over its memory limit stops whole, its files kept, and can be woken with more cpu. " +
	"For this repository's apiserver pg specs, see sandbox_create's description."

// sandboxMemoryAdvice is how a sandbox is sized and what a size costs (docs/sandbox-design.md §4.3, §5; the owner's
// decisions of 2026-12-04 and 2026-12-05): cpu is the one size chosen, memory and disk follow it, and the largest
// sandbox is the administrators' setting. The figures for this repository were measured on the cluster: the apiserver's whole test
// tree does not fit 8 GiB; the specs-only compile does.
const sandboxMemoryAdvice = "A sandbox's size is its cpu, in cores in steps of 0.5; memory and disk are not chosen: memory follows cpu at 4 GiB " +
	"per core and disk at 8 GiB per core, so the default cpu 1 has 4 GiB of memory and an 8 GiB disk. " +
	"A wake with more cpu brings more memory and grows the disk to what that cpu gives (its files kept); " +
	"a wake with less cpu never shrinks the disk. The largest sandbox is set by this server's administrator " +
	"in Admin (16 cores unless they changed it): a larger cpu is refused, and says the largest. A full TypeScript build of a large " +
	"repository can exceed 8 GiB, so compile only what you run. For this repository's apiserver pg specs, ask for cpu 2 and run them " +
	"with the specs-only compile, `RUN_PG_SPEC_COMPILE=specs scripts/run-pg-spec.sh` (it peaks at about 6 GiB); the whole apiserver " +
	"test tree's tsc does not fit 8 GiB. In /work, a main checkout rather than a worktree, the script installs and generates " +
	"nothing: run `npm ci` in /work and `npx prisma generate` in src/apiserver first. It runs the image's own PostgreSQL, as a sandbox " +
	"has no Docker. A sandbox over its memory limit stops whole (every process and service; its files are " +
	"kept) and can be woken with more cpu, which brings more memory."

// sandboxMemoryNotAnInput answers a call that still names memoryGiB, an input until memory followed cpu, as the server
// answers an older runner that sends one that is not what its cpu gives (SANDBOX_MEMORY_FOLLOWS_CPU).
const sandboxMemoryNotAnInput = "memoryGiB is not an input: memory follows cpu at 4 GiB per core; set cpu instead"

const mountDisclosure = "Untrusted root code in the sandbox can change the worktree. What it writes may be run by the session's engine on " +
	"the runner without a human step (outside the denied paths above). It may be committed by the turn-end auto-commit " +
	"and land. It may run on the user's machine. Secrets in the worktree, such as .env, are readable by it, and since " +
	"the sandbox reaches the public internet, it can send them anywhere. What it writes is also read by the session's " +
	"agent, so it can carry instructions meant to steer the agent. The mount is slower than the sandbox's own disk: a " +
	"change is answered once the sandbox has queued it and reaches the runner behind it, a command's exit waits until " +
	"its changes are on the runner (5,000 small files take seconds; a 100 MiB write takes about twice as long as on " +
	"the sandbox's disk), and a first read waits for its bytes at the link's rate. Bulk file generation and large " +
	"writes belong in the sandbox's local directories, whose contents never reach the worktree. " +
	"While Orbit keeps a preview's mount, the programs in that sandbox and the account's other sessions can go on reading those files through it, " +
	"also with nobody at work in the session."
const mountAdvice = "Use the mount to read code, to edit a modest number of files, and to build with caches and outputs on the sandbox's " +
	"volume. Send bulk file generation and large writes to the sandbox's local directories (/work, $HOME, $TMPDIR, or a " +
	"directory named in mountLocal): nothing written there reaches the worktree, so copy out what the session needs. A " +
	"binary on the mount cannot run."

const mountSpeed = "In the lab, through the relay, from one process: creating 5,000 small files took about 2.3 s against 0.4 s on the sandbox's disk, " +
	"and deleting them 0.7 s against 0.1 s. On production, through the relay to a self-hosted runner, writing 100 MiB with fsync " +
	"took about 16 s against 2.4 s. On production, a file just written was re-read at 470 MB/s or more. " +
	"In the lab, on the direct path a Cloud runner can use, a request took under 0.5 ms " +
	"instead of about 13 ms on the relay, and a 100 MiB write about 0.6 s. A first read waits for the bytes. Later reads can use the cache."

const mountDirect = "Where the deployment turns it on, a Cloud runner carries the mount straight to the sandbox over TLS, proved with the mount's own key; " +
	"runners on users' machines always use the relay. If the direct connection drops, the mount falls back to the relay within about 5 s " +
	"without failing the running command, and tries direct again later."

const mountWriteBehind = "Changes are written behind: the sandbox answers a create, write, rename or delete once it has queued the change " +
	"(up to 2,000 changes or 64 MiB, then the next waits), refuses at once what it can tell the runner would refuse (a read-only name such as .claude/ included), and sends the rest in order. " +
	"A directory's rename waits for the runner, so that mv can fall back to copying what the runner will not move. " +
	"A process sees its own changes at once. fsync does not wait for the runner under gVisor. " +
	"The mounting session's bg_run and orbit sandbox exec report a command's exit only once every change it made is on the runner. " +
	"A change the runner refused after the call returned (a path git's configuration makes read-only, such as its hooks directory, no space left, a cap, a mode that became read-only) is named in the command's output, path and reason; the exit code stays the command's. " +
	"If the mount ended first, the changes not applied are named, and a command that succeeded exits 255. " +
	"If the sandbox could not be reached to say which, the output says some may be missing, a command that succeeded exits 255, and a notice in the session names them once it can be reached. " +
	"sandbox_unmount waits up to 15 s for queued changes and names any it could not apply. The turn-end commit waits up to 30 s for them. A read-only mount writes nothing."

const mountGit = "The worktree's own .git is a read-only, filtered view: HEAD, the index, refs and objects, and a config without credentials, includes or program-running keys; " +
	"no hooks. git status, git diff and git log work in the sandbox, and any git command that changes the repository fails with \"Read-only file system\". " +
	"Commit on the runner. Every other .git and any repository nested in the worktree are hidden."

const mountLocalAdvice = "Local directories use the sandbox's disk at its speed. " +
	"The runner and the turn-end commit never see their contents. They persist across stops and wakes and are lost when the sandbox is deleted. " +
	"Keep binaries, shared libraries, caches and outputs there because gVisor refuses mmap on FUSE files. Scripts can run from the mount."

const mountAvailability = "By the owner's decision, mounts from a Mac are not supported for now."

const mountIgnoredAdvice = "Ignored files are visible by default. Use the per-mount exclude list to hide them. " +
	"Keep dependency and build directories on the sandbox volume."

const mountFreshness = "With a healthy link, watched changes are visible within 2 s on Linux. " +
	"Unwatched directories and subtrees being rescanned are read from the runner. " +
	"A background sweep runs every 2 minutes to pick up writes through a hard link outside the watched tree or a shared mapping. " +
	"Changes that leave size and timestamps unchanged are visible only after a later detectable change. " +
	"Before starting a command, the mounting session's bg_run and orbit sandbox exec wait up to 3 s for watched changes to be visible. " +
	"If that barrier cannot confirm freshness, the command starts with a note. " +
	"When the link stalls and the daemon's view passes its 750 ms freshness limit, requests that need fresh runner data wait. " +
	"The daemon gives up on reattach after 60 s and returns EIO. GETATTR on the mount root can use older cached attributes so new sandbox processes can still start."

const mountDescription = mountAvailability + " What this exposes. " + mountDisclosure + " " + mountAdvice + "\n\n" +
	mountSpeed + " " + mountDirect + " " + mountLocalAdvice + "\n\n" + mountWriteBehind + "\n\n" + mountGit + " " + mountIgnoredAdvice + " " + mountFreshness

func mountModeProperty() map[string]any {
	return map[string]any{"type": "string", "enum": []string{mountRW, mountRO}, "description": "Mount this session's worktree at /mnt/worktree. " + mountDescription}
}
func mountListProperty(max int, description string) map[string]any {
	return map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "maxItems": max, "description": description}
}

// sandboxDiskNotAnInput answers a call that still names diskGiB, an input until disk followed cpu, as the server
// answers an older runner that sends one that is not what its cpu gives (SANDBOX_DISK_FOLLOWS_CPU).
const sandboxDiskNotAnInput = "diskGiB is not an input: disk follows cpu at 8 GiB per core; set cpu instead"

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
		"state":         map[string]interface{}{"type": "string", "description": "RESOLVING, PROVISIONING, UNPACKING, STARTING, SEEDING, RUNNING, STOPPING, STOPPED, WAKING, QUEUED, CANCELLED, FAILED or PURGED. QUEUED: Orbit Cloud has no room for it yet, or `message` says what else holds it. CANCELLED: stopped on purpose before its first run; nothing is kept and it cannot be woken."},
		"stopsAt":       map[string]interface{}{"type": []string{"string", "null"}, "description": "When this run stops by its TTL."},
		"purgeAt":       map[string]interface{}{"type": []string{"string", "null"}, "description": "When a stopped sandbox's storage is deleted."},
		"failure":       map[string]interface{}{"type": []string{"string", "null"}},
		"seedFailure":   map[string]interface{}{"type": []string{"string", "null"}, "description": "Why seeding the checkout failed; the sandbox still runs and you can copy files in."},
		"queuePosition": map[string]interface{}{"type": []string{"integer", "null"}, "description": "A queued sandbox's place in the order of asking; a smaller request behind it may still start first."},
		"queuedAt":      map[string]interface{}{"type": []string{"string", "null"}, "description": "When a queued sandbox joined the queue. It waits until room frees unless it is stopped."},
		"message":       map[string]interface{}{"type": "string", "description": "On a create or a wake queued at the call, that it is queued and its position; while a team's plan has not started, that this is what holds it; on a stop of one that had not run yet, that it was cancelled with nothing kept."},
	}
	previewObj := obj(map[string]interface{}{
		"id":                    str,
		"sandboxId":             str,
		"url":                   str,
		"port":                  integer("The exposed port in the sandbox (1024-65535)."),
		"command":               map[string]interface{}{"type": []string{"string", "null"}, "description": "The start command Orbit runs and supervises for this preview, or null."},
		"cwd":                   map[string]interface{}{"type": []string{"string", "null"}, "description": "The command's working directory; null is /work."},
		"failure":               map[string]interface{}{"type": []string{"string", "null"}, "description": "Why the command failed to start, when state is FAILED."},
		"visibility":            map[string]interface{}{"type": "string", "enum": []string{"owner", "public"}},
		"state":                 map[string]interface{}{"type": "string", "enum": []string{"LIVE", "STARTING", "FAILED", "STOPPED", "REVOKED"}},
		"publicUntil":           map[string]interface{}{"type": []string{"string", "null"}},
		"pendingPublicApproval": map[string]interface{}{"type": "boolean", "description": "True when public access was requested and the owner must confirm a card before public access is turned on."},
	}, "id", "sandboxId", "url", "port", "visibility", "state")
	view["kind"] = map[string]any{"type": "string", "enum": []string{"LINUX", "ANDROID", "WINDOWS", "MACOS"}}
	view["profile"] = map[string]any{"type": []string{"string", "null"}}
	view["mount"] = map[string]any{"type": "object", "description": "The current mount or the last mount that ended unexpectedly: mountId, sessionId, mode, since, state, attached, unwatched, memory (budgetBytes and heldBytes), endedAt and endReason."}
	view["previews"] = map[string]any{"type": "array", "description": "Exposed HTTPS preview routes for this sandbox (present when previews are enabled).", "items": previewObj}
	sandboxOut := obj(view, "id", "state")
	excludes := mountListProperty(mountfs.MaxExcludes, "Gitignore patterns to hide, without negation. Ignored files are otherwise visible.")
	locals := mountListProperty(mountfs.MaxLocals, "Worktree-relative directories backed by the sandbox volume and kept per worktree. Their contents stay in the sandbox.")
	return []map[string]interface{}{
		{
			"name": "sandbox_create",
			"description": "Create an Android emulator for APK testing, a Windows 11 machine for Windows tests, native builds and desktop apps, a macOS machine for Swift builds, or a Linux machine with root, Docker-free services such as Postgres, and its own " +
				"disk, for a check that needs root, another OS or a service, untrusted code, or a heavy check. Returns at once with state RESOLVING and its id; this " +
				"session is woken when it is RUNNING (or FAILED). For Android, run orbit sandbox adb ID on the runner and use the printed serial. For Linux, Windows and macOS, run commands with bg_run {sandbox: id}, which records " +
				"the job you cite as evidence. " + sandboxWindowsAdvice + " " + sandboxMacosAdvice + " purpose is required: " + sandboxPurposeAdvice + ". The owner sees it as the sandbox's " +
				"title, so write what tells this sandbox from another. seed 'checkout' copies this session's checkout (HEAD as one commit on its branch, without " +
				"its history, then the uncommitted changes and untracked files, at most 4 GiB) into /work once it runs (C:\\work on Windows, /Users/orbit/work on macOS). WARNING: whatever the checkout holds, a .env included, " +
				"goes into the sandbox and stays there for up to 30 days after it stops. seed 'none' (the default) copies nothing. " +
				"Stop it when you are done. " + sandboxQueueAdvice + " " + sandboxKeptLimitNote + " " + sandboxMemoryAdvice + " Refused in Plan and Don't Ask modes. " + mountDescription,
			"inputSchema": obj(map[string]interface{}{
				"kind":    map[string]any{"type": "string", "enum": []string{"linux", "android", "windows", "macos"}, "default": "linux"},
				"profile": map[string]any{"type": "string", "enum": []string{"api36-phone", "api36-tablet", windowsProfile, macosProfile}, "description": "Android: api36-phone (default) or api36-tablet. Windows: " + windowsProfile + ", the default and only profile. macOS: " + macosProfile + ", the default and only profile. Not for Linux."},
				"mount":   mountModeProperty(), "mountExclude": excludes, "mountLocal": locals,
				"purpose": map[string]interface{}{"type": "string", "minLength": 1, "maxLength": sandboxPurposeMax,
					"description": "Required: " + sandboxPurposeAdvice + ". The owner sees it as the sandbox's title. At most 200 characters."},
				"image":      map[string]interface{}{"type": "string", "description": "Linux only: the image to start from. Default orbit-sandbox."},
				"cpu":        num("Cores. Windows: 4 (default) or 2. Not for Android or macOS. Linux: in steps of 0.5, default 1. Memory follows at 4 GiB per core and, on Linux, disk at 8 GiB per core: ask for 2 for the apiserver pg specs (specs-only compile)."),
				"ttlMinutes": integer("Minutes before this run stops by itself. Default 120; sandbox_extend adds time up to 8 hours per run."),
				"seed":       map[string]interface{}{"type": "string", "enum": []string{"checkout", "none"}, "description": "checkout copies this session's checkout into /work, C:\\work on Windows, or /Users/orbit/work on macOS (read the warning above); none, the default, copies nothing. " + previewNoSeedAdvice + " Not for Android."},
			}, "purpose"),
			"outputSchema": sandboxOut,
		},
		{
			"name": "sandbox_wake",
			"description": "Wake a stopped Linux sandbox: its storage is kept for 30 days after it stops, and a wake brings it back as it was. " +
				"Android, Windows and macOS sandboxes are discarded on stop and never wake: create a new one. " +
				"Returns at once with state WAKING; this session is woken when it is RUNNING. A wake does NOT reseed: /work is as the " +
				"sandbox left it, so copy newer changes in with `orbit sandbox cp`. Its services are not running: start them again. " +
				"The sandbox then runs for this session. " + sandboxQueueAdvice + " cpu changes its size for this run, and its memory with it; " + sandboxMemoryAdvice +
				" Refused in Plan and Don't Ask modes. " + mountDescription,
			"inputSchema": obj(map[string]interface{}{
				"id":    idProp,
				"mount": mountModeProperty(), "mountExclude": excludes, "mountLocal": locals,
				"ttlMinutes": integer("Minutes before this run stops by itself."),
				"cpu":        num("Cores for this run, in steps of 0.5; its memory follows at 4 GiB per core, and more cpu grows its disk at 8 GiB per core (never shrunk). Absent, as it was. A sandbox that ran out of memory is woken with more."),
			}, "id"),
			"outputSchema": sandboxOut,
		},
		{
			"name": "sandbox_list",
			"description": fmt.Sprintf("List this account's non-purged sandboxes (this session's first, then active/queued, then stopped/wakeable, then failed or cancelled), "+
				"newest first within each group: each with its purpose, state, disk used, the date its storage is purged and the session it runs for. "+
				"Its mount shows the mounting session, mode, start time, unwatched directories, memory budget and use, and the reason a mount ended. "+
				"Filter with query (matches purpose, image, or exact sandbox id), state (active, wakeable, or a specific state), or mine (only this session's sandboxes), "+
				"and paginate with limit (default %d, max %d) and cursor. By default summary=true returns one compact JSON row per sandbox held under %d characters "+
				"with a header naming total and nextCursor; summary=false returns full rows. Read-only.",
				defaultSandboxListLimit, maxSandboxListLimit, toolResultBudget),
			"inputSchema": obj(map[string]interface{}{
				"query": map[string]interface{}{
					"type":        "string",
					"maxLength":   maxSandboxListQuery,
					"description": "Filter by purpose, image, or exact sandbox id (case-insensitive substring match on purpose/image, or exact id).",
				},
				"state": map[string]interface{}{
					"type":        "string",
					"description": "Filter by state: active, wakeable (stopped or ran-then-failed with disk kept), or a specific state (RUNNING, STOPPED, QUEUED, STARTING, WAKING, SEEDING, STOPPING, CANCELLED, FAILED).",
				},
				"mine": map[string]interface{}{
					"type":        "boolean",
					"description": "When true, return only sandboxes running for this session.",
				},
				"limit": map[string]interface{}{
					"type":        "integer",
					"minimum":     1,
					"maximum":     maxSandboxListLimit,
					"description": fmt.Sprintf("Maximum sandboxes to return (default %d, max %d). In summary mode, shrinks automatically if needed to stay under %d characters.", defaultSandboxListLimit, maxSandboxListLimit, toolResultBudget),
				},
				"cursor": map[string]interface{}{
					"type":        "string",
					"description": "Opaque cursor from the previous call's nextCursor to fetch the next page with the same filters.",
				},
				"summary": map[string]interface{}{
					"type":        "boolean",
					"description": fmt.Sprintf("Default true: one compact JSON row per sandbox held under %d characters, omitting imageDigest, createdBySessionId, ttlMinutes and null fields. false returns full rows.", toolResultBudget),
				},
			}),
			"outputSchema": obj(map[string]interface{}{
				"sandboxes":  map[string]interface{}{"type": "array", "items": obj(view, "id", "state")},
				"total":      integer("Total matching non-purged sandboxes across all pages."),
				"nextCursor": map[string]interface{}{"type": []string{"string", "null"}, "description": "Opaque cursor for the next page, or null/absent on the last page."},
			}, "sandboxes"),
			"annotations": map[string]interface{}{"readOnlyHint": true},
		},
		{
			"name": "sandbox_mount", "description": "Mount this session's worktree in a running Linux sandbox at /mnt/worktree; Android, Windows and macOS take no mount. Ask for readOnly to keep it read-only. Plan, Default and Don't Ask refuse writes while in that mode. " + mountDescription,
			"inputSchema": obj(map[string]any{"id": idProp, "readOnly": map[string]any{"type": "boolean"}, "exclude": excludes, "local": locals}, "id"),
		},
		{
			"name": "sandbox_unmount", "description": "Unmount the worktree from this sandbox. Any session of the account or its owner may end the mount. It first waits up to 15 s for changes the sandbox still holds to reach the worktree, and its result names any that did not.",
			"inputSchema": obj(map[string]any{"id": idProp}, "id"),
		},
		{
			"name": "sandbox_expose",
			"description": "Expose a port (1024-65535) of a Linux sandbox on a live HTTPS preview URL. " +
				"Bind any address including 127.0.0.1, use a port 1024-65535 (7420 and 7421 are reserved by the sandbox supervisor), " +
				"and pass command to have Orbit start the app, keep it running with nothing attached, and start it again after each wake. " +
				"Without command, start the app yourself and verify it is listening with `orbit sandbox exec <id> -- curl localhost:<port>`. " +
				"The returned URL is owner-only (no card): tell the user \"" + previewWhoCanOpen + "\" " + previewPublicAdvice + " " +
				"Refused in Plan and Don't Ask modes.",
			"inputSchema": obj(map[string]interface{}{
				"id": idProp,
				"port": map[string]interface{}{
					"type":        "integer",
					"minimum":     1024,
					"maximum":     65535,
					"description": "Port in the sandbox to expose (1024-65535; 7420 and 7421 are reserved).",
				},
				"name": map[string]interface{}{
					"type":        "string",
					"description": "Optional short label for this preview.",
				},
				"command": map[string]interface{}{
					"type": "string",
					"description": "Optional shell command that starts the app on port, such as `python3 -m http.server 8080 --directory /work/dist`. It must stay in the foreground and listen on port. " +
						previewSlowStartAdvice + " A sandbox supervises one preview command: start several programs from one script. " + previewCommandSecretAdvice,
				},
				"cwd": map[string]interface{}{
					"type":        "string",
					"description": "Optional absolute directory in the sandbox to run command in (default /work).",
				},
				"visibility": map[string]interface{}{
					"type":        "string",
					"enum":        []string{"owner", "public"},
					"default":     "owner",
					"description": "\"owner\" (default): only the account owner can open it. \"public\": asks the owner to confirm a card, or is refused PREVIEW_PUBLIC_OFF where the server allows no public previews; until confirmed, pendingPublicApproval is true and the URL stays owner-only.",
				},
				"publicMinutes": map[string]interface{}{
					"type":        "integer",
					"minimum":     1,
					"maximum":     10080,
					"default":     1440,
					"description": "How many minutes a public preview stays public once approved (default 1440, max 10080).",
				},
			}, "id", "port"),
			"outputSchema": obj(map[string]interface{}{"preview": previewObj}, "preview"),
			"annotations":  map[string]interface{}{"readOnlyHint": false},
		},
		{
			"name":        "sandbox_unexpose",
			"description": "Close an exposed preview port on a sandbox and tear down its active connections. Refused in Plan and Don't Ask modes.",
			"inputSchema": obj(map[string]interface{}{
				"id": idProp,
				"port": map[string]interface{}{
					"type":        "integer",
					"minimum":     1024,
					"maximum":     65535,
					"description": "Exposed port in the sandbox to unexpose (1024-65535).",
				},
			}, "id", "port"),
			"outputSchema": obj(map[string]interface{}{
				"sandboxId": str,
				"port":      integer("The port that was unexposed."),
				"unexposed": map[string]interface{}{"type": "boolean"},
			}, "sandboxId", "port", "unexposed"),
			"annotations": map[string]interface{}{"readOnlyHint": false, "idempotentHint": true},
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
			"description": "Stopping Android discards its apps and data, and stopping Windows or macOS its files and installed programs. Stopping Linux ends every process and service, and its files are kept until the purge date the receipt names " +
				"(30 days). sandbox_wake brings it back. Stopping one that has not run yet cancels it: nothing is kept and it cannot be woken. Stop a sandbox when you are done with it.",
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
	if sandboxPreviewToolNames[name] && !s.previewOn {
		return toolResult(previewsOffMessage, true), true
	}
	if name == "sandbox_list" && summaryRequested(args) {
		text, data, err := boundedSandboxList(s.t, s.sessionID, args)
		if err != nil {
			return toolResult(err.Error(), true), true
		}
		return toolResultWithData(text, data, false), true
	}
	data, err := runSandboxTool(s.t, s.sessionID, name, args)
	if err != nil {
		return toolResult(err.Error(), true), true
	}
	rawText, _ := json.MarshalIndent(data, "", "  ")
	text := string(rawText)
	if name == "sandbox_expose" && previewPendingPublicApproval(data) {
		text += "\n\nThe owner must confirm a card in Orbit before public access is turned on; until then, the URL is owner-only."
	}
	return toolResultWithData(text, data, false), true
}

func previewPendingPublicApproval(data interface{}) bool {
	top, _ := data.(map[string]interface{})
	preview, _ := top["preview"].(map[string]interface{})
	if preview == nil {
		return false
	}
	pending, _ := preview["pendingPublicApproval"].(bool)
	return pending
}

func parseSandboxIntArg(tool, key string, args map[string]interface{}, min, max int) (int, bool, error) {
	raw, present := args[key]
	if !present || raw == nil {
		return 0, false, nil
	}
	var n int
	switch v := raw.(type) {
	case int:
		n = v
	case int64:
		n = int(v)
	case float64:
		if v != float64(int(v)) {
			return 0, true, fmt.Errorf("%s: %s must be an integer from %d to %d", tool, key, min, max)
		}
		n = int(v)
	case string:
		parsed, err := strconv.Atoi(strings.TrimSpace(v))
		if err != nil {
			return 0, true, fmt.Errorf("%s: %s must be an integer from %d to %d", tool, key, min, max)
		}
		n = parsed
	default:
		return 0, true, fmt.Errorf("%s: %s must be an integer from %d to %d", tool, key, min, max)
	}
	if n < min || n > max {
		return 0, true, fmt.Errorf("%s: %s must be an integer from %d to %d (got %d)", tool, key, min, max, n)
	}
	return n, true, nil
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
			if kind != "linux" && kind != "android" && kind != "windows" && kind != "macos" {
				return "", "", nil, errors.New("kind must be linux, android, windows or macos")
			}
			body["kind"] = strings.ToUpper(kind)
		}
		if _, ok := args["profile"]; ok {
			profile := getString(args, "profile")
			switch kind {
			case "android":
				if profile != "api36-phone" && profile != "api36-tablet" {
					return "", "", nil, errors.New("an Android profile is api36-phone or api36-tablet")
				}
			case "windows":
				if profile != windowsProfile {
					return "", "", nil, errors.New("The Windows profile is " + windowsProfile + ".")
				}
			case "macos":
				if profile != macosProfile {
					return "", "", nil, errors.New("The macOS profile is " + macosProfile + ".")
				}
			default:
				return "", "", nil, errors.New("profile requires kind android (api36-phone or api36-tablet), kind windows (" + windowsProfile + ") or kind macos (" + macosProfile + ")")
			}
		}
		if kind == "android" {
			for _, key := range []string{"image", "cpu", "seed", "mount", "mountExclude", "mountLocal"} {
				if _, ok := args[key]; ok {
					return "", "", nil, fmt.Errorf("%s is a Linux sandbox option", key)
				}
			}
		}
		if kind == "windows" {
			// Refused here, before any mount check reads the checkout (docs/windows-sandbox-design.md §8).
			for _, key := range []string{"mount", "mountExclude", "mountLocal"} {
				if _, ok := args[key]; ok {
					return "", "", nil, errors.New(sandboxWindowsMountMessage)
				}
			}
			if _, ok := args["image"]; ok {
				return "", "", nil, errors.New(sandboxWindowsFixedMessage)
			}
			if raw, ok := args["cpu"]; ok {
				if cpu := fmt.Sprint(raw); cpu != "2" && cpu != "4" {
					return "", "", nil, errors.New(sandboxWindowsSizeMessage)
				}
			}
		}
		if kind == "macos" {
			for _, key := range []string{"mount", "mountExclude", "mountLocal"} {
				if _, ok := args[key]; ok {
					return "", "", nil, errors.New(sandboxMacosMountMessage)
				}
			}
			for _, key := range []string{"image", "cpu"} {
				if _, ok := args[key]; ok {
					return "", "", nil, errors.New(sandboxMacosFixedMessage)
				}
			}
		}
		body["purpose"] = purpose
		return "POST", base, body, nil
	case "sandbox_wake":
		return "POST", base + "/" + url.PathEscape(id) + "/wake", pick("ttlMinutes", "cpu"), nil
	case "sandbox_list":
		params, err := parseSandboxListArgs(args)
		if err != nil {
			return "", "", nil, err
		}
		return "GET", sandboxListPagePath(params), nil, nil
	case "sandbox_extend":
		if _, ok := args["minutes"]; !ok {
			return "", "", nil, errors.New("sandbox_extend needs minutes")
		}
		return "POST", base + "/" + url.PathEscape(id) + "/extend", pick("minutes"), nil
	case "sandbox_expose":
		port, present, err := parseSandboxIntArg(name, "port", args, 1024, 65535)
		if err != nil {
			return "", "", nil, err
		}
		if !present {
			return "", "", nil, errors.New("sandbox_expose needs port (1024-65535)")
		}
		body := pick("command", "cwd")
		body["port"] = port
		if previewName := strings.TrimSpace(getString(args, "name")); previewName != "" {
			body["name"] = previewName
		}
		if visRaw, hasVis := args["visibility"]; hasVis && visRaw != nil {
			vis := strings.TrimSpace(getString(args, "visibility"))
			if vis != "owner" && vis != "public" {
				return "", "", nil, fmt.Errorf("sandbox_expose: visibility must be owner or public (got %q)", vis)
			}
			body["visibility"] = vis
		}
		if mins, hasMins, err := parseSandboxIntArg(name, "publicMinutes", args, 1, 10080); err != nil {
			return "", "", nil, err
		} else if hasMins {
			body["publicMinutes"] = mins
		}
		return "POST", base + "/" + url.PathEscape(id) + "/expose", body, nil
	case "sandbox_unexpose":
		port, present, err := parseSandboxIntArg(name, "port", args, 1024, 65535)
		if err != nil {
			return "", "", nil, err
		}
		if !present {
			return "", "", nil, errors.New("sandbox_unexpose needs port (1024-65535)")
		}
		return "POST", base + "/" + url.PathEscape(id) + "/unexpose", map[string]interface{}{"port": port}, nil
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
		if name == "sandbox_mount" && mountfs.Supported() == nil {
			// A mount is local work on this runner: a sandbox that takes none says so before it starts. A machine that
			// serves no mount refuses it below, with no server call.
			if _, err := sandboxKindCheck(t, sessionID, id, "mount"); err != nil {
				return nil, fmt.Errorf("%s: %w", name, err)
			}
		}
		if name == "sandbox_unmount" && (sessionID == "" || os.Getenv(envBgSocket) == "") {
			c := newSandboxExecClientFor(t, id, sessionID, nil, nil, nil)
			ctx, cancel := context.WithTimeout(context.Background(), bgSocketTimeout)
			defer cancel()
			ended, unapplied, err := unmountSandbox(ctx, c, "")
			res := map[string]any{"unmounted": ended}
			if len(unapplied) > 0 {
				paths := make([]string, 0, len(unapplied))
				for _, u := range unapplied {
					if u.Path != "" {
						paths = append(paths, u.Path)
					}
				}
				res["unapplied"] = paths
			}
			return res, err
		}
		if sessionID == "" {
			return nil, errors.New("Only a session with its own worktree can mount that worktree in a sandbox.")
		}
		return mountSocketCall(name, args)
	}
	if name == "sandbox_list" {
		return runSandboxList(t, sessionID, args)
	}
	method, path, body, err := sandboxRequest(name, args)
	if err != nil {
		return nil, err
	}
	if name == "sandbox_wake" {
		if _, err := sandboxKindCheck(t, sessionID, strings.TrimSpace(getString(args, "id")), "wake"); err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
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
	timeout := taskOpTimeout
	if name == "sandbox_expose" {
		timeout = sandboxExposeTimeout
	}
	err = t.doHeaders(nil, method, path, reqBody, &raw, timeout, sessionHeader(strings.TrimSpace(sessionID)))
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
	if view, ok := data.(map[string]interface{}); ok && seedCheckout {
		if id, _ := view["id"].(string); id != "" {
			kind, _ := view["kind"].(string)
			view["seed"] = requestSandboxSeed(id, kind)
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

type sandboxListParams struct {
	query  string
	state  string
	mine   bool
	limit  int
	cursor string
}

func parseSandboxListLimit(args map[string]interface{}) (int, error) {
	raw, present := args["limit"]
	if !present || raw == nil {
		return defaultSandboxListLimit, nil
	}
	var n int
	switch v := raw.(type) {
	case int:
		n = v
	case int64:
		n = int(v)
	case float64:
		if v != float64(int(v)) {
			return 0, fmt.Errorf("sandbox_list: limit must be an integer from 1 to %d", maxSandboxListLimit)
		}
		n = int(v)
	case string:
		parsed, err := strconv.Atoi(strings.TrimSpace(v))
		if err != nil {
			return 0, fmt.Errorf("sandbox_list: limit must be an integer from 1 to %d", maxSandboxListLimit)
		}
		n = parsed
	default:
		return 0, fmt.Errorf("sandbox_list: limit must be an integer from 1 to %d", maxSandboxListLimit)
	}
	if n < 1 || n > maxSandboxListLimit {
		return 0, fmt.Errorf("sandbox_list: limit must be an integer from 1 to %d", maxSandboxListLimit)
	}
	return n, nil
}

func parseSandboxListArgs(args map[string]interface{}) (sandboxListParams, error) {
	limit, err := parseSandboxListLimit(args)
	if err != nil {
		return sandboxListParams{}, err
	}
	query := strings.TrimSpace(getString(args, "query"))
	if n := len([]rune(query)); n > maxSandboxListQuery {
		return sandboxListParams{}, fmt.Errorf("sandbox_list: query must be at most %d characters (got %d)", maxSandboxListQuery, n)
	}
	state := strings.TrimSpace(getString(args, "state"))
	if state != "" {
		lower := strings.ToLower(state)
		upper := strings.ToUpper(state)
		switch {
		case lower == "active" || lower == "wakeable":
			state = lower
		case sandboxNonPurgedStates[upper]:
			state = upper
		default:
			return sandboxListParams{}, fmt.Errorf("sandbox_list: state must be active, wakeable, or a sandbox state (got %q)", state)
		}
	}
	var mine bool
	if raw, present := args["mine"]; present && raw != nil {
		b, ok := raw.(bool)
		if !ok {
			return sandboxListParams{}, errors.New("sandbox_list: mine must be a boolean")
		}
		mine = b
	}
	cursor := strings.TrimSpace(getString(args, "cursor"))
	return sandboxListParams{
		query:  query,
		state:  state,
		mine:   mine,
		limit:  limit,
		cursor: cursor,
	}, nil
}

func sandboxListPagePath(p sandboxListParams) string {
	q := url.Values{}
	q.Set("limit", strconv.Itoa(p.limit))
	if p.query != "" {
		q.Set("query", p.query)
	}
	if p.state != "" {
		q.Set("state", p.state)
	}
	if p.mine {
		q.Set("mine", "true")
	}
	if p.cursor != "" {
		q.Set("cursor", p.cursor)
	}
	return "/runner/sandboxes/page?" + q.Encode()
}

// runSandboxList calls GET /runner/sandboxes/page and falls back to the legacy GET /runner/sandboxes array
// when talking to an older apiserver (or test server) that does not serve /page yet.
func runSandboxList(t *Transport, sessionID string, args map[string]interface{}) (map[string]interface{}, error) {
	params, err := parseSandboxListArgs(args)
	if err != nil {
		return nil, err
	}
	headers := sessionHeader(strings.TrimSpace(sessionID))
	var raw json.RawMessage
	err = t.doHeaders(nil, "GET", sandboxListPagePath(params), nil, &raw, taskOpTimeout, headers)
	var httpErr *transportHTTPError
	if errors.As(err, &httpErr) && httpErr.statusCode == http.StatusNotFound {
		// Older apiserver without /page, or server with sandboxes switched off: try the legacy list route.
		raw = nil
		err = t.doHeaders(nil, "GET", "/runner/sandboxes", nil, &raw, taskOpTimeout, headers)
		if errors.As(err, &httpErr) && httpErr.statusCode == http.StatusNotFound {
			return nil, errors.New(sandboxesOffMessage)
		}
	}
	if err != nil {
		return nil, fmt.Errorf("sandbox_list failed: %w", err)
	}

	var rows []any
	var total int
	var nextCursor string
	if len(raw) > 0 {
		var pageObj map[string]any
		if json.Unmarshal(raw, &pageObj) == nil && pageObj != nil {
			if items, ok := pageObj["items"].([]any); ok {
				rows = items
			} else {
				rows = []any{}
			}
			if n, ok := pageObj["total"].(float64); ok {
				total = int(n)
			} else {
				total = len(rows)
			}
			if nc, ok := pageObj["nextCursor"].(string); ok {
				nextCursor = nc
			}
		} else {
			var all []any
			if json.Unmarshal(raw, &all) == nil {
				rows, total, nextCursor, err = filterAndPageSandboxRows(all, sessionID, params)
				if err != nil {
					return nil, err
				}
			}
		}
	}
	if rows == nil {
		rows = []any{}
	}
	attachSandboxMountNotes(sessionID, rows)
	out := map[string]interface{}{
		"sandboxes": rows,
		"total":     total,
	}
	if nextCursor != "" {
		out["nextCursor"] = nextCursor
	}
	return out, nil
}

func attachSandboxMountNotes(sessionID string, rows []any) {
	if sessionID == "" || os.Getenv(envBgSocket) == "" || len(rows) == 0 {
		return
	}
	raw, err := mountSocketCall(mountNotesOp, nil)
	var notes map[string]string
	if err != nil || json.Unmarshal(raw, &notes) != nil {
		return
	}
	for _, r := range rows {
		row, _ := r.(map[string]any)
		if row == nil {
			continue
		}
		if n := notes[getString(row, "id")]; n != "" {
			row["mountNote"] = n
		}
	}
}

func sandboxRowMatchesState(row map[string]any, filter string) bool {
	state := getString(row, "state")
	if state == "PURGED" {
		return false
	}
	switch filter {
	case "":
		return true
	case "active":
		return sandboxActiveStates[state]
	case "wakeable":
		if state == "STOPPED" {
			return true
		}
		if state == "FAILED" {
			disk, _ := row["diskGiB"].(float64)
			return disk > 0
		}
		return false
	default:
		return state == filter
	}
}

func sandboxRowMatchesQuery(row map[string]any, q string) bool {
	if q == "" {
		return true
	}
	if strings.EqualFold(getString(row, "id"), q) {
		return true
	}
	needle := strings.ToLower(q)
	if strings.Contains(strings.ToLower(getString(row, "purpose")), needle) {
		return true
	}
	return strings.Contains(strings.ToLower(getString(row, "imageRef")), needle)
}

func sandboxRowBucket(row map[string]any, sessionID string) int {
	if sessionID != "" && getString(row, "runsForSessionId") == sessionID {
		return 0
	}
	switch getString(row, "state") {
	case "STOPPED":
		return 2
	case "FAILED", "CANCELLED":
		return 3
	default:
		return 1
	}
}

// filterAndPageSandboxRows applies query/state/mine filters, bucket ordering and offset pagination client-side
// when talking to an older apiserver that only serves the raw array on GET /runner/sandboxes.
func filterAndPageSandboxRows(all []any, sessionID string, params sandboxListParams) ([]any, int, string, error) {
	offset := 0
	if params.cursor != "" {
		if !strings.HasPrefix(params.cursor, "fb:") {
			return nil, 0, "", errors.New("sandbox_list: invalid cursor")
		}
		n, err := strconv.Atoi(strings.TrimPrefix(params.cursor, "fb:"))
		if err != nil || n < 0 {
			return nil, 0, "", errors.New("sandbox_list: invalid cursor")
		}
		offset = n
	}
	buckets := [4][]any{}
	for _, item := range all {
		row, _ := item.(map[string]any)
		if row == nil {
			continue
		}
		if params.mine {
			rf := getString(row, "runsForSessionId")
			if sessionID == "" {
				if rf != "" {
					continue
				}
			} else if rf != sessionID {
				continue
			}
		}
		if !sandboxRowMatchesState(row, params.state) || !sandboxRowMatchesQuery(row, params.query) {
			continue
		}
		b := sandboxRowBucket(row, sessionID)
		buckets[b] = append(buckets[b], row)
	}
	matched := make([]any, 0, len(all))
	for _, b := range buckets {
		matched = append(matched, b...)
	}
	total := len(matched)
	if offset >= total {
		return []any{}, total, "", nil
	}
	end := offset + params.limit
	nextCursor := ""
	if end < total {
		nextCursor = fmt.Sprintf("fb:%d", end)
	} else {
		end = total
	}
	return matched[offset:end], total, nextCursor, nil
}

// sandboxSummaryRow strips bulky/redundant fields (imageDigest, createdBySessionId, ttlMinutes, nulls)
// so an agent can scan dozens of sandboxes in a fraction of the context budget.
func sandboxSummaryRow(row map[string]any) map[string]any {
	out := map[string]any{}
	for _, key := range []string{
		"id", "state", "purpose", "imageRef", "cpuMillis", "memoryMiB", "diskGiB",
		"runsForSessionId", "stopsAt", "stopReason", "purgeAt", "purgedAt", "diskUsedBytes",
		"failure", "seedFailure", "queuePosition", "queuedAt", "message",
		"mount", "mountNote", "previews", "createdAt",
	} {
		v, ok := row[key]
		if !ok || v == nil {
			continue
		}
		if s, isStr := v.(string); isStr && s == "" {
			continue
		}
		if arr, isArr := v.([]any); isArr && len(arr) == 0 {
			continue
		}
		out[key] = v
	}
	return out
}

func renderSandboxSummaryPage(data map[string]interface{}) (string, error) {
	rows, _ := data["sandboxes"].([]any)
	total, _ := data["total"].(int)
	nextCursor, _ := data["nextCursor"].(string)
	var b strings.Builder
	more := "This is the last page."
	if nextCursor != "" {
		more = fmt.Sprintf("More: call sandbox_list again with the same filters and cursor=%q.", nextCursor)
	}
	fmt.Fprintf(&b, "Showing %d of %d sandbox(es) (summary=false for full records). %s\n", len(rows), total, more)
	for _, item := range rows {
		row, _ := item.(map[string]any)
		if row == nil {
			continue
		}
		line, err := json.Marshal(sandboxSummaryRow(row))
		if err != nil {
			return "", err
		}
		b.Write(line)
		b.WriteByte('\n')
	}
	return b.String(), nil
}

// boundedSandboxList fetches and renders the largest summary page (from limit down) that fits toolResultBudget,
// re-fetching with a smaller limit if needed so nextCursor continues right after the last shown row.
func boundedSandboxList(t *Transport, sessionID string, args map[string]interface{}) (string, map[string]interface{}, error) {
	params, err := parseSandboxListArgs(args)
	if err != nil {
		return "", nil, err
	}
	limit := params.limit
	for {
		callArgs := map[string]interface{}{}
		for k, v := range args {
			callArgs[k] = v
		}
		callArgs["limit"] = limit
		data, err := runSandboxList(t, sessionID, callArgs)
		if err != nil {
			return "", nil, err
		}
		text, err := renderSandboxSummaryPage(data)
		if err != nil {
			return "", nil, err
		}
		if len(text) <= toolResultBudget || limit <= 1 {
			return text, data, nil
		}
		limit /= 2
	}
}
