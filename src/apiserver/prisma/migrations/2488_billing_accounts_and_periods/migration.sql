-- 2488: how an account is billed, and the periods of its paid plans (docs/account-balance-design.md §3, §6.1).
--
-- WHAT IT ADDS
-- ------------
--   billing_account   one per account that has had a plan: its currency, and the most extra usage may cost in each period.
--                     Erasing the account clears account_id and leaves the row, which then names nobody.
--   billing_period    one period of a paid plan, with the terms it was sold on. (billing_account_id, starts_at) is unique,
--                     so a renewal that runs twice makes one period.
--   managed_sandbox.allowance_hold  may also say PLAN_NOT_STARTED: the team has no paid period.
--
-- Nothing reads the two tables, or writes the new hold, while ORBIT_BILLING_ENABLED is off.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it does not know the tables, and the CHECK only widens.
--
-- LOCKS
-- -----
-- No row is written. SHARE ROW EXCLUSIVE on "account" for the foreign key, and ACCESS EXCLUSIVE on "managed_sandbox" while
-- its CHECK is replaced NOT VALID; both asked for 100 ms at a time and given back when one is not free, up to 100 tries 1 s
-- apart (as 2433). The CHECK is then validated under SHARE UPDATE EXCLUSIVE, which blocks no reader or writer.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      IF to_regtype('billing_currency') IS NULL THEN
        CREATE TYPE "billing_currency" AS ENUM ('USD', 'CNY');
      END IF;

      CREATE TABLE IF NOT EXISTS "billing_account" (
        "id"               UUID NOT NULL,
        "account_id"       UUID,
        "currency"         "billing_currency" NOT NULL,
        "spend_cap_micros" BIGINT,
        "created_at"       TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "billing_account_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "billing_account_spend_cap_chk" CHECK ("spend_cap_micros" >= 0),
        CONSTRAINT "billing_account_account_id_fkey" FOREIGN KEY ("account_id")
          REFERENCES "account"("id") ON DELETE SET NULL ON UPDATE CASCADE
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "billing_account_account_id_key" ON "billing_account"("account_id");

      CREATE TABLE IF NOT EXISTS "billing_period" (
        "id"                     UUID NOT NULL,
        "billing_account_id"     UUID NOT NULL,
        "starts_at"              TIMESTAMPTZ(3) NOT NULL,
        "ends_at"                TIMESTAMPTZ(3) NOT NULL,
        "anchor_day"             INTEGER NOT NULL,
        "plan"                   "account_plan" NOT NULL,
        "seats"                  INTEGER,
        "next_seats"             INTEGER,
        "included_millicore_ms"  BIGINT NOT NULL,
        "currency"               "billing_currency" NOT NULL,
        "price_micros"           BIGINT NOT NULL,
        "core_hour_price_micros" BIGINT NOT NULL,
        "renews"                 BOOLEAN NOT NULL,
        "created_at"             TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "billing_period_pkey" PRIMARY KEY ("id"),
        -- A TEAM period has seats and no other has; a plan ended the moment it started leaves an empty period.
        CONSTRAINT "billing_period_terms_chk" CHECK (
          "ends_at" >= "starts_at" AND "anchor_day" BETWEEN 1 AND 31
          AND ("plan" = 'TEAM') = ("seats" IS NOT NULL) AND ("seats" IS NULL OR "seats" > 0)
          AND ("next_seats" IS NULL OR ("seats" IS NOT NULL AND "next_seats" > 0 AND "next_seats" < "seats"))
          AND "included_millicore_ms" >= 0 AND "price_micros" >= 0 AND "core_hour_price_micros" > 0),
        CONSTRAINT "billing_period_billing_account_id_fkey" FOREIGN KEY ("billing_account_id")
          REFERENCES "billing_account"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "billing_period_billing_account_id_starts_at_key"
        ON "billing_period"("billing_account_id", "starts_at");

      ALTER TABLE "managed_sandbox"
        DROP CONSTRAINT IF EXISTS "managed_sandbox_allowance_hold_chk",
        ADD CONSTRAINT "managed_sandbox_allowance_hold_chk"
          CHECK ("allowance_hold" IS NULL OR ("state" = 'QUEUED'
            AND "allowance_hold" IN ('RUNNING', 'CORE_HOURS', 'MEMBER_CAP', 'PLAN_NOT_STARTED'))) NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2488: "account" or "managed_sandbox" was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2488_billing_accounts_and_periods) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

ALTER TABLE "managed_sandbox" VALIDATE CONSTRAINT "managed_sandbox_allowance_hold_chk";
