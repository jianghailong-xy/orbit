-- 2530 — merging the commit a session merge was queued with (docs/design/parallel-landing-queue.md §3.12.3).
--
-- WHAT IT ADDS
-- ============
-- Two nullable columns on `session`: `merge_pinned_sha`, the commit the queued merge puts in when it was queued with one
-- (NULL → the branch's tip, as every merge until now), and `merge_default_target`, the branch the runner says a merge
-- that names no target goes into (main, else master; NULL until a runner has reported it).
--
-- BACKWARD COMPATIBLE
-- ===================
-- Catalog-only ADD COLUMNs with no default and no constraint: no row is read, written or backfilled. No index, trigger,
-- function, type or constraint is created, replaced or dropped. An older server never writes either column.
--
-- LOCKS
-- =====
-- ACCESS EXCLUSIVE on `session`, for the catalog change only. Asked for 100 ms at a time, given back when it is not free,
-- 1 s apart, up to 100 tries (as 2390 and 2400), so no request queues behind it for longer than one try. prisma migrate
-- deploy sends the file whole. Nothing in it COMMITs. It can run twice.
--
-- NUMBERING
-- =========
-- 2530: the highest numbers in use were 2503 on origin and 2521 on an unlanded branch (2521_orbit_model_usage) when this
-- was written (2026-12-30).

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "session"
        ADD COLUMN IF NOT EXISTS "merge_default_target" TEXT,
        ADD COLUMN IF NOT EXISTS "merge_pinned_sha" TEXT;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2530: "session" was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2530_session_merge_pinned_commit) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
