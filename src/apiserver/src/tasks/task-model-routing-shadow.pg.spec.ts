import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { CreatorType, Prisma, PrismaClient, RunnerStatus } from '@prisma/client';
import { RunStatus } from '@orbit/shared';

import { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated } from '../projects/coordinator-pg-test-safety';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { drawBand, tierDraw } from './model-routing';
import { readRunHistory } from './task-route-decision';
import { TasksService } from './tasks.service';
import { TASK_RUN_TRIGGER, taskRunDesiredSessionId, taskRunRequestKey } from './task-run-identity';
import { TASK_RUN_ACTION } from './task-run-receipt';

/**
 * P1 of model routing (docs/model-routing-design.md §8): every fresh run is routed, and its decision
 * recorded once per run request. It was shadow-only at first; since the owner's 2026-11-20 decision there
 * is no per-Agent switch, so with the account's switch on a decided tier is APPLIED (`applied: true`, the
 * Session runs on it) and a run with no tier is the baseline. The file name is historical.
 *
 * Driven through `TasksService.execute` / `batchExecute` — the doors Run Now, `task_start`, the
 * sweeps and bulk Run all reach — on a real PostgreSQL, because what is being proven lives in it:
 * the receipt's frozen target, `task_route_decision`'s `UNIQUE (task_id, request_token)`, and the
 * Session `sessions.create` writes. Each fixture's Agent has its old switch off (the default, no
 * longer read), an effort of its own, and a runner reporting Opus and Sonnet — so a decision that routes
 * always differs from the baseline, and "the Session is the route" is a claim with something to lose.
 */

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
/** The Agent's own effort, which no tier picks below XL: the baseline's, and the Session's. */
const AGENT_EFFORT = 'max';
const HINT_REASON = 'one service plus its spec';

interface Services {
  db: PrismaClient;
  tasks: TasksService;
  sessions: SessionsService;
}

/** A whole service stack over its own pool, as each delivery of a request has. */
function connect(): Services {
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const publishes = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const sessions = new SessionsService(
    prisma,
    { notifySessionQueued: () => undefined } as unknown as QueueService,
    publishes,
  );
  return { db, sessions, tasks: new TasksService(prisma, sessions, publishes) };
}

interface Fixture {
  ownerId: string;
  runnerId: string;
  agentId: string;
  projectId: string;
  taskIds: string[];
}

type TaskSeed = { id?: string; provider?: string | null; model?: string | null; modelHint?: string | null };

async function fixture(db: PrismaClient, label: string, tasks: TaskSeed[] = [{}]): Promise<Fixture> {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const agentId = randomUUID();
  const projectId = randomUUID();
  // The account has smart model selection on: these cases are about routing with it on.
  await db.user.create({
    data: {
      id: ownerId, email: `${label}-${RUN}-${ownerId}@routing.invalid`, name: label, passwordHash: 'x',
      preferences: { modelRouting: true, optimizeFor: 'cost' },
    },
  });
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: `${label}-runner`, tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE, capabilities: [], capabilitiesReportedAt: new Date(),
      modelCatalog: {
        claude: [
          { value: OPUS, label: 'Opus 5.5', priority: 0, permissionModes: ['default', 'auto'] },
          { value: SONNET, label: 'Sonnet 5.5', priority: 2, permissionModes: ['default', 'auto'] },
        ],
      },
      runtimeDefaultModels: { claude: OPUS },
    },
  });
  await db.workspace.create({
    data: { id: agentId, ownerId, runnerId, name: `${label}-agent`, enabled: true, effort: AGENT_EFFORT },
  });
  // LEGACY dispatch authority: these presses go through `execute`, not through a Coordinator.
  await db.project.create({ data: { id: projectId, ownerId, title: label } });
  const taskIds: string[] = [];
  for (const [index, seed] of tasks.entries()) {
    const task = await db.task.create({
      data: {
        ownerId, projectId, assigneeId: agentId, title: `${label} ${index + 1}`,
        creatorType: CreatorType.USER, creatorId: ownerId, completionCriterion: 'EVIDENCE_JUDGMENT',
        provider: 'claude', modelHint: 'M', modelHintReason: HINT_REASON, ...seed,
      },
    });
    taskIds.push(task.id);
  }
  return { ownerId, runnerId, agentId, projectId, taskIds };
}

const desiredIdFor = (taskId: string, requestToken: string) =>
  taskRunDesiredSessionId(taskRunRequestKey({ taskId, requestToken }));

async function runNow(services: Services, target: Fixture, taskId: string, press: string) {
  const result = await services.tasks.execute(target.ownerId, taskId, undefined, press);
  assert.ok(result.sessionId, `Run Now must answer with a Session, got ${JSON.stringify(result)}`);
  return result.sessionId;
}

async function receipt(db: PrismaClient, ownerId: string, kind: string, token: string) {
  const [row] = await db.$queryRaw<Array<{ status: string; target: any }>>`
    SELECT "status", "target" FROM "task_run_request"
     WHERE "owner_id" = ${ownerId}::uuid AND "action_kind" = ${kind} AND "request_token" = ${token}`;
  return row;
}

/** The state a delivery that died after binding leaves: BOUND, unanswered, its lease run out. */
async function rewindToBound(db: PrismaClient, ownerId: string, kind: string, token: string) {
  const rewound = await db.$executeRaw`
    UPDATE "task_run_request"
       SET "status" = 'BOUND', "result" = NULL, "lease_holder" = 'dead-holder',
           "lease_expires_at" = statement_timestamp() - make_interval(secs => 1)
     WHERE "owner_id" = ${ownerId}::uuid AND "action_kind" = ${kind} AND "request_token" = ${token}`;
  assert.equal(rewound, 1, 'the fixture must actually leave a bound receipt');
}

/** A receipt a delivery bound and then died on, written as that delivery wrote it. */
async function boundReceipt(
  db: PrismaClient, ownerId: string, kind: string, token: string, fingerprint: string, target: unknown,
) {
  await db.$executeRaw`
    INSERT INTO "task_run_request" ("owner_id", "action_kind", "request_token", "fingerprint",
                                    "status", "target", "bound_at", "lease_holder",
                                    "lease_expires_at", "attempt")
    VALUES (${ownerId}::uuid, ${kind}, ${token}, ${fingerprint}, 'BOUND',
            ${JSON.stringify(target)}::jsonb, statement_timestamp(), 'dead-holder',
            statement_timestamp() - make_interval(secs => 1), 1)`;
}

const decisionsOf = (db: PrismaClient, taskId: string) =>
  db.taskRouteDecision.findMany({ where: { taskId }, orderBy: { createdAt: 'asc' } });

/** The route snapshot a target froze, as the row recording it reads. */
const snapshotOf = (row: Awaited<ReturnType<typeof decisionsOf>>[number]) => ({
  policyVersion: row.policyVersion, applied: row.applied, level: row.level, provider: row.provider,
  model: row.model, effort: row.effort, baseline: row.baseline, features: row.features,
  reasons: row.reasons,
});

/** What the run actually is, against what the decision says it would have been without routing. */
async function assertSessionIsBaseline(
  db: PrismaClient,
  sessionId: string,
  expected: { provider: string; model: string | null; effort: string | null },
  baseline: unknown,
) {
  const session = await db.session.findUniqueOrThrow({
    where: { id: sessionId }, select: { provider: true, model: true, effort: true },
  });
  assert.deepEqual(session, expected, 'no tier was decided, so the Session is what it was before routing');
  const recorded = baseline as { provider: string; model: string | null; effort: string | null };
  assert.deepEqual(
    { provider: recorded.provider, model: recorded.model, effort: recorded.effort }, expected,
    'and the decision\'s baseline names exactly the Session that ran',
  );
}

/** A decided tier is applied: the Session runs on it, and the baseline still names what would have run. */
async function assertSessionIsRoute(
  db: PrismaClient,
  sessionId: string,
  route: { provider: string | null; model: string | null; effort: string | null },
  baseline: unknown,
) {
  const session = await db.session.findUniqueOrThrow({
    where: { id: sessionId }, select: { provider: true, model: true, effort: true },
  });
  assert.deepEqual(session, { provider: route.provider, model: route.model, effort: route.effort },
    'the account has smart selection on, so the Session is the route');
  const recorded = baseline as { provider: string; model: string | null; effort: string | null };
  assert.deepEqual(
    { provider: recorded.provider, model: recorded.model, effort: recorded.effort },
    { provider: 'claude', model: null, effort: AGENT_EFFORT },
    'and the decision\'s baseline still names what would have run without routing',
  );
}

test('a fresh run records one decision, frozen in a v3 target, and runs on it',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const target = await fixture(services.db, 'single');
      const [taskId] = target.taskIds;
      const press = randomUUID();

      const sessionId = await runNow(services, target, taskId, press);

      assert.equal(sessionId, desiredIdFor(taskId, press));
      const rows = await decisionsOf(services.db, taskId);
      assert.equal(rows.length, 1, 'one fresh run, one decision');
      const [row] = rows;
      assert.equal(row.ownerId, target.ownerId);
      assert.equal(row.requestToken, press, 'keyed by the run request the lease was taken under');
      assert.equal(row.sessionId, sessionId, 'and joined to the Session its plan named');
      // Routing had something to say — tier M is Sonnet at medium — and it was applied.
      assert.deepEqual(
        { applied: row.applied, policyVersion: row.policyVersion, level: row.level,
          provider: row.provider, model: row.model, effort: row.effort },
        { applied: true, policyVersion: 10, level: 'M', provider: 'claude', model: SONNET, effort: 'medium' },
      );
      assert.equal(row.reasons[0], `[coordinator] Tier M: suggested by the coordinator — ${HINT_REASON}`);
      assert.deepEqual(row.baseline, {
        // The task pins only the provider, so its engine is the one that provider runs on by default.
        engine: 'claude', engineSource: 'provider-pin',
        provider: 'claude', providerSource: 'task-pin', model: null, runtimeDefaultModel: OPUS,
        effort: AGENT_EFFORT, permissionMode: 'auto',
      });
      const features = row.features as Record<string, unknown>;
      assert.equal(features.modelHint, 'M');
      assert.equal('modelRouting' in features, false, 'the Agent\'s old switch is not read, nor recorded');
      assert.equal(features.priorRuns, 0);
      assert.equal(features.lastRun, null);
      assert.equal(features.escalatedFrom, null);
      assert.equal(features.dependents, 0);
      assert.ok((features.promptChars as number) > 0);

      // THE RUN TARGET IS v3 (docs/provider-engine-contract.md §6.4): what is dispatched is the route,
      // beside the decision it was planned with, which names the engine it chose.
      const bound = await receipt(services.db, target.ownerId, TASK_RUN_ACTION.execute, press);
      assert.equal(bound.status, 'COMPLETED');
      assert.equal(bound.target.v, 3);
      assert.equal(bound.target.kind, 'RUN');
      assert.deepEqual(
        { provider: bound.target.provider, model: bound.target.model, effort: bound.target.effort },
        { provider: 'claude', model: SONNET, effort: 'medium' },
      );
      // The frozen route carries the tier its pick runs at, as the row records it (pick_level).
      assert.deepEqual(bound.target.route, { ...snapshotOf(row), engine: 'claude', pickLevel: 'M' });
      assert.equal(row.pickLevel, 'M');

      await assertSessionIsRoute(services.db, sessionId, row, row.baseline);

      // The same press again is answered from its receipt, and adds nothing.
      assert.equal(await runNow(services, target, taskId, press), sessionId);
      assert.equal((await decisionsOf(services.db, taskId)).length, 1);
    } finally {
      await services.db.$disconnect();
    }
  });

test('a bulk run records one decision per fresh item, under that item\'s own request name',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      // A tier, no suggestion at all, and a model pin: the three answers a decision can give.
      const target = await fixture(services.db, 'bulk', [
        { modelHint: 'S' },
        { modelHint: null },
        { model: OPUS },
      ]);
      const [suggested, unsuggested, pinned] = target.taskIds;
      const press = randomUUID();

      const answer = await services.tasks.batchExecute(target.ownerId, target.taskIds, undefined, press);

      assert.equal(answer.dispatched, 3, JSON.stringify(answer));
      const bound = await receipt(services.db, target.ownerId, TASK_RUN_ACTION.batchExecute, press);
      assert.equal(bound.target.v, 3);
      assert.equal(bound.target.kind, 'BATCH');
      const expected = new Map([
        [suggested, {
          decision: { level: 'S', model: SONNET, effort: 'low' },
          session: { provider: 'claude', model: SONNET, effort: 'low' },
          reason: `[coordinator] Tier S: suggested by the coordinator — ${HINT_REASON}`,
        }],
        [unsuggested, {
          // Not routed: the baseline, whose model is the runtime default the first claim resolves.
          decision: { level: null, model: null, effort: AGENT_EFFORT },
          session: { provider: 'claude', model: null, effort: AGENT_EFFORT },
          reason: "[not-routed] No suggestion — keeps the agent's model, as today",
        }],
        [pinned, {
          decision: { level: null, model: OPUS, effort: AGENT_EFFORT },
          session: { provider: 'claude', model: OPUS, effort: AGENT_EFFORT },
          reason: `[not-routed] Task pin: ${OPUS}`,
        }],
      ]);
      for (const [taskId, want] of expected) {
        const token = TASK_RUN_TRIGGER.batch(press, taskId);
        const sessionId = answer.results.find((r) => r.id === taskId)?.sessionId;
        assert.equal(sessionId, desiredIdFor(taskId, token));
        const rows = await decisionsOf(services.db, taskId);
        assert.equal(rows.length, 1, `one decision for ${taskId}`);
        const [row] = rows;
        assert.equal(row.requestToken, token);
        assert.equal(row.sessionId, sessionId);
        assert.equal(row.applied, row.level !== null, 'applied exactly when a tier was decided');
        assert.deepEqual({ level: row.level, model: row.model, effort: row.effort }, want.decision);
        assert.equal(row.reasons[0], want.reason);
        const item = bound.target.items.find((i: { taskId: string }) => i.taskId === taskId);
        assert.equal(item.effort, row.applied ? row.effort : null);
        assert.deepEqual(item.route, { ...snapshotOf(row), engine: 'claude', pickLevel: row.pickLevel });
        if (row.applied) await assertSessionIsRoute(services.db, sessionId!, want.session, row.baseline);
        else await assertSessionIsBaseline(services.db, sessionId!, want.session, row.baseline);
      }
    } finally {
      await services.db.$disconnect();
    }
  });

test('a takeover carries out the bound decision instead of routing again, and records it once',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const target = await fixture(services.db, 'takeover');
      const [taskId] = target.taskIds;
      const press = randomUUID();
      // Decided at S by a holder that died between binding and recording; the task now says M. Bound
      // as a shadow decision (`applied: false`), as one bound before 2026-11-20 is: it is carried out as bound.
      const route = {
        policyVersion: 4, applied: false, level: 'S', provider: 'claude', model: SONNET, effort: 'low',
        baseline: { provider: 'claude', model: null, effort: AGENT_EFFORT }, features: { modelHint: 'S' },
        reasons: ['decided by the holder that died'],
      };
      await boundReceipt(services.db, target.ownerId, TASK_RUN_ACTION.execute, press, `task:${taskId}`, {
        v: 2, kind: 'RUN', plan: { kind: 'CREATE', sessionId: desiredIdFor(taskId, press) },
        taskId, title: 'takeover', prompt: 'do it', workspaceId: target.agentId,
        runnerId: target.runnerId, provider: 'claude', model: null, effort: null, route,
        projectId: target.projectId, batch: null, dispatchOrigin: 'USER', runSource: 'MANUAL',
        runAt: null, clearFailed: false, auto: false,
      });

      const sessionId = await runNow(services, target, taskId, press);

      assert.equal(sessionId, desiredIdFor(taskId, press));
      const [row, ...more] = await decisionsOf(services.db, taskId);
      assert.equal(more.length, 0);
      assert.equal(row.sessionId, sessionId);
      assert.deepEqual(snapshotOf(row), route, 'the frozen decision, not a fresh one');

      // And replayed once more through another takeover, it is the same one row.
      await rewindToBound(services.db, target.ownerId, TASK_RUN_ACTION.execute, press);
      assert.equal(await runNow(services, target, taskId, press), sessionId);
      const again = await decisionsOf(services.db, taskId);
      assert.deepEqual(again.map((r) => r.id), [row.id], 'a replay writes no second decision');
      assert.equal(await services.db.session.count({ where: { taskId } }), 1);
    } finally {
      await services.db.$disconnect();
    }
  });

test('replaying an answered single run or bulk run through a takeover writes no second decision',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const target = await fixture(services.db, 'replay', [{}, {}]);
      const [single, other] = target.taskIds;
      const press = randomUUID();
      const sessionId = await runNow(services, target, single, press);
      const [first] = await decisionsOf(services.db, single);

      await rewindToBound(services.db, target.ownerId, TASK_RUN_ACTION.execute, press);
      assert.equal(await runNow(services, target, single, press), sessionId);
      assert.deepEqual((await decisionsOf(services.db, single)).map((r) => r.id), [first.id]);

      // A bulk press over both, after the single run has ended: one fresh item each.
      await services.db.session.update({
        where: { id: sessionId }, data: { turnState: null, finishedAt: new Date() },
      });
      const bulk = randomUUID();
      const answer = await services.tasks.batchExecute(target.ownerId, target.taskIds, undefined, bulk);
      assert.equal(answer.dispatched, 2, JSON.stringify(answer));
      const written = await services.db.taskRouteDecision.findMany({
        where: { ownerId: target.ownerId }, orderBy: { id: 'asc' },
      });
      assert.equal(written.length, 3);

      await rewindToBound(services.db, target.ownerId, TASK_RUN_ACTION.batchExecute, bulk);
      const replayed = await services.tasks.batchExecute(target.ownerId, target.taskIds, undefined, bulk);
      assert.deepEqual(replayed.results, answer.results, 'the replay answers with the same runs');
      assert.deepEqual(
        (await services.db.taskRouteDecision.findMany({
          where: { ownerId: target.ownerId }, orderBy: { id: 'asc' },
        })).map((r) => r.id),
        written.map((r) => r.id),
        'and adds no decision',
      );
      assert.equal(await services.db.session.count({ where: { taskId: other } }), 1);
    } finally {
      await services.db.$disconnect();
    }
  });

test('a v1 target bound before the upgrade is still carried out, recording nothing; v4 is refused',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const target = await fixture(services.db, 'v1', [{}, {}, {}]);
      const [single, bulk, unknown] = target.taskIds;
      const press = randomUUID();
      await boundReceipt(services.db, target.ownerId, TASK_RUN_ACTION.execute, press, `task:${single}`, {
        v: 1, kind: 'RUN', plan: { kind: 'CREATE', sessionId: desiredIdFor(single, press) },
        taskId: single, title: 'v1', prompt: 'do it', workspaceId: target.agentId,
        runnerId: target.runnerId, provider: 'claude', model: null, projectId: target.projectId,
        batch: null, dispatchOrigin: 'USER', runSource: 'MANUAL', runAt: null,
        clearFailed: false, auto: false,
      });
      assert.equal(await runNow(services, target, single, press), desiredIdFor(single, press));

      const bulkPress = randomUUID();
      const bulkToken = TASK_RUN_TRIGGER.batch(bulkPress, bulk);
      await boundReceipt(
        services.db, target.ownerId, TASK_RUN_ACTION.batchExecute, bulkPress, `tasks:${bulk}|max:`, {
          v: 1, kind: 'BATCH', batchId: null, maxConcurrent: null, skipped: [],
          runnerIds: [target.runnerId],
          items: [{
            kind: 'CREATE', sessionId: desiredIdFor(bulk, bulkToken), taskId: bulk, title: 'v1 bulk',
            prompt: 'do it', workspaceId: target.agentId, runnerId: target.runnerId,
            provider: 'claude', model: null, runAt: null, clearFailed: false,
            projectId: target.projectId,
          }],
        },
      );
      const answer = await services.tasks.batchExecute(target.ownerId, [bulk], undefined, bulkPress);
      assert.deepEqual(answer.results, [{ id: bulk, ok: true, sessionId: desiredIdFor(bulk, bulkToken) }]);

      assert.equal(await services.db.taskRouteDecision.count({ where: { ownerId: target.ownerId } }), 0,
        'a plan that predates routing decided nothing, so nothing is recorded for it');
      const detail = await services.tasks.get(target.ownerId, single) as unknown as {
        sessions: Array<{ route: unknown }>;
      };
      assert.equal(detail.sessions[0].route, null);

      const futurePress = randomUUID();
      await boundReceipt(services.db, target.ownerId, TASK_RUN_ACTION.execute, futurePress,
        `task:${unknown}`, { v: 4, kind: 'RUN' });
      await assert.rejects(
        () => services.tasks.execute(target.ownerId, unknown, undefined, futurePress),
        (error: Error & { response?: { code?: string } }) =>
          error.response?.code === 'TASK_RUN_REQUEST_UNREADABLE',
      );
    } finally {
      await services.db.$disconnect();
    }
  });

test('a press that continues a paused run is not routed', { skip, timeout: 120_000 }, async () => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const services = connect();
  try {
    const target = await fixture(services.db, 'resume');
    const [taskId] = target.taskIds;
    const paused = await runNow(services, target, taskId, randomUUID());
    await services.db.session.update({
      where: { id: paused }, data: { turnState: null },
    });
    const press = randomUUID();

    assert.equal(await runNow(services, target, taskId, press), paused, 'the paused run is continued');

    const bound = await receipt(services.db, target.ownerId, TASK_RUN_ACTION.execute, press);
    assert.equal(bound.target.plan.kind, 'RESUME');
    assert.equal(bound.target.route, null);
    assert.equal((await decisionsOf(services.db, taskId)).some((r) => r.requestToken === press), false);
  } finally {
    await services.db.$disconnect();
  }
});

test('earlier work runs feed the decision; task and session details carry each run\'s route',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const target = await fixture(services.db, 'history');
      const [taskId] = target.taskIds;
      // Run 1 ran on Sonnet (tier M) and failed; run 2 stopped at a usage limit, which says nothing
      // about the task and is skipped.
      const run1 = await runNow(services, target, taskId, randomUUID());
      await services.db.session.update({
        where: { id: run1 },
        data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date(), model: SONNET, error: 'the engine exited 1' },
      });
      const run2 = await runNow(services, target, taskId, randomUUID());
      await services.db.session.update({
        where: { id: run2 },
        data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date(), model: OPUS,
          error: "You've hit your weekly limit · resets 1pm" },
      });
      const run3 = await runNow(services, target, taskId, randomUUID());

      const row = (await decisionsOf(services.db, taskId)).find((r) => r.sessionId === run3)!;
      assert.equal(row.level, 'L', 'one tier above run 1');
      assert.deepEqual({ model: row.model, effort: row.effort, applied: row.applied },
        { model: OPUS, effort: 'high', applied: true });
      const features = row.features as Record<string, unknown>;
      assert.deepEqual(
        { priorRuns: features.priorRuns, priorFailures: features.priorFailures,
          quotaFailuresSkipped: features.quotaFailuresSkipped, escalatedFrom: features.escalatedFrom },
        { priorRuns: 2, priorFailures: 1, quotaFailuresSkipped: 1, escalatedFrom: 'M' },
      );
      assert.deepEqual(features.lastRun, { ordinal: 1, level: 'M', model: SONNET, outcome: 'FAILED' });
      assert.ok(row.reasons.includes('Run 2 hit a usage limit — not counted'), row.reasons.join(' | '));
      await assertSessionIsRoute(services.db, run3, row, row.baseline);

      const summary = {
        level: 'L', provider: 'claude', model: OPUS, effort: 'high', applied: true, escalated: true,
        reasons: row.reasons, relaxedRun: null, policyVersion: 10, decidedAt: row.createdAt,
      };
      const detail = await services.tasks.get(target.ownerId, taskId) as unknown as {
        sessions: Array<{ id: string; route: Record<string, unknown> | null }>;
        modelHintOptions: unknown;
      };
      assert.deepEqual(detail.sessions.find((s) => s.id === run3)?.route, summary);
      assert.equal(detail.sessions.find((s) => s.id === run1)?.route?.level, 'M');
      assert.equal(detail.sessions.find((s) => s.id === run1)?.route?.escalated, false);
      const session = await services.sessions.get(target.ownerId, run3) as unknown as { route: unknown };
      assert.deepEqual(session.route, summary);
      // The Suggested picker, resolved on the Agent's runner from the router's own tier table.
      assert.deepEqual(detail.modelHintOptions, [
        { level: 'S', engine: 'claude', provider: 'claude', model: SONNET, label: 'Sonnet 5.5', effort: 'low' },
        { level: 'M', engine: 'claude', provider: 'claude', model: SONNET, label: 'Sonnet 5.5', effort: 'medium' },
        { level: 'L', engine: 'claude', provider: 'claude', model: OPUS, label: 'Opus 5.5', effort: 'high' },
        { level: 'XL', engine: 'claude', provider: 'claude', model: OPUS, label: 'Opus 5.5', effort: 'max' },
      ]);
    } finally {
      await services.db.$disconnect();
    }
  });

test('missing hint infers a tier from current features while hint and pin keep precedence',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const target = await fixture(services.db, 'rule-shadow', [
        { modelHint: null }, { modelHint: 'S' }, { modelHint: null, model: OPUS },
      ]);
      for (const taskId of target.taskIds) {
        await services.db.task.update({ where: { id: taskId }, data: { isForeman: true } });
        const sessionId = await runNow(services, target, taskId, randomUUID());
        const [row] = await decisionsOf(services.db, taskId);
        const index = target.taskIds.indexOf(taskId);
        assert.equal(row.level, index === 0 ? 'L' : index === 1 ? 'S' : null);
        assert.equal(row.applied, index !== 2, 'a decided tier is applied; the pin decides none');
        assert.equal(row.policyVersion, 10);
        if (index === 0) {
          assert.match(row.reasons[0], /\[rule\] Rule inference/);
          assert.equal((row.features as Record<string, unknown>).isForeman, true);
        }
        if (index === 2) {
          await assertSessionIsBaseline(services.db, sessionId,
            { provider: 'claude', model: OPUS, effort: AGENT_EFFORT }, row.baseline);
        } else {
          await assertSessionIsRoute(services.db, sessionId, row, row.baseline);
        }
      }
    } finally {
      await services.db.$disconnect();
    }
  });

test('each routed decision records where its tier came from; the draw\'s columns are read back with the run',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const target = await fixture(services.db, 'draw', [{}, { modelHint: null }, { modelHint: null, model: OPUS }]);
      const [hinted, unhinted, pinned] = target.taskIds;
      const featuresOf = async (taskId: string, sessionId: string) =>
        (await decisionsOf(services.db, taskId)).find((r) => r.sessionId === sessionId)!.features as Record<string, unknown>;
      const fail = (sessionId: string) => services.db.session.update({
        where: { id: sessionId },
        data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date(), error: 'the engine exited 1' },
      });

      const run1 = await runNow(services, target, hinted, randomUUID());
      assert.equal((await featuresOf(hinted, run1)).tierSource, 'hint');
      await fail(run1);
      const run2 = await runNow(services, target, hinted, randomUUID());
      assert.equal((await featuresOf(hinted, run2)).tierSource, 'escalate');
      await fail(run2);
      const run3 = await runNow(services, target, hinted, randomUUID());

      // No suggestion: the structural rule's tier, then the Optimize For minimum's.
      await services.db.task.update({ where: { id: unhinted }, data: { isForeman: true } });
      const ruled = await runNow(services, target, unhinted, randomUUID());
      assert.equal((await featuresOf(unhinted, ruled)).tierSource, 'rule');
      await services.db.task.update({ where: { id: unhinted }, data: { isForeman: false } });
      await services.db.user.update({
        where: { id: target.ownerId }, data: { preferences: { modelRouting: true, optimizeFor: 'balance' } },
      });
      await services.db.session.update({
        where: { id: ruled }, data: { turnState: null, lastTurnOutcome: 'ANSWERED', finishedAt: new Date() },
      });
      const floored = await runNow(services, target, unhinted, randomUUID());
      assert.equal((await featuresOf(unhinted, floored)).tierSource, 'default');
      // A model pin routes no tier, so there is no source to record.
      const named = await runNow(services, target, pinned, randomUUID());
      assert.equal('tierSource' in await featuresOf(pinned, named), false);

      // Nothing draws yet: no run is written with an arm or a row, and neither reader reports one.
      const prisma = services.db as unknown as PrismaService;
      const undrawn = await readRunHistory(prisma, target.ownerId, hinted);
      assert.deepEqual(undrawn.map((run) => ['trialArm' in run, 'trialRowId' in run]),
        [[false, false], [false, false], [false, false]]);
      assert.deepEqual((await decisionsOf(services.db, hinted)).map((r) => [r.trialArm, r.trialRowId]),
        [[null, null], [null, null], [null, null]]);

      const rowId = randomUUID();
      const record = (sessionId: string, trialArm: string, trialRowId: string) =>
        services.db.taskRouteDecision.updateMany({ where: { sessionId }, data: { trialArm, trialRowId } });
      await record(run1, 'trial', rowId);
      await record(run2, 'control', rowId);
      await record(run3, 'explore', rowId);
      const history = await readRunHistory(prisma, target.ownerId, hinted);
      assert.deepEqual(history.map((run) => [run.ordinal, run.trialArm, run.trialRowId]),
        [[3, 'explore', rowId], [2, 'control', rowId], [1, 'trial', rowId]]);

      const detail = await services.tasks.get(target.ownerId, hinted) as unknown as {
        sessions: Array<{ id: string; route: { trialArm?: string; trialRowId?: string } | null }>;
      };
      const listed = detail.sessions.find((s) => s.id === run1)?.route;
      assert.deepEqual([listed?.trialArm, listed?.trialRowId], ['trial', rowId]);
      const session = await services.sessions.get(target.ownerId, run3) as unknown as {
        route: { trialArm?: string; trialRowId?: string };
      };
      assert.deepEqual([session.route.trialArm, session.route.trialRowId], ['explore', rowId]);
      const plain = await services.sessions.get(target.ownerId, named) as unknown as { route: object };
      assert.equal('trialArm' in plain.route || 'trialRowId' in plain.route, false);
    } finally {
      await services.db.$disconnect();
    }
  });

test('a dispatch reads a cell\'s standing and the Adaptive tiers switch, and an escalated run leaves the row that failed',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    const FABLE = 'claude-fable-5-2';
    const row = { name: 'Claude Fable 5.2' };
    const switches = (enabled: boolean) => services.db.modelTierAdaptiveState.update({ where: { id: 1 }, data: { enabled } });
    try {
      // The table as the daily job would leave it: Fable, which stands before Opus, shown worse at L.
      await services.db.modelTier.updateMany({
        where: row,
        data: { standing: { L: { state: 'worse', since: new Date().toISOString(), passes: 7, samples: 16, effectiveSamples: 16 } } },
      });
      const target = await fixture(services.db, 'standing', [{ modelHint: 'L' }, { modelHint: 'L' }]);
      await services.db.runner.update({
        where: { id: target.runnerId },
        data: {
          modelCatalog: {
            claude: [FABLE, OPUS, SONNET].map((value) => ({ value, label: value, permissionModes: ['default', 'auto'] })),
          },
        },
      });
      const [read, unread] = target.taskIds;
      const decisionOf = async (taskId: string, sessionId: string) =>
        (await decisionsOf(services.db, taskId)).find((r) => r.sessionId === sessionId)!;
      const fail = (sessionId: string, model: string) => services.db.session.update({
        where: { id: sessionId },
        data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date(), model, error: 'the engine exited 1' },
      });

      const first = await runNow(services, target, read, randomUUID());
      const ranked = await decisionOf(read, first);
      assert.deepEqual([ranked.level, ranked.model, ranked.policyVersion], ['L', OPUS, 10]);
      assert.ok(ranked.reasons.includes('Claude Fable 5.2 is below the other tier L models (7 of 16 first runs passed)'),
        ranked.reasons.join(' | '));
      await assertSessionIsRoute(services.db, first, ranked, ranked.baseline);
      // Opus fails: at XL the Agent's own Opus would be kept, and the re-run rule moves it to Fable.
      await fail(first, OPUS);
      const second = await runNow(services, target, read, randomUUID());
      const rerun = await decisionOf(read, second);
      assert.deepEqual([rerun.level, rerun.model], ['XL', FABLE]);
      assert.ok(rerun.reasons.includes('Not Claude Opus 5.5 again: run 1 failed on it'), rerun.reasons.join(' | '));
      await assertSessionIsRoute(services.db, second, rerun, rerun.baseline);

      // Off, the switch stops both: Fable by its place in the table, and the row that failed runs again.
      await switches(false);
      const off = await runNow(services, target, unread, randomUUID());
      const plain = await decisionOf(unread, off);
      assert.deepEqual([plain.level, plain.model], ['L', FABLE]);
      await fail(off, FABLE);
      const again = await decisionOf(unread, await runNow(services, target, unread, randomUUID()));
      assert.deepEqual([again.level, again.model], ['XL', FABLE]);
      assert.equal(again.reasons.some((r) => r.includes(' again: ') || r.includes(' is below ')), false, again.reasons.join(' | '));
    } finally {
      await switches(true);
      await services.db.modelTier.updateMany({ where: row, data: { standing: Prisma.DbNull } });
      await services.db.$disconnect();
    }
  });

test('a drawn first run goes to its tier\'s exploration queue: the cap holds within a bulk run, and the decision records the arm and the row',
  { skip, timeout: 180_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    const FABLE = 'claude-fable-5-2';
    const opus = { name: 'Claude Opus 5.5' };
    const exploration = (on: boolean) => services.db.modelTierAdaptiveState.update({ where: { id: 1 }, data: { exploration: on } });
    /** A task id whose draw falls in `band`: the draw is the task id's alone. */
    const idIn = (band: ReturnType<typeof drawBand>) => {
      for (;;) {
        const id = randomUUID();
        if (drawBand(tierDraw(id)) === band) return id;
      }
    };
    const EXPLORE_LINE = '[explore] Own-tier exploration: Claude Opus 5.5, a tier L model with 7 of the 20 first runs it needs at tier L, '
      + 'takes this task (1 eligible task in 5). If it fails, the task is raised a tier, as after any failed run.';
    try {
      // The table as the daily job would leave it: Opus heads tier L's queue, 13 first runs short of its 20.
      await services.db.modelTier.updateMany({
        where: opus,
        data: {
          standing: {
            L: { state: 'below', since: new Date().toISOString(), queue: 1, part: 'below', passes: 6, samples: 7, effectivePasses: 6, effectiveSamples: 7, open: 0 },
          },
        },
      });
      const { id: opusRowId } = await services.db.modelTier.findFirstOrThrow({ where: opus, select: { id: true } });
      const drawn = [1, 2, 3, 4, 5].map(() => idIn('explore'));
      const undrawn = [idIn('normal'), idIn('trial')];
      const [later, again, off] = [idIn('explore'), idIn('explore'), idIn('explore')];
      const target = await fixture(services.db, 'explore',
        [...drawn, ...undrawn, later, again, off].map((id) => ({ id, modelHint: 'L' })));
      // The Agent's own Claude holds Fable, which stands first at L and keeps every run that is not drawn.
      await services.db.runner.update({
        where: { id: target.runnerId },
        data: {
          modelCatalog: {
            claude: [FABLE, OPUS, SONNET].map((value) => ({ value, label: value, permissionModes: ['default', 'auto'] })),
          },
        },
      });
      const decisionOf = async (taskId: string) => {
        const rows = await decisionsOf(services.db, taskId);
        assert.equal(rows.length, 1, `one decision for ${taskId}`);
        return rows[0];
      };
      const assertNormal = (row: Awaited<ReturnType<typeof decisionOf>>, why: string) => {
        assert.deepEqual([row.level, row.pickLevel, row.model, row.trialArm, row.trialRowId], ['L', 'L', FABLE, null, null], why);
        assert.equal('tierExplore' in (row.features as object), false, why);
        assert.equal(row.reasons.some((r) => r.startsWith('[explore]')), false, why);
        assert.ok(row.reasons.includes("Engine claude: this agent's own engine, which can take the run at tier L"), why);
      };

      // One press of seven first runs: five drawn for exploration, one in the trial band, one in neither.
      const press = randomUUID();
      const answer = await services.tasks.batchExecute(target.ownerId, [...drawn, ...undrawn], undefined, press);
      assert.equal(answer.dispatched, 7, JSON.stringify(answer));
      const bound = await receipt(services.db, target.ownerId, TASK_RUN_ACTION.batchExecute, press);
      const rows = await Promise.all(drawn.map(decisionOf));
      const exploredRuns = rows.filter((row) => row.trialArm === 'explore');
      assert.equal(exploredRuns.length, 3, 'the press counts its own picks: three runs for the cell, and no more');
      for (const row of exploredRuns) {
        // Opus on the Agent's own account, at exactly the asked tier, in place of the own-engine pick (Fable).
        assert.deepEqual([row.level, row.pickLevel, row.provider, row.model, row.effort, row.trialRowId, row.policyVersion],
          ['L', 'L', 'claude', OPUS, 'high', opusRowId, 10]);
        assert.deepEqual((row.features as Record<string, unknown>).tierExplore, { tier: 'L', draw: tierDraw(row.taskId), part: 'below' });
        assert.ok(row.reasons.includes(EXPLORE_LINE), row.reasons.join(' | '));
        assert.equal(row.reasons.some((r) => r.startsWith('Engine claude:')), false, row.reasons.join(' | '));
        await assertSessionIsRoute(services.db, row.sessionId!, row, row.baseline);
        // The frozen plan carries the arm and the row, so a takeover records the same decision.
        const item = bound.target.items.find((i: { taskId: string }) => i.taskId === row.taskId);
        assert.deepEqual([item.route.trialArm, item.route.trialRowId], ['explore', opusRowId]);
        const session = await services.sessions.get(target.ownerId, row.sessionId!) as unknown as {
          route: { trialArm?: string; trialRowId?: string; tierExplore?: { model: string; tier: string } };
        };
        assert.deepEqual([session.route.trialArm, session.route.trialRowId, session.route.tierExplore],
          ['explore', opusRowId, { model: OPUS, tier: 'L' }]);
      }
      for (const row of rows.filter((entry) => entry.trialArm !== 'explore')) assertNormal(row, 'drawn, and the cell had its three runs');
      for (const taskId of undrawn) assertNormal(await decisionOf(taskId), 'outside exploration\'s band');

      // A later dispatch reads the count with its other inputs: the cell has had its three runs in the last 24 hours.
      await runNow(services, target, later, randomUUID());
      assertNormal(await decisionOf(later), 'the daily cap, read from the recorded decisions');
      // The 24 hours roll: once those runs are a day old the cell takes the next drawn run.
      await services.db.$executeRaw`
        UPDATE "task_route_decision" SET "created_at" = "created_at" - interval '25 hours' WHERE "trial_row_id" = ${opusRowId}::uuid`;
      await runNow(services, target, again, randomUUID());
      const next = await decisionOf(again);
      assert.deepEqual([next.model, next.trialArm, next.trialRowId], [OPUS, 'explore', opusRowId]);

      // Own-tier exploration off: the draw stops, and nothing else does.
      await exploration(false);
      await runNow(services, target, off, randomUUID());
      assertNormal(await decisionOf(off), 'the switch is off');
    } finally {
      await exploration(true);
      await services.db.modelTier.updateMany({ where: opus, data: { standing: Prisma.DbNull } });
      await services.db.$disconnect();
    }
  });

test('a tier trial on the same draw: both arms recorded, the caps read at dispatch, and a failed trial re-run at the asked tier',
  { skip, timeout: 180_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    const FABLE = 'claude-fable-5-2';
    const sonnet = { name: 'Claude Sonnet 5.5' };
    const switches = (tierTrials: boolean) => services.db.modelTierAdaptiveState.update({ where: { id: 1 }, data: { tierTrials } });
    const idIn = (band: ReturnType<typeof drawBand>) => {
      for (;;) {
        const id = randomUUID();
        if (drawBand(tierDraw(id)) === band) return id;
      }
    };
    const trialLine = (n: number) => '[trial] Tier trial: Claude Sonnet 5.5, a tier M model, takes this tier L task '
      + `(1 eligible task in 10; run ${n} of at most 50). If it fails, the task runs again at tier L.`;
    try {
      // The table as the daily job would leave it when it opens an episode: Sonnet, a tier M row, being tried at L.
      const startedAt = new Date(Date.now() - 60_000);
      await services.db.modelTier.updateMany({ where: sonnet, data: { trialTier: 'L', trialStartedAt: startedAt } });
      const { id: rowId } = await services.db.modelTier.findFirstOrThrow({ where: sonnet, select: { id: true } });
      const drawn = [1, 2, 3, 4, 5].map(() => idIn('trial'));
      const controls = [idIn('normal'), idIn('normal')];
      const explored = idIn('explore');
      const [later, again, full, last, off] = [idIn('trial'), idIn('trial'), idIn('trial'), idIn('trial'), idIn('trial')];
      const target = await fixture(services.db, 'trial',
        [...drawn, ...controls, explored, later, again, full, last, off].map((id) => ({ id, modelHint: 'L' })));
      // The Agent's own Claude holds Fable at L, which keeps every run that is not drawn; Sonnet stands one below.
      await services.db.runner.update({
        where: { id: target.runnerId },
        data: {
          modelCatalog: {
            claude: [FABLE, OPUS, SONNET].map((value) => ({ value, label: value, permissionModes: ['default', 'auto'] })),
          },
        },
      });
      const decisionOf = async (taskId: string) => {
        const rows = await decisionsOf(services.db, taskId);
        assert.equal(rows.length, 1, `one decision for ${taskId}`);
        return rows[0];
      };
      const assertNeither = (row: Awaited<ReturnType<typeof decisionOf>>, why: string) => {
        assert.deepEqual([row.level, row.pickLevel, row.model, row.trialArm, row.trialRowId], ['L', 'L', FABLE, null, null], why);
        assert.equal('tierTrial' in (row.features as object), false, why);
        assert.equal(row.reasons.some((r) => r.startsWith('[trial]')), false, why);
      };

      // One press of eight first runs: five in the trial band, two no draw can take, one in exploration's band.
      const press = randomUUID();
      const answer = await services.tasks.batchExecute(target.ownerId, [...drawn, ...controls, explored], undefined, press);
      assert.equal(answer.dispatched, 8, JSON.stringify(answer));
      const bound = await receipt(services.db, target.ownerId, TASK_RUN_ACTION.batchExecute, press);
      const rows = await Promise.all(drawn.map(decisionOf));
      const tried = rows.filter((row) => row.trialArm === 'trial');
      assert.equal(tried.length, 3, 'the press counts its own picks: three trial runs of the row, and no more');
      for (const row of tried) {
        // Sonnet on the Agent's own account, recorded one tier below the asked one, at the effort L would be written at.
        assert.deepEqual([row.level, row.pickLevel, row.provider, row.model, row.effort, row.trialRowId, row.policyVersion],
          ['L', 'M', 'claude', SONNET, 'high', rowId, 10]);
        assert.deepEqual((row.features as Record<string, unknown>).tierTrial, { tier: 'L', arm: 'trial', draw: tierDraw(row.taskId) });
        assert.equal((row.features as Record<string, unknown>).tierSource, 'hint');
        await assertSessionIsRoute(services.db, row.sessionId!, row, row.baseline);
        // The frozen plan carries the arm and the row, so a takeover records the same decision.
        const item = bound.target.items.find((i: { taskId: string }) => i.taskId === row.taskId);
        assert.deepEqual([item.route.trialArm, item.route.trialRowId, item.route.pickLevel], ['trial', rowId, 'M']);
        const session = await services.sessions.get(target.ownerId, row.sessionId!) as unknown as {
          route: { trialArm?: string; tierTrial?: { model: string; tier: string } };
        };
        assert.deepEqual([session.route.trialArm, session.route.tierTrial], ['trial', { model: SONNET, tier: 'L' }]);
      }
      assert.deepEqual(tried.flatMap((row) => row.reasons.filter((r) => r.startsWith('[trial]'))).sort(), [1, 2, 3].map(trialLine));
      for (const row of rows.filter((entry) => entry.trialArm !== 'trial')) assertNeither(row, 'drawn, and the row had its three runs');
      for (const taskId of controls) {
        const row = await decisionOf(taskId);
        assert.deepEqual([row.level, row.pickLevel, row.model, row.trialArm, row.trialRowId], ['L', 'L', FABLE, 'control', rowId]);
        assert.deepEqual((row.features as Record<string, unknown>).tierTrial, { tier: 'L', arm: 'control', draw: tierDraw(taskId) });
        assert.equal(row.reasons.some((r) => r.startsWith('[trial]')), false, row.reasons.join(' | '));
        const session = await services.sessions.get(target.ownerId, row.sessionId!) as unknown as { route: object };
        assert.equal('tierTrial' in session.route, false, 'a control run is not marked');
      }
      assertNeither(await decisionOf(explored), 'exploration\'s band, which no cell took');

      // The daily cap, read from the recorded decisions; once those runs are a day old the next drawn run is tried.
      await runNow(services, target, later, randomUUID());
      assertNeither(await decisionOf(later), 'three trial runs in the last 24 hours');
      const age = () => services.db.$executeRaw`
        UPDATE "task_route_decision" SET "created_at" = "created_at" - interval '25 hours'
         WHERE "trial_row_id" = ${rowId}::uuid AND "trial_arm" = 'trial' AND "created_at" > now() - interval '24 hours'`;
      await age();
      // The episode began before them.
      await services.db.modelTier.updateMany({ where: sonnet, data: { trialStartedAt: new Date(Date.now() - 30 * 86_400_000) } });
      const reread = connect();
      try {
        await runNow(reread, target, again, randomUUID());
        const fourth = await decisionOf(again);
        assert.deepEqual([fourth.model, fourth.trialArm], [SONNET, 'trial']);
        assert.ok(fourth.reasons.includes(trialLine(4)), fourth.reasons.join(' | '));

        // It fails: the next run is at the asked tier, not above it, on another row.
        await reread.db.session.update({
          where: { id: fourth.sessionId! },
          data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date(), model: SONNET, error: 'the engine exited 1' },
        });
        const second = await runNow(reread, target, again, randomUUID());
        const rerun = (await decisionsOf(reread.db, again)).find((row) => row.sessionId === second)!;
        assert.deepEqual([rerun.level, rerun.pickLevel, rerun.model, rerun.trialArm], ['L', 'L', FABLE, null]);
        assert.deepEqual(rerun.reasons.slice(0, 2), [
          '[escalate] Tier L — raised after run 1 (a tier trial of Claude Sonnet 5.5 at L, which ran at M) failed',
          'Not Claude Sonnet 5.5 again: run 1 failed on it',
        ]);

        // The episode's cap: with 49 trial runs since it began, the next is the 50th and the last.
        await age();
        const earlier = Array.from({ length: 45 }, () => ({
          ownerId: target.ownerId, taskId: full, requestToken: randomUUID(), sessionId: randomUUID(), applied: true,
          policyVersion: 8, level: 'L', pickLevel: 'M', trialArm: 'trial', trialRowId: rowId, provider: 'claude', model: SONNET,
          effort: 'high', baseline: {}, features: {}, reasons: [], createdAt: new Date(Date.now() - 26 * 3_600_000),
        }));
        await reread.db.taskRouteDecision.createMany({ data: earlier });
        // Four recorded above and 45 here are 49; `full` has its own decisions now, so it is not the one routed.
        await runNow(reread, target, last, randomUUID());
        const fiftieth = await decisionOf(last);
        assert.ok(fiftieth.reasons.includes(trialLine(50)), fiftieth.reasons.join(' | '));
        await age();
        await runNow(reread, target, off, randomUUID());
        assertNeither(await decisionOf(off), 'the episode has had its 50 trial runs');

        // Tier trials off: a run that would be tried is not, with the counts gone too.
        await reread.db.taskRouteDecision.deleteMany({ where: { trialRowId: rowId } });
        await switches(false);
        const spare = await fixture(reread.db, 'trial-off', [{ id: idIn('trial'), modelHint: 'L' }, { id: idIn('normal'), modelHint: 'L' }]);
        await reread.db.runner.update({
          where: { id: spare.runnerId },
          data: { modelCatalog: { claude: [FABLE, OPUS, SONNET].map((value) => ({ value, label: value, permissionModes: ['default', 'auto'] })) } },
        });
        for (const taskId of spare.taskIds) {
          await runNow(reread, spare, taskId, randomUUID());
          assertNeither(await decisionOf(taskId), 'the switch is off: no draw and no control');
        }
      } finally {
        await reread.db.$disconnect();
      }
    } finally {
      await switches(true);
      await services.db.modelTier.updateMany({ where: sonnet, data: { trialTier: null, trialStartedAt: null } });
      await services.db.$disconnect();
    }
  });
