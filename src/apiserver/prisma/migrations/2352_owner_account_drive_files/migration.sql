-- 2352: an account owns Drive files, their versions and the Trash. One of the ten that move every "owner_id" key
-- from "user" to "account": 2344's header says how, what it locks and how it is rolled back.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"drive_version_chunk"'::regclass AND conname = 'drive_version_chunk_owner_id_account_fkey');
      ALTER TABLE "drive_version_chunk" ADD CONSTRAINT "drive_version_chunk_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_staging" ADD CONSTRAINT "drive_staging_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_trash_group" ADD CONSTRAINT "drive_trash_group_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_entry" ADD CONSTRAINT "drive_entry_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_version" ADD CONSTRAINT "drive_version_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_change" ADD CONSTRAINT "drive_change_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_mount_credential" ADD CONSTRAINT "drive_mount_credential_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "drive_removed_entry" ADD CONSTRAINT "drive_removed_entry_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2352: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2352_owner_account_drive_files) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "drive_version_chunk" VALIDATE CONSTRAINT "drive_version_chunk_owner_id_account_fkey";
ALTER TABLE "drive_staging" VALIDATE CONSTRAINT "drive_staging_owner_id_account_fkey";
ALTER TABLE "drive_trash_group" VALIDATE CONSTRAINT "drive_trash_group_owner_id_account_fkey";
ALTER TABLE "drive_entry" VALIDATE CONSTRAINT "drive_entry_owner_id_account_fkey";
ALTER TABLE "drive_version" VALIDATE CONSTRAINT "drive_version_owner_id_account_fkey";
ALTER TABLE "drive_change" VALIDATE CONSTRAINT "drive_change_owner_id_account_fkey";
ALTER TABLE "drive_mount_credential" VALIDATE CONSTRAINT "drive_mount_credential_owner_id_account_fkey";
ALTER TABLE "drive_removed_entry" VALIDATE CONSTRAINT "drive_removed_entry_owner_id_account_fkey";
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
      LOCK TABLE "drive_version_chunk", "drive_staging", "drive_trash_group", "drive_entry", "drive_version",
        "drive_change", "drive_mount_credential", "drive_removed_entry", "user" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "drive_version_chunk" DROP CONSTRAINT "drive_version_chunk_owner_id_fkey";
      ALTER TABLE "drive_version_chunk" RENAME CONSTRAINT "drive_version_chunk_owner_id_account_fkey" TO "drive_version_chunk_owner_id_fkey";
      ALTER TABLE "drive_staging" DROP CONSTRAINT "drive_staging_owner_id_fkey";
      ALTER TABLE "drive_staging" RENAME CONSTRAINT "drive_staging_owner_id_account_fkey" TO "drive_staging_owner_id_fkey";
      ALTER TABLE "drive_trash_group" DROP CONSTRAINT "drive_trash_group_owner_id_fkey";
      ALTER TABLE "drive_trash_group" RENAME CONSTRAINT "drive_trash_group_owner_id_account_fkey" TO "drive_trash_group_owner_id_fkey";
      ALTER TABLE "drive_entry" DROP CONSTRAINT "drive_entry_owner_id_fkey";
      ALTER TABLE "drive_entry" RENAME CONSTRAINT "drive_entry_owner_id_account_fkey" TO "drive_entry_owner_id_fkey";
      ALTER TABLE "drive_version" DROP CONSTRAINT "drive_version_owner_id_fkey";
      ALTER TABLE "drive_version" RENAME CONSTRAINT "drive_version_owner_id_account_fkey" TO "drive_version_owner_id_fkey";
      ALTER TABLE "drive_change" DROP CONSTRAINT "drive_change_owner_id_fkey";
      ALTER TABLE "drive_change" RENAME CONSTRAINT "drive_change_owner_id_account_fkey" TO "drive_change_owner_id_fkey";
      ALTER TABLE "drive_mount_credential" DROP CONSTRAINT "drive_mount_credential_owner_id_fkey";
      ALTER TABLE "drive_mount_credential" RENAME CONSTRAINT "drive_mount_credential_owner_id_account_fkey" TO "drive_mount_credential_owner_id_fkey";
      ALTER TABLE "drive_removed_entry" DROP CONSTRAINT "drive_removed_entry_owner_id_fkey";
      ALTER TABLE "drive_removed_entry" RENAME CONSTRAINT "drive_removed_entry_owner_id_account_fkey" TO "drive_removed_entry_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2352: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2352_owner_account_drive_files) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
