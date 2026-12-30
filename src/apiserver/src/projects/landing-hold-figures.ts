import { Prisma, type LandingHold } from '@prisma/client';

/**
 * What a hold cost and what it gave (docs/design/parallel-landing-queue.md §3.12.7), kept on its own row because the
 * sessions and candidates it is about may be deleted: `delayed`, the writes that waited for it, and `figures.rounds`, the
 * rounds its landing was checked for while it had the branch. Read back by scripts/landing-hold-figures.sql.
 *
 * Every function here runs inside its caller's transaction and locks the hold it writes, the last row of rank 60.
 */

/** Why a merge's turn passed it over, and how often: one that nobody takes up is tried again every minute. */
interface DelayedSkip { reason: string; count: number; firstAt: string; lastAt: string }

/**
 * SENT: a runner was given it, which is the end of its wait. The others left the line without that: ALREADY_MERGED was in the
 * branch when its turn came, REFUSED met a gate, CANCELLED was taken back, WITHDRAWN went with its session.
 */
export type DelayedLeft = 'SENT' | 'ALREADY_MERGED' | 'REFUSED' | 'CANCELLED' | 'WITHDRAWN';

/** One write that waited. It is known by kind, id and `queuedAt`, its place in the line, which it keeps when passed over. */
interface DelayedWrite {
  kind: 'SESSION_MERGE' | 'PROJECT_LANDING';
  id: string;
  queuedAt: string;
  skips: DelayedSkip[];
  /** Of a landing. */
  projectId?: string;
  /** Of a session merge. */
  requestedBy?: 'USER' | 'AGENT';
  leftAt?: string | null;
  left?: DelayedLeft | null;
}

/** One round of checks under a hold. A landing carried onto the moved branch without a new check is still in its round. */
interface HoldRound {
  candidateId: string;
  kind: 'CATCH_UP' | 'FIRST';
  startedAt: string;
  endedAt: string | null;
  result: 'LANDED' | 'STARTED_OVER' | 'FAILED' | 'CONFLICT' | 'CANCELLED' | null;
}

const json = (value: unknown) => value as Prisma.InputJsonValue;
const delayedOf = (hold: Pick<LandingHold, 'delayed'>) => hold.delayed as unknown as DelayedWrite[];

// ── The writes that waited ───────────────────────────────────────────────────────────────────────

type Waiting = { kind: DelayedWrite['kind']; id: string; queuedAt: Date };

/**
 * Changes the entry of a write, wherever it is: one passed over in a line may meet the next hold, and its wait stays one
 * entry, with the hold it met first. Answers whether there is one.
 */
async function changeDelayedInTx(tx: Prisma.TransactionClient, write: Waiting, change: (entry: DelayedWrite) => void): Promise<boolean> {
  const key = { kind: write.kind, id: write.id, queuedAt: write.queuedAt.toISOString() };
  const [hold] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "landing_hold" WHERE "delayed" @> ${JSON.stringify([key])}::jsonb FOR UPDATE`;
  if (!hold) return false;
  const { delayed } = await tx.landingHold.findUniqueOrThrow({ where: { id: hold.id }, select: { delayed: true } });
  const entries = delayedOf({ delayed });
  for (const entry of entries) if (entry.kind === key.kind && entry.id === key.id && entry.queuedAt === key.queuedAt) change(entry);
  await tx.landingHold.update({ where: { id: hold.id }, data: { delayed: json(entries) }, select: { id: true } });
  return true;
}

/** A session merge joins the line of `holdId`, or is back in it after nobody took it up. */
export async function recordMergeWaitsInTx(
  tx: Prisma.TransactionClient, holdId: string, merge: { id: string; queuedAt: Date; requestedBy: string | null },
): Promise<void> {
  if (await changeDelayedInTx(tx, { kind: 'SESSION_MERGE', ...merge }, (entry) => { entry.leftAt = null; entry.left = null; })) return;
  await tx.$queryRaw`SELECT "id" FROM "landing_hold" WHERE "id" = ${holdId}::uuid FOR UPDATE`;
  const hold = await tx.landingHold.findUniqueOrThrow({ where: { id: holdId }, select: { delayed: true } });
  const entry: DelayedWrite = {
    kind: 'SESSION_MERGE', id: merge.id, requestedBy: merge.requestedBy === 'AGENT' ? 'AGENT' : 'USER',
    queuedAt: merge.queuedAt.toISOString(), leftAt: null, left: null, skips: [],
  };
  await tx.landingHold.update({ where: { id: holdId }, data: { delayed: json([...delayedOf(hold), entry]) }, select: { id: true } });
}

/** A session merge is out of the line. */
export async function recordMergeLeftInTx(
  tx: Prisma.TransactionClient, merge: { id: string; queuedAt: Date }, left: DelayedLeft, at: Date,
): Promise<void> {
  await changeDelayedInTx(tx, { kind: 'SESSION_MERGE', ...merge }, (entry) => { entry.leftAt = at.toISOString(); entry.left = left; });
}

/** Its turn came and it could not go. */
export async function recordSkipInTx(tx: Prisma.TransactionClient, write: Waiting, reason: string, now: Date): Promise<void> {
  const at = now.toISOString();
  await changeDelayedInTx(tx, write, (entry) => {
    const before = entry.skips.find((skip) => skip.reason === reason);
    if (before) Object.assign(before, { count: before.count + 1, lastAt: at });
    else entry.skips.push({ reason, count: 1, firstAt: at, lastAt: at });
  });
}

/** The landings of other projects that have passed and wait for this hold's branch, each noted once. The hold is locked. */
export async function recordLandingsWaitInTx(
  tx: Prisma.TransactionClient, hold: LandingHold, line: Array<{ kind: string; id: string; queuedAt: Date }>,
): Promise<void> {
  const entries = delayedOf(hold);
  const fresh = line.filter((item) => item.kind === 'PROJECT_LANDING'
    && !entries.some((one) => one.id === item.id && one.queuedAt === item.queuedAt.toISOString()));
  if (fresh.length === 0) return;
  const candidates = await tx.projectLandingCandidate.findMany({
    where: { id: { in: fresh.map((item) => item.id) }, projectId: { not: hold.projectId } }, select: { id: true, projectId: true },
  });
  if (candidates.length === 0) return;
  const added = candidates.map(({ id, projectId }): DelayedWrite => ({
    kind: 'PROJECT_LANDING', id, projectId, queuedAt: fresh.find((item) => item.id === id)!.queuedAt.toISOString(), skips: [],
  }));
  await tx.landingHold.update({ where: { id: hold.id }, data: { delayed: json([...entries, ...added]) }, select: { id: true } });
}

/** The holds with a session merge still waiting in their record. */
export async function holdsWithOpenMerges(db: Prisma.TransactionClient): Promise<string[]> {
  const holds = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "landing_hold" WHERE "delayed" @> '[{"kind": "SESSION_MERGE", "left": null}]'::jsonb ORDER BY "id"`;
  return holds.map(({ id }) => id);
}

/** Closes the entries of merges that left with their session: moved to Trash, to another machine or onto another branch. */
export async function recordWithdrawnMergesInTx(tx: Prisma.TransactionClient, holdId: string, now: Date): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "landing_hold" WHERE "id" = ${holdId}::uuid FOR UPDATE`;
  const { delayed } = await tx.landingHold.findUniqueOrThrow({ where: { id: holdId }, select: { delayed: true } });
  const entries = delayedOf({ delayed });
  const open = entries.filter((entry) => entry.kind === 'SESSION_MERGE' && entry.left === null);
  // Whoever queues or sends a merge writes the session and this row together, so with the row locked the two agree.
  const waiting = await tx.session.findMany({
    where: { id: { in: open.map((entry) => entry.id) }, mergeHeldAt: { not: null } }, select: { id: true, mergeHeldAt: true },
  });
  const gone = open.filter((entry) => !waiting.some((one) => one.id === entry.id && one.mergeHeldAt!.toISOString() === entry.queuedAt));
  if (gone.length === 0) return;
  for (const entry of gone) Object.assign(entry, { leftAt: now.toISOString(), left: 'WITHDRAWN' });
  await tx.landingHold.update({ where: { id: holdId }, data: { delayed: json(entries) }, select: { id: true } });
}

// ── The holder's rounds ──────────────────────────────────────────────────────────────────────────

/** The round a candidate is in: the one whose checks it goes by, itself unless it was carried. */
async function roundOf(tx: Prisma.TransactionClient, candidateId: string): Promise<Pick<HoldRound, 'candidateId' | 'kind'> | null> {
  const [checked] = await tx.$queryRaw<Array<{ id: string; catchUp: boolean }>>`
    WITH RECURSIVE carried AS (
      SELECT "id", "catch_up_from_id", "fast_carried" FROM "project_landing_candidate" WHERE "id" = ${candidateId}::uuid
      UNION ALL
      SELECT parent."id", parent."catch_up_from_id", parent."fast_carried"
        FROM "project_landing_candidate" parent JOIN carried ON carried."fast_carried" AND parent."id" = carried."catch_up_from_id")
    SELECT "id", "catch_up_from_id" IS NOT NULL AS "catchUp" FROM carried WHERE NOT "fast_carried"`;
  return checked ? { candidateId: checked.id, kind: checked.catchUp ? 'CATCH_UP' : 'FIRST' } : null;
}

type Figures = { rounds?: HoldRound[] };

/** The hold's `figures` once `candidateId` is checked under it. The caller has the hold locked, and writes them. */
export async function figuresWithRound(
  tx: Prisma.TransactionClient, hold: Pick<LandingHold, 'figures'>, candidateId: string, now: Date,
): Promise<Prisma.InputJsonValue> {
  const figures = hold.figures as unknown as Figures;
  const rounds = figures.rounds ?? [];
  const round = await roundOf(tx, candidateId);
  if (!round || rounds.some((one) => one.candidateId === round.candidateId)) return json(figures);
  return json({ ...figures, rounds: [...rounds, { ...round, startedAt: now.toISOString(), endedAt: null, result: null }] });
}

const ROUND_RESULT: Record<string, NonNullable<HoldRound['result']>> = {
  LANDED: 'LANDED', FAILED: 'FAILED', CONFLICT: 'CONFLICT', CANCELLED: 'CANCELLED', DECLINED: 'CANCELLED',
};

/**
 * How a candidate's round ended, on every hold it ran under, also one that ended before it did: a landing goes on without
 * its hold. An open pull request has not ended. The caller holds the candidate's row, and calls this before it locks a hold.
 */
export async function recordRoundEndInTx(tx: Prisma.TransactionClient, candidateId: string, now: Date): Promise<void> {
  const candidate = await tx.projectLandingCandidate.findUnique({ where: { id: candidateId }, select: { projectId: true, state: true } });
  if (!candidate) return;
  let result = ROUND_RESULT[candidate.state];
  if (candidate.state === 'SUPERSEDED') {
    const next = await tx.projectLandingCandidate.findFirst({
      where: { catchUpFromId: candidateId }, orderBy: { createdAt: 'desc' }, select: { fastCarried: true },
    });
    if (next?.fastCarried) return;
    result = next ? 'STARTED_OVER' : 'CANCELLED';
  }
  if (!result) return;
  const holds = await tx.landingHold.findMany({ where: { projectId: candidate.projectId }, select: { id: true }, take: 1 });
  if (holds.length === 0) return;
  const round = await roundOf(tx, candidateId);
  if (!round) return;
  const open = JSON.stringify({ rounds: [{ candidateId: round.candidateId, result: null }] });
  const ranUnder = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "landing_hold"
     WHERE "project_id" = ${candidate.projectId}::uuid AND "figures" @> ${open}::jsonb
     ORDER BY "id" FOR UPDATE`;
  for (const { id } of ranUnder) {
    const hold = await tx.landingHold.findUniqueOrThrow({ where: { id }, select: { figures: true } });
    const figures = hold.figures as unknown as Figures;
    const rounds = figures.rounds!.map((one) =>
      (one.candidateId === round.candidateId && one.result === null ? { ...one, result, endedAt: now.toISOString() } : one));
    await tx.landingHold.update({ where: { id }, data: { figures: json({ ...figures, rounds }) }, select: { id: true } });
  }
}
