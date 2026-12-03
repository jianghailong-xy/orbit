/**
 * The sandbox tables (migrations 2020, 2063, 2071 and 2074; docs/sandbox-design.md §10), over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, so that every migration, this one included, has applied on a fresh
 * database before the first case runs:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-sandbox-schema.pg.spec.ts
 *
 *   (1) the tables, columns and enums are there, as §10 names them;
 *   (2) a sandbox and its command are written and read back through the generated client, with the §10 defaults;
 *   (3) a deployment's PVC name is held to one row, and a command goes with its sandbox;
 *   (4) an account with sandboxes cannot be deleted under them (RESTRICT);
 *   (5) the migrations' SQL can run a second time and changes nothing.
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';

const URL = process.env.COORDINATOR_PG_URL;
const MIGRATIONS = ['2020_managed_sandbox', '2063_managed_sandbox_lifecycle', '2071_managed_sandbox_sweep', '2074_managed_sandbox_exec_relay', '2170_managed_sandbox_purpose']
  .map((name) => path.resolve(__dirname, '../../prisma/migrations', name, 'migration.sql'));

test('the sandbox tables: ManagedSandbox and ManagedSandboxExec as §10 names them', { skip: !URL, concurrency: 1, timeout: 300_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const makeUser = async (label: string) => (await db.user.create({ data: { email: `${label}-${randomUUID()}@example.invalid`, name: label } })).id;
  const sandboxData = (accountId: string, over: Record<string, unknown> = {}) => ({
    accountId, deploymentId: 'deploy-a', imageRef: 'orbit-sandbox:latest', pvcName: `sb-${randomUUID()}`, cpu: 2000, memoryMiB: 4096, diskGiB: 20, ...over,
  });

  await t.test('(1) the tables, columns and enums are there', async () => {
    const columns = (await sql.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('managed_sandbox', 'managed_sandbox_exec')`)).rows;
    const of = (table: string) => columns.filter((c) => c.table_name === table).map((c) => c.column_name).sort();
    assert.deepEqual(of('managed_sandbox'), [
      'account_id', 'cpu', 'created_at', 'created_by_runner_id', 'created_by_session_id', 'deployment_id', 'disk_gib', 'disk_measured_at',
      'disk_used_bytes', 'failure', 'has_run', 'id', 'image_digest', 'image_env', 'image_ref', 'image_size_bytes', 'image_working_dir', 'last_active_at',
      'last_exec_at', 'memory_mib', 'network_breach_at', 'pod_name', 'purge_at', 'purge_reason', 'purged_at', 'purpose', 'pvc_name', 'reserved_attachments',
      'reserved_cpu', 'reserved_disk_gib',
      'reserved_ephemeral_mib', 'reserved_memory_mib', 'reserved_pods', 'run_started_at', 'runs_for_session_id', 'seed_failure', 'seed_requested',
      'state', 'state_deadline_at', 'stop_reason', 'stopped_at', 'stops_at', 'ttl_minutes',
    ].sort());
    assert.deepEqual(of('managed_sandbox_exec'), [
      'attached_count', 'command_id', 'ended_at', 'exit_code', 'heartbeat_at', 'id', 'sandbox_id', 'session_id', 'started_at', 'state', 'tty',
    ].sort());
    const enums = (await sql.query<{ typname: string; labels: string[] }>(
      `SELECT t.typname, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
        WHERE t.typname LIKE 'managed_sandbox%' GROUP BY t.typname`)).rows;
    const labels = (name: string) => enums.find((e) => e.typname === name)?.labels;
    assert.deepEqual(labels('managed_sandbox_exec_state'), ['RUNNING', 'EXITED', 'KILLED', 'KILLED_UNATTACHED', 'LOST', 'OUT_OF_MEMORY']);
    assert.deepEqual(labels('managed_sandbox_stop_reason'), [
      'AGENT', 'OWNER', 'ADMIN', 'SESSION_ENDED', 'TTL', 'IDLE', 'ACCOUNT_DISABLED', 'SWITCHED_OFF', 'LOST', 'OUT_OF_MEMORY', 'NETWORK_UNCONFINED', 'NO_CAPACITY',
    ]);
    assert.deepEqual(labels('managed_sandbox_purge_reason'), ['EXPIRED', 'AGENT', 'OWNER', 'ACCOUNT_DELETED']);
    assert.deepEqual(labels('managed_sandbox_state'), [
      'RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'RUNNING', 'STOPPING', 'STOPPED', 'WAKING', 'FAILED', 'PURGED',
    ]);
  });

  await t.test('(2) a sandbox and its command round-trip with the §10 defaults', async () => {
    const accountId = await makeUser('roundtrip');
    const made = await db.managedSandbox.create({ data: sandboxData(accountId, { diskUsedBytes: 5_000_000_000n, imageEnv: { PATH: '/usr/bin' } }) });
    assert.equal(made.state, 'RESOLVING');
    assert.equal(made.hasRun, false);
    assert.equal(made.reservedCpu, 0);
    assert.equal(made.reservedDiskGiB, 0);
    assert.equal(made.stopReason, null);
    assert.equal(made.purgeReason, null);
    assert.equal(made.runsForSessionId, null, 'null: the owner\'s own terminal (S17)');
    assert.equal(made.imageSizeBytes, null);
    assert.equal(made.seedRequested, false);
    assert.equal(made.ttlMinutes, 120, '§6: a run\'s TTL is 120 minutes unless it asks otherwise');
    assert.equal(made.diskUsedBytes, 5_000_000_000n);
    const exec = await db.managedSandboxExec.create({ data: { sandboxId: made.id } });
    assert.equal(exec.state, 'RUNNING');
    assert.equal(exec.attachedCount, 0);
    assert.equal(exec.tty, false);
    const stopped = await db.managedSandbox.update({ where: { id: made.id }, data: { state: 'STOPPED', stopReason: 'LOST', stoppedAt: new Date() } });
    assert.equal(stopped.stopReason, 'LOST');
  });

  await t.test('(3) a deployment\'s PVC name is one row, and a command goes with its sandbox', async () => {
    const accountId = await makeUser('keys');
    const pvcName = `sb-${randomUUID()}`;
    const first = await db.managedSandbox.create({ data: sandboxData(accountId, { pvcName }) });
    await assert.rejects(db.managedSandbox.create({ data: sandboxData(accountId, { pvcName }) }), /Unique constraint|managed_sandbox_pvc_key/);
    await db.managedSandbox.create({ data: sandboxData(accountId, { pvcName, deploymentId: 'deploy-b' }) });
    const exec = await db.managedSandboxExec.create({ data: { sandboxId: first.id } });
    await db.managedSandbox.delete({ where: { id: first.id } });
    assert.equal(await db.managedSandboxExec.findUnique({ where: { id: exec.id } }), null);
  });

  await t.test('(4) an account with sandboxes cannot be deleted under them', async () => {
    const accountId = await makeUser('restrict');
    await db.managedSandbox.create({ data: sandboxData(accountId) });
    await assert.rejects(sql.query(`DELETE FROM "user" WHERE id = $1`, [accountId]), /managed_sandbox_account_id_fkey/);
  });

  await t.test('(5) the migrations run a second time and change nothing', async () => {
    const shape = async () => (await sql.query(
      `SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_name LIKE 'managed_sandbox%') AS columns,
              (SELECT count(*)::int FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname LIKE 'managed_sandbox%') AS labels`)).rows[0];
    const before = await shape();
    for (const migration of MIGRATIONS) await sql.query(readFileSync(migration, 'utf8'));
    assert.deepEqual(await shape(), before);
  });
});
