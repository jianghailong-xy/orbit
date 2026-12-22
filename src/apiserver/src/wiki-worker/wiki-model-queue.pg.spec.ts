/**
 * The model request queue (contracts/wiki.contract.json `modelQueue`, migration 0401), against a real PostgreSQL and a
 * System model played by a local Node http server whose answers the spec holds open:
 *
 *   1. several schedulers claim at once and the deployment's concurrency is never passed: with N = 2, however many
 *      schedulers run, no more than two calls are in flight, and the claim takes the highest priority first, then the
 *      longest-waiting;
 *   2. a scheduler is stopped mid-call and another takes over: the requests that already answered are not issued
 *      again, the interrupted one keeps its partial, is requeued and finishes, and every unit has one row and one
 *      answer; the stop's release is the last write on the lease, so no renewal holds the lease out after it;
 *   3. a 401 pauses the queue and a worker that starts with a good key resumes it; a model that is down is not called
 *      at all until it is up again;
 *   4. a request the model kept waiting past its step's limit — away, or failing the call again and again — fails with the
 *      wait limit's words, which is the job's cue to fail as infra; one that only waits behind other jobs' calls never
 *      does (2026-12-18), and a model that has just gone away does not end those that were already in line;
 *   5. the metrics read the queue's rows: depth, in flight, wait and run quantiles, tokens and errors by status;
 *   6. the worker's thinking switch (ORBIT_WIKI_MODEL_THINKING) rides every call the queue makes, and unset, empty or
 *      unusable it leaves the body byte for byte as it was;
 *   7. a server error the stream carries mid-answer (`{"error": {..., "code": 500}}`, 2026-12-17) is retried on the
 *      backoff and the call then answers; one that keeps coming ends the request after its bounded tries, classed
 *      retryable, and a replay asks under the next attempt; a 4xx error in the stream ends the request at once, `other`;
 *      a call that runs out of its budget ends after that one call, retryable, and an answer that falls into a repetition
 *      loop ends its request at once, `other` (both 2026-12-18).
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/wiki-worker/wiki-model-queue.pg.spec.ts
 *
 * Not destructive: it writes only rows under its own account and space, and deletes them afterwards.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { after, afterEach, test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { WIKI_MODEL_QUEUE } from '@orbit/shared';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { readWikiModelQueueStats } from '../wiki/wiki-model-metrics';
import {
  enqueueWikiModelRequest, WIKI_MODEL_WAIT_LIMIT_ERROR, wikiModelRequestAttempt, wikiModelRequestFailedOnWaitLimit,
} from './wiki-model-queue';
import { WikiModelRequestQueue } from './wiki-model-queue.service';
import { WikiModelStatusProbe } from './wiki-model-status';
import { readWikiSystemModel, type WikiSystemModelConfig } from './wiki-system-model';

const URL_ = process.env.COORDINATOR_PG_URL;
const skip = !URL_;

const KEY = `sk-spec-${randomUUID()}`;
const MODEL = 'qwen3-coder-spec';

/** What one call to /v1/messages does: stream (holding after a chunk until the gate lets go), or refuse. */
type Behaviour = { kind: 'stream'; chunks: string[]; holdAfter?: number } | { kind: 'status'; status: number }
  /** A chunk of text, then the error object as the next chunk (`data: {"error": ...}`), and the stream ends. */
  | { kind: 'streamError'; error: Record<string, unknown> };

interface Hit {
  prompt: string;
  /** The request's body, as it arrived. */
  body: string;
}

interface FakeModel {
  base: string;
  host: string;
  behaviour: { health: number; answer: (hit: Hit, index: number) => Behaviour };
  /** Held answers wait for this, and for the socket closing; a spec that releases it lets the held calls finish. */
  gate: Promise<void>;
  release: () => void;
  hits: Hit[];
  inFlight: number;
  peak: number;
  close: () => Promise<void>;
}

async function fakeModel(): Promise<FakeModel> {
  const sockets = new Set<Socket>();
  const hits: Hit[] = [];
  let releaseGate!: () => void;
  const state = {
    base: '',
    host: '',
    behaviour: { health: 200, answer: (): Behaviour => ({ kind: 'stream', chunks: ['ok'] }) },
    gate: new Promise<void>((resolve) => {
      releaseGate = resolve;
    }),
    release: () => releaseGate(),
    hits,
    inFlight: 0,
    peak: 0,
    close: async () => undefined,
  } as FakeModel;
  const stream = async (response: ServerResponse, behaviour: Behaviour): Promise<void> => {
    // A call the scheduler aborted is a closed socket: writing to it is not an error worth throwing over.
    const write = (what: string) => {
      try {
        response.write(what);
      } catch {
        /* the call was abandoned */
      }
    };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
    write(event('message_start', { type: 'message_start', message: { model: MODEL, usage: { input_tokens: 3, output_tokens: 1 } } }));
    if (behaviour.kind === 'streamError') {
      write(event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'half' } }));
      write(`data: ${JSON.stringify({ error: behaviour.error })}\n\n`);
      try {
        response.end();
      } catch {
        /* the call was abandoned */
      }
      return;
    }
    const chunks = behaviour.kind === 'stream' ? behaviour.chunks : [];
    for (const [index, chunk] of chunks.entries()) {
      write(event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: chunk } }));
      if (behaviour.kind === 'stream' && behaviour.holdAfter === index + 1) {
        // The call stays in flight until the spec releases the gate or the client goes away.
        await Promise.race([state.gate, new Promise<void>((resolve) => response.on('close', () => resolve()))]);
        if (response.destroyed || response.writableEnded) return;
      }
    }
    write(event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } }));
    write(event('message_stop', { type: 'message_stop' }));
    try {
      response.end();
    } catch {
      /* the call was abandoned */
    }
  };
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on('end', () => {
      if (request.url === '/health') {
        response.writeHead(state.behaviour.health, { 'content-type': 'application/json' });
        response.end('{}');
        return;
      }
      let prompt = '';
      try {
        prompt = (JSON.parse(body) as { messages?: Array<{ content?: string }> }).messages?.[0]?.content ?? '';
      } catch {
        prompt = '';
      }
      hits.push({ prompt, body });
      state.inFlight += 1;
      state.peak = Math.max(state.peak, state.inFlight);
      response.on('close', () => {
        state.inFlight -= 1;
      });
      const behaviour = state.behaviour.answer({ prompt, body }, hits.length - 1);
      if (behaviour.kind === 'status') {
        response.writeHead(behaviour.status, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
        return;
      }
      void stream(response, behaviour);
    });
  });
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  state.base = `http://127.0.0.1:${port}`;
  state.host = `127.0.0.1:${port}`;
  state.close = async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return state;
}

interface Owner {
  id: string;
  spaceId: string;
  jobId: string;
}

interface Harness {
  sql: Client;
  prisma: PrismaClient;
  model: FakeModel;
  owner: Owner;
}

let harness: Promise<Harness> | undefined;

function boot(): Promise<Harness> {
  harness ??= (async () => {
    assertCoordinatorPgUrlIsIsolated(URL_);
    const sql = new Client({ connectionString: URL_, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    const prisma = prismaClientFor(URL_ as string);
    const model = await fakeModel();
    return { sql, prisma, model, owner: await fixture(prisma) };
  })();
  return harness;
}

after(async () => {
  if (!harness) return;
  const { prisma, sql, model, owner } = await harness;
  // Not destructive: the account and space this spec made take their jobs and requests with them.
  await prisma.wikiSpace.deleteMany({ where: { ownerId: owner.id } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { id: owner.id } }).catch(() => undefined);
  await prisma.wikiModelStatus.deleteMany({ where: { id: 1 } }).catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
  await sql.end().catch(() => undefined);
  await model.close().catch(() => undefined);
});

/** One account, one space, and a job to hang requests on. */
async function fixture(prisma: PrismaClient): Promise<Owner> {
  const id = randomUUID();
  await prisma.user.create({ data: { id, email: `wiki-queue-${id}@wiki.invalid`, name: 'queue spec', passwordHash: 'x' } });
  const spaceId = randomUUID();
  await prisma.wikiSpace.create({ data: { id: spaceId, ownerId: id, slug: `queue-${id.slice(0, 8)}`, title: 'Queue spec' } });
  const jobId = randomUUID();
  await prisma.wikiJob.create({ data: { id: jobId, ownerId: id, spaceId, kind: 'smoke' } });
  return { id, spaceId, jobId };
}

/** The worker's configuration, pointing at the fake System model (or as `env` says). */
function config(h: Harness, env: Record<string, string> = {}): WikiSystemModelConfig {
  return readWikiSystemModel({
    ORBIT_WIKI_MODEL_BASE_URL: h.model.base,
    ORBIT_WIKI_MODEL_API_KEY: KEY,
    ORBIT_WIKI_MODEL: MODEL,
    ...env,
  });
}

/**
 * The schedulers this case started. A case that fails halfway must not leave one running: its loop would go on
 * claiming the next case's requests, which reads as a flake in a test that is not about it.
 */
const live: WikiModelRequestQueue[] = [];

afterEach(async () => {
  for (const one of live.splice(0)) await one.onModuleDestroy().catch(() => undefined);
});

/**
 * A scheduler of one spec: fast timings, so a pass is milliseconds of work — under the deployment's own lease. No
 * case waits for a lease to run out, and a loaded machine can stall a process for longer than a short one, which
 * would make a running row read as abandoned; and a lease let out to now must be told from one that was not.
 */
function scheduler(h: Harness, probe: WikiModelStatusProbe, concurrency = 2, env: Record<string, string> = {}, callBudgetMs?: number): WikiModelRequestQueue {
  const queue = new WikiModelRequestQueue(
    h.prisma as unknown as PrismaService,
    config(h, { ORBIT_WIKI_MODEL_CONCURRENCY: String(concurrency), ...env }),
    probe,
    undefined,
    { leaseMs: WIKI_MODEL_QUEUE.leaseSeconds * 1000, renewMs: 100, partialMs: 40, pollMs: 30, callBudgetMs },
  );
  live.push(queue);
  return queue;
}

/** The state row says up: a probe against the fake /health, which the queue reads before it claims. */
async function modelUp(h: Harness, conf: WikiSystemModelConfig = config(h)): Promise<WikiModelStatusProbe> {
  h.model.behaviour.health = 200;
  const probe = new WikiModelStatusProbe(h.prisma as unknown as PrismaService, conf);
  await probe.check();
  return probe;
}

/**
 * The shared harness, reset for one case: this account's requests gone, the fake answering `ok` again, its counters
 * zeroed, its answers held until the case says otherwise.
 */
async function reset(h: Harness): Promise<void> {
  await h.sql.query('DELETE FROM "wiki_model_request" WHERE "owner_id" = $1', [h.owner.id]);
  h.model.hits.length = 0;
  h.model.peak = 0;
  h.model.behaviour.health = 200;
  h.model.behaviour.answer = () => ({ kind: 'stream', chunks: ['ok'] });
  freshGate(h);
  await h.sql.query('DELETE FROM "wiki_model_status"');
}

/** A fresh gate: held answers wait for it, so a spec decides when the calls in flight finish. */
function freshGate(h: Harness): () => void {
  let release!: () => void;
  h.model.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return release;
}

/** Enqueue one request for `jobId` (the fixture's job unless told otherwise). */
async function enqueue(
  h: Harness,
  step: string,
  unit: string,
  options: { priority?: number; prompt?: string; enqueuedAt?: Date; jobId?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await enqueueWikiModelRequest(h.prisma as unknown as PrismaService, {
    id,
    jobId: options.jobId ?? h.owner.jobId,
    ownerId: h.owner.id,
    spaceId: h.owner.spaceId,
    step,
    unit,
    priority: options.priority,
    request: { system: 's', prompt: options.prompt ?? `${step}/${unit}`, maxTokens: 32 },
  });
  if (options.enqueuedAt) {
    await h.sql.query(`UPDATE "wiki_model_request" SET "enqueued_at" = $2 WHERE "id" = $1`, [id, options.enqueuedAt.toISOString()]);
  }
  return id;
}

interface RequestRow {
  id: string;
  state: string;
  attempts: number;
  answer: string | null;
  partial: string | null;
  error: string | null;
  error_kind: string | null;
  lease_deadline_at: Date | null;
  started_at: Date | null;
}

async function request(h: Harness, id: string): Promise<RequestRow> {
  const { rows } = await h.sql.query<RequestRow>(
    `SELECT "id", "state", "attempts", "answer", "partial", "error", "error_kind", "lease_deadline_at", "started_at"
     FROM "wiki_model_request" WHERE "id" = $1`, [id]);
  assert.ok(rows[0], `no request ${id}`);
  return rows[0];
}

/** How many of the fake's calls carried `prompt`. */
function hitsOf(h: Harness, prompt: string): number {
  return h.model.hits.filter((hit) => hit.prompt === prompt).length;
}

async function waitFor(what: string, ok: () => boolean | Promise<boolean>, seconds = 10): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    if (await ok()) return;
    assert.ok(Date.now() < deadline, `${what} within ${seconds} s`);
    await delay(20);
  }
}

/** One more job of the same space, for the cases where the per-job cap must not decide anything. */
async function secondJob(h: Harness): Promise<string> {
  const id = randomUUID();
  await h.prisma.wikiJob.create({ data: { id, ownerId: h.owner.id, spaceId: h.owner.spaceId, kind: 'smoke' } });
  return id;
}

const PROMPTS = ['p-one', 'p-two', 'p-three', 'p-four', 'p-five'] as const;

test('several schedulers claim at once; the deployment\'s concurrency is never passed, and the order is priority then first-come', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const probe = await modelUp(h);
  // Five requests of two jobs (so the per-job cap does not bind), priorities and arrival mixed.
  const priorities: Record<string, number> = { 'p-one': 0, 'p-two': 5, 'p-three': 0, 'p-four': 0, 'p-five': 3 };
  const other = await secondJob(h);
  const ids: string[] = [];
  for (const [index, prompt] of PROMPTS.entries()) {
    ids.push(await enqueue(h, 'extract', `unit-${index}`, {
      prompt,
      priority: priorities[prompt],
      enqueuedAt: new Date(Date.now() - (PROMPTS.length - index) * 1_000),
      jobId: index < 3 ? h.owner.jobId : other,
    }));
  }
  // Every answer is held, so what is in flight is decided by the claims alone.
  const release = freshGate(h);
  h.model.behaviour.answer = () => ({ kind: 'stream', chunks: ['held'], holdAfter: 1 });

  const schedulers = [scheduler(h, probe), scheduler(h, probe), scheduler(h, probe)];
  const passes = schedulers.map((one) => one.runOnce());
  // Every claim is done before the gate opens: a pass that claimed late would take the room a finished call freed.
  await Promise.all(passes);
  await waitFor('two calls in flight', () => h.model.inFlight === 2);
  // The two in flight are the highest priority and then the longest-waiting; no more than two ever.
  const running = await h.sql.query<{ id: string }>(
    `SELECT "id" FROM "wiki_model_request" WHERE "state" = 'running' AND "lease_deadline_at" > now() ORDER BY "started_at"`);
  assert.equal(running.rows.length, 2, 'running with an unexpired lease');
  assert.deepEqual(new Set(running.rows.map((row) => row.id)), new Set([ids[1], ids[4]]), 'priority 5, then priority 3');
  release();
  await Promise.all(schedulers.map((one) => one.whenIdle()));
  assert.ok(h.model.peak <= 2, `in flight peaked at ${h.model.peak}`);
  // The two that ran answered; the other three wait in the order they will be taken — priority 0, by age.
  for (const id of [ids[1], ids[4]]) assert.equal((await request(h, id)).state, 'succeeded');
  const left = await h.sql.query<{ id: string }>(
    `SELECT "id" FROM "wiki_model_request" WHERE "state" = 'queued' ORDER BY "priority" DESC, "enqueued_at", "id"`);
  assert.deepEqual(left.rows.map((row) => row.id), [ids[0], ids[2], ids[3]], 'the rest wait in priority then arrival order');
  // More passes take the rest, still never more than two at once.
  h.model.behaviour.answer = () => ({ kind: 'stream', chunks: ['rest'] });
  await Promise.all([schedulers[0].runOnce(), schedulers[1].runOnce()]);
  // The two those passes started end before the last pass claims: still in flight, they would leave it no room.
  await Promise.all(schedulers.map((one) => one.whenIdle()));
  await schedulers[0].runOnce();
  await Promise.all(schedulers.map((one) => one.whenIdle()));
  for (const one of schedulers) await one.onModuleDestroy();
  const states = await h.sql.query<{ state: string; n: string }>(
    `SELECT "state", count(*)::text AS "n" FROM "wiki_model_request" WHERE "owner_id" = $1 GROUP BY 1`, [h.owner.id]);
  assert.deepEqual(states.rows, [{ state: 'succeeded', n: String(PROMPTS.length) }], 'every request answered');
  assert.ok(h.model.peak <= 2, `in flight peaked at ${h.model.peak}`);
  for (const prompt of PROMPTS) assert.equal(hitsOf(h, prompt), 1, `${prompt} was issued once`);
});

test('a scheduler stopped mid-call: answered requests are not issued again, the interrupted one keeps its partial and finishes', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const probe = await modelUp(h);
  // A second apart, so the first claim takes the first two: enqueued_at keeps milliseconds, and three enqueues in one
  // millisecond would leave their order to their random ids.
  const one = await enqueue(h, 'extract', 'one', { prompt: 'done-already', enqueuedAt: new Date(Date.now() - 3_000) });
  const two = await enqueue(h, 'extract', 'two', { prompt: 'interrupted', enqueuedAt: new Date(Date.now() - 2_000) });
  const three = await enqueue(h, 'extract', 'three', { prompt: 'never-started', enqueuedAt: new Date(Date.now() - 1_000) });
  // The first call answers at once; the second streams one chunk and then holds until the spec lets go.
  freshGate(h);
  h.model.behaviour.answer = (hit) => (hit.prompt === 'interrupted'
    ? { kind: 'stream', chunks: ['Part'], holdAfter: 1 }
    : { kind: 'stream', chunks: ['whole'] });

  const first = scheduler(h, probe);
  const pass = first.runOnce();
  await waitFor('the first call to have answered and the interrupted one to have streamed its first chunk', async () =>
    (await request(h, one)).state === 'succeeded' && (await request(h, two)).partial === 'Part');
  await first.onModuleDestroy();
  await pass;
  // The one that answered is settled and was issued once; the interrupted one kept its partial and let its lease out.
  const answered = await request(h, one);
  assert.equal(answered.state, 'succeeded');
  assert.equal(answered.answer, 'whole');
  assert.equal(hitsOf(h, 'done-already'), 1);
  const interrupted = await request(h, two);
  assert.equal(interrupted.state, 'running', 'the interruption does not settle the row');
  assert.equal(interrupted.partial, 'Part', 'the text received so far was saved');
  assert.ok(interrupted.lease_deadline_at && interrupted.lease_deadline_at.getTime() <= Date.now() + 1_000, 'the lease was let out to now');
  assert.equal((await request(h, three)).state, 'queued', 'the third never started');

  // The next process: its sweep requeues the interrupted row with its partial, and re-issues it to the full answer.
  h.model.behaviour.answer = (hit) => ({ kind: 'stream', chunks: hit.prompt === 'interrupted' ? ['Part', ' two: done'] : ['whole'] });
  const second = scheduler(h, probe);
  await second.runOnce();
  await second.whenIdle();
  await second.runOnce();
  await second.onModuleDestroy();
  const finished = await request(h, two);
  assert.equal(finished.state, 'succeeded');
  assert.equal(finished.answer, 'Part two: done');
  assert.equal(finished.attempts, 1, 'one lost attempt was counted');
  assert.equal((await request(h, three)).state, 'succeeded');
  assert.equal(hitsOf(h, 'interrupted'), 2, 'the interrupted call was issued again, once');
  // Every unit has one row and one answer; the one that had already answered was not issued again.
  const rows = await h.sql.query<{ n: string }>(`SELECT count(*)::text AS "n" FROM "wiki_model_request" WHERE "job_id" = $1`, [h.owner.jobId]);
  assert.equal(rows.rows[0].n, '3');
  assert.equal(hitsOf(h, 'done-already'), 1);
  assert.equal((await request(h, one)).answer, 'whole');
});

test('a stop\'s release is the last write on the lease: no renewal lands after it, and the next scheduler takes the call over at once', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const probe = await modelUp(h);
  const held = await enqueue(h, 'extract', 'held', { prompt: 'held' });
  freshGate(h);
  h.model.behaviour.answer = () => ({ kind: 'stream', chunks: ['Part'], holdAfter: 1 });
  const first = scheduler(h, probe);
  assert.equal(await first.runOnce(), 1);
  await waitFor('the call to have streamed its first chunk', async () => (await request(h, held)).partial === 'Part');
  // A side transaction holds the row through the stop, for three renewal intervals: the release waits on it, and so
  // would every renewal that fired meanwhile — behind the release, so it would reach the row after it.
  const side = new Client({ connectionString: URL_, connectionTimeoutMillis: 5_000 });
  await side.connect();
  try {
    await side.query('BEGIN');
    await side.query('SELECT 1 FROM "wiki_model_request" WHERE "id" = $1 FOR UPDATE', [held]);
    const stopping = first.onModuleDestroy();
    await delay(350);
    await side.query('COMMIT');
    await stopping;
  } finally {
    await side.end().catch(() => undefined);
  }
  const released = await request(h, held);
  assert.equal(released.state, 'running');
  assert.equal(released.partial, 'Part');
  assert.ok(released.lease_deadline_at && released.lease_deadline_at.getTime() <= Date.now() + 1_000,
    `the lease was let out to now, not renewed after (it runs to ${released.lease_deadline_at?.toISOString()})`);
  h.model.behaviour.answer = () => ({ kind: 'stream', chunks: ['Part', ' done'] });
  const second = scheduler(h, probe);
  assert.equal(await second.runOnce(), 1, 'the next scheduler takes the call over at once');
  await second.whenIdle();
  await second.onModuleDestroy();
  const finished = await request(h, held);
  assert.equal(finished.state, 'succeeded');
  assert.equal(finished.answer, 'Part done');
});

test('a 401 pauses the queue, and a worker that starts with a good key resumes it', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const conf = config(h);
  const probe = await modelUp(h, conf);
  const queue = scheduler(h, probe);
  // An honest call goes through.
  const one = await enqueue(h, 'extract', 'one', { prompt: 'before' });
  assert.equal(await queue.runOnce(), 1);
  await queue.whenIdle();
  assert.equal((await request(h, one)).state, 'succeeded');

  // The endpoint refuses the key: the request goes back to the queue and the state turns auth_failed.
  h.model.behaviour.answer = () => ({ kind: 'status', status: 401 });
  const two = await enqueue(h, 'extract', 'two', { prompt: 'refused' });
  await queue.runOnce();
  await queue.whenIdle();
  const refused = await request(h, two);
  assert.equal(refused.state, 'queued', 'a refused key is not the request\'s failure to keep');
  assert.equal(refused.error_kind, 'unauthorized');
  assert.equal((await h.prisma.wikiModelStatus.findUnique({ where: { id: 1 } }))?.state, 'auth_failed');
  // Nothing is claimed while the key is refused, whatever the endpoint would answer now.
  h.model.behaviour.answer = () => ({ kind: 'stream', chunks: ['would work'] });
  const before = h.model.hits.length;
  assert.equal(await queue.runOnce(), 0, 'no claim while auth_failed');
  await delay(150);
  assert.equal(h.model.hits.length, before, 'the model was not called');
  await queue.onModuleDestroy();

  // A worker that starts over reads the corrected key: up again, and the request it kept finishes.
  const restarted = new WikiModelStatusProbe(h.prisma as unknown as PrismaService, conf);
  await restarted.check();
  const resumed = scheduler(h, restarted);
  assert.equal(await resumed.runOnce(), 1);
  await resumed.whenIdle();
  await resumed.onModuleDestroy();
  assert.equal((await request(h, two)).state, 'succeeded');
  assert.equal((await request(h, two)).answer, 'would work');
  assert.equal((await h.prisma.wikiModelStatus.findUnique({ where: { id: 1 } }))?.state, 'up');
});

test('a model that is down is not called at all, and its recovery resumes the queue', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const probe = await modelUp(h);
  const queue = scheduler(h, probe);
  h.model.behaviour.answer = () => ({ kind: 'stream', chunks: ['ok'] });
  h.model.behaviour.health = 503;
  await probe.check();
  const id = await enqueue(h, 'extract', 'down', { prompt: 'while down' });
  const before = h.model.hits.length;
  assert.equal(await queue.runOnce(), 0, 'no claim while down');
  assert.equal((await request(h, id)).state, 'queued');
  await delay(150);
  assert.equal(h.model.hits.length, before, 'the model was not called');
  // Up again: the same pass shape claims it and it answers.
  h.model.behaviour.health = 200;
  await probe.check();
  assert.equal(await queue.runOnce(), 1);
  await queue.whenIdle();
  await queue.onModuleDestroy();
  assert.equal((await request(h, id)).state, 'succeeded');
  assert.equal((await request(h, id)).answer, 'ok');
});

/** The state row as it stands when the model has been away for `seconds`. */
async function awayFor(h: Harness, probe: WikiModelStatusProbe, seconds: number): Promise<void> {
  h.model.behaviour.health = 503;
  await probe.check();
  await h.sql.query(`UPDATE "wiki_model_status" SET "since" = now() - $1::int * interval '1 second'`, [seconds]);
}

test('a request a model that is away kept waiting past its step\'s limit fails with the wait limit\'s words — the job\'s cue to fail as infra', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const probe = await modelUp(h);
  const queue = scheduler(h, probe);
  await awayFor(h, probe, 4 * 60);
  const late = await enqueue(h, 'docs_build', 'late', { prompt: 'too late', enqueuedAt: new Date(Date.now() - 4 * 60_000) });
  const inTime = await enqueue(h, 'verify', 'fine', { prompt: 'in time', enqueuedAt: new Date(Date.now() - 4 * 60_000) });
  const justAsked = await enqueue(h, 'docs_build', 'new', { prompt: 'just asked' });
  await queue.runOnce();
  await queue.whenIdle();
  const failed = await request(h, late);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.error_kind, 'other');
  assert.equal(failed.error, `${WIKI_MODEL_WAIT_LIMIT_ERROR} (180 s)`);
  assert.equal(wikiModelRequestFailedOnWaitLimit(failed.error), true);
  // The same age under a step with the default limit is not late: 4 minutes is inside the 900 s. Nor is one asked just now.
  assert.equal((await request(h, inTime)).state, 'queued');
  assert.equal((await request(h, justAsked)).state, 'queued');
  // A model that has only just gone away has kept nobody waiting, however long a request was in line before.
  await awayFor(h, probe, 5);
  const inLine = await enqueue(h, 'docs_build', 'in line', { prompt: 'in line', enqueuedAt: new Date(Date.now() - 60 * 60_000) });
  await queue.runOnce();
  await queue.onModuleDestroy();
  assert.equal((await request(h, inLine)).state, 'queued');
});

test('requests waiting behind other jobs\' calls are never failed for it: a 25-entry staleness sweep and three jobs beside it all finish', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const queue = scheduler(h, await modelUp(h));
  // The model is up and busy: its two places are taken by two other jobs, and stay taken.
  h.model.behaviour.answer = (hit) => ({ kind: 'stream', chunks: ['ok'], ...(hit.prompt.startsWith('holding') ? { holdAfter: 1 } : {}) });
  const release = freshGate(h);
  const others = [await secondJob(h), await secondJob(h), await secondJob(h)];
  for (const [index, jobId] of others.slice(0, 2).entries()) await enqueue(h, 'extract', `holding ${index}`, { jobId, prompt: `holding ${index}` });
  assert.equal(await queue.runOnce(), 2);
  // Behind them, all far past every step's limit: the sweep's 25 questions, and the three jobs' own short-limit ones.
  const hoursAgo = new Date(Date.now() - 8 * 3_600_000);
  const waiting: string[] = [];
  for (let entry = 0; entry < 25; entry += 1) waiting.push(await enqueue(h, 'stalenessSweep', `entry-${entry}`, { enqueuedAt: hoursAgo }));
  for (const jobId of others) waiting.push(await enqueue(h, 'extract', `session of ${jobId}`, { jobId, enqueuedAt: hoursAgo }));
  for (let pass = 0; pass < 3; pass += 1) await queue.runOnce();
  for (const id of waiting) {
    const row = await request(h, id);
    assert.deepEqual([row.state, row.error, row.attempts], ['queued', null, 0], 'still in line, nothing counted');
  }
  // The places come free, and every one is answered under the attempt it was first asked.
  release();
  await waitFor('every request answered', async () => {
    await queue.runOnce();
    await queue.whenIdle();
    const { rows } = await h.sql.query<{ n: number }>(
      `SELECT count(*)::int AS "n" FROM "wiki_model_request" WHERE "owner_id" = $1 AND "state" = 'succeeded'`, [h.owner.id]);
    return rows[0].n === waiting.length + 2;
  }, 30);
  await queue.onModuleDestroy();
});

test('a call that keeps failing while the model reads up ends at its step\'s limit, and the time it spent in line afterwards is not counted', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const queue = scheduler(h, await modelUp(h));
  h.model.behaviour.answer = () => ({ kind: 'status', status: 503 });
  const id = await enqueue(h, 'extract', 'outage', { prompt: 'an outage' });
  const tries = WIKI_MODEL_QUEUE.streamServerErrorMaxAttempts;
  for (let i = 0; i < tries; i += 1) await passNow(h, queue);
  assert.deepEqual([(await request(h, id)).state, (await request(h, id)).attempts], ['queued', tries], 'a short outage is retried past the stream\'s tries');
  const shift = (firstCall: number, lastRetry: number) => h.sql.query(
    `UPDATE "wiki_model_request" SET "started_at" = now() - $2::int * interval '1 second', "not_before" = now() - $3::int * interval '1 second'
     WHERE "id" = $1`, [id, firstCall, lastRetry]);
  // It failed for ten seconds, an hour ago, and has been in line since: asked again, not ended.
  await shift(3_610, 3_600);
  await queue.runOnce();
  await queue.whenIdle();
  assert.deepEqual([(await request(h, id)).state, (await request(h, id)).attempts], ['queued', tries + 1]);
  // It has been failing for longer than its step's limit.
  await shift(200, 1);
  const before = hitsOf(h, 'an outage');
  await queue.runOnce();
  await queue.whenIdle();
  await queue.onModuleDestroy();
  const ended = await request(h, id);
  assert.equal(ended.state, 'failed');
  assert.equal(wikiModelRequestFailedOnWaitLimit(ended.error), true);
  assert.equal(hitsOf(h, 'an outage'), before, 'not asked again');
});

/** The error object vLLM streamed in place of a chunk on 2026-12-17, its message shortened. */
const SERVER_ERROR = { message: 'EngineCore encountered an issue. See stack trace for the root cause.', type: 'InternalServerError', param: null, code: 500 };

/** One pass of `queue` over what is due now: a retry's backoff is moved to now, so the case does not wait 10 or 30 s. */
async function passNow(h: Harness, queue: WikiModelRequestQueue): Promise<void> {
  await h.sql.query(`UPDATE "wiki_model_request" SET "not_before" = now() WHERE "owner_id" = $1 AND "state" = 'queued'`, [h.owner.id]);
  await queue.runOnce();
  await queue.whenIdle();
}

test('a 500 the stream carries once is retried on the backoff, and the call then answers', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const queue = scheduler(h, await modelUp(h));
  h.model.behaviour.answer = (_hit, index) => (index === 0 ? { kind: 'streamError', error: SERVER_ERROR } : { kind: 'stream', chunks: ['answered'] });
  const id = await enqueue(h, 'triageChallenges', 'once', { prompt: 'a 500 once' });
  await queue.runOnce();
  await queue.whenIdle();
  const retried = await request(h, id);
  assert.equal(retried.state, 'queued', 'back in the queue, not failed');
  assert.equal(retried.error_kind, 'retryable');
  assert.equal(retried.attempts, 1);
  assert.match(retried.error ?? '', /^stream error InternalServerError: EngineCore encountered an issue/);
  await passNow(h, queue);
  await queue.onModuleDestroy();
  const answered = await request(h, id);
  assert.equal(answered.state, 'succeeded');
  assert.equal(answered.answer, 'answered');
  assert.equal(hitsOf(h, 'a 500 once'), 2);
});

test('a 500 the stream keeps carrying ends the request after its bounded tries, retryable, and a replay asks again', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const queue = scheduler(h, await modelUp(h));
  h.model.behaviour.answer = () => ({ kind: 'streamError', error: SERVER_ERROR });
  const id = await enqueue(h, 'triageChallenges', 'always', { prompt: 'a 500 always' });
  for (let tries = 1; tries < WIKI_MODEL_QUEUE.streamServerErrorMaxAttempts; tries += 1) {
    await passNow(h, queue);
    const row = await request(h, id);
    assert.equal(row.state, 'queued', `try ${tries} is retried`);
    assert.equal(row.attempts, tries);
  }
  await passNow(h, queue);
  await queue.onModuleDestroy();
  const ended = await request(h, id);
  assert.equal(ended.state, 'failed', 'its tries spent, the request ends');
  assert.equal(ended.error_kind, 'retryable', 'still the server\'s failure, not the work\'s');
  assert.match(ended.error ?? '', /^stream error InternalServerError: EngineCore/);
  assert.equal(hitsOf(h, 'a 500 always'), WIKI_MODEL_QUEUE.streamServerErrorMaxAttempts);
  // A replay of the job does not meet this row again: it asks under the next attempt.
  assert.equal(await wikiModelRequestAttempt(h.prisma as unknown as PrismaService, { jobId: h.owner.jobId, step: 'triageChallenges', unit: 'always' }), 2);
});

test('a call that runs out of its budget ends at once, retryable: its budget is not spent again here, and a replay asks again', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const queue = scheduler(h, await modelUp(h), 2, {}, 1_000);
  // Every answer starts and never ends: the gate is not released.
  h.model.behaviour.answer = () => ({ kind: 'stream', chunks: ['half'], holdAfter: 1 });
  const id = await enqueue(h, 'extract', 'slow', { prompt: 'too slow' });
  await passNow(h, queue);
  await passNow(h, queue);
  await queue.onModuleDestroy();
  const ended = await request(h, id);
  assert.deepEqual([ended.state, ended.error_kind, ended.error], ['failed', 'retryable', 'the call ran out of its 1 s']);
  assert.equal(hitsOf(h, 'too slow'), 1);
  assert.equal(await wikiModelRequestAttempt(h.prisma as unknown as PrismaService, { jobId: h.owner.jobId, step: 'extract', unit: 'slow' }), 2,
    'a replay asks again');
});

test('an answer that falls into a repetition loop ends its request at once, classed other, long before its budget, and a replay does not ask again', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const queue = scheduler(h, await modelUp(h));
  // The stream stays open after it, as a stuck model's does: nothing but the loop itself can end the call.
  h.model.behaviour.answer = () => ({ kind: 'stream', chunks: Array.from({ length: 60 }, () => ' Rau'.repeat(10)), holdAfter: 60 });
  const id = await enqueue(h, 'extract', 'stuck', { prompt: 'a loop' });
  await queue.runOnce();
  await queue.whenIdle();
  await queue.onModuleDestroy();
  const ended = await request(h, id);
  assert.deepEqual([ended.state, ended.error_kind, ended.attempts], ['failed', 'other', 0]);
  assert.match(ended.error ?? '', /^the answer fell into a repetition loop: .* over and over, stopped at 1\d{3} characters$/u);
  assert.equal(hitsOf(h, 'a loop'), 1);
  assert.equal(await wikiModelRequestAttempt(h.prisma as unknown as PrismaService, { jobId: h.owner.jobId, step: 'extract', unit: 'stuck' }), 1);
});

test('a 4xx the stream carries ends the request at once, classed other, as before', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const queue = scheduler(h, await modelUp(h));
  h.model.behaviour.answer = () => ({ kind: 'streamError', error: { message: 'the prompt is too long', type: 'BadRequestError', code: 400 } });
  const id = await enqueue(h, 'triageChallenges', 'refused', { prompt: 'a 400' });
  await queue.runOnce();
  await queue.whenIdle();
  await queue.onModuleDestroy();
  const ended = await request(h, id);
  assert.equal(ended.state, 'failed');
  assert.equal(ended.error_kind, 'other');
  assert.equal(ended.attempts, 0, 'not retried');
  assert.equal(hitsOf(h, 'a 400'), 1);
  assert.equal(await wikiModelRequestAttempt(h.prisma as unknown as PrismaService, { jobId: h.owner.jobId, step: 'triageChallenges', unit: 'refused' }), 1,
    'a replay meets the same failed row: the work\'s failure, as before');
});

test('the metrics read the queue\'s rows: depth, in flight, wait and run, tokens and errors by status', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const probe = await modelUp(h);
  const queue = scheduler(h, probe);
  // Each prompt answers the same way every time it is tried: 500 is retryable (the row is requeued), 404 is nobody's.
  h.model.behaviour.answer = (hit) => (hit.prompt === 'a 500' ? { kind: 'status', status: 500 }
    : hit.prompt === 'a 404' ? { kind: 'status', status: 404 }
      : { kind: 'stream', chunks: ['ok'] });
  // One call at a time, each to its end: a pass taken while the calls before it are still in flight can find no room.
  // The 500 goes last, since its row is due again at once (the first backoff is 0 s) and a later pass would retry it.
  const ok = await enqueue(h, 'extract', 'ok', { prompt: 'counted' });
  await queue.runOnce();
  await queue.whenIdle();
  const other = await enqueue(h, 'extract', 'other', { prompt: 'a 404' });
  await queue.runOnce();
  await queue.whenIdle();
  const retryable = await enqueue(h, 'extract', 'retryable', { prompt: 'a 500' });
  await queue.runOnce();
  await queue.whenIdle();
  const waiting = await enqueue(h, 'extract', 'waiting', { prompt: 'queued' });
  await queue.onModuleDestroy();

  const stats = await readWikiModelQueueStats(h.prisma as unknown as PrismaService);
  assert.equal(stats.depth, 2, 'the requeued one and the one that never ran are queued');
  assert.equal(stats.inFlight, 0);
  assert.deepEqual(stats.calls, { succeeded: 1, retryable: 1, unauthorized: 0, other: 1 });
  assert.deepEqual(stats.tokens, { input: 3, output: 12 });
  assert.equal(stats.run.count, 2, 'the two rows that ended after having run');
  assert.ok((stats.run.p50 ?? -1) >= 0);
  assert.equal(stats.wait.count, 2);
  assert.ok(stats.wait.sum >= 0);
  assert.deepEqual(stats.errors, [{ status: '404', count: 1 }]);
  assert.equal((await request(h, retryable)).state, 'queued');
  assert.equal((await request(h, waiting)).state, 'queued');
  assert.equal((await request(h, ok)).state, 'succeeded');
  assert.equal((await request(h, other)).state, 'failed');
});

test('the worker\'s thinking switch rides every call the queue makes; unset, empty or unusable, the body is as it was', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  await reset(h);
  const probe = await modelUp(h);
  // The body a call made before the switch existed: these keys, in this order (wiki-model-client.spec.ts pins the same).
  const before = (prompt: string) => JSON.stringify({
    model: MODEL, max_tokens: 32, system: 's', messages: [{ role: 'user', content: prompt }], stream: true,
  });
  for (const [setting, thinking] of [
    [undefined, null],
    ['', null],
    ['disabled', 'disabled'],
    ['enabled', 'enabled'],
    ['off', null],
  ] as const) {
    const prompt = `thinking ${setting === undefined ? 'unset' : JSON.stringify(setting)}`;
    const queue = scheduler(h, probe, 2, setting === undefined ? {} : { ORBIT_WIKI_MODEL_THINKING: setting });
    const id = await enqueue(h, 'extract', prompt, { prompt });
    assert.equal(await queue.runOnce(), 1, prompt);
    await queue.whenIdle();
    await queue.onModuleDestroy();
    assert.equal((await request(h, id)).state, 'succeeded', prompt);
    const sent = h.model.hits.filter((hit) => hit.prompt === prompt);
    assert.equal(sent.length, 1, prompt);
    const body = before(prompt);
    assert.equal(sent[0].body, thinking === null ? body : `${body.slice(0, -1)},"thinking":{"type":"${thinking}"}}`, prompt);
  }
});
