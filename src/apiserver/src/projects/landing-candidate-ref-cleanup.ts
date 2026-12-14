import { Prisma } from '@prisma/client';

import { IN_FLIGHT_JOB_STATES_SQL } from './in-flight-job-states';
import { candidateHoldingRef } from './landing-candidate';

/**
 * Holding refs of landing candidates that settled without landing (migration 2306).
 *
 * A PREPARE_CANDIDATE pushes `refs/heads/orbit/candidate/<candidateId>`; a LANDED candidate's
 * LAND_CANDIDATE deletes it. Every other terminal state runs no further job, so the ref would stay on
 * the upstream for good — and a policy re-gate supersedes every waiting candidate on each policy edit.
 * Each PREPARE_CANDIDATE claim therefore names up to {@link RETIRED_REFS_PER_PREPARE} such refs of its
 * codebase (`retiredCandidateRefs`), the runner deletes them and answers which are gone
 * (`retiredCandidateRefsDeleted`), and the result records each in `project_landing_candidate_ref_cleanup`,
 * so no ref is named twice once gone.
 *
 * A ref is named only when it cannot still be needed:
 *  - its candidate is CONFLICT, FAILED, DECLINED, CANCELLED or SUPERSEDED — never LANDED, never live;
 *  - it is the candidate's own `refs/heads/orbit/candidate/<id>`, which no other candidate holds (a
 *    replacement or catch-up child copies the source commits, never its predecessor's ref);
 *  - no job of its landing is in flight (a cancelled check still winding down keeps it).
 */
export const RETIRED_CANDIDATE_STATES = ['CONFLICT', 'FAILED', 'DECLINED', 'CANCELLED', 'SUPERSEDED'] as const;
export const RETIRED_REFS_PER_PREPARE = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Db = Prisma.TransactionClient;

/** The retired holding refs a PREPARE_CANDIDATE of `codebaseId` should delete, oldest first. */
export async function retiredCandidateRefsFor(
  db: Db,
  input: { ownerId: string; codebaseId: string; excludeCandidateId?: string },
): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ id: string; candidateRef: string }>>`
    SELECT c."id", c."candidate_ref" AS "candidateRef"
      FROM "project_landing_candidate" c
     WHERE c."codebase_id" = ${input.codebaseId}::uuid
       AND c."owner_id" = ${input.ownerId}::uuid
       AND c."state" IN (${Prisma.join([...RETIRED_CANDIDATE_STATES])})
       AND c."candidate_ref" = 'refs/heads/orbit/candidate/' || c."id"::text
       AND c."id" IS DISTINCT FROM ${input.excludeCandidateId ?? null}::uuid
       AND NOT EXISTS (SELECT 1 FROM "project_landing_candidate_ref_cleanup" r WHERE r."candidate_id" = c."id")
       AND NOT EXISTS (
             SELECT 1 FROM "project_integration_job" j
              WHERE j."landing_id" = c."landing_id" AND j."state" IN ${IN_FLIGHT_JOB_STATES_SQL})
     ORDER BY c."settled_at" ASC NULLS FIRST, c."id"
     LIMIT ${RETIRED_REFS_PER_PREPARE}`;
  return rows.map((row) => row.candidateRef);
}

/**
 * Record the refs a PREPARE_CANDIDATE reported gone. Only refs of this owner's and codebase's retired
 * candidates count — a runner's answer names nothing else into the table — and a candidate already
 * recorded is left as it is, so a replayed or repeated answer writes nothing. Returns the candidate ids
 * recorded now.
 */
export async function recordRetiredCandidateRefsDeletedInTx(
  tx: Db,
  input: { ownerId: string; codebaseId: string; jobId: string; refs: unknown; now: Date },
): Promise<string[]> {
  if (!Array.isArray(input.refs)) return [];
  const prefix = candidateHoldingRef('');
  const ids = [...new Set(input.refs
    .filter((ref): ref is string => typeof ref === 'string' && ref.startsWith(prefix))
    .map((ref) => ref.slice(prefix.length).toLowerCase())
    .filter((id) => UUID.test(id)))].slice(0, RETIRED_REFS_PER_PREPARE);
  if (ids.length === 0) return [];
  const rows = await tx.$queryRaw<Array<{ candidateId: string }>>`
    INSERT INTO "project_landing_candidate_ref_cleanup" ("candidate_id", "owner_id", "candidate_ref", "job_id", "cleaned_at")
    SELECT c."id", c."owner_id", c."candidate_ref", ${input.jobId}::uuid, ${input.now}
      FROM "project_landing_candidate" c
     WHERE c."id" IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
       AND c."candidate_ref" = 'refs/heads/orbit/candidate/' || c."id"::text
       AND c."owner_id" = ${input.ownerId}::uuid
       AND c."codebase_id" = ${input.codebaseId}::uuid
       AND c."state" IN (${Prisma.join([...RETIRED_CANDIDATE_STATES])})
    ON CONFLICT ("candidate_id") DO NOTHING
    RETURNING "candidate_id" AS "candidateId"`;
  return rows.map((row) => row.candidateId);
}
