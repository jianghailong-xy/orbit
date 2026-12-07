-- 2074 — what the exec relay keeps on the sandbox tables (docs/sandbox-design.md §8, §10; task T13 of the sandboxes
-- project).
--
--   * `managed_sandbox_exec.command_id`: the id the sandbox's supervisor gave the command (`ctl run`'s `started`), by
--     which a client reattaches and `bg_kill` kills. NULL for a copy (`ctl tar-in`/`tar-out`), which the supervisor
--     names no id for, and for a run whose `started` has not come yet. Unique per sandbox.
--   * `managed_sandbox.last_exec_at`: when a command last started, a client last attached or left, or an attached
--     relay last beat, on any apiserver.
--
-- Two nullable columns and one unique index (NULLs are distinct, so copies never collide); no row is rewritten and
-- no other table, constraint or trigger is touched. Every statement can run twice. 2074: T11's branch has 2071
-- (managed_sandbox_sweep), and nothing on main, any origin/project/* or any other branch on the host used 2064-2099
-- when it was written.

-- AlterTable
ALTER TABLE "managed_sandbox_exec" ADD COLUMN IF NOT EXISTS "command_id" TEXT;

-- AlterTable
ALTER TABLE "managed_sandbox" ADD COLUMN IF NOT EXISTS "last_exec_at" TIMESTAMPTZ(3);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "managed_sandbox_exec_command_key" ON "managed_sandbox_exec"("sandbox_id", "command_id");
