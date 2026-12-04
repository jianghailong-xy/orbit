import { parseArgs } from 'node:util';
import { ORBIT_RELEASE_REPOSITORY_DEFAULT, toUuid } from '@orbit/shared';
import { Prisma } from '@prisma/client';
import { databaseUrl, prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { enqueueWikiArticlesJob } from './wiki-articles-jobs';
import { redactSecrets } from '../common/secret-redaction';
import { WikiService } from './wiki.service';

// The 22 topic identities shipped by the old article seeding before space isolation.
const DEFAULT_TOPICS = new Map([
  ['sessions', { title: 'Sessions', description: 'Sessions: lifecycle, messages, turns, steer and interrupt, delivery, attachments, session merge and commit.' }],
  ['tasks', { title: 'Tasks & dispatch', description: 'Tasks and task lists: completion criteria, acceptance, dependencies, dispatch, retries, evidence.' }],
  ['projects', { title: 'Projects & landing', description: 'Projects and coordinators: the integration line, landing and promotion to main, blockers, open items, the outcome reconciler.' }],
  ['watches-wakeups', { title: 'Watches & wakeups', description: 'Watches, scheduled wakeups, awaits and the notifications they send to sessions.' }],
  ['wiki', { title: 'Wiki', description: 'The Orbit wiki itself: its contract, entries, review, maintenance and articles.' }],
  ['runner', { title: 'Runner', description: 'The Go runner daemon: claim and lease, background jobs, self-update, process management, and the runner door.' }],
  ['engines-providers', { title: 'Engines & model providers', description: 'Coding engines and model providers: Claude Code, Codex, Kimi, OpenCode, vLLM, models, effort, quotas and rate limits.' }],
  ['agent-tooling', { title: 'Agent tools & environment', description: 'How agents work here: Bash tool quirks, MCP tools and the orbit CLI, subagents, context and the agents\' memory.' }],
  ['web-client', { title: 'Web client', description: 'The web client: React, antd, vitest, layout.' }],
  ['apple-clients', { title: 'iOS & macOS clients', description: 'The iOS and macOS clients and OrbitKit: SwiftUI, Xcode, TestFlight builds.' }],
  ['realtime-push', { title: 'Realtime streams & push', description: 'Realtime streams, server-sent events and push notifications.' }],
  ['ui-design', { title: 'UI design', description: 'UI and UX design: mockups, screenshots, layout rules, the copy in the UI.' }],
  ['database', { title: 'Database & Prisma', description: 'PostgreSQL and Prisma: schema, migrations, queries, performance, locks, backups, the write inventory.' }],
  ['auth-workspaces', { title: 'Accounts & workspaces', description: 'Auth, users, accounts, workspaces, share links and permissions.' }],
  ['shared-contracts', { title: 'Shared package & contracts', description: 'The shared package and the contracts: codecs, ids, protocol definitions.' }],
  ['security', { title: 'Security & secrets', description: 'Secrets, keys, redaction and the handling of credentials.' }],
  ['git-worktrees', { title: 'Git & worktrees', description: 'Git and worktrees: branches, merges, rebases, cherry-picks, stash, worktree overlays and node_modules.' }],
  ['testing', { title: 'Testing', description: 'Tests: pg specs, node:test, vitest, go test, fixtures, flakes and acceptance scripts.' }],
  ['ci-release', { title: 'CI & releases', description: 'CI and releases: GitHub Actions, tags, versions, signing, notarization, TestFlight.' }],
  ['deploy-ops', { title: 'Deployment & operations', description: 'Deployment and the host: docker compose, upgrade, gateway, disk, memory, systemd, logs.' }],
  ['observability', { title: 'Observability', description: 'Metrics, logs, dashboards and diagnosing production incidents.' }],
  ['workflow-owner', { title: 'Working with the owner', description: 'How the owner wants work done: communication, language, confirmations, scope, reporting.' }],
]);

const USAGE = `usage: wiki-restructure.cli.js report --space <id> [--allow-default-space]
       wiki-restructure.cli.js apply --space <id> --reason <why> [--allow-default-space]
`;
const RESTRUCTURE_ACTIVITY = 'wiki.space.restructured';

async function restructure(
  tx: Prisma.TransactionClient,
  wiki: WikiService,
  spaceId: string,
  allowDefaultSpace: boolean,
  reason?: string,
) {
  const space = await tx.wikiSpace.findFirst({ where: { id: spaceId, deletedAt: null } });
  if (!space) throw new Error('No such live wiki space.');
  const orbit = space.slug === 'orbit' || space.repoUrlNorm?.toLowerCase() === `github.com/${ORBIT_RELEASE_REPOSITORY_DEFAULT}`;
  const topics = await tx.wikiTopic.findMany({
    where: { spaceId },
    orderBy: { slug: 'asc' },
    include: { summaries: { orderBy: { part: 'asc' }, select: { id: true, title: true, part: true, generatedAt: true } } },
  });
  const seeded = topics.filter((topic) => {
    const original = DEFAULT_TOPICS.get(topic.slug);
    return original?.title === topic.title && original.description === topic.description;
  });
  const seededIds = new Set(seeded.map((topic) => topic.id));
  const keptTopics = topics.filter((topic) => !seededIds.has(topic.id));
  const known = new Set(topics.map((topic) => topic.slug));
  const entries = await tx.wikiEntry.findMany({
    where: { spaceId, status: 'active' },
    orderBy: { id: 'asc' },
    select: { id: true, title: true, kind: true, currentRevision: true, trust: true, topics: true },
  });

  const removed = new Map<string, number>();
  const remaining = new Set<string>();
  const entriesWithNone: string[] = [];
  const affectedEntries = [];
  const entryUpdates = [];
  const assigned = new Set<string>();
  const existingSlugs = new Set(entries.flatMap((entry) => entry.topics));
  for (const entry of entries) {
    const removedSlugs = [...new Set(entry.topics.filter((slug) => DEFAULT_TOPICS.has(slug) || !known.has(slug)))];
    const remainingSlugs = entry.topics.filter((slug) => !removedSlugs.includes(slug));
    for (const slug of removedSlugs) removed.set(slug, (removed.get(slug) ?? 0) + 1);
    if (removedSlugs.length) affectedEntries.push({ id: entry.id, removedSlugs, remainingSlugs });
    for (const slug of remainingSlugs) remaining.add(slug);
    let next = remainingSlugs;
    if (next.length === 0) {
      entriesWithNone.push(entry.id);
      // Group entries with the same opening title words, using their kind for titles without ASCII words.
      const words = entry.title.toLowerCase().match(/[a-z0-9]+/g)?.slice(0, 2).join('-') ?? entry.kind;
      const base = `entry-${words.slice(0, 48).replace(/-+$/, '')}`;
      let slug = base;
      for (let suffix = 2; existingSlugs.has(slug); suffix += 1) slug = `${base}-${suffix}`;
      assigned.add(slug);
      next = [slug];
    }
    if (removedSlugs.length || entry.topics.length === 0) entryUpdates.push({ ...entry, topics: next });
  }
  const alreadyApplied = !orbit && seeded.length === 0 && keptTopics.every((topic) => topic.derived)
    && (await tx.activity.findFirst({
      where: { type: RESTRUCTURE_ACTIVITY, payload: { path: ['spaceId'], equals: spaceId } }, select: { id: true },
    })) !== null;
  // A topic-less space can still carry the old taxonomy on its entries.
  const inheritedSlugs = [...removed.keys()].some((slug) => DEFAULT_TOPICS.has(slug));
  const applyRefusal = orbit || alreadyApplied || (!keptTopics.length && (seeded.length || inheritedSlugs))
    ? null
    : 'Apply requires inherited Orbit topics or entry slugs and preserves topics that differ from the shipped defaults.';
  const report = {
    spaceId,
    alreadyApplied,
    applyRefusal,
    seededTopics: seeded,
    keptTopics: orbit ? topics : keptTopics,
    affectedEntries,
    countsBySlug: Object.fromEntries([...removed.entries()].sort(([a], [b]) => a.localeCompare(b))),
    derivation: {
      remainingSlugs: [...remaining].sort(),
      entriesWithNone,
      assignment: 'Entries left without a slug get one from their first two title words, or their entry kind as a fallback. The articles job derives topics from the resulting slugs.',
      inputSlugs: [...new Set([...remaining, ...assigned])].sort(),
    },
  };
  if (orbit) {
    return { ...report, applied: false, refusal: allowDefaultSpace ? null : 'The Orbit space requires --allow-default-space and retains its topics.' };
  }
  if (reason === undefined) return report;
  if (alreadyApplied) return { ...report, applied: false };
  if (applyRefusal) return { ...report, applied: false, refusal: applyRefusal };

  await wiki.refileEntriesForRestructure(tx, space, entryUpdates, reason);
  // The foreign key cascades to all article parts of these exact topics.
  await tx.wikiTopic.deleteMany({ where: { spaceId, id: { in: [...seededIds] } } });
  // If a queued job covers this apply, it must claim or replay its plan after commit.
  await tx.$queryRaw`
    SELECT "id" FROM "wiki_job"
    WHERE "space_id" = ${spaceId}::uuid AND "kind" = 'articles' AND "state" IN ('queued', 'waiting')
    FOR UPDATE`;
  const queuedArticles = await enqueueWikiArticlesJob(tx, { ownerId: space.ownerId, spaceId });
  const job = await tx.wikiJob.findFirstOrThrow({
    where: { spaceId, kind: 'articles', state: { in: ['queued', 'waiting'] } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });
  await tx.activity.create({
    data: {
      type: RESTRUCTURE_ACTIVITY,
      payload: { userId: space.ownerId, spaceId, jobId: job.id,
        reason: redactSecrets(reason, { literals: await wiki.envLiterals(tx, space.ownerId) }).text },
    },
  });
  return { ...report, applied: true, queuedArticles, jobId: job.id };
}

async function main(): Promise<void> {
  let spaceId: string;
  let reason: string | undefined;
  let allowDefaultSpace: boolean;
  let apply: boolean;
  try {
    const { positionals: [command, ...extra], values } = parseArgs({
      allowPositionals: true,
      options: {
        space: { type: 'string', multiple: true },
        reason: { type: 'string' },
        'allow-default-space': { type: 'boolean' },
      },
    });
    apply = command === 'apply';
    const spaces = values.space ?? [];
    reason = values.reason?.trim();
    if (extra.length || spaces.length !== 1 || (!apply && command !== 'report')
      || (apply ? !reason : values.reason !== undefined)) throw new Error('Invalid arguments.');
    spaceId = toUuid(spaces[0]!);
    allowDefaultSpace = values['allow-default-space'] === true;
  } catch {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }

  const prisma = prismaClientFor(databaseUrl()) as PrismaService;
  try {
    const wiki = new WikiService(prisma);
    const result = await prisma.$transaction(async (tx) => {
      if (!apply) await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return restructure(tx, wiki, spaceId, allowDefaultSpace, reason);
    }, apply
      ? { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 300_000 }
      : { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if ('refusal' in result && result.refusal) process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) main().catch((error: unknown) => {
  process.stderr.write(`wiki-restructure: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
