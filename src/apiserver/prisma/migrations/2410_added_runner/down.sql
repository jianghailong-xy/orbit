-- Reverses 2410. Not read by Prisma. It refuses while a runner is added to a team: the old key has no row for such a
-- machine. Like every other down.sql here it leaves the _prisma_migrations row; delete that row to roll forward again.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "account_member" IN SHARE ROW EXCLUSIVE MODE;
      LOCK TABLE "workspace_machine", "runner" IN ACCESS EXCLUSIVE MODE;
      IF EXISTS (SELECT 1 FROM "added_runner") THEN
        RAISE EXCEPTION '2410 down: a member''s own runner is added to a team: nothing was changed';
      END IF;
      ALTER TABLE "workspace_machine"
        DROP CONSTRAINT "workspace_machine_added_runner_fkey",
        DROP CONSTRAINT "workspace_machine_runner_fkey",
        DROP COLUMN "runner_owner_id",
        DROP COLUMN "person_id",
        ADD CONSTRAINT "workspace_machine_runner_fkey" FOREIGN KEY ("runner_id", "owner_id")
          REFERENCES "runner" ("id", "owner_id") ON DELETE CASCADE ON UPDATE CASCADE;
      DROP TABLE "added_runner";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2410 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
