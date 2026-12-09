/**
 * Settings → Model routing's built-in engines list the union of the model catalogues of every runner of the
 * owner's heard from within the dispatch window (recentRunnerCatalogue), not the newest one's alone: a runner
 * outside the window or signed off contributes nothing, and an id two runners list appears once by its rule key
 * (modelRuleKey, as the router matches them).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { RunnerModelInfo } from '@orbit/shared';

import { RUNNER_OFFLINE_AFTER_MS } from '../runners/runner-presence';
import { recentRunnerCatalogue, type RunnerCatalogueRow } from './subagent-route';

const NOW = new Date();
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const model = (value: string): RunnerModelInfo => ({ value, label: value } as RunnerModelInfo);

const runner = (modelCatalog: unknown, over: Partial<RunnerCatalogueRow> = {}): RunnerCatalogueRow => ({
  status: 'ONLINE',
  lastHeartbeatAt: ago(10_000),
  modelCatalog,
  ...over,
});

test('every recent runner contributes: the Gemini ids of the older Antigravity runner beside the newer runner\'s Claude and OpenCode models', () => {
  const newer = runner({
    claude: [model('claude-sonnet-5-5'), model('claude-opus-5-5')],
    opencode: [model('openai/gpt-6.2-sol')],
  });
  const older = runner(
    { antigravity: [model('gemini-4'), model('gemini-3.8-flash')] },
    { lastHeartbeatAt: ago(RUNNER_OFFLINE_AFTER_MS - 10_000) },
  );
  const merged = recentRunnerCatalogue([newer, older], NOW);
  assert.deepEqual(merged?.antigravity?.map((entry) => entry.value), ['gemini-4', 'gemini-3.8-flash']);
  assert.deepEqual(merged?.claude?.map((entry) => entry.value), ['claude-sonnet-5-5', 'claude-opus-5-5']);
  assert.deepEqual(merged?.opencode?.map((entry) => entry.value), ['openai/gpt-6.2-sol']);
});

test('a runner outside the dispatch window contributes nothing', () => {
  const stale = runner(
    { antigravity: [model('gemini-4')] },
    { lastHeartbeatAt: ago(RUNNER_OFFLINE_AFTER_MS + 1_000) },
  );
  const recent = runner({ claude: [model('claude-opus-5-5')] });
  const merged = recentRunnerCatalogue([stale, recent], NOW);
  assert.equal(merged?.antigravity, undefined);
  assert.deepEqual(merged?.claude?.map((entry) => entry.value), ['claude-opus-5-5']);
  assert.equal(recentRunnerCatalogue([stale], NOW), null, 'and with no recent runner there is no catalogue at all');
});

test('a signed-off runner contributes nothing', () => {
  const off = runner({ claude: [model('claude-opus-5-5')] }, { status: 'OFFLINE' });
  assert.equal(recentRunnerCatalogue([off], NOW), null);
});

test('a runner that never reported a catalogue contributes nothing', () => {
  const bare = runner(null);
  const recent = runner({ claude: [model('claude-opus-5-5')] });
  assert.equal(recentRunnerCatalogue([bare], NOW), null);
  assert.deepEqual(
    recentRunnerCatalogue([bare, recent], NOW)?.claude?.map((entry) => entry.value),
    ['claude-opus-5-5'],
  );
});

test('an id two runners list appears once, matched by rule key as the router matches it', () => {
  const first = runner({ claude: [model('claude-sonnet-5-5')] });
  const second = runner(
    { claude: [model('claude-sonnet-5.5'), model('claude-haiku-5-5')] },
    { lastHeartbeatAt: ago(20_000) },
  );
  const merged = recentRunnerCatalogue([first, second], NOW);
  assert.deepEqual(merged?.claude?.map((entry) => entry.value), ['claude-sonnet-5-5', 'claude-haiku-5-5'],
    'the same id with a dot for a dash (modelRuleKey) is not listed twice, and the newer runner\'s row stands');
});
