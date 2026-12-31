/**
 * The hosted services tables and generalized route target (migration 2445; docs/cloud-services-design.md
 * §1, §3.4, §4.2, §4.3; milestone S1), over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-service-schema.pg.spec.ts
 *
 *   (1) all four tables, columns and enums exist, and `managed_sandbox_route` carries nullable `sandbox_id`
 *       plus `service_id` with its XOR target CHECK constraint;
 *   (2) ManagedService, ManagedServiceRelease, ManagedServiceSecret and ManagedServiceRun round-trip with defaults;
 *   (3) a route host can target a hosted service as well as a sandbox, never neither and never both, and
 *       hostnames are globally unique across sandboxes and services;
 *   (4) ManagedServiceSecret enforces `^[A-Z][A-Z0-9_]{0,63}$` at the database level and uniqueness per (service, component, name);
 *   (5) active service names are unique per account while deleted services free their name; deleting an account
 *       with services is RESTRICTed, and deleting a service cascades to releases, secrets, runs and routes;
 *   (6) migration 2445 is idempotent when re-applied.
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
const MIGRATION = path.resolve(__dirname, '../../prisma/migrations/2445_managed_services/migration.sql');

test('the hosted service tables and generalized route target (migration 2445)', { skip: !URL, concurrency: 1, timeout: 300_000 }, async (t) => {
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

  const makeUser = async (label: string) =>
    (await db.user.create({ data: { email: `${label}-${randomUUID()}@example.invalid`, name: label } })).id;

  const serviceData = (accountId: string, over: Record<string, unknown> = {}) => {
    const id = (over.id as string | undefined) ?? randomUUID();
    return {
      id,
      accountId,
      deploymentId: 'deploy-svc',
      name: `svc-${id.slice(0, 8)}`,
      pvcName: `svc-${id}`,
      sourceKind: 'IMAGE' as const,
      imageRef: 'ghcr.io/example/web:latest',
      command: 'node server.js',
      port: 8080,
      cpu: 250,
      memoryMiB: 1024,
      diskGiB: 4,
      ...over,
    };
  };

  await t.test('(1) tables, columns, enums and route target constraint exist', async () => {
    const columns = (await sql.query<{ table_name: string; column_name: string; is_nullable: string }>(
      `SELECT table_name, column_name, is_nullable FROM information_schema.columns
        WHERE table_name IN ('managed_service', 'managed_service_release', 'managed_service_secret', 'managed_service_run', 'managed_sandbox_route')`,
    )).rows;
    const of = (table: string) => columns.filter((c) => c.table_name === table).map((c) => c.column_name).sort();
    assert.deepEqual(of('managed_service'), [
      'account_id', 'applied_config', 'component_health', 'disk_usage', 'disk_low_since', 'disk_low_notice_at', 'backup_claim_count', 'backup_claims', 'backup_due_at', 'backup_late_at', 'backup_late_notice_at', 'backup_lease_id',
      'backup_lease_until', 'backup_pod_claim', 'backup_pod_writes', 'restore_id', 'restore_test_due_at', 'command', 'cpu', 'crash_count', 'crash_loops', 'crash_window_started_at', 'created_at', 'created_by_session_id',
      'current_release_id', 'deleted_at', 'deployment_id', 'disk_gib', 'failure', 'folders', 'previous_release_id', 'retired_pvc_names',
      'returned_from_release_id', 'snapshot_pvc_name', 'snapshot_ready_at', 'target_release_id', 'health', 'health_checked_at', 'health_detail', 'health_path', 'id', 'image_digest',
      'image_ref', 'last_healthy_at', 'log_due_at', 'log_late_notice_at', 'memory_mib', 'name', 'next_retry_at', 'pod_failure_times', 'pod_ip', 'pod_name', 'pod_uid', 'port', 'purpose', 'pvc_name',
      'queued_at', 'queued_from', 'required_secrets', 'reserved_attachments', 'reserved_cpu', 'reserved_disk_gib',
      'reserved_ephemeral_mib', 'reserved_memory_mib', 'reserved_pods', 'retry_attempt', 'run_started_at', 'source_kind',
      'source_sandbox_id', 'state', 'state_deadline_at', 'stop_notice_at', 'stop_reason', 'stopped_at', 'unhealthy_notice_at', 'unhealthy_since', 'updated_at',
    ].sort());
    assert.deepEqual(of('managed_service_release'), [
      'code_from_id', 'command', 'components', 'created_at', 'created_by_session_id', 'ended_at', 'failure', 'filesystem_ready_at', 'folders', 'root_dir', 'health_path', 'id', 'image_digest',
      'image_ref', 'live_at', 'port', 'sequence', 'service_id', 'source_kind', 'source_sandbox_id', 'started_at', 'state',
    ].sort());
    assert.deepEqual(of('managed_service_secret'), [
      'component', 'created_at', 'id', 'managed', 'name', 'owner_id', 'service_id', 'updated_at', 'value_enc',
    ].sort());
    assert.deepEqual(of('managed_service_run'), ['cpu', 'ended_at', 'id', 'service_id', 'started_at']);

    const routeCols = new Map(columns.filter((c) => c.table_name === 'managed_sandbox_route').map((c) => [c.column_name, c.is_nullable]));
    assert.equal(routeCols.get('sandbox_id'), 'YES', 'sandbox_id is nullable so a route can target a service');
    assert.equal(routeCols.get('service_id'), 'YES', 'service_id targets a hosted service');

    const enums = (await sql.query<{ typname: string; labels: string[] }>(
      `SELECT t.typname, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
         FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
        WHERE t.typname LIKE 'managed_service%' GROUP BY t.typname`,
    )).rows;
    const labels = (name: string) => enums.find((e) => e.typname === name)?.labels;
    assert.deepEqual(labels('managed_service_state'), [
      'AWAITING_SECRETS', 'PROVISIONING', 'DEPLOYING', 'RUNNING', 'STOPPING', 'STOPPED', 'CRASH_LOOP', 'QUEUED', 'FAILED', 'DELETED',
    ]);
    assert.deepEqual(labels('managed_service_health'), ['HEALTHY', 'UNHEALTHY']);
    assert.deepEqual(labels('managed_service_source_kind'), ['SANDBOX', 'IMAGE']);
    assert.deepEqual(labels('managed_service_release_state'), ['PENDING', 'DEPLOYING', 'LIVE', 'SUPERSEDED', 'FAILED']);
    assert.deepEqual(labels('managed_service_stop_reason'), [
      'OWNER', 'AGENT', 'ADMIN', 'CRASH_LOOP', 'ACCOUNT_DISABLED', 'ACCOUNT_DELETED', 'TURNED_OFF_IN_SETTINGS', 'SWITCHED_OFF',
      'PLAN_LIMIT', 'PLAN_NOT_STARTED',
    ]);
  });

  await t.test('(2) ManagedService, Release, Secret and Run round-trip with defaults', async () => {
    const accountId = await makeUser('svc-roundtrip');
    const service = await db.managedService.create({ data: serviceData(accountId, { requiredSecrets: ['API_KEY'] }) });
    assert.equal(service.state, 'PROVISIONING');
    assert.equal(service.crashCount, 0);
    assert.deepEqual(service.podFailureTimes, []);
    assert.equal(service.reservedPods, 0);
    assert.deepEqual(service.requiredSecrets, ['API_KEY']);

    const release = await db.managedServiceRelease.create({
      data: { serviceId: service.id, sequence: 1, sourceKind: 'IMAGE', imageRef: service.imageRef, command: service.command, port: 8080 },
    });
    assert.equal(release.state, 'PENDING');
    assert.equal(release.filesystemReadyAt, null);
    await assert.rejects(
      db.managedServiceRelease.create({
        data: { serviceId: service.id, sequence: 1, sourceKind: 'IMAGE', command: service.command, port: 8080 },
      }),
      /Unique constraint|managed_service_release_seq_key/,
    );

    const secret = await db.managedServiceSecret.create({
      data: { serviceId: service.id, ownerId: accountId, name: 'API_KEY', valueEnc: 'iv:tag:ct' },
    });
    assert.equal(secret.name, 'API_KEY');

    const run = await db.managedServiceRun.create({
      data: { serviceId: service.id, cpu: 250, startedAt: new Date('2026-12-24T10:00:00Z') },
    });
    assert.equal(run.endedAt, null);
  });

  await t.test('(3) route host targets either a service or a sandbox, never neither or both, with global host uniqueness', async () => {
    const accountId = await makeUser('svc-route');
    const service = await db.managedService.create({ data: serviceData(accountId) });
    const sandbox = await db.managedSandbox.create({
      data: { accountId, deploymentId: 'deploy-svc', imageRef: 'orbit-sandbox:latest', pvcName: `sb-${randomUUID()}`, cpu: 1000, memoryMiB: 4096, diskGiB: 10 },
    });

    const svcHost = `app--${service.id.slice(0, 8)}.preview.invalid`;
    const svcRoute = await db.managedSandboxRoute.create({
      data: { serviceId: service.id, port: 8080, host: svcHost },
    });
    assert.equal(svcRoute.sandboxId, null);
    assert.equal(svcRoute.serviceId, service.id);
    assert.equal(svcRoute.visibility, 'OWNER');

    // A service has at most one route.
    await assert.rejects(
      db.managedSandboxRoute.create({ data: { serviceId: service.id, port: 8081, host: `other-${svcHost}` } }),
      /Unique constraint|managed_sandbox_route_service_key/,
    );

    // Hostnames are unique across sandboxes and services.
    await assert.rejects(
      db.managedSandboxRoute.create({ data: { sandboxId: sandbox.id, port: 8080, host: svcHost } }),
      /Unique constraint|managed_sandbox_route_host_key/,
    );

    // Neither target is refused.
    await assert.rejects(
      db.managedSandboxRoute.create({ data: { port: 8080, host: `none-${randomUUID().slice(0, 8)}.preview.invalid` } }),
      /managed_sandbox_route_target_chk/,
    );

    // Both targets at once is refused.
    await assert.rejects(
      db.managedSandboxRoute.create({ data: { sandboxId: sandbox.id, serviceId: service.id, port: 8080, host: `both-${randomUUID().slice(0, 8)}.preview.invalid` } }),
      /managed_sandbox_route_target_chk/,
    );
  });

  await t.test('(4) secret name CHECK enforces ^[A-Z][A-Z0-9_]{0,63}$ and uniqueness per service', async () => {
    const accountId = await makeUser('svc-secret-chk');
    const service = await db.managedService.create({ data: serviceData(accountId) });
    await db.managedServiceSecret.create({ data: { serviceId: service.id, ownerId: accountId, name: 'A', valueEnc: 'iv:tag:ct' } });
    await db.managedServiceSecret.create({ data: { serviceId: service.id, ownerId: accountId, name: 'A' + '0'.repeat(63), valueEnc: 'iv:tag:ct' } });

    await assert.rejects(
      db.managedServiceSecret.create({ data: { serviceId: service.id, ownerId: accountId, name: 'A', valueEnc: 'iv:tag:ct2' } }),
      /Unique constraint|managed_service_secret_name_key/,
    );
    await db.managedServiceSecret.create({ data: { serviceId: service.id, ownerId: accountId, component: 'db', name: 'A', valueEnc: 'iv:tag:ct' } });

    for (const bad of ['', 'lowercase', '1STARTS_DIGIT', '_UNDERSCORE', 'HAS-DASH', 'HAS SPACE', 'A' + '0'.repeat(64)]) {
      await assert.rejects(
        db.managedServiceSecret.create({ data: { serviceId: service.id, ownerId: accountId, name: bad, valueEnc: 'iv:tag:ct' } }),
        /managed_service_secret_name_chk/,
        `invalid secret name ${JSON.stringify(bad)} must be rejected`,
      );
    }
  });

  await t.test('(5) active name uniqueness, account delete RESTRICT, and service delete CASCADE', async () => {
    const accountId = await makeUser('svc-lifecycle');
    const first = await db.managedService.create({ data: serviceData(accountId, { name: 'my-api' }) });
    // Duplicate active name for same account fails.
    await assert.rejects(
      db.managedService.create({ data: serviceData(accountId, { name: 'my-api' }) }),
      /Unique constraint|managed_service_account_name_active_key/,
    );
    // Marking the first deleted frees the name.
    await db.managedService.update({ where: { id: first.id }, data: { state: 'DELETED', deletedAt: new Date() } });
    const second = await db.managedService.create({ data: serviceData(accountId, { name: 'my-api' }) });
    assert.notEqual(second.id, first.id);

    // Account deletion is RESTRICTed while services exist.
    await assert.rejects(sql.query(`DELETE FROM "user" WHERE id = $1`, [accountId]), /managed_service_account_id_fkey/);

    // Deleting a service cascades to releases, secrets, runs and routes.
    await db.managedServiceRelease.create({ data: { serviceId: second.id, sequence: 1, sourceKind: 'IMAGE', command: 'node .', port: 8080 } });
    await db.managedServiceSecret.create({ data: { serviceId: second.id, ownerId: accountId, name: 'TOKEN', valueEnc: 'iv:tag:ct' } });
    await db.managedServiceRun.create({ data: { serviceId: second.id, cpu: 250, startedAt: new Date() } });
    await db.managedSandboxRoute.create({ data: { serviceId: second.id, port: 8080, host: `cascade-${second.id.slice(0, 8)}.preview.invalid` } });

    await db.managedService.delete({ where: { id: second.id } });
    assert.deepEqual([
      await db.managedServiceRelease.count({ where: { serviceId: second.id } }),
      await db.managedServiceSecret.count({ where: { serviceId: second.id } }),
      await db.managedServiceRun.count({ where: { serviceId: second.id } }),
      await db.managedSandboxRoute.count({ where: { serviceId: second.id } }),
    ], [0, 0, 0, 0]);
  });

  await t.test('(6) migration 2445 runs a second time and changes nothing', async () => {
    const shape = async () => (await sql.query(
      `SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_name LIKE 'managed_service%') AS columns,
              (SELECT count(*)::int FROM pg_indexes WHERE tablename LIKE 'managed_service%') AS indexes,
              (SELECT count(*)::int FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname LIKE 'managed_service%') AS labels`,
    )).rows[0];
    const before = await shape();
    await sql.query(readFileSync(MIGRATION, 'utf8'));
    assert.deepEqual(await shape(), before);
  });

  await t.test('(7) migration 2452 leaves a service on the release its volume has', async () => {
    const accountId = await makeUser('svc-2452');
    const release = (serviceId: string, sequence: number, over: Record<string, unknown> = {}) => db.managedServiceRelease.create({
      data: { serviceId, sequence, sourceKind: 'IMAGE', command: 'node .', port: 8080, filesystemReadyAt: new Date(), ...over },
    });
    const live = await db.managedService.create({ data: serviceData(accountId, { state: 'RUNNING' }) });
    await release(live.id, 1, { state: 'SUPERSEDED', liveAt: new Date() });
    const second = await release(live.id, 2, { state: 'LIVE', liveAt: new Date() });
    await db.managedService.update({ where: { id: live.id }, data: { currentReleaseId: second.id } });
    // Its last deploy failed before its files were there. The root before it is gone.
    const failed = await db.managedService.create({ data: serviceData(accountId, { state: 'FAILED' }) });
    const gone = await release(failed.id, 1, { state: 'LIVE', liveAt: new Date() });
    const last = await release(failed.id, 2, { state: 'FAILED', filesystemReadyAt: null });
    await db.managedService.update({ where: { id: failed.id }, data: { currentReleaseId: gone.id } });

    const migration = readFileSync(path.resolve(__dirname, '../../prisma/migrations/2452_service_safe_deploys/migration.sql'), 'utf8');
    const updates = migration.slice(migration.indexOf('UPDATE "managed_service_release"'));
    assert.equal(updates.match(/^UPDATE/gm)?.length, 3);
    await sql.query(updates);
    const read = async (id: string) => {
      const { targetReleaseId, currentReleaseId, folders } = await db.managedService.findUniqueOrThrow({ where: { id } });
      return { targetReleaseId, currentReleaseId, folders };
    };
    assert.deepEqual(await read(live.id), { targetReleaseId: second.id, currentReleaseId: second.id, folders: [] });
    assert.deepEqual(await read(failed.id), { targetReleaseId: last.id, currentReleaseId: null, folders: [] });
    const root = async (id: string) => (await db.managedServiceRelease.findUniqueOrThrow({ where: { id } })).rootDir;
    assert.deepEqual([await root(second.id), await root(last.id)], ['rootfs', `releases/${last.id}`]);
  });
});
