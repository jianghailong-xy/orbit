-- 2392 — what landings left behind on GitHub is cleaned up by the deploy (docs/design/protected-branch-landing.md §4.8).
--
-- WHY
-- ===
-- The pull request door closes an open pull request, and deletes its `orbit/land/<id>` branch, once the landing it
-- belongs to settled. Rows written before that rule keep it from ever looking:
--   * a job still in PULL_REQUEST although its landing candidate ended long ago, so the landing counts as moving;
--   * a landing never settled although its candidate ended, or its task was cancelled, deleted or moved;
--   * a pull request that merged or was closed with its branch left on GitHub, which nothing recorded.
--
-- WHAT IT DOES
-- ============
--   1. `github_pull_request.head_branch_deleted_at`: when Orbit deleted the head branch of a merged or closed pull
--      request, or found it gone. NULL on every existing row, which is what the door's re-read works through, a few at
--      a time, by the partial index.
--   2. Settles those landings as the live rules would have (`projects/landing-session.ts`: `candidateSettledAs`,
--      `settleTaskSegmentAfterCancel`, `settleTaskSegmentsAfterDelete`, `settleTaskSegmentAfterMove`), each with its
--      LANDING session. A task's landing is settled only where it holds an open pull request and nothing is in flight.
--   3. Cancels the jobs.
-- GitHub is not called here: the door's next re-read finds the settled landings and closes their pull requests.
--
-- Every write is keyed on what it changes (`settled_at IS NULL`, `state = 'PULL_REQUEST'`), so running this again
-- changes nothing. The sessions are locked before the landings, the order the live settlement takes them in
-- (`common/lock-order.ts`), so an apiserver still serving during the deploy cannot deadlock with it.
--
-- 2392: the highest number on every origin ref and local branch was 2391 when this was written.

ALTER TABLE "github_pull_request"
  ADD COLUMN IF NOT EXISTS "head_branch_deleted_at" TIMESTAMPTZ(3);

CREATE INDEX IF NOT EXISTS "github_pull_request_branch_left_idx"
  ON "github_pull_request" ("id")
  WHERE "state" IN ('MERGED', 'CLOSED') AND "head_branch_deleted_at" IS NULL;

DO $$
DECLARE
  over RECORD;
BEGIN
  FOR over IN
    SELECT l."id", l."session_id",
           CASE c."state" WHEN 'LANDED' THEN 'LANDED' WHEN 'DECLINED' THEN 'DECLINED' ELSE 'CANCELLED' END AS "settled_as"
      FROM "project_landing" l
      -- The landing's newest candidate speaks for it, as `settleCandidateLanding` reads it.
      JOIN LATERAL (
        SELECT "state" FROM "project_landing_candidate"
         WHERE "landing_id" = l."id" ORDER BY "created_at" DESC, "id" DESC LIMIT 1
      ) c ON c."state" IN ('LANDED', 'CONFLICT', 'FAILED', 'DECLINED', 'CANCELLED', 'SUPERSEDED')
     WHERE l."subject" = 'CANDIDATE' AND l."settled_at" IS NULL
    UNION ALL
    SELECT l."id", l."session_id",
           CASE WHEN t."id" IS NULL THEN 'DELETED' ELSE 'CANCELLED' END
      FROM "project_landing" l
      LEFT JOIN "task" t ON t."id" = l."task_id"
     WHERE l."subject" = 'TASK' AND l."settled_at" IS NULL
       AND (t."id" IS NULL OR t."status" = 'CANCELLED' OR t."project_id" IS DISTINCT FROM l."project_id")
       AND EXISTS (
         SELECT 1 FROM "github_pull_request" pr
          WHERE pr."landing_id" = l."id" AND pr."state" IN ('OPENING', 'OPEN'))
       AND NOT EXISTS (
         SELECT 1 FROM "project_integration_job" j
          WHERE j."landing_id" = l."id" AND j."kind" <> 'CHECK_PROMOTION'
            AND j."state" IN ('QUEUED', 'RUNNING', 'PULL_REQUEST'))
  LOOP
    PERFORM 1 FROM "session" WHERE "id" = over."session_id" FOR UPDATE;
    UPDATE "project_landing"
       SET "settled_at" = now(), "settled_as" = over."settled_as"
     WHERE "id" = over."id" AND "settled_at" IS NULL;
    -- These three columns are a `timestamp` holding UTC.
    UPDATE "session"
       SET "turn_state" = NULL, "completed_at" = now() AT TIME ZONE 'UTC',
           "finished_at" = now() AT TIME ZONE 'UTC', "updated_at" = now() AT TIME ZONE 'UTC'
     WHERE "id" = over."session_id" AND "finished_at" IS NULL;
  END LOOP;
END $$;

UPDATE "project_integration_job" j
   SET "state" = 'CANCELLED', "finished_at" = now(), "updated_at" = now()
  FROM "project_landing_candidate" c
 WHERE j."landing_id" = c."landing_id"
   AND j."state" = 'PULL_REQUEST'
   AND c."state" IN ('LANDED', 'CONFLICT', 'FAILED', 'DECLINED', 'CANCELLED', 'SUPERSEDED')
   AND NOT EXISTS (
     SELECT 1 FROM "project_landing_candidate" live
      WHERE live."landing_id" = c."landing_id"
        AND live."state" NOT IN ('LANDED', 'CONFLICT', 'FAILED', 'DECLINED', 'CANCELLED', 'SUPERSEDED'));
