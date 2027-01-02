/**
 * What the capacity gauges read (metrics/capacity-metrics.ts), held against a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/metrics/capacity-metrics.pg.spec.ts
 *
 * The pools, the sandboxes and their reservations are written by admission's own functions (syncCapacityPool,
 * reserveCapacity, createSandbox), so the gauges are held to what admission enforces; the rest with SQL.
 *
 *  - the managed runner pool: the budgets and reservations of the pools the profile names, summed; the fullest single
 *    pool's ratio for each resource, storage against usable less headroom; the volumes holding a storage share; and a
 *    pool the profile does not name left out of all of them;
 *  - sandboxes: by state, what they hold, and the accounts at the kept cap;
 *  - the sandbox queue (docs/sandbox-design.md §16.7), from sandboxes the real lifecycle queued behind a quota that
 *    refuses by size: its length by kind and cause, the oldest wait and what is asked for; queued compute left out of the
 *    reserved figure; and, from the history lines the lifecycle wrote
 *    as each left the queue, the wait histogram and the count of each ending;
 *  - the store: the bytes of s3 blobs whose bytes are still kept, and no local one;
 *  - Drive accounts: at 80% and 100% of the quota that applies (their own, else the default), the highest ratio, and
 *    neither an unlimited nor a closed account;
 *  - a source this deployment does not have is not read.
 *
 * Counts that span the database are taken as the difference from a read before the rows were written.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { reserveCapacity, syncCapacityPool, type CapacityBudget, type ComputeAmounts } from '../managed-runners/managed-runner-capacity';
import {
  createSandbox,
  inSandboxAccount,
  releaseSandboxCompute,
  SANDBOX_EPHEMERAL_MIB,
  SANDBOX_KEPT_CAP,
  sandboxSizes,
} from '../managed-runners/managed-sandbox-capacity';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { queueWorld } from '../test-support/sandbox-queue-world';
import { readCapacityGauges, type CapacitySources } from './capacity-metrics';

const URL_ = process.env.COORDINATOR_PG_URL;

const MIB = 2 ** 20;
const GIB = 2 ** 30;

test('the capacity gauges read the pools, the sandboxes, the store and the Drive accounts as admission counts them', {
  skip: !URL_, concurrency: 1, timeout: 120_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const account = async () => (await prisma.user.create({ data: { email: `capacity-${randomUUID()}@capacity-metrics.invalid`, name: 'capacity' } })).id;

  await t.test('the managed runner pools the profile names: sums, the fullest pool, and the volumes', async () => {
    const clusterKey = `capacity-metrics-${randomUUID()}`;
    const budget = (over: Partial<CapacityBudget> = {}): CapacityBudget => ({
      cpuMillis: 8_000, memoryBytes: 32 * GIB, ephemeralBytes: 40 * GIB, pods: 10, attachments: 10, activeUsers: 10,
      storageUsableBytes: 200 * GIB, storageHeadroomBytes: 20 * GIB, ...over,
    });
    const share = (runners: number): ComputeAmounts => ({
      cpuMillis: 500 * runners, memoryBytes: 2 * GIB * runners, ephemeralBytes: 4 * GIB * runners, pods: runners, attachments: runners, activeUsers: runners,
    });
    // Two Docker channel hosts, each a pool of its own, and a pool of an environment the profile no longer names.
    const one = await syncCapacityPool(prisma, { clusterKey, namespace: 'host-1' }, budget());
    const two = await syncCapacityPool(prisma, { clusterKey, namespace: 'host-2' }, budget({ cpuMillis: 4_000, activeUsers: 4, storageUsableBytes: 100 * GIB, storageHeadroomBytes: 10 * GIB }));
    const gone = await syncCapacityPool(prisma, { clusterKey, namespace: 'host-gone' }, budget());
    assert.equal(await reserveCapacity(prisma, one.id, share(2), { durableBytes: 45 * GIB }), true);
    assert.equal(await reserveCapacity(prisma, two.id, share(3), { durableBytes: 81 * GIB }), true);
    assert.equal(await reserveCapacity(prisma, gone.id, share(9), { durableBytes: 170 * GIB }), true);

    /** A mapping whose recorded share is `storage` bytes of `pool`, and compute or none. */
    const mapping = async (pool: string, namespace: string, storage: number | null, compute: boolean) => {
      const ownerId = await account();
      const runnerId = randomUUID();
      await prisma.runner.create({ data: { id: runnerId, ownerId, name: `capacity ${runnerId.slice(0, 8)}`, tokenHash: randomUUID() } });
      const at = new Date().toISOString();
      await prisma.managedRunner.create({
        data: {
          ownerId, runnerId, clusterKey, namespace, pvcName: `mr-data-${runnerId}`,
          reservation: {
            version: 1, pool,
            storage: storage === null ? null : { durableBytes: storage, reservedAt: at },
            compute: compute ? { ...share(1), reservedAt: at, generation: 1 } : null,
          },
        },
      });
    };
    await mapping(one.id, 'host-1', 20 * GIB, true);
    await mapping(one.id, 'host-1', 25 * GIB, false); // asleep: its volume still holds its share
    await mapping(two.id, 'host-2', 81 * GIB, true);
    await mapping(two.id, 'host-2', null, true); // admitted, its volume not reserved: not a volume
    await mapping(gone.id, 'host-gone', 170 * GIB, true);

    const sources: CapacitySources = { pools: [{ clusterKey, namespace: 'host-1' }, { clusterKey, namespace: 'host-2' }], sandboxes: false };
    const { pool } = await readCapacityGauges(prisma, sources);
    assert.ok(pool);
    assert.equal(pool.pools, 2);
    assert.deepEqual(pool.limit, { cpu: 12, memory: 64 * GIB, ephemeral_storage: 80 * GIB, pods: 20, attachments: 20, active_users: 14 });
    assert.deepEqual(pool.reserved, { cpu: 2.5, memory: 10 * GIB, ephemeral_storage: 20 * GIB, pods: 5, attachments: 5, active_users: 5 });
    // Each resource's ratio is its fullest pool's, which a ratio of the sums would hide: host-2 holds 3 of its 4 users
    // (the sums say 5 of 14) and 81 of its 90 admissible GiB (the sums say 126 of 270).
    assert.deepEqual(pool.fullestRatio, {
      cpu: 1_500 / 4_000, memory: 6 / 32, ephemeral_storage: 12 / 40, pods: 3 / 10, attachments: 3 / 10, active_users: 3 / 4, storage: 81 / 90,
    });
    assert.deepEqual(pool.storage, { usableBytes: 300 * GIB, headroomBytes: 30 * GIB, reservedBytes: 126 * GIB, volumes: 3 });

    // One pool, as on Kubernetes: its ratio is its reserved over its limit.
    const single = (await readCapacityGauges(prisma, { pools: [{ clusterKey, namespace: 'host-1' }], sandboxes: false })).pool!;
    assert.equal(single.pools, 1);
    assert.equal(single.fullestRatio.cpu, single.reserved.cpu / single.limit.cpu);
    assert.equal(single.fullestRatio.storage, single.storage.reservedBytes / (single.storage.usableBytes - single.storage.headroomBytes));
    assert.equal(single.storage.volumes, 2);

    // A profile whose pool has no row yet (nothing was ever admitted): zeros, not an error.
    const unseen = (await readCapacityGauges(prisma, { pools: [{ clusterKey, namespace: 'host-new' }], sandboxes: false })).pool!;
    assert.equal(unseen.pools, 0);
    assert.deepEqual(unseen.fullestRatio, { cpu: 0, memory: 0, ephemeral_storage: 0, pods: 0, attachments: 0, active_users: 0, storage: 0 });
    assert.deepEqual(unseen.storage, { usableBytes: 0, headroomBytes: 0, reservedBytes: 0, volumes: 0 });
  });

  await t.test('sandboxes by state, what they hold, and the accounts at the running and kept caps', async () => {
    const sources: CapacitySources = { pools: null, sandboxes: true };
    const before = (await readCapacityGauges(prisma, sources)).sandboxes!;
    const create = async (accountId: string) => (await createSandbox(prisma, {
      accountId, deploymentId: 'capacity-metrics', imageRef: 'orbit-sandbox:latest', pvcName: `sandbox-${randomUUID()}`,
      stateDeadlineAt: new Date(Date.now() + 60_000),
    })).created.id;
    const settle = (id: string, state: 'RUNNING' | 'STOPPED') => prisma.managedSandbox.update({ where: { id }, data: { state, hasRun: true } });
    const stop = (accountId: string, id: string) => inSandboxAccount(prisma, accountId, async (tx) => {
      await tx.managedSandbox.update({ where: { id }, data: { state: 'STOPPED', hasRun: true } });
      await releaseSandboxCompute(tx, id);
    });

    const { cpuMillis, memoryMiB, diskGiB } = sandboxSizes(undefined).defaults;
    // A: two running. B: a thousand kept, the kept limit: one stopped as a stop leaves it,
    // 998 more written as such rows are, and one still resolving.
    const a = await account();
    for (let i = 0; i < 2; i += 1) await settle(await create(a), 'RUNNING');
    const b = await account();
    await stop(b, await create(b));
    await prisma.managedSandbox.createMany({
      data: Array.from({ length: SANDBOX_KEPT_CAP - 2 }, () => ({
        accountId: b, deploymentId: 'capacity-metrics', imageRef: 'orbit-sandbox:latest', pvcName: `sandbox-${randomUUID()}`,
        cpu: cpuMillis, memoryMiB, diskGiB, reservedDiskGiB: diskGiB, state: 'STOPPED' as const, hasRun: true,
      })),
    });
    await create(b);
    // C: one running, under the kept cap.
    await settle(await create(await account()), 'RUNNING');

    const after = (await readCapacityGauges(prisma, sources)).sandboxes!;
    const delta = <K extends string>(now: Record<K, number>, then: Record<K, number>) =>
      Object.fromEntries(Object.keys(now).map((key) => [key, now[key as K] - then[key as K]]).filter(([, value]) => value !== 0));
    assert.deepEqual(delta(after.states, before.states), { running: 3, stopped: SANDBOX_KEPT_CAP - 1, resolving: 1 });
    // Compute is held by the four that have not stopped; disk by all of them.
    assert.deepEqual(delta(after.reserved, before.reserved), {
      cpu: (4 * cpuMillis) / 1000, memory: 4 * memoryMiB * MIB, ephemeral_storage: 4 * SANDBOX_EPHEMERAL_MIB * MIB,
      pods: 4, attachments: 4, disk: (2 + SANDBOX_KEPT_CAP + 1) * diskGiB * GIB,
    });
    assert.deepEqual(delta(after.accountsAtLimit, before.accountsAtLimit), { kept: 1 });

    // A create at the limit recycles (docs/sandbox-design.md §5): the purged sandbox is not kept, even while its
    // volume is still to delete, so the account is at the limit and not over it; nor is a CANCELLED one.
    const cancelledId = await create(a);
    await inSandboxAccount(prisma, a, async (tx) => {
      await tx.managedSandbox.update({ where: { id: cancelledId }, data: { state: 'CANCELLED', stopReason: 'AGENT', stoppedAt: new Date() } });
      await releaseSandboxCompute(tx, cancelledId);
    });
    await settle(await create(b), 'RUNNING');
    assert.equal(await prisma.managedSandbox.count({ where: { accountId: b, state: 'PURGED', purgeReason: 'RECYCLED', reservedDiskGiB: { gt: 0 } } }), 1);
    assert.equal(await prisma.managedSandbox.count({ where: { accountId: b, reservedDiskGiB: { gt: 0 }, NOT: { state: 'PURGED' } } }), SANDBOX_KEPT_CAP);
    const recycled = (await readCapacityGauges(prisma, sources)).sandboxes!;
    assert.equal(recycled.states.cancelled - before.states.cancelled, 1);
    assert.deepEqual(delta(recycled.accountsAtLimit, before.accountsAtLimit), { kept: 1 });

    // The youngest one deleted for room in the last 24 hours: not an older one, one deleted earlier, or one its agent deleted.
    const HOUR = 3_600_000;
    const now = Date.now();
    const youngest = async () => (await readCapacityGauges(prisma, sources)).sandboxes!.recycledYoungestAgeSeconds;
    await prisma.managedSandbox.updateMany({ where: { purgeReason: 'RECYCLED' }, data: { purgedAt: new Date(now - 25 * HOUR), stoppedAt: new Date(now - 26 * HOUR) } });
    assert.equal(await youngest(), null, 'none deleted for room in the last 24 hours');
    const gone = (purgeReason: 'RECYCLED' | 'AGENT', stoppedHours: number) => ({
      accountId: a, deploymentId: 'capacity-metrics', imageRef: 'orbit-sandbox:latest', pvcName: `sandbox-${randomUUID()}`,
      cpu: cpuMillis, memoryMiB, diskGiB, state: 'PURGED' as const, hasRun: true, purgeReason,
      purgedAt: new Date(now - HOUR), stoppedAt: new Date(now - (1 + stoppedHours) * HOUR),
    });
    await prisma.managedSandbox.createMany({ data: [gone('RECYCLED', 200), gone('RECYCLED', 100), gone('AGENT', 2)] });
    assert.equal(await youngest(), 100 * 3600);
  });

  await t.test('the sandbox queue: length, oldest wait and demand now; the wait histogram and the endings from its history', async () => {
    const sources: CapacitySources = { pools: null, sandboxes: true };
    const read = async () => (await readCapacityGauges(prisma, sources)).sandboxes!;
    const SECOND = 1000;
    const w = await queueWorld(prisma);
    const [x, a, c, k] = [await w.account(), await w.account(), await w.account(), await w.account()];
    const asleep = await w.stopped(k, (await w.made(k)).id);
    const before = await read();
    const none = { quota: 0, scheduler: 0, behind: 0 };
    assert.deepEqual([before.queue.length, before.queue.oldestWaitSeconds], [{ create: none, wake: none }, 0], 'nothing is queued yet');

    // One core of room, held. Three creates and a wake are queued behind it, a second apart.
    w.quota({ 'requests.cpu': '666m' });
    const holder = await w.made(x);
    const large = await w.made(a, { cpuMillis: 2000 });
    w.later(SECOND);
    const second = await w.made(x);
    w.later(SECOND);
    const waking = await w.lifecycle.wake({ accountId: k, sandboxId: asleep.id, runsForSessionId: null });
    w.later(SECOND);
    const last = await w.made(c);
    assert.deepEqual([holder.state, large.state, second.state, waking.state, last.state], ['RUNNING', 'QUEUED', 'QUEUED', 'QUEUED', 'QUEUED']);

    const queued = await read();
    const delta = <K extends string>(now: Record<K, number>, then: Record<K, number>) =>
      Object.fromEntries(Object.keys(now).map((key) => [key, now[key as K] - then[key as K]]).filter(([, value]) => value !== 0));
    // By why they wait: the large one and the next were refused by the quota; the wake and the last create queued at
    // the call behind a request no larger.
    assert.deepEqual(queued.queue.length, { create: { quota: 2, scheduler: 0, behind: 1 }, wake: { quota: 0, scheduler: 0, behind: 1 } });
    assert.equal(queued.states.queued - before.states.queued, 4);
    // What they ask for together: 2 + 1 + 1 + 1 cores, and the memory that follows each.
    const rows = await prisma.managedSandbox.findMany({ where: { id: { in: [large.id, second.id, asleep.id, last.id] } } });
    assert.deepEqual(queued.queue.requested, {
      cpu: 5, memory: rows.reduce((sum, row) => sum + row.reservedMemoryMiB, 0) * MIB,
    });
    assert.ok(queued.queue.requested.memory > 0);
    // The oldest wait is from the earliest request's own time, whatever queued it: the lifecycle's clock here.
    const waited = (Date.now() - large.requestedAt.getTime()) / 1000;
    assert.ok(Math.abs(queued.queue.oldestWaitSeconds - waited) < 30, `${queued.queue.oldestWaitSeconds} s, not about ${waited} s`);
    // Reserved leaves the queued compute out: of the five, only the holder's core and Pod are room held in the cluster.
    const held = delta(queued.reserved, before.reserved);
    assert.deepEqual([held.cpu, held.pods, held.attachments], [1, 1, 1]);
    assert.deepEqual(delta(queued.accountsAtLimit, before.accountsAtLimit), {});

    // Each way out of the queue. Cancelled: the agent stops the large one, 3 seconds after it was queued.
    await w.lifecycle.stop(a, large.id, 'AGENT');
    await w.settle(large.id);
    // Started, 47 seconds after it was queued: the holder stops, and the pass 3 seconds on gives its core away.
    w.later(42 * SECOND);
    await w.stopped(x, holder.id);
    w.later(3 * SECOND);
    await w.lifecycle.queuePass();
    assert.equal((await w.settle(second.id)).state, 'RUNNING');
    await w.settle(last.id);
    // Started, 709 seconds after it was queued: the wake, when that one stops.
    w.later(11 * 60 * SECOND);
    await w.stopped(x, second.id);
    w.later(3 * SECOND);
    await w.lifecycle.queuePass();
    assert.equal((await w.settle(asleep.id)).state, 'RUNNING');
    // Started after hours: with no limit (S35) the last create waits 3 hours more, then runs when the wake stops.
    const waiting = await w.settle(last.id);
    assert.deepEqual([waiting.state, waiting.stateDeadlineAt], ['QUEUED', null]);
    w.later(3 * 3600 * SECOND);
    for (const id of await w.lifecycle.due(100)) if (id === last.id) await w.lifecycle.advance(id);
    assert.equal((await w.row(last.id)).state, 'QUEUED');
    await w.stopped(k, asleep.id);
    w.later(3 * SECOND);
    await w.lifecycle.queuePass();
    assert.equal((await w.settle(last.id)).state, 'RUNNING');
    // Cannot fit: on another deployment, alone in its namespace, a request the quota refuses twice 30 seconds apart.
    const other = await queueWorld(prisma);
    other.quota({ 'requests.cpu': '1333m' });
    const tooLarge = await other.made(await other.account(), { cpuMillis: 4000 });
    other.later(30 * SECOND);
    await other.lifecycle.queuePass();
    assert.equal((await other.row(tooLarge.id)).state, 'FAILED');

    const lines = await prisma.managedSandboxEvent.findMany({
      where: { sandboxId: { in: [large.id, second.id, asleep.id, last.id, tooLarge.id] }, kind: 'QUEUE_ENDED' }, orderBy: { at: 'asc' },
    });
    const ended = (id: string) => lines.filter((line) => line.sandboxId === id).map((line) => `${line.queueOutcome} ${line.waitedMs}`);
    assert.deepEqual([ended(large.id), ended(second.id), ended(asleep.id), ended(last.id).at(-1), ended(tooLarge.id)],
      [['CANCELLED 3000'], ['STARTED 47000'], ['STARTED 709000'], 'STARTED 11511000', ['CANNOT_FIT 30000']]);

    const after = await read();
    assert.deepEqual(after.queue.length, { create: none, wake: none });
    assert.equal(after.queue.oldestWaitSeconds, 0, '0 with none queued');
    assert.deepEqual(after.queue.requested, { cpu: 0, memory: 0 });
    assert.deepEqual(delta(after.queue.ended, before.queue.ended), { started: 3, cancelled: 1, cannot_fit: 1 }, 'nothing timed out');
    // The histogram counts only the three that started: 47 s is under the 1-minute bound, 709 s under the 20-minute
    // one, and 11,511 s (3 h 11 min) under the 4-hour one.
    assert.deepEqual(after.queue.wait.buckets.map((count, index) => count - before.queue.wait.buckets[index]), [0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3]);
    assert.equal(after.queue.wait.count - before.queue.wait.count, 3);
    assert.equal(after.queue.wait.sumSeconds - before.queue.wait.sumSeconds, 47 + 709 + 11_511);
  });

  await t.test('the store: the bytes of s3 blobs still kept, and no local one', async () => {
    const sources: CapacitySources = { pools: null, sandboxes: false, storeQuotaBytes: 10_000 };
    const before = (await readCapacityGauges(prisma, sources)).store!;
    const blob = (sizeBytes: number, storage: 's3' | 'local', bytesDeletedAt: Date | null = null) =>
      prisma.fileBlob.create({ data: { sha256: randomBytes(32).toString('hex'), sizeBytes, storage, bytesDeletedAt } });
    await blob(6_000, 's3');
    await blob(2_500, 's3');
    await blob(900, 's3', new Date()); // its bytes are gone from the store
    await blob(70_000, 'local');
    const after = (await readCapacityGauges(prisma, sources)).store!;
    assert.equal(after.quotaBytes, 10_000);
    assert.equal(after.usedBytes - before.usedBytes, 8_500);
  });

  await t.test('Drive accounts at 80% and 100% of the quota that applies, and the highest ratio', async () => {
    const withDefault: CapacitySources = { pools: null, sandboxes: false, accountQuotaBytes: 1_000 };
    const withoutDefault: CapacitySources = { pools: null, sandboxes: false };
    const before = { withDefault: (await readCapacityGauges(prisma, withDefault)).drive, withoutDefault: (await readCapacityGauges(prisma, withoutDefault)).drive };
    const drive = async (bytes: number, quota: { custom?: number; unlimited?: boolean; closed?: boolean } = {}) => {
      const id = await account();
      await sql.query(
        `UPDATE account SET drive_quota_bytes = $2, drive_quota_unlimited = $3 WHERE id = $1`,
        [id, quota.custom ?? null, quota.unlimited ?? false]);
      if (quota.closed) await sql.query(`UPDATE "user" SET closed_at = now() WHERE id = $1`, [id]);
      await sql.query(`INSERT INTO drive_usage (owner_id, drive_bytes, computed_at) VALUES ($1, $2, now())`, [id, bytes]);
    };
    await drive(799); // under 80% of the default
    await drive(800); // at 80%
    await drive(1_000); // at its quota
    await drive(2_500, { custom: 2_000 }); // its own quota, passed by writes that raced at the limit: 125%
    await drive(1_700, { custom: 2_000 }); // 85% of its own, which the default would call full
    await drive(9_000_000, { unlimited: true });
    await drive(5_000, { closed: true });
    await account(); // no Drive at all

    const after = (await readCapacityGauges(prisma, withDefault)).drive;
    assert.equal(after.accountsAt80 - before.withDefault.accountsAt80, 4);
    assert.equal(after.accountsAt100 - before.withDefault.accountsAt100, 2);
    assert.equal(after.maxUsageRatio, 1.25);

    // No instance default: only an account with a quota of its own is under one.
    const custom = (await readCapacityGauges(prisma, withoutDefault)).drive;
    assert.equal(custom.accountsAt80 - before.withoutDefault.accountsAt80, 2);
    assert.equal(custom.accountsAt100 - before.withoutDefault.accountsAt100, 1);
    assert.equal(custom.maxUsageRatio, 1.25);

    // With billing on: Free personal accounts use 50 GiB and Pro personal accounts use 500 GiB.
    const prevBilling = process.env.ORBIT_BILLING_ENABLED;
    process.env.ORBIT_BILLING_ENABLED = 'true';
    try {
      const beforeBilling = (await readCapacityGauges(prisma, withoutDefault)).drive;
      const startPro = async (accountId: string) => {
        const billing = await prisma.billingAccount.create({ data: { accountId, currency: 'USD' } });
        const startsAt = new Date(Date.now() - 86_400_000);
        const endsAt = new Date(Date.now() + 29 * 86_400_000);
        await prisma.billingPeriod.create({
          data: {
            billingAccountId: billing.id, startsAt, endsAt, anchorDay: startsAt.getUTCDate(),
            plan: 'PRO', includedMillicoreMs: 360_000_000_000n, currency: 'USD',
            priceMicros: 15_000_000n, coreHourPriceMicros: 40_000n, renews: true,
          },
        });
      };
      const freeAt90 = await account();
      await sql.query(`INSERT INTO drive_usage (owner_id, drive_bytes, computed_at) VALUES ($1, $2, now())`, [freeAt90, 45 * GIB]);
      const freeAt100 = await account();
      await sql.query(`INSERT INTO drive_usage (owner_id, drive_bytes, computed_at) VALUES ($1, $2, now())`, [freeAt100, 50 * GIB]);
      const proAt20 = await account();
      await startPro(proAt20);
      await sql.query(`INSERT INTO drive_usage (owner_id, drive_bytes, computed_at) VALUES ($1, $2, now())`, [proAt20, 100 * GIB]);
      const proAt90 = await account();
      await startPro(proAt90);
      await sql.query(`INSERT INTO drive_usage (owner_id, drive_bytes, computed_at) VALUES ($1, $2, now())`, [proAt90, 450 * GIB]);

      const afterBilling = (await readCapacityGauges(prisma, withoutDefault)).drive;
      assert.equal(afterBilling.accountsAt80 - beforeBilling.accountsAt80, 3);
      assert.equal(afterBilling.accountsAt100 - beforeBilling.accountsAt100, 1);
    } finally {
      if (prevBilling === undefined) delete process.env.ORBIT_BILLING_ENABLED;
      else process.env.ORBIT_BILLING_ENABLED = prevBilling;
    }
  });

  await t.test('a source this deployment does not have is not read', async () => {
    const gauges = await readCapacityGauges(prisma, { pools: null, sandboxes: false });
    assert.equal(gauges.pool, null);
    assert.equal(gauges.sandboxes, null);
    assert.equal(gauges.store, null);
    // The Drive accounts are read whatever else is: with no instance default, the one over a quota of its own.
    assert.ok(gauges.drive.accountsAt100 >= 1);
  });
});
