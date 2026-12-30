-- 2452 — Hosted services: the folders an App keeps, its previous release, and the clone a deploy returns to
-- (docs/cloud-services-design.md §9.7).

ALTER TABLE "managed_service"
  ADD COLUMN "folders" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "target_release_id" UUID,
  ADD COLUMN "previous_release_id" UUID,
  ADD COLUMN "snapshot_pvc_name" TEXT,
  ADD COLUMN "snapshot_ready_at" TIMESTAMPTZ(3),
  ADD COLUMN "retired_pvc_names" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "returned_from_release_id" UUID;

ALTER TABLE "managed_service_release"
  ADD COLUMN "folders" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "root_dir" TEXT NOT NULL DEFAULT 'rootfs',
  ADD COLUMN "code_from_id" UUID;

-- A release already on its volume stays at rootfs/. One not there yet gets a root of its own, so that a partial or
-- older rootfs/ is never taken for it.
UPDATE "managed_service_release"
SET "root_dir" = 'releases/' || "id"
WHERE "filesystem_ready_at" IS NULL AND "live_at" IS NULL;

UPDATE "managed_service" AS s
SET "target_release_id" = (
  SELECT r."id" FROM "managed_service_release" AS r
  WHERE r."service_id" = s."id" ORDER BY r."sequence" DESC LIMIT 1
);

-- Until now a deploy removed the only root filesystem, so a release that was replaced has none to return to.
UPDATE "managed_service"
SET "current_release_id" = NULL
WHERE "current_release_id" IS DISTINCT FROM "target_release_id";
