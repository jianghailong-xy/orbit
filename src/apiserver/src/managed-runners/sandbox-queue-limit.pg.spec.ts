/**
 * The no-room queue's limit, cancelling and the cap (docs/sandbox-design.md §16.4, acceptance §12.15 and §16.10), over
 * a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle and sweep, a fake Kubernetes
 * namespace whose ResourceQuota refuses by size, and a clock the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-queue-limit.pg.spec.ts
 *
 *   (1) at 30 minutes, and not a second before, a queued create is FAILED with SANDBOX_NO_CAPACITY, its reservation
 *       released and no PVC left, and a queued wake is STOPPED with NO_CAPACITY, its PVC kept and a purge date 30 days
 *       on; the worker's own pass ends them, with a queue pass every 30 seconds in between;
 *   (2) the 30 minutes are counted in all: a second entry into the queue does not start the clock again;
 *   (3) stop, delete, the end of its session, the account disabled, the account's own switch and the deployment's each
 *       take a sandbox out of the queue with the records those have today, releasing its reservation and writing
 *       QUEUE_ENDED (CANCELLED);
 *   (4) a request that cannot fit ends on the second refusal with no other Pod in the namespace, 30 seconds or more
 *       after the first, and not on the first, not sooner, and not while another Pod is there; a wake ends STOPPED;
 *   (5) one running and one queued refuse the account's third create and a wake with SANDBOX_RUNNING_LIMIT, listing
 *       both with their states; twenty concurrent creates against a full quota leave at most 2 queued or running;
 *   (6) a queued sandbox is never the one recycled at the kept limit.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ManagedSandbox, PrismaClient } from '@prisma/client';

import { QUEUE_LIMIT_MS, QUEUE_MINUTE as MINUTE, QUEUE_SECOND as SECOND, queueSpecDatabase, queueWorld, type QueueWorld } from '../test-support/sandbox-queue-world';
import { POSTGRES, sandboxWorld } from '../test-support/sandbox-world';
import type { PersistentVolumeClaim } from './kube-client';
import { sandboxRunPodName, sandboxUnpackPodName } from './managed-sandbox-pods';
import { SANDBOX_KEEP_DAYS, SandboxLifecycle } from './sandbox-lifecycle';
import { SANDBOX_CANNOT_FIT_FAILURE } from './sandbox-queue';

const URL = process.env.COORDINATOR_PG_URL;
const DAY = 86_400_000;
const quiet = { warn: () => undefined, error: () => undefined, log: () => undefined };
const NO_CAPACITY = 'SANDBOX_NO_CAPACITY: Orbit Cloud had no room for this sandbox for 30 minutes. Nothing was stopped to make room.';

interface Refusal { code: string; message: string; sandboxes?: Array<{ id: string; state: string }> }
/** The body of the refusal a promise rejects with. */
async function refusal(work: Promise<unknown>): Promise<Refusal> {
  try {
    await work;
  } catch (error) {
    const body = (error as { getResponse?: () => Refusal }).getResponse?.();
    if (body?.code) return body;
    throw error;
  }
  throw new Error('expected a refusal');
}

test('the sandbox queue: its limit, cancelling and the cap', { skip: !URL, concurrency: 1, timeout: 900_000 }, async (t) => {
  const db: PrismaClient = await queueSpecDatabase(t, URL!);
  const at = (w: QueueWorld, ms = 0) => new Date(w.clock.now.getTime() + ms).toISOString();
  const pvcOf = (w: QueueWorld, id: string) => w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', `sandbox-${id}`);
  const podsOf = (w: QueueWorld, id: string) => [sandboxUnpackPodName(id), sandboxRunPodName(id)].filter((name) => w.cluster.object('pods', name) !== undefined);
  const held = (row: ManagedSandbox) => [row.reservedPods, row.reservedCpu, row.reservedMemoryMiB, row.reservedDiskGiB];
  /** One poll of the worker: a queue pass if one is due, then a step of every sandbox with one to take. */
  const poll = async (w: QueueWorld) => {
    const pass = await w.lifecycle.queuePass();
    for (const id of await w.lifecycle.due(100)) await w.lifecycle.advance(id);
    return pass;
  };
  /** A sandbox of the account that has run and is stopped: one to wake. */
  const kept = async (w: QueueWorld, accountId: string) => w.stopped(accountId, (await w.made(accountId)).id);

  await t.test('(1) at 30 minutes a create is FAILED with no PVC and a wake is STOPPED with its PVC, by the worker\'s own pass', async () => {
    const w = await queueWorld(db);
    const [x, a, k, c] = [await w.account(), await w.account(), await w.account(), await w.account()];
    const asleep = await kept(w, k);
    w.quota({ 'requests.cpu': '1' });
    await w.made(x);
    const start = w.clock.now.getTime();
    const refused = await w.made(a);
    assert.deepEqual([refused.state, refused.queuedFrom], ['QUEUED', 'UNPACKING']);
    w.later(SECOND);
    const waking = await w.lifecycle.wake({ accountId: k, sandboxId: asleep.id, runsForSessionId: null });
    w.later(SECOND);
    const atCall = await w.ask(c);
    assert.deepEqual([waking.state, waking.queuedFrom, atCall.state, atCall.queuedFrom], ['QUEUED', 'WAKING', 'QUEUED', 'RESOLVING'], 'queued at the call, behind one no larger');
    const ids = [refused.id, waking.id, atCall.id];
    for (const id of ids) assert.equal((await w.row(id)).stateDeadlineAt!.getTime() - (await w.row(id)).queuedAt!.getTime(), QUEUE_LIMIT_MS);

    // Half an hour of the worker's polls, a pass every 30 seconds, and never any room.
    const outcomes = new Set<string>();
    while (w.clock.now.getTime() + 30 * SECOND < start + QUEUE_LIMIT_MS) {
      w.later(30 * SECOND);
      outcomes.add((await poll(w)).outcome);
    }
    assert.deepEqual(await w.states(...ids), ['QUEUED', 'QUEUED', 'QUEUED'], 'still waiting half a minute before the limit');
    assert.ok(outcomes.has('passed') && outcomes.has('no-room'), `passes were made all along: ${[...outcomes].join(', ')}`);
    w.later(start + QUEUE_LIMIT_MS - SECOND - w.clock.now.getTime());
    await poll(w);
    assert.deepEqual(await w.states(...ids), ['QUEUED', 'QUEUED', 'QUEUED'], 'and a second before the first one\'s');

    w.later(SECOND);
    await poll(w);
    assert.deepEqual(await w.states(...ids), ['FAILED', 'QUEUED', 'QUEUED'], 'each at its own 30 minutes');
    w.later(SECOND);
    await poll(w);
    assert.deepEqual(await w.states(...ids), ['FAILED', 'STOPPED', 'QUEUED']);
    w.later(SECOND);
    await poll(w);
    await poll(w);
    const [failed, stopped, never] = await Promise.all(ids.map((id) => w.row(id)));

    assert.deepEqual([failed.state, failed.failure, failed.stopReason, failed.hasRun], ['FAILED', NO_CAPACITY, null, false]);
    assert.deepEqual(held(failed), [0, 0, 0, 0], 'its reservation is released');
    assert.equal(pvcOf(w, failed.id), undefined, 'the volume it made is deleted');
    assert.deepEqual(podsOf(w, failed.id), []);
    assert.deepEqual(await w.history(failed.id), ['CREATED', 'QUEUED', 'QUEUE_ENDED TIMED_OUT 1800000', 'FAILED']);
    assert.deepEqual([never.state, never.failure, held(never)], ['FAILED', NO_CAPACITY, [0, 0, 0, 0]]);
    assert.equal(w.asked('persistentvolumeclaims').includes(`sandbox-${never.id}`), false, 'queued at the call, it never had a volume');
    assert.deepEqual(await w.history(never.id), ['CREATED', 'QUEUED', 'QUEUE_ENDED TIMED_OUT 1800000', 'FAILED']);

    assert.deepEqual([stopped.state, stopped.stopReason, stopped.failure], ['STOPPED', 'NO_CAPACITY', NO_CAPACITY]);
    assert.deepEqual(held(stopped), [0, 0, 0, 1], 'compute given back, the disk kept');
    assert.ok(pvcOf(w, stopped.id), 'a wake keeps its volume');
    assert.equal(stopped.purgeAt?.getTime(), stopped.stoppedAt!.getTime() + SANDBOX_KEEP_DAYS * DAY, 'with a purge date 30 days on');
    assert.deepEqual([stopped.queuedFrom, stopped.queuedAt, stopped.stateDeadlineAt, stopped.podName], [null, null, null, null]);
    assert.deepEqual(await w.history(stopped.id), ['CREATED', 'STOPPED', 'WOKEN', 'QUEUED', 'QUEUE_ENDED TIMED_OUT 1800000', 'STOPPED']);
    assert.deepEqual((await w.lifecycle.due(100)).filter((id) => ids.includes(id)), [], 'nothing is left for the worker to do with them');
    // Its place under the cap is free again: the same account may ask at once.
    assert.equal((await w.ask(a)).accountId, a);
  });

  await t.test('(2) the 30 minutes are counted in all: a second entry does not start the clock again', async () => {
    const w = await queueWorld(db);
    const [x, a, z] = [await w.account(), await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '1' });
    const holder = await w.made(x);
    const queued = await w.made(a);
    assert.equal(queued.state, 'QUEUED');
    w.later(10 * MINUTE);
    await w.stopped(x, holder.id);
    w.later(3 * SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).moved, [queued.id]);
    const waited = 10 * MINUTE + 3 * SECOND;
    assert.equal((await w.row(queued.id)).queuedMs, waited);

    // Its unpack ends; another account's sandbox takes the core before its run Pod is asked for.
    await w.lifecycle.advance(queued.id);
    w.cluster.stopPod(sandboxUnpackPodName(queued.id), 0);
    await w.drive(queued.id, 'STARTING');
    assert.equal((await w.made(z)).state, 'RUNNING');
    w.later(MINUTE);
    await w.lifecycle.advance(queued.id);
    const again = await w.row(queued.id);
    assert.deepEqual([again.state, again.queuedFrom, again.queuedMs], ['QUEUED', 'STARTING', waited]);
    assert.equal(again.stateDeadlineAt?.toISOString(), at(w, QUEUE_LIMIT_MS - waited), 'what is left of its 30 minutes');

    w.later(QUEUE_LIMIT_MS - waited - SECOND);
    await poll(w);
    assert.equal((await w.row(queued.id)).state, 'QUEUED', 'a second before 30 minutes in the queue in all');
    w.later(SECOND);
    await poll(w);
    await poll(w);
    const failed = await w.row(queued.id);
    assert.deepEqual([failed.state, failed.failure, failed.queuedMs], ['FAILED', NO_CAPACITY, QUEUE_LIMIT_MS]);
    assert.equal(pvcOf(w, queued.id), undefined, 'its volume, the image on it, is deleted: it never ran');
    assert.deepEqual(await w.history(queued.id), ['CREATED', 'QUEUED', 'QUEUE_ENDED TIMED_OUT 1800000', 'FAILED'], 'one QUEUED line, and the whole wait');
  });

  await t.test('(3) stop, delete, session end, the account disabled and both switches take a sandbox out of the queue', async () => {
    const w = await queueWorld(db);
    const off = await sandboxWorld(db, { sameDeploymentAs: w, enabled: false });
    const x = await w.account();
    const accounts = { stopCreate: await w.account(), stopWake: await w.account(), deleteCreate: await w.account(), deleteWake: await w.account(),
      session: await w.account(), disabled: await w.account(), settings: await w.account(), deployment: await w.account() };
    const asleep = { stopWake: await kept(w, accounts.stopWake), deleteWake: await kept(w, accounts.deleteWake) };
    w.quota({ 'requests.cpu': '1' });
    await w.made(x);

    // Eight queued sandboxes: the first refused its Pod and holding its volume, the others queued at the call behind it.
    const q: Record<keyof typeof accounts, ManagedSandbox> = {} as never;
    const sessions: Partial<Record<keyof typeof accounts, string>> = {};
    for (const key of Object.keys(accounts) as Array<keyof typeof accounts>) {
      w.later(SECOND);
      if (key === 'stopWake' || key === 'deleteWake') {
        q[key] = await w.lifecycle.wake({ accountId: accounts[key], sandboxId: asleep[key].id, runsForSessionId: null });
      } else {
        const sessionId = key === 'stopCreate' || key === 'deleteCreate' ? null : await w.session(accounts[key]);
        if (sessionId) sessions[key] = sessionId;
        q[key] = await w.made(accounts[key], { createdBySessionId: sessionId, runsForSessionId: sessionId });
      }
      assert.equal(q[key].state, 'QUEUED', key);
    }
    assert.ok(pvcOf(w, q.stopCreate.id), 'the first has the volume it made');
    w.later(MINUTE);
    /** Out of the queue: nothing of the queue left on the row, its compute given back, a pass made due, and the history's lines. */
    const left = async (key: keyof typeof accounts, history: string[]) => {
      const row = await w.row(q[key].id);
      assert.deepEqual([row.queuedFrom, row.queuedAt, row.reservedPods, row.reservedCpu], [null, null, 0, 0], `${key}: its place is released`);
      assert.deepEqual((await w.history(row.id)).slice(-history.length), history, key);
      assert.ok((await w.queueRow())!.retryAt.getTime() <= w.clock.now.getTime() + 3 * SECOND, `${key}: the release made a pass due`);
      return row;
    };
    const waitedBy = (key: keyof typeof accounts) => w.clock.now.getTime() - q[key].queuedAt!.getTime();

    // sandbox_stop: a queued create is FAILED with nothing kept; a queued wake is STOPPED with its volume.
    await w.lifecycle.stop(accounts.stopCreate, q.stopCreate.id, 'AGENT');
    let row = await left('stopCreate', [`QUEUE_ENDED CANCELLED ${waitedBy('stopCreate')}`, 'FAILED']);
    assert.deepEqual([row.state, row.failure], ['FAILED', 'QUEUED: stopped (AGENT) before it first ran.']);
    await w.settle(row.id);
    await w.lifecycle.advance(row.id);
    assert.deepEqual([pvcOf(w, row.id), (await w.row(row.id)).reservedDiskGiB], [undefined, 0], 'nothing kept');

    await w.lifecycle.stop(accounts.stopWake, q.stopWake.id, 'OWNER');
    await w.drive(q.stopWake.id, 'STOPPED');
    row = await left('stopWake', [`QUEUE_ENDED CANCELLED ${waitedBy('stopWake')}`, 'STOPPED']);
    assert.deepEqual([row.state, row.stopReason, row.failure, row.reservedDiskGiB], ['STOPPED', 'OWNER', null, 1]);
    assert.ok(pvcOf(w, row.id), 'its volume is kept');
    assert.equal(row.purgeAt?.getTime(), row.stoppedAt!.getTime() + SANDBOX_KEEP_DAYS * DAY);

    // sandbox_delete: PURGED, its volume deleted.
    for (const key of ['deleteCreate', 'deleteWake'] as const) {
      await w.lifecycle.delete(accounts[key], q[key].id, 'AGENT');
      row = await left(key, [`QUEUE_ENDED CANCELLED ${waitedBy(key)}`, 'PURGED']);
      assert.deepEqual([row.state, row.purgeReason], ['PURGED', 'AGENT']);
      await w.lifecycle.advance(row.id);
      assert.deepEqual([pvcOf(w, row.id), (await w.row(row.id)).reservedDiskGiB], [undefined, 0], key);
    }

    // The sweep: its session ended, its account disabled, its account's own switch off.
    await db.session.update({ where: { id: sessions.session! }, data: { completedAt: new Date() } });
    await db.user.update({ where: { id: accounts.disabled }, data: { disabledAt: new Date() } });
    await db.user.update({ where: { id: accounts.settings }, data: { preferences: { sandboxesEnabled: false } } });
    const swept = (await w.sweepNow()).stopped;
    assert.deepEqual(
      swept.map((s) => `${s.id} ${s.reason}`).sort(),
      [`${q.session.id} SESSION_ENDED`, `${q.disabled.id} ACCOUNT_DISABLED`, `${q.settings.id} TURNED_OFF_IN_SETTINGS`].sort());
    for (const [key, reason] of [['session', 'SESSION_ENDED'], ['disabled', 'ACCOUNT_DISABLED'], ['settings', 'TURNED_OFF_IN_SETTINGS']] as const) {
      row = await left(key, [`QUEUE_ENDED CANCELLED ${waitedBy(key)}`, 'FAILED']);
      assert.deepEqual([row.state, row.failure], ['FAILED', `QUEUED: stopped (${reason}) before it first ran.`]);
    }
    assert.equal((await w.row(q.deployment.id)).state, 'QUEUED', 'the last one is still queued');

    // The deployment's switch off: an apiserver built with it off sweeps.
    assert.deepEqual((await off.sweepNow()).stopped.filter((s) => s.id === q.deployment.id), [{ id: q.deployment.id, reason: 'SWITCHED_OFF' }]);
    row = await left('deployment', [`QUEUE_ENDED CANCELLED ${waitedBy('deployment')}`, 'FAILED']);
    assert.deepEqual([row.state, row.failure], ['FAILED', 'QUEUED: stopped (SWITCHED_OFF) before it first ran.']);
    assert.equal(await db.managedSandbox.count({ where: { deploymentId: w.deploymentId, state: 'QUEUED' } }), 0);
  });

  await t.test('(4) cannot fit: ended on the second lone refusal 30 seconds on, not on the first, not sooner, not beside another Pod', async () => {
    const w = await queueWorld(db);
    const [y, a, k, d] = [await w.account(), await w.account(), await w.account(), await w.account()];
    const spare = await kept(w, d);
    const asleep = await kept(w, k);
    w.quota({ 'requests.cpu': '2' });
    const other = await w.made(y);
    const large = await w.made(a, { cpuMillis: 4000 });
    assert.deepEqual([large.state, large.queuedFrom, large.queueEmptyRefusedAt], ['QUEUED', 'UNPACKING', null], 'refused beside another Pod: that says nothing about its size');
    w.later(30 * SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).tried, [large.id]);
    assert.deepEqual([(await w.row(large.id)).state, (await w.row(large.id)).queueEmptyRefusedAt], ['QUEUED', null], 'and again beside it');

    // The other sandbox stops. The first refusal with the namespace empty is noted, and ends nothing.
    await w.stopped(y, other.id);
    w.later(3 * SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).tried, [large.id]);
    const noted = await w.row(large.id);
    assert.deepEqual([noted.state, noted.queueEmptyRefusedAt?.toISOString()], ['QUEUED', at(w)], 'the first lone refusal may be the quota counting a Pod that has just gone');

    // A pass 4 seconds later (a delete made it due): refused alone again, but too soon to say it cannot fit.
    w.later(SECOND);
    await w.lifecycle.delete(d, spare.id, 'OWNER');
    await w.lifecycle.advance(spare.id);
    w.later(3 * SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).tried, [large.id]);
    assert.deepEqual([(await w.row(large.id)).state, (await w.row(large.id)).queueEmptyRefusedAt?.toISOString()], ['QUEUED', noted.queueEmptyRefusedAt!.toISOString()]);

    // 30 seconds after the first: it cannot fit, and ends at once, long before the queue's limit.
    w.later(26 * SECOND);
    assert.equal((await w.lifecycle.queuePass()).outcome, 'not-due');
    w.later(4 * SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).tried, [large.id]);
    const failed = await w.row(large.id);
    assert.deepEqual([failed.state, failed.failure], ['FAILED', SANDBOX_CANNOT_FIT_FAILURE]);
    assert.equal(failed.failure, 'SANDBOX_NO_CAPACITY: Orbit Cloud has no room for a sandbox of this size, even with nothing else running. Ask for less cpu.');
    assert.deepEqual(held(failed), [0, 0, 0, 1], 'its compute is given back at once');
    const waited = w.clock.now.getTime() - large.queuedAt!.getTime();
    assert.ok(waited < 2 * MINUTE);
    assert.deepEqual(await w.history(large.id), ['CREATED', 'QUEUED', `QUEUE_ENDED CANNOT_FIT ${waited}`, 'FAILED']);
    await w.settle(large.id);
    await w.lifecycle.advance(large.id);
    assert.deepEqual([pvcOf(w, large.id), held(await w.row(large.id))], [undefined, [0, 0, 0, 0]], 'and its disk with its volume, on the worker\'s next step');

    // A wake at a size that cannot fit: the enqueuing refusal is the first lone one, the pass 30 seconds on the second.
    const waking = await w.lifecycle.wake({ accountId: k, sandboxId: asleep.id, runsForSessionId: null, cpuMillis: 4000 });
    const queued = await w.settle(waking.id);
    assert.deepEqual([queued.state, queued.queuedFrom, queued.queueEmptyRefusedAt?.toISOString()], ['QUEUED', 'WAKING', at(w)]);
    w.later(30 * SECOND);
    assert.deepEqual((await w.lifecycle.queuePass()).tried, [waking.id]);
    const stopped = await w.row(waking.id);
    assert.deepEqual([stopped.state, stopped.stopReason, stopped.failure], ['STOPPED', 'NO_CAPACITY', SANDBOX_CANNOT_FIT_FAILURE]);
    assert.deepEqual([held(stopped), pvcOf(w, waking.id) !== undefined], [[0, 0, 0, 1], true], 'still stopped, its files kept');
    assert.deepEqual((await w.history(waking.id)).slice(-3), ['QUEUED', 'QUEUE_ENDED CANNOT_FIT 30000', 'STOPPED']);
  });

  await t.test('(5) a queued sandbox counts toward the running cap: a third create and a wake are refused at once; twenty at once leave 2', async () => {
    const w = await queueWorld(db);
    const [x, a, b] = [await w.account(), await w.account(), await w.account()];
    const asleep = await kept(w, a);
    const running = await w.made(a);
    w.quota({ 'requests.cpu': '2' });
    await w.made(x);
    const queued = await w.made(a);
    assert.deepEqual([running.state, queued.state], ['RUNNING', 'QUEUED'], 'one running and one queued');

    const third = await refusal(w.ask(a));
    assert.equal(third.code, 'SANDBOX_RUNNING_LIMIT');
    assert.equal(third.message, 'An account runs at most 2 sandboxes at once, and 2 are running or queued. Stop one first.');
    assert.deepEqual(third.sandboxes!.map((s) => `${s.id} ${s.state}`).sort(), [`${running.id} RUNNING`, `${queued.id} QUEUED`].sort(), 'both are listed with their states');
    const woken = await refusal(w.lifecycle.wake({ accountId: a, sandboxId: asleep.id, runsForSessionId: null }));
    assert.deepEqual([woken.code, woken.message], ['SANDBOX_RUNNING_LIMIT', third.message]);
    assert.deepEqual([(await w.row(asleep.id)).state, await db.managedSandbox.count({ where: { accountId: a } })], ['STOPPED', 3], 'a refusal writes nothing');

    // The queued one stopped, its place is free: the next create is taken (and queued in its turn).
    await w.lifecycle.stop(a, queued.id, 'AGENT');
    assert.equal((await w.made(a)).state, 'QUEUED');

    // Twenty creates at once from one account, against a quota with no room: two hold a place, eighteen are refused.
    const asked = await Promise.allSettled(Array.from({ length: 20 }, () => w.ask(b)));
    const taken = asked.filter((result): result is PromiseFulfilledResult<ManagedSandbox> => result.status === 'fulfilled').map((result) => result.value);
    assert.equal(taken.length, 2, 'twenty concurrent creates never pass the running cap');
    for (const result of asked) {
      if (result.status === 'rejected') assert.equal((result.reason as { getResponse(): Refusal }).getResponse().code, 'SANDBOX_RUNNING_LIMIT');
    }
    for (const row of taken) await w.settle(row.id);
    assert.deepEqual(await w.states(...taken.map((row) => row.id)), ['QUEUED', 'QUEUED']);
    assert.equal(await db.managedSandbox.count({ where: { accountId: b, reservedPods: { gt: 0 } } }), 2, 'at most 2 queued or running');
    const more = await Promise.allSettled(Array.from({ length: 20 }, () => w.ask(b)));
    assert.equal(more.filter((result) => result.status === 'fulfilled').length, 0, 'and while they wait, every further create is refused');
    assert.equal(await db.managedSandbox.count({ where: { accountId: b } }), 2);
  });

  await t.test('(6) a queued sandbox is not recycled at the kept limit', async () => {
    const w = await queueWorld(db);
    const [x, a, b] = [await w.account(), await w.account(), await w.account()];
    const keeping = (limit: number) => new SandboxLifecycle(db, w.kube, w.profile, { resolve: async () => POSTGRES }, { now: () => w.clock.now, log: quiet, keptLimit: limit });
    const create = (by: SandboxLifecycle, accountId: string) =>
      by.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17', diskGiB: 1 });
    const stoppedOne = await kept(w, a);
    w.quota({ 'requests.cpu': '1' });
    await w.made(x);
    const queued = await w.made(a);
    assert.equal(queued.state, 'QUEUED');

    // Two kept, the limit 2: the create recycles the stopped one, older or not, and never the queued one.
    w.later(MINUTE);
    const made = await create(keeping(2), a);
    assert.deepEqual([(await w.row(stoppedOne.id)).state, (await w.row(stoppedOne.id)).purgeReason], ['PURGED', 'RECYCLED']);
    assert.deepEqual([(await w.row(queued.id)).state, (await w.row(queued.id)).reservedDiskGiB], ['QUEUED', 1], 'the queued sandbox keeps its place and its disk');
    assert.equal(made.accountId, a);

    // An account whose only kept sandbox is queued: nothing can be recycled, and the queued one is left as it is.
    const only = await w.made(b);
    assert.equal(only.state, 'QUEUED');
    assert.equal((await refusal(create(keeping(1), b))).code, 'SANDBOX_KEPT_LIMIT');
    assert.deepEqual([(await w.row(only.id)).state, (await w.row(only.id)).purgeReason], ['QUEUED', null]);
  });
});
