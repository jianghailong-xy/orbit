-- 2548: registered self-managed machine limit on Free while billing is on (HomePage.tsx #pricing: "Up to 2 registered").
--
-- WHAT IT ADDS
-- ------------
--   billing_limit_record  widens `billing_limit_record_said_chk` so `asked` may also say `REGISTERED_RUNNER`
--                         when a 3rd+ self-managed runner registration on Free is recorded under `ORBIT_BILLING_LIMITS=record`.
--
-- Nothing writes this while ORBIT_BILLING_ENABLED is off.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: the CHECK only widens.
--
-- LOCKS
-- -----
-- No row is written. ACCESS EXCLUSIVE on "billing_limit_record" while its CHECK is replaced NOT VALID; asked for 100 ms
-- at a time and given back when not free, up to 100 tries 1 s apart (as 2503). Validated under SHARE UPDATE EXCLUSIVE.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "billing_limit_record"
        DROP CONSTRAINT IF EXISTS "billing_limit_record_said_chk",
        ADD CONSTRAINT "billing_limit_record_said_chk" CHECK (
          "asked" IN ('SANDBOX', 'MORE_TIME', 'SERVICE', 'CLOUD_MACHINE', 'REGISTERED_RUNNER')
          AND "outcome" IN ('HELD', 'REFUSED', 'WARNED', 'WARNED_3D', 'STOPPED')
          AND "reason" IN ('RUNNING', 'CORE_HOURS', 'BALANCE_EMPTY', 'SPEND_CAP', 'MEMBER_CAP', 'OVER_PLAN', 'PLAN_NOT_STARTED')) NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2548: "billing_limit_record" was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2548_billing_registered_runner_limit) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

ALTER TABLE "billing_limit_record" VALIDATE CONSTRAINT "billing_limit_record_said_chk";
