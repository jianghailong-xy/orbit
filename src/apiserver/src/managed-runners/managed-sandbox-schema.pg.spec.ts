/**
 * The sandbox tables (migrations 2020, 2063, 2071, 2074, 2199, 2200, 2201, 2215, 2223, 2224, 2227, 2261, 2262, 2305, 2306, 2420 and 2421; docs/sandbox-design.md §10, §16.9, §16.11), over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, so that every migration, this one included, has applied on a fresh
 * database before the first case runs:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-sandbox-schema.pg.spec.ts
 *
 *   (1) the tables, columns and enums are there, as §10 names them;
 *   (2) a sandbox and its command are written and read back through the generated client, with the §10 defaults;
 *   (3) a deployment's PVC name is held to one row, and a command goes with its sandbox;
 *   (4) an account with sandboxes cannot be deleted under them (RESTRICT);
 *   (5) the migrations' SQL can run a second time and changes nothing;
 *   (6) a sandbox's history lines and runs go with it, and 2200 gives a sandbox made before it the history and the
 *       last run its columns still say, once;
 *   (7) 2224's worktree mount (docs/sandbox-worktree-mount-plan.md §6.6.3): a command's row has no mount mode, and a
 *       sandbox is held to one live mount row by `managed_sandbox_exec_live_mount_key`.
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
const MIGRATIONS = ['2020_managed_sandbox', '2063_managed_sandbox_lifecycle', '2071_managed_sandbox_sweep', '2074_managed_sandbox_exec_relay', '2199_managed_sandbox_purpose', '2200_managed_sandbox_history_usage', '2201_managed_sandbox_recycled', '2215_managed_sandbox_queue', '2223_managed_sandbox_queue_cause', '2224_managed_sandbox_mount', '2227_managed_sandbox_kind', '2261_managed_sandbox_kind_windows', '2262_managed_sandbox_windows_profile', '2305_managed_sandbox_cancelled_state', '2306_managed_sandbox_cancelled_backfill', '2420_managed_sandbox_kind_macos', '2421_managed_sandbox_macos_profile', '2492_sandbox_kept_mount']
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
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_name IN ('managed_sandbox', 'managed_sandbox_exec', 'managed_sandbox_event', 'managed_sandbox_run', 'managed_sandbox_queue')`)).rows;
    const of = (table: string) => columns.filter((c) => c.table_name === table).map((c) => c.column_name).sort();
    assert.deepEqual(of('managed_sandbox'), [
      'kind', 'android_profile', 'windows_profile', 'macos_profile', 'mac_host', 'account_id', 'cpu', 'created_at', 'created_by_runner_id', 'created_by_session_id', 'deployment_id', 'disk_gib', 'disk_measured_at',
      'disk_used_bytes', 'failure', 'has_run', 'id', 'image_digest', 'image_env', 'image_ref', 'image_size_bytes', 'image_working_dir', 'last_active_at',
      'last_exec_at', 'memory_mib', 'network_breach_at', 'pod_name', 'purge_at', 'purge_reason', 'purged_at', 'purpose', 'pvc_name', 'reserved_attachments',
      'reserved_cpu', 'reserved_disk_gib',
      'reserved_ephemeral_mib', 'reserved_memory_mib', 'reserved_pods', 'run_started_at', 'runs_for_session_id', 'seed_failure', 'seed_requested',
      'state', 'state_deadline_at', 'stop_reason', 'stopped_at', 'stops_at', 'ttl_minutes',
      // The no-room queue (2215, §16.9).
      'queue_empty_refused_at', 'queued_at', 'queued_from', 'queued_ms', 'requested_at',
      // Why a queued sandbox waits (2223, §16.11), and team allowance holds and run actor attribution (2433).
      'allowance_hold', 'queue_cause', 'run_actor_id',
      // The folders of its image, for an App made from it (2480).
      'image_volumes',
      // What it remembers of its preview's files (2492).
      'kept_mount_id', 'kept_mount_reason', 'kept_mount_session_id', 'kept_mount_since', 'kept_mount_state',
    ].sort());
    assert.deepEqual(of('managed_sandbox_exec'), [
      'attached_count', 'command_id', 'ended_at', 'exit_code', 'heartbeat_at', 'id', 'mount_end_reason', 'mount_holder', 'mount_memory_budget_bytes',
      'mount_memory_held_bytes', 'mount_mode', 'mount_unwatched', 'sandbox_id', 'session_id', 'started_at', 'state', 'tty',
    ].sort());
    assert.deepEqual(of('managed_sandbox_event'), ['at', 'detail', 'id', 'kind', 'purge_reason', 'queue_cause', 'queue_outcome', 'sandbox_id', 'session_id', 'stop_reason', 'waited_ms']);
    assert.deepEqual(of('managed_sandbox_queue'), ['deployment_id', 'pass_by', 'pass_lease_until', 'retry_at']);
    assert.deepEqual(of('managed_sandbox_run'), ['actor_id', 'cpu', 'ended_at', 'id', 'sandbox_id', 'started_at']);
    const enums = (await sql.query<{ typname: string; labels: string[] }>(
      `SELECT t.typname, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
        WHERE t.typname LIKE 'managed_sandbox%' GROUP BY t.typname`)).rows;
    const labels = (name: string) => enums.find((e) => e.typname === name)?.labels;
    assert.deepEqual(labels('managed_sandbox_exec_state'), ['RUNNING', 'EXITED', 'KILLED', 'KILLED_UNATTACHED', 'LOST', 'OUT_OF_MEMORY']);
    assert.deepEqual(labels('managed_sandbox_mount_mode'), ['READ_WRITE', 'READ_ONLY']);
    assert.deepEqual(labels('managed_sandbox_stop_reason'), [
      'AGENT', 'OWNER', 'ADMIN', 'SESSION_ENDED', 'TTL', 'IDLE', 'ACCOUNT_DISABLED', 'SWITCHED_OFF', 'LOST', 'OUT_OF_MEMORY', 'NETWORK_UNCONFINED', 'NO_CAPACITY',
      'TURNED_OFF_IN_SETTINGS', 'PLAN_LIMIT', 'PLAN_NOT_STARTED',
    ]);
    assert.deepEqual(labels('managed_sandbox_event_kind'), ['CREATED', 'STOPPED', 'WOKEN', 'FAILED', 'PURGED', 'QUEUED', 'QUEUE_ENDED']);
    assert.deepEqual(labels('managed_sandbox_queue_outcome'), ['STARTED', 'TIMED_OUT', 'CANCELLED', 'CANNOT_FIT']);
    assert.deepEqual(labels('managed_sandbox_queue_cause'), ['QUOTA', 'SCHEDULER', 'BEHIND']);
    assert.deepEqual(labels('managed_sandbox_kept_mount_state'), ['WAITING', 'CONNECTED', 'REFUSED']);
    assert.deepEqual(labels('managed_sandbox_kind'), ['LINUX', 'ANDROID', 'WINDOWS', 'MACOS']);
    assert.deepEqual(labels('managed_sandbox_purge_reason'), ['EXPIRED', 'AGENT', 'OWNER', 'ACCOUNT_DELETED', 'RECYCLED']);
    assert.deepEqual(labels('managed_sandbox_state'), [
      'RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'RUNNING', 'STOPPING', 'STOPPED', 'WAKING', 'FAILED', 'PURGED', 'QUEUED', 'CANCELLED',
    ]);
  });

  await t.test('(2) a sandbox and its command round-trip with the §10 defaults', async () => {
    const accountId = await makeUser('roundtrip');
    const made = await db.managedSandbox.create({ data: sandboxData(accountId, { diskUsedBytes: 5_000_000_000n, imageEnv: { PATH: '/usr/bin' } }) });
    assert.equal(made.kind, 'LINUX');
    assert.equal(made.androidProfile, null);
    assert.equal(made.windowsProfile, null);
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
    assert.deepEqual([made.queuedFrom, made.queuedAt, made.queuedMs, made.queueEmptyRefusedAt], [null, null, 0, null], '§16.9: not queued, and it has waited for nothing');
    assert.ok(made.requestedAt instanceof Date, 'its place in the queue\'s order: when it was asked for');
    const exec = await db.managedSandboxExec.create({ data: { sandboxId: made.id } });
    assert.equal(exec.state, 'RUNNING');
    assert.equal(exec.attachedCount, 0);
    assert.equal(exec.tty, false);
    const stopped = await db.managedSandbox.update({ where: { id: made.id }, data: { state: 'STOPPED', stopReason: 'LOST', stoppedAt: new Date() } });
    assert.equal(stopped.stopReason, 'LOST');
  });

  await t.test('Android rows are ephemeral and require a curated profile', async () => {
    const accountId = await makeUser('android');
    const data = { ...sandboxData(accountId), kind: 'ANDROID' as const, diskGiB: 0, pvcName: null, androidProfile: 'api36-phone' };
    await db.managedSandbox.create({ data });
    for (const invalid of [{ androidProfile: null }, { androidProfile: 'other' }, { pvcName: 'disk' }, { diskGiB: 1 },
      { reservedDiskGiB: 1 }, { reservedAttachments: 1 }, { seedRequested: true }, { kind: 'LINUX' as const }, { windowsProfile: 'win11-dev' },
      { kind: 'WINDOWS' as const }]) {
      await assert.rejects(db.managedSandbox.create({ data: { ...data, ...invalid } }), /managed_sandbox_kind_shape/);
    }
  });

  await t.test('2262 leaves the Linux and Android rows written before it as they were', async () => {
    const accountId = await makeUser('kinds-before');
    const linux = await db.managedSandbox.create({ data: sandboxData(accountId, { state: 'STOPPED', hasRun: true, reservedDiskGiB: 20 }) });
    const android = await db.managedSandbox.create({ data: { ...sandboxData(accountId), kind: 'ANDROID', diskGiB: 0, pvcName: null, androidProfile: 'api36-tablet' } });
    const read = () => db.managedSandbox.findMany({ where: { id: { in: [linux.id, android.id] } }, orderBy: { createdAt: 'asc' } });
    const before = await read();
    // As on a database that had them before 2262: no Windows profile column, and 2227's two-branch CHECK. This runs
    // before any Windows row is written, as on such a database.
    await sql.query('ALTER TABLE managed_sandbox DROP CONSTRAINT managed_sandbox_kind_shape');
    await sql.query('ALTER TABLE managed_sandbox DROP COLUMN windows_profile');
    await sql.query(readFileSync(MIGRATIONS.find((m) => m.includes('2227_'))!, 'utf8'));
    await sql.query(readFileSync(MIGRATIONS.find((m) => m.includes('2262_'))!, 'utf8'));
    // 2262 wrote its own three-branch CHECK back; 2421's is the one a database has now.
    await sql.query(readFileSync(MIGRATIONS.find((m) => m.includes('2421_'))!, 'utf8'));
    assert.deepEqual(await read(), before);
    const check = (await sql.query<{ def: string; validated: boolean }>(
      `SELECT pg_get_constraintdef(oid) AS def, convalidated AS validated FROM pg_constraint WHERE conname = 'managed_sandbox_kind_shape'`)).rows;
    assert.equal(check.length, 1);
    assert.ok(check[0].validated, 'the CHECK is validated over the rows already there');
    assert.match(check[0].def, /'WINDOWS'/);
  });

  await t.test('2262: Windows rows are ephemeral, take a curated profile and may be seeded', async () => {
    const accountId = await makeUser('windows');
    const data = { ...sandboxData(accountId), kind: 'WINDOWS' as const, diskGiB: 0, pvcName: null, windowsProfile: 'win11-dev' };
    const made = await db.managedSandbox.create({ data });
    assert.deepEqual([made.kind, made.windowsProfile, made.androidProfile, made.pvcName], ['WINDOWS', 'win11-dev', null, null]);
    await db.managedSandbox.create({ data: { ...data, windowsProfile: 'win11-dev', seedRequested: true, reservedCpu: 2000, reservedMemoryMiB: 8192, reservedEphemeralMiB: 16384, reservedPods: 1 } });
    for (const invalid of [{ windowsProfile: null }, { windowsProfile: 'win2022-dev' }, { windowsProfile: 'api36-phone' }, { androidProfile: 'api36-phone' },
      { pvcName: 'disk' }, { diskGiB: 1 }, { reservedDiskGiB: 1 }, { reservedAttachments: 1 }, { kind: 'LINUX' as const }, { kind: 'ANDROID' as const }]) {
      await assert.rejects(db.managedSandbox.create({ data: { ...data, ...invalid } }), /managed_sandbox_kind_shape/, JSON.stringify(invalid));
    }
    // A Linux row cannot carry a Windows profile either.
    await assert.rejects(db.managedSandbox.create({ data: sandboxData(accountId, { windowsProfile: 'win11-dev' }) }), /managed_sandbox_kind_shape/);
  });

  await t.test('2421: macOS rows are ephemeral, take a curated profile, name their Mac and may be seeded', async () => {
    const accountId = await makeUser('macos');
    const data = { ...sandboxData(accountId), kind: 'MACOS' as const, diskGiB: 0, pvcName: null, macosProfile: 'macos26-dev' };
    const made = await db.managedSandbox.create({ data });
    assert.deepEqual([made.kind, made.macosProfile, made.macHost, made.windowsProfile, made.androidProfile, made.pvcName], ['MACOS', 'macos26-dev', null, null, null, null]);
    await db.managedSandbox.create({ data: { ...data, macHost: 'mac-1', seedRequested: true, reservedCpu: 4000, reservedMemoryMiB: 6144, reservedPods: 1 } });
    for (const invalid of [{ macosProfile: null }, { macosProfile: 'macos15-dev' }, { windowsProfile: 'win11-dev' }, { androidProfile: 'api36-phone' },
      { pvcName: 'disk' }, { diskGiB: 1 }, { reservedDiskGiB: 1 }, { reservedAttachments: 1 }, { kind: 'LINUX' as const }, { kind: 'ANDROID' as const }, { kind: 'WINDOWS' as const }]) {
      await assert.rejects(db.managedSandbox.create({ data: { ...data, ...invalid } }), /managed_sandbox_kind_shape/, JSON.stringify(invalid));
    }
    // No other kind carries a macOS profile or a Mac.
    await assert.rejects(db.managedSandbox.create({ data: sandboxData(accountId, { macosProfile: 'macos26-dev' }) }), /managed_sandbox_kind_shape/);
    await assert.rejects(db.managedSandbox.create({ data: sandboxData(accountId, { macHost: 'mac-1' }) }), /managed_sandbox_kind_shape/);
    // 2262 runs again in (5), and its CHECK, which 2421 replaces, knows no macOS row.
    await db.managedSandbox.deleteMany({ where: { accountId } });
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
              (SELECT count(*)::int FROM pg_indexes WHERE tablename LIKE 'managed_sandbox%') AS indexes,
              (SELECT count(*)::int FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname LIKE 'managed_sandbox%') AS labels`)).rows[0];
    const before = await shape();
    for (const migration of MIGRATIONS) await sql.query(readFileSync(migration, 'utf8'));
    assert.deepEqual(await shape(), before);
  });

  await t.test('(6) history and runs go with their sandbox, and 2200 fills in a sandbox made before it, once', async () => {
    const accountId = await makeUser('history');
    const at = (iso: string) => new Date(iso);
    // As rows written before 2200 are: no history line, no run.
    const running = await db.managedSandbox.create({ data: sandboxData(accountId, { state: 'RUNNING', hasRun: true, createdAt: at('2026-11-01T08:00:00Z'), runStartedAt: at('2026-11-01T08:05:00Z') }) });
    const stopped = await db.managedSandbox.create({
      data: sandboxData(accountId, { state: 'STOPPED', hasRun: true, cpu: 500, createdAt: at('2026-11-02T08:00:00Z'), runStartedAt: at('2026-11-02T09:00:00Z'), stopReason: 'IDLE', stoppedAt: at('2026-11-02T09:30:00Z') }),
    });
    const failed = await db.managedSandbox.create({ data: sandboxData(accountId, { state: 'FAILED', createdAt: at('2026-11-03T08:00:00Z'), failure: 'the image could not be pulled' }) });
    const purged = await db.managedSandbox.create({
      data: sandboxData(accountId, {
        state: 'PURGED', hasRun: true, createdAt: at('2026-10-01T08:00:00Z'), runStartedAt: at('2026-10-01T08:10:00Z'), stopReason: 'TTL', stoppedAt: at('2026-10-01T10:10:00Z'),
        purgeReason: 'EXPIRED', purgedAt: at('2026-10-31T10:10:00Z'),
      }),
    });
    const waking = await db.managedSandbox.create({ data: sandboxData(accountId, { state: 'WAKING', hasRun: true, createdAt: at('2026-11-04T08:00:00Z'), runStartedAt: at('2026-11-04T08:10:00Z') }) });
    const backfill = readFileSync(MIGRATIONS.find((migration) => migration.includes('2200_managed_sandbox_history_usage'))!, 'utf8');
    const lines = async (id: string) =>
      (await db.managedSandboxEvent.findMany({ where: { sandboxId: id }, orderBy: [{ at: 'asc' }, { kind: 'asc' }] }))
        .map((e) => [e.kind, e.at.toISOString(), e.stopReason ?? e.purgeReason ?? e.detail]);
    const runs = async (id: string) =>
      (await db.managedSandboxRun.findMany({ where: { sandboxId: id } })).map((r) => [r.cpu, r.startedAt.toISOString(), r.endedAt?.toISOString() ?? null]);
    for (const pass of ['once', 'twice']) {
      await sql.query(backfill);
      assert.deepEqual(await lines(running.id), [['CREATED', '2026-11-01T08:00:00.000Z', null]], pass);
      assert.deepEqual(await runs(running.id), [[2000, '2026-11-01T08:05:00.000Z', null]], `${pass}: still running, so its run is open`);
      assert.deepEqual(await lines(stopped.id), [['CREATED', '2026-11-02T08:00:00.000Z', null], ['STOPPED', '2026-11-02T09:30:00.000Z', 'IDLE']], pass);
      assert.deepEqual(await runs(stopped.id), [[500, '2026-11-02T09:00:00.000Z', '2026-11-02T09:30:00.000Z']], pass);
      assert.deepEqual(await lines(failed.id), [['CREATED', '2026-11-03T08:00:00.000Z', null], ['FAILED', '2026-11-03T08:00:00.000Z', 'the image could not be pulled']], pass);
      assert.deepEqual(await runs(failed.id), [], pass);
      assert.deepEqual(await lines(purged.id), [
        ['CREATED', '2026-10-01T08:00:00.000Z', null], ['STOPPED', '2026-10-01T10:10:00.000Z', 'TTL'], ['PURGED', '2026-10-31T10:10:00.000Z', 'EXPIRED'],
      ], pass);
      assert.deepEqual(await runs(purged.id), [[2000, '2026-10-01T08:10:00.000Z', '2026-10-01T10:10:00.000Z']], pass);
      assert.deepEqual(await runs(waking.id), [], `${pass}: a wake cleared its last run's end, so none is made up`);
    }
    // A purged sandbox's row stays, and its history with it; both go only with the row itself.
    await db.managedSandbox.delete({ where: { id: purged.id } });
    assert.deepEqual([await db.managedSandboxEvent.count({ where: { sandboxId: purged.id } }), await db.managedSandboxRun.count({ where: { sandboxId: purged.id } })], [0, 0]);
  });

  await t.test('(7) 2224: a sandbox has one live mount row, whatever else it has', async () => {
    const index = (await sql.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'managed_sandbox_exec_live_mount_key'`)).rows[0];
    assert.match(index?.indexdef ?? '', /^CREATE UNIQUE INDEX managed_sandbox_exec_live_mount_key ON public\.managed_sandbox_exec USING btree \(sandbox_id\) WHERE \(\(mount_mode IS NOT NULL\) AND \(state = 'RUNNING'::managed_sandbox_exec_state\)\)$/);
    const accountId = await makeUser('mount');
    const one = await db.managedSandbox.create({ data: sandboxData(accountId, { state: 'RUNNING' }) });
    const two = await db.managedSandbox.create({ data: sandboxData(accountId, { state: 'RUNNING' }) });
    const command = await db.managedSandboxExec.create({ data: { sandboxId: one.id } });
    assert.deepEqual(
      [command.mountMode, command.mountHolder, command.mountUnwatched, command.mountMemoryBudgetBytes, command.mountMemoryHeldBytes, command.mountEndReason],
      [null, 0, null, null, null, null],
      "a command's row is no mount",
    );
    const mount = await db.managedSandboxExec.create({ data: { sandboxId: one.id, commandId: 'a'.repeat(32), mountMode: 'READ_WRITE', mountHolder: 1 } });
    // Commands beside it, a mount of another sandbox, and this sandbox's ended mounts are all taken.
    await db.managedSandboxExec.create({ data: { sandboxId: one.id } });
    await db.managedSandboxExec.create({ data: { sandboxId: two.id, commandId: 'b'.repeat(32), mountMode: 'READ_ONLY' } });
    await db.managedSandboxExec.create({ data: { sandboxId: one.id, commandId: 'c'.repeat(32), mountMode: 'READ_ONLY', state: 'EXITED', endedAt: new Date() } });
    await db.managedSandboxExec.create({ data: { sandboxId: one.id, commandId: 'd'.repeat(32), mountMode: 'READ_WRITE', state: 'LOST', endedAt: new Date(), mountEndReason: 'The sandbox no longer had the mount.' } });
    // A second live one is not, in either mode.
    for (const mountMode of ['READ_WRITE', 'READ_ONLY'] as const) {
      await assert.rejects(db.managedSandboxExec.create({ data: { sandboxId: one.id, commandId: 'e'.repeat(32), mountMode } }), /Unique constraint|managed_sandbox_exec_live_mount_key/);
    }
    // Once it has ended, the next is.
    await db.managedSandboxExec.update({ where: { id: mount.id }, data: { state: 'EXITED', endedAt: new Date() } });
    const next = await db.managedSandboxExec.create({ data: { sandboxId: one.id, commandId: 'e'.repeat(32), mountMode: 'READ_ONLY', mountMemoryBudgetBytes: 268_435_456n, mountMemoryHeldBytes: 1n, mountUnwatched: 2 } });
    assert.deepEqual([next.mountMode, next.mountMemoryBudgetBytes, next.mountMemoryHeldBytes, next.mountUnwatched], ['READ_ONLY', 268_435_456n, 1n, 2]);
    // And a live mount cannot come back beside it.
    await assert.rejects(db.managedSandboxExec.update({ where: { id: mount.id }, data: { state: 'RUNNING' } }), /Unique constraint|managed_sandbox_exec_live_mount_key/);
  });

  await t.test('(8) 2306 backfills deliberate pre-run FAILED rows and history events to CANCELLED/STOPPED, leaving fault failures as FAILED, idempotently', async () => {
    const accountId = await makeUser('cancel-backfill');
    const createdAt = new Date('2026-12-10T10:00:00.000Z');
    const failedAt = new Date('2026-12-10T10:01:30.000Z');
    const deliberate = await db.managedSandbox.create({
      data: sandboxData(accountId, {
        state: 'FAILED',
        hasRun: false,
        failure: 'QUEUED: stopped (AGENT) before it first ran.',
        createdAt,
      }),
    });
    await db.managedSandboxEvent.createMany({
      data: [
        { sandboxId: deliberate.id, kind: 'CREATED', at: createdAt },
        { sandboxId: deliberate.id, kind: 'QUEUED', queueCause: 'QUOTA', at: new Date('2026-12-10T10:00:05.000Z') },
        { sandboxId: deliberate.id, kind: 'QUEUE_ENDED', queueOutcome: 'CANCELLED', waitedMs: 85_000, at: failedAt },
        { sandboxId: deliberate.id, kind: 'FAILED', detail: 'QUEUED: stopped (AGENT) before it first ran.', at: failedAt },
      ],
    });
    const sessionStopped = await db.managedSandbox.create({
      data: sandboxData(accountId, {
        state: 'FAILED',
        hasRun: false,
        failure: 'UNPACKING: stopped (SESSION_ENDED) before it first ran.',
        createdAt,
      }),
    });
    await db.managedSandboxEvent.create({
      data: { sandboxId: sessionStopped.id, kind: 'FAILED', detail: 'UNPACKING: stopped (SESSION_ENDED) before it first ran.', at: failedAt },
    });
    // Real fault reasons and post-run failures stay FAILED.
    const realFault = await db.managedSandbox.create({
      data: sandboxData(accountId, {
        state: 'FAILED',
        hasRun: false,
        failure: 'SANDBOX_NO_CAPACITY: Orbit Cloud has no room for a sandbox of this size, even with nothing else running. Ask for less cpu.',
        createdAt,
      }),
    });
    await db.managedSandboxEvent.create({
      data: { sandboxId: realFault.id, kind: 'FAILED', detail: realFault.failure, at: failedAt },
    });
    const postRun = await db.managedSandbox.create({
      data: sandboxData(accountId, {
        state: 'FAILED',
        hasRun: true,
        failure: 'WAKING: stopped (LOST) before it first ran.',
        createdAt,
      }),
    });

    const backfill = readFileSync(MIGRATIONS.find((migration) => migration.includes('2306_managed_sandbox_cancelled_backfill'))!, 'utf8');
    for (const pass of ['once', 'twice']) {
      await sql.query(backfill);
      const d = await db.managedSandbox.findUniqueOrThrow({ where: { id: deliberate.id } });
      assert.deepEqual([d.state, d.stopReason, d.failure, d.stoppedAt?.toISOString()], ['CANCELLED', 'AGENT', null, failedAt.toISOString()], pass);
      const dEvents = await db.managedSandboxEvent.findMany({ where: { sandboxId: deliberate.id }, orderBy: [{ at: 'asc' }, { kind: 'asc' }] });
      assert.deepEqual(
        dEvents.map((e) => [e.kind, e.stopReason, e.detail]),
        [
          ['CREATED', null, null],
          ['QUEUED', null, null],
          ['STOPPED', 'AGENT', null],
          ['QUEUE_ENDED', null, null],
        ],
        pass,
      );
      const s = await db.managedSandbox.findUniqueOrThrow({ where: { id: sessionStopped.id } });
      assert.deepEqual([s.state, s.stopReason, s.failure], ['CANCELLED', 'SESSION_ENDED', null], pass);
      const sEvents = await db.managedSandboxEvent.findMany({ where: { sandboxId: sessionStopped.id } });
      assert.deepEqual(sEvents.map((e) => [e.kind, e.stopReason, e.detail]), [['STOPPED', 'SESSION_ENDED', null]], pass);

      const f = await db.managedSandbox.findUniqueOrThrow({ where: { id: realFault.id } });
      assert.deepEqual([f.state, f.stopReason], ['FAILED', null], pass);
      const fEvents = await db.managedSandboxEvent.findMany({ where: { sandboxId: realFault.id } });
      assert.equal(fEvents[0]?.kind, 'FAILED', pass);

      const p = await db.managedSandbox.findUniqueOrThrow({ where: { id: postRun.id } });
      assert.equal(p.state, 'FAILED', pass);
    }
  });
});
