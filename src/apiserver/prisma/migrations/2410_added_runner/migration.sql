-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2410: a member's own runner does a team's work once its person adds it (docs/team-design.md §6.1).
--
-- WHAT IT ADDS
-- ------------
--   added_runner     one row per runner a member added to a team, and only while it is added: taking it back deletes the
--                    row, and what happened stays in Activity. person_id is whose runner it is, and its key names the
--                    runner with its owner, so nobody can add another person's, nor a team's. opened false: the runner
--                    takes only the work that person asked for; true: any member's.
--   workspace_machine.person_id
--                    whose added runner this machine is. NULL, on every row there is today, is the account's own runner.
--   workspace_machine.runner_owner_id
--                    who the runner of this row has to belong to: that person, or the account. Generated, so no code
--                    writes it, that of the release before included.
--
-- WHAT IT CHANGES
-- ---------------
--   workspace_machine_runner_fkey held (runner_id, owner_id), which refuses every runner that is not the account's own.
--   It now holds (runner_id, runner_owner_id): the same for a row with no person_id. A row with one is also held to
--   added_runner, for the same team and person, and goes with that row when the runner is taken back.
--   owner_request_secret_runner_fkey held (runner_id, owner_id) too, so no key could be stored for a team's session on an
--   added runner. It now holds runner_id alone, and deleting the runner empties it as before. Which runner a key may go to
--   is asked where one is stored, listed and handed out (owner-requests/owner-secrets.service.ts).
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it writes rows with no person_id, which are checked as before.
-- down.sql, which Prisma does not read, puts the old keys back. It refuses while a runner is added to a team.
--
-- LOCKS
-- -----
-- SHARE ROW EXCLUSIVE on account_member (rank 12, common/lock-order.ts), then ACCESS EXCLUSIVE on workspace_machine (18),
-- runner and owner_request_secret. The generated column rewrites workspace_machine, one small row per agent and machine,
-- and each new key reads its table once. Asked for 100 ms at a time, all given back when one is not free, 1 s apart, up to
-- 100 tries (as 2344). prisma migrate deploy sends the file whole, as one transaction. Nothing in it COMMITs.
--
-- NUMBERING
-- ---------
-- 2410: on 2026-12-23 the highest number on any branch or local worktree was 2400.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "account_member" IN SHARE ROW EXCLUSIVE MODE;
      LOCK TABLE "workspace_machine", "runner", "owner_request_secret" IN ACCESS EXCLUSIVE MODE;

      CREATE TABLE "added_runner" (
        "runner_id"  UUID           NOT NULL,
        "account_id" UUID           NOT NULL,
        "person_id"  UUID           NOT NULL,
        "opened"     BOOLEAN        NOT NULL DEFAULT false,
        "added_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "added_runner_pkey" PRIMARY KEY ("runner_id", "account_id"),
        CONSTRAINT "added_runner_team_chk" CHECK ("account_id" <> "person_id"),
        CONSTRAINT "added_runner_runner_fkey" FOREIGN KEY ("runner_id", "person_id")
          REFERENCES "runner" ("id", "owner_id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "added_runner_member_fkey" FOREIGN KEY ("account_id", "person_id")
          REFERENCES "account_member" ("account_id", "user_id") ON DELETE CASCADE ON UPDATE CASCADE
      );
      -- What workspace_machine's key names.
      CREATE UNIQUE INDEX "added_runner_runner_id_account_id_person_id_key"
        ON "added_runner" ("runner_id", "account_id", "person_id");
      CREATE INDEX "added_runner_account_id_person_id_idx" ON "added_runner" ("account_id", "person_id");

      ALTER TABLE "workspace_machine"
        DROP CONSTRAINT "workspace_machine_runner_fkey",
        ADD COLUMN "person_id" UUID,
        ADD COLUMN "runner_owner_id" UUID GENERATED ALWAYS AS (COALESCE("person_id", "owner_id")) STORED,
        ADD CONSTRAINT "workspace_machine_runner_fkey" FOREIGN KEY ("runner_id", "runner_owner_id")
          REFERENCES "runner" ("id", "owner_id") ON DELETE CASCADE,
        ADD CONSTRAINT "workspace_machine_added_runner_fkey" FOREIGN KEY ("runner_id", "owner_id", "person_id")
          REFERENCES "added_runner" ("runner_id", "account_id", "person_id") ON DELETE CASCADE;
      ALTER TABLE "owner_request_secret"
        DROP CONSTRAINT "owner_request_secret_runner_fkey",
        ADD CONSTRAINT "owner_request_secret_runner_fkey" FOREIGN KEY ("runner_id") REFERENCES "runner" ("id") ON DELETE SET NULL;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2410: a table was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2410_added_runner) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
