-- 2020 — the Orbit Cloud sandbox tables (docs/sandbox-design.md §10; task T3 of the sandboxes project).
--
-- `managed_sandbox` is one sandbox: its Ceph-backed filesystem (`pvc_name`), the Pod that runs on it, the image it was
-- made from, the compute and disk it holds in the pool (`reserved_*`, §5), and where it is in §6's lifecycle.
-- `managed_sandbox_exec` is one command its supervisor ran (§8). Nothing reads or writes either yet: the switch is off,
-- and the lifecycle comes with later tasks. A deployment without sandboxes has two empty tables.
--
-- Foreign keys: the account is RESTRICT, as the managed runner mapping's owner is, because deleting a user with kept
-- storage must go through the purge (ACCOUNT_DELETED), never a cascade. The session and runner columns are SET NULL:
-- ending or deleting a session never deletes storage, and the runner is attribution only. An exec goes with its sandbox.
--
-- Every statement can run twice. No existing table, column, constraint or type is altered, and no row is written.

DO $$ BEGIN
  CREATE TYPE "managed_sandbox_state" AS ENUM (
    'RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'RUNNING', 'STOPPING', 'STOPPED', 'WAKING', 'FAILED', 'PURGED'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "managed_sandbox_stop_reason" AS ENUM (
    'AGENT', 'OWNER', 'ADMIN', 'SESSION_ENDED', 'TTL', 'IDLE', 'ACCOUNT_DISABLED', 'SWITCHED_OFF', 'LOST'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "managed_sandbox_purge_reason" AS ENUM ('EXPIRED', 'AGENT', 'OWNER', 'ACCOUNT_DELETED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "managed_sandbox_exec_state" AS ENUM ('RUNNING', 'EXITED', 'KILLED', 'KILLED_UNATTACHED', 'LOST');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "managed_sandbox" (
  "id" UUID NOT NULL,
  "account_id" UUID NOT NULL,
  "created_by_session_id" UUID,
  "runs_for_session_id" UUID,
  "created_by_runner_id" UUID,
  "deployment_id" TEXT NOT NULL,
  "image_ref" TEXT NOT NULL,
  "image_digest" TEXT,
  "image_env" JSONB,
  "image_working_dir" TEXT,
  "pvc_name" TEXT NOT NULL,
  "pod_name" TEXT,
  "cpu" INTEGER NOT NULL,
  "memory_mib" INTEGER NOT NULL,
  "disk_gib" INTEGER NOT NULL,
  "reserved_cpu" INTEGER NOT NULL DEFAULT 0,
  "reserved_memory_mib" INTEGER NOT NULL DEFAULT 0,
  "reserved_ephemeral_mib" INTEGER NOT NULL DEFAULT 0,
  "reserved_pods" INTEGER NOT NULL DEFAULT 0,
  "reserved_attachments" INTEGER NOT NULL DEFAULT 0,
  "reserved_disk_gib" INTEGER NOT NULL DEFAULT 0,
  "state" "managed_sandbox_state" NOT NULL DEFAULT 'RESOLVING',
  "state_deadline_at" TIMESTAMPTZ(3),
  "stop_reason" "managed_sandbox_stop_reason",
  "purge_reason" "managed_sandbox_purge_reason",
  "failure" TEXT,
  "has_run" BOOLEAN NOT NULL DEFAULT false,
  "seed_failure" TEXT,
  "disk_used_bytes" BIGINT,
  "disk_measured_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "run_started_at" TIMESTAMPTZ(3),
  "stops_at" TIMESTAMPTZ(3),
  "stopped_at" TIMESTAMPTZ(3),
  "purge_at" TIMESTAMPTZ(3),
  "purged_at" TIMESTAMPTZ(3),
  CONSTRAINT "managed_sandbox_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "managed_sandbox_exec" (
  "id" UUID NOT NULL,
  "sandbox_id" UUID NOT NULL,
  "session_id" UUID,
  "tty" BOOLEAN NOT NULL DEFAULT false,
  "state" "managed_sandbox_exec_state" NOT NULL DEFAULT 'RUNNING',
  "attached_count" INTEGER NOT NULL DEFAULT 0,
  "heartbeat_at" TIMESTAMPTZ(3),
  "exit_code" INTEGER,
  "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ended_at" TIMESTAMPTZ(3),
  CONSTRAINT "managed_sandbox_exec_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "managed_sandbox_pvc_key" ON "managed_sandbox"("deployment_id", "pvc_name");
CREATE INDEX IF NOT EXISTS "managed_sandbox_account_id_state_idx" ON "managed_sandbox"("account_id", "state");
CREATE INDEX IF NOT EXISTS "managed_sandbox_state_state_deadline_at_idx" ON "managed_sandbox"("state", "state_deadline_at");
CREATE INDEX IF NOT EXISTS "managed_sandbox_runs_for_session_id_idx" ON "managed_sandbox"("runs_for_session_id");
CREATE INDEX IF NOT EXISTS "managed_sandbox_exec_sandbox_id_state_idx" ON "managed_sandbox_exec"("sandbox_id", "state");
CREATE INDEX IF NOT EXISTS "managed_sandbox_exec_session_id_idx" ON "managed_sandbox_exec"("session_id");

DO $$ BEGIN
  ALTER TABLE "managed_sandbox" ADD CONSTRAINT "managed_sandbox_account_id_fkey"
    FOREIGN KEY ("account_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "managed_sandbox" ADD CONSTRAINT "managed_sandbox_created_by_session_id_fkey"
    FOREIGN KEY ("created_by_session_id") REFERENCES "session"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "managed_sandbox" ADD CONSTRAINT "managed_sandbox_runs_for_session_id_fkey"
    FOREIGN KEY ("runs_for_session_id") REFERENCES "session"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "managed_sandbox" ADD CONSTRAINT "managed_sandbox_created_by_runner_id_fkey"
    FOREIGN KEY ("created_by_runner_id") REFERENCES "runner"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "managed_sandbox_exec" ADD CONSTRAINT "managed_sandbox_exec_sandbox_id_fkey"
    FOREIGN KEY ("sandbox_id") REFERENCES "managed_sandbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "managed_sandbox_exec" ADD CONSTRAINT "managed_sandbox_exec_session_id_fkey"
    FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
