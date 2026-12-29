-- 2482 — An Ask's answer as it is being written (help/help-ask.ts): the text so far, read by the Assistant while the
-- Ask is `working`. NULL before the first words and again once the answer, or why there is none, is in `messages`.
-- Nullable with no default, so no row is rewritten.
DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "help_ask_conversation" ADD COLUMN IF NOT EXISTS "draft" TEXT;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN RAISE; END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
