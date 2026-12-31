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
 *
 * Two doors pin the same rule: engineState, which resolves that one account; and the real task-run path
 * planTaskRunRoute → subagentRouteInput → routeTaskRun, which builds the built-in claude provider from this
 * very runner and hands routeTaskRun the decision this spec asserts field by field.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunnerModelCatalog } from '@orbit/shared';
import {
  engineState,
  planTaskRunRoute,
  type PlannedTaskRunRoute,
  type RouteAgent,
  type RouteRunner,
  type TaskRouteReads,
  type TaskRouteSubject,
} from './task-route-decision';
import {
  MODEL_ROUTING_POLICY_VERSION,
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

const CATALOG: RunnerModelCatalog = {
  claude: [
    { value: OPUS, label: 'Opus 5.5', priority: 0 },
    { value: FABLE, label: 'Fable 5.2', priority: 1 },
    { value: SONNET, label: 'Sonnet 5.5', priority: 2 },
  ],
};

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
    id: 'runner-1', ownerId: 'owner-1', modelCatalog: CATALOG, runtimeDefaultModels: null,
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

/**
 * The read layer planTaskRunRoute consumes, stubbed at its interface: the two-account runner and the agent
 * above, an empty run history and health index, and the seeded tier table. The path under test is the real
 * one — routeEnvironment, subagentRouteInput (which re-reads the runner and workspace off the same stub and
 * calls engineState for every account engine), routeTaskRun — so a T5 that starts judging several accounts
 * for a task run turns this red.
 */
function taskRunReads(claudeAccount: string | null): TaskRouteReads {
  const ws = agent(claudeAccount);
  const runnerRow = runner();
  const db = {
    user: { findUnique: async () => ({ preferences: {}, role: 'USER' }) },
    workspace: { findFirst: async () => ws },
    runner: { findFirst: async () => runnerRow },
    modelTier: { findMany: async () => STARTING_MODEL_TIERS.map((row) => ({
      ...row,
      measuredOn: row.measuredOn ? new Date(row.measuredOn) : null,
      trialTier: row.trial?.tier ?? null,
      trialStartedAt: row.trial?.startedAt ?? null,
    })) },
    modelProvider: { findMany: async () => [] },
    providerPool: { findMany: async () => [] },
    poolCodexLogin: { findMany: async () => [] },
    session: { findMany: async () => [], findFirst: async () => null },
    taskRouteDecision: { findMany: async () => [], count: async () => 0, groupBy: async () => [] },
    task: { findMany: async () => [] },
    taskEvidenceDecision: { findMany: async () => [] },
    taskDependency: { count: async () => 0 },
    modelTierAdaptiveState: { findUnique: async () => null },
    $queryRaw: async () => [],
  };
  return {
    prisma: db,
    ownerId: 'owner-1',
    now: NOW,
    owner: async () => ({ preferences: {} }),
    workspace: async () => ws,
    seed: async () => ({ engine: 'claude', provider: 'claude', providerBuiltin: true, model: null }),
    runner: async () => runnerRow,
    engine: async () => ({
      credential: { kind: 'login', engine: 'claude' }, engines: ['claude'],
      runtime: 'claude', hasOwnModelSpace: false,
    }),
    deepSeekKey: async () => null,
    adaptive: async () => ({ enabled: true, tierTrials: false, exploration: false }),
    trialRuns: async () => ({ day: 0, episode: 0 }),
    trialPicks: async () => new Map(),
    exploreRuns: async () => ({ recorded: new Map(), picked: new Map() }),
    paceRuns: async () => ({ eligible: 0, recorded: new Map(), picked: new Map() }),
    health: async () => new Map(),
  } as unknown as TaskRouteReads;
}

const TASK: TaskRouteSubject = {
  id: 'task-1', requestedById: 'owner-1', responsibleId: null, engine: null, provider: null, model: null,
  modelHint: 'L', modelHintReason: 'one spec',
  completionCriterion: null, acceptanceCommand: null,
};

/** The planned route once `notRouted` is ruled out. */
type RoutedPlan = Exclude<PlannedTaskRunRoute, { notRouted: true }>;

async function planTaskRun(claudeAccount: string | null): Promise<RoutedPlan> {
  const plan = await planTaskRunRoute(
    taskRunReads(claudeAccount), TASK, { id: 'workspace-1', runnerId: 'runner-1' }, '', new Map(),
  );
  assert.ok(plan && !plan.notRouted, 'smart model selection on: a route is planned');
  return plan as RoutedPlan;
}

/** Every field of the planned route, with the reasons consumed separately: an unlisted field fails here. */
function assertPlannedRoute(
  plan: RoutedPlan,
  expected: Record<string, unknown>,
): string[] {
  const { reasons, ...rest } = plan;
  assert.deepEqual(rest, expected, 'the planned route, field by field');
  return reasons;
}

const BASELINE = {
  engine: 'claude', engineSource: 'agent-seed', provider: 'claude', providerSource: 'agent-seed',
  model: null, runtimeDefaultModel: OPUS, effort: null, permissionMode: 'auto',
};

const FEATURES = {
  modelHint: 'L', tierSource: 'hint', quotaPaceEligible: true,
  completionCriterion: null, hasAcceptanceCommand: false, verifiesTask: false, isForeman: false,
  dependents: 0, promptChars: 0, optimizeFor: 'balance',
  priorRuns: 0, priorFailures: 0,
  quotaFailuresSkipped: 0, capacityFailuresSkipped: 0, accountFailuresSkipped: 0,
  lastRun: null, escalatedFrom: null, opusWeeklyUtilization: null, verifiedRunEngine: null,
};

test("task run on Automatic's pick (Default at Fable 100%): Fable's rows are out, Opus serves L on the same account", async () => {
  const plan = await planTaskRun(null);
  const reasons = assertPlannedRoute(plan, {
    policyVersion: MODEL_ROUTING_POLICY_VERSION, applied: true,
    level: 'L', engine: 'claude', provider: 'claude', model: OPUS, effort: 'high', pickLevel: 'L',
    baseline: BASELINE, features: FEATURES,
  });
  // Opus steps in for L only because the judged account's own Fable window is spent: the tier-L row is Fable's.
  // Today's decision carries no account move and names no second account.
  assert.deepEqual(reasons, [
    '[coordinator] Tier L: suggested by the coordinator — one spec',
    "Engine claude: this agent's own engine, which can take the run at tier L",
    'Picked claude-opus-5-5 · high on claude (Balance): a subscription with 60% of its quota left until 2026-12-05T12:00Z, used before any metered key',
    "1 candidate in tier L, 2 more in other tiers or untiered; ties go by the owner's provider order",
    // Every engine this runner has not installed is one of them, Grok Build's (2227) and PI's (2304) among them.
    '11 candidates removed, each with its reason',
  ]);
});

test('task run pinned to B (Fable 20%): Fable serves L, exactly as on a one-account runner', async () => {
  const plan = await planTaskRun(B);
  const reasons = assertPlannedRoute(plan, {
    policyVersion: MODEL_ROUTING_POLICY_VERSION, applied: true,
    level: 'L', engine: 'claude', provider: 'claude', model: FABLE, effort: 'high', pickLevel: 'L',
    baseline: BASELINE, features: FEATURES,
  });
  assert.ok(reasons.every((reason) => !/account B|a1b2c3d4/.test(reason)), 'no second account is named anywhere');
});

test('the two decisions differ only where the judged account differs: B never rescues Default', async () => {
  // Same runner, same tier asked: on Default Fable is out and Opus steps in; on B Fable runs. A multi-account
  // router would run Fable on B for a run judged on Default — this pins that today's task run never does.
  const onA = await planTaskRun(null);
  const onB = await planTaskRun(B);
  assert.equal(onA.provider, onB.provider, 'both stay on the one claude provider row');
  assert.equal(onA.model, OPUS);
  assert.equal(onB.model, FABLE);
});

/** The pool the dispatch builds for a task run today, as subagentRouteInput hands it to routeTaskRun, kept
 *  beside the real-path tests as a pure-router pin of the same decisions. */
function poolOn(account: { quota: { utilization: number; window: string }; fableUtilization: number }) {
  const claude: SubagentProvider = {
    slug: 'claude', billing: 'subscription', inScope: true,
    credential: { kind: 'login', engine: 'claude' }, engines: [{ engine: 'claude' }],
    account,
  };
  return {
    type: 'task' as const, definitionName: 'the task', caller: {}, definition: {}, optimizeFor: 'cost' as const,
    parent: { engine: 'claude', provider: 'claude', model: '', effort: null },
    providers: [claude], blockedProviders: [], engines: null,
    modelCatalog: CATALOG, runtimeDefaultModels: null, modelTiers: STARTING_MODEL_TIERS,
  };
}

function taskRun(account: { quota: { utilization: number; window: string }; fableUtilization: number }): ModelRoutingDecision {
  const input: ModelRoutingInput = {
    optimizeFor: 'cost',
    task: { engine: null, provider: null, model: null, modelHint: 'L', modelHintReason: 'one spec' },
    baseline: { engine: 'claude', provider: 'claude', model: null, effort: null },
    history: [],
    environment: { runtime: 'claude', modelCatalog: CATALOG },
    pool: poolOn(account),
  };
  return routeTaskRun(input);
}

test("routeTaskRun on the pool Automatic's pick builds (Default at Fable 100%): the same decision as the real path", () => {
  const decision = taskRun({ quota: { utilization: 40, window: 'weekly' }, fableUtilization: 100 });
  const { reasons: _reasons, ...selection } = decision;
  assert.deepEqual(selection, {
    policyVersion: MODEL_ROUTING_POLICY_VERSION,
    level: 'L', engine: 'claude', provider: 'claude', model: OPUS, effort: 'high', pickLevel: 'L',
  });
});

test('routeTaskRun on the pool the pin to B builds (Fable 20%): the same decision as the real path', () => {
  const decision = taskRun({ quota: { utilization: 10, window: 'weekly' }, fableUtilization: 20 });
  const { reasons: _reasons, ...selection } = decision;
  assert.deepEqual(selection, {
    policyVersion: MODEL_ROUTING_POLICY_VERSION,
    level: 'L', engine: 'claude', provider: 'claude', model: FABLE, effort: 'high', pickLevel: 'L',
  });
});
