-- Reverses 2490. Not read by Prisma. What each sandbox remembers of its preview's files is dropped: a preview then needs
-- its agent to mount them after a stop, as before.
-- Like every other down.sql here it leaves the _prisma_migrations row; delete that row to roll forward again.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "managed_sandbox"
        DROP COLUMN IF EXISTS "kept_mount_reason",
        DROP COLUMN IF EXISTS "kept_mount_since",
        DROP COLUMN IF EXISTS "kept_mount_state",
        DROP COLUMN IF EXISTS "kept_mount_id",
        DROP COLUMN IF EXISTS "kept_mount_session_id";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2490 down: managed_sandbox was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

DROP TYPE IF EXISTS "managed_sandbox_kept_mount_state";
