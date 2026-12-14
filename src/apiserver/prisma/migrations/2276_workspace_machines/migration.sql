-- Multi-Machine Workspaces & Source-First Creation (P0 / T1, docs/workspace-machines-design.md §3.1):
--   1. Add `workspace_source` and `workspace_machine_scheduling_mode` enums.
--   2. Add `workspace.source` (backfilled GITHUB where github_repo_id IS NOT NULL else MACHINE)
--      with CHECK `workspace_source_github_chk`.
--   3. Add `workspace_machine` with clone_state/clone_credential CHECKs, partial unique index
--      `workspace_machine_active_pair_key` on (workspace_id, runner_id) WHERE deleted_at IS NULL,
--      and composite tenant-safe FKs on (workspace_id, owner_id) and (runner_id, owner_id).
--   4. Add `session.workspace_machine_id` (ON DELETE SET NULL) and index.
--   5. Backfill one `workspace_machine` row (position 0) per workspace with a same-owner runner,
--      and backfill `session.workspace_machine_id` for all non-ended sessions (N3).
--
-- Re-runnable: every DDL statement is idempotent and both backfills skip rows already migrated.

-- 1. Enums
DO $$
BEGIN
  CREATE TYPE "workspace_source" AS ENUM ('GITHUB', 'MACHINE');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE TYPE "workspace_machine_scheduling_mode" AS ENUM ('AUTO', 'MANUAL');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- 2. Workspace.source + backfill + CHECK
ALTER TABLE "workspace"
  ADD COLUMN IF NOT EXISTS "source" "workspace_source" NOT NULL DEFAULT 'MACHINE';

UPDATE "workspace"
SET "source" = 'GITHUB'::"workspace_source"
WHERE "github_repo_id" IS NOT NULL
  AND "source" <> 'GITHUB'::"workspace_source";

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'workspace_source_github_chk'
      AND conrelid = '"workspace"'::regclass
  ) THEN
    ALTER TABLE "workspace"
      ADD CONSTRAINT "workspace_source_github_chk"
      CHECK (
        ("source" = 'GITHUB'::"workspace_source" AND "github_repo_id" IS NOT NULL)
        OR ("source" = 'MACHINE'::"workspace_source" AND "github_repo_id" IS NULL)
      );
  END IF;
END $$;

-- 3. WorkspaceMachine table, constraints, composite tenant-safe FKs, and indexes
CREATE TABLE IF NOT EXISTS "workspace_machine" (
  "id" UUID NOT NULL,
  "workspace_id" UUID NOT NULL,
  "runner_id" UUID NOT NULL,
  "owner_id" UUID NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  "scheduling_mode" "workspace_machine_scheduling_mode" NOT NULL DEFAULT 'AUTO',
  "work_dir" TEXT NOT NULL,
  "auto_create_work_dir" BOOLEAN NOT NULL DEFAULT false,
  "auto_init_git" BOOLEAN NOT NULL DEFAULT false,
  "env" JSONB,
  "clone_state" TEXT,
  "clone_error" TEXT,
  "clone_started_at" TIMESTAMPTZ(3),
  "clone_finished_at" TIMESTAMPTZ(3),
  "clone_credential" TEXT,
  "work_dir_exists" BOOLEAN,
  "work_dir_is_git" BOOLEAN,
  "work_dir_probed_at" TIMESTAMP(3),
  "work_dir_free_bytes" BIGINT,
  "work_dir_total_bytes" BIGINT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deleted_at" TIMESTAMP(3),

  CONSTRAINT "workspace_machine_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'workspace_machine_clone_state_chk'
      AND conrelid = '"workspace_machine"'::regclass
  ) THEN
    ALTER TABLE "workspace_machine"
      ADD CONSTRAINT "workspace_machine_clone_state_chk"
      CHECK ("clone_state" IS NULL OR "clone_state" IN ('PENDING', 'CLONING', 'READY', 'FAILED'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'workspace_machine_clone_cred_chk'
      AND conrelid = '"workspace_machine"'::regclass
  ) THEN
    ALTER TABLE "workspace_machine"
      ADD CONSTRAINT "workspace_machine_clone_cred_chk"
      CHECK ("clone_credential" IS NULL OR "clone_credential" IN ('machine', 'github-app'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'workspace_machine_workspace_fkey'
      AND conrelid = '"workspace_machine"'::regclass
  ) THEN
    ALTER TABLE "workspace_machine"
      ADD CONSTRAINT "workspace_machine_workspace_fkey"
      FOREIGN KEY ("workspace_id", "owner_id") REFERENCES "workspace"("id", "owner_id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'workspace_machine_runner_fkey'
      AND conrelid = '"workspace_machine"'::regclass
  ) THEN
    ALTER TABLE "workspace_machine"
      ADD CONSTRAINT "workspace_machine_runner_fkey"
      FOREIGN KEY ("runner_id", "owner_id") REFERENCES "runner"("id", "owner_id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "workspace_machine_active_pair_key"
  ON "workspace_machine"("workspace_id", "runner_id")
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "workspace_machine_workspace_id_position_idx"
  ON "workspace_machine"("workspace_id", "position");

CREATE INDEX IF NOT EXISTS "workspace_machine_runner_id_idx"
  ON "workspace_machine"("runner_id");

CREATE INDEX IF NOT EXISTS "workspace_machine_owner_id_idx"
  ON "workspace_machine"("owner_id");

-- 4. Session.workspace_machine_id + FK (ON DELETE SET NULL) + index
ALTER TABLE "session"
  ADD COLUMN IF NOT EXISTS "workspace_machine_id" UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'session_workspace_machine_id_fkey'
      AND conrelid = '"session"'::regclass
  ) THEN
    ALTER TABLE "session"
      ADD CONSTRAINT "session_workspace_machine_id_fkey"
      FOREIGN KEY ("workspace_machine_id") REFERENCES "workspace_machine"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "session_workspace_machine_id_idx"
  ON "session"("workspace_machine_id");

-- 5. Backfill one WorkspaceMachine row (position 0) per workspace with a same-owner runner.
INSERT INTO "workspace_machine" (
  "id",
  "workspace_id",
  "runner_id",
  "owner_id",
  "position",
  "scheduling_mode",
  "work_dir",
  "auto_create_work_dir",
  "auto_init_git",
  "clone_state",
  "clone_error",
  "clone_started_at",
  "clone_finished_at",
  "clone_credential",
  "work_dir_exists",
  "work_dir_is_git",
  "work_dir_probed_at",
  "work_dir_free_bytes",
  "work_dir_total_bytes",
  "created_at"
)
SELECT
  gen_random_uuid(),
  w."id",
  w."runner_id",
  w."owner_id",
  0,
  'AUTO'::"workspace_machine_scheduling_mode",
  COALESCE(w."work_dir", ''),
  w."auto_create_work_dir",
  w."auto_init_git",
  w."clone_state",
  w."clone_error",
  w."clone_started_at",
  w."clone_finished_at",
  w."clone_credential",
  w."work_dir_exists",
  w."work_dir_is_git",
  w."work_dir_probed_at",
  w."work_dir_free_bytes",
  w."work_dir_total_bytes",
  w."created_at"
FROM "workspace" w
JOIN "runner" r
  ON r."id" = w."runner_id"
 AND r."owner_id" = w."owner_id"
WHERE w."runner_id" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "workspace_machine" wm
    WHERE wm."workspace_id" = w."id"
      AND wm."deleted_at" IS NULL
  )
ON CONFLICT ("workspace_id", "runner_id") WHERE "deleted_at" IS NULL DO NOTHING;

-- 6. Backfill Session.workspace_machine_id for all non-ended sessions (N3).
UPDATE "session" s
SET "workspace_machine_id" = wm."id"
FROM "workspace_machine" wm
WHERE s."workspace_machine_id" IS NULL
  AND s."finished_at" IS NULL
  AND s."workspace_id" IS NOT NULL
  AND wm."workspace_id" = s."workspace_id"
  AND wm."deleted_at" IS NULL
  AND (
    (s."assigned_runner_id" IS NOT NULL AND wm."runner_id" = s."assigned_runner_id")
    OR (
      s."assigned_runner_id" IS NULL
      AND wm."id" = (
        SELECT wm2."id"
        FROM "workspace_machine" wm2
        WHERE wm2."workspace_id" = s."workspace_id"
          AND wm2."deleted_at" IS NULL
        ORDER BY wm2."position" ASC, wm2."created_at" ASC, wm2."id" ASC
        LIMIT 1
      )
    )
  );
