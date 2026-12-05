-- 2217 — why a sandbox is queued, and a queue with no limit (docs/sandbox-design.md §16.9; the owner's decisions of
-- 2026-12-05, S33 and S35).
--
--   managed_sandbox_queue_cause: QUOTA (the namespace's ResourceQuota refused its volume or a Pod), SCHEDULER (the
--     scheduler reported its Pod Unschedulable, S33) or BEHIND (queued at the call, or by the gate, without a refusal
--     of its own);
--   managed_sandbox gains queue_cause, why it is queued now: null unless QUEUED;
--   managed_sandbox_event gains queue_cause: a QUEUED line's, the cause of that request's first entry. Lines written
--     before carry none, and are read as QUOTA;
--   a QUEUED row has no deadline since S35: rows already queued lose the 30-minute one 2215 gave them, so none of them
--     ends at it. TIMED_OUT stays in managed_sandbox_queue_outcome for the lines that carry it.
--
-- The file has a DO block, so Prisma runs it in one transaction. Every statement can run twice.

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "managed_sandbox_queue_cause" AS ENUM ('QUOTA', 'SCHEDULER', 'BEHIND');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AlterTable
ALTER TABLE "managed_sandbox" ADD COLUMN IF NOT EXISTS "queue_cause" "managed_sandbox_queue_cause";
ALTER TABLE "managed_sandbox_event" ADD COLUMN IF NOT EXISTS "queue_cause" "managed_sandbox_queue_cause";

-- S35: a queued request waits until room frees or it is cancelled.
UPDATE "managed_sandbox" SET "state_deadline_at" = NULL WHERE "state" = 'QUEUED' AND "state_deadline_at" IS NOT NULL;
