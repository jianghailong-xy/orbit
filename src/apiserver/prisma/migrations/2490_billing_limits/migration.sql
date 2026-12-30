-- 2490: the limits of a plan (docs/account-balance-design.md §5).
--
-- WHAT IT ADDS
-- ------------
--   managed_sandbox.allowance_hold  may also say BALANCE_EMPTY and SPEND_CAP: extra usage has nothing left to pay for it, or
--                     has reached the account's cap.
--   billing_limit_record  what a limit would have held or refused while limits are only recorded, one row for each decision.
--                     It goes with its account.
--
-- Nothing writes either while ORBIT_BILLING_ENABLED is off.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it does not know the table, and the CHECK only widens. It holds a
-- sandbox that says BALANCE_EMPTY or SPEND_CAP by its own reasons on its next pass.
--
-- LOCKS
-- -----
-- No row is written. SHARE ROW EXCLUSIVE on "account" for the foreign key, and ACCESS EXCLUSIVE on "managed_sandbox" while
-- its CHECK is replaced NOT VALID; both asked for 100 ms at a time and given back when one is not free, up to 100 tries 1 s
-- apart (as 2488). The CHECK is then validated under SHARE UPDATE EXCLUSIVE, which blocks no reader or writer.
DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      CREATE TABLE IF NOT EXISTS "billing_limit_record" (
        "id"                  UUID NOT NULL,
        "account_id"          UUID NOT NULL,
        "asked"               TEXT NOT NULL,
        "sandbox_id"          UUID,
        "service_id"          UUID,
        "outcome"             TEXT NOT NULL,
        "reason"              TEXT NOT NULL,
        "cpu"                 INTEGER NOT NULL,
        "needed_millicore_ms" BIGINT,
        "left_millicore_ms"   BIGINT,
        "created_at"          TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "billing_limit_record_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "billing_limit_record_said_chk" CHECK (
          "asked" IN ('SANDBOX', 'MORE_TIME', 'SERVICE') AND "outcome" IN ('HELD', 'REFUSED')
          AND "reason" IN ('RUNNING', 'CORE_HOURS', 'BALANCE_EMPTY', 'SPEND_CAP', 'MEMBER_CAP', 'OVER_PLAN')),
        CONSTRAINT "billing_limit_record_account_id_fkey" FOREIGN KEY ("account_id")
          REFERENCES "account"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE INDEX IF NOT EXISTS "billing_limit_record_account_id_created_at_idx"
        ON "billing_limit_record"("account_id", "created_at");

      ALTER TABLE "managed_sandbox"
        DROP CONSTRAINT IF EXISTS "managed_sandbox_allowance_hold_chk",
        ADD CONSTRAINT "managed_sandbox_allowance_hold_chk"
          CHECK ("allowance_hold" IS NULL OR ("state" = 'QUEUED'
            AND "allowance_hold" IN ('RUNNING', 'CORE_HOURS', 'BALANCE_EMPTY', 'SPEND_CAP', 'MEMBER_CAP', 'PLAN_NOT_STARTED'))) NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2490: "account" or "managed_sandbox" was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2490_billing_limits) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

ALTER TABLE "managed_sandbox" VALIDATE CONSTRAINT "managed_sandbox_allowance_hold_chk";
