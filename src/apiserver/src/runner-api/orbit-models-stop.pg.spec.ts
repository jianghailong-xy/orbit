/**
 * A turn on Orbit's own models that the free credit or the day's limit stopped (docs/orbit-models-design.md §7), on real
 * PostgreSQL. The turn ends the way a runner ends it, with the sentence OpenCode passes on from the gateway:
 *
 *  (1) In a conversation: the turn, the session and the error event carry the gateway's code, and nothing is sent again.
 *      The same words in a session on another provider are no such stop.
 *  (2) A task's run: the task is open and held with the reason, not failed: no failure comment, no item, no replacement, and
 *      a start answers with the reason. It goes on once its person connects a model of their own.
 *  (3) The same under the release protocol, and when the run ends at /finalize.
 *  (4) A task that starts by itself is not started while the hold stands, and is once it is lifted.
 *  (5) The day's limit holds the task until the next day in UTC.
 *  (6) A task that has never run says each of the five reasons before anybody starts it, and a start answers with the same.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/orbit-models-stop.pg.spec.ts
 */

import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { ConflictException } from '@nestjs/common';
import { CreatorType, Prisma, type PrismaClient } from '@prisma/client';
import { ORBIT_MODELS_CREDIT_USD, ORBIT_MODELS_STOP_MESSAGES, RunEventType, RunStatus, SESSION_RELEASE_V1 } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { AccountHealthService } from '../providers/account-health.service';
import { ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV, ORBIT_MODELS_PROVIDER_SLUG } from '../providers/orbit-models';
import { acceptOrbitModelsCredit, ORBIT_MODELS_FREE_DAILY_LIMIT_ENV } from '../providers/orbit-models-credit';
import { encryptSecret } from '../providers/provider-crypto';
import { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import '../test-support/dequeue-under-lease';
import { RunnerApiController } from './runner-api.controller';

const PG_URL = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY ??= 'orbit-models-stop-spec';

const USED_UP = 'ORBIT_MODELS_CREDIT_USED_UP';
const DAILY_LIMIT = 'ORBIT_MODELS_FREE_DAILY_LIMIT';
/** What a runner reports of the turn: OpenCode's error, which carries the gateway's sentence and not its code. */
const errorOf = (code: typeof USED_UP | typeof DAILY_LIMIT) => `OpenCode: APIError: ${ORBIT_MODELS_STOP_MESSAGES[code]}`;

test('a stop of Orbit models: a code on the conversation\'s turn, and a task held with the reason', {
  skip: !PG_URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = PG_URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  await sql.end();
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const saved = [ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV, ORBIT_MODELS_FREE_DAILY_LIMIT_ENV].map((name) => [name, process.env[name]] as const);
  process.env[ORBIT_MODELS_FLAG] = 'true';
  process.env[ORBIT_MODELS_KEY_ENV] = 'sk-orbits-own';
  delete process.env[ORBIT_MODELS_FREE_DAILY_LIMIT_ENV];
  t.after(async () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await db.$disconnect().catch(() => undefined);
  });

  const realtime = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as RealtimeService;
  const queue = new QueueService(prisma, realtime);
  const sessions = new SessionsService(prisma, queue, realtime);
  const tasks = new TasksService(prisma, sessions, realtime);
  const optional: unknown[] = Array.from({ length: 27 }, () => undefined);
  optional[0] = { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content };
  optional[5] = sessions;
  const Controller = RunnerApiController as unknown as new (...args: unknown[]) => RunnerApiController;
  const api = new Controller(
    prisma, queue, realtime,
    new Proxy({}, { get: () => async () => undefined }),
    { assert: async (_runner: unknown, callingSessionId?: string) => callingSessionId ?? randomUUID() },
    { expand: async (_ownerId: string, content?: string) => content },
    ...optional,
    new AccountHealthService(prisma),
  );

  interface Fixture { ownerId: string; runnerId: string; workspaceId: string }
  /** A person on the free credit, with a runner that has OpenCode and nothing signed in. */
  async function fixture(label: string): Promise<Fixture> {
    const f = { ownerId: randomUUID(), runnerId: randomUUID(), workspaceId: randomUUID() };
    await db.user.create({
      data: { id: f.ownerId, email: `${label}-${f.ownerId}@orbit-stop.invalid`, name: label, passwordHash: 'x', preferences: { modelRouting: true, optimizeFor: 'cost' } },
    });
    await acceptOrbitModelsCredit(prisma, f.ownerId, new Date());
    await db.runner.create({
      data: {
        id: f.runnerId, ownerId: f.ownerId, name: 'a runner', tokenHash: `hash-${f.runnerId}`, status: 'ONLINE', maxConcurrent: 10,
        capabilities: ['provider:opencode'], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
        engines: [{ engine: 'claude', installed: true, auth: 'no' }, { engine: 'opencode', installed: true, auth: 'unknown' }],
      },
    });
    await db.workspace.create({ data: { id: f.workspaceId, ownerId: f.ownerId, runnerId: f.runnerId, name: 'an agent', enabled: true } });
    return f;
  }
  const key = (ownerId: string) => db.modelProvider.create({
    data: {
      slug: `key-${randomUUID().slice(-12)}`, label: 'My DeepSeek', runtime: 'claude', baseUrl: 'https://api.deepseek.com/anthropic',
      apiKeyEnc: encryptSecret('sk-my-own'), models: [{ value: 'my-model', label: 'My model' }], defaultModel: 'my-model', ownerId,
    },
  });
  /** The rest of the credit, settled. */
  const spend = (ownerId: string) => db.orbitModelUsage.create({
    data: {
      accountId: ownerId, userId: ownerId, model: 'deepseek-flash', state: 'SETTLED', currency: 'USD', cachedInputPrice: 3_000n, inputPrice: 150_000n,
      outputPrice: 600_000n, estimatedInputTokens: 1n, heldMaxTokens: 4_000, heldAmount: 1n, chargedAmount: BigInt(ORBIT_MODELS_CREDIT_USD),
      holdExpiresAt: new Date(), endedAt: new Date(),
    },
  });
  const task = async (f: Fixture, over: Partial<Prisma.TaskUncheckedCreateInput> = {}) => (await db.task.create({
    data: {
      ownerId: f.ownerId, assigneeId: f.workspaceId, title: 'a task', creatorType: CreatorType.USER, creatorId: f.ownerId,
      completionCriterion: 'EVIDENCE_JUDGMENT', autoRunWhenReady: false, ...over,
    },
  })).id;
  /** The runner claimed the session, and its message is out. */
  async function claimed(f: Fixture, sessionId: string): Promise<string> {
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true), set_config('orbit.runner_supports_opencode', '1', true)`;
      await tx.session.update({
        where: { id: sessionId },
        data: { turnState: 'IN_FLIGHT', assignedRunnerId: f.runnerId, startedAt: new Date(), engineTurnActive: true, runtimeSessionId: randomUUID() },
      });
    });
    await db.conversationTurn.deleteMany({ where: { sessionId } });
    return (await db.conversationTurn.create({
      data: {
        sessionId, seq: 1, clientTurnId: `turn-1-${randomUUID()}`, kind: 'message', content: 'the brief', status: 'IN_FLIGHT',
        deliveredAt: new Date(), leaseDeadlineAt: new Date(Date.now() + 300_000), leaseGeneration: randomUUID(),
      },
      select: { id: true },
    })).id;
  }
  const failTurn = (f: Fixture, sessionId: string, turnId: string, error: string, release?: string) => api.turnComplete(
    { id: f.runnerId }, sessionId,
    { turnId, status: RunStatus.FAILED, subtype: 'error', numTurns: 1, costUsd: 0, error } as never,
    ...(release ? [release] as const : []));
  const start = async (f: Fixture, taskId: string): Promise<string> => {
    const { sessionId } = await tasks.execute(f.ownerId, taskId, undefined, randomUUID());
    assert.ok(sessionId);
    return sessionId;
  };
  const stoppedRun = (id: string) => db.session.findUniqueOrThrow({
    where: { id }, select: { failureCode: true, failureKind: true, retryAt: true, provider: true, accountHealthEffect: true },
  });
  type Hold = { kind: string; code: string; reason: string; until: string | null } | null;
  const holdOf = async (f: Fixture, taskId: string) => (await tasks.get(f.ownerId, taskId) as unknown as { accountHold: Hold }).accountHold;
  /** The task waits with `code`, and nothing about it says that it failed. */
  async function assertHeld(f: Fixture, taskId: string, runId: string, code: string): Promise<NonNullable<Hold>> {
    assert.deepEqual(await stoppedRun(runId), {
      failureCode: code, failureKind: 'USAGE_LIMIT', retryAt: null, provider: ORBIT_MODELS_PROVIDER_SLUG, accountHealthEffect: null,
    });
    assert.equal((await db.task.findUniqueOrThrow({ where: { id: taskId } })).status, 'OPEN');
    assert.equal(await db.taskComment.count({ where: { taskId } }), 0, 'a comment says the task failed');
    assert.equal(await db.projectOpenItem.count({ where: { taskId } }), 0);
    assert.equal(await tasks.replaceRefusedRun(runId), null);
    assert.equal(await db.session.count({ where: { taskId } }), 1);
    const hold = await holdOf(f, taskId);
    assert.equal(hold?.kind, 'ORBIT_MODELS_STOPPED');
    assert.equal(hold?.code, code);
    assert.equal((await tasks.accountHoldsFor(f.ownerId, [taskId])).get(taskId)?.reason, hold!.reason, 'the list says the same');
    await assert.rejects(tasks.execute(f.ownerId, taskId, undefined, randomUUID()), (error: unknown) => {
      assert.ok(error instanceof ConflictException);
      assert.equal((error.getResponse() as { message: string }).message, hold!.reason);
      return true;
    });
    return hold!;
  }

  await t.test('(1) in a conversation the turn, the session and the event carry the code, and nothing is sent again', async () => {
    const f = await fixture('conversation');
    const { id } = await sessions.create(f.ownerId, { prompt: 'hello', title: 'a conversation', workspaceId: f.workspaceId });
    assert.equal((await stoppedRun(id)).provider, ORBIT_MODELS_PROVIDER_SLUG);
    const turnId = await claimed(f, id);
    await spend(f.ownerId);
    await api.events({ id: f.runnerId }, id, {
      events: [{ seq: 1, type: RunEventType.ERROR, ts: new Date().toISOString(), turnId, payload: { message: errorOf(USED_UP) } }],
    } as never);
    await failTurn(f, id, turnId, errorOf(USED_UP));
    const turn = await db.conversationTurn.findUniqueOrThrow({ where: { id: turnId }, select: { outcome: true, failureCode: true, error: true } });
    assert.deepEqual(turn, { outcome: 'FAILED', failureCode: USED_UP, error: errorOf(USED_UP) });
    assert.deepEqual(await stoppedRun(id), {
      failureCode: USED_UP, failureKind: 'USAGE_LIMIT', retryAt: null, provider: ORBIT_MODELS_PROVIDER_SLUG, accountHealthEffect: null,
    });
    const event = await db.runEvent.findFirstOrThrow({ where: { sessionId: id, type: RunEventType.ERROR } });
    assert.equal((event.payload as { code?: string }).code, USED_UP);
    assert.equal(await db.conversationTurn.count({ where: { sessionId: id } }), 1);
  });

  await t.test('(1) the same words in a session on another provider are an ordinary failure', async () => {
    const f = await fixture('elsewhere');
    const own = await key(f.ownerId);
    const { id } = await sessions.create(f.ownerId, { prompt: 'hello', title: 'on a key', workspaceId: f.workspaceId, provider: own.slug });
    const turnId = await claimed(f, id);
    await failTurn(f, id, turnId, errorOf(USED_UP));
    assert.notEqual((await stoppedRun(id)).failureCode, USED_UP);
  });

  await t.test("(1) neither a stop nor an unconfirmed delivery gets the one re-send of a failure of Orbit's own", async () => {
    // As a runner that names the code and measured that nothing ran: what earns any other failure its re-send.
    const failed = async (label: string, over: Record<string, unknown>) => {
      const f = await fixture(label);
      const { id } = await sessions.create(f.ownerId, { prompt: 'hello', title: label, workspaceId: f.workspaceId });
      const turnId = await claimed(f, id);
      await api.turnComplete({ id: f.runnerId }, id, {
        turnId, status: RunStatus.FAILED, subtype: 'error', numTurns: 1, costUsd: 0, failureCode: 'ENGINE_EXITED', admission: true, nothingRan: true, ...over,
      } as never);
      const { failureCode, retryAt } = await stoppedRun(id);
      return { failureCode, sentAgain: retryAt !== null };
    };
    assert.deepEqual(await failed('exit', { error: 'the engine exited' }), { failureCode: 'ENGINE_EXITED', sentAgain: true });
    assert.deepEqual(await failed('stop', { error: errorOf(USED_UP) }), { failureCode: USED_UP, sentAgain: false });
    assert.deepEqual(await failed('unconfirmed', { subtype: 'delivery_unconfirmed', result: 'message not delivered to the engine: delivery unconfirmed: the engine exited' }),
      { failureCode: 'ENGINE_EXITED', sentAgain: false });
  });

  await t.test('(2) a task whose credit runs out is held with the reason, and goes on once its person has a model of their own', async () => {
    const f = await fixture('task');
    const taskId = await task(f);
    const run = await start(f, taskId);
    const turnId = await claimed(f, run);
    await spend(f.ownerId);
    await failTurn(f, run, turnId, errorOf(USED_UP));
    const hold = await assertHeld(f, taskId, run, USED_UP);
    assert.equal(hold.reason, 'Your free use is finished. The task goes on once a model of your own is connected.');
    assert.equal(hold.until, null);

    const own = await key(f.ownerId);
    assert.equal(await holdOf(f, taskId), null);
    assert.equal((await stoppedRun(await start(f, taskId))).provider, own.slug);
  });

  await t.test('(2) a request too big for what is left holds the task as well', async () => {
    const f = await fixture('too-big');
    const taskId = await task(f);
    const run = await start(f, taskId);
    await failTurn(f, run, await claimed(f, run),
      'OpenCode: APIError: Not enough Orbit models credit or balance remains for this request (at least 4,000 output tokens must fit).');
    await assertHeld(f, taskId, run, USED_UP);
  });

  await t.test('(3) the same when the run is released after its turn, and when it ends at /finalize', async () => {
    const f = await fixture('release');
    const released = await task(f);
    const run = await start(f, released);
    const turnId = await claimed(f, run);
    await failTurn(f, run, turnId, errorOf(USED_UP), SESSION_RELEASE_V1);
    await api.release({ id: f.runnerId }, run, {} as never, SESSION_RELEASE_V1);
    await assertHeld(f, released, run, USED_UP);

    const g = await fixture('finalize');
    const finalized = await task(g);
    const other = await start(g, finalized);
    await claimed(g, other);
    await api.finalize({ id: g.runnerId }, other, { status: RunStatus.FAILED, error: errorOf(USED_UP) } as never);
    await assertHeld(g, finalized, other, USED_UP);
  });

  await t.test('(4) a task that starts by itself waits while the hold stands, and starts once it is lifted', async () => {
    const f = await fixture('auto');
    await sessions.create(f.ownerId, { prompt: 'hello', title: 'a conversation', workspaceId: f.workspaceId });
    await spend(f.ownerId);
    const done = await task(f, { status: 'DONE' });
    const taskId = await task(f, { autoRunWhenReady: true, dispatchHold: false });
    await db.taskDependency.create({ data: { taskId, dependsOnTaskId: done } });
    const sweep = () => (tasks as unknown as { reconcileReadyTasks(): Promise<void> }).reconcileReadyTasks();
    await sweep();
    assert.equal(await db.session.count({ where: { taskId } }), 0, 'a run was started that could do nothing');
    assert.equal((await holdOf(f, taskId))?.code, USED_UP);
    const own = await key(f.ownerId);
    await sweep();
    assert.deepEqual((await db.session.findMany({ where: { taskId }, select: { provider: true } })), [{ provider: own.slug }]);
  });

  await t.test("(5) the day's limit holds the task until the next day in UTC", async () => {
    const f = await fixture('daily');
    const taskId = await task(f);
    const run = await start(f, taskId);
    const turnId = await claimed(f, run);
    process.env[ORBIT_MODELS_FREE_DAILY_LIMIT_ENV] = '0';
    try {
      await failTurn(f, run, turnId, errorOf(DAILY_LIMIT));
      const hold = await assertHeld(f, taskId, run, DAILY_LIMIT);
      assert.equal(hold.reason, ORBIT_MODELS_STOP_MESSAGES[DAILY_LIMIT]);
      assert.match(hold.until ?? '', /T00:00:00\.000Z$/);
      assert.ok(Date.parse(hold.until!) > Date.now());
    } finally {
      delete process.env[ORBIT_MODELS_FREE_DAILY_LIMIT_ENV];
    }
    // The next day, with the limit open again.
    (tasks as unknown as { now: () => Date }).now = () => new Date(Date.now() + 24 * 3_600_000);
    try {
      assert.equal(await holdOf(f, taskId), null);
    } finally {
      delete (tasks as unknown as { now?: () => Date }).now;
    }
  });

  const stops: [string, string, (f: Fixture) => Promise<unknown>][] = [
    ['ORBIT_MODELS_CREDIT_USED_UP', 'Your free use is finished. The task goes on once a model of your own is connected.', (f) => spend(f.ownerId)],
    ['ORBIT_MODELS_CREDIT_ENDED', 'Your free use has ended: it lasts 30 days. The task goes on once a model of your own is connected.',
      (f) => db.orbitModelCredit.update({ where: { userId: f.ownerId }, data: { endsAt: new Date(Date.now() - 1000) } })],
    ['ORBIT_MODELS_CREDIT_HELD', 'What is left of your free use is held for requests that are still running. The task starts again when they finish.',
      async (f) => db.orbitModelUsage.update({
        where: { id: (await spend(f.ownerId)).id },
        data: { state: 'HELD', heldAmount: BigInt(ORBIT_MODELS_CREDIT_USD), chargedAmount: 0n, endedAt: null, holdExpiresAt: new Date(Date.now() + 600_000) },
      })],
    ['ORBIT_MODELS_CREDIT_NONE', 'This account has no free credit for Orbit models. The task goes on once a model of your own is connected.',
      (f) => db.orbitModelCredit.delete({ where: { userId: f.ownerId } })],
    ['ORBIT_MODELS_FREE_DAILY_LIMIT', ORBIT_MODELS_STOP_MESSAGES[DAILY_LIMIT], async () => { process.env[ORBIT_MODELS_FREE_DAILY_LIMIT_ENV] = '0'; }],
  ];
  for (const [code, reason, stop] of stops) {
    await t.test(`(6) a task that has never run says ${code} before it is started`, async () => {
      const f = await fixture('never-run');
      const byHand = await task(f, { engine: 'opencode', provider: ORBIT_MODELS_PROVIDER_SLUG });
      const byItself = await task(f, { engine: 'opencode', provider: ORBIT_MODELS_PROVIDER_SLUG, autoRunWhenReady: true });
      const unpinned = await task(f);
      assert.equal(await holdOf(f, byHand), null, 'nothing holds it while there is free use');
      try {
        await stop(f);
        // An account without the credit is not given Orbit's model by default, so only a pin puts a task on it.
        for (const id of code === 'ORBIT_MODELS_CREDIT_NONE' ? [byHand, byItself] : [byHand, byItself, unpinned]) {
          const hold = await holdOf(f, id);
          assert.deepEqual([hold?.kind, hold?.code, hold?.reason], ['ORBIT_MODELS_STOPPED', code, reason]);
        }
        await assert.rejects(tasks.execute(f.ownerId, byHand, undefined, randomUUID()));
        assert.equal(await db.session.count({ where: { taskId: byHand } }), 0);
        process.env[ORBIT_MODELS_FLAG] = 'false';
        assert.equal(await holdOf(f, byHand), null, 'with the switch off nothing is said');
      } finally {
        process.env[ORBIT_MODELS_FLAG] = 'true';
        delete process.env[ORBIT_MODELS_FREE_DAILY_LIMIT_ENV];
      }
    });
  }
});
