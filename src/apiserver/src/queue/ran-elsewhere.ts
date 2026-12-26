import { Prisma } from '@prisma/client';

/**
 * Which of `sessionIds` last had their conversation on another runner than `runnerId`: the newest message or tool call
 * Orbit holds of them was stored by another runner. A session moved away and back is the case: the Claude transcript
 * the runner may still hold from the earlier stay lacks those turns, so it is told not to resume it
 * (ClaimedSession.ranElsewhere). A move between two of one runner's workspaces is not one. An event from before
 * provenance was recorded names no runner and is not taken for another's.
 */
export async function sessionsLastRunElsewhere(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  sessionIds: string[],
  runnerId: string,
): Promise<Set<string>> {
  if (sessionIds.length === 0) return new Set();
  const rows = await db.$queryRaw<Array<{ ran_elsewhere_id: string }>>`
    SELECT ids."id"::text AS "ran_elsewhere_id"
    FROM unnest(${sessionIds}::uuid[]) AS ids("id")
    CROSS JOIN LATERAL (
      SELECT e."ingested_by_runner_id" AS "runner_id" FROM "run_event" e
      WHERE e."session_id" = ids."id" AND e."type" IN ('user', 'assistant', 'tool_use', 'tool_result')
      ORDER BY e."seq" DESC LIMIT 1
    ) last
    WHERE last."runner_id" <> ${runnerId}::uuid
  `;
  return new Set(rows.map((row) => row.ran_elsewhere_id));
}
