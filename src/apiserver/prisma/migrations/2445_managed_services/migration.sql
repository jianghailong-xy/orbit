-- 2445 — hosted services schema, secret store, metering, and generalized route target
-- (docs/cloud-services-design.md §1, §3.4, §4.2, §4.3; milestone S1).
--
-- WHAT IT ADDS
-- ============
--   `managed_service_state`, `managed_service_source_kind`, `managed_service_release_state`,
--   `managed_service_stop_reason` — enums for hosted service lifecycle, releases and stop reasons.
--   `managed_service` — long-lived hosted service in `orbit-cloud-services` backed by one PVC
--     (`svc-<id>`). Account deletion is RESTRICTed while services exist. Active names are unique
--     per account via the partial unique index `managed_service_account_name_active_key`.
--   `managed_service_release` — deploy history per service, sequenced (service_id, sequence).
--   `managed_service_secret` — write-only encrypted secrets (`value_enc` sealed with HKDF-SHA-256
--     `orbit:service-secret:v1` + AES-256-GCM + AAD `(id, service_id, owner_id)`), with CHECK
--     `managed_service_secret_name_chk` enforcing `^[A-Z][A-Z0-9_]{0,63}$`.
--   `managed_service_run` — running intervals for core-hour metering, mirroring `managed_sandbox_run`.
--   `managed_sandbox_route` generalization — `sandbox_id` becomes nullable, `service_id` is added
--     with `ON DELETE CASCADE`, unique index `managed_sandbox_route_service_key`, and CHECK
--     `managed_sandbox_route_target_chk` ensuring every route targets exactly one of a sandbox
--     or a hosted service.
--
-- LOCKS & IDEMPOTENCY
-- ===================
-- Four new tables and four new enum types take only brief catalog locks. On `managed_sandbox_route`,
-- dropping NOT NULL on `sandbox_id`, adding nullable `service_id`, and adding the NOT VALID CHECK
-- followed by VALIDATE CONSTRAINT avoids rewriting existing rows. Safe to run twice.
--
-- BACKWARD COMPATIBLE
-- ===================
-- Every existing `managed_sandbox_route` row has `sandbox_id IS NOT NULL` and `service_id IS NULL`,
-- satisfying `managed_sandbox_route_target_chk`. An older apiserver continues reading and writing
-- sandbox routes unchanged and never touches the new tables.

DO $$ BEGIN
  CREATE TYPE "managed_service_state" AS ENUM (
    'AWAITING_SECRETS', 'PROVISIONING', 'DEPLOYING', 'RUNNING',
    'STOPPING', 'STOPPED', 'CRASH_LOOP', 'QUEUED', 'FAILED', 'DELETED'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "managed_service_source_kind" AS ENUM ('SANDBOX', 'IMAGE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "managed_service_release_state" AS ENUM ('PENDING', 'DEPLOYING', 'LIVE', 'SUPERSEDED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "managed_service_stop_reason" AS ENUM (
    'OWNER', 'AGENT', 'ADMIN', 'CRASH_LOOP',
    'ACCOUNT_DISABLED', 'ACCOUNT_DELETED', 'TURNED_OFF_IN_SETTINGS', 'SWITCHED_OFF'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "managed_service" (
  "id" UUID NOT NULL,
  "account_id" UUID NOT NULL,
  "deployment_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "purpose" TEXT,
  "state" "managed_service_state" NOT NULL DEFAULT 'PROVISIONING',
  "queued_from" "managed_service_state",
  "queued_at" TIMESTAMPTZ(3),
  "pvc_name" TEXT NOT NULL,
  "pod_name" TEXT,
  "pod_uid" TEXT,
  "source_kind" "managed_service_source_kind" NOT NULL,
  "source_sandbox_id" UUID,
  "image_ref" TEXT,
  "image_digest" TEXT,
  "command" TEXT NOT NULL,
  "port" INTEGER NOT NULL,
  "health_path" TEXT,
  "required_secrets" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "cpu" INTEGER NOT NULL,
  "memory_mib" INTEGER NOT NULL,
  "disk_gib" INTEGER NOT NULL,
  "reserved_cpu" INTEGER NOT NULL DEFAULT 0,
  "reserved_memory_mib" INTEGER NOT NULL DEFAULT 0,
  "reserved_ephemeral_mib" INTEGER NOT NULL DEFAULT 0,
  "reserved_disk_gib" INTEGER NOT NULL DEFAULT 0,
  "reserved_pods" INTEGER NOT NULL DEFAULT 0,
  "reserved_attachments" INTEGER NOT NULL DEFAULT 0,
  "current_release_id" UUID,
  "run_started_at" TIMESTAMPTZ(3),
  "last_healthy_at" TIMESTAMPTZ(3),
  "crash_count" INTEGER NOT NULL DEFAULT 0,
  "crash_window_started_at" TIMESTAMPTZ(3),
  "stop_reason" "managed_service_stop_reason",
  "stopped_at" TIMESTAMPTZ(3),
  "failure" TEXT,
  "state_deadline_at" TIMESTAMPTZ(3),
  "created_by_session_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMPTZ(3),
  CONSTRAINT "managed_service_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "managed_service_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "managed_service_created_by_session_id_fkey" FOREIGN KEY ("created_by_session_id") REFERENCES "session"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "managed_service_port_chk" CHECK ("port" >= 1024 AND "port" <= 65535)
);

CREATE UNIQUE INDEX IF NOT EXISTS "managed_service_pvc_key"
  ON "managed_service"("deployment_id", "pvc_name");
CREATE UNIQUE INDEX IF NOT EXISTS "managed_service_account_name_active_key"
  ON "managed_service"("account_id", "name")
  WHERE "deleted_at" IS NULL;
CREATE INDEX IF NOT EXISTS "managed_service_account_id_state_idx"
  ON "managed_service"("account_id", "state");
CREATE INDEX IF NOT EXISTS "managed_service_deployment_id_state_idx"
  ON "managed_service"("deployment_id", "state");

CREATE TABLE IF NOT EXISTS "managed_service_release" (
  "id" UUID NOT NULL,
  "service_id" UUID NOT NULL,
  "sequence" INTEGER NOT NULL,
  "state" "managed_service_release_state" NOT NULL DEFAULT 'PENDING',
  "source_kind" "managed_service_source_kind" NOT NULL,
  "source_sandbox_id" UUID,
  "image_ref" TEXT,
  "image_digest" TEXT,
  "command" TEXT NOT NULL,
  "port" INTEGER NOT NULL,
  "health_path" TEXT,
  "failure" TEXT,
  "created_by_session_id" UUID,
  "started_at" TIMESTAMPTZ(3),
  "live_at" TIMESTAMPTZ(3),
  "ended_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "managed_service_release_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "managed_service_release_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "managed_service"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "managed_service_release_created_by_session_id_fkey" FOREIGN KEY ("created_by_session_id") REFERENCES "session"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "managed_service_release_port_chk" CHECK ("port" >= 1024 AND "port" <= 65535)
);

CREATE UNIQUE INDEX IF NOT EXISTS "managed_service_release_seq_key"
  ON "managed_service_release"("service_id", "sequence");
CREATE INDEX IF NOT EXISTS "managed_service_release_service_id_created_at_idx"
  ON "managed_service_release"("service_id", "created_at");

CREATE TABLE IF NOT EXISTS "managed_service_secret" (
  "id" UUID NOT NULL,
  "service_id" UUID NOT NULL,
  "owner_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "value_enc" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "managed_service_secret_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "managed_service_secret_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "managed_service"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "managed_service_secret_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "managed_service_secret_name_chk" CHECK ("name" ~ '^[A-Z][A-Z0-9_]{0,63}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS "managed_service_secret_name_key"
  ON "managed_service_secret"("service_id", "name");
CREATE INDEX IF NOT EXISTS "managed_service_secret_owner_id_idx"
  ON "managed_service_secret"("owner_id");

CREATE TABLE IF NOT EXISTS "managed_service_run" (
  "id" UUID NOT NULL,
  "service_id" UUID NOT NULL,
  "cpu" INTEGER NOT NULL,
  "started_at" TIMESTAMPTZ(3) NOT NULL,
  "ended_at" TIMESTAMPTZ(3),
  CONSTRAINT "managed_service_run_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "managed_service_run_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "managed_service"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "managed_service_run_service_id_started_at_idx"
  ON "managed_service_run"("service_id", "started_at");

-- Generalize `managed_sandbox_route` so a host can target either a sandbox or a hosted service.
ALTER TABLE "managed_sandbox_route"
  ALTER COLUMN "sandbox_id" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "service_id" UUID;

DO $$ BEGIN
  ALTER TABLE "managed_sandbox_route"
    ADD CONSTRAINT "managed_sandbox_route_service_id_fkey"
    FOREIGN KEY ("service_id") REFERENCES "managed_service"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "managed_sandbox_route"
    ADD CONSTRAINT "managed_sandbox_route_target_chk"
    CHECK ((("sandbox_id" IS NOT NULL)::int + ("service_id" IS NOT NULL)::int) = 1) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "managed_sandbox_route"
  VALIDATE CONSTRAINT "managed_sandbox_route_target_chk";

CREATE UNIQUE INDEX IF NOT EXISTS "managed_sandbox_route_service_key"
  ON "managed_sandbox_route"("service_id");
CREATE INDEX IF NOT EXISTS "managed_sandbox_route_service_id_idx"
  ON "managed_sandbox_route"("service_id");
