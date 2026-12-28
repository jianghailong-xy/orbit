-- Landing candidates wait for their serial line in a state of their own, in a first-come queue
-- (docs/design/parallel-landing-queue.md §3).
--
-- One candidate at a time may be LANDING on a repository and branch (J1). One that was ready while another
-- held the line waited as AWAITING_OWNER with `owner_approval_queued_at` (2307) and `approval_queued_by`
-- (2354) set, a state that says the opposite: that the owner has something to decide.
--
--   1. `project_landing_candidate` gains the state QUEUED_TO_LAND, and
--        * `queued_to_land_at`        — its place in the line: when this work was first ready to land. Written
--                                       once, and carried to the Smart Catch-Up child of a candidate whose
--                                       target moved, so re-verified work goes back ahead of later arrivals.
--        * `queued_by`                — what lets it land without asking again: OWNER, AUTOMATIC or
--                                       INHERITED_OWNER_APPROVAL (2354's three). A queued row always has both.
--        * `non_clean_catch_up_count` — catch-up cycles in a row that went wrong, which end a candidate whose
--                                       target keeps moving. Green cycles do not count.
--   2. The single-active-candidate index (2274) and the upstream_ref lock (2235) count a queued candidate as
--      active. The function is 2235's body with that one state added.
--   3. A partial index orders each line's queue.
--   4. `project_integration_job` gains `claimed_work_dir`: the checkout the current claim runs in, written by every
--      claim. A PREPARE_CANDIDATE or LAND_CANDIDATE may run on a machine other than its source session's.
--   5. Candidates already waiting move into the queue, in the order they queued. A row of unknown origin
--      (`approval_queued_by` NULL) stays with the owner: 2354 never reads that as the owner's press.
--
-- The J1 index stays WHERE state = 'LANDING'. `owner_approval_queued_at` and `approval_queued_by` are not read
-- or written any more; they stay until no older apiserver selects them. During a rolling deploy an older
-- apiserver may still queue a candidate the old way. It then waits with the owner, who can merge it.
--
-- Every new column is nullable or has a constant default, and every existing row satisfies the new CHECKs.

ALTER TABLE "project_landing_candidate"
  ADD COLUMN IF NOT EXISTS "queued_to_land_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "queued_by" TEXT,
  ADD COLUMN IF NOT EXISTS "non_clean_catch_up_count" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "project_landing_candidate"
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_state_chk",
  ADD CONSTRAINT "project_landing_candidate_state_chk" CHECK ("state" IN (
    'PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING', 'AWAITING_OWNER',
    'QUEUED_TO_LAND', 'LANDING', 'PULL_REQUEST',
    'LANDED', 'CONFLICT', 'FAILED', 'DECLINED', 'CANCELLED', 'SUPERSEDED'
  )) NOT VALID,
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_queued_by_chk",
  ADD CONSTRAINT "project_landing_candidate_queued_by_chk" CHECK (
    "queued_by" IS NULL OR "queued_by" IN ('OWNER', 'AUTOMATIC', 'INHERITED_OWNER_APPROVAL')) NOT VALID,
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_queue_ticket_chk",
  ADD CONSTRAINT "project_landing_candidate_queue_ticket_chk" CHECK (
    "state" <> 'QUEUED_TO_LAND' OR ("queued_to_land_at" IS NOT NULL AND "queued_by" IS NOT NULL)) NOT VALID,
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_non_clean_catchup_chk",
  ADD CONSTRAINT "project_landing_candidate_non_clean_catchup_chk" CHECK ("non_clean_catch_up_count" >= 0) NOT VALID;

ALTER TABLE "project_landing_candidate" VALIDATE CONSTRAINT "project_landing_candidate_state_chk";
ALTER TABLE "project_landing_candidate" VALIDATE CONSTRAINT "project_landing_candidate_queued_by_chk";
ALTER TABLE "project_landing_candidate" VALIDATE CONSTRAINT "project_landing_candidate_queue_ticket_chk";
ALTER TABLE "project_landing_candidate" VALIDATE CONSTRAINT "project_landing_candidate_non_clean_catchup_chk";

-- The replacement exists before the old index goes, so the invariant holds throughout.
CREATE UNIQUE INDEX "project_landing_candidate_active_serial_key_v2"
  ON "project_landing_candidate" ("project_id", "serial_key")
  WHERE "state" IN (
    'PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING', 'AWAITING_OWNER',
    'QUEUED_TO_LAND', 'LANDING', 'PULL_REQUEST'
  );
DROP INDEX IF EXISTS "project_landing_candidate_active_serial_key";
ALTER INDEX "project_landing_candidate_active_serial_key_v2"
  RENAME TO "project_landing_candidate_active_serial_key";

CREATE INDEX IF NOT EXISTS "project_landing_candidate_queue_fifo_idx"
  ON "project_landing_candidate" ("serial_key", "queued_to_land_at", "id")
  WHERE "state" = 'QUEUED_TO_LAND';

CREATE OR REPLACE FUNCTION "project_codebase_integration_lock"() RETURNS trigger AS $$
BEGIN
  -- Active-candidate upstream_ref protection: upstream_ref cannot move while any non-terminal
  -- ProjectLandingCandidate targets this codebase (even before integration_started_at is stamped).
  IF NEW."upstream_ref" IS DISTINCT FROM OLD."upstream_ref"
     AND EXISTS (
       SELECT 1 FROM "project_landing_candidate" c
        WHERE c."codebase_id" = OLD."id"
          AND c."state" IN (
            'PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING',
            'AWAITING_OWNER', 'QUEUED_TO_LAND', 'LANDING', 'PULL_REQUEST'
          )
     ) THEN
    RAISE EXCEPTION 'INTEGRATION_LINE_LOCKED: project % has an active landing candidate targeting %; upstream_ref cannot change while candidates are active',
      OLD."project_id", OLD."upstream_ref";
  END IF;

  IF OLD."integration_started_at" IS NULL THEN RETURN NEW; END IF;

  -- Phase 2 relaxation (agent-first-landing.md §5.2): `integration_ref` is no longer locked after
  -- `integration_started_at`. Keep repository identity (`canonical_repo_url`, non-null
  -- `root_commit_sha`), authority (`ref_authority`, `remote_name`, `authority_runner_id`), and
  -- `integration_started_at` non-clearing.
  IF NEW."integration_started_at" IS NULL
     OR NEW."canonical_repo_url" IS DISTINCT FROM OLD."canonical_repo_url"
     OR (OLD."root_commit_sha" IS NOT NULL AND NEW."root_commit_sha" IS DISTINCT FROM OLD."root_commit_sha")
     OR NEW."ref_authority" IS DISTINCT FROM OLD."ref_authority"
     OR NEW."remote_name" IS DISTINCT FROM OLD."remote_name"
     OR NEW."authority_runner_id" IS DISTINCT FROM OLD."authority_runner_id" THEN
    RAISE EXCEPTION 'INTEGRATION_LINE_LOCKED: project % started integrating at %; its repository binding can no longer change',
      OLD."project_id", OLD."integration_started_at";
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

ALTER TABLE "project_integration_job"
  ADD COLUMN IF NOT EXISTS "claimed_work_dir" TEXT;

UPDATE "project_landing_candidate"
   SET "state" = 'QUEUED_TO_LAND',
       "queued_to_land_at" = "owner_approval_queued_at",
       "queued_by" = "approval_queued_by"
 WHERE "state" = 'AWAITING_OWNER'
   AND "owner_approval_queued_at" IS NOT NULL
   AND "approval_queued_by" IS NOT NULL;
