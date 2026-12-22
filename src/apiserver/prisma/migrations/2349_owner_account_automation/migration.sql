-- 2349: an account owns watches, schedules, conditions and owner requests. One of the ten that move every "owner_id" key
-- from "user" to "account": 2344's header says how, what it locks and how it is rolled back.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"watch"'::regclass AND conname = 'watch_owner_account_fkey');
      ALTER TABLE "watch" ADD CONSTRAINT "watch_owner_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "owner_request_secret" ADD CONSTRAINT "owner_request_secret_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "schedule_change_request" ADD CONSTRAINT "schedule_change_request_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "schedule" ADD CONSTRAINT "schedule_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "condition" ADD CONSTRAINT "condition_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2349: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2349_owner_account_automation) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "watch" VALIDATE CONSTRAINT "watch_owner_account_fkey";
ALTER TABLE "owner_request" VALIDATE CONSTRAINT "owner_request_owner_id_account_fkey";
ALTER TABLE "owner_request_secret" VALIDATE CONSTRAINT "owner_request_secret_owner_id_account_fkey";
ALTER TABLE "schedule_change_request" VALIDATE CONSTRAINT "schedule_change_request_owner_id_account_fkey";
ALTER TABLE "schedule" VALIDATE CONSTRAINT "schedule_owner_id_account_fkey";
ALTER TABLE "condition" VALIDATE CONSTRAINT "condition_owner_id_account_fkey";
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
        "condition", "user" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "watch" DROP CONSTRAINT "watch_owner_fkey";
      ALTER TABLE "watch" RENAME CONSTRAINT "watch_owner_account_fkey" TO "watch_owner_fkey";
      ALTER TABLE "owner_request" DROP CONSTRAINT "owner_request_owner_id_fkey";
      ALTER TABLE "owner_request" RENAME CONSTRAINT "owner_request_owner_id_account_fkey" TO "owner_request_owner_id_fkey";
      ALTER TABLE "owner_request_secret" DROP CONSTRAINT "owner_request_secret_owner_id_fkey";
      ALTER TABLE "owner_request_secret" RENAME CONSTRAINT "owner_request_secret_owner_id_account_fkey" TO "owner_request_secret_owner_id_fkey";
      ALTER TABLE "schedule_change_request" DROP CONSTRAINT "schedule_change_request_owner_id_fkey";
      ALTER TABLE "schedule_change_request" RENAME CONSTRAINT "schedule_change_request_owner_id_account_fkey" TO "schedule_change_request_owner_id_fkey";
      ALTER TABLE "schedule" DROP CONSTRAINT "schedule_owner_id_fkey";
      ALTER TABLE "schedule" RENAME CONSTRAINT "schedule_owner_id_account_fkey" TO "schedule_owner_id_fkey";
      ALTER TABLE "condition" DROP CONSTRAINT "condition_owner_id_fkey";
      ALTER TABLE "condition" RENAME CONSTRAINT "condition_owner_id_account_fkey" TO "condition_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2349: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2349_owner_account_automation) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
