-- 2489 — a sandbox remembers that its preview wants its session's files (docs/sandbox-worktree-mount-plan.md §1.1,
-- §6.14; the owner's ruling 35NNj32BKxqPOO2ZU6FhB of 2026-12-30).
--
-- Five columns on `managed_sandbox`, together one wish: whose files, over which mount, how the connection stands, since
-- when it is waited for, and why the runner refused it. All null is no wish, which is every existing row: nothing is
-- backfilled, and a preview made before this one has its files as before.
--
--   * `kept_mount_session_id`: the session whose worktree was mounted; null exactly when there is no wish. No foreign
--     key, as `run_actor_id` (2433): a wish of a deleted session does nothing, and deleting one then writes no sandbox.
--   * `kept_mount_id`: the last mount that carried it, `managed_sandbox_exec.command_id`.
--   * `kept_mount_state`: WAITING, CONNECTED or REFUSED.
--   * `kept_mount_since`: when the latest wait began, which the runner's answers repeat; null before the first one.
--   * `kept_mount_reason`: the runner's reason, on a refused one only.
--
-- LOCKS
-- -----
-- ADD COLUMN of a nullable column with no default rewrites no row. It takes ACCESS EXCLUSIVE on `managed_sandbox`, for
-- which it waits at most 100 ms at a time, 1 s apart, up to 100 tries (as 2433).
--
-- ROLLBACK
-- --------
-- An older server does not read or write the columns. down.sql drops them.
--
-- NUMBERING
-- ---------
-- 2489: on 2026-12-30 the highest number on main was 2487, and 2488 was taken by a local branch.

DO $$ BEGIN
  CREATE TYPE "managed_sandbox_kept_mount_state" AS ENUM ('WAITING', 'CONNECTED', 'REFUSED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "managed_sandbox"
        ADD COLUMN IF NOT EXISTS "kept_mount_session_id" UUID,
        ADD COLUMN IF NOT EXISTS "kept_mount_id" TEXT,
        ADD COLUMN IF NOT EXISTS "kept_mount_state" "managed_sandbox_kept_mount_state",
        ADD COLUMN IF NOT EXISTS "kept_mount_since" TIMESTAMPTZ(3),
        ADD COLUMN IF NOT EXISTS "kept_mount_reason" TEXT;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2489: managed_sandbox was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2489_sandbox_kept_mount) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
