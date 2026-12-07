/**
 * runnerImageAgreement over live apiserver processes, against a real PostgreSQL (managed-runner-image-agreement.ts).
 * Peers are real ControlPlaneLeaders, whose connection holds the advisory lock that is liveness, plus rows inserted by
 * hand. Held to: a peer pinning the same image agrees; NULL, `off` and `none` disagree; a row quiet for 40 s whose
 * leader holds its lock disagrees; a fresh row with no lock is ignored; a destroyed peer is gone at the next read;
 * no rows agrees.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-runner-image-agreement.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from 'pg';
import type { PrismaClient } from '@prisma/client';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { APISERVER_PROCESS_LOCK_PREFIX, ControlPlaneLeader } from '../realtime/control-plane-leader';
import { runnerImageAgreement } from './managed-runner-image-agreement';

const URL = process.env.COORDINATOR_PG_URL;
const IMAGE = `registry.invalid/orbit-cloud-runner@sha256:${'a'.repeat(64)}`;
const OTHER = `registry.invalid/orbit-cloud-runner@sha256:${'b'.repeat(64)}`;

async function until(what: string, holds: () => boolean | Promise<boolean>, withinMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!(await holds())) {
    assert.ok(Date.now() - started < withinMs, `${what}: not within ${withinMs} ms`);
    await sleep(25);
  }
}

test('runnerImageAgreement reads the live apiserver processes by their advisory lock', { skip: !URL, concurrency: 1, timeout: 120_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const leaders: ControlPlaneLeader[] = [];
  t.after(async () => {
    for (const leader of leaders) await leader.onModuleDestroy().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const holdsLock = async (id: string) => {
    const { rows: [row] } = await sql.query<{ held: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_locks l
                       WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
                         AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended($1, 0)) AS "held"`,
      [APISERVER_PROCESS_LOCK_PREFIX + id],
    );
    return row.held;
  };
  /** A real peer: its leader connects and holds its lock; its row says `image` and was last seen `quietMs` ago. */
  const peer = async (image: string | null, quietMs = 0) => {
    const leader = new ControlPlaneLeader({ databaseUrl: url, processId: randomUUID(), pollMs: 100 });
    leaders.push(leader);
    await leader.tick();
    await until('the peer holds its lock', () => holdsLock(leader.processId));
    await row(leader.processId, image, quietMs);
    return leader;
  };
  const row = (id: string, image: string | null, quietMs: number) => db.$executeRaw`
    INSERT INTO "apiserver_process" ("id", "started_at", "seen_at", "runner_image")
    VALUES (${id}::uuid, now() - interval '1 hour', now() - (${quietMs} * interval '1 millisecond'), ${image})`;
  const read = () => runnerImageAgreement(db as never, IMAGE);

  t.beforeEach(async () => {
    for (const leader of leaders.splice(0)) await leader.onModuleDestroy().catch(() => undefined);
    await db.$executeRaw`DELETE FROM "apiserver_process"`;
  });

  await t.test('agreed: every live process pins the caller’s image', async () => {
    await peer(IMAGE);
    await peer(IMAGE);
    assert.deepEqual(await read(), { agreed: true, others: [] });
  });

  await t.test('NULL disagrees', async () => {
    const leader = await peer(null);
    assert.deepEqual(await read(), { agreed: false, others: [{ id: leader.processId, image: null }] });
  });

  await t.test('off disagrees', async () => {
    const leader = await peer('off');
    assert.deepEqual(await read(), { agreed: false, others: [{ id: leader.processId, image: 'off' }] });
  });

  await t.test('none disagrees', async () => {
    const leader = await peer('none');
    assert.deepEqual(await read(), { agreed: false, others: [{ id: leader.processId, image: 'none' }] });
  });

  await t.test('another image disagrees, and the caller’s own row is read, not excluded', async () => {
    const leader = await peer(OTHER);
    assert.deepEqual(await runnerImageAgreement(db as never, OTHER), { agreed: true, others: [] });
    assert.deepEqual(await read(), { agreed: false, others: [{ id: leader.processId, image: OTHER }] });
  });

  await t.test('a 40 s quiet row whose leader holds its lock disagrees', async () => {
    const leader = await peer(OTHER, 40_000);
    assert.deepEqual(await read(), { agreed: false, others: [{ id: leader.processId, image: OTHER }] });
  });

  await t.test('a fresh row without a lock is ignored', async () => {
    await row(randomUUID(), OTHER, 0);
    await peer(IMAGE);
    assert.deepEqual(await read(), { agreed: true, others: [] });
  });

  await t.test('a destroyed peer is gone at the next read', async () => {
    const leader = await peer(OTHER);
    assert.equal((await read()).agreed, false);
    await leader.onModuleDestroy();
    await until('the lock is let go', async () => !(await holdsLock(leader.processId)));
    assert.deepEqual(await read(), { agreed: true, others: [] });
  });

  await t.test('no rows agrees', async () => {
    assert.deepEqual(await read(), { agreed: true, others: [] });
  });
});
