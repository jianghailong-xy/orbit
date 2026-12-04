-- 2202 — the largest sandbox is an administrator's setting (docs/sandbox-design.md §5; the owner's decision of
-- 2026-12-04).
--
-- A sandbox's memory now follows its CPU, and neither the profile nor the code holds a CPU or memory ceiling. What
-- one sandbox may ask for at most is "Largest sandbox (CPU cores)" in Admin → Sandboxes:
--
--   sandbox_deployment_setting   at most one row (id = 1). `largest_cpu_millis` is that limit in millicores; NULL is
--                                no limit. No row is the default, 16 cores, so a deployment that never set it
--                                reads as 16.
--
-- WHO WRITES IT. managed-runners/sandbox-admin-setting.ts, for PUT /api/admin/sandboxes, an administrator's only.
-- Admission (managed-sandbox-capacity.ts) reads it in the transaction of every create and wake.
--
-- No foreign key, trigger, function or type; no existing table, row or column is touched. Every statement can run
-- twice: CREATE TABLE IF NOT EXISTS, and each CHECK inside a `duplicate_object` guard.

CREATE TABLE IF NOT EXISTS "sandbox_deployment_setting" (
  "id"                 SMALLINT NOT NULL DEFAULT 1,
  "largest_cpu_millis" INTEGER,
  "updated_at"         TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- The administrator who set it. An id rather than a foreign key, so deleting that account writes nothing here.
  "updated_by_id"      UUID,
  CONSTRAINT "sandbox_deployment_setting_pkey" PRIMARY KEY ("id")
);

-- One row: the deployment has one largest sandbox.
DO $$ BEGIN
  ALTER TABLE "sandbox_deployment_setting" ADD CONSTRAINT "sandbox_deployment_setting_one_row_chk" CHECK ("id" = 1);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A limit is a CPU a sandbox can ask for: a positive whole number of half cores.
DO $$ BEGIN
  ALTER TABLE "sandbox_deployment_setting" ADD CONSTRAINT "sandbox_deployment_setting_largest_chk"
    CHECK ("largest_cpu_millis" IS NULL OR ("largest_cpu_millis" >= 500 AND "largest_cpu_millis" % 500 = 0));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
