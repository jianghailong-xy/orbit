-- Old Asks have no known origin. Constant defaults add counters without rewriting history.
DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "help_ask_conversation"
        ADD COLUMN IF NOT EXISTS "origin" JSONB,
        ADD COLUMN IF NOT EXISTS "stuck_retry" INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "stuck_github" INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "stuck_admin" INTEGER NOT NULL DEFAULT 0;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN RAISE; END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
