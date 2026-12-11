/**
 * subscriptionCandidates (docs/subagent-design.md §10.3): which routed candidates a remote SubAgent's default on an
 * API key gives way to. The door itself is proven on a real PostgreSQL in subagent-remote.pg.spec.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { subscriptionCandidates } from './subagent-remote';

const PROVIDERS = [
  { slug: 'claude', billing: 'subscription' },
  { slug: 'codex', billing: 'subscription' },
  { slug: 'deepseek', billing: 'key' },
] as const;

const on = (provider: string, model: string, more: { suspect?: boolean; authUnknown?: boolean } = {}) => ({
  engine: provider === 'deepseek' ? 'claude' : provider, provider, model, effort: null, ...more,
});

test('the routed candidates on a subscription, in the order routing ranked them, wherever the keys rank', () => {
  const route = {
    ...on('deepseek', 'deepseek-flash'),
    fallbacks: [on('codex', 'gpt-5.5'), on('deepseek', 'deepseek-v4-pro'), on('claude', 'claude-sonnet-5-5'), on('gone', 'x')],
  };
  assert.deepEqual(
    subscriptionCandidates(route, PROVIDERS).map((c) => [c.provider, c.model]),
    [['codex', 'gpt-5.5'], ['claude', 'claude-sonnet-5-5']],
  );
  const picked = { ...on('claude', 'claude-sonnet-5-5'), fallbacks: [on('deepseek', 'deepseek-flash')] };
  assert.deepEqual(subscriptionCandidates(picked, PROVIDERS).map((c) => c.provider), ['claude']);
});

test('a subscription whose account failed to start its last run is left out, as the pick and as a fallback', () => {
  const route = {
    ...on('claude', 'claude-sonnet-5-5'), suspect: true,
    fallbacks: [on('codex', 'gpt-5.5', { suspect: true }), on('codex', 'gpt-5.5-mini'), on('deepseek', 'deepseek-flash')],
  };
  assert.deepEqual(subscriptionCandidates(route, PROVIDERS).map((c) => c.model), ['gpt-5.5-mini']);
});

test('a subscription whose sign-in status is unknown on the runner is left out, as the pick and as a fallback', () => {
  const route = {
    ...on('claude', 'claude-sonnet-5-5'), authUnknown: true,
    fallbacks: [on('codex', 'gpt-5.5', { authUnknown: true }), on('codex', 'gpt-5.5-mini'), on('deepseek', 'deepseek-flash')],
  };
  assert.deepEqual(subscriptionCandidates(route, PROVIDERS).map((c) => c.model), ['gpt-5.5-mini']);
});

test('a route that picked nothing, or only keys, gives none', () => {
  assert.deepEqual(subscriptionCandidates({ engine: null, provider: null, model: null, effort: null, fallbacks: [] }, PROVIDERS), []);
  assert.deepEqual(subscriptionCandidates({ ...on('deepseek', 'deepseek-flash'), fallbacks: [] }, PROVIDERS), []);
});
