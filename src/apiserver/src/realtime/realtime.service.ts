import { sessionMachineCheckout } from '../common/session-workspace-machine';
import { multiMachineReads } from '../workspaces/workspace-machine';
import { questionsWithCoordinator } from '../sessions/run-question';
import { sessionQueuedReason } from '../sessions/queued-reason-sql';
import { KEEP_BACKGROUND_WORK_END_CONTENT } from '../sessions/running-work';
import { readMergeRecovery, type MergeRecoveryAction, type SessionPhaseFields } from '@orbit/shared';
import { pinnedMergeCommand } from '../sessions/pinned-merge';
import { moveMergeToLine } from '../sessions/queued-merge';
import { landingHoldsInUse } from '../projects/landing-hold-check';
import { derivedUuid } from '../projects/project-dispatch-identity';
import { readOneSessionPhaseFields } from '../sessions/session-phase';
import { readCreatedTasksActive, readOneSessionBackgroundFields } from '../sessions/task-work-carrier';
import { sandboxQueuedSessions } from '../managed-runners/sandbox-queue';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { EventEmitter } from 'events';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import {
  ArtifactCommand,
  CommitCommand,
  ControlEvent,
  ControlEventType,
  ControlSessionSummary,
  ControlTaskChanged,
  deriveSessionFilingState,
  deriveSessionLifecycleState,
  deriveSessionRunState,
  deriveSessionState,
  isLifecycleType,
  MergeCommand,
  NormalizedRunEvent,
  RunEventType,
  RunStatus,
  SCHEDULE_CARDS_CHANGED_MAX_SESSIONS,
  SessionEndReason,
  SessionFilingState,
  SessionLifecycleState,
  SessionRunState,
  SessionSourceRefusalDetail,
  SessionState,
  SourceRefusalCode,
  SourceState,
} from '@orbit/shared';
import { Observable, Subject, concatMap, defer, filter, finalize, map, merge, mergeMap } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { sessionEngine } from '../providers/session-engine';
import { PushService } from '../push/push.service';
import { enqueueRecap } from '../sessions/recap';
import { translationEventOf } from '../sessions/reply-translation';
import { deriveSessionCapabilities } from '../sessions/session-state';
import { readWorktreeArtifactRequest } from '../sessions/worktree-artifact';
import { heldFilter, isHeld, releasedFilter } from '../common/session-release';
import { LEGACY_STATUS_SELECT, legacySessionStatus, readLandingSettlements } from '../sessions/session-legacy-words';
import { TURN_STATE_SELECT, turnStateFilter } from '../sessions/session-turn-state';
import { isNoiseSystemEvent, NON_REPLAYABLE_EVENT_TYPES } from '../common/system-noise';
import { isSessionGenerating } from '../common/session-generating';
import { countLiveApprovals } from '../sessions/abandoned-approvals';
import { readOpenRequestPeers } from '../sessions/session-request';
import { lastUserFromExternalOf, lastUserFromOf, lastUserFromOrbitOf } from '../sessions/session-message';
import { readSessionCoordinatorHandoffs } from '../projects/coordinator-handoff';
import { readSessionProjectMembership } from '../sessions/session-project-membership';
import { readConfirmationsUnderReview } from '../tasks/owner-confirmation-read';
import { WORKTREE_OPERATION_STALE_MS } from '../common/session-inbox-fence';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { latestAcceptedCheckpoint } from '../projects/task-checkpoint.service';
import { ACCOUNT_MEMBER_CHANNEL, AccountMemberships } from '../auth/account-memberships';
import { idsIn } from '../auth/work-redaction';
import { workAmong, type WorkViewer } from '../auth/work-visibility';
import { WORK_VISIBILITY_CHANNEL, WorkVisibilityWatch } from '../auth/work-visibility-watch';
import { ControlPlaneLeader } from './control-plane-leader';
import { RUNNER_WAKE_CHANNEL } from './runner-wake';
import { OwnerRequestHints } from './owner-request-hints';
import { OpenListHints } from './open-list-hints';
import { RunnerHints, type LinkLiveEvent, type LinkTurnPrefix } from './runner-hints';
import {
  ownerItemsForRow,
  ownerRequestsForRow,
  taskMovesForRow,
  readOwnerDecisionsBySession,
  sessionWaitingKind,
  type OwnerDecisionsOnSession,
} from '../projects/owner-decision-signal';
import {
  approvalIdOf,
  backgroundPayloadOf,
  controlTypeFor,
  errorPayloadOf,
  eventAsSeen,
  isUserScopedType,
} from './control-events';
import { endUnclaimed, sessionsWorkedFor } from '../runners/added-runner';
import { APISERVER_PROCESS_QUIET_AFTER_MS, markRunnersChanged, RUNNER_BEATS } from '../runners/runner-presence';

const EVENT_CHANNEL = 'orbit_event';
/** For notifyWaiters. Named for what it first carried, turns for the inbox long polls that are gone. */
const WAITERS_CHANNEL = 'orbit_inbox';
/** For publishViewerRevoked: a viewer's access may have ended (docs/session-viewer-stream-design.md §5). */
const VIEWER_CHANNEL = 'orbit_viewer';
const MAX_NOTIFY_BYTES = 7000; // Postgres NOTIFY payload limit is 8000 bytes; stay under.
const CANCEL_MAX_AGE_MS = 60 * 60_000; // stop redelivering a cancel after an hour
/** How often a runner change that could not be marked is reported (markRunnerChanged): once a minute, never per mark. */
const UNMARKED_REPORT_MS = 60_000;

/**
 * Whose viewer streams a committed write may have ended (docs/session-viewer-stream-design.md §5): every stream of a
 * session (it went to the Trash or was deleted), one guest's streams of a session (removed, or left), or every stream
 * opened through a link (turned off, or changed). A stream it names rechecks its access and, if that is gone, ends.
 */
export type ViewerRevocation = { sessionId: string; guestId?: string } | { linkId: string };

/**
 * Cap on the mid-turn text one session holds for a client that connects while it is streaming (see
 * `turnPrefix`); text and thinking are capped separately. A long reply is a few thousand
 * characters, so this sits well above one turn's worth. Past it the prefix is abandoned rather than
 * clipped: half of it would render as a reply starting mid-word, which is the very defect the
 * backfill exists to remove, so the honest degradation is back to handing over nothing.
 */
const TURN_PREFIX_MAX_CHARS = 64_000;

/** Live events from the runner link held while a stream's turn prefix is asked of the runner (linkStream). */
const LINK_LIVE_HOLD_CAP = 500;

/**
 * Reading back events another replica stored (readBack): the waits before the second, third and fourth read, so at
 * most four reads, and how long after the notice arrived this replica gives up. A session's later events wait behind
 * the read-back here meanwhile, so these two bound how late they reach its streams.
 */
const READ_BACK_RETRY_WAITS_MS = [250, 1_000, 3_000];
const READ_BACK_GIVE_UP_MS = 10_000;

/** A read-back of what another replica stored, named in the log as `what` (`seq 3-14`, `approval <id>`), whose notice
 *  arrived at `heardAt`. */
interface ReadBack {
  what: string;
  heardAt: number;
  read: () => Promise<NormalizedRunEvent[]>;
}

/** The seqs `from` to `to`, as the log names a read-back of them. */
const seqRange = (from: number, to: number): string => (from === to ? `seq ${from}` : `seq ${from}-${to}`);

/** One event on the hub. A fresh object per `hub.next`, which every subscriber receives as is. */
type HubMessage = { runId: string; event: NormalizedRunEvent };

/** A run_event row as the hub carries it. */
function storedEvent(row: { seq: number; type: string; payload: unknown; turnId: string | null; createdAt: Date }): NormalizedRunEvent {
  return {
    seq: row.seq,
    type: row.type as RunEventType,
    payload: row.payload as Record<string, unknown>,
    turnId: row.turnId ?? undefined,
    ts: row.createdAt.toISOString(),
  };
}

/** `start()`'s answer, or a rejection once `ms` have passed without one (at once, with no time left). */
async function within<T>(ms: number, start: () => Promise<T>): Promise<T> {
  if (ms <= 0) throw new Error('no time left to read');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([start(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** An error in one line for the log: its code and the last line of its message (a Prisma error's message opens with the
 *  call and ends with the cause), at most 300 characters. A read's error is about the query, never the rows it read. */
function describeError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  const cause = message.split('\n').map((line) => line.trim()).filter(Boolean).pop() ?? '';
  const line = typeof code === 'string' ? `${code} ${cause}` : cause;
  return line.length > 300 ? `${line.slice(0, 300)}...` : line;
}

/**
 * How much of a reply preview rides in a summary. The list row clips its own two previews to the
 * same length in SQL (`SessionsService.PREVIEW_LEN`), and the summary is those same two fields on
 * the same row: a client folds it in verbatim, so the two have to agree on the text or a row's
 * preview would change length every time an update landed. Counted in code points, as `left()`
 * counts them, so a clip never splits a surrogate pair.
 */
const PREVIEW_LEN = 200;
const previewText = (text: string | null | undefined): string | null =>
  text == null || text.length <= PREVIEW_LEN ? (text ?? null) : [...text].slice(0, PREVIEW_LEN).join('');

/** One session's streamed-but-unpersisted text for the turn in flight. `null` is a kind that blew
 *  past TURN_PREFIX_MAX_CHARS and stays abandoned until the next boundary clears it. */
type HeldTurnPrefix = { text: string | null; thinking: string | null };

/**
 * Which held prefixes an event supersedes — the server-side twin of the web client's
 * `supersedesLiveDrafts` (src/web/src/lib/steerDelivery.ts) and the two cases beside it in
 * WorkspaceView. The two must agree: this decides what a client connecting mid-turn is handed, the
 * client decides what it keeps on screen, and any disagreement shows up as a half-sentence left
 * above the reply that already superseded it.
 */
function supersededPrefixes(event: { type: string; payload?: unknown }): 'both' | 'thinking' | null {
  const payload = (event.payload ?? {}) as { steer?: unknown; subtype?: unknown };
  switch (event.type) {
    case RunEventType.ASSISTANT:
    case RunEventType.TURN_END:
    case RunEventType.INTERRUPT:
    case RunEventType.ERROR:
      return 'both';
    // A steer is the one `user` event that is NOT a boundary: it is delivered into the running
    // turn, which goes on streaming into the same draft.
    case RunEventType.USER:
      return payload.steer === true ? null : 'both';
    // The durable thinking block ends its own draft only — text may still be streaming.
    case RunEventType.THINKING:
      return 'thinking';
    // A mid-turn crash skips turn_end and re-spawns with `resumed`; without this the partial text
    // outlives its turn. Not every `system` event: the engines' stderr arrives as one too.
    case RunEventType.SYSTEM:
      return payload.subtype === 'resumed' ? 'both' : null;
    default:
      return null;
  }
}

/** Normalize both the legacy `{id}` / `{taskId}` nudges and the incremental task-change payload.
 * Empty or malformed payloads fail closed to `resync`: a future incremental client must never turn
 * an event it cannot understand into "nothing changed". */
function taskChangedData(
  payload: Record<string, unknown>,
): ControlTaskChanged & Record<string, unknown> {
  // Only the array is an audited completeness claim. The old `{id}` / `{taskId}` payload named a
  // representative row while every client did a whole-list refetch; treating that representative
  // as a complete incremental invalidation silently leaves dependency/aggregate rows stale.
  const explicitlyBounded = Array.isArray(payload.taskIds);
  const taskIds = [
    ...new Set(
      (explicitlyBounded ? payload.taskIds as unknown[] : []).filter(
        (id): id is string => typeof id === 'string' && id.length > 0,
      ),
    ),
  ];
  const legacyTaskId = [payload.taskId, payload.id].find(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );
  const taskId = taskIds[0] ?? legacyTaskId;
  return {
    ...(taskId ? { taskId } : {}),
    taskIds,
    resync: payload.resync === true || !explicitlyBounded || taskIds.length === 0,
  };
}

/** `data` for `schedule_cards.changed`: the sessions, or a resync when there were too many to name. */
function scheduleCardsChangedData(payload: Record<string, unknown>): Record<string, unknown> {
  const cardSessionIds = Array.isArray(payload.cardSessionIds)
    ? payload.cardSessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  return { cardSessionIds, resync: payload.resync === true || cardSessionIds.length === 0 };
}

/** Reconstruct lifecycle fields for the legacy session.ended wire event. */
/** The session-phase fields without the row's end reason, for the one event that sends the end reason it settled with. */
function withoutEndReason(fields: SessionPhaseFields | null): Omit<SessionPhaseFields, 'endReason'> | null {
  if (!fields) return null;
  const { endReason: _fromRow, ...rest } = fields;
  return rest;
}

function endedSessionStates(
  status: RunStatus | string,
  endReason: SessionEndReason | string | null,
  explicitLifecycleState?: SessionLifecycleState,
): {
  sessionState: SessionState;
  runState: SessionRunState;
  lifecycleState: SessionLifecycleState;
  filingState: SessionFilingState;
} {
  const lifecycleState =
    explicitLifecycleState ??
    (endReason === SessionEndReason.COMPLETED
      ? SessionLifecycleState.COMPLETED
      : endReason === SessionEndReason.DELETED
        ? SessionLifecycleState.TRASH
        : SessionLifecycleState.OPEN);
  const input = {
    status,
    endReason,
    completedAt: lifecycleState === SessionLifecycleState.COMPLETED ? 'completed' : null,
    deletedAt: lifecycleState === SessionLifecycleState.TRASH ? 'deleted' : null,
  };
  return {
    sessionState: deriveSessionState(input),
    runState: deriveSessionRunState(input),
    lifecycleState,
    filingState: deriveSessionFilingState(input),
  };
}

/**
 * The notification publishBatch sends the other replicas of a batch of a session's events, from the replica named
 * `instanceId`, or null when nothing of the batch is stored and the session's row did not change: the stored events
 * whole when they fit (MAX_NOTIFY_BYTES), otherwise their seq range. A function of its arguments alone, so that a
 * call storing several sessions' batches in one transaction (RunnerApiController.ingestLinkEventCall) sends every
 * one's in one statement once it has committed, and the other replicas hear of every batch once
 * (docs/runner-link-design.md §6.7).
 *
 * `rowChanged` (`u`) says the batch changed what the session's list row shows in a way no event of it announces
 * (controlTypeFor): the receiving replica follows the batch with a session_updated (batchRowUpdate).
 */
export function runEventBatchNotice(
  instanceId: string,
  runId: string,
  events: readonly NormalizedRunEvent[],
  rowChanged = false,
): { channel: string; payload: string } | null {
  const stored = events.filter((event) => !NON_REPLAYABLE_EVENT_TYPES.includes(event.type));
  if (stored.length === 0 && !rowChanged) return null;
  const u = rowChanged ? { u: 1 } : {};
  const whole = JSON.stringify({ i: instanceId, r: runId, b: stored, ...u });
  if (Buffer.byteLength(whole, 'utf8') <= MAX_NOTIFY_BYTES) return { channel: EVENT_CHANNEL, payload: whole };
  const seqs = stored.map((event) => event.seq);
  const from = seqs.reduce((a, b) => Math.min(a, b));
  const to = seqs.reduce((a, b) => Math.max(a, b));
  return { channel: EVENT_CHANNEL, payload: JSON.stringify({ i: instanceId, r: runId, f: from, t: to, ...u }) };
}

/**
 * The seqs of a batch an earlier delivery already stored, sent again: the batch's answer never reached the gateway, so
 * it was forwarded again, and this ingest found those seqs stored (IngestOutcome.restated). Whether the delivery that
 * stored them lived to announce them is not known here: its process may have died between its commit and its notice
 * (RunnerApiController.ingestLinkEventCall). So they are announced again as a range every replica reads back from
 * run_event (relayStoredBatch), this one included; a stream that already had them drops them by seq.
 */
export interface RestatedSeqs {
  from: number;
  to: number;
}

/** The notification of a batch's restated seqs (RestatedSeqs): their range, read back by the other replicas. */
export function restatedBatchNotice(instanceId: string, runId: string, restated: RestatedSeqs): { channel: string; payload: string } {
  return { channel: EVENT_CHANNEL, payload: JSON.stringify({ i: instanceId, r: runId, f: restated.from, t: restated.to }) };
}

/**
 * The statements notifications are sent with, on their own, never inside a transaction that writes anything. A
 * transaction that sends a NOTIFY takes PostgreSQL's one notification-queue lock at its commit (PreCommit_Notify:
 * object, database 0, classid 1262, objid 0, AccessExclusiveLock) and holds it until the commit is done, so a writer's
 * NOTIFY holds it through that writer's WAL flush, and every writer that notifies commits one at a time. A transaction
 * that only notifies is given no transaction id, writes no commit record and flushes nothing (PostgreSQL 13 and later):
 * it holds the lock for as long as it takes to queue its notifications.
 */
const NOTIFY_ONE_SQL = 'SELECT pg_notify($1, $2)';
/** NOTIFY_ONE_SQL for several notifications, in order, as one statement. */
const NOTIFY_MANY_SQL = 'SELECT pg_notify(n.channel, n.payload) FROM unnest($1::text[], $2::text[]) AS n(channel, payload)';

/** The session_updated a batch whose ingest changed the session's row is followed by (runEventBatchNotice). */
function batchRowUpdate(): NormalizedRunEvent {
  return { seq: 0, type: RunEventType.SESSION_UPDATED, payload: {}, ts: new Date().toISOString() };
}

/**
 * The card an approval row raises, published at `ts` (RunnerApiController.createApproval). Built from the row both there
 * and on the other replicas, which read the row back when the card is too big for its notification (publish): its tool
 * input is whatever the asker sent. Seq 0, like every live-only event: a card is never stored in run_event.
 */
export function approvalRequestEvent(
  approval: {
    id: string; toolName: string; input: unknown; toolUseId: string | null; backgroundJobId: string | null; subagentRunId?: string | null; coordinatorFallback?: string | null;
    translation?: unknown;
  },
  ts: string,
): NormalizedRunEvent {
  return {
    seq: 0,
    type: RunEventType.APPROVAL_REQUEST,
    payload: {
      id: approval.id,
      toolName: approval.toolName,
      input: approval.input,
      toolUseId: approval.toolUseId ?? undefined,
      // The reader that outlives the turn, to a client that has to answer "is this still a
      // question" itself: a card raised by a runner-hosted job is live while that process is
      // up, whatever the conversation is doing, and a client that reads only the turn would
      // take the card down the moment the turn ended (`WorkspaceView`'s local predicate).
      backgroundJobId: approval.backgroundJobId ?? undefined,
      // The SubAgent that asked under this session: the card's grey "SubAgent · …" line, and the reader that
      // outlives the turn the way a job does.
      ...(approval.subagentRunId ? { subagentRunId: approval.subagentRunId } : {}),
      ...(approval.coordinatorFallback ? { coordinatorFallback: approval.coordinatorFallback } : {}),
      // Settings › Translation (ApprovalTranslation, reply-translation.ts): what the card shows, in the
      // owner's language. A card is published again with it once it is translated.
      ...(approval.translation ? { translation: approval.translation } : {}),
    },
    ts,
  };
}

/**
 * Owns a merge this runner process has claimed until the hold on its branch was looked at (drainMergeRequests). One left so,
 * by a server that stopped or by a heartbeat still looking, was never handed out: it is looked at again, not redelivered.
 */
const unlookedClaimOf = (leaseOwner: string): string => derivedUuid(`merge-claim-unlooked:${leaseOwner}`);

/**
 * Realtime fan-out. Within a process it uses an in-memory RxJS hub (events) and an
 * EventEmitter (inbox wakeups) — zero latency. Across replicas it bridges those over
 * Postgres LISTEN/NOTIFY: every publish/notifyInbox also NOTIFYs (tagged with this
 * instance id) — a runner's event batch once, and its live-only events not at all
 * (publishBatch) — and a dedicated listener connection re-emits notifications from OTHER
 * instances into the local hub/inbox. The own-instance tag means single-replica
 * behaviour is unchanged (a process ignores its own notifications; clients also dedup
 * by seq as a backstop). What is announced while that connection is down is lost, so
 * once it is back the sessions streamed here re-fetch (listenerBack).
 *
 * Cancellation is durable on TaskRun.cancelRequestedAt and drained from the DB on
 * heartbeat, so it also works across replicas and survives a restart.
 */
@Injectable()
export class RealtimeService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Realtime');
  private readonly instanceId = randomUUID();
  private readonly hub = new Subject<HubMessage>();
  /** Per hub message, what its control event says, read once for every stream (eventData). */
  private readonly eventDataReads = new WeakMap<HubMessage, Promise<Record<string, unknown> | null>>();
  /** Per hub message, an owner's `task.changed` as it is sent, its creator sessions read once (withCreatorSessions). */
  private readonly ownerTaskChangeReads = new WeakMap<HubMessage, Promise<Record<string, unknown>>>();
  /** `sessions.list_changed` for the streams that declared it (open-list-hints.ts). */
  private readonly listHints: OpenListHints;
  private readonly ownerRequestHints: OwnerRequestHints;
  /** This replica's own publications, never one the NOTIFY bridge carried in (see localPublications). */
  private readonly published = new Subject<{ runId: string; event: NormalizedRunEvent }>();
  private readonly waiters = new EventEmitter(); // event name = the key waitForNotice waits on
  /** publishViewerRevoked's signals, this replica's own and those the NOTIFY bridge carried in. */
  private readonly viewerRevocations$ = new Subject<ViewerRevocation>();
  /** sessionId → what reached this replica for the session behind its read-back in flight (readBackInOrder). */
  private readonly heldBehindReadBack = new Map<string, Array<{ event: NormalizedRunEvent } | ReadBack>>();
  /** Runner changes markRunnerChanged could not mark since the last report, and when that report was. */
  private unmarked = 0;
  private unmarkedReportedAt = 0;
  private listener?: Client;
  private connecting = false;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  /** When the listener was lost, by a connection error or a connect that failed; undefined while it listens. */
  private listenerLostAt?: number;
  /** sessionId → how many of this replica's streams of the session are open (streamForRun), for listenerBack. */
  private readonly openStreams = new Map<string, number>();
  /** sessionId → how many of those streams are the owner's own (GET /sessions/:id/events): whether the owner is
   *  viewing the session, for the held-message push (`heldMessageUnseen`). This replica's only. */
  private readonly ownerStreams = new Map<string, number>();
  /** sessionId → {ownerId, workspaceId}, for scoping the user-stream (GET /api/events) without a
   *  DB hit per event. Bounded LRU; the control subset is low-volume so it's near-100% hits. */
  private readonly ownerCache = new Map<string, { ownerId: string; workspaceId: string | null }>();
  private static readonly OWNER_CACHE_MAX = 10_000;
  /** sessionId → the current turn's streamed text (see `turnPrefix`). An entry exists only while a
   *  turn is streaming: whatever supersedes the drafts drops it again. Bounded like ownerCache
   *  because a runner killed mid-reply never sends the boundary that would. */
  private readonly turnPrefixes = new Map<string, HeldTurnPrefix>();
  private static readonly TURN_PREFIX_MAX_SESSIONS = 1_000;
  /** Hub key prefix for user-scoped events (see publishForUser). Session ids are UUIDs, so this
   *  namespace can never collide with one. */
  private static readonly USER_SCOPE = 'user:';
  /** The "every user" owner id inside that namespace (see publishForAllUsers). */
  private static readonly USER_SCOPE_ALL = '*';
  // Events that can lower an owner's "needs you" badge (an increment is already covered by the
  // approval-create alert push). On any of these, nudge PushService to reconcile and silently sync
  // the badge to the owner's other devices, incl. backgrounded iOS. See docs/cross-platform-badge-sync.md.
  private static readonly BADGE_EVENTS = new Set<string>([
    RunEventType.APPROVAL_RESOLVED,
    RunEventType.STATUS,
    RunEventType.SESSION_ENDED,
  ]);

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
    /** The runner link's hints, published beside the wakes below (runner-hints.ts); absent in the specs that build
     *  this service by hand. */
    @Optional() private readonly hints?: RunnerHints,
    /** This process's id among the apiservers (control-plane-leader.ts), for listenerBack; absent in the specs that
     *  build this service by hand, where it is the only apiserver there is. */
    @Optional() private readonly leader?: ControlPlaneLeader,
    /** Who is in which account, told here whose memberships changed; absent in the specs that build this service by hand. */
    @Optional() private readonly memberships?: AccountMemberships,
    /** What ends a stream of work its reader no longer sees, told here whose work changed; absent as `memberships` is. */
    @Optional() private readonly visibility?: WorkVisibilityWatch,
  ) {
    this.waiters.setMaxListeners(0);
    this.listHints = new OpenListHints(prisma);
    this.ownerRequestHints = new OwnerRequestHints(prisma);
  }

  async onModuleInit(): Promise<void> {
    await this.startListener();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    this.listHints.stop();
    this.ownerRequestHints.stop();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.listener?.removeAllListeners('error');
    this.listener?.end().catch(() => undefined);
  }

  // ── cross-replica listener ──────────────────────────────────────────────

  private async startListener(): Promise<void> {
    if (this.stopped || this.connecting || this.listener) return; // never run two listeners
    this.connecting = true;
    // pg can't parse Prisma's `?schema=` query param; strip it (LISTEN/NOTIFY
    // channels are database-global, not schema-scoped).
    const url = (process.env.DATABASE_URL ?? '').split('?')[0];
    const client = new Client({ connectionString: url });
    client.on('error', (e) => {
      this.log.error('listener connection error: ' + e.message);
      this.reconnect();
    });
    client.on('notification', (msg) => this.onNotify(msg.channel, msg.payload));
    try {
      await client.connect();
      await client.query(`LISTEN ${EVENT_CHANNEL}`);
      await client.query(`LISTEN ${WAITERS_CHANNEL}`);
      await client.query(`LISTEN ${RUNNER_WAKE_CHANNEL}`);
      await client.query(`LISTEN ${ACCOUNT_MEMBER_CHANNEL}`);
      await client.query(`LISTEN ${WORK_VISIBILITY_CHANNEL}`);
      await client.query(`LISTEN ${VIEWER_CHANNEL}`);
      this.listener = client;
      this.memberships?.listenerUp();
      this.visibility?.listenerUp();
      this.log.log(`LISTEN/NOTIFY active (instance ${this.instanceId.slice(0, 8)})`);
      const lostAt = this.listenerLostAt;
      this.listenerLostAt = undefined;
      if (lostAt !== undefined) void this.listenerBack(Date.now() - lostAt);
    } catch (e) {
      this.log.error('listener connect failed: ' + (e as Error).message);
      client.removeAllListeners('error');
      await client.end().catch(() => undefined);
      this.listenerLostAt ??= Date.now();
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private reconnect(): void {
    if (this.stopped) return;
    this.listenerLostAt ??= Date.now();
    this.memberships?.listenerDown();
    const old = this.listener;
    this.listener = undefined;
    if (old) {
      old.removeAllListeners('error'); // don't let the dead client re-trigger us
      old.end().catch(() => undefined);
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.startListener();
    }, 2000);
  }

  /**
   * The listener is back, `downMs` after it was lost. What the other apiservers announced meanwhile never reached this
   * one, and PostgreSQL kept none of it: among it the batches they stored of the sessions streamed here, which those
   * streams would go without until the client reloads. So when another apiserver ran meanwhile, every session with a
   * stream open here is handled as a read-back given up (readBack): its streams here are told to re-fetch, and its
   * owner's lists here to re-read its row (resyncHere). An apiserver ran when it wrote its row in `apiserver_process`
   * within the gap or the APISERVER_PROCESS_QUIET_AFTER_MS before it, as one that stored anything then did; one that
   * stopped in that time counts too, for one re-fetch too many. When that cannot be read, the streams re-fetch as well:
   * a re-fetch costs a tail page, a missed batch a hole nobody sees.
   *
   * Alone, an apiserver hands its streams its own events itself and ignores its own notices, so they missed nothing,
   * and nothing is sent, as before. One line is logged either way: how long, and how many sessions; never an event.
   *
   * The inbox and wake notices missed meanwhile need nothing here: the apiserver that asks hints the runner over NATS
   * itself (notifyInbox, notifyRunnerWake). A wake written
   * in a transaction (runner-wake.ts) is marked by every apiserver that hears it; one that none heard, every listener
   * down at its commit as on a database restart, reaches the runner with its next full reconcile, as a change count that
   * could not be moved does (markRunnerChanged).
   */
  private async listenerBack(downMs: number): Promise<void> {
    const back = `LISTEN/NOTIFY back after ${downMs} ms without it`;
    let others: number | undefined;
    let unread: unknown;
    try {
      others = await this.otherApiserversSeen(downMs + APISERVER_PROCESS_QUIET_AFTER_MS);
    } catch (error) {
      unread = error;
    }
    if (this.stopped) return;
    if (others === 0) {
      this.log.log(`${back}: no other apiserver ran meanwhile, so nothing was missed and no stream was told to re-fetch`);
      return;
    }
    const sessions = [...this.openStreams.keys()];
    for (const runId of sessions) this.resyncHere(runId);
    const told = `this apiserver's streams of ${sessions.length} session(s) were told to re-fetch`;
    if (others === undefined) {
      this.log.warn(`${back}: could not read whether another apiserver ran meanwhile (${describeError(unread)}), so ${told}`);
    } else {
      this.log.log(`${back}: ${others} other apiserver(s) ran meanwhile and what they announced did not reach this one, so ${told}`);
    }
  }

  /** How many other apiserver processes wrote their row in `apiserver_process` (runner-presence.ts) within the last
   *  `withinMs`, on the database's clock. None for a process built without a leader: it is the only one there is. */
  private async otherApiserversSeen(withinMs: number): Promise<number> {
    if (!this.leader) return 0;
    const [row] = await this.prisma.$queryRaw<Array<{ others: number }>>`
      SELECT count(*)::int AS "others" FROM "apiserver_process"
       WHERE "id" <> ${this.leader.processId}::uuid AND "seen_at" >= now() - (${withinMs} * interval '1 millisecond')`;
    return row?.others ?? 0;
  }

  private onNotify(channel: string, payload?: string): void {
    if (!payload) return;
    // From a trigger (migration 2357), so it names no apiserver and every one takes it.
    if (channel === ACCOUNT_MEMBER_CHANNEL) {
      this.memberships?.changed(payload);
      return;
    }
    // From a trigger too (migration 2362).
    if (channel === WORK_VISIBILITY_CHANNEL) {
      this.visibility?.changed(payload);
      return;
    }
    let m: {
      i?: string; r: string; c?: true; e?: NormalizedRunEvent; s?: number; b?: NormalizedRunEvent[]; f?: number; t?: number;
      a?: string; ts?: string; u?: 1; x?: number; v?: ViewerRevocation;
    };
    try {
      m = JSON.parse(payload);
    } catch {
      return;
    }
    // Our own write — already emitted locally. A committed-transaction wake is the exception: it
    // carries `c` because nothing emitted it locally, so this replica takes its own delivery too.
    if (m.i === this.instanceId && !(channel === RUNNER_WAKE_CHANNEL && m.c)) return;
    if (channel === WAITERS_CHANNEL) {
      this.waiters.emit(m.r);
      return;
    }
    if (channel === VIEWER_CHANNEL) {
      if (m.v) this.viewerRevocations$.next(m.v);
      return;
    }
    if (channel === RUNNER_WAKE_CHANNEL) {
      // A wake written inside a transaction (notifyRunnerWakeOnCommit) arrives here, at its commit, on every
      // replica, and none has marked or hinted it yet, so each one does: the spare marks move the runner's change
      // count once more, and the spare hints cost one extra heartbeat. Any other wake was marked and hinted by the
      // replica that emitted it.
      if (m.c) this.markRunnerChanged(m.r);
      return;
    }
    if (channel === EVENT_CHANNEL) {
      if (m.e) {
        this.toHub(m.r, m.e);
      } else if (Array.isArray(m.b)) {
        // A batch the ingest stored, whole (publishBatch).
        for (const event of m.b) this.toHub(m.r, event);
        if (m.u) this.toHub(m.r, batchRowUpdate());
      } else if (typeof m.f === 'number' && typeof m.t === 'number') {
        // A batch too big to ride along: read back what the ingest stored of it. The row update waits behind the
        // read-back (toHub), so it still follows the batch.
        this.relayStoredBatch(m.r, m.f, m.t);
        if (m.u) this.toHub(m.r, batchRowUpdate());
      } else if (typeof m.s === 'number') {
        // Oversized event was sent as a signal — fetch it from the durable log.
        const seq = m.s;
        this.readBackInOrder(m.r, seqRange(seq, seq), async () => {
          const row = await this.prisma.runEvent.findUnique({ where: { sessionId_seq: { sessionId: m.r, seq } } });
          return row ? [storedEvent(row)] : [];
        });
      } else if (typeof m.a === 'string') {
        // An approval card too big to ride along: built again from the row it was raised from, at its own `ts`.
        const approvalId = m.a;
        const ts = m.ts;
        this.readBackInOrder(m.r, `approval ${approvalId}`, async () => {
          const row = await this.prisma.approval.findFirst({
            where: { id: approvalId, sessionId: m.r },
            select: {
              id: true, toolName: true, input: true, toolUseId: true, backgroundJobId: true, subagentRunId: true, createdAt: true, coordinatorFallback: true,
              translation: true,
            },
          });
          return row ? [approvalRequestEvent(row, ts ?? row.createdAt.toISOString())] : [];
        });
      } else if (typeof m.x === 'number') {
        // A reply's translation too big to ride along: built again from the payload of the event it translates.
        const seq = m.x;
        this.readBackInOrder(m.r, `translation of ${seq}`, async () => {
          const row = await this.prisma.runEvent.findUnique({
            where: { sessionId_seq: { sessionId: m.r, seq } },
            select: { seq: true, payload: true, turnId: true },
          });
          const event = row ? translationEventOf(row) : null;
          return event ? [event] : [];
        });
      }
    }
  }

  /**
   * Another replica's batch, from the rows the ingest stored, in seq order (publishBatch's range): what that replica
   * published of it and nothing else, so neither a noise ping nor a live-only row (a tombstone, a legacy delta).
   */
  private relayStoredBatch(runId: string, from: number, to: number): void {
    this.readBackInOrder(runId, seqRange(from, to), async () => {
      const rows = await this.prisma.runEvent.findMany({
        where: { sessionId: runId, seq: { gte: from, lte: to }, type: { notIn: [...NON_REPLAYABLE_EVENT_TYPES] } },
        orderBy: { seq: 'asc' },
        select: { seq: true, type: true, payload: true, turnId: true, createdAt: true },
      });
      return rows.map(storedEvent).filter((event) => !isNoiseSystemEvent(event));
    });
  }

  /** One event to this replica's hub, or, while a read-back of its session is in flight here, behind that read-back. */
  private toHub(runId: string, event: NormalizedRunEvent): void {
    const held = this.heldBehindReadBack.get(runId);
    if (held) held.push({ event });
    else this.hub.next({ runId, event });
  }

  /**
   * Events another replica stored, read back into this replica's hub in their place among the session's events: what
   * arrives for the session while the read-back is in flight, from another replica or from this one, waits behind it
   * (toHub), and so does a second read-back. With one replica nothing is ever read back, so nothing ever waits.
   */
  private readBackInOrder(runId: string, what: string, read: () => Promise<NormalizedRunEvent[]>): void {
    const readBack: ReadBack = { what, heardAt: Date.now(), read };
    const held = this.heldBehindReadBack.get(runId);
    if (held) {
      held.push(readBack);
      return;
    }
    this.heldBehindReadBack.set(runId, []);
    void this.readBack(runId, readBack).then((delivered) => this.releaseHeld(runId, delivered));
  }

  /**
   * Hand over what waited behind a read-back that is done, up to the next read-back, which starts then. Once one was
   * given up, the read-backs that waited behind it are not read: their events were stored before the session's streams
   * here were told to re-fetch, so the re-fetch brings them.
   */
  private releaseHeld(runId: string, delivered: boolean): void {
    const held = this.heldBehindReadBack.get(runId);
    if (!held) return;
    for (let next = held.shift(); next; next = held.shift()) {
      if ('event' in next) {
        this.hub.next({ runId, event: next.event });
      } else if (delivered) {
        void this.readBack(runId, next).then((ok) => this.releaseHeld(runId, ok));
        return;
      }
    }
    this.heldBehindReadBack.delete(runId);
  }

  /**
   * Read back events another replica stored, again after each of READ_BACK_RETRY_WAITS_MS while the read fails, until
   * READ_BACK_GIVE_UP_MS after the notice arrived. Each failure is logged with the session, the seqs (or the approval)
   * and the error, never the events. Read: the events go to the hub, true. Given up: this replica's streams of the
   * session are told to re-fetch (`resync`), and its owner's lists here to re-read its row (a session_updated of this
   * replica's alone), false.
   */
  private async readBack(runId: string, readBack: ReadBack): Promise<boolean> {
    const { what, heardAt } = readBack;
    const reads = READ_BACK_RETRY_WAITS_MS.length + 1;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const events = await within(heardAt + READ_BACK_GIVE_UP_MS - Date.now(), readBack.read);
        for (const event of events) this.hub.next({ runId, event });
        if (attempt > 1) this.log.log(`session ${runId}: read back ${what}, stored by another apiserver, on attempt ${attempt} of ${reads}`);
        return true;
      } catch (error) {
        const wait = READ_BACK_RETRY_WAITS_MS[attempt - 1];
        if (wait === undefined || Date.now() + wait >= heardAt + READ_BACK_GIVE_UP_MS || this.stopped) {
          this.log.error(
            `session ${runId}: gave up reading back ${what}, stored by another apiserver, after ${attempt} attempt(s) in ${Date.now() - heardAt} ms (${describeError(error)}); told this apiserver's streams of the session to re-fetch`,
          );
          this.resyncHere(runId);
          return false;
        }
        this.log.warn(
          `session ${runId}: could not read back ${what}, stored by another apiserver (attempt ${attempt} of ${reads}: ${describeError(error)}); trying again in ${wait} ms`,
        );
        await new Promise<void>((resolve) => setTimeout(resolve, wait).unref?.());
      }
    }
  }

  /**
   * This replica's streams of the session are told to re-fetch (`resync`, seq 0: never stored, never announced over
   * NOTIFY), and its owner's lists here to re-read the session's row (a session_updated of this replica's alone).
   */
  private resyncHere(runId: string): void {
    const ts = new Date().toISOString();
    this.hub.next({ runId, event: { seq: 0, type: RunEventType.RESYNC, payload: {}, ts } });
    this.hub.next({ runId, event: { seq: 0, type: RunEventType.SESSION_UPDATED, payload: {}, ts } });
  }

  private notifyRaw(channel: string, payload: string): void {
    this.sendNotices([{ channel, payload }]).catch((e) => this.log.warn('pg_notify failed: ' + (e as Error).message));
  }

  /**
   * Send these notifications, in order, in one statement of their own (NOTIFY_ONE_SQL), and resolve once it has
   * committed: once every listener has been told. Rejects when the statement fails, and then nobody was told.
   * For a writer whose rows have committed and whose answer waits for its notifications
   * (RunnerApiController.ingestLinkEventCall, publishBatch).
   */
  async sendNotices(notices: ReadonlyArray<{ channel: string; payload: string }>): Promise<void> {
    if (notices.length === 0) return;
    // executeRaw (not queryRaw): pg_notify returns void, which Prisma's queryRaw
    // can't deserialize ("Failed to deserialize column of type 'void'"). executeRaw
    // runs the statement — firing the NOTIFY — and returns an affected-row count
    // instead of reading result columns.
    if (notices.length === 1) {
      await this.prisma.$executeRawUnsafe(NOTIFY_ONE_SQL, notices[0].channel, notices[0].payload);
      return;
    }
    await this.prisma.$executeRawUnsafe(NOTIFY_MANY_SQL, notices.map((n) => n.channel), notices.map((n) => n.payload));
  }

  // ── inbox (interactive turn delivery) ───────────────────────────────────

  /** Hint the runner a session is assigned to, over the runner link, that a turn was enqueued for it. */
  notifyInbox(runId: string): void {
    this.hints?.inbox(runId);
  }

  /** Wake whatever is parked in waitForNotice(key) on any replica: a worktree file request waiting for its runner's
   *  answer (worktreeFileAnswerKey). */
  notifyWaiters(key: string): void {
    this.waiters.emit(key); // same replica
    this.notifyRaw(WAITERS_CHANNEL, JSON.stringify({ i: this.instanceId, r: key })); // others
  }

  /**
   * A write that may end viewers' access has committed: tell every replica's viewer streams it names
   * (ViewerStreamService), this one's at once and the others' over NOTIFY. Best effort: a signal that is lost is
   * caught by the streams' own recheck at their next ping.
   */
  publishViewerRevoked(revocation: ViewerRevocation): void {
    this.viewerRevocations$.next(revocation);
    this.notifyRaw(VIEWER_CHANNEL, JSON.stringify({ i: this.instanceId, r: 'viewer', v: revocation }));
  }

  /** Every publishViewerRevoked, from this replica and the others. */
  viewerRevocations(): Observable<ViewerRevocation> {
    return this.viewerRevocations$.asObservable();
  }

  /** Park until notifyWaiters(key) on any replica, or the timeout elapses. */
  waitForNotice(key: string, timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.waiters.off(key, done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.waiters.once(key, done);
    });
  }

  // ── runner wake (heartbeat-delivered work) ─────────────────────────────

  /**
   * Have this runner heartbeat now instead of at its next 30s tick: something its heartbeat carries
   * — a sign-in to start, a pasted code — is waiting, and the person who asked is watching a
   * spinner. The wake marks the runner changed and hints it (markRunnerChanged), which has the runner
   * send its heartbeat at once.
   *
   * Only a nudge: the work itself stays in the row and is delivered by the heartbeat, so a wake that
   * is lost costs the old half-minute and nothing else.
   */
  notifyRunnerWake(runnerId: string): void {
    this.markRunnerChanged(runnerId);
  }

  /**
   * Something a heartbeat delivers to these runners changed, and the change has committed: a command queued for
   * one, a cancellation, its settings, its workspaces' directories. A heartbeat over the runner link answers from
   * the runner's presence row unless that row says something changed (runner-api/link-heartbeat.ts), so this moves
   * the row's change count (migration 0447) and only then hints each runner (runner-hints.ts): a hint that overtook
   * the count would bring a beat that still found nothing to reconcile. The beat the hint brings reconciles in full
   * and delivers the change, under its own contract, as an HTTPS beat would.
   *
   * Best effort, like the hint, and never awaited. A count that cannot be moved costs the change its prompt delivery:
   * the runner's next full reconcile, at most five minutes away, delivers it. Those are counted and reported once a
   * minute. A control plane without the runner link writes nothing.
   */
  markRunnerChanged(runnerIds: string | readonly string[]): void {
    if (!this.hints?.linkConfigured) return;
    const ids = [...new Set(typeof runnerIds === 'string' ? [runnerIds] : runnerIds)];
    if (ids.length === 0) return;
    void markRunnersChanged(this.prisma, ids).then(
      () => {
        for (const id of ids) this.hints?.commands(id);
      },
      (error) => this.reportUnmarked(ids.length, error),
    );
  }

  /**
   * markRunnerChanged for the runner a session is assigned to, read now: for a writer that queues something a
   * heartbeat delivers for a session (an artifact request) and does not hold its runner. Reads nothing without the
   * runner link.
   */
  markSessionRunnerChanged(sessionId: string): void {
    if (!this.hints?.linkConfigured) return;
    void this.prisma.session
      .findUnique({ where: { id: sessionId }, select: { assignedRunnerId: true } })
      .then(
        (row) => {
          if (row?.assignedRunnerId) this.markRunnerChanged(row.assignedRunnerId);
        },
        (error) => this.reportUnmarked(1, error),
      );
  }

  private reportUnmarked(count: number, error: unknown): void {
    this.unmarked += count;
    const now = Date.now();
    if (now - this.unmarkedReportedAt < UNMARKED_REPORT_MS) return;
    this.unmarkedReportedAt = now;
    this.log.warn(
      `${this.unmarked} runner change(s) were not marked in runner_presence; those runners learn of them at their next full reconcile, at most five minutes away (${(error as { code?: string })?.code ?? (error as Error)?.message ?? error})`,
    );
    this.unmarked = 0;
  }

  // ── run events (SSE) ────────────────────────────────────────────────────

  /**
   * One event to this replica's streams, and over NOTIFY to the other replicas' (onNotify). An event too big for its
   * notification (MAX_NOTIFY_BYTES) is announced by where the other replicas read it back from: an approval card by its
   * approval row, any other event by its run_event row.
   *
   * The events published here that run_event never holds (seq 0, and a settlement's STATUS at Number.MAX_SAFE_INTEGER)
   * could not be read back by their seq. The approval card is the one whose size has no bound, its tool input being
   * whatever the asker sent; every other one fits at its largest (realtime-notify-bounds.spec.ts):
   *   - session_created, session_updated, queued_turns_changed: an empty payload;
   *   - session_ended (publishSessionLifecycleChanged): seven enum values;
   *   - task_changed: at most TASK_CHANGED_MAX_ROWS (100) task ids, a wider change being a resync (tasks.service.ts);
   *   - agent_changed: a workspace id and a flag; publishForUser's and publishForAllUsers' other events: one id;
   *   - approval_resolved (SessionsService.decideApproval, and a card collected as ABANDONED): an id and a word;
   *   - a settlement's STATUS: a status, `final`, a retry time and, from the reaper, its reason, a short fixed phrase.
   */
  publish(runId: string, event: NormalizedRunEvent): void {
    // Read before this replica's streams are handed the card: a stream's public-id pass (addTwins) rewrites the ids of
    // what it sends in place, and the other replicas look the approval row up by the id it is stored under.
    const approvalId = event.type === RunEventType.APPROVAL_REQUEST ? approvalIdOf(event.payload) : null;
    const translationOf = event.type === RunEventType.TRANSLATION ? (event.payload as { of?: unknown }).of : undefined;
    this.publishHere(runId, event);
    const payload = JSON.stringify({ i: this.instanceId, r: runId, e: event });
    // NOTE: NOTIFY's limit is 8000 BYTES — measure UTF-8 bytes, not string length
    // (a multibyte CJK/emoji event can be < 7000 chars but > 8000 bytes).
    if (Buffer.byteLength(payload, 'utf8') <= MAX_NOTIFY_BYTES) {
      this.notifyRaw(EVENT_CHANNEL, payload);
    } else if (approvalId !== null) {
      // A card is never stored: the other replicas build it again from its approval row (approvalRequestEvent), at
      // the `ts` it was published at here.
      this.notifyRaw(EVENT_CHANNEL, JSON.stringify({ i: this.instanceId, r: runId, a: approvalId, ts: event.ts }));
    } else if (typeof translationOf === 'number') {
      // A reply's translation is never an event of its own: the other replicas read it back from the payload of
      // the event it translates (reply-translation.ts), where it was written before this was published.
      this.notifyRaw(EVENT_CHANNEL, JSON.stringify({ i: this.instanceId, r: runId, x: translationOf }));
    } else {
      // Too big for a NOTIFY payload — signal by seq; other replicas fetch the
      // (already-persisted) RunEvent row.
      this.notifyRaw(EVENT_CHANNEL, JSON.stringify({ i: this.instanceId, r: runId, s: event.seq }));
    }
    // A person's decision on a card, published once its write has committed (SessionsService.decideApproval): the
    // card's reader may be waiting for it, so over the runner link the runner the session is assigned to is hinted
    // (runner-hints.ts). Here and not in publishHere: this single-event path is the one the decision takes, on the
    // replica that made it. An event the NOTIFY bridge carries in from another replica never passes through it, and
    // neither does an ingest batch (publishBatch). A card collected as ABANDONED carries no behavior: it is no
    // decision, and nothing is left waiting for it.
    if (event.type === RunEventType.APPROVAL_RESOLVED) {
      const resolved = event.payload as { id?: unknown; behavior?: unknown };
      if (typeof resolved.id === 'string' && (resolved.behavior === 'allow' || resolved.behavior === 'deny')) {
        this.hints?.approval(runId, resolved.id);
      }
    }
  }

  /**
   * A batch of a session's events as the ingest took them (RunnerApiController.ingestEvents). Each one reaches this
   * replica's streams as `publish` hands it over. The other replicas hear of the batch ONCE, not once per event
   * (docs/runner-link-design.md §6.7), and only of what was stored:
   *
   *   - live-only events (NON_REPLAYABLE_EVENT_TYPES: reply and thinking deltas, tool output snapshots, background
   *     output) are not announced at all. A runner on the link sends them on its live stream, which reaches every
   *     replica a client watches from over NATS (`ses.<id>.live`, runner-hints.ts). One on HTTPS reaches the streams
   *     of the replica it posts to, which with one replica is every stream there is.
   *   - the stored events ride the notification whole when it fits (MAX_NOTIFY_BYTES), and otherwise as the seq range
   *     the other replicas read back from run_event, where the ingest has already stored them.
   *
   * Seqs of the batch an earlier delivery stored (`restated`, RestatedSeqs) go first, read back here and announced
   * as their range. Resolves once the other replicas have been told (sendNotices), and rejects when they could not
   * be: the batch's answer then fails, and the batch sent again is announced again, as restated.
   */
  async publishBatch(runId: string, events: readonly NormalizedRunEvent[], rowChanged = false, restated?: RestatedSeqs | null): Promise<void> {
    this.publishBatchHere(runId, events, rowChanged, restated);
    await this.sendNotices(this.batchNotices(runId, events, rowChanged, restated));
  }

  /** What publishBatch tells the other replicas of a batch, in order: its restated seqs, then the batch. */
  batchNotices(
    runId: string,
    events: readonly NormalizedRunEvent[],
    rowChanged = false,
    restated?: RestatedSeqs | null,
  ): Array<{ channel: string; payload: string }> {
    const notice = runEventBatchNotice(this.instanceId, runId, events, rowChanged);
    return [...(restated ? [restatedBatchNotice(this.instanceId, runId, restated)] : []), ...(notice ? [notice] : [])];
  }

  /**
   * publishBatch without its notification: the batch to this replica's streams alone. For a batch whose notification
   * was sent on its own (batchNotices), once the transaction that stored it has committed. Its restated seqs are
   * read back first, and the batch's events wait behind that read-back (toHub).
   */
  publishBatchHere(runId: string, events: readonly NormalizedRunEvent[], rowChanged = false, restated?: RestatedSeqs | null): void {
    if (restated) this.relayStoredBatch(runId, restated.from, restated.to);
    for (const event of events) this.publishHere(runId, event);
    if (rowChanged) this.publishHere(runId, batchRowUpdate());
  }

  /** This replica's name in the notifications it sends, by which it knows its own when they come back (onNotify). */
  get instance(): string {
    return this.instanceId;
  }

  /** One event to this replica's own streams and consumers; `publish` and `publishBatch` add the other replicas. */
  private publishHere(runId: string, event: NormalizedRunEvent): void {
    this.retainTurnPrefix(runId, event); // before the hub, so no subscriber can read it stale
    this.toHub(runId, event); // same replica
    this.published.next({ runId, event });
    // Locally-originated only — NOTIFY-bridged events from other replicas arrive via onNotify →
    // hub, not here — so the owner's badge is reconciled and synced exactly once, on the origin.
    if (RealtimeService.BADGE_EVENTS.has(event.type)) {
      void this.resolveOwner(runId)
        .then((meta) => meta && this.push.scheduleBadgeSync(meta.ownerId))
        .catch(() => undefined);
    }
    // `final` marks the STATUS that a finalization actually applied — /turn-complete's failure,
    // the runner's /finalize, and the reaper's forceFinalize each publish exactly one, and only
    // when their own conditional write won. That makes it the one signal per settlement, so the
    // owner's phone is told once. PushService decides whether this particular ending is worth an
    // interruption; a session id is all it needs. Locally-originated only, like the badge sync.
    //
    // `retryAt` on that same payload takes it back: the turn is over (which is what `final`
    // tells the clients) but the server has already armed a re-send of the same message, so
    // nothing has settled yet and announcing it would report a failure the user never had.
    // The announcement moves to whoever ends the wait — AutoRetryService.disarm when the
    // retries are spent, or the next finalization if the retry runs and fails on its own.
    const status = event.payload as { final?: boolean; retryAt?: string | null };
    if (event.type === RunEventType.STATUS && status.final && !status.retryAt) {
      void this.push.notifySessionSettled(runId);
      // The same settlement, one line later, asks for the session's last recap (sessions/recap.ts):
      // this branch is the one event per finalization — /turn-complete's failure, the runner's
      // /finalize, the reaper's forceFinalize, a spent retry — so hooking here covers every way a
      // session ends rather than the doors that happen to end it. `finalize` is what a settle that
      // arrives inside the two-minute window needs: the pass ignores the window, and the write is
      // what the session list draws next. Fire and forget, like the push above it: the pass is
      // queued and this call returns, and nothing the pass can meet may fail a settlement.
      void enqueueRecap({
        db: this.prisma,
        sessionId: runId,
        finalize: true,
        onWritten: () => this.publishSessionUpdated(runId),
      }).catch(() => undefined);
    }
  }

  streamForRun(runId: string, opts?: { owner?: boolean }): Observable<NormalizedRunEvent> {
    const hub$ = this.hub.asObservable().pipe(
      // Lifecycle signals (session_created/ended) are control-plane-internal: they ride the hub
      // for the NOTIFY bridge but must never leak into a per-session transcript stream.
      filter((m) => m.runId === runId && !isLifecycleType(m.event.type)),
      map((m) => m.event),
    );
    // Without the runner link the stream is the hub alone, exactly as before.
    const stream$ = this.hints?.enabled ? merge(hub$, this.linkStream(this.hints, runId)) : hub$;
    // Counted while it is open: a listener that comes back tells the sessions streamed here to re-fetch (listenerBack).
    // The owner's own streams are counted apart as well: that is the owner viewing the session (ownerIsViewing).
    const counts = opts?.owner ? [this.openStreams, this.ownerStreams] : [this.openStreams];
    return defer(() => {
      for (const count of counts) count.set(runId, (count.get(runId) ?? 0) + 1);
      return stream$.pipe(
        finalize(() => {
          for (const count of counts) {
            const left = (count.get(runId) ?? 1) - 1;
            if (left > 0) count.set(runId, left);
            else count.delete(runId);
          }
        }),
      );
    });
  }

  /**
   * Whether the owner is viewing the session: a stream of it opened through the owner's door (GET
   * /sessions/:id/events) is open on THIS replica. No push decided "is the owner looking" before the held-message
   * push, so this is the session's live-stream subscription presence; a stream held open on another replica is
   * not seen here.
   */
  ownerIsViewing(sessionId: string): boolean {
    return (this.ownerStreams.get(sessionId) ?? 0) > 0;
  }

  /**
   * A held message's translation failed 60 s ago (SessionsService.scheduleHeldMessagePush): unless the owner is
   * viewing the session, PushService tells them it wasn't sent, if it is still held and failed by then.
   */
  heldMessageUnseen(sessionId: string, turnId: string): Promise<void> {
    if (this.ownerIsViewing(sessionId)) return Promise.resolve();
    return this.push.notifyHeldMessage(sessionId, turnId);
  }

  /**
   * A session's `session_updated` signals — a rename, a row change — which streamForRun keeps out of the transcript
   * stream (isLifecycleType). The viewer streams re-read their head on them (sessions/viewer-stream.service.ts); the
   * hub alone carries them, from this replica and over NOTIFY from the others.
   */
  sessionUpdatesForRun(runId: string): Observable<NormalizedRunEvent> {
    return this.hub.asObservable().pipe(
      filter((m) => m.runId === runId && m.event.type === RunEventType.SESSION_UPDATED),
      map((m) => m.event),
    );
  }

  /**
   * The half of a session's stream the runner link carries (docs/runner-link-design.md §5.9; runner-hints.ts): while
   * it is open, this stream counts as one of the session's watchers, so the runner sends its live stream; it starts
   * with what the runner's current turn has streamed so far, asked of the runner, and goes on with the live events
   * after it. Events that arrive while the runner is asked are held, and those the prefix already folds in are left
   * out, so a delta reaches the client once. A runner that works over HTTPS answers nothing here, and its stream is
   * the hub's, its prefix this replica's own (`turnPrefix`).
   */
  private linkStream(hints: RunnerHints, runId: string): Observable<NormalizedRunEvent> {
    return new Observable<NormalizedRunEvent>((subscriber) => {
      const release = hints.watch(runId);
      let prefix: LinkTurnPrefix | null | undefined; // undefined while the runner is asked
      let held: LinkLiveEvent[] = [];
      // Only the prefix's own turn is cut at its live_seq: another turn's events are all new.
      const fresh = (e: LinkLiveEvent): boolean =>
        !prefix || e.event.turnId !== prefix.turnId || e.liveSeq > prefix.throughLiveSeq;
      const stop = hints.liveEvents(runId, (e) => {
        if (prefix === undefined) {
          if (held.length < LINK_LIVE_HOLD_CAP) held.push(e);
          return;
        }
        if (fresh(e)) subscriber.next(e.event);
      });
      let closed = false;
      void hints.turnPrefix(runId).then((answer) => {
        if (closed) return;
        prefix = answer;
        if (answer?.turnId) {
          const ts = new Date().toISOString();
          // Thinking first, as the replay hands a held prefix over (sessions.controller.ts prefixEvents).
          if (answer.thinking) {
            subscriber.next({ seq: 0, type: RunEventType.THINKING_DELTA, payload: { text: answer.thinking }, turnId: answer.turnId, ts });
          }
          if (answer.text) {
            subscriber.next({ seq: 0, type: RunEventType.TEXT_DELTA, payload: { text: answer.text }, turnId: answer.turnId, ts });
          }
        }
        for (const e of held) if (fresh(e)) subscriber.next(e.event);
        held = [];
      });
      return () => {
        closed = true;
        stop();
        release();
      };
    });
  }

  /** This instance's watcher counts of the sessions given, which the heartbeat route answers a link call with. */
  linkWatchersOf(sessionIds: Iterable<string>): { instance: string; sessions: Array<{ sessionId: string; watchers: number }> } | null {
    return this.hints?.enabled ? this.hints.watchersOf(sessionIds) : null;
  }

  /**
   * Every event THIS replica published, and nothing the NOTIFY bridge delivered from another one.
   *
   * For in-process consumers whose reaction is a database write. Every replica sees every event on
   * the hub, so reacting there issues the same write once per replica; reacting here issues it once,
   * where the event originated — the rule `publish` already applies to the badge sync. What a
   * consumer may not assume is that it sees every change: an event is published after its write, at
   * most once, and a crash in between loses it (docs/watch-contract.md §8).
   */
  localPublications(): Observable<{ runId: string; event: NormalizedRunEvent }> {
    return this.published.asObservable();
  }

  /**
   * What this session has streamed in the current turn but not persisted: the half-sentence a
   * client connecting right now would otherwise never see.
   *
   * `text_delta` / `thinking_delta` are broadcast-only — ingest drops them
   * (NON_REPLAYABLE_EVENT_TYPES) and the replay query filters them again — so until the turn's
   * authoritative `assistant` lands there is no other record of what has already gone out. The SSE
   * handler hands this over once, at the moment it takes over from the replay.
   *
   * Empty strings when there is nothing to hand over, including a turn that outgrew
   * TURN_PREFIX_MAX_CHARS.
   *
   * SINGLE REPLICA, deliberately: events from other replicas arrive over the NOTIFY bridge straight
   * into the hub (`onNotify`) and never pass through `publish`, so a replica accumulates only the
   * turns it is itself streaming. A client that lands on another one falls back to today's
   * behaviour — a reply that starts mid-sentence until the `assistant` event self-heals it.
   * Bridging the buffer across replicas is out of scope here.
   */
  turnPrefix(runId: string): { text: string; thinking: string } {
    const held = this.turnPrefixes.get(runId);
    return { text: held?.text ?? '', thinking: held?.thinking ?? '' };
  }

  /** Accumulate one event into that buffer: deltas extend it, a boundary clears what it supersedes,
   *  and the session ending releases it outright. */
  private retainTurnPrefix(runId: string, event: NormalizedRunEvent): void {
    if (event.type === RunEventType.SESSION_ENDED) {
      this.turnPrefixes.delete(runId); // nothing will ever join this turn again
      return;
    }
    const superseded = supersededPrefixes(event);
    if (superseded !== null) {
      const held = this.turnPrefixes.get(runId);
      if (!held) return;
      held.thinking = '';
      if (superseded === 'both') held.text = '';
      // Nothing left to hand anyone: drop the entry rather than keep an empty one per session.
      if (held.text === '' && held.thinking === '') this.turnPrefixes.delete(runId);
      return;
    }
    const kind =
      event.type === RunEventType.TEXT_DELTA
        ? 'text'
        : event.type === RunEventType.THINKING_DELTA
          ? 'thinking'
          : null;
    if (kind === null) return;
    const chunk = (event.payload as { text?: unknown } | null | undefined)?.text;
    if (typeof chunk !== 'string' || chunk === '') return;
    const held = this.turnPrefixes.get(runId) ?? this.openTurnPrefix(runId);
    const current = held[kind];
    if (current === null) return; // this turn already gave this kind up
    held[kind] = current.length + chunk.length > TURN_PREFIX_MAX_CHARS ? null : current + chunk;
  }

  private openTurnPrefix(runId: string): HeldTurnPrefix {
    if (this.turnPrefixes.size >= RealtimeService.TURN_PREFIX_MAX_SESSIONS) {
      const oldest = this.turnPrefixes.keys().next().value; // insertion order
      if (oldest !== undefined) this.turnPrefixes.delete(oldest);
    }
    const held: HeldTurnPrefix = { text: '', thinking: '' };
    this.turnPrefixes.set(runId, held);
    return held;
  }

  // ── synthesized lifecycle signals (control plane only) ──────────────────
  //
  // session.created / session.ended have no natural RunEvent — complete/restore/create don't emit
  // STATUS — so the state-changing call sites publish these synthetic signals through the same
  // hub (seq 0, never persisted; ingest owns durable seq assignment). streamForRun filters them
  // out above; streamForUser maps them to ControlEventType.SESSION_CREATED / SESSION_ENDED.

  /** A session entered the owner's Open list (created, restored, or resumed from Completed). */
  publishSessionCreated(sessionId: string): void {
    this.publish(sessionId, {
      seq: 0,
      type: RunEventType.SESSION_CREATED,
      ts: new Date().toISOString(),
      payload: {},
    });
  }

  /** A session left Open (moved to Completed or Trash). Terminal
   *  RUN statuses are NOT signalled here — they already flow as STATUS → session.updated.
   *  Ordinary graceful recycling stays in Open and does not use this signal; the task_done
   *  path is the exception because a successful task execution is filed in Completed. */
  publishSessionLifecycleChanged(
    sessionId: string,
    status: RunStatus | string,
    endReason: SessionEndReason | null,
    lifecycleState: SessionLifecycleState,
  ): void {
    const states = endedSessionStates(status, endReason, lifecycleState);
    this.publish(sessionId, {
      seq: 0,
      type: RunEventType.SESSION_ENDED,
      ts: new Date().toISOString(),
      payload: {
        status,
        runStatus: status,
        sessionState: states.sessionState,
        runState: states.runState,
        lifecycleState: states.lifecycleState,
        filingState: states.filingState,
        endReason,
      },
    });
  }

  /** A task (work item) the owner can see changed — created or updated, almost always via MCP.
   *  Published on the task's creator session so it rides the same hub + NOTIFY bridge and resolves
   *  to that owner; streamForUser maps it to ControlEventType.TASK_CHANGED. Best-effort like the
   *  session signals: a task with no owned creator session simply doesn't push (the client's
   *  interval poll still catches it). */
  publishTaskChanged(sessionId: string, taskId: string): void {
    this.publish(sessionId, {
      seq: 0,
      type: RunEventType.TASK_CHANGED,
      ts: new Date().toISOString(),
      // This compatibility helper predates complete affected-row sets. Its scalar id remains an
      // alias for old clients, but new incremental clients must reconcile rather than trust it.
      payload: taskChangedData({ taskId }),
    });
  }

  /** A workspace the owner can see was created or updated via MCP. Published on the calling
   *  (orchestrator) session — the only session context that path has — so it rides the same hub
   *  and resolves to that owner; streamForUser maps it to ControlEventType.AGENT_CHANGED. */
  publishWorkspaceChanged(
    sessionId: string,
    workspaceId: string,
    affectsTaskRows: boolean,
  ): void {
    this.publish(sessionId, {
      seq: 0,
      type: RunEventType.AGENT_CHANGED,
      ts: new Date().toISOString(),
      payload: { workspaceId, affectsTaskRows },
    });
  }

  /** A session's list-visible fields changed with no turn behind it — a rename, a tag edit. Rides
   *  the session.updated path, so the client refreshes the same list row it already upserts on a
   *  status change (no new client-side handling needed). */
  publishSessionUpdated(sessionId: string): void {
    this.publish(sessionId, {
      seq: 0,
      type: RunEventType.SESSION_UPDATED,
      ts: new Date().toISOString(),
      payload: {},
    });
  }

  /** What waits on the owner on these conversations changed with no turn behind it — an owner
   *  request filed, answered or withdrawn, a task move asked or answered. Each row re-reads its
   *  summary (`session.updated`, so `pendingApprovals`, `waitingKind`, `ownerRequests` and
   *  `taskMoves` arrive at once), and the owner's badge and Feishu cards are reconciled. */
  publishOwnerSignalChanged(ownerId: string, sessionIds: Iterable<string>): void {
    for (const sessionId of new Set(sessionIds)) this.publishSessionUpdated(sessionId);
    this.push.scheduleBadgeSync(ownerId);
  }

  /** Drop the cached owner + workspace of a session that moved to another workspace
   *  (SessionsService.move). The cached workspaceId is otherwise only evicted when the session
   *  ends, and it is what every later control event names as the envelope's `agentId`. The runner
   *  its inbox hints go to is forgotten with them: a move to another workspace can change it. */
  forgetSessionOwner(sessionId: string): void {
    this.ownerCache.delete(sessionId);
    this.hints?.forgetSession(sessionId);
  }

  /** A still-PENDING user turn was added or withdrawn. Queued turns have no durable transcript
   * event until the runner leases them, so focused clients need this live-only nudge to re-fetch
   * GET /sessions/:id/turns and keep a queue created on another device visible. */
  publishQueuedTurnsChanged(sessionId: string): void {
    this.publish(sessionId, {
      seq: 0,
      type: RunEventType.QUEUED_TURNS_CHANGED,
      ts: new Date().toISOString(),
      payload: {},
    });
  }

  /**
   * Publish an event that belongs to a USER rather than to one session — the owner's task lists,
   * session tags, and configured providers, none of which have a session to hang off.
   *
   * The hub is keyed by session id, so these ride a reserved `user:<ownerId>` key: it can never
   * collide with a real session id (a UUID), `streamForRun` therefore never matches it, and
   * `toControlEvent` recognizes the prefix and routes by owner without a DB lookup. Same NOTIFY
   * bridge, same coalescing on the client — only the scoping differs.
   */
  publishForUser(
    ownerId: string,
    type: RunEventType.TASK_CHANGED,
    change: string | ControlTaskChanged,
  ): void;
  publishForUser(ownerId: string, type: RunEventType, id: string): void;
  publishForUser(
    ownerId: string,
    type: RunEventType,
    idOrChange: string | ControlTaskChanged,
  ): void {
    const payload = type === RunEventType.TASK_CHANGED
      ? taskChangedData(
          typeof idOrChange === 'string' ? { id: idOrChange } : { ...idOrChange },
        )
      : { id: String(idOrChange) };
    this.publish(`${RealtimeService.USER_SCOPE}${ownerId}`, {
      seq: 0,
      type,
      ts: new Date().toISOString(),
      payload,
    });
  }

  /** A workspace's checkout reads differently on its runner's heartbeat (repoHealth: counts, branch, state). Keyed by
   *  the owner, since a heartbeat has no session; `repoHealth` tells a client only the workspace list moved, so it need
   *  not read its session lists again, and `affectsTaskRows: false` tells the Apple apps the same of their task rows. */
  publishWorkspaceRepoHealthChanged(ownerId: string, workspaceId: string): void {
    this.publish(`${RealtimeService.USER_SCOPE}${ownerId}`, {
      seq: 0,
      type: RunEventType.AGENT_CHANGED,
      ts: new Date().toISOString(),
      payload: { id: workspaceId, repoHealth: true, affectsTaskRows: false },
    });
  }

  /** A GitHub workspace's clone moved, or reported progress (docs/github-workspace-design.md §5.4). Keyed by the owner,
   *  like repoHealth; `clone` carries the state and git's percentage, which nothing stores — a client that missed
   *  one reads the state from the workspace and waits for the next percentage. */
  publishWorkspaceCloneChanged(ownerId: string, workspaceId: string, clone: { state: string; progress: number | null }): void {
    this.publish(`${RealtimeService.USER_SCOPE}${ownerId}`, {
      seq: 0,
      type: RunEventType.AGENT_CHANGED,
      ts: new Date().toISOString(),
      payload: { id: workspaceId, clone: { state: clone.state, progress: clone.progress }, affectsTaskRows: false },
    });
  }

  /**
   * One of the owner's watches changed — made, edited, paused, resumed or stopped; matched, expired
   * or ended unmatched; or one of its deliveries delivered or dead-lettered. User-scoped, because a
   * watch belongs to its owner and not to the session observing it (a NOTIFY_USER watch observes
   * from no session at all), and because the watch workers that publish most of these run on a
   * replica no client is attached to — the NOTIFY bridge is how it reaches the owner's tabs.
   *
   * THE PAYLOAD IS THE WATCH'S ID AND NOTHING ELSE. Not its state, not its targets' states, not the
   * snapshot and not the Match reason: the redaction rules (contract `deliveryGuards.redaction`,
   * `watches/watch-redaction.ts`) hold for every channel, and this one is neither authenticated per
   * event nor scoped to the session that may read a target. A client re-reads `GET /watches`, which
   * applies those rules, and learns what changed from the answer.
   *
   * An accelerant only (contract `factSource`, docs/watch-contract.md §8.1): every one of these may
   * be dropped — pg_notify failing, a replica restarting, a tab reconnecting — and nothing about a
   * watch is decided differently for it. What makes a watch correct is `nextEvaluateAt` plus the
   * leased reconciliation sweep on the server, and the watch list's own poll on the client.
   */
  publishWatchChanged(ownerId: string, watchId: string): void {
    this.publishForUser(ownerId, RunEventType.WATCH_CHANGED, watchId);
  }

  /**
   * One of the owner's wiki spaces changed — a changeset recorded something, the owner decided ops in
   * Review, or a space's settings or bindings moved. User-scoped, because a wiki belongs to the
   * account and not to the session that proposed into it: the owner's own writes in Review come from
   * no session at all, and the same space is read by every device.
   *
   * THE PAYLOAD IS THE SPACE'S ID AND NOTHING ELSE. Not an entry, a title, a status, an op or a
   * count: the event rides a channel that is neither authenticated per event nor scoped to the
   * session allowed to read a row (contract `realtime.redaction`). A client re-reads the wiki reads
   * it shows, and those reads decide what it may see.
   *
   * An accelerant only (contract `realtime.correctness`): every one of these may be dropped — a
   * replica restarting, a socket going quiet — and nothing about a wiki write is decided differently
   * for it. Pages re-read on focus and on reconnect; a lost announcement costs latency and nothing
   * else. Callers publish it AFTER their transaction commits, never inside it and never on a path
   * that recorded nothing: a replay of a request that already happened has nothing to announce.
   */
  publishWikiChanged(ownerId: string, spaceId: string): void {
    this.publishForUser(ownerId, RunEventType.WIKI_CHANGED, spaceId);
  }

  /**
   * An agent's directory sync into the owner's Drive started, reported progress or ended
   * (docs/drive-directory-sync-design.md S4). THE PAYLOAD IS THE SYNC'S ID AND NOTHING ELSE: the tray reads
   * `GET /drive/syncs`, and re-reads it on focus and reconnect. Published after the write commits, and only to the
   * streams that declared `hints=drive_syncs`.
   */
  publishDriveSync(ownerId: string, syncId: string): void {
    this.publish(`${RealtimeService.USER_SCOPE}${ownerId}`, {
      seq: 0,
      type: RunEventType.DRIVE_SYNC,
      ts: new Date().toISOString(),
      payload: { syncId },
    });
  }

  /**
   * The owner's drive changed (docs/drive-technical-design.md §5.4): a write committed rows to its change feed,
   * the highest of them `seq`. THE PAYLOAD IS THE SEQ AND NOTHING ELSE: no name, path or size. An accelerant only: the Files
   * page reads `GET /drive/changes` for what changed, and re-reads it on focus and reconnect. Published after the write
   * commits, and only to the streams that declared `hints=drive_changed`.
   */
  publishDriveChanged(ownerId: string, seq: number): void {
    this.publish(`${RealtimeService.USER_SCOPE}${ownerId}`, {
      seq: 0,
      type: RunEventType.DRIVE_CHANGED,
      ts: new Date().toISOString(),
      payload: { seq: String(seq) },
    });
  }

  /**
   * What these sessions' schedule cards (`GET /sessions/:id/schedule-cards`) read may have moved: a card one of them put
   * up, a change it recorded, or a schedule its cards and records name. User-scoped, keyed by the owner like the
   * libraries; the payload names the sessions and nothing else, at most SCHEDULE_CARDS_CHANGED_MAX_SESSIONS of them, a
   * wider change being a `resync`. Only a stream that declared `hints=schedule_cards` is sent it (streamForUser). An
   * accelerant: the cards keep their safety read, so a dropped one costs latency. Published after the write commits.
   */
  publishScheduleCardsChanged(ownerId: string, sessionIds: ReadonlyArray<string | null | undefined>): void {
    const ids = [...new Set(sessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];
    if (ids.length === 0) return;
    const resync = ids.length > SCHEDULE_CARDS_CHANGED_MAX_SESSIONS;
    this.publish(`${RealtimeService.USER_SCOPE}${ownerId}`, {
      seq: 0,
      type: RunEventType.SCHEDULE_CARDS_CHANGED,
      ts: new Date().toISOString(),
      payload: { cardSessionIds: resync ? [] : ids, resync },
    });
  }

  /** Same, but for a deployment-wide change every user sees — today only the shared (admin-owned)
   *  model providers. Reaches every connected stream; keep it to genuinely global, low-rate edits. */
  publishForAllUsers(type: RunEventType, id: string): void {
    this.publish(`${RealtimeService.USER_SCOPE}${RealtimeService.USER_SCOPE_ALL}`, {
      seq: 0,
      type,
      ts: new Date().toISOString(),
      payload: { id },
    });
  }

  // ── user-scoped control plane (SSE: GET /api/events) ────────────────────
  //
  // One per-user stream multiplexes lifecycle/status/approval/background events across ALL of
  // the user's sessions, so a client opens it once to drive its list, badges, and
  // notifications — replacing per-list polling. Derived from the same hub as streamForRun, but
  // filtered to the coarse control subset and scoped to the user's sessions. Transcript bodies
  // never enter (the sync controlTypeFor() filter drops them before owner resolution).
  // See docs/realtime-control-plane-stream.md.

  streamForUser(
    userId: string,
    options: {
      listChanged?: boolean;
      listScopes?: boolean;
      ownerRequests?: boolean;
      driveChanged?: boolean;
      driveSyncs?: boolean;
      scheduleCards?: boolean;
      /** Who the stream is for, asked for each event, when they do not see all of the account's work. */
      viewer?: () => Promise<WorkViewer>;
      /** The person the stream is for, when `userId` is a team they act in: their own `preferences.changed` and
       *  `feedback.updates_changed` are sent too, and nothing else of their personal account's (docs/team-design.md §8.2). */
      personId?: string;
    } = {},
  ): Observable<ControlEvent> {
    const { viewer, personId } = options;
    const ofPerson = (m: HubMessage) =>
      personId !== undefined
      && (m.event.type === RunEventType.PREFERENCES_CHANGED || m.event.type === RunEventType.FEEDBACK_UPDATES_CHANGED)
      && m.runId === `${RealtimeService.USER_SCOPE}${personId}`;
    const events$ = this.hub.asObservable().pipe(
      filter((m) => controlTypeFor(m.event.type) !== null),
      // `drive.changed` only for a stream that declared it (`?hints=drive_changed`), for the same reason.
      filter((m) => options.driveChanged === true || m.event.type !== RunEventType.DRIVE_CHANGED),
      // `drive.sync` only for a stream that declared it (`?hints=drive_syncs`): a running sync reports every 2 seconds.
      filter((m) => options.driveSyncs === true || m.event.type !== RunEventType.DRIVE_SYNC),
      // `schedule_cards.changed` only for a stream that declared it (`?hints=schedule_cards`), like the hints below.
      filter((m) => options.scheduleCards === true || m.event.type !== RunEventType.SCHEDULE_CARDS_CHANGED),
      mergeMap((m) => this.toControlEvent(ofPerson(m) ? personId! : userId, m)),
      filter((e): e is ControlEvent => e !== null),
    );
    const seen$ = viewer
      ? events$.pipe(concatMap((e) => this.asSeen(viewer, e)), filter((e): e is ControlEvent => e !== null))
      : events$;
    // `sessions.list_changed` only for a stream that declared it (`?hints=list_changed`): a shipped
    // client re-reads everything on an event type it does not know (open-list-hints.ts).
    // `owner_requests.changed` likewise, for a stream that declared `?hints=owner_requests`. Only a stream that
    // also declared `?hints=list_scopes` is told which workspaces moved (`scopes`); any other gets `{ version }`.
    const hinted = [
      ...(options.listChanged ? [this.listHints.watch(userId, { scoped: options.listScopes === true })] : []),
      ...(options.ownerRequests ? [this.ownerRequestHints.watch(userId)] : []),
    ];
    return hinted.length > 0 ? merge(seen$, ...hinted) : seen$;
  }

  /** `eventAsSeen` by who the stream is for now. One that cannot be asked about is not sent. */
  private async asSeen(viewer: () => Promise<WorkViewer>, event: ControlEvent): Promise<ControlEvent | null> {
    try {
      return eventAsSeen(event, await workAmong(this.prisma, await viewer(), [...idsIn(event.sessionId), ...idsIn(event.data)]));
    } catch (error) {
      this.log.warn(`${event.type} not sent, whose work it is about was not read: ${(error as Error).message}`);
      return null;
    }
  }

  /** Map a hub run event to a control event for `userId`, or null if it isn't this user's
   *  session or carries nothing the control plane forwards. */
  private async toControlEvent(userId: string, message: HubMessage): Promise<ControlEvent | null> {
    const { runId: sessionId, event: ev } = message;
    const type = controlTypeFor(ev.type);
    if (!type) return null;
    // User-scoped library events (publishForUser) are keyed `user:<ownerId>`, not by a session:
    // route them by that id and ship an empty sessionId — no owner lookup, nothing to summarize.
    // Most user-keyed events are libraries (tags/lists/providers), but task dependency edits
    // also have no reliable creator-session anchor: a workspace may edit a task the web created.
    // Task/workspace change nudges are therefore allowed too; session-derived event families remain
    // on the normal owner-resolution path below.
    const userKeyed = sessionId.startsWith(RealtimeService.USER_SCOPE);
    if (userKeyed) {
      // Only event families with a self-contained id payload may use the owner key. Session
      // lifecycle/approval events require DB-derived session context and must never bypass it.
      if (
        !isUserScopedType(type) &&
        type !== ControlEventType.TASK_CHANGED &&
        type !== ControlEventType.AGENT_CHANGED
      ) {
        return null;
      }
      const owner = sessionId.slice(RealtimeService.USER_SCOPE.length);
      if (owner !== userId && owner !== RealtimeService.USER_SCOPE_ALL) return null;
      const taskChange = type === ControlEventType.TASK_CHANGED ? this.ownerTaskChange(message, owner) : null;
      const data =
        taskChange
          ? taskChange instanceof Promise ? await taskChange : taskChange
          : type === ControlEventType.DRIVE_CHANGED
            ? { seq: String(ev.payload.seq ?? '') }
            : type === ControlEventType.DRIVE_SYNC
              ? { syncId: String(ev.payload.syncId ?? '') }
            : type === ControlEventType.SCHEDULE_CARDS_CHANGED
              ? scheduleCardsChangedData(ev.payload)
          : type === ControlEventType.AGENT_CHANGED
            ? {
                agentId: String(ev.payload.id ?? ''),
                ...(typeof ev.payload.affectsTaskRows === 'boolean'
                  ? { affectsTaskRows: ev.payload.affectsTaskRows }
                  : {}),
                ...(ev.payload.repoHealth === true ? { repoHealth: true } : {}),
                ...(cloneOf(ev.payload.clone) ? { clone: cloneOf(ev.payload.clone) } : {}),
              }
            : { id: String(ev.payload.id ?? '') };
      return {
        type,
        sessionId: '',
        agentId: null,
        ts: ev.ts ?? new Date().toISOString(),
        data,
      };
    }
    // Library events are meaningful only on the reserved owner/global key.
    if (isUserScopedType(type)) return null;
    const meta = await this.resolveOwner(sessionId);
    if (!meta || meta.ownerId !== userId) return null;

    // What the event says is the same for every stream of the account, so it is read once per event
    // — the summary alone is a dozen queries — and shared between them (see eventData).
    const shared = await this.eventData(message, type, meta.ownerId);
    if (!shared) return null;
    // Each stream gets its own copy: the response interceptors rewrite ids in place, per request.
    const data = structuredClone(shared);
    return { type, sessionId, agentId: meta.workspaceId, ts: ev.ts ?? new Date().toISOString(), data };
  }

  /**
   * What `toControlEvent` sends for a session's event, read once per hub message however many
   * streams of the account are open on this process: each stream's `toControlEvent` passes the same
   * message object, so the first one starts the read and the rest await it. Nothing in it depends on
   * the stream — ownership is checked before it is asked for — so every stream is sent exactly what
   * it was sent when each read its own. Keyed weakly by the message, so it lives as long as the
   * message does and no longer.
   */
  /**
   * An owner-keyed `task.changed` as every stream of the owner is sent it: a bounded one with its creators, read once
   * per hub message and copied per stream. One that reads nothing is answered at once, in the order it was published,
   * as before; one that reads may be overtaken by a later event, as a session's events already are.
   */
  private ownerTaskChange(message: HubMessage, ownerId: string): Record<string, unknown> | Promise<Record<string, unknown>> {
    const change = taskChangedData(message.event.payload);
    if (change.resync || change.taskIds.length === 0) return change;
    let read = this.ownerTaskChangeReads.get(message);
    if (!read) {
      read = this.withCreatorSessions(change, ownerId);
      this.ownerTaskChangeReads.set(message, read);
    }
    return read.then((shared) => structuredClone(shared));
  }

  /**
   * A bounded `task.changed` with the sessions that created its rows (`creatorSessionIds`) and the projects they are in
   * (`rowProjectIds`), so a client can tell which session's "Tasks created here" and which project's integration line
   * it can move. Left as it was — the client then reads every such read — for a resync, when a row it names is not
   * found (deleted, or not this owner's), or when the read fails.
   */
  private async withCreatorSessions(
    change: ControlTaskChanged & Record<string, unknown>,
    ownerId: string,
  ): Promise<ControlTaskChanged & Record<string, unknown>> {
    if (change.resync || change.taskIds.length === 0) return change;
    try {
      const rows = await this.prisma.task.findMany({
        where: { id: { in: change.taskIds }, ownerId },
        select: { creatorSessionId: true, projectId: true },
      });
      if (rows.length !== change.taskIds.length) return change;
      const creators = rows.map((row) => row.creatorSessionId).filter((id): id is string => !!id);
      const projects = rows.map((row) => row.projectId).filter((id): id is string => !!id);
      return { ...change, creatorSessionIds: [...new Set(creators)], rowProjectIds: [...new Set(projects)] };
    } catch (error) {
      this.log.warn(`task.changed creators not read: ${(error as Error).message}`);
      return change;
    }
  }

  private eventData(
    message: HubMessage,
    type: ControlEventType,
    ownerId: string,
  ): Promise<Record<string, unknown> | null> {
    let read = this.eventDataReads.get(message);
    if (!read) {
      read = this.readEventData(message.runId, type, message.event, ownerId);
      this.eventDataReads.set(message, read);
    }
    return read;
  }

  private async readEventData(
    sessionId: string,
    type: ControlEventType,
    ev: NormalizedRunEvent,
    ownerId: string,
  ): Promise<Record<string, unknown> | null> {
    switch (type) {
      case ControlEventType.SESSION_CREATED:
        // A scheduled task's run enters no list (docs/scheduled-tasks-design.md §7.4, §12.1): an open list is not
        // told about it. It is reached from its schedule's history and its notification.
        // Nor is a schedule's change conversation (§8.2), which is reached from its schedule.
        if (['SCHEDULE', 'SCHEDULE_CHANGE'].includes(
          (await this.prisma.session.findUnique({ where: { id: sessionId }, select: { runSource: true } }))?.runSource ?? '',
        )) {
          return null;
        }
      // falls through
      case ControlEventType.SESSION_UPDATED: {
        const summary = await this.buildSessionSummary(sessionId);
        // Null when the session vanished mid-flight.
        return summary as unknown as Record<string, unknown> | null;
      }
      case ControlEventType.SESSION_ENDED:
        // Decision Q4: the session left Open — no more events will follow, so drop
        // its owner mapping now instead of waiting for LRU pressure.
        this.ownerCache.delete(sessionId);
        {
          const runStatus = String(ev.payload.runStatus ?? ev.payload.status) as RunStatus;
          const endReason =
            ev.payload.endReason == null
              ? null
              : (String(ev.payload.endReason) as SessionEndReason);
          const payloadLifecycleState =
            (ev.payload.lifecycleState as SessionLifecycleState | undefined) ??
            (ev.payload.filingState === SessionFilingState.ARCHIVED
              ? SessionLifecycleState.COMPLETED
              : ev.payload.filingState === SessionFilingState.TRASH
                ? SessionLifecycleState.TRASH
                : ev.payload.filingState === SessionFilingState.OPEN
                  ? SessionLifecycleState.OPEN
                  : undefined);
          const derived = endedSessionStates(runStatus, endReason, payloadLifecycleState);
          const sessionState =
            (ev.payload.sessionState as SessionState | undefined) ?? derived.sessionState;
          const runState = (ev.payload.runState as SessionRunState | undefined) ?? derived.runState;
          const lifecycleState =
            (ev.payload.lifecycleState as SessionLifecycleState | undefined) ??
            derived.lifecycleState;
          const filingState =
            (ev.payload.filingState as SessionFilingState | undefined) ?? derived.filingState;
          return {
            status: runStatus,
            runStatus,
            sessionState,
            runState,
            lifecycleState,
            filingState,
            endReason,
            // The row as it stands now (sessions/session-phase.ts); absent when the session is gone. The end reason
            // stays the one the end settled with, as this event has always sent it.
            ...withoutEndReason(await readOneSessionPhaseFields(this.prisma, sessionId)),
            // The Background mark's inputs, activity and runningBgCount, the row as it stands now; absent when it is gone.
            ...(await readOneSessionBackgroundFields(this.prisma, sessionId)),
          };
        }
      case ControlEventType.SESSION_ERROR:
        return errorPayloadOf(ev.payload) as unknown as Record<string, unknown>;
      case ControlEventType.BACKGROUND_TASK:
        return backgroundPayloadOf(ev.payload) as unknown as Record<string, unknown>;
      case ControlEventType.TASK_CHANGED:
        // Bounded writers already name every changed row, while ambiguous writers set `resync`. The
        // normalizer also keeps old `{taskId}` events compatible; a bounded change also says who
        // created its rows (withCreatorSessions).
        return this.withCreatorSessions(taskChangedData(ev.payload), ownerId);
      case ControlEventType.AGENT_CHANGED:
        // Same: a nudge to refetch the owner's workspace list. The id here is the CHANGED workspace —
        // the envelope's `agentId` stays the calling session's workspace.
        return {
          agentId: String(ev.payload.workspaceId ?? ''),
          ...(typeof ev.payload.affectsTaskRows === 'boolean'
            ? { affectsTaskRows: ev.payload.affectsTaskRows }
            : {}),
        };
      case ControlEventType.APPROVAL_REQUESTED:
      case ControlEventType.APPROVAL_RESOLVED: {
        // The same count the summary and the list compute, which is not "every pending row": a card
        // a live runner-hosted job is still reading is a question on a conversation that is parked,
        // and this is the number the client overwrites its row with.
        const reader = await this.prisma.session.findUnique({
          where: { id: sessionId },
          select: {
            id: true, taskId: true, ...TURN_STATE_SELECT, engineTurnActive: true, runningBgShells: true,
            runningSubagents: true,
          },
        });
        const approvals = reader ? await countLiveApprovals(this.prisma, reader) : 0;
        const decisions = await this.ownerDecisionsOn(sessionId, ownerId);
        return {
          approvalId: approvalIdOf(ev.payload),
          // The clients OVERWRITE the row's count with this number, so it has to be the same total
          // the list computes — an approval being answered must not take an unanswered owner
          // decision dark with it. The kind is overwritten with it for the same reason.
          questionWithCoordinator: reader?.taskId ? (await questionsWithCoordinator(this.prisma, [sessionId])).get(sessionId) ?? null : null,
          pendingApprovals: approvals + (decisions?.count ?? 0),
          waitingKind: sessionWaitingKind(approvals, decisions),
        };
      }
      default:
        return null;
    }
  }

  /** Resolve (and cache) a session's owner + workspace. Bounded LRU; a miss is one indexed lookup. */
  private async resolveOwner(
    sessionId: string,
  ): Promise<{ ownerId: string; workspaceId: string | null } | null> {
    const hit = this.ownerCache.get(sessionId);
    if (hit) {
      this.ownerCache.delete(sessionId); // re-insert to mark most-recently-used
      this.ownerCache.set(sessionId, hit);
      return hit;
    }
    const row = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { ownerId: true, workspaceId: true },
    });
    if (!row) return null;
    const meta = { ownerId: row.ownerId, workspaceId: row.workspaceId ?? null };
    this.ownerCache.set(sessionId, meta);
    if (this.ownerCache.size > RealtimeService.OWNER_CACHE_MAX) {
      const oldest = this.ownerCache.keys().next().value; // Map iterates in insertion order
      if (oldest !== undefined) this.ownerCache.delete(oldest);
    }
    return meta;
  }

  /** The slim session summary the client upserts into its list (decision Q2: full, not a delta).
   *  Shape mirrors `ControlSessionSummary` / the `GET /sessions` list row. */
  private async buildSessionSummary(sessionId: string): Promise<ControlSessionSummary | null> {
    const s = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        ownerId: true,
        taskId: true,
        title: true,
        // The facts the legacy words are derived from (sessions/session-legacy-words.ts), among them the end reason
        // and the release column the capabilities below read (common/session-release.ts).
        ...LEGACY_STATUS_SELECT,
        engineTurnActive: true,
        // Read by the approval count below: the set a card's `background_job_id` has to be in to
        // be a question on a conversation that is not generating (migration 0291).
        runningBgShells: true,
        runningSubagents: true,
        engineStartedAt: true,
        enginePhase: true,
        runClaimedAt: true,
        enginePhaseSince: true,
        completedAt: true,
        archivedAt: true,
        deletedAt: true,
        cancelRequestedAt: true,
        error: true,
        numTurns: true,
        retryAt: true,
        runtimeSessionId: true,
        // Read for the capabilities: a session moved by handoff resumes without a runtime session id.
        seedFromRecord: true,
        assignedRunnerId: true,
        assignedRunner: {
          select: { id: true, status: true, ...RUNNER_BEATS },
        },
        workspaceId: true,
        folderId: true,
        // The SOURCE snapshot, which the "this run never started" card reads: the state this run's
        // baseline was left in, and — when a runner refused it — §10.1's code and the diagnosis
        // (with the `fixAction` the control plane wrote beside it) that says what to do about it.
        // `UNBOUND` + nulls on a Legacy session, which is every session that resolves no baseline.
        sourceState: true,
        sourceRefusalCode: true,
        sourceRefusalDetail: true,
        lastTurnAt: true,
        listedAt: true,
        createdAt: true,
        // What the row previews, and the recap the list prefers to it: an already-open list
        // learns a new reply (or a fresh recap) from this event alone, so a summary that omitted
        // them would leave every row on screen previewing the turn before the one just finished.
        lastAssistantText: true,
        lastUserText: true,
        // Who sent lastUserText, when another session did (0485), or that Orbit did (0491).
        lastUserFromSessionId: true,
        lastUserFromTitle: true,
        lastUserFromOrbit: true,
        // Who outside Orbit sent it (0502).
        lastUserFromExternalSource: true,
        lastUserFromExternalName: true,
        recapText: true,
        recapAt: true,
        // The engine it runs on, and what the old rules derive it from for a row that has none.
        engine: true,
        provider: true,
        providerBuiltin: true,
        workspace: { select: { id: true, name: true, model: true, effort: true } },
        coordinatorForProject: { select: { id: true, title: true } },
      },
    });
    if (!s) return null;
    const status = legacySessionStatus(s, (await readLandingSettlements(this.prisma, [s])).get(s.id));
    const worded = { ...s, status };
    const sessionState = deriveSessionState(worded);
    const runState = deriveSessionRunState(worded);
    const lifecycleState = deriveSessionLifecycleState(s);
    const filingState = deriveSessionFilingState(s);
    const capabilities = deriveSessionCapabilities(s);
    // A blocked permission keeps a session generating, and a card a runner-hosted job is still
    // reading is live on a conversation that is parked — the two readers a card has, counted the
    // same way the list endpoint counts them (see `countLiveApprovals`). A self-driven turn counts
    // as generating: it stays at AWAITING_INPUT while it runs, and its prompt still blocks it.
    const approvals = await countLiveApprovals(this.prisma, s);
    // Outside that gate on purpose: an owner decision is not held open by a turn, so it is still
    // waiting after the conversation parks. That gap is why the badge was dark for a decision
    // that had been sitting unanswered.
    const decisions = await this.ownerDecisionsOn(sessionId, s.ownerId);
    const pendingApprovals = approvals + (decisions?.count ?? 0);
    // Who this session is waiting on for a reply, and who is waiting on it (session-request.ts), the
    // pair the list rows carry — sent as empty lists too, which is how a row learns one cleared.
    const peers = (await readOpenRequestPeers(this.prisma, s.ownerId, [sessionId])).get(sessionId);
    // The confirmation still with its reviewer (docs/owner-confirmation-review-contract.md §5 N3) —
    // sent as null too, which is how a row learns the review moved on.
    const underReview = (await readConfirmationsUnderReview(this.prisma, s.ownerId, { sessionIds: [sessionId] }))
      .get(sessionId);
    return {
      id: s.id,
      taskId: s.taskId ?? null,
      title: s.title ?? null,
      status,
      runStatus: status,
      sessionState,
      runState,
      lifecycleState,
      filingState,
      error: s.error ?? null,
      numTurns: s.numTurns,
      queuedReason: status === RunStatus.PENDING ? await sessionQueuedReason(this.prisma, s.id) : null,
      capabilities,
      // The engine it runs on (docs/provider-engine-contract.md §6.1): recorded, else derived, null
      // when nobody can tell.
      engine: await sessionEngine(this.prisma, s),
      agentId: s.workspaceId ?? null,
      agent: s.workspace
        ? {
            id: s.workspace.id,
            name: s.workspace.name ?? null,
            model: s.workspace.model ?? null,
            effort: s.workspace.effort ?? null,
          }
        : null,
      // Null is a value here: a session moved out of its folder reaches the owner's other clients
      // by this key going null.
      folderId: s.folderId ?? null,
      // The same three keys the list row and the detail carry, so a client folding this summary
      // into a row it holds cannot be handed a refused run that looks like one still queued. Sent
      // on every summary — a session that resolves nothing is `UNBOUND` with nulls, which is what
      // clears a row that was showing a refusal.
      sourceState: s.sourceState as SourceState,
      sourceRefusalCode: (s.sourceRefusalCode as SourceRefusalCode | null) ?? null,
      sourceRefusalDetail: (s.sourceRefusalDetail as SessionSourceRefusalDetail | null) ?? null,
      projectId: s.coordinatorForProject?.id ?? null,
      projectTitle: s.coordinatorForProject?.title ?? null,
      projectMembership: await readSessionProjectMembership(this.prisma, sessionId),
      questionWithCoordinator: s.taskId ? (await questionsWithCoordinator(this.prisma, [sessionId])).get(sessionId) ?? null : null,
      pendingApprovals,
      waitingKind: sessionWaitingKind(approvals, decisions),
      // phase, released, lastTurnOutcome, waitingOn (sessions/session-phase.ts), over the count above.
      ...(await readOneSessionPhaseFields(this.prisma, sessionId, pendingApprovals)),
      // The Background mark's inputs, activity and runningBgCount, as the list row reads them.
      ...(await readOneSessionBackgroundFields(this.prisma, sessionId)),
      // The tasks it created that are running or queued now, as the list row reads them.
      createdTasksActive: (await readCreatedTasksActive(this.prisma, s.ownerId, [sessionId])).get(sessionId) ?? null,
      // Its sandboxes all waiting for room, as the list row reads it.
      sandboxQueued: (await sandboxQueuedSessions(this.prisma, [sessionId])).has(sessionId),
      confirmationUnderReview: underReview
        ? {
          ...underReview,
          since: underReview.since.toISOString(),
          dueAt: underReview.dueAt?.toISOString() ?? null,
        }
        : null,
      // The four owner items, sent with every summary — including as an empty list, which is how a
      // row learns that the one it was showing has been answered (§7.6 V13).
      ownerItems: ownerItemsForRow(decisions),
      // The open owner requests and waiting task moves, sent as [] too: that is how an answered
      // request or move clears the row.
      ownerRequests: ownerRequestsForRow(decisions),
      taskMoves: taskMovesForRow(decisions),
      awaitingReplyFrom: peers?.awaitingReplyFrom ?? [],
      owesReplyTo: peers?.owesReplyTo ?? [],
      lastTurnAt: s.lastTurnAt ? s.lastTurnAt.toISOString() : null,
      // The list's order key; NULL only on a row an older server inserted mid-deploy, read as its creation.
      listedAt: (s.listedAt ?? s.createdAt).toISOString(),
      // The two previews, clipped the way the list's own query clips them, and the recap beside
      // them. Null as a value, not "unchanged": a preview the server cleared has to clear on the
      // row holding this summary, and a recap the session does not have is a null.
      lastAssistantText: previewText(s.lastAssistantText),
      lastUserText: previewText(s.lastUserText),
      // Who sent it, as the list row says: null for the owner's own, and cleared with it.
      lastUserFrom: lastUserFromOf(s),
      // That Orbit wrote it, with the notification card its line is written from; cleared with it.
      lastUserFromOrbit: lastUserFromOrbitOf(s),
      lastUserFromExternal: lastUserFromExternalOf(s),
      // A coordinator's handoff, both halves, sent as null too — a value, which is how a row learns
      // one cleared (projects/coordinator-handoff.ts).
      ...(await readSessionCoordinatorHandoffs(this.prisma, sessionId)),
      recapText: s.recapText ?? null,
      recapAt: s.recapAt ? s.recapAt.toISOString() : null,
      // Read fresh with the status it qualifies: the same summary has to be able to say both
      // "failed, retrying at 12:04" and, once the retries are spent, "failed, nothing coming".
      retryAt: s.retryAt ? s.retryAt.toISOString() : null,
      // Null is a value here, not "unchanged": it is how a row learns that a claim reset the
      // session to starting again, which is exactly the transition this field exists to show.
      engineStartedAt: s.engineStartedAt ? s.engineStartedAt.toISOString() : null,
      // Also null-as-a-value: a phase ending is a transition the clients have to see, and it is
      // reported by this key going null rather than by any event they could watch for.
      enginePhase: s.enginePhase ?? null,
      // The clocks the waiting notices count from — see Session.runClaimedAt / enginePhaseSince.
      runClaimedAt: s.runClaimedAt ? s.runClaimedAt.toISOString() : null,
      enginePhaseSince: s.enginePhaseSince ? s.enginePhaseSince.toISOString() : null,
    };
  }

  /** Owner decisions asked on this conversation: how many and of which kinds, never a key; the
   *  argument is in `owner-decision-signal.ts`. */
  private async ownerDecisionsOn(
    sessionId: string,
    ownerId: string,
  ): Promise<OwnerDecisionsOnSession | undefined> {
    const bySession = await readOwnerDecisionsBySession(this.prisma, ownerId, {
      sessionIds: [sessionId],
    });
    return bySession.get(sessionId);
  }

  // ── cancellation (durable, cross-replica) ───────────────────────────────

  /**
   * A cancellation the caller has committed (session.cancelRequestedAt). It is drained from the database by the
   * runner's heartbeat, so it works across replicas and survives a restart; over the runner link that heartbeat
   * reconciles in full only when told something changed, which this tells it (markRunnerChanged). An HTTPS runner
   * is not woken: it learns of it at its next beat, as it always has.
   */
  requestCancel(runnerId: string, _runId: string): void {
    this.markRunnerChanged(runnerId);
  }

  /**
   * Runs this runner should interrupt: cancel requested (within the last hour, so a
   * never-honored cancel doesn't redeliver forever), and not yet finalized — or
   * finalized very recently, to catch a runner recovering from a partition. This is
   * an at-least-once signal; the runner ignores ids it no longer has running.
   */
  async drainCancellations(runnerId: string): Promise<string[]> {
    const now = Date.now();
    const recentlyRequested = new Date(now - CANCEL_MAX_AGE_MS);
    const recentlyFinished = new Date(now - 5 * 60_000);
    const sessions = await this.prisma.session.findMany({
      where: {
        assignedRunnerId: runnerId,
        cancelRequestedAt: { gt: recentlyRequested },
        OR: [{ finishedAt: null }, { finishedAt: { gt: recentlyFinished } }],
      },
      select: { id: true },
    });
    return sessions.map((s) => s.id);
  }

  /**
   * Those of `sessionIds` (drainCancellations' answer) whose end is a coordinator handing over: their `end` turn
   * carries KEEP_BACKGROUND_WORK_END_CONTENT, written in the transaction that requested the end. The heartbeat names
   * them in `keepWorkSessionIds`, so a runner told of the end here before its inbox hands it that turn still leaves
   * the session's SubAgent runs and jobs running.
   */
  async keepingWork(sessionIds: string[]): Promise<string[]> {
    if (sessionIds.length === 0) return [];
    const turns = await this.prisma.conversationTurn.findMany({
      where: { sessionId: { in: sessionIds }, kind: 'end', content: KEEP_BACKGROUND_WORK_END_CONTENT },
      select: { sessionId: true },
      distinct: ['sessionId'],
    });
    return turns.map((turn) => turn.sessionId);
  }

  /**
   * Fail claimed merge/commit requests whose owning process is provably gone. The operation
   * owner is a process epoch and this heartbeat's leaseOwner is the runner's only live
   * process, so a pending operation claimed by a different epoch has no process left to
   * execute it or report a result — redelivery excludes foreign owners by design (a
   * half-executed git operation must never rerun under a new process). Left alone, such a
   * row fences takeover/messages/resume forever, which livelocks the runner's reclaim loop
   * ("Waiting for a free slot" for every queued session) and pins the UI on Merging….
   * The staleness margin covers a restart overlap in which the old process could still be
   * finishing: inside it the row keeps fencing, past it the operation fails visibly so the
   * user can request it again.
   */
  async failAbandonedWorktreeOperations(runnerId: string, leaseOwner: string): Promise<void> {
    const staleBefore = new Date(Date.now() - WORKTREE_OPERATION_STALE_MS);
    const abandoned =
      'the runner process that claimed this operation stopped before reporting a result — request it again';
    await this.prisma.session.updateMany({
      where: {
        assignedRunnerId: runnerId,
        mergeStatus: 'pending',
        mergeOperationOwner: { not: null },
        NOT: { mergeOperationOwner: { in: [leaseOwner, unlookedClaimOf(leaseOwner)] } },
        mergeRequestedAt: { lt: staleBefore },
      },
      data: { mergeStatus: 'error', mergeError: abandoned },
    });
    await this.prisma.session.updateMany({
      where: {
        assignedRunnerId: runnerId,
        commitStatus: 'pending',
        commitOperationOwner: { not: null },
        NOT: { commitOperationOwner: leaseOwner },
        commitRequestedAt: { lt: staleBefore },
      },
      data: { commitStatus: 'error', commitError: abandoned },
    });
  }

  /**
   * Of these merges or commits, the ones the runner is told of: those of the sessions it works for, and what it picked up
   * while it did, until it reports. What was asked for in the moment its person closed it or took it back is done by nobody
   * there, so it ends and says so, as what waited there did with their press (runners/added-runners.service.ts).
   */
  private async operationsOf<T extends { id: string }>(
    runnerId: string, sessions: T[], ownerOf: (session: T) => string | null,
  ): Promise<T[]> {
    const worked = await sessionsWorkedFor(this.prisma, runnerId, sessions.map((s) => s.id));
    const theirs = sessions.filter((s) => worked.has(s.id) || ownerOf(s));
    if (theirs.length < sessions.length) {
      const ended = await withTransactionRetry(
        this.prisma, (tx) => endUnclaimed(tx, runnerId), loggedRetry(this.log, 'realtime.endUnclaimed'),
      );
      for (const id of ended) this.publishSessionUpdated(id);
    }
    return theirs;
  }

  /**
   * Branch merges this runner should perform: sessions it ran (assignedRunnerId) that the
   * user asked to merge into main (mergeStatus='pending'). At-least-once — redelivered each
   * heartbeat until the runner reports an outcome that flips mergeStatus off 'pending'. The
   * workDir comes from the session's workspace; the runner resolves the repo root from it.
   * `mergesPinned`: this process declared `merge-pinned-commit/v1` (sessions/pinned-merge.ts).
   */
  async drainMergeRequests(runnerId: string, leaseOwner: string, mergesPinned = false): Promise<MergeCommand[]> {
    const unlooked = unlookedClaimOf(leaseOwner);
    const sessions = await this.prisma.session.findMany({
      where: {
        assignedRunnerId: runnerId,
        // A LANDING row has no branch and no runner, and must never be handed one (§2.9 LS6).
        sessionKind: 'CONVERSATION',
        mergeStatus: 'pending',
        mergeOperationId: { not: null },
        branch: { not: null },
        AND: [
          {
            OR: [{ mergeOperationOwner: null }, { mergeOperationOwner: { in: [leaseOwner, unlooked] } }],
          },
          {
            // Open sessions remain tied to their current supervisor process.
            // Terminal sessions have no supervisor and may be claimed directly
            // by this runner's current heartbeat process.
            OR: [
              releasedFilter(),
              { ...heldFilter(), inboxLeaseOwner: leaseOwner },
            ],
          },
        ],
      },
      select: {
        id: true,
        branch: true,
        baseSha: true,
        mergeTarget: true,
        mergeTargets: true,
        mergeRequestedBy: true,
        mergeRequestedAt: true,
        mergeRecovery: true,
        mergeRecoveryAction: true,
        mergeOperationId: true,
        mergeOperationOwner: true,
        mergePinnedSha: true,
        finishedAt: true,
        taskId: true,
        ownerId: true,
        workspace: !multiMachineReads() && { select: { workDir: true } },
      },
    });
    const theirs = await this.operationsOf(runnerId, sessions, (s) => s.mergeOperationOwner);
    const claimed = await Promise.all(
      theirs
        .filter((s) => s.branch && s.mergeOperationId)
        .map(async (s): Promise<MergeCommand | null> => {
          const workDir = multiMachineReads()
            ? (await sessionMachineCheckout(this.prisma, s.id))?.workDir
            : s.workspace?.workDir;
          if (!workDir) return null;
          const claim = (owner: string, from: Array<string | null>) => this.prisma.session.updateMany({
            where: {
              id: s.id,
              assignedRunnerId: runnerId,
              mergeStatus: 'pending',
              mergeOperationId: s.mergeOperationId,
              OR: from.map((mergeOperationOwner) => ({ mergeOperationOwner })),
              ...(isHeld(s) ? { ...heldFilter(), inboxLeaseOwner: leaseOwner } : releasedFilter()),
            },
            // Redelivery restamps requestedAt each heartbeat, so the staleness clock in
            // pendingWorktreeOperationMayBeExecuting measures time since the owning process
            // last showed up rather than time since the user clicked.
            data: { mergeOperationOwner: owner, mergeRequestedAt: new Date() },
          });
          const looks = landingHoldsInUse() && s.mergeOperationOwner !== leaseOwner;
          const { count } = await (looks ? claim(unlooked, [null, unlooked]) : claim(leaseOwner, [null, leaseOwner, unlooked]));
          if (count === 0) return null;
          // Marked and committed, then looked: whoever takes a hold commits it and then looks for this mark, so one of the
          // two sees the other (docs/design/parallel-landing-queue.md §3.12.2). Nothing was sent to the runner yet.
          if (looks) {
            if (await moveMergeToLine(this.prisma, {
              sessionId: s.id, operationId: s.mergeOperationId!, claim: { leaseOwner: unlooked, requestedAt: s.mergeRequestedAt },
            })) {
              this.publishSessionUpdated(s.id);
              return null;
            }
            if ((await claim(leaseOwner, [unlooked])).count === 0) return null;
          }
          const recovery = readMergeRecovery(s.mergeRecovery);
          const recoveryFields = s.mergeRecoveryAction ? {
            recoveryAction: s.mergeRecoveryAction as MergeRecoveryAction,
            ...(recovery ? { recovery: s.mergeRecoveryAction === 'apply' &&
              ['PUSH_FAILED', 'REMOTE_NOT_VERIFIED'].includes(recovery.code)
                ? { ...recovery, code: 'READY' } : recovery } : {}),
            ...(await this.mergeRecoveryCheck(s.taskId)),
          } : {};
          return {
            ...recoveryFields,
            sessionId: s.id,
            operationId: s.mergeOperationId!,
            leaseOwner,
            branch: s.branch!,
            workDir,
            ...(s.mergeTarget ? { targetBranch: s.mergeTarget } : {}),
            // Only the owner's own Merge creates a branch: a name an agent got wrong is still refused.
            // A project's integration line is Orbit's to create, never a merge's.
            ...(s.mergeTarget && s.mergeRequestedBy === 'USER' && !s.mergeTargets.includes(s.mergeTarget)
              && !s.mergeTarget.startsWith('project/') ? { createTarget: true as const } : {}),
            // The fork point, so the merge replays only this session's commits. The runner's own
            // copy of it dies with the checkout (removeWorktree drops the base ref), and a merge
            // is usually requested after that, so send ours.
            ...(s.baseSha ? { baseSha: s.baseSha } : {}),
            // `[K6]` §7: the commit this task's accepted checkpoint verified. The runner refuses a
            // tip that is anything else — that comparison needs a repository, so it is made where
            // one exists rather than guessed here. Absent when the work is not under convergence
            // management, which leaves the merge behaving exactly as it always did.
            //
            // A pinned merge is held to the commit it was queued with instead: queueMerge let it name only
            // the verified one, and a checkpoint accepted since then is about later work.
            ...(s.mergePinnedSha
              ? pinnedMergeCommand(s.mergePinnedSha, mergesPinned)
              : await this.requiredSourceSha(s.ownerId, s.taskId)),
          };
        }),
    );
    return claimed.filter((command): command is MergeCommand => command !== null);
  }

  private async mergeRecoveryCheck(_taskId: string | null) {
    return {};
  }

  /** `[K6]`: the accepted checkpoint's commit, spread into the command when there is one. */
  private async requiredSourceSha(
    ownerId: string,
    taskId: string | null,
  ): Promise<{ requiredSourceSha?: string }> {
    if (!taskId) return {};
    const checkpoint = await latestAcceptedCheckpoint(this.prisma, ownerId, taskId);
    return checkpoint ? { requiredSourceSha: checkpoint.commitSha } : {};
  }

  /**
   * Worktree commits this runner should perform: live sessions it runs (assignedRunnerId)
   * that the user asked to commit (commitStatus='pending'). At-least-once — redelivered each
   * heartbeat until the runner reports an outcome that flips commitStatus off 'pending'. The
   * runner locates the per-session checkout from the session id; branch is for logging.
   */
  async drainCommitRequests(runnerId: string, leaseOwner: string): Promise<CommitCommand[]> {
    const sessions = await this.prisma.session.findMany({
      where: {
        assignedRunnerId: runnerId,
        // A LANDING row has no worktree to commit (§2.9 LS6).
        sessionKind: 'CONVERSATION',
        commitStatus: 'pending',
        commitOperationId: { not: null },
        branch: { not: null },
        OR: [
          {
            // Same idle predicate the commit request was queued under (see
            // SessionsService.commitWorktree): the parent turn and sub-workspaces write the
            // checkout, background shells (dev servers, watchers) don't gate it.
            inboxLeaseOwner: leaseOwner,
            // Parked: held, with no turn queued, in flight or abandoned.
            AND: [turnStateFilter([null])],
            cancelRequestedAt: null,
            runningSubagents: { isEmpty: true },
            OR: [{ commitOperationOwner: null }, { commitOperationOwner: leaseOwner }],
          },
          {
            // A finalized row may still need the same process to retry a
            // cached receipt. An unowned terminal commit is claimed only when the
            // session reports its checkout still dirty: that is the one case where a
            // finished session has work no branch has (finalization's commit was
            // refused), and it is also the proof the checkout is still there —
            // removeWorktree declines to reclaim a checkout holding uncaptured work.
            // Without the flag the old reasoning stands: the checkout may already be gone.
            // Unowned is claimed once, the same way the live arm does it: whoever sets
            // commitOperationOwner first stops being unowned for everybody else.
            ...releasedFilter(),
            OR: [
              { commitOperationOwner: leaseOwner },
              { commitOperationOwner: null, worktreeDirty: true },
            ],
          },
        ],
      },
      select: {
        id: true,
        branch: true,
        commitOperationId: true,
        commitOperationOwner: true,
        finishedAt: true,
      },
    });
    const theirs = await this.operationsOf(runnerId, sessions, (s) => s.commitOperationOwner);
    const claimed = await Promise.all(
      theirs
        .filter((s) => s.branch && s.commitOperationId)
        .map(async (s): Promise<CommitCommand | null> => {
          const claim = await this.prisma.session.updateMany({
            where: {
              id: s.id,
              assignedRunnerId: runnerId,
              commitStatus: 'pending',
              commitOperationId: s.commitOperationId,
              ...(isHeld(s)
                ? {
                    inboxLeaseOwner: leaseOwner,
                    AND: [turnStateFilter([null])],
                    cancelRequestedAt: null,
                    runningSubagents: { isEmpty: true },
                    OR: [
                      { commitOperationOwner: null },
                      { commitOperationOwner: leaseOwner },
                    ],
                  }
                : {
                    ...releasedFilter(),
                    OR: [
                      { commitOperationOwner: leaseOwner },
                      { commitOperationOwner: null, worktreeDirty: true },
                    ],
                  }),
            },
            // Same restamp as the merge claim: keep the staleness clock a liveness signal.
            data: { commitOperationOwner: leaseOwner, commitRequestedAt: new Date() },
          });
          if (claim.count === 0) return null;
          return {
            sessionId: s.id,
            operationId: s.commitOperationId!,
            leaseOwner,
            branch: s.branch!,
          };
        }),
    );
    return claimed.filter((command): command is CommitCommand => command !== null);
  }

  async drainArtifactRequests(runnerId: string): Promise<ArtifactCommand[]> {
    const turns = await this.prisma.conversationTurn.findMany({
      where: {
        kind: 'artifact',
        status: 'PENDING',
        session: { assignedRunnerId: runnerId },
      },
      select: { id: true, sessionId: true, content: true },
      orderBy: { createdAt: 'asc' },
      take: 20,
    });
    const worked = await sessionsWorkedFor(this.prisma, runnerId, turns.map((t) => t.sessionId));
    return turns
      .filter((t) => t.content && worked.has(t.sessionId))
      .map((t) => {
        const request = readWorktreeArtifactRequest(t.content);
        return {
          requestId: t.id, sessionId: t.sessionId,
          path: request?.path ?? t.content!,
          ...(request ? { source: 'worktree' as const } : {}),
        };
      });
  }
}

/** A clone relay's payload as it is passed on (publishWorkspaceCloneChanged), or null for anything else. */
function cloneOf(value: unknown): { state: string; progress: number | null } | null {
  if (!value || typeof value !== 'object') return null;
  const { state, progress } = value as { state?: unknown; progress?: unknown };
  if (typeof state !== 'string') return null;
  return { state, progress: typeof progress === 'number' ? progress : null };
}
