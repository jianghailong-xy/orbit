-- 2448 — Hosted service recovery, health and owner notices (docs/cloud-services-design.md §9.1, Recovery).

CREATE TYPE "managed_service_health" AS ENUM ('HEALTHY', 'UNHEALTHY');

ALTER TABLE "managed_service"
  ADD COLUMN "pod_ip" TEXT,
  ADD COLUMN "health" "managed_service_health",
  ADD COLUMN "health_detail" TEXT,
  ADD COLUMN "health_checked_at" TIMESTAMPTZ(3),
  ADD COLUMN "unhealthy_since" TIMESTAMPTZ(3),
  ADD COLUMN "unhealthy_notice_at" TIMESTAMPTZ(3),
  ADD COLUMN "stop_notice_at" TIMESTAMPTZ(3),
  ADD COLUMN "next_retry_at" TIMESTAMPTZ(3),
  ADD COLUMN "retry_attempt" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "crash_loops" INTEGER NOT NULL DEFAULT 0;

-- A stop from before this migration is old news: no notice for it.
UPDATE "managed_service"
SET "stop_notice_at" = CURRENT_TIMESTAMP
WHERE "state" IN ('STOPPING', 'STOPPED', 'FAILED', 'CRASH_LOOP', 'DELETED');

-- A crash loop of a release that was live is retried from now on, as a new one is.
UPDATE "managed_service" AS s
SET "next_retry_at" = CURRENT_TIMESTAMP + INTERVAL '10 minutes', "crash_loops" = 1
WHERE s."state" = 'CRASH_LOOP'
  AND s."deleted_at" IS NULL
  AND (
    SELECT r."live_at" FROM "managed_service_release" AS r
    WHERE r."service_id" = s."id" ORDER BY r."sequence" DESC LIMIT 1
  ) IS NOT NULL;
