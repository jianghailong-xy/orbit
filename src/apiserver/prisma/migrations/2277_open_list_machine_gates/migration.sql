-- Keep the workspace scope key for existing Open-list readers. Mirrored directory and clone
-- columns no longer draw a queued reason. Workspace INSERT/DELETE keep the existing triggers.
CREATE FUNCTION open_list_bump_workspace_update() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  moved record;
  undrawn constant text[] := ARRAY[
    'work_dir_exists', 'work_dir_is_git', 'work_dir_probed_at', 'work_dir_free_bytes', 'work_dir_total_bytes',
    'repo_url', 'work_dir', 'auto_create_work_dir', 'auto_init_git', 'clone_state', 'clone_error',
    'clone_started_at', 'clone_finished_at', 'clone_credential'
  ];
BEGIN
  FOR moved IN
    SELECT n.owner_id, n.id FROM new_rows n JOIN old_rows d USING (id)
     WHERE (to_jsonb(n) - undrawn) IS DISTINCT FROM (to_jsonb(d) - undrawn)
    UNION
    SELECT d.owner_id, d.id FROM new_rows n JOIN old_rows d USING (id)
     WHERE n.owner_id IS DISTINCT FROM d.owner_id
  LOOP
    PERFORM open_list_bump(moved.owner_id, open_list_scope_key('workspace', moved.id, true));
  END LOOP;
  RETURN NULL;
END $$;

DROP TRIGGER workspace_open_list_epoch_update ON workspace;
CREATE TRIGGER workspace_open_list_epoch_update AFTER UPDATE ON workspace
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_workspace_update();

-- Only a changed gate of a queued session invalidates the list. In particular, heartbeat
-- probes on the same side of the floor and priority-only machine changes do not bump it.
CREATE FUNCTION open_list_bump_workspace_machine() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  moved record;
BEGIN
  -- An attachment or deletion can change the active-pair fallback. These are not probe writes.
  IF TG_OP <> 'UPDATE' THEN
    FOR moved IN EXECUTE CASE TG_OP
      WHEN 'INSERT' THEN 'SELECT DISTINCT owner_id, workspace_id FROM new_rows'
      ELSE 'SELECT DISTINCT owner_id, workspace_id FROM old_rows'
    END LOOP
      PERFORM open_list_bump(moved.owner_id, open_list_scope_key('workspace', moved.workspace_id, true));
    END LOOP;
    RETURN NULL;
  END IF;

  FOR moved IN
    SELECT DISTINCT n.owner_id, n.workspace_id
      FROM new_rows n JOIN old_rows d USING (id)
     WHERE (n.clone_state, n.work_dir_free_bytes, n.deleted_at)
           IS DISTINCT FROM (d.clone_state, d.work_dir_free_bytes, d.deleted_at)
       AND EXISTS (
         SELECT 1 FROM session s
         JOIN runner r ON r.id = s.assigned_runner_id
         JOIN workspace w ON w.id = s.workspace_id
         CROSS JOIN LATERAL (
           SELECT s.workspace_machine_id = n.id OR (s.workspace_machine_id IS NULL AND n.deleted_at IS NULL) AS new_bound,
                  s.workspace_machine_id = d.id OR (s.workspace_machine_id IS NULL AND d.deleted_at IS NULL) AS old_bound
         ) bound
         WHERE s.workspace_id = n.workspace_id
           AND (s.workspace_machine_id = n.id OR (s.workspace_machine_id IS NULL AND s.assigned_runner_id = n.runner_id))
           AND session_held_turn_state(s) = 'QUEUED'
           AND s.cancel_requested_at IS NULL
           AND (
             (CASE WHEN bound.new_bound AND n.clone_state <> 'READY' THEN n.clone_state = 'FAILED' END)
             IS DISTINCT FROM
             (CASE WHEN bound.old_bound AND d.clone_state <> 'READY' THEN d.clone_state = 'FAILED' END)
             OR (s.started_at IS NULL AND s.disk_floor_waived_at IS NULL AND w.system_purpose IS NULL
                 AND r.min_free_disk_mb > 0
                 AND COALESCE(bound.new_bound AND n.work_dir_free_bytes < r.min_free_disk_mb::bigint * 1048576, false)
                 IS DISTINCT FROM
                     COALESCE(bound.old_bound AND d.work_dir_free_bytes < r.min_free_disk_mb::bigint * 1048576, false))
           )
       )
  LOOP
    PERFORM open_list_bump(moved.owner_id, open_list_scope_key('workspace', moved.workspace_id, true));
  END LOOP;
  RETURN NULL;
END $$;

CREATE TRIGGER workspace_machine_open_list_epoch_insert AFTER INSERT ON workspace_machine
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_workspace_machine();
CREATE TRIGGER workspace_machine_open_list_epoch_update AFTER UPDATE ON workspace_machine
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_workspace_machine();
CREATE TRIGGER workspace_machine_open_list_epoch_delete AFTER DELETE ON workspace_machine
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_workspace_machine();
