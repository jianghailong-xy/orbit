-- 2474 — supervised preview start command on `managed_sandbox_route`.
--
-- WHAT IT ADDS
-- ============
--   `start_command` — optional shell command the apiserver starts via `ctl configure-service` when the
--     preview route is exposed and again on each wake when routes are restored. Stored as plain text
--     and shown to the owner; never logged.
--   `start_cwd` — optional absolute working directory inside the sandbox for `start_command` (`/work`
--     by default when null).
--   `start_failure` — why `start_command` failed to start on the run named by `peer_run_started_at`
--     (while `peer_public_key` is null), so the preview reports `FAILED` rather than `LIVE`.
--   `start_claim_id` / `start_claim_until` — lease token and expiry for the single start attempt
--     currently in progress on this run, across apiserver processes, so `reconcile`, `restore`,
--     and concurrent `expose` calls never restart or tear down another caller's in-flight start.
--
-- LOCKS
-- =====
-- Five nullable columns without defaults: metadata-only catalog lock, no table rewrite.
-- Safe to run twice (`IF NOT EXISTS`).
--
-- BACKWARD COMPATIBLE
-- ===================
-- Older apiservers and older runners omit `command` and `cwd`; existing routes keep all five null.

ALTER TABLE "managed_sandbox_route"
  ADD COLUMN IF NOT EXISTS "start_command" TEXT,
  ADD COLUMN IF NOT EXISTS "start_cwd" TEXT,
  ADD COLUMN IF NOT EXISTS "start_failure" TEXT,
  ADD COLUMN IF NOT EXISTS "start_claim_id" TEXT,
  ADD COLUMN IF NOT EXISTS "start_claim_until" TIMESTAMPTZ(3);
