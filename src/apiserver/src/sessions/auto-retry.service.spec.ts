import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunStatus } from '@orbit/shared';
import { CONTINUE_MESSAGE, type PlanUsageSnapshot } from '@orbit/shared';
import { loopTicks, resetBackgroundLoopMetrics } from '../common/background-loop-metrics';
import { encryptSecret } from '../providers/provider-crypto';
import { QueueService } from '../queue/queue.service';
import { AutoRetryService, RetryClaimLost } from './auto-retry.service';
import { resumeBlockedRefusal } from './session-recovery';
import { retryRecords } from './session-request';
import type { SessionsService } from './sessions.service';
import { AUTO_RETRY_TURN_KEY_PREFIX } from './watch-turn-key';
import { turnStateOf, type TurnStateFacts } from './session-turn-state';

const NOW = new Date('2026-08-03T16:25:00Z');
const PAST = new Date('2026-08-03T16:20:00Z');
const FUTURE = '2026-08-03T21:20:00Z';

/** A runner snapshot whose 5-hour window is spent — the shape planUsageBlockedUntil reads. */
const stillBlocked = {
  provider: 'claude',
  fiveHour: { utilization: 100, resetsAt: FUTURE },
};

const POOL = 'work-pool';
// The pool members' keys are encrypted here and read by the claim's admission test; both only need
// the same secret.
process.env.PROVIDER_SECRET_KEY ??= 'auto-retry-service-spec';

/** An account pool member whose 5-hour window is spent until `resetsAt`. */
const spentUntil = (resetsAt: string): PlanUsageSnapshot => ({ fiveHour: { utilization: 100, resetsAt } });

/**
 * The claim service over `owner-1`'s account pool on POOL, one member per snapshot (null: that member
 * reports none). Only the pool's rows and the quota cache are stood in for.
 */
function poolQueue(members: Array<PlanUsageSnapshot | null>): QueueService {
  // Each one a subscription the pool admits: a claim chooses from no other kind (isPoolCandidate).
  const rows = members.map((usage, i) => ({
    id: `member-${i}`,
    slug: `anthropic-${i}`,
    enabled: true,
    ownerId: 'owner-1',
    runtime: 'claude',
    baseUrl: 'https://api.anthropic.com',
    apiKeyEnc: encryptSecret(`sk-ant-oat01-member-${i}`),
    usage,
  }));
  const prisma = {
    providerPool: {
      findFirst: async ({ where }: { where: { slug: string; ownerId: string } }) =>
        where.slug === POOL && where.ownerId === 'owner-1'
          ? { engine: 'claude', members: rows.map((provider) => ({ provider })) }
          : null,
    },
    // A Claude pool holds no ChatGPT account; the claim asks after them by pool id (migration 0371).
    poolCodexLogin: { findMany: async () => [] },
  };
  const planUsage = { snapshot: (row: (typeof rows)[number]) => row.usage, usageStanding: () => null };
  return new QueueService(prisma as never, {} as never, planUsage as never);
}

type SessionRow = Record<string, unknown>;

/** One branch of a `where`'s OR, against a fixture row.
 *
 *  A nested object is a to-one relation filter, which Prisma resolves as "the related row exists
 *  AND matches" — so a session with no task fails `{ task: { ... } }` rather than passing it
 *  vacuously. That is not a detail: it is exactly why the dispatch-hold veto needs its own
 *  `{ taskId: null }` branch, and a fake that let a missing relation through would report the
 *  predicate as working when it excluded every session that has no task at all. */
function matchesBranch(row: SessionRow, cond: Record<string, unknown>): boolean {
  return Object.entries(cond).every(([key, expected]) => {
    // A branch may hold its own OR or AND: the release module's failure filter is one such branch.
    if (key === 'OR') return (expected as Array<Record<string, unknown>>).some((c) => matchesBranch(row, c));
    if (key === 'AND') return (expected as Array<Record<string, unknown>>).every((c) => matchesBranch(row, c));
    return matchesField(row[key], expected);
  });
}

/** One field of a branch: a scalar, `{ not: value }` and `{ equals: value }` (either or both), `{ in }`, `{ notIn }`, or a to-one
 *  relation filter, nested as deep as the `where` goes (the cancelled-project veto reads `task.project.status`). */
function matchesField(actual: unknown, expected: unknown): boolean {
  if (expected !== null && typeof expected === 'object' && !(expected instanceof Date)) {
    if ('not' in expected || 'equals' in expected) {
      const filter = expected as { not?: unknown; equals?: unknown };
      if ('not' in filter && (actual ?? null) === filter.not) return false;
      return !('equals' in filter) || (actual ?? null) === filter.equals;
    }
    if ('in' in expected) return (expected as { in: unknown[] }).in.includes(actual ?? null);
    // A parked row's turn-state filter reads a row with no turn state by its stored word (session-turn-state.ts).
    if ('notIn' in expected) return !(expected as { notIn: unknown[] }).notIn.includes(actual ?? null);
    const related = actual as Record<string, unknown> | null | undefined;
    if (!related) return false;
    return Object.entries(expected as Record<string, unknown>)
      .every(([k, v]) => matchesField(related[k], v));
  }
  return (actual ?? null) === expected;
}

/** Every `AND` clause of a `where`, each a branch of its own (most of them an OR of branches). The
 *  dispatch-hold veto rides here, and so does the parked state a compare-and-set asks again, so a fake
 *  that read only the top-level OR would report a paused session as due and see nothing at all. */
function matchesAnd(row: SessionRow, clauses: Array<Record<string, unknown>>): boolean {
  return clauses.every((clause) => matchesBranch(row, clause));
}

function makeService(
  rows: SessionRow[],
  opts: {
    resume?: () => Promise<unknown>;
    events?: Array<{ type: string; payload: unknown; turnId?: string; seq?: number }>;
    /**
     * §13.1 AG6: the task ids the owner-scoped EXISTS would return for this batch. Modelled as the
     * ANSWER rather than as child rows, because the whole point of that query is that the predicate
     * lives in SQL — a fixture that re-derived it here would be asserting against its own copy.
     */
    aggregateParentIds?: string[];
    /** Runs AFTER the sweep's due read and BEFORE anything it writes: the race, expressed once. */
    afterRead?: () => void;
    /** What the locked settle raises instead of running — the lock-contention shapes. */
    settleThrows?: unknown;
    /**
     * Whether the task is STILL an owner-scoped aggregate parent at the moment the conditional
     * settle runs — which is a different question from what the batch snapshot said, and the
     * difference is the whole point of that write being conditional. Defaults to agreeing with
     * `aggregateParentIds`; set it to false to model the release directions (policy back to MANUAL,
     * the last same-owner child deleted) landing in between.
     */
    aggregateAtSettle?: boolean;
    /**
     * The row's role as the LOCKED re-read sees it, when that differs from what the due snapshot
     * carried — i.e. a demotion to a salvage conversation committing in between.
     */
    startsTaskWorkAtSettle?: boolean;
    /**
     * The session's attachment rows, in the state the failure left them: each one stamped with
     * the turn it was sent on. The retry copies these, so a fake that only counted them could
     * not see the thing this exists for — which bytes reached the new turn.
     */
    attachments?: Array<Record<string, unknown>>;
    /** The id of the seeded first turn, when the fixture has one (the prompt's own uploads). */
    seedTurnId?: string;
    /** A seq-1 opening message turn filed without `initial-` (such as a wiki or Drive chat opening). */
    seq1OpeningTurn?: { id: string; content: string; clientTurnId?: string };
    /** Original, pre-delivery text keyed by conversation turn id. */
    turnContents?: Record<string, string | null>;
    /** Routing/receipt metadata for durable turns; omitted rows are ordinary messages. */
    turnMetadata?: Record<string, {
      /** Defaults to the turn's own id, which is no producer's prefix. */
      clientTurnId?: string;
      kind?: string;
      sendIntent?: string | null;
      targetTurnId?: string | null;
      deliveryStatus?: string | null;
      /** The session that sent it, when it is another session's message; omitted rows have none. */
      senderSessionId?: string | null;
    }>;
    /** What the commit-race branch re-reads for this session AFTER a refused resume. */
    raceReadRow?: {
      terminalReason: string | null; supersededByTaskId: string | null;
      subjectTerminalReason: string | null; subjectSupersededByTaskId: string | null;
      completionPolicy: string; hasDirectChildren: boolean; startsTaskWork: boolean;
    };
    /** `owner-1`'s account pool on POOL, one member per snapshot (null: that member reports none). */
    pool?: Array<PlanUsageSnapshot | null>;
  } = {},
) {
  const updates: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = [];
  const resumed: Array<{ id: string; content: string }> = [];
  // Kept apart from `resumed` so every assertion above stays a statement about the message.
  const resumedAttachments: string[][] = [];
  // …and so is what else each re-send was handed: the key it went under, and resume()'s options.
  const resumedWith: Array<{ clientTurnId: string; opts: unknown }> = [];
  const attachments = (opts.attachments ?? []).map((a) => ({ ...a }));
  let copied = 0;
  const prisma = {
    // The only raw query this service makes is §13.1 AG6's batch EXISTS.
    // §13.1 AG6's settles run inside a transaction that locks the task first, so the fake models
    // the same two steps: what the LOCKED re-read of the task says, and then the conditional write.
    // `aggregateAtSettle` is what that re-read answers — set it to false to model a release
    // direction committing between the batch snapshot and the lock.
    // §13.1 AG6's settles run inside a transaction that walks project -> task -> session, locking
    // each with NOWAIT and re-reading everything the compare-and-set depends on. The fake models
    // that walk: `aggregateAtSettle` is what the LOCKED task read answers (set it to false to model
    // a release direction committing in between), and the session read answers from the live row,
    // so a demotion or a re-arm applied to the fixture is seen exactly where production would.
    $transaction: async (
      run: (tx: {
        $queryRaw: (q: unknown, ...v: unknown[]) => Promise<unknown[]>;
        $executeRaw: (q: unknown, ...v: unknown[]) => Promise<number>;
      }) => Promise<number>,
    ) => {
      if (opts.settleThrows) throw opts.settleThrows;
      return run({
      $queryRaw: async (query: unknown) => {
        const text = String((query as { text?: string }).text ?? '');
        if (text.includes('FROM "project"')) return [{}];
        if (text.includes('FROM "session"')) {
          const row = rows.find((r) => r.taskId != null);
          return row ? [{
            taskId: row.taskId,
            startsTaskWork: opts.startsTaskWorkAtSettle ?? row.startsTaskWork,
            // Where the row stands, as the locked read selects it: released or held, and its turn state.
            released: row.finishedAt != null,
            turnState: turnStateOf(row as unknown as TurnStateFacts),
            retryAt: row.retryAt, retryAttempts: row.retryAttempts,
          }] : [];
        }
        const target = rows.find((r) => r.taskId != null);
        const stillAggregate = opts.aggregateAtSettle
          ?? (target?.taskId != null
            && (opts.aggregateParentIds ?? []).includes(target.taskId as string));
        // The scope read and the locked task read are the same shape here; `project_id` is null in
        // these fixtures, so the two agree by construction.
        return [{ projectId: null, aggregate: stillAggregate }];
      },
      $executeRaw: async (query: unknown) => {
        // `Prisma.sql` carries its own bindings on the object; a tagged-template call passes ONE
        // argument, so reading rest-args here silently sees nothing and every write becomes a no-op.
        const sql = query as { text?: string; values?: unknown[] };
        const text = String(sql.text ?? '');
        const bound = sql.values ?? [];
        const row = rows.find((r) => r.id === bound[bound.length - 1]);
        if (!row) return 0;
        if (text.includes('"retry_at" = NULL')) row.retryAt = null;
        else row.retryAttempts = bound[0] as number;
        return 1;
      },
      });
    },
    $queryRaw: async (query: unknown) => {
      // Two raw queries: §13.1 AG6's batch EXISTS over the due set, and the per-session re-read the
      // commit-race branch makes after a refused resume. Told apart by what they select.
      const text = String((query as { text?: string }).text ?? '');
      if (text.includes('subjectSupersededByTaskId')) return opts.raceReadRow ? [opts.raceReadRow] : [];
      return (opts.aggregateParentIds ?? []).map((id) => ({ id }));
    },
    session: {
      // Honour the selection predicate rather than returning everything: the regression this
      // service shipped was a `where` that matched none of the sessions it exists for, and a
      // fake that ignores `where` cannot see that. Only the status/cancel branches are
      // evaluated — `retryAt` deliberately is not, so a fixture can model a row that was armed
      // when the query ran and lost the claim before this sweep reached it.
      // A SNAPSHOT, not the live objects. The sweep decides from what it read here and writes
      // later; handing it the mutable rows would make every "somebody changed it in between" test
      // impossible to express, because the change would be visible to the read that preceded it.
      findMany: async (args: {
        where: {
          OR?: Array<Record<string, unknown>>;
          AND?: Array<{ OR?: Array<Record<string, unknown>> }>;
        };
      }) => {
        const snapshot = rows
          .filter((r) =>
            (args.where.OR ?? []).some((cond) => matchesBranch(r, cond))
            && matchesAnd(r, args.where.AND ?? []),
          )
          .map((r) => ({ ...r }));
        // The race lands here: after the sweep has read, before it has written anything.
        opts.afterRead?.();
        return snapshot;
      },

      updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        updates.push(args);
        // Honour the guards the service relies on: `retryAt: { not: null }` is the claim (a
        // fixture with retryAt null models a user message that already won it), and the parked
        // state in the AND list is the "nobody has taken over" gate the backoff path uses.
        const row = rows.find((r) => r.id === args.where.id);
        // Every field the service names is honoured, not just the two this fake used to look at.
        // A fake that ignored `retryAt`'s exact instant, the attempt count or the task/role could
        // not see the bug those clauses exist for: a claim landing on a row somebody re-armed,
        // re-pointed or demoted in between.
        const where = args.where as {
          retryAt?: { not: null } | Date | null;
          retryAttempts?: number; taskId?: string | null; startsTaskWork?: boolean;
          AND?: Array<Record<string, unknown>>;
        };
        const retryAtMatches = () => {
          if (where.retryAt === undefined) return true;
          if (where.retryAt === null) return row!.retryAt == null;
          if (where.retryAt instanceof Date) {
            return row!.retryAt instanceof Date
              && (row!.retryAt as Date).getTime() === where.retryAt.getTime();
          }
          return row!.retryAt != null;   // the `{ not: null }` spelling
        };
        const hit =
          !!row &&
          retryAtMatches() &&
          (where.retryAttempts === undefined || where.retryAttempts === row.retryAttempts) &&
          (where.taskId === undefined || where.taskId === (row.taskId ?? null)) &&
          (where.startsTaskWork === undefined || where.startsTaskWork === row.startsTaskWork) &&
          // ...and the AND clauses, which is where the dispatch-hold veto rides. A claim that
          // ignored them would let a pause landing between the due read and this write be
          // overtaken by a decision made a moment before it.
          matchesAnd(row!, where.AND ?? []);
        if (hit) Object.assign(row as object, args.data);
        return { count: hit ? 1 : 0 };
      },
      update: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        updates.push(args as never);
        const target = rows.find((r) => r.id === args.where.id);
        if (target) Object.assign(target, args.data);
        return {};
      },
      // The card's read (`retryMessage`): the session, owner-scoped.
      findFirst: async (args: { where: { id: string; ownerId: string } }) =>
        rows.find((r) => r.id === args.where.id && r.ownerId === args.where.ownerId) ?? null,
      // Whether the message re-sent is Orbit's (`wroteByOrbit`): a fixture's session opened by a person
      // unless it says the platform wrote its prompt.
      findUnique: async (args: { where: { id: string } }) => {
        const row = rows.find((r) => r.id === args.where.id);
        return row ? { promptByOrbit: false, ...row } : null;
      },
    },
    runEvent: {
      // Honour `where.type` and `take`: what stranded these sessions was reading a fixed
      // window of the stream's end, which on a long turn holds no user event at all. A fake
      // that hands back the user events regardless of what was asked for cannot see that.
      // `turnId` and `seq: { gt }` too, when asked: which turn a reply belongs to, and whether it
      // came after the message, is the whole question a failed background turn raises.
      findMany: async (args: {
        where: { type?: string; turnId?: string | null; seq?: { gt?: number } };
        take: number;
      }) => {
        const all: Array<{ type: string; payload: unknown; turnId?: string; seq?: number }> =
          opts.events ?? [{ type: 'user', payload: { text: 'the original message' } }];
        const { type, turnId, seq } = args.where;
        const matching = all.filter((e) =>
          (!type || e.type === type)
          && (turnId === undefined || (e.turnId ?? null) === turnId)
          && (seq?.gt === undefined || (e.seq ?? 0) > seq.gt));
        return matching.slice(-args.take).reverse();
      },
      // Whether the turn re-sent was cut by the owner's Update Now (`updateCutOf`): its interrupt with
      // `payload.reason`, matched by `where.payload.path/equals` as Prisma does.
      findFirst: async (args: { where: { type?: string; turnId?: string | null; payload?: { path: string[]; equals: unknown } } }) => {
        const all: Array<{ type: string; payload: unknown; turnId?: string; seq?: number }> =
          opts.events ?? [{ type: 'user', payload: { text: 'the original message' } }];
        const { type, turnId, payload } = args.where;
        const hit = all.filter((e) =>
          (!type || e.type === type)
          && (turnId === undefined || (e.turnId ?? null) === turnId)
          && (!payload || (e.payload as Record<string, unknown> | null)?.[payload.path[0]] === payload.equals)).at(-1);
        return hit ? { payload: hit.payload } : null;
      },
    },
    conversationTurn: {
      findMany: async (args: { where: { sessionId: string; id: { in: string[] } } }) =>
        Object.entries(opts.turnContents ?? {})
          .filter(([id]) => args.where.sessionId === 'session-1' && args.where.id.in.includes(id))
          .map(([id, content]) => {
            const metadata = opts.turnMetadata?.[id] ?? {};
            const targetTurnId = metadata.targetTurnId ?? null;
            const targetMetadata = targetTurnId ? opts.turnMetadata?.[targetTurnId] ?? {} : {};
            return {
              id,
              clientTurnId: metadata.clientTurnId ?? id,
              kind: metadata.kind ?? 'message',
              sendIntent: metadata.sendIntent ?? null,
              targetTurnId,
              deliveryStatus: metadata.deliveryStatus ?? null,
              content,
              senderSessionId: metadata.senderSessionId ?? null,
              targetTurn: targetTurnId && targetTurnId in (opts.turnContents ?? {})
                ? {
                    id: targetTurnId,
                    kind: targetMetadata.kind ?? 'message',
                    sendIntent: targetMetadata.sendIntent ?? null,
                    deliveryStatus: targetMetadata.deliveryStatus ?? null,
                    content: opts.turnContents?.[targetTurnId] ?? null,
                    senderSessionId: targetMetadata.senderSessionId ?? null,
                  }
                : null,
            };
          }),
      findUnique: async () => (opts.seedTurnId ? {
        id: opts.seedTurnId,
        content: 'opening prompt',
      } : null),
      // The latest message a runner took (`retryRecords`'s lost delivery), or a chat's seq-1 opening turn.
      findFirst: async (args?: { where?: { seq?: number } }) =>
        args?.where?.seq === 1 && opts.seq1OpeningTurn
          ? {
              id: opts.seq1OpeningTurn.id,
              content: opts.seq1OpeningTurn.content,
              clientTurnId: opts.seq1OpeningTurn.clientTurnId ?? opts.seq1OpeningTurn.id,
            }
          : null,
    },
    attachment: {
      // The turn scope is the whole question — "which images went with THIS message" — so the
      // fake answers it rather than handing back everything the session ever carried.
      findMany: async (args: { where: { sessionId: string; turnId?: string | null; expiredAt?: null } }) =>
        attachments.filter((a) =>
          a.sessionId === args.where.sessionId
          && (a.turnId ?? null) === (args.where.turnId ?? null)
          && (args.where.expiredAt !== null || (a.expiredAt ?? null) === null)),
      create: async (args: { data: Record<string, unknown> }) => {
        const copy = { id: `copy-${++copied}`, turnId: null, ...args.data };
        attachments.push(copy);
        return { id: copy.id };
      },
      deleteMany: async (args: { where: { id: { in: string[] }; turnId: null } }) => {
        const doomed = attachments.filter(
          (a) => args.where.id.in.includes(a.id as string) && a.turnId == null,
        );
        for (const d of doomed) attachments.splice(attachments.indexOf(d), 1);
        return { count: doomed.length };
      },
    },
  };
  const sessions = {
    resume: async (
      _owner: string,
      id: string,
      dto: { content: string; attachmentIds?: string[]; clientTurnId: string },
      resumeOpts?: unknown,
    ) => {
      if (opts.resume) await opts.resume();
      resumed.push({ id, content: dto.content });
      resumedAttachments.push(dto.attachmentIds ?? []);
      resumedWith.push({ clientTurnId: dto.clientTurnId, opts: resumeOpts });
      // What resume() does with them, so the copies a failed re-send must clean up are
      // distinguishable from the ones that became a turn's images.
      for (const attId of dto.attachmentIds ?? []) {
        const copy = attachments.find((a) => a.id === attId);
        if (copy) copy.turnId = 'turn-retry';
      }
      return { turnId: 't', seq: 1 };
    },
  } as unknown as SessionsService;
  // What the service told the world. A `final` STATUS carrying no `retryAt` is the settlement
  // signal — RealtimeService turns exactly that into the owner's push — so `settled` is derived
  // from the published events rather than from a second fake, which is what keeps this test
  // honest about the one rule both halves share.
  const published: Array<{ id: string; payload: Record<string, unknown> }> = [];
  const realtime = {
    publish: (id: string, event: { payload: Record<string, unknown> }) => {
      published.push({ id, payload: event.payload });
    },
    publishSessionUpdated: (id: string) => {
      published.push({ id, payload: {} });
    },
  };
  const settled = () =>
    published.filter((p) => p.payload.final && !p.payload.retryAt).map((p) => p.id);
  const service = new AutoRetryService(
    prisma as never,
    sessions,
    realtime as never,
    opts.pool ? poolQueue(opts.pool) : undefined,
  );
  return { service, updates, resumed, resumedAttachments, resumedWith, attachments, rows, published, settled };
}

function row(over: SessionRow = {}): SessionRow {
  return {
    id: 'session-1',
    ownerId: 'owner-1',
    provider: 'claude',
    prompt: 'opening prompt',
    numTurns: 3,
    retryAt: PAST,
    retryAttempts: 0,
    assignedRunnerId: 'runner-1',
    // A started session on a runner that is currently answering heartbeats — the shape
    // deriveSessionCapabilities needs to reach its runner-liveness branch at all. Left
    // incomplete these rows stop at NOT_STARTED, which silently skips that branch and
    // would let the runner-offline deferral pass every test without ever running.
    startedAt: PAST,
    runtimeSessionId: 'runtime-1',
    finishedAt: null,
    endReason: null,
    completedAt: null,
    deletedAt: null,
    cancelRequestedAt: null,
    assignedRunner: { planUsage: null, status: 'ONLINE', lastHeartbeatAt: NOW },
    status: RunStatus.AWAITING_INPUT,
    ...over,
    // A FAILED row is released by a failure, as every writer releases one: the release column set (at the sweep's own
    // instant unless the case says when, so the offline wait has spent nothing) and the failure on its last turn,
    //. The rest are held.
    ...(over.status === RunStatus.FAILED
      ? {
          finishedAt: over.finishedAt !== undefined ? over.finishedAt : NOW,
          lastTurnOutcome: over.lastTurnOutcome !== undefined ? over.lastTurnOutcome : 'FAILED',
        }
      : {}),
  };
}

/** The same runner, three missed heartbeats ago — what a restart or a drain looks like. */
const offlineRunner = { planUsage: null, status: 'ONLINE', lastHeartbeatAt: PAST };

/**
 * The one hook a sweep's re-send hands `resume` in the slot the session-to-session doors charge from:
 * the claim's lease (§8 criteria 24 and 25). It lets through the claim this sweep wrote on `row`, refuses
 * any other, and writes nothing — the transaction it is handed holds the session read and nothing else,
 * so a charge would have nowhere to go.
 */
async function assertOnlyTheClaim(hook: unknown, claimed: SessionRow): Promise<void> {
  assert.equal(typeof hook, 'function', 'the re-send was written with no check on its claim');
  const check = hook as (tx: unknown) => Promise<void>;
  const holding = (retryClaimedAt: unknown) => ({ session: { findUnique: async () => ({ retryClaimedAt }) } });
  assert.ok(claimed.retryClaimedAt instanceof Date, 'the claim left no instant behind');
  await check(holding(claimed.retryClaimedAt));
  await assert.rejects(() => check(holding(null)), RetryClaimLost, 'a claim taken back was written over');
  await assert.rejects(() => check(holding(new Date(0))), RetryClaimLost, 'another claim was written over');
}

test('re-sends the last user message once the quota is back', async () => {
  const { service, resumed } = makeService([row()]);
  await service.sweep(NOW);
  assert.deepEqual(resumed, [{ id: 'session-1', content: 'the original message' }]);
});

// Either failure can settle the run FAILED with cancelRequestedAt set — turn-complete reclaims
// the runner slot that way — so this, not AWAITING_INPUT, is the state most armed retries are
// actually sitting in. A sweep that also demands cancelRequestedAt: null finds none of them.
test('retries a session the failure settled FAILED', async () => {
  const { service, resumed } = makeService([
    row({ status: RunStatus.FAILED, cancelRequestedAt: PAST }),
  ]);
  await service.sweep(NOW);
  assert.deepEqual(resumed, [{ id: 'session-1', content: 'the original message' }]);
});

test('backs off a FAILED session instead of stranding it', async () => {
  const { service, rows } = makeService([row({ status: RunStatus.FAILED, cancelRequestedAt: PAST })], {
    resume: async () => {
      throw new Error('runner offline');
    },
  });
  await service.sweep(NOW);
  assert.equal(rows[0].retryAttempts, 1);
  assert.deepEqual(
    rows[0].retryAt,
    new Date(NOW.getTime() + 2 * 60_000),
    're-armed under the status it was parked in, not one it can never satisfy',
  );
});

test('skips an idle session that is being torn down', async () => {
  const { service, resumed } = makeService([row({ cancelRequestedAt: PAST })]);
  await service.sweep(NOW);
  assert.deepEqual(resumed, [], 'its owner asked for it to end; do not start a turn behind that');
});

test('leaves a live session alone', async () => {
  const { service, resumed } = makeService([row({ turnState: 'IN_FLIGHT', status: RunStatus.RUNNING })]);
  await service.sweep(NOW);
  assert.deepEqual(resumed, [], 'it is already working; nothing is waiting on us');
});

test('defers without spending an attempt while the snapshot still reports the quota spent', async () => {
  const { service, resumed, rows } = makeService([
    row({ assignedRunner: { planUsage: stillBlocked } }),
  ]);
  await service.sweep(NOW);
  assert.deepEqual(resumed, [], 'must not burn a turn against a quota known to be spent');
  assert.equal(rows[0].retryAttempts, 0, 'a deferral is not a failed attempt');
  assert.deepEqual(rows[0].retryAt, new Date(FUTURE), 're-armed for the reported reset');
});

test("a Codex session waits on the quota of the account its workspace runs on, never on Default's for another", async () => {
  // One runner, two Codex accounts: Default's 5-hour window spent, Work's with room.
  const workHome = '/root/.orbit/codex-accounts/3fa91c2e';
  const runner = {
    planUsage: {
      provider: 'codex',
      primary: { utilization: 100, resetsAt: FUTURE },
      accounts: { '3fa91c2e': { provider: 'codex', primary: { utilization: 8, resetsAt: FUTURE } } },
    },
    engines: [
      {
        engine: 'codex',
        installed: true,
        auth: 'yes',
        accounts: [
          { id: 'default', home: '/root/.codex', codexHome: '/root/.codex', auth: 'yes' },
          { id: '3fa91c2e', name: 'Work', home: workHome, codexHome: workHome, auth: 'yes' },
        ],
      },
    ],
    status: 'ONLINE',
    lastHeartbeatAt: NOW,
  };

  const onWork = makeService([
    row({ provider: 'codex', assignedRunner: runner, workspace: { env: { CODEX_HOME: workHome } } }),
  ]);
  await onWork.service.sweep(NOW);
  assert.deepEqual(onWork.resumed, [{ id: 'session-1', content: 'the original message' }], "Default's spent quota holds nothing on Work");

  const onDefault = makeService([row({ provider: 'codex', assignedRunner: runner, workspace: { env: null } })]);
  await onDefault.service.sweep(NOW);
  assert.deepEqual(onDefault.resumed, [], 'a run on Default still waits for Default');
  assert.deepEqual(onDefault.rows[0].retryAt, new Date(FUTURE));

  // A workspace that picked Work runs there, as dispatch runs it; a pick this runner does not
  // report runs on Default.
  const picked = makeService([
    row({ provider: 'codex', assignedRunner: runner, workspace: { env: null, codexAccount: '3fa91c2e' } }),
  ]);
  await picked.service.sweep(NOW);
  assert.deepEqual(picked.resumed, [{ id: 'session-1', content: 'the original message' }], 'nor on a workspace that picked Work');
  const gone = makeService([
    row({ provider: 'codex', assignedRunner: runner, workspace: { env: null, codexAccount: 'c0ffee42' } }),
  ]);
  await gone.service.sweep(NOW);
  assert.deepEqual(gone.resumed, [], 'a pick the runner does not report waits for Default');

  // An account picked for the session itself is the one it runs on, whatever its workspace picked.
  const sessionOnWork = makeService([
    row({ provider: 'codex', assignedRunner: runner, codexAccount: '3fa91c2e', workspace: { env: null, codexAccount: null } }),
  ]);
  await sessionOnWork.service.sweep(NOW);
  assert.deepEqual(sessionOnWork.resumed, [{ id: 'session-1', content: 'the original message' }], 'nor on a session that picked Work');
  const sessionOnDefault = makeService([
    row({ provider: 'codex', assignedRunner: runner, codexAccount: 'default', workspace: { env: null, codexAccount: '3fa91c2e' } }),
  ]);
  await sessionOnDefault.service.sweep(NOW);
  assert.deepEqual(sessionOnDefault.resumed, [], 'a session that picked Default waits for Default on a workspace set to Work');
});

test("a Claude session waits on the quota of the Claude account its workspace picked, never on Default's", async () => {
  // One runner, two Claude accounts: Default's 5-hour window spent, Work's with room.
  const workHome = '/root/.orbit/claude-accounts/3fa91c2e';
  const runner = {
    planUsage: {
      claude: {
        provider: 'claude',
        fiveHour: { utilization: 100, resetsAt: FUTURE },
        accounts: { '3fa91c2e': { provider: 'claude', fiveHour: { utilization: 8, resetsAt: FUTURE } } },
      },
    },
    engines: [
      {
        engine: 'claude',
        installed: true,
        auth: 'yes',
        accounts: [
          { id: 'default', home: '/root/.claude', auth: 'yes' },
          { id: '3fa91c2e', name: 'Work', home: workHome, auth: 'yes' },
        ],
      },
    ],
    status: 'ONLINE',
    lastHeartbeatAt: NOW,
  };

  const onWork = makeService([
    row({ provider: 'claude', assignedRunner: runner, workspace: { env: null, codexAccount: null, claudeAccount: '3fa91c2e' } }),
  ]);
  await onWork.service.sweep(NOW);
  assert.deepEqual(onWork.resumed, [{ id: 'session-1', content: 'the original message' }], "Default's spent quota holds nothing on Work");

  const onDefault = makeService([
    row({ provider: 'claude', assignedRunner: runner, workspace: { env: null, codexAccount: null, claudeAccount: null } }),
  ]);
  await onDefault.service.sweep(NOW);
  assert.deepEqual(onDefault.resumed, [], 'a run on Default still waits for Default');
  assert.deepEqual(onDefault.rows[0].retryAt, new Date(FUTURE));
});

test("a Claude session on Automatic goes as soon as another of its runner's accounts has room, not at its own reset", async () => {
  // 2026-10-08 on HPC, in miniature: the week of the account the session ran on is spent for days,
  // while another account's 5 hours come back within the hour.
  const workHome = '/root/.orbit/claude-accounts/3fa91c2e';
  const SOONER = '2026-08-03T17:00:00Z';
  const runner = (workUsed: number, capabilities = ['claude-account-move/v1']) => ({
    planUsage: {
      claude: {
        provider: 'claude',
        sevenDay: { utilization: 100, resetsAt: FUTURE },
        accounts: { '3fa91c2e': { provider: 'claude', fiveHour: { utilization: workUsed, resetsAt: SOONER } } },
      },
    },
    engines: [
      {
        engine: 'claude',
        installed: true,
        auth: 'yes',
        accounts: [
          { id: 'default', home: '/root/.claude', auth: 'yes' },
          { id: '3fa91c2e', name: 'Work', home: workHome, auth: 'yes' },
        ],
      },
    ],
    capabilities,
    status: 'ONLINE',
    lastHeartbeatAt: NOW,
  });
  const onDefault = (over: SessionRow) => row({
    provider: 'claude',
    providerBuiltin: true,
    claudeAccount: 'default',
    claudeAccountPinned: false,
    workspace: { env: null, codexAccount: null, claudeAccount: null },
    ...over,
  });

  // Work has room: re-sent now, and its dispatch moves it there.
  const room = makeService([onDefault({ assignedRunner: runner(8) })]);
  await room.service.sweep(NOW);
  assert.deepEqual(room.resumed, [{ id: 'session-1', content: 'the original message' }], 'it waited out its own week beside an account with room');

  // Work spent too: re-armed for the first account to come back, spending no attempt.
  const spent = makeService([onDefault({ assignedRunner: runner(100) })]);
  await spent.service.sweep(NOW);
  assert.deepEqual(spent.resumed, []);
  assert.deepEqual(spent.rows[0].retryAt, new Date(SOONER), "armed for its own account's reset, after another's");
  assert.equal(spent.rows[0].retryAttempts, 0, 'a deferral is not a failed attempt');

  // Pinned by hand, on a workspace that picked its account, or on a runner that cannot carry the
  // conversation to another account: its own account's reset, as before.
  for (const [what, over] of [
    ['pinned', { claudeAccountPinned: true, assignedRunner: runner(8) }],
    ['workspace pick', { claudeAccount: null, workspace: { env: null, codexAccount: null, claudeAccount: 'default' }, assignedRunner: runner(8) }],
    ['runner that cannot move it', { assignedRunner: runner(8, []) }],
  ] as const) {
    const held = makeService([onDefault(over)]);
    await held.service.sweep(NOW);
    assert.deepEqual(held.resumed, [], what);
    assert.deepEqual(held.rows[0].retryAt, new Date(FUTURE), what);
  }
});

// The reaper arms these: it finalized the session as 'runner offline' mid-turn. Waiting for
// that runner is the whole retry, so it must not look like the five-strikes dispatch backoff —
// a runner that takes four minutes to come back would otherwise exhaust the attempts and hand
// the session to the user having never once tried it.
test('waits for an offline runner without spending an attempt', async () => {
  const { service, resumed, rows } = makeService([
    row({ status: RunStatus.FAILED, finishedAt: NOW, cancelRequestedAt: PAST, assignedRunner: offlineRunner }),
  ]);
  await service.sweep(NOW);
  assert.deepEqual(resumed, [], 'resume() would only refuse it as RUNNER_OFFLINE');
  assert.equal(rows[0].retryAttempts, 0, 'still rebooting is not a failed attempt');
  assert.deepEqual(
    rows[0].retryAt,
    new Date(NOW.getTime() + 30_000),
    're-armed for the next sweep, which is what makes this a wait rather than a backoff',
  );
});

test('re-sends as soon as the runner is answering heartbeats again', async () => {
  const { service, resumed } = makeService([
    row({ status: RunStatus.FAILED, cancelRequestedAt: PAST, finishedAt: PAST }),
  ]);
  await service.sweep(NOW);
  assert.deepEqual(
    resumed,
    [{ id: 'session-1', content: 'the original message' }],
    'the runner came back, so the turn it killed goes out again on its own',
  );
});

test('gives up on a runner that never comes back', async () => {
  const { service, resumed, rows } = makeService([
    row({
      status: RunStatus.FAILED,
      cancelRequestedAt: PAST,
      assignedRunner: offlineRunner,
      finishedAt: new Date('2026-08-03T15:50:00Z'),
    }),
  ]);
  await service.sweep(NOW);
  assert.deepEqual(resumed, []);
  assert.equal(rows[0].retryAt, null, 'a machine down this long is not coming back on its own');
});

test('releases one session per (runner, provider) per sweep', async () => {
  const { service, resumed } = makeService([
    row({ id: 'a' }),
    row({ id: 'b' }),
    row({ id: 'c', assignedRunnerId: 'runner-2' }),
    row({ id: 'd', provider: 'codex' }),
  ]);
  await service.sweep(NOW);
  assert.deepEqual(
    resumed.map((r) => r.id).sort(),
    ['a', 'c', 'd'],
    'b shares a provider with a and waits for the next sweep',
  );
});

test('hands back to the user once the attempts are spent', async () => {
  const { service, resumed, rows, published, settled } = makeService([
    row({ status: RunStatus.FAILED, retryAttempts: 5 }),
  ]);
  await service.sweep(NOW);
  assert.deepEqual(resumed, []);
  assert.equal(rows[0].retryAt, null, 'disarmed');
  // Giving up moves no status, so this is the only moment the failure becomes the outcome —
  // the clients stop drawing "Retrying" and the owner is told, both off this one event.
  assert.deepEqual(published, [
    { id: 'session-1', payload: { status: RunStatus.FAILED, final: true } },
  ]);
  assert.deepEqual(settled(), ['session-1']);
});

test('a quota-parked session that gives up announces no failure', async () => {
  // AWAITING_INPUT is a session that idled, not one that failed: there is no outcome to settle
  // and nothing terminal to declare, only a card that lost its countdown.
  const { service, rows, published, settled } = makeService([
    row({ status: RunStatus.AWAITING_INPUT, retryAttempts: 5 }),
  ]);
  await service.sweep(NOW);
  assert.equal(rows[0].retryAt, null, 'disarmed');
  assert.deepEqual(published, [{ id: 'session-1', payload: {} }], 'a plain list refresh');
  assert.deepEqual(settled(), []);
});

test('spends an attempt on every dispatch, so a repeating failure runs out', async () => {
  // The count is reset only by a reply that is no longer one of these failures (on ingestion).
  // Refunding it here would restart the backoff after every retry and loop forever.
  const { service, rows } = makeService([row({ retryAttempts: 2 })]);
  await service.sweep(NOW);
  assert.equal(rows[0].retryAttempts, 3);
});

test('backs off and stays armed when the resume itself fails', async () => {
  const { service, rows } = makeService([row()], {
    resume: async () => {
      throw new Error('runner offline');
    },
  });
  await service.sweep(NOW);
  assert.equal(rows[0].retryAttempts, 1);
  assert.deepEqual(
    rows[0].retryAt,
    new Date(NOW.getTime() + 2 * 60_000),
    'first backoff step, measured from the sweep',
  );
});

test('a session with nothing of anybody’s to re-send is continued, not re-sent', async () => {
  // No records at all: nothing of the person's, and no reply or confirmation turn of the failure's
  // own kind either. The continue is the one turn this sweep writes for nobody (CONTINUE_MESSAGE,
  // @orbit/shared) — it is sent on the arm the card carries, whose switch states the sentence and is
  // the whole opt-out, and leaving the session parked instead is what threw away the conversation.
  const { service, resumed, rows } = makeService([row({ numTurns: 3 })], { events: [] });
  await service.sweep(NOW);
  assert.deepEqual(resumed, [{ id: 'session-1', content: CONTINUE_MESSAGE }],
    'the session was left sitting instead of being picked back up');
  assert.equal(rows[0].retryAt, null);
});

// The message a retry re-sends sits behind everything the workspace did in response to it. Two
// real sessions were disarmed as "nothing to re-send" at the moment their quota came back,
// with the user's message 400+ events up the stream — while the transcript card, which reads
// the whole stream, went on offering to re-send exactly that message.
test('finds the user message behind a long turn', async () => {
  const buried = [
    { type: 'user' as const, payload: { text: 'the original message' } },
    ...Array.from({ length: 500 }, () => ({ type: 'tool_use' as const, payload: { name: 'Bash' } })),
    { type: 'assistant' as const, payload: { text: "You've hit your session limit" } },
  ];
  const { service, resumed } = makeService([row()], { events: buried });
  await service.sweep(NOW);
  assert.deepEqual(resumed, [{ id: 'session-1', content: 'the original message' }]);
});

test('re-sends durable user text instead of runner-appended delivery context', async () => {
  const expanded = `look at #FineWeb

<referenced-list id="list-1">
  generated list state
</referenced-list>

<orbit_project_coordinator_context>
  generated coordinator role
</orbit_project_coordinator_context>`;
  const { service, resumed } = makeService([row()], {
    events: [{ type: 'user', payload: { text: expanded }, turnId: 'turn-9' }],
    turnContents: { 'turn-9': 'look at #FineWeb' },
  });

  await service.sweep(NOW);

  assert.deepEqual(resumed, [{ id: 'session-1', content: 'look at #FineWeb' }]);
});

test('an armed failed retry follows the latest CURRENT_WORK USER back to its target executable', async () => {
  const { service, resumed } = makeService([row({ status: RunStatus.FAILED })], {
    // Model the target USER falling outside the bounded event read: the newest event is the
    // adjustment itself, but its exact durable target still identifies what actually failed.
    events: [{
      type: 'user',
      payload: { text: 'adjustment that must never become a new turn', delivery: 'acknowledged' },
      turnId: 'current-work-9',
    }],
    turnContents: {
      'target-message-8': 'the original executable request',
      'current-work-9': 'adjustment that must never become a new turn',
    },
    turnMetadata: {
      'target-message-8': { kind: 'message', sendIntent: 'NEXT_TURN' },
      'current-work-9': {
        kind: 'steer',
        sendIntent: 'CURRENT_WORK',
        targetTurnId: 'target-message-8',
        deliveryStatus: 'FAILED',
      },
    },
  });

  await service.sweep(NOW);

  assert.deepEqual(resumed, [{ id: 'session-1', content: 'the original executable request' }]);
});

// docs/session-request-reply-contract.md §2.1: another session's message is still that session's when
// the sweep re-sends it — delivered without its sender it reads as the account owner's — and the
// re-send is the platform's: charged neither against the pair's hour nor as a steer.
test('a re-send of another session’s message keeps its sender and is charged to nobody', async () => {
  const { service, resumed, resumedWith, rows } = makeService([row()], {
    events: [{ type: 'user', payload: { text: 'echo with the block appended' }, turnId: 'message-7' }],
    turnContents: { 'message-7': 'please review the migration' },
    turnMetadata: { 'message-7': { senderSessionId: 'sender-session-1' } },
  });
  await service.sweep(NOW);
  assert.deepEqual(resumed, [{ id: 'session-1', content: 'please review the migration' }]);
  // The sender — and in `participateSendTransaction`, the slot both charges ride in for the
  // session-to-session doors, nothing but the claim's own check, which writes nothing.
  const [opts] = resumedWith.map((call) => call.opts as {
    senderSessionId?: string;
    participateSendTransaction?: unknown;
    onTurnWritten?: (tx: unknown, turn: { id: string }) => Promise<void>;
  });
  assert.equal(opts.senderSessionId, 'sender-session-1');
  await assertOnlyTheClaim(opts.participateSendTransaction, rows[0]);
  // ...and the request those words were, if they were one, moves onto the turn the re-send writes
  // (§8 criterion 14): one update of the request on the turn re-sent, in that turn's transaction.
  const moved: unknown[] = [];
  await opts.onTurnWritten?.({
    sessionRequest: { updateMany: async (args: unknown) => { moved.push(args); return { count: 1 }; } },
  }, { id: 'resent-turn' });
  assert.deepEqual(moved, [{ where: { toSessionId: 'session-1', turnId: 'message-7' }, data: { turnId: 'resent-turn' } }]);
  // Under the platform's own key, which the pair's hourly count leaves out.
  assert.ok(resumedWith[0].clientTurnId.startsWith(AUTO_RETRY_TURN_KEY_PREFIX), resumedWith[0].clientTurnId);
});

test('the owner’s message is re-sent with no sender, under the same platform key', async () => {
  const { service, resumedWith, rows } = makeService([row()], {
    events: [{ type: 'user', payload: { text: 'the original message' }, turnId: 'message-7' }],
    turnContents: { 'message-7': 'the original message' },
  });
  await service.sweep(NOW);
  // Nothing beside the words but the claim's own check: no sender, nothing riding on the turn.
  assert.deepEqual(resumedWith.map((call) => Object.keys(call.opts as object)), [['participateSendTransaction']]);
  await assertOnlyTheClaim((resumedWith[0].opts as { participateSendTransaction?: unknown }).participateSendTransaction, rows[0]);
  assert.ok(resumedWith[0].clientTurnId.startsWith(AUTO_RETRY_TURN_KEY_PREFIX), resumedWith[0].clientTurnId);
});

test('the sender re-sent is the sender of the words re-sent, not of the steer that pointed at them', async () => {
  // Another session's CURRENT_WORK steer into the owner's message failed delivery; the retry re-sends
  // the owner's message, so it goes as the owner's.
  const { service, resumed, resumedWith } = makeService([row()], {
    events: [{ type: 'user', payload: { text: 'a steer from elsewhere' }, turnId: 'current-work-9' }],
    turnContents: {
      'target-message-8': 'the owner’s request',
      'current-work-9': 'a steer from elsewhere',
    },
    turnMetadata: {
      'target-message-8': { kind: 'message', sendIntent: 'NEXT_TURN' },
      'current-work-9': {
        kind: 'steer', sendIntent: 'CURRENT_WORK', targetTurnId: 'target-message-8', deliveryStatus: 'FAILED',
        senderSessionId: 'sender-session-1',
      },
    },
  });
  await service.sweep(NOW);
  assert.deepEqual(resumed, [{ id: 'session-1', content: 'the owner’s request' }]);
  assert.deepEqual(resumedWith.map((call) => Object.keys(call.opts as object)), [['participateSendTransaction']]);
});

test('a failed background job wake continues the session, never the message before it', async () => {
  // The wake turn carries no words (runner-api/background-job-wake.ts); its echo is the control
  // plane's note. The only thing that tells it from a turn the person sent with no words is its id.
  const block = '<background-job-wake>\n  bgj_0123456789ab｜watch｜gh run watch 42｜ended｜failed｜exit code 1\n</background-job-wake>';
  const failedAfter = (newestClientTurnId: string) => makeService([row({ status: RunStatus.FAILED })], {
    events: [
      { type: 'user', payload: { text: 'run the deploy' }, turnId: 'message-4' },
      { type: 'user', payload: { text: block, controlPlaneNote: block }, turnId: 'turn-5' },
    ],
    turnContents: { 'message-4': 'run the deploy', 'turn-5': '' },
    turnMetadata: { 'turn-5': { clientTurnId: newestClientTurnId } },
  });

  const wake = failedAfter('bg-wake:bgj_0123456789ab:exit');
  await wake.service.sweep(NOW);
  assert.deepEqual(wake.resumed, [{ id: 'session-1', content: CONTINUE_MESSAGE }],
    'the retry of a failed wake stepped back to the message the person sent before it');

  // The paired positive: the same wordless turn, when it is no wake, steps back to that message.
  const wordless = failedAfter('0f6a9d4e-5b1c-4e2a-9d3f-7c8b6a5e4d21');
  await wordless.service.sweep(NOW);
  assert.deepEqual(wordless.resumed, [{ id: 'session-1', content: 'run the deploy' }]);
});

// Production, 2026-09-25: a workflow finished while the session sat answered, the turn Claude Code
// started for its notification hit a 429, and the retry re-sent the person's already-answered
// message four times over 25 minutes. A turn nobody sent carries no turn id on its events.
test('a background turn failing after the person was answered continues rather than re-sending', async () => {
  const RATE_LIMITED =
    "API Error: Request rejected (429) · This request would exceed your account's rate limit.";
  const afterAnswer = (answer: string) => makeService([row()], {
    events: [
      { type: 'user', payload: { text: 'the question' }, turnId: 'turn-4', seq: 10 },
      { type: 'assistant', payload: { text: 'a sub-agent report', parentToolUseId: 'toolu_a' }, turnId: 'turn-4', seq: 15 },
      { type: 'assistant', payload: { text: answer }, turnId: 'turn-4', seq: 20 },
      // The workflow's notification turn, and a background sub-agent still talking after it.
      { type: 'assistant', payload: { text: RATE_LIMITED }, seq: 30 },
      { type: 'assistant', payload: { text: 'still reading files', parentToolUseId: 'toolu_a' }, seq: 40 },
    ],
    turnContents: { 'turn-4': 'the question' },
  });

  const answered = afterAnswer('Here is the review.');
  await answered.service.sweep(NOW);
  assert.deepEqual(answered.resumed, [{ id: 'session-1', content: CONTINUE_MESSAGE }],
    'the retry re-sent a message its own turn had answered');
  assert.equal(answered.rows[0].retryAt, null, 'the claimed retry was not cleared');
  assert.deepEqual(await answered.service.retryMessage('owner-1', 'session-1'),
    { text: '', displayPrompt: '', turnId: null, nothingToResend: true },
    'the card must be told to offer Continue rather than a dead Retry');

  // The paired positive: the message's own turn died on the quota, so it is still owed its retry
  // however many background turns failed after it.
  const unanswered = afterAnswer("You've hit your session limit · resets 6:20pm (Europe/Berlin)");
  await unanswered.service.sweep(NOW);
  assert.deepEqual(unanswered.resumed, [{ id: 'session-1', content: 'the question' }]);
});

test('falls back to the opening prompt when the very first turn hit the limit', async () => {
  const { service, resumed } = makeService([row({ numTurns: 0 })], { events: [] });
  await service.sweep(NOW);
  assert.deepEqual(resumed, [{ id: 'session-1', content: 'opening prompt' }]);
});

/** One image as the killed turn left it: stamped with the turn it was sent on. */
function image(over: Record<string, unknown> = {}) {
  return {
    id: 'att-1',
    ownerId: 'owner-1',
    sessionId: 'session-1',
    turnId: 'turn-9',
    mimeType: 'image/png',
    sizeBytes: 3,
    fileName: 'shot.png',
    data: Uint8Array.from([1, 2, 3]),
    createdAt: PAST,
    ...over,
  };
}

// The retry re-sent the words alone, so the agent answered about a screenshot it had never been
// shown — and the transcript showed a second bubble of the same sentence with the picture gone.
test('re-sends the images that went with the message', async () => {
  const { service, resumed, resumedAttachments, attachments } = makeService([row()], {
    events: [{ type: 'user', payload: { text: 'the original message' }, turnId: 'turn-9' }],
    attachments: [image()],
  });
  await service.sweep(NOW);
  assert.deepEqual(resumed, [{ id: 'session-1', content: 'the original message' }]);
  assert.deepEqual(resumedAttachments, [['copy-1']]);
  const copy = attachments.find((a) => a.id === 'copy-1')!;
  assert.deepEqual(copy.data, Uint8Array.from([1, 2, 3]), 'the bytes, not a reference to a row');
  assert.equal(copy.fileName, 'shot.png');
  assert.equal(copy.sessionId, 'session-1');
  assert.equal(
    attachments.find((a) => a.id === 'att-1')!.turnId,
    'turn-9',
    'a copy, never a re-point: the attempt that failed keeps the image in its own bubble',
  );
});

// A message is text AND what was sent with it. An image-only turn carries no text, so the words
// come from further back — and taking the newest turn's images would re-send a pairing the
// person never wrote.
test('takes the images from the turn its text came from', async () => {
  const { service, resumedAttachments, attachments } = makeService([row()], {
    events: [
      {
        type: 'user',
        payload: { text: 'the original message\n\n<orbit_project_coordinator_context>\nrole\n</orbit_project_coordinator_context>' },
        turnId: 'turn-8',
      },
      {
        type: 'user',
        payload: { text: '\n\n<orbit_project_coordinator_context>\nrole\n</orbit_project_coordinator_context>' },
        turnId: 'turn-9',
      },
    ],
    turnContents: { 'turn-8': 'the original message', 'turn-9': '' },
    attachments: [
      image({ id: 'att-8', turnId: 'turn-8', fileName: 'asked-about.png' }),
      image({ id: 'att-9', turnId: 'turn-9', fileName: 'sent-later.png' }),
    ],
  });
  await service.sweep(NOW);
  const sent = resumedAttachments[0].map(
    (id) => attachments.find((a) => a.id === id)!.fileName,
  );
  assert.deepEqual(sent, ['asked-about.png']);
});

test('leaves no copies behind when the re-send fails', async () => {
  const { service, attachments, rows } = makeService([row()], {
    events: [{ type: 'user', payload: { text: 'the original message' }, turnId: 'turn-9' }],
    attachments: [image()],
    resume: async () => {
      throw new Error('runner offline');
    },
  });
  await service.sweep(NOW);
  assert.deepEqual(
    attachments.map((a) => a.id),
    ['att-1'],
    'nothing was re-sent, so the copies made for it are bytes with no bubble',
  );
  assert.equal(rows[0].retryAttempts, 1, 'and the dispatch failure still backs off as it did');
});

// The 0-turn case: the quota or the outage answered the very first message, which the runner
// never got far enough to announce as a user event. Its uploads are the compose page's, parked
// on the seeded first turn — the prompt goes back out with them or the retry re-asks a question
// about nothing.
test('carries the opening prompt uploads on a first-run retry', async () => {
  const { service, resumed, resumedAttachments, attachments } = makeService(
    [row({ numTurns: 0 })],
    {
      events: [],
      seedTurnId: 'turn-seed',
      attachments: [image({ id: 'att-seed', turnId: 'turn-seed' })],
    },
  );
  await service.sweep(NOW);
  assert.deepEqual(resumed, [{ id: 'session-1', content: 'opening prompt' }]);
  assert.deepEqual(resumedAttachments, [['copy-1']]);
  assert.equal(attachments.find((a) => a.id === 'copy-1')!.fileName, 'shot.png');
});

test('loses the claim to a user message that lands first', async () => {
  const { service, resumed } = makeService([row({ retryAt: null })]);
  await service.sweep(NOW);
  assert.deepEqual(resumed, [], 'the user took over; a second turn must not appear behind them');
});

test('§13.1 AG6: a retry whose task became an aggregate parent stands down permanently', async () => {
  // The liveness half. Without this the sweep re-arms, backs off and re-arms until the whole retry
  // budget is gone — every attempt spent on a refusal that cannot lift, and none of them on the
  // RUN. The task's completion belongs to its subtasks now, so no amount of waiting changes it.
  const { service, resumed, rows } = makeService([
    row({
      status: RunStatus.FAILED,
      taskId: 'task-1',
      startsTaskWork: true,
      task: { terminalReason: null, supersededByTaskId: null, verifies: null, dispatchHold: false },
    }),
  ], { aggregateParentIds: ['task-1'] });
  await service.sweep(NOW);
  assert.deepEqual(resumed, [], 'nothing is resumed');
  assert.equal(rows[0].retryAt, null, 'and it is DISARMED, not re-armed for another sweep');
  assert.equal(rows[0].retryAttempts, 0,
    'no attempt is spent: this retry never happened, so the budget is untouched');
});

test('§13.1 AG6: the compatibility boundaries still retry normally', async () => {
  // The owner-scoped EXISTS answers for the whole batch, so "not an aggregate parent" is simply
  // absence from its result — which is what a childless non-MANUAL task, a MANUAL parent and a
  // parent whose only child belongs to somebody else all produce.
  for (const name of ['childless non-MANUAL', 'MANUAL parent with children', 'cross-owner child']) {
    const { service, resumed } = makeService(
      [row({
        status: RunStatus.FAILED, taskId: 'task-1', startsTaskWork: true,
        task: { terminalReason: null, supersededByTaskId: null, verifies: null, dispatchHold: false },
      })],
      { aggregateParentIds: [] },
    );
    await service.sweep(NOW);
    assert.equal(resumed.length, 1, `${name} must still be retried`);
  }
});

test('§13.1 AG6: a NON-work session on an aggregate parent retries normally', async () => {
  // The negative control that matters. A salvage or conversation session hanging off a roll-up
  // node is a legitimate run — it is not doing the task's work, so the role invariant says nothing
  // about it, and standing it down would remove a way OUT of a stuck subtree rather than a way in.
  const { service, resumed, rows } = makeService(
    [row({
      status: RunStatus.FAILED, taskId: 'task-1', startsTaskWork: false,
      task: { terminalReason: null, supersededByTaskId: null, verifies: null, dispatchHold: false },
    })],
    { aggregateParentIds: ['task-1'] },
  );
  await service.sweep(NOW);
  assert.equal(resumed.length, 1, 'it is resumed like any other retry');
  // A successful retry clears `retryAt` (the claim) and SPENDS an attempt. A stand-down clears it
  // and spends nothing — so the attempt counter, not the countdown, is what tells the two apart.
  assert.equal(rows[0].retryAttempts, 1, 'a real attempt was spent, not a permanent stand-down');
});

test('§13.1 AG6 commit race: the stand-down is decided by the CURRENT row, not the snapshot', async () => {
  // The session was the task's work when the sweep selected it, and has since been demoted to a
  // salvage conversation. The resume then fails for an unrelated, transient reason. Deciding on the
  // stale `true` would disarm a legitimate session for ever over a blip; the re-read is what keeps
  // that a normal backoff.
  const { service, rows } = makeService(
    [row({
      status: RunStatus.FAILED, taskId: 'task-1', startsTaskWork: true,
      task: { terminalReason: null, supersededByTaskId: null, verifies: null, dispatchHold: false },
    })],
    {
      aggregateParentIds: [],
      resume: () => Promise.reject(new Error('runner went away mid-resume')),
      raceReadRow: {
        terminalReason: null, supersededByTaskId: null,
        subjectTerminalReason: null, subjectSupersededByTaskId: null,
        completionPolicy: 'ALL_CHILDREN_DONE', hasDirectChildren: true,
        startsTaskWork: false,
      },
    },
  );
  await service.sweep(NOW);
  assert.notEqual(rows[0].retryAt, null,
    'a transient failure on a non-work session is re-armed, not permanently disarmed');
});

test('§13.1 AG6: a shape released between the snapshot and the settle leaves the retry alone', async () => {
  // The TOCTOU negative control. The batch read said "aggregate parent", and before the disarm
  // lands somebody takes a release direction — policy back to MANUAL, or the last same-owner child
  // deleted. Clearing `retry_at` on that stale reading would destroy a retry that is legal again,
  // permanently and with no attempt spent. The condition lives in the WHERE clause precisely so
  // this case writes nothing.
  const { service, rows } = makeService(
    [row({
      status: RunStatus.FAILED, taskId: 'task-1', startsTaskWork: true,
      task: { terminalReason: null, supersededByTaskId: null, verifies: null, dispatchHold: false },
    })],
    { aggregateParentIds: ['task-1'], aggregateAtSettle: false },
  );
  await service.sweep(NOW);
  // Left exactly as it was found. The batch hint said "aggregate parent" and the locked settle
  // disagreed, so this sweep knows only that its own reading is out of date — it does not get to
  // convert that into a claim. The next sweep is at most one interval away and reads afresh.
  assert.notEqual(rows[0].retryAt, null, 'still armed, on the same instant');
  assert.equal(rows[0].retryAttempts, 0, 'and no attempt was spent on a decision it did not make');
});

test('§13.1 AG6: a session demoted to non-work between snapshot and settle is not disarmed', async () => {
  // The same window, on the row's own role rather than the task's shape: the sweep selected a
  // work session, and by the time the settle holds its locks the row is a salvage conversation.
  const { service, rows } = makeService(
    [row({
      status: RunStatus.FAILED, taskId: 'task-1', startsTaskWork: true,
      task: { terminalReason: null, supersededByTaskId: null, verifies: null, dispatchHold: false },
    })],
    { aggregateParentIds: ['task-1'], startsTaskWorkAtSettle: false },
  );
  await service.sweep(NOW);
  assert.notEqual(rows[0].retryAt, null,
    'the locked re-read sees the demotion, so nothing is disarmed and nothing is claimed');
  assert.equal(rows[0].retryAttempts, 0, 'and no attempt is spent');
});

test('a retry re-armed to a NEW instant is not stolen by the sweep that saw the old one', async () => {
  // cancel + re-arm. The sweep read an arm that has since been replaced; claiming on
  // `retryAt: { not: null }` would take the countdown somebody just set and spend an attempt on it.
  const session = row({ status: RunStatus.FAILED });
  const replacement = new Date('2026-08-03T18:00:00Z');
  const { service, resumed } = makeService([session], {
    // Genuinely after the read: the sweep decided from the arm it saw, and this replaces it before
    // the claim runs. Mutating the row before `sweep` would only change what the read itself saw.
    afterRead: () => { session.retryAt = replacement; },
  });
  await service.sweep(NOW);
  assert.deepEqual(resumed, [], 'the claim finds no row and nothing is resumed');
  assert.equal((session.retryAt as Date).getTime(), replacement.getTime(),
    'and the arm somebody set is exactly as they left it');
  assert.equal(session.retryAttempts, 0, 'with no attempt spent against it');
});

test('a failure backoff does not land on a row that was re-armed after the claim', async () => {
  // The other half: the claim succeeded, the resume failed, and between the two somebody armed the
  // row to a new time. The backoff must not overwrite that with its own.
  const session = row({ status: RunStatus.FAILED });
  const armed = new Date('2026-08-03T19:00:00Z');
  const { service } = makeService([session], {
    resume: async () => {
      session.retryAt = armed;         // lands between the claim and the failure
      session.retryAttempts = 0;
      throw new Error('runner went away');
    },
  });
  await service.sweep(NOW);
  assert.equal((session.retryAt as Date).getTime(), armed.getTime(),
    'the newer arm survives the backoff that was computed for the older one');
});

test('a session re-pointed at another task after the read is not claimed by this sweep', async () => {
  const session = row({ status: RunStatus.FAILED, taskId: 'task-1', startsTaskWork: true });
  const { service, resumed } = makeService([session], {
    afterRead: () => { session.taskId = 'task-2'; },
  });
  await service.sweep(NOW);
  assert.deepEqual(resumed, [], 'the claim asserts the task it decided about');
  assert.notEqual(session.retryAt, null, 'and the arm is left where it was');
});

test('a session demoted to a salvage conversation after the read is not claimed either', async () => {
  const session = row({ status: RunStatus.FAILED, taskId: 'task-1', startsTaskWork: true });
  const { service, resumed } = makeService([session], {
    afterRead: () => { session.startsTaskWork = false; },
  });
  await service.sweep(NOW);
  assert.deepEqual(resumed, [], 'the claim asserts the role it decided about');
  assert.notEqual(session.retryAt, null);
});

test('a session whose attempt count moved after the read is not claimed', async () => {
  const session = row({ status: RunStatus.FAILED, retryAttempts: 0 });
  const { service, resumed } = makeService([session], {
    afterRead: () => { session.retryAttempts = 2; },
  });
  await service.sweep(NOW);
  assert.deepEqual(resumed, [], 'somebody else advanced the generation; this sweep stands down');
});

test('§13.1 AG6: the lock refusal is recognised through the Prisma wrapper, not just the driver', async () => {
  // `pg` raises `code = '55P03'`; Prisma wraps the same failure as `P2010` and carries the driver's
  // SQLSTATE in `meta.code`. A predicate that knew only one shape would work in exactly one of
  // production and this spec — see `isLockNotAvailable`.
  for (const [name, error] of [
    ['driver', Object.assign(new Error('lock'), { code: '55P03' })],
    ['prisma wrapper', Object.assign(new Error('raw query failed'), {
      code: 'P2010', meta: { code: '55P03' },
    })],
    ['serialization', Object.assign(new Error('conflict'), { code: 'P2010', meta: { code: '40001' } })],
    ['deadlock', Object.assign(new Error('deadlock'), { code: 'P2010', meta: { code: '40P01' } })],
  ] as const) {
    const session = row({
      status: RunStatus.FAILED, taskId: 'task-1', startsTaskWork: true,
      task: { terminalReason: null, supersededByTaskId: null, verifies: null, dispatchHold: false },
    });
    const { service, resumed } = makeService([session], {
      aggregateParentIds: ['task-1'],
      settleThrows: error,
    });
    await service.sweep(NOW);
    assert.deepEqual(resumed, [], `${name}: BUSY leaves the row alone rather than claiming it`);
    assert.notEqual(session.retryAt, null, `${name}: still armed`);
    assert.equal(session.retryAttempts, 0, `${name}: and nothing spent`);
  }
});

/** A task-bound WORK session on a task whose list is paused — what the reaper's offline arm, or a
 *  quota-killed turn, leaves behind on a campaign somebody has since stopped. */
function heldWork(over: SessionRow = {}): SessionRow {
  return row({
    taskId: 'task-held',
    startsTaskWork: true,
    task: {
      terminalReason: null, supersededByTaskId: null, verifies: null,
      dispatchHold: true,
    },
    ...over,
  });
}

test('a paused list stops the sweep from resuming its task\'s work', async () => {
  // The hole this closes: `dispatch_hold` is read by every other automatic starter in the
  // deployment (tasks.service AUTO_RUN_READY_SQL, PROJECT_INDEPENDENT_READY_SQL,
  // AUTO_RUN_RETRY_CANDIDATE_SQL, SCHEDULED_DUE_SQL) and by the manual Run door, and was read by
  // nothing here — so a pause stopped the retry of a task that auto-runs (its retry IS the
  // scheduler re-selecting it) and did not stop the retry of one that does not.
  const { service, resumed, rows } = makeService([heldWork()]);
  await service.sweep(NOW);
  assert.deepEqual(resumed, [], 'the paused campaign is not resumed');
  // DEFERRED, not decided. The arm this sweep found is still there and no attempt was spent, so
  // the retry fires on the first sweep after the pause lifts — the uncommitted work in that
  // session's worktree waits rather than being abandoned.
  assert.equal(rows[0].retryAt, PAST, 'the arm is left exactly as it was found');
  assert.equal(rows[0].retryAttempts, 0, 'and no attempt is spent on a retry that did not happen');
});

test('a session whose task is not paused still retries, and a paused one does not take its slot',
  async () => {
    // Both rows are due, on the same runner and provider. PER_QUOTA_PER_SWEEP is one release per
    // (runner, provider) per sweep, so this is also the assertion that the veto does not merely
    // fail to resume the paused session: it must not spend the sweep's one release on it either,
    // which is what happens if the pause is read anywhere later than the candidate set.
    const { service, resumed, rows } = makeService([
      heldWork({ id: 'session-held' }),
      row({
        id: 'session-free',
        taskId: 'task-free',
        startsTaskWork: true,
        task: {
          terminalReason: null, supersededByTaskId: null, verifies: null,
          dispatchHold: false,
        },
      }),
    ]);
    await service.sweep(NOW);
    assert.deepEqual(resumed.map((r) => r.id), ['session-free'],
      'the runnable one is resumed, and it is the only one');
    assert.equal(rows[0].retryAt, PAST, 'the paused one is still armed for after the pause');
  });

/** A task-bound WORK session on a task filed under a project, which is `status`. */
function projectWork(id: string, status: 'OPEN' | 'CANCELLED'): SessionRow {
  return row({
    id,
    taskId: `task-${id}`,
    startsTaskWork: true,
    task: {
      terminalReason: null, supersededByTaskId: null, verifies: null,
      dispatchHold: false,
      projectId: `project-${status}`,
      project: { status },
    },
  });
}

test('a cancelled project stops the sweep from resuming its task\'s work, and an open one does not',
  async () => {
    // The other standing veto every run door applies (projectNotCancelledSql), asked where the hold
    // is asked: at the instant of the resume, so a project cancelled after the retry was armed is
    // honoured without the arm ever having known.
    const { service, resumed, rows } = makeService([
      projectWork('session-cancelled', 'CANCELLED'),
      projectWork('session-open', 'OPEN'),
    ]);
    await service.sweep(NOW);
    assert.deepEqual(resumed.map((r) => r.id), ['session-open'],
      'the open project\'s work is resumed, and it is the only one');
    // Deferred, like a pause: reopening the project lets the arm fire on the next sweep.
    assert.equal(rows[0].retryAt, PAST, 'the cancelled one is still armed');
    assert.equal(rows[0].retryAttempts, 0, 'and no attempt is spent on it');
  });

test('a paused task\'s salvage conversation still gets its answer re-sent', async () => {
  // The veto is on the TASK'S WORK, which is the line §13.1 AG6 draws and the thing
  // `dispatch_hold` is named after. A salvage session is somebody asking a question about a run
  // that already happened; re-sending the words a quota killed answers that person, and pausing a
  // campaign is not an instruction to stop answering them.
  const { service, resumed } = makeService([
    heldWork({ id: 'session-salvage', startsTaskWork: false }),
  ]);
  await service.sweep(NOW);
  assert.deepEqual(resumed.map((r) => r.id), ['session-salvage']);
});

// An account pool's slug is in no runner's snapshot: the sweep asks after the pool's members instead.
test("an account pool session is re-sent at once while a member has room, whatever the runner's own login says", async () => {
  const { service, resumed } = makeService(
    [row({ provider: POOL, assignedRunner: { planUsage: stillBlocked, status: 'ONLINE', lastHeartbeatAt: NOW } })],
    { pool: [spentUntil(FUTURE), { fiveHour: { utilization: 20, resetsAt: FUTURE } }] },
  );
  await service.sweep(NOW);
  assert.deepEqual(
    resumed,
    [{ id: 'session-1', content: 'the original message' }],
    'the claim takes it to the member with room',
  );
});

test('an account pool session with every member spent is re-armed for the EARLIEST member reset', async () => {
  const sooner = '2026-08-03T18:40:00Z';
  const { service, resumed, rows } = makeService([row({ provider: POOL })], {
    pool: [spentUntil(FUTURE), spentUntil(sooner)],
  });
  await service.sweep(NOW);
  assert.deepEqual(resumed, [], 'every member would refuse the re-send');
  assert.deepEqual(rows[0].retryAt, new Date(sooner), 'the first member to reset, not the last');
  assert.equal(rows[0].retryAttempts, 0, 'a deferral is not a failed attempt');
});

test('retryRecords recovers a follow-up turn that failed at runner preflight before inbox delivery, but not a cancel-drained turnComplete without receipt', async () => {
  const turn1 = '11111111-1111-4111-8111-111111111111';
  const turn2 = '22222222-2222-4222-8222-222222222222';
  const makeDb = (cancelRequestedAt: Date | null) => {
    const seenWheres: Array<Record<string, unknown>> = [];
    const db = {
      runEvent: {
        findMany: async (args: { where: { type?: string } }) =>
          args.where.type === 'user'
            ? [{ seq: 1, turnId: turn1, payload: { text: 'turn 1 question' } }]
            : [],
        findFirst: async () => null,
      },
      conversationTurn: {
        findFirst: async (args: { where: Record<string, unknown> }) => {
          seenWheres.push(args.where);
          // First call is `taken` (OR includes outcome: 'FAILED'); second call is `after` (seq > taken.seq).
          if (Array.isArray(args.where.OR)) {
            return { id: turn2, seq: 2, kind: 'message', status: 'ANSWERED', deliveredAt: null };
          }
          return null;
        },
      },
      session: {
        findUnique: async () => ({ finishedAt: NOW, cancelRequestedAt }),
      },
    };
    return { db, seenWheres };
  };

  const preflight = makeDb(null);
  const preflightRecords = await retryRecords(preflight.db as never, 'session-1');
  assert.deepEqual(preflightRecords.map((r) => r.turnId), [turn1, turn2]);
  assert.equal(Array.isArray(preflight.seenWheres[0].OR), true);

  // §8 criterion 23 negative control: turnComplete sets cancelRequestedAt while clearing deliveredAt,
  // so a failure reported through turnComplete with no echo and no delivery receipt is not recovered.
  const turnCompleteNoReceipt = makeDb(NOW);
  const unrecovered = await retryRecords(turnCompleteNoReceipt.db as never, 'session-1');
  assert.deepEqual(unrecovered.map((r) => r.turnId), [turn1]);
});

test('retryMessage returns the attachments of the turn it re-sends, including a never-echoed first run', async () => {
  const { service: firstRun } = makeService([row({ numTurns: 0 })], {
    events: [],
    seedTurnId: 'turn-seed',
    attachments: [
      image({ id: 'att-seed', turnId: 'turn-seed', fileName: 'help.png' }),
      image({ id: 'att-expired', turnId: 'turn-seed', fileName: 'gone.png', expiredAt: PAST }),
    ],
  });
  assert.deepEqual(await firstRun.retryMessage('owner-1', 'session-1'), {
    text: 'opening prompt',
    displayPrompt: 'opening prompt',
    turnId: 'turn-seed',
    attachments: [{ id: 'att-seed', mime: 'image/png', name: 'help.png' }],
  });

  const { service: unseeded } = makeService([row({ numTurns: 0 })], {
    events: [],
    attachments: [image({ id: 'att-unseeded', turnId: null, fileName: 'draft.png' })],
  });
  assert.deepEqual(await unseeded.retryMessage('owner-1', 'session-1'), {
    text: 'opening prompt',
    displayPrompt: 'opening prompt',
    turnId: null,
    attachments: [{ id: 'att-unseeded', mime: 'image/png', name: 'draft.png' }],
  });

  const { service: chatOpening, resumedAttachments } = makeService([row({ numTurns: 0 })], {
    events: [],
    seq1OpeningTurn: { id: 'turn-chat-1', content: 'migrate this mock' },
    attachments: [image({ id: 'att-chat', turnId: 'turn-chat-1', fileName: 'mock.png' })],
  });
  assert.deepEqual(await chatOpening.retryMessage('owner-1', 'session-1'), {
    text: 'migrate this mock',
    displayPrompt: 'migrate this mock',
    turnId: 'turn-chat-1',
    attachments: [{ id: 'att-chat', mime: 'image/png', name: 'mock.png' }],
  });
  await chatOpening.sweep(NOW);
  assert.deepEqual(resumedAttachments, [['copy-1']], 'sweep also carries a chat opening turn’s images');
});

test('sweep disarms non-Claude MISSING_CONTEXT immediately without calling resume or burning attempts', async () => {
  const { service, rows, resumed, settled } = makeService([
    row({
      status: RunStatus.FAILED,
      provider: 'antigravity',
      numTurns: 1,
      runtimeSessionId: null,
      retryAttempts: 1,
    }),
  ]);

  await service.sweep(NOW);

  assert.deepEqual(resumed, [], 'never calls resume on a permanently unresumable session');
  assert.equal(rows[0].retryAt, null, 'retry is disarmed immediately');
  assert.equal(rows[0].retryAttempts, 1, 'no attempt was spent');
  assert.deepEqual(settled(), ['session-1'], 'settlement is announced once');
});

test('sweep still resumes Claude rows that qualify for runtimeSessionId repair', async () => {
  const { service, rows, resumed } = makeService([
    row({
      status: RunStatus.FAILED,
      provider: 'claude',
      numTurns: 1,
      runtimeSessionId: null,
      retryAttempts: 0,
    }),
  ]);

  await service.sweep(NOW);

  assert.equal(resumed.length, 1, 'Claude runtime-repair row is handed to resume()');
  assert.equal(rows[0].retryAttempts, 1);
});

test('sweep gives up its claim without re-arming when resume throws a retryPolicy:NEVER refusal', async () => {
  const { service, rows, settled } = makeService(
    [row({ status: RunStatus.FAILED, provider: 'antigravity', numTurns: 0, runtimeSessionId: null, retryAttempts: 1 })],
    {
      resume: async () => {
        throw resumeBlockedRefusal('MISSING_CONTEXT', 'session-1');
      },
    },
  );

  await service.sweep(NOW);

  assert.equal(rows[0].retryAt, null, 'does not re-arm backoff on retryPolicy:NEVER');
  assert.equal(rows[0].retryClaimedAt, null, 'drops the claim');
  assert.equal(rows[0].retryAttempts, 1, 'hands back the claimed attempt');
  assert.deepEqual(settled(), ['session-1'], 'announces settlement');
});

test('a tick is timed once, its items the sessions its reads returned, and a failed read makes it a failed tick', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  resetBackgroundLoopMetrics();
  const ticks = () => {
    const { count, items, failed } = loopTicks('auto_retry');
    return { count, items, failed };
  };
  const { service, resumed } = makeService([row()]);
  // The fake leaves `retryAt` out of its filter, so the tick's three reads are told apart here: the row is due, and is
  // neither an expired claim nor a retry held for another account.
  const { session } = (service as unknown as {
    prisma: { session: { findMany(args: { where: { retryAt?: { lte?: Date } | null } }): Promise<unknown[]> } };
  }).prisma;
  const findMany = session.findMany;
  session.findMany = async (args) => (args.where.retryAt?.lte ? findMany(args) : []);
  await service.tick();
  assert.deepEqual(resumed.map((r) => r.id), ['session-1']);
  assert.deepEqual(ticks(), { count: 1, items: 1, failed: 0 });

  const errors: string[] = [];
  (service as unknown as { log: unknown }).log = {
    log: () => undefined, warn: () => undefined, error: (message: string) => errors.push(message),
  };
  service.sweep = async () => { throw new Error('the database went away'); };
  await service.tick();
  assert.deepEqual(errors, ['sweep failed: the database went away'], 'logged as it was, and not thrown');
  assert.deepEqual([ticks().count, ticks().failed], [2, 1]);

  (service as unknown as { leader: unknown }).leader = { leads: () => false };
  await service.tick();
  assert.equal(ticks().count, 2, 'a process that does not hold the lock records no tick');
});
