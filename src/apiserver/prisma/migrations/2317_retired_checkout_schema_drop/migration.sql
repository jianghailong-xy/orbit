-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2317: what the abandoned-checkout feature left in the database goes: the table 0474 made, and the session column
-- and CHECK 0474 added for its Discard. The feature was removed end to end in c047d3a411; 2310 withdrew every Discard
-- still queued and kept these objects, unread, for that deploy's hand-over. This is the later migration 2310 promised,
-- in the two steps release_cause took (9d197408dc took the field out, 1443 dropped the column).
--
-- WHAT IT DROPS
-- -------------
--   ALTER TABLE session DROP CONSTRAINT session_commit_action_check   (0474)
--   ALTER TABLE session DROP COLUMN commit_action                      (0474)
--   DROP TABLE abandoned_checkout                                      (0474), with its primary key, its two indexes
--       (abandoned_checkout_session_id_key, abandoned_checkout_owner_id_runner_id_idx) and its foreign keys to
--       session and runner, whose triggers on those two tables go with them
-- The rows and the column's values go unarchived: a row was a runner's last report of a finished session's
-- uncommitted checkout, which no runner sends any more, and the column said whether a queued commit was a Discard.
-- Nothing has read either since c047d3a411.
--
-- WHAT DEPENDS ON THEM
-- --------------------
-- Before this file, only 0474 and 2310 name either object in this ledger, and 2310 only writes the column. So on a
-- database migrated this far, pg_depend lists nothing on session.commit_action but its own CHECK, and no function body
-- names the column or the table. The DO block checks both again on the database it runs on, under the lock, and
-- refuses to drop anything if something else is there: DROP COLUMN would take an index or a constraint on the column
-- with it silently, and pg_depend does not see a plpgsql body at all (1711). DROP TABLE, without CASCADE, refuses by
-- itself if a view or another table's foreign key still needs the table.
--
-- THE HAND-OVER: NOT BEFORE c047d3a411 RUNS ON EVERY APISERVER
-- ------------------------------------------------------------
-- An apiserver from before c047d3a411 reads and writes both objects (Prisma selects every column of a model it
-- declares, and it wrote the table on every runner's checkout report), so it fails once they are gone. This file must
-- reach a database only after every apiserver serving it runs c047d3a411 or later, never with that change or ahead of
-- it. From c047d3a411 on, no apiserver names either object, so each serves the database this file leaves.
--
-- ROLLBACK
-- --------
-- Irreversible: the rows and the values are gone. A rollback of the code to c047d3a411 or later works after this
-- file. A rollback to a release before c047d3a411 is not possible after it: that release reads and writes both.
--
-- LOCKS
-- -----
-- session first, as common/lock-order.ts requires (rank 30, and the commit relay took a session before the
-- abandoned_checkout row hanging off it): an explicit LOCK TABLE at the top of each try, so no other table is ever
-- held before it. DROP TABLE then takes abandoned_checkout, which nothing reads, and runner, which every runner call
-- reads, to remove the foreign key's triggers on it (as in 2167). All of it is ACCESS EXCLUSIVE for catalog
-- changes only: DROP COLUMN rewrites no row and DROP CONSTRAINT checks none. Asked for in one DO statement, 2 s at a
-- time, 1 s apart, up to 45 tries (1443, 2246), so a long reader makes it wait and try again rather than queue every
-- writer behind it; a failed try gives back every lock it took. prisma migrate deploy sends the file whole, as one
-- transaction. Nothing in it COMMITs.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2317: on 2026-12-18 main held up to 2314, with 2311 and 2312 among its own, and the highest number on any branch,
-- pushed landing candidate or local worktree was 2316 (2316_failure_code, on a project branch). Written as 2311, then
-- as 2312, on unmerged branches first. Can run twice: IF EXISTS throughout, and both checks find nothing once the
-- column and table are gone.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
  others text;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "session" IN ACCESS EXCLUSIVE MODE;

      SELECT string_agg(DISTINCT pg_describe_object(d.classid, d.objid, d.objsubid), ', ')
        INTO others
        FROM pg_depend d
        JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
       WHERE d.refclassid = 'pg_class'::regclass
         AND d.refobjid = '"session"'::regclass
         AND a.attname = 'commit_action'
         AND NOT (d.classid = 'pg_constraint'::regclass
                  AND d.objid IS NOT DISTINCT FROM (SELECT oid FROM pg_constraint
                                                     WHERE conrelid = '"session"'::regclass
                                                       AND conname = 'session_commit_action_check'));
      IF others IS NOT NULL THEN
        RAISE EXCEPTION 'session.commit_action is still used by %: nothing was dropped', others;
      END IF;

      -- pg_depend does not track what a function body names.
      SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text)
        INTO others
        FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND regexp_replace(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '/\*.*?\*/', '', 'g')
             ~* '\m(commit_action|abandoned_checkout)\M';
      IF others IS NOT NULL THEN
        RAISE EXCEPTION 'these functions still name session.commit_action or abandoned_checkout: %: nothing was dropped', others;
      END IF;

      ALTER TABLE "session" DROP CONSTRAINT IF EXISTS "session_commit_action_check";
      ALTER TABLE "session" DROP COLUMN IF EXISTS "commit_action";
      DROP TABLE IF EXISTS "abandoned_checkout";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE EXCEPTION '2317: "session", "abandoned_checkout" or "runner" was not free in 45 tries of 2 s each. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2317_retired_checkout_schema_drop) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
