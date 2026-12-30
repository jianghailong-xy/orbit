-- 2421: a macOS sandbox's profile, its Mac and its row shape (docs/macos-sandbox-plan.md §4).
--
-- Adds the nullable macos_profile and mac_host, and replaces 2262's managed_sandbox_kind_shape. The LINUX, ANDROID and
-- WINDOWS branches are 2262's, each now also without the two new columns. The new branch:
--   MACOS    a curated macOS profile, no other kind's profile, no PVC, no disk or attachment reservation. A seed is
--            allowed. mac_host names the host channel its machine is on: null until one is chosen, and again while the
--            sandbox waits for room.
-- Every row written before this has both columns null, so it meets the new CHECK unchanged. Dropping and re-adding the
-- constraint makes a second run a no-op.
ALTER TABLE managed_sandbox ADD COLUMN IF NOT EXISTS macos_profile TEXT;
ALTER TABLE managed_sandbox ADD COLUMN IF NOT EXISTS mac_host TEXT;

ALTER TABLE managed_sandbox DROP CONSTRAINT IF EXISTS managed_sandbox_kind_shape;
ALTER TABLE managed_sandbox ADD CONSTRAINT managed_sandbox_kind_shape CHECK (
  (kind = 'LINUX' AND android_profile IS NULL AND windows_profile IS NULL AND macos_profile IS NULL AND mac_host IS NULL AND pvc_name IS NOT NULL)
  OR (kind = 'ANDROID' AND android_profile IS NOT NULL AND android_profile IN ('api36-phone', 'api36-tablet') AND windows_profile IS NULL
      AND macos_profile IS NULL AND mac_host IS NULL
      AND pvc_name IS NULL AND disk_gib = 0 AND reserved_disk_gib = 0 AND reserved_attachments = 0 AND NOT seed_requested)
  OR (kind = 'WINDOWS' AND windows_profile IS NOT NULL AND windows_profile IN ('win2025-dev', 'win11-dev') AND android_profile IS NULL
      AND macos_profile IS NULL AND mac_host IS NULL
      AND pvc_name IS NULL AND disk_gib = 0 AND reserved_disk_gib = 0 AND reserved_attachments = 0)
  OR (kind = 'MACOS' AND macos_profile IS NOT NULL AND macos_profile IN ('macos26-dev') AND android_profile IS NULL AND windows_profile IS NULL
      AND pvc_name IS NULL AND disk_gib = 0 AND reserved_disk_gib = 0 AND reserved_attachments = 0)
);
