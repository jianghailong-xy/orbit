package main

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// How Orbit drives the `claude` CLI: one process per session, spoken to in stream-json
// over a stdin that stays open (transportStreamJSON in providerRuntimes). Building the argv
// and starting the process live here rather than inside the session loop so both halves of
// that contract — what we ask the CLI to be, and the pipes we get back — can be exercised
// against the fake CLI without a session, a lease or a Transport.

// claudeCommandArgs builds the argv for one spawn. The user's prompt is deliberately NOT
// among these: this transport takes every turn as a `user` frame on stdin, so argv describes
// the process, never the conversation. Writes the merged MCP config into scratchDir and
// creates the uploads dir, since both are named by the flags returned.
//
// firstSpawn opens a new conversation (--session-id); a re-spawn continues the existing one
// (--resume), whose local transcript file the caller must have ensured already.
func claudeCommandArgs(job *ClaimedSession, scratchDir string, firstSpawn bool) []string {
	// An Ask starts read-only, with its own tools and prompt and nothing of an ordinary session's (help_ask.go).
	if job.HelpAsk != nil {
		return helpAskClaudeArgs(job, scratchDir, firstSpawn)
	}
	a := job.Agent
	// --max-turns / --max-budget-usd are process-wide (Phase 0), so they are
	// intentionally NOT passed for a long-lived interactive session.
	permissionMode := a.PermissionMode
	if isLandingReadOnlySession(job) && strings.TrimSpace(permissionMode) == "" {
		permissionMode = "auto"
	}
	args := []string{
		"-p",
		"--input-format", "stream-json",
		"--output-format", "stream-json",
		"--include-partial-messages",
		"--replay-user-messages",
		"--verbose",
		"--model", a.Model,
		"--permission-mode", permissionMode,
	}
	if a.Effort != "" {
		args = append(args, "--effort", claudeEffortFlag(a.Effort))
	}
	// The engine's guess at the person's next message, after each turn (claude_prompt_suggestion.go).
	if claudePromptSuggestionsOn(job) {
		args = append(args, "--prompt-suggestions")
	}
	// Apply the agent's configured prompts (claim payload carries both; previously
	// dropped here). --system-prompt replaces the default, --append-system-prompt adds.
	// The Orbit CLI discovery instructions are platform instructions and therefore
	// always join the append prompt rather than replacing the provider's defaults.
	orbitExe := orbitCLIExecutable()
	shape := job.sessionShape(orbitExe)
	instructionAgent := job.instructionAgent()
	if isLandingReadOnlySession(job) {
		instructionAgent.AllowedTools = appendUnique(instructionAgent.AllowedTools, landingRoleClaudeAllowedTools(job.OpenedBy)...)
	}
	args = appendClaudeAgentInstructionArgsWithCLI(args, instructionAgent, shape, !a.ScheduledCheckOnly && !isLandingReadOnlySession(job))
	// Orbit ships its own task tools via the `orbit` MCP server (mcp__orbit__task_*).
	// Claude's built-in Task* tools collide by intent: an agent told to "create tasks"
	// reaches for them, but those entries are session-local todos that never reach
	// Orbit's DB — so the tasks never appear in the UI. Always disable the built-in
	// family so task work is forced through the orbit MCP server.
	configuredDisallowed := a.DisallowedTools
	if a.ScheduledCheckOnly {
		// A scheduled CHECK_ONLY run: the Orbit CLI denied by this runner's own path (schedule_check_only.go).
		configuredDisallowed = checkOnlyDisallowedTools(configuredDisallowed, orbitExe)
	}
	if job.OpenedBy == openedByPolicyGate {
		// POLICY_GATE is strictly read-only and must not mutate repository files.
		configuredDisallowed = appendUnique(configuredDisallowed, subagentReadonlyDisallowed...)
	}
	if shape.serves([]string{delegateToolName}) && shape.delegates() {
		// Where Orbit's delegate is served, Claude's own sub-agent tool is the wrong door for the same request: its
		// work runs inside this session, unseen and unrecorded. A SubAgent is not served delegate, so keeps it.
		configuredDisallowed = append(append([]string{}, configuredDisallowed...), builtinSubAgentTools...)
	}
	if disallowed := withBuiltinTaskToolsDisallowed(configuredDisallowed); len(disallowed) > 0 {
		args = append(args, "--disallowedTools", strings.Join(disallowed, ","))
	}
	// Always pass an --mcp-config: merge the agent's configured servers with the
	// built-in `orbit` server (this same binary in `mcp` mode), so every session can
	// manage Tasks. os.Executable() is resolved per-spawn, so it survives self-update.
	// The orbit entry carries an explicit timeout because permission_prompt blocks on a
	// human, which claude otherwise aborts after its 30-minute idle default (see
	// mcpToolTimeoutMs). Scoping it to this server leaves the agent's own MCP servers on
	// claude's normal timeouts, where an unresponsive server SHOULD self-heal.
	servers := map[string]interface{}{}
	for k, v := range a.McpConfig {
		servers[k] = v
	}
	if orbitExe != "" {
		orbitServer := map[string]interface{}{
			"command": orbitExe,
			"args":    []string{"mcp"},
			"timeout": mcpToolTimeoutMs,
		}
		// The appended prompt above carries Orbit's instructions, so initialize is told it need not repeat them
		// (mcpServer.engineProfile). Claude Code gives the server this env over its own.
		if claudeOrbitInstructions(shape) != "" {
			orbitServer["env"] = map[string]string{envMCPEngine: providerClaude}
		}
		servers["orbit"] = orbitServer
		// The runner's browser, while it is active (browser_mcp.go).
		addClaudeBrowserMCPServer(servers, orbitExe)
	}
	if len(servers) > 0 {
		mcpPath := filepath.Join(scratchDir, "mcp.json")
		b, _ := json.Marshal(map[string]interface{}{"mcpServers": servers})
		_ = os.WriteFile(mcpPath, b, 0o644)
		args = append(args, "--mcp-config", mcpPath)
		// Route tool-permission prompts (incl. plan-mode ExitPlanMode) to the orbit MCP
		// server's permission_prompt tool, which blocks on a human allow/deny in the UI.
		// The orbit server is always injected above, so this target always exists.
		args = append(args, "--permission-prompt-tool", claudeToolName("permission_prompt"))
	}
	if firstSpawn {
		args = append(args, "--session-id", job.SessionUUID)
	} else {
		// claude keeps the conversation in a local file keyed by cwd + session id, which this
		// machine may simply not have: the session's first spawn on a different runner, a wiped
		// ~/.claude, a moved worktree. The caller rebuilds that file from Orbit's own events
		// (ensureClaudeTranscript) before we get here, so --resume has something to resume.
		args = append(args, "--resume", job.SessionUUID)
	}
	// Route the agent's background work to the runner, and say whether this session runs
	// in Claude Code's fast lane. The settings file is session-private (never the user's
	// own ~/.claude/settings.json — this same machine's interactive claude reads that
	// one), and the hook it installs is the only way to refuse Bash *with
	// run_in_background* while leaving Bash itself alone. It fails open: a settings file
	// we could not write, or an exe we could not resolve, leaves the engine's own
	// background shells working exactly as before.
	if path, err := writeClaudeSettings(scratchDir, orbitExe, a.FastMode); err == nil && path != "" {
		// A scheduled CHECK_ONLY run keeps the user settings' env and credential helpers through this file, since it
		// loads no settings file of its own below (schedule_check_only.go); so does a condition's run (condition_run.go).
		if a.ScheduledCheckOnly || a.ConditionRun {
			_ = mergeIntoSettingsFile(path, checkOnlyUserSettings(a.Env))
		}
		args = append(args, "--settings", path)
	}
	// A scheduled CHECK_ONLY run loads no settings file of its own: permissions.allow in the checkout's or the
	// user's settings would run commands unasked (schedule_check_only.go). The --settings file above still applies.
	if a.ScheduledCheckOnly {
		args = append(args, "--setting-sources", "")
		// And only the built-in tools a check uses (schedule_check_only.go checkOnlyBuiltinTools).
		args = append(args, "--tools", strings.Join(checkOnlyBuiltinTools, ","))
	} else if a.ConditionRun {
		// A run its schedule's condition started, at any other level, loads none either (condition_run.go).
		args = append(args, "--setting-sources", "")
	} else if isDriveChat(job) {
		// A Drive chat's working directory is the owner's drive (drive_chat_cwd.go, S7c): a .claude/settings.json,
		// CLAUDE.md, rule, skill, hook or .mcp.json anything put there would be this engine's own configuration. The
		// user's settings stay; the project's and local ones go. Not --strict-mcp-config: that would drop Orbit's own.
		args = append(args, "--setting-sources", "user")
	}
	// Orbit's playbooks skill, as a plugin in the session's own directory (agent_tools_guide.go): never the
	// user's ~/.claude, and only for a CLI known to take the flag. A plugin that could not be written leaves
	// the spawn as it was; nothing depends on the skill.
	if claudeManagedPluginOn() {
		if dir := writeClaudeManagedPlugin(scratchDir); dir != "" {
			args = append(args, "--plugin-dir", dir)
		}
	}
	// Uploaded attachments land in the session's uploads dir, which is OUTSIDE execDir so they
	// stay out of git (see writeUpload). Add it as an explicit working dir so claude can read
	// them without a per-read permission prompt; created up front so the flag points at an
	// existing dir even before the first upload arrives.
	upDir := uploadsDir(job.SessionID)
	if err := os.MkdirAll(upDir, 0o755); err == nil {
		args = append(args, "--add-dir", upDir)
	}
	// The drive is a workspace root beside the uploads folder in every mode. In Plan it is only read: the permission
	// prompt and the PreToolUse hook refuse a write there (plan_drive.go, design §7.2).
	for _, root := range driveGrantRoots() {
		args = append(args, "--add-dir", root)
	}
	return args
}

// writeClaudeSettings writes this session's private settings file — the PreToolUse hooks
// that send background work to the runner, the session's fast-mode opt-in, and the
// standing turn-off of everything the runner's claude.ai account supplies — and returns
// its path, or "" when the session has no scratch dir to put it in.
//
// Two hook matchers, for the two halves of one story: the launch door, and the readers
// that would be asked about a job this CLI has never heard of.
//
// `fastMode` is here rather than in argv because the CLI has no flag for it: `/fast` is a
// settings key, and in a headless (SDK) session it is refused outright unless the FLAG
// settings layer — this file — asks for it. Measured on 2.1.260 against a recording proxy:
// with it, every request carries `speed: "fast"` and the `fast-mode-2026-02-01` beta;
// without it the engine logs "Fast mode is not available in the Agent SDK" and sends
// neither. The same measurement is why nothing sends this as a control frame: an
// apply_flag_settings carrying fastMode is answered `success` and changes nothing, because
// the SDK opt-in is settled when the process starts. So a session that changes it gets a
// re-spawn (session.go's `reload`), like a provider switch and unlike an effort change.
func writeClaudeSettings(scratchDir, orbitExe string, fastMode bool) (string, error) {
	if scratchDir == "" {
		return "", nil
	}
	// A session's tools are Orbit's to decide, not the login's. The connectors, plugins and
	// skills a claude.ai account supplies arrive and vanish with that account — they widen
	// what an unattended agent can reach (mail, files, issue trackers), the same session
	// offers different tools on the next account, and while any of them is unauthorized the
	// engine tells the model every session to have a human run an OAuth flow, which a
	// headless session cannot do and an Orbit user has no surface to act on. All three are
	// off for this invocation. This file is the FLAG settings layer, so the machine's own
	// interactive claude keeps them; --strict-mcp-config is deliberately not the switch,
	// because it would also drop a repository's checked-in .mcp.json.
	//
	// useAutoModeDuringPlan off: left on, Claude Code's Plan hands a shell command to the Auto classifier,
	// and a command it passes runs and writes in the middle of a plan. Off, a command in Plan asks a person.
	settings := map[string]interface{}{
		"disableClaudeAiConnectors": true,
		"syncClaudeAiPlugins":       false,
		"syncClaudeAiSkills":        false,
		"useAutoModeDuringPlan":     false,
	}
	if orbitExe != "" {
		guard := []map[string]interface{}{{"type": "command", "command": orbitHookCommandWord(orbitExe) + " hook bg-guard"}}
		preToolUse := []map[string]interface{}{
			{"matcher": "Bash", "hooks": guard},
			// Claude Code's second shell tool on Windows, with the same run_in_background.
			{"matcher": "PowerShell", "hooks": guard},
			{"matcher": "BashOutput|KillShell|TaskOutput|TaskStop", "hooks": guard},
			{"matcher": "ScheduleWakeup|CronCreate", "hooks": guard},
			// Claude's own alert, which reaches the engine's sign-in rather than the person (bgGuardPushNotificationReason).
			{"matcher": "PushNotification", "hooks": guard},
			// The other two doors a poll of Orbit's own work comes through (bgGuardOrbitPollReason).
			{"matcher": "Monitor|" + claudeToolName("bg_run"), "hooks": guard},
			// A SubAgent's questions and plans (subagentAsksNobodyReason); no verdict in any other session.
			{"matcher": "AskUserQuestion|ExitPlanMode", "hooks": guard},
			// Claude's own Workflow launch, which Auto's classifier otherwise refuses in a session whose Agent and
			// Task tools Orbit denied (bgGuardDecision).
			{"matcher": "Workflow", "hooks": guard},
			// Guard PDF Reads: non-Anthropic endpoints reject all base64 PDF document blocks, and
			// on any endpoint reading a >4 MiB PDF without `pages` overflows Orbit's stdout scanner.
			// Non-PDF and allowed PDF reads return no verdict so permissions stay untouched.
			{"matcher": "Read", "hooks": guard},
		}
		settings["hooks"] = map[string]interface{}{
			"PreToolUse": preToolUse,
		}
	}
	// Written only when it is on. `false` is the engine's own default, and a key that says
	// so would be a second place claiming to decide it.
	if fastMode {
		settings["fastMode"] = true
	}
	b, err := json.Marshal(settings)
	if err != nil {
		return "", err
	}
	path := filepath.Join(scratchDir, "settings.json")
	if err := os.WriteFile(path, b, 0o644); err != nil {
		return "", err
	}
	return path, nil
}

// claudeSpawn is a started `claude` process and the pipes that drive it. stdin stays open
// for the life of the session: it is how every user turn, interrupt and permission answer
// reaches the CLI, so a spawn that cannot hand one back is a failed spawn.
type claudeSpawn struct {
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	stdout io.ReadCloser
	stderr io.ReadCloser
}

// spawnClaude starts the CLI in execDir with the session's environment. `claude` is
// resolved through PATH per spawn (never an absolute path captured earlier), which is
// also what lets tests put a fake CLI in front of it.
func spawnClaude(ctx context.Context, job *ClaimedSession, execDir string, args []string) (*claudeSpawn, error) {
	cmd := engineCommandContext(ctx, "claude", args...)
	configureSessionProcessTree(cmd)
	cmd.Dir = execDir
	// Start from the runner's own env, then layer the agent's custom env vars on top.
	cmd.Env = envWithAgent(job.Agent.Env)
	// The session's Go and npm caches: the runner-owned root every engine's sessions share, as Codex and dsh
	// sessions get it (cache_root.go), rather than whatever each build picks on its own under /tmp or $HOME.
	cmd.Env = append(cmd.Env, runnerCacheEnv()...)
	// Inject session context so the built-in `orbit mcp` server (a child of claude)
	// knows where it is. The runner token is NOT passed here — `orbit mcp` reads it
	// from config.json so it never lands in the claude process environment.
	// Appended last so a custom env var can't shadow the session context.
	//
	// Spelled base62, like every id the agent can see: these three are what `orbit mcp` and the
	// `orbit` CLI default to and echo back in help text, so a UUID here is a UUID in front of the
	// model. The control plane takes either spelling, so an older runner sending the raw form
	// keeps working — the flip is cosmetic on the wire and load-bearing only in what it shows.
	cmd.Env = append(cmd.Env,
		"ORBIT_SESSION_ID="+publicID(job.SessionID),
		"ORBIT_AGENT_ID="+publicID(job.AgentID), // empty => orbit mcp falls back to USER attribution
		"ORBIT_TASK_ID="+publicID(job.TaskID),   // empty => no "current task"
		"ORBIT_ALLOW_ORCHESTRATION="+orchestrationEnv(job.AllowOrchestration),
		envWatches+"="+watchesEnv(job.WatchesDisabled),
		envWiki+"="+wikiEnv(job.WikiDisabled),
		envDocuments+"="+documentsEnv(job.DocumentsDisabled),
		envBrowser+"="+browserEnv(job.BrowserEnabled),
		envSandbox+"="+sandboxEnv(job.SandboxEnabled),
		envPreview+"="+previewEnv(job.PreviewEnabled),
		envServices+"="+servicesEnv(job.ServicesEnabled),
		envWorkflows+"="+workflowsEnv(job.WorkflowsDisabled),
		envScheduleRun+"="+scheduleRunEnv(job.ScheduleRun),
		envScheduledCheckOnly+"="+scheduledCheckOnlyEnv(job.Agent.ScheduledCheckOnly),
		"ORBIT_SPAWN_DEPTH="+strconv.Itoa(job.SpawnDepth),
	)
	if isLandingReadOnlySession(job) {
		cmd.Env = append(cmd.Env, envSessionRole+"="+job.OpenedBy)
		cmd.Env = append(withoutOrbitGitCredential(cmd.Env), readOnlySessionGitEnv()...)
	}
	// Where `orbit mcp` (a child of this process) reaches the runner to start a
	// background job the runner will own (bgJobEnvPairs).
	cmd.Env = append(cmd.Env, bgJobEnvPairs(job.SessionID)...)
	cmd.Env = memoryToolClaudeEnv(cmd.Env)
	// On the Orbit Cloud runner with the browser on, a tool the agent runs opens its pages there (browser_opener.go).
	cmd.Env = browserOpenerEnv(cmd.Env, job.BrowserEnabled)
	// A claude that does not talk to Anthropic runs while the region check answers blocked, with its nonessential
	// traffic off: that keeps a Claude login stored here from going to Anthropic with it (claude_region.go).
	cmd.Env = claudeQuietEnv(cmd.Env, job.Agent.Env)
	cmd.Env = claudeNetworkEnv(cmd.Env, job.Agent.Env)
	// The workspace is trusted, so the CLI applies its .claude/settings.json (claude_workspace_trust.go).
	// A failure leaves the spawn as it was: the CLI then only warns and ignores those settings.
	if err := recordClaudeWorkspaceTrust(cmd.Env, execDir); err != nil {
		logln("claude workspace trust not recorded for", execDir+":", err)
	}
	sp := &claudeSpawn{cmd: cmd}
	var err error
	if sp.stdin, err = cmd.StdinPipe(); err != nil {
		return nil, err
	}
	if sp.stdout, err = cmd.StdoutPipe(); err != nil {
		return nil, err
	}
	if sp.stderr, err = cmd.StderrPipe(); err != nil {
		return nil, err
	}
	if err := startSessionEngine(cmd, job.SessionID); err != nil {
		return nil, err
	}
	return sp, nil
}
