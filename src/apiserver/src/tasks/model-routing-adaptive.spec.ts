/**
 * What routing reads of a row's adjustment state (docs/model-tier-adaptive-design.md §4.6, §7.3): a benched row gives
 * no candidate, on an engine's catalogue and on a key's own list, for a SubAgent and for a task run, and still runs
 * when named; and a key's own list follows a row that performance moved, by the rule of §7.3 and its table. Pure: no
 * case holds a database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProviderPresetModel, RunnerModelCatalog } from '@orbit/shared';

import { keyModelRows } from '../runner-api/subagent-route';
import { modelTierRow, STARTING_MODEL_TIERS } from '../test-support/starting-model-tiers';
import {
  benchedReason,
  keyListTiers,
  routeSubagent,
  routeTaskRun,
  type ModelRoutingInput,
  type SubagentProvider,
  type SubagentRoutingInput,
} from './model-routing';
import type { ModelTierCellStanding, ModelTierMap, ModelTierRow } from './model-tier-table';

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const OPUS = 'claude-opus-5-5';

const cell = (state: ModelTierCellStanding['state'], passes: number, samples: number): ModelTierCellStanding => ({
  state, since: '2026-12-03T04:00:00.000Z', queue: null, passes, samples, effectivePasses: passes, effectiveSamples: samples, open: 0,
});

/** The starting table with the rows named replaced by `change` of them. */
const tableWith = (change: Record<string, Partial<ModelTierRow>>): ModelTierRow[] =>
  STARTING_MODEL_TIERS.map((row) => (change[row.name] ? { ...row, ...change[row.name] } : row));

const BENCHED_AT = new Date('2026-12-03T04:00:00Z');
/** Claude Haiku 5.5, whose only tier is S, benched on 6 of 21 first runs. */
const HAIKU_BENCHED = tableWith({
  'Claude Haiku 5.5': { benchedAt: BENCHED_AT, standing: { S: cell('worse', 6, 21) } },
});
const BENCH_LINE = 'Benched: below the other tier S models (6 of 21 first runs passed)';

const CATALOG: RunnerModelCatalog = {
  claude: [
    { value: HAIKU, label: 'Haiku 5.5' },
    { value: SONNET, label: 'Sonnet 5.5' },
    { value: OPUS, label: 'Opus 5.5' },
  ],
};

const claude = (over: Partial<SubagentProvider> = {}): SubagentProvider => ({
  slug: 'claude', billing: 'subscription', inScope: true, credential: { kind: 'login', engine: 'claude' }, engines: [{ engine: 'claude' }],
  account: { quota: null }, ...over,
});

function input(over: Partial<SubagentRoutingInput> = {}): SubagentRoutingInput {
  return {
    type: 'general', definitionName: 'general', caller: { size: 'S' }, definition: {}, optimizeFor: 'cost',
    parent: { engine: 'claude', provider: 'claude', model: OPUS, effort: 'high' },
    providers: [claude()], blockedProviders: [], engines: { claude: { installed: true } },
    modelCatalog: CATALOG, modelTiers: HAIKU_BENCHED,
    ...over,
  };
}

const removedOf = (decision: ReturnType<typeof routeSubagent>, model: string) =>
  decision.candidates.filter((c) => c.model === model).map((c) => c.reason);

// ── the bench (§4.6) ────────────────────────────────────────────────────────────────────────

test('the reason names the tier and the first runs the job last counted; without a standing, the tier alone', () => {
  const [haiku] = HAIKU_BENCHED.filter((row) => row.name === 'Claude Haiku 5.5');
  assert.equal(benchedReason(haiku), BENCH_LINE);
  assert.equal(benchedReason({ ...haiku, standing: null }), 'Benched: below the other tier S models');
  assert.equal(benchedReason({ ...haiku, standing: { S: cell('worse', 0, 0) } }), 'Benched: below the other tier S models');
  assert.equal(benchedReason({ ...haiku, benchedAt: null }), null);
  assert.equal(benchedReason(null), null);
});

test('a benched row gives no candidate on an engine\'s catalogue: the tier goes to the next row, and the removal says why', () => {
  // Position 1 is Sonnet at S; put Haiku first so that only the bench keeps it from the pick.
  const haikuFirst = HAIKU_BENCHED.map((row) => (
    row.name === 'Claude Haiku 5.5' ? { ...row, position: 0 } : row));
  const benched = routeSubagent(input({ modelTiers: haikuFirst }));
  assert.deepEqual([benched.model, benched.effort, benched.pickLevel], [SONNET, 'low', 'S']);
  assert.deepEqual(removedOf(benched, HAIKU), [BENCH_LINE]);
  assert.ok(!benched.fallbacks.some((c) => c.model === HAIKU), 'nor is it a fallback');

  // The same table without the bench picks Haiku: the bench is what removed it.
  const unbenched = routeSubagent(input({ modelTiers: haikuFirst.map((row) => ({ ...row, benchedAt: null })) }));
  assert.equal(unbenched.model, HAIKU);
  assert.deepEqual(removedOf(unbenched, HAIKU), []);
});

test('a benched model does not come back as the untiered default of an engine it was the only tiered model of', () => {
  const only: RunnerModelCatalog = { claude: [{ value: HAIKU, label: 'Haiku 5.5' }] };
  const none = routeSubagent(input({ modelCatalog: only, runtimeDefaultModels: { claude: HAIKU } }));
  assert.deepEqual([none.model, none.provider], [null, null]);
  assert.deepEqual(none.candidates.map((c) => [c.model, c.reason]), [[HAIKU, BENCH_LINE]]);

  // Beside a model no row tiers, that one is the engine's untiered default; the benched one stays out, default or not.
  const beside: RunnerModelCatalog = { claude: [{ value: HAIKU, label: 'Haiku 5.5' }, { value: 'claude-next', label: 'Next' }] };
  const other = routeSubagent(input({ modelCatalog: beside, runtimeDefaultModels: { claude: HAIKU } }));
  assert.deepEqual([other.model, other.pickLevel], ['claude-next', null]);
  assert.deepEqual(removedOf(other, HAIKU), [BENCH_LINE]);
});

test('a benched model still runs when it is named, and where the owner tiered it by hand', () => {
  const named = routeSubagent(input({ caller: { model: HAIKU } }));
  assert.deepEqual([named.tierSource, named.model, named.provider], ['named-model', HAIKU, 'claude']);
  assert.deepEqual(named.candidates, []);

  const owned = routeSubagent(input({ modelCatalog: { claude: [{ value: HAIKU, label: 'Haiku 5.5' }] }, builtinModelTiers: { claude: { [HAIKU]: 'S' } } }));
  assert.deepEqual([owned.model, owned.pickLevel], [HAIKU, 'S']);
  assert.deepEqual(owned.candidates, []);
});

test('a later version that inherits a benched row is removed with it', () => {
  const table = [...STARTING_MODEL_TIERS, { ...modelTierRow(20, 'Fixture 1', { S: 'low' }, ['fixture-1']), benchedAt: BENCHED_AT }];
  const catalog: RunnerModelCatalog = { claude: [{ value: 'fixture-2', label: 'Fixture 2' }, { value: SONNET, label: 'Sonnet 5.5' }] };
  const decision = routeSubagent(input({ modelCatalog: catalog, modelTiers: table }));
  assert.equal(decision.model, SONNET);
  assert.deepEqual(removedOf(decision, 'fixture-2'), ['Benched: below the other tier S models']);
});

test('a task run does not start on a benched row, the Agent\'s own engine included', () => {
  const value: ModelRoutingInput = {
    task: { modelHint: 'S' },
    baseline: { provider: 'claude', model: null, effort: 'max' },
    history: [],
    environment: { runtime: 'claude', modelCatalog: CATALOG },
  };
  const pool: SubagentRoutingInput = {
    ...input({ caller: {}, engines: null }), type: 'task', definitionName: 'the task',
    // Haiku before Sonnet in the table: unbenched, it is the own engine's pick at S.
    modelTiers: HAIKU_BENCHED.map((row) => (row.name === 'Claude Haiku 5.5' ? { ...row, position: 0 } : row)),
  };
  const benched = routeTaskRun({ ...value, pool });
  assert.deepEqual([benched.level, benched.model, benched.effort, benched.pickLevel], ['S', SONNET, 'low', 'S']);
  // Without the standing too, which a task run reads for the order within the tier.
  const free = routeTaskRun({ ...value, pool: { ...pool, modelTiers: pool.modelTiers.map((row) => ({ ...row, benchedAt: null, standing: null })) } });
  assert.equal(free.model, HAIKU);
});

// ── a key's own list (§7.3) ─────────────────────────────────────────────────────────────────

const row = (tiers: ModelTierMap, baseTiers: ModelTierMap | null): ModelTierRow =>
  ({ ...modelTierRow(1, 'Row', tiers, ['row-1']), baseTiers });
const S = 'low', M = 'medium', L = 'high', XL = 'max';

test('the rule as §7.3 states it: up to the row\'s top where the list stands at the base top, down to the top where it stands above', () => {
  // With no automatic change in effect nothing differs from the one tier the list gives.
  assert.deepEqual(keyListTiers('M', row({ S, M, L }, null)), ['M']);
  assert.deepEqual(keyListTiers('M', null), ['M']);
  // Promoted above the base, and the list stands at the base's top: it serves from there up to the row's top.
  assert.deepEqual(keyListTiers('M', row({ S, M, L }, { S, M })), ['M', 'L']);
  assert.deepEqual(keyListTiers('S', row({ S, M }, { S })), ['S', 'M']);
  // Promoted, but the list stands lower than the base's top: it was not part of the trial.
  assert.deepEqual(keyListTiers('S', row({ S, M, L }, { S, M })), ['S']);
  // Demoted below where the list stands: it moves down to the row's new top.
  assert.deepEqual(keyListTiers('M', row({ S }, { S, M })), ['S']);
  assert.deepEqual(keyListTiers('XL', row({ L }, { L, XL })), ['L']);
  // Demoted, and the list stands at or below the new top: nothing changes.
  assert.deepEqual(keyListTiers('S', row({ S, M, L }, { S, M, L, XL })), ['S']);
  assert.deepEqual(keyListTiers('L', row({ L }, { L, XL })), ['L']);
});

const DEEPSEEK = 'DeepSeek V4.1 Flash';
const KIMI = 'Kimi K3';
const KIMI_PRO = 'Kimi K3.1 Pro';
/** The `deepseek` key's preset, which ships `deepseek-flash` at tier M. */
const PRESET: ProviderPresetModel[] = [{ value: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', tier: 'M' } as ProviderPresetModel];
const listed = (...ids: string[]) => ids.map((value) => ({ value, label: value }) as ProviderPresetModel);
const levels = (
  ids: string[], table: readonly ModelTierRow[], shipped: ProviderPresetModel[] = [], ownerTiers: unknown = null,
) => keyModelRows(listed(...ids), shipped, ownerTiers, table).map((r) => [r.model, r.level, r.source]);

test('the five cases of §7.3\'s table, on a key\'s own list', () => {
  // deepseek-flash on the deepseek key (preset M); the row S, M is promoted to S, M, L: M and L.
  assert.deepEqual(levels(['deepseek-flash'], STARTING_MODEL_TIERS, PRESET), [['deepseek-flash', 'M', 'catalogue']]);
  assert.deepEqual(
    levels(['deepseek-flash'], tableWith({ [DEEPSEEK]: { tiers: { S, M, L }, baseTiers: { S, M } } }), PRESET),
    [['deepseek-flash', 'M', 'catalogue'], ['deepseek-flash', 'L', 'catalogue']]);
  // The same; the row is demoted to S: S, although the preset ships M.
  assert.deepEqual(
    levels(['deepseek-flash'], tableWith({ [DEEPSEEK]: { tiers: { S }, baseTiers: { S, M } } }), PRESET),
    [['deepseek-flash', 'S', 'catalogue']]);
  // kimi-k3 on a Moonshot key (the row's lowest, S); the row S, M, L, XL loses XL: S.
  assert.deepEqual(
    levels(['kimi-k3'], tableWith({ [KIMI]: { tiers: { S, M: 'high', L }, baseTiers: { S, M: 'high', L, XL } } })),
    [['kimi-k3', 'S', 'catalogue']]);
  // kimi-k3.1-pro on that key (L); its row L, XL loses XL: L. Later it loses L and becomes M: M.
  assert.deepEqual(
    levels(['kimi-k3.1-pro'], tableWith({ [KIMI_PRO]: { tiers: { L }, baseTiers: { L, XL } } })),
    [['kimi-k3.1-pro', 'L', 'catalogue']]);
  assert.deepEqual(
    levels(['kimi-k3.1-pro'], tableWith({ [KIMI_PRO]: { tiers: { M }, baseTiers: { L, XL } } })),
    [['kimi-k3.1-pro', 'M', 'catalogue']]);
  // A key model at its row's lowest tier S; the row S, M is promoted to S, M, L: S.
  assert.deepEqual(
    levels(['deepseek-flash'], tableWith({ [DEEPSEEK]: { tiers: { S, M, L }, baseTiers: { S, M } } })),
    [['deepseek-flash', 'S', 'catalogue']]);
});

test('the owner\'s own tier is not moved, and the owner\'s model is not benched with its row', () => {
  const promoted = tableWith({ [DEEPSEEK]: { tiers: { S, M, L }, baseTiers: { S, M } } });
  assert.deepEqual(levels(['deepseek-flash'], promoted, [], { 'deepseek-flash': 'M' }), [['deepseek-flash', 'M', 'owner']]);

  const benched = tableWith({ [DEEPSEEK]: { tiers: { S }, benchedAt: BENCHED_AT, standing: { S: cell('worse', 6, 21) } } });
  const marks = (shipped: ProviderPresetModel[], ownerTiers: unknown) =>
    keyModelRows(listed('deepseek-flash'), shipped, ownerTiers, benched).map((r) => [r.level, r.benched ?? null]);
  assert.deepEqual(marks([], null), [['S', BENCH_LINE]]);
  // A learned change outranks the preset's shipped tier: the preset's model is benched with its row.
  assert.deepEqual(marks(PRESET, null), [['M', BENCH_LINE]]);
  assert.deepEqual(marks([], { 'deepseek-flash': 'M' }), [['M', null]]);
});

test('routing a key\'s list: the promoted model takes the tier it earned, and a benched one is removed', () => {
  const key = (table: readonly ModelTierRow[]): SubagentProvider => ({
    slug: 'deepseek', billing: 'key', inScope: true, credential: { kind: 'key', presetSlug: 'deepseek' },
    engines: [{ engine: 'claude', models: keyModelRows(listed('deepseek-flash'), PRESET, null, table) }],
  });
  const at = (table: readonly ModelTierRow[], size: 'L' | 'S') =>
    routeSubagent(input({ providers: [key(table)], caller: { size }, modelTiers: table, modelCatalog: null }));

  // Tier L: before the promotion the model is one tier below; after it, it is in the asked tier.
  const before = at(STARTING_MODEL_TIERS, 'L');
  assert.deepEqual([before.model, before.pickLevel], ['deepseek-flash', 'M']);
  const after = at(tableWith({ [DEEPSEEK]: { tiers: { S, M, L }, baseTiers: { S, M } } }), 'L');
  assert.deepEqual([after.model, after.pickLevel], ['deepseek-flash', 'L']);

  const benched = at(tableWith({ [DEEPSEEK]: { tiers: { S }, benchedAt: BENCHED_AT, standing: { S: cell('worse', 6, 21) } } }), 'S');
  assert.equal(benched.model, null);
  assert.deepEqual(removedOf(benched, 'deepseek-flash'), [BENCH_LINE]);
});
