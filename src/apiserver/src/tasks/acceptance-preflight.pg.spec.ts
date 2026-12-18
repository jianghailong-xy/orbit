/**
 * Acceptance tool preflight (tasks/acceptance-preflight.ts, runner-go/acceptance_preflight.go), against the real
 * application schema.
 *
 * The runner a task run is assigned to looks up its acceptance command's programs before the engine fetches the first
 * turn, and reports the missing ones to POST /runner/sessions/:id/acceptance-preflight. This proves what the report
 * does on the control plane:
 *
 *   1. The run's opening message, handed out after the report, carries the warning after the brief: the run reads it
 *      before its first turn. The turn is handed out as usual and nothing about the task or the session changes: a
 *      warning, not a stop.
 *   2. Outside a project the session that filed the task is told, and the owner reads a comment on the task. A second
 *      report of the same run changes nothing.
 *   3. In a project the conversation coordinating it is told.
 *   4. A run that reported nothing, or a task with no acceptance command, gets nothing.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/tasks/acceptance-preflight.pg.spec.ts
 */

import assert from 'node:assert/strict';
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
import { RunStatus as SharedRunStatus } from '@orbit/shared';
import { Client } from 'pg';
import { verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { SessionsService } from '../sessions/sessions.service';
import { ACCEPTANCE_PREFLIGHT_TURN_KEY_PREFIX } from '../sessions/watch-turn-key';
import '../test-support/dequeue-under-lease';
import { fixtureFacts } from '../test-support/session-word';
import { acceptancePreflightMarker } from './acceptance-preflight';

const URL = process.env.COORDINATOR_PG_URL;
const suite = URL ? test : test.skip;

const COMMAND = 'cd x && env A=1 pnpm test';

async function empty(client: Client): Promise<void> {
  await verifyCoordinatorPgIdentity(client);
  await client.query(`
    TRUNCATE "task", "session", "workspace", "runner", "project_runtime", "project", "user"
    RESTART IDENTITY CASCADE
  `);
}

function makeStack(db: PrismaClient) {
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
  const api = new RunnerApiController(
    prisma,
    queue,
    realtime,
    {} as never,
    {} as never,
    { expand: async (_ownerId: string, content?: string) => content } as never,
    { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    sessions,
  );
  return { api, sessions };
}

interface Base {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
  creatorId: string;
}

async function seedBase(db: PrismaClient, label: string): Promise<Base> {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const creatorId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@preflight.invalid`, name: label, passwordHash: 'x' },
  });
  await db.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: 'long-mac-mini',
      tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE,
      capabilities: [],
      capabilitiesReportedAt: new Date(),
      maxConcurrent: 8,
      lastHeartbeatAt: new Date(),
    },
  });
  await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: `${label}-ws`, enabled: true } });
  await db.session.create({
    data: fixtureFacts({
      id: creatorId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runnerId,
      title: 'filing session',
      prompt: 'dispatch work',
      provider: 'claude',
      status: SharedRunStatus.AWAITING_INPUT,
      dispatchOrigin: SessionDispatchOrigin.USER,
    }),
  });
  return { ownerId, runnerId, workspaceId, creatorId };
}

/** A task run just claimed: RUNNING, no turn taken yet, its opening brief queued. */
async function seedRun(db: PrismaClient, base: Base, opts: { command?: string | null; projectId?: string } = {}) {
  const taskId = randomUUID();
  const runId = randomUUID();
  const command = opts.command === undefined ? COMMAND : opts.command;
  await db.task.create({
    data: {
      id: taskId,
      ownerId: base.ownerId,
      creatorType: CreatorType.USER,
      creatorId: base.ownerId,
      creatorSessionId: base.creatorId,
      assigneeId: base.workspaceId,
      projectId: opts.projectId ?? null,
      title: 'Sync main',
      status: TaskStatus.OPEN,
      completionCriterion: command ? 'EXECUTABLE' : 'EVIDENCE_JUDGMENT',
      acceptanceCriteria: command ? null : 'tests pass',
      acceptanceCommand: command,
      acceptanceExpectedExitCode: command ? 0 : null,
    },
  });
  await db.session.create({
    data: fixtureFacts({
      id: runId,
      ownerId: base.ownerId,
      creatorId: base.ownerId,
      workspaceId: base.workspaceId,
      assignedRunnerId: base.runnerId,
      taskId,
      title: 'Task: Sync main',
      prompt: 'do the task',
      provider: 'claude',
      status: SharedRunStatus.RUNNING,
      dispatchOrigin: SessionDispatchOrigin.USER,
      startsTaskWork: true,
      runSource: SessionRunSource.MANUAL,
      numTurns: 0,
    }) as never,
  });
  await db.conversationTurn.create({
    data: {
      sessionId: runId,
      seq: 1,
      clientTurnId: SessionsService.initialTurnClientId(runId),
      kind: 'message',
      content: 'do the task',
      status: 'PENDING',
    },
  });
  return { taskId, runId };
}

function take(api: RunnerApiController, runId: string, runnerId: string) {
  return (api as unknown as {
    dequeueTurn: (
      sessionId: string,
      runnerId: string,
      leaseGeneration: string | null,
    ) => Promise<{ turnId: string; kind: string; content?: string } | null>;
  }).dequeueTurn(runId, runnerId, null);
}

async function runStatus(db: PrismaClient, runId: string, taskId: string) {
  const task = await db.task.findUniqueOrThrow({ where: { id: taskId }, select: { status: true } });
  const session = await db.session.findUniqueOrThrow({ where: { id: runId }, select: { error: true, completedAt: true } });
  return { task: task.status, error: session.error, completedAt: session.completedAt };
}

suite('acceptance tool preflight', async (t) => {
  const admin = new Client({ connectionString: URL });
  await admin.connect();
  const db = prismaClientFor(URL!);
  await db.$connect();
  await empty(admin);
  const { api } = makeStack(db);

  try {
    await t.test('a missing tool reaches the run with its opening message, and the run goes ahead', async () => {
      const base = await seedBase(db, 'standalone');
      const run = await seedRun(db, base);
      const runner = { id: base.runnerId, ownerId: base.ownerId };

      const receipt = await api.acceptancePreflight(runner, run.runId, { missing: ['pnpm'] });
      assert.deepEqual(receipt, { outcome: 'WARNED' });

      // Not blocked: the opening turn is handed out as it would have been, with the warning after the brief.
      const first = await take(api, run.runId, base.runnerId);
      assert.ok(first, 'the opening turn is handed out');
      assert.equal(first.kind, 'message');
      assert.ok(first.content?.startsWith('do the task'), first.content);
      assert.match(first.content!, /<orbit-acceptance-preflight>/);
      assert.match(first.content!, /`pnpm`/);
      // The stored turn keeps the brief as written: the warning is the control plane's note.
      const stored = await db.conversationTurn.findFirstOrThrow({
        where: { sessionId: run.runId, seq: 1 },
        select: { content: true, status: true },
      });
      assert.equal(stored.content, 'do the task');
      assert.equal(stored.status, 'IN_FLIGHT');
      assert.deepEqual(await runStatus(db, run.runId, run.taskId), { task: TaskStatus.OPEN, error: null, completedAt: null });

      // The owner reads it on the task; the session that filed the task is told.
      const comments = await db.taskComment.findMany({ where: { taskId: run.taskId }, select: { body: true } });
      assert.equal(comments.length, 1);
      assert.ok(comments[0].body.startsWith(acceptancePreflightMarker(run.runId)));
      assert.match(comments[0].body, /`pnpm`/);
      assert.match(comments[0].body, /long-mac-mini/);
      assert.match(comments[0].body, /cd x && env A=1 pnpm test/);
      const told = await db.conversationTurn.findMany({
        where: { sessionId: base.creatorId, clientTurnId: { startsWith: ACCEPTANCE_PREFLIGHT_TURN_KEY_PREFIX } },
        select: { clientTurnId: true, content: true },
      });
      assert.equal(told.length, 1);
      assert.equal(told[0].clientTurnId, `${ACCEPTANCE_PREFLIGHT_TURN_KEY_PREFIX}${run.runId}`);
      assert.match(told[0].content ?? '', /`pnpm`/);
      // The run itself is not sent a turn of its own.
      assert.equal(await db.conversationTurn.count({ where: { sessionId: run.runId } }), 1);

      // A second report of the same run changes nothing.
      assert.deepEqual(await api.acceptancePreflight(runner, run.runId, { missing: ['pnpm'] }), { outcome: 'ALREADY_WARNED' });
      assert.equal(await db.taskComment.count({ where: { taskId: run.taskId } }), 1);
      assert.equal(await db.conversationTurn.count({
        where: { sessionId: base.creatorId, clientTurnId: { startsWith: ACCEPTANCE_PREFLIGHT_TURN_KEY_PREFIX } },
      }), 1);
    });

    await t.test('in a project the coordinating conversation is told', async () => {
      const base = await seedBase(db, 'project');
      const coordinatorId = randomUUID();
      await db.session.create({
        data: fixtureFacts({
          id: coordinatorId,
          ownerId: base.ownerId,
          creatorId: base.ownerId,
          workspaceId: base.workspaceId,
          assignedRunnerId: base.runnerId,
          title: 'coordinator',
          prompt: 'coordinate',
          provider: 'claude',
          status: SharedRunStatus.AWAITING_INPUT,
          dispatchOrigin: SessionDispatchOrigin.USER,
        }),
      });
      const projectId = randomUUID();
      await db.project.create({
        data: { id: projectId, ownerId: base.ownerId, title: 'Harness fixes', goal: 'fix', coordinatorSessionId: coordinatorId },
      });
      const run = await seedRun(db, base, { projectId });
      const receipt = await api.acceptancePreflight({ id: base.runnerId, ownerId: base.ownerId }, run.runId, { missing: ['pnpm', 'go'] });
      assert.deepEqual(receipt, { outcome: 'WARNED' });
      const told = await db.conversationTurn.findMany({
        where: { sessionId: coordinatorId, clientTurnId: `${ACCEPTANCE_PREFLIGHT_TURN_KEY_PREFIX}${run.runId}` },
        select: { content: true },
      });
      assert.equal(told.length, 1);
      assert.match(told[0].content ?? '', /`pnpm`, `go`/);
      assert.match(told[0].content ?? '', /Sync main/);
      // The session that filed the task is not the coordinator here, and is not told.
      assert.equal(await db.conversationTurn.count({
        where: { sessionId: base.creatorId, clientTurnId: { startsWith: ACCEPTANCE_PREFLIGHT_TURN_KEY_PREFIX } },
      }), 0);
      const first = await take(api, run.runId, base.runnerId);
      assert.match(first?.content ?? '', /`pnpm`, `go`/);
    });

    await t.test('a run that reported nothing, or a task with no command, gets nothing', async () => {
      const base = await seedBase(db, 'quiet');
      const quiet = await seedRun(db, base);
      const first = await take(api, quiet.runId, base.runnerId);
      assert.equal(first?.content, 'do the task');

      const noCommand = await seedRun(db, base, { command: null });
      const receipt = await api.acceptancePreflight({ id: base.runnerId, ownerId: base.ownerId }, noCommand.runId, { missing: ['pnpm'] });
      assert.deepEqual(receipt, { outcome: 'IGNORED' });
      assert.equal(await db.taskComment.count({ where: { taskId: noCommand.taskId } }), 0);
      const opening = await take(api, noCommand.runId, base.runnerId);
      assert.equal(opening?.content, 'do the task');
    });
  } finally {
    await empty(admin).catch(() => undefined);
    await db.$disconnect();
    await admin.end();
  }
});
