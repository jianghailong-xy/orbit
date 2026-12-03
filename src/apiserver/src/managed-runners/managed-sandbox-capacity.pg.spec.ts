/**
 * Sandbox admission, reservations and account caps (docs/sandbox-design.md §5, §6, §12.7;
 * managed-sandbox-capacity.ts), over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-sandbox-capacity.pg.spec.ts
 *
 *   (1) a sandbox holds its own size, and Orbit keeps no pool for the sandboxes: no capacity row is written, and the
 *       one migration 2111 deleted is not made again;
 *   (2) a third running sandbox is refused with the running ones listed, a create or a wake;
 *   (3) a sixth kept one is refused with the stopped ones and their purge dates listed;
 *   (4) one over a ceiling is refused, nothing is written, and the refusal names no total;
 *   (5) twenty concurrent creates for one account never pass either cap, nor do creates, wakes and stops at once;
 *   (6) each half of a reservation is released exactly once on each path;
 *   (7) a profile's own defaults, ceilings and ephemeral figure are what create and wake reserve and refuse by.
 *
 * No Kubernetes is involved: the states the lifecycle would set are set by the test. Whether the cluster has room is
 * the namespace's ResourceQuota's to say (sandbox-lifecycle.pg.spec.ts (9)). Each case has accounts of its own.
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
  SANDBOX_RUNNING_CAP,
  SANDBOX_SIZE_CEILINGS,
  SANDBOX_SIZE_DEFAULTS,
  sandboxSizes,
  wakeSandbox,
  type NewSandbox,
} from './managed-sandbox-capacity';

const URL = process.env.COORDINATOR_PG_URL;

interface Refusal {
  code: string;
  message: string;
  sandboxes?: { id: string; purpose: string | null; state: string; purgeAt: string | null }[];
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
    const create = (accountId: string, over: Partial<NewSandbox> = {}) => createSandbox(db, input(accountId, over));
    const wake = (accountId: string, sandboxId: string) =>
      wakeSandbox(db, { accountId, sandboxId, runsForSessionId: null, stateDeadlineAt: new Date(Date.now() + 60_000) });
    const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });

    /** The lifecycle's part, as the manager will do it: the state and both releases in one account transaction. */
    const move = async (accountId: string, id: string, state: ManagedSandboxState, over: Record<string, unknown> = {}) =>
      inSandboxAccount(db, accountId, async (tx) => {
        await tx.managedSandbox.update({ where: { id }, data: { state, ...over } });
        return { compute: await releaseSandboxCompute(tx, id), disk: await releaseSandboxDisk(tx, id) };
      });
    const stop = (accountId: string, id: string, purgeAt = new Date(Date.now() + 30 * 86_400_000)) =>
      move(accountId, id, 'STOPPED', { hasRun: true, stoppedAt: new Date(), purgeAt, stopReason: 'AGENT' });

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
      kept: await db.managedSandbox.count({ where: { accountId, reservedDiskGiB: { gt: 0 } } }),
      rows: await db.managedSandbox.count({ where: { accountId } }),
    });

    return { profile, account, create, wake, row, move, stop, held, counts };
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
      [1000, 4096, 10, 1000, 4096, SANDBOX_EPHEMERAL_MIB, 1, 1, SANDBOX_SIZE_DEFAULTS.diskGiB],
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

  await t.test('(2) a third running sandbox is refused with the running ones listed', async () => {
    const w = await environment();
    const accountId = await w.account();
    const first = await w.create(accountId, { purpose: 'Run the apiserver pg specs' });
    const second = await w.create(accountId, { imageRef: 'postgres:17' });
    const third = await refusal(w.create(accountId));
    assert.equal(third.code, 'SANDBOX_RUNNING_LIMIT');
    assert.match(third.message, /at most 2 sandboxes at once, and 2 are running/);
    assert.deepEqual(third.sandboxes!.map((s) => s.id).sort(), [first.id, second.id].sort());
    // Each is listed with what it is for, so the caller can tell which to stop; one from before the purpose says null.
    assert.deepEqual(Object.fromEntries(third.sandboxes!.map((s) => [s.id, s.purpose])), { [first.id]: 'Run the apiserver pg specs', [second.id]: null });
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
      await releaseSandboxCompute(tx, failing.id);
    });
    await w.create(other);
  });

  await t.test('(4) one over a ceiling is refused, nothing is written, and no refusal names a total', async () => {
    const w = await environment();
    const accountId = await w.account();
    for (const [key, ceiling] of Object.entries(SANDBOX_SIZE_CEILINGS)) {
      for (const asked of [ceiling + 1, 0, 1.5]) {
        const refused = await refusal(w.create(accountId, { [key]: asked }));
        assert.equal(refused.code, 'SANDBOX_SIZE_OVER_CEILING', `${key} = ${asked}`);
        assert.equal(refused.dimension, key);
        assert.match(refused.message, new RegExp(`from 1 to ${ceiling};`));
        assert.deepEqual(Object.keys(refused).sort(), ['ceiling', 'code', 'dimension', 'message'], 'the sandbox\'s own ceiling, and no cluster figure');
      }
    }
    assert.deepEqual(await w.counts(accountId), { running: 0, kept: 0, rows: 0 });
    const atCeiling = await w.create(accountId, { ...SANDBOX_SIZE_CEILINGS });
    assert.equal(atCeiling.reservedDiskGiB, 20);

    // Many accounts at their ceilings: Orbit refuses none of them for a total; the namespace's quota is the only one.
    const many = await Promise.all(Array.from({ length: 12 }, () => w.account()));
    for (const other of many) {
      await w.create(other, { ...SANDBOX_SIZE_CEILINGS });
      await w.create(other, { ...SANDBOX_SIZE_CEILINGS });
    }
    assert.equal((await w.held(many)).pods, 24, 'twenty-four sandboxes at 8 GiB: 192 GiB, more than any one quota, admitted by Orbit');
    assert.equal(await sandboxPoolRows(), 0);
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
      assert.equal((await w.held([accountId])).pods, 2, 'the eighteen refused wrote nothing');
      for (const s of await db.managedSandbox.findMany({ where: { accountId } })) await w.move(accountId, s.id, 'PURGED');
      assert.equal((await w.held([accountId])).pods, 0);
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
    assert.deepEqual(await settled(), { cpu: 0, memoryMiB: 0, ephemeralMiB: 0, pods: 0, attachments: 0, diskGiB: 10 });

    // A wake takes compute again; its failure (WAKING) gives compute back once and keeps the disk, and it can be woken again.
    assert.equal((await w.wake(accountId, busy.id)).state, 'WAKING');
    assert.equal((await settled()).pods, 1);
    await setState(busy.id, 'FAILED', true);
    assert.deepEqual(await releaseOften(busy.id), { compute: 1, disk: 0 });
    assert.equal((await settled()).diskGiB, 10);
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

  await t.test('(7) the profile\'s sizes are what create and wake reserve and refuse by', async () => {
    const w = await environment();
    const sizes = sandboxSizes({
      sizes: { memoryMiB: { default: 2048, ceiling: 3072 }, cpuMillis: { default: 500 }, ephemeralMiB: 512 },
    });
    const accountId = await w.account();
    const create = (over: Partial<NewSandbox> = {}) =>
      createSandbox(db, {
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
      wakeSandbox(db, { accountId, sandboxId: made.id, runsForSessionId: null, stateDeadlineAt: new Date(Date.now() + 60_000), ...over }, sizes);
    assert.equal((await refusal(wakeWith({ memoryMiB: 3073 }))).code, 'SANDBOX_SIZE_OVER_CEILING');
    const woken = await wakeWith({ memoryMiB: 3072 });
    assert.deepEqual([woken.reservedMemoryMiB, woken.reservedEphemeralMiB], [3072, 512]);
  });
});
