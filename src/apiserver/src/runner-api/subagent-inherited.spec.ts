/**
 * The Tier column names the model tier table row a later version inherits its tiers from (`inheritedFrom`,
 * docs/model-tier-table-design.md §6), and nothing else marks a model: no family's "older" member any more.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ModelQuality, RunnerModelInfo } from '@orbit/shared';

import type { BuiltinModelTiers } from '../tasks/model-routing';
import { STARTING_MODEL_TIERS } from '../test-support/starting-model-tiers';
import { providerTierModels } from './subagent-route';

const NO_QUALITY: ModelQuality = {
  subagent: { averageRating: null, ratedCount: 0, runCount: 0, raters: [] },
  tasks: { firstPassRate: null, firstPassTaskCount: 0, completedTaskCount: 0 },
};

const info = (...values: string[]): RunnerModelInfo[] =>
  values.map((value) => ({ value, label: value, reasoningLevels: ['low', 'medium', 'high', 'xhigh'] }));

/** An OpenCode catalogue (one the model tier table tiers): a later Sol beside its row's own id, and models no row tiers. */
const CATALOG = info('gpt-6.1-sol', 'gpt-5.6-sol', 'gpt-6.2-sol', 'gpt-6.2-astra');

const view = (owned: BuiltinModelTiers = {}) => providerTierModels(
  [{ engine: 'opencode' }], true, null,
  { modelCatalog: { opencode: CATALOG } as never, runtimeDefaultModels: {}, builtinModelTiers: owned, modelTiers: STARTING_MODEL_TIERS },
  owned, () => NO_QUALITY,
);

const summary = (owned?: BuiltinModelTiers) =>
  view(owned).map((model) => [model.model, model.levels.join(' '), model.inheritedFrom ?? null]);

test('a later version carries its row\'s tiers and the row\'s name; its row\'s own id and the untiered carry none', () => {
  assert.deepEqual(summary(), [
    ['gpt-6.2-sol', 'S M', 'GPT-5.6 Sol'],
    ['gpt-5.6-sol', 'S M', null],
    ['gpt-6.1-sol', '', null],
    ['gpt-6.2-astra', '', null],
  ]);
  assert.ok(view().every((model) => !('supersededBy' in model)));
});

test('an owner tier on the later version is the owner\'s: it inherits nothing', () => {
  const heir = view({ opencode: { 'gpt-6.2-sol': 'L' } }).find((model) => model.model === 'gpt-6.2-sol')!;
  assert.deepEqual([heir.levels, heir.source, heir.inheritedFrom], [['L'], 'owner', undefined]);
});

test('a key on the catalogue lists only its tiered models, the inherited one with its row', () => {
  const models = providerTierModels(
    [{ engine: 'opencode' }], false, 'key-1',
    { modelCatalog: { opencode: CATALOG } as never, runtimeDefaultModels: {}, builtinModelTiers: {}, modelTiers: STARTING_MODEL_TIERS },
    {}, () => NO_QUALITY,
  );
  assert.deepEqual(models.map((model) => [model.model, model.inheritedFrom ?? null]),
    [['gpt-6.2-sol', 'GPT-5.6 Sol'], ['gpt-5.6-sol', null]]);
});
