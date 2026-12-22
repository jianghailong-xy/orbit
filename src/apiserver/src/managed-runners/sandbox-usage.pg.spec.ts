/**
 * Core-hours and a sandbox's history (docs/sandbox-design.md §9, §10), over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty and the real lifecycle on a fake sandbox namespace whose clock the spec
 * moves (test-support/sandbox-world.ts), read through the routes' own rule set (SandboxControl):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-usage.pg.spec.ts
 *
 *   (1) core-hours are cores requested times hours running, from each run's recorded interval: a stop and a wake at
 *       another size are two runs, the time stopped counts for nothing, and a sandbox that never ran has none;
 *   (2) a run across a month's end is split there (UTC), a run still going counts up to now, a delete while it runs
 *       ends it, and the months are the current one first with the account's total and each sandbox's share; this
 *       month's days are split at UTC midnight the same way;
 *   (3) a run that ends by itself (its Pod killed at its memory limit) ends at that moment, as Kubernetes recorded it,
 *       not when the apiserver saw it; one whose node stops reporting is LOST after Kubernetes' own five minutes, and
 *       billed only to when its node was marked unreachable, not on to its stop time;
 *   (4) the figure is recorded, not sampled: another apiserver of the deployment, started later, answers the same;
 *   (5) the history is every line in order (created, each stop with its reason, each wake, the delete with its date)
 *       and the list keeps a deleted sandbox;
 *   (6) another account reads none of it: its own list and usage are its own, and the history of a sandbox that is
 *       not its own is 404, as one that does not exist is.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { sandboxWorld, type SandboxWorld } from '../test-support/sandbox-world';
import type { Pod } from './kube-client';
import { sandboxRunPodName } from './managed-sandbox-pods';
import { SandboxControl, type SandboxCaller } from './sandbox-control';
import type { SandboxRuntime } from './sandbox-worker';

const URL = process.env.COORDINATOR_PG_URL;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test('sandbox core-hours and history, from recorded runs', { skip: !URL, concurrency: 1, timeout: 900_000 }, async (t) => {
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

  const controlOf = (w: SandboxWorld) =>
    new SandboxControl(db as unknown as PrismaService, { enabled: true, lifecycle: w.lifecycle, readiness: w.readiness, sweep: w.sweep } as unknown as SandboxRuntime);
  const owner = (accountId: string): SandboxCaller => ({ accountId, runnerId: null });
  const at = (w: SandboxWorld, iso: string) => {
    w.clock.now = new Date(iso);
  };
  /** The deployment ready at the world's present moment: the canary is fresh, so a create or a wake is admitted. */
  const ready = async (w: SandboxWorld) => {
    await w.sweepNow();
    assert.equal(await w.readiness?.refusal(), null, 'ready');
  };
  const runsOf = async (id: string) =>
    (await db.managedSandboxRun.findMany({ where: { sandboxId: id }, orderBy: { startedAt: 'asc' } }))
      .map((run) => [run.cpu, run.startedAt.toISOString(), run.endedAt?.toISOString() ?? null]);

  await t.test('(1) and (2) cores times hours from each run: a stop and wake cycle, a month boundary, a run still going', async () => {
    const w = await sandboxWorld(db);
    const control = controlOf(w);
    const accountId = await w.account();
    const me = owner(accountId);

    // One core from 10:00 to 11:30, stopped for two hours, then two cores from 13:30 to 14:15.
    at(w, '2026-12-02T10:00:00.000Z');
    await ready(w);
    const cycled = await w.running(accountId, null);
    assert.equal(cycled.cpu, 1000, 'the default size is one core');
    const neverRan = await w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });
    at(w, '2026-12-02T11:30:00.000Z');
    await w.lifecycle.stop(accountId, cycled.id, 'OWNER');
    await w.lifecycle.stop(accountId, neverRan.id, 'OWNER');
    await w.drive(cycled.id, 'STOPPED');
    await w.drive(neverRan.id, 'CANCELLED');
    assert.deepEqual(await control.usage(me, w.clock.now), {
      asOf: '2026-12-02T11:30:00.000Z',
      months: [{
        month: '2026-12',
        coreHours: 1.5,
        sandboxes: [{ sandboxId: cycled.id, coreHours: 1.5 }],
        days: [{ day: '2026-12-02', coreHours: 1.5, sandboxes: 1 }],
      }],
      sandboxes: [{ sandboxId: cycled.id, coreHours: 1.5 }],
      days: [{ day: '2026-12-02', coreHours: 1.5, sandboxes: 1 }],
    });

    at(w, '2026-12-02T13:30:00.000Z');
    await ready(w);
    assert.equal((await control.usage(me, w.clock.now)).months[0].coreHours, 1.5, 'the two hours stopped count for nothing');
    await w.lifecycle.wake({ accountId, sandboxId: cycled.id, runsForSessionId: null, cpuMillis: 2000 });
    await w.drive(cycled.id, 'RUNNING');
    at(w, '2026-12-02T14:15:00.000Z');
    await w.lifecycle.stop(accountId, cycled.id, 'OWNER');
    await w.drive(cycled.id, 'STOPPED');
    assert.deepEqual(await runsOf(cycled.id), [
      [1000, '2026-12-02T10:00:00.000Z', '2026-12-02T11:30:00.000Z'],
      [2000, '2026-12-02T13:30:00.000Z', '2026-12-02T14:15:00.000Z'],
    ], 'each run at the size it was started with');
    assert.deepEqual(await runsOf(neverRan.id), [], 'one that never ran has no run');
    assert.deepEqual((await control.usage(me, w.clock.now)).sandboxes, [{ sandboxId: cycled.id, coreHours: 3 }], '1 × 1.5 h + 2 × 0.75 h');

    // Half a core from 22:00 on the last day of December into January.
    at(w, '2026-12-31T22:00:00.000Z');
    await ready(w);
    const crossing = await w.running(accountId, null, { cpuMillis: 500, ttlMinutes: 480 });
    at(w, '2027-01-01T03:00:00.000Z');
    assert.deepEqual(await control.usage(me, w.clock.now), {
      asOf: '2027-01-01T03:00:00.000Z',
      months: [
        {
          month: '2027-01',
          coreHours: 1.5,
          sandboxes: [{ sandboxId: crossing.id, coreHours: 1.5 }],
          days: [{ day: '2027-01-01', coreHours: 1.5, sandboxes: 1 }],
        },
        {
          month: '2026-12',
          coreHours: 4,
          sandboxes: [{ sandboxId: cycled.id, coreHours: 3 }, { sandboxId: crossing.id, coreHours: 1 }],
          days: [
            { day: '2026-12-02', coreHours: 3, sandboxes: 1 },
            { day: '2026-12-31', coreHours: 1, sandboxes: 1 },
          ],
        },
      ],
      sandboxes: [{ sandboxId: cycled.id, coreHours: 3 }, { sandboxId: crossing.id, coreHours: 2.5 }],
      days: [{ day: '2027-01-01', coreHours: 1.5, sandboxes: 1 }],
    }, 'the run still going counts up to now, split at the month');

    // Deleted while it runs: the run ends there, and the figure stops growing.
    at(w, '2027-01-01T04:30:00.000Z');
    await control.delete(me, crossing.id);
    assert.deepEqual(await runsOf(crossing.id), [[500, '2026-12-31T22:00:00.000Z', '2027-01-01T04:30:00.000Z']]);
    at(w, '2027-01-01T09:00:00.000Z');
    const after = await control.usage(me, w.clock.now);
    assert.deepEqual(after.months.map((month) => [month.month, month.coreHours]), [['2027-01', 2.25], ['2026-12', 4]]);
    assert.deepEqual(after.sandboxes, [{ sandboxId: crossing.id, coreHours: 3.25 }, { sandboxId: cycled.id, coreHours: 3 }], 'the largest first');

    // A month with no usage is still the current month, at zero.
    at(w, '2027-02-10T00:00:00.000Z');
    assert.deepEqual((await control.usage(me, w.clock.now)).months.map((month) => [month.month, month.coreHours]), [['2027-02', 0], ['2027-01', 2.25], ['2026-12', 4]]);
  });

  await t.test('(3) a run that ends by itself ends when its Pod ended, not when that is seen', async () => {
    const w = await sandboxWorld(db);
    const accountId = await w.account();
    at(w, '2026-12-05T08:00:00.000Z');
    await ready(w);
    const sandbox = await w.running(accountId, null);
    w.cluster.stopPod(sandboxRunPodName(sandbox.id), 137, 'OOMKilled', new Date('2026-12-05T08:20:00.000Z'));
    // The apiserver sees it 40 minutes later (it was down): those 40 minutes are not billed.
    at(w, '2026-12-05T09:00:00.000Z');
    const stopped = await w.drive(sandbox.id, 'STOPPED');
    assert.equal(stopped.stopReason, 'OUT_OF_MEMORY');
    assert.deepEqual(await runsOf(sandbox.id), [[1000, '2026-12-05T08:00:00.000Z', '2026-12-05T08:20:00.000Z']]);
    at(w, '2026-12-05T12:00:00.000Z');
    assert.deepEqual((await controlOf(w).usage(owner(accountId), w.clock.now)).sandboxes, [{ sandboxId: sandbox.id, coreHours: 0.333 }]);
  });

  await t.test('(3) a run whose node stops reporting is LOST after five minutes, billed to when it was marked unreachable', async () => {
    const w = await sandboxWorld(db);
    const accountId = await w.account();
    at(w, '2026-12-06T08:00:00.000Z');
    await ready(w);
    const sandbox = await w.running(accountId, null);
    // The node controller marks the Pod not ready and leaves ContainersReady as the kubelet last said it.
    w.cluster.mutate<Pod>('pods', sandboxRunPodName(sandbox.id), (pod) => {
      pod.status = { ...pod.status, conditions: [{ type: 'ContainersReady', status: 'True' }, { type: 'Ready', status: 'False', lastTransitionTime: '2026-12-06T08:10:00.000Z' }] };
    });
    at(w, '2026-12-06T08:14:59.000Z');
    await w.lifecycle.advance(sandbox.id);
    assert.equal((await w.row(sandbox.id)).state, 'RUNNING', 'not yet: Kubernetes waits five minutes too');
    at(w, '2026-12-06T08:15:00.000Z');
    const stopped = await w.drive(sandbox.id, 'STOPPED');
    assert.equal(stopped.stopReason, 'LOST');
    assert.deepEqual(await runsOf(sandbox.id), [[1000, '2026-12-06T08:00:00.000Z', '2026-12-06T08:10:00.000Z']]);
  });

  await t.test('(4) recorded, not sampled: an apiserver started later answers the same', async () => {
    const w = await sandboxWorld(db);
    const accountId = await w.account();
    at(w, '2026-12-07T00:00:00.000Z');
    await ready(w);
    const sandbox = await w.running(accountId, null, { cpuMillis: 2000, ttlMinutes: 480 });
    at(w, '2026-12-07T06:00:00.000Z');
    const first = await controlOf(w).usage(owner(accountId), w.clock.now);
    assert.deepEqual(first.sandboxes, [{ sandboxId: sandbox.id, coreHours: 12 }]);
    // Nothing of the six hours was held in the first apiserver's memory: a second one reads the same rows.
    const second = await sandboxWorld(db, { sameDeploymentAs: w });
    assert.deepEqual(await controlOf(second).usage(owner(accountId), w.clock.now), first);
  });

  await t.test('(5) and (6) the history is every line in order, the list keeps a deleted sandbox, and another account gets 404', async () => {
    const w = await sandboxWorld(db);
    const control = controlOf(w);
    const accountId = await w.account();
    const stranger = await w.account();
    const sessionId = await w.session(accountId);
    await db.session.update({ where: { id: sessionId }, data: { title: 'Fix the canary' } });
    const me = owner(accountId);

    at(w, '2026-12-10T09:00:00.000Z');
    await ready(w);
    const sandbox = await w.running(accountId, sessionId, { purpose: 'Run the apiserver pg specs' });
    const theirs = await w.running(stranger, null);
    at(w, '2026-12-10T09:30:00.000Z');
    await control.stop(me, sandbox.id);
    await w.drive(sandbox.id, 'STOPPED');
    at(w, '2026-12-10T10:00:00.000Z');
    await ready(w);
    await control.wake(me, sandbox.id, {});
    await w.drive(sandbox.id, 'RUNNING');
    at(w, '2026-12-10T10:15:00.000Z');
    await w.lifecycle.stop(accountId, sandbox.id, 'IDLE');
    await w.drive(sandbox.id, 'STOPPED');
    at(w, '2026-12-11T08:00:00.000Z');
    await control.delete(me, sandbox.id);

    const lines = await control.history(me, sandbox.id);
    assert.deepEqual(lines.map((line) => [line.kind, line.at, line.stopReason, line.purgeReason, line.sessionTitle]), [
      ['CREATED', '2026-12-10T09:00:00.000Z', null, null, 'Fix the canary'],
      ['STOPPED', '2026-12-10T09:30:00.000Z', 'OWNER', null, null],
      ['WOKEN', '2026-12-10T10:00:00.000Z', null, null, null],
      ['STOPPED', '2026-12-10T10:15:00.000Z', 'IDLE', null, null],
      ['PURGED', '2026-12-11T08:00:00.000Z', null, 'OWNER', null],
    ]);

    const [listed] = await control.accountList(me, me.accountId);
    assert.deepEqual(
      [listed.id, listed.purpose, listed.state, listed.purgeReason, listed.purgedAt, listed.runsForSessionTitle],
      [sandbox.id, 'Run the apiserver pg specs', 'PURGED', 'OWNER', '2026-12-11T08:00:00.000Z', null],
      'a deleted sandbox stays in the list, with when and why its storage went',
    );
    assert.deepEqual((await control.list(me, me.accountId)).map((row) => row.id), [], 'the session panel still leaves it out');

    // Another account: its own list and usage only, and 404 for a sandbox that is not its own.
    const them = owner(stranger);
    assert.deepEqual((await control.accountList(them, them.accountId)).map((row) => row.id), [theirs.id]);
    assert.deepEqual((await control.usage(them, w.clock.now)).sandboxes.map((row) => row.sandboxId), [theirs.id]);
    assert.equal((await control.usage(me, w.clock.now)).sandboxes.some((row) => row.sandboxId === theirs.id), false);
    // One read at a time: three started at once leave the later refusals unhandled while the first is awaited.
    for (const work of [() => control.history(them, sandbox.id), () => control.history(me, theirs.id), () => control.history(me, randomUUID())]) {
      await assert.rejects(work, (error: { getStatus?: () => number; message?: string }) => error.getStatus?.() === 404 && error.message === 'sandbox not found');
    }
    assert.equal((await control.history(them, theirs.id))[0].kind, 'CREATED', 'its own it reads');
  });
});
