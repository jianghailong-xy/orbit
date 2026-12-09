-- 2197: drive_usage.other_bytes, the attachments' share of an account's usage: what its unexpired attachments keep
-- that its Drive does not already count, each content once (src/drive/drive-usage-sql.ts otherSql). GET /drive/usage
-- counted it on every read, 222-258 ms for the largest account; it is now stored beside drive_bytes and trash_bytes,
-- computed by DriveUsageWorker in the same statement and settled with them. Every attachment writer flags the row
-- after its commit, as every Drive writer does (flagDriveUsage). The first number free above 2196, on main, every
-- project/* line and every pushed orbit/* branch.

ALTER TABLE "drive_usage" ADD COLUMN "other_bytes" BIGINT NOT NULL DEFAULT 0;

-- An account that keeps attachments and has never used its Drive has no row yet: it starts flagged and uncomputed.
INSERT INTO "drive_usage" ("owner_id", "stale")
SELECT u."id", true FROM "user" u
 WHERE EXISTS (SELECT 1 FROM "attachment" a WHERE a."owner_id" = u."id" AND a."expired_at" IS NULL)
ON CONFLICT ("owner_id") DO NOTHING;

-- Every row is flagged, so the worker computes all three figures in its next round. The attachments' share is also
-- filled here, by otherSql's own statement: during a deploy's handover an apiserver of the release before this one
-- may claim a flagged row and settle it without this column, and the row would then read 0, not flagged, until the
-- 6-hour refresh.
UPDATE "drive_usage" u
   SET "stale" = true,
       "other_bytes" = (
         SELECT COALESCE(SUM(o.size), 0)::bigint
           FROM (
             SELECT MAX(a.size_bytes) AS size
               FROM attachment a
              WHERE a.owner_id = u.owner_id AND a.expired_at IS NULL
                AND (a.sha256 IS NULL
                     OR (NOT EXISTS (SELECT 1 FROM drive_version_chunk c WHERE c.owner_id = a.owner_id AND c.sha256 = a.sha256)
                         AND NOT EXISTS (SELECT 1 FROM drive_staging_chunk sc WHERE sc.owner_id = a.owner_id AND sc.sha256 = a.sha256)))
              GROUP BY COALESCE(a.sha256, a.id::text)
           ) AS o
       );
