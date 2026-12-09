-- 2230 — Agent-First Landing Phase 1 schema (docs/design/agent-first-landing.md §10.1–10.2, §12 Phase 1).
--
-- WHAT IT ADDS
-- ============
--   1. Widens `session_opened_by_check` (1680) NOT VALID for 'POLICY_GATE' and 'LANDING_VERIFIER', and widens
--      `session_source_kind_chk`, `session_source_kind_selector_chk`, and `session_source_snapshot_chk` (0615)
--      NOT VALID for 'CANDIDATE_COMMIT' (2231 validates all four outside ACCESS EXCLUSIVE).
--   2. Creates `project_landing_policy`, `project_landing_candidate`, `project_landing_plan`, and
--      `project_landing_plan_step` with FK-free UUID history references (`landing_id`, `catch_up_from_id`,
--      `policy_session_id`, `pull_request_id`, `integration_job_id`, `verifier_session_id`, `reused_step_id`)
--      per 0423/0424 so Trash purge and task deletion never collide with terminal guards.
--   3. Installs J1 partial unique index `project_landing_candidate_landing_serial_key` on
--      `project_landing_candidate (serial_key) WHERE state = 'LANDING'` and J4 terminal-immutability trigger
--      `project_landing_candidate_terminal_guard`.
--   4. Widens `project_landing_subject_check` and `project_landing_subject_shape_check` (0436) for 'CANDIDATE',
--      `project_integration_job_kind_chk` (0453) for 'PREPARE_CANDIDATE', 'LANDING_STEP_SHELL', 'LAND_CANDIDATE',
--      and `owner_request_kind_chk` / `owner_request_payload_chk` (1911) for 'LANDING_POLICY_CHANGE' with
--      `owner_request_landing_policy_change_chk` and partial unique pending index per `project_id`.
--
-- LOCKS & COMPATIBILITY
-- =====================
-- `session` constraints are swapped first inside a 2 s `lock_timeout` retry loop (up to 45 tries, matching 1680)
-- as catalog-only NOT VALID constraints; 2231 validates them outside ACCESS EXCLUSIVE. Every statement is
-- idempotent (safe to run twice). Only additive / widened checks: an older apiserver keeps running cleanly.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "session" IN ACCESS EXCLUSIVE MODE;

      ALTER TABLE "session" DROP CONSTRAINT IF EXISTS "session_opened_by_check";
      ALTER TABLE "session" ADD CONSTRAINT "session_opened_by_check"
        CHECK ("opened_by" IN (
          'PERSON',
          'COORDINATOR',
          'COORDINATOR_JUDGMENT',
          'TASK_LIST_CONSOLE',
          'WIKI_CHAT',
          'DRIVE_CHAT',
          'FEISHU',
          'SERVICE_TOKEN',
          'MENTION_REPLY',
          'ORBIT',
          'SCHEDULE',
          'POLICY_GATE',
          'LANDING_VERIFIER'
        )) NOT VALID;

      ALTER TABLE "session" DROP CONSTRAINT IF EXISTS "session_source_kind_chk";
      ALTER TABLE "session" ADD CONSTRAINT "session_source_kind_chk"
        CHECK ("source_kind" IS NULL OR "source_kind" IN (
          'VERIFICATION_SUBJECT', 'PINNED_REVISION', 'TASK_KNOWN_GOOD',
          'DEPENDENCY_CLOSURE', 'PROJECT_UPSTREAM', 'CHAT_UPSTREAM',
          'SESSION_FORK', 'CANDIDATE_COMMIT'
        )) NOT VALID;

      ALTER TABLE "session" DROP CONSTRAINT IF EXISTS "session_source_kind_selector_chk";
      ALTER TABLE "session" ADD CONSTRAINT "session_source_kind_selector_chk"
        CHECK ("source_kind" IS NULL
           OR ("source_kind" IN ('VERIFICATION_SUBJECT', 'TASK_KNOWN_GOOD', 'SESSION_FORK') AND "source_revision_sha" IS NOT NULL)
           OR ("source_kind" IN ('DEPENDENCY_CLOSURE', 'PROJECT_UPSTREAM', 'CHAT_UPSTREAM') AND "source_ref" IS NOT NULL)
           OR ("source_kind" = 'CANDIDATE_COMMIT' AND "source_ref" IS NOT NULL AND "source_revision_sha" IS NOT NULL)
           OR "source_kind" = 'PINNED_REVISION') NOT VALID;

      ALTER TABLE "session" DROP CONSTRAINT IF EXISTS "session_source_snapshot_chk";
      ALTER TABLE "session" ADD CONSTRAINT "session_source_snapshot_chk"
        CHECK (CASE WHEN "source_state" = 'UNBOUND' THEN
                 "source_kind" IS NULL AND "source_codebase_id" IS NULL
                 AND "source_repo_url" IS NULL AND "source_root_commit_sha" IS NULL
                 AND "source_ref" IS NULL AND "source_revision_sha" IS NULL
                 AND "source_config_revision" IS NULL AND "source_ref_authority" IS NULL
                 AND "source_required_contains" = '{}'::CHAR(40)[]
                 AND "source_base_sha" IS NULL AND "source_resolved_at" IS NULL
                 AND "source_resolved_by_runner_id" IS NULL
                 AND "source_refusal_code" IS NULL AND "source_refusal_detail" IS NULL
               WHEN "source_kind" = 'CHAT_UPSTREAM' THEN
                 "source_codebase_id" IS NULL AND "source_config_revision" IS NULL
                 AND "source_repo_url" IS NOT NULL AND "source_ref_authority" IS NOT NULL
                 AND "source_ref" IS NOT NULL AND "source_revision_sha" IS NULL
                 AND "source_required_contains" = '{}'::CHAR(40)[]
               WHEN "source_kind" = 'SESSION_FORK' THEN
                 "source_codebase_id" IS NULL AND "source_config_revision" IS NULL
                 AND "source_repo_url" IS NULL AND "source_root_commit_sha" IS NULL
                 AND "source_ref_authority" = 'RUNNER_LOCAL'
                 AND "source_ref" IS NULL AND "source_revision_sha" IS NOT NULL
                 AND "source_required_contains" = '{}'::CHAR(40)[]
               WHEN "source_kind" = 'CANDIDATE_COMMIT' THEN
                 "source_codebase_id" IS NOT NULL AND "source_config_revision" IS NOT NULL
                 AND "source_repo_url" IS NOT NULL AND "source_ref_authority" IS NOT NULL
                 AND "source_ref" IS NOT NULL AND "source_revision_sha" IS NOT NULL
                 AND "source_required_contains" = '{}'::CHAR(40)[]
               ELSE
                 "source_kind" IS NOT NULL AND "source_codebase_id" IS NOT NULL
                 AND "source_repo_url" IS NOT NULL AND "source_config_revision" IS NOT NULL
                 AND "source_ref_authority" IS NOT NULL
                 AND (("source_ref" IS NULL) <> ("source_revision_sha" IS NULL))
               END) NOT VALID;

      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE EXCEPTION '2230: "session" was not free in 45 tries of 2 s each. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2230_agent_first_landing_phase1) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS "project_landing_policy" (
  "id"                   UUID           NOT NULL,
  "project_id"           UUID           NOT NULL,
  "owner_id"             UUID           NOT NULL,
  "pending_upstream_ref" TEXT,
  "authority"            TEXT           NOT NULL DEFAULT 'ASK_OWNER',
  "policy_text"          TEXT           NOT NULL,
  "hard_guardrails"      JSONB          NOT NULL DEFAULT '[]'::jsonb,
  "policy_revision"      INTEGER        NOT NULL DEFAULT 1,
  "confirmed_at"         TIMESTAMPTZ(3),
  "confirmed_by_user_id" UUID,
  "updated_at"           TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_landing_policy_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_landing_policy_project_key" UNIQUE ("project_id"),
  CONSTRAINT "project_landing_policy_project_fk"
    FOREIGN KEY ("project_id", "owner_id") REFERENCES "project"("id", "owner_id") ON DELETE CASCADE,
  CONSTRAINT "project_landing_policy_authority_chk"
    CHECK ("authority" IN ('AUTOMATIC', 'ASK_OWNER')),
  CONSTRAINT "project_landing_policy_revision_chk"
    CHECK ("policy_revision" >= 1),
  CONSTRAINT "project_landing_policy_confirmed_pair_chk"
    CHECK (("confirmed_at" IS NULL) = ("confirmed_by_user_id" IS NULL))
);

CREATE TABLE IF NOT EXISTS "project_landing_candidate" (
  "id"                   UUID           NOT NULL,
  "project_id"           UUID           NOT NULL,
  "owner_id"             UUID           NOT NULL,
  "codebase_id"          UUID           NOT NULL,
  "landing_id"           UUID           NOT NULL,
  "serial_key"           TEXT           NOT NULL,
  "policy_revision"      INTEGER        NOT NULL,
  "upstream_ref"         TEXT           NOT NULL,
  "source_task_ids"      UUID[]         NOT NULL DEFAULT '{}'::uuid[],
  "source_commits"       JSONB          NOT NULL DEFAULT '[]'::jsonb,
  "base_sha"             CHAR(40),
  "candidate_commit_sha" CHAR(40),
  "candidate_tree_sha"   CHAR(40),
  "candidate_ref"        TEXT,
  "state"                TEXT           NOT NULL,
  "failure_code"         TEXT,
  "catch_up_from_id"     UUID,
  "catch_up_attempt"     INTEGER        NOT NULL DEFAULT 0,
  "policy_session_id"    UUID,
  "policy_retry_count"   INTEGER        NOT NULL DEFAULT 0,
  "gate_verdict"         TEXT,
  "gate_summary"         TEXT,
  "pull_request_id"      UUID,
  "landed_sha"           CHAR(40),
  "created_at"           TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "settled_at"           TIMESTAMPTZ(3),
  CONSTRAINT "project_landing_candidate_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_landing_candidate_project_fk"
    FOREIGN KEY ("project_id", "owner_id") REFERENCES "project"("id", "owner_id") ON DELETE CASCADE,
  CONSTRAINT "project_landing_candidate_codebase_fk"
    FOREIGN KEY ("codebase_id") REFERENCES "project_codebase"("id") ON DELETE CASCADE,
  CONSTRAINT "project_landing_candidate_state_chk"
    CHECK ("state" IN (
      'PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING', 'AWAITING_OWNER',
      'LANDING', 'PULL_REQUEST',
      'LANDED', 'CONFLICT', 'FAILED', 'DECLINED', 'CANCELLED', 'SUPERSEDED'
    )),
  CONSTRAINT "project_landing_candidate_verdict_chk"
    CHECK ("gate_verdict" IS NULL OR "gate_verdict" IN ('PASS', 'FAIL', 'NEEDS_OWNER')),
  CONSTRAINT "project_landing_candidate_policy_revision_chk"
    CHECK ("policy_revision" >= 1),
  CONSTRAINT "project_landing_candidate_catch_up_chk"
    CHECK ("catch_up_attempt" >= 0),
  CONSTRAINT "project_landing_candidate_policy_retry_chk"
    CHECK ("policy_retry_count" >= 0)
);

CREATE INDEX IF NOT EXISTS "project_landing_candidate_project_idx"
  ON "project_landing_candidate" ("project_id", "created_at");

CREATE UNIQUE INDEX IF NOT EXISTS "project_landing_candidate_landing_serial_key"
  ON "project_landing_candidate" ("serial_key")
  WHERE "state" = 'LANDING';

CREATE INDEX IF NOT EXISTS "project_landing_candidate_policy_session_idx"
  ON "project_landing_candidate" ("policy_session_id")
  WHERE "policy_session_id" IS NOT NULL;

-- J4: a settled landing candidate is immutable audit history; retries and Smart Catch-Up create a new candidate.
CREATE OR REPLACE FUNCTION "project_landing_candidate_terminal_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."state" IN ('LANDED', 'CONFLICT', 'FAILED', 'DECLINED', 'CANCELLED', 'SUPERSEDED') THEN
    RAISE EXCEPTION 'PROJECT_LANDING_CANDIDATE_TERMINAL'
      USING ERRCODE = 'P0001',
            DETAIL = 'a settled landing candidate is final; a retry or catch-up is a new candidate';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "project_landing_candidate_terminal_guard" ON "project_landing_candidate";
CREATE TRIGGER "project_landing_candidate_terminal_guard"
  BEFORE UPDATE ON "project_landing_candidate"
  FOR EACH ROW EXECUTE FUNCTION "project_landing_candidate_terminal_guard"();

CREATE TABLE IF NOT EXISTS "project_landing_plan" (
  "id"                   UUID           NOT NULL,
  "candidate_id"         UUID           NOT NULL,
  "owner_id"             UUID           NOT NULL,
  "candidate_commit_sha" CHAR(40)       NOT NULL,
  "candidate_tree_sha"   CHAR(40)       NOT NULL,
  "risk_level"           TEXT           NOT NULL,
  "rationale"            TEXT           NOT NULL,
  "static_diff_findings" JSONB          NOT NULL DEFAULT '[]'::jsonb,
  "wiki_sources_used"    JSONB          NOT NULL DEFAULT '[]'::jsonb,
  "explicitly_skipped"   JSONB          NOT NULL DEFAULT '[]'::jsonb,
  "requires_owner_note"  TEXT,
  "created_at"           TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_landing_plan_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_landing_plan_candidate_key" UNIQUE ("candidate_id"),
  CONSTRAINT "project_landing_plan_candidate_fk"
    FOREIGN KEY ("candidate_id") REFERENCES "project_landing_candidate"("id") ON DELETE CASCADE,
  CONSTRAINT "project_landing_plan_risk_level_chk"
    CHECK ("risk_level" IN ('LOW', 'MEDIUM', 'HIGH'))
);

CREATE TABLE IF NOT EXISTS "project_landing_plan_step" (
  "id"                        UUID           NOT NULL,
  "plan_id"                   UUID           NOT NULL,
  "candidate_id"              UUID           NOT NULL,
  "owner_id"                  UUID           NOT NULL,
  "stage_index"               INTEGER        NOT NULL DEFAULT 0,
  "kind"                      TEXT           NOT NULL,
  "name"                      TEXT           NOT NULL,
  "why"                       TEXT           NOT NULL,
  "spec"                      JSONB          NOT NULL,
  "from_hard_guardrail"       BOOLEAN        NOT NULL DEFAULT FALSE,
  "status"                    TEXT           NOT NULL DEFAULT 'PENDING',
  "integration_job_id"        UUID,
  "verifier_session_id"       UUID,
  "verifier_retry_count"      INTEGER        NOT NULL DEFAULT 0,
  "reused_step_id"            UUID,
  "original_receipt_base_sha" CHAR(40),
  "exit_code"                 INTEGER,
  "summary"                   TEXT,
  "evidence_file_ids"         JSONB          NOT NULL DEFAULT '[]'::jsonb,
  "output_moved_at"           TIMESTAMPTZ(3),
  "started_at"                TIMESTAMPTZ(3),
  "finished_at"               TIMESTAMPTZ(3),
  CONSTRAINT "project_landing_plan_step_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_landing_plan_step_plan_fk"
    FOREIGN KEY ("plan_id") REFERENCES "project_landing_plan"("id") ON DELETE CASCADE,
  CONSTRAINT "project_landing_plan_step_candidate_fk"
    FOREIGN KEY ("candidate_id") REFERENCES "project_landing_candidate"("id") ON DELETE CASCADE,
  CONSTRAINT "project_landing_plan_step_kind_chk"
    CHECK ("kind" IN ('SHELL', 'AGENT_CHECK')),
  CONSTRAINT "project_landing_plan_step_status_chk"
    CHECK ("status" IN (
      'PENDING', 'RUNNING', 'PASSED', 'FAILED', 'INCONCLUSIVE',
      'NEEDS_OWNER', 'REUSED', 'SKIPPED_UPSTREAM_FAIL', 'CANCELLED'
    )),
  CONSTRAINT "project_landing_plan_step_stage_chk"
    CHECK ("stage_index" >= 0),
  CONSTRAINT "project_landing_plan_step_retry_chk"
    CHECK ("verifier_retry_count" >= 0)
);

CREATE INDEX IF NOT EXISTS "project_landing_plan_step_plan_idx"
  ON "project_landing_plan_step" ("plan_id", "stage_index");

CREATE INDEX IF NOT EXISTS "project_landing_plan_step_candidate_idx"
  ON "project_landing_plan_step" ("candidate_id");

CREATE INDEX IF NOT EXISTS "project_landing_plan_step_verifier_session_idx"
  ON "project_landing_plan_step" ("verifier_session_id")
  WHERE "verifier_session_id" IS NOT NULL;

ALTER TABLE "project_landing"
  DROP CONSTRAINT IF EXISTS "project_landing_subject_check",
  ADD CONSTRAINT "project_landing_subject_check"
    CHECK ("subject" IN ('TASK', 'PROMOTION', 'CANDIDATE')),
  DROP CONSTRAINT IF EXISTS "project_landing_subject_shape_check",
  ADD CONSTRAINT "project_landing_subject_shape_check"
    CHECK ((("subject" = 'TASK') AND "task_id" IS NOT NULL AND "promotion_id" IS NULL)
        OR (("subject" = 'PROMOTION') AND "promotion_id" IS NOT NULL AND "task_id" IS NULL)
        OR (("subject" = 'CANDIDATE') AND "task_id" IS NULL AND "promotion_id" IS NULL));

ALTER TABLE "project_integration_job"
  DROP CONSTRAINT IF EXISTS "project_integration_job_kind_chk",
  ADD CONSTRAINT "project_integration_job_kind_chk" CHECK ("kind" IN (
    'LAND_TASK', 'CHECK_PROMOTION', 'LAND_PROMOTION', 'OBSERVE_LANDING',
    'PREPARE_CANDIDATE', 'LANDING_STEP_SHELL', 'LAND_CANDIDATE'
  ));

ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_kind_chk";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_kind_chk"
  CHECK ("kind" IN (
    'DECISION', 'SECRET', 'MANUAL_STEP', 'CONFIRM', 'WIKI_CREATE',
    'SCHEDULE_FAILED', 'SCHEDULE_HELD', 'SCHEDULE_APPROVAL', 'SCHEDULE_WIDEN',
    'CONDITION_UNKNOWN', 'CONDITION_STILL_WAITING', 'SETTINGS_CHANGE', 'BROWSER_SIGN_IN', 'CHANGE',
    'PROJECT_REOPEN', 'GIT_IDENTITY', 'LANDING_POLICY_CHANGE'
  ));

ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_payload_chk";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_payload_chk"
  CHECK (("kind" IN ('SETTINGS_CHANGE', 'PROJECT_REOPEN', 'GIT_IDENTITY', 'LANDING_POLICY_CHANGE')) = ("payload" IS NOT NULL));

ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_landing_policy_change_chk";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_landing_policy_change_chk"
  CHECK ("kind" <> 'LANDING_POLICY_CHANGE' OR "project_id" IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS "owner_request_landing_policy_change_pending_key"
  ON "owner_request" ("project_id")
  WHERE "kind" = 'LANDING_POLICY_CHANGE' AND "state" = 'PENDING';
