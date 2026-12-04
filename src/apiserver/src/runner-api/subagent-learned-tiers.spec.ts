/**
 * The Tier column marks a tier performance set (`learned`, docs/model-tier-adaptive-design.md §7.6): on an engine's
 * catalogue and on a key's own list, never on the owner's tier, and nowhere while no row has an automatic change.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ModelQuality, ProviderPresetModel, RunnerModelInfo } from '@orbit/shared';

import type { BuiltinModelTiers, SubagentProviderEngine } from '../tasks/model-routing';
import type { ModelTierRow } from '../tasks/model-tier-table';
import { modelTierRow } from '../test-support/starting-model-tiers';
import { keyModelRows, providerTierModels } from './subagent-route';

const NO_QUALITY: ModelQuality = {
  subagent: { averageRating: null, ratedCount: 0, runCount: 0, raters: [] },
  tasks: { firstPassRate: null, firstPassTaskCount: 0, completedTaskCount: 0 },
};

/** Promoted: S, M by a person, L by performance. */
const FLASH: ModelTierRow = {
  ...modelTierRow(1, 'Flash', { S: 'low', M: 'medium', L: 'high' }, ['fixture-flash']),
  baseTiers: { S: 'low', M: 'medium' },
};
/** Demoted twice: S to XL by a person, then XL and L removed. */
const K3: ModelTierRow = {
  ...modelTierRow(2, 'K3', { S: 'low', M: 'high' }, ['fixture-k3']),
  baseTiers: { S: 'low', M: 'high', L: 'high', XL: 'max' },
};
/** Demoted: L, XL by a person, XL and then L removed, so that it stands at M. */
const PRO: ModelTierRow = {
  ...modelTierRow(3, 'Pro', { M: 'high' }, ['fixture-pro']),
  baseTiers: { L: 'high', XL: 'max' },
};
const PLAIN = modelTierRow(4, 'Plain', { L: 'high', XL: 'max' }, ['fixture-plain']);
const TABLE = [FLASH, K3, PRO, PLAIN];

const change = (kind: 'PROMOTE' | 'DEMOTE', tier: string, rowRuns: number) => ({ kind, tier, evidence: { rowRuns } });
/** Each row's standing changes, newest first. */
const CHANGES = new Map([
  [FLASH.id, [change('PROMOTE', 'L', 32), change('PROMOTE', 'L', 7)]],
  [K3.id, [change('DEMOTE', 'L', 19), change('DEMOTE', 'XL', 16)]],
  [PRO.id, [change('DEMOTE', 'L', 18), change('DEMOTE', 'XL', 15)]],
]);

const IDS = ['fixture-flash', 'fixture-k3', 'fixture-pro', 'fixture-plain'];
const CATALOG = IDS.map((value) => ({ value, label: value, reasoningLevels: ['low', 'medium', 'high', 'max'] }) as RunnerModelInfo);

const view = (engine: SubagentProviderEngine, table: ModelTierRow[], owned: BuiltinModelTiers = {}) => providerTierModels(
  [engine], !engine.models, 'key-1',
  { modelCatalog: { opencode: CATALOG } as never, builtinModelTiers: owned, modelTiers: table },
  owned, () => NO_QUALITY, CHANGES,
);

const marks = (models: ReturnType<typeof view>) => Object.fromEntries(
  models.map((model) => [model.model, [model.levels.join(' '), model.learned ?? null]]));

test('on an engine\'s catalogue: the tier performance added, or the ones it removed, with the runs of each change', () => {
  assert.deepEqual(marks(view({ engine: 'opencode' }, TABLE)), {
    'fixture-flash': ['S M L', [{ tier: 'L', runs: 32 }]],
    'fixture-k3': ['S M', [{ tier: 'L', removed: true, runs: 19 }, { tier: 'XL', removed: true, runs: 16 }]],
    // Moved down to a tier it did not hold: the new tier is marked, with the newest demotion's runs.
    'fixture-pro': ['M', [{ tier: 'M', runs: 18 }]],
    'fixture-plain': ['L XL', null],
  });
});

test('a tier the owner set is never marked', () => {
  const flash = view({ engine: 'opencode' }, TABLE, { opencode: { 'fixture-flash': 'L' } })
    .find((model) => model.model === 'fixture-flash')!;
  assert.deepEqual([flash.levels, flash.source, 'learned' in flash], [['L'], 'owner', false]);
});

test('on a key\'s own list: a preset\'s tier moved by performance is marked, one it leaves alone and the owner\'s are not', () => {
  const listed = (tiers: Record<string, string>) => IDS.map((value) => ({ value, label: value, tier: tiers[value] }) as ProviderPresetModel);
  const preset = listed({ 'fixture-flash': 'M', 'fixture-k3': 'L', 'fixture-pro': 'L' });
  const keyView = (shipped: ProviderPresetModel[], ownerTiers: unknown = null) =>
    view({ engine: 'claude', models: keyModelRows(listed({}), shipped, ownerTiers, TABLE) }, TABLE);
  assert.deepEqual(marks(keyView(preset)), {
    'fixture-flash': ['M L', [{ tier: 'L', runs: 32 }]],
    // Preset L on a row that now tops out at M.
    'fixture-k3': ['M', [{ tier: 'M', runs: 19 }]],
    'fixture-pro': ['M', [{ tier: 'M', runs: 18 }]],
    'fixture-plain': ['L', null],
  });
  // No preset: each stands at its row's lowest tier, which neither change moved, except Pro, whose lowest was L.
  assert.deepEqual(marks(keyView([])), {
    'fixture-flash': ['S', null],
    'fixture-k3': ['S', null],
    'fixture-pro': ['M', [{ tier: 'M', runs: 18 }]],
    'fixture-plain': ['L', null],
  });
  assert.equal(keyView([], { 'fixture-flash': 'M' }).find((model) => model.model === 'fixture-flash')!.learned, undefined);
});

test('no automatic change in effect: no model carries the field', () => {
  const settled = TABLE.map((row) => ({ ...row, baseTiers: null }));
  assert.ok(view({ engine: 'opencode' }, settled).every((model) => !('learned' in model)));
});

test('a change that counted no runs is not marked', () => {
  const models = providerTierModels(
    [{ engine: 'opencode' }], true, null,
    { modelCatalog: { opencode: CATALOG } as never, builtinModelTiers: {}, modelTiers: TABLE },
    {}, () => NO_QUALITY, new Map([[FLASH.id, [{ kind: 'PROMOTE', tier: 'L', evidence: null }]]]),
  );
  assert.ok(models.every((model) => !('learned' in model)));
});
