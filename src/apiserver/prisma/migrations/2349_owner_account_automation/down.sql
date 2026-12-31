-- Reverses 2349: the same three steps, back to "user", as 2344's down.sql. Not read by Prisma; re-runnable.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM "account" WHERE "kind" = 'TEAM') THEN
    RAISE EXCEPTION '2349 down: a TEAM account exists, and no user has its id: nothing was changed';
  END IF;
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"watch"'::regclass AND conname = 'watch_owner_user_fkey');
      ALTER TABLE "watch" ADD CONSTRAINT "watch_owner_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "owner_request_secret" ADD CONSTRAINT "owner_request_secret_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "schedule_change_request" ADD CONSTRAINT "schedule_change_request_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "schedule" ADD CONSTRAINT "schedule_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "condition" ADD CONSTRAINT "condition_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2349 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "watch" VALIDATE CONSTRAINT "watch_owner_user_fkey";
ALTER TABLE "owner_request" VALIDATE CONSTRAINT "owner_request_owner_id_user_fkey";
ALTER TABLE "owner_request_secret" VALIDATE CONSTRAINT "owner_request_secret_owner_id_user_fkey";
ALTER TABLE "schedule_change_request" VALIDATE CONSTRAINT "schedule_change_request_owner_id_user_fkey";
ALTER TABLE "schedule" VALIDATE CONSTRAINT "schedule_owner_id_user_fkey";
ALTER TABLE "condition" VALIDATE CONSTRAINT "condition_owner_id_user_fkey";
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
      LOCK TABLE "watch", "owner_request", "owner_request_secret", "schedule_change_request", "schedule",
        "condition", "account" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "watch" DROP CONSTRAINT "watch_owner_fkey";
      ALTER TABLE "watch" RENAME CONSTRAINT "watch_owner_user_fkey" TO "watch_owner_fkey";
      ALTER TABLE "owner_request" DROP CONSTRAINT "owner_request_owner_id_fkey";
      ALTER TABLE "owner_request" RENAME CONSTRAINT "owner_request_owner_id_user_fkey" TO "owner_request_owner_id_fkey";
      ALTER TABLE "owner_request_secret" DROP CONSTRAINT "owner_request_secret_owner_id_fkey";
      ALTER TABLE "owner_request_secret" RENAME CONSTRAINT "owner_request_secret_owner_id_user_fkey" TO "owner_request_secret_owner_id_fkey";
      ALTER TABLE "schedule_change_request" DROP CONSTRAINT "schedule_change_request_owner_id_fkey";
      ALTER TABLE "schedule_change_request" RENAME CONSTRAINT "schedule_change_request_owner_id_user_fkey" TO "schedule_change_request_owner_id_fkey";
      ALTER TABLE "schedule" DROP CONSTRAINT "schedule_owner_id_fkey";
      ALTER TABLE "schedule" RENAME CONSTRAINT "schedule_owner_id_user_fkey" TO "schedule_owner_id_fkey";
      ALTER TABLE "condition" DROP CONSTRAINT "condition_owner_id_fkey";
      ALTER TABLE "condition" RENAME CONSTRAINT "condition_owner_id_user_fkey" TO "condition_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2349 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
