-- 2199 — a claim, a config change or a SubAgent's spawn that hands a condition run Default says so.
--
-- A run its schedule's condition started is claimed in Default on Claude Code, whatever its level and whatever mode
-- was asked for, so that its commands reach the approval door (docs/condition-triggers-design.md §7, owner
-- 2026-12-03). Where that is not the mode asked for, the mode change records the substitution as CONDITION_RUN
-- (CLAIM_PERMISSION_MODE_SUBSTITUTION_REASONS in @orbit/shared), beside ROOT_RUNNER and SCHEDULED_RUN (migrations
-- 1807 and 1811). The check is re-declared to allow it; every row it held before still meets it. Nothing is backfilled.

ALTER TABLE "session_permission_mode_change"
  DROP CONSTRAINT IF EXISTS "session_permission_mode_change_reason_chk";

ALTER TABLE "session_permission_mode_change"
  ADD CONSTRAINT "session_permission_mode_change_reason_chk" CHECK (
    ("reason" IS NULL AND "requested_mode" IS NULL)
    OR (
      "cause" IN ('CLAIM', 'OWNER_PICK', 'ORBIT_CHANGE')
      AND "requested_mode" IS NOT NULL
      AND "reason" IN ('ROOT_RUNNER', 'SCHEDULED_RUN', 'CONDITION_RUN')
    )
  );
