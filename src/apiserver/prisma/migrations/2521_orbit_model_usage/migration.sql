-- 2521 — Orbit models: hold, settle and usage record per request (docs/orbit-models-design.md §5.3, §6.4).
--
-- WHAT IT ADDS
-- ============
--   `orbit_model_usage` — one row per model request sent through /api/gw/models: account, person, session, model,
--   state (HELD, SETTLED, RELEASED), currency, the prices used at hold time, estimated input tokens, lowered
--   max_tokens held, reported tokens, amount held, amount charged, DeepSeek's cost at the hour it ran (peak or
--   off-peak), and when it was sent, expires, expired (distinguishing TTL expiry after a crash from a hold released
--   by its own request) and ended. All prices and amounts are whole millionths of the currency in BIGINT.
--
--   All three foreign keys use ON DELETE SET NULL: deleting a session leaves its usage rows behind so they can still
--   be charged to the account; erasing an account clears account_id, user_id and session_id so no row names the erased
--   account while keeping anonymized daily charges and DeepSeek costs.
--
-- LOCKS
-- =====
-- The foreign keys take SHARE ROW EXCLUSIVE on `account`, `user` and `session`, each for a moment. All are asked for
-- in short tries, as 2520 asks for its own, so no request queues behind a wait for a long transaction. The table is
-- new and empty. Every statement can run twice.
--
-- BACKWARD COMPATIBLE
-- ===================
-- A new table that nothing older reads or writes.

DO $$
DECLARE attempt INTEGER := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      CREATE TABLE IF NOT EXISTS "orbit_model_usage" (
        "id"                     UUID NOT NULL,
        "account_id"             UUID,
        "user_id"                UUID,
        "session_id"             UUID,
        "model"                  TEXT NOT NULL,
        "state"                  TEXT NOT NULL,
        "currency"               TEXT NOT NULL,
        "cached_input_price"     BIGINT NOT NULL,
        "input_price"            BIGINT NOT NULL,
        "output_price"           BIGINT NOT NULL,
        "estimated_input_tokens" BIGINT NOT NULL,
        "held_max_tokens"        INTEGER NOT NULL,
        "cached_input_tokens"    BIGINT NOT NULL DEFAULT 0,
        "input_tokens"           BIGINT NOT NULL DEFAULT 0,
        "output_tokens"          BIGINT NOT NULL DEFAULT 0,
        "held_amount"            BIGINT NOT NULL,
        "charged_amount"         BIGINT NOT NULL DEFAULT 0,
        "deepseek_cost"          BIGINT NOT NULL DEFAULT 0,
        "peak"                   BOOLEAN NOT NULL DEFAULT FALSE,
        "sent_at"                TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "hold_expires_at"        TIMESTAMPTZ(3) NOT NULL,
        "expired_at"             TIMESTAMPTZ(3),
        "ended_at"               TIMESTAMPTZ(3),
        CONSTRAINT "orbit_model_usage_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "orbit_model_usage_state_check" CHECK ("state" IN ('HELD', 'SETTLED', 'RELEASED')),
        CONSTRAINT "orbit_model_usage_expired_state_check" CHECK ("expired_at" IS NULL OR "state" = 'RELEASED'),
        CONSTRAINT "orbit_model_usage_currency_check" CHECK ("currency" IN ('USD', 'CNY')),
        CONSTRAINT "orbit_model_usage_amounts_non_negative" CHECK (
          "cached_input_price" >= 0 AND "input_price" >= 0 AND "output_price" >= 0
          AND "estimated_input_tokens" >= 0 AND "held_max_tokens" >= 1
          AND "cached_input_tokens" >= 0 AND "input_tokens" >= 0 AND "output_tokens" >= 0
          AND "held_amount" >= 0 AND "charged_amount" >= 0 AND "deepseek_cost" >= 0
        ),
        CONSTRAINT "orbit_model_usage_account_id_fkey" FOREIGN KEY ("account_id")
          REFERENCES "account"("id") ON DELETE SET NULL ON UPDATE NO ACTION,
        CONSTRAINT "orbit_model_usage_user_id_fkey" FOREIGN KEY ("user_id")
          REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE NO ACTION,
        CONSTRAINT "orbit_model_usage_session_id_fkey" FOREIGN KEY ("session_id")
          REFERENCES "session"("id") ON DELETE SET NULL ON UPDATE NO ACTION
      );
      CREATE INDEX IF NOT EXISTS "orbit_model_usage_account_id_state_idx" ON "orbit_model_usage"("account_id", "state");
      CREATE INDEX IF NOT EXISTS "orbit_model_usage_user_id_idx" ON "orbit_model_usage"("user_id");
      CREATE INDEX IF NOT EXISTS "orbit_model_usage_session_id_idx" ON "orbit_model_usage"("session_id");
      CREATE INDEX IF NOT EXISTS "orbit_model_usage_hold_expires_at_idx" ON "orbit_model_usage"("hold_expires_at") WHERE "state" = 'HELD';
      CREATE INDEX IF NOT EXISTS "orbit_model_usage_sent_at_idx" ON "orbit_model_usage"("sent_at");
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      attempt := attempt + 1;
      IF attempt >= 600 THEN RAISE; END IF;
      PERFORM pg_sleep(0.1);
    END;
  END LOOP;
END $$;
