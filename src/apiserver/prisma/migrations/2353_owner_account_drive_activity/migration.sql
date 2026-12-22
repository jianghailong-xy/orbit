-- 2353: an account owns Drive syncs, chat changes, moves and usage. One of the ten that move every "owner_id" key
-- from "user" to "account": 2344's header says how, what it locks and how it is rolled back.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"drive_sync"'::regclass AND conname = 'drive_sync_owner_id_account_fkey');
      ALTER TABLE "drive_sync" ADD CONSTRAINT "drive_sync_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_chat_change_group" ADD CONSTRAINT "drive_chat_change_group_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_chat_change" ADD CONSTRAINT "drive_chat_change_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_chat_held_change" ADD CONSTRAINT "drive_chat_held_change_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_chat_question" ADD CONSTRAINT "drive_chat_question_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_move" ADD CONSTRAINT "drive_move_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_usage" ADD CONSTRAINT "drive_usage_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2353: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2353_owner_account_drive_activity) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "drive_sync" VALIDATE CONSTRAINT "drive_sync_owner_id_account_fkey";
ALTER TABLE "drive_chat_change_group" VALIDATE CONSTRAINT "drive_chat_change_group_owner_id_account_fkey";
ALTER TABLE "drive_chat_change" VALIDATE CONSTRAINT "drive_chat_change_owner_id_account_fkey";
ALTER TABLE "drive_chat_held_change" VALIDATE CONSTRAINT "drive_chat_held_change_owner_id_account_fkey";
ALTER TABLE "drive_chat_question" VALIDATE CONSTRAINT "drive_chat_question_owner_id_account_fkey";
ALTER TABLE "drive_move" VALIDATE CONSTRAINT "drive_move_owner_id_account_fkey";
ALTER TABLE "drive_usage" VALIDATE CONSTRAINT "drive_usage_owner_id_account_fkey";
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
      LOCK TABLE "drive_sync", "drive_chat_change_group", "drive_chat_change", "drive_chat_held_change",
        "drive_chat_question", "drive_move", "drive_usage", "user" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "drive_sync" DROP CONSTRAINT "drive_sync_owner_id_fkey";
      ALTER TABLE "drive_sync" RENAME CONSTRAINT "drive_sync_owner_id_account_fkey" TO "drive_sync_owner_id_fkey";
      ALTER TABLE "drive_chat_change_group" DROP CONSTRAINT "drive_chat_change_group_owner_id_fkey";
      ALTER TABLE "drive_chat_change_group" RENAME CONSTRAINT "drive_chat_change_group_owner_id_account_fkey" TO "drive_chat_change_group_owner_id_fkey";
      ALTER TABLE "drive_chat_change" DROP CONSTRAINT "drive_chat_change_owner_id_fkey";
      ALTER TABLE "drive_chat_change" RENAME CONSTRAINT "drive_chat_change_owner_id_account_fkey" TO "drive_chat_change_owner_id_fkey";
      ALTER TABLE "drive_chat_held_change" DROP CONSTRAINT "drive_chat_held_change_owner_id_fkey";
      ALTER TABLE "drive_chat_held_change" RENAME CONSTRAINT "drive_chat_held_change_owner_id_account_fkey" TO "drive_chat_held_change_owner_id_fkey";
      ALTER TABLE "drive_chat_question" DROP CONSTRAINT "drive_chat_question_owner_id_fkey";
      ALTER TABLE "drive_chat_question" RENAME CONSTRAINT "drive_chat_question_owner_id_account_fkey" TO "drive_chat_question_owner_id_fkey";
      ALTER TABLE "drive_move" DROP CONSTRAINT "drive_move_owner_id_fkey";
      ALTER TABLE "drive_move" RENAME CONSTRAINT "drive_move_owner_id_account_fkey" TO "drive_move_owner_id_fkey";
      ALTER TABLE "drive_usage" DROP CONSTRAINT "drive_usage_owner_id_fkey";
      ALTER TABLE "drive_usage" RENAME CONSTRAINT "drive_usage_owner_id_account_fkey" TO "drive_usage_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2353: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2353_owner_account_drive_activity) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
