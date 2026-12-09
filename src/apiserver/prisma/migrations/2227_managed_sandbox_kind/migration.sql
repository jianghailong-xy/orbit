DO $$ BEGIN
  CREATE TYPE managed_sandbox_kind AS ENUM ('LINUX', 'ANDROID');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE managed_sandbox
  ADD COLUMN IF NOT EXISTS kind managed_sandbox_kind NOT NULL DEFAULT 'LINUX',
  ADD COLUMN IF NOT EXISTS android_profile TEXT,
  ALTER COLUMN pvc_name DROP NOT NULL;

DO $$ BEGIN
  ALTER TABLE managed_sandbox ADD CONSTRAINT managed_sandbox_kind_shape CHECK (
    (kind = 'LINUX' AND android_profile IS NULL AND pvc_name IS NOT NULL)
    OR (kind = 'ANDROID' AND android_profile IS NOT NULL AND android_profile IN ('api36-phone', 'api36-tablet')
        AND pvc_name IS NULL AND disk_gib = 0 AND reserved_disk_gib = 0 AND reserved_attachments = 0 AND NOT seed_requested)
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
