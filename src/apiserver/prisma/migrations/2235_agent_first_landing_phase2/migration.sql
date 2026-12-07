-- 2235 — Agent-First Landing Phase 2 schema (docs/design/agent-first-landing.md §5.1–5.2, D4, §12 Phase 2).
--
-- WHAT IT CHANGES
-- ===============
--   1. Relaxes 0270's `project_codebase_integration_lock()` so `integration_ref` is no longer locked after
--      `integration_started_at`, enabling fluid integration topology between `refs/heads/project/<slug>` and
--      direct `main` landing, while preserving repository identity (`canonical_repo_url`, non-null
--      `root_commit_sha`), authority (`ref_authority`, `remote_name`, `authority_runner_id`), non-clearing
--      of `integration_started_at`, and active-candidate `upstream_ref` protection.
--   2. Adds `wait_for_upstream BOOLEAN NOT NULL DEFAULT false` on `task_dependency` so individual edges
--      can opt into holding dispatch until the prerequisite has a merge receipt on `upstream_ref` (`main`)
--      rather than releasing on `integration_ref` (`refs/heads/project/<slug>`).
--   3. Widens `project_integration_job_kind_chk` (2230) to admit `'STAGE_TASK'`.
--   4. Widens `project_coordinator_wake_event_chk` (2083) to admit `'LANDING_WORK_READY'`.
--
-- LOCKS & COMPATIBILITY
-- =====================
-- Every statement is idempotent and additive/widening: adding a NOT NULL BOOLEAN column with a constant
-- default is metadata-only in PostgreSQL 11+, replacing the trigger function takes no table rewrite, and
-- older apiservers keep running cleanly alongside the widened CHECK constraints.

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
            'AWAITING_OWNER', 'LANDING', 'PULL_REQUEST'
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

ALTER TABLE "task_dependency"
  ADD COLUMN IF NOT EXISTS "wait_for_upstream" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "project_integration_job"
  DROP CONSTRAINT IF EXISTS "project_integration_job_kind_chk",
  ADD CONSTRAINT "project_integration_job_kind_chk" CHECK ("kind" IN (
    'LAND_TASK', 'STAGE_TASK', 'CHECK_PROMOTION', 'LAND_PROMOTION', 'OBSERVE_LANDING',
    'PREPARE_CANDIDATE', 'LANDING_STEP_SHELL', 'LAND_CANDIDATE'
  ));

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
