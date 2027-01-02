import type { AgyHookTrust } from './agyHookTrust';
import type { OwnerConfirmationNotReviewedReason } from './owner-confirmation-review';
import type { MainCheckoutRunnerRequest } from './mainCheckoutGit';
import type { ConditionProbe, ConditionSampleReport } from './condition';
import type { RunFailure } from './runFailureKind';
// The wire contract shared by the control plane, the Go runner, the web app and the native
// clients.
//
// NOTE ON `agent*` NAMES. The entity formerly called Agent is now a Workspace (migration 0094):
// it names a machine and a checkout, and holds no prompt, tools or permission posture — the
// actor is the Session and the word `agent` belongs to it. Everything on the server, in the
// database and in the web app was renamed. THIS FILE WAS NOT, deliberately: these are the field
// names already baked into shipped iOS/macOS builds, browser tabs nobody reloaded and runners
// that have not self-updated. Renaming them here renames them on the wire, which is a hard break
// for every one of those. So `agentId`, `agent`, `agentName`, `agentIds` and `AgentExecConfig`
// stay, and the server serves both spellings (WorkspaceAliasInterceptor) until the field has
// rolled over. Read `agent*` here as "workspace, under its shipped name".
//
// `AgentProvider` is unrelated to either — it is the runtime (claude | codex | kimi | opencode |
// antigravity).
import {
  AgentProvider,
  PermissionMode,
  RunnerStatus,
  RunStatus,
  SessionFilingState,
  SessionLifecycleState,
  SessionRunState,
  SessionState,
} from './enums';
import { ModelUsage, NormalizedRunEvent, TokenUsage } from './events';
import { SessionSourceSnapshot } from './source';
import type { WikiRepoOpCommand } from './wikiRepoOps';
import type { ApprovalTranslation } from './translation';
import type { ManagedRunnerSleepRequest, ManagedRunnerWorkload } from './managedRunner';
import type { ExternalMessageFrom } from './session-message';
import type { SessionBackgroundFields, SessionPhaseFields } from './session-phase';
import type { SessionFailureFields } from './sessionFailureReason';
import type { OpenCodeFreeModel } from './openCodeFreeModels';
import type { OrbitModel } from './orbitModels';
import type { TimelineMarkerKind } from './timelineMarkers';
import type { GuideProbeCommand } from './help';

/** Why an ended session cannot currently be resumed on its original runner. */
export type SessionResumeBlockedReason =
  'TRASHED' | 'ENDING' | 'NOT_TERMINAL' | 'NOT_STARTED' | 'MISSING_CONTEXT' | 'NO_RUNNER' | 'RUNNER_OFFLINE';

/**
 * Server-derived actions currently available for a session. Optional on containing
 * wire payloads so older/rolling servers and clients remain compatible.
 */
export interface SessionCapabilities {
  canSend: boolean;
  canResume: boolean;
  resumeBlockedReason: SessionResumeBlockedReason | null;
  /** Canonical capability for moving an Open session to Completed. */
  canComplete: boolean;
  /** @deprecated Compatibility alias of `canComplete`. */
  canArchive: boolean;
  canRestore: boolean;
}

/** A session folder as the Move panel lists it (`GET /sessions/:id/move-targets`). */
export interface SessionMoveFolder {
  id: string;
  name: string;
  /** Open sessions filed in it: completed ones and those in Trash aside. */
  sessionCount: number;
}

/** Another of the owner's workspaces, as a place to move a session to
 *  (docs/session-folders-move-design.md §5.2). */
export interface SessionMoveTarget {
  workspaceId: string;
  name: string;
  /** What the workspace's next session would start on — its badge, the workspace list's `lastProvider`. */
  provider: string;
  runnerId: string | null;
  runnerName: string | null;
  /** An offline runner does not stop the move; the session's next message waits for it. */
  runnerOnline: boolean;
  workDir: string | null;
  /** Null when the session can move here; otherwise why not, in English, shown as it is. */
  reason: string | null;
  /** How the agent's memory of the conversation comes along: `continues` — the same runner carries
   *  it over as it is; `rebuilt` — another runner rebuilds Claude's own conversation from Orbit's
   *  record, without most tool output and with the earlier part summarized when it is long;
   *  `handedOver` — the engine starts a new conversation, whichever runner it is on, and its first
   *  message carries a rendering of that record. */
  conversation: 'continues' | 'rebuilt' | 'handedOver';
  /** The folders the session can be filed in there. */
  folders: SessionMoveFolder[];
  /** The session is a project's coordinator and a new coordinator for that project could open here
   *  (enabled, with a runner) — the coordinator's Change offers "Start a new one there" when the
   *  conversation itself cannot come along. Always false for any other session. */
  startsCoordinator: boolean;
}

/** A per-session notification choice: follow the account preference, or always / never notify. */
export type SessionNotifyOverride = 'inherit' | 'on' | 'off';

/**
 * A session's Settings panel (docs/mocks/session-settings): what `GET /sessions/:id` carries as
 * `settings` and what `PATCH /sessions/:id/settings` answers with.
 */
export interface SessionSettings {
  /** The session's own variables, laid over the workspace's when the engine starts (session wins). */
  env: Record<string, string>;
  /** The session workspace's variables, as the workspace form shows them; read-only here. */
  workspaceEnv: Record<string, string>;
  notifyTurnFinished: SessionNotifyOverride;
  /** Approvals and questions. */
  notifyNeedsYou: SessionNotifyOverride;
  /** No pushes at all for this session while true. */
  muted: boolean;
  /** The engine is live and started before the session's env last changed: a restart is owed. */
  envPendingRestart: boolean;
}

/**
 * What a session has spent over all its turns: what `GET /sessions/:id` carries as `usage`, beside
 * `engineVersion` (the assigned runner's reported version of the session's engine, null when unknown).
 */
export interface SessionUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  costUsd: number;
  numTurns: number;
}

/** `PATCH /sessions/:id/settings`. Every field optional; an omitted one is unchanged. */
export interface SessionSettingsPatch {
  /** Replaces the whole session map; null clears it. Keys match ^[A-Za-z_][A-Za-z0-9_]*$, no ORBIT_*. */
  env?: Record<string, string> | null;
  notifyTurnFinished?: SessionNotifyOverride;
  notifyNeedsYou?: SessionNotifyOverride;
  muted?: boolean;
}

/**
 * `POST /sessions/:id/restart` (202): the live engine is reloaded with the session's env as it stands
 * when the runner takes the reload up. Refused 409 `ENGINE_NOT_RUNNING` once the engine has ended — its
 * next start already uses the new env.
 */
export interface SessionRestartResponse {
  queued: true;
  /** A turn is running now: the reload waits for it to end. */
  afterTurn: boolean;
}

/** `GET /sessions/:id/move-targets`: everything the Move panel and its confirmation need. */
export interface SessionMoveTargets {
  /** A session-wide refusal for machine switches only. */
  machineReason?: string | null;
  machines?: {
    machineId: string;
    runnerId: string;
    runnerName: string;
    runnerOnline: boolean;
    workDir: string;
    current: boolean;
    available: boolean;
    reason: string | null;
  }[];
  workspaceId: string | null;
  folderId: string | null;
  /** The folders of the session's own workspace. */
  folders: SessionMoveFolder[];
  /** Why the session cannot move to another workspace at all; null when it can. */
  reason: string | null;
  /** Still held (idle, or already being let go): the move releases it first, on the server. Kept for older clients that end
   *  it themselves; newer ones read it only for a coordinator's confirmation. */
  needsEnd: boolean;
  /** The branch its changes stay on in the old workspace's repository. */
  branch: string | null;
  /** Files the branch changed, and how many of those are not in `mergeTarget` yet. */
  changedFiles: number;
  unmergedFiles: number;
  mergeTarget: string | null;
  /** The project this session coordinates (`project.coordinator_session_id`), which moves with it:
   *  the project is coordinated from wherever the session goes. Null for any other session. */
  coordinates: { projectId: string; title: string } | null;
  targets: SessionMoveTarget[];
}

/** What actually happens to an action the session's policy has not pre-approved. */
export type UnapprovedAction = 'ask' | 'deny' | 'allow';

/** Whether a runtime can put a human in the loop at all. */
export type ApprovalSupport = 'full' | 'partial' | 'none';

/**
 * What a session's permission mode MEANS on the runtime that actually runs it.
 *
 * A permission mode is the user's intent ("ask me before you act"), but only some runtimes can
 * honor it: Claude and Kimi can block on a human, OpenCode and Antigravity run non-interactive,
 * and Codex is currently started with approvals off. Left underived, the same mode silently meant three
 * different things depending on the engine — including "you will be asked" resolving to "nothing
 * is ever asked, everything is allowed". This is the server's single answer to "what will this
 * session actually do", so clients can show it instead of implying the mode is universal.
 *
 * Optional on wire payloads: rolling servers/clients, and sessions on a custom (BYOK) provider
 * slug whose borrowed runtime cannot be resolved from the session row alone, simply omit it.
 */
export interface PermissionSemantics {
  /** The session's configured mode, echoed so a client can show intent vs. reality together. */
  mode: string;
  unapproved: UnapprovedAction;
  approvalSupport: ApprovalSupport;
  /** False when the runtime cannot deliver what the mode asks for. */
  honored: boolean;
  /** Why, whenever the guarantee is not the plain reading of the mode. */
  note?: string;
  /**
   * `note` compressed to a clause that fits on a picker row, e.g. "not enforced here, everything
   * is allowed". Present exactly when `honored` is false. Carried here rather than rebuilt from
   * `honored`/`unapproved` at each render site: a caller that re-derives the wording is a caller
   * that can disagree with this table, which is how a Codex session came to be told it needed a
   * newer Claude model.
   */
  shortNote?: string;
}

/**
 * Everything a runner needs to drive Claude Code for one session. Mirrors the
 * relevant `@anthropic-ai/claude-agent-sdk` `query()` options.
 */
export interface AgentExecConfig {
  provider?: AgentProvider;
  model: string;
  appendSystemPrompt?: string;
  systemPrompt?: string;
  allowedTools: string[];
  disallowedTools: string[];
  permissionMode: PermissionMode;
  /** Provider reasoning effort/variant. Valid levels depend on the runtime model. */
  effort?: string;
  /** The runtime's fast lane: Claude Code's `/fast`, Codex's "Fast" (`priority`) service tier.
   *  Claude reads it once, from the settings file the runner writes, so there it moves only across
   *  a re-spawn; Codex takes it per request. Either way it travels on a `reload`, never a
   *  `setconfig`. */
  fastMode?: boolean;
  /** Spawn Claude Code with `--prompt-suggestions`, so each finished turn is followed by a
   *  `prompt_suggestion` event (docs/prompt-suggestions-design.md §3.1). Decided by the control
   *  plane on claim and reclaim; absent means off, so an older control plane never turns it on.
   *  Like fastMode it is read once, at spawn. */
  promptSuggestions?: boolean;
  /** The session serves a scheduled CHECK_ONLY run (docs/scheduled-tasks-design.md §6.2): in Plan, Codex then runs
   *  in its own read-only sandbox with no approvals, so it reads the checkout and the OS refuses writes. Absent on
   *  every other session, which keeps Codex's ordinary Plan (every command declined); an older runner ignores it. */
  scheduledCheckOnly?: boolean;
  /** The session, or the SubAgent, serves a run its schedule's condition started (docs/condition-triggers-design.md
   *  §7): the runner starts Claude Code with none of its own settings files, whose allow rules and hooks would run a
   *  command without the approval door hearing of it. Absent on every other session; an older runner ignores it. */
  conditionRun?: boolean;
  maxTurns?: number;
  maxBudgetUsd?: number;
  /** MCP server config passed through to the SDK (`mcpServers`). */
  mcpConfig?: Record<string, unknown>;
  /** Custom environment variables injected into the coding-engine process. */
  env?: Record<string, string>;
}

/**
 * What changed the mode a session's engine is actually running in (`session_permission_mode_change.cause`,
 * migration 1805):
 *  - CLAIM: a claim handed the runner this mode (for an engine that reports none, that is the mode it runs in);
 *  - OWNER_PICK: the owner's config change reached the engine (`client` names the app when the request said);
 *  - ENGINE_REPORT: the engine said it runs in another mode than the one recorded (Claude Code's init frame);
 *  - RUNNER_CORRECTION: the runner switched the engine itself (a `permission_mode_corrected` system event);
 *  - RESPAWN: the engine came back from a re-spawn in this mode;
 *  - ORBIT_CHANGE: a config change Orbit made, not the owner (a paused pinned task run moved to another model).
 */
export const PERMISSION_MODE_CHANGE_CAUSES = [
  'CLAIM',
  'OWNER_PICK',
  'ENGINE_REPORT',
  'RUNNER_CORRECTION',
  'RESPAWN',
  'ORBIT_CHANGE',
] as const;
export type PermissionModeChangeCause = (typeof PERMISSION_MODE_CHANGE_CAUSES)[number];

/** The system event subtype a runner reports a mode correction it made by itself with, carrying `mode`. */
export const PERMISSION_MODE_CORRECTED_EVENT_SUBTYPE = 'permission_mode_corrected';

/**
 * The system event subtype a runner reports a correction the engine would not take with (runner-go
 * claude_mode_correction.go): `mode` is the mode the engine stays in, `requested` the one asked for, `reason` the
 * engine's own words. Not a mode change: the mode recorded already is the one the engine said it settled on.
 */
export const PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE = 'permission_mode_correction_failed';

/**
 * Why a claim handed the runner another mode than the one the session asked for (`session_permission_mode_change.reason`,
 * migration 1807). A config change's setconfig or reload turn and a SubAgent's spawn make the same ones and no other
 * (migration 1811, SubagentAttempt.permissionModeSubstitution). They are the only substitutions, and none predicts
 * what the engine can do:
 *  - ROOT_RUNNER: Bypass on a runner that runs as root, where Claude Code exits before it says anything; Auto instead;
 *  - SCHEDULED_RUN: a scheduled run on Claude Code, which runs in Auto whatever its level;
 *  - CONDITION_RUN: a run its schedule's condition started, on Claude Code, which runs in Default whatever its level
 *    and whatever mode was asked for (migration 2203, docs/condition-triggers-design.md §7).
 */
export const CLAIM_PERMISSION_MODE_SUBSTITUTION_REASONS = ['ROOT_RUNNER', 'SCHEDULED_RUN', 'CONDITION_RUN'] as const;
export type ClaimPermissionModeSubstitutionReason = (typeof CLAIM_PERMISSION_MODE_SUBSTITUTION_REASONS)[number];

/** One change of the mode a session's engine actually runs in, oldest first on the session detail. */
export interface SessionPermissionModeChange {
  /** Null for the session's first recorded mode. */
  fromMode: string | null;
  toMode: string;
  cause: PermissionModeChangeCause;
  /** For OWNER_PICK, the app it came from (`web`, `ios`, `macos`, `android`, `terminal`) when known. */
  client: string | null;
  at: string;
  /** For a CLAIM, OWNER_PICK or ORBIT_CHANGE that handed the engine another mode than the one asked for: the mode
   *  asked for. Absent otherwise. */
  requestedMode?: string;
  /** And why (CLAIM_PERMISSION_MODE_SUBSTITUTION_REASONS). Absent otherwise. */
  reason?: ClaimPermissionModeSubstitutionReason;
  /** The order it was recorded in (migration 1810): two changes can share `at`, never `seq`. What a page of older
   *  changes continues from, and what tells one change from another. Absent from a server older than 1810. */
  seq?: number;
}

/**
 * The session detail's and list row's word on its mode. `permissionMode` is the owner's intent and is never
 * rewritten by normalization; `actualPermissionMode` is what the engine runs in (null until a claim since 1805,
 * and absent from an older server). Clients that read neither keep working: both are additions.
 */
export interface SessionPermissionModeFacts {
  permissionMode?: string | null;
  actualPermissionMode?: string | null;
  actualPermissionModeAt?: string | null;
  /** Detail only: the newest changes, oldest first (at most SESSION_PERMISSION_MODE_CHANGES_LIMIT). */
  permissionModeChanges?: SessionPermissionModeChange[];
  /** Detail only: whether older changes than those are recorded, read with GET /sessions/:id/permission-mode-changes
   *  ?before=<the oldest one's seq>. Absent from a server that does not page them. */
  permissionModeChangesHasMore?: boolean;
  /** Detail only: the newest correction to Auto Claude refused, while it still answers the newest change (Claude's
   *  report of the mode it stays in); null once a later change supersedes it, or when there is none. The refusal's own
   *  event (PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE) may have paged out of what a client loaded. Absent from a
   *  server older than migration 1821. */
  permissionModeCorrectionRefusal?: SessionPermissionModeCorrectionRefusal | null;
}

/** A correction to Auto the engine would not take, as the session detail carries it. */
export interface SessionPermissionModeCorrectionRefusal {
  /** The mode the engine stays in: the newest change's `toMode`. */
  mode: string;
  /** The mode the runner asked for. */
  requestedMode: string;
  /** The engine's own words (Claude Code's). */
  reason: string;
  /** When the runner said so. */
  at: string;
}

/** How many mode changes the session detail carries, and a page of older ones at most. */
export const SESSION_PERMISSION_MODE_CHANGES_LIMIT = 50;

/** GET /sessions/:id/permission-mode-changes?before=<seq>&limit=N: the changes recorded just before `seq` (the newest
 *  when it is absent), oldest first, and whether older ones remain. */
export interface SessionPermissionModeChangePage {
  changes: SessionPermissionModeChange[];
  hasMore: boolean;
}

// ─────────────────────────────── Runner ⇆ control plane ───────────────────────────────

export interface RunnerRegisterRequest {
  enrollmentToken: string;
  /** The runner (machine) name; defaults to the hostname. */
  name: string;
  /** The machine identity — recorded on the Runner (one Runner per machine). */
  hostname?: string;
  labels?: string[];
  maxConcurrent?: number;
  version?: string;
  /** Default project directory; agents (registered separately) run claude here. */
  workDir?: string;
}

export interface RunnerRegisterResponse {
  runnerId: string;
  /** Long-lived credential the runner stores locally and sends on every call. */
  runnerToken: string;
  /** The runner (machine) name. */
  name: string;
}

// ── Device-login flow (`orbit register` with no token, approved in the browser) ──

export interface DeviceStartRequest {
  /** The runner (machine) name; defaults to the hostname. */
  name: string;
  /** The machine identity — recorded on the Runner (one Runner per machine). */
  hostname?: string;
  labels?: string[];
  maxConcurrent?: number;
  version?: string;
  /** Default project directory; agents (registered separately) run claude here. */
  workDir?: string;
}

export interface DeviceStartResponse {
  /** Secret the CLI polls with — never shown to the user. */
  deviceCode: string;
  /** Short, human-typable code the user confirms in the browser. */
  userCode: string;
  /** Seconds the CLI should wait between polls. */
  interval: number;
  /** Seconds until the session expires. */
  expiresIn: number;
}

export interface DevicePollRequest {
  deviceCode: string;
}

export type DevicePollResponse =
  | { status: 'pending' }
  | { status: 'expired' }
  /** Denied on the approval page: nothing was minted, and the CLI stops. */
  | { status: 'denied' }
  | {
      status: 'approved';
      /** The machine runner credential the CLI stores and runs the loop with. */
      runnerId: string;
      runnerToken: string;
      /** The runner (machine) name. */
      name: string;
    };

/** A runner's own status, returned by `GET /api/runner/me` (used by `orbit status`). */
export interface RunnerMeResponse {
  id: string;
  name: string;
  status: RunnerStatus;
  online: boolean;
  lastHeartbeatAt: string | null;
  version: string | null;
  labels: string[];
  maxConcurrent: number;
  /** The agents registered under this machine runner. */
  agents: RunnerAgentSummary[];
}

/** One agent registered under a runner, as shown by `orbit status`. */
export interface RunnerAgentSummary {
  id: string;
  name: string;
  provider?: AgentProvider;
  agentKey?: string;
  workDir?: string;
}

/** One `/`-invocable asset (slash command or skill) discovered on a runner's
 *  filesystem, surfaced to the web composer for `/` autocomplete. */
export interface SlashCommandInfo {
  /** Invocation name without the leading slash, e.g. "commit". */
  name: string;
  description?: string;
  /** 'command' or 'skill' in the owning runtime's slash registry. */
  type?: 'command' | 'skill';
  /** Runtime that owns this asset. Absent means Claude for compatibility with old runners. */
  provider?: AgentProvider;
  /** The agent whose workDir this project-level asset was found in. Empty/undefined
   *  means host-level (the runtime's home config or the runner's default dir), shared by all agents;
   *  the web composer scopes `/` autocomplete to host assets + the session's agent. */
  agentId?: string;
  /** True for a name the runtime registers itself — a built-in skill (`/loop`), a
   *  plugin skill, or a namespaced command — learned from its protocol handshake instead
   *  of found on disk. Composers list these after the user's own commands and skills. */
  builtin?: boolean;
}

/** One model option reported by a runner runtime. For Codex this is derived from
 *  `codex debug models`, so newly shipped model slugs do not require a web release. */
export interface RunnerModelInfo {
  /** Runtime model id / slug, e.g. `gpt-5.6`; dsh ACP values are opaque configOptions tokens. */
  value: string;
  /** Human display name shown in pickers. */
  label: string;
  /** Provider catalog order; lower sorts first. */
  priority?: number;
  /** Max input/context window reported by the runtime, when available. */
  contextWindow?: number;
  /** Provider reasoning efforts accepted by this model. */
  reasoningLevels?: string[];
  defaultReasoningLevel?: string;
  /** Extra service tiers supported by this model, e.g. `priority`. */
  serviceTiers?: string[];
  /** The permission modes this model accepts, as the runner's own CLI answered for it — Claude
   *  gates Auto per model, and the answer belongs to the CLI that runs it rather than to a table
   *  in this repo. ABSENT means the runner could not say (an older runner, a probe that failed),
   *  which leaves `autoAvailable` on its static fallback for that model; present is authoritative,
   *  including when it withholds a mode. Does not encode the runner's own root-ness — that is
   *  `runsAsRoot`, and the two are composed by the caller. */
  permissionModes?: string[];
  /** Whether this model has the runtime's fast lane, from the same probe. Absent is "the runner
   *  could not say" and false is "it said no"; only the first falls back to the static table. */
  fastMode?: boolean;
  /** Every setting the model takes beside its name, as the runtime lists them: Cursor CLI's effort,
   *  context size, fast lane and thinking (runner-go cursor_models.go). Absent for a runtime that
   *  lists none. A Cursor session names the ones it sets in its model value (cursorModels.ts). */
  parameters?: RunnerModelParameter[];
}

/** One setting a model takes: the id that selects it, which is the model's own (one model's effort is
 *  `effort`, another's `reasoning_effort`), the values it accepts and the one it starts on. */
export interface RunnerModelParameter {
  id: string;
  label: string;
  category?: string;
  default?: string;
  values: Array<{ value: string; label: string }>;
}

/** Models a runner says its local runtimes can use. Keys are provider ids. Antigravity's rows
 *  come from `agy models`, whose slugs carry their level (`gemini-3.8-flash-high`): the runner
 *  folds them into one row per base model (`gemini-3.8-flash`) with its levels as
 *  `reasoningLevels`, and a session passes them back as `--model` and `--effort`. DeepSeek
 *  Harness reports opaque model and reasoning option values; preserve them for ACP
 *  session/set_config_option without reconstructing ids or inventing context windows. */
export type RunnerModelCatalog = Partial<Record<AgentProvider, RunnerModelInfo[]>>;

/** Effective default model reported by each built-in runtime on one runner heartbeat. This is
 *  read-only capability state; user selections are persisted on Session instead. */
export type RuntimeDefaultModels = Partial<Record<AgentProvider, string>>;

/** One rate-limit window from a provider quota snapshot. Claude reports named
 *  5-hour / weekly windows; Codex reports primary / secondary windows; Kimi Code reports named
 *  5-hour / weekly / monthly ones (PlanUsageSnapshot.month). */
export interface PlanUsageWindow {
  /** Percent of the window consumed, 0..100. */
  utilization: number;
  /** ISO-8601 timestamp when the window resets, if the endpoint reported one. */
  resetsAt?: string;
  /** Provider-supplied/display label for dynamic windows, when known. */
  label?: string;
  /** Rolling window duration in minutes, when known. */
  windowDurationMins?: number;
}

/** One Claude model-scoped weekly limit (PlanUsageSnapshot.modelLimits). */
export interface PlanUsageModelLimit {
  /** The model's display name, as the endpoint gives it ("Fable"). */
  model: string;
  /** Percent of the limit consumed, 0..100. */
  utilization: number;
  resetsAt?: string;
  /** Whether this limit is the one binding the model now, as the endpoint says. */
  active: boolean;
}

/** A Claude login's extra usage (PlanUsageSnapshot.extraUsage). Amounts are in minor units of
 *  `currency` (10^exponent per unit); absent when the endpoint sent none. */
export interface PlanUsageExtraUsage {
  enabled: boolean;
  currency?: string;
  exponent?: number;
  usedMinor?: number;
  limitMinor?: number;
}

/** A Claude login's weekly-reset grants (PlanUsageSnapshot.resetGrants). */
export interface PlanUsageResetGrants {
  eligible: boolean;
  ineligibleReason?: string;
  /** Resets usable now, summed across grants. */
  resetsLeft: number;
  grants?: PlanUsageResetGrant[];
}

export interface PlanUsageResetGrant {
  id: string;
  label?: string;
  resetsLeft: number;
  usableNow: boolean;
  endsAt?: string;
}

export interface PlanUsageCredits {
  hasCredits: boolean;
  unlimited: boolean;
  balance?: string;
}

/** One Codex rate-limit bucket. The backend may provide additional
 *  model/product buckets alongside the canonical `codex` bucket. */
export interface PlanUsageRateLimit {
  limitId?: string;
  limitName?: string;
  primary?: PlanUsageWindow;
  secondary?: PlanUsageWindow;
  credits?: PlanUsageCredits;
}

/** Whether the runner process that wrote a {@link PlanUsageRateLimitReset} block can reset Codex
 *  rate-limit windows with an earned reset credit for the account it describes
 *  (docs/codex-rate-limit-reset-contract.md §4). */
export type CodexRateLimitResetSupport =
  | 'SUPPORTED'
  | 'CREDITS_UNAVAILABLE'
  | 'PROVIDER_UNSUPPORTED'
  | 'UNSUPPORTED_AUTH'
  | 'ACCOUNT_UNIDENTIFIED';

/** One earned reset credit as `account/rateLimits/read` details it, with the provider's unix-second
 *  timestamps spelled as ISO-8601 like every other plan-usage time. Display only. */
export interface PlanUsageRateLimitResetCredit {
  /** Opaque provider id. Protocol v1 never sends it back as `creditId`. */
  id: string;
  /** Provider `resetType`, passed through (`codexRateLimits`, `unknown`, or a newer value). */
  resetType: string;
  /** Provider `status`, passed through (`available`, `redeeming`, `redeemed`, `unknown`, ...). */
  status: string;
  /** ISO-8601, UTC, whole seconds. */
  grantedAt: string;
  /** ISO-8601, UTC, whole seconds; null when the provider says the credit does not expire. */
  expiresAt: string | null;
  title: string | null;
  description: string | null;
}

/** The provider's top-level `rateLimitResetCredits`. `availableCount` is the authoritative count.
 *  `credits` is detail and never a count: null means only the count is known, [] means details
 *  were fetched and none came back, and a list shorter than `availableCount` is truncated. */
export interface PlanUsageRateLimitResetCredits {
  availableCount: number;
  credits: PlanUsageRateLimitResetCredit[] | null;
}

/** Earned rate-limit reset state of one Codex account, carried inside that account's plan-usage
 *  snapshot: Default's beside Default's windows, an added slot's in its entry under `accounts`
 *  (contract v2, docs/codex-rate-limit-reset-contract.md §12). Absent from runners that predate the
 *  contract, and from an account the runner has not read one for, which every reader treats as
 *  "reset not offered" — never as "zero credits". */
export interface PlanUsageRateLimitReset {
  /** The block format version: 1, which contract v2 keeps (CODEX_RATE_LIMIT_RESET_PROTOCOL_VERSIONS.block). */
  protocolVersion: number;
  support: CodexRateLimitResetSupport;
  /** Non-sensitive account fingerprint, `cxa1_` + 32 hex. Present exactly when `support` is
   *  SUPPORTED or CREDITS_UNAVAILABLE. */
  accountFingerprint?: string;
  /** Non-null exactly when `support` is SUPPORTED. */
  rateLimitResetCredits: PlanUsageRateLimitResetCredits | null;
  /** When the runner STARTED the read this block came from: ISO-8601, UTC, milliseconds. */
  fetchedAt: string;
  /** The runner process that made the read: its heartbeat `leaseOwner`. */
  generation: string;
  /** That process's read counter, strictly increasing from 1. Orders blocks sharing a `fetchedAt`. */
  sequence: number;
}

/**
 * One engine's quota as a runner reports it.
 *
 * Kimi Code's (`PlanUsage.kimi`, provider `kimi`) is read from `GET <base_url>/usages` of the managed
 * Kimi Code provider in the account's config.toml, whose `usages` names four limits, each
 * `{used_ratio, reset_time}`. They land in named windows, each with `utilization = used_ratio × 100`
 * and `resetsAt = reset_time`:
 *
 *   usages.limit_5h           → fiveHour
 *   usages.limit_7d           → sevenDay
 *   usages.limit_month_total  → month
 *   usages.limit_month_code   → monthCode
 *
 * Its other accounts are under `accounts`, by id, the way Codex's and Claude's are.
 *
 * Cursor CLI's (`PlanUsage.cursor`, provider `cursor`) is read per account, with that account's own
 * saved sign-in, from Cursor's dashboard: `GetCurrentPeriodUsage` and `GetPlanInfo`
 * (docs/cursor-runtime-contract.md §11). It names its account (`account`), the plan (`planName`) and
 * the account's included usage this period (`includedUsage`), and no window: Cursor's percentages do
 * not say whether an account can run — 0% both for an account that used nothing and for one whose
 * use Cursor does not count there (Auto, the Free plan's requests) — so an account is spent only once
 * a turn on it met Cursor's usage limit, until its included usage resets (`includedUsage`). Every
 * other account is under `accounts`, by id, as for the engines above.
 */
export interface PlanUsageSnapshot {
  provider?: AgentProvider;
  /** Cursor CLI only: the account this snapshot is about — `default`, or the id of an account the
   *  runner added, the same as its key under `accounts` (RunnerEngineAccount.id). Absent from a
   *  snapshot that holds only other accounts. */
  account?: string;
  /** Cursor CLI only: the plan the account is on, in Cursor's words (`GetPlanInfo` `planInfo.planName`:
   *  "Free", "Pro", "Premium", …). Absent when GetPlanInfo did not answer. */
  planName?: string;
  /** Cursor CLI only: the account's included usage this period (PlanUsageIncludedUsage). Absent when
   *  Cursor's dashboard has not answered for the account and no turn on it has met its limit. */
  includedUsage?: PlanUsageIncludedUsage;
  /** Rolling 5-hour session limit. */
  fiveHour?: PlanUsageWindow;
  /** 7-day all-models limit. */
  sevenDay?: PlanUsageWindow;
  /** 7-day Opus-scoped limit (Max plans). */
  sevenDayOpus?: PlanUsageWindow;
  /** 7-day Sonnet-scoped limit. */
  sevenDaySonnet?: PlanUsageWindow;
  /** Claude only, display only: the endpoint's model-scoped weekly limits (`limits[]` of kind
   *  `weekly_scoped`), e.g. Fable's share of the weekly allowance. No quota decision reads them. */
  modelLimits?: PlanUsageModelLimit[];
  /** Claude only, display only: pay-as-you-go usage past the plan's limits (`spend`, else `extra_usage`). */
  extraUsage?: PlanUsageExtraUsage;
  /** Claude only, display only: the weekly-reset block (`cedar_ember`). Over OAuth it has so far always
   *  answered ineligible (`ineligibleReason: "surface"`): resets are used on claude.ai, never by Orbit. */
  resetGrants?: PlanUsageResetGrants;
  /** Kimi Code only: the monthly limit on everything the account spends (`usages.limit_month_total`). */
  month?: PlanUsageWindow;
  /** Kimi Code only: the monthly limit on coding use (`usages.limit_month_code`), beside `month`. */
  monthCode?: PlanUsageWindow;
  /** Codex primary rolling limit. */
  primary?: PlanUsageWindow;
  /** Codex secondary rolling limit. */
  secondary?: PlanUsageWindow;
  limitId?: string;
  limitName?: string;
  planType?: string;
  rateLimitReachedType?: string;
  credits?: PlanUsageCredits;
  /** All Codex limit buckets, in display order. */
  rateLimits?: PlanUsageRateLimit[];
  /** Codex earned rate-limit reset state of the account this snapshot is about
   *  (docs/codex-rate-limit-reset-contract.md): Default's here, an added slot's in its `accounts`
   *  entry. Read with codexRateLimitResetOf(planUsage, slot). Absent from older runners and from
   *  non-Codex snapshots. */
  rateLimitReset?: PlanUsageRateLimitReset;
  /** The snapshot of every other account on the runner — of Codex, Claude Code, Antigravity, Kimi
   *  Code or Cursor CLI — keyed by its id (RunnerEngineAccount.id); the windows beside it are Default's
   *  (codexAccountSnapshot). A Codex entry may carry its own reset block (contract v2 §12), ordered on
   *  its own; an entry of any other engine never does. Absent
   *  from older runners, and until the runner has read an account other than Default. On a runner
   *  Orbit serves with that engine's Default removed (RunnerEngineHealth.removedDefault), the windows
   *  beside it are the one remaining account's, and there are none when two or more remain. */
  accounts?: Record<string, PlanUsageSnapshot>;
  /** Antigravity only: the Google account's quota buckets from the runner's `/usage` probe
   *  (docs/antigravity-runtime-contract.md §16.6), flattened across agy's model groups. */
  buckets?: PlanUsageBucket[];
  /** Antigravity only: why the account's latest `/usage` read gave no buckets — agy ended it without
   *  Google's answer (PlanUsageReadError). Never beside `buckets`; absent from older runners. */
  readError?: PlanUsageReadError;
  /** ISO-8601 when the runner fetched this. */
  fetchedAt?: string;
}

/**
 * A quota read that ended without an answer, as the runner reports it for an Antigravity account: the
 * account stays signed in (Google did not refuse it), and the page says why its quota is missing
 * instead of "No quota reported".
 */
export interface PlanUsageReadError {
  /** agy's own error, its first line, at most 300 characters. */
  message: string;
  /** Whether it reads as the machine not reaching Google (connection cut, refused, timed out, a proxy). */
  network: boolean;
  /** ISO-8601 when the read was tried. */
  at: string;
}

/**
 * One Cursor CLI account's included usage this period, as Cursor's dashboard reports it to that
 * account's own token (docs/cursor-runtime-contract.md §11). Every field is absent when Cursor did not
 * send it: what was not read is unavailable, never 0.
 */
export interface PlanUsageIncludedUsage {
  /** How long a period is, as Cursor names it (`GetPlanInfo` `planInfo.includedUsagePeriod`):
   *  `weekly` for INCLUDED_USAGE_PERIOD_WEEKLY (measured on a paid plan), `monthly` for
   *  INCLUDED_USAGE_PERIOD_MONTHLY. Absent when Cursor names none — the Free plan, whose period is its
   *  billing month. */
  period?: 'weekly' | 'monthly';
  /** ISO-8601: when this period began (`GetCurrentPeriodUsage` `billingCycleStart`). */
  startsAt?: string;
  /** ISO-8601: when the included usage resets — `GetPlanInfo` `planInfo.includedUsageResetsAt` where
   *  Cursor sends it (a paid plan's week), else the end of the period `GetCurrentPeriodUsage` reports
   *  (`billingCycleEnd`: the Free plan's billing month, whose end is when its requests come back).
   *  Never `planInfo.billingCycleEnd`, which on a paid plan is the billing month, not the week. A
   *  spent account runs again then, and a retry Cursor's usage limit armed fires then. */
  resetsAt?: string;
  /** Share of the included usage used, in percent, as Cursor reports it (`GetCurrentPeriodUsage`
   *  `planUsage.totalPercentUsed`). Present only above 0: Cursor reports 0% for an account that used
   *  nothing and for one whose use it does not count there (Auto, the Free plan's requests), so a 0 is
   *  no reading — shown as unavailable, and never taken for room when accounts are ranked. A reading
   *  never says the account is spent, at 100% neither: past its included usage a paid plan can go on,
   *  on demand. */
  percentUsed?: number;
  /** Cents left of the included allowance (`GetCurrentPeriodUsage` `planUsage.remaining`). Present
   *  when Cursor sent dollar fields — including 0 when the allowance is exhausted (proto3 omits a
   *  zero remaining beside a present `limit`). Absent when Cursor named no remaining, never invented. */
  remainingCents?: number;
  /** Cents of included allowance this period (`planUsage.limit`, or `planInfo.includedAmountCents`
   *  when period usage named remaining but not limit). Absent when Cursor named none. */
  limitCents?: number;
  /** ISO-8601: when a turn on this account last met Cursor's usage limit ("Upgrade your plan to
   *  continue", contract §12) within this period. The account is spent from then until `resetsAt`; a
   *  later turn on it that ends well takes it back, and so does the next period. */
  limitReachedAt?: string;
}

/**
 * One Antigravity Google quota bucket, as agy's `/usage` reports it. Unlike a PlanUsageWindow this
 * says what is LEFT, as agy's own fraction: nothing is converted to a used percentage, and no
 * absolute quota is inferred from it.
 */
export interface PlanUsageBucket {
  /** agy's bucket id, e.g. `gemini-weekly`, `3p-5h` — which model group the limit belongs to. */
  id: string;
  /** The window it refills over, e.g. `weekly`, `5h`. */
  window: string;
  /** Share of the limit remaining, 0–1. Zero is a real answer: the bucket is spent. */
  remainingFraction: number;
  /** ISO-8601 when it refills; absent when agy gave none. */
  resetTime?: string;
}

/** Provider quota for the account a runner is logged into. Old runners report a
 *  flat Claude snapshot; newer runners may nest per-provider snapshots so one
 *  runner can surface several runtimes. */
export interface PlanUsage extends PlanUsageSnapshot {
  claude?: PlanUsageSnapshot;
  codex?: PlanUsageSnapshot;
  /** Kimi Code's accounts: Default's windows as the snapshot's own, every other account's under
   *  `accounts` (the mapping from Kimi's `usages` is on PlanUsageSnapshot). */
  kimi?: PlanUsageSnapshot;
  /** Cursor CLI's accounts: Default's snapshot as its own, every other account's under `accounts`
   *  (the mapping from Cursor's dashboard is on PlanUsageSnapshot and PlanUsageIncludedUsage). Only
   *  ever nested here, as Kimi Code's is. */
  cursor?: PlanUsageSnapshot;
  /** Antigravity's Google accounts. Never in a heartbeat's own planUsage: a runner reports it with the
   *  engine's health (RunnerEngineHealth.planUsage), and a reader that weighs every engine's quota the
   *  same way folds it in here first (withEnginePlanUsage). */
  antigravity?: PlanUsageSnapshot;
}

/** Why the DeepSeek account balance behind a key could not be read: DeepSeek refused the key
 *  (401/403), the server never reached DeepSeek, or DeepSeek answered with an error or with
 *  something that is not a balance. */
export type ProviderBalanceFailure = 'KEY_REJECTED' | 'NETWORK' | 'UPSTREAM_ERROR';

/** One currency of a DeepSeek account's balance. The amounts are the decimal strings DeepSeek
 *  sends (`balance_infos[]`), never computed here; DeepSeek spends granted before topped-up. */
export interface ProviderBalanceAmount {
  currency: string;
  totalBalance: string;
  grantedBalance: string;
  toppedUpBalance: string;
}

/** Another of the owner's DeepSeek providers holding the very same key — so the same account, and
 *  the same balance. */
export interface ProviderBalanceSibling {
  id: string;
  label: string;
}

/** One read of a DeepSeek account's balance, as the server keeps it for a key. A failure carries why
 *  and when it was tried, and no amount at all — a balance that could not be read is never a 0. */
export type ProviderBalanceRead =
  | {
      ok: true;
      balances: ProviderBalanceAmount[];
      /** DeepSeek's `is_available`: false when the account can't pay for more requests. */
      isAvailable: boolean;
      /** When the server asked DeepSeek (ISO-8601). Providers sharing a key share this read. */
      fetchedAt: string;
    }
  | {
      ok: false;
      reason: ProviderBalanceFailure;
      /** What happened, in a sentence; the clients add what to do about it where they are. */
      message: string;
      fetchedAt: string;
    };

/**
 * GET /providers/mine/:id/balance: the balance of the whole DeepSeek account a provider's stored
 * key belongs to (DeepSeek's `GET /user/balance`, asked by the server — the key never leaves it).
 * It is not what any session spent: DeepSeek has no per-request or per-day spend API.
 */
export type ProviderBalance = ProviderBalanceRead & { sharedWith: ProviderBalanceSibling[] };

/**
 * GET /providers/mine/:id/usage: what uses one of the caller's own keys, per engine — its open
 * sessions (not completed, not in Trash) and the tasks still to run whose pin names it
 * (docs/provider-engine-contract.md §3.6). What a client shows before the key is disabled or deleted,
 * which every one of them, on every engine, then waits on; the same count that refuses a protocol
 * change while they use it (PROVIDER_DIALECT_IN_USE). Engines nothing uses are absent.
 */
export interface ProviderKeyUsage {
  providerId: string;
  engines: Array<{ engine: AgentProvider; sessions: number; tasks: number }>;
  /** The totals over `engines`. */
  sessions: number;
  tasks: number;
}

/**
 * What Cursor CLI on a runner last answered when asked with a Cursor API key (`agent models`,
 * docs/cursor-runtime-contract.md §9): Cursor accepted the key, refused it ("The provided API key is
 * invalid."), or could not be reached to ask — which says nothing about the key. A Cursor key's row
 * carries it as `keyCheckState`, beside `keyCheckedAt`; both null until a runner has checked the key
 * it holds now. A runner reports it as it checks a session's key (POST /runner/sessions/:id/cursor-key-check).
 */
export const CURSOR_KEY_CHECK_STATES = ['VALID', 'INVALID', 'UNREACHABLE'] as const;
export type CursorKeyCheckState = (typeof CURSOR_KEY_CHECK_STATES)[number];

/**
 * What a check of a Cursor API key somebody asked for came to: on connect (POST /providers/test with
 * `runtime: 'cursor'`) or again for a saved key (POST /providers/mine/:id/key-check, "Check Again").
 * The server never uses the key itself: a runner of theirs asks Cursor CLI's `agent models` with it
 * (docs/cursor-runtime-contract.md §9). Either what Cursor answered, as that runner read it
 * (CURSOR_KEY_CHECK_STATES), or NO_RUNNER: no runner of theirs could ask — none is online with the
 * pinned Cursor CLI and a runner release that declares `cursor-key-check/v1`, or the one asked did not
 * answer in time. Only INVALID says anything against the key: a client offers to save it anyway on
 * UNREACHABLE and NO_RUNNER, and the key is checked again before a session starts on it.
 */
export const CURSOR_KEY_CHECK_OUTCOMES = [...CURSOR_KEY_CHECK_STATES, 'NO_RUNNER'] as const;
export type CursorKeyCheckOutcome = (typeof CURSOR_KEY_CHECK_OUTCOMES)[number];

/** The answer to a Cursor key check somebody asked for. */
export interface CursorKeyCheckAnswer {
  /** True for VALID alone. */
  ok: boolean;
  keyCheck: CursorKeyCheckOutcome;
  /** What happened, in a sentence a client may show as it stands. Never carries the key. */
  message: string;
}

/** The answer to Check Again: the check's own, and the saved key's last check as it stands after it. */
export interface CursorKeyRecheckAnswer extends CursorKeyCheckAnswer {
  /** Whether this check's answer was kept on the key: never for NO_RUNNER, nor for an answer about a key
   *  replaced while it was being checked. */
  recorded: boolean;
  keyCheckState: CursorKeyCheckState | null;
  keyCheckedAt: string | null;
}

/** Control plane → runner, on the heartbeat of a process that declares `cursor-key-check/v1`: a Cursor
 *  API key to ask `agent models` with, in a throwaway home with credentials in memory, and to answer by
 *  POST /runner/cursor-key-check-result. Handed over once; the key is written to no file, log or event
 *  on either side. */
export interface CursorKeyCheckCommand {
  checkId: string;
  apiKey: string;
}

/** Runner → control plane: what Cursor answered a CursorKeyCheckCommand's key with, and the key it was
 *  about by its fingerprint, never the key. An answer the runner cannot read is no verdict on the key,
 *  and is reported UNREACHABLE: the key could not be checked. */
export interface CursorKeyCheckResult {
  checkId: string;
  state: CursorKeyCheckState;
  keyFingerprint: string;
}

/** What a runner states is executing in one session it supervises (RunnerHeartbeatRequest.executing). Each member is
 *  the complete current value; one left out is not stated. */
export interface RunnerSessionExecuting {
  sessionId: string;
  /** The engine is running a turn, one Orbit delivered or one it started itself (Session.engineTurnActive). */
  engineTurnActive?: boolean;
  /** The launch tool_use ids of the subagents and workflows still running (Session.runningSubagents). */
  subagents?: string[];
  /** The runner-hosted jobs still running, but services (Session.runningBgJobs). */
  jobs?: string[];
  /** Every background process still running: engine shells, Monitors, `!` shells and runner-hosted jobs
   *  (Session.runningBgShells). */
  shells?: string[];
}

export interface SessionMoveReport {
  moveSyncId?: string;
  moveSyncRef?: string;
  moveSyncSha?: string;
  moveSyncError?: string;
}

/** A runner's answer to one of a heartbeat's sessionMoveRequests, echoing the ids that request carried. */
export interface SessionMoveResult extends SessionMoveReport {
  sessionId: string;
  status: 'pushed' | 'fetched' | 'failed';
}

export interface RunnerHeartbeatRequest {
  sessionMoveResults?: SessionMoveResult[];
  /** Previews of this runner's `previewMounts` it cannot connect the files of, each repeated on every beat until the
   *  answer no longer lists that wait. Read only from a managed runner that declares PREVIEW_MOUNT_V1. */
  previewMountRefusals?: PreviewMountRefusal[];
  status: RunnerStatus;
  /** How many more active turns the runner can accept right now. Warm idle
   *  runtime processes do not consume this logical scheduling capacity. */
  idleCapacity: number;
  version?: string;
  /** Stable identity of this runner process. Together with supervisedSessionIds,
   *  fences cold supervisors left behind by an overlapping old process. */
  leaseOwner?: string;
  /** Every session currently registered in this process's local supervisor pool,
   *  including cold sessions that do not poll an inbox. */
  supervisedSessionIds?: string[];
  /** The sessions that hold a slot of this runner's admission count only through runner-hosted
   *  background jobs of their own (bg_run, kind job; a watch takes none): no turn runs, yet the
   *  runner takes no work in their place. Kept on the runner's presence row with each beat; the
   *  runners list counts them as running beside the sessions in a turn. Absent when there are
   *  none, and on older runners, which are counted by turns alone. */
  backgroundJobSessionIds?: string[];
  /** How many runner slots executing SubAgents (local non-exempt and remote hosted on this runner)
   *  currently occupy beyond active session turns (sessionPool.subagentSlots). Kept on the runner's
   *  presence row with each beat and counted against runner.maxConcurrent; absent (0) on older runners. */
  subagentSlots?: number;
  /** SubAgent run IDs currently waiting in FIFO order for a concurrency slot on this runner
   *  (sessionPool.queuedSubagentRunIDs). Kept on the runner's presence row; absent when empty or on older runners. */
  queuedSubagentRunIds?: string[];
  /** For each session this process supervises, what is executing in it right now, stated whole (plan step 1.6): the
   *  control plane replaces the session's inferred sets with the ones an entry gives, for sessions assigned to this
   *  runner, open and leased to this process (runners/runner-executing-sets.ts). A set an entry leaves out, a session
   *  no entry names, and a beat without the member (an older runner) leave the stored values as they are. */
  executing?: RunnerSessionExecuting[];
  /** When `executing` was composed, in Unix milliseconds on the runner's own clock: the clock its events' `ts` is
   *  read on. A session whose sets an event batch moved at or after this instant keeps them as the batch left them,
   *  since the beat was composed before that news (Session.executingEventAt). Absent on runners that predate it, whose
   *  beats replace the sets as before. */
  executingAt?: number;
  /** Commits this runner reported as failed that no longer fail for the reason they gave: the
   *  index lock they met is gone, or the branch has moved since. The control plane drops each
   *  settled error it still holds for that exact operation, so the worktree bar offers Commit
   *  afresh instead of repeating a reason that has stopped being true. Absent on older runners. */
  expiredCommitErrors?: { sessionId: string; operationId: string }[];
  /** This process has begun draining (self-update or shutdown) and will not execute
   *  heartbeat-delivered Git operations any more. The control plane must not claim
   *  merge/commit requests for it: a claim it cannot run would fence the session
   *  until the staleness backstop expires. Absent on older runners. */
  draining?: boolean;
  /** Runtime slash commands discovered by the runner, optionally scoped by provider/agent. */
  commands?: SlashCommandInfo[];
  /** Runtime skills discovered by the runner, optionally scoped by provider/agent. */
  skills?: SlashCommandInfo[];
  /** Provider quota for the account(s) this runner uses. Absent when unavailable
   *  or when the runner is too old to report it. */
  planUsage?: PlanUsage;
  /** Runtime model catalog reported by this runner. Absent on older runners. */
  modelCatalog?: RunnerModelCatalog;
  /** Per-engine health on this machine (installed / version / signed in). Absent on older
   *  runners, which leaves the stored snapshot alone rather than claiming three unknowns. */
  engines?: RunnerEngineHealth[];
  /** Effective defaults reported by local runtimes. Absent on older runners; an explicit empty
   *  object means no runtime currently exposes a default and replaces the previous snapshot. */
  runtimeDefaultModels?: RuntimeDefaultModels;
  /** Live worktree state for each session supervised by this runner, including an
   *  AWAITING_INPUT session whose runtime is warm or has gone cold. Absent from older
   *  runners (the bar then waits for the first turn-complete as before). */
  sessions?: SessionLiveState[];
  /** Where each clone the runner was asked for stands (RunnerHeartbeatResponse.cloneRequests,
   *  docs/github-workspace-design.md §5.4). Absent on runners without clone-workdir/v1. */
  cloneReports?: CloneReport[];
  /** What the runner found at each agent working directory it was asked about last heartbeat
   *  (see RunnerHeartbeatResponse.agentDirs). Absent on older runners, which leaves the stored
   *  snapshot alone — "never probed" and "probed, missing" have to stay distinguishable. */
  agentDirProbes?: AgentDirProbe[];
  /** What the runner read for the conditions it was handed (RunnerHeartbeatResponse.conditionProbes,
   *  docs/condition-triggers-design.md §4.2). Only from a runner that declares condition-probe/v1; a
   *  sample for a condition whose workspace this runner does not serve is refused and stored nowhere. */
  conditionSamples?: ConditionSampleReport[];
  /** State of the shared checkouts this machine's agents work in. Absent on older runners,
   *  which leaves the stored snapshot alone rather than claiming every checkout is clean. */
  repos?: RunnerRepoHealth[];
  /** Whether this runner process is running as root. Reported because it removes a permission
   *  mode: Claude Code refuses Bypass under root and exits before its first message (see
   *  ROOT_REFUSED_PERMISSION_MODES). Absent on older runners, which are left unrestricted —
   *  an unknown must not withdraw a mode that works. */
  runsAsRoot?: boolean;
  /** For each tool the runner looked for, whether its login shell has it (`xcode` and `android-home` are not programs).
   *  Kept as `tool:<name>` and `no-tool:<name>` in Runner.capabilities. Absent on older runners, which have said neither. */
  hostTools?: Record<string, boolean>;
  /** Root directory this machine clones repositories into: a clone of `<owner>/<repo>` lands at
   *  `<reposRoot>/<owner>-<repo>`. Absent on older runners, which leaves the stored value NULL —
   *  and a machine with no reported root is not offered as a clone target at all, rather than
   *  having one guessed for it. */
  reposRoot?: string;
  /** Where this runner's updates of itself stand. Sent on every beat by a runner that knows the
   *  field; absent from an older one — or one rolled back to an older release — which the control
   *  plane stores as NULL, "not reported", rather than keeping what a newer binary last said. */
  selfUpdate?: RunnerSelfUpdate;
  /** The machine's CPU, memory and disk now (RunnerResources). Sent on every beat by a runner that declares
   *  MACHINE_RESOURCES_CAPABILITY; absent from an older one. */
  resources?: RunnerResources;
  /** What a managed runner's instance is doing (managedRunner.ts, MANAGED_RUNNER_SLEEP_CAPABILITY).
   *  Sent only by a managed instance that declares that capability; the control plane stores it only
   *  from the instance the manager authorized. Absent: nothing about this runner may be put to sleep. */
  managedWorkload?: ManagedRunnerWorkload;
  /** The managed runner browser now (docs/runner-browser-design.md §3, §5): sent on every beat by a runner that
   *  declares BROWSER_CLEAR_V1, which only a managed runner does. Absent: this runner has no browser. */
  browser?: RunnerBrowserReport;
}

/** What a managed runner says of its browser on each heartbeat (RunnerHeartbeatRequest.browser). */
export interface RunnerBrowserReport {
  /** Xvfb, x11vnc and Chrome are started. */
  running: boolean;
  /** The session holding the browser lease, by its public id; absent while nobody holds it. */
  holderSessionId?: string;
  /** That session's title, as the runner knows it. */
  holderTitle?: string;
  /** How many viewer streams are open. */
  viewers: number;
  /** When this runner last cleared the saved logins (RFC 3339); absent if it never has since it started. */
  profileClearedAt?: string;
  /** Whether the saved profile holds a cookie store, so saved logins may exist. Only that: never which sites. Absent
   *  from a runner that predates it. */
  savedLogins?: boolean;
}

/** GET /runners/:id/browser: the owner's managed runner browser, as its last heartbeat reported it. */
export interface RunnerBrowserState {
  runnerId: string;
  /** RUNNING: Chrome is started. IDLE: it is not. UNKNOWN: no heartbeat has reported the browser yet. */
  state: 'RUNNING' | 'IDLE' | 'UNKNOWN';
  /** The session holding the browser lease, or null. */
  holderSessionId: string | null;
  holderTitle: string | null;
  viewers: number;
  /** When the heartbeat this was read from arrived, or null with UNKNOWN. */
  reportedAt: string | null;
  /** A Clear saved logins the runner has not been handed yet: when it was asked for. */
  clearRequestedAt: string | null;
  /** When the runner last reported clearing the saved logins. */
  profileClearedAt: string | null;
  /** Whether saved logins exist, as the last report said (RunnerBrowserReport.savedLogins); null when no report said
   *  it. Never which sites. */
  savedLogins: boolean | null;
}

/**
 * GET /runner/browser: browser_status and `orbit browser status`, the account's Orbit Cloud browser for any session of
 * the account. Answered only while the browser switch is on (404 otherwise), so `enabled` is always true here; a client
 * that gets a 404 reports it off.
 */
export interface RunnerBrowserStatus {
  enabled: true;
  /** The account's Orbit Cloud (managed) runner, or null when the account has none. */
  runnerId: string | null;
  state: RunnerBrowserState['state'];
  /** Chrome is started. */
  running: boolean;
  /** The session holding the browser lease (public id), or null. */
  holderSessionId: string | null;
  holderTitle: string | null;
  /** How many viewers are connected. */
  viewers: number;
  /** Whether saved logins exist; null when the runner has not said. Never which sites. */
  savedLogins: boolean | null;
  /** When the heartbeat this was read from arrived, or null. */
  reportedAt: string | null;
}

/** The body of POST /runner/browser/open (browser_open, `orbit browser open [--url]`). */
export interface RunnerBrowserOpenRequest {
  /** A page for the remote Chrome to open (http or https). Absent: the browser is started and left on its page. */
  url?: string;
}

/** Its answer: the open is handed to the Orbit Cloud runner's next heartbeat, which the runner is woken for at once. */
export interface RunnerBrowserOpenResponse {
  /** The account's Orbit Cloud runner. */
  runnerId: string;
  /** The browser's tab on this server (`/runners/:id/browser`, absolute), for a person to watch or take control in. */
  tabUrl: string;
  /** The page asked for, or null when none was. */
  url: string | null;
  requestedAt: string;
}

/** POST /runners/:id/browser/clear: Clear saved logins, accepted and waiting for the runner's next heartbeat. */
export interface RunnerBrowserClearResponse {
  requestedAt: string;
}

/**
 * `POST /runner/browser/clear` (browser_clear_logins, `orbit browser clear-logins`): the clear the owner's card allowed,
 * requested of the account's Orbit Cloud runner, and the card it spent.
 */
export interface RunnerBrowserClearLoginsResponse extends RunnerBrowserClearResponse {
  runnerId: string;
  approvalId: string;
}

/** What a runner's self-updater last found:
 *  - `enabled`: nothing in the way — on its assigned release, or about to install it.
 *  - `disabledByEnv`: turned off — ORBIT_NO_SELFUPDATE, a development build, or a platform no
 *    release is published for; `reason` says which.
 *  - `dirNotWritable`: `installDir` is not writable by the runner's user, so no release can be
 *    swapped in until someone runs `sudo <installDir>/orbit upgrade`.
 *  - `waitingForIdle`: a release is waiting for the turns in flight to end.
 *  - `failed`: the release check or the install failed; `reason` is the runner's own words.
 *  - `heldByRollout`: a newer release exists, but its staged rollout has not reached this runner. */
export type RunnerSelfUpdateState =
  | 'enabled'
  | 'disabledByEnv'
  | 'dirNotWritable'
  | 'waitingForIdle'
  | 'failed'
  | 'heldByRollout';

export const RUNNER_SELF_UPDATE_STATES: readonly RunnerSelfUpdateState[] = [
  'enabled',
  'disabledByEnv',
  'dirNotWritable',
  'waitingForIdle',
  'failed',
  'heldByRollout',
];

/** A runner's report on its updates of itself (RunnerHeartbeatRequest.selfUpdate), as the runner
 *  list and detail return it — `null` there for a runner that does not report one. */
export interface RunnerSelfUpdate {
  state: RunnerSelfUpdateState;
  /** Why: set for `failed`, and for `disabledByEnv` (which switch turned it off). */
  reason?: string;
  /** The directory holding the binary an update replaces, symlinks resolved. */
  installDir?: string;
  /** The last update the runner installed into itself: ISO-8601 time and the versions it moved
   *  between. Absent until there has been one. */
  lastUpdatedAt?: string;
  lastUpdatedFrom?: string;
  lastUpdatedTo?: string;
  /** Where a release the runner is behind stands, for the runner page's Update card
   *  (docs/runner-update-drain-design.md §4). Absent when none is waiting, and from every runner
   *  too old to say: the clients keep the wording they had before for those. */
  phase?: RunnerSelfUpdatePhase;
  /** The release it is waiting to install. */
  targetVersion?: string;
  /** ISO-8601: when the release was first found waiting for a busy runner, when the drain began
   *  (taking no new work), and until when the owner postponed it. */
  availableSince?: string;
  drainingSince?: string;
  postponedUntil?: string;
  /** While draining: the turns still in flight, and how many there were when the drain began. */
  turnsInFlight?: number;
  turnsAtDrain?: number;
  /** While restarting for the owner's Update Now: how many turns it interrupted, which continue once
   *  it is back. Absent for an update that waited for idle. */
  interruptedTurns?: number;
  /** The last update's restart: seconds from the stop to the new image starting, and how many turns
   *  an Update Now interrupted for it. Absent when the runner did not measure them (an older one). */
  lastUpdateSeconds?: number;
  lastUpdateInterruptedTurns?: number;
  /** How long, in seconds, the runner must have been quiet (no turn ended, nothing claimed) before an
   *  automatic update installs. Sent with every report by runners that wait for one; absent from older
   *  runners, which install at the first check with no turn in flight, and keep that wording. */
  quietWindowSeconds?: number;
}

/** One of the viewer's turns a runner draining for its self-update waits for: the runner page's
 *  Update card lists them (board 4), each with a link and how long it has run. `startedAt` is when the
 *  current run was claimed; null when the server never stamped one. */
export interface RunnerUpdateTurn {
  id: string;
  title: string | null;
  startedAt: string | null;
}

/** What of the viewer's waits on a runner draining for its self-update (D3): sessions on it that have not
 *  started, and messages not yet delivered to its sessions — queued behind a running turn, or a follow-up
 *  the runner holds for the update. Present on GET /runners only
 *  while the runner drains and something of the viewer's waits; the web's banner, the native
 *  attention item and the drain's one push all say these counts. */
export interface RunnerDrainWaiting {
  sessions: number;
  messages: number;
  /** The runner drains because its process is stopping (a stop signal: a service restart or stop, a
   *  reboot), not for a release: its update phase is neither `draining` nor `restarting`. The clients
   *  then say "is stopping" and offer neither Later nor Update Now. Absent from an older server. */
  stopping?: boolean;
}

/**
 * Why queued session/SubAgent work on a runner is currently held, in priority order.
 * Returned as `queuedHoldReason` on GET /api/runners and GET /api/runners/:id (null when nothing is queued).
 */
export type RunnerQueuedHoldReason =
  | 'runner_memory_low'
  | 'disk_below_floor'
  | 'runner_updating'
  | 'runner_stopping'
  | 'checkout_busy'
  | 'limit_held'
  | 'runner_at_capacity';

/**
 * Integration / Landing Job pool usage on a runner, separate from session `activeSessions` / `maxConcurrent`.
 * Returned as `integrationJobs` on GET /api/runners and GET /api/runners/:id.
 */
export interface RunnerIntegrationJobs {
  running: number;
  queued: number;
  maxConcurrent: number;
}

/** Why a queued session waits on its runner's self-update (queuedReason 'runner_updating'): the
 *  release, the owner's turns the drain waits for, and when the wait began. */
export interface QueuedRunnerUpdate {
  /** The runner is stopping, not updating (RunnerDrainWaiting.stopping): "Runner stopping", no actions.
   *  Absent from an older server. */
  stopping?: boolean;
  targetVersion: string | null;
  since: string | null;
  turns: Array<{ id: string; title: string | null }>;
}

/** A waiting release's phase, as the runner reports it:
 *  - `available`: waiting for the turns in flight to end, under the 1 h limit; work goes on.
 *  - `draining`: past the limit; the runner takes no new work until its turns end.
 *  - `restarting`: nothing in flight; installing the release and starting again.
 *  - `postponed`: the owner put it off until `postponedUntil`; work goes on. */
export type RunnerSelfUpdatePhase = 'available' | 'draining' | 'restarting' | 'postponed';

export const RUNNER_SELF_UPDATE_PHASES: readonly RunnerSelfUpdatePhase[] = [
  'available',
  'draining',
  'restarting',
  'postponed',
];

/** What the runner saw at one agent's working directory. Reported from the runner's own disk,
 *  so it answers the question the config form asks: does this path exist on that machine, and
 *  can it be worktree-isolated as-is? */
export interface AgentDirProbe {
  agentId: string;
  /** Original target workDir, before expanding ~ or normalizing paths. Allows the server to
   *  reject a stale repository probe after the agent's working directory changes. */
  workDir?: string;
  /** The path resolves to a directory on the runner. */
  exists: boolean;
  /** That directory is inside a git work tree — the precondition for worktree isolation.
   *  Only meaningful when `exists`. */
  isGitRepo: boolean;
  /** Local origin clone URL with credentials removed. Omitted if origin is absent or cannot
   *  be read; the server may use it to fill an empty repo_url, never overwrite one. */
  repoUrl?: string;
  /** Configured git remotes on this checkout, keyed by remote name with credential-stripped URL.
   *  Omitted when unknown (older runner, missing/non-git dir, or failed probe); `{}` when probed
   *  with no remotes configured. */
  gitRemotes?: Record<string, string>;
  /** Free bytes on the filesystem holding this directory, as available to an unprivileged
   *  writer. Reported per working directory rather than per machine because one runner's
   *  agents can sit on different mounts, and the only number that can gate a run is the one
   *  for the filesystem that run will actually write to.
   *
   *  Absent when the runner is too old to report it, the path is missing, or the platform has
   *  no answer (Windows). Absent means "unknown", never "full": a gate must not fire on a
   *  runner that simply cannot say. */
  freeBytes?: number;
  /** Total bytes of that same filesystem, for rendering a used-percentage. Same absence rules. */
  totalBytes?: number;
}

/** Control plane → runner: the agent working directories to stat before the next heartbeat.
 *  Sent every heartbeat (the set changes whenever an agent is added or its path edited), so
 *  the runner never has to track the agent list itself. */
export interface AgentDirTarget {
  agentId: string;
  workDir: string;
}

/** One shared checkout's working-tree state on a runner. Session worktrees are isolated; the
 *  checkout they all fork from and merge back into is not — agents step into it for builds, and
 *  `git stash` is repo-global — so a half-finished merge left there blocks every merge on the
 *  machine. Reported each heartbeat so the UI can say that once, instead of letting every session
 *  fail separately with what looks like its own problem. */
export interface RunnerRepoHealth {
  /** Absolute path of the repo root (`git rev-parse --show-toplevel`). */
  root: string;
  /** The checkout's current branch; absent when HEAD is detached (normal mid-rebase). */
  branch?: string;
  /** 'clean' | 'dirty' | 'unmerged' | 'merge' | 'rebase' | 'cherry-pick' | 'revert'. Anything
   *  past 'dirty' is a half-finished operation that blocks merges into this checkout — a merely
   *  dirty checkout still fast-forwards fine (git refuses only the files it would overwrite). */
  state: string;
  /** The tracked files in the way, conflicted ones first (capped by the runner). */
  paths?: string[];
  /** Agents whose workDir sits in this checkout, so the UI can attach the warning to the agent
   *  on screen without re-deriving repo roots from paths. */
  agentIds?: string[];
}

/** Control plane → runner: repair the shared checkout at `root` — save whatever it is holding to
 *  an `orbit/rescue-*` branch, then return it to HEAD. Redelivered every heartbeat until the
 *  runner reports an outcome. The runner re-validates `root` against its own agents' workDirs. */
export interface RepoCleanupCommand {
  root: string;
  /** When the user asked, echoed back for log correlation. */
  requestedAt?: string;
}

export const WORKTREE_RECLAIM_CAPABILITY = 'worktree-reclaim/v1';

/** Control plane → runner: reclaim eligible checkouts inside the owning runner process. */
export interface WorktreeReclaimCommand {
  operationId: string;
  includeIdle?: boolean;
  requestedAt?: string;
}

export interface WorktreeReclaimSkip {
  id: string;
  reason: string;
  detail?: string;
}

/** Runner → control plane and operation → caller: what a fenced reclaim actually did. */
export interface WorktreeReclaimResult {
  operationId: string;
  status: 'done' | 'failed';
  reclaimed: string[];
  reclaimedCount: number;
  skipped: WorktreeReclaimSkip[];
  skippedCount: number;
  freeBytesBefore: number | null;
  freeBytesAfter: number | null;
  queuedBytes: number;
  error?: string;
}

/** POST/GET /runners/:id/worktree-reclaim and their orchestration equivalents. */
export interface WorktreeReclaimAnswer {
  operationId: string;
  status: 'pending' | 'done' | 'failed';
  includeIdle: boolean;
  requestedAt: string;
  result?: WorktreeReclaimResult;
}

/** Control plane → runner: what local Claude Code history sits under one working directory.
 *
 *  Answered only by the runner, because only the runner can see `~/.claude/projects` — the control
 *  plane never does. Unlike `agentDirs`, this names a bare path rather than a workspace: it is
 *  asked while someone is typing a directory into the new-workspace form, when there is no
 *  workspace row to key an answer to yet. One slot per runner, like the sign-in/install/repair
 *  relays, since it answers whatever path was typed last. */
export interface ClaudeHistoryCommand {
  /** The directory as typed. The runner derives Claude's project-directory slug from it itself,
   *  by the same escaping `--resume` reads (every non-alphanumeric character becomes '-'). */
  workDir: string;
  /** When the user asked, echoed back for log correlation. */
  requestedAt?: string;
}

/** One local Claude Code transcript found under a working directory. Carries what the import
 *  offer has to say out loud — which conversation, how recently it was touched, how big it is —
 *  and the id that `POST /sessions/import-batch` then imports it by. */
export interface ClaudeHistoryTranscript {
  /** The Claude Code session id: the transcript's filename, and what an import is keyed on. */
  claudeSessionId: string;
  /** The transcript's own title (its last `ai-title` record), absent when it never got one. */
  title?: string;
  /** File mtime — when this conversation was last added to. */
  lastActiveAt: string;
  /** User + assistant records in the file: what "N messages" counts. */
  messages: number;
}

/** Runner → control plane: what `~/.claude/projects/<slug>/` holds for one working directory.
 *
 *  Scoped to ONE directory on purpose. A census of every slug on the machine was measured at
 *  1,993 directories / 1.84 GB on a working runner — unreadable per heartbeat, and it would
 *  report the paths of projects the user never asked about. */
export interface RunnerClaudeHistoryResult {
  /** The directory this answers for, echoed so a late answer about a since-retyped path is
   *  recognisable as stale rather than being read as the answer for the current one. */
  workDir: string;
  /** How far back the scan looked. Reported rather than assumed, because Claude Code rolls
   *  transcripts away on its own `cleanupPeriodDays` schedule: the UI says "last N days" with
   *  the number the runner actually used, instead of promising history nobody kept. */
  windowDays: number;
  /** Transcripts inside the window, newest first — the count the offer states. */
  conversations: number;
  /** Their total size on disk, for the one-line "X MB" the offer shows. */
  bytes: number;
  /** User + assistant records across all of them: the "~M events" an "import everything" would
   *  replay into Orbit. */
  events: number;
  /** The transcripts themselves, NEWEST FIRST (the first entry is the conversation the user is
   *  in the middle of), capped at CLAUDE_HISTORY_MAX_TRANSCRIPTS. */
  transcripts: ClaudeHistoryTranscript[];
  /** Why there is nothing to report, when the scan itself failed. Absent on success — including
   *  the ordinary success of finding no history at all, which is `conversations: 0`. */
  error?: string;
}

/** The most transcripts one answer carries. A directory with more than this reports the newest
 *  ones; `conversations` still counts them all, so the two numbers disagreeing is visible rather
 *  than an "All N" that quietly imports fewer than it says. */
export const CLAUDE_HISTORY_MAX_TRANSCRIPTS = 200;

/** What a runner declares when it answers the directory probe relay (DirProbeCommand,
 *  docs/first-workspace-contract.md §2). A client asks only a runner that declares it. */
export const DIR_PROBE_CAPABILITY = 'dir-probe/v1';

/** What a runner declares when it makes a claimed session's work dir on request
 *  (ClaimedSession.createWorkDir, docs/first-workspace-contract.md §4). POST /sessions makes a
 *  workspace in a new folder only on a runner that declares it. */
export const CREATE_WORKDIR_CAPABILITY = 'create-workdir/v1';

/** What a runner declares when it makes a new folder in its home directory, the directory its reported reposRoot
 *  sits in (`<home>/orbit-repos`): POST /sessions `newFolder` is then `<home>/<name>` (newFolderRoot) rather than
 *  `<reposRoot>/<name>`. */
export const CREATE_WORKDIR_HOME_CAPABILITY = 'create-workdir/v2';

/** A managed runner's home, fixed by its image (deploy/managed-runner/image). A new folder on a managed runner that has
 *  not reported yet goes here, as it does once it has: every managed image declares create-workdir/v2. */
export const MANAGED_RUNNER_HOME = '/home/orbit';

/** The directory a runner's new folders go in: its home, the parent of its reposRoot, when it declares
 *  CREATE_WORKDIR_HOME_CAPABILITY, else reposRoot itself. The separator is the one the root is written with. */
export function newFolderRoot(reposRoot: string, capabilities: readonly string[] | null | undefined): string {
  return capabilities?.includes(CREATE_WORKDIR_HOME_CAPABILITY) ? homeOfReposRoot(reposRoot) : trimReposRoot(reposRoot);
}

const trimReposRoot = (reposRoot: string): string => reposRoot.trim().replace(/(?<=.)[\\/]+$/, '');

/** The directory a reported reposRoot sits in: the machine's home (`<home>/orbit-repos`). */
function homeOfReposRoot(reposRoot: string): string {
  const root = trimReposRoot(reposRoot);
  const cut = Math.max(root.lastIndexOf('/'), root.lastIndexOf('\\'));
  if (cut < 0) return root;
  // `/orbit-repos` sits in `/`, and `C:\orbit-repos` in `C:\`.
  return cut === 0 || root[cut - 1] === ':' ? root.slice(0, cut + 1) : root.slice(0, cut);
}

/** What newFolderRootFor reads of a runner. `capabilities` is what it has reported: a server passes [] for a runner
 *  that has not reported yet (no capabilitiesReportedAt). `up` is whether it is online now, so that those are what its
 *  running process declares; a managed runner that is not up wakes on its current image, whatever it declared before. */
export interface NewFolderRunner {
  managed: boolean;
  up: boolean;
  reposRoot: string | null | undefined;
  capabilities: readonly string[] | null | undefined;
}

/** Where a new folder named on this runner goes, for every client and the server alike (new-folder-root.fixture.json):
 *  on a managed runner that is not up, or has not reported yet, its image's home MANAGED_RUNNER_HOME, whatever Repos
 *  Folder and capabilities are stored from an earlier process, so its first workspace can be made before it is up;
 *  newFolderRoot on a runner that makes new folders and has reported its Repos Folder; null on any other. */
export function newFolderRootFor(runner: NewFolderRunner): string | null {
  if (runner.managed && (!runner.up || !runner.capabilities?.length)) return MANAGED_RUNNER_HOME;
  const reposRoot = runner.reposRoot?.trim() ?? '';
  if (reposRoot && runner.capabilities?.includes(CREATE_WORKDIR_CAPABILITY)) return newFolderRoot(reposRoot, runner.capabilities);
  return null;
}

/** `<root>/<name>`: the separator the root is written with, never doubled. A new folder's path and a clone's. */
export function newFolderPath(root: string, name: string): string {
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  return `${root.replace(/[\\/]+$/, '')}${separator}${name}`;
}

/** A runner that reports its machine's CPU, memory and disk on every heartbeat (RunnerHeartbeatRequest.resources).
 *  The machine page tells "update the runner" (not declared) from "no reading yet" (declared, nothing kept) by it. */
export const MACHINE_RESOURCES_CAPABILITY = 'machine-resources/v1';

/** One reading of a machine (RunnerHeartbeatRequest.resources; the runner's MachineResources). A figure the
 *  platform has no answer for is absent — the page shows a dash, never a zero. Bytes are whole numbers. */
export interface RunnerResources {
  /** The whole machine's CPU in use since the runner's previous reading, 0–100. A runner in a container reports
   *  the container's: the share of its CPU limit, its limit as cpuCores (rounded up), its memory limit and what is
   *  left of it, and no load1 (the kernel keeps one only for the machine). */
  cpuPercent?: number;
  cpuCores?: number;
  /** The one-minute load average. */
  load1?: number;
  memTotalBytes?: number;
  /** What the system can hand out without swapping; dropped page cache counts as available. */
  memAvailableBytes?: number;
  /** The fullest filesystem among the agents' working directories, else the one holding the repos root. A managed
   *  runner on Docker reports its volume instead: the volume's limit, and what is left of it. */
  diskTotalBytes?: number;
  diskFreeBytes?: number;
  /** Linux PSI I/O pressure (60 s average, 0–100): share of time at least one task stalled on I/O. Absent where unavailable. */
  ioPressureSomeAvg60?: number;
  /** Linux PSI I/O pressure (60 s average, 0–100): share of time every task stalled on I/O. Absent where unavailable. */
  ioPressureFullAvg60?: number;
}

/** One point of a machine's last hour: percentages in use, null where that reading had no figure. */
export interface RunnerResourceSample {
  at: string;
  cpu: number | null;
  mem: number | null;
  disk: number | null;
}

/** GET /api/runners/:id/resources: the machine's latest reading and its last hour, kept beside its presence
 *  (runner_presence.resources, migration 0720). `at` and `latest` are null when nothing is kept — a runner that
 *  has not beaten since the control plane's database last started, or one that does not report. */
export interface RunnerResourcesAnswer {
  at: string | null;
  latest: RunnerResources | null;
  /** Oldest first, one per heartbeat, none older than an hour before `at`. */
  samples: RunnerResourceSample[];
}

/** Control plane → runner: what is at one path on this machine (docs/first-workspace-contract.md §2).
 *
 *  The sibling of ClaudeHistoryCommand, for the same reason: it is asked while a folder for a
 *  machine's first workspace is being chosen, before any workspace row exists — `agentDirs` names
 *  workspaces, and this names a bare path. One slot per runner, since it answers whatever path was
 *  asked last; handed to one heartbeat, once. */
export interface DirProbeCommand {
  /** The path as asked: `~` not expanded — the runner expands it. Echoed back exactly as
   *  RunnerDirProbeResult.path, which is what the answer is matched on. */
  path: string;
  /** When the user asked, echoed back for log correlation. */
  requestedAt?: string;
}

/** What one path on a runner is, as the runner found it. */
export interface DirProbe {
  /** The path the runner looked at: `~` expanded, absolute. */
  path: string;
  /** Something is at that path. */
  exists: boolean;
  /** It is a directory. */
  isDir: boolean;
  /** It is inside a git work tree. False when it is not a directory. */
  isGit: boolean;
  /** The checked-out branch when `isGit`; null otherwise, and on a detached HEAD. */
  branch: string | null;
  /** It is the runner user's home directory. */
  isHome: boolean;
  /** Free bytes on its filesystem, as available to the runner's user. Null when unknown — a missing
   *  path, a platform with no answer — which never means "full". */
  freeBytes: number | null;
  /** The checkout's `origin` remote URL (credentials omitted) when `path` is the top of a git repository;
   *  null when it has none or is not a checkout root; absent from older runners unless server-enriched. */
  repoUrl?: string | null;
  /** True when an active workspace on this machine already uses `path` (`GET /runners/:id/dir-probe`). */
  inUse?: boolean;
  /** Why the runner could not look. Absent on success, including the ordinary success of finding
   *  nothing there (`exists: false`). */
  error?: string;
}

/** Runner → control plane: POST /runner/dir-probe-result. */
export interface RunnerDirProbeResult {
  /** DirProbeCommand.path, echoed exactly: the answer is stored only while the relay still names it,
   *  so one about a path the person has since retyped is dropped. */
  path: string;
  result: DirProbe;
}

/** GET /runners/:id/dir-probe?path= — the answer a folder picker waits on. */
export interface DirProbeAnswer {
  /** The path asked about: the query, trimmed. */
  path: string;
  /** `pending` while the runner has yet to answer about this path, `done` once it has, `idle` when
   *  nobody is asking about it. */
  status: 'idle' | 'pending' | 'done';
  /** The answer about this path only — never one about a path asked earlier. */
  result: DirProbe | null;
}

/** POST /sessions `newWorkspace`: the workspace a session makes in its own transaction, on its
 *  `assignedRunnerId`, when the request names no workspace (docs/first-workspace-contract.md §3).
 *  Exactly one of the three. */
export interface NewWorkspaceRequest {
  /** A folder on that machine, already confirmed there through the directory probe relay. */
  workDir?: string;
  /** A new folder in the runner's newFolderRoot (home, or reposRoot on an older runner): one path segment of 1–64 characters from
   *  [A-Za-z0-9._-], not `.` or `..`. The runner makes it before the session's engine starts. */
  newFolder?: string;
  /** A clone of one of the caller's GitHub repositories into `<reposRoot>/<folder>`
   *  (docs/github-workspace-design.md §5.3). The session is not dispatched until the clone is READY. */
  github?: NewWorkspaceGithub;
}

/** `newWorkspace.github` (docs/github-workspace-design.md §5.3). */
export interface NewWorkspaceGithub {
  /** GitHub's repository id, as GET /integrations/github/repos answers it (a number, or its decimal string). */
  repoId: number | string;
  /** The branch or tag to check out; absent clones the default branch. */
  ref?: string;
  /** The folder under reposRoot, by newFolder's rule; absent takes the repository's name. */
  folder?: string;
}

/** What a runner declares when it clones a GitHub workspace's repository on request (cloneRequests,
 *  docs/github-workspace-design.md §6). POST /sessions makes a GitHub workspace only on a runner that declares it. */
export const CLONE_WORKDIR_CAPABILITY = 'clone-workdir/v1';

/** What a runner declares when it clones into its home directory, the directory its reported reposRoot sits in:
 *  a GitHub workspace's folder is then `<home>/<folder>` (cloneRootFor) rather than `<reposRoot>/<folder>`. */
export const CLONE_WORKDIR_HOME_CAPABILITY = 'clone-workdir/v2';

/** Where a GitHub workspace's clone goes on this runner, for every client and the server alike
 *  (new-folder-root.fixture.json `clones`): its home on a runner that declares CLONE_WORKDIR_HOME_CAPABILITY, its
 *  reposRoot on an older one. Like newFolderRootFor, a managed runner not up or not yet reporting uses the
 *  current image's home. Other runners need both the clone capability and a reported reposRoot. */
export function cloneRootFor(runner: Partial<NewFolderRunner>): string | null {
  if (runner.managed && (!runner.up || !runner.capabilities?.length)) return MANAGED_RUNNER_HOME;
  const reposRoot = runner.reposRoot?.trim() ?? '';
  if (!reposRoot || !runner.capabilities?.includes(CLONE_WORKDIR_CAPABILITY)) return null;
  return runner.capabilities.includes(CLONE_WORKDIR_HOME_CAPABILITY) ? homeOfReposRoot(reposRoot) : trimReposRoot(reposRoot);
}

/** A workspace's clone state (Workspace.cloneState); null for a workspace that does not come from GitHub. */
export type WorkspaceCloneState = 'PENDING' | 'CLONING' | 'READY' | 'FAILED';

/** Control plane → runner: a GitHub workspace to clone (RunnerHeartbeatResponse.cloneRequests, §5.4). Every
 *  full answer lists every PENDING and CLONING workspace of the runner, so the list is a full reconcile: the runner
 *  handles each one idempotently, and a workspace missing from it is no longer the runner's to clone. */
export interface CloneRequest {
  workspaceId: string;
  /** The active attachment on this runner. Older runners identify it by workspaceId and their own runner id. */
  workspaceMachineId?: string;
  /** The absolute directory to clone into, `<reposRoot>/<folder>`. */
  workDir: string;
  /** `https://github.com/<owner>/<name>.git`, without any credential. */
  url: string;
  /** The branch or tag to check out; null clones the default branch. */
  ref: string | null;
  /** Where the control plane holds it: PENDING (not started) or CLONING (a report said it started). */
  state: 'PENDING' | 'CLONING';
}

/** Runner → control plane: where one clone stands (RunnerHeartbeatRequest.cloneReports, §5.4). A report answers the
 *  request the runner saw last: once a workspace is listed PENDING again (a Retry), the runner forgets any outcome it
 *  had for it. */
export interface CloneReport {
  workspaceId: string;
  state: 'CLONING' | 'READY' | 'FAILED';
  /** Why it failed, in English; FAILED only. Redacted and cut to 500 characters before it is stored. */
  error?: string;
  /** Git's progress, 0–100. Relayed to the account's clients and never stored. */
  progress?: number;
  /** Which credential the clone used: the machine's own or Orbit's GitHub App (§6 step 4). */
  credential?: 'machine' | 'github-app';
}

/** POST /runner/git-credential (§5.4): the runner's credential helper asking for one workspace's token. */
export interface RunnerGitCredentialRequest {
  workspaceId: string;
  /** The host git is asking about: only `github.com` is answered. */
  host: string;
  /** The repository path git is asking about, `<owner>/<name>` with or without `.git`. */
  path: string;
  /**
   * `PUSH_AS_ME` (docs/design/protected-branch-landing.md §5.2): the owner's own GitHub token, for one landing's target
   * push. It names the attempt it is for: an integration job (`jobId`, `claimGeneration`, `leaseOwner`) past its push
   * boundary, or a session's Merge (`sessionId`, `mergeOperationId`, `leaseOwner`) this runner holds. Answered once
   * per claim generation or merge operation. Absent: the App's installation token, as always.
   */
  purpose?: 'PUSH_AS_ME';
  jobId?: string;
  claimGeneration?: string;
  leaseOwner?: string;
  sessionId?: string;
  mergeOperationId?: string;
}

/** The answer: an installation token for that repository alone, contents:write and metadata:read, or with
 *  `purpose: 'PUSH_AS_ME'` the owner's own user token. Never stored. */
export interface RunnerGitCredentialAnswer {
  username: 'x-access-token';
  password: string;
  /** ISO-8601. */
  expiresAt: string;
}

/** A clone's progress, relayed to the owner's clients as it is reported (realtime `workspace.clone_progress`). */
export interface WorkspaceCloneProgress {
  workspaceId: string;
  state: WorkspaceCloneState;
  progress: number | null;
}

/** Runner → control plane: how the repair went, and where the checkout's old content lives now. */
export interface RunnerRepoCleanupResult {
  root: string;
  status: 'done' | 'failed';
  /** The checkout's state afterwards (same vocabulary as RunnerRepoHealth.state), so the stored
   *  snapshot is corrected immediately instead of waiting for the runner's next scan. */
  state?: string;
  /** Branch holding the working tree exactly as it was before the repair; absent when there was
   *  nothing to keep. Orbit never deletes it. */
  rescueBranch?: string;
  message?: string;
}

/**
 * What drives a session (migration 0436, contract §2.9): CONVERSATION for every session an engine
 * may run, LANDING for the platform-driven container a landing subject opens. Optional on payloads
 * — a server older than the column omits it, and a client that does not know it ignores it.
 */
export type SessionKind = 'CONVERSATION' | 'LANDING';

/**
 * The landing this conversation produced work for (contract §2.9 LS1, migration 0436): the newest
 * generation of integration work whose source session this is, and the subject it belongs to.
 *
 * Optional everywhere it appears. A conversation that produced no landing work answers null; a
 * client that does not know the field ignores it. `state` is the newest attempt's own job state
 * (QUEUED, RUNNING, READY, …) and `settledAs` is how the subject ended, so a label can say
 * "Landing · checking" while it moves and "On project/<id> ✓" once it landed.
 */
export interface SessionSourceLanding {
  /** The LANDING session's id (available before its row exists: it is pre-generated). */
  landingSessionId: string;
  subject: 'TASK' | 'PROMOTION';
  /** The newest attempt's job state. */
  state: string;
  /** The step the newest attempt last reported, or the one it stopped at; null before its first
   *  report. The label reads it where the attempt is RUNNING ("Landing · checking"), and a server
   *  that predates the field sends none. */
  phase?: string | null;
  /** LANDED | ALREADY_LANDED | NOTHING_TO_LAND | MERGED | HANDLED | DECLINED | CANCELLED |
   *  DELETED, or null while the subject is open. */
  settledAs: string | null;
  /** The branch the attempt writes, as the job froze it. */
  targetRef: string;
}

/** One supervised session's live worktree diff (cf. TurnCompleteRequest, which carries
 *  the same snapshot at turn boundaries). */
export interface SessionLiveState {
  sessionId: string;
  /** What the runner did: 'worktree' | 'shared-nogit'. */
  isolationStatus: string;
  /** The healed base commit used to compute `changedFiles`. Persisted with that snapshot so the
   *  control plane never pairs a post-rebase diff with the session's stale fork point. Absent
   *  from older runners. */
  baseSha?: string;
  /** The worktree's current uncommitted diff vs base; empty when nothing changed yet. */
  changedFiles: ChangedFile[];
  /** Whether the worktree has uncommitted changes right now (`git status` non-empty). Drives
   *  the status bar's primary action: dirty → Commit, clean-but-ahead → Merge. Absent from
   *  older runners (the bar then falls back to the session lifecycle). */
  worktreeDirty?: boolean;
  /** The repo's candidate merge-target branches (local refs/heads minus Orbit's own orbit/*
   *  session branches), so the status bar's "Merge to…" dropdown can offer targets besides
   *  main. Absent from older runners (the dropdown then offers only the auto-detected default). */
  mergeTargets?: string[];
  /** The branch a merge that names no target goes into here: main, else master. Lets the server tell which branch such
   *  a merge would move before it hands one out. Absent when the repo has neither, and from older runners. */
  defaultMergeTarget?: string;
  /** Whether the branch tip is already an ancestor of the repo's default merge target (main,
   *  else master) — i.e. the work already landed there. Drives the bar's "✓ In main" chip in
   *  place of a redundant Merge button. Always sent (false when not), so the server can clear a
   *  stale true; absent only from older runners (the bar keeps its mergeStatus behavior). */
  branchMerged?: boolean;
  /** Exact tip SHA of the effective worktree branch. Lets the server distinguish a conservative
   *  branchMerged=false from an actual post-merge commit. Absent from older runners. */
  branchSha?: string;
  /** The worktree's ACTUAL current HEAD branch (git symbolic-ref). Normally equals the session's
   *  tracked `branch`; it differs when the agent ran `git checkout -b` inside the worktree, moving
   *  the work onto a branch Orbit isn't tracking. The server compares it to `session.branch` to
   *  flag divergence (and offer "Adopt"). Absent when HEAD is detached / older runners → keep last. */
  worktreeBranch?: string;
}

/** A managed runner's storage budget (RunnerHeartbeatResponse.storageBudget; the runner's
 *  `StorageBudget`, src/runner-go/types.go). The byte counts are integers. */
export interface StorageBudget {
  /** The most the volume may hold: past it, the channel stops the container (VOLUME_OVER_LIMIT). */
  limitBytes: number;
  /** What it held when measured, as Docker's GET /system/df sizes a volume. */
  usageBytes: number;
  /** When that measurement was taken, RFC 3339: never earlier than when it finished, since the
   *  runner adds back every checkout it began removing after this time. */
  measuredAt: string;
  /** The free space below which the runner reclaims checkouts. Zero is no floor. */
  floorBytes: number;
}

export interface RunnerHeartbeatResponse {
  sessionMoveRequests?: {
    moveSyncId: string;
    sessionId: string;
    leaseOwner: string;
    action: 'push' | 'fetch';
    workDir: string;
    branch: string;
    moveSyncRef?: string;
    moveSyncSha?: string;
  }[];
  /** Session IDs the control plane wants the runner to interrupt / end. */
  cancelSessionIds: string[];
  /** Those of cancelSessionIds whose end is a coordinator handing over (docs/coordinator-handoff-v2-design.md §1):
   *  the runner ends the session but leaves its running SubAgent runs and bg_run jobs to end by themselves, their
   *  wake forwarded to the successor. The same fact the session's `end` turn carries; absent when there are none. */
  keepWorkSessionIds?: string[];
  /** Remote SubAgent runs this runner is the target of and has not claimed (docs/subagent-design.md §10.2):
   *  claim each with POST /runner/subagent-runs/:runId/claim. Absent when there are none. */
  remoteSubagentRuns?: string[];
  /** Remote SubAgent runs on this runner to stop, because their parent stopped them or ended (§10.3): stop the
   *  child (10 s grace, then kill) and report STOPPED. Absent when there are none. */
  stopSubagentRunIds?: string[];
  /** bg_run jobs on this runner its sessions' owners asked to stop from the app, listed on every full answer while
   *  the job still runs (Session.runningBgJobs): kill each as bg_kill does, under BG_JOB_STOPPED_BY_OWNER. Sent only
   *  to a runner that declares BG_OWNER_STOP_V1; absent when there are none. */
  stopBackgroundJobs?: BackgroundJobStopCommand[];
  /** Supervised sessions that no longer belong to this exact runner process.
   *  Kept separate from durable user cancellation: a cold supervisor detaches
   *  without finalizing, while active/warm engines observe their endpoint fence. */
  leaseLostSessionIds?: string[];
  /** Those of leaseLostSessionIds the control plane released because a replacement run took their place (an auto-run
   *  task's run held for its lost runner, released by its replacement: apiserver sessions/lost-runner-run.ts), not a
   *  takeover by a newer process. The runner WIP-commits each one's checkout onto its branch, then detaches, still
   *  without finalizing; every other lost lease is a takeover, which commits nothing. Sent only to a runner that
   *  declares SESSION_RELEASED_V1, and absent when there are none. */
  releasedSessionIds?: string[];
  /** Open sessions of the runner a supervisor is needed for (sessionNeededSql: a Merge, a Commit or an end to run, a
   *  turn in flight, …) that this process does not supervise, at most 200, RUNNING ones first
   *  (docs/design/runner-sync-at-scale.md §5.3): attach each with GET /runner/sessions/reclaim?ids=. Level-triggered:
   *  every full answer lists a session until a beat names it supervised. Sent only to a runner that declares
   *  SESSION_ATTACH_V1, and absent when there are none. */
  attachSessionIds?: string[];
  /** The runner's authoritative max-concurrent (the editable DB value). The runner
   *  adopts this live on each heartbeat, so a UI/API change to it takes effect within
   *  one heartbeat without restarting the runner. */
  maxConcurrent: number;
  /** How many turns past maxConcurrent an overflow claim (`ClaimedSession.overCapacity`) may run at once. No longer
   *  an owner setting: RUNNER_BURST_UNBOUNDED, except a managed runner's memory or recovery ceiling. Adopted live like
   *  maxConcurrent; a runner keeps reading it so one built before the setting was removed stops capping Run now. */
  burstConcurrent?: number;
  /** Branch merges the user requested from the UI for sessions this runner ran. The
   *  runner merges each session's branch into main on its local repo and reports the
   *  outcome back via POST /runner/sessions/:id/merge-result. Absent on older control
   *  planes (older runners ignore the field → the merge stays pending). */
  mergeRequests?: MergeCommand[];
  /** Commits the user requested for live sessions this runner is running: commit the
   *  worktree's uncommitted changes onto its branch, then POST the outcome via
   *  /runner/sessions/:id/commit-result. Absent on older control planes. */
  commitRequests?: CommitCommand[];
  /** Legacy assistant artifacts that were written as runner-local /root/.orbit/uploads paths
   *  before they were persisted as attachments. The runner uploads them back to the control
   *  plane so historical transcript links can download. */
  artifactRequests?: ArtifactCommand[];
  /** One step of a browser-less runtime login the user started from the web. Absent on
   *  older control planes, and whenever no sign-in is in flight for this runner. */
  loginRequest?: LoginCommand;
  /** An account slot to remove from this machine, naming its engine. Only a runner that declares
   *  the engine's account-removal capability is ever handed one: a runner that ignored it would
   *  leave the account the page has already said goodbye to, and one that read a Claude request as
   *  a Codex one would announce a removal it never carried out. */
  accountRemoveRequest?: AccountRemoveCommand;
  /** The same request on Codex's historical field, which is all a control plane older than
   *  accounts-per-engine knows how to send. Absent from current control planes. */
  codexAccountRemoveRequest?: CodexAccountRemoveCommand;
  /** Make an added Claude account the Default (docs/claude-default-swap-contract.md §5): swap its login
   *  with the one in ~/.claude. Redelivered every heartbeat while the swap is pending, and only to a
   *  runner that declares claude-account-swap/v1. Absent otherwise, and from an older control plane. */
  claudeAccountSwapRequest?: ClaudeAccountSwapCommand;
  /** An engine install the user started from the web. Absent on older control planes, and
   *  whenever no install is in flight for this runner. */
  installRequest?: InstallCommand;
  /** Agent working directories to stat before the next heartbeat, answered via
   *  RunnerHeartbeatRequest.agentDirProbes. Absent on older control planes (the runner then
   *  probes nothing and the form simply shows no path status). */
  agentDirs?: AgentDirTarget[];
  /** The conditions of the workspaces this runner serves, to probe on their intervals and answer with
   *  RunnerHeartbeatRequest.conditionSamples (docs/condition-triggers-design.md §4.2). On every full answer to a
   *  runner that declares condition-probe/v1, the whole list ([] for none); absent otherwise, which the runner reads
   *  as "keep probing what you have". */
  conditionProbes?: ConditionProbe[];
  /** Every PENDING and CLONING GitHub workspace of this runner (docs/github-workspace-design.md §5.4), on every full
   *  answer to a runner that declared clone-workdir/v1: a full reconcile, answered by cloneReports. Absent otherwise. */
  cloneRequests?: CloneRequest[];
  /** A checkout repair the user started after seeing it reported wedged. Absent on older control
   *  planes, and whenever no repair is in flight for this runner. */
  repoCleanupRequest?: RepoCleanupCommand;
  /** A fenced on-demand checkout reclaim, redelivered until the runner's result is accepted.
   *  Sent only to a runner that declared worktree-reclaim/v1. */
  worktreeReclaimRequest?: WorktreeReclaimCommand;
  /** Main checkout reads and actions for a runner that declared `main-checkout-git/v1`
   *  (docs/main-checkout-git-contract.md §10). Each is handed out once. Absent otherwise. */
  mainCheckoutRequests?: MainCheckoutRunnerRequest[];
  /** Re-read the runtime CLIs' model lists now, instead of waiting for the runner's own periodic
   *  pass. Set once per user request and cleared as it is handed over, so a runner that misses it
   *  (offline, older build) costs nothing more than the wait it was already in. */
  refreshModelCatalog?: boolean;
  /** Check for a runner release now — the owner's "Update Runner Now" — instead of at the runner's
   *  next periodic check. The same check: a turn in flight still defers the update, which the
   *  runner then reports as `waitingForIdle`. Set once per request and cleared as it is handed
   *  over, like `refreshModelCatalog`. */
  checkSelfUpdate?: boolean;
  /** This server takes a session claim scoped to named sessions (`GET /runner/sessions/claim?drainScope=`),
   *  which a runner draining for an update sends for the sessions whose engine is running a turn on it.
   *  Absent from an older server, to which such a runner sends no claim while it drains. */
  drainScopedClaims?: boolean;
  /** This server takes a full runner's claim scope (`GET /runner/sessions/claim?fullScope=`: an ordinary claim only for
   *  the sessions named, a Run now claim for any) and a claim given back because the runner is full (return-slot
   *  `reason: runner_full`). Said on every answer. Absent from an older server: a runner then asks as before, and a
   *  claim it cannot start waits on it for its slot. */
  capacityClaims?: boolean;
  /** A session a person is waiting on is queued for this runner (a message they sent from the app or Feishu, or a
   *  conversation they opened there that has not run): the runner keeps its next free slot for a claim instead of
   *  handing it to a SubAgent in its own queue, until a claim is answered. Said on every answer, and only when true:
   *  absent is false, and from an older server. */
  personWaiting?: boolean;
  /** This server's operator says every replica serves SESSION_RELEASE_V1 (the switch ORBIT_SESSION_RELEASE_V1): a runner
   *  may declare it on its turn-complete and release reports. Absent from an older server and while the switch is
   *  off; a runner that does not read it on its latest answer declares nothing. */
  sessionReleaseV1?: boolean;
  /** The owner's Later (ISO time): stop draining for the waiting release now and put it off until
   *  then, when it waits for idle again under a fresh deferral limit. Set once per request and
   *  cleared as it is handed over, like `checkSelfUpdate`; only a runner that declares
   *  SELF_UPDATE_POSTPONE_V1 is asked. */
  postponeSelfUpdateUntil?: string;
  /** The owner's Update Now (POST /runners/:id/self-update/now): install the waiting release now,
   *  interrupting the turns in flight through the graceful stop so their sessions resume after the
   *  restart. Set once per request and cleared as it is handed over, like `checkSelfUpdate`; only a
   *  runner that declares SELF_UPDATE_NOW_V1 is asked. */
  selfUpdateNow?: boolean;
  /** The owner's Clear saved logins (POST /runners/:id/browser/clear): stop the browser and delete its profile.
   *  Set once per request and cleared as it is handed over, like `checkSelfUpdate`; only a runner that declares
   *  BROWSER_CLEAR_V1 is asked, and its `browser.profileClearedAt` is the answer. */
  clearBrowserProfile?: boolean;
  /** A session's browser_open (POST /runner/browser/open): start the browser if it is not running, and when `url` is
   *  set open that page in it, unless another session than `sessionId` holds the browser's lease. Set once per request
   *  and cleared as it is handed over, like `clearBrowserProfile`; only a runner that declares BROWSER_OPEN_V1 is
   *  asked. */
  openBrowser?: { sessionId: string; url?: string };
  /** The account's other runners' sign-ins to finish in this runner's browser (§9 of
   *  docs/runner-browser-engine-sign-in-design.md): the whole list, an empty one included, on every beat of a managed
   *  runner that declares LOGIN_CLOUD_BROWSER_V1. Absent: this server says nothing, and nothing changes. */
  cloudBrowserSignIns?: CloudBrowserSignIn[];
  /** The previews whose sandbox is to have its session's files (docs/sandbox-worktree-mount-plan.md §6.14): the whole
   *  list, an empty one included, on every beat of a managed runner that declares PREVIEW_MOUNT_V1. A state, not an
   *  order: a listed mount stays when its session's run ends, and one that is missing is made again. Only a PRESENT
   *  list states anything: absent, this server could not say, and nothing changes. */
  previewMounts?: PreviewMount[];
  /** This machine's free-space floor in MB (Runner.minFreeDiskMb), the same number the auto-run
   *  disk gate reads. Sent so the runner can apply it to work only it can see — reclaiming the
   *  session checkouts on its own disk — without keeping a second copy of the setting.
   *
   *  Unlike `maxConcurrent`, absence here is a value rather than "no news": null is what a
   *  machine with no floor configured stores, an older control plane sends nothing, and both
   *  mean the same thing — no gate. The runner must therefore treat an absent field as "no
   *  floor" and not as "keep whatever you last heard".
   *
   *  A Kubernetes managed runner whose owner set no floor is sent a default instead, a quarter of
   *  its PVC's size (docs/session-checkout-storage-design.md §5). The default is not stored, so the
   *  auto-run disk gate still reads the owner's setting. */
  minFreeDiskMb?: number | null;
  /** The storage budget a Docker managed runner's checkouts are held to: its data volume as the
   *  restricted Docker channel last measured it, and the floor to reclaim at
   *  (docs/session-checkout-storage-design.md §5). statfs inside the container reports the host's
   *  disk, not the volume's limit, so the runner judges free space against this instead.
   *
   *  Absence is a value, as for `minFreeDiskMb`: the runner reads an answer without it as no budget.
   *  Only a Docker managed runner's answer carries one, and a managed runner's every beat reconciles
   *  in full, so every answer it gets carries it; the link's quiet answer, which goes to other
   *  runners only, never does. Absent on older control planes, for every other runner, while the
   *  managed runner switch is off, and while the channel has measured nothing. */
  storageBudget?: StorageBudget;
  /** The one Codex rate-limit reset step this runner process should perform
   *  (docs/codex-rate-limit-reset-contract.md §6). Sent only to a process that declared
   *  `codex-rate-limit-reset-v1`, heartbeats with a leaseOwner and is not draining; redelivered
   *  every heartbeat until a result moves the operation on. Absent on older control planes. */
  codexRateLimitResetRequest?: CodexRateLimitResetCommand;
  /** A working directory to report local Claude Code history for, answered via
   *  POST /runner/claude-history-result. Absent on older control planes, and whenever nobody is
   *  waiting on an answer — the new-workspace form is the only thing that asks. */
  claudeHistoryRequest?: ClaudeHistoryCommand;
  /** A path to report what is there, answered via POST /runner/dir-probe-result
   *  (docs/first-workspace-contract.md §2.3). Present only on the heartbeat that hands it over, once;
   *  absent on older control planes, and whenever nobody is asking. */
  dirProbeRequest?: DirProbeCommand;
  /** The guide's named checks to run and redact on the machine, answered via POST /runner/guide-probe-result
   *  (docs/guide-in-ask-design.md §4.4). Present only on the heartbeat that hands a collection over, once, and
   *  only to a process that declared guide-probe/v1. */
  guideProbeRequest?: GuideProbeCommand;
  /** Integration jobs this runner has just claimed: the platform's own git work, putting a task's
   *  branch onto its project's integration line
   *  (docs/project-integration-line-contract.md §2.3 J-T2). Sent only to a process that declared
   *  `integration-job/v1`, heartbeats with a leaseOwner and is not draining. At most
   *  two new claims per beat with distinct serial keys, because the claim is what serialises them
   *  — a job named here is already RUNNING in the database and is nobody else's to take. Before
   *  them come the claims this process already holds and has not reported on for longer than the
   *  lease, handed to it again under the same claim (§2.3 J-T3a): the runner starts one it is not
   *  running and skips one it is. Answered via POST /runner/integration-jobs/:jobId/{progress,result}.
   *  Absent on older control planes. */
  integrationJobs?: IntegrationJobCommand[];
  /** Repository operations this runner has just claimed (contract `repoOps`, design §7): the wiki's
   *  pipelines run on the server, which holds no repository, so a step that needs to know what the
   *  repository says asks the machine its space's workspace runs on. Sent only to a process that
   *  declared `wiki-repo-op/v1`, heartbeats with a leaseOwner and is not draining; at most two per
   *  beat, and a row named here is already RUNNING in the database. Answered via
   *  POST /runner/wiki/repo-ops/:id/{progress,fragments,result}. Absent on older control planes. */
  wikiRepoOps?: WikiRepoOpCommand[];
  /** Present only to the authorized instance of a managed runner the manager is putting to sleep
   *  (managedRunner.ts): with nothing to do, stop claiming, drain and exit. Absent otherwise, so
   *  every other runner sees the response shape it always had. */
  managedSleep?: ManagedRunnerSleepRequest;
  /** Cursor API keys somebody is waiting to have checked (CursorKeyCheckCommand): sent only to a
   *  process that declared `cursor-key-check/v1`, each handed over once. Absent otherwise, so every
   *  other runner sees the response shape it always had. */
  cursorKeyChecks?: CursorKeyCheckCommand[];
  /** The owner's Check again (docs/claude-region-check-contract.md §7): check the Claude region now,
   *  once per `requestedAt`. Sent on every answer until a check at or after it reaches GET
   *  /runner/region-check, and only to a process that declared `claude-region/v1`. Absent otherwise,
   *  so every other runner sees the response shape it always had. */
  regionCheckRequest?: ClaudeRegionCheckRequest;
  /**
   * Owner-entered secrets this runner may hold (docs/design/owner-request-secrets.md §6.3): every grant of the runner
   * awaiting delivery or delivered whose scope is live, by id and expiry — never a value. Only a PRESENT list states
   * anything: absent (an older server, a runner without owner-secret/v1) removes nothing, `[]` means hold nothing.
   */
  secretGrants?: Array<{ id: string; expiresAt: string }>;
  /** Grants of this runner being removed: remove the copy if held, then confirm with /removed either way. */
  secretGrantsRemoving?: string[];
  /**
   * The snapshots this runner's open forked tasks start from (docs/task-fork-from-session-design.md §2.6): the runner
   * deletes each keep-alive ref `refs/orbit/fork/*` whose snapshot is not listed. Sent only to a runner that declared
   * `task-fork/v1`, and only by a beat that reconciles in full. Only a PRESENT list states anything: absent deletes
   * nothing, `[]` means no open forked task.
   */
  forkSnapshotsOpen?: string[];
}

/** Declared by a runner that deletes the fork keep-alive refs `forkSnapshotsOpen` no longer names. runner-go asserts
 *  the same string. */
export const TASK_FORK_V1 = 'task-fork/v1';

/** Declared by a runner that runs a codeless task in a detached checkout and makes its branch only at finalize, when
 *  the run changed something (`ClaimedSession.codelessCheckout`, docs/task-fork-from-session-design.md §3 B2). An
 *  older runner is handed the branch up front instead. runner-go asserts the same string. */
export const CODELESS_CHECKOUT_V1 = 'codeless-checkout/v1';

/** The runner can refresh the base of a new GitHub workspace worktree. */
export const WORKSPACE_FRESH_BASE_V1 = 'workspace-fresh-base/v1';

/** Declared by a runner that honours the owner's Later (`postponeSelfUpdateUntil`,
 *  docs/runner-update-drain-design.md §4). A runner without it is refused a postpone as too old.
 *  runner-go asserts the same string. */
export const SELF_UPDATE_POSTPONE_V1 = 'self-update-postpone/v1';

/** Declared by a runner that honours the owner's Update Now (`selfUpdateNow`,
 *  docs/runner-update-drain-design.md §4): it interrupts the turns in flight, installs and restarts.
 *  A runner without it is refused Update Now as too old. runner-go asserts the same string. */
export const SELF_UPDATE_NOW_V1 = 'self-update-now/v1';

/** Declared by a managed runner that has the runner browser (docs/runner-browser-design.md §3): it reports the browser
 *  on each heartbeat (`browser`) and honours Clear saved logins (`clearBrowserProfile`). A runner without it is
 *  refused a clear. runner-go asserts the same string. */
export const BROWSER_CLEAR_V1 = 'browser-clear/v1';

/** Declared by a managed runner that honours a session's browser_open (`openBrowser`): it starts the browser and opens
 *  the page asked for through Chrome's DevTools. A runner without it is refused an open as too old. runner-go asserts
 *  the same string. */
export const BROWSER_OPEN_V1 = 'browser-open/v1';

/** Declared by a managed runner that honours a LoginCommand `browser`: it opens the sign-in link of the attempt waiting
 *  on it in the runner's browser (docs/runner-browser-engine-sign-in-design.md). A runner without it is refused Use the
 *  runner's browser. runner-go asserts the same string. */
export const LOGIN_RUNNER_BROWSER_V1 = 'login-runner-browser/v1';

/** Declared by a managed runner that finishes the account's other runners' sign-ins in its browser
 *  (`cloudBrowserSignIns`, docs/runner-browser-engine-sign-in-design.md §9). A runner without it is not offered to them.
 *  runner-go asserts the same string. */
export const LOGIN_CLOUD_BROWSER_V1 = 'login-cloud-browser/v1';

/** Declared by a managed runner that keeps and restores the mounts `previewMounts` lists
 *  (docs/sandbox-worktree-mount-plan.md §6.14). A runner without it is sent no list, and the server remembers no
 *  preview's files for it. runner-go asserts the same string. */
export const PREVIEW_MOUNT_V1 = 'preview-mount/v1';

/** One preview whose sandbox is to have its session's worktree mounted, read-only, with the settings this runner saved
 *  for that session and sandbox. */
export interface PreviewMount {
  sandboxId: string;
  sessionId: string;
  /** Present while the server waits for the files: when that wait began, to the millisecond. Every answer to the wait,
   *  a mount report or a refusal, repeats it as it came. Absent while the server holds the files as connected: a runner
   *  makes a mount only for a wait, and one whose mount is missing then unmounts it by its id, which begins one. */
  waitSince?: string;
}

/** Why a runner cannot connect a preview's files. */
export const PREVIEW_MOUNT_REFUSALS = [
  /** The session's checkout is no longer on this runner. */
  'CHECKOUT_GONE',
  /** No saved settings for this session and sandbox, or none that pass the checks of a new read-only mount. */
  'NO_SETTINGS',
  /** The mount was lost three times in ten minutes. */
  'LOST_TOO_OFTEN',
  /** The sandbox has another mount. */
  'OTHER_MOUNT',
  /** The mount was refused or failed for any other reason, after the runner's own retries. */
  'MOUNT_FAILED',
] as const;
export type PreviewMountRefusalReason = (typeof PREVIEW_MOUNT_REFUSALS)[number];

/** RunnerHeartbeatRequest.previewMountRefusals: the answer to a wait that ends it without the files. */
export interface PreviewMountRefusal {
  sandboxId: string;
  /** The wait it answers, as `previewMounts` gave it. An answer to an older wait is ignored. */
  waitSince: string;
  reason: PreviewMountRefusalReason;
}

/** RunnerHeartbeatResponse.cloudBrowserSignIns: one of the account's other runners' sign-ins the owner chose to finish
 *  in the Orbit Cloud browser. `url` while its link waits; `done` once that runner is signed in. */
export interface CloudBrowserSignIn {
  runnerId: string;
  attempt: string;
  engine: LoginEngine;
  url?: string;
  done?: boolean;
}

/** POST /runner/browser/sign-in-result: what the Orbit Cloud runner did with a CloudBrowserSignIn. `code`, with
 *  `code-taken`, is what the callback page shows, to be handed to that runner as a pasted code is. */
export interface CloudBrowserSignInResult {
  runnerId: string;
  attempt: string;
  browser: LoginBrowserOutcome;
  code?: string;
}

/** Declared by a runner that keeps a remote SubAgent's conversation when the run ends and continues it on a claim's
 *  `resumeOf` (docs/subagent-design.md §10.2). A resume is refused for a target runner without it, which would start
 *  a new conversation instead. runner-go declares the same string (subagentRemoteResumeCapabilityV1). */
export const SUBAGENT_REMOTE_RESUME_V1 = 'subagent-remote-resume/v1';

/** Declared by a runner that runs a read-only remote SubAgent in a work directory that is not a git repository, in that
 *  directory itself, on a claim's `inPlace` (docs/subagent-design.md §10.2). The server places no such run on a target
 *  runner without it, which would refuse the claim with SUBAGENT_WORKSPACE_NOT_GIT. runner-go declares the same string
 *  (subagentRemoteInPlaceCapabilityV1). */
export const SUBAGENT_REMOTE_IN_PLACE_V1 = 'subagent-remote-in-place/v1';

/** Declared by a runner that carries out the owner's stop of one bg_run job (`stopBackgroundJobs`, POST
 *  /sessions/:id/background/jobs/:jobId/stop): it kills the job as bg_kill does, under the reason
 *  BG_JOB_STOPPED_BY_OWNER. The stop is refused for a session whose runner does not declare it, and that runner's
 *  jobs are listed as not stoppable. runner-go declares the same string (bgOwnerStopCapabilityV1). */
export const BG_OWNER_STOP_V1 = 'bg-owner-stop/v1';

/** Declared by a runner that admits a turn the server claimed over its limit (`ClaimedSession.overCapacity`, Run now,
 *  docs/mocks/queued-run-now): past maxConcurrent, evicting no running turn for it. No overflow claim is made for a runner without it, and Run now on its sessions is refused as too old.
 *  runner-go declares the same string. */
export const OVER_CAPACITY_V1 = 'over-capacity/v1';

/** The heartbeat's burstConcurrent for a runner with no ceiling of its own: Run now is not capped past maxConcurrent. */
export const RUNNER_BURST_UNBOUNDED = 1_000_000;

/** The reason a bg_run job killed by its session's owner from the app carries, on its terminal background_task, its
 *  wake and its row of GET /sessions/:id/background. runner-go names the kill the same (bgStoppedByOwnerReason). */
export const BG_JOB_STOPPED_BY_OWNER = 'stopped_by_owner';

/** One bg_run job the owner asked to stop, as a heartbeat answer lists it (`stopBackgroundJobs`). */
export interface BackgroundJobStopCommand {
  sessionId: string;
  /** The id bg_run returned (`bgj_…`). */
  jobId: string;
}

/** The answer of POST /sessions/:id/background/jobs/:jobId/stop. `stopping`: the runner has been asked and the job
 *  still runs; its end arrives as the job's terminal background_task. `killed`: the job has already ended stopped by
 *  the owner, so a repeat of the stop changes nothing. */
export interface BackgroundJobStopResponse {
  jobId: string;
  status: 'stopping' | 'killed';
}

/** Declared by a runner that answers the link's BackgroundJobTailRequest: the newest lines of one bg_run job's output,
 *  read from its file for GET /sessions/:id/background/jobs/:jobId/tail. The read is refused for a session whose
 *  runner does not declare it (RUNNER_CANNOT_READ_JOB_OUTPUT). runner-go declares the same string
 *  (bgOutputTailCapabilityV1). */
export const BG_OUTPUT_TAIL_V1 = 'bg-output-tail/v1';

/** The most lines GET /sessions/:id/background/jobs/:jobId/tail answers with: what a job card's opened view shows. */
export const BG_JOB_TAIL_MAX_LINES = 40;

/** The most bytes of text (UTF-8, all lines together) that read answers with. */
export const BG_JOB_TAIL_MAX_BYTES = 8 * 1024;

/** The answer of GET /sessions/:id/background/jobs/:jobId/tail: the newest lines of a bg_run job's output, as the
 *  runner hosting it read them from the job's file just now. */
export interface BackgroundJobTailResponse {
  jobId: string;
  /** The job as its runner holds it: `running`, `completed`, `failed` or `killed`. */
  status: string;
  /** Its exit code once it has exited; null while it runs, and for a job killed before it exited. */
  exitCode: number | null;
  /** The output's last lines, oldest first, without terminal colour codes: at most BG_JOB_TAIL_MAX_LINES of them and
   *  BG_JOB_TAIL_MAX_BYTES together. The last one may still be being written. Of three or more in a row that differ
   *  only in their numbers, the older ones may be left out here and counted in `lineCounts`. */
  lines: string[];
  /** How many of the output's lines each of `lines` stands for: itself, and those right before it that differ from it
   *  only in their numbers and were not sent. Absent when each stands for itself, as from a runner that does not fold. */
  lineCounts?: number[];
  /** Whether the output holds older lines than `lines`, not counting those in `lineCounts`. */
  truncated: boolean;
  /** How long the output file was when it was read, in bytes. */
  outputBytes: number;
  /** When the server had the runner's answer (ISO 8601). */
  readAt: string;
}

/** The body of POST /runners/:id/self-update/now: the owner's explicit "interrupt these turns". */
export interface RunnerSelfUpdateNowRequest {
  interruptTurns: true;
}

/** Its answer: when it was asked, and how many of the owner's turns were running then. */
export interface RunnerSelfUpdateNowResponse {
  requestedAt: string;
  turns: number;
}

/** The interrupt event's reason for a turn the owner's Update Now stopped (beside `runner_restart`). */
export const RUNNER_UPDATE_INTERRUPT_REASON = 'runner_update';

/** The interrupt event's reason for a turn a runner stop cut once its drain ran out (runner-go selfupdate_now.go). */
export const RUNNER_RESTART_INTERRUPT_REASON = 'runner_restart';

/** The first sentence of the turn Orbit sends a session whose turn Update Now interrupted (D4). The
 *  clients draw a user turn that opens with it as one Orbit line, not as the owner's bubble. */
export const RUNNER_UPDATE_RESUME_NOTE = 'The runner update interrupted this turn; continue.';

/** The body of POST /runners/:id/self-update/postpone. `timeZone` is the owner's IANA zone, which
 *  `until` is capped in: at most 09:00 tomorrow there (D2). */
export interface RunnerSelfUpdatePostponeRequest {
  until: string;
  timeZone?: string;
}

/** Its answer: the time the runner is asked to wait until, after the cap. */
export interface RunnerSelfUpdatePostponeResponse {
  until: string;
}

// ── Claude region check (docs/claude-region-check-contract.md) ──

/** Declared by a runner that checks which country its Claude connection to Anthropic comes out in,
 *  and gates its Anthropic-bound Claude turns on the result (contract §1). Only such a runner is ever
 *  gated: one without it has no effective verdict. runner-go asserts the same string. */
export const CLAUDE_REGION_V1 = 'claude-region/v1';

/** The code every region refusal carries (contract §9, §10, §12): the start of a refused or stopped
 *  turn's `session.error`, and the `code` of the 409 a new session gets. runner-go has the same
 *  constant. */
export const CLAUDE_REGION_UNSUPPORTED = 'CLAUDE_REGION_UNSUPPORTED';

/** TurnCompleteRequest / RunFinalizeRequest `subtype` for an Anthropic-bound Claude turn the runner
 *  did not start or deliver because its verdict is blocked (contract §10). The control plane holds
 *  the session in the queue instead of failing it. */
export const CLAUDE_REGION_REFUSED_SUBTYPE = 'region_refused';

/** The same `subtype` for a running turn the runner stopped after a confirmed flip to blocked (owner
 *  decision ④, contract §10). */
export const CLAUDE_REGION_STOPPED_SUBTYPE = 'region_stopped';

/** What one region check concluded. `unknown` is a check that could not decide (contract §3). */
export type ClaudeRegionVerdict = 'allowed' | 'blocked' | 'unknown';

/** A decided verdict: what `runner.region` stores, and what effectiveRegionVerdict answers. */
export type ClaudeRegionDecidedVerdict = Exclude<ClaudeRegionVerdict, 'unknown'>;

/** The answer of GET /runner/region-check (contract §3). Every field but `viaProxy` and `asOf` is
 *  regionVerdictFor's. */
export interface ClaudeRegionCheckResponse {
  verdict: ClaudeRegionVerdict;
  /** ISO 3166-1 alpha-2 from CF-IPCountry; null when unknown. */
  country: string | null;
  /** ISO 3166-2 (`UA-43`) from cf-region-code, only for a country the list splits by region
   *  (Ukraine); null otherwise. */
  regionCode: string | null;
  /** What Orbit calls the place, {region} in board 04's copy (CLAUDE_REGION_NAMES, or the excluded
   *  region's name); null when unknown. */
  name: string | null;
  /** The runner's `viaProxy`: whether this check went through the proxy Claude uses. */
  viaProxy: boolean;
  /** The day the supported list was copied from Anthropic's page (CLAUDE_REGIONS_AS_OF). */
  asOf: string;
}

/** `runner.region` as stored (contract §4). GET /runner/region-check is its only writer, and only a
 *  decided check creates it. It never holds an address. */
export interface RunnerRegion {
  /** The last decided verdict. */
  verdict: ClaudeRegionDecidedVerdict;
  country: string;
  regionCode: string | null;
  name: string;
  viaProxy: boolean;
  /** When a check last decided, ISO 8601: what the 24-hour carry-over counts from. */
  decidedAt: string;
  /** When the last check of any kind arrived, unknown ones included, ISO 8601. */
  checkedAt: string;
  /** Consecutive blocked results. An allowed one resets it; an unknown one leaves it. */
  blockedChecks: number;
  /** When the owner was last told of a confirmed flip, ISO 8601; absent until they are. Every later check keeps it,
   *  an allowed one included, so a connection that goes back and forth is told of once a day (contract §10). */
  notifiedAt?: string;
}

/** How a row of GET /runners and GET /runners/:id names its machine. Every client labels the account's
 *  managed runner Orbit Cloud unless its owner named it; `managed` says which row that is, so no client
 *  shows its stored name while GET /managed-runner is still on its way. Absent from an older server, whose
 *  clients fall back to comparing the id with the managed status's runnerId. */
export interface RunnerRowIdentity {
  id: string;
  /** The name it registered with. A managed runner's is `Orbit Cloud` (`orbit-managed` before migration 1250). */
  name: string;
  /** The name its owner gave it, which wins over both. */
  displayName: string | null;
  /** True on the account's managed runner (it has a ManagedRunner mapping), false on every other. */
  managed?: boolean;
}

/** `region` on GET /runners and GET /runners/:id (contract §6). null for a runner that does not
 *  declare claude-region/v1, and for one no check has decided yet. */
export interface RunnerRegionView {
  /** The effective verdict (effectiveRegionVerdict), not the stored one. */
  verdict: ClaudeRegionDecidedVerdict;
  country: string;
  regionCode: string | null;
  name: string;
  viaProxy: boolean;
  checkedAt: string;
}

/** A member's own runner in one team they are in (docs/team-design.md §6.1): what PUT and DELETE /runners/:id/teams/:teamId answer. */
export interface RunnerTeamView {
  /** The team. */
  id: string;
  name: string;
  /** Null while the runner is not added to it. */
  addedAt: string | null;
  /** It takes every member's work there, not only its person's. */
  opened: boolean;
  /** What the runner does for the team now, in words. */
  line: string;
}

/** GET /runners/:id/teams, for the runner's own person: the teams they are in, and what the card that adds it to one says. */
export interface RunnerTeamsAnswer {
  teams: RunnerTeamView[];
  card: { files: string; own: string; open: string; openHint: string; takeBack: string };
}

/** What a row of a team's audit log is about, to filter and label it by. */
export type TeamAuditCategory = 'MEMBERS' | 'RUNNERS' | 'PROVIDERS' | 'SECRETS' | 'LANDING' | 'WORK' | 'CARDS';

/** One change to a team: who made it, what it was, in words the server writes, and when (docs/team-design.md §8). */
export interface TeamAuditEntry {
  id: string;
  /** `id` is null for a change no person is known to have made, which `name` then says ("The machine itself"). */
  actor: { id: string | null; name: string };
  category: TeamAuditCategory;
  /** What they did, to read after their name: "invited sam@example.com as a member". */
  text: string;
  at: string;
}

/** GET /account/audit-log, newest first. `nextBefore` is the `before` of the next page, null on the last. */
export interface TeamAuditPage {
  entries: TeamAuditEntry[];
  nextBefore: string | null;
}

/** GET /runners/added: a runner one of the team's members added to it. */
export interface AddedRunnerView {
  id: string;
  name: string;
  online: boolean;
  person: { id: string; name: string };
  opened: boolean;
  addedAt: string;
}

/** The owner's Check again as a heartbeat response carries it, RunnerHeartbeatResponse
 *  `regionCheckRequest` (contract §7): check the Claude region now. Its HEARTBEAT_DELIVERIES entry
 *  (apiserver runner-api/link-heartbeat.ts) says how a beat over the runner link learns of it. */
export interface ClaudeRegionCheckRequest {
  /** When the owner asked, ISO 8601. The runner checks once per value. */
  requestedAt: string;
}

/** The 409 body of a session create refused because its Anthropic-bound Claude session is bound for
 *  a runner whose effective verdict is blocked (contract §12). */
export interface ClaudeRegionRefusal {
  code: typeof CLAUDE_REGION_UNSUPPORTED;
  /** Board 04's "new session 409" sentence. */
  message: string;
  /** The runner it is bound for. */
  runnerId: string;
}

/** `account/rateLimitResetCredit/consume` outcomes, spelled as the provider spells them. */
export type CodexRateLimitResetConsumeOutcome =
  | 'reset'
  | 'nothingToReset'
  | 'noCredit'
  | 'alreadyRedeemed';

/** Which checkpoint a reset command or result is about: the provider consume, or the authoritative
 *  read after it. */
export type CodexRateLimitResetPhase = 'CONSUME' | 'REFRESH';

/** The consume checkpoint of a reset operation. CONFIRMED, NOT_ATTEMPTED and UNRESOLVED are final. */
export type CodexRateLimitResetConsumeState =
  | 'PENDING'
  | 'CLAIMED'
  | 'CONFIRMED'
  | 'NOT_ATTEMPTED'
  | 'UNRESOLVED';

/** The refresh checkpoint, kept apart from the consume one. SUCCEEDED, FAILED and NOT_REQUIRED are final. */
export type CodexRateLimitResetRefreshState =
  | 'NONE'
  | 'PENDING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'NOT_REQUIRED';

/** Derived from the two checkpoints; PENDING, CONSUMING and REFRESHING are the active ones. */
export type CodexRateLimitResetOperationStatus =
  | 'PENDING'
  | 'CONSUMING'
  | 'REFRESHING'
  | 'SUCCEEDED'
  | 'REFRESH_FAILED'
  | 'NOTHING_TO_RESET'
  | 'NO_CREDIT'
  | 'NOT_ATTEMPTED'
  | 'UNRESOLVED';

export type CodexRateLimitResetResultKind =
  | 'CONSUME_OUTCOME'
  | 'CONSUME_NOT_CALLED'
  | 'CONSUME_RETRYING'
  | 'RELEASED'
  | 'REFRESHED'
  | 'REFRESH_FAILED';

export type CodexRateLimitResetResultCode =
  | 'ACCOUNT_MISMATCH'
  | 'UNSUPPORTED_AUTH'
  | 'PROVIDER_UNSUPPORTED'
  | 'PROTOCOL_UNSUPPORTED'
  | 'PROVIDER_ERROR'
  | 'PROVIDER_TIMEOUT'
  | 'APP_SERVER_UNAVAILABLE'
  | 'READ_FAILED'
  | 'ACCOUNT_UNIDENTIFIED'
  | 'RUNNER_DRAINING';

/** Why a settled operation did not reach SUCCEEDED / NOTHING_TO_RESET / NO_CREDIT. */
export type CodexRateLimitResetFailureCode =
  | 'ACCOUNT_MISMATCH'
  | 'UNSUPPORTED_AUTH'
  | 'PROVIDER_UNSUPPORTED'
  | 'PROTOCOL_UNSUPPORTED'
  | 'ACCOUNT_CHANGED'
  | 'CONSUME_EXPIRED'
  | 'REFRESH_EXPIRED';

/** Why creating an operation was refused (409 body `code`). */
export type CodexRateLimitResetRefusalCode =
  | 'REQUEST_ID_REUSED'
  | 'ACCOUNT_OVERRIDE'
  | 'OPERATION_IN_FLIGHT'
  | 'RUNNER_OFFLINE'
  | 'CAPABILITY_MISSING'
  | 'NO_ACTIVE_LEASE'
  | 'RUNNER_DRAINING'
  | 'SNAPSHOT_MISSING'
  | 'UNSUPPORTED_AUTH'
  | 'PROVIDER_UNSUPPORTED'
  | 'ACCOUNT_UNIDENTIFIED'
  | 'ACCOUNT_MISMATCH'
  | 'SNAPSHOT_STALE'
  | 'CREDITS_UNAVAILABLE'
  | 'NO_CREDIT_AVAILABLE';

/** Why a runner result was not applied (400/404/409 body `code`). */
export type CodexRateLimitResetResultRejection =
  | 'INVALID_RESULT'
  | 'OPERATION_NOT_FOUND'
  | 'STALE_CLAIM'
  | 'OPERATION_SETTLED'
  | 'PHASE_MISMATCH'
  | 'OUTCOME_CONFLICT'
  | 'ACCOUNT_MISMATCH';

export type CodexRateLimitResetResultDisposition = 'APPLIED' | 'DUPLICATE';

export type CodexRateLimitResetNextStep = 'REFRESH' | 'RETRY_CONSUME' | 'RETRY_REFRESH' | 'STOP';

/** One step of a Codex rate-limit reset operation, handed to exactly one runner process. */
export interface CodexRateLimitResetCommand {
  protocolVersion: number;
  /** The operation, a UUID echoed byte-for-byte (never a public id). */
  operationId: string;
  /** The process this delivery is claimed for: the heartbeat's own `leaseOwner`. */
  leaseOwner: string;
  /** Increases on every claim or takeover; results are fenced to (leaseOwner, claimGeneration). */
  claimGeneration: number;
  phase: CodexRateLimitResetPhase;
  /** The account the operation is bound to. The runner re-reads the account before acting and
   *  calls nothing when it no longer matches. */
  accountFingerprint: string;
  /** Which Codex login the runner reads and consumes in: `default` (the runner's own CODEX_HOME) or
   *  an added slot's 8-hex id. Present exactly on protocolVersion 2; a version 1 command is Default's. */
  accountSlot?: string;
  /** The operation's persisted provider idempotency key, present exactly on CONSUME. Sent to
   *  `account/rateLimitResetCredit/consume` as `idempotencyKey`, alone: protocol v1 has no creditId. */
  providerIdempotencyKey?: string;
  /** When the user confirmed (the operation's createdAt), echoed for logs. */
  requestedAt: string;
}

/** Runner → control plane: what one claimed reset step came to
 *  (POST /runner/codex-rate-limit-reset-result). */
export interface CodexRateLimitResetResultRequest {
  protocolVersion: number;
  operationId: string;
  leaseOwner: string;
  claimGeneration: number;
  phase: CodexRateLimitResetPhase;
  kind: CodexRateLimitResetResultKind;
  /** Exactly on CONSUME_OUTCOME. */
  outcome?: CodexRateLimitResetConsumeOutcome;
  /** Exactly on the kinds that carry a code (CODEX_RATE_LIMIT_RESET_RESULT_KINDS). */
  code?: CodexRateLimitResetResultCode;
  /** Diagnostic text. Never a token, key, email or raw account id. */
  message?: string;
  /** The fingerprint the runner's own pre-action read produced, when it produced one. */
  observedAccountFingerprint?: string;
  /** Exactly on REFRESHED: the authoritative block read after the consume, by this same process. */
  rateLimitReset?: PlanUsageRateLimitReset;
}

export interface CodexRateLimitResetResultResponse {
  disposition: CodexRateLimitResetResultDisposition;
  status: CodexRateLimitResetOperationStatus;
  /** What the claim that sent the result should do next. */
  next: CodexRateLimitResetNextStep;
}

/** Web → API: the user confirmed one reset (POST /runners/:id/codex-rate-limit-reset). */
export interface CreateCodexRateLimitResetRequest {
  /** Generated once per confirmation and reused for every retry of that same POST. */
  clientRequestId: string;
  /** The fingerprint of the snapshot the user confirmed against. */
  accountFingerprint: string;
  /** The account slot whose block the user confirmed against: `default` or an added slot's 8-hex id.
   *  Absent means `default`. */
  accountSlot?: string;
  /** The workspace whose Plan usage the confirmation came from, when not the runner's own page. */
  workspaceId?: string;
}

/** What the API shows of a reset operation. It never carries the provider idempotency key. */
export interface CodexRateLimitResetOperationView {
  id: string;
  runnerId: string;
  clientRequestId: string;
  accountFingerprint: string;
  /** The added slot (8-hex id) the operation resets in. Absent for Default's, so a Default view
   *  reads exactly as it did under contract v1. */
  accountSlot?: string;
  status: CodexRateLimitResetOperationStatus;
  consumeState: CodexRateLimitResetConsumeState;
  consumeOutcome: CodexRateLimitResetConsumeOutcome | null;
  refreshState: CodexRateLimitResetRefreshState;
  failureCode: CodexRateLimitResetFailureCode | null;
  /** The latest recoverable problem while the operation is still active. */
  lastErrorCode: CodexRateLimitResetResultCode | null;
  createdAt: string;
  updatedAt: string;
  consumeConfirmedAt: string | null;
  completedAt: string | null;
}

/** GET /runners/:id/codex-rate-limit-reset: the active operation and the most recent one. */
export interface CodexRateLimitResetOperations {
  active: CodexRateLimitResetOperationView | null;
  latest: CodexRateLimitResetOperationView | null;
}

/** 200/201 answer to POST /runners/:id/codex-rate-limit-reset. `replayed` is true when the
 *  clientRequestId already existed and the stored operation is returned untouched. */
export interface CreateCodexRateLimitResetResponse {
  operation: CodexRateLimitResetOperationView;
  replayed: boolean;
}

/** 409 body of POST /runners/:id/codex-rate-limit-reset. `operationId` names the operation in the
 *  way: the active one for OPERATION_IN_FLIGHT, the existing one for REQUEST_ID_REUSED. */
export interface CodexRateLimitResetRefusal {
  code: CodexRateLimitResetRefusalCode;
  operationId?: string;
}

/** 400/404/409 body of POST /runner/codex-rate-limit-reset-result. Whatever the code, the claim
 *  that sent the result stops acting on that command. */
export interface CodexRateLimitResetResultRefusal {
  code: CodexRateLimitResetResultRejection;
}

/**
 * Engines a runner signs in with on its own machine, rather than using a configured API key.
 * Antigravity signs in a Google account, and only on a runner that declares
 * `antigravity-google-login/v1` (RunnerAntigravityState.googleLogin). Cursor CLI's sign-in is its own
 * `agent login` (docs/cursor-runtime-contract.md §9); the relay that starts one on a runner is not
 * offered for it yet, so a runner is never sent one.
 */
export type LoginEngine = 'claude' | 'codex' | 'kimi' | 'antigravity' | 'cursor' | 'grok';

/**
 * Kimi Code's two sign-in sites, as `kimi login --region` names them: `mainland-cn` is kimi.com,
 * `global` is kimi.ai. Each keeps accounts, a sign-in page and an API of its own, so an account of
 * one cannot sign in on the other.
 */
export type KimiRegion = 'mainland-cn' | 'global';
export const KIMI_REGIONS: readonly KimiRegion[] = ['mainland-cn', 'global'];

/** Runner signs Kimi Code in on the site a login `start` names (`region`). One that does not runs a
 *  bare `kimi login`, which goes wherever the CLI decides — the site it last signed in to, or the one
 *  its installer came from — so it is handed no start naming a site. */
export const KIMI_LOGIN_REGION_V1 = 'kimi-login-region/v1';

/** Engines with an install action in Providers: every engine a runner signs in with, plus `dsh` and
 *  OpenCode, which are installed without one — the relay needs an install command, not a way in.
 *  Cursor CLI's (`cursor`, the same request for Install and Reinstall) goes only to a runner that knows
 *  Cursor CLI: it declares `provider:cursor` or reports the engine. */
export type InstallEngine = LoginEngine | 'opencode' | 'dsh' | 'pi';

/**
 * Every engine CLI a runner reports on, which is a wider set than the ones it can sign into:
 * OpenCode authenticates per-provider with no relayable flow, so it is never a sign-in row — but it
 * is installed on the machine, updated by the same periodic pass, and its version drifts like any
 * other. Which of these a given page offers to sign in is that page's question.
 */
export type ReportedEngine = LoginEngine | 'opencode' | 'dsh' | 'pi';

/** The credential a runner's built-in Antigravity runs on: its Google sign-in, or the
 *  `GEMINI_API_KEY` in its own environment. A Google sign-in wins when both exist. */
export type AntigravityAuthSource = 'google' | 'env_key';

/**
 * Whether Orbit can sign this runner's Antigravity into a Google account: `available`; or
 * `needs_update`, a runner that does not declare `antigravity-google-login/v1`, a Mac runner that
 * does not also declare `antigravity-google-login-macos/v1`, or a Windows runner that does not
 * also declare `antigravity-google-login-windows/v1`. A runner that has not reported its OS is
 * `available`. A server from before the Windows sign-in also answered `unsupported_platform`, for
 * a runner on Windows: a client reads that as `needs_update`.
 */
export type AntigravityGoogleLogin = 'available' | 'needs_update';

/** Control-plane answer for the Gemini runtime. No credential values leave the server. */
export interface RunnerAntigravityState {
  /** The runner's latest heartbeat explicitly declared the Antigravity runtime. */
  supported: boolean;
  /** Null until the runner has reported the CLI's installation state. */
  installed: boolean | null;
  version: string | null;
  /** The runner can run built-in Antigravity on a credential of its own, independent of a
   *  workspace's environment. The name is from when that could only be a Gemini API key: it now
   *  also covers a Google sign-in, and `authSource` says which. */
  envKeyAvailable: boolean;
  /** Which credential that is, as the runner last reported it: what a picker labels the engine
   *  with. A runner from before Google sign-in names none, and the only credential it can mean is
   *  the env key. `google` with `envKeyAvailable` false is a Google sign-in that has lapsed. Null
   *  when the runner has neither. */
  authSource: AntigravityAuthSource | null;
  googleLogin: AntigravityGoogleLogin;
}

/** A workspace's built-in Antigravity availability, resolved for every runner its owner controls. */
export type AntigravityKeyAvailableByRunner = Record<string, boolean>;

/**
 * Control plane → runner: drive the interactive sign-in on the runner's own machine.
 *
 * `start` launches the engine's sign-in; the runner reports back what the user needs. The
 * engines differ in kind: `claude auth login` prints a URL whose redirect_uri is Anthropic-hosted
 * and then waits for the code that page gives the user (`code` carries it back), while
 * `codex login --device-auth` prints a URL *and* a one-time code to enter there, then polls for
 * the approval itself. Kimi has its own runtime-managed sign-in flow, and Antigravity's Google
 * sign-in pastes a code back like claude's. Either way the user's browser never has to reach the
 * runner — which plain `codex login` would require, since it serves its callback on localhost on
 * that machine.
 *
 * Redelivered every heartbeat until the runner's status report moves the server on, so both
 * actions must be idempotent on the runner. `cancel` (Antigravity only, to a runner that declares
 * `antigravity-google-login/v1`) is handed over once: it stops that attempt's sign-in on the
 * machine, which puts back the Google login a replacement had set aside.
 */
export interface LoginCommand {
  /** `browser` (to a runner that declares LOGIN_RUNNER_BROWSER_V1): open the attempt's sign-in link in the runner's
   *  browser, the owner's Use the runner's browser. Redelivered until the runner reports `browser` on that attempt. */
  action: 'start' | 'code' | 'cancel' | 'browser';
  /** Which CLI to sign in. Absent from an older control plane, which only ever drove claude. A
   *  `cursor` start, Default's included, goes only to a runner that declares `cursor-account-login/v1`:
   *  an older one signs in Claude Code for an engine it does not know. */
  engine?: LoginEngine;
  /** The authorization code the user pasted, for `code`. */
  code?: string;
  /** Identifies this sign-in, so the runner can tell a redelivered `start` from one the user
   *  asked for again after cancelling — the latter must preempt whatever is still running. A `code`
   *  and a `cancel` name it too, so neither can land on a sign-in that replaced theirs. */
  attempt?: string;
  /** Codex only: the account to sign in — `default`, or the id of a slot the runner added. Absent
   *  from a control plane older than accounts, which only ever signed in the runner's own
   *  CODEX_HOME, the Default account. Only a runner that declares `codex-account-login/v1` is
   *  handed a start naming any other account: one that ignored it would sign in Default. */
  account?: string;
  /** Codex only: sign in a NEW account, which the runner adds under this name. */
  accountName?: string;
  /** Kimi only: the site to sign in on (`kimi login --region`). Only a runner that declares
   *  `kimi-login-region/v1` is handed a start naming one; absent, the runner runs a bare `kimi login`,
   *  exactly as before the choice. A start adding a Kimi account (`accountName`, to a runner that
   *  declares `kimi-account-login/v1`) carries both: the new account signs in on that site. */
  region?: KimiRegion;
  /** On the `start` of a member's sign-in on their team's runner: the runner then counts the account as signed in only by a
   *  login of its own, not by a key in its environment. Absent on a person's own runner. */
  team?: true;
}

/**
 * Control plane → runner: remove one Codex account from this machine — the slot's own CODEX_HOME
 * with everything Codex keeps in it, and the record beside it — and stop reading and reporting it.
 *
 * Redelivered every heartbeat until the runner reports an outcome, so carrying it out twice must be
 * the same as carrying it out once. `default` is never removable: it is the CODEX_HOME the runner's
 * own environment selects, the one `codex` typed in a terminal shares.
 */
export interface AccountRemoveCommand {
  /** The engine whose account store holds the slot: `codex`, `claude`. Absent on the codex-named
   *  field older control planes hand over, which only ever meant Codex. */
  engine?: LoginEngine;
  /** `default`, or the id of a slot the runner added. */
  account: string;
  /** `remove` (also absent) takes an added slot off the machine; `sign-out` deletes the account's login
   *  credential and nothing else (docs/default-sign-out-design.md). A sign-out of Default is handed only
   *  to a runner that declares `<engine>-default-sign-out/v1`: an older one would read it as a removal of
   *  Default, which it refuses. One of an added slot, or of Grok's one login (`default`), only to a runner
   *  that declares `account-sign-out/v1`. */
  action?: AccountRemoveAction;
  /** With `sign-out`: sign out although sessions are running on the account — the person confirmed after
   *  a refusal named them, or whose login it was left the team (docs/team-design.md §6.2). They fail on
   *  their next turn. */
  force?: boolean;
  /** Identifies this removal (Runner.codexAccountRemoveAt), so a report can be matched to the
   *  request it answers. */
  attempt?: string;
  /** While the removal waits on sessions it moved to another account: each one's new account
   *  (`default` or a slot id), so the runner carries a session with no engine running there now
   *  rather than at its next claim. Absent otherwise. */
  moves?: AccountRemoveMove[];
}

/** What an AccountRemoveCommand asks of the account. */
export type AccountRemoveAction = 'remove' | 'sign-out';

/** One session of a removal under way and the account it was moved to. */
export interface AccountRemoveMove {
  sessionId: string;
  account: string;
}

/** @deprecated The same command on the codex-named field; read AccountRemoveCommand, whose `engine`
 *  is absent there and so reads as Codex. */
export type CodexAccountRemoveCommand = AccountRemoveCommand;

/** Runner → control plane: what one removal came to. */
export interface AccountRemoveResult {
  /** The engine the removal was for; absent when it was answered on the codex-named route. */
  engine?: LoginEngine;
  account: string;
  /** `done` once the slot's directory and record are gone; `failed` with the machine's own reason
   *  — Default, a slot a live session is in, or a directory that would not go away. A sign-out is
   *  `done` once the account's credential is gone, `failed` while sessions run on it (unforced), when
   *  the credential stayed, or when a turn that would not end may still save it again (forced). */
  status: 'done' | 'failed';
  message?: string;
  /** The `attempt` of the request this reports on. */
  attempt?: string;
  /** With `failed` because the account is in use (a removal, or an unforced sign-out): the sessions
   *  running in it, which the control plane names by title in the message the page shows. */
  sessionIds?: string[];
}

/** @deprecated The same result on the codex-named route; read AccountRemoveResult. */
export type CodexAccountRemoveResult = AccountRemoveResult;

/**
 * Control plane → runner: make an added Claude account the Default — swap its login with the one in
 * ~/.claude (docs/claude-default-swap-contract.md §5, `claude-account-swap/v1`). Redelivered every
 * heartbeat while the swap is pending, so carrying it out twice must be the same as carrying it out once.
 */
export interface ClaudeAccountSwapCommand {
  /** The added account to make the Default: its slot id under claude-accounts. Never `default`. */
  account: string;
  /** Identifies this swap (Runner.claudeAccountSwapAt), echoed in every result. */
  attempt: string;
  /** The accountUuid each folder held when the server asked, as the runner last reported them. Absent
   *  while the runner reports none; the runner then tells a redelivery from a new request by `attempt`. */
  expect?: { defaultAccountUuid: string; accountAccountUuid: string };
}

/** A Claude process on either folder of a swap that is not an Orbit session (a terminal `claude`). */
export interface ClaudeAccountSwapForeignProcess {
  pid: number;
  command: string;
}

/** Runner → control plane: where one swap stands. The same body every time; the latest wins. */
export interface ClaudeAccountSwapResult {
  account: string;
  attempt: string;
  status: 'pending' | 'done' | 'failed';
  /** failed: the machine's own one-line reason. Omitted otherwise. */
  message?: string;
  /** pending: the Orbit sessions with a turn in progress on either folder, which the swap waits on. */
  waitingOn?: string[];
  /** pending: Claude processes on either folder that are not Orbit sessions; the swap waits for them too. */
  foreignProcesses?: ClaudeAccountSwapForeignProcess[];
  /** done: the accountUuid now in each folder, and the emailAddress now in the added one — the former Default's,
   *  which names it until the owner renames it (absent where its .claude.json names none, and from an older runner). */
  now?: { defaultAccountUuid: string; accountAccountUuid: string; accountEmail?: string };
}

/** Runner → control plane: progress of a sign-in relay. */
export interface LoginResult {
  /** `awaiting_code` (paste-back flow) and `awaiting_approval` (device flow) carry `url`; only
   *  the latter carries `userCode`; `failed` carries `message`, and `url` when there is a page the person
   *  has to open before trying again. */
  status: 'awaiting_code' | 'awaiting_approval' | 'done' | 'failed';
  url?: string;
  /** The one-time code the user types on the sign-in page, for the device flow. */
  userCode?: string;
  message?: string;
  /** With `url`: when that link stops working, ISO 8601. Cursor CLI's `agent login` prints one link
   *  and gives up on it about 27 minutes later (docs/cursor-runtime-contract.md §9), so the runner
   *  reports the start of the sign-in plus that. Absent where the runner names no such time. */
  expiresAt?: string;
  /** With `failed`: why, when a client answers it differently from any other failure — the one value
   *  is `expired`, the link running out before anyone signed in with it (Cursor CLI's "Login failed or
   *  timed out"), which a client answers with a new link rather than a retry. `message` still says it
   *  in words. Absent for every other failure. */
  reason?: LoginFailureReason;
  /** What became of a LoginCommand `browser`, on a repeat of the attempt's waiting report: the link opened in the
   *  runner's browser, could not be, or the runner took Claude Code's code from that browser and handed it to the CLI. */
  browser?: LoginBrowserOutcome;
  /** The `attempt` of the start this reports on. A report about an attempt the control plane has
   *  moved past (cancelled, or replaced by a new sign-in) changes nothing. Absent from an older
   *  runner, whose reports are taken as they come. */
  attempt?: string;
  /** The Codex account being signed in — for a new account, the slot the runner just added,
   *  which is how the control plane learns its id. */
  account?: string;
}

/**
 * One coding-engine CLI's health on a runner, reported each heartbeat.
 *
 * This is the same probe `orbit doctor` prints (the runner's checkEngine), which is why `auth`
 * has three states rather than two: a CLI that won't answer must not be shown as signed in.
 */
export interface RunnerEngineHealth {
  engine: ReportedEngine;
  installed: boolean;
  /** Whatever `<engine> --version` printed. Absent when not installed or the CLI wouldn't say. */
  version?: string;
  /** Fixed-version/platform admission failures, independent of installation presence. */
  installationError?: string;
  /** Harness session keys arrive with dispatch; the runner's own report leaves validation unknown. */
  dsh?: DshRuntimeHealth;
  /** The CLI's own answer to "am I signed in", with `unknown` for anything ambiguous. While Default is
   *  removed from Orbit (`removedDefault`), the answer of the accounts that remain instead. */
  auth: 'yes' | 'no' | 'unknown';
  /** What the runner's updater last did to this engine. Absent from an older runner, and until
   *  the first pass — shown as "not reported yet", never as a problem. */
  update?: RunnerEngineUpdate;
  /** Codex, Claude Code, Antigravity, Kimi Code and Cursor CLI: every account signed into this
   *  machine's CLI, Default first (left out while it is removed from Orbit: `removedDefault`), each
   *  with its own sign-in state. `auth` above stays the engine's answer, which is
   *  what every reader older than accounts takes it for — for Antigravity that may be a GEMINI_API_KEY,
   *  while its Default account is the runner's Google sign-in alone. Absent from an older runner, and
   *  whenever the runner couldn't list its accounts — read as the one account every machine had
   *  before accounts. */
  accounts?: RunnerEngineAccount[];
  /** Antigravity only: the credential `auth` is about — the runner's Google sign-in, which wins
   *  when there is one, or the `GEMINI_API_KEY` in its environment. Absent when it has neither,
   *  and from a runner older than Google sign-in. */
  authSource?: AntigravityAuthSource;
  /** Antigravity only: its Google accounts' quota, read by the same probe that answered each one's
   *  sign-in. Default's `buckets` (with `fetchedAt`) are present only while the runner's own Google
   *  sign-in answers `yes`; every other signed-in account's are under `accounts`, by its id. */
  planUsage?: PlanUsageSnapshot;
  /** Kimi only: the site the CLI's own login is on, read from the managed Kimi Code provider it keeps
   *  in config.toml — still reported once that login has expired, and absent before the first sign-in
   *  on this machine (an installer's default is not a sign-in), after a logout, and from an older
   *  runner. */
  kimiRegion?: KimiRegion;
  /** OpenCode only: `opencode auth list` listed no provider key, neither in its auth store nor in its
   *  environment. `auth` stays `unknown`: OpenCode runs its own free models without a key, and a key in
   *  its config file is not listed. Absent otherwise, when the owner has Orbit keys that run on OpenCode,
   *  and from an older runner. */
  openCodeNoKey?: true;
  /** Pi only: the runner's own Pi configuration (`~/.pi/agent` and Pi's provider variables in the
   *  runner's environment) holds no credential, so a session on "Pi's own config" cannot run there.
   *  `auth` stays `unknown`. Absent otherwise, and from an older runner. */
  piNoKey?: true;
  /** OpenCode only: this account has at least one enabled Orbit API key that runs on OpenCode
   *  (set by the server on runner views when local `auth` is not `yes`; never sent by runners or stored). */
  openCodeOrbitKeys?: true;
  /** Codex, Claude Code, Antigravity, Kimi Code and Cursor CLI: the Default the owner removed from
   *  Orbit on this runner (`DELETE /runners/:id/accounts/:engine/default`), which `POST
   *  /runners/:id/accounts/:engine/default/restore` brings back. Present only while the runner reports
   *  another account of this engine. Default is then left out of `accounts`, and what sums up sign-in
   *  here (`auth`, `authSource`, `kimiRegion` and Antigravity's `planUsage`, beside the engine's part
   *  of the runner's planUsage) speaks for the accounts that remain, as if the machine had only them.
   *  The machine keeps Default and its sign-in, and the CLI in a terminal there still uses it. Absent
   *  otherwise: with no other account reported, Default is listed and used as reported, removed or not. */
  removedDefault?: RunnerRemovedDefault;
}

/** The Default an engine leaves out while it is removed from Orbit (RunnerEngineHealth.removedDefault):
 *  what a client names it by on the line that offers it back. */
export interface RunnerRemovedDefault {
  /** Its directory on that machine, absolute, as the runner reports it: the one the machine's own
   *  environment selects (~/.codex for Codex). */
  home: string;
  /** The name it was given in Orbit. Absent for a Default never renamed, which is "Default". */
  name?: string;
  /** As on its account (RunnerEngineAccount.fingerprintPrefix): a remaining account showing the same
   *  one is the same login. Absent where the runner read none. */
  fingerprintPrefix?: string;
  /** Whether its login is still on the machine, as the runner reports it for Default. Clients leave
   *  the line out on `no` (the login is gone, there is nothing to offer back) and show it on `yes`,
   *  `unknown` and when absent (an older apiserver). */
  auth?: RunnerEngineAccount['auth'];
}

export interface DshRuntimeHealth {
  versionCompatible: boolean;
  credentialPresent: boolean;
  modelCatalogReadable: boolean;
  requestValidation: 'unknown' | 'valid' | 'invalid';
  sandboxEnforcement: 'unknown' | 'full' | 'partial' | 'unavailable';
  /** A fixed diagnostic code, never upstream error text or credentials. */
  diagnostic?: string;
}

/**
 * One account on a runner: a directory the CLI keeps that login in — a Codex CODEX_HOME, a Claude
 * Code's CLAUDE_CONFIG_DIR, an Antigravity Google sign-in's Gemini directory, a Kimi Code
 * KIMI_CODE_HOME, a Cursor CLI account's directory — which the runner signs in and runs sessions on.
 *
 * Nothing the runner reports here names the account itself. Neither its email nor its account id leaves
 * the machine in a report (docs/codex-rate-limit-reset-contract.md §3): `name` is what the user called
 * the slot, and `fingerprintPrefix`, where an engine reports one, is the start of a non-reversible
 * fingerprint the runner computed locally. The one exception is Orbit's, not the report's: `email` on a
 * Claude Code former Default, which the owner chose to name it by (the Set as default swap's `done`
 * carries it once).
 */
export interface RunnerEngineAccount {
  /** Manual pause in Orbit. Sign-in and quota remain unchanged; expires automatically. */
  pausedUntil?: string | null;
  /** How many sessions are at work on this account: running, on their way to it, waiting out a retry, or
   *  with a turn in the last half hour. The server counts them (activeSessionsOn) and says so on what it
   *  serves; no runner reports it. Absent from an older server, and read as nothing counted, which holds
   *  no account back (accountToStartOn). */
  activeSessions?: number;
  /** `default` — the directory the runner's own environment selects — or the id of a slot the
   *  runner added: the same value LoginCommand.account names. */
  id: string;
  /** What the user called the account: the name it was renamed to in Orbit, else the one it was
   *  added under. Absent for a Default never renamed, and for a slot whose record was lost and that
   *  was never renamed. */
  name?: string;
  /** The account's directory on that machine, absolute: a CODEX_HOME or a CLAUDE_CONFIG_DIR. */
  home: string;
  /** The same directory under Codex's historical field name. Emitted for Codex accounts only, for
   *  a control plane older than `home` — whose sanitizer drops an account without it and would then
   *  report no accounts at all. Read `home ?? codexHome`. */
  codexHome?: string;
  /** The CLI's own answer for this account, with `unknown` for anything ambiguous. */
  auth: 'yes' | 'no' | 'unknown';
  /** Kimi Code only: the site this account's login is on — kimi.com or kimi.ai, whose accounts are
   *  separate — read as the engine's own kimiRegion is (RunnerEngineHealth.kimiRegion), from this
   *  account's config.toml. Absent before its first sign-in, and for every other engine. */
  kimiRegion?: KimiRegion;
  /** `cxa1_` and the first 8 hex digits of the account's fingerprint. Absent until the runner has
   *  read one for this account, and for engines that report none. Two accounts showing the same one
   *  are the same account. */
  fingerprintPrefix?: string;
  /** When this signed-in account's login lapses, ISO 8601: the CLI's own expiry for it (Claude Code's
   *  refreshTokenExpiresAt, which the CLI warns about three days ahead). Absent where the CLI recorded
   *  none, for an account not signed in, and for every engine but Claude Code. */
  loginExpiresAt?: string;
  /** Claude Code on macOS only, beside an `unknown` auth: the machine's login Keychain refused to be
   *  read (locked, or behind a dialog no one answered), so the sign-in check could not see a login kept
   *  there. Not a sign-out. */
  keychainUnreadable?: true;
  /** Claude Code only: this added slot holds the account that was the Default before a Set as default
   *  moved it here. Served by Orbit, never reported. Unless the owner renamed it, it has no `name`, and
   *  is called by `email`, else "Former default" (runnerAccountCopy formerDefaultAccountName). */
  formerDefault?: boolean;
  /** With `formerDefault`: the account's email as Claude reported it at the swap. Absent where none was
   *  known. */
  email?: string;
}

/**
 * The updater's last word on one engine, reported alongside its health.
 *
 * Orbit updates these CLIs itself, every 30 min. That is invisible without this: a version string alone
 * can't say whether it is the newest one, so the useful question is not "which version is this"
 * but "is this machine still being kept current" — which the runner answers by asking each
 * engine's release feed what is published and comparing it against the binary on disk.
 */
/** The engine update warnings dismissed on a runner, by engine: the `update.latest` each was
 *  dismissed against (POST /runners/:id/engines/:engine/update-warning/dismiss). Every client hides
 *  that engine's update warning while this equals the engine's current `update.latest`; a newer
 *  release brings it back. Stored on the runner, so it holds for everyone on the account. */
export type RunnerEngineUpdateDismissals = Partial<Record<ReportedEngine, string>>;

/**
 * Fix with an agent (POST /runners/:id/attention/:kind/fix): the machine-side warnings a press hands to
 * an agent on that machine. `engineNotUpdating`, `installFailed` and `sandboxMissing` name an engine;
 * `cannotSelfUpdate` (the runner can't update itself, or its updates are turned off) is the runner's own,
 * and so is `engineUpdateFailed` (an Update engines run whose report has failed lines, whichever engines
 * they name). `sandboxMissing` is the engine's own prerequisite a session's transcript caught (Codex
 * without bubblewrap on PATH).
 */
export type RunnerAttentionFixKind =
  | 'engineNotUpdating'
  | 'cannotSelfUpdate'
  | 'installFailed'
  | 'engineUpdateFailed'
  | 'sandboxMissing';

/** Why no agent can start on a machine: it is offline, no workspace runs on it, or the engine its
 *  most recently used workspace runs on is signed out there. */
export type RunnerAgentFixBlockedCode = 'offline' | 'noWorkspace' | 'engineSignedOut';

/** An agent already at work on one warning: the session a press started, while it is open. */
export interface RunnerAgentFixing {
  kind: RunnerAttentionFixKind;
  /** The engine for `engineNotUpdating`, `installFailed` and `sandboxMissing`; null for
   *  `cannotSelfUpdate` and `engineUpdateFailed`. */
  engine: ReportedEngine | null;
  sessionId: string;
  workspaceId: string;
  workspaceName: string;
}

/** The latest agent a warning was handed to once its session is over. A transcript row is history,
 *  so it shows what was done about it instead of offering a second agent; the session stays openable. */
export interface RunnerAgentFixHandled {
  kind: RunnerAttentionFixKind;
  engine: ReportedEngine | null;
  sessionId: string;
  workspaceId: string;
  workspaceName: string;
  /** How that session ended. */
  status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
}

/**
 * Where a press of Fix with an agent on this runner starts its session, or why it can't, as GET /runners
 * reports it on each runner (`agentFix`). The same answer the fix endpoint acts on, so every client
 * disables the button with the line the endpoint would refuse with.
 */
export interface RunnerAgentFix {
  /** The workspace on this machine used most recently; null when none runs here. */
  workspaceId: string | null;
  workspaceName: string | null;
  /** The engine that workspace's next session starts on, and its name ("Claude Code"). */
  engine: string | null;
  engineName: string | null;
  /** Null when a press can start a session. `message` is the line a client shows in place of it. */
  blocked: { code: RunnerAgentFixBlockedCode; message: string } | null;
  /** The warnings an agent is fixing now, each with its open session. */
  fixing: RunnerAgentFixing[];
  /** The warnings whose latest agent session is over, each with how it ended. */
  handled: RunnerAgentFixHandled[];
}

/** POST /runners/:id/attention/:kind/fix body. */
export interface RunnerAttentionFixRequest {
  /** Required for `engineNotUpdating`, `installFailed` and `sandboxMissing`. */
  engine?: ReportedEngine;
  /** `cannotSelfUpdate` only: the newest runner release the client knows of (it reads dl/version.json),
   *  quoted in the agent's first message. */
  latest?: string;
}

/** What the fix endpoint answers with: the session it started. */
export interface RunnerAttentionFixResult {
  sessionId: string;
  workspaceId: string;
  workspaceName: string;
  title: string;
}

export interface RunnerEngineUpdate {
  /** `updated` — a newer version actually landed on this machine.
   *  `checked` — Orbit asked and there was nothing to fetch.
   *  `failed` — it ran and errored; `message` is the machine's own words.
   *  `skipped` — Orbit deliberately won't touch this install; `message` says why.
   *  `ok` is the pre-split value, still sent by runners that haven't self-updated yet.
   *
   *  `updated` and `checked` were one word until finding nothing to do was taken as proof the
   *  update path works. It isn't: a machine that can no longer download anything answers
   *  "nothing to fetch" on every pass where no release ships, and reads healthy right up until one does. */
  status: 'updated' | 'checked' | 'failed' | 'skipped' | 'ok';
  /** ISO time of the attempt this describes. */
  at: string;
  /** ISO time of the last attempt that succeeded, kept across later failures. Absent if one
   *  never has — which is a louder fact than a recent failure, not a quieter one. */
  okAt?: string;
  /** ISO time a newer version last actually landed. Unlike `okAt`, a pass that found nothing to
   *  do cannot set it. */
  updatedAt?: string;
  /** Newest version the runner could see published. Absent until one probe succeeds. */
  latest?: string;
  /** ISO time this machine was first seen behind `latest`, cleared the moment it catches up.
   *
   *  The alarm is built on this rather than on `okAt`, because it is the only reading taken on
   *  the binary itself: an engine drifts whether its updater errors nightly, is skipped every
   *  pass for being busy, or exits 0 while writing to a copy nothing execs. */
  behindSince?: string;
  message?: string;
  /** The last update left this engine unable to start, and the runner could not reinstall it or put
   *  the previous version back (src/runner-go/engine_repair.go). Every session on it fails until it
   *  is reinstalled; the runner stops sending it once the engine starts again. */
  broken?: boolean;
}

/**
 * Control plane → runner: install one engine CLI on the runner's own machine.
 *
 * Same shape as the sign-in relay: parked on the runner row, redelivered every heartbeat until
 * the runner's status report moves the server on, so acting on it must be idempotent.
 *
 * Distinct from the runner's on-demand install (ensureEngine), which only ever runs for a machine
 * that consented at register time. Pressing Install in the browser IS that consent, for one
 * engine on one machine, so this path does not consult that flag.
 */
export interface InstallCommand {
  /** Absent only for `mode: 'update'`, which is about every engine on the machine. */
  engine?: InstallEngine;
  /** Identifies this install, so the runner can tell a redelivered request from a new one. */
  attempt?: string;
  /** `update` reuses this one relay slot to update every engine already on the machine instead
   *  of installing one. Both drive a package manager against that machine's single global
   *  prefix, so they share a slot rather than racing. Absent → `install`, which is what an
   *  older runner reads it as. */
  mode?: RelayMode;
}

/** What the engine relay is doing with its one slot: installing a named CLI, or updating them all. */
export type RelayMode = 'install' | 'update';

/** Runner → control plane: progress of an engine install. */
export interface InstallResult {
  status: 'installing' | 'done' | 'failed';
  /** The installer being run, so the UI can show it and offer it as a manual fallback. */
  command?: string;
  /** For `failed`: what the machine said, plus the alternative command to try by hand. */
  message?: string;
}

/** Browser-facing view of a runner's engine relay, for the row or card that drives it. */
export interface RunnerInstallState {
  status: 'pending' | 'installing' | 'done' | 'failed' | null;
  /** Which engine is being installed; null when nothing is in flight, and for `update`, which
   *  is the whole machine's business rather than one row's. */
  engine: InstallEngine | null;
  command: string | null;
  message: string | null;
  /** Which of the two jobs the slot is running. Null when nothing is in flight; `install` on a
   *  row written before updates shared this relay. */
  mode: RelayMode | null;
}

/** Browser-facing view of a runner's sign-in relay, for the card that drives it. */
export interface RunnerLoginState {
  status: 'pending' | 'awaiting_code' | 'awaiting_approval' | 'done' | 'failed' | null;
  /** Which engine this relay is signing in; null when nothing is in flight. */
  engine: LoginEngine | null;
  /** The sign-in page while one is waiting; with `failed`, the page to open before trying again, if any. */
  url: string | null;
  /** Set with `awaiting_approval`: the code to enter on the page at `url`. */
  userCode: string | null;
  message: string | null;
  /** The Codex account this relay is signing in (`default` or a slot id); null for one that
   *  names none — the runner's own login — and for a new account until the runner reports the
   *  slot it added. */
  account?: string | null;
  /** When the link at `url` stops working, ISO 8601, as the runner reported it (LoginResult.expiresAt):
   *  what a client counts down from. Present only while a sign-in is waiting on a link that has one. */
  expiresAt?: string;
  /** Why a `failed` sign-in failed, when a client answers it differently (LoginResult.reason).
   *  Present only on such a failure. */
  reason?: LoginFailureReason;
  /** The owner's Use the runner's browser for this attempt: `requested` until the runner answers, then its answer
   *  (LoginResult.browser). Present only while a sign-in is waiting on its link and the owner asked for it. */
  browser?: LoginBrowserState;
  /** When a `done` sign-in attempt started, ISO 8601, as the server recorded it (`Runner.loginAt`).
   *  Lets a session card tell a sign-in finished after its failure from an older one left on the runner. */
  at?: string;
}

/** Why a sign-in failed, when a client answers it differently from any other failure: `expired` is
 *  the sign-in link running out before anyone signed in with it. */
export type LoginFailureReason = 'expired';

/** LoginResult.browser: what a runner did with a LoginCommand `browser`. */
export type LoginBrowserOutcome = 'opened' | 'failed' | 'code-taken';

/** RunnerLoginState.browser: the owner asked, and what the runner answered. */
export type LoginBrowserState = 'requested' | LoginBrowserOutcome;

/** Every LoginFailureReason, for a reader that checks one it is handed. */
export const LOGIN_FAILURE_REASONS: readonly LoginFailureReason[] = ['expired'];

/** Every LoginBrowserOutcome a runner may report, for a control plane to keep only these. */
export const LOGIN_BROWSER_OUTCOMES: readonly LoginBrowserOutcome[] = ['opened', 'failed', 'code-taken'];

/** Every LoginBrowserState a sign-in may be in. */
export const LOGIN_BROWSER_STATES: readonly LoginBrowserState[] = ['requested', ...LOGIN_BROWSER_OUTCOMES];

/** `code` of the 409 a new session gets when its engine is signed out on an online runner. */
export const ENGINE_SIGNED_OUT = 'ENGINE_SIGNED_OUT';

/**
 * The 409 body of a session create refused because the engine that would run it is signed out on
 * the runner it is bound for. An availability refusal: signing in clears it, nothing else changes.
 */
export interface EngineSignedOutRefusal {
  code: typeof ENGINE_SIGNED_OUT;
  message: string;
  /** The runtime that would have run the session. */
  engine: string;
  /** The runner it is bound for. */
  runnerId: string;
  /** The sign-in that clears it, when Orbit can start one from the browser: `POST
   *  /runners/:runnerId/login` with this body. Set for Antigravity's Google sign-in on a runner that
   *  can do it; absent otherwise, and the message names what can be done instead. */
  signIn?: { engine: LoginEngine };
}

/**
 * Browser-facing view of a runner's account-removal relay, for the row that asked for one.
 *
 * Nothing about the account itself is here — only which slot is going, and what the machine said.
 */
export interface RunnerAccountRemoveState {
  /** The engine whose account store the removal is about (`codex` on a row written before
   *  accounts-per-engine). */
  engine: LoginEngine;
  /** The slot being removed, or null when nothing is in flight. `default` in the answer to removing
   *  Default, which is removed from Orbit alone: `done` at once, never relayed to the runner; and on a
   *  sign-out of Default (`POST /runners/:id/accounts/:engine/default/sign-out`), which is relayed —
   *  so a relayed state naming `default` is always a sign-out. */
  account: string | null;
  status: 'pending' | 'done' | 'failed' | null;
  /** The machine's own words when it failed: the account is in use by a session, the runner is too
   *  old to remove accounts at all, or the directory would not go away. */
  message: string | null;
  /** With `failed` because the account is in use: the sessions the machine named as running in it,
   *  as far as the viewer can see them, oldest first. Absent otherwise (and from an older server),
   *  and then `message` alone says what happened. */
  sessions?: RunnerAccountRemoveSession[];
  /** With `pending`: how many sessions the removal moved to another account and is waiting on to leave
   *  it — one between turns at once, one in a turn when that turn ends. Absent while it waits on none
   *  (and from an older server). */
  moving?: number;
}

/**
 * An engine login a member has on a team's runner, as the team's admins see it (docs/team-design.md §6.2): that it is
 * there, and whose it is. `member` is null for one of somebody who left the team, until the runner has signed it out.
 */
export interface RunnerMemberLogin {
  engine: LoginEngine;
  member: { id: string; name: string } | null;
  /** ISO 8601. */
  signedInAt: string;
}

/** A session that keeps an account from being removed: what the runner's page lists and opens. */
export interface RunnerAccountRemoveSession {
  id: string;
  title: string;
  status: RunStatus;
}

/** @deprecated Codex's name for the same state; read RunnerAccountRemoveState, whose `engine` says
 *  which account store it is about. */
export type RunnerCodexAccountRemoveState = RunnerAccountRemoveState;

/**
 * Browser-facing view of a runner's Set as default relay for Claude Code (docs/claude-default-swap-contract.md §5):
 * which added account is becoming the Default, and where that stands.
 */
export interface RunnerClaudeAccountSwapState {
  /** The added account being made the Default, or null when nothing was asked. */
  account: string | null;
  status: 'pending' | 'done' | 'failed' | null;
  /** The reason it failed; null otherwise. */
  message: string | null;
  /** With `pending`: the sessions with a turn in progress the swap waits on ("waiting for N sessions to
   *  finish their turns"), as far as the viewer can see them. Empty otherwise. */
  waitingOn: RunnerAccountRemoveSession[];
  /** With `pending`: Claude processes on either folder that are not Orbit sessions. Empty otherwise. */
  foreignProcesses: ClaudeAccountSwapForeignProcess[];
}

/** Control plane → runner: merge one session's worktree branch into a target branch. */
export interface MergeCommand {
  sessionId: string;
  /** Unique queued attempt; echoed by the runner result to prevent ABA. */
  operationId: string;
  /** Runner-process owner authorized to execute this attempt. */
  leaseOwner: string;
  /** The session's worktree branch, e.g. orbit/<slug>-<hash>. */
  branch: string;
  /** The session agent's workDir; the runner resolves the repo root from it. */
  workDir: string;
  /** The branch to merge INTO. Absent/empty → the runner auto-detects main, else master
   *  (the original behavior). Set when the user picked a non-default target from the
   *  status bar's branch dropdown. */
  targetBranch?: string;
  /** The owner asked for a `targetBranch` the runner has not reported: when origin has no such
   *  branch either, the runner creates it from main (else master) instead of refusing. */
  createTarget?: true;
  /** The commit the session's branch forked from (`session.baseSha`), so the runner replays
   *  only the session's own commits onto the target instead of everything the branch carries
   *  ahead of it. The runner keeps this in a local ref while the checkout is alive, but drops
   *  it when the checkout is torn down — which is exactly when most merges are requested, so
   *  the record has to come from here. Absent → the runner replays `<target>..<branch>` as
   *  before. */
  baseSha?: string;
  /** `[K6]` §7: the commit the task's accepted checkpoint verified. When set, the runner refuses to
   *  merge a branch whose tip is anything else (`BRANCH_TIP_MISMATCH`) — the commits after a
   *  verified one carry no test evidence. Absent for work that is not under convergence
   *  management, which is almost every merge; the tip is then whatever the branch says. */
  requiredSourceSha?: string;
  /** The commit of `branch` to merge instead of its tip: the one a merge that waited its turn was queued with. Later
   *  commits stay on the branch, and a commit that is not on it is refused. Sent only to a runner that declared
   *  `merge-pinned-commit/v1`; any other is sent it as `requiredSourceSha`, and so merges it only while it is the tip. */
  pinnedSourceSha?: string;
  recoveryAction?: import('./mergeRecovery').MergeRecoveryAction;
  recovery?: import('./mergeRecovery').MergeRecovery;
  check?: { command: string; timeoutSeconds: number };
  /** How this merge reaches its target (docs/design/protected-branch-landing.md §3, §4.6). Sent only to a runner
   *  that declared `session-merge-pull-request/v1`; absent, the runner pushes the target as it always did. */
  landVia?: import('./pull-request-landing').LandVia;
  /** With `landVia` PULL_REQUEST or PUSH_AS_ME: `refs/heads/orbit/land/<session id>`, the branch the replayed tip
   *  goes to when GitHub refuses the target because of the branch's rules. */
  landingRef?: string;
  /** The commit Orbit last pushed to `landingRef`, for the push's lease; absent when Orbit has pushed none. */
  landingRefSha?: string;
  /** The session already has an open Orbit pull request for this target: push only the landing branch. */
  pullRequestOpen?: true;
}

/** Control plane → runner: commit a live session's uncommitted worktree changes onto its
 *  branch. The runner locates the checkout from the session id (its per-session worktree
 *  dir); `branch` is for logging only. */
export interface CommitCommand {
  sessionId: string;
  /** Unique queued attempt; echoed by the runner result to prevent ABA. */
  operationId: string;
  /** Runner-process owner authorized to execute this attempt. */
  leaseOwner: string;
  /** The session's worktree branch, e.g. orbit/<slug>-<hash>. */
  branch: string;
}

export interface ArtifactCommand {
  requestId: string;
  sessionId: string;
  path: string;
  /** A changed file relative to this session's worktree; absent for legacy absolute paths. */
  source?: 'worktree';
}

// ─────────────────────────────── SubAgents ───────────────────────────────
// docs/subagent-design.md §5.1, §6.1: a parent session's `mcp__orbit__delegate` call, run by the runner
// in the parent's cwd. POST /runner/sessions/:id/subagents opens one, PATCH …/subagents/:runId ends it.

export const SUBAGENT_RUN_STATUSES = ['RUNNING', 'DONE', 'FAILED', 'INTERRUPTED', 'STOPPED'] as const;
export type SubagentRunStatus = (typeof SUBAGENT_RUN_STATUSES)[number];

export type SubagentSize = 'S' | 'M' | 'L' | 'XL';

/** Where a SubAgent run's level came from; `not-routed` until routing is on (§8 P1). */
export type SubagentTierSource =
  'not-routed' | 'named-model' | 'definition-model' | 'size' | 'definition-size' | 'type-default';

/**
 * The router's record of one choice (`subagent_run.decision`, docs/subagent-design.md §4.1, §4.2). Reasons are
 * English. `applied` is true since routing applies (§8 P3): the SubAgent runs on the engine, provider and model
 * this names. Rows written while routing was in shadow (§8 P2) have it false: they ran on `runModel`, the parent's.
 */
export interface SubagentDecision {
  level: SubagentSize | null;
  tierSource: SubagentTierSource;
  optimizeFor: string | null;
  /** Null when no candidate was left in the tier. */
  engine: string | null;
  provider: string | null;
  model: string | null;
  effort: string | null;
  reasons: string[];
  /** Candidates that were dropped, each with why. A null model: the whole provider or engine went. `below`: its own
   *  tier, on one dropped only for being more than one tier below the asked tier (§4.2). */
  candidates: Array<{
    provider: string; engine: string | null; model: string | null; effort: string | null; reason: string; below?: SubagentSize;
  }>;
  policyVersion: string;
  /** The rest of the tier's pool after the pick, ranked: where a run whose account hit its limit moves next
   *  (§4.3). Absent on older rows; empty when the model was named rather than routed. */
  fallbacks?: SubagentCandidateTarget[];
  /** Whether the SubAgent runs on what this names. */
  applied: boolean;
  /** What it runs on now, when that is not the pick: the parent's model on a shadow row, or the candidate a
   *  limit moved it to (§4.3). Absent otherwise and on older rows. */
  runModel?: string | null;
  runEffort?: string | null;
  /** Where the tier or model came from, in a few words: the Why line's first clause. Absent on older rows. */
  tierNote?: string;
  /** Why the pick, in a few words: its billing and headroom. Absent for a named model and on older rows. */
  note?: string;
  /** One short line per move after a usage limit or capacity (§4.3), e.g. `Moved to glm-5 after …`. */
  moves?: string[];
  /** The Claude account the pick runs on, when routing chose one of the runner's several (§4.2). Absent otherwise. */
  account?: string;
  /** The workspace a remote SubAgent runs on (§10.1) and why it was chosen. Absent for one on the parent's machine. */
  workspace?: SubagentWorkspaceChoice;
  /** The definition's read-only flag, as the start sent it, which the block marks `Read-only`. Absent on older rows. */
  readonly?: boolean;
}

/** Where a remote SubAgent runs (docs/subagent-design.md §10.1): another workspace of the owner's account. */
export interface SubagentWorkspaceChoice {
  /** The workspace's id, as the runner has it (a UUID). */
  id: string;
  name: string;
  /** How it was chosen, English: named by the call, or the capabilities it was asked to have. */
  reason: string;
}

/** One engine, provider, model and effort a SubAgent may run on. */
export interface SubagentCandidateTarget {
  engine: string;
  provider: string;
  model: string;
  effort: string | null;
  /** Its billing and headroom in a few words, as the Why line says it. */
  note?: string;
  /** A fallback's own tier, null for an untiered default model; absent on the pick and on decisions before
   *  p4-every-provider-2. Never on an attempt. */
  level?: SubagentSize | null;
  /** The Claude account it runs on, when routing chose one of the runner's several (p11-account-per-model-1): the
   *  child's exec is built on it. Absent where the provider has one account, and on older decisions. */
  account?: string;
}

/** How one attempt of a SubAgent run ended: still running, a failure it moved on from (a usage limit, capacity, a
 *  failed login, an account that needed action or denied the use, or an unclassified refusal before it started:
 *  docs/routing-account-health-design.md §7.3), or the run's end. */
export type SubagentAttemptOutcome =
  | 'RUNNING' | 'USAGE_LIMIT' | 'AT_CAPACITY' | 'AUTH_FAILED' | 'ACCOUNT_ACTION_REQUIRED' | 'ACCESS_DENIED' | 'ADMISSION_FAILED'
  | Exclude<SubagentRunStatus, 'RUNNING'>;

/** One entry of `subagent_run.attempts`: a child process the run started, in order (§4.3). */
export interface SubagentAttempt extends SubagentCandidateTarget {
  attempt: number;
  outcome: SubagentAttemptOutcome;
  /** The engine's own words, for an attempt that hit a limit; truncated. */
  error?: string;
  /** The Claude account its child ran on (the account slot the runner's CLAUDE_CONFIG_DIR names). A resume runs on
   *  it again and account health judges a failure under it. Absent on older rows and on other engines. */
  account?: string;
  /** The account of an account pool it ran on, chosen for this SubAgent alone: never written onto the parent
   *  session, whose own pool member stays as it was. A Claude pool's member provider, or a Codex pool's ChatGPT
   *  account or API key. */
  poolMember?:
    | { providerId: string; label: string }
    | { accountId: string; label: string }
    | { keyId: string; label: string };
  startedAt: string;
  endedAt?: string;
  /** When this attempt's child was spawned in another mode than the one it asked for: the mode asked for, the mode
   *  it was spawned in, and why (CLAIM_PERMISSION_MODE_SUBSTITUTION_REASONS). Absent otherwise. */
  permissionModeSubstitution?: {
    requestedMode: string;
    mode: string;
    reason: ClaimPermissionModeSubstitutionReason;
  };
}

/** The runner's ask for the next candidate after a child failed on a usage limit or capacity (§4.3). */
export interface SubagentFallbackRequest {
  /** The child's failure, in the engine's own words. Refused unless it reads as a usage-limit, capacity or login error. */
  error: string;
  /** The child's failure as its engine adapter classified it (§5.1); absent from older runners or when unclassified. */
  failure?: RunFailure;
  /** True when the child ended before its engine produced any reply, tool call or billed token (§5.2). */
  admission?: boolean;
  /** The definition's read-only flag and permission mode, as the start sent them. */
  readonly?: boolean;
  permissionMode?: string;
}

/** Where the run goes next: its new attempt, the reason added to its Why, and how to run the child there. */
export interface SubagentFallbackResponse {
  runId: string;
  attempt: number;
  reason: string;
  decision: SubagentDecision;
  exec: AgentExecConfig;
}

/** A RUNNING SubAgent run currently waiting in a runner's FIFO slot queue before starting. */
export interface SubagentSlotWait {
  /** The runner's display name (or workspace name) holding the queue. */
  runnerName: string | null;
  /** Currently occupied slots on that runner (active turns + bg jobs + executing SubAgents). */
  active: number;
  /** The runner's maxConcurrent limit. */
  limit: number;
  /** 1-based FIFO position in the runner's subagent queue; null when position is not yet known. */
  position: number | null;
  /** Total SubAgents currently queued on that runner (at least 1 when queued). */
  queuedTotal: number;
  /** ISO timestamp when the run entered the queue (the run's createdAt). */
  since: string;
}

/**
 * One SubAgent run as a client reads it (`GET /sessions/:id/subagents`), keyed by the `delegate` call it
 * belongs to: what the transcript's SubAgent block shows beside the call — tier, model, Why, time and cost.
 */
export interface SubagentRunView {
  /** The run's public id (base62): matches the launch receipt's `runId`, `background_task.subagentRunId`,
   *  and the `<orbit-subagent-finished>` wake block, so clients can match rows whose `toolUseId` was a
   *  fallback `delegate_*` id back to their transcript `delegate` call. Absent from older servers. */
  runId?: string;
  /** The `delegate` call's tool_use id. */
  toolUseId: string;
  type: string;
  background: boolean;
  status: SubagentRunStatus;
  level: SubagentSize | null;
  /** The model it runs on, and how the runner's catalogue names it (the id itself when it does not). */
  model: string | null;
  modelLabel: string | null;
  effort: string | null;
  /** The router's full reasons, English: what the Why line's list opens to. */
  reasons: string[];
  /** The Why line itself, one clause per part: where the tier came from, the pick and why, any move, and how
   *  many candidates were removed — each provider named once. Null on rows from before it was kept, whose
   *  Why is their reasons. */
  why: string | null;
  /** Every candidate the router removed, with its reason: the rest of what the Why line's list opens to. */
  removed: Array<{ provider: string; engine: string | null; model: string | null; effort: string | null; reason: string }>;
  costUsd: number;
  /** What it handed back, truncated: the result of a background run, whose call only returned its receipt. */
  resultSummary: string | null;
  /** The workspace a remote SubAgent ran on, which the block names as `on <workspace>`; null on the parent's machine. */
  workspaceName: string | null;
  /** The machine a remote run went to, by its display name: sent only when that workspace has several
   *  machines, where it is what the reader needs to tell the runs apart. Absent from older servers. */
  machineName?: string;
  /** The target of a published cross-machine checkpoint and the commit returned by a completed writer. */
  targetMachineName?: string;
  syncBaseSha?: string;
  syncResultSha?: string;
  /** The `delegate` call's description, which the session's list of Agents names each run by. Null on older rows. */
  description: string | null;
  /** The engine it runs on now (`claude`, `codex`, …): its last attempt's, else the pick's. Null on a shadow row,
   *  which runs on the parent's engine, and when no candidate was left. */
  engine: string | null;
  /** The definition is read-only: the child could read the repository but not write it. */
  readonly: boolean;
  /** Paths the child's edit tools wrote, as the runner collected them; empty while it runs and for a read-only run. */
  changedFiles: string[];
  /** The Orbit workflow this run is a call of (docs/subagent-workflow-design.md §5.2): the `id` of its
   *  `WorkflowRunView`. Such a run's `toolUseId` is `<the workflow call's tool_use id>#<callIndex>`. Null, as are
   *  the three below, on a `delegate` call's run. */
  workflowRunId: string | null;
  /** The call's place in the script, numbered from 0 in the order the script made its `agent()` calls. */
  callIndex: number | null;
  /** The `agent()` call's `label` and `phase`, as the script gave them; null when it gave none. */
  label: string | null;
  phase: string | null;
  createdAt: string;
  /** When execution actually started (claimedAt for remote runs, or when a queued local run got a slot).
   *  Absent or null on older rows and while still waiting for a slot. */
  startedAt?: string | null;
  endedAt: string | null;
  /** Non-null while status === 'RUNNING' and the run is waiting for a free slot in the runner's FIFO pool. */
  slotWait?: SubagentSlotWait | null;
}

/**
 * One Orbit workflow as a client reads it (`GET /sessions/:id/workflows`, docs/subagent-workflow-design.md §5.1),
 * keyed by the `mcp__orbit__workflow` call it belongs to. Its calls are SubAgent runs (`GET /sessions/:id/subagents`)
 * whose `workflowRunId` is this `id`.
 */
export interface WorkflowRunView {
  id: string;
  /** The `mcp__orbit__workflow` call's tool_use id. */
  toolUseId: string;
  /** The script's `meta`: its name, description and phase titles, in the script's order. */
  name: string;
  description: string | null;
  phases: string[];
  status: SubagentRunStatus;
  /** Calls that finished, and calls that ended any other way. While the workflow runs they and `costUsd` are
   *  counted from its calls' runs; once it has ended they are what the runner reported for the whole script. */
  callsDone: number;
  callsFailed: number;
  costUsd: number;
  /** The cost limit the call set; null when it set none, the default: the workflow has no limit. */
  maxCostUsd: number | null;
  /** Why it did not finish, truncated: the script's error, or what interrupted or stopped it. Null while it runs
   *  and when it finished. */
  error: string | null;
  createdAt: string;
  endedAt: string | null;
}

/** A SubAgents report row's tier: the pick's, `named` when the call or its definition named the model, `not-routed`
 *  when smart model selection was off. */
export type SubagentReportTier = SubagentSize | 'named' | 'not-routed';

/**
 * One row of the routing report's SubAgents view (`GET /tasks/model-routing/report/subagents`, docs/subagent-design.md
 * §7, board docs/mocks/subagent-workflow/08-report.html): the SubAgent runs routed at one tier onto one provider and
 * model, workflow calls included. A run counts under the pick its decision recorded, wherever a usage limit moved it.
 */
export interface SubagentReportGroup {
  tier: SubagentReportTier;
  /** The pick's provider slug, and its name on the account (the slug when it has none). Null when no candidate was left. */
  provider: string | null;
  providerLabel: string | null;
  /** The pick's model, and how the owner's tables name it (the id when they do not). Null when no candidate was left. */
  model: string | null;
  modelLabel: string | null;
  runs: number;
  /** Of `runs`, calls of an Orbit workflow: the Workflows view's calls are these. */
  workflowCalls: number;
  /** Runs that have ended, and of them those that finished (DONE). */
  ended: number;
  done: number;
  /** What the runs reported; a subscription that reports no price adds 0. */
  costUsd: number;
  /** Runs that moved on to the next candidate after a usage limit, capacity or a failed login. */
  movedOn: number;
  /** Runs whose tier was their type's default: the call gave no size, and its definition none. */
  noSize: number;
}

/**
 * One row of the routing report's Workflows view: the runs of the Orbit workflows of one name (`meta.name`). Their
 * calls are SubAgent runs, so the SubAgents view counts them too.
 */
export interface WorkflowReportGroup {
  name: string;
  /** The newest description its runs gave; null when none gave one. */
  description: string | null;
  runs: number;
  /** Of `runs`, those still running. */
  running: number;
  calls: number;
  /** Calls that ended without finishing: failed, interrupted or stopped. */
  failedCalls: number;
  /** What its calls reported. */
  costUsd: number;
  /** The median time its ended runs took, in milliseconds; null while none has ended. */
  durationP50Ms: number | null;
}

/** `GET /tasks/model-routing/report/subagents?since=&agentId=`: the routing report's SubAgents and Workflows views. */
export interface SubagentRoutingReport {
  subagents: SubagentReportGroup[];
  workflows: WorkflowReportGroup[];
}

/** What the runner sends when the parent model calls `delegate` (§5.1 step 2). */
export interface SubagentRunCreateRequest {
  /** The `delegate` call's tool_use id. A retry with the same id answers with the run it opened. */
  toolUseId: string;
  /** `explore` | `general` | a definition file's name. */
  type: string;
  /** `builtin`, or the path of the definition file `type` was read from. */
  definitionSource: string;
  background?: boolean;
  /** The parent's judgement of the work's size. */
  size?: SubagentSize;
  sizeReason?: string;
  /** A model the parent named. */
  model?: string;
  /** The definition's own `model` and size, when it has them. */
  definitionModel?: string;
  definitionSize?: SubagentSize;
  /** The definition is read-only: the child runs in plan mode. */
  readonly?: boolean;
  /** The definition's own permission mode. Never wider than the parent's (403
   *  PERMISSION_MODE_WIDER_THAN_SESSION); left out, the child runs in the parent's mode. */
  permissionMode?: string;
  /** The delegate call's description, which the wake for the run's end names. */
  description?: string;
  /** A workspace to run on, by name (§10.1 row 1): any workspace of the owner's account, in its own repository. */
  workspace?: string;
  /** An attached machine's name or id. Not with workspace or needs. */
  machine?: string;
  /** Runner capabilities the work needs, e.g. `os:darwin` (§10.1 row 2): the call's and its definition's. */
  needs?: string[];
  /** The brief. Sent for a call that may run remotely: the target runner needs it, the parent's machine has it. */
  prompt?: string;
  /** A finished remote run of this session to continue (§10.2): the new run goes to the workspace and runner that
   *  ran it, whose runner continues its conversation. Not with `machine`, `workspace` or `needs`. */
  resumeOf?: string;
}

export interface SubagentRunCreateResponse {
  runId: string;
  status: SubagentRunStatus;
  decision: SubagentDecision;
  /** How to run the child: the same shape a session claim hands the runner. */
  exec: AgentExecConfig;
}

/**
 * The answer for a delegate call that runs on another machine: no `exec`, because the parent's machine
 * runs nothing and the target's credential never reaches it. The parent reads the run's events from
 * `GET /runner/sessions/:id/subagents/:runId/events` and its end from the run.
 */
export interface SubagentRemoteRunCreateResponse {
  runId: string;
  status: SubagentRunStatus;
  decision: SubagentDecision;
  remote: { workspaceId: string; workspaceName: string; targetWorkspaceMachineId?: string; syncRef?: string; syncBaseSha?: string };
}

/** A remote SubAgent run as its target runner claims it (§10.2): what to run, where, and how. */
export interface RemoteSubagentClaim {
  runId: string;
  /** The parent session; events and cards of the run are written under it. */
  sessionId: string;
  /** The delegate call: the parent's events nest under it. */
  toolUseId: string;
  workspaceId: string;
  targetWorkspaceMachineId?: string;
  syncRef?: string;
  syncBaseSha?: string;
  readonly?: boolean;
  /** The target workspace's work dir, which the runner makes a temporary detached worktree of, or runs in with `inPlace`. */
  workDir: string | null;
  /** A read-only run in a work dir that is not a git repository: the child runs in the work dir itself, read-only, with
   *  no worktree made or removed (§10.2). */
  inPlace: boolean;
  type: string;
  definitionSource: string;
  description: string | null;
  background: boolean;
  prompt: string;
  /** How to run the child: the target workspace's own default engine and model, as a session claim hands it. */
  exec: AgentExecConfig;
  /** The parent session's permission mode, which a read-only child's requests are answered by (§5.3); null from a
   *  server that did not send it, when the runner reads the child's own mode instead. */
  parentPermissionMode: string | null;
  /** The earlier run of this runner whose conversation this one continues, or null for a new conversation. */
  resumeOf: string | null;
  /** The target machine's own logins not the requester's, cf. ClaimedSession.noMachineLogin and noMachineSetup. */
  noMachineLogin?: boolean;
  noMachineSetup?: boolean;
}

/** One child event the target runner relays (§10.3), numbered by the run from 1. */
export interface RemoteSubagentEvent {
  seq: number;
  type: string;
  payload: Record<string, unknown>;
}

export interface RemoteSubagentEventBatch {
  events: RemoteSubagentEvent[];
}

/**
 * The relayed events as the parent's runner reads them, in seq order and already rewritten: nested under the
 * delegate call (`parentToolUseId`), every child tool id prefixed with the run id. The parent's runner emits them
 * into its own stream, which it numbers. `status` is the run's, so a reader knows when no more will come.
 */
export interface RemoteSubagentEventsPage {
  syncResultSha?: string;
  events: RemoteSubagentEvent[];
  status: SubagentRunStatus;
  resultSummary: string | null;
}

/**
 * One model of the Providers page's Tier column (GET /providers/subagent-tiers, docs/subagent-design.md §7):
 * the tiers routeSubagent reads for it. Clients show `levels` joined with " · ", all four as "S–XL by effort",
 * and none as "Not set": a model with no tier ranks after every tiered one (its engine's default model runs then).
 */
export interface ProviderModelTier {
  model: string;
  /** The tiers this model fills, lowest first, at whatever effort each takes. Empty: ranked after tiered models. */
  levels: SubagentSize[];
  /** `catalogue`: the preset or the model tier table. `owner`: set on this page. Null: nobody has. */
  source: 'catalogue' | 'owner' | null;
  /** The owner may set or clear it: a model of a key's own list that the catalogue gives no tier
   *  (PATCH /providers/mine/:providerId/model-tier), or any model of a built-in engine's catalogue
   *  (PATCH /providers/builtin/:slug/model-tier, which overrides the catalogue's tier). */
  editable: boolean;
  /** The model tier table row whose tiers this model takes as a later version (matchCatalogue), by name: its tiers
   *  are unmeasured, so the client reads "<tiers> · Inherits <row> · Unmeasured". Absent on every other model, and on
   *  one the owner tiers. Display only. */
  inheritedFrom?: string;
  /** What performance did to this model's tiers (docs/model-tier-adaptive-design.md §7.6): the tiers it added, or,
   *  when it added none, the ones it took away; lowest first. Absent when performance changed nothing here, on a tier
   *  the owner set, and from an older server. Display only. */
  learned?: ProviderModelTierLearned[];
  /** USD per million output tokens, when known (models.dev); null for a subscription or an unpriced key. */
  outputPricePerMTok: number | null;
  /** How well this model completed work, for display only: routing never reads it (docs/subagent-design.md §7.1).
   *  Pooled over every row of the same `identity`, on any provider or engine. */
  quality: ModelQuality;
  /** Which model this is on any provider or engine (apiserver model-identity.ts): rows with one `key` are one
   *  model, `name` its vendor name (null when none is known). Display only. */
  identity?: { key: string; name: string | null };
}

/** One tier of a model that performance set, which the owner's view marks: "L · learned from 32 runs". */
export interface ProviderModelTierLearned {
  tier: SubagentSize;
  /** The model no longer serves it: "XL removed · learned from 16 runs". Absent on a tier it now serves. */
  removed?: boolean;
  /** The first runs the change rests on. */
  runs: number;
}

/** How far back the Model tiers quality reads, in days. */
export const MODEL_QUALITY_WINDOW_DAYS = 90;
/** A rating this many days old weighs half as much as one made today. */
export const MODEL_QUALITY_HALF_LIFE_DAYS = 30;
/** Fewer ratings than this read as "Not enough ratings": no average is given. */
export const MODEL_QUALITY_MIN_RATINGS = 5;
/** Fewer completed tasks than this read as "Not enough tasks": no rate is given. */
export const MODEL_QUALITY_MIN_TASKS = 10;

/** Who rated a model's SubAgent runs: the parent sessions' own model, and how many of the ratings it gave. */
export interface ModelQualityRater {
  engine: string | null;
  provider: string;
  model: string | null;
  /** The model's name as the owner's tables give it, else its id; null when the parent named no model. */
  label: string | null;
  count: number;
}

/**
 * SubAgent runs on this model in the last MODEL_QUALITY_WINDOW_DAYS days, and how the parents that started them
 * rated them (subagent_rate, 1 to 5). The average weighs each rating by its age (half-life
 * MODEL_QUALITY_HALF_LIFE_DAYS); it is null below MODEL_QUALITY_MIN_RATINGS ratings.
 */
export interface ModelSubagentQuality {
  averageRating: number | null;
  ratedCount: number;
  /** The runs that ended, rated or not. */
  runCount: number;
  /** Most ratings first. */
  raters: ModelQualityRater[];
}

/**
 * Tasks whose first run was on this model in the last MODEL_QUALITY_WINDOW_DAYS days and that are done, and how
 * many of them passed first time: one run, never failed, sent back or failed by a verifier. A run that failed for a
 * reason outside the model (a usage limit, a model at capacity, the account, the connection, a fault of Orbit's own, a
 * machine or workspace that cannot run it, a project rule that refused the start) is not counted at all.
 * The rate is null below MODEL_QUALITY_MIN_TASKS.
 */
export interface ModelTaskQuality {
  firstPassRate: number | null;
  firstPassTaskCount: number;
  completedTaskCount: number;
}

export interface ModelQuality {
  subagent: ModelSubagentQuality;
  tasks: ModelTaskQuality;
}

/** POST /runner/sessions/:id/subagents/:runId/rating (subagent_rate): the parent's rating of a run it started. */
export interface SubagentRatingRequest {
  /** 1 = discarded it or had to redo it, 3 = usable after fixes, 5 = used as-is. */
  score: number;
  /** Up to SUBAGENT_RATING_NOTE_MAX characters. */
  note?: string;
}

export const SUBAGENT_RATING_NOTE_MAX = 500;

export interface SubagentRatingResponse {
  runId: string;
  score: number;
  note: string | null;
  ratedAt: string;
  /** The rating parent's own engine, provider and model, as the session ran when it rated. */
  rater: { engine: string | null; provider: string; model: string | null };
  /** A rating this run already had was replaced. */
  replaced: boolean;
}

/** One provider as the SubAgents settings and the Tier column list it, in the owner's provider order. */
export interface ProviderTierRow {
  /** What `UserPreferences.subagentBlockedProviders` names. */
  slug: string;
  label: string;
  kind: 'builtin' | 'key' | 'pool';
  /** A key of the owner's own: the id the tier write takes. Null for anything else. */
  providerId: string | null;
  billing: 'subscription' | 'key';
  models: ProviderModelTier[];
}

export interface SubagentTiersResponse {
  providers: ProviderTierRow[];
}

/** One row of the server's model tier table, as `/admin/model-tiers` answers it
 *  (docs/model-tier-table-design.md §7.1). */
export interface ModelTierTableRow {
  id: string;
  /** The table's one order: within a size the lower position is chosen first. */
  position: number;
  name: string;
  /** The model's spellings as written. */
  ids: string[];
  /** Size → effort, for the sizes the model serves. */
  tiers: Partial<Record<SubagentSize, string>>;
  /** The day (`YYYY-MM-DD`) it was measured against the size benchmarks; null when it never was. */
  measuredOn: string | null;
  addedBy: 'initial' | 'admin' | 'schedule';
  addedById: string | null;
  sourceUrl: string | null;
  updatedAt: string;
  /** The lock: the daily job neither tries nor moves this row (docs/model-tier-adaptive-design.md §7.4). */
  autoLocked: boolean;
  /** The event that locked it; null when it is not locked. */
  lock: ModelTierEvent | null;
  /** The tiers a person last set, while an automatic change is in effect; null when none is. */
  baseTiers: Partial<Record<SubagentSize, string>> | null;
  /** `performance` while an automatic change is in effect: `adjustment` is that change. */
  adjustedBy: 'performance' | null;
  /** The newest applied change that has not been undone; null when there is none. */
  adjustment: ModelTierEvent | null;
  /** Whether Undo reverses `adjustment` now: the row's tiers are still the ones that change left. */
  canUndo: boolean;
  /** Since when the row is benched (routing gives it no run; it can still be chosen by name); null when it is not. */
  benchedAt: string | null;
  /** Only first runs after this count for the row; null when all in the window do. */
  evidenceSince: string | null;
  /** The open tier trial, if any. */
  trial: { tier: SubagentSize; startedAt: string } | null;
  /** Per tier of the row, what the daily job last found; null until its first evaluation. While a trial is open, the
   *  entry at the tier being tried, which the row does not hold, counts the trial's runs. */
  standing: Partial<Record<SubagentSize, ModelTierCellStanding>> | null;
}

/** What the daily job last found of one tier of a row (docs/model-tier-adaptive-design.md §6.7, §7.2). */
export interface ModelTierCellStanding {
  /** Fewer own-tier first runs than the minimum (`below`), in its tier's share (`share`), or shown worse than the
   *  other models of the tier (`worse`). */
  state: 'below' | 'share' | 'worse';
  /** Since when it is in that state. */
  since: string;
  /** Its place in its tier's exploration queue, 1 first; null when it is not in it. */
  queue: number | null;
  /** The part of the queue it stands in, counted with its open runs: owed runs (`below`), or keeping a share (§6.8).
   *  Absent on a cell with no place. */
  part?: 'below' | 'share';
  /** First runs that passed and first runs counted, as they were. */
  passes: number;
  samples: number;
  /** The same two weighted by age: what the rules read. */
  effectivePasses: number;
  effectiveSamples: number;
  /** Runs that have started and have no outcome yet. */
  open: number;
  /** The other models' first runs at the tier, as they were, that the cell was compared with; absent without a bar. */
  bar?: { passes: number; samples: number };
  /** The cell headed its tier's queue for 14 days and got no run while cells behind it did (§6.8). */
  unreached?: boolean;
}

/** What a history entry records: the daily job's decisions, and a person's undo, lock, unlock and put back. */
export type ModelTierEventKind =
  | 'PROMOTE' | 'DEMOTE' | 'BENCH' | 'TRIAL_OPENED' | 'TRIAL_FAILED' | 'TRIAL_NOT_PROVEN' | 'SKIPPED_ENGINES_DISAGREE'
  | 'SHOWN_WORSE' | 'UNDO' | 'LOCK' | 'UNLOCK' | 'PUT_BACK';

/** One entry of a row's history (`model_tier_event`, docs/model-tier-adaptive-design.md §7.2). */
export interface ModelTierEvent {
  id: string;
  /** The row it is about, which it may outlive. */
  tierRowId: string;
  /** The row's name when the entry was written. */
  rowName: string;
  kind: ModelTierEventKind;
  /** The tier added, removed, tried or shown worse; null for a lock or an unlock. */
  tier: SubagentSize | null;
  /** The row's tiers on each side of it. */
  tiersBefore: Partial<Record<SubagentSize, string>>;
  tiersAfter: Partial<Record<SubagentSize, string>>;
  /** The numbers it rests on (ModelTierEventEvidence); null when it has none. */
  evidence: Record<string, unknown> | null;
  /** Null: the daily job. */
  actorId: string | null;
  /** The admin's name; null for the job, and for an account that no longer exists. */
  actorName: string | null;
  undoneAt: string | null;
  undoneById: string | null;
  createdAt: string;
}

/** One side of a comparison as a decision weighed it (docs/model-tier-adaptive-design.md §4). */
export interface ModelTierEvidenceArm {
  rate: number;
  /** The effective size. */
  size: number;
  passWeight: number;
  weight: number;
}

/**
 * The numbers a history entry rests on (§7.2): counts only, never a task or an owner. Each field is optional, since
 * each kind of entry has its own, and a reader shows what is there.
 */
export interface ModelTierEventEvidence {
  /** First runs counted and passed, as they were: the row's and the bar's. */
  rowRuns?: number;
  rowPasses?: number;
  barRuns?: number;
  barPasses?: number;
  /** The same two sides as the rules read them. */
  row?: ModelTierEvidenceArm;
  bar?: ModelTierEvidenceArm;
  /** Row minus bar and its bounds, as fractions, at the one-sided `level`, against `margin`. */
  difference?: number;
  lower?: number;
  upper?: number;
  level?: number;
  margin?: number;
  /** The days the samples come from, and whether older ones weighed less. */
  window?: { from: string; to: string; decayed: boolean };
  /** How many owners' tasks are counted. */
  owners?: number;
  /** Strata as the evidence module names them (`evidence/hint`). */
  strataUsed?: string[];
  strataLeftOut?: string[];
  split?: Array<{ provider: string; engine: string; model: string; runs: number; passes: number }>;
  ruleVersion?: number;
  /** SKIPPED_ENGINES_DISAGREE: the row's results by engine. */
  engines?: Array<{ engine: string; runs: number; passes: number }>;
  /** SHOWN_WORSE: the row's higher tiers, with too few runs of their own, where it ranks last too (§6.10). */
  presumedTiers?: SubagentSize[];
  /** DEMOTE: the tier whose runs showed the row worse, when it is not the top tier removed (too few runs there, §12). */
  readTier?: SubagentSize;
  /** A person's action, a demotion or a bench that ended an open tier trial. */
  endedTrial?: { tier: SubagentSize; startedAt: string };
  /** TRIAL_NOT_PROVEN: what ended the trial: its 50 trial runs, its 60 days, or fewer than 5 trial runs in its first
   *  14 days (`unreached`). */
  endedBy?: 'runs' | 'days' | 'unreached';
}

/** The adaptive tiers' switches and what the daily job last counted (docs/model-tier-adaptive-design.md §7.1). */
export interface ModelTierAdaptiveState {
  /** Adaptive tiers, the main switch. Off: nothing is judged or drawn, and routing uses the table as it stands. */
  enabled: boolean;
  /** Tier trials: off stops that draw and nothing else. */
  tierTrials: boolean;
  /** Own-tier exploration: off stops that draw and nothing else. */
  exploration: boolean;
  /** When the daily job last evaluated; null when it never has. */
  lastEvaluatedAt: string | null;
  /** The version of the rules that evaluation ran under. */
  ruleVersion: number | null;
  /** Each tier's eligible first runs a day, as last counted; null until the first evaluation. */
  eligibleFirstRuns: Partial<Record<SubagentSize, number>> | null;
  /** A tier is explored from this many eligible first runs a day. */
  exploredFromRunsADay: number;
}

/** PATCH /admin/model-tiers/adaptive: the switches to set; one left out stays as it is. */
export interface ModelTierAdaptiveUpdate {
  enabled?: boolean;
  tierTrials?: boolean;
  exploration?: boolean;
}

/** One model id offered now, and the row of the table routing gives it. */
export interface ModelTierOffered {
  model: string;
  offeredBy: Array<{ slug: string; label: string }>;
  /** Null: no row, so no tier. */
  row: { id: string; name: string } | null;
  /** The id is not the row's own: a newer version that inherits it. */
  inherited: boolean;
}

/** GET /admin/model-tiers. */
export interface ModelTiersResponse {
  rows: ModelTierTableRow[];
  onServer: ModelTierOffered[];
  adaptive: ModelTierAdaptiveState;
}

/** POST /admin/model-tiers; PATCH /admin/model-tiers/:id takes any of its fields. */
export interface ModelTierWrite {
  name: string;
  ids: string[];
  tiers: Partial<Record<SubagentSize, string>>;
  measuredOn?: string | null;
}

/** PUT /admin/model-tiers/order: every row's id, in the new order. */
export interface ModelTierOrder {
  ids: string[];
}

/** PATCH /providers/mine/:id/model-tier, or PATCH /providers/builtin/:engine/model-tier: set or clear (null) the
 *  owner's tier for one model of that key, or of that built-in engine's catalogue. */
export interface ProviderModelTierUpdate {
  model: string;
  tier: SubagentSize | null;
}

/**
 * The runner's report when a SubAgent run ends (§5.1 step 5). `RUNNING` with `wake: true` is the one report
 * that does not end it: the foreground call waiting for it stopped waiting, so its end is to wake the parent (§2).
 */
export interface SubagentRunUpdateRequest {
  syncBaseSha?: string;
  syncResultSha?: string;
  /** Parent acknowledgment of a fetched and verified target commit. */
  syncReceivedSha?: string;
  syncFinished?: boolean;
  status: SubagentRunStatus;
  /** The parent is owed a wake when the run ends; the server files it (`<orbit-subagent-finished>`). */
  wake?: boolean;
  /** Local SubAgent left the runner's FIFO slot queue and began executing (with status === 'RUNNING'). */
  started?: boolean;
  /** What was handed back to the parent, truncated by the server. */
  resultSummary?: string;
  /** Paths the child's edit tools wrote, as the runner collected them. */
  changedFiles?: string[];
  /** The child's own spend; added once to the parent session's cost. */
  costUsd?: number;
  usage?: Record<string, unknown>;
  /** A remote run's failed end only: the child's words, its adapter's classification and admission, as the fallback ask
   *  carries them, for account health (docs/subagent-design.md §10.3). */
  error?: string;
  failure?: RunFailure;
  admission?: boolean;
}

export interface SubagentRunUpdateResponse {
  runId: string;
  status: SubagentRunStatus;
  /** False when the run had already ended: nothing was written and no cost was added again. */
  applied: boolean;
}

// ─────────────────────────── Interactive sessions (Route B) ───────────────────────────

/** Where a session moved by handoff came from (ClaimedSession.seedFromRecord), for the note its handoff opens with. */
export interface SessionHandoffSeed {
  /** The workspace it was moved from, by name: its code stayed there. */
  workspace?: string;
  /** Instead of `workspace`, the machine it was switched from within its workspace: its branch came along. */
  machine?: string;
  /** The branch its work was on there; absent when it ran in that workspace's own directory. */
  branch?: string;
  /** The engine it ran on before it was switched to this claim's, by its CLI's name. Alone, the session did not move:
   *  its checkout is as that engine left it. */
  engine?: string;
}

/** An interactive session atomically claimed by its assigned runner via long-poll. */
export interface ClaimedSession {
  sessionId: string;
  title: string;
  /** Local runtime that should drive this session. Omitted by old servers => Claude. */
  provider?: AgentProvider;
  /** First-turn seed (the prompt the session was created with). */
  prompt: string;
  agent: AgentExecConfig;
  /** Project directory to run claude in (claude's cwd), from the session's agent. */
  workDir?: string;
  /** An Ask (migration 0850, help.ts): start this session read-only, in a scratch folder holding the help article
   *  library, never in workDir. Only to a runner that declares HELP_ASK_V1. Absent for every other session. */
  helpAsk?: import('./help').HelpAskMarker;
  /** Git branch for this session's worktree (e.g. "orbit/fix-login-500-a1b2c3"). When set
   *  and workDir is a git repo, the runner runs claude in a per-session `git worktree` on
   *  this branch instead of the shared workDir. Generated server-side at session creation. */
  branch?: string;
  moveSyncRef?: string;
  moveSyncSha?: string;
  /** A codeless task's run with no branch yet (docs/task-fork-from-session-design.md §3 B2), sent only to a runner
   *  that declares `codeless-checkout/v1` and only when `branch` is absent: run in a checkout of its own, detached
   *  at the run's base (`git worktree add --detach`). At finalize, nothing changed → the checkout is removed and no
   *  branch is made; changes → `codelessBranch` is created there, committed to, and reported as the branch. */
  codelessCheckout?: boolean;
  /** The branch a `codelessCheckout` run makes at finalize if it changed anything. */
  codelessBranch?: string;
  /** Run now (docs/mocks/queued-run-now): this claim takes the session past the runner's maxConcurrent, as the turn
   *  its owner let start over the limit (`overCapacityTurnId`). Sent only to a runner that declares OVER_CAPACITY_V1,
   *  which admits it past its limit and evicts no running turn for it. When that turn ends the
   *  slot is returned: the session's next message is claimed as any other. Absent on every ordinary claim. */
  overCapacity?: boolean;
  /** The conversation turn the overflow covers, beside `overCapacity`. */
  overCapacityTurnId?: string;
  /** Agent opt-in: if workDir isn't a git repo, the runner `git init`s it (default
   *  .gitignore + baseline commit) so the session can still be worktree-isolated. */
  autoInitGit?: boolean;
  /** Present, and true, only for a workspace Orbit made in a new folder (Workspace.autoCreateWorkDir,
   *  docs/first-workspace-contract.md §4): a runner that declares `create-workdir/v1` makes workDir
   *  (`mkdir -p`, 0755) before the engine starts when it is missing — only when the resolved path lies
   *  inside its own resolved reposRoot. Absent otherwise, never false. */
  createWorkDir?: boolean;
  /** Present, and true, only for a session of the owner's Drive-chat workspace (Workspace.systemPurpose DRIVE_CHAT,
   *  docs/drive-chat-runs-on-cloud.md S7a-S7d), whose workDir is the mounted drive: the runner never makes it, refuses
   *  the turn while the drive is not mounted, makes the session's uploads directory before anything starts, starts the
   *  engine fresh after a remount, loads no engine project config from the drive and probes no git or disk there. Only
   *  a runner declaring `drive-chat-cwd/v1` is handed one. Absent otherwise, never false. */
  driveChat?: boolean;
  /** The folder below workDir a session with no worktree runs in (POST /sessions `workSubdir`): relative,
   *  `/`-separated, normalized, no `..`. The runner starts the engine in workDir/workSubdir and refuses to
   *  start when that folder, symlinks followed, is missing or lies outside workDir. Absent: workDir itself. */
  workSubdir?: string;
  /** The branch this session's work merges INTO (its recorded mergeTarget, else its agent's
   *  defaultMergeTarget) — the same branch the status bar's Merge button names. The runner
   *  judges "already merged" against it, so work landed in e.g. `develop` isn't reported
   *  unmerged just because it isn't in main. Omitted → the runner auto-detects main/master. */
  mergeTarget?: string;
  /** Refresh the base of a new, unpinned GitHub worktree. Absent on other claims. */
  workspaceFreshBase?: boolean;
  /** Pre-generated Claude session id to pass via --session-id (and --resume on respawn). */
  sessionUuid: string;
  /** Provider-neutral runtime session/thread id. For Claude this mirrors sessionUuid. */
  runtimeSessionId?: string;
  /** The seed-from-record flag (migration 2377): the session was moved by handoff and its new conversation has not
   *  taken the handoff yet. The runner starts the engine's new-session path whatever `runtimeSessionId` names, and
   *  opens that conversation's first prompt with Orbit's record of the old one (runner session_handoff.go). Absent on
   *  every other claim. */
  seedFromRecord?: SessionHandoffSeed;
  /** Runner-process identity currently authorized to activate inbox generations. */
  leaseOwner?: string;
  /** Highest RunEvent.seq already persisted, so a respawned runner continues the
   *  monotonic counter instead of colliding (events use skipDuplicates). */
  maxSeq: number;
  /** A Claude session whose newest messages were stored by another runner: it was moved to this one, perhaps back to
   *  it, and a transcript still here from an earlier stay lacks those turns. The runner rebuilds the conversation from
   *  Orbit's record instead of resuming that file. Absent otherwise. */
  ranElsewhere?: boolean;
  /** True when reviving an ended session: claude's session already exists, so the
   *  runner must --resume (not --session-id) even on its first spawn. */
  resume?: boolean;
  /** Non-null for a session created by importing a local Claude transcript: the transcript's
   *  recorded cwd (CLI import) or the workspace workDir the runner should locate the file from
   *  (web import). The runner, inside this claim and before spawning, copies the transcript into
   *  the session's `~/.claude/projects/<slug>/` dir, replays it as run events, and clears the
   *  marker via POST /runner/sessions/:id/import-result. It does not reach the spawn at all. */
  importSourceCwd?: string;
  /** Set by a control plane whose /import-result parks the session at AWAITING_INPUT: this
   *  claim carries the import and nothing else, so the runner settles it and releases it
   *  WITHOUT spawning an engine — the spawn happens on the first message, which claims the
   *  session again and resumes the transcript placed here.
   *
   *  Deliberately separate from `importSourceCwd`, which only says what to import. Absent — an
   *  older control plane — the runner must spawn as it always has: that control plane leaves
   *  the session RUNNING, and a RUNNING session with no engine has nobody to consume the turn
   *  the user sends next. */
  importOnly?: boolean;
  /** DB id of the session's agent, injected into the claude process (ORBIT_AGENT_ID)
   *  so the `orbit mcp` server can attribute task work to it. Omitted if no agent. */
  agentId?: string;
  /** DB id of the parent Task this session runs under, if any (ORBIT_TASK_ID). */
  taskId?: string;
  /** The task's EXECUTABLE acceptance command, on the claim that starts a task run's first turn only: the runner
   *  looks up the programs it calls in its login shell before the work starts and reports the missing ones to
   *  POST /runner/sessions/:id/acceptance-preflight (runner-go/acceptance_preflight.go). Absent on every other claim. */
  acceptanceCommand?: string;
  /** Whether this session may orchestrate other sessions (the owner's Session orchestration switch).
   *  Injected as ORBIT_ALLOW_ORCHESTRATION so `orbit mcp` conditionally exposes session_* tools. */
  allowOrchestration?: boolean;
  /** Present, and true, only when Watch is not switched on for this session's owner (the apiserver's ORBIT_WATCHES,
   *  docs/watch-rollout.md). Injected as ORBIT_WATCHES=off so `orbit mcp` leaves out the watch tools and waits
   *  inline, and the bg-guard hook lets polling through, as before watches. Absent means on. */
  watchesDisabled?: boolean;
  /** Present, and true, only when the Orbit wiki is not switched on for this session's owner (the apiserver's
   *  ORBIT_WIKI, wiki/wiki-rollout.ts). Injected as ORBIT_WIKI=off so `orbit mcp` and the CLI leave out the wiki
   *  tools. Absent means on. */
  wikiDisabled?: boolean;
  /** Present, and true, only while the Orbit Cloud browser is switched on on this server
   *  (ORBIT_MANAGED_RUNNER_BROWSER_ENABLED with managed runners on, managed-runner-browser-gate.ts). Injected as
   *  ORBIT_BROWSER=on so `orbit mcp` and the CLI offer the browser tools; absent, they are not there at all. */
  browserEnabled?: boolean;
  /** Present, and true, only while Orbit Cloud sandboxes are switched on on this server
   *  (ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED, with managed runners on and the Kubernetes backend,
   *  managed-runner-sandbox-gate.ts). Injected as ORBIT_SANDBOX=on so `orbit mcp` and the CLI offer the sandbox tools;
   *  absent, they are not there at all. */
  sandboxEnabled?: boolean;
  /** Present, and true, only while sandbox previews are switched on on this server
   *  (ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED, with the sandbox switch on,
   *  managed-runner-preview-gate.ts). Injected as ORBIT_PREVIEW=on so `orbit mcp` and the CLI offer the preview tools;
   *  absent, they are not there at all. */
  previewEnabled?: boolean;
  /** Present, and true, only when this session's Agent may not start a workflow: its Workflows switch is off, or its
   *  SubAgents are (docs/subagent-workflow-design.md §9 D2). Injected as ORBIT_WORKFLOWS=off so `orbit mcp` leaves out
   *  the `workflow` tool; `delegate` is not affected. Absent means on. */
  workflowsDisabled?: boolean;
  /** Present, and true, only when whoever asked for this session may not use the engine logins of the machine itself:
   *  they are their team's, or those of a member whose own runner is open to the team (docs/team-design.md §6.2). The
   *  runner then writes the session's commit messages and the summary of an earlier conversation without a model, and an
   *  engine it starts on a key beside such a login starts so that nothing is sent with it. */
  noMachineLogin?: boolean;
  /** Present, and true, only beside `noMachineLogin` on a member's own runner, where what OpenCode is set up with is
   *  that member's too: its sessions keep their data in a folder of Orbit's, which holds no sign-in. */
  noMachineSetup?: boolean;
  /** Present, and true, only for the session of a scheduled task's run (`Session.scheduleRunId`, docs/scheduled-
   *  tasks-design.md §7.1). Injected as ORBIT_SCHEDULE_RUN=1 so `orbit mcp` lists schedule_run_report. */
  scheduleRun?: boolean;
  /** Present only on an Antigravity session's claim whose owner has approved hooks on this runner: their approvals
   *  of a checkout's own `.agents/hooks.json` (agyHookTrust.ts), each for one file at one SHA-256 with the programs
   *  its hooks run. The runner lets exactly those files through its `.agents` guard, and stores none of this. */
  agyHookTrust?: AgyHookTrust[];
  /** Present only for isolated Agent-First Landing sessions (`POLICY_GATE` or `LANDING_VERIFIER`,
   *  docs/design/agent-first-landing.md §6.1, §6.4, §9.2). Injected as ORBIT_SESSION_ROLE so the
   *  runner strips write git credentials, enforces strict MCP allowlists, and runs CHECK_MUTATED_TREE. */
  openedBy?: string;
  /** How many spawn links sit above this session (a root is 0), injected as
   *  ORBIT_SPAWN_DEPTH. `orbit mcp` halves its session_create(wait) budget per level so a
   *  nested wait always finishes inside the wait that is waiting on it. */
  spawnDepth?: number;
  /** Signed, runner/session-bound proof persisted in the runner's private per-session
   *  credential store. Required alongside ORBIT_SESSION_ID for orchestration calls. */
  orchestrationToken?: string;
  /** Which commit this run starts from (`docs/project-source-contract.md` §6.3 step 1).
   *
   *  Omitted for every Legacy session — `sourceState = 'UNBOUND'`, which is every session that
   *  is not a code task of a Project with a codebase binding — and those keep the pre-0231
   *  behaviour byte for byte: the runner forks from the workDir's HEAD (SR45/SR46).
   *
   *  Present means the opposite is now true, and a runner that ignores it would start from that
   *  same HEAD: the field therefore is NOT optional in the negotiated sense. The control plane
   *  refuses to dispatch such a session at all to a runner that does not declare
   *  `source-pin/v1` (SR35), so a payload carrying this field only ever reaches a process that
   *  knows it must pin before it may create a worktree or spawn an engine (SR33). */
  source?: SessionSourceSnapshot;
  /** Asks the runner to name the session through the engine running it, once its opening turn is
   *  underway (runner session_naming.go): present only while nothing else will name it and its engine
   *  can answer from inside its own process. A runner that ignores it leaves the title it has. */
  naming?: SessionNamingJob;
}

/** What a runner names a session by (ClaimedSession.naming), answered through
 *  POST /runner/sessions/:id/naming. */
export interface SessionNamingJob {
  /** The session's opening request, bounded as every naming request is. */
  description: string;
  /** Orbit's naming prompt, for an engine that takes one of Orbit's — the Codex side thread. Claude
   *  Code's generate_session_title brings its own and reads `description` alone. */
  instructions: string;
}

export interface RunEventBatch {
  events: NormalizedRunEvent[];
  /** Stable UUID for the runner process that produced this batch. Omitted only by legacy runners. */
  leaseOwner?: string;
}

/** `ABANDONED` is not a decision: it is what a call whose asking turn ended is left as, so the
 *  record keeps the question and the reason nobody will ever answer it (apiserver
 *  `sessions/abandoned-approvals.ts`). It carries no `decidedAt` and no decider, which is what
 *  tells it apart from a `DENIED` somebody actually chose. */
export type ApprovalStatus = 'PENDING' | 'ALLOWED' | 'DENIED' | 'ABANDONED';

/**
 * Whose answer something waits for in a team (docs/team-design.md §5): one member's, or any admin's where it is about the
 * team's own resources. Sent in a team only: in a personal account every answer is its one person's.
 */
export interface Decider {
  /** The member who answers. Null where an admin does, and where nobody is in charge of the work any more. */
  userId: string | null;
  admins: boolean;
  /** Whether the reader is one who may answer. */
  you: boolean;
}

/** A tool-permission request awaiting a human allow/deny (from claude's
 *  --permission-prompt-tool, served by the orbit MCP server). */
export interface ApprovalInfo {
  /** Whose answer this card waits for. Only on a pending card, and only in a team. */
  decider?: Decider;
  /** The conversation it was asked in, null for one the reader does not see, and the member who asks. Only in the list
   *  of what waits on the reader (`GET /account/approvals`). */
  sessionTitle?: string | null;
  requestedById?: string | null;
  /** Live destination for a settled project spin-off card. */
  createdProject?: { id: string; coordinatorSessionId: string | null };
  answeredBy?: 'COORDINATOR' | null;
  coordinatorFallback?: OwnerConfirmationNotReviewedReason | null;
  id: string;
  sessionId: string;
  toolName: string;
  input: unknown;
  toolUseId?: string;
  /** The runner-hosted job reading this card, for an ask that came from one rather than from the
   *  turn it names (`ApprovalCreateRequest.backgroundJobId`) — the reader that outlives the turn.
   *  A client holding a card and a session can decide whether that reader is still there the same
   *  way the server does: the id is in the session's `runningBgShells` or it is not. Absent on
   *  in-turn asks, which is every ask that names no job. */
  backgroundJobId?: string;
  /** The SubAgent run that asked this under the session (`ApprovalCreateRequest.subagentRunId`). Its
   *  `toolUseId` is then the child's own call, prefixed with the run id as the parent's transcript writes it.
   *  Absent on every card the session asked itself. */
  subagentRunId?: string;
  /** A session this one created, whose hooks trust card this is (`orbit_agy_hooks_trust`): listed here too because
   *  its owner may never open that session. `sessionId` is that session; the card is answered through either. */
  childSession?: { id: string; title: string };
  status: ApprovalStatus;
  message?: string;
  createdAt: string;
  decidedAt?: string;
  /** Settings › Translation (3A, @orbit/shared translation.ts): what the card shows, in the owner's
   *  language — an AskUserQuestion's questions and options, a tool card's description and plan.
   *  Draw these instead of the same fields of `input`, which stays the English the engine sent.
   *  Absent while the card is being translated and whenever translation is off. */
  translation?: ApprovalTranslation;
}

/** Runner (orbit MCP permission tool) → control plane: register a pending tool
 *  approval. Idempotent on (sessionId, toolUseId). */
export interface ApprovalCreateRequest {
  toolName: string;
  input: unknown;
  toolUseId?: string;
  /** The runner-hosted job that is reading this card, when the ask came from one rather than from
   *  the turn it names. The runner exports it to every job it starts (ORBIT_BG_JOB_ID) and the CLI
   *  hands it back here; `sessions/abandoned-approvals.ts` refuses to collect a card whose job is
   *  still up, because that process outlives the turn. Absent on every in-turn ask. */
  backgroundJobId?: string;
  /** The SubAgent run that asked this (docs/subagent-design.md §5.3). A SubAgent's cards are posted with its
   *  parent's sessionId and a `toolUseId` prefixed with this id; its child engine reads the answer and outlives
   *  the parent's turn and calls, so `sessions/abandoned-approvals.ts` collects the card when the run ends and
   *  not when the parent's calls return. Must name a run of the session the path names. */
  subagentRunId?: string;
  /** On an `orbit_task_create` card: the asker acts on the owner's "Create and start"
   *  (`ApprovalDecisionRequest.startAfterCreate`). The server records it on the stored card as
   *  `input.acceptsStartAfterCreate`, beside the preview; clients offer the button, and the server
   *  accepts the choice, only on a card that carries it, so a runner that would ignore the choice is
   *  never sent one. */
  acceptsStartAfterCreate?: boolean;
  /** The runner understands pre-card ALREADY_COORDINATING and the spin-off recovery. */
  acceptsNewCoordinator?: boolean;
}

/** A human's answers to an AskUserQuestion, keyed by question text → the selected
 *  option labels (one entry per question; a single-select question has one label).
 *  The runner feeds this to claude as the tool's `updatedInput.answers`. */
export type QuestionAnswers = Record<string, string[]>;

/** A claude permission rule for "same kind" calls, so future ones are auto-allowed by
 *  claude's own engine without re-prompting. `toolName` is the gated tool (e.g. "Bash",
 *  "Edit"); `ruleContent` narrows it (Bash uses a command prefix like "git commit:*") —
 *  omit it to allow every call to that tool. The runner wraps this into claude's
 *  updatedPermissions for the running session, and the control plane stores it on the
 *  session's workspace so its other sessions start with it too. */
export interface PermissionRule {
  toolName: string;
  ruleContent?: string;
}

/** A standing "always allow" grant on a workspace: a rule someone approved once, now
 *  applied to every session of that workspace instead of dying with the one it was
 *  granted in. Listed and revoked through /workspaces/:id/permission-rules. */
export interface WorkspacePermissionRuleInfo {
  id: string;
  toolName: string;
  /** '' means every call to that tool (never null — see the stored column). */
  ruleContent: string;
  createdAt: string;
}

/** Browser → control plane: a human's allow/deny on a pending approval. For an
 *  AskUserQuestion an `allow` carries the picked `answers`. An `allow` may also carry
 *  `rememberRules` to auto-allow the same kinds of call for the rest of the session —
 *  one rule per distinct sub-command of a compound Bash line, so `cd x && git add …`
 *  remembers both `cd` and `git add`, not just the leading `cd`. */
export interface ApprovalDecisionRequest {
  behavior: 'allow' | 'deny';
  /** With Settings › Translation on, translated into English before the engine reads it (3A). */
  message?: string;
  /** With Settings › Translation on, keyed by the question as shown and holding the labels as shown,
   *  original or translated (ApprovalInfo.translation): the server maps them back to the original
   *  English, and translates any other answer into English like a message (3A). */
  answers?: QuestionAnswers;
  /** Send the owner's own words (`message`, typed answers) untranslated: the "Send as written" of a
   *  decision refused 422 TRANSLATION_FAILED. Options are still mapped back to their originals. */
  sendAsWritten?: boolean;
  rememberRules?: PermissionRule[];
  /** The single-task create card's "Create and start": the owner's yes also starts the new task's
   *  run, so they are not asked again to start it. Accepted only on an `allow` of an
   *  `orbit_task_create` card whose asker acts on it (`input.acceptsStartAfterCreate`; 400 on any
   *  other); absent or false is the plain yes. */
  startAfterCreate?: boolean;
  /** The hooks trust card's "Use Bypass for this session" (`orbit_agy_hooks_trust`, agyHookTrust.ts): the card is
   *  declined, nothing is trusted, and the session's permission mode becomes Bypass, which is what delivers the
   *  message the card was holding. Accepted only with `deny` on that card (400 on any other). */
  useBypass?: boolean;
}

/** Control plane → runner: the resolved decision (returned by the approval
 *  long-poll). status === 'PENDING' means the long-poll window elapsed undecided. */
export interface ApprovalDecisionResponse {
  /** Present only when a person answered; standing grants have no decider. */
  decidedById?: string;
  /** Present (true) only for an ALLOWED answer from the owner's standing workspace rule. */
  standingGrant?: boolean;
  id: string;
  status: ApprovalStatus;
  behavior?: 'allow' | 'deny';
  message?: string;
  answers?: QuestionAnswers;
  rememberRules?: PermissionRule[];
  /** Deprecated: the first of `rememberRules`, kept so runners that predate the array
   *  form still remember at least the primary rule until they restart and self-update. */
  rememberRule?: PermissionRule;
  /** Present (true) only when the owner allowed an `orbit_task_create` card with "Create and
   *  start": the runner creates the task and starts it at once, as `task_create`'s `startNow` does.
   *  A runner that predates the field ignores it and only creates the task. */
  startAfterCreate?: boolean;
  /** On an ALLOWED `orbit_agy_hooks_trust` card: the approval as the server holds it, which is what the runner
   *  trusts. Absent when no record covers the card as it was asked, and then the yes trusts nothing. */
  agyHookTrust?: AgyHookTrust;
  /** On a DENIED `orbit_agy_hooks_trust` card answered "Use Bypass for this session": the mode change follows as a
   *  reload, and the runner keeps the held message for it. */
  useBypass?: boolean;
}

// 'reload' carries no user text: it tells the runner the session's model /
// permission-mode / effort / fast mode / provider changed, so it should re-spawn claude with
// --resume + the new flags (full context preserved). The new config rides in the turn's
// `content` JSON. It is reserved for the SPAWN-ONLY half of a config change — a provider is a
// process-construction fact (its environment), so the only way to apply one is to build a
// new process, and Claude's fast mode is the same fact in a different place: the engine reads
// `fastMode` out of the settings file the spawn writes and never reads it again, so a frame
// asking for it is answered `success` and changes nothing (measured in
// runner-go/claude_fastmode_requestbody_test.go). Codex's fast lane is a per-request service
// tier, so there a reload lands it on the next turn without a re-spawn. Like `effort`, `fastMode`
// is present only when the PATCH moved it.
// 'setconfig' is the other half: model, permission mode and reasoning effort are things a
// resident engine can be told, so this asks the runner to say them over the live session
// instead of tearing it down. Same payload shape, minus the spawn-only fields — and its
// `effort` is present only when the PATCH moved it, because a session with none of its own
// runs on its workspace's, so the committed value is not what the engine was built with.
// It is deliverable mid-turn for the same reason interrupt is — nothing about it needs the
// engine to be idle — and like reload it occupies no in-flight slot. When one PATCH moves
// both halves the server queues both, setconfig first, so the re-spawn that follows carries
// every new flag rather than re-doing what the control frame just did — unless the switch
// re-resolved the MODEL, which the engine being replaced cannot be told: it is still on the
// endpoint it is leaving, and that endpoint answers for its own models and refuses the rest.
// That PATCH queues the reload alone (SessionsService.updateConfig). Filed for the claude
// runtime alone: the other runtimes' session loops have no arm for the kind (codex and
// kimi are driven over ACP/JSON-RPC, opencode runs one process per turn, antigravity's
// stream-json input takes nothing but user messages), so one sent
// there would be acked on delivery and applied by nobody. They keep the reload, effort
// included.
// 'diff' is a fire-and-forget control turn (no text, no claude): it asks the runner to
// recompute the live worktree diff and push it back, so an opened file's diff reflects
// the current worktree even when the stored snapshot lagged (the heartbeat refreshes the
// file list but not the patch text — see SessionDiffResultRequest).
// 'steer' is a user message written into the turn that is ALREADY running, instead of
// queued behind its result. The kind is derived by the server, never sent by a client:
// createTurn files a message as a steer exactly when an executable turn is in flight, so
// every entry point (web, native, MCP, CLI) gets the behaviour without deciding anything.
// It is deliberately its own kind rather than a relaxation of the message gate — a steer
// neither occupies the single in-flight slot nor waits for it, and it settles its own turn
// on the engine's echo rather than on a `result`, which belongs to the turn it joined.
// 'withdraw' asks the runner to take back one steer the engine has not read yet. Its `content` is
// JSON naming that steer ({"turnId": …}); the runner asks the engine to drop the message and
// completes this turn with what the engine answered (TURN_COMPLETE_STEER_WITHDRAW), which the
// completion writes back into `content` for the request that filed it to read. Deliverable
// mid-turn like interrupt — a steer only exists while a turn runs — and filed only for a runtime
// and runner that can do it (supportsSteerWithdraw).
export type ConversationTurnKind =
  | 'message'
  | 'interrupt'
  | 'end'
  | 'reload'
  | 'setconfig'
  | 'shell'
  | 'diff'
  | 'steer'
  | 'withdraw'
  /** A main checkout result line (docs/main-checkout-git-contract.md §10.3): the runner writes `content` (a
   *  MainCheckoutResultNotice) as a system event. Never shown to the agent; answered as it is handed out. */
  | 'notice';

/** What a routing-v1 sender wants a message to do. Omission retains the installed N-1
 * server-side auto-steer/queue protocol; new clients always send one explicit value. */
export type SessionTurnIntent = 'CURRENT_WORK' | 'NEXT_TURN';
export type SessionTurnPlacement = 'accepted' | 'steer' | 'queued';

/** An attachment as handed to the runner on the inbox: the id to fetch its bytes with
 *  (runner-scoped `GET /runner/sessions/:id/attachments/:attId`), its MIME type, and the
 *  original filename. The runner dispatches on the type — `image/*` → image block,
 *  `application/pdf` → document block, anything else → written to the worktree under
 *  `fileName`. The bytes themselves never travel inline — only this ref does. */
export interface TurnAttachment {
  id: string;
  mimeType: string;
  /** Original upload filename; the runner names a written-to-disk upload with it. Absent
   *  for pasted images (inlined as image blocks, never written). */
  fileName?: string;
}

/** Browser → control plane: enqueue a user turn for a live interactive session. */
export interface RunTurnRequest {
  /** Client-supplied idempotency key (UUID); dedups double-clicks / cross-tab sends. */
  clientTurnId: string;
  content: string;
  /** CURRENT_WORK may only join a live, steerable message turn. NEXT_TURN is independently
   * executable. Omission retains N-1 auto-routing. */
  intent?: SessionTurnIntent;
  /** Ids of pre-uploaded image attachments (`POST /api/attachments`) to send with this
   *  turn. Only the ids travel here — the bytes already live in the control plane.
   *  Omitted/empty keeps the turn text-only. */
  attachmentIds?: string[];
}

/**
 * Browser → control plane: stop the turn a live session is running, and — when a
 * follow-up is included — queue what to do instead, in the same transaction.
 *
 * The two halves are one request because they are one decision. Interrupting drops the
 * follow-ups queued behind the running turn (stopping means stop), so a client that
 * interrupted and then sent would be racing its own delete: whether the redirection
 * survived would depend on which request the server saw first. Sent together, the message
 * is filed after that delete and cannot be its casualty.
 *
 * It is filed as an ordinary message, never a steer. A steer is written INTO the turn that
 * is running — the opposite of what someone who just pressed stop is asking for — so the
 * follow-up waits behind the interrupted turn's result and is delivered as the next turn.
 * That ordering is also what happens if the interrupt does not take: the message is never
 * folded into the turn it was meant to replace, it simply waits for that turn to end.
 */
export interface RunInterruptRequest {
  /** Client-supplied idempotency key (UUID) for the follow-up message; also keys the
   *  interrupt itself, so a retried request re-files neither. Required with `content`. */
  clientTurnId?: string;
  /** What to send once the current turn has stopped. Omitted → a plain interrupt. */
  content?: string;
  /** Ids of pre-uploaded attachments (`POST /api/attachments`) for the follow-up. */
  attachmentIds?: string[];
  /**
   * Stop this session's background work along with the turn: the shells and Monitors the
   * engine's own turn launched, its background Workflows, its SubAgents, and the jobs the runner hosts
   * (bg_run — kind 'service' included, deliberately: a dev server or watcher is taken down
   * too, and that cost was accepted rather than softened with an allow-list).
   *
   * Explicit, and this is the whole point of it being a field. An interrupt does not kill
   * anything — the process, its conversation and its stdin survive it, which is the entire
   * difference from `end` — and a client that omits this asks for exactly that, unchanged.
   * The composer's Stop is the one caller that asks for more, because a turn that left its
   * own dev server running has not stopped what the person pointed at.
   *
   * It is not a promise the runner can confirm the way the turn's own stop is confirmed:
   * what the runner hosts is killed and reported, and the engine's own tasks are reported
   * as stopped with it. The session is not ended by any of this.
   */
  stopBackgroundWork?: boolean;
}

/** Control plane → browser: the interrupt was accepted, and the turn the follow-up (if
 *  any) was queued as. The runner reports whether the engine actually stopped, as an
 *  `interrupt` transcript event — accepting the request is not the same as the turn
 *  having stopped, and only the engine's own answer settles that. */
export interface RunInterruptResponse {
  ok: true;
  /** Present only when the request carried a follow-up. */
  turnId?: string;
  seq?: number;
}

/**
 * Control plane → runner: the next turn to feed the live `claude` process, returned
 * by the per-session inbox long-poll. `turnId === ''` means "nothing available"
 * (mirrors the empty-id convention of the session claim poll).
 */
export interface RunInboxResponse {
  turnId: string;
  /** Exact executable turn this steer is allowed to join. Present for CURRENT_WORK only. */
  targetTurnId?: string;
  seq: number;
  kind: ConversationTurnKind;
  content?: string;
  /** Image attachments for this (message) turn. The runner fetches each blob via the
   *  runner-scoped `GET /runner/sessions/:id/attachments/:attId`, base64-encodes it, and
   *  adds an `image` content block alongside the text. Omitted for text-only/control turns. */
  attachments?: TurnAttachment[];
  /** Somebody outside Orbit sent this message (a connected Feishu group's member, docs/feishu-bot-design.md §8.2):
   *  the runner says so to the agent, after the words, so it does not take them as the account owner's. On the
   *  first delivery of a `message` or `steer` only; absent for every other turn, and ignored by an older runner. */
  externalSender?: ExternalMessageFrom;
  /** This `message` turn is handed out again and a stored event says its runtime had started, so `content` is a
   *  continuation rather than the message. The OpenCode runner records a turn's start once, and reads here that it
   *  has. Absent otherwise; an older runner ignores it. */
  runtimeStarted?: true;
  /** The process environment to re-spawn the engine with, present only on a `reload` that moved
   *  the session to another provider on the same runtime. It carries the new provider's decrypted
   *  key, so it is resolved here at delivery — the queued turn stores the provider's slug and
   *  nothing else, keeping the credential out of `conversation_turn`. */
  env?: Record<string, string>;
  /** Only on a `steer`: this control plane understands `steer_requeue`, so a steer the runner
   *  can PROVE never reached the engine may be filed back as the ordinary message it would have
   *  been had it arrived a moment later (see TURN_COMPLETE_STEER_REQUEUE).
   *
   *  Carried on the delivery itself rather than asked for separately: the answer is needed
   *  exactly once, at the moment a steer is being answered for, and a runner that stored it
   *  globally would have to decide what a mixed fleet of control planes means. Absent — an
   *  older control plane — is `false` in every language here, and a runner that reads false
   *  must fail the steer visibly instead: that control plane's turn-complete does not read
   *  `subtype`, so a `steer_requeue` sent to it would ack the row and lose the message. */
  steerRequeue?: boolean;
  /** True only for the server-generated shell turn that runs this task's one L0 acceptance
   *  command. The runner must execute it synchronously even when the command ends in `&`, because
   *  only a completed process has an exit code the control plane can compare. */
  taskAcceptance?: boolean;
  /** The wall-clock budget, in seconds, that this task declared for that command — read off the
   *  task as the turn is dequeued and sent with the work it bounds. Absent is the overwhelmingly
   *  common case and leaves the runner's own one-hour default in force; meaningful only
   *  alongside `taskAcceptance`, since an interactive `!`-shell is never run under a task's budget.
   *
   *  It buys wall-clock and nothing else. A command that outlives it is killed and reported as
   *  exit -1, which the control plane compares against the declared expectation like any other
   *  integer — there is no admission before the command starts and no typed termination after it. */
  acceptanceTimeoutSeconds?: number;
}

/** Runner → control plane: expire only leases owned by one dead engine process.
 * Optional during rolling upgrades; an omitted generation matches legacy NULL leases only. */
export interface ReleaseTurnLeasesRequest {
  leaseGeneration?: string;
  /** Stable for one runner process. Lets the server distinguish a retry from a later process. */
  leaseOwner?: string;
}

/** Runner → control plane (POST /runner/sessions/:id/return-slot): a runner draining for an update gives back the slot
 *  it holds for a session under which no turn runs — the claim made for an engine's own turn that has ended, or one
 *  whose queued message the draining inbox holds (docs/runner-update-drain-design.md §7.3). The session goes back to
 *  the queue behind the update, or idle when nothing is queued; a turn in flight keeps the slot. */
export interface ReturnSlotRequest {
  /** Stable for one runner process: the process that holds the session. */
  leaseOwner?: string;
  /** `runner_full`: not a drain. Every slot of the runner is taken — by turns and by sessions its background jobs hold —
   *  so it gives back a claim it cannot start (runner-go sessionPool.waitActive). The session goes back to the queue,
   *  where it reads queued behind a full runner, and the runner is not recorded draining. A session whose engine never
   *  started has no inbox lease owner yet, so the fence for this reason is the runner, and an owner that is this
   *  process or none. Sent only to a server whose heartbeat answer says `capacityClaims`. */
  reason?: 'runner_full';
}

/** A claimed session a full runner keeps waiting for its slot (enginePhase `waiting_for_slot`), counted as the runner
 *  admits it: what holds the runner's slots other than this session, the part of that sessions running background jobs
 *  hold, and the runner's limit. Carried on the session list row beside that phase only (SessionsService list). */
export interface SessionSlotWait {
  active: number;
  heldByJobs: number;
  limit: number;
  /** How many SubAgents are waiting ahead in FIFO on the runner; absent or 0 when none. */
  queuedSubagents?: number;
}

/** The session's status after a slot return: RUNNING when a turn in flight kept the slot, which the runner keeps too. */
export interface ReturnSlotResponse {
  ok: true;
  status: string;
  /** Whether the slot was given back by this call. Absent from an older server. */
  returned?: boolean;
}

/** Runner → control plane: make one freshly reserved engine generation the sole inbox consumer.
 * Idempotent for the same generation; rejected while a different generation remains active. */
export interface ActivateTurnLeasesRequest {
  leaseGeneration: string;
  /** Stable UUID for this runner process, shared by reclaim and all of its engines. */
  leaseOwner: string;
}

/** Runner process → control plane: atomically supersede the process identity observed in a
 * reclaim/claim response and retire that predecessor's current inbox consumer. */
export interface TakeoverTurnLeasesRequest {
  leaseOwner: string;
  expectedLeaseOwner?: string | null;
}

/** Authoritative Session state read while takeover holds the Session row lock. */
export interface TakeoverTurnLeasesResponse {
  moveSyncId?: string;
  ok: true;
  status: RunStatus;
}

/** The most sessions one batch takeover may name. */
export const BATCH_TAKEOVER_TURN_LEASES_MAX = 500;

/** Runner process → control plane: the takeover above for many sessions in one request, as a
 *  restarted runner makes for the sessions a reclaim handed back. Each row is judged exactly as
 *  the single route judges it, and one row's refusal does not refuse the others. */
export interface BatchTakeoverTurnLeasesRequest {
  leaseOwner: string;
  sessions: Array<{ sessionId: string; expectedLeaseOwner?: string | null }>;
}

/** One row's answer, in request order: the status the single route answers with, or the
 *  status code and reason it refuses with (403 not this runner's, 409 a conflict). */
export interface BatchTakeoverTurnLeasesResult {
  sessionId: string;
  status?: RunStatus;
  error?: { statusCode: number; message: string; code?: string };
}

export interface BatchTakeoverTurnLeasesResponse {
  ok: true;
  results: BatchTakeoverTurnLeasesResult[];
}

/** One open interactive session a restarted runner must retain. Only RUNNING is
 *  re-attached as an active turn; queued/idle sessions are registered cold so their
 *  worktree survives and a later claim can resume them without spawning eagerly. */
export interface ReclaimSession {
  sessionId: string;
  /** Omitted by older servers, which runners conservatively treat as RUNNING. */
  status?: RunStatus;
  title: string;
  provider?: AgentProvider;
  sessionUuid: string;
  runtimeSessionId?: string;
  /** Runner-process identity that owned inbox activation when this snapshot was read. */
  leaseOwner?: string;
  /** Highest persisted RunEvent.seq, so the runner continues the seq counter. */
  maxSeq: number;
  /** Cf. ClaimedSession.ranElsewhere. */
  ranElsewhere?: boolean;
  /** Non-null only while a transcript import is unfinished, cf. ClaimedSession.importSourceCwd. */
  importSourceCwd?: string;
  /** Cf. ClaimedSession.seedFromRecord: a runner that restarted before the engine took the handoff seeds again. */
  seedFromRecord?: SessionHandoffSeed;
  /** Cf. ClaimedSession.importOnly: finishing this reclaimed import does not spawn either. */
  importOnly?: boolean;
  /** How to re-drive `claude` — same shape a fresh claim hands the runner, so the
   *  resumed process keeps the session's model/permission-mode/tools.
   *
   *  Whole only for a row the runner respawns from it: a RUNNING or blank `status`. A row of any other status is
   *  kept cold, and its engine starts from the claim that wakes it; a runner that declares
   *  RECLAIM_COLD_CONFIG_ON_CLAIM_V1 is sent such a row with its scalars alone (provider, model, permissionMode,
   *  effort, fastMode, promptSuggestions and the like): empty `allowedTools` and `disallowedTools`, and no
   *  `systemPrompt`, `appendSystemPrompt` or `env`, which carries the session's provider keys. A runner without it
   *  gets every row whole. */
  agent: AgentExecConfig;
  /** Project directory to run claude in (claude's cwd), from the session's agent. */
  workDir?: string;
  /** Git branch for this session's worktree, cf. ClaimedSession.branch. On reclaim the
   *  runner re-attaches to (or re-creates from this branch) the same worktree. */
  branch?: string;
  moveSyncRef?: string;
  moveSyncSha?: string;
  /** cf. ClaimedSession.codelessCheckout: the codeless run's detached checkout is re-attached. */
  codelessCheckout?: boolean;
  /** cf. ClaimedSession.codelessBranch. */
  codelessBranch?: string;
  /** Agent opt-in to auto-`git init` a non-git workDir, cf. ClaimedSession.autoInitGit. */
  autoInitGit?: boolean;
  /** Make a missing workDir inside reposRoot first, cf. ClaimedSession.createWorkDir. */
  createWorkDir?: boolean;
  /** A session of the owner's Drive-chat workspace, cf. ClaimedSession.driveChat. */
  driveChat?: boolean;
  /** The folder below workDir it runs in, cf. ClaimedSession.workSubdir. */
  workSubdir?: string;
  /** Branch this session merges into, cf. ClaimedSession.mergeTarget. */
  mergeTarget?: string;
  /** DB id of the session's agent (ORBIT_AGENT_ID), cf. ClaimedSession.agentId. */
  agentId?: string;
  /** DB id of the parent Task this session runs under, if any (ORBIT_TASK_ID). */
  taskId?: string;
  /** Orchestration opt-in, cf. ClaimedSession.allowOrchestration. */
  allowOrchestration?: boolean;
  /** Watch not switched on for the owner, cf. ClaimedSession.watchesDisabled. */
  watchesDisabled?: boolean;
  /** The wiki not switched on for the owner, cf. ClaimedSession.wikiDisabled. */
  wikiDisabled?: boolean;
  /** The Orbit Cloud browser switched on, cf. ClaimedSession.browserEnabled. */
  browserEnabled?: boolean;
  /** The Orbit Cloud sandboxes switched on, cf. ClaimedSession.sandboxEnabled. */
  sandboxEnabled?: boolean;
  /** Sandbox previews switched on, cf. ClaimedSession.previewEnabled. */
  previewEnabled?: boolean;
  /** Workflows not on for the session's Agent, cf. ClaimedSession.workflowsDisabled. */
  workflowsDisabled?: boolean;
  /** The machine's own logins not the requester's, cf. ClaimedSession.noMachineLogin and noMachineSetup. */
  noMachineLogin?: boolean;
  noMachineSetup?: boolean;
  /** A scheduled task's run, cf. ClaimedSession.scheduleRun. */
  scheduleRun?: boolean;
  /** Isolated Agent-First Landing role, cf. ClaimedSession.openedBy. */
  openedBy?: string;
  /** Fresh runner/session-bound proof for the runner's private credential store. */
  orchestrationToken?: string;
  /** The SOURCE snapshot, cf. ClaimedSession.source. On reclaim it is read, never re-derived
   *  (SR29): a session already `PINNED` keeps the SHA its first claim froze, whatever the
   *  binding's configuration or the ref's tip have done since. */
  source?: SessionSourceSnapshot;
}

/** Control plane → runner response for GET /runner/sessions/reclaim. */
export interface ReclaimResponse {
  sessions: ReclaimSession[];
  /** Asked for as a page (`limit`): the `after` of the next page, absent once this page is the last. */
  nextAfter?: string;
  /**
   * Asked for with `scope=needed`: the rows are the open sessions a supervisor is needed for, not every open one. A
   * server that predates the filter ignores the word and answers every row without this, which is how a runner tells
   * the two apart (docs/design/runner-sync-at-scale.md §5.2, §6).
   */
  scope?: 'needed';
}

/** Runner-authenticated response for refreshing a live session's orchestration proof. */
export interface OrchestrationCredentialResponse {
  orchestrationToken: string;
}

/**
 * Runner capability (X-Orbit-Runner-Capabilities, read on each request): the runner reports a turn's outcome and the
 * session's release as two reports (docs/session-three-state-plan.md step 6.1, design §3). On a turn-complete that
 * declares it, a FAILED `status` is the turn's outcome and releases nothing: the turn and `last_turn_outcome` record
 * FAILED with the error, the queue is drained and the task told as for the old protocol, and the session stays held
 * (RUNNING, the runner's slot) with `cancelRequestedAt` set, the signal to tear its engine down; the runner then
 * sends POST /runner/sessions/:id/release (RunReleaseRequest), which writes the release. A turn-complete without it is
 * the old protocol: a FAILED turn releases the session in the same write. If no release follows, the reaper's
 * cancel-grace sweep releases the held session as a failure.
 */
export const SESSION_RELEASE_V1 = 'session-release/v1';

/**
 * Runner capability (X-Orbit-Runner-Capabilities, read on each request): a cold session's supervisor takes its config
 * from its claim. Its background job service's env and job, and its Claude transcript watcher's directory, follow the
 * claim, and nothing before the claim reads the reclaim row's env, tools or prompts. GET /runner/sessions/reclaim then
 * sends that runner every row it keeps cold with its scalars alone (ReclaimSession.agent).
 */
export const RECLAIM_COLD_CONFIG_ON_CLAIM_V1 = 'reclaim-cold-config-on-claim/v1';

/**
 * Runner capability (X-Orbit-Runner-Capabilities, read on each request): the runner supervises by need
 * (docs/design/runner-sync-at-scale.md §5.3, §6). A full heartbeat reconcile answers it `attachSessionIds`, the open
 * sessions a supervisor is needed for that this process does not supervise, and the runner attaches each through
 * GET /runner/sessions/reclaim?ids=. A runner without it is answered no list.
 */
export const SESSION_ATTACH_V1 = 'session-attach/v1';

/**
 * Runner capability (X-Orbit-Runner-Capabilities, read on each request): the runner tells a session released for a
 * replacement run from one taken over by a newer process (src/runner-go/transport.go sessionReleasedV1). A full
 * heartbeat answers it `releasedSessionIds`, the lost leases that are releases, and it WIP-commits each one's checkout
 * before detaching. A runner without it is answered no list and detaches every lost lease as a takeover, as before.
 */
export const SESSION_RELEASED_V1 = 'session-released-v1';

export const ACCEPTANCE_END_REASONS = [
  'exited', 'runner_stopped', 'killed_memory', 'killed_signal', 'budget', 'tool_missing', 'start_failed',
] as const;
export type AcceptanceEndReason = (typeof ACCEPTANCE_END_REASONS)[number];

export const ACCEPTANCE_END_MESSAGES: Record<Exclude<AcceptanceEndReason, 'exited'>, string> = {
  runner_stopped: 'A runner update interrupted the check.',
  killed_memory: 'The machine ran out of memory during the check.',
  killed_signal: 'The check was killed before it finished.',
  start_failed: 'The shell could not start on this machine.',
  budget: 'The check reached its time limit. Raise the limit or shorten the command.',
  tool_missing: 'The shell could not find a required program. Install it or edit the command.',
};

/**
 * One EXECUTABLE acceptance round: what the runner's turn-complete reported for a server-queued acceptance shell turn
 * (migration 1672). GET /tasks/:id lists them on each of its runs, as `sessions[].acceptanceRounds`, newest first; a
 * run that ran none has an empty list. Only an ordinary exit or a legacy report supplies a verdict.
 */
export interface TaskAcceptanceRound {
  endReason?: AcceptanceEndReason | null;
  durationMs?: number | null;
  runnerId?: string | null;
  retryAt?: string | null;
  needsAction?: boolean;
  id: string;
  /** The acceptance shell turn of the run's conversation that this round was. */
  turnId: string;
  /** What the command exited with; null when the runner reported no code. -1 is the runner's "no comparable code"
   *  (a start failure, a timeout kill, a signal). */
  exitCode: number | null;
  /** The code the declaration asked for when the round was queued. */
  expectedExitCode: number;
  /** The commit the run's branch stood at when the round finished; null when the runner reported none. */
  branchSha: string | null;
  /** ISO time the server recorded the round's completion. */
  finishedAt: string;
  /** The last 16 KB of the command's combined output, with secrets redacted; empty when it printed nothing. */
  outputTail: string;
}

/**
 * Runner → control plane: a single interactive turn finished (the per-turn `result`),
 * distinct from /complete which finalizes the whole session. Carries per-turn billing.
 */
export interface TurnCompleteRequest {
  turnId: string;
  /** Stable UUID for the runner process completing this turn. Omitted only by legacy runners. */
  leaseOwner?: string;
  /** Turn outcome: SUCCEEDED | INTERRUPTED | FAILED. A FAILED turn releases the session unless the request declares
   *  SESSION_RELEASE_V1. */
  status: RunStatus;
  result?: string;
  /** What a FAILED turn failed with, when the runtime reported it as the turn's error rather than
   *  as a reply (Codex). `result` is then the reply the turn got to before it died. Omitted by older
   *  runners, which put the error in `result` only when there was no reply. */
  error?: string;
  /** What a FAILED turn failed with, as the engine adapter classified it (docs/routing-account-health-design.md
   *  §5.1). Absent: not classified, or an older runner, whose failure is read through the text markers. */
  failure?: RunFailure;
  /** On a FAILED turn: true when it ended before the engine produced any reply, tool call or billed token (§5.2).
   *  Absent on other turns and from older runners. */
  admission?: boolean;
  /** On a FAILED turn: whether the engine cannot have acted on the message, where that is not what `admission`
   *  measured (an engine that went away under a message it had taken: false). Read only by the one re-send of a
   *  HARNESS failure (apiserver sessions/harness-retry.ts), which reads `admission` when this is absent. */
  nothingRan?: boolean;
  /** On a FAILED turn: the code the runner decided the failure with (RUNNER_FAILURE_CODES, e.g. ENGINE_EXITED), when
   *  it decided one. A code this server does not know, or one only the server decides, is ignored: the failure is then
   *  recorded as the server decides it, else UNCLASSIFIED. Absent from older runners. */
  failureCode?: string;
  /** Present for a completed shell turn. The control plane consults it only for a
   *  server-generated taskAcceptance delivery. */
  shellExitCode?: number;
  /** Reserved acceptance turns only. Older runners omit both. A runner stop normally sends no completion. */
  acceptanceEndReason?: AcceptanceEndReason;
  acceptanceDurationMs?: number;
  /** The end of the shell's combined stdout/stderr, at most 64 KiB of it; older runners send all of it.
   *  An empty string is a real raw output and is therefore distinct from omission, by older runners or
   *  by one whose completion was refused as too large. */
  shellOutput?: string;
  /** The engine's own result subtype, except for the two the runner uses to say what KIND of
   *  completion this is: `steer` settles one mid-turn message, and TURN_COMPLETE_STEER_REQUEUE
   *  un-files one. */
  subtype?: string;
  numTurns?: number;
  /** The turn's cost, except on a Claude completion: there it is the engine's running total
   *  (`total_cost_usd`), as `modelUsage` is, and the control plane books the difference. */
  costUsd?: number;
  usage?: TokenUsage;
  modelUsage?: Record<string, ModelUsage>;
  /** Which engine process `costUsd` and `modelUsage` are running totals of, and what it started
   *  from. Omitted by runners older than it, whose Claude totals are measured from what the session
   *  last booked instead (runner-api/running-totals.ts). */
  runningTotals?: RunningTotals;
  /** Provider-neutral runtime session/thread id discovered during this turn. */
  runtimeSessionId?: string;
  // ── Live worktree state (so the composer's status bar updates each turn) ──
  /** What the runner did: 'worktree' | 'shared-nogit'. */
  isolationStatus?: string;
  /** The healed base commit used for this live diff snapshot. If a legacy Go encoder omits an
   *  empty `changedFiles` slice, its presence still denotes a newly computed clean snapshot. */
  baseSha?: string;
  /** The worktree's current diff vs base (uncommitted), refreshed each turn. */
  changedFiles?: ChangedFile[];
  /** Per-file unified diffs (capped) for the same uncommitted state, for on-demand viewing. */
  changedDiff?: FilePatch[];
  /** Whether the worktree has uncommitted changes (drives Commit vs Merge in the bar). */
  worktreeDirty?: boolean;
  /** Whether the branch already landed in the default merge target (see SessionLiveState). The
   *  turn-end snapshot an idle session shows until its next turn, so a branch merged out-of-band
   *  is reflected here. Always sent (false when not); absent only from older runners. */
  branchMerged?: boolean;
  /** Exact tip SHA of the effective worktree branch (see SessionLiveState.branchSha). */
  branchSha?: string;
  /** The branch's commits from its base to `branchSha`, newest first (runner branch_commits.go). Null or
   *  absent when the runner did not read them, which keeps the stored list. */
  branchCommits?: BranchCommit[] | null;
  /** The worktree's actual current HEAD branch (see SessionLiveState.worktreeBranch). */
  worktreeBranch?: string;
  /** See SessionLiveState.defaultMergeTarget. */
  defaultMergeTarget?: string;
  /** SESSION_RELEASE_V1, declared in the body: how a runner on the runner link declares it per request, since the link
   *  carries no request header. The same declaration as the capabilities header. */
  releaseProtocol?: string;
  /** True while the runner's pool drains for an update (docs/runner-update-drain-design.md §7.3): the session keeps no
   *  slot for a follow-up queued behind this turn, and goes back to the queue behind the update instead. Also records
   *  the runner as draining (`runner.heartbeat_draining`). Omitted by a runner that is not draining, and by older ones. */
  draining?: boolean;
}

/**
 * Claude Code counts cost and tokens per process, and a process started with `--resume` restores
 * the totals its transcript last saved, which a killed process never wrote. A completion's
 * `costUsd` and `modelUsage` are such totals; this says whose, so the turn's own share is their
 * difference from the totals booked before (runner-go/claude_running_totals.go).
 */
export interface RunningTotals {
  /** One id per engine process the runner started. */
  process: string;
  /** What that process restored when it started: its first completion is measured from these,
   *  and each later one from the completion before it. Zero for a new conversation, and for a
   *  transcript that saved nothing. */
  restored: { costUsd: number; modelUsage: Record<string, ModelUsage> };
}

/**
 * `TurnCompleteRequest.subtype` for a steer the runner PROVED never reached the engine: Codex
 * refused it before reading the input (no turn to steer, a turn id that had already moved on, a
 * build with no `turn/steer` at all), or it was never sent. The row goes back to being the
 * ordinary `message` it would have been had it arrived a moment later — same row, same seq, same
 * clientTurnId; the kind is the only thing that was ever about timing — and runs when the turn it
 * missed ends.
 *
 * Reserved for PROVABLY undelivered. An unknown outcome (a timeout, an unrecognised refusal, an
 * accepted steer that was never echoed back) must be reported as a failure instead: Codex does not
 * de-duplicate, so re-filing a message it may already have taken is how one prompt gets executed
 * twice. See docs/codex-turn-steer-contract.md §4.3.
 */
export const TURN_COMPLETE_STEER_REQUEUE = 'steer_requeue';

/**
 * `TurnCompleteRequest.subtype` for a `withdraw` turn: the runner asked the engine to drop the steer
 * it names, and `result` is what came of it (SteerWithdrawOutcome), with `error` saying why when it
 * was not `withdrawn`. Only `withdrawn` changes anything: the steer's row goes, as a cancelled
 * queued message's does. Every other outcome leaves the steer exactly where it was, on its way to
 * being read.
 */
export const TURN_COMPLETE_STEER_WITHDRAW = 'steer_withdraw';

/**
 * What asking the engine to drop a steer came to.
 *
 * - `withdrawn`: the engine dropped it unread (claude's `cancel_async_message` answered
 *   `cancelled: true`). Nothing will ever read it.
 * - `already_read`: the engine had taken it into the turn first (`cancelled: false`).
 * - `not_waiting`: the runner holds no such message on its way into the engine — it was read,
 *   it failed, or it belongs to an engine process that is gone.
 * - `failed`: the engine never answered, or refused the request; the message is where it was.
 */
export type SteerWithdrawOutcome = 'withdrawn' | 'already_read' | 'not_waiting' | 'failed';

/** The machine codes DELETE /sessions/:id/turns/:turnId refuses a steer's withdrawal with. */
export const STEER_WITHDRAW_ERRORS = {
  /** The engine had read it already; it is part of the running turn. */
  ALREADY_READ: 'STEER_ALREADY_READ',
  /** The engine has it and has no way to give it back (codex, or a runner that predates withdraw). */
  NOT_WITHDRAWABLE: 'STEER_NOT_WITHDRAWABLE',
  /** The runner did not answer in time; the message was not withdrawn. */
  NO_ANSWER: 'STEER_WITHDRAW_NO_ANSWER',
} as const;

/**
 * One mid-turn message that was leased by a runner process which then died holding it.
 *
 * Whether it reached the engine is not knowable from here, and re-delivering it could execute
 * it twice, so it is not re-filed — it is handed to the process taking the session over, which
 * reports it as undelivered on the session's own event stream (the one place a person reads) and
 * then settles the row.
 */
export interface AbandonedSteer {
  turnId: string;
  /** The message text, so the reporter can render a bubble for one that never got as far as
   *  producing its own `user` event. */
  content: string;
  /** Whether this steer already has a `user` event in the transcript. False means the dead
   *  process never got to announce it, so the report has to open the bubble as well as settle
   *  it; true means the bubble is already there and only needs amending, and emitting a second
   *  one would show the same message twice. */
  announced: boolean;
}

/** Control plane → runner response for POST /runner/sessions/:id/activate-leases. */
export interface ActivateTurnLeasesResponse {
  ok: true;
  /** Steers stranded by the process this activation replaces. Reported, not settled, here: the
   *  activation is retried on transport errors, so a response nobody received must leave the
   *  rows exactly as they were for the next attempt to hand over again. The taking-over runner
   *  settles each one with `subtype: 'steer'` once it has said so on the event stream. */
  abandonedSteers?: AbandonedSteer[];
}

/** One file changed by a worktree-isolated session, as a compact diff summary the runner
 *  computes (git diff baseSha..branch) at terminal completion. `status` is the git
 *  name-status letter (A/M/D/R/...); `additions`/`deletions` are -1 for binary files. */
export interface ChangedFile {
  path: string;
  additions: number;
  deletions: number;
  status: string;
}

/** One commit of a session's branch, as the runner reads it between the branch's base and tip
 *  (runner branch_commits.go). The status bar lists these, newest first. */
export interface BranchCommit {
  sha: string;
  subject: string;
  body?: string;
  /** ISO 8601, the committer date. */
  committedAt: string;
  /** Set when the runner made the commit itself: 'session-end' (work left uncommitted when the
   *  session ended), 'commit-button' (the owner's Commit), 'checkpoint' (a park checkpoint undone
   *  on resume). Absent for a commit the agent made. */
  savedBy?: string;
  files: Array<{ path: string; additions: number; deletions: number }>;
  filesTruncated?: boolean;
}

/** One changed file's full unified-diff text (git diff vs base), reported by the runner
 *  alongside the ChangedFile stats so the web can show a file's diff on demand. `patch` is
 *  absent for binary/omitted files; `truncated` marks a diff dropped for exceeding the size
 *  cap (the web shows a "too large to preview" placeholder). Stored server-side in a side
 *  table (SessionDiff) and fetched only when a file is opened — never on the session payload. */
export interface FilePatch {
  path: string;
  patch?: string;
  truncated?: boolean;
  /** A changed picture's blur-up placeholder (runner-go worktree_image_preview.go): a data URL of a tiny copy, which
   *  the diff drawer draws blurred at `width` × `height`, the picture's own pixel size, while its bytes load. Absent
   *  for anything else, and from runners that predate it. */
  preview?: string;
  width?: number;
  height?: number;
}

/**
 * Runner → control plane: finalize the whole session to a terminal status,
 * distinct from per-turn /turn-complete.
 */
export interface RunFinalizeRequest extends SessionMoveReport {
  status: RunStatus;
  /** Stable UUID for the runner process finalizing this run. Omitted only by legacy runners. */
  leaseOwner?: string;
  /** Claude Code `result` text. */
  result?: string;
  /** Claude Code result `subtype`. */
  subtype?: string;
  error?: string;
  /** What a FAILED run failed with: its last failed turn's classification (§5.1). Absent: not classified, or an
   *  older runner, whose failure is read through the text markers. */
  failure?: RunFailure;
  /** On a FAILED run: its last failed turn's admission flag (§5.2). Absent on other ends and from older runners. */
  admission?: boolean;
  /** On a FAILED run that ended on an engine that did not start: whether no message had been handed to one since the
   *  last turn ended, as TurnCompleteRequest.nothingRan. */
  nothingRan?: boolean;
  /** On a FAILED run: the code the runner decided its end with (RUNNER_FAILURE_CODES, e.g. ENGINE_START_TIMEOUT,
   *  ENGINE_NOT_INSTALLED), as TurnCompleteRequest.failureCode. Absent from older runners. */
  failureCode?: string;
  /** @deprecated Legacy alias for runtimeSessionId, still sent by older runners. Accepted only
   *  as a fallback when runtimeSessionId is absent; never stored separately. */
  claudeSessionId?: string;
  runtimeSessionId?: string;
  numTurns?: number;
  durationMs?: number;
  costUsd?: number;
  usage?: TokenUsage;
  modelUsage?: Record<string, ModelUsage>;
  // ── Worktree isolation outcome (see Session.branch/baseSha/changedFiles) ──
  /** The session's worktree branch, echoed back so the server persists it. */
  branch?: string;
  /** Commit the branch forked from (workDir HEAD at claim). */
  baseSha?: string;
  /** Per-file diff summary of the branch vs its base; empty when nothing changed. */
  changedFiles?: ChangedFile[];
  /** Per-file unified diffs (capped) of the committed branch vs base, for on-demand viewing. */
  changedDiff?: FilePatch[];
  /** What the runner did: 'worktree' (isolated) | 'shared-nogit' (no git → shared dir). */
  isolationStatus?: string;
  /** The repo's candidate merge-target branches at completion (see SessionLiveState.mergeTargets),
   *  so the ended session's "Merge to…" dropdown is populated. */
  mergeTargets?: string[];
  /** See SessionLiveState.defaultMergeTarget. */
  defaultMergeTarget?: string;
  /** The worktree's actual HEAD branch at completion (see SessionLiveState.worktreeBranch); lets
   *  the server flag / offer "Adopt" for a session that finished on an in-worktree checkout -b branch. */
  worktreeBranch?: string;
  /** The runner verified that HEAD was detached at completion. */
  worktreeDetached?: boolean;
  /** The tip of that branch once finalization has committed what the session left, the finalize
   *  commit included: what a finished task's work is frozen as (contract §10.5 O-L4). Absent on a
   *  park checkpoint, which the next resume undoes, and from older runners — the tip the last live
   *  report gave then stands. */
  branchSha?: string;
  /** The branch's commits from its base to `branchSha`, newest first (runner branch_commits.go). Null or
   *  absent when the runner did not read them, which keeps the stored list. */
  branchCommits?: BranchCommit[] | null;
  /** Why the session's work did NOT reach its branch — the runner could not stage or could not
   *  commit it. Absent on every finalize that captured the work, and from runners too old to say.
   *
   *  It exists because the two outcomes are otherwise the same bytes: a run that changed nothing
   *  and a run whose entire output is still uncommitted in its checkout both arrive with no
   *  `changedFiles`. Without this the difference lived only in the runner's own log, which is how a
   *  task reaches DONE on a passing acceptance command with not one commit on its branch. */
  captureError?: string;
  /** GIT_IDENTITY_MISSING when the work was not committed because git has no name or email for `captureErrorRoot`, the
   *  repository whose .git/config the answer is saved to: the control plane pauses the commit and asks the owner. */
  captureErrorCode?: string;
  captureErrorRoot?: string;
  /** The checkout's measured `git status` once finalization is done with it, rather than the
   *  assumption that finalizing made it clean. True means the checkout still holds the only copy of
   *  something and the ended session's Commit action is the way to get it onto the branch. Absent
   *  from older runners, which the server reads as the historical "finalize left it clean". */
  worktreeDirty?: boolean;
}

/**
 * Control plane → runner response for POST /runner/sessions/:id/finalize. `keepCheckout`
 * tells the runner whether to preserve the session's isolated worktree checkout: kept for
 * Open resumable ends (idle-park / user-end / cancel), dropped when the session was completed
 * (including task-done) or deleted. A reopened Completed session can create a fresh checkout.
 */
export interface RunFinalizeResponse {
  ok: boolean;
  keepCheckout: boolean;
}

/**
 * Runner → control plane under SESSION_RELEASE_V1: POST /runner/sessions/:id/release. The runner's engine is gone and
 * its checkout finalized; the session is released. It is the finalize report with no status word: the server reads
 * what the release is from the facts it holds. An end somebody asked for settles as asked (`end_reason`); a release
 * after a failed turn this hold reported is a failure (FAILED); any other release is a stop nobody asked for
 * (CANCELLED, and the turn it cuts off ends CANCELLED). Answered with RunFinalizeResponse. Refused without the
 * capability declared on the request.
 */
export interface RunReleaseRequest extends Omit<RunFinalizeRequest, 'status' | 'claudeSessionId'> {
  /**
   * The run failed with no turn the runner could report (an engine that died or never started before it read a turn
   * from the inbox). Only 'FAILED': the turn the release cuts off (in flight, else the oldest queued, else the latest)
   * records FAILED with `error`, and the release is a failure. Ignored when an end was asked for: an end somebody asked
   * for is a stop, not a failure.
   */
  cutOffTurnOutcome?: 'FAILED';
  /** SESSION_RELEASE_V1, declared in the body (see TurnCompleteRequest.releaseProtocol). */
  releaseProtocol?: string;
}

/** @deprecated Compatibility type alias; use {@link RunFinalizeRequest}. */
export type SessionCompleteRequest = RunFinalizeRequest;
/** @deprecated Compatibility type alias; use {@link RunFinalizeResponse}. */
export type SessionCompleteResponse = RunFinalizeResponse;

/** Runner → control plane: given the session ids of leftover worktree checkouts, ask which
 *  are safe to garbage-collect. Sent by the runner's startup worktree GC. */
export interface WorktreesRemovableRequest {
  ids: string[];
}

/** Control plane → runner: the subset of the queried ids whose checkout may be removed —
 *  a session that was completed or deleted, or is no longer a session at all.
 *  Any id absent from this list belongs to a still-resumable session and must be kept. */
export interface WorktreesRemovableResponse {
  removable: string[];
  /** The queried ids that are kept because their session is at rest on this runner, each with the
   *  branch its next message resumes it from. Not a verdict on the checkout: a runner short of disk
   *  judges that itself. Absent from an older control plane, and a runner reads absence as none. */
  resumable?: { id: string; branch: string }[];
  /** The queried ids that are kept but whose session is over on this runner: ended, or its run finished,
   *  with no retry armed. Nobody is waiting on its checkout, so that goes before a waiting session's, but by the
   *  same rule: a message can still resume it from `branch` (null when it has none), and what only the checkout
   *  holds would be gone. Absent from an older control plane, and a runner reads absence as none. */
  ended?: { id: string; branch: string | null }[];
}

/**
 * Runner → control plane: the outcome of a {@link MergeCommand}. `merged` advanced main
 * (mergedSha is the new HEAD); `conflict` means the merge was aborted cleanly; `error`
 * means a precondition failed (workDir not on a clean main, branch missing, …). `message`
 * carries git's stderr / the precondition for the UI. `released` is the one status that is
 * not an outcome: the runner drained before touching the repo, so the request goes back to
 * unclaimed and the successor process performs it.
 */
export interface SessionMergeResultRequest {
  /** Absent only for an in-flight command issued by a pre-fence control plane. */
  operationId?: string;
  leaseOwner?: string;
  /** `pull_request`: GitHub refused the target because of its rules, so the replayed tip was pushed to the
   *  command's `landingRef` instead (`pushedSha`) and the control plane lands it through a pull request
   *  (docs/design/protected-branch-landing.md §4.6). Only a runner handed `landVia` reports it. */
  status: 'merged' | 'conflict' | 'error' | 'released' | 'pull_request';
  mergedSha?: string;
  /** With `pull_request`: the commit the landing branch holds, read back from the remote. */
  pushedSha?: string;
  /** With `pull_request`: why the target was not pushed, in GitHub's words; absent when it was not tried. */
  pushRefusal?: string;
  /** The command's `landVia`, echoed: `PUSH_AS_ME` says the refused target push was the owner's (§5.4). */
  landVia?: import('./pull-request-landing').LandVia;
  /** With `merged`: the target push carried the owner's own GitHub token and GitHub took it (§5.2). */
  pushedAs?: 'OWNER';
  /** With `pushedAs`: the rules GitHub said the push bypassed, its "Bypassed rule violations" lines. */
  bypassedRules?: string[];
  /** Exact source-branch tip replayed by this merge. Persisted so later worktree reports can
   *  detect new commits without relying on ancestry or patch-id equivalence. */
  sourceSha?: string;
  /** `[K6]` §7: the target already contained `sourceSha`, so this merge moved nothing —
   *  `targetShaBefore` and `mergedSha` are the same commit and no rebase ran. A flag rather than a
   *  fifth `status` value on purpose: `status` is validated against a closed set, so a new value
   *  would be rejected by an older control plane and the runner would report a completed merge
   *  forever. An older control plane ignores this and records `MERGED`, which is true; a current
   *  one records §13.7 MR2's `ALREADY_MERGED`, which keeps "the target moved" and "it was already
   *  there" different facts. */
  alreadyMerged?: boolean;
  /** The branch this merge advanced, the tip it had before, and the base the source was replayed
   *  onto. Together with `sourceSha`/`mergedSha` they are what makes the merge RECEIPT the control
   *  plane records (§13.5) checkable against the repository afterwards. Omitted by older runners:
   *  the receipt is still written, naming what it knows. */
  targetBranch?: string;
  targetShaBefore?: string;
  rebaseBaseSha?: string;
  /** Paths git reported as conflicting, for `status: 'conflict'`. */
  conflicts?: string[];
  message?: string;
  recovery?: import('./mergeRecovery').MergeRecovery;
  /** With `error`: GIT_IDENTITY_MISSING when git has no name or email for `root`, the repository whose .git/config the
   *  answer is saved to. Nothing was written; the control plane pauses the merge and asks the owner for one. */
  code?: string;
  root?: string;
}

/**
 * Runner → control plane: the outcome of a {@link CommitCommand}. `committed` advanced the
 * branch (the worktree is now clean); `nochange` means there was nothing to commit; `error`
 * means the commit failed (no worktree, git error). `message` carries git's stderr.
 * `released` is the one status that is not an outcome: the runner drained before touching
 * the repo, so the request goes back to unclaimed and the successor process performs it.
 */
export interface SessionCommitResultRequest {
  /** Absent only for an in-flight command issued by a pre-fence control plane. */
  operationId?: string;
  leaseOwner?: string;
  status: 'committed' | 'nochange' | 'error' | 'released';
  message?: string;
  /** For `error`: the runner's own plain-language sentence about why the commit failed and what
   *  to do about it, beside git's words in `message`. Absent when it has nothing better to say. */
  summary?: string;
  /** With `error`: GIT_IDENTITY_MISSING when git has no name or email for `root`, the repository whose .git/config the
   *  answer is saved to. Nothing was committed; the control plane pauses the commit and asks the owner for one. */
  code?: string;
  root?: string;
}

/**
 * Runner → control plane: a freshly recomputed live worktree diff, pushed in response to a
 * 'diff' inbox control turn (the web opened a file whose stored patch lagged the worktree).
 * Mirrors the live fields of {@link TurnCompleteRequest}: the server overwrites the session's
 * `changedFiles` and the SessionDiff side-table `patches` so list and diff are consistent
 * again, fixing the "No diff to preview" gap for files added/changed since the last turn end.
 */
export interface SessionDiffResultRequest {
  /** The healed base commit used for this recomputed diff snapshot. If a legacy Go encoder omits
   *  an empty `changedFiles` slice, its presence still denotes a newly computed clean snapshot. */
  baseSha?: string;
  changedFiles?: ChangedFile[];
  changedDiff?: FilePatch[];
  worktreeDirty?: boolean;
  /** Whether the branch already landed in the default merge target (see SessionLiveState).
   *  Recomputed with the diff, so opening the diff drawer refreshes it for an idle session. */
  branchMerged?: boolean;
  /** Exact tip SHA of the effective worktree branch (see SessionLiveState.branchSha). */
  branchSha?: string;
  /** The branch's commits from its base to `branchSha`, newest first (runner branch_commits.go). Null or
   *  absent when the runner did not read them, which keeps the stored list. */
  branchCommits?: BranchCommit[] | null;
  /** The worktree's actual current HEAD branch (see SessionLiveState.worktreeBranch). */
  worktreeBranch?: string;
}

export interface ArtifactResultRequest {
  requestId: string;
  status: 'uploaded' | 'missing' | 'error';
  attachmentId?: string;
  message?: string;
  errorCode?: 'too_large';
}

/**
 * Which field a session-search hit matched on. Ordered by how strong a signal it is when the
 * user is trying to re-find a session, which is exactly the order the server ranks by:
 * a title hit is almost always the one you meant; a hit buried in one message is the weakest.
 * `recent` is not a match at all — it tags the rows returned for an empty query, where the
 * palette doubles as a session switcher.
 */
export type SessionSearchMatchField =
  'id' | 'title' | 'prompt' | 'reply' | 'message' | 'branch' | 'agent' | 'task' | 'recent';

/** One row of GET /sessions/search. Deliberately thinner than a session-list row — the palette
 *  renders a title, a status glyph, an agent name and a snippet, and nothing else. */
/** A search hit carries the six session facts, the Background mark's inputs and the failure reason
 *  (SessionPhaseFields, SessionBackgroundFields, SessionFailureFields) as the list row does; all absent from an older
 *  control plane. */
export interface SessionSearchHit
  extends Partial<SessionPhaseFields>, Partial<SessionBackgroundFields>, Partial<SessionFailureFields> {
  id: string;
  title: string;
  /** @deprecated Raw runner status; retained as a wire-compatible alias of `runStatus`. */
  status: string;
  /** Raw runner/process status. */
  runStatus: string;
  /** @deprecated Combined lifecycle state; use `runState` + `lifecycleState`. */
  sessionState: SessionState;
  /** Execution outcome, independent of where the session is filed. */
  runState: SessionRunState;
  /** Canonical list membership, independent of the execution outcome. */
  lifecycleState: SessionLifecycleState;
  /** @deprecated Compatibility representation; use `lifecycleState`. */
  filingState: SessionFilingState;
  agent: { id: string; name: string } | null;
  runnerId: string | null;
  taskId: string | null;
  taskTitle: string | null;
  lastTurnAt: string | Date | null;
  /** The session list's order key (session.listed_at): moves only when the session changes for its owner. Absent from
   *  an older control plane. */
  listedAt?: string | Date | null;
  createdAt: string | Date;
  /** Set when the session has been moved to Completed. */
  completedAt: string | Date | null;
  /** @deprecated Compatibility alias of `completedAt`. */
  archivedAt: string | Date | null;
  deletedAt: string | Date | null;
  /** Why the session ended. Not a run outcome — every deliberate end resolves to
   *  `runState=ENDED` — but carried so a result row can explain itself the same way the session
   *  list does, and so `deriveSessionRunState` can tell a stopped turn from an ended session. */
  endReason: string | null;
  matchField: SessionSearchMatchField;
  /** A whitespace-collapsed window around the match, or null for a `recent` row. Clients
   *  highlight by locating the query inside it — no offset is carried, since collapsing the
   *  whitespace would invalidate one anyway. */
  snippet: string | null;
  /** What drives the session. Every row a search answers is a CONVERSATION — LANDING rows are
   *  excluded from every list — but the field is carried so a row read anywhere names its kind.
   *  Absent from servers older than migration 0436. */
  sessionKind?: SessionKind;
}

/** GET /sessions/search. `contentSearched` is false when the query was too short to search
 *  conversation text (see CONTENT_MIN_CHARS), so the UI can say so rather than quietly
 *  returning metadata-only results. */
export interface SessionSearchResponse {
  q: string;
  contentSearched: boolean;
  /** Every session the query matched, even when `hits` was capped — the palette has no paging, so
   *  without this a query whose matches overflow one page is indistinguishable from one that found
   *  exactly a page's worth. On an empty query (recents) it is simply `hits.length`. */
  total: number;
  hits: SessionSearchHit[];
}

/** One matching event or sanitized timeline marker from GET /sessions/:id/events/search — a place
 *  in the open transcript, reached by loading back to `seq` or jumping via `?around=<around>`. */
export interface EventSearchHit {
  /** Event sequence number for run_event hits, or the nearest preceding event seq (0 for head) for
   *  timeline marker hits so clients that only read `seq` keep decoding cleanly. */
  seq: number;
  /** The run_event type ('user' | 'assistant' | 'thinking' | 'tool_use' | 'tool_result' | …) or
   *  `'marker'` for a sanitized timeline marker hit. */
  type: string;
  /** The tool's name for a tool_use/tool_result hit, null otherwise. */
  toolName: string | null;
  ts: string | Date;
  /** A whitespace-collapsed window around the match — around the whole phrase where the event
   *  contains it, and around the query's longest word otherwise, since a hit only has to mention
   *  every word. What to mark is found by the client inside the finished snippet, the same way the
   *  ⌘K palette does: collapsing shifts every position, so no offset can be carried. */
  snippet: string;
  /** Jump target usable directly with `GET /sessions/:id/events/page?around=<around>` (set on
   *  timeline marker hits as `<kind>:<refId>`). */
  around?: string;
  /** Canonical timeline marker id (`<kind>:<refId>`) when this hit matched a sanitized timeline marker. */
  markerId?: string;
  /** Timeline marker family when this hit matched a sanitized timeline marker. */
  markerKind?: TimelineMarkerKind;
}

/** GET /sessions/:id/events/search — find within one session, over its whole history rather
 *  than the tail the client happens to have loaded. */
export interface EventSearchResponse {
  q: string;
  /** Every match in the session, even when `hits` was capped — so the UI can say "showing 100
   *  of 240" instead of implying the list is everything. Exact unless `totalCapped`. */
  total: number;
  /** Set when counting stopped at its ceiling rather than reaching the end: `total` is then a
   *  floor, to be shown as "1000+". Counting the rest cannot stop early and costs a full scan of
   *  the session — 9s on the largest one here — for a label that says the same thing either way. */
  totalCapped?: boolean;
  /** Newest first: the matches nearest what the user is reading come first, and the tail of a
   *  long list is the part that gets cut. */
  hits: EventSearchHit[];
}

// ── integration jobs (docs/project-integration-line-contract.md §2) ────────────────────────────

/** One task dependency edge between a dependent task and its prerequisite. */
export interface TaskDependencyDto {
  id: string;
  taskId: string;
  dependsOnTaskId: string;
  /** When false (default), J9 releases on `integration_ref` or `upstream_ref`. When true, J9 waits for `upstream_ref` (`main`). */
  waitForUpstream: boolean;
  createdAt: string;
}

/** Payload for adding a dependency edge (`POST /tasks/:id/dependencies`). */
export interface AddTaskDependencyDto {
  dependsOnTaskId: string;
  waitForUpstream?: boolean;
}

/** What a job is putting where. Only LAND_TASK has a producer today; promotions are §3.
 *  `OBSERVE_LANDING` puts nothing anywhere: it reads whether delivered commits are already on the
 *  line (§10.6, 0453). `PREPARE_CANDIDATE`, `LANDING_STEP_SHELL`, and `LAND_CANDIDATE` are
 *  Agent-First Landing Phase 1 primitives (docs/design/agent-first-landing.md §7.1, 2230);
 *  `STAGE_TASK` is Phase 2's check-free ~2s staging job (§5.1, 2235). */
export type IntegrationJobKind =
  | 'LAND_TASK'
  | 'STAGE_TASK'
  | 'CHECK_PROMOTION'
  | 'LAND_PROMOTION'
  | 'OBSERVE_LANDING'
  | 'PREPARE_CANDIDATE'
  | 'LANDING_STEP_SHELL'
  | 'LAND_CANDIDATE';

/** Where a job is, or stopped. The three failures differ because they need different people.
 *  `NOTHING_TO_LAND` is neither: the branch the line was handed carried nothing of the task's, so
 *  there was no landing to make (0300). It is not `ALREADY_LANDED`, which an empty branch reaches
 *  trivially — every branch's fork point is in the target it forked from. `OBSERVED` is how an
 *  `OBSERVE_LANDING` job ends when it has looked (§10.6, 0453). */
export type IntegrationJobState =
  | 'QUEUED' | 'RUNNING' | 'LANDED' | 'ALREADY_LANDED' | 'NOTHING_TO_LAND' | 'READY'
  | 'CONFLICT' | 'CHECK_FAILED' | 'ERROR' | 'CANCELLED' | 'SUPERSEDED' | 'OBSERVED'
  // The attempt's tested commit is on its landing branch and the landing waits for GitHub
  // (docs/design/protected-branch-landing.md §4.2). In flight, not final, and not RUNNING: no runner holds it.
  | 'PULL_REQUEST';

/** The step the runner is on, or the one it stopped at. `OBSERVE` is an `OBSERVE_LANDING` job's
 *  step after its fetch (§10.6, 0453). */
export type IntegrationJobPhase =
  'FETCH' | 'MAIN_SYNC' | 'REBASE' | 'MERGE' | 'CHECK' | 'VERIFY' | 'PUSH' | 'OBSERVE';

/** One command run on the combined tree before anything is pushed (§2.4 J-S5). */
export interface IntegrationCheckSpec {
  /** TASK_ACCEPTANCE is the task's own command; LANDING_CHECK and MERGE_CHECK are the project's layers. */
  name: 'TASK_ACCEPTANCE' | 'MERGE_CHECK' | 'LANDING_CHECK';
  command: string;
  expectedExitCode: number;
  timeoutSeconds: number;
}

/** What one check came to. `exitCode` is null when the command never produced one. */
export interface IntegrationCheckResult extends Omit<IntegrationCheckSpec, 'timeoutSeconds' | 'name'> {
  /**
   * The runner's three checks, or GITHUB_CHECK: a required check GitHub ran on the landing's pull request and that
   * failed (docs/design/protected-branch-landing.md §4.5 J-T16), written by the server, never reported by a runner.
   * Its `command` is the check's name on GitHub, `outputTail` the clipped, redacted log, and `github` the rest.
   */
  name: IntegrationCheckSpec['name'] | 'GITHUB_CHECK';
  /** Set on a GITHUB_CHECK only. */
  github?: IntegrationGithubCheck;
  scope?: 'COMBINED' | 'BASELINE';
  /** The exact tree measured by the baseline check, before it ran (K4). */
  treeSha?: string;
  /** A landing check not run: PATHS_EXEMPT names the `files` that changed (§11 K2), TASK_EXEMPT the
   *  `reason` its task is exempt (§12.15 P-C2). */
  skipped?: 'PATHS_EXEMPT' | 'TASK_EXEMPT';
  files?: string[];
  reason?: string;
  exitCode: number | null;
  timedOut: boolean;
  /** True when the check (or a process in its tree) ended by SIGKILL / exit 137 or an observed OOM kill. */
  killed?: boolean;
  durationMs: number;
  /** The last 16 KB of combined output — what a person reads to know why it is red. */
  outputTail: string;
  /** LANDING_STEP_SHELL whose command exited wrong: the same command run again in the baseline view. */
  baseline?: IntegrationCheckBaselineRun;
}

/**
 * A failed landing step's command run again with the base commit's files under the candidate HEAD
 * (docs/landing-agent-first-design.md §3.1). `error` says why no run could be compared, and then nothing else is set.
 * A runner from before the baseline view sends none, which the server reads as NOT_COMPARABLE.
 */
export interface IntegrationCheckBaselineRun {
  baseSha: string;
  exitCode?: number;
  durationMs?: number;
  outputTail?: string;
  error?: string;
}

/** A required check GitHub ran on a landing's pull request, as a GITHUB_CHECK result records it (§4.5). */
export interface IntegrationGithubCheck {
  /** GitHub's conclusion: failure, timed_out, cancelled, action_required, startup_failure, or a status's error. */
  conclusion: string;
  /** The check's page on GitHub. */
  url: string | null;
  pullRequest: { number: number; url: string };
  /** The head the check ran on: the commit Orbit pushed. */
  headSha: string;
}

/**
 * Control plane → runner: one claimed integration job (§2.3).
 *
 * Everything the runner needs is here, because the runner does not read the database: the refs, the
 * working directory whose checkout it borrows, the checks to run, and the lease the result is fenced
 * to.
 */
export interface IntegrationJobCommand {
  /** The job row's UUID, echoed byte-for-byte (never a public id). */
  jobId: string;
  kind: IntegrationJobKind;
  /** Increases on every claim or takeover; results are fenced to (leaseOwner, claimGeneration). */
  claimGeneration: string;
  /** The process this claim belongs to: the heartbeat's own `leaseOwner`. */
  leaseOwner: string;
  /** The checkout to work from. The job builds a throwaway worktree beside it and removes it. */
  workDir: string;
  remoteName: string;
  refAuthority: 'REMOTE' | 'RUNNER_LOCAL';
  /** All three full names (`refs/heads/…`). */
  targetRef: string;
  upstreamRef: string;
  sourceRef: string;
  /** LAND_TASK: the source session's baseSha, the anchor a rebase replays from. */
  sessionBaseSha?: string;
  /** CHECK_PROMOTION / LAND_PROMOTION: the exact commit the owner is being asked about (§3.4 M-S1).
   *  The runner works from this rather than from wherever the source ref has got to since. Absent
   *  for a TASK_BRANCH candidate whose check has not run yet: nobody here has read the repository,
   *  so the runner resolves the source ref itself and reports what it resolved (0293). */
  sourceSha?: string;
  /** CHECK_PROMOTION / LAND_PROMOTION: which kind of source this is, because the two land
   *  differently (M6) — a project branch as a merge commit onto the upstream, a task branch as a
   *  rebase the upstream then fast-forwards to (§3.4 M-S2, appendix A-Q7). */
  promotionSourceKind?: 'PROJECT_BRANCH' | 'TASK_BRANCH';
  /** LAND_PROMOTION: the upstream tip the promotion's last passing check ran against, and the tree
   *  that check produced. M-S2 and M-S3 compare both — the same upstream must reproduce the same
   *  tree, and an upstream that moved must be checked again before anything lands. */
  upstreamShaChecked?: string;
  mergeTreeSha?: string;
  /** LAND_PROMOTION queued by the project's Automatic setting rather than by the owner's press
   *  (§3.3 M-T11). Such a landing is authorized onto `upstreamShaChecked` and nowhere else: a runner
   *  that finds the upstream anywhere else merges nothing, checks nothing, and reports `READY` so the
   *  promotion goes back to the owner as a card (M-T12). Sent only to a runner that declared
   *  `promotion-automatic-land/v1`; absent on every other job. */
  automatic?: boolean;
  checks: IntegrationCheckSpec[];
  /** LAND_TASK of a task exempt from the project's landing check (§12.15 P-C2): why. `checks` already
   *  leaves the landing check out; this is only what the runner records as the skipped
   *  `{ name: 'LANDING_CHECK', skipped: 'TASK_EXEMPT', reason }`. An older runner ignores it, and the
   *  control plane records that skip itself when the landing lands. */
  landingCheckExemptReason?: string;
  /** Somebody asked for this job to stop. Today's runner reads it once, when it starts the job (and
   *  a takeover's new process reads the request its claim carries), so a request written while a
   *  legacy job runs only takes effect if the job is claimed again; the progress protocol adds it to
   *  every answer (§2.2 J-T4, J-T12). */
  cancelRequested: boolean;
  /** Earlier landings on this job's serial key whose push outcome the control plane could not know
   *  (ERROR · PUSH_OUTCOME_UNKNOWN) and that have no receipt yet (J12). After its fetch the runner
   *  asks git whether each one's tested commit is already an ancestor of the target, and reports
   *  which are. An older runner ignores the field, and the control plane leaves those results to a
   *  coordinator as it always did. */
  unknownPushes?: IntegrationUnknownPush[];
  /** The v2 progress protocol (§2.2 J-T4): before it pushes, the runner reports `phase = PUSH` and
   *  waits for the answer. Sent only to a claim whose `progress_protocol` this server wrote as
   *  `v2`; absent on every legacy claim, whose runner pushes without asking. */
  reportBeforePush?: true;
  /** OBSERVE_LANDING only (§10.6 O-J2): the tasks the claim found waiting to be observed, each with
   *  the commit its work was delivered as and the commit that work forked from. Sent only to a runner
   *  that declared `integration-observe/v1`; absent on every other kind. */
  observeTasks?: IntegrationObserveTask[];
  /** LAND_TASK / LAND_PROMOTION: how this attempt reaches its target (docs/design/protected-branch-landing.md §3),
   *  fixed when it was handed out. Sent only to a runner that declared `integration-pull-request/v1`; absent, the
   *  runner pushes the target as it always did. */
  landVia?: import('./pull-request-landing').LandVia;
  /** With `landVia` PULL_REQUEST or PUSH_AS_ME: the branch the tested commit goes to when GitHub refuses the target
   *  because of the branch's rules, `refs/heads/orbit/land/<landing session id>` (§4.1). */
  landingRef?: string;
  /** The commit Orbit last pushed to `landingRef`, for the push's lease; absent when Orbit has pushed none. */
  landingRefSha?: string;
  /** The landing subject already has an open Orbit pull request: push only the landing branch, never the target
   *  (§3, §9 item 2). */
  pullRequestOpen?: true;
  /** PREPARE_CANDIDATE / LANDING_STEP_SHELL / LAND_CANDIDATE: candidate UUID (agent-first-landing.md §7.1). */
  candidateId?: string;
  /** PREPARE_CANDIDATE / LANDING_STEP_SHELL / LAND_CANDIDATE: holding ref `refs/heads/orbit/candidate/<candidateId>`. */
  candidateRef?: string;
  /** PREPARE_CANDIDATE: ordered source commits/refs to merge or rebase onto upstreamRef. */
  candidateSourceCommits?: Array<{ taskId?: string; sha: string; ref?: string }>;
  /** PREPARE_CANDIDATE: holding refs of this codebase's candidates that settled without landing and that no job
   *  still uses, for the runner to delete (answered as `retiredCandidateRefsDeleted`). */
  retiredCandidateRefs?: string[];
  /** LANDING_STEP_SHELL / LAND_CANDIDATE: exact candidate commit SHA and tree SHA to verify or land (J2). */
  candidateCommitSha?: string;
  candidateTreeSha?: string;
  /** LANDING_STEP_SHELL: plan step UUID and shell execution specification. */
  planStepId?: string;
  shellStep?: {
    name: string;
    command: string;
    cwd?: string;
    expectedExitCode?: number;
    /** The step's wall-clock ceiling in seconds; omitted, the runner's 3-hour default. */
    timeoutSeconds?: number;
    /**
     * Run in a fresh sandbox per claim instead of on the host (§6.4.1). Handed only to a runner that declared
     * LANDING_STEP_SANDBOX_CAPABILITY, so an older one never runs such a step on its host.
     */
    sandbox?: ShellStepSandboxSpec;
  };
  /** LANDING_STEP_SHELL: the candidate's base commit, whose tree a failed step is run again on (§3.1 baseline view). */
  baselineSha?: string;
  /** LAND_CANDIDATE: require GitHub PR transport when pinned by a project's hard guardrails. */
  requireGithubPr?: boolean;
  /** LAND_CANDIDATE: may be carried onto a target that moved. Handed only to a runner that declared
   *  LANDING_FAST_CARRY_CAPABILITY, and absent when the candidate has to be checked again on any move. */
  fastCarry?: LandingFastCarryOffer;
}

/** One task an OBSERVE_LANDING looks for (§10.6 O-S2): its frozen delivered identity (O-L4). */
export interface IntegrationObserveTask {
  taskId: string;
  deliveredSha: string;
  /** Null when no fork point was recorded. */
  baseSha: string | null;
}

/** What an OBSERVE_LANDING saw of one task (§10.4, §10.6 O-S2), in the command's order. */
export interface IntegrationObservation {
  taskId: string;
  deliveredSha: string;
  baseSha: string | null;
  /** `delivered_sha` is an ancestor of the upstream tip the job fetched. */
  onUpstream: boolean;
  /** The same of the integration line's tip; null on a MAIN line, where the line is the upstream. */
  onIntegrationLine: boolean | null;
  /** `delivered_sha` equals its fork point: the branch carried no commit of its own. */
  empty: boolean;
  /** `git cherry` found every change of base..delivered in the upstream; null when the runner did not
   *  have those commits. */
  fullyApplied: boolean | null;
}

/** One earlier landing the control plane could not read the push outcome of, as a command names it
 *  (J12): the job, and the commit it tested and would have pushed. */
export interface IntegrationUnknownPush {
  jobId: string;
  testedSha: string;
}

/** That same landing after the runner asked git: `landed` is whether its tested commit is now an
 *  ancestor of the target. Only an entry git answered for is reported, so an absent one means
 *  "cannot tell", never "not landed". */
export interface IntegrationUnknownPushCheck {
  jobId: string;
  landed: boolean;
}

/** The named sub-step a v2 claim is on, beside `phase` (§2.2 J-T4). It does not widen
 *  `IntegrationJobPhase`: waiting for this runner's own integration lock happens inside FETCH, and
 *  preparing the tree inside CHECK. */
export type IntegrationJobStep = 'WAITING_LOCAL_LOCK' | 'PREPARE';

/** The check a v2 claim is running, as its progress reports name it (§2.1, §2.2 J-T4). The job
 *  row's `checks` holds FINISHED results in a different shape; this one is the check in flight. */
export interface IntegrationJobCurrentCheck {
  name: 'TASK_ACCEPTANCE' | 'MERGE_CHECK' | 'LANDING_CHECK';
  /** Position of this check in the run, from 1, and how many the run has in all. */
  index: number;
  count: number;
  budgetSeconds: number;
  startedAt: string;
}

/** Runner → control plane: still working (POST /runner/integration-jobs/:jobId/progress). Every
 *  field past the fence is optional: a legacy runner sends only the first three and is still
 *  served the same way. */
export interface IntegrationJobProgressRequest {
  claimGeneration: string;
  leaseOwner: string;
  phase: IntegrationJobPhase;
  /** The named sub-step, while one is (J-T4). Absent between steps. */
  step?: IntegrationJobStep;
  /** Which round inside this claim, from 1: a landing may retry its push onto a moved target. */
  round?: number;
  /** The check in flight, while one is. */
  check?: IntegrationJobCurrentCheck;
  /** How long the current step's output has been idle. The server writes `output_moved_at` as the
   *  instant it received this report minus this; absent is "not measured". */
  outputIdleMs?: number;
  /** Bytes this step has produced so far. */
  outputBytes?: number;
  /** Upstream moved under the job while it worked, for a reader of the timeline. */
  upstreamMoved?: { from: string; to: string; commits?: number };
  /** The synchronous PUSH report's facts (J12), sent on `phase = PUSH` and nowhere else: the commit
   *  about to be pushed, its tree, the commit it replays or merges into it, and the target tip it
   *  expects. The control plane writes them on the row while the claim still holds it, so a job
   *  whose push outcome later becomes unknown leaves the next landing on its serial key enough to
   *  check — and, if the push did happen, to write the receipt nobody got to report. */
  testedSha?: string;
  testedTreeSha?: string;
  sourceSha?: string;
  targetShaBefore?: string;
}

/** Control plane → runner: the renewal was taken, and — a stop signal in the other direction —
 *  whether somebody asked this job to stop (§2.2 J-T4). A v2 runner that reads `true` kills the
 *  check's process group and answers CANCELLED. A 409 STALE_CLAIM / 409 ALREADY_FINAL / 404 is
 *  the same signal with no answer left to report into. */
export interface IntegrationJobProgressResponse {
  accepted: true;
  cancelRequested: boolean;
}

/** The check a chunk of output belongs to (POST /runner/integration-jobs/:jobId/output, contract
 *  §2.2 J-T4, §2.9 LS2). `index` is the check's position in the run, from 1. */
export interface IntegrationJobOutputCheck {
  name: 'TASK_ACCEPTANCE' | 'MERGE_CHECK' | 'LANDING_CHECK';
  index: number;
}

/** Runner → control plane: one chunk of a running check's combined output, uploaded as it is
 *  written. Only a v2 claim uploads; a legacy claim keeps the 16 KB tail its result already carries.
 *
 *  A chunk is fenced on the claim the same way a progress report is: a 409 STALE_CLAIM / 409
 *  ALREADY_FINAL or a 404 is a claim that can never be written into again, and the runner stops
 *  uploading. `seq` numbers the chunks of one check from 0, so a resend is the chunk already stored
 *  rather than a second copy. `text` is redacted by the runner before it leaves the machine. */
export interface IntegrationJobOutputRequest {
  claimGeneration: string;
  leaseOwner: string;
  check: IntegrationJobOutputCheck;
  seq: number;
  text: string;
}

/** Control plane → runner: the chunk was taken (or was already stored under its seq). */
export interface IntegrationJobOutputResponse {
  accepted: true;
}

/** Runner → control plane: give a claimed job back to the queue (POST
 *  /runner/integration-jobs/:jobId/release, contract §2.2 J-T11). Sent by a stopping runner for a job
 *  it did not start, or one it stopped before its push: nothing was pushed under this claim. */
export interface IntegrationJobReleaseRequest {
  claimGeneration: string;
  leaseOwner: string;
}

/** Control plane → runner: `released` when the job went back to the queue, to be claimed by the next
 *  heartbeat that asks for work. Otherwise `state` is what it ended as instead: CANCELLED when
 *  somebody had asked it to stop, since a queued job with a stop request is never claimed (J-T12). */
export interface IntegrationJobReleaseResponse {
  released: boolean;
  state: IntegrationJobState;
}

/** Runner → control plane: what the job came to (POST /runner/integration-jobs/:jobId/result). */
export interface IntegrationJobResultRequest {
  baselineRed?: boolean;
  claimGeneration: string;
  leaseOwner: string;
  /** A terminal state. QUEUED and RUNNING are refused: a result is a result. */
  state: IntegrationJobState;
  phase?: IntegrationJobPhase;
  sourceSha?: string | null;
  targetShaBefore?: string | null;
  upstreamSha?: string | null;
  mainSyncSha?: string | null;
  /** What the checks ran on, and its tree. A LANDED result must carry both. */
  testedSha?: string | null;
  testedTreeSha?: string | null;
  /** What ended up on the branch, and its tree. The control plane refuses a LANDED whose landed
   *  tree differs from the tested one — the database refuses it too (J2). */
  landedSha?: string | null;
  landedTreeSha?: string | null;
  aheadOfUpstream?: number | null;
  /** With NOTHING_TO_LAND: whether the source tip is an ancestor of the upstream, as the runner
   *  measured it (0346). The only fact §1.4 lets that answer out of a criterion's roll-up on;
   *  absent is "not measured", which an older runner sends, and withholds. */
  sourceOnUpstream?: boolean | null;
  /** With NOTHING_TO_LAND: true when the branch carried commits of its own and the target already had
   *  every one of them, false when it carried none, as the runner measured it (0410). The first is
   *  the task's work on the target; absent is "not measured", which an older runner sends. */
  sourceFullyApplied?: boolean | null;
  /** How many files the merge would change, for the card the owner reads (§3.2). */
  filesChanged?: number | null;
  /** With PREPARE_CANDIDATE READY: repo-relative changed file paths between baseSha and candidateCommitSha. */
  changedPaths?: string[];
  /** With PREPARE_CANDIDATE READY: bounded git diff --stat summary. */
  diffStat?: string | null;
  /** With PREPARE_CANDIDATE READY: bounded redacted git diff --unified=3 excerpt. */
  diffExcerpt?: string | null;
  /** With PREPARE_CANDIDATE READY: canonical SHA-256 over sorted per-file normalized unified diff of base..candidate (2377). */
  candidatePatchDigest?: string | null;
  /** With PREPARE_CANDIDATE, whatever its state: the command's `retiredCandidateRefs` gone from the remote after
   *  the job, deleted now or already absent. */
  retiredCandidateRefsDeleted?: string[];
  checks?: IntegrationCheckResult[];
  conflicts?: string[];
  errorCode?: string | null;
  errorDetail?: Record<string, unknown> | null;
  /** With a LAND_PROMOTION that ended because the upstream moved under it (J-T13, M-T12): what the
   *  upstream gained between the tip the job worked from and the tip it found. Written into the job
   *  row and carried at the top level of its INTEGRATION_ERROR item's payload; never put in
   *  `errorDetail`, which is copied verbatim into delivery text. */
  upstreamMovedCommits?: UpstreamMovedCommits | null;
  /** What this job's fetch found about the earlier unknown pushes its command named (J12): only the
   *  entries git could answer for. */
  unknownPushes?: IntegrationUnknownPushCheck[];
  /** With OBSERVED, and only there (§10.6 O-S3): one observation per task the command named. The two
   *  tips it observed are `upstreamSha` (U) and `targetShaBefore` (T). */
  observations?: IntegrationObservation[];
  /** With PULL_REQUEST, and only there (docs/design/protected-branch-landing.md §4.2 J-T14): the commit the
   *  landing branch holds after the push, read back from the remote. It is `testedSha`. */
  landingRefSha?: string | null;
  /** With PULL_REQUEST: why the target was not pushed, in GitHub's words (clipped and redacted), or absent when
   *  the subject already had an open pull request and the target was not tried. With `landVia` PUSH_AS_ME and the
   *  owner's token not to be had, Orbit's reason instead. */
  pushRefusal?: string | null;
  /** With LANDED: the target push carried the owner's own GitHub token and GitHub took it (§5.2). */
  pushedAs?: 'OWNER' | null;
  /** With `pushedAs`: the rules GitHub said the push bypassed, its "Bypassed rule violations" lines. */
  bypassedRules?: string[] | null;
}

/** The commits that moved the upstream under a landing, as the runner measured them on the
 *  repository it fetched (J-T4, J-T13 / M-T12): first-parent, newest first, at most twenty, with the
 *  true total beside them. */
export interface UpstreamMovedCommits {
  total: number;
  commits: UpstreamMovedCommit[];
}

export interface UpstreamMovedCommit {
  sha: string;
  /** Cut to 200 characters by the runner. */
  subject: string;
}

/** The list as the control plane stores it: the runner's commits with its own reading of each one
 *  added. Not what a runner sends — `IntegrationJobResultRequest` carries `UpstreamMovedCommits` —
 *  because these two facts are the control plane's to establish, never the reporting machine's. */
export interface UpstreamMovedCommitsEnriched {
  total: number;
  commits: UpstreamMovedCommitEnriched[];
}

export interface UpstreamMovedCommitEnriched extends UpstreamMovedCommit {
  /** True when no LANDED LAND_PROMOTION or LAND_CANDIDATE on the job's serial key landed this commit,
   *  so it arrived from outside the landing queue. */
  outsideQueue: boolean;
  /** The landing that put it there, when one did: the job and its promotion or landing candidate for
   *  this account, or only the reason for another account's — never its ids or titles. */
  landedBy?: { jobId: string; promotionId: string } | { jobId: string; candidateId: string | null } | { reason: 'ANOTHER_ACCOUNT' };
}

/** Control plane → runner: whether the result was taken, and what it derived. */
export interface IntegrationJobResultResponse {
  /** false when the claim had already moved on (STALE_CLAIM) or the job was already final. */
  accepted: boolean;
  state: IntegrationJobState;
  /** Receipts written for a landing, so a runner's log can name them. */
  receiptIds: string[];
  /** The exception item a failure opened, when it opened one. */
  openItemId: string | null;
}

/** A sandbox's state (docs/sandbox-design.md §6), as `GET /sandboxes` answers it. */
export type SandboxState =
  | 'RESOLVING' | 'PROVISIONING' | 'UNPACKING' | 'STARTING' | 'SEEDING' | 'RUNNING'
  | 'STOPPING' | 'STOPPED' | 'WAKING'
  /** Deliberately stopped before its first run (§6): nothing is kept and it cannot be woken. */
  | 'CANCELLED'
  | 'FAILED' | 'PURGED'
  /** Waiting for room on Orbit Cloud (§16): it starts when room frees, and waits until then unless it is stopped (S35). */
  | 'QUEUED';

/** Why a sandbox stopped (§6); the stop always keeps the storage. */
export type SandboxStopReason =
  | 'AGENT' | 'OWNER' | 'ADMIN' | 'SESSION_ENDED' | 'TTL' | 'IDLE' | 'ACCOUNT_DISABLED' | 'SWITCHED_OFF' | 'LOST'
  | 'OUT_OF_MEMORY' | 'NETWORK_UNCONFINED'
  /** A wake the cluster had no room for (SANDBOX_NO_CAPACITY): stopped again, its storage kept. */
  | 'NO_CAPACITY'
  /** The account's owner turned sandboxes off in Settings (the preference `sandboxesEnabled`). */
  | 'TURNED_OFF_IN_SETTINGS'
  /** The account ran out of core-hours (or overage balance / spend cap) while the sandbox was running. */
  | 'PLAN_LIMIT'
  /** The team's paid period ended, or billing was turned on before a plan started. */
  | 'PLAN_NOT_STARTED';

/** Why a sandbox's storage was deleted (§6). */
export type SandboxPurgeReason =
  | 'EXPIRED' | 'AGENT' | 'OWNER' | 'ACCOUNT_DELETED'
  /** A create at the account's limit of kept sandboxes made room: this was its oldest stopped one (§5). */
  | 'RECYCLED';

/**
 * One sandbox of the account as `GET /sandboxes` (the owner's door) and `GET /runner/sandboxes` answer it
 * (apiserver managed-runners/sandbox-control.ts `SandboxView`, ids public). `diskUsedBytes` is a decimal string
 * (a BigInt on the server) and null until the supervisor has measured the disk; `runsForSessionId` is null for a
 * sandbox the owner made or woke from their own terminal (S17); `stopsAt` is set while it runs, `purgeAt` once it
 * has stopped. `purpose` is what its creator said it is for, in one short sentence (at most 200 characters): null on a
 * sandbox made before create asked for one, and absent from an apiserver that predates it.
 *
 * While it is `QUEUED` (§16.5) it carries `queuePosition` (its place in the order of asking, from 1; a smaller request
 * behind may still start first) and `queuedAt` (when it last joined the queue); both are null in any other state and
 * absent from an apiserver that predates the queue. Since S35 a queued sandbox has no time it stops waiting, so no
 * `queueEndsAt`. `message` is on the receipt of a create or a wake that was queued at the call, or of a stop that
 * cancelled a sandbox before its first run.
 */
/** How long Orbit holds a preview's app start back (and wakes a sleeping managed runner) while waiting for its
 *  session's files: three minutes from the wait's start, or from when the sandbox runs if that is later. */
export const PREVIEW_MOUNT_WAIT_MS = 3 * 60_000;

/** What a running sandbox's preview is doing while connecting its session's files in the first three minutes of a wait:
 *  - `WAKING_RUNNER`: `state === 'STARTING'`, the managed runner is asleep or starting (`"Waking your managed runner"`)
 *  - `RUNNER_WAITING_CAPACITY`: `state === 'STARTING'`, the managed runner is `WAITING_CAPACITY` (`"Your managed runner is waiting for a free place"`)
 *  - `CONNECTING_FILES`: `state === 'STARTING'`, the managed runner is up and connecting the mount (`"Connecting the app's files"`)
 *  - `RECONNECTING_FILES`: `state === 'LIVE'`, the app is already up and a lost mount is being reconnected (`"Reconnecting the app's files"`)
 *  The other steps use existing fields: Stopped (`state === 'STOPPED'`), Sandbox waits for room (`state === 'STARTING'`
 *  with `sandbox.state === 'QUEUED'`), Sandbox wakes (`state === 'STARTING'` before `sandbox.state === 'RUNNING'`),
 *  App starts (`state === 'STARTING'` on a `RUNNING` sandbox without `filesStep`), and Live (`state === 'LIVE'` without
 *  `filesStep`). */
export const SANDBOX_PREVIEW_FILES_STEPS = [
  'WAKING_RUNNER',
  'RUNNER_WAITING_CAPACITY',
  'CONNECTING_FILES',
  'RECONNECTING_FILES',
] as const;
export type SandboxPreviewFilesStep = (typeof SANDBOX_PREVIEW_FILES_STEPS)[number];

/** Why a running sandbox's preview does not have its session's files connected, shown alone (`failure` is null then) and accompanied
 *  by Try again (also when `state === 'LIVE'`):
 *  - `RUNNER_NO_ANSWER`: three minutes passed in `WAITING` and the runner is not `WAITING_CAPACITY`
 *  - `RUNNER_NO_CAPACITY`: three minutes passed in `WAITING` while the runner is `WAITING_CAPACITY`
 *  - `CHECKOUT_GONE`: the runner refused with `CHECKOUT_GONE`
 *  - `LOST_TOO_OFTEN`: the runner refused with `LOST_TOO_OFTEN`
 *  - `OTHER_MOUNT`: another mount is live in the sandbox (or the runner refused with `OTHER_MOUNT`), so the app was not started
 *  - `ASK_AGENT`: `NO_SETTINGS` / `MOUNT_FAILED`, or nothing to wait for (public, read-write, self-hosted, moved, woken
 *    by another session, or made before the release) while no mount is connected
 *  When only the app itself failed (files connected, or an app that does not use `/mnt/worktree`), `filesReason` is
 *  absent and `failure` carries the app's own error. */
export const SANDBOX_PREVIEW_FILES_REASONS = [
  'RUNNER_NO_ANSWER',
  'RUNNER_NO_CAPACITY',
  'CHECKOUT_GONE',
  'LOST_TOO_OFTEN',
  'OTHER_MOUNT',
  'ASK_AGENT',
] as const;
export type SandboxPreviewFilesReason = (typeof SANDBOX_PREVIEW_FILES_REASONS)[number];

/** A sandbox's HTTPS preview route (apiserver managed-runners/sandbox-preview.ts `SandboxPreviewView`). */
export interface SandboxPreviewView {
  id: string;
  sandboxId: string;
  url: string;
  port: number;
  visibility: 'owner' | 'public';
  state: 'LIVE' | 'STARTING' | 'STOPPED' | 'REVOKED' | 'FAILED';
  publicUntil: string | null;
  pendingPublicApproval: boolean;
  /** The supervised start command saved for this preview, shown to the owner; null when exposed without one. */
  command: string | null;
  /** The working directory in the sandbox for `command`; null uses `/work`. */
  cwd: string | null;
  /** Why `command` failed to start on the sandbox's present run; null otherwise, and while its files are not connected
   *  (`filesStep`, `filesReason`), which is then all there is to say. */
  failure: string | null;
  /** Present on a stopped, wakeable preview that will reconnect its files and whose managed runner is asleep:
   *  Start again wakes that runner (`"Your managed runner is asleep. Start again wakes it."`). */
  runnerSleeping?: true;
  /** Present while the sandbox runs and the preview is in the first three minutes of waiting for its files. */
  filesStep?: SandboxPreviewFilesStep;
  /** Present while the sandbox runs and the preview's files are not connected; `failure` is null then. */
  filesReason?: SandboxPreviewFilesReason;
}

export interface SandboxView {
  /** Absent on apiservers that only knew Linux sandboxes. */
  kind?: 'LINUX' | 'ANDROID' | 'WINDOWS' | 'MACOS';
  /** An Android, Windows or macOS machine's curated profile (`api36-phone`, `win11-dev`, `macos26-dev`, …); null for Linux. */
  profile?: string | null;
  id: string;
  state: SandboxState;
  purpose?: string | null;
  imageRef: string;
  imageDigest: string | null;
  cpuMillis: number;
  memoryMiB: number;
  diskGiB: number;
  runsForSessionId: string | null;
  createdBySessionId: string | null;
  ttlMinutes: number;
  stopsAt: string | null;
  stopReason: SandboxStopReason | null;
  purgeAt: string | null;
  /** When storage was deleted, included for deleted rows in the session-scoped list. */
  purgedAt?: string | null;
  diskUsedBytes: string | null;
  failure: string | null;
  seedFailure: string | null;
  createdAt: string;
  queuePosition?: number | null;
  queuedAt?: string | null;
  /** When its latest run started (a wake starts a new one); null until it has run. Absent on apiservers from before it. */
  runStartedAt?: string | null;
  /** When it last stopped; null while it runs or wakes. Absent on apiservers from before it. */
  stoppedAt?: string | null;
  /** When it was asked for: the create call, or the latest wake call. Absent on apiservers from before it. */
  requestedAt?: string;
  /** On a receipt that says QUEUED, and on every read of one with `hold`: why it waits. */
  message?: string;
  /** While QUEUED and waiting for no room: which of its account's or member's allowances holds it. It has no position then. */
  hold?: 'RUNNING' | 'CORE_HOURS' | 'BALANCE_EMPTY' | 'SPEND_CAP' | 'MEMBER_CAP' | 'PLAN_NOT_STARTED';
  /** With `hold` or `stopReason` PLAN_NOT_STARTED, when the team had a plan before and it had ended. */
  planEnded?: true;
  /** Exposed preview routes on this sandbox, present when previews are enabled on the server. */
  previews?: SandboxPreviewView[];
  /** Its session was deliberately ended, so its owner cannot start its preview again (409 SANDBOX_SESSION_ENDED) until
   *  the session is reopened. Only in the list of one session, and only when true. */
  sessionEnded?: true;
}

/**
 * One sandbox of the account as Settings → Sandboxes lists it (`GET /sandboxes/account`, docs/sandbox-design.md §9):
 * every sandbox the account has had, a deleted one included, with the title of the session it runs for (null when it
 * runs for none, or that session is gone) and, once its storage is deleted, when and why.
 */
export interface AccountSandboxView extends SandboxView {
  runsForSessionTitle: string | null;
  purgeReason: SandboxPurgeReason | null;
  purgedAt: string | null;
  /** Total core-hours across all runs of this sandbox; populated on paginated reads (`GET /sandboxes/account/page`). */
  coreHours?: number;
}

/** One page of an account's sandboxes (`GET /sandboxes/account/page`, docs/sandbox-design.md §9). */
export interface AccountSandboxPage {
  items: AccountSandboxView[];
  nextCursor: string | null;
  /** Total sandboxes the account has had on this deployment (all states). */
  total: number;
  /** The type a read with `?kind=` was narrowed to; absent without one, and from an older apiserver, which ignores it. */
  kind?: SandboxKind;
}

/** What a line of a sandbox's history says happened (§9). */
export type SandboxEventKind = 'CREATED' | 'STOPPED' | 'WOKEN' | 'FAILED' | 'PURGED' | 'QUEUED' | 'QUEUE_ENDED';

/** How a request's wait for room ended (§16.1): on a `QUEUE_ENDED` line of history. Nothing writes `TIMED_OUT` since S35. */
export type SandboxQueueOutcome = 'STARTED' | 'TIMED_OUT' | 'CANCELLED' | 'CANNOT_FIT';

/**
 * One line of a sandbox's history (`GET /sandboxes/:id/history`, oldest first): it was created, stopped (`stopReason`),
 * woken, failed (`detail`, the failure's words) or had its storage deleted (`purgeReason`). `sessionId` is the session
 * that created or woke it, null for the owner's own terminal; `sessionTitle` is null when there is none or it is gone.
 * A request that waited for room has a `QUEUED` line from the first time it was queued and a `QUEUE_ENDED` line when
 * its waiting was over, with how it ended (`queueOutcome`) and how long it waited in all (`waitedMs`); both are
 * absent from an apiserver that predates the queue.
 */
export interface SandboxEventView {
  id: string;
  kind: SandboxEventKind;
  at: string;
  stopReason: SandboxStopReason | null;
  purgeReason: SandboxPurgeReason | null;
  sessionId: string | null;
  sessionTitle: string | null;
  detail: string | null;
  queueOutcome?: SandboxQueueOutcome | null;
  waitedMs?: number | null;
  /** On a `STOPPED` line for PLAN_NOT_STARTED, when the team had a plan before and it had ended. */
  planEnded?: true;
}

/** One sandbox's core-hours in a month, or over all its runs. */
export interface SandboxCoreHours {
  sandboxId: string;
  coreHours: number;
}

/**
 * The account's sandbox usage (`GET /sandboxes/usage`, §9): core-hours are CPU cores requested × hours running,
 * summed from each run's recorded interval, a run still going counted up to `asOf`. `months` are calendar months in
 * UTC (`YYYY-MM`), the current one first and always present, then each earlier month with any usage; each has the
 * account's total, each sandbox's share, and that month's UTC days with any usage. `sandboxes` is each sandbox's total
 * over all its runs; top-level `days` duplicates the current month's UTC days for backwards compatibility.
 */
export interface ServiceCoreHours {
  serviceId: string;
  coreHours: number;
}

export interface SandboxUsageView {
  asOf: string;
  months: Array<{
    month: string;
    coreHours: number;
    sandboxes: SandboxCoreHours[];
    services?: ServiceCoreHours[];
    days?: SandboxDayUsage[];
  }>;
  sandboxes: SandboxCoreHours[];
  services?: ServiceCoreHours[];
  /** This month's UTC days with any usage, oldest first: the day's core-hours and how many sandboxes ran in it. */
  days: SandboxDayUsage[];
  /** The types of sandbox this server has turned on; absent from an older apiserver and from the administrator's read. */
  kinds?: SandboxKind[];
  /**
   * The months again, told apart by the sandboxes' type, every type listed; absent from an older apiserver, whose
   * account page cannot be narrowed to a type either, and from the administrator's read.
   */
  byKind?: Record<SandboxKind, SandboxKindMonth[]>;
}

export type SandboxKind = 'LINUX' | 'ANDROID' | 'WINDOWS' | 'MACOS';

/** One type of sandbox's core-hours in a month, and that month's days with any. The current month is always there, first. */
export type SandboxKindMonth = { month: string; coreHours: number; days: SandboxDayUsage[] };

/**
 * Admin → Users' Sandbox column (`GET /admin/sandboxes/usage`): each account's core-hours in the current UTC month
 * (`month`, `YYYY-MM`), the largest first. An account not listed used none this month; its earlier months are
 * `GET /admin/sandboxes/usage/:userId`, a `SandboxUsageView`.
 */
export interface SandboxAccountsUsageView {
  asOf: string;
  month: string;
  accounts: Array<{ userId: string; coreHours: number }>;
}

/** One UTC day of this month in `SandboxUsageView.days`. */
export interface SandboxDayUsage {
  day: string;
  coreHours: number;
  sandboxes: number;
  services?: number;
}

/** A deployment that never set "Largest sandbox (CPU cores)" has this one, in cores. */
export const SANDBOX_LARGEST_CPU_DEFAULT = 16;

/**
 * Admin → Sandboxes (`GET` and `PUT /api/admin/sandboxes`, docs/sandbox-design.md §5), an administrator's only.
 * `largestCpu` is the most CPU one sandbox may ask for, in cores (a whole number of half cores), read at the admission
 * of every create and wake; null is no limit, and the cluster's own quota is then the only bound. A sandbox's memory
 * follows its CPU at `memoryGiBPerCore`, and its disk at `diskGiBPerCore`: the server's profile values.
 */
export interface SandboxAdminSettings {
  largestCpu: number | null;
  memoryGiBPerCore: number;
  diskGiBPerCore: number;
  /** Whether owners may make a preview public. Off until an administrator turns it on. */
  publicPreviews: boolean;
}

/** `PUT /api/admin/sandboxes`'s body: the CPU limit, the public-preview switch, or both. */
export interface SandboxAdminChange {
  largestCpu?: number | null;
  publicPreviews?: boolean;
}

/** One active public preview route as Admin → Sandboxes lists it (`GET /admin/sandboxes/previews`). */
export interface AdminPublicPreviewView {
  id: string;
  sandboxId: string;
  host: string;
  port: number;
  publicUntil: string;
  userId: string;
  ownerEmail: string;
}

/**
 * Admin → Services (`GET` and `PUT /api/admin/services`, docs/cloud-services-design.md §6), an administrator's only.
 * `largestCpu` is the most CPU one service may ask for, in cores (steps of 0.25); `maxServicesPerAccount` is the
 * per-account cap; `largestDiskGiB` is the largest disk one app may have. Null on any is no limit beyond the namespace's ResourceQuota.
 */
export interface ServiceAdminSettings {
  largestCpu: number | null;
  maxServicesPerAccount: number | null;
  largestDiskGiB: number | null;
  memoryGiBPerCore: number;
  diskGiBPerCore: number;
  publicPreviews: boolean;
}

/** `PUT /api/admin/services`'s body: the CPU limit, the per-account cap, the disk limit, or several of them. */
export interface ServiceAdminChange {
  largestCpu?: number | null;
  maxServicesPerAccount?: number | null;
  largestDiskGiB?: number | null;
}

/** One hosted service route that is public, or that an administrator revoked, as Admin → Apps lists it (`GET /admin/services/routes`). */
export interface AdminPublicServiceRouteView {
  id: string;
  serviceId: string;
  serviceName: string;
  host: string;
  port: number;
  publicUntil: string | null;
  /** Public until its owner turns it off: `publicUntil` is null. */
  untilTurnedOff: boolean;
  /** When an administrator revoked its public access; the owner cannot make it public until one allows it again. */
  blockedAt: string | null;
  /** What visitors sent from the app's own report page: how many, and the five newest. */
  reportCount: number;
  latestReports: { at: string; reason: string; details: string | null }[];
  userId: string;
  ownerEmail: string;
}

/**
 * Why an owner is not offered the OpenCode free-model trial on a runner (GET /api/free-model-trial). The
 * first three say they have a real model, so they keep today's behaviour:
 *   - ENGINE_SIGNED_IN: a login engine (Claude Code, Codex, Kimi Code, Antigravity, Cursor CLI) is signed in on
 *     one of their runners, any one, by its last heartbeat;
 *   - MODEL_KEY: they have an enabled model key they can run;
 *   - ACCOUNT_POOL: they own an account pool or are a person in a shared one.
 * WORKSPACE_CREDENTIAL is about the workspace asked about (GET /api/free-model-trial `workspaceId`, or the one a trial
 * session would be created in): its environment carries an engine credential (ANTHROPIC_API_KEY, OPENAI_API_KEY,
 * KIMI_MODEL_NAME with KIMI_MODEL_API_KEY, GEMINI_API_KEY, CURSOR_API_KEY and the rest the sign-in preflight reads), so
 * a session there runs on a real model.
 * The rest are about the runner the session would run on:
 *   - MANAGED_RUNNER: it is an Orbit Cloud runner, where the trial is off until OpenCode approves it in writing;
 *   - OPENCODE_NOT_INSTALLED: its last heartbeat does not report OpenCode installed;
 *   - OPENCODE_INSTALLATION_ERROR: it reports OpenCode with an installation error.
 */
export const FREE_MODEL_TRIAL_REASONS = [
  'ENGINE_SIGNED_IN',
  'MODEL_KEY',
  'ACCOUNT_POOL',
  'WORKSPACE_CREDENTIAL',
  'MANAGED_RUNNER',
  'OPENCODE_NOT_INSTALLED',
  'OPENCODE_INSTALLATION_ERROR',
] as const;
export type FreeModelTrialReason = (typeof FREE_MODEL_TRIAL_REASONS)[number];

/**
 * GET /api/free-model-trial?runnerId=…[&workspaceId=…]: whether a first message there may be offered the free-model
 * card. With a workspace, the runner may be left out (the workspace's own is read), and the answer is about that
 * workspace too (WORKSPACE_CREDENTIAL).
 */
export interface FreeModelTrialEligibility {
  eligible: boolean;
  /** Null exactly when eligible. */
  reason: FreeModelTrialReason | null;
  /** The owner has accepted the trial once already, so a new session starts on it without the card. */
  consented: boolean;
  /** Every free model on offer, in failover order (OPENCODE_FREE_MODELS). */
  models: OpenCodeFreeModel[];
  /** The id a trial session starts on (OPENCODE_FREE_DEFAULT_MODEL). */
  defaultModel: string;
  /**
   * Orbit's own models there (docs/orbit-models-design.md §3), on a server that has them on; absent otherwise. Their offer
   * comes before this trial's: while `orbitModels.eligible` is true, a client shows that card and not the free-model one.
   */
  orbitModels?: OrbitModelsEligibility;
}

/**
 * Whether a first message there may be offered Orbit's models. The rule is the trial's, with two differences: an Orbit Cloud
 * runner is always one of those they are offered on, and a team's account never is, since the free credit is a person's.
 */
export interface OrbitModelsEligibility {
  eligible: boolean;
  /** Null exactly when eligible. */
  reason: FreeModelTrialReason | 'TEAM_ACCOUNT' | null;
  /** The person has accepted the free credit already (POST /api/orbit-models/credit), so there is no card to show: a new
   *  session starts on Orbit's models by itself. */
  accepted: boolean;
  /** The provider a session names to run on them, with one of `models`. */
  provider: string;
  models: OrbitModel[];
  /** The model such a session starts on when it names none. */
  defaultModel: string;
}

/**
 * Why POST /sessions with `freeTrial: true` made nothing (409, or 400 for the model), with nothing written:
 *   - FREE_TRIAL_NOT_ELIGIBLE: the owner, the workspace or the runner is not offered the trial; `reason` says which
 *     (FreeModelTrialReason), as the eligibility read would;
 *   - FREE_MODEL_NOT_OFFERED: `model` names no model in OPENCODE_FREE_MODELS;
 *   - FREE_TRIAL_CONSENT_REQUIRED: the account has not accepted the trial yet and the request did not carry
 *     `freeTrialConsent: true`, which the card's press sends.
 */
export const FREE_TRIAL_CREATE_REFUSALS = ['FREE_TRIAL_NOT_ELIGIBLE', 'FREE_MODEL_NOT_OFFERED', 'FREE_TRIAL_CONSENT_REQUIRED'] as const;
export type FreeTrialCreateRefusalCode = (typeof FREE_TRIAL_CREATE_REFUSALS)[number];

/** The body of a refused free-trial create. */
export interface FreeTrialCreateRefusal {
  code: FreeTrialCreateRefusalCode;
  message: string;
  /** FREE_TRIAL_NOT_ELIGIBLE only. */
  reason?: FreeTrialCreateReasonCompat;
}

type FreeTrialCreateReasonCompat = FreeModelTrialReason;

// ── Agent-First Landing DTOs (docs/design/agent-first-landing.md §6, §7, §10.1–10.3) ──────────

export type {
  AgentInspectionStepMode,
  GateVerdict,
  LandingAuthority,
  LandingPlanRiskLevel,
  LandingPlanStepKind,
  LandingPlanStepStatus,
  ProjectLandingCandidateState,
  ProjectLandingCandidateTerminalState,
} from './enums';

/** Optional non-negotiable floor check on a project's landing policy (D1). */
export type HardGuardrailSpec =
  | {
      kind: 'SHELL';
      name: string;
      command: string;
      cwd?: string;
      expectedExitCode?: number;
      /** The step's wall-clock ceiling in seconds (1..LANDING_STEP_MAX_TIMEOUT_SECONDS); omitted, the 3-hour default. */
      timeoutSeconds?: number;
    }
  | {
      kind: 'REQUIRE_GITHUB_PR';
    };

/**
 * A landing `SHELL` step's wall-clock ceiling (agent-first-landing.md §7.3): the runner stops the step at its declared
 * `timeoutSeconds`, or at this default when it declares none, and reports `STEP_WALL_TIMEOUT`. It is also the most a
 * step may declare.
 */
export const LANDING_STEP_MAX_TIMEOUT_SECONDS = 3 * 60 * 60;

/** Policy proposal carried inside `project_request_start` and `POST /projects/:id/start` (§10.3). */
export interface ProjectLandingPolicyInput {
  upstreamRef?: string;
  authority?: import('./enums').LandingAuthority;
  policyText: string;
  hardGuardrails?: HardGuardrailSpec[];
}

/** Body of `PATCH /projects/:id/landing-policy` (owner-interactive only, §9.3, §10.3). */
export interface UpdateProjectLandingPolicyBody {
  upstreamRef?: string;
  authority?: import('./enums').LandingAuthority;
  policyText?: string;
  hardGuardrails?: HardGuardrailSpec[];
}

/** Owner-confirmed landing ruler for a project (`GET` / `PATCH /projects/:id/landing-policy`). */
export interface ProjectLandingPolicyDto {
  id: string | null;
  projectId: string;
  /** Effective upstream ref (`ProjectCodebase.upstreamRef` once bound, else `pendingUpstreamRef` or `refs/heads/main`). */
  upstreamRef: string;
  pendingUpstreamRef: string | null;
  authority: import('./enums').LandingAuthority;
  policyText: string;
  hardGuardrails: HardGuardrailSpec[];
  /** Retired in Phase 3e (legacy `merge_check_command` rows were backfilled into `hardGuardrails` in 2255); always null. */
  legacyMergeCheckGuardrail: HardGuardrailSpec | null;
  policyRevision: number;
  confirmedAt: string | null;
  confirmedByUserId: string | null;
  updatedAt: string | null;
}

/**
 * The project's landing policy row as `project_get` and `project_landing_get` serve it beside
 * their own facts: null when the project has no `ProjectLandingPolicy` row. `confirmedAt` null is
 * a draft not yet sealed at Start. The full view stays on `GET /projects/:id/landing-policy`.
 */
export interface ProjectLandingPolicySummary {
  policyRevision: number;
  authority: import('./enums').LandingAuthority;
  policyText: string;
  hardGuardrails: HardGuardrailSpec[];
  /** Effective upstream ref, resolved as `ProjectLandingPolicyDto.upstreamRef` is. */
  upstreamRef: string;
  confirmedAt: string | null;
  updatedAt: string;
}

/**
 * Where a `SHELL` step runs instead of the runner host (§6.4.1): a fresh Orbit Sandbox per
 * attempt, seeded with the candidate commit's bare tree at `/work` (no host overlay, no installed
 * dependencies), and deleted when the step ends.
 */
export interface ShellStepSandboxSpec {
  /**
   * The sandbox's system. Omitted: Linux. `macos` (the command runs in bash, the tree at /Users/orbit/work) and
   * `windows` (PowerShell 7, C:\work) have one image and size each, and take none of the fields below.
   */
  kind?: ShellStepSandboxKind;
  /** A Linux image reference. Omitted: the server's default sandbox image. A custom image puts the plan before the owner. */
  image?: string;
  /** CPU cores, 0.5 to 4 in steps of 0.5; memory and disk follow (sandbox-sizes.ts). Omitted: the default size. */
  cpu?: number;
  /**
   * How the candidate's tree reaches `/work`, chosen by the Policy Agent. `copy` (the default): its bare tree is
   * copied in before the command runs (at most 4 GiB, and the image needs git). `mount`: the runner serves its own
   * checkout of the candidate read-write over a FUSE mount, nothing is copied up front and files are read as the
   * command opens them.
   */
  tree?: ShellStepSandboxTree;
}

export type ShellStepSandboxKind = 'macos' | 'windows';
export const SHELL_STEP_SANDBOX_KINDS: readonly ShellStepSandboxKind[] = ['macos', 'windows'];

export type ShellStepSandboxTree = 'copy' | 'mount';
export const SHELL_STEP_SANDBOX_TREES: readonly ShellStepSandboxTree[] = ['copy', 'mount'];

/** A runner that runs a sandboxed `SHELL` step in its sandbox declares this (agent-first-landing.md §6.4.1). */
export const LANDING_STEP_SANDBOX_CAPABILITY = 'landing-step-sandbox/v1';

/** A runner that also serves a sandboxed `SHELL` step's tree over a mount (`tree: "mount"`) declares this. */
export const LANDING_STEP_SANDBOX_MOUNT_CAPABILITY = 'landing-step-sandbox-mount/v1';

/** A runner that also runs a sandboxed `SHELL` step on macOS and Windows (`kind`) declares this. */
export const LANDING_STEP_SANDBOX_KINDS_CAPABILITY = 'landing-step-sandbox-kinds/v1';

/**
 * A runner that can land a checked candidate on a target that moved without touching what the candidate depends on
 * declares this (docs/design/parallel-landing-queue.md §3.9).
 */
export const LANDING_FAST_CARRY_CAPABILITY = 'landing-fast-carry/v1';

/** What a `LAND_CANDIDATE` needs to carry its candidate onto a target that moved. */
export interface LandingFastCarryOffer {
  /** The target commit the candidate was checked on. `.orbit/landing-scopes.json` is read from it and nowhere else. */
  baseSha: string;
  /** The holding ref for the candidate a carry makes. */
  candidateRef: string;
}

/**
 * Why a carried candidate needed no new checks, in terms anybody with the repository can work out again from the
 * request's commits. A digest is the SHA-256 of `git diff-tree -r -z --no-renames` between the two commits.
 */
export interface LandingFastCarryRunnerProof {
  /** `.orbit/landing-scopes.json` as it was at `fromBaseSha`. */
  scopesBlobSha: string;
  candidateScopes: string[];
  candidateFilesChanged: number;
  /** One digest for both: the change is the same on the old base and on the new one. */
  candidateDeltaDigest: string;
  upstreamScopes: string[];
  upstreamFilesChanged: number;
  upstreamDeltaDigest: string;
  /** The first 200 paths the target changed; the count and the digest cover all of them. */
  upstreamPaths: string[];
}

/**
 * What `POST /runner/integration-jobs/:jobId/fast-carry-attest` is sent: a carried candidate, for the server to
 * record as what this job lands before anything reaches the target.
 */
export interface LandingFastCarryAttestRequest {
  leaseOwner: string;
  claimGeneration: string;
  /** The target commit the candidate was checked on, and the one it was carried onto. */
  fromBaseSha: string;
  toBaseSha: string;
  /** The candidate that was checked, and what it became. */
  fromCandidateCommitSha: string;
  fromCandidateTreeSha: string;
  candidateCommitSha: string;
  candidateTreeSha: string;
  /** Canonical SHA-256 over sorted per-file normalized unified diff of toBaseSha..candidateCommitSha (2377). */
  candidatePatchDigest?: string;
  proof: LandingFastCarryRunnerProof;
}

/** Its answer: the recorded candidate. Asked again with the same carry, it answers the same. */
export interface LandingFastCarryAttestResponse {
  candidateId: string;
  candidateRef: string;
}

/** What `POST /runner/integration-jobs/:jobId/sandbox` is sent: the claim it is for, and whether to start over. */
export interface LandingStepSandboxRequest {
  leaseOwner: string;
  claimGeneration: string;
  /** Delete this claim's sandbox and make another: the first one failed to start (one retry, §6.4.1). */
  fresh?: boolean;
}

/** Its answer: the claim's sandbox as it stands. The runner asks again until it is RUNNING, or FAILED. */
export interface LandingStepSandboxResponse {
  sandboxId: string;
  state: string;
  /** Why it FAILED, in English; null otherwise. */
  failure: string | null;
}

/** Deterministic runner shell step inside an `InspectionPlan` (§6.4). */
export interface ShellInspectionStep {
  kind: 'SHELL';
  id: string;
  name: string;
  command: string;
  cwd?: string;
  expectedExitCode?: number;
  /** Wall-clock ceiling in seconds (1..LANDING_STEP_MAX_TIMEOUT_SECONDS); omitted, the 3-hour default. */
  timeoutSeconds?: number;
  /** Omitted: the step runs on the coordinator's runner host, as before. */
  sandbox?: ShellStepSandboxSpec;
  why: string;
  fromHardGuardrail?: boolean;
}

/** Runtime agentic verifier step inside an `InspectionPlan` (§6.4). */
export interface AgentInspectionStep {
  kind: 'AGENT_CHECK';
  id: string;
  name: string;
  mode: import('./enums').AgentInspectionStepMode;
  instructions: string;
  focusPaths?: string[];
  expectedEvidence: string;
  why: string;
}

export type InspectionStep = ShellInspectionStep | AgentInspectionStep;

export interface InspectionPlanStage {
  stageIndex: number;
  steps: InspectionStep[];
}

/** Structured verification plan emitted by Policy Agent Turn 1 (`PLANNING`, §6.3). */
export interface InspectionPlan {
  riskLevel: import('./enums').LandingPlanRiskLevel;
  rationale: string;
  staticDiffFindings: string[];
  wikiSourcesUsed: Array<{ wikiId: string; title: string; verified: boolean }>;
  stages: InspectionPlanStage[];
  explicitlySkipped: Array<{
    checkName: string;
    reason: string;
  }>;
  /**
   * Fresh-review escalation forcing AWAITING_OWNER, blocking durable approval carry-over, and
   * bypassing coordinator-first routing. Leave unset for routine ASK_OWNER summaries (which belong
   * in Turn 2 `ownerBrief`).
   */
  requiresOwnerReview?: {
    reason: string;
  };
  /**
   * Every move of the target can change what this plan proves, so this candidate is never fast-carried. It can only
   * widen what `.orbit/landing-scopes.json` says (docs/design/parallel-landing-queue.md §3.9).
   */
  scopeWidenedToAll?: boolean;
}

/** One persisted plan step and its immutable verification receipt (`project_landing_plan_step`). */
export interface ProjectLandingPlanStepDto {
  id: string;
  planId: string;
  candidateId: string;
  stageIndex: number;
  kind: import('./enums').LandingPlanStepKind;
  name: string;
  why: string;
  spec: ShellInspectionStep | AgentInspectionStep;
  fromHardGuardrail: boolean;
  status: import('./enums').LandingPlanStepStatus;
  integrationJobId: string | null;
  verifierSessionId: string | null;
  verifierRetryCount: number;
  reusedStepId: string | null;
  originalReceiptBaseSha: string | null;
  exitCode: number | null;
  summary: string | null;
  evidenceFileIds: string[];
  outputMovedAt: string | null;
  /** Read-derived liveness (§7.3): true when step is RUNNING and outputMovedAt is > 15 minutes old. */
  quiet?: boolean;
  /** Read-derived seconds since outputMovedAt when quiet is true, else null. */
  quietSeconds?: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  /**
   * How a failing SHELL step compared in the baseline view (base content, candidate HEAD), 2307:
   * `SAME` made it PREEXISTING. Null until a failing run reports a comparison, and from an older server.
   */
  baseline?: {
    outcome: 'RUNNING' | import('./enums').BaselineOutcome;
    /** The candidate's base commit, shortened to 7 characters. */
    baseSha7: string;
    exitCode: number | null;
    /** The problem lines both runs share. */
    summary: string | null;
  } | null;
  /** The plan revision this step was created under (2307); 1 for every step of an unamended plan. */
  planRevision?: number;
  /** On an AMENDED step: the step that replaced it, or null when the amendment dropped it. */
  amendedByStepId?: string | null;
}

/** One reviewer amendment of a landing plan (`policy_gate_amend_plan`, 2307). */
export interface ProjectLandingPlanAmendmentDto {
  round: number;
  reason: string;
  replaced: Array<{ stepId: string; byStepId: string | null; why: string }>;
  /** The steps this round added beside its replacements; absent when it added none. */
  added?: string[];
  at: string;
}

/** Persisted InspectionPlan row (`project_landing_plan`) with its steps. */
export interface ProjectLandingPlanDto {
  id: string;
  candidateId: string;
  candidateCommitSha: string;
  candidateTreeSha: string;
  riskLevel: import('./enums').LandingPlanRiskLevel;
  rationale: string;
  staticDiffFindings: string[];
  wikiSourcesUsed: Array<{ wikiId: string; title: string; verified: boolean }>;
  explicitlySkipped: Array<{ checkName: string; reason: string }>;
  /**
   * Fresh-review escalation note (explicit `requiresOwnerReview`, unverified-wiki skip note, or
   * custom sandbox image note). Null for routine ASK_OWNER summaries, which live in `ownerBrief`.
   */
  requiresOwnerNote: string | null;
  /** Raised by one with each reviewer amendment (2307); 1 for an unamended plan. */
  revision?: number;
  amendments?: ProjectLandingPlanAmendmentDto[];
  /** POLICY_GATE for a reviewer-authored plan, FAST_CARRY_ATTESTED for the platform's copy on a fast-carried candidate (2376). */
  origin?: 'POLICY_GATE' | 'FAST_CARRY_ATTESTED';
  createdAt: string;
  steps: ProjectLandingPlanStepDto[];
}

/** Whether a landing candidate's checks are done: `COMPLETE` when every current step passed, was reused, already fails on main, or asks the owner. */
export type LandingCandidateVerification = 'IN_PROGRESS' | 'COMPLETE' | 'INCOMPLETE';

/**
 * What the owner may do with an `AWAITING_OWNER` landing candidate. The server computes it with the
 * same check that guards its approve door, so a client draws exactly the buttons it allows.
 */
export interface LandingCandidateOwnerActions {
  merge: boolean;
  decline: boolean;
  /** "It's safe · let agents continue": a flagged prompt injection whose checks did not all finish. */
  clearInjection: boolean;
}

/** The pictures one check of a landed candidate took: what the check found, and the image files, best first. */
export interface ProjectLandingEvidencePicturesDto {
  summary: string | null;
  /** `label` is what the uploader said the picture shows. */
  files: Array<{ id: string; label: string | null }>;
}

/** Persisted landing candidate row (`project_landing_candidate`, §10.1). */
export interface ProjectLandingCandidateDto {
  currentJobId?: string | null;
  currentJobState?: string | null;
  id: string;
  projectId: string;
  codebaseId: string;
  landingId: string;
  landingSessionId?: string | null;
  serialKey: string;
  policyRevision: number;
  upstreamRef: string;
  sourceTaskIds: string[];
  /** The tasks of `sourceTaskIds` with their titles, in their order, without tasks deleted since. Missing from an older server. */
  sourceTasks?: Array<{ id: string; title: string }>;
  /** On a LANDED candidate: the titles of `sourceTaskIds`, in their order, without tasks deleted since. Missing in every other state and from an older server. */
  sourceTaskTitles?: string[];
  /** On a LANDED candidate: the pictures to show for it, folders opened, at most 12, those of an earlier attempt when
   *  its change was the same and this one took none. Missing in every other state and from an older server. */
  evidencePictures?: ProjectLandingEvidencePicturesDto[];
  sourceCommits: Array<{ taskId?: string; sha: string; ref?: string }>;
  baseSha: string | null;
  candidateCommitSha: string | null;
  candidateTreeSha: string | null;
  candidateRef: string | null;
  state: import('./enums').ProjectLandingCandidateState;
  failureCode: string | null;
  catchUpFromId: string | null;
  catchUpAttempt: number;
  policySessionId: string | null;
  policyRetryCount: number;
  gateVerdict: import('./enums').GateVerdict | null;
  gateSummary: string | null;
  /**
   * Who holds an `AWAITING_OWNER` candidate now (2287): `COORDINATOR` while the project's coordinator
   * works on a NEEDS_OWNER verdict first, `OWNER` when it waits on the owner's approval card; null in
   * every other state.
   */
  reviewHolder?: 'COORDINATOR' | 'OWNER' | null;
  /**
   * The reason kind the Policy Gate recorded with a `NEEDS_OWNER` verdict (2287): `PROMPT_INJECTION`
   * when untrusted content tried to steer the gate (the owner reviews it; the coordinator never
   * handles it), `OWNER_JUDGMENT` for a decision the coordinator may work on first. Null for every
   * other verdict, for a NEEDS_OWNER that named no kind, and from a server that predates it.
   */
  needsOwnerReason?: 'PROMPT_INJECTION' | 'OWNER_JUDGMENT' | null;
  /** The owner's decline reason as recorded with the decline (2293): trimmed, null when none was given or not DECLINED. */
  declineReason?: string | null;
  /**
   * What the owner's decline means for the work (2293): `DO_NOT_LAND` (the coordinator stops) or
   * `NEEDS_CHANGES` (it may revise and resubmit; also what "Not now", no kind or an unknown kind is
   * recorded as). Null on a candidate that is not DECLINED, and on one declined before 2293.
   */
  declineReasonKind?: LandingDeclineReasonKind | null;
  /** The person who declined it; null while it is not DECLINED, absent on servers that predate the field. */
  decidedById?: string | null;
  /**
   * On a DECLINED or SUPERSEDED candidate: the newest candidate submitted after it for the same project
   * and target (`upstreamRef`) whose `sourceTaskIds` overlap its own, i.e. the resubmission of that
   * work. Derived at read time. Null when there is none, and in every other state.
   */
  replacedByCandidateId?: string | null;
  pullRequestId: string | null;
  pullRequest?: import('./pull-request-landing').LandingPullRequestView | null;
  landedSha: string | null;
  /** Read-derived liveness (§7.3): true when any running step has outputMovedAt > 15 minutes old. */
  quiet?: boolean;
  /** Maximum quietSeconds among quiet running steps, else null. */
  quietSeconds?: number | null;
  createdAt: string;
  settledAt: string | null;
  plan?: ProjectLandingPlanDto | null;
  /**
   * Whether the plan's current checks are done (AMENDED steps are not counted). `IN_PROGRESS` while a
   * check is pending or running, and before the candidate has a plan; `INCOMPLETE` when one failed or
   * never ran. Missing from an older server.
   */
  verification?: LandingCandidateVerification;
  /**
   * The owner's actions on an `AWAITING_OWNER` candidate, null in every other state. A client draws
   * Merge only when `merge` is true. Missing from an older server, where it reads as
   * `{ merge: true, decline: true, clearInjection: false }`.
   */
  ownerActions?: LandingCandidateOwnerActions | null;
  /** What changes for the owner once this lands, written by the reviewer for them (2307); null when none. */
  ownerBrief?: string | null;
  /** Reviewer plan amendments used on this candidate (2307). */
  planAmendCount?: number;
  /**
   * True while the owner's approval waits for the serial line to free. Kept alongside
   * `state: 'QUEUED_TO_LAND'` and `queuedBy: 'OWNER'` for rolling-deploy compatibility.
   */
  approvalQueued?: boolean;
  /**
   * True when a PASS (or inherited durable approval) waits for the serial line to free.
   * Kept alongside `state: 'QUEUED_TO_LAND'` for rolling-deploy compatibility.
   */
  landingQueued?: true;
  /** Timestamp when this candidate first entered `QUEUED_TO_LAND` (preserved across Smart Catch-Up). */
  queuedToLandAt?: string | null;
  /** 1-based FIFO position among `QUEUED_TO_LAND` candidates sharing `serialKey`, derived at read time. */
  queuePosition?: number | null;
  /** Total `QUEUED_TO_LAND` candidates currently sharing `serialKey`, derived at read time. */
  queueLength?: number | null;
  /** Authority that placed this candidate in `QUEUED_TO_LAND`. */
  queuedBy?: 'OWNER' | 'AUTOMATIC' | 'INHERITED_OWNER_APPROVAL' | null;
  /** True when the platform fast-carried this candidate onto a moved base with 0 extra LLM turns (2376). */
  fastCarried?: boolean;
  /** The base SHA the parent candidate was verified on before fast-carry; `baseSha` is the carried target tip. */
  fastCarryFromBaseSha?: string | null;
  /** Canonical SHA-256 over sorted per-file normalized unified diff of `baseSha..candidateCommitSha` (2377). */
  candidatePatchDigest?: string | null;
  /** True when a durable owner approval carried automatically from an ancestor candidate (2377). */
  approvalCarried?: boolean;
  /** This landing's request or hold on its target branch. Missing when there is none, where holds are off, and from an older server. */
  hold?: import('./landing-hold').LandingHoldDto;
  /** True when the reader may hold the target branch for this landing now. Missing otherwise. */
  canHold?: boolean;
}

/** Body of `POST /projects/:id/landings/:candidateId/approve` (owner-interactive CAS, §9.3, §10.3). */
export interface ApproveLandingCandidateBody {
  candidateTreeSha: string;
  policyRevision: number;
}

/** Body of `POST /projects/:id/landings/:candidateId/decline` and `/cancel` (§10.3). */
export interface DeclineOrCancelLandingCandidateBody {
  reason?: string;
  /**
   * Decline only: what the owner's decline means for the work. `DO_NOT_LAND` tells the coordinator not
   * to submit this work again; `NEEDS_CHANGES` (the default, and what any other value reads as) lets
   * it revise and resubmit. Never inferred from `reason`.
   */
  reasonKind?: LandingDeclineReasonKind;
}

/** What an owner's decline of a landing candidate means for the work (see `DeclineOrCancelLandingCandidateBody`). */
export type LandingDeclineReasonKind = 'DO_NOT_LAND' | 'NEEDS_CHANGES';

/** Response of `GET /projects/:id/landings` and MCP `project_landing_get` (§10.3). */
export interface ProjectLandingsResponse {
  projectId: string;
  /** The project's current landing policy, the ruler these candidates are judged against. */
  landingPolicy: ProjectLandingPolicySummary | null;
  candidates: ProjectLandingCandidateDto[];
  /** When querying by `candidateId`, the active/latest descendant along its `catchUpFromId` chain if superseded; otherwise null. */
  latestInLineage?: ProjectLandingCandidateDto | null;
}

/** Explicit source commit input for `landing_submit_candidate` (§5.1, §10.3). */
export interface SubmitLandingCandidateCommitInput {
  taskId?: string;
  sha: string;
  ref?: string;
}

/** Body of `POST /runner/projects/:id/landings/candidates` and `POST /projects/:id/landings/candidates` (§10.3). */
export interface SubmitLandingCandidateBody {
  taskIds?: string[];
  commits?: Array<string | SubmitLandingCandidateCommitInput>;
  note?: string;
}

/** Response of `landing_submit_candidate` (§10.3). */
export interface SubmitLandingCandidateResponse {
  projectId: string;
  candidateId: string;
  landingId: string;
  landingSessionId: string;
  prepareJobId: string;
  candidateRef: string;
  upstreamRef: string;
  policyRevision: number;
  state: 'PREPARING';
  sourceTaskIds: string[];
  sourceCommits: Array<{ taskId?: string; sha: string; ref: string }>;
  note?: string;
}
