-- Reverses 2346: the same three steps, back to "user", as 2344's down.sql. Not read by Prisma; re-runnable.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM "account" WHERE "kind" = 'TEAM') THEN
    RAISE EXCEPTION '2346 down: a TEAM account exists, and no user has its id: nothing was changed';
  END IF;
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"session_tag"'::regclass AND conname = 'session_tag_owner_id_user_fkey');
      ALTER TABLE "session_tag" ADD CONSTRAINT "session_tag_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "attachment" ADD CONSTRAINT "attachment_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "session" ADD CONSTRAINT "session_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "session_merge_receipt" ADD CONSTRAINT "session_merge_receipt_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "session_folder" ADD CONSTRAINT "session_folder_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2346 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "session_tag" VALIDATE CONSTRAINT "session_tag_owner_id_user_fkey";
ALTER TABLE "attachment" VALIDATE CONSTRAINT "attachment_owner_id_user_fkey";
ALTER TABLE "session" VALIDATE CONSTRAINT "session_owner_id_user_fkey";
ALTER TABLE "session_merge_receipt" VALIDATE CONSTRAINT "session_merge_receipt_owner_id_user_fkey";
ALTER TABLE "session_folder" VALIDATE CONSTRAINT "session_folder_owner_id_user_fkey";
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
      LOCK TABLE "session_tag", "attachment", "session", "session_merge_receipt", "session_folder", "account" IN
        ACCESS EXCLUSIVE MODE;
      ALTER TABLE "session_tag" DROP CONSTRAINT "session_tag_owner_id_fkey";
      ALTER TABLE "session_tag" RENAME CONSTRAINT "session_tag_owner_id_user_fkey" TO "session_tag_owner_id_fkey";
      ALTER TABLE "attachment" DROP CONSTRAINT "attachment_owner_id_fkey";
      ALTER TABLE "attachment" RENAME CONSTRAINT "attachment_owner_id_user_fkey" TO "attachment_owner_id_fkey";
      ALTER TABLE "session" DROP CONSTRAINT "session_owner_id_fkey";
      ALTER TABLE "session" RENAME CONSTRAINT "session_owner_id_user_fkey" TO "session_owner_id_fkey";
      ALTER TABLE "session_merge_receipt" DROP CONSTRAINT "session_merge_receipt_owner_id_fkey";
      ALTER TABLE "session_merge_receipt" RENAME CONSTRAINT "session_merge_receipt_owner_id_user_fkey" TO "session_merge_receipt_owner_id_fkey";
      ALTER TABLE "session_folder" DROP CONSTRAINT "session_folder_owner_id_fkey";
      ALTER TABLE "session_folder" RENAME CONSTRAINT "session_folder_owner_id_user_fkey" TO "session_folder_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2346 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
