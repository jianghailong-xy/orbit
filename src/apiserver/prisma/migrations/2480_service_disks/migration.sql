-- 2480 — Hosted services: the folders an image declares, a disk of a chosen size, and its free space
-- (docs/cloud-services-design.md §9.11). Every existing app keeps its disk and its folders as they are.

-- The largest disk one app may have, in GiB. Null: no limit.
ALTER TABLE "service_deployment_setting"
  ADD COLUMN "largest_disk_gib" INTEGER DEFAULT 32;

ALTER TABLE "managed_service"
  -- What the supervisor last said of the disk: { usedBytes, totalBytes, at, folders: { name: bytes } | null }.
  ADD COLUMN "disk_usage" JSONB,
  -- Since when the disk is nearly full, and when the owner was told of it. Both end once there is room again.
  ADD COLUMN "disk_low_since" TIMESTAMPTZ(3),
  ADD COLUMN "disk_low_notice_at" TIMESTAMPTZ(3);

-- The image's VOLUME paths, for an app made from the sandbox. Null for a sandbox from before this.
ALTER TABLE "managed_sandbox"
  ADD COLUMN "image_volumes" JSONB;
