-- 2261: the WINDOWS sandbox kind (docs/windows-sandbox-design.md §3).
--
-- Only the enum value. PostgreSQL cannot use a value in the transaction that adds it, so the column and the row-shape
-- CHECK that name 'WINDOWS' are 2262's. IF NOT EXISTS makes a second run a no-op.
ALTER TYPE managed_sandbox_kind ADD VALUE IF NOT EXISTS 'WINDOWS';
