-- 2447 — Admin -> Services deployment settings (docs/cloud-services-design.md §6).
--
-- Holds the administrator's caps for hosted services: largest CPU per service (millicores) and
-- max services per account. Absent row uses the design defaults (2 cores, 3 services per account);
-- explicit NULL means no limit beyond the namespace ResourceQuota.

CREATE TABLE IF NOT EXISTS "service_deployment_setting" (
  "id" SMALLINT NOT NULL DEFAULT 1,
  "largest_cpu_millis" INTEGER DEFAULT 2000,
  "max_services_per_account" INTEGER DEFAULT 3,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_by_id" UUID,
  CONSTRAINT "service_deployment_setting_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "service_deployment_setting_singleton_chk" CHECK ("id" = 1),
  CONSTRAINT "service_deployment_setting_cpu_chk" CHECK ("largest_cpu_millis" IS NULL OR ("largest_cpu_millis" >= 250 AND "largest_cpu_millis" % 250 = 0)),
  CONSTRAINT "service_deployment_setting_cap_chk" CHECK ("max_services_per_account" IS NULL OR "max_services_per_account" >= 1)
);
