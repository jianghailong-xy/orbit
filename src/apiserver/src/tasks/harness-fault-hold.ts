import { Logger } from '@nestjs/common';
import { CreatorType, Prisma } from '@prisma/client';

import { notCountedCodeSql } from '../common/run-not-counted';
import { releaseWasFailureSql } from '../common/session-release';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * The brake on a task whose runs keep failing for reasons that are not the task's (owner decision, 2026-12-17: "hold
 * after 3 in a row").
 *
 * A failed run recorded with a HARNESS, SETUP or POLICY_GATE code is not counted against its task
 * (common/run-not-counted.ts), so the failure budget never stops it and its backoff never slows it: without a brake of
 * its own the auto-run sweep would start such a task again every minute for as long as Orbit is broken, the machine
 * cannot run it, or the project rule refuses it. This is that brake, one for all three classes: each needs a person
 * (or Orbit) to fix something outside the task, and a mixed row (a fault, then a missing engine) is no closer to
 * running. A task whose newest HARNESS_FAULTS_IN_A_ROW runs of its work each ended on such a code is held: the retry
 * policy does not start it again (TasksService.autoRunHoldOff), its read says why (`autoRunSkipped`,
 * ORBIT_FAULTS_HELD), and its owner is told once (recordHarnessFaultHold). A run that ends any other way, started by
 * hand, breaks the row and lifts the hold.
 */
export const HARNESS_FAULTS_IN_A_ROW = 3;

/** The task-timeline signal of the hold: one comment for each row of faults that held the task. */
export const HARNESS_FAULTS_HELD_SIGNAL_CODE = 'HARNESS_FAULTS_HELD';

/** A held task: when the oldest run of the row started, and the newest run's own words. */
export interface HarnessFaultHold {
  taskId: string;
  since: Date;
  lastError: string | null;
}

type Reader = Pick<Prisma.TransactionClient, '$queryRaw'>;

/**
 * Of `taskIds`, the tasks held: the newest HARNESS_FAULTS_IN_A_ROW runs of the task's work were each released by a
 * failure recorded with a HARNESS, SETUP or POLICY_GATE code (notCountedCodeSql). A run still held, or one that ended any other way, is not a fault, so a task
 * with one among its newest runs is not held.
 */
export async function harnessFaultHolds(db: Reader, taskIds: readonly string[]): Promise<Map<string, HarnessFaultHold>> {
  const held = new Map<string, HarnessFaultHold>();
  if (taskIds.length === 0) return held;
  const rows = await db.$queryRaw<HarnessFaultHold[]>(Prisma.sql`
    SELECT r.task_id AS "taskId", min(r.created_at) AS "since",
           (array_agg(r.error ORDER BY r.n))[1] AS "lastError"
      FROM (
        SELECT s.task_id, s.created_at, s.error,
               (${releaseWasFailureSql('s')} AND ${notCountedCodeSql('s')}) AS fault,
               row_number() OVER (PARTITION BY s.task_id ORDER BY s.created_at DESC, s.id DESC) AS n
          FROM session s
         WHERE s.task_id IN (${Prisma.join(taskIds.map((id) => Prisma.sql`${id}::uuid`))})
           AND s.starts_task_work = true
      ) r
     WHERE r.n <= ${HARNESS_FAULTS_IN_A_ROW}
     GROUP BY r.task_id
    HAVING count(*) = ${HARNESS_FAULTS_IN_A_ROW} AND bool_and(r.fault)`);
  for (const row of rows) held.set(row.taskId, row);
  return held;
}

/** What the owner's alert says of a task the hold was just recorded on. */
export interface HarnessFaultAlert {
  ownerId: string;
  taskId: string;
  title: string;
}

/**
 * Record the hold on the task's timeline, once for each row of faults, and answer the alert its owner is owed; null
 * when the task is not held any more or this row of faults was already recorded.
 *
 * Once, because the sweep that calls this reads a held task every minute: the task's row is locked, the hold is read
 * again under the lock, and the comment written is itself the record that it was said. A comment newer than the
 * oldest run of the row belongs to this row. A task started by hand that fails the same way again is told again only
 * after HARNESS_FAULTS_IN_A_ROW more faults: the row those make begins after this comment.
 */
export async function recordHarnessFaultHold(prisma: PrismaService, taskId: string): Promise<HarnessFaultAlert | null> {
  return withTransactionRetry(prisma, async (tx) => {
    const [task] = await tx.$queryRaw<Array<{
      ownerId: string; title: string; assigneeId: string | null; creatorType: CreatorType; creatorId: string;
    }>>(Prisma.sql`
      SELECT t.owner_id AS "ownerId", t.title, t.assignee_id AS "assigneeId",
             t.creator_type AS "creatorType", t.creator_id AS "creatorId"
        FROM task t WHERE t.id = ${taskId}::uuid FOR UPDATE`);
    if (!task) return null;
    const hold = (await harnessFaultHolds(tx, [taskId])).get(taskId);
    if (!hold) return null;
    const said = await tx.taskComment.findFirst({
      where: { taskId, createdAt: { gt: hold.since }, body: { startsWith: `<!-- orbit:${HARNESS_FAULTS_HELD_SIGNAL_CODE} -->` } },
      select: { id: true },
    });
    if (said) return null;
    // Authored as postRunFailureComment authors its record of a failed run (reclaim-stalled-task.ts).
    await tx.taskComment.create({
      data: {
        taskId,
        authorType: task.assigneeId ? CreatorType.AGENT : task.creatorType,
        authorId: task.assigneeId ?? task.creatorId,
        body:
          `<!-- orbit:${HARNESS_FAULTS_HELD_SIGNAL_CODE} -->\n` +
          `**Held after ${HARNESS_FAULTS_IN_A_ROW} failures in a row that were not the task's (recorded by Orbit)**\n\n` +
          `The last ${HARNESS_FAULTS_IN_A_ROW} runs of this task each stopped before its work could be judged: on a fault ` +
          `of Orbit's own (Orbit, its runner or the engine process), on a machine or workspace that cannot run it, or on ` +
          `a project rule that refused the start. Those runs are not counted against the task or its model, and Orbit ` +
          `does not start the task again by itself.\n\n` +
          `The last failure:\n${hold.lastError || 'no reason recorded'}\n\n` +
          `Start the task by hand (Run Now / task_start) once that is fixed.\n\n` +
          `Signal source: ${HARNESS_FAULTS_HELD_SIGNAL_CODE}`,
      },
    });
    return { ownerId: task.ownerId, taskId, title: task.title };
  }, loggedRetry(logger, 'tasks.recordHarnessFaultHold'));
}

const logger = new Logger('HarnessFaultHold');
