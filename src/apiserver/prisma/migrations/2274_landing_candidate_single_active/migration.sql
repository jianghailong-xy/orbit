-- Agent-First Landing Visibility Phase 1: Single-Active-Candidate invariant.
--
--   1. Settles orphaned PLANNING candidates whose policy_session_id is missing or deleted in `session`
--      to FAILED (`GATE_SESSION_FAILED`), along with their open CANDIDATE ProjectLanding container.
--   2. Settles any duplicate non-terminal candidates per `(project_id, serial_key)` to SUPERSEDED,
--      keeping at most one active candidate (preferring LANDING / PULL_REQUEST over pre-landing
--      states, then newest created_at/id), and cancels any queued jobs / unsettled steps / open
--      CANDIDATE ProjectLanding rows belonging to the superseded candidates.
--   3. Installs partial unique index `project_landing_candidate_active_serial_key` enforcing at most
--      one non-terminal candidate per `(project_id, serial_key)`.

-- 1. Settle orphaned PLANNING candidates whose policy_session_id does not exist in `session`.
UPDATE "project_landing_candidate" plc
   SET "state" = 'FAILED',
       "failure_code" = COALESCE(plc."failure_code", 'GATE_SESSION_FAILED'),
       "settled_at" = COALESCE(plc."settled_at", CURRENT_TIMESTAMP)
 WHERE plc."state" = 'PLANNING'
   AND (
     plc."policy_session_id" IS NULL
     OR NOT EXISTS (
       SELECT 1
         FROM "session" s
        WHERE s."id" = plc."policy_session_id"
          AND s."deleted_at" IS NULL
     )
   );

-- 2. Settle duplicate non-terminal candidates per (project_id, serial_key) to SUPERSEDED.
WITH ranked AS (
  SELECT plc."id",
         ROW_NUMBER() OVER (
           PARTITION BY plc."project_id", plc."serial_key"
           ORDER BY
             CASE WHEN plc."state" IN ('LANDING', 'PULL_REQUEST') THEN 0 ELSE 1 END ASC,
             plc."created_at" DESC,
             plc."id" DESC
         ) AS rn
    FROM "project_landing_candidate" plc
   WHERE plc."state" IN (
     'PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING', 'AWAITING_OWNER', 'LANDING', 'PULL_REQUEST'
   )
)
UPDATE "project_landing_candidate" plc
   SET "state" = 'SUPERSEDED',
       "settled_at" = COALESCE(plc."settled_at", CURRENT_TIMESTAMP)
  FROM ranked
 WHERE plc."id" = ranked."id"
   AND ranked.rn > 1;

-- 3. Clean up open ProjectLanding containers, QUEUED jobs, and unsettled steps for candidates settled above.
UPDATE "project_landing" pl
   SET "settled_at" = COALESCE(plc."settled_at", CURRENT_TIMESTAMP),
       "settled_as" = 'CANCELLED'
  FROM "project_landing_candidate" plc
 WHERE pl."id" = plc."landing_id"
   AND pl."subject" = 'CANDIDATE'
   AND pl."settled_at" IS NULL
   AND plc."state" IN ('FAILED', 'SUPERSEDED');

UPDATE "project_integration_job" j
   SET "state" = 'CANCELLED',
       "finished_at" = COALESCE(j."finished_at", CURRENT_TIMESTAMP),
       "updated_at" = CURRENT_TIMESTAMP
  FROM "project_landing_candidate" plc
 WHERE j."landing_id" = plc."landing_id"
   AND j."state" = 'QUEUED'
   AND plc."state" IN ('FAILED', 'SUPERSEDED');

UPDATE "project_landing_plan_step" s
   SET "status" = 'CANCELLED',
       "summary" = COALESCE(s."summary", 'SUPERSEDED: settled by single-active-candidate migration'),
       "finished_at" = COALESCE(s."finished_at", CURRENT_TIMESTAMP)
  FROM "project_landing_candidate" plc
 WHERE s."candidate_id" = plc."id"
   AND s."status" IN ('PENDING', 'RUNNING', 'INCONCLUSIVE')
   AND plc."state" = 'SUPERSEDED';

-- 4. Enforce at most one non-terminal candidate per (project_id, serial_key).
CREATE UNIQUE INDEX IF NOT EXISTS "project_landing_candidate_active_serial_key"
  ON "project_landing_candidate" ("project_id", "serial_key")
  WHERE "state" IN (
    'PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING', 'AWAITING_OWNER', 'LANDING', 'PULL_REQUEST'
  );
