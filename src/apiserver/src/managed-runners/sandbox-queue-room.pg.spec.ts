/**
 * Room made by deleting the oldest stopped sandboxes (docs/sandbox-design.md §16.13, the owner's decision of
 * 2026-12-15), over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle, a fake
 * Kubernetes namespace whose ResourceQuota refuses by size and count, and a clock the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-queue-room.pg.spec.ts
 *
 *   (1) the storage budget full of stopped sandboxes: a create's volume refused deletes the oldest stopped one (by
 *       last stop, of any account), PURGED as RECYCLED with that line in its history, its claim deleted, a warning
 *       naming it, its account, its size and its last stop; the create then provisions and runs; one that needs two
 *       sandboxes' room deletes the two oldest and no more; a claim-count refusal makes room the same way;
 *   (2) a running sandbox, a queued wake and a create queued for room holding its volume are never deleted, though
 *       the wake stopped first; within 30 s of a deletion nothing more is deleted, and a pass after that does;
 *   (3) a request that would not fit even with every stopped sandbox gone deletes nothing, and stays queued, also
 *       when its pass comes while volumes deleted for another are still counted as going; one that fits behind it
 *       deletes only its own room;
 *   (4) two creates refused at once delete only the room both need, and both run: when the second is refused while
 *       the volume deleted for the first is still counted, it deletes one more at once; when it fits in that room
 *       instead, the first, refused again within 30 s, deletes nothing, and the first pass after them deletes the
 *       one more it needs. The fake answers the two volume creates in the order each case names;
 *   (5) refused again while the volumes deleted for it are still going, a request deletes nothing more.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';

import { QUEUE_MINUTE as MINUTE, QUEUE_SECOND as SECOND, queueSpecDatabase, queueWorld, type QueueWorld } from '../test-support/sandbox-queue-world';
import type { PersistentVolumeClaim } from './kube-client';

const URL = process.env.COORDINATOR_PG_URL;

test('the sandbox queue: room made by deleting the oldest stopped sandboxes', { skip: !URL, concurrency: 1, timeout: 900_000 }, async (t) => {
  const db: PrismaClient = await queueSpecDatabase(t, URL!);
  const pvcOf = (w: QueueWorld, id: string) => w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', `sandbox-${id}`);
  /** One poll of the worker: a queue pass if one is due, then a step of every sandbox with one to take. */
  const poll = async (w: QueueWorld) => {
    await w.lifecycle.queuePass();
    // As the worker does, a step that throws (a volume Kubernetes will not delete yet) is taken again next time.
    for (const id of await w.lifecycle.due(100)) await w.lifecycle.advance(id).catch(() => undefined);
  };
  /** Polls, a few seconds apart, until every one of `ids` runs. */
  const untilRunning = async (w: QueueWorld, ...ids: string[]) => {
    for (let i = 0; i < 30; i += 1) {
      if ((await w.states(...ids)).every((state) => state === 'RUNNING')) return;
      w.later(5 * SECOND);
      await poll(w);
      for (const id of ids) {
        const row = await w.row(id);
        if (row.state !== 'QUEUED' && row.state !== 'RUNNING') await w.settle(id);
      }
    }
    assert.fail(`not all running: ${(await w.states(...ids)).join(', ')}`);
  };
  /** A 1-core, 10 GiB sandbox of a new account that has run and is stopped, a minute after the last one stopped. */
  const keptOne = async (w: QueueWorld) => {
    const owner = await w.account();
    const row = await w.stopped(owner, (await w.made(owner)).id);
    w.later(MINUTE);
    return row;
  };
  /** The warnings that say a sandbox was deleted to make room. */
  const evictions = (w: QueueWorld) => w.logs.filter((l) => l.level === 'warn' && /deleted to make room/.test(l.message)).map((l) => l.message);

  await t.test('(1) a full storage budget deletes the oldest stopped sandbox, and the create runs', async () => {
    const w = await queueWorld(db);
    const [s1, s2, s3] = [await keptOne(w), await keptOne(w), await keptOne(w)];
    w.quota({ 'requests.storage': '30Gi' });
    const asker = await w.account();
    const created = await w.made(asker);
    assert.deepEqual([created.state, created.queuedFrom, created.queueCause], ['QUEUED', 'PROVISIONING', 'QUOTA'], 'refused its volume, it is queued');

    assert.deepEqual(await w.states(s1.id, s2.id, s3.id), ['PURGED', 'STOPPED', 'STOPPED'], 'the oldest stopped one, and only it');
    const gone = await w.row(s1.id);
    assert.deepEqual([gone.purgeReason, gone.reservedDiskGiB], ['RECYCLED', 0], 'purged to make room, its disk given back');
    assert.equal(pvcOf(w, s1.id), undefined, 'its claim is deleted, and with it the RBD image');
    assert.ok(pvcOf(w, s2.id) && pvcOf(w, s3.id), 'the others keep theirs');
    assert.equal((await w.history(s1.id)).at(-1), 'PURGED');
    const line = await db.managedSandboxEvent.findFirstOrThrow({ where: { sandboxId: s1.id, kind: 'PURGED' } });
    assert.equal(line.purgeReason, 'RECYCLED', 'its history says it was removed to make room');

    const warned = evictions(w);
    assert.equal(warned.length, 1);
    for (const part of [s1.id, s1.accountId, '10 GiB', s1.stoppedAt!.toISOString(), created.id]) assert.ok(warned[0].includes(part), `the warning names ${part}: ${warned[0]}`);

    await untilRunning(w, created.id);
    assert.deepEqual(await w.states(s2.id, s3.id), ['STOPPED', 'STOPPED'], 'nothing more was deleted');
  });

  await t.test('(1b) a create that needs two sandboxes\' room deletes the two oldest, and a claim count refusal makes room too', async () => {
    const w = await queueWorld(db);
    const [s1, s2, s3] = [await keptOne(w), await keptOne(w), await keptOne(w)];
    w.quota({ 'requests.storage': '30Gi' });
    const big = await w.made(await w.account(), { cpuMillis: 2000 });
    assert.equal(big.diskGiB, 20);
    assert.deepEqual(await w.states(s1.id, s2.id, s3.id), ['PURGED', 'PURGED', 'STOPPED']);
    await untilRunning(w, big.id);
    assert.deepEqual(await w.states(s3.id), ['STOPPED']);

    const c = await queueWorld(db);
    const [c1, c2] = [await keptOne(c), await keptOne(c)];
    c.quota({ persistentvolumeclaims: 2 });
    const asked = await c.made(await c.account());
    assert.deepEqual([asked.state, asked.queueCause], ['QUEUED', 'QUOTA']);
    assert.deepEqual(await c.states(c1.id, c2.id), ['PURGED', 'STOPPED'], 'one claim is room for one more');
    await untilRunning(c, asked.id);
  });

  await t.test('(2) running and queued sandboxes are never deleted to make room', async () => {
    const w = await queueWorld(db);
    // Oldest first: one to wake, which will be queued for compute and keeps its volume; then two stopped ones.
    const asleep = await keptOne(w);
    const [s1, s2] = [await keptOne(w), await keptOne(w)];
    const live = await w.made(await w.account());
    assert.equal(live.state, 'RUNNING');
    // Room for one 1-core run Pod beside the canary, and for the four volumes there are now with the woken one grown
    // to 20 GiB at its wake (S26): the growth is taken at the call, so the wake waits for compute alone and never
    // races the first create below for the room its deletion makes.
    w.quota({ 'requests.storage': '50Gi', 'requests.cpu': '1100m' });
    // Woken at 2 cores, larger than the creates below, so they do not queue behind it at the call (§16.2).
    const woken = await w.lifecycle.wake({ accountId: asleep.accountId, sandboxId: asleep.id, runsForSessionId: null, cpuMillis: 2000 });
    const waking = await w.settle(woken.id);
    assert.deepEqual([waking.state, waking.queuedFrom], ['QUEUED', 'WAKING'], 'the wake waits for compute, its volume kept');

    const first = await w.made(await w.account());
    assert.deepEqual([first.state, first.queuedFrom], ['QUEUED', 'PROVISIONING']);
    assert.deepEqual(await w.states(asleep.id, s1.id, s2.id, live.id), ['QUEUED', 'PURGED', 'STOPPED', 'RUNNING'], 'the queued wake is passed over, though it stopped first');

    // The first create gets its volume, and then waits for compute: queued, holding a volume.
    w.later(5 * SECOND);
    await poll(w);
    assert.ok(pvcOf(w, first.id), 'the first create has its volume now');
    assert.notEqual((await w.row(first.id)).state, 'PROVISIONING');

    // Half a core, 5 GiB: the only stopped one left goes; the running, the queued wake and the queued create stay.
    const second = await w.made(await w.account(), { cpuMillis: 500 });
    assert.deepEqual([second.state, second.queuedFrom], ['QUEUED', 'PROVISIONING']);
    // Within 30 s of the first deletion its volume may still be counted by the quota, so it is room on its way and
    // nothing more is deleted yet (§16.13); the next pass after that deletes the stopped one left.
    assert.deepEqual(await w.states(s2.id), ['STOPPED']);
    w.later(30 * SECOND);
    await poll(w);
    assert.deepEqual(await w.states(s2.id, live.id, asleep.id), ['PURGED', 'RUNNING', 'QUEUED']);
    assert.notEqual((await w.row(first.id)).state, 'PURGED');
    assert.ok(pvcOf(w, live.id) && pvcOf(w, asleep.id) && pvcOf(w, first.id), 'the running and the queued sandboxes keep their volumes');
    assert.equal(evictions(w).length, 2);
  });

  await t.test('(3) a request that would not fit with every stopped sandbox gone deletes nothing', async () => {
    const w = await queueWorld(db);
    const [s1, s2] = [await keptOne(w), await keptOne(w)];
    const live = await w.made(await w.account());
    w.quota({ 'requests.storage': '30Gi' });
    // 3 cores take 30 GiB: with both stopped ones gone, the running one's 10 GiB still leaves only 20.
    const huge = await w.made(await w.account(), { cpuMillis: 3000 });
    assert.deepEqual([huge.state, huge.queuedFrom, huge.queueCause], ['QUEUED', 'PROVISIONING', 'QUOTA'], 'it is queued as before');
    assert.deepEqual(await w.states(s1.id, s2.id, live.id), ['STOPPED', 'STOPPED', 'RUNNING']);
    w.later(5 * SECOND);
    await poll(w);
    w.later(MINUTE);
    await poll(w);
    assert.deepEqual(await w.states(huge.id, s1.id, s2.id), ['QUEUED', 'STOPPED', 'STOPPED'], 'a pass that is refused again deletes nothing either');
    assert.deepEqual(evictions(w), []);
    // One that fits does make room, though the one that does not waits ahead of it.
    const small = await w.made(await w.account());
    assert.equal(small.state, 'QUEUED');
    assert.deepEqual(await w.states(huge.id, s1.id, s2.id), ['QUEUED', 'PURGED', 'STOPPED'], 'only its own room');
    await untilRunning(w, small.id);
    assert.deepEqual(await w.states(huge.id, s2.id), ['QUEUED', 'STOPPED']);
  });

  await t.test('(4) two creates refused at once delete only the room both need, and both run', async () => {
    // Both creates pass the gate before either is queued (§16.2), and the fake answers their volumes in the order the
    // case names, so which one is refused first, and what has happened to the room by then, is the case's choice.
    const w = await queueWorld(db);
    const [s1, s2, s3] = [await keptOne(w), await keptOne(w), await keptOne(w)];
    w.quota({ 'requests.storage': '30Gi' });
    const hold = w.cluster.holdCreates('persistentvolumeclaims');
    const a = await w.ask(await w.account());
    // A second later: the first is the request ahead (§16.13), not whichever has the smaller id.
    w.later(SECOND);
    const b = await w.ask(await w.account());
    const [settledA, settledB] = [w.settle(a.id), w.settle(b.id)];
    await hold.holding(2);
    // Kubernetes has not yet deleted the volume deleted for the first when the second is refused: it is room on its
    // way, made for the request ahead, and the second deletes only its own.
    w.cluster.inject({ op: 'delete', kind: 'persistentvolumeclaims', mode: 'status', status: 503, times: Infinity });
    hold.let(`sandbox-${a.id}`);
    assert.equal((await settledA).state, 'QUEUED');
    assert.deepEqual(await w.states(s1.id, s2.id, s3.id), ['PURGED', 'STOPPED', 'STOPPED'], 'the first deletes its own room');
    assert.ok(pvcOf(w, s1.id), 'and its claim is still counted');
    hold.let(`sandbox-${b.id}`);
    hold.free();
    assert.equal((await settledB).state, 'QUEUED');
    assert.deepEqual(await w.states(s1.id, s2.id, s3.id), ['PURGED', 'PURGED', 'STOPPED'], 'two volumes for two creates, the oldest two');
    w.cluster.clearFaults();
    await untilRunning(w, a.id, b.id);
    assert.deepEqual(await w.states(s3.id), ['STOPPED'], 'and no third');
    assert.equal(evictions(w).length, 2);
  });

  await t.test('(4b) a create that takes the room made for another leaves it a wait, never a further deletion', async () => {
    // The other order: the first's deleted volume is counted out before the second asks, so the second fits in it.
    // The first, refused again within 30 s, cannot tell its room was taken from the quota not having counted it
    // out yet, so it deletes nothing; the first pass after those 30 s deletes the next oldest for it (§16.13).
    const w = await queueWorld(db);
    const [s1, s2, s3] = [await keptOne(w), await keptOne(w), await keptOne(w)];
    w.quota({ 'requests.storage': '30Gi' });
    const hold = w.cluster.holdCreates('persistentvolumeclaims');
    const a = await w.ask(await w.account());
    w.later(SECOND);
    const b = await w.ask(await w.account());
    const [settledA, settledB] = [w.settle(a.id), w.settle(b.id)];
    await hold.holding(2);
    hold.let(`sandbox-${a.id}`);
    assert.equal((await settledA).state, 'QUEUED');
    assert.equal(pvcOf(w, s1.id), undefined, 'the volume deleted for the first is gone');
    hold.let(`sandbox-${b.id}`);
    hold.free();
    assert.equal((await settledB).state, 'RUNNING', 'the second took its room');
    assert.deepEqual(await w.states(s1.id, s2.id, s3.id), ['PURGED', 'STOPPED', 'STOPPED']);

    w.later(5 * SECOND);
    await poll(w);
    assert.equal((await w.row(a.id)).state, 'QUEUED', 'refused again');
    assert.deepEqual(await w.states(s2.id, s3.id), ['STOPPED', 'STOPPED'], 'within 30 s of the deletion, nothing more is deleted');
    w.later(30 * SECOND);
    await poll(w);
    assert.deepEqual(await w.states(s2.id, s3.id), ['PURGED', 'STOPPED'], 'the first pass after them deletes one more for it');
    await untilRunning(w, a.id, b.id);
    assert.deepEqual(await w.states(s3.id), ['STOPPED'], 'and no third');
    assert.equal(evictions(w).length, 2);
  });

  await t.test('(5) refused again while the deleted volumes are still going, nothing more is deleted', async () => {
    const w = await queueWorld(db);
    const [s1, s2, s3] = [await keptOne(w), await keptOne(w), await keptOne(w)];
    w.quota({ 'requests.storage': '30Gi' });
    // Kubernetes accepts no claim delete for now: the volume deleted to make room is still counted.
    w.cluster.inject({ op: 'delete', kind: 'persistentvolumeclaims', mode: 'status', status: 503, times: Infinity });
    const asked = await w.made(await w.account());
    assert.deepEqual(await w.states(s1.id, s2.id, s3.id), ['PURGED', 'STOPPED', 'STOPPED']);
    assert.ok(pvcOf(w, s1.id), 'its claim is still there');
    for (let i = 0; i < 3; i += 1) {
      w.later(40 * SECOND);
      await poll(w);
    }
    assert.equal((await w.row(asked.id)).state, 'QUEUED');
    assert.deepEqual(await w.states(s2.id, s3.id), ['STOPPED', 'STOPPED'], 'the volume on its way counts as room already made');
    w.cluster.clearFaults();
    await untilRunning(w, asked.id);
    assert.deepEqual(await w.states(s2.id, s3.id), ['STOPPED', 'STOPPED']);
  });
});
