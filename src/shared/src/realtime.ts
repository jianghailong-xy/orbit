import {
  ProjectStatus,
  RunStatus,
  SessionEndReason,
  SessionFilingState,
  SessionLifecycleState,
  SessionRunState,
  SessionState,
} from './enums';
import type { SessionCoordinatorHandoff, SessionCoordinatorHandoffReceived } from './coordinator-handoff';
import type { SessionCapabilities, SessionSlotWait } from './dto';
import type { ConfirmationUnderReview } from './owner-confirmation-review';
import type { SessionOwnerItem, SessionOwnerRequest, SessionTaskMoveGroup, SessionWaitingKind } from './project-progress';
import type { ExternalMessageFrom, OrbitMessageFrom, SessionMessageFrom } from './session-message';
import type { SessionCreatedTasksActive, SessionHoldReason, SessionPhase, SessionTurnOutcome, SessionWaitingOn } from './session-phase';
import type { SessionFailureReason } from './sessionFailureReason';
import type { SessionActivity } from './task-run-reason';
import type { SessionRequestPeer } from './session-request';
import type { SessionSourceRefusalDetail, SourceRefusalCode, SourceState } from './source';

/**
 * The user-scoped control-plane stream's wire protocol (`GET /api/events`).
 *
 * One always-on, per-user SSE connection multiplexes coarse lifecycle / status / approval /
 * background events across ALL of the user's sessions, so clients drive their lists, badges and
 * notifications from push instead of per-list polling. Transcript bodies (text/thinking deltas,
 * tool calls, ...) never ride this stream — the focused console keeps its own per-session
 * `GET /sessions/:id/events` data-plane stream. There is no `sinceSeq` replay here: on (re)connect
 * a client rebuilds its derived state from one REST list snapshot, then follows.
 * See docs/realtime-control-plane-stream.md.
 */

/** Control-plane event types — their own namespace, never mixed with `RunEventType`. */
export enum ControlEventType {
  /** A session entered the user's Open list (created, or restored from Completed/Trash). */
  SESSION_CREATED = 'session.created',
  /** status / title / lastTurnAt / pendingApprovals changed — `data` is a full
   *  `ControlSessionSummary` the client upserts wholesale (decision Q2: no field deltas). */
  SESSION_UPDATED = 'session.updated',
  /** Compatibility event name for a lifecycle change to Completed or Trash. */
  SESSION_ENDED = 'session.ended',
  /** A run error — its own event (decision Q3) so mid-turn recoverable errors, which status
   *  transitions can't express, still reach the client exactly once. */
  SESSION_ERROR = 'session.error',
  APPROVAL_REQUESTED = 'approval.requested',
  APPROVAL_RESOLVED = 'approval.resolved',
  /** A background shell the agent launched finished (completed/failed/killed). */
  BACKGROUND_TASK = 'background.task',
  /** A task (work item) the owner can see was created or updated — usually via an agent's MCP
   *  task_create/task_update. `data` is a `ControlTaskChanged`: bounded changes name the exact rows
   *  a client may refetch, while destructive/ambiguous changes explicitly request a full resync.
   *  `sessionId` names the task's creator session (its scope on this stream). */
  TASK_CHANGED = 'task.changed',
  /** An agent the owner can see was created or updated — via an orchestrator's MCP
   *  agent_create/agent_update. `data` is a `ControlAgentChanged`; like `task.changed` it's only a
   *  nudge to refetch the agent list. `sessionId` names the calling (orchestrator) session. */
  AGENT_CHANGED = 'agent.changed',
  /** One of the owner's task lists changed (created/renamed/deleted). USER-SCOPED: `sessionId` is
   *  empty. `data` is a `ControlResourceChanged`; a nudge to refetch the task-list queries. */
  TASK_LIST_CHANGED = 'task.list.changed',
  /** The owner's session-tag library changed. USER-SCOPED (see above). */
  TAG_CHANGED = 'tag.changed',
  /** One of the owner's session folders was created, renamed or deleted. USER-SCOPED (see above).
   *  `data` is a `ControlResourceChanged` naming the folder: a nudge to re-read
   *  `GET /session-folders`. A session moved between folders is a `session.updated` instead, whose
   *  summary carries the new `folderId`. */
  FOLDER_CHANGED = 'folder.changed',
  /** The deployment's configured model providers changed. USER-SCOPED (see above). */
  PROVIDER_CHANGED = 'provider.changed',
  /** A project's pending criteria decisions changed — a loosening edit was held for the owner, or
   *  the owner decided one. USER-SCOPED (see above). `data` is a `ControlResourceChanged` naming the
   *  project: a nudge to re-read that project's pending decisions, never the proposal or its key. */
  PROJECT_CRITERIA_DECISIONS_CHANGED = 'project.criteria_decisions.changed',
  /** Whether one of the owner's projects moves changed: it was paused or resumed (Pause project, or
   *  an older client's Automatic switch). USER-SCOPED (see above). `data` is a
   *  `ControlResourceChanged` naming the project: a nudge to re-read that project, nothing more. */
  PROJECT_CHANGED = 'project.changed',
  /** One of the owner's watches changed — made, edited, paused, resumed, stopped, matched, expired,
   *  ended unmatched, or one of its deliveries delivered or dead-lettered. USER-SCOPED (see above).
   *  `data` is a `ControlResourceChanged` naming the watch and NOTHING else: not its state, not its
   *  targets' states, not a snapshot and not a Match reason (contract `deliveryGuards.redaction`).
   *  A nudge to re-read the watch list, and only that — a client may not conclude from its arrival
   *  what changed, and Watch's correctness never depends on it arriving at all
   *  (docs/watch-contract.md §8.1). */
  WATCH_CHANGED = 'watch.changed',
  /** One of the owner's wiki spaces changed — a changeset recorded something, the owner decided ops
   *  in Review, or the space's settings or bindings moved. USER-SCOPED (see above). `data` is a
   *  `ControlResourceChanged` naming the SPACE and NOTHING else: no entry, title, status, op or count
   *  (contract `realtime.redaction`). A nudge to re-read what the client shows — the wiki pages and
   *  the Review queue — and only that; a client may not conclude from its arrival what changed, and
   *  nothing depends on it arriving at all (contract `realtime.correctness`). */
  WIKI_CHANGED = 'wiki.changed',
  /** Owner → agent translation became temporarily unavailable or available again (the translator circuit
   *  breaker opened, opened again or closed; MeTranslation.translationUnavailableUntil). USER-SCOPED (see
   *  above), sent to every user. `data` is a `ControlResourceChanged` whose id is `translation` and nothing
   *  else: a nudge to read `GET /users/me` again. Shipped clients treat it as an unknown type. */
  TRANSLATION_STATUS_CHANGED = 'translation.status_changed',
  /** The owner's account preferences (`PATCH /users/me/preferences`) changed. USER-SCOPED (see above):
   *  `data` is a `ControlResourceChanged` naming the owner, a nudge for other tabs and devices to re-read
   *  `GET /users/me` so preferences such as `uiLanguage` and `theme` sync live. */
  PREFERENCES_CHANGED = 'preferences.changed',
  /** A report sent from the assistant got an update, lost one, or had one read. USER-SCOPED (see above), sent to the
   *  report's sender and to whoever wrote the update: `data` is a `ControlResourceChanged` naming the user, a nudge to
   *  read `GET /help/ask/updates` and the open report again. The native clients have no assistant and ignore it. */
  FEEDBACK_UPDATES_CHANGED = 'feedback.updates_changed',
  /** The owner's drive changed: a write added rows to its change feed (docs/drive-technical-design.md §5.4).
   *  USER-SCOPED (see above). `data` is a `ControlDriveChanged`: the feed's seq and nothing else, a nudge to read
   *  `GET /drive/changes`. Sent ONLY to a stream that declared it with `GET /api/events?hints=drive_changed`
   *  (`CONTROL_HINT_DRIVE_CHANGED`): an agent writing through the mount commits often, and a shipped client re-reads
   *  everything on a type it does not know. */
  DRIVE_CHANGED = 'drive.changed',
  /** An agent's directory sync into the owner's Drive started, reported progress or ended
   *  (docs/drive-directory-sync-design.md S4). USER-SCOPED (see above). `data` is a `ControlDriveSync`: the sync's
   *  id and nothing else, a nudge to read `GET /drive/syncs`. Sent ONLY to a stream that declared it with
   *  `GET /api/events?hints=drive_syncs` (`CONTROL_HINT_DRIVE_SYNCS`): a running sync reports every two seconds, and a
   *  shipped client re-reads everything on a type it does not know. */
  DRIVE_SYNC = 'drive.sync',
  /** The owner's Open list may read differently than it did. USER-SCOPED (see above). `data` is a
   *  `ControlListChanged`. Sent ONLY to a stream that declared it with
   *  `GET /api/events?hints=list_changed` (`CONTROL_HINT_LIST_CHANGED`): shipped clients treat a type
   *  they do not know as "re-read everything", so an undeclared stream never receives it. A hint, not
   *  a change: the client answers it with a conditional `GET /sessions?view=open&since=<cursor>`,
   *  which is the truth. A newly connected stream gets one with the current version about a second
   *  after it connects, whether or not anything moved — that is what a client's reconnect read is
   *  answered against (list-freshness-design.md R4), so a write between the read and the subscription
   *  is not lost. After that a stream gets one only when the version differs from the one it was last
   *  told, at most one per second. Derived from the Open list's own counters and clock thresholds, so
   *  it also covers writes that publish no event at all. */
  SESSIONS_LIST_CHANGED = 'sessions.list_changed',
  /** One of the owner's requests (`GET /owner-requests`) may read differently than it did: filed, answered,
   *  expired, withdrawn or otherwise settled, by any writer. USER-SCOPED (see above). `data` is
   *  `{ version }`, an opaque string: a nudge to re-read `GET /owner-requests`, which is the truth. Sent
   *  ONLY to a stream that declared it with `GET /api/events?hints=owner_requests`
   *  (`CONTROL_HINT_OWNER_REQUESTS`): shipped clients treat a type they do not know as "re-read
   *  everything", so an undeclared stream never receives it. Like `sessions.list_changed` it is derived
   *  from the stored rows, not published by the writers: a new stream is told the current version about a
   *  second after it connects, and after that only a version that differs from the one it holds, at most
   *  once a second. The asking session's `session.updated` is still published as before. */
  OWNER_REQUESTS_CHANGED = 'owner_requests.changed',
  /** What some sessions' schedule cards (`GET /sessions/:id/schedule-cards`) read may have moved: one of them put up a
   *  card or the owner decided it, a change it made was recorded or undone, or a schedule its cards and records name
   *  was edited, paused, resumed, ended or deleted. USER-SCOPED (see above). `data` is a
   *  `ControlScheduleCardsChanged` naming those sessions: a nudge to re-read their cards, nothing more. Published by
   *  the writers after they commit. Sent ONLY to a stream that declared it with `GET /api/events?hints=schedule_cards`
   *  (`CONTROL_HINT_SCHEDULE_CARDS`): shipped clients treat a type they do not know as "re-read everything", so an
   *  undeclared stream never receives it, and the session events they re-read the cards on are published as before. */
  SCHEDULE_CARDS_CHANGED = 'schedule_cards.changed',
  /** Reserved generic notification channel — future pushes ride this without a protocol bump. */
  NOTIFICATION = 'notification',
}

/** The envelope every control-plane event ships in. One connection carries many sessions, so
 *  each event names its scope; `agentId` lets per-agent lists filter client-side. */
export interface ControlEvent {
  type: ControlEventType;
  /** The session this event is about — EMPTY for the user-scoped events (`task.list.changed` /
   *  `tag.changed` / `folder.changed` / `provider.changed` / `project.criteria_decisions.changed` /
   *  `project.changed` / `watch.changed` / `wiki.changed` / `translation.status_changed` / `sessions.list_changed` / `owner_requests.changed` / `schedule_cards.changed`), which belong to the owner, not to any
   *  one session. Clients must dispatch on `type`, not on the presence of a
   *  session id. */
  sessionId: string;
  agentId: string | null;
  /** ISO-8601. */
  ts: string;
  /** Typed per `type` — see the payload interfaces below. */
  data: Record<string, unknown>;
}

/** The `hints=` value a `GET /api/events` connection declares to receive `sessions.list_changed`.
 *  Comma-separated with any other hint a later server may learn; unknown values are ignored. */
export const CONTROL_HINT_LIST_CHANGED = 'list_changed';

/** The `hints=` value a `GET /api/events` connection declares, beside `list_changed`, to be told which
 *  workspaces' Open lists moved: `scopes` on `sessions.list_changed`. A stream that does not declare it
 *  never sees the field. */
export const CONTROL_HINT_LIST_SCOPES = 'list_scopes';

/** The `hints=` value a `GET /api/events` connection declares to receive `drive.changed`. */
export const CONTROL_HINT_DRIVE_CHANGED = 'drive_changed';

/** `data` for `drive.changed`: the change feed's seq when the write committed, as a decimal string. */
export interface ControlDriveChanged {
  seq: string;
}

/** The `hints=` value a `GET /api/events` connection declares to receive `drive.sync`. */
export const CONTROL_HINT_DRIVE_SYNCS = 'drive_syncs';

/** `data` for `drive.sync`: the sync that moved. */
export interface ControlDriveSync {
  syncId: string;
}

/** The `hints=` value a `GET /api/events` connection declares to receive `owner_requests.changed`. */
export const CONTROL_HINT_OWNER_REQUESTS = 'owner_requests';

/** The `hints=` value a `GET /api/events` connection declares to receive `schedule_cards.changed`. */
export const CONTROL_HINT_SCHEDULE_CARDS = 'schedule_cards';

/** At most this many sessions are named by one `schedule_cards.changed`; a wider change is a `resync`. */
export const SCHEDULE_CARDS_CHANGED_MAX_SESSIONS = 100;

/** `data` for `schedule_cards.changed`. */
export interface ControlScheduleCardsChanged {
  /** The sessions whose schedule cards may read differently now. */
  cardSessionIds: string[];
  /** True when the change named more sessions than one event carries: every session's cards may have moved. */
  resync: boolean;
}

/** `data` for `sessions.list_changed`. */
export interface ControlListChanged {
  /** An opaque hint token: the account's Open-list counter sums and the clock part of the list (runners'
   *  id, name, status and liveness, share links, foreign running turns, the clock thresholds), which
   *  leaves out runner heartbeats. It is NOT the Open list's ETag version. A client compares it with
   *  nothing but a previous hint's. The first hint a stream gets, shortly after it connects, carries
   *  the current token even when nothing moved. */
  version: string;
  /** With `hints=list_scopes` only: the public ids of the workspaces whose Open lists may read differently
   *  since the previous hint to this stream. A list filtered to one workspace reads only when its workspace is
   *  among them; a list with no workspace filter reads on every hint. Absent: any list may (the first hint
   *  after a connect, an account-wide source, a clock threshold, a runner change). Never empty. */
  scopes?: string[];
}

/** Project membership derived from direct coordinator, landing, task, context or judgment links.
 *  `LANDING` is the platform-driven container of a landing subject (contract §2.9 LS6): it is
 *  listed only by `GET /sessions?projectId=&includeLanding=1`, never by a flat list. `CHILD` is a
 *  legacy role no longer emitted by the server, kept in the union for older-server compatibility. */
export interface SessionProjectMembership {
  projectId: string;
  projectTitle: string;
  projectStatus: `${ProjectStatus}`;
  role: 'COORDINATOR' | 'LANDING' | 'TASK' | 'CONTEXT' | 'JUDGMENT' | 'CHILD';
}

/** `data` for `session.created` / `session.updated`: the slim list-row summary, field-aligned
 *  with the `GET /sessions` list response so the client can upsert it verbatim. */
export interface ControlSessionSummary {
  id: string;
  /** What drives the session (contract §2.9): CONVERSATION, or LANDING for the platform-driven
   *  container a landing subject opens. Optional for rolling-version peers; a landing publishes no
   *  `session.created` / `session.updated` at all. */
  sessionKind?: 'CONVERSATION' | 'LANDING';
  /** Work item whose run this session represents. Optional for rolling-version compatibility;
   *  null means an ordinary conversation rather than a task run. */
  taskId?: string | null;
  title: string | null;
  /** @deprecated Raw runner status; retained as a wire-compatible alias of `runStatus`. */
  status: RunStatus;
  /** Raw runner/process status. */
  runStatus: RunStatus;
  /** @deprecated Combined lifecycle state; use `runState` + `lifecycleState`. */
  sessionState: SessionState;
  /** Execution state, independent of Completed/Trash membership. */
  runState: SessionRunState;
  /** Canonical current list membership. */
  lifecycleState: SessionLifecycleState;
  /** @deprecated Compatibility representation; use `lifecycleState`. */
  filingState: SessionFilingState;
  /** Current run failure or hold notice. Current servers send null too, clearing a client's earlier error. */
  error?: string | null;
  /** Completed engine turns, matching the list row. Absent from an older control plane. */
  numTurns?: number;
  /** The PENDING gate computed by `queuedReasonSql`; null when no gate applies or the run leaves PENDING. */
  queuedReason?: string | null;
  /** The three-state field and the facts beside it (session-phase.ts, contracts/session-state.contract.json).
   *  Absent from an older control plane. */
  phase?: SessionPhase;
  released?: boolean;
  lastTurnOutcome?: SessionTurnOutcome | null;
  waitingOn?: SessionWaitingOn | null;
  holdReason?: SessionHoldReason | null;
  endReason?: string | null;
  workFinished?: boolean;
  /** The failure the session's row carries (sessionFailureReason): its class, code, the provider's words and whether
   *  a retry is offered; null when it carries none. Absent from an older control plane. */
  failureReason?: SessionFailureReason | null;
  /** The Background mark's inputs (SessionBackgroundFields), as the list row carries them. Absent from an older
   *  control plane. */
  activity?: SessionActivity | null;
  runningBgCount?: number;
  /** The tasks this session created that are running or queued now, null when none (SessionCreatedTasksActive).
   *  Absent from an older control plane. */
  createdTasksActive?: SessionCreatedTasksActive | null;
  /** Its sandboxes that run or wait are all waiting for room: a parked row reads "Sandbox waiting for room". Absent
   *  from an older control plane. */
  sandboxQueued?: boolean;
  /** Server-derived actions; optional for rolling-version compatibility. */
  capabilities?: SessionCapabilities;
  /** The engine the session runs on for good — the CLI on the runner (`claude`, `codex`, `kimi`,
   *  `antigravity`, `opencode`, `dsh`, `cursor`); null when it was never recorded and its credential is gone.
   *  Absent from an older control plane. */
  engine?: string | null;
  agentId: string | null;
  agent: { id: string; name: string | null; model: string | null; effort: string | null } | null;
  /** The session folder this session is filed in, or null when it is in no folder. Always sent by
   *  a server that has folders, so the `session.updated` a move publishes is how other clients see
   *  it: a client folding this summary into a row must treat null as a value and clear its own.
   *  Only an absent key — an older control plane — means "unchanged". */
  folderId?: string | null;
  /** Project relation projected onto a coordinator Session. Optional for rolling-version peers. */
  projectId?: string | null;
  projectTitle?: string | null;
  /** Always sent by current servers; null clears membership, absence supports older peers. */
  projectMembership?: SessionProjectMembership | null;
  /** Which commit this run starts from (`docs/project-source-contract.md` §6.1): `UNBOUND` for
   *  every Legacy session, `SELECTED` / `PINNED` while a resolved one is being pinned, and
   *  `REFUSED` when the runner refused its baseline before any engine started. Always sent by a
   *  server that knows about SOURCE — the "this run never started" card reads it BEFORE the run
   *  status, because a refused session is not waiting for anything. */
  sourceState?: SourceState;
  /** Which §10.1 gate refused it, when `sourceState` is REFUSED; null on every other session, and
   *  absent only from an older control plane. */
  sourceRefusalCode?: SourceRefusalCode | null;
  /** The structured diagnosis that came with the code, with §10.1's `fixAction` in it — what the
   *  card tells the owner to do. Null on every session that was not refused. */
  sourceRefusalDetail?: SessionSourceRefusalDetail | null;
  /** Active control-plane repair facts involving this exact Session. Always sent by current
   *  servers (including `[]` on recovery) so a stream upsert can both install and clear one. */
  controlPlaneObligations?: Array<{
    obligationId: string;
    obligationRevision: string;
    bindingDigest: string;
    capability: string;
    tenantId: string;
    projectId: string;
    taskId: string;
    sessionId: string;
    turnId: string;
    factKind: string;
    errorFingerprint: string;
    reasonCode: string;
    reason: string;
    owner: string;
    requiredAction: string;
    actionProtocol: unknown;
    attemptedActions: unknown;
    firstFailureAt: string;
    latestFailureAt: string;
    observationCount: number;
  }>;
  questionWithCoordinator?: { count: number; since: string; dueAt: string } | null;
  pendingApprovals: number;
  /** What `pendingApprovals` is counting, when one word says it better than "approval":
   *  `OWNER_CONFIRMATION` when everything counted is an OWNER_CONFIRMED task's run waiting for its
   *  owner to confirm it done, and `OWNER_ITEM` when everything counted is one of the four things a
   *  project waits on its owner in person for (`ownerItems`, oldest first) — the row then says that
   *  item's own word rather than "Waiting for approval". Null otherwise; absent from an older
   *  control plane. */
  waitingKind?: SessionWaitingKind | null;
  /** The OWNER_CONFIRMED request on this run's session that is still with its reviewer
   *  (docs/owner-confirmation-review-contract.md §5 N3): the row says "Under review" where it would
   *  say "Waiting for your confirmation", and it is not counted in `pendingApprovals`. Always sent by
   *  a server that knows about reviews, as null when there is none — a client folding this summary
   *  into a row it holds clears its own on that null; only an absent key, from an older control
   *  plane, means "unchanged". */
  confirmationUnderReview?: ConfirmationUnderReview | null;
  /** Which of the four owner items are waiting on this conversation, oldest first (§7.6 V13) — so
   *  the "needs you" banner can name one and open its card instead of only counting. Each item may
   *  also carry the server-derived `need` short phrase (for example "Checks failed"); it is
   *  optional so an older control plane can still be folded safely. Always sent by a server that
   *  knows about them, as `[]` when none: a client folds this summary into a row it holds, and an
   *  item that was answered clears the banner by arriving as an empty list. An absent key is an
   *  older control plane, and leaves whatever the row had. */
  ownerItems?: SessionOwnerItem[];
  /** The open owner requests this session asked (`request_owner_action`), oldest first — what the
   *  row's `OWNER_REQUEST` word names. Sent as `[]` when there are none, for the reason `ownerItems`
   *  is; absent from an older control plane. */
  ownerRequests?: SessionOwnerRequest[];
  /** The PENDING task-move groups waiting on this session — as the asker, or as the target
   *  project's coordinator — oldest first. Sent as `[]` when there are none, like `ownerRequests`. */
  taskMoves?: SessionTaskMoveGroup[];
  /** The sessions this one asked for a reply and is still waiting on (`session_send` /
   *  `project_send` with `expectReply`, docs/session-request-reply-contract.md §6), oldest first.
   *  Sent as `[]` when there are none, for the reason `ownerItems` is; absent from an older
   *  control plane. */
  awaitingReplyFrom?: SessionRequestPeer[];
  /** The sessions waiting on a reply from this one, oldest first. Same `[]` convention. */
  owesReplyTo?: SessionRequestPeer[];
  lastTurnAt: string | null;
  /** Where the row sits in the session list (session.listed_at, migration 1490): moved only when the session changes
   *  for its owner — created, a person's message, a turn ending on them, ended or completed — never by streamed
   *  activity, which moves lastTurnAt. Clients sort by this. Absent from an older control plane. */
  listedAt?: string;
  /** When the server will re-send the message this run's failure killed, or null if nothing is
   *  armed. Part of the summary because it is part of what `runState: FAILED` means here: a
   *  failure with a retry armed is one the server intends to undo, which the clients draw as
   *  Retrying rather than Failed. Always sent (as null when nothing is armed) — a client that
   *  folds the summary into a loaded row must treat that null as a value and clear its own,
   *  since it is how the row learns the retries ran out; only an absent key means "unchanged",
   *  and only an older control plane omits it. */
  retryAt?: string | null;
  /** When the engine first spoke for the current run, or null while it has not. Part of the
   *  summary because `runStatus: RUNNING` alone cannot distinguish a session whose agent is
   *  working from one whose runtime is still coming up — a checkout, a CLI cold start and an
   *  MCP handshake, seconds during which the clients otherwise draw a working spinner for an
   *  agent that has not read the prompt. Always sent (as null while starting); an absent key
   *  means only that an older control plane does not know about it, and a client that has
   *  never seen it simply keeps today's two-state behaviour. */
  engineStartedAt?: string | null;
  /** What the engine is doing while engineStartedAt is still null — see Session.enginePhase.
   *  Null is "no named phase", and so is an absent key from an older control plane. A value a
   *  client does not recognise must read as null too: runners self-update on their own schedule
   *  and may name a phase before any client knows what to say about it. */
  enginePhase?: string | null;
  /** When the current run was claimed. Written by nothing but the claim, so a wait can be measured
   *  from it — lastTurnAt moves with activity. Absent from an older control plane. */
  runClaimedAt?: string | null;
  /** When enginePhase entered the phase it holds; null whenever enginePhase is. A keepalive that
   *  re-announces the same phase does not move it. Absent from an older control plane. */
  enginePhaseSince?: string | null;
  /** Beside enginePhase `waiting_for_slot` only: the full runner's counts (SessionSlotWait). The session list row
   *  carries it; a summary that leaves it out leaves it as it was, and null is "no such wait". */
  slotWait?: SessionSlotWait | null;
  /** The rolling recap and when it was written (`Session.recapText`/`recapAt`), the line the list
   *  prefers to `lastAssistantText`. Sent as null on a session that has none — a value, so a client
   *  folding this summary into a row clears the recap a manual refresh dropped; only an absent key,
   *  from an older control plane, means "unchanged". */
  recapText?: string | null;
  recapAt?: string | null;
  /** The row's two reply previews, clipped exactly as `GET /sessions` clips them. They are part of
   *  the summary because an already-open list learns a new reply from this event alone: without
   *  them a client that folds the summary in would leave the row previewing the previous turn.
   *  Null is a value here too — a preview cleared on the server has to clear on the row — and only
   *  an absent key means an older control plane. */
  lastAssistantText?: string | null;
  lastUserText?: string | null;
  /** Who sent `lastUserText` when it was another Orbit session (`SessionMessageFrom`): the row then
   *  names that session instead of saying "You". Null when the account owner sent it, and cleared
   *  with `lastUserText` — a value, so a client folding this summary into a row drops the sender it
   *  held; only an absent key, from an older control plane, means "unchanged". */
  lastUserFrom?: SessionMessageFrom | null;
  /** That `lastUserText` is Orbit's own message (`OrbitMessageFrom`), with the notification card to
   *  write its line from when it is one: the row then says `Orbit: …`. Null for any other sender, and
   *  cleared with `lastUserText` — a value, as `lastUserFrom` is; only an absent key, from an older
   *  control plane, means "unchanged". */
  lastUserFromOrbit?: OrbitMessageFrom | null;
  /** Who sent `lastUserText` when somebody outside Orbit did (`ExternalMessageFrom`, a Feishu group's member): the
   *  row then says "From Feishu · <name>". Null for anybody else and cleared with `lastUserText` — a value, as
   *  `lastUserFrom` is; only an absent key, from an older control plane, means "unchanged". */
  lastUserFromExternal?: ExternalMessageFrom | null;
  /** On a project's outgoing coordinator: its handoff (coordinator-handoff.ts) — WRITING, HANDING_OVER,
   *  FAILED with a reason, or COMPLETED naming its successor. Null when there is none (a cancelled one
   *  included) — a value, so a row learns a handoff cleared; only an absent key, from an older control
   *  plane, means "unchanged". */
  coordinatorHandoff?: SessionCoordinatorHandoff | null;
  /** On the successor: the previous coordinator, its note and the waits that moved here. Null on any
   *  other session; same convention. */
  coordinatorHandoffReceived?: SessionCoordinatorHandoffReceived | null;
}

/** `data` for `session.ended`. */
export interface ControlSessionEnded {
  /** @deprecated Raw runner status; retained as a wire-compatible alias of `runStatus`. */
  status: RunStatus;
  /** Raw runner/process status at the time the filing change was requested. */
  runStatus: RunStatus;
  /** @deprecated Combined lifecycle state; use `runState` + `lifecycleState`. */
  sessionState: SessionState;
  /** Execution state at the time of filing. */
  runState: SessionRunState;
  /** Canonical destination of this lifecycle event. */
  lifecycleState: SessionLifecycleState;
  /** @deprecated Compatibility representation; use `lifecycleState`. */
  filingState: SessionFilingState;
  endReason: SessionEndReason | null;
  /** The three-state field and the facts beside it (session-phase.ts, contracts/session-state.contract.json).
   *  Absent from an older control plane. */
  phase?: SessionPhase;
  released?: boolean;
  lastTurnOutcome?: SessionTurnOutcome | null;
  waitingOn?: SessionWaitingOn | null;
  holdReason?: SessionHoldReason | null;
  workFinished?: boolean;
  /** The failure the session's row carries (sessionFailureReason): its class, code, the provider's words and whether
   *  a retry is offered; null when it carries none. Absent from an older control plane. */
  failureReason?: SessionFailureReason | null;
  /** The Background mark's inputs (SessionBackgroundFields), the row as it stands now. Absent from an older
   *  control plane. */
  activity?: SessionActivity | null;
  runningBgCount?: number;
}

/** `data` for `session.error`. `recoverable=true` marks a mid-turn (non-fatal) error — e.g. a
 *  content filter — where the session may still sit AWAITING_INPUT; `false` usually accompanies
 *  a status→FAILED `session.updated` (clients must not notify twice — see the design doc §5.2). */
export interface ControlSessionError {
  message: string;
  recoverable: boolean;
}

/** `data` for `approval.requested` / `approval.resolved`. The count drives badges; approval
 *  detail still comes from the approvals REST endpoint. */
export interface ControlApproval {
  approvalId: string;
  questionWithCoordinator?: { count: number; since: string; dueAt: string } | null;
  pendingApprovals: number;
  /** Overwritten together with `pendingApprovals`; see `ControlSessionSummary.waitingKind`. */
  waitingKind?: SessionWaitingKind | null;
}

/** `data` for `background.task`. */
export interface ControlBackgroundTask {
  name: string;
  status: string;
  exitCode?: number;
  /** The launching call's id, which names the process across its reports. Absent when the runner sent
   *  none, and from an older control plane. */
  toolUseId?: string;
  /** A runner-hosted job's kind (`job`, `watch`, `service`, `subagent`); absent for an engine's own shell. */
  kind?: string;
}

/** `data` for `task.changed`.
 *
 * `taskIds` is the complete set of rows changed by a bounded operation. `resync` wins when true:
 * deletion and other changes whose effects cannot be represented by fetchable rows use it so an
 * incremental client never mistakes a representative id for the whole invalidation. `taskId` is
 * retained as a compatibility alias for the first id while older native clients are deployed. */
export interface ControlTaskChanged {
  taskId?: string;
  taskIds: string[];
  resync: boolean;
  /** The sessions that created the rows `taskIds` names (`task.creatorSessionId`), each once; a row created by no
   *  session adds none. Sent only with a bounded change (`resync: false`), and absent from an older server: a client
   *  scoping a session's "Tasks created here" read by it reads that row again on any change that does not carry it. */
  creatorSessionIds?: string[];
  /** The projects the rows `taskIds` names are in (`task.projectId`), each once; a row in no project adds none. Sent
   *  and absent exactly as `creatorSessionIds` is: a client scoping a project's reads by it reads them again on any
   *  change that does not carry it. */
  rowProjectIds?: string[];
}

/** `data` for `agent.changed`. As with `task.changed`, the client refetches its agent list. Some
 * workspace updates also change task-row assignee/provider presentation; `false` lets a client
 * skip that second refresh. Optional for rolling compatibility: missing means the legacy,
 * conservative `true`. NOTE: this is the CHANGED agent, not the envelope's `agentId` (which is the
 * calling session's agent). */
export interface ControlAgentChanged {
  agentId: string;
  affectsTaskRows?: boolean;
}

/** `data` for the user-scoped events (`task.list.changed` / `tag.changed` / `folder.changed` /
 *  `provider.changed` / `project.criteria_decisions.changed` / `watch.changed` / `wiki.changed`). Same contract as the two
 *  above: refetch the matching read; the id is for future fine-grained updates and logging, except on
 *  the last three, where it names the project whose pending decisions to re-read, the watch to
 *  re-read, and the wiki space whose pages and review queue to re-read. */
export interface ControlResourceChanged {
  id: string;
}
