import { randomUUID } from 'crypto';

import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  deriveSessionLifecycleState,
  deriveSessionRunState,
  MAX_PROMPT_CHARS,
  PROJECT_REOPEN_KIND,
  SessionLifecycleState,
  SessionRunState,
  WATCH_LIMITS,
  watchDeadLetterCodeOf,
} from '@orbit/shared';
import { sessionHasEnded } from '../common/session-release';

import { ownerRequestResolutionTurn, ownerRequestTurnClientId } from '../owner-requests/owner-request';
import { projectReopenAskers } from '../owner-requests/project-reopen';
import { hiddenFromAll } from '../auth/work-visibility';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { RealtimeService } from '../realtime/realtime.service';
import { legacySessionStatus, LEGACY_STATUS_SELECT } from '../sessions/session-legacy-words';
import { SessionNotSendable, SessionsService } from '../sessions/sessions.service';
import {
  countWatchDeadLetter,
  countWatchDeliveryAttempt,
  countWatchDuplicateSuppressed,
  countWatchEffectiveWake,
  countWatchReconcileRepair,
} from './watch-metrics';
import { redactErrorText, redactReason, redactSnapshot } from './watch-redaction';
import { type ForkHandback, readForkHandbacks } from '../tasks/task-fork-handback';
import { currentWatchRollout, watchWorkersRun, type WatchRollout } from './watch-rollout';
import { filedBySession } from '../owner-requests/owner-request-origin';

/**
 * The Watch delivery worker (docs/watch-contract.md §3, §6): it turns a recorded Match into its one
 * effect — a notification, or a turn on the observer session — and records whether that worked.
 *
 * THE ROW
 * A Match is written together with its `watch_delivery` row, in the transaction that records the
 * Match — by the create path or by the evaluator's landing — so there is never a fact with nowhere to
 * say whether anybody was told. `(match_id, action)` is unique, so that row is the only one there is.
 * A RESUME_SESSION watch that ends unmatched gets a row of its own, whose `kind` says how it ended:
 * EXPIRY (migration 0261), REVOKED or UNRESOLVABLE (0263). The landing that ends the watch writes it,
 * and there is at most one per watch: a session waiting on a watch is told when the watch ends, not
 * only when it matches (contract §3, §5). A cancelled watch gets none, because its owner or its observer
 * ended it. The statements below claim, retry and dead-letter every kind of row alike.
 *
 * THE LEASE
 * A claim moves due PENDING rows to IN_FLIGHT under a fresh `lease_generation`, in one statement that
 * skips rows another claim holds. Every write that settles the row afterwards — acknowledged, retried,
 * dead-lettered — is a compare-and-set on that generation, so a worker whose lease ran out and was
 * taken over settles nothing: the takeover's generation is not its own. A worker that dies holding a
 * row leaves it to the lease-expiry sweep, which counts the lost attempt like a failed one.
 *
 * ONE TURN PER GENERATION
 * RESUME_SESSION goes through `SessionsService.createTurn`, the normal queue entry point, with
 * `clientTurnId = watch:<watchId>:<generation>` and `intent: NEXT_TURN`; a watch's end goes the same
 * way under `watch:<watchId>:expired`, `:revoked` or `:unresolvable`, keys no generation number can
 * collide with. The acknowledgement is written INSIDE that call's transaction — after the observer's row
 * is locked, before the turn is inserted — so the turn and DELIVERED commit together or not at all, and
 * a stale lease rolls its turn back. A retry after an acknowledgement that never happened meets the turn
 * already queued under the same key, which `createTurn` replays instead of writing a second; the content
 * is built only from rows that never change (the Match; the expired watch and its delivery's snapshot;
 * the revoked or unresolvable watch's id and its delivery's kind), so the replay compares equal.
 *
 * The key is not the worker's alone: every door into `createTurn` takes the caller's own `clientTurnId`,
 * so a turn somebody else queued can already hold a wake's key. `createTurn` replays only a turn with the
 * wake's exact payload and refuses any other as a conflict, and a turn with another payload is not the
 * wake: the observer was not woken, and the wake cannot be queued under a key that is taken. So a conflict
 * is a refusal no retry can change — `WAKE_KEY_TAKEN` — unless the observer's life is over, which is
 * refused as it would have been had the key been free. Acknowledging it instead would record DELIVERED
 * for a wake nobody queued.
 *
 * The session's state needs no special case to be safe: a RUNNING observer keeps running and the
 * turn queues behind the current one, AWAITING_INPUT and INTERRUPTED go PENDING and wait for a runner
 * slot like any sent message, and the queue never runs two turns of one session at once. What
 * `createTurn` would accept but a wake must not is an observer whose life is over — moved to
 * Completed, or its run ended — and that is checked under the same lock. Nothing is revived: the
 * delivery becomes a dead letter that says which it was.
 *
 * AT MOST ONE NOTIFICATION PER GENERATION
 * NOTIFY_USER acknowledges first and pushes after the commit. A push is the one effect here that no
 * transaction can join, so it is ordered to happen at most once: a worker that dies between the two
 * leaves a DELIVERED row and no banner, never two banners. Like every push, it is best-effort.
 *
 * RETRY AND DEAD LETTER
 * A failure increments `attempts` and schedules the next try on an exponential backoff; the failure
 * that brings `attempts` to the contract's `maxDeliveryAttempts` makes the row a DEAD_LETTER, and so
 * does a refusal no retry can change. Both keep `last_error`, and the watch's own read lists every
 * delivery with its state, so a dead letter is something a client reads, not a line a log once said.
 *
 * OWNER REQUESTS
 * An owner request's ending (migration 0504) is a RESUME_SESSION delivery of kind OWNER_REQUEST, written in the
 * transaction that ends the request and naming it rather than a watch. Its turn goes to the session that asked, by the
 * same `createTurn` path, lease, retry and dead letter as a watch's end, under `owner-request:<requestId>:resolved` —
 * a request ends once — and is built from columns an ended request never changes. The wake guards below are a watch's:
 * a resolution is paced by a person, not by a condition that can loop, so neither the storm limit nor the daily budget
 * counts or refuses it, and there are no targets to recheck. An asking session whose life is over is refused exactly as
 * an observer's is.
 *
 * GUARDS
 * Every attempt is checked again when it is made (contract `deliveryGuards`, docs/watch-operations.md).
 * Before any payload is built, every target that still exists and the observer must still belong to the
 * watch's owner, or the delivery is a PERMISSION_REVOKED dead letter and nothing about the targets leaves
 * the database. Under the observer's row lock, a continuous watch that woke its observer less than its
 * window ago is put back until the window ends, without counting an attempt; an observer already given
 * its hourly wakes makes the wake a WAKE_STORM_SUPPRESSED dead letter, and an account whose watches already
 * gave their daily wakes makes it a WAKE_BUDGET_EXHAUSTED one. What a turn or a push says about the targets
 * is rebuilt through an allowlist (`watch-redaction.ts`), and `last_error` is stored with secrets replaced.
 */

/** How long a claim keeps a delivery from every other worker. Far longer than one attempt. */
export const WATCH_DELIVERY_LEASE_MS = 60_000;
/** How often the loop looks for due deliveries when nothing has started a pass. */
export const WATCH_DELIVERY_POLL_INTERVAL_MS = 5_000;
/** Due deliveries taken per claim. */
export const WATCH_DELIVERY_CLAIM_BATCH = 25;
/** The wait after the first failed attempt; each later failure doubles it, up to the maximum. */
export const WATCH_DELIVERY_RETRY_BASE_MS = 5_000;
export const WATCH_DELIVERY_RETRY_MAX_MS = 300_000;

export const WATCH_DELIVERY_OPTIONS = Symbol('WATCH_DELIVERY_OPTIONS');

export interface WatchDeliveryOptions {
  leaseMs?: number;
  pollIntervalMs?: number;
  claimBatch?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** Contract `limits.maxWakesPerObserverPerHour`. */
  maxWakesPerObserverPerHour?: number;
  /** Contract `limits.maxWakesPerOwnerPerDay`. */
  maxWakesPerOwnerPerDay?: number;
  /** Contract `limits.continuousDebounceSeconds`, in milliseconds. */
  continuousDebounceMs?: number;
  /** How far Watch is switched on (docs/watch-rollout.md); ORBIT_WATCHES as the environment sets it when omitted. */
  rollout?: WatchRollout;
}

/** A delivery this worker holds, and the lease generation every write that settles it must match. */
export interface ClaimedWatchDelivery {
  id: string;
  leaseGeneration: string;
}

/**
 * What one attempt came to. `LEASE_LOST`: the row was no longer this claim's, so this attempt wrote
 * nothing — whoever holds it now settles it. `DEFERRED`: a continuous watch woke its observer too recently, so
 * the row is PENDING again until its window ends, and no attempt was counted.
 */
export type WatchDeliveryOutcome = 'DELIVERED' | 'RETRY' | 'DEAD_LETTER' | 'LEASE_LOST' | 'DEFERRED';

export interface WatchDeliveryResult {
  deliveryId: string;
  outcome: WatchDeliveryOutcome;
}

/** The turn key a generation's wake is written under (contract §6). One generation, one key, one turn. */
export function watchTurnClientId(watchId: string, generation: number): string {
  return `watch:${watchId}:${generation}`;
}

/** The turn key a watch's expiry is written under (contract §5). A watch expires at most once, and no generation number spells `expired`. */
export function watchExpiryTurnClientId(watchId: string): string {
  return `watch:${watchId}:expired`;
}

/**
 * What a revoked or unresolvable watch's turn says about how it ended, and that is all it says: a REVOKED
 * watch reports nothing about what it watched (contract §7), and an UNRESOLVABLE watch has nothing left to
 * report.
 */
const WATCH_END_MEANING = {
  REVOKED: 'its permission recheck failed, so it stopped and reports nothing about what it watched',
  UNRESOLVABLE: 'every target it watched is gone, so its condition can never be decided',
} as const;

/** A watch end whose turn carries nothing but the state's name (migration 0263). */
export type BareWatchEnd = keyof typeof WATCH_END_MEANING;

/** The turn key a revoked or unresolvable watch's end is written under (contract §3). A watch ends once, and no generation number spells either word. */
export function watchEndTurnClientId(watchId: string, end: BareWatchEnd): string {
  return `watch:${watchId}:${end.toLowerCase()}`;
}

const OBSERVER_SELECT = {
  // sessionHasEnded's, and the facts the run state in a refusal is derived from (session-legacy-words.ts).
  ...LEGACY_STATUS_SELECT,
  completedAt: true,
  archivedAt: true,
  deletedAt: true,
  cancelRequestedAt: true,
} satisfies Prisma.SessionSelect;

type ObserverRow = Prisma.SessionGetPayload<{ select: typeof OBSERVER_SELECT }>;

interface DeliveredWatch {
  id: string;
  ownerId: string;
  observerSessionId: string | null;
  mode: string;
}

interface DeliveredMatch {
  generation: number;
  matchedAt: Date;
  reason: string;
  perTargetSnapshot: Prisma.JsonValue;
  watch: DeliveredWatch;
}

/** A refusal no retry can change: the delivery is a dead letter at once, with the code first in `last_error`. */
class DeliveryRefused extends Error {
  constructor(code: string, detail: string) {
    super(`${code}: ${detail}`);
  }
}

/** The claim's lease generation is no longer the row's. */
class DeliveryLeaseLost extends Error {}

/** Not a failure: the wake may not happen before `until`, and is due again then. */
class DeliveryDeferred extends Error {
  constructor(
    readonly until: Date,
    detail: string,
  ) {
    super(`CONTINUOUS_RATE_LIMITED: ${detail}`);
  }
}

@Injectable()
export class WatchDeliveryService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('WatchDelivery');
  /** This replica's name on the rows it leases. */
  private readonly workerId = randomUUID();
  private readonly leaseMs: number;
  private readonly pollIntervalMs: number;
  private readonly claimBatch: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly maxWakesPerObserverPerHour: number;
  private readonly maxWakesPerOwnerPerDay: number;
  private readonly continuousDebounceMs: number;
  private readonly rollout: WatchRollout;

  private loop: 'IDLE' | 'RUNNING' | 'STOPPED' = 'IDLE';
  private timer?: ReturnType<typeof setTimeout>;
  /** The pass in flight. A replica never runs two. */
  private pass?: Promise<void>;
  /** Something asked for a pass while one was running: go round again instead of waiting for the timer. */
  private again = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    private readonly push: PushService,
    @Optional() @Inject(WATCH_DELIVERY_OPTIONS) options: WatchDeliveryOptions = {},
    // Only the two settlements a client can see announce through it (`watch.changed`, an accelerant
    // only — docs/watch-contract.md §8.1). Defaulted so the specs that construct this worker by hand
    // do not each have to stub a hub they never read; `RealtimeModule` is global, so Nest injects the
    // real one by type, not by position.
    private readonly realtime: RealtimeService = undefined as unknown as RealtimeService,
  ) {
    this.leaseMs = options.leaseMs ?? WATCH_DELIVERY_LEASE_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? WATCH_DELIVERY_POLL_INTERVAL_MS;
    this.claimBatch = options.claimBatch ?? WATCH_DELIVERY_CLAIM_BATCH;
    this.retryBaseMs = options.retryBaseMs ?? WATCH_DELIVERY_RETRY_BASE_MS;
    this.retryMaxMs = options.retryMaxMs ?? WATCH_DELIVERY_RETRY_MAX_MS;
    this.maxWakesPerObserverPerHour = options.maxWakesPerObserverPerHour ?? WATCH_LIMITS.maxWakesPerObserverPerHour;
    this.maxWakesPerOwnerPerDay = options.maxWakesPerOwnerPerDay ?? WATCH_LIMITS.maxWakesPerOwnerPerDay;
    this.continuousDebounceMs = options.continuousDebounceMs ?? WATCH_LIMITS.continuousDebounceSeconds * 1_000;
    this.rollout = options.rollout ?? currentWatchRollout();
  }

  onModuleInit(): void {
    // ORBIT_WATCHES=off (docs/watch-rollout.md): a PENDING delivery stays PENDING until a replica that runs the loop
    // starts it again; nothing is dead-lettered for the wait.
    if (!watchWorkersRun(this.rollout)) {
      this.log.warn('Watch is off (ORBIT_WATCHES=off): this replica delivers no watch wake or notification');
      return;
    }
    this.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  /** Run the loop. The first pass starts at once: it is what finds everything that came due while no replica was running. */
  start(): void {
    if (this.loop === 'RUNNING') return;
    this.loop = 'RUNNING';
    this.kick();
  }

  /** Stop the loop. The pass in flight settles the deliveries it already claimed and claims no more. */
  async stop(): Promise<void> {
    this.loop = 'STOPPED';
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.pass;
  }

  /** Start a pass now, or — when one is running — make it go round once more. */
  kick(): void {
    if (this.loop !== 'RUNNING') return;
    if (this.pass) {
      this.again = true;
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pass = this.runPass().finally(() => {
      this.pass = undefined;
      if (this.again) this.kick();
      else this.arm();
    });
  }

  private async runPass(): Promise<void> {
    do {
      this.again = false;
      try {
        await this.drain();
      } catch (error) {
        this.log.error(`watch delivery pass failed: ${messageOf(error)}`);
        this.again = false; // a database that is failing is retried by the timer
        return;
      }
    } while (this.again && this.loop === 'RUNNING');
  }

  private arm(): void {
    if (this.loop !== 'RUNNING') return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.kick();
    }, this.pollIntervalMs);
    this.timer.unref(); // never what keeps a process alive
  }

  /**
   * Return expired leases, then claim what is due and attempt it, until a claim comes back short.
   * Every delivery a claim returned is attempted even when the loop is stopping — abandoning one
   * would hold it for the rest of its lease — and a stopping loop only claims no more.
   */
  async drain(): Promise<WatchDeliveryResult[]> {
    const results: WatchDeliveryResult[] = [];
    await this.reclaimExpired();
    for (;;) {
      const claimed = await this.claimDue();
      for (const claim of claimed) {
        try {
          results.push({ deliveryId: claim.id, outcome: await this.deliver(claim) });
        } catch (error) {
          // Not even the failure could be recorded. The lease lapses and the sweep counts the attempt.
          this.log.error(`watch delivery ${claim.id} could not be settled: ${messageOf(error)}`);
        }
      }
      if (claimed.length < this.claimBatch || this.loop === 'STOPPED') return results;
    }
  }

  /**
   * Lease up to `claimBatch` due PENDING deliveries, the longest-due first, from the partial
   * `watch_delivery_due_idx`. `SKIP LOCKED` lets replicas claim side by side without waiting on each
   * other; each row gets its own lease generation.
   */
  async claimDue(): Promise<ClaimedWatchDelivery[]> {
    return this.prisma.$queryRaw<ClaimedWatchDelivery[]>`
      -- A WITH and not a subquery of the UPDATE's FROM: a plan with d outside would run a subquery once for each row
      -- of d, each run locking past the rows this statement has already written, and LIMIT would bound nothing.
      WITH "due" AS MATERIALIZED (
        SELECT "id" FROM "watch_delivery"
        WHERE "state" = 'PENDING' AND "next_attempt_at" <= now()
        ORDER BY "next_attempt_at", "id"
        LIMIT ${this.claimBatch}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "watch_delivery" AS d
      SET "state" = 'IN_FLIGHT',
          "lease_owner" = ${this.workerId}::uuid,
          "lease_generation" = gen_random_uuid(),
          "lease_deadline_at" = now() + ${this.leaseMs}::int * interval '1 millisecond',
          "updated_at" = now()
      FROM "due"
      WHERE d."id" = "due"."id"
      RETURNING d."id", d."lease_generation" AS "leaseGeneration"`;
  }

  /**
   * Take back deliveries whose lease ran out — their worker died or stalled before settling them —
   * from the partial `watch_delivery_lease_expiry_idx` (0260). The lost attempt counts: the row goes
   * back to PENDING on the ordinary backoff, or becomes a dead letter if it was the last one.
   */
  async reclaimExpired(): Promise<number> {
    const reclaimed = await this.prisma.$queryRaw<Array<{ id: string; state: string }>>`
      -- Read once, as in claimDue: a subquery read again per row of d would take every expired lease in one pass,
      -- dead-lettering each one on its last attempt.
      WITH "expired" AS MATERIALIZED (
        SELECT "id" FROM "watch_delivery"
        WHERE "state" = 'IN_FLIGHT' AND "lease_deadline_at" <= now()
        ORDER BY "lease_deadline_at", "id"
        LIMIT ${this.claimBatch}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "watch_delivery" AS d
      SET ${afterFailedAttempt(false, this.retryBaseMs, this.retryMaxMs)},
          "last_error" = 'LEASE_EXPIRED: the worker holding this delivery stopped before settling it'
      FROM "expired"
      WHERE d."id" = "expired"."id"
      RETURNING d."id", d."state"`;
    // Reconciliation, not an event, noticed these: their workers stopped without a word.
    countWatchReconcileRepair('delivery_lease_expired', reclaimed.length);
    for (const row of reclaimed) if (row.state === 'DEAD_LETTER') countWatchDeadLetter('LEASE_EXPIRED');
    return reclaimed.length;
  }

  /** Attempt one claimed delivery and settle it under the claim's lease. */
  async deliver(claim: ClaimedWatchDelivery): Promise<WatchDeliveryOutcome> {
    const outcome = await this.attempt(claim);
    countWatchDeliveryAttempt(outcome);
    if (outcome === 'LEASE_LOST') countWatchDuplicateSuppressed('lease_lost');
    return outcome;
  }

  private async attempt(claim: ClaimedWatchDelivery): Promise<WatchDeliveryOutcome> {
    const delivery = await this.prisma.watchDelivery.findFirst({
      where: { id: claim.id, state: 'IN_FLIGHT', leaseGeneration: claim.leaseGeneration },
      select: {
        action: true,
        kind: true,
        match: {
          select: {
            generation: true,
            matchedAt: true,
            reason: true,
            perTargetSnapshot: true,
            watch: { select: { id: true, ownerId: true, observerSessionId: true, mode: true } },
          },
        },
        watch: { select: { id: true, ownerId: true, observerSessionId: true, mode: true, expiresAt: true } },
        expirySnapshot: true,
        ownerRequest: {
          select: {
            id: true, ownerId: true, askedBySessionId: true, kind: true, state: true, title: true,
            options: true, secretSpec: true, answer: true, resolutionNote: true, resolvedAt: true, repoUrlNorm: true, changeSpec: true,
            payload: true,
            secretGrants: { select: { exposure: true, expiresAt: true }, orderBy: { keyIndex: 'asc' } },
          },
        },
      },
    });
    if (!delivery) return 'LEASE_LOST';
    // Only a session's request has an ending to deliver: none is queued for a card the guide filed
    // (owner-requests/owner-request-origin.ts).
    if (delivery.ownerRequest && filedBySession(delivery.ownerRequest)) return this.attemptOwnerRequest(claim, delivery.ownerRequest);
    const { match, watch } = delivery;
    // Whose watch this delivery is for, and which one: a Match's delivery names it through the
    // Match, an end's names it directly. `watch_delivery_kind_shape_chk` guarantees one of the two.
    const subject = match?.watch ?? watch!;
    try {
      // Before anything about the targets is built into a payload (GUARDS above).
      const revoked = await permissionRecheck(this.prisma, subject, delivery.kind);
      if (revoked) throw revoked;
      if (!match && delivery.kind === 'EXPIRY') {
        // An expiry. `watch_delivery_kind_shape_chk` guarantees such a row names its watch, carries its
        // snapshot, and is RESUME_SESSION.
        await this.resumeObserver(
          claim, watch!, watchExpiryTurnClientId(watch!.id), watchExpiryTurnContent(watch!, delivery.expirySnapshot),
        );
      } else if (!match) {
        // A REVOKED or UNRESOLVABLE end. The same CHECK guarantees such a row names its watch, is
        // RESUME_SESSION and carries no snapshot, so nothing about the targets can reach its turn.
        const end = delivery.kind as BareWatchEnd;
        await this.resumeObserver(claim, watch!, watchEndTurnClientId(watch!.id, end), watchEndTurnContent(watch!.id, end));
      } else if (delivery.action === 'RESUME_SESSION') {
        // A forked task's hand-back (design §2.5): its branch and the merge the forking session runs. The
        // fork's columns never change, and the merge command follows the status the Match recorded.
        const forks = await readForkHandbacks(this.prisma, match.watch.ownerId, forkCandidates(match));
        await this.resumeObserver(
          claim, match.watch, watchTurnClientId(match.watch.id, match.generation),
          watchTurnContent(match.watch.id, match, forks), true,
        );
      } else {
        await this.spaceContinuous(this.prisma, match.watch);
        if (!(await acknowledgeDelivery(this.prisma, claim))) return 'LEASE_LOST';
      }
    } catch (error) {
      if (error instanceof DeliveryLeaseLost) return 'LEASE_LOST';
      if (error instanceof DeliveryDeferred) return this.defer(claim, error);
      const outcome = await this.fail(claim, error);
      // Only the last attempt: a dead letter is what an owner is shown and has to decide about
      // (`?needsAttention=true`). A failed attempt with another to come changed nothing they read,
      // and announcing each one would announce the retry schedule.
      if (outcome === 'DEAD_LETTER') this.realtime?.publishWatchChanged(subject.ownerId, subject.id);
      return outcome;
    }
    countWatchEffectiveWake(delivery.action);
    if (match && delivery.action === 'NOTIFY_USER') {
      // After the acknowledgement committed, never before: see AT MOST ONE NOTIFICATION above.
      await this.push.notifyWatchMatched({
        ownerId: match.watch.ownerId,
        watchId: match.watch.id,
        generation: match.generation,
        reason: redactReason(match.reason),
      });
    }
    // The acknowledgement is committed. A NOTIFY_USER delivery writes no task or session row, so
    // this is the ONLY thing that tells the owner's other clients their watch has fired — without
    // it the web list waits out its poll (docs/watch-contract.md §8.1).
    this.realtime?.publishWatchChanged(subject.ownerId, subject.id);
    return 'DELIVERED';
  }

  /** An owner request's ending, delivered to the session that asked it (OWNER REQUESTS above). */
  private async attemptOwnerRequest(
    claim: ClaimedWatchDelivery,
    request: Parameters<typeof ownerRequestResolutionTurn>[0] & { ownerId: string; askedBySessionId: string },
  ): Promise<WatchDeliveryOutcome> {
    const asker: DeliveredWatch = { id: request.id, ownerId: request.ownerId, observerSessionId: request.askedBySessionId, mode: 'ONE_SHOT' };
    try {
      // A PROJECT_REOPEN other sessions joined (docs/project-reopen-request-design.md §4.1 step 4): each of them is told
      // too, under the same key on its own session, before the asking session's turn acknowledges the delivery. A retry
      // replays the turns already queued, and a joined session whose life is over is skipped, not a failure of the rest.
      for (const sessionId of joinedAskers(request)) {
        await this.resumeJoinedAsker(request.ownerId, sessionId, ownerRequestTurnClientId(request.id), ownerRequestResolutionTurn(request));
      }
      await this.resumeObserver(claim, asker, ownerRequestTurnClientId(request.id), ownerRequestResolutionTurn(request), false, false);
    } catch (error) {
      if (error instanceof DeliveryLeaseLost) return 'LEASE_LOST';
      return this.fail(claim, error);
    }
    return 'DELIVERED';
  }

  /** One joined asker's turn, outside the delivery's acknowledgement: refused sessions are skipped, faults thrown. */
  private async resumeJoinedAsker(ownerId: string, sessionId: string, clientTurnId: string, content: string): Promise<void> {
    if (observerRefusal(await readObserver(this.prisma, sessionId))) return;
    try {
      await this.sessions.createTurn(ownerId, sessionId, { clientTurnId, content, intent: 'NEXT_TURN' });
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof SessionNotSendable || error instanceof BadRequestException) return;
      throw error;
    }
  }

  private async resumeObserver(
    claim: ClaimedWatchDelivery,
    watch: DeliveredWatch,
    clientTurnId: string,
    content: string,
    spaced = false,
    guarded = true,
  ): Promise<void> {
    const sessionId = watch.observerSessionId;
    if (!sessionId) throw new DeliveryRefused('OBSERVER_SESSION_GONE', 'the watch names no observer session');
    let queued = false;
    try {
      await this.sessions.createTurn(
        watch.ownerId,
        sessionId,
        { clientTurnId, content, intent: 'NEXT_TURN' },
        {
          // Called under the observer's row lock, after `createTurn` refused Trash, an ending session
          // and a terminal run, and before the turn is written: what is decided here commits with the
          // turn, and a refusal, a deferral or a lost lease leaves no turn behind. The wake guards run
          // here because only a NEW turn is a wake that costs anything (GUARDS above).
          participateSendTransaction: async (tx) => {
            const refusal = observerRefusal(await readObserver(tx, sessionId));
            if (refusal) throw refusal;
            if (spaced) await this.spaceContinuous(tx, watch);
            if (guarded) await this.guardWake(tx, watch, sessionId);
            if (!(await acknowledgeDelivery(tx, claim))) throw new DeliveryLeaseLost();
            queued = true;
          },
        },
      );
      // `createTurn` calls the hook only for a NEW turn: the key already held this wake, and nothing was queued twice.
      if (!queued) countWatchDuplicateSuppressed('wake_replay');
    } catch (error) {
      if (error instanceof DeliveryRefused || error instanceof DeliveryLeaseLost) throw error;
      if (error instanceof NotFoundException || error instanceof SessionNotSendable) {
        throw observerRefusal(await readObserver(this.prisma, sessionId))
          ?? new DeliveryRefused('OBSERVER_SESSION_UNAVAILABLE', messageOf(error));
      }
      if (error instanceof BadRequestException) throw new DeliveryRefused('TURN_REFUSED', messageOf(error));
      if (!(error instanceof ConflictException)) throw error;
      // The key already holds a turn with another payload, which is not this wake (ONE TURN PER GENERATION
      // above). `createTurn` looks the key up before it looks at the observer, so an observer whose life is
      // over is refused as such here.
      throw observerRefusal(await readObserver(this.prisma, sessionId))
        ?? new DeliveryRefused('WAKE_KEY_TAKEN', `another turn on the observer session already holds ${clientTurnId}, so the wake was not queued`);
    }
    // The turn is on the session: written just now together with the acknowledgement, or replayed — the key
    // already holds this wake's exact payload, from an attempt whose acknowledgement never landed or a
    // redelivery after it did — in which case this is the acknowledgement.
    if (!(await acknowledgeDelivery(this.prisma, claim))) {
      const settled = await this.prisma.watchDelivery.findUnique({ where: { id: claim.id }, select: { state: true } });
      if (settled?.state !== 'DELIVERED') throw new DeliveryLeaseLost();
    }
  }

  /** Record a failed attempt under the claim's lease: the next try on the backoff, or a dead letter. */
  private async fail(claim: ClaimedWatchDelivery, error: unknown): Promise<WatchDeliveryOutcome> {
    const refused = error instanceof DeliveryRefused;
    const rows = await this.prisma.$queryRaw<Array<{ state: string; attempts: number }>>`
      UPDATE "watch_delivery"
      SET ${afterFailedAttempt(refused, this.retryBaseMs, this.retryMaxMs)},
          "last_error" = ${messageOf(error)}
      WHERE "id" = ${claim.id}::uuid AND "state" = 'IN_FLIGHT' AND "lease_generation" = ${claim.leaseGeneration}::uuid
      RETURNING "state", "attempts"`;
    const [settled] = rows;
    if (!settled) return 'LEASE_LOST';
    if (settled.state === 'DEAD_LETTER') {
      countWatchDeadLetter(watchDeadLetterCodeOf(messageOf(error), settled.attempts));
      this.log.error(`watch delivery ${claim.id} is a dead letter after ${settled.attempts} attempt(s): ${messageOf(error)}`);
      return 'DEAD_LETTER';
    }
    this.log.warn(`watch delivery ${claim.id} attempt ${settled.attempts} failed, will retry: ${messageOf(error)}`);
    return 'RETRY';
  }

  /**
   * Put a wake that may not happen yet back to PENDING, due when it may, under the claim's lease. It is not a
   * failure, so no attempt is counted; its `last_error` says why it waits until the next attempt writes one.
   */
  private async defer(claim: ClaimedWatchDelivery, deferred: DeliveryDeferred): Promise<WatchDeliveryOutcome> {
    const settled = await this.prisma.$executeRaw`
      UPDATE "watch_delivery"
      SET "state" = 'PENDING', "next_attempt_at" = ${deferred.until}, "last_error" = ${deferred.message},
          "lease_owner" = NULL, "lease_generation" = NULL, "lease_deadline_at" = NULL, "updated_at" = now()
      WHERE "id" = ${claim.id}::uuid AND "state" = 'IN_FLIGHT' AND "lease_generation" = ${claim.leaseGeneration}::uuid`;
    return settled === 1 ? 'DEFERRED' : 'LEASE_LOST';
  }

  /**
   * Contract `deliveryGuards.continuousSpacing`: a continuous watch's wakes are at least `continuousDebounceMs`
   * apart, so one due sooner is deferred to the end of the window. A one-shot watch has one generation and nothing
   * to space.
   */
  private async spaceContinuous(db: Prisma.TransactionClient | PrismaService, watch: DeliveredWatch): Promise<void> {
    if (watch.mode !== 'CONTINUOUS') return;
    const [previous] = await db.$queryRaw<Array<{ until: Date }>>`
      SELECT max(d."delivered_at") + ${this.continuousDebounceMs}::int * interval '1 millisecond' AS "until"
      FROM "watch_match" m JOIN "watch_delivery" d ON d."match_id" = m."id"
      WHERE m."watch_id" = ${watch.id}::uuid AND d."state" = 'DELIVERED'
      HAVING max(d."delivered_at") > now() - ${this.continuousDebounceMs}::int * interval '1 millisecond'`;
    if (previous) {
      throw new DeliveryDeferred(
        previous.until,
        `this continuous watch woke its observer less than ${this.continuousDebounceMs}ms ago, so its next wake waits until ${previous.until.toISOString()}`,
      );
    }
  }

  /**
   * Contract `deliveryGuards.storm` and `.budget`: the wakes this observer was given in the last hour and this
   * account's watches gave in the last 24 hours, read under the observer's row lock `createTurn` holds. Wakes to one
   * observer are therefore counted one after another and its limit is exact; wakes to different observers of one
   * account are not, which is why the daily budget can be passed by as many as are in flight at once.
   */
  private async guardWake(tx: Prisma.TransactionClient, watch: DeliveredWatch, sessionId: string): Promise<void> {
    const [given] = await tx.$queryRaw<Array<{ observer: number; owner: number }>>`
      SELECT (count(*) FILTER (WHERE w."observer_session_id" = ${sessionId}::uuid
                                 AND d."delivered_at" > now() - interval '1 hour'))::int AS "observer",
             count(*)::int AS "owner"
      FROM "watch" w
      CROSS JOIN LATERAL (
        SELECT e."delivered_at" FROM "watch_delivery" e WHERE e."watch_id" = w."id"
        UNION ALL
        SELECT e."delivered_at" FROM "watch_match" m JOIN "watch_delivery" e ON e."match_id" = m."id" WHERE m."watch_id" = w."id"
      ) AS d
      WHERE w."owner_id" = ${watch.ownerId}::uuid AND w."action" = 'RESUME_SESSION'
        AND d."delivered_at" > now() - interval '24 hours'`;
    if (given.observer >= this.maxWakesPerObserverPerHour) {
      throw new DeliveryRefused(
        'WAKE_STORM_SUPPRESSED',
        `the observer session was already woken ${given.observer} times in the last hour, its limit; a session woken this often is usually in a loop`,
      );
    }
    if (given.owner >= this.maxWakesPerOwnerPerDay) {
      throw new DeliveryRefused(
        'WAKE_BUDGET_EXHAUSTED',
        `this account's watches already woke sessions ${given.owner} times in the last 24 hours, its daily budget`,
      );
    }
  }
}

/**
 * Contract `deliveryGuards.permissionRecheck`: whether this delivery may still say what it would say. Every target
 * of the watch that still exists must belong to the watch's owner — a deleted one has nothing left to leak — unless
 * the delivery is a REVOKED or UNRESOLVABLE end, whose turn names no target; and the session it would wake must
 * belong to the owner too, to people who still see the targets. Read once, before any payload is built.
 */
async function permissionRecheck(db: PrismaService, watch: DeliveredWatch, kind: string): Promise<DeliveryRefused | null> {
  const telling = kind === 'MATCH' || kind === 'EXPIRY';
  const [held] = await db.$queryRaw<Array<{ targets: number; observer: boolean; observers: Array<string | null> | null; watched: string[] }>>`
    SELECT
      (SELECT count(*)::int
         FROM "watch_target" t
         LEFT JOIN "task" k ON t."target_kind" = 'TASK' AND k."id" = t."target_resource_id"
         LEFT JOIN "session" s ON t."target_kind" = 'SESSION' AND s."id" = t."target_resource_id"
         LEFT JOIN "landing_hold" h ON t."target_kind" = 'LANDING_HOLD' AND h."id" = t."target_resource_id"
        WHERE t."watch_id" = ${watch.id}::uuid AND ${telling}::boolean
          AND COALESCE(k."owner_id", s."owner_id", h."owner_id") <> ${watch.ownerId}::uuid) AS "targets",
      EXISTS (SELECT 1 FROM "session" o
               WHERE o."id" = ${watch.observerSessionId}::uuid AND o."owner_id" <> ${watch.ownerId}::uuid) AS "observer",
      (SELECT ARRAY[o."requested_by_id", o."responsible_id"] FROM "session" o WHERE o."id" = ${watch.observerSessionId}::uuid) AS "observers",
      ARRAY(SELECT t."target_resource_id" FROM "watch_target" t WHERE t."watch_id" = ${watch.id}::uuid) AS "watched"`;
  if (held.targets > 0) {
    return new DeliveryRefused(
      'PERMISSION_REVOKED',
      `${held.targets} of the watch's targets no longer belong to its owner, so nothing about them was delivered`,
    );
  }
  if (held.observer) {
    return new DeliveryRefused('PERMISSION_REVOKED', "the observer session no longer belongs to the watch's owner, so it was not woken");
  }
  const hidden = telling ? await hiddenFromAll(db, watch.ownerId, held.observers ?? [], held.watched) : new Set();
  if (hidden.size > 0) {
    return new DeliveryRefused(
      'PERMISSION_REVOKED',
      `${hidden.size} of the watch's targets are no longer shown to whose session waits on them, so nothing about them was delivered`,
    );
  }
  return null;
}

/**
 * DELIVERED, if the claim still holds the row: one compare-and-set on the lease generation the claim
 * wrote. Inside `createTurn`'s transaction for a wake, so the turn and the acknowledgement are one
 * commit; on its own for a notification, and for a turn an earlier attempt already queued.
 */
async function acknowledgeDelivery(db: Prisma.TransactionClient | PrismaService, claim: ClaimedWatchDelivery): Promise<boolean> {
  const acknowledged = await db.$executeRaw`
    UPDATE "watch_delivery"
    SET "state" = 'DELIVERED', "delivered_at" = now(),
        "lease_owner" = NULL, "lease_generation" = NULL, "lease_deadline_at" = NULL, "updated_at" = now()
    WHERE "id" = ${claim.id}::uuid AND "state" = 'IN_FLIGHT' AND "lease_generation" = ${claim.leaseGeneration}::uuid`;
  return acknowledged === 1;
}

/**
 * The columns a failed attempt writes: one more attempt, then the next try on the backoff — or, at the
 * contract's cap or on a refusal, a dead letter. Every `"attempts"` on the right is the value before
 * the statement, so the k-th failure waits `base * 2^(k-1)`, capped.
 */
function afterFailedAttempt(refused: boolean, retryBaseMs: number, retryMaxMs: number): Prisma.Sql {
  const final = Prisma.sql`(${refused}::boolean OR "attempts" + 1 >= ${WATCH_LIMITS.maxDeliveryAttempts}::int)`;
  return Prisma.sql`
    "attempts" = "attempts" + 1,
    "state" = CASE WHEN ${final} THEN 'DEAD_LETTER' ELSE 'PENDING' END,
    "dead_lettered_at" = CASE WHEN ${final} THEN now() END,
    "next_attempt_at" = CASE WHEN ${final} THEN "next_attempt_at"
      ELSE now() + LEAST(${retryBaseMs}::double precision * power(2, "attempts"), ${retryMaxMs}::double precision)
                   * interval '1 millisecond' END,
    "lease_owner" = NULL,
    "lease_generation" = NULL,
    "lease_deadline_at" = NULL,
    "updated_at" = now()`;
}

/** A PROJECT_REOPEN's askers other than the asking session (`payload.askers`), oldest first. */
function joinedAskers(request: { kind: string; askedBySessionId: string; payload?: unknown }): string[] {
  if (request.kind !== PROJECT_REOPEN_KIND) return [];
  return projectReopenAskers(request.payload).map((a) => a.sessionId).filter((id) => id !== request.askedBySessionId);
}

async function readObserver(db: Prisma.TransactionClient | PrismaService, sessionId: string): Promise<ObserverRow | null> {
  return db.session.findUnique({ where: { id: sessionId }, select: OBSERVER_SELECT });
}

/**
 * Why this observer is not woken, or null when it may be. A wake never revives: a session in Trash, one
 * moved to Completed, and one whose run is over or ending all stay as they are.
 */
export function observerRefusal(session: ObserverRow | null): DeliveryRefused | null {
  if (!session) return new DeliveryRefused('OBSERVER_SESSION_GONE', 'the observer session no longer exists');
  const lifecycle = deriveSessionLifecycleState(session);
  if (lifecycle === SessionLifecycleState.TRASH) {
    return new DeliveryRefused('OBSERVER_SESSION_IN_TRASH', 'the observer session is in Trash, and a watch does not restore it');
  }
  if (lifecycle === SessionLifecycleState.COMPLETED) {
    return new DeliveryRefused('OBSERVER_SESSION_COMPLETED', 'the observer session was moved to Completed, and a watch does not reopen it');
  }
  if (session.cancelRequestedAt || sessionHasEnded(session)) {
    // An observer is never a LANDING container (assertEngineSession), so no landing row.
    const run = deriveSessionRunState({ status: legacySessionStatus(session), endReason: session.endReason });
    return new DeliveryRefused('OBSERVER_SESSION_ENDED', `the observer session's run is over (${run}), and a watch does not revive it`);
  }
  return null;
}

/**
 * The message a RESUME_SESSION wake carries (contract §6): one line saying what woke the session, then
 * the structured payload — `watchId`, `generation`, `reason`, `changedTargets`, `latestSnapshot` — as
 * JSON. Everything in it is read off the Match row, which never changes, so every attempt at one
 * delivery writes the same bytes. A snapshot too large for one turn is replaced by its size and where
 * to read it; the changed targets are still named.
 */
/** The TASK targets of a Match, with the status it recorded for each: whose fork hand-back its turn may carry. */
function forkCandidates(match: DeliveredMatch): Array<{ id: string; status: string | null }> {
  return redactSnapshot(match.perTargetSnapshot).targets
    // A redacted id is not one to look up.
    .filter((target) => target.kind === 'TASK' && /^[0-9a-f-]{36}$/i.test(target.id))
    .map((target) => ({
      id: target.id,
      status: typeof target.observed?.status === 'string' ? target.observed.status : null,
    }));
}

function watchTurnContent(watchId: string, match: DeliveredMatch, forks: readonly ForkHandback[] = []): string {
  // Contract `deliveryGuards.redaction`: the stored snapshot and reason pass through the allowlist first.
  const snapshot = redactSnapshot(match.perTargetSnapshot);
  const reason = redactReason(match.reason);
  // A CONTINUOUS watch's Match says which wake of its budget it is (contract §12), and the last one ends the watch.
  const last = snapshot.budget !== undefined && snapshot.budget.wake >= snapshot.budget.of;
  const header = [
    `Orbit Watch ${watchId} matched at generation ${match.generation}: ${reason}`,
    '',
    ...(last ? ['That was the last wake its budget allows: the watch has ended and will not wake this session again.', ''] : []),
    'This turn was queued by the watch, not typed by a person. What the watch recorded when its condition held:',
  ].join('\n');
  const render = (payload: Record<string, unknown>) => `${header}\n\n\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
  const base = {
    watchId,
    generation: match.generation,
    matchedAt: match.matchedAt.toISOString(),
    reason,
  };
  const changed = snapshot.targets.filter((target) => target.changed === true);
  // Design §2.5: a forked task's work comes back by the forking session's own merge, so its turn says how.
  const forked = forks.length > 0 ? { forkedTasks: forks } : {};
  const whole = render({
    ...base,
    changedTargets: changed.map(({ kind, id, state, observed }) => ({ kind, id, state, ...(observed ? { observed } : {}) })),
    ...forked,
    latestSnapshot: snapshot,
  });
  if (whole.length <= MAX_PROMPT_CHARS) return whole;
  return render({
    ...base,
    changedTargets: changed.map(({ kind, id, state }) => ({ kind, id, state })),
    ...forked,
    latestSnapshot: {
      evaluatedAt: snapshot.evaluatedAt,
      targets: snapshot.targets.length,
      ...(snapshot.window && { window: snapshot.window }),
      ...(snapshot.budget && { budget: snapshot.budget }),
      omitted: `too large for one turn; GET /api/watches/${watchId} returns it whole`,
    },
  });
}

/**
 * The message an expiry wake carries (contract §5): one line saying the watch EXPIRED before its
 * condition ever held, then the structured payload — `watchId`, `state`, `expiresAt` and the
 * `latestSnapshot` the expiring evaluation took — as JSON. An expired watch and its delivery's snapshot
 * never change, so every attempt writes the same bytes. As with a Match, a snapshot too large for one
 * turn is replaced by its size and where to read it.
 */
function watchExpiryTurnContent(watch: { id: string; expiresAt: Date }, expirySnapshot: Prisma.JsonValue): string {
  const snapshot = redactSnapshot(expirySnapshot);
  const expiresAt = watch.expiresAt.toISOString();
  const header = [
    `Orbit Watch ${watch.id} EXPIRED at ${expiresAt} without its condition ever holding.`,
    '',
    'This turn was queued by the watch, not typed by a person. The watch has ended and will not wake this session again. What its last evaluation saw:',
  ].join('\n');
  const render = (payload: Record<string, unknown>) => `${header}\n\n\`\`\`json\n${JSON.stringify(payload, null, 2)}\n\`\`\``;
  const base = { watchId: watch.id, state: 'EXPIRED', expiresAt };
  const whole = render({ ...base, latestSnapshot: snapshot });
  if (whole.length <= MAX_PROMPT_CHARS) return whole;
  return render({
    ...base,
    latestSnapshot: {
      evaluatedAt: snapshot.evaluatedAt,
      targets: snapshot.targets.length,
      omitted: `too large for one turn; GET /api/watches/${watch.id} returns it whole`,
    },
  });
}

/**
 * The message a revoked or unresolvable watch's wake carries (contract §3, §7): one line naming the state
 * the watch ended in and what that means, then the structured payload — `watchId` and `state` — as JSON,
 * and nothing else. No target and no snapshot: a REVOKED watch reports nothing it can no longer read, and
 * an UNRESOLVABLE watch's targets are all gone. Neither input ever changes, so every attempt writes the
 * same bytes.
 */
function watchEndTurnContent(watchId: string, end: BareWatchEnd): string {
  const header = [
    `Orbit Watch ${watchId} ended ${end}: ${WATCH_END_MEANING[end]}.`,
    '',
    'This turn was queued by the watch, not typed by a person. The watch has ended and will not wake this session again.',
  ].join('\n');
  return `${header}\n\n\`\`\`json\n${JSON.stringify({ watchId, state: end }, null, 2)}\n\`\`\``;
}

/** Failure text as a delivery stores and logs it: secrets replaced, cut to a thousand characters. */
function messageOf(error: unknown): string {
  return redactErrorText(error instanceof Error ? error.message : String(error));
}
