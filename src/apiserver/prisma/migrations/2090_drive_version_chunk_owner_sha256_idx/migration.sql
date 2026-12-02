-- 2090: drive_version_chunk_owner_sha256_idx (docs/drive-usage-snapshot-change-plan.md §A.1).
--
-- What reads it: FilesService.driveUsage and DriveQuotaService.usageByOwner (src/drive/drive-usage-sql.ts) look up a
-- content by (owner_id, sha256) and sum size_bytes per content; size_bytes is the INCLUDE payload so those reads stay
-- in the index. Without it the account's Files → Storage read did not finish in 300 s on production.
--
-- Built as 1634 is: only SET, DROP INDEX IF EXISTS, CREATE INDEX CONCURRENTLY and RESET, so prisma migrate deploy sends
-- it statement by statement. The drop is asked for 2 s at most and takes no lock on a first run; on a re-run it removes
-- the INVALID index an interrupted build left (then: prisma migrate resolve --rolled-back 2090_drive_version_chunk_owner_sha256_idx, and deploy again). The
-- build takes SHARE UPDATE EXCLUSIVE: reads and writes go on.

SET lock_timeout = '2s';

DROP INDEX IF EXISTS "drive_version_chunk_owner_sha256_idx";

SET lock_timeout = 0;

SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY "drive_version_chunk_owner_sha256_idx"
  ON "drive_version_chunk" ("owner_id", "sha256") INCLUDE ("size_bytes");

RESET statement_timeout;

RESET lock_timeout;
