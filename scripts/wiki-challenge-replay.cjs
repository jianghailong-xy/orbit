// Read-only replay against one space and its checkout of origin/main.
// Compile with tsc -p src/apiserver/tsconfig.test.json. Set WIKI_REPLAY_DATABASE_URL and the Wiki System model configuration.
// node scripts/wiki-challenge-replay.cjs <space UUID> <repository directory> [labels.json]
// Labels map a challenge UUID to an independently reviewed verdict. The JSON report goes to stdout.
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { prismaClientFor } = require('../src/apiserver/build/prisma/prisma-client');
const { normalizeRepoUrl } = require('../src/apiserver/build/wiki/wiki.service');
const { ownerEnvLiterals } = require('../src/apiserver/build/wiki/wiki-dossier');
const { openWikiChallenges, researchWikiChallenge } = require('../src/apiserver/build/wiki-worker/wiki-challenge-research');
const { askWikiSystemModel } = require('../src/apiserver/build/wiki-worker/wiki-model-client');
const { readWikiSystemModel } = require('../src/apiserver/build/wiki-worker/wiki-system-model');

async function replay() {
  const [spaceId, repository, labelFile] = process.argv.slice(2);
  if (!spaceId || !repository) throw new Error('Replay requires a space UUID and its repository directory.');
  if (!process.env.WIKI_REPLAY_DATABASE_URL) throw new Error('WIKI_REPLAY_DATABASE_URL is missing. No live challenges were read.');
  const labels = labelFile ? JSON.parse(readFileSync(labelFile, 'utf8')) : {};
  const config = readWikiSystemModel();
  if (!config.configured) throw new Error('Replay requires the configured Wiki System model.');
  const git = (...args) => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const origin = normalizeRepoUrl(git('remote', 'get-url', 'origin').trim());
  const sha = git('rev-parse', '--verify', 'refs/remotes/origin/main^{commit}').trim();
  const remoteHead = git('ls-remote', '--exit-code', 'origin', 'refs/heads/main').split(/\s/)[0];
  if (remoteHead !== sha) throw new Error('The local origin/main reference is stale.');
  const db = prismaClientFor(process.env.WIKI_REPLAY_DATABASE_URL);
  let cases, literals;
  try {
    ({ cases, literals } = await db.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const space = await tx.wikiSpace.findUniqueOrThrow({ where: { id: spaceId } });
      if (!origin || space.repoUrlNorm !== origin) throw new Error('Repository origin does not match the Wiki space.');
      return { cases: await openWikiChallenges(tx, space.ownerId, spaceId), literals: await ownerEnvLiterals(tx, space.ownerId) };
    }, { isolationLevel: 'RepeatableRead' }));
  } finally {
    await db.$disconnect();
  }

  const tree = new Set(git('ls-tree', '-r', '-z', '--name-only', sha).split('\0'));
  const snapshot = {
    sha, source: 'git', commits: new Set(git('rev-list', sha).trim().split('\n')),
    async files(paths) {
      return Object.fromEntries(paths.map(path => [path, tree.has(path) ? git('show', sha + ':' + path).slice(0, 8000) : null]));
    },
    async diff(base) {
      const parts = git('diff', '--name-status', '-z', '-M', base, sha, '--').split('\0');
      const files = [];
      for (let i = 0; i < parts.length && parts[i];) {
        const status = parts[i++];
        const from = /^[RC]/.test(status) ? parts[i++] : null;
        files.push({ status, from, path: parts[i++] });
      }
      return files;
    },
  };
  const results = [];
  for (const item of cases) {
    const { anchorFingerprint, ...result } = await researchWikiChallenge(item, snapshot, literals, async (_id, system, prompt) =>
      (await askWikiSystemModel(config, { system, prompt, maxTokens: 600, timeoutMs: 120000 })).text);
    results.push({ ...result, expected: labels[item.id] ?? null });
  }
  const reviewed = results.filter(row => row.verdict !== 'escalate' && row.expected !== null);
  const correct = reviewed.filter(row => row.verdict === row.expected).length;
  console.log(JSON.stringify({ spaceId, sha, model: config.model, sampled: results.length, reviewedDecisions: reviewed.length,
    correct, precision: reviewed.length ? correct / reviewed.length : null, results }, null, 2));
}

replay().catch(error => { console.error(error.message); process.exitCode = 1; });
