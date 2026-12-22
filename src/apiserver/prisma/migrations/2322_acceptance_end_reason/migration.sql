-- Old rounds have no reason. Their exit codes cannot distinguish a kill from a suite's own exit.
BEGIN;

-- For this transaction only: give up on a lock after 2 s rather than queue every later reader and writer behind it.
SET LOCAL lock_timeout = '2s';

ALTER TABLE "task_acceptance_round"
  ADD COLUMN "end_reason" text CHECK ("end_reason" IN (
    'exited', 'runner_stopped', 'killed_memory', 'killed_signal', 'budget', 'tool_missing', 'start_failed')),
  ADD COLUMN "duration_ms" integer,
  ADD COLUMN "runner_id" uuid,
  ADD COLUMN "retry_at" timestamptz(3),
  ADD COLUMN "needs_action" boolean NOT NULL DEFAULT false;

CREATE INDEX "task_acceptance_round_retry_idx" ON "task_acceptance_round" ("retry_at")
  WHERE "retry_at" IS NOT NULL;
CREATE UNIQUE INDEX "task_acceptance_round_action_idx" ON "task_acceptance_round" ("task_id")
  WHERE "needs_action";

ALTER TABLE "project_open_item"
  DROP CONSTRAINT "project_open_item_kind_chk",
  ADD CONSTRAINT "project_open_item_kind_chk" CHECK ("kind" IN (
    'INTEGRATION_CONFLICT', 'INTEGRATION_CHECK_FAILED', 'INTEGRATION_ERROR', 'TASK_FAILED',
    'PROMOTION_APPROVAL', 'COORDINATOR_QUESTION', 'FUSE_PAUSED', 'START_REQUEST', 'DONE_REQUEST',
    'DELIVERY_REVIEW', 'LANDING_LEASE_EXPIRED', 'LANDING_UNOBSERVED', 'LANDED_WITHOUT_CONFIRMATION',
    'EVIDENCE_UNDECIDED', 'CHECK_UNAVAILABLE')) NOT VALID; -- validated next
ALTER TABLE "project_open_item" VALIDATE CONSTRAINT "project_open_item_kind_chk";

-- Take the session lock only after building the indexes and checking the item kinds.
ALTER TABLE "session" ADD COLUMN "check_unavailable" boolean NOT NULL DEFAULT false;

COMMIT;
