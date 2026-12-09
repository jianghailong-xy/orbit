-- 1840 — drive_sync.handled_at for the failures a clean sync had already fixed before 1790 shipped
-- (drive/drive-syncs.service.ts handleEarlierFailures).
--
-- Since 1790 a sync that ends DONE with nothing failed marks the earlier failed syncs of the same source into the same
-- destination handled, as it ends. A clean sync that ended before 1790 never did, so its failed predecessors kept a null
-- handled_at and came back under the Drive page's "Needs you" with Have the agent fix it, though the agent had already
-- synced those files again (production, 2026-11-26: anime-stage into a /Video folder, 4 failed at 16:51, the same
-- sync clean at 16:58).
--
-- The same rule, applied once to what is there: a failed sync (failed_count > 0 or status FAILED) that has ended and is
-- not handled is handled when another sync of the owner's, same source and destination, started no earlier, ended
-- after it DONE with nothing failed. handled_at is that clean sync's end, the time the rule would have written.
--
-- Rows only, no catalog change. Run twice, the second run finds nothing to do.
--
-- 1840: written as 1810, when the highest number on main was 1800; renumbered after main took 1810-1830.

UPDATE "drive_sync" AS f
   SET "handled_at" = c."ended_at"
  FROM (
    SELECT f2."id", min(c2."ended_at") AS "ended_at"
      FROM "drive_sync" f2
      JOIN "drive_sync" c2
        ON c2."owner_id" = f2."owner_id" AND c2."source_name" = f2."source_name" AND c2."dest_path" = f2."dest_path"
       AND c2."id" <> f2."id" AND c2."status" = 'DONE' AND c2."failed_count" = 0
       AND c2."started_at" >= f2."started_at" AND c2."ended_at" >= f2."ended_at"
     WHERE f2."handled_at" IS NULL AND f2."ended_at" IS NOT NULL AND (f2."failed_count" > 0 OR f2."status" = 'FAILED')
     GROUP BY f2."id"
  ) AS c
 WHERE f."id" = c."id" AND f."handled_at" IS NULL;
