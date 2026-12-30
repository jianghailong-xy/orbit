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
-- 2530: the highest numbers in use were 2503 on origin and 2521 on an unlanded branch (2521_orbit_model_usage) when this
-- was written (2026-12-30).

-- AlterTable
ALTER TABLE "session" ADD COLUMN     "merge_default_target" TEXT,
ADD COLUMN     "merge_pinned_sha" TEXT;
