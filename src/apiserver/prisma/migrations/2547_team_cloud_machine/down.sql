-- Reverses 2547. Not read by Prisma.
-- Refuses, changing nothing, while any Team Cloud Machine row exists (team_shared = true).
-- Like every other down.sql here it leaves the _prisma_migrations row; delete that row to roll forward again.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "managed_runner" IN ACCESS EXCLUSIVE MODE;

      IF EXISTS (SELECT 1 FROM "managed_runner" WHERE "team_shared") THEN
        RAISE EXCEPTION '2547 down: remove Team Cloud Machine rows (team_shared = true) before rolling back.'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'managed_runner_seat_chk';
      END IF;

      DROP TRIGGER IF EXISTS managed_runner_team_shared_account_trg ON "managed_runner";
      DROP FUNCTION IF EXISTS managed_runner_team_shared_account_check();
      ALTER TABLE "managed_runner"
        DROP CONSTRAINT "managed_runner_seat_chk",
        ADD CONSTRAINT "managed_runner_seat_chk" CHECK ("seat" >= 1 AND "assigned_to_id" IS DISTINCT FROM "owner_id"),
        DROP COLUMN "custom_name",
        DROP COLUMN "team_shared";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2547 down: managed_runner was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
