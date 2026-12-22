import { Prisma, TaskStatus } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { seenSql, visibleSql, type WorkReader } from '../auth/work-visibility';

/** How far a supersession chain is followed before the row settles for the task it got to. */
export const SESSION_CREATED_TASKS_MAX_HOPS = 10;

/** A task another one took over, and names: the only kind whose chain is walked. */
export const taskTakenOverSql = (alias: string) =>
  Prisma.raw(`(${alias}."terminal_reason" = 'SUPERSEDED' AND ${alias}."superseded_by_task_id" IS NOT NULL)`);

/** A task that is not filed under the project its creator coordinates: the only kind a list row's badge counts. A
 *  coordinator's project tasks are the project's own progress (its row's bar, its progress card), so its badge counts
 *  the work it started outside the project (owner 2026-12-03, docs/mocks/project-row-created-tasks, A and Q2 yes). */
export const taskOutsideCreatorsProjectSql = (alias: string) =>
  Prisma.raw(`NOT EXISTS (SELECT 1 FROM "project" cp WHERE cp."id" = ${alias}."project_id"
                 AND cp."coordinator_session_id" = ${alias}."creator_session_id")`);

/** The Tasks strip's three tallies for one session: `done` and `failed` of `total`, cancelled tasks left out. */
export interface CreatedTaskTally {
  total: number;
  failed: number;
  done: number;
}

/**
 * Per session in `creators`, the tallies the Tasks strip above its composer draws (`done/total done`,
 * `N failed`; tasks/session-created-tasks.service.ts), counted the same way: a task another one took
 * over is counted as the task its chain reaches, once per chain end, and a cancelled one is not counted at all
 * (the owner, 2026-11-29), except that a coordinator's tasks in its own project are left out
 * (`taskOutsideCreatorsProjectSql`). Read for the list row's progress
 * badge (docs/mocks/session-row-task-progress), only for the sessions that have one, so a handful.
 * A session with no tasks the reader sees is absent.
 */
export async function readCreatedTaskTallies(
  prisma: Pick<PrismaService, '$queryRaw'>,
  reader: WorkReader,
  creators: readonly string[],
): Promise<Map<string, CreatedTaskTally>> {
  if (creators.length === 0) return new Map();
  const rows = await prisma.$queryRaw<Array<{ creatorId: string } & CreatedTaskTally>>(Prisma.sql`
    WITH RECURSIVE
    walk ("creator_id", "origin_id", "node_id", "depth") AS (
      SELECT t."creator_session_id", t."id", t."superseded_by_task_id", 1
        FROM "task" t
       WHERE ${seenSql(reader, 'task', 't')}
         AND t."creator_session_id" = ANY(${[...creators]}::uuid[])
         AND ${taskTakenOverSql('t')}
         AND ${taskOutsideCreatorsProjectSql('t')}
      UNION ALL
      SELECT w."creator_id", w."origin_id", n."superseded_by_task_id", w."depth" + 1
        FROM walk w
        JOIN "task" n ON n."id" = w."node_id"
       WHERE ${taskTakenOverSql('n')}
         AND w."depth" < ${SESSION_CREATED_TASKS_MAX_HOPS}::int
    ),
    reached AS (
      SELECT DISTINCT e."creator_id", e."head_id"
        FROM (SELECT DISTINCT ON (w."origin_id") w."creator_id", w."node_id" AS "head_id"
                FROM walk w
               ORDER BY w."origin_id", w."depth" DESC) e
    ),
    own AS (
      SELECT t."creator_session_id" AS "creator_id", t."status"
        FROM "task" t
       WHERE ${seenSql(reader, 'task', 't')}
         AND t."creator_session_id" = ANY(${[...creators]}::uuid[])
         AND t."id" NOT IN (SELECT w."origin_id" FROM walk w)
         AND ${taskOutsideCreatorsProjectSql('t')}
    ),
    beyond AS (
      SELECT r."creator_id", t."status"
        FROM reached r
        JOIN "task" t ON t."id" = r."head_id" AND ${visibleSql(reader, 'task', 't')}
       WHERE t."creator_session_id" IS DISTINCT FROM r."creator_id"
          OR ${taskTakenOverSql('t')} IS TRUE
    )
    SELECT l."creator_id"::text AS "creatorId",
           (count(*) FILTER (WHERE l."status" <> ${TaskStatus.CANCELLED}::task_status))::int AS "total",
           (count(*) FILTER (WHERE l."status" = ${TaskStatus.FAILED}::task_status))::int AS "failed",
           (count(*) FILTER (WHERE l."status" = ${TaskStatus.DONE}::task_status))::int AS "done"
      FROM (SELECT o."creator_id", o."status" FROM own o UNION ALL SELECT e."creator_id", e."status" FROM beyond e) l
     GROUP BY l."creator_id"`);
  return new Map(rows.map(({ creatorId, total, failed, done }) => [creatorId, { total, failed, done }]));
}
