/**
 * Android and Windows sandboxes with no room (docs/sandbox-design.md §16.2, §16.11; owner decision 2026-12-22), over a
 * real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle, readiness, sweep and worker, a
 * fake Kubernetes namespace whose KVM Node has two slots, and a clock the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-queue-kvm-slots.pg.spec.ts
 *
 *   (1) an account that runs three Linux sandboxes is given a Windows and an Android one. The next of each finds quota
 *       room and no KVM slot: QUEUED with a position, no Pod made for it past STARTING's deadline, a Linux sandbox runs
 *       meanwhile, one is cancelled, and the other starts by itself when a slot frees;
 *   (2) the same with no quota room: a Linux sandbox of as many cores, whose Pod asks for less, is not held back;
 *   (3) Android and Windows wait for the shared slots in the order of asking, whichever came first;
 *   (4) a KVM canary that is due while no slot is free waits, with no Pod made and no failure;
 *   (5) what counts as a slot in use.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';

import { QUEUE_MINUTE as MINUTE, QUEUE_SECOND as SECOND, queueSpecDatabase, queueWorld, type QueueWorld } from '../test-support/sandbox-queue-world';
import type { Pod } from './kube-client';
import { sandboxRunPodName, sandboxUnpackPodName } from './managed-sandbox-pods';
import { kvmSlotFree } from './sandbox-queue';
import { SandboxWorker } from './sandbox-worker';

const URL = process.env.COORDINATOR_PG_URL;

test('the sandbox queue: Android and Windows sandboxes with no room wait in it', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const db: PrismaClient = await queueSpecDatabase(t, URL!);

  /** Two KVM slots, every canary passed. */
  const world = async () => {
    const w = await queueWorld(db, { kvm: true, kvmSlots: 2 });
    await Promise.all([w.readiness!.refreshAndroid(), w.readiness!.refreshWindows()]);
    return w;
  };
  const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });
  const stateOf = async (id: string) => (await row(id)).state;
  const ask = (w: QueueWorld, accountId: string, kind: 'ANDROID' | 'WINDOWS') =>
    w.lifecycle.create({ kind, accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null });
  /** The worker as it runs, a poll every 5 seconds, until `done` or for `forMs`; each unpack Pod ends at once. */
  const run = async (w: QueueWorld, forMs: number, done: () => Promise<boolean> = async () => false): Promise<boolean> => {
    const worker = new SandboxWorker(w.lifecycle, 5 * SECOND, { error: (message: string) => assert.fail(message) }, w.sweep, 0);
    for (let at = 0; ; at += 5 * SECOND) {
      await worker.drain();
      await new Promise((resolve) => setTimeout(resolve, 20));
      for (const { id } of await db.managedSandbox.findMany({ where: { deploymentId: w.deploymentId, state: 'UNPACKING' }, select: { id: true } })) {
        const unpack = w.cluster.object<Pod>('pods', sandboxUnpackPodName(id));
        if (unpack && unpack.status?.phase !== 'Succeeded') w.cluster.stopPod(sandboxUnpackPodName(id), 0);
      }
      if (await done()) return true;
      if (at >= forMs) return false;
      w.later(5 * SECOND);
    }
  };
  const until = async (w: QueueWorld, id: string, state: string, withinMs = MINUTE) => {
    assert.ok(await run(w, withinMs, async () => (await stateOf(id)) === state), `${id} did not become ${state}: ${JSON.stringify(await row(id), (_k, v) => (typeof v === 'bigint' ? String(v) : v))}`);
  };
  /** How often Kubernetes was asked for this sandbox's run Pod. */
  const podsAsked = (w: QueueWorld, id: string) => w.asked('pods').filter((name) => name === sandboxRunPodName(id)).length;
  const place = async (w: QueueWorld, id: string) => {
    const at = await row(id);
    return [at.state, at.queueCause, await w.lifecycle.queuePosition(at)];
  };

  await t.test('(1) no free KVM slot: QUEUED with a position and no Pod, past STARTING\'s deadline, until a slot frees', async () => {
    const w = await world();
    const a = await w.account();
    for (let i = 0; i < 3; i += 1) assert.equal((await w.made(a)).state, 'RUNNING');
    // The account holds three compute reservations: both kinds are admitted, and run.
    const machine = await ask(w, a, 'WINDOWS');
    const device = await ask(w, a, 'ANDROID');
    assert.deepEqual([machine.state, device.state], ['STARTING', 'STARTING']);
    await until(w, machine.id, 'RUNNING');
    await until(w, device.id, 'RUNNING');

    const windows = await ask(w, a, 'WINDOWS');
    await until(w, windows.id, 'QUEUED');
    w.later(SECOND);
    const android = await ask(w, a, 'ANDROID');
    assert.deepEqual(await place(w, windows.id), ['QUEUED', 'SCHEDULER', 1]);
    assert.deepEqual(await place(w, android.id), ['QUEUED', 'BEHIND', 2]);

    // Six minutes of polls and passes: past STARTING's 5 minutes, neither leaves the queue and no Pod is asked for.
    const left = await run(w, 6 * MINUTE, async () => (await stateOf(windows.id)) !== 'QUEUED' || (await stateOf(android.id)) !== 'QUEUED');
    assert.equal(left, false, 'both stay QUEUED');
    assert.deepEqual([podsAsked(w, windows.id), podsAsked(w, android.id)], [0, 0], 'no Pending Pod holds quota');
    assert.equal((await row(windows.id)).stateDeadlineAt, null);

    // Linux needs no slot.
    const linux = await w.ask(a, { cpuMillis: 4000 });
    assert.equal(linux.state, 'RESOLVING');
    await until(w, linux.id, 'RUNNING');
    assert.equal(await stateOf(windows.id), 'QUEUED');

    // Cancelled while queued: nothing is kept.
    await w.lifecycle.stop(a, windows.id, 'AGENT');
    await until(w, windows.id, 'PURGED');
    assert.deepEqual([(await row(windows.id)).stopReason, (await row(windows.id)).reservedPods, podsAsked(w, windows.id)], ['AGENT', 0, 0]);
    assert.equal((await place(w, android.id))[2], 1);

    await w.lifecycle.stop(a, machine.id, 'AGENT');
    await until(w, android.id, 'RUNNING');
    assert.equal(podsAsked(w, android.id), 1, 'asked for once, when it could be placed');
  });

  await t.test('(2) no quota room: queued with a position, a Linux sandbox that fits runs, one is cancelled, the other starts', async () => {
    for (const kind of ['WINDOWS', 'ANDROID'] as const) {
      const w = await world();
      const a = await w.account();
      // A KVM Pod asks for 2 CPU and a 2-core Linux one for 1: 1.2 CPU is left beside the first machine.
      w.quota({ 'requests.cpu': '3200m' });
      const holder = await ask(w, a, 'WINDOWS');
      await until(w, holder.id, 'RUNNING');
      const first = await ask(w, a, kind);
      await until(w, first.id, 'QUEUED');
      w.later(SECOND);
      const second = await ask(w, a, kind);
      assert.deepEqual([await place(w, first.id), await place(w, second.id)], [['QUEUED', 'QUOTA', 1], ['QUEUED', 'BEHIND', 2]]);

      const linux = await w.ask(a, { cpuMillis: 2000 });
      assert.equal(linux.state, 'RESOLVING', `a waiting ${kind} sandbox does not hold it back`);
      await until(w, linux.id, 'RUNNING');
      assert.equal(await stateOf(first.id), 'QUEUED');

      await w.lifecycle.stop(a, first.id, 'OWNER');
      await until(w, first.id, 'PURGED');
      assert.equal((await row(first.id)).hasRun, false);
      await w.lifecycle.stop(a, holder.id, 'AGENT');
      await until(w, second.id, 'RUNNING');
    }
  });

  await t.test('(3) the two kinds wait for the slots they share in the order of asking', async () => {
    for (const [earlier, later] of [['ANDROID', 'WINDOWS'], ['WINDOWS', 'ANDROID']] as const) {
      const w = await world();
      const [a, b] = [await w.account(), await w.account()];
      const holders = [await ask(w, a, 'WINDOWS'), await ask(w, a, 'ANDROID')];
      for (const holder of holders) await until(w, holder.id, 'RUNNING');
      const first = await ask(w, b, earlier);
      await until(w, first.id, 'QUEUED');
      w.later(SECOND);
      const second = await ask(w, a, later);
      assert.deepEqual([second.state, second.queueCause], ['QUEUED', 'BEHIND'], `${later} waits behind ${earlier}`);

      await w.lifecycle.stop(a, holders[0].id, 'AGENT');
      await until(w, first.id, 'RUNNING');
      assert.equal(await stateOf(second.id), 'QUEUED');
      // It waits for a slot now, and one asked for later, of either kind, does not take it first.
      assert.deepEqual(await place(w, second.id), ['QUEUED', 'SCHEDULER', 1]);
      w.later(SECOND);
      const third = await ask(w, b, earlier);
      assert.deepEqual([third.state, third.queueCause], ['QUEUED', 'BEHIND']);
      await w.lifecycle.stop(a, holders[1].id, 'AGENT');
      await until(w, second.id, 'RUNNING');
      assert.equal(await stateOf(third.id), 'QUEUED');
    }
  });

  await t.test('(4) a KVM canary due while no slot is free waits, makes no Pod and refuses nothing', async () => {
    const w = await world();
    const a = await w.account();
    const holders = [await ask(w, a, 'WINDOWS'), await ask(w, a, 'ANDROID')];
    for (const holder of holders) await until(w, holder.id, 'RUNNING');
    const from = w.cluster.calls.length;
    w.later(10 * MINUTE);
    await run(w, MINUTE);
    assert.deepEqual(w.asked('pods', from).filter((name) => /^sandbox-(android|windows)-canary-/.test(name ?? '')), []);
    assert.deepEqual([await w.readiness!.windowsRefusal('win11-dev'), await w.readiness!.androidRefusal('api36-phone')], [null, null]);
    const queued = await ask(w, a, 'WINDOWS');
    assert.equal(queued.state, 'QUEUED');
    await w.lifecycle.stop(a, holders[0].id, 'AGENT');
    await until(w, queued.id, 'RUNNING', 2 * MINUTE);
    assert.ok(w.asked('pods', from).some((name) => name?.startsWith('sandbox-windows-canary-')), 'its canary ran first');
  });

  await t.test('(5) a slot in use: a Pod that asks for one on the Node and has not ended, but not the sandbox\'s own', async () => {
    const w = await world();
    const a = await w.account();
    const config = w.sandbox.windows!;
    assert.ok(config.enabled);
    const free = (own = '') => kvmSlotFree(w.kube, config, own);
    const holders = [await ask(w, a, 'WINDOWS'), await ask(w, a, 'ANDROID')];
    assert.equal(await free(), true, 'no Pod yet');
    for (const holder of holders) await until(w, holder.id, 'RUNNING');
    await w.made(a);
    assert.equal(await free(), false);
    assert.equal(await free(sandboxRunPodName(holders[0].id)), true, 'another apiserver may have just made it');
    assert.equal(await kvmSlotFree({ ...w.kube, getNode: async () => null }, config, ''), true, 'the scheduler answers when the Node cannot be read');
    w.cluster.stopPod(sandboxRunPodName(holders[1].id), 0);
    assert.equal(await free(), true, 'an ended Pod holds none');
  });
});
