/**
 * The no-room queue's state (docs/sandbox-design.md §16.1, acceptance §12.15 and §16.10), over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle, a fake Kubernetes namespace whose ResourceQuota
 * refuses by size, and a clock the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-queue-state.pg.spec.ts
 *
 *   (1) a create whose unpack Pod the quota refuses is QUEUED from UNPACKING: it holds its volume and no Pod, keeps its
 *       reservation as its place, has no stop time, no run and no core-hours, and takes no command, in words that
 *       say it is queued; `orbit_sandbox_reserved` and the runner's SANDBOX reason leave it out; when a stop frees
 *       room it returns to UNPACKING with a fresh deadline, and its TTL is counted from RUNNING; its history has one
 *       QUEUED line and one QUEUE_ENDED (STARTED) with the wait;
 *   (2) a create whose volume the quota refuses is QUEUED from PROVISIONING with no volume and no Pod, and returns
 *       there when a delete frees the storage;
 *   (3) a create whose run Pod the quota refuses is QUEUED from STARTING; queued a second time in one request it
 *       writes no second QUEUED line, it has no deadline (S35), and QUEUE_ENDED says the whole wait;
 *   (4) a wake whose Pod the quota refuses is QUEUED from WAKING with its volume kept and no purge date, is refused
 *       an extend, and returns to WAKING; its new run starts at RUNNING.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';

import { readCapacityGauges } from '../metrics/capacity-metrics';
import type { PrismaService } from '../prisma/prisma.service';
import { QUEUE_MINUTE as MINUTE, QUEUE_SECOND as SECOND, queueSpecDatabase, queueWorld, type QueueWorld } from '../test-support/sandbox-queue-world';
import type { PersistentVolumeClaim } from './kube-client';
import { managedRunnerWork } from './managed-runner-work';
import { sandboxRunPodName, sandboxUnpackPodName } from './managed-sandbox-pods';
import { deadlineOf, sandboxDeadlines } from './sandbox-deadlines';
import { attachExec, type ExecAttachRefused, SANDBOX_NOT_RUNNING } from './sandbox-exec-records';

const URL = process.env.COORDINATOR_PG_URL;
const GIB = 2 ** 30;

test('the sandbox queue: the QUEUED state', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const db: PrismaClient = await queueSpecDatabase(t, URL!);
  const gauges = async () => (await readCapacityGauges(db, { pools: null, sandboxes: true })).sandboxes!;
  const pvcOf = (w: QueueWorld, id: string) => w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', `sandbox-${id}`);
  const podsOf = (w: QueueWorld, id: string) =>
    [sandboxUnpackPodName(id), sandboxRunPodName(id)].filter((name) => w.cluster.object('pods', name) !== undefined);
  const at = (w: QueueWorld, ms = 0) => new Date(w.clock.now.getTime() + ms).toISOString();
  /** The deadline a sandbox entering `state` now gets. */
  const fresh = (w: QueueWorld, state: 'PROVISIONING' | 'UNPACKING' | 'STARTING' | 'WAKING', imageBytes: bigint | null) =>
    deadlineOf(sandboxDeadlines(w.sandbox), state, w.clock.now, { imageBytes }).toISOString();

  await t.test('(1) refused its unpack Pod: QUEUED from UNPACKING, holding its volume and its place, then back with a fresh deadline', async () => {
    const w = await queueWorld(db);
    const [a, b] = [await w.account(), await w.account()];
    const sessionId = await w.session(b);
    const runnerId = (await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { assignedRunnerId: true } })).assignedRunnerId!;
    w.quota({ 'requests.cpu': '666m' });
    const first = await w.made(a);
    assert.equal(first.state, 'RUNNING', 'the first sandbox has the namespace\'s one core');
    const before = await gauges();

    const asked = await w.ask(b, { createdBySessionId: sessionId, runsForSessionId: sessionId });
    assert.equal(asked.state, 'RESOLVING', 'the receipt says RESOLVING: nothing says there is no room until Kubernetes is asked');
    const queued = await w.settle(asked.id);
    assert.deepEqual([queued.state, queued.queuedFrom, queued.failure, queued.stopReason], ['QUEUED', 'UNPACKING', null, null]);
    assert.deepEqual([queued.queuedAt?.toISOString(), queued.stateDeadlineAt, queued.queueCause], [at(w), null, 'QUOTA'], 'queued now, with no deadline (S35), the quota its cause');
    assert.deepEqual([queued.requestedAt.toISOString(), queued.queuedMs], [asked.createdAt.toISOString(), 0]);
    assert.deepEqual([queued.reservedPods, queued.reservedCpu, queued.reservedMemoryMiB, queued.reservedDiskGiB], [1, 1000, 4096, 10], 'its reservation is its place');
    assert.deepEqual([queued.stopsAt, queued.purgeAt, queued.hasRun, queued.runStartedAt], [null, null, false, null], 'no stop time, no purge date, no run');
    assert.ok(pvcOf(w, queued.id), 'it keeps the volume it made');
    assert.deepEqual(podsOf(w, queued.id), [], 'and holds no Pod');
    assert.equal(await db.managedSandboxRun.count({ where: { sandboxId: queued.id } }), 0, 'no run is recorded for the wait');
    assert.deepEqual(await w.history(queued.id), ['CREATED', 'QUEUED']);
    assert.equal((await w.lifecycle.due(100)).includes(queued.id), false, 'nothing for the worker to do with it: the queue pass moves it');
    // It takes no command, and the refusal says why: it is waiting for room, not broken.
    await assert.rejects(attachExec(db, { accountId: b, sandboxId: queued.id, sessionId, tty: false }, w.clock.now), (error: ExecAttachRefused) => {
      assert.deepEqual([error.status, error.code, error.message], [409, SANDBOX_NOT_RUNNING, 'The sandbox is queued for room on Orbit Cloud: only a running sandbox takes commands.']);
      return true;
    });

    // Every reader that means "holds compute in the cluster" leaves it out; the disk it holds is counted.
    const during = await gauges();
    assert.deepEqual(
      [during.reserved.cpu - before.reserved.cpu, during.reserved.memory - before.reserved.memory, during.reserved.pods - before.reserved.pods, during.reserved.disk - before.reserved.disk],
      [0, 0, 0, 10 * GIB], 'orbit_sandbox_reserved: its compute is left out, its disk is there');
    assert.deepEqual([during.states.queued - before.states.queued, during.queue.length.create.quota - before.queue.length.create.quota], [1, 1]);
    assert.deepEqual([during.queue.requested.cpu - before.queue.requested.cpu, during.queue.requested.memory - before.queue.requested.memory], [1, 4 * GIB]);
    assert.deepEqual(await managedRunnerWork(db as unknown as PrismaService, runnerId), [], 'a queued sandbox keeps no runner awake');

    // A stop frees the core; the pass that follows asks for the same Pod, and the row goes back where it was.
    w.later(5 * SECOND);
    await w.stopped(a, first.id);
    w.later(3 * SECOND);
    const pass = await w.lifecycle.queuePass();
    assert.deepEqual([pass.outcome, pass.tried, pass.moved], ['passed', [queued.id], [queued.id]]);
    const back = await w.row(queued.id);
    assert.deepEqual([back.state, back.queuedFrom, back.queuedAt, back.queuedMs], ['UNPACKING', null, null, 8 * SECOND]);
    assert.equal(back.stateDeadlineAt?.toISOString(), fresh(w, 'UNPACKING', back.imageSizeBytes), 'UNPACKING\'s deadline is counted afresh');
    assert.deepEqual(podsOf(w, queued.id), [sandboxUnpackPodName(queued.id)], 'under the name its row expects');

    w.later(MINUTE);
    const live = await w.settle(queued.id);
    assert.equal(live.state, 'RUNNING');
    assert.equal(live.stopsAt?.toISOString(), at(w, live.ttlMinutes * MINUTE), 'the TTL is counted from RUNNING, not from the call');
    const runs = await db.managedSandboxRun.findMany({ where: { sandboxId: queued.id } });
    assert.deepEqual(runs.map((run) => [run.startedAt.toISOString(), run.endedAt]), [[at(w), null]], 'its core-hours start when it runs');
    assert.deepEqual(await w.history(queued.id), ['CREATED', 'QUEUED', 'QUEUE_ENDED STARTED 8000']);
    assert.deepEqual(await managedRunnerWork(db as unknown as PrismaService, runnerId), ['SANDBOX'], 'running, it keeps its session\'s runner awake');
    const after = await gauges();
    assert.deepEqual([after.states.queued - before.states.queued, after.queue.length.create.quota - before.queue.length.create.quota, after.queue.ended.started - before.queue.ended.started], [0, 0, 1]);
  });

  await t.test('(2) refused its volume: QUEUED from PROVISIONING with no volume and no Pod, then back when storage frees', async () => {
    const w = await queueWorld(db);
    const [a, b] = [await w.account(), await w.account()];
    w.quota({ 'requests.storage': '10Gi' });
    const first = await w.made(a);
    assert.equal(first.state, 'RUNNING');
    const queued = await w.made(b);
    assert.deepEqual([queued.state, queued.queuedFrom, queued.stateDeadlineAt, queued.queueCause], ['QUEUED', 'PROVISIONING', null, 'QUOTA']);
    assert.equal(pvcOf(w, queued.id), undefined, 'refused its volume, it has none');
    assert.deepEqual(podsOf(w, queued.id), []);
    assert.deepEqual([queued.reservedPods, queued.reservedDiskGiB], [1, 10]);
    assert.deepEqual(await w.history(queued.id), ['CREATED', 'QUEUED']);

    w.later(10 * SECOND);
    await w.lifecycle.delete(a, first.id, 'OWNER');
    await w.settle(first.id);
    assert.equal(pvcOf(w, first.id), undefined, 'the deleted sandbox\'s volume is gone');
    w.later(3 * SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).moved, [queued.id]);
    const back = await w.row(queued.id);
    assert.deepEqual([back.state, back.queuedFrom, back.queuedMs], ['PROVISIONING', null, 13 * SECOND]);
    assert.equal(back.stateDeadlineAt?.toISOString(), fresh(w, 'PROVISIONING', back.imageSizeBytes));
    assert.ok(pvcOf(w, queued.id), 'its volume, under the name its row expects');
    assert.equal((await w.settle(queued.id)).state, 'RUNNING');
    assert.deepEqual(await w.history(queued.id), ['CREATED', 'QUEUED', 'QUEUE_ENDED STARTED 13000']);
  });

  await t.test('(3) refused its run Pod: QUEUED from STARTING; a second time in one request writes no second line and keeps the one limit', async () => {
    const w = await queueWorld(db);
    const [a, b] = [await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '666m' });
    const first = await w.made(a);
    const called = at(w);
    const queued = await w.made(b);
    assert.deepEqual([queued.state, queued.queuedFrom], ['QUEUED', 'UNPACKING']);
    w.later(10 * SECOND);
    await w.stopped(a, first.id);
    w.later(3 * SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).moved, [queued.id]);

    // Its unpack ends and gives its core back; by the time the run Pod is asked for, the room is gone again.
    await w.lifecycle.advance(queued.id);
    w.cluster.stopPod(sandboxUnpackPodName(queued.id), 0);
    assert.equal((await w.drive(queued.id, 'STARTING')).queuedMs, 13 * SECOND);
    w.quota({ 'requests.cpu': '333m' });
    await w.lifecycle.advance(queued.id);
    const again = await w.row(queued.id);
    assert.deepEqual([again.state, again.queuedFrom, again.queuedAt?.toISOString(), again.queuedMs], ['QUEUED', 'STARTING', at(w), 13 * SECOND]);
    assert.equal(again.stateDeadlineAt, null, 'no deadline on a second entry either (S35)');
    assert.equal(again.requestedAt.toISOString(), called, 'and its place in the order is still its call\'s');
    assert.ok(pvcOf(w, queued.id), 'it keeps its volume, the image on it');
    assert.deepEqual(podsOf(w, queued.id), []);
    assert.deepEqual(await w.history(queued.id), ['CREATED', 'QUEUED'], 'going back into the queue writes nothing more');
    assert.equal(w.told.filter((notice) => notice.text.includes(uuidToBase62(queued.id))).length, 0, 'no session, so no notice');

    w.quota({ 'requests.cpu': '666m' });
    w.later(30 * SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).moved, [queued.id]);
    const back = await w.row(queued.id);
    assert.deepEqual([back.state, back.queuedMs], ['STARTING', 43 * SECOND]);
    assert.equal(back.stateDeadlineAt?.toISOString(), fresh(w, 'STARTING', back.imageSizeBytes));
    assert.deepEqual(podsOf(w, queued.id), [sandboxRunPodName(queued.id)]);
    assert.equal((await w.settle(queued.id)).state, 'RUNNING');
    assert.deepEqual(await w.history(queued.id), ['CREATED', 'QUEUED', 'QUEUE_ENDED STARTED 43000'], 'one line for the whole wait');
  });

  await t.test('(4) a wake refused its Pod: QUEUED from WAKING with its volume and no purge date, then back to WAKING', async () => {
    const w = await queueWorld(db);
    const [a, b] = [await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '666m' });
    const kept = await w.made(a);
    await w.stopped(a, kept.id);
    assert.ok((await w.row(kept.id)).purgeAt, 'stopped, it has a purge date');
    const other = await w.made(b);
    assert.equal(other.state, 'RUNNING', 'another account has the core now');

    w.later(MINUTE);
    const waking = await w.lifecycle.wake({ accountId: a, sandboxId: kept.id, runsForSessionId: null });
    assert.deepEqual([waking.state, waking.requestedAt.toISOString()], ['WAKING', at(w)], 'a wake is a new request, asked for now');
    const queued = await w.settle(kept.id);
    assert.deepEqual([queued.state, queued.queuedFrom, queued.stateDeadlineAt], ['QUEUED', 'WAKING', null]);
    assert.deepEqual([queued.purgeAt, queued.stopsAt, queued.hasRun], [null, null, true], 'a queued wake is not purged, and has no stop time');
    assert.deepEqual([queued.reservedPods, queued.reservedCpu, queued.reservedDiskGiB], [1, 1000, 10]);
    assert.ok(pvcOf(w, kept.id), 'its volume is kept, as a stopped sandbox\'s is');
    assert.deepEqual(podsOf(w, kept.id), []);
    assert.deepEqual(await w.history(kept.id), ['CREATED', 'STOPPED', 'WOKEN', 'QUEUED']);
    assert.equal(await db.managedSandboxRun.count({ where: { sandboxId: kept.id, endedAt: null } }), 0, 'no run is open while it waits');
    await assert.rejects(w.lifecycle.extend(a, kept.id, 30), (error: { getStatus?: () => number }) => error.getStatus?.() === 409, 'an extend is refused as for any sandbox that is not running');
    w.later(31 * 24 * 60 * MINUTE);
    assert.deepEqual(await w.lifecycle.purgeExpired(), [], 'and no purge takes it, 30 days on from its stop, however long it waits');
    w.later(-(31 * 24 * 60 * MINUTE));

    w.later(20 * SECOND);
    await w.stopped(b, other.id);
    w.later(3 * SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).moved, [kept.id]);
    const back = await w.row(kept.id);
    assert.deepEqual([back.state, back.queuedFrom, back.queuedMs], ['WAKING', null, 23 * SECOND]);
    assert.equal(back.stateDeadlineAt?.toISOString(), fresh(w, 'WAKING', back.imageSizeBytes));
    assert.deepEqual(podsOf(w, kept.id), [sandboxRunPodName(kept.id)]);
    w.later(10 * SECOND);
    const live = await w.settle(kept.id);
    assert.deepEqual([live.state, live.stopsAt?.toISOString()], ['RUNNING', at(w, live.ttlMinutes * MINUTE)]);
    const open = await db.managedSandboxRun.findMany({ where: { sandboxId: kept.id, endedAt: null } });
    assert.deepEqual(open.map((run) => run.startedAt.toISOString()), [at(w)], 'the new run starts when it runs: nothing is counted for the wait');
    assert.deepEqual(await w.history(kept.id), ['CREATED', 'STOPPED', 'WOKEN', 'QUEUED', 'QUEUE_ENDED STARTED 23000']);
  });
});
