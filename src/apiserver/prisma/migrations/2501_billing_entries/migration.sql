-- 2501: the changes to an account's balance (docs/account-balance-design.md §4, §6.1).
--
-- WHAT IT ADDS
-- ------------
--   billing_entry             one row for each amount granted, charged or adjusted. The balance is their sum and is stored
--                             nowhere. (billing_account_id, period_id, through) is unique, so a period is charged through a
--                             moment once. period_id has no foreign key: a period is never deleted.
--   billing_entry_append_only a trigger that refuses a delete of an entry, and an update of anything but its reason and its
--                             actor, which are cleared when the account, or the administrator who acted, is erased.
--   billing_period.closed_at  when the period's last charge was written.
--
-- Nothing reads or writes any of them while ORBIT_BILLING_ENABLED is off, but for the erasure of an account.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it does not know the table or the column.
--
-- LOCKS
-- -----
-- No row is written. SHARE ROW EXCLUSIVE on "user" and "billing_account" for the foreign keys, and ACCESS EXCLUSIVE on
-- "billing_period" for a nullable column without a default; asked for 100 ms at a time and given back when one is not free,
-- up to 100 tries 1 s apart (as 2500).

CREATE OR REPLACE FUNCTION "billing_entry_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW."id", NEW."billing_account_id", NEW."kind", NEW."amount_micros", NEW."currency", NEW."period_id", NEW."through", NEW."created_at")
         IS NOT DISTINCT FROM
         (OLD."id", OLD."billing_account_id", OLD."kind", OLD."amount_micros", OLD."currency", OLD."period_id", OLD."through", OLD."created_at")
     AND (NEW."reason" IS NULL OR NEW."reason" IS NOT DISTINCT FROM OLD."reason")
     AND (NEW."actor_id" IS NULL OR NEW."actor_id" IS NOT DISTINCT FROM OLD."actor_id") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'BILLING_ENTRY_APPEND_ONLY: entry % cannot be changed or deleted; write another one', OLD."id";
END $$;

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      IF to_regtype('billing_entry_kind') IS NULL THEN
        CREATE TYPE "billing_entry_kind" AS ENUM ('GRANT', 'CHARGE', 'ADJUSTMENT');
      END IF;

      CREATE TABLE IF NOT EXISTS "billing_entry" (
        "id"                 UUID NOT NULL,
        "billing_account_id" UUID NOT NULL,
        "kind"               "billing_entry_kind" NOT NULL,
        "amount_micros"      BIGINT NOT NULL,
        "currency"           "billing_currency" NOT NULL,
        "period_id"          UUID,
        "through"            TIMESTAMPTZ(3),
        "reason"             TEXT,
        "actor_id"           UUID,
        "created_at"         TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "billing_entry_pkey" PRIMARY KEY ("id"),
        -- A charge names its period and the moment, and nobody made it. A charge of 0 says that a day was done.
        CONSTRAINT "billing_entry_cause_chk" CHECK (
          CASE WHEN "kind" = 'CHARGE'
            THEN "period_id" IS NOT NULL AND "through" IS NOT NULL AND "reason" IS NULL AND "actor_id" IS NULL
            ELSE "period_id" IS NULL AND "through" IS NULL AND "amount_micros" <> 0 AND ("kind" <> 'GRANT' OR "amount_micros" > 0)
          END),
        CONSTRAINT "billing_entry_billing_account_id_fkey" FOREIGN KEY ("billing_account_id")
          REFERENCES "billing_account"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
        CONSTRAINT "billing_entry_actor_id_fkey" FOREIGN KEY ("actor_id")
          REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "billing_entry_billing_account_id_period_id_through_key"
        ON "billing_entry"("billing_account_id", "period_id", "through");
      CREATE INDEX IF NOT EXISTS "billing_entry_actor_id_idx" ON "billing_entry"("actor_id");
      CREATE OR REPLACE TRIGGER "billing_entry_append_only" BEFORE UPDATE OR DELETE ON "billing_entry"
        FOR EACH ROW EXECUTE FUNCTION "billing_entry_append_only"();

      ALTER TABLE "billing_period" ADD COLUMN IF NOT EXISTS "closed_at" TIMESTAMPTZ(3);
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2501: "user", "billing_account" or "billing_period" was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2501_billing_entries) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
