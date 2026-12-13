-- Tell the coordinator when a landing candidate is declined, and let it handle NEEDS_OWNER first.
--
--   1. Widens `project_coordinator_wake_event_chk` (last restated by 2235) by
--      'LANDING_CANDIDATE_DECLINED': the account owner declined an AWAITING_OWNER landing candidate.
--      The whole list is restated, as every migration of this constraint does: a restatement that
--      leaves a spelling out revokes it.
--   2. Adds three nullable columns to `project_landing_candidate`:
--        * `needs_owner_reason`  — the reason kind the Policy Gate recorded with a NEEDS_OWNER verdict:
--          PROMPT_INJECTION (untrusted content tried to steer the gate; the owner decides, never the
--          coordinator) or OWNER_JUDGMENT (a decision the coordinator may work on first). NULL for
--          every other verdict, and for a NEEDS_OWNER that named no kind (treated as the owner's).
--        * `owner_review_holder` — who holds an AWAITING_OWNER candidate now: COORDINATOR (it works
--          on it first; the owner is asked only through its question) or OWNER. NULL is OWNER, which
--          is what every candidate written before this migration was.
--        * `owner_review_escalate_at` — when a COORDINATOR-held candidate surfaces to the owner if the
--          coordinator has not asked them by then (the project's exceptionEscalationSeconds).
--
-- Additive only: no row is written, older apiservers never read the new columns, and every existing
-- row satisfies the new CHECKs (all three columns NULL).

ALTER TABLE "project_coordinator_wake"
  DROP CONSTRAINT IF EXISTS "project_coordinator_wake_event_chk",
  ADD CONSTRAINT "project_coordinator_wake_event_chk" CHECK ("event" IN (
    'ATTEMPT_ENDED_UNSETTLED',
    'ATTEMPT_BUDGET_SPENT',
    'PROJECT_TASKS_SETTLED',
    'PROJECT_ACCEPTANCE_LANDED',
    'CRITERION_READY',
    'CRITERION_UNLANDED',
    'PROJECT_BLOCKER_RAISED',
    'TASK_RUN_STOPPED',
    'PROJECT_MERGED_INTO_UPSTREAM',
    'LANDING_WORK_READY',
    'LANDING_CANDIDATE_DECLINED',
    'COMPLETION_EVIDENCE_REVISED',
    'COMPLETION_ACK_STALE',
    'CRITERIA_DECISION_PENDING',
    'TASK_DISPATCH_REFUSED',
    'DEPENDENT_READY',
    'PROJECT_SETTLED_UNMERGED',
    'EXECUTABLE_RESULT_RECORDED',
    'VERIFICATION_VERDICT_RECORDED',
    'EVIDENCE_JUDGMENT_REQUESTED',
    'EVIDENCE_JUDGMENT_DECIDED',
    'EVIDENCE_JUDGMENT_REQUEST_SUPERSEDED',
    'HUMAN_SIGNOFF_REQUESTED',
    'HUMAN_SIGNOFF_DECIDED',
    'HUMAN_SIGNOFF_REQUEST_SUPERSEDED',
    'FAILURE_CONTINUATION_ACTIONABLE'
  ));

ALTER TABLE "project_landing_candidate"
  ADD COLUMN IF NOT EXISTS "needs_owner_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "owner_review_holder" TEXT,
  ADD COLUMN IF NOT EXISTS "owner_review_escalate_at" TIMESTAMPTZ(3);

ALTER TABLE "project_landing_candidate"
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_needs_owner_reason_chk",
  ADD CONSTRAINT "project_landing_candidate_needs_owner_reason_chk" CHECK (
    "needs_owner_reason" IS NULL OR "needs_owner_reason" IN ('PROMPT_INJECTION', 'OWNER_JUDGMENT')),
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_owner_review_holder_chk",
  ADD CONSTRAINT "project_landing_candidate_owner_review_holder_chk" CHECK (
    "owner_review_holder" IS NULL OR "owner_review_holder" IN ('COORDINATOR', 'OWNER'));
