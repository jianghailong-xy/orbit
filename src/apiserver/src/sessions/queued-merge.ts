import { Logger } from '@nestjs/common';
import { Prisma, type LandingHold, type Session } from '@prisma/client';
import {
  readMergeRecovery, type BranchCommit, type MergeHeldFor, type QueuedBehindHoldAnswer, type QueuedMergeDto, type QueuedMergeSkip,
  type SessionMergeHoldDto,
} from '@orbit/shared';

import { hiddenWork, type WorkViewer } from '../auth/work-visibility';
import type { PrismaService } from '../prisma/prisma.service';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { holdOnBranch, landingHoldsInUse, mustWaitFor } from '../projects/landing-hold-check';
import { lineOf } from '../projects/landing-hold-line';
import { branchName } from '../projects/project-criterion-landing';

/**
 * A session merge that waits for a held branch (docs/design/parallel-landing-queue.md §3.12.3): an intent on the session
 * row, `merge_held_*`, and not a `pending` merge, so the session goes on working. It keeps the commit it had. What
 * queues one and what sends it is SessionsService (queueMerge, dispatchQueuedMerge); whose turn it is,
 * projects/landing-hold-line.service.ts.
 */

const logger = new Logger('QueuedMerge');

/** Out of the line: every `merge_held_*` column empty. */
export const QUEUED_MERGE_CLEARED = {
  mergeHeldAt: null,
  mergeHeldHoldId: null,
  mergeHeldTarget: null,
  mergeHeldSha: null,
  mergeHeldShaAskedAt: null,
  mergeHeldBy: null,
  mergeHeldById: null,
  mergeHeldBySessionId: null,
  mergeHeldRunnerId: null,
  mergeHeldPreviewId: null,
  mergeHeldSkippedAt: null,
  mergeHeldSkippedReason: null,
} as const satisfies Prisma.SessionUncheckedUpdateInput;

/** A session row as clients read it: `queuedMerge` says what these columns hold. */
export function withoutQueuedMergeColumns<T extends object>(row: T): Omit<T, keyof typeof QUEUED_MERGE_CLEARED | 'mergeWaitedHoldId' | 'mergeWaitedSince' | 'mergeRequestedBySessionId'> {
  const internal = new Set([...Object.keys(QUEUED_MERGE_CLEARED), 'mergeWaitedHoldId', 'mergeWaitedSince', 'mergeRequestedBySessionId']);
  return Object.fromEntries(Object.entries(row).filter(([key]) => !internal.has(key))) as never;
}

/** How long a merge sent on its turn may wait for a runner to take it up. */
export const QUEUED_MERGE_CLAIM_MS = 90_000;
/** A report that arrives this soon after a merge was asked for may have been read before it. */
const REPORT_SETTLES_AFTER_MS = 10_000;

/** The branch it goes into; null while nobody has named it. */
export const queuedMergeBranch = (session: Pick<Session, 'mergeHeldTarget' | 'mergeDefaultTarget'>): string | null =>
  session.mergeHeldTarget ?? session.mergeDefaultTarget;

const commitsOf = (session: Pick<Session, 'branchCommits'>): BranchCommit[] =>
  (Array.isArray(session.branchCommits) ? session.branchCommits : []) as unknown as BranchCommit[];

/**
 * The branch's tip at the moment the merge was asked for. `branch_sha` is what the runner reported last, up to half a
 * minute before; a later report lists the commits with their times. Only a commit made on top of the recorded one is
 * taken: after a rebase or an amend the recorded one stays.
 */
function commitAsked(session: Pick<Session, 'branchCommits' | 'baseSha' | 'mergeHeldSha' | 'mergeHeldShaAskedAt'>): string | null {
  const commits = commitsOf(session);
  const recorded = commits.findIndex((commit) => commit.sha === session.mergeHeldSha);
  if (recorded < 0 && session.mergeHeldSha !== null && session.mergeHeldSha !== session.baseSha) return session.mergeHeldSha;
  // A commit time has whole seconds, so the asking second counts in full.
  const asked = Math.floor(session.mergeHeldShaAskedAt!.getTime() / 1000);
  const newer = (recorded < 0 ? commits : commits.slice(0, recorded))
    .find((commit) => Math.floor(Date.parse(commit.committedAt) / 1000) <= asked);
  return newer?.sha ?? session.mergeHeldSha;
}

/** The commit a queued merge goes in with, and whether that is settled or still waits for the runner's next report. */
export function queuedCommit(
  session: Pick<Session, 'branchCommits' | 'baseSha' | 'mergeHeldSha' | 'mergeHeldShaAskedAt'>,
): string | null {
  return session.mergeHeldShaAskedAt ? commitAsked(session) : session.mergeHeldSha;
}

/**
 * Settle the commit of a queued merge on the first report made after it was asked for. Called once a runner's report is on
 * the row; commits made later never move it.
 */
export async function settleQueuedCommit(prisma: PrismaService, sessionId: string, now = new Date()): Promise<void> {
  if (!landingHoldsInUse()) return;
  const session = await prisma.session.findFirst({
    where: { id: sessionId, mergeHeldAt: { not: null }, mergeHeldShaAskedAt: { lte: new Date(now.getTime() - REPORT_SETTLES_AFTER_MS) } },
    select: { branchCommits: true, baseSha: true, mergeHeldSha: true, mergeHeldShaAskedAt: true },
  });
  if (!session) return;
  await prisma.session.updateMany({
    where: { id: sessionId, mergeHeldAt: { not: null }, mergeHeldSha: session.mergeHeldSha, mergeHeldShaAskedAt: session.mergeHeldShaAskedAt },
    data: { mergeHeldSha: commitAsked(session), mergeHeldShaAskedAt: null },
  });
}

/** Commits the branch has beyond the queued one. */
function newerCommits(session: Pick<Session, 'branchCommits' | 'branchSha'>, sourceSha: string | null): number {
  if (!sourceSha || session.branchSha === sourceSha) return 0;
  return Math.max(0, commitsOf(session).findIndex((commit) => commit.sha === sourceSha));
}

// ── Back into the line ───────────────────────────────────────────────────────────────────────────

/**
 * Put a `pending` merge that has not begun into the line of the branch it goes into (§3.12.2). `claim` is the runner
 * process that has just claimed it and has not been handed it yet; without one it must be unclaimed. Without `skipped` it
 * moves only if the branch is held and it is not its turn; with it, it was sent on its turn and nobody took it up. A merge
 * that waited before goes back to its place, any other stands where it was asked for. Returns whether it moved.
 */
export async function moveMergeToLine(prisma: PrismaService, input: {
  sessionId: string;
  operationId: string;
  claim?: { leaseOwner: string; requestedAt: Date | null };
  skipped?: QueuedMergeSkip;
  now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  return withTransactionRetry(prisma, async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "session" WHERE "id" = ${input.sessionId}::uuid FOR UPDATE`;
    const session = await tx.session.findUnique({
      where: { id: input.sessionId }, include: { workspace: { select: { repoUrl: true } } },
    });
    if (session?.mergeStatus !== 'pending' || session.mergeOperationId !== input.operationId
        || session.mergeOperationOwner !== (input.claim?.leaseOwner ?? null)
        || (session.mergeRecoveryAction ?? 'apply') !== 'apply') return false;
    const held = input.skipped ? null : await mustWaitFor(tx, {
      ownerId: session.ownerId, repoUrl: session.workspace?.repoUrl, branch: session.mergeTarget ?? session.mergeDefaultTarget,
      kind: 'SESSION_MERGE', id: session.id,
    }, { lock: true });
    const holdId = held?.id ?? (input.skipped ? session.mergeWaitedHoldId : null);
    if (!holdId) return false;
    const recovery = session.mergeRecoveryAction ? readMergeRecovery(session.mergeRecovery) : null;
    const askedAt = input.claim?.requestedAt ?? session.mergeRequestedAt ?? now;
    await tx.session.update({
      where: { id: session.id },
      data: {
        mergeStatus: null,
        mergeOperationId: null,
        mergeOperationOwner: null,
        mergeWaitedHoldId: null,
        mergeWaitedSince: null,
        mergeHeldAt: session.mergeWaitedSince ?? askedAt,
        mergeHeldHoldId: holdId,
        mergeHeldTarget: session.mergeTarget,
        mergeHeldSha: recovery?.sourceSha ?? session.mergePinnedSha ?? session.branchSha,
        mergeHeldShaAskedAt: recovery || session.mergePinnedSha ? null : askedAt,
        mergeHeldBy: session.mergeRequestedBy,
        mergeHeldById: session.mergeRequestedById,
        mergeHeldBySessionId: session.mergeRequestedBySessionId,
        mergeHeldRunnerId: session.assignedRunnerId,
        mergeHeldPreviewId: recovery?.previewId ?? null,
        mergeHeldSkippedAt: input.skipped ? now : null,
        mergeHeldSkippedReason: input.skipped ?? null,
      },
      select: { id: true },
    });
    return true;
  }, loggedRetry(logger, 'queuedMerge.moveToLine'));
}

// ── What a reader is told ────────────────────────────────────────────────────────────────────────

/** What a hold is for: its one task's title, else its project's. Work this viewer does not see is private and nothing else. */
export async function heldForOf(db: Prisma.TransactionClient, viewer: WorkViewer, hold: LandingHold): Promise<MergeHeldFor> {
  if ((await hiddenWork(db, viewer, [hold.projectId])).size > 0) {
    return { projectId: null, candidateId: null, title: null, private: true };
  }
  const [project, candidate] = await Promise.all([
    db.project.findUnique({ where: { id: hold.projectId }, select: { title: true } }),
    db.projectLandingCandidate.findUnique({ where: { id: hold.candidateId }, select: { sourceTaskIds: true } }),
  ]);
  const task = candidate?.sourceTaskIds.length === 1
    ? await db.task.findUnique({ where: { id: candidate.sourceTaskIds[0]! }, select: { title: true } }) : null;
  return { projectId: hold.projectId, candidateId: hold.candidateId, title: task?.title ?? project?.title ?? null, private: false };
}

const heldUntil = (hold: LandingHold): string | null => (hold.state === 'HELD' ? hold.expiresAt!.toISOString() : null);

/** `queuedMerge` of a session row; null when nothing waits. The branch's own hold now, else the one it met. */
export async function queuedMergeDto(
  db: Prisma.TransactionClient, viewer: WorkViewer, session: Session & { workspace?: { repoUrl: string | null } | null },
): Promise<QueuedMergeDto | null> {
  if (!session.mergeHeldAt) return null;
  const branch = queuedMergeBranch(session);
  const hold = await holdOnBranch(db, { ownerId: session.ownerId, repoUrl: session.workspace?.repoUrl, branch })
    ?? await db.landingHold.findUnique({ where: { id: session.mergeHeldHoldId! } });
  if (!hold) return null;
  const place = (await lineOf(db, hold)).findIndex((item) => item.kind === 'SESSION_MERGE' && item.id === session.id);
  const sourceSha = queuedCommit(session);
  const newer = session.mergeHeldPreviewId ? 0 : newerCommits(session, sourceSha);
  return {
    holdId: hold.id,
    branch: branch && branchName(branch),
    holdState: hold.state,
    heldFor: await heldForOf(db, viewer, hold),
    heldUntil: heldUntil(hold),
    position: Math.max(place, 0) + 1,
    sourceSha,
    newerCommits: newer,
    queuedAt: session.mergeHeldAt.toISOString(),
    requestedBy: session.mergeHeldBy === 'AGENT' ? 'AGENT' : 'USER',
    skippedAt: session.mergeHeldSkippedAt?.toISOString() ?? null,
    skippedReason: session.mergeHeldSkippedReason as QueuedMergeSkip | null,
    mayNeedRecheck: session.mergeHeldPreviewId !== null,
    actions: { cancel: true, includeNewer: newer > 0 },
  };
}

/** `mergeHold` of a session with nothing queued: the hold a merge pressed now would wait for. */
export async function mergeHoldDto(
  db: Prisma.TransactionClient, viewer: WorkViewer,
  session: Pick<Session, 'id' | 'ownerId' | 'mergeDefaultTarget'> & { workspace?: { repoUrl: string | null } | null }, target: string | null,
): Promise<SessionMergeHoldDto | null> {
  const branch = target ?? session.mergeDefaultTarget;
  const hold = await mustWaitFor(db, {
    ownerId: session.ownerId, repoUrl: session.workspace?.repoUrl, branch, kind: 'SESSION_MERGE', id: session.id,
  });
  return hold && {
    holdId: hold.id, branch: branch && branchName(branch), heldFor: await heldForOf(db, viewer, hold), heldUntil: heldUntil(hold),
  };
}

/** What whoever asked for a merge that waits is answered with. */
export function queuedBehindHold(sessionId: string, queued: QueuedMergeDto, agent: boolean): QueuedBehindHoldAnswer {
  const branch = queued.branch ?? 'the branch';
  return {
    ok: true,
    outcome: 'QUEUED_BEHIND_HOLD',
    sessionId,
    holdId: queued.holdId,
    branch: queued.branch,
    heldFor: queued.heldFor.title,
    position: queued.position,
    sourceSha: queued.sourceSha,
    newerCommits: queued.newerCommits,
    heldUntil: queued.heldUntil,
    ...(queued.mayNeedRecheck ? { mayNeedRecheck: true as const } : {}),
    next: (agent ? 'End your turn. Orbit merges this commit when its turn comes and wakes you with the receipt. '
      : 'Orbit merges this commit when its turn comes and tells you how it went. ')
      + (queued.mayNeedRecheck ? `It was checked against ${branch} as it is now, so it has to be checked again if ${branch} moves first. ` : '')
      + (agent ? `If you must test on the new ${branch} first, cancel this queued merge and watch for "${branch} is free".` : ''),
  };
}
