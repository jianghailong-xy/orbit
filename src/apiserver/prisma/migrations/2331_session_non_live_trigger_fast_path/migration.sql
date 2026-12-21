-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2331: session_project_capacity_serialize() and session_admission_lock_order() return early for
-- rows that are live neither before nor after the write.
--
-- WHAT WAS WRONG
-- --------------
-- Both BEFORE INSERT OR DELETE (and BEFORE UPDATE) row triggers on `session` already compute
-- `old_live` and `new_live` (`task_id IS NOT NULL AND deleted_at IS NULL AND finished_at IS NULL`),
-- but their only early return was for `TG_OP = 'UPDATE' AND old_live = new_live AND <unchanged>`.
-- Every INSERT or DELETE of a non-live session (released `finished_at IS NOT NULL`, soft-deleted
-- `deleted_at IS NOT NULL`, or task-less `task_id IS NULL`), and every UPDATE moving `task_id` or
-- `starts_task_work` between two non-live states, still queried `task`, took task/project locks,
-- and bumped `project.updated_at`.
--
-- Measured on PostgreSQL 16 (2026-12-20, orbit-ws04) with `EXPLAIN (ANALYZE)` inserting 1,000
-- released sessions:
--   * before: session_project_capacity_serialize 314 ms, session_admission_lock_order 234 ms
--     (~6,978 ms when PL/pgSQL kept a generic plan cached from when `task` was small, seq-scanning
--     `task` per row);
--   * after the guard: 5.6 ms and 7.6 ms.
-- This was the root cause of `session-claim-index.pg.spec.ts` subtest (5) timing out at 600 s while
-- seeding 100,000 released sessions.
--
-- WHAT CHANGES
-- ------------
-- Both functions are replaced with their exact current bodies (from 1421 and 1422; 1711 recreated
-- only the UPDATE triggers, not the functions) plus one early return immediately after `old_live`
-- and `new_live` are computed, before `new_work_live` and before anything reads or locks `task` or
-- `project`:
--
--   IF NOT old_live AND NOT new_live THEN
--     IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
--     RETURN NEW;
--   END IF;
--
-- The existing UPDATE early return stays in place after it. Nothing else in either function changes.
--
-- WHY EVERY LIVE TRANSITION IS UNCHANGED
-- --------------------------------------
-- `old_live` and `new_live` are strictly boolean (`TG_OP <> ... AND ... IS [NOT] NULL`). The added
-- branch runs ONLY when `old_live = false AND new_live = false`:
--   * entering live (`false -> true`: INSERT of a live session, UPDATE reviving/restoring/binding a
--     live session): `NOT old_live AND NOT new_live` is false — unchanged;
--   * leaving live (`true -> false`: DELETE of a live session, UPDATE releasing/soft-deleting/
--     unbinding a live session): `NOT old_live AND NOT new_live` is false — unchanged;
--   * staying live (`true -> true`: UPDATE of a live session, including changing `task_id` or
--     `starts_task_work`): `NOT old_live AND NOT new_live` is false — unchanged;
--   * non-live to non-live (`false -> false`: INSERT or DELETE of a released, soft-deleted, or
--     task-less session, or UPDATE between two non-live states): skips locking `project`/`task`,
--     checking `new_work_live` (always false when `new_live` is false), and bumping
--     `project.updated_at`.
--
-- No other BEFORE trigger on `session` locks `task` or `project` when `NOT new_live`
-- (`session_superseded_task_guard` already returns early when `NEW.task_id IS NULL`,
-- `NEW.finished_at IS NOT NULL`, or `NEW.deleted_at IS NOT NULL`, and does not run on DELETE).
-- Nothing in capacity, admission, or epoch logic relies on `project.updated_at` being bumped by a
-- non-live session write (`session` has its own `session_open_list_epoch_*` triggers; readers of
-- `project.updatedAt` use it only as a display timestamp or as a CANCELLED project's settlement
-- fallback in `projectSettledAt`).
--
-- LOCKS, NUMBERING, RE-RUNNABILITY
-- --------------------------------
-- Functions only (`CREATE OR REPLACE FUNCTION`): takes no table lock and is safe to re-run. No
-- trigger definitions change.
-- 2331: `origin/main` uses up to 2320 and all other git refs and local worktrees on this host use
-- up to 2330 (scanned 2026-12-21).
-- ══════════════════════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.session_project_capacity_serialize()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE old_live boolean; new_live boolean;
BEGIN
  -- Held is `finished_at` null: the four held statuses exactly (session_release_fact_chk, 1401/1402).
  old_live := TG_OP <> 'INSERT' AND OLD."task_id" IS NOT NULL
    AND OLD."deleted_at" IS NULL
    AND OLD."finished_at" IS NULL;
  new_live := TG_OP <> 'DELETE' AND NEW."task_id" IS NOT NULL
    AND NEW."deleted_at" IS NULL
    AND NEW."finished_at" IS NULL;
  IF NOT old_live AND NOT new_live THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND old_live = new_live
     AND OLD."task_id" IS NOT DISTINCT FROM NEW."task_id" THEN
    RETURN NEW;
  END IF;
  UPDATE "project" SET "updated_at" = CURRENT_TIMESTAMP
   WHERE "id" IN (
     SELECT "project_id" FROM "task"
      WHERE "id" IN (
        CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD."task_id" END,
        CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW."task_id" END
      ) AND "project_id" IS NOT NULL
   );
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.session_admission_lock_order()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE old_live boolean; new_live boolean; new_work_live boolean; ordered UUID;
        scope_before UUID[]; scope_after UUID[];
        policy text; child_id uuid; task_owner uuid;
BEGIN
  -- Held is `finished_at` null: the four held statuses exactly (session_release_fact_chk, 1401/1402).
  old_live := TG_OP <> 'INSERT' AND OLD."task_id" IS NOT NULL
    AND OLD."deleted_at" IS NULL
    AND OLD."finished_at" IS NULL;
  new_live := TG_OP <> 'DELETE' AND NEW."task_id" IS NOT NULL
    AND NEW."deleted_at" IS NULL
    AND NEW."finished_at" IS NULL;
  IF NOT old_live AND NOT new_live THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  -- §13.1 AG6's scope: a row that is live AND claims to be doing the task's work. Reading it here
  -- rather than at the check keeps one definition of "this session occupies its task as work".
  new_work_live := new_live AND NEW."starts_task_work";

  -- The early return has to know about `starts_task_work` too, or every transition that turns it on
  -- — a terminal row revived, a soft-deleted row restored, a session rebound to another task, a
  -- conversation promoted to a work run — would skip the whole function while entering the exact
  -- state it guards. This is why the UPDATE trigger below lists that column: a trigger declared
  -- `UPDATE OF` a column set does not fire at all for a write that touches none of them.
  IF TG_OP = 'UPDATE' AND old_live = new_live
     AND OLD."task_id" IS NOT DISTINCT FROM NEW."task_id"
     AND OLD."starts_task_work" IS NOT DISTINCT FROM NEW."starts_task_work" THEN
    RETURN NEW;
  END IF;
  -- Which projects to take is read from the TASK rows, and that read is itself a guess until those
  -- rows are held: a task can be moved between this trigger's read and the capacity trigger's
  -- write, and then this transaction holds P1 while the write reaches for P2 — the same inversion,
  -- one step later.
  --
  -- So: read the scope, lock those projects, lock the task rows, then CONFIRM the scope did not
  -- move. Every acquisition after the first is NOWAIT, because each is taken with something already
  -- held and waiting is what builds a cycle. A confirmation that fails is a typed refusal with
  -- nothing written — never a wait, and never a retry loop inside a trigger.
  SELECT array_agg(DISTINCT t."project_id" ORDER BY t."project_id") INTO scope_before
    FROM "task" t
   WHERE t."id" IN (
     CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD."task_id" END,
     CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW."task_id" END
   ) AND t."project_id" IS NOT NULL;

  IF scope_before IS NOT NULL THEN
    FOREACH ordered IN ARRAY scope_before LOOP
      BEGIN
        PERFORM 1 FROM "project" p WHERE p."id" = ordered FOR NO KEY UPDATE NOWAIT;
      EXCEPTION WHEN lock_not_available THEN
        RAISE EXCEPTION
          'SESSION_PROJECT_BUSY: project % is being reconciled right now, so this session cannot be admitted in this transaction — nothing was written; retry',
          ordered
          USING ERRCODE = 'lock_not_available';
      END;
    END LOOP;
  END IF;

  BEGIN
    -- §13.1 AG6's linearization point, at 0130's mode and NOT a stronger one.
    --
    -- An earlier draft upgraded this to `FOR UPDATE` when the session starts task work, reasoning
    -- that admission has to exclude a child arriving and a `completion_policy` write landing. It
    -- does — but the exclusion is already provided from the OTHER side, and taking it from here as
    -- well cost something unrelated.
    --
    -- `task_aggregate_parent_shape_guard` (this migration, §4) fires on exactly those two writes
    -- and takes the parent `FOR UPDATE` itself. `FOR SHARE` conflicts with `FOR UPDATE`, so a
    -- child insert and a policy flip still cannot interleave with an admission: whichever arrives
    -- second waits or is refused, which is all the linearization needs.
    --
    -- What `FOR UPDATE` here DID do is conflict with `FOR KEY SHARE`, which is the mode an edge
    -- write's foreign keys take on the very same rows. Since 0132 an edge write holds those FK
    -- locks while it queues on `task_dependency_revision`, so a Coordinator dispatch inserting its
    -- Session mid-decision was refused `SESSION_TASK_BUSY` by a lock it did not need — measured,
    -- not argued: `dependency-revision.pg.spec.ts` is 10/10 with `FOR SHARE` and 7/10 with
    -- `FOR UPDATE`, and the two it loses are the dispatch-versus-edge barriers.
    PERFORM 1 FROM "task" t
     WHERE t."id" IN (
       CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD."task_id" END,
       CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW."task_id" END
     )
     ORDER BY t."id"
     FOR SHARE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION
      'SESSION_TASK_BUSY: this session''s task is being written right now, so the session cannot be admitted in this transaction — nothing was written; retry'
      USING ERRCODE = 'lock_not_available';
  END;

  SELECT array_agg(DISTINCT t."project_id" ORDER BY t."project_id") INTO scope_after
    FROM "task" t
   WHERE t."id" IN (
     CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD."task_id" END,
     CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW."task_id" END
   ) AND t."project_id" IS NOT NULL;

  IF scope_after IS DISTINCT FROM scope_before THEN
    RAISE EXCEPTION
      'SESSION_TASK_MOVED: this session''s task changed project while it was being admitted — nothing was written; retry'
      USING ERRCODE = 'lock_not_available';
  END IF;

  -- §13.1 AG6, asked under the `FOR UPDATE` taken above and therefore an answer that stays true
  -- until this transaction commits. Only for a row ENTERING live work: an @-mention conversation, a
  -- child session and an explicit `session_create` against a roll-up node are not dispatch, and
  -- reading a parent or asking it a question is a thing a person may legitimately do. 0130 draws
  -- the same line in the same place and for the same reason.
  IF new_work_live THEN
    -- Both facts off the row this transaction now holds `FOR UPDATE`, and the OWNER comes from the
    -- TASK, never from `NEW."owner_id"`. Nothing in the schema forces a session's owner to equal
    -- its task's — a raw insert, or a bug in an older writer, can produce a cross-owner row — and
    -- scoping the child lookup by the session's owner would let such a row read a genuine aggregate
    -- parent as childless and start work on it. The task's identity is what this rule is about.
    SELECT t."completion_policy", t."owner_id" INTO policy, task_owner
      FROM "task" t WHERE t."id" = NEW."task_id";
    IF FOUND AND policy <> 'MANUAL' THEN
      -- AG4 read forwards: the policy is inert on a childless task, so a childless task carrying
      -- one is an ordinary leaf and stays dispatchable. Existence, not a count. Owner-scoped and
      -- NOT project-scoped, because that is the scope `collectAggregationScope` walks — it runs for
      -- every task, including one in no project at all, and follows `parent_task_id` across a
      -- project boundary. The API refuses a cross-project parent (`assertParentEligible`), so the
      -- two scopes differ only for rows raw SQL produced, and there the wider one fails closed.
      SELECT c."id" INTO child_id
        FROM "task" c
       WHERE c."parent_task_id" = NEW."task_id" AND c."owner_id" = task_owner
       LIMIT 1;
      IF child_id IS NOT NULL THEN
        RAISE EXCEPTION
          'TASK_AGGREGATE_PARENT: task % is completed by aggregating its subtasks (%), so it has no work of its own to run. Run its subtasks, or set its completion policy to MANUAL.',
          NEW."task_id", policy
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
