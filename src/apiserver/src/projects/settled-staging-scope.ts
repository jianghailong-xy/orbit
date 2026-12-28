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
 * Whether the work this task delivers NOW is known to be on main, over a task alias: what staging it could no longer
 * add to. `taskLandingSql` alone also answers for work that landed, was sent back and was done again, by the first
 * landing's receipt. So one of its receipts on main has to be about this delivery: it names the delivered commit, or it
 * was recorded since the task was last reopened (0271's epoch, none for a task never reopened), as a merge by hand is.
 * One recorded since that names the commit a job from before the reopen staged or landed is about the earlier delivery:
 * a candidate made of it then, which reached main only now.
 */
export function onMainSql(alias: string): Prisma.Sql {
  const task = Prisma.raw(alias);
  return Prisma.sql`((${Prisma.raw(taskLandingSql(alias))}) = 'ON_UPSTREAM' AND EXISTS (
    SELECT 1 FROM "session_merge_receipt" on_main
      JOIN "project_codebase" main_line ON main_line."project_id" = ${task}."project_id" AND main_line."slot" = 'primary'
      LEFT JOIN "task_progress" epoch ON epoch."task_id" = ${task}."id"
     WHERE on_main."task_id" = ${task}."id" AND on_main."result" IN (${Prisma.join([...LANDED_RESULTS])})
       AND on_main."target_branch" = ${Prisma.raw(branchNameSql('main_line."upstream_ref"'))}
       AND (on_main."source_sha" = ${task}."delivered_sha"
         OR epoch."epoch_started_at" IS NULL
         OR (on_main."created_at" AT TIME ZONE 'UTC' >= epoch."epoch_started_at"
           AND NOT EXISTS (
             SELECT 1 FROM "project_integration_job" before
              WHERE before."task_id" = ${task}."id" AND before."created_at" < epoch."epoch_started_at"
                AND on_main."source_sha" IN (before."source_sha", before."landed_sha"))))))`;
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
