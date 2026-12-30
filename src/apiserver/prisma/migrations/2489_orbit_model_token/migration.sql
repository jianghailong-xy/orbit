-- 2489 — Orbit models: the session token of /api/gw/models (docs/orbit-models-design.md §5.1, §5.2).
--
-- WHAT IT ADDS
-- ============
--   `orbit_model_token` — what a session on Orbit models is given in place of a key, following `key_gateway_token`
--   (0611): bound to one session, person and account, and any of the three deleted takes it along. Only `token_hash`
--   (SHA-256) is stored. A table of its own, because `key_gateway_token` requires a `model_provider` row and Orbit's
--   key is in none.
--
--   `account.orbit_models_user_id` — the random id DeepSeek is given for the account, so that one account's prompts are
--   never served from another's cache. Nullable with no default: no row is rewritten, and the gateway fills it at the
--   account's first request.
--
-- LOCKS
-- =====
-- The foreign keys take SHARE ROW EXCLUSIVE on `session`, `account` and `user`, and the column ACCESS EXCLUSIVE on
-- `account`, each for a moment. All are asked for in short tries, as 2486 asks for its own, so that no request queues
-- behind a wait for a long transaction. The table is new and empty. Every statement can run twice.
--
-- BACKWARD COMPATIBLE
-- ===================
-- A new table and a nullable column that nothing older reads or writes.

DO $$
DECLARE attempt INTEGER := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "account" ADD COLUMN IF NOT EXISTS "orbit_models_user_id" UUID;
      CREATE TABLE IF NOT EXISTS "orbit_model_token" (
        "id"         UUID NOT NULL,
        "token_hash" TEXT NOT NULL,
        "session_id" UUID NOT NULL,
        "account_id" UUID NOT NULL,
        "user_id"    UUID NOT NULL,
        "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "expires_at" TIMESTAMPTZ(3) NOT NULL,
        CONSTRAINT "orbit_model_token_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "orbit_model_token_session_id_fkey" FOREIGN KEY ("session_id")
          REFERENCES "session"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
        CONSTRAINT "orbit_model_token_account_id_fkey" FOREIGN KEY ("account_id")
          REFERENCES "account"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
        CONSTRAINT "orbit_model_token_user_id_fkey" FOREIGN KEY ("user_id")
          REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "orbit_model_token_token_hash_key" ON "orbit_model_token"("token_hash");
      CREATE INDEX IF NOT EXISTS "orbit_model_token_session_id_idx" ON "orbit_model_token"("session_id");
      CREATE INDEX IF NOT EXISTS "orbit_model_token_account_id_idx" ON "orbit_model_token"("account_id");
      CREATE INDEX IF NOT EXISTS "orbit_model_token_user_id_idx" ON "orbit_model_token"("user_id");
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      attempt := attempt + 1;
      IF attempt >= 600 THEN RAISE; END IF;
      PERFORM pg_sleep(0.1);
    END;
  END LOOP;
END $$;
