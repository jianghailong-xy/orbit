-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2360: a piece of work names its people and who may see it (docs/team-design.md §5, §7.1).
--
-- WHAT IT ADDS
-- ------------
--   session, task, project, schedule
--     requested_by_id  the person who asked for it, or asked the agent that made it
--     responsible_id   the person who answers for it now; the requester until it is handed over
--     visibility       PRIVATE (its people) or TEAM (every member). It counts on the work that stands alone: a task in a
--                      project, a task's session and everything else under a piece of work follow it, and their own value
--                      is never read (auth/work-visibility.ts)
--   conversation_turn.sent_by_id
--                      the member who sent this turn. NULL for every other turn (a session's, a guest's, a Feishu
--                      sender's, the platform's) and for one written before this file, when only the account's own
--                      person could send
--   work_people_default(), on INSERT into the four
--                      fills what the statement left out: in a person's own account that person asked for it, and the
--                      requester answers for it. So a personal account's work always has its person, whoever inserts it:
--                      an apiserver of the release before, still serving during the hand-over, included. In a team there
--                      is nobody to assume, so a row that names no one is PRIVATE to no one rather than shown to all.
-- 2361 fills the rows already there.
--
-- A deleted person leaves the work in place with nobody named (ON DELETE SET NULL). The four keys to "user" are taken
-- FOR KEY SHARE by an INSERT, as session.creator_id's is; only closing or deleting that person conflicts with it.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it neither reads nor writes these columns, and the trigger fills
-- them for it.
--
-- LOCKS
-- -----
-- ACCESS EXCLUSIVE on the five tables and SHARE ROW EXCLUSIVE on "user", for catalog changes only: the columns are
-- nullable or have a constant default, and the keys are NOT VALID, so no row is read or rewritten. Asked for 100 ms at
-- a time, all given back when one is not free, 1 s apart, up to 100 tries (as 2344), so no request queues behind it.
-- prisma migrate deploy sends the file whole, as one transaction. Nothing in it COMMITs.
--
-- NUMBERING
-- ---------
-- 2360: on 2026-12-22 the highest number on any branch or local worktree was 2356.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

CREATE TYPE "work_visibility" AS ENUM ('PRIVATE', 'TEAM');

CREATE FUNCTION "work_people_default"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."requested_by_id" IS NULL THEN
    SELECT "id" INTO NEW."requested_by_id" FROM "user" WHERE "id" = NEW."owner_id";
  END IF;
  IF NEW."responsible_id" IS NULL THEN
    NEW."responsible_id" := NEW."requested_by_id";
  END IF;
  RETURN NEW;
END
$$;

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "session"
        ADD COLUMN "requested_by_id" UUID,
        ADD COLUMN "responsible_id" UUID,
        ADD COLUMN "visibility" "work_visibility" NOT NULL DEFAULT 'PRIVATE',
        ADD CONSTRAINT "session_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "user" ("id")
          ON DELETE SET NULL ON UPDATE CASCADE NOT VALID,
        ADD CONSTRAINT "session_responsible_id_fkey" FOREIGN KEY ("responsible_id") REFERENCES "user" ("id")
          ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "project"
        ADD COLUMN "requested_by_id" UUID,
        ADD COLUMN "responsible_id" UUID,
        ADD COLUMN "visibility" "work_visibility" NOT NULL DEFAULT 'PRIVATE',
        ADD CONSTRAINT "project_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "user" ("id")
          ON DELETE SET NULL ON UPDATE CASCADE NOT VALID,
        ADD CONSTRAINT "project_responsible_id_fkey" FOREIGN KEY ("responsible_id") REFERENCES "user" ("id")
          ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "task"
        ADD COLUMN "requested_by_id" UUID,
        ADD COLUMN "responsible_id" UUID,
        ADD COLUMN "visibility" "work_visibility" NOT NULL DEFAULT 'PRIVATE',
        ADD CONSTRAINT "task_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "user" ("id")
          ON DELETE SET NULL ON UPDATE CASCADE NOT VALID,
        ADD CONSTRAINT "task_responsible_id_fkey" FOREIGN KEY ("responsible_id") REFERENCES "user" ("id")
          ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "schedule"
        ADD COLUMN "requested_by_id" UUID,
        ADD COLUMN "responsible_id" UUID,
        ADD COLUMN "visibility" "work_visibility" NOT NULL DEFAULT 'PRIVATE',
        ADD CONSTRAINT "schedule_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "user" ("id")
          ON DELETE SET NULL ON UPDATE CASCADE NOT VALID,
        ADD CONSTRAINT "schedule_responsible_id_fkey" FOREIGN KEY ("responsible_id") REFERENCES "user" ("id")
          ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "conversation_turn"
        ADD COLUMN "sent_by_id" UUID,
        ADD CONSTRAINT "conversation_turn_sent_by_id_fkey" FOREIGN KEY ("sent_by_id") REFERENCES "user" ("id")
          ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
      CREATE TRIGGER "session_people_default" BEFORE INSERT ON "session"
        FOR EACH ROW WHEN (NEW."requested_by_id" IS NULL OR NEW."responsible_id" IS NULL) EXECUTE FUNCTION "work_people_default"();
      CREATE TRIGGER "project_people_default" BEFORE INSERT ON "project"
        FOR EACH ROW WHEN (NEW."requested_by_id" IS NULL OR NEW."responsible_id" IS NULL) EXECUTE FUNCTION "work_people_default"();
      CREATE TRIGGER "task_people_default" BEFORE INSERT ON "task"
        FOR EACH ROW WHEN (NEW."requested_by_id" IS NULL OR NEW."responsible_id" IS NULL) EXECUTE FUNCTION "work_people_default"();
      CREATE TRIGGER "schedule_people_default" BEFORE INSERT ON "schedule"
        FOR EACH ROW WHEN (NEW."requested_by_id" IS NULL OR NEW."responsible_id" IS NULL) EXECUTE FUNCTION "work_people_default"();
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2360: a table was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2360_work_people) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
