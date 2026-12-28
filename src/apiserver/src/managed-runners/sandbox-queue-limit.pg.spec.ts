/**
 * The no-room queue's limit, cancelling and the cap (docs/sandbox-design.md §16.4, acceptance §12.15 and §16.10), over
 * a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle and sweep, a fake Kubernetes
 * namespace whose ResourceQuota refuses by size, and a clock the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-queue-limit.pg.spec.ts
 *
 *   (1) no limit (S35): a create and a wake queued for 3 hours are still QUEUED with a null `stateDeadlineAt`, and
 *       start when room frees; nothing writes TIMED_OUT;
 *   (1b) a row queued before migration 2223 loses its deadline, and a profile naming `sandbox.deadlines.queuedSeconds`
 *       is refused in §16.4's words;
 *   (2) the wait is summed over every time one request was queued, and a second entry has no deadline either;
 *   (3) stop, delete, the end of its session, the account disabled, the account's own switch and the deployment's each
 *       take a sandbox out of the queue with the records those have today, releasing its reservation and writing
 *       QUEUE_ENDED (CANCELLED);
 *   (3b) a queued wake with a preview keeps its place after its session's failed turn, and leaves for a deliberate end;
 *   (4) a request that cannot fit ends on the second refusal with no other Pod in the namespace, 30 seconds or more
 *       after the first, and not on the first, not sooner, and not while another Pod is there; a create ends FAILED
 *       with its reservation released and no PVC left, a wake ends STOPPED with its PVC kept;
 *   (5) with no per-account running cap, creates and wakes past two are accepted and queued against a full quota;
 *       twenty concurrent creates from one account against a full quota are all admitted and queued;
 *   (6) a queued sandbox is never the one recycled at the kept limit.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { ManagedSandbox, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { QUEUE_MINUTE as MINUTE, QUEUE_SECOND as SECOND, queueSpecDatabase, queueWorld, type QueueWorld } from '../test-support/sandbox-queue-world';
import { POSTGRES, PREVIEW_ENDS_WITH, PREVIEW_OUTLIVES, previewRoute, sandboxWorld } from '../test-support/sandbox-world';
import type { PersistentVolumeClaim } from './kube-client';
import { parseManagedRunnerProfile } from './managed-runner-profile';
import { sandboxRunPodName, sandboxUnpackPodName } from './managed-sandbox-pods';
import { SANDBOX_KEEP_DAYS, SandboxLifecycle } from './sandbox-lifecycle';
import { SANDBOX_CANNOT_FIT_FAILURE } from './sandbox-queue';

const URL = process.env.COORDINATOR_PG_URL;
const DAY = 86_400_000;
const quiet = { warn: () => undefined, error: () => undefined, log: () => undefined };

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

test('the sandbox queue: no limit, cancelling, cannot fit and the cap', { skip: !URL, concurrency: 1, timeout: 900_000 }, async (t) => {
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

  await t.test('(1) no limit: a create and a wake queued for 3 hours are still QUEUED with no deadline, and start when room frees', async () => {
    const w = await queueWorld(db);
    const [x, a, k, c] = [await w.account(), await w.account(), await w.account(), await w.account()];
    const asleep = await kept(w, k);
    w.quota({ 'requests.cpu': '500m' });
    const holder = await w.made(x);
    const refused = await w.made(a);
    assert.deepEqual([refused.state, refused.queuedFrom, refused.queueCause], ['QUEUED', 'UNPACKING', 'QUOTA']);
    w.later(SECOND);
    const waking = await w.lifecycle.wake({ accountId: k, sandboxId: asleep.id, runsForSessionId: null });
    w.later(SECOND);
    const atCall = await w.ask(c);
    assert.deepEqual([waking.state, waking.queuedFrom, atCall.state, atCall.queuedFrom], ['QUEUED', 'WAKING', 'QUEUED', 'RESOLVING'], 'queued at the call, behind one no larger');
    assert.deepEqual([waking.queueCause, atCall.queueCause], ['BEHIND', 'BEHIND']);
    const ids = [refused.id, waking.id, atCall.id];
    for (const id of ids) assert.equal((await w.row(id)).stateDeadlineAt, null, 'a queued row has no deadline (S35)');

    // Three hours of the worker's polls, a pass every 30 seconds, and never any room: past the 30 minutes that used to
    // end them, nothing ends them.
    const start = w.clock.now.getTime();
    const outcomes = new Set<string>();
    while (w.clock.now.getTime() < start + 3 * 60 * MINUTE) {
      w.later(30 * SECOND);
      outcomes.add((await poll(w)).outcome);
    }
    assert.deepEqual(await w.states(...ids), ['QUEUED', 'QUEUED', 'QUEUED'], 'still waiting after 3 hours');
    assert.ok(outcomes.has('passed'), `passes were made all along: ${[...outcomes].join(', ')}`);
    for (const id of ids) {
      const row = await w.row(id);
      assert.deepEqual([row.stateDeadlineAt, row.failure, row.reservedPods], [null, null, 1], 'no deadline, no failure, its place kept');
    }
    assert.ok(pvcOf(w, refused.id), 'the create keeps the volume it made');

    // Room: the holder stops and the quota is raised by hand. Each starts, and its history says how long it waited.
    await w.stopped(x, holder.id);
    w.quota({ 'requests.cpu': '2000m' });
    for (let i = 0; i < 20 && (await w.states(...ids)).some((state) => state !== 'RUNNING'); i += 1) {
      w.later(30 * SECOND);
      await poll(w);
      for (const id of ids) {
        const unpack = w.cluster.object('pods', sandboxUnpackPodName(id)) as { status?: { phase?: string } } | undefined;
        if (unpack && unpack.status?.phase !== 'Succeeded') w.cluster.stopPod(sandboxUnpackPodName(id), 0);
      }
    }
    assert.deepEqual(await w.states(...ids), ['RUNNING', 'RUNNING', 'RUNNING'], 'each starts once room frees');
    for (const id of ids) {
      const row = await w.row(id);
      const lines = await w.history(id);
      const ended = lines.filter((line) => line.startsWith('QUEUE_ENDED'));
      assert.deepEqual(ended, [`QUEUE_ENDED STARTED ${row.queuedMs}`], `${id}: one QUEUE_ENDED, STARTED`);
      assert.ok(row.queuedMs > 3 * 60 * MINUTE, 'it waited more than 3 hours');
      assert.equal(lines.filter((line) => line === 'QUEUED').length, 1);
    }
    assert.equal(await db.managedSandboxEvent.count({ where: { sandboxId: { in: ids }, queueOutcome: 'TIMED_OUT' } }), 0, 'nothing writes TIMED_OUT');
  });

  await t.test('(1b) a row queued before migration 2223 loses its 30-minute deadline, and a profile that names the limit is refused', async () => {
    const w = await queueWorld(db);
    const [x, a] = [await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '666m' });
    await w.made(x);
    const queued = await w.made(a);
    // As 2215 left it: queued with the old limit, 30 minutes on, and no cause.
    await db.managedSandbox.update({ where: { id: queued.id }, data: { stateDeadlineAt: new Date(w.clock.now.getTime() + 30 * MINUTE), queueCause: null } });
    const sql = new Client({ connectionString: URL! });
    await sql.connect();
    try {
      await sql.query(readFileSync(path.resolve(__dirname, '../../prisma/migrations/2223_managed_sandbox_queue_cause/migration.sql'), 'utf8'));
    } finally {
      await sql.end();
    }
    assert.equal((await w.row(queued.id)).stateDeadlineAt, null, 'the migration clears it, so it never ends at its old 30 minutes');
    w.later(31 * MINUTE);
    for (let i = 0; i < 3; i += 1) await poll(w);
    assert.equal((await w.row(queued.id)).state, 'QUEUED');

    const profile = structuredClone(w.profile) as unknown as { sandbox: { deadlines: Record<string, unknown> } };
    profile.sandbox.deadlines.queuedSeconds = 1800;
    const parsed = parseManagedRunnerProfile(profile);
    assert.equal(parsed.ok, false);
    assert.ok(!parsed.ok && parsed.problems.includes('sandbox.deadlines.queuedSeconds was removed on 2026-12-05 (S35): a queued sandbox waits until room frees or it is stopped.'),
      JSON.stringify(!parsed.ok && parsed.problems));
  });

  await t.test('(2) the wait is summed over every entry, and a second entry has no deadline either', async () => {
    const w = await queueWorld(db);
    const [x, a, z] = [await w.account(), await w.account(), await w.account()];
    w.quota({ 'requests.cpu': '666m' });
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
    const other = await w.made(z);
    assert.equal(other.state, 'RUNNING');
    w.later(MINUTE);
    await w.lifecycle.advance(queued.id);
    const again = await w.row(queued.id);
    assert.deepEqual([again.state, again.queuedFrom, again.queuedMs, again.stateDeadlineAt], ['QUEUED', 'STARTING', waited, null]);

    // An hour later the other stops, and it starts: its wait is both entries together.
    w.later(60 * MINUTE);
    await w.stopped(z, other.id);
    w.later(3 * SECOND);
    await poll(w);
    const ran = await w.drive(queued.id, 'RUNNING');
    assert.equal(ran.queuedMs, waited + 60 * MINUTE + 3 * SECOND, 'the first wait, and the second from its entry to the pass that gave it room');
    assert.deepEqual(await w.history(queued.id), ['CREATED', 'QUEUED', `QUEUE_ENDED STARTED ${ran.queuedMs}`], 'one QUEUED line, and the whole wait');
  });

  await t.test('(3) stop, delete, session end, the account disabled and both switches take a sandbox out of the queue', async () => {
    const w = await queueWorld(db);
    const off = await sandboxWorld(db, { sameDeploymentAs: w, enabled: false });
    const x = await w.account();
    const accounts = { stopCreate: await w.account(), stopWake: await w.account(), deleteCreate: await w.account(), deleteWake: await w.account(),
      session: await w.account(), disabled: await w.account(), settings: await w.account(), deployment: await w.account() };
    const asleep = { stopWake: await kept(w, accounts.stopWake), deleteWake: await kept(w, accounts.deleteWake) };
    w.quota({ 'requests.cpu': '500m' });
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

    // sandbox_stop: a queued create is CANCELLED with nothing kept; a queued wake is STOPPED with its volume.
    await w.lifecycle.stop(accounts.stopCreate, q.stopCreate.id, 'AGENT');
    let row = await left('stopCreate', [`QUEUE_ENDED CANCELLED ${waitedBy('stopCreate')}`, 'STOPPED']);
    assert.deepEqual([row.state, row.stopReason, row.failure], ['CANCELLED', 'AGENT', null]);
    await w.settle(row.id);
    await w.lifecycle.advance(row.id);
    assert.deepEqual([pvcOf(w, row.id), (await w.row(row.id)).reservedDiskGiB], [undefined, 0], 'nothing kept');

    await w.lifecycle.stop(accounts.stopWake, q.stopWake.id, 'OWNER');
    await w.drive(q.stopWake.id, 'STOPPED');
    row = await left('stopWake', [`QUEUE_ENDED CANCELLED ${waitedBy('stopWake')}`, 'STOPPED']);
    assert.deepEqual([row.state, row.stopReason, row.failure, row.reservedDiskGiB], ['STOPPED', 'OWNER', null, 10]);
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
      row = await left(key, [`QUEUE_ENDED CANCELLED ${waitedBy(key)}`, 'STOPPED']);
      assert.deepEqual([row.state, row.stopReason, row.failure], ['CANCELLED', reason, null]);
    }
    assert.equal((await w.row(q.deployment.id)).state, 'QUEUED', 'the last one is still queued');

    // The deployment's switch off: an apiserver built with it off sweeps.
    assert.deepEqual((await off.sweepNow()).stopped.filter((s) => s.id === q.deployment.id), [{ id: q.deployment.id, reason: 'SWITCHED_OFF' }]);
    row = await left('deployment', [`QUEUE_ENDED CANCELLED ${waitedBy('deployment')}`, 'STOPPED']);
    assert.deepEqual([row.state, row.stopReason, row.failure], ['CANCELLED', 'SWITCHED_OFF', null]);
    assert.equal(await db.managedSandbox.count({ where: { deploymentId: w.deploymentId, state: 'QUEUED' } }), 0);
  });

  await t.test("(3b) a queued wake with a preview keeps its place after a failed turn, and leaves for each deliberate end", async () => {
    const w = await queueWorld(db);
    const cases = [
      ...Object.entries(PREVIEW_OUTLIVES).flatMap(([how, data]) => [
        { what: how, data, preview: 'live', stops: false },
        { what: `${how}, its preview revoked`, data, preview: 'revoked', stops: true },
        { what: `${how}, no preview`, data, preview: 'none', stops: true },
      ]),
      ...Object.entries(PREVIEW_ENDS_WITH).map(([how, data]) => ({ what: how, data, preview: 'live', stops: true })),
    ];
    const asleep: Array<{ accountId: string; id: string }> = [];
    for (const { preview } of cases) {
      const accountId = await w.account();
      const { id } = await kept(w, accountId);
      if (preview !== 'none') await previewRoute(db, id, preview === 'revoked');
      asleep.push({ accountId, id });
    }
    w.quota({ 'requests.cpu': '500m' });
    await w.made(await w.account());
    for (const [i, { what, data }] of cases.entries()) {
      const sessionId = await w.session(asleep[i].accountId);
      await w.lifecycle.wake({ accountId: asleep[i].accountId, sandboxId: asleep[i].id, runsForSessionId: sessionId });
      if ((await w.row(asleep[i].id)).state === 'WAKING') await w.lifecycle.advance(asleep[i].id);
      assert.equal((await w.row(asleep[i].id)).state, 'QUEUED', what);
      await db.session.update({ where: { id: sessionId }, data });
    }
    const swept = new Map((await w.sweepNow()).stopped.map((s) => [s.id, s.reason]));
    for (const [i, { what, stops }] of cases.entries()) {
      assert.equal(swept.get(asleep[i].id), stops ? 'SESSION_ENDED' : undefined, what);
      if (!stops) assert.equal((await w.row(asleep[i].id)).state, 'QUEUED', `${what}: still queued`);
    }
  });

  await t.test('(4) cannot fit: ended on the second lone refusal 30 seconds on, not on the first, not sooner, not beside another Pod', async () => {
    const w = await queueWorld(db);
    const [y, a, k, d] = [await w.account(), await w.account(), await w.account(), await w.account()];
    const spare = await kept(w, d);
    const asleep = await kept(w, k);
    w.quota({ 'requests.cpu': '1333m' });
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
    assert.deepEqual(held(failed), [0, 0, 0, 40], 'its compute is given back at once');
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
    // The wake at 4 cores grew its disk to 40 GiB before its Pod was refused (S26): the volume keeps that size.
    assert.deepEqual([held(stopped), pvcOf(w, waking.id)?.spec.resources?.requests?.storage], [[0, 0, 0, 40], '40Gi'], 'still stopped, its files kept');
    assert.deepEqual((await w.history(waking.id)).slice(-3), ['QUEUED', 'QUEUE_ENDED CANNOT_FIT 30000', 'STOPPED']);
  });

  await t.test('(5) no per-account running cap: creates and wakes past two are accepted and queued; twenty at once all queue', async () => {
    const w = await queueWorld(db);
    const [x, a, b] = [await w.account(), await w.account(), await w.account()];
    const asleep = await kept(w, a);
    const running = await w.made(a);
    w.quota({ 'requests.cpu': '1333m' });
    await w.made(x);
    const queued = await w.made(a);
    assert.deepEqual([running.state, queued.state], ['RUNNING', 'QUEUED'], 'one running and one queued');

    const third = await w.made(a);
    assert.equal(third.state, 'QUEUED', 'a third create is accepted and queued');
    const woken = await w.lifecycle.wake({ accountId: a, sandboxId: asleep.id, runsForSessionId: null });
    assert.equal(woken.state, 'QUEUED', 'a wake past two is accepted and queued');
    assert.equal(await db.managedSandbox.count({ where: { accountId: a, reservedPods: { gt: 0 } } }), 4);

    // Twenty creates at once from one account, against a quota with no room: all twenty are admitted and queued.
    const asked = await Promise.allSettled(Array.from({ length: 20 }, () => w.ask(b)));
    const taken = asked.filter((result): result is PromiseFulfilledResult<ManagedSandbox> => result.status === 'fulfilled').map((result) => result.value);
    assert.equal(taken.length, 20, 'all twenty concurrent creates are admitted');
    for (const row of taken) await w.settle(row.id);
    assert.deepEqual(await w.states(...taken.map((row) => row.id)), Array(20).fill('QUEUED'));
    assert.equal(await db.managedSandbox.count({ where: { accountId: b, reservedPods: { gt: 0 } } }), 20);
  });

  await t.test('(6) a queued sandbox is not recycled at the kept limit', async () => {
    const w = await queueWorld(db);
    const [x, a, b] = [await w.account(), await w.account(), await w.account()];
    const keeping = (limit: number) => new SandboxLifecycle(db, w.kube, w.profile, { resolve: async () => POSTGRES }, { now: () => w.clock.now, log: quiet, keptLimit: limit });
    const create = (by: SandboxLifecycle, accountId: string) =>
      by.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, imageRef: 'postgres:17' });
    const stoppedOne = await kept(w, a);
    w.quota({ 'requests.cpu': '500m' });
    await w.made(x);
    const queued = await w.made(a);
    assert.equal(queued.state, 'QUEUED');

    // Two kept, the limit 2: the create recycles the stopped one, older or not, and never the queued one.
    w.later(MINUTE);
    const made = await create(keeping(2), a);
    assert.deepEqual([(await w.row(stoppedOne.id)).state, (await w.row(stoppedOne.id)).purgeReason], ['PURGED', 'RECYCLED']);
    assert.deepEqual([(await w.row(queued.id)).state, (await w.row(queued.id)).reservedDiskGiB], ['QUEUED', 10], 'the queued sandbox keeps its place and its disk');
    assert.equal(made.accountId, a);

    // An account whose only kept sandbox is queued: nothing can be recycled, and the queued one is left as it is.
    const only = await w.made(b);
    assert.equal(only.state, 'QUEUED');
    assert.equal((await refusal(create(keeping(1), b))).code, 'SANDBOX_KEPT_LIMIT');
    assert.deepEqual([(await w.row(only.id)).state, (await w.row(only.id)).purgeReason], ['QUEUED', null]);
  });
});
