-- 2522 — Orbit models: the free credit, and what pays for each request (docs/orbit-models-design.md §6.1, §6.4).
--
-- WHAT IT ADDS
-- ============
--   `orbit_model_credit` — the free credit a person accepted, once each: the primary key is the person, whose personal
--   account has the same id, so two acceptances at once leave one row and a team can have none. The amount is whole
--   millionths of the currency. Erasing the person deletes it.
--
--   `orbit_model_usage.paid_from` — CREDIT or BALANCE, so that use paid from the balance is never counted against the free
--   credit or the server's daily limit on free use. The default CREDIT is what every earlier request ran on.
--
--   `orbit_model_usage.held_deepseek_cost` — the most a held request can cost Orbit at DeepSeek, in millionths of a dollar:
--   what an open hold adds to the day's free use.
--
-- LOCKS
-- =====
-- The columns take ACCESS EXCLUSIVE on `orbit_model_usage` and the foreign key SHARE ROW EXCLUSIVE on `user`, each for a
-- moment: constant defaults rewrite no row, and the checks read a table that is still small. All are asked for in short
-- tries, as 2521 asks for its own. Every statement can run twice.
--
-- BACKWARD COMPATIBLE
-- ===================
-- A new table, and two columns with defaults that nothing older reads or writes.

DO $$
DECLARE attempt INTEGER := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      CREATE TABLE IF NOT EXISTS "orbit_model_credit" (
        "user_id"     UUID NOT NULL,
        "currency"    TEXT NOT NULL,
        "amount"      BIGINT NOT NULL,
        "accepted_at" TIMESTAMPTZ(3) NOT NULL,
        "ends_at"     TIMESTAMPTZ(3) NOT NULL,
        CONSTRAINT "orbit_model_credit_pkey" PRIMARY KEY ("user_id"),
        CONSTRAINT "orbit_model_credit_currency_check" CHECK ("currency" IN ('USD', 'CNY')),
        CONSTRAINT "orbit_model_credit_amount_check" CHECK ("amount" > 0),
        CONSTRAINT "orbit_model_credit_user_id_fkey" FOREIGN KEY ("user_id")
          REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION
      );
      ALTER TABLE "orbit_model_usage"
        ADD COLUMN IF NOT EXISTS "paid_from" TEXT NOT NULL DEFAULT 'CREDIT'
          CONSTRAINT "orbit_model_usage_paid_from_check" CHECK ("paid_from" IN ('CREDIT', 'BALANCE')),
        ADD COLUMN IF NOT EXISTS "held_deepseek_cost" BIGINT NOT NULL DEFAULT 0
          CONSTRAINT "orbit_model_usage_held_deepseek_cost_check" CHECK ("held_deepseek_cost" >= 0);
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      attempt := attempt + 1;
      IF attempt >= 600 THEN RAISE; END IF;
      PERFORM pg_sleep(0.1);
    END;
  END LOOP;
END $$;
