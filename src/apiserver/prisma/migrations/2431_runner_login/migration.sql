-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2431: an engine login on a team's runner is the member's who signed it in (docs/team-design.md §6.2).
--
-- WHAT IT ADDS
-- ------------
--   runner_login          one row per login on a team's runner. user_id is who signed it in, and only sessions that person
--                         asked for run on it. NULL once they are no longer in the team: the runner still has to sign it
--                         out, and the row is deleted when it has. The key on runner names the runner with its owner, and
--                         no person is a member of somebody else's PERSONAL account, so a person's own runner has no rows.
--   runner.login_by_id    who started the sign-in in flight on a team's runner. NULL on every row there is today, and
--                         always on a person's own runner. No key: it lasts as long as one sign-in.
--
-- There is nothing to fill in. A login that is on a team's runner already has no row, so it is nobody's, and each member
-- signs in again there.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it neither reads nor writes what is added. down.sql, which Prisma does
-- not read, removes it.
--
-- LOCKS
-- -----
-- SHARE ROW EXCLUSIVE on account_member (rank 12, common/lock-order.ts), then ACCESS EXCLUSIVE on runner, for the column and
-- the new table's keys. No row is read or rewritten. Asked for 100 ms at a time, all given back when one is not free, 1 s
-- apart, up to 100 tries (as 2344). prisma migrate deploy sends the file whole, as one transaction. Nothing in it COMMITs.
--
-- NUMBERING
-- ---------
-- 2431: on 2026-12-24 the highest number on any branch or local worktree was 2430, which is this branch's.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "account_member" IN SHARE ROW EXCLUSIVE MODE;
      LOCK TABLE "runner" IN ACCESS EXCLUSIVE MODE;

      CREATE TABLE "runner_login" (
        "runner_id"    UUID           NOT NULL,
        "engine"       TEXT           NOT NULL,
        "slot"         TEXT           NOT NULL,
        "account_id"   UUID           NOT NULL,
        "user_id"      UUID,
        "signed_in_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "runner_login_pkey" PRIMARY KEY ("runner_id", "engine", "slot"),
        CONSTRAINT "runner_login_team_chk" CHECK ("account_id" <> "user_id"),
        CONSTRAINT "runner_login_runner_fkey" FOREIGN KEY ("runner_id", "account_id")
          REFERENCES "runner" ("id", "owner_id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "runner_login_member_fkey" FOREIGN KEY ("account_id", "user_id")
          REFERENCES "account_member" ("account_id", "user_id") ON DELETE SET NULL ("user_id") ON UPDATE CASCADE
      );
      CREATE INDEX "runner_login_account_id_user_id_idx" ON "runner_login" ("account_id", "user_id");

      ALTER TABLE "runner" ADD COLUMN "login_by_id" UUID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2431: a table was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2431_runner_login) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
