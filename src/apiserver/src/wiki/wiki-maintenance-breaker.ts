import { Prisma } from '@prisma/client';

/**
 * The circuit breaker over a whole Wiki maintenance run (design §8.2, contract `maintenance.job.breaker`):
 * «单次运行改动超过 active 条目 10% 就熔断».
 *
 * `submitChangeset` counts the breaker per changeset (contract `reviewModes.floors.circuitBreaker`), and a
 * run proposes in several — one per topic, thirty ops at most each — so counted per changeset a run could
 * change ten percent of the space thirty ops at a time. For a maintenance run's changeset the count is
 * the run's instead: every entry the run's earlier changesets changed through the review mode (an op the
 * mode applied, or one that waits for its verification and so will apply on a verdict) is already
 * spent, and the space's active entries are counted as they stood when the run began — the active entries
 * now, adjusted for the lineages the run activated and retired.
 *
 * The run is its wiki job: a run the server's worker executes has no session, and every changeset it records
 * names the wiki job that runs it (`wiki_changeset.job_id`, migration 0407). A maintenance task's run before
 * P11 was one session, which every changeset it recorded named, and the count is the same over that. No clock
 * and no run row is read, so the count is the same whoever asks and whenever.
 *
 * A dry run answers with this count (`breakerReading`, contract `refusalRules.dryRun`): the entries the run
 * began with, what it has spent — a replay of its job included — and what remains. The run holds its
 * batches to that answer rather than counting anything of its own.
 */
export interface WikiMaintenanceRunChanges {
  /** The distinct entries the run's earlier changesets changed through the review mode. */
  changed: string[];
  /** Net change to the active population from this run. */
  activeDelta: number;
}

export async function wikiMaintenanceRunChanges(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  ownerId: string,
  spaceId: string,
  run: { sessionId: string | null; jobId: string | null },
): Promise<WikiMaintenanceRunChanges> {
  const scope = run.sessionId !== null
    ? Prisma.sql`c."session_id" = ${run.sessionId}::uuid`
    : Prisma.sql`c."session_id" IS NULL AND c."job_id" = ${run.jobId}::uuid`;
  const [row] = await db.$queryRaw<Array<{ changed: string[]; activeDelta: number }>>`
    WITH effects AS (
      SELECT o."entry_id", o."result_entry_id", o."op", o."applied_by_mode"
        FROM "wiki_changeset_op" o JOIN "wiki_changeset" c ON c."id" = o."changeset_id"
       WHERE c."owner_id" = ${ownerId}::uuid AND c."space_id" = ${spaceId}::uuid
         AND ${scope} AND c."origin" = 'maintenance'
         AND o."op" IN ('add', 'amend', 'retire', 'supersede')
         AND (o."applied_by_mode" IS NOT NULL OR o."decision" = 'verifying')
    ), born AS (
      SELECT DISTINCT result_entry_id AS id FROM effects WHERE op IN ('add', 'supersede')
    ), removed AS (
      SELECT DISTINCT entry_id AS id FROM effects
       WHERE op IN ('retire', 'supersede') AND applied_by_mode IS NOT NULL
      EXCEPT SELECT id FROM born
    )
    SELECT ARRAY(SELECT DISTINCT COALESCE(entry_id, result_entry_id)::text FROM effects
                  WHERE COALESCE(entry_id, result_entry_id) IS NOT NULL) AS changed,
           ((SELECT count(*) FROM born JOIN wiki_entry USING (id) WHERE status = 'active') -
            (SELECT count(*) FROM removed JOIN wiki_entry USING (id) WHERE status IN ('retired', 'superseded')))::int AS "activeDelta"`;
  return row!;
}
