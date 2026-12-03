/**
 * A create at the kept limit recycles (docs/sandbox-design.md §5, §6, §12.7; the owner's decision of 2026-12-04;
 * managed-sandbox-capacity.ts `recycleAtKeptLimit`, sandbox-lifecycle.ts `create`), over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle, a fake Kubernetes namespace and a clock the test
 * moves. The limit is 1000 in production; each case here sets a small one on its lifecycle.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-recycle.pg.spec.ts
 *
 *   (a) at the kept limit, a create purges the account's oldest stopped sandbox, by its last stop: its PVC is deleted
 *       with no Pod started, its row is PURGED with the reason RECYCLED and its disk given back, that is in its
 *       history and in Settings → Sandboxes' list, and the create succeeds and runs; a volume Kubernetes will not
 *       delete at once does not fail the create, and goes on the worker's next pass;
 *   (b) a running sandbox is never recycled, nor one stopping or waking: with a stopped one beside it the stopped one
 *       goes, and with none the create is refused SANDBOX_KEPT_LIMIT and nothing changes;
 *   (c) concurrent creates at the limit never leave more than the limit kept and never recycle one sandbox twice,
 *       beside a wake and a delete of the very sandboxes they would take;
 *   (d) a wake at the limit recycles nothing;
 *   (e) the production limit is 1000: a lifecycle given none keeps a sixth and a seventh sandbox and recycles
 *       nothing; and the running cap still refuses a third running sandbox, at the kept limit too, where the refusal
 *       recycles nothing.
 *
 * Each case has an environment of its own (deployment and namespace), and accounts of its own.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { ManagedSandbox, ManagedSandboxState, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import type { PersistentVolumeClaim } from './kube-client';
import { SANDBOX_KEPT_CAP, SANDBOX_RUNNING_CAP } from './managed-sandbox-capacity';
import { sandboxRunPodName, sandboxUnpackPodName } from './managed-sandbox-pods';
import { SandboxControl } from './sandbox-control';
import { SandboxLifecycle } from './sandbox-lifecycle';
import type { SandboxImageResolver } from './sandbox-registry';
import type { SandboxRuntime } from './sandbox-worker';

const URL = process.env.COORDINATOR_PG_URL;
const quiet = { warn: () => undefined, error: () => undefined, log: () => undefined };
const MINUTE = 60_000;

/** Every sandbox here starts from the profile's default image, which no registry is asked about. */
const noRegistry: SandboxImageResolver = {
  resolve: async (imageRef) => {
    throw new Error(`no registry in this spec: ${imageRef}`);
  },
};

/** The code of the refusal a promise rejects with. */
async function refusalCode(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    const body = (error as { getResponse?: () => { code?: string } }).getResponse?.();
    if (body?.code) return body.code;
    throw error;
  }
  throw new Error('expected a refusal');
}

test('a create at the kept limit recycles the oldest stopped sandbox', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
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

  /** An environment of the case's own: its deployment and namespace, its clock, and a lifecycle with `keptLimit`. */
  const environment = async (keptLimit?: number) => {
    const profile = testManagedRunnerProfile({ clusterKey: `sandbox-recycle-${randomUUID()}`, sandbox: true });
    profile.environmentId = `sbx-${randomUUID().slice(0, 8)}`;
    const sandbox = profile.sandbox!;
    const cluster = new FakeKubeCluster(sandbox.context.namespace);
    cluster.onExec = (exec) => {
      exec.stdout(JSON.stringify({ state: 'confined', probeTargets: sandbox.sandboxProbeTargets, breaches: [], commandsRunning: 0 }));
      exec.exit(0);
    };
    const clock = { now: new Date('2026-12-04T10:00:00.000Z') };
    const kube = cluster.sandboxClient({ username: sandbox.context.username });
    const lifecycleWith = (limit?: number) =>
      new SandboxLifecycle(db, kube, profile, noRegistry, { now: () => clock.now, log: quiet, ...(limit === undefined ? {} : { keptLimit: limit }) });
    const lifecycle = lifecycleWith(keptLimit);

    const account = async () => (await db.user.create({ data: { email: `sandbox-recycle-${randomUUID()}@example.invalid`, name: 'sandbox-recycle' } })).id;
    const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });
    const later = (ms: number) => {
      clock.now = new Date(clock.now.getTime() + ms);
    };
    const create = (accountId: string, by: SandboxLifecycle = lifecycle) =>
      by.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null });
    /** Steps until the sandbox is in `state`, at most `steps` of them. */
    const drive = async (id: string, state: ManagedSandboxState, steps = 8): Promise<ManagedSandbox> => {
      for (let i = 0; i < steps; i += 1) {
        const now = await row(id);
        if (now.state === state) return now;
        await lifecycle.advance(id);
      }
      const last = await row(id);
      assert.equal(last.state, state, `sandbox ${id} did not reach ${state}: ${last.state} ${last.failure ?? ''}`);
      return last;
    };
    /** A sandbox just created, brought to RUNNING: the unpack Pod's copy succeeds when it is asked for. */
    const bringUp = async (id: string): Promise<ManagedSandbox> => {
      await drive(id, 'UNPACKING');
      await lifecycle.advance(id);
      cluster.stopPod(sandboxUnpackPodName(id), 0);
      return drive(id, 'RUNNING');
    };
    const running = async (accountId: string) => bringUp((await create(accountId)).id);
    /** A sandbox that ran and was stopped, a minute after the one before it: its volume kept. */
    const stopped = async (accountId: string): Promise<ManagedSandbox> => {
      const made = await running(accountId);
      return stop(accountId, made.id);
    };
    const stop = async (accountId: string, id: string): Promise<ManagedSandbox> => {
      later(MINUTE);
      await lifecycle.stop(accountId, id, 'AGENT');
      return drive(id, 'STOPPED');
    };
    const pvcOf = (id: string) => cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', `sandbox-${id}`);
    /** The account's sandboxes as admission counts them, the volumes its sandboxes have, and what was recycled. */
    const census = async (accountId: string) => {
      const rows = await db.managedSandbox.findMany({
        where: { accountId },
        select: { id: true, state: true, purgeReason: true, hasRun: true, reservedDiskGiB: true, reservedPods: true, events: { where: { kind: 'PURGED' }, select: { purgeReason: true } } },
      });
      return {
        kept: rows.filter((r) => r.reservedDiskGiB > 0 && r.state !== 'PURGED' && !(r.state === 'FAILED' && !r.hasRun)).length,
        running: rows.filter((r) => r.reservedPods > 0).length,
        volumes: rows.filter((r) => pvcOf(r.id)).length,
        recycled: rows.filter((r) => r.purgeReason === 'RECYCLED').map((r) => r.id).sort(),
        /** Every purged sandbox with its PURGED lines of history: one each, whatever purged it. */
        purges: Object.fromEntries(rows.filter((r) => r.state === 'PURGED').map((r) => [r.id, r.events.map((e) => e.purgeReason)])),
      };
    };
    return { profile, cluster, lifecycle, lifecycleWith, clock, account, row, later, create, drive, bringUp, running, stopped, stop, pvcOf, census };
  };

  await t.test('(a) at the kept limit, a create purges the oldest stopped sandbox, deletes its PVC, and succeeds', async () => {
    const LIMIT = 3;
    const w = await environment(LIMIT);
    const accountId = await w.account();
    const first = await w.stopped(accountId);
    const second = await w.stopped(accountId);
    const third = await w.stopped(accountId);
    // The first made is woken and stopped again, so its last stop is the newest: the oldest stopped is the second.
    await w.lifecycle.wake({ accountId, sandboxId: first.id, runsForSessionId: null });
    await w.drive(first.id, 'RUNNING');
    await w.stop(accountId, first.id);
    assert.deepEqual(await w.census(accountId), { kept: LIMIT, running: 0, volumes: 3, recycled: [], purges: {} });

    w.later(MINUTE);
    const podsBefore = w.cluster.count('create', 'pods');
    const execsBefore = w.cluster.count('exec');
    const made = await w.create(accountId);
    assert.equal(made.state, 'RESOLVING', 'the create is admitted, not refused');

    const gone = await w.row(second.id);
    assert.deepEqual(
      [gone.state, gone.purgeReason, gone.purgedAt?.toISOString(), gone.reservedDiskGiB, gone.reservedPods, gone.stateDeadlineAt],
      ['PURGED', 'RECYCLED', w.clock.now.toISOString(), 0, 0, null],
      'the oldest by its last stop: PURGED, RECYCLED, its disk given back',
    );
    assert.equal(gone.stopReason, 'AGENT', 'its last stop is still what its row says');
    assert.equal(w.pvcOf(second.id), undefined, 'its PVC, and with it its RBD image (reclaimPolicy Delete), is deleted in the same call');
    assert.ok(w.cluster.calls.some((c) => c.op === 'delete' && c.kind === 'persistentvolumeclaims' && c.name === `sandbox-${second.id}`));
    assert.equal(w.cluster.count('create', 'pods'), podsBefore, 'no Pod was started to recycle it');
    assert.equal(w.cluster.count('exec'), execsBefore, 'and nothing ran in one');
    assert.ok(w.pvcOf(first.id) && w.pvcOf(third.id), 'the others keep their volumes');
    assert.deepEqual([(await w.row(first.id)).state, (await w.row(third.id)).state], ['STOPPED', 'STOPPED']);

    // Its history, and Settings → Sandboxes, which lists every sandbox the account has had with when and why it went.
    const control = new SandboxControl(db as unknown as PrismaService, { enabled: true, lifecycle: w.lifecycle } as unknown as SandboxRuntime);
    const caller = { accountId, runnerId: null };
    const history = await control.history(caller, second.id);
    assert.deepEqual(history.map((e) => [e.kind, e.stopReason, e.purgeReason]), [['CREATED', null, null], ['STOPPED', 'AGENT', null], ['PURGED', null, 'RECYCLED']]);
    assert.equal(history.at(-1)!.at, w.clock.now.toISOString());
    const listed = (await control.accountList(caller)).find((s) => s.id === second.id)!;
    assert.deepEqual([listed.state, listed.purgeReason, listed.purgedAt], ['PURGED', 'RECYCLED', w.clock.now.toISOString()]);
    assert.ok(!(await control.list(caller)).some((s) => s.id === second.id), 'a recycled sandbox leaves sandbox_list, as any purged one does');

    // The new sandbox runs, the account keeps exactly the limit, and the recycled one cannot be woken.
    assert.equal((await w.bringUp(made.id)).state, 'RUNNING');
    assert.deepEqual(await w.census(accountId), { kept: LIMIT, running: 1, volumes: LIMIT, recycled: [second.id], purges: { [second.id]: ['RECYCLED'] } });
    await assert.rejects(w.lifecycle.wake({ accountId, sandboxId: second.id, runsForSessionId: null }), (error: unknown) => {
      const body = (error as { getResponse(): { code: string; message: string } }).getResponse();
      assert.deepEqual([body.code, body.message], ['SANDBOX_NOT_WAKEABLE', `This sandbox was deleted on ${w.clock.now.toISOString().slice(0, 10)}.`]);
      return true;
    });

    // Another account at no limit is untouched by all of it.
    const other = await w.account();
    const theirs = await w.stopped(other);
    assert.deepEqual([(await w.row(theirs.id)).state, (await w.census(other)).recycled], ['STOPPED', []]);

    // Kubernetes does not delete the volume now: the create still succeeds, the row is PURGED and still holds its
    // disk, and the worker's next pass over what is due deletes the volume and gives the disk back.
    await w.stop(accountId, made.id);
    w.cluster.inject({ op: 'delete', kind: 'persistentvolumeclaims', mode: 'status', status: 500 });
    const next = await w.create(accountId);
    assert.equal(next.state, 'RESOLVING');
    const pending = await w.row(third.id);
    assert.deepEqual([pending.state, pending.purgeReason, pending.reservedDiskGiB > 0], ['PURGED', 'RECYCLED', true], 'the next oldest, its volume still to delete');
    assert.ok(w.pvcOf(third.id), 'the delete was refused');
    assert.ok((await w.lifecycle.due(50)).includes(third.id), 'it is the worker\'s to finish');
    await w.lifecycle.advance(third.id);
    assert.equal(w.pvcOf(third.id), undefined);
    assert.equal((await w.row(third.id)).reservedDiskGiB, 0);
    assert.deepEqual((await w.census(accountId)).purges, { [second.id]: ['RECYCLED'], [third.id]: ['RECYCLED'] });
  });

  await t.test('(b) a running sandbox is never recycled, nor one stopping or waking', async () => {
    const w = await environment(2);
    // One running and one stopped, at a limit of two: the stopped one goes, and the running one is as it was.
    const accountId = await w.account();
    const idle = await w.stopped(accountId);
    const busy = await w.running(accountId);
    const made = await w.create(accountId);
    assert.deepEqual([(await w.row(idle.id)).state, (await w.row(idle.id)).purgeReason], ['PURGED', 'RECYCLED']);
    const still = await w.row(busy.id);
    assert.deepEqual([still.state, still.purgeReason, still.reservedPods, still.reservedDiskGiB > 0], ['RUNNING', null, 1, true]);
    assert.ok(w.pvcOf(busy.id), 'its volume is there');
    assert.ok(w.cluster.object('pods', sandboxRunPodName(busy.id)), 'and so is its Pod');
    assert.ok(!w.cluster.calls.some((c) => c.op === 'delete' && (c.name === `sandbox-${busy.id}` || c.name === sandboxRunPodName(busy.id))), 'nothing of it was deleted');
    assert.equal(made.state, 'RESOLVING');

    // With no stopped sandbox, whatever state holds the compute: the create is refused, and nothing is purged.
    const one = w.lifecycleWith(1);
    const holding: Array<[string, (accountId: string) => Promise<ManagedSandbox>]> = [
      ['RESOLVING', (id) => w.create(id)],
      ['RUNNING', (id) => w.running(id)],
      ['STOPPING', async (id) => {
        const up = await w.running(id);
        return w.lifecycle.stop(id, up.id, 'AGENT');
      }],
      ['WAKING', async (id) => {
        const asleep = await w.stopped(id);
        return w.lifecycle.wake({ accountId: id, sandboxId: asleep.id, runsForSessionId: null });
      }],
    ];
    for (const [state, make] of holding) {
      const account = await w.account();
      const held = await make(account);
      assert.equal(held.state, state);
      const deletesBefore = w.cluster.count('delete', 'persistentvolumeclaims');
      assert.equal(await refusalCode(w.create(account, one)), 'SANDBOX_KEPT_LIMIT', state);
      const after = await w.row(held.id);
      assert.deepEqual([after.state, after.purgeReason, after.reservedPods], [state, null, 1], state);
      assert.ok(w.pvcOf(held.id) || state === 'RESOLVING', `${state}: its volume is there`);
      assert.equal(w.cluster.count('delete', 'persistentvolumeclaims'), deletesBefore, `${state}: no volume was deleted`);
      assert.deepEqual((await w.census(account)).purges, {}, state);
    }
  });

  await t.test('(c) concurrent creates at the limit never exceed it and never recycle one sandbox twice', async () => {
    const LIMIT = 4;
    const w = await environment(LIMIT);
    const accountId = await w.account();
    const byLastStop: string[] = [];
    for (let i = 0; i < LIMIT; i += 1) byLastStop.push((await w.stopped(accountId)).id);

    const taken: string[] = [];
    for (let round = 0; round < 3; round += 1) {
      w.later(MINUTE);
      const settled = await Promise.allSettled(Array.from({ length: 20 }, () => w.create(accountId)));
      const made = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value.id] : []));
      const refused = settled.flatMap((s) => (s.status === 'rejected' ? [(s.reason.getResponse?.() as { code?: string } | undefined)?.code ?? String(s.reason)] : []));
      assert.equal(made.length, SANDBOX_RUNNING_CAP, 'two are made: the running cap');
      assert.deepEqual(refused, Array(18).fill('SANDBOX_RUNNING_LIMIT'), 'no create is refused for the number kept');
      const census = await w.census(accountId);
      const now = census.recycled.filter((id) => !taken.includes(id));
      assert.deepEqual(now.sort(), byLastStop.slice(taken.length, taken.length + 2).sort(), `round ${round}: each create recycled one, the two oldest stopped`);
      taken.push(...now);
      assert.equal(census.kept, LIMIT, 'never more than the limit kept');
      assert.equal(census.volumes, LIMIT - made.length, 'the recycled ones\' volumes are deleted; the new ones\' are not made yet');
      assert.ok(Object.values(census.purges).every((lines) => lines.length === 1 && lines[0] === 'RECYCLED'), JSON.stringify(census.purges));
      // Both run before either is stopped: a stop moves the clock on, past the deadline of one still on its way.
      for (const id of made) await w.bringUp(id);
      for (const id of made) {
        await w.stop(accountId, id);
        byLastStop.push(id);
      }
      assert.deepEqual([(await w.census(accountId)).kept, (await w.census(accountId)).volumes], [LIMIT, LIMIT]);
    }
    assert.equal(new Set(taken).size, 6, 'six creates recycled six different sandboxes');
    assert.equal(w.cluster.calls.filter((c) => c.op === 'delete' && c.kind === 'persistentvolumeclaims').length, 6, 'and each volume was deleted once');

    // Beside a wake of the oldest stopped sandbox and a delete of the next: whichever comes first, a sandbox is
    // woken or recycled, never both; one is purged once, by the delete or by a create; and the limit holds whenever
    // it is looked at.
    const other = await w.account();
    const ids: string[] = [];
    for (let i = 0; i < LIMIT; i += 1) ids.push((await w.stopped(other)).id);
    w.later(MINUTE);
    let done = false;
    const seen: number[] = [];
    const watching = (async () => {
      while (!done) seen.push((await w.census(other)).kept);
    })();
    await Promise.allSettled([
      ...Array.from({ length: 10 }, () => w.create(other)),
      w.lifecycle.wake({ accountId: other, sandboxId: ids[0], runsForSessionId: null }),
      w.lifecycle.delete(other, ids[1], 'AGENT'),
      ...Array.from({ length: 10 }, () => w.create(other)),
    ]);
    done = true;
    await watching;
    const after = await w.census(other);
    assert.ok([...seen, after.kept].every((kept) => kept <= LIMIT), `kept, as it was seen: ${[...new Set(seen)].join(', ')}`);
    assert.ok(after.running <= SANDBOX_RUNNING_CAP);
    assert.ok(Object.values(after.purges).every((lines) => lines.length === 1), JSON.stringify(after.purges));
    const woken = await w.row(ids[0]);
    assert.ok(woken.state === 'WAKING' ? woken.purgeReason === null && w.pvcOf(woken.id) : woken.state === 'PURGED', `${woken.state} ${woken.purgeReason}`);
    assert.equal((await w.row(ids[1])).state, 'PURGED');
    for (const [id] of Object.entries(after.purges)) assert.equal(w.pvcOf(id), undefined, 'every purged sandbox\'s volume is deleted');
    assert.equal(await db.managedSandbox.count({ where: { accountId: other, state: 'PURGED', reservedPods: { gt: 0 } } }), 0, 'nothing holding compute was purged');
  });

  await t.test('(d) a wake at the limit recycles nothing', async () => {
    const LIMIT = 3;
    const w = await environment(LIMIT);
    const accountId = await w.account();
    const ids: string[] = [];
    for (let i = 0; i < LIMIT; i += 1) ids.push((await w.stopped(accountId)).id);
    const deletesBefore = w.cluster.count('delete', 'persistentvolumeclaims');

    // The newest stopped, then the oldest: each wakes on its own volume, and every sandbox is still the account's.
    for (const id of [ids[2], ids[0]]) {
      const woken = await w.lifecycle.wake({ accountId, sandboxId: id, runsForSessionId: null });
      assert.equal(woken.state, 'WAKING');
      assert.equal((await w.drive(id, 'RUNNING')).state, 'RUNNING');
      assert.deepEqual(await w.census(accountId).then((c) => [c.kept, c.volumes, c.recycled, c.purges]), [LIMIT, LIMIT, [], {}]);
    }
    assert.equal((await w.row(ids[1])).state, 'STOPPED', 'the one left stopped is not purged to make room for a wake');
    assert.equal(w.cluster.count('delete', 'persistentvolumeclaims'), deletesBefore, 'no volume was deleted');

    // A wake past the running cap is refused as before, and still recycles nothing.
    assert.equal(await refusalCode(w.lifecycle.wake({ accountId, sandboxId: ids[1], runsForSessionId: null })), 'SANDBOX_RUNNING_LIMIT');
    assert.deepEqual(await w.census(accountId).then((c) => [c.kept, c.volumes, c.recycled, c.purges]), [LIMIT, LIMIT, [], {}]);
  });

  await t.test('(e) the production limit is 1000, and the running cap still refuses a third running sandbox', async () => {
    assert.equal(SANDBOX_KEPT_CAP, 1000);
    assert.equal(SANDBOX_RUNNING_CAP, 2);

    // A lifecycle given no limit is held to 1000: with five kept, where the cap once was, a sixth and a seventh are
    // created, and nothing is refused or recycled.
    const w = await environment();
    const accountId = await w.account();
    for (let i = 0; i < 5; i += 1) await w.stopped(accountId);
    const sixth = await w.create(accountId);
    const seventh = await w.create(accountId);
    assert.deepEqual([sixth.state, seventh.state], ['RESOLVING', 'RESOLVING']);
    assert.deepEqual(await w.census(accountId).then((c) => [c.kept, c.running, c.recycled, c.purges]), [7, 2, [], {}]);

    // The third running one is refused, with the running ones listed, as before.
    await assert.rejects(w.create(accountId), (error: unknown) => {
      const body = (error as { getResponse(): { code: string; message: string; sandboxes: { id: string }[] } }).getResponse();
      assert.equal(body.code, 'SANDBOX_RUNNING_LIMIT');
      assert.match(body.message, /at most 2 sandboxes at once, and 2 are running/);
      assert.deepEqual(body.sandboxes.map((s) => s.id).sort(), [sixth.id, seventh.id].sort());
      return true;
    });

    // At the kept limit too: the running cap answers first, and a refused create recycles nothing.
    const atLimit = w.lifecycleWith(7);
    const deletesBefore = w.cluster.count('delete', 'persistentvolumeclaims');
    assert.equal(await refusalCode(w.create(accountId, atLimit)), 'SANDBOX_RUNNING_LIMIT');
    assert.deepEqual(await w.census(accountId).then((c) => [c.kept, c.running, c.recycled, c.purges]), [7, 2, [], {}]);
    assert.equal(w.cluster.count('delete', 'persistentvolumeclaims'), deletesBefore);
    // A wake past the cap is refused the same way.
    const asleep = await db.managedSandbox.findFirstOrThrow({ where: { accountId, state: 'STOPPED' } });
    assert.equal(await refusalCode(atLimit.wake({ accountId, sandboxId: asleep.id, runsForSessionId: null })), 'SANDBOX_RUNNING_LIMIT');
  });
});
