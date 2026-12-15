/**
 * The no-room queue's retries (docs/sandbox-design.md §16.3, acceptance §12.15 and §16.10), over a real PostgreSQL
 * that `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle and sweep, a fake Kubernetes namespace whose
 * ResourceQuota refuses by size and whose API server sends every Pod through the real sandbox admission, and a clock
 * the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-queue-retry.pg.spec.ts
 *
 *   (1) each kind of release makes a pass due 3 seconds on, in the transaction that releases: a stop reaching STOPPED,
 *       a failure, a delete, a purge and a recycle; a time already sooner is kept, and a release that rolls back
 *       changes nothing;
 *   (2) a pass is not made before it is due, sets the next one 30 seconds on when it begins, and that pass finds room
 *       no Orbit event announced;
 *   (3) two workers on one database make one pass at a time, and start each queued sandbox once, in order;
 *   (4) a holder killed after making a Pod and before moving the row: no other apiserver passes while its lease is
 *       live; when the lease runs out the next pass finds the Pod under the row's name, asks for nothing, and moves
 *       the row; the killed holder's late answer moves nothing;
 *   (5) the webhook admits the Pod of a queued row's `queuedFrom` and no other, and the sweep keeps that Pod.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';

import { QUEUE_MINUTE as MINUTE, QUEUE_SECOND as SECOND, queueSpecDatabase, queueWorld, type QueueWorld } from '../test-support/sandbox-queue-world';
import { POSTGRES } from '../test-support/sandbox-world';
import { KubeApiError, type Pod } from './kube-client';
import { releaseSandboxCompute } from './managed-sandbox-capacity';
import { buildSandboxRunPod, buildSandboxUnpackPod, sandboxRunPodName, sandboxUnpackPodName } from './managed-sandbox-pods';
import { SandboxLifecycle } from './sandbox-lifecycle';
import { SANDBOX_QUEUE_LEASE_MS, SANDBOX_QUEUE_PASS_EVERY_MS, SANDBOX_QUEUE_RELEASE_RETRY_MS } from './sandbox-queue';

const URL = process.env.COORDINATOR_PG_URL;
const quiet = { warn: () => undefined, error: () => undefined, log: () => undefined };

test('the sandbox queue: retries, the pass lease and a handover', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const db: PrismaClient = await queueSpecDatabase(t, URL!);
  const at = (w: QueueWorld, ms = 0) => new Date(w.clock.now.getTime() + ms).toISOString();
  const retryAt = async (w: QueueWorld) => (await w.queueRow())?.retryAt.toISOString();

  await t.test('(1) a stop, a failure, a delete, a purge and a recycle each make a pass due 3 seconds on, in their own transaction', async () => {
    assert.deepEqual([SANDBOX_QUEUE_RELEASE_RETRY_MS, SANDBOX_QUEUE_PASS_EVERY_MS, SANDBOX_QUEUE_LEASE_MS], [3_000, 30_000, 60_000]);
    const w = await queueWorld(db);
    const a = await w.account();
    assert.equal(await w.queueRow(), null, 'no sandbox has released anything yet');
    /** Push the due time out, so the next release is seen to bring it forward. */
    const putOff = () => db.managedSandboxQueue.update({ where: { deploymentId: w.deploymentId }, data: { retryAt: new Date(w.clock.now.getTime() + 10 * MINUTE) } });

    // A stop reaching STOPPED gives back its compute.
    const one = await w.made(a);
    await w.lifecycle.stop(a, one.id, 'AGENT');
    assert.equal(await w.queueRow(), null, 'STOPPING has released nothing');
    w.later(7 * SECOND);
    await w.drive(one.id, 'STOPPED');
    assert.equal(await retryAt(w), at(w, 3 * SECOND), 'a stop reaching STOPPED');

    // A failure before the first run gives back its compute at once, and its disk when its volume is deleted. A fault
    // reason fails it; a deliberate one (AGENT) would cancel it instead (S37).
    await putOff();
    w.later(MINUTE);
    const two = await w.ask(a);
    await w.drive(two.id, 'UNPACKING');
    await w.lifecycle.stop(a, two.id, 'NETWORK_UNCONFINED');
    assert.equal((await w.row(two.id)).state, 'FAILED');
    assert.equal(await retryAt(w), at(w, 3 * SECOND), 'a failure');
    await putOff();
    w.later(SECOND);
    await w.settle(two.id);
    await w.lifecycle.advance(two.id);
    assert.equal((await w.row(two.id)).reservedDiskGiB, 0);
    assert.equal(await retryAt(w), at(w, 3 * SECOND), 'and the failed sandbox\'s volume going');

    // A delete purges, and its disk is given back when its volume is deleted.
    await putOff();
    w.later(MINUTE);
    await w.lifecycle.delete(a, one.id, 'OWNER');
    await w.lifecycle.advance(one.id);
    assert.deepEqual([(await w.row(one.id)).state, (await w.row(one.id)).reservedDiskGiB], ['PURGED', 0]);
    assert.equal(await retryAt(w), at(w, 3 * SECOND), 'a delete');

    // A purge, 30 days after a stop.
    const three = await w.made(a);
    await w.stopped(a, three.id);
    w.later(31 * 24 * 60 * MINUTE);
    await putOff();
    assert.deepEqual(await w.lifecycle.purgeExpired(), [three.id]);
    await w.lifecycle.advance(three.id);
    assert.equal(await retryAt(w), at(w, 3 * SECOND), 'a purge');

    // A recycle at the kept limit: the create purges the oldest stopped sandbox, and its volume goes on the next step.
    const b = await w.account();
    const keeping = new SandboxLifecycle(db, w.kube, w.profile, { resolve: async () => POSTGRES }, { now: () => w.clock.now, log: quiet, keptLimit: 1 });
    const old = await w.made(b);
    await w.stopped(b, old.id);
    await putOff();
    w.later(MINUTE);
    await keeping.create({ accountId: b, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });
    assert.deepEqual([(await w.row(old.id)).state, (await w.row(old.id)).purgeReason], ['PURGED', 'RECYCLED']);
    await w.lifecycle.advance(old.id);
    assert.equal((await w.row(old.id)).reservedDiskGiB, 0);
    assert.equal(await retryAt(w), at(w, 3 * SECOND), 'a recycle');

    // A time already sooner is kept; and the due time is written in the release's own transaction, or not at all.
    const four = await w.made(a);
    const soon = new Date(w.clock.now.getTime() + SECOND);
    await db.managedSandboxQueue.update({ where: { deploymentId: w.deploymentId }, data: { retryAt: soon } });
    await w.stopped(a, four.id);
    assert.equal(await retryAt(w), soon.toISOString(), 'a pass due sooner is not put off by a release');
    const five = await w.made(a);
    await putOff();
    const far = await retryAt(w);
    await db.managedSandbox.update({ where: { id: five.id }, data: { state: 'STOPPED' } });
    await assert.rejects(db.$transaction(async (tx) => {
      assert.equal(await releaseSandboxCompute(tx, five.id, w.clock.now), true, 'released inside the transaction');
      assert.equal((await tx.managedSandboxQueue.findUniqueOrThrow({ where: { deploymentId: w.deploymentId } })).retryAt.toISOString(), at(w, 3 * SECOND));
      throw new Error('the release does not commit');
    }), /does not commit/);
    assert.deepEqual([(await w.row(five.id)).reservedPods, await retryAt(w)], [1, far], 'rolled back together: the reservation is held and no pass was made due');
  });

  await t.test('(2) the 30-second pass finds room no event announced', async () => {
    const w = await queueWorld(db);
    const [x, a] = [await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '666m' });
    await w.made(x);
    const queued = await w.made(a);
    assert.equal(queued.state, 'QUEUED');
    assert.equal(await retryAt(w), at(w, 30 * SECOND), 'joining the queue makes a pass due 30 seconds on');
    assert.deepEqual([(await w.lifecycle.queuePass()).outcome, w.asked('pods').filter((name) => name === sandboxUnpackPodName(queued.id)).length], ['not-due', 1]);

    // Still no room: the pass asks once, and sets the next one 30 seconds on when it begins.
    w.later(30 * SECOND);
    const refused = await w.lifecycle.queuePass();
    assert.deepEqual([refused.outcome, refused.tried, refused.moved], ['passed', [queued.id], []]);
    assert.equal(await retryAt(w), at(w, 30 * SECOND));
    assert.deepEqual([(await w.queueRow())?.passLeaseUntil, (await w.queueRow())?.passBy], [null, null], 'the lease is cleared when the pass ends');

    // The operator raises the quota. Nothing in Orbit says so; the next pass finds it.
    w.quota({ 'requests.cpu': '1333m' });
    w.later(29 * SECOND);
    assert.equal((await w.lifecycle.queuePass()).outcome, 'not-due');
    assert.equal((await w.row(queued.id)).state, 'QUEUED');
    w.later(SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).moved, [queued.id]);
    assert.equal((await w.settle(queued.id)).state, 'RUNNING');
    assert.equal((await w.lifecycle.queuePass()).outcome, 'idle', 'with nothing queued a pass reads once and does nothing');
  });

  await t.test('(3) two workers on one database make one pass at a time and start each sandbox once, in order', async () => {
    const w = await queueWorld(db);
    const second = await queueWorld(db, { sameDeploymentAs: w });
    const [x, a, b, c] = [await w.account(), await w.account(), await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '1500m' });
    const holder = await w.made(x, { cpuMillis: 3000 });
    const ids: string[] = [];
    for (const accountId of [a, b, c]) {
      w.later(SECOND);
      ids.push((await w.made(accountId)).id);
    }
    assert.deepEqual(await w.states(...ids), ['QUEUED', 'QUEUED', 'QUEUED']);
    await w.stopped(x, holder.id);
    w.later(3 * SECOND);

    // Both apiservers' workers, poll after poll: a pass if one is due, then a step of every sandbox, at the same moment.
    const passes: string[][] = [];
    for (let poll = 0; poll < 20 && (await w.states(...ids)).some((state) => state !== 'RUNNING'); poll += 1) {
      const made = await Promise.all([w.lifecycle.queuePass(), second.lifecycle.queuePass()]);
      passes.push(made.map((pass) => pass.outcome));
      assert.ok(made.filter((pass) => pass.outcome === 'passed').length <= 1, `two passes at once: ${JSON.stringify(made)}`);
      await Promise.all([w, second].flatMap((world) => ids.map((id) => world.lifecycle.advance(id))));
      for (const id of ids) {
        const unpack = w.cluster.object<Pod>('pods', sandboxUnpackPodName(id));
        if (unpack && unpack.status?.phase !== 'Succeeded') w.cluster.stopPod(sandboxUnpackPodName(id), 0);
      }
      w.later(5 * SECOND);
    }
    assert.deepEqual(await w.states(...ids), ['RUNNING', 'RUNNING', 'RUNNING']);
    assert.deepEqual(passes[0].slice().sort(), ['not-due', 'passed'], 'of two workers at the same moment, one took the lease');
    const runs = await Promise.all(ids.map((id) => db.managedSandboxRun.findMany({ where: { sandboxId: id } })));
    assert.deepEqual(runs.map((list) => list.length), [1, 1, 1], 'each sandbox started once');
    const started = runs.map((list) => list[0].startedAt.getTime());
    assert.ok(started[0] <= started[1] && started[1] <= started[2], `in the order asked: ${started.join(', ')}`);
    for (const id of ids) {
      const lines = await w.history(id);
      assert.deepEqual([lines.filter((line) => line === 'QUEUED').length, lines.filter((line) => line.startsWith('QUEUE_ENDED STARTED')).length], [1, 1], lines.join(', '));
      assert.ok(w.cluster.object('pods', sandboxRunPodName(id)), 'its one run Pod');
    }
  });

  await t.test('(4) a holder killed after making a Pod: the lease runs out, and the next pass finds the Pod and moves the row', async () => {
    const w = await queueWorld(db);
    const second = await queueWorld(db, { sameDeploymentAs: w });
    const [x, a] = [await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '666m' });
    const holder = await w.made(x);
    const queued = await w.made(a);
    await w.stopped(x, holder.id);
    w.later(3 * SECOND);

    // The first apiserver makes the Pod and is killed before it hears the answer: its pass never goes on.
    const create = w.kube.pods.create;
    let podMade!: () => void;
    const made = new Promise<void>((resolve) => { podMade = resolve; });
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    w.kube.pods.create = async (pod, options) => {
      const stored = await create(pod, options);
      podMade();
      await answered;
      return stored;
    };
    const killed = w.lifecycle.queuePass();
    await made;
    const leased = await w.queueRow();
    assert.equal(leased?.passLeaseUntil?.toISOString(), at(w, 60 * SECOND), 'it holds the lease for 60 seconds');
    assert.ok(leased?.passBy);
    assert.ok(w.cluster.object('pods', sandboxUnpackPodName(queued.id)), 'the Pod is made');
    assert.equal((await w.row(queued.id)).state, 'QUEUED', 'and the row has not moved');

    // A pass is due again 30 seconds on, but the lease is live: no other apiserver tries the queue.
    w.later(31 * SECOND);
    assert.equal((await second.lifecycle.queuePass()).outcome, 'not-due');
    assert.equal((await w.row(queued.id)).state, 'QUEUED');
    w.later(28 * SECOND);
    assert.equal((await second.lifecycle.queuePass()).outcome, 'not-due', 'a second before the lease runs out');

    // The lease runs out. The next pass asks for the same name, finds the Pod there, and moves the row.
    w.later(SECOND);
    const calls = w.cluster.calls.length;
    const next = await second.lifecycle.queuePass();
    assert.deepEqual([next.outcome, next.tried, next.moved], ['passed', [queued.id], [queued.id]]);
    assert.deepEqual(w.asked('pods', calls), [], 'nothing more was asked of Kubernetes: the Pod was there');
    const moved = await w.row(queued.id);
    assert.deepEqual([moved.state, moved.queuedMs], ['UNPACKING', 63 * SECOND]);
    assert.notEqual((await w.queueRow())?.passBy, leased?.passBy);

    // The killed holder's answer arrives after all: its compare-and-set finds the row moved, and nothing changes.
    answer();
    const late = await killed;
    assert.deepEqual(late.moved, [], 'the row moved once');
    assert.deepEqual([(await w.row(queued.id)).state, (await w.row(queued.id)).queuedMs], ['UNPACKING', 63 * SECOND]);
    assert.ok(w.cluster.object('pods', sandboxUnpackPodName(queued.id)), 'and its Pod is left to it');
    w.kube.pods.create = create;
    assert.equal((await second.settle(queued.id)).state, 'RUNNING');
    assert.deepEqual(await w.history(queued.id), ['CREATED', 'QUEUED', 'QUEUE_ENDED STARTED 63000']);
  });

  await t.test('(5) the webhook admits the Pod a queued row expects and no other, and the sweep keeps it', async () => {
    const w = await queueWorld(db);
    const [x, a, b] = [await w.account(), await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '666m' });
    const holder = await w.made(x);
    const queued = await w.made(a);
    w.later(SECOND);
    const atCall = await w.ask(b);
    assert.deepEqual([queued.queuedFrom, atCall.queuedFrom], ['UNPACKING', 'RESOLVING']);
    w.quota(null);
    const denied = (work: Promise<unknown>, code: string) =>
      assert.rejects(work, (error: unknown) => error instanceof KubeApiError && error.status === 403 && error.message.includes(code), code);

    // The real admission, as the API server calls it: only the Pod of the state the row left.
    await denied(w.kube.pods.create(buildSandboxRunPod(queued, w.sandbox)), 'NOT_EXPECTED_NOW');
    // One queued at the call has asked for nothing and expects no Pod yet; its Pods are drawn here with the other's image.
    const drawn = { ...queued, id: atCall.id, pvcName: atCall.pvcName };
    await denied(w.kube.pods.create(buildSandboxUnpackPod(drawn, w.sandbox)), 'NOT_EXPECTED_NOW');
    await denied(w.kube.pods.create(buildSandboxRunPod(drawn, w.sandbox)), 'NOT_EXPECTED_NOW');
    await w.kube.pods.create(buildSandboxUnpackPod(queued, w.sandbox));
    assert.ok(w.cluster.object('pods', sandboxUnpackPodName(queued.id)), 'the unpack Pod of a row queued from UNPACKING is admitted');

    // The row is still QUEUED, as after a holder's death. Sweeps for 20 minutes leave its Pod: it is not an orphan.
    for (let minute = 0; minute < 20; minute += 1) {
      w.later(MINUTE);
      assert.deepEqual((await w.sweepNow()).orphanPodsDeleted, []);
    }
    assert.equal((await w.row(queued.id)).state, 'QUEUED');
    assert.ok(w.cluster.object('pods', sandboxUnpackPodName(queued.id)), 'the sweep kept the queued row\'s Pod');
    assert.ok(w.cluster.object('pods', sandboxRunPodName(holder.id)));
  });
});
