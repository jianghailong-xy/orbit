import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  WIKI_ARTICLE_RULES,
  WIKI_ARTICLES_JOB,
  type WikiArticleInput,
  type WikiArticlePlan,
  type WikiArticleWriteRequest,
  type WikiArticleWriteResult,
  type WikiDerivedTopic,
  type WikiTopicDerivation,
} from '@orbit/shared';

import type { PrismaService } from '../prisma/prisma.service';
import { renderRawQuery } from '../test-support/prisma-transaction-double';
import type { WikiArticles } from '../wiki/wiki-articles';
import { WikiRefusalError, type WikiPrincipal } from '../wiki/wiki.service';
import { runWikiArticlesJob, type WikiArticlesJobDeps, type WikiArticlesReport } from './wiki-articles-job';
import { WIKI_TOPIC_DERIVE_SYSTEM_PROMPT, type WikiArticleWriterEntry } from './wiki-articles-writer';
import { WikiJobContentError, WikiJobInfraError, type WikiJobContext } from './wiki-job-executor';
import type { WikiModelRequestCall, WikiModelRequestRead } from './wiki-model-queue';
import { WikiModelWaitCancelled } from './wiki-model-queue.service';
import { WikiRepoOpRefused, type WikiRepoOps } from './wiki-repo-ops';

/**
 * The server's `articles` job (wiki-articles-job.ts, contract `jobs.kindRuns.articles`) with everything around it
 * stood in for: the plan, a topic's input and the write of `WikiArticles`, the space's snapshot, and the queue —
 * `ask`, answered as the fixture's model answers. What `src/runner-go/wiki_articles_test.go` held the runner's
 * command to before P11 deleted both, held here to the job:
 *
 *   - it asks exactly what the runner asked: every call of the frozen `wiki-article-writer.fixture.json`, word for
 *     word, by the unit it is filed under — and groups the big topic as the runner did;
 *   - a topic whose entries did not change is neither read nor written, and the model is not asked about it;
 *   - a draft that keeps too little is asked for once more;
 *   - a write refused WIKI_ARTICLE_STALE, or a call that ended in a way that is the work's, leaves that topic
 *     unwritten — the job tries the others and then fails as content, its report on the row;
 *   - a failure that is the platform's ends the attempt with nothing written;
 *   - the ref is the space's snapshot's, and with none to be had the articles are written without one;
 *   - a replay folds in what the attempt before it finished (contract `jobs.carry`): the topic written before a stop
 *     is in its report, written, once, and every call of both attempts is counted once;
 *   - derivation (contract `articles.derivation`): a space that is not derived, or has no slug without a topic, asks
 *     the model nothing for it; one that has asks once a batch, hands what the model named to `deriveTopics`, and
 *     reports the topics written; a derivation call that ends in a way that is the work's leaves the slugs for the
 *     next job and the articles are still written.
 *
 * The end-to-end run — the executor, the queue, a fake System model and the real write path — is
 * `wiki-articles-job.pg.spec.ts`.
 */

const ROOT = path.resolve(__dirname, '../../../..');
const FIXTURE = JSON.parse(readFileSync(path.join(ROOT, 'src/shared/src/wiki-article-writer.fixture.json'), 'utf8')) as {
  model: { names: string[]; article: string; short: string; shortFor: string };
  topics: Array<{ slug: string; title: string; entrySetSha256: string; entries: Array<WikiArticleWriterEntry & { revision: number }> }>;
  system: string;
  calls: Record<string, Record<string, string>>;
  groups: Record<string, string[][]>;
};

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const MODEL = 'qwen3-coder-system';

interface Asked {
  step: string;
  unit: string;
  call: WikiModelRequestCall;
}

/** The fixture's model: names in order, an article, and the short draft for the topic it names. */
function fixtureModel(): (prompt: string) => string {
  let named = 0;
  return (prompt) => {
    if (prompt.includes('Give this group a short English subheading')) return `OK, the subheading for this group is:\n"${FIXTURE.model.names[named++]}"`;
    if (prompt.includes('A previous draft kept only')) return FIXTURE.model.article;
    if (prompt.startsWith(`Write a wiki article titled "${FIXTURE.model.shortFor}",`)) return FIXTURE.model.short;
    return FIXTURE.model.article;
  };
}

function row(answer: string): WikiModelRequestRead {
  return {
    id: 'r', jobId: 'job', step: WIKI_ARTICLES_JOB.step, unit: 'u', attempt: 1, attempts: 1, state: 'succeeded', answer, partial: null,
    inputTokens: 100, outputTokens: 40, httpStatus: 200, error: null, errorKind: null, requestSha256: 'x',
    enqueuedAt: new Date(), notBefore: null, startedAt: new Date(), endedAt: new Date(),
  };
}

/**
 * The job's rows as the report reads and writes them, by job: the units of the calls that answered — one request row a
 * unit, which a replay meets again — and the job's carry (contract `jobs.carry`).
 */
const answered = new Map<string, Set<string>>();
const carried = new Map<string, unknown>();

/** A job's context: its row (a fresh job unless `jobId` names one already run) and the queue, as `answer` answers. */
function context(answer: (prompt: string, unit: string) => string | Error, jobId: string = randomUUID()): { ctx: WikiJobContext; asked: Asked[] } {
  const asked: Asked[] = [];
  const ctx: WikiJobContext = {
    job: { id: jobId, ownerId: 'owner-1', spaceId: 'space-1', kind: 'articles', input: {}, priority: 0, attempts: 0, leaseGeneration: 'gen-1' },
    signal: new AbortController().signal,
    log: () => undefined,
    ask: async (step, unit, call) => {
      asked.push({ step, unit, call });
      const said = answer(call.prompt, unit);
      if (said instanceof Error) throw said;
      answered.set(jobId, (answered.get(jobId) ?? new Set()).add(`${step}/${unit}`));
      return row(said);
    },
  };
  return { ctx, asked };
}

interface Door {
  articles: WikiArticles;
  /** What each `deriveTopics` was handed. */
  derived: WikiDerivedTopic[][];
  inputs: string[];
  writes: Map<string, WikiArticleWriteRequest>;
  principals: WikiPrincipal[];
}

/** WikiArticles, as it answers the job: the fixture's topics, every one changed unless `unchanged` names it. */
function door(options: { unchanged?: string[]; refuse?: (slug: string) => Error | null; derivation?: WikiTopicDerivation | null } = {}): Door {
  const inputs: string[] = [];
  const derived: WikiDerivedTopic[][] = [];
  const writes = new Map<string, WikiArticleWriteRequest>();
  const principals: WikiPrincipal[] = [];
  const articles = {
    derivation: async (principal: WikiPrincipal): Promise<WikiTopicDerivation | null> => {
      principals.push(principal);
      return options.derivation ?? null;
    },
    deriveTopics: async (principal: WikiPrincipal, _spaceId: string, named: WikiDerivedTopic[]): Promise<string[]> => {
      principals.push(principal);
      derived.push(named);
      const open = new Set(options.derivation?.slugs.map((one) => one.slug) ?? []);
      return named.filter((topic) => open.has(topic.slug) && topic.title !== '').map((topic) => topic.slug);
    },
    plan: async (principal: WikiPrincipal, spaceId: string): Promise<WikiArticlePlan> => {
      principals.push(principal);
      return {
        spaceId, entries: 0, unassigned: 0,
        topics: FIXTURE.topics.map((topic) => ({
          slug: topic.slug, title: topic.title, category: 'platform', entryCount: topic.entries.length,
          entrySetSha256: topic.entrySetSha256, articleSha256: null, generatedAt: null,
          changed: !(options.unchanged ?? []).includes(topic.slug),
        })),
      };
    },
    input: async (principal: WikiPrincipal, spaceId: string, slug: string): Promise<WikiArticleInput> => {
      principals.push(principal);
      inputs.push(slug);
      const topic = FIXTURE.topics.find((one) => one.slug === slug)!;
      return {
        spaceId,
        topic: { slug, title: topic.title, category: 'platform', description: null },
        entrySetSha256: topic.entrySetSha256,
        articleSha256: null,
        entries: topic.entries.map((entry) => ({ ...entry, trust: 'auto', recordedAt: '2026-10-08T00:00:00.000Z' })),
      };
    },
    write: async (principal: WikiPrincipal, spaceId: string, slug: string, body: unknown): Promise<WikiArticleWriteResult> => {
      principals.push(principal);
      const refused = options.refuse?.(slug) ?? null;
      if (refused) throw refused;
      const request = body as WikiArticleWriteRequest;
      writes.set(slug, request);
      const stats = { sentences: 10, sentencesDeleted: 0, markers: 12, markersStripped: 0, sentencesTrimmed: 0, chars: 600, footnotes: 3 };
      return {
        spaceId, slug, written: true, unchanged: false, reason: null,
        parts: request.articles.map((part) => ({ part: part.part, kind: part.kind, title: part.title, kept: true, stats })),
        stats,
      };
    },
  } as unknown as WikiArticles;
  return { articles, inputs, writes, principals, derived };
}

function deps(articles: WikiArticles, snapshot: { sha: string } | null = { sha: SHA }, extra: Partial<WikiArticlesJobDeps> = {}): WikiArticlesJobDeps {
  return {
    prisma: {
      wikiRepoSnapshot: { findFirst: async () => snapshot },
      wikiRepoOp: { findFirst: async () => null },
      // The job's own row and requests, as the carry's read and write and the report's count of the calls ask them.
      $queryRaw: async (...args: unknown[]) => {
        const { text, values } = renderRawQuery(args);
        if (text.includes('"wiki_model_request"')) {
          const calls = answered.get(String(values[2]))?.size ?? 0;
          return [{ calls, inputTokens: 100 * calls, outputTokens: 40 * calls }];
        }
        const jobId = String(values[0]);
        return carried.has(jobId) ? [{ carry: carried.get(jobId), startedAt: null }] : [];
      },
      $executeRaw: async (...args: unknown[]) => {
        const { values } = renderRawQuery(args);
        carried.set(String(values[1]), JSON.parse(String(values[0])));
        return 1;
      },
    } as unknown as PrismaService,
    articles,
    repoOps: {} as WikiRepoOps,
    model: MODEL,
    ...extra,
  };
}

/** A call's unit without its topic's address: what the fixture files it under. */
function unitOf(unit: string): { slug: string; unit: string } {
  const [address, ...rest] = unit.split('/');
  return { slug: address.split('@')[0], unit: rest.join('/') };
}

test('the job asks what the runner asks: every call of wiki-article-writer.fixture.json, word for word, by its unit', async () => {
  const d = door();
  const { ctx, asked } = context(fixtureModel());
  const report = await runWikiArticlesJob(ctx, deps(d.articles));

  const calls: Record<string, Record<string, string>> = {};
  for (const one of asked) {
    assert.equal(one.step, WIKI_ARTICLES_JOB.step);
    assert.equal(one.call.system, FIXTURE.system, 'the writer\'s system prompt, the runner\'s');
    const { slug, unit } = unitOf(one.unit);
    assert.match(one.unit, new RegExp(`^${slug}@${FIXTURE.topics.find((t) => t.slug === slug)!.entrySetSha256.slice(0, 12)}/`, 'u'),
      'a call is addressed by its topic and the fingerprint it was written from');
    assert.equal(one.call.maxTokens, unit.startsWith('name-') ? WIKI_ARTICLES_JOB.nameMaxTokens : WIKI_ARTICLES_JOB.articleMaxTokens);
    calls[slug] ??= {};
    assert.equal(calls[slug][unit], undefined, `${slug} ${unit} asked twice`);
    calls[slug][unit] = one.call.prompt;
  }
  assert.deepEqual(Object.keys(calls).sort(), Object.keys(FIXTURE.calls).sort());
  for (const [slug, want] of Object.entries(FIXTURE.calls)) {
    assert.deepEqual(Object.keys(calls[slug]).sort(), Object.keys(want).sort(), `the units of ${slug}`);
    for (const [unit, prompt] of Object.entries(want)) assert.equal(calls[slug][unit], prompt, `${slug} ${unit}, word for word`);
  }

  // The writes: what `WikiArticles.write` is handed, as the runner handed the server's write route before P11.
  const groups: Record<string, string[][]> = {};
  for (const topic of FIXTURE.topics) {
    const written = d.writes.get(topic.slug)!;
    assert.equal(written.entrySetSha256, topic.entrySetSha256);
    assert.equal(written.ref, SHA, 'written at the snapshot\'s commit');
    assert.equal(written.model, MODEL, 'written with the System model');
    assert.equal(written.articles[0].part, 0);
    for (const [i, part] of written.articles.entries()) {
      if (part.kind !== 'subtopic') continue;
      assert.equal(part.part, i);
      (groups[topic.slug] ??= []).push(part.entries!);
      assert.deepEqual(part.notes, part.entries!.slice(0, WIKI_ARTICLE_RULES.entriesPerArticle), 'a subtopic cites its own best entries');
    }
  }
  assert.deepEqual(groups, FIXTURE.groups);
  const wiki = d.writes.get('wiki')!;
  assert.equal(wiki.articles[0].kind, 'overview');
  assert.deepEqual(wiki.articles[0].notes, FIXTURE.groups.wiki.flatMap((group) => group.slice(0, 2)), 'the overview: the best two of each group');
  assert.equal(wiki.articles[0].title, 'How articles are written', 'a title is the draft\'s own');
  const database = d.writes.get('database')!;
  assert.deepEqual(database.articles.map((part) => part.kind), ['article']);
  assert.deepEqual(database.articles[0].notes, FIXTURE.topics[0].entries.map((entry) => entry.id), 'a small topic cites from all of its entries');
  assert.equal(database.articles[0].markdown, FIXTURE.model.article, 'the longer second draft');

  // Every read and write went as the server's own job: maintenance, no session and no user.
  for (const principal of d.principals) {
    assert.deepEqual(principal, { origin: 'maintenance', ownerId: 'owner-1', userId: null, sessionId: null, authorKind: 'system' });
  }
  assert.equal(report.written, 2);
  assert.equal(report.failed, 0);
  assert.equal(report.calls, asked.length);
  assert.deepEqual(report.usage, { inputTokens: 100 * asked.length, outputTokens: 40 * asked.length });
  assert.equal(report.ref, SHA);
  assert.equal(report.refWhy, null);
});

test('a topic whose entries did not change is neither read nor written, and the model is not asked about it', async () => {
  const d = door({ unchanged: ['database', 'wiki'] });
  const { ctx, asked } = context(fixtureModel());
  const report = await runWikiArticlesJob(ctx, deps(d.articles));
  assert.deepEqual(d.inputs, []);
  assert.equal(d.writes.size, 0);
  assert.equal(asked.length, 0);
  assert.equal(report.topics.length, 0);
  // One of two: only the other is read.
  const one = door({ unchanged: ['wiki'] });
  await runWikiArticlesJob(context(fixtureModel()).ctx, deps(one.articles));
  assert.deepEqual(one.inputs, ['database']);
});

test('a write refused WIKI_ARTICLE_STALE leaves its topic unwritten: the others are written, and the job fails as content with its report', async () => {
  const stale = new WikiRefusalError({ code: 'WIKI_ARTICLE_STALE', message: 'the entries of topic database changed while its articles were written' });
  const d = door({ refuse: (slug) => (slug === 'database' ? stale : null) });
  const { ctx } = context(fixtureModel());
  await assert.rejects(runWikiArticlesJob(ctx, deps(d.articles)), (error: unknown) => {
    assert.ok(error instanceof WikiJobContentError, String(error));
    assert.match(error.message, /1 topic was left unwritten: the next run tries again/u);
    const report = error.report as unknown as WikiArticlesReport;
    assert.equal(report.written, 1);
    assert.equal(report.failed, 1);
    const database = report.topics.find((topic) => topic.slug === 'database')!;
    assert.equal(database.outcome, 'failed');
    assert.match(database.why ?? '', /^WIKI_ARTICLE_STALE: the entries of topic database changed/u);
    return true;
  });
  assert.ok(d.writes.has('wiki'), 'the topic after it was still written');
});

test('a call that ends in a way that is the work\'s leaves its topic unwritten; a nameless group is named by its path', async () => {
  const model = fixtureModel();
  // Every part of the small topic fails; the big topic's names come back empty.
  const d = door();
  const { ctx, asked } = context((prompt, unit) => {
    if (unit.startsWith('database@')) return new WikiJobContentError('the call ended other: the budget ran out');
    if (prompt.includes('Give this group a short English subheading')) return '\n\n';
    return model(prompt);
  });
  await assert.rejects(runWikiArticlesJob(ctx, deps(d.articles)), (error: unknown) => {
    assert.ok(error instanceof WikiJobContentError);
    const report = error.report as unknown as WikiArticlesReport;
    assert.equal(report.topics.find((topic) => topic.slug === 'database')?.why, 'the call ended other: the budget ran out');
    return true;
  });
  const wiki = d.writes.get('wiki')!;
  assert.equal(wiki.articles.filter((part) => part.kind === 'subtopic').length, FIXTURE.groups.wiki.length, 'the big topic is written');
  // No name from the model: each group is asked about, and listed in the overview, by the path most of it shares.
  const titled = asked
    .map((one) => /^Write a wiki article titled "([^"]+)" \(a part of the topic "Wiki"\)/u.exec(one.call.prompt)?.[1])
    .filter((title): title is string => title !== undefined);
  assert.equal(titled.length, FIXTURE.groups.wiki.length);
  for (const title of titled) assert.match(title, /^[^/]+\/[^/]+/u, `a group named by its path, not ${title}`);
  const overview = asked.find((one) => one.call.prompt.startsWith('Write the overview of the wiki topic "Wiki"'))!;
  for (const title of titled) assert.ok(overview.call.prompt.includes(`- ${title} (`), `the overview lists ${title}`);
});

test('a failure that is the platform\'s ends the attempt, and nothing is written', async () => {
  const d = door();
  const { ctx } = context(() => new WikiJobInfraError("the request waited past its step's limit (900 s)"));
  await assert.rejects(runWikiArticlesJob(ctx, deps(d.articles)), WikiJobInfraError);
  assert.equal(d.writes.size, 0);
  // A platform failure among a topic's parallel calls wins over the work's: the attempt is retried whole.
  const model = fixtureModel();
  const mixed = door({ unchanged: ['database'] });
  const { ctx: both } = context((prompt, unit) => {
    if (unit.endsWith('/part-1')) return new WikiJobContentError('one part could not be written');
    if (unit.endsWith('/part-2')) return new WikiJobInfraError('the worker is stopping');
    return model(prompt);
  });
  await assert.rejects(runWikiArticlesJob(both, deps(mixed.articles)), WikiJobInfraError);
  assert.equal(mixed.writes.size, 0);
});

test('with no snapshot to name, the articles are written without a ref, and the report says why', async () => {
  // The space names no checkout to read: no snapshot can be asked for.
  const d = door({ unchanged: ['wiki'] });
  const refused = { enqueueWikiRepoOp: async () => { throw new WikiRepoOpRefused('INVALID_RESULT', 'the space names no workspace to read its repository in'); } };
  const { ctx } = context(fixtureModel());
  const report = await runWikiArticlesJob(ctx, deps(d.articles, null, { repoOps: refused as unknown as WikiRepoOps }));
  assert.equal(report.ref, null);
  assert.match(report.refWhy ?? '', /no snapshot could be asked for: the space names no workspace/u);
  assert.equal(d.writes.get('database')?.ref, undefined, 'the write names no ref');
  // An earlier attempt of this job asked, and the snapshot failed: it is not asked for again.
  const again = door({ unchanged: ['wiki'] });
  const asked = { state: 'failed', error: 'the checkout is not the space\'s repository', id: 'op-1' };
  const withFailed = deps(again.articles, null, {
    repoOps: { enqueueWikiRepoOp: async () => assert.fail('a snapshot asked for twice') } as unknown as WikiRepoOps,
  });
  (withFailed.prisma as unknown as { wikiRepoOp: { findFirst: () => Promise<unknown> } }).wikiRepoOp.findFirst = async () => asked;
  const second = await runWikiArticlesJob(context(fixtureModel()).ctx, withFailed);
  assert.equal(second.ref, null);
  assert.match(second.refWhy ?? '', /ended failed: the checkout is not the space's repository/u);
  assert.ok(again.writes.has('database'));
});

test('a replay folds in what the attempt before it finished: the topic written before a stop is written, once, and every call is counted once', async () => {
  const [first, second] = FIXTURE.topics.map((topic) => topic.slug);
  // The first attempt writes the first topic; the worker stops while the second one's first call waits.
  const before = door();
  const stopped = context((prompt, unit) => (unit.startsWith(`${second}@`) ? new WikiModelWaitCancelled() : fixtureModel()(prompt)));
  await assert.rejects(runWikiArticlesJob(stopped.ctx, deps(before.articles)), WikiModelWaitCancelled);
  assert.deepEqual([...before.writes.keys()], [first], 'the first topic was written before the stop');
  // The replay: its plan no longer names the first topic, and it writes the second.
  const after = door({ unchanged: [first] });
  const replay = context(fixtureModel(), stopped.ctx.job.id);
  const report = await runWikiArticlesJob(replay.ctx, deps(after.articles));
  assert.deepEqual([...after.writes.keys()], [second], 'the replay wrote the second topic alone');
  assert.deepEqual(report.topics.map((topic) => [topic.slug, topic.outcome]), [[first, 'written'], [second, 'written']], 'both, once, in the plan\'s order');
  assert.deepEqual([report.written, report.unchanged, report.failed], [2, 0, 0]);
  assert.equal(report.topics[0].parts.length, before.writes.get(first)!.articles.length, 'the first topic\'s parts, as its attempt wrote them');
  // Every call of both attempts once: the second topic's calls that answered before the stop are met again, not counted twice.
  const units = new Set([...stopped.asked, ...replay.asked].filter((one) => !one.unit.startsWith(`${second}@`) || replay.asked.includes(one)).map((one) => one.unit));
  assert.equal(report.calls, units.size);
  assert.deepEqual(report.usage, { inputTokens: 100 * units.size, outputTokens: 40 * units.size });
});

// ── Derivation (contract `articles.derivation`) ──────────────────────────────────────────────────

/** A space with no topics whose entries name three slugs: what `WikiArticles.derivation` gives the job. */
const DERIVATION: WikiTopicDerivation = {
  slugs: [
    { slug: 'release-notes', entries: 2, titles: ['Notes are cut from the tag', 'A note names its pull requests'] },
    { slug: 'build-cache', entries: 1, titles: ['The build cache is keyed by lockfile'] },
    { slug: 'flaky-tests', entries: 1, titles: ['A flaky test is quarantined first'] },
  ],
  categories: [{ key: 'shipping', title: 'Shipping' }],
};

/** What the model names for the derivation's slugs, fenced as a model writes it: one slug it leaves without a title. */
const NAMED = '```json\n' + JSON.stringify([
  { slug: 'release-notes', title: 'Release notes', description: 'How release notes are written.', category: 'shipping', categoryTitle: 'Shipping' },
  { slug: 'build-cache', title: 'Build cache', description: 'How the build cache is keyed.', category: 'build-ci', categoryTitle: 'Build & CI' },
  { slug: 'flaky-tests', title: '', description: 'How flaky tests are handled.', category: 'build-ci', categoryTitle: 'Build & CI' },
]) + '\n```';

test('a space that is not derived, or has no slug without a topic, asks the model nothing for its topics', async () => {
  for (const derivation of [null, { slugs: [], categories: [] }]) {
    const d = door({ unchanged: ['database', 'wiki'], derivation });
    const { ctx, asked } = context(fixtureModel());
    const report = await runWikiArticlesJob(ctx, deps(d.articles));
    assert.equal(asked.length, 0);
    assert.deepEqual(d.derived, [], 'nothing is handed to deriveTopics');
    assert.deepEqual(report.derived, []);
  }
});

test('derivation asks once a batch with the slugs, their titles and the categories in use, and reports the topics written', async () => {
  const d = door({ unchanged: ['database', 'wiki'], derivation: DERIVATION });
  const { ctx, asked } = context((prompt) => (prompt.includes('CATEGORIES ALREADY IN USE') ? NAMED : fixtureModel()(prompt)));
  const report = await runWikiArticlesJob(ctx, deps(d.articles));
  assert.equal(asked.length, 1);
  const [call] = asked;
  assert.equal(call.step, WIKI_ARTICLES_JOB.step);
  assert.match(call.unit, /^topics@[0-9a-f]{12}$/u);
  assert.equal(call.call.system, WIKI_TOPIC_DERIVE_SYSTEM_PROMPT);
  assert.equal(call.call.maxTokens, WIKI_ARTICLES_JOB.deriveMaxTokens);
  assert.ok(call.call.prompt.includes('- release-notes (2 entries): Notes are cut from the tag | A note names its pull requests\n'), call.call.prompt);
  assert.ok(call.call.prompt.includes('- flaky-tests (1 entry): A flaky test is quarantined first\n'));
  assert.ok(call.call.prompt.includes('CATEGORIES ALREADY IN USE:\n- shipping: Shipping\n'));
  // What the model named goes to deriveTopics as it named it, the fence read through; the checks are deriveTopics'.
  assert.deepEqual(d.derived[0].map((topic) => [topic.slug, topic.category, topic.categoryTitle]), [
    ['release-notes', 'shipping', 'Shipping'], ['build-cache', 'build-ci', 'Build & CI'], ['flaky-tests', 'build-ci', 'Build & CI'],
  ]);
  assert.deepEqual(report.derived, ['release-notes', 'build-cache'], 'the topics written; the slug left untitled is the next job\'s');
  for (const principal of d.principals) assert.equal(principal.origin, 'maintenance');
});

test('a derivation call that ends in a way that is the work\'s leaves its slugs for the next job, and the articles are still written', async () => {
  const d = door({ unchanged: ['wiki'], derivation: DERIVATION });
  const { ctx } = context((prompt, unit) => (unit.startsWith('topics@') ? new WikiJobContentError('the call ended other: the budget ran out') : fixtureModel()(prompt)));
  const report = await runWikiArticlesJob(ctx, deps(d.articles));
  assert.deepEqual(d.derived, [], 'nothing was named, so nothing is handed on');
  assert.deepEqual(report.derived, []);
  assert.ok(d.writes.has('database'), 'the plan went on');
  // The platform's failure is not the work's: it ends the attempt.
  const infra = door({ unchanged: ['wiki'], derivation: DERIVATION });
  const { ctx: down } = context((prompt, unit) => (unit.startsWith('topics@') ? new WikiJobInfraError('the worker is stopping') : fixtureModel()(prompt)));
  await assert.rejects(runWikiArticlesJob(down, deps(infra.articles)), WikiJobInfraError);
  assert.equal(infra.writes.size, 0);
});

test('the topics an attempt derived are carried to its replay, whose derivation no longer names them', async () => {
  const [, second] = FIXTURE.topics.map((topic) => topic.slug);
  const before = door({ derivation: DERIVATION });
  const stopped = context((prompt, unit) => {
    if (prompt.includes('CATEGORIES ALREADY IN USE')) return NAMED;
    return unit.startsWith(`${second}@`) ? new WikiModelWaitCancelled() : fixtureModel()(prompt);
  });
  await assert.rejects(runWikiArticlesJob(stopped.ctx, deps(before.articles)), WikiModelWaitCancelled);
  const after = door({ unchanged: [FIXTURE.topics[0].slug], derivation: { slugs: [DERIVATION.slugs[2]], categories: [] } });
  const replay = context((prompt) => (prompt.includes('CATEGORIES ALREADY IN USE') ? '[]' : fixtureModel()(prompt)), stopped.ctx.job.id);
  const report = await runWikiArticlesJob(replay.ctx, deps(after.articles));
  assert.deepEqual(report.derived, ['release-notes', 'build-cache'], 'derived by the first attempt, and reported once');
});
