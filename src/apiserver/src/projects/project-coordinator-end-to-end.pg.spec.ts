/**
 * T8's one-piece replay over the real PostgreSQL write paths.
 *
 * This is deliberately one scenario rather than a collection of T1–T7 examples: a project is
 * created coordinated, a prerequisite release is recovered by T1's backstop, the resulting task
 * fails through the runner transaction, T2/T3/T4 open a one-shot judgment, that judgment exercises
 * T6 by filing replacement work, and T7 observes the dynamically grown task set settle before an
 * acceptance run is opened from the next judgment.
 *
 * Destructive: COORDINATOR_PG_URL must pass coordinator-pg-test-safety and point at a disposable
 * database with all migrations applied. Run this spec alone; do not share its PostgreSQL target.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import {
  CreatorType,
  PrismaClient,
  ProjectStatus,
  RunnerStatus,
  SessionDispatchOrigin,
  SessionRunSource,
  TaskStatus,
  TaskVerdict,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { RunStatus as SharedRunStatus } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { completeHumanTaskForPgTest } from '../tasks/task-completion-test-helper';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import { AttemptEndedUnsettledProducer } from './attempt-ended-unsettled.producer';
import { CompletionInputRouter } from './completion-input-router.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { CoordinatorDeliveryService } from './coordinator-delivery.service';
import { CoordinatorJudgmentService } from './coordinator-judgment.service';
import { CoordinatorWakeService } from './coordinator-wake.service';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { establishProjectContractForPgTest } from './project-contract-test-helper';
import { ProjectTasksSettledProducer } from './project-tasks-settled.producer';
import { ProjectsService } from './projects.service';
import '../test-support/dequeue-under-lease';

const URL = process.env.COORDINATOR_PG_URL;
const suite = URL ? test : test.skip;

interface Stack {
  db: PrismaClient;
  sessions: SessionsService;
  tasks: TasksService;
  projects: ProjectsService;
  acceptance: ProjectAcceptanceService;
  runnerApi: RunnerApiController;
  attemptEnded: AttemptEndedUnsettledProducer;
  settled: ProjectTasksSettledProducer;
}

function realtimeStub(): RealtimeService {
  return new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
}

function buildStack(db: PrismaClient): Stack {
  const prisma = db as unknown as PrismaService;
  const realtime = realtimeStub();
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const acceptance = new ProjectAcceptanceService(prisma);
  const convergence = new CoordinatorConvergenceService(prisma);
  const judgments = new CoordinatorJudgmentService(
    prisma,
    new CoordinatorWakeService(prisma),
    sessions,
  );
  const attemptEnded = new AttemptEndedUnsettledProducer(prisma, judgments, convergence);
  const settled = new ProjectTasksSettledProducer(
    prisma,
    judgments,
    convergence,
    new CoordinatorDeliveryService(prisma, new CoordinatorWakeService(prisma), sessions),
  );
  const tasks = new TasksService(prisma, sessions, realtime);
  return {
    db,
    sessions,
    tasks,
    projects: new ProjectsService(prisma, acceptance, sessions),
    acceptance,
    attemptEnded,
    settled,
    runnerApi: new RunnerApiController(
      prisma,
      queue,
      realtime,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
    ),
  };
}

async function settleEveryProjectTask(
  stack: Stack,
  ownerId: string,
  projectId: string,
): Promise<void> {
  for (let round = 0; round < 12; round += 1) {
    const unfinished = await stack.db.task.findMany({
      where: {
        projectId,
        status: { notIn: [TaskStatus.DONE, TaskStatus.CANCELLED] },
      },
      select: { id: true, verifiesTaskId: true },
      orderBy: { createdAt: 'asc' },
    });
    if (unfinished.length === 0) return;
    for (const task of unfinished) {
      if (task.verifiesTaskId) {
        await stack.tasks.update(
          ownerId,
          task.id,
          { status: TaskStatus.DONE, verdict: TaskVerdict.PASS } as never,
        );
      } else {
        await completeHumanTaskForPgTest(stack.db, ownerId, task.id, `T8-${task.id}`);
      }
    }
  }
  assert.fail('the dynamically grown T8 project did not settle within twelve rounds');
}

suite('T8 replays create → auto-dispatch → failed attempt → judgment work → settlement → acceptance',
  { timeout: 240_000 }, async (t) => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 2_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    await sql.query('TRUNCATE "user" RESTART IDENTITY CASCADE');

    const db = prismaClientFor(URL!);
    const stack = buildStack(db);
    t.after(async () => {
      await db.$disconnect();
      await sql.end();
    });

    const ownerId = randomUUID();
    const runnerId = randomUUID();
    const workspaceId = randomUUID();
    const seedSessionId = randomUUID();
    await db.user.create({
      data: {
        id: ownerId,
        email: `t8-${ownerId}@coordinator.invalid`,
        name: 'T8 owner',
        passwordHash: 'x',
      },
    });
    await db.runner.create({
      data: {
        id: runnerId,
        ownerId,
        name: 'T8 disposable runner',
        tokenHash: `hash-${runnerId}`,
        status: RunnerStatus.ONLINE,
        lastHeartbeatAt: new Date(),
        maxConcurrent: 16,
        capabilities: [],
        capabilitiesReportedAt: new Date(),
      },
    });
    await db.workspace.create({
      data: {
        id: workspaceId,
        ownerId,
        runnerId,
        name: 'T8 workspace',
        enabled: true,
      },
    });
    await db.session.create({
      data: {
        id: seedSessionId,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        assignedRunnerId: runnerId,
        title: 'T8 project seed',
        prompt: 'Create the project',
        provider: 'claude',
        turnState: null,
        dispatchOrigin: SessionDispatchOrigin.USER,
        runSource: SessionRunSource.MANUAL,
      },
    });

    const project = await stack.projects.create(
      ownerId,
      {
        title: 'T8 integrated replay',
        acceptanceCriteriaItems: [
          '失败后的一次性判断会话能创建有 criterionKey 的替代任务',
          '全部项目任务终态后从 main 证据记录一次分支观察',
        ].map((text) => ({
          text,
          verificationMethod: `A person checks: ${text}`,
        })),
      },
      { sessionId: seedSessionId, workspaceId },
    );
    // A project is created un-started. Every project is Automatic (2210), so what keeps the
    // coordinator idle is the start, not `coordinator_enabled`: nothing moves until the owner
    // confirms what would settle the project — so T8 replays the product's order, which now has
    // that confirmation in front of the first dispatch rather than behind the last task.
    const created = await stack.db.project.findUniqueOrThrow({
      where: { id: project.id },
      select: { startedAt: true },
    });
    assert.equal(created.startedAt, null, 'a project nobody has confirmed is not started');
    assert.equal(project.coordinatorWorkspaceId, workspaceId);
    const standing = await stack.acceptance.standardSetConfirmation(ownerId, project.id);
    await stack.acceptance.confirmStandardSet(ownerId, project.id, {
      criteriaDigest: standing.currentVersion.digest,
    });
    const started = await stack.db.project.findUniqueOrThrow({
      where: { id: project.id },
      select: { coordinatorEnabled: true, startedAt: true },
    });
    assert.ok(started.startedAt, 'confirming the standard set is what starts the work below');
    assert.equal(started.coordinatorEnabled, true, 'every project is Automatic');
    await establishProjectContractForPgTest(db, ownerId, project.id, 'T8 integrated replay');

    // Create the edge before releasing it. The production signoff service owns the instant
    // dependency trigger; the explicit sweep immediately afterwards proves that its backstop is
    // idempotent with the already-committed dispatch receipt.
    const prerequisite = await stack.tasks.create(ownerId, {
      title: 'T8 prerequisite',
      projectId: project.id,
      assigneeId: workspaceId,
      autoRunWhenReady: false,
    });
    const firstAttempt = await stack.tasks.create(ownerId, {
      title: 'T8 work that intentionally fails once',
      projectId: project.id,
      assigneeId: workspaceId,
      autoRunWhenReady: true,
      dependsOnTaskIds: [prerequisite.id],
    });
    await completeHumanTaskForPgTest(db, ownerId, prerequisite.id, 'T8-prerequisite');
    await (stack.tasks as unknown as { reconcileReadyTasks(): Promise<void> })
      .reconcileReadyTasks();

    const firstRun = await db.session.findFirstOrThrow({
      where: { taskId: firstAttempt.id, startsTaskWork: true, deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    assert.equal(firstRun.dispatchOrigin, SessionDispatchOrigin.LEGACY_SWEEP);
    assert.equal(firstRun.runSource, SessionRunSource.TASK_LIST_AUTO);

    // Reproduce the runner's claimed turn, then fail it through the production transaction. The
    // post-commit hook must re-read FAILED/FAILED and open a judgment; the spec never calls the
    // producer itself.
    const turnId = randomUUID();
    await db.task.update({
      where: { id: firstAttempt.id },
      data: { status: TaskStatus.IN_PROGRESS },
    });
    // The runner's claim. Migration 0414 hands PENDING -> RUNNING through only inside a transaction
    // that declares it reads the session's recorded engine (`common/session-scheduling.ts`); without
    // the declaration the transition is dropped in silence and this fixture would claim nothing.
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`;
      await tx.session.update({
        where: { id: firstRun.id },
        data: { turnState: 'IN_FLIGHT', startedAt: new Date() },
      });
    });
    await db.conversationTurn.create({
      data: {
        id: turnId,
        sessionId: firstRun.id,
        seq: 1,
        clientTurnId: `message:${turnId}`,
        kind: 'message',
        content: 'fail once so the coordinator judges the committed attempt',
        status: 'IN_FLIGHT',
        // The claim and the delivery are one UPDATE in `dequeueTurn`, and `turnComplete`'s
        // idempotency ack matches on `delivered_at IS NOT NULL`. Claimed without it is a state
        // the runner door never leaves behind, so the completion below is discarded and the
        // session stays RUNNING instead of settling the attempt this case is about.
        deliveredAt: new Date(),
      },
    });
    const failed = await stack.runnerApi.turnComplete({ id: runnerId }, firstRun.id, {
      turnId,
      status: SharedRunStatus.FAILED,
      result: 'T8 intentional first-attempt failure',
      numTurns: 1,
    });
    // Historical T8 calls the retired producer explicitly. It is no longer wired to runner
    // lifecycle; N7 production routing is driven only by criterion inputs.
    await stack.attemptEnded.afterCommit(firstRun.id);
    assert.equal(failed.status, RunStatus.FAILED);
    assert.equal(
      (await db.task.findUniqueOrThrow({ where: { id: firstAttempt.id } })).status,
      TaskStatus.FAILED,
    );

    const failedWake = await db.projectCoordinatorWake.findFirstOrThrow({
      where: { projectId: project.id, event: 'ATTEMPT_ENDED_UNSETTLED' },
    });
    assert.equal(failedWake.status, 'SESSION_OPENED');
    assert.ok(failedWake.sessionId);
    const failureJudgment = await db.session.findUniqueOrThrow({
      where: { id: failedWake.sessionId! },
    });
    assert.equal(failureJudgment.dispatchOrigin, SessionDispatchOrigin.PROJECT_COORDINATOR);
    assert.equal(
      await db.projectConvergenceDecision.count({ where: { projectId: project.id } }),
      1,
      'the failed-attempt wake must pass through T4 before opening its judgment',
    );

    // Execute the action the one-shot judgment is authorized to take. T6 requires the stated
    // criterion key, and SU7 records the replacement in the same transaction as the new task.
    const stated: any = await stack.projects.get(ownerId, project.id);
    const replacement = await stack.tasks.create(
      ownerId,
      {
        title: 'T8 judgment replacement',
        description: 'Replacement filed by the failed-attempt judgment.',
        projectId: project.id,
        assigneeId: workspaceId,
        autoRunWhenReady: true,
        dependsOnTaskIds: [prerequisite.id],
        criterionKey: stated.acceptanceCriteriaItems[0].key,
        supersedesTaskId: firstAttempt.id,
      },
      { type: CreatorType.AGENT, id: workspaceId },
      failureJudgment.id,
    );
    assert.equal(replacement.creatorSessionId, failureJudgment.id);
    assert.equal(
      (await db.task.findUniqueOrThrow({ where: { id: firstAttempt.id } })).supersededByTaskId,
      replacement.id,
    );
    await db.session.update({
      where: { id: failureJudgment.id },
      data: { turnState: null, finishedAt: new Date() },
    });

    await (stack.tasks as unknown as { reconcileReadyTasks(): Promise<void> })
      .reconcileReadyTasks();
    const replacementRun = await db.session.findFirstOrThrow({
      where: { taskId: replacement.id, startsTaskWork: true, deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    assert.equal(replacementRun.dispatchOrigin, SessionDispatchOrigin.LEGACY_SWEEP);

    // Retire the failed attempt, then close replacement and any verification work the acceptance
    // facts dynamically file. The last real TasksService write invokes T7 after commit.
    await stack.tasks.update(ownerId, firstAttempt.id, { status: TaskStatus.CANCELLED } as never);
    await settleEveryProjectTask(stack, ownerId, project.id);
    await stack.settled.afterCommit([project.id]);
    const terminalTasks = await db.task.findMany({
      where: { projectId: project.id },
      select: { id: true, status: true },
    });
    assert.ok(terminalTasks.length >= 3);
    const settledStatuses = new Set<TaskStatus>([TaskStatus.DONE, TaskStatus.CANCELLED]);
    assert.ok(
      terminalTasks.every((task) => settledStatuses.has(task.status)),
      'every task, including dynamically created verification work, must be terminal',
    );

    const settledWake = await db.projectCoordinatorWake.findFirstOrThrow({
      where: { projectId: project.id, event: 'PROJECT_TASKS_SETTLED' },
      orderBy: { createdAt: 'desc' },
    });
    assert.equal(settledWake.status, 'SESSION_OPENED');
    assert.ok(settledWake.sessionId);
    assert.notEqual(settledWake.sessionId, failureJudgment.id);
    // A judgment, because one of the two criteria is served by nothing — not a project that looks
    // finished, which goes to the standing conversation instead (`project-looks-finished.pg.spec.ts`).
    // And its protocol is the one project closing D5 left: it files no "merge into main" work, it
    // looks for a landing still in flight first, and it is told the server refuses its task_create
    // while one is.
    const settlementJudgment = await db.session.findUniqueOrThrow({
      where: { id: settledWake.sessionId! },
      select: { prompt: true },
    });
    assert.equal((settlementJudgment.prompt ?? '').includes('merge and record main evidence'), false,
      'the settlement judgment is still told to file a merge task against a criterion');
    assert.match(settlementJudgment.prompt ?? '', /LAND_TASK, CHECK_PROMOTION or LAND_PROMOTION queued or running/);
    assert.match(settlementJudgment.prompt ?? '', /TASK_LANDING_IN_FLIGHT/);
    assert.equal(
      await db.projectConvergenceDecision.count({ where: { projectId: project.id } }),
      2,
      'the settled-task wake must also pass through the same durable T4 brake',
    );

    const merged = await stack.acceptance.recordMergeEvidence(ownerId, project.id, {
      requirementId: 'T8_INTEGRATED_REPLAY',
      targetBranch: 'main',
      contentHash: '8'.repeat(64),
      source: 'T8_PG_SPEC',
      detail: { observation: 'the integrated test represents verified target-branch content' },
    });
    assert.equal(merged.changed, true);
    assert.equal(merged.refGeneration, '1');
    // And that is where the replay ends now. Migration 0229 removed the project acceptance
    // judgment, so the settled-task wake opens a coordinator session and observes the branch, and
    // nothing evaluates the two criteria the project states. They stay stated and unjudged.
    const stillStated = await db.projectAcceptanceCriterionDefinition.findMany({
      where: { projectId: project.id },
      orderBy: { ordinal: 'asc' },
    });
    assert.equal(stillStated.length, 2);
    assert.equal(
      (await db.project.findUniqueOrThrow({ where: { id: project.id } })).status,
      ProjectStatus.OPEN,
      'every task settled and the project is still OPEN: nothing concludes a criterion',
    );
  });
