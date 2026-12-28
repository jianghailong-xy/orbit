import { Prisma } from '@prisma/client';

import { taskLandingSql } from './project-criterion-landing';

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

function taskOnMainSql(taskId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "task" landed WHERE landed."id" = ${taskId} AND (${Prisma.raw(taskLandingSql('landed'))}) = 'ON_UPSTREAM')`;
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
