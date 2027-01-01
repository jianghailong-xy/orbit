/**
 * A FAILED TURN AND ITS SESSION CARRY THE CODE THE FAILURE WAS RECORDED WITH; A REVIVE CLEARS THE SESSION'S.
 *
 * The session failure reasons plan, follow-ups T4 and T5 (migration 2324: conversation_turn.failure_code and
 * session.failure_code; sessionFailureReason in @orbit/shared). Each case posts a real turn-complete or finalize
 * through the controller, or the owner's revive through SessionsService, on a database the real migrations built,
 * reads the rows back over a second connection, and reads `failureReason` the way every session payload does
 * (readOneSessionPhaseFields):
 *
 *   (0) migration 2324 is applied: the two columns exist, nullable, with no default
 *   (1) a runner's code on a failed turn        → on the turn and on the session; failureReason HARNESS
 *   (2) an unknown code from a runner           → ignored safely: the request succeeds, the failure is recorded
 *                                                  UNCLASSIFIED, and failureReason has no class; a code only the
 *                                                  server decides is ignored the same way, on turn-complete and finalize
 *   (3) a failed turn that gave no reason       → REASON_MISSING
 *   (4) a runner's code on a failed finalize    → on the session and the carrying turn; the owner's revive clears the
 *                                                  session's code with its error, the turn keeps its own, and
 *                                                  failureReason goes
 *   (5) failures once UNCLASSIFIED              → what the runner sends for each (testdata/failure-reason-wire.json, which
 *                                                  its Go tests hold it to) has a class; the same report without the code
 *                                                  and the kind, as an older runner sent it, has none. A message the
 *                                                  engine never took is classed by its subtype, so for that runner too
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/failure-code.pg.spec.ts
 *
 * Not destructive: every id is freshly generated and every assertion reads only the rows it made.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { PrismaClient, RunnerStatus, SessionDispatchOrigin, SessionRunSource } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { Client } from 'pg';

import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { readOneSessionPhaseFields } from '../sessions/session-phase';
import { SessionsService } from '../sessions/sessions.service';
import { wordSql } from '../test-support/session-word';
import { RunnerApiController } from './runner-api.controller';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

interface Stack {
  db: PrismaClient;
  api: RunnerApiController;
  sessions: SessionsService;
}

function stackFor(url: string): Stack {
  const db = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = new QueueService(prisma, realtime);
  const sessions = new SessionsService(prisma, queue, realtime);
  return {
    db,
    sessions,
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

interface World {
  ownerId: string;
  runnerId: string;
  workspaceId: string;
}

async function world(db: PrismaClient, label: string): Promise<World> {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await db.user.create({
    data: { id: ownerId, email: `${label}-${ownerId}@failure-code.invalid`, name: label, passwordHash: 'x' },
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
    data: { id: workspaceId, ownerId, runnerId, name: `${label}-workspace`, enabled: true, workDir: `/srv/${label}` },
  });
  return { ownerId, runnerId, workspaceId };
}

/** A conversation running on the world's runner, with one message turn out on delivery. */
async function runningSession(db: PrismaClient, w: World, data: Record<string, unknown> = {}): Promise<{ id: string; turnId: string }> {
  const id = randomUUID();
  await db.session.create({
    data: {
      id,
      ownerId: w.ownerId,
      creatorId: w.ownerId,
      workspaceId: w.workspaceId,
      assignedRunnerId: w.runnerId,
      title: 'a conversation',
      prompt: 'Explain the error in the log',
      turnState: 'IN_FLIGHT',
      engineTurnActive: true,
      provider: 'kimi',
      providerBuiltin: true,
      engine: 'kimi',
      dispatchOrigin: SessionDispatchOrigin.USER,
      runSource: SessionRunSource.MANUAL,
      startedAt: new Date(),
      runtimeSessionId: randomUUID(),
      ...data,
    },
  });
  const turn = await db.conversationTurn.create({
    data: {
      sessionId: id,
      seq: 1,
      clientTurnId: `turn-1-${randomUUID()}`,
      kind: 'message',
      content: 'Explain the error in the log',
      status: 'IN_FLIGHT',
      deliveredAt: new Date(),
      leaseDeadlineAt: new Date(Date.now() + 300_000),
      leaseGeneration: randomUUID(),
    },
    select: { id: true },
  });
  return { id, turnId: turn.id };
}

interface CodeRow {
  status: string;
  error: string | null;
  last_turn_outcome: string | null;
  session_code: string | null;
  turn_outcome: string | null;
  turn_code: string | null;
}

async function codeRow(sql: Client, id: string, turnId: string): Promise<CodeRow> {
  const row = (await sql.query(
    `SELECT ${wordSql('s')} AS status, s.error, s.last_turn_outcome, s.failure_code AS session_code,
            t.outcome AS turn_outcome, t.failure_code AS turn_code
       FROM "session" s JOIN "conversation_turn" t ON t.session_id = s.id AND t.id = $2::uuid
      WHERE s.id = $1::uuid`,
    [id, turnId],
  )).rows[0] as CodeRow;
  console.log(`# ${JSON.stringify(row)}`);
  return row;
}

test('a failed turn and its session carry the failure code, and a revive clears the session\'s', {
  skip, concurrency: 1, timeout: 300_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const s = stackFor(url);
  t.after(async () => {
    await s.db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  const reasonOf = async (id: string) => (await readOneSessionPhaseFields(s.db, id))?.failureReason;

  await t.test('(0) migration 2324 is applied: two nullable columns with no default', async () => {
    const applied = (await sql.query(
      `SELECT count(*)::int AS n FROM _prisma_migrations
        WHERE migration_name = '2324_failure_code' AND finished_at IS NOT NULL AND rolled_back_at IS NULL`,
    )).rows[0] as { n: number };
    assert.equal(applied.n, 1, 'prisma recorded 2324 applied');
    const columns = (await sql.query(
      `SELECT table_name, data_type, is_nullable, column_default FROM information_schema.columns
        WHERE column_name = 'failure_code' AND table_name IN ('session', 'conversation_turn')
        ORDER BY table_name`,
    )).rows as Array<{ table_name: string; data_type: string; is_nullable: string; column_default: string | null }>;
    console.log(`# ${JSON.stringify(columns)}`);
    assert.deepEqual(columns.map((c) => [c.table_name, c.data_type, c.is_nullable, c.column_default]), [
      ['conversation_turn', 'text', 'YES', null],
      ['session', 'text', 'YES', null],
    ]);
  });

  await t.test("(1) a runner's code on a failed turn is on the turn and on the session", async () => {
    const w = await world(s.db, 'turn-code');
    const run = await runningSession(s.db, w);
    await s.api.turnComplete({ id: w.runnerId }, run.id, {
      turnId: run.turnId,
      status: RunStatus.FAILED,
      subtype: 'error',
      error: 'kimi server exited during this turn (exit status 137)',
      failureCode: 'ENGINE_EXITED',
      admission: false,
      numTurns: 1,
      costUsd: 0,
    });
    const row = await codeRow(sql, run.id, run.turnId);
    assert.equal(row.status, 'FAILED');
    assert.deepEqual([row.turn_outcome, row.turn_code], ['FAILED', 'ENGINE_EXITED']);
    assert.deepEqual([row.last_turn_outcome, row.session_code], ['FAILED', 'ENGINE_EXITED']);
    assert.deepEqual(await reasonOf(run.id), { class: 'HARNESS', code: 'ENGINE_EXITED', said: null, canRetry: true });
  });

  await t.test('(2) an unknown code from a runner is ignored safely', async () => {
    const w = await world(s.db, 'unknown-code');
    const unknown = await runningSession(s.db, w);
    const answer = await s.api.turnComplete({ id: w.runnerId }, unknown.id, {
      turnId: unknown.turnId,
      status: RunStatus.FAILED,
      subtype: 'error',
      error: 'the engine stopped',
      failureCode: 'A_CODE_FROM_A_NEWER_RUNNER',
      numTurns: 1,
      costUsd: 0,
    });
    assert.ok(answer, 'the completion is answered, not refused');
    const row = await codeRow(sql, unknown.id, unknown.turnId);
    assert.equal(row.status, 'FAILED', 'the failure is still recorded');
    assert.equal(row.error, 'the engine stopped');
    assert.deepEqual([row.turn_code, row.session_code], ['UNCLASSIFIED', 'UNCLASSIFIED'], 'stored as the explicit unclassified');
    assert.deepEqual(await reasonOf(unknown.id), { class: null, code: 'UNCLASSIFIED', said: null, canRetry: true });

    // A code only the server decides is a runner's claim it may not make: ignored the same way.
    const claimed = await runningSession(s.db, w);
    await s.api.turnComplete({ id: w.runnerId }, claimed.id, {
      turnId: claimed.turnId, status: RunStatus.FAILED, subtype: 'error', error: 'exit 1',
      failureCode: 'CHECK_MISMATCH', numTurns: 1, costUsd: 0,
    });
    assert.equal((await codeRow(sql, claimed.id, claimed.turnId)).session_code, 'UNCLASSIFIED');

    // And on a finalize, whose body is not even a string here.
    const finalized = await runningSession(s.db, w, { turnState: 'IN_FLIGHT' });
    await s.api.finalize({ id: w.runnerId }, finalized.id, {
      status: RunStatus.FAILED, error: 'the engine stopped', failureCode: { newer: true },
    } as never);
    const finalRow = await codeRow(sql, finalized.id, finalized.turnId);
    assert.equal(finalRow.status, 'FAILED');
    assert.deepEqual([finalRow.session_code, finalRow.turn_code], ['UNCLASSIFIED', 'UNCLASSIFIED']);
  });

  await t.test('(3) a failed turn that gave no reason is REASON_MISSING', async () => {
    const w = await world(s.db, 'no-reason');
    const run = await runningSession(s.db, w);
    await s.api.turnComplete({ id: w.runnerId }, run.id, {
      turnId: run.turnId, status: RunStatus.FAILED, subtype: 'error', numTurns: 1, costUsd: 0,
    });
    const row = await codeRow(sql, run.id, run.turnId);
    assert.equal(row.error, 'The engine reported a failure but gave no reason.');
    assert.deepEqual([row.turn_code, row.session_code], ['REASON_MISSING', 'REASON_MISSING']);
    assert.equal((await reasonOf(run.id))?.class, 'HARNESS');
  });

  await t.test("(4) a runner's code on a failed finalize, and the owner's revive clears the session's", async () => {
    const w = await world(s.db, 'revive');
    const run = await runningSession(s.db, w);
    await s.api.finalize({ id: w.runnerId }, run.id, {
      status: RunStatus.FAILED,
      error: 'failed to initialize codex app-server: context deadline exceeded',
      failureCode: 'ENGINE_START_TIMEOUT',
    } as never);
    const failed = await codeRow(sql, run.id, run.turnId);
    assert.equal(failed.status, 'FAILED');
    assert.deepEqual([failed.last_turn_outcome, failed.session_code], ['FAILED', 'ENGINE_START_TIMEOUT']);
    assert.deepEqual([failed.turn_outcome, failed.turn_code], ['FAILED', 'ENGINE_START_TIMEOUT'], 'the carrying turn');
    assert.equal((await reasonOf(run.id))?.class, 'HARNESS');

    await s.sessions.resume(w.ownerId, run.id, { clientTurnId: `revive-${randomUUID()}`, content: 'Try again' });
    const revived = await codeRow(sql, run.id, run.turnId);
    assert.equal(revived.status, 'PENDING', 'revived');
    assert.equal(revived.error, null, 'the error goes');
    assert.equal(revived.session_code, null, 'and the code with it');
    assert.equal(revived.turn_code, 'ENGINE_START_TIMEOUT', 'the turn keeps the code it failed with');
    assert.equal(await reasonOf(run.id), null, 'a revived session carries no failure');
  });

  await t.test('(5) every failure the runner names the cause of carries a class', async () => {
    const wire = JSON.parse(readFileSync(
      path.resolve(__dirname, '../../../runner-go/testdata/failure-reason-wire.json'), 'utf8',
    )) as Record<string, Record<string, unknown>>;
    const cases = [
      { name: 'unconfirmedDelivery', finalize: false, class: 'HARNESS', code: 'ENGINE_EXITED' },
      { name: 'engineSignedOut', finalize: true, class: 'AUTH', code: 'CREDENTIAL_REFUSED' },
      { name: 'poolAccountSignedOut', finalize: false, class: 'AUTH', code: 'CREDENTIAL_REFUSED' },
      { name: 'poolWithoutAccount', finalize: false, class: 'AUTH', code: 'CREDENTIAL_REFUSED' },
      { name: 'undeliveredMessage', finalize: false, class: 'HARNESS', code: 'ENGINE_PROTOCOL', fromSubtype: true },
      { name: 'engineNotStarted', finalize: true, class: 'HARNESS', code: 'ENGINE_START_FAILED' },
      { name: 'engineExitedUnderTurn', finalize: false, class: 'HARNESS', code: 'ENGINE_EXITED' },
    ];
    assert.deepEqual(Object.keys(wire), cases.map((c) => c.name));
    const w = await world(s.db, 'three-failures');
    for (const c of cases) {
      const report = async (body: Record<string, unknown>) => {
        const run = await runningSession(s.db, w);
        if (c.finalize) await s.api.finalize({ id: w.runnerId }, run.id, body as never);
        else await s.api.turnComplete({ id: w.runnerId }, run.id, { turnId: run.turnId, ...body } as never);
        assert.equal((await codeRow(sql, run.id, run.turnId)).status, 'FAILED');
        return reasonOf(run.id);
      };
      const { failureCode: _code, failure, ...before } = wire[c.name]!;
      const said = (failure as { said?: string } | undefined)?.said ?? null;
      if (!c.fromSubtype) {
        assert.deepEqual(await report(before), { class: null, code: 'UNCLASSIFIED', said: null, canRetry: true }, `${c.name}, before`);
      }
      assert.deepEqual(await report(wire[c.name]!), { class: c.class, code: c.code, said, canRetry: true }, c.name);
    }
  });
});
