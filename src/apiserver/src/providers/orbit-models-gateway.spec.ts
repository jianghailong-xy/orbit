/**
 * The /api/gw/models gateway (docs/orbit-models-design.md §5.2) behind a real Nest server with main.ts's own body
 * parsers in front, and a stand-in where DeepSeek's Anthropic endpoint stands. Only the database is replaced. The
 * token's life on PostgreSQL is orbit-model-token.pg.spec.ts.
 *
 * Every answer the gateway gives here and every line it logs is kept, and the last test reads them all for Orbit's
 * key, a token, a prompt and an answer.
 */
import assert from 'node:assert/strict';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { Controller, Get, Logger, Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { json, urlencoded } from 'express';

import { sha256 } from '../common/crypto.util';
import type { PrismaService } from '../prisma/prisma.service';
import { ORBIT_MODELS_FLAG, ORBIT_MODELS_KEY_ENV } from './orbit-models';
import { OrbitModelsGatewayController } from './orbit-models-gateway.controller';
import { DEEPSEEK_ANTHROPIC_BASE, OrbitModelsGatewayService } from './orbit-models-gateway.service';
import { LEFT_OUT, estimateOrbitModelsInput, orbitModelsRequest } from './orbit-models-request';
import { outsideThePoolGateway } from './pool-gateway.controller';

const KEY = 'sk-orbit-deepseek-key-0123456789abcdef';
const TOKEN = 'orbit-gwm-token-of-the-gateway-spec-0123456789';
const PROMPT = 'PROMPT-the-person-wrote-this';
const SYSTEM = 'SYSTEM-the-agent-was-told-this';
const ANSWER = 'ANSWER-the-model-wrote-this';
const SESSION = '0190f3c2-0000-7000-8000-0000000000aa';
const ACCOUNT = '0190f3c2-0000-7000-8000-0000000000bb';
const MESSAGES = '/api/gw/models/v1/messages';

const sse = (...events: Array<Record<string, unknown>>) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const START = sse({ type: 'message_start', message: { id: 'msg_1', model: 'deepseek-flash', usage: { input_tokens: 9, output_tokens: 0 } } });
const DELTA = sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `${ANSWER} é 🙂 "type":"error"` } });
const END = sse({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }, { type: 'message_stop' });

interface Sent { url: string; headers: IncomingHttpHeaders; body: Record<string, any>; closed: Promise<void>; isClosed: () => boolean }
interface Answer { status: number; headers: IncomingHttpHeaders; body: string }

let upstream: Server;
let app: INestApplication;
let base: string;
let gateway: OrbitModelsGatewayService;
/** What the stand-in was sent, and how it answers the next request. */
let sent: Sent[] = [];
let answer: (res: ServerResponse) => void | Promise<void>;
let failNextUsageUpdate: (() => Error | null) | undefined;
const accounts = new Map<string, string | null>([[ACCOUNT, null]]);
const logged: string[] = [];
const answered: string[] = [];

@Controller('elsewhere')
class Elsewhere {
  @Get()
  get(): string { return 'here'; }
}

before(async () => {
  const keep = (...args: unknown[]) => void logged.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  Logger.overrideLogger({ log: keep, warn: keep, error: keep, debug: keep, verbose: keep, fatal: keep } as LoggerService);
  upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let isClosed = false;
      const closed = new Promise<void>((resolve) => res.once('close', () => { isClosed = !res.writableFinished; resolve(); }));
      sent.push({ url: req.url!, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')), closed, isClosed: () => isClosed });
      void answer(res);
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const usageRows = new Map<string, { id: string; accountId: string | null; userId: string | null; sessionId: string | null; model: string; state: string; currency: string; heldAmount: bigint; chargedAmount: bigint; holdExpiresAt: Date; expiredAt: Date | null; endedAt: Date | null }>();
  const matchesUsage = (row: NonNullable<ReturnType<typeof usageRows.get>>, where: Record<string, any>): boolean =>
    (where.id === undefined || row.id === where.id)
    && (where.accountId === undefined || row.accountId === where.accountId)
    && (where.state === undefined || row.state === where.state)
    && (where.currency === undefined || row.currency === where.currency)
    && (where.expiredAt === undefined || (where.expiredAt === null ? row.expiredAt === null : where.expiredAt?.not === null ? row.expiredAt !== null : row.expiredAt === where.expiredAt))
    && (!where.holdExpiresAt?.gt || row.holdExpiresAt > where.holdExpiresAt.gt)
    && (!where.holdExpiresAt?.lte || row.holdExpiresAt <= where.holdExpiresAt.lte)
    && (!Array.isArray(where.OR) || where.OR.some((branch: Record<string, any>) => matchesUsage(row, branch)));
  const prisma = {
    orbitModelToken: {
      findUnique: async ({ where }: { where: { tokenHash: string } }) => (where.tokenHash !== sha256(TOKEN) ? null : {
        sessionId: SESSION, userId: ACCOUNT, accountId: ACCOUNT, expiresAt: new Date(Date.now() + 3_600_000), user: { disabledAt: null },
        account: { orbitModelsUserId: accounts.get(ACCOUNT) ?? null, closedAt: null, user: { disabledAt: null } },
        session: { ownerId: ACCOUNT, provider: 'orbit-models', finishedAt: null, completedAt: null, deletedAt: null, cancelRequestedAt: null, endReason: null },
      }),
    },
    account: {
      updateMany: async ({ where, data }: { where: { id: string }; data: { orbitModelsUserId: string } }) => {
        if (accounts.get(where.id) === null) accounts.set(where.id, data.orbitModelsUserId);
      },
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => ({ orbitModelsUserId: accounts.get(where.id) }),
    },
    session: {
      findUnique: async () => null,
      update: async () => ({ id: SESSION }),
    },
    orbitModelCredit: { findUnique: async () => null },
    orbitModelUsage: {
      findMany: async ({ where }: { where: Record<string, any> }) => [...usageRows.values()].filter((row) => matchesUsage(row, where)),
      aggregate: async ({ where }: { where: Record<string, any> }) => {
        const matched = [...usageRows.values()].filter((row) => matchesUsage(row, where));
        return {
          _count: { _all: matched.length },
          _sum: {
            heldAmount: matched.reduce((sum, row) => sum + row.heldAmount, 0n),
            chargedAmount: matched.reduce((sum, row) => sum + row.chargedAmount, 0n),
          },
        };
      },
      create: async ({ data }: { data: Record<string, any> }) => {
        const id = `usage-${usageRows.size + 1}`;
        usageRows.set(id, {
          id,
          accountId: data.accountId ?? null,
          userId: data.userId ?? null,
          sessionId: data.sessionId ?? null,
          model: data.model,
          state: data.state,
          currency: data.currency,
          heldAmount: data.heldAmount,
          chargedAmount: 0n,
          holdExpiresAt: data.holdExpiresAt,
          expiredAt: null,
          endedAt: null,
        });
        return { id };
      },
      updateMany: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
        const failure = failNextUsageUpdate?.();
        if (failure) throw failure;
        let count = 0;
        for (const row of usageRows.values()) {
          if (!matchesUsage(row, where)) continue;
          Object.assign(row, data);
          count += 1;
        }
        return { count };
      },
    },
    $executeRaw: async () => 0,
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(prisma),
  } as unknown as PrismaService;
  gateway = new OrbitModelsGatewayService(prisma, `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/anthropic`);

  @Module({ controllers: [OrbitModelsGatewayController, Elsewhere], providers: [{ provide: OrbitModelsGatewayService, useValue: gateway }] })
  class Doors {}
  app = await NestFactory.create(Doors, { bodyParser: false, abortOnError: false });
  app.use(outsideThePoolGateway(json({ limit: '10mb' })));
  app.use(outsideThePoolGateway(urlencoded({ extended: true, limit: '10mb' })));
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
});

beforeEach(() => {
  process.env[ORBIT_MODELS_FLAG] = 'true';
  process.env[ORBIT_MODELS_KEY_ENV] = KEY;
  gateway.funds = async () => ({ currency: 'USD', gross: 50_000_000n, paying: true });
  gateway.settleRetryDelaysMs = [5, 10, 20];
  failNextUsageUpdate = undefined;
  sent = [];
  answer = (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(START + DELTA + END);
  };
});
afterEach(() => {
  delete process.env[ORBIT_MODELS_FLAG];
  delete process.env[ORBIT_MODELS_KEY_ENV];
});
after(async () => {
  await app.close();
  upstream.closeAllConnections();
  await new Promise((resolve) => upstream.close(resolve));
});

const turn = (over: Record<string, unknown> = {}) => ({
  model: 'deepseek-flash', max_tokens: 32_000, stream: true, system: [{ type: 'text', text: SYSTEM }],
  messages: [{ role: 'user', content: [{ type: 'text', text: PROMPT }] }], ...over,
});

/** Sends a request, hands its answer's chunks to `onData` as they come, and resolves with the whole of it. */
function send(body: unknown, { method = 'POST', path = MESSAGES, headers = {}, onData, onRequest }: {
  method?: string; path?: string; headers?: Record<string, string>; onData?: (chunk: string, stop: () => void) => void; onRequest?: (stop: () => void) => void;
} = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const payload = typeof body === 'string' ? body : body === undefined ? '' : JSON.stringify(body);
    const req = httpRequest(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)), 'x-api-key': TOKEN, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { text += chunk; onData?.(chunk, () => req.destroy()); });
      const done = () => {
        answered.push(`${JSON.stringify(res.headers)} ${path === MESSAGES && res.statusCode === 200 ? '' : text}`);
        resolve({ status: res.statusCode!, headers: res.headers, body: text });
      };
      res.on('end', done);
      res.on('error', done);
    });
    req.on('error', reject);
    req.end(payload);
    onRequest?.(() => req.destroy());
  });
}
const errorOf = (a: Answer) => (JSON.parse(a.body) as { type: string; error: { type: string; message: string } }).error;
async function until(what: string, holds: () => boolean): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (holds()) return;
    await sleep(10);
  }
  assert.fail(`never: ${what}`);
}

test('a complete stream comes back event for event, as it arrives, with Orbit’s key sent and never the token', async () => {
  let finish!: () => void;
  const held = new Promise<void>((resolve) => { finish = resolve; });
  answer = async (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(START);
    const bytes = Buffer.from(DELTA);
    // Cut in the middle of an emoji, as a network may.
    const cut = bytes.indexOf(Buffer.from('🙂')) + 2;
    res.write(bytes.subarray(0, cut));
    await sleep(20);
    res.write(bytes.subarray(cut));
    await held;
    res.end(END);
  };
  const got = await send(turn(), { onData: (chunk) => { if (chunk.includes(ANSWER)) finish(); } });
  assert.equal(got.status, 200);
  assert.match(String(got.headers['content-type']), /^text\/event-stream/);
  assert.equal(got.body, START + DELTA + END);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, '/anthropic/v1/messages');
  assert.equal(sent[0].headers['x-api-key'], KEY);
  assert.ok(!JSON.stringify([sent[0].headers, sent[0].body]).includes(TOKEN));
});

test('the upstream is DeepSeek’s own endpoint', () => {
  assert.equal(DEEPSEEK_ANTHROPIC_BASE, 'https://api.deepseek.com/anthropic');
});

test('an error before output is answered with a status of its own, in Orbit’s words', async () => {
  const says = { type: 'error', error: { type: 'whatever', message: `your api key ${KEY} is bad, and you wrote ${PROMPT}` } };
  for (const [status, expected, type] of [
    [500, 529, 'overloaded_error'], [503, 529, 'overloaded_error'],
    // Orbit's trouble, not the person's: never a 402, which would say that their money ran out.
    [401, 403, 'permission_error'], [402, 403, 'permission_error'], [404, 403, 'permission_error'], [307, 403, 'permission_error'],
    [400, 400, 'invalid_request_error'],
  ] as const) {
    answer = (res) => { res.writeHead(status, { 'content-type': 'application/json', location: 'http://127.0.0.1:1/' }); res.end(JSON.stringify(says)); };
    const got = await send(turn());
    assert.equal(got.status, expected, `for a ${status}`);
    assert.equal(errorOf(got).type, type, `for a ${status}`);
  }
  assert.equal(sent.length, 7, 'one request each: nothing is retried or followed');

  // An `error` as the stream's first word is the same failure.
  answer = (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(sse({ type: 'ping' }, { ...says, error: { ...says.error, type: 'overloaded_error' } })); };
  assert.equal((await send(turn())).status, 529);
  // So is a stream that ends, or breaks, without a word.
  answer = (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(); };
  assert.equal((await send(turn())).status, 529);
  answer = (res) => { res.destroy(); };
  assert.equal((await send(turn())).status, 529);
});

test('a conversation too long for the model is said in the words an engine compacts on', async () => {
  answer = (res) => { res.writeHead(400); res.end(JSON.stringify({ error: { type: 'invalid_request_error', message: `This model's maximum context length is 1000000 tokens. ${PROMPT}` } })); };
  const got = await send(turn());
  assert.equal(got.status, 400);
  assert.match(errorOf(got).message, /^prompt is too long: \d+ tokens > 1000000 maximum$/);
});

test('an error once output has begun ends the stream in Orbit’s words, never as the person’s money', async () => {
  answer = (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(START + DELTA + sse({ type: 'error', error: { type: 'billing_error', message: `${KEY} has no balance` } }));
  };
  const got = await send(turn());
  assert.equal(got.status, 200);
  assert.ok(got.body.startsWith(START + DELTA));
  const last = JSON.parse(got.body.slice((START + DELTA).length).split('data: ')[1]) as { type: string; error: { type: string } };
  assert.equal(last.type, 'error');
  assert.equal(last.error.type, 'permission_error');
  assert.ok(!got.body.includes(KEY));
});

test('a 429 is passed on at once as one, with a retry-after of at most 30 seconds', async () => {
  for (const [asked, told] of [[undefined, undefined], ['5', '5'], ['3600', '30']] as const) {
    sent = [];
    answer = (res) => { res.writeHead(429, asked ? { 'retry-after': asked } : {}); res.end(JSON.stringify({ error: { type: 'rate_limit_error', message: PROMPT } })); };
    const got = await send(turn());
    assert.equal(got.status, 429);
    assert.equal(errorOf(got).type, 'rate_limit_error');
    assert.equal(got.headers['retry-after'], told);
    assert.equal(got.headers['x-should-retry'], undefined);
    assert.equal(sent.length, 1);
  }
});

test('a client that disconnects during output stops the upstream request', async () => {
  answer = (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(START + DELTA); };
  await send(turn(), { onData: (chunk, stop) => { if (chunk.includes(ANSWER)) stop(); } }).catch(() => undefined);
  await sent[0].closed;
  assert.ok(sent[0].isClosed(), 'the stand-in saw its answer cut off');
});

test('one that disconnects before message_start stops it at message_start, not before', async () => {
  let start!: () => void;
  answer = async (res) => {
    await new Promise<void>((resolve) => { start = resolve; });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(START);
  };
  let stop!: () => void;
  const asked = send(turn(), { onRequest: (s) => { stop = s; } }).catch(() => undefined);
  await until('the stand-in was asked', () => sent.length === 1);
  stop();
  await asked;
  await sleep(200);
  assert.equal(sent[0].isClosed(), false, 'cut before message_start, DeepSeek usually bills it in full');
  start();
  await sent[0].closed;
  assert.ok(sent[0].isClosed());
});

test('a model not on the list by its exact name is refused, and the stand-in receives nothing', async () => {
  for (const model of ['claude-opus-5', 'claude-opus-5-6', 'claude-haiku-5-5', 'deepseek-v4-pro', 'deepseek-chat', 'DEEPSEEK-FLASH', 'deepseek-flash ', 'deepseek-flash[1m]', '', null, undefined, ['deepseek-flash'], { value: 'deepseek-flash' }]) {
    for (const path of [MESSAGES, `${MESSAGES}/count_tokens`]) {
      const got = await send(turn({ model }), { path });
      assert.equal(got.status, 400, String(model));
      assert.equal(errorOf(got).type, 'invalid_request_error');
    }
  }
  assert.equal(sent.length, 0);
});

test('what goes upstream carries the account’s own id, at most 32,000 max_tokens, and no web search or stored file', async () => {
  const got = await send(turn({
    max_tokens: 200_000,
    metadata: { user_id: 'someone@example.com' },
    temperature: 1, tool_choice: { type: 'auto' }, container: 'c', mcp_servers: [{ url: 'https://x.example' }], service_tier: 'priority',
    thinking: { type: 'enabled', budget_tokens: 1_000, other: 1 },
    tools: [
      { name: 'read', description: 'Reads', input_schema: { type: 'object' }, cache_control: { type: 'ephemeral' }, other: 1 },
      { type: 'web_search_20250305', name: 'web_search', max_uses: 5 },
      { type: 'web_fetch_20250910', name: 'web_fetch' },
      { type: 'custom', name: 'write', input_schema: { type: 'object' } },
    ],
    messages: [
      { role: 'user', content: PROMPT },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 't', signature: 's' }, { type: 'tool_use', id: 'u', name: 'read', input: { a: 1 } }, { type: 'server_tool_use', id: 'w', name: 'web_search', input: {} }] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'u', content: [{ type: 'text', text: 'r' }, { type: 'image', source: { type: 'file', file_id: 'file_1' } }] },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA', url: 'x' } },
        { type: 'image', source: { type: 'url', url: 'https://x.example/a.png' } },
        { type: 'document', source: { type: 'file', file_id: 'file_2' } },
      ] },
    ],
  }), { headers: { 'x-session-id': 'ses_person', traceparent: '00-1', 'x-opencode-project': 'my-project', 'anthropic-beta': 'files-api-2025-04-14' } });
  assert.equal(got.status, 200);
  const id = accounts.get(ACCOUNT)!;
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.notEqual(id, ACCOUNT);
  const left = { type: 'text', text: LEFT_OUT };
  assert.deepEqual(sent[0].body, {
    model: 'deepseek-flash', max_tokens: 32_000, stream: true, metadata: { user_id: id },
    system: [{ type: 'text', text: SYSTEM }],
    thinking: { type: 'enabled', budget_tokens: 1_000 },
    tools: [
      { name: 'read', description: 'Reads', input_schema: { type: 'object' }, cache_control: { type: 'ephemeral' } },
      { name: 'write', input_schema: { type: 'object' } },
    ],
    messages: [
      { role: 'user', content: PROMPT },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 't', signature: 's' }, { type: 'tool_use', id: 'u', name: 'read', input: { a: 1 } }, left] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'u', content: [{ type: 'text', text: 'r' }, left] },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, left, left,
      ] },
    ],
  });
  for (const name of ['x-session-id', 'traceparent', 'x-opencode-project', 'anthropic-beta', 'authorization']) {
    assert.equal(sent[0].headers[name], undefined, `${name} went to DeepSeek`);
  }

  // The id is kept, and a request that asks for less, or for nothing usable, is not raised past the cap.
  for (const [asked, given] of [[500, 500], [undefined, 32_000], [-1, 32_000], ['99999', 32_000], [1e12, 32_000]] as const) {
    await send(turn({ max_tokens: asked }));
    const last = sent[sent.length - 1].body;
    assert.equal(last.max_tokens, given);
    assert.equal(last.metadata.user_id, id);
  }
});

test('count_tokens is Orbit’s own estimate, and asks DeepSeek nothing', async () => {
  const got = await send(turn(), { path: `${MESSAGES}/count_tokens?beta=true` });
  assert.equal(got.status, 200);
  const bytes = Buffer.byteLength(JSON.stringify({ messages: turn().messages, system: turn().system }));
  assert.deepEqual(JSON.parse(got.body), { input_tokens: Math.ceil(bytes / 3) });
  assert.equal(sent.length, 0);

  const data = 'A'.repeat(300_000);
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data } };
  const estimate = (content: unknown) => estimateOrbitModelsInput(orbitModelsRequest(turn({ messages: [{ role: 'user', content }] }), 'deepseek-flash', ''));
  assert.ok(estimate([image]) < 1_200, 'an image is 1,024 tokens, whatever its size');
  assert.ok(estimate([{ type: 'tool_result', tool_use_id: 'u', content: [image, image] }]) < 2_250);
  // Its shape inside a tool's input is text to the model, and counted as such.
  assert.ok(estimate([{ type: 'tool_use', id: 'u', name: 'n', input: image }]) > 100_000);
});

test('anything else under the path, an unstreamed turn, and a body that is not one are refused, and nothing is sent', async () => {
  for (const [method, path] of [['GET', '/api/gw/models/v1/models'], ['GET', MESSAGES], ['POST', '/api/gw/models/v1/files'], ['POST', '/api/gw/models'], ['POST', `${MESSAGES}/batches`]]) {
    assert.equal((await send(method === 'GET' ? undefined : turn(), { method, path })).status, 404, `${method} ${path}`);
  }
  assert.equal((await send(turn({ stream: false }))).status, 400);
  assert.equal((await send('{"model"')).status, 400);
  assert.equal((await send('[]')).status, 400);
  assert.equal(sent.length, 0);
});

test('a token is refused for a session other than its own, and so is one nobody holds', async () => {
  assert.equal((await send(turn(), { headers: { 'x-orbit-session-id': SESSION } })).status, 200);
  assert.equal(sent.length, 1);
  assert.equal((await send(turn(), { headers: { 'x-orbit-session-id': '0190f3c2-0000-7000-8000-0000000000cc' } })).status, 401);
  for (const token of ['', 'orbit-gwm-nobody-holds-this', TOKEN.replace('orbit-gwm-', 'orbit-gwk-'), KEY]) {
    const got = await send(turn(), { headers: { 'x-api-key': token } });
    assert.equal(got.status, 401);
    assert.equal(errorOf(got).type, 'authentication_error');
  }
  assert.equal(sent.length, 1);
});

test('as deployed the gateway refuses every request with 402 billing_error while the account has no free credit, and 403 with no key', async () => {
  const deployed = new OrbitModelsGatewayService({} as PrismaService, 'http://127.0.0.1:1');
  gateway.funds = deployed.funds;
  const got = await send(turn());
  assert.equal(got.status, 402);
  assert.deepEqual([errorOf(got).type, (errorOf(got) as { code?: string }).code], ['billing_error', 'ORBIT_MODELS_CREDIT_NONE']);
  assert.equal(got.headers['x-should-retry'], 'false');
  gateway.funds = async () => ({ currency: 'USD', gross: 50_000_000n, paying: true });
  delete process.env[ORBIT_MODELS_KEY_ENV];
  assert.equal((await send(turn())).status, 403);
  assert.equal(sent.length, 0);
});

test('with the switch off every path answers exactly as one that does not exist', async () => {
  for (const value of [undefined, '', 'false', '1', 'yes', 'on']) {
    if (value === undefined) delete process.env[ORBIT_MODELS_FLAG];
    else process.env[ORBIT_MODELS_FLAG] = value;
    for (const [method, path] of [['POST', MESSAGES], ['POST', `${MESSAGES}/count_tokens?beta=true`], ['GET', '/api/gw/models'], ['PUT', '/api/gw/models/anything']]) {
      for (const body of [turn(), '{"model"']) {
        const nowhere = path.replace('/gw/models', '/gw/nowhere');
        const got = await send(body, { method, path });
        const missing = await send(body, { method, path: nowhere });
        assert.equal(got.status, missing.status, `${method} ${path} with ${ORBIT_MODELS_FLAG}=${value}`);
        assert.equal(got.body, missing.body.replaceAll('/gw/nowhere', '/gw/models'));
        const plain = ({ date: _d, etag: _e, 'content-length': _l, ...rest }: IncomingHttpHeaders) => rest;
        assert.deepEqual(plain(got.headers), plain(missing.headers));
      }
    }
  }
  assert.equal(sent.length, 0);
});

test('a settlement write error retries cleanly, never emits an unhandled rejection, and logs reconciliation fields when exhausted', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    // First settlement write fails once with a secret-bearing message; retry succeeds without leaking or rejecting.
    let attempts = 0;
    failNextUsageUpdate = () => {
      attempts += 1;
      return attempts === 1 ? Object.assign(new Error(`transient ${KEY} ${PROMPT}`), { code: '08006' }) : null;
    };
    const retried = await send(turn());
    assert.equal(retried.status, 200);
    assert.equal(retried.body, START + DELTA + END);
    assert.equal(attempts, 2);
    assert.equal(unhandled.length, 0);

    // Every settlement attempt fails; stream still finishes cleanly, zero unhandled rejections, reconciliation logged.
    let exhaustedAttempts = 0;
    const logsBefore = logged.length;
    failNextUsageUpdate = () => {
      exhaustedAttempts += 1;
      return Object.assign(new Error(`down ${KEY} ${ANSWER}`), { code: '53300' });
    };
    const failed = await send(turn());
    assert.equal(failed.status, 200);
    assert.equal(failed.body, START + DELTA + END);
    assert.equal(exhaustedAttempts, 4);
    assert.equal(unhandled.length, 0);
    const reconLines = logged.slice(logsBefore).filter((l) => l.includes('settlement failed after 4 attempts'));
    assert.equal(reconLines.length, 1);
    assert.match(reconLines[0], /usage usage-\d+/);
    assert.match(reconLines[0], /input_tokens=9 output_tokens=3 charged_amount=\d+ USD/);
    assert.match(reconLines[0], /\(53300\)/);
  } finally {
    failNextUsageUpdate = undefined;
    process.off('unhandledRejection', onUnhandled);
  }
});

test('no line logged and no refusal names Orbit’s key, a token, a prompt or an answer', () => {
  assert.ok(logged.length > 30, `only ${logged.length} lines were captured`);
  assert.ok(logged.some((l) => l.includes(SESSION) && l.includes('answered')), 'the gateway’s own lines are among them');
  assert.ok(answered.length > 60);
  for (const [where, texts] of [['logged', logged], ['answered', answered]] as const) {
    for (const text of texts) {
      for (const secret of [KEY, KEY.slice(-8), TOKEN, TOKEN.slice('orbit-gwm-'.length), PROMPT, SYSTEM, ANSWER, 'claude-opus-5']) {
        assert.ok(!text.includes(secret), `${where}: ${text.slice(0, 300)}`);
      }
    }
  }
});
