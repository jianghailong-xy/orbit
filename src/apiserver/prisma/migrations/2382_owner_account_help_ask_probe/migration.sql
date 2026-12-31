-- 2382: an account owns the guide's machine checks. main's 2329 made "help_ask_probe" with its "owner_id" key on "user"
-- while 2344 to 2353 moved every other one to "account"; this moves that one the same way. 2344's header says how, what
-- it locks and how it is rolled back.
--
-- ON DELETE CASCADE and ON UPDATE CASCADE stay, and no row is written.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2382: written as 2380_owner_account_help_ask_probe. Main took 2380 (2380_landing_candidate_fast_carry) and 2381, and this
-- file was not on main yet, so this one moved, on 2026-12-24, to the next number free. Can run twice, also after it failed at
-- any step.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"help_ask_probe"'::regclass AND conname = 'help_ask_probe_owner_id_account_fkey');
      ALTER TABLE "help_ask_probe" ADD CONSTRAINT "help_ask_probe_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2382: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2382_owner_account_help_ask_probe) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "help_ask_probe" VALIDATE CONSTRAINT "help_ask_probe_owner_id_account_fkey";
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
      LOCK TABLE "help_ask_probe", "user" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "help_ask_probe" DROP CONSTRAINT "help_ask_probe_owner_id_fkey";
      ALTER TABLE "help_ask_probe" RENAME CONSTRAINT "help_ask_probe_owner_id_account_fkey" TO "help_ask_probe_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2382: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2382_owner_account_help_ask_probe) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
