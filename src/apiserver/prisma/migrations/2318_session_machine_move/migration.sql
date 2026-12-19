ALTER TABLE "session" ADD COLUMN "move_sync_ref" TEXT, ADD COLUMN "move_sync_sha" TEXT;

-- One expiring handoff per session, shared by the move request and runner-facing replicas.
CREATE TABLE "session_machine_move" (
  "session_id" UUID PRIMARY KEY REFERENCES "session"("id") ON DELETE CASCADE,
  "operation_id" TEXT NOT NULL,
  "runner_id" UUID NOT NULL,
  "phase" TEXT NOT NULL,
  "work_dir" TEXT NOT NULL,
  "branch" TEXT NOT NULL,
  "ref" TEXT,
  "sha" TEXT,
  "error" TEXT,
  "expires_at" TIMESTAMPTZ(3) NOT NULL
);
CREATE INDEX "session_machine_move_runner_id_expires_at_idx" ON "session_machine_move"("runner_id", "expires_at");
