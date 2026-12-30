import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma, type LandingHold, type Session } from '@prisma/client';
import type { MergeFirstBody, MergeFirstResponse, QueuedMergeSkip } from '@orbit/shared';

import { personOf } from '../auth/work-people';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { answerersOf } from '../push/work-recipient';
import { mergeQueueTurnId, queuedMergeResult, queuedMergeSkipped, type QueuedMergeOutcome } from '../sessions/merge-queue-turn';
import { QUEUED_MERGE_CLAIM_MS, moveMergeToLine } from '../sessions/queued-merge';
import { SessionsService } from '../sessions/sessions.service';
import { LANDING_HOLD_LOST_WRITE_MS, assertSwitchedOn, checkedMinutes, lockHeldBranchInTx, outdated, withLetFirst } from './landing-hold';
import { holdsWithOpenWaits, recordLeftInTx, recordLineWaitsInTx, recordSkipInTx } from './landing-hold-figures';
import { lineOf, lockHoldInTx, mergesOutOfLine, nextInLine, unclaimedMergesInto, writeUnderWay, type LineItem } from './landing-hold-line';
import { branchName } from './project-criterion-landing';

/** How LandingCandidateService lands a waiting candidate whose turn it is, and takes back one no runner took up. */
export interface LandingTurns {
  land(serialKey: string): Promise<unknown>;
  takeBack(candidateId: string, now: Date): Promise<boolean>;
}

/** How PullRequestDoorService merges a pull request whose turn it is. */
export interface PullRequestTurns {
  /** Reads it again and asks GitHub to merge it. While it is being read already, that read does it and this answers at once. */
  merge(pullRequestId: string): Promise<void>;
}

type Kind = LineItem['kind'];
type Step = { do: 'NOTHING' | 'FREED' } | { do: 'SEND' | 'TAKE_BACK'; kind: Kind; id: string; hold: LandingHold };

/** A line longer than this goes on at the next pass. */
const STEPS_PER_PASS = 100;

/**
 * Lets in what waited for a branch, one at a time and in the order it was asked for, once its hold has ended
 * (docs/landing-hold-design.md R7, docs/design/parallel-landing-queue.md §3.12.2). The hold row says whose turn it is.
 * One step chooses it with that row alone locked; a write of its own then sends it, or a runner takes it up. Both are repeated by the pass of
 * the once-a-minute reaper, which reads only the database, so nothing is lost to a restart between them, and every way a
 * merge can settle is noticed. The branch is free when nothing is left that can go.
 */
@Injectable()
export class LandingHoldLineService {
  private readonly logger = new Logger(LandingHoldLineService.name);
  private landings?: LandingTurns;
  private pullRequests?: PullRequestTurns;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly sessions?: SessionsService,
    @Optional() private readonly push?: PushService,
  ) {
    this.sessions?.setMergeLine?.(() => void this.advance());
  }

  setLandings(turns: LandingTurns): void {
    this.landings = turns;
  }

  setPullRequests(turns: PullRequestTurns): void {
    this.pullRequests = turns;
  }

  /**
   * One pass over every line, and over the merges that belong to none any more. It does not depend on the switch: a
   * repository taken off it lets its queued merges in, in order. Never throws.
   */
  async advance(now?: Date): Promise<void> {
    try {
      const holds = await this.prisma.landingHold.findMany({
        where: { state: { in: ['TAKING', 'HELD', 'DRAINING'] } }, orderBy: [{ takingAt: 'asc' }, { id: 'asc' }],
      });
      for (const hold of holds) {
        await this.quietly(`landing hold ${hold.id}`, async () => {
          for (const merge of await unclaimedMergesInto(this.prisma, hold)) {
            await moveMergeToLine(this.prisma, { sessionId: merge.id, operationId: merge.operationId, now });
          }
          await this.work(hold.id, now);
        });
      }
      await this.sendOutOfLine(now ?? new Date());
      await this.closeLeft(now ?? new Date());
      await this.tellResults();
    } catch (error) {
      this.logger.warn(`the lines of held branches were not worked off: ${(error as Error)?.message ?? error}`);
    }
  }

  // ── Merge now ──────────────────────────────────────────────────────────────────────────────────

  /**
   * Let one ready item go in while the hold goes on (docs/landing-hold-design.md R8): it is given the turn, and from there
   * goes in like anything whose turn has come, past every other gate. The hold keeps its end unless `extendMinutes` says
   * otherwise. Who may do this is the caller's to decide. `figures.letFirst` keeps what was let in, by whom and when.
   */
  async letFirst(input: MergeFirstBody & { ownerId: string; holdId: string; allowedById: string }): Promise<Omit<MergeFirstResponse, 'hold'>> {
    const now = new Date();
    const extendMinutes = input.extendMinutes === undefined ? null : checkedMinutes('extendMinutes', input.extendMinutes);
    const seen = await this.prisma.landingHold.findFirst({ where: { id: input.holdId, ownerId: input.ownerId } });
    if (!seen) throw new NotFoundException('landing hold not found');
    assertSwitchedOn(seen.repoKey);
    const busy = (message: string) => new ConflictException({ code: 'LANDING_HOLD_BUSY', message });
    await withTransactionRetry(this.prisma, async (tx) => {
      // The lock a landing is let into the branch under, so the holder does not begin to land meanwhile.
      await lockHeldBranchInTx(tx, seen);
      const hold = await lockHoldInTx(tx, seen.id);
      if (hold?.state === 'TAKING') throw busy('The merges that were already under way are still finishing. Try again in a moment.');
      if (hold?.state !== 'HELD') throw outdated('This landing does not hold the branch.');
      // Pressed twice: it is going in already.
      if (hold.turnKind === input.kind && hold.turnId === input.id) return;
      const holder = await tx.projectLandingCandidate.findUnique({ where: { id: hold.candidateId }, select: { state: true } });
      if (holder?.state === 'LANDING') throw busy('The landing that holds the branch is going in now.');
      if (hold.turnKind || await writeUnderWay(tx, hold, new Date(now.getTime() - LANDING_HOLD_LOST_WRITE_MS))) {
        throw busy('Another merge is going in now. Try again when it has finished.');
      }
      if (!(await lineOf(tx, hold)).some((item) => item.kind === input.kind && item.id === input.id)) {
        throw new ConflictException({
          code: 'LANDING_HOLD_ITEM_NOT_READY',
          message: 'Only a merge that waits in line, or a landing that has passed its checks and waits to land, can go in first.',
        });
      }
      await tx.landingHold.update({
        where: { id: hold.id },
        data: {
          turnKind: input.kind, turnId: input.id, turnAt: now,
          figures: withLetFirst(hold, { kind: input.kind, id: input.id, allowedById: input.allowedById }, now),
          ...(extendMinutes === null ? {} : {
            expiresAt: new Date(Math.max(hold.expiresAt!.getTime(), now.getTime()) + extendMinutes * 60_000),
            extensionCount: { increment: 1 }, extendedMinutes: { increment: extendMinutes }, remindedAt: null,
          }),
        },
        select: { id: true },
      });
    }, loggedRetry(this.logger, 'landingHoldLine.letFirst'));
    // The turn stands on the hold's row, so a dispatch that fails here is made by the next pass.
    await this.quietly(`landing hold ${seen.id}`, () => this.work(seen.id));
    return this.wentFirst(input, now);
  }

  /** What became of an item that was let go first at `since`, as its own row says. */
  private async wentFirst({ kind, id }: MergeFirstBody, since: Date): Promise<Omit<MergeFirstResponse, 'hold'>> {
    const answer = (outcome: MergeFirstResponse['outcome'], more: { reason?: QueuedMergeSkip; message?: string } = {}) =>
      ({ outcome, reason: more.reason ?? null, message: more.message ?? null });
    if (kind === 'PROJECT_LANDING') {
      const candidate = await this.prisma.projectLandingCandidate.findUnique({ where: { id }, select: { state: true, landSkippedAt: true } });
      if (candidate?.state === 'LANDED') return answer('MERGED');
      if (candidate?.state === 'LANDING' || candidate?.state === 'PULL_REQUEST') return answer('GOING_IN');
      if (candidate?.state === 'QUEUED_TO_LAND') {
        return candidate.landSkippedAt && candidate.landSkippedAt >= since ? answer('STILL_WAITING', { reason: 'NOT_CLAIMED' }) : answer('GOING_IN');
      }
      return answer('REFUSED', { message: candidate?.state === 'AWAITING_OWNER'
        ? 'What let this landing go in no longer holds, so it waits for your approval.' : 'This landing no longer waits to land.' });
    }
    const session = await this.prisma.session.findUnique({
      where: { id }, select: { mergeHeldAt: true, mergeHeldSkippedAt: true, mergeHeldSkippedReason: true, mergeStatus: true, mergeError: true },
    });
    if (session?.mergeHeldAt) {
      return session.mergeHeldSkippedAt && session.mergeHeldSkippedAt >= since
        ? answer('STILL_WAITING', { reason: session.mergeHeldSkippedReason as QueuedMergeSkip }) : answer('GOING_IN');
    }
    if (session?.mergeStatus === 'pending') return answer('GOING_IN');
    if (session?.mergeStatus === 'merged') return answer('MERGED');
    return answer('REFUSED', { message: (session?.mergeStatus === 'error' && session.mergeError) || 'This merge is no longer in line.' });
  }

  private async quietly(what: string, work: () => Promise<void>): Promise<void> {
    await work().catch((error) => this.logger.warn(`${what} was not looked after: ${(error as Error)?.message ?? error}`));
  }

  /** The turns of one hold, until one is under way or nothing is left. */
  private async work(holdId: string, at?: Date): Promise<void> {
    for (let steps = 0; steps < STEPS_PER_PASS; steps += 1) {
      const now = at ?? new Date();
      const step = await this.nextStep(holdId, now);
      if (!('kind' in step)) return;
      const { kind, id, hold } = step;
      if (step.do === 'TAKE_BACK') {
        await this.takeBack(kind, id, hold, now);
        continue;
      }
      if (kind === 'PROJECT_LANDING') {
        const candidate = await this.prisma.projectLandingCandidate.findUnique({ where: { id }, select: { serialKey: true } });
        if (candidate) await this.landings?.land(candidate.serialKey);
        const after = await this.prisma.projectLandingCandidate.findUnique({ where: { id }, select: { state: true } });
        // Landing now, or another account's landing has the serial line: the next pass looks again.
        if (after?.state === 'LANDING' || after?.state === 'QUEUED_TO_LAND') return;
        continue;
      }
      if (kind === 'PULL_REQUEST') {
        await this.pullRequests?.merge(id);
        const after = await this.prisma.githubPullRequest.findUnique({ where: { id }, select: { state: true, mergeHeldAt: true } });
        // GitHub has not merged it yet: the next pass asks again.
        if (after?.state === 'OPEN' && after.mergeHeldAt) return;
        continue;
      }
      // A runner takes it at its next heartbeat.
      if (kind === 'LAND_PROMOTION') return;
      const sent = await this.sessions?.dispatchQueuedMerge(id, holdId, now) ?? 'NOT_YET';
      if (sent === 'SENT' || sent === 'NOT_YET') return;
      if (sent === 'SKIPPED') await this.tellSkipped(kind, id, hold);
    }
  }

  /** Clears a turn that has ended, then chooses the next one, or frees the branch. The hold alone is locked. */
  private nextStep(holdId: string, now: Date): Promise<Step> {
    return withTransactionRetry(this.prisma, async (tx): Promise<Step> => {
      const hold = await lockHoldInTx(tx, holdId);
      if (!hold || !['TAKING', 'HELD', 'DRAINING'].includes(hold.state)) return { do: 'NOTHING' };
      await recordLineWaitsInTx(tx, hold, await lineOf(tx, hold));
      if (hold.turnKind) {
        const turn = await this.turnStands(tx, hold, now);
        if (turn) return turn;
        await tx.landingHold.update({
          where: { id: hold.id }, data: { turnKind: null, turnId: null, turnAt: null }, select: { id: true },
        });
      }
      if (hold.state !== 'DRAINING') return { do: 'NOTHING' };
      if (await writeUnderWay(tx, hold, new Date(now.getTime() - LANDING_HOLD_LOST_WRITE_MS))) return { do: 'NOTHING' };
      const next = await nextInLine(tx, hold);
      if (!next) {
        await tx.landingHold.update({ where: { id: hold.id }, data: { state: 'FREE', freedAt: now }, select: { id: true } });
        return { do: 'FREED' };
      }
      await tx.landingHold.update({
        where: { id: hold.id }, data: { turnKind: next.kind, turnId: next.id, turnAt: now }, select: { id: true },
      });
      return { do: 'SEND', kind: next.kind, id: next.id, hold };
    }, loggedRetry(this.logger, 'landingHoldLine.nextStep'));
  }

  /** What to do about the turn that was given; null once it has ended, however it did. */
  private async turnStands(tx: Prisma.TransactionClient, hold: LandingHold, now: Date): Promise<Step | null> {
    const [id, given] = [hold.turnId!, hold.turnAt!];
    const lapsed = now.getTime() - given.getTime() >= QUEUED_MERGE_CLAIM_MS;
    if (hold.turnKind === 'SESSION_MERGE') {
      const session = await tx.session.findUnique({
        where: { id },
        select: { mergeHeldAt: true, mergeHeldSkippedAt: true, mergeStatus: true, mergeOperationOwner: true, mergeWaitedHoldId: true },
      });
      if (session?.mergeHeldAt) {
        const passedOver = session.mergeHeldSkippedAt !== null && session.mergeHeldSkippedAt >= given;
        return passedOver ? null : { do: 'SEND', kind: 'SESSION_MERGE', id, hold };
      }
      if (session?.mergeStatus !== 'pending' || session.mergeWaitedHoldId === null) return null;
      return session.mergeOperationOwner === null && lapsed ? { do: 'TAKE_BACK', kind: 'SESSION_MERGE', id, hold } : { do: 'NOTHING' };
    }
    if (hold.turnKind === 'PROJECT_LANDING') {
      const candidate = await tx.projectLandingCandidate.findUnique({ where: { id }, select: { state: true, landSkippedAt: true } });
      if (candidate?.state !== 'QUEUED_TO_LAND' && candidate?.state !== 'LANDING') return null;
      if (candidate.state === 'QUEUED_TO_LAND' && candidate.landSkippedAt && candidate.landSkippedAt >= given) return null;
      if (lapsed) {
        const claimed = await tx.$queryRaw<unknown[]>`
          SELECT 1 FROM "project_integration_job" job JOIN "project_landing_candidate" c ON c."landing_id" = job."landing_id"
           WHERE c."id" = ${id}::uuid AND job."kind" = 'LAND_CANDIDATE' AND job."state" IN ('RUNNING', 'PULL_REQUEST')`;
        return claimed.length > 0 ? { do: 'NOTHING' } : { do: 'TAKE_BACK', kind: 'PROJECT_LANDING', id, hold };
      }
      return candidate.state === 'LANDING' ? { do: 'NOTHING' } : { do: 'SEND', kind: 'PROJECT_LANDING', id, hold };
    }
    if (hold.turnKind === 'PULL_REQUEST') {
      const pull = await tx.githubPullRequest.findUnique({
        where: { id }, select: { state: true, condition: true, mergeHeldAt: true, mergeSkippedAt: true, mergingAt: true },
      });
      if (pull?.state !== 'OPEN') return null;
      // GitHub is being asked: its answer is waited for as long as any write's.
      if (pull.mergingAt && now.getTime() - pull.mergingAt.getTime() < LANDING_HOLD_LOST_WRITE_MS) return { do: 'NOTHING' };
      if (!pull.mergeHeldAt || pull.condition !== 'MERGEABLE' || (pull.mergeSkippedAt && pull.mergeSkippedAt >= given)) return null;
      return { do: lapsed ? 'TAKE_BACK' : 'SEND', kind: 'PULL_REQUEST', id, hold };
    }
    if (hold.turnKind === 'LAND_PROMOTION') {
      const job = await tx.projectIntegrationJob.findUnique({ where: { id }, select: { state: true, landSkippedAt: true } });
      if (job?.state === 'RUNNING') return { do: 'NOTHING' };
      if (job?.state !== 'QUEUED' || (job.landSkippedAt && job.landSkippedAt >= given)) return null;
      return lapsed ? { do: 'TAKE_BACK', kind: 'LAND_PROMOTION', id, hold } : { do: 'NOTHING' };
    }
    // PUSH: the owner pushed the main checkout anyway. The turn ends with the request, however it ended.
    const push = await tx.mainCheckoutRequest.findUnique({ where: { id }, select: { state: true } });
    return push && push.state !== 'finished' ? { do: 'NOTHING' } : null;
  }

  /**
   * Nobody took it up in 90 seconds: back to its place, unless a runner is taking it up right now. Whoever asked for a merge
   * is told the first time it is passed over, and not at every try after that. Answers whether it is back.
   */
  private async takeBack(kind: Kind, id: string, hold: LandingHold, now: Date): Promise<boolean> {
    let told = false;
    let back: boolean;
    if (kind === 'PROJECT_LANDING') {
      back = await this.landings?.takeBack(id, now) ?? false;
    } else if (kind === 'PULL_REQUEST') {
      told = !!(await this.prisma.githubPullRequest.findUnique({ where: { id }, select: { mergeSkippedAt: true } }))?.mergeSkippedAt;
      back = await this.passOver(kind, id, now);
    } else if (kind === 'LAND_PROMOTION') {
      told = !!(await this.prisma.projectIntegrationJob.findUnique({ where: { id }, select: { landSkippedAt: true } }))?.landSkippedAt;
      back = await this.passOver(kind, id, now);
    } else {
      const sent = await this.prisma.session.findUnique({ where: { id }, select: { mergeOperationId: true, mergeHeldSkippedAt: true } });
      told = !!sent?.mergeHeldSkippedAt;
      back = !!sent?.mergeOperationId
        && await moveMergeToLine(this.prisma, { sessionId: id, operationId: sent.mergeOperationId, skipped: 'NOT_CLAIMED', now });
    }
    if (back && !told) await this.tellSkipped(kind, id, hold);
    return back;
  }

  /** Marks a pull request or a job that did not go on its turn, and the hold's record of it, unless it went meanwhile. */
  private passOver(kind: 'PULL_REQUEST' | 'LAND_PROMOTION', id: string, now: Date): Promise<boolean> {
    return withTransactionRetry(this.prisma, async (tx) => {
      if (kind === 'PULL_REQUEST') {
        const [pull] = await tx.githubPullRequest.updateManyAndReturn({
          where: { id, state: 'OPEN', mergeHeldAt: { not: null } }, data: { mergeSkippedAt: now }, select: { mergeHeldAt: true },
        });
        if (pull) await recordSkipInTx(tx, { kind, id, queuedAt: pull.mergeHeldAt! }, 'NOT_MERGED', now);
        return pull !== undefined;
      }
      const [job] = await tx.projectIntegrationJob.updateManyAndReturn({
        where: { id, state: 'QUEUED' }, data: { landSkippedAt: now }, select: { createdAt: true },
      });
      if (job) await recordSkipInTx(tx, { kind, id, queuedAt: job.createdAt }, 'NOT_CLAIMED', now);
      return job !== undefined;
    }, loggedRetry(this.logger, 'landingHoldLine.passOver'));
  }

  /**
   * The merges whose branch nobody holds any more, one at a time per branch: passed over in their line, left waiting when
   * the switch was turned off, or for a branch that turned out to be another one. One that no runner takes up goes back like
   * one sent on its turn, and is not tried again before the next pass.
   */
  private async sendOutOfLine(now: Date): Promise<void> {
    const lineOf = (session: { ownerId: string; repoUrl?: string | null }) => `${session.ownerId} ${session.repoUrl ?? ''}`;
    const sent = await this.prisma.session.findMany({
      where: { mergeStatus: 'pending', mergeWaitedHoldId: { not: null } },
      select: {
        id: true, ownerId: true, mergeOperationOwner: true, mergeRequestedAt: true, mergeWaitedHoldId: true,
        workspace: { select: { repoUrl: true } },
      },
    });
    // One sent on its turn is its hold's to take back.
    const turns = new Set((await this.prisma.landingHold.findMany({
      where: { state: { in: ['TAKING', 'HELD', 'DRAINING'] }, turnKind: 'SESSION_MERGE' }, select: { turnId: true },
    })).map((hold) => hold.turnId));
    const busy = new Set<string>();
    const back = new Set<string>();
    for (const session of sent) {
      if (!turns.has(session.id) && session.mergeOperationOwner === null && now.getTime() - session.mergeRequestedAt!.getTime() >= QUEUED_MERGE_CLAIM_MS) {
        await this.quietly(`queued merge of session ${session.id}`, async () => {
          const hold = await this.prisma.landingHold.findUnique({ where: { id: session.mergeWaitedHoldId! } });
          if (hold && await this.takeBack('SESSION_MERGE', session.id, hold, now)) back.add(session.id);
        });
      }
      if (!back.has(session.id)) busy.add(lineOf({ ownerId: session.ownerId, repoUrl: session.workspace?.repoUrl }));
    }
    for (const waiting of await mergesOutOfLine(this.prisma)) {
      const { id, holdId } = waiting;
      if (back.has(id) || busy.has(lineOf(waiting))) continue;
      await this.quietly(`queued merge of session ${id}`, async () => {
        const outcome = await this.sessions?.dispatchQueuedMerge(id, null, now);
        if (outcome === 'SENT') busy.add(lineOf(waiting));
        if (outcome === 'SKIPPED') {
          const hold = await this.prisma.landingHold.findUnique({ where: { id: holdId } });
          if (hold) await this.tellSkipped('SESSION_MERGE', id, hold);
        }
      });
    }
  }

  /** What went out of the line without a word to the hold has its record closed here (landing-hold-figures.ts). */
  private async closeLeft(now: Date): Promise<void> {
    for (const holdId of await holdsWithOpenWaits(this.prisma)) {
      await this.quietly(`the record of landing hold ${holdId}`, () => withTransactionRetry(
        this.prisma, (tx) => recordLeftInTx(tx, holdId, now), loggedRetry(this.logger, 'landingHoldLine.closeLeft'),
      ));
    }
  }

  // ── Whoever asked ──────────────────────────────────────────────────────────────────────────────

  /** Tell whoever asked how a merge that waited ended, once each: `merge_waited_hold_id` is cleared after it was told. */
  private async tellResults(): Promise<void> {
    const settled = await this.prisma.session.findMany({
      where: { mergeWaitedHoldId: { not: null }, OR: [{ mergeStatus: null }, { mergeStatus: { not: 'pending' } }] },
    });
    for (const session of settled) {
      await this.quietly(`the result of session ${session.id}'s queued merge`, async () => {
        const branch = await this.branchOf(session.mergeTarget ?? session.mergeDefaultTarget, session.mergeWaitedHoldId!);
        const outcome = await this.outcomeOf(session);
        const said = queuedMergeResult({ title: session.title, branch, outcome, agent: false });
        // A turn is one per key, so telling an agent twice is telling it once; a person is told by whoever clears the mark.
        const woken = await this.wake(session, mergeQueueTurnId(session.id, session.mergeOperationId ?? `${session.mergeWaitedSince!.getTime()}`),
          queuedMergeResult({ title: session.title, branch, outcome, agent: true }).message);
        const { count } = await this.prisma.session.updateMany({
          where: { id: session.id, mergeWaitedHoldId: session.mergeWaitedHoldId, mergeOperationId: session.mergeOperationId },
          data: { mergeWaitedHoldId: null, mergeWaitedSince: null, mergeHeldSkippedAt: null, mergeHeldSkippedReason: null },
        });
        if (count > 0 && !woken) await this.tellPerson(session, session.mergeRequestedById, said);
      });
    }
  }

  private async outcomeOf(session: Session): Promise<QueuedMergeOutcome> {
    const receipt = session.mergeOperationId ? await this.prisma.sessionMergeReceipt.findFirst({
      where: { sessionId: session.id, detail: { path: ['operationId'], equals: session.mergeOperationId } }, orderBy: { createdAt: 'desc' },
    }) : null;
    if (receipt?.result === 'MERGED' || receipt?.result === 'ALREADY_MERGED') {
      return { status: 'merged', sourceSha: receipt.sourceSha, targetSha: receipt.targetShaAfter, error: null };
    }
    const status = session.mergeStatus === 'merged' || session.mergeStatus === 'conflict' || session.mergeStatus === 'pull_request'
      ? session.mergeStatus : 'error';
    return { status, sourceSha: receipt?.sourceSha ?? session.mergedSourceSha, targetSha: null, error: session.mergeError };
  }

  private async tellSkipped(kind: Kind, id: string, hold: LandingHold): Promise<void> {
    const branch = branchName(hold.branchRef);
    if (kind !== 'SESSION_MERGE') {
      const select = { ownerId: true, projectId: true } as const;
      const pull = kind === 'PULL_REQUEST'
        ? await this.prisma.githubPullRequest.findUnique({ where: { id }, select: { landingId: true, sessionId: true } }) : null;
      const reason = pull ? 'NOT_MERGED' : 'NOT_CLAIMED';
      if (pull?.sessionId) {
        const session = await this.prisma.session.findUnique({ where: { id: pull.sessionId } });
        if (session) await this.tellPerson(session, session.mergeRequestedById, queuedMergeSkipped({ title: session.title, branch, reason, agent: false }));
        return;
      }
      const landing = kind === 'PROJECT_LANDING' ? await this.prisma.projectLandingCandidate.findUnique({ where: { id }, select })
        : kind === 'LAND_PROMOTION' ? await this.prisma.projectIntegrationJob.findUnique({ where: { id }, select })
          : pull?.landingId ? await this.prisma.projectLanding.findUnique({ where: { id: pull.landingId }, select }) : null;
      if (!landing) return;
      const project = await this.prisma.project.findUnique({ where: { id: landing.projectId }, select: { title: true } });
      const [person] = await answerersOf(this.prisma, landing.ownerId, [{ projectId: landing.projectId }]);
      await this.notify(landing.ownerId, person ?? landing.ownerId,
        queuedMergeSkipped({ title: project?.title ?? null, branch, reason, agent: false }));
      return;
    }
    const session = await this.prisma.session.findUnique({ where: { id } });
    if (!session?.mergeHeldSkippedAt) return;
    const reason = session.mergeHeldSkippedReason as QueuedMergeSkip;
    const asked = { ...session, mergeRequestedBy: session.mergeHeldBy, mergeRequestedBySessionId: session.mergeHeldBySessionId };
    const woken = await this.wake(asked, mergeQueueTurnId(id, `skipped-${session.mergeHeldSkippedAt.getTime()}`),
      queuedMergeSkipped({ title: session.title, branch, reason, agent: true }).message);
    if (!woken) await this.tellPerson(session, session.mergeHeldById, queuedMergeSkipped({ title: session.title, branch, reason, agent: false }));
  }

  private async branchOf(target: string | null, holdId: string): Promise<string> {
    if (target) return branchName(target);
    const hold = await this.prisma.landingHold.findUnique({ where: { id: holdId }, select: { branchRef: true } });
    return hold ? branchName(hold.branchRef) : 'main';
  }

  /**
   * The agent that asked for this merge is told in a turn of its own session. An agent that did not ask is never woken, and
   * neither is one whose session has finished: then the person it works for is told instead. Answers whether it was woken.
   */
  private async wake(
    session: Pick<Session, 'id' | 'ownerId' | 'mergeRequestedBy' | 'mergeRequestedBySessionId'>, clientTurnId: string, content: string,
  ): Promise<boolean> {
    if (session.mergeRequestedBy !== 'AGENT' || !this.sessions) return false;
    const asker = await this.prisma.session.findFirst({
      where: { id: session.mergeRequestedBySessionId ?? session.id, ownerId: session.ownerId }, select: { id: true, finishedAt: true, deletedAt: true },
    });
    if (!asker || asker.finishedAt || asker.deletedAt) return false;
    try {
      await this.sessions.createTurn(session.ownerId, asker.id, { clientTurnId, content, intent: 'NEXT_TURN' });
      return true;
    } catch (error) {
      this.logger.warn(`session ${asker.id} was not told about its queued merge: ${(error as Error)?.message ?? error}`);
      return false;
    }
  }

  private async tellPerson(session: Session, personId: string | null, said: { title: string; message: string }): Promise<void> {
    await this.notify(session.ownerId, personId ?? personOf(session) ?? session.ownerId, said);
  }

  private async notify(ownerId: string, personId: string, said: { title: string; message: string }): Promise<void> {
    await this.push?.notifyOwner(ownerId, { ...said, priority: 'normal' }, personId)
      .catch((error) => this.logger.warn(`queued merge notice not sent: ${(error as Error)?.message ?? error}`));
  }
}
