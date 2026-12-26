-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2412: who asked a runner to read or change a main checkout (docs/team-design.md §6.1).
--
-- WHAT IT ADDS
-- ------------
--   main_checkout_request.asked_by_id
--                    the person who asked. A member's own runner that is not open to the team is handed only what that
--                    member asked for, and a request may wait minutes for it, in which its person can close it. No foreign
--                    key, as the row's runner_id. NULL on the rows there are: they are of personal accounts and of teams'
--                    own runners, which are handed whatever is asked.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it neither reads nor writes the column.
--
-- LOCKS
-- -----
-- ACCESS EXCLUSIVE on main_checkout_request. The column is nullable with no default, so no row is rewritten or read. As in
-- 2391, try for 100 ms at a time, 1 s apart, up to 100 tries. prisma migrate deploy sends the file whole, as one
-- transaction. Nothing in it COMMITs.
--
-- NUMBERING
-- ---------
-- 2412: on 2026-12-23 the highest number on any branch or local worktree was 2411.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "main_checkout_request" ADD COLUMN "asked_by_id" UUID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2412: main_checkout_request was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2412_main_checkout_asked_by) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
