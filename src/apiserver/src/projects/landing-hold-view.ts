import { Prisma, type LandingHold } from '@prisma/client';
import type {
  LandingHoldDto, LandingHoldMergeFirstCost, LandingHoldOutcome, LandingHoldReason, LandingHoldState, LandingHoldSubject,
} from '@orbit/shared';

import { roleIn } from '../auth/work-decisions';
import { roleCovers } from '../auth/team-role';
import { hiddenWork, viewerOf, type WorkViewer } from '../auth/work-visibility';
import { answerersOf } from '../push/work-recipient';
import { isTerminalCandidateState } from './landing-candidate';
import { landingHoldEnabled, lineIsEmpty, readLandingHoldSwitch, type LandingHoldRequestFacts } from './landing-hold';
import { lineOf as waitingLine } from './landing-hold-line';
import { branchName, landingRepositoryIdentity } from './project-criterion-landing';

/**
 * A hold as somebody reads it (docs/design/parallel-landing-queue.md §3.12.6): what it is for, its times, the request
 * card's figures, and what this reader may do with it. Nothing here writes.
 */

/** Who reads a hold. An agent may only ever release the hold of the project it coordinates. */
export interface HoldReader {
  viewer: WorkViewer;
  /** The account's owner, or an ADMIN or OWNER of a team (docs/landing-hold-design.md §5). */
  approver: boolean;
  personId: string | null;
  sessionId: string | null;
}

export async function personReading(db: Prisma.TransactionClient, ownerId: string, personId: string): Promise<HoldReader> {
  const role = personId === ownerId ? 'OWNER' : (await roleIn(db, ownerId, personId)) ?? 'VIEWER';
  return { viewer: viewerOf({ ownerId, actorId: personId, role }), approver: roleCovers(role, 'ADMIN'), personId, sessionId: null };
}

export const sessionReading = (viewer: WorkViewer, sessionId: string): HoldReader =>
  ({ viewer, approver: false, personId: null, sessionId });

const HOLDS_BRANCH = ['TAKING', 'HELD'];

type Held = Pick<LandingHold, 'ownerId' | 'projectId' | 'candidateId'>;

/**
 * What each of these holds is for, by candidate: its one task's title, else its project's. Work this viewer does not see
 * is said to be private and nothing else.
 */
export async function holdSubjects(
  db: Prisma.TransactionClient, viewer: WorkViewer, holds: readonly Held[],
): Promise<Map<string, LandingHoldSubject>> {
  if (holds.length === 0) return new Map();
  const { ownerId } = viewer;
  const projectIds = [...new Set(holds.map((hold) => hold.projectId))];
  const [hidden, projects, candidates] = await Promise.all([
    hiddenWork(db, viewer, projectIds),
    db.project.findMany({ where: { id: { in: projectIds }, ownerId }, select: { id: true, title: true } }),
    db.projectLandingCandidate.findMany({
      where: { id: { in: holds.map((hold) => hold.candidateId) }, ownerId }, select: { id: true, sourceTaskIds: true },
    }),
  ]);
  const onlyTask = new Map(candidates.flatMap((one) => (one.sourceTaskIds.length === 1 ? [[one.id, one.sourceTaskIds[0]!] as const] : [])));
  const tasks = await db.task.findMany({ where: { id: { in: [...onlyTask.values()] }, ownerId }, select: { id: true, title: true } });
  return new Map(holds.map(({ projectId, candidateId }): [string, LandingHoldSubject] => {
    if (hidden.has(projectId)) return [candidateId, { projectId: null, candidateId: null, title: null, private: true }];
    const title = tasks.find((task) => task.id === onlyTask.get(candidateId))?.title
      ?? projects.find((project) => project.id === projectId)?.title ?? null;
    return [candidateId, { projectId, candidateId, title, private: false }];
  }));
}

/** How many session merges and landings wait in the line for the branch this hold is on, its own landing not counted. */
export async function waitingBehind(db: Prisma.TransactionClient, hold: LandingHold): Promise<number> {
  return (await waitingLine(db, hold)).filter((item) => item.id !== hold.candidateId).length;
}

const lineOf = (hold: { repoKey: string; branchRef: string }) => `${hold.repoKey} ${hold.branchRef}`;

/**
 * The holds that keep another from being approved on any of these lines now, by line: one that has the branch, or one that
 * has ended while what waited for it is still going in. One whose line is empty is set FREE by the approval itself
 * (landing-hold.ts#takeHold), so it is left out.
 */
async function holdersOf(
  db: Prisma.TransactionClient, ownerId: string, lines: ReadonlyArray<{ repoKey: string; branchRef: string }>, now: Date,
): Promise<Map<string, LandingHold>> {
  if (lines.length === 0) return new Map();
  const holders = await db.landingHold.findMany({
    where: { ownerId, state: { in: [...HOLDS_BRANCH, 'DRAINING'] }, OR: lines.map(({ repoKey, branchRef }) => ({ repoKey, branchRef })) },
  });
  const empty = await Promise.all(holders.map((hold) => hold.state === 'DRAINING' && lineIsEmpty(db, hold, now)));
  return new Map(holders.filter((_, index) => !empty[index]).map((hold) => [lineOf(hold), hold]));
}

function mergeFirstCost(hold: LandingHold, now: Date): LandingHoldMergeFirstCost {
  const { checkMinutes } = hold.requestFacts as unknown as LandingHoldRequestFacts;
  const minutesLeft = Math.max(0, Math.floor((hold.expiresAt!.getTime() - now.getTime()) / 60_000));
  return { checksMayStartAgain: true, checkMinutes, minutesLeft, enoughForARound: checkMinutes === null ? null : minutesLeft >= checkMinutes };
}

/** These holds of one account as `reader` sees them, in their order. */
export async function landingHoldDtos(
  db: Prisma.TransactionClient, ownerId: string, holds: readonly LandingHold[], reader: HoldReader, now = new Date(),
): Promise<LandingHoldDto[]> {
  if (holds.length === 0) return [];
  const holders = await holdersOf(db, ownerId, holds.filter((hold) => hold.state === 'REQUESTED'), now);
  const [subjects, inCharge, coordinated, waiting] = await Promise.all([
    holdSubjects(db, reader.viewer, [...holds, ...holders.values()]),
    reader.personId ? answerersOf(db, ownerId, holds.map(({ projectId }) => ({ projectId }))) : holds.map(() => null),
    reader.sessionId
      ? db.project.findMany({ where: { ownerId, coordinatorSessionId: reader.sessionId }, select: { id: true } })
      : [],
    Promise.all(holds.map((hold) => ([...HOLDS_BRANCH, 'DRAINING'].includes(hold.state) ? waitingBehind(db, hold) : 0))),
  ]);
  return holds.map((hold, index): LandingHoldDto => {
    const requested = hold.state === 'REQUESTED';
    const active = HOLDS_BRANCH.includes(hold.state);
    const holder = requested ? holders.get(lineOf(hold)) : undefined;
    const facts = hold.requestFacts as unknown as LandingHoldRequestFacts;
    const theirs = (reader.personId !== null && inCharge[index] === reader.personId)
      || coordinated.some((project) => project.id === hold.projectId);
    return {
      id: hold.id,
      state: hold.state as LandingHoldState,
      outcome: hold.outcome as LandingHoldOutcome | null,
      reason: hold.reason as LandingHoldReason | null,
      branch: branchName(hold.branchRef),
      heldFor: subjects.get(hold.candidateId)!,
      requestedAt: hold.requestedAt.toISOString(),
      approvedAt: hold.approvedAt?.toISOString() ?? null,
      heldAt: hold.heldAt?.toISOString() ?? null,
      heldUntil: hold.state === 'HELD' ? hold.expiresAt!.toISOString() : null,
      endedAt: hold.endedAt?.toISOString() ?? null,
      freedAt: hold.freedAt?.toISOString() ?? null,
      waitingCount: waiting[index]!,
      request: requested ? {
        movesDuringChecks: facts.movesDuringChecks,
        checkMinutes: facts.checkMinutes,
        movesLast24Hours: facts.movesLast24Hours,
        defaultLimitMinutes: facts.defaultLimitMinutes,
        maxLimitMinutes: facts.maxLimitMinutes,
        proposedUntil: new Date(now.getTime() + facts.defaultLimitMinutes * 60_000).toISOString(),
        takenBy: holder ? subjects.get(holder.candidateId)! : null,
        waitsFor: holder ? (holder.state === 'DRAINING' ? 'QUEUED_MERGES' : 'HOLD') : null,
      } : null,
      mergeFirst: reader.approver && hold.state === 'HELD' && landingHoldEnabled(hold.repoKey) ? mergeFirstCost(hold, now) : null,
      actions: {
        approve: reader.approver && requested && !holder && landingHoldEnabled(hold.repoKey),
        decline: reader.approver && requested,
        extend: reader.approver && hold.state === 'HELD',
        release: active && (reader.approver || theirs),
      },
    };
  });
}

/** What a landing candidate says about holds: its newest request or hold, and whether the reader may start one. */
export type CandidateHold = { hold?: LandingHoldDto; canHold?: true };

/**
 * The same for the candidates a read answers with. Nothing is read while the switch names no repository, so those answers
 * are then what they were before holds existed.
 */
export async function candidateHolds(
  db: Prisma.TransactionClient,
  ownerId: string,
  candidates: ReadonlyArray<{ id: string; state: string; codebaseId: string; upstreamRef: string }>,
  reading: () => Promise<HoldReader> | HoldReader,
  now = new Date(),
): Promise<Map<string, CandidateHold>> {
  if (candidates.length === 0 || readLandingHoldSwitch().repoKeys.size === 0) return new Map();
  const reader = await reading();
  const [rows, codebases] = await Promise.all([
    db.landingHold.findMany({
      where: { ownerId, candidateId: { in: candidates.map((candidate) => candidate.id) } }, orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
    }),
    db.projectCodebase.findMany({
      where: { id: { in: [...new Set(candidates.map((candidate) => candidate.codebaseId))] }, ownerId },
      select: { id: true, canonicalRepoUrl: true },
    }),
  ]);
  const newest = candidates.flatMap((candidate) => rows.find((hold) => hold.candidateId === candidate.id) ?? []);
  const dtos = await landingHoldDtos(db, ownerId, newest, reader, now);
  const lines = candidates.flatMap((candidate) => {
    const repoKey = landingRepositoryIdentity(codebases.find((codebase) => codebase.id === candidate.codebaseId)?.canonicalRepoUrl);
    const free = !isTerminalCandidateState(candidate.state) && candidate.state !== 'PULL_REQUEST'
      && !newest.some((hold) => hold.candidateId === candidate.id && ['REQUESTED', ...HOLDS_BRANCH].includes(hold.state));
    return reader.approver && free && repoKey && landingHoldEnabled(repoKey)
      ? [{ id: candidate.id, repoKey, branchRef: `refs/heads/${branchName(candidate.upstreamRef)}` }] : [];
  });
  const holders = await holdersOf(db, ownerId, lines, now);
  return new Map(candidates.map(({ id }): [string, CandidateHold] => {
    const at = newest.findIndex((hold) => hold.candidateId === id);
    const line = lines.find((one) => one.id === id);
    return [id, { ...(at >= 0 ? { hold: dtos[at]! } : {}), ...(line && !holders.has(lineOf(line)) ? { canHold: true as const } : {}) }];
  }));
}
