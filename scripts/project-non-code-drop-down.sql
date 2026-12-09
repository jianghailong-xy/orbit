-- Undo migration 2226: project.non_code and its four setter columns are back with their defaults
-- and 0535's CHECK, so a rollback to a release that still names them serves a database this file has
-- run on. Run it BEFORE the older release starts to serve.
--
-- THE DATA. The stored marks, who wrote them, when and their reasons are gone with 2226: every
-- column comes back as its default (non_code false) or NULL, and the CHECK holds on those values.
-- The columns come back at the end of the table: PostgreSQL cannot put a dropped column back in its
-- place, and no query reads columns by position.
--
--   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/project-non-code-drop-down.sql
--
-- After it, delete 2226's row of _prisma_migrations, or the next `prisma migrate deploy` will not
-- drop them again:
--   DELETE FROM _prisma_migrations WHERE migration_name = '2226_project_non_code_drop';
--
-- LOCKS AND TIME. One transaction (one DO statement). It asks for ACCESS EXCLUSIVE on project, 2 s
-- at a time, 1 s apart, up to 45 tries. Catalog changes only: non_code fills from its constant
-- default without rewriting the table on PostgreSQL 11+. Can run twice: IF NOT EXISTS and
-- DROP ... IF EXISTS throughout.

DO $down$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "project" IN ACCESS EXCLUSIVE MODE;

      ALTER TABLE "project" ADD COLUMN IF NOT EXISTS "non_code" BOOLEAN NOT NULL DEFAULT false;
      ALTER TABLE "project" ADD COLUMN IF NOT EXISTS "non_code_set_by" TEXT;
      ALTER TABLE "project" ADD COLUMN IF NOT EXISTS "non_code_set_by_session_id" UUID;
      ALTER TABLE "project" ADD COLUMN IF NOT EXISTS "non_code_set_at" TIMESTAMPTZ(3);
      ALTER TABLE "project" ADD COLUMN IF NOT EXISTS "non_code_reason" TEXT;
      ALTER TABLE "project" DROP CONSTRAINT IF EXISTS "project_non_code_set_by_chk";
      ALTER TABLE "project" ADD CONSTRAINT "project_non_code_set_by_chk" CHECK (
        ("non_code_set_by" IS NULL AND "non_code_set_by_session_id" IS NULL AND "non_code_set_at" IS NULL)
        OR ("non_code_set_by" = 'OWNER' AND "non_code_set_by_session_id" IS NULL AND "non_code_set_at" IS NOT NULL)
        OR ("non_code_set_by" = 'COORDINATOR' AND "non_code_set_at" IS NOT NULL)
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
