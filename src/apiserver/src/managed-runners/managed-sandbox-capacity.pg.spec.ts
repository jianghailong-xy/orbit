/**
 * Sandbox capacity, reservations and account caps (docs/sandbox-design.md §5, §6, §12.7;
 * managed-sandbox-capacity.ts), over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-sandbox-capacity.pg.spec.ts
 *
 *   (1) the sandbox pool is a row of its own, keyed by the sandbox namespace, with every dimension and the Ceph bytes;
 *   (2) a third running sandbox is refused with the running ones listed, a create or a wake;
 *   (3) a sixth kept one is refused with the stopped ones and their purge dates listed;
 *   (4) one over a ceiling, and one the pool has no room for, are refused, and nothing is written;
 *   (5) twenty concurrent creates for one account never pass either cap, nor do creates, wakes and stops at once;
 *   (7) a profile's own defaults, ceilings and ephemeral figure are what create and wake reserve and refuse by;
 *   (6) each half of a reservation is released exactly once on each path, and the pool is the sum of the rows.
 *
 * No Kubernetes is involved: the states the lifecycle would set are set by the test. Each case has a pool of its own
 * (its own cluster key) and accounts of its own.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
  SANDBOX_RUNNING_CAP,
  SANDBOX_SIZE_CEILINGS,
  SANDBOX_SIZE_DEFAULTS,
  sandboxPool,
  sandboxSizes,
  wakeSandbox,
  type NewSandbox,
} from './managed-sandbox-capacity';

const URL = process.env.COORDINATOR_PG_URL;

interface Refusal {
  code: string;
  message: string;
  sandboxes?: { id: string; state: string; purgeAt: string | null }[];
  short?: string[];
  dimension?: string;
}

/** The body of the refusal a promise rejects with. */
async function refusal(work: Promise<unknown>): Promise<Refusal> {
  try {
    await work;
  } catch (error) {
    const body = (error as { getResponse?: () => unknown }).getResponse?.();
    if (body) return body as Refusal;
    throw error;
  }
  throw new Error('expected a refusal');
}

test('sandbox capacity: the sandboxes\' pool, per-sandbox reservations and the account caps', {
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

  /** An environment of this case's own: its profile and its pool. */
  const environment = async (budget: Partial<NonNullable<ReturnType<typeof testManagedRunnerProfile>['sandbox']>['budget']> = {}) => {
    const profile = testManagedRunnerProfile({ clusterKey: `sandbox-capacity-${randomUUID()}`, sandbox: true });
    Object.assign(profile.sandbox!.budget, budget);
    const poolId = await sandboxPool(db, profile);

    const account = async () =>
      (await db.user.create({ data: { email: `sandbox-${randomUUID()}@example.invalid`, name: 'sandbox' } })).id;
    const input = (accountId: string, over: Partial<NewSandbox> = {}): NewSandbox => ({
      accountId, deploymentId: 'deploy-a', imageRef: 'orbit-sandbox:latest', pvcName: `sandbox-${randomUUID()}`,
      stateDeadlineAt: new Date(Date.now() + 60_000), ...over,
    });
    const create = (accountId: string, over: Partial<NewSandbox> = {}) => createSandbox(db, poolId, input(accountId, over));
    const wake = (accountId: string, sandboxId: string) =>
      wakeSandbox(db, poolId, { accountId, sandboxId, runsForSessionId: null, stateDeadlineAt: new Date(Date.now() + 60_000) });
    const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });

    /** The lifecycle's part, as the manager will do it: the state and both releases in one account transaction. */
    const move = async (accountId: string, id: string, state: ManagedSandboxState, over: Record<string, unknown> = {}) =>
      inSandboxAccount(db, accountId, async (tx) => {
        await tx.managedSandbox.update({ where: { id }, data: { state, ...over } });
        return { compute: await releaseSandboxCompute(tx, poolId, id), disk: await releaseSandboxDisk(tx, poolId, id) };
      });
    const stop = (accountId: string, id: string, purgeAt = new Date(Date.now() + 30 * 86_400_000)) =>
      move(accountId, id, 'STOPPED', { hasRun: true, stoppedAt: new Date(), purgeAt, stopReason: 'AGENT' });

    /** What the pool says is reserved, and the sum of the rows' own columns, in the pool's units. */
    const ledger = async (accounts: string[]) => {
      const [p] = (await sql.query(`SELECT * FROM managed_runner_capacity WHERE id = $1`, [poolId])).rows;
      const [s] = (await sql.query(
        `SELECT coalesce(sum(reserved_cpu), 0) AS cpu, coalesce(sum(reserved_memory_mib), 0) AS memory,
                coalesce(sum(reserved_ephemeral_mib), 0) AS ephemeral, coalesce(sum(reserved_pods), 0) AS pods,
                coalesce(sum(reserved_attachments), 0) AS attachments, coalesce(sum(reserved_disk_gib), 0) AS disk
           FROM managed_sandbox WHERE account_id = ANY($1::uuid[])`, [accounts])).rows;
      return {
        pool: {
          cpu: Number(p.cpu_millis_reserved), memory: Number(p.memory_bytes_reserved), ephemeral: Number(p.ephemeral_bytes_reserved),
          pods: p.pods_reserved, attachments: p.attachments_reserved, users: p.active_users_reserved, disk: Number(p.durable_bytes_reserved),
        },
        rows: {
          cpu: Number(s.cpu), memory: Number(s.memory) * 2 ** 20, ephemeral: Number(s.ephemeral) * 2 ** 20,
          pods: Number(s.pods), attachments: Number(s.attachments), users: 0, disk: Number(s.disk) * 2 ** 30,
        },
      };
    };
    const counts = async (accountId: string) => ({
      running: await db.managedSandbox.count({ where: { accountId, reservedPods: { gt: 0 } } }),
      kept: await db.managedSandbox.count({ where: { accountId, reservedDiskGiB: { gt: 0 } } }),
      rows: await db.managedSandbox.count({ where: { accountId } }),
    });

    return { profile, poolId, account, create, wake, row, move, stop, ledger, counts };
  };

  await t.test('(1) the sandbox pool is a row keyed by the sandbox namespace, with every dimension and the Ceph bytes', async () => {
    const w = await environment({ cpu: '4', memory: '16Gi', ephemeralStorage: '8Gi', pods: 8, attachments: 8, storage: '1Ti' });
    const [p] = (await sql.query(`SELECT * FROM managed_runner_capacity WHERE id = $1`, [w.poolId])).rows;
    assert.equal(p.cluster_key, w.profile.clusterKey);
    assert.equal(p.namespace, 'orbit-cloud-sandboxes');
    assert.deepEqual(
      [Number(p.cpu_millis), Number(p.memory_bytes), Number(p.ephemeral_bytes), p.pods, p.attachments, p.active_users, Number(p.storage_usable_bytes), Number(p.storage_headroom_bytes)],
      [4000, 16 * 2 ** 30, 8 * 2 ** 30, 8, 8, 0, 2 ** 40, 0],
    );
    assert.equal(await sandboxPool(db, w.profile), w.poolId, 'one row per environment');

    const accountId = await w.account();
    const made = await w.create(accountId);
    assert.equal(made.state, 'RESOLVING');
    assert.deepEqual(
      [made.cpu, made.memoryMiB, made.diskGiB, made.reservedCpu, made.reservedMemoryMiB, made.reservedEphemeralMiB, made.reservedPods, made.reservedAttachments, made.reservedDiskGiB],
      [1000, 4096, 10, 1000, 4096, SANDBOX_EPHEMERAL_MIB, 1, 1, SANDBOX_SIZE_DEFAULTS.diskGiB],
    );
    const { pool, rows } = await w.ledger([accountId]);
    assert.deepEqual(pool, rows);
    assert.equal(pool.pods, 1);
    assert.equal(pool.disk, 10 * 2 ** 30);
  });

  await t.test('(2) a third running sandbox is refused with the running ones listed', async () => {
    const w = await environment();
    const accountId = await w.account();
    const first = await w.create(accountId);
    const second = await w.create(accountId, { imageRef: 'postgres:17' });
    const third = await refusal(w.create(accountId));
    assert.equal(third.code, 'SANDBOX_RUNNING_LIMIT');
    assert.match(third.message, /at most 2 sandboxes at once, and 2 are running/);
    assert.deepEqual(third.sandboxes!.map((s) => s.id).sort(), [first.id, second.id].sort());
    assert.deepEqual(await w.counts(accountId), { running: 2, kept: 2, rows: 2 }, 'a refusal writes nothing');

    // One STOPPING still holds its compute, so it still counts.
    await w.move(accountId, first.id, 'STOPPING', { hasRun: true });
    assert.equal((await refusal(w.create(accountId))).code, 'SANDBOX_RUNNING_LIMIT');

    // A wake beyond the cap is refused the same way, and the sandbox stays stopped.
    await w.stop(accountId, first.id);
    const replacement = await w.create(accountId);
    const woken = await refusal(w.wake(accountId, first.id));
    assert.equal(woken.code, 'SANDBOX_RUNNING_LIMIT');
    assert.deepEqual(woken.sandboxes!.map((s) => s.id).sort(), [second.id, replacement.id].sort());
    assert.equal((await w.row(first.id)).state, 'STOPPED');
    assert.equal((await w.row(first.id)).reservedPods, 0);

    // Another account's cap is its own.
    await w.create(await w.account());
  });

  await t.test('(3) a sixth kept sandbox is refused with the stopped ones and their purge dates listed', async () => {
    const w = await environment();
    const accountId = await w.account();
    const stopped: { id: string; purgeAt: string }[] = [];
    for (let i = 0; i < 4; i += 1) {
      const made = await w.create(accountId);
      const purgeAt = new Date(Date.UTC(2027, 0, 10 - i));
      await w.stop(accountId, made.id, purgeAt);
      stopped.push({ id: made.id, purgeAt: purgeAt.toISOString() });
    }
    const running = await w.create(accountId);
    const sixth = await refusal(w.create(accountId));
    assert.equal(sixth.code, 'SANDBOX_KEPT_LIMIT');
    assert.match(sixth.message, /keeps at most 5 sandboxes, running and stopped, and 5 are kept/);
    assert.deepEqual(
      sixth.sandboxes!.map((s) => ({ id: s.id, purgeAt: s.purgeAt })),
      [...stopped].sort((a, b) => a.purgeAt.localeCompare(b.purgeAt)),
      'the stopped ones, soonest purge first; the running one is not among them',
    );
    assert.ok(!sixth.sandboxes!.some((s) => s.id === running.id));
    assert.deepEqual(await w.counts(accountId), { running: 1, kept: 5, rows: 5 });

    // A wake takes no new volume, so it is not held to the kept cap.
    assert.equal((await w.wake(accountId, stopped[0].id)).state, 'WAKING');
    // Purging one makes room for one.
    await w.move(accountId, stopped[1].id, 'PURGED', { purgeReason: 'AGENT', purgedAt: new Date() });
    await w.stop(accountId, running.id);
    await w.create(accountId);

    // One that failed before it first ran is never kept (§6), even while its volume still waits to be deleted.
    const other = await w.account();
    for (let i = 0; i < 4; i += 1) await w.stop(other, (await w.create(other)).id);
    const failing = await w.create(other);
    await inSandboxAccount(db, other, async (tx) => {
      await tx.managedSandbox.update({ where: { id: failing.id }, data: { state: 'FAILED' } });
      await releaseSandboxCompute(tx, w.poolId, failing.id);
    });
    await w.create(other);
  });

  await t.test('(4) one over a ceiling, or with no room in the pool, is refused and nothing is written', async () => {
    const w = await environment();
    const accountId = await w.account();
    for (const [key, ceiling] of Object.entries(SANDBOX_SIZE_CEILINGS)) {
      for (const asked of [ceiling + 1, 0, 1.5]) {
        const refused = await refusal(w.create(accountId, { [key]: asked }));
        assert.equal(refused.code, 'SANDBOX_SIZE_OVER_CEILING', `${key} = ${asked}`);
        assert.equal(refused.dimension, key);
        assert.match(refused.message, new RegExp(`from 1 to ${ceiling};`));
      }
    }
    assert.deepEqual(await w.counts(accountId), { running: 0, kept: 0, rows: 0 });
    assert.equal((await w.ledger([accountId])).pool.pods, 0);
    const atCeiling = await w.create(accountId, { ...SANDBOX_SIZE_CEILINGS });
    assert.equal(atCeiling.reservedDiskGiB, 20);

    for (const [budget, over, short] of [
      [{ cpu: '1500m' }, {}, 'cpu'],
      [{ memory: '6Gi' }, {}, 'memory'],
      [{ ephemeralStorage: '1Gi' }, {}, 'ephemeralStorage'],
      [{ pods: 1 }, {}, 'pods'],
      [{ attachments: 1 }, {}, 'attachments'],
      [{ storage: '25Gi' }, { diskGiB: 20 }, 'storage'],
    ] as const) {
      const small = await environment(budget);
      const first = await small.account();
      const second = await small.account();
      await small.create(first, over);
      const refused = await refusal(small.create(second, over));
      assert.equal(refused.code, 'SANDBOX_NO_CAPACITY', short);
      assert.ok(refused.short!.includes(short), `${short} in ${refused.short}`);
      assert.deepEqual(await small.counts(second), { running: 0, kept: 0, rows: 0 });
      const { pool, rows } = await small.ledger([first, second]);
      assert.deepEqual(pool, rows, 'a refusal takes nothing, not even the dimensions that fit');
    }

    // A wake with no room is refused too, and the sandbox keeps its disk.
    const one = await environment({ pods: 1 });
    const owner = await one.account();
    const asleep = await one.create(owner);
    await one.stop(owner, asleep.id);
    await one.create(await one.account());
    const refused = await refusal(one.wake(owner, asleep.id));
    assert.equal(refused.code, 'SANDBOX_NO_CAPACITY');
    assert.deepEqual(refused.short, ['pods']);
    assert.equal((await one.row(asleep.id)).state, 'STOPPED');
    assert.equal((await one.row(asleep.id)).reservedDiskGiB, 10);
  });

  await t.test('(5) twenty concurrent creates never pass either cap', async () => {
    const w = await environment();
    const outcomes = async (accountId: string) => {
      const settled = await Promise.allSettled(Array.from({ length: 20 }, () => w.create(accountId)));
      return {
        made: settled.filter((s) => s.status === 'fulfilled').length,
        codes: settled.flatMap((s) => (s.status === 'rejected' ? [(s.reason.getResponse?.() as Refusal)?.code ?? String(s.reason)] : [])),
      };
    };

    // From nothing: the running cap is the one met.
    for (let round = 0; round < 5; round += 1) {
      const accountId = await w.account();
      const { made, codes } = await outcomes(accountId);
      assert.equal(made, SANDBOX_RUNNING_CAP);
      assert.deepEqual(codes, Array(18).fill('SANDBOX_RUNNING_LIMIT'));
      assert.deepEqual(await w.counts(accountId), { running: 2, kept: 2, rows: 2 });
      const { pool, rows } = await w.ledger([accountId]);
      assert.equal(rows.pods, 2);
      assert.deepEqual(pool, rows, 'the eighteen refused took nothing');
      for (const s of await db.managedSandbox.findMany({ where: { accountId } })) await w.move(accountId, s.id, 'PURGED');
      assert.equal((await w.ledger([accountId])).pool.pods, 0);
    }

    // With four kept and stopped: the kept cap is the one met, and one create gets the last place.
    for (let round = 0; round < 3; round += 1) {
      const accountId = await w.account();
      for (let i = 0; i < SANDBOX_KEPT_CAP - 1; i += 1) await w.stop(accountId, (await w.create(accountId)).id);
      const { made, codes } = await outcomes(accountId);
      assert.equal(made, 1);
      assert.deepEqual(codes, Array(19).fill('SANDBOX_KEPT_LIMIT'));
      assert.deepEqual(await w.counts(accountId), { running: 1, kept: 5, rows: 5 });
      for (const s of await db.managedSandbox.findMany({ where: { accountId } })) await w.move(accountId, s.id, 'PURGED');
    }

    // Creates, wakes and stops at once: neither cap is passed at any moment they are looked at.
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
      ...Array.from({ length: 20 }, () => w.create(accountId)),
      ...asleep.flatMap((id) => [w.wake(accountId, id), w.wake(accountId, id)]),
      w.stop(accountId, live.id),
    ]);
    done = true;
    await watching;
    seen.push(await w.counts(accountId));
    assert.ok(seen.every((c) => c.running <= 2 && c.kept <= 5), JSON.stringify(seen.filter((c) => c.running > 2 || c.kept > 5)));
    const { pool, rows } = await w.ledger([accountId]);
    assert.deepEqual(pool, rows);
  });

  await t.test('(6) each half of a reservation is released exactly once on each path', async () => {
    const w = await environment();
    const accountId = await w.account();
    const settled = async () => {
      const { pool, rows } = await w.ledger([accountId]);
      assert.deepEqual(pool, rows);
      return pool;
    };
    /** Twenty releases of both halves at once, then once more: how many of each gave something back. */
    const releaseOften = async (id: string) => {
      const releases = await Promise.all(Array.from({ length: 20 }, () =>
        inSandboxAccount(db, accountId, async (tx) => ({
          compute: await releaseSandboxCompute(tx, w.poolId, id),
          disk: await releaseSandboxDisk(tx, w.poolId, id),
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
    assert.deepEqual(await settled(), { cpu: 0, memory: 0, ephemeral: 0, pods: 0, attachments: 0, users: 0, disk: 10 * 2 ** 30 });

    // A wake takes compute again; its failure (WAKING) gives compute back once and keeps the disk, and it can be woken again.
    assert.equal((await w.wake(accountId, busy.id)).state, 'WAKING');
    assert.equal((await settled()).pods, 1);
    await setState(busy.id, 'FAILED', true);
    assert.deepEqual(await releaseOften(busy.id), { compute: 1, disk: 0 });
    assert.equal((await settled()).disk, 10 * 2 ** 30);
    assert.equal((await w.wake(accountId, busy.id)).state, 'WAKING');
    await setState(busy.id, 'STOPPED', true);
    assert.deepEqual(await releaseOften(busy.id), { compute: 1, disk: 0 });

    // Purge of a stopped one: disk once.
    await setState(busy.id, 'PURGED', true);
    assert.deepEqual(await releaseOften(busy.id), { compute: 0, disk: 1 });
    assert.deepEqual(await releaseOften(busy.id), { compute: 0, disk: 0 });
    assert.equal((await settled()).disk, 0);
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
    assert.deepEqual(await settled(), { cpu: 0, memory: 0, ephemeral: 0, pods: 0, attachments: 0, users: 0, disk: 0 });

    // A release that is rolled back releases nothing, and is taken again by the retry.
    const rolled = await w.create(accountId);
    await setState(rolled.id, 'STOPPED', true);
    await assert.rejects(inSandboxAccount(db, accountId, async (tx) => {
      assert.equal(await releaseSandboxCompute(tx, w.poolId, rolled.id), true);
      throw new Error('after the release');
    }), /after the release/);
    assert.equal((await settled()).pods, 1);
    assert.deepEqual(await releaseOften(rolled.id), { compute: 1, disk: 0 });
    await settled();

    // Another account's sandbox is not found, rather than woken.
    await assert.rejects(w.wake(await w.account(), rolled.id), /sandbox not found/);
  });

  await t.test('(7) the profile\'s sizes are what create and wake reserve and refuse by', async () => {
    const w = await environment();
    const sizes = sandboxSizes({
      sizes: { memoryMiB: { default: 2048, ceiling: 3072 }, cpuMillis: { default: 500 }, ephemeralMiB: 512 },
    });
    const accountId = await w.account();
    const create = (over: Partial<NewSandbox> = {}) =>
      createSandbox(db, w.poolId, {
        accountId, deploymentId: 'deploy-a', imageRef: 'orbit-sandbox:latest', pvcName: `sandbox-${randomUUID()}`,
        stateDeadlineAt: new Date(Date.now() + 60_000), ...over,
      }, sizes);
    const made = await create();
    assert.deepEqual([made.reservedCpu, made.reservedMemoryMiB, made.reservedEphemeralMiB, made.reservedDiskGiB], [500, 2048, 512, 10], 'the profile\'s defaults, ephemeral and the rest as before');
    // 4096 MiB is the built-in default and now over the profile's ceiling of 3072.
    const over = await refusal(create({ memoryMiB: 4096 }));
    assert.equal(over.code, 'SANDBOX_SIZE_OVER_CEILING');
    assert.equal(over.dimension, 'memoryMiB');
    assert.match(over.message, /from 1 to 3072;/);
    await create({ memoryMiB: 3072 });
    assert.equal((await w.counts(accountId)).rows, 2);

    // A wake reserves the profile's ephemeral figure and refuses by its ceiling too.
    await w.stop(accountId, made.id);
    const wakeWith = (over: { memoryMiB?: number }) =>
      wakeSandbox(db, w.poolId, { accountId, sandboxId: made.id, runsForSessionId: null, stateDeadlineAt: new Date(Date.now() + 60_000), ...over }, sizes);
    assert.equal((await refusal(wakeWith({ memoryMiB: 3073 }))).code, 'SANDBOX_SIZE_OVER_CEILING');
    const woken = await wakeWith({ memoryMiB: 3072 });
    assert.deepEqual([woken.reservedMemoryMiB, woken.reservedEphemeralMiB], [3072, 512]);
    const { pool, rows } = await w.ledger([accountId]);
    assert.deepEqual(pool, rows, 'the pool holds what the rows do');
  });
});
