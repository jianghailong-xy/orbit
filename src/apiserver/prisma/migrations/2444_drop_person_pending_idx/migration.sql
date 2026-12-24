-- 2444: drops conversation_turn_person_pending_idx (2314), which 2443's conversation_turn_person_waiting_idx replaces.
-- The drop holds "conversation_turn" ACCESS EXCLUSIVE for a moment, asked for in tries of 2 s, as 2441 asks for its locks.
-- Safe to run twice.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      DROP INDEX IF EXISTS "conversation_turn_person_pending_idx";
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
