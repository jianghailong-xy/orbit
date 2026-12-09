/**
 * Windows rows on every PVC path (docs/windows-sandbox-design.md §3), over a real PostgreSQL:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/windows-sandbox-pvc.pg.spec.ts
 *
 * A Windows machine has no volume, as an Android device has none: admission writes it with no disk, D3's compute and
 * no attachment, neither counts it toward the kept limit nor recycles a kept Linux sandbox for it; a stop or a delete
 * discards it (PURGED, no 30-day purge date, no wake); deleting the account leaves nothing of it; and the sweep never
 * takes a PVC named after it for its own. No step asks Kubernetes for, or about, a PVC of a Windows row.
 *
 * Not destructive: every row belongs to an account this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { sandboxWorld } from '../test-support/sandbox-world';
import type { PersistentVolumeClaim } from './kube-client';
import { createSandbox } from './managed-sandbox-capacity';
import { SANDBOX_DEPLOYMENT_LABEL, sandboxRunPodName } from './managed-sandbox-pods';
import { deleteAccountSandboxRows, purgeAccountSandboxes } from './sandbox-account-deletion';
import { sandboxSizes } from './sandbox-sizes';
import type { SandboxRuntime } from './sandbox-worker';

const URL = process.env.COORDINATOR_PG_URL;
const IMAGE = 'registry.example/orbit/win2025@sha256:' + 'b'.repeat(64);

test('Windows rows on the PVC paths', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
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

  const w = await sandboxWorld(db);
  // Linux readiness passed (classes there, its canary passed), so that a Linux sandbox can run beside the Windows rows.
  await w.sweepNow();
  assert.equal(await w.readiness?.refusal(), null, 'ready');
  const pvcCalls = () => w.cluster.calls.filter((call) => call.kind === 'persistentvolumeclaims').length;

  /** A Windows row as admission writes it (managed-sandbox-capacity.ts), `keptLimit` as a spec sets it. */
  const windows = async (accountId: string, profile: 'win2025-dev' | 'win11-dev' = 'win2025-dev', keptLimit?: number) => {
    const id = randomUUID();
    return createSandbox(db, {
      id, accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, deploymentId: w.lifecycle.deploymentId,
      purpose: 'Windows PVC paths', imageRef: IMAGE, kind: 'WINDOWS', windowsProfile: profile, imageDigest: IMAGE.split('@')[1],
      podName: sandboxRunPodName(id), pvcName: null, stateDeadlineAt: null, seedRequested: true, ttlMinutes: 120, at: w.clock.now,
    }, sandboxSizes(w.sandbox), keptLimit);
  };
  /** As the lifecycle leaves one that became ready. */
  const run = (id: string) => db.managedSandbox.update({
    where: { id }, data: { state: 'RUNNING', hasRun: true, runStartedAt: w.clock.now, stopsAt: new Date(w.clock.now.getTime() + 120 * 60_000) },
  });

  await t.test('admission writes no disk, D3 compute and no attachment, and neither counts nor recycles a kept sandbox', async () => {
    const accountId = await w.account();
    const kept = await w.running(accountId, null);
    await w.lifecycle.stop(accountId, kept.id, 'AGENT');
    await w.drive(kept.id, 'STOPPED');
    const calls = pvcCalls();
    const { created, recycled } = await windows(accountId, 'win11-dev', 1);
    assert.equal(recycled, null, 'at the kept limit, the stopped Linux sandbox is not recycled for a Windows one');
    assert.deepEqual(
      [created.kind, created.windowsProfile, created.androidProfile, created.state, created.pvcName, created.seedRequested],
      ['WINDOWS', 'win11-dev', null, 'STARTING', null, true],
    );
    assert.deepEqual(
      [created.cpu, created.memoryMiB, created.diskGiB, created.reservedCpu, created.reservedMemoryMiB, created.reservedEphemeralMiB, created.reservedPods, created.reservedDiskGiB, created.reservedAttachments],
      [2000, 8192, 0, 2000, 8192, 16384, 1, 0, 0],
    );
    assert.equal((await db.managedSandbox.findUniqueOrThrow({ where: { id: kept.id } })).state, 'STOPPED', 'the kept one is still kept');
    assert.equal(pvcCalls(), calls, 'no PVC was asked for');
    // The account cap counts every compute-holding row; a Linux create still recycles only Linux sandboxes.
    const second = await windows(accountId);
    await assert.rejects(windows(accountId), /SANDBOX_RUNNING_LIMIT|two compute reservations/);
    for (const id of [created.id, second.created.id]) await w.lifecycle.delete(accountId, id, 'AGENT');
  });

  await t.test('a stop discards the machine: PURGED, no purge date, no wake, no PVC', async () => {
    const accountId = await w.account();
    const { created } = await windows(accountId);
    await run(created.id);
    const calls = pvcCalls();
    await w.lifecycle.stop(accountId, created.id, 'IDLE');
    await w.lifecycle.advance(created.id);
    const stopped = await db.managedSandbox.findUniqueOrThrow({ where: { id: created.id } });
    assert.deepEqual(
      [stopped.state, stopped.stopReason, stopped.purgeAt, stopped.purgedAt?.getTime(), stopped.podName, stopped.reservedPods, stopped.reservedCpu, stopped.reservedDiskGiB],
      ['PURGED', 'IDLE', null, w.clock.now.getTime(), null, 0, 0, 0],
    );
    const events = await db.managedSandboxEvent.findMany({ where: { sandboxId: created.id }, orderBy: { at: 'asc' }, select: { kind: true } });
    assert.ok(events.some((e) => e.kind === 'PURGED'), 'its history says it was discarded');
    await assert.rejects(w.lifecycle.wake({ accountId, sandboxId: created.id, runsForSessionId: null }), (error: { getResponse?: () => unknown }) => {
      assert.equal((error.getResponse?.() as { code?: string }).code, 'SANDBOX_WINDOWS_ACTION_UNSUPPORTED');
      return true;
    });
    assert.equal(pvcCalls(), calls, 'no PVC was read or deleted');
    // The 30-day purge is the deployment's: it may purge the kept Linux sandbox above, never this machine.
    const expired = await w.lifecycle.purgeExpired(new Date(w.clock.now.getTime() + 40 * 86_400_000));
    assert.ok(!expired.includes(created.id), 'nothing of it is kept for the 30-day purge');
  });

  await t.test('a delete of a starting or running machine stops it and purges it with its reason', async () => {
    const accountId = await w.account();
    const starting = (await windows(accountId)).created;
    const running = (await windows(accountId, 'win11-dev')).created;
    await run(running.id);
    const calls = pvcCalls();
    for (const id of [starting.id, running.id]) {
      await w.lifecycle.delete(accountId, id, 'OWNER');
      await w.lifecycle.advance(id);
      const row = await db.managedSandbox.findUniqueOrThrow({ where: { id } });
      assert.deepEqual([row.state, row.purgeReason, row.purgeAt, row.reservedPods, row.reservedDiskGiB], ['PURGED', 'OWNER', null, 0, 0], id);
    }
    assert.equal(pvcCalls(), calls);
  });

  await t.test('deleting the account leaves no Windows row and asks for no PVC', async () => {
    const accountId = await w.account();
    const running = (await windows(accountId)).created;
    await run(running.id);
    await windows(accountId, 'win11-dev');
    const calls = pvcCalls();
    const runtime = { enabled: true, lifecycle: w.lifecycle, readiness: w.readiness, sweep: w.sweep } as unknown as SandboxRuntime;
    await purgeAccountSandboxes(db, runtime, accountId);
    const rows = await db.managedSandbox.findMany({ where: { accountId } });
    assert.ok(rows.every((r) => r.state === 'PURGED' && r.purgeReason === 'ACCOUNT_DELETED' && r.podName === null && r.reservedDiskGiB === 0), JSON.stringify(rows.map((r) => [r.state, r.purgeReason, r.podName])));
    assert.equal(await db.$transaction((tx) => deleteAccountSandboxRows(tx, accountId)), 2);
    assert.equal(await db.managedSandbox.count({ where: { accountId } }), 0);
    assert.equal(pvcCalls(), calls);
  });

  await t.test('orphan reconciliation never takes a PVC named after a Windows row for its own', async () => {
    const accountId = await w.account();
    const { created } = await windows(accountId);
    await w.lifecycle.delete(accountId, created.id, 'AGENT');
    await w.lifecycle.advance(created.id);
    const name = `sandbox-${created.id}`;
    w.cluster.plant<PersistentVolumeClaim>('persistentvolumeclaims', {
      apiVersion: 'v1', kind: 'PersistentVolumeClaim',
      metadata: { name, namespace: w.kube.namespace, labels: { [SANDBOX_DEPLOYMENT_LABEL]: w.lifecycle.deploymentId } },
      spec: {},
    } as unknown as PersistentVolumeClaim);
    const deletes = w.cluster.count('delete', 'persistentvolumeclaims');
    const report = await w.sweepNow();
    assert.ok(report.orphanPvcsReported.includes(name), 'no Windows row holds it, so it is reported');
    assert.ok(w.cluster.object('persistentvolumeclaims', name), 'and left in place');
    assert.equal(w.cluster.count('delete', 'persistentvolumeclaims'), deletes);
  });
});
