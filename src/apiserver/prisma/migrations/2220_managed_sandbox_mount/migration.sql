-- 2220 — a sandbox's worktree mount, as the exec relay records it (docs/sandbox-worktree-mount-plan.md §6.5, §6.6.3;
-- task API of §6.11).
--
-- A mount is a `managed_sandbox_exec` row, as a command is: `mount_mode` set says the row is one, its `command_id` is
-- the mount's id and its `session_id` the session that mounted. `managed_sandbox_exec_live_mount_key` holds a sandbox
-- to one RUNNING mount row, across every apiserver.
--
--   * `mount_mode`: READ_WRITE or READ_ONLY, fixed for the mount's life; NULL on a command or a copy.
--   * `mount_holder`: which attach holds the row. A mount's relay is replaced, never joined (§6.5): each
--     `op=mount-attach` raises it, and the relay it replaced, on whichever apiserver, finds at its next write that the
--     row is no longer its own.
--   * `mount_unwatched`: how many directories the mounting runner does not watch, as it last reported (§4).
--   * `mount_memory_budget_bytes`, `mount_memory_held_bytes`: what the daemon may take of the Pod's memory and holds
--     now, as the supervisor's `ctl status` last said (§6.6.6).
--   * `mount_end_reason`: for a mount that ended by itself, why, in English.
--
-- The plan names `mount_mode` alone. The other five hold what §6.5's takeover and sandbox_list's fields (§6.2.3) need
-- kept on the row; nothing else has a place for them.
--
-- Every column is nullable or has a constant default, so no row is rewritten; the index is built over a table of a
-- few thousand rows at most. Every statement can run twice. 2220: main is at 2209, and no branch on the host used
-- 2215-2229 when it was written.

DO $$ BEGIN
  CREATE TYPE "managed_sandbox_mount_mode" AS ENUM ('READ_WRITE', 'READ_ONLY');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AlterTable
ALTER TABLE "managed_sandbox_exec"
  ADD COLUMN IF NOT EXISTS "mount_mode" "managed_sandbox_mount_mode",
  ADD COLUMN IF NOT EXISTS "mount_holder" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "mount_unwatched" INTEGER,
  ADD COLUMN IF NOT EXISTS "mount_memory_budget_bytes" BIGINT,
  ADD COLUMN IF NOT EXISTS "mount_memory_held_bytes" BIGINT,
  ADD COLUMN IF NOT EXISTS "mount_end_reason" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "managed_sandbox_exec_live_mount_key" ON "managed_sandbox_exec"("sandbox_id")
  WHERE "mount_mode" IS NOT NULL AND "state" = 'RUNNING';
