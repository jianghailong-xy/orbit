-- 2110: drive_usage (docs/drive-usage-snapshot-change-plan.md §B1.1), one row per account that uses Drive: its Drive
-- and Trash bytes as last computed, when, and whether a write has committed since (`stale`). Every Drive writer flags
-- the row after its commit (src/drive/drive-usage-sql.ts flagDriveUsage, creating it when missing); DriveUsageWorker
-- (src/drive/drive-usage.service.ts) claims flagged rows, uncomputed ones and any older than 6 hours, and recomputes
-- them. Nothing reads it yet: GET /drive/usage, the quota and Admin → Users stay live until stage B2.
--
-- computed_at is NULL for a row flagged and never computed. The row goes with its account (ON DELETE CASCADE), so the
-- account purge needs no change. Written as 2040 in the plan; renumbered to 2110 above 2101 on another branch.

CREATE TABLE "drive_usage" (
  "owner_id"    UUID           NOT NULL,
  "drive_bytes" BIGINT         NOT NULL DEFAULT 0,
  "trash_bytes" BIGINT         NOT NULL DEFAULT 0,
  "computed_at" TIMESTAMPTZ(3),
  "stale"       BOOLEAN        NOT NULL DEFAULT false,
  CONSTRAINT "drive_usage_pkey" PRIMARY KEY ("owner_id"),
  CONSTRAINT "drive_usage_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "user" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

-- Every account that already keeps something in its Drive starts flagged and uncomputed; the worker fills it.
INSERT INTO "drive_usage" ("owner_id", "stale")
SELECT u."id", true FROM "user" u
 WHERE EXISTS (SELECT 1 FROM "drive_version" v WHERE v."owner_id" = u."id")
    OR EXISTS (SELECT 1 FROM "drive_staging" s WHERE s."owner_id" = u."id");
