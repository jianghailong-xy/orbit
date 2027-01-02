/**
 * Going on on Orbit models once the account's own quota has run out, and tasks that wait for money
 * (docs/orbit-models-design.md §7), once in dollars and once in yuan, on real PostgreSQL.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/orbit-models-continue.pg.spec.ts
 *
 *  (1) A SubAgent whose account hit its limit, or whose model was at capacity, moves to Orbit models with "continue" on, and to
 *      nothing with it off. No other failure moves it there, nor one of a model the call named. The gateway serves the session's
 *      token while that SubAgent runs, and no longer.
 *  (2) A SubAgent that a spent quota keeps from starting starts there with "continue" on. One whose engine is signed out, or
 *      whose account has room, does not.
 *  (3) A task whose account is out of quota starts there with "continue" on, by hand and by itself. With it off, with room on
 *      the account, with the engine pinned or with nothing to pay from, it does what it did before.
 *  (4) A task held by any stop of Orbit models goes on once the balance pays; one the balance stopped, once money is added,
 *      the limit is raised or a new period starts.
 */
import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { HttpException } from '@nestjs/common';
import { CreatorType, Prisma, type PrismaClient, type Runner } from '@prisma/client';
import { ORBIT_MODELS_CREDIT_CNY, ORBIT_MODELS_CREDIT_USD, ORBIT_MODELS_STOP_MESSAGES, RunStatus, type SubagentAttempt, type SubagentDecision } from '@orbit/shared';
import { Client } from 'pg';

import { BillingService } from '../accounts/billing.service';
import { BILLING_ENABLED_ENV } from '../accounts/billing-switch';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { AccountHealthService } from '../providers/account-health.service';
import { ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV, ORBIT_MODELS_PROVIDER_SLUG } from '../providers/orbit-models';
import { acceptOrbitModelsCredit } from '../providers/orbit-models-credit';
import { OrbitModelsGatewayService } from '../providers/orbit-models-gateway.service';
import { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import '../test-support/dequeue-under-lease';
import { RunnerApiController } from './runner-api.controller';
import { RunnerSubagentsController } from './runner-subagents.controller';
import { CONTINUED_ON_ORBIT_MODELS } from './subagent-route';
import { SubagentFallbackDto, SubagentRunCreateDto, SubagentRunUpdateDto } from './subagent-run';

const PG_URL = process.env.COORDINATOR_PG_URL;
process.env.PROVIDER_SECRET_KEY ??= 'orbit-models-continue-spec';

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_LIMIT = "You've hit your session limit · resets 6:20pm (Europe/Berlin)";
const FAILURES = {
  capacity: { error: 'the model is at capacity', failure: { kind: 'CAPACITY' } },
  signedOut: { error: 'Failed to authenticate: OAuth session expired and could not be refreshed' },
  needsAction: { error: 'verify your account', failure: { kind: 'ACCOUNT_ACTION_REQUIRED' } },
  plain: { error: 'API Error: 400 invalid_request_error' },
} as const;

test('going on on Orbit models, and tasks that wait for money', { skip: !PG_URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = PG_URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  await sql.end();
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const saved = [ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV, BILLING_ENABLED_ENV].map((name) => [name, process.env[name]] as const);
  process.env[ORBIT_MODELS_FLAG] = 'true';
  process.env[ORBIT_MODELS_KEY_ENV] = 'sk-orbits-own';
  process.env[BILLING_ENABLED_ENV] = 'true';
  t.after(async () => {
    for (const [name, value] of saved) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await db.$disconnect().catch(() => undefined);
  });

  const realtime = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as RealtimeService;
  const queue = new QueueService(prisma, realtime);
  const sessions = new SessionsService(prisma, queue, realtime);
  const tasks = new TasksService(prisma, sessions, realtime);
  const subagents = new RunnerSubagentsController(prisma, queue, realtime as never);
  const health = new AccountHealthService(prisma);
  const gateway = new OrbitModelsGatewayService(prisma, 'http://127.0.0.1:9');
  const billing = new BillingService(prisma);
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
  const { id: adminId } = await db.user.create({ data: { email: `${randomUUID()}@orbit-continue.invalid`, name: 'Admin', role: 'ADMIN' } });

  interface Fixture { ownerId: string; runnerId: string; workspaceId: string; runner: Runner }
  const usageOf = (utilization: number) => ({ claude: { fiveHour: { utilization, resetsAt: new Date(Date.now() + 3_600_000).toISOString() } } });
  /** A person with Claude signed in, this much of it used, and OpenCode installed; with a balance that pays, and `continueOnQuota`. */
  async function fixture(currency: 'USD' | 'CNY', { used = 10, continues = true, paying = true, auth = 'yes', credit = false } = {}): Promise<Fixture> {
    const [ownerId, runnerId, workspaceId] = [randomUUID(), randomUUID(), randomUUID()];
    await db.user.create({
      data: { id: ownerId, email: `${ownerId}@orbit-continue.invalid`, name: 'Alex', passwordHash: 'x', preferences: { modelRouting: true, optimizeFor: 'cost' } },
    });
    const runner = await db.runner.create({
      data: {
        id: runnerId, ownerId, name: 'a runner', tokenHash: `hash-${runnerId}`, status: 'ONLINE', maxConcurrent: 10,
        capabilities: ['provider:opencode'], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(), planUsage: usageOf(used),
        engines: [{ engine: 'claude', installed: true, auth }, { engine: 'opencode', installed: true, auth: 'unknown' }],
        modelCatalog: { claude: [{ value: 'claude-opus-5-5', label: 'Opus 5.5', priority: 0 }, { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5', priority: 2 }] },
      },
    });
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: 'an agent', enabled: true } });
    await billing.grant(ownerId, adminId, 5, currency, 'a grant');
    if (credit) await acceptOrbitModelsCredit(prisma, ownerId, new Date());
    await set({ ownerId }, paying ? 5 : null, continues);
    return { ownerId, runnerId, workspaceId, runner };
  }
  const set = ({ ownerId }: Pick<Fixture, 'ownerId'>, monthlyLimit: number | null, continueOnQuota: boolean) =>
    billing.setOrbitModels(ownerId, ownerId, { paying: monthlyLimit !== null, monthlyLimit, continueOnQuota });
  const usage = (f: Fixture, used: number) => db.runner.update({ where: { id: f.runnerId }, data: { planUsage: usageOf(used) } });

  async function parent(f: Fixture): Promise<string> {
    const { id } = await db.session.create({
      data: {
        ownerId: f.ownerId, creatorId: f.ownerId, requestedById: f.ownerId, workspaceId: f.workspaceId, assignedRunnerId: f.runnerId, title: 'x', prompt: 'x',
        provider: 'claude', engine: 'claude', model: 'claude-sonnet-5-5', numTurns: 1, startsTaskWork: false,
      },
    });
    return id;
  }
  const open = (f: Fixture, sessionId: string, over: Partial<SubagentRunCreateDto> = {}) => subagents.createSubagentRun(
    f.runner, sessionId, Object.assign(new SubagentRunCreateDto(), { toolUseId: `toolu_${randomUUID()}`, type: 'general', definitionSource: 'builtin', size: 'M', ...over }));
  const failed = (f: Fixture, sessionId: string, runId: string, over: Partial<SubagentFallbackDto> = { error: SESSION_LIMIT }) =>
    subagents.nextSubagentCandidate(f.runner, sessionId, runId, Object.assign(new SubagentFallbackDto(), { readonly: false, ...over }));
  const refused = async (call: Promise<unknown>, code: string) => assert.rejects(call, (error: unknown) => {
    assert.ok(error instanceof HttpException, String(error));
    assert.equal((error.getResponse() as { code: string }).code, code);
    return true;
  });
  const runOf = async (id: string) => {
    const row = await db.subagentRun.findUniqueOrThrow({ where: { id } });
    return { attempts: row.attempts as unknown as SubagentAttempt[], decision: row.decision as unknown as SubagentDecision };
  };
  const tokenIn = (env: Record<string, string> | undefined) => {
    const token = /orbit-gwm-[\w-]+/.exec(JSON.stringify(env ?? {}))?.[0];
    assert.ok(token, 'the SubAgent has a token for Orbit models');
    return token;
  };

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

  const task = async (f: Fixture, over: Partial<Prisma.TaskUncheckedCreateInput> = {}) => (await db.task.create({
    data: {
      ownerId: f.ownerId, assigneeId: f.workspaceId, title: 'a task', creatorType: CreatorType.USER, creatorId: f.ownerId, requestedById: f.ownerId,
      completionCriterion: 'EVIDENCE_JUDGMENT', autoRunWhenReady: false, ...over,
    },
  })).id;
  const start = async (f: Fixture, taskId: string) => {
    const { sessionId } = await tasks.execute(f.ownerId, taskId, undefined, randomUUID());
    return db.session.findUniqueOrThrow({ where: { id: sessionId! }, select: { id: true, provider: true, engine: true, model: true } });
  };
  const holdOf = async (f: Fixture, taskId: string) =>
    (await tasks.get(f.ownerId, taskId) as unknown as { accountHold: { kind: string; code: string; reason: string; until: string | null } | null }).accountHold;
  const sweep = () => (tasks as unknown as { reconcileReadyTasks(): Promise<void> }).reconcileReadyTasks();
  /** Its use of the balance, or of the credit. */
  const uses = (f: Fixture, currency: string, amount: number, over: Partial<Prisma.OrbitModelUsageUncheckedCreateInput> = {}) => db.orbitModelUsage.create({
    data: {
      accountId: f.ownerId, userId: f.ownerId, model: 'deepseek-flash', state: 'SETTLED', currency, cachedInputPrice: 3_000n, inputPrice: 150_000n,
      outputPrice: 600_000n, estimatedInputTokens: 1n, heldMaxTokens: 4_000, heldAmount: 1n, chargedAmount: BigInt(amount), paidFrom: 'BALANCE',
      holdExpiresAt: new Date(), endedAt: new Date(), ...over,
    },
  });

  for (const currency of ['USD', 'CNY'] as const) {
    await t.test(`(1) in ${currency} a SubAgent moves to Orbit models after a quota or capacity error, with "continue" on alone`, async () => {
      const off = await fixture(currency, { continues: false });
      const offSession = await parent(off);
      const offRun = await open(off, offSession);
      assert.equal(offRun.decision.provider, 'claude');
      await refused(failed(off, offSession, offRun.runId), 'NO_SUBAGENT_PROVIDER');

      const f = await fixture(currency);
      const sessionId = await parent(f);
      const run = await open(f, sessionId);
      assert.equal(run.decision.provider, 'claude', 'its own account comes first');
      assert.ok(!JSON.stringify(run.decision.fallbacks ?? []).includes(ORBIT_MODELS_PROVIDER_SLUG), 'and Orbit models are no candidate until it fails');
      const moved = await failed(f, sessionId, run.runId);
      assert.match(moved.reason, /^Moved to deepseek-flash on orbit-models after claude-sonnet-5-5's account hit its limit$/);
      assert.equal(moved.exec.provider, 'opencode');
      assert.deepEqual((await runOf(run.runId)).attempts.map((a) => [a.provider, a.outcome]), [['claude', 'USAGE_LIMIT'], [ORBIT_MODELS_PROVIDER_SLUG, 'RUNNING']]);

      // The gateway serves it, with the parent on Claude: while it runs, and while an owner allows it.
      const token = tokenIn(moved.exec.env);
      const caller = await gateway.caller(token, sessionId);
      assert.ok(caller && typeof caller === 'object');
      assert.deepEqual([caller.accountId, caller.sessionId], [f.ownerId, sessionId]);
      await set(f, 5, false);
      assert.equal(await gateway.caller(token, sessionId), null, 'turned off, it stops');
      await set(f, 5, true);
      assert.ok(await gateway.caller(token, sessionId));
      await subagents.updateSubagentRun(f.runner, sessionId, run.runId, Object.assign(new SubagentRunUpdateDto(), { status: 'DONE', resultSummary: 'done' }));
      assert.equal(await gateway.caller(token, sessionId), null, 'and once it has ended, the session itself is served nothing');

      const atCapacity = await open(f, sessionId);
      assert.equal((await failed(f, sessionId, atCapacity.runId, FAILURES.capacity as never)).exec.provider, 'opencode');
      for (const [name, code] of [['signedOut', 'NO_SUBAGENT_PROVIDER'], ['needsAction', 'NO_SUBAGENT_PROVIDER'], ['plain', 'SUBAGENT_NOT_A_LIMIT_FAILURE']] as const) {
        const other = await open(f, sessionId);
        await refused(failed(f, sessionId, other.runId, FAILURES[name] as never), code);
      }
      const named = await open(f, sessionId, { model: 'claude-sonnet-5-5', size: undefined });
      await refused(failed(f, sessionId, named.runId), 'NO_SUBAGENT_PROVIDER');

      // With nothing to pay from there is nothing to go on on.
      const poor = await fixture(currency, { paying: false });
      const poorSession = await parent(poor);
      await refused(failed(poor, poorSession, (await open(poor, poorSession)).runId), 'NO_SUBAGENT_PROVIDER');
    });

    await t.test(`(2) in ${currency} a SubAgent that a spent quota keeps from starting starts on Orbit models, with "continue" on alone`, async () => {
      const off = await fixture(currency, { used: 100, continues: false });
      await refused(open(off, await parent(off)), 'NO_SUBAGENT_PROVIDER');

      const f = await fixture(currency, { used: 100 });
      const sessionId = await parent(f);
      const run = await open(f, sessionId);
      assert.deepEqual([run.decision.provider, run.decision.engine, run.decision.model], [ORBIT_MODELS_PROVIDER_SLUG, 'opencode', 'deepseek-flash']);
      assert.equal(run.decision.reasons.at(-1), CONTINUED_ON_ORBIT_MODELS);
      assert.ok(await gateway.caller(tokenIn(run.exec.env), sessionId));
      await refused(open(f, sessionId, { model: 'claude-sonnet-5-5', size: undefined }), 'NO_SUBAGENT_PROVIDER');

      await usage(f, 20);
      assert.equal((await open(f, sessionId)).decision.provider, 'claude', 'its own account again, once it has room');
      const signedOut = await fixture(currency, { used: 100, auth: 'no' });
      await refused(open(signedOut, await parent(signedOut)), 'NO_SUBAGENT_PROVIDER');
    });

    await t.test(`(3) in ${currency} a task whose account is out of quota starts on Orbit models, with "continue" on alone`, async () => {
      const f = await fixture(currency, { used: 100 });
      await db.session.updateMany({ where: { id: await parent(f) }, data: { completedAt: new Date() } });
      const run = await start(f, await task(f));
      assert.deepEqual([run.provider, run.engine, run.model], [ORBIT_MODELS_PROVIDER_SLUG, 'opencode', 'deepseek-flash']);
      const decision = await db.taskRouteDecision.findFirstOrThrow({ where: { sessionId: run.id } });
      assert.ok((decision.reasons as string[]).some((reason) => reason.includes(CONTINUED_ON_ORBIT_MODELS)), JSON.stringify(decision.reasons));

      const pinned = await start(f, await task(f, { engine: 'claude' }));
      assert.equal(pinned.provider, 'claude', 'a task that pins its engine stays on it');
      await usage(f, 95);
      assert.equal((await start(f, await task(f))).provider, 'claude', 'an account that is nearly spent is still used');
      await usage(f, 100);
      await set(f, 5, false);
      assert.equal((await start(f, await task(f))).provider, 'claude', 'and so is a spent one, with "continue" off');
      await set(f, null, true);
      assert.equal((await start(f, await task(f))).provider, 'claude', 'or with nothing to pay from');

      // What account health keeps of the account's last failure: a quota error counts, a login to fix does not.
      for (const [kind, provider] of [['USAGE_LIMIT', ORBIT_MODELS_PROVIDER_SLUG], ['ACCOUNT_ACTION_REQUIRED', 'claude']] as const) {
        const g = await fixture(currency);
        const sessionId = await parent(g);
        await db.session.update({ where: { id: sessionId }, data: { completedAt: new Date() } });
        assert.equal((await start(g, await task(g))).provider, 'claude', 'its own account comes first');
        await health.recordFailure(g.ownerId, { type: 'runner', runnerId: g.runnerId, engine: 'claude', account: 'default' }, {
          sessionId, kind, admission: true, runnerOnline: true, until: kind === 'USAGE_LIMIT' ? new Date(Date.now() + 3_600_000) : null,
        });
        assert.equal(await db.accountHealth.count({ where: { ownerId: g.ownerId, kind, clearedAt: null } }), 1);
        assert.equal((await start(g, await task(g)).catch(() => ({ provider: 'claude' }))).provider, provider, kind);
      }
    });

    await t.test(`(3) in ${currency} a task that starts by itself does not wait for a spent quota, with "continue" on alone`, async () => {
      for (const [continues, provider] of [[false, null], [true, ORBIT_MODELS_PROVIDER_SLUG]] as const) {
        const f = await fixture(currency, { used: 100, continues });
        await db.session.updateMany({ where: { id: await parent(f) }, data: { completedAt: new Date() } });
        const done = await task(f, { status: 'DONE' });
        const taskId = await task(f, { autoRunWhenReady: true, dispatchHold: false });
        await db.taskDependency.create({ data: { taskId, dependsOnTaskId: done } });
        await sweep();
        assert.deepEqual((await db.session.findMany({ where: { taskId }, select: { provider: true } })).map((run) => run.provider), provider ? [provider] : []);
      }
    });

    await t.test(`(4) in ${currency} a task held by Orbit models goes on once the balance pays, has more, or a new period starts`, async () => {
      const onOrbit = { engine: 'opencode', provider: ORBIT_MODELS_PROVIDER_SLUG };
      const credit = currency === 'CNY' ? ORBIT_MODELS_CREDIT_CNY : ORBIT_MODELS_CREDIT_USD;
      const stops: [string, boolean, (f: Fixture) => Promise<unknown>][] = [
        ['ORBIT_MODELS_CREDIT_NONE', false, async () => undefined],
        ['ORBIT_MODELS_CREDIT_USED_UP', true, (f) => uses(f, currency, credit, { paidFrom: 'CREDIT' })],
        ['ORBIT_MODELS_CREDIT_ENDED', true, (f) => db.orbitModelCredit.update({ where: { userId: f.ownerId }, data: { endsAt: new Date(Date.now() - 1000) } })],
        ['ORBIT_MODELS_CREDIT_HELD', true, (f) => uses(f, currency, 0, {
          paidFrom: 'CREDIT', state: 'HELD', heldAmount: BigInt(credit), endedAt: null, holdExpiresAt: new Date(Date.now() + 600_000),
        })],
      ];
      for (const [code, accepted, stop] of stops) {
        const f = await fixture(currency, { continues: false, paying: false, credit: accepted });
        const taskId = await task(f, onOrbit);
        await stop(f);
        assert.equal((await holdOf(f, taskId))?.code, code);
        await assert.rejects(tasks.execute(f.ownerId, taskId, undefined, randomUUID()));
        await set(f, 5, false);
        assert.equal(await holdOf(f, taskId), null, `${code} no longer holds it`);
        assert.equal((await start(f, taskId)).provider, ORBIT_MODELS_PROVIDER_SLUG);
      }

      /** A task whose run the balance stopped with `code`, as its turn's end records it. */
      const stopped = async (f: Fixture, code: 'ORBIT_MODELS_BALANCE_EMPTY' | 'ORBIT_MODELS_MONTHLY_LIMIT') => {
        const taskId = await task(f, onOrbit);
        const { id } = await start(f, taskId);
        await failTurn(f, id, await claimed(f, id), `OpenCode: APIError: ${ORBIT_MODELS_STOP_MESSAGES[code]}`);
        assert.equal((await db.session.findUniqueOrThrow({ where: { id } })).failureCode, code);
        return taskId;
      };
      // Money: the balance is empty, then an administrator adds some.
      const poor = await fixture(currency, { continues: false });
      const waits = await stopped(poor, 'ORBIT_MODELS_BALANCE_EMPTY');
      await billing.adjust(poor.ownerId, adminId, -5, currency, 'taken back');
      const empty = await holdOf(poor, waits);
      assert.deepEqual([empty?.kind, empty?.code, empty?.until], ['ORBIT_MODELS_STOPPED', 'ORBIT_MODELS_BALANCE_EMPTY', null]);
      assert.match(empty!.reason, /goes on once money is added/);
      await billing.grant(poor.ownerId, adminId, 1, currency, 'more');
      assert.equal(await holdOf(poor, waits), null, 'money was added');

      // The limit: reached, then raised; and reached again, until the next month.
      const f = await fixture(currency, { continues: false });
      const limited = await stopped(f, 'ORBIT_MODELS_MONTHLY_LIMIT');
      await db.billingAccount.update({ where: { accountId: f.ownerId }, data: { modelsRaisedAt: new Date(Date.now() - DAY_MS) } });
      await billing.grant(f.ownerId, adminId, 20, currency, 'more than the limit');
      await uses(f, currency, 4_999_999);
      const full = await holdOf(f, limited);
      assert.equal(full?.code, 'ORBIT_MODELS_MONTHLY_LIMIT');
      const until = new Date(full!.until!);
      assert.ok(until > new Date());
      await billing.grant(f.ownerId, adminId, 20, currency, 'more');
      assert.equal((await holdOf(f, limited))?.code, 'ORBIT_MODELS_MONTHLY_LIMIT', 'more money is no higher limit');
      (tasks as unknown as { now: () => Date }).now = () => new Date(until.getTime() + 1000);
      try {
        assert.equal(await holdOf(f, limited), null, 'a new period started');
      } finally {
        delete (tasks as unknown as { now?: () => Date }).now;
      }
      await set(f, 10, false);
      assert.equal(await holdOf(f, limited), null, 'the limit was raised');
    });
  }
});
