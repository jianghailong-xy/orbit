-- Record whose approval a queued landing candidate is waiting on the serial line with.
--
-- `owner_approval_queued_at` (2307) says that a candidate waits for its J1 serial line, not why it may land.
-- A Policy Gate PASS that needs no owner press is queued there too, so the drain has to tell the two apart:
-- only the owner's own press may land as an owner approval.
--
-- Adds one nullable column to `project_landing_candidate`, written and cleared with `owner_approval_queued_at`:
--   * OWNER                    — the owner approved it (Merge, or an answer bound to it).
--   * AUTOMATIC                — a PASS under an AUTOMATIC landing policy.
--   * INHERITED_OWNER_APPROVAL — a PASS on a Smart Catch-Up child that inherits its chain's owner approval.
-- NULL on a queued candidate is an unknown origin (an apiserver older than this one queued it during a
-- rolling deploy). It is never read as the owner's press: the candidate goes back to the owner instead.
--
-- Until now only an owner press queued a candidate, so the ones queued already are the owner's. The update
-- touches those rows alone, and none is settled (the terminal guard reads OLD.state).

ALTER TABLE "project_landing_candidate"
  ADD COLUMN IF NOT EXISTS "approval_queued_by" TEXT;

ALTER TABLE "project_landing_candidate"
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_approval_queued_by_chk",
  ADD CONSTRAINT "project_landing_candidate_approval_queued_by_chk" CHECK (
    "approval_queued_by" IS NULL OR "approval_queued_by" IN ('OWNER', 'AUTOMATIC', 'INHERITED_OWNER_APPROVAL'));

UPDATE "project_landing_candidate"
   SET "approval_queued_by" = 'OWNER'
 WHERE "state" = 'AWAITING_OWNER'
   AND "owner_approval_queued_at" IS NOT NULL
   AND "approval_queued_by" IS NULL;
