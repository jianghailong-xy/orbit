-- 2201 — a create at the kept limit recycles (docs/sandbox-design.md §5, §6; the owner's decision of 2026-12-04).
--
-- An account keeps at most 1000 sandboxes, running and stopped. A create at that limit is no longer refused: in its
-- own transaction, under the account's lock, it purges the account's oldest stopped sandbox and then writes the new
-- row. `managed_sandbox_purge_reason` gains RECYCLED for that purge, on the sandbox's row and on its PURGED line of
-- history (`managed_sandbox_event`).
--
-- The statement can run twice. No existing row, column or constraint is altered.

-- AlterEnum
ALTER TYPE "managed_sandbox_purge_reason" ADD VALUE IF NOT EXISTS 'RECYCLED';
