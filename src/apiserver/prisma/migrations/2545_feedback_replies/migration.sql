-- 2545 — the sender answers on a feedback report (docs/guide-in-ask-design.md §4.9, board docs/mocks/user-feedback-replies).
--
-- WHAT IT ADDS
-- ============
--   `help_ask_feedback_update.from_sender` — the person who sent the report wrote it, on its card or through the
--   assistant. `read_at` is then when an administrator first read it. False for every update there is.
--
-- LOCKS
-- =====
-- ACCESS EXCLUSIVE on `help_ask_feedback_update`, for a catalog-only change: the default is a constant, so no row is
-- rewritten. Taken in short tries as 2490 takes its own: 2 s each, 1 s apart, at most 45. It can run twice.
--
-- BACKWARD COMPATIBLE
-- ===================
-- An older server writes updates without it, which are an administrator's, as the default says. It lists a sender's
-- reply as one more update.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "help_ask_feedback_update" ADD COLUMN IF NOT EXISTS "from_sender" BOOLEAN NOT NULL DEFAULT false;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE EXCEPTION '2545: "help_ask_feedback_update" was not free in 45 tries of 2 s each. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2545_feedback_replies) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
