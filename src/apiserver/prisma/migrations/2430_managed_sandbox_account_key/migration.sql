-- 2430: an account owns its Cloud sandboxes. "managed_sandbox"."account_id" kept its key on "user" when 2344 to 2353 moved
-- every "owner_id" key to "account", because of its name, so a team could not own one. This moves it the same way. 2344's
-- header says how, what it locks and how it is rolled back.
--
-- ON DELETE RESTRICT and ON UPDATE CASCADE stay, and no row is written: every account_id names a user, and that is their
-- PERSONAL account's id. Deleting a user with a sandbox is still refused: 2342's trigger deletes the account, and this key
-- refuses that. It was the last key on "user" whose column names an account (users/owner-account-keys-migration.pg.spec.ts
-- lists the ones that are left, which all name a person).
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2430: on 2026-12-24 the highest number on any branch or local worktree was 2421. Can run twice, also after it failed at
-- any step.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"managed_sandbox"'::regclass AND conname = 'managed_sandbox_account_id_account_fkey');
      ALTER TABLE "managed_sandbox" ADD CONSTRAINT "managed_sandbox_account_id_account_fkey" FOREIGN KEY ("account_id")
        REFERENCES "account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2430: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2430_managed_sandbox_account_key) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "managed_sandbox" VALIDATE CONSTRAINT "managed_sandbox_account_id_account_fkey";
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
      LOCK TABLE "managed_sandbox", "user" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "managed_sandbox" DROP CONSTRAINT "managed_sandbox_account_id_fkey";
      ALTER TABLE "managed_sandbox" RENAME CONSTRAINT "managed_sandbox_account_id_account_fkey" TO "managed_sandbox_account_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2430: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2430_managed_sandbox_account_key) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
