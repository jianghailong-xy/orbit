import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  CreatorType,
  Prisma,
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskStatus,
} from '@prisma/client';
import { RunStatus, TaskStatus as DeclaredTaskStatus } from '@orbit/shared';
import { Client } from 'pg';

import { isReleasedStatus } from '../common/session-release';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { PushService } from '../push/push.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { SessionsService } from '../sessions/sessions.service';
import { EvidenceReviewService } from '../tasks/evidence-review.service';
import {
  readEvidenceWaitingForCoordinator,
  readPendingEvidenceJudgments,
} from '../tasks/pending-evidence-judgments';
import { TaskCompletionEvidenceService } from '../tasks/task-completion-evidence.service';
import { TasksService } from '../tasks/tasks.service';
import { seedToolCalls } from '../test-support/tool-call-events';
import { dropAutomaticSwitchColumnAgain, putBackAutomaticSwitchColumn } from './automatic-switch-column-test-helper';
import { CompletionEvidenceProducer } from './completion-evidence.producer';
import { completionEvidenceRecordedWakeKey } from './completion-input';
import { CompletionInputRouter } from './completion-input-router.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { CoordinatorDeliveryService } from './coordinator-delivery.service';
import { coordinatorEndedKey } from './coordinator-evidence-queue';
import { CoordinatorEvidenceQueueService } from './coordinator-evidence-queue.service';
import { CoordinatorFactQueueService } from './coordinator-fact-queue.service';
import { CoordinatorJudgmentService } from './coordinator-judgment.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { CoordinatorWakeService } from './coordinator-wake.service';
import { CriterionReadyProducer } from './criterion-ready.producer';
import { CriterionUnlandedProducer } from './criterion-unlanded.producer';
import { DependentReadyProducer } from './dependent-ready.producer';
import { runLandingObservationBackfill } from './landing-observation-backfill';
import { runLandingRegressionRepair } from './landing-regression-repair';
import { ProjectOpenItemEscalationService } from './open-item-escalation.service';
import { readOwnerDecisionSignals } from './owner-decision-signal';
import { criterionKeyOf } from './project-acceptance';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { readDerivedProjectDone } from './project-done-derived';
import { refreshProjectDone } from './project-done-request';
import { configureProjectIntegration } from './project-integration-line';
import { REFUSED_WHILE_MANUAL, projectsToRecordAsDone, readProjectFinish } from './project-looks-finished';
import { ProjectOpenItemService } from './project-open-item.service';
import { ProjectOrphanSweepService, type OrphanReport } from './project-orphan-sweep.service';
import { ProjectTasksSettledProducer } from './project-tasks-settled.producer';
import { ProjectsService } from './projects.service';
import { TaskDispatchRefusalProducer } from './task-dispatch-refusal.producer';
import { TaskExceptionInputProducer } from './task-exception-input.producer';
import { TaskRunStoppedProducer } from './task-run-stopped.producer';
import { WakeDispositionService } from './wake-disposition.service';

/**
 * A FORMERLY MANUAL PROJECT ACROSS THE DEPLOY THAT MAKES IT AUTOMATIC
 * (docs/all-projects-automatic-design.md §6.3, first row).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/all-projects-automatic-restart.pg.spec.ts
 *
 * A merge to main is a deploy. The server that starts after it has no Manual code path, and its
 * boot-time and periodic passes read rows a Manual project wrote under the wider rule: the
 * landing-observation backfill and the landing repair at boot, then the looks-finished recovery,
 * the fact queue, the evidence queue, the orphan sweep (also three windows later, where a clock
 * would show), the escalation tick and the item delivery backstop. Across a restart and one tick of
 * each, on rows a Manual project left behind:
 *
 *   * no formerly Manual project is paused, including one whose coordinator conversation is over
 *     (the ledger row 2210 writes, D2);
 *   * a DONE project stays DONE, whether its criteria derived it or its owner recorded it;
 *   * an exception item the owner was given stays the owner's, row for row, and nothing is said
 *     about it to the coordinator;
 *   * where the coordinator conversation is over, an undecided evidence revision the owner was shown
 *     stays their card (D2);
 *   * "Record as done…", the owner's since the settled-task fact was refused while the project was
 *     Manual, stays the owner's, and the coordinator is not told.
 *
 * And the two Manual-era rows whose addressee does change: an undecided revision the owner was shown
 * is the live coordinator's, read so the moment the server is up and handed over by the evidence
 * queue's tick, once, under a key of its own (§2.4); and a revision the owner was asked to have
 * restarted because its standard moved is the live coordinator's to move, and the orphan sweep tells
 * that coordinator once.
 *
 * Then the controls: work that arrives after the deploy goes to the live coordinator (a failure's
 * item, a revision), an ended coordinator's project is held back from the sweep by its ledger row
 * and by nothing else, and "Record as done…" stays the owner's because of the stored refusal.
 *
 * WHAT IS SIMULATED. This build has no Manual code path, so the Manual era is the rows it left:
 * `coordinator_enabled = false`, an evidence revision the router only recorded (the producer then
 * declined every revision of such a project), an item opened while the project could reach no
 * coordinator, and the settled-task fact refused with the code the switch wrote. Everything after
 * 2210 is the product's own code over those rows: the shipped migration.sql, then a server
 * assembled afresh, as a restart assembles it. 2225 has since dropped the switch's column, so it is
 * put back for the Manual era, and the shipped 2225 drops it again right after 2210.
 *
 * A file of its own: 2210 and 2225 run over every project in its database.
 */
const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

const MIGRATION = path.resolve(__dirname, '../../prisma/migrations/2210_all_projects_automatic/migration.sql');

/** The criterion the evidence worlds' tasks are measured against, quoted verbatim by every envelope. */
const STANDARD = 'the declared command exits zero and its output names the artifact';

/** The default `exceptionEscalationSeconds` (migration 0278), which every fixture starts on. */
const ESCALATION_SECONDS = 7200;

const METHOD = 'A person reads it and says whether it holds';
const sha = (nibble: string) => nibble.repeat(40);

/** What the passes log, kept out of the test's output. */
const quiet = { log: () => undefined, warn: () => undefined, error: () => undefined } as unknown as Console;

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

/** One call a pass made on its push, which reaches no device. */
interface Told {
  method: string;
  args: Record<string, unknown>;
}

interface Stack {
  db: PrismaClient;
  prisma: PrismaService;
  sessions: SessionsService;
  tasks: TasksService;
  projects: ProjectsService;
  acceptance: ProjectAcceptanceService;
  receipts: MergeReceiptService;
  openItems: ProjectOpenItemService;
  wakes: CoordinatorWakeService;
  settled: ProjectTasksSettledProducer;
  /** The evidence ledger as the module wires it: a revision goes to the coordinator that can decide it. */
  evidence: TaskCompletionEvidenceService;
  /**
   * The evidence ledger as a Manual project met it: the router recorded every revision against its
   * consumer and told nobody, because the producer declined a project whose switch was off. Used
   * only before 2210.
   */
  manualEvidence: TaskCompletionEvidenceService;
  waiting: CoordinatorEvidenceQueueService;
  facts: CoordinatorFactQueueService;
  escalation: ProjectOpenItemEscalationService;
  sweep: ProjectOrphanSweepService;
  told: Told[];
}

/** The production wiring over one client, as a server assembles it when it starts. */
async function connect(): Promise<Stack> {
  await verifyDisposableDatabase();
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const told: Told[] = [];
  const push = new Proxy({}, {
    get: (_target, method) => (args: Record<string, unknown>) => {
      told.push({ method: String(method), args });
      return Promise.resolve();
    },
  }) as unknown as PushService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const wakes = new CoordinatorWakeService(prisma);
  const convergence = new CoordinatorConvergenceService(prisma);
  const deliveries = new CoordinatorDeliveryService(prisma, wakes, sessions);
  const judgments = new CoordinatorJudgmentService(prisma, wakes, sessions);
  const settled = new ProjectTasksSettledProducer(prisma, judgments, convergence, deliveries);
  const producer = new CompletionEvidenceProducer(prisma, convergence, deliveries);
  const routerWith = (evidence?: CompletionEvidenceProducer) => new CompletionInputRouter(
    wakes,
    settled,
    new TaskExceptionInputProducer(prisma, convergence),
    new CriterionReadyProducer(prisma, convergence),
    new WakeDispositionService(prisma, judgments, deliveries),
    new CriterionUnlandedProducer(prisma, convergence),
    new TaskDispatchRefusalProducer(prisma, convergence, deliveries),
    new DependentReadyProducer(prisma, convergence, deliveries),
    undefined,
    evidence,
  );
  const router = routerWith(producer);
  const waiting = new CoordinatorEvidenceQueueService(prisma, producer);
  const openItems = new ProjectOpenItemService(prisma, sessions);
  const facts = new CoordinatorFactQueueService(
    prisma,
    deliveries,
    new TaskRunStoppedProducer(prisma, convergence, deliveries),
    new DependentReadyProducer(prisma, convergence, deliveries),
    settled,
  );
  const tasks = new TasksService(
    prisma, sessions, realtime, undefined, router, undefined, openItems, undefined, queue, waiting,
  );
  Object.assign(tasks, { coordinatorFacts: facts });
  const acceptance = new ProjectAcceptanceService(prisma);
  const reviews = new EvidenceReviewService(prisma, sessions);
  return {
    db,
    prisma,
    sessions,
    tasks,
    projects: new ProjectsService(prisma, acceptance, sessions, realtime, openItems, convergence, waiting),
    acceptance,
    receipts: new MergeReceiptService(prisma, router),
    openItems,
    wakes,
    settled,
    evidence: new TaskCompletionEvidenceService(prisma, undefined, router, undefined, reviews),
    manualEvidence: new TaskCompletionEvidenceService(prisma, undefined, routerWith(), undefined, reviews),
    waiting,
    facts,
    escalation: new ProjectOpenItemEscalationService(prisma, push),
    sweep: new ProjectOrphanSweepService(prisma, sessions, push, realtime),
    told,
  };
}

interface Ids {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
}

interface World extends Ids {
  label: string;
  projectId: string;
  coordinatorSessionId: string;
}

async function owner(db: PrismaClient, label: string): Promise<Ids> {
  const ids: Ids = { ownerId: randomUUID(), runnerId: randomUUID(), workspaceId: randomUUID() };
  await db.user.create({
    data: { id: ids.ownerId, email: `${label}-${ids.ownerId}@automatic-restart.invalid`, name: label, passwordHash: 'x' },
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
    data: {
      id: ids.workspaceId,
      ownerId: ids.ownerId,
      runnerId: ids.runnerId,
      name: `${label}-workspace`,
      enabled: true,
      repoUrl: `https://git.invalid/orbit/${label}.git`,
      workDir: `/srv/${label}`,
    },
  });
  return ids;
}

/** One conversation with its opening prompt as a turn. */
async function conversation(
  db: PrismaClient,
  ids: Ids,
  title: string,
  options: { taskId?: string; coordinator?: 'live' | 'completed' } = {},
): Promise<string> {
  const id = randomUUID();
  const over = options.coordinator === 'completed'
    ? { finishedAt: new Date(), endReason: 'completed', completedAt: new Date() }
    : {};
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
      ...(options.coordinator
        ? {
          turnState: turnStateOfWord(RunStatus.AWAITING_INPUT),
          titleManagedByProject: true,
          numTurns: 1,
          startedAt: new Date(),
          runtimeSessionId: `runtime-${id}`,
          ...over,
        }
        : {}),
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

// ── worlds whose work is judged on evidence ───────────────────────────────────────────────────────

interface JudgedTask {
  taskId: string;
  runSessionId: string;
  /** The tool call its evidence cites. */
  cited: string;
}

interface EvidenceWorld extends World, JudgedTask {
  definitionId: string;
  criterionKey: string;
}

/** An EVIDENCE_JUDGMENT task filed under the project, the run working it, and a check to cite. */
async function judgedTask(
  db: PrismaClient,
  w: Ids & { projectId: string; definitionId: string },
  label: string,
): Promise<JudgedTask> {
  const taskId = randomUUID();
  await db.task.create({
    data: {
      id: taskId,
      ownerId: w.ownerId,
      projectId: w.projectId,
      title: `${label}: work that submits evidence`,
      creatorType: CreatorType.USER,
      creatorId: w.ownerId,
      assigneeId: w.workspaceId,
      status: TaskStatus.IN_PROGRESS,
      completionCriterion: 'EVIDENCE_JUDGMENT',
      acceptanceCriteria: STANDARD,
      criterionDefinitionId: w.definitionId,
      criterionRevision: 1,
    },
  });
  const runSessionId = await conversation(db, w, `${label}: the run`, { taskId });
  const cited = `toolu_${label.replace(/[^a-z0-9]/gi, '_')}_${taskId.slice(0, 8)}`;
  await seedToolCalls(db, {
    sessionId: runSessionId,
    name: 'Bash',
    toolUseId: cited,
    input: { command: 'npm test', description: 'the command this evidence is about' },
    isError: false,
  });
  return { taskId, runSessionId, cited };
}

/**
 * One owner, a Manual project started an hour ago and coordinated from a conversation that is live
 * (parked between turns) or over (filed in Completed), one criterion, and one task to judge.
 */
async function evidenceWorld(stack: Stack, label: string, coordinator: 'live' | 'completed'): Promise<EvidenceWorld> {
  const db = stack.db;
  const ids = await owner(db, label);
  const coordinatorSessionId = await conversation(db, ids, `coordinator: ${label}`, { coordinator });
  const projectId = randomUUID();
  await db.project.create({
    data: {
      id: projectId,
      ownerId: ids.ownerId,
      title: `${label}: a project that was Manual`,
      coordinatorWorkspaceId: ids.workspaceId,
      coordinatorSessionId,
      startedAt: new Date(Date.now() - 3_600_000),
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
  const w = { ...ids, label, projectId, coordinatorSessionId, definitionId, criterionKey: criterionKeyOf(definitionId) };
  return { ...w, ...await judgedTask(db, w, label) };
}

/** One revision of the four-field envelope, quoting the criterion, from the task's run. */
function submit(ledger: TaskCompletionEvidenceService, w: EvidenceWorld, task: JudgedTask = w) {
  return ledger.submit(
    w.ownerId,
    task.taskId,
    { type: CreatorType.AGENT, id: w.workspaceId },
    {
      sourceSessionId: task.runSessionId,
      idempotencyKey: `evidence-${task.taskId}-1`,
      evidence: {
        claim: 'the declared command ran and its output names dist/server.js',
        criterion: { key: w.criterionKey, text: STANDARD },
        checks: [{ kind: 'TOOL_CALL', ref: task.cited, command: 'npm test', succeeded: true }],
        gaps: ['did not run the suite on a second machine'],
      },
    },
  );
}

/** The wake ledger's rows for one task's evidence revisions, oldest first. */
function evidenceWakes(db: PrismaClient, taskId: string) {
  return db.projectCoordinatorWake.findMany({
    where: { event: 'COMPLETION_EVIDENCE_REVISED', subjectType: 'TASK', subjectId: taskId },
    select: { id: true, idempotencyKey: true, status: true, refusalCode: true, sessionId: true, updatedAt: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

/** The key a revision only recorded is delivered under in its project, from the task's latest revision. */
async function recordedDeliveryKey(db: PrismaClient, w: EvidenceWorld): Promise<string> {
  const latest = await db.taskCompletionEvidence.findFirstOrThrow({
    where: { taskId: w.taskId },
    orderBy: { revision: 'desc' },
    select: { revision: true, criterionRevision: true, evidenceDigest: true },
  });
  return completionEvidenceRecordedWakeKey(w.taskId, {
    revision: latest.revision.toString(),
    criterionRevision: latest.criterionRevision,
    evidenceDigest: latest.evidenceDigest,
  }, w.projectId);
}

/** The tasks the owner's evidence card is drawn for in the coordinator's conversation. */
async function ownerAsked(stack: Stack, w: World): Promise<string[]> {
  const read = await readPendingEvidenceJudgments(stack.prisma, w.ownerId, { id: w.coordinatorSessionId, taskId: null });
  return read.pending.map((row) => row.taskId).sort();
}

/** The revisions that wait for a coordinator: the task, and the conversation it waits for. */
async function waitingFor(stack: Stack, w: World): Promise<Array<[string, string]>> {
  const waiting = await readEvidenceWaitingForCoordinator(stack.prisma, w.ownerId, w.projectId);
  return waiting.map((row): [string, string] => [row.taskId, row.place.coordinatorSessionId]);
}

/**
 * A task of the project fails while the project reaches no coordinator, the way a Manual project
 * met every failure: the item is the owner's, `NO_COORDINATOR`. The conversation is bound back
 * afterwards, which is where a Manual project with a coordinator stood.
 */
async function ownerItem(stack: Stack, w: World, label: string): Promise<string> {
  // Detach the coordinator while failing so no turn is queued onto the idle coordinator session,
  // then re-bind and store the item as `open_item_hand_over` left it, so the coordinator stays idle.
  await stack.db.project.update({ where: { id: w.projectId }, data: { coordinatorSessionId: null } });
  const failed = await failedTask(stack, w, label);
  await stack.db.project.update({ where: { id: w.projectId }, data: { coordinatorSessionId: w.coordinatorSessionId } });
  await stack.db.projectOpenItem.update({
    where: { id: failed },
    data: {
      assignee: 'OWNER', assigneeReason: 'HANDED_OVER', handoverNote: 'Handed to the owner in the Manual era',
      handedOverAt: new Date(), handedOverBySessionId: w.coordinatorSessionId,
    },
  });
  return failed;
}

/** A task filed through the product that fails, and the item its failure opens. */
async function failedTask(stack: Stack, w: World, label: string): Promise<string> {
  const declared = await stack.tasks.create(w.ownerId, {
    title: `${label}: a task that fails`,
    assigneeId: w.workspaceId,
    projectId: w.projectId,
  });
  await stack.tasks.update(w.ownerId, declared.id, { status: DeclaredTaskStatus.FAILED });
  await stack.openItems.deliverForTasks([declared.id]);
  const [item] = await stack.db.projectOpenItem.findMany({
    where: { projectId: w.projectId, taskId: declared.id },
    select: { id: true },
  });
  assert.ok(item, `${label}: the failure opened no item`);
  return item.id;
}

/** An item as stored, every column. */
async function itemRow(db: PrismaClient, itemId: string): Promise<Record<string, unknown>> {
  const [row] = await db.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
    SELECT * FROM "project_open_item" WHERE "id" = ${itemId}::uuid`);
  assert.ok(row, `item ${itemId} is gone`);
  return row;
}

/** Every turn on a conversation, as stored. */
function turnsOf(db: PrismaClient, sessionId: string) {
  return db.conversationTurn.findMany({
    where: { sessionId },
    select: { clientTurnId: true, kind: true, status: true, content: true },
    orderBy: { seq: 'asc' },
  });
}

// ── worlds whose work lands ───────────────────────────────────────────────────────────────────────

interface FinishWorld extends World {
  keys: string[];
}

/**
 * One owner and a project that integrates on a branch of its own, its criteria stated and
 * confirmed at the owner's doors (which is also what starts it), coordinated from a parked
 * conversation. As `project-looks-finished.pg.spec.ts` builds its project.
 */
async function finishWorld(stack: Stack, label: string, criteria: string[]): Promise<FinishWorld> {
  const db = stack.db;
  const ids = await owner(db, label);
  const coordinatorSessionId = await conversation(db, ids, `coordinator: ${label}`, { coordinator: 'live' });
  const projectId = randomUUID();
  await db.project.create({
    data: {
      id: projectId,
      ownerId: ids.ownerId,
      title: `${label}: a project that was Manual`,
      goal: 'a project that is finished says so, and one that only looks finished asks',
      coordinatorWorkspaceId: ids.workspaceId,
      coordinatorSessionId,
    },
  });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  await db.$transaction((tx) => configureProjectIntegration(tx, {
    ownerId: ids.ownerId,
    projectId,
    settings: { line: 'PROJECT_BRANCH' },
  }));
  await db.projectCodebase.updateMany({
    where: { projectId, slot: 'primary' },
    data: { integrationStartedAt: new Date(Date.now() - 60_000) },
  });
  await stack.projects.update(ids.ownerId, projectId, {
    acceptanceCriteriaItems: criteria.map((text) => ({ text, verificationMethod: METHOD })),
  } as never);
  const standing = await stack.acceptance.standardSetConfirmation(ids.ownerId, projectId);
  await stack.acceptance.confirmStandardSet(ids.ownerId, projectId, { criteriaDigest: standing.currentVersion.digest });
  const definitions = await db.projectAcceptanceCriterionDefinition.findMany({
    where: { projectId }, orderBy: { ordinal: 'asc' }, select: { id: true },
  });
  return {
    ...ids, label, projectId, coordinatorSessionId,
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

/** A finished run of that task: a worktree on `branch`, or none; `reported` is what it said it changed. */
async function workSession(stack: Stack, w: World, taskId: string, branch: string | null, reported?: string[]) {
  const id = randomUUID();
  const status = RunStatus.SUCCEEDED;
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
      ...(isReleasedStatus(status) ? { finishedAt: new Date() } : {}),
      ...(branch ? { branch, isolationStatus: 'worktree', baseSha: sha('b') } : {}),
      ...(reported ? { changedFiles: reported } : {}),
    },
  });
  return id;
}

/** Settle an EXECUTABLE task the way the runner's acceptance turn does: a compare-and-set through the DONE fence. */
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

/**
 * The project's only task is DONE and its work cannot be proven on main: a run with no worktree
 * that reported files of its own. Every task settled, the criterion satisfied, DONE withheld.
 */
async function looksFinished(stack: Stack, w: FinishWorld): Promise<string> {
  const task = await servingTask(stack, w, w.keys[0]!, `${w.label}: the walkthrough`);
  await workSession(stack, w, task.id, null, ['docs/walkthrough.md']);
  await settleExecutable(stack, task.id);
  assert.equal((await readProjectFinish(stack.db as never, w.projectId)).state, 'LOOKS_FINISHED',
    `CONTROL: ${w.label} does not look finished`);
  return task.id;
}

/** The settled-task fact as the switch left it: claimed, then refused because the project was Manual. */
async function refusedWhileManual(stack: Stack, w: World): Promise<void> {
  const fact = await stack.settled.queuedFactFor(w.projectId);
  assert.ok(fact, `CONTROL: ${w.label} has no settled-task fact`);
  const outcome = await stack.wakes.claim(fact, () => ({ allowed: false, refusalCode: REFUSED_WHILE_MANUAL }));
  assert.equal(outcome.outcome, 'REFUSED', `CONTROL: ${w.label}'s fact was not refused`);
}

/** The settled-task wakes this project's ledger holds. */
function settledWakes(db: PrismaClient, projectId: string) {
  return db.projectCoordinatorWake.findMany({
    where: { projectId, event: 'PROJECT_TASKS_SETTLED' },
    select: { id: true, status: true, refusalCode: true, sessionId: true, updatedAt: true },
    orderBy: { createdAt: 'asc' },
  });
}

/** When "Record as done…" became the owner's, or undefined while it is not. */
async function recordAsDoneSince(stack: Stack, w: World, readAt = new Date()): Promise<number | undefined> {
  const due = await projectsToRecordAsDone(stack.prisma, w.ownerId, [w.projectId], readAt);
  return due.get(w.projectId)?.getTime();
}

/** The Needs-you signals that name this project. */
async function signalsFor(stack: Stack, w: World) {
  return (await readOwnerDecisionSignals(stack.db as never, w.ownerId))
    .filter((signal) => signal.projectId === w.projectId)
    .map((signal) => signal.kind);
}

/** The project's status and done record, and its pause. */
function standing(db: PrismaClient, projectId: string) {
  return db.project.findUniqueOrThrow({
    where: { id: projectId },
    select: {
      status: true, doneBy: true, doneAt: true, doneCriteriaDigest: true, acceptedGaps: true,
      pausedAt: true, pausedReason: true, startedAt: true,
    },
  });
}

/** A Manual project, as the switch left it. Needs the column `putBackAutomaticSwitchColumn` restores. */
function becomeManual(sql: Client, projectId: string) {
  return sql.query(`UPDATE "project" SET "coordinator_enabled" = false WHERE "id" = $1::uuid`, [projectId]);
}

/** The sweep's ledger rows for one project. */
function ledger(db: PrismaClient, projectId: string) {
  return db.projectOrphanNotice.findMany({
    where: { projectId },
    select: { orphanKey: true, kind: true, recipient: true, taskId: true, sessionId: true },
    orderBy: { createdAt: 'asc' },
  });
}

function reportsAbout(reports: readonly OrphanReport[], w: World): OrphanReport[] {
  return reports.filter((report) => report.projectId === w.projectId);
}

// -------------------------------------------------------------------------------------------------

test('a formerly Manual project across 2210, a restart and one tick of every pass: nothing paused, DONE stays DONE, the failure is the coordinator\'s',
  { skip, timeout: 600_000 }, async () => {
    const before = await connect();
    const sql = new Client({ connectionString: URL, connectionTimeoutMillis: 10_000 });
    await sql.connect();
    let restarted: Stack | undefined;
    try {
      // ── the Manual era ──────────────────────────────────────────────────────────────────────────
      // Running, with a live coordinator: a failure the owner was given, and a revision on their card.
      const running = await evidenceWorld(before, 'manual-running', 'live');
      const itemId = await ownerItem(before, running, 'manual-running');
      await submit(before.manualEvidence, running);
      // Its coordinator conversation is over: 2210 writes the sweep's ledger row for it (D2).
      const ended = await evidenceWorld(before, 'manual-ended', 'completed');
      await submit(before.manualEvidence, ended);
      // A revision the owner was asked to have restarted: its standard moved after it was submitted,
      // and the run that submitted it has ended, so under Manual nobody but the owner could move it.
      const restated = await evidenceWorld(before, 'manual-restated', 'live');
      await submit(before.manualEvidence, restated);
      await before.db.session.update({ where: { id: restated.runSessionId }, data: { finishedAt: new Date() } });
      await before.db.projectAcceptanceCriterionDefinition.update({
        where: { id: restated.definitionId },
        data: { text: `${STANDARD}, on a second machine as well` },
      });
      // Every task settled and DONE withheld: "Record as done…" was the owner's at once.
      const looks = await finishWorld(before, 'manual-looks', ['the walkthrough was done on production']);
      await looksFinished(before, looks);
      await refusedWhileManual(before, looks);
      // DONE by its criteria: the work is on main.
      const derived = await finishWorld(before, 'manual-derived', ['the dispatcher change is on main']);
      const onMain = await servingTask(before, derived, derived.keys[0]!, 'manual-derived: the dispatcher');
      const onMainSession = await workSession(before, derived, onMain.id, 'orbit/manual-derived');
      await settleExecutable(before, onMain.id);
      await before.receipts.record(derived.ownerId, onMainSession, {
        result: 'MERGED', sourceSha: sha('1'), targetBranch: 'main', targetShaBefore: sha('2'), targetShaAfter: sha('3'),
      }, 'AGENT');
      await refreshProjectDone(before.prisma, derived.ownerId, derived.projectId);
      // DONE by its owner, from "Record as done…".
      const recorded = await finishWorld(before, 'manual-recorded', ['the walkthrough was done on production']);
      await looksFinished(before, recorded);
      await refusedWhileManual(before, recorded);
      const digest = (await before.acceptance.standardSetConfirmation(recorded.ownerId, recorded.projectId)).currentVersion.digest;
      await before.acceptance.recordProjectDone(recorded.ownerId, recorded.projectId, {
        requestId: null,
        criteriaDigest: digest,
        acceptedGaps: [{ criterionKey: recorded.keys[0]!, whyNotProven: 'the walkthrough left nothing to merge' }],
      });

      const worlds: World[] = [running, ended, restated, looks, derived, recorded];
      await putBackAutomaticSwitchColumn(sql);
      for (const w of worlds) await becomeManual(sql, w.projectId);
      // Submitted while the project was Manual, which is a while ago by the time the server restarts:
      // the sweep judges what has had its settle time (`ORPHAN_SETTLE_MS`).
      for (const w of [running, ended, restated]) {
        await before.db.taskCompletionEvidence.updateMany({
          where: { taskId: w.taskId },
          data: { submittedAt: new Date(Date.now() - 2 * 3_600_000) },
        });
      }

      // What the Manual era left, read before the deploy: an item explicitly handed to the owner.
      const item = await itemRow(before.db, itemId);
      assert.deepEqual([item.assignee, item.assignee_reason, item.state], ['OWNER', 'HANDED_OVER', 'OPEN'],
        'CONTROL: the failure did not open the owner\'s item');
      for (const w of [running, ended, restated]) {
        assert.deepEqual((await evidenceWakes(before.db, w.taskId)).map((wake) => wake.status), ['CONSUMED'],
          `CONTROL: ${w.label}'s revision was not only recorded`);
      }
      assert.deepEqual((await settledWakes(before.db, looks.projectId)).map((wake) => [wake.status, wake.refusalCode]),
        [['REFUSED', REFUSED_WHILE_MANUAL]], 'CONTROL: the settled-task fact was not refused as the switch refused it');
      const derivedBefore = await standing(before.db, derived.projectId);
      const recordedBefore = await standing(before.db, recorded.projectId);
      assert.deepEqual([derivedBefore.status, derivedBefore.doneBy], ['DONE', 'DERIVED'], 'CONTROL: the criteria did not derive DONE');
      assert.deepEqual([recordedBefore.status, recordedBefore.doneBy], ['DONE', 'OWNER'], 'CONTROL: the owner did not record DONE');
      const turnsBefore = new Map(await Promise.all(worlds.map(async (w) => (
        [w.projectId, await turnsOf(before.db, w.coordinatorSessionId)] as const))));
      const settledBefore = await settledWakes(before.db, looks.projectId);
      const evidenceBefore = new Map(await Promise.all([running, ended, restated].map(async (w) => (
        [w.taskId, await evidenceWakes(before.db, w.taskId)] as const))));

      // ── 2210, then a restart ────────────────────────────────────────────────────────────────────
      await sql.query(readFileSync(MIGRATION, 'utf8'));
      for (const w of worlds) {
        const { rows: [row] } = await sql.query<{ on: boolean }>(
          `SELECT "coordinator_enabled" AS "on" FROM "project" WHERE "id" = $1::uuid`, [w.projectId]);
        assert.equal(row.on, true, `CONTROL: 2210 did not turn ${w.label} on`);
      }
      await dropAutomaticSwitchColumnAgain(sql);
      const after = await connect();
      restarted = after;
      assert.deepEqual(await ledger(after.db, ended.projectId), [{
        orphanKey: coordinatorEndedKey(ended.coordinatorSessionId), kind: 'EVIDENCE', recipient: 'OWNER',
        taskId: ended.taskId, sessionId: ended.coordinatorSessionId,
      }], 'CONTROL: 2210 did not write the ended coordinator\'s ledger row');
      // Before any pass: where a revision is, is read, so the one the owner was shown already waits for
      // the live coordinator, and the ended project's is still the owner's card (§2.4).
      assert.deepEqual(await waitingFor(after, running), [[running.taskId, running.coordinatorSessionId]],
        'the revision the owner was shown does not wait for the live coordinator');
      assert.deepEqual(await ownerAsked(after, running), [], 'the owner is still asked what the live coordinator can take');
      assert.deepEqual(await waitingFor(after, ended), [], 'the ended project\'s revision waits for a conversation that is over');
      assert.deepEqual(await ownerAsked(after, ended), [ended.taskId], 'the owner lost the ended project\'s card');

      // The boot passes, as LandingObservationBackfillAtBoot runs them.
      const backfill = await runLandingObservationBackfill(after.prisma, { databaseUrl: URL!, log: quiet });
      const unknown = backfill.projects.flatMap((project) => project.left
        .filter((left) => left.settlement === 'IDENTITY_UNKNOWN').map((left) => left.taskId));
      if (unknown.length > 0) await after.openItems.deliverForTasks(unknown);
      await runLandingRegressionRepair(after.prisma, { log: quiet });
      // One tick of every periodic pass, in the order the reconcile tick runs them, then the escalation timer's.
      await after.tasks.deliverLooksFinishedOwedTo();
      await after.facts.deliverOwedTo();
      await after.waiting.deliverToIdleCoordinators();
      const swept = await after.sweep.sweep();
      await after.escalation.tick();
      for (const w of worlds) await after.openItems.deliverOwed(w.projectId);
      // Every projection a post-commit edge would run, and the sweep again three windows on.
      for (const w of worlds) await refreshProjectDone(after.prisma, w.ownerId, w.projectId);
      const sweptLater = await after.sweep.sweep(new Date(Date.now() + 3 * ESCALATION_SECONDS * 1_000));

      // ── nothing is paused, and DONE stays DONE ──────────────────────────────────────────────────
      for (const w of worlds) {
        const now = await standing(after.db, w.projectId);
        assert.deepEqual([now.pausedAt, now.pausedReason], [null, null], `${w.label} was paused on the way in`);
      }
      assert.deepEqual(await standing(after.db, derived.projectId), derivedBefore, 'the derived DONE moved');
      assert.deepEqual(await standing(after.db, recorded.projectId), recordedBefore, 'the owner\'s DONE moved');
      assert.equal((await readDerivedProjectDone(after.prisma, derived.ownerId, derived.projectId)).done, true,
        'CONTROL: the derivation no longer reads the derived project done');

      // ── the owner keeps what was theirs ─────────────────────────────────────────────────────────
      // But not the failure: an exception is the coordinator's, whoever it was given to before.
      const returned = await itemRow(after.db, itemId);
      assert.deepEqual([returned.assignee, returned.assignee_reason, returned.state], ['COORDINATOR', 'DEFAULT', 'OPEN'],
        'the failure is still the owner\'s');
      assert.deepEqual(await ownerAsked(after, ended), [ended.taskId], 'the owner lost the ended project\'s card');
      assert.deepEqual(await waitingFor(after, ended), [], 'the ended project\'s revision waits for a coordinator');
      assert.deepEqual(await evidenceWakes(after.db, ended.taskId), evidenceBefore.get(ended.taskId),
        'the ended project\'s revision was handed to somebody');
      assert.ok(await recordAsDoneSince(after, looks) !== undefined, '"Record as done…" left the owner');
      assert.deepEqual(await signalsFor(after, looks), ['RECORD_AS_DONE']);
      assert.deepEqual(await settledWakes(after.db, looks.projectId), settledBefore, 'the settled-task fact was spent again');
      assert.equal((await standing(after.db, looks.projectId)).status, 'OPEN', 'nothing records the project done for anybody');

      // Said to no other coordinator: every conversation reads as it did, but the one handed the
      // revision and the one told about the restated revision.
      for (const w of [ended, looks, derived, recorded]) {
        assert.deepEqual(await turnsOf(after.db, w.coordinatorSessionId), turnsBefore.get(w.projectId),
          `${w.label}'s coordinator was told something on the way in`);
      }
      assert.deepEqual([...reportsAbout(swept, running), ...reportsAbout(sweptLater, running)], []);
      assert.deepEqual([...reportsAbout(swept, ended), ...reportsAbout(sweptLater, ended)], []);
      assert.deepEqual(await ledger(after.db, ended.projectId), [{
        orphanKey: coordinatorEndedKey(ended.coordinatorSessionId), kind: 'EVIDENCE', recipient: 'OWNER',
        taskId: ended.taskId, sessionId: ended.coordinatorSessionId,
      }]);
      assert.deepEqual(after.told.filter((one) => worlds.some((w) => one.args.projectId === w.projectId)), [],
        'an owner was pushed about a project on the way in');

      // ── the two Manual-era rows whose addressee changes ─────────────────────────────────────────
      // The revision the owner was shown is the live coordinator's: the evidence queue's tick handed
      // it over, once, under a key of its own, and the row that recorded it is as it was (§2.4).
      const handed = await evidenceWakes(after.db, running.taskId);
      assert.deepEqual(handed.slice(0, 1), evidenceBefore.get(running.taskId), 'the row that recorded the revision changed');
      assert.deepEqual(handed.slice(1).map((wake) => [wake.status, wake.refusalCode, wake.sessionId, wake.idempotencyKey]),
        [['DELIVERED', null, running.coordinatorSessionId, await recordedDeliveryKey(after.db, running)]],
        'the revision the owner was shown was not handed to the live coordinator once');
      assert.deepEqual(await ownerAsked(after, running), [], 'the owner is still asked what the coordinator holds');
      assert.deepEqual(await waitingFor(after, running), [], 'the revision handed over still waits');
      const runningTurns = await turnsOf(after.db, running.coordinatorSessionId);
      assert.equal(runningTurns.length, turnsBefore.get(running.projectId)!.length + 2,
        'the live coordinator was told other than once of the revision and once of the failure');
      assert.match(runningTurns.slice(-2).map((turn) => turn.content ?? '').join('\n'), /was recorded without being sent to a coordinator\. It waited for you/);
      // The live coordinator can move a revision whose standard moved; nobody told it under Manual,
      // so the sweep does, once, and a later pass does not again.
      assert.deepEqual(reportsAbout(swept, restated).map((report) => [report.recipient, report.sessionId, report.taskIds]),
        [['COORDINATOR', restated.coordinatorSessionId, [restated.taskId]]],
        'the restated revision\'s coordinator was not told once');
      assert.deepEqual(reportsAbout(sweptLater, restated), []);
      const restatedTurns = await turnsOf(after.db, restated.coordinatorSessionId);
      assert.equal(restatedTurns.length, turnsBefore.get(restated.projectId)!.length + 1);

      // ── controls: what arrives after the deploy is the coordinator's ────────────────────────────
      const fresh = await failedTask(after, running, 'after the deploy');
      const freshItem = await itemRow(after.db, fresh);
      assert.deepEqual([freshItem.assignee, freshItem.assignee_reason], ['COORDINATOR', 'DEFAULT'],
        'CONTROL: a failure after the deploy is not the coordinator\'s');
      const later = await judgedTask(after.db, running, 'manual-running-later');
      await submit(after.evidence, running, later);
      assert.deepEqual((await evidenceWakes(after.db, later.taskId)).map((wake) => [wake.status, wake.sessionId]),
        [['DELIVERED', running.coordinatorSessionId]], 'CONTROL: a revision after the deploy was not handed to the coordinator');
      assert.deepEqual(await ownerAsked(after, running), [], 'CONTROL: the new revision is the owner\'s card');

      // The ledger row is what holds the ended project back: without it, a revision submitted now
      // waits for the ended conversation and the sweep pauses the project at once.
      const endedLater = await judgedTask(after.db, ended, 'manual-ended-later');
      await submit(after.evidence, ended, endedLater);
      assert.deepEqual(reportsAbout(await after.sweep.sweep(), ended), []);
      assert.equal((await standing(after.db, ended.projectId)).pausedAt, null);
      await after.db.projectOrphanNotice.deleteMany({ where: { projectId: ended.projectId } });
      assert.equal(reportsAbout(await after.sweep.sweep(), ended).length, 1, 'CONTROL: without the row the sweep did not pause');
      assert.equal((await standing(after.db, ended.projectId)).pausedReason, 'COORDINATOR_ENDED');

      // The stored refusal is what keeps "Record as done…" the owner's.
      await after.db.projectCoordinatorWake.updateMany({
        where: { projectId: looks.projectId, event: 'PROJECT_TASKS_SETTLED' },
        data: { refusalCode: 'CONTROL_ANOTHER_REFUSAL' },
      });
      assert.equal(await recordAsDoneSince(after, looks), undefined,
        'CONTROL: "Record as done…" stays the owner\'s whatever the fact was refused for');
    } finally {
      await sql.end().catch(() => undefined);
      await restarted?.db.$disconnect().catch(() => undefined);
      await before.db.$disconnect().catch(() => undefined);
    }
  });

test('the restart PostgreSQL target is explicitly disposable', { skip }, () => {
  assertCoordinatorPgUrlIsIsolated(URL);
});
