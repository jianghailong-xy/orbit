-- 2273 — Track when a managed runner's current data volume was confirmed initialized.
--
-- Additive, catalog-only nullable timestamp on `managed_runner`: set when a generation reaches
-- READY and cleared on `switchVolume`, `PVC_RESTORED`, explicit retry, or a startup failure of a
-- Pod created without `init-volume`, so waking Pods on already-initialized volumes can safely omit
-- the root `private-volume-directories` (`init-volume`) initContainer.

ALTER TABLE "managed_runner"
  ADD COLUMN IF NOT EXISTS "volume_initialized_at" TIMESTAMPTZ(3);
