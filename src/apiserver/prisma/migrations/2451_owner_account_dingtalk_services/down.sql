-- Reverses 2451: the same three steps, back to "user", as 2344's and 2449's down.sql. Not read by Prisma; re-runnable.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM "account" WHERE "kind" = 'TEAM') THEN
    RAISE EXCEPTION '2451 down: a TEAM account exists, and no user has its id: nothing was changed';
  END IF;
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"dingtalk_app"'::regclass AND conname = 'dingtalk_app_owner_id_user_fkey');
      ALTER TABLE "dingtalk_app" ADD CONSTRAINT "dingtalk_app_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "managed_sandbox_route_auth_code" ADD CONSTRAINT "managed_sandbox_route_auth_code_user_id_user_fkey" FOREIGN KEY ("user_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "managed_service" ADD CONSTRAINT "managed_service_account_id_user_fkey" FOREIGN KEY ("account_id")
        REFERENCES "user" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "managed_service_secret" ADD CONSTRAINT "managed_service_secret_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2451 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "dingtalk_app" VALIDATE CONSTRAINT "dingtalk_app_owner_id_user_fkey";
ALTER TABLE "managed_sandbox_route_auth_code" VALIDATE CONSTRAINT "managed_sandbox_route_auth_code_user_id_user_fkey";
ALTER TABLE "managed_service" VALIDATE CONSTRAINT "managed_service_account_id_user_fkey";
ALTER TABLE "managed_service_secret" VALIDATE CONSTRAINT "managed_service_secret_owner_id_user_fkey";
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
      LOCK TABLE "dingtalk_app", "managed_sandbox_route_auth_code", "managed_service", "managed_service_secret", "account"
        IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "dingtalk_app" DROP CONSTRAINT "dingtalk_app_owner_id_fkey";
      ALTER TABLE "dingtalk_app" RENAME CONSTRAINT "dingtalk_app_owner_id_user_fkey" TO "dingtalk_app_owner_id_fkey";
      ALTER TABLE "managed_sandbox_route_auth_code" DROP CONSTRAINT "managed_sandbox_route_auth_code_user_id_fkey";
      ALTER TABLE "managed_sandbox_route_auth_code" RENAME CONSTRAINT "managed_sandbox_route_auth_code_user_id_user_fkey" TO "managed_sandbox_route_auth_code_user_id_fkey";
      ALTER TABLE "managed_service" DROP CONSTRAINT "managed_service_account_id_fkey";
      ALTER TABLE "managed_service" RENAME CONSTRAINT "managed_service_account_id_user_fkey" TO "managed_service_account_id_fkey";
      ALTER TABLE "managed_service_secret" DROP CONSTRAINT "managed_service_secret_owner_id_fkey";
      ALTER TABLE "managed_service_secret" RENAME CONSTRAINT "managed_service_secret_owner_id_user_fkey" TO "managed_service_secret_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2451 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
