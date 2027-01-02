import { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type {
  OwnerConfirmationBranch,
  OwnerConfirmationEndsSession,
  OwnerConfirmationIfConfirmed,
  OwnerConfirmationLanding,
  OwnerConfirmationOnMain,
  OwnerConfirmationStart,
  OwnerConfirmationStartsTask,
} from '@orbit/shared';
import {
  LANDING_SERVING_WORK_SELECT,
  landingBranchesFor,
  mainBranchOf,
  RUN_LINE_SELECT,
  runIntegrationRef,
  taskLanding,
  WORKSPACE_CODEBASE_SELECT,
  type LandingBranches,
  type LandingReceiptFacts,
} from '../projects/project-criterion-landing';
import { defaultStartLine, readProjectCodebase } from '../projects/project-integration-line';
import { doneTaskLandingWork } from '../projects/project-integration-job';
import { automaticAuthorizationRefusal } from '../projects/project-promotion';
import { changedFileCount, mergeTargetOf } from '../sessions/session-move';
import { heldFilter } from '../common/session-release';
import { readTaskCommitEvidence } from './task-commit-evidence';
import type { DependentRelease } from './tasks.service';

/**
 * What confirming an OWNER_CONFIRMED task sets off, as the card draws it above its buttons
 * (`OwnerConfirmationIfConfirmed` in `@orbit/shared`).
 *
 * Each item is read from the rule that will act on it rather than restated here: the tasks it starts
 * are the completion edge's own answer (`TasksService.dependentRelease`), the landing is what
 * `enqueueForDoneTask` would queue on the line `defaultStartLine` names (a branch with no changes
 * aside, `readLanding`), and the Automatic merge into main is M-T11's project half
 * (`automaticAuthorizationRefusal`). A card that said anything else
 * would be the 2026-10-02 card again: confirmed, and a second later a dependent started on a branch
 * nobody had told the owner about.
 *
 * Best-effort, item by item: a read that fails leaves its item out and the card is drawn without it.
 */

/** The completion edge's predicate, as the card asks it (`TasksService.dependentRelease`). */
export interface DependentReleaseReader {
  dependentRelease(
    ownerId: string,
    doneTaskId: string,
    options: { assumeCompleted: boolean },
  ): Promise<DependentRelease>;
}

const log = new Logger('OwnerConfirmationIfConfirmed');

/** The four items for the run `sessionId` is waiting with, and the main branch they name. `releases`
 *  absent leaves out the first. */
export async function readIfConfirmed(
  db: Prisma.TransactionClient,
  input: { ownerId: string; taskId: string; sessionId: string },
  releases?: DependentReleaseReader,
): Promise<OwnerConfirmationIfConfirmed> {
  const read = async <T>(item: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (error) {
      log.warn(`task ${input.taskId}: could not read ${item} for its confirmation card: `
        + `${error instanceof Error ? error.message : error}`);
      return undefined;
    }
  };
  const ifConfirmed: OwnerConfirmationIfConfirmed = {};
  const startsTasks = releases
    ? await read('startsTasks', () => readStartsTasks(db, releases, input))
    : undefined;
  if (startsTasks !== undefined) ifConfirmed.startsTasks = startsTasks;
  const landing = await read('landing', () => readLanding(db, input));
  if (landing !== undefined) {
    ifConfirmed.landing = landing.landing;
    ifConfirmed.startsAfterLanding = landing.startsAfterLanding;
  }
  const branch = await read('branch', () => readBranch(db, input));
  if (branch !== undefined) ifConfirmed.branch = branch;
  const endsSession = await read('endsSession', () => readEndsSession(db, input));
  if (endsSession !== undefined) ifConfirmed.endsSession = endsSession;
  const mainBranch = await read('mainBranch', () => readMainBranch(db, input));
  if (mainBranch !== undefined) ifConfirmed.mainBranch = mainBranch;
  return ifConfirmed;
}

/** The dependents this task's DONE releases, by when they start: the dispatch's own order. */
async function readStartsTasks(
  db: Prisma.TransactionClient,
  releases: DependentReleaseReader,
  { ownerId, taskId }: { ownerId: string; taskId: string },
): Promise<OwnerConfirmationStartsTask[]> {
  const release = await releases.dependentRelease(ownerId, taskId, { assumeCompleted: true });
  const released: Array<[string, OwnerConfirmationStart]> = [
    ...release.start.map(({ id }): [string, OwnerConfirmationStart] => [id, 'NOW']),
    ...release.waitingForSlot.map((id): [string, OwnerConfirmationStart] => [id, 'WHEN_SLOT_FREES']),
    ...release.undecided.map((id): [string, OwnerConfirmationStart] => [id, 'MANUAL']),
  ];
  if (released.length === 0) return [];
  const rows = await db.task.findMany({
    where: { ownerId, id: { in: released.map(([id]) => id) } },
    select: { id: true, title: true },
  });
  const titles = new Map(rows.map((row) => [row.id, row.title]));
  return released.flatMap(([id, starts]) => {
    const title = titles.get(id);
    return title === undefined ? [] : [{ id, title, starts }];
  });
}

/**
 * How a DONE's work reaches main, given the project's delivery mode and whether the platform would merge
 * the candidate it leads to (M-T11): an AGENT_PUSH project builds no candidate at all — its agents push
 * to main themselves and the observation records it (§10.5 O-L2) — so no merge card follows the
 * confirmation; otherwise the line's own route.
 */
export function confirmationLanding(input: {
  deliveryMode: string | null | undefined;
  automatic: boolean;
}): Exclude<OwnerConfirmationLanding, 'NONE'> {
  if (input.deliveryMode === 'AGENT_PUSH') return 'AGENT_PUSHED';
  return input.automatic ? 'AUTO_MAIN' : 'LINE_THEN_OWNER';
}

/**
 * How the DONE lands the work, and whether the dependents wait for that landing.
 *
 * They wait when the work lands at all: the DONE starts the project's line if nothing has, and from
 * then on §2.5 J9 holds a code task's dependents until a receipt puts its work on the line or on
 * main — `prerequisiteLanded`'s last clause, which a receipt already on record answers now. An
 * AGENT_PUSH project's too: its receipt is the observation's (O-R1).
 *
 * A branch with no changes has no work to land, and the card says so (§10.5 O-L8). That is only what
 * the card says: `doneTaskLandingWork` is the queue's own read and does not change, so the DONE still
 * asks the line once and the dependents still wait for that answer (J9).
 */
async function readLanding(
  db: Prisma.TransactionClient,
  { ownerId, taskId, sessionId }: { ownerId: string; taskId: string; sessionId: string },
): Promise<{ landing: OwnerConfirmationLanding; startsAfterLanding: boolean }> {
  const handed = await doneTaskLandingWork(db, ownerId, taskId);
  if (!handed.work) return { landing: 'NONE', startsAfterLanding: false };
  if (await waitingBranchHasNoChanges(db, { ownerId, taskId, sessionId })) {
    return { landing: 'NONE', startsAfterLanding: false };
  }
  const { line } = await defaultStartLine(db, ownerId, handed.projectId);
  const project = await db.project.findFirst({
    where: { id: handed.projectId, ownerId },
    select: { pausedAt: true },
  });
  const automatic = automaticAuthorizationRefusal({
    // The candidate a DONE leads to: the project's branch on its own line, the task's branch on main.
    sourceKind: line === 'PROJECT_BRANCH' ? 'PROJECT_BRANCH' : 'TASK_BRANCH',
    line,
    projectPaused: project?.pausedAt != null,
  }) === null;
  const codebase = await readProjectCodebase(db, handed.projectId);
  const receipts = await db.sessionMergeReceipt.findMany({
    where: { ownerId, taskId },
    select: LANDING_SERVING_WORK_SELECT.mergeReceipts.select,
  });
  return {
    landing: confirmationLanding({ deliveryMode: codebase?.deliveryMode, automatic }),
    startsAfterLanding: taskLanding(receipts, landingBranchesFor(codebase)) === 'NOT_KNOWN',
  };
}

/**
 * Whether the runner measured the waiting run's branch empty, and nothing says the task has commits
 * of its own. A `changed_files` of null is a runner that has not reported yet, which measures nothing.
 */
async function waitingBranchHasNoChanges(
  db: Prisma.TransactionClient,
  { ownerId, taskId, sessionId }: { ownerId: string; taskId: string; sessionId: string },
): Promise<boolean> {
  const waiting = await db.session.findFirst({
    where: { id: sessionId, ownerId },
    select: { changedFiles: true },
  });
  if (!Array.isArray(waiting?.changedFiles) || waiting.changedFiles.length > 0) return false;
  return (await readTaskCommitEvidence(db, taskId)).length === 0;
}

/** The waiting run's branch, or null when it worked on none. */
async function readBranch(
  db: Prisma.TransactionClient,
  { ownerId, taskId, sessionId }: { ownerId: string; taskId: string; sessionId: string },
): Promise<OwnerConfirmationBranch | null> {
  const session = await db.session.findFirst({
    where: { id: sessionId, ownerId },
    select: {
      branch: true,
      changedFiles: true,
      branchMerged: true,
      mergeTarget: true,
      mergeTargets: true,
      sourceCodebaseId: true,
      workspace: { select: { defaultMergeTarget: true, ...WORKSPACE_CODEBASE_SELECT } },
      task: { select: { projectId: true, project: { select: RUN_LINE_SELECT } } },
    },
  });
  if (!session?.branch) return null;
  const projectId = session.task?.projectId ?? null;
  const codebase = projectId ? await readProjectCodebase(db, projectId) : null;
  // This run's merges, and any other door's record of a merge of this same branch for this task.
  const receipts = await db.sessionMergeReceipt.findMany({
    where: { ownerId, OR: [{ sessionId }, { taskId, sourceBranch: session.branch }] },
    select: LANDING_SERVING_WORK_SELECT.mergeReceipts.select,
  });
  // The status bar's sums over the same list: a binary file reports -1 and adds no lines.
  const files: unknown[] = Array.isArray(session.changedFiles) ? session.changedFiles : [];
  const lines = (key: 'additions' | 'deletions') => files.reduce<number>((sum, file) => {
    const count = (file as Record<string, unknown> | null)?.[key];
    return sum + (typeof count === 'number' ? Math.max(0, count) : 0);
  }, 0);
  return {
    name: session.branch,
    linesAdded: lines('additions'),
    linesRemoved: lines('deletions'),
    files: changedFileCount(session.changedFiles),
    onMain: branchOnMain({
      receipts,
      branches: landingBranchesFor(codebase),
      branchMerged: session.branchMerged,
      judgedAgainst: mergeTargetOf(session, session.workspace?.defaultMergeTarget, runIntegrationRef(session)),
    }),
  };
}

/**
 * Whether a branch is on main, by the receipts first.
 *
 * A receipt that it landed on the upstream decides, whatever the ancestry says: a squash or rebase
 * merge puts the work there under commits the branch's own are not ancestors of, so a check by
 * ancestry alone would call that work "not on main" for ever. The runner's `branchMerged` answers only
 * where no receipt does, and only when the branch it was judged against is that upstream — it judges
 * the session's merge target. UNKNOWN when neither says.
 */
export function branchOnMain(facts: {
  receipts: readonly LandingReceiptFacts[];
  branches: LandingBranches;
  branchMerged: boolean | null;
  /** The branch the runner judged `branchMerged` against (`mergeTargetOf`). */
  judgedAgainst: string;
}): OwnerConfirmationOnMain {
  if (taskLanding(facts.receipts, facts.branches) === 'ON_UPSTREAM') return 'YES';
  if (facts.branchMerged === null || !facts.branches.upstream.includes(facts.judgedAgainst)) {
    return 'UNKNOWN';
  }
  return facts.branchMerged ? 'YES' : 'NO';
}

/**
 * The run the DONE ends: the waiting session while it is still open as the task's own work — the
 * reaper ends exactly those once the task is DONE (`end_reason` task_done), and with it the jobs it
 * still has running.
 */
async function readEndsSession(
  db: Prisma.TransactionClient,
  { ownerId, taskId, sessionId }: { ownerId: string; taskId: string; sessionId: string },
): Promise<OwnerConfirmationEndsSession | null> {
  const session = await db.session.findFirst({
    where: {
      id: sessionId,
      ownerId,
      taskId,
      startsTaskWork: true,
      deletedAt: null,
      cancelRequestedAt: null,
      ...heldFilter(),
    },
    select: { id: true, runningBgJobs: true },
  });
  return session ? { sessionId: session.id, runningBgJobs: session.runningBgJobs.length } : null;
}

/** The main branch the branch and landing rows name: the task's project's upstream, or null when
 *  the task is in no project or its project has no repository bound. */
async function readMainBranch(
  db: Prisma.TransactionClient,
  { ownerId, taskId }: { ownerId: string; taskId: string },
): Promise<string | null> {
  const task = await db.task.findFirst({ where: { id: taskId, ownerId }, select: { projectId: true } });
  return task?.projectId ? mainBranchOf(await readProjectCodebase(db, task.projectId)) : null;
}
