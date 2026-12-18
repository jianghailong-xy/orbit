import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Client } from 'pg';

import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const url = process.env.COORDINATOR_PG_URL;
const migration = readFileSync(
  path.join(__dirname, '../../prisma/migrations/2320_acceptance_end_reason/migration.sql'), 'utf8',
);

test('the end reason migration preserves legacy verdicts and permits one actionable round per task', {
  skip: !url, timeout: 60_000,
}, async (t) => {
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  t.after(() => sql.end());
  await verifyCoordinatorPgIdentity(sql);

  // run-pg-spec has already migrated public from empty. Replay the same file over populated
  // predecessor tables in this connection only. In particular, 137 alone cannot establish a kill.
  await sql.query(`
    SET search_path TO pg_temp;
    CREATE TEMP TABLE "session" (id uuid PRIMARY KEY);
    CREATE TEMP TABLE task_acceptance_round (task_id uuid NOT NULL, exit_code integer);
    CREATE TEMP TABLE project_open_item (
      kind text CONSTRAINT project_open_item_kind_chk CHECK (kind IN ('TASK_FAILED', 'EVIDENCE_UNDECIDED'))
    );
    INSERT INTO "session" VALUES (gen_random_uuid());
    INSERT INTO project_open_item VALUES ('TASK_FAILED'), ('EVIDENCE_UNDECIDED');
  `);
  const taskId = randomUUID();
  await sql.query('INSERT INTO task_acceptance_round VALUES ($1, 137)', [taskId]);
  await sql.query(migration);

  assert.deepEqual((await sql.query('SELECT check_unavailable FROM "session"')).rows, [{ check_unavailable: false }]);
  assert.deepEqual((await sql.query('SELECT * FROM task_acceptance_round')).rows, [{
    task_id: taskId, exit_code: 137, end_reason: null, duration_ms: null, runner_id: null, retry_at: null, needs_action: false,
  }]);
  await sql.query("INSERT INTO project_open_item VALUES ('CHECK_UNAVAILABLE')");
  await assert.rejects(sql.query("INSERT INTO project_open_item VALUES ('INVALID')"), { code: '23514' });
  for (const reason of ['exited', 'runner_stopped', 'killed_memory', 'killed_signal', 'budget', 'tool_missing', 'start_failed']) {
    await sql.query('INSERT INTO task_acceptance_round (task_id, end_reason) VALUES ($1, $2)', [taskId, reason]);
  }
  await assert.rejects(sql.query("UPDATE task_acceptance_round SET end_reason = 'unknown'"), { code: '23514' });

  const mark = (reason: string) => sql.query(
    'UPDATE task_acceptance_round SET needs_action = true WHERE end_reason = $1', [reason],
  );
  assert.equal((await mark('budget')).rowCount, 1);
  await assert.rejects(mark('tool_missing'), { code: '23505', constraint: 'task_acceptance_round_action_idx' });
  await sql.query('UPDATE task_acceptance_round SET needs_action = false WHERE needs_action');
  assert.equal((await mark('tool_missing')).rowCount, 1);
});
