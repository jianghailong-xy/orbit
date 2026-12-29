-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2344: an account owns runners, agents and the machines behind them (docs/team-design.md §3).
--
-- The first of ten migrations, 2344 to 2353, that point every "owner_id" foreign key at "account"(id) instead of
-- "user"(id), a few tables at a time. This header is for all ten.
--
-- WHAT IT DOES
-- ------------
-- For each table: adds a key from owner_id to "account", NOT VALID; validates it; then drops the key to "user" and
-- gives the new one its name. ON DELETE and ON UPDATE stay what they were. No owned row is written: a PERSONAL
-- account's id is its user's id (2342), so every owner_id already names an account.
-- Deleting a user still removes, or is refused for, the same rows: 2342's trigger deletes the user's account, and
-- these keys act on that.
-- A column that names a person (created_by, user_id, ...) keeps its key to "user".
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it looks an owner up by id, and the ids are the same. down.sql,
-- which Prisma does not read, puts one file's old keys back; the ten can go back in any order. It refuses once a TEAM
-- account exists, because no user has a team's id.
--
-- LOCKS
-- -----
-- 1. Adding: SHARE ROW EXCLUSIVE on the tables and "account". Writes to them wait; reads and row locks do not.
-- 2. Validating: SHARE UPDATE EXCLUSIVE on the table it scans, ROW SHARE on "account". No read or write waits, so
--    both timeouts are lifted for it.
-- 3. The swap: ACCESS EXCLUSIVE on the tables, then on "user", for catalog changes only. "user" is last, against the
--    order of common/lock-order.ts, because every request reads it.
-- 1 and 3 ask for each lock for 100 ms, give back all they have when one is not free, and try again 1 s later, up to
-- 100 times. So a try is over before deadlock_timeout (1 s) and never costs a request its transaction, and the tries
-- are over before statement_timeout (300 s).
-- prisma migrate deploy sends a file with a DO in it whole, as one transaction: each COMMIT ends a step and gives its
-- locks back.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2344: on 2026-12-22 the highest number on any branch or local worktree was 2343. Can run twice, also after it
-- failed at any step.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"runner"'::regclass AND conname = 'runner_owner_id_account_fkey');
      ALTER TABLE "runner" ADD CONSTRAINT "runner_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "enrollment_token" ADD CONSTRAINT "enrollment_token_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "workspace" ADD CONSTRAINT "workspace_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "service_token" ADD CONSTRAINT "service_token_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "agent" ADD CONSTRAINT "agent_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "managed_runner" ADD CONSTRAINT "managed_runner_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "tenant_cell" ADD CONSTRAINT "tenant_cell_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2344: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2344_owner_account_machines) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "runner" VALIDATE CONSTRAINT "runner_owner_id_account_fkey";
ALTER TABLE "enrollment_token" VALIDATE CONSTRAINT "enrollment_token_owner_id_account_fkey";
ALTER TABLE "workspace" VALIDATE CONSTRAINT "workspace_owner_id_account_fkey";
ALTER TABLE "service_token" VALIDATE CONSTRAINT "service_token_owner_id_account_fkey";
ALTER TABLE "agent" VALIDATE CONSTRAINT "agent_owner_id_account_fkey";
ALTER TABLE "managed_runner" VALIDATE CONSTRAINT "managed_runner_owner_id_account_fkey";
ALTER TABLE "tenant_cell" VALIDATE CONSTRAINT "tenant_cell_owner_id_account_fkey";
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
      LOCK TABLE "runner", "enrollment_token", "workspace", "service_token", "agent", "managed_runner",
        "tenant_cell", "user" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "runner" DROP CONSTRAINT "runner_owner_id_fkey";
      ALTER TABLE "runner" RENAME CONSTRAINT "runner_owner_id_account_fkey" TO "runner_owner_id_fkey";
      ALTER TABLE "enrollment_token" DROP CONSTRAINT "enrollment_token_owner_id_fkey";
      ALTER TABLE "enrollment_token" RENAME CONSTRAINT "enrollment_token_owner_id_account_fkey" TO "enrollment_token_owner_id_fkey";
      ALTER TABLE "workspace" DROP CONSTRAINT "workspace_owner_id_fkey";
      ALTER TABLE "workspace" RENAME CONSTRAINT "workspace_owner_id_account_fkey" TO "workspace_owner_id_fkey";
      ALTER TABLE "service_token" DROP CONSTRAINT "service_token_owner_id_fkey";
      ALTER TABLE "service_token" RENAME CONSTRAINT "service_token_owner_id_account_fkey" TO "service_token_owner_id_fkey";
      ALTER TABLE "agent" DROP CONSTRAINT "agent_owner_id_fkey";
      ALTER TABLE "agent" RENAME CONSTRAINT "agent_owner_id_account_fkey" TO "agent_owner_id_fkey";
      ALTER TABLE "managed_runner" DROP CONSTRAINT "managed_runner_owner_id_fkey";
      ALTER TABLE "managed_runner" RENAME CONSTRAINT "managed_runner_owner_id_account_fkey" TO "managed_runner_owner_id_fkey";
      ALTER TABLE "tenant_cell" DROP CONSTRAINT "tenant_cell_owner_id_fkey";
      ALTER TABLE "tenant_cell" RENAME CONSTRAINT "tenant_cell_owner_id_account_fkey" TO "tenant_cell_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2344: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2344_owner_account_machines) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
