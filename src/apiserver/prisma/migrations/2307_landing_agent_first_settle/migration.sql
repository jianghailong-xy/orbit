-- Agents settle their own check failures before a landing reaches the owner
-- (docs/landing-agent-first-design.md §8.1).
--
--   1. Restates `project_landing_plan_step_status_chk` (from 2230) with two statuses added and every
--      other spelling kept:
--        * PREEXISTING — a failing SHELL step that failed the same way in the baseline view (base
--          content, candidate HEAD). It does not count against the candidate.
--        * AMENDED     — a step the reviewer replaced with `policy_gate_amend_plan`. Kept as history and
--          never counted.
--   2. `project_landing_plan_step` gains the baseline comparison of a failing step
--      (`baseline_outcome` with its CHECK, `baseline_exit_code`, `baseline_summary` ≤ 2 KB,
--      `failure_fingerprint`), the plan revision the step belongs to (`plan_revision`, default 1) and
--      the step that replaced it (`amended_by_step_id`).
--   3. `project_landing_plan` gains `revision` (default 1) and `amendments` (default '[]').
--   4. `project_landing_candidate` gains `plan_amend_count` (default 0), `owner_brief` (≤ 600), who
--      cleared a flagged injection and when (`injection_cleared_at`, `injection_cleared_by_user_id`),
--      and `owner_approval_queued_at` (an approval waiting for the J1 serial line).
--
-- `failure_code` has no CHECK, so VERIFICATION_INCOMPLETE is added in code only.
--
-- Additive only: no row is written, older apiservers never read the new columns, and every existing
-- row satisfies the new CHECKs (the new nullable columns are NULL, the defaulted ones take their
-- default, and the restated status list keeps every earlier spelling).

ALTER TABLE "project_landing_plan_step"
  DROP CONSTRAINT IF EXISTS "project_landing_plan_step_status_chk",
  ADD CONSTRAINT "project_landing_plan_step_status_chk" CHECK ("status" IN (
    'PENDING', 'RUNNING', 'PASSED', 'FAILED', 'INCONCLUSIVE',
    'NEEDS_OWNER', 'REUSED', 'SKIPPED_UPSTREAM_FAIL', 'CANCELLED',
    'PREEXISTING', 'AMENDED'
  ));

ALTER TABLE "project_landing_plan_step"
  ADD COLUMN IF NOT EXISTS "baseline_outcome" TEXT,
  ADD COLUMN IF NOT EXISTS "baseline_exit_code" INTEGER,
  ADD COLUMN IF NOT EXISTS "baseline_summary" TEXT,
  ADD COLUMN IF NOT EXISTS "failure_fingerprint" JSONB,
  ADD COLUMN IF NOT EXISTS "plan_revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "amended_by_step_id" UUID;

ALTER TABLE "project_landing_plan_step"
  DROP CONSTRAINT IF EXISTS "project_landing_plan_step_baseline_outcome_chk",
  ADD CONSTRAINT "project_landing_plan_step_baseline_outcome_chk" CHECK (
    "baseline_outcome" IS NULL OR "baseline_outcome" IN ('SAME', 'BASE_PASSED', 'DIFFERENT', 'NOT_COMPARABLE')),
  DROP CONSTRAINT IF EXISTS "project_landing_plan_step_baseline_summary_len_chk",
  ADD CONSTRAINT "project_landing_plan_step_baseline_summary_len_chk" CHECK (
    "baseline_summary" IS NULL OR octet_length("baseline_summary") <= 2048),
  DROP CONSTRAINT IF EXISTS "project_landing_plan_step_plan_revision_chk",
  ADD CONSTRAINT "project_landing_plan_step_plan_revision_chk" CHECK ("plan_revision" >= 1);

ALTER TABLE "project_landing_plan"
  ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "amendments" JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE "project_landing_plan"
  DROP CONSTRAINT IF EXISTS "project_landing_plan_revision_chk",
  ADD CONSTRAINT "project_landing_plan_revision_chk" CHECK ("revision" >= 1);

ALTER TABLE "project_landing_candidate"
  ADD COLUMN IF NOT EXISTS "plan_amend_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "owner_brief" TEXT,
  ADD COLUMN IF NOT EXISTS "injection_cleared_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "injection_cleared_by_user_id" UUID,
  ADD COLUMN IF NOT EXISTS "owner_approval_queued_at" TIMESTAMPTZ(3);

ALTER TABLE "project_landing_candidate"
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_plan_amend_count_chk",
  ADD CONSTRAINT "project_landing_candidate_plan_amend_count_chk" CHECK ("plan_amend_count" >= 0),
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_owner_brief_len_chk",
  ADD CONSTRAINT "project_landing_candidate_owner_brief_len_chk" CHECK (
    "owner_brief" IS NULL OR char_length("owner_brief") <= 600);
