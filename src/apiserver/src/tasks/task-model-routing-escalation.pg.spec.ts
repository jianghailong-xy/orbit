import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { ConflictException } from '@nestjs/common';
import {
  CreatorType,
  Prisma,
  PrismaClient,
  RunnerStatus,
  TaskStatus,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';

import { PrismaService } from '../prisma/prisma.service';
import { pgAdapterFor, prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated } from '../projects/coordinator-pg-test-safety';
import { establishProjectContractForPgTest } from '../projects/project-contract-test-helper';
import { projectAccountWait } from '../projects/project-open-item.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { executableAcceptanceFailureReason } from './executable-acceptance-round';
import { AUTO_RUN_RETRY_BACKOFF_MS } from './task-retry-policy';
import { TASK_RUN_TRIGGER } from './task-run-identity';
import { TasksService } from './tasks.service';
import { notCountedSql } from '../common/run-not-counted';
import { readRunHistory } from './task-route-decision';
import { turnStateOfWord } from '../sessions/session-turn-state';

/**
 * P3 of model routing (docs/model-routing-design.md §3.3): after a run that failed for anything but
 * a usage limit, the next fresh run is one tier up, to XL at most.
 *
 * The router's rules are unit-tested (model-routing.spec.ts). What is proven here is the history a
 * dispatch hands it, read off a real PostgreSQL: the task's work runs, newest first; the tier each
 * one's Route Decision named, found by `session_id`, else the model tier table's row of the model the run used; how each
 * run ended, read as `autoRunHoldOff` reads it — a usage-limit error says nothing about the task —
 * with the acceptance round's `acceptance command exited N; expected M` told apart; and a verifier's
 * FAIL or the owner's SEND_BACK, counted against the run they followed.
 *
 * Driven through the doors that start a fresh run — Run Now / `task_start` (`execute`), a bulk Run
 * (`batchExecute`) and the sweep's automatic re-run — each a new run request, so each is routed.
 * Each fixture's Agent has smart selection on unless a case says otherwise, so a decided tier is the
 * model and effort its Session is created on.
 */

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
/** The Agent's own effort: what a run that is not routed gets. */
const AGENT_EFFORT = 'max';
const HINT_REASON = 'one service plus its spec';
/**
 * Every task here is pinned to claude, so the SubAgent router picks among claude's four tier rows alone, and every
 * decision ends its tier reasons with the Agent's own engine keeping the run, the router's pick at the tier and its
 * count of candidates.
 */
const picked = (level: 'S' | 'M' | 'L' | 'XL', model: string, effort: string) => {
  // A row more than one tier below the asked tier is removed, not a candidate: Sonnet's S row at L, its S and M rows at XL.
  const below = { S: 0, M: 0, L: 1, XL: 2 }[level];
  return [
    `Engine claude: this agent's own engine, which can take the run at tier ${level}`,
    `Picked ${model} · ${effort} on claude (Cost): a subscription whose quota was not read, used before any metered key`,
    `1 candidate in tier ${level}, ${3 - below} more in other tiers or untiered; ties go by the owner's provider order`,
    ...(below ? [`${below} candidate${below === 1 ? '' : 's'} removed, each with its reason`] : []),
  ];
};
const AT = {
  S: picked('S', SONNET, 'low'), M: picked('M', SONNET, 'medium'), L: picked('L', OPUS, 'high'), XL: picked('XL', OPUS, 'max'),
};
/** The re-run rule's line (docs/model-tier-adaptive-design.md §6.4): the model that failed is set aside. */
const notAgain = (name: 'Sonnet' | 'Opus', run: number) => `Not Claude ${name} 5.5 again: run ${run} failed on it`;
/** A run asked at M after Sonnet, the only model of tier M, failed: Opus takes it a tier up, so it is not the
 *  router's first candidate and the Agent's own engine has nothing else at M. */
const OPUS_FOR_M = [
  "1 candidate in tier M, 3 more in other tiers or untiered; ties go by the owner's provider order",
  'Runs on claude-opus-5-5 · high on claude, subscription, quota unknown',
];
/** A run asked at L after Opus, the only model of tier L, failed: Sonnet, a tier down and still in reach, takes it. */
const SONNET_FOR_L = [
  "1 candidate in tier L, 2 more in other tiers or untiered; ties go by the owner's provider order",
  '1 candidate removed, each with its reason',
  'Runs on claude-sonnet-5-5 · medium on claude, subscription, quota unknown',
];
/** An ordinary failure: the engine died, nothing about a quota. */
const CRASH = 'the engine exited 1';
/** Claude Code's refusals once a window is spent: two of the usage-limit markers. */
const SESSION_LIMIT = "You've hit your session limit · resets 6:20pm (Europe/Berlin)";
const WEEKLY_LIMIT = "You've hit your weekly limit · resets 1pm (Europe/Berlin)";
/** OpenAI turning a run away at admission: transient, across models, nothing about the task. */
const AT_CAPACITY = 'Selected model is at capacity. Please try a different model.';

interface Services {
  db: PrismaClient;
  tasks: TasksService;
  workspaces: WorkspacesService;
}

/** A whole service stack over its own pool, publishing nothing. */
function connect(): Services {
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const publishes = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const sessions = new SessionsService(
    prisma,
    { notifySessionQueued: () => undefined } as unknown as QueueService,
    publishes,
  );
  return {
    db,
    tasks: new TasksService(prisma, sessions, publishes),
    workspaces: new WorkspacesService(prisma),
  };
}

interface Fixture {
  label: string;
  ownerId: string;
  runnerId: string;
  agentId: string;
  projectId: string;
}

/**
 * An owner with smart selection on, a runner reporting Opus and Sonnet, and its Agent (which has no
 * switch of its own any more: owner, 2026-11-20). The project has no coordinator; `started` makes it
 * one the sweep starts tasks in.
 */
async function fixture(
  services: Services,
  label: string,
  { started = false }: { started?: boolean } = {},
): Promise<Fixture> {
  const { db } = services;
  const target = {
    label,
    ownerId: randomUUID(),
    runnerId: randomUUID(),
    agentId: randomUUID(),
    projectId: randomUUID(),
  };
  const { ownerId, runnerId, agentId, projectId } = target;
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
      status: RunnerStatus.ONLINE, capabilities: [], capabilitiesReportedAt: new Date(), maxConcurrent: 10,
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
  // LEGACY dispatch authority: no coordinator.
  await db.project.create({
    data: {
      id: projectId, ownerId, title: label, maxConcurrentTasks: 10,
      startedAt: started ? new Date() : null,
    },
  });
  if (started) await establishProjectContractForPgTest(db, ownerId, projectId, label);
  return target;
}

/** A task of the fixture's, pinned to claude with the coordinator's suggestion of M unless `seed` says otherwise. */
async function taskIn(db: PrismaClient, target: Fixture, seed: Partial<Prisma.TaskUncheckedCreateInput> = {}) {
  const task = await db.task.create({
    data: {
      ownerId: target.ownerId, projectId: target.projectId, assigneeId: target.agentId,
      title: `${target.label} task`, creatorType: CreatorType.USER, creatorId: target.ownerId,
      completionCriterion: 'EVIDENCE_JUDGMENT', provider: 'claude', modelHint: 'M',
      modelHintReason: HINT_REASON, ...seed,
    },
  });
  return task.id;
}

/** One press of Run Now: a new run request. */
async function runNow(services: Services, target: Fixture, taskId: string): Promise<string> {
  const result = await services.tasks.execute(target.ownerId, taskId, undefined, randomUUID());
  assert.ok(result.sessionId, `Run Now must answer with a Session, got ${JSON.stringify(result)}`);
  return result.sessionId;
}

/**
 * The run ends as the runner's /finalize leaves it. `model` is what its first claim resolved, for a
 * run created with none (a baseline run names no model; the claim gives it the runtime default).
 */
async function end(
  db: PrismaClient,
  sessionId: string,
  status: typeof RunStatus.SUCCEEDED | typeof RunStatus.FAILED,
  data: { error?: string | null; model?: string } = {},
) {
  // A failure is on the turn the run cut off, copied to lastTurnOutcome (removal step R2): what reads it as one since R7.
  await db.session.update({ where: { id: sessionId }, data: {
    turnState: turnStateOfWord(status), finishedAt: new Date(), ...(status === RunStatus.FAILED ? { lastTurnOutcome: 'FAILED' } : {}), ...data,
  } });
}

const decisionOf = (db: PrismaClient, sessionId: string) =>
  db.taskRouteDecision.findFirstOrThrow({ where: { sessionId } });

/** What a decision chose, and what it read of the run before it. */
function routed(row: Awaited<ReturnType<typeof decisionOf>>) {
  const features = row.features as Record<string, unknown>;
  return {
    level: row.level, applied: row.applied, model: row.model, effort: row.effort,
    lastRun: features.lastRun, escalatedFrom: features.escalatedFrom,
  };
}

/** What a run actually is: the three values routing decides. */
const sessionOf = (db: PrismaClient, id: string) => db.session.findUniqueOrThrow({
  where: { id }, select: { provider: true, model: true, effort: true },
});

/** Whether the task's detail marks this run with the ↑ of an escalated tier. */
async function escalatedMark(services: Services, target: Fixture, taskId: string, sessionId: string) {
  const detail = await services.tasks.get(target.ownerId, taskId) as unknown as {
    sessions: Array<{ id: string; route: { escalated: boolean } | null }>;
  };
  return detail.sessions.find((s) => s.id === sessionId)?.route?.escalated;
}

/** The owner sends back the evidence a run submitted, as the evidence-decision door records it. */
async function sendBack(db: PrismaClient, target: Fixture, taskId: string, sessionId: string) {
  const evidence = await db.taskCompletionEvidence.create({
    data: {
      taskId, ownerId: target.ownerId, actorType: CreatorType.AGENT, actorId: target.agentId,
      sourceSessionId: sessionId, criterionRevision: 'a'.repeat(64), criterion: {}, evidence: {},
      evidenceDigest: 'b'.repeat(64), revision: 1n,
    },
  });
  await db.taskEvidenceDecision.create({
    data: {
      ownerId: target.ownerId, taskId, evidenceId: evidence.id,
      criterionRevision: evidence.criterionRevision, evidenceDigest: evidence.evidenceDigest,
      decision: 'SEND_BACK', note: 'the empty input is not handled',
      decidedByType: CreatorType.USER, decidedById: target.ownerId, decidingSessionId: randomUUID(),
    },
  });
}

test('a killed_memory check stays out of model statistics and the next run keeps its tier',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    const { db } = services;
    try {
      const target = await fixture(services, 'memory');
      const taskId = await taskIn(db, target, {
        completionCriterion: 'EXECUTABLE', acceptanceCommand: 'npm test', acceptanceExpectedExitCode: 0,
      });
      const sessionId = await runNow(services, target, taskId);
      const turn = await db.conversationTurn.create({
        data: { sessionId, seq: 2, kind: 'shell', status: 'ANSWERED', content: 'npm test',
          clientTurnId: `system:task-acceptance:v1:${randomUUID()}:0` },
      });
      await db.taskAcceptanceRound.create({
        data: { ownerId: target.ownerId, taskId, sessionId, turnId: turn.id, expectedExitCode: 0,
          exitCode: 137, endReason: 'killed_memory', outputTail: '' },
      });
      await db.session.update({ where: { id: sessionId }, data: { checkUnavailable: true, lastTurnOutcome: 'ANSWERED' } });
      await end(db, sessionId, RunStatus.SUCCEEDED);
      const [run] = await readRunHistory(db as unknown as PrismaService, target.ownerId, taskId);
      assert.equal(run.notCounted, 'check');
      const [stats] = await db.$queryRaw<Array<{ omitted: boolean }>>`
        SELECT ${notCountedSql('s')} AS omitted FROM session s WHERE s.id = ${sessionId}::uuid`;
      assert.equal(stats.omitted, true);
      const next = await runNow(services, target, taskId);
      const row = await decisionOf(db, next);
      assert.equal(row.level, 'M');
      assert.equal(row.model, SONNET);
      assert.equal(await escalatedMark(services, target, taskId, next), false);
    } finally {
      await db.$disconnect();
    }
  });

test('a run that failed its acceptance command is followed by a fresh run one tier up, on that tier\'s model',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const target = await fixture(services, 'acceptance');
      const taskId = await taskIn(services.db, target, {
        completionCriterion: 'EXECUTABLE', acceptanceCommand: 'npm test', acceptanceExpectedExitCode: 0,
      });
      const run1 = await runNow(services, target, taskId);
      assert.deepEqual(await sessionOf(services.db, run1), { provider: 'claude', model: SONNET, effort: 'medium' });
      // The acceptance round disagreed: the Session ends FAILED naming both codes, and the task FAILED.
      await end(services.db, run1, RunStatus.FAILED, { error: executableAcceptanceFailureReason(1, 0) });
      await services.db.task.update({ where: { id: taskId }, data: { status: TaskStatus.FAILED } });

      const run2 = await runNow(services, target, taskId);

      const row = await decisionOf(services.db, run2);
      assert.deepEqual(routed(row), {
        level: 'L', applied: true, model: OPUS, effort: 'high',
        lastRun: { ordinal: 1, level: 'M', model: SONNET, outcome: 'ACCEPTANCE_FAILED' },
        escalatedFrom: 'M',
      });
      assert.deepEqual(row.reasons, ['[escalate] Tier L — raised after run 1 (M) failed its acceptance command', notAgain('Sonnet', 1), ...AT.L]);
      assert.deepEqual(await sessionOf(services.db, run2), { provider: 'claude', model: OPUS, effort: 'high' });
      assert.equal(await escalatedMark(services, target, taskId, run2), true);
      assert.deepEqual(
        await services.db.task.findUniqueOrThrow({ where: { id: taskId }, select: { provider: true, model: true } }),
        { provider: 'claude', model: null },
        'the route is never written back onto the task',
      );
    } finally {
      await services.db.$disconnect();
    }
  });

test('a verifier\'s FAIL and the owner\'s SEND_BACK each count against the run they followed, and only that run',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      const target = await fixture(services, 'judged');
      const taskId = await taskIn(db, target, { modelHint: 'S' });
      const run1 = await runNow(services, target, taskId);
      await end(db, run1, RunStatus.SUCCEEDED);
      // A check of run 1's work concluded FAIL.
      await db.task.create({
        data: {
          ownerId: target.ownerId, projectId: target.projectId, assigneeId: target.agentId, title: 'verify',
          creatorType: CreatorType.USER, creatorId: target.ownerId, completionCriterion: 'EVIDENCE_JUDGMENT',
          verifiesTaskId: taskId, verdict: 'FAIL', status: TaskStatus.DONE,
        },
      });

      const run2 = await runNow(services, target, taskId);

      let row = await decisionOf(db, run2);
      assert.deepEqual(routed(row), {
        level: 'M', applied: true, model: OPUS, effort: 'high',
        lastRun: { ordinal: 1, level: 'S', model: SONNET, outcome: 'VERIFICATION_FAILED' },
        escalatedFrom: 'S',
      });
      assert.deepEqual(row.reasons,
        ['[escalate] Tier M — raised after run 1 (S) was failed by its verifier', notAgain('Sonnet', 1), ...OPUS_FOR_M]);

      // Run 2 finishes and submits its work; the owner sends it back.
      await end(db, run2, RunStatus.SUCCEEDED);
      await sendBack(db, target, taskId, run2);
      // A bulk Run this time: each item is routed on the same history (§8.2).
      const press = randomUUID();
      const answer = await services.tasks.batchExecute(target.ownerId, [taskId], undefined, press);
      const run3 = answer.results.find((r) => r.id === taskId)?.sessionId;
      assert.ok(run3, JSON.stringify(answer));

      row = await decisionOf(db, run3);
      assert.equal(row.requestToken, TASK_RUN_TRIGGER.batch(press, taskId));
      assert.deepEqual(routed(row), {
        level: 'XL', applied: true, model: OPUS, effort: 'max',
        lastRun: { ordinal: 2, level: 'L', model: OPUS, outcome: 'SENT_BACK' },
        escalatedFrom: 'L',
      });
      // Opus is the only model of tier XL, and its L row the only other thing in reach: it runs again, and no line says
      // otherwise.
      assert.deepEqual(row.reasons,
        ['[escalate] Tier XL — raised after run 2 (asked M, ran at L on claude-opus-5-5) was sent back by the owner', ...AT.XL]);
      assert.equal((row.features as Record<string, unknown>).priorFailures, 2,
        'run 1 failed by its verifier and run 2 sent back, each once');
      assert.deepEqual(await sessionOf(db, run3), { provider: 'claude', model: OPUS, effort: 'max' });

      // Run 3 ends with nothing said against it. The FAIL and the SEND_BACK are still on record, and
      // neither is about run 3: the next run is the suggestion again.
      await end(db, run3, RunStatus.SUCCEEDED);
      const run4 = await runNow(services, target, taskId);

      row = await decisionOf(db, run4);
      assert.deepEqual(routed(row), {
        level: 'S', applied: true, model: SONNET, effort: 'low',
        lastRun: { ordinal: 3, level: 'XL', model: OPUS, outcome: 'OK' },
        escalatedFrom: null,
      });
      assert.deepEqual(row.reasons, [`[coordinator] Tier S: suggested by the coordinator — ${HINT_REASON}`, ...AT.S]);
      assert.equal((row.features as Record<string, unknown>).priorFailures, 2);
    } finally {
      await services.db.$disconnect();
    }
  });

test('a usage-limit failure is not counted: it neither raises the tier nor breaks the chain before it',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      const target = await fixture(services, 'quota');
      const taskId = await taskIn(db, target);
      const run1 = await runNow(services, target, taskId);
      await end(db, run1, RunStatus.FAILED, { error: SESSION_LIMIT });

      // Run 1 only hit a usage limit: run 2 is the suggestion, M.
      const run2 = await runNow(services, target, taskId);

      let row = await decisionOf(db, run2);
      assert.deepEqual(routed(row), {
        level: 'M', applied: true, model: SONNET, effort: 'medium', lastRun: null, escalatedFrom: null,
      });
      assert.deepEqual(row.reasons, [
        `[coordinator] Tier M: suggested by the coordinator — ${HINT_REASON}`, 'Run 1 hit a usage limit — not counted', ...AT.M,
      ]);

      // M fails with no error text — the runner's /finalize when the engine died silently. That counts,
      // as it does for autoRunHoldOff: run 3 is L.
      await end(db, run2, RunStatus.FAILED, { error: null });
      const run3 = await runNow(services, target, taskId);
      assert.equal((await decisionOf(db, run3)).level, 'L');

      // L stops at a usage limit: run 4 is still L — not XL, and not back to the suggested M.
      await end(db, run3, RunStatus.FAILED, { error: WEEKLY_LIMIT });
      const run4 = await runNow(services, target, taskId);

      row = await decisionOf(db, run4);
      assert.deepEqual(routed(row), {
        level: 'L', applied: true, model: OPUS, effort: 'high',
        lastRun: { ordinal: 2, level: 'M', model: SONNET, outcome: 'FAILED' },
        escalatedFrom: 'M',
      });
      assert.deepEqual(row.reasons, [
        '[escalate] Tier L — raised after run 2 (M) failed', notAgain('Sonnet', 2), 'Run 3 hit a usage limit — not counted', ...AT.L,
      ]);
      const features = row.features as Record<string, unknown>;
      assert.deepEqual(
        { priorRuns: features.priorRuns, priorFailures: features.priorFailures,
          quotaFailuresSkipped: features.quotaFailuresSkipped },
        { priorRuns: 3, priorFailures: 1, quotaFailuresSkipped: 1 },
      );
      assert.deepEqual(await sessionOf(db, run4), { provider: 'claude', model: OPUS, effort: 'high' });
    } finally {
      await services.db.$disconnect();
    }
  });

test('a model-at-capacity failure is not counted: it neither raises the tier nor breaks the chain before it',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      const target = await fixture(services, 'capacity');
      const taskId = await taskIn(db, target);
      const run1 = await runNow(services, target, taskId);
      await end(db, run1, RunStatus.FAILED, { error: AT_CAPACITY });

      // Run 1 only found the model at capacity: run 2 is the suggestion, M.
      const run2 = await runNow(services, target, taskId);
      let row = await decisionOf(db, run2);
      assert.deepEqual(routed(row), {
        level: 'M', applied: true, model: SONNET, effort: 'medium', lastRun: null, escalatedFrom: null,
      });
      assert.deepEqual(row.reasons, [
        `[coordinator] Tier M: suggested by the coordinator — ${HINT_REASON}`, 'Run 1 found the model at capacity — not counted', ...AT.M,
      ]);

      // A genuine failure still counts: run 3 is L. Run 3 then finds the model at capacity, so run 4
      // stays at L rather than climbing to XL on it.
      await end(db, run2, RunStatus.FAILED, { error: CRASH });
      const run3 = await runNow(services, target, taskId);
      assert.equal((await decisionOf(db, run3)).level, 'L');
      await end(db, run3, RunStatus.FAILED, { error: AT_CAPACITY.toUpperCase() });
      const run4 = await runNow(services, target, taskId);

      row = await decisionOf(db, run4);
      assert.deepEqual(routed(row), {
        level: 'L', applied: true, model: OPUS, effort: 'high',
        lastRun: { ordinal: 2, level: 'M', model: SONNET, outcome: 'FAILED' },
        escalatedFrom: 'M',
      });
      assert.deepEqual(row.reasons, [
        '[escalate] Tier L — raised after run 2 (M) failed', notAgain('Sonnet', 2), 'Run 3 found the model at capacity — not counted',
        ...AT.L,
      ]);
      const features = row.features as Record<string, unknown>;
      assert.deepEqual(
        { priorRuns: features.priorRuns, priorFailures: features.priorFailures,
          quotaFailuresSkipped: features.quotaFailuresSkipped, capacityFailuresSkipped: features.capacityFailuresSkipped },
        { priorRuns: 3, priorFailures: 1, quotaFailuresSkipped: 0, capacityFailuresSkipped: 1 },
      );
    } finally {
      await services.db.$disconnect();
    }
  });

test('the tier is one above the last run\'s or the suggestion, whichever is higher, and stops at XL',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      const target = await fixture(services, 'ceiling');
      const taskId = await taskIn(db, target, { modelHint: 'S' });
      const run1 = await runNow(services, target, taskId);
      await end(db, run1, RunStatus.FAILED, { error: CRASH });
      const run2 = await runNow(services, target, taskId);
      assert.equal((await decisionOf(db, run2)).level, 'M');

      // The coordinator has since suggested XL, above the one-up L.
      await db.task.update({
        where: { id: taskId }, data: { modelHint: 'XL', modelHintReason: 'a redesign, not a fix' },
      });
      await end(db, run2, RunStatus.FAILED, { error: CRASH });
      const run3 = await runNow(services, target, taskId);

      let row = await decisionOf(db, run3);
      assert.deepEqual(routed(row), {
        level: 'XL', applied: true, model: OPUS, effort: 'max',
        lastRun: { ordinal: 2, level: 'L', model: OPUS, outcome: 'FAILED' },
        escalatedFrom: 'L',
      });
      // Run 2 was asked at M and ran on Opus at L, Sonnet having failed run 1. The suggestion is no higher than one up
      // from L, so the line that repeats it is not needed.
      assert.deepEqual(row.reasons, ['[escalate] Tier XL — raised after run 2 (asked M, ran at L on claude-opus-5-5) failed', ...AT.XL]);

      // XL fails too: XL is as high as it goes, so the next run stays there, without the ↑.
      await end(db, run3, RunStatus.FAILED, { error: CRASH });
      const run4 = await runNow(services, target, taskId);

      row = await decisionOf(db, run4);
      assert.deepEqual(routed(row), {
        level: 'XL', applied: true, model: OPUS, effort: 'max',
        lastRun: { ordinal: 3, level: 'XL', model: OPUS, outcome: 'FAILED' },
        escalatedFrom: null,
      });
      assert.deepEqual(row.reasons, ['[escalate] Tier XL — already the highest tier after run 3 (XL) failed', ...AT.XL]);
      assert.deepEqual(await sessionOf(db, run4), { provider: 'claude', model: OPUS, effort: 'max' });
      assert.equal(await escalatedMark(services, target, taskId, run4), false);
    } finally {
      await services.db.$disconnect();
    }
  });

test('a task with no suggestion still escalates; with no tier on record, the model its run used decides',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      const target = await fixture(services, 'unsuggested');
      const unsuggested = { modelHint: null, modelHintReason: null };

      // Run 1 predates routing — it has no decision — and ran on the runtime default, Opus.
      const legacy = await taskIn(db, target, unsuggested);
      const legacyRun = await runNow(services, target, legacy);
      assert.equal((await decisionOf(db, legacyRun)).level, null, 'no suggestion, nothing failed: not routed');
      await db.taskRouteDecision.deleteMany({ where: { sessionId: legacyRun } });
      await end(db, legacyRun, RunStatus.FAILED, { error: CRASH, model: OPUS });

      const afterLegacy = await runNow(services, target, legacy);

      let row = await decisionOf(db, afterLegacy);
      assert.deepEqual(routed(row), {
        level: 'XL', applied: true, model: OPUS, effort: 'max',
        lastRun: { ordinal: 1, level: 'L', model: OPUS, outcome: 'FAILED' },
        escalatedFrom: 'L',
      });
      assert.deepEqual(row.reasons, [
        '[escalate] Tier XL — raised after run 1 (L) failed', `[escalate] Run 1 used Opus 5.5 · ${AGENT_EFFORT}, which counts as tier L`, ...AT.XL,
      ]);
      assert.deepEqual(await sessionOf(db, afterLegacy), { provider: 'claude', model: OPUS, effort: 'max' });

      // Run 1 ran on a Sonnet pin the owner has since taken off: its decision named no tier.
      const unpinned = await taskIn(db, target, { ...unsuggested, model: SONNET });
      const pinnedRun = await runNow(services, target, unpinned);
      assert.deepEqual((await decisionOf(db, pinnedRun)).reasons, [`[not-routed] Task pin: ${SONNET}`]);
      await end(db, pinnedRun, RunStatus.FAILED, { error: CRASH });
      await db.task.update({ where: { id: unpinned }, data: { model: null } });

      const afterPin = await runNow(services, target, unpinned);

      // Sonnet 5.5's row of the model tier table serves S and M: a run with no tier counts at its lowest, S.
      row = await decisionOf(db, afterPin);
      assert.deepEqual(routed(row), {
        level: 'M', applied: true, model: OPUS, effort: 'high',
        lastRun: { ordinal: 1, level: 'S', model: SONNET, outcome: 'FAILED' },
        escalatedFrom: 'S',
      });
      assert.deepEqual(row.reasons, [
        '[escalate] Tier M — raised after run 1 (S) failed', `[escalate] Run 1 used Sonnet 5.5 · ${AGENT_EFFORT}, which counts as tier S`,
        notAgain('Sonnet', 1), ...OPUS_FOR_M,
      ]);
      assert.deepEqual(await sessionOf(db, afterPin), { provider: 'claude', model: OPUS, effort: 'high' });
    } finally {
      await services.db.$disconnect();
    }
  });

test('the last tier is the one its decision named, not the model the run happened to use',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      const target = await fixture(services, 'named');
      const taskId = await taskIn(db, target);
      // Run 1 was decided at M and created on Sonnet, but its run reports Opus — tier L by its row
      // (as a shadow run from before 2026-11-20, which ran the runtime default, does).
      const run1 = await runNow(services, target, taskId);
      assert.deepEqual(await sessionOf(db, run1), { provider: 'claude', model: SONNET, effort: 'medium' });
      await end(db, run1, RunStatus.FAILED, { error: CRASH, model: OPUS });

      const run2 = await runNow(services, target, taskId);

      const row = await decisionOf(db, run2);
      assert.deepEqual(routed(row), {
        level: 'L', applied: true, model: SONNET, effort: 'medium',
        lastRun: { ordinal: 1, level: 'M', model: OPUS, outcome: 'FAILED' },
        escalatedFrom: 'M',
      });
      // The model the run used is the one set aside, whatever its decision named.
      assert.deepEqual(row.reasons, ['[escalate] Tier L — raised after run 1 (M) failed', notAgain('Opus', 1), ...SONNET_FOR_L],
        'one above M, not above Opus\'s L');
      assert.deepEqual(await sessionOf(db, run2), { provider: 'claude', model: SONNET, effort: 'medium' });
    } finally {
      await services.db.$disconnect();
    }
  });

test('an automatic re-run is a fresh run too: the sweep starts it one tier up',
  { skip, timeout: 300_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    // The instant the sweep's failure backoff is measured against.
    const clock = { now: new Date() };
    (services.tasks as unknown as { now: () => Date }).now = () => clock.now;
    const sweep = () =>
      (services.tasks as unknown as { reconcileReadyTasks(): Promise<void> }).reconcileReadyTasks();
    const epochOf = async (taskId: string) => {
      const [row] = await services.db.$queryRaw<Array<{ epoch: bigint }>>`
        SELECT "epoch" FROM "task_dispatch_epoch" WHERE "task_id" = ${taskId}::uuid`;
      return row.epoch;
    };
    const workRuns = (taskId: string) => services.db.session.findMany({
      where: { taskId, startsTaskWork: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, createdAt: true },
    });
    try {
      const { db } = services;
      const target = await fixture(services, 'rerun', { started: true });
      // READY on a finished prerequisite, so the sweep starts it with nobody pressing anything.
      const prerequisite = await taskIn(db, target, { status: TaskStatus.DONE, autoRunWhenReady: false });
      const taskId = await taskIn(db, target, { autoRunWhenReady: true });
      await db.taskDependency.create({ data: { taskId, dependsOnTaskId: prerequisite } });

      await sweep();
      const [run1] = await workRuns(taskId);
      assert.ok(run1, 'the sweep did not start the task');
      const moment = await epochOf(taskId);
      const first = await decisionOf(db, run1.id);
      assert.equal(first.requestToken, TASK_RUN_TRIGGER.dependency(taskId, moment));
      assert.deepEqual({ level: first.level, applied: first.applied }, { level: 'M', applied: true });
      await end(db, run1.id, RunStatus.FAILED, { error: CRASH });

      // Past the first failure's backoff the sweep re-arms the task and starts it again, at a new moment.
      clock.now = new Date(run1.createdAt.getTime() + AUTO_RUN_RETRY_BACKOFF_MS[0] + 1_000);
      await sweep();
      const runs = await workRuns(taskId);
      assert.equal(runs.length, 2, 'the sweep did not re-run the task');
      const run2 = runs[1].id;

      const row = await decisionOf(db, run2);
      assert.equal(row.requestToken, TASK_RUN_TRIGGER.dependency(taskId, moment + 1n));
      assert.deepEqual(routed(row), {
        level: 'L', applied: true, model: OPUS, effort: 'high',
        lastRun: { ordinal: 1, level: 'M', model: SONNET, outcome: 'FAILED' },
        escalatedFrom: 'M',
      });
      assert.deepEqual(row.reasons, ['[escalate] Tier L — raised after run 1 (M) failed', notAgain('Sonnet', 1), ...AT.L]);
      assert.deepEqual(await sessionOf(db, run2), { provider: 'claude', model: OPUS, effort: 'high' });
    } finally {
      await services.db.$disconnect();
    }
  });

// ── The tier a run ran at, and the one-tier floor (owner, 2026-12-03; design §3.3, §3.6) ──

const HAIKU = 'claude-haiku-5-5';
/** The fixture's runner reports only these Claude models from now on. */
const reportOnly = (db: PrismaClient, target: Fixture, models: string[]) => db.runner.update({
  where: { id: target.runnerId },
  data: {
    modelCatalog: { claude: models.map((value) => ({ value, label: value, priority: 0, permissionModes: ['default', 'auto'] })) },
    runtimeDefaultModels: { claude: models[0] },
  },
});
const history = (services: Services, target: Fixture, taskId: string) =>
  readRunHistory(services.db as unknown as PrismaService, target.ownerId, taskId);

test('the tier a run ran at is stored with its decision, read back by the run history, and what a failure escalates from',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      const target = await fixture(services, 'ran-at');
      // Nothing in tier M on this runner: Opus alone, whose rows are L and XL.
      await reportOnly(db, target, [OPUS]);
      const taskId = await taskIn(db, target);
      const run1 = await runNow(services, target, taskId);

      const first = await decisionOf(db, run1);
      assert.deepEqual({ level: first.level, pickLevel: first.pickLevel, model: first.model, effort: first.effort },
        { level: 'M', pickLevel: 'L', model: OPUS, effort: 'high' });
      assert.ok(first.reasons.includes('Nothing in tier M can run: the nearest tier above that can is L'), first.reasons.join(' | '));
      assert.deepEqual(await sessionOf(db, run1), { provider: 'claude', model: OPUS, effort: 'high' });
      await end(db, run1, RunStatus.FAILED, { error: CRASH });
      assert.deepEqual(
        (await history(services, target, taskId)).map((run) => [run.ordinal, run.level, run.ranLevel, run.model, run.outcome]),
        [[1, 'M', 'L', OPUS, 'FAILED']],
      );

      // Asked M, ran at L, failed: the next run asks XL, not the same Opus at L again.
      const run2 = await runNow(services, target, taskId);
      const second = await decisionOf(db, run2);
      assert.deepEqual({ ...routed(second), pickLevel: second.pickLevel }, {
        level: 'XL', applied: true, model: OPUS, effort: 'max', pickLevel: 'XL',
        lastRun: { ordinal: 1, level: 'L', model: OPUS, outcome: 'FAILED' },
        escalatedFrom: 'L',
      });
      assert.equal(second.reasons[0], '[escalate] Tier XL — raised after run 1 (asked M, ran at L on claude-opus-5-5) failed');
      assert.deepEqual(await sessionOf(db, run2), { provider: 'claude', model: OPUS, effort: 'max' });
      assert.equal(await escalatedMark(services, target, taskId, run2), true);
      assert.deepEqual(
        (await history(services, target, taskId)).map((run) => [run.ordinal, run.level, run.ranLevel]),
        [[2, 'XL', 'XL'], [1, 'M', 'L']],
        'newest first, each with the tier it asked and the tier it ran at',
      );

      // A decision recorded before the column holds no pick tier: the tier it asked counts, as it did.
      const older = await taskIn(db, target);
      const old1 = await runNow(services, target, older);
      await db.taskRouteDecision.updateMany({ where: { sessionId: old1 }, data: { pickLevel: null } });
      await end(db, old1, RunStatus.FAILED, { error: CRASH });
      assert.deepEqual((await history(services, target, older)).map((run) => [run.level, run.ranLevel]), [['M', null]]);
      const old2 = await decisionOf(db, await runNow(services, target, older));
      assert.deepEqual({ level: old2.level, pickLevel: old2.pickLevel }, { level: 'L', pickLevel: 'L' });
      assert.equal(old2.reasons[0], '[escalate] Tier L — raised after run 1 (M) failed');

      // In its own tier a run's pick tier is the tier it asked.
      await reportOnly(db, target, [OPUS, SONNET]);
      const exact = await decisionOf(db, await runNow(services, target, await taskIn(db, target)));
      assert.deepEqual({ level: exact.level, pickLevel: exact.pickLevel, model: exact.model }, { level: 'M', pickLevel: 'M', model: SONNET });
    } finally {
      await services.db.$disconnect();
    }
  });

test('an L task with only a tier S model usable is held with its reason; with a tier M model it runs one tier below',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    try {
      const { db } = services;
      const target = await fixture(services, 'floor', { started: true });
      await reportOnly(db, target, [HAIKU]);
      const taskId = await taskIn(db, target, { modelHint: 'L', autoRunWhenReady: true });
      const reason = 'Waiting for a model in tier L or M: the nearest that can run now is tier S (claude-haiku-5-5 on claude), more than one tier below.';

      // A person's start is refused with the reason; nothing is started on Haiku.
      await assert.rejects(services.tasks.execute(target.ownerId, taskId, undefined, randomUUID()), (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        const body = error.getResponse() as { code: string; message: string; hold: { kind: string; until: string | null; accounts: unknown[] } };
        assert.deepEqual([body.code, body.message], ['MODEL_TIER_UNAVAILABLE', reason]);
        assert.deepEqual(body.hold, { kind: 'MODEL_TIER_UNAVAILABLE', reason, until: null, accounts: [] });
        return true;
      });
      // An automatic start stands down, released: the same moment is routed again at the next dispatch.
      const [{ epoch }] = await db.$queryRaw<Array<{ epoch: bigint }>>`
        SELECT COALESCE((SELECT epoch FROM task_dispatch_epoch WHERE task_id = ${taskId}::uuid), 0)::bigint AS epoch`;
      const token = TASK_RUN_TRIGGER.dependency(taskId, epoch);
      assert.deepEqual(await services.tasks.execute(target.ownerId, taskId, { observedEpoch: epoch }, token),
        { ok: false, skipped: 'model-tier-unavailable' }, 'a tier wait has its own skip word, not an account hold\'s');
      assert.equal(await db.session.count({ where: { taskId } }), 0, 'no run was started two tiers down');
      assert.equal(await db.taskRouteDecision.count({ where: { taskId } }), 0);
      // The task read says why it waits, with no account's health involved.
      const detail = await services.tasks.get(target.ownerId, taskId) as unknown as { accountHold: unknown };
      assert.deepEqual(detail.accountHold, { kind: 'MODEL_TIER_UNAVAILABLE', reason, until: null, accounts: [] });

      // A tier M model comes within reach: the same automatic moment starts the run on it, one tier below.
      await reportOnly(db, target, [HAIKU, SONNET]);
      const answer = await services.tasks.execute(target.ownerId, taskId, { observedEpoch: epoch }, token);
      assert.equal(answer.ok, true, JSON.stringify(answer));
      const row = await decisionOf(db, answer.sessionId!);
      assert.deepEqual({ level: row.level, pickLevel: row.pickLevel, model: row.model, effort: row.effort },
        { level: 'L', pickLevel: 'M', model: SONNET, effort: 'medium' });
      assert.ok(row.reasons.includes('Nothing in tier L or above, and no untiered model, can run: the nearest tier below is M'),
        row.reasons.join(' | '));
      assert.deepEqual(await sessionOf(db, answer.sessionId!), { provider: 'claude', model: SONNET, effort: 'medium' });
      assert.equal((await services.tasks.get(target.ownerId, taskId) as unknown as { accountHold: unknown }).accountHold, null);

      // A task pinned to the tier S model is not routed: it starts on it, whatever tier it suggests.
      await reportOnly(db, target, [HAIKU]);
      const pinned = await taskIn(db, target, { modelHint: 'XL', model: HAIKU });
      const pinnedRun = await runNow(services, target, pinned);
      assert.deepEqual(await sessionOf(db, pinnedRun), { provider: 'claude', model: HAIKU, effort: AGENT_EFFORT });
      const pin = await decisionOf(db, pinnedRun);
      assert.deepEqual({ level: pin.level, pickLevel: pin.pickLevel, applied: pin.applied }, { level: null, pickLevel: null, applied: false });
    } finally {
      await services.db.$disconnect();
    }
  });

test('list and project rows show a tier wait with no account blocked, planning only the rows that could wait',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL!);
    const services = connect();
    const queries: string[] = [];
    const counted = new PrismaClient({ adapter: pgAdapterFor(URL!), log: [{ emit: 'event', level: 'query' }] });
    counted.$on('query', (event) => queries.push(event.query));
    try {
      const { db } = services;
      const target = await fixture(services, 'rows', { started: true });
      const auto = (seed: Partial<Prisma.TaskUncheckedCreateInput>) =>
        taskIn(db, target, { autoRunWhenReady: true, provider: null, ...seed });
      // Ran at M on Sonnet and failed: its next run asks L.
      const escalates = await auto({ modelHint: 'M' });
      const failed = await runNow(services, target, escalates);
      await end(db, failed, RunStatus.FAILED, { error: CRASH });
      // Asks L and is running: it is not waiting.
      const running = await auto({ modelHint: 'L' });
      await runNow(services, target, running);
      await reportOnly(db, target, [HAIKU]);
      const asksL = await auto({ modelHint: 'L' });
      const asksLToo = await auto({ modelHint: 'L' });
      // No suggestion, but a verification-class criterion: the rule asks L.
      const ruledL = await auto({ modelHint: null, completionCriterion: 'VERIFICATION' });
      const asksM = await auto({ modelHint: 'M' });
      const pinned = await auto({ modelHint: 'L', model: HAIKU });
      const manual = await auto({ modelHint: 'L', autoRunWhenReady: false });
      const all = [escalates, running, asksL, asksLToo, ruledL, asksM, pinned, manual];
      const waits = [escalates, asksL, asksLToo, ruledL].sort();
      assert.equal(await db.accountHealth.count({ where: { ownerId: target.ownerId } }), 0, 'no account is blocked');

      const planned: string[] = [];
      const read = services.tasks as unknown as { accountHold: (...args: unknown[]) => Promise<unknown> };
      const plan = read.accountHold.bind(services.tasks);
      read.accountHold = (...args) => { planned.push((args[1] as { id: string }).id); return plan(...args); };

      const page = await services.tasks.listPage(target.ownerId, { projectId: target.projectId, limit: '50' }) as unknown as
        { items: Array<{ id: string; accountHold: { kind: string; reason: string } | null }> };
      const rows = page.items.filter((item) => item.accountHold);
      assert.deepEqual(rows.map((item) => item.id).sort(), waits);
      for (const item of rows) {
        assert.equal(item.accountHold!.kind, 'MODEL_TIER_UNAVAILABLE');
        assert.match(item.accountHold!.reason, /^Waiting for a model in tier L or M: /);
      }
      // The escalated task has a history of its own; the three fresh tasks asking L of one Agent share one plan.
      assert.equal(planned.length, 2, 'one plan for the fresh L rows, one for the row with a run');
      assert.ok(planned.includes(escalates));

      // The project's rows read the same holds, and its Needs you row names a model tier.
      assert.deepEqual([...(await services.tasks.accountHoldsFor(target.ownerId, all)).keys()].sort(), waits);
      const row = projectAccountWait(await services.tasks.accountHolds(target.ownerId, target.projectId));
      assert.deepEqual([row?.kind, row?.title], ['MODEL_TIER_UNAVAILABLE', '4 tasks wait for a model tier']);

      // The cost where nothing could wait: four reads, whatever the page holds, and no route planned.
      const quiet = new TasksService(counted as unknown as PrismaService, {} as unknown as SessionsService,
        {} as unknown as RealtimeService);
      const more = await Promise.all(Array.from({ length: 20 }, () => auto({ modelHint: 'M' })));
      queries.length = 0;
      assert.equal((await quiet.accountHoldsFor(target.ownerId, [asksM, pinned, ...more])).size, 0);
      assert.equal(queries.length, 4, queries.join('\n'));
      // Smart model selection off: nothing is routed, so no tier waits, for two reads.
      await db.user.update({ where: { id: target.ownerId }, data: { preferences: { modelRouting: false } } });
      queries.length = 0;
      assert.equal((await quiet.accountHoldsFor(target.ownerId, all)).size, 0);
      assert.equal(queries.length, 2, queries.join('\n'));
    } finally {
      await counted.$disconnect();
      await services.db.$disconnect();
    }
  });
