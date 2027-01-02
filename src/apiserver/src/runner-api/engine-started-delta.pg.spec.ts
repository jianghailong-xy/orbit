/**
 * A warm reused engine streaming a plain-text reply sends no handshake and stores nothing until the
 * `assistant` event that ends the reply; until then its batches carry only `text_delta` /
 * `thinking_delta`, which are never stored. engineStartedAt must still be stamped by the first of
 * them, or the session reads as "the engine has not started your message yet" under a reply the
 * reader can watch being written. And the clients have to hear of it: they read the starting state
 * off the session row, which no engine event re-reads, so the stamp itself announces a session
 * update, once.
 *
 * scripts/run-pg-spec.sh src/apiserver/src/runner-api/engine-started-delta.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { RunEventType } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { RunnerApiController } from './runner-api.controller';

const URL = process.env.COORDINATOR_PG_URL;

test('a streamed delta stamps engineStartedAt and announces it; the runner\'s own echo does neither', {
  skip: !URL, concurrency: 1, timeout: 300_000,
}, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL!, connectionTimeoutMillis: 5_000 });
  t.after(async () => { await sql.end(); });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL!);
  // Every batch published as having changed its session's row, by session id.
  const updated: string[] = [];
  t.after(async () => { await db.$disconnect(); });
  const api = new RunnerApiController(
    db as unknown as PrismaService,
    { notifySessionQueued: () => undefined } as unknown as QueueService,
    new Proxy({}, {
      get: (_target, name) => (...args: unknown[]) => {
        // A batch that changed the row says so to publishBatch, which follows it with a session_updated.
        if (name === 'publishBatch' && args[2] === true) updated.push(String(args[0]));
      },
    }) as unknown as RealtimeService,
    {} as never,
    {} as never,
    { expand: async (_ownerId: string, content?: string) => content } as never,
    { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
  );

  const ownerId = randomUUID();
  const runnerId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `${ownerId}@engine-started.invalid`, name: 'Owner', passwordHash: 'x' },
  });
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: 'engine-started runner', tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
    },
  });

  // A claimed run whose engine has not spoken yet: RUNNING, engineStartedAt cleared by the claim.
  async function claimedSession() {
    return db.session.create({
      data: {
        ownerId, creatorId: ownerId, assignedRunnerId: runnerId, provider: 'claude', model: null,
        title: 'engine-started session', prompt: 'hello', turnState: 'IN_FLIGHT',
        engineStartedAt: null, dispatchOrigin: SessionDispatchOrigin.USER,
      },
      select: { id: true },
    });
  }

  async function engineStartedAt(sessionId: string): Promise<Date | null> {
    const row = await db.session.findUniqueOrThrow({
      where: { id: sessionId }, select: { engineStartedAt: true },
    });
    return row.engineStartedAt;
  }

  const ts = () => new Date().toISOString();

  await t.test('a batch of deltas alone ends the starting state', async () => {
    const s = await claimedSession();
    await api.events({ id: runnerId }, s.id, {
      events: [
        { seq: 2, type: RunEventType.THINKING_DELTA, ts: ts(), payload: { text: 'Let me' } },
        { seq: 3, type: RunEventType.TEXT_DELTA, ts: ts(), payload: { text: 'Part one' } },
      ],
    });
    assert.ok(await engineStartedAt(s.id), 'the first streamed text proves the engine is on the message');
    assert.deepEqual(updated.filter((id) => id === s.id), [s.id], 'the clients are told the row changed');
    const stamp = await engineStartedAt(s.id);
    await api.events({ id: runnerId }, s.id, {
      events: [{ seq: 4, type: RunEventType.TEXT_DELTA, ts: ts(), payload: { text: ' and two' } }],
    });
    assert.deepEqual(await engineStartedAt(s.id), stamp, 'the stamp is one-shot per run');
    assert.deepEqual(updated.filter((id) => id === s.id), [s.id], 'and so is its announcement');
    const stored = await sql.query(`SELECT count(*)::int AS n FROM run_event WHERE session_id = $1::uuid`, [s.id]);
    assert.equal(stored.rows[0].n, 0, 'the deltas themselves are still not stored');
  });

  await t.test('the runner\'s user echo alone leaves the session starting', async () => {
    const s = await claimedSession();
    await api.events({ id: runnerId }, s.id, {
      events: [{ seq: 1, type: RunEventType.USER, ts: ts(), payload: { text: 'hello' } }],
    });
    assert.equal(await engineStartedAt(s.id), null);
    assert.deepEqual(updated.filter((id) => id === s.id), [], 'nothing changed on the row to announce');
  });

  /** The case in the owner's second screenshot: a cold start, stamped by the runtime's `init`. */
  await t.test('a runtime handshake stamps and announces it too', async () => {
    const s = await claimedSession();
    await api.events({ id: runnerId }, s.id, {
      events: [{ seq: 1, type: RunEventType.SYSTEM, ts: ts(), payload: { subtype: 'init' } }],
    });
    assert.ok(await engineStartedAt(s.id));
    assert.deepEqual(updated.filter((id) => id === s.id), [s.id]);
  });

  /** Over the runner link, live deltas travel in LiveBatches and the runner sends one durable stream_start. */
  await t.test('a runner-link stream_start boundary stamps engineStartedAt and announces it', async () => {
    const s = await claimedSession();
    await api.events({ id: runnerId }, s.id, {
      events: [
        { seq: 1, type: RunEventType.USER, ts: ts(), payload: { text: 'reply in Chinese' } },
        { seq: 2, type: RunEventType.SYSTEM, ts: ts(), payload: { subtype: 'stream_start', provider: 'antigravity' } },
      ],
    });
    assert.ok(await engineStartedAt(s.id));
    assert.deepEqual(updated.filter((id) => id === s.id), [s.id]);
    const stored = await sql.query(`SELECT count(*)::int AS n FROM run_event WHERE session_id = $1::uuid AND type = 'system'`, [s.id]);
    assert.equal(stored.rows[0].n, 1, 'stream_start carries provider so it survives the noise filter');
  });
});
