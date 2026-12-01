-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- A session UPDATE's Open-list bump (0484/0487, 1420, 1464) costs the database a quarter of what it did: the
-- runner link's event ingest writes every session of a merged call in one UPDATE, and this trigger was most of it.
--
-- WHAT WAS WRONG
-- --------------
-- The cell was sized on 2026-10-31 (task C2b) before the Open list's counters existed. Load tests on 2026-11-30 and
-- 2026-12-01 (GCE c2d-standard-56, the cell's six apiservers and 11 database cores) found an event costing the
-- database 1.79 ms where C2b measured 1.032, and the cell's 10-second database peak at 67% of 11 cores (< 60% is the
-- rule). The two bulk session updates of a merged link call (writeCallSessions) were the top statements: 23–27 ms a
-- call where C2b had 3.8 and 14.6. Sampled 120 times over a minute at 15,000 runners they were on the CPU every time,
-- never waiting on a lock. EXPLAIN (ANALYZE) of one on 32 held sessions, on that database: the UPDATE itself 7–15 ms,
-- and `session_open_list_epoch_update`, this statement trigger, about 15 ms more:
--   * the compare, `(to_jsonb(n) - undrawn) IS DISTINCT FROM (to_jsonb(d) - undrawn)`, turns both of a row's
--     versions, some 200 columns, into jsonb and back: about 0.27 ms a row, 10 ms of the 15;
--   * then a loop calls open_list_bump once per (owner, key), two statements each: 0.17 ms a bump, 32 bumps.
--
-- WHAT CHANGES
-- ------------
--   * `open_list_bump_keys(owners, keys)` bumps a set of (owner, key) counters in ONE statement, each exactly as
--     `open_list_bump` does: the first shard row no other transaction holds, FOR UPDATE SKIP LOCKED, is added one to,
--     and a key whose every row is held gets a new one keyed from `open_list_epoch_shard_seq`. It waits for nobody,
--     as 0487's argument requires (common/lock-order.ts): the lateral read skips held rows, the UPDATE writes rows this
--     statement now holds, the INSERT's key is new.
--   * `open_list_bump_session`'s UPDATE path first compares the drawn columns the event ingest writes — `phase`
--     (which `session_zz_phase` derives), `engine_phase`, `engine_turn_active`, `last_tool_use`, `last_turn_at`,
--     `last_assistant_text` — and reaches the jsonb compare only for a row in which none of them moved. A row moved
--     in one of them moved in a column the jsonb compare counts (none is in OPEN_LIST_UNDRAWN_SESSION_COLUMNS, and
--     each is text, boolean or timestamp, which differ as jsonb exactly when they differ as themselves), so the
--     rows found are the same ones; only the cost of finding them changes. It bumps them through
--     `open_list_bump_keys`.
-- On those 32 sessions the trigger took 3–4 ms where it took 15.
--
-- WHAT DOES NOT CHANGE
-- --------------------
-- Which counters move and when: the same keys (1464), the same compare (1420), the same rerooting rule, the same
-- INSERT and DELETE paths. No session column is written or read differently (docs/session-status-retirement-plan.md).
-- `open_list_bump` stays, and every other bump function still calls it.
--
-- WHY NO DDL
-- ----------
-- As in 0487, 1420 and 1464, functions only: one new, `open_list_bump_keys`, and `open_list_bump_session` replaced
-- with its name, arguments and trigger kept. No table is locked. A statement already inside the old function
-- finishes on it.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

-- Every (owner, key) of the two arrays bumped once, as open_list_bump bumps one. Duplicates count once. Arrays from
-- array_agg over no rows are NULL, which bump nothing and return before the statement: a heartbeat's worktree
-- snapshot moves no drawn column, and planning the statement for nothing cost it 0.43 ms.
CREATE OR REPLACE FUNCTION open_list_bump_keys(owners uuid[], keys text[]) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF owners IS NULL THEN
    RETURN;
  END IF;
  WITH wanted AS (
         SELECT DISTINCT w.o, w.k FROM unnest(owners, keys) AS w(o, k)),
       picked AS MATERIALIZED (
         SELECT w.o, w.k, p.source
           FROM wanted w
           LEFT JOIN LATERAL (
             SELECT e.source
               FROM open_list_epoch e
              WHERE e.owner_id = w.o
                AND (e.source = w.k OR starts_with(e.source, w.k || '#'))
              ORDER BY e.source
              LIMIT 1
              FOR UPDATE SKIP LOCKED) p ON true),
       bumped AS (
         UPDATE open_list_epoch e SET epoch = e.epoch + 1
           FROM picked p
          WHERE p.source IS NOT NULL AND e.owner_id = p.o AND e.source = p.source)
  INSERT INTO open_list_epoch (owner_id, source, epoch)
  SELECT p.o, p.k || '#' || nextval('open_list_epoch_shard_seq'), 1
    FROM picked p
   WHERE p.source IS NULL;
END $$;

-- The session's own row, as 1464 keys it; an UPDATE compares the ingest's drawn columns before the whole row.
CREATE OR REPLACE FUNCTION open_list_bump_session() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  o uuid;
  k text;
  -- OPEN_LIST_UNDRAWN_SESSION_COLUMNS (sessions/open-list-version.ts), as 1420 lists them.
  undrawn CONSTANT text[] := ARRAY[
      'updated_at',
      'context_tokens', 'context_window', 'agent_tools', 'engine_usage_totals',
      'coordinator_context_epoch', 'coordinator_context_ack_key',
      'isolation_status', 'base_sha', 'changed_files', 'worktree_dirty', 'worktree_branch', 'branch_sha',
      'branch_merged', 'merge_targets', 'branch_commits',
      'recap_claimed_at', 'recap_event_seq', 'alerted_approval_at', 'agent_notified_at',
      'inbox_lease_owner', 'inbox_lease_generation', 'inbox_request_id', 'inbox_request_turn_id', 'claim_request_id',
      'retry_attempts', 'retry_claimed_at'
    ]::text[];
BEGIN
  -- An UPDATE, the ingest path's statement, is static SQL so its plan is kept between statements; INSERT and
  -- DELETE stay behind EXECUTE, which keeps a transition table the event does not have out of the parse path.
  IF TG_OP = 'UPDATE' THEN
    PERFORM open_list_bump_keys(array_agg(m.owner_id), array_agg(m.k)) FROM (
      WITH moved AS (
          SELECT n.owner_id AS new_owner, n.kind AS new_kind, n.workspace_id AS new_ws,
                 (n.completed_at IS NULL AND n.archived_at IS NULL AND n.deleted_at IS NULL
                  AND n.help_ask IS NULL AND n.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE')) AS new_listed,
                 d.owner_id AS old_owner, d.kind AS old_kind, d.workspace_id AS old_ws,
                 (d.completed_at IS NULL AND d.archived_at IS NULL AND d.deleted_at IS NULL
                  AND d.help_ask IS NULL AND d.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE')) AS old_listed,
                 (n.owner_id, n.kind, n.task_id, n.context_task_id, n.root_session_id, n.workspace_id)
                   IS DISTINCT FROM
                 (d.owner_id, d.kind, d.task_id, d.context_task_id, d.root_session_id, d.workspace_id) AS rerooted
            FROM new_rows n JOIN old_rows d ON d.id = n.id
           -- OPEN_LIST_INGEST_DRAWN_SESSION_COLUMNS (sessions/open-list-version.ts) first: OR stops at the first true.
           WHERE (n.phase, n.engine_phase, n.engine_turn_active, n.last_tool_use, n.last_turn_at, n.last_assistant_text)
                   IS DISTINCT FROM
                 (d.phase, d.engine_phase, d.engine_turn_active, d.last_tool_use, d.last_turn_at, d.last_assistant_text)
              OR (to_jsonb(n) - undrawn) IS DISTINCT FROM (to_jsonb(d) - undrawn)),
        sides AS (
          SELECT new_owner AS owner_id, new_ws AS ws, new_listed AS listed FROM moved WHERE new_kind = 'CONVERSATION'
          UNION ALL
          SELECT old_owner, old_ws, old_listed FROM moved WHERE old_kind = 'CONVERSATION')
        SELECT owner_id, open_list_scope_key('session', ws, bool_or(listed)) AS k FROM sides GROUP BY owner_id, ws
        UNION
        SELECT new_owner, 'session' FROM moved
         WHERE rerooted AND (new_kind = 'CONVERSATION' OR old_kind = 'CONVERSATION')
        UNION
        SELECT old_owner, 'session' FROM moved
         WHERE rerooted AND (new_kind = 'CONVERSATION' OR old_kind = 'CONVERSATION')) m;
    RETURN NULL;
  END IF;

  FOR o, k IN EXECUTE CASE TG_OP
      WHEN 'INSERT' THEN $q$
        SELECT n.owner_id, open_list_scope_key('session', n.workspace_id, bool_or(
                 n.completed_at IS NULL AND n.archived_at IS NULL AND n.deleted_at IS NULL
                 AND n.help_ask IS NULL AND n.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE')))
          FROM new_rows n WHERE n.kind = 'CONVERSATION'
         GROUP BY n.owner_id, n.workspace_id $q$
      WHEN 'DELETE' THEN $q$
        SELECT d.owner_id, open_list_scope_key('session', d.workspace_id, bool_or(
                 d.completed_at IS NULL AND d.archived_at IS NULL AND d.deleted_at IS NULL
                 AND d.help_ask IS NULL AND d.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE')))
          FROM old_rows d WHERE d.kind = 'CONVERSATION'
         GROUP BY d.owner_id, d.workspace_id
        UNION
        SELECT d.owner_id, 'session'
          FROM old_rows d
         WHERE d.kind = 'CONVERSATION'
           AND EXISTS (SELECT 1 FROM session c WHERE c.root_session_id = d.id AND c.id <> d.id) $q$
    END
  LOOP
    PERFORM open_list_bump(o, k);
  END LOOP;
  RETURN NULL;
END $$;
