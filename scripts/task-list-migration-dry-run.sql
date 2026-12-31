-- What moving every task list into projects and labels would do (docs/task-list-removal-design.md §4). Read-only:
-- one READ ONLY transaction, no table or row is written. It prints ids, counts and lengths, and no title,
-- instruction or other text a person wrote.
--
--   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/task-list-migration-dry-run.sql
--
-- "Unfinished" is OPEN or IN_PROGRESS. A label is at most 64 characters and a task holds at most 16
-- (src/apiserver/src/tasks/dto.ts); a project's instructions at most 20,000 (src/apiserver/src/projects/dto.ts).

BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '2s';

\echo '== 1. Totals'
SELECT count(*) AS lists,
       count(DISTINCT owner_id) AS owners,
       count(*) FILTER (WHERE paused) AS paused,
       count(*) FILTER (WHERE hidden) AS hidden,
       count(*) FILTER (WHERE foreman_stall_minutes IS NOT NULL) AS with_foreman,
       count(*) FILTER (WHERE verify_on_done) AS verify_on_done,
       count(*) FILTER (WHERE owner_session_id IS NOT NULL) AS with_steering_session,
       count(*) FILTER (WHERE pause_applied_epoch < pause_epoch) AS pause_not_applied_yet
  FROM task_list;

\echo '== 2. Each list: its label and its tasks'
WITH label AS (
  SELECT id, owner_id, left(btrim(title), 64) AS label, char_length(btrim(title)) AS title_length FROM task_list
), t AS (
  SELECT list_id,
         count(*) AS tasks,
         count(*) FILTER (WHERE status IN ('OPEN', 'IN_PROGRESS')) AS unfinished,
         count(*) FILTER (WHERE status IN ('OPEN', 'IN_PROGRESS') AND auto_run_when_ready) AS unfinished_auto_run,
         count(*) FILTER (WHERE status IN ('OPEN', 'IN_PROGRESS') AND project_id IS NULL) AS unfinished_in_no_project,
         count(DISTINCT project_id) FILTER (WHERE status IN ('OPEN', 'IN_PROGRESS')) AS projects,
         count(*) FILTER (WHERE cardinality(labels) >= 16) AS label_does_not_fit
    FROM task WHERE list_id IS NOT NULL GROUP BY list_id
)
SELECT l.owner_id, l.id AS list_id, l.paused, l.hidden, l.max_concurrent,
       char_length(l.instructions) AS instruction_length,
       coalesce(t.tasks, 0) AS tasks, coalesce(t.unfinished, 0) AS unfinished,
       CASE WHEN l.paused THEN coalesce(t.unfinished_auto_run, 0) ELSE 0 END AS auto_run_turned_off,
       coalesce(t.projects, 0) AS projects, coalesce(t.unfinished_in_no_project, 0) AS moved_to_a_new_project,
       label.title_length > 64 AS label_cut, label.label = '' AS label_empty,
       (SELECT count(*) - 1 FROM label o WHERE o.owner_id = l.owner_id AND o.label = label.label) AS lists_sharing_label,
       coalesce(t.label_does_not_fit, 0) AS label_does_not_fit,
       CASE WHEN l.hidden THEN 'left: the wiki''s own'
            WHEN t.tasks IS NULL THEN 'delete'
            WHEN t.unfinished = 0 THEN 'label only'
            WHEN t.unfinished_in_no_project = 0 THEN 'label, project settings'
            WHEN t.projects = 0 THEN 'label, new project'
            ELSE 'label, project settings, new project' END AS result
  FROM task_list l JOIN label ON label.id = l.id LEFT JOIN t ON t.list_id = l.id
 ORDER BY l.owner_id, coalesce(t.tasks, 0) DESC, l.id;

\echo '== 3. Each project that takes over lists: concurrency and instructions'
WITH pair AS (
  SELECT DISTINCT project_id, list_id FROM task
   WHERE list_id IS NOT NULL AND project_id IS NOT NULL AND status IN ('OPEN', 'IN_PROGRESS')
), taken AS (
  -- A section is a heading with the label, a line that names the label, and the list's text: 200 characters
  -- is the allowance for all but the text.
  SELECT pair.project_id, count(*) AS lists, count(*) FILTER (WHERE l.paused) AS paused_lists,
         min(l.max_concurrent) AS lowest_cap,
         coalesce(sum(char_length(l.instructions) + 200) FILTER (WHERE btrim(l.instructions) <> ''), 0) AS added
    FROM pair JOIN task_list l ON l.id = pair.list_id GROUP BY pair.project_id
)
SELECT p.owner_id, p.id AS project_id, p.status, p.started_at IS NOT NULL AS started, p.paused_at IS NOT NULL AS paused,
       taken.lists, taken.paused_lists,
       p.max_concurrent_tasks AS concurrency_now, least(p.max_concurrent_tasks, taken.lowest_cap) AS concurrency_after,
       coalesce(char_length(p.instructions), 0) AS instructions_now,
       coalesce(char_length(p.instructions), 0) + taken.added AS instructions_after,
       coalesce(char_length(p.instructions), 0) + taken.added > 20000 AS instructions_too_long,
       (SELECT count(*) FROM task o WHERE o.project_id = p.id AND o.status IN ('OPEN', 'IN_PROGRESS')
           AND NOT EXISTS (SELECT 1 FROM pair WHERE pair.project_id = p.id AND pair.list_id = o.list_id)) AS other_unfinished
  FROM taken JOIN project p ON p.id = taken.project_id
 ORDER BY p.owner_id, p.id;

\echo '== 4. Dependencies that would join a new project to other work'
WITH place AS (
  -- Where an unfinished task with a list ends up: its project, or the new project its list becomes.
  SELECT id, project_id, CASE WHEN project_id IS NULL AND status IN ('OPEN', 'IN_PROGRESS') THEN list_id END AS new_project
    FROM task
)
SELECT count(*) AS edges
  FROM task_dependency d
  JOIN place a ON a.id = d.task_id
  JOIN place b ON b.id = d.depends_on_task_id
 WHERE (a.new_project IS NOT NULL OR b.new_project IS NOT NULL)
   AND a.new_project IS DISTINCT FROM b.new_project;

\echo '== 5. The numbers to compare afterwards, by owner'
SELECT t.owner_id, count(*) AS tasks,
       count(*) FILTER (WHERE t.status = 'OPEN') AS open, count(*) FILTER (WHERE t.status = 'IN_PROGRESS') AS in_progress,
       count(*) FILTER (WHERE t.status = 'DONE') AS done, count(*) FILTER (WHERE t.status = 'FAILED') AS failed,
       count(*) FILTER (WHERE t.status = 'CANCELLED') AS cancelled,
       count(*) FILTER (WHERE t.auto_run_when_ready AND NOT t.dispatch_hold AND t.status = 'OPEN') AS open_auto_run_not_held,
       (SELECT count(*) FROM task_dependency d JOIN task x ON x.id = d.task_id WHERE x.owner_id = t.owner_id) AS dependencies,
       (SELECT count(*) FROM session s WHERE s.owner_id = t.owner_id) AS sessions
  FROM task t WHERE t.owner_id IN (SELECT owner_id FROM task_list)
 GROUP BY t.owner_id ORDER BY t.owner_id;

ROLLBACK;
