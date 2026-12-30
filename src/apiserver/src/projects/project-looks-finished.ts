import { Prisma } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service';
import { SETTLED_TASK_STATUSES, type CoordinatorWakeEvent } from './coordinator-wake';
import { IN_FLIGHT_CANDIDATE_STATES, IN_FLIGHT_JOB_STATES, LANDING_JOB_KINDS } from './criterion-landing-reason';
import { landingDeferredSql } from './project-criterion-landing';
import {
  readDerivedProjectDoneReading,
  type DerivedProjectDoneReading,
} from './project-done-derived';
import { DONE_REQUEST_KIND, readDoneState } from './project-done-request';
import { COORDINATOR_PAUSE_SELECT, conversationIsPaused } from './coordinator-evidence-queue';
import { openItemOwed, conversationIsOver } from './project-open-item';
import { readSealedUncoveredStagedTasks } from './uncovered-staged-tasks';
import type { DoneRequest } from '@orbit/shared';

/**
 * A project that LOOKS finished and that Orbit still cannot record done — and who is told so, in
 * which order (project closing, D5).
 *
 * WHY THIS EXISTS
 * ---------------
 * On 2026-10-01 a project had every criterion met and every task settled, and the projection still
 * withheld DONE: one go-live task had made no commits, so no receipt could ever put its criterion on
 * `main`. Nothing said so to anybody who could act. The settled-task fact opened a one-shot judgment
 * session instead, in the minutes between the work landing on the project branch and the project
 * branch reaching `main`, and that session filed a redundant "merge into main" task against the very
 * criterion that was met — which unmet it.
 *
 * So the settled-task fact now has a third terminal beside the judgment and the confirmation card,
 * chosen by what the project looks like when the fact is derived (`readProjectFinish`):
 *
 *   * a landing or merge into the upstream is queued or running (`LANDING_IN_FLIGHT`) — nothing is
 *     said to anybody. The platform is still moving the work, and the job's own result re-derives
 *     the same fact once it ends (`integrationJobResult` → `deliverProjectFactsAfterCommit`).
 *   * a sealed-policy project (`ProjectLandingPolicy.confirmedAt !== null`,
 *     `deliveryMode !== 'AGENT_PUSH'`) still has uncovered staged work (`LANDING_OWED`) — nothing is
 *     said as looks-finished and no judgment opens. Landing through a candidate is owed (driven by
 *     `LANDING_WORK_READY`), so the project does not look finished and does not escalate an unasked
 *     "Record as done…" card to the owner.
 *   * every criterion met, every task settled, no open item, nothing landing, and no uncovered
 *     staged work owed under a sealed policy — and DONE still withheld (`LOOKS_FINISHED`) — the
 *     fact is DELIVERED to the project's standing coordinator conversation, with every criterion's
 *     landing reason, asking it to choose: request done (`project_request_done`), or go and do the
 *     work. No new wake event: it is `PROJECT_TASKS_SETTLED`, spent on the conversation rather than
 *     on a judgment.
 *   * anything else — the judgment, as before.
 *
 * And then the owner: a coordinator that neither asks nor makes the project move within the
 * project's `exceptionEscalationSeconds` leaves the decision with the account owner, whose Needs you
 * shows "Record as done…" (`projectsToRecordAsDone`). Read off committed rows at read time, like the
 * evidence card's hold (`pending-evidence-judgments.ts`): no clock writes anything.
 */

/** The fact a finished-looking project is delivered as: the settled-task fact, spent on the standing
 *  conversation rather than on a judgment. Read back by name here, never built. */
export const LOOKS_FINISHED_DELIVERY = 'PROJECT_TASKS_SETTLED' satisfies CoordinatorWakeEvent;

/** What a project whose tasks have all settled is waiting on, as the closing guardrail reads it. */
export type ProjectFinish =
  /** A landing or a merge into the upstream is queued or running: the work is still moving. */
  | { state: 'LANDING_IN_FLIGHT' }
  /** A sealed-policy project (`confirmedAt !== null`, `deliveryMode !== 'AGENT_PUSH'`) has settled
   *  with uncovered staged commits awaiting a landing candidate: not looks-finished, and not
   *  escalated as `RECORD_AS_DONE`. */
  | { state: 'LANDING_OWED' }
  /** Every criterion met, nothing running or queued, no open item, nothing landing, no uncovered
   *  staged work owed under a sealed policy — and the projection still withholds DONE. Carries the
   *  reading it was decided on. */
  | { state: 'LOOKS_FINISHED'; reading: DerivedProjectDoneReading }
  /** Anything else: work still open, an open item, a criterion not met, DONE, CANCELLED, gone. */
  | { state: 'NOT_FINISHED' };

/**
 * Whether a `LAND_TASK`, `CHECK_PROMOTION` or `LAND_PROMOTION` is queued or running in this project
 * — the first thing the guardrail asks, of the settled-task producer and of a settled project's
 * judgment alike: while it is, the work is still moving towards the upstream. One statement.
 */
export async function landingInFlight(
  prisma: Pick<PrismaService, 'projectIntegrationJob' | '$queryRaw'>
    & Partial<Pick<PrismaService, 'projectLandingCandidate'>>,
  projectId: string,
): Promise<boolean> {
  const [job, candidate] = await Promise.all([
    prisma.projectIntegrationJob.findFirst({
      where: {
        projectId,
        kind: { in: [...LANDING_JOB_KINDS] },
        state: { in: [...IN_FLIGHT_JOB_STATES] },
      },
      select: { id: true },
    }),
    prisma.projectLandingCandidate
      ? prisma.projectLandingCandidate.findFirst({
          where: {
            projectId,
            state: { in: [...IN_FLIGHT_CANDIDATE_STATES] },
          },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);
  return job !== null || candidate !== null || landingDeferred(prisma, projectId);
}

/**
 * Whether a DONE code task of this project has its landing still to be decided (§12.15 P-M1): its
 * DONE was written while its work moved, so nothing is queued for it yet — the finish that freezes its
 * identity queues it, or finds nothing to land — and no receipt says its work is on the line already. The work is still moving towards the line exactly as
 * it is with a job queued, and that finish re-derives the settled fact once it has decided
 * (`TasksService.dispatchDependentsOfSettledWork`). One statement.
 */
export async function landingDeferred(
  prisma: Pick<PrismaService, '$queryRaw'>,
  projectId: string,
): Promise<boolean> {
  const [row] = await prisma.$queryRaw<Array<{ deferred: boolean }>>(Prisma.sql`
    SELECT EXISTS (
      SELECT 1 FROM "task" t
       WHERE t."project_id" = ${projectId}::uuid
         AND ${Prisma.raw(landingDeferredSql('t'))}
    ) AS "deferred"`);
  return row?.deferred === true;
}

/** The delegates the guardrail reads: the projection's, and the rows it asks before it. */
type FinishClient = Parameters<typeof readDerivedProjectDoneReading>[0]
  & Pick<PrismaService, 'projectTaskStatusCount' | '$queryRaw'>
  & Partial<Pick<PrismaService, 'projectLandingPolicy'>>;

/**
 * Whether this project looks finished while Orbit cannot record it done.
 *
 * `tasksSettled` is the caller saying it has just read every task row and found them all DONE or
 * CANCELLED — the settled-task producer, which must not pay again for the read that justified it.
 * Without it the project's own tally answers first and one row of `task` confirms it, which is the
 * order the producer asks them in and for its reason.
 */
export async function readProjectFinish(
  prisma: FinishClient,
  projectId: string,
  options: { tasksSettled?: boolean } = {},
): Promise<ProjectFinish> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { ownerId: true, status: true },
  });
  // DONE has been recorded, by Orbit or by the owner, and CANCELLED was somebody's decision: there
  // is nothing left to ask anybody about either.
  if (!project || project.status !== 'OPEN') return { state: 'NOT_FINISHED' };

  if (!options.tasksSettled) {
    const counted = await prisma.projectTaskStatusCount.findMany({
      where: { projectId, count: { gt: 0 } },
      select: { status: true },
    });
    if (counted.length === 0) return { state: 'NOT_FINISHED' };
    if (counted.some((row) => !(SETTLED_TASK_STATUSES as readonly string[]).includes(row.status))) {
      return { state: 'NOT_FINISHED' };
    }
    const unsettled = await prisma.task.findFirst({
      where: { projectId, status: { notIn: [...SETTLED_TASK_STATUSES] } },
      select: { id: true },
    });
    if (unsettled) return { state: 'NOT_FINISHED' };
  }

  // An open item is somebody already handling something — the coordinator's exception, or a
  // question, a merge or a request waiting on the owner. A project with one does not look finished.
  // One that is owed (`openItemOwed`): an item about a candidate or a task that has moved on is
  // nobody handling anything, whether or not anything has closed it yet.
  const [open] = await prisma.$queryRaw<Array<{ owed: boolean }>>(Prisma.sql`
    SELECT EXISTS (
      SELECT 1 FROM "project_open_item" item
       WHERE item."project_id" = ${projectId}::uuid
         AND item."state" = 'OPEN'
         AND ${openItemOwed('item')}) AS "owed"`);
  if (open?.owed) return { state: 'NOT_FINISHED' };

  const reading = await readDerivedProjectDoneReading(prisma, project.ownerId, projectId);
  if (reading.inFlight.length > 0 || await landingDeferred(prisma, projectId)) return { state: 'LANDING_IN_FLIGHT' };
  const { derived } = reading;
  // Facts that prove DONE are not a question for anybody: the projection stores it. That goes for a
  // project whose owner pressed Reopen too, which the facts prove and the press holds OPEN
  // (`storeDerivedProjectStatus`). The owner just said it is not finished, so it does not come back to
  // them as "Record as done…" by itself. Its coordinator can still ask (`project_request_done`).
  if (derived.done) return { state: 'NOT_FINISHED' };
  // "Every criterion met" of a project that states none is the vacuous truth the projection itself
  // refuses (`NO_CRITERIA_STATED`).
  if (derived.criteria.length === 0) return { state: 'NOT_FINISHED' };
  if (!derived.criteria.every((criterion) => criterion.satisfied)) return { state: 'NOT_FINISHED' };
  // Sealed-policy projects land through candidates rather than v1 promotion: while uncovered staged
  // work remains, landing is owed — not a looks-finished gap for the owner to record done.
  if ((await readSealedUncoveredStagedTasks(prisma, projectId)).length > 0) {
    return { state: 'LANDING_OWED' };
  }
  return { state: 'LOOKS_FINISHED', reading };
}

/**
 * The refusal a project's settled-task fact was written down with while its Automatic switch was off,
 * before every project was Automatic (migration 2210). Nothing writes it any more. Such a project was
 * the owner's to record done from the moment of that refusal, and its coordinator was never told, so
 * it stays the owner's (docs/all-projects-automatic-design.md §6.3): read as stored.
 */
export const REFUSED_WHILE_MANUAL = 'COORDINATOR_DISABLED';

/** The delegates `projectsToRecordAsDone` reads. */
type EscalationClient = FinishClient & Pick<PrismaService, 'projectCoordinatorWake' | 'projectOpenItem' | 'conversationTurn'>;

/**
 * This owner's projects, among `projectIds`, whose "Record as done…" is the owner's now — with the
 * instant it became theirs.
 *
 * A project is the owner's when ALL of these hold at `readAt`:
 *
 *   * its coordinator was to be told it looks finished — a `PROJECT_TASKS_SETTLED` delivery wake;
 *   * there is no valid request to record it done — no OPEN `DONE_REQUEST`. A request the owner
 *     answered "Not yet…", or that went stale, no longer hides the notification;
 *   * the project's `exceptionEscalationSeconds` have run out since its delivery turn was taken up,
 *     with no deadline while unread or while the coordinator is paused — or
 *     the conversation it was delivered to has ended, since a conversation that is over will not
 *     choose anything (`pending-evidence-judgments.ts` holds evidence on the same terms), or the
 *     fact was refused while the project was Manual (`REFUSED_WHILE_MANUAL`) and nobody was told;
 *   * and it STILL looks finished (`readProjectFinish`): new work, an open item or a landing in
 *     flight takes it back off the owner's list by itself.
 *
 * The cheap facts are asked first and for every project at once — the task tally, then the
 * deliveries — so an owner none of whose projects has settled pays two statements for this.
 */
export async function projectsToRecordAsDone(
  prisma: EscalationClient,
  ownerId: string,
  projectIds: readonly string[],
  readAt: Date,
): Promise<Map<string, Date>> {
  const due = new Map<string, Date>();
  if (projectIds.length === 0) return due;

  const counted = await prisma.projectTaskStatusCount.findMany({
    where: { projectId: { in: [...projectIds] }, count: { gt: 0 } },
    select: { projectId: true, status: true },
  });
  const settled = new Map<string, boolean>();
  for (const row of counted) {
    const settledHere = (SETTLED_TASK_STATUSES as readonly string[]).includes(row.status);
    settled.set(row.projectId, (settled.get(row.projectId) ?? true) && settledHere);
  }
  const candidates = [...settled].filter(([, isSettled]) => isSettled).map(([id]) => id);
  if (candidates.length === 0) return due;

  const deliveries = await prisma.projectCoordinatorWake.findMany({
    where: {
      projectId: { in: candidates },
      event: LOOKS_FINISHED_DELIVERY,
      status: { in: ['DELIVERED', 'REFUSED'] },
      project: { ownerId, status: 'OPEN' },
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    select: {
      projectId: true,
      sessionId: true,
      status: true,
      refusalCode: true,
      delivery: true,
      updatedAt: true,
      project: { select: { exceptionEscalationSeconds: true,
        coordinatorSession: { select: COORDINATOR_PAUSE_SELECT } } },
    },
  });
  const delivered = new Map<string, (typeof deliveries)[number]>();
  for (const row of deliveries) {
    if (!delivered.has(row.projectId)) delivered.set(row.projectId, row);
  }
  if (delivered.size === 0) return due;

  const requests = await prisma.projectOpenItem.findMany({
    where: { projectId: { in: [...delivered.keys()] }, kind: DONE_REQUEST_KIND },
    orderBy: [{ resolvedAt: 'desc' }, { id: 'desc' }],
    select: { projectId: true, state: true, resolution: true, resolvedAt: true, payload: true },
  });

  for (const [projectId, delivery] of delivered) {
    const asked = requests.filter((request) => request.projectId === projectId);
    if (asked.some((request) => request.state === 'OPEN')) continue;
    const coordinator = delivery.project.coordinatorSession;
    const ended = !coordinator || conversationIsOver(coordinator)
      || (delivery.status === 'REFUSED' && delivery.refusalCode === REFUSED_WHILE_MANUAL);
    let escalatesAt = delivery.updatedAt.getTime();
    if (!ended) {
      if (conversationIsPaused(coordinator)) continue;
      const record = delivery.delivery as { clientTurnId?: string } | null;
      if (!delivery.sessionId || !record?.clientTurnId) continue;
      const turn = await prisma.conversationTurn.findUnique({
        where: { sessionId_clientTurnId: { sessionId: delivery.sessionId, clientTurnId: record.clientTurnId } },
        select: { deliveredAt: true },
      });
      if (!turn?.deliveredAt) continue;
      // Do not escalate while the coordinator is actively working on a newer turn (e.g. an owner
      // chat reply or decline turn) queued after the LOOKS_FINISHED delivery itself.
      const newerActiveTurn = await prisma.conversationTurn.findFirst({
        where: {
          sessionId: delivery.sessionId,
          clientTurnId: { not: record.clientTurnId },
          status: { in: ['QUEUED', 'IN_FLIGHT'] },
          createdAt: { gt: delivery.updatedAt },
        },
        select: { id: true },
      });
      if (newerActiveTurn) continue;
      const since = turn.deliveredAt.getTime();
      escalatesAt = since + delivery.project.exceptionEscalationSeconds * 1_000;
    }
    if (readAt.getTime() < escalatesAt) continue;
    const finish = await readProjectFinish(prisma, projectId);
    if (finish.state !== 'LOOKS_FINISHED') continue;
    // State-bound hold after owner "Not yet…": once the owner declined a DONE_REQUEST or
    // RECORD_AS_DONE for this exact project state (and no newer PROJECT_TASKS_SETTLED wake has
    // arrived since), do not re-escalate RECORD_AS_DONE until the project changes and settles again.
    const latestDeclined = asked.find(
      (request) => request.state === 'RESOLVED' && request.resolution === 'DECLINED',
    );
    if (latestDeclined && latestDeclined.resolvedAt
      && delivery.updatedAt.getTime() <= latestDeclined.resolvedAt.getTime()) {
      const declinedPayload = latestDeclined.payload as unknown as Partial<DoneRequest> | null;
      if (declinedPayload?.criteriaDigest) {
        const currentState = await readDoneState(
          prisma as unknown as Prisma.TransactionClient,
          ownerId,
          projectId,
          null,
        );
        if (declinedPayload.criteriaDigest === currentState.criteriaDigest
          && (declinedPayload.stateDigest === undefined
            || declinedPayload.stateDigest === currentState.stateDigest)) {
          continue;
        }
      }
    }
    due.set(projectId, new Date(escalatesAt));
  }
  return due;
}
