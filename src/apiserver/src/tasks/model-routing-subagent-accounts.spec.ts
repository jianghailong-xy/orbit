/**
 * A SubAgent's route judges every Claude account on its runner, each model on the account that can run it
 * (docs/subagent-design.md §4.2, project "SubAgents switch Claude accounts", T5). The built-in `claude` provider stays
 * one provider and carries `accounts[]`; a pinned workspace or session judges its one account only.
 *
 * Two doors: subagentRouteInput → routeSubagent over a stubbed read layer and a runner with two Claude accounts —
 * Default (A) at 100% of Fable's weekly limit, B at 20% — which is how the delegate controller calls it; and
 * routeSubagent on hand-built inputs, for the account rules and for each Optimize For mode, where adding accounts
 * must not change which model runs.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunnerModelCatalog, SubagentRunCreateRequest } from '@orbit/shared';
import {
  routeSubagent,
  type ModelRoutingOptimizeFor,
  type RoutingHealthEntry,
  type SubagentAccount,
  type SubagentProvider,
  type SubagentRoutingDecision,
  type SubagentRoutingInput,
} from './model-routing';
import type { RouteAgent, RouteRunner } from './task-route-decision';
import { subagentRouteInput } from '../runner-api/subagent-route';
import { subagentWhyLine } from '../runner-api/subagent-run';
import { STARTING_MODEL_TIERS } from '../test-support/starting-model-tiers';
import type { Prisma } from '@prisma/client';

const NOW = new Date('2026-12-02T12:00:00Z');
const HOUR = 3_600_000;
const later = (hours: number) => new Date(NOW.getTime() + hours * HOUR).toISOString();

const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
const FABLE = 'claude-fable-5-2';
const ASTRA = 'gpt-6.2-astra';
const SOL = 'gpt-6.2-sol';
const K3 = 'kimi-code/k3';
const B = 'a1b2c3d4';

const CATALOG: RunnerModelCatalog = {
  claude: [
    { value: OPUS, label: 'Opus 5.5', priority: 0 },
    { value: FABLE, label: 'Fable 5.2', priority: 1 },
    { value: SONNET, label: 'Sonnet 5.5', priority: 2 },
  ],
  codex: [
    { value: SOL, label: 'GPT-6.2 Sol', reasoningLevels: ['low', 'medium', 'high', 'xhigh'] },
    { value: ASTRA, label: 'GPT-6.2 Astra', reasoningLevels: ['low', 'medium', 'high', 'xhigh'] },
  ],
  kimi: [{ value: K3, label: 'K3', reasoningLevels: ['low', 'high', 'max'] }],
};

// ───────────────────────────── through subagentRouteInput, as the delegate controller calls it ─────────────────────────────

/** Default (A): Fable's weekly limit spent; its account window resets in 3 days, before B's in 5, so Automatic picks it. */
const usageA = {
  sevenDay: { utilization: 40, resetsAt: later(3 * 24) },
  modelLimits: [{ model: 'Fable', utilization: 100, resetsAt: later(3 * 24), active: true }],
};
/** B: Fable's weekly limit barely touched. */
const usageB = {
  sevenDay: { utilization: 10, resetsAt: later(5 * 24) },
  modelLimits: [{ model: 'Fable', utilization: 20, resetsAt: later(5 * 24), active: true }],
};

interface RunnerOver {
  bAuth?: 'yes' | 'no';
  accountPauses?: unknown;
  accountNames?: unknown;
  /** Leave B out of planUsage: no reading of it. */
  bUnread?: boolean;
}

function runner(over: RunnerOver = {}): RouteRunner {
  return {
    id: 'runner-1', ownerId: 'owner-1', modelCatalog: { claude: CATALOG.claude }, runtimeDefaultModels: null,
    planUsage: { claude: { ...usageA, accounts: over.bUnread ? {} : { [B]: usageB } } },
    name: 'ws01', displayName: null, status: 'ONLINE', lastHeartbeatAt: NOW, presence: { lastBeatAt: NOW },
    engines: [{
      engine: 'claude', installed: true, auth: 'yes',
      accounts: [
        { id: 'default', auth: 'yes', home: '/root/.claude' },
        { id: B, auth: over.bAuth ?? 'yes', home: `/root/.claude-${B}` },
      ],
    }],
    accountNames: over.accountNames ?? null, accountPauses: over.accountPauses ?? null, defaultRemoved: null,
    capabilities: null, region: null,
  } as unknown as RouteRunner;
}

function agent(claudeAccount: string | null): RouteAgent {
  return {
    runnerId: 'runner-1', effort: null, env: null,
    codexAccount: null, claudeAccount, kimiAccount: null, antigravityAccount: null, cursorAccount: null,
  } as unknown as RouteAgent;
}

/** The read layer subagentRouteInput consumes, stubbed at its Prisma interface: no keys, no pools, the seeded tiers. */
function db(workspace: RouteAgent, runnerRow: RouteRunner): Prisma.TransactionClient {
  return {
    user: { findUnique: async () => ({ preferences: {}, role: 'USER' }) },
    workspace: { findFirst: async () => workspace },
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
    $queryRaw: async () => [],
  } as unknown as Prisma.TransactionClient;
}

const TIERED: SubagentRunCreateRequest = { toolUseId: 't1', type: 'general', definitionSource: 'builtin', prompt: 'x', size: 'L' } as SubagentRunCreateRequest;
const NAMED: SubagentRunCreateRequest = { ...TIERED, size: undefined, model: FABLE } as SubagentRunCreateRequest;

async function route(
  dto: SubagentRunCreateRequest,
  opts: {
    workspaceAccount?: string | null; parent?: { account: string | null; pinned: boolean } | null;
    runner?: RunnerOver; health?: Map<string, RoutingHealthEntry[]>;
  } = {},
): Promise<SubagentRoutingDecision> {
  const input = await subagentRouteInput(db(agent(opts.workspaceAccount ?? null), runner(opts.runner)), {
    ownerId: 'owner-1', requestedById: 'owner-1', responsibleId: null, workspaceId: 'workspace-1', runnerId: 'runner-1', dto,
    parent: { engine: 'claude', provider: 'claude', model: OPUS, effort: 'high' },
    now: NOW, health: opts.health ?? new Map(),
    ...(opts.parent === null ? {} : { parentClaudeAccount: opts.parent ?? { account: null, pinned: false } }),
  });
  return routeSubagent(input);
}

const why = (d: SubagentRoutingDecision) => subagentWhyLine({ ...d, applied: true })!;

test('tiered: Fable at 100% on A and 20% on B routes Fable to B, and the Why line names B', async () => {
  const d = await route(TIERED);
  assert.deepEqual([d.provider, d.model, d.effort, d.account], ['claude', FABLE, 'high', B]);
  assert.equal(d.note, `subscription account ${B} with 90% quota left`);
  assert.match(why(d), new RegExp(`claude-fable-5-2 · high on claude, subscription account ${B} with 90% quota left`));
  assert.ok(d.reasons.includes(`Runs on Claude account ${B}, not default: Fable's weekly quota is at 100% on this account`), d.reasons.join('\n'));
  // Opus runs on Automatic's pick, A, which can run it: its fallback names A.
  assert.deepEqual(d.fallbacks.filter((f) => f.model === OPUS).map((f) => f.account), ['default', 'default'], 'at L and XL');
  // One claude provider, not one per account: no Fable row of A is listed apart from B's.
  assert.equal(d.fallbacks.filter((f) => f.model === FABLE).length, 1, 'Fable at XL only');
});

test('named: a delegate naming Fable runs on B, and the Why line names B', async () => {
  const d = await route(NAMED);
  assert.deepEqual([d.tierSource, d.provider, d.model, d.account], ['named-model', 'claude', FABLE, B]);
  assert.match(why(d), new RegExp(`^Model named by the caller · claude-fable-5-2 on claude, subscription account ${B} with 90% quota left`));
  assert.deepEqual(d.reasons, [
    `Model named by the caller: ${FABLE}`,
    `Runs on Claude account ${B}, not default: Fable's weekly quota is at 100% on this account`,
  ]);
});

test("the Why line uses an account's name in Orbit when it has one", async () => {
  const d = await route(TIERED, { runner: { accountNames: { claude: { [B]: 'Work' } } } });
  assert.equal(d.account, B, 'the exec is built on the id');
  assert.match(why(d), /subscription account "Work" with 90% quota left/);
});

test('a pinned session judges only its account: on A, Fable is out and Opus serves L; named Fable has no account to run on', async () => {
  for (const opts of [
    { parent: { account: 'default', pinned: true } },
    // A workspace pinned to an account leaves nothing to Orbit, whatever the session says.
    { workspaceAccount: 'default', parent: { account: null, pinned: false } },
  ]) {
    const tiered = await route(TIERED, opts);
    assert.deepEqual([tiered.provider, tiered.model, tiered.account], ['claude', OPUS, undefined]);
    assert.ok(tiered.candidates.some((c) => c.model === FABLE && c.reason === "Fable's weekly quota is at 100% on this account"));
    assert.ok(!tiered.fallbacks.some((f) => f.model === FABLE), 'B is never judged');
    const named = await route(NAMED, opts);
    assert.equal(named.model, null);
    assert.deepEqual(named.candidates.map((c) => c.reason), ["Fable's weekly quota is at 100% on this account"]);
  }
});

test('a session pinned to B judges B alone: Fable runs, the child stays on the session account', async () => {
  const d = await route(TIERED, { parent: { account: B, pinned: true } });
  assert.deepEqual([d.model, d.account], [FABLE, undefined]);
  assert.equal(d.note, 'subscription with 90% quota left');
});

test('task runs and other callers that pass no parent account read one account, as before', async () => {
  const d = await route(TIERED, { parent: null });
  assert.deepEqual([d.model, d.account], [OPUS, undefined]);
});

test('a signed-out, paused or blocked account is skipped: with A spent on Fable and B out, Fable has no account', async () => {
  const blocked: RoutingHealthEntry = {
    state: 'blocked', model: null, kind: 'ACCOUNT_ACTION_REQUIRED', since: NOW.getTime() - HOUR, last: NOW.getTime() - HOUR,
    until: NOW.getTime() + 5 * HOUR, trips: 1, subject: `runner:runner-1:claude:${B}`,
  };
  const cases: Array<[string, Parameters<typeof route>[1], RegExp]> = [
    ['signed out', { runner: { bAuth: 'no' } }, new RegExp(`${B}: signed out`)],
    ['paused', { runner: { accountPauses: { claude: { [B]: later(2) } } } }, new RegExp(`${B}: paused`)],
    ['blocked', { health: new Map([[blocked.subject, [blocked]]]) }, new RegExp(`${B}: The account needs your action`)],
  ];
  for (const [what, opts, passedOver] of cases) {
    const d = await route(TIERED, opts);
    assert.deepEqual([d.model, d.account], [OPUS, 'default'], `B ${what}: Opus on A`);
    assert.ok(d.reasons.some((r) => r.startsWith('Claude accounts passed over:') && passedOver.test(r)), `${what}: ${d.reasons.join('\n')}`);
    assert.ok(d.candidates.some((c) => c.model === FABLE && c.reason === "default: Fable's weekly quota is at 100% on this account"));
  }
});

test('an account with no reading ranks after a read one: B unread, Fable has only B, and still runs there', async () => {
  const d = await route(TIERED, { runner: { bUnread: true } });
  assert.deepEqual([d.model, d.account], [FABLE, B]);
  assert.equal(d.note, `subscription account ${B}, quota unknown`);
});

// ───────────────────────────── routeSubagent on hand-built inputs ─────────────────────────────

const WEEK_MINS = 7 * 24 * 60;
const T = NOW.getTime();
type Standing = Omit<SubagentAccount, 'id' | 'label'>;
const weekly = (utilization: number, resetsIn: number, over: Partial<Standing> = {}): Standing => ({
  quota: { utilization, window: 'weekly' }, expiresAt: T + resetsIn, expiryWindowMins: WEEK_MINS, ...over,
});
const account = (id: string, standing: Standing, primary = false): SubagentAccount => ({ id, label: id, ...standing, ...(primary ? { primary } : {}) });

/** The built-in Claude sign-in: judged on `primary` alone, or with its other accounts beside it. */
function claude(primary: Standing, others: SubagentAccount[] = []): SubagentProvider {
  return {
    slug: 'claude', billing: 'subscription', inScope: true, credential: { kind: 'login', engine: 'claude' },
    engines: [{ engine: 'claude' }], account: primary,
    ...(others.length ? { accounts: [account('A', primary, true), ...others] } : {}),
  };
}
const signIn = (engine: string, standing: Standing): SubagentProvider => ({
  slug: engine, billing: 'subscription', inScope: true, credential: { kind: 'login', engine }, engines: [{ engine }], account: standing,
});

function input(optimizeFor: ModelRoutingOptimizeFor, providers: SubagentProvider[], over: Partial<SubagentRoutingInput> = {}): SubagentRoutingInput {
  return {
    type: 'general', definitionName: 'general', caller: { size: 'L' }, definition: {}, optimizeFor,
    parent: { engine: 'claude', provider: 'claude', model: OPUS, effort: 'high' },
    providers, blockedProviders: [],
    engines: { claude: { installed: true }, codex: { installed: true }, kimi: { installed: true } },
    modelCatalog: CATALOG, modelTiers: STARTING_MODEL_TIERS, now: T,
    ...over,
  };
}

/** Which model runs and the order the rest are tried in, by provider and model: what adding accounts must not change. */
const models = (d: SubagentRoutingDecision) => [[d.provider, d.model], ...d.fallbacks.map((f) => [f.provider, f.model])];

/** Accounts that would each pull the run their way if they decided the model: one whose weekly quota resets within a
 *  day (Balance's waste rule, Cost's soonest-expiry order), one with the most room, one unread. */
const TEMPTING = [
  account('B', weekly(10, 2 * HOUR)),
  account('C', weekly(1, 150 * HOUR)),
  account('D', { quota: null, unreadable: true }),
];

test('A at Fable 100% and B at 20%: named Fable runs on B in every mode; tiered, Balance and Intelligence run Fable on B', () => {
  const a = weekly(40, 72 * HOUR, { fableUtilization: 100 });
  const b = account('B', weekly(10, 120 * HOUR, { fableUtilization: 20 }));
  for (const mode of ['cost', 'balance', 'intelligence'] as const) {
    const named = routeSubagent(input(mode, [claude(a, [b])], { caller: { model: FABLE } }));
    assert.deepEqual([named.model, named.account], [FABLE, 'B'], mode);
    // A alone, as the route read it before: Fable is out and Opus serves L.
    assert.equal(routeSubagent(input(mode, [claude(a)])).model, OPUS, mode);
  }
  for (const mode of ['balance', 'intelligence'] as const) {
    const tiered = routeSubagent(input(mode, [claude(a, [b])]));
    assert.deepEqual([tiered.model, tiered.account], [FABLE, 'B'], mode);
    assert.deepEqual(tiered.fallbacks.map((f) => [f.model, f.account]), [[OPUS, 'A'], [FABLE, 'B'], [OPUS, 'A'], [SONNET, 'A']], `${mode}: L, XL, then M`);
  }
  // Cost ranks every candidate together by whose quota goes to waste first, as it always has: A's (72 hours) before
  // B's (120), so Opus on A runs, as it did with A alone, and Fable on B is the next candidate.
  const cost = routeSubagent(input('cost', [claude(a, [b])]));
  assert.deepEqual([cost.model, cost.account], [OPUS, 'A']);
  assert.deepEqual([cost.fallbacks[0].model, cost.fallbacks[0].account], [FABLE, 'B']);
});

test('an unread account ranks after a read one; Automatic\'s pick runs a model while it can', () => {
  const a = weekly(40, 72 * HOUR, { fableUtilization: 100 });
  const d = routeSubagent(input('balance', [claude(a, [
    account('U', { quota: null, unreadable: true }),
    account('R', weekly(60, 150 * HOUR, { fableUtilization: 30 })),
  ])]));
  assert.deepEqual([d.model, d.account], [FABLE, 'R'], 'R was read; U was not, though listed first');
  // Opus and Sonnet stay on A, which can run them, though R and U are listed beside it.
  const sonnet = routeSubagent(input('balance', [claude(weekly(40, 72 * HOUR), TEMPTING)], { caller: { size: 'M' } }));
  assert.deepEqual([sonnet.model, sonnet.account], [SONNET, 'A']);
  // Automatic's pick unread: a read account runs ahead of it.
  const unreadA = routeSubagent(input('balance', [claude({ quota: null, unreadable: true }, [account('R', weekly(60, 150 * HOUR))])], { caller: { size: 'M' } }));
  assert.equal(unreadA.account, 'R');
});

test('every account out: the claude provider is removed with each account named', () => {
  const d = routeSubagent(input('balance', [claude(weekly(95, 72 * HOUR), [
    account('B', weekly(10, 72 * HOUR, { signedOut: true })),
    account('C', weekly(10, 72 * HOUR, { paused: true })),
  ]), signIn('kimi', weekly(20, 72 * HOUR))]));
  assert.equal(d.provider, 'kimi');
  assert.ok(d.candidates.some((c) => c.provider === 'claude' && c.model === null
    && c.reason === "No Claude account on the parent's runner can run: A: at 95% of its weekly quota; B: signed out; C: paused"), JSON.stringify(d.candidates));
});

test('Cost: the model is unchanged by adding accounts, though one resets within the hour', () => {
  // Cost ranks every candidate together by when its quota goes to waste: Kimi's (resets in 30 hours) before Claude's
  // (72). B's two hours would put Claude first if B stood for Claude's rows; it does not while A can run them.
  const others = [signIn('codex', weekly(20, 100 * HOUR)), signIn('kimi', weekly(20, 30 * HOUR))];
  for (const size of ['M', 'L'] as const) {
    const before = routeSubagent(input('cost', [claude(weekly(30, 72 * HOUR)), ...others], { caller: { size } }));
    const after = routeSubagent(input('cost', [claude(weekly(30, 72 * HOUR), TEMPTING), ...others], { caller: { size } }));
    assert.equal(before.provider, 'kimi', size);
    assert.deepEqual(models(after), models(before), size);
  }
});

test('Balance: the model is unchanged by adding accounts, though one would otherwise go to waste within a day', () => {
  // Codex first in the owner's order, so its Sol is the preferred model at M; Claude's B resets in 2 hours, which
  // would be Balance's waste takeover if B stood for Sonnet.
  const providers = (claudeProvider: SubagentProvider) => [signIn('codex', weekly(20, 100 * HOUR)), claudeProvider, signIn('kimi', weekly(20, 72 * HOUR))];
  for (const size of ['M', 'L'] as const) {
    const before = routeSubagent(input('balance', providers(claude(weekly(30, 72 * HOUR))), { caller: { size } }));
    const after = routeSubagent(input('balance', providers(claude(weekly(30, 72 * HOUR), TEMPTING)), { caller: { size } }));
    assert.equal(before.provider, 'codex', size);
    assert.deepEqual(models(after), models(before), size);
  }
  // Claude preferred and near its limit on A: the takeover to the next model with room is as it was.
  const near = (claudeProvider: SubagentProvider) => [claudeProvider, signIn('kimi', weekly(20, 72 * HOUR))];
  const a = weekly(85, 72 * HOUR, { nearLimit: true });
  const before = routeSubagent(input('balance', near(claude(a)), { caller: { size: 'M' } }));
  const after = routeSubagent(input('balance', near(claude(a, TEMPTING)), { caller: { size: 'M' } }));
  assert.equal(before.provider, 'kimi');
  assert.deepEqual(models(after), models(before));
});

test('Intelligence: the model is unchanged by adding accounts', () => {
  const others = [signIn('codex', weekly(20, 3 * HOUR)), signIn('kimi', weekly(20, 2 * HOUR))];
  for (const size of ['M', 'L', 'XL'] as const) {
    const before = routeSubagent(input('intelligence', [claude(weekly(30, 72 * HOUR)), ...others], { caller: { size } }));
    const after = routeSubagent(input('intelligence', [claude(weekly(30, 72 * HOUR), TEMPTING), ...others], { caller: { size } }));
    assert.deepEqual(models(after), models(before), size);
    assert.equal(after.account, after.provider === 'claude' ? 'A' : undefined, size);
  }
});

// ───────────────────────────── running SubAgent children (T9): a tie-break, never ahead of quota or expiry ─────────────────────────────

const sonnetOn = (accounts: SubagentAccount[]) =>
  routeSubagent(input('balance', [claude(accounts[0], accounts.slice(1))], { caller: { size: 'M' } })).account;

test('load breaks a tie between accounts equal in quota and expiry, and the primary yields only to such an account', () => {
  const same = () => weekly(30, 100 * HOUR);
  // A is Automatic's pick. With equal B, the one with fewer children runs: A while B carries as many, B once A carries more.
  assert.equal(sonnetOn([{ ...account('A', same(), true), load: 1 }, { ...account('B', same()), load: 1 }]), 'A');
  assert.equal(sonnetOn([{ ...account('A', same(), true), load: 2 }, { ...account('B', same()), load: 1 }]), 'B');
  assert.equal(sonnetOn([{ ...account('A', same(), true), load: 0 }, { ...account('B', same()), load: 3 }]), 'A');
});

test('quota beats load: the account with fewer children but more of its quota used does not take the run', () => {
  const a = { ...account('A', weekly(30, 100 * HOUR), true), load: 5 };
  // B carries no children but has used more of its quota: A, the primary with room, keeps the run.
  assert.equal(sonnetOn([a, { ...account('B', weekly(60, 100 * HOUR)), load: 0 }]), 'A');
  // Of two accounts neither primary and equal but for quota, the one with more room wins though it carries more children.
  const d = routeSubagent(input('balance', [claude(weekly(95, 100 * HOUR, { fableUtilization: 100 }), [
    { ...account('B', weekly(60, 100 * HOUR)), load: 0 },
    { ...account('C', weekly(10, 100 * HOUR)), load: 4 },
  ])], { caller: { model: FABLE } }));
  assert.equal(d.account, 'C');
  // Expiry beats load the same way: B resets sooner and carries more children, and still runs Fable ahead of C.
  const e = routeSubagent(input('balance', [claude(weekly(95, 100 * HOUR, { fableUtilization: 100 }), [
    { ...account('B', weekly(30, 10 * HOUR)), load: 9 },
    { ...account('C', weekly(30, 100 * HOUR)), load: 0 },
  ])], { caller: { model: FABLE } }));
  assert.equal(e.account, 'B');
});

test('A at Fable 100% and B at 20% still routes Fable to B with children running on B', () => {
  const a = { ...weekly(40, 72 * HOUR, { fableUtilization: 100 }), load: 0 };
  const b = { ...account('B', weekly(10, 120 * HOUR, { fableUtilization: 20 })), load: 6 };
  for (const mode of ['balance', 'intelligence'] as const) {
    const named = routeSubagent(input(mode, [claude(a, [b])], { caller: { model: FABLE } }));
    assert.deepEqual([named.model, named.account], [FABLE, 'B'], mode);
    const tiered = routeSubagent(input(mode, [claude(a, [b])]));
    assert.deepEqual([tiered.model, tiered.account], [FABLE, 'B'], mode);
  }
});
