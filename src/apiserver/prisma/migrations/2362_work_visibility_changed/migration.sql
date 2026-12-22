-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2362: a change to who may see a piece of team work is announced (docs/team-design.md §7.1).
--
-- WHAT IT ADDS
-- ------------
-- Triggers that announce, on the channel orbit_work_visibility, the account whose work changed hands or scope: its
-- visibility or its people, or the parent it follows (a task's project, a session's task, a project's coordinator
-- session). Every apiserver then asks again, for each stream it has open in that account, whether its reader still sees
-- what it shows, and ends the ones that do not (auth/work-visibility-watch.ts). In the database, as 2343's are, so no
-- path that changes it can forget. pg_notify is transactional, and one transaction announces an account once however
-- many rows it writes.
--
-- A person's own account announces nothing: they see all of it, whatever these columns say. The function asks that
-- itself, by the account's primary key, and it runs only for a row whose value really changed.
--
-- ROLLBACK
-- --------
-- The code of the release before does not listen on this channel.
--
-- LOCKS
-- -----
-- SHARE ROW EXCLUSIVE on the four tables, for CREATE TRIGGER, asked for as 2360 asks: 100 ms at a time, all given back
-- when one is not free, 1 s apart, up to 100 tries. After 2361, so its UPDATEs run none of these.
-- prisma migrate deploy sends the file whole, as one transaction. Nothing in it COMMITs.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

CREATE FUNCTION "work_visibility_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "account" WHERE "id" = NEW."owner_id" AND "kind" = 'TEAM') THEN
    PERFORM pg_notify('orbit_work_visibility', NEW."owner_id"::text);
  END IF;
  RETURN NULL;
END
$$;

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      CREATE TRIGGER "session_visibility_changed"
        AFTER UPDATE OF "visibility", "requested_by_id", "responsible_id", "task_id", "context_task_id" ON "session"
        FOR EACH ROW WHEN ((OLD."visibility", OLD."requested_by_id", OLD."responsible_id", OLD."task_id", OLD."context_task_id")
          IS DISTINCT FROM (NEW."visibility", NEW."requested_by_id", NEW."responsible_id", NEW."task_id", NEW."context_task_id"))
        EXECUTE FUNCTION "work_visibility_changed"();
      CREATE TRIGGER "project_visibility_changed"
        AFTER UPDATE OF "visibility", "requested_by_id", "responsible_id", "coordinator_session_id" ON "project"
        FOR EACH ROW WHEN ((OLD."visibility", OLD."requested_by_id", OLD."responsible_id", OLD."coordinator_session_id")
          IS DISTINCT FROM (NEW."visibility", NEW."requested_by_id", NEW."responsible_id", NEW."coordinator_session_id"))
        EXECUTE FUNCTION "work_visibility_changed"();
      CREATE TRIGGER "task_visibility_changed"
        AFTER UPDATE OF "visibility", "requested_by_id", "responsible_id", "project_id" ON "task"
        FOR EACH ROW WHEN ((OLD."visibility", OLD."requested_by_id", OLD."responsible_id", OLD."project_id")
          IS DISTINCT FROM (NEW."visibility", NEW."requested_by_id", NEW."responsible_id", NEW."project_id"))
        EXECUTE FUNCTION "work_visibility_changed"();
      CREATE TRIGGER "schedule_visibility_changed"
        AFTER UPDATE OF "visibility", "requested_by_id", "responsible_id" ON "schedule"
        FOR EACH ROW WHEN ((OLD."visibility", OLD."requested_by_id", OLD."responsible_id")
          IS DISTINCT FROM (NEW."visibility", NEW."requested_by_id", NEW."responsible_id"))
        EXECUTE FUNCTION "work_visibility_changed"();
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2362: a table was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2362_work_visibility_changed) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
