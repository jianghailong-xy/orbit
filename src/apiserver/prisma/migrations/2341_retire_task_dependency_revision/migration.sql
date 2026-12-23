-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2341: task_dependency_revision is dropped, with the four triggers and five functions 0132 added for it
-- (architecture review F8, project "Database triggers the application can see").
--
-- 0132 made the table the version a Coordinator dispatch decision locked FOR SHARE while it read a task's
-- prerequisite set. That decision, its only reader, was deleted with the coordinator loop in 6418a1e5
-- (2026-08-23). Since then nothing has read the table: no application code, no other function, view,
-- constraint or index. Every task insert still seeded a row and every dependency write still locked and
-- advanced rows, for nobody. `task_dispatch_epoch` (0137) has the same shape and IS read: it is not touched.
--
-- WHAT IT DROPS
-- -------------
--   trigger task_dependency_revision_seed on task            function task_dependency_revision_seed()
--   trigger task_dependency_revision_insert on task_dependency function task_dependency_revision_bump_insert()
--   trigger task_dependency_revision_update on task_dependency function task_dependency_revision_bump_update()
--   trigger task_dependency_revision_delete on task_dependency function task_dependency_revision_bump_delete()
--                                                            function task_dependency_revision_advance(uuid[])
--   table task_dependency_revision (its primary key and its foreign key onto task go with it)
-- `session_dispatch_dependency_check`, which 0132 also added, stays: it reads task_dependency and task, not this
-- table, and it is what refuses a session that starts work on a task whose prerequisites are not DONE.
--
-- WHAT DEPENDS ON THEM
-- --------------------
-- Before anything is dropped, the DO block refuses to run if pg_depend records any object other than the
-- table's own index, constraints, default and row type depending on the table, or any trigger other than the
-- four above depending on the five functions, or if any other function body in `public`, comments taken out,
-- still names `task_dependency_revision`. pg_depend does not see inside a plpgsql body, which is why the
-- second check exists. One live function names the table in a comment only: session_admission_lock_order(),
-- as 0134 wrote it and 1422 and 2331 restated it; a comment is not a reference. If a check refuses, nothing
-- has changed: the file is one transaction.
--
-- ROLLBACK
-- --------
-- None needed for the code. The release before this file does not read or write the table (its Prisma client
-- still declares the model but no query names it), so rolling the apiserver back runs on the schema this file
-- leaves, with no schema change. The counters it drops meant nothing: a revision was only ever compared with
-- itself, by the reader that is gone. Putting the objects back would mean restating 0132's table, backfill,
-- triggers and functions; nothing needs them.
--
-- LOCKS
-- -----
-- DROP TRIGGER takes ACCESS EXCLUSIVE on the table it is on, and DROP TABLE takes it on the dropped table and,
-- for its foreign key, on task. So all three are asked for first, at that mode, in the rank order of
-- common/lock-order.ts: task (50), task_dependency (60), task_dependency_revision (70). Nothing later asks for
-- a stronger mode on a table already held, so there is no lock upgrade (2227 deadlocked in production on one).
-- Each try waits 2 s at most, 1 s apart, up to 45 tries (1711, 2255), so an older apiserver's open transaction
-- on task makes this wait and try again rather than queue every writer behind it; each failed try says so in a
-- NOTICE. The file is one DO
-- statement, so prisma migrate deploy sends it whole, as one transaction. Catalog changes only: no row of
-- task, task_dependency or task_dispatch_epoch is written.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2341: main and every project/* and orbit/* branch held at most 2336 on 2026-12-21. Not a multiple of 10.
-- Can run twice: when none of the ten objects is left, the block returns before it locks anything, and every
-- drop says IF EXISTS.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $retire_task_dependency_revision$
DECLARE
  tries integer := 0;
  others text;
  fns oid[];
BEGIN
  IF to_regclass('public.task_dependency_revision') IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('task_dependency_revision_seed', 'task_dependency_revision_bump_insert',
                            'task_dependency_revision_bump_update', 'task_dependency_revision_bump_delete',
                            'task_dependency_revision_advance'))
     AND NOT EXISTS (
       SELECT 1 FROM pg_trigger t
        WHERE NOT t.tgisinternal
          AND t.tgname IN ('task_dependency_revision_seed', 'task_dependency_revision_insert',
                           'task_dependency_revision_update', 'task_dependency_revision_delete')) THEN
    RETURN;
  END IF;

  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "task" IN ACCESS EXCLUSIVE MODE;
      LOCK TABLE "task_dependency" IN ACCESS EXCLUSIVE MODE;
      IF to_regclass('public.task_dependency_revision') IS NOT NULL THEN
        LOCK TABLE "task_dependency_revision" IN ACCESS EXCLUSIVE MODE;
      END IF;

      -- 1. Nothing else may depend on the table: only its own index, constraints, default and row type.
      IF to_regclass('public.task_dependency_revision') IS NOT NULL THEN
        SELECT string_agg(DISTINCT pg_describe_object(d.classid, d.objid, d.objsubid), ', ')
          INTO others
          FROM pg_depend d
         WHERE d.refclassid = 'pg_class'::regclass
           AND d.refobjid = 'public.task_dependency_revision'::regclass
           AND d.deptype <> 'i'
           AND NOT (d.classid = 'pg_constraint'::regclass AND d.objid IN (
                 SELECT c.oid FROM pg_constraint c WHERE c.conrelid = 'public.task_dependency_revision'::regclass))
           AND NOT (d.classid = 'pg_class'::regclass AND d.objid IN (
                 SELECT i.indexrelid FROM pg_index i WHERE i.indrelid = 'public.task_dependency_revision'::regclass))
           AND NOT (d.classid = 'pg_attrdef'::regclass AND d.objid IN (
                 SELECT ad.oid FROM pg_attrdef ad WHERE ad.adrelid = 'public.task_dependency_revision'::regclass));
        IF others IS NOT NULL THEN
          RAISE EXCEPTION 'TASK_DEPENDENCY_REVISION_STILL_USED: % depends on task_dependency_revision: nothing was dropped', others;
        END IF;
      END IF;

      -- 2. Nothing but the four triggers may run or reference the five functions.
      SELECT array_agg(p.oid) INTO fns
        FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('task_dependency_revision_seed', 'task_dependency_revision_bump_insert',
                           'task_dependency_revision_bump_update', 'task_dependency_revision_bump_delete',
                           'task_dependency_revision_advance');
      SELECT string_agg(DISTINCT pg_describe_object(d.classid, d.objid, d.objsubid), ', ')
        INTO others
        FROM pg_depend d
       WHERE d.refclassid = 'pg_proc'::regclass
         AND d.refobjid = ANY(COALESCE(fns, '{}'))
         AND NOT (d.classid = 'pg_trigger'::regclass AND d.objid IN (
               SELECT t.oid FROM pg_trigger t
                WHERE (t.tgrelid = 'public.task'::regclass AND t.tgname = 'task_dependency_revision_seed')
                   OR (t.tgrelid = 'public.task_dependency'::regclass
                       AND t.tgname IN ('task_dependency_revision_insert', 'task_dependency_revision_update',
                                        'task_dependency_revision_delete'))));
      IF others IS NOT NULL THEN
        RAISE EXCEPTION 'TASK_DEPENDENCY_REVISION_STILL_USED: % depends on a task_dependency_revision function: nothing was dropped', others;
      END IF;

      -- 3. No other function body may name the table or a function, comments taken out.
      SELECT string_agg(p.proname, ', ' ORDER BY p.proname)
        INTO others
        FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p')
         AND NOT p.oid = ANY(COALESCE(fns, '{}'))
         AND regexp_replace(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '/\*.*?\*/', '', 'g')
             ~* 'task_dependency_revision';
      IF others IS NOT NULL THEN
        RAISE EXCEPTION 'TASK_DEPENDENCY_REVISION_STILL_USED: these functions still name task_dependency_revision: %: nothing was dropped', others;
      END IF;

      -- 4. The drops: triggers, then the functions they ran, then the table.
      DROP TRIGGER IF EXISTS "task_dependency_revision_insert" ON "task_dependency";
      DROP TRIGGER IF EXISTS "task_dependency_revision_update" ON "task_dependency";
      DROP TRIGGER IF EXISTS "task_dependency_revision_delete" ON "task_dependency";
      DROP TRIGGER IF EXISTS "task_dependency_revision_seed" ON "task";
      DROP FUNCTION IF EXISTS "task_dependency_revision_bump_insert"();
      DROP FUNCTION IF EXISTS "task_dependency_revision_bump_update"();
      DROP FUNCTION IF EXISTS "task_dependency_revision_bump_delete"();
      DROP FUNCTION IF EXISTS "task_dependency_revision_advance"(UUID[]);
      DROP FUNCTION IF EXISTS "task_dependency_revision_seed"();
      DROP TABLE IF EXISTS "task_dependency_revision";

      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE;
      END IF;
      RAISE NOTICE 'task_dependency_revision retirement: a lock was not available (%), try % of 45 failed; retrying in 1 s',
        SQLSTATE, tries;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $retire_task_dependency_revision$;
