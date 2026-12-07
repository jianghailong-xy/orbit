import type { Prisma } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service';
import {
  LANDING_SERVING_WORK_SELECT,
  WORK_SESSIONS_NEWEST_FIRST,
  readLandingJobsByTask,
  taskHasNothingToLand,
  taskLanding,
  workInAnotherRepository,
  type CriterionLanding,
  type LandingBranches,
  type LandingServingTask,
} from './project-criterion-landing';
import { IN_FLIGHT_CANDIDATE_STATES, IN_FLIGHT_JOB_STATES } from './in-flight-job-states';

/**
 * WHY a criterion is not on the upstream by a receipt of its own — one word per criterion, so a card
 * can group the criteria by what they are waiting on and every count it prints comes out of one
 * reading (project closing, D4).
 *
 * `landing` says WHERE the work is and refuses to guess beyond the receipts; this says what that
 * means for the person reading it. The two came apart on 2026-10-01: a go-live task that made no
 * commits read ON_INTEGRATION_LINE — the line's own no-commit answer writes an `ALREADY_MERGED`
 * receipt onto the project branch — and the card told its owner the work was "on the integration
 * line" and to record a merge receipt, when there was nothing anywhere to merge. Each reason below
 * is read off the same rows the landing fold reads, and none of them moves `landing`.
 *
 *   * IN_FLIGHT         — the platform is moving its work right now: a `LAND_TASK` of its own is
 *                         queued or running, or a merge into the upstream (`CHECK_PROMOTION`,
 *                         `LAND_PROMOTION`) is, while its work is on the project branch.
 *   * ON_PROJECT_BRANCH — its work is on the project branch, with commits of its own, and nothing is
 *                         taking it to the upstream.
 *   * NOTHING_TO_LAND   — its work ran a branch and the line found no commit of its own on it. Not
 *                         LANDED when that answer cannot say the tip is on the upstream; LANDED when
 *                         it can (`taskHasNothingToLand`), and then this names which kind of landed.
 *   * NO_RECEIPT        — no receipt puts its work on either branch: merged outside Orbit, or not
 *                         merged at all. Absence of evidence, never evidence of absence.
 *   * NO_BRANCH         — its work was never declared codeless, yet its newest work session took no
 *                         worktree branch and no job or receipt names it: it may have changed code,
 *                         but no landing was ever queued and Orbit has no evidence either way. Still
 *                         delivery in the fold — real work whose landing Orbit cannot see.
 *   * CODELESS          — its work has nothing to land: declared codeless, or done in another
 *                         repository than the line's (O-L7, read the same way). Only ever LANDED.
 *
 * Null exactly when the criterion is LANDED with work of its own on the upstream — "on main".
 */
export type CriterionLandingReason =
  | 'IN_FLIGHT'
  | 'ON_PROJECT_BRANCH'
  | 'NOTHING_TO_LAND'
  | 'NO_RECEIPT'
  | 'NO_BRANCH'
  | 'CODELESS';

/** The landing reasons, in the order a reader is told about them: what is moving first. */
export const CRITERION_LANDING_REASONS = [
  'IN_FLIGHT',
  'ON_PROJECT_BRANCH',
  'NOTHING_TO_LAND',
  'NO_RECEIPT',
  'NO_BRANCH',
  'CODELESS',
] as const satisfies readonly CriterionLandingReason[];

/** The integration jobs that move work towards the upstream, and the states they move in. */
export const LANDING_JOB_KINDS = [
  'LAND_TASK',
  'STAGE_TASK',
  'CHECK_PROMOTION',
  'LAND_PROMOTION',
  'PREPARE_CANDIDATE',
  'LANDING_STEP_SHELL',
  'LAND_CANDIDATE',
] as const;
export { IN_FLIGHT_CANDIDATE_STATES, IN_FLIGHT_JOB_STATES };

/** One landing or merge into the upstream that is queued or running, as the queue holds it. */
export interface InFlightLandingJob {
  kind: string;
  /** The task a `LAND_TASK` lands. A promotion or landing candidate names none here. */
  taskId: string | null;
  /** Task IDs carried by a live `ProjectLandingCandidate` (Agent-First Landing §12 Phase 1). */
  sourceTaskIds?: readonly string[];
}

/** One serving task as this reading needs it: the landing lane's facts, its id, and its newest work
 *  session — §1.1 `isCodeTask`'s second half, which the landing fold deliberately does not read. */
export interface LandingReasonServingTask extends LandingServingTask {
  id: string;
  /** The sessions that started this task's work, newest first — the first with the repository its
   *  workspace names (the fold's O-L7 reading), every one with what it reported (§12.15 P-M1). */
  sessions: ReadonlyArray<{
    isolationStatus: string | null;
    branch: string | null;
    changedFiles?: Prisma.JsonValue | null;
    workspace?: { repoUrl: string | null } | null;
  }>;
}

/** One criterion: its landing answer, and the work serving it. */
export interface CriterionLandingReasonFacts {
  landing: CriterionLanding;
  servingTasks: ReadonlyArray<LandingReasonServingTask>;
  /** A CONFIRMATION criterion has nothing to land (migration 0545). Absent reads as TASKS. */
  satisfiedBy?: 'TASKS' | 'CONFIRMATION';
}

/** Precedence when a criterion's held work disagrees: what is moving, then real work waiting, then
 *  the gaps nobody can close by landing anything. */
const PRECEDENCE: readonly CriterionLandingReason[] = [
  'IN_FLIGHT',
  'ON_PROJECT_BRANCH',
  'NO_RECEIPT',
  'NO_BRANCH',
  'CODELESS',
  'NOTHING_TO_LAND',
];

/** The line answered that the branch it was handed carried no commit of the task's own, and no
 *  receipt says any target ever moved with this task's work. */
function madeNoCommits(task: LandingServingTask): boolean {
  return task.integrationJobs.some((job) => job.state === 'NOTHING_TO_LAND')
    && !task.mergeReceipts.some((receipt) => receipt.result === 'MERGED');
}

/** Why one task that holds its criterion off LANDED is holding it. */
function heldTaskReason(
  task: LandingReasonServingTask,
  branches: LandingBranches,
  inFlight: ReadonlyArray<InFlightLandingJob>,
): CriterionLandingReason {
  if (inFlight.some((job) => ((job.kind === 'LAND_TASK' || job.kind === 'STAGE_TASK') && job.taskId === task.id)
    || (job.sourceTaskIds?.includes(task.id) ?? false))) {
    return 'IN_FLIGHT';
  }
  const where = taskLanding(task.mergeReceipts, branches);
  // A merge of the project branch into the upstream carries everything on the line, a receipt the
  // line wrote for a branch with no commits included.
  if (where === 'ON_INTEGRATION_LINE' && inFlight.some((job) => job.kind !== 'LAND_TASK' && job.kind !== 'STAGE_TASK')) {
    return 'IN_FLIGHT';
  }
  if (madeNoCommits(task)) return 'NOTHING_TO_LAND';
  if (where === 'ON_INTEGRATION_LINE') return 'ON_PROJECT_BRANCH';
  const newest = task.sessions[0];
  const ranNoBranch = !newest || newest.isolationStatus !== 'worktree' || !newest.branch;
  if (ranNoBranch && task.integrationJobs.length === 0 && task.mergeReceipts.length === 0) {
    return 'NO_BRANCH';
  }
  return 'NO_RECEIPT';
}

/**
 * One criterion's reason, or null when it is on the upstream by work of its own.
 *
 * A criterion that is LANDED has a reason only when nothing of its work had to land: CODELESS when
 * every serving task did its work in another repository (O-L7), NOTHING_TO_LAND otherwise. One that is not LANDED is held by the
 * serving tasks that have something to land and are not on the upstream — the same tasks the
 * landing fold is held by — and takes the first of their reasons in `PRECEDENCE`. A criterion
 * nothing is filed under has no receipt to stand on: NO_RECEIPT.
 */
export function criterionLandingReason(
  criterion: CriterionLandingReasonFacts,
  branches: LandingBranches,
  inFlight: ReadonlyArray<InFlightLandingJob>,
): CriterionLandingReason | null {
  if (criterion.satisfiedBy === 'CONFIRMATION') return 'NOTHING_TO_LAND';
  const delivery = criterion.servingTasks.filter((task) => !taskHasNothingToLand(task));
  if (criterion.landing === 'LANDED') {
    if (delivery.length > 0) return null;
    // Work in another repository is out of the conjunction (O-L7) and reads CODELESS: nothing of it
    // lands here. The task's `codeless` flag is not read (§12.15 P-M3).
    return criterion.servingTasks.every((task) => workInAnotherRepository(task))
      ? 'CODELESS'
      : 'NOTHING_TO_LAND';
  }
  const held = delivery.filter((task) => taskLanding(task.mergeReceipts, branches) !== 'ON_UPSTREAM');
  if (held.length === 0) return 'NO_RECEIPT';
  const reasons = new Set(held.map((task) => heldTaskReason(task, branches, inFlight)));
  return PRECEDENCE.find((reason) => reasons.has(reason)) ?? 'NO_RECEIPT';
}

/** The sessions that started a task's work, newest first: the first is the one §1.1 `isCodeTask`
 *  reads, and all of them are what §12.15 P-M1 reads. */
const NEWEST_WORK_SESSION = WORK_SESSIONS_NEWEST_FIRST;

/** What the reading needs about one serving task, as a Prisma `select`: the landing lane's own
 *  select, spread so that whatever it reads this reads too, plus the task's id and newest work
 *  session. */
export const LANDING_REASON_SERVING_WORK_SELECT = {
  id: true,
  ...LANDING_SERVING_WORK_SELECT,
  sessions: NEWEST_WORK_SESSION,
} as const;

/** Every criterion this project states, each with the serving work this reading needs. Two calls:
 *  the landing lane's read, with the newest work session one relation below each task, and then the
 *  tasks' integration jobs beside them — a history reference has no relation to nest (0423). */
export async function readCriterionLandingReasonFacts(
  prisma: Pick<PrismaService, 'projectAcceptanceCriterionDefinition' | 'projectIntegrationJob' | 'session'>,
  ownerId: string,
  projectId: string,
): Promise<Array<{
  id: string;
  satisfiedBy: 'TASKS' | 'CONFIRMATION';
  servingTasks: LandingReasonServingTask[];
}>> {
  const definitions = await prisma.projectAcceptanceCriterionDefinition.findMany({
    where: { projectId, project: { ownerId } },
    select: {
      id: true,
      satisfiedBy: true,
      servingTasks: { where: { ownerId }, select: LANDING_REASON_SERVING_WORK_SELECT },
    },
  });
  const jobs = await readLandingJobsByTask(
    prisma, definitions.flatMap((definition) => definition.servingTasks.map((task) => task.id)),
  );
  return definitions.map((definition) => ({
    ...definition,
    servingTasks: definition.servingTasks.map((task) => ({
      ...task, integrationJobs: jobs.get(task.id) ?? [],
    })),
  }));
}

/** The project's landings, merges, and live landing candidates that are in flight. */
export async function readInFlightLandingJobs(
  prisma: Pick<PrismaService, 'projectIntegrationJob'> & Partial<Pick<PrismaService, 'projectLandingCandidate'>>,
  projectId: string,
): Promise<InFlightLandingJob[]> {
  const [jobs, candidates] = await Promise.all([
    prisma.projectIntegrationJob.findMany({
      where: {
        projectId,
        kind: { in: [...LANDING_JOB_KINDS] },
        state: { in: [...IN_FLIGHT_JOB_STATES] },
      },
      select: { kind: true, taskId: true },
    }),
    prisma.projectLandingCandidate
      ? prisma.projectLandingCandidate.findMany({
          where: {
            projectId,
            state: { in: [...IN_FLIGHT_CANDIDATE_STATES] },
          },
          select: { sourceTaskIds: true },
        })
      : Promise.resolve([]),
  ]);
  return [
    ...jobs,
    ...candidates.map((candidate) => ({
      kind: 'LAND_CANDIDATE',
      taskId: null,
      sourceTaskIds: candidate.sourceTaskIds,
    })),
  ];
}
