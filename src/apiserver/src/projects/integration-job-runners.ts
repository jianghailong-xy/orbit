import { INTEGRATION_CLAIM_STALE_MS, LANDING_STEP_SANDBOX_CAPABILITY } from '@orbit/shared';
import { Prisma } from '@prisma/client';

import { sessionWorkspaceMachineIdSql } from '../common/session-workspace-machine';
import { onlyPersonSql, runnersTakingSql, runnerWorksForSql } from '../runners/added-runner';
import { runnerOfflineSql } from '../runners/runner-presence';
import { canonicalRepoUrlSql } from './project-criterion-landing';
import {
  FAST_LANE_INTEGRATION_JOB_KINDS,
  FAST_LANE_MAX_CONCURRENT_INTEGRATION_JOBS,
  INTEGRATION_JOB_CLAIM,
} from './project-integration-job';

/**
 * Which runners may run an integration job, and in which checkout (docs/design/parallel-landing-queue.md §3.4).
 *
 * A job runs on its source session's runner, in that session's checkout: a landing reads the work the session left
 * there. PREPARE_CANDIDATE and LAND_CANDIDATE on a REMOTE codebase read nothing local — they fetch the refs they work
 * from and push the ones they write — so any other runner that takes the job (`jobRunnersSql`) with a ready checkout of
 * the repository may run them too. Pinned like the rest, a candidate whose coordinator's runner is offline would hold its repository's
 * line against every candidate behind it.
 *
 * The claim (runner-api/integration-job-relay.ts), the runners a new job wakes, what keeps a linked runner reconciling
 * (runner-api/link-heartbeat.ts) and the line's "waiting for a runner" all read the rule from here.
 *
 * Each helper below names its enclosing statement's aliases: the job, its codebase, and its source session, which may
 * be missing (LEFT JOIN it).
 */

/**
 * What a runner declares when it knows the candidate jobs. An older one would run a kind it has never heard of as a
 * task's landing, so it is never handed another runner's. The capability is about sandboxed steps, but every runner
 * built since it exists declares it and it came after both kinds (and after `integration-pull-request/v1`, which a
 * policy that requires a pull request needs).
 */
export const CANDIDATE_JOBS_CAPABILITY = LANDING_STEP_SANDBOX_CAPABILITY;

/** How long a new candidate job is left to its source session's own runner, while that runner would take it. */
export const SOURCE_RUNNER_FIRST_MS = 5_000;

/** The runner aliased `runner` claims integration jobs on its next beat: there, not draining, and speaking the protocol. */
export function runnerClaimsJobsSql(runner: string): Prisma.Sql {
  const r = Prisma.raw(runner);
  return Prisma.sql`(${r}."id" IS NOT NULL
      AND NOT ${runnerOfflineSql(runner)}
      AND ${r}."status" <> 'DRAINING'
      AND ${r}."heartbeat_draining" IS NOT TRUE
      AND ${r}."heartbeat_lease_owner" IS NOT NULL
      AND ${INTEGRATION_JOB_CLAIM} = ANY(${r}."capabilities"))`;
}

/**
 * The checkout runner `runnerId` would run the job in, as a LATERAL: `own` when it is the source session's own machine.
 * No row is a runner that may not run it.
 *
 * Nobody chose another machine for this job, so one counts only when it is ready for work it is given automatically: a
 * live AUTO machine whose clone is finished and whose directory is not known to be missing or not a git checkout. Of
 * several, the one the job's claim was made for comes first (`claimed_work_dir`): a claim handed out again (J-T3a) runs
 * where it was handed out before.
 */
export function jobCheckoutSql(runnerId: Prisma.Sql, job: string, codebase: string, session: string): Prisma.Sql {
  const j = Prisma.raw(job);
  const cb = Prisma.raw(codebase);
  const s = Prisma.raw(session);
  return Prisma.sql`(
      SELECT m."work_dir" AS "workDir", m."id" IS NOT DISTINCT FROM source."machineId" AS "own"
        FROM (SELECT ${sessionWorkspaceMachineIdSql(s)} AS "machineId") source
       CROSS JOIN "workspace_machine" m
        JOIN "workspace" mw ON mw."id" = m."workspace_id"
       WHERE m."runner_id" = ${runnerId}
         AND (m."id" = source."machineId"
              OR (${j}."kind" IN ('PREPARE_CANDIDATE', 'LAND_CANDIDATE') AND ${cb}."ref_authority" = 'REMOTE'
                  AND mw."owner_id" = ${j}."owner_id" AND mw."deleted_at" IS NULL AND m."deleted_at" IS NULL
                  AND m."scheduling_mode" = 'AUTO'
                  AND (m."clone_state" IS NULL OR m."clone_state" = 'READY')
                  AND m."work_dir" <> '' AND m."work_dir_exists" IS NOT FALSE AND m."work_dir_is_git" IS NOT FALSE
                  AND ${Prisma.raw(canonicalRepoUrlSql('mw."repo_url"'))}
                      = ${Prisma.raw(canonicalRepoUrlSql(`${codebase}."canonical_repo_url"`))}))
       ORDER BY m."id" IS NOT DISTINCT FROM source."machineId" DESC,
                m."work_dir" IS NOT DISTINCT FROM ${j}."claimed_work_dir" DESC,
                mw."id" IS NOT DISTINCT FROM ${s}."workspace_id" DESC,
                mw."created_at", m."position", m."id"
       LIMIT 1
    )`;
}

/**
 * The runners that take the job: its account's own, and a member's own one added to that team, which until it is open
 * takes only what its person asked for and still answers for (runners/added-runner.ts).
 */
export function jobRunnersSql(job: string, session: string): Prisma.Sql {
  return runnersTakingSql(Prisma.sql`${Prisma.raw(job)}."owner_id"`, onlyPersonSql(Prisma.raw(session)));
}

/** Whether the source session's own runner would claim a candidate job now, a fast-lane slot of it being free. */
export function sourceRunnerFreeSql(session: string): Prisma.Sql {
  return Prisma.sql`EXISTS (
      SELECT 1
        FROM "workspace_machine" source_machine
        JOIN "runner" source_runner ON source_runner."id" = source_machine."runner_id"
       WHERE source_machine."id" = ${sessionWorkspaceMachineIdSql(Prisma.raw(session))}
         AND ${runnerClaimsJobsSql('source_runner')}
         AND ${runnerWorksForSql(Prisma.sql`source_runner."id"`, session)}
         AND (SELECT count(*)
                FROM "project_integration_job" busy
               WHERE busy."runner_id" = source_runner."id"
                 AND busy."state" = 'RUNNING'
                 AND busy."heartbeat_at" >= now() - (${INTEGRATION_CLAIM_STALE_MS}::int * interval '1 millisecond')
                 AND busy."kind" = ANY(${[...FAST_LANE_INTEGRATION_JOB_KINDS]}::text[])
             ) < ${FAST_LANE_MAX_CONCURRENT_INTEGRATION_JOBS})`;
}

/** Whether a runner other than the source session's would claim the job on its next beat. */
export function otherRunnerClaimsJobSql(job: string, codebase: string, session: string): Prisma.Sql {
  return Prisma.sql`EXISTS (
      SELECT 1
        FROM "runner" other_runner
       CROSS JOIN LATERAL ${jobCheckoutSql(Prisma.sql`other_runner."id"`, job, codebase, session)} other_checkout
       WHERE other_runner."id" IN ${jobRunnersSql(job, session)}
         AND NOT other_checkout."own"
         AND ${runnerClaimsJobsSql('other_runner')}
         AND ${CANDIDATE_JOBS_CAPABILITY} = ANY(other_runner."capabilities"))`;
}

/**
 * The workspace whose GitHub binding and landing mode a job lands by: its source session's, else the project's own.
 * Never the workspace of another runner's checkout: which machine runs a landing does not change how it may land.
 */
export function jobWorkspaceIdSql(job: string, session: string): Prisma.Sql {
  return Prisma.sql`COALESCE(${Prisma.raw(session)}."workspace_id", (
      SELECT p."coordinator_workspace_id" FROM "project" p WHERE p."id" = ${Prisma.raw(job)}."project_id"))`;
}

/**
 * The runners to wake for a job just queued: its source session's own, and, while that one would not claim it, every
 * other that would.
 */
export async function runnersToWakeForJob(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  jobId: string,
): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ runnerId: string }>>(Prisma.sql`
    SELECT r."id" AS "runnerId"
      FROM "project_integration_job" j
      JOIN "project_codebase" cb ON cb."id" = j."codebase_id"
      LEFT JOIN "session" s ON s."id" = j."session_id"
      JOIN "runner" r ON r."id" IN ${jobRunnersSql('j', 's')}
     CROSS JOIN LATERAL ${jobCheckoutSql(Prisma.sql`r."id"`, 'j', 'cb', 's')} checkout
     WHERE j."id" = ${jobId}::uuid
       AND (checkout."own"
            OR (${runnerClaimsJobsSql('r')}
                AND ${CANDIDATE_JOBS_CAPABILITY} = ANY(r."capabilities")
                AND NOT ${sourceRunnerFreeSql('s')}))`);
  return rows.map((row) => row.runnerId);
}
