/** The operator CLI and the queued articles runner against an isolated PostgreSQL. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { test } from 'node:test';
import { Client } from 'pg';
import { ORBIT_RELEASE_REPOSITORY_DEFAULT } from '@orbit/shared';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { orbitSpaceTopicRows } from '../test-support/wiki-orbit-space-topics';
import { wikiArticlesJobRunner } from '../wiki-worker/wiki-articles-job';
import type { WikiJobContext } from '../wiki-worker/wiki-job-executor';
import { claimWikiJobs, succeedWikiJob } from '../wiki-worker/wiki-jobs';
import { WikiRepoOps } from '../wiki-worker/wiki-repo-ops';
import { WikiArticles } from './wiki-articles';
import './wiki-restructure.cli';
import { WikiService } from './wiki.service';

const url = process.env.COORDINATOR_PG_URL;

function cli(command: string, spaceId: string, expectedCode: number, ...args: string[]) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [
    path.join(__dirname, 'wiki-restructure.cli.js'), command, '--space', spaceId, ...args,
  ], { env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8', timeout: 30_000 });
  assert.ifError(error);
  assert.equal(status, expectedCode, stderr || stdout);
  return stdout ? JSON.parse(stdout) : null;
}

test('restructure previews, applies and regenerates within one seeded space', { skip: !url, timeout: 120_000 }, async () => {
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url });
  await sql.connect();
  try {
    await verifyCoordinatorPgIdentity(sql);
  } finally {
    await sql.end();
  }
  const prisma = prismaClientFor(url!) as PrismaService;
  const wiki = new WikiService(prisma);
  const ownerId = randomUUID();
  const principal = { origin: 'owner', ownerId, userId: ownerId, sessionId: null } as const;
  await prisma.user.create({ data: { id: ownerId, email: `restructure-${ownerId}@example.test`, name: 'Restructure spec', passwordHash: 'x' } });
  try {
    async function fixture(slug: string, topics: 'seeded' | 'mixed' | 'none', large = false) {
      const space = await prisma.wikiSpace.create({ data: {
        ownerId, slug, title: slug,
        repoUrlNorm: slug === 'orbit' ? `github.com/${ORBIT_RELEASE_REPOSITORY_DEFAULT}` : null,
      } });
      const [first, second] = orbitSpaceTopicRows(ownerId, space.id);
      if (topics !== 'none') {
        await prisma.wikiTopic.createMany({ data: topics === 'seeded'
          ? orbitSpaceTopicRows(ownerId, space.id)
          : [first!, { ...second!, title: 'Edited by the owner' }] });
        const topic = await prisma.wikiTopic.findFirstOrThrow({ where: { spaceId: space.id, slug: 'sessions' } });
        await prisma.wikiTopicSummary.create({ data: {
          ownerId, topicId: topic.id, part: 0, kind: 'article', title: 'Seeded article',
          body: [], citations: [], entrySetSha256: 'a'.repeat(64),
        } });
      }
      const extra = large ? [
        ...Array.from({ length: 11 }, (_, i) => ({ title: `Cache input ${i + 1}`, topics: ['sessions'] })),
        ...Array.from({ length: 12 }, (_, i) => ({ title: `Release check ${i + 1}`, topics: ['tasks'] })),
        ...Array.from({ length: 3 }, (_, i) => ({ title: `Deployment validation ${i + 1}`, topics: ['deployment-checks'] })),
        { title: 'Miscellaneous note', topics: [] },
      ].map((entry) => ({ op: 'add', entry: {
        ...entry, kind: 'pitfall', summary: `Record the conditions for ${entry.title.toLowerCase()}.`,
        fields: { trigger: { paths: ['build/check.ts'], commands: [] }, symptom: 'A check is missed.',
          cause: 'Inputs were not recorded.', fix: 'Run the documented check.' },
        anchors: [{ type: 'path', path: 'build/check.ts' }],
      } })) : [];
      const result = await wiki.submitChangeset(principal, space.id, {
        rationale: 'Fixture entries',
        ops: [
          { op: 'add', entry: {
            kind: 'pitfall', title: 'Cache keys include the compiler version',
            summary: 'A cache hit with different inputs can reuse the wrong artifact.',
            fields: { trigger: { paths: ['build/cache.ts'], commands: [] }, symptom: 'Wrong artifact.',
              cause: 'Different inputs share a key.', fix: 'Include the build inputs in the cache key.' },
            anchors: [{ type: 'path', path: 'build/cache.ts' }], topics: large ? ['sessions'] : ['sessions', 'obsolete'],
          } },
          { op: 'add', entry: {
            kind: 'decision', title: 'Cache keys include the build flags', summary: 'Build flags change the artifact.',
            fields: { context: 'Builds share a cache.', decision: 'Add build flags to the key.',
              alternatives: [{ option: 'Ignore build flags', whyRejected: 'Artifacts could then be reused incorrectly.' }],
              consequences: 'A change in flags invalidates the cache.', decidedAt: '2026-11-01' },
            topics: [],
          } },
          ...extra,
        ],
      });
      const ops = result.ops as Array<{ status: string; entryId: string }>;
      assert.equal(ops.length, extra.length + 2);
      assert.ok(ops.every((op) => op.status === 'applied'), JSON.stringify(ops));
      return { id: space.id, entries: ops.map((op) => op.entryId) };
    }
    const seeded = await fixture('seeded', 'seeded', true);
    const orbit = await fixture('orbit', 'seeded');
    const own = await fixture('own-topics', 'mixed');
    async function snapshot(spaceId: string) {
      return {
        space: await prisma.wikiSpace.findUnique({ where: { id: spaceId } }),
        topics: await prisma.wikiTopic.findMany({ where: { spaceId }, orderBy: { id: 'asc' }, include: { summaries: true } }),
        entries: await prisma.wikiEntry.findMany({ where: { spaceId }, orderBy: { id: 'asc' }, include: { revisions: true } }),
        changesets: await prisma.wikiChangeset.findMany({ where: { spaceId }, orderBy: { id: 'asc' }, include: { ops: { orderBy: { seq: 'asc' } } } }),
        jobs: await prisma.wikiJob.findMany({ where: { spaceId }, orderBy: { id: 'asc' } }),
        activity: await prisma.activity.findMany({ where: { payload: { path: ['spaceId'], equals: spaceId } }, orderBy: { id: 'asc' } }),
      };
    }
    const before = await snapshot(seeded.id);
    const orbitBefore = await snapshot(orbit.id);
    const ownBefore = await snapshot(own.id);
    const dry = cli('report', seeded.id, 0);
    assert.equal(dry.seededTopics.length, 22);
    assert.equal(dry.seededTopics.flatMap((topic: { summaries: unknown[] }) => topic.summaries).length, 1);
    assert.deepEqual(dry.countsBySlug, { sessions: 12, tasks: 12 });
    assert.deepEqual(dry.unmatchedCountsBySlug, { 'deployment-checks': 3 });
    assert.equal(dry.affectedEntries.length, 24);
    assert.deepEqual(dry.derivation.remainingSlugs, ['deployment-checks']);
    assert.equal(dry.derivation.entriesWithNone.length, 26);
    const afterReport = await snapshot(seeded.id);
    assert.deepEqual(afterReport, before);
    const audit = (image: typeof before) => ({
      updated_at: image.space?.updatedAt,
      rowCounts: {
        wiki_space: Number(image.space !== null),
        wiki_topic: image.topics.length,
        wiki_topic_summary: image.topics.flatMap((topic) => topic.summaries).length,
        wiki_entry: image.entries.length,
        wiki_entry_revision: image.entries.flatMap((entry) => entry.revisions).length,
        wiki_changeset: image.changesets.length,
        wiki_changeset_op: image.changesets.flatMap((changeset) => changeset.ops).length,
        wiki_job: image.jobs.length,
        activity: image.activity.length,
      },
    });
    const reportFile = process.env.WIKI_RESTRUCTURE_REPORT_FILE;
    if (reportFile) {
      await writeFile(reportFile, JSON.stringify({ report: dry, before: audit(before), after: audit(afterReport), identicalRows: true }, null, 2) + '\n');
    }

    const reason = ['--reason', 'Replace inherited wiki structure'];
    assert.ok(cli('apply', orbit.id, 1, ...reason).refusal);
    assert.equal(cli('apply', orbit.id, 0, ...reason, '--allow-default-space').applied, false);
    assert.ok(cli('apply', own.id, 1, ...reason).keptTopics.some((topic: { title: string }) => topic.title === 'Edited by the owner'));
    assert.deepEqual(await snapshot(orbit.id), orbitBefore);
    assert.equal(orbitBefore.topics.length, 22);
    assert.deepEqual(await snapshot(own.id), ownBefore);

    const apply = cli('apply', seeded.id, 0, ...reason);
    assert.equal(apply.queuedArticles, true);
    const applied = await snapshot(seeded.id);
    assert.deepEqual(applied.topics, []);
    assert.equal(await prisma.wikiTopicSummary.count({ where: { id: before.topics.flatMap((topic) => topic.summaries)[0]!.id } }), 0);
    assert.equal(applied.entries.filter((entry) => entry.topics.length === 0).length, 26);
    assert.deepEqual(applied.entries.flatMap((entry) => entry.topics), Array(3).fill('deployment-checks'));
    assert.deepEqual(applied.entries.map((entry) => [entry.title, entry.summary, entry.fields, entry.trust]),
      before.entries.map((entry) => [entry.title, entry.summary, entry.fields, entry.trust]));
    const amend = applied.changesets.find((row) => row.rationale === reason[1]);
    assert.deepEqual(amend?.ops.map((op) => [op.op, op.resultRevision]), Array.from({ length: 24 }, () => ['amend', 2]));
    assert.deepEqual(applied.jobs.map((job) => [job.id, job.kind, job.state]), [[apply.jobId, 'articles', 'queued']]);
    assert.equal(cli('apply', seeded.id, 0, ...reason).applied, false);
    assert.deepEqual(await snapshot(seeded.id), applied);

    await prisma.wikiRepoSnapshot.create({
      data: { spaceId: seeded.id, ownerId, sha: 'a'.repeat(40), digest: 'b'.repeat(64), sizeBytes: 2,
        fragmentCount: 1, fragments: { create: [{ ordinal: 0, content: '{}' }] } },
    });
    const workerId = randomUUID();
    const [job] = await claimWikiJobs(prisma, { workerId, kinds: ['articles'], owners: [ownerId], limit: 1 });
    assert.equal(job?.id, applied.jobs[0]!.id);
    const run = wikiArticlesJobRunner({ prisma, articles: new WikiArticles(prisma), repoOps: new WikiRepoOps(prisma), model: 'spec' });
    const result = await run({
      job: job!,
      signal: new AbortController().signal,
      ask: async (_step, unit, call) => {
        let answer: string;
        if (unit.startsWith('restructure-topics@')) {
          const prompt = JSON.parse(call.prompt) as { knownSlugs: string[]; entries: Array<{ id: string; title: string }> };
          assert.deepEqual(prompt.knownSlugs, ['deployment-checks']);
          assert.equal(prompt.entries.length, 26);
          answer = JSON.stringify(Object.fromEntries(prompt.entries.map((entry) => [
            entry.id, entry.title === 'Miscellaneous note' ? 'miscellaneous'
              : entry.title.startsWith('Release') ? 'release-workflow' : 'cache-inputs',
          ])));
        } else if (unit.startsWith('topics@')) {
          answer = JSON.stringify(['cache-inputs', 'deployment-checks', 'release-workflow'].map((slug) => ({
            slug, title: slug.replaceAll('-', ' '), description: `Knowledge about ${slug}.`, category: 'build', categoryTitle: 'Build',
          })));
        } else {
          answer = [
            '# Repository checks', '',
            'Build and release checks capture their relevant inputs so a run can be reproduced with the same settings[1].',
            'Record the inputs near the check to help others understand which configuration determines the resulting behavior[2].',
            'When inputs change, use the current settings and verify the result before relying on the previous run[1][2].',
            'Keep the check and its expected result together so failures can be traced to the relevant configuration change[1][2].',
          ].join('\n');
        }
        return { answer } as Awaited<ReturnType<WikiJobContext['ask']>>;
      },
      log: () => undefined,
    });
    assert.ok(result);
    assert.equal(result.written, 3, JSON.stringify(result));
    assert.ok(await succeedWikiJob(prisma, { id: job!.id, generation: job!.leaseGeneration, report: result }));
    const derived = await snapshot(seeded.id);
    const grouping = derived.topics.map((topic) => [
      topic.slug, derived.entries.filter((entry) => entry.topics.includes(topic.slug)).length,
    ]).sort();
    assert.deepEqual(grouping, [['cache-inputs', 13], ['deployment-checks', 3], ['release-workflow', 12]]);
    assert.ok(derived.topics.every((topic) => topic.derived && topic.summaries.length === 1));
    assert.ok(derived.entries.every((entry) => entry.topics.every((slug) => derived.topics.some((topic) => topic.slug === slug))));
    assert.deepEqual(derived.entries.filter((entry) => !entry.topics.length).map((entry) => entry.title), ['Miscellaneous note']);
    const articles = derived.topics.flatMap((topic) => topic.summaries);
    assert.ok(articles.every((article) => article.generatedAt > applied.activity[0]!.createdAt));
    console.log('Fixture result: 29 entries, 3 derived topics (cache-inputs 13, deployment-checks 3, release-workflow 12), 1 intentionally unassigned, and 3 articles generated after apply.');
    assert.equal(cli('apply', seeded.id, 0, ...reason).applied, false);
    assert.deepEqual(await snapshot(seeded.id), derived);
    assert.deepEqual(await snapshot(orbit.id), orbitBefore);
    assert.deepEqual(await snapshot(own.id), ownBefore);

    const legacy = await fixture('legacy-slugs-only', 'none');
    const legacyReport = cli('report', legacy.id, 0);
    assert.deepEqual(legacyReport.seededTopics, []);
    assert.deepEqual(legacyReport.countsBySlug, { sessions: 1 });
    assert.deepEqual(legacyReport.derivation.remainingSlugs, ['obsolete']);
    assert.equal(cli('apply', legacy.id, 0, ...reason).queuedArticles, true);
    assert.equal(cli('apply', legacy.id, 0, ...reason).applied, false);
  } finally {
    await prisma.activity.deleteMany({ where: { payload: { path: ['userId'], equals: ownerId } } });
    await prisma.wikiSpace.deleteMany({ where: { ownerId } });
    await prisma.user.delete({ where: { id: ownerId } });
    await prisma.$disconnect();
  }
});
