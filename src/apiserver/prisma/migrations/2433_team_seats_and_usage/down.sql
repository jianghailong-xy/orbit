-- Reverses 2433. Not read by Prisma. Spend caps, per-member sandbox caps, sandbox allowance holds and per-actor usage
-- attribution on Drive writes, sandbox runs and LLM usage rows are dropped.
-- Like every other down.sql here it leaves the _prisma_migrations row; delete that row to roll forward again.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "managed_sandbox_run" DROP COLUMN IF EXISTS "actor_id";
      ALTER TABLE "managed_sandbox"
        DROP CONSTRAINT IF EXISTS "managed_sandbox_allowance_hold_chk",
        DROP COLUMN IF EXISTS "allowance_hold",
        DROP COLUMN IF EXISTS "run_actor_id";
      ALTER TABLE "usage" DROP COLUMN IF EXISTS "actor_id";
      ALTER TABLE "drive_move" DROP COLUMN IF EXISTS "actor_id";
      ALTER TABLE "drive_version" DROP COLUMN IF EXISTS "actor_id";
      ALTER TABLE "drive_entry" DROP COLUMN IF EXISTS "actor_id";
      ALTER TABLE "drive_trash_group" DROP COLUMN IF EXISTS "actor_id";
      ALTER TABLE "drive_staging" DROP COLUMN IF EXISTS "actor_id";
      ALTER TABLE "account_member"
        DROP CONSTRAINT IF EXISTS "account_member_cap_chk",
        DROP COLUMN IF EXISTS "sandbox_core_hours_cap";
      ALTER TABLE "account"
        DROP CONSTRAINT IF EXISTS "account_spend_cap_chk",
        DROP COLUMN IF EXISTS "spend_cap_cents";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2433 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
