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

/** At most this many projects each way in one pass; the next minute takes the rest. */
const PASS_LIMIT = 100;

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
    // A line-sync item another kind of job still waits for stays: that job carries work to main.
    const items = await tx.$executeRaw(Prisma.sql`
      UPDATE "project_open_item" item
         SET "state" = 'SUPERSEDED', "resolved_at" = ${now}::timestamptz, "resolved_by" = 'PLATFORM',
             "resolution_note" = ${`The project is done, so its branch no longer has to take ${mainBranch}: the staging that waited for this has ended. Reopening the project stages that work again.`},
             "updated_at" = ${now}::timestamptz
       WHERE ${stagingOnlySyncItemSql('item')} AND item."project_id" = ${projectId}::uuid`);
    return { jobs, items };
  }, loggedRetry(logger, 'settledProjectStaging.end'));
}

/** An OPEN line-sync item of a line that stages, which nothing but staging waits for. */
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
       WHERE waiting."project_id" = ${item}."project_id" AND waiting."kind" <> 'OBSERVE_LANDING'
         AND NOT ${settledStagingSql('waiting')}
         AND waiting."state" IN ${IN_FLIGHT_JOB_STATES_SQL}
         AND ${item}."dedupe_key" = 'IMS:' || waiting."serial_key")`;
}

/** After a committed DONE. Never fails the write it follows: the pass ends what a failure here left. */
export async function endStagingAfterDone(prisma: Pick<PrismaService, '$transaction'>, projectId: string): Promise<void> {
  await endStagingOfDoneProject(prisma, projectId).catch((error: unknown) =>
    logger.warn(`staging of done project ${projectId} not ended, the next pass does it: ${
      error instanceof Error ? error.message : String(error)}`));
}

/**
 * `FROM … WHERE` over the DONE tasks owed another staging: the newest generation (`owed`) is one the project's end
 * stopped or refused, and it did not reach the line. A generation that failed without having been stopped is not one
 * of them, and stays a person's to retry (J5).
 */
const stagingOwedSql = (): Prisma.Sql => Prisma.sql`
  FROM "project_integration_job" owed
  JOIN "task" t ON t."id" = owed."task_id" AND t."project_id" = owed."project_id" AND t."status" = 'DONE'
 WHERE owed."kind" = 'STAGE_TASK' AND owed."state" IN ('CANCELLED', 'CONFLICT', 'ERROR')
   AND EXISTS (
     SELECT 1 FROM "project_integration_job_event" ended
      WHERE ended."job_id" = owed."id" AND ended."data"->>'cause' = ${PROJECT_DONE_CAUSE})
   AND NOT EXISTS (
     SELECT 1 FROM "project_integration_job" newer
      WHERE newer."task_id" = owed."task_id" AND newer."kind" IN ('STAGE_TASK', 'LAND_TASK')
        AND (newer."created_at", newer."id") > (owed."created_at", owed."id"))`;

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

/** The projects whose staging does not match their status, each put right in its own transaction. */
export async function runSettledStagingPass(
  prisma: Pick<PrismaService, '$transaction' | '$queryRaw'>,
): Promise<{ ended: number; restaged: number }> {
  const done = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT p."id" FROM "project" p
     WHERE p."status" = 'DONE' AND (
       EXISTS (SELECT 1 FROM "project_integration_job" j
                WHERE j."project_id" = p."id" AND ${settledStagingSql('j')}
                  AND j."state" IN ${IN_FLIGHT_JOB_STATES_SQL})
       OR EXISTS (SELECT 1 FROM "project_open_item" item
                   WHERE item."project_id" = p."id" AND ${stagingOnlySyncItemSql('item')}))
     ORDER BY p."id" LIMIT ${PASS_LIMIT}`);
  const reopened = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT DISTINCT owed."project_id" AS "id" ${stagingOwedSql()}
       AND EXISTS (SELECT 1 FROM "project" p WHERE p."id" = owed."project_id" AND p."status" = 'OPEN')
     ORDER BY 1 LIMIT ${PASS_LIMIT}`);
  const result = { ended: 0, restaged: 0 };
  const each = async (projectId: string, what: string, run: () => Promise<void>) => run().catch((error: unknown) =>
    logger.warn(`staging of project ${projectId} not ${what}, the next pass tries again: ${
      error instanceof Error ? error.message : String(error)}`));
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
  return result;
}
