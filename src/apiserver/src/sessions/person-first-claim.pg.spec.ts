/**
 * A person first on a full runner (queue.service.ts trySessionClaim, personWaitingSql; sessions.service.ts
 * startNewSessionOverLimit). Against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, through the
 * production apiserver's POST /api/sessions and the runner's GET /api/runner/sessions/claim. What it is held to:
 *
 *   (1) when a slot comes free, a session whose queued work is a message a person sent from the app or Feishu, or a
 *       new conversation a person opened there that has not run, is claimed before older work no person is waiting on
 *       (a task's, a schedule's, a session's) — and before a message or a session a token sent;
 *   (2) a new conversation a person opens in the app on a full runner starts at once over its limit (a Run now pass);
 *   (3) it does not when a slot is free, when a token or a session on the person's behalf opens it, or when the runner
 *       cannot run over its limit, and the create succeeds all the same;
 *   (4) an opening held for its translation gets the pass when it is released;
 *   (5) a Scheduled page chat opened in the app is a person's too: first in line, and over the limit;
 *   (6) the claim's turn check is answered by conversation_turn_person_waiting_idx (migration 2443).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/person-first-claim.pg.spec.ts
 *
 * Not destructive: every row belongs to users this run creates.
 */
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { JwtService } from '@nestjs/jwt';
import { Prisma, SessionDispatchOrigin, SessionRunSource, type PrismaClient } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { OVER_CAPACITY_V1, toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { PAT_SCOPES, PatService } from '../auth/pat.service';
import type { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';
import { turnStateOfWord } from './session-turn-state';
import { openingTurnKey } from './orbit-authored-turn';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const MINUTE = 60_000;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const CAPABLE = ['source-pin/v1', OVER_CAPACITY_V1];
/** What every Orbit app sends on every request (turn-sender-client.ts). */
const APP = { 'x-orbit-client': 'web/1.0.0' };

test('A person\'s message takes the next free slot first, and a person\'s new session starts over a full runner\'s limit', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const jwtSecret = `person-first-claim-spec-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });
  let server: Apiserver | null = null;
  t.after(async () => {
    await server?.stop().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  server = await startApiserver(url, jwtSecret);
  const api = (method: string, path: string, bearer?: string, body?: unknown, headers?: Record<string, string>): Promise<Reply> =>
    call(server!, method, path, bearer, body, headers);

  const aliceId = randomUUID();
  const aliceEmail = `alice-${RUN}@person-first-claim.test`;
  await db.user.create({ data: { id: aliceId, email: aliceEmail, name: 'alice', passwordHash: 'x' } });
  const login = await jwt.signAsync({ sub: aliceId, email: aliceEmail });

  type Machine = { id: string; workspaceId: string; token: string; capabilities: string[] };
  async function runner(name: string, maxConcurrent: number, capabilities = CAPABLE): Promise<Machine> {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    await db.runner.create({
      data: {
        id, ownerId: aliceId, name: `${name}-${RUN}`, tokenHash: sha256(token), status: 'ONLINE', lastHeartbeatAt: new Date(),
        maxConcurrent, capabilities, capabilitiesReportedAt: new Date(),
      },
    });
    const workspaceId = randomUUID();
    await db.workspace.create({ data: { id: workspaceId, ownerId: aliceId, runnerId: id, name: `${name}-${RUN}`, enabled: true } });
    await reconcileMachineFromWorkspace(db, workspaceId);
    return { id, workspaceId, token, capabilities };
  }
  async function session(r: Machine, title: string, status: RunStatus, extra: Partial<Prisma.SessionUncheckedCreateInput> = {}) {
    const id = randomUUID();
    await db.session.create({
      data: {
        id, ownerId: aliceId, creatorId: aliceId, workspaceId: r.workspaceId, assignedRunnerId: r.id, title,
        prompt: title, provider: 'claude', providerBuiltin: true, turnState: turnStateOfWord(status), dispatchOrigin: SessionDispatchOrigin.USER,
        ...(status === RunStatus.RUNNING
          ? { startedAt: new Date(Date.now() - 50 * MINUTE), runtimeSessionId: randomUUID(), numTurns: 1 }
          : {}),
        ...extra,
      },
    });
    // Created one after another, so the claim's oldest-first order is the order they are made in.
    await new Promise((resolve) => setTimeout(resolve, 5));
    return id;
  }
  /** A session that has run once and now has a queued message, from `senderClient` (null: a token's, a session's). */
  async function ranWithQueuedMessage(r: Machine, title: string, senderClient: string | null, extra: Partial<Prisma.SessionUncheckedCreateInput> = {}) {
    const id = await session(r, title, RunStatus.PENDING, {
      startedAt: new Date(Date.now() - 50 * MINUTE), runtimeSessionId: randomUUID(), numTurns: 1, ...extra,
    });
    await db.conversationTurn.create({
      data: { sessionId: id, seq: 1, clientTurnId: `opening-${id}`, kind: 'message', content: title, status: 'ANSWERED' },
    });
    await db.conversationTurn.create({
      // byPerson either way: a token's message at the owner's turn door is marked so too. Only the app's counts.
      data: { sessionId: id, seq: 2, clientTurnId: `next-${id}`, kind: 'message', content: 'and then?', status: 'PENDING', byPerson: true, senderClient },
    });
    return id;
  }
  async function claim(r: Machine): Promise<Record<string, any> | null> {
    const reply = await api('GET', '/api/runner/sessions/claim', r.token, undefined,
      { 'x-orbit-runner-capabilities': r.capabilities.join(',') });
    assert.ok(reply.status === 200 || reply.status === 204, reply.text);
    return reply.json?.sessionId ? reply.json : null;
  }
  const claimedId = (claimed: Record<string, any> | null) => (claimed ? toUuid(String(claimed.sessionId)) : null);
  /** A turn that ended: its slot is free. */
  const finish = (id: string) => sql.query(`UPDATE "session" SET "turn_state" = NULL WHERE "id" = $1::uuid`, [id]);
  const opener = async (id: string) =>
    (await db.session.findUniqueOrThrow({ where: { id }, select: { openingSenderClient: true } })).openingSenderClient;
  const pass = async (id: string) =>
    (await db.session.findUniqueOrThrow({ where: { id }, select: { overCapacityTurnId: true } })).overCapacityTurnId;
  async function open(r: Machine, bearer: string, headers: Record<string, string> = APP): Promise<string> {
    const reply = await api('POST', '/api/sessions', bearer, { prompt: 'Look at the failing build', workspaceId: uuidToBase62(r.workspaceId) }, headers);
    assert.equal(reply.status, 201, reply.text);
    return toUuid(String(reply.json.id));
  }

  await t.test('(1) a person\'s queued message and a person\'s new session go before older work nobody is waiting on', async () => {
    const r = await runner('busy', 1);
    const running = await session(r, 'running', RunStatus.RUNNING);
    // Oldest first, so without the person rule each of these would be claimed before the person's.
    const taskRun = await session(r, 'a task list run', RunStatus.PENDING, { runSource: SessionRunSource.TASK_LIST_AUTO });
    const tokenMessage = await ranWithQueuedMessage(r, 'a message a token sent', null);
    const tokenNew = await session(r, 'a token opened this', RunStatus.PENDING, { ownerLastSentAt: new Date() });
    const personMessage = await ranWithQueuedMessage(r, 'the person asked again', 'ios');
    const feishuMessage = await ranWithQueuedMessage(r, 'the person wrote in Feishu', 'feishu');
    const personNew = await session(r, 'the person opened this', RunStatus.PENDING, { openingSenderClient: 'web' });

    assert.equal(await claim(r), null, 'the runner is full');
    const order: Array<string | null> = [];
    let last: string = running;
    for (let i = 0; i < 6; i += 1) {
      await finish(last);
      last = claimedId(await claim(r))!;
      order.push(last);
    }
    assert.deepEqual(order, [personMessage, feishuMessage, personNew, taskRun, tokenMessage, tokenNew],
      'the person\'s work first, oldest first; then the rest, a token\'s included, oldest first');
  });

  await t.test('(2) a person\'s new session in the app starts over a full runner\'s limit', async () => {
    const r = await runner('full', 1);
    await session(r, 'running', RunStatus.RUNNING);
    const waiting = await session(r, 'a task waits for the slot', RunStatus.PENDING, { runSource: SessionRunSource.TASK_LIST_AUTO });
    const id = await open(r, login);
    const passTurn = await pass(id);
    assert.ok(passTurn, 'the new session holds a pass over the limit');
    const claimed = await claim(r);
    assert.equal(claimedId(claimed), id, 'it is claimed at once, over the limit');
    assert.equal(claimed!.overCapacity, true);
    assert.equal(toUuid(String(claimed!.overCapacityTurnId)), passTurn);
    assert.equal(await claim(r), null, 'the task still waits for a free slot');
    assert.ok(waiting);
  });

  await t.test('(3) no pass with a free slot, from a token or a session, or on a runner that cannot run over its limit', async () => {
    const free = await runner('free', 2);
    await session(free, 'running', RunStatus.RUNNING);
    assert.equal(await pass(await open(free, login)), null, 'a free slot needs no pass');

    const full = await runner('full-again', 1);
    const running = await session(full, 'running', RunStatus.RUNNING);
    const pat = (await new PatService(db as unknown as PrismaService).issue(aliceId, {
      name: 'every scope', scopes: [...PAT_SCOPES], expiresInDays: 90, createdVia: 'WEB',
    })).token;
    const byToken = await open(full, pat);
    assert.equal(await pass(byToken), null, 'a token\'s session waits its turn');
    assert.equal(await opener(byToken), null, '...and is not first in line');
    const bySession = await open(full, login, { ...APP, 'x-orbit-session-id': uuidToBase62(running) });
    assert.equal(await pass(bySession), null, 'a session on the person\'s behalf waits its turn');
    assert.equal(await opener(bySession), null, '...and is not first in line');

    const old = await runner('old', 1, ['source-pin/v1']);
    await session(old, 'running', RunStatus.RUNNING);
    assert.equal(await pass(await open(old, login)), null, 'a runner too old to run over its limit: queued, not refused');
  });

  await t.test('(4) an opening held for its translation gets the pass when it is released', async () => {
    const r = await runner('translated', 1);
    await session(r, 'running', RunStatus.RUNNING);
    // As createWithHeldOpening leaves it: the app's opening, HELD while it is translated (here: its translation failed).
    const id = await session(r, 'bonjour', RunStatus.PENDING, { openingSenderClient: 'android' });
    const held = await db.conversationTurn.create({
      data: {
        sessionId: id, seq: 1, clientTurnId: openingTurnKey(id), kind: 'message', content: 'bonjour', status: 'HELD',
        displayPrompt: 'bonjour', translationState: 'FAILED', translationLang: 'fr',
      },
    });
    assert.equal(await claim(r), null, 'a held opening is not claimed');
    const sent = await api('POST', `/api/sessions/${uuidToBase62(id)}/turns/${uuidToBase62(held.id)}/translation/send-as-written`, login);
    assert.ok(sent.status === 200 || sent.status === 201, sent.text);
    assert.equal(await pass(id), held.id, 'released, it holds a pass for its opening');
    const claimed = await claim(r);
    assert.equal(claimedId(claimed), id, 'and starts at once, over the limit');
    assert.equal(claimed!.overCapacity, true);
  });

  await t.test('(5) a Scheduled page chat opened in the app is first in line and starts over the limit', async () => {
    const r = await runner('page-chat', 1);
    await session(r, 'running', RunStatus.RUNNING);
    const reply = await api('POST', '/api/schedules/chat', login, { workspaceId: uuidToBase62(r.workspaceId), text: 'What runs tonight?' }, APP);
    assert.equal(reply.status, 200, reply.text);
    const id = toUuid(String(reply.json.sessionId));
    assert.equal(await opener(id), 'web');
    assert.ok(await pass(id), 'the page chat holds a pass');
    assert.equal(claimedId(await claim(r)), id);
  });

  await t.test('(6) the claim\'s turn check uses conversation_turn_person_waiting_idx', async () => {
    await sql.query('BEGIN');
    try {
      await sql.query('SET LOCAL enable_seqscan = off');
      const plan = await sql.query(`EXPLAIN SELECT 1 FROM "conversation_turn" waiting
         WHERE waiting."session_id" = $1::uuid
           AND waiting."status" = 'PENDING' AND waiting."sender_client" IN ('web', 'ios', 'macos', 'android', 'feishu', 'dingtalk')`, [randomUUID()]);
      const text = plan.rows.map((row: Record<string, string>) => row['QUERY PLAN']).join('\n');
      assert.match(text, /conversation_turn_person_waiting_idx/, text);
    } finally {
      await sql.query('ROLLBACK');
    }
  });
});
