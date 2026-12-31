-- 2532 — a session merge that waits for a held branch (docs/design/parallel-landing-queue.md §3.12.3).
--
-- WHAT IT ADDS
-- ============
-- Nullable columns on `session`: `merge_held_*`, a merge waiting for its turn (`merge_held_at` set) with the commit it
-- goes in with, who asked and why its last turn passed it over; `merge_requested_by_session_id`, the session that asked
-- for the operation in `merge_operation_id`; and `merge_waited_*`, the hold a merge waited for and its place, set while its
-- result has still to be told. One on `project_landing_candidate`: `land_skipped_at`, when its turn in a line passed it over.
--
-- BACKWARD COMPATIBLE
-- ===================
-- Catalog-only ADD COLUMNs with no default and no constraint: no row is read, written or backfilled. No index, trigger,
-- function, type or constraint is created, replaced or dropped. An older server never writes any of these.
--
-- LOCKS
-- =====
-- ACCESS EXCLUSIVE on both tables, for the catalog change only. Asked for 100 ms at a time, both given back when either
-- is not free, 1 s apart, up to 100 tries (as 2530), so no request queues behind it for longer than one try. prisma
-- migrate deploy sends the file whole. Nothing in it COMMITs. It can run twice.
--
-- NUMBERING
-- =========
-- 2532: 2530 is on this branch and 2531 on an unlanded one (2531_landing_hold_words) when this was written (2026-12-30).

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "session"
        ADD COLUMN IF NOT EXISTS "merge_held_at" TIMESTAMPTZ(3),
        ADD COLUMN IF NOT EXISTS "merge_held_hold_id" UUID,
        ADD COLUMN IF NOT EXISTS "merge_held_target" TEXT,
        ADD COLUMN IF NOT EXISTS "merge_held_sha" TEXT,
        ADD COLUMN IF NOT EXISTS "merge_held_sha_asked_at" TIMESTAMPTZ(3),
        ADD COLUMN IF NOT EXISTS "merge_held_by" TEXT,
        ADD COLUMN IF NOT EXISTS "merge_held_by_id" UUID,
        ADD COLUMN IF NOT EXISTS "merge_held_by_session_id" UUID,
        ADD COLUMN IF NOT EXISTS "merge_held_runner_id" UUID,
        ADD COLUMN IF NOT EXISTS "merge_held_preview_id" TEXT,
        ADD COLUMN IF NOT EXISTS "merge_held_skipped_at" TIMESTAMPTZ(3),
        ADD COLUMN IF NOT EXISTS "merge_held_skipped_reason" TEXT,
        ADD COLUMN IF NOT EXISTS "merge_requested_by_session_id" UUID,
        ADD COLUMN IF NOT EXISTS "merge_waited_hold_id" UUID,
        ADD COLUMN IF NOT EXISTS "merge_waited_since" TIMESTAMPTZ(3);
      ALTER TABLE "project_landing_candidate"
        ADD COLUMN IF NOT EXISTS "land_skipped_at" TIMESTAMPTZ(3);
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2532: "session" and "project_landing_candidate" were not free in 100 tries. Nothing was changed. Once what holds them has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2532_session_queued_merge) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
