-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2255: Retire legacy v1 landing check columns (docs/design/agent-first-landing.md §10.4, §12 Phase 3).
--
-- WHAT IT DOES
-- ------------
--   1. BACKFILL: For any remaining unmigrated primary `project_codebase` row carrying a non-empty
--      `merge_check_command`:
--        * If the project has no `project_landing_policy` row yet, inserts an unsealed row
--          (`authority = 'ASK_OWNER'`, `policy_text = ''`, `confirmed_at = NULL`) with
--          `hard_guardrails = [{"kind":"SHELL","name":"Legacy merge check","command":...}]`.
--        * If the project has an unsealed (`confirmed_at IS NULL`) `project_landing_policy` row
--          that does not already carry a SHELL guardrail with that command, appends it to
--          `hard_guardrails`.
--        * Projects with an owner-sealed policy (`confirmed_at IS NOT NULL`) keep their sealed
--          `hard_guardrails` untouched (D1).
--   2. DROP CONSTRAINTS (before columns, per 1711 / 2226):
--        * project_codebase:
--            project_codebase_landing_check_none_chk       (1310)
--            project_codebase_landing_check_set_by_chk     (1310)
--            project_codebase_landing_check_timeout_positive (0508)
--            project_codebase_merge_check_timeout_chk      (0270)
--        * task:
--            task_landing_check_exempt_reason_chk          (1350)
--            task_landing_check_exempt_by_chk              (1350)
--   3. CATALOG GUARD: Refuses to drop if `pg_depend` records any remaining object depending on
--      the twelve columns (other than their own `pg_attrdef` defaults), or if any function body
--      in `public` still names any of them.
--   4. DROP COLUMNS:
--        * project_codebase:
--            landing_check_command, landing_check_timeout_seconds, landing_check_none,
--            landing_check_set_by, landing_check_set_by_session_id, landing_check_set_at,
--            merge_check_command, merge_check_timeout_seconds
--        * task:
--            landing_check_exempt, landing_check_exempt_reason,
--            landing_check_exempt_by_session_id, landing_check_exempt_owner_set_at
--
-- ROLLBACK
-- --------
-- IRREVERSIBLE as a migration: the dropped legacy v1 check/exemption values are gone (except any
-- `merge_check_command` backfilled into `project_landing_policy.hard_guardrails`). A rollback of
-- the code to a release that still selects these columns needs `scripts/retire-v1-landing-checks-down.sql`.
--
-- LOCKS & RE-RUNNABILITY
-- ----------------------
-- One transaction (one DO block). Locks `"task"` (rank 50) then `"project_codebase"` (rank 55) in
-- ACCESS EXCLUSIVE mode inside the 1711 2 s `lock_timeout` retry loop (up to 45 tries, 1 s sleep),
-- matching `docs/postgres-lock-order.md`. Backfill uses dynamic SQL gated on column & table
-- existence and all drops use IF EXISTS, so running the file twice is a no-op.
--
-- NUMBERING
-- ---------
-- 2255: checked free across main and all project/* / orbit/* refs (highest existing: 2254_runner_presence_subagent_slots).
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $retire_v1_landing$
DECLARE
  tries integer := 0;
  others text;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "task" IN ACCESS EXCLUSIVE MODE;
      LOCK TABLE "project_codebase" IN ACCESS EXCLUSIVE MODE;

      -- 1. Backfill remaining unmigrated ProjectCodebase.merge_check_command into ProjectLandingPolicy.hard_guardrails.
      IF to_regclass('public.project_landing_policy') IS NOT NULL
         AND EXISTS (
           SELECT 1
             FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'project_codebase'
              AND column_name = 'merge_check_command'
         ) THEN
        EXECUTE $backfill_insert$
          INSERT INTO "project_landing_policy" (
            "id", "project_id", "owner_id", "pending_upstream_ref", "authority",
            "policy_text", "hard_guardrails", "policy_revision",
            "confirmed_at", "confirmed_by_user_id", "updated_at"
          )
          SELECT
            gen_random_uuid(),
            cb."project_id",
            cb."owner_id",
            NULL,
            'ASK_OWNER',
            '',
            jsonb_build_array(jsonb_build_object(
              'kind', 'SHELL',
              'name', 'Legacy merge check',
              'command', btrim(cb."merge_check_command")
            )),
            1,
            NULL,
            NULL,
            CURRENT_TIMESTAMP
          FROM "project_codebase" cb
          WHERE cb."slot" = 'primary'
            AND cb."merge_check_command" IS NOT NULL
            AND btrim(cb."merge_check_command") <> ''
            AND NOT EXISTS (
              SELECT 1 FROM "project_landing_policy" p WHERE p."project_id" = cb."project_id"
            )
          ON CONFLICT ("project_id") DO NOTHING
        $backfill_insert$;

        EXECUTE $backfill_update$
          UPDATE "project_landing_policy" p
             SET "hard_guardrails" = p."hard_guardrails" || jsonb_build_array(jsonb_build_object(
                   'kind', 'SHELL',
                   'name', 'Legacy merge check',
                   'command', btrim(cb."merge_check_command")
                 )),
                 "updated_at" = CURRENT_TIMESTAMP
            FROM "project_codebase" cb
           WHERE cb."project_id" = p."project_id"
             AND cb."slot" = 'primary'
             AND cb."merge_check_command" IS NOT NULL
             AND btrim(cb."merge_check_command") <> ''
             AND p."confirmed_at" IS NULL
             AND NOT EXISTS (
               SELECT 1
                 FROM jsonb_array_elements(p."hard_guardrails") elem
                WHERE elem->>'kind' = 'SHELL'
                  AND btrim(COALESCE(elem->>'command', '')) = btrim(cb."merge_check_command")
             )
        $backfill_update$;
      END IF;

      -- 2. Drop named CHECK constraints that depend on the retiring columns.
      ALTER TABLE "project_codebase" DROP CONSTRAINT IF EXISTS "project_codebase_landing_check_none_chk";
      ALTER TABLE "project_codebase" DROP CONSTRAINT IF EXISTS "project_codebase_landing_check_set_by_chk";
      ALTER TABLE "project_codebase" DROP CONSTRAINT IF EXISTS "project_codebase_landing_check_timeout_positive";
      ALTER TABLE "project_codebase" DROP CONSTRAINT IF EXISTS "project_codebase_merge_check_timeout_chk";

      ALTER TABLE "task" DROP CONSTRAINT IF EXISTS "task_landing_check_exempt_reason_chk";
      ALTER TABLE "task" DROP CONSTRAINT IF EXISTS "task_landing_check_exempt_by_chk";

      -- 3. Refuse if any remaining catalog object or function body still references the retiring columns.
      SELECT string_agg(DISTINCT pg_describe_object(d.classid, d.objid, d.objsubid), ', ')
        INTO others
        FROM pg_depend d
       WHERE (
         d.refclassid = 'pg_class'::regclass
         AND d.refobjid = '"project_codebase"'::regclass
         AND d.refobjsubid IN (
           SELECT a.attnum FROM pg_attribute a
            WHERE a.attrelid = '"project_codebase"'::regclass
              AND a.attname IN (
                'landing_check_command', 'landing_check_timeout_seconds', 'landing_check_none',
                'landing_check_set_by', 'landing_check_set_by_session_id', 'landing_check_set_at',
                'merge_check_command', 'merge_check_timeout_seconds'
              )
              AND NOT a.attisdropped
         )
         AND NOT (
           d.classid = 'pg_attrdef'::regclass
           AND d.objid IN (
             SELECT ad.oid FROM pg_attrdef ad
               JOIN pg_attribute a ON a.attrelid = ad.adrelid AND a.attnum = ad.adnum
              WHERE ad.adrelid = '"project_codebase"'::regclass
                AND a.attname IN (
                  'landing_check_command', 'landing_check_timeout_seconds', 'landing_check_none',
                  'landing_check_set_by', 'landing_check_set_by_session_id', 'landing_check_set_at',
                  'merge_check_command', 'merge_check_timeout_seconds'
                )
           )
         )
       ) OR (
         d.refclassid = 'pg_class'::regclass
         AND d.refobjid = '"task"'::regclass
         AND d.refobjsubid IN (
           SELECT a.attnum FROM pg_attribute a
            WHERE a.attrelid = '"task"'::regclass
              AND a.attname IN (
                'landing_check_exempt', 'landing_check_exempt_reason',
                'landing_check_exempt_by_session_id', 'landing_check_exempt_owner_set_at'
              )
              AND NOT a.attisdropped
         )
         AND NOT (
           d.classid = 'pg_attrdef'::regclass
           AND d.objid IN (
             SELECT ad.oid FROM pg_attrdef ad
               JOIN pg_attribute a ON a.attrelid = ad.adrelid AND a.attnum = ad.adnum
              WHERE ad.adrelid = '"task"'::regclass
                AND a.attname IN (
                  'landing_check_exempt', 'landing_check_exempt_reason',
                  'landing_check_exempt_by_session_id', 'landing_check_exempt_owner_set_at'
                )
           )
         )
       );
      IF others IS NOT NULL THEN
        RAISE EXCEPTION 'V1_LANDING_CHECKS_STILL_NAMED: retiring columns are still used by %: nothing was dropped', others;
      END IF;

      SELECT string_agg(p.proname, ', ' ORDER BY p.proname)
        INTO others
        FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p')
         AND regexp_replace(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '/\*.*?\*/', '', 'g')
             ~* '\m(landing_check_command|landing_check_timeout_seconds|landing_check_none|landing_check_set_by|landing_check_set_by_session_id|landing_check_set_at|merge_check_command|merge_check_timeout_seconds|landing_check_exempt|landing_check_exempt_reason|landing_check_exempt_by_session_id|landing_check_exempt_owner_set_at)\M';
      IF others IS NOT NULL THEN
        RAISE EXCEPTION 'V1_LANDING_CHECKS_STILL_NAMED: these functions still name retiring columns: %: nothing was dropped', others;
      END IF;

      -- 4. Drop retired v1 columns on project_codebase and task.
      ALTER TABLE "project_codebase" DROP COLUMN IF EXISTS "landing_check_command";
      ALTER TABLE "project_codebase" DROP COLUMN IF EXISTS "landing_check_timeout_seconds";
      ALTER TABLE "project_codebase" DROP COLUMN IF EXISTS "landing_check_none";
      ALTER TABLE "project_codebase" DROP COLUMN IF EXISTS "landing_check_set_by";
      ALTER TABLE "project_codebase" DROP COLUMN IF EXISTS "landing_check_set_by_session_id";
      ALTER TABLE "project_codebase" DROP COLUMN IF EXISTS "landing_check_set_at";
      ALTER TABLE "project_codebase" DROP COLUMN IF EXISTS "merge_check_command";
      ALTER TABLE "project_codebase" DROP COLUMN IF EXISTS "merge_check_timeout_seconds";

      ALTER TABLE "task" DROP COLUMN IF EXISTS "landing_check_exempt";
      ALTER TABLE "task" DROP COLUMN IF EXISTS "landing_check_exempt_reason";
      ALTER TABLE "task" DROP COLUMN IF EXISTS "landing_check_exempt_by_session_id";
      ALTER TABLE "task" DROP COLUMN IF EXISTS "landing_check_exempt_owner_set_at";

      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $retire_v1_landing$;
