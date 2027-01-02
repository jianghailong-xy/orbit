-- 2546: why a task's run starts where it does (docs/project-source-contract.md SR18, v1.5).
--
-- `session.source_reason` is the one sentence the source resolver gives with its answer. It is written in the session's own
-- INSERT and read by people only; no decision reads it. NULL is a session that executes no task, and every session made
-- before this migration: nothing is backfilled.
--
-- LOCKS
-- -----
-- ADD COLUMN of a nullable column with no default rewrites no row. It takes ACCESS EXCLUSIVE on "session" for that moment,
-- inside a 2 s lock_timeout retry loop, as 2441 does.
--
-- ROLLBACK
-- --------
-- An older server neither reads nor writes the column. down.sql drops it.
--
-- NUMBERING
-- ---------
-- 2546: main holds 2549 (2549_email_signup_and_reset) and skips 2546 between 2545_feedback_replies and
-- 2547_team_cloud_machine. Using a free number below main's highest avoids colliding with main's next migrations;
-- `prisma migrate deploy` applies every unrecorded migration regardless of number, and this column needs nothing later.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "source_reason" TEXT;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
