import { Prisma } from '@prisma/client';

/**
 * File released work runs that failed, or that were ended or stopped (end reason `ended` or
 * `cancelled`), while retaining their transcripts and their end reason. Lock matching sessions in ID order
 * and return just the rows written, so callers can publish after commit.
 */
export async function reclaimFailedTaskSessions(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    taskIds: readonly string[];
    excludeSessionId?: string;
    /** Sessions released atomically beside the replacement (e.g. lost-runner replacement) must not be rewritten in a second transaction. */
    alsoExcludeSessionIds?: readonly string[];
    settledStatus?: 'DONE' | 'CANCELLED';
    now?: Date;
  },
): Promise<string[]> {
  const taskIds = [...new Set(input.taskIds)];
  if (taskIds.length === 0) return [];
  const now = input.now ?? new Date();
  const extraExcluded = [...new Set(input.alsoExcludeSessionIds ?? [])];
  const extraExcludeSql = extraExcluded.length > 0
    ? Prisma.sql`AND NOT (s."id" = ANY(${extraExcluded}::uuid[]))`
    : Prisma.empty;
  // A delayed start callback cannot file a run that failed after its replacement started.
  const superseded = input.excludeSessionId
    ? Prisma.sql`AND s."id" <> ${input.excludeSessionId}::uuid
        ${extraExcludeSql}
        AND s."finished_at" <= (
          SELECT replacement."created_at" FROM "session" replacement
           WHERE replacement."id" = ${input.excludeSessionId}::uuid
             AND replacement."task_id" = s."task_id"
             AND replacement."owner_id" = s."owner_id"
        )`
    : extraExcludeSql;
  const settled = input.settledStatus
    ? Prisma.sql`AND EXISTS (
        SELECT 1 FROM "task" t WHERE t."id" = s."task_id"
          AND t."status" = ${input.settledStatus}::task_status
          AND s."finished_at" <= t."updated_at"
      )`
    : Prisma.empty;
  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH handled AS (
      SELECT s."id" FROM "session" s
       WHERE s."owner_id" = ${input.ownerId}::uuid
         AND s."task_id" = ANY(${taskIds}::uuid[])
         AND s."starts_task_work" = true
         AND s."finished_at" IS NOT NULL
         AND ((s."end_reason" IS NULL AND s."last_turn_outcome" = 'FAILED')
              OR s."end_reason" IN ('ended', 'cancelled'))
         AND s."retry_at" IS NULL
         AND s."completed_at" IS NULL
         AND s."archived_at" IS NULL
         AND s."deleted_at" IS NULL
         ${superseded}
         ${settled}
       ORDER BY s."id"
       FOR UPDATE OF s
    )
    UPDATE "session" s
       SET "completed_at" = ${now}, "archived_at" = ${now}
      FROM handled
     WHERE s."id" = handled."id"
    RETURNING s."id"`);
  return rows.map((row) => row.id);
}
