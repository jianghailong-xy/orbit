import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  CreatorType,
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { RunEventType, RunStatus, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { SessionsService } from '../sessions/sessions.service';
import { EvidenceReviewService } from '../tasks/evidence-review.service';
import {
  countPendingEvidenceJudgments,
  readEvidenceWaitingForCoordinator,
  readPendingEvidenceJudgments,
} from '../tasks/pending-evidence-judgments';
import { pausedProjectOf, projectPausedRefusal } from '../tasks/project-pause-dispatch';
import { TaskCompletionEvidenceService } from '../tasks/task-completion-evidence.service';
import { TasksService } from '../tasks/tasks.service';
import { dropAutomaticSwitchColumnAgain, putBackAutomaticSwitchColumn } from './automatic-switch-column-test-helper';
import { CompletionEvidenceProducer } from './completion-evidence.producer';
import { CompletionInputRouter } from './completion-input-router.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import {
  CoordinatorDeliveryService,
  DELIVERY_COORDINATOR_SESSION_UNAVAILABLE,
} from './coordinator-delivery.service';
import {
  COORDINATOR_PAUSE_SELECT,
  DELIVERY_COORDINATOR_ENDED,
  coordinatorEndedKey,
} from './coordinator-evidence-queue';
import { CoordinatorEvidenceQueueService } from './coordinator-evidence-queue.service';
import { CoordinatorJudgmentService } from './coordinator-judgment.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { CoordinatorWakeService } from './coordinator-wake.service';
import { CriterionReadyProducer } from './criterion-ready.producer';
import { CriterionUnlandedProducer } from './criterion-unlanded.producer';
import { DependentReadyProducer } from './dependent-ready.producer';
import { readOwnerDecisionSignals } from './owner-decision-signal';
import { readPendingAddressees } from './pending-addressees';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { criterionKeyOf } from './project-acceptance';
import { lineSyncDedupeKey } from './line-sync-hold';
import { derivedUuid } from './project-dispatch-identity';
import { conversationIsOver } from './project-open-item';
import { ProjectOpenItemService } from './project-open-item.service';
import { ProjectOrphanSweepService, coordinatorEndedPush } from './project-orphan-sweep.service';
import { ProjectsService } from './projects.service';
import { ProjectTasksSettledProducer } from './project-tasks-settled.producer';
import { TaskDispatchRefusalProducer } from './task-dispatch-refusal.producer';
import { TaskExceptionInputProducer } from './task-exception-input.producer';
import { WakeDispositionService } from './wake-disposition.service';
import '../test-support/dequeue-under-lease';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { seedToolCalls } from '../test-support/tool-call-events';

/**
 * WHEN AN AUTOMATIC PROJECT'S COORDINATOR HAS ENDED, THE PROJECT PAUSES AND ITS EVIDENCE WAITS.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/coordinator-ended-pause.pg.spec.ts
 *
 * WHAT CHANGED (docs/evidence-undecided-to-coordinator-design.md §3 D1, owner's decision of 2026-12-03)
 * ====================================================================================================
 * A coordinator conversation that was over — ended by a person, completed, filed — put every
 * unanswered revision of its project on the owner's evidence card at once. Now, in a project that has
 * been started, the orphan sweep pauses the project (`paused_reason` `COORDINATOR_ENDED`), tells the
 * owner with one push, once per coordinator conversation, and the revision waits for the coordinator:
 * on nobody's card, before the sweep has passed and while the pause stands. The pause lifts by itself
 * on the sweep's next pass once the project's coordinator is no longer over — the ended conversation
 * written to again, a replacement, an agent's `ensureCoordinator` — and the evidence queue hands the
 * coordinator what waited. The owner's Resume project without a coordinator makes the revision their
 * card and the same conversation never pauses the project again; a pause the owner made is never
 * lifted here; a project nobody started is left exactly as it was.
 *
 * Every case drives the doors production drives: the evidence ledger's submit, the session's Complete
 * or End and the runner's finalize for the end, `sessions.resume` for the owner writing to the ended
 * conversation, `ProjectsService.coordinator` and `ensureCoordinator` for a new one, the owner's Pause
 * and Resume, and the sweep's own pass (`ProjectOrphanSweepService.sweep`). Each "the owner is asked"
 * is paired with a "the owner is not asked" over the same read.
 *
 * Not destructive: every case owns freshly generated ids and asserts over its own rows.
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

/** The criterion every task here is measured against, quoted verbatim by every envelope. */
const STANDARD = 'the declared command exits zero and its output names the artifact';

/** The default `exceptionEscalationSeconds` (migration 0278), which every fixture starts on. */
const ESCALATION_SECONDS = 7200;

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

/** One call the sweep made on its push, which reaches no device. */
interface Told {
  method: string;
  args: Record<string, unknown>;
}

interface Stack {
  db: PrismaClient;
  prisma: PrismaService;
  sessions: SessionsService;
  /** The evidence ledger holding the router with every door, the way the module wires it. */
  evidence: TaskCompletionEvidenceService;
  /** What hands a coordinator the evidence that waited for it. */
  waiting: CoordinatorEvidenceQueueService;
  /** The runner's door: the coordinator's own turns, and the finalize that releases an ended one. */
  api: RunnerApiController;
  tasks: TasksService;
  projects: ProjectsService;
  openItems: ProjectOpenItemService;
  /** The orphan sweep, with a push and a control plane that only record. */
  sweep: ProjectOrphanSweepService;
  told: Told[];
  /** Every `publishForUser` the stack made: who, which event, about what. */
  published: Array<{ ownerId: string; type: string; id: string }>;
}

/** The production wiring, over one client. The notification transports are the only stand-ins. */
async function connect(): Promise<Stack> {
  await verifyDisposableDatabase();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const published: Stack['published'] = [];
  const realtime = new Proxy({}, {
    get: (_target, method) => (method === 'publishForUser'
      ? (ownerId: string, type: string, id: string) => { published.push({ ownerId, type, id }); }
      : () => undefined),
  }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const wakes = new CoordinatorWakeService(prisma);
  const convergence = new CoordinatorConvergenceService(prisma);
  const deliveries = new CoordinatorDeliveryService(prisma, wakes, sessions);
  const judgments = new CoordinatorJudgmentService(prisma, wakes, sessions);
  const producer = new CompletionEvidenceProducer(prisma, convergence, deliveries);
  const router = new CompletionInputRouter(
    wakes,
    new ProjectTasksSettledProducer(prisma, judgments, convergence, deliveries),
    new TaskExceptionInputProducer(prisma, convergence),
    new CriterionReadyProducer(prisma, convergence),
    new WakeDispositionService(prisma, judgments, deliveries),
    new CriterionUnlandedProducer(prisma, convergence),
    new TaskDispatchRefusalProducer(prisma, convergence, deliveries),
    new DependentReadyProducer(prisma, convergence, deliveries),
    undefined,
    producer,
  );
  const waiting = new CoordinatorEvidenceQueueService(prisma, producer);
  const openItems = new ProjectOpenItemService(prisma, sessions);
  const tasks = new TasksService(
    prisma, sessions, realtime, undefined, router, undefined, openItems, undefined, queue, waiting,
  );
  const quiet = new Proxy({}, { get: () => async () => undefined }) as never;
  const api = new RunnerApiController(
    prisma,
    queue,
    realtime,
    quiet,
    {} as never,
    { expand: async (_ownerId: string, content?: string) => content } as never,
    { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
    undefined,
    undefined,
    tasks,
    undefined,
    sessions,
    openItems,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    waiting,
  );
  const told: Told[] = [];
  const push = new Proxy({}, {
    get: (_target, method) => (args: Record<string, unknown>) => {
      told.push({ method: String(method), args });
      return Promise.resolve();
    },
  }) as unknown as PushService;
  return {
    db,
    prisma,
    sessions,
    evidence: new TaskCompletionEvidenceService(
      prisma, undefined, router, undefined, new EvidenceReviewService(prisma, sessions),
    ),
    waiting,
    api,
    tasks,
    projects: new ProjectsService(
      prisma, new ProjectAcceptanceService(prisma), sessions, realtime, openItems, convergence, waiting,
    ),
    openItems,
    sweep: new ProjectOrphanSweepService(prisma, sessions, push, realtime),
    told,
    published,
  };
}

interface Ids {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
}

interface JudgedTask {
  taskId: string;
  title: string;
  /** The run doing the work — the one that submits its evidence. */
  runSessionId: string;
  /** The tool call its evidence cites. */
  cited: string;
}

interface World extends Ids, JudgedTask {
  projectId: string;
  projectTitle: string;
  definitionId: string;
  coordinatorSessionId: string;
  /** A conversation of the same owner that took part in nothing: the agent that asks for a coordinator. */
  readerSessionId: string;
  criterionKey: string;
}

/** One conversation with its opening prompt as a turn, so nothing below is what seeds it. */
async function conversation(
  db: PrismaClient,
  ids: Ids,
  title: string,
  options: { taskId?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await db.session.create({
    data: {
      id,
      ownerId: ids.ownerId,
      creatorId: ids.ownerId,
      workspaceId: ids.workspaceId,
      assignedRunnerId: ids.runnerId,
      taskId: options.taskId,
      startsTaskWork: options.taskId !== undefined,
      title,
      prompt: title,
      provider: 'claude',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
    },
  });
  await db.conversationTurn.create({
    data: {
      sessionId: id,
      seq: 1,
      clientTurnId: SessionsService.initialTurnClientId(id),
      kind: 'message',
      content: title,
      status: 'ANSWERED',
    },
  });
  return id;
}

/** An EVIDENCE_JUDGMENT task filed under the project, the run working it, and a check to cite. */
async function judgedTask(
  db: PrismaClient,
  ids: Ids & { projectId: string; definitionId: string },
  label: string,
): Promise<JudgedTask> {
  const taskId = randomUUID();
  const title = `${label}: work that submits evidence`;
  await db.task.create({
    data: {
      id: taskId,
      ownerId: ids.ownerId,
      projectId: ids.projectId,
      title,
      creatorType: CreatorType.USER,
      creatorId: ids.ownerId,
      assigneeId: ids.workspaceId,
      status: TaskStatus.IN_PROGRESS,
      completionCriterion: 'EVIDENCE_JUDGMENT',
      acceptanceCriteria: STANDARD,
      criterionDefinitionId: ids.definitionId,
      criterionRevision: 1,
    },
  });
  const runSessionId = await conversation(db, ids, `${label}: the run`, { taskId });
  const cited = `toolu_${label.replace(/[^a-z0-9]/gi, '_')}_${taskId.slice(0, 8)}`;
  await seedToolCalls(db, {
    sessionId: runSessionId,
    name: 'Bash',
    toolUseId: cited,
    input: { command: 'npm test', description: 'the command this evidence is about' },
    isError: false,
  });
  return { taskId, title, runSessionId, cited };
}

/**
 * One owner with an online runner and a workspace, one Automatic project stating one criterion —
 * STARTED unless the case says otherwise — the conversation it is coordinated from, between turns,
 * an unrelated reader, and one task to judge.
 */
async function world(stack: Stack, label: string, options: { started?: boolean } = {}): Promise<World> {
  const db = stack.db;
  const ids: Ids = { ownerId: randomUUID(), runnerId: randomUUID(), workspaceId: randomUUID() };
  await db.user.create({
    data: {
      id: ids.ownerId,
      email: `${label}-${ids.ownerId}@coordinator-ended.invalid`,
      name: label,
      passwordHash: 'x',
    },
  });
  await db.runner.create({
    data: {
      id: ids.runnerId,
      ownerId: ids.ownerId,
      name: `${label}-runner`,
      tokenHash: `hash-${ids.runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: [],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  await db.workspace.create({
    data: { id: ids.workspaceId, ownerId: ids.ownerId, runnerId: ids.runnerId, name: `${label}-ws`, enabled: true },
  });
  const readerSessionId = await conversation(db, ids, `${label}: another conversation`);

  const coordinatorSessionId = randomUUID();
  await db.session.create({
    data: {
      id: coordinatorSessionId,
      ownerId: ids.ownerId,
      creatorId: ids.ownerId,
      workspaceId: ids.workspaceId,
      assignedRunnerId: ids.runnerId,
      title: `coordinator: ${label}`,
      prompt: `coordinator: ${label}`,
      provider: 'claude',
      turnState: turnStateOfWord(RunStatus.AWAITING_INPUT),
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

  const projectId = randomUUID();
  const projectTitle = `${label}: the coordinator decides its evidence`;
  await db.project.create({
    data: {
      id: projectId,
      ownerId: ids.ownerId,
      title: projectTitle,
      coordinatorWorkspaceId: ids.workspaceId,
      coordinatorSessionId,
      startedAt: options.started === false ? null : new Date(Date.now() - 3_600_000),
    },
  });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  const definitionId = randomUUID();
  await db.projectAcceptanceCriterionDefinition.create({
    data: {
      id: definitionId,
      projectId,
      ordinal: 1,
      text: STANDARD,
      verificationMethod: 'EVIDENCE_JUDGMENT: read the command and its output',
      contentHash: '0'.repeat(64),
    },
  });
  const judged = await judgedTask(db, { ...ids, projectId, definitionId }, label);
  return {
    ...ids,
    ...judged,
    projectId,
    projectTitle,
    definitionId,
    coordinatorSessionId,
    readerSessionId,
    criterionKey: criterionKeyOf(definitionId),
  };
}

/** Submit one revision of the four-field envelope, quoting the live criterion, from the task's run. */
function submit(stack: Stack, w: World, task: JudgedTask = w, key = `evidence-${task.taskId}-1`) {
  return stack.evidence.submit(
    w.ownerId,
    task.taskId,
    { type: CreatorType.AGENT, id: w.workspaceId },
    {
      sourceSessionId: task.runSessionId,
      idempotencyKey: key,
      evidence: {
        claim: 'the declared command ran and its output names dist/server.js',
        criterion: { key: w.criterionKey, text: STANDARD },
        checks: [{ kind: 'TOOL_CALL', ref: task.cited, command: 'npm test', succeeded: true }],
        gaps: ['did not run the suite on a second machine'],
      },
    },
  );
}

/** Whether a conversation is over, as the product reads it. */
async function isOver(db: PrismaClient, sessionId: string): Promise<boolean> {
  return conversationIsOver(await db.session.findUniqueOrThrow({
    where: { id: sessionId },
    select: COORDINATOR_PAUSE_SELECT,
  }));
}

/**
 * The owner ends the coordinator's conversation — Complete, which also files it in Completed, or End,
 * which leaves it in Open — as each button does it, and the runner's finalize once the process it was
 * holding is gone. What either leaves is a conversation that is over.
 */
async function endCoordinator(stack: Stack, w: World, how: 'COMPLETE' | 'END' = 'COMPLETE'): Promise<void> {
  const sessionId = w.coordinatorSessionId;
  if (how === 'COMPLETE') await stack.sessions.complete(w.ownerId, sessionId);
  else await stack.sessions.end(w.ownerId, sessionId);
  const ending = await stack.db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { finishedAt: true } });
  if (ending.finishedAt === null) {
    await stack.api.finalize({ id: w.runnerId }, sessionId, { status: RunStatus.CANCELLED } as never);
  }
  assert.equal(await isOver(stack.db, sessionId), true, 'the fixture did not end the coordinator conversation');
}

/** The owner writes to the ended conversation, which revives it with that message as its turn. */
async function revive(stack: Stack, w: World): Promise<string> {
  const written = await stack.sessions.resume(w.ownerId, w.coordinatorSessionId, {
    clientTurnId: randomUUID(),
    content: 'carry on with the project',
  });
  assert.equal(await isOver(stack.db, w.coordinatorSessionId), false, 'writing to the conversation did not bring it back');
  return written.turnId;
}

function dequeue(stack: Stack, sessionId: string, runnerId: string) {
  return (stack.api as unknown as {
    dequeueTurn: (
      sessionId: string,
      runnerId: string,
      leaseGeneration: string | null,
    ) => Promise<{ turnId: string; kind: string; content?: string } | null>;
  }).dequeueTurn(sessionId, runnerId, null);
}

/**
 * The runner claims the revived conversation, runs `turnId` and reports it done: the committed turn
 * end, which is where what waited for a coordinator is handed to it. The claim is written by hand as
 * a current replica writes it (migration 0414's acquisition guard).
 */
async function runToTheEnd(stack: Stack, w: World, turnId: string): Promise<void> {
  await stack.db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`;
    await tx.session.updateMany({
      where: { id: w.coordinatorSessionId, turnState: 'QUEUED' },
      data: { turnState: 'IN_FLIGHT', inboxLeaseOwner: null },
    });
  });
  const delivered = await dequeue(stack, w.coordinatorSessionId, w.runnerId);
  assert.equal(delivered?.turnId, turnId, 'the turn the runner was handed is not the one the owner wrote');
  const last = await stack.db.runEvent.aggregate({ where: { sessionId: w.coordinatorSessionId }, _max: { seq: true } });
  await stack.api.events({ id: w.runnerId }, w.coordinatorSessionId, {
    events: [{
      seq: (last._max.seq ?? 0) + 1,
      type: RunEventType.ASSISTANT,
      ts: new Date().toISOString(),
      turnId,
      payload: { text: 'back on the project' },
    }],
  });
  await stack.api.turnComplete({ id: w.runnerId }, w.coordinatorSessionId, {
    turnId,
    status: RunStatus.SUCCEEDED,
  });
}

/** The wake ledger's rows for one task's evidence revisions, oldest first. */
function evidenceWakes(db: PrismaClient, taskId: string) {
  return db.projectCoordinatorWake.findMany({
    where: { event: 'COMPLETION_EVIDENCE_REVISED', subjectType: 'TASK', subjectId: taskId },
    select: { id: true, status: true, refusalCode: true, sessionId: true, delivery: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

/** The turns on a conversation that ask it to decide this task's evidence, oldest first. */
async function evidenceMessages(db: PrismaClient, sessionId: string, taskId: string) {
  const turns = await db.conversationTurn.findMany({
    where: { sessionId },
    select: { clientTurnId: true, content: true, status: true, deliveredAt: true },
    orderBy: { seq: 'asc' },
  });
  // Not the opening: a successor's lists every task by id in its state digest, beside standing
  // instructions that name task_evidence_decide, and is no message about this revision.
  return turns.filter((turn) => !turn.clientTurnId.startsWith('initial-')
    && (turn.content ?? '').includes('task_evidence_decide')
    && (turn.content ?? '').includes(uuidToBase62(taskId)));
}

/** The tasks the owner's evidence card is drawn for in the coordinator's conversation. */
async function ownerAsked(stack: Stack, w: World, readAt?: Date): Promise<string[]> {
  const read = await readPendingEvidenceJudgments(
    stack.prisma, w.ownerId, { id: w.coordinatorSessionId, taskId: null }, readAt,
  );
  return read.pending.map((row) => row.taskId).sort();
}

/** The "Needs you" evidence count keyed on this project's coordinator conversation. */
async function ownerCount(stack: Stack, w: World, readAt?: Date): Promise<number> {
  const counts = await countPendingEvidenceJudgments(
    stack.prisma,
    w.ownerId,
    [{ projectId: w.projectId, session: { id: w.coordinatorSessionId, taskId: null } }],
    readAt,
  );
  return counts.get(w.projectId) ?? 0;
}

/**
 * What the session list's badge counts on the coordinator's row, through the production read. Counted
 * only for a conversation still in Open, so the cases that read it end theirs with End, not Complete.
 */
async function badge(stack: Stack, w: World): Promise<number> {
  const signals = await readOwnerDecisionSignals(stack.prisma, w.ownerId);
  return signals
    .filter((signal) => signal.sessionId === w.coordinatorSessionId && signal.kind === 'PROJECT_DECISION')
    .reduce((sum, signal) => sum + signal.count, 0);
}

/** Where the place read puts each revision that WAITS: the task, and the conversation it waits for. */
async function waitingFor(stack: Stack, w: World): Promise<Array<[string, string]>> {
  const waiting = await readEvidenceWaitingForCoordinator(stack.prisma, w.ownerId, w.projectId);
  return waiting.map((row): [string, string] => [row.taskId, row.place.coordinatorSessionId]);
}

/** The project's pause, as its row carries it. */
function pause(db: PrismaClient, projectId: string) {
  return db.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { pausedAt: true, pausedReason: true, coordinatorSessionId: true },
  });
}

/** The sweep's ledger rows about an ended coordinator, for one project. */
function ledger(db: PrismaClient, projectId: string) {
  return db.projectOrphanNotice.findMany({
    where: { projectId, orphanKey: { startsWith: 'COORDINATOR_ENDED:' } },
    select: { orphanKey: true, kind: true, recipient: true, taskId: true, ownerId: true, sessionId: true },
    orderBy: { createdAt: 'asc' },
  });
}

/** One whole pass of the sweep, as its timer runs it, and what it reported about this project. */
async function pass(stack: Stack, w: World, readAt: Date = new Date()) {
  return (await stack.sweep.sweep(readAt)).filter((report) => report.projectId === w.projectId);
}

/** The pushes the sweep asked for about this project. */
function pushes(stack: Stack, w: World): Told[] {
  return stack.told.filter((one) => one.args.projectId === w.projectId);
}

/** How many times the project's row was announced as changed. */
function announced(stack: Stack, w: World): number {
  return stack.published
    .filter((one) => one.type === RunEventType.PROJECT_CHANGED && one.id === w.projectId && one.ownerId === w.ownerId)
    .length;
}

/** The one report, ledger row and push a pause over this coordinator conversation leaves. */
async function assertPausedOnce(stack: Stack, w: World, sessionId = w.coordinatorSessionId, taskId = w.taskId) {
  const orphanKey = coordinatorEndedKey(sessionId);
  assert.equal(orphanKey, `COORDINATOR_ENDED:${sessionId}`);
  const paused = await pause(stack.db, w.projectId);
  assert.ok(paused.pausedAt instanceof Date, 'the project was not paused');
  assert.equal(paused.pausedReason, 'COORDINATOR_ENDED');
  assert.deepEqual(await ledger(stack.db, w.projectId), [{
    orphanKey, kind: 'EVIDENCE', recipient: 'OWNER', taskId, ownerId: w.ownerId, sessionId,
  }]);
  const recorded = pushes(stack, w);
  assert.equal(recorded.length, 1);
  assert.equal(typeof recorded[0].args.render, 'function');
  const { render: _render, ...argsWithoutRender } = recorded[0].args;
  assert.deepEqual([{ method: recorded[0].method, args: argsWithoutRender }], [{
    method: 'notifyProjectOrphan',
    args: {
      ownerId: w.ownerId,
      projectId: w.projectId,
      noticeId: derivedUuid(`project-orphan:v1:${w.projectId}:${orphanKey}`),
      title: `${w.projectTitle}: paused`,
      body: 'Its coordinator has ended and evidence is waiting for it.',
      taskId,
      sessionId,
    },
  }]);
}

// -------------------------------------------------------------------------------------------------

test('an ended coordinator pauses a started Automatic project once, with one push to its owner',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'pause-once');
      await endCoordinator(stack, w);
      // The pause is about evidence that waits: an ended coordinator alone pauses nothing.
      assert.deepEqual(await pass(stack, w), []);
      assert.equal((await pause(stack.db, w.projectId)).pausedAt, null);
      assert.deepEqual(pushes(stack, w), []);
      await submit(stack, w);

      // The delivery is refused as ended, before the convergence ledger, and writes nothing to the
      // conversation: a platform turn does not revive one.
      const [refused, ...more] = await evidenceWakes(stack.db, w.taskId);
      assert.deepEqual(more, [], 'the revision reached the ledger other than once');
      assert.deepEqual([refused!.status, refused!.refusalCode, refused!.sessionId], ['REFUSED', DELIVERY_COORDINATOR_ENDED, null]);
      assert.equal(await stack.db.projectConvergenceDecision.count({ where: { projectId: w.projectId } }), 0);
      assert.deepEqual(await evidenceMessages(stack.db, w.coordinatorSessionId, w.taskId), []);
      assert.equal(await isOver(stack.db, w.coordinatorSessionId), true, 'the coordinator was revived to be told');
      assert.deepEqual(await pause(stack.db, w.projectId).then((row) => [row.pausedAt, row.pausedReason]), [null, null]);

      // The sweep's pass: the pause, its ledger row and the push, and that is the whole report.
      const announcedBefore = announced(stack, w);
      const reports = await pass(stack, w);
      assert.deepEqual(reports, [{
        projectId: w.projectId,
        orphanKey: `COORDINATOR_ENDED:${w.coordinatorSessionId}`,
        recipient: 'OWNER',
        sessionId: null,
        taskIds: [w.taskId],
      }]);
      await assertPausedOnce(stack, w);
      assert.deepEqual(coordinatorEndedPush(w.projectTitle), {
        title: `${w.projectTitle}: paused`,
        body: 'Its coordinator has ended and evidence is waiting for it.',
      });
      assert.equal(announced(stack, w), announcedBefore + 1, 'clients were not told the project changed');
      const pausedAt = (await pause(stack.db, w.projectId)).pausedAt!;

      // It is a pause like any other to everything a pause holds, and it says why: an agent refused a
      // start is told the coordinator ended, not that the owner paused.
      const paused = await pausedProjectOf(stack.prisma, w.ownerId, w.projectId);
      assert.equal(paused?.reason, 'COORDINATOR_ENDED');
      const refusal = projectPausedRefusal(w.taskId, paused!);
      assert.equal(refusal.code, 'PROJECT_PAUSED');
      assert.match(refusal.message, /Orbit paused it/);
      assert.match(refusal.message, /its coordinator conversation has ended/);
      assert.doesNotMatch(refusal.message, /Its owner paused it/);

      // Once: later passes, a pass by a replica that read the project before the pause, and another
      // task's revision submitted meanwhile all write nothing and push nothing.
      assert.deepEqual(await pass(stack, w), []);
      assert.deepEqual(await stack.sweep.sweepProject(w.ownerId, w.projectId), []);
      const second = await judgedTask(stack.db, w, 'pause-once-second');
      await submit(stack, w, second);
      assert.deepEqual(await waitingFor(stack, w), [
        [w.taskId, w.coordinatorSessionId],
        [second.taskId, w.coordinatorSessionId],
      ]);
      assert.deepEqual(await pass(stack, w, new Date(Date.now() + 3 * ESCALATION_SECONDS * 1_000)), []);
      assert.deepEqual(await stack.sweep.sweepProject(w.ownerId, w.projectId), []);
      await assertPausedOnce(stack, w);
      assert.equal((await pause(stack.db, w.projectId)).pausedAt!.getTime(), pausedAt.getTime(), 'the pause was rewritten');
      assert.equal(announced(stack, w), announcedBefore + 1);
      assert.deepEqual(await evidenceMessages(stack.db, w.coordinatorSessionId, w.taskId), []);
      assert.equal(await isOver(stack.db, w.coordinatorSessionId), true);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('the revision reads as waiting for the coordinator before the sweep has passed and while the pause stands',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      // Submitted after the coordinator ended — with End, so the conversation is still in Open, where
      // the session list counts its badge.
      const after = await world(stack, 'waits-after');
      await endCoordinator(stack, after, 'END');
      const badgeBefore = await badge(stack, after);
      await submit(stack, after);

      // Handed to the coordinator while it was live, and the conversation ended before deciding it.
      const before = await world(stack, 'waits-before');
      await submit(stack, before);
      const [handed] = await evidenceWakes(stack.db, before.taskId);
      assert.deepEqual([handed!.status, handed!.sessionId], ['DELIVERED', before.coordinatorSessionId]);
      assert.deepEqual(await ownerAsked(stack, before), [], 'the live coordinator did not hold what it was handed');
      await endCoordinator(stack, before);

      const far = new Date(Date.now() + 10 * ESCALATION_SECONDS * 1_000);
      const notTheOwners = async (w: World, when: string) => {
        assert.deepEqual(await ownerAsked(stack, w), [], `the owner was asked ${when}`);
        assert.equal(await ownerCount(stack, w), 0, `Needs you counted it ${when}`);
        assert.deepEqual(await ownerAsked(stack, w, far), [], `a clock handed it to the owner ${when}`);
        assert.equal(await ownerCount(stack, w, far), 0);
        assert.deepEqual(await waitingFor(stack, w), [[w.taskId, w.coordinatorSessionId]],
          `the revision did not read as waiting for the coordinator ${when}`);
        // Who has it, as the pending read answers: the coordinator, which was not told.
        const read = await readPendingAddressees(stack.prisma, w.ownerId, w.projectId);
        const item = read!.items.find((one) => one.taskId === w.taskId && one.kind === 'EVIDENCE');
        assert.deepEqual(item?.addressee, { kind: 'COORDINATOR', sessionId: w.coordinatorSessionId });
        assert.equal(item?.notifiedAt, null);
      };

      // Before the sweep has passed: the minutes until it does are not the owner's card either.
      for (const w of [after, before]) {
        assert.deepEqual(await ledger(stack.db, w.projectId), []);
        assert.equal((await pause(stack.db, w.projectId)).pausedAt, null);
        await notTheOwners(w, 'before the sweep passed');
      }
      assert.equal(await badge(stack, after), badgeBefore, 'Needs you counted a revision that waits for the coordinator');

      // While the pause stands: one pass of the sweep pauses both projects.
      const reports = await stack.sweep.sweep();
      for (const w of [after, before]) {
        assert.deepEqual(reports.filter((report) => report.projectId === w.projectId).map((report) => report.taskIds), [[w.taskId]]);
        await assertPausedOnce(stack, w);
        await notTheOwners(w, 'while the project was paused');
        // Nothing is written to a conversation that is over, and a turn end hands it nothing.
        await stack.waiting.deliverOwedTo(w.coordinatorSessionId);
        await stack.waiting.deliverOwed(w.projectId);
        assert.equal(await isOver(stack.db, w.coordinatorSessionId), true);
      }
      assert.equal(await badge(stack, after), badgeBefore);
      assert.deepEqual(await evidenceMessages(stack.db, after.coordinatorSessionId, after.taskId), []);
      const [, ...again] = await evidenceWakes(stack.db, before.taskId);
      assert.deepEqual(again, [], 'the delivery was attempted again on a conversation that is over');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('the pause lifts when the owner writes to the ended conversation, and the coordinator is handed what waited',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'lift-revived');
      await endCoordinator(stack, w);
      await submit(stack, w);
      assert.equal((await pass(stack, w)).length, 1);
      await assertPausedOnce(stack, w);

      // The owner writes to it: the same conversation, no longer over. Until the sweep passes the
      // project is still paused, and the revision is still not the owner's.
      const turnId = await revive(stack, w);
      assert.equal((await pause(stack.db, w.projectId)).pausedReason, 'COORDINATOR_ENDED');
      assert.deepEqual(await ownerAsked(stack, w), []);

      // The sweep's next pass lifts it, by itself, and reports nothing else.
      const announcedPaused = announced(stack, w);
      assert.deepEqual(await pass(stack, w), []);
      assert.deepEqual(await pause(stack.db, w.projectId).then((row) => [row.pausedAt, row.pausedReason]), [null, null]);
      assert.equal(announced(stack, w), announcedPaused + 1, 'clients were not told the pause lifted');
      assert.equal(await pausedProjectOf(stack.prisma, w.ownerId, w.projectId), null);
      assert.deepEqual(await ownerAsked(stack, w), []);
      assert.deepEqual(await waitingFor(stack, w), [[w.taskId, w.coordinatorSessionId]]);

      // Then the queue delivers, as it does for a coordinator back from a pause: at the end of the
      // turn the owner's message started.
      await runToTheEnd(stack, w, turnId);
      const wakes = await evidenceWakes(stack.db, w.taskId);
      assert.deepEqual(wakes.map((wake) => [wake.status, wake.refusalCode, wake.sessionId]), [
        ['REFUSED', DELIVERY_COORDINATOR_ENDED, null],
        ['DELIVERED', null, w.coordinatorSessionId],
      ]);
      const messages = await evidenceMessages(stack.db, w.coordinatorSessionId, w.taskId);
      assert.equal(messages.length, 1, 'the coordinator was told other than once');
      assert.match(messages[0]!.content!, /It waited for you; nobody has decided it yet\./);
      assert.match(messages[0]!.content!, /evidenceRevision: "1"/);
      assert.deepEqual(await ownerAsked(stack, w), []);
      assert.equal(await ownerCount(stack, w), 0);
      assert.deepEqual(await waitingFor(stack, w), [], 'delivered, it is held by the coordinator and waits no more');

      // Nothing pauses it again, and the owner was told once.
      assert.deepEqual(await pass(stack, w), []);
      assert.equal((await pause(stack.db, w.projectId)).pausedAt, null);
      assert.equal(pushes(stack, w).length, 1);
      assert.equal((await ledger(stack.db, w.projectId)).length, 1);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('the pause lifts when the coordinator is replaced, and the new conversation is handed what waited',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'lift-replaced');
      // Handed to the coordinator while it was live, as well as one submitted after it ended.
      const handedBefore = await judgedTask(stack.db, w, 'lift-replaced-handed');
      await submit(stack, w, handedBefore);
      await endCoordinator(stack, w);
      await submit(stack, w);
      assert.equal((await pass(stack, w)).length, 1);
      // The revision that has waited longest names the pause.
      await assertPausedOnce(stack, w, w.coordinatorSessionId, handedBefore.taskId);

      const replaced = await stack.projects.coordinator(w.ownerId, w.projectId, undefined, 'replace');
      assert.equal(replaced.created, true);
      const next = replaced.sessionId;
      assert.notEqual(next, w.coordinatorSessionId);
      assert.equal(await isOver(stack.db, next), false);

      // The swap hands the new conversation what waited for the old one; the project's own pause
      // does not hold a delivery.
      for (const task of [w, handedBefore]) {
        const told = await evidenceMessages(stack.db, next, task.taskId);
        assert.equal(told.length, 1, `the new coordinator was told about ${task.title} other than once`);
        assert.match(told[0]!.content!, /It waited for you; nobody has decided it yet\./);
        const delivered = (await evidenceWakes(stack.db, task.taskId)).filter((wake) => wake.status === 'DELIVERED');
        assert.deepEqual(delivered.map((wake) => wake.sessionId), [next]);
      }
      const now: World = { ...w, coordinatorSessionId: next };
      assert.deepEqual(await ownerAsked(stack, now), []);
      assert.deepEqual(await ownerAsked(stack, w), []);

      // And the sweep's next pass lifts the pause.
      assert.equal((await pause(stack.db, w.projectId)).pausedReason, 'COORDINATOR_ENDED');
      const announcedPaused = announced(stack, w);
      assert.deepEqual(await pass(stack, w), []);
      assert.deepEqual(await pause(stack.db, w.projectId).then((row) => [row.pausedAt, row.pausedReason]), [null, null]);
      assert.equal(announced(stack, w), announcedPaused + 1, 'clients were not told the pause lifted');
      assert.deepEqual(await pass(stack, w), []);
      assert.equal(pushes(stack, w).length, 1);
      assert.equal((await ledger(stack.db, w.projectId)).length, 1);

      // Once per coordinator conversation, and so again for the next one: the new conversation ends
      // before it has read what it was handed, and the project pauses over it, with a push of its own.
      await endCoordinator(stack, now);
      assert.deepEqual(await ownerAsked(stack, now), []);
      assert.deepEqual(await waitingFor(stack, w), [[handedBefore.taskId, next], [w.taskId, next]]);
      assert.deepEqual((await pass(stack, w)).map((report) => [report.orphanKey, report.taskIds]), [
        [coordinatorEndedKey(next), [handedBefore.taskId]],
      ]);
      assert.equal((await pause(stack.db, w.projectId)).pausedReason, 'COORDINATOR_ENDED');
      assert.deepEqual((await ledger(stack.db, w.projectId)).map((row) => [row.orphanKey, row.sessionId, row.taskId]), [
        [coordinatorEndedKey(w.coordinatorSessionId), w.coordinatorSessionId, handedBefore.taskId],
        [coordinatorEndedKey(next), next, handedBefore.taskId],
      ]);
      assert.deepEqual(pushes(stack, w).map((one) => [one.method, one.args.sessionId, one.args.title]), [
        ['notifyProjectOrphan', w.coordinatorSessionId, `${w.projectTitle}: paused`],
        ['notifyProjectOrphan', next, `${w.projectTitle}: paused`],
      ]);
      assert.deepEqual(await pass(stack, w), []);
      assert.equal(pushes(stack, w).length, 2);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('the pause lifts when an agent\'s ensureCoordinator opens a new conversation, and not while it hands the ended one back',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'lift-ensured');
      await endCoordinator(stack, w);
      await submit(stack, w);
      assert.equal((await pass(stack, w)).length, 1);
      await assertPausedOnce(stack, w);

      // An ended conversation its runner can still revive is handed back as it is: nothing is
      // written, it is still over, and the pause stands.
      const same = await stack.projects.ensureCoordinator(w.ownerId, w.projectId, w.readerSessionId);
      assert.deepEqual([same.sessionId, same.created], [w.coordinatorSessionId, false]);
      assert.deepEqual(await pass(stack, w), []);
      assert.equal((await pause(stack.db, w.projectId)).pausedReason, 'COORDINATOR_ENDED');
      assert.deepEqual(await ownerAsked(stack, w), []);

      // In Trash it cannot be handed anything, and the agent's door opens the next one.
      await stack.db.session.update({ where: { id: w.coordinatorSessionId }, data: { deletedAt: new Date() } });
      const ensured = await stack.projects.ensureCoordinator(w.ownerId, w.projectId, w.readerSessionId);
      assert.equal(ensured.created, true);
      assert.equal(ensured.replacedSessionId, w.coordinatorSessionId);
      const next = ensured.sessionId;
      assert.equal(await isOver(stack.db, next), false);

      // The new conversation is handed what waited, and the sweep's next pass lifts the pause.
      const told = await evidenceMessages(stack.db, next, w.taskId);
      assert.equal(told.length, 1, 'the new coordinator was told other than once');
      const wakes = await evidenceWakes(stack.db, w.taskId);
      assert.deepEqual(wakes.map((wake) => [wake.status, wake.refusalCode, wake.sessionId]), [
        ['REFUSED', DELIVERY_COORDINATOR_ENDED, null],
        ['DELIVERED', null, next],
      ]);
      assert.deepEqual(await pass(stack, w), []);
      assert.deepEqual(await pause(stack.db, w.projectId).then((row) => [row.pausedAt, row.pausedReason]), [null, null]);
      assert.deepEqual(await ownerAsked(stack, { ...w, coordinatorSessionId: next }), []);
      assert.deepEqual(await ownerAsked(stack, w), []);
      assert.equal(pushes(stack, w).length, 1);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('the owner\'s Resume without a coordinator makes the revision their card, and the same conversation never pauses the project again',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'owner-resumes');
      await endCoordinator(stack, w, 'END');
      const badgeBefore = await badge(stack, w);
      await submit(stack, w);
      assert.equal((await pass(stack, w)).length, 1);
      await assertPausedOnce(stack, w);
      assert.deepEqual(await ownerAsked(stack, w), [], 'asked while the pause stood');
      assert.equal(await badge(stack, w), badgeBefore, 'Needs you counted it while the pause stood');

      const resumed = await stack.projects.resume(w.ownerId, w.projectId);
      assert.deepEqual([resumed.pausedAt, resumed.pausedReason], [null, null]);

      // The owner chose to go on without a coordinator: the revision is their ordinary evidence card.
      assert.deepEqual(await ownerAsked(stack, w), [w.taskId]);
      assert.equal(await ownerCount(stack, w), 1);
      assert.equal(await badge(stack, w), badgeBefore + 1, 'Needs you did not count the revision that became the owner\'s');
      assert.deepEqual(await waitingFor(stack, w), []);

      // No re-pause for the same conversation, on this pass or a later one, and no second push.
      assert.deepEqual(await pass(stack, w), []);
      assert.deepEqual(await pass(stack, w, new Date(Date.now() + 3 * ESCALATION_SECONDS * 1_000)), []);
      assert.equal((await pause(stack.db, w.projectId)).pausedAt, null);
      // A revision submitted after the Resume is the owner's card as well, and pauses nothing.
      const later = await judgedTask(stack.db, w, 'owner-resumes-later');
      await submit(stack, w, later);
      assert.deepEqual(await ownerAsked(stack, w), [w.taskId, later.taskId].sort());
      assert.deepEqual(await pass(stack, w), []);
      assert.deepEqual(await stack.sweep.sweepProject(w.ownerId, w.projectId), []);
      assert.equal((await pause(stack.db, w.projectId)).pausedAt, null);
      assert.equal(pushes(stack, w).length, 1, 'the owner was told again about the same conversation');
      assert.equal((await ledger(stack.db, w.projectId)).length, 1);
      assert.equal(await isOver(stack.db, w.coordinatorSessionId), true);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('a pause the owner made is never lifted by the coordinator coming back',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      // The owner's own pause, with a coordinator that is live throughout.
      const own = await world(stack, 'owner-pause-live');
      const paused = await stack.projects.pause(own.ownerId, own.projectId);
      assert.equal(paused.pausedReason, 'OWNER');
      assert.deepEqual(await pass(stack, own), []);
      assert.equal((await stack.sweep.liftEndedCoordinatorPauses()).includes(own.projectId), false);
      assert.equal((await pause(stack.db, own.projectId)).pausedReason, 'OWNER');

      // The sweep's pause, which the owner then makes their own (Pause project): same instant, their
      // reason — and the coordinator coming back does not lift it.
      const taken = await world(stack, 'owner-takes-pause');
      await endCoordinator(stack, taken);
      await submit(stack, taken);
      assert.equal((await pass(stack, taken)).length, 1);
      await assertPausedOnce(stack, taken);
      const pausedAt = (await pause(stack.db, taken.projectId)).pausedAt!;
      const claimed = await stack.projects.pause(taken.ownerId, taken.projectId);
      assert.deepEqual([claimed.pausedAt, claimed.pausedReason], [pausedAt.toISOString(), 'OWNER']);
      // No longer paused over the coordinator, the revision is the owner's card.
      assert.deepEqual(await ownerAsked(stack, taken), [taken.taskId]);
      await revive(stack, taken);
      assert.deepEqual(await pass(stack, taken), []);
      assert.deepEqual(await pass(stack, taken, new Date(Date.now() + 3 * ESCALATION_SECONDS * 1_000)), []);
      assert.equal((await stack.sweep.liftEndedCoordinatorPauses()).includes(taken.projectId), false);
      assert.deepEqual(await pause(stack.db, taken.projectId).then((row) => [row.pausedAt?.getTime(), row.pausedReason]),
        [pausedAt.getTime(), 'OWNER']);

      // The owner's pause standing when the coordinator ends: the sweep skips the project, so it
      // writes no pause of its own over it and tells nobody. The revision waits all the same.
      const first = await world(stack, 'owner-pause-first');
      await stack.projects.pause(first.ownerId, first.projectId);
      await endCoordinator(stack, first);
      await submit(stack, first);
      assert.deepEqual(await pass(stack, first), []);
      assert.equal((await pause(stack.db, first.projectId)).pausedReason, 'OWNER');
      assert.deepEqual(await ledger(stack.db, first.projectId), []);
      assert.deepEqual(pushes(stack, first), []);
      assert.deepEqual(await ownerAsked(stack, first), []);
      assert.deepEqual(await waitingFor(stack, first), [[first.taskId, first.coordinatorSessionId]]);
      // Resumed with its coordinator still over, the project is unpaused and Automatic: the next
      // pass pauses it over that conversation, for the first and only time.
      await stack.projects.resume(first.ownerId, first.projectId);
      assert.equal((await pass(stack, first)).length, 1);
      await assertPausedOnce(stack, first);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('a project nobody started is left as it was: the owner\'s card, no pause, no ledger row, no push',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'unstarted', { started: false });
      const announcedBefore = announced(stack, w);
      await endCoordinator(stack, w);
      await submit(stack, w);

      // Refused by the conversation itself, as before, and the owner's card at once.
      const [refused, ...more] = await evidenceWakes(stack.db, w.taskId);
      assert.deepEqual(more, []);
      assert.deepEqual([refused!.status, refused!.refusalCode], ['REFUSED', DELIVERY_COORDINATOR_SESSION_UNAVAILABLE]);
      assert.deepEqual(await ownerAsked(stack, w), [w.taskId]);
      assert.equal(await ownerCount(stack, w), 1);
      assert.deepEqual(await waitingFor(stack, w), []);

      for (const readAt of [new Date(), new Date(Date.now() + 3 * ESCALATION_SECONDS * 1_000)]) {
        assert.deepEqual(await pass(stack, w, readAt), []);
        assert.deepEqual(await stack.sweep.sweepProject(w.ownerId, w.projectId, readAt), []);
      }
      assert.deepEqual(await pause(stack.db, w.projectId).then((row) => [row.pausedAt, row.pausedReason]), [null, null]);
      assert.deepEqual(await ledger(stack.db, w.projectId), []);
      assert.deepEqual(pushes(stack, w), []);
      assert.equal(announced(stack, w), announcedBefore);
      assert.deepEqual(await ownerAsked(stack, w), [w.taskId]);

      // A revision the coordinator was handed before it ended is the owner's card there too.
      const handed = await world(stack, 'unstarted-handed', { started: false });
      await submit(stack, handed);
      assert.deepEqual(await ownerAsked(stack, handed), []);
      await endCoordinator(stack, handed);
      assert.deepEqual(await ownerAsked(stack, handed), [handed.taskId]);
      assert.deepEqual(await pass(stack, handed), []);
      assert.equal((await pause(stack.db, handed.projectId)).pausedAt, null);
      assert.deepEqual(pushes(stack, handed), []);
    } finally {
      await stack.db.$disconnect();
    }
  });

test('evidence the coordinator would not have been handed stays the owner\'s card and pauses nothing',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      // A delivery the conversation itself turned away — what a project nobody had started records,
      // and what a replica from before this change records for any ended coordinator — is the
      // owner's card it always was, also once the project is started.
      const older = await world(stack, 'older-refusal', { started: false });
      await endCoordinator(stack, older);
      await submit(stack, older);
      const [turnedAway] = await evidenceWakes(stack.db, older.taskId);
      assert.deepEqual([turnedAway!.status, turnedAway!.refusalCode], ['REFUSED', DELIVERY_COORDINATOR_SESSION_UNAVAILABLE]);
      await stack.db.project.update({ where: { id: older.projectId }, data: { startedAt: new Date() } });
      assert.deepEqual(await ownerAsked(stack, older), [older.taskId]);
      assert.deepEqual(await waitingFor(stack, older), []);

      assert.deepEqual(await pass(stack, older), []);
      assert.deepEqual(await stack.sweep.sweepProject(older.ownerId, older.projectId), []);
      assert.equal((await pause(stack.db, older.projectId)).pausedAt, null);
      assert.deepEqual(await ledger(stack.db, older.projectId), []);
      assert.deepEqual(pushes(stack, older), []);
      assert.deepEqual(await ownerAsked(stack, older), [older.taskId]);
    } finally {
      await stack.db.$disconnect();
    }
  });

// Migration 2210 (docs/all-projects-automatic-design.md §3.2, D2): a formerly Manual project whose coordinator
// conversation is over gets the sweep's own ledger row, paused or not, so becoming Automatic pauses nothing. Here
// the project was paused by the older switch, so it is the owner who resumes it. Last in this file on purpose:
// the shipped file runs over every project in this database, and the cases above are done with theirs. The
// switch's column is put back for it, and the shipped 2225 drops it again before the rest is read.
test('2210: a paused formerly Manual project with an ended coordinator gets its row, and after the owner\'s Resume is not paused again',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 10_000 });
    await sql.connect();
    try {
      const w = await world(stack, 'manual-2210');
      const legacyPausedAt = new Date(Date.now() - 1_800_000);
      await putBackAutomaticSwitchColumn(sql);
      await sql.query(
        `UPDATE "project" SET "coordinator_enabled" = false, "paused_at" = $2, "paused_reason" = 'LEGACY_AUTOMATIC_OFF'
          WHERE "id" = $1::uuid`,
        [w.projectId, legacyPausedAt]);
      await endCoordinator(stack, w, 'END');
      await submit(stack, w);
      const revisionBefore = (await stack.db.project.findUniqueOrThrow({
        where: { id: w.projectId }, select: { configRevision: true },
      })).configRevision;

      await sql.query(readFileSync(
        path.resolve(__dirname, '../../prisma/migrations/2210_all_projects_automatic/migration.sql'), 'utf8'));
      const { rows: [switched] } = await sql.query<{ on: boolean }>(
        `SELECT "coordinator_enabled" AS "on" FROM "project" WHERE "id" = $1::uuid`, [w.projectId]);
      assert.equal(switched.on, true, '2210 did not turn the project on');
      await dropAutomaticSwitchColumnAgain(sql);

      const migrated = await stack.db.project.findUniqueOrThrow({
        where: { id: w.projectId },
        select: { configRevision: true, pausedAt: true, pausedReason: true },
      });
      assert.deepEqual(migrated, {
        configRevision: revisionBefore + 1n,
        pausedAt: legacyPausedAt,
        pausedReason: 'OWNER',
      }, 'the older switch\'s pause did not become the owner\'s, same instant');
      assert.deepEqual(await ledger(stack.db, w.projectId), [{
        orphanKey: coordinatorEndedKey(w.coordinatorSessionId), kind: 'EVIDENCE', recipient: 'OWNER',
        taskId: w.taskId, ownerId: w.ownerId, sessionId: w.coordinatorSessionId,
      }], 'the migration did not write the sweep\'s ledger row');

      // Paused by its owner, the revision is their card: nothing waits for the ended conversation.
      assert.deepEqual(await waitingFor(stack, w), []);
      assert.deepEqual(await ownerAsked(stack, w), [w.taskId]);
      assert.deepEqual(await pass(stack, w), []);

      const resumed = await stack.projects.resume(w.ownerId, w.projectId);
      assert.deepEqual([resumed.pausedAt, resumed.pausedReason], [null, null]);
      assert.deepEqual(await pass(stack, w), []);
      assert.deepEqual(await pass(stack, w, new Date(Date.now() + 3 * ESCALATION_SECONDS * 1_000)), []);
      assert.deepEqual(await stack.sweep.sweepProject(w.ownerId, w.projectId), []);
      assert.deepEqual(await pause(stack.db, w.projectId).then((row) => [row.pausedAt, row.pausedReason]), [null, null],
        'the sweep paused a formerly Manual project on the way in');
      assert.deepEqual(await ownerAsked(stack, w), [w.taskId]);

      // A revision submitted now, with the project Automatic and running, waits for nobody either: it is
      // the owner's card, and the sweep still pauses nothing.
      const later = await judgedTask(stack.db, w, 'manual-2210-later');
      await submit(stack, w, later);
      assert.deepEqual(await waitingFor(stack, w), []);
      assert.deepEqual(await ownerAsked(stack, w), [w.taskId, later.taskId].sort());
      assert.deepEqual(await pass(stack, w), []);
      assert.deepEqual(await pause(stack.db, w.projectId).then((row) => [row.pausedAt, row.pausedReason]), [null, null]);
      assert.deepEqual(pushes(stack, w), []);

      // CONTROL: the row is what holds the sweep back. Without it, the revision submitted after the
      // migration waits for the ended conversation and the same project is paused at once.
      await stack.db.projectOrphanNotice.deleteMany({ where: { projectId: w.projectId } });
      assert.ok((await waitingFor(stack, w)).some(([taskId, sessionId]) => (
        taskId === later.taskId && sessionId === w.coordinatorSessionId)), 'CONTROL: nothing waits for the ended conversation');
      assert.equal((await pass(stack, w)).length, 1, 'without the row the sweep did not pause the project');
      assert.equal((await pause(stack.db, w.projectId)).pausedReason, 'COORDINATOR_ENDED');
    } finally {
      await sql.end().catch(() => undefined);
      await stack.db.$disconnect();
    }
  });

test('a waiting TASK_FAILED exception item on an ended coordinator pauses the project, notifies once, lifts on replace, and delivers to the new coordinator',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'exception-ended');
      await endCoordinator(stack, w);
      // End the task's work session so `openItemOwed` sees TASK_FAILED as owed rather than in flight.
      await stack.db.session.update({
        where: { id: w.runSessionId },
        data: { turnState: null, lastTurnOutcome: 'FAILED', finishedAt: new Date() },
      });
      await stack.tasks.update(w.ownerId, w.taskId, { status: 'FAILED' as never });
      await stack.openItems.deliverForTasks([w.taskId]);

      const [item] = await stack.db.projectOpenItem.findMany({
        where: { projectId: w.projectId, taskId: w.taskId, kind: 'TASK_FAILED' },
      });
      assert.ok(item, 'failing the task opened a TASK_FAILED item');
      assert.equal(item.assignee, 'COORDINATOR');
      assert.equal(item.assigneeReason, 'DEFAULT');
      assert.equal(item.escalateAt, null);

      const reports = await pass(stack, w);
      assert.equal(reports.length, 1);
      assert.equal(reports[0]!.orphanKey, `COORDINATOR_ENDED:${w.coordinatorSessionId}`);
      assert.equal((await pause(stack.db, w.projectId)).pausedReason, 'COORDINATOR_ENDED');

      const sent = pushes(stack, w);
      assert.equal(sent.length, 1);
      assert.equal(sent[0]!.args.title, 'exception-ended: the coordinator decides its evidence: paused');
      assert.equal(sent[0]!.args.body, 'Its coordinator has ended and an exception is waiting for it.');
      assert.equal(sent[0]!.args.sessionId, w.coordinatorSessionId);

      // Replacing the coordinator lifts the pause on the next sweep and delivers the waiting item.
      const replacement = await stack.projects.coordinator(w.ownerId, w.projectId, undefined, 'replace');
      await pass(stack, w);
      assert.deepEqual(await pause(stack.db, w.projectId), {
        pausedAt: null,
        pausedReason: null,
        coordinatorSessionId: replacement.sessionId,
      });
      await stack.openItems.deliverToIdleCoordinators();
      const deliveries = await stack.db.projectOpenItemDelivery.findMany({
        where: { itemId: item.id, sessionId: replacement.sessionId, returnedAt: null },
      });
      assert.equal(deliveries.length, 1, 'the waiting exception item was delivered to the replacement coordinator');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('a line-sync conflict, which names no task, on an ended coordinator pauses the project, notifies once, and is listed for its Resume',
  { skip, timeout: 180_000 }, async () => {
    const stack = await connect();
    try {
      const w = await world(stack, 'line-sync-ended');
      await endCoordinator(stack, w);
      // No evidence and no task's exception waits: the conflict is the only thing that does.
      const item = await stack.db.projectOpenItem.create({
        data: {
          projectId: w.projectId, ownerId: w.ownerId, kind: 'INTEGRATION_CONFLICT', state: 'OPEN',
          assignee: 'COORDINATOR', assigneeReason: 'DEFAULT', taskId: null,
          dedupeKey: lineSyncDedupeKey(`line-sync-ended:${w.projectId}`),
          title: 'Merge conflict: syncing main into the project branch',
          payload: { subject: 'LINE', phase: 'MAIN_SYNC', heldTaskIds: [w.taskId] },
          waitingSince: new Date(), assignedAt: new Date(),
        },
      });

      const reports = await pass(stack, w);
      assert.deepEqual(reports.map((one) => [one.orphanKey, one.taskIds]),
        [[coordinatorEndedKey(w.coordinatorSessionId), [w.taskId]]]);
      assert.equal((await pause(stack.db, w.projectId)).pausedReason, 'COORDINATOR_ENDED');
      const sent = pushes(stack, w);
      assert.equal(sent.length, 1);
      assert.equal(sent[0]!.args.body, 'Its coordinator has ended and an exception is waiting for it.');
      assert.equal(sent[0]!.args.sessionId, w.coordinatorSessionId);

      // What the Resume coordinator card lists; the conflict stays the coordinator's, not a card of the owner's.
      const listed = await stack.openItems.list(w.ownerId, w.projectId);
      assert.deepEqual(listed.withCoordinator.map((row) => row.itemId), [item.id]);

      await pass(stack, w);
      assert.equal(pushes(stack, w).length, 1, 'told once');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('the coordinator-ended PostgreSQL target is explicitly disposable', { skip }, () => {
  assertCoordinatorPgUrlIsIsolated(URL);
});
