-- 2534: a watch may wait for a held branch to be free (docs/watch-contract.md, target kind LANDING_HOLD).
--
-- `watch_target_kind_chk` gains one word. Every stored row already satisfies the wider list, so the new CHECK is added
-- NOT VALID and then validated. An older server never writes the new kind. It can run twice. No row is written; no other
-- object is named.
--
-- ACCESS EXCLUSIVE on `watch_target`, one small table, is asked for 100 ms at a time, 1 s apart, up to 100 tries (as 2532),
-- so no request queues behind it for longer than one try and a busy table does not stop the deployment.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "watch_target" DROP CONSTRAINT IF EXISTS "watch_target_kind_chk";
      ALTER TABLE "watch_target" ADD CONSTRAINT "watch_target_kind_chk"
        CHECK ("target_kind" IN ('SESSION', 'TASK', 'LANDING_HOLD')) NOT VALID;
      ALTER TABLE "watch_target" VALIDATE CONSTRAINT "watch_target_kind_chk";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2534: "watch_target" was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2534_watch_landing_hold) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
