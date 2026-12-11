ALTER TABLE "subagent_run"
  ADD COLUMN "target_workspace_machine_id" UUID,
  ADD COLUMN "sync_ref" TEXT,
  ADD COLUMN "sync_base_sha" TEXT,
  ADD COLUMN "sync_result_sha" TEXT,
  ADD COLUMN "sync_write_lock" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "subagent_run_sync_write_lock_key"
  ON "subagent_run" ("session_id")
  WHERE "sync_write_lock" = true AND "status" = 'RUNNING';
