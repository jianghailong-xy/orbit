/**
 * The server's `articles` job end to end (contracts/wiki.contract.json `articles.serverExecution`, `jobs.kindRuns.articles`,
 * P4), against a real PostgreSQL and a System model played by a local Node http server: the executor, the request queue,
 * the snapshot cache and the real write path.
 *
 *   1. the job writes the topics whose entries changed — one article for a small topic, an overview and subtopic articles
 *      for a big one — at the commit of the space's snapshot and with the System model's name, and the footnote check
 *      keeps exactly what names the topic's entries: every footnote of every part resolves to an entry of its topic, the
 *      marker out of range is stripped and the sentence left without one deleted. A second job asks nothing and writes
 *      nothing;
 *   2. with no snapshot, the job asks the space's runner for one, parks without a lease, and writes at its commit once the
 *      runner answers; a snapshot that fails is asked for once, and the articles are written without a ref;
 *   3. the System model refuses the key: the queue stops at the first 401 and nothing is written — the job waits as the
 *      platform's failure, not the work's; a 500 is tried again by the queue, and the article is written from the answer
 *      that came (wiki_articles_test.go's 401 and retry cases, on the server);
 *   4. entries that change while the articles are written: WIKI_ARTICLE_STALE leaves the topic unwritten, and the job fails
 *      as content with its report on the row;
 *   5. the trigger (owner, 2026-10-08): a maintenance run's end makes one articles job when it succeeded, recorded ops and
 *      was not made while the space was behind — one per space while queued or parked;
 *   6. a worker stopped once the job's first topic is written hands the job back, and the next one finishes it: the report
 *      the replay ends with is the whole job's (contract `jobs.carry`) — the topic written before the stop as written,
 *      every topic once, every call the job made once — exactly what the same job reports when nothing stops it;
 *   7. space isolation (contract `articles.derivation`, D2a and D3a): a space that has topics — Orbit's, as the old seeding
 *      wrote them, which every other case here runs on — keeps its wiki_topic rows byte for byte through a job, and the
 *      model is asked nothing about them; a topic-less space on another repository ends its job with the topics the
 *      System model derived from the slugs its own entries name, each with a category key and title, none of Orbit's,
 *      and its articles written under them.
 *
 *     bash scripts/run-pg-spec.sh src/apiserver/src/wiki-worker/wiki-articles-job.pg.spec.ts
 *
 * Not destructive: it writes only rows under its own accounts, and deletes them afterwards.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { after, afterEach, test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { WIKI_ARTICLE_RULES, WIKI_ARTICLES_JOB, WIKI_REPO_OP_CAPABILITY, type WikiArticleView } from '@orbit/shared';
import { Client } from 'pg';

import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { PushService } from '../push/push.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { sumStats, WikiArticles } from '../wiki/wiki-articles';
import { enqueueWikiArticlesJob, queueWikiArticlesAfterRun } from '../wiki/wiki-articles-jobs';
import { WikiService, type WikiPrincipal } from '../wiki/wiki.service';
import { wikiArticlesJobRunner } from './wiki-articles-job';
import { WikiJobExecutor } from './wiki-job-executor';
import { WIKI_JOB_HANDED_BACK } from './wiki-jobs';
import { WikiModelRequestQueue } from './wiki-model-queue.service';
import { WikiModelStatusProbe } from './wiki-model-status';
import { WikiRepoOps } from './wiki-repo-ops';
import { readWikiSystemModel, type WikiSystemModelConfig } from './wiki-system-model';
import { ORBIT_SPACE_TOPICS, orbitSpaceTopicRows } from '../test-support/wiki-orbit-space-topics';

const URL_ = process.env.COORDINATOR_PG_URL;
const skip = !URL_;

const KEY = `sk-spec-${randomUUID()}`;
const MODEL = 'qwen3-coder-articles-spec';
const SHA = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00';

// ── the System model ────────────────────────────────────────────────────────────────────────────

interface Hit {
  prompt: string;
  system: string;
  maxTokens: number;
}

interface FakeModel {
  base: string;
  hits: Hit[];
  /** The status of the nth call (1-based), and what an answered call says. */
  status: (n: number) => number;
  answer: (prompt: string) => string;
  /** Run before a call is answered: what the world does while the model writes. */
  before: (prompt: string) => Promise<void>;
  close: () => Promise<void>;
}

async function fakeModel(): Promise<FakeModel> {
  const sockets = new Set<Socket>();
  const state = {
    base: '',
    hits: [] as Hit[],
    status: (_n: number) => 200,
    answer: (_prompt: string) => '',
    before: async (_prompt: string) => undefined,
    close: async () => undefined,
  } as FakeModel;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on('end', () => {
      void (async () => {
        if (request.url === '/health') {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end('{}');
          return;
        }
        const parsed = JSON.parse(body) as { system?: string; max_tokens?: number; messages?: Array<{ content?: string }> };
        const prompt = parsed.messages?.[0]?.content ?? '';
        state.hits.push({ prompt, system: parsed.system ?? '', maxTokens: parsed.max_tokens ?? 0 });
        const status = state.status(state.hits.length);
        if (status !== 200) {
          response.writeHead(status, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ type: 'error', error: { type: status === 401 ? 'authentication_error' : 'api_error', message: 'no' } }));
          return;
        }
        await state.before(prompt);
        const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(event('message_start', { type: 'message_start', message: { model: MODEL, usage: { input_tokens: 30, output_tokens: 1 } } }));
        response.write(event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: state.answer(prompt) } }));
        response.write(event('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 90 } }));
        response.write(event('message_stop', { type: 'message_stop' }));
        response.end();
      })();
    });
  });
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return state;
}

/**
 * What a model writes: a title, sentences footnoted to the entries it was given — one marker out of range, one sentence
 * with none — long enough that the server keeps more than rules.minChars of it. A name for a naming prompt.
 */
function writer(names: string[] = []): (prompt: string) => string {
  let named = 0;
  return (prompt) => {
    if (prompt.includes('Give this group a short English subheading')) return `OK, the subheading for this group is:\n"${names[named++] ?? `Group ${named}`}"`;
    const title = /titled "([^"]+)"/u.exec(prompt)?.[1] ?? /topic "([^"]+)"/u.exec(prompt)?.[1] ?? 'Article';
    const lines = [`# ${title}`, ''];
    for (let i = 0; i < 12; i += 1) {
      lines.push(`Sentence ${i + 1} states a rule these entries give, the reason behind it and the pitfall it avoids[${(i % 2) + 1}].`);
    }
    lines.push('This sentence cites an entry that does not exist[99].', 'This sentence has no footnote, and is deleted.');
    return lines.join('\n');
  };
}

// ── the harness ─────────────────────────────────────────────────────────────────────────────────

interface Owner {
  id: string;
  spaceId: string;
  workspaceId: string;
  runnerId: string;
}

interface Harness {
  sql: Client;
  prisma: PrismaClient;
  model: FakeModel;
  wiki: WikiService;
  articles: WikiArticles;
  ops: WikiRepoOps;
  owners: string[];
}

let harness: Promise<Harness> | undefined;

function boot(): Promise<Harness> {
  harness ??= (async () => {
    assertCoordinatorPgUrlIsIsolated(URL_);
    const sql = new Client({ connectionString: URL_, connectionTimeoutMillis: 5_000 });
    await sql.connect();
    await verifyCoordinatorPgIdentity(sql);
    const prisma = prismaClientFor(URL_ as string);
    const service = prisma as unknown as PrismaService;
    const hub = { publishWikiChanged: () => undefined } as unknown as RealtimeService;
    return {
      sql,
      prisma,
      model: await fakeModel(),
      wiki: new WikiService(service, hub, {} as unknown as PushService),
      articles: new WikiArticles(service),
      ops: new WikiRepoOps(service),
      owners: [],
    };
  })();
  return harness;
}

after(async () => {
  if (!harness) return;
  const { prisma, sql, model, owners } = await harness;
  for (const id of owners) {
    await prisma.wikiSpace.deleteMany({ where: { ownerId: id } }).catch(() => undefined);
    await prisma.workspace.deleteMany({ where: { ownerId: id } }).catch(() => undefined);
    await prisma.runner.deleteMany({ where: { ownerId: id } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id } }).catch(() => undefined);
  }
  await prisma.wikiModelStatus.deleteMany({ where: { id: 1 } }).catch(() => undefined);
  await prisma.$disconnect().catch(() => undefined);
  await sql.end().catch(() => undefined);
  await model.close().catch(() => undefined);
});

/**
 * An account with a runner that does repository work, a workspace on it, and a space whose maintenance names both. The
 * space has Orbit's topics, as the old seeding wrote them, unless `topicless` asks for a space on another repository
 * with none.
 */
async function owner(h: Harness, options: { topicless?: boolean } = {}): Promise<Owner> {
  const id = randomUUID();
  h.owners.push(id);
  await h.prisma.user.create({ data: { id, email: `wiki-articles-job-${id}@wiki.invalid`, name: 'articles job spec', passwordHash: 'x' } });
  const runnerId = randomUUID();
  await h.prisma.runner.create({
    data: {
      id: runnerId, name: `articles-${id.slice(0, 8)}`, ownerId: id, tokenHash: `hash-${runnerId}`,
      capabilities: [WIKI_REPO_OP_CAPABILITY], capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
    },
  });
  const workspaceId = randomUUID();
  await h.prisma.workspace.create({ data: { id: workspaceId, ownerId: id, name: 'articles checkout', runnerId, workDir: '/tmp/articles-spec' } });
  const spaceId = randomUUID();
  await h.prisma.wikiSpace.create({
    data: {
      id: spaceId, ownerId: id, slug: `articles-${spaceId.slice(0, 8)}`, title: 'Articles job spec',
      repoUrlNorm: options.topicless ? 'github.com/example/release-garden' : 'github.com/example/orbit', rootCommitSha: 'a'.repeat(40),
      settings: { maintenance: { workspaceId } },
    },
  });
  await reconcileMachineFromWorkspace(h.prisma, workspaceId);
  if (!options.topicless) await h.prisma.wikiTopic.createMany({ data: orbitSpaceTopicRows(id, spaceId) });
  return { id, spaceId, workspaceId, runnerId };
}

const ownerPrincipal = (o: Owner): WikiPrincipal => ({ origin: 'owner', ownerId: o.id, userId: o.id, sessionId: null });

/** The owner's own adds, applied at once: their entry ids, in the order given. */
async function adds(h: Harness, o: Owner, entries: Array<Record<string, unknown>>): Promise<string[]> {
  const ids: string[] = [];
  for (let at = 0; at < entries.length; at += 30) {
    const answer = await h.wiki.submitChangeset(ownerPrincipal(o), o.spaceId, {
      rationale: 'what the articles are written from',
      ops: entries.slice(at, at + 30).map((entry) => ({ op: 'add', entry })),
    });
    for (const op of answer.ops as Array<{ status: string; entryId: string }>) {
      assert.equal(op.status, 'applied', `the owner's add applies at once: ${JSON.stringify(op).slice(0, 300)}`);
      ids.push(op.entryId);
    }
  }
  return ids;
}

function pitfall(title: string, summary: string, at: string, topics?: string[]): Record<string, unknown> {
  return {
    kind: 'pitfall',
    title,
    summary,
    fields: { trigger: { paths: [at], commands: [] }, symptom: summary, cause: '顺序不对。', fix: '按顺序来。' },
    anchors: [{ type: 'path', path: at }],
    ...(topics ? { topics } : {}),
  };
}

/** Every wiki_topic row of a space, every column, as the database holds it: what "keeps every row" compares. */
async function topicRows(h: Harness, spaceId: string): Promise<string> {
  const rows = await h.sql.query(`SELECT to_jsonb(t) AS "row" FROM "wiki_topic" t WHERE "space_id" = $1 ORDER BY "slug"`, [spaceId]);
  return JSON.stringify(rows.rows.map((r) => r.row));
}

/** A small topic (the database's, by its paths) and a big one (the web client's, in two directories). */
async function topics(h: Harness, o: Owner): Promise<{ database: string[]; web: string[] }> {
  const database = await adds(h, o, Array.from({ length: 4 }, (_, i) =>
    pitfall(`迁移编号先扫描再取 ${i}`, `取迁移号之前先扫描 main 和各个项目分支，第 ${i} 条。`, `src/apiserver/prisma/migrations/04${i}0_x/migration.sql`)));
  const web = await adds(h, o, [
    ...Array.from({ length: 26 }, (_, i) =>
      pitfall(`组件测试要 stub 渲染 ${i}`, `组件的渲染测试里先 stub 子组件，第 ${i} 条。`, `src/web/src/components/Widget${i}.tsx`)),
    ...Array.from({ length: 24 }, (_, i) =>
      pitfall(`lib 请求一律走 api 模块 ${i}`, `lib 里发请求一律经过 api 模块，第 ${i} 条。`, `src/web/src/lib/client${i}.ts`)),
  ]);
  return { database, web };
}

async function snapshot(h: Harness, o: Owner, sha = SHA): Promise<void> {
  await h.prisma.wikiRepoSnapshot.deleteMany({ where: { spaceId: o.spaceId } });
  await h.prisma.wikiRepoSnapshot.create({
    data: { spaceId: o.spaceId, ownerId: o.id, sha, digest: 'd'.repeat(64), sizeBytes: BigInt(2), fragmentCount: 1, fragments: { create: [{ ordinal: 0, content: '{}' }] } },
  });
}

function config(h: Harness): WikiSystemModelConfig {
  return readWikiSystemModel({
    ORBIT_WIKI_MODEL_BASE_URL: h.model.base,
    ORBIT_WIKI_MODEL_API_KEY: KEY,
    ORBIT_WIKI_MODEL: MODEL,
    ORBIT_WIKI_MODEL_CONCURRENCY: '4',
  });
}

/**
 * The workers a case started: stopped after it, so a case that fails halfway leaves nothing claiming. Its jobs end with
 * it too: the next case's worker claims for every owner, so a job a case left queued or running (a failed assertion,
 * or a job taken again after its hand-back) would run there and answer that case's model calls.
 */
const live: Array<{ queue: WikiModelRequestQueue; executor: WikiJobExecutor }> = [];

afterEach(async () => {
  for (const one of live.splice(0)) {
    await one.executor.onModuleDestroy().catch(() => undefined);
    await one.queue.onModuleDestroy().catch(() => undefined);
  }
  const h = await harness?.catch(() => undefined);
  if (h && h.owners.length > 0) await h.sql.query('DELETE FROM "wiki_job" WHERE "owner_id" = ANY($1::uuid[])', [h.owners]);
});

function worker(h: Harness, extra: { snapshotWaitMs?: number } = {}): { queue: WikiModelRequestQueue; executor: WikiJobExecutor } {
  const options = { leaseMs: 2_000, renewMs: 300, partialMs: 100, pollMs: 30 };
  const service = h.prisma as unknown as PrismaService;
  const queue = new WikiModelRequestQueue(service, config(h), new WikiModelStatusProbe(service, config(h)), undefined, options);
  const executor = new WikiJobExecutor(service, queue, options, {
    articles: wikiArticlesJobRunner({ prisma: service, articles: h.articles, repoOps: h.ops, model: MODEL, ...extra }),
  });
  live.push({ queue, executor });
  return { queue, executor };
}

async function modelUp(h: Harness): Promise<void> {
  await h.sql.query('DELETE FROM "wiki_model_status"');
  await new WikiModelStatusProbe(h.prisma as unknown as PrismaService, config(h)).check();
}

interface JobRow {
  id: string;
  state: string;
  waiting_for: string | null;
  lease_owner: string | null;
  attempts: number;
  failure_kind: string | null;
  error: string | null;
  priority: number;
  input: Record<string, unknown>;
  report: Record<string, unknown> | null;
}

async function jobs(h: Harness, o: Owner): Promise<JobRow[]> {
  const { rows } = await h.sql.query<JobRow>(
    `SELECT "id", "state", "waiting_for", "lease_owner", "attempts", "failure_kind", "error", "priority", "input", "report"
     FROM "wiki_job" WHERE "space_id" = $1 AND "kind" = 'articles' ORDER BY "created_at", "id"`, [o.spaceId]);
  return rows;
}

/** Run the worker until `done` says so, or fail at the deadline. */
async function until(what: string, worker_: { queue: WikiModelRequestQueue; executor: WikiJobExecutor }, done: () => Promise<boolean>, seconds = 30): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    if (await done()) return;
    assert.ok(Date.now() < deadline, `${what} within ${seconds}s`);
    await worker_.executor.runOnce();
    await worker_.queue.runOnce();
    await delay(30);
  }
}

const settled = (rows: JobRow[]) => rows.length > 0 && rows.every((row) => ['succeeded', 'failed'].includes(row.state));

/** Every part of a topic as the owner reads it, and the footnote check: each footnote names an entry of the topic. */
async function footnotesHold(h: Harness, o: Owner, slug: string, entries: readonly string[]): Promise<WikiArticleView[]> {
  const lead = await h.articles.article(o.id, o.spaceId, slug, 0);
  const views = [lead, ...(await Promise.all(lead.parts.map((part) => h.articles.article(o.id, o.spaceId, slug, part.part))))];
  const topic = new Set(entries);
  for (const view of views) {
    assert.ok(view.blocks.length > 0, `${slug} part ${view.part} has sentences`);
    assert.ok(view.footnotes.length > 0, `${slug} part ${view.part} has footnotes`);
    for (const footnote of view.footnotes) {
      assert.ok(topic.has(footnote.entryId), `${slug} part ${view.part}: footnote ${footnote.n} names an entry of the topic`);
      assert.ok(footnote.entry !== null, `${slug} part ${view.part}: footnote ${footnote.n} resolves to the entry as it stands`);
      assert.equal(footnote.revision, footnote.entry?.currentRevision, 'at the revision it was written from');
    }
    for (const block of view.blocks) {
      for (const sentence of block.sentences) {
        assert.ok(sentence.notes.length > 0, `every kept sentence keeps a footnote: ${sentence.text}`);
        for (const n of sentence.notes) assert.ok(n >= 1 && n <= view.footnotes.length, `footnote ${n} of ${view.footnotes.length}`);
        assert.doesNotMatch(sentence.text, /\[\d+\]/u, 'the markers are out of the text');
      }
    }
    assert.ok(view.chars <= WIKI_ARTICLE_RULES.maxChars, `${view.chars} characters`);
    assert.equal(view.model, MODEL, 'written with the System model');
  }
  return views;
}

// ── 1. the articles, written by the server ──────────────────────────────────────────────────────

test('the server writes the changed topics\' articles, and the footnote check keeps only what names the topic\'s entries', { skip, timeout: 120_000 }, async () => {
  const h = await boot();
  const o = await owner(h);
  const made = await topics(h, o);
  await snapshot(h, o);
  const rowsBefore = await topicRows(h, o.spaceId);
  await modelUp(h);
  h.model.hits.length = 0;
  h.model.status = () => 200;
  h.model.before = async () => undefined;
  h.model.answer = writer(['Component rendering', 'lib requests']);
  const w = worker(h);
  assert.equal(await enqueueWikiArticlesJob(h.prisma as unknown as PrismaService, { ownerId: o.id, spaceId: o.spaceId }), true);
  await until('the articles job', w, async () => settled(await jobs(h, o)), 90);
  const [job] = await jobs(h, o);
  assert.equal(job.state, 'succeeded', `job ${job.state}: ${job.error}`);
  assert.equal(job.priority, WIKI_ARTICLES_JOB.priority);
  const report = job.report as { written: number; failed: number; ref: string; model: string; calls: number; topics: Array<{ slug: string; outcome: string }>; stats: { markersStripped: number; sentencesDeleted: number } };
  assert.equal(report.ref, SHA, 'written at the snapshot\'s commit');
  assert.equal(report.model, MODEL);
  assert.deepEqual(report.topics.map((topic) => [topic.slug, topic.outcome]).sort(), [['database', 'written'], ['web-client', 'written']]);
  assert.ok(report.stats.markersStripped >= 1 && report.stats.sentencesDeleted >= 1, 'the check stripped the stray marker and deleted the bare sentence');
  // A space that has topics keeps every row, category and path pattern: it is not derived (contract `articles.derivation`).
  assert.deepEqual((report as unknown as { derived: string[] }).derived, [], 'nothing derived');
  assert.equal(await topicRows(h, o.spaceId), rowsBefore, 'the space\'s wiki_topic rows, byte for byte');

  // The small topic: one article. The big one: an overview over two subtopics that hold its entries, each once.
  const database = await footnotesHold(h, o, 'database', made.database);
  assert.deepEqual(database.map((view) => view.kind), ['article']);
  const web = await footnotesHold(h, o, 'web-client', made.web);
  assert.equal(web[0].kind, 'overview');
  assert.deepEqual(web.slice(1).map((view) => view.kind), ['subtopic', 'subtopic']);
  const pooled = web.slice(1).flatMap((view) => view.entryIds);
  assert.equal(new Set(pooled).size, made.web.length, 'every entry of the topic is in exactly one subtopic');
  for (const view of web.slice(1)) {
    const dirs = new Set(view.entries.map((entry) => (entry.anchors as Array<{ path: string }>)[0].path.split('/')[3]));
    assert.equal(dirs.size, 1, `a subtopic holds one directory, not ${[...dirs].join(' and ')}`);
  }
  const rows = await h.prisma.wikiTopicSummary.findMany({ where: { ownerId: o.id }, select: { ref: true, model: true } });
  assert.ok(rows.length === 4 && rows.every((row) => row.ref === SHA && row.model === MODEL));

  // Every call went through the queue, as the job's: the writer's system prompt, the contract's max_tokens.
  const requests = await h.prisma.wikiModelRequest.findMany({ where: { jobId: job.id }, select: { step: true, unit: true, state: true } });
  assert.equal(requests.length, h.model.hits.length, 'one request a call');
  assert.equal(report.calls, requests.length);
  assert.ok(requests.every((request) => request.step === WIKI_ARTICLES_JOB.step && request.state === 'succeeded'));
  assert.deepEqual(requests.filter((request) => request.unit.includes('/name-')).length, 2, 'the two groups were named');
  for (const hit of h.model.hits) {
    assert.match(hit.system, /encyclopedia-style wiki articles/u);
    assert.equal(hit.maxTokens, hit.prompt.includes('Give this group a short English subheading') ? WIKI_ARTICLES_JOB.nameMaxTokens : WIKI_ARTICLES_JOB.articleMaxTokens);
  }

  // Nothing changed since: the next job asks nothing and writes nothing.
  const asked = h.model.hits.length;
  assert.equal(await enqueueWikiArticlesJob(h.prisma as unknown as PrismaService, { ownerId: o.id, spaceId: o.spaceId }), true);
  await until('the second job', w, async () => settled(await jobs(h, o)), 30);
  const second = (await jobs(h, o))[1];
  assert.equal(second.state, 'succeeded');
  assert.deepEqual((second.report as { topics: unknown[] }).topics, [], 'no topic\'s entries changed');
  assert.equal(h.model.hits.length, asked, 'the model was not asked again');
});

// ── 2. the ref: the snapshot's, asked for when there is none ─────────────────────────────────────

test('no snapshot yet: the job asks the space\'s runner for one, parks without a lease, and writes at its commit once it lands', { skip, timeout: 240_000 }, async () => {
  const h = await boot();
  const o = await owner(h);
  await adds(h, o, Array.from({ length: 3 }, (_, i) =>
    pitfall(`迁移编号先扫描再取 ${i}`, `取迁移号之前先扫描，第 ${i} 条。`, `src/apiserver/prisma/migrations/05${i}0_x/migration.sql`)));
  await modelUp(h);
  h.model.hits.length = 0;
  h.model.status = () => 200;
  h.model.before = async () => undefined;
  h.model.answer = writer();
  const w = worker(h);
  await enqueueWikiArticlesJob(h.prisma as unknown as PrismaService, { ownerId: o.id, spaceId: o.spaceId });
  // Parked: waiting for the repository, no lease, and one snapshot asked of the workspace's runner.
  await until('the job to park', w, async () => (await jobs(h, o))[0]?.state === 'waiting', 60);
  const parked = (await jobs(h, o))[0];
  assert.equal(parked.waiting_for, 'repo');
  assert.equal(parked.lease_owner, null, 'a parked job holds no lease');
  const asked = await h.prisma.wikiRepoOp.findMany({ where: { jobId: parked.id }, select: { id: true, kind: true, runnerId: true, state: true } });
  assert.deepEqual(asked.map((op) => [op.kind, op.runnerId, op.state]), [['snapshot', o.runnerId, 'queued']]);
  assert.equal(h.model.hits.length, 0, 'nothing was asked of the model before the ref was known');

  // The runner beats, takes it, and answers with the commit it read.
  const leaseOwner = randomUUID();
  const [claim] = await h.ops.dispatch({ runnerId: o.runnerId, leaseOwner, draining: false, capabilities: [WIKI_REPO_OP_CAPABILITY] });
  assert.equal(claim.kind, 'snapshot');
  const sha = 'feedface'.repeat(5);
  await h.ops.applyWikiRepoOpResult({
    id: claim.id, runnerId: o.runnerId,
    body: { claimGeneration: claim.claimGeneration, leaseOwner, state: 'succeeded', result: { sha, index: '{"paths":[]}' } },
  });
  await until('the job to resume and write', w, async () => settled(await jobs(h, o)), 40);
  const done = (await jobs(h, o))[0];
  assert.equal(done.state, 'succeeded', `${done.state}: ${done.error}`);
  assert.equal((done.report as { ref: string }).ref, sha);
  const row = await h.prisma.wikiTopicSummary.findFirst({ where: { ownerId: o.id, part: 0 }, select: { ref: true } });
  assert.equal(row?.ref, sha, 'the article names the commit the runner read');
  assert.equal(await h.prisma.wikiRepoOp.count({ where: { jobId: done.id } }), 1, 'asked once');

  // A snapshot that fails: asked for once, and the articles are written without a ref.
  const failing = await owner(h);
  await adds(h, failing, [pitfall('迁移先 generate', '改了 schema 先 prisma generate。', 'src/apiserver/prisma/schema.prisma')]);
  await modelUp(h);
  const w2 = worker(h);
  await enqueueWikiArticlesJob(h.prisma as unknown as PrismaService, { ownerId: failing.id, spaceId: failing.spaceId });
  await until('the second space\'s job to park', w2, async () => (await jobs(h, failing))[0]?.state === 'waiting', 60);
  const [bad] = await h.ops.dispatch({ runnerId: failing.runnerId, leaseOwner, draining: false, capabilities: [WIKI_REPO_OP_CAPABILITY] });
  await h.ops.applyWikiRepoOpResult({
    id: bad.id, runnerId: failing.runnerId,
    body: { claimGeneration: bad.claimGeneration, leaseOwner, state: 'failed', error: 'the checkout is not the space\'s repository' },
  });
  await until('the job to write without a ref', w2, async () => settled(await jobs(h, failing)), 40);
  const without = (await jobs(h, failing))[0];
  assert.equal(without.state, 'succeeded', `${without.state}: ${without.error}`);
  assert.equal((without.report as { ref: string | null }).ref, null);
  assert.match((without.report as { refWhy: string }).refWhy, /ended failed: the checkout is not the space's repository/u);
  assert.equal(without.attempts, 1, 'the failed snapshot was the platform\'s attempt, counted once');
  assert.equal(await h.prisma.wikiRepoOp.count({ where: { jobId: without.id } }), 1, 'not asked for twice');
  const unreffed = await h.prisma.wikiTopicSummary.findFirst({ where: { ownerId: failing.id, part: 0 }, select: { ref: true } });
  assert.equal(unreffed?.ref, null);
});

// ── 3. the model's endpoint: a 401 stops the queue, a 500 is tried again ─────────────────────────

test('the System model refuses the key: the queue stops at the first 401, nothing is written, and the job waits as infra', { skip, timeout: 120_000 }, async () => {
  const h = await boot();
  const o = await owner(h);
  await adds(h, o, Array.from({ length: 3 }, (_, i) => pitfall(`迁移 ${i}`, `迁移说明 ${i}。`, `src/apiserver/prisma/migrations/06${i}0_x/migration.sql`)));
  await snapshot(h, o);
  await modelUp(h);
  h.model.hits.length = 0;
  h.model.status = () => 401;
  h.model.before = async () => undefined;
  h.model.answer = writer();
  const w = worker(h);
  await enqueueWikiArticlesJob(h.prisma as unknown as PrismaService, { ownerId: o.id, spaceId: o.spaceId });
  await until('the first call', w, async () => h.model.hits.length >= 1, 60);
  // The model counts the call when it arrives; the queue settles it afterwards (the probe writes auth_failed, the request
  // goes back). Wait for that, however slow the host, so the passes below all run against the refused key.
  await w.queue.whenIdle();
  for (let i = 0; i < 20; i += 1) {
    await w.executor.runOnce();
    await w.queue.runOnce();
    await delay(30);
  }
  assert.equal(h.model.hits.length, 1, 'the endpoint was asked once: the queue stops at the first 401');
  const status = await h.prisma.wikiModelStatus.findUnique({ where: { id: 1 }, select: { state: true } });
  assert.equal(status?.state, 'auth_failed');
  assert.equal(await h.prisma.wikiTopicSummary.count({ where: { ownerId: o.id } }), 0, 'nothing was written');
  // The request waits for the key until its step's limit; then the job is the platform's to retry, not ended.
  const [job] = await jobs(h, o);
  await h.sql.query(`UPDATE "wiki_model_request" SET "enqueued_at" = now() - interval '901 seconds' WHERE "job_id" = $1`, [job.id]);
  await h.sql.query(`UPDATE "wiki_model_status" SET "since" = now() - interval '901 seconds'`);
  // Only the queue's pass runs here: it fails the request, and the job's own run hands the job back. A claim pass would
  // take the job again before it is read, as its first retry is due at once (WIKI_JOB.retryBackoffSeconds[0] is 0).
  await w.queue.runOnce();
  await w.executor.whenIdle();
  const back = (await jobs(h, o))[0];
  assert.equal(back.state, 'queued', 'retried, not ended');
  assert.equal(back.attempts, 1);
  assert.match(back.error ?? '', /waited past its step's limit/u);
  assert.equal(await h.prisma.wikiTopicSummary.count({ where: { ownerId: o.id } }), 0);
  await h.sql.query('DELETE FROM "wiki_job" WHERE "id" = $1', [job.id]);
});

test('a 500 is tried again by the queue, and the article is written from the answer that came', { skip, timeout: 120_000 }, async () => {
  const h = await boot();
  const o = await owner(h);
  await adds(h, o, Array.from({ length: 3 }, (_, i) => pitfall(`迁移 ${i}`, `迁移说明 ${i}。`, `src/apiserver/prisma/migrations/07${i}0_x/migration.sql`)));
  await snapshot(h, o);
  await modelUp(h);
  h.model.hits.length = 0;
  h.model.status = (n) => (n === 1 ? 500 : 200);
  h.model.before = async () => undefined;
  h.model.answer = writer();
  const w = worker(h);
  await enqueueWikiArticlesJob(h.prisma as unknown as PrismaService, { ownerId: o.id, spaceId: o.spaceId });
  await until('the job', w, async () => settled(await jobs(h, o)), 60);
  const [job] = await jobs(h, o);
  assert.equal(job.state, 'succeeded', `${job.state}: ${job.error}`);
  assert.equal(h.model.hits.length, 2, 'asked twice: the 500, then the answer');
  const [request] = await h.prisma.wikiModelRequest.findMany({ where: { jobId: job.id }, select: { attempts: true, state: true } });
  assert.equal(request.state, 'succeeded');
  assert.equal(request.attempts, 1, 'the queue put the call back once after the 500, on its own backoff');
  assert.equal(await h.prisma.wikiTopicSummary.count({ where: { ownerId: o.id, part: 0 } }), 1, 'the article was written');
});

// ── 4. entries that move while the model writes ──────────────────────────────────────────────────

test('entries that change while the articles are written: WIKI_ARTICLE_STALE leaves the topic unwritten, and the job fails as content', { skip, timeout: 120_000 }, async () => {
  const h = await boot();
  const o = await owner(h);
  const [first] = await adds(h, o, Array.from({ length: 3 }, (_, i) =>
    pitfall(`迁移 ${i}`, `迁移说明 ${i}。`, `src/apiserver/prisma/migrations/08${i}0_x/migration.sql`)));
  await snapshot(h, o);
  await modelUp(h);
  h.model.hits.length = 0;
  h.model.status = () => 200;
  h.model.answer = writer();
  // While the model writes, the owner amends one of the topic's entries: its fingerprint moves.
  let amended = false;
  h.model.before = async () => {
    if (amended) return;
    amended = true;
    const answer = await h.wiki.submitChangeset(ownerPrincipal(o), o.spaceId, {
      rationale: 'a sharper summary',
      ops: [{ op: 'amend', entryId: first, baseRevision: 1, changes: { summary: '迁移说明，改得更清楚。' } }],
    });
    assert.equal((answer.ops as Array<{ status: string }>)[0].status, 'applied', JSON.stringify(answer).slice(0, 300));
  };
  const w = worker(h);
  await enqueueWikiArticlesJob(h.prisma as unknown as PrismaService, { ownerId: o.id, spaceId: o.spaceId });
  await until('the job', w, async () => settled(await jobs(h, o)), 60);
  const [job] = await jobs(h, o);
  assert.equal(job.state, 'failed');
  assert.equal(job.failure_kind, 'content');
  assert.match(job.error ?? '', /1 topic was left unwritten: the next run tries again/u);
  const report = job.report as { failed: number; topics: Array<{ slug: string; outcome: string; why: string }> };
  assert.equal(report.failed, 1);
  assert.equal(report.topics[0].outcome, 'failed');
  assert.match(report.topics[0].why, /^WIKI_ARTICLE_STALE: /u);
  assert.equal(await h.prisma.wikiTopicSummary.count({ where: { ownerId: o.id } }), 0, 'nothing was written from the old entries');
});

// ── 5. the trigger ──────────────────────────────────────────────────────────────────────────────

/**
 * How a maintenance run of the space ended, as its job's end hands it on (`finishWikiMaintenanceJob`): the outcome, how
 * the run was made — `catchUp`, off its run row — and whether its report recorded an op.
 */
function runEnd(h: Harness, o: Owner, end: { outcome: 'succeeded' | 'failed' | 'truncated'; catchUp?: 'active' | 'paused' | null; ops?: boolean }): Promise<boolean> {
  return queueWikiArticlesAfterRun(h.prisma as unknown as PrismaService, {
    ownerId: o.id,
    spaceId: o.spaceId,
    outcome: end.outcome,
    catchUp: end.catchUp ?? null,
    recordedOps: end.ops !== false,
  });
}

test('a maintenance run\'s end makes one articles job: succeeded, ops recorded, not behind — one per space while it waits', { skip, timeout: 60_000 }, async () => {
  const h = await boot();
  const o = await owner(h);

  // Runs the rule does not name: failed, truncated, behind (active or paused), no ops.
  assert.equal(await runEnd(h, o, { outcome: 'failed' }), false);
  assert.equal(await runEnd(h, o, { outcome: 'truncated' }), false);
  assert.equal(await runEnd(h, o, { outcome: 'succeeded', catchUp: 'active' }), false);
  assert.equal(await runEnd(h, o, { outcome: 'succeeded', catchUp: 'paused' }), false);
  assert.equal(await runEnd(h, o, { outcome: 'succeeded', ops: false }), false);
  assert.equal((await jobs(h, o)).length, 0);

  // The run it names: one articles job, background, with nothing in its input.
  assert.equal(await runEnd(h, o, { outcome: 'succeeded' }), true);
  let made = await jobs(h, o);
  assert.equal(made.length, 1);
  assert.deepEqual([made[0].state, made[0].priority, made[0].input], ['queued', WIKI_ARTICLES_JOB.priority, {}]);
  // Another run ends while it is queued, or parked: it covers that one too.
  assert.equal(await runEnd(h, o, { outcome: 'succeeded' }), false);
  await h.sql.query(`UPDATE "wiki_job" SET "state" = 'waiting', "waiting_for" = 'repo' WHERE "id" = $1`, [made[0].id]);
  assert.equal(await runEnd(h, o, { outcome: 'succeeded' }), false);
  // Once it runs it may have read the plan: the next run's end queues one behind it.
  await h.sql.query(`UPDATE "wiki_job" SET "state" = 'running', "waiting_for" = NULL, "lease_owner" = gen_random_uuid(),
    "lease_generation" = gen_random_uuid(), "lease_deadline_at" = now() + interval '1 minute' WHERE "id" = $1`, [made[0].id]);
  assert.equal(await runEnd(h, o, { outcome: 'succeeded' }), true);
  made = await jobs(h, o);
  assert.deepEqual(made.map((row) => row.state), ['running', 'queued']);
  assert.equal(await runEnd(h, o, { outcome: 'succeeded' }), false, 'one is queued already');
  await h.sql.query(`DELETE FROM "wiki_job" WHERE "space_id" = $1`, [o.spaceId]);
});

// ── 6. a worker stopped mid-job: the report is the whole job's ───────────────────────────────────

/**
 * What a model writes for this case, the same whoever asks and however often: a group named by what its entries say
 * rather than by the order the names are asked in (`writer` counts its calls, and a call the stop cut off is asked
 * again), and an article as `writer` writes one.
 */
function stableWriter(): (prompt: string) => string {
  const article = writer();
  return (prompt) => {
    if (prompt.includes('起一个简短的中文小标题')) return `好的，这组的小标题是：\n「${prompt.includes('stub 渲染') ? '组件渲染' : 'lib 请求'}」`;
    return article(prompt);
  };
}

/** Which of the two topics a prompt writes, by the words its entries carry. */
function topicOfPrompt(prompt: string): string {
  return prompt.includes('迁移编号') ? 'database' : 'web-client';
}

interface ArticlesReport {
  derived: string[];
  ref: string | null;
  topics: Array<{ slug: string; entries: number; outcome: string; parts: Array<{ kind: string; kept: boolean; stats: Record<string, number> }> }>;
  written: number;
  unchanged: number;
  failed: number;
  calls: number;
  usage: { inputTokens: number; outputTokens: number };
  stats: Record<string, number>;
}

/** A report's totals and topics: what two runs of the same job on two spaces of the same shape must agree on. */
function articlesTotals(report: ArticlesReport): Record<string, unknown> {
  return {
    derived: report.derived, ref: report.ref, written: report.written, unchanged: report.unchanged, failed: report.failed,
    calls: report.calls, usage: report.usage, stats: report.stats,
    topics: report.topics.map((topic) => ({ slug: topic.slug, entries: topic.entries, outcome: topic.outcome, parts: topic.parts.map((part) => part.kind).sort() }))
      .sort((a, b) => (a.slug < b.slug ? -1 : 1)),
  };
}

test('a worker stopped once the first topic is written hands the job back, and the report the replay ends with is the whole job\'s', { skip, timeout: 180_000 }, async () => {
  const h = await boot();
  const service = h.prisma as unknown as PrismaService;
  // Two spaces of the same shape: one job runs straight through, the other is stopped once its first topic is written.
  const straight = await owner(h);
  await topics(h, straight);
  await snapshot(h, straight);
  const stopped = await owner(h);
  const made = await topics(h, stopped);
  await snapshot(h, stopped);
  await modelUp(h);
  h.model.hits.length = 0;
  h.model.status = () => 200;
  h.model.before = async () => undefined;
  h.model.answer = stableWriter();

  // What the job reports when nothing stops it.
  const through = worker(h);
  await enqueueWikiArticlesJob(service, { ownerId: straight.id, spaceId: straight.spaceId });
  await until('the job that runs straight through', through, async () => settled(await jobs(h, straight)), 90);
  const [whole] = await jobs(h, straight);
  assert.equal(whole.state, 'succeeded', `${whole.state}: ${whole.error}`);
  await through.executor.onModuleDestroy();
  await through.queue.onModuleDestroy();

  // The other job: the first topic's calls are answered; the second topic's first call is held while the worker stops.
  let first: string | null = null;
  let holding = false;
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.model.before = async (prompt) => {
    const topic = topicOfPrompt(prompt);
    first ??= topic;
    if (topic === first) return;
    holding = true;
    await released;
  };
  const one = worker(h);
  await enqueueWikiArticlesJob(service, { ownerId: stopped.id, spaceId: stopped.spaceId });
  await until('the first topic written and the second one\'s first call in flight', one, async () =>
    holding && (await h.prisma.wikiTopicSummary.count({ where: { ownerId: stopped.id, part: 0 } })) === 1, 90);
  // SIGTERM: the job's wait for the held call is cancelled and the job is handed back; the call is let go with it.
  await one.executor.onModuleDestroy();
  await one.queue.onModuleDestroy();
  release();
  h.model.before = async () => undefined;
  const [back] = await jobs(h, stopped);
  assert.deepEqual([back.state, back.attempts, back.error], ['queued', 0, WIKI_JOB_HANDED_BACK], 'the job is handed back, nothing counted');

  // The next worker takes it over: its plan no longer names the topic written before the stop, and it writes the other.
  const two = worker(h);
  await until('the replay', two, async () => settled(await jobs(h, stopped)), 90);
  const [done] = await jobs(h, stopped);
  assert.equal(done.state, 'succeeded', `${done.state}: ${done.error}`);
  const report = done.report as unknown as ArticlesReport;
  // What the same job reports when nothing stops it, to the topic and the call.
  assert.deepEqual(articlesTotals(report), articlesTotals(whole.report as unknown as ArticlesReport), 'the stopped job reports what the straight one does');

  // The space has Orbit's topics: neither attempt derived any.
  assert.deepEqual(report.derived, []);
  // Every topic it wrote — the one before the stop too — written, once.
  assert.deepEqual(report.topics.map((topic) => [topic.slug, topic.outcome]).sort(), [['database', 'written'], ['web-client', 'written']]);
  assert.deepEqual([report.written, report.unchanged, report.failed], [2, 0, 0]);
  assert.deepEqual(report.topics.map((topic) => [topic.slug, topic.entries]).sort(), [['database', made.database.length], ['web-client', made.web.length]]);
  // Each topic's parts as they were written, and the counts of the whole job's parts summed.
  const stored = await h.prisma.wikiTopicSummary.findMany({ where: { ownerId: stopped.id }, select: { kind: true, stats: true, topic: { select: { slug: true } } } });
  for (const topic of report.topics) {
    assert.deepEqual(topic.parts.map((part) => part.kind).sort(), stored.filter((row) => row.topic.slug === topic.slug).map((row) => row.kind).sort(), `${topic.slug}'s parts`);
  }
  assert.deepEqual(report.stats, sumStats(stored.map((row) => row.stats as unknown as Parameters<typeof sumStats>[0][number])), 'the parts\' counts, every part once');
  assert.equal(report.ref, SHA);
  // Its calls are the job's requests, each once: the call the stop cut off was asked again under its own row.
  const requests = await h.prisma.wikiModelRequest.findMany({ where: { jobId: done.id }, select: { state: true, inputTokens: true, outputTokens: true } });
  assert.ok(requests.every((request) => request.state === 'succeeded'), JSON.stringify(requests));
  assert.equal(report.calls, requests.length, 'every call of the job, the attempt the stop cut short included');
  assert.deepEqual(report.usage, {
    inputTokens: requests.reduce((total, request) => total + (request.inputTokens ?? 0), 0),
    outputTokens: requests.reduce((total, request) => total + (request.outputTokens ?? 0), 0),
  });
});

// ── 7. a space's own topics (space isolation, D2a and D3a) ──────────────────────────────────────

/** What the System model names for a derivation prompt: each slug it is shown, filed under a category of the space's. */
function deriver(article: (prompt: string) => string): (prompt: string) => string {
  return (prompt) => {
    if (!prompt.includes('CATEGORIES ALREADY IN USE')) return article(prompt);
    const named: Record<string, { title: string; description: string; category: string; categoryTitle: string }> = {
      'release-notes': { title: 'Release notes', description: 'How the release notes are cut from each tag.', category: 'shipping', categoryTitle: 'Shipping' },
      'build-cache': { title: 'Build cache', description: 'How the build cache is keyed and invalidated.', category: 'build-ci', categoryTitle: 'Build & CI' },
    };
    const slugs = [...prompt.matchAll(/^- ([a-z0-9-]+) \(\d+ entr/gmu)].map((m) => m[1]);
    return `Here are the topics:\n\`\`\`json\n${JSON.stringify(slugs.map((slug) => ({ slug, ...named[slug] })))}\n\`\`\``;
  };
}

test('a topic-less space on another repository ends its job with topics derived from its own entries, and none of Orbit\'s', { skip, timeout: 120_000 }, async () => {
  const h = await boot();
  const o = await owner(h, { topicless: true });
  const [notesA, notesB, notesC] = await adds(h, o, [
    pitfall('发布说明从 tag 生成', '每个 tag 的发布说明从它自己的提交生成。', 'docs/releases/README.md', ['release-notes']),
    pitfall('发布说明要列出 PR', '发布说明每一行都链接它的 PR。', 'docs/releases/TEMPLATE.md', ['release-notes']),
    pitfall('发布说明先过校对', '发布说明发出前先过一遍校对。', 'docs/releases/CHECKLIST.md', ['release-notes']),
  ]);
  const [cache] = await adds(h, o, [pitfall('构建缓存按 lockfile 取键', 'lockfile 一变整个缓存失效。', 'ci/cache.yml', ['build-cache'])]);
  await snapshot(h, o);
  await modelUp(h);
  h.model.hits.length = 0;
  h.model.status = () => 200;
  h.model.before = async () => undefined;
  h.model.answer = deriver(writer());
  const w = worker(h);
  assert.equal(await h.prisma.wikiTopic.count({ where: { spaceId: o.spaceId } }), 0, 'the space starts with no topic');
  await enqueueWikiArticlesJob(h.prisma as unknown as PrismaService, { ownerId: o.id, spaceId: o.spaceId });
  await until('the articles job', w, async () => settled(await jobs(h, o)), 90);
  const [job] = await jobs(h, o);
  assert.equal(job.state, 'succeeded', `job ${job.state}: ${job.error}`);
  const report = job.report as unknown as ArticlesReport;

  // The topics: the slugs its entries name, each with the title, description, category key and title the model named.
  const rows = await h.prisma.wikiTopic.findMany({
    where: { spaceId: o.spaceId }, orderBy: { slug: 'asc' },
    select: { slug: true, title: true, description: true, category: true, categoryTitle: true, pathPrefixes: true, derived: true },
  });
  assert.deepEqual(rows, [
    { slug: 'build-cache', title: 'Build cache', description: 'How the build cache is keyed and invalidated.', category: 'build-ci', categoryTitle: 'Build & CI', pathPrefixes: [], derived: true },
    { slug: 'release-notes', title: 'Release notes', description: 'How the release notes are cut from each tag.', category: 'shipping', categoryTitle: 'Shipping', pathPrefixes: [], derived: true },
  ]);
  // Zero rows written from Orbit's former default topics.
  const orbit = await h.prisma.wikiTopic.count({ where: { spaceId: o.spaceId, slug: { in: ORBIT_SPACE_TOPICS.map((topic) => topic.slug) } } });
  assert.equal(orbit, 0, 'no row of Orbit\'s topics');
  assert.deepEqual([...report.derived].sort(), ['build-cache', 'release-notes']);

  // One derivation call, the first, with the slugs the entries name, the most named first; then the articles.
  const derive = h.model.hits.filter((hit) => hit.prompt.includes('CATEGORIES ALREADY IN USE'));
  assert.equal(derive.length, 1);
  assert.equal(h.model.hits[0], derive[0], 'derivation comes before the plan');
  assert.match(derive[0].system, /organize the topics of a code repository's wiki/u);
  assert.equal(derive[0].maxTokens, WIKI_ARTICLES_JOB.deriveMaxTokens);
  assert.ok(derive[0].prompt.includes('CATEGORIES ALREADY IN USE:\n(none yet)\n'));
  assert.ok(derive[0].prompt.indexOf('- release-notes (3 entries)') < derive[0].prompt.indexOf('- build-cache (1 entry)'), derive[0].prompt);
  for (const topic of ORBIT_SPACE_TOPICS) assert.ok(!derive[0].prompt.includes(`- ${topic.slug} (`), `the prompt names no topic of Orbit's: ${topic.slug}`);

  // The articles are written under the derived topics, each from the entries that name it.
  assert.deepEqual(report.topics.map((topic) => [topic.slug, topic.outcome]).sort(), [['build-cache', 'written'], ['release-notes', 'written']]);
  await footnotesHold(h, o, 'release-notes', [notesA, notesB, notesC]);
  await footnotesHold(h, o, 'build-cache', [cache]);
  // The directory lists the space's own categories, under the titles they carry.
  const directory = await h.articles.directory(o.id, o.spaceId);
  assert.deepEqual(directory.categories.map((c) => [c.key, c.title, c.topics.map((t) => t.slug)]), [
    ['build-ci', 'Build & CI', ['build-cache']],
    ['shipping', 'Shipping', ['release-notes']],
  ]);

  // The next job: nothing new to derive, nothing changed — the model is asked nothing, and the rows stay as they are.
  const kept = await topicRows(h, o.spaceId);
  const asked = h.model.hits.length;
  await enqueueWikiArticlesJob(h.prisma as unknown as PrismaService, { ownerId: o.id, spaceId: o.spaceId });
  await until('the second job', w, async () => settled(await jobs(h, o)), 30);
  const second = (await jobs(h, o))[1];
  assert.equal(second.state, 'succeeded', `${second.state}: ${second.error}`);
  assert.deepEqual((second.report as unknown as ArticlesReport).derived, []);
  assert.equal(h.model.hits.length, asked, 'the model was not asked again');
  assert.equal(await topicRows(h, o.spaceId), kept);
});
