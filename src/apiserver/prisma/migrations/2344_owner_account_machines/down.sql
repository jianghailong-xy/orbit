-- Reverses 2344: the same three steps, back to "user". Not read by Prisma; re-runnable like the forward script.
-- Like every other down.sql here it leaves the _prisma_migrations row; delete that row to roll forward again.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM "account" WHERE "kind" = 'TEAM') THEN
    RAISE EXCEPTION '2344 down: a TEAM account exists, and no user has its id: nothing was changed';
  END IF;
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"runner"'::regclass AND conname = 'runner_owner_id_user_fkey');
      ALTER TABLE "runner" ADD CONSTRAINT "runner_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "enrollment_token" ADD CONSTRAINT "enrollment_token_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "workspace" ADD CONSTRAINT "workspace_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "service_token" ADD CONSTRAINT "service_token_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "agent" ADD CONSTRAINT "agent_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "managed_runner" ADD CONSTRAINT "managed_runner_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "tenant_cell" ADD CONSTRAINT "tenant_cell_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2344 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "runner" VALIDATE CONSTRAINT "runner_owner_id_user_fkey";
ALTER TABLE "enrollment_token" VALIDATE CONSTRAINT "enrollment_token_owner_id_user_fkey";
ALTER TABLE "workspace" VALIDATE CONSTRAINT "workspace_owner_id_user_fkey";
ALTER TABLE "service_token" VALIDATE CONSTRAINT "service_token_owner_id_user_fkey";
ALTER TABLE "agent" VALIDATE CONSTRAINT "agent_owner_id_user_fkey";
ALTER TABLE "managed_runner" VALIDATE CONSTRAINT "managed_runner_owner_id_user_fkey";
ALTER TABLE "tenant_cell" VALIDATE CONSTRAINT "tenant_cell_owner_id_user_fkey";
RESET statement_timeout;
RESET lock_timeout;
COMMIT;

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "runner", "enrollment_token", "workspace", "service_token", "agent", "managed_runner",
        "tenant_cell", "account" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "runner" DROP CONSTRAINT "runner_owner_id_fkey";
      ALTER TABLE "runner" RENAME CONSTRAINT "runner_owner_id_user_fkey" TO "runner_owner_id_fkey";
      ALTER TABLE "enrollment_token" DROP CONSTRAINT "enrollment_token_owner_id_fkey";
      ALTER TABLE "enrollment_token" RENAME CONSTRAINT "enrollment_token_owner_id_user_fkey" TO "enrollment_token_owner_id_fkey";
      ALTER TABLE "workspace" DROP CONSTRAINT "workspace_owner_id_fkey";
      ALTER TABLE "workspace" RENAME CONSTRAINT "workspace_owner_id_user_fkey" TO "workspace_owner_id_fkey";
      ALTER TABLE "service_token" DROP CONSTRAINT "service_token_owner_id_fkey";
      ALTER TABLE "service_token" RENAME CONSTRAINT "service_token_owner_id_user_fkey" TO "service_token_owner_id_fkey";
      ALTER TABLE "agent" DROP CONSTRAINT "agent_owner_id_fkey";
      ALTER TABLE "agent" RENAME CONSTRAINT "agent_owner_id_user_fkey" TO "agent_owner_id_fkey";
      ALTER TABLE "managed_runner" DROP CONSTRAINT "managed_runner_owner_id_fkey";
      ALTER TABLE "managed_runner" RENAME CONSTRAINT "managed_runner_owner_id_user_fkey" TO "managed_runner_owner_id_fkey";
      ALTER TABLE "tenant_cell" DROP CONSTRAINT "tenant_cell_owner_id_fkey";
      ALTER TABLE "tenant_cell" RENAME CONSTRAINT "tenant_cell_owner_id_user_fkey" TO "tenant_cell_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2344 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
