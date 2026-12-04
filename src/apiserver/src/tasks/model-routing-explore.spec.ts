/**
 * Own-tier exploration in the router (docs/model-tier-adaptive-design.md §6.2, §6.7 to §6.12): the draw and its bands,
 * which runs are eligible, the queue read from the table copy, which cell can take a run, the account and the money
 * rule, the daily cap, the draw's place ahead of the Agent's own engine, and what the decision records and says. Pure:
 * no case holds a database (the dispatch's own reads are in task-model-routing-shadow.pg.spec.ts).
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { RunnerModelCatalog } from '@orbit/shared';

import { STARTING_MODEL_TIERS } from '../test-support/starting-model-tiers';
import {
  SUBAGENT_ROUTING_POLICY_VERSION,
  TIER_TRIAL_SHARE,
  drawBand,
  exploreCellKey,
  routeSubagent,
  routeTaskRun,
  tierDraw,
  type ModelRoutingInput,
  type ModelRoutingLevel,
  type ModelRoutingRun,
  type RoutingHealthEntry,
  type SubagentProvider,
  type SubagentRoutingInput,
} from './model-routing';
import { EXPLORATION_SHARE } from './model-tier-evidence';
import type { ModelTierCellStanding, ModelTierRow } from './model-tier-table';

const SONNET = 'claude-sonnet-5-5';
const OPUS = 'claude-opus-5-5';
const FABLE = 'claude-fable-5-2';
const K3 = 'kimi-code/k3';
const K31 = 'kimi-code/k3.1-pro';
const NEON = 'gemini-4-neon';

const CATALOG: RunnerModelCatalog = {
  claude: [{ value: FABLE, label: 'Fable 5.2' }, { value: OPUS, label: 'Opus 5.5' }, { value: SONNET, label: 'Sonnet 5.5' }],
  kimi: [
    { value: K31, label: 'K3.1 Pro', reasoningLevels: ['low', 'medium', 'high', 'max'] },
    { value: K3, label: 'K3', reasoningLevels: ['low', 'medium', 'high', 'max'] },
  ],
  antigravity: [{ value: NEON, label: 'Gemini 4 Neon' }],
};

type Cells = Partial<Record<ModelRoutingLevel, ModelTierCellStanding>>;

/** A cell with a place in its tier's queue: below the minimum on `samples` first runs, or in the share. */
const queued = (queue: number, state: ModelTierCellStanding['state'], passes: number, samples: number, over: Partial<ModelTierCellStanding> = {}): ModelTierCellStanding => ({
  state, since: '2026-12-03T04:00:00.000Z', queue, passes, samples, effectivePasses: passes, effectiveSamples: samples, open: 0, ...over,
});
const below = (queue: number, samples = 7) => queued(queue, 'below', samples, samples);

const rowOf = (name: string) => STARTING_MODEL_TIERS.find((row) => row.name === name)!;
/** The starting table with each named row changed. */
const tableWith = (change: Record<string, Partial<ModelTierRow>>): ModelTierRow[] =>
  STARTING_MODEL_TIERS.map((row) => (change[row.name] ? { ...row, ...change[row.name] } : row));
const standing = (cells: Record<string, Cells>): ModelTierRow[] =>
  tableWith(Object.fromEntries(Object.entries(cells).map(([name, value]) => [name, { standing: value }])));

/** Tier L's queue as the daily job would leave it: Kimi K3.1 Pro first, then Opus, then Gemini 4 Neon. */
const QUEUE_L = standing({
  'Kimi K3.1 Pro': { L: below(1) },
  'Claude Opus 5.5': { L: below(2, 12) },
  'Gemini 4 Neon': { L: below(3, 3) },
});

type Account = NonNullable<SubagentProvider['account']>;
const signIn = (engine: string, utilization = 20, account: Partial<Account> = {}): SubagentProvider => ({
  slug: engine, billing: 'subscription', inScope: true, credential: { kind: 'login', engine }, engines: [{ engine }],
  account: { quota: { utilization, window: 'weekly' }, ...account },
});
/** A Moonshot key on OpenCode that lists Kimi K3.1 Pro at L. */
const moonshotKey = (): SubagentProvider => ({
  slug: 'moonshot', billing: 'key', inScope: true, credential: { kind: 'key', presetSlug: 'moonshot' },
  engines: [{ engine: 'opencode', models: [{ model: 'kimi-k3.1-pro', effort: null, level: 'L', outputPricePerMTok: 2.5 }] }],
});
const EVERY = [signIn('claude'), signIn('kimi'), signIn('antigravity')];

const health = (state: RoutingHealthEntry['state']): RoutingHealthEntry => ({
  state, model: null, kind: 'UNCLASSIFIED_ADMISSION', since: 0, last: 0, until: 0, trips: 1, subject: 's',
});

/** A task id whose draw falls in `band`: the first of `task-0`, `task-1`, … that does. */
function taskIn(band: ReturnType<typeof drawBand>, skip = 0): string {
  for (let i = 0, found = 0; ; i += 1) {
    if (drawBand(tierDraw(`task-${i}`)) === band && found++ === skip) return `task-${i}`;
  }
}
const DRAWN = taskIn('explore');

function pool(providers: SubagentProvider[], table: readonly ModelTierRow[], over: Partial<SubagentRoutingInput> = {}): SubagentRoutingInput {
  return {
    type: 'task', definitionName: 'the task', caller: {}, definition: {}, optimizeFor: 'cost',
    parent: { engine: 'claude', provider: 'claude', model: '', effort: null },
    providers, blockedProviders: [], engines: null, modelCatalog: CATALOG, modelTiers: table,
    ...over,
  };
}

interface Run {
  taskId?: string;
  level?: ModelRoutingLevel;
  table?: readonly ModelTierRow[];
  providers?: SubagentProvider[];
  /** Exploration runs already counted in the last 24 hours, by row name, at the run's tier. */
  counted?: Record<string, number>;
  over?: Partial<ModelRoutingInput>;
  pool?: Partial<SubagentRoutingInput>;
}

/** One first run of an evidence-judged task on a Claude Agent, as a dispatch routes it. */
function run({ taskId = DRAWN, level = 'L', table = QUEUE_L, providers = EVERY, counted = {}, over = {}, pool: poolOver = {} }: Run = {}) {
  return routeTaskRun({
    task: { modelHint: level },
    features: { completionCriterion: 'EVIDENCE_JUDGMENT', hasAcceptanceCommand: false, verifiesTask: false, isForeman: false },
    baseline: { provider: 'claude', model: null, effort: null },
    history: [],
    environment: { runtime: 'claude', modelCatalog: CATALOG },
    pool: pool(providers, table, poolOver),
    draw: {
      taskId, exploration: true,
      exploreRuns: new Map(Object.entries(counted).map(([name, runs]) => [exploreCellKey(rowOf(name).id, level), runs])),
    },
    ...over,
  });
}

const picked = (d: ReturnType<typeof routeTaskRun>) => [d.provider, d.model, d.pickLevel];
const exploreLines = (d: ReturnType<typeof routeTaskRun>) => d.reasons.filter((r) => r.startsWith('[explore] '));
/** The row a decision explored, by name; null for the normal pick. */
const explored = (d: ReturnType<typeof routeTaskRun>) =>
  (d.explore ? STARTING_MODEL_TIERS.find((row) => row.id === d.explore!.rowId)!.name : null);
/** The normal pick of these fixtures: the Agent's own engine, Fable at L on Claude. */
const NORMAL = ['claude', FABLE, 'L'];
const OWN_ENGINE_LINE = "Engine claude: this agent's own engine, which can take the run at tier L";
const IF_IT_FAILS = 'If it fails, the task is raised a tier, as after any failed run.';

// ── the draw and its bands (§6.2) ───────────────────────────────────────────────────────────

test('the draw is the first four bytes of sha256("tier-draw-v1:" + task id) over 2^32: the same for a task every time', () => {
  const id = '0198c1de-7f3a-7c7e-9b1a-4f2d6c8e0a11';
  const digest = createHash('sha256').update(`tier-draw-v1:${id}`).digest();
  const expected = ((digest[0] * 2 ** 24) + (digest[1] << 16) + (digest[2] << 8) + digest[3]) / 2 ** 32;
  assert.equal(tierDraw(id), expected);
  assert.equal(tierDraw(id), tierDraw(id));
  assert.ok(expected >= 0 && expected < 1);
  assert.notEqual(tierDraw(id), tierDraw(`${id}x`));
});

test('the exploration band is 20 % of the draw: 0.10 ≤ u < 0.30, after a tier trial\'s 10 %, and one draw is never both', () => {
  assert.equal(EXPLORATION_SHARE, 0.20);
  assert.equal(TIER_TRIAL_SHARE, 0.10);
  assert.deepEqual([0, 0.0999999].map(drawBand), ['trial', 'trial']);
  assert.deepEqual([0.10, 0.2, 0.2999999].map(drawBand), ['explore', 'explore', 'explore']);
  assert.deepEqual([0.30, 0.5, 0.9999999].map(drawBand), ['normal', 'normal', 'normal']);
  // The band is the whole of the share: every integer the four bytes can be is in exactly one band, and exploration's
  // run of them is a fifth of 2^32.
  const first = Math.ceil(0.10 * 2 ** 32);
  const end = Math.ceil(0.30 * 2 ** 32);
  assert.deepEqual([first - 1, first, end - 1, end].map((n) => drawBand(n / 2 ** 32)), ['trial', 'explore', 'explore', 'normal']);
  assert.ok(Math.abs((end - first) / 2 ** 32 - 0.20) < 1e-9);
  // Over many task ids the hash fills the bands in their shares.
  const total = 50_000;
  const counts = { trial: 0, explore: 0, normal: 0 };
  for (let i = 0; i < total; i += 1) counts[drawBand(tierDraw(`0198c1de-0000-7000-8000-${String(i).padStart(12, '0')}`))] += 1;
  assert.ok(Math.abs(counts.explore / total - 0.20) < 0.01, `explore ${counts.explore / total}`);
  assert.ok(Math.abs(counts.trial / total - 0.10) < 0.01, `trial ${counts.trial / total}`);
});

// ── a drawn run, and the own-engine rule (§6.8, §6.9) ───────────────────────────────────────

test('a drawn eligible first run goes to the head of its tier\'s queue, ahead of the Agent\'s own engine', () => {
  const d = run();
  // The Agent's own Claude holds Fable at L and would have kept the run; the draw outranks it.
  assert.deepEqual([d.level, ...picked(d), d.effort], ['L', 'kimi', K31, 'L', 'high']);
  assert.deepEqual(d.explore, { rowId: rowOf('Kimi K3.1 Pro').id, part: 'below', draw: tierDraw(DRAWN) });
  assert.deepEqual(exploreLines(d), [
    `[explore] Own-tier exploration: Kimi K3.1 Pro, a tier L model with 7 of the 20 first runs it needs at tier L, takes this task (1 eligible task in 5). ${IF_IT_FAILS}`,
  ]);
  assert.equal(d.reasons.at(-1), `Runs on ${K31} · high on kimi, subscription with 80% quota left`);
  assert.equal(d.reasons[0], '[coordinator] Tier L: suggested by the coordinator');
  assert.equal(d.reasons.includes(OWN_ENGINE_LINE), false);
  assert.equal(d.reasons.some((r) => r.startsWith('Picked ')), false, 'the router\'s own first candidate is not named as the pick');
  assert.equal(d.policyVersion, 10);
});

test('a run outside exploration\'s band keeps the Agent\'s own engine, and nothing is recorded: the trial band is not handed to exploration', () => {
  for (const band of ['normal', 'trial'] as const) {
    const d = run({ taskId: taskIn(band) });
    assert.deepEqual(picked(d), NORMAL, band);
    assert.equal(d.explore, undefined, band);
    assert.deepEqual(exploreLines(d), [], band);
    assert.ok(d.reasons.includes(OWN_ENGINE_LINE), band);
  }
});

test('the queue is read from the table copy in its order; a cell that cannot take the run keeps its place and the next takes it', () => {
  // By the places the job wrote, not by table position: Neon (position 5) before Opus (3) before Kimi K3.1 Pro (7).
  const reordered = standing({
    'Gemini 4 Neon': { L: below(1, 3) }, 'Claude Opus 5.5': { L: below(2, 12) }, 'Kimi K3.1 Pro': { L: below(3) },
  });
  assert.equal(explored(run({ table: reordered })), 'Gemini 4 Neon');
  // No runner offers the head's model: the run goes on to the next cell. An exploration of Opus on a Claude Agent
  // stays on the Agent's own account, and only the model differs.
  const onClaude = run({ providers: [signIn('claude')] });
  assert.deepEqual([explored(onClaude), ...picked(onClaude)], ['Claude Opus 5.5', 'claude', OPUS, 'L']);
  assert.match(exploreLines(onClaude)[0], /Claude Opus 5\.5, a tier L model with 12 of the 20 first runs it needs at tier L/);
  // The row the normal pick is on is a regular sample of it already: its cell is passed over.
  const fableFirst = standing({ 'Claude Fable 5.2': { L: below(1) }, 'Kimi K3.1 Pro': { L: below(2) } });
  assert.equal(explored(run({ table: fableFirst })), 'Kimi K3.1 Pro');
  // No cell can take it: the normal pick, and nothing is recorded.
  const none = run({ table: standing({ 'Claude Fable 5.2': { L: below(1) } }) });
  assert.deepEqual([...picked(none), none.explore, exploreLines(none).length], [...NORMAL, undefined, 0]);
});

test('cells shown worse, cells of locked and benched rows, and a tier the job wrote no queue for are not explored', () => {
  const k31 = (change: Partial<ModelTierRow>) => tableWith({
    'Kimi K3.1 Pro': { standing: { L: below(1) }, ...change },
    'Claude Opus 5.5': { standing: { L: below(2, 12) } },
  });
  assert.equal(explored(run({ table: k31({}) })), 'Kimi K3.1 Pro');
  assert.equal(explored(run({ table: k31({ autoLocked: true }) })), 'Claude Opus 5.5');
  assert.equal(explored(run({ table: k31({ benchedAt: new Date('2026-12-03T04:00:00Z') }) })), 'Claude Opus 5.5');
  assert.equal(explored(run({ table: k31({ standing: { L: queued(1, 'worse', 7, 16) } }) })), 'Claude Opus 5.5');
  assert.equal(explored(run({ table: k31({ standing: { L: { ...below(1), queue: null } } }) })), 'Claude Opus 5.5');
  // XL has standings and no queue (under 2 eligible first runs a day, §6.7): a drawn XL run takes the normal pick.
  const xl = run({ level: 'XL', table: standing({ 'Kimi K3.1 Pro': { L: below(1), XL: { ...below(1), queue: null } } }) });
  assert.deepEqual([...picked(xl), xl.explore], ['claude', FABLE, 'XL', undefined]);
  // Before the job's first evaluation there is no standing at all.
  assert.equal(run({ table: STARTING_MODEL_TIERS }).explore, undefined);
});

// ── which runs are eligible (§6.1 tests 1 to 5, §6.8) ───────────────────────────────────────

test('ineligible kinds are never drawn, whatever their draw', () => {
  const firstRun = (over: Partial<ModelRoutingRun>): ModelRoutingRun =>
    ({ ordinal: 1, status: 'FAILED', level: 'L', ranLevel: 'L', model: FABLE, runtime: 'claude', ...over });
  const features = (over: ModelRoutingInput['features']) => ({ features: { completionCriterion: 'EVIDENCE_JUDGMENT', ...over } });
  const cases: Array<[string, Run]> = [
    ['an OWNER_CONFIRMED task (deploy work is one)', { over: features({ completionCriterion: 'OWNER_CONFIRMED' }) }],
    ['a VERIFICATION criterion', { over: features({ completionCriterion: 'VERIFICATION' }) }],
    ['an EXECUTABLE task with no acceptance command', { over: features({ completionCriterion: 'EXECUTABLE', hasAcceptanceCommand: false }) }],
    ['a task with no criterion read', { over: { features: undefined } }],
    ['a verification task', { over: { ...features({ verifiesTask: true }), engines: { verifiedRunEngine: 'codex' } } }],
    ['a foreman task', { over: features({ isForeman: true }) }],
    ['a task that names its model', { over: { task: { modelHint: 'L', model: OPUS } } }],
    ['a run after a counted run that passed', { over: { history: [firstRun({ status: 'FINISHED', outcome: 'OK' })] } }],
    ['an escalated run', { level: 'XL', table: standing({ 'Kimi K3.1 Pro': { XL: below(1) } }), over: { history: [firstRun({ outcome: 'FAILED' })] } }],
    ['a task whose exploration run was not counted', {
      over: { history: [firstRun({ outcome: 'FAILED', notCounted: 'usage-limit', trialArm: 'explore', trialRowId: rowOf('Kimi K3.1 Pro').id, model: K31, runtime: 'kimi' })] },
    }],
    ['a run with Own-tier exploration switched off', { over: { draw: { taskId: DRAWN, exploration: false, exploreRuns: new Map() } } }],
    ['a run with Adaptive tiers switched off', { over: { adaptive: false } }],
    ['a route nothing was drawn for (the Suggested picker)', { over: { draw: undefined } }],
  ];
  for (const [name, value] of cases) {
    const d = run(value);
    assert.equal(d.explore, undefined, name);
    assert.deepEqual(exploreLines(d), [], name);
    assert.notEqual(d.model, K31, name);
  }
  // The same fixtures with nothing ruling the run out are drawn, so each case above is what kept it out.
  assert.equal(explored(run()), 'Kimi K3.1 Pro');
  assert.equal(explored(run({ over: { features: { completionCriterion: 'EXECUTABLE', hasAcceptanceCommand: true } } })), 'Kimi K3.1 Pro');
  // A run repeated after a failure that was not counted is still the task's first run.
  const repeated = run({ over: { history: [firstRun({ outcome: 'FAILED', notCounted: 'capacity' })] } });
  assert.equal(explored(repeated), 'Kimi K3.1 Pro');
});

test('a SubAgent run is not drawn: its router takes no draw, reads no queue, and keeps its policy version', () => {
  assert.equal(SUBAGENT_ROUTING_POLICY_VERSION, 'p10-named-model-windows-1');
  const subagent = (table: readonly ModelTierRow[]) => routeSubagent(pool(EVERY, table, { type: 'general', definitionName: 'general', caller: { size: 'L' } }));
  const withQueue = subagent(QUEUE_L);
  assert.deepEqual(withQueue, subagent(STARTING_MODEL_TIERS));
  assert.deepEqual([withQueue.provider, withQueue.model], ['claude', FABLE]);
  assert.equal(withQueue.reasons.some((r) => r.includes('[explore]')), false);
});

// ── the one-tier floor (§6.9) ───────────────────────────────────────────────────────────────

test('an exploration run is at exactly the asked tier: never a step down, never a gap filled, never a hold released', () => {
  const d = run();
  assert.deepEqual([d.level, d.pickLevel], ['L', 'L']);
  // Kimi K3.1 Pro stands at L only here (the owner tiered it there by hand): its XL cell cannot take an XL run from
  // one tier below.
  const handTiered = run({
    level: 'XL', table: standing({ 'Kimi K3.1 Pro': { XL: below(1) } }),
    pool: { builtinModelTiers: { kimi: { [K31]: 'L' } } },
  });
  assert.deepEqual([...picked(handTiered), handTiered.explore], ['claude', FABLE, 'XL', undefined]);
  // Nothing at L can run (the runner's Claude lists Sonnet alone, and Kimi is at its limit): the normal pick is then
  // one tier below, and a draw never replaces such a pick.
  const sonnetOnly: RunnerModelCatalog = { claude: [{ value: SONNET, label: 'Sonnet 5.5' }], kimi: CATALOG.kimi };
  const gap = run({
    providers: [signIn('claude'), signIn('kimi', 95)],
    pool: { modelCatalog: sonnetOnly }, over: { environment: { runtime: 'claude', modelCatalog: sonnetOnly } },
  });
  assert.deepEqual([...picked(gap), gap.explore], ['claude', SONNET, 'M', undefined]);
  // A task that waits for a tier is not released onto an exploration run.
  const waits = run({
    level: 'XL', table: standing({ 'Kimi K3.1 Pro': { XL: below(1) } }),
    providers: [signIn('claude'), signIn('kimi', 95)],
    pool: { modelCatalog: sonnetOnly }, over: { environment: { runtime: 'claude', modelCatalog: sonnetOnly } },
  });
  assert.deepEqual([waits.hold?.kind, waits.level, waits.explore], ['MODEL_TIER_UNAVAILABLE', null, undefined]);
});

test('a provider or engine pin is respected: the cell\'s candidate comes from the pool the pin leaves', () => {
  // Pinned to Kimi, the normal pick is K3.1 Pro at L; its own cell is passed over, Opus has no candidate, K3 takes it.
  const table = standing({ 'Kimi K3.1 Pro': { L: below(1) }, 'Claude Opus 5.5': { L: below(2, 12) }, 'Kimi K3': { L: below(3, 5) } });
  const d = run({ table, over: { task: { modelHint: 'L', provider: 'kimi' } } });
  assert.deepEqual([explored(d), ...picked(d)], ['Kimi K3', 'kimi', K3, 'L']);
  const engine = run({ table, over: { task: { modelHint: 'L', engine: 'claude' } } });
  assert.deepEqual([explored(engine), ...picked(engine)], ['Claude Opus 5.5', 'claude', OPUS, 'L']);
});

// ── the account, money and usage limits (§6.9) ──────────────────────────────────────────────

test('subscription before key: where a subscription offers the row no key is considered, in every mode', () => {
  for (const optimizeFor of ['cost', 'balance', 'intelligence'] as const) {
    // The key stands first in the owner's order, and the subscription's quota was not read.
    const providers = [moonshotKey(), signIn('claude'), { ...signIn('kimi'), account: { unreadable: true } }];
    const d = run({ providers, over: { optimizeFor }, pool: { optimizeFor } });
    assert.deepEqual([explored(d), ...picked(d)], ['Kimi K3.1 Pro', 'kimi', K31, 'L'], optimizeFor);
    assert.equal(d.reasons.at(-1), `Runs on ${K31} · high on kimi, subscription, quota unknown`, optimizeFor);
  }
  // A subscription that offers it and has no room does not send the run to the key: the cell keeps its place.
  const full = run({ providers: [moonshotKey(), signIn('claude'), signIn('kimi', 20, { nearLimit: true })] });
  assert.deepEqual([explored(full), ...picked(full)], ['Claude Opus 5.5', 'claude', OPUS, 'L']);
});

test('a row only a metered key offers is explored while its cell is below the minimum, and has no standing share', () => {
  const providers = [signIn('claude'), moonshotKey()];
  const d = run({ providers });
  assert.deepEqual([explored(d), ...picked(d), d.explore?.part], ['Kimi K3.1 Pro', 'moonshot', 'kimi-k3.1-pro', 'L', 'below']);
  assert.equal(d.reasons.at(-1),
    'Runs on kimi-k3.1-pro on moonshot, a metered key: no subscription on this runner offers it, and it is short of its 20 first runs at tier L');
  // In the share, money buys nothing: the cell is passed over, and the next takes the run.
  const share = standing({ 'Kimi K3.1 Pro': { L: queued(1, 'share', 19, 21) }, 'Claude Opus 5.5': { L: queued(2, 'share', 20, 24) } });
  const kept = run({ providers, table: share });
  assert.deepEqual([explored(kept), ...picked(kept)], ['Claude Opus 5.5', 'claude', OPUS, 'L']);
  // The same share cell on a subscription keeps its share.
  assert.equal(explored(run({ table: share })), 'Kimi K3.1 Pro');
  // The part is the job's, counted with open runs: a cell below the minimum that its open runs cover is not owed
  // runs, and one in the share whose evidence has aged is.
  const covered = standing({ 'Kimi K3.1 Pro': { L: { ...below(1, 18), open: 3 } }, 'Claude Opus 5.5': { L: below(2, 12) } });
  assert.equal(explored(run({ providers, table: covered })), 'Claude Opus 5.5');
  const aged = standing({ 'Kimi K3.1 Pro': { L: queued(1, 'share', 19, 21, { part: 'below' }) } });
  const topped = run({ providers, table: aged });
  assert.deepEqual([explored(topped), topped.explore?.part], ['Kimi K3.1 Pro', 'below']);
  assert.match(exploreLines(topped)[0], /Kimi K3\.1 Pro, a tier L model whose first runs at tier L have aged below the 20 it needs, takes this task/);
});

test('usage limits and health: an account near its limit, suspect or due its own trial is passed over', () => {
  const kimi = (account: Partial<Account>) => [signIn('claude'), signIn('kimi', 20, account), signIn('antigravity')];
  for (const [name, account] of [
    ['near its limit', { nearLimit: true }],
    ['suspect', { health: [health('suspect')] }],
    ['due its own trial', { health: [health('trial-due')] }],
    // Blocked or cooling down, it is not in the pool at all.
    ['blocked', { health: [health('blocked')] }],
  ] as Array<[string, Partial<Account>]>) {
    const d = run({ providers: kimi(account) });
    assert.deepEqual([explored(d), ...picked(d)], ['Claude Opus 5.5', 'claude', OPUS, 'L'], name);
  }
  // At the routing limit the account is out of the pool, as for any run.
  assert.equal(explored(run({ providers: kimi({ quota: { utilization: 95, window: 'weekly' } }) })), 'Claude Opus 5.5');
  // The Agent's own account near its limit is not spent on exploration either: Opus is passed over for Neon.
  const ownFull = run({ providers: [signIn('claude', 20, { nearLimit: true }), signIn('antigravity')] });
  assert.deepEqual([explored(ownFull), ...picked(ownFull)], ['Gemini 4 Neon', 'antigravity', NEON, 'L']);
});

// ── the daily cap (§6.8, §6.11) ─────────────────────────────────────────────────────────────

test('a cell takes at most 3 exploration runs in 24 hours: what is left over goes to the next cell, then to the normal pick', () => {
  assert.equal(explored(run({ counted: { 'Kimi K3.1 Pro': 2 } })), 'Kimi K3.1 Pro');
  assert.equal(explored(run({ counted: { 'Kimi K3.1 Pro': 3 } })), 'Claude Opus 5.5');
  assert.equal(explored(run({ counted: { 'Kimi K3.1 Pro': 3, 'Claude Opus 5.5': 3 } })), 'Gemini 4 Neon');
  const spent = run({ counted: { 'Kimi K3.1 Pro': 3, 'Claude Opus 5.5': 4, 'Gemini 4 Neon': 3 } });
  assert.deepEqual([...picked(spent), spent.explore, exploreLines(spent).length], [...NORMAL, undefined, 0]);
  // The count is the cell's: the row's runs at another tier do not use up this one.
  const elsewhere = run({ over: { draw: { taskId: DRAWN, exploration: true, exploreRuns: new Map([[exploreCellKey(rowOf('Kimi K3.1 Pro').id, 'XL'), 3]]) } } });
  assert.equal(explored(elsewhere), 'Kimi K3.1 Pro');
  // A batch that counts its own picks sends its drawn tasks to the head three times, then on.
  const counts = new Map<string, number>();
  const batch = [0, 1, 2, 3, 4, 5, 6].map((n) => {
    const d = run({ taskId: taskIn('explore', n), over: { draw: { taskId: taskIn('explore', n), exploration: true, exploreRuns: new Map(counts) } } });
    const key = exploreCellKey(d.explore!.rowId, 'L');
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return explored(d);
  });
  assert.deepEqual(batch, [
    'Kimi K3.1 Pro', 'Kimi K3.1 Pro', 'Kimi K3.1 Pro', 'Claude Opus 5.5', 'Claude Opus 5.5', 'Claude Opus 5.5', 'Gemini 4 Neon',
  ]);
});

// ── the share, and what a failure says (§6.10, §6.12) ───────────────────────────────────────

test('a cell in the share is named with its record; the fewest first runs first, as the queue has it', () => {
  const share = standing({ 'Gemini 4 Neon': { L: queued(1, 'share', 19, 21) }, 'Kimi K3.1 Pro': { L: queued(2, 'share', 22, 25) } });
  const d = run({ table: share });
  assert.deepEqual([explored(d), d.explore?.part], ['Gemini 4 Neon', 'share']);
  assert.deepEqual(exploreLines(d), [
    `[explore] Own-tier share: Gemini 4 Neon holds its own at tier L (19 of 21 first runs passed) and has the fewest first runs there; it takes this task (1 eligible task in 5). ${IF_IT_FAILS}`,
  ]);
  // The head had its 3 runs today: the next cell is not the one with the fewest, and the line does not say it is.
  const next = run({ table: share, counted: { 'Gemini 4 Neon': 3 } });
  assert.deepEqual(exploreLines(next), [
    `[explore] Own-tier share: Kimi K3.1 Pro holds its own at tier L (22 of 25 first runs passed) and has the fewest first runs of the models that can take this task; it takes this task (1 eligible task in 5). ${IF_IT_FAILS}`,
  ]);
  // A cell below the minimum whose open runs cover it waits with the share, and has no record to quote yet.
  const open = run({ table: standing({ 'Kimi K3.1 Pro': { L: { ...below(1, 18), passes: 15, open: 3 } } }) });
  assert.deepEqual([explored(open), open.explore?.part], ['Kimi K3.1 Pro', 'share']);
  assert.match(exploreLines(open)[0], /^\[explore\] Own-tier share: Kimi K3\.1 Pro has 18 first runs at tier L and 3 more still open and has the fewest first runs there; it takes this task/);
  // At XL no tier is above: the line says what a failure does there.
  const xl = run({ level: 'XL', table: standing({ 'Kimi K3.1 Pro': { XL: below(1) } }) });
  assert.match(exploreLines(xl)[0], /If it fails, the task runs again at tier XL, as after any failed run\.$/);
});

test('a failed exploration run is raised a tier by the normal rule, named as one, and the re-run leaves its row', () => {
  const failed: ModelRoutingRun = {
    ordinal: 1, status: 'FAILED', outcome: 'FAILED', level: 'L', ranLevel: 'L', model: K31, runtime: 'kimi',
    trialArm: 'explore', trialRowId: rowOf('Kimi K3.1 Pro').id,
  };
  const table = standing({ 'Kimi K3.1 Pro': { L: below(1), XL: below(1) } });
  const d = run({ table, providers: [signIn('kimi'), signIn('claude')], over: { history: [failed] } });
  assert.deepEqual([d.level, ...picked(d), d.explore], ['XL', 'claude', FABLE, 'XL', undefined]);
  assert.deepEqual(d.reasons.slice(0, 2), [
    '[escalate] Tier XL — raised after run 1 (tier L, own-tier exploration of Kimi K3.1 Pro) failed',
    'Not Kimi K3.1 Pro again: run 1 failed on it',
  ]);
});

test('every line an exploration run adds is English', () => {
  const tables = [QUEUE_L, standing({ 'Gemini 4 Neon': { L: queued(1, 'share', 19, 21) } })];
  const lines = tables.flatMap((table) => run({ table, providers: [signIn('claude'), moonshotKey(), signIn('antigravity')] }).reasons);
  assert.ok(lines.some((line) => line.startsWith('[explore] ')));
  for (const line of lines) assert.match(line, /^[\x20-\x7E·—%]+$/u, line);
});
