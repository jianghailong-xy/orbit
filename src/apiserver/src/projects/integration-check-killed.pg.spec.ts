import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import {
  IntegrationJobCommand,
  IntegrationJobResultRequest,
  RunEventType,
  RunStatus as SharedRunStatus,
} from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { IntegrationJobRelay } from '../runner-api/integration-job-relay';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import { receiveOpenItem } from '../test-support/open-item-delivery';
import { seedPromotionRequest } from '../test-support/promotion-request';
import '../test-support/dequeue-under-lease';
import { CompletionInputRouter } from './completion-input-router.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { CoordinatorDeliveryService } from './coordinator-delivery.service';
import { CoordinatorJudgmentService } from './coordinator-judgment.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { CoordinatorWakeService } from './coordinator-wake.service';
import { CriterionReadyProducer } from './criterion-ready.producer';
import { CriterionUnlandedProducer } from './criterion-unlanded.producer';
import {
  INTEGRATION_JOB_CLAIM,
  landingFailureClass,
  settleDeliveredIdentityAfterFinish,
} from './project-integration-job';
import { configureProjectIntegration } from './project-integration-line';
import { openItemMessage } from './project-open-item';
import { ProjectOpenItemService } from './project-open-item.service';
import { ProjectPromotionService } from './project-promotion.service';
import { readTaskIntegrationViews } from './project-task-integration';
import { ProjectTasksSettledProducer } from './project-tasks-settled.producer';
import { TaskExceptionInputProducer } from './task-exception-input.producer';
import { WakeDispositionService } from './wake-disposition.service';

/**
 * Killed landing/baseline checks (`ERROR / CHECK_KILLED`):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/integration-check-killed.pg.spec.ts
 *
 * Proves that a check killed by SIGKILL / exit 137 / OOM:
 *  1. Opens no INTEGRATION_CHECK_FAILED / ICB baseline item and holds no landing line.
 *  2. Retries automatically a bounded number of times with backoff (`not_before_at`).
 *  3. After the retry limit is exhausted, falls back to an INTEGRATION_ERROR item telling the owner
 *     the check was killed (likely out of memory), not that the baseline is red.
 *  4. Keeps older runners (sending CHECK_FAILED + baselineRed without CHECK_KILLED) and other
 *     machine errors (e.g. FETCH_FAILED) working as before.
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

let safety: Promise<void> | undefined;
function verifyDisposableDatabase(): Promise<void> {
  if (safety) return safety;
  safety = (async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const client = new Client({ connectionString: URL, connectionTimeoutMillis: 2_000 });
    await client.connect();
    try {
      await verifyCoordinatorPgIdentity(client);
    } finally {
      await client.end();
    }
  })();
  return safety;
}

interface Stack {
  db: PrismaClient;
  sessions: SessionsService;
  tasks: TasksService;
  api: RunnerApiController;
  jobs: IntegrationJobRelay;
  openItems: ProjectOpenItemService;
}

async function connect(): Promise<Stack> {
  await verifyDisposableDatabase();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const convergence = new CoordinatorConvergenceService(prisma);
  const router = new CompletionInputRouter(
    new CoordinatorWakeService(prisma),
    new ProjectTasksSettledProducer(
      prisma,
      new CoordinatorJudgmentService(prisma, new CoordinatorWakeService(prisma), sessions),
      convergence,
      new CoordinatorDeliveryService(prisma, new CoordinatorWakeService(prisma), sessions),
    ),
    new TaskExceptionInputProducer(prisma, convergence),
    new CriterionReadyProducer(prisma, convergence),
    new WakeDispositionService(
      prisma,
      new CoordinatorJudgmentService(prisma, new CoordinatorWakeService(prisma), sessions),
      new CoordinatorDeliveryService(prisma, new CoordinatorWakeService(prisma), sessions),
    ),
    new CriterionUnlandedProducer(prisma, convergence),
  );
  const openItems = new ProjectOpenItemService(prisma, sessions);
  const tasks = new TasksService(prisma, sessions, realtime, undefined, router, undefined, openItems);
  const jobs = new IntegrationJobRelay(prisma, openItems);
  const push = new Proxy({}, { get: () => async () => undefined }) as never;
  const api = new RunnerApiController(
    prisma,
    queue,
    realtime,
    push,
    {} as never,
    { expand: async (_ownerId: string, content?: string) => content } as never,
    { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
    undefined,
    undefined,
    tasks,
    undefined,
    undefined,
    openItems,
    jobs,
    undefined,
    new ProjectPromotionService(prisma),
  );
  return { db, sessions, tasks, api, jobs, openItems };
}

interface World {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  projectId: string;
  coordinatorSessionId: string;
}

async function world(stack: Stack, label: string): Promise<World> {
  const db = stack.db;
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@check-killed.invalid`, name: label, passwordHash: 'x' },
  });
  await db.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `${label}-runner`,
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: [INTEGRATION_JOB_CLAIM],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  await db.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId,
      name: `${label}-workspace`,
      enabled: true,
      repoUrl: `https://git.invalid/orbit/${label}.git`,
      workDir: `/srv/${label}`,
    },
  });
  await reconcileMachineFromWorkspace(db, workspaceId);
  await db.session.create({
    data: {
      id: coordinatorSessionId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runnerId,
      title: `coordinator: ${label}`,
      prompt: `coordinator: ${label}`,
      provider: 'claude',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
      titleManagedByProject: true,
      numTurns: 1,
      startedAt: new Date(),
      runtimeSessionId: `runtime-${coordinatorSessionId}`,
    },
  });
  await db.conversationTurn.create({
    data: {
      sessionId: coordinatorSessionId,
      seq: 1,
      clientTurnId: SessionsService.initialTurnClientId(coordinatorSessionId),
      kind: 'message',
      content: `coordinator: ${label}`,
      status: 'ANSWERED',
    },
  });
  await db.project.create({
    data: {
      id: projectId,
      ownerId,
      title: `${label} project`,
      goal: 'every finished task reaches the line',
      coordinatorWorkspaceId: workspaceId,
      coordinatorSessionId,
    },
  });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  await db.$transaction((tx) => configureProjectIntegration(tx, {
    ownerId,
    projectId,
    settings: { line: 'PROJECT_BRANCH' },
  }));
  return { ownerId, runnerId, workspaceId, projectId, coordinatorSessionId };
}

function dequeue(stack: Stack, sessionId: string, runnerId: string) {
  return (stack.api as unknown as {
    dequeueTurn: (
      sessionId: string,
      runnerId: string,
      leaseGeneration: string | null,
    ) => Promise<{ turnId: string; kind: string; content?: string; taskAcceptance?: boolean } | null>;
  }).dequeueTurn(sessionId, runnerId, null);
}

async function doneTask(stack: Stack, w: World, label: string) {
  const title = `${label} ${randomUUID().slice(0, 8)}`;
  const branch = `orbit/${label}-${randomUUID().slice(0, 6)}`;
  const declared = await stack.tasks.create(w.ownerId, {
    title,
    assigneeId: w.workspaceId,
    projectId: w.projectId,
    acceptanceCommand: 'exit 0',
    acceptanceExpectedExitCode: 0,
  });
  const sessionId = randomUUID();
  const turnId = randomUUID();
  await stack.db.session.create({
    data: {
      id: sessionId,
      ownerId: w.ownerId,
      creatorId: w.ownerId,
      taskId: declared.id,
      workspaceId: w.workspaceId,
      assignedRunnerId: w.runnerId,
      title,
      prompt: title,
      provider: 'claude',
      turnState: 'IN_FLIGHT',
      dispatchOrigin: SessionDispatchOrigin.USER,
      startsTaskWork: true,
      startedAt: new Date(),
      branch,
      isolationStatus: 'worktree',
      baseSha: 'b'.repeat(40),
    },
  });
  await stack.db.conversationTurn.create({
    data: {
      id: turnId,
      sessionId,
      seq: 1,
      clientTurnId: `message:${turnId}`,
      kind: 'message',
      content: 'execute the task',
      status: 'IN_FLIGHT',
      deliveredAt: new Date(),
    },
  });
  await stack.api.events({ id: w.runnerId }, sessionId, {
    events: [{
      seq: 1,
      type: RunEventType.ASSISTANT,
      ts: new Date().toISOString(),
      turnId,
      payload: { text: 'the work is on the branch' },
    }],
  });
  await stack.api.turnComplete({ id: w.runnerId }, sessionId, {
    turnId,
    status: SharedRunStatus.SUCCEEDED,
  });
  const acceptance = await dequeue(stack, sessionId, w.runnerId);
  assert.equal(acceptance?.taskAcceptance, true);
  await stack.sessions.end(w.ownerId, sessionId);
  await stack.api.turnComplete({ id: w.runnerId }, sessionId, {
    turnId: acceptance!.turnId,
    status: SharedRunStatus.SUCCEEDED,
    subtype: 'shell',
    shellExitCode: 0,
    shellOutput: '',
  });
  const status = (await stack.db.task.findUniqueOrThrow({ where: { id: declared.id }, select: { status: true } })).status;
  assert.equal(status, TaskStatus.DONE);
  await stack.db.$transaction(async (tx) => {
    const finished = await tx.session.update({
      where: { id: sessionId },
      data: { turnState: null, finishedAt: new Date(), worktreeBranch: branch, worktreeDirty: false },
      select: { id: true, ownerId: true, taskId: true, startsTaskWork: true },
    });
    await settleDeliveredIdentityAfterFinish(tx, finished);
  });
  return { taskId: declared.id, title, sessionId, branch };
}

function claim(stack: Stack, w: World, lease: string): Promise<IntegrationJobCommand[]> {
  return stack.jobs.dispatch({
    runnerId: w.runnerId,
    leaseOwner: lease,
    draining: false,
    capabilities: [INTEGRATION_JOB_CLAIM],
  });
}

type ResultBody = Omit<IntegrationJobResultRequest, 'claimGeneration' | 'leaseOwner'>;

async function report(stack: Stack, w: World, job: IntegrationJobCommand, result: ResultBody) {
  if (job.kind === 'LAND_TASK') await seedPromotionRequest(stack.db, w.projectId);
  return stack.api.integrationJobResult({ id: w.runnerId }, job.jobId, {
    claimGeneration: job.claimGeneration,
    leaseOwner: job.leaseOwner,
    ...result,
  });
}

function landings(db: PrismaClient, taskId: string) {
  return db.projectIntegrationJob.findMany({
    where: { taskId, kind: 'LAND_TASK' },
    orderBy: [{ generation: 'asc' }, { id: 'asc' }],
  });
}

const KILLED_BASELINE: ResultBody = {
  state: 'ERROR',
  phase: 'CHECK',
  baselineRed: false,
  sourceSha: 'a'.repeat(40),
  targetShaBefore: 'c'.repeat(40),
  upstreamSha: 'f'.repeat(40),
  mainSyncSha: 'b'.repeat(40),
  testedSha: 'd'.repeat(40),
  testedTreeSha: 'e'.repeat(40),
  errorCode: 'CHECK_KILLED',
  errorDetail: {
    check: 'LANDING_CHECK',
    scope: 'BASELINE',
    command: 'npm test',
    signal: 'SIGKILL',
    exitCode: 137,
    oom: true,
    reason: 'cgroup OOM kill',
    detail: 'LANDING_CHECK (baseline) was killed (cgroup OOM kill) — out of memory',
  },
  checks: [
    {
      name: 'LANDING_CHECK',
      scope: 'COMBINED',
      command: 'npm test',
      expectedExitCode: 0,
      exitCode: 1,
      timedOut: false,
      durationMs: 120_000,
      outputTail: 'tsc exited 1',
    },
    {
      name: 'LANDING_CHECK',
      scope: 'BASELINE',
      treeSha: '9'.repeat(40),
      command: 'npm test',
      expectedExitCode: 0,
      exitCode: 137,
      timedOut: false,
      killed: true,
      durationMs: 90_000,
      outputTail: 'Killed',
    } as IntegrationJobResultRequest['checks'] extends Array<infer T> ? T : never,
  ],
};

const LANDED: ResultBody = {
  state: 'LANDED',
  phase: 'VERIFY',
  sourceSha: 'a'.repeat(40),
  targetShaBefore: 'c'.repeat(40),
  upstreamSha: 'f'.repeat(40),
  testedSha: 'd'.repeat(40),
  testedTreeSha: 'e'.repeat(40),
  landedSha: 'd'.repeat(40),
  landedTreeSha: 'e'.repeat(40),
  aheadOfUpstream: 1,
  checks: [{
    name: 'LANDING_CHECK',
    command: 'npm test',
    expectedExitCode: 0,
    exitCode: 0,
    timedOut: false,
    durationMs: 1_000,
    outputTail: 'ok',
  }],
};

const LEGACY_BASELINE_RED: ResultBody = {
  state: 'CHECK_FAILED',
  phase: 'CHECK',
  baselineRed: true,
  sourceSha: 'a'.repeat(40),
  targetShaBefore: 'c'.repeat(40),
  upstreamSha: 'f'.repeat(40),
  mainSyncSha: 'b'.repeat(40),
  testedSha: 'd'.repeat(40),
  testedTreeSha: 'e'.repeat(40),
  checks: [
    {
      name: 'LANDING_CHECK',
      scope: 'COMBINED',
      command: 'npm test',
      expectedExitCode: 0,
      exitCode: 1,
      timedOut: false,
      durationMs: 10_000,
      outputTail: 'FAIL',
    },
    {
      name: 'LANDING_CHECK',
      scope: 'BASELINE',
      treeSha: '9'.repeat(40),
      command: 'npm test',
      expectedExitCode: 0,
      exitCode: 1,
      timedOut: false,
      durationMs: 10_000,
      outputTail: 'FAIL',
    },
  ],
};

test('killed baseline check opens no baseline item, holds no line, retries with backoff, then opens a killed error item',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'killed-baseline');
      const first = await doneTask(stack, w, 'first');

      // Generation 1: baseline check is killed (exit 137 / SIGKILL / OOM).
      const [gen1Cmd] = await claim(stack, w, 'gen1');
      assert.ok(gen1Cmd);
      const res1 = await report(stack, w, gen1Cmd, KILLED_BASELINE);
      assert.equal(res1.accepted, true);
      assert.equal(res1.openItemId, null, 'first killed check must not open an item');

      // No baseline item, no error item, baselineRed = false.
      const itemsAfter1 = await stack.db.projectOpenItem.findMany({ where: { projectId: w.projectId } });
      assert.equal(itemsAfter1.length, 0, 'no baseline or error item while automatic retries remain');
      const jobsAfter1 = await landings(stack.db, first.taskId);
      assert.equal(jobsAfter1.length, 2, 'queues automatic retry generation 2');
      assert.equal(jobsAfter1[0]!.state, 'ERROR');
      assert.equal(jobsAfter1[0]!.errorCode, 'CHECK_KILLED');
      assert.equal(jobsAfter1[0]!.baselineRed, false);
      assert.equal(jobsAfter1[1]!.state, 'QUEUED');

      // Generation 2 has a future backoff (`not_before_at`) and is not claimed early.
      const [backoffRow2] = await stack.db.$queryRaw<Array<{ not_before_at: Date | null }>>`
        SELECT "not_before_at" FROM "project_integration_job" WHERE "id" = ${jobsAfter1[1]!.id}::uuid`;
      assert.ok(backoffRow2?.not_before_at instanceof Date, 'retry generation records a not_before_at backoff');
      assert.ok(backoffRow2!.not_before_at.getTime() > Date.now() + 5_000, 'backoff is in the future');
      assert.equal((await claim(stack, w, 'during-backoff')).length, 0, 'backed-off retry is not claimed early');

      // Holds NO landing line: another task on the same line claims and lands immediately!
      const second = await doneTask(stack, w, 'second');
      const [secondCmd] = await claim(stack, w, 'other-task-not-held');
      assert.ok(secondCmd, 'other tasks on the same landing line must not be held');
      assert.equal(secondCmd.jobId, (await landings(stack.db, second.taskId))[0]!.id);
      assert.equal((await report(stack, w, secondCmd, LANDED)).accepted, true);

      // Exhaust the remaining automatic retries (generations 2 and 3 auto-retry -> gen 3 and gen 4).
      let prevBackoffMs = backoffRow2!.not_before_at.getTime() - jobsAfter1[1]!.createdAt.getTime();
      for (const expectedGen of [2, 3]) {
        const all = await landings(stack.db, first.taskId);
        const queued = all.find((j) => j.generation === expectedGen)!;
        assert.equal(queued.state, 'QUEUED');
        await stack.db.$executeRaw`
          UPDATE "project_integration_job"
             SET "not_before_at" = now() - interval '1 second'
           WHERE "id" = ${queued.id}::uuid`;
        const [claimed] = await claim(stack, w, `gen${expectedGen}`);
        assert.equal(claimed?.jobId, queued.id, `generation ${expectedGen} claimed after backoff elapsed`);
        const reported = await report(stack, w, claimed!, KILLED_BASELINE);
        assert.equal(reported.openItemId, null, `generation ${expectedGen} still retries automatically`);
        assert.equal(await stack.db.projectOpenItem.count({ where: { projectId: w.projectId } }), 0);
        const after = await landings(stack.db, first.taskId);
        assert.equal(after.length, expectedGen + 2 - 1, `generation ${expectedGen + 1} queued`);
        const nextJob = after[after.length - 1]!;
        const [nextBackoff] = await stack.db.$queryRaw<Array<{ not_before_at: Date | null }>>`
          SELECT "not_before_at" FROM "project_integration_job" WHERE "id" = ${nextJob.id}::uuid`;
        assert.ok(nextBackoff?.not_before_at instanceof Date);
        const backoffMs = nextBackoff!.not_before_at.getTime() - nextJob.createdAt.getTime();
        assert.ok(backoffMs > prevBackoffMs, `backoff increases (${backoffMs}ms > ${prevBackoffMs}ms)`);
        prevBackoffMs = backoffMs;
      }

      // Generation 4: retry limit exhausted -> falls back to INTEGRATION_ERROR item telling the owner it was killed.
      const gen4Job = (await landings(stack.db, first.taskId)).find((j) => j.generation === 4)!;
      assert.equal(gen4Job.state, 'QUEUED');
      await stack.db.$executeRaw`
        UPDATE "project_integration_job"
           SET "not_before_at" = now() - interval '1 second'
         WHERE "id" = ${gen4Job.id}::uuid`;
      const [gen4Cmd] = await claim(stack, w, 'gen4');
      assert.equal(gen4Cmd?.jobId, gen4Job.id);
      const res4 = await report(stack, w, gen4Cmd!, KILLED_BASELINE);
      assert.ok(res4.openItemId, 'after retry limit, an error item is opened');

      // Still no generation 5 queued, no ICB baseline item, no line hold.
      assert.equal((await landings(stack.db, first.taskId)).length, 4, 'bounded retries stop at generation 4');
      assert.equal(
        await stack.db.projectOpenItem.count({ where: { projectId: w.projectId, kind: 'INTEGRATION_CHECK_FAILED' } }),
        0,
        'no INTEGRATION_CHECK_FAILED baseline item is ever opened',
      );
      const [item] = await stack.db.projectOpenItem.findMany({
        where: { projectId: w.projectId, state: 'OPEN' },
      });
      assert.ok(item);
      assert.equal(item.kind, 'INTEGRATION_ERROR');
      assert.equal(item.dedupeKey, `IE:${gen4Job.id}`);
      assert.match(item.title, /killed/i, 'item title tells the owner the check was killed');
      assert.doesNotMatch(item.title, /baseline/i);

      const payload = item.payload as { errorCode?: string; failureClass?: string };
      assert.equal(payload.errorCode, 'CHECK_KILLED');
      assert.equal(payload.failureClass, 'ERROR');
      assert.equal(landingFailureClass(await stack.db.projectIntegrationJob.findUniqueOrThrow({ where: { id: gen4Job.id } })), 'ERROR');

      const deliveredText = openItemMessage({
        id: item.id,
        kind: item.kind,
        title: item.title,
        projectId: w.projectId,
        taskId: item.taskId,
        payload: item.payload,
      });
      assert.match(deliveredText, /killed/i, 'delivered message says the check was killed');
      assert.match(deliveredText, /out of memory/i, 'delivered message explains likely out of memory');

      // Owner-visible open item view also says killed (likely out of memory), not baseline red.
      await receiveOpenItem(stack.db, item.id);
      const list = await stack.openItems.list(w.ownerId, w.projectId);
      const visible = [...list.needsYou, ...list.withCoordinator].find((row) => row.itemId === item.id)!;
      assert.ok(visible);
      assert.equal(visible.kind, 'INTEGRATION_ERROR');
      assert.match(visible.title, /killed/i);
      assert.match(visible.requiredAction ?? '', /killed/i);
      assert.match(visible.requiredAction ?? '', /out of memory/i);

      // Task integration view shows ERROR / killed summary, never WAITING_BASELINE.
      const views = await readTaskIntegrationViews(stack.db as PrismaService, w.ownerId, w.projectId, [first.taskId]);
      const view = views.get(first.taskId)!;
      assert.equal(view.state, 'ERROR');
      assert.match(view.landTask?.blockingReason?.summary ?? '', /killed/i);
      assert.notEqual(view.landTask?.blockingReason?.code, 'WAITING_BASELINE');

      // Timeline event for the killed baseline check says killed, never "also fails".
      const events = await stack.db.projectIntegrationJobEvent.findMany({
        where: { jobId: gen4Job.id, kind: 'CHECK_FINISHED' },
      });
      const baselineEvent = events.find((e) => e.text.includes('without this task'));
      assert.ok(baselineEvent, 'baseline check event recorded');
      assert.match(baselineEvent.text, /killed/i);
      assert.doesNotMatch(baselineEvent.text, /also fails/i);

      // Even after the retry limit, the line is NOT held: a third task claims immediately.
      const third = await doneTask(stack, w, 'third');
      const claimedAfter = await claim(stack, w, 'third-not-held');
      const thirdCmd = claimedAfter.find((job) => job.kind === 'LAND_TASK');
      assert.equal(thirdCmd?.jobId, (await landings(stack.db, third.taskId))[0]!.id);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('killed landing check recovers cleanly on automatic retry when the next run passes',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'killed-recovers');
      const task = await doneTask(stack, w, 'recovers');
      const [gen1] = await claim(stack, w, 'gen1');
      assert.ok(gen1);
      const res1 = await report(stack, w, gen1, {
        ...KILLED_BASELINE,
        checks: [{
          name: 'LANDING_CHECK',
          scope: 'COMBINED',
          command: 'npm test',
          expectedExitCode: 0,
          exitCode: null,
          timedOut: false,
          killed: true,
          durationMs: 30_000,
          outputTail: '',
        } as IntegrationJobResultRequest['checks'] extends Array<infer T> ? T : never],
      });
      assert.equal(res1.accepted, true);
      assert.equal(res1.openItemId, null);

      const gen2Job = (await landings(stack.db, task.taskId))[1]!;
      assert.equal(gen2Job.state, 'QUEUED');
      await stack.db.$executeRaw`
        UPDATE "project_integration_job"
           SET "not_before_at" = now() - interval '1 second'
         WHERE "id" = ${gen2Job.id}::uuid`;
      const [gen2] = await claim(stack, w, 'gen2');
      assert.equal(gen2?.jobId, gen2Job.id);
      const res2 = await report(stack, w, gen2!, LANDED);
      assert.equal(res2.accepted, true);
      assert.equal(res2.state, 'LANDED');
      assert.equal(await stack.db.projectOpenItem.count({ where: { projectId: w.projectId } }), 0);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('older runners (baselineRed without CHECK_KILLED) and ordinary machine errors keep existing behavior',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      // 1. Ordinary machine error (FETCH_FAILED) opens INTEGRATION_ERROR immediately with no auto-retry.
      const wErr = await world(stack, 'ordinary-error');
      const errTask = await doneTask(stack, wErr, 'fetch-err');
      const [errCmd] = await claim(stack, wErr, 'fetch-err');
      const errRes = await report(stack, wErr, errCmd!, {
        state: 'ERROR',
        phase: 'FETCH',
        errorCode: 'FETCH_FAILED',
        errorDetail: { detail: 'remote hung up' },
      });
      assert.ok(errRes.openItemId);
      assert.equal((await landings(stack.db, errTask.taskId)).length, 1, 'FETCH_FAILED does not auto-retry');

      // 2. Older runner reporting CHECK_FAILED + baselineRed=true still opens ICB item and holds the line.
      const wLegacy = await world(stack, 'legacy-runner');
      const legacyTask = await doneTask(stack, wLegacy, 'legacy-red');
      const [legacyCmd] = await claim(stack, wLegacy, 'legacy-red');
      const legacyRes = await report(stack, wLegacy, legacyCmd!, LEGACY_BASELINE_RED);
      assert.ok(legacyRes.openItemId);
      const [item] = await stack.db.projectOpenItem.findMany({ where: { projectId: wLegacy.projectId } });
      assert.equal(item?.kind, 'INTEGRATION_CHECK_FAILED');
      assert.ok(item?.dedupeKey?.startsWith('ICB:'), 'older runner still opens ICB baseline item');
      await doneTask(stack, wLegacy, 'held-by-legacy');
      assert.equal((await claim(stack, wLegacy, 'held')).length, 0, 'older runner baselineRed still holds the line');
    } finally {
      await stack.db.$disconnect();
    }
  });
