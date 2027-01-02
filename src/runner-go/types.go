package main

import (
	"context"
	"encoding/json"
	"time"
)

// Wire DTOs — JSON tags mirror @orbit/shared exactly (camelCase). The control
// plane's ValidationPipe passes these plain objects through unchanged.

type DeviceStartRequest struct {
	Name          string   `json:"name"` // the runner (machine) name; defaults to the hostname
	Hostname      string   `json:"hostname,omitempty"`
	Labels        []string `json:"labels"`
	MaxConcurrent int      `json:"maxConcurrent"`
	Version       string   `json:"version,omitempty"`
	// Default project directory; agents (registered separately) run their engine here.
	WorkDir string `json:"workDir,omitempty"`
}

type DeviceStartResponse struct {
	DeviceCode string `json:"deviceCode"`
	UserCode   string `json:"userCode"`
	Interval   int    `json:"interval"`
	ExpiresIn  int    `json:"expiresIn"`
}

type DevicePollResponse struct {
	Status      string `json:"status"`
	RunnerID    string `json:"runnerId"`
	RunnerToken string `json:"runnerToken"`
	Name        string `json:"name"` // the runner (machine) name
}

type RegisterRequest struct {
	EnrollmentToken string   `json:"enrollmentToken"`
	Name            string   `json:"name"` // the runner (machine) name; defaults to the hostname
	Hostname        string   `json:"hostname,omitempty"`
	Labels          []string `json:"labels"`
	MaxConcurrent   int      `json:"maxConcurrent"`
	Version         string   `json:"version,omitempty"`
	// Default project directory; agents (registered separately) run their engine here.
	WorkDir string `json:"workDir,omitempty"`
}

type RegisterResponse struct {
	RunnerID    string `json:"runnerId"`
	RunnerToken string `json:"runnerToken"`
	Name        string `json:"name"` // the runner (machine) name
}

type HeartbeatRequest struct {
	Status       string `json:"status"`
	IdleCapacity int    `json:"idleCapacity"`
	Version      string `json:"version,omitempty"`
	// LeaseOwner identifies this exact runner process. SupervisedSessionIDs lets
	// the control plane detach cold supervisors that no longer own their session;
	// older runners omit both fields and retain the legacy heartbeat behavior.
	LeaseOwner           string   `json:"leaseOwner,omitempty"`
	SupervisedSessionIDs []string `json:"supervisedSessionIds,omitempty"`
	// BackgroundJobSessionIDs are the sessions that occupy a slot of IdleCapacity's count only
	// through runner-hosted background jobs of their own (sessionPool.admissionOccupancy): no turn
	// runs, yet the runner takes no work in their place. The control plane counts them as running.
	// Omitted when there are none; an older runner never sends it, and is counted by turns alone.
	BackgroundJobSessionIDs []string `json:"backgroundJobSessionIds,omitempty"`
	// SubagentSlots is how many runner slots executing SubAgents (local non-exempt and remote
	// hosted on this runner) currently consume beyond active session turns (sessionPool.subagentSlots).
	SubagentSlots int `json:"subagentSlots,omitempty"`
	// QueuedSubagentRunIDs are the SubAgent run IDs currently waiting for a concurrency slot in this
	// runner's FIFO subagentQueue, oldest first (sessionPool.queuedSubagentRunIDs). Omitted when empty.
	QueuedSubagentRunIDs []string `json:"queuedSubagentRunIds,omitempty"`
	// Executing states, for each session this process supervises, what is executing in it now, whole
	// (session_executing.go): the control plane replaces its inferred sets with it. An older control
	// plane ignores the member. Omitted when no session run has installed its probe.
	Executing []SessionExecuting `json:"executing,omitempty"`
	// ExecutingAt is when Executing was composed, in Unix milliseconds on this machine's clock, the clock every
	// event's TS is read on: the control plane does not let a beat replace the sets of a session whose event batch
	// moved them at or after this instant (apiserver runners/runner-executing-sets.ts). Omitted with Executing.
	ExecutingAt int64 `json:"executingAt,omitempty"`
	// ExpiredCommitErrors: see CommitErrorExpiry. Omitted when there are none.
	ExpiredCommitErrors []CommitErrorExpiry `json:"expiredCommitErrors,omitempty"`
	// Draining marks a process that keeps heartbeating (so the reaper spares its
	// sessions) but no longer dispatches heartbeat-delivered git work. The control
	// plane stops claiming merge/commit requests for it; they wait for the successor.
	Draining bool `json:"draining,omitempty"`
	// Slash assets discovered on this machine, surfaced to the web composer for
	// `/` autocomplete. Empty slices are omitted so quiet heartbeats stay small.
	Commands []SlashCommandInfo `json:"commands,omitempty"`
	Skills   []SlashCommandInfo `json:"skills,omitempty"`
	// Provider quota for the accounts this runner uses (Claude `/usage` and/or Codex
	// app-server rate limits). Nil when unavailable — never blocks or fails heartbeat.
	PlanUsage *PlanUsage `json:"planUsage,omitempty"`
	// Runtime model catalog for picker UIs. Nil on old runners / unavailable runtimes.
	ModelCatalog *ModelCatalog `json:"modelCatalog,omitempty"`
	// Per-engine health on this machine (installed / version / signed in), so the web can show
	// and fix this runner's logins. Nil until the first probe completes — an omitted field
	// leaves the server's last snapshot alone rather than claiming three unknowns.
	Engines []EngineHealthReport `json:"engines,omitempty"`
	// Effective default selected by each runtime on this machine. A non-nil empty map is sent as
	// `{}` so the control plane can retire a previously reported default and fall back to the
	// runtime catalog; nil is used only before the first probe completes.
	RuntimeDefaultModels map[string]string `json:"runtimeDefaultModels"`
	// Sessions carries each running session's live worktree diff so the web status bar
	// appears mid-turn, not just at turn-complete. Empty when no isolated session runs.
	Sessions []SessionLiveState `json:"sessions,omitempty"`
	// AgentDirProbes answers the previous heartbeat's AgentDirs: what this machine actually
	// has at each agent working directory. Omitted until the first scan completes, so the
	// control plane keeps its last snapshot instead of hearing a false "missing".
	AgentDirProbes []AgentDirProbe `json:"agentDirProbes,omitempty"`
	// Repos is the state of the shared checkouts this machine's agents work in (see
	// RepoHealthReport). Nil until the first scan completes — an omitted field leaves the
	// server's last snapshot alone rather than claiming every checkout is clean.
	Repos []RepoHealthReport `json:"repos,omitempty"`
	// ReposRoot is the directory a clone of <owner>/<repo> lands under on this machine, as
	// <reposRoot>/<owner>-<repo>. Omitted when this account has no resolvable home, which the
	// control plane reads as "no root reported" and answers by not offering this machine as a
	// clone target — never by inventing a path to write a checkout to.
	ReposRoot string `json:"reposRoot,omitempty"`
	// RunsAsRoot reports whether this process is root, which costs the machine one permission
	// mode: claude refuses Bypass under root ("--dangerously-skip-permissions cannot be used with
	// root/sudo privileges") and exits before its first stream-json message, so a session asking
	// for it here can only ever fail. A pointer so `false` is still sent — the control plane's
	// NULL means "not reported", and a non-root runner has to be able to say so.
	RunsAsRoot *bool `json:"runsAsRoot,omitempty"`
	// HostTools is, for each tool looked for, whether this machine's login shell has it (host_tools.go). Omitted until
	// the first lookup ends.
	HostTools map[string]bool `json:"hostTools,omitempty"`
	// Resources is the machine's CPU, memory and disk now (machine_resources.go), sent on every beat
	// by a runner that declares machine-resources/v1.
	Resources *MachineResources `json:"resources,omitempty"`
	// SelfUpdate is where this runner's updates of itself stand (selfUpdateReport). Sent on every
	// beat once the startup update has looked, so the control plane can tell a runner too old to
	// report it — which omits it — from one that reports.
	SelfUpdate *SelfUpdateReport `json:"selfUpdate,omitempty"`
	// ManagedWorkload is what a managed instance is doing (managed_sleep.go). Only a managed instance
	// sends it; the control plane stores it only from the instance its manager authorized, and puts
	// nothing to sleep without a fresh one.
	ManagedWorkload *ManagedWorkload `json:"managedWorkload,omitempty"`
	// Browser is the managed runner browser now (browser_supervisor.go, Report): sent on every beat by a runner that
	// has one, which only a managed runner does.
	Browser *BrowserReport `json:"browser,omitempty"`
	// CloneReports is where each clone the control plane asked for stands (clone_workdir.go). Omitted when there
	// is none.
	CloneReports []CloneReport `json:"cloneReports,omitempty"`
	// ConditionSamples are the condition probes' readings since the last answered beat (condition_probe.go), oldest
	// first per condition. Only a runner that declares condition-probe/v1 sends them; omitted when there are none.
	ConditionSamples []ConditionSample `json:"conditionSamples,omitempty"`
	// Answers the machine-switch commands until acknowledged on a successful beat.
	SessionMoveResults []SessionMoveResult `json:"sessionMoveResults,omitempty"`

	PreviewMountRefusals []previewMountRefusal `json:"previewMountRefusals,omitempty"`
}

// ConditionProbe is one condition whose probe this runner runs (docs/condition-triggers-design.md §4.2), as the
// heartbeat answer lists it.
type ConditionProbe struct {
	// ID is the condition's id.
	ID string `json:"id"`
	// Command is the shell command, verbatim as the owner approved it.
	Command string `json:"command"`
	// CommandHash is the approved command's hash: the SHA-256 of its exact text, lowercase hex. A command that does
	// not match it is not run.
	CommandHash     string `json:"commandHash"`
	TimeoutSeconds  int    `json:"timeoutSeconds"`
	IntervalSeconds int    `json:"intervalSeconds"`
	// WorkDir is the workspace's directory, where the command runs.
	WorkDir string `json:"workDir"`
	// Env is the workspace's environment, layered over the runner's as a session's is.
	Env map[string]string `json:"env,omitempty"`
}

// ConditionSample outcomes.
const (
	conditionOutcomeValue   = "VALUE"
	conditionOutcomeExit    = "EXIT"
	conditionOutcomeTimeout = "TIMEOUT"
	conditionOutcomeError   = "ERROR"
)

// ConditionSample is one reading of a probe (docs/condition-triggers-design.md §3). Value is the number on the last
// non-empty line of stdout (VALUE); ExitCode is set whenever the command exited (VALUE, EXIT). StderrTail is the end
// of stderr, at most 500 bytes; on ERROR it says, in words, why the probe could not run.
type ConditionSample struct {
	ConditionID string    `json:"conditionId"`
	At          time.Time `json:"at"`
	Outcome     string    `json:"outcome"`
	Value       *float64  `json:"value,omitempty"`
	ExitCode    *int      `json:"exitCode,omitempty"`
	StderrTail  string    `json:"stderrTail,omitempty"`
}

// SelfUpdateReport mirrors @orbit/shared RunnerSelfUpdate: whether this runner can replace itself
// with the release it is assigned, as the last look found it, and the last update it installed.
// Before it, a runner pinned to an old release said so only in runner.log.
type SelfUpdateReport struct {
	// enabled | disabledByEnv | dirNotWritable | waitingForIdle | failed | heldByRollout — the
	// selfUpdateState* constants.
	State string `json:"state"`
	// Why, in the runner's own words: set for failed, and for disabledByEnv (which of the things
	// that turn self-update off it was).
	Reason string `json:"reason,omitempty"`
	// The directory holding the binary an update replaces, symlinks resolved: the one that has to
	// be writable by this user.
	InstallDir string `json:"installDir,omitempty"`
	// The last update this runner installed into itself: RFC3339 time and the versions it moved
	// between. Omitted until there has been one.
	LastUpdatedAt   string `json:"lastUpdatedAt,omitempty"`
	LastUpdatedFrom string `json:"lastUpdatedFrom,omitempty"`
	LastUpdatedTo   string `json:"lastUpdatedTo,omitempty"`
	// Where a release this runner is behind stands, for the runner page's Update card
	// (docs/runner-update-drain-design.md §4): available | draining | restarting | postponed, the
	// selfUpdatePhase* constants. Omitted when no release is waiting, as by every runner before it.
	Phase string `json:"phase,omitempty"`
	// The release the phase is about.
	TargetVersion string `json:"targetVersion,omitempty"`
	// RFC3339: when the release was first found waiting for a busy runner (the deferral clock's
	// start), when the drain began, and until when the owner postponed it.
	AvailableSince string `json:"availableSince,omitempty"`
	DrainingSince  string `json:"drainingSince,omitempty"`
	PostponedUntil string `json:"postponedUntil,omitempty"`
	// While draining: the turns still in flight, and how many there were when the drain began (never
	// fewer than are in flight now), so the page can say "Waiting for 2 of 8 turns".
	TurnsInFlight int `json:"turnsInFlight,omitempty"`
	TurnsAtDrain  int `json:"turnsAtDrain,omitempty"`
	// Restarting for the owner's Update Now: how many turns it interrupted, which continue once the
	// runner is back.
	InterruptedTurns int `json:"interruptedTurns,omitempty"`
	// The last update's restart: seconds from its stop to the new image starting, and the turns an
	// Update Now interrupted for it (selfUpdateRecord). Omitted when not measured.
	LastUpdateSeconds          int `json:"lastUpdateSeconds,omitempty"`
	LastUpdateInterruptedTurns int `json:"lastUpdateInterruptedTurns,omitempty"`
	// How long, in seconds, this runner must have been quiet (no turn ended, nothing claimed) before
	// an automatic update installs (selfUpdateQuietWindow). Sent with every report; a runner that
	// sends none installs at the first check with no turn in flight, and the clients keep that wording.
	QuietWindowSeconds int `json:"quietWindowSeconds,omitempty"`
}

// AgentDirProbe is what the runner found at one agent's working directory: whether the path is
// a directory on this machine, and whether it sits inside a git work tree (the precondition for
// per-session worktree isolation). Mirrors @orbit/shared AgentDirProbe.
type AgentDirProbe struct {
	AgentID string `json:"agentId"`
	// Original target spelling, before expanding ~ or cleaning paths, for stale-probe checks.
	WorkDir   string `json:"workDir,omitempty"`
	Exists    bool   `json:"exists"`
	IsGitRepo bool   `json:"isGitRepo"`
	// Local origin URL without credentials. Missing origin or failed probe leaves this empty.
	RepoURL string `json:"repoUrl,omitempty"`
	// Configured git remotes on this checkout, keyed by remote name with credential-stripped URL.
	// Nil when not probed (older runner, missing/non-git dir, or failed probe) -> "unknown".
	// Non-nil empty map ({}) when git remote succeeded with no remotes -> all remotes "missing".
	GitRemotes *map[string]string `json:"gitRemotes,omitempty"`
	// Free/total bytes of the filesystem holding WorkDir. Per directory, not per machine: one
	// runner's agents can sit on different mounts, and the only figure that can gate a run is
	// the one for the filesystem it will actually write to. Omitted when the path is missing or
	// the platform has no answer — the control plane reads absence as "unknown", never "full".
	FreeBytes  *uint64 `json:"freeBytes,omitempty"`
	TotalBytes *uint64 `json:"totalBytes,omitempty"`
}

// AgentDirTarget is one directory the control plane asked this runner to stat.
type AgentDirTarget struct {
	AgentID string `json:"agentId"`
	WorkDir string `json:"workDir"`
}

// EngineHealthReport mirrors @orbit/shared RunnerEngineHealth: one coding-engine CLI's state on
// this machine, from the same probe `orbit doctor` prints. Auth is a word, not a bool, because
// some CLIs won't answer — and an engine that won't say must never be shown as signed in.
type EngineHealthReport struct {
	Engine            string `json:"engine"`
	Installed         bool   `json:"installed"`
	Version           string `json:"version,omitempty"`
	InstallationError string `json:"installationError,omitempty"`
	Auth              string `json:"auth"` // "yes" | "no" | "unknown"
	// Antigravity only: selected credentials and the quota read made with its Google auth probe.
	AuthSource string     `json:"authSource,omitempty"` // "google" | "env_key"
	PlanUsage  *PlanUsage `json:"planUsage,omitempty"`
	// Kimi only: the site its own login is on, "mainland-cn" (kimi.com) or "global" (kimi.ai).
	// Omitted when it has none (kimi_region.go).
	KimiRegion string `json:"kimiRegion,omitempty"`
	// OpenCode only: `opencode auth list` listed no provider key, neither stored nor in its
	// environment. Auth stays "unknown" — OpenCode's free models need none. Omitted otherwise.
	OpenCodeNoKey bool `json:"openCodeNoKey,omitempty"`
	// Pi only: the runner's own Pi configuration (~/.pi/agent, its provider variables) holds no
	// credential, so a session on "Pi's own config" cannot run. Auth stays "unknown". Omitted otherwise.
	PiNoKey bool `json:"piNoKey,omitempty"`
	// What the updater last did to this engine. Nil until it has run once — which the UI shows
	// as "not reported yet", never as a problem.
	Update *EngineUpdateReport `json:"update,omitempty"`
	// Codex only: each account slot on this machine and whether it is signed in, Default first
	// (codex_account_slot.go). Auth above stays Default's answer, which is what every reader older
	// than accounts takes it for. Omitted for the other engines, and whenever the slots couldn't
	// be listed — a report without it is read as one account, the way it was before accounts.
	Accounts []EngineAccountReport `json:"accounts,omitempty"`
	// DeepSeek Harness uses session-dispatched keys; the runner-wide probe never
	// authenticates or claims a local login from the ACP handshake.
	Dsh *DshRuntimeHealth `json:"dsh,omitempty"`
}

// EngineAccountReport mirrors @orbit/shared RunnerEngineAccount: one account slot and its own
// answer to the CLI's status question. Nothing here names the account itself — no email, no
// account id: the name is the one the user gave the slot, and the fingerprint, where there is one,
// is a prefix of the non-reversible one Codex's rate-limit reset already reports
// (docs/codex-rate-limit-reset-contract.md §3).
type EngineAccountReport struct {
	// "default", or the id of a slot this runner added — what LoginCommand.Account names.
	ID string `json:"id"`
	// What the user called the account; empty for Default, and for a slot whose record is lost.
	Name string `json:"name,omitempty"`
	// The directory this account's login lives in, absolute: a Codex account's CODEX_HOME, a Claude
	// account's CLAUDE_CONFIG_DIR.
	Dir string `json:"home"`
	// The same directory under Codex's historical field name, and empty for every other engine. A
	// control plane older than `home` drops an account whose codexHome is empty, so until no such
	// replica can serve a response the field keeps travelling (codexHomeOf).
	CodexHome string `json:"codexHome,omitempty"`
	Auth      string `json:"auth"` // "yes" | "no" | "unknown"
	// cxa1_ and the first 8 hex digits of the account's fingerprint, when this runner has read
	// one for it; omitted otherwise. Codex only.
	FingerprintPrefix string `json:"fingerprintPrefix,omitempty"`
	// When a signed-in account's login lapses, RFC 3339: the CLI's own expiry for it, which the
	// clients warn about ahead of time as Claude Code does. Omitted where the CLI recorded none.
	// Claude only.
	LoginExpiresAt string `json:"loginExpiresAt,omitempty"`
	// The site this account's login is on, "mainland-cn" (kimi.com) or "global" (kimi.ai); omitted
	// when it has none (kimi_region.go). Kimi only: the engine's own kimiRegion stays Default's.
	KimiRegion string `json:"kimiRegion,omitempty"`
	// Beside an "unknown" Auth: this machine's login Keychain refused to be read, so the check could
	// not see a login kept there (claudeStoredSignedIn). Claude on macOS only; omitted otherwise.
	KeychainUnreadable bool `json:"keychainUnreadable,omitempty"`
}

// EngineUpdateReport is the updater's last word on one engine, carried alongside that engine's
// health so the Providers page can answer "is this being kept current?" without a button.
//
// Kept on the runner's own disk (see engineUpdateLog) rather than derived at report time: it
// survives a restart, and `orbit engine-update` — a different process from `orbit run` — writes
// the same record.
type EngineUpdateReport struct {
	// "updated" — a newer version actually landed on this machine.
	// "checked" — asked, and there was nothing to fetch.
	// "failed" — it ran and errored; Message is the machine's own words.
	// "skipped" — Orbit deliberately won't touch this install; Message says why.
	//
	// "updated" and "checked" used to be one word, "ok", on the reasoning that a no-op proves the
	// path works. It doesn't: finding nothing to fetch only proves the version check works, and a
	// machine that cannot download anything answers exactly that on every pass where no release
	// happens to ship. Workstation reported green for two days that way, and only turned red when
	// 2.1.227 shipped and forced a real download — long after it had actually stopped being updatable.
	Status string `json:"status"`
	// RFC3339 time of the attempt this describes.
	At string `json:"at"`
	// RFC3339 time of the last attempt that succeeded, kept across later failures — the one
	// thing that separates "erroring right now" from "hasn't worked in weeks".
	OkAt string `json:"okAt,omitempty"`
	// RFC3339 time a newer version last actually landed. Unlike OkAt this cannot be set by a
	// pass that had nothing to do, so it is the honest answer to "does updating work here".
	UpdatedAt string `json:"updatedAt,omitempty"`
	// Newest published version this machine could see, from the release feed rather than from
	// the updater — a few kilobytes, asked before every update. Empty until one probe succeeds;
	// carried forward when a later one can't ask.
	Latest string `json:"latest,omitempty"`
	// RFC3339 time this machine was first seen behind Latest, cleared the moment it catches up.
	//
	// This is the measurement the alarm is built on, because it is the only one taken on the
	// binary itself: a machine drifts whether its updater errors nightly, is skipped for being
	// busy, or exits 0 while writing to a copy nothing execs. Exit codes tell those apart; none
	// of them tells you the CLI is three versions behind the models it is being handed.
	BehindSince string `json:"behindSince,omitempty"`
	Message     string `json:"message,omitempty"`
	// The last update left this engine unable to start and the runner could not repair it
	// (engine_repair.go): every session on the engine fails until somebody reinstalls it, which is a
	// warning for the machine page, not an update the next pass will quietly retry.
	Broken bool `json:"broken,omitempty"`
}

// SessionLiveState is one running session's live worktree state, reported each heartbeat
// while a turn is in flight (the uncommitted diff vs base, mirroring TurnCompleteRequest).
type SessionLiveState struct {
	SessionID       string        `json:"sessionId"`
	IsolationStatus string        `json:"isolationStatus"`
	ChangedFiles    []ChangedFile `json:"changedFiles"`
	// BaseSha is the healed fork point used for ChangedFiles. It is read only after the live
	// diff computation, which may advance a stale in-memory base after a rebase.
	BaseSha string `json:"baseSha,omitempty"`
	// BranchSha is the tip of the effective branch (the actual checked-out branch when one
	// exists, otherwise the session's recorded branch). The server uses it to distinguish a
	// branch that is unchanged since a successful merge from one that gained new commits.
	BranchSha string `json:"branchSha,omitempty"`
	// WorktreeDirty is the worktree's current `git status` (true → uncommitted changes). No
	// omitempty: a clean worktree must report false so the server flips the bar to Merge,
	// rather than dropping the field (which an older server reads as "not reported").
	WorktreeDirty bool `json:"worktreeDirty"`
	// MergeTargets is the repo's candidate merge-target branches (local heads minus orbit/*),
	// for the status bar's "Merge to…" dropdown. Omitted when none / not isolated.
	MergeTargets []string `json:"mergeTargets,omitempty"`
	// DefaultMergeTarget is the branch a merge that names no target would go into here (defaultMergeTarget), so the
	// control plane knows it before it hands one out. Omitted when the repository has neither main nor master.
	DefaultMergeTarget string `json:"defaultMergeTarget,omitempty"`
	// BranchMerged: the branch's work already landed in the default merge target (main, else
	// master) — either as an ancestor (fast-forward) or as patch-equivalent commits (a squash/rebase
	// merge under new SHAs). Drives the bar's "✓ In main" chip over a redundant Merge button. No
	// omitempty (false must be sent so the server can clear a stale true).
	BranchMerged bool `json:"branchMerged"`
	// WorktreeBranch is the worktree's ACTUAL current HEAD branch (git symbolic-ref). Normally
	// equals the session's tracked branch; it differs when the agent/user ran `git checkout -b`
	// inside the worktree, so the work now lives on a branch Orbit isn't tracking. The server
	// compares it to session.branch to flag divergence (and offer "Adopt"). Omitted when HEAD is
	// detached / the session isn't isolated → the server keeps its last value.
	WorktreeBranch string `json:"worktreeBranch,omitempty"`
}

// SlashCommandInfo mirrors @orbit/shared: one `/`-invocable asset (command or skill).
type SlashCommandInfo struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Type        string `json:"type,omitempty"` // "command" | "skill"
	// Provider scopes runtime-advertised commands. Empty is the historical
	// Claude/filesystem registry; Kimi ACP entries carry "kimi".
	Provider string `json:"provider,omitempty"`
	// AgentID scopes a project-level asset to the agent whose workDir it was found in;
	// empty means host-level (the runner's default dir or ~/.claude), shared by all agents.
	AgentID string `json:"agentId,omitempty"`
	// Builtin marks a name the Claude CLI registers itself (built-in skill, plugin skill,
	// namespaced command), learned from its init handshake rather than found on disk.
	// Composers list these after the user's own assets.
	Builtin bool `json:"builtin,omitempty"`
}

type ModelCatalog struct {
	Codex       []ModelInfo `json:"codex,omitempty"`
	Claude      []ModelInfo `json:"claude,omitempty"`
	Kimi        []ModelInfo `json:"kimi,omitempty"`
	OpenCode    []ModelInfo `json:"opencode,omitempty"`
	Antigravity []ModelInfo `json:"antigravity,omitempty"`
	Dsh         []ModelInfo `json:"dsh,omitempty"`
	Cursor      []ModelInfo `json:"cursor,omitempty"`
	Grok        []ModelInfo `json:"grok,omitempty"`
	Pi          []ModelInfo `json:"pi,omitempty"`
}

type ModelInfo struct {
	Value                 string   `json:"value"`
	Label                 string   `json:"label"`
	Priority              *int     `json:"priority,omitempty"`
	ContextWindow         int      `json:"contextWindow,omitempty"`
	ReasoningLevels       []string `json:"reasoningLevels,omitempty"`
	DefaultReasoningLevel string   `json:"defaultReasoningLevel,omitempty"`
	ServiceTiers          []string `json:"serviceTiers,omitempty"`
	// The permission modes this model accepts, probed from the CLI that will run it rather than
	// kept in a table the clients hand-maintain (shared's AUTO_CAPABLE_CLAUDE_MODELS, which this
	// demotes to a fallback). Nil means this runner could not say — a probe that failed, or a CLI
	// too old to answer — and the clients keep their fallback for that model rather than reading
	// silence as "no". Deliberately not narrowed by this machine's root-ness: that is a property
	// of the runner, reported separately as runsAsRoot.
	PermissionModes []string `json:"permissionModes,omitempty"`
	// How many trusted probe readings in a row have found this model without Auto. Runner-side
	// only (never sent): carryOverModelCapabilities withdraws Auto only once it reaches
	// claudeAutoWithdrawReadings.
	autoMissStreak int
	// Whether this model has the runtime's fast lane. A pointer for the same reason: nil is "could
	// not say" and false is "asked, and it does not", which the clients must tell apart.
	FastMode *bool `json:"fastMode,omitempty"`
	// Every setting the model takes beside its name, as the runtime lists them: Cursor CLI's effort,
	// context size, fast lane and thinking (cursor_models.go). Absent for a runtime that lists none.
	Parameters []ModelParameter `json:"parameters,omitempty"`
}

// SecretGrantRef is one owner-request secret a heartbeat says this runner may hold: its id and when it ends. The value
// is never in a heartbeat; the runner fetches it (Transport.fetchSecretGrant).
type SecretGrantRef struct {
	ID        string `json:"id"`
	ExpiresAt string `json:"expiresAt"`
}

// ModelParameter is one setting a model takes, with the values it accepts and the one it starts on.
// ID is what selects it, and is the model's own: one model's effort is `effort`, another's
// `reasoning_effort`.
type ModelParameter struct {
	ID       string                `json:"id"`
	Label    string                `json:"label"`
	Category string                `json:"category,omitempty"`
	Default  string                `json:"default,omitempty"`
	Values   []ModelParameterValue `json:"values"`
}

type ModelParameterValue struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type HeartbeatResponse struct {
	CancelSessionIDs []string `json:"cancelSessionIds"`
	// KeepWorkSessionIDs are those of CancelSessionIDs whose end is a coordinator handing over: the session ends,
	// but its running SubAgent runs and bg_run jobs are left to end by themselves (session_keep_work.go). Absent
	// from an older control plane, which reads as none.
	KeepWorkSessionIDs []string `json:"keepWorkSessionIds,omitempty"`
	// Machine switches between online runners of the same workspace (session-machine-move/v1).
	SessionMoveRequests []SessionMoveCommand `json:"sessionMoveRequests,omitempty"`
	// The owner-request secrets this runner may hold (secret_store.go), sent only to a runner that declares
	// owner-secret/v1. A POINTER because only a present list states anything: absent (an older control plane, or an
	// answer that reconciled nothing) removes nothing, and [] means hold nothing.
	SecretGrants *[]SecretGrantRef `json:"secretGrants,omitempty"`
	// Grants of this runner the control plane is removing: each is removed here if held, and reported removed either
	// way. Absent means none.
	SecretGrantsRemoving []string `json:"secretGrantsRemoving,omitempty"`
	// LeaseLostSessionIDs is process-fence loss, not durable user cancellation.
	// The runner detaches the exact supervisor epoch advertised by this heartbeat;
	// a delayed response cannot cancel a replacement with the same session id.
	LeaseLostSessionIDs []string `json:"leaseLostSessionIds,omitempty"`
	// ReleasedSessionIDs are those of LeaseLostSessionIDs the control plane released because a replacement run took
	// their place (session-released-v1): not a takeover by a newer process, so nothing else will touch their checkout.
	// The runner WIP-commits each one's checkout onto its branch, then detaches, still without finalizing. Absent from
	// an older control plane, and from any answer to a runner that does not declare the capability, which reads as none.
	ReleasedSessionIDs []string `json:"releasedSessionIds,omitempty"`
	// AttachSessionIDs are open sessions of this runner a supervisor is needed for (a Merge, a Commit or an end to run,
	// a turn in flight, …) that the beat did not name supervised, at most 200, sent to a runner that declares
	// session-attach/v1 on a full reconcile (docs/design/runner-sync-at-scale.md §5.3). The claim loop attaches each
	// by id (sessionAttachments). Level-triggered: every full answer names a session until a beat names it supervised.
	AttachSessionIDs []string `json:"attachSessionIds,omitempty"`
	// Server-authoritative max-concurrent (the editable DB value). 0 from an older
	// control plane that doesn't send it — the runner keeps its current value then.
	MaxConcurrent int `json:"maxConcurrent"`
	// Extra sessions on demand. Nil from an older control plane, zero disables burst admission.
	BurstConcurrent *int `json:"burstConcurrent,omitempty"`
	// Branch merges the user requested for sessions this runner ran: merge each one's
	// branch into the repo's main, then POST the outcome to /merge-result. Omitted by
	// older control planes (the field is simply absent → no merges).
	MergeRequests []MergeCommand `json:"mergeRequests,omitempty"`
	// Commits the user requested for live sessions: commit each one's uncommitted worktree
	// changes onto its branch, then POST the outcome to /commit-result. Omitted by older
	// control planes (absent → no commits).
	CommitRequests []CommitCommand `json:"commitRequests,omitempty"`
	// Legacy assistant artifacts to upload from this runner's per-session uploads dir.
	ArtifactRequests []ArtifactCommand `json:"artifactRequests,omitempty"`
	// An interactive `claude auth login` the user drove from the web: `start` to launch it (we
	// reply with the URL to approve), then `code` carrying what they pasted back. Nil on older
	// control planes, and whenever no sign-in is in flight for this runner.
	LoginRequest *LoginCommand `json:"loginRequest,omitempty"`
	// A Codex account slot the user asked to remove from the web. Nil on older control planes, and
	// whenever no removal is in flight for this runner. Only a runner that declares
	// codex-account-remove/v1 is ever handed one: a runner that ignored it would leave a slot the
	// page has already said goodbye to.
	CodexAccountRemoveRequest *AccountRemoveCommand `json:"codexAccountRemoveRequest,omitempty"`
	// AccountRemoveRequest is the same request naming its engine: what the control plane sends for
	// every engine whose accounts this runner can remove, including Codex. The codex-named field
	// above stays for a control plane older than accounts-per-engine.
	AccountRemoveRequest *AccountRemoveCommand `json:"accountRemoveRequest,omitempty"`
	// ClaudeAccountSwapRequest makes an added Claude account the Default (claude-account-swap/v1,
	// docs/claude-default-swap-contract.md §5): redelivered on every heartbeat while the swap is pending.
	ClaudeAccountSwapRequest *ClaudeAccountSwapCommand `json:"claudeAccountSwapRequest,omitempty"`
	// An engine CLI the user asked to install from the web. Nil on older control planes, and
	// whenever no install is in flight for this runner.
	InstallRequest *InstallCommand `json:"installRequest,omitempty"`
	// Agent working directories to stat before the next heartbeat; answered via
	// HeartbeatRequest.AgentDirProbes. Absent on older control planes → nothing to probe.
	AgentDirs []AgentDirTarget `json:"agentDirs,omitempty"`
	// The GitHub workspaces to clone (clone_workdir.go), to a runner that declares clone-workdir/v1: every one of
	// this runner's that is PENDING or CLONING. A POINTER because only a present list states anything: absent (an
	// older control plane, or an answer that reconciled nothing) stops nothing.
	CloneRequests *[]CloneRequest `json:"cloneRequests,omitempty"`
	// The conditions whose probes this runner runs (condition_probe.go), to a runner that declares condition-probe/v1.
	// A POINTER because only a present list states anything: absent stops nothing, and a probe left out of a present
	// list (empty included) stops.
	ConditionProbes *[]ConditionProbe `json:"conditionProbes,omitempty"`
	// A "clean up this checkout" the user asked for after seeing it reported wedged. Nil on older
	// control planes and whenever no repair is in flight. Redelivered until we report an outcome.
	RepoCleanupRequest *RepoCleanupCommand `json:"repoCleanupRequest,omitempty"`
	// A fenced on-demand sweep of this runner's session checkouts. Redelivered until its result is
	// accepted; the relay deduplicates it by OperationID and retries an unacknowledged result.
	WorktreeReclaimRequest *WorktreeReclaimCommand `json:"worktreeReclaimRequest,omitempty"`
	// Main checkout reads and actions (docs/main-checkout-git-contract.md §10), each handed out
	// once and answered at /runner/main-checkout/:id/{snapshot,result}. Only to a runner that
	// declares main-checkout-git/v1.
	MainCheckoutRequests []MainCheckoutRunnerRequest `json:"mainCheckoutRequests,omitempty"`
	// Re-read the runtime CLIs' model lists now instead of waiting for our own periodic pass.
	// Handed over once and cleared there, not redelivered: the refreshed catalog we report on a
	// later heartbeat is the only outcome there is. False/absent on older control planes.
	RefreshModelCatalog bool `json:"refreshModelCatalog,omitempty"`
	// Check for a runner release now — the owner's "Update Runner Now" — instead of at the next
	// periodic check. The same check behind the same turn gate: a turn in flight still defers the
	// update, which SelfUpdate then reports as waitingForIdle. Handed over once and cleared, like
	// RefreshModelCatalog: the outcome is what later heartbeats report. False/absent on older
	// control planes.
	CheckSelfUpdate bool `json:"checkSelfUpdate,omitempty"`
	// The owner's Clear saved logins: stop the browser and delete its profile (browserSupervisor.ClearProfile). Handed
	// over once and cleared, like CheckSelfUpdate; sent only to a runner that declares browser-clear/v1. The answer is
	// the browser report's profileClearedAt on the beats that follow.
	ClearBrowserProfile bool `json:"clearBrowserProfile,omitempty"`
	// A session's browser_open: start the browser if it is not running and open URL in it, unless another session
	// than SessionID holds the lease (browser_open.go, handleBrowserOpen). Handed over once and cleared, like
	// ClearBrowserProfile; sent only to a runner that declares browser-open/v1.
	OpenBrowser *BrowserOpenCommand `json:"openBrowser,omitempty"`
	// The account's other runners' sign-ins the owner chose to finish in this runner's browser
	// (login_cloud_browser.go): the whole list on every beat, an empty one included, to a runner that declares
	// login-cloud-browser/v1. Nil: the control plane says nothing, and nothing changes.
	CloudBrowserSignIns *[]CloudBrowserSignIn `json:"cloudBrowserSignIns,omitempty"`
	// The control plane takes a claim scoped to named sessions (GET /runner/sessions/claim?drainScope=):
	// a pool draining for an update claims only for sessions whose engine is running a turn here
	// (drainClaimScope). False/absent on older control planes, which would ignore the scope, so the
	// runner claims nothing while it drains, as before.
	DrainScopedClaims bool `json:"drainScopedClaims,omitempty"`
	// CapacityClaims: the control plane takes a full runner's claim scope (GET /runner/sessions/claim?fullScope=) and
	// takes back a claim the runner cannot start (return-slot reason runner_full). Said on every answer; absent from older
	// control planes, which hand out claims as before, and a claim the runner cannot start then waits for its slot.
	CapacityClaims bool `json:"capacityClaims,omitempty"`
	// PersonWaiting: a session a person is waiting on (their message from the app or Feishu, or a conversation they
	// opened there that has not run) is queued for this runner. The pool keeps its next free slot for a claim rather
	// than hand it to a queued SubAgent, until a claim is answered (sessionPool.holdForPerson). Said on every answer and
	// only when true; absent from an older control plane, which leaves the SubAgent queue as it was.
	PersonWaiting bool `json:"personWaiting,omitempty"`
	// SessionReleaseV1: this server's operator says every replica serves the session-release protocol (the apiserver's
	// switch ORBIT_SESSION_RELEASE_V1), so this runner may report a failed turn and the release separately
	// (session_release.go). Absent from an older control plane and while the switch is off: declared on nothing.
	SessionReleaseV1 bool `json:"sessionReleaseV1,omitempty"`
	// The owner's Later (RFC3339): stop draining for the waiting release now and put it off until
	// this time, then wait for idle again under a fresh deferral limit (selfUpdateGate.postpone).
	// Handed over once and cleared, like CheckSelfUpdate; sent only to a runner that declares
	// self-update-postpone/v1. Empty on older control planes.
	PostponeSelfUpdateUntil string `json:"postponeSelfUpdateUntil,omitempty"`
	// The owner's Update Now: install the waiting release now, interrupting the turns in flight
	// (selfUpdateGate.updateNow). Handed over once and cleared, like CheckSelfUpdate; sent only to a
	// runner that declares self-update-now/v1. False on older control planes.
	SelfUpdateNow bool `json:"selfUpdateNow,omitempty"`
	// A working directory to report local Claude Code history for, answered by POSTing
	// /runner/claude-history-result. Handed over once rather than redelivered: the form that asked
	// is waiting on a person, and a retype asks again. Nil on older control planes and whenever
	// nobody is asking.
	ClaudeHistoryRequest *ClaudeHistoryCommand `json:"claudeHistoryRequest,omitempty"`
	// A path to report what is there, answered by POSTing /runner/dir-probe-result (dir_probe.go).
	// Handed over once, as ClaudeHistoryRequest is. Nil on older control planes and whenever nobody
	// is asking.
	DirProbeRequest *DirProbeCommand `json:"dirProbeRequest,omitempty"`
	// The guide's checks to collect, answered by POSTing /runner/guide-probe-result (guide_probe.go). Handed
	// over once, as DirProbeRequest is, and only to a runner that declares guide-probe/v1.
	GuideProbeRequest *GuideProbeCommand `json:"guideProbeRequest,omitempty"`
	// This machine's free-space floor in MB (Runner.minFreeDiskMb), which the worktree sweep
	// reclaims checkouts against. A POINTER because absence is a value, not silence: a machine
	// with no floor configured sends null, an older control plane sends nothing, and both mean
	// "no gate" — so nil replaces the last value rather than preserving it. Contrast
	// MaxConcurrent, where 0 is not a legal setting and therefore does mean "no news".
	MinFreeDiskMb *int `json:"minFreeDiskMb,omitempty"`
	// The storage budget this machine's checkouts are held to when that is not its disk: a Docker
	// managed runner's volume, as the channel that enforces the volume's limit last measured it
	// (docs/session-checkout-storage-design.md §5). With one, the worktree sweep judges free space
	// against it and its floor instead of MinFreeDiskMb (checkoutStorage.judge). Absence replaces,
	// as MinFreeDiskMb's does: nil is no budget and the sweep's rule as it was, so every answer that
	// states the floor states the budget too, the link's quiet answer included. Nil from older
	// control planes and for every runner the control plane has no measurement for.
	StorageBudget *StorageBudget `json:"storageBudget,omitempty"`
	// The one Codex rate-limit reset step claimed for this process
	// (docs/codex-rate-limit-reset-contract.md §6). Nil from older control planes and whenever no
	// operation is claimed for it; nothing acts on it until this binary declares
	// codex-rate-limit-reset-v1. A protocol version 2 command names its account slot (AccountSlot,
	// contract v2 §12) and is sent only to a binary that declares codex-rate-limit-reset-v2.
	CodexRateLimitResetRequest *CodexRateLimitResetCommand `json:"codexRateLimitResetRequest,omitempty"`
	// Integration jobs this process has just been handed: the platform's own git work, putting a
	// task's branch onto its project's integration line
	// (docs/project-integration-line-contract.md §2.3). Each entry is already RUNNING in the
	// control plane, claimed for this leaseOwner — the claim is what serialises them, so a job
	// named here is nobody else's to do. Nil from older control planes and whenever this beat
	// claimed nothing; nothing acts on it until this binary declares integration-job/v1.
	IntegrationJobs []IntegrationJobCommand `json:"integrationJobs,omitempty"`
	// Repository operations this process has just claimed: the wiki's pipelines run on the server,
	// which holds no repository, so a step that needs to know what the repository says asks this
	// machine (docs/wiki-server-execution-design.md §7). Each entry is already RUNNING in the
	// control plane, claimed for this leaseOwner. At most two per beat. Nil from older control
	// planes and whenever this beat claimed nothing; nothing acts on it until this binary declares
	// wiki-repo-op/v1.
	WikiRepoOps []WikiRepoOpCommand `json:"wikiRepoOps,omitempty"`
	// Cursor API keys somebody is waiting to have checked, each handed over once (cursor_key_check.go).
	// Nil from older control planes, and from any that has not heard this binary declare
	// cursor-key-check/v1.
	CursorKeyChecks []CursorKeyCheckCommand `json:"cursorKeyChecks,omitempty"`
	// ManagedSleep: the manager is draining this managed instance to sleep (managed_sleep.go). Nil
	// from older control planes and for every other runner; nothing acts on it unless this process is
	// a managed instance.
	ManagedSleep *ManagedSleepRequest `json:"managedSleep,omitempty"`
	// The owner's Check again (docs/claude-region-check-contract.md §7): check where Claude's
	// connection to Anthropic comes out now, once per RequestedAt (claude_region.go). Repeated on every
	// response until the control plane records a check made at or after it. Nil on older control
	// planes and whenever nobody is asking.
	RegionCheckRequest *ClaudeRegionCheckRequest `json:"regionCheckRequest,omitempty"`
	// Remote SubAgent runs this runner is the target of (docs/subagent-design.md §10.2, §10.3): the ones to claim,
	// and the ones to stop because their parent session stopped them or ended (subagent_remote.go). Absent when
	// there are none, and from older control planes.
	RemoteSubagentRuns []string `json:"remoteSubagentRuns,omitempty"`
	StopSubagentRunIDs []string `json:"stopSubagentRunIds,omitempty"`
	// The bg_run jobs the session's owner asked to stop from the app (background_owner_stop.go), listed
	// on every answer while the job still runs here. Sent only to a runner that declares bg-owner-stop/v1;
	// absent when there are none, and from older control planes.
	StopBackgroundJobs []BgJobStopCommand `json:"stopBackgroundJobs,omitempty"`

	// A missing list leaves the last answer in force. An empty list removes all entries.
	PreviewMounts []previewMount `json:"previewMounts"`
	// The snapshots this runner's open forked tasks start from (docs/task-fork-from-session-design.md
	// §2.6): the keep-alive refs whose snapshot is not listed are this runner's to delete (forkRefGC). A
	// POINTER because only a present list states anything: absent (an older control plane, a quiet link
	// beat, a read that failed) deletes nothing. Sent only to a runner that declares task-fork/v1.
	ForkSnapshotsOpen *[]string `json:"forkSnapshotsOpen,omitempty"`
}

// StorageBudget is the storage a runner's checkouts may take where statfs cannot say: a Docker local
// volume is a directory on the host's disk, so statfs inside the container reports the host's free
// space, while the channel stops the container once the volume holds more than its limit
// (VOLUME_OVER_LIMIT). The sweep reads free space as LimitBytes − UsageBytes, plus the bytes of the
// checkouts it began removing after MeasuredAt, and never more than statfs reports.
type StorageBudget struct {
	// LimitBytes is the most the volume may hold.
	LimitBytes int64 `json:"limitBytes"`
	// UsageBytes is what it held when measured, as Docker's GET /system/df sizes a volume: apparent
	// sizes, each inode once.
	UsageBytes int64 `json:"usageBytes"`
	// MeasuredAt is when that measurement finished, RFC 3339, by the clock of the host the volume is
	// on, which the container shares. A checkout this runner began removing after it is still in
	// UsageBytes; one it began removing before it is not, or not all of it.
	MeasuredAt string `json:"measuredAt"`
	// FloorBytes is the free space below which the sweep reclaims checkouts. Zero is no floor.
	FloorBytes int64 `json:"floorBytes"`
}

// ClaudeRegionCheckRequest mirrors @orbit/shared: when the owner asked for a region check, ISO 8601.
type ClaudeRegionCheckRequest struct {
	RequestedAt string `json:"requestedAt"`
}

// WikiRepoOpCommand mirrors @orbit/shared: one claimed repository operation — what to read, at which
// commit, in which checkout, under the lease its result is fenced to (contract `repoOps`, design §7).
type WikiRepoOpCommand struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	// Echoed back on every renewal, fragment and result; a write under a generation that has moved is
	// refused STALE_CLAIM, which is how a takeover retires the process it took over from.
	ClaimGeneration int64  `json:"claimGeneration"`
	LeaseOwner      string `json:"leaseOwner"`
	// The checkout to read, as the workspace stores it; `~` is expanded here.
	WorkDir string `json:"workDir"`
	// The space's repository as it is recorded, for the check every operation makes before it reads.
	RepoURLNorm   string `json:"repoUrlNorm"`
	RootCommitSha string `json:"rootCommitSha"`
	// What the kind reads: a read's items, a diff's two commits, a snapshot's skip sha.
	Input map[string]interface{} `json:"input"`
}

// WikiRepoOpProgressRequest is the lease renewal of a long operation (POST
// /runner/wiki/repo-ops/:id/progress).
type WikiRepoOpProgressRequest struct {
	ClaimGeneration int64  `json:"claimGeneration"`
	LeaseOwner      string `json:"leaseOwner"`
}

// WikiRepoOpFragmentRequest carries one piece of a snapshot too large for one request body (POST
// /runner/wiki/repo-ops/:id/fragments). The server reassembles the pieces by ordinal, hashes the whole
// and compares it with the digest the result names.
type WikiRepoOpFragmentRequest struct {
	ClaimGeneration int64  `json:"claimGeneration"`
	LeaseOwner      string `json:"leaseOwner"`
	Sha             string `json:"sha"`
	Index           int    `json:"index"`
	Total           int    `json:"total"`
	Content         string `json:"content"`
}

// WikiRepoOpFragmentResponse is the running count of staged pieces; informational, never a receipt.
type WikiRepoOpFragmentResponse struct {
	Accepted bool `json:"accepted"`
	Received int  `json:"received"`
}

// WikiRepoOpResultRequest is what one repository operation came to (POST
// /runner/wiki/repo-ops/:id/result).
type WikiRepoOpResultRequest struct {
	ClaimGeneration int64                  `json:"claimGeneration"`
	LeaseOwner      string                 `json:"leaseOwner"`
	State           string                 `json:"state"`
	Result          map[string]interface{} `json:"result,omitempty"`
	Error           string                 `json:"error,omitempty"`
	// Why a failure failed (contract `repoOps.reasons`), beside the words in Error; absent when it is none of them.
	Reason string `json:"reason,omitempty"`
}

// WikiRepoOpResultResponse says whether the result was taken; a 409 means this process's claim had
// already moved on and it must stop.
type WikiRepoOpResultResponse struct {
	Accepted bool   `json:"accepted"`
	State    string `json:"state"`
}

// IntegrationJobCommand mirrors @orbit/shared: one claimed integration job, carrying everything
// the runner needs to do it without reading the control plane's database — the three refs, the
// checkout to borrow, the checks to run on the combined tree, and the lease its result is fenced
// to (docs/project-integration-line-contract.md §2.3).
type IntegrationJobCommand struct {
	JobID string `json:"jobId"`
	Kind  string `json:"kind"`
	// Echoed back on every progress and result; a report under a generation that has moved is
	// refused STALE_CLAIM, which is how a takeover retires the process it took over from.
	ClaimGeneration string `json:"claimGeneration"`
	LeaseOwner      string `json:"leaseOwner"`
	// The checkout this job borrows. The throwaway worktree is made beside it and removed after.
	WorkDir      string `json:"workDir"`
	RemoteName   string `json:"remoteName"`
	RefAuthority string `json:"refAuthority"`
	TargetRef    string `json:"targetRef"`
	UpstreamRef  string `json:"upstreamRef"`
	SourceRef    string `json:"sourceRef"`
	// The anchor a rebase replays from, when the source session recorded one.
	SessionBaseSha string `json:"sessionBaseSha,omitempty"`
	// A promotion's frozen source: the exact commit the owner is being asked about (§3.4 M-S1).
	// Empty for a LAND_TASK, which takes whatever its task branch holds now, and empty for a
	// TASK_BRANCH candidate's first check, which resolves the source ref and reports what it found.
	SourceSha string `json:"sourceSha,omitempty"`
	// Which kind of source a promotion is, because the two land differently (M6): PROJECT_BRANCH
	// merges the branch onto the upstream as a merge commit, TASK_BRANCH rebases the task onto it
	// and the upstream fast-forwards to the result (appendix A-Q7).
	PromotionSourceKind string `json:"promotionSourceKind,omitempty"`
	// LAND_PROMOTION: the upstream tip the last passing check ran against, and the tree it made.
	// M-S2 and M-S3 compare both — an unmoved upstream must reproduce the same tree, and a moved one
	// must be checked again before anything lands.
	UpstreamShaChecked string `json:"upstreamShaChecked,omitempty"`
	MergeTreeSha       string `json:"mergeTreeSha,omitempty"`
	// LAND_PROMOTION queued by the platform itself rather than the owner's press
	// (§3.3 M-T11). It is authorized onto UpstreamShaChecked and nowhere else: if the upstream has
	// moved, the job merges nothing, checks nothing and reports READY, and the owner is asked
	// (M-T12). Only sent to a process that declared promotionAutomaticLandCapabilityV1.
	Automatic       bool                   `json:"automatic,omitempty"`
	Checks          []IntegrationCheckSpec `json:"checks"`
	CancelRequested bool                   `json:"cancelRequested"`
	// Earlier landings on this job's serial key whose push outcome the control plane could not know
	// (ERROR / PUSH_OUTCOME_UNKNOWN) and that have no receipt yet (J12). After its fetch the runner
	// asks git whether each one's tested commit is already an ancestor of the target, and reports
	// which are. An older runner ignores the field; the control plane then leaves those results to
	// a coordinator as it always did.
	UnknownPushes []IntegrationUnknownPush `json:"unknownPushes,omitempty"`
	// ReportBeforePush is set on a claim made under the v2 progress protocol (§2.2 J-T4): before it
	// pushes, the runner reports phase = PUSH synchronously and waits for the answer. Absent on a
	// legacy claim, whose runner reports the phase best-effort and pushes without asking.
	ReportBeforePush bool `json:"reportBeforePush,omitempty"`
	// ObserveTasks is what an OBSERVE_LANDING looks for (§10.6 O-J2): the tasks the claim found
	// waiting to be observed, each with the commit its work was delivered as. Absent on every other
	// kind. TargetRef and SourceRef both name the integration line on such a job.
	ObserveTasks []IntegrationObserveTask `json:"observeTasks,omitempty"`
	// LandVia is how a LAND_TASK or LAND_PROMOTION reaches its target (docs/design/protected-branch-landing.md §3):
	// PUSH, PULL_REQUEST or PUSH_AS_ME, fixed when the control plane handed the attempt out. Sent only to a runner
	// that declared integrationPullRequestCapabilityV1; empty, the target is pushed as it always was.
	LandVia string `json:"landVia,omitempty"`
	// LandingRef is the branch the tested commit goes to when GitHub refuses the target because of the branch's
	// rules: refs/heads/orbit/land/<landing session id> (§4.1).
	LandingRef string `json:"landingRef,omitempty"`
	// LandingRefSha is what Orbit last pushed to LandingRef, the landing push's lease; empty when it pushed none.
	LandingRefSha string `json:"landingRefSha,omitempty"`
	// PullRequestOpen says the landing subject's pull request is open: the target is not tried, only the landing
	// branch is pushed, and a commit already there with the tested tree on the same base is reused (§9 item 2).
	PullRequestOpen bool `json:"pullRequestOpen,omitempty"`
	// Agent-First Landing Phase 1 primitives (docs/design/agent-first-landing.md §7.1):
	// PREPARE_CANDIDATE, LANDING_STEP_SHELL, and LAND_CANDIDATE.
	CandidateID            string                             `json:"candidateId,omitempty"`
	CandidateRef           string                             `json:"candidateRef,omitempty"`
	CandidateSourceCommits []IntegrationCandidateSourceCommit `json:"candidateSourceCommits,omitempty"`
	// RetiredCandidateRefs is a PREPARE_CANDIDATE's list of holding refs of candidates that settled without
	// landing (SUPERSEDED, CANCELLED, DECLINED, FAILED, CONFLICT) and that no job still uses: the runner
	// deletes them beside its own prepare and answers RetiredCandidateRefsDeleted.
	RetiredCandidateRefs []string `json:"retiredCandidateRefs,omitempty"`
	CandidateCommitSha     string                             `json:"candidateCommitSha,omitempty"`
	CandidateTreeSha       string                             `json:"candidateTreeSha,omitempty"`
	PlanStepID             string                             `json:"planStepId,omitempty"`
	ShellStep              *IntegrationShellStepSpec          `json:"shellStep,omitempty"`
	RequireGithubPr        bool                               `json:"requireGithubPr,omitempty"`
	// FastCarry is set on a LAND_CANDIDATE that may carry its candidate onto a target that moved, instead of answering
	// TARGET_MOVED for it to be checked again (landing_fast_carry.go). Sent only to a runner that declared
	// landingFastCarryCapabilityV1.
	FastCarry *IntegrationFastCarryOffer `json:"fastCarry,omitempty"`
	// BaselineSha is the candidate's base commit, sent with a LANDING_STEP_SHELL. When the step's command fails, the
	// job runs it again in the baseline view: the candidate commit still checked out, its files swapped for this
	// commit's tree (docs/landing-agent-first-design.md §3.1). An older control plane sends none, and nothing is re-run.
	BaselineSha string `json:"baselineSha,omitempty"`
	// scratchRoot is where this job stages its throwaway worktree; empty means the runner's
	// worktreesDir. It is never on the wire and no control plane sets it: it exists so a test
	// that runs in parallel — and so cannot set ORBIT_HOME for the whole process — can give each
	// case a root of its own.
	scratchRoot string
	// progressEvery and pushReportBudget shorten the v2 protocol's two timings for a test; zero
	// means the package's constants (integrationProgressEvery, integrationPushReportBudget). They
	// are never on the wire.
	progressEvery    time.Duration
	pushReportBudget time.Duration
	// idleOutputTimeout and hardWallCeiling shorten LANDING_STEP_SHELL's 30m idle-output kill
	// and 3h hard wall-clock ceiling for a test; zero means the package's constants. Never on the wire.
	idleOutputTimeout time.Duration
	hardWallCeiling   time.Duration
	// outputSender uploads one chunk of a check's output (contract §2.2 J-T4's output route). It is
	// set for a v2 claim only, so a legacy claim uploads nothing and keeps the 16 KB result tail it
	// always had. outputEvery and outputChunkBytes shorten the uploader's two timings for a test;
	// zero means the package's constants. outputRedactor is the machine's own secrets, applied to
	// every chunk before it leaves the runner. None of them is on the wire.
	outputSender     integrationOutputSender
	outputEvery      time.Duration
	outputChunkBytes int
	outputRedactor   *integrationOutputRedactor
	// onInterrupted is told when the runner's stop has ended a job that staged a scratch worktree, before
	// that worktree is removed (runIntegrationJobAndReport). Never on the wire.
	onInterrupted func(phase string)
	// stepSandbox is how a sandboxed LANDING_STEP_SHELL reaches its sandbox (landing_step_sandbox.go): the transport's
	// in a runner, a fake in a test. Nil, a sandboxed step fails as SANDBOX_PROVISION_FAILED. Never on the wire.
	stepSandbox landingStepSandbox
	// sandboxPoll shortens the wait between asks for a provisioning sandbox for a test; zero is the package's. Never
	// on the wire.
	sandboxPoll time.Duration
	// attestFastCarry has the control plane record what FastCarry made, under this claim: the transport's in a runner,
	// a fake in a test. Nil, nothing is carried. Never on the wire.
	attestFastCarry func(ctx context.Context, req IntegrationFastCarryAttestRequest) error
}

// IntegrationFastCarryOffer is what a LAND_CANDIDATE needs to carry its candidate onto a target that moved
// (docs/design/parallel-landing-queue.md §1.2).
type IntegrationFastCarryOffer struct {
	// BaseSha is the target commit the candidate was checked on. The repository's rules are read from it, and what the
	// candidate and the target each changed is measured from it.
	BaseSha string `json:"baseSha"`
	// CandidateRef is the holding ref of the candidate a carry makes.
	CandidateRef string `json:"candidateRef"`
}

// IntegrationFastCarryAttestRequest has the control plane record a carried candidate as what this job lands, before
// anything is pushed to the target (POST /runner/integration-jobs/:id/fast-carry-attest).
type IntegrationFastCarryAttestRequest struct {
	ClaimGeneration string `json:"claimGeneration"`
	LeaseOwner      string `json:"leaseOwner"`
	// The target commit the candidate was checked on, and the one it was carried onto.
	FromBaseSha string `json:"fromBaseSha"`
	ToBaseSha   string `json:"toBaseSha"`
	// The candidate that was checked, and what it became.
	FromCandidateCommitSha string                    `json:"fromCandidateCommitSha"`
	FromCandidateTreeSha   string                    `json:"fromCandidateTreeSha"`
	CandidateCommitSha     string                    `json:"candidateCommitSha"`
	CandidateTreeSha       string                    `json:"candidateTreeSha"`
	CandidatePatchDigest   string                    `json:"candidatePatchDigest,omitempty"`
	Proof                  IntegrationFastCarryProof `json:"proof"`
}

// IntegrationFastCarryProof is why the carried candidate needed no new checks, in terms anybody with the repository can
// work out again from the request's commits: which rules were read, what each side changed under them, and that the
// candidate's change is the same on both bases (one digest stands for both).
type IntegrationFastCarryProof struct {
	// ScopesBlobSha is .orbit/landing-scopes.json as it was at fromBaseSha.
	ScopesBlobSha string `json:"scopesBlobSha"`
	// A digest is the SHA-256 of `git diff-tree -r -z --no-renames` between the two commits.
	CandidateScopes       []string `json:"candidateScopes"`
	CandidateFilesChanged int      `json:"candidateFilesChanged"`
	CandidateDeltaDigest  string   `json:"candidateDeltaDigest"`
	UpstreamScopes        []string `json:"upstreamScopes"`
	UpstreamFilesChanged  int      `json:"upstreamFilesChanged"`
	UpstreamDeltaDigest   string   `json:"upstreamDeltaDigest"`
	// UpstreamPaths is the first fastCarryMaxPaths of what the target changed.
	UpstreamPaths []string `json:"upstreamPaths"`
}

// IntegrationCandidateSourceCommit is one source commit/ref a PREPARE_CANDIDATE job merges or rebases
// onto upstreamRef (docs/design/agent-first-landing.md §7.1).
type IntegrationCandidateSourceCommit struct {
	TaskID string `json:"taskId,omitempty"`
	Sha    string `json:"sha"`
	Ref    string `json:"ref,omitempty"`
}

// IntegrationShellStepSpec is the deterministic shell step specification a LANDING_STEP_SHELL job runs
// on candidateCommitSha (docs/design/agent-first-landing.md §6.4, §7.1).
type IntegrationShellStepSpec struct {
	Name             string `json:"name"`
	Command          string `json:"command"`
	Cwd              string `json:"cwd,omitempty"`
	ExpectedExitCode *int   `json:"expectedExitCode,omitempty"`
	// TimeoutSeconds is the step's declared wall-clock ceiling (agent-first-landing.md §7.3): past it the runner stops the
	// step and reports STEP_WALL_TIMEOUT. Zero means the 3-hour default, which is also the most it may be.
	TimeoutSeconds int `json:"timeoutSeconds,omitempty"`
	// Sandbox, when set, runs the command in a fresh sandbox for this claim instead of on this host (§6.4.1). The
	// control plane reads its image and size from the step itself; the runner only needs to know it is one.
	Sandbox *IntegrationShellStepSandbox `json:"sandbox,omitempty"`
}

// IntegrationShellStepSandbox is a SHELL step's sandbox as the plan asked for it (§6.4.1).
type IntegrationShellStepSandbox struct {
	// Kind is "" for Linux, or "macos" or "windows" (landing_step_sandbox_guest.go), which take none of the fields below.
	Kind  string   `json:"kind,omitempty"`
	Image string   `json:"image,omitempty"`
	CPU   *float64 `json:"cpu,omitempty"`
	// Tree is how the candidate's tree reaches the sandbox: "" or "copy" copies it into /work, "mount" serves this
	// runner's checkout of it at /mnt/worktree (landing_step_sandbox_mount.go).
	Tree string `json:"tree,omitempty"`
}

// LandingStepSandboxRequest asks for the sandbox of the claim it names (POST /runner/integration-jobs/:id/sandbox).
type LandingStepSandboxRequest struct {
	ClaimGeneration string `json:"claimGeneration"`
	LeaseOwner      string `json:"leaseOwner"`
	Fresh           bool   `json:"fresh,omitempty"`
}

// LandingStepSandboxResponse is that claim's sandbox as it stands: asked again until RUNNING or FAILED.
type LandingStepSandboxResponse struct {
	SandboxID string `json:"sandboxId"`
	State     string `json:"state"`
	Failure   string `json:"failure"`
}

// IntegrationObserveTask is one task an OBSERVE_LANDING looks for (§10.6 O-S2): the commit its work
// was delivered as, frozen when it went DONE (O-L4), and the commit that work forked from. BaseSha is
// empty when none was recorded.
type IntegrationObserveTask struct {
	TaskID       string `json:"taskId"`
	DeliveredSha string `json:"deliveredSha"`
	BaseSha      string `json:"baseSha"`
}

// IntegrationObservation is what an OBSERVE_LANDING found for one task (§10.4, §10.6 O-S2), beside the
// commits it was asked about. The two nullable answers are sent as null rather than left out.
type IntegrationObservation struct {
	TaskID       string  `json:"taskId"`
	DeliveredSha string  `json:"deliveredSha"`
	BaseSha      *string `json:"baseSha"`
	OnUpstream   bool    `json:"onUpstream"`
	// Null on a MAIN line, where the integration line is the upstream itself.
	OnIntegrationLine *bool `json:"onIntegrationLine"`
	Empty             bool  `json:"empty"`
	// git cherry's answer; null when this machine does not have base..delivered.
	FullyApplied *bool `json:"fullyApplied"`
}

// IntegrationUnknownPush is one earlier landing the control plane could not read the push outcome
// of, as its command names it (J12): the job, and the commit that job tested and would have pushed.
type IntegrationUnknownPush struct {
	JobID     string `json:"jobId"`
	TestedSha string `json:"testedSha"`
}

// IntegrationUnknownPushCheck is that same landing after the runner asked git: landed is whether the
// tested commit is now an ancestor of the target. Only a sha git could answer for is reported, so an
// absent entry means "cannot tell", never "not landed".
type IntegrationUnknownPushCheck struct {
	JobID  string `json:"jobId"`
	Landed bool   `json:"landed"`
}

// IntegrationCheckSpec is one command to run on the combined tree before anything is pushed.
type IntegrationCheckSpec struct {
	Name             string `json:"name"`
	Command          string `json:"command"`
	ExpectedExitCode int    `json:"expectedExitCode"`
	TimeoutSeconds   int    `json:"timeoutSeconds"`
}

// IntegrationCheckResult is what one check came to. ExitCode is nil when the command never
// produced one — it could not start, or its budget killed it.
type IntegrationCheckResult struct {
	TreeSha string   `json:"treeSha,omitempty"`
	Scope   string   `json:"scope,omitempty"`
	Skipped string   `json:"skipped,omitempty"`
	Files   []string `json:"files,omitempty"`
	// Reason is why a TASK_EXEMPT landing check was not run (§12.15 P-C2).
	Reason           string `json:"reason,omitempty"`
	Name             string `json:"name"`
	Command          string `json:"command"`
	ExpectedExitCode int    `json:"expectedExitCode"`
	ExitCode         *int   `json:"exitCode"`
	TimedOut         bool   `json:"timedOut"`
	Killed           bool   `json:"killed,omitempty"`
	DurationMs       int64  `json:"durationMs"`
	OutputTail       string `json:"outputTail"`
	// Baseline is the same command run again in the baseline view, set only on a LANDING_STEP_SHELL whose command
	// exited with the wrong code and whose command named a base (BaselineSha). The control plane compares the two runs.
	Baseline *IntegrationCheckBaseline `json:"baseline,omitempty"`
}

// IntegrationCheckBaseline is a failed landing step's command run again with the base commit's files under the
// candidate's HEAD (docs/landing-agent-first-design.md §3.1). Error says why there is no run to compare, and then
// nothing else is set.
type IntegrationCheckBaseline struct {
	BaseSha    string `json:"baseSha"`
	ExitCode   *int   `json:"exitCode,omitempty"`
	DurationMs int64  `json:"durationMs,omitempty"`
	OutputTail string `json:"outputTail,omitempty"`
	Error      string `json:"error,omitempty"`
}

// IntegrationJobProgressRequest renews the lease and says which step the job reached.
//
// Everything past the fence is optional and is what a v2 claim adds (§2.2 J-T4): the named sub-step,
// the round inside this claim, the check in flight, and how idle and how large that step's output
// is. A legacy claim sends the first three and is served exactly as it always was.
type IntegrationJobProgressRequest struct {
	ClaimGeneration string `json:"claimGeneration"`
	LeaseOwner      string `json:"leaseOwner"`
	Phase           string `json:"phase"`
	// Step is the named sub-step beside Phase: WAITING_LOCAL_LOCK inside FETCH, PREPARE inside CHECK.
	Step string `json:"step,omitempty"`
	// Round is which round inside this claim, from 1: a landing may retry its push onto a moved target.
	Round int `json:"round,omitempty"`
	// Check is the check in flight, while one is.
	Check *IntegrationJobCurrentCheck `json:"check,omitempty"`
	// OutputIdleMs is how long the current step's output has been idle; the control plane writes
	// output_moved_at as its own receive instant minus this. Absent is "not measured".
	OutputIdleMs *int64 `json:"outputIdleMs,omitempty"`
	// OutputBytes is how much output this step has produced so far.
	OutputBytes *int64 `json:"outputBytes,omitempty"`
	// The upstream moved under a confirmed promotion, so the merge and the checks are being redone
	// on the new tip (§3.3 M-T7). Nil on every other report.
	UpstreamMoved *IntegrationUpstreamMoved `json:"upstreamMoved,omitempty"`
	// The synchronous PUSH report's facts (J12): the commit about to be pushed, the tree it carries,
	// the commit it replays or merges into it, and the target tip it expects. The control plane
	// records them on the row while the claim still holds it, so a job whose push outcome later
	// becomes unknown leaves the next landing on its serial key enough to check — and, if the push
	// did happen, to write the receipt it never got to report. Nil on every other report.
	TestedSha       string `json:"testedSha,omitempty"`
	TestedTreeSha   string `json:"testedTreeSha,omitempty"`
	SourceSha       string `json:"sourceSha,omitempty"`
	TargetShaBefore string `json:"targetShaBefore,omitempty"`
}

// IntegrationJobOutputCheck is the check a chunk of output belongs to (contract §2.2 J-T4's output
// route): its name and its position in the run, from 1.
type IntegrationJobOutputCheck struct {
	Name  string `json:"name"`
	Index int    `json:"index"`
}

// IntegrationJobOutputRequest is one chunk of a running check's combined output, uploaded as it is
// written. Only a v2 claim uploads; seq numbers the chunks of one check from 0, so a chunk sent
// twice is the chunk already stored. Text is redacted before it leaves the machine.
type IntegrationJobOutputRequest struct {
	ClaimGeneration string                    `json:"claimGeneration"`
	LeaseOwner      string                    `json:"leaseOwner"`
	Check           IntegrationJobOutputCheck `json:"check"`
	Seq             int                       `json:"seq"`
	Text            string                    `json:"text"`
}

// IntegrationJobOutputResponse says the chunk was taken (or was already stored under its seq).
type IntegrationJobOutputResponse struct {
	Accepted bool `json:"accepted"`
}

// IntegrationJobCurrentCheck is the check a v2 claim is running, as its progress reports name it
// (§2.1, §2.2 J-T4). The job row's Checks holds finished results; this is the check in flight.
type IntegrationJobCurrentCheck struct {
	Name          string `json:"name"`
	Index         int    `json:"index"`
	Count         int    `json:"count"`
	BudgetSeconds int    `json:"budgetSeconds"`
	StartedAt     string `json:"startedAt"`
}

// IntegrationJobProgressResponse is the renewal's answer, and the stop signal in the other
// direction (§2.2 J-T4): a v2 runner that reads CancelRequested kills the check's process group,
// pushes nothing and reports CANCELLED. A 409 STALE_CLAIM / ALREADY_FINAL or a 404 is the same
// signal with no answer left to report into.
type IntegrationJobProgressResponse struct {
	Accepted        bool `json:"accepted"`
	CancelRequested bool `json:"cancelRequested"`
}

// IntegrationUpstreamMoved is the two tips of that move, for a reader of the timeline.
type IntegrationUpstreamMoved struct {
	From string `json:"from"`
	To   string `json:"to"`
	// Commits is how many commits the upstream gained between them. Counted here because the
	// commits are in this machine's repository and nowhere else; omitted when git could not answer,
	// which a reader shows as "it moved" rather than as a count of zero.
	Commits int `json:"commits,omitempty"`
}

// IntegrationJobReleaseRequest hands a claimed job back (§2.2 J-T11): the claim it gives up.
type IntegrationJobReleaseRequest struct {
	ClaimGeneration string `json:"claimGeneration"`
	LeaseOwner      string `json:"leaseOwner"`
}

// IntegrationJobReleaseResponse says whether the job went back to the queue; when it did not, State is
// what it ended as instead (CANCELLED: somebody had asked it to stop).
type IntegrationJobReleaseResponse struct {
	Released bool   `json:"released"`
	State    string `json:"state"`
}

// IntegrationJobResultRequest is what the job came to, with everything a reader needs to check
// that what landed is what was tested.
type IntegrationJobResultRequest struct {
	BaselineRed     bool   `json:"baselineRed,omitempty"`
	ClaimGeneration string `json:"claimGeneration"`
	LeaseOwner      string `json:"leaseOwner"`
	State           string `json:"state"`
	Phase           string `json:"phase,omitempty"`
	SourceSha       string `json:"sourceSha,omitempty"`
	TargetShaBefore string `json:"targetShaBefore,omitempty"`
	UpstreamSha     string `json:"upstreamSha,omitempty"`
	MainSyncSha     string `json:"mainSyncSha,omitempty"`
	TestedSha       string `json:"testedSha,omitempty"`
	TestedTreeSha   string `json:"testedTreeSha,omitempty"`
	LandedSha       string `json:"landedSha,omitempty"`
	LandedTreeSha   string `json:"landedTreeSha,omitempty"`
	AheadOfUpstream *int   `json:"aheadOfUpstream,omitempty"`
	// With NOTHING_TO_LAND: whether the source tip is an ancestor of the upstream, as this runner
	// measured it. Absent on every other answer, which the control plane reads as "not measured".
	SourceOnUpstream *bool `json:"sourceOnUpstream,omitempty"`
	// With NOTHING_TO_LAND: true when the branch carried commits of its own and the rebase found every
	// one of them already in the base, false when it carried none. Absent on every other answer, and
	// from an older runner, which the control plane reads as "not measured".
	SourceFullyApplied *bool                    `json:"sourceFullyApplied,omitempty"`
	FilesChanged       *int                     `json:"filesChanged,omitempty"`
	// With PREPARE_CANDIDATE READY: repo-relative changed file paths, git diff --stat, and bounded
	// redacted git diff --unified=3 --no-color excerpt between baseSha and candidateCommitSha.
	ChangedPaths         []string `json:"changedPaths,omitempty"`
	DiffStat             string   `json:"diffStat,omitempty"`
	DiffExcerpt          string   `json:"diffExcerpt,omitempty"`
	CandidatePatchDigest string   `json:"candidatePatchDigest,omitempty"`
	// With PREPARE_CANDIDATE, whatever its state: the command's RetiredCandidateRefs that are gone from the
	// remote after this job, deleted now or already absent. The control plane never names them again.
	RetiredCandidateRefsDeleted []string `json:"retiredCandidateRefsDeleted,omitempty"`
	Checks             []IntegrationCheckResult `json:"checks,omitempty"`
	Conflicts          []string                 `json:"conflicts,omitempty"`
	ErrorCode          string                   `json:"errorCode,omitempty"`
	ErrorDetail        map[string]any           `json:"errorDetail,omitempty"`
	// With a LAND_PROMOTION that ended because the upstream moved under it (J-T13, M-T12): what the
	// upstream gained between the tip this job worked from and the tip it found. The control plane
	// writes it into the job row, and its INTEGRATION_ERROR item carries it at the payload's top
	// level; it is never put in ErrorDetail, which is copied verbatim into delivery text.
	UpstreamMovedCommits *IntegrationUpstreamMovedCommits `json:"upstreamMovedCommits,omitempty"`
	// What this job's fetch found about the earlier unknown pushes its command named (J12): only the
	// ones git could answer for, and whether their tested commit is on the target.
	UnknownPushes []IntegrationUnknownPushCheck `json:"unknownPushes,omitempty"`
	// With OBSERVED, and only there: one observation per task the command named, in its order
	// (§10.6 O-S3). A pointer so an observation of no task still says so with an empty list, while
	// every other answer leaves the field out.
	Observations *[]IntegrationObservation `json:"observations,omitempty"`
	// With PULL_REQUEST, and only there (docs/design/protected-branch-landing.md §4.2 J-T14): the commit the landing
	// branch holds after the push, read back from the remote, and GitHub's words for the refused target push ("" when
	// the subject's pull request was already open and the target was not tried).
	LandingRefSha string `json:"landingRefSha,omitempty"`
	PushRefusal   string `json:"pushRefusal,omitempty"`
	// With LANDED, and only for a Push as me landing (§5.2): "OWNER" when the target push carried the owner's own
	// GitHub token and GitHub took it, and the rules GitHub said that push bypassed, its "Bypassed rule violations"
	// lines.
	PushedAs      string   `json:"pushedAs,omitempty"`
	BypassedRules []string `json:"bypassedRules,omitempty"`
}

// IntegrationUpstreamMovedCommits is the list of commits that moved the upstream under a landing, as
// the runner measured it on the repository it fetched (J-T13 / M-T12): first-parent, newest first,
// at most the twenty the contract allows, with the true total beside them.
type IntegrationUpstreamMovedCommits struct {
	Total   int                      `json:"total"`
	Commits []IntegrationMovedCommit `json:"commits"`
}

// IntegrationMovedCommit is one of those commits. Subject is cut to 200 characters here because the
// repository is the only place the full one is read.
type IntegrationMovedCommit struct {
	Sha     string `json:"sha"`
	Subject string `json:"subject"`
}

// IntegrationJobResultResponse is the control plane's answer: whether it took the result.
type IntegrationJobResultResponse struct {
	Accepted   bool     `json:"accepted"`
	State      string   `json:"state"`
	ReceiptIDs []string `json:"receiptIds"`
	OpenItemID *string  `json:"openItemId"`
}

// RepoCleanupCommand mirrors @orbit/shared: repair the shared checkout at Root — rescue whatever
// it holds onto a branch, then return it to HEAD (see cleanupRepoRoot). Root is named by the
// control plane from what this runner itself reported, and re-validated here against the agents'
// workDirs before anything is rewritten.
type RepoCleanupCommand struct {
	Root string `json:"root"`
	// RequestedAt is the moment the user clicked, echoed back so a repeat of the same request is
	// recognizable in logs.
	RequestedAt string `json:"requestedAt,omitempty"`
}

// RepoCleanupResultRequest mirrors @orbit/shared RunnerRepoCleanupResult: the outcome of a
// RepoCleanupCommand, POSTed back so the UI can drop the warning and point at the rescue branch.
type RepoCleanupResultRequest struct {
	Root   string `json:"root"`
	Status string `json:"status"` // "done" | "failed"
	// State is the checkout's state afterwards (a repoState* value), so the stored health snapshot
	// can be corrected immediately instead of waiting for the next scan.
	State        string `json:"state,omitempty"`
	RescueBranch string `json:"rescueBranch,omitempty"`
	Message      string `json:"message,omitempty"`
	// Code is GIT_IDENTITY_MISSING on a "failed" cleanup that could not save the rescue branch because git
	// has no name or email for Root; nothing was cleared.
	Code string `json:"code,omitempty"`
}

// InstallCommand mirrors @orbit/shared: install one engine's CLI on this machine. Redelivered
// every heartbeat until our first status report moves the server on, so acting on it must be
// idempotent.
type InstallCommand struct {
	Engine string `json:"engine"`
	// Identifies this install, so a redelivered request can be told from a new one.
	Attempt string `json:"attempt,omitempty"`
	// "install" (or empty, from a control plane that only ever installed) or "update": the same
	// one-slot relay drives both, because both run a package manager against this machine's one
	// global prefix and must never overlap. An update names no engine — it does every installed
	// one, like the engine-update loop.
	Mode string `json:"mode,omitempty"`
}

// InstallResultRequest is the runner's progress report for an install: the command it is running,
// then whether it worked. `Message` carries the machine's own error, which is the only thing that
// makes a failed install actionable from a browser.
type InstallResultRequest struct {
	Status  string `json:"status"` // "installing" | "done" | "failed"
	Command string `json:"command,omitempty"`
	Message string `json:"message,omitempty"`
}

// LoginCommand mirrors @orbit/shared: one step of the browser-less sign-in relay. Redelivered
// every heartbeat until the runner reports a status that moves the server on, so both actions
// must be idempotent.
type LoginCommand struct {
	Action string `json:"action"` // "start" | "code" | "cancel" | "browser"
	// Which CLI to sign in: "claude" | "codex" | "kimi". Empty from an older control plane, which only
	// ever drove claude.
	Engine string `json:"engine,omitempty"`
	// The authorization code the user pasted, for action "code".
	Code string `json:"code,omitempty"`
	// Identifies this sign-in (the server's login_at). Lets the runner tell a redelivered start
	// from a new one the user asked for after cancelling. Empty from an older control plane,
	// which the relay treats as "same attempt" — the pre-existing no-op behaviour.
	Attempt string `json:"attempt,omitempty"`
	// Which Codex account to sign in: "default", or the id of a slot this runner added. Empty from
	// a control plane older than accounts, which only ever signed in the runner's own CODEX_HOME —
	// the Default account.
	Account string `json:"account,omitempty"`
	// Sign in a NEW Codex account: the runner adds a slot under this name and signs into that.
	AccountName string `json:"accountName,omitempty"`
	// Kimi only: the site to sign in on, "mainland-cn" (kimi.com) or "global" (kimi.ai). Empty is
	// a bare `kimi login`, which goes wherever the CLI decides — what every start was before it.
	Region string `json:"region,omitempty"`
	// Team is set on the start of a member's sign-in on their team's runner: the account belongs to a team, and is signed in
	// only by a login of its own (accountSlotKind.loginEnv). Absent for a person's own runner, and from an older control plane.
	Team bool `json:"team,omitempty"`
}

// CodexAccountRemoveCommand mirrors @orbit/shared: the Codex account slot the control plane asked
// this runner to remove. Redelivered every heartbeat until the runner reports an outcome, so
// carrying it out twice has to be the same as carrying it out once.
type AccountRemoveCommand struct {
	// The engine whose account store holds the slot (codex, claude). Empty on the field older
	// control planes use, which only ever meant Codex.
	Engine string `json:"engine,omitempty"`
	// "default", or the id of a slot this runner added. Default is never removable; it is only ever
	// signed out (Action "sign-out"), as an added slot and Grok's one login ("default") can be.
	Account string `json:"account"`
	// What to do with the account: "remove" (also empty, from a control plane older than sign-out)
	// takes an added slot off this machine; "sign-out" deletes the account's login credential and
	// nothing else (signOutAccount, docs/default-sign-out-design.md). Only a runner that declares
	// `<engine>-default-sign-out/v1` is handed one of Default, and one that declares
	// `account-sign-out/v1` any other.
	Action string `json:"action,omitempty"`
	// With a sign-out: go ahead although sessions are running on the account, which the person
	// confirmed after a refusal named them, or because they left the team whose runner this is. They
	// fail on their next turn.
	Force bool `json:"force,omitempty"`
	// Identifies this request (the server's codexAccountRemoveAt), so a report can be matched to the
	// request it answers.
	Attempt string `json:"attempt,omitempty"`
	// While the removal waits on sessions it moved to another account: each one's new account, so a
	// session with no engine running, which would take that move only at its next claim, is carried
	// there now (carryColdSessionsOff). Absent from an older control plane.
	Moves []AccountRemoveMove `json:"moves,omitempty"`
}

// AccountRemoveMove is one session of a removal under way and the account the control plane moved it
// to: "default", or the id of a slot this runner added.
type AccountRemoveMove struct {
	SessionID string `json:"sessionId"`
	Account   string `json:"account"`
}

// AccountRemoveResultRequest is the runner's word on a removal: "done" once the slot's
// directory and record are gone, or "failed" with the machine's own reason — Default, a slot a live
// session is in, or a directory that would not go away. A sign-out is answered the same way: "done"
// once the account's credential is gone, "failed" with sessions on it or a credential that stayed.
type AccountRemoveResultRequest struct {
	// The engine the removal was for; empty when it was answered on the codex-named route an older
	// control plane reads.
	Engine  string `json:"engine,omitempty"`
	Account string `json:"account"`
	Status  string `json:"status"` // "done" | "failed"
	Message string `json:"message,omitempty"`
	Attempt string `json:"attempt,omitempty"`
	// With a removal or a sign-out refused because the account is in use: the sessions using it, so
	// the control plane can name them in Message.
	SessionIDs []string `json:"sessionIds,omitempty"`
}

// ClaudeAccountSwapCommand mirrors the contract's ClaudeAccountSwapCommand: the added Claude account to
// make the Default. Carrying it out twice is the same as carrying it out once.
type ClaudeAccountSwapCommand struct {
	// The added account's slot id under claude-accounts.
	Account string `json:"account"`
	// Identifies this swap; echoed in every result.
	Attempt string `json:"attempt"`
	// The accountUuid each folder held when the server asked: tells a redelivery of a swap this runner
	// already finished from a new request.
	Expect *ClaudeAccountSwapExpect `json:"expect,omitempty"`
}

type ClaudeAccountSwapExpect struct {
	DefaultAccountUUID string `json:"defaultAccountUuid"`
	AccountAccountUUID string `json:"accountAccountUuid"`
}

// ClaudeAccountSwapResult is the runner's word on a swap (POST /runner/claude-account-swap-result), the
// same body every time, latest wins.
type ClaudeAccountSwapResult struct {
	Account string `json:"account"`
	Attempt string `json:"attempt"`
	Status  string `json:"status"` // "pending" | "done" | "failed"
	// failed: the one line the page shows.
	Message string `json:"message,omitempty"`
	// pending: the Orbit sessions with a turn in progress on either folder.
	WaitingOn []string `json:"waitingOn,omitempty"`
	// pending: Claude processes on either folder that are not Orbit's (a terminal `claude`).
	ForeignProcesses []ClaudeSwapProcess `json:"foreignProcesses,omitempty"`
	// done: the accountUuid now in each folder.
	Now *ClaudeAccountSwapNow `json:"now,omitempty"`
}

type ClaudeSwapProcess struct {
	PID     int    `json:"pid"`
	Command string `json:"command"`
}

type ClaudeAccountSwapNow struct {
	DefaultAccountUUID string `json:"defaultAccountUuid"`
	AccountAccountUUID string `json:"accountAccountUuid"`
	// AccountEmail is the emailAddress of the account now in the added folder — the former Default —
	// which the page names it by until the owner renames it. Empty when its .claude.json names none.
	AccountEmail string `json:"accountEmail,omitempty"`
}

// LoginResultRequest is the runner's progress report for a sign-in, POSTed back so the web card
// can show the URL to approve and then the outcome. `URL` is set with "awaiting_code" and
// "awaiting_approval"; `UserCode` only with the latter (the device flow's one-time code, which
// the user types on that page); `Message` carries the reason for "failed".
//
// URL is the sign-in page; with a failure, the page the CLI asks the person to open before trying again.
type LoginResultRequest struct {
	Status   string `json:"status"`
	URL      string `json:"url,omitempty"`
	UserCode string `json:"userCode,omitempty"`
	Message  string `json:"message,omitempty"`
	// The sign-in this reports on (LoginCommand.Attempt), so the control plane can drop what a
	// sign-in it has already moved past still has to say.
	Attempt string `json:"attempt,omitempty"`
	// The Codex account being signed in. For a new account this is the slot the runner just
	// added, which is how the control plane learns its id.
	Account string `json:"account,omitempty"`
	// With URL: when that link stops working, RFC 3339 — Cursor CLI's, the time `agent login` is sure to
	// wait on it (cursorLoginLinkLifetime). Omitted where the CLI's link has no such time.
	ExpiresAt string `json:"expiresAt,omitempty"`
	// With a failure: why, when a client answers it differently from any other — loginReasonExpired, the
	// link running out before anyone signed in with it. Omitted for every other failure.
	Reason string `json:"reason,omitempty"`
	// What became of a LoginCommand `browser` (login_runner_browser.go), with the waiting report it repeats:
	// loginBrowserOpened, loginBrowserFailed or loginBrowserCodeTaken. Omitted from every other report.
	Browser string `json:"browser,omitempty"`
}

// MergeCommand mirrors @orbit/shared: a request to merge one session's worktree branch into
// a target branch on this runner's local repo. WorkDir is the session agent's dir; the
// runner resolves the repo root from it.
type MergeCommand struct {
	SessionID   string `json:"sessionId"`
	OperationID string `json:"operationId"`
	LeaseOwner  string `json:"leaseOwner"`
	Branch      string `json:"branch"`
	WorkDir     string `json:"workDir"`
	// TargetBranch is the branch to merge INTO. Empty → auto-detect main, else master (the
	// original behavior); set when the user picked a target from the status bar's dropdown.
	TargetBranch string `json:"targetBranch,omitempty"`
	// CreateTarget: the owner asked for a target this repository did not report, so a TargetBranch
	// that is neither here nor on origin is created from main (see ensureMergeTarget).
	CreateTarget bool `json:"createTarget,omitempty"`
	// BaseSha is the commit the session's branch forked from, as the control plane recorded it
	// at /complete. The merge replays from here so it carries only the session's own commits
	// (see replayAnchor); the local base ref is gone by then for a torn-down checkout. Empty on
	// an older control plane → replay everything ahead of the target, as before.
	BaseSha string `json:"baseSha,omitempty"`
	// RequiredSourceSha is the commit the control plane's §7 checkpoint verified. When set, the
	// runner refuses to merge a branch whose tip is anything else: the commits after a verified one
	// carry no test evidence, and merging them is what `[K6]`'s gate exists to stop. Empty on an
	// older control plane, or for work that is not under convergence management — then the tip is
	// whatever the branch says, exactly as before.
	RequiredSourceSha string `json:"requiredSourceSha,omitempty"`
	// PinnedSourceSha is the commit of Branch to merge instead of its tip: the one a merge that waited its turn was
	// queued with (merge_pinned.go). Later commits stay on the branch. Sent only to a runner that declared
	// mergePinnedCommitCapabilityV1; empty merges the tip, exactly as before.
	PinnedSourceSha string                  `json:"pinnedSourceSha,omitempty"`
	RecoveryAction  string                  `json:"recoveryAction,omitempty"`
	Recovery        *MergeRecovery          `json:"recovery,omitempty"`
	Check           *MergeRecoveryCheckSpec `json:"check,omitempty"`
	// How this merge reaches its target (docs/design/protected-branch-landing.md §3, §4.6), and the landing branch
	// the replayed tip goes to when GitHub refuses the target because of its rules — refs/heads/orbit/land/<session
	// id> — with what Orbit last pushed there. Sent only to a runner that declared sessionMergePullRequestCapabilityV1.
	LandVia       string `json:"landVia,omitempty"`
	LandingRef    string `json:"landingRef,omitempty"`
	LandingRefSha string `json:"landingRefSha,omitempty"`
	// PullRequestOpen: the session's pull request for this target is open, so only the landing branch is pushed.
	PullRequestOpen bool `json:"pullRequestOpen,omitempty"`
}

// ImportResultRequest settles a session's pending transcript import: ok clears the
// importSourceCwd marker (optionally carrying the real title read out of the transcript),
// ok=false moves the session to Trash with the reason. Forked says the transcript was placed
// under importForkSessionID of the session's Claude id, which the session resumes from then on.
type ImportResultRequest struct {
	LeaseOwner string `json:"leaseOwner,omitempty"`
	Ok         bool   `json:"ok,omitempty"`
	Error      string `json:"error,omitempty"`
	Title      string `json:"title,omitempty"`
	Forked     bool   `json:"forked,omitempty"`
}

// SessionNamingRequest reports the title an engine gave its session. Replaces is the title the
// claim carried: the control plane renames the session only while it still reads exactly that, so
// a rename the person made in the meantime stands.
type SessionNamingRequest struct {
	Replaces string `json:"replaces"`
	Title    string `json:"title"`
}

// ImportResultResponse is the control plane's receipt: applied=false on a replayed ok (the
// CAS matched nothing), failed=true when the session went to Trash. RuntimeSessionID answers a
// forked ok with the Claude session id the session resumes; a control plane that predates forks
// leaves it empty.
type ImportResultResponse struct {
	Ok               bool   `json:"ok"`
	Applied          bool   `json:"applied"`
	Failed           bool   `json:"failed"`
	Announced        bool   `json:"announced"`
	RuntimeSessionID string `json:"runtimeSessionId,omitempty"`
}

// ClaudeHistoryCommand mirrors @orbit/shared ClaudeHistoryCommand: one working directory to report
// the local Claude Code transcripts of. Only this machine can answer — the control plane never
// sees ~/.claude/projects — and it asks about a bare path rather than a workspace because the
// new-workspace form asks while the directory is still being typed.
type ClaudeHistoryCommand struct {
	WorkDir     string `json:"workDir"`
	RequestedAt string `json:"requestedAt,omitempty"`
}

// ClaudeHistoryTranscript mirrors @orbit/shared ClaudeHistoryTranscript: one local transcript, and
// what the import offer says about it.
type ClaudeHistoryTranscript struct {
	ClaudeSessionID string `json:"claudeSessionId"`
	Title           string `json:"title,omitempty"`
	LastActiveAt    string `json:"lastActiveAt"`
	Messages        int    `json:"messages"`
}

// RunnerClaudeHistoryResult mirrors @orbit/shared RunnerClaudeHistoryResult: what this machine
// holds for one directory. Transcripts are newest first, so the first is the conversation the user
// is in the middle of.
type RunnerClaudeHistoryResult struct {
	WorkDir       string                    `json:"workDir"`
	WindowDays    int                       `json:"windowDays"`
	Conversations int                       `json:"conversations"`
	Bytes         int64                     `json:"bytes"`
	Events        int                       `json:"events"`
	Transcripts   []ClaudeHistoryTranscript `json:"transcripts"`
	Error         string                    `json:"error,omitempty"`
}

// DirProbeCommand mirrors @orbit/shared DirProbeCommand: one path to report what is at, asked while a
// machine's first workspace is given a folder, before any workspace exists to name in AgentDirs
// (docs/first-workspace-contract.md §2.3).
type DirProbeCommand struct {
	// Path is as asked, `~` not expanded. Echoed back exactly: the answer is matched on it.
	Path        string `json:"path"`
	RequestedAt string `json:"requestedAt,omitempty"`
}

// DirProbe mirrors @orbit/shared DirProbe: what one path on this machine is.
type DirProbe struct {
	// Path is what was looked at: `~` expanded, absolute.
	Path   string `json:"path"`
	Exists bool   `json:"exists"`
	IsDir  bool   `json:"isDir"`
	// IsGit: inside a git work tree; false when it is not a directory.
	IsGit bool `json:"isGit"`
	// Branch is the checked-out branch when IsGit; null otherwise, and on a detached HEAD.
	Branch *string `json:"branch"`
	// IsHome: it is this runner user's home directory.
	IsHome bool `json:"isHome"`
	// FreeBytes on its filesystem, for this user; null when unknown, which never means full.
	FreeBytes *uint64 `json:"freeBytes"`
	// RepoURL is the checkout's origin remote URL (credentials omitted) when Path is the top of a git
	// repository; null otherwise. Always marshaled so the control plane can distinguish "checked, none"
	// (null) from an older runner that never looked (field absent).
	RepoURL *string `json:"repoUrl"`
	// Error is why the look could not be taken. Absent on success, "nothing is there" included.
	Error string `json:"error,omitempty"`
}

// RunnerDirProbeResult mirrors @orbit/shared RunnerDirProbeResult: POST /runner/dir-probe-result.
type RunnerDirProbeResult struct {
	// Path is DirProbeCommand.Path, echoed exactly.
	Path   string   `json:"path"`
	Result DirProbe `json:"result"`
}

// MergeResultRequest mirrors @orbit/shared SessionMergeResultRequest: the outcome of a
// MergeCommand, POSTed back so the UI status bar can show merged ✓ / conflict / error.
type MergeResultRequest struct {
	OperationID string `json:"operationId,omitempty"`
	LeaseOwner  string `json:"leaseOwner,omitempty"`
	// "released" is not an outcome: this process drained before touching the repo, so the
	// request goes back to unclaimed and the successor performs it. "pull_request" is reported only
	// for a command that named LandVia: GitHub refused the target because of its rules and the
	// replayed tip went to the landing branch instead (PushedSha).
	Status    string `json:"status"` // "merged" | "conflict" | "error" | "released" | "pull_request"
	MergedSha string `json:"mergedSha,omitempty"`
	// With "pull_request": the commit the landing branch holds, read back from the remote, and GitHub's
	// words for the refused target push ("" when the session's pull request was open and the target was
	// not tried).
	PushedSha   string `json:"pushedSha,omitempty"`
	PushRefusal string `json:"pushRefusal,omitempty"`
	// LandVia is the command's own, echoed on a "merged" or "pull_request" answer: PUSH_AS_ME says the target push
	// that was refused, or taken, was the owner's (docs/design/protected-branch-landing.md §5.4). With "merged" and a
	// target push GitHub took with the owner's token, PushedAs is "OWNER" and BypassedRules what GitHub said it
	// bypassed.
	LandVia       string   `json:"landVia,omitempty"`
	PushedAs      string   `json:"pushedAs,omitempty"`
	BypassedRules []string `json:"bypassedRules,omitempty"`
	// SourceSha is the immutable source-branch tip captured before the rebase. A successful
	// merge records exactly which version of the session branch landed in the target.
	SourceSha string `json:"sourceSha,omitempty"`
	// AlreadyMerged says the target already contained SourceSha, so this "merged" moved nothing.
	// A separate flag rather than a fifth Status value: an older control plane validates Status
	// against a closed set and would reject an unknown one, leaving the runner reporting a
	// completed merge forever. It ignores this field and records a plain MERGED, which is true;
	// a control plane that knows it records §13.7's ALREADY_MERGED, which is truer.
	AlreadyMerged bool `json:"alreadyMerged,omitempty"`
	// The branch this merge advanced, the tip it had before, and the base the source was replayed
	// onto — the fields the control plane's merge receipt (§13.7) is checked against afterwards.
	// Omitted by an older runner; the receipt is still written, naming what it knows.
	TargetBranch    string         `json:"targetBranch,omitempty"`
	TargetShaBefore string         `json:"targetShaBefore,omitempty"`
	RebaseBaseSha   string         `json:"rebaseBaseSha,omitempty"`
	Conflicts       []string       `json:"conflicts,omitempty"`
	Message         string         `json:"message,omitempty"`
	Recovery        *MergeRecovery `json:"recovery,omitempty"`
	// Code is GIT_IDENTITY_MISSING on an "error" refused because git has no name or email for Root, the
	// repository whose .git/config the answer is saved to (git_identity.go). Nothing was written.
	Code string `json:"code,omitempty"`
	Root string `json:"root,omitempty"`
}

// CommitCommand mirrors @orbit/shared: a request to commit a live session's uncommitted
// worktree changes onto its branch. The runner locates the checkout from SessionID (its
// per-session worktree dir); Branch is for logging.
type CommitCommand struct {
	SessionID   string `json:"sessionId"`
	OperationID string `json:"operationId"`
	LeaseOwner  string `json:"leaseOwner"`
	Branch      string `json:"branch"`
}

type ArtifactCommand struct {
	RequestID string `json:"requestId"`
	SessionID string `json:"sessionId"`
	Path      string `json:"path"`
	Source    string `json:"source,omitempty"`
}

type ArtifactResultRequest struct {
	RequestID    string `json:"requestId"`
	Status       string `json:"status"` // "uploaded" | "missing" | "error"
	AttachmentID string `json:"attachmentId,omitempty"`
	Message      string `json:"message,omitempty"`
	ErrorCode    string `json:"errorCode,omitempty"`
}

// CommitResultRequest mirrors @orbit/shared SessionCommitResultRequest: the outcome of a
// CommitCommand, POSTed back so the UI status bar can flip from Commit to Merge.
type CommitResultRequest struct {
	OperationID string `json:"operationId,omitempty"`
	LeaseOwner  string `json:"leaseOwner,omitempty"`
	// "released" is not an outcome: this process drained before touching the repo, so the
	// request goes back to unclaimed and the successor performs it.
	Status  string `json:"status"` // "committed" | "nochange" | "error" | "released"
	Message string `json:"message,omitempty"`
	// Summary is, for "error", the runner's own plain sentence about why the commit failed and
	// what to do, beside git's words in Message.
	Summary string `json:"summary,omitempty"`
	// Code is GIT_IDENTITY_MISSING on an "error" refused because git has no name or email for Root, the
	// repository whose .git/config the answer is saved to (git_identity.go). Nothing was committed.
	Code string `json:"code,omitempty"`
	Root string `json:"root,omitempty"`
}

// CommitErrorExpiry names a commit this runner reported as failed whose reason no longer holds —
// the index lock it met is gone, or the branch has moved since — so the control plane can drop the
// settled error it still holds for exactly that operation.
type CommitErrorExpiry struct {
	SessionID   string `json:"sessionId"`
	OperationID string `json:"operationId"`
}

// DiffResultRequest mirrors @orbit/shared SessionDiffResultRequest: a freshly recomputed live
// worktree diff, POSTed back in response to a 'diff' inbox control turn so the web's diff
// drawer reflects the current worktree even when the stored snapshot lagged, and at the end of
// a turn the engine ran on its own, which no /turn-complete reports.
type DiffResultRequest struct {
	ChangedFiles  []ChangedFile `json:"changedFiles,omitempty"`
	ChangedDiff   []FilePatch   `json:"changedDiff,omitempty"`
	WorktreeDirty bool          `json:"worktreeDirty"`
	// BaseSha is the healed fork point used for this exact diff snapshot.
	BaseSha string `json:"baseSha,omitempty"`
	// BranchSha is the tip of the effective branch (see SessionLiveState.BranchSha).
	BranchSha string `json:"branchSha,omitempty"`
	// BranchCommits are the branch's commits from its base to BranchSha, newest first (branch_commits.go); null
	// when the runner could not read them, which leaves the stored list as it was.
	BranchCommits []BranchCommit `json:"branchCommits"`
	// BranchMerged: the branch already landed in the default merge target (see SessionLiveState).
	// Recomputed with the diff, so opening the drawer refreshes it for an idle session.
	BranchMerged bool `json:"branchMerged"`
	// WorktreeBranch: the worktree's actual current HEAD branch (see SessionLiveState.WorktreeBranch).
	WorktreeBranch string `json:"worktreeBranch,omitempty"`
}

type MeResponse struct {
	ID              string        `json:"id"`
	Name            string        `json:"name"`
	Status          string        `json:"status"`
	Online          bool          `json:"online"`
	LastHeartbeatAt *string       `json:"lastHeartbeatAt"`
	Version         *string       `json:"version"`
	Labels          []string      `json:"labels"`
	MaxConcurrent   int           `json:"maxConcurrent"`
	Agents          []RunnerAgent `json:"agents"` // decoded from `workspaces`; see UnmarshalJSON
}

// UnmarshalJSON reads Agents from `workspaces`: since the Agent → Workspace rename (migration 0094)
// that is the key `GET /runner/me` lists them under, and no alias mirrors it back to `agents`.
// Decoding `agents` alone left every runner with an empty list, so an idle runner never polled
// its providers' plan usage. An apiserver older than the rename sends only `agents`, still read.
func (m *MeResponse) UnmarshalJSON(data []byte) error {
	type plain MeResponse
	var body struct {
		plain
		Workspaces []RunnerAgent `json:"workspaces"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		return err
	}
	*m = MeResponse(body.plain)
	if body.Workspaces != nil {
		m.Agents = body.Workspaces
	}
	return nil
}

// RunnerAgent is one agent registered under this machine's runner, as reported by
// `GET /runner/me` and shown by `orbit status`.
type RunnerAgent struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Provider string `json:"provider,omitempty"`
	AgentKey string `json:"agentKey,omitempty"`
	WorkDir  string `json:"workDir,omitempty"`
	// What the workspace's unattended work starts on, as dispatch resolves it (apiserver
	// SessionsService.taskRunsWith): RunsWith for a task outside any project, Projects for an unpinned
	// task of each open project with open work here. Absent from an older apiserver.
	RunsWith *RunsWith         `json:"runsWith,omitempty"`
	Projects []RunsWithProject `json:"projects,omitempty"`
}

// RunsWith is the apiserver's TaskRunsWith (workspaces/start-anchor.ts).
type RunsWith struct {
	Engine          *string `json:"engine"`
	Provider        *string `json:"provider"`
	Model           *string `json:"model,omitempty"`
	Source          string  `json:"source"`
	AnchorSessionID *string `json:"anchorSessionId"`
	Refusal         *string `json:"refusal"`
}

type RunsWithProject struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	RunsWith RunsWith `json:"runsWith"`
}

type AgentExecConfig struct {
	Provider           string   `json:"provider,omitempty"`
	Model              string   `json:"model"`
	AppendSystemPrompt string   `json:"appendSystemPrompt"`
	SystemPrompt       string   `json:"systemPrompt"`
	AllowedTools       []string `json:"allowedTools"`
	DisallowedTools    []string `json:"disallowedTools"`
	PermissionMode     string   `json:"permissionMode"`
	Effort             string   `json:"effort"`
	// FastMode asks Claude Code for its fast lane — the same thing `/fast` turns on
	// interactively. Unlike Effort it is not a flag: it is a settings key, and one the
	// engine reads once at startup (claude_spawn.go), so it moves only across a re-spawn.
	FastMode bool `json:"fastMode"`
	// PromptSuggestions asks Claude Code to predict the person's next message after each turn
	// (`--prompt-suggestions`), which this runner files as a prompt_suggestion event. The
	// control plane decides it per session; absent is off, so an older control plane never turns
	// it on. A spawn flag like FastMode's settings key: it moves only across a re-spawn.
	PromptSuggestions bool `json:"promptSuggestions,omitempty"`
	// ScheduledCheckOnly says the session serves a scheduled CHECK_ONLY run (design §6.2). In Plan,
	// Codex then runs in its own read-only sandbox with no approvals (codexScheduledCheckOnly), so
	// it can read the checkout and the OS refuses every write. Absent, as from an older control
	// plane, Plan is as for every other session: every command is declined.
	ScheduledCheckOnly bool `json:"scheduledCheckOnly,omitempty"`
	// ConditionRun says the session, or the SubAgent, serves a run its schedule's condition started
	// (condition_run.go): Claude Code is started with none of its own settings files. Absent, as from an older
	// control plane, the session loads them as every other does.
	ConditionRun bool                   `json:"conditionRun,omitempty"`
	MaxTurns     *int                   `json:"maxTurns"`
	MaxBudgetUsd *float64               `json:"maxBudgetUsd"`
	McpConfig    map[string]interface{} `json:"mcpConfig"`
	// Custom env vars injected into the coding-engine process.
	Env map[string]string `json:"env"`
}

// ClaimedSession is one interactive session a runner has claimed (or reclaimed).
type ClaimedSession struct {
	SessionID string          `json:"sessionId"`
	Title     string          `json:"title"`
	Provider  string          `json:"provider,omitempty"`
	Prompt    string          `json:"prompt"`
	Agent     AgentExecConfig `json:"agent"`
	// WorkspaceFreshBase refreshes the base only for newly created GitHub branches.
	WorkspaceFreshBase bool `json:"workspaceFreshBase,omitempty"`
	FreshBaseNotice    string `json:"-"`
	// OverCapacity authorizes this turn to use the runner's burst headroom.
	OverCapacity bool `json:"overCapacity,omitempty"`
	// liveMode is the session's permission mode as the goroutines serving its socket read it
	// (background_gate.go); nil until that service starts.
	liveMode *sessionLiveMode
	// startCtx cancels an asynchronous checkout creation started for this claim (runloop.go) when the session is
	// cancelled, its lease is lost, or the runner stops. Nil when started synchronously or in tests.
	startCtx context.Context
	// configOnClaim marks a reclaim row this runner keeps cold (not RUNNING or blank): no engine starts from it, and
	// a server answering a runner that declares reclaimColdConfigOnClaimV1 sends it without its tools, prompts or env.
	// What the session runs with arrives in its claim (sessionPool.activatePrepared), so a read before then of an
	// account the env names is answered from the session's record instead (writeSessionMetaRecord, the account swap).
	configOnClaim bool
	// readonlySubagent marks a read-only SubAgent's child claim (subagentChildJob). A Claude child keeps the parent's
	// mode without edit tools; every other engine keeps its own read-only setup, and Codex reads this to run in its
	// read-only sandbox, since its plan mode refuses every command (codexPermissionMode).
	readonlySubagent bool
	// readonlyParentMode is the parent session's permission mode as it stands now, on a read-only SubAgent's
	// child claim on an engine other than Claude (subagentChildJob); nil on every other claim. The child's requests
	// are answered by it (readonlySubagentAnswer).
	readonlyParentMode func() string
	// WorkDir is the coding engine's cwd for this session, from the session's agent.
	WorkDir string `json:"workDir,omitempty"`
	// HelpAsk marks the help center's Ask (help_ask.go): started read-only in a scratch folder of help articles,
	// never in WorkDir. Sent only to a runner that declares helpAskCapabilityV1.
	HelpAsk          *HelpAskMarker `json:"helpAsk,omitempty"`
	SessionUUID      string         `json:"sessionUuid"`
	RuntimeSessionID string         `json:"runtimeSessionId,omitempty"`
	// SeedFromRecord is the seed-from-record flag (session_handoff.go): the session was moved by handoff and its new
	// native conversation has not taken the handoff yet. The engine starts its new-session path whatever
	// RuntimeSessionID names, and its first prompt opens with Orbit's record of the old conversation. Nil otherwise;
	// cleared on the job once the engine took that prompt, so a respawn resumes the conversation it went into.
	SeedFromRecord *SessionHandoffSeed `json:"seedFromRecord,omitempty"`
	// LeaseOwner is the runner process identity observed when the server built this claim.
	// A fresh process CAS-takes it over before it may activate an inbox generation.
	LeaseOwner string `json:"leaseOwner,omitempty"`
	MaxSeq     int    `json:"maxSeq"`
	// RanElsewhere: the newest messages of this Claude session were stored by another runner, so a transcript
	// here from an earlier stay lacks them (noteConversationRanElsewhere).
	RanElsewhere bool `json:"ranElsewhere,omitempty"`
	// Resume marks a session revived from an ended state: like a reclaim, claude's
	// session already exists, so even the first spawn must --resume. Server-set.
	Resume bool `json:"resume"`
	// ImportSourceCwd is non-nil only while a transcript import is unfinished: the recorded
	// cwd of the local Claude transcript being imported (CLI path) or the workspace workDir
	// the runner should locate the file from (web path). The runner, inside this claim and
	// before spawning, copies the transcript into the session's
	// `~/.claude/projects/<slug>/` directory, replays it as run events and clears the marker
	// via POST /runner/sessions/:id/import-result. It does not reach the spawn at all.
	ImportSourceCwd *string `json:"importSourceCwd,omitempty"`
	// ImportOnly is set by a control plane whose /import-result parks the session at
	// AWAITING_INPUT: the claim exists to carry the import and nothing else, so the runner
	// settles it and releases it without spawning an engine — the spawn belongs to the first
	// message, which claims the session again. Only this explicit statement may end the claim
	// early. ImportSourceCwd alone does not imply it: an older control plane leaves the session
	// RUNNING with no engine to consume its next turn, which is a session nobody can speak to.
	ImportOnly bool `json:"importOnly,omitempty"`
	// AgentID/TaskID are injected into the claude process (ORBIT_AGENT_ID/ORBIT_TASK_ID)
	// so the `orbit mcp` server can attribute task work and resolve the current task.
	AgentID string `json:"agentId,omitempty"`
	TaskID  string `json:"taskId,omitempty"`
	// AcceptanceCommand is the task's EXECUTABLE acceptance command, sent on the claim that starts a task run's
	// first turn so the runner can look up the programs it calls before the work starts (acceptance_preflight.go).
	// Absent on every other claim.
	AcceptanceCommand string `json:"acceptanceCommand,omitempty"`
	// AllowOrchestration mirrors the account's Session orchestration switch; injected as
	// ORBIT_ALLOW_ORCHESTRATION so `orbit mcp` conditionally exposes the session_* tools.
	AllowOrchestration bool `json:"allowOrchestration,omitempty"`
	// WatchesDisabled is set when Watch is not switched on for this session's owner (the apiserver's
	// ORBIT_WATCHES); injected as ORBIT_WATCHES=off (watch_rollout.go). Absent means on.
	WatchesDisabled bool `json:"watchesDisabled,omitempty"`
	// WikiDisabled is the same statement about the Orbit wiki (the apiserver's ORBIT_WIKI); injected as
	// ORBIT_WIKI=off, which leaves the wiki tools out of the MCP server and the wiki commands out of
	// `orbit capabilities` (wiki_tools.go). Absent means on.
	WikiDisabled bool `json:"wikiDisabled,omitempty"`
	// DocumentsDisabled is the same statement about Drive (the apiserver's
	// ORBIT_DRIVE_ENABLED); injected as ORBIT_DOCUMENTS=off, which leaves the drive tools and `orbit drive` out
	// (drive_switch.go). Absent means on, which is also what a server that predates the switch means.
	DocumentsDisabled bool `json:"documentsDisabled,omitempty"`
	// BrowserEnabled is set while the Orbit Cloud browser is switched on on the server (its
	// ORBIT_MANAGED_RUNNER_BROWSER_ENABLED with managed runners on); injected as ORBIT_BROWSER=on, which is what puts the
	// browser tools in the MCP server and `orbit browser` in the CLI (browser_tools.go). Absent means off: absent tools.
	BrowserEnabled bool `json:"browserEnabled,omitempty"`
	// SandboxEnabled is set while Orbit Cloud sandboxes are switched on on the server (its
	// ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED, with managed runners on and the Kubernetes backend); the tools that act on it
	// come with the sandbox tasks. Absent means off: absent tools.
	SandboxEnabled bool `json:"sandboxEnabled,omitempty"`
	// PreviewEnabled is set while sandbox previews are switched on on the server (its
	// ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED, with the sandbox switch on); the tools that act on it
	// come with the preview tasks. Absent means off: absent tools.
	PreviewEnabled bool `json:"previewEnabled,omitempty"`
	// ServicesEnabled is set while Orbit Cloud hosted services are switched on on the server (its
	// ORBIT_MANAGED_RUNNER_SERVICES_ENABLED, with the sandbox switch on); injected as ORBIT_SERVICES=on,
	// which offers the ten service_* tools and `orbit service` (service_tools.go). Absent means off: absent tools.
	ServicesEnabled bool `json:"servicesEnabled,omitempty"`
	// WorkflowsDisabled is set when the session's Agent may not start a workflow: its Workflows switch is off, or its
	// SubAgents are. Injected as ORBIT_WORKFLOWS=off, which leaves the workflow tool out of `orbit mcp`
	// (subagent_workflow.go); delegate is not affected. Absent means on.
	WorkflowsDisabled bool `json:"workflowsDisabled,omitempty"`
	// NoMachineLogin is set when whoever asked for this session may not use the engine logins of this machine
	// itself: they are their team's, or those of a member whose own runner is open to the team
	// (docs/team-design.md §6.2). What the runner writes for the session beside its engine, a commit message
	// (sessionCommitMessage) and the summary of an earlier conversation (summarizeSessionHead), it then writes without a
	// model, and an engine it starts on a key beside such a login sends nothing with it (besideOthersLogin). Absent means
	// they may.
	NoMachineLogin bool `json:"noMachineLogin,omitempty"`
	// NoMachineSetup is set beside NoMachineLogin on a member's own runner, where what OpenCode is set up with is that
	// member's too: the session's OpenCode keeps its data apart from the machine's (openCodeOrbitDataHome).
	NoMachineSetup bool `json:"noMachineSetup,omitempty"`
	// ScheduleRun is set for the session of a scheduled task's run (Session.scheduleRunId); injected as
	// ORBIT_SCHEDULE_RUN=1, which lists schedule_run_report in its `orbit mcp` (schedule_tools.go).
	ScheduleRun bool `json:"scheduleRun,omitempty"`
	// AgyHookTrust is the account owner's approvals of a checkout's own .agents/hooks.json on this runner, each for
	// one file at one SHA-256 with the programs its hooks run (antigravity_hook_trust.go). The server keeps them and
	// sends them with the claim; the runner stores none, since a command the session runs could write one.
	AgyHookTrust []AgyHookTrust `json:"agyHookTrust,omitempty"`
	// OpenedBy names the platform role that opened the session (e.g. POLICY_GATE, LANDING_VERIFIER,
	// docs/design/agent-first-landing.md §6.1, §6.4, §9.2). When POLICY_GATE or LANDING_VERIFIER,
	// the runner enforces strict MCP tool allowlists, read-only git credentials, and post-turn
	// CHECK_MUTATED_TREE verification.
	OpenedBy string `json:"openedBy,omitempty"`
	// SpawnDepth is how many spawn links sit above this session (a root is 0), injected as
	// ORBIT_SPAWN_DEPTH. `orbit mcp` halves its session_create(wait) budget per level so a
	// nested wait always settles inside the wait that is waiting on it.
	SpawnDepth int `json:"spawnDepth,omitempty"`
	// OrchestrationToken proves this runtime is the calling session. The runner writes
	// it to a private per-session file before spawning the provider; it is never exposed
	// through the provider environment or CLI capability output.
	OrchestrationToken string `json:"orchestrationToken,omitempty"`
	// Reclaimed marks a session re-attached after a runner restart: the claude
	// session already exists, so the first spawn must --resume, not --session-id.
	// Runner-internal (never sent by the server).
	Reclaimed bool `json:"-"`
	// Branch is the per-session git worktree branch (server-set). When non-empty and
	// WorkDir is a git repo, the runner isolates the session in its own checkout on it.
	Branch string `json:"branch,omitempty"`
	// Pending machine switch. Both fields must name the same verified handoff.
	MoveSyncRef string `json:"moveSyncRef,omitempty"`
	MoveSyncSha string `json:"moveSyncSha,omitempty"`
	// CodelessCheckout: a codeless task's run with no branch yet (design §3 B2, codelessCheckoutCapabilityV1).
	// It runs in its own checkout detached at its base; at finalize the checkout is removed when nothing
	// changed, or CodelessBranch is created there and the run is finalized on it like any other.
	CodelessCheckout bool `json:"codelessCheckout,omitempty"`
	// CodelessBranch is the branch a CodelessCheckout run makes at finalize if it changed anything.
	CodelessBranch string `json:"codelessBranch,omitempty"`
	// AutoInitGit: agent opted in to auto-`git init` a non-git workDir so it can be isolated.
	AutoInitGit bool `json:"autoInitGit,omitempty"`
	// CreateWorkDir: Orbit made this workspace in a new folder, which the runner makes before the
	// engine starts — only inside its own repos root (create_workdir.go). Absent otherwise.
	CreateWorkDir bool `json:"createWorkDir,omitempty"`
	// DriveChat: a session of the owner's Drive-chat workspace, whose WorkDir is the mounted drive
	// (docs/drive-chat-runs-on-cloud.md S7a-S7d, drive_chat_cwd.go). Sent only to a runner that declares
	// driveChatCwdCapabilityV1. Absent otherwise.
	DriveChat bool `json:"driveChat,omitempty"`
	// WorkSubdir is the folder below WorkDir a session with no branch runs in (POST /sessions workSubdir, what
	// `orbit` in a subfolder sends): relative and normalized. The engine starts in WorkDir/WorkSubdir, and not at
	// all when that folder is missing or, symlinks followed, lies outside WorkDir (work_subdir.go). Empty: WorkDir.
	WorkSubdir string `json:"workSubdir,omitempty"`
	// MergeTarget is the branch this session's work merges INTO (its recorded target, else its
	// agent's default) — the same branch the UI's Merge button names. Seeds branchMergedInto so
	// the "already merged" chip judges that branch instead of main. Empty → auto-detect.
	MergeTarget string `json:"mergeTarget,omitempty"`
	// Source is which commit this run must start from (docs/project-source-contract.md §6.3).
	// Nil for every Legacy session — which is every session that is not a code task of a Project
	// with a codebase binding — and those keep the pre-0231 behaviour byte for byte: setupWorktree
	// forks from the workDir's HEAD (SR45/SR46).
	//
	// Non-nil means the opposite, and the server only sends it to a process that declared
	// source-pin/v1 (SR35), because a runner that ignored the field would fork from that same HEAD.
	// The engine may not be spawned until State is PINNED and the worktree stands on BaseSha
	// (SR33).
	Source *SessionSource `json:"source,omitempty"`
	// WT and IsolationStatus are runner-internal, resolved by setupWorktree at start: WT
	// is the live worktree (nil when running shared), IsolationStatus what was done.
	WT *Worktree `json:"-"`
	// Detached is a CodelessCheckout run's checkout while it has no branch: never job.WT, so nothing reports a
	// branch, a branch tip or a live diff for it. finalizeCodelessCheckout either removes it or turns it into
	// job.WT on CodelessBranch.
	Detached        *Worktree `json:"-"`
	IsolationStatus string    `json:"-"`
	// CheckoutCreation is how the runner made the session's checkout, when this process made it: cloned from the
	// workspace's own checkout (checkoutCloned) or written out by git (checkoutPlain). It is "" for a checkout found
	// on disk. The log says why a checkout was not cloned. IsolationStatus reads "worktree" for both, the one value
	// the control plane takes for a session with a checkout of its own. Runner-internal.
	CheckoutCreation string `json:"-"`
	// SourceRefusal is why a pinned run may not start: setupWorktree could not stand a checkout on the
	// pinned commit (docs/project-integration-line-contract.md §1.5 L10). On a managed runner it is
	// also why a run may not start in a damaged repository (managed_repo_recovery.go). Non-nil means
	// no checkout was created and nothing runs in the workDir; runSessionProcess ends the run FAILED
	// with it instead of starting an engine. Runner-internal.
	SourceRefusal *SourcePinRefusal `json:"-"`
	// Naming asks this runner to name the session through the engine running it, once its opening
	// turn is underway (session_naming.go). The control plane sends it only while the session still
	// carries the title cut from its prompt, it holds no key it could name the session with itself,
	// and the engine has a way to answer from inside the process already running — Claude Code's
	// generate_session_title, a Codex side thread. Absent from an older control plane, which names
	// sessions itself or not at all.
	Naming *SessionNamingJob `json:"naming,omitempty"`
}

// SessionNamingJob is what to name a session by. Description is the session's opening request,
// already bounded; Instructions is Orbit's naming prompt, for an engine that takes a prompt of
// Orbit's — the Codex side thread. Claude Code's generate_session_title brings a prompt of its own
// and reads Description alone.
type SessionNamingJob struct {
	Description  string `json:"description"`
	Instructions string `json:"instructions"`
}

// SessionSource is the frozen SOURCE snapshot: the INTENT (which repository, which line), frozen
// when the session was created, plus the FACT (which commit) once a first claim froze it.
//
// Branch states intent and commit SHA states what happened, and both are on the record: a run with
// only a selector cannot be reproduced, and one with only a pin cannot be explained (SR4).
type SessionSource struct {
	// UNBOUND | SELECTED | PINNED | REFUSED. UNBOUND never travels — it is sent as an absent field.
	State string `json:"state"`
	// Which row of the priority table produced this selector (§4.1).
	Kind string `json:"kind"`
	// The binding this resolved against, as it was AT resolution.
	CodebaseID string `json:"codebaseId"`
	// Repository identity (§7.1), frozen: editing the binding's URL cannot reach an in-flight run.
	RepoURL       string `json:"repoUrl"`
	RootCommitSha string `json:"rootCommitSha,omitempty"`
	// Exactly one of Ref / RevisionSha is set. A ref-valued selector has to be resolved against the
	// authority at claim time; a SHA-valued one is already the answer.
	Ref         string `json:"ref,omitempty"`
	RevisionSha string `json:"revisionSha,omitempty"`
	// The binding's CONFIGURATION version at resolution — a counter, never a git object.
	ConfigRevision string `json:"configRevision,omitempty"`
	// REMOTE (ask the remote) | RUNNER_LOCAL (one named machine's checkout is authoritative).
	RefAuthority string `json:"refAuthority"`
	// How to ask, as opposed to what is being asked: not part of the frozen selector.
	RemoteName        string `json:"remoteName,omitempty"`
	AuthorityRunnerID string `json:"authorityRunnerId,omitempty"`
	// Commits the baseline must contain (gate G5).
	RequiredContains []string `json:"requiredContains,omitempty"`
	// The pin. Set exactly when State is PINNED; from then on it is read and never re-derived.
	BaseSha            string `json:"baseSha,omitempty"`
	ResolvedAt         string `json:"resolvedAt,omitempty"`
	ResolvedByRunnerID string `json:"resolvedByRunnerId,omitempty"`
	RefusalCode        string `json:"refusalCode,omitempty"`
}

// SourcePinRequest reports what the machine that owns the repository concluded (§6.3 step 3).
// Exactly one half is sent: a resolved commit to freeze, or the gate's refusal code.
type SourcePinRequest struct {
	BaseSha string            `json:"baseSha,omitempty"`
	Refusal *SourcePinRefusal `json:"refusal,omitempty"`
}

type SourcePinRefusal struct {
	Code   string                 `json:"code"`
	Detail map[string]interface{} `json:"detail,omitempty"`
}

// SourcePinResponse is what is frozen NOW, which is not always what this runner asked for: a loser
// of the compare-and-set is handed the WINNER's pin with WonRace false (SR30). A worktree already
// exists on that commit, so adopting it is the only answer that keeps one session to one baseline.
type SourcePinResponse struct {
	State              string `json:"state"`
	BaseSha            string `json:"baseSha,omitempty"`
	ResolvedAt         string `json:"resolvedAt,omitempty"`
	ResolvedByRunnerID string `json:"resolvedByRunnerId,omitempty"`
	RefusalCode        string `json:"refusalCode,omitempty"`
	WonRace            bool   `json:"wonRace"`
}

// Interactive sessions (Route B) — wire DTOs mirroring @orbit/shared.

// TurnAttachment references one attachment to fetch for a user turn: its id, MIME type,
// and original filename. The bytes come from the runner-scoped
// GET /runner/sessions/:id/attachments/:attId; the type decides how it's fed to claude
// (image/PDF inlined as a content block, anything else written to the worktree).
type TurnAttachment struct {
	ID       string `json:"id"`
	MimeType string `json:"mimeType"`
	FileName string `json:"fileName,omitempty"`
}

type AttachmentCreateResponse struct {
	ID string `json:"id"`
}

// RunInboxResponse is the next user turn to feed the live runtime.
// TurnID == "" means nothing is available (mirrors the empty-runId claim convention).
type RunInboxResponse struct {
	TurnID       string `json:"turnId"`
	TargetTurnID string `json:"targetTurnId,omitempty"`
	Seq          int    `json:"seq"`
	Kind         string `json:"kind"`
	Content      string `json:"content,omitempty"`
	// Attachments for this (message) turn; the runner fetches each blob and dispatches on
	// its type (image/PDF → content block, else → written to the worktree). Nil if none.
	Attachments []TurnAttachment `json:"attachments,omitempty"`
	// ExternalSender is who outside Orbit sent this message — a member of a connected Feishu group
	// (docs/feishu-bot-design.md §8.2) — on the first delivery of a message or steer only. The inbox
	// fetch appends a block saying so after the words (external_sender.go), so the agent does not
	// take them as the account owner's. Nil for every other turn and from an older control plane.
	ExternalSender *ExternalSender `json:"externalSender,omitempty"`
	// RuntimeStarted: this message turn is handed out again and the control plane already holds an event saying its
	// runtime started, so Content is a continuation. Absent from an older control plane.
	RuntimeStarted bool `json:"runtimeStarted,omitempty"`
	// Env is the process environment to re-spawn the engine with, sent only on a `reload` that
	// moved the session to another provider on the same runtime (a second account with the same
	// vendor, say). It REPLACES job.Agent.Env, so the previous provider's variables go with it —
	// an empty (non-nil) map is how a move onto a self-authenticating built-in engine arrives.
	// Nil on every other reload, meaning the environment did not change.
	Env map[string]string `json:"env,omitempty"`
	// SteerRequeue: only on a `steer`, and only from a control plane that understands
	// `steer_requeue` — that a steer which provably never reached the engine may be filed back
	// as the ordinary message it would have been had it arrived a moment later.
	//
	// Absent is false, which is exactly right for an older control plane: its turn-complete
	// does not read `subtype` at all, so a `steer_requeue` sent to it acks the row and the
	// message is gone. False here means a provably-undelivered steer is reported as a visible
	// failure instead — worse for the person, but nothing is lost.
	SteerRequeue bool `json:"steerRequeue,omitempty"`
	// TaskAcceptance marks the server-generated EXECUTABLE command. It always runs synchronously so the
	// control plane receives one definitive exit code, even if its text ends in `&`.
	TaskAcceptance bool `json:"taskAcceptance,omitempty"`
	// AcceptanceTimeoutSeconds is the wall-clock budget the TASK declared for that command, read
	// off the task at dequeue and sent with the work it bounds. Absent (0) is the overwhelmingly
	// common case and means the runner's own default applies — see shellTurnBudget, which is the
	// only thing that reads this. Meaningful only alongside TaskAcceptance: an interactive
	// `!`-shell is never run under a task's budget.
	//
	// An expired budget reports "budget" alongside the diagnostic exit code.
	AcceptanceTimeoutSeconds int `json:"acceptanceTimeoutSeconds,omitempty"`
	// fetch numbers the poller's fetch that brought this turn (inboxPoller.stale).
	fetch int
}

// AbandonedSteer is a mid-turn message a dead runner process left leased, handed to the process
// taking the session over so it can be answered for. Whether it reached the engine is unknowable
// from either side, so it is never re-delivered — it is reported as undelivered and settled.
type AbandonedSteer struct {
	TurnID  string `json:"turnId"`
	Content string `json:"content"`
	// Announced: this steer already has a `user` event in the transcript, so the report only has
	// to amend that bubble. False means the dead process never got that far and the report has to
	// open one too — emitting a second for a turn that already has one shows the message twice.
	Announced bool `json:"announced"`
}

// ActivateTurnLeasesResponse answers the activation that makes one engine generation a session's
// sole inbox consumer.
type ActivateTurnLeasesResponse struct {
	AbandonedSteers []AbandonedSteer `json:"abandonedSteers,omitempty"`
}

type ReclaimSession struct {
	SessionID string `json:"sessionId"`
	Title     string `json:"title"`
	// Status lets the runner rebuild every still-open session supervisor while
	// consuming an active-turn permit only for work that was actually RUNNING.
	// Empty is retained for compatibility with older servers whose reclaim list
	// contained RUNNING sessions only.
	Status           string `json:"status,omitempty"`
	Provider         string `json:"provider,omitempty"`
	SessionUUID      string `json:"sessionUuid"`
	RuntimeSessionID string `json:"runtimeSessionId,omitempty"`
	LeaseOwner       string `json:"leaseOwner,omitempty"`
	MaxSeq           int    `json:"maxSeq"`
	// RanElsewhere, cf. ClaimedSession.RanElsewhere.
	RanElsewhere bool `json:"ranElsewhere,omitempty"`
	// ImportSourceCwd, cf. ClaimedSession.ImportSourceCwd: non-nil only while a transcript
	// import is unfinished, and it names the cwd the runner locates the transcript from.
	ImportSourceCwd *string `json:"importSourceCwd,omitempty"`
	// SeedFromRecord, cf. ClaimedSession.SeedFromRecord: a runner that restarted before the engine took the handoff
	// starts the new conversation again, rather than resume one the handoff never reached.
	SeedFromRecord *SessionHandoffSeed `json:"seedFromRecord,omitempty"`
	// ImportOnly, cf. ClaimedSession.ImportOnly: the reclaimed session is an unfinished import
	// on a control plane that ends the claim with the import, so finishing it here does not
	// spawn either — a runner that restarted mid-import must not warm an engine for a
	// conversation nobody has spoken to.
	ImportOnly bool            `json:"importOnly,omitempty"`
	Agent      AgentExecConfig `json:"agent"`
	// WorkDir is claude's cwd for this session, from the session's agent.
	WorkDir string `json:"workDir,omitempty"`
	// Injected into the claude process, cf. ClaimedSession.AgentID/TaskID.
	AgentID string `json:"agentId,omitempty"`
	TaskID  string `json:"taskId,omitempty"`
	// AllowOrchestration, cf. ClaimedSession.AllowOrchestration.
	AllowOrchestration bool `json:"allowOrchestration,omitempty"`
	// WatchesDisabled and WikiDisabled, cf. ClaimedSession: the apiserver says them on reclaim as on
	// claim, because a reclaimed session's engine is spawned again from this row and either switch
	// may have moved since the session was first claimed.
	WatchesDisabled bool `json:"watchesDisabled,omitempty"`
	WikiDisabled    bool `json:"wikiDisabled,omitempty"`
	// DocumentsDisabled, cf. ClaimedSession.
	DocumentsDisabled bool `json:"documentsDisabled,omitempty"`
	// BrowserEnabled, cf. ClaimedSession.BrowserEnabled, said on reclaim for the same reason.
	BrowserEnabled bool `json:"browserEnabled,omitempty"`
	// SandboxEnabled, cf. ClaimedSession.SandboxEnabled, said on reclaim for the same reason.
	SandboxEnabled bool `json:"sandboxEnabled,omitempty"`
	// PreviewEnabled, cf. ClaimedSession.PreviewEnabled, said on reclaim for the same reason.
	PreviewEnabled bool `json:"previewEnabled,omitempty"`
	// ServicesEnabled, cf. ClaimedSession.ServicesEnabled, said on reclaim for the same reason.
	ServicesEnabled bool `json:"servicesEnabled,omitempty"`
	// WorkflowsDisabled, cf. ClaimedSession: the Agent's switch may have moved since the session was first claimed.
	WorkflowsDisabled bool `json:"workflowsDisabled,omitempty"`
	// NoMachineLogin and NoMachineSetup, cf. ClaimedSession.
	NoMachineLogin bool `json:"noMachineLogin,omitempty"`
	NoMachineSetup bool `json:"noMachineSetup,omitempty"`
	// ScheduleRun, cf. ClaimedSession.ScheduleRun.
	ScheduleRun bool `json:"scheduleRun,omitempty"`
	// OpenedBy, cf. ClaimedSession.OpenedBy.
	OpenedBy string `json:"openedBy,omitempty"`
	// OrchestrationToken is freshly persisted for the reclaimed runtime, cf. ClaimedSession.
	OrchestrationToken string `json:"orchestrationToken,omitempty"`
	// Branch is the session's worktree branch, cf. ClaimedSession.Branch.
	Branch string `json:"branch,omitempty"`
	// Pending machine switch. Both fields must name the same verified handoff.
	MoveSyncRef string `json:"moveSyncRef,omitempty"`
	MoveSyncSha string `json:"moveSyncSha,omitempty"`
	// CodelessCheckout and CodelessBranch, cf. ClaimedSession.
	CodelessCheckout bool   `json:"codelessCheckout,omitempty"`
	CodelessBranch   string `json:"codelessBranch,omitempty"`
	// AutoInitGit, cf. ClaimedSession.AutoInitGit.
	AutoInitGit bool `json:"autoInitGit,omitempty"`
	// CreateWorkDir, cf. ClaimedSession.CreateWorkDir.
	CreateWorkDir bool `json:"createWorkDir,omitempty"`
	// DriveChat, cf. ClaimedSession.DriveChat.
	DriveChat bool `json:"driveChat,omitempty"`
	// WorkSubdir, cf. ClaimedSession.WorkSubdir.
	WorkSubdir string `json:"workSubdir,omitempty"`
	// MergeTarget, cf. ClaimedSession.MergeTarget.
	MergeTarget string `json:"mergeTarget,omitempty"`
	// Source, cf. ClaimedSession.Source. On reclaim it is read, never re-derived (SR29): a session
	// already PINNED comes back on the SHA its first claim froze.
	Source *SessionSource `json:"source,omitempty"`
}

type ReclaimResponse struct {
	Sessions []ReclaimSession `json:"sessions"`
	// NextAfter is the after of the next page of a snapshot asked for in pages (Transport.reclaim); "" on the last.
	NextAfter string `json:"nextAfter,omitempty"`
	// Scope is "needed" on a page asked for with scope=needed (Transport.reclaimNeeded) by a control plane that reads
	// by need; one older than the filter ignores the word and answers every open row without it.
	Scope string `json:"scope,omitempty"`
}

type TurnCompleteRequest struct {
	LeaseOwner string `json:"leaseOwner,omitempty"`
	TurnID     string `json:"turnId"`
	Status     string `json:"status"`
	Result     string `json:"result,omitempty"`
	// Error is what a failed turn failed with, when the runtime reports that as the turn's error
	// rather than as a reply (Codex). Result is then whatever the turn said before it died, so
	// without this the control plane recorded the agent's last sentence as the failure's reason.
	Error string `json:"error,omitempty"`
	// Failure is what a FAILED turn failed with, as its engine adapter classified it (engine_failure.go,
	// docs/routing-account-health-design.md §5.1); nil when it is not classified. Error keeps its words.
	Failure *RunFailure `json:"failure,omitempty"`
	// Admission is sent on a FAILED turn only, false included: whether the turn ended before the engine
	// produced any reply, tool call or billed token (§5.2). Nil on every other turn.
	Admission *bool `json:"admission,omitempty"`
	// NothingRan is the runner's word on whether the engine may have acted on a FAILED turn's message, where that is
	// not what Admission measured (promptTaken). Only the control plane's re-send reads it; nil leaves it to Admission.
	NothingRan *bool `json:"nothingRan,omitempty"`
	// FailureCode is the code a FAILED turn's failure was decided with, when the runner decided one
	// (failure_code.go, e.g. ENGINE_EXITED); "" otherwise. The server ignores a code it does not know.
	FailureCode string `json:"failureCode,omitempty"`
	// ShellExitCode/ShellOutput are populated for synchronous shell turns. Pointers preserve
	// the difference between a real zero/empty result and an older runner that sent neither.
	ShellExitCode *int                   `json:"shellExitCode,omitempty"`
	ShellOutput   *string                `json:"shellOutput,omitempty"`
	// Only a server-queued acceptance shell reports these. A runner stop stays local.
	AcceptanceEndReason  string `json:"acceptanceEndReason,omitempty"`
	AcceptanceDurationMs *int64 `json:"acceptanceDurationMs,omitempty"`

	Subtype       string                 `json:"subtype,omitempty"`
	NumTurns      int                    `json:"numTurns"`
	CostUsd       float64                `json:"costUsd"`
	Usage         *TokenUsage            `json:"usage,omitempty"`
	ModelUsage    map[string]interface{} `json:"modelUsage,omitempty"`
	// RunningTotals says CostUsd and ModelUsage are Claude Code's running totals of one engine
	// process, and what that process started from, so the control plane books the turn's own share
	// (claude_running_totals.go). Nil from engines that report a turn's own numbers.
	RunningTotals *RunningTotals `json:"runningTotals,omitempty"`
	// UsageUnknown: the runtime measured no cost or tokens for this turn (DeepSeek Harness reports
	// neither). costUsd is then left off the wire instead of claiming a measured $0.
	UsageUnknown bool `json:"-"`
	// AcceptanceCutShort: a task's acceptance command whose context this runner ended before the command did
	// (runSynchronousShellTurn). Its exit code is the kill's, not the command's, so when the runner's own stop ended
	// it the completion is neither sent nor kept: the next process is handed the turn again and runs it
	// (completeTurn in session.go).
	AcceptanceCutShort bool `json:"-"`
	// Provider-neutral runtime session/thread id discovered during this turn.
	RuntimeSessionID string `json:"runtimeSessionId,omitempty"`
	// Worktree isolation, reported each turn so the web can show a LIVE status bar (branch +
	// running diff) while the session is still going — not just at terminal /complete.
	IsolationStatus string        `json:"isolationStatus,omitempty"`
	ChangedFiles    []ChangedFile `json:"changedFiles,omitempty"`
	// BaseSha is the healed fork point used for ChangedFiles/ChangedDiff.
	BaseSha string `json:"baseSha,omitempty"`
	// BranchSha is the tip of the effective branch (see SessionLiveState.BranchSha).
	BranchSha string `json:"branchSha,omitempty"`
	// BranchCommits are the branch's commits from its base to BranchSha, newest first (branch_commits.go); null
	// when the runner could not read them, which leaves the stored list as it was.
	BranchCommits []BranchCommit `json:"branchCommits"`
	// Per-file unified diffs (capped) for the same uncommitted worktree state, so the web
	// can open a file's diff on demand without a round-trip back to this runner.
	ChangedDiff []FilePatch `json:"changedDiff,omitempty"`
	// Whether the worktree has uncommitted changes (drives Commit vs Merge). No omitempty
	// (false must be sent so a just-committed tree flips the bar to Merge).
	WorktreeDirty bool `json:"worktreeDirty"`
	// BranchMerged: the branch already landed in the default merge target (see SessionLiveState).
	// The turn-end snapshot an idle session shows, so an out-of-band merge is reflected here too.
	// No omitempty (false must be sent so the server can clear a stale true).
	BranchMerged bool `json:"branchMerged"`
	// WorktreeBranch: the worktree's actual current HEAD branch (see SessionLiveState.WorktreeBranch).
	WorktreeBranch string `json:"worktreeBranch,omitempty"`
	// DefaultMergeTarget: see SessionLiveState. Set for every engine by completeTurn (session.go).
	DefaultMergeTarget string `json:"defaultMergeTarget,omitempty"`
	// ReleaseProtocol declares the session-release protocol on this report (session_release.go): set only on a failed
	// turn's report, by turnCompleteReporting, while the server offers it. The body says it because the runner link
	// carries no request header of its own.
	ReleaseProtocol string `json:"releaseProtocol,omitempty"`
	// Draining says the pool drains for an update as the turn ends (docs/runner-update-drain-design.md §7.3): the
	// control plane then keeps no slot for a queued follow-up and answers PENDING, which parks the session here instead
	// of holding the follow-up. Set by turnComplete on every completion it sends, as the inbox fetch says draining=1.
	Draining bool `json:"draining,omitempty"`
}

// TurnCompleteResponse carries the control-plane status after the ack. Newer
// servers keep RUNNING when a queued follow-up is ready, and return
// AWAITING_INPUT only when this runner may release its active-turn permit. Older
// servers returned only {ok:true}; transport.go treats an omitted status as the
// historical AWAITING_INPUT behavior.
type TurnCompleteResponse struct {
	OK            bool   `json:"ok"`
	Status        string `json:"status,omitempty"`
	SessionStatus string `json:"sessionStatus,omitempty"`
}

type RunEvent struct {
	Seq     int                    `json:"seq"`
	Type    string                 `json:"type"`
	TS      string                 `json:"ts"`
	TurnID  string                 `json:"turnId,omitempty"`
	Payload map[string]interface{} `json:"payload"`
}

type RunEventBatch struct {
	LeaseOwner string     `json:"leaseOwner,omitempty"`
	Events     []RunEvent `json:"events"`
}

type TokenUsage struct {
	InputTokens              int `json:"input_tokens"`
	OutputTokens             int `json:"output_tokens"`
	CacheCreationInputTokens int `json:"cache_creation_input_tokens"`
	CacheReadInputTokens     int `json:"cache_read_input_tokens"`
}

// ChangedFile is one file a worktree-isolated session changed, computed by the runner
// (git diff baseSha..branch) at completion. Additions/Deletions are -1 for binary files.
type ChangedFile struct {
	Path      string `json:"path"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
	Status    string `json:"status"`
}

// FilePatch carries one changed file's full unified-diff text (git diff vs base), reported
// alongside the ChangedFile stats so the web can show a file's diff on demand. Patch is
// empty for binary/omitted files; Truncated marks a diff dropped for exceeding the size cap.
// A changed picture's entry carries its blur-up placeholder instead (worktree_image_preview.go):
// Preview is a data URL of a tiny copy, which the web draws blurred at Width × Height, the
// picture's own pixel size, while the picture's bytes load.
type FilePatch struct {
	Path      string `json:"path"`
	Patch     string `json:"patch,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
	Preview   string `json:"preview,omitempty"`
	Width     int    `json:"width,omitempty"`
	Height    int    `json:"height,omitempty"`
}

// RunFinalizeRequest reports the terminal outcome of the runner process. It is not the
// user-facing Complete action, which changes a Session's lifecycleState to COMPLETED.
type RunFinalizeRequest struct {
	LeaseOwner       string                 `json:"leaseOwner,omitempty"`
	Status           string                 `json:"status"`
	Result           string                 `json:"result,omitempty"`
	Subtype          string                 `json:"subtype,omitempty"`
	Error            string                 `json:"error,omitempty"`
	Failure          *RunFailure            `json:"failure,omitempty"`   // the run's last FAILED turn's, on a FAILED end (§5.1)
	Admission        *bool                  `json:"admission,omitempty"` // the same turn's (§5.2)
	NothingRan       *bool                  `json:"nothingRan,omitempty"`  // the last FAILED turn's, else of an engine that did not start (runStartNothingRan)
	FailureCode      string                 `json:"failureCode,omitempty"` // the run's last ERROR's code, on a FAILED end (failure_code.go)
	ClaudeSessionID  string                 `json:"claudeSessionId,omitempty"`
	RuntimeSessionID string                 `json:"runtimeSessionId,omitempty"`
	NumTurns         int                    `json:"numTurns"`
	DurationMs       int                    `json:"durationMs"`
	CostUsd          *float64               `json:"costUsd,omitempty"` // nothing measures it at finalize: omitted, never a 0
	Usage            *TokenUsage            `json:"usage,omitempty"`
	ModelUsage       map[string]interface{} `json:"modelUsage,omitempty"`
	// Worktree isolation outcome (see worktree.go): the branch the work was committed to,
	// the base it forked from, what the runner did, and the per-file diff summary.
	Branch          string        `json:"branch,omitempty"`
	BaseSha         string        `json:"baseSha,omitempty"`
	IsolationStatus string        `json:"isolationStatus,omitempty"`
	ChangedFiles    []ChangedFile `json:"changedFiles,omitempty"`
	// Per-file unified diffs (capped) of the committed branch vs base, for on-demand viewing.
	ChangedDiff []FilePatch `json:"changedDiff,omitempty"`
	// MergeTargets is the repo's candidate merge-target branches at completion (see
	// SessionLiveState.MergeTargets), populating the ended session's "Merge to…" dropdown.
	MergeTargets []string `json:"mergeTargets,omitempty"`
	// DefaultMergeTarget: see SessionLiveState.
	DefaultMergeTarget string `json:"defaultMergeTarget,omitempty"`
	// WorktreeBranch: the worktree's actual HEAD branch at completion (see SessionLiveState); lets
	// the server flag / offer "Adopt" for a session that finished on an in-worktree checkout -b branch.
	WorktreeBranch string `json:"worktreeBranch,omitempty"`
	// WorktreeDetached reports a verified detached HEAD without supplying an empty branch name.
	WorktreeDetached bool `json:"worktreeDetached,omitempty"`
	// BranchSha is the tip of the effective branch once finalizeWorktree has committed what the
	// session left (see SessionLiveState.BranchSha): the commit a finished task's work is frozen as
	// (contract §10.5 O-L4). Empty on a park checkpoint (a CANCELLED end), which the next resume
	// undoes, and whenever git cannot resolve the tip.
	BranchSha string `json:"branchSha,omitempty"`
	// BranchCommits are the branch's commits from its base to BranchSha, newest first (branch_commits.go); null
	// when the runner could not read them, which leaves the stored list as it was.
	BranchCommits []BranchCommit `json:"branchCommits"`
	// CaptureError is why the session's work did not reach its branch, including a save on a
	// detached HEAD. Empty on every finalize that captured the work on its branch.
	//
	// Without it the two outcomes are the same bytes on the wire — a run that changed nothing and a
	// run whose whole output is still sitting uncommitted both send no changedFiles — and the only
	// record of the difference was a line in this process's log. That is how a task reaches DONE on
	// an acceptance command that passed, with not one commit on its branch, and nothing anywhere
	// says so.
	CaptureError string `json:"captureError,omitempty"`
	// CaptureErrorCode is GIT_IDENTITY_MISSING when the work was not committed because git has no name or
	// email for CaptureErrorRoot, the repository whose .git/config the answer is saved to.
	CaptureErrorCode string `json:"captureErrorCode,omitempty"`
	CaptureErrorRoot string `json:"captureErrorRoot,omitempty"`
	// WorktreeDirty reports pending changes or detached work that still needs to reach the branch.
	// No omitempty: a clean checkout has to say false, or a server reads the field as unreported.
	WorktreeDirty bool `json:"worktreeDirty"`
	// The pushed tip includes any park checkpoint. Only set for machine switches.
	MoveSyncReport
}

// RunFinalizeResponse is the control plane's reply when the runner finalizes a run through
// /runner/sessions/:id/finalize. KeepCheckout is false only when the Session is Completed or
// in Trash; for any resumable end it is true, so the isolated worktree checkout is preserved
// for the resume, unless the disk runs short and it has nothing to lose (gcResumableCheckouts).
// False means the checkout has become ELIGIBLE for reclamation, not that the runner removes it
// here: gcWorktrees re-asks the same judgement (sessions/worktrees-removable) on every sweep and
// is the only thing that acts on it.
type RunFinalizeResponse struct {
	Ok           bool `json:"ok"`
	KeepCheckout bool `json:"keepCheckout"`
}

// WorktreesRemovableResponse lists which of the queried session ids have a removable
// checkout (Completed / in Trash / no longer a session); any id absent must be kept.
// Resumable is the other half: the kept sessions that are at rest here, with the branch their
// next message comes back on. An older control plane omits it, and nothing is resumable then.
// Ended is the kept sessions that are over here, ended or finished with no retry armed: gcResumableCheckouts takes
// their checkouts before those of sessions somebody is waiting on, and by the same rule, since a message can still
// resume them. Branch is empty for one that has none. An older control plane omits it too.
type WorktreesRemovableResponse struct {
	Removable []string `json:"removable"`
	Resumable []struct {
		ID     string `json:"id"`
		Branch string `json:"branch"`
	} `json:"resumable,omitempty"`
	Ended []struct {
		ID     string `json:"id"`
		Branch string `json:"branch"`
	} `json:"ended,omitempty"`
}

type Manifest struct {
	Version                   string `json:"version"`
	CapabilityRevision        int    `json:"capabilityRevision,omitempty"`
	SchemaRevision            int    `json:"schemaRevision,omitempty"`
	MinimumCapabilityRevision int    `json:"minimumCapabilityRevision,omitempty"`
	MinimumSchemaRevision     int    `json:"minimumSchemaRevision,omitempty"`
	ContractDigest            string `json:"contractDigest,omitempty"`
	// Assets is keyed by platformKey ("linux-x64", "darwin-arm64", "windows-x64", …), plus
	// "launcher-windows-<arch>" for the orbit-launcher.exe install.ps1 places beside orbit.exe, which
	// a self-update leaves as it is. A control plane older than the field publishes none;
	// downloadAndSwap then installs unverified, with a warning.
	Assets map[string]ManifestAsset `json:"assets,omitempty"`
	// RunsAssignedRelease says a runner of this release runs the release its control plane assigns
	// it (assignedManifest) rather than whatever /dl/version.json names — so it is a release that can
	// be rolled back to. Absent from releases built before assignment.
	RunsAssignedRelease bool `json:"runsAssignedRelease,omitempty"`

	// Not in version.json: where publishedManifest found it, and what the assignment said about it.
	dir      string // the /dl subdirectory holding this release's assets: "" or "previous/"
	rollback bool   // the control plane moved its release pointer back to this release
}

// ManifestAsset is one platform's download in /dl/version.json, as cmd/release-manifest writes it:
// File is its name under <origin>/dl/ (orbit-<platform>.gz), and SHA256 the lowercase hex SHA-256
// of that file's bytes exactly as served — the gzip stream, not the binary inside it — so a client
// checks the download before it decompresses anything.
type ManifestAsset struct {
	File   string `json:"file,omitempty"`
	SHA256 string `json:"sha256,omitempty"`
}

// PermissionRule mirrors @orbit/shared: a claude permission rule to add for the rest of
// the session so future "same kind" calls are auto-allowed. ToolName is the gated tool;
// RuleContent narrows it (Bash uses a command prefix like "git commit:*") — empty means
// allow every call to that tool.
type PermissionRule struct {
	ToolName    string `json:"toolName"`
	RuleContent string `json:"ruleContent,omitempty"`
}

// ApprovalDecisionResponse mirrors @orbit/shared: the resolved decision returned by
// the approval long-poll. Status "PENDING" means the window elapsed undecided.
type ApprovalDecisionResponse struct {
	DecidedByID   string `json:"decidedById,omitempty"`
	StandingGrant bool   `json:"standingGrant,omitempty"`
	ID            string `json:"id"`
	Status        string `json:"status"`
	Behavior      string `json:"behavior,omitempty"`
	Message       string `json:"message,omitempty"`
	// AskUserQuestion only: the human's picks, keyed by question text -> selected
	// option labels. Fed back to claude as the tool's updatedInput.answers.
	Answers map[string][]string `json:"answers,omitempty"`
	// Set when the human chose "allow + remember same kind": fed back to claude as
	// updatedPermissions so its engine auto-allows matching calls for the session. A
	// compound Bash line yields one rule per distinct sub-command.
	RememberRules []PermissionRule `json:"rememberRules,omitempty"`
	// Deprecated: the primary (first) rule, kept for forward-compat with control planes
	// that don't send the array yet. Prefer RememberRules.
	RememberRule *PermissionRule `json:"rememberRule,omitempty"`
	// The owner's "Create and start" on a single task create card (orbit_task_create): the yes
	// also asks for the new task to be started at once, exactly as task_create's startNow does.
	// The server sends it only on such an ALLOWED card; absent, the yes only creates.
	StartAfterCreate bool `json:"startAfterCreate,omitempty"`
	// An orbit_agy_hooks_trust card only (antigravity_hook_trust.go). AgyHookTrust is the record the owner's
	// "Review and trust" wrote, read back from the server's table: an ALLOWED answer without it trusts nothing.
	// UseBypass is their "Use Bypass for this session": the card is declined and the server has moved the session
	// to Bypass. The held turn takes the mode from this answer; the reload that carries it follows the turn.
	AgyHookTrust *AgyHookTrust `json:"agyHookTrust,omitempty"`
	UseBypass    bool          `json:"useBypass,omitempty"`
}

// resolveRememberRules prefers the array form, falling back to the deprecated singular
// RememberRule so a control plane that hasn't adopted the array yet still works.
func (d ApprovalDecisionResponse) resolveRememberRules() []PermissionRule {
	if len(d.RememberRules) > 0 {
		return d.RememberRules
	}
	if d.RememberRule != nil {
		return []PermissionRule{*d.RememberRule}
	}
	return nil
}

// Run-event type strings — mirror RunEventType in @orbit/shared.
const (
	evSystem        = "system"
	evAssistant     = "assistant"
	evTextDelta     = "text_delta"
	evThinking      = "thinking"
	evThinkingDelta = "thinking_delta"
	evToolUse       = "tool_use"
	evToolOutput    = "tool_output"
	evToolResult    = "tool_result"
	evError         = "error"
	// Interactive sessions (Route B)
	evUser    = "user"
	evTurnEnd = "turn_end"
	// What the person will probably type next, predicted by Claude Code after a turn ended
	// (claude_prompt_suggestion.go). Durable, and filed against the turn it follows.
	evPromptSuggestion = "prompt_suggestion"
	// How far a user message got on its way into the engine's conversation: enqueued ->
	// written -> acknowledged, or failed with a reason (claude_delivery.go). The `user`
	// event that opens a turn carries its own first state; this reports every one after.
	evUserDelivery = "user_delivery"
	evInterrupt    = "interrupt"
	// Background shells (Bash run_in_background): durable lifecycle signal parsed from
	// Claude's <task-notification> user message, and the live tail of the output file.
	evBackgroundTask   = "background_task"
	evBackgroundOutput = "background_output"
	// How far a background agent or workflow has got (claude_task_progress.go). Live-only, like
	// background_output: the control plane broadcasts it and never stores it.
	evTaskProgress = "task_progress"
)

// Run statuses — mirror RunStatus in @orbit/shared.
const (
	stPending       = "PENDING"
	stRunning       = "RUNNING"
	stSucceeded     = "SUCCEEDED"
	stFailed        = "FAILED"
	stCancelled     = "CANCELLED"
	stAwaitingInput = "AWAITING_INPUT"
	stInterrupted   = "INTERRUPTED"
)
