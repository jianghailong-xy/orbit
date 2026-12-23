-- 2346: an account owns sessions, their tags, folders, attachments and merge receipts. One of the ten that move every "owner_id" key
-- from "user" to "account": 2344's header says how, what it locks and how it is rolled back.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"session_tag"'::regclass AND conname = 'session_tag_owner_id_account_fkey');
      ALTER TABLE "session_tag" ADD CONSTRAINT "session_tag_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "attachment" ADD CONSTRAINT "attachment_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "session" ADD CONSTRAINT "session_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "session_merge_receipt" ADD CONSTRAINT "session_merge_receipt_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "session_folder" ADD CONSTRAINT "session_folder_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2346: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2346_owner_account_sessions) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "session_tag" VALIDATE CONSTRAINT "session_tag_owner_id_account_fkey";
ALTER TABLE "attachment" VALIDATE CONSTRAINT "attachment_owner_id_account_fkey";
ALTER TABLE "session" VALIDATE CONSTRAINT "session_owner_id_account_fkey";
ALTER TABLE "session_merge_receipt" VALIDATE CONSTRAINT "session_merge_receipt_owner_id_account_fkey";
ALTER TABLE "session_folder" VALIDATE CONSTRAINT "session_folder_owner_id_account_fkey";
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
      LOCK TABLE "session_tag", "attachment", "session", "session_merge_receipt", "session_folder", "user" IN ACCESS
        EXCLUSIVE MODE;
      ALTER TABLE "session_tag" DROP CONSTRAINT "session_tag_owner_id_fkey";
      ALTER TABLE "session_tag" RENAME CONSTRAINT "session_tag_owner_id_account_fkey" TO "session_tag_owner_id_fkey";
      ALTER TABLE "attachment" DROP CONSTRAINT "attachment_owner_id_fkey";
      ALTER TABLE "attachment" RENAME CONSTRAINT "attachment_owner_id_account_fkey" TO "attachment_owner_id_fkey";
      ALTER TABLE "session" DROP CONSTRAINT "session_owner_id_fkey";
      ALTER TABLE "session" RENAME CONSTRAINT "session_owner_id_account_fkey" TO "session_owner_id_fkey";
      ALTER TABLE "session_merge_receipt" DROP CONSTRAINT "session_merge_receipt_owner_id_fkey";
      ALTER TABLE "session_merge_receipt" RENAME CONSTRAINT "session_merge_receipt_owner_id_account_fkey" TO "session_merge_receipt_owner_id_fkey";
      ALTER TABLE "session_folder" DROP CONSTRAINT "session_folder_owner_id_fkey";
      ALTER TABLE "session_folder" RENAME CONSTRAINT "session_folder_owner_id_account_fkey" TO "session_folder_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2346: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2346_owner_account_sessions) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
