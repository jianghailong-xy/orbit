-- 2534: a watch may wait for a held branch to be free (docs/watch-contract.md, target kind LANDING_HOLD).
--
-- `watch_target_kind_chk` gains one word. Every stored row already satisfies the wider list, so the new CHECK is added
-- NOT VALID and then validated. An older server never writes the new kind. ACCESS EXCLUSIVE on `watch_target`, one small
-- table, is asked for 2 s at most. It can run twice. No row is written; no other object is named.

DO $$
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  ALTER TABLE "watch_target" DROP CONSTRAINT IF EXISTS "watch_target_kind_chk";
  ALTER TABLE "watch_target" ADD CONSTRAINT "watch_target_kind_chk"
    CHECK ("target_kind" IN ('SESSION', 'TASK', 'LANDING_HOLD')) NOT VALID;
  ALTER TABLE "watch_target" VALIDATE CONSTRAINT "watch_target_kind_chk";
END $$;
