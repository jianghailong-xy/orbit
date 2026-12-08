-- 2262: a Windows sandbox's profile and its row shape (docs/windows-sandbox-design.md §3).
--
-- Adds the nullable windows_profile and replaces 2227's managed_sandbox_kind_shape with three branches:
--   LINUX    as before (a PVC, no profile), and no Windows profile;
--   ANDROID  as before (a curated profile, no PVC, no disk, no seed), and no Windows profile;
--   WINDOWS  a curated Windows profile, no Android profile, no PVC, no disk or attachment reservation. A seed is allowed.
-- Every row written before this has a null windows_profile, so the Linux and Android rows meet the new CHECK unchanged.
-- Dropping and re-adding the constraint makes a second run a no-op.
ALTER TABLE managed_sandbox ADD COLUMN IF NOT EXISTS windows_profile TEXT;

ALTER TABLE managed_sandbox DROP CONSTRAINT IF EXISTS managed_sandbox_kind_shape;
ALTER TABLE managed_sandbox ADD CONSTRAINT managed_sandbox_kind_shape CHECK (
  (kind = 'LINUX' AND android_profile IS NULL AND windows_profile IS NULL AND pvc_name IS NOT NULL)
  OR (kind = 'ANDROID' AND android_profile IS NOT NULL AND android_profile IN ('api36-phone', 'api36-tablet') AND windows_profile IS NULL
      AND pvc_name IS NULL AND disk_gib = 0 AND reserved_disk_gib = 0 AND reserved_attachments = 0 AND NOT seed_requested)
  OR (kind = 'WINDOWS' AND windows_profile IS NOT NULL AND windows_profile IN ('win2025-dev', 'win11-dev') AND android_profile IS NULL
      AND pvc_name IS NULL AND disk_gib = 0 AND reserved_disk_gib = 0 AND reserved_attachments = 0)
);
