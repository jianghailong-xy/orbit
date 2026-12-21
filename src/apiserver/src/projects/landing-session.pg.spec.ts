import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { seedPromotionRequest } from '../test-support/promotion-request';
import { receiveOpenItem } from '../test-support/open-item-delivery';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  Prisma,
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { BadRequestException } from '@nestjs/common';
import { Client } from 'pg';

import {
  IntegrationCheckResult,
  IntegrationJobCommand,
  IntegrationJobResultRequest,
  RunEventType,
  RunStatus as SharedRunStatus,
} from '@orbit/shared';

import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { IntegrationJobRelay } from '../runner-api/integration-job-relay';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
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
  PROMOTION_AUTOMATIC_LAND,
  enqueueForDoneTask,
  queueLandingBehindTheWork,
} from './project-integration-job';
import { ensureLandingSession, openCandidateLanding } from './landing-session';
import { ProjectOpenItemEscalationService } from './open-item-escalation.service';
import { configureProjectIntegration } from './project-integration-line';
import { IntegrationSkipChecked, ProjectOpenItemService } from './project-open-item.service';
import { ProjectIntegrationRetryController } from './project-integration-retry.controller';
import { ProjectHandoffService } from './project-handoff.service';
import { ProjectPromotionService } from './project-promotion.service';
import { ProjectTasksSettledProducer } from './project-tasks-settled.producer';
import { TaskExceptionInputProducer } from './task-exception-input.producer';
import { WakeDispositionService } from './wake-disposition.service';
import '../test-support/dequeue-under-lease';
import { landingFixWorkSession, settleDeliveredIdentityAfterFinish } from './project-integration-job';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { sessionWord, wordOf } from '../test-support/session-word';

/**
 * Landing subjects and LANDING sessions (docs/project-integration-line-contract.md §2.9 LS1–LS3,
 * revision 12, migration 0436).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-session.pg.spec.ts
 *
 * Every case drives the product's own doors: DONE through the acceptance command, the heartbeat
 * that claims, the runner route that reports, the retry / owner-rerun / skip / decline / confirm
 * doors, and the settlement edges the facts commit. Nothing writes a job, a subject or a session
 * row directly except where a case creates the work session a DONE would have frozen.
 *
 * Not destructive: every case owns freshly generated ids and asserts over its own project.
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
  ownerRetry: ProjectIntegrationRetryController;
  promotions: ProjectPromotionService;
  handoffs: ProjectHandoffService;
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
  const handoffs = new ProjectHandoffService(prisma as never);
  const tasks = new TasksService(prisma, sessions, realtime, handoffs, router, undefined, openItems);
  const jobs = new IntegrationJobRelay(prisma, openItems);
  const ownerRetry = new ProjectIntegrationRetryController(openItems);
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
  return {
    db,
    sessions,
    tasks,
    api,
    jobs,
    openItems,
    ownerRetry,
    promotions: new ProjectPromotionService(prisma),
    handoffs,
  };
}

interface World {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  projectId: string;
  coordinatorSessionId: string;
}

async function world(
  stack: Stack,
  label: string,
  line: 'PROJECT_BRANCH' | 'MAIN' = 'PROJECT_BRANCH',
): Promise<World> {
  const db = stack.db;
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@landing.invalid`, name: label, passwordHash: 'x' },
  });
  await db.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `${label}-runner`,
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: [INTEGRATION_JOB_CLAIM, PROMOTION_AUTOMATIC_LAND],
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
    settings: { line },
  }));
  return { ownerId, runnerId, workspaceId, projectId, coordinatorSessionId };
}

interface Attempt {
  taskId: string;
  title: string;
  sessionId: string;
  branch: string;
}

function dequeue(stack: Stack, sessionId: string, runnerId: string) {
  return (stack.api as unknown as {
    dequeueTurn: (
      sessionId: string,
      runnerId: string,
      leaseGeneration: string | null,
    ) => Promise<{ turnId: string; kind: string } | null>;
  }).dequeueTurn(sessionId, runnerId, null);
}

async function answerTurn(stack: Stack, w: World, sessionId: string, turnId: string) {
  const last = await stack.db.runEvent.aggregate({ where: { sessionId }, _max: { seq: true } });
  await stack.api.events({ id: w.runnerId }, sessionId, {
    events: [{
      seq: (last._max.seq ?? 0) + 1,
      type: RunEventType.ASSISTANT,
      ts: new Date().toISOString(),
      turnId,
      payload: { text: 'the work is on the branch' },
    }],
  });
}

/** One code task carried to DONE through its own acceptance command, with the work session finished. */
async function doneTask(
  stack: Stack,
  w: World,
  label: string,
  options: { personEndsWorkSession?: boolean } = {},
): Promise<Attempt> {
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
  await answerTurn(stack, w, sessionId, turnId);
  await stack.api.turnComplete({ id: w.runnerId }, sessionId, {
    turnId,
    status: SharedRunStatus.SUCCEEDED,
  });
  const acceptance = await dequeue(stack, sessionId, w.runnerId);
  assert.equal(acceptance?.kind, 'shell', 'the acceptance command was queued for this task');
  // W4 false on purpose (§12.3 condition 1), for the cases about the coordinator's and the owner's doors: a person
  // ends the work session while its acceptance command runs, so it ends `ended`, not with its task's DONE
  // (`task_done`), and is never handed the failure (as integration-retry.pg.spec.ts does).
  if (options.personEndsWorkSession) await stack.sessions.end(w.ownerId, sessionId);
  await stack.api.turnComplete({ id: w.runnerId }, sessionId, {
    turnId: acceptance!.turnId,
    status: SharedRunStatus.SUCCEEDED,
    subtype: 'shell',
    shellExitCode: 0,
    shellOutput: '',
  });
  assert.equal(await taskStatus(stack.db, declared.id), TaskStatus.DONE, 'the acceptance command agreed');
  if (options.personEndsWorkSession) {
    assert.equal(
      (await stack.db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { endReason: true } })).endReason,
      'ended', 'CONTROL: the work session is one a person ended, which W4 does not hand a failure',
    );
  }
  await stack.db.$transaction(async (tx) => {
    // The finish settles the DONE's delivered identity in the transaction that writes it, as every
    // finish door does — and decides the route a DONE written while this work moved left to it
    // (§10.5 O-L4 3, §12.15 P-M1).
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
    capabilities: [INTEGRATION_JOB_CLAIM, PROMOTION_AUTOMATIC_LAND],
  });
}

type Failure = Omit<IntegrationJobResultRequest, 'claimGeneration' | 'leaseOwner'>;

async function report(stack: Stack, w: World, job: IntegrationJobCommand, result: Failure) {
  if (job.kind === 'LAND_TASK') await seedPromotionRequest(stack.db, w.projectId);
  return stack.api.integrationJobResult({ id: w.runnerId }, job.jobId, {
    claimGeneration: job.claimGeneration,
    leaseOwner: job.leaseOwner,
    ...result,
  });
}

const RED: Failure = {
  state: 'CHECK_FAILED',
  phase: 'CHECK',
  sourceSha: 'a'.repeat(40),
  targetShaBefore: 'c'.repeat(40),
  testedSha: 'd'.repeat(40),
  testedTreeSha: 'e'.repeat(40),
  checks: [{
    name: 'MERGE_CHECK',
    command: 'exit 1',
    expectedExitCode: 0,
    exitCode: 1,
    timedOut: false,
    durationMs: 1,
    outputTail: 'FAIL\n',
  }],
};

const LANDED: Failure = {
  state: 'LANDED',
  phase: 'PUSH',
  sourceSha: 'a'.repeat(40),
  targetShaBefore: 'c'.repeat(40),
  testedSha: 'd'.repeat(40),
  testedTreeSha: 'e'.repeat(40),
  landedSha: 'd'.repeat(40),
  landedTreeSha: 'e'.repeat(40),
  aheadOfUpstream: 1,
};

/** A project-branch check's failure: the source is the commit the candidate was made from, so the
 *  platform's "this tip was already offered" read keeps matching the candidate it made. */
function promotionRed(sourceSha: string): Failure {
  return {
    ...RED,
    sourceSha,
    targetShaBefore: 'f'.repeat(40),
    upstreamSha: 'f'.repeat(40),
    testedSha: '2'.repeat(40),
    testedTreeSha: '3'.repeat(40),
  };
}

function promotionReady(sourceSha: string): Failure {
  return {
    ...promotionRed(sourceSha),
    state: 'READY',
    checks: [{
      name: 'MERGE_CHECK',
      command: 'exit 0',
      expectedExitCode: 0,
      exitCode: 0,
      timedOut: false,
      durationMs: 1,
      outputTail: 'ok\n',
    }],
    conflicts: [],
  };
}

const GREEN_CHECK: IntegrationCheckResult = {
  name: 'MERGE_CHECK',
  command: 'exit 0',
  expectedExitCode: 0,
  exitCode: 0,
  timedOut: false,
  durationMs: 1,
  outputTail: 'ok\n',
};

async function taskStatus(db: PrismaClient, taskId: string): Promise<TaskStatus> {
  return (await db.task.findUniqueOrThrow({ where: { id: taskId }, select: { status: true } })).status;
}

async function subjectOfJob(db: PrismaClient, jobId: string) {
  const job = await db.projectIntegrationJob.findUniqueOrThrow({
    where: { id: jobId },
    select: {
      landingId: true, kind: true, generation: true, state: true, taskId: true,
      promotionId: true, skipMergeCheck: true,
    },
  });
  assert.ok(job.landingId, `job ${jobId} names no landing subject`);
  const landing = await db.projectLanding.findUniqueOrThrow({ where: { id: job.landingId! } });
  return { job, landing };
}

/** The job this step wants, claimed off the world's heartbeat. A beat may hand out more than one;
 *  the others are claimed too (they become RUNNING), which every assertion here accounts for. */
async function claimLanding(
  stack: Stack,
  w: World,
  lease: string,
  kind?: string,
): Promise<IntegrationJobCommand> {
  const jobs = await claim(stack, w, lease);
  const wanted = kind ? jobs.find((job) => job.kind === kind) : jobs[0];
  assert.ok(wanted, `the heartbeat was handed no ${kind ?? 'job'}: ${JSON.stringify(jobs.map((job) => job.kind))}`);
  return wanted;
}

/**
 * The CONTROL an (a) case carries: W4 (§12.3) is false for this job, read through W4's own function from the rows
 * as they stand, so the failure it is about to report opens the coordinator's item exactly as before revision 42.
 */
async function assertW4False(db: PrismaClient, jobId: string): Promise<void> {
  const job = await db.projectIntegrationJob.findUniqueOrThrow({
    where: { id: jobId },
    select: { kind: true, sessionId: true, taskId: true, landingId: true, promotionId: true },
  });
  const candidate = job.promotionId
    ? await db.projectPromotion.findUniqueOrThrow({
      where: { id: job.promotionId }, select: { sourceKind: true, taskId: true },
    })
    : null;
  for (const failureClass of ['CONFLICT', 'CHECK_FAILED'] as const) {
    const handedTo = await db.$transaction((tx) => landingFixWorkSession(tx, {
      jobKind: job.kind,
      sessionId: job.sessionId,
      taskId: job.kind === 'LAND_TASK' ? job.taskId : candidate?.taskId ?? null,
      landingId: job.landingId,
      failureClass,
      candidateSourceKind: candidate?.sourceKind ?? null,
    }));
    assert.equal(handedTo, null, `CONTROL: W4 is false for job ${jobId}, so its ${failureClass} is the coordinator's`);
  }
}

const REASON = 'the merge check ran against a repaired baseline';

// ── one task segment ─────────────────────────────────────────────────────────────────────────────

test('one task segment collects the DONE, integration_retry, the owner rerun, the skipped check, the reopen DONE and the J-T1e backfill',
  { skip, timeout: 240_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'segments');
      // (a) Every generation here fails to the coordinator's and the owner's doors (integration_retry, the owner rerun,
      // the skipped check), so W4 is false on purpose: a person ended the work session.
      const task = await doneTask(stack, w, 'segments', { personEndsWorkSession: true });

      const first = await claimLanding(stack, w, 'lease-1');
      assert.equal(first.kind, 'LAND_TASK');
      await assertW4False(stack.db, first.jobId);
      const { job: firstJob, landing } = await subjectOfJob(stack.db, first.jobId);
      assert.equal(landing.subject, 'TASK');
      assert.equal(landing.taskId, task.taskId);
      assert.equal(landing.promotionId, null);
      assert.equal(landing.episode, 1);
      assert.equal(landing.settledAt, null);
      assert.ok(firstJob.generation === 1);
      // LS1: the subject names a pre-generated session id, and the claim that just committed is
      // the compensation point that inserted its row.
      assert.equal(await stack.db.session.count({ where: { id: landing.sessionId } }), 1);
      assert.equal((await stack.db.session.findUniqueOrThrow({
        where: { id: landing.sessionId }, select: { sessionKind: true },
      })).sessionKind, 'LANDING');

      // The first generation fails: a failure is not a settlement fact.
      assert.equal((await report(stack, w, first, RED)).accepted, true);
      assert.equal((await stack.db.projectLanding.findUniqueOrThrow({ where: { id: landing.id } })).settledAt, null);

      // `integration_retry`, the coordinator's generation (and the H1 item's handler).
      const retried = await stack.openItems.retryIntegration(
        w.ownerId, w.projectId, task.taskId, { reason: REASON }, w.coordinatorSessionId,
      );
      const second = await claimLanding(stack, w, 'lease-2');
      assert.equal(second.jobId, retried.jobId);
      assert.equal((await subjectOfJob(stack.db, second.jobId)).landing.id, landing.id, 'generation 2 is the same segment');
      assert.equal((await report(stack, w, second, RED)).accepted, true);

      // The owner's rerun door (0380). It answers an item that is the owner's, so the coordinator
      // hands the newest failure over first — the same edge the owner card is drawn on.
      const ownerItem = await stack.db.projectOpenItem.findFirstOrThrow({
        where: { taskId: task.taskId, state: 'OPEN', kind: 'INTEGRATION_CHECK_FAILED' },
        orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });
      await stack.openItems.handOver(
        w.ownerId, w.projectId, ownerItem.id,
        { note: 'the owner decides whether this runs again' },
        { kind: 'SESSION', sessionId: w.coordinatorSessionId },
      );
      await stack.ownerRetry.retryIntegration(
        { userId: w.ownerId, ownerId: w.ownerId, actorId: w.ownerId, email: `${w.ownerId}@landing.invalid` }, w.projectId, task.taskId,
        { reason: REASON },
      );
      const third = await claimLanding(stack, w, 'lease-3');
      assert.equal((await subjectOfJob(stack.db, third.jobId)).landing.id, landing.id, 'the owner rerun is the same segment');
      assert.equal((await report(stack, w, third, RED)).accepted, true);

      // `integration_skip_merge_check` — the generation whose merge check did not run.
      const skipped = await stack.ownerRetry.skipIntegrationMergeCheck(
        { userId: w.ownerId, ownerId: w.ownerId, actorId: w.ownerId, email: `${w.ownerId}@landing.invalid` },
        w.projectId, task.taskId,
        { reason: 'the check cannot run on this machine' },
      ) as IntegrationSkipChecked;
      const skippedSubject = await subjectOfJob(stack.db, skipped.jobId);
      assert.equal(skippedSubject.job.state, 'QUEUED', 'the skip is queued, not claimed yet');
      assert.equal(skippedSubject.job.skipMergeCheck, true);
      assert.equal(skippedSubject.landing.id, landing.id);

      // A reopen stops the in-flight generation but does not settle the segment; the next DONE opens
      // no new one.
      await stack.tasks.update(w.ownerId, task.taskId, { status: 'OPEN', supersededByTaskId: null, terminalReason: null } as never);
      assert.equal((await stack.db.projectLanding.findUniqueOrThrow({ where: { id: landing.id } })).settledAt, null,
        'a reopen is not a settlement fact');
      await stack.db.$transaction(async (tx) => {
        await tx.task.update({ where: { id: task.taskId }, data: { status: TaskStatus.DONE } });
        const queued = await enqueueForDoneTask(tx, w.ownerId, task.taskId);
        assert.equal(queued.enqueued, true, `the second DONE queued a generation: ${JSON.stringify(queued)}`);
      });
      const fifth = await claimLanding(stack, w, 'lease-5');
      assert.equal((await subjectOfJob(stack.db, fifth.jobId)).landing.id, landing.id,
        'the DONE written after the reopen is the same segment');
      assert.equal((await report(stack, w, fifth, RED)).accepted, true);

      // J-T1e: the landing owed for the branch the work actually ended on. No generation is in
      // flight now, so `queueLandingBehindTheWork` — the same call the result transaction makes —
      // queues one, and it joins the segment.
      const late = randomUUID();
      const finishedAt = new Date();
      await stack.db.session.create({
        data: {
          id: late,
          ownerId: w.ownerId,
          creatorId: w.ownerId,
          taskId: task.taskId,
          workspaceId: w.workspaceId,
          assignedRunnerId: w.runnerId,
          title: `${task.title} (late)`,
          prompt: 'late',
          provider: 'claude',
          turnState: null, 
          dispatchOrigin: SessionDispatchOrigin.USER,
          startsTaskWork: true,
          branch: `orbit/${task.taskId}-late`,
          worktreeBranch: `orbit/${task.taskId}-late`,
          isolationStatus: 'worktree',
          baseSha: 'b'.repeat(40),
          finishedAt,
          worktreeDirty: false,
        },
      });
      const behind = await stack.db.$transaction((tx) => queueLandingBehindTheWork(tx, {
        ownerId: w.ownerId,
        projectId: w.projectId,
        taskId: task.taskId,
        sessions: [{
          sessionId: late,
          branch: `orbit/${task.taskId}-late`,
          worktreeBranch: null,
          finishedAt,
          runnerId: w.runnerId,
        }],
      }));
      assert.ok(behind, 'the backfill queued a landing');
      if (behind.kind !== 'LAND_TASK') assert.fail('the backfill queued a promotion, not a LAND_TASK');
      assert.equal((await subjectOfJob(stack.db, behind.jobId)).landing.id, landing.id,
        'the J-T1e backfill is the same segment');

      assert.equal(await stack.db.projectLanding.count({ where: { taskId: task.taskId } }), 1,
        'one task, one unsettled segment');
      // The segment kept one container: its first claim inserted the row, and every later
      // generation joined the same subject.
      assert.equal(await stack.db.session.count({ where: { id: landing.sessionId } }), 1);
    } finally {
      await stack.db.$disconnect();
    }
  });

// ── a merge round ────────────────────────────────────────────────────────────────────────────────

test('one merge round: superseded candidates, the Automatic re-check and the owner-confirmed stolen push share a subject; MERGED opens a new one',
  { skip, timeout: 300_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'round');

      // Candidate A: a task lands on the project branch, and the landing's aftermath offers the
      // branch toward main.
      const a = await doneTask(stack, w, 'round-a');
      const landedA = { ...LANDED, landedSha: '1'.repeat(40), testedSha: '1'.repeat(40) };
      assert.equal((await report(stack, w, await claimLanding(stack, w, 'lease-a', 'LAND_TASK'), landedA)).accepted, true);
      const checkA = await claimLanding(stack, w, 'lease-a-check');
      assert.equal(checkA.kind, 'CHECK_PROMOTION');
      const candidateA = (await subjectOfJob(stack.db, checkA.jobId)).landing;
      assert.equal(candidateA.subject, 'PROMOTION');
      assert.equal(candidateA.episode, 1);
      assert.equal((await report(stack, w, checkA, promotionRed('1'.repeat(40)))).accepted, true);

      // Candidate B supersedes A (a second task lands while the round is open).
      const b = await doneTask(stack, w, 'round-b');
      const landedB = { ...LANDED, landedSha: '2'.repeat(40), testedSha: '2'.repeat(40) };
      assert.equal((await report(stack, w, await claimLanding(stack, w, 'lease-b', 'LAND_TASK'), landedB)).accepted, true);
      const checkB = await claimLanding(stack, w, 'lease-b-check');
      assert.equal(checkB.kind, 'CHECK_PROMOTION');
      assert.equal((await subjectOfJob(stack.db, checkB.jobId)).landing.id, candidateA.id,
        'candidate B joins the open round');
      assert.equal((await report(stack, w, checkB, promotionRed('2'.repeat(40)))).accepted, true);

      // Candidate C supersedes B.
      const c = await doneTask(stack, w, 'round-c');
      const landedC = { ...LANDED, landedSha: '3'.repeat(40), testedSha: '3'.repeat(40) };
      assert.equal((await report(stack, w, await claimLanding(stack, w, 'lease-c', 'LAND_TASK'), landedC)).accepted, true);
      const checkC = await claimLanding(stack, w, 'lease-c-check');
      assert.equal(checkC.kind, 'CHECK_PROMOTION');
      assert.equal((await subjectOfJob(stack.db, checkC.jobId)).landing.id, candidateA.id,
        'candidate C joins the same round');

      const promotionA = await stack.db.projectPromotion.findFirstOrThrow({
        where: { id: candidateA.promotionId! }, select: { id: true },
      });
      const promotionC = await stack.db.projectPromotion.findFirstOrThrow({
        where: { taskId: c.taskId, projectId: w.projectId }, select: { id: true, state: true },
      });
      assert.equal(promotionC.state, 'CHECKING');
      assert.notEqual(promotionC.id, promotionA.id, 'candidate C is a different candidate');

      // C's clean check: Automatic confirms and queues the first landing of the round.
      assert.equal((await report(stack, w, checkC, promotionReady('3'.repeat(40)))).accepted, true);
      const automaticLanding = await claimLanding(stack, w, 'lease-c-land', 'LAND_PROMOTION');
      assert.equal(automaticLanding.kind, 'LAND_PROMOTION');
      assert.equal((await subjectOfJob(stack.db, automaticLanding.jobId)).landing.id, candidateA.id,
        "Automatic's landing is the round's subject");

      // Main moved under it: the Automatic rule re-checks the same candidate on the new main.
      assert.equal((await report(stack, w, automaticLanding, {
        ...promotionReady('3'.repeat(40)), phase: 'FETCH', checks: [], conflicts: [],
      })).accepted, true);
      const recheck = await claimLanding(stack, w, 'lease-c-recheck', 'CHECK_PROMOTION');
      assert.equal(recheck.kind, 'CHECK_PROMOTION');
      assert.equal((await subjectOfJob(stack.db, recheck.jobId)).landing.id, candidateA.id,
        'the Automatic re-check is the same subject');

      // The owner's confirmed landing, and the generation its stolen push queues: a runner from before
      // promotion-automatic-land/v1 ran the recheck, so its clean result opens the owner's card.
      await stack.db.runner.update({ where: { id: w.runnerId }, data: { capabilities: [INTEGRATION_JOB_CLAIM] } });
      assert.equal((await report(stack, w, recheck, promotionReady('3'.repeat(40)))).accepted, true);
      await stack.promotions.confirm({ userId: w.ownerId }, w.projectId, promotionC.id);
      const ownerLanding = await claimLanding(stack, w, 'lease-c-owner', 'LAND_PROMOTION');
      assert.equal(ownerLanding.kind, 'LAND_PROMOTION');
      assert.equal((await subjectOfJob(stack.db, ownerLanding.jobId)).landing.id, candidateA.id);
      assert.equal((await report(stack, w, ownerLanding, {
        ...RED,
        state: 'ERROR',
        phase: 'PUSH',
        errorCode: 'TARGET_MOVED',
        upstreamMovedCommits: { total: 1, commits: [{ sha: 'f'.repeat(40), subject: 'feat: someone else' }] },
      })).accepted, true);
      const stolen = await claimLanding(stack, w, 'lease-c-stolen', 'LAND_PROMOTION');
      assert.equal(stolen.kind, 'LAND_PROMOTION');
      assert.equal((await subjectOfJob(stack.db, stolen.jobId)).landing.id, candidateA.id,
        "the owner confirmation's next generation is the same subject");

      // It lands: the round settles MERGED.
      assert.equal((await report(stack, w, stolen, LANDED)).accepted, true);
      const settled = await stack.db.projectLanding.findUniqueOrThrow({ where: { id: candidateA.id } });
      assert.equal(settled.settledAs, 'MERGED');
      assert.ok(settled.settledAt);
      // MERGED closed the container the round's first claim opened.
      assert.equal(await sessionWord(stack.db, settled.sessionId), RunStatus.SUCCEEDED);

      // The next candidate after MERGED opens a new round with a new subject.
      const d = await doneTask(stack, w, 'round-d');
      const landedD = { ...LANDED, landedSha: '4'.repeat(40), testedSha: '4'.repeat(40) };
      assert.equal((await report(stack, w, await claimLanding(stack, w, 'lease-d', 'LAND_TASK'), landedD)).accepted, true);
      const checkD = await claimLanding(stack, w, 'lease-d-check', 'CHECK_PROMOTION');
      const nextRound = (await subjectOfJob(stack.db, checkD.jobId)).landing;
      assert.notEqual(nextRound.id, candidateA.id, 'MERGED ends the round');
      assert.equal(nextRound.episode, 2);
      assert.equal(nextRound.promotionId, (await stack.db.projectIntegrationJob.findUniqueOrThrow({
        where: { id: checkD.jobId }, select: { promotionId: true },
      })).promotionId);
      assert.equal(nextRound.settledAt, null);
      void a; void b;
    } finally {
      await stack.db.$disconnect();
    }
  });

// ── a MAIN-line candidate ────────────────────────────────────────────────────────────────────────

test('a MAIN-line candidate is the task segment, and a resubmitted candidate stays in it',
  { skip, timeout: 240_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'main-line', 'MAIN');
      // (a) The red check is the coordinator's to re-run (retryPromotionCheck), so W4 is false on purpose: a person
      // ended the work session.
      const task = await doneTask(stack, w, 'main-line', { personEndsWorkSession: true });
      const check = await claimLanding(stack, w, 'lease-main-1');
      assert.equal(check.kind, 'CHECK_PROMOTION');
      await assertW4False(stack.db, check.jobId);
      const { landing } = await subjectOfJob(stack.db, check.jobId);
      assert.equal(landing.subject, 'TASK');
      assert.equal(landing.taskId, task.taskId);
      assert.equal((await report(stack, w, check, RED)).accepted, true);

      // The coordinator re-runs the check: the same candidate and the same segment.
      const retried = await stack.openItems.retryPromotionCheck(
        w.ownerId, w.projectId, (await stack.db.projectIntegrationJob.findUniqueOrThrow({
          where: { id: check.jobId }, select: { promotionId: true },
        })).promotionId!, { reason: REASON }, w.coordinatorSessionId,
      );
      assert.equal((await subjectOfJob(stack.db, retried.jobId)).landing.id, landing.id);
      // Finish the retried check so the next beat is the resubmission, not this job again.
      const retriedCheck = await claimLanding(stack, w, 'lease-main-retry', 'CHECK_PROMOTION');
      assert.equal(retriedCheck.jobId, retried.jobId);
      assert.equal((await report(stack, w, retriedCheck, RED)).accepted, true);

      // A reopened task written DONE again queues a candidate for the branch the work ended on. The
      // rework is a NEW session on a NEW branch; the second candidate for the old branch would be
      // refused by the one-live-candidate index, which is the same branch being one question.
      await stack.tasks.update(w.ownerId, task.taskId, { status: 'OPEN', supersededByTaskId: null, terminalReason: null } as never);
      const rework = randomUUID();
      const reworkBranch = `orbit/${task.taskId}-rework`;
      await stack.db.session.create({
        data: {
          id: rework,
          ownerId: w.ownerId,
          creatorId: w.ownerId,
          taskId: task.taskId,
          workspaceId: w.workspaceId,
          assignedRunnerId: w.runnerId,
          title: `${task.title} (rework)`,
          prompt: 'rework',
          provider: 'claude',
          turnState: null, 
          dispatchOrigin: SessionDispatchOrigin.USER,
          startsTaskWork: true,
          branch: reworkBranch,
          worktreeBranch: reworkBranch,
          isolationStatus: 'worktree',
          baseSha: 'b'.repeat(40),
          finishedAt: new Date(Date.now() + 1_000),
          worktreeDirty: false,
        },
      });
      await stack.db.$transaction(async (tx) => {
        await tx.task.update({ where: { id: task.taskId }, data: { status: TaskStatus.DONE } });
        assert.equal((await enqueueForDoneTask(tx, w.ownerId, task.taskId)).enqueued, true);
      });
      const resubmitted = await claimLanding(stack, w, 'lease-main-2');
      assert.equal(resubmitted.kind, 'CHECK_PROMOTION');
      const again = await subjectOfJob(stack.db, resubmitted.jobId);
      assert.equal(again.landing.id, landing.id, 'the resubmitted candidate is the same task segment');
      assert.equal(again.landing.episode, 1);
      assert.notEqual(again.job.promotionId, (await stack.db.projectIntegrationJob.findUniqueOrThrow({
        where: { id: check.jobId }, select: { promotionId: true },
      })).promotionId, 'a resubmission is a new candidate');
      assert.equal(await stack.db.projectLanding.count({ where: { taskId: task.taskId } }), 1);
    } finally {
      await stack.db.$disconnect();
    }
  });

// ── ensure ───────────────────────────────────────────────────────────────────────────────────────

test('ensure writes the LS1 row — LANDING, AWAITING_INPUT, no engine, creator, provider orbit, the source workspace — and settlement closes it',
  { skip, timeout: 240_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'ensure');
      const task = await doneTask(stack, w, 'ensure');
      const job = await claimLanding(stack, w, 'lease-ensure');
      const { landing } = await subjectOfJob(stack.db, job.jobId);

      // The claim's dispatch already inserted it; ensure is the idempotent answer for a retry.
      const ensured = await ensureLandingSession(stack.db, landing.id, job.jobId);
      assert.equal(ensured?.created, false);
      assert.equal(ensured.sessionId, landing.sessionId);
      const session = await stack.db.session.findUniqueOrThrow({ where: { id: landing.sessionId } });
      assert.equal(session.sessionKind, 'LANDING');
      assert.equal(wordOf(session), RunStatus.AWAITING_INPUT);
      assert.equal(session.startsTaskWork, false);
      assert.equal(session.assignedRunnerId, null);
      assert.equal(session.taskId, null);
      assert.equal(session.contextTaskId, null);
      assert.equal(session.parentSessionId, null);
      assert.equal(session.rootSessionId, null);
      assert.equal(session.lastTurnAt, null);
      assert.equal(session.title, `Land · ${task.title}`);
      assert.equal(session.titleManagedByProject, true);
      assert.equal(session.dispatchOrigin, SessionDispatchOrigin.USER);
      assert.equal(session.runSource, 'MANUAL');
      assert.equal(session.provider, 'orbit');
      assert.equal(session.providerBuiltin, true);
      assert.equal(session.engine, null);
      assert.equal(session.creatorId, w.ownerId);
      assert.equal(session.workspaceId, w.workspaceId, 'a TASK subject takes the source work session workspace');
      assert.deepEqual(session.mergeTargets, []);
      assert.match(session.prompt, /^Orbit runs this landing/);
      assert.equal(await stack.db.runEvent.count({ where: { sessionId: landing.sessionId } }), 0,
        'a LANDING session never produces run events');

      // Idempotent: a second ensure writes nothing.
      assert.deepEqual(await ensureLandingSession(stack.db, landing.id, job.jobId), { sessionId: landing.sessionId, created: false });
      assert.equal(await stack.db.session.count({ where: { id: landing.sessionId } }), 1);

      // The landing fact closes the container SUCCEEDED with completed_at.
      assert.equal((await report(stack, w, job, LANDED)).accepted, true);
      const settledSession = await stack.db.session.findUniqueOrThrow({ where: { id: landing.sessionId } });
      assert.equal(await sessionWord(stack.db, landing.sessionId), RunStatus.SUCCEEDED);
      assert.ok(settledSession.completedAt);
      // Released in the same write (plan step 3.1): the release column and its cause beside the status.
      assert.equal(settledSession.finishedAt?.getTime(), settledSession.completedAt.getTime());
      const settledLanding = await stack.db.projectLanding.findUniqueOrThrow({ where: { id: landing.id } });
      assert.equal(settledLanding.settledAs, 'LANDED');

      // A second episode gets its own subject, title and container; a cancellation closes it CANCELLED.
      await stack.tasks.update(w.ownerId, task.taskId, { status: 'OPEN', supersededByTaskId: null, terminalReason: null } as never);
      await stack.db.$transaction(async (tx) => {
        await tx.task.update({ where: { id: task.taskId }, data: { status: TaskStatus.DONE } });
        assert.equal((await enqueueForDoneTask(tx, w.ownerId, task.taskId)).enqueued, true);
      });
      const next = await claimLanding(stack, w, 'lease-ensure-2', 'LAND_TASK');
      const episode2 = (await subjectOfJob(stack.db, next.jobId)).landing;
      assert.equal(episode2.episode, 2);
      assert.notEqual(episode2.id, landing.id);
      assert.equal(await ensureLandingSession(stack.db, episode2.id, next.jobId).then((r) => r?.created), false,
        'the second episode\'s claim inserted its row; ensure joins it');
      const session2 = await stack.db.session.findUniqueOrThrow({ where: { id: episode2.sessionId } });
      assert.equal(session2.title, `Land · ${task.title} (#2)`);
      // End the attempt so no in-flight generation holds the settlement (LS3).
      assert.equal((await report(stack, w, next, RED)).accepted, true);
      await stack.tasks.update(w.ownerId, task.taskId, { status: TaskStatus.CANCELLED } as never);
      const cancelled = await stack.db.session.findUniqueOrThrow({ where: { id: episode2.sessionId } });
      assert.equal(await sessionWord(stack.db, episode2.sessionId), RunStatus.CANCELLED);
      assert.ok(cancelled.completedAt);
      assert.equal(cancelled.finishedAt?.getTime(), cancelled.completedAt.getTime());
      assert.equal((await stack.db.projectLanding.findUniqueOrThrow({ where: { id: episode2.id } })).settledAs, 'CANCELLED');

      // A PROMOTION subject takes the project's coordinator workspace and its own title.
      const pw = await world(stack, 'ensure-promo');
      const p = await doneTask(stack, pw, 'ensure-promo');
      assert.equal((await report(stack, pw, await claimLanding(stack, pw, 'lease-ensure-p', 'LAND_TASK'), LANDED)).accepted, true);
      const promoJob = await claimLanding(stack, pw, 'lease-ensure-promo-check', 'CHECK_PROMOTION');
      const promoLanding = (await subjectOfJob(stack.db, promoJob.jobId)).landing;
      assert.equal(await ensureLandingSession(stack.db, promoLanding.id, promoJob.jobId).then((r) => r?.created), false,
        'the promotion round\'s claim inserted its row; ensure joins it');
      const promoSession = await stack.db.session.findUniqueOrThrow({ where: { id: promoLanding.sessionId } });
      assert.equal(promoSession.workspaceId, pw.workspaceId);
      assert.match(promoSession.title, /^Merge project\/.+ → main · #1$/);
      void p;
    } finally {
      await stack.db.$disconnect();
    }
  });

// ── settlement edges ────────────────────────────────────────────────────────────────────────────

test('M-T13 receipts settle LANDED / ALREADY_LANDED; MOVE_TASK settles CANCELLED; a handled item settles HANDLED; a reopen and an abandon settle nothing',
  { skip, timeout: 300_000 }, async () => {
    const stack = await connect();
    try {
      // M-T13: a receipt recorded outside the card retires the candidate and settles its task segment.
      const receiptWorld = await world(stack, 'receipt', 'MAIN');
      const receiptTask = await doneTask(stack, receiptWorld, 'receipt');
      const check = await claimLanding(stack, receiptWorld, 'lease-receipt');
      const receiptLanding = (await subjectOfJob(stack.db, check.jobId)).landing;
      const receipts = new MergeReceiptService(stack.db as unknown as PrismaService);
      await receipts.record(receiptWorld.ownerId, receiptTask.sessionId, {
        result: 'MERGED',
        sourceBranch: receiptTask.branch,
        sourceSha: 'a'.repeat(40),
        targetBranch: 'main',
        targetShaBefore: 'b'.repeat(40),
        targetShaAfter: 'c'.repeat(40),
      } as never, 'AGENT');
      const afterReceipt = await stack.db.projectLanding.findUniqueOrThrow({ where: { id: receiptLanding.id } });
      assert.equal(afterReceipt.settledAs, 'LANDED', 'a MERGED receipt is the segment landing fact');
      assert.ok(afterReceipt.settledAt);

      // ALREADY_MERGED is ALREADY_LANDED.
      const alreadyWorld = await world(stack, 'receipt-already', 'MAIN');
      const alreadyTask = await doneTask(stack, alreadyWorld, 'receipt-already');
      const alreadyCheck = await claimLanding(stack, alreadyWorld, 'lease-receipt-already');
      const alreadyLanding = (await subjectOfJob(stack.db, alreadyCheck.jobId)).landing;
      await receipts.record(alreadyWorld.ownerId, alreadyTask.sessionId, {
        result: 'ALREADY_MERGED',
        sourceBranch: alreadyTask.branch,
        sourceSha: 'a'.repeat(40),
        targetBranch: 'main',
      } as never, 'AGENT');
      assert.equal((await stack.db.projectLanding.findUniqueOrThrow({ where: { id: alreadyLanding.id } })).settledAs,
        'ALREADY_LANDED');

      // MOVE_TASK out of the project settles the source segment CANCELLED.
      const moveWorld = await world(stack, 'move');
      const moveTask = await doneTask(stack, moveWorld, 'move');
      const moveJob = await claimLanding(stack, moveWorld, 'lease-move', 'LAND_TASK');
      assert.equal((await report(stack, moveWorld, moveJob, RED)).accepted, true);
      const moveSegment = await stack.db.projectLanding.findFirstOrThrow({
        where: { taskId: moveTask.taskId, settledAt: null },
      });
      const target = randomUUID();
      const targetCoordinator = randomUUID();
      await stack.db.session.create({
        data: {
          id: targetCoordinator, ownerId: moveWorld.ownerId, creatorId: moveWorld.ownerId,
          workspaceId: moveWorld.workspaceId, assignedRunnerId: moveWorld.runnerId,
          title: 'target coordinator', prompt: 'target coordinator', provider: 'claude',
          turnState: null, dispatchOrigin: SessionDispatchOrigin.USER,
        },
      });
      await stack.db.project.create({
        data: {
          id: target, ownerId: moveWorld.ownerId, title: 'target', goal: 'take the task',
          coordinatorWorkspaceId: moveWorld.workspaceId,
          coordinatorSessionId: targetCoordinator,
        },
      });
      await stack.db.projectRuntime.upsert({ where: { projectId: target }, create: { projectId: target }, update: {} });
      const asked = await stack.tasks.update(moveWorld.ownerId, moveTask.taskId, {
        projectId: target, handoff: { reason: 'it serves the target project' },
      } as never, targetCoordinator).then(() => null, (error: unknown) => error as { getResponse(): { handoffId?: string; code?: string } });
      assert.equal(asked?.getResponse().code, 'CROSS_PROJECT_APPROVAL_REQUIRED');
      await stack.handoffs.decide(
        moveWorld.ownerId, moveWorld.ownerId, asked!.getResponse().handoffId!, 'APPROVE', new Date(), { kind: 'LOGIN' },
      );
      const movedSegment = await stack.db.projectLanding.findUniqueOrThrow({ where: { id: moveSegment.id } });
      assert.equal(movedSegment.settledAs, 'CANCELLED', 'a MOVE_TASK out of the project settles CANCELLED');
      assert.ok(movedSegment.settledAt);

      // A handled item (the fix-task path) settles HANDLED when nothing landed and nothing moves.
      const fixWorld = await world(stack, 'fix');
      // (a) The owner closes the item by hand, a door to the coordinator's or the owner's item, so W4 is false on
      // purpose: a person ended the work session.
      const fixTask = await doneTask(stack, fixWorld, 'fix', { personEndsWorkSession: true });
      const fixJob = await claimLanding(stack, fixWorld, 'lease-fix');
      await assertW4False(stack.db, fixJob.jobId);
      assert.equal((await report(stack, fixWorld, fixJob, RED)).accepted, true);
      const fixSegment = (await subjectOfJob(stack.db, fixJob.jobId)).landing;
      const item = await stack.db.projectOpenItem.findFirstOrThrow({
        where: { taskId: fixTask.taskId, state: 'OPEN' },
        select: { id: true },
      });
      await stack.openItems.resolveOpenItem(
        fixWorld.ownerId, fixWorld.projectId, item.id,
        { note: 'a fix task now carries the remaining work' }, { kind: 'OWNER' },
      );
      const handled = await stack.db.projectLanding.findUniqueOrThrow({ where: { id: fixSegment.id } });
      assert.equal(handled.settledAs, 'HANDLED');
      assert.ok(handled.settledAt);

      // A reopen settles nothing.
      const reopenWorld = await world(stack, 'reopen');
      const reopenTask = await doneTask(stack, reopenWorld, 'reopen');
      await claimLanding(stack, reopenWorld, 'lease-reopen');
      const reopenSegment = await stack.db.projectLanding.findFirstOrThrow({
        where: { taskId: reopenTask.taskId, settledAt: null },
      });
      await stack.tasks.update(reopenWorld.ownerId, reopenTask.taskId, { status: 'OPEN', supersededByTaskId: null, terminalReason: null } as never);
      assert.equal((await stack.db.projectLanding.findUniqueOrThrow({ where: { id: reopenSegment.id } })).settledAt, null,
        'a reopen is not a settlement fact');

      // An abandon settles nothing either: the ERROR result is not a landing or a cancellation fact.
      const abandonWorld = await world(stack, 'abandon');
      const abandonTask = await doneTask(stack, abandonWorld, 'abandon');
      const abandonJob = await claimLanding(stack, abandonWorld, 'lease-abandon');
      const abandonSegment = (await subjectOfJob(stack.db, abandonJob.jobId)).landing;
      await stack.db.projectIntegrationJob.update({
        where: { id: abandonJob.jobId },
        data: { heartbeatAt: new Date(Date.now() - 20 * 60_000) },
      });
      await stack.jobs.abandon({
        jobId: abandonJob.jobId,
        projectId: abandonWorld.projectId,
        ownerId: abandonWorld.ownerId,
        by: 'owner',
      });
      assert.equal((await stack.db.projectLanding.findUniqueOrThrow({ where: { id: abandonSegment.id } })).settledAt, null,
        'abandoning an attempt does not settle its segment');
      assert.equal(await taskStatus(stack.db, abandonTask.taskId), TaskStatus.DONE);
    } finally {
      await stack.db.$disconnect();
    }
  });

/** The sentence an HttpException answers with, whichever shape its body has. */
function messageOf(error: BadRequestException): string {
  const body = error.getResponse() as string | { message?: unknown };
  return typeof body === 'string' ? body : String(body?.message ?? '');
}

test('a session or a task cannot be created on the reserved orbit provider', { skip, timeout: 120_000 }, async () => {
  const stack = await connect();
  try {
    const w = await world(stack, 'orbit-reserved');
    for (const role of ['USER', 'ADMIN']) {
      // An admin's provider scope includes shared (owner_id NULL) rows, which is exactly the row the
      // migration parks on this slug; the refusal must come from the reserved value, not the row.
      await stack.db.user.update({ where: { id: w.ownerId }, data: { role: role as never } });
      await assert.rejects(
        stack.sessions.create(w.ownerId, {
          prompt: 'hello', title: `on orbit ${role}`, workspaceId: w.workspaceId, provider: 'orbit',
        }),
        (error: unknown) => error instanceof BadRequestException
          && messageOf(error).includes('provider not available: "orbit"'),
        `a ${role} must not create a session on the platform provider`,
      );
      await assert.rejects(
        stack.tasks.create(w.ownerId, {
          title: `pinned to orbit ${role}`,
          assigneeId: w.workspaceId,
          projectId: w.projectId,
          acceptanceCommand: 'exit 0',
          acceptanceExpectedExitCode: 0,
          provider: 'orbit',
        } as never),
        (error: unknown) => error instanceof BadRequestException
          && messageOf(error).includes('provider not available'),
        `a ${role} must not pin a task to the platform provider`,
      );
      assert.equal(await stack.db.session.count({ where: { title: `on orbit ${role}` } }), 0);
      assert.equal(await stack.db.task.count({ where: { title: `pinned to orbit ${role}` } }), 0);
    }
  } finally {
    await stack.db.$disconnect();
  }
});

// ── the derived label ───────────────────────────────────────────────────────────────────────────

test('a source work session reads the newest generation and its subject as sourceLanding', { skip, timeout: 180_000 }, async () => {
  const stack = await connect();
  try {
    const w = await world(stack, 'label');
    const task = await doneTask(stack, w, 'label');
    const job = await claimLanding(stack, w, 'lease-label');
    const { landing } = await subjectOfJob(stack.db, job.jobId);

    const detail = await stack.sessions.get(w.ownerId, task.sessionId);
    assert.equal(detail.sessionKind, 'CONVERSATION');
    // The step the attempt last reported (`phase`) rides along: the label says "Landing · checking"
    // from it, and a claim that has not reported yet sends null.
    const stored = await stack.db.projectIntegrationJob.findUniqueOrThrow({
      where: { id: job.jobId }, select: { phase: true },
    });
    assert.deepEqual(detail.sourceLanding, {
      landingSessionId: landing.sessionId,
      subject: 'TASK',
      state: 'RUNNING',
      phase: stored.phase,
      settledAs: null,
      targetRef: job.targetRef,
    });

    assert.equal((await report(stack, w, job, LANDED)).accepted, true);
    // The landing's aftermath offers the project branch toward main, and that check names this same
    // source session: it is now the NEWEST generation, which is what the field reads.
    const settled = await stack.sessions.get(w.ownerId, task.sessionId);
    assert.equal(settled.sourceLanding?.subject, 'PROMOTION');
    assert.equal(settled.sourceLanding?.state, 'QUEUED');
    assert.equal(settled.sourceLanding?.settledAs, null);

    const other = await stack.sessions.get(w.ownerId, w.coordinatorSessionId);
    assert.equal(other.sourceLanding, null, 'a conversation that produced no landing work answers null');
  } finally {
    await stack.db.$disconnect();
  }
});

test('readSourceLanding excludes Agent-First Landing CANDIDATE jobs and returns null for subject CANDIDATE', { skip, timeout: 180_000 }, async () => {
  const stack = await connect();
  try {
    const w = await world(stack, 'candidate-source-landing');
    const codebase = await stack.db.projectCodebase.findFirstOrThrow({
      where: { projectId: w.projectId },
      select: { id: true, integrationRef: true, upstreamRef: true },
    });
    const candidateLanding = await stack.db.$transaction((tx) =>
      openCandidateLanding(tx, {
        ownerId: w.ownerId,
        projectId: w.projectId,
        codebaseId: codebase.id,
      }),
    );

    const candidateJobs: ReadonlyArray<{ kind: 'PREPARE_CANDIDATE' | 'LANDING_STEP_SHELL' | 'LAND_CANDIDATE'; state: string }> = [
      { kind: 'PREPARE_CANDIDATE', state: 'READY' },
      { kind: 'LANDING_STEP_SHELL', state: 'RUNNING' },
      { kind: 'LAND_CANDIDATE', state: 'QUEUED' },
    ];
    for (const { kind, state } of candidateJobs) {
      const jobId = randomUUID();
      await stack.db.projectIntegrationJob.create({
        data: {
          id: jobId,
          projectId: w.projectId,
          ownerId: w.ownerId,
          codebaseId: codebase.id,
          sessionId: w.coordinatorSessionId,
          landingId: candidateLanding.id,
          kind,
          state,
          serialKey: `fixture:candidate:${jobId}`,
          targetRef: codebase.upstreamRef,
          upstreamRef: codebase.upstreamRef,
          sourceRef: codebase.integrationRef,
          idempotencyKey: `fixture:candidate:${jobId}`,
        },
      });
      const detail = await stack.sessions.get(w.ownerId, w.coordinatorSessionId);
      assert.equal(
        detail.sourceLanding,
        null,
        `${kind} (${state}) linked to a CANDIDATE landing must not populate sourceLanding`,
      );
    }

    // Defense-in-depth: even if a non-candidate job kind somehow points to a CANDIDATE subject,
    // readSourceLanding still returns null.
    const defensiveJobId = randomUUID();
    await stack.db.projectIntegrationJob.create({
      data: {
        id: defensiveJobId,
        projectId: w.projectId,
        ownerId: w.ownerId,
        codebaseId: codebase.id,
        sessionId: w.coordinatorSessionId,
        landingId: candidateLanding.id,
        kind: 'CHECK_PROMOTION',
        state: 'RUNNING',
        serialKey: `fixture:candidate-defense:${defensiveJobId}`,
        targetRef: codebase.upstreamRef,
        upstreamRef: codebase.upstreamRef,
        sourceRef: codebase.integrationRef,
        idempotencyKey: `fixture:candidate-defense:${defensiveJobId}`,
      },
    });
    const defenseDetail = await stack.sessions.get(w.ownerId, w.coordinatorSessionId);
    assert.equal(
      defenseDetail.sourceLanding,
      null,
      'a ProjectLanding with subject CANDIDATE must always answer null for sourceLanding',
    );
  } finally {
    await stack.db.$disconnect();
  }
});

// ── the doors' own facts ───────────────────────────────────────────────────────────────────────

test('the landing view carries the queue’s Retry fact and J-T4’s push boundary for its attempt',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'doors');
      await doneTask(stack, w, 'doors');
      const job = await claimLanding(stack, w, 'lease-doors');
      const { landing } = await subjectOfJob(stack.db, job.jobId);

      // A claim inside its reporting window is not retried, and its first phase is nowhere near
      // the push. The page reads both as the server's answers.
      const fresh = await stack.sessions.get(w.ownerId, landing.sessionId);
      assert.equal(fresh.sessionKind, 'LANDING');
      assert.equal(fresh.landing.currentAttempt.retryable, false,
        'a claim inside its window is not one the owner’s Retry takes');
      assert.equal(fresh.landing.currentAttempt.pushBoundaryPassed, false);

      // A v2 claim that recorded its synchronous PUSH report is past J-T4's boundary, and the
      // view says so — the same row fact the stop and cancel doors read.
      await stack.db.projectIntegrationJob.update({
        where: { id: job.jobId },
        data: {
          progressProtocol: 'v2',
          pushReportedGeneration: BigInt(job.claimGeneration),
        },
      });
      const pushed = await stack.sessions.get(w.ownerId, landing.sessionId);
      assert.equal(pushed.landing.currentAttempt.pushBoundaryPassed, true,
        'the push boundary is push_reported_generation = claim_generation');

      // Silent past its lease: the timeout the Retry door takes. `retryable` is the in-flight
      // row's own answer (a timed-out LAND_TASK), not the page's reading of `timedOut`.
      await stack.db.projectIntegrationJob.update({
        where: { id: job.jobId },
        data: { heartbeatAt: new Date(Date.now() - 11 * 60_000) },
      });
      const silent = await stack.sessions.get(w.ownerId, landing.sessionId);
      assert.equal(silent.landing.currentAttempt.timedOut, true);
      assert.equal(silent.landing.currentAttempt.retryable, true);
    } finally {
      await stack.db.$disconnect();
    }
  });

// ── the todo list ────────────────────────────────────────────────────────────────────────────────

/** A task landing whose first claim reported a red check: the subject, its LANDING session, and
 *  the INTEGRATION_CHECK_FAILED the result transaction opened about the task and the job — the coordinator's item, W4
 *  false on purpose (a person ended the work session), which is what the todo cases below are about. */
async function redLanding(stack: Stack, label: string) {
  const w = await world(stack, label);
  const task = await doneTask(stack, w, label, { personEndsWorkSession: true });
  const job = await claimLanding(stack, w, `lease-${label}`, 'LAND_TASK');
  await assertW4False(stack.db, job.jobId);
  const { landing } = await subjectOfJob(stack.db, job.jobId);
  assert.equal((await report(stack, w, job, RED)).accepted, true);
  const failed = await stack.db.projectOpenItem.findFirstOrThrow({
    where: { taskId: task.taskId, state: 'OPEN', kind: 'INTEGRATION_CHECK_FAILED' },
    select: { id: true },
  });
  return { w, task, job, landing, failedId: failed.id };
}

/** The landing view's todos as `[id, kind, state]`, through `GET /sessions/:id`'s reader. */
async function todosOf(stack: Stack, w: World, landingSessionId: string) {
  const view = await stack.sessions.get(w.ownerId, landingSessionId);
  assert.equal(view.sessionKind, 'LANDING');
  return (view.landing.todos as Array<{ id: string; kind: string; state: string }>)
    .map((todo) => [todo.id, todo.kind, todo.state]);
}

/** The LANDING row's own `landing.state`, through the list row reader the sessions page draws from
 *  (`listRowsByIds` is `list`'s query and mapping): what the page's todos are held against. */
async function rowStateOf(stack: Stack, w: World, landingSessionId: string) {
  const [row] = await stack.sessions.listRowsByIds(w.ownerId, [landingSessionId]);
  assert.ok(row, 'the LANDING row is listed');
  return (row as { landing?: { state: string } }).landing?.state;
}

test('the landing’s todos list its owed INTEGRATION_* item and not another kind about the same task',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      // (a) The landing's todos are the owner's view of a coordinator's item: redLanding makes W4 false on purpose.
      const { w, task, job, landing, failedId } = await redLanding(stack, 'todos-kind');
      await stack.openItems.deliverForItems([failedId]);
      for (const status of [RunStatus.FAILED, RunStatus.PENDING, RunStatus.RUNNING]) {
        // A FAILED coordinator still takes the turn only with an auto-retry pending.
        const retryAt = status === RunStatus.FAILED ? new Date(Date.now() + 60 * 60_000) : null;
        await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: {
          turnState: turnStateOfWord(status), retryAt,
          finishedAt: status === RunStatus.FAILED ? new Date() : null,
          lastTurnOutcome: status === RunStatus.FAILED ? 'FAILED' : null,
        } });
        assert.deepEqual(await todosOf(stack, w, landing.sessionId), [],
          `${status}: an unread coordinator item is not an owner-facing landing todo`);
        assert.equal(await rowStateOf(stack, w, landing.sessionId), 'IN_FLIGHT',
          `${status}: the unread item does not mark the landing as awaiting a decision`);
      }
      // Down with no retry coming, the coordinator never reads it: the owner sees it on the landing.
      await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date(), retryAt: null } });
      assert.deepEqual(await todosOf(stack, w, landing.sessionId), [[failedId, 'INTEGRATION_CHECK_FAILED', 'OPEN']],
        'an item its coordinator cannot take is an owner-facing landing todo');
      await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: { turnState: null, finishedAt: null} });
      await receiveOpenItem(stack.db, failedId);


      // Another kind about the same task and the same job, and owed (a delivery review of a DONE
      // task is): the landing is not where it is answered, so it is not one of its todos.
      const review = await stack.db.projectOpenItem.create({
        data: {
          projectId: w.projectId, ownerId: w.ownerId, kind: 'DELIVERY_REVIEW', state: 'OPEN',
          assignee: 'COORDINATOR', assigneeReason: 'DEFAULT', taskId: task.taskId,
          integrationJobId: job.jobId, dedupeKey: `todos-review:${randomUUID()}`,
          title: 'Review the delivery', payload: {},
          waitingSince: new Date(Date.now() - 60_000), assignedAt: new Date(Date.now() - 60_000),
        },
        select: { id: true },
      });

      // The positive control: the red check's own item is listed, and only it.
      assert.deepEqual(
        await todosOf(stack, w, landing.sessionId),
        [[failedId, 'INTEGRATION_CHECK_FAILED', 'OPEN']],
        'only the integration item is a todo; the delivery review about the same task is not',
      );
      assert.equal(await rowStateOf(stack, w, landing.sessionId), 'AWAITING_DECISION',
        'the row counts the todo the page lists');
      assert.equal(
        (await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: review.id }, select: { state: true } })).state,
        'OPEN',
        'the delivery review is still OPEN: its kind alone keeps it off the page',
      );
    } finally {
      await stack.db.$disconnect();
    }
  });

test('an INTEGRATION_* item still OPEN but owed by nobody is not one of the landing’s todos',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      // (a) The landing's todos are the owner's view of a coordinator's item: redLanding makes W4 false on purpose.
      const { w, task, landing, failedId } = await redLanding(stack, 'todos-owed');
      await stack.openItems.deliverForItems([failedId]);
      await receiveOpenItem(stack.db, failedId);
      assert.deepEqual(
        await todosOf(stack, w, landing.sessionId),
        [[failedId, 'INTEGRATION_CHECK_FAILED', 'OPEN']],
        'while the task stands, its integration item is owed and listed',
      );
      assert.equal(await rowStateOf(stack, w, landing.sessionId), 'AWAITING_DECISION',
        'and the row counts it');

      // The task goes away by a write that misses the item's closing edge (the 2026-10-02 shape: a
      // door that forgets its edge). The integration item still reads OPEN, but a cancelled task's
      // landing is owed by nobody (`openItemOwed`) and the session row's AWAITING_DECISION does not
      // count it, so neither does the page.
      await stack.db.task.update({ where: { id: task.taskId }, data: { status: TaskStatus.CANCELLED } });
      assert.equal(
        (await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: failedId }, select: { state: true } })).state,
        'OPEN',
      );
      assert.deepEqual(
        await todosOf(stack, w, landing.sessionId),
        [],
        'an OPEN integration item owed by nobody is not a todo',
      );
      assert.equal(await rowStateOf(stack, w, landing.sessionId), 'IN_FLIGHT',
        'nor does the row count it: the segment is no longer awaiting a decision');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('an owed INTEGRATION_* item about the round’s candidate is a todo though its job predates the landing',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'todos-legacy');
      await doneTask(stack, w, 'todos-legacy');
      assert.equal((await report(stack, w, await claimLanding(stack, w, 'lease-legacy', 'LAND_TASK'), LANDED)).accepted, true);
      const check = await claimLanding(stack, w, 'lease-legacy-check', 'CHECK_PROMOTION');
      const { job: checkJob, landing: round } = await subjectOfJob(stack.db, check.jobId);
      assert.equal(round.subject, 'PROMOTION');
      assert.ok(round.promotionId, 'the round names the candidate it opened with');
      assert.equal(checkJob.promotionId, round.promotionId);
      // The control: nothing is owed yet, so the page lists nothing and the row is in flight.
      assert.deepEqual(await todosOf(stack, w, round.sessionId), []);
      assert.equal(await rowStateOf(stack, w, round.sessionId), 'IN_FLIGHT');

      // A red check of the same candidate queued before 0436, so its `landing_id` is NULL, and the
      // INTEGRATION_CHECK_FAILED it left OPEN. Both rows are inserted directly on purpose: such a
      // job was queued by a tree from before the column, which no door here is, and it is the one
      // shape the candidate tier exists for. The item names no task, so only the candidate can tie
      // it to the round.
      const codebase = await stack.db.projectCodebase.findFirstOrThrow({
        where: { projectId: w.projectId }, select: { id: true, integrationRef: true, upstreamRef: true },
      });
      const legacyJobId = randomUUID();
      await stack.db.projectIntegrationJob.create({
        data: {
          id: legacyJobId,
          projectId: w.projectId,
          ownerId: w.ownerId,
          codebaseId: codebase.id,
          kind: 'CHECK_PROMOTION',
          promotionId: round.promotionId,
          landingId: null,
          serialKey: `fixture:legacy:${legacyJobId}`,
          targetRef: codebase.upstreamRef,
          upstreamRef: codebase.upstreamRef,
          sourceRef: codebase.integrationRef,
          state: 'CHECK_FAILED',
          finishedAt: new Date(Date.now() - 120_000),
          idempotencyKey: `fixture:legacy:${legacyJobId}`,
          createdAt: new Date(Date.now() - 180_000),
        },
      });
      const legacy = await stack.db.projectOpenItem.create({
        data: {
          projectId: w.projectId, ownerId: w.ownerId, kind: 'INTEGRATION_CHECK_FAILED', state: 'OPEN',
          assignee: 'COORDINATOR', assigneeReason: 'DEFAULT', promotionId: round.promotionId,
          integrationJobId: legacyJobId, dedupeKey: `todos-legacy:${randomUUID()}`,
          title: 'The merge check failed', payload: {},
          waitingSince: new Date(Date.now() - 120_000), assignedAt: new Date(Date.now() - 120_000),
        },
        select: { id: true },
      });
      await stack.openItems.deliverForItems([legacy.id]);
      await receiveOpenItem(stack.db, legacy.id);
      assert.equal(
        await stack.db.projectIntegrationJob.count({ where: { id: legacyJobId, landingId: round.id } }),
        0,
        'the item\'s job is not one of this landing\'s, so the job tier cannot find it',
      );

      assert.equal(await rowStateOf(stack, w, round.sessionId), 'AWAITING_DECISION',
        'the row counts the candidate\'s owed item');
      assert.deepEqual(
        await todosOf(stack, w, round.sessionId),
        [[legacy.id, 'INTEGRATION_CHECK_FAILED', 'OPEN']],
        'the page lists the item the row counts',
      );
    } finally {
      await stack.db.$disconnect();
    }
  });
