-- 2549: why a task's run starts where it does (docs/project-source-contract.md SR18, v1.5).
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
-- 2549: on 2027-01-02 main held 2548 (2548_billing_registered_runner_limit); this branch's column follows it.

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
