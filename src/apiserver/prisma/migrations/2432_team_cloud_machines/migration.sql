-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2432: a team has a Cloud Machine for each of its seats (docs/team-design.md §6.1).
--
-- WHAT IT ADDS
-- ------------
--   managed_runner.seat            which of its account's machines a row is, from 1. It is 1 on every row there is today, and
--                                  on every row the release before inserts.
--   managed_runner.assigned_to_id  the member a team's machine is assigned to, who has no other in that team. NULL, on every
--                                  row there is today, is nobody's. A person's own machine is never assigned.
--
-- WHAT IT CHANGES
-- ---------------
--   managed_runner_owner_id_key held an account to one machine. managed_runner_owner_id_seat_key holds it to one for each
--   number. How many a team may have is asked where one is made (managed-runners/team-machines.ts), and a person's own
--   account only ever asks for the first, so two requests at once still make one.
--   workspace_owner_system_purpose_key held an account to one Drive-chat workspace. A member's Drive chats run on their own
--   machine, so it holds it to one on each runner.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it neither reads nor writes what is added, and two inserts at once for
-- one account still leave one. It looks for an account's machine by the account, so of a team with several it finds any.
-- down.sql, which Prisma does not read, puts the old keys back. It refuses while an account has more than one machine.
--
-- LOCKS
-- -----
-- SHARE ROW EXCLUSIVE on account_member (rank 12, common/lock-order.ts), then ACCESS EXCLUSIVE on workspace (15) and
-- managed_runner. No row is rewritten: a column with a constant default is a catalog change. Each index reads its table
-- once, a few thousand rows of workspace among them. Asked for 100 ms at a time, all given back when one is not free, 1 s
-- apart, up to 100 tries (as 2344). prisma migrate deploy sends the file whole, as one transaction. Nothing in it COMMITs.
--
-- NUMBERING
-- ---------
-- 2432: on 2026-12-24 the highest number on any branch or local worktree was 2431, which is this branch's.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "account_member" IN SHARE ROW EXCLUSIVE MODE;
      LOCK TABLE "workspace", "managed_runner" IN ACCESS EXCLUSIVE MODE;

      ALTER TABLE "managed_runner"
        ADD COLUMN "seat" INTEGER NOT NULL DEFAULT 1,
        ADD COLUMN "assigned_to_id" UUID,
        ADD CONSTRAINT "managed_runner_seat_chk" CHECK ("seat" >= 1 AND "assigned_to_id" IS DISTINCT FROM "owner_id"),
        ADD CONSTRAINT "managed_runner_assigned_to_fkey" FOREIGN KEY ("owner_id", "assigned_to_id")
          REFERENCES "account_member" ("account_id", "user_id") ON DELETE SET NULL ("assigned_to_id") ON UPDATE CASCADE;
      CREATE UNIQUE INDEX "managed_runner_owner_id_seat_key" ON "managed_runner" ("owner_id", "seat");
      CREATE UNIQUE INDEX "managed_runner_owner_id_assigned_to_id_key" ON "managed_runner" ("owner_id", "assigned_to_id");
      DROP INDEX "managed_runner_owner_id_key";

      DROP INDEX "workspace_owner_system_purpose_key";
      CREATE UNIQUE INDEX "workspace_owner_system_purpose_key" ON "workspace" ("owner_id", "system_purpose", "runner_id")
        WHERE "system_purpose" IS NOT NULL AND "deleted_at" IS NULL;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2432: a table was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2432_team_cloud_machines) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
