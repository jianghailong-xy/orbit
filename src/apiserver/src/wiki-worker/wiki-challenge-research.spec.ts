import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WIKI_CHALLENGE_TRIAGE } from '@orbit/shared';
import { challengeSnapshotOf, excerpt, termsOf, type ChallengeSnapshot, type RepoChange } from './wiki-challenge-evidence';
import { researchWikiChallenge, researchWikiStaleness, type openWikiChallenges } from './wiki-challenge-research';

/**
 * What the research of a challenged entry is shown, how its answers are read, and what it takes to settle one
 * (contract `reviewModes.challenge.triage`), on a repository this file holds and a model it plays.
 */

const HEAD = 'a1'.repeat(20);
const FIX = 'c3'.repeat(20);
const PARENT = 'b2'.repeat(20);
const SIBLING = 'd4'.repeat(20);
const OLD = 'e5'.repeat(20);

const QUEUE = [
  'import { runner } from "./runner";',
  '',
  '/** A merge is queued at once, whether or not the turn of its session is over. */',
  'export function queueMerge(sessionId: string) {',
  '  return mergeQueue.push({ sessionId, besideTurn: true });',
  '}',
].join('\n');
const QUEUE_BEFORE = [
  'import { runner } from "./runner";',
  '',
  'export function queueMerge(sessionId: string) {',
  '  if (turnActive(sessionId)) throw new ConflictException("wait for the current turn to finish");',
  '  return mergeQueue.push({ sessionId });',
  '}',
].join('\n');
const PANEL_LINES = [
  'export function BalancePanel({ balance }: { balance: Balance }) {',
  '  // A failed balance query never draws a zero: it says why, and offers a retry.',
  '  if (balance.failed) return <RetryNotice reason={balance.reason} onRetry={balance.retry} />;',
  '  return <Amount value={balance.amount} currency={balance.currency} />;',
  '}',
];

/** The repository: its files at each commit, and what changed between two of them worked out from those. */
const LEGACY = 'export function LegacyPanel() { return waitForSlowServer(30); }\n';
const TREES: Record<string, Record<string, string>> = {
  [HEAD]: {
    'src/queue.ts': QUEUE,
    'src/settings/BalancePanel.tsx': ['import { RetryNotice } from "../RetryNotice";', ...PANEL_LINES].join('\n'),
    'src/long.ts': [...Array.from({ length: 900 }, (_, i) => `const filler${i} = ${i};`), 'export const staleAfterSeconds = 90;'].join('\n'),
    'src/viewer.ts': 'export function viewer() {\n  return pager(images, { onSwipe: nextImage });\n}\n',
    'docs/mock.html': '<button class="create">Create wiki</button>\n',
  },
  [FIX]: { 'src/pages/LegacyPanel.tsx': LEGACY, 'src/queue.ts': QUEUE, 'src/pages/BalancePage.tsx': ['import { Page } from "./Page";', ...PANEL_LINES].join('\n') },
  [SIBLING]: { 'src/pages/LegacyPanel.tsx': LEGACY, 'src/queue.ts': QUEUE_BEFORE, 'src/pages/BalancePage.tsx': ['import { Page } from "./Page";', ...PANEL_LINES].join('\n'), 'src/sibling.ts': 'export const sibling = 1;' },
  [PARENT]: { 'src/pages/LegacyPanel.tsx': LEGACY, 'src/queue.ts': QUEUE_BEFORE, 'src/pages/BalancePage.tsx': ['import { Page } from "./Page";', ...PANEL_LINES].join('\n') },
  [OLD]: { 'src/pages/LegacyPanel.tsx': LEGACY, 'src/queue.ts': QUEUE_BEFORE, 'src/pages/BalancePage.tsx': ['import { Page } from "./Page";', ...PANEL_LINES].join('\n') },
};

function snapshot(over: Partial<ChallengeSnapshot> = {}): ChallengeSnapshot {
  const diff = async (from: string, to = HEAD): Promise<RepoChange[]> => {
    const [a, b] = [TREES[from]!, TREES[to]!];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((path) => a[path] !== b[path])
      .map((path) => ({ path, from: null, status: a[path] === undefined ? 'A' : b[path] === undefined ? 'D' : 'M' }));
  };
  const files = async (paths: string[], sha = HEAD) => Object.fromEntries(paths.map((path) => [path, TREES[sha]![path] ?? null]));
  return { ...challengeSnapshotOf(HEAD, 'git', {
    files: Object.keys(TREES[HEAD]!).map((path) => ({ path })), commits: [HEAD, FIX, SIBLING, PARENT, OLD],
    symbols: { 'src/queue.ts': ['queueMerge()'], 'src/settings/BalancePanel.tsx': ['BalancePanel()'] },
  }, { diff, files }), ...over };
}

type Challenge = Awaited<ReturnType<typeof openWikiChallenges>>[number];

function challenge(over: { title?: string; summary?: string; reason?: string; paths?: string[]; state?: 'verified' | 'missing' } = {}): Challenge {
  return {
    id: 'challenge-1', payload: { reason: over.reason ?? 'Check whether queueMerge still refuses a running turn.' },
    entry: {
      id: 'entry-1', title: over.title ?? 'queueMerge refuses a running turn', summary: over.summary ?? 'queueMerge throws a conflict while the turn is active.',
      fields: {}, currentRevision: 3, anchorCheckedRef: HEAD, supersededBy: null, replacedBy: [], revisions: [],
      anchors: (over.paths ?? ['src/queue.ts']).map((path) => ({ type: 'path', path, check: { state: over.state ?? 'verified', ref: HEAD, at: '2026-12-15T00:00:00.000Z' } })),
    },
  } as unknown as Challenge;
}

/** A model that gives the answers in turn — the last again — and what it was asked. */
function model(...answers: string[]): { prompts: string[]; systems: string[]; ask: (id: string, system: string, prompt: string) => Promise<string> } {
  const prompts: string[] = [];
  const systems: string[] = [];
  return { prompts, systems, ask: async (_id, system, prompt) => {
    prompts.push(prompt);
    systems.push(system);
    return answers[Math.min(prompts.length, answers.length) - 1]!;
  } };
}

const confirming = (titleNow: string) => JSON.stringify({ titleNow, rationale: 'The quotes show it.', verdict: 'confirm' });
const CONFIRM = confirming('false');
const answer = (over: Record<string, unknown>) => JSON.stringify({
  titleNow: over.verdict === undefined || over.verdict === 'retire' ? 'false' : 'true', verdict: 'retire', evidence: [{ path: 'src/queue.ts', quote: 'A merge is queued at once, whether or not the turn of its session is over.' }],
  answersReason: 'queueMerge no longer looks at the turn.', rationale: 'src/queue.ts queues a merge at once whatever the turn.', ...over,
});

const fenced = (json: string) => `Here is the verdict:\n\`\`\`json\n${json}\n\`\`\`\n`;

test('a fenced answer is read, in the challenge and the staleness research alike', async () => {
  const asked = model(fenced(answer({})), fenced(CONFIRM));
  const found = await researchWikiChallenge(challenge(), snapshot(), [], asked.ask);
  assert.equal(found.verdict, 'retire');
  assert.equal(found.rationale, 'src/queue.ts queues a merge at once whatever the turn.');
  assert.deepEqual(found.evidence, [{ path: 'src/queue.ts', quote: 'A merge is queued at once, whether or not the turn of its session is over.' }]);
  assert.equal(asked.prompts.length, 2);

  const swept = await researchWikiStaleness({ id: 'entry-1', title: 'queueMerge refuses a running turn', summary: 'queueMerge throws a conflict while the turn is active.',
    fields: {}, anchors: [{ type: 'path', path: 'src/queue.ts' }], currentRevision: 1, baseRef: PARENT, modifiedPaths: ['src/queue.ts'] },
  snapshot(), [], model(fenced(answer({})), fenced(CONFIRM)).ask);
  assert.equal(swept.verdict, 'retire');
  assert.equal(swept.failed, undefined);
});

test('an answer that cannot be read is asked for again, a bounded number of times, and is then a failed question, not an escalation', async () => {
  for (const unreadable of ['I think it should be retired.', '{"verdict": "retire"}', fenced('{"verdict": "keep", "rationale": " "}')]) {
    const asked = model(unreadable);
    const found = await researchWikiChallenge(challenge(), snapshot(), [], asked.ask);
    assert.equal(asked.prompts.length, WIKI_CHALLENGE_TRIAGE.asksMax);
    assert.match(asked.prompts[1]!, /Your last answer was not taken/u);
    assert.equal(found.failed, true);
  }
  const swept = model('no');
  const stale = await researchWikiStaleness({ id: 'e', title: 't', summary: 's', fields: {}, anchors: [], currentRevision: 1, baseRef: PARENT, modifiedPaths: ['src/queue.ts'] },
    snapshot(), [], swept.ask);
  assert.equal(swept.prompts.length, WIKI_CHALLENGE_TRIAGE.asksMax);
  assert.equal(stale.failed, true);

  const second = await researchWikiChallenge(challenge(), snapshot(), [], model('no', answer({}), CONFIRM).ask);
  assert.equal(second.verdict, 'retire', 'the second answer is read');
  assert.equal(second.failed, undefined);
  const unconfirmed = model(answer({}), 'no');
  assert.equal((await researchWikiChallenge(challenge(), snapshot(), [], unconfirmed.ask)).failed, true, 'a second reading nobody can read settles nothing');
  assert.equal(unconfirmed.prompts.length, 1 + WIKI_CHALLENGE_TRIAGE.asksMax);
});

test('a commit the reason names is in the prompt with what it changed itself; one the snapshot does not hold is said to be unknown', async () => {
  const asked = model('{"verdict": "escalate", "rationale": "unsure"}');
  await researchWikiChallenge(challenge({ reason: `Outdated by ${FIX.slice(0, 9)}: a merge no longer waits.` }), snapshot(), [], asked.ask);
  const { commits } = JSON.parse(asked.prompts[0]!.split('\n\n')[0]!) as { commits: Array<{ sha: string; files: string[]; changes: Record<string, string> }> };
  assert.equal(commits[0]!.sha, FIX);
  assert.deepEqual(commits[0]!.files, ['M src/queue.ts'], 'not src/sibling.ts, which is the commit listed next and no change of this one');
  assert.match(commits[0]!.changes['src/queue.ts']!, /^- .*wait for the current turn to finish/mu);
  assert.match(commits[0]!.changes['src/queue.ts']!, /^\+ .*besideTurn: true/mu);

  const unknown = model(answer({ verdict: 'keep', rationale: 'src/queue.ts still has queueMerge.' }), CONFIRM);
  const found = await researchWikiChallenge(challenge({ reason: 'Outdated by fd457e8d7: a merge no longer waits.' }), snapshot(), [], unknown.ask);
  assert.deepEqual((JSON.parse(unknown.prompts[0]!.split('\n\n')[0]!) as { unknownCommits: string[] }).unknownCommits, ['fd457e8d7']);
  assert.equal(found.verdict, 'escalate', 'a keep cannot answer a commit nobody could read');
  assert.deepEqual(found.unknownCommits, ['fd457e8d7']);
});

test('where a missing file\'s content went is in the prompt, with what the file said, within the bound', async () => {
  const asked = model('{"verdict": "escalate", "rationale": "unsure"}');
  await researchWikiChallenge(challenge({
    title: 'A failed balance query never shows zero', summary: 'BalancePanel shows the reason and a retry when the balance query fails.', paths: ['src/pages/BalancePage.tsx'], state: 'missing',
    reason: `Anchor re-verification on the repository's default branch at ${HEAD}: path src/pages/BalancePage.tsx is missing. Quarantined.`,
  }), snapshot(), [], asked.ask);
  const material = JSON.parse(asked.prompts[0]!.split('\n\n')[0]!) as { files: Record<string, string | null>; missing: Array<{ path: string; lastSeenAt: string; removedBy: string; movedTo: string[]; before: string }>;
    commits: Array<{ sha: string; removed: string[]; changes: Record<string, string> }> };
  assert.equal(material.files['src/pages/BalancePage.tsx'], null);
  assert.equal(material.missing[0]!.path, 'src/pages/BalancePage.tsx');
  assert.equal(material.missing[0]!.lastSeenAt, FIX, 'the last commit that had it');
  assert.equal(material.missing[0]!.removedBy, HEAD);
  assert.deepEqual(material.missing[0]!.movedTo, ['src/settings/BalancePanel.tsx']);
  assert.match(material.missing[0]!.before, /never draws a zero/u);
  assert.match(material.files['src/settings/BalancePanel.tsx']!, /never draws a zero/u);
  assert.deepEqual(material.commits.map(({ sha, removed }) => ({ sha, removed })), [{ sha: HEAD, removed: ['src/pages/BalancePage.tsx'] }]);
  assert.match(material.commits[0]!.changes['src/settings/BalancePanel.tsx']!, /^\+ .*never draws a zero/mu, 'what the commit that took it out put in its place');
  assert.ok(asked.prompts[0]!.length < WIKI_CHALLENGE_TRIAGE.evidenceMaxChars + 4_000);
});

test('the evidence stays within its bound, and a long file is shown where it mentions the entry', async () => {
  const big = Array.from({ length: 4_000 }, (_, i) => `"line ${i}" \\ about staleAfterSeconds and "more" of it`).join('\n');
  const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/big${i}.ts`, big]));
  const asked = model('{"verdict": "escalate", "rationale": "unsure"}');
  await researchWikiChallenge(challenge({ paths: Object.keys(files), reason: 'Check staleAfterSeconds.' }), snapshot({
    paths: new Map(Object.keys(files).map((path) => [path, null])), files: async (paths) => Object.fromEntries(paths.map((path) => [path, files[path] ?? null])),
  }), [], asked.ask);
  assert.ok(asked.prompts[0]!.length < WIKI_CHALLENGE_TRIAGE.evidenceMaxChars + 4_000, `${asked.prompts[0]!.length}`);

  const view = excerpt(TREES[HEAD]!['src/long.ts']!, termsOf('staleAfterSeconds is 90'), 1_000);
  assert.ok(view.length <= 1_000);
  assert.match(view, /staleAfterSeconds = 90/u, 'line 901, far past where files used to be cut');
});

test('a finding records where each missing anchored file went, and the files its quotes are from as they are now', async () => {
  const found = await researchWikiChallenge(challenge({
    title: 'A failed balance query never shows zero', summary: 'BalancePanel shows the reason and a retry when the balance query fails.', paths: ['src/pages/BalancePage.tsx'], state: 'missing',
    reason: `Anchor re-verification on the repository's default branch at ${HEAD}: path src/pages/BalancePage.tsx is missing. Quarantined.`,
  }), snapshot(), [], async (_id, _system, prompt) => (prompt.includes('{"proposal":') ? confirming('true') : answer({
    verdict: 'keep', evidence: [{ path: 'src/settings/BalancePanel.tsx', quote: 'A failed balance query never draws a zero: it says why, and offers a retry.' }],
    answersReason: 'What the missing page held is in BalancePanel.tsx now.', rationale: 'src/settings/BalancePanel.tsx never draws a zero for a failed balance query: it gives the reason and a retry.',
  })));
  assert.equal(found.verdict, 'keep', found.rationale);
  assert.deepEqual(found.moved, { 'src/pages/BalancePage.tsx': ['src/settings/BalancePanel.tsx'] });
  assert.deepEqual(found.quoted, ['src/settings/BalancePanel.tsx']);
});

/** The research of an answer the second reading would confirm: what is left of its verdict is what the code holds it to. */
async function settled(over: Record<string, unknown>, about: Parameters<typeof challenge>[0] = {}): Promise<{ verdict: string; rationale: string }> {
  return researchWikiChallenge(challenge(about), snapshot(), [], async (_id, _system, prompt) => (prompt.includes('{"proposal":') ? confirming((JSON.parse(answer(over)) as { titleNow: string }).titleNow) : answer(over)));
}

test('a keep that does not answer the challenge\'s reason, or shows nothing of the claim, settles nothing', async () => {
  const keep = { verdict: 'keep' };
  const about = { title: 'queueMerge queues a merge at once', summary: 'queueMerge does not wait for the turn of the session.' };
  assert.equal((await settled(keep, { ...about, reason: `Outdated by ${FIX.slice(0, 9)}.` })).verdict, 'keep', 'it quotes what the commit changed');

  const other = { ...keep, evidence: [{ path: 'src/settings/BalancePanel.tsx', quote: 'A failed balance query never draws a zero: it says why, and offers a retry.' }],
    rationale: 'src/settings/BalancePanel.tsx does not contradict the entry.' };
  const beside = await settled(other, { title: 'BalancePanel never draws a zero', summary: 'A failed balance query offers a retry.',
    paths: ['src/settings/BalancePanel.tsx'], reason: `Outdated by ${FIX.slice(0, 9)}: changed how it is asked.` });
  assert.equal(beside.verdict, 'escalate');
  assert.match(beside.rationale, /does not answer the reason/u);
  assert.equal((await settled(other, { title: 'BalancePanel never draws a zero', summary: 'A failed balance query offers a retry.',
    paths: ['src/settings/BalancePanel.tsx'], reason: 'queueMerge was rewritten.' })).verdict, 'escalate', 'the reason names queueMerge, and no quote is about it');

  // A design document's mockup exists: that shows nothing of a rule about what documents may say.
  const mock = await settled({ ...keep, evidence: [{ path: 'docs/mock.html', quote: '<button class="create">Create wiki</button>' }], rationale: 'docs/mock.html exists.' },
    { title: 'Design docs must not name internal repos or IPs', summary: 'Documents must not name internal repositories or addresses.', paths: ['docs/mock.html'], reason: 'None of its code anchors exist in this repository' });
  assert.equal(mock.verdict, 'escalate');
  assert.match(mock.rationale, /none of its quotes is about what the entry says/u);
  assert.equal((await settled({ ...keep, answersReason: '' }, about)).verdict, 'escalate');
  assert.equal((await settled({ ...keep, evidence: [{ path: 'src/queue.ts', quote: 'queueMerge never waits for a turn' }] }, about)).verdict, 'escalate', 'not a line of the file');
  assert.equal((await settled({ ...keep, evidence: [] }, about)).verdict, 'escalate');
});

test('a retire that rests on a file not mentioning the subject, or only on a file being gone, settles nothing', async () => {
  const silence = await settled({ evidence: [{ path: 'src/viewer.ts', quote: 'return pager(images, { onSwipe: nextImage });' }],
    rationale: 'src/viewer.ts contains no reference to a bottom anchor, so the entry is no longer accurate.' },
  { title: 'The viewer menu opens as a narrow panel', summary: 'A bottom anchor makes the viewer menu a narrow panel of images.', paths: ['src/viewer.ts'], reason: 'Check the viewer menu.' });
  assert.equal(silence.verdict, 'escalate');
  const worded = await settled({ rationale: 'src/queue.ts does not mention a conflict any more.' });
  assert.equal(worded.verdict, 'escalate');
  assert.match(worded.rationale, /rests on a file not mentioning something/u);
  // One of the things the entry names is gone; the other is still there, and nothing it quotes is about that one.
  const other = await settled({ evidence: [{ path: 'src/viewer.ts', quote: 'return pager(images, { onSwipe: nextImage });' }], rationale: 'src/viewer.ts swipes through the images.' },
    { title: 'The viewer lists its images', summary: 'The images of the viewer are listed after queueMerge and after mergeLater.', paths: ['src/queue.ts', 'src/viewer.ts'] });
  assert.match(other.rationale, /none of its quotes is about queueMerge, which the entry names/u);
  const gone = await settled({ evidence: [{ path: 'src/pages/BalancePage.tsx', quote: 'A failed balance query never draws a zero: it says why, and offers a retry.' }],
    rationale: 'src/pages/BalancePage.tsx was deleted.' },
  { title: 'BalancePage never draws a zero', summary: 'A failed balance query offers a retry.', paths: ['src/pages/BalancePage.tsx'], state: 'missing', reason: 'None of its code anchors exist in this repository' });
  assert.equal(gone.verdict, 'escalate', 'its content moved');

  // The lines a commit took out are what the summary speaks of. A title about the file that went goes with it; a lesson learned on it does not.
  const removed = { evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: 'export function LegacyPanel() { return waitForSlowServer(30); }' }],
    rationale: 'src/pages/LegacyPanel.tsx was taken out, with its waitForSlowServer.' };
  const legacy = { summary: 'LegacyPanel calls waitForSlowServer.', paths: ['src/pages/LegacyPanel.tsx'], state: 'missing' as const, reason: 'None of its code anchors exist in this repository' };
  const lesson = await settled(removed, { ...legacy, title: 'A busy machine makes the first test time out' });
  assert.match(lesson.rationale, /not that what the title says is no longer so/u);
  assert.equal((await settled(removed, { ...legacy, title: 'LegacyPanel waits thirty seconds' })).verdict, 'retire');
  assert.equal((await settled({})).verdict, 'retire', 'the file says otherwise');
  const beside = await settled({ evidence: [{ path: 'src/viewer.ts', quote: 'return pager(images, { onSwipe: nextImage });' }], rationale: 'src/viewer.ts swipes through the images.' },
    { title: 'queueMerge refuses a running turn', summary: 'The images of the viewer are swiped through.', paths: ['src/queue.ts', 'src/viewer.ts'] });
  assert.match(beside.rationale, /none of its quotes is about queueMerge, which the entry names and the repository still has/u);
});

test('a verdict that does not go with what either reading says of the title settles nothing', async () => {
  for (const titleNow of ['true', 'unknown', undefined]) {
    const refused = await settled({ titleNow });
    assert.equal(refused.verdict, 'escalate');
    assert.match(refused.rationale, /a retire is for an entry whose title is false now/u);
  }
  const about = { title: 'queueMerge queues a merge at once', summary: 'queueMerge does not wait for the turn of the session.' };
  assert.equal((await settled({ verdict: 'keep', titleNow: 'unknown' }, about)).verdict, 'escalate');

  // The second reading confirms a retire and yet finds the title true: the entry stands.
  const asked = model(answer({}), confirming('true'));
  const found = await researchWikiChallenge(challenge(), snapshot(), [], asked.ask);
  assert.equal(found.verdict, 'escalate');
  assert.equal(found.failed, undefined);
  assert.match(found.rationale, /a second reading rejected the proposal to retire/u);
  const silent = model(answer({}), '{"verdict": "confirm", "rationale": "The quotes show it."}');
  assert.equal((await researchWikiChallenge(challenge(), snapshot(), [], silent.ask)).failed, true);
  assert.equal(silent.prompts.length, 1 + WIKI_CHALLENGE_TRIAGE.asksMax);
});

test('a keep or an amend that leaves something untrue in the entry, or takes something true out of it, settles nothing', async () => {
  const about = { title: 'queueMerge queues a merge at once', summary: 'queueMerge does not wait for the turn of the session.' };
  const doubted = await settled({ verdict: 'keep', rationale: 'src/queue.ts queues a merge at once, but the entry is partially outdated.' }, about);
  assert.match(doubted.rationale, /something in the entry does not hold any more/u);

  // The panel still says it, in a file of another name: an entry that names the old one is not true as it stands.
  const panel = { evidence: [{ path: 'src/settings/BalancePanel.tsx', quote: 'A failed balance query never draws a zero: it says why, and offers a retry.' }],
    rationale: 'src/settings/BalancePanel.tsx says why a failed balance query has no number.', verdict: 'keep' };
  const moved = { title: 'A failed balance query never draws a zero', summary: 'A failed balance query says why and offers a retry.', paths: ['src/pages/BalancePage.tsx'],
    state: 'missing' as const, reason: 'None of its code anchors exist in this repository' };
  assert.equal((await settled(panel, moved)).verdict, 'keep');
  assert.match((await settled(panel, { ...moved, summary: 'A failed balance query on BalancePage says why and offers a retry.' })).rationale, /would still name BalancePage, which is gone/u);

  assert.match((await settled(panel, { ...moved, summary: 'A failed balance query on the balance page says why and offers a retry.' })).rationale, /would still name Balance Page, which is gone/u);

  // Of two quotes, one is of the file that is gone; or the one of now is about the summary's words and not the title's.
  const past = await settled({ ...panel, evidence: [...panel.evidence, { path: 'src/pages/BalancePage.tsx', quote: 'import { Page } from "./Page";' }] }, moved);
  assert.match(past.rationale, /it quotes src\/pages\/BalancePage.tsx, which is gone/u);
  const untitled = await settled(panel, { ...moved, title: 'Provider cards sort by name', paths: ['src/settings/BalancePanel.tsx'], state: 'verified' });
  assert.match(untitled.rationale, /a quote about what the title says/u);

  // Nothing of what the entry was about is left, and a line elsewhere shares its words.
  const lost = await settled({ verdict: 'keep' }, { ...about, paths: ['src/sibling.ts'], state: 'missing', reason: 'None of its code anchors exist in this repository' });
  assert.match(lost.rationale, /every file it was anchored to is gone, and what they held went nowhere/u);

  const amended = (summary: string) => settled({ verdict: 'amend', summary });
  assert.match((await amended('A merge is queued at once, beside a running turn.')).rationale, /leaves out queueMerge, which is still in the repository/u);
  assert.match((await amended('queueMerge hands the merge to mergeLater at once.')).rationale, /names mergeLater, which no file it was shown has now/u);
});

test('what else an answer puts beside its quotes is passed over', async () => {
  const quote = { path: 'src/queue.ts', quote: 'A merge is queued at once, whether or not the turn of its session is over.' };
  const found = await settled({ evidence: [quote, { path: 'src/queue.ts', quote: null }, null, 'src/queue.ts'] });
  assert.equal(found.verdict, 'retire');
});

test('an amend must change the summary, and a proposal the second reading rejects settles nothing', async () => {
  const same = { verdict: 'amend', summary: 'queueMerge throws a conflict while the turn is active.' };
  assert.match((await settled(same)).rationale, /the one the entry has/u);
  assert.equal((await settled({ ...same, summary: 'queueMerge queues a merge at once, beside a running turn.' })).verdict, 'amend');

  const asked = model(answer({}), '{"verdict": "reject", "rationale": "The quote is a comment."}');
  const found = await researchWikiChallenge(challenge(), snapshot(), [], asked.ask);
  assert.equal(found.verdict, 'escalate');
  assert.equal(found.failed, undefined);
  assert.match(found.rationale, /A second reading|a second reading/u);
  assert.match(asked.prompts[1]!, /"proposal"/u);
});
