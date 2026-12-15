/**
 * The no-room queue's order (docs/sandbox-design.md §16.2, acceptance §12.15 and §16.10), over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle, a fake Kubernetes namespace whose ResourceQuota
 * refuses by size, and a clock the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-queue-order.pg.spec.ts
 *
 *   (1) three accounts' requests of one size start in the order asked: the second and third are queued at the call,
 *       behind one that is no larger, and Kubernetes is asked for nothing of theirs until their turn;
 *   (2) a later 1-core request starts while an earlier 4-core one waits; later requests that are no smaller than the
 *       4-core one are queued at the call and never start before it; a pass asks once for each distinct size waiting;
 *       positions count the queued requests asked for earlier, and fall as those leave;
 *   (3) a sandbox queued a second time keeps its place: it is ahead of one asked for later that has been given room
 *       in between, and starts first;
 *   (4) the same two rules over volumes: a later request for as many GiB joins the queue without asking for its
 *       volume, and a smaller one may ask.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';

import { QUEUE_SECOND as SECOND, queueSpecDatabase, queueWorld, type QueueWorld } from '../test-support/sandbox-queue-world';
import { sandboxRunPodName, sandboxUnpackPodName } from './managed-sandbox-pods';
import { sandboxQueuePosition } from './sandbox-queue';

const URL = process.env.COORDINATOR_PG_URL;

test('the sandbox queue: order and fairness', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const db: PrismaClient = await queueSpecDatabase(t, URL!);
  /** Each sandbox's position in the queue, null when it is not queued. */
  const positions = (w: QueueWorld, ...ids: string[]) =>
    Promise.all(ids.map(async (id) => {
      const row = await w.row(id);
      return row.state === 'QUEUED' ? sandboxQueuePosition(db, row) : null;
    }));
  /** A pass a release made due: 3 seconds on. */
  const passAfterRelease = async (w: QueueWorld) => {
    w.later(3 * SECOND);
    return w.lifecycle.queuePass();
  };
  /** The Pods Kubernetes was asked to make for a sandbox. */
  const podsAskedFor = (w: QueueWorld, id: string) => w.asked('pods').filter((name) => name === sandboxUnpackPodName(id) || name === sandboxRunPodName(id)).length;

  await t.test('(1) three accounts\' requests of one size start in the order asked', async () => {
    const w = await queueWorld(db);
    const [x, a, b, c] = [await w.account(), await w.account(), await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '666m' });
    const holder = await w.made(x);
    assert.equal(holder.state, 'RUNNING');

    w.later(SECOND);
    const first = await w.made(a);
    assert.deepEqual([first.state, first.queuedFrom], ['QUEUED', 'UNPACKING'], 'the first is refused its Pod');
    w.later(SECOND);
    const second = await w.ask(b);
    w.later(SECOND);
    const third = await w.ask(c);
    for (const row of [second, third]) {
      assert.deepEqual([row.state, row.queuedFrom, row.queuedAt?.toISOString()], ['QUEUED', 'RESOLVING', row.requestedAt.toISOString()], 'queued at the call, behind one no larger');
      assert.equal(podsAskedFor(w, row.id), 0, 'and Kubernetes is asked for nothing of it');
      assert.deepEqual(await w.history(row.id), ['CREATED', 'QUEUED']);
    }
    assert.deepEqual(await positions(w, first.id, second.id, third.id), [1, 2, 3]);

    // Each stop frees the one core, and it goes to the request asked for earliest.
    const order: string[] = [];
    let running = holder;
    for (const next of [first, second, third]) {
      await w.stopped(running.accountId, running.id);
      const pass = await passAfterRelease(w);
      assert.equal(pass.tried[0], next.id, 'the pass begins with the earliest request');
      for (const id of pass.moved) await w.settle(id);
      const states = await w.states(first.id, second.id, third.id);
      assert.equal(states.filter((state) => state === 'RUNNING').length, 1, `one runs at a time: ${states.join(', ')}`);
      running = await w.row(next.id);
      assert.equal(running.state, 'RUNNING', `the ${order.length + 1}. request asked for is the one that runs`);
      order.push(running.id);
    }
    assert.deepEqual(order, [first.id, second.id, third.id]);
    const started = await Promise.all(order.map(async (id) => (await db.managedSandboxRun.findFirstOrThrow({ where: { sandboxId: id } })).startedAt.getTime()));
    assert.ok(started[0] < started[1] && started[1] < started[2], 'they ran in the order they were asked for');
  });

  await t.test('(2) a later 1-core request starts while an earlier 4-core one waits; one no smaller never passes it', async () => {
    const w = await queueWorld(db);
    const [x, y, a, b, c, d, e] = await Promise.all(Array.from({ length: 7 }, () => w.account()));
    w.quota({ 'requests.cpu': '2666m' });
    const two = await w.made(x, { cpuMillis: 2000 });
    const one = await w.made(y);
    assert.deepEqual([two.state, one.state], ['RUNNING', 'RUNNING'], 'three of the four cores are held');

    w.later(SECOND);
    const big = await w.made(a, { cpuMillis: 4000 });
    assert.deepEqual([big.state, big.queuedFrom], ['QUEUED', 'UNPACKING'], 'the 4-core request does not fit');
    w.later(SECOND);
    const small = await w.ask(b);
    assert.equal(small.state, 'RESOLVING', 'a smaller request is not held behind it');
    assert.equal((await w.settle(small.id)).state, 'RUNNING', 'and takes the core that stood free');
    assert.equal((await w.row(big.id)).state, 'QUEUED');

    w.later(SECOND);
    const same = await w.ask(c, { cpuMillis: 4000 });
    w.later(SECOND);
    const bigger = await w.ask(d, { cpuMillis: 5000 });
    assert.deepEqual([same.state, bigger.state], ['QUEUED', 'QUEUED'], 'as large or larger: queued at the call');
    w.later(SECOND);
    const medium = await w.made(e, { cpuMillis: 2000 });
    assert.deepEqual([medium.state, medium.queuedFrom], ['QUEUED', 'UNPACKING'], 'smaller than the 4-core one, it may ask, and there is no room');
    assert.deepEqual(await positions(w, big.id, same.id, bigger.id, medium.id), [1, 2, 3, 4], 'position is the order of asking');

    // Two cores free: the pass asks once for each distinct size waiting, in order, and the 2-core request fits.
    await w.stopped(y, one.id);
    await w.stopped(b, small.id);
    const calls = w.cluster.calls.length;
    const pass = await passAfterRelease(w);
    assert.deepEqual([pass.tried, pass.moved], [[big.id, medium.id], [medium.id]], 'those no smaller than the one just refused are not tried');
    assert.deepEqual(w.asked('pods', calls), [sandboxUnpackPodName(big.id), sandboxUnpackPodName(medium.id)]);
    assert.equal((await w.settle(medium.id)).state, 'RUNNING', 'a later, smaller request starts ahead of the earlier, larger one');
    assert.deepEqual(await positions(w, big.id, same.id, bigger.id, medium.id), [1, 2, 3, null]);
    assert.deepEqual([podsAskedFor(w, same.id), podsAskedFor(w, bigger.id)], [0, 0]);

    // All four cores free: the earliest 4-core request has them, and the ones no smaller wait behind it.
    await w.stopped(x, two.id);
    await w.stopped(e, medium.id);
    const next = await passAfterRelease(w);
    assert.deepEqual([next.tried, next.moved], [[big.id, same.id], [big.id, same.id]], 'the second goes back to RESOLVING to ask in its turn; the third is not tried');
    assert.equal((await w.settle(big.id)).state, 'RUNNING');
    assert.deepEqual([(await w.settle(same.id)).state, (await w.row(bigger.id)).state], ['QUEUED', 'QUEUED'], 'neither started before it');
    assert.deepEqual(await positions(w, same.id, bigger.id), [1, 2], 'and their positions fell as it left');
    assert.equal(podsAskedFor(w, bigger.id), 0);
    assert.deepEqual((await w.history(same.id)).filter((line) => line === 'QUEUED'), ['QUEUED'], 'queued again in one request, one line');
  });

  await t.test('(3) a sandbox queued a second time keeps its place, and starts first', async () => {
    const w = await queueWorld(db);
    const [x, b, c] = [await w.account(), await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '666m' });
    const holder = await w.made(x);
    w.later(SECOND);
    const earlier = await w.made(b);
    w.later(SECOND);
    const later = await w.ask(c);
    assert.deepEqual(await positions(w, earlier.id, later.id), [1, 2]);

    // Room: the earlier one unpacks. The later one goes back to RESOLVING, asks in its turn and is refused.
    await w.stopped(x, holder.id);
    assert.deepEqual((await passAfterRelease(w)).moved, [earlier.id, later.id]);
    assert.deepEqual([(await w.settle(later.id)).state, (await w.row(later.id)).queuedFrom], ['QUEUED', 'UNPACKING']);
    await w.lifecycle.advance(earlier.id);
    w.cluster.stopPod(sandboxUnpackPodName(earlier.id), 0);
    assert.equal((await w.drive(earlier.id, 'STARTING')).state, 'STARTING', 'its unpack ended and gave the core back');

    // Before it asks for its run Pod, a pass gives that core to the later one's unpack Pod.
    w.later(30 * SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).moved, [later.id]);
    await w.lifecycle.advance(earlier.id);
    const again = await w.row(earlier.id);
    assert.deepEqual([again.state, again.queuedFrom, again.requestedAt.toISOString()], ['QUEUED', 'STARTING', earlier.requestedAt.toISOString()], 'queued a second time, its call\'s time kept');
    assert.deepEqual(await positions(w, earlier.id), [1]);

    // The later one's unpack ends. About to ask for its run Pod, it finds the earlier one queued and no larger: the gate.
    await w.lifecycle.advance(later.id);
    w.cluster.stopPod(sandboxUnpackPodName(later.id), 0);
    await w.drive(later.id, 'STARTING');
    const calls = w.cluster.calls.length;
    await w.lifecycle.advance(later.id);
    assert.deepEqual([(await w.row(later.id)).state, (await w.row(later.id)).queuedFrom], ['QUEUED', 'STARTING']);
    assert.deepEqual(w.asked('pods', calls), [], 'it joined the queue without asking');
    assert.deepEqual(await positions(w, earlier.id, later.id), [1, 2], 'the earlier request is still ahead');

    w.later(30 * SECOND);
    const pass = await w.lifecycle.queuePass();
    assert.deepEqual([pass.tried, pass.moved], [[earlier.id, later.id], [earlier.id]]);
    assert.deepEqual([(await w.settle(earlier.id)).state, (await w.row(later.id)).state], ['RUNNING', 'QUEUED'], 'and it starts first');
    assert.deepEqual((await w.history(earlier.id)).filter((line) => line === 'QUEUED').length, 1);

    await w.stopped(b, earlier.id);
    assert.deepEqual((await passAfterRelease(w)).moved, [later.id]);
    assert.equal((await w.settle(later.id)).state, 'RUNNING');
  });

  await t.test('(4) volumes: a later request for as many GiB joins the queue without asking; a smaller one may ask', async () => {
    const w = await queueWorld(db);
    const [x, a, b, c] = [await w.account(), await w.account(), await w.account(), await w.account()];
    w.quota({ 'requests.storage': '20Gi' });
    const holder = await w.made(x, { cpuMillis: 2000 });
    assert.equal(holder.state, 'RUNNING');
    w.later(SECOND);
    const first = await w.made(a, { cpuMillis: 2000 });
    assert.deepEqual([first.state, first.queuedFrom], ['QUEUED', 'PROVISIONING']);

    w.later(SECOND);
    let calls = w.cluster.calls.length;
    const same = await w.ask(b, { cpuMillis: 2000 });
    assert.equal(same.state, 'RESOLVING', 'the gate at the call is for compute: nothing is queued for that');
    assert.deepEqual([(await w.settle(same.id)).state, (await w.row(same.id)).queuedFrom], ['QUEUED', 'PROVISIONING']);
    assert.deepEqual(w.asked('persistentvolumeclaims', calls), [], 'as many GiB as an earlier queued request: it did not ask for its volume');

    w.later(SECOND);
    calls = w.cluster.calls.length;
    const smaller = await w.made(c, { cpuMillis: 1000 });
    assert.deepEqual([smaller.state, smaller.queuedFrom], ['QUEUED', 'PROVISIONING']);
    assert.deepEqual(w.asked('persistentvolumeclaims', calls), [`sandbox-${smaller.id}`], 'a smaller one asked, and was refused');
    assert.deepEqual(await positions(w, first.id, same.id, smaller.id), [1, 2, 3]);

    await w.lifecycle.delete(x, holder.id, 'OWNER');
    await w.settle(holder.id);
    calls = w.cluster.calls.length;
    const pass = await passAfterRelease(w);
    assert.deepEqual([pass.tried, pass.moved], [[first.id, same.id, smaller.id], [first.id]], 'the earliest has the freed storage; the others are asked for and refused');
    assert.equal((await w.settle(first.id)).state, 'RUNNING');
    assert.deepEqual(await positions(w, same.id, smaller.id), [1, 2]);
  });
});
