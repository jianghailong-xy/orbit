/**
 * The canary and the no-room queue (docs/sandbox-design.md §16.6, acceptance §12.15 and §16.10), over a real
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle, readiness and sweep, a fake
 * Kubernetes namespace whose ResourceQuota refuses by size, and a clock the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-queue-canary.pg.spec.ts
 *
 *   (1) a canary the quota refuses leaves readiness "waiting for room": no refusal, nothing a failure logs, and a
 *       create and a wake are queued at the call, not refused; while it waits a pass asks for the canary's Pod and for
 *       no sandbox's; when room frees the canary's Pod is asked for before any sandbox's, and the queue starts after
 *       it passes;
 *   (2) a canary that ran and failed refuses a create at once, as before, and holds the queue: this apiserver tries
 *       nothing and keeps no lease, and another apiserver whose readiness holds makes the pass; a breach does the same
 *       until a canary passes again;
 *   (3) a new apiserver on a full pool does not refuse SANDBOX_NETWORK_UNPROVEN: its first canary waits for room, its
 *       creates are queued, and it starts no sandbox until that canary has passed;
 *   (4) a queued create and a queued wake wait through a real refusal: hours of it end neither, no failure or notice
 *       names it, and when the refusal clears and room frees the create starts (S35: the queue has no limit);
 *   (5) the cannot-fit rule sees a canary's Pod as another Pod in the namespace.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';

import { QUEUE_MINUTE as MINUTE, QUEUE_SECOND as SECOND, queueSpecDatabase, queueWorld, type QueueWorld } from '../test-support/sandbox-queue-world';
import { sandboxWorld } from '../test-support/sandbox-world';
import { buildSandboxCanaryPod, sandboxPodOfName, sandboxUnpackPodName } from './managed-sandbox-pods';
import { SANDBOX_CANNOT_FIT_FAILURE } from './sandbox-queue';
import { SANDBOX_NETWORK_UNPROVEN, SANDBOX_RUNTIME_MISSING } from './sandbox-readiness';

const URL = process.env.COORDINATOR_PG_URL;
const CANARY_FAILED = 'CANARY_FAILED: probe targets still connect after 1m0s: 10.0.0.1:6443';

/** The code and status of the refusal a promise rejects with. */
async function refusalOf(work: Promise<unknown>): Promise<[number, string]> {
  try {
    await work;
  } catch (error) {
    const e = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
    if (e.getStatus && e.getResponse) return [e.getStatus(), e.getResponse().code ?? ''];
    throw error;
  }
  throw new Error('expected a refusal');
}

test('the sandbox queue: the canary waits with it and runs ahead of it', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const db: PrismaClient = await queueSpecDatabase(t, URL!);
  const isCanary = (name: string | undefined) => sandboxPodOfName(name)?.kind === 'canary';
  /** The Pods asked of Kubernetes since `from` calls: 'canary', or the sandbox Pod's name. */
  const askedSince = (w: QueueWorld, from: number) => w.asked('pods', from).map((name) => (isCanary(name) ? 'canary' : name));
  /** What a failure of the network check logs: nothing of it may be logged for a canary that only waits. */
  const failureLogs = (logs: Array<{ level: string; message: string }>) => logs.filter((line) => line.level !== 'log' && /SANDBOX_NETWORK_UNPROVEN|canary/i.test(line.message));

  await t.test('(1) refused by the quota, the canary waits: creates and wakes are queued, and it runs before the queue when room frees', async () => {
    const w = await queueWorld(db);
    const [x, a, b, k] = [await w.account(), await w.account(), await w.account(), await w.account()];
    const asleep = await w.stopped(k, (await w.made(k, { cpuMillis: 500 })).id);
    w.quota({ 'requests.cpu': '500m' });
    const holder = await w.made(x);
    const refused = await w.made(b);
    assert.deepEqual([holder.state, refused.state, refused.queuedFrom], ['RUNNING', 'QUEUED', 'UNPACKING']);
    const canaries = w.canary.pods.length;

    // Ten minutes on the canary is due, and the pool is full: its Pod is refused. That is waiting, not a failure.
    w.later(10 * MINUTE);
    const logged = w.logs.length;
    await w.sweepNow();
    assert.equal(w.readiness!.waitingForRoom(), true);
    assert.equal(await w.readiness!.refusal(), null, 'nothing was tested, so nothing was disproved');
    assert.equal(w.readiness!.canaryIsDue(), true, 'it stays due');
    assert.equal(w.canary.pods.length, canaries, 'no canary Pod was made');
    assert.deepEqual(failureLogs(w.logs.slice(logged)), [], 'nothing a failure logs');
    assert.ok(w.logs.slice(logged).some((line) => line.level === 'log' && /waiting for room/.test(line.message)));

    // A create and a wake, each smaller than anything queued: the gate would let them by. They are queued, not refused.
    const made = await w.ask(a, { cpuMillis: 500 });
    w.later(SECOND);
    const waking = await w.lifecycle.wake({ accountId: k, sandboxId: asleep.id, runsForSessionId: null });
    assert.deepEqual([made.state, made.queuedFrom, waking.state, waking.queuedFrom], ['QUEUED', 'RESOLVING', 'QUEUED', 'WAKING'], 'no room is read from the waiting canary');

    // While it waits, a pass asks for the canary's Pod first, is refused, and asks for no sandbox's.
    w.later(30 * SECOND);
    let calls = w.cluster.calls.length;
    let pass = await w.lifecycle.queuePass();
    assert.deepEqual([pass.outcome, pass.tried, askedSince(w, calls)], ['no-room', [], ['canary']], 'the canary is smaller than any sandbox: nothing queued would fit either');
    assert.deepEqual(await w.states(refused.id, made.id, waking.id), ['QUEUED', 'QUEUED', 'QUEUED']);

    // Room frees. The canary's Pod is asked for before any sandbox's, and the queue starts after it passes.
    await w.stopped(x, holder.id);
    w.later(3 * SECOND);
    calls = w.cluster.calls.length;
    pass = await w.lifecycle.queuePass();
    assert.equal(pass.outcome, 'passed');
    assert.deepEqual(askedSince(w, calls).slice(0, 2), ['canary', sandboxUnpackPodName(refused.id)]);
    assert.equal(pass.tried[0], refused.id);
    assert.ok(pass.moved.includes(refused.id));
    assert.equal(w.canary.pods.length, canaries + 1, 'the canary ran once');
    assert.equal(w.cluster.object('pods', w.canary.pods.at(-1)!), undefined, 'and its Pod is deleted');
    assert.deepEqual([w.readiness!.waitingForRoom(), await w.readiness!.refusal()], [false, null]);
    assert.equal((await w.settle(refused.id)).state, 'RUNNING');
    // With the canary passed, a create is no longer queued for the canary's sake: one that fits no gate asks as usual.
    assert.equal((await w.ask(await w.account(), { cpuMillis: 500 })).state, 'QUEUED', 'still behind the two half-core requests queued before it');
  });

  await t.test('(2) a canary that failed, and a breach, refuse at once and hold the queue', async () => {
    const w = await queueWorld(db);
    const second = await queueWorld(db, { sameDeploymentAs: w });
    const [x, a, b] = [await w.account(), await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '500m' });
    const holder = await w.made(x);
    const queued = await w.made(a);
    assert.equal(queued.state, 'QUEUED');

    // Room frees, and the canary, given its Pod, fails: the network is not proven confined.
    w.later(10 * MINUTE);
    await w.stopped(x, holder.id);
    w.canary.outcome = CANARY_FAILED;
    await w.sweepNow();
    assert.equal((await w.readiness!.refusal())?.code, SANDBOX_NETWORK_UNPROVEN);
    assert.equal(w.readiness!.waitingForRoom(), false);
    const rows = await db.managedSandbox.count({ where: { accountId: b } });
    assert.deepEqual(await refusalOf(w.ask(b)), [503, SANDBOX_NETWORK_UNPROVEN], 'a create is refused at once, as before');
    assert.equal(await db.managedSandbox.count({ where: { accountId: b } }), rows, 'and not queued');

    // The queue is held on this apiserver: it tries nothing, though there is room, and holds no lease.
    w.later(3 * SECOND);
    let calls = w.cluster.calls.length;
    let pass = await w.lifecycle.queuePass();
    assert.deepEqual([pass.outcome, pass.tried, askedSince(w, calls)], ['refused', [], []]);
    assert.deepEqual([(await w.row(queued.id)).state, (await w.queueRow())?.passLeaseUntil ?? null], ['QUEUED', null]);
    // A minute on its pass runs the canary again first; it fails again, and the pass gives the lease up at once.
    w.later(MINUTE);
    calls = w.cluster.calls.length;
    pass = await w.lifecycle.queuePass();
    assert.deepEqual([pass.outcome, pass.tried, askedSince(w, calls)], ['refused', [], ['canary']]);
    assert.deepEqual([(await w.queueRow())?.passLeaseUntil ?? null, (await w.queueRow())?.retryAt.toISOString()], [null, w.clock.now.toISOString()], 'so another apiserver can pass');

    // Another apiserver of the deployment, whose own canary passes, makes the pass.
    w.canary.outcome = 'pass';
    pass = await second.lifecycle.queuePass();
    assert.deepEqual([pass.outcome, pass.moved], ['passed', [queued.id]]);
    assert.equal((await second.settle(queued.id)).state, 'RUNNING');

    // The first apiserver still refuses: its own canary has not passed, and with the pool full again it cannot run.
    assert.deepEqual(await refusalOf(w.ask(b)), [503, SANDBOX_NETWORK_UNPROVEN]);
    w.later(MINUTE);
    assert.equal((await w.lifecycle.queuePass()).outcome, 'idle', 'nothing is queued: the sweep, not a pass, runs its canary');
    await w.sweepNow();
    assert.deepEqual([w.readiness!.waitingForRoom(), (await w.readiness!.refusal())?.code], [true, SANDBOX_NETWORK_UNPROVEN], 'waiting for room proves nothing: what it found stands');
    await w.stopped(a, queued.id);
    w.later(MINUTE);
    await w.sweepNow();
    assert.equal(await w.readiness!.refusal(), null, 'with room its canary ran and passed');

    // A breach: a running sandbox reached a blocked address. Creates are refused at once, and the queue is held
    // until a canary passes again.
    const reaching = await w.made(x);
    const waiting = await w.made(b);
    assert.deepEqual([reaching.state, waiting.state], ['RUNNING', 'QUEUED']);
    w.readiness!.breached(reaching.id, ['10.0.0.1:6443']);
    assert.deepEqual(await refusalOf(w.ask(await w.account())), [503, SANDBOX_NETWORK_UNPROVEN]);
    await w.stopped(x, reaching.id);
    w.canary.outcome = CANARY_FAILED;
    w.later(MINUTE);
    pass = await w.lifecycle.queuePass();
    assert.deepEqual([pass.outcome, (await w.row(waiting.id)).state], ['refused', 'QUEUED'], 'room is free, and the breach holds the queue');
    w.canary.outcome = 'pass';
    w.later(MINUTE);
    pass = await w.lifecycle.queuePass();
    assert.deepEqual([pass.outcome, pass.moved], ['passed', [waiting.id]], 'a canary passed again: the queue goes on');
  });

  await t.test('(3) a new apiserver on a full pool does not refuse SANDBOX_NETWORK_UNPROVEN', async () => {
    const w = await queueWorld(db);
    const [x, a] = [await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '500m' });
    const holder = await w.made(x);

    // A deploy: a new apiserver of the same deployment starts with the pool full.
    const fresh = await sandboxWorld(db, { sameDeploymentAs: w });
    assert.deepEqual(await refusalOf(fresh.lifecycle.create({ accountId: a, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' })),
      [503, SANDBOX_RUNTIME_MISSING], 'before its first sweep it has checked nothing');
    const canaries = w.canary.pods.length;
    await fresh.sweepNow();
    assert.equal(fresh.readiness!.waitingForRoom(), true, 'its first canary is refused its Pod');
    assert.equal(await fresh.readiness!.refusal(), null, 'which is not SANDBOX_NETWORK_UNPROVEN');
    assert.deepEqual(failureLogs(fresh.logs), []);
    const made = await fresh.lifecycle.create({ accountId: a, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });
    assert.deepEqual([made.state, made.queuedFrom], ['QUEUED', 'RESOLVING'], 'a create is queued, not refused');

    // It starts nothing on a network it has not proven: its pass ends at the canary while there is no room.
    w.later(30 * SECOND);
    assert.equal((await fresh.lifecycle.queuePass()).outcome, 'no-room');
    assert.equal((await w.row(made.id)).state, 'QUEUED');

    // Room frees: its canary runs first and passes, and only then does the queue start.
    await w.stopped(x, holder.id);
    w.later(3 * SECOND);
    const calls = w.cluster.calls.length;
    const pass = await fresh.lifecycle.queuePass();
    assert.deepEqual([pass.outcome, pass.moved, w.canary.pods.length], ['passed', [made.id], canaries + 1]);
    assert.equal(askedSince(w, calls)[0], 'canary');
    assert.deepEqual([fresh.readiness!.waitingForRoom(), await fresh.readiness!.refusal()], [false, null]);
    assert.equal((await w.settle(made.id)).state, 'RUNNING');
  });

  await t.test('(4) a request queued under a real refusal waits through it, and starts when it clears', async () => {
    const w = await queueWorld(db);
    const [x, a, k] = [await w.account(), await w.account(), await w.account()];
    const [sa, sk] = [await w.session(a), await w.session(k)];
    const asleep = await w.stopped(k, (await w.made(k, { createdBySessionId: sk, runsForSessionId: sk })).id);
    w.quota({ 'requests.cpu': '666m' });
    const holder = await w.made(x);
    const queued = await w.made(a, { createdBySessionId: sa, runsForSessionId: sa });
    w.later(SECOND);
    const waking = await w.lifecycle.wake({ accountId: k, sandboxId: asleep.id, runsForSessionId: sk });
    assert.deepEqual([queued.state, waking.state], ['QUEUED', 'QUEUED']);
    const toldBefore = w.told.length;

    // The RuntimeClass goes: a real refusal. The queue is held, and with no limit (S35) nothing ends the requests.
    w.later(MINUTE);
    w.cluster.runtimeClasses.delete('gvisor');
    await w.sweepNow();
    const refusal = await w.readiness!.refusal();
    assert.equal(refusal?.code, SANDBOX_RUNTIME_MISSING);
    for (let i = 0; i < 3; i += 1) {
      w.later(30 * MINUTE);
      for (const id of await w.lifecycle.due(100)) await w.lifecycle.advance(id);
      // Held: by the refusal, or, once the canary is due again, by the canary the full pool has no room for.
      const pass = await w.lifecycle.queuePass();
      assert.ok(['refused', 'no-room'].includes(pass.outcome) && pass.moved.length === 0, `after ${(i + 1) * 30} minutes the queue is still held: ${pass.outcome}`);
    }
    for (const row of [await w.row(queued.id), await w.row(asleep.id)]) {
      assert.deepEqual([row.state, row.stateDeadlineAt, row.failure, row.stopReason], ['QUEUED', null, null, null], row.id);
    }
    assert.equal((await w.history(queued.id)).some((line) => line.startsWith('QUEUE_ENDED')), false, 'its wait has not ended');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(w.told.slice(toldBefore).map((notice) => notice.text), [], 'no session is told of the refusal');

    // The RuntimeClass comes back and room frees: the queue goes on, the create first, and its wait counts it all.
    w.cluster.runtimeClasses.add('gvisor');
    await w.sweepNow();
    assert.equal(await w.readiness!.refusal(), null);
    await w.stopped(x, holder.id);
    w.later(3 * SECOND);
    const pass = await w.lifecycle.queuePass();
    assert.deepEqual([pass.outcome, pass.moved], ['passed', [queued.id]]);
    const ran = await w.settle(queued.id);
    assert.deepEqual([ran.state, ran.queuedMs], ['RUNNING', SECOND + 91 * MINUTE + 3 * SECOND]);
    assert.deepEqual((await w.history(queued.id)).filter((line) => line.startsWith('QUEUE_ENDED')), [`QUEUE_ENDED STARTED ${ran.queuedMs}`]);
    assert.equal((await w.row(asleep.id)).state, 'QUEUED', 'the wake waits on for room');
  });

  await t.test('(5) cannot fit: a canary\'s Pod is another Pod in the namespace', async () => {
    const w = await queueWorld(db);
    const a = await w.account();
    w.quota({ 'requests.cpu': '1333m' });
    // Another apiserver's canary, in flight.
    const canary = buildSandboxCanaryPod(randomUUID(), w.deploymentId, w.sandbox);
    await w.cluster.sandboxClient({ username: w.sandbox.context.username }).pods.create(canary);
    const large = await w.made(a, { cpuMillis: 4000 });
    assert.deepEqual([large.state, large.queueEmptyRefusedAt], ['QUEUED', null], 'refused beside a canary: not a lone refusal');
    w.later(30 * SECOND);
    await w.lifecycle.queuePass();
    w.later(30 * SECOND);
    await w.lifecycle.queuePass();
    assert.deepEqual([(await w.row(large.id)).state, (await w.row(large.id)).queueEmptyRefusedAt], ['QUEUED', null], 'however often: the canary never makes it look too large');

    await w.cluster.deletePod(canary.metadata.name);
    w.later(30 * SECOND);
    await w.lifecycle.queuePass();
    assert.equal((await w.row(large.id)).queueEmptyRefusedAt?.toISOString(), w.clock.now.toISOString(), 'the canary gone, the first lone refusal');
    w.later(30 * SECOND);
    await w.lifecycle.queuePass();
    assert.deepEqual([(await w.row(large.id)).state, (await w.row(large.id)).failure], ['FAILED', SANDBOX_CANNOT_FIT_FAILURE]);
  });
});
