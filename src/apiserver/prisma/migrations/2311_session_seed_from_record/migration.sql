-- 2311 — the seed-from-record flag of a session moved by handoff (docs/session-folders-move-design.md §5).
--
-- WHAT IT ADDS
-- ============
--   `session.seed_from_record` — set by a move whose engine cannot carry the conversation to where the session goes
--   (sessions/session-move.ts moveIsHandoff), in the same write that clears `runtime_session_id`, to where the session
--   came from: {"workspace": <name>, "branch": <branch>}. An empty runtime session id alone is what a brand-new
--   session has too, so the flag is what tells the runner that this claim's new conversation is to be seeded from
--   Orbit's record of the old one (runner-go session_handoff.go). The runner's `session_handoff` event clears it,
--   once the engine took the first prompt carrying the handoff.
--
-- LOCKS
-- =====
-- `session` is read by every runner call. ADD COLUMN needs ACCESS EXCLUSIVE for a moment, so the lock is taken in
-- short tries, as 2246 takes it: 2 s each, 1 s apart, at most 45, then a clear error. A nullable column with no
-- default is catalog-only: no rewrite, no scan. Safe to run twice.
--
-- BACKWARD COMPATIBLE
-- ===================
-- Every existing row reads NULL: no session waits for a handoff. An older apiserver neither writes nor reads it, and
-- rolling the code back leaves the column unread.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "session" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "seed_from_record" JSONB;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE EXCEPTION '2311: "session" was not free in 45 tries of 2 s each. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2311_session_seed_from_record) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
