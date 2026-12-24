-- 2420: the MACOS sandbox kind (docs/macos-sandbox-plan.md §4).
--
-- Only the enum value. PostgreSQL cannot use a value in the transaction that adds it, so the columns and the row-shape
-- CHECK that name 'MACOS' are 2421's. IF NOT EXISTS makes a second run a no-op.
ALTER TYPE managed_sandbox_kind ADD VALUE IF NOT EXISTS 'MACOS';
