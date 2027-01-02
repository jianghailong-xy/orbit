/**
 * Hold, settle, expiry, availability, peak pricing, spend deduplication, erasure and admin usage for Orbit models
 * (docs/orbit-models-design.md §4, §5.3, §5.5, §6.4), on real PostgreSQL with a stand-in DeepSeek endpoint.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/providers/orbit-models-usage.pg.spec.ts
 *
 * Covers every acceptance criterion:
 *  (1) Default availability is zero; 20 concurrent requests with funds for 2 full + 1 lowered max_tokens hold never
 *      exceed what is available; < 4,000 floor refuses 402; free credit caps at 4 concurrent and paying caps at 16.
 *  (2) Every row of the table in §5.3 with exact charged_amount and deepseek_cost; settling twice changes nothing.
 *  (3) Amounts equal tokens times stored price to the last millionth; a later price change alters no old row or hold.
 *  (4) Deleting the session leaves its usage rows; erasing the account leaves no row naming it anywhere in the DB.
 *  (5) Session cost_usd and usage are written once; gatewayBooksSpend returns true and turn-complete skips booking.
 *  (6) Peak vs off-peak (including boundary-crossing, weekend, and Chinese holiday) charge the person identically and
 *      record 2x vs 1x DeepSeek cost.
 *  (7) Admin GET /api/admin/orbit-models/usage reports UTC days per currency without summing across currencies,
 *      refuses non-admins and PATs, and answers 404 when ORBIT_MODELS_ENABLED is off.
 */
import 'reflect-metadata';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { createServer, request as httpRequest, type ClientRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { Logger, Module } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient, RunnerStatus } from '@prisma/client';
import { ORBIT_MODEL_PRICES, RunEventType, RunStatus, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { AccountMemberships } from '../auth/account-memberships';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PAT_SCOPES, PatService } from '../auth/pat.service';
import { generateToken, sha256 } from '../common/crypto.util';
import { FilesService } from '../files/files.service';
import { pgAdapterFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { SessionsService } from '../sessions/sessions.service';
import { AccountClosure } from '../users/account-closure';
import { ACCOUNT_PURGE_GRACE_DAYS, AccountPurge } from '../users/account-purge';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { AdminOrbitModelsController } from './admin-orbit-models.controller';
import { gatewayBooksSpend } from './key-gateway';
import { mintOrbitModelToken, ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV, ORBIT_MODELS_PROVIDER_SLUG } from './orbit-models';
import { OrbitModelsGatewayController } from './orbit-models-gateway.controller';
import { OrbitModelsGatewayService } from './orbit-models-gateway.service';
import { estimateOrbitModelsInput, orbitModelsRequest } from './orbit-models-request';
import {
  availableForOrbitModels,
  ORBIT_MODELS_HOLD_TTL_MS,
  tokensCostMicros,
  toStoredPrice,
  type OrbitModelsFunds,
} from './orbit-models-usage';
import { ProviderPlanUsageService } from './plan-usage.service';

const URL_ = process.env.COORDINATOR_PG_URL;
const suite = URL_ ? test : test.skip;
const KEY = 'sk-orbit-models-usage-pg-secret-key';
const PROMPT = 'USAGE-PG-PROMPT-never-log';
const ANSWER = 'USAGE-PG-ANSWER-never-log';
const FLASH_USD = toStoredPrice(ORBIT_MODEL_PRICES.USD['deepseek-flash']);
const realtime = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as RealtimeService;

const sse = (...events: Array<Record<string, unknown>>) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const msgStart = (input: number, cached = 0) =>
  sse({ type: 'message_start', message: { id: 'msg_1', model: 'deepseek-flash', usage: { input_tokens: input, cache_read_input_tokens: cached, output_tokens: 0 } } });
const textDelta = (text = ANSWER) =>
  sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
const msgEnd = (output: number, input?: number, cached?: number) =>
  sse(
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: {
        output_tokens: output,
        ...(input === undefined ? {} : { input_tokens: input }),
        ...(cached === undefined ? {} : { cache_read_input_tokens: cached }),
      },
    },
    { type: 'message_stop' },
  );

interface UpstreamReq {
  body: Record<string, unknown>;
  closed: Promise<void>;
  isClosed: () => boolean;
}
interface UsageRow {
  id: string;
  account_id: string | null;
  user_id: string | null;
  session_id: string | null;
  model: string;
  state: string;
  currency: string;
  cached_input_price: string;
  input_price: string;
  output_price: string;
  estimated_input_tokens: string;
  held_max_tokens: number;
  cached_input_tokens: string;
  input_tokens: string;
  output_tokens: string;
  held_amount: string;
  charged_amount: string;
  deepseek_cost: string;
  peak: boolean;
  sent_at: Date;
  hold_expires_at: Date;
  expired_at: Date | null;
  ended_at: Date | null;
}

async function waitUntil(label: string, ok: () => boolean | Promise<boolean>, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await ok()) return;
    await sleep(10);
  }
  assert.fail(`timed out waiting for: ${label}`);
}

suite('orbit_model_usage: holds, settlement, expiry, peak pricing, erasure and admin totals', { timeout: 600_000 }, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL_);
  const sql = new Client({ connectionString: URL_ });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  // Requests sent at once wait for each other inside their transactions. On a slow machine Prisma's default allowance
  // (2 s to start, 5 s to finish) runs out, and a request that would be refused with 402 is answered 500.
  const db = new PrismaClient({ adapter: pgAdapterFor(URL_!), transactionOptions: { maxWait: 60_000, timeout: 60_000 } });
  const prisma = db as unknown as PrismaService;

  const logged: string[] = [];
  const keepLog = (...args: unknown[]) => void logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));

  process.env[ORBIT_MODELS_FLAG] = 'true';
  process.env[ORBIT_MODELS_KEY_ENV] = KEY;

  const jwtSecret = `orbit-models-usage-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  const sessions = new SessionsService(prisma, new QueueService(prisma, realtime, new ProviderPlanUsageService(realtime)), realtime);
  const runnerApi = new RunnerApiController(
    prisma,
    { notifySessionQueued: () => undefined } as unknown as QueueService,
    realtime,
    {} as never,
    {} as never,
    { expand: async (_ownerId: string, content?: string) => content } as never,
    { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
  );
  (runnerApi as unknown as { logger: { warn: (line: string) => void } }).logger.warn = () => undefined;

  let sent: UpstreamReq[] = [];
  let handler: (res: ServerResponse, req: UpstreamReq) => void | Promise<void> = (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(msgStart(10, 0) + textDelta() + msgEnd(3));
  };
  const upstream: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let closedFlag = false;
      const closed = new Promise<void>((resolve) => res.once('close', () => {
        closedFlag = !res.writableFinished;
        resolve();
      }));
      const item: UpstreamReq = {
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
        closed,
        isClosed: () => closedFlag,
      };
      sent.push(item);
      void handler(res, item);
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));

  const fundsByAccount = new Map<string, OrbitModelsFunds>();
  const gateway = new OrbitModelsGatewayService(prisma, `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`);
  gateway.funds = async (_tx, caller) => fundsByAccount.get(caller.accountId) ?? { currency: 'USD', gross: 0n, paying: false };
  const defaultClock = () => new Date('2026-12-30T00:30:00.000Z'); // off-peak Wednesday UTC
  gateway.clock = defaultClock;

  const memberships = new AccountMemberships(prisma);
  const pats = new PatService(prisma);
  @Module({
    controllers: [OrbitModelsGatewayController, AdminOrbitModelsController],
    providers: [
      Reflector,
      AdminRoleGuard,
      { provide: OrbitModelsGatewayService, useValue: gateway },
      { provide: PrismaService, useValue: prisma },
      { provide: JwtService, useValue: jwt },
      { provide: PatService, useValue: pats },
      { provide: AccountMemberships, useValue: memberships },
      {
        provide: JwtAuthGuard,
        useFactory: (j: JwtService, r: Reflector, p: PatService, m: AccountMemberships) =>
          new JwtAuthGuard(j, r, p, undefined, undefined, undefined, m),
        inject: [JwtService, Reflector, PatService, AccountMemberships],
      },
    ],
  })
  class TestDoors {}
  const app = await NestFactory.create(TestDoors, { bodyParser: false, logger: false, abortOnError: false });
  // NestFactory(..., { logger: false }) clears Logger.overrideLogger, so install our capture after creating the app.
  Logger.overrideLogger({ log: keepLog, warn: keepLog, error: keepLog, debug: keepLog, verbose: keepLog, fatal: keepLog });
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()).replace('[::1]', '127.0.0.1');

  t.after(async () => {
    delete process.env[ORBIT_MODELS_FLAG];
    delete process.env[ORBIT_MODELS_KEY_ENV];
    // First, so that a request a failed check left open ends, and the app can close.
    upstream.closeAllConnections();
    await app.close();
    await new Promise((resolve) => upstream.close(resolve));
    await db.$disconnect();
    await sql.end();
  });

  async function makeAccount(name: string, role: 'ADMIN' | 'MEMBER' = 'MEMBER') {
    const id = randomUUID();
    const email = `${name}-${id}@orbit-models-usage.invalid`;
    await db.user.create({ data: { id, email, name, role, passwordHash: 'x' } });
    const runnerId = randomUUID();
    const workspaceId = randomUUID();
    await db.runner.create({
      data: { id: runnerId, ownerId: id, name, tokenHash: sha256(generateToken(32)), status: RunnerStatus.ONLINE, maxConcurrent: 4, lastHeartbeatAt: new Date() },
    });
    await db.workspace.create({ data: { id: workspaceId, ownerId: id, runnerId, name, enabled: true, workDir: `/tmp/${name}` } });
    const bearer = await jwt.signAsync({ sub: id, email });
    return { id, email, runnerId, workspaceId, bearer };
  }

  async function makeSession(owner: { id: string; workspaceId: string }, memberId = owner.id, engine: 'opencode' | 'claude' = 'opencode') {
    const sessionId = (await sessions.create(owner.id, {
      prompt: PROMPT, title: 'Orbit models test', workspaceId: owner.workspaceId, engine, provider: engine,
    } as never, { requestedById: memberId })).id;
    const session = await db.session.update({
      where: { id: sessionId },
      data: { provider: ORBIT_MODELS_PROVIDER_SLUG, model: 'deepseek-flash' },
    });
    const token = await mintOrbitModelToken(db, session, new Date());
    return { sessionId, token };
  }

  function postMessage(
    token: string,
    body: Record<string, unknown> = { model: 'deepseek-flash', max_tokens: 32_000, stream: true, messages: [{ role: 'user', content: PROMPT }] },
    opts: { onData?: (chunk: string, stop: () => void) => void; onRequest?: (stop: () => void) => void } = {},
  ): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
    return new Promise((resolve, reject) => {
      let finished = false;
      const payload = JSON.stringify(body);
      const req = httpRequest(`${base}/api/gw/models/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': token, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) },
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          text += chunk;
          opts.onData?.(chunk, () => req.destroy());
        });
        const done = () => {
          if (finished) return;
          finished = true;
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text });
        };
        res.on('end', done);
        res.on('error', done);
        res.on('close', done);
      });
      req.on('error', (err) => {
        if (finished) return;
        finished = true;
        reject(err);
      });
      req.on('close', () => {
        if (finished) return;
        finished = true;
        reject(new Error('request closed'));
      });
      req.end(payload);
      opts.onRequest?.(() => req.destroy());
    });
  }

  async function usageRowsFor(accountId: string): Promise<UsageRow[]> {
    return (await sql.query<UsageRow>(
      `SELECT * FROM orbit_model_usage WHERE account_id = $1::uuid ORDER BY sent_at ASC, id ASC`, [accountId],
    )).rows;
  }

  async function usageRowsForSession(sessionId: string): Promise<UsageRow[]> {
    return (await sql.query<UsageRow>(
      `SELECT * FROM orbit_model_usage WHERE session_id = $1::uuid ORDER BY sent_at ASC, id ASC`, [sessionId],
    )).rows;
  }

  async function references(entityId: string): Promise<Map<string, number>> {
    const columns = (await sql.query<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT c.table_name, c.column_name, c.data_type FROM information_schema.columns c
         JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = current_schema()
          AND (c.data_type IN ('uuid', 'text', 'character varying', 'jsonb', 'json') OR c.data_type = 'ARRAY')
        ORDER BY 1, 2`,
    )).rows;
    const found = new Map<string, number>();
    for (const { table_name: table, column_name: column, data_type: type } of columns) {
      const where = type === 'uuid'
        ? `"${column}" = $1::uuid`
        : `strpos("${column}"::text, $1) > 0 OR strpos("${column}"::text, $2) > 0`;
      const values = type === 'uuid' ? [entityId] : [entityId, uuidToBase62(entityId)];
      const n = (await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}" WHERE ${where}`, values)).rows[0].n;
      if (n > 0) found.set(`${table}.${column}`, n);
    }
    return found;
  }

  const baseBody = { model: 'deepseek-flash', max_tokens: 32_000, stream: true, messages: [{ role: 'user', content: PROMPT }] };
  const est = BigInt(estimateOrbitModelsInput(orbitModelsRequest(baseBody, 'deepseek-flash', '')));
  const fullHold = tokensCostMicros({ cachedInput: 0n, input: est, output: 32_000n }, FLASH_USD);
  const partial10k = tokensCostMicros({ cachedInput: 0n, input: est, output: 10_000n }, FLASH_USD);
  const admin = await makeAccount('admin', 'ADMIN');

  await t.test('(1) default availability is zero; 20 concurrent requests never hold past available; 4,000 floor and 4/16 concurrency limits', async () => {
    const deployed = new OrbitModelsGatewayService(prisma, 'http://127.0.0.1:1');
    const zero = await availableForOrbitModels(prisma as never, { accountId: admin.id, userId: admin.id, sessionId: randomUUID() }, defaultClock(), deployed.funds);
    assert.equal(zero.available, 0n);
    assert.equal(zero.currency, 'USD');

    // Default funds reject 402 billing_error without touching DeepSeek.
    const empty = await makeAccount('empty');
    const emptySession = await makeSession(empty);
    sent = [];
    const savedFunds = gateway.funds;
    gateway.funds = deployed.funds;
    const refusedZero = await postMessage(emptySession.token, baseBody);
    gateway.funds = savedFunds;
    assert.equal(refusedZero.status, 402);
    assert.equal(JSON.parse(refusedZero.body).error.type, 'billing_error');
    assert.equal(refusedZero.headers['x-should-retry'], 'false');
    assert.equal(sent.length, 0);
    assert.equal((await usageRowsFor(empty.id)).length, 0);

    // Below 4,000 output tokens floor: refused 402 billing_error with nothing sent.
    const floorAcc = await makeAccount('floor');
    const floorSession = await makeSession(floorAcc);
    fundsByAccount.set(floorAcc.id, { currency: 'USD', gross: tokensCostMicros({ cachedInput: 0n, input: est, output: 3_999n }, FLASH_USD), paying: true });
    sent = [];
    const refusedFloor = await postMessage(floorSession.token, baseBody);
    assert.equal(refusedFloor.status, 402);
    assert.equal(JSON.parse(refusedFloor.body).error.type, 'billing_error');
    assert.match(JSON.parse(refusedFloor.body).error.message, /4,000/);
    assert.equal(sent.length, 0);
    assert.equal((await usageRowsFor(floorAcc.id)).length, 0);

    // 20 requests at once with enough for 2 full (32,000) + 1 lowered (10,000) hold.
    const raceAcc = await makeAccount('race');
    const raceSession = await makeSession(raceAcc);
    const budget = 2n * fullHold + partial10k;
    fundsByAccount.set(raceAcc.id, { currency: 'USD', gross: budget, paying: true });
    sent = [];
    let releaseRace!: () => void;
    const raceGate = new Promise<void>((resolve) => { releaseRace = resolve; });
    handler = async (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(msgStart(10, 0));
      await raceGate;
      res.end(textDelta() + msgEnd(3));
    };
    const all20 = Array.from({ length: 20 }, () => postMessage(raceSession.token, baseBody));
    const settled20 = Promise.all(all20);
    await waitUntil('3 winning requests reach upstream', () => sent.length === 3);
    // Give the other 17 refusals time to finish committing/returning before inspecting live HELD rows.
    const finishedCount = { value: 0 };
    all20.forEach((p) => { void p.then(() => { finishedCount.value += 1; }); });
    await waitUntil('17 requests refused 402', () => finishedCount.value === 17);

    const liveHolds = (await sql.query<{ n: number; sum_held: string }>(
      `SELECT count(*)::int AS n, COALESCE(SUM(held_amount), 0)::text AS sum_held
         FROM orbit_model_usage WHERE account_id = $1::uuid AND state = 'HELD'`, [raceAcc.id],
    )).rows[0];
    assert.equal(liveHolds.n, 3);
    assert.ok(BigInt(liveHolds.sum_held) <= budget, `sum of holds ${liveHolds.sum_held} exceeded budget ${budget}`);
    assert.equal(BigInt(liveHolds.sum_held), budget);
    assert.deepEqual(sent.map((r) => r.body.max_tokens).sort((a, b) => Number(a) - Number(b)), [10_000, 32_000, 32_000]);
    const availNow = await availableForOrbitModels(prisma as never, { accountId: raceAcc.id, userId: raceAcc.id, sessionId: raceSession.sessionId }, defaultClock(), gateway.funds);
    assert.equal(availNow.available, 0n);

    releaseRace();
    const responses20 = await settled20;
    assert.equal(responses20.filter((r) => r.status === 200).length, 3);
    assert.equal(responses20.filter((r) => r.status === 402).length, 17);

    // Free credit concurrency limit: 4 at once, 5th and 6th get 429 rate_limit_error.
    const freeAcc = await makeAccount('free-cap');
    const freeSession = await makeSession(freeAcc);
    fundsByAccount.set(freeAcc.id, { currency: 'USD', gross: 10_000_000n, paying: false });
    sent = [];
    let releaseFree!: () => void;
    const freeGate = new Promise<void>((resolve) => { releaseFree = resolve; });
    handler = async (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(msgStart(10, 0));
      await freeGate;
      res.end(textDelta() + msgEnd(2));
    };
    const free6 = Array.from({ length: 6 }, () => postMessage(freeSession.token, baseBody));
    await waitUntil('4 free requests reach upstream', () => sent.length === 4);
    await sleep(100);
    assert.equal(sent.length, 4);
    releaseFree();
    const freeResponses = await Promise.all(free6);
    assert.equal(freeResponses.filter((r) => r.status === 200).length, 4);
    assert.equal(freeResponses.filter((r) => r.status === 429).length, 2);

    // Paying concurrency limit: 16 at once, 17th and 18th get 429 rate_limit_error.
    const paidAcc = await makeAccount('paid-cap');
    const paidSession = await makeSession(paidAcc);
    fundsByAccount.set(paidAcc.id, { currency: 'USD', gross: 50_000_000n, paying: true });
    sent = [];
    let releasePaid!: () => void;
    const paidGate = new Promise<void>((resolve) => { releasePaid = resolve; });
    handler = async (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(msgStart(10, 0));
      await paidGate;
      res.end(textDelta() + msgEnd(2));
    };
    const paid18 = Array.from({ length: 18 }, () => postMessage(paidSession.token, baseBody));
    await waitUntil('16 paid requests reach upstream', () => sent.length === 16);
    await sleep(100);
    assert.equal(sent.length, 16);
    releasePaid();
    const paidResponses = await Promise.all(paid18);
    assert.equal(paidResponses.filter((r) => r.status === 200).length, 16);
    assert.equal(paidResponses.filter((r) => r.status === 429).length, 2);
  });

  await t.test('(2) every row of the table in §5.3 settles accurately, and settling twice changes nothing', async () => {
    const acc = await makeAccount('table');
    const { sessionId, token } = await makeSession(acc);
    fundsByAccount.set(acc.id, { currency: 'USD', gross: 500_000n, paying: true }); // $0.50

    // Row 1: DeepSeek refuses or fails before any output (HTTP 500, HTTP 400, SSE error before message_start, broken stream).
    for (const mode of ['500', '400', 'sse-error', 'broken'] as const) {
      handler = (res) => {
        if (mode === '500') { res.writeHead(500); res.end(JSON.stringify({ error: { type: 'api_error', message: KEY } })); }
        else if (mode === '400') { res.writeHead(400); res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: PROMPT } })); }
        else if (mode === 'sse-error') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(sse({ type: 'error', error: { type: 'overloaded_error', message: KEY } })); }
        else { res.destroy(); }
      };
      await postMessage(token, baseBody);
    }
    let rows = await usageRowsForSession(sessionId);
    assert.equal(rows.length, 4);
    for (const row of rows) {
      assert.equal(row.state, 'RELEASED', 'row 1 released');
      assert.equal(row.charged_amount, '0');
      assert.equal(row.deepseek_cost, '0');
      assert.ok(row.ended_at);
    }

    // Row 2: Complete answer settles exact usage reported in final message_delta.
    handler = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(msgStart(1_000, 2_000) + textDelta('a') + textDelta('b') + msgEnd(50, 1_000, 2_000));
    };
    assert.equal((await postMessage(token, baseBody)).status, 200);
    rows = await usageRowsForSession(sessionId);
    const completeRow = rows[rows.length - 1];
    const completeWant = tokensCostMicros({ cachedInput: 2_000n, input: 1_000n, output: 50n }, FLASH_USD);
    assert.equal(completeRow.state, 'SETTLED');
    assert.equal(completeRow.cached_input_tokens, '2000');
    assert.equal(completeRow.input_tokens, '1000');
    assert.equal(completeRow.output_tokens, '50');
    assert.equal(completeRow.charged_amount, completeWant.toString());
    assert.equal(completeRow.deepseek_cost, completeWant.toString());

    // Row 3: Client disconnects before message_start -> upstream held open until message_start, then closed; RELEASED.
    let sendStart!: () => void;
    sent = [];
    handler = async (res) => {
      await new Promise<void>((resolve) => { sendStart = resolve; });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(msgStart(500, 0));
    };
    let stopClient!: () => void;
    const req3 = postMessage(token, baseBody, { onRequest: (stop) => { stopClient = stop; } }).catch(() => undefined);
    await waitUntil('row 3 reached upstream', () => sent.length === 1);
    stopClient();
    await req3;
    await sleep(150);
    assert.equal(sent[0].isClosed(), false, 'kept open until message_start');
    sendStart();
    await sent[0].closed;
    await waitUntil('row 3 released', async () => (await usageRowsForSession(sessionId)).length === 6 && (await usageRowsForSession(sessionId))[5].state === 'RELEASED');
    assert.equal((await usageRowsForSession(sessionId))[5].charged_amount, '0');

    // Row 4: Disconnect or stream break after message_start before any output -> RELEASED, charged 0.
    handler = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(msgStart(500, 100));
      setTimeout(() => res.destroy(), 30);
    };
    await postMessage(token, baseBody).catch(() => undefined);
    await waitUntil('row 4 settled/released', async () => (await usageRowsForSession(sessionId)).length === 7 && (await usageRowsForSession(sessionId))[6].state !== 'HELD');
    const row4 = (await usageRowsForSession(sessionId))[6];
    assert.equal(row4.state, 'RELEASED');
    assert.equal(row4.charged_amount, '0');

    // Row 5: Disconnect once output has begun -> stops upstream; charges message_start input + 1 output token per content_block_delta.
    sent = [];
    handler = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(msgStart(1_200, 800) + textDelta('1') + textDelta('2') + textDelta('3') + textDelta('4') + textDelta('5'));
    };
    await postMessage(token, baseBody, { onData: (chunk, stop) => { if (chunk.includes('"5"')) stop(); } }).catch(() => undefined);
    await sent[0].closed;
    assert.ok(sent[0].isClosed(), 'upstream stopped on client disconnect during output');
    await waitUntil('row 5 settled', async () => (await usageRowsForSession(sessionId)).length === 8 && (await usageRowsForSession(sessionId))[7].state !== 'HELD');
    const row5 = (await usageRowsForSession(sessionId))[7];
    const row5Want = tokensCostMicros({ cachedInput: 800n, input: 1_200n, output: 5n }, FLASH_USD);
    assert.equal(row5.state, 'SETTLED');
    assert.equal(row5.input_tokens, '1200');
    assert.equal(row5.cached_input_tokens, '800');
    assert.equal(row5.output_tokens, '5');
    assert.equal(row5.charged_amount, row5Want.toString());

    // Row 6: Server crash -> hold remains HELD before 15m, expires to RELEASED after 15m and logs once.
    const crashSentAt = new Date('2026-12-30T00:00:00.000Z');
    const crashExpiresAt = new Date(crashSentAt.getTime() + ORBIT_MODELS_HOLD_TTL_MS);
    const crashId = randomUUID();
    await db.orbitModelUsage.create({
      data: {
        id: crashId, accountId: acc.id, userId: acc.id, sessionId, model: 'deepseek-flash', state: 'HELD', currency: 'USD',
        cachedInputPrice: FLASH_USD.cachedInput, inputPrice: FLASH_USD.input, outputPrice: FLASH_USD.output,
        estimatedInputTokens: 100n, heldMaxTokens: 4_000, heldAmount: 2_500n, sentAt: crashSentAt, holdExpiresAt: crashExpiresAt,
      },
    });
    const logsBefore = logged.length;
    assert.equal(await gateway.expireStaleHolds(new Date(crashExpiresAt.getTime() - 1_000)), 0);
    assert.equal((await db.orbitModelUsage.findUniqueOrThrow({ where: { id: crashId } })).state, 'HELD');
    assert.equal(await gateway.expireStaleHolds(crashExpiresAt), 1);
    const crashRow = await db.orbitModelUsage.findUniqueOrThrow({ where: { id: crashId } });
    assert.equal(crashRow.state, 'RELEASED');
    assert.equal(crashRow.chargedAmount, 0n);
    assert.ok(crashRow.expiredAt, 'TTL expiry stamps expired_at');
    assert.ok(crashRow.endedAt);
    const expiryLogs = logged.slice(logsBefore).filter((l) => l.includes(crashId) && l.includes('expired after 15 minutes'));
    assert.equal(expiryLogs.length, 1);
    assert.equal(await gateway.expireStaleHolds(new Date(crashExpiresAt.getTime() + 60_000)), 0);
    assert.equal(logged.slice(logsBefore).filter((l) => l.includes(crashId) && l.includes('expired after 15 minutes')).length, 1);

    // Row 7: Input estimate too low -> settles at actual usage, balance goes below zero, next request refused 402.
    const lowAcc = await makeAccount('low-est');
    const lowSession = await makeSession(lowAcc);
    fundsByAccount.set(lowAcc.id, { currency: 'USD', gross: fullHold, paying: true });
    handler = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(msgStart(500_000, 0) + textDelta('x') + msgEnd(100, 500_000, 0));
    };
    assert.equal((await postMessage(lowSession.token, baseBody)).status, 200);
    const lowRow = (await usageRowsForSession(lowSession.sessionId))[0];
    const actualOverrun = tokensCostMicros({ cachedInput: 0n, input: 500_000n, output: 100n }, FLASH_USD);
    assert.equal(lowRow.state, 'SETTLED');
    assert.equal(lowRow.charged_amount, actualOverrun.toString());
    assert.ok(actualOverrun > BigInt(lowRow.held_amount));
    const afterOverrun = await availableForOrbitModels(prisma as never, { accountId: lowAcc.id, userId: lowAcc.id, sessionId: lowSession.sessionId }, defaultClock(), gateway.funds);
    assert.ok(afterOverrun.unheld < 0n);
    assert.equal(afterOverrun.available, 0n);
    assert.equal((await postMessage(lowSession.token, baseBody)).status, 402);

    // Settling the same request twice changes nothing (both SETTLED and request-RELEASED where expired_at is null).
    const costBeforeDouble = (await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { costUsd: true } })).costUsd;
    const usageCountBefore = await db.llmUsage.count({ where: { sessionId } });
    assert.equal((await db.orbitModelUsage.findUniqueOrThrow({ where: { id: row4.id } })).expiredAt, null);
    assert.equal(await gateway.settle({
      usageId: completeRow.id, sessionId, userId: acc.id, model: 'deepseek-flash', currency: 'USD',
      storedPrice: FLASH_USD, heldMaxTokens: completeRow.held_max_tokens, heldAmount: BigInt(completeRow.held_amount), sentAt: completeRow.sent_at,
    }, { kind: 'SETTLED', cachedInputTokens: 999_999n, inputTokens: 999_999n, outputTokens: 999_999n }), false);
    assert.equal(await gateway.settle({
      usageId: row4.id, sessionId, userId: acc.id, model: 'deepseek-flash', currency: 'USD',
      storedPrice: FLASH_USD, heldMaxTokens: row4.held_max_tokens, heldAmount: BigInt(row4.held_amount), sentAt: row4.sent_at,
    }, { kind: 'SETTLED', cachedInputTokens: 1_000n, inputTokens: 1_000n, outputTokens: 1_000n }), false);
    assert.equal((await db.orbitModelUsage.findUniqueOrThrow({ where: { id: completeRow.id } })).chargedAmount, completeWant);
    assert.equal((await db.orbitModelUsage.findUniqueOrThrow({ where: { id: row4.id } })).state, 'RELEASED');
    assert.equal((await db.orbitModelUsage.findUniqueOrThrow({ where: { id: row4.id } })).chargedAmount, 0n);
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { costUsd: true } })).costUsd, costBeforeDouble);
    assert.equal(await db.llmUsage.count({ where: { sessionId } }), usageCountBefore);
  });

  await t.test('(3) amounts equal tokens times stored price to the last millionth, and later price changes alter no old row', async () => {
    const acc = await makeAccount('prices');
    const { sessionId, token } = await makeSession(acc);
    fundsByAccount.set(acc.id, { currency: 'USD', gross: 100_000_000n, paying: true });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    handler = async (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(msgStart(234_567, 1_234_567));
      await gate;
      res.end(textDelta('ok') + msgEnd(12_345, 234_567, 1_234_567));
    };
    const origPrices = gateway.prices;
    const inFlight = postMessage(token, baseBody);
    await waitUntil('first request held and at upstream', async () => (await usageRowsForSession(sessionId)).length === 1);
    // Change the price list while the first request is in flight!
    gateway.prices = { ...origPrices, USD: { 'deepseek-flash': { cachedInput: 9_000, input: 300_000, output: 1_200_000 } } };
    try {
      release();
      assert.equal((await inFlight).status, 200);
      const firstRow = (await usageRowsForSession(sessionId))[0];
      const expectedOld = tokensCostMicros({ cachedInput: 1_234_567n, input: 234_567n, output: 12_345n }, FLASH_USD);
      assert.equal(firstRow.cached_input_price, String(FLASH_USD.cachedInput));
      assert.equal(firstRow.input_price, String(FLASH_USD.input));
      assert.equal(firstRow.output_price, String(FLASH_USD.output));
      assert.equal(firstRow.charged_amount, expectedOld.toString());

      // A new request after the price change stores and charges the new price without altering the old row.
      handler = (res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(msgStart(100_000, 100_000) + textDelta('ok') + msgEnd(10_000, 100_000, 100_000));
      };
      assert.equal((await postMessage(token, baseBody)).status, 200);
      const all = await usageRowsForSession(sessionId);
      assert.equal(all.length, 2);
      assert.equal(all[0].charged_amount, expectedOld.toString());
      const newPrice = { cachedInput: 9_000n, input: 300_000n, output: 1_200_000n };
      assert.equal(all[1].input_price, '300000');
      assert.equal(all[1].charged_amount, tokensCostMicros({ cachedInput: 100_000n, input: 100_000n, output: 10_000n }, newPrice).toString());
    } finally {
      gateway.prices = origPrices;
    }
  });

  await t.test('(4) deleting a session keeps its usage rows; erasing an account leaves no row naming it', async () => {
    const doomed = await makeAccount('doomed');
    const s1 = await makeSession(doomed);
    const s2 = await makeSession(doomed);
    fundsByAccount.set(doomed.id, { currency: 'USD', gross: 10_000_000n, paying: true });
    handler = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(msgStart(2_000, 500) + textDelta('x') + msgEnd(20, 2_000, 500));
    };
    assert.equal((await postMessage(s1.token, baseBody)).status, 200);

    // Delete s1 after settlement: row survives with session_id NULL.
    await db.session.delete({ where: { id: s1.sessionId } });
    const afterDel1 = await usageRowsFor(doomed.id);
    assert.equal(afterDel1.length, 1);
    assert.equal(afterDel1[0].session_id, null);
    assert.equal(afterDel1[0].account_id, doomed.id);
    assert.equal(afterDel1[0].state, 'SETTLED');

    // Delete s2 mid-stream before settlement: row survives and still settles!
    let releaseMid!: () => void;
    const midGate = new Promise<void>((resolve) => { releaseMid = resolve; });
    handler = async (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(msgStart(1_000, 0) + textDelta('x'));
      await midGate;
      res.end(msgEnd(10, 1_000, 0));
    };
    const midReq = postMessage(s2.token, baseBody);
    await waitUntil('s2 held', async () => (await usageRowsForSession(s2.sessionId)).length === 1);
    const midUsageId = (await usageRowsForSession(s2.sessionId))[0].id;
    await db.session.delete({ where: { id: s2.sessionId } });
    releaseMid();
    await midReq;
    const midRow = await db.orbitModelUsage.findUniqueOrThrow({ where: { id: midUsageId } });
    assert.equal(midRow.sessionId, null);
    assert.equal(midRow.accountId, doomed.id);
    assert.equal(midRow.state, 'SETTLED');

    // Close and purge the personal account: usage rows survive anonymized, and ZERO columns anywhere name the account.
    await new AccountClosure(prisma).close(doomed.id);
    await sql.query(`UPDATE "user" SET closed_at = closed_at - make_interval(days => $2) WHERE id = $1::uuid`, [doomed.id, ACCOUNT_PURGE_GRACE_DAYS + 1]);
    assert.ok(await new AccountPurge(prisma, new FilesService(prisma, { dir: '/nonexistent', storage: 'local' })).purge(doomed.id));
    assert.deepEqual(Object.fromEntries(await references(doomed.id)), {});
    const purged1 = await db.orbitModelUsage.findUniqueOrThrow({ where: { id: afterDel1[0].id } });
    const purged2 = await db.orbitModelUsage.findUniqueOrThrow({ where: { id: midUsageId } });
    assert.deepEqual([purged1.accountId, purged1.userId, purged1.sessionId], [null, null, null]);
    assert.deepEqual([purged2.accountId, purged2.userId, purged2.sessionId], [null, null, null]);
    assert.equal(purged1.chargedAmount, BigInt(afterDel1[0].charged_amount));
    assert.equal(purged2.chargedAmount, midRow.chargedAmount);

    // Team account deleted and purged: team's usage row survives with account_id and session_id NULL, zero refs to teamId.
    const teamOwner = await makeAccount('team-owner');
    const teamId = randomUUID();
    await db.account.create({ data: { id: teamId, kind: 'TEAM', name: 'Doomed team', slug: `doomed-${teamId}`, plan: 'TEAM', seats: 5 } });
    await db.accountMember.create({ data: { accountId: teamId, userId: teamOwner.id, role: 'OWNER' } });
    const teamRunnerId = randomUUID();
    const teamWsId = randomUUID();
    await db.runner.create({
      data: { id: teamRunnerId, ownerId: teamId, name: 'team-runner', tokenHash: sha256(generateToken(32)), status: RunnerStatus.ONLINE, maxConcurrent: 4, lastHeartbeatAt: new Date() },
    });
    await db.workspace.create({ data: { id: teamWsId, ownerId: teamId, runnerId: teamRunnerId, name: 'team-ws', enabled: true, workDir: '/tmp/team' } });
    const teamSession = await makeSession({ id: teamId, workspaceId: teamWsId }, teamOwner.id);
    fundsByAccount.set(teamId, { currency: 'USD', gross: 10_000_000n, paying: true });
    handler = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(msgStart(1_000, 0) + textDelta('t') + msgEnd(10, 1_000, 0));
    };
    assert.equal((await postMessage(teamSession.token, baseBody)).status, 200);
    const teamUsage = (await usageRowsFor(teamId))[0];
    await db.account.update({ where: { id: teamId }, data: { closedAt: new Date(Date.now() - (ACCOUNT_PURGE_GRACE_DAYS + 1) * 86_400_000) } });
    assert.ok(await new AccountPurge(prisma, new FilesService(prisma, { dir: '/nonexistent', storage: 'local' })).purge(teamId));
    assert.deepEqual(Object.fromEntries(await references(teamId)), {});
    const purgedTeam = await db.orbitModelUsage.findUniqueOrThrow({ where: { id: teamUsage.id } });
    assert.deepEqual([purgedTeam.accountId, purgedTeam.sessionId], [null, null]);
    assert.equal(purgedTeam.chargedAmount, BigInt(teamUsage.charged_amount));
  });

  await t.test('(5) session cost_usd and usage are counted once across gateway and turn-complete', async () => {
    const acc = await makeAccount('single-cost');
    const { sessionId, token } = await makeSession(acc, acc.id, 'opencode');
    fundsByAccount.set(acc.id, { currency: 'USD', gross: 10_000_000n, paying: true });
    handler = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(msgStart(10_000, 4_000) + textDelta('ok') + msgEnd(200, 10_000, 4_000));
    };
    assert.equal((await postMessage(token, baseBody)).status, 200);
    const expectedMicros = tokensCostMicros({ cachedInput: 4_000n, input: 10_000n, output: 200n }, FLASH_USD);
    const expectedUsd = Number(expectedMicros) / 1_000_000;
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { costUsd: true } })).costUsd, expectedUsd);
    assert.equal(await db.llmUsage.count({ where: { sessionId } }), 1);
    assert.equal(await gatewayBooksSpend(db, { id: sessionId, provider: ORBIT_MODELS_PROVIDER_SLUG, engine: 'opencode' }), true);
    assert.equal(await gatewayBooksSpend(db, { id: sessionId, provider: ORBIT_MODELS_PROVIDER_SLUG, engine: 'claude' }), true);

    // Simulate OpenCode turn-complete reporting its own cost and usage (no runningTotals).
    const runTurnComplete = async (targetSessionId: string, extra: Record<string, unknown>) => {
      await db.conversationTurn.updateMany({ where: { sessionId: targetSessionId }, data: { status: 'ANSWERED', answeredAt: new Date() } });
      await db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true), set_config('orbit.runner_supports_opencode', '1', true)`;
        await tx.session.update({ where: { id: targetSessionId }, data: { turnState: 'IN_FLIGHT', engineTurnActive: true, assignedRunnerId: acc.runnerId } });
      });
      const { _max } = await db.conversationTurn.aggregate({ where: { sessionId: targetSessionId }, _max: { seq: true } });
      const { id: turnId } = await db.conversationTurn.create({
        data: {
          sessionId: targetSessionId, seq: (_max.seq ?? 0) + 1, clientTurnId: `oc-${randomUUID()}`, kind: 'message', content: 'hi',
          status: 'IN_FLIGHT', deliveredAt: new Date(), leaseDeadlineAt: new Date(Date.now() + 300_000),
        },
        select: { id: true },
      });
      await runnerApi.events({ id: acc.runnerId }, targetSessionId, {
        events: [{ seq: 10_000 + (_max.seq ?? 0), type: RunEventType.ASSISTANT, ts: new Date().toISOString(), turnId, payload: { text: 'ok' } }],
      });
      const ack = await runnerApi.turnComplete({ id: acc.runnerId }, targetSessionId, {
        turnId, status: RunStatus.SUCCEEDED, subtype: 'success', numTurns: 1, ...extra,
      } as never);
      assert.deepEqual(ack, { ok: true, status: RunStatus.AWAITING_INPUT });
    };
    await runTurnComplete(sessionId, {
      costUsd: 0.99,
      usage: { input_tokens: 99_999, output_tokens: 9_999, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    });
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { costUsd: true } })).costUsd, expectedUsd);
    assert.equal(await db.llmUsage.count({ where: { sessionId } }), 1);

    // Also verify Claude-style runningTotals completion does not double-count either (separate session; engine never changes).
    const claudeSession = await makeSession(acc, acc.id, 'claude');
    assert.equal((await postMessage(claudeSession.token, baseBody)).status, 200);
    await runTurnComplete(claudeSession.sessionId, {
      costUsd: 0.5,
      modelUsage: { 'deepseek-flash': { inputTokens: 1_000, outputTokens: 100, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, costUSD: 0.5 } },
      runningTotals: { process: randomUUID(), restored: { costUsd: 0, modelUsage: {} } },
    });
    assert.equal((await db.session.findUniqueOrThrow({ where: { id: claudeSession.sessionId }, select: { costUsd: true } })).costUsd, expectedUsd);
    assert.equal(await db.llmUsage.count({ where: { sessionId: claudeSession.sessionId } }), 1);
  });

  await t.test('(6) peak and off-peak requests charge the person identically and record 2x vs 1x DeepSeek cost', async () => {
    const acc = await makeAccount('peak');
    const { sessionId, token } = await makeSession(acc);
    fundsByAccount.set(acc.id, { currency: 'USD', gross: 10_000_000n, paying: true });
    const wantOffPeak = tokensCostMicros({ cachedInput: 10_000n, input: 5_000n, output: 1_000n }, FLASH_USD);
    const cases: Array<{ label: string; sentAt: string; endedAt: string; peak: boolean }> = [
      { label: 'Chinese public holiday (National Day)', sentAt: '2026-10-01T02:00:00.000Z', endedAt: '2026-10-01T02:01:00.000Z', peak: false },
      { label: 'weekend', sentAt: '2026-12-27T02:00:00.000Z', endedAt: '2026-12-27T02:01:00.000Z', peak: false },
      { label: 'weekday off-peak', sentAt: '2026-12-30T00:30:00.000Z', endedAt: '2026-12-30T00:31:00.000Z', peak: false },
      { label: 'weekday peak window 1', sentAt: '2026-12-30T02:00:00.000Z', endedAt: '2026-12-30T02:01:00.000Z', peak: true },
      { label: 'crosses into peak window 2', sentAt: '2026-12-30T05:59:30.000Z', endedAt: '2026-12-30T06:00:30.000Z', peak: true },
    ];
    for (const c of cases) {
      let calls = 0;
      gateway.clock = () => new Date((calls += 1) === 1 ? c.sentAt : c.endedAt);
      handler = (res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(msgStart(5_000, 10_000) + textDelta('ok') + msgEnd(1_000, 5_000, 10_000));
      };
      assert.equal((await postMessage(token, baseBody)).status, 200, c.label);
    }
    gateway.clock = defaultClock;
    const rows = await usageRowsForSession(sessionId);
    assert.equal(rows.length, cases.length);
    for (let i = 0; i < cases.length; i += 1) {
      assert.equal(rows[i].state, 'SETTLED', cases[i].label);
      assert.equal(rows[i].sent_at.toISOString(), cases[i].sentAt, cases[i].label);
      assert.equal(rows[i].peak, cases[i].peak, cases[i].label);
      assert.equal(rows[i].charged_amount, wantOffPeak.toString(), `${cases[i].label}: same charge to person`);
      assert.equal(rows[i].deepseek_cost, (cases[i].peak ? 2n * wantOffPeak : wantOffPeak).toString(), `${cases[i].label}: deepseek cost`);
    }
  });

  await t.test('(7) live stream past 15 minutes renews its hold, an expired hold still settles once, and max duration ends and settles', async () => {
    const acc = await makeAccount('long-stream');
    const { sessionId, token } = await makeSession(acc);
    fundsByAccount.set(acc.id, { currency: 'USD', gross: 10_000_000n, paying: true });
    const origCheck = gateway.holdCheckIntervalMs;
    const origRenew = gateway.holdRenewMs;
    const origMax = gateway.maxRequestMs;
    const t0 = new Date('2026-12-30T00:00:00.000Z');
    const atMin = (m: number) => new Date(t0.getTime() + m * 60_000);
    let now = t0;
    gateway.clock = () => now;
    gateway.holdCheckIntervalMs = 15;
    try {
      // 1. Live stream running past 15 minutes extends hold_expires_at, resists expiry sweeps, and charges once.
      let releaseLong!: () => void;
      const longGate = new Promise<void>((resolve) => { releaseLong = resolve; });
      handler = async (res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(msgStart(2_000, 1_000) + textDelta('part1'));
        await longGate;
        res.end(textDelta('part2') + msgEnd(40, 2_000, 1_000));
      };
      const longReq = postMessage(token, baseBody);
      await waitUntil('long stream held', async () => (await usageRowsForSession(sessionId)).length === 1);
      const longId = (await usageRowsForSession(sessionId))[0].id;

      now = atMin(6);
      await waitUntil('hold extended past +15m at +6m', async () =>
        (await db.orbitModelUsage.findUniqueOrThrow({ where: { id: longId } })).holdExpiresAt.getTime() > atMin(15).getTime());
      now = atMin(12);
      await waitUntil('hold extended past +21m at +12m', async () =>
        (await db.orbitModelUsage.findUniqueOrThrow({ where: { id: longId } })).holdExpiresAt.getTime() > atMin(21).getTime());
      now = atMin(18);
      await waitUntil('hold extended past +27m at +18m', async () =>
        (await db.orbitModelUsage.findUniqueOrThrow({ where: { id: longId } })).holdExpiresAt.getTime() > atMin(27).getTime());

      const availAt18 = await availableForOrbitModels(prisma as never, { accountId: acc.id, userId: acc.id, sessionId }, now, gateway.funds);
      assert.equal(availAt18.activeHolds, 1);
      const longRowLive = await db.orbitModelUsage.findUniqueOrThrow({ where: { id: longId } });
      assert.equal(availAt18.available, 10_000_000n - longRowLive.heldAmount);
      assert.equal(await gateway.expireStaleHolds(now), 0);
      assert.equal((await db.orbitModelUsage.findUniqueOrThrow({ where: { id: longId } })).state, 'HELD');

      releaseLong();
      assert.equal((await longReq).status, 200);
      const longSettled = await db.orbitModelUsage.findUniqueOrThrow({ where: { id: longId } });
      const longWant = tokensCostMicros({ cachedInput: 1_000n, input: 2_000n, output: 40n }, FLASH_USD);
      assert.equal(longSettled.state, 'SETTLED');
      assert.equal(longSettled.expiredAt, null);
      assert.equal(longSettled.chargedAmount, longWant);
      assert.equal(await db.llmUsage.count({ where: { sessionId } }), 1);
      assert.equal((await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { costUsd: true } })).costUsd, Number(longWant) / 1_000_000);
      assert.equal(await gateway.settle({
        usageId: longId, sessionId, userId: acc.id, model: 'deepseek-flash', currency: 'USD',
        storedPrice: FLASH_USD, heldMaxTokens: longSettled.heldMaxTokens, heldAmount: longSettled.heldAmount, sentAt: longSettled.sentAt,
      }, { kind: 'SETTLED', cachedInputTokens: 99_999n, inputTokens: 99_999n, outputTokens: 99_999n }), false);

      // 2. A live request whose hold DID expire before finish still settles and charges once (not free).
      now = t0;
      gateway.holdRenewMs = 3_600_000;
      let releaseExpired!: () => void;
      const expiredGate = new Promise<void>((resolve) => { releaseExpired = resolve; });
      handler = async (res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(msgStart(3_000, 500) + textDelta('still-here'));
        await expiredGate;
        res.end(msgEnd(25, 3_000, 500));
      };
      const expiredReq = postMessage(token, baseBody);
      await waitUntil('second stream held', async () => (await usageRowsForSession(sessionId)).length === 2);
      const expiredId = (await usageRowsForSession(sessionId))[1].id;
      now = atMin(16);
      assert.equal(await gateway.expireStaleHolds(now), 1);
      const midExpired = await db.orbitModelUsage.findUniqueOrThrow({ where: { id: expiredId } });
      assert.equal(midExpired.state, 'RELEASED');
      assert.ok(midExpired.expiredAt);
      assert.equal(midExpired.chargedAmount, 0n);

      releaseExpired();
      assert.equal((await expiredReq).status, 200);
      const settledAfterExpiry = await db.orbitModelUsage.findUniqueOrThrow({ where: { id: expiredId } });
      const expiredWant = tokensCostMicros({ cachedInput: 500n, input: 3_000n, output: 25n }, FLASH_USD);
      assert.equal(settledAfterExpiry.state, 'SETTLED');
      assert.equal(settledAfterExpiry.expiredAt, null);
      assert.equal(settledAfterExpiry.chargedAmount, expiredWant);
      assert.equal(await db.llmUsage.count({ where: { sessionId } }), 2);
      assert.equal((await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { costUsd: true } })).costUsd, Number(longWant + expiredWant) / 1_000_000);
      assert.equal(await gateway.settle({
        usageId: expiredId, sessionId, userId: acc.id, model: 'deepseek-flash', currency: 'USD',
        storedPrice: FLASH_USD, heldMaxTokens: settledAfterExpiry.heldMaxTokens, heldAmount: settledAfterExpiry.heldAmount, sentAt: settledAfterExpiry.sentAt,
      }, { kind: 'SETTLED', cachedInputTokens: 99_999n, inputTokens: 99_999n, outputTokens: 99_999n }), false);

      // 3. Request exceeding maxRequestMs is terminated and settled once for tokens received so far. The limit is passed on
      //    the spec's clock, once the client has all three deltas, so a slow machine cannot reach it before they arrive.
      now = t0;
      const atLimit = new Date(t0.getTime() + origMax);
      sent = [];
      handler = (res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(msgStart(1_500, 0) + textDelta('1') + textDelta('2') + textDelta('3'));
      };
      let relayed = '';
      const timedReq = postMessage(token, baseBody, { onData: (chunk) => { relayed += chunk; } }).catch(() => undefined);
      await waitUntil('three deltas relayed', () => relayed.endsWith(textDelta('3')));
      assert.equal((await usageRowsForSession(sessionId))[2].state, 'HELD');
      now = atLimit;
      await waitUntil('max-duration upstream closed', () => sent.length === 1 && sent[0].isClosed());
      await waitUntil('max-duration row settled', async () => (await usageRowsForSession(sessionId)).length === 3 && (await usageRowsForSession(sessionId))[2].state === 'SETTLED');
      const timed = await timedReq;
      assert.ok(timed === undefined || timed.status === 200);
      const maxRow = (await usageRowsForSession(sessionId))[2];
      const maxWant = tokensCostMicros({ cachedInput: 0n, input: 1_500n, output: 3n }, FLASH_USD);
      assert.equal(maxRow.input_tokens, '1500');
      assert.equal(maxRow.output_tokens, '3');
      assert.equal(maxRow.charged_amount, maxWant.toString());
      assert.deepEqual(maxRow.ended_at, atLimit);
      assert.equal(await db.llmUsage.count({ where: { sessionId } }), 3);

      // 4. The limit on an answer DeepSeek has sent whole to a client that reads nothing: settled at the limit, while the
      //    client is still there. The limit is passed on the spec's clock, once the gateway has the whole answer.
      now = t0;
      sent = [];
      let toClient: ServerResponse | undefined;
      app.getHttpServer().once('request', (_req: IncomingMessage, res: ServerResponse) => { toClient = res; });
      let fromUpstream: IncomingMessage | undefined;
      const onUpstreamAnswer = (message: unknown) => {
        const { request, response } = message as { request: ClientRequest; response: IncomingMessage };
        if (request.path === '/v1/messages') fromUpstream = response;
      };
      subscribe('http.client.response.finish', onUpstreamAnswer);
      let endAnswer!: () => void;
      const clientFull = new Promise<void>((resolve) => { endAnswer = resolve; });
      handler = async (res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        // One event larger than the sockets hold, so the client's side is full; then the end, which the gateway has but is not read.
        res.write(msgStart(1_500, 0) + textDelta('x'.repeat(8 * 1024 * 1024)));
        await clientFull;
        res.end(msgEnd(7, 1_500, 0));
      };
      const payload = JSON.stringify(baseBody);
      let clientClosed = false;
      const slow = connect(Number(new URL(base).port), '127.0.0.1');
      slow.on('close', () => { clientClosed = true; });
      slow.on('error', () => undefined);
      slow.pause();
      slow.write(`POST /api/gw/models/v1/messages HTTP/1.1\r\nhost: orbit\r\nx-api-key: ${token}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`);
      const slowRow = async () => (await usageRowsForSession(sessionId))[3];
      try {
        // Written on by the gateway, and more than the client's side takes: the large event has been counted.
        await waitUntil('the client\'s side full', () => (toClient?.writableLength ?? 0) > 1024 * 1024);
        endAnswer();
        await waitUntil('the whole answer at the gateway', () => fromUpstream?.complete === true);
        assert.equal(fromUpstream?.readableEnded, false, 'the gateway has not read the end');
        assert.equal((await slowRow()).state, 'HELD');
        now = atLimit;
        await waitUntil('the unread answer settled at the limit', async () => (await slowRow())?.state === 'SETTLED');
        assert.equal(clientClosed, false, 'the client had not left');
        assert.equal(slow.bytesRead, 0, 'the client had read nothing');
        assert.equal(sent[0].isClosed(), false, 'DeepSeek had sent the whole answer');
        const settledSlow = await slowRow();
        assert.equal(settledSlow.input_tokens, '1500');
        assert.equal(settledSlow.output_tokens, '1');
        assert.deepEqual(settledSlow.ended_at, atLimit);
        await waitUntil('the client let go', () => toClient!.destroyed);
        assert.equal(await db.llmUsage.count({ where: { sessionId } }), 4);
      } finally {
        unsubscribe('http.client.response.finish', onUpstreamAnswer);
        slow.destroy();
      }

      // 5. The limit's own timer, with the spec's clock standing still. DeepSeek answers only after the request has ended,
      //    so the outcome is the same however slow the machine is.
      now = t0;
      gateway.maxRequestMs = 50;
      sent = [];
      let answerLate!: () => void;
      const ended = new Promise<void>((resolve) => { answerLate = resolve; });
      handler = async (res) => {
        await ended;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(msgStart(1_500, 0) + textDelta('late'));
      };
      const unansweredReq = postMessage(token, baseBody);
      await waitUntil('the unanswered request ended by the timer', async () => (await usageRowsForSession(sessionId))[4]?.state === 'RELEASED');
      assert.equal((await unansweredReq).status, 529);
      const unansweredRow = (await usageRowsForSession(sessionId))[4];
      assert.equal(unansweredRow.state, 'RELEASED');
      assert.equal(unansweredRow.expired_at, null);
      assert.equal(unansweredRow.charged_amount, '0');
      answerLate();
      await waitUntil('the late answer closed', () => sent.length === 1 && sent[0].isClosed());
      assert.equal((await usageRowsForSession(sessionId))[4].state, 'RELEASED');
      assert.equal(await db.llmUsage.count({ where: { sessionId } }), 4);
    } finally {
      gateway.clock = defaultClock;
      gateway.holdCheckIntervalMs = origCheck;
      gateway.holdRenewMs = origRenew;
      gateway.maxRequestMs = origMax;
    }
  });

  await t.test('(8) settlement DB errors cause no unhandled rejection, end the client stream, retry once, and log exhaustion', async () => {
    const acc = await makeAccount('settle-retry');
    const { sessionId, token } = await makeSession(acc);
    fundsByAccount.set(acc.id, { currency: 'USD', gross: 10_000_000n, paying: true });
    const origDelays = gateway.settleRetryDelaysMs;
    const usageDelegate = db.orbitModelUsage as unknown as {
      updateMany: (args: { data?: { state?: string } }) => Promise<unknown>;
    };
    const origUpdateMany = usageDelegate.updateMany.bind(db.orbitModelUsage);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    gateway.settleRetryDelaysMs = [10, 20, 40];
    handler = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(msgStart(1_200, 300) + textDelta('ok') + msgEnd(15, 1_200, 300));
    };
    try {
      let mode: 'once' | 'always' = 'once';
      let attempts = 0;
      usageDelegate.updateMany = async (args) => {
        if (args.data?.state === 'SETTLED') {
          attempts += 1;
          if (mode === 'always' || attempts === 1) {
            throw Object.assign(new Error(`db error ${KEY} ${PROMPT}`), { code: mode === 'once' ? '08006' : '53300' });
          }
        }
        return origUpdateMany(args);
      };

      const first = await postMessage(token, baseBody);
      assert.equal(first.status, 200);
      assert.ok(first.body.includes('message_stop'));
      assert.equal(attempts, 2);
      assert.equal(unhandled.length, 0);
      const want = tokensCostMicros({ cachedInput: 300n, input: 1_200n, output: 15n }, FLASH_USD);
      const row1 = (await usageRowsForSession(sessionId))[0];
      assert.equal(row1.state, 'SETTLED');
      assert.equal(row1.charged_amount, want.toString());
      assert.equal(await db.llmUsage.count({ where: { sessionId } }), 1);
      assert.equal((await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { costUsd: true } })).costUsd, Number(want) / 1_000_000);

      mode = 'always';
      attempts = 0;
      const logsBefore = logged.length;
      const second = await postMessage(token, baseBody);
      assert.equal(second.status, 200);
      assert.ok(second.body.includes('message_stop'));
      assert.equal(attempts, 4);
      assert.equal(unhandled.length, 0);
      const row2 = (await usageRowsForSession(sessionId))[1];
      assert.equal(row2.state, 'HELD');
      const recon = logged.slice(logsBefore).filter((l) => l.includes(row2.id) && l.includes('settlement failed after 4 attempts'));
      assert.equal(recon.length, 1);
      assert.ok(recon[0].includes('cached_input_tokens=300 input_tokens=1200 output_tokens=15'));
      assert.ok(recon[0].includes(`charged_amount=${want} USD`));
      assert.ok(recon[0].includes('(53300)'));
    } finally {
      usageDelegate.updateMany = origUpdateMany;
      gateway.settleRetryDelaysMs = origDelays;
      process.off('unhandledRejection', onUnhandled);
    }
  });

  await t.test('(9) GET /api/admin/orbit-models/usage reports daily per-currency charges and DeepSeek cost, enforces ADMIN and switch', async () => {
    const member = await makeAccount('non-admin', 'MEMBER');
    const pat = await pats.issue(admin.id, { name: 'admin-pat', scopes: [...PAT_SCOPES], expiresInDays: 7, createdVia: 'WEB' });

    // Switch off -> 404 even for admin.
    process.env[ORBIT_MODELS_FLAG] = 'false';
    const offRes = await fetch(`${base}/api/admin/orbit-models/usage`, { headers: { authorization: `Bearer ${admin.bearer}` } });
    assert.equal(offRes.status, 404);
    process.env[ORBIT_MODELS_FLAG] = 'true';

    // Non-admin member, viewer and PAT -> 403.
    const viewer = await makeAccount('viewer', 'MEMBER');
    const teamId = randomUUID();
    await db.account.create({ data: { id: teamId, kind: 'TEAM', name: 'Viewers', slug: `viewers-${teamId}`, plan: 'TEAM', seats: 2 } });
    await db.accountMember.createMany({ data: [
      { accountId: teamId, userId: admin.id, role: 'OWNER' },
      { accountId: teamId, userId: viewer.id, role: 'VIEWER' },
    ] });
    const memberRes = await fetch(`${base}/api/admin/orbit-models/usage`, { headers: { authorization: `Bearer ${member.bearer}` } });
    assert.equal(memberRes.status, 403);
    const viewerRes = await fetch(`${base}/api/admin/orbit-models/usage`, {
      headers: { authorization: `Bearer ${viewer.bearer}`, 'x-orbit-account': teamId },
    });
    assert.equal(viewerRes.status, 403);
    const patRes = await fetch(`${base}/api/admin/orbit-models/usage`, { headers: { authorization: `Bearer ${pat.token}` } });
    assert.equal(patRes.status, 403);

    // Add one CNY settled row on 2026-12-30 to verify charges are never summed across currencies.
    await db.orbitModelUsage.create({
      data: {
        accountId: member.id, userId: member.id, sessionId: null, model: 'deepseek-flash', state: 'SETTLED', currency: 'CNY',
        cachedInputPrice: 20_000n, inputPrice: 1_000_000n, outputPrice: 4_000_000n, estimatedInputTokens: 100n, heldMaxTokens: 4_000,
        cachedInputTokens: 0n, inputTokens: 100_000n, outputTokens: 10_000n, heldAmount: 500_000n, chargedAmount: 140_000n,
        deepseekCost: 21_000n, peak: false, sentAt: new Date('2026-12-30T11:00:00.000Z'), holdExpiresAt: new Date('2026-12-30T11:15:00.000Z'), endedAt: new Date('2026-12-30T11:00:05.000Z'),
      },
    });
    const adminRes = await fetch(`${base}/api/admin/orbit-models/usage`, { headers: { authorization: `Bearer ${admin.bearer}` } });
    assert.equal(adminRes.status, 200);
    const body = (await adminRes.json()) as { days: Array<{ day: string; requests: number; peakRequests: number; charges: Record<string, string>; deepseekCostUsd: string }> };
    const day30 = body.days.find((d) => d.day === '2026-12-30');
    assert.ok(day30, '2026-12-30 present');
    assert.ok(day30.charges.USD && day30.charges.CNY === '140000', 'per-currency charges separated');
    assert.ok(day30.peakRequests >= 2, 'peak requests counted');
    // Match exact SQL sum of USD charges & DeepSeek costs on 2026-12-30.
    const checkSql = (await sql.query<{ usd_charged: string; ds_cost: string; n: number }>(
      `SELECT COUNT(*)::int AS n,
              COALESCE(SUM("charged_amount") FILTER (WHERE "currency" = 'USD'), 0)::text AS usd_charged,
              COALESCE(SUM("deepseek_cost"), 0)::text AS ds_cost
         FROM orbit_model_usage
        WHERE state = 'SETTLED' AND to_char(sent_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') = '2026-12-30'`,
    )).rows[0];
    assert.equal(day30.requests, checkSql.n);
    assert.equal(day30.charges.USD, checkSql.usd_charged);
    assert.equal(day30.deepseekCostUsd, checkSql.ds_cost);

    // No secret, prompt, or answer ever logged.
    for (const line of logged) {
      for (const secret of [KEY, PROMPT, ANSWER]) {
        assert.ok(!line.includes(secret), `leaked secret in log: ${line.slice(0, 200)}`);
      }
    }
  });
});
