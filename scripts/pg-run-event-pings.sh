#!/usr/bin/env bash
# F2 run_event measurement. READ-ONLY: every statement runs with default_transaction_read_only=on.
# One sequential pass over run_event on one core, plus catalog reads. Prints everything to stdout.
# v2: the ping test is computed once per row (v1 repeated it in every aggregate and ran past 7 minutes).
set -u
C="${F2_PG_CONTAINER:-orbit-postgres}"
OPTS='-c default_transaction_read_only=on -c statement_timeout=20min -c lock_timeout=5s -c max_parallel_workers_per_gather=0 -c work_mem=256MB'
echo "== host $(hostname) at $(date -u +%Y-%m-%dT%H:%M:%SZ)"
docker exec -i -e PGOPTIONS="$OPTS" "$C" psql -U orbit -d orbit -X -v ON_ERROR_STOP=0 --pset pager=off <<'SQL'
\timing on
\echo == S0 identity
SELECT now() AS measured_at, current_setting('server_version') AS pg, pg_is_in_recovery() AS in_recovery,
       current_setting('transaction_read_only') AS read_only, current_setting('statement_timeout') AS stmt_timeout;
\echo == S1 sizes
SELECT pg_total_relation_size('run_event') AS total_bytes, pg_relation_size('run_event') AS heap_bytes,
       pg_indexes_size('run_event') AS index_bytes,
       (SELECT pg_total_relation_size(reltoastrelid) FROM pg_class WHERE oid = 'run_event'::regclass) AS toast_bytes,
       (SELECT reltuples::bigint FROM pg_class WHERE oid = 'run_event'::regclass) AS reltuples,
       (SELECT relpages FROM pg_class WHERE oid = 'run_event'::regclass) AS relpages,
       (SELECT age(relfrozenxid) FROM pg_class WHERE oid = 'run_event'::regclass) AS xid_age,
       pg_database_size(current_database()) AS database_bytes;
SELECT i.indexrelid::regclass AS index, pg_relation_size(i.indexrelid) AS bytes, s.idx_scan
FROM pg_index i LEFT JOIN pg_stat_user_indexes s ON s.indexrelid = i.indexrelid
WHERE i.indrelid = 'run_event'::regclass ORDER BY 2 DESC;
SELECT c.relname, pg_total_relation_size(c.oid) AS total_bytes FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 2 DESC LIMIT 6;
\echo == S2 pings by session state (the one full pass)
\x on
WITH ev AS (
  SELECT r.session_id, max(r.st) AS st, count(*) AS rows_total,
         count(*) FILTER (WHERE r.noise) AS noise,
         min(r.ts) FILTER (WHERE r.noise) AS oldest_noise,
         max(r.ts) FILTER (WHERE r.noise) AS newest_noise,
         sum(r.payload_bytes) FILTER (WHERE r.noise) AS noise_payload_bytes,
         sum(r.row_bytes) FILTER (WHERE r.noise) AS noise_row_bytes,
         count(*) FILTER (WHERE r.noise AND r.subtype = 'thinking_tokens') AS thinking_tokens,
         count(*) FILTER (WHERE r.noise AND r.subtype = 'step_start') AS step_start,
         count(*) FILTER (WHERE r.noise AND r.subtype IN ('compact_boundary','compact_summary','context_compacted')) AS bare_boundaries,
         count(*) FILTER (WHERE r.noise AND r.has_turn) AS noise_with_turn,
         count(*) FILTER (WHERE r.sys AND r.obj IS NOT TRUE) AS system_non_object,
         bool_or(r.noise AND r.rt_match) AS ping_has_runtime_id,
         bool_or(r.sys AND NOT r.noise AND r.rt_match) AS kept_row_has_runtime_id
  FROM (
    SELECT q.*, COALESCE(q.sys AND q.obj AND COALESCE(q.subtype, '') NOT IN ('init', 'resumed') AND q.bare, false) AS noise
    FROM (
      -- OFFSET 0 keeps this subquery from being flattened, so each jsonb expression runs once per row.
      SELECT e.session_id,
             CASE WHEN s.deleted_at IS NOT NULL THEN 'TRASH' WHEN s.completed_at IS NOT NULL THEN 'COMPLETED' ELSE 'OPEN' END AS st,
             COALESCE(e.ingested_at, e.created_at) AS ts,
             (e.type = 'system') AS sys,
             (e.turn_id IS NOT NULL) AS has_turn,
             CASE WHEN e.type = 'system' THEN jsonb_typeof(e.payload) = 'object' END AS obj,
             CASE WHEN e.type = 'system' THEN e.payload->>'subtype' END AS subtype,
             CASE WHEN e.type = 'system' THEN e.payload->>'sessionId' = s.runtime_session_id END AS rt_match,
             CASE WHEN e.type = 'system' AND jsonb_typeof(e.payload) = 'object'
                  THEN (e.payload - 'model' - 'subtype' - 'sessionId') = '{}'::jsonb ELSE false END AS bare,
             CASE WHEN e.type = 'system' THEN pg_column_size(e.payload) END AS payload_bytes,
             CASE WHEN e.type = 'system' THEN pg_column_size(e.*) END AS row_bytes
      FROM run_event e
      JOIN session s ON s.id = e.session_id
      OFFSET 0
    ) q
    OFFSET 0
  ) r
  GROUP BY r.session_id
)
SELECT COALESCE(st, 'ALL') AS state, count(*) AS sessions, sum(rows_total) AS rows_total, sum(noise) AS noise_rows,
       round(100.0 * sum(noise) / NULLIF(sum(rows_total), 0), 2) AS noise_pct,
       count(*) FILTER (WHERE noise > 0) AS sessions_with_noise,
       min(oldest_noise) AS oldest_noise, max(newest_noise) AS newest_noise,
       sum(noise_payload_bytes) AS noise_payload_bytes, sum(noise_row_bytes) AS noise_row_bytes,
       sum(thinking_tokens) AS thinking_tokens, sum(step_start) AS step_start, sum(bare_boundaries) AS bare_boundaries,
       sum(noise_with_turn) AS noise_with_turn, sum(system_non_object) AS system_non_object,
       count(*) FILTER (WHERE ping_has_runtime_id AND NOT COALESCE(kept_row_has_runtime_id, false)) AS sessions_only_pings_carry_runtime_id
FROM ev GROUP BY ROLLUP (st) ORDER BY 3 DESC;
\x off
\echo == S3 sessions whose highest-seq row is a ping
SELECT count(*) AS sessions_ending_on_a_ping,
       count(*) FILTER (WHERE s.deleted_at IS NULL AND s.completed_at IS NULL) AS of_which_open
FROM session s CROSS JOIN LATERAL
  (SELECT e.type, e.payload FROM run_event e WHERE e.session_id = s.id ORDER BY e.seq DESC LIMIT 1) l
WHERE CASE WHEN l.type = 'system' AND jsonb_typeof(l.payload) = 'object'
           THEN COALESCE(l.payload->>'subtype', '') NOT IN ('init', 'resumed')
                AND (l.payload - 'model' - 'subtype' - 'sessionId') = '{}'::jsonb
           ELSE false END;
\echo == S4 what the table grows with (last 30 days, by id range)
SELECT substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-7000-8000-000000000000' AS lo30
FROM (SELECT lpad(to_hex((extract(epoch FROM now() - interval '30 days') * 1000)::bigint), 12, '0') AS h) t \gset
SELECT e.type, count(*) AS rows, sum(pg_column_size(e.payload))::bigint AS payload_stored_bytes,
       round(avg(pg_column_size(e.payload))) AS avg_payload_bytes, min(e.ingested_at) AS first_at
FROM run_event e
WHERE e.id >= :'lo30'::uuid AND e.ingested_at >= (now() AT TIME ZONE 'UTC') - interval '30 days'
GROUP BY e.type ORDER BY 3 DESC;
SELECT e.ingested_at::date AS day, count(*) AS rows, sum(pg_column_size(e.payload))::bigint AS payload_stored_bytes
FROM run_event e
WHERE e.id >= :'lo30'::uuid AND e.ingested_at >= (now() AT TIME ZONE 'UTC') - interval '14 days'
GROUP BY 1 ORDER BY 1;
\echo == S5 engines in use (sessions created in the last 30 days)
SELECT COALESCE(engine, '(null)') AS engine, provider, count(*) AS sessions FROM session
WHERE created_at >= (now() AT TIME ZONE 'UTC') - interval '30 days' GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 25;
SELECT count(*) AS opencode_sessions_all_time, max(created_at) AS newest FROM session WHERE engine = 'opencode' OR provider = 'opencode';
\echo == S6 vacuum state and settings
SELECT n_live_tup, n_dead_tup, n_ins_since_vacuum, last_autovacuum, autovacuum_count, last_autoanalyze
FROM pg_stat_user_tables WHERE relname = 'run_event';
SELECT reloptions FROM pg_class WHERE oid = 'run_event'::regclass;
SELECT name, setting, unit, source FROM pg_settings WHERE name IN ('max_wal_size', 'checkpoint_timeout', 'wal_compression',
  'wal_level', 'full_page_writes', 'maintenance_work_mem', 'autovacuum_work_mem', 'max_slot_wal_keep_size', 'wal_keep_size',
  'data_checksums', 'wal_log_hints', 'default_toast_compression', 'shared_buffers', 'statement_timeout', 'lock_timeout',
  'archive_mode', 'archive_timeout', 'synchronous_commit', 'synchronous_standby_names', 'autovacuum_vacuum_cost_delay',
  'autovacuum_vacuum_cost_limit', 'autovacuum_vacuum_scale_factor', 'max_connections') ORDER BY name;
\echo == S7 WAL, standby, archive
SELECT wal_records, wal_fpi, wal_bytes, stats_reset,
       round(wal_bytes / GREATEST(extract(epoch FROM now() - stats_reset), 1) * 86400 / 1e9, 2) AS gb_per_day_since_reset
FROM pg_stat_wal;
SELECT slot_name, slot_type, active, wal_status, safe_wal_size,
       pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn) AS retained_bytes FROM pg_replication_slots;
SELECT application_name, client_addr, state, sync_state, write_lag, flush_lag, replay_lag FROM pg_stat_replication;
SELECT archived_count, last_archived_time, failed_count, last_failed_time FROM pg_stat_archiver;
SQL
echo "== S8 host"
df -h / 2>&1
[ -d /root/orbit/data ] && df -h /root/orbit/data 2>&1 | tail -1
[ -d /root/orbit/data ] && du -sh /root/orbit/data/postgres /root/orbit/data/pg-archive 2>&1
nproc; free -g | sed -n 1,2p
echo "== done"
