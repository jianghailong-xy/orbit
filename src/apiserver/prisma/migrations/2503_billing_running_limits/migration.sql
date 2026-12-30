-- 2503: warning and stopping running sandboxes, hosted services and unstarted-team Cloud Machines (docs/account-balance-design.md §5).
--
-- WHAT IT ADDS
-- ------------
--   managed_sandbox_stop_reason  PLAN_LIMIT and PLAN_NOT_STARTED.
--   managed_service_stop_reason  PLAN_LIMIT and PLAN_NOT_STARTED.
--   billing_limit_state          one row per account once a sweep has warned or recorded a stop for its running compute,
--                                so each crossing of 3 days, 30 minutes or zero fires once until what is left rises above
--                                that mark again. It goes with its account.
--   billing_limit_record         gains runner_id (for a team's Cloud Machine while limits are only recorded) and widens
--                                its CHECK to CLOUD_MACHINE, WARNED, WARNED_3D, STOPPED and PLAN_NOT_STARTED.
--
-- Nothing writes these while ORBIT_BILLING_ENABLED is off.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it does not know billing_limit_state or runner_id, the enum values
-- are never written until the new sweeps run, and the CHECK only widens.
--
-- LOCKS
-- -----
-- No row is written. SHARE ROW EXCLUSIVE on "account" for the foreign key, and ACCESS EXCLUSIVE on "billing_limit_record"
-- (empty until billing is turned on) while runner_id is added and its CHECK is replaced NOT VALID; asked for 100 ms at a
-- time and given back when not free, up to 100 tries 1 s apart (as 2502). The CHECK is then validated under SHARE UPDATE
-- EXCLUSIVE, which blocks no reader or writer.

ALTER TYPE "managed_sandbox_stop_reason" ADD VALUE IF NOT EXISTS 'PLAN_LIMIT';
ALTER TYPE "managed_sandbox_stop_reason" ADD VALUE IF NOT EXISTS 'PLAN_NOT_STARTED';
ALTER TYPE "managed_service_stop_reason" ADD VALUE IF NOT EXISTS 'PLAN_LIMIT';
ALTER TYPE "managed_service_stop_reason" ADD VALUE IF NOT EXISTS 'PLAN_NOT_STARTED';

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      CREATE TABLE IF NOT EXISTS "billing_limit_state" (
        "account_id"                    UUID NOT NULL,
        "sandbox_warned_at"             TIMESTAMPTZ(3),
        "sandbox_warned_cpu"            INTEGER,
        "sandbox_stopped_at"            TIMESTAMPTZ(3),
        "sandbox_recorded_warned_at"    TIMESTAMPTZ(3),
        "sandbox_recorded_warned_cpu"   INTEGER,
        "sandbox_recorded_stopped_at"   TIMESTAMPTZ(3),
        "service_warned_3d_at"          TIMESTAMPTZ(3),
        "service_warned_3d_cpu"         INTEGER,
        "service_warned_30m_at"         TIMESTAMPTZ(3),
        "service_warned_30m_cpu"        INTEGER,
        "service_stopped_at"            TIMESTAMPTZ(3),
        "service_recorded_warned_3d_at" TIMESTAMPTZ(3),
        "service_recorded_warned_3d_cpu" INTEGER,
        "service_recorded_warned_30m_at" TIMESTAMPTZ(3),
        "service_recorded_warned_30m_cpu" INTEGER,
        "service_recorded_stopped_at"   TIMESTAMPTZ(3),
        "machine_stopped_at"            TIMESTAMPTZ(3),
        CONSTRAINT "billing_limit_state_pkey" PRIMARY KEY ("account_id"),
        CONSTRAINT "billing_limit_state_account_id_fkey" FOREIGN KEY ("account_id")
          REFERENCES "account"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );

      ALTER TABLE "billing_limit_record"
        ADD COLUMN IF NOT EXISTS "runner_id" UUID,
        DROP CONSTRAINT IF EXISTS "billing_limit_record_said_chk",
        ADD CONSTRAINT "billing_limit_record_said_chk" CHECK (
          "asked" IN ('SANDBOX', 'MORE_TIME', 'SERVICE', 'CLOUD_MACHINE')
          AND "outcome" IN ('HELD', 'REFUSED', 'WARNED', 'WARNED_3D', 'STOPPED')
          AND "reason" IN ('RUNNING', 'CORE_HOURS', 'BALANCE_EMPTY', 'SPEND_CAP', 'MEMBER_CAP', 'OVER_PLAN', 'PLAN_NOT_STARTED')) NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2503: "account" or "billing_limit_record" was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2503_billing_running_limits) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

ALTER TABLE "billing_limit_record" VALIDATE CONSTRAINT "billing_limit_record_said_chk";
