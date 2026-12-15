-- 2305 — add CANCELLED to managed_sandbox_state (docs/sandbox-design.md §6, §16.4; owner decision 2026-12-14).
--
-- Deliberate stops before a sandbox's first run end CANCELLED instead of FAILED, with nothing kept and stopReason
-- recorded. Kept separate from 2306_managed_sandbox_cancelled_backfill because PostgreSQL forbids using a newly added
-- enum value in the same transaction that added it.

ALTER TYPE "managed_sandbox_state" ADD VALUE IF NOT EXISTS 'CANCELLED';
