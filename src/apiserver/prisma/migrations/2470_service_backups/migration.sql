-- 2470 — Hosted services: off-cluster copies of the folders an App keeps, and their restores
-- (docs/cloud-services-design.md §9.8). Only adds: a server from before it ignores all of it.

CREATE TYPE "managed_service_backup_kind" AS ENUM ('HOURLY', 'BEFORE_RESTORE');
CREATE TYPE "managed_service_restore_kind" AS ENUM ('RESTORE', 'TEST');
CREATE TYPE "managed_service_job_state" AS ENUM ('RUNNING', 'DONE', 'FAILED');

ALTER TABLE "managed_service"
  ADD COLUMN "backup_due_at" TIMESTAMPTZ(3),
  ADD COLUMN "backup_late_at" TIMESTAMPTZ(3),
  ADD COLUMN "backup_late_notice_at" TIMESTAMPTZ(3),
  ADD COLUMN "restore_test_due_at" TIMESTAMPTZ(3),
  ADD COLUMN "backup_lease_id" UUID,
  ADD COLUMN "backup_lease_until" TIMESTAMPTZ(3),
  ADD COLUMN "backup_pod_claim" TEXT,
  ADD COLUMN "backup_pod_writes" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "backup_claims" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "backup_claim_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "restore_id" UUID;

-- No foreign key to the service or the account: the copies outlive both, by up to 30 days.
CREATE TABLE "managed_service_backup_set" (
  "id" UUID NOT NULL,
  "deployment_id" TEXT NOT NULL,
  "service_id" UUID NOT NULL,
  "owner_id" UUID NOT NULL,
  "password_enc" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closed_at" TIMESTAMPTZ(3),
  "purge_at" TIMESTAMPTZ(3),
  CONSTRAINT "managed_service_backup_set_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "managed_service_backup_set_service_id_created_at_idx" ON "managed_service_backup_set" ("service_id", "created_at");
CREATE INDEX "managed_service_backup_set_purge_at_idx" ON "managed_service_backup_set" ("purge_at");

CREATE TABLE "managed_service_backup" (
  "id" UUID NOT NULL,
  "set_id" UUID NOT NULL,
  "service_id" UUID NOT NULL,
  "kind" "managed_service_backup_kind" NOT NULL,
  "state" "managed_service_job_state" NOT NULL DEFAULT 'RUNNING',
  "data_at" TIMESTAMPTZ(3) NOT NULL,
  "release_id" UUID NOT NULL,
  "root_dir" TEXT NOT NULL,
  "snapshot" TEXT,
  "folders" JSONB NOT NULL DEFAULT '[]',
  "checksums" BOOLEAN NOT NULL DEFAULT false,
  "added_bytes" BIGINT,
  "failure" TEXT,
  "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ended_at" TIMESTAMPTZ(3),
  CONSTRAINT "managed_service_backup_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "managed_service_backup_set_id_fkey" FOREIGN KEY ("set_id")
    REFERENCES "managed_service_backup_set" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "managed_service_backup_service_id_state_data_at_idx" ON "managed_service_backup" ("service_id", "state", "data_at");
CREATE INDEX "managed_service_backup_set_id_idx" ON "managed_service_backup" ("set_id");

CREATE TABLE "managed_service_restore" (
  "id" UUID NOT NULL,
  "service_id" UUID NOT NULL,
  "kind" "managed_service_restore_kind" NOT NULL,
  "state" "managed_service_job_state" NOT NULL DEFAULT 'RUNNING',
  "backup_id" UUID NOT NULL,
  "undo_backup_id" UUID,
  "without_undo" BOOLEAN NOT NULL DEFAULT false,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "folders" JSONB NOT NULL DEFAULT '[]',
  "failure" TEXT,
  "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ended_at" TIMESTAMPTZ(3),
  CONSTRAINT "managed_service_restore_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "managed_service_restore_service_id_fkey" FOREIGN KEY ("service_id")
    REFERENCES "managed_service" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "managed_service_restore_service_id_started_at_idx" ON "managed_service_restore" ("service_id", "started_at");
