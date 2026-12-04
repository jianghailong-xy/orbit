/**
 * Pins today's task-run routing as single-account (project "SubAgents switch Claude accounts", breakdown T3),
 * before the SubAgent router learns about several accounts: a task run's Claude candidate is judged on the one
 * account dispatch would spend — the workspace pin, else Automatic's pick — and no other account's windows.
 * A second account with quota to spare never moves a task run's decision; multi-account routing is for the
 * SubAgent router to add (T5), and this spec is what proves that change leaves task runs untouched.
 *
 * The runner under test holds two Claude accounts: Default (A) at 100% of Fable's weekly limit and account
 * B at 20%. Fable's own window caps the Fable model only, never the account's place (quotaTiming), so both
 * accounts stay eligible to Automatic, which picks Default as the sooner-expiring one.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunnerModelCatalog } from '@orbit/shared';
import { engineState, type RouteAgent, type RouteRunner } from './task-route-decision';
import {
  routeTaskRun,
  type ModelRoutingDecision,
  type ModelRoutingInput,
  type SubagentProvider,
} from './model-routing';
import { STARTING_MODEL_TIERS } from '../test-support/starting-model-tiers';

const NOW = new Date('2026-12-02T12:00:00Z');
const later = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();

const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
const FABLE = 'claude-fable-5-2';
const B = 'a1b2c3d4';

/** Default (A): Fable's weekly limit spent; its account window resets in 3 days, before B's in 5. */
const planUsageA = {
  sevenDay: { utilization: 40, resetsAt: later(3 * 24) },
  modelLimits: [{ model: 'Fable', utilization: 100, resetsAt: later(3 * 24), active: true }],
};
/** B: Fable's weekly limit barely touched. */
const planUsageB = {
  sevenDay: { utilization: 10, resetsAt: later(5 * 24) },
  modelLimits: [{ model: 'Fable', utilization: 20, resetsAt: later(5 * 24), active: true }],
};

function runner(): RouteRunner {
  return {
    id: 'runner-1', modelCatalog: null, runtimeDefaultModels: null,
    planUsage: { claude: { ...planUsageA, accounts: { [B]: planUsageB } } },
    name: 'ws01', displayName: null, status: 'ONLINE', lastHeartbeatAt: NOW, presence: { lastBeatAt: NOW },
    engines: [{
      engine: 'claude', installed: true, auth: 'yes',
      accounts: [
        { id: 'default', auth: 'yes', home: '/root/.claude' },
        { id: B, auth: 'yes', home: `/root/.claude-${B}` },
      ],
    }],
    accountNames: null, accountPauses: null, defaultRemoved: null, capabilities: null, region: null,
  } as unknown as RouteRunner;
}

function agent(claudeAccount: string | null): RouteAgent {
  return {
    runnerId: 'runner-1', effort: null, env: null,
    codexAccount: null, claudeAccount, kimiAccount: null, antigravityAccount: null, cursorAccount: null,
  } as unknown as RouteAgent;
}

test('engineState judges only the workspace pin: Default at Fable 100% is judged spent though B sits at 20%', () => {
  const state = engineState('claude', agent('default'), runner(), NOW);
  assert.equal(state.fableUtilization, 100, "the pin's own reading, never the freer account's");
  assert.deepEqual(state.quota, { utilization: 40, window: 'weekly' });
});

test('engineState judges only the workspace pin: B at Fable 20% is judged free though Default is spent', () => {
  const state = engineState('claude', agent(B), runner(), NOW);
  assert.equal(state.fableUtilization, 20);
  assert.deepEqual(state.quota, { utilization: 10, window: 'weekly' });
});

test("engineState judges only Automatic's pick: Default, the sooner-expiring account, at Fable 100%", () => {
  const state = engineState('claude', agent(null), runner(), NOW);
  assert.equal(state.fableUtilization, 100, 'Automatic picks Default (resets in 3 days, before B in 5); B is never read');
  assert.deepEqual(state.quota, { utilization: 40, window: 'weekly' });
});

/** The pool the dispatch (planTaskRunRoute → subagentRouteInput) hands routeTaskRun today: one Claude
 *  provider row, judged on the single account engineState resolved — here Automatic's pick, Default. */
function poolOn(account: { quota: { utilization: number; window: string }; fableUtilization: number }) {
  const claude: SubagentProvider = {
    slug: 'claude', billing: 'subscription', inScope: true,
    credential: { kind: 'login', engine: 'claude' }, engines: [{ engine: 'claude' }],
    account,
  };
  const modelCatalog: RunnerModelCatalog = {
    claude: [
      { value: OPUS, label: 'Opus 5.5', priority: 0 },
      { value: FABLE, label: 'Fable 5.2', priority: 1 },
      { value: SONNET, label: 'Sonnet 5.5', priority: 2 },
    ],
  };
  return {
    type: 'task' as const, definitionName: 'the task', caller: {}, definition: {}, optimizeFor: 'cost' as const,
    parent: { engine: 'claude', provider: 'claude', model: '', effort: null },
    providers: [claude], blockedProviders: [], engines: null,
    modelCatalog, runtimeDefaultModels: null, modelTiers: STARTING_MODEL_TIERS,
  };
}

function taskRun(account: { quota: { utilization: number; window: string }; fableUtilization: number }): ModelRoutingDecision {
  const input: ModelRoutingInput = {
    optimizeFor: 'cost',
    task: { engine: null, provider: null, model: null, modelHint: 'L', modelHintReason: 'one spec' },
    baseline: { engine: 'claude', provider: 'claude', model: null, effort: null },
    history: [],
    environment: { runtime: 'claude', modelCatalog: poolOn(account).modelCatalog },
    pool: poolOn(account),
  };
  return routeTaskRun(input);
}

/** Every decision field, with the reasons consumed separately: an unlisted field fails here. */
function assertTaskRunDecision(
  decision: ModelRoutingDecision,
  expected: { policyVersion: number; level: string | null; engine: string; provider: string; model: string | null; effort: string | null; pickLevel: string | null },
): string[] {
  const { policyVersion, level, engine, provider, model, effort, pickLevel, reasons, ...rest } = decision;
  assert.deepEqual({ policyVersion, level, engine, provider, model, effort, pickLevel }, expected);
  assert.deepEqual(rest, {}, 'every field of the decision is pinned here');
  return reasons;
}

test("task run on Automatic's pick (Default at Fable 100%): Fable's rows are out, Opus serves L on the same account", () => {
  const decision = taskRun({ quota: { utilization: 40, window: 'weekly' }, fableUtilization: 100 });
  const reasons = assertTaskRunDecision(decision, {
    policyVersion: 9, level: 'L', engine: 'claude', provider: 'claude', model: OPUS, effort: 'high', pickLevel: 'L',
  });
  // Opus steps in for L only because the judged account's own Fable window is spent: the tier-L row is Fable's.
  // Today's decision carries no account move and names no second account.
  assert.deepEqual(reasons, [
    '[coordinator] Tier L: suggested by the coordinator — one spec',
    "Engine claude: this agent's own engine, which can take the run at tier L",
    'Picked claude-opus-5-5 · high on claude (Cost): a subscription with 60% of its quota left, used before any metered key',
    "1 candidate in tier L, 2 more in other tiers or untiered; ties go by the owner's provider order",
    '3 candidates removed, each with its reason',
  ]);
});

test('task run pinned to B (Fable 20%): Fable serves L, exactly as on a one-account runner', () => {
  const decision = taskRun({ quota: { utilization: 10, window: 'weekly' }, fableUtilization: 20 });
  const reasons = assertTaskRunDecision(decision, {
    policyVersion: 9, level: 'L', engine: 'claude', provider: 'claude', model: FABLE, effort: 'high', pickLevel: 'L',
  });
  assert.ok(reasons.every((reason) => !/account B|a1b2c3d4/.test(reason)), 'no second account is named anywhere');
});

test('the two decisions differ only where the judged account differs: B never rescues Default', () => {
  // Same runner, same tier asked: on Default Fable is out and Opus steps in; on B Fable runs. A multi-account
  // router would run Fable on B for a run judged on Default — this pins that today's task run never does.
  const onA = taskRun({ quota: { utilization: 40, window: 'weekly' }, fableUtilization: 100 });
  const onB = taskRun({ quota: { utilization: 10, window: 'weekly' }, fableUtilization: 20 });
  assert.equal(onA.provider, onB.provider, 'both stay on the one claude provider row');
  assert.equal(onA.model, OPUS);
  assert.equal(onB.model, FABLE);
});
