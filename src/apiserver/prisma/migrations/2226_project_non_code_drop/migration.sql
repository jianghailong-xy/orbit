-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2226: project.non_code, non_code_set_by, non_code_set_by_session_id, non_code_set_at and
-- non_code_reason are dropped — the project "Delivers: Code / Not code" mark (0535, reason 0555),
-- removed by the owner's decision of 2026-12-04.
--
-- The removal (main 70e427a24e..2627bc935983d21383a2693cc81b57a09773ee16, live in production since
-- 2026-12-04 17:25Z) took the five fields out of schema.prisma, out of every client, out of runner-go's project_update/CLI,
-- and out of the apiserver DTO and done reads, and deliberately left the columns in the database:
-- Prisma selects every scalar column of `project`, so a replica still running the previous release
-- while this migration runs would fail every project read — the hand-over constraint
-- 1711_session_status_drop documents. This file ends it: the columns and the one constraint that
-- exists only for them go.
--
-- WHAT IT DROPS
-- -------------
--   CHECK project_non_code_set_by_chk            0535's, the three spellings of who wrote the mark
--   column project.non_code                      the mark, BOOLEAN NOT NULL DEFAULT false (0535)
--   column project.non_code_set_by               who wrote it last, OWNER or COORDINATOR (0535)
--   column project.non_code_set_by_session_id    the conversation a COORDINATOR wrote it from (0535)
--   column project.non_code_set_at               when (0535)
--   column project.non_code_reason               the short reason (0555)
-- No index or view names any of them, no trigger's UPDATE OF list names any of them, and no function
-- body in `public` names any of them — no migration ever put them in one.
--
-- WHAT DEPENDS ON THE COLUMNS
-- ---------------------------
-- A DROP COLUMN takes indexes and constraints with it silently, a trigger's column list blocks it
-- half-way (2BP01), and pg_depend does not see a plpgsql body at all (wiki pitfall). So, after the
-- CHECK is dropped and before any column is, the DO block refuses to run if pg_depend records
-- anything else on the five columns, or any function body in `public` still names them. Then nothing
-- has changed: the file is one transaction.
--
-- THE HAND-OVER: NOT BEFORE THE FIELD-REMOVAL RELEASE IS LIVE
-- -----------------------------------------------------------
-- The replica that serves while this runs must name the columns nowhere. The commit
-- 312b65bd7b took the fields out of schema.prisma; a release that
-- carries this file must start only after a release containing that commit is live on every
-- apiserver replica (production and any other deployment that takes migrations). The PG specs run
-- the server on the schema this file leaves, so nothing else of the removal release reads or writes
-- the columns.
--
-- ROLLBACK
-- --------
-- IRREVERSIBLE as a migration: the stored marks, their writers and their reasons are gone. A rollback
-- of the code to a release that still names the columns after this file runs needs them back:
-- scripts/project-non-code-drop-down.sql re-adds the five columns with their defaults and the CHECK.
--
-- LOCKS
-- -----
-- DROP CONSTRAINT and DROP COLUMN take ACCESS EXCLUSIVE on project, for catalog changes only (no row
-- is rewritten or checked). The lock is asked for first, in one DO statement, 2 s at a time, 1 s
-- apart, up to 45 tries (1711), so a long reader makes it wait and try again rather than queue every
-- writer behind it. The file holds a DO block, so prisma migrate deploy (7.10) sends it whole, as one
-- transaction. Nothing in it COMMITs.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2226: main, every project/*, pushed orbit/* and probe/* branch and every local worktree held at
-- most 2225 on 2026-12-07 (2210 and then 2223 were taken by other branches first). Can run twice:
-- IF EXISTS throughout, and the dependency check reads nothing once the columns are gone.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $noncode$
DECLARE
  tries integer := 0;
  others text;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "project" IN ACCESS EXCLUSIVE MODE;

      ALTER TABLE "project" DROP CONSTRAINT IF EXISTS "project_non_code_set_by_chk";

      -- Nothing but non_code's own default may still depend on the five columns.
      SELECT string_agg(DISTINCT pg_describe_object(d.classid, d.objid, d.objsubid), ', ')
        INTO others
        FROM pg_depend d
       WHERE d.refclassid = 'pg_class'::regclass
         AND d.refobjid = '"project"'::regclass
         AND d.refobjsubid IN (SELECT a.attnum FROM pg_attribute a
                                WHERE a.attrelid = '"project"'::regclass
                                  AND a.attname IN ('non_code', 'non_code_set_by', 'non_code_set_by_session_id',
                                                    'non_code_set_at', 'non_code_reason')
                                  AND NOT a.attisdropped)
         AND NOT (d.classid = 'pg_attrdef'::regclass AND d.objid IN (SELECT ad.oid FROM pg_attrdef ad
                    JOIN pg_attribute a ON a.attrelid = ad.adrelid AND a.attnum = ad.adnum
                   WHERE ad.adrelid = '"project"'::regclass
                     AND a.attname IN ('non_code', 'non_code_set_by', 'non_code_set_by_session_id',
                                       'non_code_set_at', 'non_code_reason')));
      IF others IS NOT NULL THEN
        RAISE EXCEPTION 'PROJECT_NON_CODE_STILL_NAMED: the non-code columns are still used by %: nothing was dropped', others;
      END IF;

      -- pg_depend does not track what a function body names.
      SELECT string_agg(p.proname, ', ' ORDER BY p.proname)
        INTO others
        FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.prokind IN ('f', 'p')
         AND regexp_replace(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '/\*.*?\*/', '', 'g') ~* '\mnon_code';
      IF others IS NOT NULL THEN
        RAISE EXCEPTION 'PROJECT_NON_CODE_STILL_NAMED: these functions still name the non-code columns: %: nothing was dropped', others;
      END IF;

      ALTER TABLE "project" DROP COLUMN IF EXISTS "non_code";
      ALTER TABLE "project" DROP COLUMN IF EXISTS "non_code_set_by";
      ALTER TABLE "project" DROP COLUMN IF EXISTS "non_code_set_by_session_id";
      ALTER TABLE "project" DROP COLUMN IF EXISTS "non_code_set_at";
      ALTER TABLE "project" DROP COLUMN IF EXISTS "non_code_reason";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $noncode$;
