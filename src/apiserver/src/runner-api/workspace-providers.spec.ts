/**
 * Unit specs for `workspaceProviderView` (provider_list's workspace view): Antigravity models withheld
 * for quota stay visible under `withheld` with their reason instead of being silently dropped.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentProvider } from '@orbit/shared';
import { workspaceProviderView } from './workspace-providers';

const NOW = new Date('2026-12-09T12:00:00Z');
const LATER = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();

function fakeDb(buckets: Array<{ id: string; window: string; remainingFraction: number; resetTime: string }>) {
  const runnerRow = {
    id: 'runner-1',
    name: 'ws-runner',
    displayName: null,
    ownerId: 'owner-1',
    status: 'ONLINE',
    lastHeartbeatAt: NOW,
    presence: { lastBeatAt: NOW },
    engines: [
      {
        engine: AgentProvider.ANTIGRAVITY,
        installed: true,
        auth: 'yes',
        authSource: 'google',
        accounts: [{ id: 'default', auth: 'yes', home: '/root/.orbit/antigravity/google' }],
        planUsage: { provider: 'antigravity', fetchedAt: NOW.toISOString(), buckets },
      },
    ],
    modelCatalog: {
      antigravity: [
        { value: 'gemini-4-neon', label: 'Gemini 4 Neon' },
        { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
        { value: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5' },
      ],
    },
    runtimeDefaultModels: null,
    planUsage: null,
    accountNames: null,
    accountPauses: null,
    defaultRemoved: null,
    capabilities: null,
    region: null,
  };
  return {
    workspace: {
      findFirst: async () => ({ id: 'ws-1', name: 'orbit-ws01', runnerId: 'runner-1' }),
    },
    runner: {
      findFirst: async () => runnerRow,
      findMany: async () => [runnerRow],
    },
    user: {
      findUnique: async () => ({ preferences: null }),
    },
    modelProvider: {
      findMany: async () => [],
    },
    providerPool: {
      findMany: async () => [],
    },
    poolCodexLogin: {
      findMany: async () => [],
    },
    modelTierEvent: {
      findMany: async () => [],
    },
    modelTier: {
      findMany: async () => [],
    },
    $queryRaw: async () => [],
  };
}

test('workspaceProviderView surfaces Antigravity models withheld for quota beside usable ones', async () => {
  const geminiSpent = [
    { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0, resetTime: LATER(160) },
    { id: '3p-weekly', window: 'weekly', remainingFraction: 0.8, resetTime: LATER(150) },
  ];
  const view = await workspaceProviderView(fakeDb(geminiSpent) as never, {
    ownerId: 'owner-1',
    requestedById: 'owner-1',
    workspace: 'orbit-ws01',
    now: NOW,
  });
  const agy = view.pairs.find((p) => p.provider === 'antigravity' && p.engine === 'antigravity');
  assert.ok(agy, 'antigravity pair is listed');
  assert.equal(agy.usable, true);
  assert.equal(agy.reason, undefined);
  assert.deepEqual(agy.models, ['claude-sonnet-5-5-high']);
  assert.deepEqual(agy.withheld, [
    { model: 'gemini-4-neon', reason: "Gemini's weekly quota is at 100% on this account" },
    { model: 'gemini-4-hydrogen', reason: "Gemini's weekly quota is at 100% on this account" },
  ]);
});

test('workspaceProviderView omits withheld when all Antigravity models are usable', async () => {
  const allRoom = [
    { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.8, resetTime: LATER(160) },
    { id: '3p-weekly', window: 'weekly', remainingFraction: 0.8, resetTime: LATER(150) },
  ];
  const view = await workspaceProviderView(fakeDb(allRoom) as never, {
    ownerId: 'owner-1',
    requestedById: 'owner-1',
    workspace: 'orbit-ws01',
    now: NOW,
  });
  const agy = view.pairs.find((p) => p.provider === 'antigravity' && p.engine === 'antigravity');
  assert.ok(agy);
  assert.equal(agy.usable, true);
  assert.equal(agy.withheld, undefined);
  assert.deepEqual(agy.models, ['gemini-4-neon', 'gemini-4-hydrogen', 'claude-sonnet-5-5-high']);
});

test('workspaceProviderView keeps the pair unusable when every Antigravity model is refused', async () => {
  const bothSpent = [
    { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0, resetTime: LATER(160) },
    { id: '3p-weekly', window: 'weekly', remainingFraction: 0, resetTime: LATER(150) },
  ];
  const view = await workspaceProviderView(fakeDb(bothSpent) as never, {
    ownerId: 'owner-1',
    requestedById: 'owner-1',
    workspace: 'orbit-ws01',
    now: NOW,
  });
  const agy = view.pairs.find((p) => p.provider === 'antigravity' && p.engine === 'antigravity');
  assert.ok(agy);
  assert.equal(agy.usable, false);
  assert.equal(
    agy.reason,
    "Gemini's weekly quota is at 100% on this account; Third-party models' weekly quota is at 100% on this account",
  );
  assert.deepEqual(agy.models, []);
  assert.equal(agy.withheld, undefined);
});
