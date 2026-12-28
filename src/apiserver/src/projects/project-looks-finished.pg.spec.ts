/**
 * Project closing, D4 and D5, on real PostgreSQL: a project that LOOKS finished and that Orbit still
 * cannot record done — why each criterion is not on main, who is told, and in what order.
 *
 * WHY THIS EXISTS
 * ---------------
 * On 2026-10-01 a project had every criterion met and every task settled, and the projection kept
 * withholding DONE because its go-live task had made no commits: no receipt could ever put that
 * criterion on `main`. Its "Why is this project not done?" card counted the same gap twice and
 * suggested forging a merge receipt; nobody who could act was told; and the one-shot judgment the
 * settled project opened — in the minutes between the work landing on the project branch and that
 * branch reaching main — filed a needless "merge into main" task against the criterion that was met.
 *
 * WHAT IT WITNESSES, AND THROUGH WHICH DOORS
 * ------------------------------------------
 *   (1) Every criterion's landing reason, as `derivedDone` serves it: one project with a criterion in
 *       each state, read through `readDerivedProjectDone` and through `GET /projects/:id`, which must
 *       agree, with every count added up once. The paired control is the criterion on main, whose
 *       reason is null.
 *   (2) A project that looks finished: the coordinator conversation receives the settled fact as a
 *       message naming each criterion Orbit cannot prove and why, and asking it to request done or go
 *       and do the work — and no judgment session opens. Driven through the runner's own doors: the
 *       last task's acceptance command derives DONE, which queues its landing in the same transaction;
 *       while that landing is in flight NOTHING is said to anybody; the line's answer is posted on
 *       the route a runner posts it, and that is when the coordinator is told.
 *   (3) The escalation, read through the session list: nothing before the project's
 *       `exceptionEscalationSeconds` have run out since the delivery; "Record as done…"
 *       (`RECORD_AS_DONE`) on the coordinator's row after; nothing while a request to record it done
 *       is open; nothing once the owner has recorded it done.
 *   (4) A landing that puts the last work on the project branch queues the merge into main BEFORE
 *       the settled fact is derived, so the project never looks finished in that gap.
 *   (5) A judgment opened because a project's tasks settled files no task while a landing is in
 *       flight, and the same task is filed once nothing is.
 *   (6) Unmet criteria are counted apart: over contracts/unmet-criteria-counts.fixtures.json (a project
 *       shaped like Coordinator handoff v2), `derivedDone.counts` tallies only the met criterion by
 *       landing, while `withheld` and the done check answer over every criterion, as before.
 *
 * Not destructive: every case owns freshly generated ids and asserts over its own project.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/project-looks-finished.pg.spec.ts
 */
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  CreatorType,
  PrismaClient,
  ProjectStatus,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import {
  IntegrationJobCommand,
  IntegrationJobResultRequest,
  RunEventType,
  RunStatus as SharedRunStatus,
} from '@orbit/shared';
import { Client } from 'pg';

import { isReleasedStatus } from '../common/session-release';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { ReaperService } from '../realtime/reaper.service';
import { RealtimeService } from '../realtime/realtime.service';
import { IntegrationJobRelay } from '../runner-api/integration-job-relay';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import { CompletionInputRouter } from './completion-input-router.service';
import { DependentReadyProducer } from './dependent-ready.producer';
import { TaskRunStoppedProducer } from './task-run-stopped.producer';
import { CoordinatorFactQueueService } from './coordinator-fact-queue.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { CoordinatorDeliveryService, coordinatorDeliveryTurnId } from './coordinator-delivery.service';
import { CoordinatorJudgmentService } from './coordinator-judgment.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { CoordinatorWakeService } from './coordinator-wake.service';
import { CriterionReadyProducer } from './criterion-ready.producer';
import { CriterionUnlandedProducer } from './criterion-unlanded.producer';
import { readOwnerDecisionSignals } from './owner-decision-signal';
import { criterionKeyOf } from './project-acceptance';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { readDerivedProjectDone } from './project-done-derived';
import { doneReadiness, readDoneState } from './project-done-request';
import { projectsToRecordAsDone, readProjectFinish } from './project-looks-finished';
import { readOwnerCards } from '../push/owner-cards';
import { branchName } from './project-criterion-landing';
import { INTEGRATION_JOB_CLAIM } from './project-integration-job';
import { configureProjectIntegration } from './project-integration-line';
import { ProjectOpenItemService } from './project-open-item.service';
import { ProjectPromotionService } from './project-promotion.service';
import { ProjectTasksSettledProducer } from './project-tasks-settled.producer';
import { ProjectsService } from './projects.service';
import { TaskExceptionInputProducer } from './task-exception-input.producer';
import { WakeDispositionService } from './wake-disposition.service';
import '../test-support/dequeue-under-lease';
import { settleDeliveredIdentityAfterFinish } from './project-integration-job';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { fixtureFacts } from '../test-support/session-word';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

/** A full 40-hex object name, the only kind a receipt or a job accepts. */
const sha = (nibble: string) => nibble.repeat(40);

/** The verification method every criterion here declares; never the thing under test. */
const METHOD = 'A person reads it and says whether it holds';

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
  projects: ProjectsService;
  acceptance: ProjectAcceptanceService;
  openItems: ProjectOpenItemService;
  /** The receipt writer, behind the same router a task write knocks on. */
  receipts: MergeReceiptService;
  /** The route a runner posts an integration job's result on, with every post-commit edge wired. */
  api: RunnerApiController;
  /** The reaper, with the same router behind it as production gives it. */
  reaper: ReaperService;
  /** The heartbeat's half of the integration queue: what a runner claims and reports on. */
  jobs: IntegrationJobRelay;
}

/**
 * The production wiring over one client: the real completion-input router behind task writes and
 * receipts, the settled-task producer with both of its carriers, and the runner route that posts a
 * landing's result — considering the next merge into main, then deriving the facts.
 */
async function connect(): Promise<Stack> {
  await verifyDisposableDatabase();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const convergence = new CoordinatorConvergenceService(prisma);
  const judgments = new CoordinatorJudgmentService(prisma, new CoordinatorWakeService(prisma), sessions);
  const deliveries = new CoordinatorDeliveryService(prisma, new CoordinatorWakeService(prisma), sessions);
  const router = new CompletionInputRouter(
    new CoordinatorWakeService(prisma),
    new ProjectTasksSettledProducer(prisma, judgments, convergence, deliveries),
    new TaskExceptionInputProducer(prisma, convergence),
    new CriterionReadyProducer(prisma, convergence),
    new WakeDispositionService(prisma, judgments, deliveries),
    new CriterionUnlandedProducer(prisma, convergence),
  );
  const openItems = new ProjectOpenItemService(prisma, sessions);
  const recoveryDelivery = new CoordinatorDeliveryService(prisma, new CoordinatorWakeService(prisma), sessions);
  const recovery = new CoordinatorFactQueueService(
    prisma, recoveryDelivery,
    new TaskRunStoppedProducer(prisma, convergence, recoveryDelivery),
    new DependentReadyProducer(prisma, convergence, recoveryDelivery),
    new ProjectTasksSettledProducer(prisma,
      new CoordinatorJudgmentService(prisma, new CoordinatorWakeService(prisma), sessions), convergence, recoveryDelivery),
  );
  const tasks = new TasksService(prisma, sessions, realtime, undefined, router, undefined, openItems);
  Object.assign(tasks, { coordinatorFacts: recovery });
  const acceptance = new ProjectAcceptanceService(prisma);
  const projects = new ProjectsService(prisma, acceptance, sessions);
  const receipts = new MergeReceiptService(prisma, router);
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
    receipts,
    sessions,
    openItems,
    jobs,
    undefined,
    new ProjectPromotionService(prisma),
  );
  Object.assign(api, { coordinatorFacts: recovery });
  const reaper = new ReaperService(prisma, realtime, openItems, undefined, undefined, undefined, undefined, router);
  return { db, sessions, tasks, projects, acceptance, openItems, receipts, api, reaper, jobs };
}

interface World {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  projectId: string;
  coordinatorSessionId: string;
}

/**
 * One owner, one runner, one project that integrates on a branch of its own, and the PARKED
 * conversation it is coordinated from. The line is chosen through the owner's settings door, the
 * criteria are stated through the owner's write and confirmed at the owner's door — which is also
 * what starts the project — so every fact below is produced the way the product produces it.
 */
async function world(stack: Stack, label: string, criteria: string[]): Promise<World & {
  keys: string[];
}> {
  const db = stack.db;
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@looks-finished.invalid`, name: label, passwordHash: 'x' },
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
      title: `协调：${label}`,
      prompt: `协调：${label}`,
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
      content: `协调：${label}`,
      status: 'ANSWERED',
    },
  });
  await db.project.create({
    data: {
      id: projectId,
      ownerId,
      title: `${label} project`,
      goal: 'a project that is finished says so, and one that only looks finished asks',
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
  // A line that has been integrating for a while, as a project nearing its end has: a DONE here is
  // not the beat that starts it, so it queues its own landing and back-fills nobody else's (L3).
  await db.projectCodebase.updateMany({
    where: { projectId, slot: 'primary' },
    data: { integrationStartedAt: new Date(Date.now() - 60_000) },
  });
  await stack.projects.update(ownerId, projectId, {
    acceptanceCriteriaItems: criteria.map((text) => ({ text, verificationMethod: METHOD })),
  } as never);
  const standing = await stack.acceptance.standardSetConfirmation(ownerId, projectId);
  await stack.acceptance.confirmStandardSet(ownerId, projectId, {
    criteriaDigest: standing.currentVersion.digest,
  });
  const definitions = await db.projectAcceptanceCriterionDefinition.findMany({
    where: { projectId }, orderBy: { ordinal: 'asc' }, select: { id: true },
  });
  return {
    ownerId, runnerId, workspaceId, projectId, coordinatorSessionId,
    keys: definitions.map((definition) => criterionKeyOf(definition.id)),
  };
}

/** One EXECUTABLE task serving `criterionKey`, filed through the product with no run on it yet. */
async function servingTask(stack: Stack, w: World, criterionKey: string, title: string) {
  return stack.tasks.create(w.ownerId, {
    title,
    projectId: w.projectId,
    criterionKey,
    completionCriterion: 'EXECUTABLE',
    acceptanceCommand: 'true',
    acceptanceExpectedExitCode: 0,
    autoRunWhenReady: false,
  } as never);
}

/** A run of that task, as the runner left it: a worktree on `branch`, or none at all; `reported` is
 *  what it reported as changed. */
async function workSession(
  stack: Stack,
  w: World,
  taskId: string,
  branch: string | null,
  status: RunStatus = RunStatus.SUCCEEDED,
  reported?: string[],
): Promise<string> {
  const id = randomUUID();
  await stack.db.session.create({
    data: {
      id,
      ownerId: w.ownerId,
      creatorId: w.ownerId,
      taskId,
      workspaceId: w.workspaceId,
      assignedRunnerId: w.runnerId,
      title: `ran ${branch ?? 'no worktree'}`,
      prompt: 'do the work',
      provider: 'claude',
      turnState: turnStateOfWord(status),
      dispatchOrigin: SessionDispatchOrigin.USER,
      startsTaskWork: true,
      startedAt: new Date(),
      // A run that ended has finished: its finish is what settles the work (§10.5 O-L4 3), and a DONE
      // over work that has not finished decides its landing at that finish (§12.15 P-M1).
      ...(isReleasedStatus(status)
        ? { finishedAt: new Date()}
        : {}),
      ...(branch ? { branch, isolationStatus: 'worktree', baseSha: sha('b') } : {}),
      ...(reported ? { changedFiles: reported } : {}),
    },
  });
  return id;
}

/**
 * Settle an EXECUTABLE task the way `runnerApi.turnComplete` settles one: a compare-and-set through
 * 0193/0230's BEFORE UPDATE fence, which says nothing about any branch.
 */
async function settleExecutable(stack: Stack, taskId: string): Promise<void> {
  const written = await stack.db.$executeRaw`
    UPDATE "task" SET "status" = 'DONE'
     WHERE "id" = ${taskId}::uuid
       AND "status" IN ('OPEN', 'IN_PROGRESS')
       AND "completion_criterion" = 'EXECUTABLE'
       AND "acceptance_command" = 'true'
       AND "acceptance_expected_exit_code" = 0`;
  assert.equal(written, 1, 'the EXECUTABLE task must reach DONE through the DONE fence');
}

/** A task that is DONE and whose branch a receipt puts on main: a criterion's work, on main. */
async function onMain(stack: Stack, w: World, criterionKey: string, label: string) {
  const task = await servingTask(stack, w, criterionKey, label);
  const sessionId = await workSession(stack, w, task.id, `orbit/${label}`);
  await settleExecutable(stack, task.id);
  await stack.receipts.record(w.ownerId, sessionId, {
    result: 'MERGED',
    sourceSha: sha('1'),
    targetBranch: 'main',
    targetShaBefore: sha('2'),
    targetShaAfter: sha('3'),
  }, 'AGENT');
  return task.id;
}

/** The project branch's short name, the way a receipt spells its target — read off the binding the
 *  owner's settings door wrote, rather than guessed. */
async function projectBranch(stack: Stack, w: World): Promise<string> {
  const codebase = await stack.db.projectCodebase.findFirstOrThrow({
    where: { projectId: w.projectId, slot: 'primary' }, select: { integrationRef: true },
  });
  return branchName(codebase.integrationRef);
}

/** A landing or promotion row, written the way the queue writes one — for the cases that only need
 *  the queue to HOLD something rather than to run it. */
async function queuedJob(
  stack: Stack,
  w: World,
  kind: 'LAND_TASK' | 'CHECK_PROMOTION',
  taskId: string | null,
  state: string = 'QUEUED',
): Promise<string> {
  const codebase = await stack.db.projectCodebase.findFirstOrThrow({
    where: { projectId: w.projectId, slot: 'primary' },
    select: { id: true, canonicalRepoUrl: true, integrationRef: true, upstreamRef: true },
  });
  const id = randomUUID();
  await stack.db.projectIntegrationJob.create({
    data: {
      id,
      projectId: w.projectId,
      ownerId: w.ownerId,
      codebaseId: codebase.id,
      kind,
      taskId,
      serialKey: `fixture:${codebase.canonicalRepoUrl}:${kind}:${id}`,
      targetRef: kind === 'LAND_TASK' ? codebase.integrationRef : codebase.upstreamRef,
      upstreamRef: codebase.upstreamRef,
      sourceRef: kind === 'LAND_TASK' ? `refs/heads/orbit/${id}` : codebase.integrationRef,
      state,
      idempotencyKey: `fixture:${id}`,
    },
  });
  return id;
}

/** The settled-task wakes this project's ledger holds. */
function settledWakes(stack: Stack, w: World) {
  return stack.db.projectCoordinatorWake.findMany({
    where: { projectId: w.projectId, event: 'PROJECT_TASKS_SETTLED' },
    select: { id: true, status: true, sessionId: true, idempotencyKey: true, updatedAt: true, refusalCode: true, delivery: true },
    orderBy: { createdAt: 'asc' },
  });
}

/** Sessions a wake opened for this project: one-shot judgments. */
function judgmentSessions(stack: Stack, w: World) {
  return stack.db.session.findMany({
    where: { ownerId: w.ownerId, dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR },
    select: { id: true, prompt: true },
  });
}

/** The coordinator conversation's row as the session list serves it. */
async function coordinatorRow(stack: Stack, w: World) {
  const rows = await stack.sessions.list(w.ownerId, {}) as unknown as Array<{
    id: string; pendingApprovals: number; waitingKind?: string | null;
  }>;
  const row = rows.find((s) => s.id === w.coordinatorSessionId);
  assert.ok(row, 'the coordinator conversation is in this owner’s Open list');
  return row;
}

/** The Needs-you signals that name this project. */
async function signalsFor(stack: Stack, w: World) {
  return (await readOwnerDecisionSignals(stack.db as never, w.ownerId))
    .filter((signal) => signal.projectId === w.projectId);
}

// ── the runner's own doors, for the cases whose order of events IS the claim ───────────────────────

/** The turn a runner is handed next on a session, as its fetch asks for it. */
function dequeue(stack: Stack, sessionId: string, runnerId: string) {
  return (stack.api as unknown as {
    dequeueTurn: (
      sessionId: string,
      runnerId: string,
      leaseGeneration: string | null,
    ) => Promise<{ turnId: string; kind: string; content?: string; taskAcceptance?: boolean } | null>;
  }).dequeueTurn(sessionId, runnerId, null);
}

/**
 * The engine's reply to a turn it ran, up the door the runner posts its transcript to: a turn is
 * ANSWERED because something answered it.
 */
async function answerTurn(stack: Stack, runnerId: string, sessionId: string, turnId: string) {
  const last = await stack.db.runEvent.aggregate({ where: { sessionId }, _max: { seq: true } });
  await stack.api.events({ id: runnerId }, sessionId, {
    events: [{
      seq: (last._max.seq ?? 0) + 1,
      type: RunEventType.ASSISTANT,
      ts: new Date().toISOString(),
      turnId,
      payload: { text: 'the work is on the branch' },
    }],
  });
}

/**
 * One code task carried to the point where a runner holds its landing — every step a door a real
 * runner knocks on: its run ends, its acceptance command derives DONE, and THAT transaction queues
 * the landing on the project branch (§2.3 J-T1a); the session's finish is recorded; the heartbeat
 * hands the landing out. Returned before the runner answers, so a case can look at the project
 * while the landing is in flight.
 */
async function claimedLanding(
  stack: Stack,
  w: World,
  criterionKey: string,
  label: string,
  /** A task already filed, for a case that needs the project's whole plan filed before any of it
   *  settles; otherwise one is filed here. */
  filed?: { id: string },
) {
  const task = filed ?? await servingTask(stack, w, criterionKey, label);
  const branch = `orbit/${label}`;
  const sessionId = await workSession(stack, w, task.id, branch, RunStatus.RUNNING);
  const turnId = randomUUID();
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
  await answerTurn(stack, w.runnerId, sessionId, turnId);
  await stack.api.turnComplete({ id: w.runnerId }, sessionId, {
    turnId,
    status: SharedRunStatus.SUCCEEDED,
  });
  const acceptance = await dequeue(stack, sessionId, w.runnerId);
  assert.equal(acceptance?.taskAcceptance, true, 'the acceptance command was queued for this task');
  await stack.api.turnComplete({ id: w.runnerId }, sessionId, {
    turnId: acceptance!.turnId,
    status: SharedRunStatus.SUCCEEDED,
    subtype: 'shell',
    shellExitCode: 0,
    shellOutput: '',
  });
  const settled = await stack.db.task.findUniqueOrThrow({ where: { id: task.id }, select: { status: true } });
  assert.equal(settled.status, TaskStatus.DONE, 'the acceptance command agreed');
  // The runner commits a worktree when it FINISHES the session, and a landing is not handed over
  // before that (J-T1a): the finish, and where HEAD ended, are what the queue reads.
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
  const claimed = await stack.jobs.dispatch({
    runnerId: w.runnerId,
    leaseOwner: `lease-${label}`,
    draining: false,
    capabilities: [INTEGRATION_JOB_CLAIM],
  });
  assert.equal(claimed.length, 1, 'the DONE queued one landing, and the heartbeat handed it out');
  return { taskId: task.id, sessionId, job: claimed[0]! };
}

/** What the runner posts for a job, over the route it posts it on — every post-commit edge wired. */
async function report(
  stack: Stack,
  w: World,
  job: IntegrationJobCommand,
  result: Omit<IntegrationJobResultRequest, 'claimGeneration' | 'leaseOwner'>,
) {
  const answer = await stack.api.integrationJobResult({ id: w.runnerId }, job.jobId, {
    claimGeneration: job.claimGeneration,
    leaseOwner: job.leaseOwner,
    ...result,
  });
  assert.equal(answer.accepted, true, `the runner's answer was refused: ${JSON.stringify(answer)}`);
  return answer;
}

// ═══ (1) the reason every criterion is not on main ═══════════════════════════════════════════════

test('(1) derivedDone gives every criterion that is not on main its reason, and counts them once', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const stack = await connect();
  t.after(() => stack.db.$disconnect().catch(() => undefined));
  const w = await world(stack, 'reasons', [
    'on main', 'in flight', 'on the project branch', 'nothing to land', 'no receipt',
    'looks codeless', 'declared codeless',
  ]);
  const [ON_MAIN, IN_FLIGHT, ON_BRANCH, NOTHING, NO_RECEIPT, LOOKS_CODELESS, DECLARED] = w.keys;

  // On main: the paired control, whose work a receipt puts on the upstream — no reason at all.
  await onMain(stack, w, ON_MAIN!, 'on-main');

  // In flight: finished, and its landing onto the project branch is still queued.
  const moving = await servingTask(stack, w, IN_FLIGHT!, 'in-flight');
  await workSession(stack, w, moving.id, 'orbit/in-flight');
  await settleExecutable(stack, moving.id);
  await queuedJob(stack, w, 'LAND_TASK', moving.id);

  // On the project branch: a receipt says the line moved with it, and nothing takes it further.
  const branched = await servingTask(stack, w, ON_BRANCH!, 'on-branch');
  const branchedSession = await workSession(stack, w, branched.id, 'orbit/on-branch');
  await settleExecutable(stack, branched.id);
  await stack.receipts.record(w.ownerId, branchedSession, {
    result: 'MERGED',
    sourceSha: sha('4'),
    targetBranch: await projectBranch(stack, w),
    targetShaBefore: sha('5'),
    targetShaAfter: sha('6'),
  }, 'RUNNER');

  // Nothing to land: the 10-01 go-live task. Its landing answered that the branch carried nothing
  // of its own, on a line that had moved past the upstream — so the answer cannot say the tip is on
  // main — and wrote the ALREADY_MERGED receipt onto the project branch that answer writes. The
  // landing lane reads ON_INTEGRATION_LINE; the reason says what that means.
  const empty = await servingTask(stack, w, NOTHING!, 'nothing-to-land');
  const emptySession = await workSession(stack, w, empty.id, 'orbit/nothing-to-land');
  await settleExecutable(stack, empty.id);
  await queuedJob(stack, w, 'LAND_TASK', empty.id, 'NOTHING_TO_LAND');
  await stack.receipts.record(w.ownerId, emptySession, {
    result: 'ALREADY_MERGED',
    sourceSha: sha('7'),
    targetBranch: await projectBranch(stack, w),
    targetShaBefore: sha('7'),
  }, 'RUNNER');

  // No receipt: it ran a branch, and nothing anywhere says where that branch went.
  const unreceipted = await servingTask(stack, w, NO_RECEIPT!, 'no-receipt');
  await workSession(stack, w, unreceipted.id, 'orbit/no-receipt');
  await settleExecutable(stack, unreceipted.id);

  // Looks codeless: its run took no worktree at all, so no landing was ever queued — yet it reported
  // changes, which Orbit knows of and cannot place. (One that reported nothing delivered no commit and
  // has nothing to land, §12.15 P-M3.)
  const noBranch = await servingTask(stack, w, LOOKS_CODELESS!, 'looks-codeless');
  await workSession(stack, w, noBranch.id, null, RunStatus.SUCCEEDED, ['notes.md']);
  await settleExecutable(stack, noBranch.id);

  // Declared codeless and never ran: LANDED, with nothing of its own to land — because it delivered
  // no commit, not because of the flag (§12.15 P-M3).
  const definition = await stack.db.projectAcceptanceCriterionDefinition.findFirstOrThrow({
    where: { projectId: w.projectId, ordinal: 7 }, select: { id: true, revision: true },
  });
  assert.equal(criterionKeyOf(definition.id), DECLARED);
  const declared = await stack.db.task.create({
    data: {
      ownerId: w.ownerId,
      projectId: w.projectId,
      title: 'declared codeless',
      creatorType: CreatorType.USER,
      creatorId: w.ownerId,
      status: TaskStatus.OPEN,
      criterionDefinitionId: definition.id,
      criterionRevision: definition.revision,
      completionCriterion: 'EXECUTABLE',
      acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0,
      codeless: true,
    },
  });
  await settleExecutable(stack, declared.id);

  const derived = await readDerivedProjectDone(stack.db as unknown as PrismaService, w.ownerId, w.projectId);
  const byKey = new Map(derived.criteria.map((criterion) => [criterionKeyOf(criterion.definitionId), criterion]));
  const answer = (key: string | undefined) => {
    const criterion = byKey.get(key!);
    assert.ok(criterion, `criterion ${key} is not in the projection`);
    return [criterion.satisfied, criterion.landing, criterion.landingReason];
  };

  assert.deepEqual(answer(ON_MAIN), [true, 'LANDED', null], 'work on main by its own receipt has no reason');
  assert.deepEqual(answer(IN_FLIGHT), [true, 'UNKNOWN', 'IN_FLIGHT']);
  assert.deepEqual(answer(ON_BRANCH), [true, 'ON_INTEGRATION_LINE', 'ON_PROJECT_BRANCH']);
  assert.deepEqual(answer(NOTHING), [true, 'ON_INTEGRATION_LINE', 'NOTHING_TO_LAND'],
    'a branch with nothing on it is "nothing to land", not "on the project branch"');
  assert.deepEqual(answer(NO_RECEIPT), [true, 'UNKNOWN', 'NO_RECEIPT']);
  assert.deepEqual(answer(LOOKS_CODELESS), [true, 'UNKNOWN', 'NO_BRANCH']);
  assert.deepEqual(answer(DECLARED), [true, 'LANDED', 'NOTHING_TO_LAND'],
    'work that delivered no commit is LANDED, and the reason says it had nothing to land');

  // Counted once, from those answers: on main and every reason partition the criteria, so two
  // numbers on one card can no longer disagree about one gap.
  assert.deepEqual(derived.counts, {
    criteria: 7,
    met: 7,
    landed: 2,
    onMain: 1,
    byReason: { IN_FLIGHT: 1, ON_PROJECT_BRANCH: 1, NOTHING_TO_LAND: 2, NO_RECEIPT: 1, NO_BRANCH: 1, CODELESS: 0 },
  });
  assert.equal(
    derived.counts.onMain + Object.values(derived.counts.byReason).reduce((sum, n) => sum + n, 0),
    derived.counts.criteria,
  );
  assert.deepEqual(derived.withheld, ['CRITERION_UNLANDED']);

  // And the project document serves the SAME reading — one read model, whoever asks.
  const document = await stack.projects.get(w.ownerId, w.projectId) as unknown as {
    derivedDone: typeof derived;
  };
  assert.deepEqual(document.derivedDone, derived, 'project_get and the projection read differently');

  // The control for IN_FLIGHT: the landing ends, and the same criterion is "no receipt" again —
  // the reason follows the queue rather than being a property of the task.
  await stack.db.projectIntegrationJob.updateMany({
    where: { projectId: w.projectId, taskId: moving.id, state: 'QUEUED' },
    data: { state: 'CANCELLED' },
  });
  const after = await readDerivedProjectDone(stack.db as unknown as PrismaService, w.ownerId, w.projectId);
  assert.equal(
    after.criteria.find((criterion) => criterionKeyOf(criterion.definitionId) === IN_FLIGHT)?.landingReason,
    'NO_RECEIPT',
  );
});

// ═══ (2) and (3): looks finished → the coordinator, with every reason → the owner ════════════════

test('(2)(3) a project that looks finished is handed to its coordinator with every reason, then to its owner', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const stack = await connect();
  t.after(() => stack.db.$disconnect().catch(() => undefined));
  const w = await world(stack, 'looks-finished', [
    'the dispatcher change is on main',
    'the go-live walkthrough was done on production',
  ]);
  const [MAIN, GO_LIVE] = w.keys;

  // Both tasks are filed first, so the project settles exactly once: when the last of them does.
  const dispatcher = await servingTask(stack, w, MAIN!, 'dispatcher');
  const goLive = await servingTask(stack, w, GO_LIVE!, 'go-live');
  const dispatcherSession = await workSession(stack, w, dispatcher.id, 'orbit/dispatcher');
  await settleExecutable(stack, dispatcher.id);
  await stack.receipts.record(w.ownerId, dispatcherSession, {
    result: 'MERGED', sourceSha: sha('1'), targetBranch: 'main',
    targetShaBefore: sha('2'), targetShaAfter: sha('3'),
  }, 'AGENT');

  // ── the go-live task ends, and its DONE queues its landing: the work is in flight ──────────────
  let landing: IntegrationJobCommand | undefined;
  await t.test('(2a) while the last landing is in flight, nobody is told anything', async () => {
    // The go-live task: a run on a branch it committed nothing to.
    const { job } = await claimedLanding(stack, w, GO_LIVE!, 'go-live', goLive);
    assert.equal(job.kind, 'LAND_TASK');
    assert.deepEqual(await settledWakes(stack, w), [],
      'the settled project was told or judged while its work was still landing');
    assert.deepEqual(await judgmentSessions(stack, w), [],
      'a judgment opened in the gap between the landing and main — the 10-01 incident');
    const turns = await stack.db.conversationTurn.findMany({
      where: { sessionId: w.coordinatorSessionId, content: { contains: 'looks finished' } },
    });
    assert.deepEqual(turns, [], 'the coordinator was told the project looks finished mid-landing');
    landing = job;
  });

  await t.test('(2b) when the line says the go-live branch had nothing to land, the coordinator is told why the project is not done', async () => {
    assert.ok(landing, 'the landing of (2a) is the one this case answers');
    // A line that has moved past the upstream: the answer cannot say the branch's tip is on main,
    // so the go-live criterion stays off LANDED — the 10-01 state exactly.
    await report(stack, w, landing!, {
      state: 'NOTHING_TO_LAND',
      phase: 'REBASE',
      sourceSha: sha('b'),
      targetShaBefore: sha('8'),
      upstreamSha: sha('9'),
    });

    const wakes = await settledWakes(stack, w);
    assert.equal(wakes.length, 1, 'the settled fact was derived once the landing ended');
    assert.equal(wakes[0]!.status, 'DELIVERED',
      'a finished-looking project goes to the conversation that can ask, not to a judgment');
    assert.equal(wakes[0]!.sessionId, w.coordinatorSessionId);
    assert.deepEqual(await judgmentSessions(stack, w), [], 'and no judgment session was opened');

    const delivered = await stack.db.conversationTurn.findFirst({
      where: {
        sessionId: w.coordinatorSessionId,
        clientTurnId: coordinatorDeliveryTurnId(wakes[0]!.idempotencyKey),
      },
      select: { content: true },
    });
    assert.ok(delivered, 'the delivery names a turn the conversation does not have');
    const message = delivered.content ?? '';
    assert.match(message, /looks finished, but Orbit cannot record it Done by itself/);
    // Every criterion Orbit cannot prove, with its reason; the one on main is not a gap.
    assert.ok(
      message.includes(`“the go-live walkthrough was done on production” (key ${GO_LIVE}): NOTHING_TO_LAND`),
      `the go-live criterion's reason is missing:\n${message}`,
    );
    assert.equal(message.includes('“the dispatcher change is on main”'), false);
    assert.match(message, /2 acceptance criteria · 2 satisfied · 1 on main · 1 NOTHING_TO_LAND/);
    // The two things it may do.
    assert.match(message, /project_request_done/);
    assert.match(message, /Go and do the work/);
    // And what happens if it does neither, in the project's own window.
    assert.match(message, /exceptionEscalationSeconds \(currently 7200 seconds\)/);
    assert.match(message, /Record as done…/);

    const project = await stack.db.project.findUniqueOrThrow({
      where: { id: w.projectId }, select: { status: true },
    });
    assert.equal(project.status, ProjectStatus.OPEN, 'nothing records the project done for anybody');
  });

  // ── (3) and then the owner ─────────────────────────────────────────────────────────────────────
  await t.test('unread notifications wait through outages, retries, account queues and busy turns; recovery replaces a drained turn once', async () => {
    const [wake] = await settledWakes(stack, w);
    const originalKey = coordinatorDeliveryTurnId(wake!.idempotencyKey);
    const farFuture = new Date(Date.now() + 86_400_000);
    const due = (at = farFuture) => projectsToRecordAsDone(stack.db as unknown as PrismaService, w.ownerId, [w.projectId], at);
    for (const data of [
      { status: RunStatus.FAILED, lastTurnOutcome: 'FAILED', finishedAt: new Date(), retryAt: null },
      { status: RunStatus.AWAITING_INPUT, finishedAt: null, retryAt: new Date(Date.now() + 60_000) },
      { status: RunStatus.PENDING, retryAt: null },
      { status: RunStatus.RUNNING, retryAt: null },
    ]) {
      await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: fixtureFacts(data) });
      assert.equal((await due()).has(w.projectId), false, `${data.status} escalated an unread turn`);
      assert.deepEqual(await signalsFor(stack, w), []);
    }
    await stack.db.conversationTurn.update({
      where: { sessionId_clientTurnId: { sessionId: w.coordinatorSessionId, clientTurnId: originalKey } },
      data: { status: 'ANSWERED', deliveredAt: null },
    });
    await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: { turnState: null, finishedAt: null} });
    await Promise.all([stack.tasks.deliverLooksFinishedOwedTo(w.coordinatorSessionId), stack.tasks.deliverLooksFinishedOwedTo()]);
    const rebound = await stack.db.projectCoordinatorWake.findUniqueOrThrow({ where: { id: wake!.id } });
    const key = (rebound.delivery as { clientTurnId: string }).clientTurnId;
    assert.notEqual(key, originalKey);
    assert.equal(await stack.db.conversationTurn.count({ where: { sessionId: w.coordinatorSessionId, clientTurnId: key } }), 1);
    assert.equal((await due()).has(w.projectId), false, 'requeue did not start the window');
    const takenAt = new Date();
    await stack.db.conversationTurn.update({
      where: { sessionId_clientTurnId: { sessionId: w.coordinatorSessionId, clientTurnId: key } },
      data: { deliveredAt: takenAt, status: 'IN_FLIGHT' },
    });
    assert.equal((await due(new Date(takenAt.getTime() + 7_199_999))).has(w.projectId), false);
    assert.equal((await due(new Date(takenAt.getTime() + 7_200_000))).get(w.projectId)?.getTime(), takenAt.getTime() + 7_200_000);
    // A true end and Trash bypass even an unread turn's missing deadline.
    await stack.db.conversationTurn.update({
      where: { sessionId_clientTurnId: { sessionId: w.coordinatorSessionId, clientTurnId: key } },
      data: { deliveredAt: null, status: 'ANSWERED' },
    });
    for (const data of [
      { status: RunStatus.FAILED, lastTurnOutcome: 'FAILED', finishedAt: new Date(), endReason: 'USER_ENDED', deletedAt: null },
      { status: RunStatus.AWAITING_INPUT, finishedAt: null, endReason: null, deletedAt: new Date() },
    ]) {
      await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: fixtureFacts(data) });
      assert.equal((await due()).has(w.projectId), true, 'a truly unavailable coordinator hands off immediately');
    }
    await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: { turnState: null, finishedAt: null, endReason: null, deletedAt: null } });
    await stack.db.conversationTurn.update({
      where: { sessionId_clientTurnId: { sessionId: w.coordinatorSessionId, clientTurnId: key } },
      data: { deliveredAt: takenAt, status: 'ANSWERED' },
    });
  });

  await t.test('(3a) inside the escalation window the owner is not asked', async () => {
    assert.deepEqual(await signalsFor(stack, w), [], 'the owner was asked before the window ran out');
    const row = await coordinatorRow(stack, w);
    assert.notEqual(row.waitingKind, 'RECORD_AS_DONE');
  });

  await t.test('(3b) once exceptionEscalationSeconds have passed with no request, the owner’s Needs you shows Record as done…', async () => {
    const [wake] = await settledWakes(stack, w);
    const delivery = await stack.db.projectCoordinatorWake.findUniqueOrThrow({ where: { id: wake!.id } });
    await stack.db.conversationTurn.update({
      where: { sessionId_clientTurnId: { sessionId: w.coordinatorSessionId, clientTurnId: (delivery.delivery as { clientTurnId: string }).clientTurnId } },
      data: { deliveredAt: new Date(Date.now() - 7_201_000) },
    });

    assert.deepEqual(await signalsFor(stack, w), [{
      sessionId: w.coordinatorSessionId,
      projectId: w.projectId,
      count: 1,
      kind: 'RECORD_AS_DONE',
    }], 'it lands on the conversation the card is drawn in, as Record as done…');
    const row = await coordinatorRow(stack, w);
    assert.equal(row.pendingApprovals, 1, 'the coordinator row lights');
    assert.equal(row.waitingKind, 'RECORD_AS_DONE', 'and says what is waiting: Record as done…');
    const tally = (await stack.sessions.workspaceSessionCounts(w.ownerId))
      .find((counts) => counts.workspaceId === w.workspaceId);
    assert.equal(tally?.needsYou, 1, 'and the workspace tally counts it');
  });

  /** A request to record the project done, as the coordinator's `project_request_done` leaves it:
   *  owner-assigned from birth, about the criteria that stand. */
  async function requestDone(): Promise<string> {
    const standing = await stack.acceptance.standardSetConfirmation(w.ownerId, w.projectId);
    const id = randomUUID();
    const now = new Date();
    await stack.db.projectOpenItem.create({
      data: {
        id,
        projectId: w.projectId,
        ownerId: w.ownerId,
        kind: 'DONE_REQUEST',
        state: 'OPEN',
        assignee: 'OWNER',
        assigneeReason: 'DEFAULT',
        askedBySessionId: w.coordinatorSessionId,
        dedupeKey: 'DONE_REQUEST',
        title: 'Is this project done?',
        payload: {
          criteriaDigest: standing.currentVersion.digest,
          judgment: 'The goal is met; the go-live had nothing to land.',
          gaps: [{ criterionKey: GO_LIVE, whyNotProven: 'its task made no commits' }],
        },
        waitingSince: now,
        assignedAt: now,
        escalateAt: null,
      },
    });
    return id;
  }
  const recordAsDone = async () =>
    (await signalsFor(stack, w)).some((signal) => signal.kind === 'RECORD_AS_DONE');

  let requestId = '';
  await t.test('(3c) a request to record it done takes it back off the owner’s Needs you', async () => {
    requestId = await requestDone();
    assert.equal(await recordAsDone(), false,
      'Record as done… stood beside an open request to record the project done');
  });

  await t.test('(3d) declining a request holds RECORD_AS_DONE off for that state, and active coordinator turns suppress it', async () => {
    // Anchor the prior wake 20s ago and decline 10s ago so both sit cleanly in the past.
    await stack.db.projectCoordinatorWake.updateMany({
      where: { projectId: w.projectId, event: 'PROJECT_TASKS_SETTLED' },
      data: { updatedAt: new Date(Date.now() - 20_000) },
    });
    // Declining a DONE_REQUEST holds RECORD_AS_DONE off for the declined (criteriaDigest, stateDigest)
    // so saying "Not yet…" never immediately flashes into an un-declinable RECORD_AS_DONE card.
    await stack.db.projectOpenItem.update({
      where: { id: requestId },
      data: {
        state: 'RESOLVED',
        resolution: 'DECLINED',
        resolvedAt: new Date(Date.now() - 10_000),
        resolvedBy: 'USER',
        resolvedByUserId: w.ownerId,
        resolutionNote: 'Wait until the deployment check finishes.',
      },
    });
    assert.equal(await recordAsDone(), false,
      'declining a DONE_REQUEST must hold RECORD_AS_DONE off for the same project state');

    // A brand-new PROJECT_TASKS_SETTLED wake arriving AFTER the decline starts a fresh cycle.
    await stack.db.projectCoordinatorWake.updateMany({
      where: { projectId: w.projectId, event: 'PROJECT_TASKS_SETTLED' },
      data: { updatedAt: new Date(Date.now() - 1_000) },
    });
    assert.equal(await recordAsDone(), true,
      'a new settled wake after the decline can escalate RECORD_AS_DONE once its window passes');

    // A newer QUEUED/IN_FLIGHT turn (e.g. an owner chat reply) suppresses RECORD_AS_DONE while running.
    const followUpTurn = await stack.db.conversationTurn.create({
      data: {
        sessionId: w.coordinatorSessionId,
        seq: 99,
        clientTurnId: `owner-followup-${randomUUID()}`,
        content: 'Please land the branch onto main first.',
        status: 'IN_FLIGHT',
        createdAt: new Date(),
      },
      select: { id: true },
    });
    assert.equal(await recordAsDone(), false,
      'an active newer coordinator turn suppresses RECORD_AS_DONE');
    await stack.db.conversationTurn.update({
      where: { id: followUpTurn.id },
      data: { status: 'ANSWERED' },
    });
    assert.equal(await recordAsDone(), true);

    // Declining RECORD_AS_DONE directly via declineProjectDone (requestId: null, optional blank note)
    // clears RECORD_AS_DONE, records a durable decline row, and wakes the coordinator.
    const declined = await stack.openItems.declineProjectDone(w.ownerId, w.projectId, { requestId: null });
    assert.equal(declined.state, 'RESOLVED');
    assert.equal(declined.resolution, 'DECLINED');
    assert.ok(declined.note.length > 0, 'blank escalated decline synthesizes a concrete note');
    // Even after the coordinator finishes that decline turn, the state-bound hold keeps RECORD_AS_DONE off.
    await stack.db.conversationTurn.updateMany({
      where: { sessionId: w.coordinatorSessionId, status: { in: ['QUEUED', 'IN_FLIGHT'] } },
      data: { status: 'ANSWERED' },
    });
    assert.equal(await recordAsDone(), false,
      'declining RECORD_AS_DONE clears the signal and holds it off until the project changes');
  });

  await t.test('(3e) recording it done ends it', async () => {
    const standing = await stack.acceptance.standardSetConfirmation(w.ownerId, w.projectId);
    await stack.acceptance.recordProjectDone(w.ownerId, w.projectId, {
      requestId: null,
      criteriaDigest: standing.currentVersion.digest,
      acceptedGaps: [{ criterionKey: GO_LIVE!, whyNotProven: 'its task made no commits' }],
    });
    assert.deepEqual(await signalsFor(stack, w), [], 'a project recorded done still asked its owner');
  });
});

test('a looks-finished fact first raised during FAILED waits and is delivered on recovery without another project event', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const stack = await connect();
  t.after(() => stack.db.$disconnect().catch(() => undefined));
  const w = await world(stack, 'failed-first', ['the walkthrough is complete']);
  const task = await servingTask(stack, w, w.keys[0]!, 'walkthrough');
  const sessionId = await workSession(stack, w, task.id, 'orbit/walkthrough');
  await settleExecutable(stack, task.id);
  await queuedJob(stack, w, 'LAND_TASK', task.id, 'NOTHING_TO_LAND');
  await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date()} });
  await stack.receipts.record(w.ownerId, sessionId, {
    result: 'ALREADY_MERGED', sourceSha: sha('7'), targetBranch: await projectBranch(stack, w), targetShaBefore: sha('7'),
  }, 'RUNNER');
  const wakes = await settledWakes(stack, w);
  assert.equal(wakes.length, 1);
  assert.equal(wakes[0]!.refusalCode, 'DELIVERY_COORDINATOR_PAUSED');
  assert.deepEqual(await signalsFor(stack, w), []);
  await stack.tasks.deliverLooksFinishedOwedTo();
  assert.equal((await settledWakes(stack, w)).length, 1, 'paused scans do not write another refusal');
  await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: { turnState: null, finishedAt: null} });
  await Promise.all([stack.tasks.deliverLooksFinishedOwedTo(w.coordinatorSessionId), stack.tasks.deliverLooksFinishedOwedTo()]);
  const delivered = (await settledWakes(stack, w)).filter((wake) => wake.status === 'DELIVERED');
  assert.equal(delivered.length, 1);
  const key = (delivered[0]!.delivery as { clientTurnId: string }).clientTurnId;
  assert.equal(await stack.db.conversationTurn.count({ where: { sessionId: w.coordinatorSessionId, clientTurnId: key } }), 1);
  assert.equal((await projectsToRecordAsDone(stack.db as unknown as PrismaService, w.ownerId, [w.projectId], new Date(Date.now() + 86_400_000))).size, 0);
});

// ═══ (4) the gap between a landing and main ═══════════════════════════════════════════════════════

test('(4) a landing that leaves work on the project branch queues the merge into main before the settled fact is read', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const stack = await connect();
  t.after(() => stack.db.$disconnect().catch(() => undefined));
  const w = await world(stack, 'gap', ['the change reaches main']);
  const [ONLY] = w.keys;

  const { taskId, job } = await claimedLanding(stack, w, ONLY!, 'gap');
  assert.deepEqual(await settledWakes(stack, w), [], 'settled while the landing was queued: nobody is told');

  // The runner lands the branch on the project branch. Everything on this edge is the product's own:
  // the receipt in the result's transaction, then the next merge into main considered, then the
  // facts derived — in that order.
  await report(stack, w, job, {
    state: 'LANDED',
    phase: 'PUSH',
    sourceSha: sha('a'),
    targetShaBefore: sha('c'),
    testedSha: sha('d'),
    testedTreeSha: sha('e'),
    landedSha: sha('d'),
    landedTreeSha: sha('e'),
    aheadOfUpstream: 1,
  });

  const merge = await stack.db.projectIntegrationJob.findMany({
    where: { projectId: w.projectId, kind: 'CHECK_PROMOTION' },
    select: { state: true },
  });
  assert.deepEqual(merge, [{ state: 'QUEUED' }], 'the landing did not queue the merge into main');
  // Read with the merge queued, the project does not look finished: the work is on its way to main.
  assert.deepEqual(await settledWakes(stack, w), [],
    'the settled fact was derived before the merge into main was queued, and the project looked finished in the gap');
  assert.deepEqual(await judgmentSessions(stack, w), []);
  const derived = await readDerivedProjectDone(stack.db as unknown as PrismaService, w.ownerId, w.projectId);
  assert.deepEqual(
    derived.criteria.map((criterion) => [criterion.landing, criterion.landingReason]),
    [['ON_INTEGRATION_LINE', 'IN_FLIGHT']],
    'its work is on the project branch and the merge into main that carries it is queued',
  );
  const receipts = await stack.db.sessionMergeReceipt.findMany({
    where: { taskId }, select: { result: true, targetBranch: true },
  });
  assert.deepEqual(receipts, [{ result: 'MERGED', targetBranch: await projectBranch(stack, w) }]);
});

// ═══ (5) a settled project's judgment files nothing while a landing is in flight ════════════════

test('(5) a judgment opened because the tasks settled files no task while a landing is in flight', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const stack = await connect();
  t.after(() => stack.db.$disconnect().catch(() => undefined));
  const w = await world(stack, 'judged', ['the served part works', 'the unserved part works']);
  const [SERVED, UNSERVED] = w.keys;

  // One criterion served and finished, the other served by nothing: the project's tasks settle with
  // a criterion unmet, which is a judgment — through the task write's own post-commit edge.
  const served = await servingTask(stack, w, SERVED!, 'served');
  await workSession(stack, w, served.id, 'orbit/served');
  await settleExecutable(stack, served.id);
  await stack.tasks.update(w.ownerId, served.id, { title: 'served, renamed' } as never);
  const [opened] = await settledWakes(stack, w);
  assert.equal(opened?.status, 'SESSION_OPENED', 'a criterion nobody serves is still a judgment');
  const judgment = await stack.db.session.findUniqueOrThrow({
    where: { id: opened!.sessionId! }, select: { id: true, dispatchOrigin: true, prompt: true },
  });
  assert.equal(judgment.dispatchOrigin, SessionDispatchOrigin.PROJECT_COORDINATOR);
  // Its protocol no longer tells it to file a "merge into main" task, and says why it may not.
  assert.equal((judgment.prompt ?? '').includes('merge and record main evidence'), false);
  assert.match(judgment.prompt ?? '', /TASK_LANDING_IN_FLIGHT/);

  // A landing starts after the judgment opened — the race the producer cannot see.
  const landingId = await queuedJob(stack, w, 'LAND_TASK', served.id);
  const merge = { title: '把成果合进 main', projectId: w.projectId, criterionKey: UNSERVED };
  await assert.rejects(
    () => stack.tasks.create(w.ownerId, merge as never, { type: CreatorType.AGENT, id: w.workspaceId }, judgment.id),
    (error: unknown) => {
      const body = (error as { getResponse?: () => unknown })?.getResponse?.() as
        { code?: string; requiredAction?: string } | undefined;
      assert.equal(body?.code, 'TASK_LANDING_IN_FLIGHT');
      assert.equal(body?.requiredAction, 'WAIT_FOR_THE_LANDING');
      return true;
    },
  );
  assert.equal(
    await stack.db.task.count({ where: { projectId: w.projectId, creatorSessionId: judgment.id } }), 0,
    'the judgment filed a task while the project’s work was landing',
  );

  // The control: the landing ends, and the same judgment files real work for the unmet criterion.
  await stack.db.projectIntegrationJob.update({ where: { id: landingId }, data: { state: 'CANCELLED' } });
  const filed = await stack.tasks.create(w.ownerId, {
    title: 'build the unserved part', projectId: w.projectId, criterionKey: UNSERVED,
  } as never, { type: CreatorType.AGENT, id: w.workspaceId }, judgment.id);
  assert.equal(filed.creatorSessionId, judgment.id, 'with nothing landing, the bound is the bound it was');
});

// ═══ (6) unmet criteria are counted apart, and the done answers do not move ══════════════════════

/** The project every client's Done tally is held to: contracts/unmet-criteria-counts.fixtures.json. */
const UNMET_FIXTURE = JSON.parse(readFileSync(
  path.resolve(__dirname, '../../../../contracts/unmet-criteria-counts.fixtures.json'), 'utf8',
)) as {
  criteria: Array<{ ordinal: number; satisfied: boolean; landing: string; landingReason: string | null }>;
  expect: {
    counts: unknown;
    done: boolean;
    withheld: string[];
    running: number;
    doneCheck: string[];
  };
};

test('(6) a project shaped like Coordinator handoff v2 counts only its met criterion by landing, and its done answers are unchanged', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const stack = await connect();
  t.after(() => stack.db.$disconnect().catch(() => undefined));
  const w = await world(stack, 'unmet-counts', UNMET_FIXTURE.criteria.map((c) => `criterion ${c.ordinal}`));
  // 1 (NO_RECEIPT) has nothing filed under it, so its key is not needed.
  const [, BRANCH_UNSETTLED, NEVER_RUN, MET_IN_FLIGHT, CODELESS_NEVER_RUN] = w.keys;

  // 2, NO_RECEIPT: its task ran on a branch and has not settled.
  const unsettled = await servingTask(stack, w, BRANCH_UNSETTLED!, 'branch-unsettled');
  await workSession(stack, w, unsettled.id, 'orbit/branch-unsettled');
  // 3, NO_BRANCH: its only task was filed and never run.
  await servingTask(stack, w, NEVER_RUN!, 'never-run');
  // 4, met and IN_FLIGHT: settled, its landing still queued.
  const moving = await servingTask(stack, w, MET_IN_FLIGHT!, 'met-in-flight');
  await workSession(stack, w, moving.id, 'orbit/met-in-flight');
  await settleExecutable(stack, moving.id);
  await queuedJob(stack, w, 'LAND_TASK', moving.id);
  // 5, NO_BRANCH: its only task is declared codeless and was never run (handoff v2's 5); since 2caec7aae9 the codeless
  // flag no longer decides landing, so it reads as criterion 3 does.
  const definition = await stack.db.projectAcceptanceCriterionDefinition.findFirstOrThrow({
    where: { projectId: w.projectId, ordinal: 5 }, select: { id: true, revision: true },
  });
  assert.equal(criterionKeyOf(definition.id), CODELESS_NEVER_RUN);
  await stack.db.task.create({
    data: {
      ownerId: w.ownerId,
      projectId: w.projectId,
      title: 'codeless, never run',
      creatorType: CreatorType.USER,
      creatorId: w.ownerId,
      status: TaskStatus.OPEN,
      criterionDefinitionId: definition.id,
      criterionRevision: definition.revision,
      completionCriterion: 'EXECUTABLE',
      acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0,
      codeless: true,
      autoRunWhenReady: false,
    },
  });

  const derived = await readDerivedProjectDone(stack.db as unknown as PrismaService, w.ownerId, w.projectId);
  // The lanes are the fixture's, criterion by criterion: this change reads them, it does not move them.
  assert.deepEqual(
    derived.criteria.map((criterion) => [criterion.satisfied, criterion.landing, criterion.landingReason]),
    UNMET_FIXTURE.criteria.map((criterion) => [criterion.satisfied, criterion.landing, criterion.landingReason]),
  );
  // Whether it can be DONE is read over every criterion, as before.
  assert.equal(derived.done, UNMET_FIXTURE.expect.done);
  assert.deepEqual(derived.withheld, UNMET_FIXTURE.expect.withheld);
  assert.deepEqual(derived.criteria.map((criterion) => criterion.withheld), [
    ['CRITERION_UNSATISFIED', 'CRITERION_UNLANDED'],
    ['CRITERION_UNSATISFIED', 'CRITERION_UNLANDED'],
    ['CRITERION_UNSATISFIED', 'CRITERION_UNLANDED'],
    ['CRITERION_UNLANDED'],
    // Codeless no longer lands a never-run task (2caec7aae9): it is unlanded too, as criterion 3 is.
    ['CRITERION_UNSATISFIED', 'CRITERION_UNLANDED'],
  ]);
  assert.equal(
    derived.criteria.filter((criterion) => criterion.landingReason === 'IN_FLIGHT').length,
    UNMET_FIXTURE.expect.running,
  );

  // And recording it done answers as it did: the done check reads each criterion, never the counts.
  const state = await readDoneState(stack.db as never, w.ownerId, w.projectId, null);
  assert.deepEqual(
    doneReadiness(state, []).map((finding) => `${finding.severity} ${finding.code}${finding.criterion ? ` ${finding.criterion.ordinal}` : ''}`),
    UNMET_FIXTURE.expect.doneCheck,
  );

  // Then the counts, after the done answers above, which never read them. Only the met criterion is
  // tallied by where its work is: no unmet one is "landed", "no receipt", "no branch" or "codeless".
  // onMain + byReason add up to met.
  assert.deepEqual(derived.counts, UNMET_FIXTURE.expect.counts);
  assert.equal(
    derived.counts.onMain + Object.values(derived.counts.byReason).reduce((sum, n) => sum + n, 0),
    derived.counts.met,
  );

  // The project document serves the same reading.
  const document = await stack.projects.get(w.ownerId, w.projectId) as unknown as { derivedDone: typeof derived };
  assert.deepEqual(document.derivedDone, derived, 'project_get and the projection read differently');
});

test('(6) the reaper\'s forced finish of the last task\'s work, with nothing to land, derives the settled fact its deferred landing held', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const stack = await connect();
  t.after(() => stack.db.$disconnect().catch(() => undefined));
  const w = await world(stack, 'reaped-settled', ['the served part works', 'the unserved part works']);
  const task = await servingTask(stack, w, w.keys[0]!, 'served');
  // A live run on a branch that never moved: no commit of its own, so nothing will be landed.
  const sessionId = randomUUID();
  await stack.db.session.create({
    data: {
      id: sessionId, ownerId: w.ownerId, creatorId: w.ownerId, taskId: task.id, workspaceId: w.workspaceId,
      assignedRunnerId: w.runnerId, title: 'live run', prompt: 'work', provider: 'claude',
      turnState: null, dispatchOrigin: SessionDispatchOrigin.USER, startsTaskWork: true,
      isolationStatus: 'worktree', branch: 'orbit/reaped-settled', branchSha: sha('b'), baseSha: sha('b'),
      numTurns: 1, startedAt: new Date(),
    },
  });
  await settleExecutable(stack, task.id);
  await stack.tasks.update(w.ownerId, task.id, { title: 'served, renamed' } as never);
  assert.deepEqual(await settledWakes(stack, w), [],
    'CONTROL: while the DONE task\'s work moves its landing is deferred, so the project is not settled');

  assert.equal(
    (await stack.db.task.findUniqueOrThrow({ where: { id: task.id }, select: { deliveredAt: true } })).deliveredAt,
    null, 'CONTROL: the identity is not frozen while the work moves');

  await (stack.reaper as unknown as {
    forceFinalize(sessionId: string, runnerId: string | null, taskId: string | null, reason: string,
      opts: { status: RunStatus }): Promise<void>;
  }).forceFinalize(sessionId, w.runnerId, task.id, 'runner lost', {
    status: RunStatus.CANCELLED, 
  });

  const frozen = await stack.db.task.findUniqueOrThrow({ where: { id: task.id }, select: { deliveredAt: true } });
  assert.ok(frozen.deliveredAt, 'CONTROL: the reaper\'s finish froze the identity');
  assert.equal(await stack.db.projectIntegrationJob.count({ where: { projectId: w.projectId } }), 0, 'nothing to land');
  assert.equal((await settledWakes(stack, w)).length, 1, 'the finish re-derived PROJECT_TASKS_SETTLED');
});

test('the looks-finished PostgreSQL target is explicitly disposable', { skip }, () => {
  assertCoordinatorPgUrlIsIsolated(URL);
});

test('a settled-project fact refused during FAILED recovers on the reconcile tick without another event',
  { skip, timeout: 120_000 }, async (t) => {
    const stack = await connect();
    t.after(() => stack.db.$disconnect());
    const w = await world(stack, 'settled-recovery', ['the walkthrough is complete']);
    const task = await servingTask(stack, w, w.keys[0]!, 'completed walkthrough');
    // Ran without a branch and reported changes: the criterion is unlanded (NO_BRANCH), which is what
    // makes the settled fact say "looks finished, but Orbit…".
    await workSession(stack, w, task.id, null, RunStatus.SUCCEEDED, ['walkthrough.md']);
    await stack.db.session.update({
      where: { id: w.coordinatorSessionId },
      data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date()},
    });
    await settleExecutable(stack, task.id);
    const prisma = stack.db as unknown as PrismaService;
    const convergence = new CoordinatorConvergenceService(prisma);
    const delivery = new CoordinatorDeliveryService(prisma, new CoordinatorWakeService(prisma), stack.sessions);
    const producer = new ProjectTasksSettledProducer(prisma,
      new CoordinatorJudgmentService(prisma, new CoordinatorWakeService(prisma), stack.sessions), convergence, delivery);
    assert.equal((await producer.afterCommit([w.projectId]))[0]?.outcome, 'REFUSED');
    const wakes = () => stack.db.projectCoordinatorWake.findMany({
      where: { projectId: w.projectId, event: 'PROJECT_TASKS_SETTLED' },
    });
    assert.equal((await wakes()).length, 1);
    await stack.tasks.reconcileTick();
    assert.equal((await wakes()).length, 1, 'a paused coordinator causes no repeated refusal');
    await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: { turnState: null, finishedAt: null} });
    await Promise.all([stack.tasks.reconcileTick(), stack.tasks.reconcileTick()]);
    assert.equal((await wakes()).filter((wake) => wake.status === 'DELIVERED').length, 1);
    const turns = () => stack.db.conversationTurn.findMany({
      where: { sessionId: w.coordinatorSessionId, content: { contains: 'looks finished, but Orbit' } },
    });
    assert.equal((await turns()).length, 1);
    await stack.db.conversationTurn.updateMany({
      where: { id: (await turns())[0]!.id }, data: { status: 'ANSWERED', deliveredAt: null },
    });
    await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: { turnState: null, finishedAt: null} });
    await Promise.all([stack.tasks.reconcileTick(), stack.tasks.reconcileTick()]);
    const resent = await turns();
    assert.equal(resent.length, 2);
    assert.notEqual(resent[0]!.clientTurnId, resent[1]!.clientTurnId);
    await stack.tasks.reconcileTick();
    assert.equal((await turns()).length, 2);
  });

// ═══ (7) sealed-policy LANDING_OWED vs non-landable gaps vs unsealed project-branch ═════════════

test('(7a) sealed-policy project with uncovered staged work reads LANDING_OWED: no looks-finished, no RECORD_AS_DONE after window or right after reopen', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const stack = await connect();
  t.after(() => stack.db.$disconnect().catch(() => undefined));
  const prisma = stack.db as unknown as PrismaService;
  const w = await world(stack, 'sealed-owed', ['the staged feature reaches main']);
  const [FEATURE] = w.keys;

  // Seal the project landing policy (confirmedAt !== null).
  await stack.db.projectLandingPolicy.create({
    data: {
      projectId: w.projectId,
      ownerId: w.ownerId,
      authority: 'ASK_OWNER',
      policyText: 'Run targeted checks on changed files before landing.',
      hardGuardrails: [],
      policyRevision: 1,
      confirmedAt: new Date(),
      confirmedByUserId: w.ownerId,
    },
  });

  const task = await servingTask(stack, w, FEATURE!, 'staged-feature');
  const sessionId = await workSession(stack, w, task.id, 'orbit/staged-feature');
  await settleExecutable(stack, task.id);
  // Freeze delivered identity with real commits (deliveredSha !== deliveredBaseSha).
  await stack.db.task.update({
    where: { id: task.id },
    data: {
      deliveredSha: sha('a'),
      deliveredBaseSha: sha('b'),
      deliveredBranch: 'orbit/staged-feature',
      deliveredSessionId: sessionId,
      deliveredAt: new Date(),
    },
  });
  const codebase = await stack.db.projectCodebase.findFirstOrThrow({
    where: { projectId: w.projectId, slot: 'primary' },
    select: { id: true, canonicalRepoUrl: true, integrationRef: true, upstreamRef: true },
  });
  // STAGE_TASK landed onto per-task holding ref (no SessionMergeReceipt, no live candidate).
  await stack.db.projectIntegrationJob.create({
    data: {
      id: randomUUID(),
      projectId: w.projectId,
      ownerId: w.ownerId,
      codebaseId: codebase.id,
      kind: 'STAGE_TASK',
      taskId: task.id,
      sessionId,
      serialKey: `fixture:${codebase.canonicalRepoUrl}:STAGE_TASK:${task.id}`,
      targetRef: `refs/heads/orbit/task/${task.id}`,
      upstreamRef: codebase.upstreamRef,
      sourceRef: 'refs/heads/orbit/staged-feature',
      sourceSha: sha('a'),
      testedSha: sha('a'),
      testedTreeSha: sha('e'),
      landedSha: sha('a'),
      landedTreeSha: sha('e'),
      state: 'LANDED',
      idempotencyKey: `fixture:stage:${task.id}`,
    },
  });

  const convergence = new CoordinatorConvergenceService(prisma);
  const delivery = new CoordinatorDeliveryService(prisma, new CoordinatorWakeService(prisma), stack.sessions);
  const producer = new ProjectTasksSettledProducer(
    prisma,
    new CoordinatorJudgmentService(prisma, new CoordinatorWakeService(prisma), stack.sessions),
    convergence,
    delivery,
  );

  // readProjectFinish returns LANDING_OWED, and ProjectTasksSettledProducer suppresses both
  // looks-finished delivery and judgment opening.
  assert.deepEqual(await readProjectFinish(prisma, w.projectId), { state: 'LANDING_OWED' });
  assert.deepEqual(await producer.afterCommit([w.projectId]), [{ projectId: w.projectId, outcome: 'LANDING_OWED' }]);
  assert.deepEqual(await settledWakes(stack, w), [], 'no PROJECT_TASKS_SETTLED wake is recorded');
  assert.deepEqual(await judgmentSessions(stack, w), [], 'no one-shot judgment session opens');
  assert.equal(await producer.queuedFactFor(w.projectId), null, 'queuedFactFor returns null for LANDING_OWED');
  const looksFinishedTurns = await stack.db.conversationTurn.findMany({
    where: { sessionId: w.coordinatorSessionId, content: { contains: 'looks finished' } },
  });
  assert.deepEqual(looksFinishedTurns, [], 'no looks-finished message is queued to the coordinator');

  // Even if a prior DELIVERED PROJECT_TASKS_SETTLED wake existed and its turn was delivered past
  // exceptionEscalationSeconds, projectsToRecordAsDone, Needs-you signals, owner push cards, and
  // deliverOwedTo all suppress RECORD_AS_DONE while LANDING_OWED holds.
  const staleTurnKey = `stale-looks-finished-${randomUUID()}`;
  const pastWindow = new Date(Date.now() - 10_000_000);
  await stack.db.conversationTurn.create({
    data: {
      sessionId: w.coordinatorSessionId,
      seq: 2,
      clientTurnId: staleTurnKey,
      kind: 'message',
      content: 'stale looks finished delivery',
      status: 'ANSWERED',
      deliveredAt: pastWindow,
    },
  });
  await stack.db.projectCoordinatorWake.create({
    data: {
      id: randomUUID(),
      projectId: w.projectId,
      event: 'PROJECT_TASKS_SETTLED',
      subjectType: 'PROJECT',
      subjectId: w.projectId,
      subjectVersion: 'stale-v',
      idempotencyKey: `stale-settled:${w.projectId}`,
      status: 'DELIVERED',
      sessionId: w.coordinatorSessionId,
      delivery: { clientTurnId: staleTurnKey },
      updatedAt: pastWindow,
    },
  });
  const farFuture = new Date(Date.now() + 86_400_000);
  assert.equal((await projectsToRecordAsDone(prisma, w.ownerId, [w.projectId], farFuture)).size, 0,
    'projectsToRecordAsDone must suppress LANDING_OWED past escalation window');
  assert.equal((await signalsFor(stack, w)).some((s) => s.kind === 'RECORD_AS_DONE'), false,
    'readOwnerDecisionSignals must emit no RECORD_AS_DONE for LANDING_OWED');
  assert.equal(
    (await readOwnerCards(stack.db as never, w.ownerId, farFuture))
      .some((card) => card.projectId === w.projectId && card.kind === 'RECORD_AS_DONE'),
    false,
    'readOwnerCards must emit no RECORD_AS_DONE push card for LANDING_OWED',
  );
  await producer.deliverOwedTo(w.coordinatorSessionId);
  assert.equal(
    await stack.db.conversationTurn.count({
      where: { sessionId: w.coordinatorSessionId, content: { contains: 'looks finished, but Orbit' } },
    }),
    0,
    'deliverOwedTo must stay gated on LOOKS_FINISHED',
  );

  // Owner records the project DONE with accepted gaps and then immediately reopens it: LANDING_OWED
  // still holds right after reopen — no looks-finished wake, no RECORD_AS_DONE signal or push card.
  const standing = await stack.acceptance.standardSetConfirmation(w.ownerId, w.projectId);
  await stack.acceptance.recordProjectDone(w.ownerId, w.projectId, {
    requestId: null,
    criteriaDigest: standing.currentVersion.digest,
    acceptedGaps: [{ criterionKey: FEATURE!, whyNotProven: 'testing reopen suppression' }],
  });
  await stack.projects.update(w.ownerId, w.projectId, { status: ProjectStatus.OPEN } as never);

  assert.deepEqual(await readProjectFinish(prisma, w.projectId), { state: 'LANDING_OWED' },
    'immediately after owner reopen, uncovered staged work still reads LANDING_OWED');
  assert.deepEqual(await producer.afterCommit([w.projectId]), [{ projectId: w.projectId, outcome: 'LANDING_OWED' }]);
  assert.equal((await settledWakes(stack, w)).length, 1, 'no new PROJECT_TASKS_SETTLED wake after reopen');
  assert.deepEqual(await judgmentSessions(stack, w), []);
  assert.equal((await projectsToRecordAsDone(prisma, w.ownerId, [w.projectId], farFuture)).size, 0,
    'no RECORD_AS_DONE immediately after owner reopen');
  assert.equal((await signalsFor(stack, w)).some((s) => s.kind === 'RECORD_AS_DONE'), false,
    'no RECORD_AS_DONE signal immediately after owner reopen');
  assert.equal(
    (await readOwnerCards(stack.db as never, w.ownerId, farFuture))
      .some((card) => card.projectId === w.projectId && card.kind === 'RECORD_AS_DONE'),
    false,
    'no RECORD_AS_DONE push card immediately after owner reopen',
  );

  // Control 1: landingDeferred (a DONE code task whose work session is still moving) still reads
  // LANDING_IN_FLIGHT, not LANDING_OWED.
  await stack.db.session.update({
    where: { id: sessionId },
    data: { finishedAt: null, turnState: turnStateOfWord(RunStatus.RUNNING) },
  });
  await stack.db.task.update({
    where: { id: task.id },
    data: { deliveredAt: null, deliveredSha: null, deliveredBaseSha: null },
  });
  assert.deepEqual(await readProjectFinish(prisma, w.projectId), { state: 'LANDING_IN_FLIGHT' },
    'landingDeferred must stay LANDING_IN_FLIGHT even under a sealed policy');

  // Restore settled work and check Control 2: deliveryMode === 'AGENT_PUSH' does not trigger LANDING_OWED.
  await stack.db.session.update({
    where: { id: sessionId },
    data: { finishedAt: new Date(), turnState: null },
  });
  await stack.db.task.update({
    where: { id: task.id },
    data: { deliveredAt: new Date(), deliveredSha: sha('a'), deliveredBaseSha: sha('b') },
  });
  await stack.db.projectCodebase.update({
    where: { id: codebase.id },
    data: { deliveryMode: 'AGENT_PUSH', integrationRef: codebase.upstreamRef },
  });
  assert.equal((await readProjectFinish(prisma, w.projectId)).state, 'LOOKS_FINISHED',
    'AGENT_PUSH deliveryMode is exempt from LANDING_OWED');
});

test('(7b) sealed-policy project whose only gaps are NOTHING_TO_LAND, NO_BRANCH, NO_RECEIPT, or CODELESS still reads LOOKS_FINISHED and escalates as today', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const stack = await connect();
  t.after(() => stack.db.$disconnect().catch(() => undefined));
  const prisma = stack.db as unknown as PrismaService;
  const w = await world(stack, 'sealed-non-landable', [
    'walkthrough had nothing to land',
    'notes edited without a branch',
    'work merged outside orbit with no receipt',
    'other-repo codeless task',
  ]);
  const [NOTHING, NO_BRANCH, NO_RECEIPT, CODELESS] = w.keys;

  await stack.db.projectLandingPolicy.create({
    data: {
      projectId: w.projectId,
      ownerId: w.ownerId,
      authority: 'ASK_OWNER',
      policyText: 'Run targeted checks before landing.',
      hardGuardrails: [],
      policyRevision: 1,
      confirmedAt: new Date(),
      confirmedByUserId: w.ownerId,
    },
  });

  // File all four serving tasks first so the project settles only once, after all four are DONE.
  const empty = await servingTask(stack, w, NOTHING!, 'nothing-to-land');
  const noBranch = await servingTask(stack, w, NO_BRANCH!, 'no-branch');
  const noReceipt = await servingTask(stack, w, NO_RECEIPT!, 'no-receipt');
  const codelessTask = await servingTask(stack, w, CODELESS!, 'other-repo-codeless');

  // 1. NOTHING_TO_LAND (10-01 shape: line moved past upstream, ALREADY_MERGED on project branch).
  const emptySession = await workSession(stack, w, empty.id, 'orbit/nothing-to-land');
  await settleExecutable(stack, empty.id);
  await queuedJob(stack, w, 'LAND_TASK', empty.id, 'NOTHING_TO_LAND');
  await stack.receipts.record(w.ownerId, emptySession, {
    result: 'ALREADY_MERGED',
    sourceSha: sha('7'),
    targetBranch: await projectBranch(stack, w),
    targetShaBefore: sha('7'),
  }, 'RUNNER');

  // 2. NO_BRANCH: ran without worktree, reported changed files.
  await workSession(stack, w, noBranch.id, null, RunStatus.SUCCEEDED, ['notes.md']);
  await settleExecutable(stack, noBranch.id);

  // 3. NO_RECEIPT: ran a branch, no staging job and no merge receipt.
  await workSession(stack, w, noReceipt.id, 'orbit/no-receipt');
  await settleExecutable(stack, noReceipt.id);

  // 4. CODELESS: ran in another repository with no branch and no changed files.
  const otherWorkspaceId = randomUUID();
  await stack.db.workspace.create({
    data: {
      id: otherWorkspaceId,
      ownerId: w.ownerId,
      runnerId: w.runnerId,
      name: 'other-repo-workspace',
      enabled: true,
      repoUrl: 'https://git.invalid/orbit/other-repo.git',
      workDir: '/srv/other-repo',
    },
  });
  await reconcileMachineFromWorkspace(stack.db, otherWorkspaceId);
  await stack.db.session.create({
    data: {
      id: randomUUID(),
      ownerId: w.ownerId,
      creatorId: w.ownerId,
      taskId: codelessTask.id,
      workspaceId: otherWorkspaceId,
      assignedRunnerId: w.runnerId,
      title: 'other repo work',
      prompt: 'audit other repo',
      provider: 'claude',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
      startsTaskWork: true,
      startedAt: new Date(),
      finishedAt: new Date(),
    },
  });
  await settleExecutable(stack, codelessTask.id);

  // Confirm all four exact landingReason classifications are present.
  const derived = await readDerivedProjectDone(prisma, w.ownerId, w.projectId);
  assert.deepEqual(
    derived.criteria.map((c) => c.landingReason),
    ['NOTHING_TO_LAND', 'NO_BRANCH', 'NO_RECEIPT', 'CODELESS'],
  );

  // Must classify as LOOKS_FINISHED (not LANDING_OWED) and deliver + escalate as today.
  const finish = await readProjectFinish(prisma, w.projectId);
  assert.equal(finish.state, 'LOOKS_FINISHED');

  const convergence = new CoordinatorConvergenceService(prisma);
  const delivery = new CoordinatorDeliveryService(prisma, new CoordinatorWakeService(prisma), stack.sessions);
  const producer = new ProjectTasksSettledProducer(
    prisma,
    new CoordinatorJudgmentService(prisma, new CoordinatorWakeService(prisma), stack.sessions),
    convergence,
    delivery,
  );
  assert.deepEqual(await producer.afterCommit([w.projectId]), [{ projectId: w.projectId, outcome: 'DELIVERED' }]);
  const [wake] = await settledWakes(stack, w);
  assert.equal(wake?.status, 'DELIVERED');
  const turnKey = (wake!.delivery as { clientTurnId: string }).clientTurnId;
  await stack.db.conversationTurn.update({
    where: { sessionId_clientTurnId: { sessionId: w.coordinatorSessionId, clientTurnId: turnKey } },
    data: { deliveredAt: new Date(Date.now() - 7_201_000), status: 'ANSWERED' },
  });
  assert.equal((await signalsFor(stack, w)).some((s) => s.kind === 'RECORD_AS_DONE'), true,
    'sealed project with only non-landable gaps still escalates RECORD_AS_DONE');
  assert.equal(
    (await readOwnerCards(stack.db as never, w.ownerId))
      .some((card) => card.projectId === w.projectId && card.kind === 'RECORD_AS_DONE'),
    true,
    'sealed project with only non-landable gaps still produces RECORD_AS_DONE push card',
  );
});

test('(7c) unsealed project-branch project with work on the project branch still behaves as today', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const stack = await connect();
  t.after(() => stack.db.$disconnect().catch(() => undefined));
  const prisma = stack.db as unknown as PrismaService;
  const w = await world(stack, 'unsealed-branch', ['the branch work reaches main']);
  const [BRANCHED] = w.keys;

  // No ProjectLandingPolicy at all: task merged onto project/<id>, no promotion queued.
  const task = await servingTask(stack, w, BRANCHED!, 'on-project-branch');
  const sessionId = await workSession(stack, w, task.id, 'orbit/on-project-branch');
  await settleExecutable(stack, task.id);
  await stack.receipts.record(w.ownerId, sessionId, {
    result: 'MERGED',
    sourceSha: sha('4'),
    targetBranch: await projectBranch(stack, w),
    targetShaBefore: sha('5'),
    targetShaAfter: sha('6'),
  }, 'RUNNER');

  assert.equal((await readProjectFinish(prisma, w.projectId)).state, 'LOOKS_FINISHED',
    'unsealed project without a policy still reads LOOKS_FINISHED');

  // Even with an unconfirmed (confirmedAt: null) ProjectLandingPolicy row, it is unsealed.
  await stack.db.projectLandingPolicy.create({
    data: {
      projectId: w.projectId,
      ownerId: w.ownerId,
      authority: 'ASK_OWNER',
      policyText: 'Draft policy not yet sealed.',
      hardGuardrails: [],
      policyRevision: 1,
      confirmedAt: null,
      confirmedByUserId: null,
    },
  });
  assert.equal((await readProjectFinish(prisma, w.projectId)).state, 'LOOKS_FINISHED',
    'unconfirmed (unsealed) landing policy still reads LOOKS_FINISHED');

  const convergence = new CoordinatorConvergenceService(prisma);
  const delivery = new CoordinatorDeliveryService(prisma, new CoordinatorWakeService(prisma), stack.sessions);
  const producer = new ProjectTasksSettledProducer(
    prisma,
    new CoordinatorJudgmentService(prisma, new CoordinatorWakeService(prisma), stack.sessions),
    convergence,
    delivery,
  );
  // Ensure the receipt write above (which went through stack.receipts -> router) already delivered,
  // or deliver via producer and verify looks-finished + RECORD_AS_DONE escalation.
  const wakes = await settledWakes(stack, w);
  let deliveredWake = wakes.find((row) => row.status === 'DELIVERED');
  if (!deliveredWake) {
    assert.deepEqual(await producer.afterCommit([w.projectId]), [{ projectId: w.projectId, outcome: 'DELIVERED' }]);
    deliveredWake = (await settledWakes(stack, w)).find((row) => row.status === 'DELIVERED');
  }
  assert.ok(deliveredWake, 'unsealed project-branch project delivers looks-finished wake');
  const turnKey = (deliveredWake.delivery as { clientTurnId: string }).clientTurnId;
  await stack.db.conversationTurn.update({
    where: { sessionId_clientTurnId: { sessionId: w.coordinatorSessionId, clientTurnId: turnKey } },
    data: { deliveredAt: new Date(Date.now() - 7_201_000), status: 'ANSWERED' },
  });
  assert.equal((await signalsFor(stack, w)).some((s) => s.kind === 'RECORD_AS_DONE'), true,
    'unsealed project-branch project escalates RECORD_AS_DONE after window');
});
