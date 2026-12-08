-- 2236 — Agent-First Landing Phase 2b `STAGE_TASK` constraint parity (agent-first-landing.md §5.1, §10.3).
--
-- Widens three constraints/indexes that previously named `'LAND_TASK'` alone so `STAGE_TASK` shares
-- the same rev 45 `MAIN_SYNC_HELD` line-sync hold, explicit retry, and J3 single-in-flight-per-task
-- invariants:
--   1. `project_integration_job_event_main_sync_held_chk` (1582): admit `'STAGE_TASK'` alongside `'LAND_TASK'`.
--   2. `project_integration_job_retry_kind_chk` (0368): admit `'STAGE_TASK'` alongside `'LAND_TASK'` and `'CHECK_PROMOTION'`.
--   3. `project_integration_job_task_inflight_key` (1527): enforce J3 across both `'LAND_TASK'` and `'STAGE_TASK'`.

ALTER TABLE "project_integration_job_event"
  DROP CONSTRAINT IF EXISTS "project_integration_job_event_main_sync_held_chk",
  ADD CONSTRAINT "project_integration_job_event_main_sync_held_chk" CHECK (
    "kind" <> 'ENQUEUED' OR "data"->>'cause' IS DISTINCT FROM 'MAIN_SYNC_HELD' OR
    "data"->>'kind' IN ('LAND_TASK', 'STAGE_TASK'));

ALTER TABLE "project_integration_job"
  DROP CONSTRAINT IF EXISTS "project_integration_job_retry_kind_chk",
  ADD CONSTRAINT "project_integration_job_retry_kind_chk" CHECK (
    "retry_of_job_id" IS NULL OR "kind" IN ('LAND_TASK', 'STAGE_TASK', 'CHECK_PROMOTION'));

DROP INDEX IF EXISTS "project_integration_job_task_inflight_key";
CREATE UNIQUE INDEX "project_integration_job_task_inflight_key"
  ON "project_integration_job" ("task_id")
  WHERE "kind" IN ('LAND_TASK', 'STAGE_TASK') AND "state" IN ('QUEUED', 'RUNNING', 'PULL_REQUEST');
