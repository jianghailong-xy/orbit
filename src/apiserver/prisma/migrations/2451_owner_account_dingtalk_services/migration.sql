-- 2451: an account owns DingTalk apps, hosted services, hosted service secrets and preview route auth codes.
-- Moves the four account-owning foreign keys that main added in 2379/2422, 2412 and 2445 from "user" to "account",
-- using the same three-step shape as 2344 to 2353, 2382 and 2449. 2344's header says how, what it locks and how it
-- is rolled back.
--
-- Foreign keys moved:
--   dingtalk_app.owner_id                     ON DELETE CASCADE  ON UPDATE CASCADE
--   managed_sandbox_route_auth_code.user_id   ON DELETE CASCADE  ON UPDATE CASCADE
--   managed_service.account_id                ON DELETE RESTRICT ON UPDATE CASCADE
--   managed_service_secret.owner_id           ON DELETE CASCADE  ON UPDATE CASCADE
--
-- No row is written or backfilled: all four columns are NOT NULL, and every personal user's id is their PERSONAL
-- account's id (2342). Deleting a personal user still cascades or refuses identically because 2342's trigger deletes
-- the user's PERSONAL account, and these keys act on that. A team account has no row in "user", so these keys had to
-- point at "account" before a team could own a DingTalk app, a hosted service, its secrets or a preview auth code.
--
-- LOCKS
-- -----
-- 1. Adding: SHARE ROW EXCLUSIVE on the four tables and "account". Writes wait; reads and row locks do not.
-- 2. Validating: SHARE UPDATE EXCLUSIVE on each table scanned, ROW SHARE on "account". No read or write waits.
-- 3. Swapping: ACCESS EXCLUSIVE on the four tables, then on "user", for catalog changes only.
-- Steps 1 and 3 wait at most 100 ms per lock attempt, release all locks on contention, and retry after 1 s up to
-- 100 times. Each COMMIT ends a step and releases its locks.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2451: on 2026-12-27 the highest number on any local or remote ref was 2450. Safe to run twice, including after a
-- failure at any step.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"dingtalk_app"'::regclass AND conname = 'dingtalk_app_owner_id_account_fkey');
      ALTER TABLE "dingtalk_app" ADD CONSTRAINT "dingtalk_app_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "managed_sandbox_route_auth_code" ADD CONSTRAINT "managed_sandbox_route_auth_code_user_id_account_fkey" FOREIGN KEY ("user_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "managed_service" ADD CONSTRAINT "managed_service_account_id_account_fkey" FOREIGN KEY ("account_id")
        REFERENCES "account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "managed_service_secret" ADD CONSTRAINT "managed_service_secret_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2451: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2451_owner_account_dingtalk_services) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "dingtalk_app" VALIDATE CONSTRAINT "dingtalk_app_owner_id_account_fkey";
ALTER TABLE "managed_sandbox_route_auth_code" VALIDATE CONSTRAINT "managed_sandbox_route_auth_code_user_id_account_fkey";
ALTER TABLE "managed_service" VALIDATE CONSTRAINT "managed_service_account_id_account_fkey";
ALTER TABLE "managed_service_secret" VALIDATE CONSTRAINT "managed_service_secret_owner_id_account_fkey";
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
      LOCK TABLE "dingtalk_app", "managed_sandbox_route_auth_code", "managed_service", "managed_service_secret", "user"
        IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "dingtalk_app" DROP CONSTRAINT "dingtalk_app_owner_id_fkey";
      ALTER TABLE "dingtalk_app" RENAME CONSTRAINT "dingtalk_app_owner_id_account_fkey" TO "dingtalk_app_owner_id_fkey";
      ALTER TABLE "managed_sandbox_route_auth_code" DROP CONSTRAINT "managed_sandbox_route_auth_code_user_id_fkey";
      ALTER TABLE "managed_sandbox_route_auth_code" RENAME CONSTRAINT "managed_sandbox_route_auth_code_user_id_account_fkey" TO "managed_sandbox_route_auth_code_user_id_fkey";
      ALTER TABLE "managed_service" DROP CONSTRAINT "managed_service_account_id_fkey";
      ALTER TABLE "managed_service" RENAME CONSTRAINT "managed_service_account_id_account_fkey" TO "managed_service_account_id_fkey";
      ALTER TABLE "managed_service_secret" DROP CONSTRAINT "managed_service_secret_owner_id_fkey";
      ALTER TABLE "managed_service_secret" RENAME CONSTRAINT "managed_service_secret_owner_id_account_fkey" TO "managed_service_secret_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2451: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2451_owner_account_dingtalk_services) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
