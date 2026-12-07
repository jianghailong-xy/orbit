-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 1910: session.codex_sandbox_unavailable goes. 1450 added it; the Orbit Cloud Pod became Codex's sandbox by rule
-- (293eaedc01, 75d359526b), and the field left schema.prisma, the runner-link event ingest and the session read.
--
-- WHAT IT CHANGES
-- ---------------
--   ALTER TABLE session DROP COLUMN codex_sandbox_unavailable   (1450, BOOLEAN NOT NULL DEFAULT false)
--
-- WHAT DEPENDS ON THE COLUMN
-- --------------------------
-- 1450 gave it a constant default and no constraint, index, trigger or view. Nothing in src/apiserver/src names it.
-- The DO block below checks pg_depend on the database it runs on and refuses to drop anything if another object
-- depends on the column. The column's own default expression is the only object allowed (it is dropped with it).
--
-- WHY NOW, AND WHY NOT EARLIER
-- ----------------------------
-- Prisma selects every column of a model it declares, so the column can go only one release after the field left
-- schema.prisma. Production runs main 73353ca33b, which contains 75d359526b and has no such field; there is one
-- apiserver deployment, so no server still selects the column.
--
-- ROLLBACK
-- --------
-- Irreversible: the values are gone (they were already unread and unwritten). Code from before 75d359526b selects
-- the column and cannot run after this file; the code since then does not name it.
--
-- LOCKS
-- -----
-- ACCESS EXCLUSIVE on session for a catalog change only (DROP COLUMN rewrites no row). Asked for in one DO
-- statement, 2 s at a time, 1 s apart, up to 45 tries, as 1443 does, so a long reader makes it wait and try again
-- rather than queue every writer behind it. prisma migrate deploy sends the DO block whole, as one transaction.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 1910: after 1900 (the highest on main, 73353ca33b). Renumber against main before landing. Can run twice: IF EXISTS,
-- and the dependency check reads nothing once the column is gone.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
  others text;
BEGIN
  SELECT string_agg(DISTINCT pg_describe_object(d.classid, d.objid, d.objsubid), ', ')
    INTO others
    FROM pg_depend d
    JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
   WHERE d.refclassid = 'pg_class'::regclass
     AND d.refobjid = '"session"'::regclass
     AND a.attname = 'codex_sandbox_unavailable'
     AND NOT (d.classid = 'pg_attrdef'::regclass);
  IF others IS NOT NULL THEN
    RAISE EXCEPTION 'session.codex_sandbox_unavailable is still used by %: nothing was dropped', others;
  END IF;

  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "session" DROP COLUMN IF EXISTS "codex_sandbox_unavailable";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
