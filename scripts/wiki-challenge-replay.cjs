// Read-only replay of the wiki's challenge research over one space: what the next runs would decide, with nothing written.
// Compile with tsc -p src/apiserver/tsconfig.test.json. Set WIKI_REPLAY_DATABASE_URL and the Wiki System model
// configuration (ORBIT_WIKI_MODEL_*); the key is read from this process's environment only and is never printed.
//
//   node scripts/wiki-challenge-replay.cjs <space UUID> <repository directory> [options]
//
//   --labels <file>     a challenge or entry UUID to its independently reviewed verdict
//   --limit <n>         how many open challenges to ask about, in the order the runs take them up (all of them)
//   --settled <ids>     challenges already settled to ask about as well, as they stood: comma-separated challenge UUIDs
//   --sweep <ids>       entries a staleness sweep changed to ask about as well: comma-separated entry UUIDs
//   --only-named        ask about the --settled and --sweep ones alone
//   --out <file>        keep each result there as it comes, and go on from it when the replay is run again
//   --answers <files>   results of earlier replays, comma-separated: a question asked there word for word is not asked again,
//                       so that a check made tighter is replayed without asking the model everything anew
//
// The repository is read at the commit of the snapshot the space holds, with the index its runner built, as a run reads
// it. One question is asked at a time. The JSON report goes to stdout.
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync, existsSync, appendFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const { prismaClientFor } = require('../src/apiserver/build/prisma/prisma-client');
const { normalizeRepoUrl } = require('../src/apiserver/build/wiki/wiki.service');
const { storedAnchors } = require('../src/apiserver/build/wiki/wiki-anchors');
const { ownerEnvLiterals } = require('../src/apiserver/build/wiki/wiki-dossier');
const { CHALLENGE_INCLUDE, openWikiChallenges, researchWikiChallenge, researchWikiStaleness } = require('../src/apiserver/build/wiki-worker/wiki-challenge-research');
const { challengeSnapshotOf } = require('../src/apiserver/build/wiki-worker/wiki-challenge-evidence');
const { askWikiSystemModel } = require('../src/apiserver/build/wiki-worker/wiki-model-client');
const { readWikiRepoSnapshot } = require('../src/apiserver/build/wiki-worker/wiki-repo-ops');
const { readWikiSystemModel } = require('../src/apiserver/build/wiki-worker/wiki-system-model');

async function replay() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    labels: { type: 'string' }, limit: { type: 'string' }, settled: { type: 'string' }, sweep: { type: 'string' },
    'only-named': { type: 'boolean' }, out: { type: 'string' }, answers: { type: 'string' },
  } });
  const [spaceId, repository] = positionals;
  if (!spaceId || !repository) throw new Error('Replay requires a space UUID and its repository directory.');
  if (!process.env.WIKI_REPLAY_DATABASE_URL) throw new Error('WIKI_REPLAY_DATABASE_URL is missing. No live challenges were read.');
  const list = (value) => (value ?? '').split(',').filter(Boolean);
  const labels = values.labels ? JSON.parse(readFileSync(values.labels, 'utf8')) : {};
  const config = readWikiSystemModel();
  if (!config.configured) throw new Error('Replay requires the configured Wiki System model.');
  const git = (...args) => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const diff = async (from, to) => {
    const parts = git('diff', '--name-status', '-z', '-M', from, to, '--').split('\0');
    const files = [];
    for (let i = 0; i < parts.length && parts[i];) {
      const status = parts[i++];
      const was = /^[RC]/.test(status) ? parts[i++] : null;
      files.push({ status, from: was, path: parts[i++] });
    }
    return files;
  };
  const diffs = new Map();
  const read = (sha, path) => {
    try {
      const text = git('show', `${sha}:${path}`);
      return Buffer.byteLength(text) > 2 * 1024 * 1024 ? null : text || null;
    } catch {
      return null;
    }
  };

  const db = prismaClientFor(process.env.WIKI_REPLAY_DATABASE_URL);
  let questions, literals, snapshot;
  try {
    ({ questions, literals, snapshot } = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const space = await tx.wikiSpace.findUniqueOrThrow({ where: { id: spaceId } });
      const origin = normalizeRepoUrl(git('remote', 'get-url', 'origin').trim());
      if (!origin || space.repoUrlNorm !== origin) throw new Error('Repository origin does not match the Wiki space.');
      const held = await readWikiRepoSnapshot(tx, { ownerId: space.ownerId, spaceId });
      if (!held || held.source !== 'git') throw new Error('The space holds no snapshot of its repository.');
      git('cat-file', '-e', `${held.sha}^{commit}`);
      const paths = JSON.parse(held.index);
      const files = new Set(paths.files.map((file) => file.path));
      const at = challengeSnapshotOf(held.sha, 'git', paths, {
        diff: (from, to = held.sha) => {
          const key = `${from}..${to}`;
          if (!diffs.has(key)) diffs.set(key, diff(from, to));
          return diffs.get(key);
        },
        files: async (names, sha = held.sha) => Object.fromEntries(names.map((path) =>
          [path, sha === held.sha && !files.has(path) ? null : read(sha, path)])),
      });
      const open = values['only-named'] ? [] : await openWikiChallenges(tx, space.ownerId, spaceId, at, values.limit ? Number(values.limit) : 10_000);
      const settled = await tx.wikiChangesetOp.findMany({ where: { id: { in: list(values.settled) }, op: 'challenge', ownerId: space.ownerId }, include: CHALLENGE_INCLUDE });
      const swept = await tx.wikiEntry.findMany({ where: { id: { in: list(values.sweep) }, spaceId, ownerId: space.ownerId } });
      const candidates = [];
      for (const entry of swept) {
        const changed = new Set((await at.diff(entry.anchorCheckedRef)).map((change) => change.path));
        candidates.push({ ...entry, baseRef: entry.anchorCheckedRef, modifiedPaths: storedAnchors(entry.anchors).flatMap((anchor) => (changed.has(anchor.path) ? [anchor.path] : [])) });
      }
      return { snapshot: at, literals: await ownerEnvLiterals(tx, space.ownerId), questions: [
        ...settled.map((item) => ({ from: 'settled', id: item.id, entry: item.entry, item })),
        ...candidates.map((item) => ({ from: 'sweep', id: item.id, entry: item, item })),
        ...open.map((item) => ({ from: 'open', id: item.id, entry: item.entry, item })),
      ] };
    }, { isolationLevel: 'RepeatableRead', timeout: 120_000 }));
  } finally {
    await db.$disconnect();
  }

  const rowsOf = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const kept = values.out && existsSync(values.out) ? rowsOf(values.out) : [];
  const known = new Map(list(values.answers).flatMap(rowsOf).flatMap((row) => row.questions.map((question, i) => [question, row.answers[i]])));
  const results = [];
  for (const { from, id, entry, item } of questions) {
    const before = kept.find((row) => row.id === id && row.ref === snapshot.sha);
    if (before) { results.push(before); continue; }
    const calls = { asked: 0, known: 0, inputTokens: 0, outputTokens: 0, promptMaxChars: 0, seconds: 0 };
    const answers = [];
    const asked = [];
    const ask = async (_id, system, prompt, maxTokens) => {
      const question = createHash('sha256').update(JSON.stringify([config.model, system, prompt, maxTokens])).digest('hex');
      asked.push(question);
      if (known.has(question)) {
        calls.known += 1;
        answers.push(known.get(question));
        return known.get(question);
      }
      // git runs between two questions and holds this process up meanwhile, so the model server may have closed the idle connection.
      const once = () => askWikiSystemModel(config, { system, prompt, maxTokens, timeoutMs: 300_000 });
      const started = Date.now();
      const answer = await once().catch((error) => { if (!/connection failed/.test(error.message)) throw error; return once(); });
      calls.asked += 1;
      calls.inputTokens += answer.usage.inputTokens;
      calls.outputTokens += answer.usage.outputTokens;
      calls.promptMaxChars = Math.max(calls.promptMaxChars, prompt.length);
      calls.seconds += Math.round((Date.now() - started) / 1000);
      answers.push(answer.text);
      return answer.text;
    };
    const { anchorFingerprint: _fingerprint, ...result } = from === 'sweep'
      ? await researchWikiStaleness(item, snapshot, literals, ask) : await researchWikiChallenge(item, snapshot, literals, ask);
    const row = { from, id, entryId: entry.id, title: entry.title, kind: entry.kind, trust: entry.trust, ...result, calls, questions: asked, answers, expected: labels[id] ?? null };
    results.push(row);
    if (values.out) appendFileSync(values.out, JSON.stringify(row) + '\n');
    process.stderr.write(`${results.length}/${questions.length} ${result.failed ? 'failed' : result.verdict} ${entry.title}\n`);
  }
  const count = (rows) => rows.reduce((sum, row) => ({ ...sum, [row.failed ? 'failed' : row.verdict]: (sum[row.failed ? 'failed' : row.verdict] ?? 0) + 1 }), {});
  const reviewed = results.filter((row) => row.verdict !== 'escalate' && labels[row.id]);
  const correct = reviewed.filter((row) => row.verdict === labels[row.id]).length;
  console.log(JSON.stringify({ spaceId, sha: snapshot.sha, model: config.model, sampled: results.length,
    open: count(results.filter((row) => row.from === 'open')), named: count(results.filter((row) => row.from !== 'open')),
    reviewedDecisions: reviewed.length, correct, precision: reviewed.length ? correct / reviewed.length : null, results }, null, 2));
}

replay().catch(error => { console.error(error.message); process.exitCode = 1; });
