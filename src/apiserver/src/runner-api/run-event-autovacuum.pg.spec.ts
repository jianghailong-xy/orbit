import assert from 'node:assert/strict';
import test from 'node:test';

import { Client } from 'pg';

import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const URL = process.env.COORDINATOR_PG_URL;
const MIGRATION = '1963_run_event_autovacuum_insert';

// A per-session count of calls is index-only on run_event only over pages the visibility map marks all-visible, and
// only a vacuum marks them. Migration 1963 has autovacuum run one after every 50,000 inserts, whatever the table's size.
test('run_event carries its insert-vacuum settings after prisma migrate deploy', { skip: !URL }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  t.after(() => sql.end());
  await verifyCoordinatorPgIdentity(sql);

  // The template database of run-pg-spec.sh and of the project matrix is migrated by `prisma migrate deploy`.
  const { rows: applied } = await sql.query(
    `SELECT finished_at IS NOT NULL AS finished, rolled_back_at IS NULL AS kept
       FROM _prisma_migrations WHERE migration_name = $1`, [MIGRATION]);
  assert.deepEqual(applied, [{ finished: true, kept: true }], `${MIGRATION} was applied once`);

  const { rows } = await sql.query<{ option: string }>(
    `SELECT unnest(reloptions) AS option FROM pg_class WHERE oid = 'run_event'::regclass ORDER BY 1`);
  assert.deepEqual(rows.map((r) => r.option), [
    'autovacuum_analyze_scale_factor=0.01',
    'autovacuum_analyze_threshold=1000',
    'autovacuum_vacuum_insert_scale_factor=0',
    'autovacuum_vacuum_insert_threshold=50000',
  ]);

  // autovacuum gives a TOAST table with no settings of its own its table's: the migration's comment counts on that.
  const { rows: toast } = await sql.query(
    `SELECT t.reloptions FROM pg_class c JOIN pg_class t ON t.oid = c.reltoastrelid WHERE c.oid = 'run_event'::regclass`);
  assert.deepEqual(toast, [{ reloptions: null }]);
});
