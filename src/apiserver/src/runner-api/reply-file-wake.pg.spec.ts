/**
 * A reply that links files its runner could not attach is followed by a turn nobody sent, through the runner door
 * `POST /api/runner/sessions/:id/reply-file-wake` (reply-file-wake.ts), against the production apiserver —
 * `build/main.js`, the whole AppModule, run as a child process — over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/reply-file-wake.pg.spec.ts
 *
 * A runner is played over its own door with its token, the owner over theirs. What it is held to:
 *
 *   1. the wake asked for before the reply's turn is reported complete is one queued turn carrying the runner's
 *      words under `reply-file-wake:v1:<turn>`; that completion then answers RUNNING, the session never reads
 *      AWAITING_INPUT and the owner's list never reads it idle, and the inbox hands the turn to the same engine. The
 *      session's row previews it as Orbit's message, not the person's. Asked for again, it is still one turn;
 *   2. the control: the same completion with no wake asked for parks the session (AWAITING_INPUT);
 *   3. the turn that answered a wake is not corrected again: DROPPED, nothing queued, and its completion parks;
 *   4. nothing is queued for a turn that is not the session's, for a session that has ended, or for another
 *      account's runner; and no caller's own message may take the key.
 *
 * Not destructive: every row belongs to an account this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { JwtService } from '@nestjs/jwt';
import { SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver, type Reply } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { wordSql } from '../test-support/session-word';
import { replyFileWakeTurnId } from './reply-file-wake';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const CAPABLE = ['source-pin/v1'];

/** What the runner tells the agent (runner-go reply_attachments.go `selfFix`). */
const MESSAGE = '[Orbit: your last reply linked a file the user cannot open: `file:///home/orbit/site/web/shot.png` is outside '
  + 'the directories a reply can link from. Only a file inside `/home/orbit/work`, `/root/.orbit/uploads/s` is attached: '
  + 'copy it into one of them and link the copy. Do it now, then reply with the corrected links only.]';

test('a reply whose files could not be attached is followed by a turn that keeps the session running', {
  skip: !URL_, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const beats = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await beats.connect();
  const db: PrismaClient = prismaClientFor(url);
  const jwtSecret = `reply-file-wake-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });
  let server: Apiserver | undefined;
  let beating: ReturnType<typeof setInterval> | undefined;
  t.after(async () => {
    if (beating) clearInterval(beating);
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await beats.end().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  type Machine = { id: string; ownerId: string; workspaceId: string; token: string };
  const machines: Machine[] = [];
  async function account(name: string): Promise<{ ownerId: string; login: string }> {
    const ownerId = randomUUID();
    const email = `${name}-${RUN}@reply-file-wake.test`;
    await db.user.create({ data: { id: ownerId, email, name, passwordHash: 'x' } });
    return { ownerId, login: await jwt.signAsync({ sub: ownerId, email }) };
  }
  async function machine(ownerId: string, name: string): Promise<Machine> {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    await db.runner.create({
      data: {
        id, ownerId, name: `${name}-${RUN}`, tokenHash: sha256(token), status: 'ONLINE', lastHeartbeatAt: new Date(),
        maxConcurrent: 8, capabilities: CAPABLE, capabilitiesReportedAt: new Date(), heartbeatDraining: false,
      },
    });
    const workspaceId = randomUUID();
    await db.workspace.create({ data: { id: workspaceId, ownerId, runnerId: id, name: `${name}-${RUN}`, enabled: true } });
    const m = { id, ownerId, workspaceId, token };
    machines.push(m);
    return m;
  }
  // The reaper ends a RUNNING session whose runner stopped heartbeating. These stay online the whole run.
  const beat = () => beats.query(
    `UPDATE "runner" SET "last_heartbeat_at" = clock_timestamp() WHERE "id" = ANY($1::uuid[])`,
    [machines.map((m) => m.id)],
  ).catch(() => undefined);
  beating = setInterval(() => void beat(), 3_000);

  type Run = { id: string; lease: { owner: string; generation: string }; m: Machine };
  const seqs = new Map<string, number>();
  /** A session on `m` that has run before, its inbox held by the engine process `lease` names. */
  async function session(m: Machine, status: RunStatus, extra: Record<string, unknown> = {}): Promise<Run> {
    const id = randomUUID();
    const lease = { owner: randomUUID(), generation: randomUUID() };
    await db.session.create({
      data: {
        id, ownerId: m.ownerId, creatorId: m.ownerId, workspaceId: m.workspaceId, assignedRunnerId: m.id,
        title: `reply files ${status.toLowerCase()} ${RUN}`, prompt: 'draw the mocks', provider: 'claude', providerBuiltin: true,
        engine: 'claude', turnState: turnStateOfWord(status), dispatchOrigin: SessionDispatchOrigin.USER, startsTaskWork: false,
        startedAt: new Date(Date.now() - 10 * 60_000), runtimeSessionId: randomUUID(), numTurns: 1,
        inboxLeaseOwner: lease.owner, inboxLeaseGeneration: lease.generation,
        ...extra,
      },
    });
    await sql.query(
      `INSERT INTO "inbox_lease_generation" ("generation", "session_id", "lease_owner") VALUES ($1::uuid, $2::uuid, $3::uuid)`,
      [lease.generation, id, lease.owner],
    );
    return { id, lease, m };
  }
  /** A message the person sent, handed to `s`'s engine process: the turn whose reply links the files. */
  async function runningTurn(s: Run): Promise<string> {
    const id = randomUUID();
    const seq = (seqs.get(s.id) ?? 0) + 1;
    seqs.set(s.id, seq);
    await db.conversationTurn.create({
      data: { id, sessionId: s.id, seq, clientTurnId: randomUUID(), kind: 'message', status: 'PENDING', content: 'show me the mocks' },
    });
    await running(s, id);
    return id;
  }
  async function running(s: Run, turnId: string) {
    await sql.query(
      `UPDATE "conversation_turn" SET "status" = 'IN_FLIGHT', "delivered_at" = now(), "lease_deadline_at" = now() + interval '5 minutes',
              "lease_generation" = $2::uuid WHERE "id" = $1::uuid`,
      [turnId, s.lease.generation]);
  }
  async function event(s: Run, turnId: string, type: string, text: string) {
    const seq = (seqs.get(`${s.id}:events`) ?? 0) + 1;
    seqs.set(`${s.id}:events`, seq);
    const posted = await runnerCall(s.m, 'POST', `/api/runner/sessions/${uuidToBase62(s.id)}/events`, {
      leaseOwner: s.lease.owner,
      events: [{ seq, type, turnId, ts: new Date().toISOString(), payload: { text } }],
    });
    assert.equal(posted.status, 202, posted.text);
  }

  const one = await account('owner');
  const other = await account('another-account');
  server = await startApiserver(url, jwtSecret);
  const runnerCall = (m: Machine, method: string, route: string, body?: unknown): Promise<Reply> =>
    call(server!, method, route, m.token, body, { 'x-orbit-runner-caller': 'mcp' });
  const owner = (method: string, route: string, body?: unknown): Promise<Reply> => call(server!, method, route, one.login, body);
  const wake = (s: Run, turnId: string, by: Machine = s.m) =>
    runnerCall(by, 'POST', `/api/runner/sessions/${uuidToBase62(s.id)}/reply-file-wake`, { turnId: uuidToBase62(turnId), message: MESSAGE });
  const complete = (s: Run, turnId: string) =>
    runnerCall(s.m, 'POST', `/api/runner/sessions/${uuidToBase62(s.id)}/turn-complete`, {
      turnId: uuidToBase62(turnId), leaseOwner: s.lease.owner, status: 'SUCCEEDED', result: 'done', numTurns: 1, costUsd: 0,
    });
  const inbox = (s: Run) => runnerCall(s.m, 'GET',
    `/api/runner/sessions/${uuidToBase62(s.id)}/inbox?leaseGeneration=${s.lease.generation}`);
  const statusOf = async (id: string) =>
    (await sql.query<{ status: string }>(`SELECT ${wordSql()} AS status FROM "session" WHERE "id" = $1::uuid`, [id])).rows[0].status;
  const turnsOf = (s: Run) => db.conversationTurn.findMany({ where: { sessionId: s.id }, orderBy: { seq: 'asc' } });
  async function row(s: Run): Promise<Record<string, any>> {
    const list = await owner('GET', '/api/sessions?view=open');
    assert.equal(list.status, 200, list.text);
    const found = (list.json as Array<Record<string, any>>).find((x) => toUuid(String(x.id)) === s.id);
    assert.ok(found, 'the session is in the owner’s list');
    return found;
  }

  const runner = await machine(one.ownerId, 'the-machine');
  const stranger = await machine(other.ownerId, 'another-accounts-machine');
  await beat();

  await t.test('1. the wake is one turn, the completion keeps the session running, and the same engine reads it', async () => {
    const s = await session(runner, RunStatus.RUNNING);
    const replied = await runningTurn(s);
    await event(s, replied, 'assistant', '![mock](file:///home/orbit/site/web/shot.png)');

    const asked = await wake(s, replied);
    assert.equal(asked.status, 200, asked.text);
    assert.equal(asked.json?.outcome, 'ENQUEUED', asked.text);
    const again = await wake(s, replied);
    assert.equal(again.json?.outcome, 'ENQUEUED', again.text);

    const turns = await turnsOf(s);
    assert.equal(turns.length, 2, 'asked for twice, the wake is not one turn');
    const fix = turns[1];
    assert.deepEqual(
      [fix.clientTurnId, fix.kind, fix.status, fix.content, fix.byPerson],
      [replyFileWakeTurnId(replied), 'message', 'PENDING', MESSAGE, false],
    );
    assert.equal(toUuid(String(asked.json?.turnId)), fix.id);
    assert.equal(await statusOf(s.id), 'RUNNING');

    const done = await complete(s, replied);
    assert.equal(done.status, 200, done.text);
    assert.equal(done.json?.status, 'RUNNING', 'the completion did not keep the slot for the turn that fixes the reply');
    assert.equal(await statusOf(s.id), 'RUNNING', 'the session was parked between the reply and its fix');
    const listed = await row(s);
    assert.notEqual(listed.phase, 'IDLE', `the owner's list reads the session idle between the reply and its fix: ${JSON.stringify(listed.phase)}`);
    // The row previews the message that is waiting, and says it is Orbit's and not the person's.
    const stored = await db.session.findUniqueOrThrow({ where: { id: s.id } });
    assert.equal(stored.lastUserText, MESSAGE);
    assert.notEqual(stored.lastUserFromOrbit, null, 'the session list would preview the wake as the person’s message');

    const handed = await inbox(s);
    assert.equal(handed.status, 200, handed.text);
    assert.equal(toUuid(String(handed.json?.turnId)), fix.id, `the inbox handed out something else: ${handed.text}`);
    assert.ok(String(handed.json?.content ?? '').startsWith(MESSAGE), `the delivered turn is not the runner's words: ${handed.text}`);
  });

  await t.test('2. the control: with no wake asked for, the same completion parks the session', async () => {
    const s = await session(runner, RunStatus.RUNNING);
    const replied = await runningTurn(s);
    await event(s, replied, 'assistant', '![mock](file:///home/orbit/site/web/shot.png)');
    const done = await complete(s, replied);
    assert.equal(done.status, 200, done.text);
    assert.equal(done.json?.status, 'AWAITING_INPUT');
    assert.equal(await statusOf(s.id), 'AWAITING_INPUT');
  });

  await t.test('3. the turn that answered a wake is not corrected again', async () => {
    const s = await session(runner, RunStatus.RUNNING);
    const replied = await runningTurn(s);
    await event(s, replied, 'assistant', '![mock](file:///home/orbit/site/web/shot.png)');
    assert.equal((await wake(s, replied)).json?.outcome, 'ENQUEUED');
    assert.equal((await complete(s, replied)).json?.status, 'RUNNING');
    const handed = await inbox(s);
    const fix = toUuid(String(handed.json?.turnId));
    assert.equal(fix, (await turnsOf(s))[1].id, `the inbox handed out something else: ${handed.text}`);
    await event(s, fix, 'user', String(handed.json?.content));
    await event(s, fix, 'assistant', '![mock](still-not-there.png)');

    const second = await wake(s, fix);
    assert.equal(second.status, 200, second.text);
    assert.equal(second.json?.outcome, 'DROPPED', second.text);
    assert.equal((await turnsOf(s)).length, 2, 'a correction was queued for the turn that answered one');
    const done = await complete(s, fix);
    assert.equal(done.json?.status, 'AWAITING_INPUT', done.text);
    assert.equal(await statusOf(s.id), 'AWAITING_INPUT');
  });

  await t.test('4. nothing is queued for a turn that is not the session’s, an ended session or another account’s runner', async () => {
    const s = await session(runner, RunStatus.RUNNING);
    const replied = await runningTurn(s);
    const elsewhere = await session(runner, RunStatus.RUNNING);
    const theirs = await runningTurn(elsewhere);

    const foreign = await wake(s, theirs);
    assert.equal(foreign.status, 200, foreign.text);
    assert.equal(foreign.json?.outcome, 'DROPPED', foreign.text);
    const refused = await wake(s, replied, stranger);
    assert.ok(refused.status === 403 || refused.status === 404, `another account's runner was answered ${refused.status}: ${refused.text}`);

    const ended = await session(runner, RunStatus.CANCELLED, { endReason: 'ended', finishedAt: new Date() });
    const last = await runningTurn(ended);
    const late = await wake(ended, last);
    assert.equal(late.status, 200, late.text);
    assert.equal(late.json?.outcome, 'DROPPED', late.text);

    for (const run of [s, ended]) {
      assert.equal((await turnsOf(run)).length, 1, 'a refused wake queued a turn');
    }
    const invalid = await runnerCall(runner, 'POST', `/api/runner/sessions/${uuidToBase62(s.id)}/reply-file-wake`, { turnId: uuidToBase62(replied) });
    assert.equal(invalid.status, 400, invalid.text);

    // The key is the server's: a message of the owner's own may not be filed under it.
    const taken = await owner('POST', `/api/sessions/${uuidToBase62(s.id)}/turns`, {
      content: 'mine', clientTurnId: replyFileWakeTurnId(replied),
    });
    assert.equal(taken.status, 400, taken.text);
    assert.match(taken.text, /reply-file-wake:v1:/);
  });
});
