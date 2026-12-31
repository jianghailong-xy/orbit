-- 2535 — pull requests and LAND_PROMOTION jobs that wait for a held branch (docs/design/parallel-landing-queue.md §3.12.1).
--
-- WHAT IT ADDS
-- ============
-- Nullable columns. On `github_pull_request`: `merge_held_at`, its place in the line; `merge_skipped_at`, when its turn
-- passed it over; `merging_at`, set just before Orbit asks GitHub to merge it and cleared with the answer. On
-- `project_integration_job`: `land_skipped_at`, when the turn of a LAND_PROMOTION passed it over.
--
-- BACKWARD COMPATIBLE
-- ===================
-- Catalog-only ADD COLUMNs with no default and no constraint: no row is read, written or backfilled. No index, trigger,
-- function, type or constraint is created, replaced or dropped. An older server never writes any of these.
--
-- LOCKS
-- =====
-- ACCESS EXCLUSIVE on both tables, for the catalog change only. Asked for 100 ms at a time, both given back when either
-- is not free, 1 s apart, up to 100 tries (as 2532), so no request queues behind it for longer than one try. prisma
-- migrate deploy sends the file whole. Nothing in it COMMITs. It can run twice.
--
-- NUMBERING
-- =========
-- 2535: 2534 is the highest on any branch of origin when this was written (2026-12-31).

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "project_integration_job"
        ADD COLUMN IF NOT EXISTS "land_skipped_at" TIMESTAMPTZ(3);
      ALTER TABLE "github_pull_request"
        ADD COLUMN IF NOT EXISTS "merge_held_at" TIMESTAMPTZ(3),
        ADD COLUMN IF NOT EXISTS "merge_skipped_at" TIMESTAMPTZ(3),
        ADD COLUMN IF NOT EXISTS "merging_at" TIMESTAMPTZ(3);
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2535: "project_integration_job" and "github_pull_request" were not free in 100 tries. Nothing was changed. Once what holds them has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2535_landing_hold_other_writers) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
