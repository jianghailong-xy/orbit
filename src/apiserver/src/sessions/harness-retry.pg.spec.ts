/**
 * THE ONE AUTOMATIC RETRY OF A FAULT OF ORBIT'S OWN (owner decision, 2026-12-17; the session failure reasons plan, T6).
 *
 * A failure recorded with a HARNESS code is re-sent once, 30 seconds later, and only when nothing had run in the turn
 * it ended (harness-retry.ts). Driven here through the three doors a failure arrives by, over a real PostgreSQL:
 *
 *  - /finalize, a run that ended on a failed engine start (Codex's start timeout);
 *  - /turn-complete, a failed turn (Kimi's server killed under a turn);
 *  - the reaper's sweep, a run whose engine never reported in (RUNTIME_NOT_INITIALIZED).
 *
 * What the runner says of the message itself (`nothingRan`) is read before `admission` (8), and an ERROR event it
 * decided under a HARNESS code arms nothing by its text (9).
 *
 * And the release is AutoRetryService's own sweep, so what it refuses is refused here too: a session filed away and
 * a paused list.
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/sessions/harness-retry.pg.spec.ts
 *
 * Not destructive: every id is freshly generated and every assertion is scoped to the rows it made.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { PrismaClient, RunnerStatus, SessionDispatchOrigin, SessionRunSource } from '@prisma/client';
import { RunEventType, RunFailureKind, RunStatus } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { QueueService } from '../queue/queue.service';
import { ReaperService } from '../realtime/reaper.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { RUNNER_OFFLINE_AFTER_MS } from '../runners/runner-presence';
import '../test-support/dequeue-under-lease';
import { WORD_SELECT, wordOf } from '../test-support/session-word';
import { AutoRetryService } from './auto-retry.service';
import { HARNESS_RETRY_DELAY_MS } from './harness-retry';
import { SessionsService } from './sessions.service';

const URL = process.env.COORDINATOR_PG_URL;
const MESSAGE = 'Explain the error in these two screenshots';

/** Codex's start that timed out twice, as the runner's /finalize reports it (failure_code.go runStartAdmission). */
const START_TIMEOUT = {
  status: RunStatus.FAILED,
  error: 'failed to initialize codex app-server: context deadline exceeded',
  failureCode: 'ENGINE_START_TIMEOUT',
} as const;

/** Kimi's server killed under a turn, as the runner's /turn-complete reports it (kimi_server.go finishTurnClassified). */
const SERVER_KILLED = {
  status: RunStatus.FAILED,
  subtype: 'error',
  error: 'kimi server exited during this turn (signal: killed)',
  failureCode: 'ENGINE_EXITED',
  numTurns: 1,
  costUsd: 0,
} as const;

interface Harness {
  db: PrismaClient;
  sql: Client;
  api: RunnerApiController;
  autoRetry: AutoRetryService;
  reaper: ReaperService;
  sessions: SessionsService;
}

interface Run {
  ownerId: string;
  runnerId: string;
  sessionId: string;
  turnId: string;
  taskId: string | null;
}

function connect(url: string): Harness {
  const db = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(prisma, queue, realtime);
  return {
    db,
    sql: new Client({ connectionString: url, connectionTimeoutMillis: 5_000 }),
    sessions,
    autoRetry: new AutoRetryService(prisma, sessions, realtime),
    reaper: new ReaperService(prisma, realtime),
    api: new RunnerApiController(
      prisma,
      queue,
      realtime,
      new Proxy({}, { get: () => async () => undefined }) as never,
      { assert: async (_runner: unknown, callingSessionId?: string) => callingSessionId ?? randomUUID() } as never,
      { expand: async (_ownerId: string, content?: string) => content } as never,
      { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      sessions,
    ),
  };
}

/**
 * One owner, one runner, and a session running with its message out on delivery. `task` makes it the work of a task
 * IN_PROGRESS (on a paused list with `dispatchHold`); `session` overrides columns of the session row.
 */
async function running(
  h: Harness,
  label: string,
  opts: { task?: boolean; dispatchHold?: boolean; session?: Record<string, unknown> } = {},
): Promise<Run> {
  const { db } = h;
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const sessionId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@harness-retry.invalid`, name: label, passwordHash: 'x' },
  });
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: `${label}-runner`, tokenHash: `hash-${runnerId}`, status: RunnerStatus.ONLINE,
      capabilities: [], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
    },
  });
  await db.workspace.create({
    data: { id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true },
  });
  let taskId: string | null = null;
  if (opts.task) {
    taskId = randomUUID();
    await db.task.create({
      data: {
        id: taskId, ownerId, assigneeId: workspaceId, title: `${label} task`, creatorType: 'AGENT',
        creatorId: workspaceId, provider: 'kimi', status: 'IN_PROGRESS', completionCriterion: 'EVIDENCE_JUDGMENT',
        dispatchHold: opts.dispatchHold ?? false,
      } as never,
    });
  }
  await db.session.create({
    data: {
      id: sessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId,
      ...(taskId ? { taskId, startsTaskWork: true } : {}),
      title: `${label} session`, prompt: MESSAGE, provider: 'kimi', providerBuiltin: true, engine: 'kimi',
      turnState: 'IN_FLIGHT', engineTurnActive: true, dispatchOrigin: SessionDispatchOrigin.USER,
      runSource: SessionRunSource.MANUAL, startedAt: new Date(), runtimeSessionId: randomUUID(),
      ...opts.session,
    },
  });
  const at = (opts.session?.lastTurnAt as Date | undefined) ?? new Date();
  const turn = await db.conversationTurn.create({
    data: {
      sessionId, seq: 1, clientTurnId: `initial-${sessionId}`, kind: 'message', content: MESSAGE,
      status: 'IN_FLIGHT', deliveredAt: at, leaseDeadlineAt: new Date(Date.now() + 300_000),
      leaseGeneration: randomUUID(),
    },
    select: { id: true },
  });
  await h.api.events({ id: runnerId }, sessionId, {
    events: [{ seq: 1, type: RunEventType.USER, ts: new Date().toISOString(), turnId: turn.id, payload: { text: MESSAGE } }],
  });
  return { ownerId, runnerId, sessionId, turnId: turn.id, taskId };
}

/** What the sweep looks at, and what the person sees. */
async function armOf(h: Harness, sessionId: string) {
  const row = await h.db.session.findUniqueOrThrow({
    where: { id: sessionId },
    select: { retryAt: true, retryAttempts: true, error: true, failureCode: true, ...WORD_SELECT },
  });
  return { retryAt: row.retryAt, attempts: row.retryAttempts, status: wordOf(row), error: row.error, code: row.failureCode };
}

const taskStatus = async (h: Harness, run: Run) =>
  (await h.db.task.findUniqueOrThrow({ where: { id: run.taskId! }, select: { status: true } })).status;

/** The arm is 30 seconds from the report, give or take the time the report took to be written. */
function assertArmedIn30s(retryAt: Date | null, reportedAt: number, what: string): asserts retryAt is Date {
  assert.ok(retryAt instanceof Date, `${what}: no retry was armed`);
  const wait = retryAt.getTime() - reportedAt;
  assert.ok(wait >= HARNESS_RETRY_DELAY_MS && wait <= HARNESS_RETRY_DELAY_MS + 10_000,
    `${what}: expected a retry 30 s out, got ${wait} ms`);
}

/** AutoRetryService's sweep at `at`, with the run's runner alive at that instant (it releases nothing into one it cannot see). */
async function sweepAt(h: Harness, run: Run, at: Date): Promise<void> {
  await h.sql.query(
    `UPDATE "runner" SET last_heartbeat_at = $2::timestamptz - ($3 || ' milliseconds')::interval WHERE id = $1::uuid`,
    [run.runnerId, at.toISOString(), String(RUNNER_OFFLINE_AFTER_MS / 2)],
  );
  await h.autoRetry.sweep(at);
}

/** Every executable turn this session still has queued, oldest first. */
async function queuedTurns(h: Harness, sessionId: string): Promise<Array<{ id: string; content: string | null }>> {
  const r = await h.sql.query(
    `SELECT id, content FROM "conversation_turn"
      WHERE session_id = $1::uuid AND kind IN ('message','shell') AND status = 'PENDING' ORDER BY seq`,
    [sessionId],
  );
  return r.rows;
}

/**
 * The runner takes the revived session and the turn the sweep queued: a claim plus a lease activation, then the inbox
 * (auto-retry-startup-failure.pg.spec.ts `claimed`, whose comment says why each write is there).
 */
async function takeRetry(h: Harness, run: Run): Promise<{ lease: string | null; turnId: string }> {
  await h.sql.query('BEGIN');
  try {
    await h.sql.query(`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`);
    await h.sql.query(
      `UPDATE "session" SET "turn_state" = 'IN_FLIGHT', inbox_lease_owner = gen_random_uuid() WHERE id = $1::uuid`,
      [run.sessionId],
    );
    await h.sql.query('COMMIT');
  } catch (error) {
    await h.sql.query('ROLLBACK');
    throw error;
  }
  const lease = (await h.sql.query(`SELECT inbox_lease_owner FROM "session" WHERE id = $1::uuid`, [run.sessionId]))
    .rows[0]?.inbox_lease_owner as string | null;
  const offered = await (h.api as unknown as {
    dequeueTurn: (sessionId: string, runnerId: string, leaseGeneration: string | null) => Promise<{ turnId: string; content?: string } | null>;
  }).dequeueTurn.call(h.api, run.sessionId, run.runnerId, null);
  assert.ok(offered, 'the inbox offers the retry');
  assert.equal(offered.content, MESSAGE, 'and what goes back to the engine is the message that never ran');
  return { lease, turnId: offered.turnId };
}

test('a fault of Orbit\'s own is re-sent once after 30 s when nothing ran, and never otherwise', {
  skip: URL ? false : 'set COORDINATOR_PG_URL to run the harness-retry suite',
  concurrency: 1,
  timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const h = connect(url);
  await h.sql.connect();
  await verifyCoordinatorPgIdentity(h.sql);
  t.after(async () => {
    await h.db.$disconnect().catch(() => undefined);
    await h.sql.end().catch(() => undefined);
  });

  await t.test('(1) a start timeout with nothing run retries once after 30 s, and then stops', async () => {
    const run = await running(h, 'start-timeout', { task: true });
    const reportedAt = Date.now();
    await h.api.finalize({ id: run.runnerId }, run.sessionId, { ...START_TIMEOUT, admission: true } as never);

    const armed = await armOf(h, run.sessionId);
    assertArmedIn30s(armed.retryAt, reportedAt, 'the start timeout');
    assert.deepEqual({ status: armed.status, code: armed.code, attempts: armed.attempts },
      { status: 'FAILED', code: 'ENGINE_START_TIMEOUT', attempts: 0 });
    assert.equal(await taskStatus(h, run), 'IN_PROGRESS', 'the task is told nothing while the retry is armed');

    // Not before its time...
    await sweepAt(h, run, new Date(armed.retryAt.getTime() - 5_000));
    assert.equal((await queuedTurns(h, run.sessionId)).length, 0, 're-sent before the 30 s were up');
    // ...and then once: the message is queued again and the session handed back to the queue.
    await sweepAt(h, run, new Date(armed.retryAt.getTime() + 1_000));
    const resent = await armOf(h, run.sessionId);
    assert.deepEqual({ status: resent.status, retryAt: resent.retryAt, attempts: resent.attempts },
      { status: 'PENDING', retryAt: null, attempts: 1 });
    assert.equal((await queuedTurns(h, run.sessionId)).length, 1, 'the message is queued exactly once');

    // The retry's start times out the same way. That is the end: nothing is armed and the task is told.
    const { lease } = await takeRetry(h, run);
    await h.api.finalize({ id: run.runnerId }, run.sessionId, { ...START_TIMEOUT, admission: true, leaseOwner: lease } as never);
    const stopped = await armOf(h, run.sessionId);
    assert.deepEqual({ status: stopped.status, retryAt: stopped.retryAt, attempts: stopped.attempts, error: stopped.error },
      { status: 'FAILED', retryAt: null, attempts: 1, error: START_TIMEOUT.error });
    assert.equal(await taskStatus(h, run), 'FAILED', 'the failure that is left is the task\'s to show');
    await sweepAt(h, run, new Date(Date.now() + 60 * 60_000));
    assert.equal((await queuedTurns(h, run.sessionId)).length, 0, 'and it is not sent a third time');
    assert.equal((await armOf(h, run.sessionId)).status, 'FAILED');
  });

  await t.test('(2) Kimi: the server killed under a turn in which nothing ran arms the retry, and the session continues', async () => {
    const run = await running(h, 'kimi-killed', { task: true });
    const reportedAt = Date.now();
    await h.api.turnComplete({ id: run.runnerId }, run.sessionId, { turnId: run.turnId, ...SERVER_KILLED, admission: true });

    const armed = await armOf(h, run.sessionId);
    assertArmedIn30s(armed.retryAt, reportedAt, 'the killed server');
    assert.equal(armed.code, 'ENGINE_EXITED');
    assert.equal(await taskStatus(h, run), 'IN_PROGRESS', 'the task is not failed while the retry is armed');
    // The runner gives the run up, which leaves the arm standing and the task as it is.
    await h.api.finalize({ id: run.runnerId }, run.sessionId, { status: RunStatus.FAILED, error: SERVER_KILLED.error } as never);
    assert.equal((await armOf(h, run.sessionId)).retryAt?.getTime(), armed.retryAt.getTime());
    assert.equal(await taskStatus(h, run), 'IN_PROGRESS');

    await sweepAt(h, run, new Date(armed.retryAt.getTime() + 1_000));
    assert.equal((await queuedTurns(h, run.sessionId)).length, 1, 'the message is queued exactly once');

    // A new server takes the message and answers it: the session goes on as if nothing had happened.
    const { lease, turnId } = await takeRetry(h, run);
    await h.api.events({ id: run.runnerId }, run.sessionId, {
      events: [{ seq: 50, type: RunEventType.ASSISTANT, ts: new Date().toISOString(), turnId, payload: { text: 'Both show the same 401.' } }],
      leaseOwner: lease,
    } as never);
    await h.api.turnComplete({ id: run.runnerId }, run.sessionId, {
      turnId, status: RunStatus.SUCCEEDED, subtype: 'success', result: 'Both show the same 401.', numTurns: 1, costUsd: 0.01,
      leaseOwner: lease,
    } as never);
    const after = await armOf(h, run.sessionId);
    console.log(`# after the retry answered: ${JSON.stringify(after)}`);
    assert.notEqual(after.status, 'FAILED', 'the session continued');
    assert.deepEqual({ retryAt: after.retryAt, error: after.error, code: after.code }, { retryAt: null, error: null, code: null });
    const turn = (await h.sql.query(`SELECT status, outcome FROM "conversation_turn" WHERE id = $1::uuid`, [turnId])).rows[0];
    assert.equal(turn.status, 'ANSWERED');
    assert.equal(await taskStatus(h, run), 'IN_PROGRESS', 'and its task with it');
  });

  await t.test('(3) a failure after a tool call is never re-sent', async () => {
    const run = await running(h, 'after-tool', { task: true });
    await h.api.events({ id: run.runnerId }, run.sessionId, {
      events: [{
        seq: 2, type: RunEventType.TOOL_USE, ts: new Date().toISOString(), turnId: run.turnId,
        payload: { id: 'call_1', name: 'Bash', input: { command: 'git push origin main' } },
      }],
    });
    // The runner measured it: the engine had produced something (`admission` false).
    await h.api.turnComplete({ id: run.runnerId }, run.sessionId, { turnId: run.turnId, ...SERVER_KILLED, admission: false });
    const failed = await armOf(h, run.sessionId);
    assert.deepEqual({ status: failed.status, retryAt: failed.retryAt, code: failed.code },
      { status: 'FAILED', retryAt: null, code: 'ENGINE_EXITED' });
    assert.equal(await taskStatus(h, run), 'FAILED');
    await sweepAt(h, run, new Date(Date.now() + 60 * 60_000));
    assert.equal((await queuedTurns(h, run.sessionId)).length, 0, 'a turn that ran a tool was sent again');
    assert.equal((await armOf(h, run.sessionId)).attempts, 0);

    // The same at /finalize: a start that timed out after the engine had already produced something.
    const late = await running(h, 'after-tool-finalize');
    await h.api.finalize({ id: late.runnerId }, late.sessionId, { ...START_TIMEOUT, admission: false } as never);
    assert.equal((await armOf(h, late.sessionId)).retryAt, null);
  });

  await t.test('(4) a missing flag means no retry', async () => {
    // An older runner sends the code and not the measurement: nobody knows that nothing ran.
    const turn = await running(h, 'no-flag-turn');
    await h.api.turnComplete({ id: turn.runnerId }, turn.sessionId, { turnId: turn.turnId, ...SERVER_KILLED });
    assert.deepEqual({ status: (await armOf(h, turn.sessionId)).status, retryAt: (await armOf(h, turn.sessionId)).retryAt },
      { status: 'FAILED', retryAt: null });

    const end = await running(h, 'no-flag-finalize');
    await h.api.finalize({ id: end.runnerId }, end.sessionId, START_TIMEOUT as never);
    assert.deepEqual({ status: (await armOf(h, end.sessionId)).status, retryAt: (await armOf(h, end.sessionId)).retryAt },
      { status: 'FAILED', retryAt: null });

    // And a failure that is not Orbit's own is not this rule's, measured or not.
    const other = await running(h, 'not-harness');
    await h.api.finalize({ id: other.runnerId }, other.sessionId, {
      status: RunStatus.FAILED, error: 'codex is not installed on this machine', failureCode: 'ENGINE_NOT_INSTALLED', admission: true,
    } as never);
    assert.equal((await armOf(h, other.sessionId)).retryAt, null);
  });

  await t.test('(5) a filed session is not retried', async () => {
    // Filed before the failure came back: nothing is armed.
    const before = await running(h, 'filed-before', { session: { completedAt: new Date() } });
    await h.api.finalize({ id: before.runnerId }, before.sessionId, { ...START_TIMEOUT, admission: true } as never);
    assert.equal((await armOf(h, before.sessionId)).retryAt, null, 'armed on a session filed away');

    // Filed inside the 30 seconds: the sweep does not release it.
    const during = await running(h, 'filed-during');
    await h.api.finalize({ id: during.runnerId }, during.sessionId, { ...START_TIMEOUT, admission: true } as never);
    const armed = await armOf(h, during.sessionId);
    assert.ok(armed.retryAt instanceof Date);
    await h.db.session.update({ where: { id: during.sessionId }, data: { completedAt: new Date() } });
    await sweepAt(h, during, new Date(armed.retryAt.getTime() + 1_000));
    assert.equal((await queuedTurns(h, during.sessionId)).length, 0, 're-sent on a session filed away');
    assert.equal((await armOf(h, during.sessionId)).attempts, 0);
  });

  await t.test('(6) a paused list holds the retry until the pause lifts', async () => {
    const run = await running(h, 'paused', { task: true, dispatchHold: true });
    await h.api.finalize({ id: run.runnerId }, run.sessionId, { ...START_TIMEOUT, admission: true } as never);
    const armed = await armOf(h, run.sessionId);
    assert.ok(armed.retryAt instanceof Date, 'the failure is armed like any other');
    const at = new Date(armed.retryAt.getTime() + 1_000);
    await sweepAt(h, run, at);
    assert.equal((await queuedTurns(h, run.sessionId)).length, 0, 're-sent while the list is paused');
    assert.equal((await armOf(h, run.sessionId)).attempts, 0, 'and no attempt is spent on a retry that did not happen');

    await h.db.task.update({ where: { id: run.taskId! }, data: { dispatchHold: false } });
    await sweepAt(h, run, at);
    assert.equal((await queuedTurns(h, run.sessionId)).length, 1, 'only now does the message go back out, and once');
    assert.equal((await armOf(h, run.sessionId)).attempts, 1);
  });

  await t.test('(7) a run the server ended: no engine event under the turn retries, a tool call under it does not', async () => {
    const sweep = () => (h.reaper as unknown as { sweep(): Promise<void> }).sweep();
    // Ten minutes after the turn was handed over, the engine has still not reported its id.
    const long = new Date(Date.now() - 10 * 60_000);
    const neverUp = { runtimeSessionId: null, lastTurnAt: long, startedAt: long, runClaimedAt: long };

    const quiet = await running(h, 'never-up', { task: true, session: neverUp });
    const ran = await running(h, 'never-up-after-tool', { task: true, session: neverUp });
    await h.api.events({ id: ran.runnerId }, ran.sessionId, {
      events: [{
        seq: 2, type: RunEventType.TOOL_USE, ts: new Date().toISOString(), turnId: ran.turnId,
        payload: { id: 'call_1', name: 'Bash', input: { command: 'git push origin main' } },
      }],
    });
    // Events move the session's activity clock; put it back where the fixture means it to be.
    await h.db.session.updateMany({ where: { id: { in: [quiet.sessionId, ran.sessionId] } }, data: { lastTurnAt: long } });

    const reapedAt = Date.now();
    await sweep();

    const armed = await armOf(h, quiet.sessionId);
    assert.deepEqual({ status: armed.status, code: armed.code, error: armed.error },
      { status: 'FAILED', code: 'RUNTIME_NOT_INITIALIZED', error: 'kimi runtime not initialized' });
    assertArmedIn30s(armed.retryAt, reapedAt, 'the engine that never came up');
    assert.equal(await taskStatus(h, quiet), 'IN_PROGRESS', 'the task is told nothing while the retry is armed');
    await sweepAt(h, quiet, new Date(armed.retryAt.getTime() + 1_000));
    assert.equal((await queuedTurns(h, quiet.sessionId)).length, 1, 'the message that never ran is queued once');
    assert.equal((await armOf(h, quiet.sessionId)).attempts, 1);

    const notArmed = await armOf(h, ran.sessionId);
    assert.deepEqual({ status: notArmed.status, code: notArmed.code, retryAt: notArmed.retryAt },
      { status: 'FAILED', code: 'RUNTIME_NOT_INITIALIZED', retryAt: null });
    assert.notEqual(await taskStatus(h, ran), 'IN_PROGRESS', 'its task is released as before');
  });

  await t.test('(8) each code for a cause of Orbit\'s own: what the runner says of the message decides, over its admission', async () => {
    for (const failureCode of ['ENGINE_START_FAILED', 'ENGINE_STATE_UNUSABLE', 'APPROVAL_GATE_LOST', 'EVENTS_GIVEN_UP', 'RUNNER_LINK_FAILED']) {
      const failed = { status: RunStatus.FAILED, error: `what the runner says for ${failureCode}`, failureCode };
      // No message had been handed over: one re-send, 30 seconds later.
      const unsent = await running(h, 'nothing-ran');
      const reportedAt = Date.now();
      await h.api.finalize({ id: unsent.runnerId }, unsent.sessionId, { ...failed, nothingRan: true } as never);
      const armed = await armOf(h, unsent.sessionId);
      assertArmedIn30s(armed.retryAt, reportedAt, failureCode);
      assert.equal(armed.code, failureCode);
      // One had: never, at either door, though the engine had produced nothing of its own (`admission` true).
      const ended = await running(h, 'handed-over-finalize');
      await h.api.finalize({ id: ended.runnerId }, ended.sessionId, { ...failed, nothingRan: false, admission: true } as never);
      const turn = await running(h, 'handed-over-turn');
      await h.api.turnComplete({ id: turn.runnerId }, turn.sessionId, {
        turnId: turn.turnId, ...failed, subtype: 'error', numTurns: 1, costUsd: 0, nothingRan: false, admission: true,
      });
      // And nobody measured it.
      const unknown = await running(h, 'not-measured');
      await h.api.finalize({ id: unknown.runnerId }, unknown.sessionId, failed as never);
      for (const run of [ended, turn, unknown]) {
        const end = await armOf(h, run.sessionId);
        assert.deepEqual({ status: end.status, retryAt: end.retryAt, code: end.code }, { status: 'FAILED', retryAt: null, code: failureCode });
        await sweepAt(h, run, new Date(Date.now() + 60 * 60_000));
        assert.equal((await queuedTurns(h, run.sessionId)).length, 0, `${failureCode}: sent again though the engine may have acted`);
      }
    }
  });

  await t.test('(9) an error the runner decided under a code of Orbit\'s own does not arm the ladder, whatever its text', async () => {
    const message = 'Antigravity exited during this turn: signal: killed';
    const said = async (label: string, payload: Record<string, unknown>) => {
      const run = await running(h, label);
      await h.api.events({ id: run.runnerId }, run.sessionId, {
        events: [
          {
            seq: 2, type: RunEventType.TOOL_USE, ts: new Date().toISOString(), turnId: run.turnId,
            payload: { id: 'call_1', name: 'Bash', input: { command: 'git push origin main' } },
          },
          { seq: 3, type: RunEventType.ERROR, ts: new Date().toISOString(), turnId: run.turnId, payload },
        ],
      });
      return run;
    };
    // An older runner sends the text alone, and the ladder is armed by it as before.
    const older = await said('text-alone', { message });
    assert.ok((await armOf(h, older.sessionId)).retryAt instanceof Date, 'this text arms the ladder');

    // With the code, the turn's own report decides: a tool had run, so nothing is sent again.
    const coded = await said('text-and-code', { message, failureCode: 'ENGINE_EXITED' });
    assert.equal((await armOf(h, coded.sessionId)).retryAt, null, 'armed by the text of a coded error');
    await h.api.turnComplete({ id: coded.runnerId }, coded.sessionId, {
      turnId: coded.turnId, status: RunStatus.FAILED, subtype: 'error', error: message, failureCode: 'ENGINE_EXITED',
      numTurns: 0, costUsd: 0, admission: false,
    });
    await h.api.finalize({ id: coded.runnerId }, coded.sessionId, {
      status: RunStatus.FAILED, error: message, failureCode: 'ENGINE_EXITED', admission: false,
    } as never);
    const end = await armOf(h, coded.sessionId);
    assert.deepEqual({ status: end.status, retryAt: end.retryAt, code: end.code }, { status: 'FAILED', retryAt: null, code: 'ENGINE_EXITED' });
    await sweepAt(h, coded, new Date(Date.now() + 60 * 60_000));
    assert.equal((await queuedTurns(h, coded.sessionId)).length, 0);
  });

  await t.test('(10) a message the provider refused is not sent again', async () => {
    const run = await running(h, 'refused-request');
    await h.api.turnComplete({ id: run.runnerId }, run.sessionId, {
      turnId: run.turnId, status: RunStatus.FAILED, subtype: 'refusal', error: 'the model refused to answer this message',
      failure: { kind: RunFailureKind.REQUEST_REFUSED, scope: 'request' }, numTurns: 1, costUsd: 0, admission: true,
    });
    const end = await armOf(h, run.sessionId);
    assert.deepEqual({ status: end.status, retryAt: end.retryAt }, { status: 'FAILED', retryAt: null });
    await sweepAt(h, run, new Date(Date.now() + 60 * 60_000));
    assert.equal((await queuedTurns(h, run.sessionId)).length, 0);
  });
});
