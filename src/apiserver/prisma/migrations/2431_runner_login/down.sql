-- Reverses 2431. Not read by Prisma. Who signed in which login on a team's runner is lost; the logins stay on the machine,
-- those a former member's runner had yet to sign out included, and the release before runs any member's session on them.
-- Like every other down.sql here it leaves the _prisma_migrations row; delete that row to roll forward again.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "account_member" IN SHARE ROW EXCLUSIVE MODE;
      LOCK TABLE "runner" IN ACCESS EXCLUSIVE MODE;
      DROP TABLE "runner_login";
      ALTER TABLE "runner" DROP COLUMN "login_by_id";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2431 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
