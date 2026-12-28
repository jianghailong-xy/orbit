/**
 * EXECUTABLE acceptance waits until the run has no pending work (acceptance plan T5).
 *
 * A run that answered "waiting for the install to finish" had its check run at once, on a machine where the
 * install had not finished (exit 127, 2026-12-17). Now an answered turn queues no round while something will
 * still wake the session (`hasPendingWakeSource`), and the round is queued exactly once when the last wait ends:
 *
 *   1. with a bg_run job running, an answered turn queues no acceptance;
 *   2. when that job ends without waking anyone, the ingest that saw it end queues the round, once, however
 *      often the end is reported; and when the job's end wakes a turn instead, that turn's completion queues
 *      it, and the ingest of the end queues nothing beside it;
 *   3. with no waits, the answered turn queues the round in its own completion, as before.
 *
 * And the ends of a wait that open no turn, each queueing the round exactly once and nothing on a repeat:
 *
 *   * the runner heartbeat's corrective set takes the last job off the session (runners/runner-executing-sets.ts);
 *   * the last watch the run set expires, or is cancelled, and the sweep (AcceptanceAfterWaitSweep) finds it;
 *   * the last wake-up the run scheduled is cancelled, and the sweep finds it — and while either is still live the
 *     sweep queues nothing;
 *   * the last watch is cancelled more than seven days after the run's last answer, or, once renewed, later than the
 *     longest TTL after it, and the sweep still finds it — but not a run last answered longer ago with no recent watch;
 *   * more waiting sessions than one sweep looks at do not keep the sweep from the owed ones after them.
 *
 * Driven through the real runner doors — `events`, `turnComplete`, `dequeueTurn` — against PostgreSQL.
 *
 * Destructive: it truncates. COORDINATOR_PG_URL must name the disposable database accepted by the
 * coordinator PG safety guard, with all migrations applied.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/tasks/task-acceptance-waits-for-pending-work.pg.spec.ts
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PrismaClient, RunnerStatus, SessionDispatchOrigin, TaskStatus } from '@prisma/client';
import { RunEventType, RunStatus, WATCH_LIMITS } from '@orbit/shared';
import { Client } from 'pg';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { SessionsService } from '../sessions/sessions.service';
import { AcceptanceAfterWaitSweep } from './acceptance-after-wait';
import { TASK_ACCEPTANCE_CLIENT_TURN_PREFIX } from './executable-acceptance-round';
import { TasksService } from './tasks.service';
import { WatchesService } from '../watches/watches.service';
import '../test-support/dequeue-under-lease';

const URL = process.env.COORDINATOR_PG_URL;
const suite = URL ? test : test.skip;

const JOB = 'bgj_7a1c0e5d9b2f';

/** A collaborator whose every method answers nothing: the broadcasts a completion, an enqueue and an ingest fire. */
const silent = (): unknown =>
  new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) });

interface Fixture {
  ownerId: string;
  runnerId: string;
  taskId: string;
  sessionId: string;
  messageTurnId: string;
}

interface Door {
  api: RunnerApiController;
  sessions: SessionsService;
}

function door(db: PrismaClient): Door {
  const queue = { notifySessionQueued: () => undefined };
  const realtime = silent();
  const sessions = new SessionsService(db as never, queue as never, realtime as never);
  const api = new RunnerApiController(
    db as never,
    queue as never,
    realtime as never,
    silent() as never,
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

async function empty(client: Client): Promise<void> {
  await verifyCoordinatorPgIdentity(client);
  await client.query(`
    TRUNCATE "task", "session", "workspace", "runner", "project_runtime", "project", "user"
    RESTART IDENTITY CASCADE
  `);
}

/** A task with `true` as its EXECUTABLE check, and its run one message turn in, delivered and replied to. */
async function fixture(db: PrismaClient, label: string, sessionId: string = randomUUID()): Promise<Fixture> {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const messageTurnId = randomUUID();
  await db.user.create({ data: { id: ownerId, email: `${label}-${ownerId}@t5.invalid`, name: label, passwordHash: 'x' } });
  await db.runner.create({ data: { id: runnerId, ownerId, name: `${label}-runner`, tokenHash: 'x', status: RunnerStatus.ONLINE } });
  await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true } });
  const projectId = randomUUID();
  await db.project.create({ data: { id: projectId, ownerId, title: `${label}-project` } });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  const tasks = new TasksService(
    db as never,
    { create: () => { throw new Error('this fixture never dispatches through TasksService'); } } as never,
    silent() as never,
  );
  const task = await tasks.create(ownerId, {
    title: label,
    assigneeId: workspaceId,
    projectId,
    acceptanceCommand: 'true',
    acceptanceExpectedExitCode: 0,
  });
  await db.session.create({
    data: {
      id: sessionId,
      ownerId,
      creatorId: ownerId,
      taskId: task.id,
      workspaceId,
      assignedRunnerId: runnerId,
      title: label,
      prompt: label,
      provider: 'claude',
      turnState: 'IN_FLIGHT',
      dispatchOrigin: SessionDispatchOrigin.USER,
      startsTaskWork: true,
      numTurns: 1,
    },
  });
  await db.conversationTurn.create({
    data: {
      id: messageTurnId,
      sessionId,
      seq: 1,
      clientTurnId: `message:${messageTurnId}`,
      kind: 'message',
      content: 'execute the task',
      status: 'IN_FLIGHT',
      deliveredAt: new Date(),
    },
  });
  await replied(db, sessionId, messageTurnId);
  return { ownerId, runnerId, taskId: task.id, sessionId, messageTurnId };
}

let replySeq = 1000;
/** The engine's reply under a turn: what makes its completion ANSWERED rather than put back in the queue. */
async function replied(db: PrismaClient, sessionId: string, turnId: string): Promise<void> {
  replySeq += 1;
  await db.runEvent.create({
    data: { sessionId, seq: replySeq, type: RunEventType.ASSISTANT, payload: { text: 'waiting for the build' }, turnId },
  });
}

let eventSeq = 0;
/** The job's `background_task` report, as runner-go's bg_run sends it: `running` at launch, `completed` at its end. */
async function reportJob(api: RunnerApiController, f: Fixture, status: 'running' | 'completed'): Promise<void> {
  eventSeq += 1;
  await api.events({ id: f.runnerId }, f.sessionId, {
    events: [{
      seq: eventSeq,
      type: RunEventType.BACKGROUND_TASK,
      ts: new Date().toISOString(),
      payload: {
        shellId: JOB,
        toolUseId: JOB,
        status,
        kind: 'job',
        command: 'npm install',
        outputPath: `/root/.orbit/runs/t5/${JOB}.output`,
        ...(status === 'completed' ? { summary: 'Background job completed (exit code 0)', exitCode: 0 } : {}),
      },
    }],
  } as never);
}

async function complete(api: RunnerApiController, f: Fixture, turnId: string) {
  return api.turnComplete({ id: f.runnerId }, f.sessionId, { turnId, status: RunStatus.SUCCEEDED });
}

/** Every acceptance round queued in the session, in order. */
async function rounds(db: PrismaClient, sessionId: string) {
  return db.conversationTurn.findMany({
    where: { sessionId, clientTurnId: { startsWith: TASK_ACCEPTANCE_CLIENT_TURN_PREFIX } },
    orderBy: { seq: 'asc' },
    select: { clientTurnId: true, kind: true, content: true, status: true },
  });
}

/**
 * The queue's claim, which is not this spec's subject: a parked session that has a turn queued is QUEUED, and the
 * runner is handed that turn only once a claim has moved it to IN_FLIGHT (dequeueTurn's own rule).
 */
async function claimed(db: PrismaClient, sessionId: string): Promise<void> {
  const session = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { turnState: true } });
  assert.equal(session.turnState, 'QUEUED');
  await db.session.update({ where: { id: sessionId }, data: { turnState: 'IN_FLIGHT' } });
}

async function runningJobs(db: PrismaClient, sessionId: string): Promise<string[]> {
  return (await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { runningBgJobs: true } })).runningBgJobs;
}

async function connect(t: test.TestContext): Promise<PrismaClient> {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  const db = prismaClientFor(URL!);
  t.after(async () => {
    await db.$disconnect();
    await sql.end();
  });
  await empty(sql);
  return db;
}

suite('(1) with a background job running, an answered turn queues no acceptance', async (t) => {
  const db = await connect(t);
  const { api } = door(db);
  const f = await fixture(db, 'job-running');

  await reportJob(api, f, 'running');
  assert.deepEqual(await runningJobs(db, f.sessionId), [JOB]);
  const answer = await complete(api, f, f.messageTurnId);
  assert.deepEqual(answer, { ok: true, status: RunStatus.AWAITING_INPUT }, 'the run parks: nothing is queued after the turn');
  assert.deepEqual(await rounds(db, f.sessionId), [], 'no acceptance round while the job is running');
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.OPEN);
});

suite('(2) when the last wait ends, acceptance is queued exactly once', async (t) => {
  const db = await connect(t);
  const { api } = door(db);
  const f = await fixture(db, 'job-ends');

  await reportJob(api, f, 'running');
  await complete(api, f, f.messageTurnId);
  assert.deepEqual(await rounds(db, f.sessionId), []);

  // The job ends and wakes nobody: the ingest that saw the end queues the round the completion held back.
  await reportJob(api, f, 'completed');
  assert.deepEqual(await runningJobs(db, f.sessionId), []);
  const queued = await rounds(db, f.sessionId);
  assert.deepEqual(queued, [{
    clientTurnId: `${TASK_ACCEPTANCE_CLIENT_TURN_PREFIX}${f.messageTurnId}:0`,
    kind: 'shell',
    content: 'true',
    status: 'PENDING',
  }], 'one round, keyed on the answered turn as turnComplete keys it');
  const session = await db.session.findUniqueOrThrow({ where: { id: f.sessionId }, select: { turnState: true } });
  assert.equal(session.turnState, 'QUEUED', 'the round is queued for the runner to take');

  // The end reported again — a retried batch, a runner that restarted — queues nothing more.
  await reportJob(api, f, 'completed');
  assert.equal((await rounds(db, f.sessionId)).length, 1);

  // It is the ordinary round: the runner takes it as the task's acceptance and its exit code settles the task.
  await claimed(db, f.sessionId);
  const next = await (api as unknown as {
    dequeueTurn: (sessionId: string, runnerId: string, lease: string | null) => Promise<{ turnId: string; kind: string; taskAcceptance?: boolean } | null>;
  }).dequeueTurn(f.sessionId, f.runnerId, null);
  assert.equal(next?.kind, 'shell');
  assert.equal(next?.taskAcceptance, true);
  await api.turnComplete({ id: f.runnerId }, f.sessionId, {
    turnId: next!.turnId, status: RunStatus.SUCCEEDED, subtype: 'shell', shellExitCode: 0, shellOutput: '',
  } as never);
  assert.equal((await db.task.findUniqueOrThrow({ where: { id: f.taskId } })).status, TaskStatus.DONE);
  assert.equal((await rounds(db, f.sessionId)).length, 1, 'and nothing queues a second one');
});

suite('(2) a job whose end wakes a turn: that turn\'s completion queues the round, and only it', async (t) => {
  const db = await connect(t);
  const { api, sessions } = door(db);
  const f = await fixture(db, 'job-wakes');

  await reportJob(api, f, 'running');
  await complete(api, f, f.messageTurnId);
  assert.deepEqual(await rounds(db, f.sessionId), []);

  // The job's exit wakes the session (bg_run wakeOnExit): a turn is queued for it, and then the end is ingested.
  const wake = await sessions.createTurn(f.ownerId, f.sessionId, { clientTurnId: 'system:bg-wake:t5', content: '', intent: 'NEXT_TURN' });
  await reportJob(api, f, 'completed');
  assert.deepEqual(await runningJobs(db, f.sessionId), []);
  assert.deepEqual(await rounds(db, f.sessionId), [], 'the woken turn runs first: no round beside it');

  await claimed(db, f.sessionId);

  const next = await (api as unknown as {
    dequeueTurn: (sessionId: string, runnerId: string, lease: string | null) => Promise<{ turnId: string; kind: string } | null>;
  }).dequeueTurn(f.sessionId, f.runnerId, null);
  assert.equal(next?.turnId, wake.turnId);
  await replied(db, f.sessionId, wake.turnId);
  await complete(api, f, wake.turnId);
  assert.deepEqual((await rounds(db, f.sessionId)).map((r) => r.clientTurnId), [
    `${TASK_ACCEPTANCE_CLIENT_TURN_PREFIX}${wake.turnId}:0`,
  ], 'exactly one round, queued by the woken turn\'s completion');

  await reportJob(api, f, 'completed');
  assert.equal((await rounds(db, f.sessionId)).length, 1);
});

suite('(3) with no waits, the answered turn queues the round in its own completion, as before', async (t) => {
  const db = await connect(t);
  const { api } = door(db);
  const f = await fixture(db, 'no-waits');

  const answer = await complete(api, f, f.messageTurnId);
  assert.deepEqual(answer, { ok: true, status: RunStatus.RUNNING });
  assert.deepEqual(await rounds(db, f.sessionId), [{
    clientTurnId: `${TASK_ACCEPTANCE_CLIENT_TURN_PREFIX}${f.messageTurnId}:0`,
    kind: 'shell',
    content: 'true',
    status: 'PENDING',
  }]);
});

suite('(2) the heartbeat\'s corrective set takes the last job off: queued once, and a repeat beat queues nothing', async (t) => {
  const db = await connect(t);
  const { api } = door(db);
  const f = await fixture(db, 'beat-empties');

  await reportJob(api, f, 'running');
  await complete(api, f, f.messageTurnId);
  assert.deepEqual(await rounds(db, f.sessionId), []);

  // The beat is matched to the process holding the session's inbox lease.
  const leaseOwner = randomUUID();
  await db.session.update({ where: { id: f.sessionId }, data: { inboxLeaseOwner: leaseOwner } });
  const beat = (api as unknown as {
    recordExecuting: (runnerId: string, leaseOwner: string | null, dto: unknown) => Promise<void>;
  });
  // The job's terminal report was lost; the beat states no jobs, and that is what empties the set.
  await beat.recordExecuting(f.runnerId, leaseOwner, { executing: [{ sessionId: f.sessionId, jobs: [] }] });
  assert.deepEqual(await runningJobs(db, f.sessionId), []);
  assert.deepEqual((await rounds(db, f.sessionId)).map((r) => r.clientTurnId), [
    `${TASK_ACCEPTANCE_CLIENT_TURN_PREFIX}${f.messageTurnId}:0`,
  ]);
  const session = await db.session.findUniqueOrThrow({ where: { id: f.sessionId }, select: { turnState: true } });
  assert.equal(session.turnState, 'QUEUED');

  await beat.recordExecuting(f.runnerId, leaseOwner, { executing: [{ sessionId: f.sessionId, jobs: [] }] });
  await beat.recordExecuting(f.runnerId, leaseOwner, { executing: [{ sessionId: f.sessionId, jobs: [], engineTurnActive: true }] });
  assert.equal((await rounds(db, f.sessionId)).length, 1, 'a repeat beat queues nothing more');
});

/** A RESUME_SESSION watch the run set on itself, as watch_create writes one. */
async function watchOn(db: PrismaClient, f: Fixture): Promise<string> {
  const watch = await db.watch.create({
    data: {
      ownerId: f.ownerId,
      observerType: 'SESSION',
      observerSessionId: f.sessionId,
      predicate: { kind: 'TASK_STATUS' },
      action: 'RESUME_SESSION',
      expiresAt: new Date(Date.now() + 3_600_000),
    },
    select: { id: true },
  });
  return watch.id;
}

for (const ended of ['EXPIRED', 'CANCELLED'] as const) {
  suite(`(2) the last watch ends ${ended} with no turn: the sweep queues the round once, and a repeat sweep nothing`, async (t) => {
    const db = await connect(t);
    const { api, sessions } = door(db);
    const sweep = new AcceptanceAfterWaitSweep(db as never, sessions);
    const f = await fixture(db, `watch-${ended.toLowerCase()}`);

    const watchId = await watchOn(db, f);
    const answer = await complete(api, f, f.messageTurnId);
    assert.deepEqual(answer, { ok: true, status: RunStatus.AWAITING_INPUT });
    assert.deepEqual(await rounds(db, f.sessionId), [], 'no round while the watch is live');
    assert.equal(await sweep.sweep(), 0, 'nor from the sweep while it is live');
    assert.deepEqual(await rounds(db, f.sessionId), []);

    await db.watch.update({ where: { id: watchId }, data: { state: ended } });
    assert.equal(await sweep.sweep(), 1);
    assert.deepEqual((await rounds(db, f.sessionId)).map((r) => r.clientTurnId), [
      `${TASK_ACCEPTANCE_CLIENT_TURN_PREFIX}${f.messageTurnId}:0`,
    ]);
    assert.equal(await sweep.sweep(), 0);
    assert.equal((await rounds(db, f.sessionId)).length, 1, 'a repeat sweep queues nothing more');
  });
}

const LONGEST_TTL_DAYS = WATCH_LIMITS.maxTtlSeconds / 86_400;

/** The run's last answer, and the watch it set before it, moved `days` into the past. */
async function answeredDaysAgo(db: PrismaClient, f: Fixture, watchId: string, days: number): Promise<void> {
  const then = new Date(Date.now() - days * 86_400_000);
  await db.conversationTurn.update({ where: { id: f.messageTurnId }, data: { answeredAt: then } });
  await db.watch.update({ where: { id: watchId }, data: { createdAt: then, updatedAt: then } });
}

suite('(2) a watch cancelled 8 days after the last answer: the sweep queues the round once', async (t) => {
  const db = await connect(t);
  const { api, sessions } = door(db);
  const sweep = new AcceptanceAfterWaitSweep(db as never, sessions);
  const watches = new WatchesService(db as never);
  const f = await fixture(db, 'watch-8-days');

  const watchId = await watchOn(db, f);
  await complete(api, f, f.messageTurnId);
  await answeredDaysAgo(db, f, watchId, 8);
  assert.equal(await sweep.sweep(), 0, 'nothing while the watch is live');

  await watches.cancel(f.ownerId, watchId);
  assert.equal(await sweep.sweep(), 1);
  assert.deepEqual((await rounds(db, f.sessionId)).map((r) => r.clientTurnId), [
    `${TASK_ACCEPTANCE_CLIENT_TURN_PREFIX}${f.messageTurnId}:0`,
  ]);
  assert.equal(await sweep.sweep(), 0);
  assert.equal((await rounds(db, f.sessionId)).length, 1, 'a repeat sweep queues nothing more');
});

suite('(2) a renewed watch cancelled later than the longest TTL after the last answer: the sweep queues the round', async (t) => {
  const db = await connect(t);
  const { api, sessions } = door(db);
  const sweep = new AcceptanceAfterWaitSweep(db as never, sessions);
  const watches = new WatchesService(db as never);
  const f = await fixture(db, 'watch-renewed');

  const watchId = await watchOn(db, f);
  await complete(api, f, f.messageTurnId);
  await answeredDaysAgo(db, f, watchId, LONGEST_TTL_DAYS + 10);
  await watches.update(f.ownerId, watchId, { ttlSeconds: WATCH_LIMITS.maxTtlSeconds });
  assert.equal(await sweep.sweep(), 0, 'nothing while the watch is live');

  await watches.cancel(f.ownerId, watchId);
  assert.equal(await sweep.sweep(), 1);
  assert.equal((await rounds(db, f.sessionId)).length, 1);
});

suite('a run last answered longer ago than the longest wait, with no recent watch, is left alone', async (t) => {
  const db = await connect(t);
  const { api, sessions } = door(db);
  const sweep = new AcceptanceAfterWaitSweep(db as never, sessions);
  const f = await fixture(db, 'long-idle');

  const watchId = await watchOn(db, f);
  await complete(api, f, f.messageTurnId);
  await db.watch.update({ where: { id: watchId }, data: { state: 'CANCELLED' } });
  await answeredDaysAgo(db, f, watchId, LONGEST_TTL_DAYS + 2);
  assert.equal(await sweep.sweep(), 0);
  assert.deepEqual(await rounds(db, f.sessionId), []);
});

suite('(2) the last wake-up is cancelled with no turn: the sweep queues the round once, and a repeat sweep nothing', async (t) => {
  const db = await connect(t);
  const { api, sessions } = door(db);
  const sweep = new AcceptanceAfterWaitSweep(db as never, sessions);
  const f = await fixture(db, 'wakeup-cancelled');

  const wakeup = await db.sessionScheduledWakeup.create({
    data: { sessionId: f.sessionId, delaySeconds: 600, reason: 'check the build again', dueAt: new Date(Date.now() + 600_000) },
    select: { id: true },
  });
  const answer = await complete(api, f, f.messageTurnId);
  assert.deepEqual(answer, { ok: true, status: RunStatus.AWAITING_INPUT });
  assert.deepEqual(await rounds(db, f.sessionId), [], 'no round while the wake-up is pending');
  assert.equal(await sweep.sweep(), 0, 'nor from the sweep while it is pending');

  await db.sessionScheduledWakeup.update({ where: { id: wakeup.id }, data: { state: 'CANCELLED', settledAt: new Date() } });
  assert.equal(await sweep.sweep(), 1);
  assert.deepEqual((await rounds(db, f.sessionId)).map((r) => r.clientTurnId), [
    `${TASK_ACCEPTANCE_CLIENT_TURN_PREFIX}${f.messageTurnId}:0`,
  ]);
  assert.equal(await sweep.sweep(), 0);
  assert.equal((await rounds(db, f.sessionId)).length, 1, 'a repeat sweep queues nothing more');
});

suite('the sweep gets past more waiting sessions than its batch, and comes round to the first again', async (t) => {
  const db = await connect(t);
  const { api, sessions } = door(db);
  const sweep = new AcceptanceAfterWaitSweep(db as never, sessions);
  const batch = 2;

  // Four parked runs that all match the sweep's filter, in id order. Each set a watch, which the filter does not read.
  const parked: Array<Fixture & { watchId: string }> = [];
  for (const n of [1, 2, 3, 4]) {
    const f = await fixture(db, `parked-${n}`, `00000000-0000-4000-8000-00000000000${n}`);
    const watchId = await watchOn(db, f);
    await complete(api, f, f.messageTurnId);
    parked.push({ ...f, watchId });
  }
  const [first, , , last] = parked;
  const end = (watchId: string) => db.watch.update({ where: { id: watchId }, data: { state: 'EXPIRED' } });
  const roundCounts = () => Promise.all(parked.map(async (f) => (await rounds(db, f.sessionId)).length));

  // Only the last is owed a round: the three before it still wait, one more than a sweep looks at.
  await end(last.watchId);
  assert.equal(await sweep.sweep(batch), 0, 'the first batch is all waiting');
  assert.deepEqual(await roundCounts(), [0, 0, 0, 0]);
  assert.equal(await sweep.sweep(batch), 1, 'the second sweep goes on from there and reaches the owed one');
  assert.deepEqual(await roundCounts(), [0, 0, 0, 1]);

  // One the sweep has already passed becomes owed: it is reached once the sweep has come to the end and started over.
  await end(first.watchId);
  assert.equal(await sweep.sweep(batch), 0, 'nothing is left after the last one');
  assert.equal(await sweep.sweep(batch), 1, 'the next sweep starts from the first again');
  assert.deepEqual(await roundCounts(), [1, 0, 0, 1]);
});
