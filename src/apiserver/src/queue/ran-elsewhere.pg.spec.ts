/**
 * `ranElsewhere` on the claim and the reclaim, on real PostgreSQL: a Claude session whose newest message another runner
 * stored is said to have run elsewhere, so the runner it came back to does not resume the transcript it left there.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/queue/ran-elsewhere.pg.spec.ts
 *
 * Not destructive: every row is made here under fresh ids.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { ClaimedSession } from '@orbit/shared';
import { RunnerStatus } from '@prisma/client';
import { Client } from 'pg';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { QueueService } from './queue.service';

const URL = process.env.COORDINATOR_PG_URL;

(URL ? test : test.skip)('a claim says when the conversation last ran on another runner', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const client = new Client({ connectionString: URL });
  await client.connect();
  const db = prismaClientFor(URL);
  t.after(async () => { await db.$disconnect(); await client.end(); });
  await verifyCoordinatorPgIdentity(client);

  const ownerId = randomUUID(), a = randomUUID(), b = randomUUID(), workspaceId = randomUUID();
  await db.user.create({ data: { id: ownerId, name: 'test', email: `${ownerId}@ran-elsewhere.invalid`, passwordHash: 'test' } });
  for (const id of [a, b]) {
    await db.runner.create({ data: { id, ownerId, name: id, tokenHash: randomUUID(), status: RunnerStatus.ONLINE } });
  }
  await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId: a, name: 'a', workDir: '/a' } });

  /** A session now on runner A, whose events were stored by the runners named, in order. */
  const session = async (engine: string, events: Array<[type: string, runner: string | null]>) => {
    const id = randomUUID();
    await db.session.create({ data: { id, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: a, title: 'test',
      prompt: 'test', provider: engine, engine, runtimeSessionId: randomUUID(), numTurns: 1, turnState: null } });
    await db.runEvent.createMany({ data: events.map(([type, runner], i) => (
      { sessionId: id, seq: i + 1, type, payload: { text: 'x' }, ingestedByRunnerId: runner })) });
    return id;
  };
  const cases: Array<[name: string, id: string, elsewhere: true | undefined]> = [
    ['A, then B', await session('claude', [['user', a], ['assistant', a], ['user', b], ['assistant', b]]), true],
    ['A, then B, then a line of no conversation from A',
      await session('claude', [['assistant', a], ['assistant', b], ['system', a]]), true],
    ['A, B and A again', await session('claude', [['assistant', a], ['assistant', b], ['assistant', a]]), undefined],
    ['only A', await session('claude', [['user', a], ['assistant', a]]), undefined],
    ['B, with no turn there', await session('claude', [['assistant', a], ['system', b]]), undefined],
    ['before provenance was recorded', await session('claude', [['assistant', null]]), undefined],
    ['an engine with no transcript to rebuild', await session('codex', [['assistant', a], ['assistant', b]]), undefined],
  ];

  const queue = new QueueService(db as never, { publishSessionUpdated() {} } as never);
  const controller = new RunnerApiController(db as never, {} as never, {} as never, {} as never,
    { issue: async () => 'token' } as never, {} as never);
  const reclaimed = await controller.reclaim({ id: a, ownerId });
  for (const [name, id, elsewhere] of cases) {
    const claim = await (queue as unknown as { buildSession(id: string): Promise<ClaimedSession> }).buildSession(id);
    assert.equal(claim.ranElsewhere, elsewhere, `claim: ${name}`);
    const row = reclaimed.sessions.find((s) => s.sessionId === id);
    assert.ok(row, `reclaim lists: ${name}`);
    assert.equal(row.ranElsewhere, elsewhere, `reclaim: ${name}`);
  }
});
