-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2433: team spend caps, per-member sandbox caps, sandbox allowance holds and per-actor attribution
--       (docs/team-design.md §8.1).
--
-- WHAT IT ADDS
-- ------------
--   account.spend_cap_cents             the account's monthly overage spend cap in USD cents, set only by an OWNER
--                                       (PRO or TEAM; never FREE). NULL or 0 turns overage off; each 4 cents ($0.04)
--                                       adds one sandbox core-hour beyond the plan's included allowance.
--   account_member.sandbox_core_hours_cap
--                                       an optional monthly sandbox core-hours cap set by an OWNER for one member.
--                                       NULL leaves the member uncapped within the team's pooled allowance; cleared when
--                                       the member leaves so rejoining starts clean.
--   managed_sandbox.run_actor_id        who started or last woke the sandbox's current run, copied onto each
--                                       managed_sandbox_run row as it opens. History with no foreign key, so a team's
--                                       usage outlives a closed account (users/account-purge.ts).
--   managed_sandbox.allowance_hold      why a QUEUED sandbox is held by its account's or member's allowance
--                                       ('RUNNING' | 'CORE_HOURS' | 'MEMBER_CAP'). NULL unless state = 'QUEUED'; a
--                                       sandbox held here does not block other accounts in the cluster's no-room queue.
--   managed_sandbox_run.actor_id,
--   drive_staging.actor_id,
--   drive_trash_group.actor_id,
--   drive_entry.actor_id,
--   drive_version.actor_id,
--   drive_move.actor_id,
--   usage.actor_id                      the person whose action or session produced the sandbox run, Drive write or
--                                       LLM usage row. History with no foreign key, NULL on rows written before this
--                                       file or where no person acted.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: every added column is nullable with no default, and every CHECK
-- permits NULL. down.sql, which Prisma does not read, drops the three CHECKs and the eleven columns.
--
-- LOCKS
-- -----
-- ACCESS EXCLUSIVE on the ten tables, for catalog changes only: every column is nullable with no default, and the three
-- CHECK constraints are added NOT VALID inside the lock_timeout loop and validated afterwards under SHARE UPDATE
-- EXCLUSIVE without blocking readers or writers. Asked for 100 ms at a time, all given back when one is not free, 1 s
-- apart, up to 100 tries (as 2390). No row is written.
--
-- NUMBERING
-- ---------
-- 2433: on 2026-12-24 the highest number on any branch or local worktree was 2432.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "account"
        ADD COLUMN IF NOT EXISTS "spend_cap_cents" INTEGER,
        DROP CONSTRAINT IF EXISTS "account_spend_cap_chk",
        ADD CONSTRAINT "account_spend_cap_chk"
          CHECK ("spend_cap_cents" IS NULL OR ("plan" <> 'FREE' AND "spend_cap_cents" >= 0)) NOT VALID;

      ALTER TABLE "account_member"
        ADD COLUMN IF NOT EXISTS "sandbox_core_hours_cap" DOUBLE PRECISION,
        DROP CONSTRAINT IF EXISTS "account_member_cap_chk",
        ADD CONSTRAINT "account_member_cap_chk"
          CHECK ("sandbox_core_hours_cap" IS NULL OR "sandbox_core_hours_cap" >= 0) NOT VALID;

      ALTER TABLE "drive_staging" ADD COLUMN IF NOT EXISTS "actor_id" UUID;
      ALTER TABLE "drive_trash_group" ADD COLUMN IF NOT EXISTS "actor_id" UUID;
      ALTER TABLE "drive_entry" ADD COLUMN IF NOT EXISTS "actor_id" UUID;
      ALTER TABLE "drive_version" ADD COLUMN IF NOT EXISTS "actor_id" UUID;
      ALTER TABLE "drive_move" ADD COLUMN IF NOT EXISTS "actor_id" UUID;
      ALTER TABLE "usage" ADD COLUMN IF NOT EXISTS "actor_id" UUID;

      ALTER TABLE "managed_sandbox"
        ADD COLUMN IF NOT EXISTS "run_actor_id" UUID,
        ADD COLUMN IF NOT EXISTS "allowance_hold" TEXT,
        DROP CONSTRAINT IF EXISTS "managed_sandbox_allowance_hold_chk",
        ADD CONSTRAINT "managed_sandbox_allowance_hold_chk"
          CHECK ("allowance_hold" IS NULL OR ("state" = 'QUEUED' AND "allowance_hold" IN ('RUNNING', 'CORE_HOURS', 'MEMBER_CAP'))) NOT VALID;

      ALTER TABLE "managed_sandbox_run" ADD COLUMN IF NOT EXISTS "actor_id" UUID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2433: a table was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2433_team_seats_and_usage) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

ALTER TABLE "account" VALIDATE CONSTRAINT "account_spend_cap_chk";
ALTER TABLE "account_member" VALIDATE CONSTRAINT "account_member_cap_chk";
ALTER TABLE "managed_sandbox" VALIDATE CONSTRAINT "managed_sandbox_allowance_hold_chk";
