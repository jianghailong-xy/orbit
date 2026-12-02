/**
 * A key's own model list as tier rows (keyModelRows): a later version inherits its predecessor's tier and is moved
 * just before it (docs/model-tier-table-design.md §3, §7 A2).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ProviderPresetModel } from '@orbit/shared';

import { STARTING_MODEL_TIERS } from '../test-support/starting-model-tiers';
import { keyModelRows } from './subagent-route';

const models = (...ids: string[]) => ids.map((value) => ({ value, label: value }) as ProviderPresetModel);
const read = (ids: string[], ownerTiers: unknown = null) => keyModelRows(models(...ids), [], ownerTiers, STARTING_MODEL_TIERS)
  .map((row) => [row.model, row.level, row.source, row.inheritedFrom ?? null]);

test('a key\'s later version takes its predecessor\'s tier, marked, and is listed just before it', () => {
  assert.deepEqual(read(['gpt-5.6-terra', 'gpt-5.6-sol', 'gpt-6.1-sol', 'gpt-6.2-sol', 'gemini-4-hydrogen']), [
    ['gpt-5.6-terra', 'S', 'catalogue', null],
    ['gpt-6.2-sol', 'S', 'catalogue', 'GPT-5.6 Sol'],
    ['gpt-5.6-sol', 'S', 'catalogue', null],
    ['gpt-6.1-sol', null, null, null],
    ['gemini-4-hydrogen', null, null, null],
  ]);
});

test('with its predecessor not listed it keeps its place; the owner\'s tier is not marked inherited', () => {
  assert.deepEqual(read(['gemini-4-hydrogen', 'gpt-6.2-sol']), [
    ['gemini-4-hydrogen', null, null, null],
    ['gpt-6.2-sol', 'S', 'catalogue', 'GPT-5.6 Sol'],
  ]);
  assert.deepEqual(read(['gpt-5.6-sol', 'gpt-6.2-sol'], { 'gpt-6.2-sol': 'L' }), [
    ['gpt-5.6-sol', 'S', 'catalogue', null],
    ['gpt-6.2-sol', 'L', 'owner', null],
  ]);
});
