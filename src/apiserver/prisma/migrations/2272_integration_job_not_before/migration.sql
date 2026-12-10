-- 2272: backoff timestamp for automatic retries of integration jobs whose check was killed by the OS
-- (ERROR / CHECK_KILLED, e.g. SIGKILL / OOM). A QUEUED job with `not_before_at` in the future is
-- skipped by claimOne until `not_before_at <= now()`, without holding the serial slot for other tasks.
-- NULL means claim immediately (all existing and non-backed-off jobs).
--
-- Catalog-only additive column; no table rewrite, no row written, idempotent.

ALTER TABLE "project_integration_job"
  ADD COLUMN IF NOT EXISTS "not_before_at" TIMESTAMPTZ(3);
