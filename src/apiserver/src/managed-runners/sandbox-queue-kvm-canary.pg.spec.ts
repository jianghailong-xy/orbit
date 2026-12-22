/**
 * The Android and Windows canaries and the no-room queue (docs/sandbox-design.md §16.6), over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle, readiness, sweep and worker, a fake Kubernetes
 * namespace whose ResourceQuota refuses by size, KVM canaries that hold their Pods for 90 seconds, and a clock the
 * test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-queue-kvm-canary.pg.spec.ts
 *
 *   (1) production's order of 2026-12-15: a Windows sandbox stops with a Linux one queued and every canary due. The
 *       Linux canary goes first, then the queued Linux sandbox, and the KVM canaries only wait: no failure, no refusal.
 *       They pass, one at a time, once there is room;
 *   (2) a queued Windows sandbox waits for its own profile's canary, which goes first, and for no Android one;
 *   (3) a new apiserver with a queued Linux sandbox: its first KVM canaries give way, which queues their profiles' own
 *       creates and refuses none, and its Linux canary still goes before the queued Linux sandbox;
 *   (4) a queued sandbox that does not fit is tried first, and then the KVM canaries have the room it cannot use;
 *   (5) Linux sandboxes held by a real Linux refusal hold back no KVM canary;
 *   (6) a Windows sandbox queued before a Linux one, and refused by the quota, waits for its canary and holds the Linux
 *       one back at no step: the Linux one runs, then the canary, then the Windows one.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';

import { QUEUE_MINUTE as MINUTE, QUEUE_SECOND as SECOND, queueSpecDatabase, queueWorld, type QueueWorld } from '../test-support/sandbox-queue-world';
import { sandboxWorld, type SandboxWorld } from '../test-support/sandbox-world';
import type { Pod } from './kube-client';
import { sandboxRunPodName, sandboxUnpackPodName } from './managed-sandbox-pods';
import { SandboxWorker } from './sandbox-worker';

const URL = process.env.COORDINATOR_PG_URL;
/** How long a KVM canary held its Pod on 2026-12-15: 83 to 125 seconds. */
const KVM_CANARY_MS = 90 * SECOND;

test('the sandbox queue: an Android or Windows canary goes first only ahead of its own profile', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const db: PrismaClient = await queueSpecDatabase(t, URL!);

  const isKvmCanary = (name: string) => /^sandbox-(android|windows)-canary-/.test(name);
  /** The Pods asked of Kubernetes since `from` calls, in order, refused or not: which canary, or the sandbox Pod's name. */
  const askedSince = (w: QueueWorld, from: number) => w.asked('pods', from)
    .map((name = '') => (name.startsWith('sandbox-canary-') ? 'linux canary' : isKvmCanary(name) ? `${name.split('-')[1]} canary` : name));
  /** The canary Pods that were made, which is not every one asked for. */
  const kvmCanariesMade = (w: QueueWorld) => w.canary.pods.filter(isKvmCanary).map((name) => name.split('-')[1]);
  const failureLogs = (w: SandboxWorld) => w.logs.filter((line) => line.level !== 'log' && /UNPROVEN|canary/i.test(line.message)).map((line) => line.message);
  const refusals = async (w: SandboxWorld) => [
    await w.readiness!.refusal(), await w.readiness!.androidRefusal('api36-phone'), await w.readiness!.androidRefusal('api36-tablet'), await w.readiness!.windowsRefusal('win11-dev'),
  ];
  const stateOf = async (id: string) => (await db.managedSandbox.findUniqueOrThrow({ where: { id } })).state;
  const windows = (w: SandboxWorld, accountId: string) =>
    w.lifecycle.create({ kind: 'WINDOWS', accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null });

  const worlds: QueueWorld[] = [];
  // A canary still holding its Pod when its case ends is polled until it ends: end it, or the process waits for it.
  t.after(async () => {
    for (const w of worlds) {
      w.canary.kvmHolds = false;
      for (const name of w.canary.pods) if (w.cluster.object('pods', name)) w.endCanary(name);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  });

  /** A world whose Linux, Android and Windows canaries have all passed, and whose later KVM canaries hold their Pods. */
  const provenWorld = async () => {
    const w = await queueWorld(db, { kvm: true });
    // Reproduce the 2026-12-15 pool: a 2-core Linux sandbox requests 1.5 CPU. The shared fixture defaults to 1 CPU.
    w.sandbox.sizes = { ...w.sandbox.sizes, cpuRequestFactor: 0.75 };
    await Promise.all([w.readiness!.refreshAndroid(), w.readiness!.refreshWindows()]);
    assert.deepEqual(await refusals(w), [null, null, null, null], 'every profile is proven');
    w.canary.kvmHolds = true;
    worlds.push(w);
    return w;
  };

  /**
   * The worker of `of` as it runs: a poll every 5 seconds, each with the sweep first, as the poll that met the room freed on
   * 2026-12-15 had it. Unpack Pods end at once, and a KVM canary passes 90 seconds after its Pod was made. Returns the
   * time it took until `done`, and fails after `limitMs`.
   */
  const runUntil = async (w: QueueWorld, of: SandboxWorld, done: () => Promise<boolean> | boolean, limitMs: number): Promise<number> => {
    const worker = new SandboxWorker(of.lifecycle, 5 * SECOND, { error: (message: string) => assert.fail(message) }, of.sweep, 0);
    const began = w.clock.now.getTime();
    const since = new Map<string, number>();
    for (;;) {
      await worker.drain();
      // What the poll started and does not wait for: the canaries' reads of the database and their Pods.
      await new Promise((resolve) => setTimeout(resolve, 50));
      const now = w.clock.now.getTime();
      const live = w.canary.pods.filter((name) => isKvmCanary(name) && w.cluster.object<Pod>('pods', name));
      assert.ok(live.length <= 1, 'KVM canaries run one at a time');
      for (const name of live) {
        if (!since.has(name)) since.set(name, now);
        else if (now - since.get(name)! >= KVM_CANARY_MS) w.endCanary(name);
      }
      for (const row of await db.managedSandbox.findMany({ where: { deploymentId: w.deploymentId, state: 'UNPACKING' }, select: { id: true } })) {
        const unpack = w.cluster.object<Pod>('pods', sandboxUnpackPodName(row.id));
        if (unpack && unpack.status?.phase !== 'Succeeded') w.cluster.stopPod(sandboxUnpackPodName(row.id), 0);
      }
      if (await done()) return now - began;
      if (now - began >= limitMs) {
        const rows = await db.managedSandbox.findMany({ where: { deploymentId: w.deploymentId }, select: { id: true, kind: true, state: true, queuedFrom: true, queueCause: true, failure: true } });
        assert.fail(`not done after ${limitMs / 1000} s: ${JSON.stringify({ asked: askedSince(w, 0).slice(-12), rows, logs: of.logs.slice(-12) }, null, 1)}`);
      }
      w.later(5 * SECOND);
    }
  };

  await t.test('(1) freed room goes to the queued Linux sandbox, not to the due Windows and Android canaries', async () => {
    const w = await provenWorld();
    const [x, y, a] = [await w.account(), await w.account(), await w.account()];
    // The pool of 2026-12-15. A Windows sandbox asks for 2 CPU, as its canary does, and a 2-core Linux one for 1.5.
    w.quota({ 'requests.cpu': '4', 'requests.memory': '32Gi' });
    const machine = await windows(w, x);
    await runUntil(w, w, async () => (await stateOf(machine.id)) === 'RUNNING', MINUTE);
    const holder = await w.made(y, { cpuMillis: 2000 });
    const queued = await w.made(a, { cpuMillis: 2000 });
    assert.deepEqual([holder.state, queued.state], ['RUNNING', 'QUEUED']);

    // Ten minutes on every canary is due, and the Windows sandbox stops.
    w.later(10 * MINUTE);
    const made = kvmCanariesMade(w).length;
    const from = w.cluster.calls.length;
    await w.lifecycle.stop(x, machine.id, 'AGENT');
    const took = await runUntil(w, w, async () => (await stateOf(queued.id)) === 'RUNNING', 10 * MINUTE);
    // Each once, in order: a Pod refused while the stopped one is still going is asked for again.
    const asked = [...new Set(askedSince(w, from))];
    assert.deepEqual(
      asked.slice(0, asked.indexOf(sandboxRunPodName(queued.id)) + 1),
      ['linux canary', sandboxUnpackPodName(queued.id), sandboxRunPodName(queued.id)],
      'the Linux canary proves the network, then the queued Linux sandbox is given the room: no Windows or Android canary is asked for before it runs',
    );
    assert.ok(took <= 30 * SECOND, `it runs within seconds of the room: ${took / 1000} s`);

    // 1 CPU is left: the KVM canaries ask for 2 and wait. That is no failure, and no profile is refused for it.
    let polls = 0;
    await runUntil(w, w, () => (polls += 1) > 24, 3 * MINUTE);
    assert.equal(kvmCanariesMade(w).length, made, 'none was given a Pod');
    assert.deepEqual(failureLogs(w), []);
    assert.deepEqual(await refusals(w), [null, null, null, null], 'what was proven stands');

    // Room for one of them at a time: each runs and passes.
    await w.lifecycle.stop(y, holder.id, 'AGENT');
    await runUntil(w, w, () => kvmCanariesMade(w).length >= made + 3 && !w.canary.pods.some((name) => w.cluster.object('pods', name)), 10 * MINUTE);
    assert.deepEqual(kvmCanariesMade(w).slice(made).sort(), ['android', 'android', 'windows']);
    assert.deepEqual([failureLogs(w), await refusals(w)], [[], [null, null, null, null]]);
  });

  await t.test('(2) a queued Windows sandbox waits for the Windows canary, which goes first, and for no Android one', async () => {
    const w = await provenWorld();
    const [x, a] = [await w.account(), await w.account()];
    // Room for one KVM Pod, and a Linux canary beside it.
    w.quota({ 'requests.cpu': '2200m' });
    const holder = await w.made(x, { cpuMillis: 2000 });
    const queued = await windows(w, a);
    await runUntil(w, w, async () => (await stateOf(queued.id)) === 'QUEUED', MINUTE);

    w.later(10 * MINUTE);
    const made = kvmCanariesMade(w).length;
    const from = w.cluster.calls.length;
    await w.lifecycle.stop(x, holder.id, 'AGENT');
    await runUntil(w, w, async () => (await stateOf(queued.id)) === 'RUNNING', 10 * MINUTE);
    assert.deepEqual(kvmCanariesMade(w).slice(made), ['windows'], 'its own profile\'s canary ran before it, and no other');
    const asked = askedSince(w, from);
    assert.ok(asked.lastIndexOf('windows canary') < asked.indexOf(sandboxRunPodName(queued.id)), 'no queued sandbox starts on a profile whose canary is due');
    assert.deepEqual([failureLogs(w), await refusals(w)], [[], [null, null, null, null]]);
  });

  await t.test('(3) a new apiserver: its first KVM canaries give way to the queued Linux sandbox and queue only their own creates', async () => {
    const w = await provenWorld();
    const [x, a, b] = [await w.account(), await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '2200m' });
    const holder = await w.made(x, { cpuMillis: 2000 });
    const queued = await w.made(a, { cpuMillis: 2000 });
    assert.equal(queued.state, 'QUEUED');
    w.later(SECOND);
    const fresh = await sandboxWorld(db, { sameDeploymentAs: w, kvm: true });
    const made = kvmCanariesMade(w).length;

    await w.stopped(x, holder.id);
    let from = w.cluster.calls.length;
    await fresh.sweepNow();
    // Ends at once when they give way; one given its Pod would hold it.
    const gaveWay = Promise.all([fresh.readiness!.refreshAndroid(), fresh.readiness!.refreshWindows()]);
    await Promise.race([gaveWay, new Promise((resolve) => setTimeout(resolve, 5 * SECOND))]);
    assert.deepEqual(askedSince(w, from), ['linux canary'], 'room is free, and it is kept for the queued Linux sandbox');
    assert.deepEqual(
      [fresh.readiness!.androidWaitingForRoom('api36-phone'), fresh.readiness!.androidWaitingForRoom('api36-tablet'), fresh.readiness!.windowsWaitingForRoom('win11-dev'), fresh.readiness!.waitingForRoom()],
      [true, true, true, false], 'each KVM canary waits for room, and the Linux one does not',
    );
    assert.deepEqual(await refusals(fresh), [null, null, null, null], 'a canary that has not run refuses nothing for want of room');
    const machine = await windows(fresh, b);
    assert.deepEqual([machine.state, machine.queueCause], ['QUEUED', 'BEHIND'], 'a Windows create is queued, not refused');

    from = w.cluster.calls.length;
    await runUntil(w, fresh, async () => (await stateOf(queued.id)) === 'RUNNING', MINUTE);
    assert.deepEqual(askedSince(w, from).slice(0, 2), [sandboxUnpackPodName(queued.id), sandboxRunPodName(queued.id)]);
    assert.equal(kvmCanariesMade(w).length, made);
    assert.equal(await stateOf(machine.id), 'QUEUED', 'and it waits on: its profile is not proven here');

    await w.lifecycle.stop(a, queued.id, 'AGENT');
    await runUntil(w, fresh, async () => (await stateOf(machine.id)) === 'RUNNING', 10 * MINUTE);
    assert.deepEqual(kvmCanariesMade(w).slice(made), ['windows'], 'with room its canary ran first, then it');
    assert.deepEqual(failureLogs(fresh), []);
  });

  await t.test('(4) a queued sandbox that does not fit is tried first, and the canaries have the room it cannot use', async () => {
    const w = await provenWorld();
    const [x, a] = [await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '4' });
    const holder = await w.made(x, { cpuMillis: 2000 });
    const large = await w.made(a, { cpuMillis: 4000 });
    assert.deepEqual([holder.state, large.state], ['RUNNING', 'QUEUED'], '3 CPU do not fit beside 1.5');
    w.later(10 * MINUTE);
    const made = kvmCanariesMade(w).length;
    const from = w.cluster.calls.length;
    await runUntil(w, w, () => kvmCanariesMade(w).length >= made + 3, 10 * MINUTE);
    const asked = askedSince(w, from);
    assert.deepEqual(asked.slice(0, 2), ['linux canary', sandboxUnpackPodName(large.id)], 'the pass tries it before a KVM canary is asked for');
    assert.deepEqual(kvmCanariesMade(w).slice(made).sort(), ['android', 'android', 'windows'], 'it holds none of them back for good');
  });

  await t.test('(5) Linux sandboxes held by a real Linux refusal hold back no KVM canary', async () => {
    const w = await provenWorld();
    const [x, a] = [await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '2200m' });
    const holder = await w.made(x, { cpuMillis: 2000 });
    const queued = await w.made(a, { cpuMillis: 2000 });
    assert.equal(queued.state, 'QUEUED');
    w.later(10 * MINUTE);
    w.cluster.runtimeClasses.delete('gvisor');
    await w.stopped(x, holder.id);
    const made = kvmCanariesMade(w).length;
    await runUntil(w, w, () => kvmCanariesMade(w).length >= made + 3, 10 * MINUTE);
    assert.equal(await stateOf(queued.id), 'QUEUED');
    assert.equal((await w.readiness!.refusal())?.code, 'SANDBOX_RUNTIME_MISSING');
  });

  await t.test('(6) a Windows sandbox queued first, whose canary is due, holds back no Linux one that fits', async () => {
    const w = await provenWorld();
    const [x, a, b] = [await w.account(), await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '2200m' });
    const holder = await w.made(x, { cpuMillis: 2000 });
    const machine = await windows(w, a);
    await runUntil(w, w, async () => (await stateOf(machine.id)) === 'QUEUED', MINUTE);
    assert.equal((await db.managedSandbox.findUniqueOrThrow({ where: { id: machine.id } })).queueCause, 'QUOTA');
    w.later(SECOND);
    const queued = await w.made(b, { cpuMillis: 2000 });
    assert.deepEqual([queued.state, queued.queueCause], ['QUEUED', 'QUOTA'], 'the Windows one ahead does not hold it back: it asks, and the quota refuses it too');

    w.later(10 * MINUTE);
    const made = kvmCanariesMade(w).length;
    await w.lifecycle.stop(x, holder.id, 'AGENT');
    await runUntil(w, w, async () => (await stateOf(queued.id)) === 'RUNNING', 2 * MINUTE);
    assert.equal(kvmCanariesMade(w).length, made, 'no KVM canary had the room at any step of the Linux one');
    assert.equal(await stateOf(machine.id), 'QUEUED');

    await w.lifecycle.stop(b, queued.id, 'AGENT');
    await runUntil(w, w, async () => (await stateOf(machine.id)) === 'RUNNING', 10 * MINUTE);
    assert.deepEqual(kvmCanariesMade(w).slice(made), ['windows']);
  });
});
