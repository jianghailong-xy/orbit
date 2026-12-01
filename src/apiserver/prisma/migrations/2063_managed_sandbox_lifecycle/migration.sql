-- 2063 — what the sandbox lifecycle keeps on its row (docs/sandbox-design.md §4.5, §6; task T10 of the sandboxes
-- project).
--
--   * `managed_sandbox_stop_reason` and `managed_sandbox_exec_state` gain OUT_OF_MEMORY. T1b measured on .3 that a
--     sandbox at its memory limit is OOMKilled whole (gVisor's sentry goes, and every process and service with it,
--     the volume intact), so the manager records that stop, read from the Pod's termination, apart from LOST, and ends
--     the sandbox's open commands with it.
--   * `managed_sandbox.image_size_bytes`: the image's compressed layers, read from its registry manifest at RESOLVING.
--     The 4 GiB ceiling is checked against it, and the UNPACKING deadline scales with it.
--   * `managed_sandbox.seed_requested`: sandbox_create asked for `seed: checkout`, so STARTING ends in SEEDING.
--   * `managed_sandbox.ttl_minutes`: the TTL the current run asked for, turned into `stops_at` when the run starts.
--
-- Both enums are widened, one nullable column and two with defaults are added; no row is rewritten and no other
-- table, constraint or trigger is touched. Every statement can run twice.
--
-- Written as 2047, renumbered to 2063 on 2026-12-02 when this line absorbed main: main had taken 2050, and
-- project/drive-chat-runs-on-orbit-cloud-in-home has its own 2047_workspace_system_purpose. Nothing on main, any
-- origin/project/* or any task branch on the host used 2051-2099 then.

-- AlterEnum
ALTER TYPE "managed_sandbox_stop_reason" ADD VALUE IF NOT EXISTS 'OUT_OF_MEMORY';

-- AlterEnum
ALTER TYPE "managed_sandbox_exec_state" ADD VALUE IF NOT EXISTS 'OUT_OF_MEMORY';

-- AlterTable
ALTER TABLE "managed_sandbox" ADD COLUMN IF NOT EXISTS "image_size_bytes" BIGINT;

-- AlterTable
ALTER TABLE "managed_sandbox" ADD COLUMN IF NOT EXISTS "seed_requested" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "managed_sandbox" ADD COLUMN IF NOT EXISTS "ttl_minutes" INTEGER NOT NULL DEFAULT 120;
