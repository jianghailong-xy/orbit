-- A checked candidate lands on a target that moved without touching anything it depends on, with no new checks
-- (docs/design/parallel-landing-queue.md §1.2, §3.9).
--
-- At the head of its line a candidate may find that its target moved after it was checked. When
-- `.orbit/landing-scopes.json`, read from the commit it was checked against, says that nothing in the move can
-- change what the checks proved, the runner carries the same change onto the new target and has the server
-- record it before it pushes. That record is a new candidate with a plan and steps of its own. The checked one
-- becomes SUPERSEDED and keeps its receipts as they were.
--
--   1. `project_landing_candidate` gains
--        * `fast_carried`             — the platform made this candidate that way; no policy agent looked at it.
--        * `fast_carry_from_base_sha` — the target commit the candidate it came from was built on. Its own
--                                       `base_sha` is the one it was carried to.
--        * `fast_carry_proof`         — what decided it: the tree the checks ran on, the scopes file that was
--                                       read, and both changes with their digests.
--      A CHECK keeps the three together, and has every carried candidate name the one it came from.
--   2. `project_landing_plan` gains
--        * `origin`                   — POLICY_GATE for a plan the reviewer wrote, FAST_CARRY_ATTESTED for the
--                                       platform's copy of one, bound to the carried tree.
--        * `scope_widened_to_all`     — the reviewer said any move of the target can change what this plan
--                                       proves, so its candidate is never carried. A reviewer can only widen.
--   3. A plan step may be FAST_CARRIED: it held for the candidate this one came from, and the platform attested
--      that it still does. This is `project_landing_plan_step_status_chk` (2307) with that one status added.
--
-- No row is written. Every new column is nullable or has a constant default, an older apiserver never reads one,
-- and every existing row satisfies the new CHECKs.

ALTER TABLE "project_landing_candidate"
  ADD COLUMN IF NOT EXISTS "fast_carried" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "fast_carry_from_base_sha" CHAR(40),
  ADD COLUMN IF NOT EXISTS "fast_carry_proof" JSONB;

ALTER TABLE "project_landing_candidate"
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_fast_carry_chk",
  ADD CONSTRAINT "project_landing_candidate_fast_carry_chk" CHECK (
    ("fast_carried"
      AND "catch_up_from_id" IS NOT NULL
      AND "fast_carry_from_base_sha" IS NOT NULL
      AND "fast_carry_proof" IS NOT NULL)
    OR (NOT "fast_carried"
      AND "fast_carry_from_base_sha" IS NULL
      AND "fast_carry_proof" IS NULL)) NOT VALID;

ALTER TABLE "project_landing_candidate" VALIDATE CONSTRAINT "project_landing_candidate_fast_carry_chk";

ALTER TABLE "project_landing_plan"
  ADD COLUMN IF NOT EXISTS "origin" TEXT NOT NULL DEFAULT 'POLICY_GATE',
  ADD COLUMN IF NOT EXISTS "scope_widened_to_all" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE "project_landing_plan"
  DROP CONSTRAINT IF EXISTS "project_landing_plan_origin_chk",
  ADD CONSTRAINT "project_landing_plan_origin_chk" CHECK (
    "origin" IN ('POLICY_GATE', 'FAST_CARRY_ATTESTED')) NOT VALID;

ALTER TABLE "project_landing_plan" VALIDATE CONSTRAINT "project_landing_plan_origin_chk";

ALTER TABLE "project_landing_plan_step"
  DROP CONSTRAINT IF EXISTS "project_landing_plan_step_status_chk",
  ADD CONSTRAINT "project_landing_plan_step_status_chk" CHECK ("status" IN (
    'PENDING', 'RUNNING', 'PASSED', 'FAILED', 'INCONCLUSIVE',
    'NEEDS_OWNER', 'REUSED', 'SKIPPED_UPSTREAM_FAIL', 'CANCELLED',
    'PREEXISTING', 'AMENDED', 'FAST_CARRIED'
  )) NOT VALID;

ALTER TABLE "project_landing_plan_step" VALIDATE CONSTRAINT "project_landing_plan_step_status_chk";
