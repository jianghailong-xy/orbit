-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2547: the Team Cloud Machine (docs/team-design.md §6.1, owner's decision of 2027-01-01).
--
-- WHAT IT ADDS
-- ------------
--   managed_runner.team_shared  true on a team's one shared Cloud Machine, false on every seat
--                               machine (assigned to a member or to nobody) and on every personal
--                               account's machine. Holds seat = 0 and assigned_to_id IS NULL, so
--                               managed_runner_owner_id_seat_key holds each team to at most one and
--                               never collides with seat numbers (1, 2, ...). A trigger refuses
--                               team_shared = true on any account whose kind is not TEAM.
--   managed_runner.custom_name  true once somebody gave a team's Cloud Machine a name of its own, so
--                               reassignment keeps it; false while Orbit names it ("Team Cloud
--                               Machine", "<member>'s Cloud Machine", or "Cloud Machine N").
--
-- WHAT IT WRITES
-- --------------
--   Existing machines stay with the member they are assigned to; none is turned into the team's.
--   Existing TEAM machines whose display_name is neither blank nor an Orbit-given "Cloud Machine N"
--   are marked custom_name = true and keep their name. The rest stay custom_name = false and take
--   "<member>'s Cloud Machine" when assigned, or "Cloud Machine N" when nobody's. Personal accounts
--   are untouched.
--
-- ROLLBACK
-- --------
--   The code of the release before runs on this schema while no team_shared row exists. down.sql,
--   which Prisma does not read, refuses while any team_shared row exists, then removes the trigger,
--   function and columns and restores managed_runner_seat_chk.
--
-- LOCKS
-- -----
--   ACCESS EXCLUSIVE on managed_runner (rank 12's child, common/lock-order.ts), asked for 100 ms at
--   a time, 1 s apart, up to 100 tries (as 2432). Both added columns have constant defaults, so the
--   ALTER rewrites no row. The backfill updates managed_runner first and then runner, keeping the
--   repository's managed_runner -> runner lock order. prisma migrate deploy sends the file whole, as
--   one transaction. Nothing in it COMMITs.
--
-- NUMBERING
-- ---------
--   2547: on 2027-01-01 the highest number on any branch or local worktree was 2546
--   (2546_session_source_reason).
-- ══════════════════════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION managed_runner_team_shared_account_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."team_shared" THEN
    PERFORM 1 FROM "account" WHERE "id" = NEW."owner_id" AND "kind" = 'TEAM';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a Team Cloud Machine belongs to a team account'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'managed_runner_team_shared_account_chk';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "managed_runner" IN ACCESS EXCLUSIVE MODE;

      ALTER TABLE "managed_runner"
        ADD COLUMN "team_shared" BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN "custom_name" BOOLEAN NOT NULL DEFAULT false,
        DROP CONSTRAINT "managed_runner_seat_chk",
        ADD CONSTRAINT "managed_runner_seat_chk" CHECK (
          (NOT "team_shared" AND "seat" >= 1 AND "assigned_to_id" IS DISTINCT FROM "owner_id")
          OR ("team_shared" AND "seat" = 0 AND "assigned_to_id" IS NULL)
        );

      CREATE TRIGGER managed_runner_team_shared_account_trg
        BEFORE INSERT OR UPDATE OF "team_shared", "owner_id" ON "managed_runner"
        FOR EACH ROW
        WHEN (NEW."team_shared")
        EXECUTE FUNCTION managed_runner_team_shared_account_check();

      UPDATE "managed_runner" m
         SET "custom_name" = true
        FROM "account" a, "runner" r
       WHERE a."id" = m."owner_id" AND a."kind" = 'TEAM'
         AND r."id" = m."runner_id"
         AND NULLIF(btrim(r."display_name"), '') IS NOT NULL
         AND btrim(r."display_name") !~ '^Cloud Machine [1-9][0-9]*$';

      UPDATE "runner" r
         SET "display_name" = CASE
               WHEN m."assigned_to_id" IS NOT NULL AND NULLIF(btrim(u."name"), '') IS NOT NULL
                 THEN btrim(u."name") || '''s Cloud Machine'
               ELSE 'Cloud Machine ' || m."seat"
             END
        FROM "managed_runner" m
        JOIN "account" a ON a."id" = m."owner_id" AND a."kind" = 'TEAM'
        LEFT JOIN "user" u ON u."id" = m."assigned_to_id"
       WHERE r."id" = m."runner_id"
         AND NOT m."custom_name";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2547: managed_runner was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2547_team_cloud_machine) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
