/**
 * Sandbox admission, reservations and account caps (docs/sandbox-design.md §5, §6, §12.7;
 * managed-sandbox-capacity.ts), over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-sandbox-capacity.pg.spec.ts
 *
 *   (1) a sandbox holds its own size, and Orbit keeps no pool for the sandboxes: no capacity row is written, and the
 *       one migration 2111 deleted is not made again;
 *   (2) there is no per-account running cap: a third and further running or queued sandboxes are admitted, creates
 *       and wakes alike;
 *   (3) a sixth kept one is not refused: the kept limit is 1000, and a create at the limit (a small one, set by the
 *       case) recycles the account's oldest stopped sandbox, by its last stop, in the create's transaction, and
 *       never one that holds compute;
 *   (4) the size refusals are these and no others: a cpu that is no positive number of half cores, a cpu above the
 *       administrators' largest, and an older runner's memory or disk that is not what the cpu gives (all 400);
 *       nothing is written, and no refusal names a total;
 *   (5) twenty concurrent creates for one account never pass the kept limit and never recycle one
 *       sandbox twice, nor do creates, wakes and stops at once;
 *   (6) each half of a reservation is released exactly once on each path;
 *   (7) memory follows CPU at the profile's memoryGiBPerCore: the default create is 1 core and 4 GiB, 4 cores are
 *       16 GiB, another ratio gives another memory, and a wake with a new cpu resizes the memory with it; an older
 *       runner's memory is accepted when it is the derived one and refused otherwise; and so does the disk, at
 *       diskGiBPerCore: 1 core is 128 GiB, 4 cores are 512 GiB; a wake with more CPU grows the volume to what that CPU
 *       gives and holds the extra disk in its own transaction, and a wake with the same or less CPU never shrinks it;
 *   (8) the administrators' "Largest sandbox (CPU cores)" (`sandbox_deployment_setting`): 16 cores with no row; a
 *       change holds from the next create and the next wake, read in their own transactions; cleared, any cpu is
 *       admitted.
 *
 * No Kubernetes is involved: the states the lifecycle would set are set by the test, and a recycled sandbox's volume
 * is the lifecycle's to delete (sandbox-recycle.pg.spec.ts). Whether the cluster has room is the namespace's
 * ResourceQuota's to say (sandbox-lifecycle.pg.spec.ts (9)). Each case has accounts of its own.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { ManagedSandboxState, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import {
  createSandbox,
  inSandboxAccount,
  releaseSandboxCompute,
  releaseSandboxDisk,
  SANDBOX_EPHEMERAL_MIB,
  SANDBOX_KEPT_CAP,
  sandboxSizes,
  wakeSandbox,
  type NewSandbox,
} from './managed-sandbox-capacity';

const URL = process.env.COORDINATOR_PG_URL;
/** The size of a sandbox that asks for none: 1 core, and the 4 GiB of memory and 10 GiB of disk that follow it. */
const SANDBOX_SIZE_DEFAULTS = sandboxSizes(undefined).defaults;

interface Refusal {
  code: string;
  message: string;
  sandboxes?: { id: string; purpose: string | null; state: string; purgeAt: string | null }[];
  dimension?: string;
  largestCpu?: number;
  /** The HTTP status the refusal is answered with. */
  status: number;
}

/** The body of the refusal a promise rejects with. */
async function refusal(work: Promise<unknown>): Promise<Refusal> {
  try {
    await work;
  } catch (error) {
    const body = (error as { getResponse?: () => unknown }).getResponse?.();
    if (body) return { ...(body as Refusal), status: (error as { getStatus: () => number }).getStatus() };
    throw error;
  }
  throw new Error('expected a refusal');
}

test('sandbox admission: per-sandbox reservations and the account caps, with no pool', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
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

  /** The rows of managed_runner_capacity for the sandbox namespace: none, ever (§5, migration 2111). */
  const sandboxPoolRows = async () =>
    Number((await sql.query(`SELECT count(*) AS n FROM managed_runner_capacity WHERE namespace = 'orbit-cloud-sandboxes'`)).rows[0].n);

  /** An environment of this case's own: its profile and its accounts. */
  const environment = async () => {
    const profile = testManagedRunnerProfile({ clusterKey: `sandbox-capacity-${randomUUID()}`, sandbox: true });

    const account = async () =>
      (await db.user.create({ data: { email: `sandbox-${randomUUID()}@example.invalid`, name: 'sandbox' } })).id;
    const input = (accountId: string, over: Partial<NewSandbox> = {}): NewSandbox => ({
      accountId, deploymentId: 'deploy-a', imageRef: 'orbit-sandbox:latest', pvcName: `sandbox-${randomUUID()}`,
      stateDeadlineAt: new Date(Date.now() + 60_000), ...over,
    });
    /** A create as admission answers it: the new sandbox, and the one it recycled at `keptLimit` (default 1000). */
    const admit = (accountId: string, over: Partial<NewSandbox> = {}, keptLimit?: number) => createSandbox(db, input(accountId, over), undefined, keptLimit);
    const create = async (accountId: string, over: Partial<NewSandbox> = {}) => (await admit(accountId, over)).created;
    const wake = (accountId: string, sandboxId: string, size: { cpuMillis?: number; memoryMiB?: number } = {}) =>
      wakeSandbox(db, { accountId, sandboxId, runsForSessionId: null, stateDeadlineAt: new Date(Date.now() + 60_000), ...size });
    const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });

    /** The lifecycle's part, as the manager will do it: the state and both releases in one account transaction. */
    const move = async (accountId: string, id: string, state: ManagedSandboxState, over: Record<string, unknown> = {}) =>
      inSandboxAccount(db, accountId, async (tx) => {
        await tx.managedSandbox.update({ where: { id }, data: { state, ...over } });
        return { compute: await releaseSandboxCompute(tx, id), disk: await releaseSandboxDisk(tx, id) };
      });
    const stop = (accountId: string, id: string, purgeAt = new Date(Date.now() + 30 * 86_400_000), stoppedAt = new Date()) =>
      move(accountId, id, 'STOPPED', { hasRun: true, stoppedAt, purgeAt, stopReason: 'AGENT' });

    /** The sum of the accounts' rows' own columns: what their sandboxes hold. */
    const held = async (accounts: string[]) => {
      const [s] = (await sql.query(
        `SELECT coalesce(sum(reserved_cpu), 0) AS cpu, coalesce(sum(reserved_memory_mib), 0) AS memory,
                coalesce(sum(reserved_ephemeral_mib), 0) AS ephemeral, coalesce(sum(reserved_pods), 0) AS pods,
                coalesce(sum(reserved_attachments), 0) AS attachments, coalesce(sum(reserved_disk_gib), 0) AS disk
           FROM managed_sandbox WHERE account_id = ANY($1::uuid[])`, [accounts])).rows;
      return {
        cpu: Number(s.cpu), memoryMiB: Number(s.memory), ephemeralMiB: Number(s.ephemeral),
        pods: Number(s.pods), attachments: Number(s.attachments), diskGiB: Number(s.disk),
      };
    };
    const counts = async (accountId: string) => ({
      running: await db.managedSandbox.count({ where: { accountId, reservedPods: { gt: 0 } } }),
      // As admission counts them: a purged sandbox is not kept, even while its volume is still to delete.
      kept: await db.managedSandbox.count({ where: { accountId, reservedDiskGiB: { gt: 0 }, NOT: { state: 'PURGED' } } }),
      rows: await db.managedSandbox.count({ where: { accountId } }),
    });
    /** The account's recycled sandboxes, in the order they were recycled, and each one's PURGED lines of history. */
    const recycled = async (accountId: string) => {
      const rows = await db.managedSandbox.findMany({
        where: { accountId, purgeReason: 'RECYCLED' },
        orderBy: [{ purgedAt: 'asc' }, { stoppedAt: 'asc' }],
        select: { id: true, state: true, events: { where: { kind: 'PURGED' }, select: { purgeReason: true } } },
      });
      return rows.map((r) => ({ id: r.id, state: r.state, purged: r.events.map((e) => e.purgeReason) }));
    };

    return { profile, account, admit, create, wake, row, move, stop, held, counts, recycled };
  };

  await t.test('(1) a sandbox holds its own size, and no capacity row exists for the sandboxes', async () => {
    const w = await environment();
    const before = await sandboxPoolRows();
    assert.equal(before, 0, 'migration 2111 left no sandbox pool row');

    const accountId = await w.account();
    const made = await w.create(accountId);
    assert.equal(made.state, 'RESOLVING');
    assert.deepEqual(
      [made.cpu, made.memoryMiB, made.diskGiB, made.reservedCpu, made.reservedMemoryMiB, made.reservedEphemeralMiB, made.reservedPods, made.reservedAttachments, made.reservedDiskGiB],
      [1000, 4096, 128, 1000, 4096, SANDBOX_EPHEMERAL_MIB, 1, 1, SANDBOX_SIZE_DEFAULTS.diskGiB],
    );
    await w.stop(accountId, made.id);
    await w.wake(accountId, made.id);
    await w.move(accountId, made.id, 'PURGED', { purgeReason: 'AGENT', purgedAt: new Date() });
    assert.equal(await sandboxPoolRows(), 0, 'a create, a stop, a wake and a purge write no capacity row');
    assert.deepEqual(await w.held([accountId]), { cpu: 0, memoryMiB: 0, ephemeralMiB: 0, pods: 0, attachments: 0, diskGiB: 0 });

    // A pool row made for the sandboxes by an earlier release, as migration 2111 found one: deleted by it, and
    // never read or written again (the runners' rows are another namespace's).
    const migration = readFileSync(path.resolve(__dirname, '../../prisma/migrations/2111_sandbox_capacity_is_the_quota/migration.sql'), 'utf8');
    await sql.query(
      `INSERT INTO managed_runner_capacity (id, cluster_key, namespace, cpu_millis, memory_bytes, ephemeral_bytes, pods, attachments, active_users, storage_usable_bytes, storage_headroom_bytes, durable_bytes_reserved)
       VALUES ($1, $2, 'orbit-cloud-sandboxes', 16000, 25769803776, 107374182400, 8, 8, 0, 2199023255552, 0, 10737418240),
              ($3, $2, 'orbit-cloud', 16000, 17179869184, 107374182400, 8, 8, 8, 10995116277760, 1099511627776, 0)`,
      [randomUUID(), w.profile.clusterKey, randomUUID()]);
    await sql.query(migration);
    await sql.query(migration);
    assert.equal(await sandboxPoolRows(), 0, 'the sandboxes\' row is gone, and the migration runs twice');
    assert.equal(Number((await sql.query(`SELECT count(*) AS n FROM managed_runner_capacity WHERE cluster_key = $1 AND namespace = 'orbit-cloud'`, [w.profile.clusterKey])).rows[0].n), 1, 'the runners\' row is untouched');
    await sql.query(`DELETE FROM managed_runner_capacity WHERE cluster_key = $1`, [w.profile.clusterKey]);
    const again = await w.create(accountId);
    assert.equal(again.reservedPods, 1);
    assert.equal(await sandboxPoolRows(), 0);
  });

  await t.test('(2) no per-account running cap: a third and further creates and wakes are admitted alongside running and queued ones', async () => {
    const w = await environment();
    const accountId = await w.account();
    const first = await w.create(accountId, { purpose: 'Run the apiserver pg specs' });
    const second = await w.create(accountId, { imageRef: 'postgres:17' });
    const third = await w.create(accountId, { purpose: 'Third concurrent sandbox' });
    assert.deepEqual(await w.counts(accountId), { running: 3, kept: 3, rows: 3 });

    // Stopping one and waking it beside two others also succeeds.
    await w.stop(accountId, first.id);
    const replacement = await w.create(accountId);
    const woken = await w.wake(accountId, first.id);
    assert.equal(woken.state, 'WAKING');
    assert.equal(woken.reservedPods, 1);
    assert.deepEqual(await w.counts(accountId), { running: 4, kept: 4, rows: 4 });
    assert.ok(second.id && third.id && replacement.id);

    // Alongside running and queued sandboxes, further creates and wakes are still admitted.
    const other = await w.account();
    const asleep = await w.create(other);
    await w.stop(other, asleep.id);
    await w.create(other);
    const queued = await w.create(other);
    await db.managedSandbox.update({ where: { id: queued.id }, data: { state: 'QUEUED', queuedFrom: 'UNPACKING', queuedAt: new Date() } });
    const fourth = await w.create(other);
    assert.equal(fourth.reservedPods, 1);
    assert.equal((await w.wake(other, asleep.id)).state, 'WAKING');
    assert.deepEqual(await w.counts(other), { running: 4, kept: 4, rows: 4 });
  });

  await t.test('(3) a sixth kept sandbox is not refused; at the kept limit a create recycles the oldest stopped one', async () => {
    const w = await environment();
    assert.equal(SANDBOX_KEPT_CAP, 1000, 'the limit an account is held to');
    const DAY = 86_400_000;
    const day = (n: number) => new Date(Date.UTC(2026, 10, n));

    // Four stopped and one running: five kept, where the cap once was. The sixth is created, and nothing is recycled.
    const accountId = await w.account();
    const stopped: string[] = [];
    // Their last stops, oldest first, are not the order they were made in.
    for (const stoppedOn of [12, 10, 13, 11]) {
      const made = await w.create(accountId);
      await w.stop(accountId, made.id, new Date(day(stoppedOn).getTime() + 30 * DAY), day(stoppedOn));
      stopped.push(made.id);
    }
    const byLastStop = [stopped[1], stopped[3], stopped[0], stopped[2]];
    const running = await w.create(accountId);
    await w.stop(accountId, running.id, new Date(day(20).getTime() + 30 * DAY), day(20));
    const sixth = await w.admit(accountId);
    assert.equal(sixth.created.state, 'RESOLVING');
    assert.equal(sixth.recycled, null, 'far under 1000 kept');
    assert.deepEqual(await w.counts(accountId), { running: 1, kept: 6, rows: 6 });
    assert.deepEqual(await w.recycled(accountId), []);

    // At the limit, here six: the create is admitted, and the oldest stopped sandbox, by its last stop, is PURGED
    // in the same transaction, RECYCLED, with its line of history. It holds its disk until its volume is deleted.
    await w.stop(accountId, sixth.created.id, new Date(day(21).getTime() + 30 * DAY), day(21));
    const at = new Date('2026-11-25T09:00:00.000Z');
    const seventh = await w.admit(accountId, { at }, 6);
    assert.equal(seventh.created.state, 'RESOLVING');
    assert.equal(seventh.recycled?.id, byLastStop[0], 'the earliest last stop, not the first made');
    const gone = await w.row(byLastStop[0]);
    assert.deepEqual([gone.state, gone.purgeReason, gone.purgedAt?.toISOString(), gone.stateDeadlineAt], ['PURGED', 'RECYCLED', at.toISOString(), null]);
    assert.equal(gone.reservedDiskGiB, SANDBOX_SIZE_DEFAULTS.diskGiB, 'its disk is given back when its volume is deleted, by the lifecycle');
    assert.deepEqual(
      (await db.managedSandboxEvent.findMany({ where: { sandboxId: gone.id }, orderBy: { kind: 'asc' }, select: { kind: true, purgeReason: true, at: true } }))
        .map((e) => [e.kind, e.purgeReason, e.kind === 'PURGED' ? e.at.toISOString() : null]),
      [['CREATED', null, null], ['PURGED', 'RECYCLED', at.toISOString()]],
      'its history says it was recycled, and when',
    );
    assert.deepEqual(await w.counts(accountId), { running: 1, kept: 6, rows: 7 });
    assert.equal((await refusal(w.wake(accountId, gone.id))).code, 'SANDBOX_NOT_WAKEABLE', 'a recycled sandbox is deleted');

    // The next one at the limit takes the next oldest; the one just recycled is not counted, nor taken again.
    await w.stop(accountId, seventh.created.id, new Date(day(22).getTime() + 30 * DAY), day(22));
    assert.equal((await w.admit(accountId, {}, 6)).recycled?.id, byLastStop[1]);
    assert.deepEqual((await w.recycled(accountId)).map((r) => [r.id, r.state, r.purged]), [
      [byLastStop[0], 'PURGED', ['RECYCLED']],
      [byLastStop[1], 'PURGED', ['RECYCLED']],
    ]);
    assert.deepEqual(await w.counts(accountId), { running: 1, kept: 6, rows: 8 });

    // A sandbox holding compute is never recycled, whatever its state: with none stopped the create is refused,
    // and nothing is written.
    for (const state of ['RESOLVING', 'RUNNING', 'STOPPING', 'WAKING'] as const) {
      const busy = await w.account();
      const held = await w.create(busy);
      await db.managedSandbox.update({ where: { id: held.id }, data: { state, hasRun: state !== 'RESOLVING' } });
      const refused = await refusal(w.admit(busy, {}, 1));
      assert.equal(refused.code, 'SANDBOX_KEPT_LIMIT', state);
      assert.match(refused.message, /keeps at most 1 sandboxes, running and stopped, and 1 are kept\. None of them is a stopped one that can be recycled/);
      assert.deepEqual([(await w.row(held.id)).state, (await w.row(held.id)).purgeReason], [state, null], state);
      assert.deepEqual(await w.counts(busy), { running: 1, kept: 1, rows: 1 });
    }
    // One running and one stopped at a limit of two: the stopped one goes, the running one is as it was.
    const mixed = await w.account();
    const live = await w.create(mixed);
    await db.managedSandbox.update({ where: { id: live.id }, data: { state: 'RUNNING', hasRun: true } });
    const idle = await w.create(mixed);
    await w.stop(mixed, idle.id);
    assert.equal((await w.admit(mixed, {}, 2)).recycled?.id, idle.id);
    assert.deepEqual([(await w.row(live.id)).state, (await w.row(live.id)).purgeReason, (await w.row(live.id)).reservedPods], ['RUNNING', null, 1]);

    // A refusal recycles nothing: a bad size at the kept limit refuses before recycling and changes no row.
    const full = await w.account();
    const asleep = await w.create(full);
    await w.stop(full, asleep.id);
    await w.create(full);
    await w.create(full);
    assert.equal((await refusal(w.admit(full, { diskGiB: 21 }, 3))).code, 'SANDBOX_DISK_FOLLOWS_CPU');
    assert.deepEqual([(await w.row(asleep.id)).state, await w.recycled(full)], ['STOPPED', []]);

    // A wake takes no new volume: it is not held to the limit and recycles nothing.
    const waking = await w.account();
    const first = await w.create(waking);
    await w.stop(waking, first.id);
    const second = await w.create(waking);
    await w.stop(waking, second.id);
    assert.equal((await w.wake(waking, first.id)).state, 'WAKING');
    assert.deepEqual([await w.counts(waking), await w.recycled(waking)], [{ running: 1, kept: 2, rows: 2 }, []]);

    // One that failed after it had run is kept as a stopped one is, and is recycled as one.
    const failed = await w.account();
    const broken = await w.create(failed);
    await inSandboxAccount(db, failed, async (tx) => {
      await tx.managedSandbox.update({ where: { id: broken.id }, data: { state: 'FAILED', hasRun: true, stoppedAt: day(1) } });
      await releaseSandboxCompute(tx, broken.id);
    });
    assert.equal((await w.admit(failed, {}, 1)).recycled?.id, broken.id);

    // One that was cancelled before it first ran is never kept (§6), even while its volume still waits to be deleted:
    // its compute releases on cancel, its disk releases via releaseSandboxDisk, it is not counted toward kept, it is
    // not recycled, and it cannot be woken.
    const cancelledAccount = await w.account();
    for (let i = 0; i < 4; i += 1) await w.stop(cancelledAccount, (await w.create(cancelledAccount)).id);
    const cancelling = await w.create(cancelledAccount);
    await inSandboxAccount(db, cancelledAccount, async (tx) => {
      await tx.managedSandbox.update({ where: { id: cancelling.id }, data: { state: 'CANCELLED', stopReason: 'AGENT', stoppedAt: day(2) } });
      await releaseSandboxCompute(tx, cancelling.id);
    });
    const afterCancel = await w.row(cancelling.id);
    assert.deepEqual([afterCancel.reservedPods, afterCancel.reservedCpu, afterCancel.reservedDiskGiB], [0, 0, cancelling.diskGiB]);
    assert.equal((await w.admit(cancelledAccount, {}, 5)).recycled, null, 'cancelled sandbox does not count toward kept cap');
    assert.equal(await inSandboxAccount(db, cancelledAccount, (tx) => releaseSandboxDisk(tx, cancelling.id)), true, 'disk reservation is released');
    assert.equal((await w.row(cancelling.id)).reservedDiskGiB, 0);
    await assert.rejects(w.wake(cancelledAccount, cancelling.id), (error: unknown) => {
      const body = (error as { getResponse?(): { code?: string } }).getResponse?.();
      return body?.code === 'SANDBOX_NOT_WAKEABLE';
    });

    // One that failed before it first ran is never kept (§6), even while its volume still waits to be deleted: it
    // does not count toward the limit, and it is not what a create recycles.
    const other = await w.account();
    for (let i = 0; i < 4; i += 1) await w.stop(other, (await w.create(other)).id);
    const failing = await w.create(other);
    await inSandboxAccount(db, other, async (tx) => {
      await tx.managedSandbox.update({ where: { id: failing.id }, data: { state: 'FAILED' } });
      await releaseSandboxCompute(tx, failing.id);
    });
    assert.equal((await w.admit(other, {}, 5)).recycled, null, 'four kept, under a limit of five');
    const next = await w.admit(other, {}, 5);
    assert.notEqual(next.recycled, null);
    assert.notEqual(next.recycled!.id, failing.id);
    assert.equal((await w.row(failing.id)).state, 'FAILED');

    // Another deployment's stopped sandbox counts toward the account's limit, and is not this deployment's to delete.
    const elsewhere = await w.account();
    const theirs = await w.create(elsewhere, { deploymentId: 'deploy-b' });
    await w.stop(elsewhere, theirs.id);
    assert.equal((await refusal(w.admit(elsewhere, {}, 1))).code, 'SANDBOX_KEPT_LIMIT');
    assert.equal((await w.row(theirs.id)).state, 'STOPPED');
  });

  await t.test('(4) the size refusals: a cpu that is no half core, one above the largest, a memory or a disk that is not the cpu\'s', async () => {
    const w = await environment();
    const accountId = await w.account();
    // A cpu that is not a positive number of cores in steps of 0.5: 400, in those words.
    for (const cpuMillis of [0, -1000, 250, 750, 1200, 1000.5]) {
      const refused = await refusal(w.create(accountId, { cpuMillis }));
      assert.deepEqual([refused.status, refused.code], [400, 'SANDBOX_CPU_INVALID'], `cpu ${cpuMillis}`);
      assert.equal(refused.message, `A sandbox's cpu is a positive number of cores in steps of 0.5; ${cpuMillis / 1000} was asked for.`);
      assert.deepEqual(Object.keys(refused).sort(), ['code', 'message', 'status']);
    }
    // A cpu above the administrators' largest, 16 cores while nobody set it: 400, naming it and no cluster figure.
    const large = await refusal(w.create(accountId, { cpuMillis: 16_500 }));
    assert.deepEqual([large.status, large.code, large.largestCpu], [400, 'SANDBOX_OVER_LARGEST', 16]);
    assert.equal(large.message, 'The largest sandbox here is 16 cores (set by an administrator).');
    assert.deepEqual(Object.keys(large).sort(), ['code', 'largestCpu', 'message', 'status'], 'the largest sandbox, and no cluster figure');
    // The disk has no ceiling of its own: an older runner's disk that is not what the cpu gives is refused, 400.
    for (const over of [{ diskGiB: 129 }, { diskGiB: 0 }, { diskGiB: 1.5 }, { diskGiB: 10 }, { cpuMillis: 2000, diskGiB: 128 }]) {
      const refused = await refusal(w.create(accountId, over));
      assert.deepEqual([refused.status, refused.code], [400, 'SANDBOX_DISK_FOLLOWS_CPU'], JSON.stringify(over));
      assert.equal(refused.message, 'Disk follows CPU at 128 GiB per core; set cpu instead.');
      assert.deepEqual(Object.keys(refused).sort(), ['code', 'diskGiBPerCore', 'message', 'status'], 'the ratio, and no cluster figure');
    }
    assert.deepEqual(await w.counts(accountId), { running: 0, kept: 0, rows: 0 }, 'a refusal writes nothing');

    // No ceiling of 2 cores, 8 GiB or 20 GiB of disk is left: every half core up to the largest is admitted, with the
    // memory and the disk it gives.
    for (const [cpuMillis, memoryMiB, diskGiB] of [[500, 2048, 64], [2500, 10_240, 320], [16_000, 65_536, 2048]] as const) {
      const other = await w.account();
      const made = await w.create(other, { cpuMillis });
      assert.deepEqual(
        [made.cpu, made.memoryMiB, made.diskGiB, made.reservedCpu, made.reservedMemoryMiB, made.reservedDiskGiB],
        [cpuMillis, memoryMiB, diskGiB, cpuMillis, memoryMiB, diskGiB],
      );
    }

    // Many accounts at the largest: Orbit refuses none of them for a total; the namespace's quota is the only one.
    const many = await Promise.all(Array.from({ length: 12 }, () => w.account()));
    for (const other of many) {
      await w.create(other, { cpuMillis: 16_000 });
      await w.create(other, { cpuMillis: 16_000 });
    }
    assert.deepEqual([(await w.held(many)).pods, (await w.held(many)).memoryMiB], [24, 24 * 64 * 1024], 'twenty-four sandboxes at 64 GiB, more than any one quota, admitted by Orbit');
    assert.equal(await sandboxPoolRows(), 0);
  });

  await t.test('(5) twenty concurrent creates never pass the kept limit, and never recycle one sandbox twice', async () => {
    const w = await environment();
    const outcomes = async (accountId: string, keptLimit?: number) => {
      const settled = await Promise.allSettled(Array.from({ length: 20 }, () => w.admit(accountId, {}, keptLimit)));
      return {
        made: settled.filter((s) => s.status === 'fulfilled').length,
        recycled: settled.flatMap((s) => (s.status === 'fulfilled' && s.value.recycled ? [s.value.recycled.id] : [])),
        codes: settled.flatMap((s) => (s.status === 'rejected' ? [(s.reason.getResponse?.() as Refusal)?.code ?? String(s.reason)] : [])),
      };
    };

    // From nothing, with no running cap: all twenty creates succeed under the production kept limit.
    {
      const accountId = await w.account();
      const { made, codes } = await outcomes(accountId);
      assert.equal(made, 20);
      assert.deepEqual(codes, []);
      assert.deepEqual(await w.counts(accountId), { running: 20, kept: 20, rows: 20 });
      assert.equal((await w.held([accountId])).pods, 20);
      for (const s of await db.managedSandbox.findMany({ where: { accountId } })) await w.move(accountId, s.id, 'PURGED');
      assert.equal((await w.held([accountId])).pods, 0);
    }

    // At the kept limit, here five, all stopped: twenty creates at once. Five are made, each recycling one of the
    // five stopped sandboxes (never recycling any twice), and the remaining fifteen are refused SANDBOX_KEPT_LIMIT
    // once every kept sandbox holds compute. Round after round, the account never keeps more than five.
    const LIMIT = 5;
    for (let trial = 0; trial < 3; trial += 1) {
      const accountId = await w.account();
      const byLastStop: string[] = [];
      let stops = 0;
      const stopNext = async (id: string) => {
        stops += 1;
        const stoppedAt = new Date(Date.UTC(2026, 10, 1) + stops * 60_000);
        await w.stop(accountId, id, new Date(stoppedAt.getTime() + 30 * 86_400_000), stoppedAt);
        byLastStop.push(id);
      };
      for (let i = 0; i < LIMIT; i += 1) await stopNext((await w.create(accountId)).id);
      const taken: string[] = [];
      for (let round = 0; round < 3; round += 1) {
        const { made, recycled, codes } = await outcomes(accountId, LIMIT);
        assert.equal(made, LIMIT);
        assert.deepEqual(codes, Array(20 - LIMIT).fill('SANDBOX_KEPT_LIMIT'));
        assert.deepEqual([...recycled].sort(), byLastStop.slice(taken.length, taken.length + LIMIT).sort(), `round ${round}: the five stopped`);
        taken.push(...recycled);
        assert.deepEqual(await w.counts(accountId), { running: LIMIT, kept: LIMIT, rows: LIMIT + taken.length });
        for (const s of await db.managedSandbox.findMany({ where: { accountId, reservedPods: { gt: 0 } }, orderBy: { createdAt: 'asc' } })) await stopNext(s.id);
      }
      assert.equal(new Set(taken).size, taken.length, 'no sandbox was recycled twice');
      const all = await w.recycled(accountId);
      assert.deepEqual(all.map((r) => r.id).sort(), [...taken].sort());
      assert.ok(all.every((r) => r.state === 'PURGED' && r.purged.length === 1 && r.purged[0] === 'RECYCLED'), JSON.stringify(all));
      assert.equal(await db.managedSandbox.count({ where: { accountId, state: 'PURGED' } }), taken.length, 'nothing else was purged');
    }

    // Creates, wakes and stops at once: the kept limit is never passed at any moment it is looked at.
    const accountId = await w.account();
    const asleep: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const made = await w.create(accountId);
      await w.stop(accountId, made.id);
      asleep.push(made.id);
    }
    const live = await w.create(accountId);
    let done = false;
    const seen: { running: number; kept: number }[] = [];
    const watching = (async () => {
      while (!done) seen.push(await w.counts(accountId));
    })();
    await Promise.allSettled([
      ...Array.from({ length: 20 }, () => w.admit(accountId, {}, LIMIT)),
      ...asleep.flatMap((id) => [w.wake(accountId, id), w.wake(accountId, id)]),
      w.stop(accountId, live.id),
    ]);
    done = true;
    await watching;
    seen.push(await w.counts(accountId));
    assert.ok(seen.every((c) => c.kept <= LIMIT), JSON.stringify(seen.filter((c) => c.kept > LIMIT)));
    // Whatever the order, a sandbox a wake took first was not recycled, and none was recycled twice.
    const lost = await w.recycled(accountId);
    assert.ok(lost.every((r) => r.state === 'PURGED' && r.purged.length === 1), JSON.stringify(lost));
    assert.equal(await db.managedSandbox.count({ where: { accountId, state: 'PURGED', reservedPods: { gt: 0 } } }), 0, 'nothing holding compute was purged');
    assert.equal(await sandboxPoolRows(), 0);
  });

  await t.test('(6) each half of a reservation is released exactly once on each path', async () => {
    const w = await environment();
    const accountId = await w.account();
    const settled = () => w.held([accountId]);
    /** Twenty releases of both halves at once, then once more: how many of each gave something back. */
    const releaseOften = async (id: string) => {
      const releases = await Promise.all(Array.from({ length: 20 }, () =>
        inSandboxAccount(db, accountId, async (tx) => ({
          compute: await releaseSandboxCompute(tx, id),
          disk: await releaseSandboxDisk(tx, id),
        }))));
      return { compute: releases.filter((r) => r.compute).length, disk: releases.filter((r) => r.disk).length };
    };
    const setState = (id: string, state: ManagedSandboxState, hasRun: boolean) => db.managedSandbox.update({ where: { id }, data: { state, hasRun } });

    // Nothing is released while it is on its way to running, or running.
    const busy = await w.create(accountId);
    for (const state of ['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING', 'SEEDING', 'RUNNING', 'STOPPING', 'WAKING'] as const) {
      await setState(busy.id, state, state === 'RUNNING');
      assert.deepEqual(await releaseOften(busy.id), { compute: 0, disk: 0 }, state);
    }
    assert.equal((await settled()).pods, 1);

    // Stop: compute once, disk kept.
    await setState(busy.id, 'STOPPED', true);
    assert.deepEqual(await releaseOften(busy.id), { compute: 1, disk: 0 });
    assert.deepEqual(await releaseOften(busy.id), { compute: 0, disk: 0 });
    assert.deepEqual(await settled(), { cpu: 0, memoryMiB: 0, ephemeralMiB: 0, pods: 0, attachments: 0, diskGiB: 128 });

    // A wake takes compute again; its failure (WAKING) gives compute back once and keeps the disk, and it can be woken again.
    assert.equal((await w.wake(accountId, busy.id)).state, 'WAKING');
    assert.equal((await settled()).pods, 1);
    await setState(busy.id, 'FAILED', true);
    assert.deepEqual(await releaseOften(busy.id), { compute: 1, disk: 0 });
    assert.equal((await settled()).diskGiB, 128);
    assert.equal((await w.wake(accountId, busy.id)).state, 'WAKING');
    await setState(busy.id, 'STOPPED', true);
    assert.deepEqual(await releaseOften(busy.id), { compute: 1, disk: 0 });

    // Purge of a stopped one: disk once.
    await setState(busy.id, 'PURGED', true);
    assert.deepEqual(await releaseOften(busy.id), { compute: 0, disk: 1 });
    assert.deepEqual(await releaseOften(busy.id), { compute: 0, disk: 0 });
    assert.equal((await settled()).diskGiB, 0);
    const gone = await refusal(w.wake(accountId, busy.id));
    assert.equal(gone.code, 'SANDBOX_NOT_WAKEABLE');

    // Delete of a running one: both, once.
    const running = await w.create(accountId);
    await setState(running.id, 'PURGED', true);
    assert.deepEqual(await releaseOften(running.id), { compute: 1, disk: 1 });
    assert.equal((await settled()).pods, 0);

    // A failure before the first run, from each pre-running state: both, once.
    for (const state of ['RESOLVING', 'PROVISIONING', 'UNPACKING', 'STARTING'] as const) {
      const failing = await w.create(accountId);
      await setState(failing.id, state, false);
      await setState(failing.id, 'FAILED', false);
      assert.deepEqual(await releaseOften(failing.id), { compute: 1, disk: 1 }, state);
      assert.equal((await w.row(failing.id)).reservedDiskGiB, 0);
      assert.equal((await refusal(w.wake(accountId, failing.id))).code, 'SANDBOX_NOT_WAKEABLE', 'never woken');
    }
    assert.deepEqual(await settled(), { cpu: 0, memoryMiB: 0, ephemeralMiB: 0, pods: 0, attachments: 0, diskGiB: 0 });

    // A release that is rolled back releases nothing, and is taken again by the retry.
    const rolled = await w.create(accountId);
    await setState(rolled.id, 'STOPPED', true);
    await assert.rejects(inSandboxAccount(db, accountId, async (tx) => {
      assert.equal(await releaseSandboxCompute(tx, rolled.id), true);
      throw new Error('after the release');
    }), /after the release/);
    assert.equal((await settled()).pods, 1);
    assert.deepEqual(await releaseOften(rolled.id), { compute: 1, disk: 0 });
    await settled();

    // Another account's sandbox is not found, rather than woken.
    await assert.rejects(w.wake(await w.account(), rolled.id), /sandbox not found/);
  });

  await t.test('(7) memory follows CPU at the profile\'s memoryGiBPerCore, on create and on a wake with a new cpu', async () => {
    const w = await environment();
    const accountId = await w.account();
    const sized = (row: { cpu: number; memoryMiB: number; reservedCpu: number; reservedMemoryMiB: number }) => [row.cpu, row.memoryMiB, row.reservedCpu, row.reservedMemoryMiB];

    // The default create is 1 core and 4 GiB; 4 cores are 16 GiB.
    const one = await w.create(accountId);
    assert.deepEqual(sized(one), [1000, 4096, 1000, 4096]);
    const four = await w.create(accountId, { cpuMillis: 4000 });
    assert.deepEqual(sized(four), [4000, 16_384, 4000, 16_384]);

    // An older runner's memory: the derived one is accepted, any other refused 400 in the stated words, nothing written.
    for (const id of [one.id, four.id]) await w.stop(accountId, id);
    assert.deepEqual(sized(await w.create(accountId, { cpuMillis: 2000, memoryMiB: 8192 })), [2000, 8192, 2000, 8192]);
    assert.deepEqual(sized(await w.create(accountId, { memoryMiB: 4096 })), [1000, 4096, 1000, 4096], 'with no cpu, the default core\'s 4 GiB');
    const kept = (await w.counts(accountId)).rows;
    for (const over of [{ memoryMiB: 8192 }, { cpuMillis: 2000, memoryMiB: 4096 }, { cpuMillis: 4000, memoryMiB: 8192 }, { cpuMillis: 500, memoryMiB: 2047 }]) {
      const refused = await refusal(w.create(await w.account(), over));
      assert.deepEqual([refused.status, refused.code], [400, 'SANDBOX_MEMORY_FOLLOWS_CPU'], JSON.stringify(over));
      assert.equal(refused.message, 'Memory follows CPU at 4 GiB per core; set cpu instead.');
    }
    assert.equal((await w.counts(accountId)).rows, kept);

    // A wake with a new cpu resizes the memory with it, up and down; with none, the row keeps what it had.
    const waker = await w.account();
    const target = await w.create(waker);
    await w.stop(waker, target.id);
    assert.deepEqual(sized(await w.wake(waker, target.id, { cpuMillis: 4000 })), [4000, 16_384, 4000, 16_384]);
    await w.stop(waker, target.id);
    assert.deepEqual(sized(await w.wake(waker, target.id)), [4000, 16_384, 4000, 16_384], 'no new size: as it was');
    await w.stop(waker, target.id);
    assert.deepEqual(sized(await w.wake(waker, target.id, { cpuMillis: 1500 })), [1500, 6144, 1500, 6144]);
    await w.stop(waker, target.id);
    // An older runner's wake: the memory its cpu gives is accepted, with the row's cpu when it names none.
    const mismatch = await refusal(w.wake(waker, target.id, { memoryMiB: 8192 }));
    assert.deepEqual([mismatch.status, mismatch.code, mismatch.message], [400, 'SANDBOX_MEMORY_FOLLOWS_CPU', 'Memory follows CPU at 4 GiB per core; set cpu instead.']);
    assert.equal((await refusal(w.wake(waker, target.id, { cpuMillis: 2000, memoryMiB: 16_384 }))).code, 'SANDBOX_MEMORY_FOLLOWS_CPU');
    assert.deepEqual([(await w.row(target.id)).state, (await w.row(target.id)).reservedMemoryMiB], ['STOPPED', 0], 'a refused wake reserves nothing');
    assert.deepEqual(sized(await w.wake(waker, target.id, { cpuMillis: 2000, memoryMiB: 8192 })), [2000, 8192, 2000, 8192]);
    await w.stop(waker, target.id);
    assert.deepEqual(sized(await w.wake(waker, target.id, { memoryMiB: 8192 })), [2000, 8192, 2000, 8192]);
    await w.stop(waker, target.id);
    const half = await refusal(w.wake(waker, target.id, { cpuMillis: 1200 }));
    assert.deepEqual([half.status, half.code], [400, 'SANDBOX_CPU_INVALID']);

    // A sandbox made before memory followed CPU (1 core with 8 GiB) wakes as it was, and at the ratio once it names a cpu.
    const old = await w.create(waker);
    await w.stop(waker, old.id);
    await db.managedSandbox.update({ where: { id: old.id }, data: { memoryMiB: 8192 } });
    assert.deepEqual(sized(await w.wake(waker, old.id)), [1000, 8192, 1000, 8192]);
    await w.stop(waker, old.id);
    assert.deepEqual(sized(await w.wake(waker, old.id, { cpuMillis: 2000 })), [2000, 8192, 2000, 8192]);
    await w.stop(waker, old.id);
    assert.deepEqual(sized(await w.wake(waker, old.id, { cpuMillis: 1000 })), [1000, 4096, 1000, 4096]);

    // The ratio is the profile's: at 2 GiB per core the same cpu gives half the memory, on create and on wake, with
    // the profile's default cpu and ephemeral figure.
    const sizes = sandboxSizes({ sizes: { memoryGiBPerCore: 2, cpuMillis: { default: 500 }, ephemeralMiB: 512 } });
    const profiled = await w.account();
    const create = async (over: Partial<NewSandbox> = {}) =>
      (await createSandbox(db, {
        accountId: profiled, deploymentId: 'deploy-a', imageRef: 'orbit-sandbox:latest', pvcName: `sandbox-${randomUUID()}`,
        stateDeadlineAt: new Date(Date.now() + 60_000), ...over,
      }, sizes)).created;
    const made = await create();
    assert.deepEqual([made.reservedCpu, made.reservedMemoryMiB, made.reservedEphemeralMiB, made.reservedDiskGiB], [500, 1024, 512, 64], 'the profile\'s default cpu, its memory at 2 GiB per core, its disk at 128, and its ephemeral figure');
    assert.deepEqual(sized(await create({ cpuMillis: 4000 })), [4000, 8192, 4000, 8192]);
    const stated = await refusal(create({ cpuMillis: 4000, memoryMiB: 16_384 }));
    assert.equal(stated.message, 'Memory follows CPU at 2 GiB per core; set cpu instead.');
    await w.stop(profiled, made.id);
    const woken = await wakeSandbox(db, { accountId: profiled, sandboxId: made.id, runsForSessionId: null, stateDeadlineAt: new Date(Date.now() + 60_000), cpuMillis: 3000 }, sizes);
    assert.deepEqual([woken.reservedCpu, woken.reservedMemoryMiB, woken.reservedEphemeralMiB], [3000, 6144, 512]);
  });

  await t.test('(7b) disk follows CPU at the profile\'s diskGiBPerCore on create; a wake with more CPU grows the volume, and none shrinks it', async () => {
    const w = await environment();
    const accountId = await w.account();
    const disk = (row: { cpu: number; diskGiB: number; reservedDiskGiB: number }) => [row.cpu, row.diskGiB, row.reservedDiskGiB];

    // The default create is 1 core and 128 GiB; half a core is 64 GiB, 4 cores are 512 GiB.
    const one = await w.create(accountId);
    assert.deepEqual(disk(one), [1000, 128, 128]);
    const four = await w.create(accountId, { cpuMillis: 4000 });
    assert.deepEqual(disk(four), [4000, 512, 512]);
    for (const id of [one.id, four.id]) await w.stop(accountId, id);
    assert.deepEqual(disk(await w.create(accountId, { cpuMillis: 500 })), [500, 64, 64]);

    // An older runner's disk: the derived one is accepted, with the default core when it names no cpu.
    const older = await w.account();
    assert.deepEqual(disk(await w.create(older, { cpuMillis: 2000, diskGiB: 256 })), [2000, 256, 256]);
    assert.deepEqual(disk(await w.create(older, { diskGiB: 128 })), [1000, 128, 128]);

    // A wake with more cpu grows the volume to what that cpu gives, and holds the extra disk in the wake's own
    // transaction: the account's reserved disk is 512 GiB as soon as the wake is admitted, before any Pod.
    const waker = await w.account();
    const target = await w.create(waker);
    await w.stop(waker, target.id);
    assert.equal((await w.held([waker])).diskGiB, 128);
    const bigger = await w.wake(waker, target.id, { cpuMillis: 4000 });
    assert.deepEqual([bigger.cpu, bigger.memoryMiB, bigger.diskGiB, bigger.reservedDiskGiB], [4000, 16_384, 512, 512]);
    assert.deepEqual(await w.held([waker]), { cpu: 4000, memoryMiB: 16_384, ephemeralMiB: SANDBOX_EPHEMERAL_MIB, pods: 1, attachments: 1, diskGiB: 512 });
    // Less cpu never shrinks it (XFS cannot): memory follows the cpu down, the volume stays 512 GiB.
    await w.stop(waker, target.id);
    const smaller = await w.wake(waker, target.id, { cpuMillis: 500 });
    assert.deepEqual([smaller.cpu, smaller.memoryMiB, smaller.diskGiB, smaller.reservedDiskGiB], [500, 2048, 512, 512]);
    // Back up to 2 cores, which gives 256 GiB: still less than the volume has, so it stays.
    await w.stop(waker, target.id);
    const between = await w.wake(waker, target.id, { cpuMillis: 2000 });
    assert.deepEqual(disk(between), [2000, 512, 512]);
    // And a wake that names no cpu keeps the cpu and the volume as they are.
    await w.stop(waker, target.id);
    assert.deepEqual(disk(await w.wake(waker, target.id)), [2000, 512, 512]);
    assert.equal((await w.held([waker])).diskGiB, 512, 'the disk held is the grown volume, counted once');

    // A sandbox made at an earlier, smaller ratio (10 GiB per core) is not grown by a wake at the cpu it has: only more
    // cpu grows a volume, and then to what that cpu gives now.
    const earlier = await w.account();
    const old = await w.create(earlier);
    await w.stop(earlier, old.id);
    await db.managedSandbox.update({ where: { id: old.id }, data: { diskGiB: 10, reservedDiskGiB: 10 } });
    assert.deepEqual(disk(await w.wake(earlier, old.id, { cpuMillis: 1000 })), [1000, 10, 10]);
    await w.stop(earlier, old.id);
    assert.deepEqual(disk(await w.wake(earlier, old.id, { cpuMillis: 1500 })), [1500, 192, 192]);

    // The ratio is the profile's: at 3 GiB per core, half a core is rounded up to a whole 2 GiB.
    const sizes = sandboxSizes({ sizes: { diskGiBPerCore: 3 } });
    const profiled = await w.account();
    const create = async (over: Partial<NewSandbox> = {}) =>
      (await createSandbox(db, {
        accountId: profiled, deploymentId: 'deploy-a', imageRef: 'orbit-sandbox:latest', pvcName: `sandbox-${randomUUID()}`,
        stateDeadlineAt: new Date(Date.now() + 60_000), ...over,
      }, sizes)).created;
    assert.deepEqual(disk(await create()), [1000, 3, 3]);
    assert.deepEqual(disk(await create({ cpuMillis: 1500 })), [1500, 5, 5]);
    const stated = await refusal(create({ cpuMillis: 1000, diskGiB: 10 }));
    assert.equal(stated.message, 'Disk follows CPU at 3 GiB per core; set cpu instead.');
  });

  await t.test('(8) the administrators\' largest sandbox: 16 cores by default, changed and cleared without a restart', async () => {
    const w = await environment();
    const setLargest = (largestCpuMillis: number | null) =>
      db.sandboxDeploymentSetting.upsert({ where: { id: 1 }, create: { id: 1, largestCpuMillis }, update: { largestCpuMillis } });
    t.after(() => db.sandboxDeploymentSetting.deleteMany({}));
    const over = async (work: Promise<unknown>, cores: string) => {
      const refused = await refusal(work);
      assert.deepEqual([refused.status, refused.code, refused.message], [400, 'SANDBOX_OVER_LARGEST', `The largest sandbox here is ${cores} (set by an administrator).`]);
    };
    /** A fresh account's create of `cpuMillis`, and a fresh account's wake of a 1-core sandbox to it. */
    const createOf = async (cpuMillis: number) => w.create(await w.account(), { cpuMillis });
    const wakeTo = async (cpuMillis: number) => {
      const accountId = await w.account();
      const made = await w.create(accountId);
      await w.stop(accountId, made.id);
      return w.wake(accountId, made.id, { cpuMillis });
    };

    // No row: 16 cores.
    assert.equal(await db.sandboxDeploymentSetting.count(), 0);
    assert.equal((await createOf(16_000)).reservedMemoryMiB, 65_536);
    assert.equal((await wakeTo(16_000)).reservedCpu, 16_000);
    await over(createOf(16_500), '16 cores');
    await over(wakeTo(16_500), '16 cores');

    // A sandbox kept at 4 cores, to wake as it is once the limit is below it.
    const keeper = await w.account();
    const big = await w.create(keeper, { cpuMillis: 4000 });
    await w.stop(keeper, big.id);

    // Lowered to 2 cores: the next create and the next wake are held to it, with no new process and nothing reloaded.
    await setLargest(2000);
    assert.equal((await createOf(2000)).reservedCpu, 2000);
    await over(createOf(2500), '2 cores');
    await over(wakeTo(4000), '2 cores');
    await over(w.wake(keeper, big.id), '2 cores');
    assert.deepEqual([(await w.row(big.id)).state, (await w.row(big.id)).reservedCpu], ['STOPPED', 0], 'and it is still kept, to wake smaller');
    assert.deepEqual([(await w.wake(keeper, big.id, { cpuMillis: 2000 })).reservedCpu, (await w.row(big.id)).memoryMiB], [2000, 8192]);
    await setLargest(1000);
    await over(createOf(1500), '1 core');

    // Raised: what was refused a moment ago is admitted.
    await setLargest(64_000);
    assert.equal((await createOf(32_000)).reservedMemoryMiB, 131_072);
    assert.equal((await wakeTo(64_000)).reservedMemoryMiB, 262_144);
    await over(createOf(64_500), '64 cores');

    // Cleared: no limit of Orbit's. Whether the cluster has room is the namespace's quota's to say.
    await setLargest(null);
    assert.deepEqual([(await createOf(512_000)).reservedCpu, (await wakeTo(256_000)).reservedMemoryMiB], [512_000, 1_048_576]);
    // What stays refused is what a row cannot hold, and a cpu that is no half core.
    assert.equal((await refusal(createOf(1_000_000_000))).message, 'A sandbox of 1000000 cores is more than Orbit can record.');
    assert.equal((await refusal(createOf(250))).code, 'SANDBOX_CPU_INVALID');

    // The table holds one row, and only a limit a sandbox can ask for.
    await assert.rejects(sql.query(`INSERT INTO sandbox_deployment_setting (id, largest_cpu_millis) VALUES (2, 1000)`), /sandbox_deployment_setting_one_row_chk/);
    await assert.rejects(sql.query(`UPDATE sandbox_deployment_setting SET largest_cpu_millis = 750`), /sandbox_deployment_setting_largest_chk/);
    await assert.rejects(sql.query(`UPDATE sandbox_deployment_setting SET largest_cpu_millis = 0`), /sandbox_deployment_setting_largest_chk/);

    // Back to no row: 16 again.
    await db.sandboxDeploymentSetting.deleteMany({});
    await over(createOf(16_500), '16 cores');
  });
});
