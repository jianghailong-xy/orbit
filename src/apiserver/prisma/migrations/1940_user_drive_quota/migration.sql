-- 1940: an account's own Drive quota (docs/mocks/drive-account-quota, owner OK 2026-12-01: D1 B, D2 A).
--
-- An administrator sets it on Admin → Users. Neither column set: the account follows the instance default,
-- ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES, or has no limit when that is unset. drive_quota_bytes set: that many bytes.
-- drive_quota_unlimited: no limit, whatever the default says. Never both.
ALTER TABLE "user"
  ADD COLUMN "drive_quota_bytes" BIGINT,
  ADD COLUMN "drive_quota_unlimited" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "user_drive_quota_chk"
    CHECK ((drive_quota_bytes IS NULL OR drive_quota_bytes > 0) AND NOT (drive_quota_unlimited AND drive_quota_bytes IS NOT NULL));
