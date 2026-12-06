/**
 * End-to-end PostgreSQL verification of unified standalone task failure delivery to `creatorSessionId`
 * (`tasks/task-failure-to-creator.ts`).
 *
 * Covers every server door and failure kind:
 *   1. `ACCEPTANCE_FAILED` through `RunnerApiController.turnComplete` (idempotent on replay, never self-sent).
 *   2. `ACCEPTANCE_UNAVAILABLE` through `RunnerApiController.turnComplete` (task stays OPEN, creator still told).
 *   3. `RUN_FAILED` through `RunnerApiController.turnComplete` + `finalize` when task stays OPEN (reproducing the
 *      `provider.overloaded` turn-1 death on an `EVIDENCE_JUDGMENT` standalone task).
 *   4. `RUN_FAILED` suppressed when `replaceRefusedRun` replaces the run, and delivered when replacement declines.
 *   5. `RUN_FAILED` through `ReaperService.forceFinalize` when a running turn is reaped on an OPEN standalone task.
 *   6. `DISPATCH_REFUSED` through `RunnerApiController.finalize` when checkout refuses the source pin.
 *   7. `TASK_MARKED_FAILED` through `TasksService.update` when the work session marks the task FAILED (and skipped
 *      when the creator itself or the owner UI writes FAILED).
 *   8. Project-bound tasks (`projectId !== null`) never emit `task-failure:v1:` turns.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  CreatorType,
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  SessionRunSource,
  TaskStatus,
} from '@prisma/client';
import { RunEventType, RunStatus as SharedRunStatus, TaskStatus as SharedTaskStatus } from '@orbit/shared';
import { Client } from 'pg';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { ReaperService } from '../realtime/reaper.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { SessionsService } from '../sessions/sessions.service';
import { TASK_FAILURE_TURN_KEY_PREFIX } from '../sessions/watch-turn-key';
import '../test-support/dequeue-under-lease';
import { fixtureFacts } from '../test-support/session-word';
import { TasksService } from './tasks.service';

const URL = process.env.COORDINATOR_PG_URL;
const suite = URL ? test : test.skip;

async function empty(client: Client): Promise<void> {
  await verifyCoordinatorPgIdentity(client);
  await client.query(`
    TRUNCATE "task", "session", "workspace", "runner", "project_runtime", "project", "user"
    RESTART IDENTITY CASCADE
  `);
}

function makeStack(db: PrismaClient, opts?: { withTasks?: boolean }) {
  const prisma = db as unknown as PrismaService;
  const queue = new Proxy(
    { notifySessionQueued: () => undefined },
    {
      get(target, prop) {
        if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
        return async () => null;
      },
    },
  ) as unknown as QueueService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const sessions = new SessionsService(prisma, queue, realtime);
  const tasks = new TasksService(prisma, sessions, realtime);
  const api = new RunnerApiController(
    prisma,
    queue,
    realtime,
    {} as never,
    {} as never,
    {} as never,
    { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
    undefined,
    undefined,
    opts?.withTasks ? tasks : undefined,
    undefined,
    sessions,
  );
  const reaper = new ReaperService(
    prisma, realtime, undefined, undefined, undefined, undefined, { get: () => sessions } as never,
  );
  return { api, sessions, tasks, reaper };
}

async function seedBase(db: PrismaClient, label: string) {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const creatorId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@creator-fail.invalid`, name: label, passwordHash: 'x' },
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
      maxConcurrent: 8,
      lastHeartbeatAt: new Date(),
    },
  });
  await db.workspace.create({
    data: { id: workspaceId, ownerId, runnerId, name: `${label}-ws`, enabled: true },
  });
  await db.session.create({
    data: fixtureFacts({
      id: creatorId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runnerId,
      title: 'creator session',
      prompt: 'dispatch work',
      provider: 'claude',
      status: SharedRunStatus.AWAITING_INPUT,
      dispatchOrigin: SessionDispatchOrigin.USER,
    }),
  });
  return { ownerId, runnerId, workspaceId, creatorId };
}

async function seedStandaloneRun(
  db: PrismaClient,
  base: { ownerId: string; runnerId: string; workspaceId: string; creatorId: string },
  opts: {
    title: string;
    criterion: 'EXECUTABLE' | 'EVIDENCE_JUDGMENT' | 'OWNER_CONFIRMED';
    command?: string;
    expectedExitCode?: number;
    taskStatus?: TaskStatus;
    projectId?: string | null;
    sessionStatus?: SharedRunStatus;
    sourceState?: 'LEGACY' | 'PINNED';
    sourceRef?: string;
    sourceBaseSha?: string;
    extraSession?: Record<string, unknown>;
  },
) {
  const taskId = randomUUID();
  const runId = randomUUID();
  const turnId = randomUUID();
  await db.task.create({
    data: {
      id: taskId,
      ownerId: base.ownerId,
      creatorType: CreatorType.USER,
      creatorId: base.ownerId,
      creatorSessionId: base.creatorId,
      assigneeId: base.workspaceId,
      projectId: opts.projectId ?? null,
      title: opts.title,
      status: opts.taskStatus ?? TaskStatus.OPEN,
      completionCriterion: opts.criterion,
      acceptanceCriteria: opts.criterion === 'EVIDENCE_JUDGMENT' ? 'tests pass' : null,
      acceptanceCommand: opts.command ?? null,
      acceptanceExpectedExitCode: opts.expectedExitCode ?? null,
    },
  });
  await db.session.create({
    data: {
      ...fixtureFacts({
        id: runId,
        ownerId: base.ownerId,
        creatorId: base.ownerId,
        workspaceId: base.workspaceId,
        assignedRunnerId: base.runnerId,
        taskId,
        title: `Task: ${opts.title}`,
        prompt: 'do the task',
        engine: 'kimi',
        provider: 'kimi',
        model: 'kimi-code/k3',
        status: opts.sessionStatus ?? SharedRunStatus.RUNNING,
        dispatchOrigin: SessionDispatchOrigin.USER,
        startsTaskWork: true,
        runSource: SessionRunSource.MANUAL,
        numTurns: 1,
      }),
      ...(opts.sourceState === 'PINNED' ? {
        sourceState: 'PINNED',
        sourceKind: 'PROJECT_UPSTREAM',
        sourceCodebaseId: randomUUID(),
        sourceRepoUrl: 'https://github.com/example/dispatch-refusal',
        sourceRef: opts.sourceRef ?? 'refs/heads/main',
        sourceRefAuthority: 'REMOTE',
        sourceConfigRevision: 0n,
        sourceBaseSha: opts.sourceBaseSha ?? 'a'.repeat(40),
        sourceResolvedAt: new Date(),
        sourceRequiredContains: [],
      } : {}),
      ...(opts.extraSession ?? {}),
    } as never,
  });
  await db.conversationTurn.create({
    data: {
      id: turnId,
      sessionId: runId,
      seq: 1,
      clientTurnId: `run-${runId}`,
      kind: 'message',
      content: 'do the task',
      status: 'IN_FLIGHT',
      deliveredAt: new Date(),
    },
  });
  if (opts.criterion === 'EXECUTABLE') {
    await db.runEvent.create({
      data: {
        sessionId: runId,
        seq: 1000,
        type: RunEventType.ASSISTANT,
        payload: { text: 'the work is done' },
        turnId,
      },
    });
  }
  return { taskId, runId, turnId };
}

async function dequeueAcceptance(api: RunnerApiController, runId: string, runnerId: string) {
  const next = await (api as unknown as {
    dequeueTurn: (
      sessionId: string,
      runnerId: string,
      leaseGeneration: string | null,
    ) => Promise<{ turnId: string; kind: string; content?: string; taskAcceptance?: boolean } | null>;
  }).dequeueTurn(runId, runnerId, null);
  assert.ok(next);
  assert.equal(next.kind, 'shell');
  assert.equal(next.taskAcceptance, true);
  return next;
}

suite('ACCEPTANCE_FAILED and ACCEPTANCE_UNAVAILABLE notify creator once via turnComplete', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);

  const base = await seedBase(db, 'acc');
  const { api } = makeStack(db);

  // 1. ACCEPTANCE_FAILED
  const failed = await seedStandaloneRun(db, base, {
    title: 'Go check fails',
    criterion: 'EXECUTABLE',
    command: 'echo "bash: line 1: go: command not found" >&2; exit 1',
    expectedExitCode: 0,
  });
  await api.turnComplete({ id: base.runnerId }, failed.runId, {
    turnId: failed.turnId,
    status: SharedRunStatus.SUCCEEDED,
    result: 'done',
  });
  const accTurn = await dequeueAcceptance(api, failed.runId, base.runnerId);
  const shell = spawnSync('bash', ['-lc', accTurn.content!], { encoding: 'utf8' });
  assert.equal(shell.status, 1);

  const completeFailed = () => api.turnComplete({ id: base.runnerId }, failed.runId, {
    turnId: accTurn.turnId,
    status: SharedRunStatus.SUCCEEDED,
    subtype: 'shell',
    shellExitCode: shell.status!,
    shellOutput: `${shell.stdout}${shell.stderr}`,
  });
  await completeFailed();
  await completeFailed(); // replayed completion must not double-send

  const failedTurns = await db.conversationTurn.findMany({
    where: { sessionId: base.creatorId, clientTurnId: { startsWith: `${TASK_FAILURE_TURN_KEY_PREFIX}acceptance:` } },
  });
  assert.equal(failedTurns.length, 1);
  assert.match(failedTurns[0].content ?? '', /kind="ACCEPTANCE_FAILED"/);
  assert.match(failedTurns[0].content ?? '', /exited 1; the task expects 0/);
  assert.match(failedTurns[0].content ?? '', /go: command not found/);
  assert.equal(
    await db.conversationTurn.count({
      where: { sessionId: failed.runId, clientTurnId: { startsWith: TASK_FAILURE_TURN_KEY_PREFIX } },
    }),
    0,
    'run session is never handed its own failure',
  );

  // 2. ACCEPTANCE_UNAVAILABLE (task stays OPEN, creator still notified)
  const unavail = await seedStandaloneRun(db, base, {
    title: 'Check unavailable',
    criterion: 'EXECUTABLE',
    command: 'exit 0',
    expectedExitCode: 0,
  });
  await api.turnComplete({ id: base.runnerId }, unavail.runId, {
    turnId: unavail.turnId,
    status: SharedRunStatus.SUCCEEDED,
    result: 'done',
  });
  const unavailTurn = await dequeueAcceptance(api, unavail.runId, base.runnerId);
  await api.turnComplete({ id: base.runnerId }, unavail.runId, {
    turnId: unavailTurn.turnId,
    status: SharedRunStatus.FAILED,
    subtype: 'shell',
    result: 'runner crashed mid-check',
  });
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: unavail.taskId } })).status, TaskStatus.OPEN);
  const unavailTurns = await db.conversationTurn.findMany({
    where: { sessionId: base.creatorId, clientTurnId: { startsWith: `${TASK_FAILURE_TURN_KEY_PREFIX}acceptance-unavailable:` } },
  });
  assert.equal(unavailTurns.length, 1);
  assert.match(unavailTurns[0].content ?? '', /kind="ACCEPTANCE_UNAVAILABLE".*task-status="OPEN"/);
  assert.match(unavailTurns[0].content ?? '', /runner crashed mid-check/);
});

suite('RUN_FAILED on an OPEN EVIDENCE_JUDGMENT task notifies creator through finalize and reaper, and ignores project tasks', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);

  const base = await seedBase(db, 'runfail');
  const { api, reaper } = makeStack(db);

  // 1. Exact 6Zyp6AD5 incident shape: turn-1 provider.overloaded, EVIDENCE_JUDGMENT, task stays OPEN.
  const incident = await seedStandaloneRun(db, base, {
    title: 'Fix plan-usage sheet',
    criterion: 'EVIDENCE_JUDGMENT',
    taskStatus: TaskStatus.OPEN,
  });
  await api.turnComplete({ id: base.runnerId }, incident.runId, {
    turnId: incident.turnId,
    status: SharedRunStatus.FAILED,
    result: 'session/prompt: The engine is currently overloaded ({"code":"provider.overloaded"})',
  });
  await api.finalize({ id: base.runnerId }, incident.runId, {
    status: SharedRunStatus.FAILED,
    error: 'session/prompt: The engine is currently overloaded ({"code":"provider.overloaded"})',
  });
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: incident.taskId } })).status, TaskStatus.OPEN);
  const runTurns = await db.conversationTurn.findMany({
    where: { sessionId: base.creatorId, clientTurnId: `${TASK_FAILURE_TURN_KEY_PREFIX}run:${incident.runId}` },
  });
  assert.equal(runTurns.length, 1, 'creator notified exactly once across turnComplete + finalize');
  assert.match(runTurns[0].content ?? '', /kind="RUN_FAILED".*task-status="OPEN"/);
  assert.match(runTurns[0].content ?? '', /provider\.overloaded/);
  assert.match(runTurns[0].content ?? '', /kimi \/ kimi \/ kimi-code\/k3/);

  // 2. Reaper forceFinalize on an OPEN standalone task notifies creator.
  const reaped = await seedStandaloneRun(db, base, {
    title: 'Reaped standalone run',
    criterion: 'EVIDENCE_JUDGMENT',
    taskStatus: TaskStatus.OPEN,
  });
  await (reaper as unknown as {
    forceFinalize(
      sessionId: string,
      runnerId: string | null,
      taskId: string | null,
      reason: string,
      opts?: Record<string, unknown>,
    ): Promise<void>;
  }).forceFinalize(reaped.runId, base.runnerId, reaped.taskId, 'turn lease expired', {
    status: SharedRunStatus.FAILED,
    resetTaskTo: TaskStatus.FAILED,
    taskFailure: 'REAPED_API_ERROR',
    failureDetail: 'turn lease expired',
    carryingTurn: { outcome: 'FAILED', orLatest: true },
  });
  const reapedTurns = await db.conversationTurn.findMany({
    where: { sessionId: base.creatorId, clientTurnId: `${TASK_FAILURE_TURN_KEY_PREFIX}run:${reaped.runId}` },
  });
  assert.equal(reapedTurns.length, 1);
  assert.match(reapedTurns[0].content ?? '', /kind="RUN_FAILED".*task-status="OPEN"/);
  assert.match(reapedTurns[0].content ?? '', /turn lease expired/);

  // 3. Project-bound task does NOT emit task-failure:v1: to creatorSessionId.
  const projectId = randomUUID();
  await db.project.create({
    data: { id: projectId, ownerId: base.ownerId, title: 'proj', goal: 'd' },
  });
  const inProject = await seedStandaloneRun(db, base, {
    title: 'Project task',
    criterion: 'EVIDENCE_JUDGMENT',
    projectId,
  });
  await api.finalize({ id: base.runnerId }, inProject.runId, {
    status: SharedRunStatus.FAILED,
    error: 'project run failed',
  });
  assert.equal(
    await db.conversationTurn.count({
      where: { sessionId: base.creatorId, clientTurnId: `${TASK_FAILURE_TURN_KEY_PREFIX}run:${inProject.runId}` },
    }),
    0,
  );
});

suite('DISPATCH_REFUSED, TASK_MARKED_FAILED, and replaceRefusedRun suppression', async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);

  const base = await seedBase(db, 'other');
  const { api, tasks } = makeStack(db, { withTasks: true });

  // 1. DISPATCH_REFUSED via finalize
  const refused = await seedStandaloneRun(db, base, {
    title: 'Bad checkout ref',
    criterion: 'EVIDENCE_JUDGMENT',
    sourceState: 'PINNED',
    sourceRef: 'refs/heads/missing',
    sourceBaseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });
  await api.finalize({ id: base.runnerId }, refused.runId, {
    status: SharedRunStatus.FAILED,
    error: 'BASE_REF_NOT_FOUND: refs/heads/missing was not found on origin',
  });
  const refusalTurns = await db.conversationTurn.findMany({
    where: { sessionId: base.creatorId, clientTurnId: `${TASK_FAILURE_TURN_KEY_PREFIX}refusal:${refused.runId}` },
  });
  assert.equal(refusalTurns.length, 1);
  assert.match(refusalTurns[0].content ?? '', /kind="DISPATCH_REFUSED"/);
  assert.match(refusalTurns[0].content ?? '', /BASE_REF_NOT_FOUND/);
  assert.equal(
    await db.conversationTurn.count({
      where: { sessionId: base.creatorId, clientTurnId: `${TASK_FAILURE_TURN_KEY_PREFIX}run:${refused.runId}` },
    }),
    0,
    'DISPATCH_REFUSED does not also send RUN_FAILED',
  );

  // 2. TASK_MARKED_FAILED via TasksService.update (work session notifies; creator/owner does not)
  const marked = await seedStandaloneRun(db, base, {
    title: 'Agent gave up',
    criterion: 'EVIDENCE_JUDGMENT',
    sessionStatus: SharedRunStatus.AWAITING_INPUT,
  });
  await db.taskComment.create({
    data: {
      taskId: marked.taskId,
      authorType: CreatorType.AGENT,
      authorId: base.workspaceId,
      body: 'Cannot proceed: missing API credentials in workspace.',
    },
  });
  await tasks.update(base.ownerId, marked.taskId, { status: SharedTaskStatus.FAILED }, marked.runId);
  const markedTurns = await db.conversationTurn.findMany({
    where: {
      sessionId: base.creatorId,
      clientTurnId: { startsWith: `${TASK_FAILURE_TURN_KEY_PREFIX}status:${marked.taskId}:${marked.runId}:` },
    },
  });
  assert.equal(markedTurns.length, 1);
  assert.match(markedTurns[0].content ?? '', /kind="TASK_MARKED_FAILED"/);
  assert.match(markedTurns[0].content ?? '', /missing API credentials/);

  // Creator marking its own task FAILED does NOT self-notify.
  const selfMarked = await seedStandaloneRun(db, base, {
    title: 'Creator marked failed',
    criterion: 'EVIDENCE_JUDGMENT',
    sessionStatus: SharedRunStatus.AWAITING_INPUT,
  });
  await tasks.update(base.ownerId, selfMarked.taskId, { status: SharedTaskStatus.FAILED }, base.creatorId);
  assert.equal(
    await db.conversationTurn.count({
      where: {
        sessionId: base.creatorId,
        clientTurnId: { startsWith: `${TASK_FAILURE_TURN_KEY_PREFIX}status:${selfMarked.taskId}:` },
      },
    }),
    0,
  );

  // 3. replaceRefusedRun suppression: if replacement succeeds, creator is NOT woken; if declined, creator IS woken.
  const replaced = await seedStandaloneRun(db, base, {
    title: 'Replaced refused run',
    criterion: 'EVIDENCE_JUDGMENT',
    extraSession: {
      failureKind: 'CAPACITY',
      accountHealthEffect: 'SUSPECT',
      admissionFailure: true,
    },
  });
  const stubTasks = {
    replaceRefusedRun: async (sid: string) => (sid === replaced.runId ? { ok: true, sessionId: randomUUID() } : null),
    deliverTaskExceptionsAfterCommit: async () => undefined,
  };
  (api as unknown as { tasks: typeof stubTasks }).tasks = stubTasks;
  await api.finalize({ id: base.runnerId }, replaced.runId, {
    status: SharedRunStatus.FAILED,
    error: 'model at capacity',
  });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(
    await db.conversationTurn.count({
      where: { sessionId: base.creatorId, clientTurnId: `${TASK_FAILURE_TURN_KEY_PREFIX}run:${replaced.runId}` },
    }),
    0,
    'creator is not woken when replaceRefusedRun succeeds',
  );

  const notReplaced = await seedStandaloneRun(db, base, {
    title: 'Replacement declined',
    criterion: 'EVIDENCE_JUDGMENT',
    extraSession: {
      failureKind: 'CAPACITY',
      accountHealthEffect: 'SUSPECT',
      admissionFailure: true,
    },
  });
  await api.finalize({ id: base.runnerId }, notReplaced.runId, {
    status: SharedRunStatus.FAILED,
    error: 'model at capacity',
  });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(
    await db.conversationTurn.count({
      where: { sessionId: base.creatorId, clientTurnId: `${TASK_FAILURE_TURN_KEY_PREFIX}run:${notReplaced.runId}` },
    }),
    1,
    'creator IS woken when replaceRefusedRun declines',
  );
});
