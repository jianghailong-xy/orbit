-- The Open list's version (sessions/open-list-version.ts) learns two more sources, so a list row they change is not
-- answered 304 from a version that stood still.
--
-- WHAT WAS WRONG
-- --------------
-- A session row reads two tables no counter of `open_list_epoch` covered:
--   * `project_landing_candidate`: a candidate waiting on the owner counts on its project's coordinator row
--     (`pendingApprovals`, `ownerItems`, `waitingKind`; projects/owner-decision-signal.ts); and one in flight keeps
--     its project from reading finished ("Record as done…", projects/project-looks-finished.ts);
--   * `managed_sandbox`: a session whose sandboxes all wait for room is `sandboxQueued`, and one with a sandbox that has
--     not started yet waits on a WAKE (managed-runners/sandbox-queue.ts, common/session-working.ts).
-- A write of these alone (promoteQueueHead handing a queued candidate to the owner, an approval behind another landing,
-- a sandbox given room) moved no counter, and the list kept hiding or showing it until something else moved the version.
--
-- WHAT CHANGES
-- ------------
-- Triggers on both, for each statement that changes what a row can show and no other:
--   * a candidate's INSERT and DELETE, always (`open_list_bump_owner`, 0484), and an UPDATE when it changes whether it
--     waits on the owner, is in flight or is settled, whose it is, or what the row says of it. Its steps through
--     planning, checks and landing, its retry counts and its summaries bump nothing. The account's key: it is drawn on
--     the coordinator's row, which can sit in any workspace;
--   * a sandbox that runs for a session, when that session gains or loses it or it moves between waiting for room, on
--     its way, up and at rest (`open_list_sandbox_shown`). The writes of a running one, every 30 to 60 seconds
--     (`last_exec_at`, `last_active_at`, the disk measured), and each refused try of the queue bump nothing. It is keyed
--     by the session's workspace, as 1464 keys what hangs on one session.
-- The states are spelled out here because SQL cannot import them; open-list-landing-sandbox.pg.spec.ts holds them to
-- LIVE_CANDIDATE_STATES, OWNER_HELD_CANDIDATE_WHERE, SANDBOX_AT_REST and SANDBOX_ON_ITS_WAY_STATES.
--
-- A bump still waits for nobody (0487): these functions read the statement's transition tables, and the sessions they
-- name, without a lock, and bump through `open_list_bump`. Triggers and functions only; no row is written at apply time.

CREATE TRIGGER "project_landing_candidate_open_list_epoch_insert" AFTER INSERT ON "project_landing_candidate"
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_owner('landing_candidate');

CREATE TRIGGER "project_landing_candidate_open_list_epoch_delete" AFTER DELETE ON "project_landing_candidate"
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_owner('landing_candidate');

CREATE FUNCTION open_list_bump_landing_candidate() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  o uuid;
BEGIN
  FOR o IN
    WITH sides AS (
      SELECT r.side, r.id, r.owner_id,
             CASE WHEN r.state = 'AWAITING_OWNER' AND r.owner_review_holder IS DISTINCT FROM 'COORDINATOR' THEN 'OWNER'
                  WHEN r.state IN ('PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING', 'AWAITING_OWNER', 'QUEUED_TO_LAND',
                                   'LANDING', 'PULL_REQUEST') THEN 'LIVE'
                  ELSE 'SETTLED' END AS stage,
             r.gate_verdict, r.project_id, r.upstream_ref, r.source_task_ids, r.source_commits, r.created_at
        FROM (SELECT 'new' AS side, n.* FROM new_rows n UNION ALL SELECT 'old', d.* FROM old_rows d) r)
    SELECT unnest(ARRAY[n.owner_id, d.owner_id])
      FROM sides n JOIN sides d ON d.id = n.id AND d.side = 'old'
     WHERE n.side = 'new'
       AND ((n.owner_id, n.stage, n.project_id, n.upstream_ref, n.source_task_ids, n.source_commits, n.created_at)
              IS DISTINCT FROM
            (d.owner_id, d.stage, d.project_id, d.upstream_ref, d.source_task_ids, d.source_commits, d.created_at)
            -- The verdict words the owner's item, so it is shown only while the owner is asked.
            OR (n.stage = 'OWNER' AND n.gate_verdict IS DISTINCT FROM d.gate_verdict))
     GROUP BY 1
  LOOP
    PERFORM open_list_bump(o, TG_ARGV[0]);
  END LOOP;
  RETURN NULL;
END $$;

CREATE TRIGGER "project_landing_candidate_open_list_epoch_update" AFTER UPDATE ON "project_landing_candidate"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_landing_candidate('landing_candidate');

-- What a session's row can tell of one of its sandboxes; null for one at rest, which the row leaves out.
CREATE FUNCTION open_list_sandbox_shown(state managed_sandbox_state) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN state IN ('STOPPED', 'CANCELLED', 'FAILED', 'PURGED') THEN NULL
              WHEN state = 'QUEUED' THEN 'QUEUED'
              WHEN state IN ('RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'WAKING') THEN 'ON_ITS_WAY'
              ELSE 'UP' END
$$;

-- The sessions whose sandbox changed, keyed by each one's scope as it reads now. One that is gone bumps nothing: its
-- own delete did.
CREATE FUNCTION open_list_bump_sandbox() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  o uuid;
  k text;
BEGIN
  FOR o, k IN EXECUTE
    'WITH ids AS (' || CASE TG_OP
      WHEN 'INSERT' THEN 'SELECT runs_for_session_id AS id FROM new_rows WHERE open_list_sandbox_shown(state) IS NOT NULL'
      WHEN 'DELETE' THEN 'SELECT runs_for_session_id AS id FROM old_rows WHERE open_list_sandbox_shown(state) IS NOT NULL'
      ELSE $q$
        SELECT side.id
          FROM new_rows n JOIN old_rows d ON d.id = n.id
         CROSS JOIN LATERAL (VALUES (n.runs_for_session_id, open_list_sandbox_shown(n.state)),
                                    (d.runs_for_session_id, open_list_sandbox_shown(d.state))) side(id, shown)
         WHERE (n.runs_for_session_id, open_list_sandbox_shown(n.state))
               IS DISTINCT FROM (d.runs_for_session_id, open_list_sandbox_shown(d.state))
           AND side.shown IS NOT NULL $q$
      END || $q$)
    SELECT s.owner_id, open_list_scope_key($1, s.workspace_id, bool_or(
             s.kind = 'CONVERSATION' AND s.completed_at IS NULL AND s.archived_at IS NULL AND s.deleted_at IS NULL
             AND s.help_ask IS NULL AND s.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE')))
      FROM ids JOIN session s ON s.id = ids.id
     GROUP BY s.owner_id, s.workspace_id $q$
    USING TG_ARGV[0]
  LOOP
    PERFORM open_list_bump(o, k);
  END LOOP;
  RETURN NULL;
END $$;

CREATE TRIGGER "managed_sandbox_open_list_epoch_insert" AFTER INSERT ON "managed_sandbox"
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_sandbox('managed_sandbox');

CREATE TRIGGER "managed_sandbox_open_list_epoch_update" AFTER UPDATE ON "managed_sandbox"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_sandbox('managed_sandbox');

CREATE TRIGGER "managed_sandbox_open_list_epoch_delete" AFTER DELETE ON "managed_sandbox"
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_sandbox('managed_sandbox');
