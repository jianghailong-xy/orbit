import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { WIKI_CHALLENGE_TRIAGE, type WikiChallengeQuestion } from '@orbit/shared';
import type { Prisma } from '@prisma/client';
import {
  ChallengeRepo, challengeSnapshotOf, excerpt, lookAt, lookOf, termsOf, type ChallengeSnapshot, type RepoChange, type ShownText,
} from './wiki-challenge-evidence';
import {
  lookAnswerable, researchWikiChallenge, researchWikiStaleness, wikiQuestionRetaken, type openWikiChallenges, type WikiInvestigation,
} from './wiki-challenge-research';

/**
 * How maintenance investigates a challenged entry (contract `reviewModes.challenge.triage`): the agent chooses what to read,
 * round after round within the limits, may stop to ask the owner, and concludes in keep, amend or retire. On a repository
 * this file holds and a model it plays.
 */

const HEAD = 'a1'.repeat(20);
const FIX = 'c3'.repeat(20);
const PARENT = 'b2'.repeat(20);

const QUEUE = [
  // Split, here and in QUEUE_BEFORE, so the scans for dangling relative imports do not read these fixtures as one.
  'import { runner } from ' + '"./runner";',
  '',
  '/** A merge is queued at once, whether or not the turn of its session is over. */',
  'export function queueMerge(sessionId: string) {',
  '  return mergeQueue.push({ sessionId, besideTurn: true });',
  '}',
].join('\n');
const QUEUE_BEFORE = [
  'import { runner } from ' + '"./runner";',
  '',
  'export function queueMerge(sessionId: string) {',
  '  if (turnActive(sessionId)) throw new ConflictException("wait for the current turn to finish");',
  '  return mergeQueue.push({ sessionId });',
  '}',
].join('\n');

/**
 * The Antigravity case (2026-12-16): a decision anchored to a page that was taken out. What settles it is in a helper the
 * component it still names calls — a file the entry does not name, and that the evidence it starts from does not show.
 */
const HERO = [
  // Split so watchdog-coordinator-removal.spec's scan for dangling relative imports does not read this fixture as one.
  "import { providerNameOn } from " + "'../lib/sessionProviderChoices';",
  '',
  'export function NewSessionProviderHero({ provider }: { provider: string }) {',
  "  return <h2 className=\"hero-title\">{providerNameOn(provider, 'hero')}</h2>;",
  '}',
].join('\n');
const CHOICES = [
  '/** What a provider is called where people read it, and which model names it keeps. */',
  'export const PROVIDER_NAMES = {',
  "  antigravity: { display: 'Antigravity', models: ['Gemini 3 Pro', 'Gemini 3 Flash'] },",
  "  claude: { display: 'Claude', models: ['Opus', 'Sonnet'] },",
  '};',
  '',
  "export function providerNameOn(provider: string, place: 'hero' | 'menu') {",
  '  return PROVIDER_NAMES[provider]?.display ?? provider;',
  '}',
].join('\n');
const INFRA = "export function InfrastructurePage() {\n  return <ProviderRow name=\"Antigravity\" model=\"Gemini 3 Pro\" place=\"infrastructure\" />;\n}\n";
const LEGACY = 'export function LegacyPanel() { return waitForSlowServer(30); }\n';

/** The repository: its files at each commit, and what changed between two of them worked out from those. */
const TREES: Record<string, Record<string, string>> = {
  [HEAD]: {
    'src/queue.ts': QUEUE,
    'src/web/src/components/NewSessionProviderHero.tsx': HERO,
    'src/web/src/lib/sessionProviderChoices.ts': CHOICES,
    'src/long.ts': [...Array.from({ length: 900 }, (_, i) => `const filler${i} = ${i};`), 'export const staleAfterSeconds = 90;'].join('\n'),
  },
  [FIX]: {
    'src/queue.ts': QUEUE, 'src/pages/LegacyPanel.tsx': LEGACY, 'src/web/src/pages/InfrastructurePage.tsx': INFRA,
    'src/web/src/components/NewSessionProviderHero.tsx': HERO, 'src/web/src/lib/sessionProviderChoices.ts': CHOICES,
  },
  [PARENT]: {
    'src/queue.ts': QUEUE_BEFORE, 'src/pages/LegacyPanel.tsx': LEGACY, 'src/web/src/pages/InfrastructurePage.tsx': INFRA,
    'src/web/src/components/NewSessionProviderHero.tsx': HERO, 'src/web/src/lib/sessionProviderChoices.ts': CHOICES,
  },
};

function snapshot(over: Partial<ChallengeSnapshot> = {}): ChallengeSnapshot {
  const diff = async (from: string, to = HEAD): Promise<RepoChange[]> => {
    const [a, b] = [TREES[from]!, TREES[to]!];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((path) => a[path] !== b[path])
      .map((path) => ({ path, from: null, status: a[path] === undefined ? 'A' : b[path] === undefined ? 'D' : 'M' }));
  };
  const files = async (paths: string[], sha = HEAD) => Object.fromEntries(paths.map((path) => [path, TREES[sha]![path] ?? null]));
  return { ...challengeSnapshotOf(HEAD, 'git', {
    files: Object.keys(TREES[HEAD]!).map((path) => ({ path })), commits: [HEAD, FIX, PARENT],
    symbols: {
      'src/queue.ts': ['queueMerge()'], 'src/web/src/lib/sessionProviderChoices.ts': ['PROVIDER_NAMES', 'providerNameOn()'],
      'src/web/src/components/NewSessionProviderHero.tsx': ['NewSessionProviderHero()'],
    },
  }, { diff, files }), ...over };
}

type Challenge = Awaited<ReturnType<typeof openWikiChallenges>>[number];

function challenge(over: {
  kind?: string; title?: string; summary?: string; reason?: string; anchors?: Array<{ path: string; state: 'verified' | 'missing' }>; payload?: Record<string, unknown>;
} = {}): Challenge {
  return {
    id: 'challenge-1', payload: { reason: over.reason ?? 'Check whether queueMerge still refuses a running turn.', ...over.payload },
    entry: {
      id: 'entry-1', kind: over.kind ?? 'pitfall', title: over.title ?? 'queueMerge refuses a running turn',
      summary: over.summary ?? 'queueMerge throws a conflict while the turn is active.',
      fields: over.kind === undefined ? PITFALL : {}, currentRevision: 3, anchorCheckedRef: PARENT, supersededBy: null, replacedBy: [], revisions: [],
      anchors: (over.anchors ?? [{ path: 'src/queue.ts', state: 'verified' as const }])
        .map(({ path, state }) => ({ type: 'path', path, check: { state, ref: HEAD, at: '2026-12-15T00:00:00.000Z' } })),
    },
  } as unknown as Challenge;
}

const PITFALL = { trigger: { paths: ['src/queue.ts'], commands: [] }, symptom: 'A merge is refused.', cause: 'The turn is running.',
  fix: 'Wait for the turn to end.' };

const ANTIGRAVITY = {
  kind: 'decision',
  title: 'UI 显示名统一为 Antigravity，模型名保留 Gemini',
  summary: 'Everywhere people read it, the provider is called Antigravity; its model names keep Gemini.',
  reason: `Anchor re-verification on the repository's default branch at ${HEAD}: path src/web/src/pages/InfrastructurePage.tsx is missing. `
    + 'Quarantined from default search for machine entries (or shown with a warning if confirmed) until it is re-confirmed, amended or retired.',
  anchors: [
    { path: 'src/web/src/components/NewSessionProviderHero.tsx', state: 'verified' as const },
    { path: 'src/web/src/pages/InfrastructurePage.tsx', state: 'missing' as const },
  ],
};

/** The prompt's parts: the entry and the evidence it starts from, then where the investigation stands, then what it is asked. */
function partsOf(prompt: string): { material: Record<string, unknown>; state: Record<string, unknown> } {
  const [material, state] = prompt.split('\n\n');
  return { material: JSON.parse(material!) as Record<string, unknown>, state: JSON.parse(state!) as Record<string, unknown> };
}

/** A model that answers by what each prompt holds, and keeps what it was asked. */
function agent(answer: (prompt: string, call: number) => unknown): {
  prompts: string[]; budgets: number[]; ask: (id: string, system: string, prompt: string, maxTokens: number) => Promise<string>;
} {
  const prompts: string[] = [];
  const budgets: number[] = [];
  return { prompts, budgets, ask: async (_id, _system, prompt, maxTokens) => {
    prompts.push(prompt);
    budgets.push(maxTokens);
    const said = answer(prompt, prompts.length);
    return typeof said === 'string' ? said : `Here is my answer:\n\`\`\`json\n${JSON.stringify(said)}\n\`\`\``;
  } };
}

const AGREE = { agree: true };
const isSecond = (prompt: string) => prompt.includes('"conclusion"');
const CHOICE_LINE = "antigravity: { display: 'Antigravity', models: ['Gemini 3 Pro', 'Gemini 3 Flash'] },";

test('the agent follows a name into a file the entry does not name, over several rounds, and keeps the decision (the Antigravity case)', async () => {
  const model = agent((prompt) => {
    if (isSecond(prompt)) return AGREE;
    const { state } = partsOf(prompt);
    if (!state.looks) {
      // What it was shown of the hero: it calls providerNameOn from a helper. It chooses to read the helper.
      const imported = /import \{ providerNameOn \} from '([^']+)'/u.exec(prompt)?.[1];
      assert.ok(imported, 'the hero, which the entry still names, is in the evidence it starts from');
      return { look: [{ read: imported }], why: 'The hero shows providerNameOn(provider): what does the helper call this provider?' };
    }
    return {
      verdict: 'keep', reason: 'The page is gone, but the name it showed is now given in one place: sessionProviderChoices.ts calls the provider '
        + 'Antigravity and keeps its Gemini model names, and NewSessionProviderHero.tsx shows that name.',
      evidence: [{ path: 'src/web/src/lib/sessionProviderChoices.ts', quote: CHOICE_LINE }],
    };
  });
  const found = await researchWikiChallenge(challenge(ANTIGRAVITY), snapshot(), [], model.ask);

  assert.equal(found.verdict, 'keep', found.rationale);
  assert.equal(found.failed, undefined);
  assert.equal(found.rounds, 2, 'one round of reading, then the conclusion');
  assert.deepEqual(found.read, ['src/web/src/lib/sessionProviderChoices.ts'], 'the import was resolved to the file it names');
  assert.ok(!ANTIGRAVITY.anchors.some(({ path }) => path === 'src/web/src/lib/sessionProviderChoices.ts'), 'a file the entry does not name');
  assert.ok(!model.prompts[0]!.includes('PROVIDER_NAMES'), 'and one the evidence it started from did not show');
  assert.deepEqual(found.evidence, [{ path: 'src/web/src/lib/sessionProviderChoices.ts', quote: CHOICE_LINE }]);
  assert.deepEqual(found.quoted, ['src/web/src/lib/sessionProviderChoices.ts'], 'what a keep repairs the missing anchor with');
  assert.equal(model.prompts.length, 3, 'two rounds and one second reading');
  assert.match(model.prompts[1]!, /PROVIDER_NAMES/u, 'the second round holds what the first one read');
});

test('each round may look at up to four things, a look shows only what it is given room for, and the rounds are bounded', async () => {
  const model = agent((prompt) => (isSecond(prompt) ? AGREE : partsOf(prompt).state.roundsLeft === 1
    ? { verdict: 'keep', reason: 'src/queue.ts still queues merges.', evidence: [{ path: 'src/queue.ts', quote: 'export function queueMerge(sessionId: string) {' }] }
    : { look: [{ read: 'src/queue.ts' }, { search: 'queue' }, { history: 'src/queue.ts' }, { commit: FIX.slice(0, 9) }, { read: 'src/long.ts' }] }));
  const found = await researchWikiChallenge(challenge(), snapshot(), [], model.ask);
  assert.equal(found.verdict, 'keep');
  assert.equal(found.rounds, WIKI_CHALLENGE_TRIAGE.roundsMax);
  const firstLooks = (partsOf(model.prompts[1]!).state.looks as unknown[]).length;
  assert.equal(firstLooks, WIKI_CHALLENGE_TRIAGE.looksPerRound, 'the fifth look of a round is not taken');
  const lastRound = model.prompts[WIKI_CHALLENGE_TRIAGE.roundsMax - 1]!;
  assert.match(lastRound, /This is your last round: decide now from what you have\. When that leaves it open, prefer keep or amend to retire\./u);
  const looked = (partsOf(lastRound).state.looks as Array<{ result: string }>).reduce((sum, one) => sum + one.result.length, 0);
  assert.ok(looked <= WIKI_CHALLENGE_TRIAGE.textMaxChars, `${looked}`);
});

test('at the last round a look is not taken: the agent is asked once more to decide, and concludes from what it has', async () => {
  const model = agent((prompt) => {
    if (isSecond(prompt)) return AGREE;
    if (prompt.includes('this is your last round and no look is taken')) {
      return { verdict: 'amend', reason: 'src/queue.ts queues a merge at once now.', summary: 'queueMerge queues a merge at once, beside a running turn.',
        evidence: [{ path: 'src/queue.ts', quote: 'return mergeQueue.push({ sessionId, besideTurn: true });' }] };
    }
    return { look: [{ read: 'src/queue.ts' }] };
  });
  const found = await researchWikiChallenge(challenge(), snapshot(), [], model.ask);
  assert.equal(found.verdict, 'amend', found.rationale);
  assert.deepEqual(found.changes, { summary: 'queueMerge queues a merge at once, beside a running turn.' }, 'the exact new text');
  const forced = model.prompts.find((prompt) => prompt.includes('no look is taken'))!;
  assert.match(forced, /This is your last round: decide now from what you have\./u, 'it is the last round\'s own prompt');
  assert.match(forced, /Your answer was:\n<<<\n[^]*"look"[^]*\n>>>\nIt asks for another look, but this is your last round and no look is taken: decide now from what you have, keep, amend or retire\. Reply now with only the JSON object/u,
    'its own answer is shown back with the forced decision');
  assert.doesNotMatch(forced, /a look \(\{"look"/u, 'a look is not among what it may answer with');
  assert.ok(!model.prompts.some((prompt) => prompt.includes('Your last answer was not taken')), 'no answer was counted as not taken');
  assert.equal(model.prompts.filter((prompt) => prompt.includes('no look is taken')).length, 1, 'one forced decision');
});

test('a forced decision that still asks for a look is told why and asked again, and ends as a failed investigation if it never decides', async () => {
  const model = agent((prompt) => (isSecond(prompt) ? AGREE : { look: [{ read: 'src/queue.ts' }] }));
  const found = await researchWikiChallenge(challenge(), snapshot(), [], model.ask);
  assert.equal(found.failed, true);
  assert.match(found.rationale, /this was your last round: decide now from what you have/u);
});

test('prose with no JSON costs nothing: it is shown back and asked once more for only the JSON, in every round (production, 2026-12-16)', async () => {
  // The production shape: a sentence that announces the next step and then nothing, in more rounds than there are retries.
  const PROSE = 'I need to find out whether queueMerge still refuses a running turn and where the queue lives now.';
  let round = 0;
  const model = agent((prompt) => {
    if (isSecond(prompt)) return AGREE;
    if (!prompt.includes('Reply now with only the JSON object')) return PROSE;
    round += 1;
    return round < 4 ? { look: [{ read: 'src/queue.ts', lines: `${round}-${round + 2}` }], why: 'read the queue' }
      : { verdict: 'retire', reason: 'src/queue.ts queues a merge at once now; nothing refuses a running turn.',
        evidence: [{ path: 'src/queue.ts', quote: 'A merge is queued at once, whether or not the turn of its session is over.' }] };
  });
  const found = await researchWikiChallenge(challenge(), snapshot(), [], model.ask);
  assert.equal(found.failed, undefined, found.rationale);
  assert.equal(found.verdict, 'retire');
  assert.equal(found.rounds, 4, 'three rounds of reading, then the conclusion');
  const reasks = model.prompts.filter((prompt) => prompt.includes('Reply now with only the JSON object'));
  assert.equal(reasks.length, 4, 'four prose answers, each asked once more in its own round: more than RETRIES_MAX');
  assert.ok(!model.prompts.some((prompt) => prompt.includes('Your last answer was not taken')), 'none counted as an answer not taken');
  assert.ok(reasks[0]!.includes(`Your answer was:\n<<<\n${PROSE}\n>>>\nIt has no JSON object in it, or it was cut off before one. Reply now with only the JSON object, `
    + 'nothing before or after it: a look ({"look": [...], "why": "..."}), a question ({"ask": {...}}) or a verdict'), reasks[0]!.slice(-600));
  assert.deepEqual(partsOf(reasks[0]!), partsOf(model.prompts[0]!), 'the re-ask is the round\'s own prompt, with the answer after it');
  assert.ok(model.budgets.every((budget, i) => budget === (isSecond(model.prompts[i]!) ? 400 : WIKI_CHALLENGE_TRIAGE.answerMaxTokens)),
    `every answer of the agent may run to ${WIKI_CHALLENGE_TRIAGE.answerMaxTokens} tokens: ${model.budgets.join(',')}`);
});

test('an answer cut off at its budget before its JSON is asked once more, with the end of what it said', async () => {
  // What hitting max_tokens looks like: reasoning that stops mid-sentence, the JSON never written.
  const CUT = `So the issue is with the entry. ${'Looking at src/queue.ts, queueMerge pushes to mergeQueue with besideTurn set, and '.repeat(200)}the turn check that`;
  const model = agent((prompt) => (isSecond(prompt) ? AGREE : prompt.includes('Reply now with only the JSON object')
    ? { verdict: 'retire', reason: 'src/queue.ts queues a merge at once; nothing refuses a running turn.',
      evidence: [{ path: 'src/queue.ts', quote: 'A merge is queued at once, whether or not the turn of its session is over.' }] }
    : CUT));
  const found = await researchWikiChallenge(challenge(), snapshot(), [], model.ask);
  assert.equal(found.verdict, 'retire', found.rationale);
  const reask = model.prompts[1]!;
  assert.match(reask, /Your answer was:\n<<<\n…[^]*the turn check that\n>>>\nIt has no JSON object in it, or it was cut off before one\./u, 'the end of it is shown');
  assert.ok(reask.length - model.prompts[0]!.length < 12_500, 'a long answer is shown by its last 12,000 characters');
  assert.ok(!model.prompts.some((prompt) => prompt.includes('Your last answer was not taken')));
});

test('a re-ask that gives prose again is told why and asked again, and the retries still end an agent that never answers in JSON', async () => {
  const model = agent((prompt, call) => (isSecond(prompt) ? AGREE : call <= 2 ? 'Let me look at the CSS around lines 2360 and 2823.'
    : { verdict: 'keep', reason: 'src/queue.ts still queues merges.', evidence: [{ path: 'src/queue.ts', quote: 'export function queueMerge(sessionId: string) {' }] }));
  const found = await researchWikiChallenge(challenge(), snapshot(), [], model.ask);
  assert.equal(found.verdict, 'keep', found.rationale);
  assert.match(model.prompts[2]!, /Your last answer was:\n<<<\nLet me look at the CSS around lines 2360 and 2823\.\n>>>\nYour last answer was not taken: there was no JSON object/u);
});

test('a verdict with no evidence is told so, with its own answer shown back, and mended', async () => {
  const VERDICT = { verdict: 'retire', reason: 'src/queue.ts queues a merge at once now; nothing refuses a running turn.' };
  const model = agent((prompt) => (isSecond(prompt) ? AGREE : prompt.includes('Your last answer was not taken')
    ? { ...VERDICT, evidence: [{ path: 'src/queue.ts', quote: 'A merge is queued at once, whether or not the turn of its session is over.' }] }
    : VERDICT));
  const found = await researchWikiChallenge(challenge(), snapshot(), [], model.ask);
  assert.equal(found.verdict, 'retire', found.rationale);
  assert.match(model.prompts[1]!, /Your last answer was:\n<<<\nHere is my answer:[^]*"verdict":"retire"[^]*>>>\nYour last answer was not taken: its verdict object has no "evidence": put one to four quotes in it/u);
});

test('nothing ends as escalate: an agent that never gives an answer that can be taken ends as a failed investigation, retried later', async () => {
  for (const said of ['I am not sure.', { verdict: 'escalate', reason: 'unsure', evidence: [] }, { look: [{ open: 'x' }] }]) {
    const model = agent(() => said);
    const found = await researchWikiChallenge(challenge(), snapshot(), [], model.ask);
    assert.equal(found.failed, true);
    assert.equal(found.verdict, undefined);
    // Prose is asked once more for its JSON each time, which does not count: three answers, each re-asked once.
    assert.equal(model.prompts.length, typeof said === 'string' ? 6 : 3, 'the first answer and two more');
  }
});

test('a quote must be in what the agent was shown, word for word; one that is not is told and asked for again', async () => {
  const model = agent((prompt, call) => (isSecond(prompt) ? AGREE : {
    verdict: 'retire', reason: 'src/queue.ts no longer refuses a running turn.',
    evidence: [{ path: 'src/queue.ts', quote: call === 1 ? 'queueMerge never refuses anything at all' : 'A merge is queued at once, whether or not the turn of its session is over.' }],
  }));
  const found = await researchWikiChallenge(challenge(), snapshot(), [], model.ask);
  assert.match(model.prompts[1]!, /Your last answer was not taken: none of its quotes is in what you were shown, word for word/u);
  assert.equal(found.verdict, 'retire');
});

test('when the second reader objects, the agent reads the objection, looks further, and then decides itself', async () => {
  const model = agent((prompt) => {
    if (isSecond(prompt)) return { agree: false, objection: 'The page is gone, but nothing shows the name went with it: what does the hero call the provider?' };
    const { state } = partsOf(prompt);
    if (!state.objection) {
      return { verdict: 'retire', reason: 'InfrastructurePage.tsx, where the decision was shown, was taken out.',
        evidence: [{ path: 'src/web/src/pages/InfrastructurePage.tsx', quote: 'return <ProviderRow name="Antigravity" model="Gemini 3 Pro" place="infrastructure" />;' }] };
    }
    if (!state.looks) return { look: [{ search: 'providerName' }, { read: 'src/web/src/lib/sessionProviderChoices.ts' }] };
    return { verdict: 'keep', reason: 'sessionProviderChoices.ts still calls the provider Antigravity and keeps the Gemini model names.',
      evidence: [{ path: 'src/web/src/lib/sessionProviderChoices.ts', quote: CHOICE_LINE }] };
  });
  const found = await researchWikiChallenge(challenge(ANTIGRAVITY), snapshot(), [], model.ask);
  assert.equal(found.verdict, 'keep', 'the agent decided otherwise after looking further');
  assert.match(found.objection!, /what does the hero call the provider/u);
  assert.ok(model.prompts.filter(isSecond).length === 1, 'one second reading: it can object, not overrule');
  assert.equal(model.prompts.filter((prompt) => prompt.includes(GROUNDS)).length, 1, 'its quote is from a gone file: re-asked once, held to');
  assert.match(model.prompts[3]!, /"objection":"The page is gone/u, 'the objection went back to the agent');
  assert.match(String((partsOf(model.prompts[4]!).state.looks as Array<{ result: string }>)[0]!.result), /providerNameOn\(\) in src\/web\/src\/lib\/sessionProviderChoices\.ts/u);

  // It may also hold to its conclusion after the objection: its decision stands.
  const firm = agent((prompt) => (isSecond(prompt) ? { agree: false, objection: 'Not shown.' } : {
    verdict: 'retire', reason: 'src/queue.ts queues a merge at once now; nothing refuses a running turn.',
    evidence: [{ path: 'src/queue.ts', quote: 'A merge is queued at once, whether or not the turn of its session is over.' }],
  }));
  const held = await researchWikiChallenge(challenge(), snapshot(), [], firm.ask);
  assert.equal(held.verdict, 'retire');
  assert.equal(held.objection, 'Not shown.');
});

const QUESTION = {
  question: 'Should the Settings page keep showing "Gemini" as the provider name for older sessions?',
  found: 'Every screen now calls the provider Antigravity (sessionProviderChoices.ts); only the old Infrastructure page showed Gemini, and it is gone.',
  why: 'The decision still holds wherever the name is shown today.',
  answers: [
    { label: 'Keep the decision', description: 'Antigravity everywhere; model names keep Gemini.' },
    { label: 'Retire it', description: 'The rule no longer matters.' },
  ],
};

test('the agent can stop to ask the owner one question, never a bare one: what it found, its suggestion first and why', async () => {
  const model = agent((prompt) => (partsOf(prompt).state.looks ? { ask: QUESTION } : { look: [{ read: 'src/web/src/lib/sessionProviderChoices.ts' }] }));
  const found = await researchWikiChallenge(challenge(ANTIGRAVITY), snapshot(), [], model.ask);
  assert.equal(found.verdict, undefined, 'a question is a pause, not an end');
  assert.equal(found.failed, undefined);
  assert.deepEqual(found.question, { text: QUESTION.question, found: QUESTION.found, why: QUESTION.why, answers: QUESTION.answers });
  assert.equal(found.question!.answers[0]!.label, 'Keep the decision', 'the suggested answer first');
  assert.equal(found.investigation!.rounds, 1);
  assert.equal(found.investigation!.looks.length, 1, 'where it stood: what it read');
  assert.match(model.prompts[0]!, /Only when the answer is the owner's own/u, 'asking is offered inside the investigation');

  // A question with one answer, or without what it found, is told and asked for again.
  const thin = agent((_prompt, call) => (call === 1 ? { ask: { ...QUESTION, answers: [QUESTION.answers[0]] } } : call === 2 ? { ask: { ...QUESTION, found: '' } } : { ask: QUESTION }));
  const asked = await researchWikiChallenge(challenge(ANTIGRAVITY), snapshot(), [], thin.ask);
  assert.match(thin.prompts[1]!, /a question has 2 to 4 answers, each with a label/u);
  assert.match(thin.prompts[2]!, /it does not say what it found/u);
  assert.equal(asked.question!.text, QUESTION.question);
});

test('the owner\'s answer goes back to the agent, which continues from what it had found, without starting over', async () => {
  const first = agent((prompt) => (partsOf(prompt).state.looks ? { ask: QUESTION } : { look: [{ read: 'src/web/src/lib/sessionProviderChoices.ts' }] }));
  const paused = await researchWikiChallenge(challenge(ANTIGRAVITY), snapshot(), [], first.ask);
  for (const [reply, says] of [
    [{ text: 'Keep the decision', picked: 0 }, 'Keep the decision (Antigravity everywhere; model names keep Gemini.)'],
    [{ text: 'Keep it, and the Settings page should say Antigravity too.', picked: null }, 'Keep it, and the Settings page should say Antigravity too.'],
  ] as const) {
    const question: WikiChallengeQuestion = { id: 'q1', text: paused.question!.text, found: paused.question!.found, why: paused.question!.why,
      answers: paused.question!.answers, revision: 3, askedAt: '2026-12-16T00:00:00.000Z', reply: { ...reply, at: '2026-12-16T00:05:00.000Z' } };
    const resumed = agent((prompt) => (isSecond(prompt) ? AGREE : {
      verdict: 'keep', reason: 'The owner confirmed the decision, and sessionProviderChoices.ts holds it.',
      evidence: [{ path: 'src/web/src/lib/sessionProviderChoices.ts', quote: CHOICE_LINE }, { path: 'owner', quote: says }],
    }));
    const found = await researchWikiChallenge(challenge({ ...ANTIGRAVITY, payload: { question, investigation: paused.investigation, research: { asked: true } } }),
      snapshot(), [], resumed.ask);
    const { state } = partsOf(resumed.prompts[0]!);
    assert.deepEqual(state.owner, [{ question: QUESTION.question, answer: says }], 'the answer, picked or typed, as the agent reads it');
    assert.equal((state.looks as unknown[]).length, 1, 'with what it had read before it asked');
    assert.equal(state.round, 2, 'from the round it stopped at');
    assert.equal(found.answered, true);
    assert.equal(found.verdict, 'keep');
    assert.equal(resumed.prompts.length, 2, 'no reading again: it concluded, and the second reader agreed');
  }
});

/** The three questions the first production run asked (qwen3.8-27b, 2026-12-16), each one the repository answers. */
const PRODUCTION_QUESTIONS = [
  'Was the \'export don\'t copy\' rule a change that happened to absTime, or a standing house style?',
  'Does the convention still apply as two single-layer sections rather than three?',
  'Do the parity tests that used [\'"] still exist and still use that delimiter?',
];
/** A question only the owner answers: what their principle is meant to cover. */
const INTENT_QUESTION = 'Should the principle cover model names too, or only the provider\'s display name?';

test('a question reading answers is not asked: each of the three production questions is sent back, and the agent looks or decides', async () => {
  for (const question of PRODUCTION_QUESTIONS) {
    assert.notEqual(lookAnswerable(question), null, question);
    const model = agent((prompt, call) => (isSecond(prompt) ? AGREE : call === 1 ? { look: [{ read: 'src/web/src/lib/sessionProviderChoices.ts' }] }
      : call === 2 ? { ask: { ...QUESTION, question } } : {
      verdict: 'keep', reason: 'sessionProviderChoices.ts still holds the decision.',
      evidence: [{ path: 'src/web/src/lib/sessionProviderChoices.ts', quote: CHOICE_LINE }],
    }));
    const found = await researchWikiChallenge(challenge(ANTIGRAVITY), snapshot(), [], model.ask);
    assert.match(model.prompts[2]!, /Your last answer was not taken: its question/u, `${question} goes back to the model as a wrong answer`);
    assert.equal(found.question, undefined, question);
    assert.equal(found.verdict, 'keep', 'it settled instead');
  }
  // What else a look answers: a file, a directory or a commit named in the question, or whether something still holds.
  for (const question of ['Should queue.ts keep refusing a running turn?', 'Should src/web/src/lib keep the names?',
    'Do you want the rule that 3f2a9c1d took out back?', 'Is the helper currently called from the hero?']) {
    assert.notEqual(lookAnswerable(question), null, question);
  }
});

test('a question about what the owner means, wants or prefers is still asked, with its suggestion first', async () => {
  for (const question of [INTENT_QUESTION, QUESTION.question, 'Do you want the decision to cover the menu as well as the hero?',
    'Which of the two names would you rather people read in Settings?']) {
    assert.equal(lookAnswerable(question), null, question);
  }
  const model = agent((prompt) => (partsOf(prompt).state.looks ? { ask: { ...QUESTION, question: INTENT_QUESTION } }
    : { look: [{ read: 'src/web/src/lib/sessionProviderChoices.ts' }] }));
  const found = await researchWikiChallenge(challenge(ANTIGRAVITY), snapshot(), [], model.ask);
  assert.equal(found.question!.text, INTENT_QUESTION);
  assert.equal(model.prompts.length, 2, 'taken at once');
  assert.match(model.prompts[0]!, /Never ask about a fact: what the code or the tests say, what a commit or the history did, or whether something still exists or still applies/u);
  assert.match(model.prompts[0]!, /When the evidence leans one way, even without certainty, decide that way yourself/u);
});

test('a question an earlier method asked that nobody answered is taken up again from what it had read; a principle\'s stays the owner\'s', async () => {
  const stopped: WikiInvestigation = { method: 3, ref: HEAD, rounds: 1, asked: [], looks: [{
    look: { read: 'src/web/src/lib/sessionProviderChoices.ts' }, path: 'src/web/src/lib/sessionProviderChoices.ts', text: CHOICES,
  } as WikiInvestigation['looks'][number]] };
  const question: WikiChallengeQuestion = { id: 'q1', text: PRODUCTION_QUESTIONS[1]!, found: 'The hero names the provider.', why: 'It holds.',
    answers: QUESTION.answers, revision: 3, askedAt: '2026-12-16T00:00:00.000Z' };
  const payload = { question, investigation: stopped, research: { method: 3, asked: true } };
  const retaken = (held: object, entry: { kind: string; currentRevision: number }) => wikiQuestionRetaken(held as Prisma.JsonValue, entry);
  assert.equal(retaken(payload, { kind: 'decision', currentRevision: 3 }), true);
  assert.equal(retaken(payload, { kind: 'principle', currentRevision: 3 }), false, 'a principle\'s question stays a question');
  assert.equal(retaken({ ...payload, question: { ...question, reply: { text: 'Keep', picked: 0, at: '2026-12-16T01:00:00.000Z' } } },
    { kind: 'decision', currentRevision: 3 }), false, 'an answered one is continued, not retaken');
  assert.equal(retaken({ ...payload, investigation: { ...stopped, method: WIKI_CHALLENGE_TRIAGE.method } },
    { kind: 'decision', currentRevision: 3 }), false, 'one asked under this rule waits for the owner');
  assert.equal(retaken(payload, { kind: 'decision', currentRevision: 4 }), false, 'one about an earlier revision is stale, investigated anew');
  assert.equal(retaken({ ...payload, researchFailure: { method: WIKI_CHALLENGE_TRIAGE.method, count: WIKI_CHALLENGE_TRIAGE.failuresMax } },
    { kind: 'decision', currentRevision: 3 }), false, 'a retake that never gave an answer stops after failuresMax runs');

  const model = agent((prompt) => (isSecond(prompt) ? AGREE : { verdict: 'keep', reason: 'sessionProviderChoices.ts holds the decision.',
    evidence: [{ path: 'src/web/src/lib/sessionProviderChoices.ts', quote: CHOICE_LINE }] }));
  const found = await researchWikiChallenge(challenge({ ...ANTIGRAVITY, payload }), snapshot(), [], model.ask);
  const { state } = partsOf(model.prompts[0]!);
  assert.equal((state.looks as unknown[]).length, 1, 'from the looks it had saved');
  assert.equal(state.withdrawn, PRODUCTION_QUESTIONS[1]);
  assert.equal(state.round, 2);
  assert.match(model.prompts[0]!, /stopped to ask the owner "withdrawn"/u);
  assert.equal(found.retaken, true);
  assert.equal(found.answered, undefined);
  assert.equal(found.verdict, 'keep');
});

test('a principle\'s wording changes only after the owner was asked; its file reference may be repaired without asking', async () => {
  const principle = { kind: 'principle', title: 'Ship English copy', summary: 'Every label people read is English.', reason: 'Copy rules moved.' };
  const changing = agent((prompt) => (isSecond(prompt) ? AGREE : prompt.includes('Your last answer was not taken') ? { ask: {
    question: 'May I narrow the principle to product labels?', found: 'Help articles ship translated copies now.', why: 'Translated help is allowed.',
    answers: [{ label: 'Narrow it', description: 'Labels only.' }, { label: 'Leave it', description: 'As written.' }],
  } } : { verdict: 'amend', reason: 'Help articles are translated now.', summary: 'Every product label is English.',
    evidence: [{ path: 'src/queue.ts', quote: 'export function queueMerge(sessionId: string) {' }] }));
  const found = await researchWikiChallenge(challenge(principle), snapshot(), [], changing.ask);
  assert.match(changing.prompts[0]!, /This entry is a principle, the owner's own rule/u);
  assert.match(changing.prompts[1]!, /a principle's wording changes only after you ask the owner/u);
  assert.equal(found.question!.text, 'May I narrow the principle to product labels?');

  const keeping = agent((prompt) => (isSecond(prompt) ? AGREE : { verdict: 'keep', reason: 'src/queue.ts is unaffected.',
    evidence: [{ path: 'src/queue.ts', quote: 'export function queueMerge(sessionId: string) {' }] }));
  assert.equal((await researchWikiChallenge(challenge(principle), snapshot(), [], keeping.ask)).verdict, 'keep');
});

test('an amend that changes nothing is a keep, and an amend gives only what differs', async () => {
  const same = agent((prompt) => (isSecond(prompt) ? AGREE : { verdict: 'amend', reason: 'It still holds.', summary: 'queueMerge throws a conflict while the turn is active.',
    title: 'queueMerge refuses a running turn', evidence: [{ path: 'src/queue.ts', quote: 'export function queueMerge(sessionId: string) {' }] }));
  const kept = await researchWikiChallenge(challenge(), snapshot(), [], same.ask);
  assert.equal(kept.verdict, 'keep');
  assert.equal(kept.changes, undefined);

  const titled = agent((prompt) => (isSecond(prompt) ? AGREE : { verdict: 'amend', reason: 'It queues at once now.', title: 'queueMerge queues beside a running turn',
    summary: 'queueMerge throws a conflict while the turn is active.', fields: { ...PITFALL, fix: 'Nothing: it queues.' },
    evidence: [{ path: 'src/queue.ts', quote: 'return mergeQueue.push({ sessionId, besideTurn: true });' }] }));
  const amended = await researchWikiChallenge(challenge(), snapshot(), [], titled.ask);
  assert.deepEqual(amended.changes, { title: 'queueMerge queues beside a running turn', fields: { fix: 'Nothing: it queues.' } });
});

test('an amend must be one the entry\'s kind takes: a decision is never rewritten, and new text has its kind\'s shape', async () => {
  const quote = { path: 'src/queue.ts', quote: 'return mergeQueue.push({ sessionId, besideTurn: true });' };
  const rewriting = agent((prompt) => (isSecond(prompt) ? AGREE : prompt.includes('Your last answer was not taken')
    ? { verdict: 'retire', reason: 'It queues beside a running turn now.', evidence: [quote] }
    : { verdict: 'amend', reason: 'It queues now.', summary: 'Merges queue beside a running turn.', evidence: [quote] }));
  const decision = await researchWikiChallenge(challenge({ kind: 'decision' }), snapshot(), [], rewriting.ask);
  assert.match(rewriting.prompts[0]!, /This entry's words are never rewritten: keep it/u, 'told up front');
  assert.match(rewriting.prompts[1]!, /Your last answer was not taken: this entry's words are never rewritten: keep it or retire it/u);
  assert.equal(decision.verdict, 'retire');

  const shapeless = agent((prompt) => (isSecond(prompt) ? AGREE : prompt.includes('Your last answer was not taken')
    ? { verdict: 'amend', reason: 'It queues now.', fields: { fix: 'Nothing: it queues.' }, evidence: [quote] }
    : { verdict: 'amend', reason: 'It queues now.', fields: { severity: 'low' }, evidence: [quote] }));
  const pitfall = await researchWikiChallenge(challenge(), snapshot(), [], shapeless.ask);
  assert.doesNotMatch(shapeless.prompts[0]!, /never rewritten/u);
  assert.match(shapeless.prompts[1]!, /the new text does not have the shape a pitfall takes: changes\.fields\.severity/u);
  assert.deepEqual([pitfall.verdict, pitfall.changes], ['amend', { fields: { fix: 'Nothing: it queues.' } }]);
});

test('the staleness sweep investigates the same way, with nobody to ask', async () => {
  const model = agent((prompt) => (isSecond(prompt) ? AGREE : prompt.includes('Your last answer was not taken')
    ? { verdict: 'amend', reason: 'It queues at once now.', summary: 'queueMerge queues a merge at once, beside a running turn.',
      evidence: [{ path: 'src/queue.ts', quote: 'return mergeQueue.push({ sessionId, besideTurn: true });' }] }
    : { ask: QUESTION }));
  const swept = await researchWikiStaleness({ id: 'entry-1', kind: 'pitfall', title: 'queueMerge refuses a running turn',
    summary: 'queueMerge throws a conflict while the turn is active.', fields: PITFALL, anchors: [{ type: 'path', path: 'src/queue.ts' }],
    currentRevision: 1, baseRef: PARENT, modifiedPaths: ['src/queue.ts'] }, snapshot(), [], model.ask);
  assert.ok(!model.prompts[0]!.includes('When only the owner can settle it'));
  assert.match(model.prompts[1]!, /there is nobody to ask here/u);
  assert.equal(swept.verdict, 'amend');
  assert.match(JSON.stringify(partsOf(model.prompts[0]!).material), /wait for the current turn to finish/u, 'what changed since the last check');
});

test('a look reads a file whole, a range, a directory, an earlier commit, a search, a history and a commit', async () => {
  const repo = new ChallengeRepo(snapshot());
  const about = { terms: termsOf('staleAfterSeconds'), base: PARENT, missingAt: null, anchored: ['src/queue.ts'] };
  const shown: ShownText[] = [];
  const whole = await lookAt(repo, { read: 'src/queue.ts' }, about, 12_000, shown);
  assert.match(whole.text, /^src\/queue.ts: 6 lines\n/u);
  assert.equal(whole.path, 'src/queue.ts');
  const long = await lookAt(repo, { read: 'src/long.ts' }, about, 2_000, shown);
  assert.ok(long.text.length <= 2_000);
  assert.match(long.text, /staleAfterSeconds = 90/u, 'a long file is shown where it mentions the entry');
  assert.match((await lookAt(repo, { read: 'src/long.ts', lines: '3-4' }, about, 2_000, shown)).text, /@@ line 3\nconst filler2 = 2;\nconst filler3 = 3;$/u);
  assert.match((await lookAt(repo, { read: 'src/web/src' }, about, 2_000, shown)).text, /is a directory with 2 entries: components\/, lib\//u);
  assert.match((await lookAt(repo, { read: 'src/queue.ts', at: PARENT.slice(0, 10) }, about, 2_000, shown)).text, /as it was at b2b2b2b2b2b2.*\n[\s\S]*wait for the current turn/u);
  const gone = await lookAt(repo, { read: 'src/pages/LegacyPanel.tsx' }, about, 2_000, shown);
  assert.match(gone.text, /is not in the repository at a1a1a1a1a1a1\. Ask for its history/u);
  assert.match((await lookAt(repo, { search: 'providername' }, about, 2_000, shown)).text, /providerNameOn\(\) in src\/web\/src\/lib\/sessionProviderChoices\.ts/u);
  const history = await lookAt(repo, { history: 'src/pages/LegacyPanel.tsx' }, about, 4_000, shown);
  assert.match(history.text, /src\/pages\/LegacyPanel.tsx is gone\. Last seen at c3c3c3c3c3c3; taken out by a1a1a1a1a1a1/u);
  assert.match(history.text, /waitForSlowServer\(30\)/u);
  assert.match((await lookAt(repo, { history: 'src/queue.ts' }, about, 4_000, shown)).text, /^What changed in src\/queue.ts since b2b2b2b2b2b2[\s\S]*^- .*wait for the current turn/mu);
  const commit = await lookAt(repo, { commit: FIX.slice(0, 9) }, about, 4_000, shown);
  assert.match(commit.text, /^Commit c3c3c3c3c3c3 changed 1 file\(s\): M src\/queue.ts/u);
  assert.match((await lookAt(repo, { commit: 'fd457e8d7' }, about, 4_000, shown)).text, /no commit fd457e8d7/u);
  assert.ok(shown.some((one) => one.path === 'src/pages/LegacyPanel.tsx' && one.kind === 'before'), 'what a gone file said can be quoted');
});

test('the evidence an investigation starts from stays within its bound', async () => {
  const big = Array.from({ length: 4_000 }, (_, i) => `"line ${i}" \\ about staleAfterSeconds and "more" of it`).join('\n');
  const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/big${i}.ts`, big]));
  const model = agent(() => 'no answer');
  await researchWikiChallenge(challenge({ anchors: Object.keys(files).map((path) => ({ path, state: 'verified' as const })), reason: 'Check staleAfterSeconds.' }), snapshot({
    paths: new Map(Object.keys(files).map((path) => [path, null])), files: async (paths) => Object.fromEntries(paths.map((path) => [path, files[path] ?? null])),
  }), [], model.ask);
  assert.ok(JSON.stringify(partsOf(model.prompts[0]!).material.evidence).length <= WIKI_CHALLENGE_TRIAGE.evidenceMaxChars);

  const view = excerpt(TREES[HEAD]!['src/long.ts']!, termsOf('staleAfterSeconds is 90'), 1_000);
  assert.ok(view.length <= 1_000);
  assert.match(view, /staleAfterSeconds = 90/u, 'line 901, far past where files used to be cut');
});

/**
 * The TanStack case (production, method 4): a pitfall about how a library behaves, anchored to a file that was taken out,
 * retired only because the file was. Every anchored path is gone here.
 */
const LIBRARY = {
  title: 'TanStack mutationFn gets the mutation context as its second argument',
  summary: 'useMutation calls mutationFn(variables, context): an API function that takes an optional second parameter receives the context.',
  reason: `Anchor re-verification on the repository's default branch at ${HEAD}: path src/pages/LegacyPanel.tsx is missing.`,
  anchors: [{ path: 'src/pages/LegacyPanel.tsx', state: 'missing' as const }],
};
const LEGACY_LINE = 'export function LegacyPanel() { return waitForSlowServer(30); }';
const GONE_RETIRE = { verdict: 'retire', reason: 'The file this pitfall was anchored to, src/pages/LegacyPanel.tsx, was removed.',
  evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: LEGACY_LINE }] };
const GROUNDS = 'A missing file is not grounds by itself, nor is a function, a name or an example it mentions that is gone.';

test('a retire whose only grounds are that its anchored file is gone is asked once more in the same round, and ends as keep or amend (the TanStack case)', async () => {
  for (const mended of [
    { verdict: 'keep', reason: 'The pitfall is about TanStack Query, which still passes the context; only its file reference went stale.',
      evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: LEGACY_LINE }] },
    { verdict: 'amend', reason: 'The library still behaves so; the example file is gone, so the summary no longer leans on it.',
      summary: 'TanStack Query calls mutationFn(variables, context): pass an API function that takes an optional second parameter through a wrapper.', evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: LEGACY_LINE }] },
  ]) {
    const model = agent((prompt) => (isSecond(prompt) ? AGREE : prompt.includes(GROUNDS) ? mended : GONE_RETIRE));
    const found = await researchWikiChallenge(challenge(LIBRARY), snapshot(), [], model.ask);
    assert.equal(found.verdict, mended.verdict, found.rationale);
    assert.equal(found.failed, undefined);
    assert.equal(found.rounds, 1, 'the re-ask is in the same round');
    assert.equal(model.prompts.length, 3, 'the retire, the one re-ask, the second reading');
    const reask = model.prompts[1]!;
    assert.deepEqual(partsOf(reask), partsOf(model.prompts[0]!), 'the round\'s own prompt, with the answer after it');
    assert.match(reask, /Your answer was:\n<<<\n[^]*"verdict":"retire"[^]*\n>>>\nIt retires the entry, but every file the entry is anchored to is gone and nothing you quoted from a file that is there now shows that what it says is no longer so\. A missing file is not grounds by itself, nor is a function, a name or an example it mentions that is gone\. Without them, is what the entry says about a library, a tool, a language, a data shape or a convention of the code still true\? When the entry states a general rule [^]* If it still holds, keep it \(its stale reference is repaired\) or amend it/u);
    assert.match(reask, /Reply now with only the JSON object, nothing before or after it: a look/u, 'not the last round: it may still look');
    assert.ok(!model.prompts.some((prompt) => prompt.includes('Your last answer was not taken')), 'not counted as an answer not taken');
  }

  // Asked once: a retire it holds to after the re-ask is taken like any answer.
  const firm = agent((prompt) => (isSecond(prompt) ? AGREE : GONE_RETIRE));
  const held = await researchWikiChallenge(challenge(LIBRARY), snapshot(), [], firm.ask);
  assert.equal(held.verdict, 'retire');
  assert.equal(firm.prompts.filter((prompt) => prompt.includes(GROUNDS)).length, 1, 'one re-ask in an investigation');
});

test('a search for a library\'s API word that finds no path and no declared name is no exemption: the retire is still re-asked (the TanStack case)', async () => {
  const model = agent((prompt) => {
    if (isSecond(prompt)) return AGREE;
    if (prompt.includes(GROUNDS)) {
      return { verdict: 'keep', reason: 'mutationFn is TanStack Query\'s own option, not a name of this repository: a search cannot find it, '
        + 'and the library still passes the context. Only the file reference was stale.', evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: LEGACY_LINE }] };
    }
    if (!partsOf(prompt).state.looks) return { look: [{ search: 'mutationFn' }], why: 'Does anything still use mutationFn?' };
    return { verdict: 'retire', reason: 'src/pages/LegacyPanel.tsx was removed, and no path or declared name has mutationFn any more.',
      evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: LEGACY_LINE }] };
  });
  const found = await researchWikiChallenge(challenge(LIBRARY), snapshot(), [], model.ask);
  assert.match(String((partsOf(model.prompts[1]!).state.looks as Array<{ result: string }>)[0]!.result),
    /^Paths with "mutationFn": none\nDeclared names with "mutationFn": none\n/u, 'the search found nothing');
  assert.equal(model.prompts.filter((prompt) => prompt.includes(GROUNDS)).length, 1, 'the retire was re-asked all the same');
  assert.equal(found.verdict, 'keep', found.rationale);
  assert.equal(found.rounds, 2, 'a round of looks, then the conclusion, its re-ask in the same round');
});

test('a retire that shows the thing itself is gone stands: after a search with nothing left it holds through its one re-ask, and a quote from a file that is there needs none', async () => {
  const FEATURE = { ...LIBRARY, title: 'The legacy panel waits 30 seconds for a slow server',
    summary: 'LegacyPanel calls waitForSlowServer(30), so the terminal credential page hangs for half a minute.' };
  const searched = agent((prompt) => {
    if (isSecond(prompt)) return AGREE;
    if (!partsOf(prompt).state.looks) return { look: [{ search: 'LegacyPanel' }, { search: 'waitForSlowServer' }], why: 'Is anything of it left?' };
    return { verdict: 'retire', reason: 'The terminal credential feature was removed with src/pages/LegacyPanel.tsx; no references remain: '
      + 'neither LegacyPanel nor waitForSlowServer is a path or a declared name now.', evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: LEGACY_LINE }] };
  });
  const gone = await researchWikiChallenge(challenge(FEATURE), snapshot(), [], searched.ask);
  assert.equal(gone.verdict, 'retire', gone.rationale);
  assert.match(String((partsOf(searched.prompts[1]!).state.looks as Array<{ result: string }>)[0]!.result), /^Paths with "LegacyPanel": none\nDeclared names with "LegacyPanel": none\n/u);
  assert.equal(searched.prompts.filter((prompt) => prompt.includes(GROUNDS)).length, 1, 'an empty search exempts nothing: one re-ask');
  assert.equal(searched.prompts.length, 4, 'a round of looks, the conclusion, its re-ask, the second reading');
  assert.equal(gone.rounds, 2);

  const replaced = agent((prompt) => (isSecond(prompt) ? AGREE : partsOf(prompt).state.looks
    ? { verdict: 'retire', reason: 'The legacy panel was replaced: src/queue.ts queues the work at once instead of waiting for the server.',
      evidence: [{ path: 'src/queue.ts', quote: 'A merge is queued at once, whether or not the turn of its session is over.' }] }
    : { look: [{ read: 'src/queue.ts' }] }));
  const shown = await researchWikiChallenge(challenge(FEATURE), snapshot(), [], replaced.ask);
  assert.equal(shown.verdict, 'retire', shown.rationale);
  assert.ok(!replaced.prompts.some((prompt) => prompt.includes(GROUNDS)), 'a quote from a file that is there now is more than a missing file');

  // A principle's retire is the owner's question already: it is not asked about its grounds.
  const principle = agent((prompt) => (isSecond(prompt) ? AGREE : GONE_RETIRE));
  await researchWikiChallenge(challenge({ ...LIBRARY, kind: 'principle' }), snapshot(), [], principle.ask);
  assert.ok(!principle.prompts.some((prompt) => prompt.includes(GROUNDS)));
});

test('on the last round the re-ask about a retire\'s grounds takes no look and forces a decision', async () => {
  const model = agent((prompt) => {
    if (isSecond(prompt)) return AGREE;
    if (prompt.includes(GROUNDS)) {
      return { verdict: 'keep', reason: 'TanStack Query still passes the context as the second argument; only the file reference was stale.',
        evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: LEGACY_LINE }] };
    }
    return partsOf(prompt).state.roundsLeft === 1 ? GONE_RETIRE : { look: [{ history: 'src/pages/LegacyPanel.tsx' }] };
  });
  const found = await researchWikiChallenge(challenge(LIBRARY), snapshot(), [], model.ask);
  assert.equal(found.verdict, 'keep', found.rationale);
  assert.equal(found.rounds, WIKI_CHALLENGE_TRIAGE.roundsMax);
  const reasks = model.prompts.filter((prompt) => prompt.includes(GROUNDS));
  assert.equal(reasks.length, 1);
  assert.match(reasks[0]!, /This is your last round: decide now from what you have\./u, 'it is the last round\'s own prompt');
  assert.match(reasks[0]!, /show it: quote the file that replaced it, or search for it and find no remaining use\. A retire needs all of what the entry says to be gone: when only part of it is \(one of several things it lists, one case of its rule\), amend it to drop that part and keep the rest\. This is your last round and no look is taken: decide now from what you have\. Reply now with only the JSON object, nothing before or after it: a question \(\{"ask": \{\.\.\.\}\}\) or a verdict/u);
  assert.doesNotMatch(reasks[0]!, /a look \(\{"look"/u, 'a look is not among what it may answer with');
  assert.ok(!model.prompts.some((prompt) => prompt.includes('Your last answer was not taken')));
});

/**
 * The fixtures case (production, method 5): a general testing lesson, anchored to a spec file that was deleted, retired because the
 * file was, and held to after its re-ask; the second reader agreed. The second reading now carries the same principle.
 */
const FIXTURES = {
  title: 'Adding recovery methods breaks stub-based test fixtures',
  summary: 'When adding new service methods, test fixtures using stubs must include the new method to avoid errors during execution.',
  reason: `Anchor re-verification on the repository's default branch at ${HEAD}: path src/pages/LegacyPanel.tsx is missing.`,
  anchors: [{ path: 'src/pages/LegacyPanel.tsx', state: 'missing' as const }],
};
const FIXTURES_RETIRE = { verdict: 'retire', reason: 'The sole anchor, src/pages/LegacyPanel.tsx, was deleted. With no surviving file '
  + 'demonstrating the failure, the entry no longer describes something in the repository.', evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: LEGACY_LINE }] };
const READER_RULE = 'So object to a retire whose only grounds are that its files, its example or a name it mentions are gone, unless it shows the thing itself is gone or replaced';

/** A second reader that follows what it is told: it objects to a retire whose reason shows only files gone, when told to. */
function reader(prompt: string): unknown {
  const { conclusion } = JSON.parse(prompt.split('\n\n')[2]!) as { conclusion: { verdict: string; reason: string } };
  if (prompt.includes(READER_RULE) && conclusion.verdict === 'retire' && !/no references remain|no remaining use|replaced/u.test(conclusion.reason)) {
    return { agree: false, objection: 'Only the file is gone: nothing shows that stubbed fixtures no longer need the new method.' };
  }
  return AGREE;
}

test('the second reader is told a missing file is no grounds to retire, objects to a gone-only retire the agent held to after its re-ask, and the agent ends keep or amend (the fixtures case)', async () => {
  for (const mended of [
    { verdict: 'keep', reason: 'Stubbed fixtures still fail on a method they lack; only the anchored file is gone, and its reference is repaired.',
      evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: LEGACY_LINE }] },
    { verdict: 'amend', reason: 'The lesson about stubbed fixtures still holds; the summary no longer leans on the deleted spec.',
      summary: 'A test fixture that stubs a service must stub every method the code under test calls, new ones included.', evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: LEGACY_LINE }] },
  ]) {
    const model = agent((prompt) => (isSecond(prompt) ? reader(prompt) : partsOf(prompt).state.objection ? mended : FIXTURES_RETIRE));
    const found = await researchWikiChallenge(challenge(FIXTURES), snapshot(), [], model.ask);
    assert.equal(model.prompts.filter((prompt) => prompt.includes(GROUNDS)).length, 1, 'the retire was re-asked once, and held to');
    const seconds = model.prompts.filter(isSecond);
    assert.equal(seconds.length, 1, 'one second reading: it can object, not overrule');
    assert.ok(seconds[0]!.endsWith('Answer with one JSON object and nothing else: {"agree": true} or {"agree": false, "objection": "<what is wrong or not shown, in one or two sentences>"}.'));
    assert.match(seconds[0]!, /That the entry's files, its example, a function or name it mentions, or the bug it came from are gone does not make it untrue: a convention the code still follows, or a lesson about how a language, a tool, a library, the data or the tests behave, is worth keeping without them\. When the entry states a general rule [^]* So object to a retire whose only grounds are that its files, its example or a name it mentions are gone, unless it shows the thing itself is gone or replaced, such as a removed feature with no remaining use or the file that replaced it\./u);
    assert.ok(seconds[0]!.includes(GENERAL_RULE), 'the second reader is told what to do with a general rule');
    assert.match(seconds[0]!, /"conclusion":\{"verdict":"retire"/u, 'it read the retire the agent held to');
    assert.equal(found.verdict, mended.verdict, found.rationale);
    assert.equal(found.failed, undefined);
    assert.match(found.objection!, /Only the file is gone/u);
    assert.match(model.prompts.at(-1)!, /"objection":"Only the file is gone/u, 'the objection went back to the agent');
  }
});

test('the second reader agrees to a retire that shows the feature itself is gone, and the retire stands (the terminal credential case)', async () => {
  const FEATURE = { ...LIBRARY, title: 'The legacy panel waits 30 seconds for a slow server',
    summary: 'LegacyPanel calls waitForSlowServer(30), so the terminal credential page hangs for half a minute.' };
  const model = agent((prompt) => {
    if (isSecond(prompt)) return reader(prompt);
    if (!partsOf(prompt).state.looks) return { look: [{ search: 'LegacyPanel' }, { search: 'waitForSlowServer' }], why: 'Is anything of it left?' };
    return { verdict: 'retire', reason: 'The terminal credential feature was removed with src/pages/LegacyPanel.tsx; no references remain: '
      + 'neither LegacyPanel nor waitForSlowServer is a path or a declared name now.', evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: LEGACY_LINE }] };
  });
  const found = await researchWikiChallenge(challenge(FEATURE), snapshot(), [], model.ask);
  const seconds = model.prompts.filter(isSecond);
  assert.equal(seconds.length, 1);
  assert.ok(seconds[0]!.includes(READER_RULE), 'it was told the same principle');
  assert.equal(found.verdict, 'retire', found.rationale);
  assert.equal(found.objection, undefined, 'the second reader agreed');
  assert.equal(found.failed, undefined);
});

/**
 * The writePause case (production, 2026-12-17, the staleness sweep on method 6): a pitfall that a ternary retry label fails the
 * operation-label census, anchored to a file that is still there and was modified; only the function it names (writePause) is
 * gone. The retire quoted nothing from a file that is there now, yet no re-ask came, since its anchor was not gone; the census
 * spec still asserted the rule.
 */
const GENERAL_RULE = 'When the entry states a general rule (a convention, a test or a census that enforces something, how a tool, a '
  + 'library or a language behaves), find where that rule is enforced or followed today before retiring it: search for and read the '
  + 'census, spec or check that asserts it, or code that follows it. A retire stands only when the rule itself no longer holds or nothing '
  + 'enforces or follows it anymore, shown by a quote or a search; that the function, file or example it mentions is gone is not enough.';
const PAUSE_BEFORE = [
  'export class SessionPause {',
  '  async writePause(id: string, retry: boolean) {',
  "    return this.db.transaction(retry ? 'pause.retry' : 'pause.write', () => this.write(id));",
  '  }',
  '}',
].join('\n');
const PAUSE_NOW = [
  'export class SessionPause {',
  '  async pause(id: string) {',
  "    return this.db.transaction('pause.write', () => this.write(id));",
  '  }',
  '}',
].join('\n');
const CENSUS_LINE = "test('every operation label in the tree is a constant, so none can carry an id', () => {";
const CENSUS = [
  // Split so watchdog-coordinator-removal.spec's scan for dangling relative imports does not read this fixture as one.
  "import { operationLabels } from " + "'./db-conflict-metrics';",
  '',
  CENSUS_LINE,
  '  for (const label of operationLabels()) assert.match(label.source, /^\'[a-z.]+\'$/u);',
  '});',
].join('\n');
const PAUSE_TREES: Record<string, Record<string, string>> = {
  [HEAD]: { 'src/sessions/session-pause.ts': PAUSE_NOW, 'src/common/db-conflict-metrics.spec.ts': CENSUS },
  [PARENT]: { 'src/sessions/session-pause.ts': PAUSE_BEFORE, 'src/common/db-conflict-metrics.spec.ts': CENSUS },
};

/** A repository of two commits, HEAD and PARENT, with the files of each and the names HEAD declares. */
function treeSnapshot(trees: Record<string, Record<string, string>>, symbols: Record<string, string[]>): ChallengeSnapshot {
  const diff = async (from: string, to = HEAD): Promise<RepoChange[]> => {
    const [a, b] = [trees[from]!, trees[to]!];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((path) => a[path] !== b[path])
      .map((path) => ({ path, from: null, status: a[path] === undefined ? 'A' : b[path] === undefined ? 'D' : 'M' }));
  };
  const files = async (paths: string[], sha = HEAD) => Object.fromEntries(paths.map((path) => [path, trees[sha]?.[path] ?? null]));
  return challengeSnapshotOf(HEAD, 'git', { files: Object.keys(trees[HEAD]!).map((path) => ({ path })), commits: [HEAD, PARENT], symbols },
    { diff, files });
}

const pauseSnapshot = () => treeSnapshot(PAUSE_TREES,
  { 'src/sessions/session-pause.ts': ['SessionPause', 'pause()'], 'src/common/db-conflict-metrics.spec.ts': [] });

const LABEL_ENTRY = {
  id: 'entry-pause', kind: 'pitfall', title: '重试标签须为字面量，三元表达式会挂操作标签普查',
  summary: 'writePause 里用三元表达式当重试标签会挂掉操作标签普查单测，需拆成带字面标签的独立事务。',
  fields: { trigger: { paths: ['src/sessions/session-pause.ts'], commands: [] }, symptom: 'The operation label census fails.',
    cause: 'A ternary is not a literal label.', fix: 'Split it into transactions with literal labels.' },
  anchors: [{ type: 'path', path: 'src/sessions/session-pause.ts' }], currentRevision: 2, baseRef: PARENT,
  modifiedPaths: ['src/sessions/session-pause.ts'],
};
/** The production retire: the function is gone, a search finds nothing, and its one quote is a line the change took out. */
const PAUSE_RETIRE = { verdict: 'retire', reason: 'The writePause method the entry is built around no longer exists anywhere in the repository '
  + '(a search for "writePause" returns no paths or declared names at the current ref), so the specific pitfall it records has no live code.',
  evidence: [{ path: 'src/sessions/session-pause.ts', quote: "return this.db.transaction(retry ? 'pause.retry' : 'pause.write', () => this.write(id));" }] };

test('a retire no file that is there now backs is re-asked though its anchor is there, and with the census spec read it ends keep or amend (the writePause case)', async () => {
  for (const mended of [
    { verdict: 'keep', reason: 'The census in src/common/db-conflict-metrics.spec.ts still asserts every operation label is a literal; only writePause went.',
      evidence: [{ path: 'src/common/db-conflict-metrics.spec.ts', quote: CENSUS_LINE }] },
    { verdict: 'amend', reason: 'The census still asserts literal labels; the summary no longer names writePause, which is gone.',
      summary: '用三元表达式当重试标签会挂掉操作标签普查单测（db-conflict-metrics.spec.ts），需拆成带字面标签的独立事务。',
      evidence: [{ path: 'src/common/db-conflict-metrics.spec.ts', quote: CENSUS_LINE }] },
  ]) {
    const model = agent((prompt) => {
      if (isSecond(prompt)) return reader(prompt);
      if (prompt.includes(GROUNDS)) return { look: [{ read: 'src/common/db-conflict-metrics.spec.ts' }], why: 'Where is the label rule enforced today?' };
      const looks = (partsOf(prompt).state.looks ?? []) as Array<{ look: Record<string, string> }>;
      if (looks.some(({ look }) => look.read === 'src/common/db-conflict-metrics.spec.ts')) return mended;
      if (looks.length > 0) return PAUSE_RETIRE;
      return { look: [{ search: 'writePause' }], why: 'Is writePause still there?' };
    });
    const found = await researchWikiStaleness(LABEL_ENTRY, pauseSnapshot(), [], model.ask);
    assert.match(String((partsOf(model.prompts[1]!).state.looks as Array<{ result: string }>)[0]!.result),
      /^Paths with "writePause": none\nDeclared names with "writePause": none\n/u, 'the search found nothing');
    const reasks = model.prompts.filter((prompt) => prompt.includes(GROUNDS));
    assert.equal(reasks.length, 1, 'the retire was re-asked though its anchored file is there');
    assert.match(reasks[0]!, /It retires the entry, but nothing you quoted from a file that is there now shows that what it says is no longer so\./u,
      'not told every anchored file is gone: one is there');
    assert.ok(reasks[0]!.includes(GENERAL_RULE), 'told to look for where the rule is enforced today');
    assert.equal(found.verdict, mended.verdict, found.rationale);
    assert.equal(found.failed, undefined);
    assert.deepEqual(found.evidence.map(({ path }) => path), ['src/common/db-conflict-metrics.spec.ts']);
    assert.ok(found.read.includes('src/common/db-conflict-metrics.spec.ts'), 'the census spec was read as a look');
    const seconds = model.prompts.filter(isSecond);
    assert.equal(seconds.length, 1);
    assert.ok(seconds[0]!.includes(GENERAL_RULE), 'the second reader is told the same');
  }
});

test('a feature-gone retire still ends retire under the wider guard, with its anchor gone or with one that is there (the terminal credential case)', async () => {
  const FEATURE = { ...LIBRARY, title: 'The legacy panel waits 30 seconds for a slow server',
    summary: 'LegacyPanel calls waitForSlowServer(30), so the terminal credential page hangs for half a minute.' };
  for (const anchors of [LIBRARY.anchors, [{ path: 'src/queue.ts', state: 'verified' as const }, ...LIBRARY.anchors]]) {
    const model = agent((prompt) => {
      if (isSecond(prompt)) return reader(prompt);
      if (!partsOf(prompt).state.looks) return { look: [{ search: 'LegacyPanel' }, { search: 'waitForSlowServer' }], why: 'Is anything of it left?' };
      return { verdict: 'retire', reason: 'The terminal credential feature was removed with src/pages/LegacyPanel.tsx; no references remain: '
        + 'neither LegacyPanel nor waitForSlowServer is a path or a declared name now.', evidence: [{ path: 'src/pages/LegacyPanel.tsx', quote: LEGACY_LINE }] };
    });
    const found = await researchWikiChallenge(challenge({ ...FEATURE, anchors }), snapshot(), [], model.ask);
    assert.equal(model.prompts.filter((prompt) => prompt.includes(GROUNDS)).length, 1, 'one re-ask, held to');
    assert.equal(found.verdict, 'retire', found.rationale);
    assert.equal(found.objection, undefined, 'the second reader agreed');
    assert.equal(found.failed, undefined);
  }
});

test('a staleness-sweep candidate goes through the same guard: an unbacked retire is re-asked once and held to, a backed one is not', async () => {
  const held = agent((prompt) => (isSecond(prompt) ? AGREE : PAUSE_RETIRE));
  const swept = await researchWikiStaleness(LABEL_ENTRY, pauseSnapshot(), [], held.ask);
  assert.equal(held.prompts.filter((prompt) => prompt.includes(GROUNDS)).length, 1, 'the staleness sweep re-asks as triage does');
  assert.match(held.prompts[1]!, /Your answer was:\n<<<\n[^]*"verdict":"retire"[^]*\n>>>\nIt retires the entry, but nothing you quoted/u);
  assert.ok(!held.prompts.some((prompt) => prompt.includes('Your last answer was not taken')), 'not counted as an answer not taken');
  assert.equal(swept.verdict, 'retire', 'a retire held to after the one re-ask is taken');
  assert.ok(held.prompts.filter(isSecond)[0]!.includes(GENERAL_RULE));

  const backed = agent((prompt) => (isSecond(prompt) ? AGREE : { verdict: 'retire', reason: 'pause() uses a literal label now.',
    evidence: [{ path: 'src/sessions/session-pause.ts', quote: "return this.db.transaction('pause.write', () => this.write(id));" }] }));
  await researchWikiStaleness(LABEL_ENTRY, pauseSnapshot(), [], backed.ask);
  assert.ok(!backed.prompts.some((prompt) => prompt.includes(GROUNDS)), 'a quote from a file that is there now needs no re-ask');
});

/**
 * The six registries case (production, method 6, 2026-12-17): a convention that a new API route or DB write is classified in six
 * registries, retired because one of them (terminal credentials) was removed, while the other five still apply. Only part of it
 * was gone: the right verdict was an amend that drops the one and says five.
 */
const REGISTRIES = ['apiReferenceGuard', 'tenantIsolation', 'runnerIsolationFields', 'dbWriteInventory', 'migrationPins'];
const REGISTRY_TREES: Record<string, Record<string, string>> = {
  [HEAD]: { 'src/common/registries.ts': `/** Where a new route or DB write is classified. */\nexport const REGISTRIES = [${REGISTRIES.map((one) => `'${one}'`).join(', ')}];\n` },
  [PARENT]: { 'src/common/registries.ts': `/** Where a new route or DB write is classified. */\nexport const REGISTRIES = [${[...REGISTRIES.slice(0, 3), 'terminalCredentials', ...REGISTRIES.slice(3)].map((one) => `'${one}'`).join(', ')}];\n` },
};
const FIVE_LINE = `export const REGISTRIES = [${REGISTRIES.map((one) => `'${one}'`).join(', ')}];`;
const SIX_ENTRY = {
  id: 'entry-registries', kind: 'convention', title: 'New API routes and DB writes must be added to six registries',
  summary: 'A new API route or DB write is classified in the API-reference guard, tenant isolation, runner isolation fields, terminal '
    + 'credentials, the DB write inventory and the migration-pin test.',
  fields: { rule: 'Classify a new API route or DB write in all six registries.', scope: ['src/common/registries.ts'] },
  anchors: [{ type: 'path', path: 'src/common/registries.ts' }], currentRevision: 4, baseRef: PARENT, modifiedPaths: ['src/common/registries.ts'],
};
const FIVE = { verdict: 'amend', reason: 'Only the terminal-credentials registry was removed; src/common/registries.ts still lists the other five.',
  title: 'New API routes and DB writes must be added to five registries',
  summary: 'A new API route or DB write is classified in the API-reference guard, tenant isolation, runner isolation fields, the DB write '
    + 'inventory and the migration-pin test.',
  fields: { rule: 'Classify a new API route or DB write in all five registries.' },
  evidence: [{ path: 'src/common/registries.ts', quote: FIVE_LINE }] };
const PART_RULE = 'A retire needs all of what the entry says to be gone';

test('a rule of six things with one of them gone ends as an amend that drops it, after a re-ask or the second reader\'s objection (the six registries case)', async () => {
  // The retire quotes only the line the change took out: it is re-asked, told a retire needs all of it gone, and amends.
  const reasked = agent((prompt) => (isSecond(prompt) ? AGREE : prompt.includes(GROUNDS) ? FIVE
    : { verdict: 'retire', reason: 'The terminal-credentials registry was removed, so the six-registry rule no longer holds.',
      evidence: [{ path: 'src/common/registries.ts', quote: "'runnerIsolationFields', 'terminalCredentials', 'dbWriteInventory'" }] }));
  const amended = await researchWikiStaleness(SIX_ENTRY, treeSnapshot(REGISTRY_TREES, { 'src/common/registries.ts': ['REGISTRIES'] }), [], reasked.ask);
  assert.ok(reasked.prompts[0]!.includes(`Retire: what it says is no longer so or no longer exists, and no amend would leave something worth keeping. ${PART_RULE}: when only part of it is (one of several things it lists, one case of its rule), amend it to drop that part and keep the rest.`),
    'the task says up front that a retire needs all of it gone');
  const reasks = reasked.prompts.filter((prompt) => prompt.includes(GROUNDS));
  assert.equal(reasks.length, 1);
  assert.match(reasks[0]!, /A retire needs all of what the entry says to be gone: when only part of it is \(one of several things it lists, one case of its rule\), amend it to drop that part and keep the rest\. Reply now/u);
  assert.equal(amended.verdict, 'amend', amended.rationale);
  assert.deepEqual(amended.changes, { title: FIVE.title, summary: FIVE.summary, fields: FIVE.fields });

  // The retire quotes a file that is there now, so it is not re-asked: the second reader objects, and the agent amends.
  const objected = agent((prompt) => {
    if (isSecond(prompt)) {
      const { conclusion } = JSON.parse(prompt.split('\n\n')[2]!) as { conclusion: { verdict: string } };
      return prompt.includes(`${PART_RULE}: object to a retire when only part of it is`) && conclusion.verdict === 'retire'
        ? { agree: false, objection: 'Only the terminal-credentials registry is gone; the other five still apply: drop it and say five.' } : AGREE;
    }
    return partsOf(prompt).state.objection ? FIVE : { verdict: 'retire', reason: 'src/common/registries.ts lists five registries now, not six.',
      evidence: [{ path: 'src/common/registries.ts', quote: FIVE_LINE }] };
  });
  const found = await researchWikiStaleness(SIX_ENTRY, treeSnapshot(REGISTRY_TREES, { 'src/common/registries.ts': ['REGISTRIES'] }), [], objected.ask);
  assert.ok(!objected.prompts.some((prompt) => prompt.includes(GROUNDS)), 'a quote from a file that is there now: no re-ask');
  assert.equal(objected.prompts.filter(isSecond).length, 1);
  assert.equal(found.verdict, 'amend', found.rationale);
  assert.match(found.objection!, /the other five still apply/u);
  assert.equal(found.changes?.title, FIVE.title);
});

/**
 * Method 8: research reads what files say. Production (method 7, 2026-12-17) retired three entries whose rule still held,
 * each on a search for paths and declared names that could not see inside a file: the steer refusal's session-loop test
 * (TestEverySessionLoopThatCannotSteerRefusesOne, declared in a _test.go the index left out), the Android source-pin tests
 * ("no Android test file was found that asserts on source code text"), and the screenshot tests that write under build/evidence.
 */
const STEER_TEST = 'src/runner-go/provider_steer_refusal_test.go';
const MENU = 'src/android/app/src/main/kotlin/Menu.kt';
const MENU_TEST = 'src/android/app/src/test/kotlin/MenuStyleConsistencyTest.kt';
const SHOTS_TEST = 'src/android/app/src/test/kotlin/DrawerShotsTest.kt';
const MENU_LINE = 'fun menuStyle() = MenuStyle.Shared';
const PIN_LINE = 'val source = File("src/main/kotlin/Menu.kt").readText()';
const SHOTS_LINE = 'private val out = File(System.getProperty("orbit.evidence") ?: "build/evidence/drawer")';
const CONTENT_TREE: Record<string, string> = {
  [MENU]: `package io.orbitd.android\n\n${MENU_LINE}\n`,
  [MENU_TEST]: ['class MenuStyleConsistencyTest {', '    @Test fun everyMenuUsesTheSharedStyle() {', `        ${PIN_LINE}`,
    '        assertTrue(source.contains("MenuStyle.Shared"))', '    }', '}'].join('\n'),
  [SHOTS_TEST]: ['class DrawerShotsTest {', `    ${SHOTS_LINE}`, '}'].join('\n'),
  [STEER_TEST]: ['package main', '', 'func TestEverySessionLoopThatCannotSteerRefusesOne(t *testing.T) {', '}'].join('\n'),
};
const CONTENT_TREES = { [HEAD]: CONTENT_TREE, [PARENT]: CONTENT_TREE };

/** The runner's grep over a tree, as repoOps.grep bounds it: case ignored, under a path, at most four lines of a file. */
function grepOf(tree: Record<string, string>, calls: Array<{ pattern: string; regex?: boolean; path?: string }> = []) {
  return async (query: { pattern: string; regex?: boolean; path?: string }) => {
    calls.push(query);
    const match = query.regex ? (line: string) => new RegExp(query.pattern, 'iu').test(line)
      : (line: string) => line.toLowerCase().includes(query.pattern.toLowerCase());
    const hits: Array<{ path: string; line: number; text: string }> = [];
    let files = 0;
    let matches = 0;
    for (const [path, text] of Object.entries(tree).sort(([a], [b]) => a.localeCompare(b))) {
      if (query.path && path !== query.path && !path.startsWith(`${query.path}/`)) continue;
      const found = text.split('\n').flatMap((line, at) => (match(line) ? [{ path, line: at + 1, text: line.trim() }] : []));
      if (found.length === 0) continue;
      files += 1;
      matches += found.length;
      hits.push(...found.slice(0, 4));
    }
    return { sha: HEAD, hits: hits.slice(0, 40), files, matches, complete: true };
  };
}

/** The production index's shape: source files' symbols, and test files' as testSymbols (index version 2). */
function contentSnapshot(grep?: ReturnType<typeof grepOf>): ChallengeSnapshot {
  const base = treeSnapshot(CONTENT_TREES, {});
  return challengeSnapshotOf(HEAD, 'git', {
    files: Object.keys(CONTENT_TREE).map((path) => ({ path })), commits: [HEAD, PARENT],
    symbols: { [MENU]: ['menuStyle()'] },
    testSymbols: { [STEER_TEST]: ['TestEverySessionLoopThatCannotSteerRefusesOne()'], [MENU_TEST]: ['MenuStyleConsistencyTest', 'MenuStyleConsistencyTest.everyMenuUsesTheSharedStyle'] },
  }, { diff: base.diff, files: base.files, ...(grep ? { grep } : {}) });
}

const UNSEARCHED = 'It retires the entry, but no look of yours searched what the files say.';
const SECOND_GREP_RULE = 'Object as well to a retire that rests on a search, a read or a history finding nothing';

test('(a) a search by name finds a Go test function a _test.go declares, from the index\'s testSymbols (the steer refusal case)', async () => {
  const repo = new ChallengeRepo(contentSnapshot());
  const about = { terms: termsOf('steer'), base: PARENT, missingAt: null, anchored: [] };
  for (const word of ['TestEverySessionLoopThatCannotSteerRefusesOne', 'TestEverySessionLoop', 'CannotSteer', 'session-loop']) {
    const found = await lookAt(repo, { search: word }, about, 4_000, []);
    assert.match(found.text, new RegExp(`Declared names with "${word}": TestEverySessionLoopThatCannotSteerRefusesOne\\(\\) in src/runner-go/provider_steer_refusal_test\\.go`, 'u'), word);
  }
  assert.ok(repo.knows('TestEverySessionLoopThatCannotSteerRefusesOne()'.replace(/\(.*$/u, '')), 'the snapshot knows the name');
  // End to end with the runner: the index it writes for the eight languages' fixture lists its Go test, and a search finds it.
  const fixture = JSON.parse(readFileSync(path.join(__dirname, '../../../shared/src/wiki-plan-languages.fixture.json'), 'utf8')) as {
    index: { files: Array<{ path: string }>; commits: string[]; symbols: Record<string, string[]>; testSymbols: Record<string, string[]> };
  };
  const runnerRepo = new ChallengeRepo(challengeSnapshotOf(fixture.index.commits[0]!, 'git', fixture.index, { diff: async () => [], files: async () => ({}) }));
  assert.match((await lookAt(runnerRepo, { search: 'TestNewServer' }, about, 4_000, [])).text, /Declared names with "TestNewServer": TestNewServer\(\) in gateway\/main_test\.go/u);
  assert.match((await lookAt(runnerRepo, { search: 'NewServer' }, about, 4_000, [])).text, /NewServer\(\) in gateway\/main\.go/u, 'source names still found');
});

test('(b) a grep look finds a text inside a file, as path:line and the line, within its bounds, and only what it shows can be quoted', async () => {
  const calls: Array<{ pattern: string; regex?: boolean; path?: string }> = [];
  const repo = new ChallengeRepo(contentSnapshot(grepOf(CONTENT_TREE, calls)));
  const about = { terms: termsOf('evidence'), base: PARENT, missingAt: null, anchored: [] };
  const shown: ShownText[] = [];
  const found = await lookAt(repo, { grep: 'BUILD/EVIDENCE', in: 'src/android' }, about, 12_000, shown);
  assert.equal(found.text, `Lines that hold "BUILD/EVIDENCE" under src/android: 1 in 1 file(s); 1 shown, at most 4 of a file (read a file for the rest).\n${SHOTS_TEST}:2: ${SHOTS_LINE}`);
  assert.deepEqual(calls, [{ pattern: 'BUILD/EVIDENCE', path: 'src/android' }], 'asked of the runner with its path');
  assert.deepEqual(shown, [{ path: SHOTS_TEST, kind: 'current', text: SHOTS_LINE }], 'the line can be quoted, at its file');
  // A regular expression, and the look as the model writes it.
  assert.deepEqual(lookOf({ grep: 'readText\\(\\)', regex: true, path: './src/android/' }), { grep: 'readText\\(\\)', regex: true, in: 'src/android' });
  assert.match((await lookAt(repo, { grep: 'readText\\(\\)', regex: true }, about, 12_000, [])).text, new RegExp(`\n${MENU_TEST}:3: ${PIN_LINE.replace(/[().]/gu, '\\$&')}$`, 'u'));
  // Nothing found, and an invalid pattern, are answers.
  assert.equal((await lookAt(repo, { grep: 'docs/evidence' }, about, 12_000, [])).text, 'No line of any file holds "docs/evidence".');
  const invalid = new ChallengeRepo(contentSnapshot(async () => ({ sha: HEAD, hits: [], files: 0, matches: 0, complete: true, invalid: 'Unmatched ( or \\(' })));
  assert.match((await lookAt(invalid, { grep: 'a(b', regex: true }, about, 12_000, [])).text, /is not a regular expression the search reads \(Unmatched/u);
  // Bounded: the look's room cuts it, and a line that did not fit was not shown and cannot be quoted.
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`src/f${String(i).padStart(2, '0')}.kt`, `val evidence = "build/evidence/${i}"`]));
  const wide = new ChallengeRepo(contentSnapshot(grepOf(many)));
  const cutShown: ShownText[] = [];
  const cut = await lookAt(wide, { grep: 'build/evidence' }, about, 600, cutShown);
  assert.ok(cut.text.length <= 600, `${cut.text.length} characters`);
  assert.match(cut.text, /^Lines that hold "build\/evidence": 60 in 60 file\(s\); 40 shown/u);
  assert.equal(cutShown.length, cut.text.split('\n').length - 1, 'only the lines in the text were shown');
  // A folder that moved since its snapshot says so; and where the runner cannot search, the look says that plainly.
  const folder = challengeSnapshotOf(HEAD, 'folder', { files: [] }, { diff: async () => [], files: async () => ({}),
    grep: async () => ({ sha: FIX, hits: [{ path: SHOTS_TEST, line: 2, text: SHOTS_LINE }], files: 1, matches: 1, complete: true }) });
  assert.match((await lookAt(new ChallengeRepo(folder), { grep: 'build/evidence' }, about, 12_000, [])).text, /The folder has changed since its snapshot: these are its files as they are now\./u);
  assert.match((await lookAt(new ChallengeRepo(contentSnapshot()), { grep: 'build/evidence' }, about, 12_000, [])).text, /^A content search is not available here/u);
});

/** The source-pin convention (production, method 7): anchored to a file that is there, retired on a name search that found nothing. */
const SOURCE_PIN = {
  kind: 'convention', title: 'Source-pin tests quote the calls you change',
  summary: 'Android unit tests read .kt source text and assert on its calls: changing such a call means updating the test that quotes it.',
  reason: 'Check whether Android tests still assert on source text.',
  anchors: [{ path: MENU, state: 'verified' as const }],
};
const NOTHING_ENFORCES = { verdict: 'retire', reason: 'No Android test file was found that asserts on source code text: a search for SourcePin finds no path or declared name, so nothing enforces it.',
  evidence: [{ path: MENU, quote: MENU_LINE }] };
const PIN_KEEP = { verdict: 'keep', reason: `${MENU_TEST} still reads Menu.kt and asserts on its call.`, evidence: [{ path: MENU_TEST, quote: PIN_LINE }] };

test('(c) a retire that says nothing enforces the rule, with no grep made, is re-asked; with the grep showing the enforcing test it ends keep (the source-pin case)', async () => {
  const model = agent((prompt) => {
    if (isSecond(prompt)) return AGREE;
    const looks = (partsOf(prompt).state.looks ?? []) as Array<{ look: Record<string, unknown> }>;
    if (looks.some(({ look }) => 'grep' in look)) return PIN_KEEP;
    if (prompt.includes(UNSEARCHED)) return { look: [{ grep: 'readText()', in: 'src/android/app/src/test' }], why: 'Which tests read source text?' };
    if (looks.length > 0) return NOTHING_ENFORCES;
    return { look: [{ search: 'SourcePin' }], why: 'Is there a source-pin test?' };
  });
  const found = await researchWikiChallenge(challenge({ ...SOURCE_PIN, payload: {} }), contentSnapshot(grepOf(CONTENT_TREE)), [], model.ask);
  assert.ok(model.prompts[0]!.includes('{"grep": "<text>"} for the lines of the files that hold a text'), 'the task offers the grep look');
  assert.ok(model.prompts[0]!.includes('which is how to find where a rule is enforced or followed'), 'and says what it is for');
  const reasks = model.prompts.filter((prompt) => prompt.includes(UNSEARCHED));
  assert.equal(reasks.length, 1, 'the retire was re-asked once');
  assert.match(reasks[0]!, /Your answer was:\n<<<\n[^]*"verdict":"retire"[^]*\n>>>\nIt retires the entry, but no look of yours searched what the files say\. A search finds paths and declared names only[^]*make a grep look for the entry's key text/u);
  assert.match(reasks[0]!, /Reply now with only the JSON object, nothing before or after it: a look/u, 'it may look now');
  assert.ok(!model.prompts.some((prompt) => prompt.includes('Your last answer was not taken')), 'not counted as an answer not taken');
  assert.equal(found.verdict, 'keep', found.rationale);
  assert.deepEqual(found.evidence, [{ path: MENU_TEST, quote: PIN_LINE }], 'the grep\'s line is the evidence');
  assert.ok(found.read.includes('grep "readText()" in src/android/app/src/test'), found.read.join(', '));
  const seconds = model.prompts.filter(isSecond);
  assert.equal(seconds.length, 1);
  assert.ok(seconds[0]!.includes(SECOND_GREP_RULE), 'the second reader is told to object to a retire without a grep');
  assert.ok(seconds[0]!.includes('A search finds paths and declared names only, never what a file says'), 'and the general rule says how to find it');

  // The re-ask is made once: a retire held to after it, with the grep found empty, stands.
  const gone = agent((prompt) => {
    if (isSecond(prompt)) return AGREE;
    if (prompt.includes(UNSEARCHED)) return { look: [{ grep: 'LegacyPanel' }], why: 'Is anything of it left?' };
    return NOTHING_ENFORCES;
  });
  const retired = await researchWikiChallenge(challenge({ ...SOURCE_PIN, payload: {} }), contentSnapshot(grepOf(CONTENT_TREE)), [], gone.ask);
  assert.equal(gone.prompts.filter((prompt) => prompt.includes(UNSEARCHED)).length, 1);
  assert.equal(retired.verdict, 'retire', retired.rationale);

  // Where the runner cannot search what files say, nothing is offered or asked about it.
  const old = agent((prompt) => (isSecond(prompt) ? AGREE : NOTHING_ENFORCES));
  const kept = await researchWikiChallenge(challenge({ ...SOURCE_PIN, payload: {} }), contentSnapshot(), [], old.ask);
  assert.equal(kept.verdict, 'retire');
  assert.ok(!old.prompts.some((prompt) => prompt.includes('"grep"') || prompt.includes(UNSEARCHED) || prompt.includes(SECOND_GREP_RULE)));
});

test('(c) on the last round the second reader objects to a retire with no grep, and the agent greps and ends keep (the screenshot case, staleness sweep)', async () => {
  const SHOTS_ENTRY = {
    id: 'entry-shots', kind: 'convention', title: 'Android screenshot tests write under build/evidence, never into committed docs/evidence',
    summary: 'Robolectric screenshot tests write their PNGs under src/android/build/evidence/ by default, so a run never overwrites committed docs/evidence.',
    fields: { rule: 'Screenshot tests write under build/evidence by default.', scope: [SHOTS_TEST] },
    anchors: [{ type: 'path', path: SHOTS_TEST }], currentRevision: 2, baseRef: PARENT, modifiedPaths: [SHOTS_TEST],
  };
  const RETIRE = { verdict: 'retire', reason: 'The screenshot test this was about was removed; no search finds a test writing screenshots, so nothing enforces it.',
    evidence: [{ path: SHOTS_TEST, quote: 'class DrawerShotsTest {' }] };
  const model = agent((prompt) => {
    if (isSecond(prompt)) {
      const state = JSON.parse(prompt.split('\n\n')[1]!) as { looks?: Array<{ look: Record<string, unknown> }> };
      const { conclusion } = JSON.parse(prompt.split('\n\n')[2]!) as { conclusion: { verdict: string } };
      return prompt.includes(SECOND_GREP_RULE) && conclusion.verdict === 'retire' && !(state.looks ?? []).some(({ look }) => 'grep' in look)
        ? { agree: false, objection: 'It rests on no search finding a screenshot test, and no grep for build/evidence was made.' } : AGREE;
    }
    const { state } = partsOf(prompt);
    const looks = (state.looks ?? []) as Array<{ look: Record<string, unknown> }>;
    if (looks.some(({ look }) => 'grep' in look)) {
      return { verdict: 'keep', reason: `${SHOTS_TEST} still writes under build/evidence by default.`, evidence: [{ path: SHOTS_TEST, quote: SHOTS_LINE }] };
    }
    if (state.objection) return { look: [{ grep: 'build/evidence' }], why: 'Which tests write under build/evidence?' };
    return state.roundsLeft === 1 ? RETIRE : { look: [{ search: 'ShotsTest' }] };
  });
  const found = await researchWikiStaleness(SHOTS_ENTRY, contentSnapshot(grepOf(CONTENT_TREE)), [], model.ask);
  assert.ok(!model.prompts.some((prompt) => prompt.includes(UNSEARCHED)), 'on the last round no look can be taken: no re-ask');
  const seconds = model.prompts.filter(isSecond);
  assert.equal(seconds.length, 1, 'one second reading');
  assert.ok(seconds[0]!.includes(SECOND_GREP_RULE));
  assert.match(found.objection!, /no grep for build\/evidence was made/u);
  assert.equal(found.verdict, 'keep', found.rationale);
  assert.deepEqual(found.evidence, [{ path: SHOTS_TEST, quote: SHOTS_LINE }]);
  assert.ok(found.read.includes('grep "build/evidence"'));
});
