import type { LandingHold, Prisma } from '@prisma/client';
import type { LandingHoldLineDto, LandingHoldLineItem, QueuedMergeSkip } from '@orbit/shared';

import { hiddenWork } from '../auth/work-visibility';
import { queuedCommit } from '../sessions/queued-merge';
import { checkedForBranch, lineOf, type LineItem } from './landing-hold-line';
import { holdSubjects, landingHoldDtos, type HoldReader } from './landing-hold-view';

/** What an item is part of, as this reader may know it. */
interface Named { title: string | null; private: boolean; sourceSha: string | null }

const HIDDEN: Named = { title: null, private: true, sourceSha: null };

/**
 * The line of a hold as `reader` sees it (docs/design/parallel-landing-queue.md §3.12.6): what `lineOf` says waits, in its
 * order, then the landings still being checked. Reads only.
 */
export async function landingHoldLineDto(
  db: Prisma.TransactionClient, hold: LandingHold, reader: HoldReader,
): Promise<LandingHoldLineDto> {
  const active = ['TAKING', 'HELD', 'DRAINING'].includes(hold.state);
  const [[dto], waiting, checking] = await Promise.all([
    landingHoldDtos(db, hold.ownerId, [hold], reader),
    active ? lineOf(db, hold) : [],
    active ? checkedForBranch(db, hold) : [],
  ]);
  const named = await namesOf(db, hold.ownerId, reader, [
    ...waiting, ...checking.map(({ id }) => ({ kind: 'PROJECT_LANDING' as const, id })),
  ]);
  const item = (
    kind: LineItem['kind'], id: string, rest: Pick<LandingHoldLineItem, 'state' | 'queuedAt' | 'checkingSince' | 'skippedReason'>, index: number,
  ): LandingHoldLineItem => {
    const about = named.get(id) ?? { title: null, private: false, sourceSha: null };
    return {
      kind, id: about.private ? null : id, title: about.title, private: about.private, position: index + 1, sourceSha: about.sourceSha, ...rest,
      actions: {
        mergeFirst: dto!.mergeFirst !== null && rest.state === 'READY' && !about.private && (kind === 'SESSION_MERGE' || kind === 'PROJECT_LANDING'),
      },
    };
  };
  return {
    hold: dto!,
    items: [
      ...waiting.map((one, index) => item(one.kind, one.id, {
        state: hold.turnKind === one.kind && hold.turnId === one.id ? 'RUNNING' : one.skippedAt ? 'SKIPPED' : 'READY',
        queuedAt: one.queuedAt.toISOString(), checkingSince: null, skippedReason: one.skippedReason as QueuedMergeSkip | null,
      }, index)),
      ...checking.map((one, index) => item('PROJECT_LANDING', one.id, {
        state: 'CHECKING', queuedAt: null, checkingSince: one.checkingSince.toISOString(), skippedReason: null,
      }, waiting.length + index)),
    ],
  };
}

async function namesOf(
  db: Prisma.TransactionClient, ownerId: string, reader: HoldReader, items: ReadonlyArray<Pick<LineItem, 'kind' | 'id'>>,
): Promise<Map<string, Named>> {
  const idsOf = (kind: LineItem['kind']) => items.filter((item) => item.kind === kind).map((item) => item.id);
  const [candidates, pulls, jobs] = await Promise.all([
    db.projectLandingCandidate.findMany({
      where: { id: { in: idsOf('PROJECT_LANDING') }, ownerId }, select: { id: true, projectId: true, candidateCommitSha: true },
    }),
    db.githubPullRequest.findMany({
      where: { id: { in: idsOf('PULL_REQUEST') }, ownerId }, select: { id: true, sessionId: true, landingId: true, headSha: true },
    }),
    db.projectIntegrationJob.findMany({
      where: { id: { in: idsOf('LAND_PROMOTION') }, ownerId }, select: { id: true, projectId: true, promotionId: true },
    }),
  ]);
  const present = (ids: Array<string | null>) => [...new Set(ids.filter((id): id is string => id !== null))];
  const [landings, promotions, sessions] = await Promise.all([
    db.projectLanding.findMany({ where: { id: { in: present(pulls.map((pull) => pull.landingId)) }, ownerId }, select: { id: true, projectId: true } }),
    db.projectPromotion.findMany({ where: { id: { in: present(jobs.map((job) => job.promotionId)) }, ownerId }, select: { id: true, sourceSha: true } }),
    db.session.findMany({
      where: { id: { in: present([...idsOf('SESSION_MERGE'), ...pulls.map((pull) => pull.sessionId)]) }, ownerId },
      select: { id: true, title: true, branchCommits: true, baseSha: true, mergeHeldSha: true, mergeHeldShaAskedAt: true },
    }),
  ]);
  const projectIds = present([...landings.map((landing) => landing.projectId), ...jobs.map((job) => job.projectId)]);
  const [projects, hidden, subjects] = await Promise.all([
    db.project.findMany({ where: { id: { in: projectIds }, ownerId }, select: { id: true, title: true } }),
    hiddenWork(db, reader.viewer, [...projectIds, ...sessions.map((session) => session.id)]),
    holdSubjects(db, reader.viewer, candidates.map(({ id, projectId }) => ({ ownerId, projectId, candidateId: id }))),
  ]);
  const titles = new Map([...projects, ...sessions].map((work) => [work.id, work.title]));
  const partOf = (works: Array<string | null | undefined>, sourceSha: string | null): Named => {
    const known = works.filter((id): id is string => !!id);
    return known.some((id) => hidden.has(id)) ? HIDDEN
      : { title: known.map((id) => titles.get(id)).find(Boolean) ?? null, private: false, sourceSha };
  };
  return new Map<string, Named>([
    ...idsOf('SESSION_MERGE').map((id): [string, Named] => {
      const session = sessions.find((one) => one.id === id);
      return [id, partOf([id], session ? queuedCommit(session) : null)];
    }),
    ...candidates.map(({ id, candidateCommitSha }): [string, Named] => {
      const subject = subjects.get(id)!;
      return [id, subject.private ? HIDDEN : { title: subject.title, private: false, sourceSha: candidateCommitSha }];
    }),
    ...pulls.map((pull): [string, Named] => [
      pull.id, partOf([pull.sessionId, landings.find((landing) => landing.id === pull.landingId)?.projectId], pull.headSha),
    ]),
    ...jobs.map((job): [string, Named] => [
      job.id, partOf([job.projectId], promotions.find((promotion) => promotion.id === job.promotionId)?.sourceSha ?? null),
    ]),
  ]);
}
