-- 2472 — Hosted services: the log of an App's database outside the cluster, and a restore to a chosen minute
-- (docs/cloud-services-design.md §9.10). Only adds: a server from before it ignores all of it.

-- The log of one database on one volume. A volume put in the place of another starts a new one: both go on from the same
-- segment names with other contents.
CREATE TABLE "managed_service_database_log" (
  "id" UUID NOT NULL,
  "service_id" UUID NOT NULL,
  "pvc_name" TEXT NOT NULL,
  "key_enc" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Every change up to here is in the storage.
  "complete_until" TIMESTAMPTZ(3),
  "last_segment" TEXT,
  "failure" TEXT,
  "failed_at" TIMESTAMPTZ(3),
  CONSTRAINT "managed_service_database_log_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "managed_service_database_log_service_id_fkey" FOREIGN KEY ("service_id")
    REFERENCES "managed_service" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "managed_service_database_log_volume_key" ON "managed_service_database_log" ("service_id", "pvc_name");

ALTER TABLE "managed_service"
  ADD COLUMN "log_due_at" TIMESTAMPTZ(3),
  ADD COLUMN "log_late_notice_at" TIMESTAMPTZ(3);

ALTER TABLE "managed_service_backup"
  -- The log that goes on from this copy, and the latest moment the copy can have changes of.
  ADD COLUMN "database_log_id" UUID,
  ADD COLUMN "data_until" TIMESTAMPTZ(3);

ALTER TABLE "managed_service_restore"
  ADD COLUMN "target_at" TIMESTAMPTZ(3),
  -- { recoveredTo, segments }
  ADD COLUMN "database" JSONB;
