/**
 * A Cloud Runner whose size the cluster cannot fit is waiting for capacity, said in English with its size, to its
 * owner (the managed runner status every client draws through `managedRunnerDisplay`) and to the administrator (the
 * Users page's Cloud Runner size answer) — never a silent hang, and never failed for it. The manager against the
 * in-memory Kubernetes namespace of `test-support/fake-kube-client.ts`, its scheduler scripted to leave the runner's
 * Pod Pending and `Unschedulable` as a cluster with no node of room does (as the sandbox queue's spec scripts it),
 * over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty; the clock is the test's.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-runner-unschedulable.pg.spec.ts
 *
 *   (1) sized 4 cores / 8 GiB, its Pod unschedulable: under 30 seconds it is still preparing; past them its status is
 *       WAITING_CAPACITY with the notice naming the size, which the clients show as "Waiting for capacity", and the
 *       administrator's answer carries the same notice. Past its startup deadline many times over it is not failed and
 *       its Pod is kept; once the scheduler places the Pod it becomes READY, and the notice is gone everywhere;
 *   (2) a size larger than the environment's whole budget: refused at admission, WAITING_CAPACITY with the notice
 *       that it cannot start at this size, to both; cleared back to the default, it starts.
 *
 * Not destructive: every row belongs to a user this run creates, and each world has a pool of its own.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { managedRunnerDisplay } from '@orbit/shared';
import type { ManagedRunner, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { managedRunnerWorld, type ManagedRunnerWorld } from '../test-support/managed-runner-world';
import type { Pod } from './kube-client';
import type { ReconcileOutcome } from './managed-runner-manager';
import { managedPodName } from './managed-runner-resources';
import { ManagedRunnerSizeAdminController } from './managed-runner-size-admin.controller';
import { ManagedRunnerService } from './managed-runner.service';

const URL = process.env.COORDINATOR_PG_URL;
/** The size an administrator sets: 4 cores / 8 GiB. */
const BIGGER = { cpuMillis: 4000, memoryMiB: 8192 };
/** What a scheduler with no node of room says (operator log only). */
const INSUFFICIENT = '0/3 nodes are available: 3 Insufficient cpu, 3 Insufficient memory. preemption: 0/3 nodes are available.';

/** The exact notice the owner's clients and the administrator read for an unschedulable 4 cores / 8 GiB runner. */
const UNSCHEDULABLE_NOTICE =
  "No machine in the cluster has room for this runner's size (4 cores / 8 GiB) right now, so it is queued. "
  + 'It starts by itself once room frees up; nothing was removed or resized to make room.';
/** The exact notice for a 4 cores / 8 GiB runner larger than the environment's whole budget. */
const TOO_LARGE_NOTICE =
  "This runner's size (4 cores / 8 GiB) is more than the managed environment can hold even with nothing else running, so it is queued and cannot start at this size. "
  + 'It starts once an administrator gives it a smaller size or an operator adds room; nothing was removed or resized to make room.';

test('a Cloud Runner size the cluster cannot fit waits for capacity, said in English to its owner and the administrator', {
  skip: !URL, concurrency: 1, timeout: 600_000,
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

  /** The administrator's write (managed-runner-size-admin.controller.ts): the size columns, the revision moved. */
  async function setSize(m: ManagedRunner, size: { cpuMillis: number; memoryMiB: number } | null): Promise<void> {
    await db.managedRunner.update({
      where: { id: m.id },
      data: size
        ? { sizeCpuMillis: size.cpuMillis, sizeMemoryMiB: size.memoryMiB, sizeSetBy: m.ownerId, sizeSetAt: new Date(), revision: { increment: 1 } }
        : { sizeCpuMillis: null, sizeMemoryMiB: null, sizeSetBy: null, sizeSetAt: null, revision: { increment: 1 } },
    });
  }

  /** A new owner whose runner has its size set before it is first made. */
  async function sizedOwner(w: ManagedRunnerWorld, label: string): Promise<{ ownerId: string; mapping: ManagedRunner }> {
    const ownerId = await w.makeUser(label);
    await w.service.ensure(ownerId, `ensure-${label}`);
    await setSize(await w.mappingOf(ownerId), BIGGER);
    return { ownerId, mapping: await w.mappingOf(ownerId) };
  }

  /** What the owner's clients draw (`managedRunnerDisplay` over GET /managed-runner/status) and the administrator reads. */
  async function views(w: ManagedRunnerWorld, ownerId: string) {
    const status = await w.service.status(ownerId);
    const display = managedRunnerDisplay(status)!;
    const admin = await new ManagedRunnerSizeAdminController(w.prisma, w.runtime, new ManagedRunnerService(w.prisma, { enabled: true, problem: null }, w.runtime)).read(ownerId);
    return { status, display, admin };
  }

  /** Reconcile past every retry time, without heartbeats, until `done` holds of the mapping; the outcomes. */
  async function passUntil(w: ManagedRunnerWorld, ownerId: string, done: (m: ManagedRunner) => boolean): Promise<ReconcileOutcome[]> {
    const outcomes: ReconcileOutcome[] = [];
    for (let i = 0; i < 30; i += 1) {
      const m = await w.mappingOf(ownerId);
      if (done(m)) return outcomes;
      if (m.nextAttemptAt && m.nextAttemptAt > w.now()) w.clock.ms = m.nextAttemptAt.getTime() + 1;
      outcomes.push(await w.primary.reconcile(m.id));
    }
    assert.fail(`never reached: ${outcomes.join(' → ')}`);
  }

  await t.test('(1) its Pod unschedulable: waiting for capacity with the size named, never failed, READY once placed', async () => {
    const w = managedRunnerWorld(db);
    const { ownerId, mapping } = await sizedOwner(w, 'unschedulable');
    const podName = managedPodName(mapping.runnerId);
    w.cluster.scheduler = { reason: 'Unschedulable', message: INSUFFICIENT, since: () => w.now(), pods: (name) => name === podName };

    await passUntil(w, ownerId, (m) => m.managementState === 'STARTING' && !!m.podUid);
    const made = await w.mappingOf(ownerId);
    const pod = w.cluster.object<Pod>('pods', podName)!;
    assert.equal(pod.spec.nodeName, undefined, 'the scheduler left it on no node');
    const limits = (pod.spec.containers as Array<{ name: string; resources: { limits: unknown } }>).find((c) => c.name === 'runner')!.resources.limits;
    assert.deepEqual(limits, { cpu: '4000m', memory: '8192Mi' }, 'made at its own size');

    // Under 30 seconds the scheduler may still place it: nothing is said yet.
    w.advance(10_000);
    assert.equal(await w.primary.reconcile(made.id), 'WAITING');
    const early = await views(w, ownerId);
    assert.equal(early.status.managementState, 'STARTING');
    assert.equal(early.display.kind, 'preparing');
    assert.equal(early.admin.waitingForCapacity, null);

    w.advance(20_000);
    assert.equal(await w.primary.reconcile(made.id), 'WAITING', 'unschedulable for 30 seconds: it waits for room');
    const waiting = await w.mappingOf(ownerId);
    assert.equal(waiting.managementState, 'STARTING', 'the mapping keeps its Pod and its state');
    assert.equal(waiting.podUid, made.podUid);
    assert.equal(waiting.startupDeadlineAt, null, 'no startup deadline runs while it waits for room');
    assert.ok(waiting.nextAttemptAt && waiting.nextAttemptAt > w.now(), 'looked at again later');
    assert.equal((waiting.lastError as { code: string }).code, 'INSTANCE_UNSCHEDULABLE');
    assert.equal((waiting.lastError as { detail: string }).detail, INSUFFICIENT, "the scheduler's words stay for the operator");

    const said = await views(w, ownerId);
    assert.equal(said.status.managementState, 'WAITING_CAPACITY', "the owner's status: waiting for capacity");
    assert.deepEqual(said.status.reason, { code: 'INSTANCE_UNSCHEDULABLE', message: UNSCHEDULABLE_NOTICE, retryable: true });
    assert.equal(said.display.kind, 'waitingCapacity', 'every client draws it as waiting for capacity');
    assert.equal(said.display.title, 'Waiting for capacity');
    assert.equal(said.display.detail, UNSCHEDULABLE_NOTICE);
    assert.equal(said.display.moving, true, 'it moves by itself');
    assert.equal(said.display.retry, false, 'nothing for the owner to retry');
    assert.deepEqual(said.admin.waitingForCapacity, { code: 'INSTANCE_UNSCHEDULABLE', message: UNSCHEDULABLE_NOTICE, retryable: true }, 'the administrator reads the same notice');
    assert.deepEqual({ cpuMillis: said.admin.size?.cpuMillis, memoryMiB: said.admin.size?.memoryMiB }, BIGGER);

    // Ten startup deadlines later: still waiting, never failed, the same Pod.
    const outcomes: ReconcileOutcome[] = [];
    for (let i = 0; i < 10; i += 1) {
      w.advance(w.profile.lifecycle.startupDeadlineSeconds * 1000 + 1_000);
      outcomes.push(await w.primary.reconcile(made.id));
    }
    assert.ok(outcomes.every((o) => o === 'WAITING'), outcomes.join(' → '));
    const still = await w.mappingOf(ownerId);
    assert.equal(still.managementState, 'STARTING');
    assert.equal(still.podUid, made.podUid, 'its Pod was never deleted');
    assert.equal(still.attempt, made.attempt, 'no attempt spent');
    assert.equal((await views(w, ownerId)).display.detail, UNSCHEDULABLE_NOTICE);

    // Room frees: the scheduler places it, and it comes up as any start does.
    w.cluster.place(podName);
    const up = await w.drive(ownerId, ['READY']);
    assert.equal(up.at(-1), 'READY', up.join(' → '));
    const ready = await w.mappingOf(ownerId);
    assert.equal(ready.podUid, made.podUid, 'the same Pod');
    assert.equal(ready.lastError, null);
    const after = await views(w, ownerId);
    assert.equal(after.status.managementState, 'READY');
    assert.equal(after.display.kind, 'available');
    assert.equal(after.admin.waitingForCapacity, null, 'the notice is gone for the administrator too');
  });

  await t.test('(2) a size larger than the whole budget waits at admission, said so; cleared, it starts', async () => {
    // Room for the profile's 2-core runner (1 core requested), not for a 4-core one (2 cores requested).
    const w = managedRunnerWorld(db, {
      capacity: { compute: { cpu: '1500m', memory: '2000Gi', ephemeralStorage: '2000Gi', pods: 1000, attachments: 1000 } },
    });
    const { ownerId } = await sizedOwner(w, 'too-large');
    const outcomes = await passUntil(w, ownerId, (m) => m.managementState === 'WAITING_CAPACITY');
    assert.equal(outcomes.at(-1), 'WAITING_CAPACITY', outcomes.join(' → '));
    const waiting = await w.mappingOf(ownerId);
    assert.equal(waiting.podUid, null, 'nothing was made');

    const said = await views(w, ownerId);
    assert.equal(said.status.managementState, 'WAITING_CAPACITY');
    assert.equal(said.status.reason?.message, TOO_LARGE_NOTICE);
    assert.equal(said.display.kind, 'waitingCapacity');
    assert.equal(said.display.title, 'Waiting for capacity');
    assert.equal(said.display.detail, TOO_LARGE_NOTICE);
    assert.equal(said.admin.waitingForCapacity?.message, TOO_LARGE_NOTICE, 'the administrator reads the same notice');

    await setSize(waiting, null);
    w.clock.ms = waiting.nextAttemptAt!.getTime() + 1;
    const up = await w.drive(ownerId, ['READY']);
    assert.equal(up.at(-1), 'READY', up.join(' → '));
    assert.equal((await views(w, ownerId)).admin.waitingForCapacity, null);
  });
});
