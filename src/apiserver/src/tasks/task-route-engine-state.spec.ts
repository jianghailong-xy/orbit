/**
 * engineState reads an engine's quota where the runner reports it. Antigravity's buckets travel with its
 * engine health (RunnerEngineHealth.planUsage), not in the heartbeat's planUsage, so it is folded in
 * (withEnginePlanUsage) as every other quota reader does: without that, the SubAgent router took a
 * reporting Antigravity for "quota unknown" and ranked it after every engine whose quota it could read.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentProvider } from '@orbit/shared';
import {
  routeSubagent,
  subagentCandidateRefusal,
  subagentPairVerdicts,
  subagentRunnableModels,
  type SubagentRoutingInput,
} from './model-routing';
import { engineState, type RouteAgent, type RouteRunner } from './task-route-decision';
import { modelTierRow } from '../test-support/starting-model-tiers';

const NOW = new Date('2026-11-20T08:00:00Z');

const agent = {
  runnerId: 'r', effort: null, modelRouting: null, modelRoutingProviders: null, env: null,
  codexAccount: null, claudeAccount: null, kimiAccount: null, antigravityAccount: null, cursorAccount: null,
} as unknown as RouteAgent;

function runner(buckets: Array<{ id: string; window: string; remainingFraction: number; resetTime?: string }>): RouteRunner {
  return {
    modelCatalog: null, runtimeDefaultModels: null, planUsage: null,
    name: 'hpc', displayName: null, status: 'ONLINE', lastHeartbeatAt: NOW, presence: { lastBeatAt: NOW },
    engines: [{
      // As HPC's runner reports it: the reading is kept only for a Google sign-in (sanitizeGooglePlanUsage).
      engine: 'antigravity', installed: true, auth: 'yes', authSource: 'google',
      accounts: [{ id: 'default', auth: 'yes', home: '/root/.orbit/antigravity/google' }],
      planUsage: { provider: 'antigravity', fetchedAt: NOW.toISOString(), buckets },
    }],
    accountNames: null, accountPauses: null, defaultRemoved: null, capabilities: null, region: null,
  } as unknown as RouteRunner;
}

const later = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();

function antigravityRouteInput(
  buckets: Array<{ id: string; window: string; remainingFraction: number; resetTime?: string }>,
  over: Partial<SubagentRoutingInput> = {},
): SubagentRoutingInput {
  const state = engineState('antigravity', agent, runner(buckets), NOW);
  return {
    type: 'general',
    definitionName: 'general',
    caller: { model: null, size: null, sizeReason: null },
    definition: { model: null, size: null },
    optimizeFor: 'balance',
    parent: { engine: 'claude', provider: 'claude', model: 'claude-sonnet-5-5', effort: null },
    providers: [{
      slug: 'antigravity',
      billing: 'subscription',
      inScope: true,
      credential: { kind: 'login', engine: AgentProvider.ANTIGRAVITY },
      engines: [{ engine: AgentProvider.ANTIGRAVITY }],
      account: {
        quota: state.quota ?? null,
        paused: state.paused === true,
        unreadable: state.quotaUnread === true,
        expiresAt: state.expiresAt ?? null,
        expiryWindowMins: state.expiryWindowMins ?? null,
        nearLimit: state.nearLimit === true,
        opusUtilization: null,
        fableUtilization: null,
        ...(state.buckets?.length ? { buckets: state.buckets } : {}),
      },
    }],
    blockedProviders: [],
    smartSelection: true,
    engines: { antigravity: { installed: true, signedOut: false } },
    modelCatalog: {
      antigravity: [
        { value: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
        { value: 'gemini-4-neon', label: 'Gemini 4 Neon' },
        { value: 'gemini-4-argon', label: 'Gemini 4 Argon' },
        { value: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 High' },
      ],
    },
    runtimeDefaultModels: { antigravity: 'gemini-4-neon' },
    modelTiers: [
      modelTierRow(0, 'Gemini 4 Carbon', { L: 'high' }, ['gemini-4-carbon']),
      modelTierRow(1, 'Gemini 4 Neon', { M: 'medium' }, ['gemini-4-neon']),
      modelTierRow(2, 'Gemini 4 Argon', { M: 'medium' }, ['gemini-4-argon']),
      modelTierRow(3, 'Claude Sonnet 5.5', { L: 'high' }, ['claude-sonnet-5-5']),
    ],
    now: NOW.getTime(),
    ...over,
  };
}

test("Antigravity's buckets are read per model group: none caps the whole engine or marks the whole account near-limit", () => {
  const buckets = [
    { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.9366, resetTime: later(160) },
    { id: 'gemini-5h', window: '5h', remainingFraction: 0.9079, resetTime: later(5) },
    { id: '3p-weekly', window: 'weekly', remainingFraction: 0, resetTime: later(150) },
    { id: '3p-5h', window: '5h', remainingFraction: 1, resetTime: later(5) },
    // Argon's own weekly bucket, spent: it rules out Argon only, not the engine.
    { id: 'gemini-argon-wtu-weekly', window: 'weekly', remainingFraction: 0, resetTime: later(160) },
  ];
  const state = engineState('antigravity', agent, runner(buckets), NOW);
  assert.equal(state.quotaUnread, undefined, 'a reported reading is not "unread"');
  assert.equal(state.quota, null, 'no single Antigravity bucket caps the whole engine');
  assert.equal(state.nearLimit, false, 'spent 3p/argon buckets do not mark the whole account nearLimit');
  assert.equal(state.buckets?.length, 5, 'buckets are preserved for per-model evaluation');
  assert.equal(state.signedOut, false);
});

test('spent 3p-weekly blocks third-party models on Antigravity but lets gemini-4-carbon run', () => {
  const buckets = [
    { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.9366, resetTime: later(160) },
    { id: 'gemini-5h', window: '5h', remainingFraction: 0.9079, resetTime: later(5) },
    { id: '3p-weekly', window: 'weekly', remainingFraction: 0, resetTime: later(150) },
    { id: '3p-5h', window: '5h', remainingFraction: 1, resetTime: later(5) },
  ];

  const carbon = routeSubagent(antigravityRouteInput(buckets, {
    caller: { model: 'gemini-4-carbon', size: null, sizeReason: null },
  }));
  assert.equal(carbon.provider, 'antigravity');
  assert.equal(carbon.model, 'gemini-4-carbon');
  assert.deepEqual(carbon.candidates, []);

  const thirdParty = routeSubagent(antigravityRouteInput(buckets, {
    caller: { model: 'claude-sonnet-5-5-high', size: null, sizeReason: null },
  }));
  assert.equal(thirdParty.provider, null);
  assert.deepEqual(
    thirdParty.candidates.map((c) => [c.provider, c.model, c.reason]),
    [['antigravity', 'claude-sonnet-5-5-high', "Third-party models' weekly quota is at 100% on this account"]],
  );

  // Tiered L routing picks gemini-4-carbon and drops claude-sonnet-5-5-high, with Gemini's own headroom.
  const tiered = routeSubagent(antigravityRouteInput(buckets, {
    caller: { model: null, size: 'L', sizeReason: null },
  }));
  assert.equal(tiered.provider, 'antigravity');
  assert.equal(tiered.model, 'gemini-4-carbon');
  assert.ok(tiered.note?.includes('90.79% quota left'), tiered.note);
  assert.ok(
    tiered.candidates.some((c) => c.model === 'claude-sonnet-5-5-high' && c.reason === "Third-party models' weekly quota is at 100% on this account"),
    JSON.stringify(tiered.candidates),
  );

  // provider_list / subagentPairVerdicts keeps Gemini models usable and surfaces withheld 3p models with their reason; default check sees gemini-4-neon usable.
  const input = antigravityRouteInput(buckets);
  const [pair] = subagentPairVerdicts(input);
  assert.equal(pair.reason, undefined);
  assert.deepEqual(pair.models, ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-argon']);
  assert.deepEqual(pair.withheld, [
    { model: 'claude-sonnet-5-5-high', reason: "Third-party models' weekly quota is at 100% on this account" },
  ]);
  assert.deepEqual(subagentRunnableModels(input), [
    { provider: 'antigravity', engine: 'antigravity', models: ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-argon'] },
  ]);
  assert.equal(subagentCandidateRefusal(input, 'antigravity', 'antigravity', 'gemini-4-neon'), null);
  assert.equal(
    subagentCandidateRefusal(input, 'antigravity', 'antigravity', 'claude-sonnet-5-5-high'),
    "Third-party models' weekly quota is at 100% on this account",
  );
});

test('spent gemini-argon-wtu-weekly blocks only Argon; spent gemini-weekly blocks Gemini but leaves 3p usable', () => {
  const argonSpent = [
    { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.97, resetTime: later(160) },
    { id: 'gemini-5h', window: '5h', remainingFraction: 0.93, resetTime: later(5) },
    { id: '3p-weekly', window: 'weekly', remainingFraction: 1, resetTime: later(150) },
    { id: 'gemini-argon-wtu-weekly', window: 'weekly', remainingFraction: 0, resetTime: later(160) },
  ];
  const argon = routeSubagent(antigravityRouteInput(argonSpent, {
    caller: { model: 'gemini-4-argon', size: null, sizeReason: null },
  }));
  assert.equal(argon.provider, null);
  assert.equal(argon.candidates[0]?.reason, "gemini-argon-wtu's weekly quota is at 100% on this account");

  const carbon = routeSubagent(antigravityRouteInput(argonSpent, {
    caller: { model: 'gemini-4-carbon', size: null, sizeReason: null },
  }));
  assert.equal(carbon.provider, 'antigravity');
  assert.equal(carbon.model, 'gemini-4-carbon');

  const geminiSpent = [
    { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0, resetTime: later(160) },
    { id: '3p-weekly', window: 'weekly', remainingFraction: 0.8, resetTime: later(150) },
  ];
  const carbonOut = routeSubagent(antigravityRouteInput(geminiSpent, {
    caller: { model: 'gemini-4-carbon', size: null, sizeReason: null },
  }));
  assert.equal(carbonOut.provider, null);
  assert.equal(carbonOut.candidates[0]?.reason, "Gemini's weekly quota is at 100% on this account");

  const sonnetIn = routeSubagent(antigravityRouteInput(geminiSpent, {
    caller: { model: 'claude-sonnet-5-5-high', size: null, sizeReason: null },
  }));
  assert.equal(sonnetIn.provider, 'antigravity');
  assert.equal(sonnetIn.model, 'claude-sonnet-5-5-high');

  // When Gemini is spent but 3p has room, subagentPairVerdicts keeps 3p usable and surfaces Gemini models under withheld.
  const [geminiSpentPair] = subagentPairVerdicts(antigravityRouteInput(geminiSpent));
  assert.equal(geminiSpentPair.reason, undefined);
  assert.deepEqual(geminiSpentPair.models, ['claude-sonnet-5-5-high']);
  assert.deepEqual(geminiSpentPair.withheld, [
    { model: 'gemini-4-carbon', reason: "Gemini's weekly quota is at 100% on this account" },
    { model: 'gemini-4-neon', reason: "Gemini's weekly quota is at 100% on this account" },
    { model: 'gemini-4-argon', reason: "Gemini's weekly quota is at 100% on this account" },
  ]);

  // When all models are usable, withheld is omitted.
  const allUsable = [
    { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.8, resetTime: later(160) },
    { id: '3p-weekly', window: 'weekly', remainingFraction: 0.8, resetTime: later(150) },
  ];
  const [allUsablePair] = subagentPairVerdicts(antigravityRouteInput(allUsable));
  assert.equal(allUsablePair.reason, undefined);
  assert.equal(allUsablePair.withheld, undefined);
  assert.deepEqual(allUsablePair.models, ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-argon', 'claude-sonnet-5-5-high']);

  // When every model group is spent, subagentPairVerdicts refuses the pair with both reasons.
  const bothSpent = [
    { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0, resetTime: later(160) },
    { id: '3p-weekly', window: 'weekly', remainingFraction: 0, resetTime: later(150) },
  ];
  const [pair] = subagentPairVerdicts(antigravityRouteInput(bothSpent));
  assert.equal(
    pair.reason,
    "Gemini's weekly quota is at 100% on this account; Third-party models' weekly quota is at 100% on this account",
  );
  assert.equal(pair.withheld, undefined);
});

test('an Antigravity that reports no buckets stays unread', () => {
  const state = engineState('antigravity', agent, runner([]), NOW);
  assert.equal(state.quotaUnread, true);
  assert.equal(state.quota, null);
});

test('a Claude account absent from planUsage.accounts reads as unread, not as unlimited', () => {
  const claudeRunner = {
    modelCatalog: null, runtimeDefaultModels: null,
    planUsage: {
      claude: {
        fetchedAt: NOW.toISOString(),
        accounts: { 'aaaaaaaa': { sevenDay: { utilization: 30, resetsAt: later(100) } } },
      },
    },
    name: 'r', displayName: null, status: 'ONLINE', lastHeartbeatAt: NOW, presence: { lastBeatAt: NOW },
    engines: [{
      engine: 'claude', installed: true, auth: 'yes',
      accounts: [{ id: 'aaaaaaaa', auth: 'yes', home: '/root/.claude-accounts/a' }, { id: 'bbbbbbbb', auth: 'yes', home: '/root/.claude-accounts/b' }],
    }],
    accountNames: null, accountPauses: null, defaultRemoved: null, capabilities: null, region: null,
  } as unknown as RouteRunner;
  const on = (id: string) => engineState('claude', { ...agent, claudeAccount: id } as unknown as RouteAgent, claudeRunner, NOW);
  assert.equal(on('aaaaaaaa').quotaUnread, undefined, 'a read account has its quota');
  assert.equal(on('aaaaaaaa').quota?.utilization, 30);
  assert.equal(on('bbbbbbbb').quotaUnread, true, 'an account not yet read is unknown');
  assert.equal(on('bbbbbbbb').quota, null);
});

test('engineState marks authUnknown when the judged login reports auth unknown, never when signed in, signed out or bringing an env key', () => {
  const unknownRunner = {
    id: '00000000-0000-0000-0000-000000000098',
    planUsage: null,
    name: 'mac', displayName: null, status: 'ONLINE', lastHeartbeatAt: NOW, presence: { lastBeatAt: NOW },
    engines: [{ engine: 'claude', installed: true, auth: 'unknown' }],
    accountNames: null, accountPauses: null, defaultRemoved: null, capabilities: null, region: null,
  } as unknown as RouteRunner;
  const plain = engineState('claude', agent, unknownRunner, NOW);
  assert.equal(plain.signedOut, false);
  assert.equal(plain.authUnknown, true);

  const withKey = engineState('claude', { ...agent, env: { ANTHROPIC_API_KEY: 'sk-ant-test' } } as unknown as RouteAgent, unknownRunner, NOW);
  assert.equal(withKey.authUnknown, undefined, 'an env credential does not depend on the runner login');

  const signedOutRunner = { ...unknownRunner, engines: [{ engine: 'claude', installed: true, auth: 'no' }] } as unknown as RouteRunner;
  const signedOut = engineState('claude', agent, signedOutRunner, NOW);
  assert.equal(signedOut.signedOut, true);
  assert.equal(signedOut.authUnknown, undefined);
});

/**
 * A runner that reports several accounts of one engine is judged on the account a run there would use (2026-12-17:
 * Derien's Mac reported Claude's Default signed out and "Account 4" signed in; provider_list called Claude signed out
 * though every session started on Account 4). Default's top-level answer never stands in for the routed account's.
 */
test('engineState judges the account a run would use, not Default, and judges Cursor and an offline runner by the report', () => {
  const HOUR = 3_600_000;
  const multi = (engine: string, defaultAuth: string, otherAuth: string, over: Record<string, unknown> = {}) => ({
    id: '00000000-0000-0000-0000-000000000097',
    planUsage: null,
    name: 'mac', displayName: null, status: 'ONLINE', lastHeartbeatAt: NOW, presence: { lastBeatAt: NOW },
    engines: [{
      engine, installed: true, auth: defaultAuth,
      accounts: [
        { id: 'default', auth: defaultAuth, home: `/Users/d/.${engine}` },
        { id: 'aaa6d87a', auth: otherAuth, home: `/Users/d/.orbit/${engine}/aaa6d87a` },
      ],
    }],
    accountNames: { [engine]: { aaa6d87a: 'Account 4' } }, accountPauses: null, defaultRemoved: null, capabilities: null, region: null,
    ...over,
  }) as unknown as RouteRunner;
  const pinned = (engine: string, id: string) => ({ ...agent, [`${engine}Account`]: id }) as unknown as RouteAgent;

  for (const engine of ['claude', 'codex', 'kimi', 'cursor'] as const) {
    assert.equal(engineState(engine, agent, multi(engine, 'no', 'yes'), NOW).signedOut, false,
      `${engine}: Automatic runs on the signed-in account`);
    assert.equal(engineState(engine, agent, multi(engine, 'no', 'no'), NOW).signedOut, true, `${engine}: every account is signed out`);
    assert.equal(engineState(engine, pinned(engine, 'default'), multi(engine, 'no', 'yes'), NOW).signedOut, true,
      `${engine}: a workspace pinned to the signed-out Default is judged on it`);
    assert.equal(engineState(engine, pinned(engine, 'aaa6d87a'), multi(engine, 'yes', 'no'), NOW).signedOut, true,
      `${engine}: a workspace pinned to a signed-out account is judged on it`);
    assert.equal(engineState(engine, agent, multi(engine, 'no', 'unknown'), NOW).authUnknown, true,
      `${engine}: Automatic's pick may be signed in`);
  }
  // The preflight lets Cursor and an offline runner through; routing judges them by the last report.
  const offline = { lastHeartbeatAt: new Date(NOW.getTime() - 24 * HOUR), presence: { lastBeatAt: new Date(NOW.getTime() - 24 * HOUR) } };
  assert.equal(engineState('claude', agent, multi('claude', 'no', 'no', offline), NOW).signedOut, true, 'offline: by the last report');
  assert.equal(engineState('claude', agent, multi('claude', 'no', 'yes', offline), NOW).signedOut, false, 'offline: by the last report');
  // A Default the owner removed from Orbit is never the one judged.
  assert.equal(engineState('claude', agent, multi('claude', 'no', 'yes', { defaultRemoved: ['claude'] }), NOW).signedOut, false);
  assert.equal(engineState('claude', pinned('claude', 'default'), multi('claude', 'no', 'yes', { defaultRemoved: ['claude'] }), NOW).signedOut,
    false, 'a pin to a removed Default runs on Automatic');
  // A credential in the workspace's env is exempt.
  const keyed = { ...agent, env: { ANTHROPIC_API_KEY: 'sk-ant-test' } } as unknown as RouteAgent;
  assert.equal(engineState('claude', keyed, multi('claude', 'no', 'no'), NOW).signedOut, false, 'an env key is exempt');
});
