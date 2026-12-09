-- Undo migration 2255: re-add the legacy v1 landing/merge check columns on `project_codebase`
-- and exemption columns on `task` with their defaults and CHECK constraints so an older release
-- that still selects them can serve a database 2255 has run on. Run BEFORE the older release starts.
--
--   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/retire-v1-landing-checks-down.sql
--   DELETE FROM _prisma_migrations WHERE migration_name = '2255_retire_v1_landing_checks';
--
-- LOCKS & IDEMPOTENCY: One transaction locking `"task"` (rank 50) then `"project_codebase"`
-- (rank 55) in ACCESS EXCLUSIVE mode via the 1711 2 s retry loop (45 tries). Safe to run twice.

DO $down$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "task" IN ACCESS EXCLUSIVE MODE;
      LOCK TABLE "project_codebase" IN ACCESS EXCLUSIVE MODE;

      ALTER TABLE "project_codebase" ADD COLUMN IF NOT EXISTS "landing_check_command" TEXT;
      ALTER TABLE "project_codebase" ADD COLUMN IF NOT EXISTS "landing_check_timeout_seconds" INTEGER;
      ALTER TABLE "project_codebase" ADD COLUMN IF NOT EXISTS "landing_check_none" BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE "project_codebase" ADD COLUMN IF NOT EXISTS "landing_check_set_by" TEXT;
      ALTER TABLE "project_codebase" ADD COLUMN IF NOT EXISTS "landing_check_set_by_session_id" UUID;
      ALTER TABLE "project_codebase" ADD COLUMN IF NOT EXISTS "landing_check_set_at" TIMESTAMPTZ(3);
      ALTER TABLE "project_codebase" ADD COLUMN IF NOT EXISTS "merge_check_command" TEXT;
      ALTER TABLE "project_codebase" ADD COLUMN IF NOT EXISTS "merge_check_timeout_seconds" INTEGER;

      ALTER TABLE "project_codebase" DROP CONSTRAINT IF EXISTS "project_codebase_merge_check_timeout_chk";
      ALTER TABLE "project_codebase" ADD CONSTRAINT "project_codebase_merge_check_timeout_chk"
        CHECK ("merge_check_timeout_seconds" IS NULL OR "merge_check_timeout_seconds" > 0);

      ALTER TABLE "project_codebase" DROP CONSTRAINT IF EXISTS "project_codebase_landing_check_timeout_positive";
      ALTER TABLE "project_codebase" ADD CONSTRAINT "project_codebase_landing_check_timeout_positive"
        CHECK ("landing_check_timeout_seconds" > 0);

      ALTER TABLE "project_codebase" DROP CONSTRAINT IF EXISTS "project_codebase_landing_check_none_chk";
      ALTER TABLE "project_codebase" ADD CONSTRAINT "project_codebase_landing_check_none_chk" CHECK (
        NOT "landing_check_none" OR "landing_check_command" IS NULL
      );

      ALTER TABLE "project_codebase" DROP CONSTRAINT IF EXISTS "project_codebase_landing_check_set_by_chk";
      ALTER TABLE "project_codebase" ADD CONSTRAINT "project_codebase_landing_check_set_by_chk" CHECK (
        ("landing_check_set_by" IS NULL AND "landing_check_set_by_session_id" IS NULL AND "landing_check_set_at" IS NULL)
        OR ("landing_check_set_by" IN ('OWNER', 'CARD') AND "landing_check_set_by_session_id" IS NULL)
        OR ("landing_check_set_by" = 'START' AND "landing_check_set_by_session_id" IS NULL
            AND "landing_check_set_at" IS NOT NULL)
        OR ("landing_check_set_by" = 'COORDINATOR' AND "landing_check_set_by_session_id" IS NOT NULL
            AND "landing_check_set_at" IS NOT NULL)
      );

      ALTER TABLE "task" ADD COLUMN IF NOT EXISTS "landing_check_exempt" BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE "task" ADD COLUMN IF NOT EXISTS "landing_check_exempt_reason" TEXT;
      ALTER TABLE "task" ADD COLUMN IF NOT EXISTS "landing_check_exempt_by_session_id" UUID;
      ALTER TABLE "task" ADD COLUMN IF NOT EXISTS "landing_check_exempt_owner_set_at" TIMESTAMP(3);

      ALTER TABLE "task" DROP CONSTRAINT IF EXISTS "task_landing_check_exempt_reason_chk";
      ALTER TABLE "task" ADD CONSTRAINT "task_landing_check_exempt_reason_chk" CHECK (
        ("landing_check_exempt" AND "landing_check_exempt_reason" IS NOT NULL
          AND char_length("landing_check_exempt_reason") BETWEEN 1 AND 280)
        OR (NOT "landing_check_exempt" AND "landing_check_exempt_reason" IS NULL)
      );

      ALTER TABLE "task" DROP CONSTRAINT IF EXISTS "task_landing_check_exempt_by_chk";
      ALTER TABLE "task" ADD CONSTRAINT "task_landing_check_exempt_by_chk" CHECK (
        "landing_check_exempt" OR "landing_check_exempt_by_session_id" IS NULL
      );

      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $down$;
