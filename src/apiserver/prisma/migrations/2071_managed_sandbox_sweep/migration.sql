-- 2071 — what the sandbox sweep keeps on its row (docs/sandbox-design.md §3, §6; task T11 of the sandboxes project).
--
--   * `managed_sandbox_stop_reason` gains NETWORK_UNCONFINED. A run Pod's supervisor probes its blocked targets again
--     every 5 minutes after its start (T4) and reports any that connects; the sweep stops that sandbox for it, its
--     volume kept, and no create or wake is accepted until the readiness canary passes again.
--   * `managed_sandbox.last_active_at`: when the sweep last found the sandbox active (a command running, a client
--     attached, or the session it runs for with a turn or a job: S12). Idle is counted from it, or from the run's
--     start when it was never seen active.
--   * `managed_sandbox.network_breach_at`: when the sweep found a probe target reachable from it. Every apiserver of
--     the deployment refuses creates and wakes while one is later than its own last passing canary.
--
-- The enum is widened and two nullable columns are added; no row is rewritten and no other table, constraint or
-- trigger is touched. Every statement can run twice. 2071, not a multiple of ten: nothing on main, any
-- origin/project/* or any branch on the host used 2064-2099 when it was written.

-- AlterEnum
ALTER TYPE "managed_sandbox_stop_reason" ADD VALUE IF NOT EXISTS 'NETWORK_UNCONFINED';

-- AlterTable
ALTER TABLE "managed_sandbox" ADD COLUMN IF NOT EXISTS "last_active_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "managed_sandbox" ADD COLUMN IF NOT EXISTS "network_breach_at" TIMESTAMPTZ(3);
