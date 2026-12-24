-- Reverses 2432. Not read by Prisma. Whom each of a team's machines was assigned to is lost; the machines stay the team's.
-- It refuses, changing nothing, while an account has more than one machine, or more than one Drive-chat workspace: which of
-- them the release before is to keep is for a person to decide.
-- Like every other down.sql here it leaves the _prisma_migrations row; delete that row to roll forward again.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "account_member" IN SHARE ROW EXCLUSIVE MODE;
      LOCK TABLE "workspace", "managed_runner" IN ACCESS EXCLUSIVE MODE;

      CREATE UNIQUE INDEX "managed_runner_owner_id_key" ON "managed_runner" ("owner_id");
      DROP INDEX "managed_runner_owner_id_assigned_to_id_key";
      DROP INDEX "managed_runner_owner_id_seat_key";
      ALTER TABLE "managed_runner"
        DROP CONSTRAINT "managed_runner_assigned_to_fkey",
        DROP CONSTRAINT "managed_runner_seat_chk",
        DROP COLUMN "assigned_to_id",
        DROP COLUMN "seat";

      DROP INDEX "workspace_owner_system_purpose_key";
      CREATE UNIQUE INDEX "workspace_owner_system_purpose_key" ON "workspace" ("owner_id", "system_purpose")
        WHERE "system_purpose" IS NOT NULL AND "deleted_at" IS NULL;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2432 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
