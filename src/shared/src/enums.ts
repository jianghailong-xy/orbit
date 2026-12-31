// Enum values are kept in sync (by string) with the Prisma schema enums in
// src/apiserver/prisma/schema.prisma. Changing a value here means updating both.

/** Lifecycle of an interactive session (and its run on a runner). */
export enum RunStatus {
  PENDING = 'PENDING',
  RUNNING = 'RUNNING',
  SUCCEEDED = 'SUCCEEDED',
  FAILED = 'FAILED',
  CANCELLED = 'CANCELLED',
  /** Interactive session is alive and waiting for the next user turn (Route B). */
  AWAITING_INPUT = 'AWAITING_INPUT',
  /** A turn was interrupted by the user; the session stays alive (Route B). */
  INTERRUPTED = 'INTERRUPTED',
}

/**
 * Why a session reached a terminal state. Orthogonal to RunStatus, which collapses
 * every graceful end into CANCELLED — so "the task finished" and "the user cancelled"
 * look identical without this. Set by whoever requests the end (endLive / the reaper).
 * null = a natural agent finish (read RunStatus) or a pre-migration row. The column is
 * a plain string, not a Prisma enum; the web reads the same values as string literals.
 *
 * Every value here is written by a deliberate user or task-lifecycle decision. Runtime
 * recycling is NOT one of them: the runner keeps its engines warm/cold on its own and
 * the control-plane status stays AWAITING_INPUT throughout (see runner-go/session_pool.go),
 * so no reason is ever recorded for it. The retired 'idle'/'orphaned' values date from the
 * PARKED era and have no writer left; {@link LEGACY_END_REASONS} keeps them decodable.
 */
export enum SessionEndReason {
  TASK_DONE = 'task_done', // task finished successfully; execution Session moves to Completed
  TASK_CANCELLED = 'task_cancelled', // reaper recycled it because its task was cancelled
  ENDED = 'ended', // user ended the session — resumable
  COMPLETED = 'completed', // user moved it to Completed
  DELETED = 'deleted', // user deleted it (trash)
  CANCELLED = 'cancelled', // user stopped the run (batch-stop)
  /** A move to another workspace released it (POST /sessions/:id/move): resumable like ENDED, and every client draws it as
   *  a held idle session, since the person only moved it. */
  MOVED = 'moved',
}

/**
 * End reasons no code writes any more, retained only so stored rows stay readable.
 * Both settle into the same neutral terminal state as every other graceful end, so
 * they need no branch of their own — this exists to document the values, not to
 * decode them.
 */
export const LEGACY_END_REASONS = ['idle', 'orphaned'] as const;

/**
 * Legacy combined lifecycle state. Retained for wire compatibility; new consumers
 * should use {@link SessionRunState} and {@link SessionLifecycleState} instead.
 */
export enum SessionState {
  QUEUED = 'QUEUED',
  RUNNING = 'RUNNING',
  AWAITING_INPUT = 'AWAITING_INPUT',
  DORMANT = 'DORMANT',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  CANCELLED = 'CANCELLED',
  INTERRUPTED = 'INTERRUPTED',
  ENDED = 'ENDED',
  DELETED = 'DELETED',
}

/**
 * User-facing execution state. Unlike the legacy {@link SessionState}, this describes
 * only what happened to the run and never changes when the session is completed,
 * restored, or moved to Trash.
 *
 * There is exactly ONE neutral terminal state. The earlier CANCELLED/DORMANT/ENDED trio
 * was a permutation of (RunStatus, endReason) that no behaviour distinguished: resume
 * eligibility is decided by deriveSessionCapabilities, which never reads endReason, so
 * three glyphs and three tooltips implied a difference the server did not have. Which
 * deliberate act ended the run is not a run outcome — a session the user filed is already
 * identified by {@link SessionLifecycleState}.COMPLETED, and the rest belongs in prose,
 * not in a status vocabulary.
 */
export enum SessionRunState {
  QUEUED = 'QUEUED',
  RUNNING = 'RUNNING',
  AWAITING_INPUT = 'AWAITING_INPUT',
  /** A turn was interrupted; the session itself is alive and schedulable. Not terminal. */
  INTERRUPTED = 'INTERRUPTED',
  SUCCEEDED = 'SUCCEEDED',
  FAILED = 'FAILED',
  /** The single neutral terminal state: the run stopped without a success/failure verdict. */
  ENDED = 'ENDED',
}

/**
 * Where a session lives in the product lifecycle. Orthogonal to
 * {@link SessionRunState}: a successful run can still be Open, and a failed run can
 * be moved to Completed.
 */
export enum SessionLifecycleState {
  OPEN = 'OPEN',
  COMPLETED = 'COMPLETED',
  TRASH = 'TRASH',
}

/**
 * @deprecated Wire compatibility for clients deployed before Completed became the
 * canonical lifecycle term. New code must use {@link SessionLifecycleState}.
 */
export enum SessionFilingState {
  OPEN = 'OPEN',
  ARCHIVED = 'ARCHIVED',
  TRASH = 'TRASH',
}

type SessionStateSource = {
  endReason?: SessionEndReason | string | null;
  completedAt?: Date | string | null;
  /** @deprecated Read compatibility for pre-Completed rows and clients. */
  archivedAt?: Date | string | null;
  deletedAt?: Date | string | null;
};

const completionTimestamp = (input: SessionStateSource): Date | string | null | undefined =>
  input.completedAt ?? input.archivedAt;

/** Input accepted by {@link deriveSessionState}. New code can pass `runStatus`; the
 * legacy/raw `status` spelling remains accepted for existing Prisma/API objects. */
export type SessionStateInput = SessionStateSource &
  (
    | { runStatus: RunStatus | string; status?: RunStatus | string | null }
    | { status: RunStatus | string; runStatus?: RunStatus | string | null }
  );

/** Derive execution state without consulting lifecycle timestamps. */
export function deriveSessionRunState(input: SessionStateInput): SessionRunState {
  const rawStatus = String(input.runStatus ?? input.status ?? '').toUpperCase();
  const reason = String(input.endReason ?? '').toLowerCase();

  switch (rawStatus) {
    case RunStatus.PENDING:
      return SessionRunState.QUEUED;
    case RunStatus.RUNNING:
      return SessionRunState.RUNNING;
    case RunStatus.AWAITING_INPUT:
      return SessionRunState.AWAITING_INPUT;
    case RunStatus.SUCCEEDED:
      return SessionRunState.SUCCEEDED;
    case RunStatus.FAILED:
      return SessionRunState.FAILED;
    case RunStatus.CANCELLED:
    case RunStatus.INTERRUPTED:
      // A bare INTERRUPTED means the user stopped a turn, not the session: it stays live
      // and schedulable. Any recorded endReason means the session itself was ended.
      if (rawStatus === RunStatus.INTERRUPTED && reason === '') {
        return SessionRunState.INTERRUPTED;
      }
      // Every deliberate end — filed, ended, stopped, deleted, task-driven — plus legacy
      // and unknown reasons settle here. None of them differ in what the user can do next.
      return SessionRunState.ENDED;
    default:
      return SessionRunState.ENDED;
  }
}

/** Derive canonical lifecycle membership without consulting run status or end reason. */
export function deriveSessionLifecycleState(input: SessionStateSource): SessionLifecycleState {
  if (input.deletedAt != null) return SessionLifecycleState.TRASH;
  if (completionTimestamp(input) != null) return SessionLifecycleState.COMPLETED;
  return SessionLifecycleState.OPEN;
}

/**
 * @deprecated Derive the legacy filing-state representation for old wire consumers.
 * New code should call {@link deriveSessionLifecycleState}.
 */
export function deriveSessionFilingState(input: SessionStateSource): SessionFilingState {
  switch (deriveSessionLifecycleState(input)) {
    case SessionLifecycleState.COMPLETED:
      return SessionFilingState.ARCHIVED;
    case SessionLifecycleState.TRASH:
      return SessionFilingState.TRASH;
    default:
      return SessionFilingState.OPEN;
  }
}

/**
 * Derive the stable, user-facing state without changing the stored runner status.
 * Filing state wins first, except that a real FAILED outcome remains visible after
 * archiving. CANCELLED is intentionally fail-to-dormant for missing/unknown legacy
 * reasons; a bare INTERRUPTED remains explicitly interrupted.
 */
export function deriveSessionState(input: SessionStateInput): SessionState {
  const rawStatus = String(input.runStatus ?? input.status ?? '').toUpperCase();
  const reason = String(input.endReason ?? '').toLowerCase();

  if (input.deletedAt != null) return SessionState.DELETED;
  if (completionTimestamp(input) != null && rawStatus !== RunStatus.FAILED) {
    return SessionState.COMPLETED;
  }

  switch (rawStatus) {
    case RunStatus.RUNNING:
      return SessionState.RUNNING;
    case RunStatus.AWAITING_INPUT:
      return SessionState.AWAITING_INPUT;
    case RunStatus.SUCCEEDED:
      return SessionState.COMPLETED;
    case RunStatus.FAILED:
      return SessionState.FAILED;
    case RunStatus.PENDING:
      return SessionState.QUEUED;
    case RunStatus.CANCELLED:
    case RunStatus.INTERRUPTED:
      // Frozen legacy mapping: old clients still decode this vocabulary, so it keeps the
      // CANCELLED/DORMANT split (and the retired 'orphaned' reason, spelled literally
      // because SessionEndReason no longer carries it) that SessionRunState has dropped.
      if (reason === 'orphaned') return SessionState.ENDED;
      if (
        reason === SessionEndReason.COMPLETED ||
        reason === SessionEndReason.DELETED ||
        reason === SessionEndReason.CANCELLED ||
        reason === SessionEndReason.TASK_CANCELLED
      ) {
        return SessionState.CANCELLED;
      }
      if (rawStatus === RunStatus.INTERRUPTED && reason === '') return SessionState.INTERRUPTED;
      return SessionState.DORMANT;
    default:
      // Unknown future/legacy raw values must not look live or queued.
      return SessionState.ENDED;
  }
}

/**
 * Terminal RunStatus for a session whose end was a *graceful* recycle, or null when it
 * wasn't one (a hard complete/delete/batch-stop, or no reason recorded). TASK_DONE settles
 * SUCCEEDED; TASK_CANCELLED/ENDED/MOVED settle CANCELLED. Returning an explicit status is
 * load-bearing for the reaper: its forceFinalize defaults to FAILED, so null would
 * resurface an unacknowledged graceful recycle as a run failure. Shared so the runner's
 * /finalize and the reaper's backstop cannot drift apart.
 */
export function gracefulEndStatus(endReason: string | null | undefined): RunStatus | null {
  switch (endReason) {
    case SessionEndReason.TASK_DONE:
      return RunStatus.SUCCEEDED;
    case SessionEndReason.TASK_CANCELLED:
    case SessionEndReason.ENDED:
    case SessionEndReason.MOVED:
      return RunStatus.CANCELLED;
    default:
      return null;
  }
}

/** Health of a registered runner machine. */
export enum RunnerStatus {
  ONLINE = 'ONLINE',
  OFFLINE = 'OFFLINE',
  DRAINING = 'DRAINING',
}

/**
 * Claude Code permission modes. Values map 1:1 to the Agent SDK `permissionMode`
 * option / the `--permission-mode` CLI flag.
 */
export enum PermissionMode {
  DEFAULT = 'default',
  ACCEPT_EDITS = 'acceptEdits',
  PLAN = 'plan',
  AUTO = 'auto',
  DONT_ASK = 'dontAsk',
  BYPASS = 'bypassPermissions',
}

/**
 * The permission modes DeepSeek Harness (`dsh`) can enforce, measured on 0.2.0-rc.2 (P4 evidence,
 * docs/evidence/deepseek-harness/p4/): Default and Don't Ask run its read-only file sandbox and
 * either ask through Orbit's approval card or reject each escalation; Auto runs its workspace-write
 * sandbox. Plan, Accept Edits and Bypass have no enforceable equivalent and are refused.
 */
export const DSH_PERMISSION_MODES: readonly PermissionMode[] = [
  PermissionMode.DEFAULT,
  PermissionMode.AUTO,
  PermissionMode.DONT_ASK,
];

/**
 * The permission modes Cursor CLI can be held to over ACP, measured on 2026.10.14-941492e
 * (docs/cursor-runtime-contract.md §5.4, §16.5). In every mode a write inside the workspace runs
 * without asking. Accept Edits is its default allowlist, with commands, MCP tools and web fetches
 * asking through Orbit's card; Plan adds Cursor's own plan mode and Orbit refuses every request; Auto
 * is Orbit's own review of each request (the runner allows a shell command itself, the rest go to the
 * card); Don't Ask refuses every request too; Bypass is `--force`. Default (ask before an edit) cannot
 * be kept, so it is refused (D6).
 */
export const CURSOR_PERMISSION_MODES: readonly PermissionMode[] = [
  PermissionMode.ACCEPT_EDITS,
  PermissionMode.PLAN,
  PermissionMode.AUTO,
  PermissionMode.DONT_ASK,
  PermissionMode.BYPASS,
];

/** What a new Cursor CLI session runs in when its caller named no mode and the account default is one
 *  Cursor CLI refuses: its own default allowlist. */
export const CURSOR_DEFAULT_PERMISSION_MODE = PermissionMode.ACCEPT_EDITS;

/** Grok accepts the five launch permission modes and exposes Plan through ACP session/set_mode. */
export const GROK_PERMISSION_MODES: readonly PermissionMode[] = [
  PermissionMode.DEFAULT, PermissionMode.ACCEPT_EDITS, PermissionMode.AUTO,
  PermissionMode.DONT_ASK, PermissionMode.BYPASS, PermissionMode.PLAN,
];

/**
 * The permission modes PI (`@earendil-works/pi-coding-agent`) can enforce through Orbit's fail-closed
 * `orbit-gate.ts` extension (docs/pi-runtime-contract.md §3–§4): every built-in tool (`read`, `write`,
 * `edit`, `bash`), `builtin:mcp` tool, and `codemode` outer + inner call is intercepted by `tool_call`,
 * and `bash` runs through a scrubbed `spawnHook` wrapped with Orbit's sandbox (`bwrap`). All six modes
 * are enforceable, and PI runs cleanly as root without Claude Code's root refusal.
 */
export const PI_PERMISSION_MODES: readonly PermissionMode[] = [
  PermissionMode.DEFAULT,
  PermissionMode.ACCEPT_EDITS,
  PermissionMode.PLAN,
  PermissionMode.AUTO,
  PermissionMode.DONT_ASK,
  PermissionMode.BYPASS,
];

/** Normalized run-event types streamed from runner → control plane → UI. */
export enum RunEventType {
  SYSTEM = 'system',
  ASSISTANT = 'assistant',
  TEXT_DELTA = 'text_delta',
  /** Extended-thinking block (durable) + its streaming increment (animation only). */
  THINKING = 'thinking',
  THINKING_DELTA = 'thinking_delta',
  TOOL_USE = 'tool_use',
  /** Live, broadcast-only output snapshot for an in-flight foreground tool. */
  TOOL_OUTPUT = 'tool_output',
  TOOL_RESULT = 'tool_result',
  STATUS = 'status',
  ERROR = 'error',
  RESULT = 'result',
  /** Interactive sessions (Route B). */
  USER = 'user', // a user turn entered the transcript
  // How far a user message got on its way into the engine's conversation. The runner
  // publishes one per transition after the `user` event that opens the turn (which carries
  // the first state itself): enqueued -> written -> acknowledged, or failed with a reason
  // and whether re-sending is safe. Payload: { turnId, delivery, reason?, retryable? }.
  // A message is only shown as sent once the engine's writer has accepted it, and only
  // `acknowledged` — the engine echoing it back — means it entered the conversation.
  USER_DELIVERY = 'user_delivery',
  TURN_END = 'turn_end', // one turn finished; session parks for the next input
  // What the person will probably type next, predicted after a turn ended (Claude
  // Code's `--prompt-suggestions`; the server's DeepSeek guess for every other engine,
  // docs/prompt-suggestions-design.md §8 P2). Durable and filed against
  // the turn it follows, so a reload replays it, and it is never drawn as a transcript row: a
  // client offers it in the empty composer while it is still the newest of user / turn_end /
  // prompt_suggestion. Payload: { text, source: 'engine' | 'orbit' }.
  PROMPT_SUGGESTION = 'prompt_suggestion',
  INTERRUPT = 'interrupt', // a turn was interrupted by the user
  // Tool-permission approvals (live-only SSE nudges; the durable record is the
  // Approval row, not a RunEvent — so they never collide with the runner's seq).
  APPROVAL_REQUEST = 'approval_request', // a tool call is awaiting a human allow/deny
  APPROVAL_RESOLVED = 'approval_resolved', // a pending approval was decided
  // A queued turn was added or withdrawn on another client. Live-only nudge: the durable source
  // of truth is GET /sessions/:id/turns, which focused clients re-fetch on receipt. Keeping the
  // payload empty avoids maintaining a second queued-turn wire shape on the event stream.
  QUEUED_TURNS_CHANGED = 'queued_turns_changed',
  // Settings › Translation: an agent reply (an `assistant` text block) or a prompt_suggestion was
  // translated into the owner's language, or its translation failed. Live-only, seq 0, like the
  // approval nudges, so it never takes a runner-owned seq: the durable record is the
  // `translation` key the server writes into the translated event's own payload, which every
  // replay (/events/page, the SSE catch-up, /events/:seq/full) carries. Payload:
  // TranslationEventPayload { of: <seq of the translated event>, lang, text } or { of, lang,
  // failed: true } (@orbit/shared translation.ts).
  TRANSLATION = 'translation',
  // "This stream cannot bring your window up to date in place — drop your cached window and
  // re-seed from a tail page." Never persisted. The SSE endpoint synthesizes it when a resuming
  // client's gap exceeds SSE_GAP_CAP; an apiserver hands it to its own streams of a session (never
  // over NOTIFY) when it gives up reading back events another apiserver stored
  // (RealtimeService.readBack). Like the approval nudges it rides seq 0, so a client must handle
  // it before its seq dedup. A client that doesn't know it falls through its reducer's default and
  // simply keeps the transcript it has.
  RESYNC = 'resync',
  // Background shells the agent launched with Bash(run_in_background). The runner derives
  // these from Claude's stream: BACKGROUND_TASK is the durable lifecycle signal (parsed
  // from the `<task-notification>` user message — status completed/failed/killed); it's the
  // reliable "this background process finished" event. BACKGROUND_OUTPUT is the live tail of
  // the process's output file (broadcast-only animation, like *_DELTA — not persisted).
  BACKGROUND_TASK = 'background_task',
  BACKGROUND_OUTPUT = 'background_output',
  // How far a background sub-agent or workflow has got, relayed from Claude Code's
  // `task_started`/`task_progress` frames (runner-go claude_task_progress.go) and keyed by the
  // launching Agent/Workflow call's tool_use id. Broadcast-only like BACKGROUND_OUTPUT: frequent,
  // and each one restates the whole picture. The last one rides the durable BACKGROUND_TASK that
  // ends the task, as its `progress`.
  TASK_PROGRESS = 'task_progress',
  // Control-plane-internal lifecycle signals (a session entered / left the Open list).
  // They ride the same realtime hub as run events — buying the cross-replica NOTIFY bridge for
  // free — but are NEVER persisted to run_events (the `type` column is a plain String, so no
  // migration) and NEVER enter a per-session transcript stream (streamForRun filters them via
  // isLifecycleType). streamForUser maps them to ControlEventType.SESSION_CREATED / SESSION_ENDED.
  SESSION_CREATED = 'session_created',
  SESSION_ENDED = 'session_ended',
  // A task (work item) the owner can see was created or updated — almost always via an agent's
  // MCP task_create/task_update. Like the session_* signals above it rides the realtime hub for
  // the free cross-replica NOTIFY bridge, is NEVER persisted, and NEVER enters a per-session
  // transcript stream (isLifecycleType). streamForUser maps it to ControlEventType.TASK_CHANGED
  // so the owner's task list/board refreshes live instead of waiting for its poll.
  TASK_CHANGED = 'task_changed',
  // An agent the owner can see was created or updated via an orchestrator's MCP
  // agent_create/agent_update. Same deal as TASK_CHANGED: rides the hub for the NOTIFY bridge,
  // never persisted, never in a transcript stream; streamForUser maps it to
  // ControlEventType.AGENT_CHANGED so the owner's agent list refreshes without a manual reload.
  AGENT_CHANGED = 'agent_changed',
  // A session's list-visible fields changed outside a turn — today only a rename, which no
  // STATUS/TURN_END accompanies. Maps to ControlEventType.SESSION_UPDATED, so the client gets the
  // same full summary it upserts for a status change.
  SESSION_UPDATED = 'session_updated',
  // Owner-level libraries: task lists, session tags, session folders, model providers. These have
  // no session to hang off, so they're published USER-SCOPED (RealtimeService.publishForUser) —
  // same hub, same NOTIFY bridge, but routed by owner id instead of by session.
  TASK_LIST_CHANGED = 'task_list_changed',
  TAG_CHANGED = 'tag_changed',
  // A session folder was created, renamed or deleted. Moving a session between folders is a
  // SESSION_UPDATED on that session instead: it changes one list row, not the folder set.
  FOLDER_CHANGED = 'folder_changed',
  PROVIDER_CHANGED = 'provider_changed',
  // A project's held criteria proposals changed: one was filed for the owner, or the owner decided
  // one. Owner-scoped like the libraries above — the question is the project owner's, not any
  // session's — and only a nudge: streamForUser maps it to
  // ControlEventType.PROJECT_CRITERIA_DECISIONS_CHANGED carrying the project id and nothing else.
  PROJECT_CRITERIA_DECISIONS_CHANGED = 'project_criteria_decisions_changed',
  // Whether one of the owner's projects moves changed: it was paused or resumed. Owner-scoped like
  // the criteria decisions above, and only a nudge: streamForUser maps it to
  // ControlEventType.PROJECT_CHANGED carrying the project id and nothing else.
  PROJECT_CHANGED = 'project_changed',
  // One of the owner's watches changed: it was made, edited, paused, resumed or stopped, it matched,
  // expired or ended unmatched, or one of its deliveries settled. Owner-scoped like the libraries
  // above, and only a nudge carrying the watch's id — never what the watch observed. Watch's
  // correctness never depends on it (docs/watch-contract.md §8.1): the watch list's own poll and
  // the leased reconciliation sweep are what make a lost one a latency bug and nothing else.
  WATCH_CHANGED = 'watch_changed',
  // One of the owner's wiki spaces changed: a changeset recorded something, the owner decided ops in
  // Review, or the space's own settings or bindings moved. Owner-scoped like the libraries above —
  // the wiki belongs to the account, not to the session that proposed into it — and only a nudge
  // carrying the SPACE's id: no entry, title, status, op or count (contract `realtime.redaction`).
  // Nothing depends on it (contract `realtime.correctness`): the wiki pages re-read on focus and on
  // reconnect, so a dropped one costs latency and nothing else.
  WIKI_CHANGED = 'wiki_changed',
  // Owner → agent translation became temporarily unavailable or available again: the apiserver's translator
  // circuit breaker opened, opened again or closed (MeTranslation.translationUnavailableUntil, @orbit/shared
  // translation.ts). The breaker is per process and the same for every account, so it reaches every user; only a
  // nudge, to read `GET /users/me` again.
  TRANSLATION_STATUS_CHANGED = 'translation_status_changed',
  // The owner's drive changed (docs/drive-technical-design.md §4.1, §5.4): a commit, create, rename, move,
  // delete or restore wrote rows to the change feed. Owner-scoped, and only a nudge carrying the feed's seq: a client
  // reads `GET /drive/changes` for what changed.
  DRIVE_CHANGED = 'drive_changed',
  // An agent's directory sync into the owner's Drive started, moved or ended (docs/drive-directory-sync-design.md
  // S4). Owner-scoped, and only a nudge naming the sync: a client reads `GET /drive/syncs`.
  DRIVE_SYNC = 'drive_sync',
  // What some sessions' schedule cards (`GET /sessions/:id/schedule-cards`) read may have moved: a card was put up or
  // decided, a change was recorded or undone, or a schedule its cards and records name changed. Owner-scoped like the
  // libraries above, and only a nudge naming those sessions: streamForUser maps it to
  // ControlEventType.SCHEDULE_CARDS_CHANGED, for a stream that declared `hints=schedule_cards` only.
  SCHEDULE_CARDS_CHANGED = 'schedule_cards_changed',
  // The owner's account preferences (`PATCH /users/me/preferences` or a SETTINGS_CHANGE approval) changed.
  // Owner-scoped, and only a nudge carrying the owner's id: clients re-read `GET /users/me` for the new
  // preferences (including `uiLanguage` and `theme`) across tabs and devices.
  PREFERENCES_CHANGED = 'preferences_changed',
  // A report the user sent from the assistant got an update, lost one, or had one read. User-scoped, and only a nudge
  // carrying the user's id: it goes to the sender and to whoever wrote the update.
  FEEDBACK_UPDATES_CHANGED = 'feedback_updates_changed',
}

/** Control-plane-internal lifecycle signals (see RunEventType): published through the realtime
 *  hub but filtered OUT of every per-session transcript stream and never persisted. */
export function isLifecycleType(t: RunEventType): boolean {
  return (
    t === RunEventType.SESSION_CREATED ||
    t === RunEventType.SESSION_ENDED ||
    t === RunEventType.SESSION_UPDATED ||
    t === RunEventType.TASK_CHANGED ||
    t === RunEventType.AGENT_CHANGED ||
    t === RunEventType.TASK_LIST_CHANGED ||
    t === RunEventType.TAG_CHANGED ||
    t === RunEventType.FOLDER_CHANGED ||
    t === RunEventType.PROVIDER_CHANGED ||
    t === RunEventType.PROJECT_CRITERIA_DECISIONS_CHANGED ||
    t === RunEventType.PROJECT_CHANGED ||
    t === RunEventType.WATCH_CHANGED ||
    t === RunEventType.WIKI_CHANGED ||
    t === RunEventType.TRANSLATION_STATUS_CHANGED ||
    t === RunEventType.DRIVE_CHANGED ||
    t === RunEventType.DRIVE_SYNC ||
    t === RunEventType.SCHEDULE_CARDS_CHANGED ||
    t === RunEventType.PREFERENCES_CHANGED ||
    t === RunEventType.FEEDBACK_UPDATES_CHANGED
  );
}

/** Lifecycle of a human-facing work item (Task). */
export enum TaskStatus {
  OPEN = 'OPEN',
  IN_PROGRESS = 'IN_PROGRESS',
  DONE = 'DONE',
  CANCELLED = 'CANCELLED',
  /** A run ended in a genuine failure (e.g. an API/content-filter error the agent
   *  couldn't recover from) and the work needs a human — distinct from OPEN, which the
   *  reclaim backstop uses for retryable infra hiccups / user cancels. */
  FAILED = 'FAILED',
}

/** Where a project stands as a piece of work: still pursued, achieved, or abandoned. The same
 *  vocabulary as {@link TaskStatus} on purpose — a project and its tasks are the same kind of
 *  claim at different scales. Filing (archive/hide) is a separate concern and does not belong
 *  in this enum. */
export enum ProjectStatus {
  OPEN = 'OPEN',
  DONE = 'DONE',
  CANCELLED = 'CANCELLED',
}

/** What an agent is to a project's team: the identity that decides what the project does next,
 *  or one that identity may hand work to. */
export enum ProjectRole {
  COORDINATOR = 'COORDINATOR',
  MEMBER = 'MEMBER',
}

/** Who/what authored a Task (polymorphic creator). */
export enum CreatorType {
  USER = 'USER',
  AGENT = 'AGENT',
}

/** Local coding runtime used by an Orbit agent/session. */
export enum AgentProvider {
  CLAUDE = 'claude',
  CODEX = 'codex',
  KIMI = 'kimi',
  OPENCODE = 'opencode',
  /** Google's Antigravity CLI (`agy`), driven headless; see docs/antigravity-runtime-contract.md. */
  ANTIGRAVITY = 'antigravity',
  /** DeepSeek Harness, driven through ACP. An engine like the rest: it runs on a DeepSeek key, which
   *  Claude Code and OpenCode can run as well (providerEngines.ts). */
  DSH = 'dsh',
  /** Cursor CLI, driven through its own ACP server (`agent acp`); see docs/cursor-runtime-contract.md.
   *  Migration 0426 moved any configured provider, pool or retired name that held the slug aside. */
  CURSOR = 'cursor',
  GROK = 'grok',
  /** PI CLI (`@earendil-works/pi-coding-agent`), driven headless over `--mode rpc`; see docs/pi-runtime-contract.md.
   *  Migration 2304 moved any configured provider, pool or retired name that held the slug aside. */
  PI = 'pi',
}

// ── Agent-First Landing (docs/design/agent-first-landing.md §6, §7, §10.1) ────────────────────

/** Who decides whether a verified candidate enters upstream (`ProjectLandingPolicy.authority`). */
export const LANDING_AUTHORITIES = ['AUTOMATIC', 'ASK_OWNER'] as const;
export type LandingAuthority = (typeof LANDING_AUTHORITIES)[number];

/** Closed state machine for one `ProjectLandingCandidate` (§7.2). */
export const PROJECT_LANDING_CANDIDATE_STATES = [
  'PREPARING',
  'PLANNING',
  'VERIFYING',
  'JUDGING',
  'AWAITING_OWNER',
  'QUEUED_TO_LAND',
  'LANDING',
  'PULL_REQUEST',
  'LANDED',
  'CONFLICT',
  'FAILED',
  'DECLINED',
  'CANCELLED',
  'SUPERSEDED',
] as const;
export type ProjectLandingCandidateState = (typeof PROJECT_LANDING_CANDIDATE_STATES)[number];

/** Terminal candidate states guarded by `project_landing_candidate_terminal_guard` (J4). */
export const PROJECT_LANDING_CANDIDATE_TERMINAL_STATES = [
  'LANDED',
  'CONFLICT',
  'FAILED',
  'DECLINED',
  'CANCELLED',
  'SUPERSEDED',
] as const;
export type ProjectLandingCandidateTerminalState =
  (typeof PROJECT_LANDING_CANDIDATE_TERMINAL_STATES)[number];

/** Policy Agent Turn 2 (`JUDGING`) sign-off verdict (§6.1, D2). */
export const GATE_VERDICTS = ['PASS', 'FAIL', 'NEEDS_OWNER'] as const;
export type GateVerdict = (typeof GATE_VERDICTS)[number];

/** Risk level assigned by Policy Agent Turn 1 (`PLANNING`) in `InspectionPlan`. */
export const LANDING_PLAN_RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH'] as const;
export type LandingPlanRiskLevel = (typeof LANDING_PLAN_RISK_LEVELS)[number];

/** First-class step kinds inside `InspectionPlan` (§6.4). */
export const LANDING_PLAN_STEP_KINDS = ['SHELL', 'AGENT_CHECK'] as const;
export type LandingPlanStepKind = (typeof LANDING_PLAN_STEP_KINDS)[number];

/** Runtime verification modes for `AGENT_CHECK` steps (§6.4). */
export const AGENT_INSPECTION_STEP_MODES = ['BROWSER_VISUAL', 'SANDBOX_SMOKE', 'CUSTOM'] as const;
export type AgentInspectionStepMode = (typeof AGENT_INSPECTION_STEP_MODES)[number];

/** Execution receipt states for one `ProjectLandingPlanStep` (§10.1). */
export const LANDING_PLAN_STEP_STATUSES = [
  'PENDING',
  'RUNNING',
  'PASSED',
  'FAILED',
  'INCONCLUSIVE',
  'NEEDS_OWNER',
  'REUSED',
  'SKIPPED_UPSTREAM_FAIL',
  'CANCELLED',
  /** Failed, and failed the same way in the baseline view (base content, candidate HEAD): not caused by the candidate. */
  'PREEXISTING',
  /** Replaced by the reviewer's plan amendment: kept as history, never counted. */
  'AMENDED',
  /**
   * Held for the candidate this one was fast-carried from, and the platform attested that it still does
   * (docs/design/parallel-landing-queue.md §3.9). Only the platform writes it. A candidate DTO shows it as REUSED.
   */
  'FAST_CARRIED',
] as const;
export type LandingPlanStepStatus = (typeof LANDING_PLAN_STEP_STATUSES)[number];

/**
 * How a failing SHELL step's baseline run compared with the candidate's run
 * (docs/landing-agent-first-design.md §3.1): `SAME` makes the step PREEXISTING; every other outcome
 * leaves it FAILED. `NOT_COMPARABLE` is also what a missing baseline (an older runner) reads as.
 */
export const BASELINE_OUTCOMES = ['SAME', 'BASE_PASSED', 'DIFFERENT', 'NOT_COMPARABLE'] as const;
export type BaselineOutcome = (typeof BASELINE_OUTCOMES)[number];
