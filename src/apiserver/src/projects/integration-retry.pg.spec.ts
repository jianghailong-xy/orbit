import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { readTaskIntegrationViews } from './project-task-integration';
import { asLegacyMainSyncItem } from '../test-support/legacy-main-sync';
import { openItemMessage } from './project-open-item';
import { seedPromotionRequest } from '../test-support/promotion-request';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  Prisma,
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { Client } from 'pg';

import { receiveOpenItem } from '../test-support/open-item-delivery';
import {
  IntegrationJobCommand,
  IntegrationJobResultRequest,
  IntegrationCheckResult,
  RunEventType,
  RunStatus as SharedRunStatus,
  TaskStatus as DeclaredTaskStatus,
  uuidToBase62,
} from '@orbit/shared';
import { HttpException } from '@nestjs/common';

import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { landingFailureClass } from './project-integration-job';
import { IntegrationJobRefused, IntegrationJobRelay } from '../runner-api/integration-job-relay';
import { RunnerApiController } from '../runner-api/runner-api.controller';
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
import { INTEGRATION_JOB_CLAIM, PROMOTION_AUTOMATIC_LAND, shortBranchName } from './project-integration-job';
import { escalatesAt, ProjectOpenItemEscalationService } from './open-item-escalation.service';
import { configureProjectIntegration } from './project-integration-line';
import { ProjectOpenItemService } from './project-open-item.service';
import { ProjectIntegrationRetryController } from './project-integration-retry.controller';
import { mainSyncMovedMessage } from './project-integration-retry';
import { ProjectPromotionService } from './project-promotion.service';
import { ProjectTasksSettledProducer } from './project-tasks-settled.producer';
import { TaskExceptionInputProducer } from './task-exception-input.producer';
import { WakeDispositionService } from './wake-disposition.service';
import '../test-support/dequeue-under-lease';
import { settleDeliveredIdentityAfterFinish } from './project-integration-job';

/**
 * `integration_retry` (docs/project-integration-line-contract.md §2.3 J-T1b): a project's coordinator
 * runs a DONE task's failed landing again, with a reason, and gets exactly one new generation.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/integration-retry.pg.spec.ts
 *
 * WHAT IT REPRODUCES. On 2026-10-01 project 34Y7My8sqhKLWtmCQYv1l had three DONE tasks whose only
 * landing (generation 1) had ended CHECK_FAILED, nothing in flight, and the coordinator's items about
 * two of them already closed by hand: `task_start` only ran the task again, nothing could queue the
 * landing again, and the tasks downstream waited for ever. Every case below starts from that state —
 * a DONE task whose landing really was queued by its DONE, claimed off the heartbeat and reported
 * failed by the runner's own route — and goes on through the product's doors: the retry door the
 * runner route calls, the heartbeat that hands the new generation out, and the result route that
 * lands it or fails it again.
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
}

/** The production wiring over one client, with the real completion-input router behind task writes. */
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
  const ownerRetry = new ProjectIntegrationRetryController(openItems);
  const push = new Proxy({}, { get: () => async () => undefined }) as never;
  // The result route as production wires it, down to the promotion service its aftermath asks to
  // consider the project branch for main (§3.4 M-F1) — which is what "the landing goes on to the
  // merge check" is made of.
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
  return { db, sessions, tasks, api, jobs, openItems, ownerRetry, promotions: new ProjectPromotionService(prisma) };
}

interface World {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  projectId: string;
  coordinatorSessionId: string;
}

/**
 * One project integrating on a branch of its own (§1.2), with the conversation it is coordinated
 * from parked between turns. `coordinated: false` binds no coordinator conversation (the session is
 * opened all the same, and nothing names it), so a failed landing is the owner's from birth.
 */
async function world(stack: Stack, label: string, coordinated = true): Promise<World> {
  const db = stack.db;
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@retry.invalid`, name: label, passwordHash: 'x' },
  });
  await db.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `${label}-runner`,
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: [],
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
      coordinatorSessionId: coordinated ? coordinatorSessionId : null,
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

/** Name the world's conversation as the project's coordinator: one opened after the fact. */
async function bindCoordinator(stack: Stack, w: World): Promise<void> {
  await stack.db.project.update({ where: { id: w.projectId }, data: { coordinatorSessionId: w.coordinatorSessionId } });
}

interface Attempt {
  taskId: string;
  title: string;
  sessionId: string;
  turnId: string;
  branch: string;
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

/** The engine's reply to a turn it ran, up the door the runner posts its transcript to. */
async function answerTurn(stack: Stack, w: World, sessionId: string, turnId: string, text: string) {
  const last = await stack.db.runEvent.aggregate({ where: { sessionId }, _max: { seq: true } });
  await stack.api.events({ id: w.runnerId }, sessionId, {
    events: [{
      seq: (last._max.seq ?? 0) + 1,
      type: RunEventType.ASSISTANT,
      ts: new Date().toISOString(),
      turnId,
      payload: { text },
    }],
  });
}

/**
 * One code task carried to DONE through its own acceptance command — which queues its landing in the
 * same transaction (§2.3 J-T1a) — with the work session finished, as the runner leaves it.
 */
async function doneTask(
  stack: Stack,
  w: World,
  label: string,
  /** False for work that took no worktree: a DONE that has no branch to hand the line. */
  worktree = true,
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
      ...(worktree ? { branch, isolationStatus: 'worktree', baseSha: 'b'.repeat(40) } : {}),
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
  await answerTurn(stack, w, sessionId, turnId, 'the work is on the branch');
  await stack.api.turnComplete({ id: w.runnerId }, sessionId, {
    turnId,
    status: SharedRunStatus.SUCCEEDED,
  });
  const acceptance = await dequeue(stack, sessionId, w.runnerId);
  assert.equal(acceptance?.taskAcceptance, true, 'the acceptance command was queued for this task');
  // W4 false on purpose (§12.3 condition 1): every case in this file is about the coordinator's and the
  // owner's doors to a failed landing, so its failure must go to the coordinator as before revision 42.
  // A person ends the work session while its acceptance command runs; the command passes and writes DONE,
  // but the session ended with `end_reason = 'ended'`, not with its task's DONE, so it is never handed the
  // failure. Left to its DONE's own end (`task_done`), the failure would be the session's (W-T1 — the
  // landing-fix specs' cases).
  await stack.sessions.end(w.ownerId, sessionId);
  await stack.api.turnComplete({ id: w.runnerId }, sessionId, {
    turnId: acceptance!.turnId,
    status: SharedRunStatus.SUCCEEDED,
    subtype: 'shell',
    shellExitCode: 0,
    shellOutput: '',
  });
  assert.equal(await taskStatus(stack.db, declared.id), TaskStatus.DONE, 'the acceptance command agreed');
  assert.equal(
    (await stack.db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { endReason: true } })).endReason,
    'ended', 'CONTROL: the work session is one a person ended, which W4 does not hand a failure',
  );
  // The runner commits the worktree when it FINISHES the session (SR13), and a landing is not handed
  // over before that (J-T1a): what the queue reads is the finish and where HEAD ended.
  await stack.db.$transaction(async (tx) => {
    // The finish settles the DONE's delivered identity in the transaction that writes it, as every
    // finish door does — and decides the route a DONE written while this work moved left to it
    // (§10.5 O-L4 3, §12.15 P-M1).
    const finished = await tx.session.update({
      where: { id: sessionId },
      data: worktree
        ? { turnState: null, finishedAt: new Date(), worktreeBranch: branch, worktreeDirty: false }
        : { turnState: null, finishedAt: new Date() },
      select: { id: true, ownerId: true, taskId: true, startsTaskWork: true },
    });
    await settleDeliveredIdentityAfterFinish(tx, finished);
  });
  return { taskId: declared.id, title, sessionId, turnId, branch };
}

/** The runner asking for work, as its heartbeat does. */
function claim(
  stack: Stack,
  w: World,
  lease: string,
  extraCapabilities: string[] = [],
): Promise<IntegrationJobCommand[]> {
  return stack.jobs.dispatch({
    runnerId: w.runnerId,
    leaseOwner: lease,
    draining: false,
    capabilities: [INTEGRATION_JOB_CLAIM, ...extraCapabilities],
  });
}

type Failure = Omit<IntegrationJobResultRequest, 'claimGeneration' | 'leaseOwner'>;

/** The result a runner posts, over the route it posts it on. */
async function report(stack: Stack, w: World, job: IntegrationJobCommand, result: Failure) {
  if (job.kind === 'LAND_TASK') await seedPromotionRequest(stack.db, w.projectId);
  return stack.api.integrationJobResult({ id: w.runnerId }, job.jobId, {
    claimGeneration: job.claimGeneration,
    leaseOwner: job.leaseOwner,
    ...result,
  });
}

const RED_MERGE_CHECK: Failure = {
  state: 'CHECK_FAILED',
  phase: 'CHECK',
  sourceSha: 'a'.repeat(40),
  targetShaBefore: 'c'.repeat(40),
  testedSha: 'd'.repeat(40),
  testedTreeSha: 'e'.repeat(40),
  checks: [{
    name: 'MERGE_CHECK',
    command: 'npm test && go test ./...',
    expectedExitCode: 0,
    exitCode: 1,
    timedOut: false,
    durationMs: 1_609_148,
    outputTail: '--- FAIL: TestRealClaudeAcceptsASetModel (1.45s)\nFAIL\torbit\t551.473s',
  }],
};

const GREEN_MERGE_CHECK: IntegrationCheckResult = {
  name: 'MERGE_CHECK',
  command: 'npm test',
  expectedExitCode: 0,
  exitCode: 0,
  timedOut: false,
  durationMs: 1,
  outputTail: 'ok\n',
};

const TIMED_OUT_CHECK: Failure = {
  ...RED_MERGE_CHECK,
  checks: [{
    name: 'TASK_ACCEPTANCE',
    command: 'npm test && go test ./...',
    expectedExitCode: 0,
    exitCode: null,
    timedOut: true,
    durationMs: 3_600_000,
    outputTail: 'ok  \torbit/cmd/x\t0.1s',
  }],
};

const MACHINERY_ERROR: Failure = {
  state: 'ERROR',
  phase: 'PUSH',
  sourceSha: 'a'.repeat(40),
  targetShaBefore: 'c'.repeat(40),
  errorCode: 'PUSH_REJECTED',
  errorDetail: { reason: 'the remote refused a non-fast-forward push' },
};

const CONFLICTED: Failure = {
  state: 'CONFLICT',
  phase: 'REBASE',
  sourceSha: 'a'.repeat(40),
  targetShaBefore: 'c'.repeat(40),
  conflicts: ['src/apiserver/src/tasks/task-judgment-data-preserved.spec.ts'],
};

/** What a runner reports for a job that landed: one tree tested and landed, as J2 demands. */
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

/** A DONE task whose first landing the runner reported as failed in the given way. */
async function failedLanding(
  stack: Stack,
  w: World,
  label: string,
  failure: Failure = RED_MERGE_CHECK,
): Promise<{ task: Attempt; job: IntegrationJobCommand }> {
  const task = await doneTask(stack, w, label);
  const claimed = await claim(stack, w, `lease-${label}`);
  assert.equal(claimed.length, 1, `the DONE queued no landing — ${await jobsOf(stack.db, task.taskId)}`);
  const answer = await report(stack, w, claimed[0]!, failure);
  assert.equal(answer.accepted, true);
  return { task, job: claimed[0]! };
}

/** A project-branch candidate whose first CHECK_PROMOTION ended in a red check. */
async function failedPromotion(
  stack: Stack,
  w: World,
  label: string,
): Promise<{ promotionId: string; check: IntegrationJobCommand }> {
  const task = await doneTask(stack, w, label);
  const [landing] = await claim(stack, w, `lease-${label}-landing`);
  assert.ok(landing, 'the task landing was queued');
  const landed = await report(stack, w, landing!, LANDED);
  assert.equal(landed.accepted, true, 'the task landed on the project branch');
  const [check] = await claim(stack, w, `lease-${label}-check`);
  assert.equal(check?.kind, 'CHECK_PROMOTION', 'the landing queued a promotion check');
  const blocked = await report(stack, w, check!, {
    ...RED_MERGE_CHECK,
    sourceSha: 'd'.repeat(40),
    targetShaBefore: 'f'.repeat(40),
    upstreamSha: 'f'.repeat(40),
    testedSha: '2'.repeat(40),
    testedTreeSha: '3'.repeat(40),
  });
  assert.equal(blocked.accepted, true, 'the check failure blocked the candidate');
  const promotion = await stack.db.projectPromotion.findFirstOrThrow({
    where: { projectId: w.projectId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, state: true },
  });
  assert.equal(promotion.state, 'BLOCKED');
  return { promotionId: promotion.id, check: check! };
}

interface JobRow {
  id: string;
  generation: number;
  state: string;
  sourceRef: string;
  sessionId: string | null;
  retryOfJobId: string | null;
  retryFailureClass: string | null;
  retryReason: string | null;
  retryRequestedBySessionId: string | null;
  retryRequestedByUserId: string | null;
}

/** Every LAND_TASK of this task, oldest generation first. */
function landings(db: PrismaClient, taskId: string): Promise<JobRow[]> {
  return db.projectIntegrationJob.findMany({
    where: { taskId, kind: 'LAND_TASK' },
    orderBy: [{ generation: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      generation: true,
      state: true,
      sourceRef: true,
      sessionId: true,
      retryOfJobId: true,
      retryFailureClass: true,
      retryReason: true,
      retryRequestedBySessionId: true,
      retryRequestedByUserId: true,
    },
  });
}

async function jobsOf(db: PrismaClient, taskId: string): Promise<string> {
  return `landings: ${JSON.stringify((await landings(db, taskId)).map((job) => [job.generation, job.state]))}`;
}

async function taskStatus(db: PrismaClient, taskId: string): Promise<TaskStatus> {
  return (await db.task.findUniqueOrThrow({ where: { id: taskId }, select: { status: true } })).status;
}

interface ItemRow {
  id: string;
  kind: string;
  state: string;
  assignee: string;
  assigneeReason: string;
  integrationJobId: string | null;
  handlingJobId: string | null;
  handlingSessionId: string | null;
  handlingUserId: string | null;
  handlingReason: string | null;
  payload: {
    failureClass?: string;
    generation?: number;
    /** §2.9 LS1: the landing session the attempt belongs to; null when the job had no subject. */
    landingSessionId?: string | null;
    /** The round the failed claim last reported; null when no report measured one. */
    round?: number | null;
    errorDetail?: Record<string, unknown> | null;
    retry?: { retryOfJobId?: string; failureClass?: string; reason?: string; requestedBySessionId?: string; requestedByUserId?: string };
    check?: { name: string; timedOut?: boolean };
  };
  resolution: string | null;
  resolvedBy: string | null;
  resolvedBySessionId: string | null;
  resolvedByUserId: string | null;
  resolutionNote: string | null;
  supersededByItemId: string | null;
}

/** Every item about this task, oldest first. */
function itemsOf(db: PrismaClient, taskId: string): Promise<ItemRow[]> {
  return db.$queryRaw<ItemRow[]>(Prisma.sql`
    SELECT "id", "kind", "state", "assignee", "assignee_reason" AS "assigneeReason",
           "integration_job_id" AS "integrationJobId", "handling_job_id" AS "handlingJobId",
           "handling_session_id" AS "handlingSessionId", "handling_user_id" AS "handlingUserId",
           "handling_reason" AS "handlingReason",
           "payload", "resolution",
           "resolved_by" AS "resolvedBy", "resolved_by_user_id" AS "resolvedByUserId",
           "resolved_by_session_id" AS "resolvedBySessionId",
           "resolution_note" AS "resolutionNote", "superseded_by_item_id" AS "supersededByItemId"
      FROM "project_open_item"
     WHERE "task_id" = ${taskId}::uuid
     ORDER BY "created_at", "id"`);
}

/** The door as the runner route calls it: the acting session is the header's. */
function retry(stack: Stack, w: World, taskId: string, reason: string, sessionId?: string) {
  return stack.openItems.retryIntegration(
    w.ownerId,
    w.projectId,
    taskId,
    { reason },
    sessionId === undefined ? w.coordinatorSessionId : sessionId,
  );
}

/** The owner door as the user controller calls it; unlike the runner door it records a USER id. */
function ownerRetry(stack: Stack, w: World, taskId: string, reason: string) {
  return stack.ownerRetry.retryIntegration(
    { userId: w.ownerId, ownerId: w.ownerId, actorId: w.ownerId, email: `${w.ownerId}@retry.invalid` },
    w.projectId,
    taskId,
    { reason },
  );
}

function ownerPromotionRetry(stack: Stack, w: World, promotionId: string, reason: string) {
  return stack.ownerRetry.retryPromotionCheck(
    { userId: w.ownerId, ownerId: w.ownerId, actorId: w.ownerId, email: `${w.ownerId}@retry.invalid` },
    w.projectId,
    promotionId,
    { reason },
  );
}

/** The coordinator door for a candidate's check, as the runner route calls it. */
function promotionRetry(stack: Stack, w: World, promotionId: string, reason: string, sessionId?: string) {
  return stack.openItems.retryPromotionCheck(
    w.ownerId,
    w.projectId,
    promotionId,
    { reason },
    sessionId === undefined ? w.coordinatorSessionId : sessionId,
  );
}

/** The status and the code a refusal carries. */
async function denied(run: () => Promise<unknown>): Promise<{ status: number; code?: string; message: string }> {
  const thrown = await run().then(() => null, (error: unknown) => error);
  assert.ok(thrown instanceof HttpException, `the door answered instead of refusing: ${JSON.stringify(thrown)}`);
  const body = thrown.getResponse();
  const shaped = typeof body === 'string' ? { message: body } : (body as { code?: string; message?: string });
  return { status: thrown.getStatus(), code: shaped.code, message: shaped.message ?? '' };
}

const REASON = 'the merge check\'s runner-go baseline was repaired; the red was the baseline\'s, not this delivery\'s';

test('Automatic: the coordinator reruns a red landing with a reason — one new generation, the failure class and the reason kept, its item handled but still open',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-red');
      const { task, job } = await failedLanding(stack, w, 'retry-red');
      const [opened] = await itemsOf(stack.db, task.taskId);
      assert.equal(opened?.kind, 'INTEGRATION_CHECK_FAILED');
      assert.equal(opened?.assignee, 'COORDINATOR', 'Automatic hands the failure to the coordinator');
      assert.equal(opened?.payload.failureClass, 'CHECK_FAILED', 'the item is opened classified');
      assert.equal(opened?.payload.generation, 1);

      const retried = await retry(stack, w, task.taskId, `  ${REASON}  `);

      // §2.9 LS6: the answer addresses the landing session the new generation belongs to — the
      // task's open segment, whose id was settled when the subject opened.
      const segment = await stack.db.projectLanding.findFirstOrThrow({
        where: { taskId: task.taskId, subject: 'TASK' },
        select: { sessionId: true },
      });
      assert.equal(retried.landingSessionId, segment.sessionId);

      const rows = await landings(stack.db, task.taskId);
      assert.deepEqual(rows.map((row) => [row.generation, row.state]), [[1, 'CHECK_FAILED'], [2, 'QUEUED']],
        'exactly one new generation, queued behind the failed one');
      const second = rows[1]!;
      assert.equal(retried.jobId, second.id);
      assert.equal(retried.generation, 2);
      assert.equal(retried.taskId, task.taskId);
      assert.equal(retried.retryOfJobId, job.jobId);
      assert.equal(retried.failureClass, 'CHECK_FAILED');
      assert.equal(retried.reason, REASON, 'the reason is kept as given, trimmed');
      assert.equal(retried.sourceRef, `refs/heads/${task.branch}`);
      assert.deepEqual(retried.handlingItemIds, [opened!.id]);
      assert.equal(second.retryOfJobId, job.jobId, 'the new generation names the one it reruns');
      assert.equal(second.retryFailureClass, 'CHECK_FAILED', 'and what that one failed of');
      assert.equal(second.retryReason, REASON, 'and why it was asked for');
      assert.equal(second.retryRequestedBySessionId, w.coordinatorSessionId, 'and who asked');
      assert.equal(second.sessionId, task.sessionId);

      // §4.7 H1: asking for the rerun does not answer the item — the rerun has not landed yet.
      const [after] = await itemsOf(stack.db, task.taskId);
      assert.equal(after?.state, 'OPEN', 'the item about the failed landing stays open while the rerun is in flight');
      assert.equal(after?.resolution, null);
      assert.equal(after?.resolvedBy, null, 'and nobody is recorded as having handled it yet');
      assert.equal(after?.handlingJobId, second.id, 'it names the generation that will answer it');
      assert.equal(after?.handlingSessionId, w.coordinatorSessionId, 'who asked');
      assert.equal(after?.handlingReason, REASON, 'and why');
      assert.equal(after?.integrationJobId, job.jobId, 'and still points at the generation it was about');
      assert.equal(await taskStatus(stack.db, task.taskId), TaskStatus.DONE, 'the task itself is untouched');
      const receipts = await stack.db.sessionMergeReceipt.count({ where: { taskId: task.taskId } });
      assert.equal(receipts, 0, 'nothing claims the work landed before the line says so');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('in flight: a second rerun while the first is queued is refused, and two at once queue one generation',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-dedupe');
      const { task } = await failedLanding(stack, w, 'retry-dedupe');
      const raced = await Promise.allSettled([
        retry(stack, w, task.taskId, 'the baseline was repaired (first press)'),
        retry(stack, w, task.taskId, 'the baseline was repaired (second press)'),
      ]);
      const done = raced.filter((outcome) => outcome.status === 'fulfilled');
      const refused = raced.filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
      assert.equal(done.length, 1, `exactly one of two concurrent reruns goes through — ${await jobsOf(stack.db, task.taskId)}`);
      assert.equal(refused.length, 1);
      const reason = refused[0]!.reason as HttpException;
      assert.ok(reason instanceof HttpException, `the loser was refused, not crashed: ${reason}`);
      assert.equal(reason.getStatus(), 409);
      assert.equal((reason.getResponse() as { code: string }).code, 'INTEGRATION_RETRY_IN_FLIGHT');

      const again = await denied(() => retry(stack, w, task.taskId, 'one more time'));
      assert.equal(again.status, 409);
      assert.equal(again.code, 'INTEGRATION_RETRY_IN_FLIGHT');
      assert.match(again.message, /generation 2 of this task's landing is already QUEUED/);
      assert.deepEqual((await landings(stack.db, task.taskId)).map((row) => [row.generation, row.state]),
        [[1, 'CHECK_FAILED'], [2, 'QUEUED']], 'still one new generation');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('success: the rerun lands on the project branch, answers what was open, and the project branch goes on to its merge check',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-lands');
      const { task } = await failedLanding(stack, w, 'retry-lands');
      const retried = await retry(stack, w, task.taskId, REASON);

      const [handed] = await claim(stack, w, 'lease-retry-lands-2');
      assert.ok(handed, 'the heartbeat hands the rerun out like any landing');
      assert.equal(handed!.jobId, retried.jobId);
      assert.equal(handed!.sourceRef, `refs/heads/${task.branch}`);
      const answer = await report(stack, w, handed!, LANDED);
      assert.equal(answer.accepted, true);

      const rows = await landings(stack.db, task.taskId);
      assert.deepEqual(rows.map((row) => [row.generation, row.state]), [[1, 'CHECK_FAILED'], [2, 'LANDED']]);
      const line = await stack.db.projectCodebase.findFirstOrThrow({
        where: { projectId: w.projectId, slot: 'primary' },
        select: { integrationRef: true, upstreamRef: true },
      });
      assert.notEqual(line.integrationRef, line.upstreamRef, 'the project integrates on a branch of its own');
      const receipts = await stack.db.sessionMergeReceipt.findMany({
        where: { taskId: task.taskId },
        select: { targetBranch: true, result: true },
      });
      assert.deepEqual(receipts, [{ targetBranch: shortBranchName(line.integrationRef), result: 'MERGED' }],
        'the landing wrote the receipt the tasks downstream are released on, onto the project branch');
      assert.deepEqual((await itemsOf(stack.db, task.taskId)).filter((item) => item.state === 'OPEN'), [],
        'nothing is left open about a landing that happened');
      // §3.4 M-F1: the queue just got shorter, so the project branch is offered toward main and its
      // merge check is queued — the same thing any landing leads to.
      const check = await stack.db.projectIntegrationJob.findFirst({
        where: { projectId: w.projectId, kind: 'CHECK_PROMOTION' },
        select: { state: true },
      });
      assert.equal(check?.state, 'QUEUED', 'the project branch went on to its merge check toward main');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('failing again: the next red opens a classified item for the coordinator, naming the rerun and its reason — never the owner\'s',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-red-again');
      const { task, job: first } = await failedLanding(stack, w, 'retry-red-again');
      const retried = await retry(stack, w, task.taskId, REASON);
      const [handed] = await claim(stack, w, 'lease-retry-red-again-2');
      assert.equal(handed?.jobId, retried.jobId);
      const answer = await report(stack, w, handed!, TIMED_OUT_CHECK);
      assert.equal(answer.accepted, true);

      const all = await itemsOf(stack.db, task.taskId);
      const open = all.filter((item) => item.state === 'OPEN');
      assert.equal(open.length, 1, 'one new item about the second failure');
      const second = open[0]!;
      assert.equal(second.kind, 'INTEGRATION_CHECK_FAILED');
      assert.equal(second.assignee, 'COORDINATOR', 'still the coordinator\'s to decide');
      assert.equal(second.assigneeReason, 'DEFAULT', 'not escalated, not handed to the owner');
      assert.equal(second.integrationJobId, retried.jobId);
      assert.equal(second.payload.failureClass, 'CHECK_TIMED_OUT', 'classified off the timedOut flag');
      assert.equal(second.payload.generation, 2);
      assert.equal(second.payload.retry?.retryOfJobId, first.jobId);
      assert.equal(second.payload.retry?.failureClass, 'CHECK_FAILED');
      assert.equal(second.payload.retry?.reason, REASON);
      assert.equal(second.payload.retry?.requestedBySessionId, w.coordinatorSessionId);
      assert.equal(answer.openItemId, second.id);
      // §4.7 H3: the item the rerun was handling ends now, superseded by the one its failure opened.
      const handled = all.find((item) => item.id !== second.id)!;
      assert.equal(handled.state, 'SUPERSEDED');
      assert.equal(handled.resolution, 'RETRIED');
      assert.equal(handled.resolvedBy, 'COORDINATOR');
      assert.equal(handled.resolvedBySessionId, w.coordinatorSessionId);
      assert.equal(handled.resolutionNote, REASON);
      assert.equal(handled.supersededByItemId, second.id, 'and points at the new failure');

      // Nothing about it reaches the owner: no owner item, no blocker.
      const owners = await stack.db.projectOpenItem.count({ where: { projectId: w.projectId, assignee: 'OWNER' } });
      assert.equal(owners, 0, 'an ordinary landing decision is not the owner\'s question');
      const blockers = await stack.db.projectBlocker.count({ where: { projectId: w.projectId } });
      assert.equal(blockers, 0);

      // The coordinator is told, in a message that says what was rerun and why, and what to do now.
      const turns = await stack.db.conversationTurn.findMany({
        where: { sessionId: w.coordinatorSessionId, clientTurnId: { startsWith: 'open-item:v1:' } },
        orderBy: { seq: 'asc' },
        select: { content: true },
      });
      const told = turns.at(-1)?.content ?? '';
      assert.match(told, /Failure class: CHECK_TIMED_OUT/);
      assert.match(told, /This is generation 2 of this task’s landing, rerun at the coordinator session’s request/);
      assert.ok(told.includes(REASON), `the message does not carry the rerun's reason — ${told}`);
      assert.match(told, /do not rerun it as it stands/);
      assert.match(told, /integration_retry/);
      assert.match(told, /starting the task again runs it on a new branch and does not queue this landing again/);

      // And it can decide again: a third generation, rerunning the second.
      const third = await retry(stack, w, task.taskId, 'the runner was overloaded; the check now has the machine to itself');
      assert.equal(third.generation, 3);
      assert.equal(third.retryOfJobId, retried.jobId);
      assert.equal(third.failureClass, 'CHECK_TIMED_OUT');
      assert.deepEqual(third.handlingItemIds, [second.id]);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('the rerun lands the branch the task\'s work ended on, not the one the failed generation was handed',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-moved');
      const { task } = await failedLanding(stack, w, 'retry-moved');
      // The task was run again after its landing failed — on a new branch, as task_start does — and
      // that later session is where its work now is.
      const later = randomUUID();
      const branch = `orbit/retry-moved-later-${randomUUID().slice(0, 6)}`;
      await stack.db.session.create({
        data: {
          id: later,
          ownerId: w.ownerId,
          creatorId: w.ownerId,
          taskId: task.taskId,
          workspaceId: w.workspaceId,
          assignedRunnerId: w.runnerId,
          title: 'the second run',
          prompt: 'the second run',
          provider: 'claude',
          turnState: null, 
          dispatchOrigin: SessionDispatchOrigin.USER,
          startsTaskWork: true,
          startedAt: new Date(),
          finishedAt: new Date(),
          branch,
          worktreeBranch: branch,
          isolationStatus: 'worktree',
          baseSha: 'b'.repeat(40),
          changedFiles: [{ path: 'src/runner-go/claude_runtime.go', additions: 3, deletions: 1 }],
        },
      });
      const retried = await retry(stack, w, task.taskId, 'the work moved to the second run\'s branch, which passed in full');
      assert.equal(retried.sourceRef, `refs/heads/${branch}`);
      const [, second] = await landings(stack.db, task.taskId);
      assert.equal(second?.sessionId, later);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('CHECK_TIMED_OUT and ERROR are rerun, a CONFLICT is not',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const timedOut = await world(stack, 'retry-timed-out');
      const slow = await failedLanding(stack, timedOut, 'retry-timed-out', TIMED_OUT_CHECK);
      const slowRetry = await retry(stack, timedOut, slow.task.taskId, 'the check ran out of its hour on a loaded runner');
      assert.equal(slowRetry.failureClass, 'CHECK_TIMED_OUT');
      assert.equal((await landings(stack.db, slow.task.taskId))[1]?.retryFailureClass, 'CHECK_TIMED_OUT');

      const errored = await world(stack, 'retry-error');
      const broken = await failedLanding(stack, errored, 'retry-error', MACHINERY_ERROR);
      const [errorItem] = await itemsOf(stack.db, broken.task.taskId);
      assert.equal(errorItem?.payload.failureClass, 'ERROR');
      const brokenRetry = await retry(stack, errored, broken.task.taskId, 'the push was rejected by a race; the remote is quiet now');
      assert.equal(brokenRetry.failureClass, 'ERROR');
      assert.equal(brokenRetry.generation, 2);

      const conflicted = await world(stack, 'retry-conflict');
      const clash = await failedLanding(stack, conflicted, 'retry-conflict', CONFLICTED);
      const [conflictItem] = await itemsOf(stack.db, clash.task.taskId);
      assert.equal(conflictItem?.payload.failureClass, 'CONFLICT');
      // §4.2 / §2.9 LS1: a conflict's payload names the landing it belongs to at its top level —
      // never inside the runner's `errorDetail` — and states the round it failed in only when a
      // report measured one (a result carries no round report, so this one is null).
      const conflictJob = await stack.db.projectIntegrationJob.findUniqueOrThrow({
        where: { id: conflictItem!.integrationJobId! },
        select: { landingId: true },
      });
      const conflictLanding = await stack.db.projectLanding.findUniqueOrThrow({
        where: { id: conflictJob.landingId! },
        select: { sessionId: true },
      });
      assert.equal(conflictItem?.payload.landingSessionId, conflictLanding.sessionId,
        'the conflict names the landing its attempt belongs to');
      assert.equal(conflictItem?.payload.round, null, 'a result reports no round');
      assert.equal('landingSessionId' in (conflictItem?.payload.errorDetail ?? {}), false,
        'the landing is not hidden inside the quoted error detail');
      const refused = await denied(() => retry(stack, conflicted, clash.task.taskId, 'try again'));
      assert.equal(refused.status, 409);
      assert.equal(refused.code, 'INTEGRATION_RETRY_NOT_APPLICABLE');
      assert.match(refused.message, /CONFLICT/);
      assert.match(refused.message, /task_reopen/);
      assert.equal((await landings(stack.db, clash.task.taskId)).length, 1, 'nothing queued for a conflict');
      const [stillOpen] = await itemsOf(stack.db, clash.task.taskId);
      assert.equal(stillOpen?.state, 'OPEN', 'and its item is left for the decision it needs');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('a MAIN_SYNC conflict is the line\'s since revision 45: the landing is already queued again behind the line-sync item, and the refusal names it',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      // docs/design/project-line-upstream-sync.md §4.2: the line conflicted absorbing the upstream, so the task's
      // landing is held (MAIN_SYNC_HELD), not failed, and nothing about the task is rerun or reopened.
      const w = await world(stack, 'retry-main-sync');
      const clash = await failedLanding(stack, w, 'retry-main-sync', { ...CONFLICTED, phase: 'MAIN_SYNC' });
      const lineSync = await stack.db.projectOpenItem.findFirstOrThrow({
        where: { projectId: w.projectId, dedupeKey: { startsWith: 'IMS:' }, state: 'OPEN' },
      });
      const refused = await denied(() => retry(stack, w, clash.task.taskId, 'the ledger conflict is resolved'));
      assert.equal(refused.status, 409);
      assert.equal(refused.code, 'INTEGRATION_RETRY_IN_FLIGHT');
      assert.ok(refused.message.includes(uuidToBase62(lineSync.id)), refused.message);
      assert.deepEqual((await landings(stack.db, clash.task.taskId)).map((job) => job.state), ['CONFLICT', 'QUEUED'],
        'the held generation, and nothing more');
      assert.equal((await itemsOf(stack.db, clash.task.taskId)).length, 0, 'no item is filed as the task\'s failure');
    } finally {
      await stack.db.$disconnect();
    }
  });

/** Run git in a fixture directory, as a script would. */
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@retry.invalid',
      GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@retry.invalid',
      GIT_CONFIG_NOSYSTEM: '1', HOME: cwd,
    },
  }).toString().trim();
}

function commit(work: string, file: string): void {
  writeFileSync(path.join(work, file), `${file} ${randomUUID()}\n`);
  git(work, 'add', file);
  git(work, 'commit', '--quiet', '-m', file);
}

/**
 * A MAIN_SYNC conflict over a real repository: a bare `origin`, main and the project line diverged
 * from one base, and the DONE task's branch on the line's tip with one commit of its own — no main.
 * Its landing is reported as having stopped at MAIN_SYNC on that very commit (`sourceSha`), and the
 * session's `branch_sha` holds the same tip, as the runner's heartbeat and turn-complete write it.
 * `move()` pushes whatever the case did to the branch and records the runner's report of the new tip.
 */
async function mainSyncConflictOverGit(stack: Stack, label: string) {
  const w = await world(stack, label);
  const codebase = await stack.db.projectCodebase.findFirstOrThrow({
    where: { projectId: w.projectId, slot: 'primary' },
    select: { integrationRef: true, upstreamRef: true },
  });
  const task = await doneTask(stack, w, label);
  const root = mkdtempSync(path.join(tmpdir(), `orbit-${label}-`));
  const origin = path.join(root, 'origin');
  git(root, 'init', '--quiet', '--bare', origin);
  const work = path.join(root, 'work');
  git(root, 'init', '--quiet', work);
  commit(work, 'base.txt');
  git(work, 'push', '--quiet', origin, `HEAD:${codebase.upstreamRef}`, `HEAD:${codebase.integrationRef}`);
  commit(work, 'line.txt');
  git(work, 'push', '--quiet', origin, `HEAD:${codebase.integrationRef}`);
  const lineTip = git(work, 'rev-parse', 'HEAD');
  git(work, 'checkout', '--quiet', '-b', 'main-side', 'HEAD~1');
  commit(work, 'main.txt');
  git(work, 'push', '--quiet', origin, `HEAD:${codebase.upstreamRef}`);
  const mainTip = git(work, 'rev-parse', 'HEAD');
  git(work, 'checkout', '--quiet', '-b', task.branch, lineTip);
  commit(work, 'task.txt');
  const move = async (): Promise<string> => {
    git(work, 'push', '--quiet', '--force', origin, `HEAD:refs/heads/${task.branch}`);
    const tip = git(work, 'rev-parse', 'HEAD');
    await stack.db.session.update({ where: { id: task.sessionId }, data: { branchSha: tip } });
    return tip;
  };
  const conflictedTip = await move();
  const [job] = await claim(stack, w, `lease-${label}`);
  assert.ok(job, `the DONE queued no landing — ${await jobsOf(stack.db, task.taskId)}`);
  const answer = await report(stack, w, job!, {
    ...CONFLICTED, phase: 'MAIN_SYNC', sourceSha: conflictedTip, targetShaBefore: lineTip, upstreamSha: mainTip,
  });
  assert.equal(answer.accepted, true);
  // The moved-branch rerun is a door of the LEGACY task-level item only (revision 45; docs/design/
  // project-line-upstream-sync.md §4.6 item 7), so the fixture narrows the conflict to one.
  await asLegacyMainSyncItem(stack.db, { projectId: w.projectId, taskId: task.taskId });
  /** Whether the branch, as pushed, contains this commit — what J-S2 asks on the runner. */
  const contains = (tip: string): boolean => {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', tip, `refs/heads/${task.branch}`], { cwd: origin, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  return {
    w, task, job: job!, work, origin, codebase, lineTip, mainTip, conflictedTip, move, contains,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/** The door, asked with no git anywhere on PATH: the decision must stand on recorded facts alone. */
async function withoutGit<T>(run: () => Promise<T>): Promise<T> {
  const saved = process.env.PATH;
  process.env.PATH = '';
  try {
    assert.throws(() => execFileSync('git', ['--version'], { stdio: 'ignore' }), 'git is out of reach');
    return await run();
  } finally {
    process.env.PATH = saved;
  }
}

test('a MAIN_SYNC conflict whose branch now carries the project line and main is rerun with no git on the apiserver, and lands',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    const fixture = await mainSyncConflictOverGit(stack, 'retry-main-sync-absorbed');
    try {
      const { w, task, job, work } = fixture;
      // §3.1 M3, done on the task's branch: main merged into a branch already on the line's tip.
      git(work, 'merge', '--quiet', '--no-ff', '-m', 'absorb main', fixture.mainTip);
      const absorbed = await fixture.move();
      assert.ok(fixture.contains(fixture.lineTip) && fixture.contains(fixture.mainTip),
        'the fixture branch really carries both tips');

      const retried = await withoutGit(() =>
        retry(stack, w, task.taskId, 'the branch absorbed main and the project line'));
      assert.equal(retried.message, mainSyncMovedMessage(fixture.conflictedTip, absorbed));
      assert.match(retried.message!, /^Landing again: the branch has moved since it conflicted at MAIN_SYNC/);
      assert.match(retried.message!, /If it now contains the project line and main, it lands by a merge/);
      assert.equal(retried.failureClass, 'CONFLICT');
      assert.equal(retried.generation, 2);
      assert.equal(retried.retryOfJobId, job.jobId);
      const [conflictItem] = await itemsOf(stack.db, task.taskId);
      assert.deepEqual(retried.handlingItemIds, [conflictItem!.id], 'the conflict item is handled by the rerun');
      assert.equal(conflictItem?.handlingReason, 'the branch absorbed main and the project line',
        'who asked and why are kept on the item it handles');
      const [, second] = await landings(stack.db, task.taskId);
      assert.equal(second?.state, 'QUEUED');
      assert.equal(second?.sourceRef, `refs/heads/${task.branch}`);
      assert.equal(second?.retryFailureClass, null, 'no retry columns: no schema change was needed');

      // The landing proceeds: the heartbeat hands the generation out (M2 does not hold the conflicted
      // task's own landing), and the runner's LANDED closes the conflict item as HANDLED.
      const [next] = await claim(stack, w, 'lease-retry-main-sync-absorbed-2');
      assert.equal(next?.jobId, retried.jobId, 'the rerun is claimed');
      const landed = await report(stack, w, next!, { ...LANDED, sourceSha: absorbed });
      assert.equal(landed.accepted, true);
      assert.equal((await landings(stack.db, task.taskId))[1]?.state, 'LANDED');
      const [closed] = await itemsOf(stack.db, task.taskId);
      assert.equal(closed?.state, 'RESOLVED');
      assert.equal(closed?.resolution, 'HANDLED');
    } finally {
      fixture.cleanup();
      await stack.db.$disconnect();
    }
  });

test('a MAIN_SYNC conflict whose branch has not moved is still refused with today\'s wording, with no git on the apiserver',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    const fixture = await mainSyncConflictOverGit(stack, 'retry-main-sync-unmoved');
    try {
      // The branch is the commit that conflicted: on the line's tip, main never merged in.
      assert.ok(fixture.contains(fixture.lineTip) && !fixture.contains(fixture.mainTip));
      const refused = await withoutGit(() =>
        denied(() => retry(stack, fixture.w, fixture.task.taskId, 'try again')));
      assert.equal(refused.status, 409);
      assert.equal(refused.code, 'INTEGRATION_RETRY_NOT_APPLICABLE');
      assert.match(refused.message, /stopped at MAIN_SYNC/);
      assert.match(refused.message, /running it again meets the same conflict, and so does sending the task back to redo its work/);
      assert.match(refused.message, /Absorb the upstream on the project line first/);
      assert.match(refused.message, /lands by J-S4 MERGE/);
      assert.equal((await landings(stack.db, fixture.task.taskId)).length, 1, 'nothing queued');
      assert.equal((await itemsOf(stack.db, fixture.task.taskId))[0]?.state, 'OPEN');
    } finally {
      fixture.cleanup();
      await stack.db.$disconnect();
    }
  });

test('a MAIN_SYNC conflict whose branch moved but lacks main or the project tip is rerun, and its conflict item comes back',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    const lacksMain = await mainSyncConflictOverGit(stack, 'retry-main-sync-no-main');
    const lacksLine = await mainSyncConflictOverGit(stack, 'retry-main-sync-no-line');
    try {
      // More work on the branch, main still not merged in.
      commit(lacksMain.work, 'more.txt');
      await lacksMain.move();
      assert.ok(!lacksMain.contains(lacksMain.mainTip));
      // Both merged in — and then the project line moved on: the branch lacks its current tip.
      git(lacksLine.work, 'merge', '--quiet', '--no-ff', '-m', 'absorb main', lacksLine.mainTip);
      await lacksLine.move();
      git(lacksLine.work, 'checkout', '--quiet', '-b', 'line-moves', lacksLine.lineTip);
      commit(lacksLine.work, 'line-2.txt');
      git(lacksLine.work, 'push', '--quiet', lacksLine.origin, `HEAD:${lacksLine.codebase.integrationRef}`);
      assert.ok(!lacksLine.contains(git(lacksLine.work, 'rev-parse', 'HEAD')));

      for (const [fixture, lease] of [[lacksMain, 'no-main'], [lacksLine, 'no-line']] as const) {
        const retried = await withoutGit(() => retry(stack, fixture.w, fixture.task.taskId, 'the branch moved'));
        assert.equal(retried.generation, 2);
        const [first] = await itemsOf(stack.db, fixture.task.taskId);
        // Whether the move was the absorb is the runner's question (J-S2): here it was not, and the
        // landing stops at MAIN_SYNC again, exactly as it did before this door existed.
        const [next] = await claim(stack, fixture.w, `lease-retry-main-sync-${lease}-2`);
        assert.equal(next?.jobId, retried.jobId);
        const again = await report(stack, fixture.w, next!, { ...CONFLICTED, phase: 'MAIN_SYNC' });
        assert.equal(again.accepted, true);
        // Since revision 45 that conflict is the line's: it opens the line-sync item, which supersedes the legacy item
        // the rerun was handling (H3), and the task's landing is held behind it rather than failed again.
        const items = await itemsOf(stack.db, fixture.task.taskId);
        assert.equal(items.filter((item) => item.state === 'OPEN').length, 0);
        const lineSync = await stack.db.projectOpenItem.findFirstOrThrow({
          where: { projectId: fixture.w.projectId, dedupeKey: { startsWith: 'IMS:' }, state: 'OPEN' },
        });
        assert.equal(lineSync.kind, 'INTEGRATION_CONFLICT');
        assert.equal(lineSync.integrationJobId, retried.jobId);
        const superseded = items.find((item) => item.id === first!.id);
        assert.equal(superseded?.state, 'SUPERSEDED');
        assert.equal(superseded?.supersededByItemId, lineSync.id);
      }
    } finally {
      lacksMain.cleanup();
      lacksLine.cleanup();
      await stack.db.$disconnect();
    }
  });

test('the coordinator closed the item by hand: an Automatic project still reruns the landing (the state ③ was left in)',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-hand-closed');
      const { task, job } = await failedLanding(stack, w, 'retry-hand-closed');
      const [item] = await itemsOf(stack.db, task.taskId);
      await stack.openItems.resolveOpenItem(w.ownerId, w.projectId, item!.id, {
        note: 'the baseline is being repaired by another task; this landing is rerun once it is',
      }, { kind: 'SESSION', sessionId: w.coordinatorSessionId });
      assert.equal((await itemsOf(stack.db, task.taskId))[0]?.resolution, 'HANDLED');

      const retried = await retry(stack, w, task.taskId, REASON);
      assert.equal(retried.generation, 2);
      assert.equal(retried.retryOfJobId, job.jobId);
      assert.deepEqual(retried.handlingItemIds, [], 'nothing was open to handle');
      assert.equal((await itemsOf(stack.db, task.taskId))[0]?.resolutionNote,
        'the baseline is being repaired by another task; this landing is rerun once it is',
        'a closed item keeps the ending it got');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('with no coordinator the failure stays COORDINATOR waiting, and a coordinator opened later can retry it directly',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-uncoordinated', false);
      const { task } = await failedLanding(stack, w, 'retry-uncoordinated');
      const [item] = await itemsOf(stack.db, task.taskId);
      assert.equal(item?.assignee, 'COORDINATOR', 'with no coordinator a failed landing waits on COORDINATOR');
      assert.equal(item?.assigneeReason, 'DEFAULT');
      // The project gets its coordinator conversation after the item opened: the coordinator handles it directly.
      await bindCoordinator(stack, w);
      await stack.openItems.deliverOwed(w.projectId);

      const retried = await retry(stack, w, task.taskId, REASON);
      assert.equal(retried.generation, 2);
      assert.deepEqual(retried.handlingItemIds, [item!.id]);

      // And once the owner closes an explicitly handed-over item nothing of theirs stands on the
      // failure, so the coordinator may run it again with a reason.
      const quiet = await world(stack, 'retry-uncoordinated-closed', true);
      const other = await failedLanding(stack, quiet, 'retry-uncoordinated-closed');
      const [otherItem] = await itemsOf(stack.db, other.task.taskId);
      await stack.openItems.handOver(quiet.ownerId, quiet.projectId, otherItem!.id, {
        note: 'Need owner sign-off',
      }, { kind: 'SESSION', sessionId: quiet.coordinatorSessionId });
      await stack.openItems.resolveOpenItem(quiet.ownerId, quiet.projectId, otherItem!.id, {
        note: 'looked at it; leaving it for later',
      }, { kind: 'OWNER' });
      const again = await retry(stack, quiet, other.task.taskId, REASON);
      assert.equal(again.generation, 2);
      assert.equal((await landings(stack.db, other.task.taskId)).length, 2);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('a taken unanswered exception survives an owner-card wait beyond the window and permits integration_retry',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-owner-card-wait');
      const { task } = await failedLanding(stack, w, 'retry-owner-card-wait');
      const [item] = await itemsOf(stack.db, task.taskId);
      await stack.openItems.deliverForItems([item!.id]);
      await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: { turnState: 'IN_FLIGHT' } });
      const handed = await dequeue(stack, w.coordinatorSessionId, w.runnerId);
      assert.ok(handed);
      const turn = await stack.db.conversationTurn.findUniqueOrThrow({ where: { id: handed.turnId } });
      assert.ok(turn.clientTurnId.startsWith(`open-item:v1:${item!.id}:`));
      assert.equal(turn.status, 'IN_FLIGHT');
      assert.ok(turn.deliveredAt);
      assert.equal(turn.answeredAt, null);
      // The same turn remains blocked on an owner confirmation card for three hours.
      await stack.db.$executeRaw(Prisma.sql`
        UPDATE project_open_item SET waiting_since = waiting_since - interval '3 hours',
          escalate_at = escalate_at - interval '3 hours' WHERE id = ${item!.id}::uuid`);
      await stack.db.$executeRaw(Prisma.sql`
        UPDATE conversation_turn SET delivered_at = delivered_at - interval '3 hours'
        WHERE id = ${turn.id}::uuid`);
      const [clock] = await stack.db.$queryRaw<Array<{ at: Date | null }>>(Prisma.sql`
        SELECT ${escalatesAt('item')} AS at FROM project_open_item item WHERE id = ${item!.id}::uuid`);
      assert.equal(clock!.at, null);
      assert.deepEqual(await new ProjectOpenItemEscalationService(stack.db as unknown as PrismaService).sweep(), []);
      const retried = await retry(stack, w, task.taskId, REASON);
      assert.equal(retried.generation, 2);
      assert.deepEqual(retried.handlingItemIds, [item!.id]);
      const stillRunning = await stack.db.conversationTurn.findUniqueOrThrow({ where: { id: turn.id } });
      assert.equal(stillRunning.status, 'IN_FLIGHT');
      assert.equal(stillRunning.answeredAt, null);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('handed over: a failure explicitly handed to the owner is theirs, and the coordinator is refused',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-escalated');
      const { task } = await failedLanding(stack, w, 'retry-escalated');
      const [item] = await itemsOf(stack.db, task.taskId);
      await receiveOpenItem(stack.db, item!.id);
      // Sweep never escalates; explicit coordinator hand-over hands the item to the owner.
      const swept = await new ProjectOpenItemEscalationService(stack.db as unknown as PrismaService).sweep();
      assert.deepEqual(swept, []);
      await stack.openItems.handOver(w.ownerId, w.projectId, item!.id, {
        note: 'Needs owner credentials to unblock the build',
      }, { kind: 'SESSION', sessionId: w.coordinatorSessionId });

      const refused = await denied(() => retry(stack, w, task.taskId, REASON));
      assert.equal(refused.status, 409);
      assert.equal(refused.code, 'INTEGRATION_RETRY_OWNER_ITEM');
      assert.match(refused.message, /HANDED_OVER/);
      assert.equal((await landings(stack.db, task.taskId)).length, 1, 'nothing queued');
      const [after] = await itemsOf(stack.db, task.taskId);
      assert.equal(after?.state, 'OPEN', 'the owner\'s item is left exactly as it was');
      assert.equal(after?.assignee, 'OWNER');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('an open blocker waiting on the owner about the task refuses the rerun',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-blocked');
      const { task } = await failedLanding(stack, w, 'retry-blocked');
      const at = new Date();
      await stack.db.projectBlocker.create({
        data: {
          projectId: w.projectId,
          kind: 'AWAITING_USER_APPROVAL',
          owner: 'USER',
          recovery: 'HUMAN',
          severity: 'CRITICAL',
          requiredAction: 'decide whether the files outside the declaration belong to the work',
          nextCheckAt: at,
          subjectType: 'TASK',
          subjectId: task.taskId,
          detail: { reason: 'OUTSIDE_DECLARED_SCOPE' },
          dedupeKey: `AWAITING_USER_APPROVAL:OUTSIDE_DECLARED_SCOPE:${task.taskId}`,
          lifecycleGeneration: 1n,
          conditionVersion: 'c'.repeat(64),
          firstSeenAt: at,
          lastSeenAt: at,
        },
      });
      const refused = await denied(() => retry(stack, w, task.taskId, REASON));
      assert.equal(refused.status, 409);
      assert.equal(refused.code, 'INTEGRATION_RETRY_OWNER_BLOCKER');
      assert.equal((await landings(stack.db, task.taskId)).length, 1, 'nothing queued');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('only the project\'s coordinator: the task\'s own session, another project\'s coordinator and no session at all are refused',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-who');
      const { task } = await failedLanding(stack, w, 'retry-who');
      const elsewhere = await world(stack, 'retry-who-elsewhere');
      for (const [who, sessionId] of [
        ['the task\'s own session', task.sessionId],
        ['another project\'s coordinator', elsewhere.coordinatorSessionId],
        ['no session at all', ''],
      ] as const) {
        const refused = await denied(() => retry(stack, w, task.taskId, REASON, sessionId));
        assert.equal(refused.status, 403, who);
        assert.equal(refused.code, 'INTEGRATION_RETRY_COORDINATOR_ONLY', who);
      }
      assert.equal((await landings(stack.db, task.taskId)).length, 1, 'nothing queued by any of them');
      assert.equal((await itemsOf(stack.db, task.taskId))[0]?.state, 'OPEN', 'and the item is untouched');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('a reason is required: empty, blank and over-long reasons write nothing',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-reason');
      const { task } = await failedLanding(stack, w, 'retry-reason');
      for (const reason of ['', '   \n\t ', 'x'.repeat(2_001)]) {
        const refused = await denied(() => retry(stack, w, task.taskId, reason));
        assert.equal(refused.status, 400, JSON.stringify(reason.slice(0, 8)));
        assert.equal(refused.code, 'INTEGRATION_RETRY_REASON_REQUIRED');
      }
      assert.equal((await landings(stack.db, task.taskId)).length, 1);
      assert.equal((await itemsOf(stack.db, task.taskId))[0]?.state, 'OPEN');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('owner task retry records a USER requester, creates one generation, and deduplicates concurrent presses',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'owner-task-dedupe', true);
      const { task } = await failedLanding(stack, w, 'owner-task-dedupe');
      const [opened] = await itemsOf(stack.db, task.taskId);
      await stack.openItems.handOver(w.ownerId, w.projectId, opened!.id, {
        note: 'Handed to owner for retry',
      }, { kind: 'SESSION', sessionId: w.coordinatorSessionId });
      const [item] = await itemsOf(stack.db, task.taskId);
      assert.equal(item?.assignee, 'OWNER');

      const raced = await Promise.allSettled([
        ownerRetry(stack, w, task.taskId, 'the owner repaired the integration baseline'),
        ownerRetry(stack, w, task.taskId, 'the owner pressed twice'),
      ]);
      assert.equal(raced.filter((result) => result.status === 'fulfilled').length, 1);
      const loser = raced.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      assert.ok(loser?.reason instanceof HttpException);
      assert.equal((loser!.reason as HttpException).getStatus(), 409);
      assert.equal(((loser!.reason as HttpException).getResponse() as { code: string }).code,
        'INTEGRATION_RETRY_IN_FLIGHT');

      const rows = await landings(stack.db, task.taskId);
      assert.deepEqual(rows.map((row) => [row.generation, row.state]),
        [[1, 'CHECK_FAILED'], [2, 'QUEUED']], 'the two presses made one new generation');
      const second = rows[1]!;
      assert.equal(second.retryRequestedByUserId, w.ownerId);
      assert.equal(second.retryRequestedBySessionId, null);
      const [handling] = await itemsOf(stack.db, task.taskId);
      assert.equal(handling?.handlingJobId, second.id);
      assert.equal(handling?.handlingSessionId, null);
      assert.equal(handling?.handlingUserId, w.ownerId);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('owner task retry resolves as USER, or supersedes as USER with the next item still owned by the owner',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const successWorld = await world(stack, 'owner-task-handled', true);
      const success = await failedLanding(stack, successWorld, 'owner-task-handled');
      const [successItem] = await itemsOf(stack.db, success.task.taskId);
      await stack.openItems.handOver(successWorld.ownerId, successWorld.projectId, successItem!.id, {
        note: 'Handed to owner',
      }, { kind: 'SESSION', sessionId: successWorld.coordinatorSessionId });
      const retried = await ownerRetry(stack, successWorld, success.task.taskId, REASON);
      const [rerun] = await claim(stack, successWorld, 'owner-task-handled-rerun');
      assert.equal(rerun?.jobId, retried.jobId);
      await report(stack, successWorld, rerun!, LANDED);
      const [handled] = await itemsOf(stack.db, success.task.taskId);
      assert.equal(handled?.state, 'RESOLVED');
      assert.equal(handled?.resolution, 'HANDLED');
      assert.equal(handled?.resolvedBy, 'USER');
      assert.equal(handled?.resolvedByUserId, successWorld.ownerId);
      assert.equal(handled?.resolvedBySessionId, null);

      const retryWorld = await world(stack, 'owner-task-retried', true);
      const failed = await failedLanding(stack, retryWorld, 'owner-task-retried');
      const [failedItem] = await itemsOf(stack.db, failed.task.taskId);
      await stack.openItems.handOver(retryWorld.ownerId, retryWorld.projectId, failedItem!.id, {
        note: 'Handed to owner',
      }, { kind: 'SESSION', sessionId: retryWorld.coordinatorSessionId });
      const ownerRun = await ownerRetry(stack, retryWorld, failed.task.taskId, REASON);
      const [ownerJob] = await claim(stack, retryWorld, 'owner-task-retried-rerun');
      assert.equal(ownerJob?.jobId, ownerRun.jobId);
      const answer = await report(stack, retryWorld, ownerJob!, TIMED_OUT_CHECK);
      assert.equal(answer.accepted, true);
      const all = await itemsOf(stack.db, failed.task.taskId);
      const old = all.find((item) => item.handlingJobId === ownerJob!.jobId)!;
      const next = all.find((item) => item.id === answer.openItemId)!;
      assert.equal(old.state, 'SUPERSEDED');
      assert.equal(old.resolution, 'RETRIED');
      assert.equal(old.resolvedBy, 'USER');
      assert.equal(old.resolvedByUserId, retryWorld.ownerId);
      assert.equal(old.resolvedBySessionId, null);
      assert.equal(old.supersededByItemId, next.id);
      assert.equal(next.assignee, 'OWNER');
      assert.equal(next.payload.retry?.requestedByUserId, retryWorld.ownerId);
      assert.equal(next.payload.retry?.requestedBySessionId, null);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('owner task retry uses the shared refusal codes',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const handOverTaskItem = async (w: World, taskId: string) => {
        const [item] = await itemsOf(stack.db, taskId);
        await stack.openItems.handOver(w.ownerId, w.projectId, item!.id, {
          note: 'Handed to owner for refusal test',
        }, { kind: 'SESSION', sessionId: w.coordinatorSessionId });
      };

      const reasonWorld = await world(stack, 'owner-refuse-reason', true);
      const reasonFailure = await failedLanding(stack, reasonWorld, 'owner-refuse-reason');
      await handOverTaskItem(reasonWorld, reasonFailure.task.taskId);
      const blank = await denied(() => ownerRetry(stack, reasonWorld, reasonFailure.task.taskId, '  '));
      assert.equal(blank.status, 400);
      assert.equal(blank.code, 'INTEGRATION_RETRY_REASON_REQUIRED');

      const wrongProjectId = randomUUID();
      await stack.db.project.create({
        data: { id: wrongProjectId, ownerId: reasonWorld.ownerId, title: 'another owner project' },
      });
      const foreign = await stack.tasks.create(reasonWorld.ownerId, {
        title: 'another project\'s task',
        assigneeId: reasonWorld.workspaceId,
        projectId: wrongProjectId,
      });
      const wrong = await denied(() => ownerRetry(stack, reasonWorld, foreign.id, REASON));
      assert.equal(wrong.status, 403);
      assert.equal(wrong.code, 'INTEGRATION_RETRY_NOT_THIS_PROJECT');

      const ownerOnlyWorld = await world(stack, 'owner-refuse-owner-only', true);
      const ownerOnlyFailure = await failedLanding(stack, ownerOnlyWorld, 'owner-refuse-owner-only');
      const ownerItem = (await itemsOf(stack.db, ownerOnlyFailure.task.taskId))[0]!;
      const ownerOnly = await denied(() => ownerRetry(stack, ownerOnlyWorld, ownerOnlyFailure.task.taskId, REASON));
      assert.equal(ownerOnly.status, 403);
      assert.equal(ownerOnly.code, 'INTEGRATION_RETRY_OWNER_ONLY');
      assert.equal(ownerItem.assignee, 'COORDINATOR');

      const blockerWorld = await world(stack, 'owner-refuse-blocker', true);
      const blockerFailure = await failedLanding(stack, blockerWorld, 'owner-refuse-blocker');
      await handOverTaskItem(blockerWorld, blockerFailure.task.taskId);
      const now = new Date();
      await stack.db.projectBlocker.create({
        data: {
          projectId: blockerWorld.projectId,
          kind: 'AWAITING_USER_APPROVAL',
          owner: 'USER',
          recovery: 'HUMAN',
          severity: 'CRITICAL',
          requiredAction: 'decide',
          nextCheckAt: now,
          subjectType: 'TASK',
          subjectId: blockerFailure.task.taskId,
          detail: { reason: 'OWNER_RETRY_TEST' },
          dedupeKey: `OWNER_RETRY_TEST:${blockerFailure.task.taskId}`,
          lifecycleGeneration: 1n,
          conditionVersion: 'c'.repeat(64),
          firstSeenAt: now,
          lastSeenAt: now,
        },
      });
      const blocker = await denied(() => ownerRetry(stack, blockerWorld, blockerFailure.task.taskId, REASON));
      assert.equal(blocker.status, 409);
      assert.equal(blocker.code, 'INTEGRATION_RETRY_OWNER_BLOCKER');

      const conflictWorld = await world(stack, 'owner-refuse-conflict', true);
      const conflict = await failedLanding(stack, conflictWorld, 'owner-refuse-conflict', CONFLICTED);
      await handOverTaskItem(conflictWorld, conflict.task.taskId);
      const conflictRefusal = await denied(() => ownerRetry(stack, conflictWorld, conflict.task.taskId, REASON));
      assert.equal(conflictRefusal.status, 409);
      assert.equal(conflictRefusal.code, 'INTEGRATION_RETRY_NOT_APPLICABLE');

      const flightWorld = await world(stack, 'owner-refuse-flight', true);
      const flight = await failedLanding(stack, flightWorld, 'owner-refuse-flight');
      await handOverTaskItem(flightWorld, flight.task.taskId);
      await ownerRetry(stack, flightWorld, flight.task.taskId, REASON);
      const inFlight = await denied(() => ownerRetry(stack, flightWorld, flight.task.taskId, REASON));
      assert.equal(inFlight.status, 409);
      assert.equal(inFlight.code, 'INTEGRATION_RETRY_IN_FLIGHT');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('owner promotion recheck records USER and a READY result is automatically merged',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'owner-promotion-ready', true);
      await stack.db.runner.update({ where: { id: w.runnerId }, data: { capabilities: [INTEGRATION_JOB_CLAIM, PROMOTION_AUTOMATIC_LAND] } });
      const { promotionId } = await failedPromotion(stack, w, 'owner-promotion-ready');
      const [item] = await stack.db.projectOpenItem.findMany({
        where: { promotionId, state: 'OPEN' },
        orderBy: { createdAt: 'asc' },
      });
      assert.equal(item?.assignee, 'COORDINATOR');
      // Model the escalation clock handing the card to its owner while the check is blocked.
      await stack.db.projectOpenItem.update({
        where: { id: item!.id },
        data: { assignee: 'OWNER', assigneeReason: 'ESCALATED', assignedAt: new Date(), escalatedAt: new Date() },
      });
      const retried = await ownerPromotionRetry(stack, w, promotionId, REASON);
      // §2.9 LS6: a promotion check's answer addresses the round it belongs to.
      const round = await stack.db.projectLanding.findFirstOrThrow({
        where: { promotionId, subject: 'PROMOTION' },
        select: { sessionId: true },
      });
      assert.equal(retried.landingSessionId, round.sessionId);
      const job = await stack.db.projectIntegrationJob.findUniqueOrThrow({ where: { id: retried.jobId } });
      assert.equal(job.generation, 2);
      assert.equal(job.retryRequestedByUserId, w.ownerId);
      assert.equal(job.retryRequestedBySessionId, null);
      const handling = await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: item!.id } });
      assert.equal(handling.handlingJobId, retried.jobId);
      assert.equal(handling.handlingUserId, w.ownerId);
      assert.equal(handling.handlingSessionId, null);

      const [check] = await claim(stack, w, 'owner-promotion-ready-rerun');
      assert.equal(check?.jobId, retried.jobId);
      await report(stack, w, check!, {
        state: 'READY',
        phase: 'CHECK',
        sourceSha: 'd'.repeat(40),
        targetShaBefore: 'f'.repeat(40),
        upstreamSha: 'f'.repeat(40),
        testedSha: '2'.repeat(40),
        testedTreeSha: '3'.repeat(40),
        checks: [GREEN_MERGE_CHECK],
        conflicts: [],
      });
      const promotionAfterCheck = await stack.db.projectPromotion.findUniqueOrThrow({ where: { id: promotionId } });
      assert.equal(promotionAfterCheck.state, 'CONFIRMED');
      assert.equal(promotionAfterCheck.confirmedAutomatically, true);
      const closed = await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: item!.id } });
      assert.equal(closed.state, 'RESOLVED');
      assert.equal(closed.resolution, 'HANDLED');
      assert.equal(closed.resolvedBy, 'USER');
      assert.equal(closed.resolvedByUserId, w.ownerId);

      const [land] = await claim(stack, w, 'owner-promotion-ready-land', [PROMOTION_AUTOMATIC_LAND]);
      assert.equal(land?.kind, 'LAND_PROMOTION');
      await report(stack, w, land!, {
        state: 'LANDED',
        phase: 'PUSH',
        sourceSha: 'd'.repeat(40),
        targetShaBefore: 'f'.repeat(40),
        upstreamSha: 'f'.repeat(40),
        testedSha: '2'.repeat(40),
        testedTreeSha: '3'.repeat(40),
        landedSha: '4'.repeat(40),
        landedTreeSha: '3'.repeat(40),
        aheadOfUpstream: 1,
        checks: [GREEN_MERGE_CHECK],
        conflicts: [],
      });
      assert.equal((await stack.db.projectPromotion.findUniqueOrThrow({ where: { id: promotionId } })).state, 'MERGED');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('a task of another project is refused, as is one that is not DONE, one that landed, and one with no landing at all',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'retry-state');
      // Another project of the same owner, whose failed landing the first project's coordinator
      // names under its own project.
      const otherProjectId = randomUUID();
      await stack.db.project.create({
        data: { id: otherProjectId, ownerId: w.ownerId, title: 'another goal' },
      });
      const foreign = await stack.tasks.create(w.ownerId, {
        title: 'another project\'s task',
        assigneeId: w.workspaceId,
        projectId: otherProjectId,
      });
      const crossing = await denied(() => retry(stack, w, foreign.id, REASON));
      assert.equal(crossing.status, 403);
      assert.equal(crossing.code, 'INTEGRATION_RETRY_NOT_THIS_PROJECT');
      const missing = await denied(() => retry(stack, w, randomUUID(), REASON));
      assert.equal(missing.status, 404);

      // A task that was put back to work is not a finished delivery to land again.
      const reworked = await failedLanding(stack, w, 'retry-state-reworked');
      await stack.tasks.update(w.ownerId, reworked.task.taskId, { status: DeclaredTaskStatus.IN_PROGRESS });
      const notDone = await denied(() => retry(stack, w, reworked.task.taskId, REASON));
      assert.equal(notDone.status, 409);
      assert.equal(notDone.code, 'INTEGRATION_RETRY_NOT_APPLICABLE');
      assert.match(notDone.message, /not DONE/);

      // A landing that happened has nothing to rerun.
      const landed = await doneTask(stack, w, 'retry-state-landed');
      const [handed] = await claim(stack, w, 'lease-retry-state-landed');
      await report(stack, w, handed!, LANDED);
      const already = await denied(() => retry(stack, w, landed.taskId, REASON));
      assert.equal(already.status, 409);
      assert.equal(already.code, 'INTEGRATION_RETRY_NOT_APPLICABLE');
      assert.match(already.message, /LANDED/);

      // And a DONE task the line never had a landing of: its work took no worktree, so its DONE
      // queued nothing.
      const never = await doneTask(stack, w, 'retry-state-never', false);
      assert.equal((await landings(stack.db, never.taskId)).length, 0);
      const none = await denied(() => retry(stack, w, never.taskId, REASON));
      assert.equal(none.status, 409);
      assert.equal(none.code, 'INTEGRATION_RETRY_NOT_APPLICABLE');
      assert.match(none.message, /never had a landing/);
      assert.deepEqual(
        await Promise.all([foreign.id, reworked.task.taskId, landed.taskId, never.taskId]
          .map(async (id) => (await landings(stack.db, id)).length)),
        [0, 1, 1, 0],
        'none of these refusals queued anything',
      );
    } finally {
      await stack.db.$disconnect();
    }
  });

test('timed out: the owner retries a landing whose runner never answered its claim — the lost generation '
  + 'ends ERROR · PUSH_OUTCOME_UNKNOWN and the next one is queued as theirs (§2.2 J-T9, J12)',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'timeout-owner');
      const task = await doneTask(stack, w, 'timeout-owner');
      const [lost] = await claim(stack, w, 'lease-lost-response');
      assert.ok(lost, `the DONE queued no landing — ${await jobsOf(stack.db, task.taskId)}`);
      const owner = { userId: w.ownerId, ownerId: w.ownerId, actorId: w.ownerId, email: `${w.ownerId}@retry.invalid` };
      const press = () => stack.ownerRetry.retryTimedOutJob(owner, w.projectId, lost.jobId);

      // Inside the lease the claim is in flight, whatever became of it: nothing is retried beside it.
      const early = await denied(press);
      assert.deepEqual([early.status, early.code], [409, 'INTEGRATION_RETRY_IN_FLIGHT']);

      // The response carrying the claim never reached the runner: nothing reported since, past the lease.
      const claimedAt = new Date(Date.now() - 11 * 60_000);
      await stack.db.projectIntegrationJob.update({
        where: { id: lost.jobId },
        data: { claimedAt, heartbeatAt: claimedAt },
      });

      const view = await press();
      const rows = await landings(stack.db, task.taskId);
      assert.deepEqual(rows.map((row) => [row.generation, row.state]), [[1, 'ERROR'], [2, 'QUEUED']]);
      const ended = await stack.db.projectIntegrationJob.findUniqueOrThrow({
        where: { id: lost.jobId },
        select: { errorCode: true, errorDetail: true, finishedAt: true },
      });
      assert.equal(ended.errorCode, 'PUSH_OUTCOME_UNKNOWN',
        'a legacy claim cannot prove that nothing was pushed (J12)');
      assert.equal((ended.errorDetail as { pushRecorded?: boolean; phase?: string }).pushRecorded, false);
      assert.equal((ended.errorDetail as { pushOutcome?: string }).pushOutcome, 'UNKNOWN');
      assert.equal((ended.errorDetail as { phase?: string }).phase, 'FETCH');
      assert.ok(ended.finishedAt, 'the lost generation is finished');
      const next = rows[1]!;
      assert.equal(next.retryOfJobId, lost.jobId);
      assert.equal(next.retryFailureClass, 'ERROR');
      assert.equal(next.retryRequestedByUserId, w.ownerId);
      assert.equal(next.retryRequestedBySessionId, null);
      assert.match(next.retryReason ?? '',
        /^Retried by the account owner after a timeout: no report from runner .+ for 11 minutes \(limit 10\), last step FETCH\.$/);
      // The press answers with the view the job list redraws from: the next generation, the owner's.
      assert.deepEqual(view.inFlightJobs?.map((job) => [job.generation, job.state, job.retriedBy, job.timedOut]),
        [[2, 'QUEUED', 'OWNER', false]]);
      // §2.9 LS6: the answer carries the landing session of the generation it queued, on the queue
      // item and on the task's current landing alike.
      const segment = await stack.db.projectLanding.findFirstOrThrow({
        where: { taskId: task.taskId, subject: 'TASK' },
        select: { sessionId: true },
      });
      assert.equal(view.landingSessionId, segment.sessionId, 'the press answers the landing it queued');
      assert.deepEqual(view.inFlightJobs?.map((job) => job.landingSessionId), [segment.sessionId]);
      assert.equal(
        view.landTasks?.find((entry) => entry.taskId === task.taskId)?.integration.landTask?.landingSessionId,
        segment.sessionId,
      );
      // The retry is the answer to the timeout: no item is opened about it.
      assert.deepEqual(await itemsOf(stack.db, task.taskId), []);

      // Were the lost claim to report after all, the job it names is finished: nothing of it is taken.
      const late = await report(stack, w, lost, LANDED);
      assert.equal(late.accepted, false);

      // And a second press finds nothing timed out to retry.
      const again = await denied(press);
      assert.deepEqual([again.status, again.code], [409, 'INTEGRATION_RETRY_NOT_APPLICABLE']);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('timed out: the coordinator\'s integration_retry takes a landing whose runner went silent mid-step, '
  + 'and refuses one that is still reporting', { skip, timeout: 180_000 }, async () => {
  const stack = await connect();
  try {
    const w = await world(stack, 'timeout-coordinator');
    const task = await doneTask(stack, w, 'timeout-coordinator');
    const [silent] = await claim(stack, w, 'lease-silent');
    assert.ok(silent, `the DONE queued no landing — ${await jobsOf(stack.db, task.taskId)}`);
    // It reported a step, then nothing past the lease.
    const lastReport = new Date(Date.now() - 12 * 60_000);
    await stack.db.projectIntegrationJob.update({
      where: { id: silent.jobId },
      data: { phase: 'REBASE', claimedAt: new Date(lastReport.getTime() - 60_000), heartbeatAt: lastReport },
    });

    const queued = await retry(stack, w, task.taskId, 'its runner went silent mid-rebase: the machinery, not the delivery');
    assert.deepEqual([queued.generation, queued.failureClass, queued.retryOfJobId], [2, 'ERROR', silent.jobId]);
    const rows = await landings(stack.db, task.taskId);
    assert.deepEqual(rows.map((row) => [row.generation, row.state]), [[1, 'ERROR'], [2, 'QUEUED']]);
    assert.equal(rows[1]!.retryRequestedBySessionId, w.coordinatorSessionId);

    // The next generation is claimed and reports within its lease: a retry of it is in flight.
    const [running] = await claim(stack, w, 'lease-healthy');
    assert.equal(running?.jobId, rows[1]!.id);
    const refused = await denied(() => retry(stack, w, task.taskId, 'pressed while it runs'));
    assert.deepEqual([refused.status, refused.code], [409, 'INTEGRATION_RETRY_IN_FLIGHT']);
  } finally {
    await stack.db.$disconnect();
  }
});

test('the 2026-10-09 incident: a re-check of an owner-confirmed candidate carries no stale confirmation — '
  + 'the clean result is accepted and the Automatic setting confirms it', { skip, timeout: 180_000 }, async () => {
  const stack = await connect();
  try {
    const w = await world(stack, 'incident-stale-confirm', true);
    // The runner has not declared promotion-automatic-land yet: a clean check goes to the owner as a
    // card instead of being confirmed by the Automatic setting.
    const { promotionId } = await failedPromotion(stack, w, 'incident-stale-confirm');

    // The coordinator's re-check passes; the candidate waits on the owner's card.
    const retried = await promotionRetry(stack, w, promotionId, REASON);
    const [second] = await claim(stack, w, 'incident-stale-confirm-rerun');
    assert.equal(second?.jobId, retried.jobId);
    await report(stack, w, second!, {
      state: 'READY',
      phase: 'CHECK',
      sourceSha: 'd'.repeat(40),
      targetShaBefore: 'f'.repeat(40),
      upstreamSha: 'f'.repeat(40),
      testedSha: '2'.repeat(40),
      testedTreeSha: '3'.repeat(40),
      checks: [GREEN_MERGE_CHECK],
      conflicts: [],
    });
    const ready = await stack.db.projectPromotion.findUniqueOrThrow({ where: { id: promotionId } });
    assert.equal(ready.state, 'READY');
    assert.equal(ready.confirmedByUserId, null);

    // The owner confirms; the merge the card asked about is queued.
    await stack.promotions.confirm({ userId: w.ownerId }, w.projectId, promotionId);
    const confirmed = await stack.db.projectPromotion.findUniqueOrThrow({ where: { id: promotionId } });
    assert.equal(confirmed.state, 'CONFIRMED');
    assert.equal(confirmed.confirmedByUserId, w.ownerId);

    // The merge is re-checked on the combined tree and fails (main's own guard was red at that
    // hour): the candidate blocks still carrying the owner's confirmation — the state production
    // was left in on 2026-10-09.
    const [land] = await claim(stack, w, 'incident-stale-confirm-land');
    assert.equal(land?.kind, 'LAND_PROMOTION');
    await report(stack, w, land!, {
      ...RED_MERGE_CHECK,
      sourceSha: 'd'.repeat(40),
      targetShaBefore: 'f'.repeat(40),
      upstreamSha: 'f'.repeat(40),
      testedSha: '2'.repeat(40),
      testedTreeSha: '3'.repeat(40),
    });
    const blocked = await stack.db.projectPromotion.findUniqueOrThrow({ where: { id: promotionId } });
    assert.equal(blocked.state, 'BLOCKED');
    assert.equal(blocked.confirmedByUserId, w.ownerId, 'the stale confirmation is still on the row');

    // integration_retry re-checks. The re-check asks the merge question anew, so the stale
    // confirmation is cleared with it — before the fix it stood, and the clean result's Automatic
    // confirmation violated project_promotion_automatic_chk (P2039), 500'd, and the lost result
    // left the job RUNNING forever.
    const rerun = await promotionRetry(stack, w, promotionId, REASON);
    const asking = await stack.db.projectPromotion.findUniqueOrThrow({ where: { id: promotionId } });
    assert.equal(asking.state, 'CHECKING');
    assert.equal(asking.confirmedByUserId, null, 'the re-check cleared the stale confirmation');
    assert.equal(asking.confirmedAt, null);
    assert.equal(asking.confirmedAutomatically, false);
    assert.equal(asking.checkJobId, rerun.jobId);

    await stack.db.runner.update({
      where: { id: w.runnerId },
      data: { capabilities: [INTEGRATION_JOB_CLAIM, PROMOTION_AUTOMATIC_LAND] },
    });
    const [third] = await claim(stack, w, 'incident-stale-confirm-rerun-2');
    assert.equal(third?.jobId, rerun.jobId);
    const accepted = await report(stack, w, third!, {
      state: 'READY',
      phase: 'CHECK',
      sourceSha: 'd'.repeat(40),
      targetShaBefore: 'f'.repeat(40),
      upstreamSha: 'f'.repeat(40),
      testedSha: '2'.repeat(40),
      testedTreeSha: '3'.repeat(40),
      checks: [GREEN_MERGE_CHECK],
      conflicts: [],
    });
    assert.equal(accepted.accepted, true,
      'the clean result is accepted, not refused by project_promotion_automatic_chk');
    const automatic = await stack.db.projectPromotion.findUniqueOrThrow({ where: { id: promotionId } });
    assert.equal(automatic.state, 'CONFIRMED');
    assert.equal(automatic.confirmedAutomatically, true);
    assert.equal(automatic.confirmedByUserId, null);

    const [merge] = await claim(stack, w, 'incident-stale-confirm-land-2', [PROMOTION_AUTOMATIC_LAND]);
    assert.equal(merge?.kind, 'LAND_PROMOTION');
    await report(stack, w, merge!, {
      state: 'LANDED',
      phase: 'PUSH',
      sourceSha: 'd'.repeat(40),
      targetShaBefore: 'f'.repeat(40),
      upstreamSha: 'f'.repeat(40),
      testedSha: '2'.repeat(40),
      testedTreeSha: '3'.repeat(40),
      landedSha: '4'.repeat(40),
      landedTreeSha: '3'.repeat(40),
      aheadOfUpstream: 1,
      checks: [GREEN_MERGE_CHECK],
      conflicts: [],
    });
    assert.equal((await stack.db.projectPromotion.findUniqueOrThrow({ where: { id: promotionId } })).state,
      'MERGED', 'the re-checked candidate goes on to merge');
  } finally {
    await stack.db.$disconnect();
  }
});

test('timed out: integration_retry (promotionId) ends a silent RUNNING check and requeues it, '
  + 'with the candidate readmitted from CHECKING (§2.2 J-T9)', { skip, timeout: 180_000 }, async () => {
  const stack = await connect();
  try {
    const w = await world(stack, 'timeout-check', true);
    const { promotionId } = await failedPromotion(stack, w, 'timeout-check');
    const retried = await promotionRetry(stack, w, promotionId, REASON);
    const round = await stack.db.projectLanding.findFirstOrThrow({
      where: { promotionId, subject: 'PROMOTION' },
      select: { sessionId: true },
    });
    assert.equal(retried.landingSessionId, round.sessionId,
      'a rerun answers the round the candidate belongs to');
    const [running] = await claim(stack, w, 'timeout-check-rerun');
    assert.equal(running?.jobId, retried.jobId);

    // Still inside its lease: the candidate is CHECKING and its check is RUNNING — refused, as ever.
    const early = await denied(() => promotionRetry(stack, w, promotionId, 'pressed while it runs'));
    assert.deepEqual([early.status, early.code], [409, 'INTEGRATION_RETRY_IN_FLIGHT']);

    // The runner then says nothing past the lease: the job will never end by itself, and it holds
    // the serial key the project's later checks queue behind.
    const silentSince = new Date(Date.now() - 11 * 60_000);
    await stack.db.projectIntegrationJob.update({
      where: { id: running!.jobId },
      data: { claimedAt: silentSince, heartbeatAt: silentSince },
    });

    const queued = await promotionRetry(stack, w, promotionId,
      'its runner stopped reporting: the job holds the project\'s check slot');
    const rows = await stack.db.projectIntegrationJob.findMany({
      where: { promotionId },
      orderBy: [{ generation: 'asc' }],
      select: {
        id: true, generation: true, state: true, retryOfJobId: true, retryFailureClass: true,
        retryRequestedBySessionId: true, errorCode: true, claimGeneration: true, finishedAt: true,
      },
    });
    assert.deepEqual(rows.map((row) => [row.generation, row.state]),
      [[1, 'CHECK_FAILED'], [2, 'ERROR'], [3, 'QUEUED']]);
    const lost = rows[1]!;
    assert.equal(lost.errorCode, 'RUNNER_LOST', 'the silent check ends as the ERROR it is');
    assert.ok(lost.finishedAt, 'the lost generation is finished');
    assert.equal(Number(lost.claimGeneration), Number(running!.claimGeneration) + 1,
      'the lost claim is fenced off: a late result from it is refused');
    const next = rows[2]!;
    assert.equal(queued.jobId, next.id);
    assert.equal(queued.retryOfJobId, running!.jobId);
    assert.equal(next.retryOfJobId, running!.jobId, 'the new generation names the one it reruns');
    assert.equal(next.retryFailureClass, 'ERROR');
    assert.equal(next.retryRequestedBySessionId, w.coordinatorSessionId);
    assert.equal((await stack.db.projectPromotion.findUniqueOrThrow({ where: { id: promotionId } })).state,
      'CHECKING', 'the candidate is asking again');

    // The old claim's late result finds the job finished: nothing of it is taken.
    const late = await report(stack, w, running!, LANDED);
    assert.equal(late.accepted, false);

    // The requeued check is handed out, and a healthy press of it is in flight again.
    const [handed] = await claim(stack, w, 'timeout-check-rerun-2');
    assert.equal(handed?.jobId, next.id);
    const again = await denied(() => promotionRetry(stack, w, promotionId, 'pressed while the rerun runs'));
    assert.deepEqual([again.status, again.code], [409, 'INTEGRATION_RETRY_IN_FLIGHT']);
  } finally {
    await stack.db.$disconnect();
  }
});

test('timed out: the owner\'s promotion retry ends the silent check without an item of theirs, '
  + 'and a healthy check is refused on the owner door too', { skip, timeout: 180_000 }, async () => {
  const stack = await connect();
  try {
    const w = await world(stack, 'timeout-owner-check', true);
    const { promotionId } = await failedPromotion(stack, w, 'timeout-owner-check');
    const retried = await promotionRetry(stack, w, promotionId, REASON);
    const [running] = await claim(stack, w, 'timeout-owner-check-rerun');
    assert.equal(running?.jobId, retried.jobId);

    const early = await denied(() => ownerPromotionRetry(stack, w, promotionId, 'pressed while it runs'));
    assert.deepEqual([early.status, early.code], [409, 'INTEGRATION_RETRY_IN_FLIGHT']);

    const silentSince = new Date(Date.now() - 11 * 60_000);
    await stack.db.projectIntegrationJob.update({
      where: { id: running!.jobId },
      data: { claimedAt: silentSince, heartbeatAt: silentSince },
    });

    // No item about the candidate is the owner's — nothing about a lost job has opened one — and a
    // timed-out check may still be pressed by the owner, exactly as a timed-out landing (J-T1b).
    const pressed = await ownerPromotionRetry(stack, w, promotionId, 'its runner is gone; re-run the check');
    assert.deepEqual(pressed.handlingItemIds, [], 'no item of the owner\'s is marked handling');
    const round = await stack.db.projectLanding.findFirstOrThrow({
      where: { promotionId, subject: 'PROMOTION' },
      select: { sessionId: true },
    });
    assert.equal(pressed.landingSessionId, round.sessionId,
      'the owner\'s door answers the same landing session as the coordinator\'s');
    const rows = await stack.db.projectIntegrationJob.findMany({
      where: { promotionId },
      orderBy: [{ generation: 'asc' }],
      select: { generation: true, state: true, retryRequestedByUserId: true, retryRequestedBySessionId: true },
    });
    assert.deepEqual(rows.map((row) => [row.generation, row.state]),
      [[1, 'CHECK_FAILED'], [2, 'ERROR'], [3, 'QUEUED']]);
    assert.equal(pressed.retryOfJobId, running!.jobId);
    assert.equal(rows[2]!.retryRequestedByUserId, w.ownerId, 'the owner\'s press records a USER requester');
    assert.equal(rows[2]!.retryRequestedBySessionId, null);
    assert.equal((await stack.db.projectPromotion.findUniqueOrThrow({ where: { id: promotionId } })).state,
      'CHECKING');
  } finally {
    await stack.db.$disconnect();
  }
});

test('the integration-retry PostgreSQL target is explicitly disposable', { skip }, () => {
  assert.doesNotThrow(() => assertCoordinatorPgUrlIsIsolated(URL));
});


test('baseline attribution is stored, constrained, classified and its queued generation is released by retry',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'baseline-red');
      const failed = await failedLanding(stack, w, 'baseline-red', {
        ...RED_MERGE_CHECK,
        baselineRed: true,
        upstreamSha: 'f'.repeat(40),
        mainSyncSha: 'b'.repeat(40),
        checks: [
          { ...RED_MERGE_CHECK.checks![0]!, name: 'LANDING_CHECK' },
          { ...RED_MERGE_CHECK.checks![0]!, name: 'LANDING_CHECK', scope: 'BASELINE', treeSha: '9'.repeat(40) },
        ],
      });
      const row = await stack.db.projectIntegrationJob.findUniqueOrThrow({ where: { id: failed.job.jobId } });
      assert.equal(row.baselineRed, true);
      assert.equal((row.checks as unknown as { scope?: string }[])[1]?.scope, 'BASELINE');
      assert.equal(landingFailureClass(row), 'BASELINE_RED');
      assert.equal((await itemsOf(stack.db, failed.task.taskId))[0]?.payload.failureClass, 'BASELINE_RED');
      const rerun = await retry(stack, w, failed.task.taskId, 'the upstream baseline has been repaired');
      assert.equal(rerun.failureClass, 'BASELINE_RED');
      const newest = (await landings(stack.db, failed.task.taskId))[1]!;
      assert.equal(rerun.jobId, newest.id, 'retry releases the generation K5 already queued');
      assert.equal(newest.retryFailureClass, null, 'this generation was queued by the baseline result, without a retry decision');
      assert.equal((await itemsOf(stack.db, failed.task.taskId))[0]?.resolution, 'RETRIED');
      const queued = await stack.db.projectIntegrationJob.findUniqueOrThrow({ where: { id: newest.id } });
      assert.equal(queued.baselineRed, false, 'a new generation starts without attribution');
      for (const state of ['QUEUED', 'RUNNING', 'LANDED', 'ERROR', 'READY', 'CONFLICT', 'CANCELLED']) {
        await assert.rejects(stack.db.$executeRaw`
          UPDATE project_integration_job SET baseline_red = true, state = ${state}
          WHERE id = ${queued.id}::uuid`, /project_integration_job_baseline_red_chk/);
      }
      for (const kind of ['CHECK_PROMOTION', 'LAND_PROMOTION', 'OBSERVE_LANDING']) {
        await assert.rejects(stack.db.$executeRaw`
          UPDATE project_integration_job SET baseline_red = true, state = 'CHECK_FAILED', kind = ${kind}
          WHERE id = ${queued.id}::uuid`, /project_integration_job_baseline_red_chk/);
      }
    } finally {
      await stack.db.$disconnect();
    }
  });


test('baselineRed results are refused at the relay for wrong state, missing scope and wrong kind',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'baseline-invalid');
      await doneTask(stack, w, 'baseline-invalid');
      const [landing] = await claim(stack, w, 'baseline-invalid-landing');
      assert.ok(landing);
      const baseline = { ...RED_MERGE_CHECK.checks![0]!, name: 'LANDING_CHECK' as const, scope: 'BASELINE' as const };
      const refuse = async (job: IntegrationJobCommand, result: Failure, message: RegExp) => {
        await assert.rejects(stack.jobs.applyResult(job.jobId, w.runnerId, {
          claimGeneration: job.claimGeneration, leaseOwner: job.leaseOwner, ...result,
        }, w.ownerId), (error: unknown) => {
          assert.ok(error instanceof IntegrationJobRefused);
          assert.equal(error.refusal, 'INVALID_RESULT');
          assert.match(error.message, message);
          return true;
        });
        const row = await stack.db.projectIntegrationJob.findUniqueOrThrow({ where: { id: job.jobId } });
        assert.equal(row.state, 'RUNNING');
        assert.equal(row.baselineRed, false);
      };
      await refuse(landing, { ...RED_MERGE_CHECK, state: 'ERROR', baselineRed: true, checks: [baseline] }, /CHECK_FAILED/);
      await refuse(landing, { ...RED_MERGE_CHECK, baselineRed: true }, /BASELINE check/);
      await report(stack, w, landing, LANDED);
      const [promotion] = await claim(stack, w, 'baseline-invalid-promotion');
      assert.equal(promotion?.kind, 'CHECK_PROMOTION');
      await refuse(promotion!, { ...RED_MERGE_CHECK, baselineRed: true, checks: [baseline] }, /only LAND_TASK/);
    } finally {
      await stack.db.$disconnect();
    }
  });


const BASELINE_RED: Failure = {
  ...RED_MERGE_CHECK,
  baselineRed: true,
  upstreamSha: 'f'.repeat(40),
  mainSyncSha: 'b'.repeat(40),
  checks: [
    { ...RED_MERGE_CHECK.checks![0]!, name: 'LANDING_CHECK', scope: 'COMBINED' },
    { ...RED_MERGE_CHECK.checks![0]!, name: 'LANDING_CHECK', scope: 'BASELINE', treeSha: '9'.repeat(40) },
  ],
};

test('K3-shaped and malformed baseline provenance degrades to ordinary CHECK_FAILED without holding or requeueing',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'baseline-rolling-compatibility');
      let cases = 0;
      for (const field of ['treeSha', 'upstreamSha', 'targetShaBefore'] as const) {
        for (const value of [undefined, null, 'not-a-sha', 'f'.repeat(41), 42]) {
          const failure: Failure = {
            ...BASELINE_RED,
            checks: BASELINE_RED.checks!.map((check) => field === 'treeSha' && check.scope === 'BASELINE'
              ? { ...check, treeSha: value as string | undefined }
              : { ...check }),
          };
          if (field !== 'treeSha') Object.assign(failure, { [field]: value });
          const failed = await failedLanding(stack, w, `${field}-${cases++}`, failure);
          const job = await stack.db.projectIntegrationJob.findUniqueOrThrow({ where: { id: failed.job.jobId } });
          assert.equal(job.state, 'CHECK_FAILED');
          assert.equal(job.baselineRed, false, `${field}: incomplete provenance is not attributed`);
          assert.equal(landingFailureClass(job), 'CHECK_FAILED');
          if (field !== 'treeSha') assert.equal(job[field], null, 'malformed tips do not reach SHA columns');
          const [item] = await stack.db.projectOpenItem.findMany({ where: { taskId: failed.task.taskId } });
          assert.equal(item?.kind, 'INTEGRATION_CHECK_FAILED');
          assert.equal(item?.dedupeKey, `ICF:${job.id}`, 'the ordinary per-job failure remains actionable');
          assert.equal((item?.payload as { failureClass?: string }).failureClass, 'CHECK_FAILED');
          assert.equal((await landings(stack.db, failed.task.taskId)).length, 1, 'J5: no next generation');
          const replay = await report(stack, w, failed.job, failure);
          assert.equal(replay.accepted, false, 'the accepted legacy result is terminal on replay');
        }
      }
      assert.equal(cases, 15);
      assert.equal(await stack.db.projectOpenItem.count({ where: { projectId: w.projectId, dedupeKey: { startsWith: 'ICB:' } } }), 0);
      assert.equal(await stack.db.projectIntegrationJob.count({ where: { projectId: w.projectId, state: 'QUEUED' } }), 0);
      assert.equal(await stack.db.projectIntegrationJobEvent.count({ where: {
        job: { projectId: w.projectId }, kind: 'ENQUEUED', data: { path: ['cause'], equals: 'BASELINE_HELD' },
      } }), 0);
    } finally {
      await stack.db.$disconnect();
    }
  });

for (const ending of ['fix landed', 'retry', 'resolve'] as const) {
  test(`K4/K5: one baseline item holds two deliveries; ${ending} releases them in queue order`,
    { skip, timeout: 180_000 }, async () => {
      const stack = await connect();
      try {
        const w = await world(stack, `baseline-${ending.replace(' ', '-')}`);
        const first = await failedLanding(stack, w, 'first', BASELINE_RED);
        const item = await stack.db.projectOpenItem.findFirstOrThrow({
          where: { projectId: w.projectId, kind: 'INTEGRATION_CHECK_FAILED', state: 'OPEN' },
        });
        const failed = await stack.db.projectIntegrationJob.findUniqueOrThrow({ where: { id: first.job.jobId } });
        assert.equal(item.dedupeKey, `ICB:${failed.serialKey}:${failed.upstreamSha}:${failed.targetShaBefore}`);
        const message = (payload: unknown) => openItemMessage({
          id: item.id, kind: 'INTEGRATION_CHECK_FAILED', title: item.title, projectId: w.projectId,
          taskId: item.taskId, payload,
        });
        const deliveredText = message(item.payload);
        const second = await doneTask(stack, w, 'second');
        assert.equal((await claim(stack, w, 'held')).length, 0, 'OPEN baseline holds later tasks too');
        // A report already in flight from an older dispatcher can still arrive. Seed only its claim
        // fence, then use the production result transaction; current dispatch must refuse it above.
        const secondJob = (await landings(stack.db, second.taskId))[0]!;
        await stack.db.projectIntegrationJob.update({ where: { id: secondJob.id }, data: {
          state: 'RUNNING', phase: 'CHECK', claimGeneration: 1, claimLeaseOwner: 'older-dispatcher',
          claimedAt: new Date(), heartbeatAt: new Date(), startedAt: new Date(),
        } });
        await report(stack, w, { ...first.job, jobId: secondJob.id, claimGeneration: '1', leaseOwner: 'older-dispatcher' }, BASELINE_RED);
        const items = await stack.db.projectOpenItem.findMany({ where: {
          projectId: w.projectId, kind: 'INTEGRATION_CHECK_FAILED', state: 'OPEN',
        } });
        assert.equal(items.length, 1);
        const payload = items[0]!.payload as unknown as {
          heldTaskIds: string[]; baseline: { upstreamSha: string; targetSha: string; mergeTreeSha: string; check: IntegrationCheckResult };
        };
        assert.deepEqual(payload.heldTaskIds, [first.task.taskId, second.taskId]);
        assert.deepEqual(payload.baseline, { upstreamSha: failed.upstreamSha, targetSha: failed.targetShaBefore,
          mergeTreeSha: '9'.repeat(40), check: BASELINE_RED.checks![1] });
        assert.equal(message(payload), deliveredText, 'G6: appending a held task changes no delivery bytes');
        const held = await stack.db.projectIntegrationJob.findMany({
          where: { projectId: w.projectId, kind: 'LAND_TASK', state: 'QUEUED' },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        assert.equal(held.length, 2);
        assert.deepEqual(held.map((job) => job.taskId), [first.task.taskId, second.taskId]);
        for (const job of held) {
          const event = await stack.db.projectIntegrationJobEvent.findFirstOrThrow({ where: { jobId: job.id, key: 'enqueued' } });
          assert.equal((event.data as { cause: string }).cause, 'BASELINE_HELD');
          await assert.rejects(stack.db.projectIntegrationJobEvent.create({ data: {
            jobId: job.id, key: 'invalid-cause', kind: 'ENQUEUED', text: 'invalid cause', data: { cause: 'UNKNOWN' },
          } }), /project_integration_job_event_enqueue_cause_chk/);
          await assert.rejects(stack.db.projectIntegrationJobEvent.create({ data: {
            jobId: job.id, key: 'invalid-baseline-kind', kind: 'ENQUEUED', text: 'invalid kind',
            data: { cause: 'BASELINE_HELD', kind: 'CHECK_PROMOTION' },
          } }), /project_integration_job_event_baseline_held_chk/);
        }
        const views = await readTaskIntegrationViews(stack.db as PrismaService, w.ownerId, w.projectId,
          [first.task.taskId, second.taskId]);
        for (const taskId of [first.task.taskId, second.taskId]) {
          assert.equal(views.get(taskId)!.state, 'QUEUED', 'baseline red is a queue hold, not a task failure');
          const reason = views.get(taskId)!.landTask!.blockingReason!;
          assert.equal(reason.code, 'WAITING_BASELINE');
          assert.equal(reason.openItemId, item.id);
          assert.match(reason.summary, /2 landings/);
          assert.ok(reason.summary.includes(item.id));
        }
        assert.equal((await claim(stack, w, 'reader-and-dispatch')).length, 0);
        await receiveOpenItem(stack.db, item.id);
        const list = await stack.openItems.list(w.ownerId, w.projectId);
        const visible = [...list.needsYou, ...list.withCoordinator].find((row) => row.itemId === item.id)!;
        assert.deepEqual(visible.baseline, payload.baseline);
        assert.deepEqual(visible.heldTaskIds, payload.heldTaskIds);

        // All J-T1b gates still apply even though the newest generation is already QUEUED.
        assert.equal((await denied(() => retry(stack, w, first.task.taskId, ''))).status, 400);
        assert.equal((await denied(() => retry(stack, w, first.task.taskId, 'fixed', second.sessionId))).status, 403);
        await stack.db.projectOpenItem.update({ where: { id: item.id }, data: { assignee: 'OWNER', escalateAt: null } });
        const ownedRefusal = await denied(() => retry(stack, w, first.task.taskId, 'fixed'));
        assert.equal(ownedRefusal.status, 409);
        assert.equal(ownedRefusal.code, 'INTEGRATION_RETRY_OWNER_ITEM');
        await stack.db.projectOpenItem.update({ where: { id: item.id }, data: { assignee: 'COORDINATOR', escalateAt: item.escalateAt } });

        if (ending === 'fix landed') {
          await stack.db.projectOpenItem.update({ where: { id: item.id }, data: { assignee: 'OWNER', escalateAt: null } });
          const fix = await doneTask(stack, w, 'baseline-fix');
          await stack.db.task.update({ where: { id: fix.taskId }, data: { fixesOpenItemId: item.id } });
          const fixViews = await readTaskIntegrationViews(stack.db as PrismaService, w.ownerId, w.projectId, [fix.taskId]);
          assert.notEqual(fixViews.get(fix.taskId)!.landTask!.blockingReason?.code, 'WAITING_BASELINE');
          const [claimed] = await claim(stack, w, 'fix-exempt');
          assert.equal(claimed?.jobId, (await landings(stack.db, fix.taskId))[0]!.id);
          await report(stack, w, claimed!, LANDED);
        } else if (ending === 'retry') {
          const released = await retry(stack, w, first.task.taskId, 'the upstream baseline is repaired');
          assert.equal(released.jobId, held[0]!.id);
          assert.equal((await landings(stack.db, first.task.taskId)).length, 2, 'no third generation');
        } else {
          await stack.openItems.resolveOpenItem(w.ownerId, w.projectId, item.id,
            { note: 'the baseline has been repaired; release the queued landings' },
            { kind: 'SESSION', sessionId: w.coordinatorSessionId });
        }
        const closed = await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: item.id } });
        assert.equal(closed.state, 'RESOLVED');
        assert.equal(closed.resolution, ending === 'fix landed' ? 'LANDED' : ending === 'retry' ? 'RETRIED' : 'HANDLED');
        assert.equal(closed.resolvedBy, ending === 'fix landed' ? 'PLATFORM' : 'COORDINATOR');
        for (const expected of held) {
          const jobs = await claim(stack, w, `resumed-${expected.id}`);
          const next = jobs.find((job) => job.kind === 'LAND_TASK');
          assert.equal(next?.jobId, expected.id, 'released landings follow their enqueue order');
          await report(stack, w, next!, RED_MERGE_CHECK);
          assert.equal((await landings(stack.db, expected.taskId!)).length, 2,
            'J5: a task-owned red still queues no next generation');
        }
      } finally {
        await stack.db.$disconnect();
      }
    });
}

/**
 * 2026-11-26, project 354EYHJTnEWkqJ4CeyjlH, task 354FnwOeMe3wToFoLct6h: the task filed to fix an OPEN baseline
 * item is exempt from its hold, so K5 queues it no held generation. When its own landing came back baseline-red
 * under a new (U, T0) — main had moved — it opened its own ICB item, and `integration_retry` of it answered 500
 * (P2025: the baseline branch looked for a QUEUED generation nobody had queued). The retry queues exactly one next
 * generation itself and closes that item RETRIED; the original baseline item stays OPEN and holds the others.
 */
for (const door of ['coordinator', 'owner'] as const) {
  test(`K5: the ${door}'s retry of a baseline fix whose own landing is baseline-red queues its next generation`,
    { skip, timeout: 180_000 }, async () => {
      const stack = await connect();
      try {
        const w = await world(stack, `baseline-fix-retry-${door}`);
        const held = await failedLanding(stack, w, 'held', BASELINE_RED);
        const original = (await itemsOf(stack.db, held.task.taskId))[0]!;
        const fix = await doneTask(stack, w, 'baseline-fix');
        await stack.db.task.update({ where: { id: fix.taskId }, data: { fixesOpenItemId: original.id } });
        const [claimed] = await claim(stack, w, 'fix-exempt');
        const failedFix = (await landings(stack.db, fix.taskId))[0]!;
        assert.equal(claimed?.jobId, failedFix.id, 'the fix is exempt from the hold it was filed against');
        const movedUpstream = '7'.repeat(40);
        assert.equal((await report(stack, w, claimed!, { ...BASELINE_RED, upstreamSha: movedUpstream })).accepted, true);

        // The state production was in: generation 1 CHECK_FAILED, nothing queued, the fix's own baseline item OPEN.
        assert.deepEqual((await landings(stack.db, fix.taskId)).map((job) => [job.generation, job.state]),
          [[1, 'CHECK_FAILED']], 'K5 queues a baseline fix no held generation');
        const [own] = await itemsOf(stack.db, fix.taskId);
        assert.equal(own?.state, 'OPEN');
        assert.equal(own?.integrationJobId, failedFix.id);
        assert.equal(own?.payload.failureClass, 'BASELINE_RED');
        assert.notEqual(own?.id, original.id, 'a new (U, T0) opens its own baseline item');
        if (door === 'owner') {
          await stack.db.projectOpenItem.update({ where: { id: own!.id }, data: { assignee: 'OWNER', escalateAt: null } });
        }

        const reason = 'the merge check now runs go test with -timeout 30m; the red was its 10-minute default';
        const rerun = door === 'owner'
          ? await ownerRetry(stack, w, fix.taskId, reason)
          : await retry(stack, w, fix.taskId, reason);
        const after = await landings(stack.db, fix.taskId);
        assert.equal(after.length, 2, 'exactly one next generation');
        const next = after[1]!;
        assert.equal(rerun.jobId, next.id);
        assert.equal(rerun.generation, 2);
        assert.equal(rerun.failureClass, 'BASELINE_RED');
        assert.equal(rerun.retryOfJobId, failedFix.id);
        assert.equal(next.state, 'QUEUED');
        assert.equal(next.retryOfJobId, failedFix.id);
        assert.equal(next.retryFailureClass, 'BASELINE_RED');
        assert.equal(next.retryReason, reason);
        assert.equal(next.retryRequestedBySessionId, door === 'owner' ? null : w.coordinatorSessionId);
        assert.equal(next.retryRequestedByUserId, door === 'owner' ? w.ownerId : null);
        const closed = (await itemsOf(stack.db, fix.taskId)).find((item) => item.id === own!.id)!;
        assert.equal(closed.state, 'RESOLVED');
        assert.equal(closed.resolution, 'RETRIED');
        assert.equal(closed.resolvedBy, door === 'owner' ? 'USER' : 'COORDINATOR');
        assert.equal(closed.resolutionNote, reason);
        assert.equal((await itemsOf(stack.db, held.task.taskId))[0]?.state, 'OPEN', 'the original baseline item still holds');

        const again = await denied(() => (door === 'owner'
          ? ownerRetry(stack, w, fix.taskId, reason)
          : retry(stack, w, fix.taskId, reason)));
        assert.equal(again.status, 409, 'a second press queues nothing beside it');
        assert.equal(again.code, 'INTEGRATION_RETRY_IN_FLIGHT');
        assert.equal((await landings(stack.db, fix.taskId)).length, 2);

        const [resumed] = await claim(stack, w, 'fix-rerun');
        assert.equal(resumed?.jobId, next.id, 'the rerun is claimed; the held landing still waits');
        await report(stack, w, resumed!, LANDED);
        const landed = await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: original.id } });
        assert.equal(landed.resolution, 'LANDED', 'the fix landing closes the item it was filed against');
      } finally {
        await stack.db.$disconnect();
      }
    });
}
