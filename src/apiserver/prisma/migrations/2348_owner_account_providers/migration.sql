-- 2348: an account owns provider keys, pools and account secrets. One of the ten that move every "owner_id" key
-- from "user" to "account": 2344's header says how, what it locks and how it is rolled back.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"model_provider"'::regclass AND conname = 'model_provider_owner_id_account_fkey');
      ALTER TABLE "model_provider" ADD CONSTRAINT "model_provider_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "codex_rate_limit_reset_operation" ADD CONSTRAINT "codex_rate_limit_reset_operation_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "provider_pool" ADD CONSTRAINT "provider_pool_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "account_secret" ADD CONSTRAINT "account_secret_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "account_health" ADD CONSTRAINT "account_health_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2348: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2348_owner_account_providers) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "model_provider" VALIDATE CONSTRAINT "model_provider_owner_id_account_fkey";
ALTER TABLE "codex_rate_limit_reset_operation" VALIDATE CONSTRAINT "codex_rate_limit_reset_operation_owner_id_account_fkey";
ALTER TABLE "provider_pool" VALIDATE CONSTRAINT "provider_pool_owner_id_account_fkey";
ALTER TABLE "account_secret" VALIDATE CONSTRAINT "account_secret_owner_id_account_fkey";
ALTER TABLE "account_health" VALIDATE CONSTRAINT "account_health_owner_id_account_fkey";
RESET statement_timeout;
RESET lock_timeout;
COMMIT;

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "model_provider", "codex_rate_limit_reset_operation", "provider_pool", "account_secret",
        "account_health", "user" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "model_provider" DROP CONSTRAINT "model_provider_owner_id_fkey";
      ALTER TABLE "model_provider" RENAME CONSTRAINT "model_provider_owner_id_account_fkey" TO "model_provider_owner_id_fkey";
      ALTER TABLE "codex_rate_limit_reset_operation" DROP CONSTRAINT "codex_rate_limit_reset_operation_owner_id_fkey";
      ALTER TABLE "codex_rate_limit_reset_operation" RENAME CONSTRAINT "codex_rate_limit_reset_operation_owner_id_account_fkey" TO "codex_rate_limit_reset_operation_owner_id_fkey";
      ALTER TABLE "provider_pool" DROP CONSTRAINT "provider_pool_owner_id_fkey";
      ALTER TABLE "provider_pool" RENAME CONSTRAINT "provider_pool_owner_id_account_fkey" TO "provider_pool_owner_id_fkey";
      ALTER TABLE "account_secret" DROP CONSTRAINT "account_secret_owner_id_fkey";
      ALTER TABLE "account_secret" RENAME CONSTRAINT "account_secret_owner_id_account_fkey" TO "account_secret_owner_id_fkey";
      ALTER TABLE "account_health" DROP CONSTRAINT "account_health_owner_id_fkey";
      ALTER TABLE "account_health" RENAME CONSTRAINT "account_health_owner_id_account_fkey" TO "account_health_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2348: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2348_owner_account_providers) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
