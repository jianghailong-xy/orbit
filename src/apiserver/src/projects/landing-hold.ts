import { ConflictException, BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type LandingHold } from '@prisma/client';

import { classifyTransactionFault, loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import type { PrismaService } from '../prisma/prisma.service';
import { figuresWithRound, recordRoundEndInTx } from './landing-hold-figures';
import { lockHoldInTx, nextInLine, writeUnderWay } from './landing-hold-line';
import { ownerReviewHolderOf } from './landing-owner-review';
import { branchName, landingRepositoryIdentity, landingRepositoryIdentitySql, receiptTargetBranches } from './project-criterion-landing';

/**
 * Hold main: one landing keeps its target branch to itself while it is checked
 * (docs/landing-hold-design.md, docs/design/parallel-landing-queue.md §3.12).
 *
 * A hold belongs to a landing candidate and its catch-ups. This module is its life: asked for, taken, held, ended.
 * Whether a person or session may ask, start, extend or release is its caller's to decide. What waits for the branch, and
 * how it goes in afterwards, is landing-hold-line.ts; whether a write has to wait, landing-hold-check.ts.
 *
 *   REQUESTED ─approve─▶ TAKING ─writes under way finished─▶ HELD ─▶ DRAINING ─▶ FREE
 *       └─declined, or its landing ended─▶ CLOSED      (either may end)
 *
 * Locks: a hold is the last row taken in rank 60, after its candidate; no session is locked while one is held.
 */

const logger = new Logger('LandingHold');

/** One round's estimate times 1.5, to the half hour, and never more than this. */
export const LANDING_HOLD_MAX_LIMIT_MINUTES = 180;
const LIMIT_STEP_MINUTES = 30;
/** What one extension adds. */
export const LANDING_HOLD_EXTENSION_MINUTES = 30;
/** How long TAKING waits for a write whose runner has gone quiet. */
export const LANDING_HOLD_LOST_WRITE_MS = 2 * 60_000;
/** How long a hold waits for the owner's approval of its landing. */
export const LANDING_HOLD_OWNER_ANSWER_MS = 15 * 60_000;
/** How long before its end a hold is announced. */
export const LANDING_HOLD_REMINDER_MS = 15 * 60_000;

/** Holds that keep the branch, or ask to: the ones that follow their candidate. */
const LIVE_STATES = ['REQUESTED', 'TAKING', 'HELD'];
const ACTIVE_STATES = ['TAKING', 'HELD', 'DRAINING'];

type HoldOutcome = 'LANDED' | 'FAILED' | 'CANCELLED' | 'EXPIRED' | 'RELEASED' | 'PULL_REQUEST';
type HoldReason = 'CONFLICT' | 'OWNER_NO_ANSWER' | 'SWITCHED_OFF' | 'DECLINED' | 'OUTDATED';
type HoldEnd = { outcome: HoldOutcome; reason?: HoldReason };

/** How a hold ends when its candidate is in one of these states. A state not listed keeps the hold. */
const END_BY_CANDIDATE_STATE: Record<string, HoldEnd> = {
  LANDED: { outcome: 'LANDED' },
  FAILED: { outcome: 'FAILED' },
  CONFLICT: { outcome: 'FAILED', reason: 'CONFLICT' },
  PULL_REQUEST: { outcome: 'PULL_REQUEST' },
  CANCELLED: { outcome: 'CANCELLED' },
  DECLINED: { outcome: 'CANCELLED' },
  SUPERSEDED: { outcome: 'CANCELLED' },
};

/** `request_facts`: what the server worked out when the hold was asked for. */
export interface LandingHoldRequestFacts {
  /** The estimated minutes of one round; null when none was ever measured. */
  checkMinutes: number | null;
  /** Rounds of this chain that had to be checked again because the branch moved. */
  movesDuringChecks: number;
  /** How often Orbit moved the branch in the 24 hours before the request. */
  movesLast24Hours: number;
  defaultLimitMinutes: number;
  maxLimitMinutes: number;
}

// ── The switch ───────────────────────────────────────────────────────────────────────────────────

/** `ORBIT_LANDING_HOLD_REPOS`: the repositories a hold may be taken in, and the entries that name none. */
export function readLandingHoldSwitch(raw = process.env.ORBIT_LANDING_HOLD_REPOS): { repoKeys: Set<string>; unreadable: string[] } {
  const repoKeys = new Set<string>();
  const unreadable: string[] = [];
  for (const entry of (raw ?? '').split(',').map((part) => part.trim()).filter(Boolean)) {
    const key = landingRepositoryIdentity(entry);
    if (key?.includes('://')) repoKeys.add(key);
    else unreadable.push(entry);
  }
  return { repoKeys, unreadable };
}

/** Whether holds are switched on for this repository. Unset means none is. */
export function landingHoldEnabled(repoKey: string): boolean {
  return readLandingHoldSwitch().repoKeys.has(repoKey);
}

// ── The limit ────────────────────────────────────────────────────────────────────────────────────

/** The estimate of one round times 1.5, to the nearest half hour, from half an hour to three hours. */
export function limitMinutesFor(checkMinutes: number | null): number {
  if (checkMinutes === null) return LANDING_HOLD_MAX_LIMIT_MINUTES;
  const rounded = Math.round((checkMinutes * 1.5) / LIMIT_STEP_MINUTES) * LIMIT_STEP_MINUTES;
  return Math.min(LANDING_HOLD_MAX_LIMIT_MINUTES, Math.max(LIMIT_STEP_MINUTES, rounded));
}

/**
 * The candidates before this one in its chain, itself first, oldest last. `startedOver` counts those that were checked
 * again because the branch had moved; one carried onto the moved branch without a new check is not counted.
 */
async function chainOf(db: Prisma.TransactionClient, candidateId: string): Promise<{ ids: string[]; startedOver: number }> {
  const rows = await db.$queryRaw<Array<{ id: string; startedOver: boolean }>>`
    WITH RECURSIVE chain AS (
      SELECT "id", "catch_up_from_id", "fast_carried", 0 AS "depth" FROM "project_landing_candidate" WHERE "id" = ${candidateId}::uuid
      UNION ALL
      SELECT parent."id", parent."catch_up_from_id", parent."fast_carried", chain."depth" + 1
        FROM "project_landing_candidate" parent JOIN chain ON parent."id" = chain."catch_up_from_id")
    SELECT "id", "catch_up_from_id" IS NOT NULL AND NOT "fast_carried" AS "startedOver" FROM chain ORDER BY "depth"`;
  return { ids: rows.map((row) => row.id), startedOver: rows.filter((row) => row.startedOver).length };
}

/**
 * How often Orbit moved this branch in the 24 hours before `now`: landings, and session merges with a receipt. A landing
 * that left both counts once, by the commit the branch moved to. Moves made outside Orbit are not known here.
 */
async function movesLast24Hours(
  db: Prisma.TransactionClient, line: { ownerId: string; repoKey: string; branchRef: string }, now: Date,
): Promise<number> {
  const refs = receiptTargetBranches(line.branchRef);
  const since = new Date(now.getTime() - 24 * 60 * 60_000);
  const identity = (column: string) => Prisma.raw(landingRepositoryIdentitySql(column));
  const [{ moves }] = await db.$queryRaw<[{ moves: number }]>`
    SELECT COUNT(*)::int AS "moves" FROM (
      SELECT job."landed_sha" AS "sha"
        FROM "project_integration_job" job
        JOIN "project_codebase" codebase ON codebase."id" = job."codebase_id"
       WHERE job."owner_id" = ${line.ownerId}::uuid
         AND job."kind" IN ('LAND_CANDIDATE', 'LAND_PROMOTION')
         AND job."state" = 'LANDED'
         AND job."landed_sha" IS NOT NULL
         AND job."target_ref" = ANY(${refs}::text[])
         AND job."finished_at" > ${since}::timestamptz AND job."finished_at" <= ${now}::timestamptz
         AND ${identity('codebase."canonical_repo_url"')} = ${line.repoKey}
      UNION
      SELECT receipt."target_sha_after"
        FROM "session_merge_receipt" receipt
        JOIN "session" s ON s."id" = receipt."session_id"
        JOIN "workspace" w ON w."id" = s."workspace_id"
       WHERE receipt."owner_id" = ${line.ownerId}::uuid
         AND receipt."result" = 'MERGED'
         AND receipt."target_branch" = ANY(${refs}::text[])
         AND receipt."created_at" > (${since}::timestamptz AT TIME ZONE 'UTC') AND receipt."created_at" <= (${now}::timestamptz AT TIME ZONE 'UTC')
         AND ${identity('w."repo_url"')} = ${line.repoKey}) moved`;
  return moves;
}

/**
 * Whether to suggest a hold to this landing's coordinator: its checks have started over twice because the branch moved,
 * holds are switched on for the repository, and nobody has asked for one yet (docs/landing-hold-design.md R2).
 */
export async function holdSuggestionFor(
  prisma: PrismaService, candidateId: string,
): Promise<{ projectId: string; rootCandidateId: string; candidateId: string; upstreamRef: string; startedOver: number } | null> {
  if (readLandingHoldSwitch().repoKeys.size === 0) return null;
  const candidate = await prisma.projectLandingCandidate.findUnique({
    where: { id: candidateId }, select: { projectId: true, codebaseId: true, upstreamRef: true },
  });
  if (!candidate) return null;
  const codebase = await prisma.projectCodebase.findUnique({ where: { id: candidate.codebaseId }, select: { canonicalRepoUrl: true } });
  const repoKey = landingRepositoryIdentity(codebase?.canonicalRepoUrl);
  if (!repoKey || !landingHoldEnabled(repoKey)) return null;
  const { ids, startedOver } = await chainOf(prisma, candidateId);
  if (startedOver < 2) return null;
  const rootCandidateId = ids[ids.length - 1]!;
  const asked = await prisma.landingHold.findFirst({ where: { rootCandidateId }, select: { id: true } });
  return asked ? null : { projectId: candidate.projectId, rootCandidateId, candidateId, upstreamRef: candidate.upstreamRef, startedOver };
}

const minutesBetween = (from: Date | null | undefined, to: Date | null | undefined): number =>
  from && to ? Math.max(0, (to.getTime() - from.getTime()) / 60_000) : 0;

/**
 * How long one round takes: Prepare, Plan, the slowest step of each stage, Judge. Measured on the newest round that
 * was judged — of this chain, else of the project, else on the same line — since an earlier one failed part way.
 * A step reused from an earlier round counts with the time it took there. Null when there is no such round.
 */
async function roundMinutes(db: Prisma.TransactionClient, candidate: {
  ownerId: string; projectId: string; serialKey: string; chain: string[];
}): Promise<number | null> {
  const [round] = await db.$queryRaw<Array<{ id: string; landingId: string; policySessionId: string | null }>>`
    SELECT c."id", c."landing_id" AS "landingId", c."policy_session_id" AS "policySessionId"
      FROM "project_landing_candidate" c
     WHERE c."owner_id" = ${candidate.ownerId}::uuid
       AND (c."project_id" = ${candidate.projectId}::uuid OR c."serial_key" = ${candidate.serialKey})
       AND c."gate_verdict" IN ('PASS', 'NEEDS_OWNER')
       AND NOT c."fast_carried"
     ORDER BY (c."id" = ANY(${candidate.chain}::uuid[])) DESC, (c."project_id" = ${candidate.projectId}::uuid) DESC,
              c."created_at" DESC, c."id" DESC
     LIMIT 1`;
  if (!round) return null;
  const [prepare, plan, steps, judge] = await Promise.all([
    db.projectIntegrationJob.findFirst({
      where: { landingId: round.landingId, kind: 'PREPARE_CANDIDATE', finishedAt: { not: null } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true, startedAt: true, finishedAt: true },
    }),
    db.projectLandingPlan.findUnique({ where: { candidateId: round.id }, select: { createdAt: true } }),
    db.projectLandingPlanStep.findMany({
      where: { candidateId: round.id, status: { not: 'AMENDED' } },
      select: { stageIndex: true, startedAt: true, finishedAt: true, reusedStepId: true },
    }),
    round.policySessionId
      ? db.session.findUnique({ where: { id: round.policySessionId }, select: { finishedAt: true } })
      : null,
  ]);
  const reused = await db.projectLandingPlanStep.findMany({
    where: { id: { in: steps.flatMap((step) => step.reusedStepId ?? []) } },
    select: { id: true, startedAt: true, finishedAt: true },
  });
  const slowest = new Map<number, number>();
  let checkedAt: Date | null = null;
  for (const step of steps) {
    const ran = reused.find((original) => original.id === step.reusedStepId) ?? step;
    slowest.set(step.stageIndex, Math.max(slowest.get(step.stageIndex) ?? 0, minutesBetween(ran.startedAt, ran.finishedAt)));
    if (step.finishedAt && (!checkedAt || step.finishedAt > checkedAt)) checkedAt = step.finishedAt;
  }
  const planning = minutesBetween(prepare?.finishedAt, plan?.createdAt);
  // Judging is a review session like planning, so a judge whose end was not recorded is taken to have needed as long.
  const judging = minutesBetween(checkedAt, judge?.finishedAt) || planning;
  const total = minutesBetween(prepare?.startedAt ?? prepare?.createdAt, prepare?.finishedAt)
    + planning + [...slowest.values()].reduce((sum, minutes) => sum + minutes, 0) + judging;
  return total > 0 ? total : null;
}

// ── Following the candidate ──────────────────────────────────────────────────────────────────────

async function lockLiveHoldInTx(tx: Prisma.TransactionClient, candidateId: string): Promise<LandingHold | null> {
  const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "landing_hold"
     WHERE "candidate_id" = ${candidateId}::uuid AND "state" IN ('REQUESTED', 'TAKING', 'HELD')
       FOR UPDATE`;
  return locked ? tx.landingHold.findUniqueOrThrow({ where: { id: locked.id } }) : null;
}

/** The end of a hold this transaction has locked. A request never held anything, so it only closes. */
async function endHoldInTx(tx: Prisma.TransactionClient, hold: LandingHold, end: HoldEnd, now: Date): Promise<void> {
  await tx.landingHold.update({
    where: { id: hold.id },
    data: hold.state === 'REQUESTED'
      ? { state: 'CLOSED', reason: 'OUTDATED', awaitingOwnerSince: null }
      : { state: 'DRAINING', outcome: end.outcome, reason: end.reason ?? null, endedAt: now, awaitingOwnerSince: null },
    select: { id: true },
  });
}

/** Whether the owner has this candidate's approval in front of them. */
async function waitsForOwner(
  tx: Prisma.TransactionClient,
  candidate: { id: string; projectId: string; state: string; ownerReviewHolder: string | null },
): Promise<boolean> {
  if (candidate.state !== 'AWAITING_OWNER') return false;
  if (ownerReviewHolderOf(candidate.ownerReviewHolder) === 'OWNER') return true;
  // The coordinator has it, and may have asked the owner about it instead of waiting for the card.
  const question = await tx.projectOpenItem.findFirst({
    where: {
      projectId: candidate.projectId,
      kind: 'COORDINATOR_QUESTION',
      state: 'OPEN',
      payload: { path: ['landingApproval', 'candidateId'], equals: candidate.id },
    },
    select: { id: true },
  });
  return question !== null;
}

/**
 * What `read` says of holds inside a transaction, or `without` when they cannot be read: the savepoint keeps a failed read
 * from ending the caller's transaction with it, so the write goes through as if no hold existed. A conflict with another
 * transaction is thrown on, since the caller tries that again as a whole.
 */
export async function orWithoutHolds<T>(tx: Prisma.TransactionClient, without: T, read: () => Promise<T>): Promise<T> {
  await tx.$executeRaw`SAVEPOINT landing_hold_check`;
  try {
    const found = await read();
    await tx.$executeRaw`RELEASE SAVEPOINT landing_hold_check`;
    return found;
  } catch (error) {
    holdUnreadable(error);
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT landing_hold_check`;
    return without;
  }
}

/** A conflict with another transaction is tried again as a whole; anything else means the hold cannot be read. */
export function holdUnreadable(error: unknown): null {
  if (classifyTransactionFault(error).retryable) throw error;
  logger.warn(`a landing hold could not be read, so the write goes through: ${(error as Error)?.message ?? error}`);
  return null;
}

/**
 * Bring a candidate's hold in line with the candidate, in the transaction that wrote it: every write that ends a
 * candidate, replaces it, or moves it into or out of AWAITING_OWNER calls this last. A candidate a catch-up replaced
 * hands its hold on, with the same limit; one that ended ends it. The caller holds the candidate's row.
 *
 * The candidate's write stands whatever happens here: a hold that cannot be read or written is left as it was, and ends at
 * its limit. A conflict with another transaction is thrown, so that the whole transaction is tried again.
 */
export async function followCandidateInTx(tx: Prisma.TransactionClient, candidateId: string, now = new Date()): Promise<void> {
  await tx.$executeRaw`SAVEPOINT landing_hold_follow`;
  try {
    await recordRoundEndInTx(tx, candidateId, now);
    await moveHoldWithCandidateInTx(tx, candidateId, now);
    await tx.$executeRaw`RELEASE SAVEPOINT landing_hold_follow`;
  } catch (error) {
    if (classifyTransactionFault(error).retryable) throw error;
    logger.warn(`the hold of landing candidate ${candidateId} could not follow it, so the landing goes on without: ${(error as Error)?.message ?? error}`);
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT landing_hold_follow`;
  }
}

async function moveHoldWithCandidateInTx(tx: Prisma.TransactionClient, candidateId: string, now: Date): Promise<void> {
  const hold = await lockLiveHoldInTx(tx, candidateId);
  if (!hold) return;
  const candidate = await tx.projectLandingCandidate.findUnique({
    where: { id: candidateId },
    select: { id: true, projectId: true, state: true, ownerReviewHolder: true },
  });
  if (candidate?.state === 'SUPERSEDED') {
    const catchUp = await tx.projectLandingCandidate.findFirst({
      where: { catchUpFromId: candidateId }, orderBy: { createdAt: 'desc' }, select: { id: true },
    });
    if (catchUp) {
      await tx.landingHold.update({
        where: { id: hold.id },
        data: {
          candidateId: catchUp.id, awaitingOwnerSince: null,
          ...(hold.state === 'HELD' ? { figures: await figuresWithRound(tx, hold, catchUp.id, now) } : {}),
        },
        select: { id: true },
      });
      return;
    }
  }
  const end = candidate ? END_BY_CANDIDATE_STATE[candidate.state] : END_BY_CANDIDATE_STATE.CANCELLED;
  if (end || !candidate) return endHoldInTx(tx, hold, end!, now);
  const waits = await waitsForOwner(tx, candidate);
  if (waits === (hold.awaitingOwnerSince !== null)) return;
  await tx.landingHold.update({
    where: { id: hold.id }, data: { awaitingOwnerSince: waits ? now : null }, select: { id: true },
  });
}

// ── Asking, starting, approving ──────────────────────────────────────────────────────────────────

export const outdated = (message: string) => new ConflictException({ code: 'LANDING_HOLD_OUTDATED', message });

interface HoldTarget {
  id: string;
  ownerId: string;
  projectId: string;
  serialKey: string;
  repoKey: string;
  branchRef: string;
}

/** The candidate a hold is for and the branch it would hold. Refused when it ended or its repository is not switched on. */
async function readTarget(
  prisma: PrismaService,
  input: { ownerId: string; projectId: string; candidateId: string },
): Promise<HoldTarget> {
  const candidate = await prisma.projectLandingCandidate.findFirst({
    where: { id: input.candidateId, projectId: input.projectId, ownerId: input.ownerId },
    select: { id: true, ownerId: true, projectId: true, serialKey: true, upstreamRef: true, codebaseId: true },
  });
  if (!candidate) throw new NotFoundException('landing candidate not found');
  const codebase = await prisma.projectCodebase.findUnique({
    where: { id: candidate.codebaseId }, select: { canonicalRepoUrl: true },
  });
  const repoKey = landingRepositoryIdentity(codebase?.canonicalRepoUrl);
  assertSwitchedOn(repoKey);
  return { ...candidate, repoKey, branchRef: `refs/heads/${branchName(candidate.upstreamRef)}` };
}

export function assertSwitchedOn(repoKey: string | null): asserts repoKey is string {
  if (repoKey && landingHoldEnabled(repoKey)) return;
  throw new ConflictException({
    code: 'LANDING_HOLD_DISABLED',
    message: 'Holding a branch is not switched on for this repository.',
  });
}

/** Locks the candidate, after its project (the parent of a new hold), and refuses one a hold can no longer help. */
async function lockHolderInTx(tx: Prisma.TransactionClient, candidate: { id: string; projectId: string; ownerId: string }): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "project" WHERE "id" = ${candidate.projectId}::uuid FOR KEY SHARE`;
  const [locked] = await tx.$queryRaw<Array<{ state: string }>>`
    SELECT "state" FROM "project_landing_candidate"
     WHERE "id" = ${candidate.id}::uuid AND "owner_id" = ${candidate.ownerId}::uuid
       FOR UPDATE`;
  if (!locked || END_BY_CANDIDATE_STATE[locked.state]) throw outdated('This landing has ended or moved on to a newer round.');
}

async function createRequestInTx(
  tx: Prisma.TransactionClient,
  target: HoldTarget,
  by: { sessionId?: string; userId?: string },
  now: Date,
): Promise<LandingHold> {
  const chain = await chainOf(tx, target.id);
  const checkMinutes = await roundMinutes(tx, { ...target, chain: chain.ids });
  const facts: LandingHoldRequestFacts = {
    checkMinutes: checkMinutes === null ? null : Math.round(checkMinutes),
    movesDuringChecks: chain.startedOver,
    movesLast24Hours: await movesLast24Hours(tx, target, now),
    defaultLimitMinutes: limitMinutesFor(checkMinutes),
    maxLimitMinutes: LANDING_HOLD_MAX_LIMIT_MINUTES,
  };
  return tx.landingHold.create({
    data: {
      ownerId: target.ownerId,
      repoKey: target.repoKey,
      branchRef: target.branchRef,
      projectId: target.projectId,
      rootCandidateId: chain.ids[chain.ids.length - 1]!,
      candidateId: target.id,
      state: 'REQUESTED',
      requestedAt: now,
      requestedBySessionId: by.sessionId ?? null,
      requestedById: by.userId ?? null,
      requestFacts: facts as unknown as Prisma.InputJsonValue,
    },
  });
}

/** Ask for a hold on this landing's branch. A chain that already has a request or a hold gets that one back. */
export async function requestHold(prisma: PrismaService, input: {
  ownerId: string;
  projectId: string;
  candidateId: string;
  requestedBySessionId?: string;
  requestedById?: string;
  now?: Date;
}): Promise<LandingHold> {
  const now = input.now ?? new Date();
  const target = await readTarget(prisma, input);
  return withTransactionRetry(prisma, async (tx) => {
    await lockHolderInTx(tx, target);
    return await lockLiveHoldInTx(tx, target.id)
      ?? createRequestInTx(tx, target, { sessionId: input.requestedBySessionId, userId: input.requestedById }, now);
  }, loggedRetry(logger, 'landingHold.request'));
}

/** A length of time a person chose: 1 minute to 3 hours. */
export function checkedMinutes(name: 'limitMinutes' | 'minutes' | 'extendMinutes', minutes: number): number {
  if (Number.isInteger(minutes) && minutes >= 1 && minutes <= LANDING_HOLD_MAX_LIMIT_MINUTES) return minutes;
  throw new BadRequestException(`${name} must be a whole number from 1 to ${LANDING_HOLD_MAX_LIMIT_MINUTES}`);
}

/** Start a hold on a landing nobody asked for one on. Takes over the request when there is one. */
export async function startHold(prisma: PrismaService, input: {
  ownerId: string;
  projectId: string;
  candidateId: string;
  approvedById: string;
  /** The server's computed limit when absent. */
  limitMinutes?: number;
  now?: Date;
}): Promise<LandingHold> {
  const target = await readTarget(prisma, input);
  return takeHold(prisma, target, input, async (tx, now) =>
    await lockLiveHoldInTx(tx, target.id) ?? createRequestInTx(tx, target, { userId: input.approvedById }, now));
}

/** The owner's yes to a request. */
export async function approveHold(prisma: PrismaService, input: {
  ownerId: string;
  holdId: string;
  approvedById: string;
  limitMinutes?: number;
  now?: Date;
}): Promise<LandingHold> {
  const request = await readHold(prisma, input);
  assertSwitchedOn(request.repoKey);
  const target = { ...request, id: request.candidateId };
  return takeHold(prisma, target, input, async (tx) => {
    const live = await lockLiveHoldInTx(tx, target.id);
    if (live?.id !== request.id) throw outdated('This request is no longer open.');
    return live;
  });
}

/** The hold's figures with one more entry in `letFirst`: what was let in past it, by whom and when. */
export function withLetFirst(hold: LandingHold, item: { kind: string; id: string; allowedById: string }, at: Date): Prisma.InputJsonObject {
  const figures = hold.figures as Prisma.InputJsonObject & { letFirst?: Prisma.InputJsonValue[] };
  return { ...figures, letFirst: [...(figures.letFirst ?? []), { ...item, allowedAt: at.toISOString() }] };
}

/** Before any row lock: one start of a hold on this branch, one landing let into it, or one item let in past it, at a time. */
export async function lockHeldBranchInTx(
  tx: Prisma.TransactionClient, line: { ownerId: string; repoKey: string; branchRef: string },
): Promise<void> {
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(4002522, hashtext(${`${line.ownerId} ${line.repoKey} ${line.branchRef}`}))`;
}

/**
 * REQUESTED → TAKING, then straight on to HELD when no write is under way. The advisory lock makes two starts on one
 * branch take turns, so the second is told who has it; `landing_hold_active_key` is what makes two holds impossible.
 */
async function takeHold(
  prisma: PrismaService,
  target: { id: string; ownerId: string; projectId: string; repoKey: string; branchRef: string },
  input: { approvedById: string; limitMinutes?: number; now?: Date },
  requestInTx: (tx: Prisma.TransactionClient, now: Date) => Promise<LandingHold>,
): Promise<LandingHold> {
  const chosenLimit = input.limitMinutes === undefined ? null : checkedMinutes('limitMinutes', input.limitMinutes);
  const now = input.now ?? new Date();
  const line = { ownerId: target.ownerId, repoKey: target.repoKey, branchRef: target.branchRef };
  const taken = await withTransactionRetry(prisma, async (tx) => {
    await lockHeldBranchInTx(tx, line);
    await lockHolderInTx(tx, { id: target.id, projectId: target.projectId, ownerId: target.ownerId });
    const request = await requestInTx(tx, now);
    // Pressed twice: it has the branch already.
    if (request.state !== 'REQUESTED') return request;
    const ended = await tx.landingHold.findFirst({ where: { ...line, state: 'DRAINING' }, select: { id: true } });
    if (ended) await freeWhenIdle(tx, ended, now);
    const other = await tx.landingHold.findFirst({
      where: { ...line, state: { in: ACTIVE_STATES } },
      select: { id: true, projectId: true, candidateId: true },
    });
    if (other) {
      throw new ConflictException({
        code: 'LANDING_HOLD_TAKEN',
        message: `Another landing already holds ${branchName(line.branchRef)}.`,
        takenBy: { holdId: other.id, projectId: other.projectId, candidateId: other.candidateId },
      });
    }
    const facts = request.requestFacts as unknown as LandingHoldRequestFacts;
    await tx.landingHold.update({
      where: { id: request.id },
      data: {
        state: 'TAKING',
        approvedAt: now,
        approvedById: input.approvedById,
        limitMinutes: chosenLimit ?? facts.defaultLimitMinutes,
        takingAt: now,
        // The owner's 15 minutes count from the start of the hold, not from a wait before it.
        awaitingOwnerSince: null,
      },
      select: { id: true },
    });
    await followCandidateInTx(tx, target.id, now);
    return tx.landingHold.findUniqueOrThrow({ where: { id: request.id } });
  }, loggedRetry(logger, 'landingHold.take'));
  await settleTakingHold(prisma, taken.id, now);
  return prisma.landingHold.findUniqueOrThrow({ where: { id: taken.id } });
}

async function readHold(prisma: PrismaService, input: { ownerId: string; holdId: string }): Promise<LandingHold> {
  const hold = await prisma.landingHold.findFirst({ where: { id: input.holdId, ownerId: input.ownerId } });
  if (!hold) throw new NotFoundException('landing hold not found');
  return hold;
}

// ── Taking the branch ────────────────────────────────────────────────────────────────────────────

/** TAKING → HELD once every write that was under way has finished or lost its runner. The limit counts from here. */
async function settleTakingHold(prisma: PrismaService, holdId: string, now: Date): Promise<void> {
  const hold = await prisma.landingHold.findFirst({ where: { id: holdId, state: 'TAKING' } });
  if (!hold) return;
  if (await writeUnderWay(prisma, hold, new Date(now.getTime() - LANDING_HOLD_LOST_WRITE_MS))) return;
  await withTransactionRetry(prisma, async (tx) => {
    const taking = await lockHoldInTx(tx, holdId);
    if (taking?.state !== 'TAKING') return;
    await tx.landingHold.update({
      where: { id: holdId },
      data: {
        state: 'HELD', heldAt: now, expiresAt: new Date(now.getTime() + taking.limitMinutes! * 60_000),
        figures: await figuresWithRound(tx, taking, taking.candidateId, now),
      },
      select: { id: true },
    });
  }, loggedRetry(logger, 'landingHold.settleTaking'));
}

// ── A person's or coordinator's words about it ───────────────────────────────────────────────────

/** The owner's no to a request. */
export async function declineHold(prisma: PrismaService, input: { ownerId: string; holdId: string }): Promise<LandingHold> {
  await prisma.landingHold.updateMany({
    where: { id: input.holdId, ownerId: input.ownerId, state: 'REQUESTED' },
    data: { state: 'CLOSED', reason: 'DECLINED' },
  });
  const hold = await readHold(prisma, input);
  if (hold.reason !== 'DECLINED') throw outdated('This request is no longer open.');
  return hold;
}

/** Give the branch back early. The landing goes on without it. Releasing one that has ended changes nothing. */
export async function releaseHold(prisma: PrismaService, input: {
  ownerId: string;
  holdId: string;
  /** The person who releases it; absent for a session. Whoever approved the hold is not told of their own release. */
  releasedById?: string;
  now?: Date;
}): Promise<LandingHold> {
  const now = input.now ?? new Date();
  const { approvedById } = await readHold(prisma, input);
  const theirOwn = input.releasedById !== undefined && input.releasedById === approvedById;
  await prisma.landingHold.updateMany({
    where: { id: input.holdId, ownerId: input.ownerId, state: { in: ['TAKING', 'HELD'] } },
    data: {
      state: 'DRAINING', outcome: 'RELEASED', endedAt: now, awaitingOwnerSince: null,
      ...(theirOwn ? { resultNotifiedAt: now } : {}),
    },
  });
  const hold = await readHold(prisma, input);
  if (hold.state === 'REQUESTED' || hold.state === 'CLOSED') throw outdated('This landing does not hold the branch.');
  await freeIdleHolds(prisma, now, { ownerId: hold.ownerId, repoKey: hold.repoKey, branchRef: hold.branchRef });
  return readHold(prisma, input);
}

/** Add time to a hold that has the branch: from its limit, or from now when that has just passed. */
export async function extendHold(prisma: PrismaService, input: {
  ownerId: string;
  holdId: string;
  minutes?: number;
  now?: Date;
}): Promise<LandingHold> {
  const now = input.now ?? new Date();
  const minutes = checkedMinutes('minutes', input.minutes ?? LANDING_HOLD_EXTENSION_MINUTES);
  const extended = await prisma.$executeRaw`
    UPDATE "landing_hold"
       SET "expires_at" = GREATEST("expires_at", ${now}::timestamptz) + make_interval(mins => ${minutes}::int),
           "extension_count" = "extension_count" + 1,
           "extended_minutes" = "extended_minutes" + ${minutes}::int,
           "reminded_at" = NULL
     WHERE "id" = ${input.holdId}::uuid AND "owner_id" = ${input.ownerId}::uuid AND "state" = 'HELD'`;
  const hold = await readHold(prisma, input);
  if (extended === 0) throw outdated('This landing does not hold the branch.');
  return hold;
}

// ── What people are told ─────────────────────────────────────────────────────────────────────────

/**
 * The holds that end within 15 minutes and have not been announced yet, each handed out once: whoever gets it announces
 * it. An extension clears the mark, so the new end is announced too. A holder that has passed and is landing is left out,
 * since its limit no longer cuts it off.
 */
export async function claimHoldReminders(prisma: PrismaService, now = new Date()): Promise<LandingHold[]> {
  const claimed = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "landing_hold" hold
       SET "reminded_at" = ${now}::timestamptz
     WHERE hold."state" = 'HELD' AND hold."reminded_at" IS NULL
       AND hold."expires_at" > ${now}::timestamptz
       AND hold."expires_at" <= ${new Date(now.getTime() + LANDING_HOLD_REMINDER_MS)}::timestamptz
       AND NOT EXISTS (SELECT 1 FROM "project_landing_candidate" holder
                        WHERE holder."id" = hold."candidate_id" AND holder."state" IN ('QUEUED_TO_LAND', 'LANDING'))
    RETURNING hold."id"`;
  return prisma.landingHold.findMany({ where: { id: { in: claimed.map(({ id }) => id) } } });
}

/** The holds that ended and whose approver has not been told how, each handed out once. */
export async function claimHoldResults(prisma: PrismaService, now = new Date()): Promise<LandingHold[]> {
  const claimed = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "landing_hold"
       SET "result_notified_at" = ${now}::timestamptz
     WHERE "state" IN ('DRAINING', 'FREE') AND "result_notified_at" IS NULL AND "approved_by_id" IS NOT NULL
    RETURNING "id"`;
  return prisma.landingHold.findMany({ where: { id: { in: claimed.map(({ id }) => id) } } });
}

// ── The reaper ───────────────────────────────────────────────────────────────────────────────────

/**
 * DRAINING → FREE where nothing waits for the branch and nothing is moving it. A line that has something in it is worked
 * off by LandingHoldLineService, which frees the branch at its end.
 */
async function freeIdleHolds(
  prisma: PrismaService, now: Date, line: { ownerId?: string; repoKey?: string; branchRef?: string } = {},
): Promise<void> {
  const ended = await prisma.landingHold.findMany({ where: { ...line, state: 'DRAINING' }, select: { id: true } });
  for (const { id } of ended) {
    await withTransactionRetry(prisma, (tx) => freeWhenIdle(tx, { id }, now), loggedRetry(logger, 'landingHold.free'));
  }
}

/** Whether nothing that waited for the branch of a hold that has ended can still go in, and nothing is moving the branch. */
export async function lineIsEmpty(db: Prisma.TransactionClient, hold: LandingHold, now: Date): Promise<boolean> {
  return hold.turnKind === null
    && !await writeUnderWay(db, hold, new Date(now.getTime() - LANDING_HOLD_LOST_WRITE_MS))
    && !await nextInLine(db, hold);
}

/** The same for one hold. Its row is locked first, and a merge joins a line under that lock, so none is missed. */
async function freeWhenIdle(tx: Prisma.TransactionClient, which: { id: string }, now: Date): Promise<void> {
  const hold = await lockHoldInTx(tx, which.id);
  if (hold?.state !== 'DRAINING' || !await lineIsEmpty(tx, hold, now)) return;
  await tx.landingHold.update({ where: { id: hold.id }, data: { state: 'FREE', freedAt: now }, select: { id: true } });
}

/**
 * The once-a-minute pass over every request and hold, which reads only the database and so carries on after a restart.
 * It takes branches whose writes have finished, ends holds at their limit or after 15 minutes without the owner's
 * answer, ends them all where the switch was turned off, and catches up with any candidate that moved without its hold.
 * It never writes a candidate. One hold that fails is logged and tried again a minute later.
 */
export async function reapLandingHolds(prisma: PrismaService, now = new Date()): Promise<void> {
  const holds = await prisma.landingHold.findMany({ where: { state: { in: LIVE_STATES } }, select: { id: true } });
  const { repoKeys } = readLandingHoldSwitch();
  for (const { id } of holds) {
    try {
      await reapHold(prisma, id, repoKeys, now);
      await settleTakingHold(prisma, id, now);
    } catch (error) {
      logger.warn(`landing hold ${id} was not looked after: ${(error as Error)?.message ?? error}`);
    }
  }
  await freeIdleHolds(prisma, now);
}

async function reapHold(prisma: PrismaService, holdId: string, repoKeys: Set<string>, now: Date): Promise<void> {
  await withTransactionRetry(prisma, async (tx) => {
    const seen = await tx.landingHold.findUnique({ where: { id: holdId }, select: { candidateId: true } });
    if (!seen) return;
    const [candidate] = await tx.$queryRaw<Array<{ state: string }>>`
      SELECT "state" FROM "project_landing_candidate" WHERE "id" = ${seen.candidateId}::uuid FOR UPDATE`;
    await followCandidateInTx(tx, seen.candidateId, now);
    // Gone when it ended, or moved to a catch-up: that one is for the next pass, with its own candidate locked.
    const hold = await lockLiveHoldInTx(tx, seen.candidateId);
    if (!hold) return;
    if (!repoKeys.has(hold.repoKey)) return endHoldInTx(tx, hold, { outcome: 'RELEASED', reason: 'SWITCHED_OFF' }, now);
    if (hold.state === 'REQUESTED') return;
    // It passed and is landing: the limit does not cut it off.
    if (candidate?.state === 'QUEUED_TO_LAND' || candidate?.state === 'LANDING') return;
    if (hold.awaitingOwnerSince && now.getTime() - hold.awaitingOwnerSince.getTime() >= LANDING_HOLD_OWNER_ANSWER_MS) {
      return endHoldInTx(tx, hold, { outcome: 'EXPIRED', reason: 'OWNER_NO_ANSWER' }, now);
    }
    // TAKING has no end time yet; one that never gets the branch is given up after as long as it asked for.
    const expiresAt = hold.expiresAt ?? new Date(hold.takingAt!.getTime() + hold.limitMinutes! * 60_000);
    if (expiresAt <= now) await endHoldInTx(tx, hold, { outcome: 'EXPIRED' }, now);
  }, loggedRetry(logger, 'landingHold.reap'));
}
