-- One batch of moving the task lists into labels and projects (docs/task-list-removal-design.md §4). It writes
-- production rows and needs the owner's go. scripts/task-list-migration.sh runs it until it answers `done`.
--
-- A batch takes the first visible list and, in one transaction: gives that list's instructions and cap to the
-- projects its unfinished tasks are in, moves up to 500 of its tasks out of it, and deletes the list once it has
-- none. The list's own rows are the worklist, so a batch that fails or is killed leaves nothing half done and the
-- next one carries on.
--
-- A moved task gains the list's title as a label. If the list is paused, or the task is held, it also stops
-- running on its own and its hold is lifted, as deleting a list has always done: with no list, nobody could lift
-- the hold. `updated_at` is left alone on purpose: it is read as when the task last did something
-- (projects/project-list-rollup.ts, wiki/wiki-maintenance.ts).
--
-- Hidden lists are left: they are the wiki's own, and wiki/wiki-maintenance.ts tells its old maintenance runs
-- from real work by them.
--
-- It refuses, and writes nothing, while any visible list cannot be moved: see the checks below.
-- Locks, in the order of common/lock-order.ts: user, account, task_list, project, task.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '60s';

DO $$
DECLARE
  batch CONSTANT int := 500;
  l record;
  label text;
  section text;
  moved int;
  stopped int;
  problem text;
BEGIN
  SELECT string_agg(why, '; ') INTO problem FROM (
    SELECT format('list %s has %s unfinished tasks in no project', t.list_id, count(*)) AS why
      FROM task t JOIN task_list x ON x.id = t.list_id AND NOT x.hidden
     WHERE t.project_id IS NULL AND t.status IN ('OPEN', 'IN_PROGRESS') GROUP BY t.list_id
    UNION ALL
    SELECT format('list %s has no title', id) FROM task_list WHERE NOT hidden AND btrim(title) = ''
    UNION ALL
    SELECT format('list %s has %s tasks with 16 labels already', t.list_id, count(*))
      FROM task t JOIN task_list x ON x.id = t.list_id AND NOT x.hidden
     WHERE cardinality(t.labels) >= 16 AND NOT btrim(left(btrim(x.title), 64)) = ANY(t.labels) GROUP BY t.list_id
    UNION ALL
    SELECT format('project %s would hold more than 20000 characters of instructions', p.id)
      FROM (SELECT DISTINCT project_id, list_id FROM task
             WHERE project_id IS NOT NULL AND list_id IS NOT NULL AND status IN ('OPEN', 'IN_PROGRESS')) pair
      JOIN task_list x ON x.id = pair.list_id AND NOT x.hidden AND btrim(x.instructions) <> ''
      JOIN project p ON p.id = pair.project_id
     GROUP BY p.id
    HAVING char_length(coalesce(p.instructions, '')) + sum(char_length(x.instructions) + 200) > 20000
  ) checks;
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION 'TASK_LIST_MIGRATION_REFUSED: %', problem;
  END IF;

  SELECT id, owner_id INTO l FROM task_list WHERE NOT hidden ORDER BY id LIMIT 1;
  IF NOT FOUND THEN
    PERFORM set_config('orbit.task_list_migration', 'done', true);
    RETURN;
  END IF;
  PERFORM 1 FROM "user" WHERE id = l.owner_id FOR NO KEY UPDATE;
  PERFORM 1 FROM account WHERE id = l.owner_id FOR UPDATE;
  -- STRICT: a list somebody deleted while this waited fails the batch, and the next one starts afresh.
  SELECT id, owner_id, title, instructions, paused, max_concurrent INTO STRICT l
    FROM task_list WHERE id = l.id FOR UPDATE;
  label := btrim(left(btrim(l.title), 64));

  PERFORM 1 FROM project
   WHERE id IN (SELECT project_id FROM task WHERE list_id = l.id AND status IN ('OPEN', 'IN_PROGRESS'))
   ORDER BY id FOR NO KEY UPDATE;
  IF btrim(l.instructions) <> '' THEN
    section := format(E'## %s\n\nFor the tasks labeled "%s":\n\n%s', label, label, btrim(l.instructions));
    UPDATE project
       SET instructions = CASE WHEN btrim(instructions) <> '' THEN instructions || E'\n\n' || section ELSE section END,
           updated_at = now()
     WHERE id IN (SELECT project_id FROM task WHERE list_id = l.id AND status IN ('OPEN', 'IN_PROGRESS'));
    -- The projects have it now: a later batch of this list must not add it again.
    UPDATE task_list SET instructions = NULL WHERE id = l.id;
  END IF;
  -- Only ever lower. The cap is one of the fields projects.service.ts counts in config_revision.
  UPDATE project
     SET max_concurrent_tasks = l.max_concurrent, config_revision = config_revision + 1, updated_at = now()
   WHERE max_concurrent_tasks > l.max_concurrent
     AND id IN (SELECT project_id FROM task WHERE list_id = l.id AND status IN ('OPEN', 'IN_PROGRESS'));

  WITH page AS (
    SELECT id, auto_run_when_ready AND (l.paused OR dispatch_hold) AS stops
      FROM task WHERE list_id = l.id ORDER BY id LIMIT batch FOR UPDATE
  ), written AS (
    UPDATE task t
       SET labels = CASE WHEN label = ANY(t.labels) THEN t.labels ELSE array_append(t.labels, label) END,
           auto_run_when_ready = t.auto_run_when_ready AND NOT page.stops,
           dispatch_hold = false,
           list_id = NULL
      FROM page WHERE t.id = page.id
    RETURNING page.stops
  )
  SELECT count(*), count(*) FILTER (WHERE stops) INTO moved, stopped FROM written;

  IF moved < batch THEN
    DELETE FROM task_list WHERE id = l.id;
  END IF;
  PERFORM set_config('orbit.task_list_migration',
    format('list %s: %s tasks moved, %s stopped running on their own%s', l.id, moved, stopped,
           CASE WHEN moved < batch THEN ', list deleted' ELSE '' END), true);
END $$;

SELECT current_setting('orbit.task_list_migration') AS result;
COMMIT;
