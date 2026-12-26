import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { Client } from 'pg';

import {
  IntegrationCheckResult,
  IntegrationJobCommand,
  IntegrationJobResultRequest,
  RunEventType,
  RunStatus as SharedRunStatus,
  UpstreamMovedCommitsEnriched,
} from '@orbit/shared';

import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { IntegrationJobRelay } from '../runner-api/integration-job-relay';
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
import { INTEGRATION_JOB_CLAIM, PROMOTION_AUTOMATIC_LAND, settleDeliveredIdentityAfterFinish } from './project-integration-job';
import { configureProjectIntegration } from './project-integration-line';
import { ProjectOpenItemService } from './project-open-item.service';
import {
  AUTOMATIC_MERGE_ATTEMPTS,
  AutomaticConfirmationFacts,
  automaticConfirmationRefusal,
  promotionDedupeKey,
  promotionOnPass,
} from './project-promotion';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { ProjectsService } from './projects.service';
import { criterionKeyOf } from './project-acceptance';
import { readDerivedProjectDoneReading } from './project-done-derived';
import { RunnerProjectsController } from '../runner-api/runner-projects.controller';
import { HttpException } from '@nestjs/common';
import { ProjectPromotionService } from './project-promotion.service';
import { ProjectTasksSettledProducer } from './project-tasks-settled.producer';
import { TaskExceptionInputProducer } from './task-exception-input.producer';
import { WakeDispositionService } from './wake-disposition.service';
import '../test-support/dequeue-under-lease';

/**
 * The owner's decision of 2026-09-23 (integration contract §3.3 M7, M-T11, M-T12):
 *
 *   有自己的项目集成分支 + automatic 就可以合并；如果是 main 或非 automatic，就需要人来点。
 *
 * Every project is Automatic since 2026-12-04 (docs/all-projects-automatic-design.md), so the second
 * half is the MAIN line alone. A project branch whose promotion check came back clean is merged into
 * main by the platform — no card, and a receipt that says so. Anything else gets the card, exactly
 * as before: a MAIN line, a red check, a conflict, an exception still open on the project's merge
 * into main, a runner that would re-check a moved main — and an authorization taken back (Pause
 * project) between the check and the moment its landing is handed out.
 *
 * The owner's decision of 2026-10-15 narrowed two of those. Main moving after the check lands
 * nothing and the candidate is checked again on the new main, so the card waits for main to move
 * under `AUTOMATIC_MERGE_ATTEMPTS` landings in a row; and a task that failed to land on the project
 * branch no longer keeps the project's merge into main in front of the owner.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/project-promotion-auto-authority.pg.spec.ts
 *
 * WHAT DRIVES EACH CASE. The doors a runner knocks on: a code task's DONE through its own
 * acceptance command queues its landing, the heartbeat hands the landing out, the result route
 * takes what the runner says it did — and the promotion candidate, its check, its landing and the
 * owner's press follow from those, through the same controller and relay production wires. What the
 * runner would have done in git is the one thing simulated, as the result it posts; what the runner
 * does in git is `src/runner-go/integrate_test.go`'s (`TestAutomaticPromotion*`).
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

/** What a runner of this build says about itself: it claims integration jobs, and it hands a moved
 *  main back instead of re-checking it on an automatic landing. */
const CAPABLE = [INTEGRATION_JOB_CLAIM, PROMOTION_AUTOMATIC_LAND];
/** …and what a runner from before this build says: integration jobs, nothing more. */
const OLDER = [INTEGRATION_JOB_CLAIM];

// The commits the simulated runner reports. Distinct, so an assertion that picked up the wrong one
// fails on the value instead of passing on a coincidence.
const TASK_BRANCH_TIP = 'a'.repeat(40);
const LINE_BEFORE = 'c'.repeat(40);
/** Where the task landed on the project branch: the source every promotion below offers. */
const LANDED_ON_LINE = 'd'.repeat(40);
const LANDED_TREE = 'e'.repeat(40);
/** main as the promotion check found it. */
const MAIN_CHECKED = 'f'.repeat(40);
const CHECK_MERGE = '2'.repeat(40);
/** The combined tree the check passed on — the only tree an automatic landing may put on main. */
const CHECKED_TREE = '3'.repeat(40);
/** The merge commit the landing made on main. */
const MERGE_COMMIT = '4'.repeat(40);
/** main after somebody else landed first, between the check and the landing. */
const MAIN_MOVED = '5'.repeat(40);
/** The combined tree, and its merge, a check run again on MAIN_MOVED passed on. */
const RECHECKED_TREE = '8'.repeat(40);
const RECHECK_MERGE = '9'.repeat(40);
/** main after `n` more merges landed first — one per landing in a case that races several. */
function movedMain(n: number): string {
  return String(n).padStart(40, '6');
}

const GREEN_CHECK: IntegrationCheckResult = {
  name: 'MERGE_CHECK',
  command: 'npm test',
  expectedExitCode: 0,
  exitCode: 0,
  timedOut: false,
  durationMs: 1_200,
  outputTail: 'ok\n',
};

interface Stack {
  db: PrismaClient;
  tasks: TasksService;
  api: RunnerApiController;
  jobs: IntegrationJobRelay;
  promotions: ProjectPromotionService;
}

/**
 * The production wiring over one client: the real completion-input router behind task writes, and
 * the runner controller with the integration relay AND the promotion service, so a landing's
 * after-commit edge makes the candidate (M-F1) the way it does in production rather than by a call
 * this file makes.
 */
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
  const promotions = new ProjectPromotionService(prisma);
  // A device is never reached from here: every announcement resolves and says nothing.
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
    promotions,
  );
  return { db, tasks, api, jobs, promotions };
}

interface World {
  label: string;
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  projectId: string;
  coordinatorSessionId: string;
  requestPromotions: boolean;
  /** What this world's runner declares on every heartbeat. */
  capabilities: string[];
  repoUrl: string;
}

/**
 * One project in a repository, integrating on the line named, with a coordinator conversation
 * between turns. The runner's declared capabilities are written where its heartbeat writes them,
 * because that row is what the decision reads: a world whose runner is `OLDER` is how a clean check
 * on a project branch still puts the card in front of the owner, for the cases about the owner's press.
 */
async function world(
  stack: Stack,
  label: string,
  options: {
    line: 'PROJECT_BRANCH' | 'MAIN';
    requestPromotions?: boolean;
    capabilities?: string[];
    /** Two worlds sharing one repository and ref are one integration queue (J1). */
    repoUrl?: string;
  },
): Promise<World> {
  const db = stack.db;
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  const capabilities = options.capabilities ?? CAPABLE;
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@auto-authority.invalid`, name: label, passwordHash: 'x' },
  });
  await db.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `${label}-runner`,
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities,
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
      repoUrl: options.repoUrl ?? `https://git.invalid/orbit/${label}.git`,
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
      goal: 'the owner is asked about main only when they said they wanted to be',
      coordinatorWorkspaceId: workspaceId,
      coordinatorSessionId,
    },
  });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  await db.$transaction((tx) => configureProjectIntegration(tx, {
    ownerId,
    projectId,
    settings: { line: options.line },
  }));
  return {
    label, ownerId, runnerId, workspaceId, projectId, capabilities, coordinatorSessionId,
    requestPromotions: options.requestPromotions ?? true,
    repoUrl: options.repoUrl ?? `https://git.invalid/orbit/${label}.git`,
  };
}

/**
 * A code task of this project settled DONE by its own acceptance command, through the runner's
 * doors: the work turn answered and completed, the acceptance command queued and passed. Its DONE
 * is what queues its integration (§2.3 J-T1a) — a landing on a project branch, a candidate on main.
 */
async function doneCodeTask(stack: Stack, w: World, label: string, criterionKey?: string): Promise<{ taskId: string; sessionId: string }> {
  const db = stack.db;
  const title = `${label} ${randomUUID().slice(0, 8)}`;
  const declared = await stack.tasks.create(w.ownerId, {
    title,
    criterionKey,
    assigneeId: w.workspaceId,
    projectId: w.projectId,
    acceptanceCommand: 'exit 0',
    acceptanceExpectedExitCode: 0,
  });
  const sessionId = randomUUID();
  const turnId = randomUUID();
  await db.session.create({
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
      branch: `orbit/${label}`,
      isolationStatus: 'worktree',
      baseSha: 'b'.repeat(40),
    },
  });
  await db.conversationTurn.create({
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
  await stack.api.turnComplete({ id: w.runnerId }, sessionId, { turnId, status: SharedRunStatus.SUCCEEDED });
  const acceptance = await (stack.api as unknown as {
    dequeueTurn: (sessionId: string, runnerId: string, leaseGeneration: string | null) =>
      Promise<{ turnId: string; taskAcceptance?: boolean } | null>;
  }).dequeueTurn(sessionId, w.runnerId, null);
  assert.equal(acceptance?.taskAcceptance, true, 'the acceptance command was queued for the task');
  await stack.api.turnComplete({ id: w.runnerId }, sessionId, {
    turnId: acceptance!.turnId,
    status: SharedRunStatus.SUCCEEDED,
    subtype: 'shell',
    shellExitCode: 0,
    shellOutput: '',
  });
  const task = await db.task.findUniqueOrThrow({ where: { id: declared.id }, select: { status: true } });
  assert.equal(task.status, TaskStatus.DONE, 'the acceptance command agreed');
  await db.$transaction(async (tx) => {
    const finished = await tx.session.update({
      where: { id: sessionId },
      data: { turnState: null, finishedAt: new Date(Date.now() - 60_000)},
      select: { id: true, ownerId: true, taskId: true, startsTaskWork: true },
    });
    await settleDeliveredIdentityAfterFinish(tx, finished);
  });
  return { taskId: declared.id, sessionId };
}

/** One heartbeat's claim, as the runner's own process would make it. */
function heartbeat(stack: Stack, w: World, capabilities: string[] = w.capabilities): Promise<IntegrationJobCommand[]> {
  return stack.jobs.dispatch({ runnerId: w.runnerId, leaseOwner: `lease-${w.label}`, draining: false, capabilities });
}

/** The result a runner posts for a job it holds, over the route it posts it on. */
async function report(
  stack: Stack,
  w: World,
  job: IntegrationJobCommand,
  result: Omit<IntegrationJobResultRequest, 'claimGeneration' | 'leaseOwner'>,
) {
  // These existing scenarios test M-T11 and its later transitions. Explicitly request each
  // project-branch candidate under K7, so their original authorization assertions stay intact.
  if (job.kind === 'LAND_TASK' && w.requestPromotions) {
    await stack.promotions.requestPromotion(w.ownerId, w.projectId, w.coordinatorSessionId,
      'Exercise the existing promotion authorization scenario before all project criteria are met.');
  }
  return stack.api.integrationJobResult({ id: w.runnerId }, job.jobId, {
    claimGeneration: job.claimGeneration,
    leaseOwner: job.leaseOwner,
    ...result,
  });
}

/** The one job a heartbeat hands out, which has to be of the kind named. */
async function onlyClaim(stack: Stack, w: World, kind: string, capabilities?: string[]): Promise<IntegrationJobCommand> {
  const claimed = await heartbeat(stack, w, capabilities);
  assert.equal(claimed.length, 1, `expected one ${kind} to be handed out — ${await jobsOf(stack.db, w.projectId)}`);
  assert.equal(claimed[0]!.kind, kind);
  return claimed[0]!;
}

/** A check that found the project branch merging cleanly onto main, every check green. */
function cleanCheck(overrides: Partial<IntegrationJobResultRequest> = {}): Omit<IntegrationJobResultRequest, 'claimGeneration' | 'leaseOwner'> {
  return {
    state: 'READY',
    phase: 'CHECK',
    sourceSha: LANDED_ON_LINE,
    targetShaBefore: MAIN_CHECKED,
    upstreamSha: MAIN_CHECKED,
    testedSha: CHECK_MERGE,
    testedTreeSha: CHECKED_TREE,
    aheadOfUpstream: 1,
    filesChanged: 3,
    checks: [GREEN_CHECK],
    conflicts: [],
    ...overrides,
  };
}

/**
 * A PROJECT_BRANCH project carried up to the moment its promotion check is in a runner's hands: one
 * task DONE, its landing claimed and reported LANDED on the project branch, the candidate the
 * landing's after-commit edge made (M-F1), and the CHECK_PROMOTION claimed.
 */
async function checkInHand(stack: Stack, w: World): Promise<{ taskId: string; sessionId: string; check: IntegrationJobCommand }> {
  const task = await doneCodeTask(stack, w, w.label);
  const landing = await onlyClaim(stack, w, 'LAND_TASK');
  const landed = await report(stack, w, landing, {
    state: 'LANDED',
    phase: 'VERIFY',
    sourceSha: TASK_BRANCH_TIP,
    targetShaBefore: LINE_BEFORE,
    testedSha: LANDED_ON_LINE,
    testedTreeSha: LANDED_TREE,
    landedSha: LANDED_ON_LINE,
    landedTreeSha: LANDED_TREE,
    aheadOfUpstream: 1,
  });
  assert.equal(landed.accepted, true, 'the task landed on the project branch');
  const check = await onlyClaim(stack, w, 'CHECK_PROMOTION');
  return { ...task, check };
}

// ── reads ──────────────────────────────────────────────────────────────────────────────────────

function promotionOf(db: PrismaClient, projectId: string) {
  return db.projectPromotion.findFirstOrThrow({
    where: { projectId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, state: true, sourceKind: true, sourceSha: true, upstreamShaChecked: true,
      mergeTreeSha: true, confirmedByUserId: true, confirmedAutomatically: true, confirmedAt: true,
      landJobId: true, openItemId: true, mergedSha: true, mergedAt: true, receiptIds: true,
      blockedReason: true,
    },
  });
}

/** The owner's merge cards on this project — the thing this whole decision is about. */
function approvalCards(db: PrismaClient, projectId: string) {
  return db.projectOpenItem.findMany({
    where: { projectId, kind: 'PROMOTION_APPROVAL' },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true, state: true, assignee: true, promotionId: true, dedupeKey: true, title: true,
      payload: true, resolution: true, resolvedBy: true,
    },
  });
}

function landingsOf(db: PrismaClient, projectId: string) {
  return db.projectIntegrationJob.findMany({
    where: { projectId, kind: 'LAND_PROMOTION' },
    orderBy: { createdAt: 'asc' },
    select: { id: true, state: true, confirmedAutomatically: true, landedSha: true, upstreamSha: true },
  });
}

/** Receipts that say a task's work is on main. */
function mainReceipts(db: PrismaClient, taskId: string) {
  return db.sessionMergeReceipt.findMany({
    where: { taskId, targetBranch: 'main' },
    select: { id: true, result: true, targetShaAfter: true, detail: true },
  });
}

async function jobsOf(db: PrismaClient, projectId: string): Promise<string> {
  const rows = await db.projectIntegrationJob.findMany({
    where: { projectId },
    orderBy: { createdAt: 'asc' },
    select: { kind: true, generation: true, state: true, errorCode: true, confirmedAutomatically: true },
  });
  return `jobs: ${JSON.stringify(rows)}`;
}

/** Everything a "the owner is asked, exactly as before" assertion checks, said once. */
async function assertAskedAsBefore(stack: Stack, w: World, what: string): Promise<void> {
  const promotion = await promotionOf(stack.db, w.projectId);
  const cards = await approvalCards(stack.db, w.projectId);
  assert.equal(promotion.state, 'READY', `${what}: the candidate waits for the owner`);
  assert.equal(promotion.confirmedAutomatically, false, `${what}: nothing confirmed it by itself`);
  assert.equal(promotion.confirmedAt, null);
  assert.equal(cards.length, 1, `${what}: one card in front of the owner — ${await jobsOf(stack.db, w.projectId)}`);
  const card = cards[0]!;
  assert.equal(card.state, 'OPEN');
  assert.equal(card.assignee, 'OWNER');
  assert.equal(card.promotionId, promotion.id);
  assert.equal(card.dedupeKey, promotionDedupeKey(promotion.id));
  assert.equal(promotion.openItemId, card.id, `${what}: the candidate names its card`);
  assert.deepEqual(await landingsOf(stack.db, w.projectId), [], `${what}: nothing was queued to land`);
}

/** Everything "the automatic landing went back to the owner without landing" means, said once. */
async function assertHandedBack(stack: Stack, w: World, taskId: string, what: string): Promise<void> {
  const promotion = await promotionOf(stack.db, w.projectId);
  const cards = await approvalCards(stack.db, w.projectId);
  assert.equal(promotion.state, 'READY', `${what}: the candidate is a question again`);
  assert.equal(promotion.confirmedAutomatically, false, `${what}: nothing stands confirmed by itself`);
  assert.equal(promotion.confirmedByUserId, null);
  assert.equal(promotion.landJobId, null, `${what}: no landing is in flight`);
  assert.equal(promotion.mergedSha, null, `${what}: nothing was merged`);
  assert.equal(promotion.upstreamShaChecked, MAIN_CHECKED, 'the check it has is the one it had');
  assert.equal(cards.length, 1, `${what}: the owner is asked — ${await jobsOf(stack.db, w.projectId)}`);
  assert.equal(cards[0]!.state, 'OPEN');
  assert.equal(cards[0]!.assignee, 'OWNER');
  assert.equal(promotion.openItemId, cards[0]!.id, `${what}: the candidate names its card`);
  assert.equal((cards[0]!.payload as { upstreamShaChecked?: string }).upstreamShaChecked, MAIN_CHECKED);
  const [attempted] = await landingsOf(stack.db, w.projectId);
  assert.equal(attempted!.state, 'READY', `${what}: the automatic landing ended without landing`);
  assert.equal(attempted!.confirmedAutomatically, true, 'and its record still says whose it was');
  assert.equal(attempted!.landedSha, null);
  assert.deepEqual(await mainReceipts(stack.db, taskId), [], `${what}: no receipt says the work is on main`);
}

// ── the rule, as a table ─────────────────────────────────────────────────────────────────────

test('the rule: a project branch + clean, and nothing less', () => {
  const clean: AutomaticConfirmationFacts = {
    sourceKind: 'PROJECT_BRANCH',
    line: 'PROJECT_BRANCH',
    projectPaused: false,
    conflicts: [],
    checks: [GREEN_CHECK],
    upstreamShaChecked: MAIN_CHECKED,
    mergeTreeSha: CHECKED_TREE,
    openIntegrationItems: 0,
    runnerHandsBackMovedUpstream: true,
  };
  assert.equal(automaticConfirmationRefusal(clean), null, 'both halves and a clean check: merged by itself');
  // No merge check configured is still a clean check — the tasks on the line each passed their own.
  assert.equal(automaticConfirmationRefusal({ ...clean, checks: [] }), null);

  const refused: Array<[string, Partial<AutomaticConfirmationFacts>]> = [
    ['a MAIN-line candidate', { sourceKind: 'TASK_BRANCH', line: 'MAIN' }],
    ['a project branch whose binding is now main', { line: 'MAIN' }],
    ['a project branch with no binding to read', { line: null }],
    // Pause project stops merges into main (project-pause-dispatch.pg.spec.ts drives it end to end).
    ['the project paused', { projectPaused: true }],
    ['a conflict', { conflicts: ['src/a.ts'] }],
    ['a red check', { checks: [GREEN_CHECK, { ...GREEN_CHECK, exitCode: 1 }] }],
    ['a check that timed out', { checks: [{ ...GREEN_CHECK, timedOut: true }] }],
    ['a check that never exited', { checks: [{ ...GREEN_CHECK, exitCode: null }] }],
    ['no checked main to hold the landing to', { upstreamShaChecked: null }],
    ['no checked tree to hold the landing to', { mergeTreeSha: null }],
    ['an integration exception still open', { openIntegrationItems: 1 }],
    ['a runner that would re-check a moved main and merge it', { runnerHandsBackMovedUpstream: false }],
  ];
  for (const [what, change] of refused) {
    assert.notEqual(automaticConfirmationRefusal({ ...clean, ...change }), null, `${what} must go to the owner`);
  }
});

test('the checking card says the project\'s half of the rule before the check has answered', () => {
  const merging: Parameters<typeof promotionOnPass>[0] = {
    sourceKind: 'PROJECT_BRANCH',
    line: 'PROJECT_BRANCH',
    projectPaused: false,
    openIntegrationItems: 0,
  };
  assert.equal(promotionOnPass(merging), 'MERGE', 'a pass merges by itself');
  const asking: Array<[string, Partial<typeof merging>]> = [
    ['a MAIN-line candidate', { sourceKind: 'TASK_BRANCH', line: 'MAIN' }],
    ['the project paused', { projectPaused: true }],
    ['an exception open on the merge into main', { openIntegrationItems: 1 }],
  ];
  for (const [what, change] of asking) {
    assert.equal(promotionOnPass({ ...merging, ...change }), 'ASK', `${what}: a pass asks the owner`);
  }
});

test('the runner declares the exact capability the claim fence and the decision look for', () => {
  // Two codebases that never compile together agree on one word, and on a promise: a runner that
  // says it hands a moved main back must be one that does. `TestAutomaticPromotionHandsBackAMovedUpstream`
  // in integrate_test.go is the promise kept; this is the word.
  const REPO = path.resolve(__dirname, '../../../..');
  const integrate = readFileSync(path.join(REPO, 'src/runner-go/integrate.go'), 'utf8');
  const transport = readFileSync(path.join(REPO, 'src/runner-go/transport.go'), 'utf8');
  assert.match(integrate, new RegExp(`promotionAutomaticLandCapabilityV1\\s*=\\s*"${PROMOTION_AUTOMATIC_LAND}"`));
  const declared = transport.slice(transport.indexOf('runnerCapabilitiesV1 = strings.Join'));
  assert.ok(
    declared.slice(0, declared.indexOf('}')).includes('promotionAutomaticLandCapabilityV1'),
    'the runner defines the capability but never puts it in the header it sends',
  );
  assert.match(integrate, /if landing && cmd\.Automatic && \(cmd\.UpstreamShaChecked == "" \|\| cmd\.UpstreamShaChecked != upstreamSha\)/);
});

// ── (a) project branch + clean: merged by itself, with a receipt ──────────────────────────────────

test('a confirmed merge is queued until claimed and can be cancelled before its first phase',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'cancel-queued-merge', { line: 'PROJECT_BRANCH', capabilities: OLDER });
      const { check } = await checkInHand(stack, w);
      await report(stack, w, check, cleanCheck());
      const candidate = await promotionOf(stack.db, w.projectId);
      const confirmed = await stack.promotions.confirm({ userId: w.ownerId }, w.projectId, candidate.id, LANDED_ON_LINE);
      assert.equal(confirmed.state, 'CONFIRMED');
      assert.equal(confirmed.execution?.state, 'QUEUED');
      assert.equal(confirmed.execution?.phase, null);
      const cancelled = await stack.promotions.cancel({ userId: w.ownerId }, w.projectId, candidate.id);
      assert.equal(cancelled.state, 'CANCELLED');
      assert.equal(cancelled.execution, null);
      const job = await stack.db.projectIntegrationJob.findFirstOrThrow({
        where: { promotionId: candidate.id, kind: 'LAND_PROMOTION' },
      });
      assert.ok(job.cancelRequestedAt);
      assert.equal(job.landedSha, null);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('(a) a project branch with a clean check is merged without a card, and says so',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'auto-clean', { line: 'PROJECT_BRANCH' });
      const { taskId, check } = await checkInHand(stack, w);
      assert.equal((await stack.promotions.readCurrent(w.ownerId, w.projectId))?.onPass, 'MERGE',
        'while it is checked, the card says a pass merges by itself');
      const checked = await report(stack, w, check, cleanCheck());
      assert.equal(checked.accepted, true);
      assert.equal(checked.openItemId, null, 'the check opened nothing for anybody');

      // No card: the setting confirmed it, and the row says the setting did — nobody is named.
      assert.deepEqual(await approvalCards(stack.db, w.projectId), [], 'no merge card was put in front of the owner');
      const confirmed = await promotionOf(stack.db, w.projectId);
      assert.equal(confirmed.state, 'CONFIRMED');
      assert.equal(confirmed.confirmedAutomatically, true);
      assert.equal(confirmed.confirmedByUserId, null, 'nobody pressed it, so nobody is named');
      assert.ok(confirmed.confirmedAt, 'when it was confirmed is recorded all the same');
      assert.equal(confirmed.upstreamShaChecked, MAIN_CHECKED);
      assert.equal(confirmed.mergeTreeSha, CHECKED_TREE);
      assert.equal((await stack.promotions.readCurrent(w.ownerId, w.projectId))?.onPass, null,
        'a candidate past its check has nothing left to say about one');
      const [queued] = await landingsOf(stack.db, w.projectId);
      assert.ok(queued, `the confirmation queued no landing — ${await jobsOf(stack.db, w.projectId)}`);
      assert.equal(queued.state, 'QUEUED');
      assert.equal(queued.confirmedAutomatically, true, 'the job itself is marked as the setting\'s');
      assert.equal(confirmed.landJobId, queued.id);

      // M-T12's fence: a process that has not said it hands a moved main back is not handed it.
      assert.deepEqual(await heartbeat(stack, w, OLDER), [], 'an older runner was handed an automatic landing');
      const land = await onlyClaim(stack, w, 'LAND_PROMOTION', CAPABLE);
      assert.equal(land.automatic, true, 'the runner is told this landing is the setting\'s');
      assert.equal(land.upstreamShaChecked, MAIN_CHECKED, '…and which main it may land onto');
      assert.equal(land.mergeTreeSha, CHECKED_TREE, '…and which tree');
      assert.equal(land.sourceSha, LANDED_ON_LINE);

      const landed = await report(stack, w, land, {
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: LANDED_ON_LINE,
        targetShaBefore: MAIN_CHECKED,
        upstreamSha: MAIN_CHECKED,
        testedSha: MERGE_COMMIT,
        testedTreeSha: CHECKED_TREE,
        landedSha: MERGE_COMMIT,
        landedTreeSha: CHECKED_TREE,
        aheadOfUpstream: 2,
      });
      assert.equal(landed.accepted, true);
      assert.equal(landed.openItemId, null);

      const merged = await promotionOf(stack.db, w.projectId);
      assert.equal(merged.state, 'MERGED');
      assert.equal(merged.mergedSha, MERGE_COMMIT);
      assert.equal(merged.confirmedAutomatically, true, 'the record keeps saying who merged it');
      assert.equal(merged.confirmedByUserId, null);
      assert.deepEqual(await approvalCards(stack.db, w.projectId), [], 'still no card, before or after');
      const [landingJob] = await landingsOf(stack.db, w.projectId);
      assert.equal(landingJob!.state, 'LANDED');
      assert.equal(landingJob!.confirmedAutomatically, true, 'the job record says the landing was automatic');

      // The ledger: the task's work is on main, and the receipt itself says nobody pressed it.
      const receipts = await mainReceipts(stack.db, taskId);
      assert.equal(receipts.length, 1, 'one receipt that the task is on main');
      assert.equal(receipts[0]!.result, 'MERGED');
      assert.equal(receipts[0]!.targetShaAfter, MERGE_COMMIT);
      assert.equal((receipts[0]!.detail as Record<string, unknown>).confirmedAutomatically, true,
        'the ledger marks this merge as the platform\'s, not a person\'s');
      assert.deepEqual([...merged.receiptIds].sort(), receipts.map((r) => r.id).sort());

      // The receipt card the conversation draws: what went onto main, that the setting did it, and
      // the one command that takes it back out.
      const [record] = await stack.promotions.readMerged(w.ownerId, w.projectId);
      assert.ok(record?.merged, 'the merge is on the record the conversation draws its receipt from');
      assert.equal(record.merged.sha, MERGE_COMMIT, 'the receipt names the merge commit now on main');
      assert.equal(record.merged.automatic, true, 'the receipt says it was merged under Automatic');
      assert.equal(record.merged.byUserId, null);
      assert.equal(record.merged.revert, `git revert -m 1 ${MERGE_COMMIT}`, 'and how to undo exactly this merge');
      assert.equal(record.landsAs, 'MERGE_COMMIT');
      assert.deepEqual(record.taskIds, [taskId], 'and what it carried');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('(a) a task that failed to land on the project branch does not keep the project\'s merge into main in front of the owner',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'auto-task-item', { line: 'PROJECT_BRANCH' });
      // Task one lands on the project branch; task two's landing conflicts and is left open.
      await doneCodeTask(stack, w, `${w.label}-one`);
      await doneCodeTask(stack, w, `${w.label}-two`);
      const first = await onlyClaim(stack, w, 'LAND_TASK');
      await report(stack, w, first, {
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: TASK_BRANCH_TIP,
        targetShaBefore: LINE_BEFORE,
        testedSha: LANDED_ON_LINE,
        testedTreeSha: LANDED_TREE,
        landedSha: LANDED_ON_LINE,
        landedTreeSha: LANDED_TREE,
      });
      const second = await onlyClaim(stack, w, 'LAND_TASK');
      await report(stack, w, second, {
        state: 'CONFLICT',
        phase: 'REBASE',
        sourceSha: 'b'.repeat(40),
        targetShaBefore: LANDED_ON_LINE,
        conflicts: ['src/web/src/pages/ProjectsPage.tsx'],
      });
      const conflicts = () => stack.db.projectOpenItem.count({
        where: { projectId: w.projectId, kind: 'INTEGRATION_CONFLICT', state: 'OPEN' },
      });
      assert.equal(await conflicts(), 1, 'the second task\'s conflict is open');

      // The queue is empty now, so the landing that finished last made the candidate. Task two's
      // work is not on the branch, so it is in nothing this merge carries, and its conflict holds the
      // merge back no longer (owner decision 2026-10-15): the checking card says so, and a clean
      // check is the setting's to confirm.
      assert.equal((await stack.promotions.readCurrent(w.ownerId, w.projectId))?.onPass, 'MERGE',
        'the checking card says a pass merges by itself');
      const check = await onlyClaim(stack, w, 'CHECK_PROMOTION');
      await report(stack, w, check, cleanCheck());
      const confirmed = await promotionOf(stack.db, w.projectId);
      assert.equal(confirmed.state, 'CONFIRMED');
      assert.equal(confirmed.confirmedAutomatically, true, 'the setting confirmed it');
      assert.deepEqual(await approvalCards(stack.db, w.projectId), [], 'no card was put in front of the owner');
      const land = await onlyClaim(stack, w, 'LAND_PROMOTION');
      assert.equal(land.automatic, true, 'and its landing is handed out under the setting');
      assert.equal(await conflicts(), 1, 'task two\'s conflict is still the coordinator\'s to repair');
    } finally {
      await stack.db.$disconnect();
    }
  });

// ── (c) MAIN line: the card ─────────────────────────────────────────────────────────────────────

test('(c) a MAIN-line project asks for every merge into main',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'auto-main-line', { line: 'MAIN' });
      // On a MAIN line the DONE itself makes the candidate — the task's own branch (M-F2).
      await doneCodeTask(stack, w, w.label);
      const check = await onlyClaim(stack, w, 'CHECK_PROMOTION');
      assert.equal(check.promotionSourceKind, 'TASK_BRANCH');
      assert.equal((await stack.promotions.readCurrent(w.ownerId, w.projectId))?.onPass, 'ASK',
        'a MAIN line asks, and its checking card says so');
      const checked = await report(stack, w, check, cleanCheck({ sourceSha: TASK_BRANCH_TIP }));
      assert.equal(checked.accepted, true);
      await assertAskedAsBefore(stack, w, 'a MAIN line');
      assert.equal((await promotionOf(stack.db, w.projectId)).sourceKind, 'TASK_BRANCH');
    } finally {
      await stack.db.$disconnect();
    }
  });

// ── (d) project branch, but not clean: the card (or today's block) ──────────────────────────────

test('(d) a red check does not merge by itself: blocked for the coordinator as before, and nothing lands',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'auto-red', { line: 'PROJECT_BRANCH' });
      const { check } = await checkInHand(stack, w);
      const failed = await report(stack, w, check, {
        state: 'CHECK_FAILED',
        phase: 'CHECK',
        sourceSha: LANDED_ON_LINE,
        targetShaBefore: MAIN_CHECKED,
        upstreamSha: MAIN_CHECKED,
        testedSha: CHECK_MERGE,
        testedTreeSha: CHECKED_TREE,
        checks: [{ ...GREEN_CHECK, exitCode: 1, outputTail: '1 failing\n' }],
      });
      assert.equal(failed.accepted, true);
      const promotion = await promotionOf(stack.db, w.projectId);
      assert.equal(promotion.state, 'BLOCKED', 'a red check blocks the candidate, as it always has');
      assert.equal(promotion.confirmedAutomatically, false);
      const items = await stack.db.projectOpenItem.findMany({ where: { projectId: w.projectId }, select: { kind: true, state: true } });
      assert.deepEqual(items, [{ kind: 'INTEGRATION_CHECK_FAILED', state: 'OPEN' }], 'the failing check is somebody\'s to look at');
      assert.deepEqual(await landingsOf(stack.db, w.projectId), [], 'nothing was queued to land');

      // And a READY that carries a red check is not taken at its word: the card, not a merge.
      const w2 = await world(stack, 'auto-red-ready', { line: 'PROJECT_BRANCH' });
      const second = await checkInHand(stack, w2);
      await report(stack, w2, second.check, cleanCheck({ checks: [GREEN_CHECK, { ...GREEN_CHECK, exitCode: 2 }] }));
      await assertAskedAsBefore(stack, w2, 'a READY with a red check in it');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('(d) a conflict does not merge by itself: blocked for the coordinator as before, and nothing lands',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'auto-conflict', { line: 'PROJECT_BRANCH' });
      const { check } = await checkInHand(stack, w);
      const conflicted = await report(stack, w, check, {
        state: 'CONFLICT',
        phase: 'MERGE',
        sourceSha: LANDED_ON_LINE,
        targetShaBefore: MAIN_CHECKED,
        upstreamSha: MAIN_CHECKED,
        conflicts: ['src/apiserver/src/projects/project-promotion.service.ts'],
      });
      assert.equal(conflicted.accepted, true);
      const promotion = await promotionOf(stack.db, w.projectId);
      assert.equal(promotion.state, 'BLOCKED');
      assert.equal(promotion.confirmedAutomatically, false);
      const items = await stack.db.projectOpenItem.findMany({ where: { projectId: w.projectId }, select: { kind: true, state: true } });
      assert.deepEqual(items, [{ kind: 'INTEGRATION_CONFLICT', state: 'OPEN' }]);
      assert.deepEqual(await landingsOf(stack.db, w.projectId), [], 'nothing was queued to land');

      // A READY that still names conflicting paths is not a clean one either.
      const w2 = await world(stack, 'auto-conflict-ready', { line: 'PROJECT_BRANCH' });
      const second = await checkInHand(stack, w2);
      await report(stack, w2, second.check, cleanCheck({ conflicts: ['README.md'] }));
      await assertAskedAsBefore(stack, w2, 'a READY that names a conflict');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('(d) main moving after the check lands nothing: the candidate is checked again on the new main and merged by itself, no card',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'auto-main-moved', { line: 'PROJECT_BRANCH' });
      const { taskId, check } = await checkInHand(stack, w);
      await report(stack, w, check, cleanCheck());
      assert.equal((await promotionOf(stack.db, w.projectId)).confirmedAutomatically, true, 'clean at the check');
      const land = await onlyClaim(stack, w, 'LAND_PROMOTION');
      assert.equal(land.automatic, true);

      // The runner found main at MAIN_MOVED, not MAIN_CHECKED: it merges nothing, checks nothing,
      // and says READY (TestAutomaticPromotionHandsBackAMovedUpstream).
      const cameBack = await report(stack, w, land, {
        state: 'READY',
        phase: 'MERGE',
        sourceSha: LANDED_ON_LINE,
        targetShaBefore: MAIN_MOVED,
        upstreamSha: MAIN_MOVED,
      });
      assert.equal(cameBack.accepted, true);
      assert.equal(cameBack.openItemId, null, 'a moved main opened nothing for anybody');

      // Owner decision 2026-10-15: the authorization still stands, so the candidate is checked again
      // on the main the landing found instead of being put in front of the owner.
      const rechecking = await promotionOf(stack.db, w.projectId);
      assert.equal(rechecking.state, 'CHECKING', 'the candidate is checked again');
      assert.equal(rechecking.confirmedAutomatically, false, 'nothing stands confirmed while it is');
      assert.equal(rechecking.confirmedAt, null);
      assert.equal(rechecking.landJobId, null, 'no landing is in flight');
      assert.equal(rechecking.mergedSha, null, 'nothing was merged');
      assert.equal(rechecking.sourceSha, LANDED_ON_LINE, 'the same source: only main has moved');
      assert.deepEqual(await approvalCards(stack.db, w.projectId), [], 'no card for a moved main');
      assert.equal(await stack.db.projectOpenItem.count({
        where: { projectId: w.projectId, kind: { in: ['INTEGRATION_CONFLICT', 'INTEGRATION_CHECK_FAILED', 'INTEGRATION_ERROR'] } },
      }), 0, 'and no failure for the coordinator either');
      const [attempted] = await landingsOf(stack.db, w.projectId);
      assert.equal(attempted!.state, 'READY', 'the automatic landing ended without landing');
      assert.equal(attempted!.confirmedAutomatically, true, 'and its record still says whose it was');
      assert.equal(attempted!.landedSha, null);
      assert.equal((await stack.promotions.readCurrent(w.ownerId, w.projectId))?.onPass, 'MERGE',
        'the checking card says a pass still merges by itself');
      assert.deepEqual(await mainReceipts(stack.db, taskId), [], 'no receipt says the work is on main yet');

      // The check again, on the main the landing found — the same frozen source. Clean, so the
      // setting confirms it as it confirmed the first one, bound to the new main and the new tree.
      const recheck = await onlyClaim(stack, w, 'CHECK_PROMOTION');
      assert.equal(recheck.sourceSha, LANDED_ON_LINE);
      await report(stack, w, recheck, cleanCheck({
        targetShaBefore: MAIN_MOVED,
        upstreamSha: MAIN_MOVED,
        testedSha: RECHECK_MERGE,
        testedTreeSha: RECHECKED_TREE,
      }));
      const reconfirmed = await promotionOf(stack.db, w.projectId);
      assert.equal(reconfirmed.state, 'CONFIRMED');
      assert.equal(reconfirmed.confirmedAutomatically, true);
      assert.equal(reconfirmed.upstreamShaChecked, MAIN_MOVED, 'bound to the main the second check ran against');
      assert.equal(reconfirmed.mergeTreeSha, RECHECKED_TREE);
      const second = await onlyClaim(stack, w, 'LAND_PROMOTION');
      assert.equal(second.automatic, true);
      assert.equal(second.upstreamShaChecked, MAIN_MOVED);
      assert.equal(second.mergeTreeSha, RECHECKED_TREE);
      await report(stack, w, second, {
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: LANDED_ON_LINE,
        targetShaBefore: MAIN_MOVED,
        upstreamSha: MAIN_MOVED,
        testedSha: MERGE_COMMIT,
        testedTreeSha: RECHECKED_TREE,
        landedSha: MERGE_COMMIT,
        landedTreeSha: RECHECKED_TREE,
      });
      const merged = await promotionOf(stack.db, w.projectId);
      assert.equal(merged.state, 'MERGED');
      assert.equal(merged.mergedSha, MERGE_COMMIT);
      assert.equal(merged.confirmedAutomatically, true, 'merged by the setting, as the first check would have been');
      assert.deepEqual(await approvalCards(stack.db, w.projectId), [], 'and the owner was never asked');
      assert.equal((await mainReceipts(stack.db, taskId)).length, 1, 'the task\'s work is on main');
    } finally {
      await stack.db.$disconnect();
    }
  });

test(`(d) main moving under ${AUTOMATIC_MERGE_ATTEMPTS} automatic landings in a row puts the candidate in front of the owner, whose press re-checks and merges`,
  { skip, timeout: 240_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'auto-main-racing', { line: 'PROJECT_BRANCH' });
      const { taskId, check } = await checkInHand(stack, w);
      await report(stack, w, check, cleanCheck());
      // Landing n finds main one merge further on than its check left it: the first check ran on
      // MAIN_CHECKED, and every check after it on the main the landing before it found.
      const checkedOn = (n: number): string => (n === 1 ? MAIN_CHECKED : movedMain(n - 1));
      for (let attempt = 1; attempt <= AUTOMATIC_MERGE_ATTEMPTS; attempt += 1) {
        const land = await onlyClaim(stack, w, 'LAND_PROMOTION');
        assert.equal(land.automatic, true, `landing ${attempt} is the setting's`);
        assert.equal(land.upstreamShaChecked, checkedOn(attempt), `landing ${attempt} is bound to its check's main`);
        const cameBack = await report(stack, w, land, {
          state: 'READY',
          phase: 'MERGE',
          sourceSha: LANDED_ON_LINE,
          targetShaBefore: movedMain(attempt),
          upstreamSha: movedMain(attempt),
          // J-T13: an automatic landing reports the move like any other, and the row keeps it even
          // though the answer is READY (the candidate is checked again, not re-queued).
          upstreamMovedCommits: { total: 1, commits: [{ sha: movedMain(attempt), subject: `moved ${attempt}` }] },
        });
        const carried = await landingRow(stack.db, land.jobId);
        assert.equal(
          (carried.upstreamMovedCommits as unknown as UpstreamMovedCommitsEnriched).commits[0]!.sha,
          movedMain(attempt),
          `landing ${attempt}: the row carries the commits the runner measured`,
        );
        if (attempt === AUTOMATIC_MERGE_ATTEMPTS) {
          assert.ok(cameBack.openItemId, `landing ${attempt} found main moved again: the owner is asked`);
          break;
        }
        assert.equal(cameBack.openItemId, null, `landing ${attempt}: no card yet`);
        assert.equal((await promotionOf(stack.db, w.projectId)).state, 'CHECKING', `landing ${attempt}: checked again`);
        const recheck = await onlyClaim(stack, w, 'CHECK_PROMOTION');
        await report(stack, w, recheck, cleanCheck({
          targetShaBefore: movedMain(attempt),
          upstreamSha: movedMain(attempt),
        }));
        assert.equal((await promotionOf(stack.db, w.projectId)).confirmedAutomatically, true,
          `check ${attempt + 1} on the new main is clean, and the setting confirms it again`);
      }

      const lastChecked = checkedOn(AUTOMATIC_MERGE_ATTEMPTS);
      const promotion = await promotionOf(stack.db, w.projectId);
      assert.equal(promotion.state, 'READY', 'the candidate is the owner\'s question now');
      assert.equal(promotion.confirmedAutomatically, false);
      assert.equal(promotion.confirmedByUserId, null);
      assert.equal(promotion.landJobId, null, 'no landing is in flight');
      assert.equal(promotion.mergedSha, null, 'nothing was merged');
      assert.equal(promotion.upstreamShaChecked, lastChecked, 'the check it has is the last one it got');
      const cards = await approvalCards(stack.db, w.projectId);
      assert.equal(cards.length, 1, `one card — ${await jobsOf(stack.db, w.projectId)}`);
      assert.equal(cards[0]!.state, 'OPEN');
      assert.equal(cards[0]!.assignee, 'OWNER');
      assert.equal(promotion.openItemId, cards[0]!.id, 'the candidate names its card');
      assert.equal((cards[0]!.payload as { upstreamShaChecked?: string }).upstreamShaChecked, lastChecked,
        'the card is about the main the last check ran against, not the one the landing found');
      const landings = await landingsOf(stack.db, w.projectId);
      assert.equal(landings.length, AUTOMATIC_MERGE_ATTEMPTS, 'one automatic landing per attempt, and no more');
      for (const landing of landings) {
        assert.equal(landing.state, 'READY', 'each ended without landing');
        assert.equal(landing.confirmedAutomatically, true, 'and each record says whose it was');
        assert.equal(landing.landedSha, null);
      }
      assert.equal(await stack.db.projectIntegrationJob.count({
        where: { projectId: w.projectId, kind: 'CHECK_PROMOTION' },
      }), AUTOMATIC_MERGE_ATTEMPTS, 'the first check and one more per landing that found main moved');
      assert.equal(await stack.db.projectOpenItem.count({
        where: { projectId: w.projectId, kind: { in: ['INTEGRATION_CONFLICT', 'INTEGRATION_CHECK_FAILED', 'INTEGRATION_ERROR'] } },
      }), 0, 'a moving main is the owner\'s question, not a failure for the coordinator');
      assert.deepEqual(await mainReceipts(stack.db, taskId), [], 'no receipt says the work is on main');

      // The owner presses the card, and from here it is the landing it always was: not the
      // setting's, bound to nothing tighter than M5, re-checked on the new main and merged.
      await stack.promotions.confirm({ userId: w.ownerId }, w.projectId, promotion.id, LANDED_ON_LINE);
      const pressed = await onlyClaim(stack, w, 'LAND_PROMOTION');
      assert.equal(pressed.automatic, undefined, 'the owner\'s landing carries no automatic mark');
      assert.equal(pressed.upstreamShaChecked, lastChecked);
      const now = movedMain(AUTOMATIC_MERGE_ATTEMPTS);
      await stack.jobs.progress(w.runnerId, pressed.jobId, {
        claimGeneration: pressed.claimGeneration,
        leaseOwner: pressed.leaseOwner,
        phase: 'MERGE',
        upstreamMoved: { from: lastChecked, to: now, commits: 1 },
      });
      assert.equal((await promotionOf(stack.db, w.projectId)).state, 'RECHECKING', 'M5: re-checked, not asked again');
      await report(stack, w, pressed, {
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: LANDED_ON_LINE,
        targetShaBefore: now,
        upstreamSha: now,
        testedSha: MERGE_COMMIT,
        testedTreeSha: CHECKED_TREE,
        landedSha: MERGE_COMMIT,
        landedTreeSha: CHECKED_TREE,
        checks: [GREEN_CHECK],
      });
      const merged = await promotionOf(stack.db, w.projectId);
      assert.equal(merged.state, 'MERGED');
      assert.equal(merged.confirmedByUserId, w.ownerId, 'merged by the owner\'s press');
      assert.equal(merged.confirmedAutomatically, false);
      const [record] = await stack.promotions.readMerged(w.ownerId, w.projectId);
      assert.equal(record?.merged?.automatic, false);
      assert.equal(record?.merged?.byUserId, w.ownerId);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('(d) a runner that would re-check a moved main and merge it is never trusted with an automatic merge',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'auto-older-runner', { line: 'PROJECT_BRANCH', capabilities: OLDER });
      const { check } = await checkInHand(stack, w);
      await report(stack, w, check, cleanCheck());
      await assertAskedAsBefore(stack, w, 'a runner that has not said it hands a moved main back');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('(d) the authorization is read again when the landing is handed out: taken back since the check, the owner is asked and nothing lands; a task failing to land since then takes nothing back',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      // The project paused between the check that confirmed the merge and the heartbeat that would
      // hand its landing to a runner: the yes it was queued under has been withdrawn.
      const off = await world(stack, 'auto-revoked', { line: 'PROJECT_BRANCH' });
      const first = await checkInHand(stack, off);
      await report(stack, off, first.check, cleanCheck());
      assert.equal((await promotionOf(stack.db, off.projectId)).confirmedAutomatically, true, 'clean, and not paused, at the check');
      // Only a started project can be paused (project_paused_shape); the decision reads the pause alone.
      await stack.db.project.update({
        where: { id: off.projectId },
        data: { startedAt: new Date(), pausedAt: new Date(), pausedReason: 'OWNER', configRevision: { increment: 1 } },
      });
      assert.deepEqual(await heartbeat(stack, off), [], 'a landing of a paused project was handed to a runner');
      await assertHandedBack(stack, off, first.taskId, 'the project paused after the check');
      assert.equal(await stack.db.projectOpenItem.count({
        where: { projectId: off.projectId, kind: { in: ['INTEGRATION_CONFLICT', 'INTEGRATION_CHECK_FAILED', 'INTEGRATION_ERROR'] } },
      }), 0, 'a withdrawn authorization is the owner\'s question, not a failure for the coordinator');

      // An integration exception opened on the project in the same interval — a later task's landing
      // on the project branch conflicted. Its landing is claimed by a process that is never handed an
      // automatic one, so it is the only job that moves before the one under test is claimed. That
      // task's work is not on the branch, so it is in nothing this merge carries, and the yes the
      // landing was queued under still stands (owner decision 2026-10-15): the landing goes out.
      const since = await world(stack, 'auto-item-since', { line: 'PROJECT_BRANCH' });
      const second = await checkInHand(stack, since);
      await report(stack, since, second.check, cleanCheck());
      assert.equal((await promotionOf(stack.db, since.projectId)).confirmedAutomatically, true, 'clean at the check');
      await doneCodeTask(stack, since, `${since.label}-later`);
      const later = await onlyClaim(stack, since, 'LAND_TASK', OLDER);
      await report(stack, since, later, {
        state: 'CONFLICT',
        phase: 'REBASE',
        sourceSha: 'b'.repeat(40),
        targetShaBefore: LANDED_ON_LINE,
        conflicts: ['src/web/src/pages/ProjectsPage.tsx'],
      });
      const handedOut = await heartbeat(stack, since);
      assert.equal(handedOut.length, 1, `the automatic landing was not handed out — ${await jobsOf(stack.db, since.projectId)}`);
      assert.equal(handedOut[0]!.kind, 'LAND_PROMOTION');
      assert.equal(handedOut[0]!.automatic, true, 'still the setting\'s');
      assert.deepEqual(await approvalCards(stack.db, since.projectId), [], 'and nobody was asked');
    } finally {
      await stack.db.$disconnect();
    }
  });

// ── (e) the owner's own press: unchanged ────────────────────────────────────────────────────────

test('(e) the owner\'s confirmation still merges and leaves the receipt it always did',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'owner-press', { line: 'PROJECT_BRANCH', capabilities: OLDER });
      const { taskId, check } = await checkInHand(stack, w);
      await report(stack, w, check, cleanCheck());
      await assertAskedAsBefore(stack, w, 'before the press');
      const promotion = await promotionOf(stack.db, w.projectId);

      const view = await stack.promotions.confirm({ userId: w.ownerId }, w.projectId, promotion.id, LANDED_ON_LINE);
      assert.equal(view.state, 'CONFIRMED');
      const [card] = await approvalCards(stack.db, w.projectId);
      assert.equal(card!.state, 'RESOLVED');
      assert.equal(card!.resolution, 'APPROVED');
      assert.equal(card!.resolvedBy, 'USER');
      const confirmed = await promotionOf(stack.db, w.projectId);
      assert.equal(confirmed.confirmedByUserId, w.ownerId);
      assert.equal(confirmed.confirmedAutomatically, false);

      const land = await onlyClaim(stack, w, 'LAND_PROMOTION');
      assert.equal(land.automatic, undefined, 'a pressed landing is not bound the way an automatic one is');
      assert.equal(land.upstreamShaChecked, MAIN_CHECKED);
      assert.equal(land.mergeTreeSha, CHECKED_TREE);
      const [queued] = await landingsOf(stack.db, w.projectId);
      assert.equal(queued!.confirmedAutomatically, false);

      await report(stack, w, land, {
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: LANDED_ON_LINE,
        targetShaBefore: MAIN_CHECKED,
        upstreamSha: MAIN_CHECKED,
        testedSha: MERGE_COMMIT,
        testedTreeSha: CHECKED_TREE,
        landedSha: MERGE_COMMIT,
        landedTreeSha: CHECKED_TREE,
      });
      const merged = await promotionOf(stack.db, w.projectId);
      assert.equal(merged.state, 'MERGED');
      assert.equal(merged.mergedSha, MERGE_COMMIT);
      assert.equal(merged.confirmedByUserId, w.ownerId);
      const receipts = await mainReceipts(stack.db, taskId);
      assert.equal(receipts.length, 1);
      assert.equal(receipts[0]!.result, 'MERGED');
      assert.equal('confirmedAutomatically' in (receipts[0]!.detail as Record<string, unknown>), false,
        'a pressed merge\'s receipt is written exactly as before');
      const [record] = await stack.promotions.readMerged(w.ownerId, w.projectId);
      assert.equal(record?.merged?.sha, MERGE_COMMIT);
      assert.equal(record?.merged?.byUserId, w.ownerId);
      assert.equal(record?.merged?.automatic, false);
    } finally {
      await stack.db.$disconnect();
    }
  });

// ── (f) J-T13: the first refused push ends the landing, not the confirmation ─────────────────────

/** One owner-confirmed landing whose push lost the race, as the runner reports it (J-T13): the
 *  commits that moved main, which every further assertion reads off the job row. */
async function refusedPush(
  stack: Stack,
  w: World,
  land: IntegrationJobCommand,
  commits: Array<{ sha: string; subject: string }>,
) {
  return report(stack, w, land, {
    state: 'ERROR',
    phase: 'PUSH',
    errorCode: 'TARGET_MOVED',
    upstreamMovedCommits: { total: commits.length, commits },
  });
}

function integrationErrorItems(db: PrismaClient, projectId: string) {
  return db.projectOpenItem.findMany({
    where: { projectId, kind: 'INTEGRATION_ERROR' },
    orderBy: { createdAt: 'asc' },
    select: { id: true, state: true, payload: true },
  });
}

function landingRow(db: PrismaClient, jobId: string) {
  return db.projectIntegrationJob.findUniqueOrThrow({
    where: { id: jobId },
    select: {
      id: true, generation: true, state: true, errorCode: true, confirmedAutomatically: true,
      sourceSha: true, landedSha: true, upstreamMovedCommits: true, claimGeneration: true,
    },
  });
}

test('(f) J-T13: a refused push ends the landing only — the confirmation stands, the next generation is queued, and Cancel is available again',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'owner-stolen-push', { line: 'PROJECT_BRANCH', capabilities: OLDER });
      const { check } = await checkInHand(stack, w);
      await report(stack, w, check, cleanCheck());
      const promotion = await promotionOf(stack.db, w.projectId);
      await stack.promotions.confirm({ userId: w.ownerId }, w.projectId, promotion.id, LANDED_ON_LINE);

      const land = await onlyClaim(stack, w, 'LAND_PROMOTION');
      const moved = movedMain(1);
      const taken = await refusedPush(stack, w, land, [{ sha: moved, subject: 'somebody else landed first' }]);
      assert.equal(taken.accepted, true);

      // The candidate is still the owner's confirmation, and the landing it points at is a new one.
      const still = await promotionOf(stack.db, w.projectId);
      assert.equal(still.state, 'CONFIRMED', 'the owner is not asked again');
      assert.equal(still.confirmedByUserId, w.ownerId);
      assert.ok(still.confirmedAt, 'the confirmation it was already given is kept');
      assert.ok(still.landJobId);
      // §3.6 / §2.9 LS1: while it is confirmed, the card's check line opens the landing it is on.
      const confirmed = await stack.promotions.readCurrent(w.ownerId, w.projectId);
      const round = await stack.db.projectLanding.findFirstOrThrow({
        where: { projectId: w.projectId, subject: 'PROMOTION' },
        select: { sessionId: true },
      });
      assert.equal(confirmed?.landingSessionId, round.sessionId,
        'the confirmed candidate names the landing session of its round');
      assert.notEqual(still.landJobId, land.jobId, 'a new generation was queued');
      assert.equal((await approvalCards(stack.db, w.projectId)).length, 1,
        'the card answered when the owner confirmed is the only one');
      assert.deepEqual(await integrationErrorItems(stack.db, w.projectId), [],
        'a steal that was re-queued is nobody\'s todo');

      // The ending row carries the move, with the control plane's own reading of each commit.
      const ended = await landingRow(stack.db, land.jobId);
      assert.equal(ended.state, 'ERROR');
      assert.equal(ended.errorCode, 'TARGET_MOVED');
      assert.equal(ended.landedSha, null);
      const list = ended.upstreamMovedCommits as unknown as UpstreamMovedCommitsEnriched;
      assert.equal(list.total, 1);
      assert.equal(list.commits.length, 1);
      assert.equal(list.commits[0]!.sha, moved);
      assert.equal(list.commits[0]!.subject, 'somebody else landed first');
      assert.equal(list.commits[0]!.outsideQueue, true, 'no LAND_PROMOTION on this queue landed it');
      assert.equal('landedBy' in list.commits[0]!, false);

      // The next generation: the same frozen source, still bound to the check it has so main moving
      // is what it must re-check against (M5), and not the setting's. Not claimed yet — a QUEUED row
      // is the whole of a fresh lease.
      const nextRow = await landingRow(stack.db, still.landJobId!);
      assert.equal(nextRow.generation, 2);
      assert.equal(nextRow.confirmedAutomatically, false);
      assert.equal(nextRow.state, 'QUEUED');
      assert.equal(nextRow.sourceSha, LANDED_ON_LINE, 'the same frozen source');

      // A new claim generation resets the push boundary (§2.2 J-T4), so the owner's Cancel is
      // available again for the whole of the next attempt: no "already being pushed" refusal, and a
      // QUEUED row ends cancelled on the spot.
      const cancelled = await stack.promotions.cancel({ userId: w.ownerId }, w.projectId, still.id);
      assert.equal(cancelled.state, 'CANCELLED');
      assert.equal((await landingRow(stack.db, still.landJobId!)).state, 'CANCELLED',
        'a queued landing the owner called back ends cancelled on the spot');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('(f) J-T13: the generation queued under the same confirmation checks the new main and lands there, with its receipt',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'owner-stolen-then-lands', { line: 'PROJECT_BRANCH', capabilities: OLDER });
      const { taskId, check } = await checkInHand(stack, w);
      await report(stack, w, check, cleanCheck());
      const promotion = await promotionOf(stack.db, w.projectId);
      await stack.promotions.confirm({ userId: w.ownerId }, w.projectId, promotion.id, LANDED_ON_LINE);

      const first = await onlyClaim(stack, w, 'LAND_PROMOTION');
      const moved = movedMain(1);
      await refusedPush(stack, w, first, [{ sha: moved, subject: 'somebody else landed first' }]);
      const next = await onlyClaim(stack, w, 'LAND_PROMOTION');
      assert.equal(next.upstreamShaChecked, MAIN_CHECKED, 'the check it has, not the main the steal found');
      assert.equal(next.sourceSha, LANDED_ON_LINE, 'the same frozen source');

      // What the runner of the next generation does with a moved main (M5): re-merge, re-check,
      // land. The result says so.
      await report(stack, w, next, {
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: LANDED_ON_LINE,
        targetShaBefore: moved,
        upstreamSha: moved,
        testedSha: MERGE_COMMIT,
        testedTreeSha: CHECKED_TREE,
        landedSha: MERGE_COMMIT,
        landedTreeSha: CHECKED_TREE,
        checks: [GREEN_CHECK],
      });
      const merged = await promotionOf(stack.db, w.projectId);
      assert.equal(merged.state, 'MERGED');
      assert.equal(merged.mergedSha, MERGE_COMMIT);
      assert.equal(merged.confirmedByUserId, w.ownerId, 'merged under the owner\'s own press');
      assert.equal(merged.confirmedAutomatically, false);
      // §3.6 / §2.9 LS1: the merge's receipt opens the landing session that made it.
      const [receiptView] = await stack.promotions.readMerged(w.ownerId, w.projectId);
      const round = await stack.db.projectLanding.findFirstOrThrow({
        where: { projectId: w.projectId, subject: 'PROMOTION' },
        select: { sessionId: true },
      });
      assert.equal(receiptView?.landingSessionId, round.sessionId,
        'the merged receipt names the landing session that merged it');
      assert.deepEqual(await integrationErrorItems(stack.db, w.projectId), [],
        'nothing about the steal was anybody\'s todo');
      const receipts = await mainReceipts(stack.db, taskId);
      assert.equal(receipts.length, 1, 'the work is on main, and the ledger says so');
      assert.equal(receipts[0]!.result, 'MERGED');
      assert.equal(receipts[0]!.targetShaAfter, MERGE_COMMIT);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('(f) J-T13: the third consecutive refused push blocks the candidate, and its INTEGRATION_ERROR carries the commits',
  { skip, timeout: 240_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'owner-three-steals', { line: 'PROJECT_BRANCH', capabilities: OLDER });
      const { check } = await checkInHand(stack, w);
      await report(stack, w, check, cleanCheck());
      const promotion = await promotionOf(stack.db, w.projectId);
      await stack.promotions.confirm({ userId: w.ownerId }, w.projectId, promotion.id, LANDED_ON_LINE);

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const land = await onlyClaim(stack, w, 'LAND_PROMOTION');
        const moved = movedMain(attempt);
        await refusedPush(stack, w, land, [{ sha: moved, subject: `move ${attempt}` }]);
        if (attempt < 3) {
          const waiting = await promotionOf(stack.db, w.projectId);
          assert.equal(waiting.state, 'CONFIRMED', `steal ${attempt}: still the owner's`);
          assert.deepEqual(await integrationErrorItems(stack.db, w.projectId), [],
            `steal ${attempt}: re-queued, so nobody's todo`);
          continue;
        }
        const blocked = await promotionOf(stack.db, w.projectId);
        assert.equal(blocked.state, 'BLOCKED', 'three in a row is a main a check cannot keep up with');
        assert.equal(blocked.blockedReason, 'ERROR');
        const items = await integrationErrorItems(stack.db, w.projectId);
        assert.equal(items.length, 1, 'the coordinator is given the failure once');
        assert.equal(items[0]!.state, 'OPEN');
        const payload = items[0]!.payload as { upstreamMovedCommits?: UpstreamMovedCommitsEnriched };
        assert.equal(payload.upstreamMovedCommits?.total, 1);
        assert.equal(payload.upstreamMovedCommits?.commits[0]?.sha, moved,
          'the item carries the list that ended it, at the payload\'s top level');
      }
      const landings = await landingsOf(stack.db, w.projectId);
      assert.equal(landings.length, 3, 'one landing per attempt, and no more');
      for (const landing of landings) {
        assert.equal(landing.state, 'ERROR');
        assert.equal(landing.confirmedAutomatically, false);
      }
      assert.equal(await stack.db.projectIntegrationJob.count({
        where: { projectId: w.projectId, kind: 'LAND_PROMOTION', state: { in: ['QUEUED', 'RUNNING'] } },
      }), 0, 'a blocked candidate queues nothing');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('(f) an old runner\'s TARGET_MOVED keeps today\'s path: no commits reported, the candidate is blocked as before',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'owner-old-runner', { line: 'PROJECT_BRANCH', capabilities: OLDER });
      const { check } = await checkInHand(stack, w);
      await report(stack, w, check, cleanCheck());
      const promotion = await promotionOf(stack.db, w.projectId);
      await stack.promotions.confirm({ userId: w.ownerId }, w.projectId, promotion.id, LANDED_ON_LINE);
      const land = await onlyClaim(stack, w, 'LAND_PROMOTION');
      // No upstreamMovedCommits: a runner that predates J-T13.
      await report(stack, w, land, { state: 'ERROR', phase: 'PUSH', errorCode: 'TARGET_MOVED' });
      const blocked = await promotionOf(stack.db, w.projectId);
      assert.equal(blocked.state, 'BLOCKED', 'a result the build cannot read the move from is not re-queued');
      assert.equal(await stack.db.projectIntegrationJob.count({
        where: { projectId: w.projectId, kind: 'LAND_PROMOTION' },
      }), 1, 'no next generation was queued');
      const ended = await landingRow(stack.db, land.jobId);
      assert.equal(ended.upstreamMovedCommits, null);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('(f) upstreamMovedCommits: outsideQueue for what the queue did not land, this account\'s ids, and only the reason for another account\'s',
  { skip, timeout: 240_000 }, async () => {
    const stack = await connect();
    try {
      // This account's own promotion lands a merge commit on main.
      const owner = await world(stack, 'enrich-owner', { line: 'PROJECT_BRANCH' });
      const { check: ownerCheck } = await checkInHand(stack, owner);
      await report(stack, owner, ownerCheck, cleanCheck());
      const ownerPromotion = await promotionOf(stack.db, owner.projectId);
      const ownerLand = await onlyClaim(stack, owner, 'LAND_PROMOTION');
      await report(stack, owner, ownerLand, {
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: LANDED_ON_LINE,
        targetShaBefore: MAIN_CHECKED,
        upstreamSha: MAIN_CHECKED,
        testedSha: MERGE_COMMIT,
        testedTreeSha: CHECKED_TREE,
        landedSha: MERGE_COMMIT,
        landedTreeSha: CHECKED_TREE,
      });
      assert.equal((await promotionOf(stack.db, owner.projectId)).state, 'MERGED');

      // Another account's project, same repository and main: the same serial key (J1).
      const other = await world(stack, 'enrich-other', {
        line: 'PROJECT_BRANCH', capabilities: OLDER, repoUrl: owner.repoUrl,
      });
      const { check: otherCheck } = await checkInHand(stack, other);
      await report(stack, other, otherCheck, cleanCheck());
      const otherPromotion = await promotionOf(stack.db, other.projectId);
      await stack.promotions.confirm({ userId: other.ownerId }, other.projectId, otherPromotion.id, LANDED_ON_LINE);
      const otherLand = await onlyClaim(stack, other, 'LAND_PROMOTION');
      const claimed = await stack.db.projectIntegrationJob.findUniqueOrThrow({
        where: { id: otherLand.jobId },
      });

      // A landing of the other account's own queue that put a commit on main, written as the row a
      // real one leaves (its own result path is covered by the tests above).
      const ownSha = '7'.repeat(40);
      const ownLanding = await stack.db.projectIntegrationJob.create({
        data: {
          ownerId: other.ownerId,
          projectId: other.projectId,
          codebaseId: claimed.codebaseId,
          kind: 'LAND_PROMOTION',
          generation: 9,
          promotionId: otherPromotion.id,
          sessionId: claimed.sessionId,
          serialKey: claimed.serialKey,
          targetRef: claimed.targetRef,
          upstreamRef: claimed.upstreamRef,
          sourceRef: claimed.sourceRef,
          runnerId: other.runnerId,
          state: 'LANDED',
          testedSha: ownSha,
          testedTreeSha: CHECKED_TREE,
          landedSha: ownSha,
          landedTreeSha: CHECKED_TREE,
          idempotencyKey: `ij:v1:LAND_PROMOTION:${otherPromotion.id}:9`,
        },
      });
      const outsideSha = '8'.repeat(40);
      await refusedPush(stack, other, otherLand, [
        { sha: MERGE_COMMIT, subject: 'this account landed it' },
        { sha: ownSha, subject: 'the other account landed it' },
        { sha: outsideSha, subject: 'nobody here landed it' },
      ]);

      const row = await landingRow(stack.db, otherLand.jobId);
      const list = row.upstreamMovedCommits as unknown as UpstreamMovedCommitsEnriched;
      assert.equal(list.total, 3);
      const [anotherAccounts, mine, outside] = list.commits;
      assert.equal(anotherAccounts!.outsideQueue, false, 'another account\'s landing did put it there');
      assert.deepEqual(anotherAccounts!.landedBy, { reason: 'ANOTHER_ACCOUNT' },
        'another account is named by reason only — never its job, its candidate or its title');
      assert.equal(mine!.outsideQueue, false);
      assert.deepEqual(mine!.landedBy, { jobId: ownLanding.id, promotionId: otherPromotion.id },
        'this account\'s own landing names the job and the candidate');
      assert.equal(outside!.outsideQueue, true, 'nothing on this queue landed it');
      assert.equal('landedBy' in outside!, false);
    } finally {
      await stack.db.$disconnect();
    }
  });

// K7 uses the same landing result door and Automatic state machine as the scenarios above.
test('K7: no request and unmet criteria leave a terminal landing without a candidate; an explicit request is consumed once', { skip }, async (t) => {
  const stack = await connect(); t.after(() => stack.db.$disconnect());
  const w = await world(stack, 'k7-request', { line: 'PROJECT_BRANCH', requestPromotions: false });
  const projects = new ProjectsService(stack.db as unknown as PrismaService);
  await projects.update(w.ownerId, w.projectId, { acceptanceCriteriaItems: [{ text: 'Unfinished criterion', verificationMethod: 'Verify the remaining work.' }] } as never);
  await doneCodeTask(stack, w, 'k7-work');
  const landing = await onlyClaim(stack, w, 'LAND_TASK');
  await report(stack, w, landing, { state: 'LANDED', phase: 'VERIFY', sourceSha: TASK_BRANCH_TIP,
   targetShaBefore: LINE_BEFORE, testedSha: LANDED_ON_LINE, testedTreeSha: LANDED_TREE,
   landedSha: LANDED_ON_LINE, landedTreeSha: LANDED_TREE, aheadOfUpstream: 1 });
  assert.equal(await stack.db.projectPromotion.count({ where: { projectId: w.projectId } }), 0);
  const requested = await stack.promotions.requestPromotion(w.ownerId, w.projectId, w.coordinatorSessionId, '  Ship the baseline repair now.  ');
  assert.ok(requested.promotionId);
  const request = await stack.db.projectPromotionRequest.findUniqueOrThrow({ where: { id: requested.promotionRequestId } });
  assert.equal(request.reason, 'Ship the baseline repair now.');
  assert.equal(request.consumedByPromotionId, requested.promotionId);
  assert.equal(await stack.promotions.considerCandidate(w.projectId), null);
  const check = await onlyClaim(stack, w, 'CHECK_PROMOTION');
  await report(stack, w, check, cleanCheck());
  assert.equal((await promotionOf(stack.db, w.projectId)).confirmedAutomatically, true);
  const automaticLanding = await onlyClaim(stack, w, 'LAND_PROMOTION');
  await report(stack, w, automaticLanding, { state: 'LANDED', phase: 'VERIFY', sourceSha: LANDED_ON_LINE,
   targetShaBefore: MAIN_CHECKED, upstreamSha: MAIN_CHECKED, testedSha: MERGE_COMMIT,
   testedTreeSha: CHECKED_TREE, landedSha: MERGE_COMMIT, landedTreeSha: CHECKED_TREE, aheadOfUpstream: 2 });
  assert.equal((await promotionOf(stack.db, w.projectId)).state, 'MERGED');
  // A later terminal landing cannot reuse the consumed request, even after M-F4 runs.
  await doneCodeTask(stack, w, 'k7-next-work');
  const next = await onlyClaim(stack, w, 'LAND_TASK');
  await report(stack, w, next, { state: 'LANDED', phase: 'VERIFY', sourceSha: 'e'.repeat(40),
   targetShaBefore: LANDED_ON_LINE, testedSha: 'f'.repeat(40), testedTreeSha: LANDED_TREE,
   landedSha: 'f'.repeat(40), landedTreeSha: LANDED_TREE, aheadOfUpstream: 1 });
  assert.equal(await stack.db.projectPromotion.count({ where: { projectId: w.projectId } }), 1);
  assert.deepEqual(await heartbeat(stack, w), []);

  assert.equal(await stack.db.projectPromotionRequest.count({ where: { projectId: w.projectId, consumedByPromotionId: null } }), 0);
});

test('K7 request runner door: missing or different session is 403; blank or oversized reason is 400', { skip }, async (t) => {
  const stack = await connect(); t.after(() => stack.db.$disconnect());
  const w = await world(stack, 'k7-authority', { line: 'PROJECT_BRANCH', requestPromotions: false });
  const controller = new RunnerProjectsController({} as never, {} as never, {} as never, {} as never,
   {} as never, undefined, undefined, stack.promotions);
  for (const [session, reason, status] of [[undefined, 'Ship it', 403], ['', 'Ship it', 403], [randomUUID(), 'Ship it', 403],
   [w.coordinatorSessionId, '  \n ', 400], [w.coordinatorSessionId, 'x'.repeat(2001), 400]] as const) {
   await assert.rejects(controller.requestPromotion({ ownerId: w.ownerId } as never, session, w.projectId, { reason }),
    (error: unknown) => error instanceof HttpException && error.getStatus() === status
      && (error.getResponse() as { code?: string }).code === (status === 403
        ? 'INTEGRATION_REQUEST_PROMOTION_COORDINATOR_ONLY' : 'INTEGRATION_REQUEST_PROMOTION_REASON_REQUIRED'));
  }
  assert.equal(await stack.db.projectPromotionRequest.count({ where: { projectId: w.projectId } }), 0);
  const pending = await controller.requestPromotion({ ownerId: w.ownerId } as never, w.coordinatorSessionId, w.projectId, { reason: 'x'.repeat(2000) });
  assert.equal(pending.promotionId, null);
  assert.equal(await stack.db.projectPromotionRequest.count({ where: { projectId: w.projectId, consumedByPromotionId: null } }), 1);
  await doneCodeTask(stack, w, 'k7-pending-request');
  const landing = await onlyClaim(stack, w, 'LAND_TASK');
  await report(stack, w, landing, { state: 'LANDED', phase: 'VERIFY', sourceSha: TASK_BRANCH_TIP,
   targetShaBefore: LINE_BEFORE, testedSha: LANDED_ON_LINE, testedTreeSha: LANDED_TREE,
   landedSha: LANDED_ON_LINE, landedTreeSha: LANDED_TREE, aheadOfUpstream: 1 });
  const consumed = await stack.db.projectPromotionRequest.findUniqueOrThrow({ where: { id: pending.promotionRequestId } });
  assert.equal(consumed.consumedByPromotionId, (await promotionOf(stack.db, w.projectId)).id);
  assert.equal(await stack.promotions.considerCandidate(w.projectId), null);
});

test('K7: all criteria satisfied with only CRITERION_UNLANDED creates a candidate that merges by itself', { skip }, async (t) => {
  const stack = await connect(); t.after(() => stack.db.$disconnect());
  const w = await world(stack, 'k7-criteria', { line: 'PROJECT_BRANCH', requestPromotions: false });
  const prisma = stack.db as unknown as PrismaService;
  const acceptance = new ProjectAcceptanceService(prisma);
  const projects = new ProjectsService(prisma, acceptance);
  await projects.update(w.ownerId, w.projectId, { acceptanceCriteriaItems: [{ text: 'The change works', verificationMethod: 'Run its executable acceptance command.' }] } as never);
  const standing = await acceptance.standardSetConfirmation(w.ownerId, w.projectId);
  await acceptance.confirmStandardSet(w.ownerId, w.projectId, { criteriaDigest: standing.currentVersion.digest });
  const definition = await stack.db.projectAcceptanceCriterionDefinition.findFirstOrThrow({ where: { projectId: w.projectId } });
  await doneCodeTask(stack, w, 'k7-satisfied', criterionKeyOf(definition.id));
  const landing = await onlyClaim(stack, w, 'LAND_TASK');
  await report(stack, w, landing, { state: 'LANDED', phase: 'VERIFY', sourceSha: TASK_BRANCH_TIP,
   targetShaBefore: LINE_BEFORE, testedSha: LANDED_ON_LINE, testedTreeSha: LANDED_TREE,
   landedSha: LANDED_ON_LINE, landedTreeSha: LANDED_TREE, aheadOfUpstream: 1 });
  const reading = await readDerivedProjectDoneReading(stack.db, w.ownerId, w.projectId);
  assert.deepEqual(reading.derived.withheld, ['CRITERION_UNLANDED']);
  assert.ok(reading.derived.criteria.every((criterion) => criterion.satisfied));
  const check = await onlyClaim(stack, w, 'CHECK_PROMOTION');
  await report(stack, w, check, cleanCheck());
  assert.equal((await promotionOf(stack.db, w.projectId)).confirmedAutomatically, true);
  const automaticLanding = await onlyClaim(stack, w, 'LAND_PROMOTION');
  await report(stack, w, automaticLanding, { state: 'LANDED', phase: 'VERIFY', sourceSha: LANDED_ON_LINE,
   targetShaBefore: MAIN_CHECKED, upstreamSha: MAIN_CHECKED, testedSha: MERGE_COMMIT,
   testedTreeSha: CHECKED_TREE, landedSha: MERGE_COMMIT, landedTreeSha: CHECKED_TREE, aheadOfUpstream: 2 });
  assert.equal((await promotionOf(stack.db, w.projectId)).state, 'MERGED');
  assert.equal(await stack.db.projectPromotionRequest.count({ where: { projectId: w.projectId } }), 0);
});

test('requestPromotion refuses sealed-policy projects with 409 and leaves unsealed projects unchanged', { skip }, async (t) => {
  const stack = await connect(); t.after(() => stack.db.$disconnect());
  const controller = new RunnerProjectsController(
    {} as never, {} as never, {} as never, {} as never, {} as never,
    undefined, undefined, stack.promotions,
  );

  // 1. Sealed ProjectLandingPolicy: 409 INTEGRATION_REQUEST_PROMOTION_SEALED_POLICY, 0 rows written.
  const sealedWorld = await world(stack, 'sealed-policy-refusal', { line: 'PROJECT_BRANCH', requestPromotions: false });
  await stack.db.projectLandingPolicy.create({
    data: {
      projectId: sealedWorld.projectId,
      ownerId: sealedWorld.ownerId,
      authority: 'AUTOMATIC',
      policyText: 'Land through landing_submit_candidate.',
      hardGuardrails: [],
      policyRevision: 1,
      confirmedAt: new Date(),
      confirmedByUserId: sealedWorld.ownerId,
    },
  });
  await assert.rejects(
    controller.requestPromotion(
      { ownerId: sealedWorld.ownerId } as never,
      sealedWorld.coordinatorSessionId,
      sealedWorld.projectId,
      { reason: 'Ship via legacy promotion' },
    ),
    (error: unknown) => {
      assert.ok(error instanceof HttpException);
      assert.equal(error.getStatus(), 409);
      const body = error.getResponse() as { code?: string; message?: string };
      assert.equal(body.code, 'INTEGRATION_REQUEST_PROMOTION_SEALED_POLICY');
      assert.match(body.message ?? '', /landing_submit_candidate/);
      return true;
    },
  );
  assert.equal(
    await stack.db.projectPromotionRequest.count({ where: { projectId: sealedWorld.projectId } }),
    0,
  );

  // 2. Unsealed ProjectLandingPolicy (confirmedAt: null): behaves unchanged.
  const unsealedWorld = await world(stack, 'unsealed-policy-allowed', { line: 'PROJECT_BRANCH', requestPromotions: false });
  await stack.db.projectLandingPolicy.create({
    data: {
      projectId: unsealedWorld.projectId,
      ownerId: unsealedWorld.ownerId,
      authority: 'ASK_OWNER',
      policyText: '',
      hardGuardrails: [],
      confirmedAt: null,
    },
  });
  const unsealedRes = await controller.requestPromotion(
    { ownerId: unsealedWorld.ownerId } as never,
    unsealedWorld.coordinatorSessionId,
    unsealedWorld.projectId,
    { reason: 'Unsealed project still accepts requestPromotion' },
  );
  assert.ok(unsealedRes.promotionRequestId);
  assert.equal(unsealedRes.promotionId, null);
  assert.equal(
    await stack.db.projectPromotionRequest.count({ where: { projectId: unsealedWorld.projectId } }),
    1,
  );
});
