-- Start anyway: a person lets one session that has never run start below its runner's Keep Free floor.
--
-- session.disk_floor_waived_at: when its owner pressed Start anyway on the Low disk space hold. While it is set the
-- claim's Keep Free gate (common/runner-disk-gate.ts sessionDiskHoldSql) does not hold the session. The gate only
-- ever holds a session's first run (started_at IS NULL), so the waiver is spent the moment that run is claimed.
--
-- Additive only: existing sessions NULL, no index, no row written. Every statement can run twice.

ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "disk_floor_waived_at" TIMESTAMPTZ(3);
