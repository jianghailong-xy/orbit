/**
 * The order within a tier and the re-run rule (docs/model-tier-adaptive-design.md §6.4, §6.10): a task run ranks a
 * cell shown worse after the others of its fit, a lower tier's verdict presumed for the higher ones until they have a
 * record of their own; and an escalated run does not go back to the row that just failed. Each is shown against the
 * own-engine rule and against subscription-before-key. Pure: no case holds a database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProviderPresetModel, RunnerModelCatalog } from '@orbit/shared';

import { keyModelRows } from '../runner-api/subagent-route';
import { STARTING_MODEL_TIERS } from '../test-support/starting-model-tiers';
import {
  routeSubagent,
  routeTaskRun,
  shownWorse,
  type ModelRoutingInput,
  type ModelRoutingLevel,
  type ModelRoutingOptimizeFor,
  type ModelRoutingRun,
  type RoutingHealthEntry,
  type SubagentProvider,
  type SubagentRoutingInput,
} from './model-routing';
import type { ModelTierCellStanding, ModelTierRow } from './model-tier-table';

const SONNET = 'claude-sonnet-5-5';
const OPUS = 'claude-opus-5-5';
const FABLE = 'claude-fable-5-2';
const K3 = 'kimi-code/k3';
const K31 = 'kimi-code/k3.1-pro';
const SOL = 'gpt-6.2-sol';
const NEON = 'gemini-4-neon';
const DEEPSEEK = 'deepseek-flash';

type Cells = Partial<Record<ModelRoutingLevel, ModelTierCellStanding>>;

const cell = (state: ModelTierCellStanding['state'], passes: number, samples: number): ModelTierCellStanding => ({
  state, since: '2026-12-03T04:00:00.000Z', queue: null, passes, samples, effectivePasses: passes, effectiveSamples: samples, open: 0,
});
const WORSE = cell('worse', 7, 16);

/** The starting table with the rows named replaced by `change` of them. */
const tableWith = (change: Record<string, Partial<ModelTierRow>>): ModelTierRow[] =>
  STARTING_MODEL_TIERS.map((row) => (change[row.name] ? { ...row, ...change[row.name] } : row));
const standing = (cells: Record<string, Cells>): ModelTierRow[] =>
  tableWith(Object.fromEntries(Object.entries(cells).map(([name, value]) => [name, { standing: value }])));

const FABLE_WORSE_AT_L = standing({ 'Claude Fable 5.2': { L: WORSE } });
const FABLE_LINE = 'Claude Fable 5.2 is below the other tier L models (7 of 16 first runs passed)';

const CATALOG: RunnerModelCatalog = {
  claude: [{ value: FABLE, label: 'Fable 5.2' }, { value: OPUS, label: 'Opus 5.5' }, { value: SONNET, label: 'Sonnet 5.5' }],
  kimi: [{ value: K31, label: 'K3.1 Pro' }, { value: K3, label: 'K3' }],
  // Sol serves S and M only: a Codex Agent has no model of its own at L or XL.
  codex: [{ value: SOL, label: 'GPT-6.2 Sol' }],
};

type Account = NonNullable<SubagentProvider['account']>;
const signIn = (engine: string, utilization = 20, account: Partial<Account> = {}): SubagentProvider => ({
  slug: engine, billing: 'subscription', inScope: true, credential: { kind: 'login', engine }, engines: [{ engine }],
  account: { quota: { utilization, window: 'weekly' }, ...account },
});
const PRESET: ProviderPresetModel[] = [{ value: DEEPSEEK, label: 'DeepSeek V4.1 Flash', tier: 'M' } as ProviderPresetModel];
/** The `deepseek` key on OpenCode, its list read through the table as a dispatch reads it. */
const deepseekKey = (table: readonly ModelTierRow[], ownerTiers: unknown = null, shipped = PRESET): SubagentProvider => ({
  slug: 'deepseek', billing: 'key', inScope: true, credential: { kind: 'key', presetSlug: 'deepseek' },
  engines: [{ engine: 'opencode', models: keyModelRows([{ value: DEEPSEEK, label: DEEPSEEK } as ProviderPresetModel], shipped, ownerTiers, table) }],
});
const suspect: RoutingHealthEntry = {
  state: 'suspect', model: null, kind: 'UNCLASSIFIED_ADMISSION', since: 0, last: 0, until: 0, trips: 1, subject: 's',
};

function pool(providers: SubagentProvider[], table: readonly ModelTierRow[], over: Partial<SubagentRoutingInput> = {}): SubagentRoutingInput {
  return {
    type: 'task', definitionName: 'the task', caller: { size: 'L' }, definition: {}, optimizeFor: 'cost',
    parent: { engine: 'claude', provider: 'claude', model: '', effort: null },
    providers, blockedProviders: [], engines: null, modelCatalog: CATALOG, modelTiers: table,
    ...over,
  };
}

/** The pool as a task run ranks it: `provider model level` in order, the pick first. */
function ranking(providers: SubagentProvider[], table: readonly ModelTierRow[], over: Partial<SubagentRoutingInput> = {}): string[] {
  const d = routeSubagent(pool(providers, table, { rankTogether: true, readStanding: true, ...over }));
  return [{ provider: d.provider, model: d.model, level: d.pickLevel }, ...d.fallbacks].map((c) => `${c.provider} ${c.model} ${c.level}`);
}

interface Run {
  /** The Agent's own engine and credential. */
  own?: string;
  level?: ModelRoutingLevel;
  table?: readonly ModelTierRow[];
  providers: SubagentProvider[];
  over?: Partial<ModelRoutingInput>;
  catalog?: RunnerModelCatalog;
}

function run({ own = 'claude', level = 'L', table = STARTING_MODEL_TIERS, providers, over = {}, catalog = CATALOG }: Run) {
  return routeTaskRun({
    task: { modelHint: level },
    baseline: { provider: own, model: null, effort: null },
    history: [],
    environment: { runtime: own, modelCatalog: catalog },
    pool: pool(providers, table, { modelCatalog: catalog, caller: {} }),
    ...over,
  });
}

const picked = (d: ReturnType<typeof routeTaskRun>) => [d.provider, d.model, d.pickLevel];
const belowLines = (d: ReturnType<typeof routeTaskRun>) => d.reasons.filter((r) => r.includes(' is below the other tier '));
const notAgain = (d: ReturnType<typeof routeTaskRun>) => d.reasons.filter((r) => r.startsWith('Not ') && r.includes(' again: '));

/** Run 1 of the task, failed at `level` on `model`. */
const failedRun = (model: string, level: ModelRoutingLevel, over: Partial<ModelRoutingRun> = {}): ModelRoutingRun => ({
  ordinal: 1, status: 'FAILED', outcome: 'FAILED', level, ranLevel: level, model, runtime: 'claude', ...over,
});

// ── which cells count as shown worse (§6.10) ────────────────────────────────────────────────

test('a cell is shown worse by its standing; a lower tier\'s verdict is presumed upward until 15 first runs there', () => {
  const fable = (cells: Cells, over: Partial<ModelTierRow> = {}) =>
    ({ ...STARTING_MODEL_TIERS.find((row) => row.name === 'Claude Fable 5.2')!, standing: cells, ...over });
  const atL = { name: 'Claude Fable 5.2', tier: 'L', passes: 7, samples: 16 };
  assert.deepEqual(shownWorse(fable({ L: WORSE }), 'L'), atL);
  // XL with nothing of its own, with no cell at all, and with 14 first runs: presumed from L.
  assert.deepEqual(shownWorse(fable({ L: WORSE }), 'XL'), atL);
  assert.deepEqual(shownWorse(fable({ L: WORSE, XL: cell('below', 14, 14) }), 'XL'), atL);
  // From 15 of its own, XL is read by its own record.
  assert.equal(shownWorse(fable({ L: WORSE, XL: cell('below', 15, 15) }), 'XL'), null);
  assert.equal(shownWorse(fable({ L: WORSE, XL: cell('share', 21, 22) }), 'XL'), null);
  assert.deepEqual(shownWorse(fable({ L: WORSE, XL: cell('worse', 3, 15) }), 'XL'), { ...atL, tier: 'XL', passes: 3, samples: 15 });
  // The 15 is an effective size: 20 old runs that weigh 14 do not end the presumption.
  assert.deepEqual(shownWorse(fable({ L: WORSE, XL: { ...cell('below', 18, 20), effectiveSamples: 14.2 } }), 'XL'), atL);
  // Upward only, and only between tiers the row holds.
  assert.equal(shownWorse(fable({ XL: WORSE }), 'L'), null);
  assert.equal(shownWorse(fable({ L: WORSE }), 'M'), null);
  assert.equal(shownWorse(fable({ L: WORSE }, { tiers: { XL: 'max' } }), 'XL'), null);
  // Nothing before the job's first evaluation, for no row, and on a locked row, whose cells the job stops writing.
  assert.equal(shownWorse(fable({ L: WORSE }, { autoLocked: true }), 'L'), null);
  assert.equal(shownWorse(fable(null as unknown as Cells), 'L'), null);
  assert.equal(shownWorse(null, 'L'), null);
});

// ── the order within a tier (§6.10) ─────────────────────────────────────────────────────────

test('a shown-worse cell ranks last in its tier, behind accounts with less quota and later in the owner\'s order', () => {
  const providers = [signIn('claude', 5), signIn('kimi', 80)];
  assert.deepEqual(ranking(providers, STARTING_MODEL_TIERS).slice(0, 4), [
    `claude ${FABLE} L`, `claude ${OPUS} L`, `kimi ${K31} L`, `kimi ${K3} L`,
  ]);
  const read = ranking(providers, FABLE_WORSE_AT_L);
  assert.deepEqual(read.slice(0, 4), [`claude ${OPUS} L`, `kimi ${K31} L`, `kimi ${K3} L`, `claude ${FABLE} L`]);
  // Last within its fit only: the tiers above and below still come after the whole of tier L, in their own order.
  assert.ok(read.slice(4).every((c) => !c.endsWith(' L')), read.join('\n'));
});

test('among cells not shown worse the order is what it was, and cells below the minimum or in the share are not moved', () => {
  const providers = [signIn('claude', 5), signIn('kimi', 80)];
  const table = standing({ 'Claude Fable 5.2': { L: cell('below', 0, 3) }, 'Claude Opus 5.5': { L: cell('share', 20, 21) } });
  assert.deepEqual(ranking(providers, table), ranking(providers, STARTING_MODEL_TIERS));
});

test('health outranks the record: a suspect account comes after a healthy one whose cell is shown worse', () => {
  const providers = [signIn('claude', 20), signIn('kimi', 20, { health: [suspect] })];
  const table = standing({ 'Claude Fable 5.2': { L: WORSE }, 'Claude Opus 5.5': { L: WORSE } });
  for (const optimizeFor of ['cost', 'intelligence'] as const) {
    assert.deepEqual(ranking(providers, table, { optimizeFor }).slice(0, 4).map((c) => c.split(' ')[0]),
      ['claude', 'claude', 'kimi', 'kimi'], optimizeFor);
  }
});

test('subscription before key stands: a subscription shown worse still comes before a key that is not', () => {
  const table = standing({ 'Claude Fable 5.2': { M: WORSE }, 'Claude Sonnet 5.5': { M: WORSE } });
  const providers = [deepseekKey(table), signIn('claude')];
  assert.deepEqual(ranking(providers, table, { caller: { size: 'M' } }).slice(0, 2), [`claude ${SONNET} M`, `deepseek ${DEEPSEEK} M`]);
  const d = run({ own: 'codex', level: 'M', table, providers, catalog: { claude: CATALOG.claude } });
  assert.deepEqual(picked(d), ['claude', SONNET, 'M']);
  assert.deepEqual(belowLines(d), []);
  // Between keys the record comes before the price: a key shown worse comes after a dearer one that is not.
  const worseKey = standing({ 'DeepSeek V4.1 Flash': { M: WORSE } });
  const dearer: SubagentProvider = {
    slug: 'openai', billing: 'key', inScope: true, credential: { kind: 'key', presetSlug: 'openai' },
    engines: [{ engine: 'codex', prices: { [SOL]: 10 } }],
  };
  assert.deepEqual(ranking([deepseekKey(worseKey), dearer], worseKey, { caller: { size: 'M' } }).slice(0, 2),
    [`openai ${SOL} M`, `deepseek ${DEEPSEEK} M`]);
});

test('Intelligence: the record sits directly after health, ahead of how high a model reaches', () => {
  // Fable and Opus reach XL, as K3 does; make K3.1 Pro stop at L so it reaches less.
  const table = tableWith({ 'Claude Fable 5.2': { standing: { L: WORSE } }, 'Kimi K3.1 Pro': { tiers: { L: 'high' } } });
  const providers = [signIn('claude', 5), signIn('kimi', 80)];
  const order = ranking(providers, table, { optimizeFor: 'intelligence' });
  assert.deepEqual(order.slice(0, 4), [`claude ${OPUS} L`, `kimi ${K3} L`, `kimi ${K31} L`, `claude ${FABLE} L`]);
});

test('SubAgent routing reads no standing, in any mode', () => {
  for (const optimizeFor of ['cost', 'balance', 'intelligence'] as ModelRoutingOptimizeFor[]) {
    const d = routeSubagent(pool([signIn('claude'), signIn('kimi')], FABLE_WORSE_AT_L, { type: 'general', optimizeFor }));
    assert.equal(d.model, FABLE, optimizeFor);
    assert.equal(d.shownWorse, undefined, optimizeFor);
    assert.ok(d.fallbacks.every((c) => !('worse' in c)), optimizeFor);
  }
});

test('the own-engine rule stands: among the Agent\'s own models at the tier, the one not shown worse is kept', () => {
  const providers = [signIn('claude', 80), signIn('kimi', 5)];
  const before = run({ providers });
  assert.deepEqual(picked(before), ['claude', FABLE, 'L']);
  const d = run({ table: FABLE_WORSE_AT_L, providers });
  assert.deepEqual(picked(d), ['claude', OPUS, 'L']);
  assert.ok(d.reasons.includes("Engine claude: this agent's own engine, which can take the run at tier L"));
  assert.deepEqual(belowLines(d), [FABLE_LINE]);
  // The line comes after the line that says what runs.
  assert.ok(d.reasons.indexOf(FABLE_LINE) > d.reasons.findIndex((r) => r.startsWith('Runs on ') || r.startsWith('Picked ')));
});

test('the own-engine rule stands: an Agent whose only model at the tier is shown worse keeps its run', () => {
  const catalog: RunnerModelCatalog = { claude: [{ value: FABLE, label: 'Fable 5.2' }], kimi: CATALOG.kimi };
  const d = run({ table: FABLE_WORSE_AT_L, providers: [signIn('claude'), signIn('kimi', 5)], catalog });
  assert.deepEqual(picked(d), ['claude', FABLE, 'L']);
  assert.deepEqual(belowLines(d), []);
});

test('a row ranked last is named where the router says why its pick came first, and only when it would have come first', () => {
  // A Codex Agent has nothing at L: the ranking decides, and without the record Fable would have led it.
  const d = run({ own: 'codex', table: FABLE_WORSE_AT_L, providers: [signIn('codex'), signIn('claude'), signIn('kimi')] });
  assert.deepEqual(picked(d), ['claude', OPUS, 'L']);
  assert.deepEqual(belowLines(d), [FABLE_LINE]);
  assert.ok(d.reasons.indexOf(FABLE_LINE) > d.reasons.findIndex((r) => r.startsWith('Picked ')));
  // A row that would have come after the pick anyway is not named.
  const late = run({ own: 'codex', table: standing({ 'Kimi K3': { L: WORSE } }), providers: [signIn('claude'), signIn('kimi')] });
  assert.deepEqual(picked(late), ['claude', FABLE, 'L']);
  assert.deepEqual(belowLines(late), []);
  // Nor one the Agent's own engine kept the run from, whatever its record: here Kimi would have led the ranking.
  const own = run({ table: standing({ 'Kimi K3.1 Pro': { L: WORSE } }), providers: [signIn('kimi', 5), signIn('claude', 80)] });
  assert.deepEqual(picked(own), ['claude', FABLE, 'L']);
  assert.deepEqual(belowLines(own), []);
});

test('the presumption moves an XL run too, and its line says until when', () => {
  const providers = [signIn('claude')];
  const d = run({ level: 'XL', table: FABLE_WORSE_AT_L, providers });
  assert.deepEqual(picked(d), ['claude', OPUS, 'XL']);
  assert.deepEqual(belowLines(d), [`${FABLE_LINE}, so it ranks last at tier XL too until it has 15 first runs there`]);
  const own = run({ level: 'XL', table: standing({ 'Claude Fable 5.2': { L: WORSE, XL: cell('below', 14, 15) } }), providers });
  assert.deepEqual(picked(own), ['claude', FABLE, 'XL']);
  assert.deepEqual(belowLines(own), []);
});

test('a key\'s own list reads the record; a model the owner tiered by hand does not', () => {
  const table = standing({ 'DeepSeek V4.1 Flash': { M: WORSE } });
  const marked = (ownerTiers: unknown, shipped = PRESET) =>
    keyModelRows([{ value: DEEPSEEK, label: DEEPSEEK } as ProviderPresetModel], shipped, ownerTiers, table).map((r) => r.worse?.tier ?? null);
  assert.deepEqual(marked(null), ['M']);
  assert.deepEqual(marked({ [DEEPSEEK]: 'M' }, []), [null]);
  const catalog: RunnerModelCatalog = { claude: [{ value: FABLE, label: 'Fable 5.2' }, { value: OPUS, label: 'Opus 5.5' }] };
  const hand = routeTaskRun({
    task: { modelHint: 'L' }, baseline: { provider: 'claude', model: null, effort: null }, history: [],
    environment: { runtime: 'claude', modelCatalog: catalog },
    pool: pool([signIn('claude')], FABLE_WORSE_AT_L, { modelCatalog: catalog, caller: {}, builtinModelTiers: { claude: { [FABLE]: 'L' } } }),
  });
  // The owner's tier takes Fable out of the table's rows: only the table's Opus stands ahead of it, by position.
  assert.deepEqual(belowLines(hand), []);
});

test('the Adaptive tiers switch off reads no standing and applies no re-run rule', () => {
  const d = run({ table: FABLE_WORSE_AT_L, providers: [signIn('claude')], over: { adaptive: false } });
  assert.deepEqual(picked(d), ['claude', FABLE, 'L']);
  assert.deepEqual(belowLines(d), []);
  const again = run({ level: 'L', providers: [signIn('claude')], over: { adaptive: false, history: [failedRun(FABLE, 'L')] } });
  assert.deepEqual(picked(again), ['claude', FABLE, 'XL']);
  assert.deepEqual(notAgain(again), []);
});

// ── the re-run rule (§6.4) ──────────────────────────────────────────────────────────────────

test('an escalated run avoids the row that just failed, and the Agent\'s own engine keeps it on its next model', () => {
  // Run 1 failed on Fable at L; at XL the Agent's own Fable would be kept again. Kimi has more quota left.
  const d = run({ providers: [signIn('claude', 80), signIn('kimi', 5)], over: { history: [failedRun(FABLE, 'L')] } });
  assert.deepEqual([d.level, ...picked(d)], ['XL', 'claude', OPUS, 'XL']);
  assert.deepEqual(d.reasons.slice(0, 2), [
    '[escalate] Tier XL — raised after run 1 (L) failed',
    'Not Claude Fable 5.2 again: run 1 failed on it',
  ]);
  assert.ok(d.reasons.includes("Engine claude: this agent's own engine, which can take the run at tier XL"));
  assert.equal(d.policyVersion, 10);
});

test('at the highest tier too, and after every kind of failure', () => {
  for (const outcome of ['FAILED', 'ACCEPTANCE_FAILED', 'VERIFICATION_FAILED', 'SENT_BACK'] as const) {
    const d = run({ level: 'XL', providers: [signIn('claude')], over: { history: [failedRun(FABLE, 'XL', { outcome })] } });
    assert.deepEqual(picked(d), ['claude', OPUS, 'XL'], outcome);
    assert.deepEqual(notAgain(d), ['Not Claude Fable 5.2 again: run 1 failed on it'], outcome);
  }
});

test('the row is avoided on every account and spelling, and subscription before key holds among the others', () => {
  // A promoted DeepSeek serves M and L on its key; run 1 failed on it at M, as it ran on a free subscription spelling.
  const table = tableWith({ 'DeepSeek V4.1 Flash': { tiers: { S: 'low', M: 'medium', L: 'high' }, baseTiers: { S: 'low', M: 'medium' } } });
  const history = [failedRun('opencode/deepseek-v4-1-flash-free', 'M', { runtime: 'opencode' })];
  const catalog: RunnerModelCatalog = { claude: [{ value: SONNET, label: 'Sonnet 5.5' }], kimi: CATALOG.kimi };
  // The Agent is on that key: its own engine holds the failed row at L, so it does not keep the run, and the
  // ranking takes a subscription before any key.
  const d = run({
    own: 'deepseek', level: 'M', table, catalog, providers: [deepseekKey(table), signIn('kimi', 80)],
    over: { history, baseline: { provider: 'deepseek', engine: 'opencode', model: null, effort: null } },
  });
  assert.deepEqual([d.level, ...picked(d)], ['L', 'kimi', K31, 'L']);
  assert.deepEqual(notAgain(d), ['Not DeepSeek V4.1 Flash again: run 1 failed on it']);
  assert.equal(d.reasons.some((r) => r.startsWith("Engine opencode: this agent's own engine")), false);
});

test('among the rest the money rule holds: another subscription before a key, and a key before the row that failed', () => {
  const table = tableWith({ 'DeepSeek V4.1 Flash': { tiers: { S: 'low', M: 'medium', L: 'high' }, baseTiers: { S: 'low', M: 'medium' } } });
  const catalog: RunnerModelCatalog = { claude: [{ value: FABLE, label: 'Fable 5.2' }], kimi: CATALOG.kimi };
  const history = [failedRun(FABLE, 'L')];
  const both = run({ table, catalog, providers: [deepseekKey(table), signIn('claude', 5), signIn('kimi', 80)], over: { history } });
  assert.deepEqual([both.level, both.provider, both.model], ['XL', 'kimi', K31]);
  // Nothing but a key beside the failed row: the key takes the run, one tier below, though the subscription has room.
  const keyOnly = run({ table, catalog, providers: [deepseekKey(table), signIn('claude', 5)], over: { history } });
  assert.deepEqual([keyOnly.level, ...picked(keyOnly)], ['XL', 'deepseek', DEEPSEEK, 'L']);
  assert.deepEqual(notAgain(keyOnly), ['Not Claude Fable 5.2 again: run 1 failed on it']);
});

test('"in reach" is the one-tier floor: with no other model in the asked tier, the one a tier below takes the escalated run', () => {
  // Sonnet stops at M. Opus ran a task asked M and failed: at L the only other candidate in reach is a tier down.
  const catalog: RunnerModelCatalog = { claude: [{ value: OPUS, label: 'Opus 5.5' }, { value: SONNET, label: 'Sonnet 5.5' }] };
  const d = run({ level: 'M', catalog, providers: [signIn('claude')], over: { history: [failedRun(OPUS, 'M')] } });
  assert.deepEqual([d.level, ...picked(d)], ['L', 'claude', SONNET, 'M']);
  assert.deepEqual(notAgain(d), ['Not Claude Opus 5.5 again: run 1 failed on it']);
});

test('a fit line about the row set aside is not said of what runs instead', () => {
  // Nothing in tier M but the failed row's L: the router's line about the tier above is about that row.
  const catalog: RunnerModelCatalog = { claude: [{ value: OPUS, label: 'Opus 5.5' }], codex: CATALOG.codex };
  const table = tableWith({ 'GPT-6.2 Sol': { tiers: { S: 'low' } } });
  const d = run({
    own: 'codex', level: 'M', table, catalog, providers: [signIn('codex'), signIn('claude')],
    over: { history: [failedRun(OPUS, 'S', { ranLevel: null })] },
  });
  assert.deepEqual([d.level, ...picked(d)], ['M', 'codex', SOL, 'S']);
  assert.equal(d.reasons.some((r) => r.startsWith('Nothing in tier M')), false, d.reasons.join(' | '));
});

test('when nothing else in reach can run, the row runs again and no line claims otherwise', () => {
  const catalog: RunnerModelCatalog = { claude: [{ value: FABLE, label: 'Fable 5.2' }] };
  const d = run({ catalog, providers: [signIn('claude')], over: { history: [failedRun(FABLE, 'L')] } });
  assert.deepEqual(picked(d), ['claude', FABLE, 'XL']);
  assert.deepEqual(notAgain(d), []);
});

test('only an escalated run avoids it: not after a run that ended well, or one that is not counted', () => {
  const providers = [signIn('claude')];
  const ok = run({ providers, over: { history: [failedRun(FABLE, 'L', { outcome: 'OK', status: 'SUCCEEDED' })] } });
  assert.deepEqual(picked(ok), ['claude', FABLE, 'L']);
  const limit = run({ providers, over: { history: [failedRun(FABLE, 'L', { notCounted: 'usage-limit' })] } });
  assert.deepEqual(picked(limit), ['claude', FABLE, 'L']);
  assert.deepEqual([...notAgain(ok), ...notAgain(limit)], []);
  // A usage limit after the failure: the run that failed is still the one avoided.
  const after = run({ providers, over: { history: [failedRun(OPUS, 'L', { ordinal: 2, notCounted: 'usage-limit' }), failedRun(FABLE, 'L')] } });
  assert.deepEqual(picked(after), ['claude', OPUS, 'XL']);
  assert.deepEqual(notAgain(after), ['Not Claude Fable 5.2 again: run 1 failed on it']);
});

test('a model no row holds is kept off by its own id', () => {
  const catalog: RunnerModelCatalog = { claude: [{ value: 'claude-next', label: 'Next' }], kimi: CATALOG.kimi };
  const d = run({
    catalog, providers: [signIn('claude'), signIn('kimi')],
    // Run 1 ran the untiered default of the Agent's engine when nothing in tier L could.
    over: { history: [failedRun('claude-next', 'L', { ranLevel: null })] },
  });
  assert.equal(d.provider, 'kimi');
  // XL candidates exist on Kimi, so the untiered default is not reached anyway; with none, it is set aside by id.
  const only: RunnerModelCatalog = { claude: [{ value: 'claude-next', label: 'Next' }], codex: [{ value: 'gpt-next', label: 'GPT Next' }] };
  const untiered = run({
    catalog: only, providers: [signIn('claude'), signIn('codex')],
    over: { history: [failedRun('claude-next', 'L', { ranLevel: null })] },
  });
  assert.equal(untiered.model, 'gpt-next');
  assert.deepEqual(notAgain(untiered), ['Not Next again: run 1 failed on it']);
});

test('a verification\'s other engine is picked among what the re-run rule leaves', () => {
  const d = run({
    providers: [signIn('claude'), signIn('kimi')],
    over: { history: [failedRun(K31, 'L', { runtime: 'kimi' })], engines: { verifiedRunEngine: 'claude' } },
  });
  assert.deepEqual([d.provider, d.model], ['kimi', K3]);
  assert.deepEqual(notAgain(d), ['Not Kimi K3.1 Pro again: run 1 failed on it']);
});

test('both rules at once: the failed row is set aside and a shown-worse row waits behind the rest', () => {
  const table = standing({ 'Claude Opus 5.5': { XL: cell('worse', 5, 16) } });
  const d = run({ table, providers: [signIn('claude'), signIn('kimi')], over: { history: [failedRun(FABLE, 'L')] } });
  // Fable just failed and Opus is shown worse at XL: the Agent's own engine still keeps its run, on Opus.
  assert.deepEqual(picked(d), ['claude', OPUS, 'XL']);
  const codex = run({ own: 'codex', table, providers: [signIn('claude'), signIn('kimi')], over: { history: [failedRun(FABLE, 'L')] } });
  assert.deepEqual(picked(codex), ['kimi', K31, 'XL']);
  assert.deepEqual(belowLines(codex), ['Claude Opus 5.5 is below the other tier XL models (5 of 16 first runs passed)']);
});

test('a task pinned to an engine avoids the row within that engine\'s pool', () => {
  const d = run({
    providers: [signIn('claude'), signIn('kimi')],
    over: { task: { modelHint: 'L', engine: 'kimi' }, history: [failedRun(K31, 'L', { runtime: 'kimi' })] },
  });
  assert.deepEqual([d.provider, d.model], ['kimi', K3]);
});

test('a task pinned to a model is not routed, and runs it again', () => {
  const d = run({ providers: [signIn('claude')], over: { task: { model: FABLE }, history: [failedRun(FABLE, 'L')] } });
  assert.equal(d.model, FABLE);
  assert.deepEqual(notAgain(d), []);
});

test('Gemini rows rank last the same way on Antigravity\'s own ids', () => {
  const catalog: RunnerModelCatalog = {
    antigravity: [{ value: `${NEON}-high`, label: 'Neon' }, { value: 'gemini-4-carbon-high', label: 'Carbon' }],
  };
  const d = run({ own: 'antigravity', catalog, table: standing({ 'Gemini 4 Neon': { L: WORSE } }), providers: [signIn('antigravity')] });
  assert.equal(d.model, 'gemini-4-carbon-high');
  assert.deepEqual(belowLines(d), ['Gemini 4 Neon is below the other tier L models (7 of 16 first runs passed)']);
});
