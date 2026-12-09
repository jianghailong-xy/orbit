/**
 * A subscription behind pace takes a task's first run ahead of the Agent's own engine (docs/model-routing-design.md
 * §6.1, owner 2026-12-04): the reading each candidate carries (the weekly or monthly quota its model spends, not
 * fullestWindow's mix), the switch and its reason line and marker, the order among accounts behind pace, the hourly
 * cap, and every run that stays where it would have gone. Pure: no case holds a database (the dispatch's own reads are
 * in task-model-routing-pace.pg.spec.ts).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { longBuckets, type PlanUsageLongBucket, type PlanUsageSnapshot, type RunnerModelCatalog } from '@orbit/shared';

import { STARTING_MODEL_TIERS } from '../test-support/starting-model-tiers';
import {
  ENGINE_QUOTA_LIMIT,
  PACE_MARGIN_POINTS,
  PACE_READING_MAX_AGE_MS,
  drawBand,
  paceDeficit,
  routeSubagent,
  routeTaskRun,
  tierDraw,
  type ModelRoutingInput,
  type ModelRoutingLevel,
  type RoutingHealthEntry,
  type SubagentProvider,
  type SubagentRoutingInput,
} from './model-routing';
import type { ModelTierCellStanding, ModelTierRow } from './model-tier-table';

const NOW = Date.parse('2026-12-04T12:00:00.000Z');
const WEEK = 7 * 24 * 60;
const MINUTE = 60_000;

const SONNET = 'claude-sonnet-5-5';
const FABLE = 'claude-fable-5-2';
const OPUS = 'claude-opus-5-5';
const HYDROGEN = 'gemini-4-hydrogen';
const NEON = 'gemini-4-neon';
const TERRA = 'gpt-6.1-terra';
const LEVELS = ['low', 'medium', 'high'];

const CATALOG: RunnerModelCatalog = {
  claude: [{ value: FABLE, label: 'Fable 5.2' }, { value: OPUS, label: 'Opus 5.5' }, { value: SONNET, label: 'Sonnet 5.5' }],
  codex: [{ value: TERRA, label: 'GPT-6.1 Terra', reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'] }],
  antigravity: [
    { value: HYDROGEN, label: 'Gemini 4 Hydrogen', reasoningLevels: LEVELS },
    { value: NEON, label: 'Gemini 4 Neon', reasoningLevels: LEVELS },
  ],
};

/** One weekly (or `mins` long) quota used `used`%, with `left` of it still to run, read `ago` before NOW. */
function bucket(
  id: string,
  scope: string,
  used: number,
  left: number,
  { mins = WEEK, ago = 5 * MINUTE, name = '' }: { mins?: number; ago?: number; name?: string } = {},
): PlanUsageLongBucket {
  return {
    id, name, scope, utilization: used, windowMins: mins,
    resetsAt: new Date(NOW + left * mins * MINUTE).toISOString(), observedAt: new Date(NOW - ago).toISOString(),
  };
}
const gemini = (used: number, left: number, over: Parameters<typeof bucket>[4] = {}) =>
  bucket('gemini-weekly', 'gemini', used, left, { name: 'Gemini', ...over });
const week = (used: number, left: number, over: Parameters<typeof bucket>[4] = {}) => bucket('sevenDay', 'all', used, left, over);

type Account = NonNullable<SubagentProvider['account']>;
/** An engine's own sign-in on runner r1, its account `default`: what dispatch spends there. */
const signIn = (engine: string, buckets: PlanUsageLongBucket[], account: Partial<Account> = {}): SubagentProvider => ({
  slug: engine, billing: 'subscription', inScope: true, credential: { kind: 'login', engine }, engines: [{ engine }],
  account: { quota: { utilization: 20, window: 'weekly' }, paceBuckets: buckets, subject: `runner:r1:${engine}:default`, ...account },
});

/** The Agent's own Claude: half its week used with half to go, on pace (−5 behind). */
const CLAUDE_ON_PACE = signIn('claude', [week(50, 0.5)]);
/** Antigravity's Gemini quota: 4% used with 68% of its week to go, 24.8 points behind pace. */
const AGY_BEHIND = signIn('antigravity', [gemini(4, 0.68), bucket('3p-weekly', '3p', 70, 0.68, { name: 'third-party' })]);
const CODEX_ON_PACE = signIn('codex', [bucket('secondary', 'all', 60, 0.4)]);

/** A task id whose draw falls in `band`: the first of `task-0`, `task-1`, … that does. */
function taskIn(band: ReturnType<typeof drawBand>): string {
  for (let i = 0; ; i += 1) if (drawBand(tierDraw(`task-${i}`)) === band) return `task-${i}`;
}
const NORMAL_BAND = taskIn('normal');

function pool(providers: SubagentProvider[], table: readonly ModelTierRow[], over: Partial<SubagentRoutingInput> = {}): SubagentRoutingInput {
  return {
    type: 'task', definitionName: 'the task', caller: {}, definition: {}, optimizeFor: 'cost',
    parent: { engine: 'claude', provider: 'claude', model: '', effort: null },
    providers, blockedProviders: [], engines: null, modelCatalog: CATALOG, modelTiers: table, now: NOW,
    ...over,
  };
}

interface Run {
  taskId?: string;
  level?: ModelRoutingLevel;
  providers?: SubagentProvider[];
  table?: readonly ModelTierRow[];
  /** The hour's eligible first runs before this one, and by account the ones sent this way. */
  paced?: { eligible: number; bySubject?: Record<string, number> } | null;
  over?: Partial<ModelRoutingInput>;
  pool?: Partial<SubagentRoutingInput>;
}

/** One first run of an evidence-judged task on a Claude Agent, as a dispatch routes it. */
function run({
  taskId = NORMAL_BAND, level = 'M', providers = [CLAUDE_ON_PACE, AGY_BEHIND, CODEX_ON_PACE], table = STARTING_MODEL_TIERS,
  paced = { eligible: 0 }, over = {}, pool: poolOver = {},
}: Run = {}) {
  return routeTaskRun({
    task: { modelHint: level },
    features: { completionCriterion: 'EVIDENCE_JUDGMENT', hasAcceptanceCommand: false, verifiesTask: false, isForeman: false },
    baseline: { provider: 'claude', model: null, effort: null },
    history: [],
    environment: { runtime: 'claude', modelCatalog: CATALOG },
    pool: pool(providers, table, poolOver),
    draw: {
      taskId, exploration: true, exploreRuns: new Map(), trialRuns: new Map(),
      ...(paced ? { paceRuns: { eligible: paced.eligible, bySubject: new Map(Object.entries(paced.bySubject ?? {})) } } : {}),
    },
    ...over,
  });
}

const picked = (d: ReturnType<typeof routeTaskRun>) => [d.provider, d.model, d.effort, d.pickLevel];
const paceLines = (d: ReturnType<typeof routeTaskRun>) => d.reasons.filter((r) => r.startsWith('Quota: '));
const OWN_M = ['claude', SONNET, 'medium', 'M'];
const OWN_ENGINE_LINE = "Engine claude: this agent's own engine, which can take the run at tier M";

/** The run stays where it would have gone, and says nothing of pace. */
function stays(d: ReturnType<typeof routeTaskRun>, name: string, where = OWN_M): void {
  assert.deepEqual(picked(d), where, name);
  assert.equal(d.quotaPace, undefined, name);
  assert.deepEqual(paceLines(d), [], name);
}

const tableWith = (change: Record<string, Partial<ModelTierRow>>): ModelTierRow[] =>
  STARTING_MODEL_TIERS.map((row) => (change[row.name] ? { ...row, ...change[row.name] } : row));
const cell = (state: ModelTierCellStanding['state'], queue: number | null = null): ModelTierCellStanding => ({
  state, since: '', queue, passes: 2, samples: 10, effectivePasses: 2, effectiveSamples: 10, open: 0,
});
const health = (state: RoutingHealthEntry['state']): RoutingHealthEntry => ({
  state, model: null, kind: 'UNCLASSIFIED_ADMISSION', since: 0, last: 0, until: 0, trips: 1, subject: 's',
});

// ── the reading each candidate carries (step 1) ─────────────────────────────────────────────────

test('a 60%-used 5-hour window and a 4%-used week: the account reads 60%, the candidate\'s pace reads the week', () => {
  const snapshot: PlanUsageSnapshot = {
    fiveHour: { utilization: 60, resetsAt: new Date(NOW + 2 * 3_600_000).toISOString() },
    sevenDay: { utilization: 4, resetsAt: new Date(NOW + 0.68 * WEEK * MINUTE).toISOString() },
    fetchedAt: new Date(NOW - 5 * MINUTE).toISOString(),
  };
  const buckets = longBuckets('claude', snapshot);
  assert.deepEqual(buckets.map((b) => [b.id, b.utilization, b.windowMins]), [['sevenDay', 4, WEEK]], 'the 5-hour window is no week');
  const d = routeSubagent({
    ...pool([{ ...signIn('claude', buckets), account: {
      quota: { utilization: 60, window: '5-hour' }, paceBuckets: buckets, subject: 'runner:r1:claude:default',
    } }], STARTING_MODEL_TIERS),
    caller: { size: 'M' }, readPace: true,
  });
  assert.equal(d.model, SONNET);
  assert.match(d.note!, /40% quota left/, 'the account still ranks by its fullest window');
  assert.deepEqual(d.pace, {
    bucket: 'sevenDay', name: '', utilization: 4, resetsAt: Date.parse(snapshot.sevenDay!.resetsAt!), windowMins: WEEK,
    observedAt: NOW - 5 * MINUTE, subject: 'runner:r1:claude:default',
  });
  assert.equal(Math.round(paceDeficit(d.pace!, NOW)!), 25);
});

test('on Antigravity a Gemini model reads the Gemini week, any other model the third-party week', () => {
  const snapshot: PlanUsageSnapshot = {
    buckets: [
      { id: 'gemini-5h', window: '5h', remainingFraction: 0.4, resetTime: new Date(NOW + 3_600_000).toISOString() },
      { id: 'gemini-weekly', window: 'weekly', remainingFraction: 0.96, resetTime: new Date(NOW + 0.68 * WEEK * MINUTE).toISOString() },
      { id: '3p-weekly', window: 'weekly', remainingFraction: 0.3, resetTime: new Date(NOW + 0.5 * WEEK * MINUTE).toISOString() },
    ],
    fetchedAt: new Date(NOW - MINUTE).toISOString(),
  };
  const buckets = longBuckets('antigravity', snapshot);
  assert.deepEqual(buckets.map((b) => [b.id, b.scope, b.name]), [['gemini-weekly', 'gemini', 'Gemini'], ['3p-weekly', '3p', 'third-party']]);
  const catalog: RunnerModelCatalog = { antigravity: [...CATALOG.antigravity!, { value: 'claude-sonnet-5-5-high', label: 'Sonnet' }] };
  const d = routeSubagent({ ...pool([signIn('antigravity', buckets)], STARTING_MODEL_TIERS, { modelCatalog: catalog }), caller: { size: 'M' }, readPace: true });
  const all = [{ model: d.model, pace: d.pace }, ...d.fallbacks];
  const of = (model: string) => all.find((c) => c.model === model)?.pace;
  assert.deepEqual([of(HYDROGEN)?.bucket, Math.round(of(HYDROGEN)!.utilization)], ['gemini-weekly', 4]);
  assert.deepEqual([of(NEON)?.bucket], ['gemini-weekly']);
  assert.deepEqual([of('claude-sonnet-5-5-high')?.bucket, Math.round(of('claude-sonnet-5-5-high')!.utilization)], ['3p-weekly', 70]);
});

test('a SubAgent route carries no reading: only a task run reads pace', () => {
  const d = routeSubagent({ ...pool([AGY_BEHIND], STARTING_MODEL_TIERS), caller: { size: 'M' } });
  assert.equal(d.pace, undefined);
  assert.ok(d.fallbacks.every((c) => c.pace === undefined));
});

// ── the switch (steps 2, 3, 5) ─────────────────────────────────────────────────────────────────

test('a first run that would stay on the Agent\'s own engine goes to a subscription 20 or more points behind pace', () => {
  const d = run();
  assert.deepEqual([d.level, ...picked(d)], ['M', 'antigravity', HYDROGEN, 'medium', 'M']);
  assert.deepEqual(paceLines(d), [
    "Quota: antigravity Gemini is 25 points behind pace for its week (4% used, 68% of the week left), so gemini-4-hydrogen runs before claude, this agent's own engine",
  ]);
  assert.equal(d.reasons.includes(OWN_ENGINE_LINE), false);
  assert.equal(d.reasons.at(-1), `Runs on ${HYDROGEN} · medium on antigravity, subscription with 80% quota left`);
  assert.equal(d.reasons.some((r) => r.startsWith('Picked ')), false);
  assert.deepEqual(d.quotaPace, {
    subject: 'runner:r1:antigravity:default', provider: 'antigravity', engine: 'antigravity', model: HYDROGEN,
    bucket: 'gemini-weekly', utilization: 4, left: 0.68, windowMins: WEEK,
    resetsAt: new Date(NOW + 0.68 * WEEK * MINUTE).toISOString(), observedAt: new Date(NOW - 5 * MINUTE).toISOString(),
    deficit: d.quotaPace!.deficit, ownDeficit: -5,
  });
  assert.ok(Math.abs(d.quotaPace!.deficit - 24.8) < 1e-9);
  assert.equal(d.policyVersion, 10);
  // Pace is against the ENGINE_QUOTA_LIMIT ceiling, not 100: the same reading against 100 would be 28.
  assert.equal(ENGINE_QUOTA_LIMIT, 90);
  assert.equal(PACE_MARGIN_POINTS, 20);
  // Nothing else of the run changes: the draw is the same, and it is in neither arm.
  assert.equal(d.tierTrial, undefined);
  assert.equal(d.explore, undefined);
});

test('the same account exactly at the margin is behind pace; just short of it is not', () => {
  // (90 − u) − 0.5 × 90 = 20 at u = 25.
  assert.equal(run({ providers: [CLAUDE_ON_PACE, signIn('antigravity', [gemini(25, 0.5)])] }).provider, 'antigravity');
  stays(run({ providers: [CLAUDE_ON_PACE, signIn('antigravity', [gemini(25.5, 0.5)])] }), 'under 20 behind');
});

test('furthest behind first, then the soonest reset, then the router\'s order', () => {
  const codexFurther = signIn('codex', [bucket('secondary', 'all', 2, 0.6)]);
  assert.deepEqual(picked(run({ providers: [CLAUDE_ON_PACE, AGY_BEHIND, codexFurther] })), ['codex', TERRA, 'medium', 'M']);
  // Equal deficits: the week resets before the month.
  const codexMonth = signIn('codex', [bucket('secondary', 'all', 4, 0.68, { mins: 30 * 24 * 60 })]);
  assert.deepEqual(picked(run({ providers: [CLAUDE_ON_PACE, codexMonth, AGY_BEHIND] })), ['antigravity', HYDROGEN, 'medium', 'M']);
  // Equal readings: the router's order, which is the owner's provider order here.
  const codexSame = signIn('codex', [bucket('secondary', 'all', 4, 0.68)]);
  assert.equal(run({ providers: [CLAUDE_ON_PACE, AGY_BEHIND, codexSame] }).provider, 'antigravity');
  assert.equal(run({ providers: [CLAUDE_ON_PACE, codexSame, AGY_BEHIND] }).provider, 'codex');
  // A month says so.
  assert.match(paceLines(run({ providers: [CLAUDE_ON_PACE, codexMonth] }))[0],
    /^Quota: codex is 25 points behind pace for its month \(4% used, 68% of the month left\), so gpt-6\.1-terra runs before claude/);
});

// ── the hourly cap (step 4) ────────────────────────────────────────────────────────────────────

/** Routes `count` first runs in a row as one dispatch counts them: each eligible run adds to the hour's eligible runs,
 *  and each one sent adds to its account's. Returns the provider each run went to. */
function hour(count: number, providers: SubagentProvider[], between: (i: number) => Run | null = () => null): string[] {
  let eligible = 0;
  const bySubject: Record<string, number> = {};
  const went: string[] = [];
  for (let i = 0; i < count; i++) {
    const other = between(i);
    const d = run({ providers, ...(other ?? {}), paced: { eligible, bySubject: { ...bySubject } } });
    if (d.quotaPaceEligible) eligible += 1;
    if (d.quotaPace) bySubject[d.quotaPace.subject] = (bySubject[d.quotaPace.subject] ?? 0) + 1;
    went.push(other ? `pinned:${d.provider}` : d.provider);
  }
  return went;
}

test('one account behind pace takes every other eligible first run in the hour: the 1st, the 3rd, the 5th', () => {
  const agy = 'runner:r1:antigravity:default';
  assert.deepEqual(hour(6, [CLAUDE_ON_PACE, AGY_BEHIND, CODEX_ON_PACE]),
    ['antigravity', 'claude', 'antigravity', 'claude', 'antigravity', 'claude']);
  // The rule itself: an account may take the run while 2 × its runs ≤ the eligible runs before this one.
  assert.equal(run({ paced: { eligible: 0 } }).provider, 'antigravity', 'the first goes');
  stays(run({ paced: { eligible: 1, bySubject: { [agy]: 1 } } }), 'it has the only one: the second stays');
  assert.equal(run({ paced: { eligible: 2, bySubject: { [agy]: 1 } } }).provider, 'antigravity', 'one of two: the third goes');
  stays(run({ paced: { eligible: 3, bySubject: { [agy]: 2 } } }), 'two of three');
  assert.equal(run({ paced: { eligible: 4, bySubject: { [agy]: 2 } } }).provider, 'antigravity', 'two of four');
  // Runs kept on the Agent's own engine count as much as the ones sent: eight kept, one sent, it may take the next.
  assert.equal(run({ paced: { eligible: 9, bySubject: { [agy]: 1 } } }).provider, 'antigravity');
  // A run kept, and one sent, both carry the flag the next dispatch counts.
  assert.equal(run({ paced: { eligible: 1, bySubject: { [agy]: 1 } } }).quotaPaceEligible, true);
  assert.equal(run().quotaPaceEligible, true);
});

test('two accounts behind pace take turns, and every eligible run leaves the Agent\'s own engine', () => {
  // Codex 23.8 behind where Antigravity is 24.8: Antigravity first, then Codex while Antigravity has its half.
  const codexBehind = signIn('codex', [bucket('secondary', 'all', 5, 0.68)]);
  assert.deepEqual(hour(6, [CLAUDE_ON_PACE, AGY_BEHIND, codexBehind]),
    ['antigravity', 'codex', 'antigravity', 'codex', 'antigravity', 'codex']);
  const d = run({ providers: [CLAUDE_ON_PACE, AGY_BEHIND, codexBehind], paced: { eligible: 1, bySubject: { 'runner:r1:antigravity:default': 1 } } });
  assert.deepEqual(picked(d), ['codex', TERRA, 'medium', 'M']);
  assert.equal(d.quotaPace?.subject, 'runner:r1:codex:default');
});

test('pinned runs, verifications, drawn runs and re-runs count neither for nor against the cap', () => {
  const providers = [CLAUDE_ON_PACE, AGY_BEHIND, CODEX_ON_PACE];
  // None of them carries the flag a dispatch counts.
  const pinned = run({ over: { task: { modelHint: 'M', model: OPUS } } });
  const engine = run({ over: { task: { modelHint: 'M', engine: 'claude' } } });
  const verifies = run({
    over: { features: { completionCriterion: 'EVIDENCE_JUDGMENT', verifiesTask: true }, engines: { verifiedRunEngine: 'codex' } },
  });
  const terraAtL = tableWith({ 'GPT-6.1 Terra': { trial: { tier: 'L', startedAt: new Date('2026-12-04T04:00:00Z') } } });
  const trial = run({ taskId: taskIn('trial'), level: 'L', table: terraAtL });
  const control = run({ taskId: taskIn('normal'), level: 'L', table: terraAtL });
  const explore = run({ taskId: taskIn('explore'), level: 'L', table: tableWith({
    'Claude Opus 5.5': { standing: { L: { ...cell('below', 1), part: 'below', samples: 1, effectiveSamples: 1 } } },
  }) });
  const rerun = run({ over: { history: [{ ordinal: 1, status: 'FINISHED', outcome: 'OK', level: 'M', model: SONNET, runtime: 'claude' }] } });
  assert.deepEqual([trial.tierTrial?.arm, control.tierTrial?.arm, explore.explore?.part], ['trial', 'control', 'below']);
  for (const [name, d] of Object.entries({ pinned, engine, verifies, trial, control, explore, rerun })) {
    assert.equal(d.quotaPaceEligible, undefined, name);
    assert.equal(d.quotaPace, undefined, name);
  }
  // So a pinned run between two eligible ones leaves the turn where it was: the 1st goes, the pinned one keeps its
  // pin, the 2nd eligible run stays, the 3rd goes.
  assert.deepEqual(hour(4, providers, (i) => (i === 1 ? { over: { task: { modelHint: 'M', model: OPUS } } } : null)),
    ['antigravity', 'pinned:claude', 'claude', 'antigravity']);
});

// ── every run that stays (step 6) ─────────────────────────────────────────────────────────────

test('the run stays on the Agent\'s own engine when the other account is not one to spend first', () => {
  const agy = (buckets: PlanUsageLongBucket[], account: Partial<Account> = {}) => [CLAUDE_ON_PACE, signIn('antigravity', buckets, account)];
  const cases: Array<[string, Run]> = [
    ['under 20 behind', { providers: agy([gemini(4, 0.8)]) }],
    ['its reading is stale', { providers: agy([gemini(4, 0.68, { ago: PACE_READING_MAX_AGE_MS + MINUTE })]) }],
    ['its reading names no time', { providers: agy([{ ...gemini(4, 0.68), observedAt: null }]) }],
    ['its window is 5 hours', { providers: agy([gemini(4, 0.68, { mins: 300 })]) }],
    ['it is near its limit', { providers: agy([gemini(4, 0.68)], { nearLimit: true }) }],
    ['it is at its limit', { providers: agy([gemini(4, 0.68)], { quota: { utilization: 92, window: '5-hour' } }) }],
    ['it is paused', { providers: agy([gemini(4, 0.68)], { paused: true }) }],
    ['its reset is unknown', { providers: agy([{ ...gemini(4, 0.68), resetsAt: null }]) }],
    ['its reset has passed', { providers: agy([gemini(4, -0.01)]) }],
    ['no reading of its own account', { providers: agy([gemini(4, 0.68)], { subject: undefined }) }],
    ['no reading at all', { providers: agy([]) }],
    ['it is suspect', { providers: agy([gemini(4, 0.68)], { health: [health('suspect')] }) }],
    ['it is due its trial', { providers: agy([gemini(4, 0.68)], { health: [health('trial-due')] }) }],
    ['the Agent\'s own credential is further behind', { providers: [signIn('claude', [week(4, 0.5)]), AGY_BEHIND] }],
    ['it is shown worse at the tier', { table: tableWith({ 'Gemini 4 Hydrogen': { standing: { M: cell('worse') } } }) }],
    ['it is benched', { table: tableWith({ 'Gemini 4 Hydrogen': { benchedAt: new Date('2026-12-01T00:00:00Z') } }) }],
    ['a retry after a usage limit', { over: { history: [{ ordinal: 1, status: 'FAILED', outcome: 'FAILED', notCounted: 'usage-limit', level: 'M', model: SONNET, runtime: 'claude' }] } }],
    ['a reopened task', { over: { history: [{ ordinal: 1, status: 'FINISHED', outcome: 'OK', level: 'M', model: SONNET, runtime: 'claude' }] } }],
    ['an engine pin', { over: { task: { modelHint: 'M', engine: 'claude' } } }],
    ['a provider pin', { over: { task: { modelHint: 'M', provider: 'claude' } } }],
    ['a route nothing is dispatched by (the Suggested picker)', { paced: null }],
  ];
  for (const [name, value] of cases) stays(run(value), name);
  // The same fixtures with nothing ruling the run out do leave, so each case above is what kept it.
  assert.equal(run().provider, 'antigravity');
});

test('a model pin keeps its model, and a verification its fresh pair of eyes', () => {
  const pinned = run({ over: { task: { modelHint: 'M', model: OPUS } } });
  assert.deepEqual([pinned.provider, pinned.model, pinned.quotaPace], ['claude', OPUS, undefined]);
  // A verification of a task that last ran on Codex: Claude, the fresh engine, keeps it.
  const verifies = run({
    over: {
      features: { completionCriterion: 'EVIDENCE_JUDGMENT', verifiesTask: true },
      engines: { verifiedRunEngine: 'codex' },
    },
  });
  stays(verifies, 'a verification');
});

test('a pool is not judged on pace: dispatch may spend a member other than the one read', () => {
  const codexPool: SubagentProvider = {
    slug: 'codex-pool', billing: 'subscription', inScope: true, credential: { kind: 'pool', engine: 'codex' },
    engines: [{ engine: 'codex' }],
    pool: { members: [{ label: 'one', quota: { utilization: 2, window: 'weekly' } }] },
    account: { paceBuckets: [bucket('secondary', 'all', 2, 0.68)], subject: 'pool' },
  };
  stays(run({ providers: [CLAUDE_ON_PACE, codexPool] }), 'a pool');
  // Nor a subscription token: the account dispatch spends is the token's, which the runner never reads.
  const token: SubagentProvider = {
    slug: 'my-codex', billing: 'subscription', inScope: true, credential: { kind: 'key', presetSlug: 'openai' },
    engines: [{ engine: 'codex' }], account: { paceBuckets: [bucket('secondary', 'all', 2, 0.68)], subject: 'token' },
  };
  stays(run({ providers: [CLAUDE_ON_PACE, token] }), 'a subscription token');
});

test('a candidate in another tier only is not one: the run asks a tier, and keeps it', () => {
  // Asked L: Hydrogen serves M only, one tier below; Neon serves L.
  const providers = [CLAUDE_ON_PACE, signIn('antigravity', [gemini(4, 0.68)])];
  const catalog: RunnerModelCatalog = { ...CATALOG, antigravity: [{ value: HYDROGEN, label: 'Gemini 4 Hydrogen', reasoningLevels: LEVELS }] };
  stays(run({ level: 'L', providers, pool: { modelCatalog: catalog }, over: { environment: { runtime: 'claude', modelCatalog: catalog } } }),
    'only a lower tier', ['claude', FABLE, 'high', 'L']);
  // With Neon at L in the catalogue, the same account takes it.
  assert.deepEqual(picked(run({ level: 'L', providers })), ['antigravity', NEON, 'high', 'L']);
  // Gated off the tier: Fable's own weekly limit spent takes Fable out, Opus keeps the Agent's engine at L.
  const fableOut = signIn('claude', [week(50, 0.5)], { fableUtilization: 95 });
  const d = run({ level: 'L', providers: [fableOut, signIn('antigravity', [gemini(4, 0.68)], { quota: { utilization: 95, window: '5-hour' } })] });
  stays(d, 'gated', ['claude', OPUS, 'high', 'L']);
});

// ── the draw is untouched (step 3) ─────────────────────────────────────────────────────────────

test('a drawn run is never sent this way: the trial, its control arm and an exploration run are as they were', () => {
  const trialAt = (tier: ModelRoutingLevel) => ({ trial: { tier, startedAt: new Date('2026-12-04T04:00:00Z') } });
  const terraAtL = tableWith({ 'GPT-6.1 Terra': trialAt('L') });
  const providers = [CLAUDE_ON_PACE, AGY_BEHIND, signIn('codex', [bucket('secondary', 'all', 60, 0.4)])];
  const without = (r: Run) => run({ ...r, providers: providers.map((p) => ({ ...p, account: { ...p.account, paceBuckets: [] } })) });
  for (const [band, table] of [['trial', terraAtL], ['normal', terraAtL], ['explore', tableWith({
    'Claude Opus 5.5': { standing: { L: { ...cell('below', 1), part: 'below', samples: 1, effectiveSamples: 1 } } },
  })]] as const) {
    const value: Run = { taskId: taskIn(band), level: 'L', table, providers };
    const d = run(value);
    assert.deepEqual(d, without(value), band);
    assert.equal(d.quotaPace, undefined, band);
  }
  assert.equal(run({ taskId: taskIn('trial'), level: 'L', table: terraAtL, providers }).tierTrial?.arm, 'trial');
  assert.equal(run({ taskId: taskIn('normal'), level: 'L', table: terraAtL, providers }).tierTrial?.arm, 'control');
  assert.equal(run({ taskId: taskIn('normal'), level: 'L', table: terraAtL, providers }).model, FABLE, 'the control arm keeps its pick');
  // Outside an episode the same normal-band run is sent to the account behind pace.
  assert.deepEqual(picked(run({ taskId: taskIn('normal'), level: 'L', providers })), ['antigravity', NEON, 'high', 'L']);
});

test('the deficit: what an even spend to the ceiling would have used by now, less what was', () => {
  const reading = (used: number, left: number, resets = true) => ({
    bucket: 'b', name: '', utilization: used, windowMins: WEEK, observedAt: NOW, subject: 's',
    resetsAt: resets ? NOW + left * WEEK * MINUTE : null,
  });
  assert.equal(paceDeficit(reading(0, 0), NOW), null, 'a reset now is none ahead');
  assert.equal(paceDeficit(reading(0, 1), NOW), 0, 'a fresh week, nothing used: on pace');
  assert.equal(paceDeficit(reading(45, 0.5), NOW), 0, 'half used to the ceiling at half time: on pace');
  assert.equal(paceDeficit(reading(10, 0.25), NOW), 57.5);
  assert.equal(paceDeficit(reading(10, 2), NOW), -10, 'a reset further off than the window counts as the whole window');
  assert.equal(paceDeficit(reading(10, 0.5, false), NOW), null);
});

