/**
 * `orbit_model_token` on real PostgreSQL (docs/orbit-models-design.md §5.1): tokens minted for sessions the real doors
 * made, asked of the real /api/gw/models controller, with a stand-in where DeepSeek stands.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/orbit-model-token.pg.spec.ts
 *
 *  (1) Only the token's hash is stored, for one session, person and account.
 *  (2) A token is refused once its session ended (SessionsService.end), was deleted, or moved to another account or
 *      provider; once its account is disabled (AdminController.setDisabled; good again when enabled); after 7 days;
 *      and for another session. Each time nothing reaches DeepSeek.
 *  (3) The account's id at DeepSeek is random, one for each account, and the same at every request, the first two
 *      made at once included.
 *  (4) A person leaving a team, or closing their account, takes the token from them.
 *
 * It only adds rows, and refuses to run anywhere but the disposable server `coordinator-pg-test-safety` identifies.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { RunnerStatus } from '@prisma/client';
import { Client } from 'pg';

import { DisabledAccounts } from '../auth/disabled-accounts';
import { handoverMemberWork } from '../auth/work-people';
import type { AuthUser } from '../common/current-user.decorator';
import { generateToken, sha256 } from '../common/crypto.util';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { PrismaService } from '../prisma/prisma.service';
import { prismaClientFor } from '../prisma/prisma-client';
import { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { AccountClosure } from '../users/account-closure';
import { AdminController } from '../users/admin.controller';
import { mintOrbitModelToken, ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV } from './orbit-models';
import { OrbitModelsGatewayController } from './orbit-models-gateway.controller';
import { OrbitModelsGatewayService } from './orbit-models-gateway.service';
import { ProviderPlanUsageService } from './plan-usage.service';

const URL = process.env.COORDINATOR_PG_URL;
const DAY = 24 * 60 * 60 * 1000;
const realtime = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as RealtimeService;

const suite = URL ? test : test.skip;

suite('orbit_model_token, on real PostgreSQL', { timeout: 600_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const client = new Client({ connectionString: URL });
  await client.connect();
  await verifyCoordinatorPgIdentity(client);
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  process.env[ORBIT_MODELS_FLAG] = 'true';
  process.env[ORBIT_MODELS_KEY_ENV] = 'sk-orbit-model-token-pg-spec';
  const sessions = new SessionsService(prisma, new QueueService(prisma, realtime, new ProviderPlanUsageService(realtime)), realtime);
  const disabledAccounts = new DisabledAccounts(prisma);
  const admin = new AdminController(prisma, {} as never, {} as never, disabledAccounts);

  /** The id each request reached DeepSeek with. */
  const seen: string[] = [];
  const upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push((JSON.parse(Buffer.concat(chunks).toString('utf8')) as { metadata: { user_id: string } }).metadata.user_id);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('event: message_start\ndata: {"type":"message_start"}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n');
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const gateway = new OrbitModelsGatewayService(prisma, `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`);
  gateway.funds = async () => ({ currency: 'USD', gross: 50_000_000n, paying: true });

  @Module({ controllers: [OrbitModelsGatewayController], providers: [{ provide: OrbitModelsGatewayService, useValue: gateway }] })
  class Doors {}
  const app = await NestFactory.create(Doors, { bodyParser: false, logger: false, abortOnError: false });
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()).replace('[::1]', '127.0.0.1');

  t.after(async () => {
    await app.close();
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
    await db.$disconnect();
    await client.end();
  });

  async function person(name: string): Promise<{ id: string; workspaceId: string }> {
    const id = randomUUID();
    await db.user.create({ data: { id, email: `${name}-${id}@orbit-model-token.invalid`, name, passwordHash: 'x' } });
    return workplace(id, name);
  }

  /** A runner and a workspace in the account `id`. */
  async function workplace(id: string, name: string): Promise<{ id: string; workspaceId: string }> {
    const runnerId = randomUUID();
    const workspaceId = randomUUID();
    await db.runner.create({
      data: { id: runnerId, ownerId: id, name, tokenHash: sha256(generateToken(32)), status: RunnerStatus.ONLINE, maxConcurrent: 4, lastHeartbeatAt: new Date() },
    });
    await db.workspace.create({ data: { id: workspaceId, ownerId: id, runnerId, name, enabled: true, workDir: `/tmp/${name}` } });
    return { id, workspaceId };
  }

  /** A session of theirs on Orbit models, and a token minted for it. */
  async function onOrbitModels(who: { id: string; workspaceId: string }, now = new Date(), member = who.id): Promise<{ sessionId: string; token: string }> {
    const sessionId = (await sessions.create(who.id, { prompt: 'hello', title: 'Orbit models', workspaceId: who.workspaceId, provider: 'claude' } as never, { requestedById: member })).id;
    // Set by hand: no door gives a session this provider yet.
    const session = await db.session.update({ where: { id: sessionId }, data: { provider: 'orbit-models' } });
    return { sessionId, token: await mintOrbitModelToken(db, session, now) };
  }

  const ask = async (token: string, headers: Record<string, string> = {}): Promise<number> => {
    const res = await fetch(`${base}/api/gw/models/v1/messages`, {
      method: 'POST', headers: { 'x-api-key': token, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ model: 'deepseek-flash', max_tokens: 100, stream: true, messages: [{ role: 'user', content: 'hello' }] }),
    });
    await res.text();
    return res.status;
  };
  async function goesThrough(token: string, why: string, headers?: Record<string, string>): Promise<void> {
    const before = seen.length;
    assert.equal(await ask(token, headers), 200, why);
    assert.equal(seen.length, before + 1, why);
  }
  async function refused(token: string, status: number, why: string, headers?: Record<string, string>): Promise<void> {
    const before = seen.length;
    assert.equal(await ask(token, headers), status, why);
    assert.equal(seen.length, before, `${why}: the refused request reached DeepSeek`);
  }

  const root = await person('root');
  await db.user.update({ where: { id: root.id }, data: { role: 'ADMIN' } });
  const administrator: AuthUser = { ownerId: root.id, actorId: root.id, email: 'root@orbit-model-token.invalid' };
  const ann = await person('ann');

  await t.test('(1) only the hash is stored, for one session, person and account, and a second token leaves the first good', async () => {
    const { sessionId, token } = await onOrbitModels(ann);
    const { rows } = await client.query('SELECT * FROM orbit_model_token WHERE session_id = $1', [sessionId]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].token_hash, sha256(token));
    assert.equal(rows[0].user_id, ann.id);
    assert.equal(rows[0].account_id, ann.id);
    assert.equal(rows[0].expires_at.getTime() - rows[0].created_at.getTime() > 7 * DAY - 60_000, true);
    assert.ok(!JSON.stringify(rows[0]).includes(token.slice('orbit-gwm-'.length)), 'the token itself is stored');
    await goesThrough(token, 'a token just minted');
    const second = await mintOrbitModelToken(db, await db.session.findUniqueOrThrow({ where: { id: sessionId } }), new Date());
    await goesThrough(second, 'the second token');
    await goesThrough(token, 'the first, which a warm engine may still hold');
  });

  await t.test('(2a) the session ends, or is deleted: its token is refused', async () => {
    const ended = await onOrbitModels(ann);
    await goesThrough(ended.token, 'before the end');
    await sessions.end(ann.id, ended.sessionId);
    await refused(ended.token, 401, 'the session ended');

    const gone = await onOrbitModels(ann);
    await db.session.delete({ where: { id: gone.sessionId } });
    await refused(gone.token, 401, 'the session was deleted');
    assert.equal(await db.orbitModelToken.count({ where: { sessionId: gone.sessionId } }), 0);
  });

  await t.test('(2b) its account is disabled: refused, and good again once enabled', async () => {
    const { token } = await onOrbitModels(ann);
    await admin.setDisabled(administrator, ann.id, { disabled: true });
    await refused(token, 403, 'the account is disabled');
    await admin.setDisabled(administrator, ann.id, { disabled: false });
    await goesThrough(token, 'the account is enabled again');
  });

  await t.test('(2c) after 7 days it is refused, and the next one minted deletes it', async () => {
    const { sessionId, token } = await onOrbitModels(ann, new Date(Date.now() - 7 * DAY + 60_000));
    await goesThrough(token, 'a minute short of 7 days');
    await client.query(`UPDATE orbit_model_token SET expires_at = expires_at - interval '1 minute' WHERE session_id = $1`, [sessionId]);
    await refused(token, 401, '7 days old');
    await mintOrbitModelToken(db, await db.session.findUniqueOrThrow({ where: { id: sessionId } }), new Date());
    await refused(token, 401, '7 days old, beside a new one');
    assert.equal(await db.orbitModelToken.count({ where: { sessionId } }), 1);
  });

  await t.test('(2d) it is good for its own session alone', async () => {
    const one = await onOrbitModels(ann);
    const other = await onOrbitModels(ann);
    await goesThrough(one.token, 'naming its own session', { 'x-orbit-session-id': one.sessionId });
    await refused(one.token, 401, 'naming another session of the same person', { 'x-orbit-session-id': other.sessionId });
    await sessions.end(ann.id, one.sessionId);
    await refused(one.token, 401, 'its own session ended while the other is open');
    await goesThrough(other.token, 'the other session’s own token');
    // Nor for its own session once that is another's: on another provider, or in another account.
    await db.session.update({ where: { id: other.sessionId }, data: { provider: 'claude' } });
    await refused(other.token, 401, 'the session moved to another provider');
    await db.session.update({ where: { id: other.sessionId }, data: { provider: 'orbit-models' } });
    await client.query('UPDATE orbit_model_token SET account_id = $2 WHERE session_id = $1', [other.sessionId, root.id]);
    await refused(other.token, 401, 'minted while the session was another account’s');
  });

  await t.test('(3) an account has one random id at DeepSeek, whoever asks first', async () => {
    const bea = await person('bea');
    const { token } = await onOrbitModels(bea);
    seen.length = 0;
    assert.deepEqual(await Promise.all(Array.from({ length: 6 }, () => ask(token))), Array(6).fill(200));
    assert.equal(new Set(seen).size, 1, 'six first requests at once, and one id');
    const [hers] = seen;
    assert.equal((await db.account.findUniqueOrThrow({ where: { id: bea.id } })).orbitModelsUserId, hers);
    assert.ok(![bea.id, bea.workspaceId].includes(hers));
    await goesThrough((await onOrbitModels(ann)).token, 'another account');
    assert.notEqual(seen[seen.length - 1], hers);
  });

  await t.test('(4) a person who leaves a team, or closes their account, keeps no token', async () => {
    const [owner, member] = [await person('owner'), await person('member')];
    const teamId = randomUUID();
    await db.account.create({ data: { id: teamId, kind: 'TEAM', name: 'Team', slug: `team-${teamId}`, plan: 'TEAM', seats: 5 } });
    await db.accountMember.createMany({ data: [
      { accountId: teamId, userId: owner.id, role: 'OWNER' }, { accountId: teamId, userId: member.id, role: 'MEMBER' },
    ] });
    const { sessionId } = await onOrbitModels(await workplace(teamId, 'team'), new Date(), member.id);
    const token = await mintOrbitModelToken(db, await db.session.findUniqueOrThrow({ where: { id: sessionId } }), new Date());
    await goesThrough(token, 'the member’s session in the team');
    await db.$transaction((tx) => handoverMemberWork(tx, teamId, member.id));
    const held = await db.orbitModelToken.findMany({ where: { sessionId }, select: { userId: true, accountId: true } });
    assert.ok(held.length > 0 && held.every((row) => row.userId === owner.id && row.accountId === teamId), 'the session goes on as the owner’s');
    await goesThrough(token, 'the session, handed over');

    const own = await onOrbitModels(member);
    await new AccountClosure(prisma).close(member.id);
    assert.equal(await db.orbitModelToken.count({ where: { userId: member.id } }), 0);
    await refused(own.token, 401, 'the account is closed');
  });
});
