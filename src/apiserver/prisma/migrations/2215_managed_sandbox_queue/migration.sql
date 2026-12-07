-- 2215 — the no-room queue (docs/sandbox-design.md §16; the owner's decision of 2026-12-04, S29).
--
-- A create or a wake the namespace's ResourceQuota has no room for is queued, not ended at once:
--   managed_sandbox_state gains QUEUED;
--   managed_sandbox gains requested_at (the queue's order: the create call's time, or the latest wake call's; existing
--     rows get created_at), queued_from (the state to go back to), queued_at, queued_ms (time this request has already
--     spent queued) and queue_empty_refused_at (§16.4's cannot-fit rule), with an index for the order;
--   managed_sandbox_event_kind gains QUEUED and QUEUE_ENDED, and a QUEUE_ENDED line carries queue_outcome and waited_ms;
--   managed_sandbox_queue holds, per deployment, when the next pass is due and who is making one.
--
-- The file has a DO block, so Prisma runs it in one transaction. A new enum value may be added there but not used,
-- and none is used here: the index is over every state. Every statement can run twice.

-- AlterEnum
ALTER TYPE "managed_sandbox_state" ADD VALUE IF NOT EXISTS 'QUEUED';
ALTER TYPE "managed_sandbox_event_kind" ADD VALUE IF NOT EXISTS 'QUEUED';
ALTER TYPE "managed_sandbox_event_kind" ADD VALUE IF NOT EXISTS 'QUEUE_ENDED';

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "managed_sandbox_queue_outcome" AS ENUM ('STARTED', 'TIMED_OUT', 'CANCELLED', 'CANNOT_FIT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AlterTable
ALTER TABLE "managed_sandbox"
  ADD COLUMN IF NOT EXISTS "requested_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "queued_from" "managed_sandbox_state",
  ADD COLUMN IF NOT EXISTS "queued_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "queued_ms" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "queue_empty_refused_at" TIMESTAMPTZ(3);
UPDATE "managed_sandbox" SET "requested_at" = "created_at" WHERE "requested_at" IS NULL;
ALTER TABLE "managed_sandbox"
  ALTER COLUMN "requested_at" SET DEFAULT CURRENT_TIMESTAMP,
  ALTER COLUMN "requested_at" SET NOT NULL;

ALTER TABLE "managed_sandbox_event"
  ADD COLUMN IF NOT EXISTS "queue_outcome" "managed_sandbox_queue_outcome",
  ADD COLUMN IF NOT EXISTS "waited_ms" INTEGER;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "managed_sandbox_queue_order_idx" ON "managed_sandbox"("deployment_id", "state", "requested_at");

-- CreateTable
CREATE TABLE IF NOT EXISTS "managed_sandbox_queue" (
    "deployment_id" TEXT NOT NULL,
    "retry_at" TIMESTAMPTZ(3) NOT NULL,
    "pass_lease_until" TIMESTAMPTZ(3),
    "pass_by" TEXT,

    CONSTRAINT "managed_sandbox_queue_pkey" PRIMARY KEY ("deployment_id")
);
