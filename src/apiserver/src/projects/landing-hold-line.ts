import { Prisma, type LandingHold } from '@prisma/client';

import { runnerOfflineSql, runnerPresenceSql } from '../runners/runner-presence';
import { landingRepositoryIdentitySql, receiptTargetBranches } from './project-criterion-landing';

/**
 * What waits for a held branch and what is moving it now (docs/design/parallel-landing-queue.md §3.12.2). Reads only;
 * LandingHoldLineService lets the line in, one at a time.
 *
 * A session merge waits as `session.merge_held_at`, a landing as QUEUED_TO_LAND with `queued_to_land_at`, a pull request
 * GitHub would merge as `github_pull_request.merge_held_at`, a LAND_PROMOTION as its QUEUED job, in line since it was
 * queued. The line is in that order, then by id, whatever hold each of them met first: a merge passed over in one line
 * keeps its place in the next. The landing that has the branch is not in it, and neither is one still being checked.
 */

const identity = (column: string) => Prisma.raw(landingRepositoryIdentitySql(column));

/** Pull request `pr` and the address of its repository: its landing's codebase, else its workspace's. */
const PULL_REQUEST_REPOSITORY = Prisma.sql`
  "github_pull_request" pr
  LEFT JOIN "project_landing" pr_landing ON pr_landing."id" = pr."landing_id"
  LEFT JOIN "project_codebase" pr_codebase ON pr_codebase."id" = pr_landing."codebase_id"
  LEFT JOIN "workspace" pr_workspace ON pr_workspace."id" = pr."workspace_id"`;
const PULL_REQUEST_REPO_URL = 'COALESCE(pr_codebase."canonical_repo_url", pr_workspace."repo_url")';

/** The address of the repository a pull request is in, as the line reads it. */
export async function pullRequestRepoUrl(db: Prisma.TransactionClient, pullRequestId: string): Promise<string | null> {
  const [row] = await db.$queryRaw<Array<{ repoUrl: string | null }>>`
    SELECT ${Prisma.raw(PULL_REQUEST_REPO_URL)} AS "repoUrl" FROM ${PULL_REQUEST_REPOSITORY} WHERE pr."id" = ${pullRequestId}::uuid`;
  return row?.repoUrl ?? null;
}

/** The hold, its row locked. */
export async function lockHoldInTx(tx: Prisma.TransactionClient, holdId: string): Promise<LandingHold | null> {
  const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "landing_hold" WHERE "id" = ${holdId}::uuid FOR UPDATE`;
  return locked ? tx.landingHold.findUnique({ where: { id: locked.id } }) : null;
}

/**
 * Whether a write to this branch has begun in the account and its runner was heard from after `heardSince`: a landing
 * being merged, a session merge a runner has claimed, a push from a main checkout, a pull request Orbit is asking GitHub
 * to merge. A session merge that has not named its target may be going to this branch, so it counts. A landing no runner
 * has claimed yet is as old as its job, and a pull request as its question to GitHub. The holder's own landing counts only
 * once the hold has ended.
 */
export async function writeUnderWay(db: Prisma.TransactionClient, hold: LandingHold, heardSince: Date): Promise<boolean> {
  const refs = receiptTargetBranches(hold.branchRef);
  const writes = await db.$queryRaw<Array<{ seenAt: Date | null }>>`
    SELECT CASE WHEN job."state" = 'QUEUED' THEN job."updated_at" ELSE ${runnerPresenceSql('r')} END AS "seenAt"
      FROM "project_integration_job" job
      JOIN "project_codebase" codebase ON codebase."id" = job."codebase_id"
      LEFT JOIN "runner" r ON r."id" = job."runner_id"
     WHERE job."owner_id" = ${hold.ownerId}::uuid
       AND job."kind" IN ('LAND_CANDIDATE', 'LAND_PROMOTION')
       AND (job."state" = 'RUNNING' OR (job."state" = 'QUEUED' AND job."kind" = 'LAND_CANDIDATE'))
       AND job."target_ref" = ANY(${refs}::text[])
       AND (${hold.state === 'DRAINING'}::boolean
            OR job."landing_id" IS DISTINCT FROM (SELECT "landing_id" FROM "project_landing_candidate" WHERE "id" = ${hold.candidateId}::uuid))
       AND ${identity('codebase."canonical_repo_url"')} = ${hold.repoKey}
    UNION ALL
    SELECT ${runnerPresenceSql('r')}
      FROM "session" s
      JOIN "workspace" w ON w."id" = s."workspace_id"
      LEFT JOIN "runner" r ON r."id" = s."assigned_runner_id"
     WHERE s."owner_id" = ${hold.ownerId}::uuid
       AND s."merge_status" = 'pending'
       AND s."merge_operation_owner" IS NOT NULL
       AND COALESCE(s."merge_recovery_action", 'apply') = 'apply'
       AND (s."merge_target" IS NULL OR s."merge_target" = ANY(${refs}::text[]))
       AND ${identity('w."repo_url"')} = ${hold.repoKey}
    UNION ALL
    SELECT ${runnerPresenceSql('r')}
      FROM "main_checkout_request" push
      JOIN "workspace" w ON w."id" = push."workspace_id"
      LEFT JOIN "runner" r ON r."id" = push."runner_id"
     WHERE push."owner_id" = ${hold.ownerId}::uuid
       AND push."kind" = 'push'
       AND push."state" = 'claimed'
       AND ${identity('w."repo_url"')} = ${hold.repoKey}
    UNION ALL
    SELECT pr."merging_at"
      FROM ${PULL_REQUEST_REPOSITORY}
     WHERE pr."owner_id" = ${hold.ownerId}::uuid
       AND pr."state" = 'OPEN'
       AND pr."merging_at" IS NOT NULL
       AND pr."base_ref" = ANY(${refs}::text[])
       AND ${identity(PULL_REQUEST_REPO_URL)} = ${hold.repoKey}`;
  return writes.some(({ seenAt }) => seenAt !== null && seenAt > heardSince);
}

export interface LineItem {
  kind: 'SESSION_MERGE' | 'PROJECT_LANDING' | 'PULL_REQUEST' | 'LAND_PROMOTION';
  id: string;
  queuedAt: Date;
  /** Its turn came and it could not go. It keeps its place. */
  skippedAt: Date | null;
  skippedReason: string | null;
  /** Whether a runner that could do it is there. Always true of the others: several runners may take a landing, and none merges a pull request. */
  runnerOnline: boolean;
}

/**
 * Whether session `s` waits for this hold's branch. One that named no branch, and whose runner has not said which that is,
 * waits for the hold it met, and goes when no other branch of the repository is held either.
 */
const waitsForBranchSql = (hold: LandingHold, refs: string[]) => Prisma.sql`
  s."merge_held_at" IS NOT NULL
  AND (COALESCE(s."merge_held_target", s."merge_default_target") = ANY(${refs}::text[])
       OR (COALESCE(s."merge_held_target", s."merge_default_target") IS NULL AND s."merge_held_hold_id" = ${hold.id}::uuid
           AND NOT EXISTS (SELECT 1 FROM "landing_hold" other
                            WHERE other."owner_id" = ${hold.ownerId}::uuid AND other."repo_key" = ${hold.repoKey}
                              AND other."id" <> ${hold.id}::uuid AND other."state" IN ('TAKING', 'HELD', 'DRAINING'))))`;

/** Everything in this hold's line, first to last. */
export async function lineOf(db: Prisma.TransactionClient, hold: LandingHold): Promise<LineItem[]> {
  const refs = receiptTargetBranches(hold.branchRef);
  const holder = hold.state === 'DRAINING' ? null : hold.candidateId;
  return db.$queryRaw<LineItem[]>`
    SELECT 'SESSION_MERGE' AS "kind", s."id", s."merge_held_at" AS "queuedAt", s."merge_held_skipped_at" AS "skippedAt",
           s."merge_held_skipped_reason" AS "skippedReason", r."id" IS NOT NULL AND NOT ${runnerOfflineSql('r')} AS "runnerOnline"
      FROM "session" s
      JOIN "workspace" w ON w."id" = s."workspace_id"
      LEFT JOIN "runner" r ON r."id" = s."assigned_runner_id"
     WHERE s."owner_id" = ${hold.ownerId}::uuid
       AND ${waitsForBranchSql(hold, refs)}
       AND ${identity('w."repo_url"')} = ${hold.repoKey}
    UNION ALL
    SELECT 'PROJECT_LANDING', c."id", c."queued_to_land_at", c."land_skipped_at",
           CASE WHEN c."land_skipped_at" IS NOT NULL THEN 'NOT_CLAIMED' END, true
      FROM "project_landing_candidate" c
      JOIN "project_codebase" codebase ON codebase."id" = c."codebase_id"
     WHERE c."owner_id" = ${hold.ownerId}::uuid
       AND c."state" = 'QUEUED_TO_LAND'
       AND c."id" IS DISTINCT FROM ${holder}::uuid
       AND c."upstream_ref" = ANY(${refs}::text[])
       AND ${identity('codebase."canonical_repo_url"')} = ${hold.repoKey}
    UNION ALL
    SELECT 'PULL_REQUEST', pr."id", pr."merge_held_at", pr."merge_skipped_at",
           CASE WHEN pr."merge_skipped_at" IS NOT NULL THEN 'NOT_CLAIMED' END, true
      FROM ${PULL_REQUEST_REPOSITORY}
     WHERE pr."owner_id" = ${hold.ownerId}::uuid
       AND pr."state" = 'OPEN'
       AND pr."merge_held_at" IS NOT NULL
       AND pr."condition" = 'MERGEABLE'
       AND pr."base_ref" = ANY(${refs}::text[])
       AND ${identity(PULL_REQUEST_REPO_URL)} = ${hold.repoKey}
    UNION ALL
    SELECT 'LAND_PROMOTION', job."id", job."created_at", job."land_skipped_at",
           CASE WHEN job."land_skipped_at" IS NOT NULL THEN 'NOT_CLAIMED' END, true
      FROM "project_integration_job" job
      JOIN "project_codebase" codebase ON codebase."id" = job."codebase_id"
     WHERE job."owner_id" = ${hold.ownerId}::uuid
       AND job."kind" = 'LAND_PROMOTION'
       AND job."state" = 'QUEUED'
       AND job."cancel_requested_at" IS NULL
       AND (job."not_before_at" IS NULL OR job."not_before_at" <= now())
       AND job."target_ref" = ANY(${refs}::text[])
       AND ${identity('codebase."canonical_repo_url"')} = ${hold.repoKey}
     ORDER BY "queuedAt", "id"`;
}

/** The landings into this branch that are still being checked, oldest first. They are not in the line: no turn waits for them. */
export async function checkedForBranch(db: Prisma.TransactionClient, hold: LandingHold): Promise<Array<{ id: string; checkingSince: Date }>> {
  const refs = receiptTargetBranches(hold.branchRef);
  const holder = hold.state === 'DRAINING' ? null : hold.candidateId;
  return db.$queryRaw`
    SELECT c."id", c."created_at" AS "checkingSince"
      FROM "project_landing_candidate" c
      JOIN "project_codebase" codebase ON codebase."id" = c."codebase_id"
     WHERE c."owner_id" = ${hold.ownerId}::uuid
       AND c."state" IN ('PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING')
       AND c."id" IS DISTINCT FROM ${holder}::uuid
       AND c."upstream_ref" = ANY(${refs}::text[])
       AND ${identity('codebase."canonical_repo_url"')} = ${hold.repoKey}
     ORDER BY c."created_at", c."id"`;
}

/**
 * Whose turn is next once the hold has ended; null when nothing is left that can go. What was passed over in this line is
 * out of it until the branch is free, except a merge whose runner was away and has come back.
 */
export async function nextInLine(db: Prisma.TransactionClient, hold: LandingHold): Promise<LineItem | null> {
  const items = await lineOf(db, hold);
  return items.find((item) => item.skippedAt === null || item.skippedAt < hold.endedAt!
    || (item.skippedReason === 'RUNNER_OFFLINE' && item.runnerOnline)) ?? null;
}

/**
 * The session merges of an account's repositories that wait for a branch no hold has any more: passed over and left behind,
 * or in a line whose branch turned out to be another one. The one tried longest ago comes first, so that one no runner takes
 * up does not go ahead of the others again; those tried at the same time, or never, are in the order they were asked for.
 */
export async function mergesOutOfLine(
  db: Prisma.TransactionClient,
): Promise<Array<{ id: string; ownerId: string; repoUrl: string | null; holdId: string }>> {
  return db.$queryRaw`
    SELECT s."id", s."owner_id" AS "ownerId", w."repo_url" AS "repoUrl", s."merge_held_hold_id" AS "holdId"
      FROM "session" s
      LEFT JOIN "workspace" w ON w."id" = s."workspace_id"
      CROSS JOIN LATERAL (SELECT COALESCE(s."merge_held_target", s."merge_default_target") AS "branch") target
     WHERE s."merge_held_at" IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM "landing_hold" hold
          WHERE hold."owner_id" = s."owner_id" AND hold."state" IN ('TAKING', 'HELD', 'DRAINING')
            AND hold."repo_key" = ${identity('w."repo_url"')}
            AND (target."branch" IS NULL OR hold."branch_ref" IN (target."branch", 'refs/heads/' || target."branch")))
     ORDER BY s."merge_held_skipped_at" NULLS FIRST, s."merge_held_at", s."id"`;
}

/** The session merges to this branch no runner has claimed: asked for before the hold, and in its line from now on. */
export async function unclaimedMergesInto(
  db: Prisma.TransactionClient, hold: LandingHold,
): Promise<Array<{ id: string; operationId: string }>> {
  const refs = receiptTargetBranches(hold.branchRef);
  return db.$queryRaw`
    SELECT s."id", s."merge_operation_id" AS "operationId"
      FROM "session" s
      JOIN "workspace" w ON w."id" = s."workspace_id"
     WHERE s."owner_id" = ${hold.ownerId}::uuid
       AND s."merge_status" = 'pending' AND s."merge_operation_owner" IS NULL AND s."merge_operation_id" IS NOT NULL
       AND COALESCE(s."merge_recovery_action", 'apply') = 'apply'
       AND (COALESCE(s."merge_target", s."merge_default_target") IS NULL
            OR COALESCE(s."merge_target", s."merge_default_target") = ANY(${refs}::text[]))
       AND ${identity('w."repo_url"')} = ${hold.repoKey}
     ORDER BY s."merge_requested_at", s."id"`;
}

/** Each of these holds, and whether its branch is held now, by it or by a later one: what "main is free" asks. */
export async function readHeldBranches(
  db: Prisma.TransactionClient, holdIds: string[],
): Promise<Array<{ id: string; ownerId: string; state: string; branchRef: string; branchHeld: boolean }>> {
  if (holdIds.length === 0) return [];
  return db.$queryRaw`
    SELECT h."id", h."owner_id" AS "ownerId", h."state", h."branch_ref" AS "branchRef",
           EXISTS (SELECT 1 FROM "landing_hold" active
                    WHERE active."owner_id" = h."owner_id" AND active."repo_key" = h."repo_key"
                      AND active."branch_ref" = h."branch_ref" AND active."state" IN ('TAKING', 'HELD', 'DRAINING')) AS "branchHeld"
      FROM "landing_hold" h
     WHERE h."id" = ANY(${holdIds}::uuid[])`;
}
