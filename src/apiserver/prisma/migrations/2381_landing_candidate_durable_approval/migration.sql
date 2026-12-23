-- Durable owner `/approve` bound to canonical `candidate_patch_digest`, `approved_policy_revision`,
-- and `approved_risk_level` (docs/design/parallel-landing-queue.md §1.3, §3.2).
--
--   1. `candidate_patch_digest` — canonical SHA-256 over sorted per-file `(path, oldMode, newMode,
--      status, normalizedUnifiedPatch)` of `base..candidate`, computed by the runner on PREPARE_CANDIDATE
--      and re-verified on FAST_REBASE_AND_LAND.
--   2. Durable owner approval binding written on interactive `/approve` (and carried across strictly-
--      disjoint fast-carry and verified Smart Catch-Up descendants when invariants hold):
--        * `approved_patch_digest`       — `candidate_patch_digest` at the moment the owner approved
--        * `approved_policy_revision`    — `policy_revision` at the moment the owner approved
--        * `approved_risk_level`         — `project_landing_plan.risk_level` at approval (`LOW|MEDIUM|HIGH`)
--        * `approved_at`                 — timestamp of the interactive `/approve`
--        * `approved_by_user_id`         — FK-free UUID of the approving owner (0424-safe history ref)
--        * `approved_gate_verdict`       — `PASS` or `NEEDS_OWNER`
--        * `approved_needs_owner_reason` — `OWNER_JUDGMENT` or NULL (`PROMPT_INJECTION` is never carryable)
--
-- Every new column is nullable and every CHECK is added NOT VALID then validated so live reads and
-- writes are never blocked. No rows are written.

ALTER TABLE "project_landing_candidate"
  ADD COLUMN IF NOT EXISTS "candidate_patch_digest" CHAR(64),
  ADD COLUMN IF NOT EXISTS "approved_patch_digest" CHAR(64),
  ADD COLUMN IF NOT EXISTS "approved_policy_revision" INTEGER,
  ADD COLUMN IF NOT EXISTS "approved_risk_level" TEXT,
  ADD COLUMN IF NOT EXISTS "approved_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "approved_by_user_id" UUID,
  ADD COLUMN IF NOT EXISTS "approved_gate_verdict" TEXT,
  ADD COLUMN IF NOT EXISTS "approved_needs_owner_reason" TEXT;

ALTER TABLE "project_landing_candidate"
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_patch_digest_chk",
  ADD CONSTRAINT "project_landing_candidate_patch_digest_chk" CHECK (
    "candidate_patch_digest" IS NULL OR "candidate_patch_digest" ~ '^[0-9a-f]{64}$'
  ) NOT VALID,
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_approved_patch_digest_chk",
  ADD CONSTRAINT "project_landing_candidate_approved_patch_digest_chk" CHECK (
    "approved_patch_digest" IS NULL OR "approved_patch_digest" ~ '^[0-9a-f]{64}$'
  ) NOT VALID,
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_approved_risk_chk",
  ADD CONSTRAINT "project_landing_candidate_approved_risk_chk" CHECK (
    "approved_risk_level" IS NULL OR "approved_risk_level" IN ('LOW', 'MEDIUM', 'HIGH')
  ) NOT VALID,
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_approved_verdict_chk",
  ADD CONSTRAINT "project_landing_candidate_approved_verdict_chk" CHECK (
    "approved_gate_verdict" IS NULL OR "approved_gate_verdict" IN ('PASS', 'NEEDS_OWNER')
  ) NOT VALID,
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_approved_reason_chk",
  ADD CONSTRAINT "project_landing_candidate_approved_reason_chk" CHECK (
    "approved_needs_owner_reason" IS NULL OR "approved_needs_owner_reason" = 'OWNER_JUDGMENT'
  ) NOT VALID;

ALTER TABLE "project_landing_candidate" VALIDATE CONSTRAINT "project_landing_candidate_patch_digest_chk";
ALTER TABLE "project_landing_candidate" VALIDATE CONSTRAINT "project_landing_candidate_approved_patch_digest_chk";
ALTER TABLE "project_landing_candidate" VALIDATE CONSTRAINT "project_landing_candidate_approved_risk_chk";
ALTER TABLE "project_landing_candidate" VALIDATE CONSTRAINT "project_landing_candidate_approved_verdict_chk";
ALTER TABLE "project_landing_candidate" VALIDATE CONSTRAINT "project_landing_candidate_approved_reason_chk";
