import { Logger } from '@nestjs/common';
import { Prisma, ProjectStatus } from '@prisma/client';

import { orderedIds } from '../common/lock-order';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import type { PrismaService } from '../prisma/prisma.service';
import { IN_FLIGHT_JOB_STATES_SQL } from './in-flight-job-states';
import { branchName, taskLandingSql } from './project-criterion-landing';
import { PROJECT_DONE_CAUSE, stagingEndedReason } from './project-integration-event';
import { queueLandingRetry } from './project-integration-job';
import { stopInFlightJob } from './project-integration-line';
import { resolveCandidateItemsOnMain, settledStagingSql } from './settled-staging-scope';

/**
 * Staging and a project's end. A `STAGE_TASK` puts a finished task's commit on the project branch, where a landing
 * candidate can be made of it. A DONE project submits no candidate (PROJECT_REOPEN_REQUIRED), so its staging can lead
 * nowhere, and one that waits behind a line-sync item waits for good: nobody may file that item's sync task, and
 * closing the item runs the job into the same conflict again.
 *
 *  - `endStagingOfDoneProject`, after every write that makes a project DONE: its queued staging jobs end CANCELLED, a
 *    running one is asked to stop (its runner's answer ends the claim and frees the slot, and a silent runner's claim
 *    is ended here), and the line-sync items only those jobs waited for end SUPERSEDED.
 *  - `queueStageTask` (`project-integration-job.ts`) queues none for a DONE project, and records the generation it
 *    refused as one already ended for that reason.
 *  - `restageReopenedProject`: once the project is OPEN again, the tasks whose newest generation ended for that reason
 *    are queued to stage again.
 *  - `runSettledStagingPass`, on the landing reaper's minute: both of the above for every project that still needs
 *    them. It is what finishes a DONE write whose process died before its staging was ended, and what clears what was
 *    left before this existed.
 *
 * Only `STAGE_TASK` is ended. A v1 landing, a promotion, a candidate with its jobs, and the staging of a failed
 * candidate's fix (`settled-staging-scope.ts`) carry work to main, and a task-level item is about that task's own work:
 * a DONE project keeps all of them as they are. No commit, branch or receipt is touched, and the reason on each ended
 * job says whether its task's work is known to be on main.
 */
const logger = new Logger('SettledProjectStaging');

/** At most this many projects each way in one pass, taken in no fixed order: one that keeps failing holds no other up. */
const PASS_LIMIT = 100;

/** How long the reaper waits for one pass. What is left is the next pass's. */
const PASS_TIME_LIMIT_MS = 10_000;

/** This project's binding, locked: rank 55, the lock that orders an enqueue against the end of staging. */
async function lockBinding(tx: Prisma.TransactionClient, projectId: string): Promise<{ upstreamRef: string } | null> {
  const [binding] = await tx.$queryRaw<Array<{ upstreamRef: string }>>(Prisma.sql`
    SELECT "upstream_ref" AS "upstreamRef" FROM "project_codebase"
     WHERE "project_id" = ${projectId}::uuid AND "slot" = 'primary'
       FOR UPDATE`);
  return binding ?? null;
}

async function statusOf(tx: Prisma.TransactionClient, projectId: string): Promise<ProjectStatus | null> {
  return (await tx.project.findUnique({ where: { id: projectId }, select: { status: true } }))?.status ?? null;
}

/**
 * End a DONE project's staging, in one transaction. Its status is read again under the binding's lock, which an
 * enqueue holds too: a job queued before the DONE committed is seen here, and one after it sees the DONE.
 */
export async function endStagingOfDoneProject(
  prisma: Pick<PrismaService, '$transaction'>,
  projectId: string,
): Promise<{ jobs: number; items: number }> {
  return withTransactionRetry(prisma, async (tx) => {
    const none = { jobs: 0, items: 0 };
    const binding = await lockBinding(tx, projectId);
    if (!binding || await statusOf(tx, projectId) !== ProjectStatus.DONE) return none;
    const now = new Date();
    const mainBranch = branchName(binding.upstreamRef);
    const staging = await tx.$queryRaw<Array<{ id: string; sourceRef: string; onMain: boolean }>>(Prisma.sql`
      SELECT j."id", j."source_ref" AS "sourceRef",
             COALESCE((${Prisma.raw(taskLandingSql('t'))}) = 'ON_UPSTREAM', false) AS "onMain"
        FROM "project_integration_job" j
        LEFT JOIN "task" t ON t."id" = j."task_id"
       WHERE j."project_id" = ${projectId}::uuid
         AND j."state" IN ${IN_FLIGHT_JOB_STATES_SQL} AND ${settledStagingSql('j')}
       ORDER BY j."id"`);
    let jobs = 0;
    for (const job of staging) {
      const stopped = await stopInFlightJob(tx, {
        projectId,
        jobId: job.id,
        now,
        cause: PROJECT_DONE_CAUSE,
        actor: { type: 'PLATFORM' },
        reason: stagingEndedReason({ mainBranch, sourceRef: job.sourceRef, onMain: job.onMain }),
      });
      if (stopped.outcome === 'CANCELLED' || stopped.outcome === 'ENDED') jobs += 1;
      if (job.onMain) await resolveCandidateItemsOnMain(tx, { jobId: job.id }, now);
    }
    const items = await tx.$executeRaw(Prisma.sql`
      UPDATE "project_open_item" item
         SET "state" = 'SUPERSEDED', "resolved_at" = ${now}::timestamptz, "resolved_by" = 'PLATFORM',
             "resolution_note" = ${`The project is done, so its branch no longer has to take ${mainBranch}: the staging that waited for this has ended. Reopening the project stages that work again.`},
             "updated_at" = ${now}::timestamptz
       WHERE ${stagingOnlySyncItemSql('item')} AND item."project_id" = ${projectId}::uuid`);
    return { jobs, items };
  }, loggedRetry(logger, 'settledProjectStaging.end'));
}

/** An OPEN line-sync item of a line that stages, which nothing waits for but staging that ends with its project. The
 *  item holds its repository and branch (`lineSyncHoldSql`), so a job of any project on them waits for it. */
function stagingOnlySyncItemSql(alias: string): Prisma.Sql {
  const item = Prisma.raw(alias);
  return Prisma.sql`
    ${item}."state" = 'OPEN' AND ${item}."kind" = 'INTEGRATION_CONFLICT'
    AND EXISTS (
      SELECT 1 FROM "project_integration_job" staging
       WHERE staging."project_id" = ${item}."project_id" AND staging."kind" = 'STAGE_TASK'
         AND ${item}."dedupe_key" = 'IMS:' || staging."serial_key")
    AND NOT EXISTS (
      SELECT 1 FROM "project_integration_job" waiting
       WHERE waiting."state" IN ${IN_FLIGHT_JOB_STATES_SQL} AND waiting."kind" <> 'OBSERVE_LANDING'
         AND ${item}."dedupe_key" = 'IMS:' || waiting."serial_key"
         AND NOT ${settledStagingSql('waiting')})`;
}

/** After a committed DONE. Never fails the write it follows: the pass ends what a failure here left. */
export async function endStagingAfterDone(prisma: Pick<PrismaService, '$transaction'>, projectId: string): Promise<void> {
  await endStagingOfDoneProject(prisma, projectId).catch((error: unknown) =>
    logger.warn(`staging of done project ${projectId} not ended, the next pass does it: ${
      error instanceof Error ? error.message : String(error)}`));
}

/**
 * `FROM … WHERE` over the DONE tasks owed another staging: the newest generation (`owed`) is one the project's end
 * stopped or refused, and its work is not on main, where staging it again could only conflict. A generation that failed
 * without having been stopped is not one of them, and stays a person's to retry (J5). Nor is one `queueLandingRetry`
 * would queue nothing for (its work sessions are in Trash, or the line stages nothing), until that changes.
 */
const stagingOwedSql = (): Prisma.Sql => Prisma.sql`
  FROM "project_integration_job" owed
  JOIN "project" p ON p."id" = owed."project_id" AND p."status" = 'OPEN'
  JOIN "project_codebase" line ON line."project_id" = owed."project_id" AND line."slot" = 'primary'
  JOIN "task" t ON t."id" = owed."task_id" AND t."project_id" = owed."project_id" AND t."status" = 'DONE'
 WHERE owed."kind" = 'STAGE_TASK' AND owed."state" IN ('CANCELLED', 'CONFLICT', 'ERROR')
   AND EXISTS (
     SELECT 1 FROM "project_integration_job_event" ended
      WHERE ended."job_id" = owed."id" AND ended."data"->>'cause' = ${PROJECT_DONE_CAUSE})
   AND NOT EXISTS (
     SELECT 1 FROM "project_integration_job" newer
      WHERE newer."task_id" = owed."task_id" AND newer."kind" IN ('STAGE_TASK', 'LAND_TASK')
        AND (newer."created_at", newer."id") > (owed."created_at", owed."id"))
   AND EXISTS (
     SELECT 1 FROM "session" work
      WHERE work."task_id" = t."id" AND work."starts_task_work" AND work."deleted_at" IS NULL
        AND work."isolation_status" = 'worktree' AND work."branch" IS NOT NULL)
   AND (line."integration_ref" <> line."upstream_ref" OR EXISTS (
     SELECT 1 FROM "project_landing_policy" sealed
      WHERE sealed."project_id" = owed."project_id" AND sealed."confirmed_at" IS NOT NULL))
   AND (${Prisma.raw(taskLandingSql('t'))}) <> 'ON_UPSTREAM'`;

/** Queue again the staging a project's DONE ended, now that it is OPEN. Answers how many tasks were queued. */
export async function restageReopenedProject(
  prisma: Pick<PrismaService, '$transaction'>,
  projectId: string,
): Promise<number> {
  return withTransactionRetry(prisma, async (tx) => {
    const owed = () => tx.$queryRaw<Array<{ id: string; ownerId: string }>>(Prisma.sql`
      SELECT t."id", t."owner_id" AS "ownerId" ${stagingOwedSql()}
         AND owed."project_id" = ${projectId}::uuid
       ORDER BY t."id"`);
    const ids = orderedIds((await owed()).map((task) => task.id));
    if (ids.length === 0) return 0;
    // Rank 50, then 55: the task's lock orders its generations, as a DONE's does (`queueLandingRetry`).
    await tx.$queryRaw(Prisma.sql`
      SELECT "id" FROM "task" WHERE "id" = ANY(${ids}::uuid[]) ORDER BY "id" FOR UPDATE`);
    if (!await lockBinding(tx, projectId) || await statusOf(tx, projectId) !== ProjectStatus.OPEN) return 0;
    let queued = 0;
    for (const task of await owed()) {
      if (!ids.includes(task.id)) continue;
      const job = await queueLandingRetry(tx, {
        ownerId: task.ownerId, projectId, taskId: task.id, cause: 'RETRY',
      });
      if (job) queued += 1;
    }
    return queued;
  }, loggedRetry(logger, 'settledProjectStaging.restage'));
}

/** One pass at a time: one that outlived its limit is still running when the next minute comes. */
let passRunning = false;

/** The projects whose staging does not match their status, each put right in its own transaction. Answers after
 *  `timeLimitMs` at the latest, with what it did by then, so that a held lock does not hold the reaper up. */
export async function runSettledStagingPass(
  prisma: Pick<PrismaService, '$transaction' | '$queryRaw'>,
  timeLimitMs = PASS_TIME_LIMIT_MS,
): Promise<{ ended: number; restaged: number }> {
  const result = { ended: 0, restaged: 0 };
  if (passRunning) return result;
  passRunning = true;
  const pass = settleStaging(prisma, Date.now() + timeLimitMs, result).finally(() => { passRunning = false; });
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      logger.warn(`settled staging pass passed its ${timeLimitMs}ms, the next one takes the rest`);
      resolve();
    }, timeLimitMs);
  });
  await Promise.race([pass, limit]).finally(() => clearTimeout(timer));
  return { ...result };
}

async function settleStaging(
  prisma: Pick<PrismaService, '$transaction' | '$queryRaw'>,
  deadline: number,
  result: { ended: number; restaged: number },
): Promise<void> {
  const done = await prisma.$queryRaw<Array<{ id: string }>>(settledStagingLeftSql());
  const reopened = await prisma.$queryRaw<Array<{ id: string }>>(stagingOwedProjectsSql());
  const each = async (projectId: string, what: string, run: () => Promise<void>) => {
    if (Date.now() >= deadline) return;
    await run().catch((error: unknown) =>
      logger.warn(`staging of project ${projectId} not ${what}, the next pass tries again: ${
        error instanceof Error ? error.message : String(error)}`));
  };
  for (const { id } of done) await each(id, 'ended', async () => {
    const { jobs, items } = await endStagingOfDoneProject(prisma, id);
    result.ended += jobs + items;
    if (jobs + items > 0) logger.log(`project ${id} is done: ended ${jobs} staging job(s) and ${items} line-sync item(s)`);
  });
  for (const { id } of reopened) await each(id, 'queued again', async () => {
    const queued = await restageReopenedProject(prisma, id);
    result.restaged += queued;
    if (queued > 0) logger.log(`project ${id} is open again: queued ${queued} task(s) to stage`);
  });
}

/** The DONE projects with staging, or a line-sync item only staging waited for, still to end. Starts from the jobs in
 *  flight and the OPEN items, which are few, never from the DONE projects, which only grow. */
export function settledStagingLeftSql(): Prisma.Sql {
  return Prisma.sql`
    SELECT "id" FROM (
      SELECT j."project_id" AS "id" FROM "project_integration_job" j
       WHERE j."state" IN ${IN_FLIGHT_JOB_STATES_SQL} AND ${settledStagingSql('j')}
      UNION
      SELECT item."project_id" FROM "project_open_item" item
        JOIN "project" p ON p."id" = item."project_id" AND p."status" = 'DONE'
       WHERE ${stagingOnlySyncItemSql('item')}) staging
     ORDER BY random() LIMIT ${PASS_LIMIT}`;
}

/** The OPEN projects with a task owed another staging. */
export function stagingOwedProjectsSql(): Prisma.Sql {
  return Prisma.sql`
    SELECT "id" FROM (SELECT DISTINCT owed."project_id" AS "id" ${stagingOwedSql()}) staging
     ORDER BY random() LIMIT ${PASS_LIMIT}`;
}
