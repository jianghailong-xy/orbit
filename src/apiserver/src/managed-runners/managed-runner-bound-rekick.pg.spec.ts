/**
 * The PVC-Bound re-kick (managed-runner-worker.ts, "clearance probes"): a real manager and its worker over a real
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, against the in-memory Kubernetes namespace of
 * `test-support/fake-kube-client.ts` with its claims left Pending until the test binds them, as a provisioner that
 * takes its time does. The poll is a minute and the fast re-kick is off (its first delay is the poll's), so nothing but
 * the probe can drive the mapping on before the minute is out. Measured before it (cold-start-after-phases-1-4.md):
 * the Pod came 4.4-7.3 s after the PV was ready.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-runner-bound-rekick.pg.spec.ts
 *
 *   (1) the claim binds: the runner's Pod is created within two seconds, a full poll early;
 *   (2) the control: with the probe's window at 0 the same bind waits for the poll, until a kick.
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { managedRunnerWorld, quiet } from '../test-support/managed-runner-world';
import { managedPodName, managedPvcName } from './managed-runner-resources';
import { ManagedRunnerWorker } from './managed-runner-worker';

const URL = process.env.COORDINATOR_PG_URL;
const POLL_MS = 60_000;

/** Resolves once `ready()` holds, asking every 10 ms; fails after `withinMs`. */
async function until(ready: () => Promise<boolean> | boolean, withinMs: number, what: string): Promise<number> {
  const started = Date.now();
  while (Date.now() - started < withinMs) {
    if (await ready()) return Date.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`${what}: not within ${withinMs} ms`);
}

test('the PVC-Bound re-kick drives a provisioning runner on when its claim binds, not at the next poll', {
  skip: !URL, concurrency: 1, timeout: 120_000,
}, async (t) => {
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

  /** A new owner's runner left waiting on its unbound claim by a started worker with the given probe window. */
  async function waitingOnItsClaim(label: string, clearanceWindowMs: number) {
    const w = managedRunnerWorld(db);
    w.cluster.autoBind = false;
    const manager = w.manager(`replica-${label}`);
    const worker = new ManagedRunnerWorker(manager, POLL_MS, quiet, { fastRekickBaseMs: POLL_MS, clearanceProbeMs: 50, clearanceWindowMs });
    const ownerId = await w.makeUser(label);
    await w.service.ensure(ownerId, `ensure-${label}`);
    worker.start();
    await until(async () => !!(await w.mappingOf(ownerId)).pvcUid, 10_000, 'the claim made and recorded');
    // The pass that made the claim ends on its wait; the bind comes after it, as a provisioner's does.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const mapping = await w.mappingOf(ownerId);
    assert.equal(mapping.managementState, 'PROVISIONING');
    assert.equal(w.cluster.object('pods', managedPodName(mapping.runnerId)), undefined, 'nothing moves while the claim is Pending');
    return { w, worker, mapping };
  }

  await t.test('(1) the claim binds: the runner\'s Pod is created within two seconds, a full poll early', async () => {
    const { w, worker, mapping } = await waitingOnItsClaim('rekick', 60_000);
    try {
      w.cluster.bind(managedPvcName(mapping.runnerId));
      const tookMs = await until(() => !!w.cluster.object('pods', managedPodName(mapping.runnerId)), 2_000, 'the Pod after the bind');
      t.diagnostic(`the Pod was created ${tookMs} ms after the claim bound (poll ${POLL_MS} ms, fast re-kick off)`);
      const after = await w.mappingOf(mapping.ownerId);
      assert.equal(after.managementState, 'STARTING');
      assert.ok(after.pvUid && after.volumeHandle);
    } finally {
      await worker.stop();
    }
  });

  await t.test('(2) the control: with no probe the same bind waits for the poll, until something kicks a pass', async () => {
    const { w, worker, mapping } = await waitingOnItsClaim('no-probe', 0);
    try {
      w.cluster.bind(managedPvcName(mapping.runnerId));
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      assert.equal(w.cluster.object('pods', managedPodName(mapping.runnerId)), undefined, 'two seconds on, the poll is still most of a minute away');
      worker.kick();
      await until(() => !!w.cluster.object('pods', managedPodName(mapping.runnerId)), 2_000, 'the Pod after a kick');
    } finally {
      await worker.stop();
    }
  });
});
