import { Prisma } from '@prisma/client';

import { branchNameSql, LANDED_RESULTS, taskLandingSql } from './project-criterion-landing';

/**
 * Which staging ends with its project (`settled-project-staging.ts`), asked the same way by the end itself, the
 * enqueue and every read that draws a project's landings.
 *
 * A DONE project's `STAGE_TASK` ends, except the fix of a landing candidate that failed: the author's session fixed the
 * work the candidate could not land, and the relay makes the next candidate when that job lands
 * (`createNextCandidateGenerationAfterStageInTx`). It carries work to main as the candidate does, so it runs as it
 * would in an OPEN project, for as long as the candidate's item is OPEN and names it (`handling_job_id`) and its task's
 * work is not on main. A task filed to fix an item (`task.fixes_open_item_id`) is no such fix: no candidate waits for
 * its staging. Nor is the generation held behind a line-sync item: the conflict that held it closed the candidate's item.
 */
export function settledStagingSql(alias: string): Prisma.Sql {
  const job = Prisma.raw(alias);
  return Prisma.sql`(${job}."kind" = 'STAGE_TASK'
    AND EXISTS (
      SELECT 1 FROM "project" settled
       WHERE settled."id" = ${job}."project_id" AND settled."status" = 'DONE')
    AND (NOT EXISTS (
        SELECT 1 FROM "project_open_item" fixed
         WHERE fixed."project_id" = ${job}."project_id" AND fixed."handling_job_id" = ${job}."id"
           AND ${openCandidateItemSql('fixed')})
      OR ${taskOnMainSql(Prisma.sql`${job}."task_id"`)}))`;
}

/** An OPEN item about a landing candidate that failed (`candidateIdOfOpenItem`). */
function openCandidateItemSql(alias: string): Prisma.Sql {
  const item = Prisma.raw(alias);
  return Prisma.sql`(${item}."state" = 'OPEN' AND ${item}."payload"->>'candidateId' IS NOT NULL)`;
}

/**
 * Whether the commit this task delivers NOW is known to be on main, over a task alias: what staging it could no longer
 * add to. `taskLandingSql` alone also answers for a commit the task delivered before, which a reopened task's next DONE
 * or a failed landing's fix has replaced since. So one of its receipts on main has to be about this delivery:
 *
 *  - it names the delivered commit, or the one staging that commit made;
 *  - or the task never delivered another: it was never reopened, and every job of it names that commit;
 *  - or it was recorded by hand after this delivery, and names no other commit a job of the task staged or landed, nor
 *    one a job of the project had before it. A receipt recorded before the delivery may be about what it replaced, and
 *    one that a landing of Orbit's own wrote names what it carried, so it would name this commit.
 *
 * Anything else is not known to be on main. That costs at most a staging too many after a reopen; the other mistake
 * hides work nobody has landed.
 */
export function onMainSql(alias: string): Prisma.Sql {
  const task = Prisma.raw(alias);
  return Prisma.sql`((${Prisma.raw(taskLandingSql(alias))}) = 'ON_UPSTREAM' AND EXISTS (
    SELECT 1 FROM "session_merge_receipt" on_main
      JOIN "project_codebase" main_line ON main_line."project_id" = ${task}."project_id" AND main_line."slot" = 'primary'
     WHERE on_main."task_id" = ${task}."id" AND on_main."result" IN (${Prisma.join([...LANDED_RESULTS])})
       AND on_main."target_branch" = ${Prisma.raw(branchNameSql('main_line."upstream_ref"'))}
       AND (on_main."source_sha" = ${task}."delivered_sha"
         OR EXISTS (
           SELECT 1 FROM "project_integration_job" staged
            WHERE staged."task_id" = ${task}."id" AND staged."source_sha" = ${task}."delivered_sha"
              AND staged."landed_sha" = on_main."source_sha")
         OR (NOT EXISTS (
             SELECT 1 FROM "task_progress" epoch
              WHERE epoch."task_id" = ${task}."id" AND epoch."epoch_started_at" IS NOT NULL)
           AND NOT EXISTS (
             SELECT 1 FROM "project_integration_job" other
              WHERE other."task_id" = ${task}."id" AND other."source_sha" IS DISTINCT FROM ${task}."delivered_sha"))
         OR (on_main."created_at" AT TIME ZONE 'UTC' >= ${task}."delivered_at"
           AND on_main."detail"->>'integrationJobId' IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM "project_integration_job" other
              WHERE on_main."source_sha" IN (other."source_sha", other."landed_sha")
                AND (other."task_id" = ${task}."id"
                  OR (other."project_id" = ${task}."project_id" AND other."finished_at" < ${task}."delivered_at")))))))`;
}

function taskOnMainSql(taskId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (SELECT 1 FROM "task" landed WHERE landed."id" = ${taskId} AND ${onMainSql('landed')})`;
}

export async function taskOnMain(tx: Prisma.TransactionClient, taskId: string): Promise<boolean> {
  const [read] = await tx.$queryRaw<Array<{ onMain: boolean }>>(Prisma.sql`
    SELECT ${taskOnMainSql(Prisma.sql`${taskId}::uuid`)} AS "onMain"`);
  return read!.onMain;
}

/** Whether one of these items, which a new staging answers, is an OPEN one about a failed candidate. */
export async function answersCandidateItem(tx: Prisma.TransactionClient, itemIds: readonly string[]): Promise<boolean> {
  if (itemIds.length === 0) return false;
  const [read] = await tx.$queryRaw<Array<{ answers: boolean }>>(Prisma.sql`
    SELECT EXISTS (
      SELECT 1 FROM "project_open_item" item
       WHERE item."id" = ANY(${[...itemIds]}::uuid[]) AND ${openCandidateItemSql('item')}) AS "answers"`);
  return read!.answers;
}

/**
 * The failed candidates' items a staging answered that a DONE project ended or refused because the work is on main:
 * they end LANDED, as `resolveIntegrationItemsOnLanding` ends them, rather than wait on a job that will not run.
 */
export async function resolveCandidateItemsOnMain(
  tx: Prisma.TransactionClient,
  input: { jobId: string } | { itemIds: readonly string[] },
  now: Date,
): Promise<void> {
  await tx.$executeRaw(Prisma.sql`
    UPDATE "project_open_item" item
       SET "state" = 'RESOLVED', "resolution" = 'LANDED', "resolved_at" = ${now}::timestamptz, "resolved_by" = 'PLATFORM',
           "resolution_note" = 'The project is done and this work is on main, so its fix no longer has to be staged.',
           "updated_at" = ${now}::timestamptz
     WHERE ${'jobId' in input
      ? Prisma.sql`item."handling_job_id" = ${input.jobId}::uuid`
      : Prisma.sql`item."id" = ANY(${[...input.itemIds]}::uuid[])`}
       AND ${openCandidateItemSql('item')}`);
}
