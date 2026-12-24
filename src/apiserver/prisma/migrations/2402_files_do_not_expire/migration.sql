-- 2402: files agents keep with file_upload no longer expire (files/file-retention-sweep.ts writes no more tombstones).
-- This brings back the ones that had expired and whose bytes are still in their grace period, which the next sweeps
-- would otherwise delete. A file whose bytes have gone keeps its tombstone.
--
-- `expired_at >= expires_at` is a tombstone the sweep wrote on the file's date. One written before that date is a
-- person's delete from Settings, and stays. The one delete this cannot tell apart is of a pinned file past its date.
--
-- The date moves a day ahead so that an apiserver of the release before this one, still sweeping during the handover,
-- does not expire the same rows again. The blob rows are locked against that sweep's delete (`deleteBytes`), so a row is
-- brought back only while its bytes are there; the next sweep clears `released_at`.
--
-- 2402: the first number free above 2401, on main and on every ref of this repository (2026-12-24).

WITH kept AS MATERIALIZED (
  SELECT a."id"
    FROM "attachment" a
    JOIN "file_blob" b ON b."sha256" = a."sha256"
   WHERE a."retention" = 'file_upload'
     AND a."expired_at" >= a."expires_at"
     AND b."bytes_deleted_at" IS NULL
     FOR SHARE OF b
), back AS (
  UPDATE "attachment" a
     SET "expired_at" = NULL,
         "expires_at" = (now() AT TIME ZONE 'UTC') + interval '1 day'
    FROM kept
   WHERE a."id" = kept."id"
  RETURNING a."owner_id"
)
-- They count again in their account's stored usage (drive/drive-usage-sql.ts).
INSERT INTO "drive_usage" ("owner_id", "stale")
SELECT DISTINCT "owner_id", true FROM back
ON CONFLICT ("owner_id") DO UPDATE SET "stale" = true;
