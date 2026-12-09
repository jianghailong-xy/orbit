/**
 * Tier trials in the router (docs/model-tier-adaptive-design.md §6.1 to §6.6): which runs are a tier trial or its
 * control, the candidate one tier below at the effort the promotion would write, the account and the money rule, the
 * caps of a day and of an episode, and what the decision records and says. Pure: no case holds a database (the
 * dispatch's own reads and the recorded arms are in task-model-routing-shadow.pg.spec.ts).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunnerModelCatalog } from '@orbit/shared';

import { STARTING_MODEL_TIERS } from '../test-support/starting-model-tiers';
import {
  drawBand,
  promotionEffort,
  routeTaskRun,
  tierDraw,
  type ModelRoutingInput,
  type ModelRoutingLevel,
  type ModelRoutingRun,
  type RoutingHealthEntry,
  type SubagentProvider,
  type SubagentRoutingInput,
  type TierTrialRuns,
} from './model-routing';
import { TRIAL_MAX_SAMPLES, TRIAL_RUNS_PER_ROW_PER_DAY } from './model-tier-evidence';
import type { ModelTierRow } from './model-tier-table';

const SONNET = 'claude-sonnet-5-5';
const OPUS = 'claude-opus-5-5';
const FABLE = 'claude-fable-5-2';
const TERRA = 'gpt-6.1-terra';
const FLASH = 'deepseek-flash';

const CATALOG: RunnerModelCatalog = {
  claude: [{ value: FABLE, label: 'Fable 5.2' }, { value: OPUS, label: 'Opus 5.5' }, { value: SONNET, label: 'Sonnet 5.5' }],
  codex: [{ value: TERRA, label: 'GPT-6.1 Terra', reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'] }],
};

const rowOf = (name: string, table: readonly ModelTierRow[] = STARTING_MODEL_TIERS) => table.find((row) => row.name === name)!;
const tableWith = (change: Record<string, Partial<ModelTierRow>>): ModelTierRow[] =>
  STARTING_MODEL_TIERS.map((row) => (change[row.name] ? { ...row, ...change[row.name] } : row));
const trialAt = (tier: ModelRoutingLevel) => ({ trial: { tier, startedAt: new Date('2026-12-04T04:00:00Z') } });
/** The table as the daily job would leave it with GPT-6.1 Terra, a tier M row, being tried at L. */
const TERRA_AT_L = tableWith({ 'GPT-6.1 Terra': trialAt('L') });

type Account = NonNullable<SubagentProvider['account']>;
const signIn = (engine: string, utilization = 20, account: Partial<Account> = {}): SubagentProvider => ({
  slug: engine, billing: 'subscription', inScope: true, credential: { kind: 'login', engine }, engines: [{ engine }],
  account: { quota: { utilization, window: 'weekly' }, ...account },
});
/** A DeepSeek key whose preset ships deepseek-flash at M: a list of its own, with no efforts. */
const deepseekKey = (level: ModelRoutingLevel = 'M'): SubagentProvider => ({
  slug: 'deepseek', billing: 'key', inScope: true, credential: { kind: 'key', presetSlug: 'deepseek' },
  engines: [{ engine: 'opencode', models: [{ model: FLASH, effort: null, level, outputPricePerMTok: 0.6 }] }],
});
const EVERY = [signIn('claude'), signIn('codex')];

const health = (state: RoutingHealthEntry['state']): RoutingHealthEntry => ({
  state, model: null, kind: 'UNCLASSIFIED_ADMISSION', since: 0, last: 0, until: 0, trips: 1, subject: 's',
});

/** A task id whose draw falls in `band`: the first of `task-0`, `task-1`, … that does. */
function taskIn(band: ReturnType<typeof drawBand>): string {
  for (let i = 0; ; i += 1) if (drawBand(tierDraw(`task-${i}`)) === band) return `task-${i}`;
}
const TRIED = taskIn('trial');
const CONTROL = taskIn('normal');
const EXPLORE_BAND = taskIn('explore');

function pool(providers: SubagentProvider[], table: readonly ModelTierRow[], over: Partial<SubagentRoutingInput> = {}): SubagentRoutingInput {
  return {
    type: 'task', definitionName: 'the task', caller: {}, definition: {}, optimizeFor: 'cost',
    parent: { engine: 'claude', provider: 'claude', model: '', effort: null },
    providers, blockedProviders: [], engines: null, modelCatalog: CATALOG, modelTiers: table,
    ...over,
  };
}

interface Run {
  taskId?: string;
  level?: ModelRoutingLevel;
  table?: readonly ModelTierRow[];
  providers?: SubagentProvider[];
  /** The counts of the row on trial: none, unless given. */
  counted?: Partial<TierTrialRuns>;
  row?: string;
  over?: Partial<ModelRoutingInput>;
  pool?: Partial<SubagentRoutingInput>;
}

/** One first run of an evidence-judged task on a Claude Agent, as a dispatch routes it. */
function run({ taskId = TRIED, level = 'L', table = TERRA_AT_L, providers = EVERY, counted, row = 'GPT-6.1 Terra', over = {}, pool: poolOver = {} }: Run = {}) {
  return routeTaskRun({
    task: { modelHint: level },
    features: { completionCriterion: 'EVIDENCE_JUDGMENT', hasAcceptanceCommand: false, verifiesTask: false, isForeman: false },
    baseline: { provider: 'claude', model: null, effort: null },
    history: [],
    environment: { runtime: 'claude', modelCatalog: CATALOG },
    pool: pool(providers, table, poolOver),
    draw: {
      taskId, exploration: true, exploreRuns: new Map(),
      trialRuns: new Map(counted ? [[rowOf(row).id, { day: 0, episode: 0, ...counted }]] : []),
    },
    ...over,
  });
}

const picked = (d: ReturnType<typeof routeTaskRun>) => [d.provider, d.model, d.effort, d.pickLevel];
const arm = (d: ReturnType<typeof routeTaskRun>) => d.tierTrial?.arm ?? null;
const trialLines = (d: ReturnType<typeof routeTaskRun>) => d.reasons.filter((r) => r.startsWith('[trial] '));
/** The normal pick of these fixtures: the Agent's own engine, Fable at L on Claude. */
const NORMAL = ['claude', FABLE, 'high', 'L'];
const OWN_ENGINE_LINE = "Engine claude: this agent's own engine, which can take the run at tier L";

// ── the draw, the trial run and its control (§6.2, §6.4, §6.6) ───────────────────────────────

test('a drawn eligible first run tries the row one tier below, ahead of the Agent\'s own engine, at the effort the promotion would write', () => {
  const d = run();
  // Fable at L on the Agent's own Claude would have kept it. The row's M effort is medium; the L tier it would gain asks high.
  assert.deepEqual([d.level, ...picked(d)], ['L', 'codex', TERRA, 'high', 'M']);
  assert.deepEqual(d.tierTrial, { rowId: rowOf('GPT-6.1 Terra').id, arm: 'trial', draw: tierDraw(TRIED) });
  assert.equal(d.explore, undefined);
  assert.deepEqual(trialLines(d), [
    '[trial] Tier trial: GPT-6.1 Terra, a tier M model, takes this tier L task (1 eligible task in 10; run 1 of at most 50). If it fails, the task runs again at tier L.',
  ]);
  assert.equal(d.reasons[0], '[coordinator] Tier L: suggested by the coordinator');
  assert.equal(d.reasons.at(-1), `Runs on ${TERRA} · high on codex, subscription with 80% quota left`);
  assert.equal(d.reasons.includes(OWN_ENGINE_LINE), false);
  assert.equal(d.reasons.some((r) => r.startsWith('Picked ')), false);
  assert.equal(d.policyVersion, 10);
});

test('an eligible run the draw leaves alone is the control: the normal pick, recorded with the row, with no line of its own', () => {
  const d = run({ taskId: CONTROL });
  assert.deepEqual([d.level, ...picked(d)], ['L', ...NORMAL]);
  assert.deepEqual(d.tierTrial, { rowId: rowOf('GPT-6.1 Terra').id, arm: 'control', draw: tierDraw(CONTROL) });
  assert.deepEqual(trialLines(d), []);
  // Nothing about it differs for its owner: the same words as with no trial open.
  assert.deepEqual(d.reasons, run({ taskId: CONTROL, table: STARTING_MODEL_TIERS }).reasons);
});

test('a run in exploration\'s band is in neither arm, whether or not a cell takes it', () => {
  const none = run({ taskId: EXPLORE_BAND });
  assert.deepEqual([...picked(none), arm(none), none.explore], [...NORMAL, null, undefined]);
  const table = tableWith({
    'GPT-6.1 Terra': trialAt('L'),
    'Claude Opus 5.5': { standing: { L: { state: 'below', since: '', queue: 1, part: 'below', passes: 1, samples: 1, effectivePasses: 1, effectiveSamples: 1, open: 0 } } },
  });
  const explored = run({ taskId: EXPLORE_BAND, table });
  assert.deepEqual([explored.model, arm(explored), explored.explore?.rowId], [OPUS, null, rowOf('Claude Opus 5.5').id]);
  // And a trial run is never also an exploration run.
  const tried = run({ table });
  assert.deepEqual([tried.model, arm(tried), tried.explore], [TERRA, 'trial', undefined]);
});

// ── who is in the population (§6.1) ──────────────────────────────────────────────────────────

test('only eligible first runs are in either arm', () => {
  const firstRun = (over: Partial<ModelRoutingRun>): ModelRoutingRun =>
    ({ ordinal: 1, status: 'FAILED', level: 'L', ranLevel: 'L', model: FABLE, runtime: 'claude', ...over });
  const features = (over: ModelRoutingInput['features']) => ({ features: { completionCriterion: 'EVIDENCE_JUDGMENT', ...over } });
  const cases: Array<[string, Omit<Run, 'taskId'>]> = [
    ['an OWNER_CONFIRMED task (deploy work is one)', { over: features({ completionCriterion: 'OWNER_CONFIRMED' }) }],
    ['a VERIFICATION criterion', { over: features({ completionCriterion: 'VERIFICATION' }) }],
    ['an EXECUTABLE task with no acceptance command', { over: features({ completionCriterion: 'EXECUTABLE', hasAcceptanceCommand: false }) }],
    ['a verification task', { over: { ...features({ verifiesTask: true }), engines: { verifiedRunEngine: 'codex' } } }],
    ['a foreman task', { over: features({ isForeman: true }) }],
    ['a task that names its model', { over: { task: { modelHint: 'L', model: OPUS } } }],
    ['a run after a counted run that passed', { over: { history: [firstRun({ status: 'FINISHED', outcome: 'OK' })] } }],
    ['an escalated run', { over: { history: [firstRun({ outcome: 'FAILED', level: 'M', ranLevel: 'M', model: SONNET })] } }],
    ['Tier trials switched off', { over: { draw: { taskId: '', exploration: true, exploreRuns: new Map() } } }],
    ['Adaptive tiers switched off', { over: { adaptive: false } }],
    ['a route nothing was drawn for (the Suggested picker)', { over: { draw: undefined } }],
    ['no row being tried', { table: STARTING_MODEL_TIERS }],
    ['a row being tried at another tier', { table: tableWith({ 'GPT-6.1 Terra': trialAt('XL') }) }],
    ['a locked row', { table: tableWith({ 'GPT-6.1 Terra': { ...trialAt('L'), autoLocked: true } }) }],
    ['a benched row', { table: tableWith({ 'GPT-6.1 Terra': { ...trialAt('L'), benchedAt: new Date() } }) }],
    ['a row whose top tier is no longer the one below', { table: tableWith({ 'GPT-6.1 Terra': { ...trialAt('L'), tiers: { S: 'low' } } }) }],
    ['a row with no candidate on this runner', { providers: [signIn('claude')] }],
    ['a row whose only account is suspect', { providers: [signIn('claude'), signIn('codex', 20, { health: [health('suspect')] })] }],
    ['a row whose only account is due its own trial', { providers: [signIn('claude'), signIn('codex', 20, { health: [health('trial-due')] })] }],
    ['a row whose only account is blocked', { providers: [signIn('claude'), signIn('codex', 20, { health: [health('blocked')] })] }],
    ['a row whose only account is at its limit', { providers: [signIn('claude'), signIn('codex', 95)] }],
    ['a provider pin that leaves the row out', { over: { task: { modelHint: 'L', provider: 'claude' } } }],
  ];
  for (const [name, value] of cases) {
    for (const taskId of [TRIED, CONTROL]) {
      const over = value.over?.draw ? { ...value.over, draw: { ...value.over.draw, taskId } } : value.over;
      const d = run({ ...value, over, taskId });
      assert.equal(d.tierTrial, undefined, `${name} (${taskId})`);
      assert.deepEqual(trialLines(d), [], name);
      assert.notEqual(d.model, TERRA, name);
    }
  }
  // The same fixtures with nothing ruling the run out are in an arm, so each case above is what kept it out.
  assert.deepEqual([arm(run()), arm(run({ taskId: CONTROL }))], ['trial', 'control']);
  assert.equal(arm(run({ over: { features: { completionCriterion: 'EXECUTABLE', hasAcceptanceCommand: true } } })), 'trial');
  // A pin that leaves the row in is respected.
  assert.equal(arm(run({ over: { task: { modelHint: 'L', provider: 'codex' } } })), null, 'pinned to Codex, nothing at L: no normal pick in the asked tier');
});

test('a trial never fills a gap, and never releases a task that waits for a tier', () => {
  // Nothing at L can run (Claude lists Sonnet alone): the normal pick is one tier below, so neither arm.
  const sonnetOnly: RunnerModelCatalog = { claude: [{ value: SONNET, label: 'Sonnet 5.5' }], codex: CATALOG.codex };
  const gap = { pool: { modelCatalog: sonnetOnly }, over: { environment: { runtime: 'claude', modelCatalog: sonnetOnly } } };
  for (const taskId of [TRIED, CONTROL]) {
    const d = run({ taskId, ...gap });
    assert.deepEqual([d.model, d.pickLevel, d.tierTrial], [SONNET, 'M', undefined]);
  }
  const waits = run({
    level: 'XL', table: tableWith({ 'Claude Sonnet 5.5': trialAt('XL') }), row: 'Claude Sonnet 5.5',
    providers: [signIn('claude')], ...gap,
  });
  assert.deepEqual([waits.hold?.kind, waits.level, waits.tierTrial], ['MODEL_TIER_UNAVAILABLE', null, undefined]);
});

test('a run whose normal pick is the row being tried is in neither arm: it would be compared with itself', () => {
  // A preset ships deepseek-flash at L, beside the table row that serves S and M.
  const table = tableWith({ 'DeepSeek V4.1 Flash': trialAt('L') });
  const both: SubagentProvider = {
    ...deepseekKey(), engines: [{ engine: 'opencode', models: [{ model: FLASH, effort: null, level: 'L' }, { model: 'deepseek-v41-flash-1017', effort: null, level: 'M' }] }],
  };
  for (const taskId of [TRIED, CONTROL]) {
    const d = run({ taskId, table, providers: [both] });
    assert.deepEqual([d.model, d.pickLevel, d.tierTrial], [FLASH, 'L', undefined]);
  }
});

test('a run repeated after a failure that was not counted stays in its arm', () => {
  const notCounted = (trialArm: 'trial' | 'control'): ModelRoutingRun => ({
    ordinal: 1, status: 'FAILED', outcome: 'FAILED', notCounted: 'usage-limit', level: 'L', ranLevel: 'M', model: TERRA,
    runtime: 'codex', trialArm, trialRowId: rowOf('GPT-6.1 Terra').id,
  });
  assert.equal(arm(run({ over: { history: [notCounted('trial')] } })), 'trial');
  assert.equal(arm(run({ taskId: CONTROL, over: { history: [notCounted('control')] } })), 'control');
});

// ── the candidate and its effort (§4.6, §6.3, §7.3) ──────────────────────────────────────────

test('the effort a promotion writes: what an owner\'s tier asks at that size, never lower than the row\'s effort at its top', () => {
  const row = (tiers: ModelTierRow['tiers']) => ({ ...rowOf('GPT-6.1 Terra'), tiers });
  assert.equal(promotionEffort(row({ S: 'low' }), 'M'), 'medium');
  assert.equal(promotionEffort(row({ S: 'low', M: 'medium' }), 'L'), 'high');
  assert.equal(promotionEffort(row({ L: 'high' }), 'XL'), 'max');
  assert.equal(promotionEffort(row({ S: 'low', M: 'xhigh' }), 'L'), 'xhigh');
  assert.equal(promotionEffort(row({ S: 'high' }), 'M'), 'high');
});

test('on a catalogue the trial runs at the promotion\'s effort, clamped to the model\'s levels', () => {
  const effortWith = (levels: string[] | undefined, tiers?: ModelTierRow['tiers']) => {
    const modelCatalog: RunnerModelCatalog = { ...CATALOG, codex: [{ value: TERRA, label: 'Terra', ...(levels ? { reasoningLevels: levels } : {}) }] };
    const table = tableWith({ 'GPT-6.1 Terra': { ...trialAt('L'), ...(tiers ? { tiers } : {}) } });
    const d = run({ table, pool: { modelCatalog }, over: { environment: { runtime: 'claude', modelCatalog } } });
    assert.deepEqual([d.model, d.pickLevel], [TERRA, 'M']);
    return d.effort;
  };
  assert.equal(effortWith(['low', 'medium']), 'medium');
  assert.equal(effortWith(['low', 'medium', 'high', 'xhigh'], { M: 'xhigh' }), 'xhigh');
  // A catalogue that lists no levels gives none, as at routing; Claude Code's takes the effort as written.
  assert.equal(effortWith(undefined), null);
  const sonnet = run({ table: tableWith({ 'Claude Sonnet 5.5': trialAt('L') }), row: 'Claude Sonnet 5.5' });
  // On a Claude Agent the trial of Sonnet stays on the Agent's own account: only the model and the effort differ.
  assert.deepEqual(picked(sonnet), ['claude', SONNET, 'high', 'M']);
});

test('on a key\'s own list the trial runs at the list\'s configuration, on the metered key, and says why', () => {
  const table = tableWith({ 'DeepSeek V4.1 Flash': trialAt('L') });
  const d = run({ table, providers: [signIn('claude'), deepseekKey()] });
  assert.deepEqual(picked(d), ['deepseek', FLASH, null, 'M']);
  assert.deepEqual(trialLines(d), [
    '[trial] Tier trial: DeepSeek V4.1 Flash, a tier M model, takes this tier L task (1 eligible task in 10; run 1 of at most 50). If it fails, the task runs again at tier L.',
  ]);
  assert.equal(d.reasons.at(-1), 'Runs on deepseek-flash on deepseek, a metered key: no subscription on this runner offers it');
});

test('a trial at XL is of a row whose top is L, at max', () => {
  const table = tableWith({ 'GPT-6.1 Terra': { ...trialAt('XL'), tiers: { L: 'high' } } });
  const d = run({ level: 'XL', table });
  assert.deepEqual([d.level, ...picked(d)], ['XL', 'codex', TERRA, 'max', 'L']);
  assert.match(trialLines(d)[0], /GPT-6\.1 Terra, a tier L model, takes this tier XL task .* If it fails, the task runs again at tier XL\.$/);
});

test('the account: the Agent\'s own when it offers the row, else a subscription before any key, near its limit or not', () => {
  const flashSub: SubagentProvider = {
    slug: 'flashsub', billing: 'subscription', inScope: true, credential: { kind: 'key', presetSlug: 'flashsub' },
    engines: [{ engine: 'claude', models: [{ model: FLASH, effort: null, level: 'M' }] }], account: { quota: { utilization: 10, window: 'weekly' } },
  };
  const table = tableWith({ 'DeepSeek V4.1 Flash': trialAt('L') });
  for (const optimizeFor of ['cost', 'balance', 'intelligence'] as const) {
    const d = run({ table, providers: [deepseekKey(), signIn('claude'), flashSub], over: { optimizeFor }, pool: { optimizeFor } });
    assert.deepEqual([d.provider, d.model, arm(d)], ['flashsub', FLASH, 'trial'], optimizeFor);
  }
  // The Agent's own sign-in offers Sonnet: it takes the trial, though another subscription that offers it stands first.
  const other: SubagentProvider = { ...flashSub, slug: 'other', engines: [{ engine: 'claude', models: [{ model: SONNET, effort: null, level: 'M' }] }] };
  const own = run({ table: tableWith({ 'Claude Sonnet 5.5': trialAt('L') }), row: 'Claude Sonnet 5.5', providers: [other, signIn('claude')] });
  assert.deepEqual([own.provider, own.model, arm(own)], ['claude', SONNET, 'trial']);
  // A subscription near its limit still takes a trial; only exploration passes it over.
  assert.equal(run({ providers: [signIn('claude'), signIn('codex', 20, { nearLimit: true })] }).model, TERRA);
  // A subscription that offers the row and cannot run it does not send the trial to the key.
  const blocked = { ...flashSub, account: { health: [health('suspect')] } };
  const none = run({ table, providers: [deepseekKey(), signIn('claude'), blocked] });
  assert.deepEqual([none.model, none.tierTrial], [FABLE, undefined]);
});

// ── the caps (§6.5) ──────────────────────────────────────────────────────────────────────────

test('a row takes at most 3 trial runs in 24 hours: a drawn run the cap turns away is in neither arm', () => {
  assert.equal(TRIAL_RUNS_PER_ROW_PER_DAY, 3);
  assert.equal(arm(run({ counted: { day: 2, episode: 2 } })), 'trial');
  const turned = run({ counted: { day: 3, episode: 3 } });
  assert.deepEqual([...picked(turned), turned.tierTrial, turned.explore, trialLines(turned).length], [...NORMAL, undefined, undefined, 0]);
  assert.ok(turned.reasons.includes(OWN_ENGINE_LINE));
  // The cap bounds the trial runs; the control arm is exactly the runs no draw can take, and goes on.
  assert.equal(arm(run({ taskId: CONTROL, counted: { day: 3, episode: 3 } })), 'control');
});

test('an episode takes at most 50 trial runs: each says which it is, and past the last the row is no longer tried', () => {
  assert.equal(TRIAL_MAX_SAMPLES, 50);
  assert.match(trialLines(run({ counted: { episode: 11 } }))[0], /run 12 of at most 50/);
  assert.match(trialLines(run({ counted: { episode: 49 } }))[0], /run 50 of at most 50/);
  for (const taskId of [TRIED, CONTROL]) {
    const d = run({ taskId, counted: { episode: 50 } });
    assert.deepEqual([...picked(d), d.tierTrial], [...NORMAL, undefined]);
  }
});

// ── a failed trial (§6.4, §6.6) ──────────────────────────────────────────────────────────────

test('a failed trial is re-run at the asked tier by the normal rule, named as one, on another row', () => {
  const failed: ModelRoutingRun = {
    ordinal: 1, status: 'FAILED', outcome: 'FAILED', level: 'L', ranLevel: 'M', model: TERRA, runtime: 'codex',
    trialArm: 'trial', trialRowId: rowOf('GPT-6.1 Terra').id,
  };
  // The Agent is on Codex, where Terra would otherwise be nearest to hand.
  const d = run({ providers: [signIn('codex'), signIn('claude')], over: { history: [failed], baseline: { provider: 'codex', model: null, effort: null }, environment: { runtime: 'codex', modelCatalog: CATALOG } } });
  assert.deepEqual([d.level, d.model, d.pickLevel, d.tierTrial], ['L', FABLE, 'L', undefined]);
  assert.deepEqual(d.reasons.slice(0, 2), [
    '[escalate] Tier L — raised after run 1 (a tier trial of GPT-6.1 Terra at L, which ran at M) failed',
    'Not GPT-6.1 Terra again: run 1 failed on it',
  ]);
});

test('every line a trial run adds is English', () => {
  const lines = [
    ...run().reasons,
    ...run({ table: tableWith({ 'DeepSeek V4.1 Flash': trialAt('L') }), providers: [signIn('claude'), deepseekKey()] }).reasons,
  ];
  assert.ok(lines.some((line) => line.startsWith('[trial] ')));
  for (const line of lines) assert.match(line, /^[\x20-\x7E·—%]+$/u, line);
});
