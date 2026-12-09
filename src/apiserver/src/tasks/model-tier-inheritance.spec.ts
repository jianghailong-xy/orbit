/**
 * A later version inherits its predecessor row's tiers (matchCatalogue, docs/model-tier-table-design.md §3 step 3 and
 * §7 A2), over the ids that design lists from the HPC runner's catalogue of 2026-12-02 and its own table, which has the
 * GPT-5.6 rows and no successor of them (GPT_5_6_MODEL_TIERS).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GPT_5_6_MODEL_TIERS, modelTierRow } from '../test-support/starting-model-tiers';
import { matchCatalogue, subagentEngineRows, type SubagentRoutingInput } from './model-routing';

/** The ids the table names itself. */
const OWN = [
  'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-opus-5-5', 'claude-haiku-5-5',
  'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'kimi-k3', 'kimi-code/k3', 'kimi-k3.1-pro',
  'gemini-4-neon', 'gemini-3.8-flash', 'gemini-pro-orchestrator-neon', 'deepseek-flash',
  '["deepseek-official","deepseek-flash"]',
];
const INHERITING: Record<string, string> = {
  'gpt-6.2-sol': 'GPT-5.6 Sol', 'gpt-6.1-terra': 'GPT-5.6 Terra', 'gpt-6-luna': 'GPT-5.6 Luna',
};
const UNTIERED = [
  'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6.2-astra', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-3.1-pro',
  'gemini-3.7-flash', 'gemini-3.6-flash', 'kimi-k3.1-pro-highspeed', 'deepseek-v4-pro', 'deepseek-v4-flash',
  'qwen4-max', 'glm-5.3', 'gpt-oss-120b',
];
/** The older GPT-6 Sols come first, so that catalogue order is not what picks the newest. */
const HPC = [...UNTIERED, ...OWN, ...Object.keys(INHERITING)];

const rowsOf = (ids: string[], over: Partial<SubagentRoutingInput> = {}, engine = 'opencode') => subagentEngineRows(
  { engine },
  {
    modelCatalog: { [engine]: ids.map((value) => ({ value, label: value, reasoningLevels: ['low', 'medium', 'high'] })) },
    modelTiers: GPT_5_6_MODEL_TIERS,
    ...over,
  },
);
const matched = (ids: string[], table = GPT_5_6_MODEL_TIERS, engine?: string) =>
  matchCatalogue(ids, table, engine).map((match) => [match.row?.name ?? null, match.inheritedFrom]);

test('HPC catalogue 2026-12-02: the newest GPT-6 Sol, Terra and Luna inherit the GPT-5.6 rows; nothing else does', () => {
  const matches = matchCatalogue(HPC, GPT_5_6_MODEL_TIERS);
  assert.equal(matches.length, HPC.length);
  assert.deepEqual(
    Object.fromEntries(HPC.flatMap((id, i) => (matches[i].inheritedFrom ? [[id, matches[i].inheritedFrom]] : []))),
    INHERITING,
  );
  for (const [i, id] of HPC.entries()) {
    if (id in INHERITING) assert.equal(matches[i].row?.name, INHERITING[id], id);
    if (OWN.includes(id)) assert.ok(matches[i].row && matches[i].inheritedFrom === null, id);
    // gemini-4-hydrogen and -carbon are another name than gemini-4-neon at its version; gpt-6.1-sol and gpt-6-sol
    // are older than the gpt-6.2-sol that inherits.
    if (UNTIERED.includes(id)) assert.deepEqual(matches[i], { row: null, inheritedFrom: null }, id);
  }
});

test('HPC catalogue 2026-12-02: an inherited model sits just before its predecessor in each tier, marked', () => {
  const rows = rowsOf(HPC);
  for (const level of ['S', 'M'] as const) {
    const tier = rows.filter((row) => row.level === level).map((row) => row.model);
    for (const [heir, predecessor] of [['gpt-6.2-sol', 'gpt-5.6-sol'], ['gpt-6.1-terra', 'gpt-5.6-terra'], ['gpt-6-luna', 'gpt-5.6-luna']]) {
      assert.equal(tier.indexOf(heir), tier.indexOf(predecessor) - 1, `${level}: ${heir} just before ${predecessor}`);
    }
  }
  // The row's efforts, and its name on the inherited rows only.
  assert.deepEqual(rows.filter((row) => row.model === 'gpt-6.2-sol'), [
    { model: 'gpt-6.2-sol', level: 'S', effort: 'low', inheritedFrom: 'GPT-5.6 Sol' },
    { model: 'gpt-6.2-sol', level: 'M', effort: 'medium', inheritedFrom: 'GPT-5.6 Sol' },
  ]);
  assert.deepEqual([...new Set(rows.filter((row) => row.inheritedFrom).map((row) => row.model))].sort(),
    Object.keys(INHERITING).sort());
  for (const id of UNTIERED) assert.deepEqual(rows.filter((row) => row.model === id).map((row) => row.level), [null], id);
});

test('an inherited model takes every tier of its row, with the row\'s predecessor absent from the catalogue too', () => {
  assert.deepEqual(rowsOf(['kimi-k4']).map((row) => [row.level, row.effort, row.inheritedFrom]), [
    ['S', 'low', 'Kimi K3'], ['M', 'high', 'Kimi K3'], ['L', 'high', 'Kimi K3'], ['XL', 'high', 'Kimi K3'],
  ]);
});

test('predecessor: the nearest lower version of the template; a row\'s own id never inherits', () => {
  const table = [...GPT_5_6_MODEL_TIERS, modelTierRow(15, 'GPT-6.1 Sol', { L: 'high' }, ['gpt-6.1-sol'])];
  assert.deepEqual(matched(['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-6.0.1-sol', 'gpt-5.5-sol'], table), [
    ['GPT-6.1 Sol', 'GPT-6.1 Sol'],
    ['GPT-6.1 Sol', null],
    // 6 is 6.0, below 6.0.1: only the newer of the two inherits GPT-5.6 Sol.
    [null, null],
    ['GPT-5.6 Sol', 'GPT-5.6 Sol'],
    [null, null],
  ]);
});

test('every spelling of the one version that inherits does; the tier rows take the first the catalogue lists', () => {
  const ids = ['openai/gpt-6.2-sol', 'gpt-6-2-sol', 'kimi-code/k4-pro'];
  assert.deepEqual(matched(ids), [
    ['GPT-5.6 Sol', 'GPT-5.6 Sol'], ['GPT-5.6 Sol', 'GPT-5.6 Sol'], ['Kimi K3.1 Pro', 'Kimi K3.1 Pro'],
  ]);
  assert.deepEqual(rowsOf(ids).filter((row) => row.level === 'S').map((row) => row.model), ['openai/gpt-6.2-sol']);
  // Antigravity's level suffix is dropped before the version is read.
  assert.deepEqual(matched(['gpt-6.2-sol-high'], GPT_5_6_MODEL_TIERS, 'antigravity'), [['GPT-5.6 Sol', 'GPT-5.6 Sol']]);
});

test('the owner\'s tier replaces an inherited one, and is not marked inherited', () => {
  const rows = rowsOf(['gpt-6.2-sol', 'gpt-5.6-sol'], { builtinModelTiers: { opencode: { 'gpt-6.2-sol': 'L' } } });
  assert.deepEqual(rows.filter((row) => row.model === 'gpt-6.2-sol'), [{ model: 'gpt-6.2-sol', level: 'L', effort: 'high' }]);
});
