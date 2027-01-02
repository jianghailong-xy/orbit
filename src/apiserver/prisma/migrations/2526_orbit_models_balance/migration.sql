-- 2526: Orbit models paid from the balance (docs/orbit-models-design.md §6.2, §7).
--
-- WHAT IT ADDS
-- ------------
--   billing_entry_kind MODEL  a day's use of Orbit models that the balance paid for. It names no period: `through` is the
--                             moment the account's use is charged through, and (billing_account_id, currency, through) is
--                             unique among such entries, so two charges cannot both be written through one moment.
--   billing_account           models_paid (paying for Orbit models from the balance, off), models_limit_micros (the most they
--                             may cost in a period, in the account's currency; required while paying is on),
--                             models_continue (going on with Orbit models when the account's own quota runs out, off) and
--                             models_raised_at (when an owner last turned paying on or raised the limit, which lets a task
--                             that waits on either try again).
--
-- Nothing reads or writes any of them unless both ORBIT_BILLING_ENABLED and ORBIT_MODELS_ENABLED are on, but for the entries
-- of use already paid for, which ORBIT_BILLING_ENABLED alone writes.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema until a MODEL entry is written, and its Prisma client cannot read one:
-- turn ORBIT_BILLING_ENABLED off before going back past this release once models have been paid from a balance.
--
-- LOCKS
-- -----
-- No row is written. ACCESS EXCLUSIVE on "billing_account" and "billing_entry", for columns with constant defaults, a CHECK
-- that is replaced NOT VALID and a unique index over the entries, which are none until billing is turned on; asked for
-- 100 ms at a time and given back when one is not free, up to 100 tries 1 s apart (as 2501). The CHECK is then validated
-- under SHARE UPDATE EXCLUSIVE, which blocks no reader or writer. No statement names the value MODEL, which cannot be used
-- in the transaction that adds it.

ALTER TYPE "billing_entry_kind" ADD VALUE IF NOT EXISTS 'MODEL';

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "billing_account"
        ADD COLUMN IF NOT EXISTS "models_paid" BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "models_limit_micros" BIGINT,
        ADD COLUMN IF NOT EXISTS "models_continue" BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "models_raised_at" TIMESTAMPTZ(3),
        DROP CONSTRAINT IF EXISTS "billing_account_models_chk",
        ADD CONSTRAINT "billing_account_models_chk" CHECK (
          ("models_limit_micros" IS NULL OR "models_limit_micros" > 0)
          AND (NOT "models_paid" OR "models_limit_micros" IS NOT NULL));

      ALTER TABLE "billing_entry"
        DROP CONSTRAINT IF EXISTS "billing_entry_cause_chk",
        -- A CHARGE names its period and the moment, and a MODEL entry the moment alone; nobody made either. A CHARGE of 0
        -- says that a day was done.
        ADD CONSTRAINT "billing_entry_cause_chk" CHECK (
          CASE
            WHEN "kind" = 'CHARGE'
              THEN "period_id" IS NOT NULL AND "through" IS NOT NULL AND "reason" IS NULL AND "actor_id" IS NULL
            WHEN "kind" IN ('GRANT', 'ADJUSTMENT')
              THEN "period_id" IS NULL AND "through" IS NULL AND "amount_micros" <> 0 AND ("kind" <> 'GRANT' OR "amount_micros" > 0)
            ELSE "period_id" IS NULL AND "through" IS NOT NULL AND "amount_micros" <> 0 AND "reason" IS NULL AND "actor_id" IS NULL
          END) NOT VALID;
      CREATE UNIQUE INDEX IF NOT EXISTS "billing_entry_models_through_key"
        ON "billing_entry"("billing_account_id", "currency", "through") WHERE "period_id" IS NULL AND "through" IS NOT NULL;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2526: "billing_account" or "billing_entry" was not free in 100 tries. Nothing was changed but the new entry kind. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2526_orbit_models_balance) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

ALTER TABLE "billing_entry" VALIDATE CONSTRAINT "billing_entry_cause_chk";
