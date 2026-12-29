-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2400: a person can be erased and leave a team's work whole (docs/team-design.md §5, §7.4).
--
-- WHY
-- ---
-- The purge of a closed account (users/account-purge.ts) deletes the person's `user` row. Three keys to it stood on rows a
-- team owns, and each stopped that delete or took the team's row with it:
--
--   session.creator_id                 NOT NULL, ON DELETE RESTRICT, so the purge deleted every session the person had
--                                      started, a team's too
--   project_promotion
--     .confirmed_by_user_id            ON DELETE SET NULL, on a row that is final once it is merged: its trigger refuses
--                                      the write, and its CHECK a merged row that names nobody
--   task_legacy_evidence_import
--     .imported_by_id                  NOT NULL, ON DELETE RESTRICT, on a row whose trigger refuses every write
--
-- WHAT CHANGES
-- ------------
--   session.creator_id                 may be NULL: the purge clears it on a team's sessions. The key stays
--   the other two                      lose the key and keep the id. They are history, as approval.decided_by_id is, and
--                                      the id names nobody once the `user` row is gone
-- No row is read or written.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema and writes what it did. It cannot read a session whose creator_id is
-- NULL, and there is one only once a team's member has been purged.
--
-- LOCKS
-- -----
-- ACCESS EXCLUSIVE on "user" (rank 10, common/lock-order.ts), "session" (30), "project_promotion" and
-- "task_legacy_evidence_import", for catalog changes only. Asked for 100 ms at a time, all given back when one is not
-- free, 1 s apart, up to 100 tries (as 2360), so no request queues behind it. prisma migrate deploy sends the file whole,
-- as one transaction. Nothing in it COMMITs. It can run twice.
--
-- NUMBERING
-- ---------
-- 2400: on 2026-12-23 the highest number on any branch or local worktree was 2392.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "user", "session", "project_promotion", "task_legacy_evidence_import" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "session" ALTER COLUMN "creator_id" DROP NOT NULL;
      ALTER TABLE "project_promotion" DROP CONSTRAINT IF EXISTS "project_promotion_confirmed_by_fkey";
      ALTER TABLE "task_legacy_evidence_import" DROP CONSTRAINT IF EXISTS "task_legacy_evidence_import_reviewer_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2400: a table was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2400_purge_leaves_team_work) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
