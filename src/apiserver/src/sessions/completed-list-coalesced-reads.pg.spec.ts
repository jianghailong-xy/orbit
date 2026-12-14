import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';

import { type Prisma, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { RealtimeService } from '../realtime/realtime.service';
import { fixtureFacts, type SessionFixture } from '../test-support/session-word';
import { SessionsService } from './sessions.service';

/**
 * A BIG COMPLETED LIST READ MANY TIMES AT ONCE NO LONGER STARVES THE SERVER'S TRANSACTIONS, ON REAL POSTGRESQL.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/completed-list-coalesced-reads.pg.spec.ts
 *
 * Production, 2026-12-13 15:51Z to 12-14 01:20Z: a Mac re-asked for one account's whole Completed list
 * (`GET /sessions?view=completed`, no `limit`, ~14,000 sessions, 5.2 MB) about 1,700 times an hour, giving up
 * on each after 60 s while the server went on building it. The stacked reads held the database pool and filled
 * the heap (an OOM every ~6 minutes), and every interactive transaction elsewhere on the server failed with
 * "Unable to start a transaction in the given time", ~600 an hour.
 *
 *   (a) CONTENTION: with READERS reads of a SESSIONS-row Completed list in flight on the server's own pool (the
 *       `pg` default of 10, as in production), an interactive transaction with Prisma's default maxWait still
 *       starts, and the reads cost at most two builds of the list (`coalescedList`). Before the fix every read
 *       was its own build and the transaction waited behind all of their queries.
 *   (b) FRESHNESS: a reader that asks after a write, while an older read is still running, is answered with a
 *       list that has the write in it: it never shares a read that began before it asked.
 *
 * Not destructive: every id is freshly generated and every read is scoped to its own account.
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const SESSIONS = 14_000;
const READERS = 30;

let harness: Promise<{ sql: Client; db: PrismaClient; sessions: SessionsService; builds: () => number }> | undefined;

function boot() {
  harness ??= (async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    const { prismaClientFor } = await import('../prisma/prisma-client.js');
    // The server's own client: the adapter's pool with nothing set, as DATABASE_URL leaves it in production.
    const db = prismaClientFor(URL!);
    const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
    const sessions = new SessionsService(db as unknown as PrismaService, {} as never, realtime);
    // Count the builds of a list: every read the server makes of the rows goes through `listRows`.
    let builds = 0;
    const target = sessions as unknown as { listRows: (...args: unknown[]) => Promise<unknown> };
    const listRows = target.listRows.bind(sessions);
    target.listRows = (...args: unknown[]) => { builds += 1; return listRows(...args); };
    return { sql, db, sessions, builds: () => builds };
  })();
  return harness;
}

after(async () => {
  if (!harness) return;
  const h = await harness;
  await h.db.$disconnect();
  await h.sql.end();
});

async function seedAccount(db: PrismaClient, sessions: number): Promise<{ ownerId: string; workspaceId: string }> {
  const ownerId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: `${ownerId}@completed-list.invalid`, name: 'completed', passwordHash: 'x' } });
  const runnerId = randomUUID();
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: `completed-${runnerId}`, tokenHash: `hash-${runnerId}`,
      status: 'ONLINE', capabilities: [], capabilitiesReportedAt: new Date(), maxConcurrent: 8,
    },
  });
  const workspaceId = (await db.workspace.create({ data: { ownerId, runnerId, name: `completed ${ownerId}`, enabled: true } })).id;
  const t0 = Date.parse('2026-10-01T00:00:00.000Z');
  for (let from = 0; from < sessions; from += 2_000) {
    const rows: Prisma.SessionCreateManyInput[] = [];
    for (let i = from; i < Math.min(sessions, from + 2_000); i += 1) {
      rows.push(fixtureFacts<Prisma.SessionCreateManyInput & Pick<SessionFixture, 'status'>>({
        id: randomUUID(), ownerId, creatorId: ownerId, title: `Completed session ${i} — a title of ordinary length`,
        prompt: 'p', dispatchOrigin: 'USER', workspaceId, status: 'SUCCEEDED',
        createdAt: new Date(t0 + i * 60_000), listedAt: new Date(t0 + i * 60_000 + 30_000),
        completedAt: new Date(t0 + i * 60_000 + 45_000),
        lastAssistantText: 'Recap: '.padEnd(400, 'x'),
        folderId: null, pinnedAt: null, taskId: null, runningBgJobs: [], runningBgJobActivity: {},
      }));
    }
    await db.session.createMany({ data: rows });
  }
  await db.$executeRawUnsafe('ANALYZE session');
  return { ownerId, workspaceId };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test(`${READERS} reads of a ${SESSIONS}-session Completed list leave the pool to the server's transactions`, { skip, timeout: 900_000 }, async (t) => {
  const h = await boot();
  const { ownerId } = await seedAccount(h.db, SESSIONS);
  const completed = () => h.sessions.list(ownerId, { view: 'completed' });

  // One read alone first, so the numbers below are not a cold plan cache's.
  const lone = performance.now();
  assert.equal((await completed()).length, SESSIONS);
  const loneMs = Math.round(performance.now() - lone);

  await t.test('(a) a transaction starts while the reads are in flight, and they cost at most two builds', async () => {
    const before = h.builds();
    const reads = Array.from({ length: READERS }, () => completed());
    // Let the reads reach the database before the transaction asks for a connection.
    await sleep(Math.min(1_000, Math.max(200, loneMs / 4)));
    const asked = performance.now();
    const transaction = await h.db.$transaction(async (tx) => tx.$queryRaw<Array<{ one: number }>>`SELECT 1 AS one`)
      .then(() => ({ ok: true as const, error: null }), (error: unknown) => ({ ok: false as const, error: String(error) }));
    const waitedMs = Math.round(performance.now() - asked);
    const settled = await Promise.allSettled(reads);
    const builds = h.builds() - before;
    t.diagnostic(JSON.stringify({ sessions: SESSIONS, readers: READERS, loneReadMs: loneMs, transactionMs: waitedMs, builds, transaction: transaction.error }));
    assert.ok(transaction.ok, `the transaction did not start while ${READERS} reads were in flight: ${transaction.error}`);
    for (const read of settled) {
      assert.equal(read.status, 'fulfilled', read.status === 'rejected' ? String(read.reason) : '');
      if (read.status === 'fulfilled') assert.equal(read.value.length, SESSIONS);
    }
    assert.ok(builds <= 2, `${READERS} reads of one list made ${builds} builds of it`);
  });

  await t.test('(b) a reader that asks after a write while an older read runs gets the write', async () => {
    const before = h.builds();
    const older = completed();
    while (h.builds() === before) await sleep(5);
    const done = randomUUID();
    const { workspaceId } = await h.db.session.findFirstOrThrow({ where: { ownerId }, select: { workspaceId: true } });
    await h.db.session.create({
      data: fixtureFacts<Prisma.SessionUncheckedCreateInput & Pick<SessionFixture, 'status'>>({
        id: done, ownerId, creatorId: ownerId, title: 'completed after the older read began', prompt: 'p',
        dispatchOrigin: 'USER', workspaceId, status: 'SUCCEEDED', completedAt: new Date(),
      }),
    });
    const newer = await completed();
    assert.ok(newer.some((row) => (row as { id: string }).id === done), 'the newer reader was handed the older read');
    await older;
  });
});
