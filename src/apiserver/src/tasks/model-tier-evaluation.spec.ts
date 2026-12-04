import assert from 'node:assert/strict';
import test from 'node:test';

import { STARTING_MODEL_TIERS } from '../test-support/starting-model-tiers';
import { evaluateTiers, type StoredStanding, type TierHistoryEntry } from './model-tier-evaluation';
import type { FirstRunGroup, RatingFact } from './model-tier-evidence';
import type { ModelTierMap, ModelTierRow, ModelTierSize } from './model-tier-table';

/**
 * One evaluation of the adaptive tiers as a function of the table, the stored standings and the evidence
 * (docs/model-tier-adaptive-design.md §6.7, §6.8, §7.1): the cases a seeded database makes long to set up. The job
 * over real histories is providers/model-tier-job.pg.spec.ts.
 */

const NOW = new Date('2026-12-01T12:00:00Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

const row = (name: string): ModelTierRow => STARTING_MODEL_TIERS.find((entry) => entry.name === name)!;
const SONNET = row('Claude Sonnet 5.5');
const FABLE = row('Claude Fable 5.2');
const HAIKU = row('Claude Haiku 5.5');
const KIMI = row('Kimi K3');
const DEEPSEEK = row('DeepSeek V4.1 Flash');
const HYDROGEN = row('Gemini 4 Hydrogen');

const MODELS = new Map<string, { provider: string; engine: string; model: string }>([
  [SONNET.id, { provider: 'claude', engine: 'claude', model: 'claude-sonnet-5-5' }],
  [FABLE.id, { provider: 'claude', engine: 'claude', model: 'claude-fable-5-2' }],
  [HAIKU.id, { provider: 'claude', engine: 'claude', model: 'claude-haiku-5-5' }],
  [KIMI.id, { provider: 'kimi', engine: 'kimi', model: 'kimi-k3' }],
  [DEEPSEEK.id, { provider: 'deepseek', engine: 'opencode', model: 'deepseek-flash' }],
  [HYDROGEN.id, { provider: 'antigravity', engine: 'antigravity', model: 'gemini-4-hydrogen-low' }],
  [row('Gemini 3.8 Flash').id, { provider: 'gemini', engine: 'opencode', model: 'gemini-3.8-flash' }],
  [row('Claude Opus 5.5').id, { provider: 'claude', engine: 'claude', model: 'claude-opus-5-5' }],
]);

/** `passes` first passes and `fails` failures of a row at a tier, as the query groups them; a day old unless said. */
function runs(of: ModelTierRow, tier: ModelTierSize, passes: number, fails: number, facts: Partial<FirstRunGroup> = {}): FirstRunGroup[] {
  const group = (failed: boolean, count: number): FirstRunGroup => ({
    applied: true, level: tier, pickLevel: tier, trialArm: null, trialRowId: null, ...MODELS.get(of.id)!,
    completionCriterion: 'EVIDENCE_JUDGMENT', hasAcceptanceCommand: false, tierSource: 'hint',
    failed, followed: false, task: failed ? 'open' : 'done', startedDaysAgo: 1, endedDaysAgo: 1, runs: count, ownerIds: ['owner'],
    ...facts,
  });
  return [group(false, passes), group(true, fails)].filter((entry) => entry.runs > 0);
}

/** Tier M's traffic that makes it an explored tier with a bar: 60 first runs of Sonnet in the last 30 days. */
const SONNET_AT_M = runs(SONNET, 'M', 52, 8);

interface Beside {
  history?: TierHistoryEntry[];
  ratings?: RatingFact[];
  trialRuns?: Map<string, number>;
  tierTrials?: boolean;
}

function evaluate(
  groups: FirstRunGroup[], table: readonly ModelTierRow[] = STARTING_MODEL_TIERS, stored: Record<string, unknown> = {}, beside: Beside = {},
) {
  return evaluateTiers({ rows: table, stored: new Map(Object.entries(stored)), evidence: { groups, evidenceDays: 30 }, now: NOW, ...beside });
}
const withRow = (changed: ModelTierRow) => STARTING_MODEL_TIERS.map((entry) => (entry.id === changed.id ? changed : entry));

test('only first runs from after a person\'s change count for the row, and all of them for the other rows\' bars', () => {
  const groups = [...SONNET_AT_M, ...runs(DEEPSEEK, 'M', 20, 4), ...runs(KIMI, 'M', 5, 11, { startedDaysAgo: 5, endedDaysAgo: 5 })];
  // Kimi K3's 16 runs started five days ago. A change three days ago leaves none of them; one a week ago, all.
  const recent = evaluate(groups, withRow({ ...KIMI, evidenceSince: new Date(ago(3)) }));
  const kimi = recent.standings.get(KIMI.id)!.M!;
  assert.deepEqual([kimi.state, kimi.passes, kimi.samples, kimi.bar], ['below', 0, 0, undefined]);
  assert.deepEqual(recent.shownWorse, []);
  assert.deepEqual(recent.standings.get(SONNET.id)!.M!.bar, { passes: 25, samples: 40 }, 'they are still what the others are compared with');

  const earlier = evaluate(groups, withRow({ ...KIMI, evidenceSince: new Date(ago(7)) }));
  assert.equal(earlier.standings.get(KIMI.id)!.M!.state, 'worse');
  assert.deepEqual(earlier.shownWorse.map((decision) => [decision.rowName, decision.tier]), [['Kimi K3', 'M']]);
  // A run that may have started before the change is left out: started five whole days ago, changed 5.5 days ago.
  assert.equal(evaluate(groups, withRow({ ...KIMI, evidenceSince: new Date(ago(5.5)) })).standings.get(KIMI.id)!.M!.samples, 0);
});

test('the trial samples that earned a row its tier are compared with its own-tier samples there', () => {
  // DeepSeek was promoted to L on a trial; since then two own-tier runs.
  const promoted = { ...DEEPSEEK, tiers: { ...DEEPSEEK.tiers, L: 'high' } };
  const trial = { level: 'L', pickLevel: 'M', trialArm: 'trial', trialRowId: DEEPSEEK.id };
  const groups = [...runs(FABLE, 'L', 40, 4), ...runs(promoted, 'L', 5, 11, trial), ...runs(promoted, 'L', 2, 0)];
  // The promotion was 20 days ago: with two own-tier runs since, the row cannot lose the tier yet (§4.5).
  const history = [{ rowId: DEEPSEEK.id, kind: 'PROMOTE', tier: 'L' as const, at: new Date(ago(20)) }];
  const cell = evaluate(groups, withRow(promoted), {}, { history }).standings.get(DEEPSEEK.id)!.L!;
  assert.deepEqual([cell.state, cell.passes, cell.samples, cell.bar], ['worse', 7, 18, { passes: 40, samples: 44 }]);
  assert.equal(cell.effectiveSamples.toFixed(2), '2.00', 'the minimum reads its own-tier samples alone');
  // A row that does not hold the tier it is tried at has no cell there, and its trial runs are no peer's bar.
  const tried = evaluate(groups);
  assert.equal(tried.standings.get(DEEPSEEK.id)!.L, undefined);
  assert.equal(tried.standings.get(FABLE.id)!.L!.bar, undefined);
});

test('shown worse is announced below the top tier only, and again only once the state has ended and begun again', () => {
  // Kimi K3 (S to XL) and Hydrogen (S, M) both pass 5 of 16 at M.
  const groups = [...SONNET_AT_M, ...runs(KIMI, 'M', 5, 11), ...runs(HYDROGEN, 'M', 5, 11, { trialArm: 'explore', trialRowId: HYDROGEN.id })];
  const first = evaluate(groups);
  assert.equal(first.standings.get(KIMI.id)!.M!.state, 'worse');
  assert.deepEqual(first.shownWorse.map((d) => [d.rowName, d.tier, d.evidence.presumedTiers]), [['Kimi K3', 'M', ['L']]],
    'XL is no longer held: with too few runs at XL, Kimi is read at M and loses XL (§12)');
  assert.deepEqual(first.decisions.filter((d) => d.rowId === KIMI.id).map((d) => [d.kind, d.tier, d.evidence.readTier]), [['DEMOTE', 'XL', 'M']]);
  // M is Hydrogen's top tier: the Demote rule acts there, and the row has no cell at M any more.
  assert.deepEqual(first.decisions.filter((d) => d.rowId === HYDROGEN.id).map((d) => [d.kind, d.tier]), [['DEMOTE', 'M']]);
  assert.equal(first.standings.get(HYDROGEN.id)!.M, undefined);

  const stored = Object.fromEntries(first.standings);
  assert.deepEqual(evaluate(groups, STARTING_MODEL_TIERS, stored).shownWorse, [], 'the state goes on');
  // Its runs leave the window, the cell is below the minimum again, and later it is shown worse again.
  const forgotten = evaluate(SONNET_AT_M, STARTING_MODEL_TIERS, stored);
  assert.equal(forgotten.standings.get(KIMI.id)!.M!.state, 'below');
  assert.equal(evaluate(groups, STARTING_MODEL_TIERS, Object.fromEntries(forgotten.standings)).shownWorse.length, 1);

  // With 15 first runs of its own at L the presumption ends there; shown worse at XL itself, it is no presumption.
  const atL = evaluate([...groups, ...runs(KIMI, 'L', 15, 0), ...runs(FABLE, 'XL', 40, 4), ...runs(KIMI, 'XL', 5, 11)]);
  assert.deepEqual(atL.shownWorse.map((d) => [d.tier, d.evidence.presumedTiers]), [['M', []]]);
});

test('a row whose only tier is S is shown worse by the bench test, from 20 first runs', () => {
  const sonnet = runs(SONNET, 'S', 56, 4);
  const at = (fails: number) => evaluate([...sonnet, ...runs(HAIKU, 'S', 4, fails)]).standings.get(HAIKU.id)!.S!.state;
  assert.deepEqual([at(15), at(16)], ['below', 'worse']);
  // Without a bar of 30 no cell is shown worse.
  assert.equal(evaluate([...runs(SONNET, 'S', 20, 0), ...runs(HAIKU, 'S', 0, 25)]).standings.get(HAIKU.id)!.S!.state, 'share');
});

test('a cell that heads its queue for 14 days with no run, while others behind it got some, is one no task reaches', () => {
  const explored = (of: ModelTierRow, daysAgo: number) =>
    runs(of, 'M', 1, 0, { trialArm: 'explore', trialRowId: of.id, startedDaysAgo: daysAgo, endedDaysAgo: daysAgo });
  const flash = row('Gemini 3.8 Flash');
  const head = (standing: StoredStanding | undefined) => [standing?.M?.queue, standing?.M?.headSince, standing?.M?.unreached];

  // The first evaluation: Gemini 3.8 Flash is the first row of the table below the minimum at M.
  const first = evaluate(SONNET_AT_M);
  assert.deepEqual(head(first.standings.get(flash.id)), [1, NOW.toISOString(), undefined]);
  const since = (days: number) => ({ [flash.id]: { M: { ...first.standings.get(flash.id)!.M!, since: ago(days), headSince: ago(days) } } });

  const others = [...SONNET_AT_M, ...explored(DEEPSEEK, 3)];
  assert.deepEqual(head(evaluate(others, STARTING_MODEL_TIERS, since(14)).standings.get(flash.id)), [1, ago(14), true]);
  assert.deepEqual(head(evaluate(others, STARTING_MODEL_TIERS, since(13)).standings.get(flash.id)), [1, ago(13), undefined], 'not yet 14 days');
  assert.deepEqual(head(evaluate(SONNET_AT_M, STARTING_MODEL_TIERS, since(14)).standings.get(flash.id)), [1, ago(14), undefined],
    'nobody got a run: the tier had none to give');
  assert.deepEqual(head(evaluate([...others, ...explored(flash, 13)], STARTING_MODEL_TIERS, since(14)).standings.get(flash.id)),
    [1, ago(14), undefined], 'it got one');
  assert.deepEqual(head(evaluate([...SONNET_AT_M, ...explored(DEEPSEEK, 14)], STARTING_MODEL_TIERS, since(14)).standings.get(flash.id)),
    [1, ago(14), undefined], 'the others\' runs are older than the 14 days');
  // A cell that is not the head holds no date, and the head's date starts when it becomes the head.
  assert.deepEqual(head(first.standings.get(KIMI.id)), [2, undefined, undefined]);
  const second = { [KIMI.id]: { M: { ...first.standings.get(KIMI.id)!.M!, headSince: ago(20) } } };
  const flashLocked = withRow({ ...flash, autoLocked: true });
  assert.deepEqual(head(evaluate(others, flashLocked, second).standings.get(KIMI.id)), [1, NOW.toISOString(), undefined]);
});

test('a tier with fewer than 2 eligible first runs a day has no queue', () => {
  const quiet = evaluate(runs(SONNET, 'M', 59, 0));
  assert.equal(quiet.eligibleFirstRuns.M.toFixed(3), (59 / 30).toFixed(3));
  assert.ok([...quiet.standings.values()].every((standing) => Object.values(standing).every((cell) => cell.queue === null)));
  const busy = evaluate(runs(SONNET, 'M', 60, 0));
  assert.equal(busy.standings.get(SONNET.id)!.M!.queue, 9, 'the eight cells below the minimum, then the one in the share');
  assert.equal(busy.standings.get(SONNET.id)!.S!.queue, null);
  // A place has the part of the queue it is in beside it, and a cell with no place has none.
  assert.equal(busy.standings.get(SONNET.id)!.M!.part, 'share');
  assert.equal(busy.standings.get(KIMI.id)!.M!.part, 'below');
  assert.equal('part' in busy.standings.get(SONNET.id)!.S!, false);
});

test('a cell stands in the part of the queue its open runs put it in, whatever its state', () => {
  const open = (count: number) => runs(KIMI, 'M', count, 0, { task: 'open', endedDaysAgo: null });
  const cell = (groups: FirstRunGroup[]) => {
    const today = runs(KIMI, 'M', 10, 0, { startedDaysAgo: 0, endedDaysAgo: 0 });
    const kimi = evaluate([...SONNET_AT_M, ...today, ...groups]).standings.get(KIMI.id)!.M!;
    return [kimi.state, kimi.samples, kimi.open, kimi.part];
  };
  // Ten first runs settled today are below the minimum of 20. Nine more still open leave it owed runs; ten cover it,
  // and it waits with the share, as dispatch reads for whose key may pay (§6.8).
  assert.deepEqual(cell(open(9)), ['below', 10, 9, 'below']);
  assert.deepEqual(cell(open(10)), ['below', 10, 10, 'share']);
});

test('a locked or benched row is not judged: its cells keep their counts and leave the queues', () => {
  const groups = [...SONNET_AT_M, ...runs(KIMI, 'M', 5, 11), ...runs(DEEPSEEK, 'M', 20, 4)];
  const first = evaluate(groups);
  const stored = Object.fromEntries(first.standings);
  assert.equal(first.standings.get(DEEPSEEK.id)!.M!.queue, 7, 'in the share, with fewer first runs than Sonnet');

  const table = STARTING_MODEL_TIERS.map((entry) =>
    (entry.id === DEEPSEEK.id ? { ...entry, autoLocked: true } : entry.id === HAIKU.id ? { ...entry, benchedAt: NOW } : entry));
  const next = evaluate(groups, table, stored);
  const locked = next.standings.get(DEEPSEEK.id)!;
  const { part, ...counts } = first.standings.get(DEEPSEEK.id)!.M!;
  assert.equal(part, 'share');
  assert.deepEqual(locked.M, { ...counts, queue: null });
  assert.deepEqual([locked.S!.queue, locked.S!.part, locked.S!.headSince], [null, undefined, undefined]);
  assert.equal(next.standings.get(SONNET.id)!.M!.queue, 7, 'the queue closes up behind it');
  assert.deepEqual(next.standings.get(SONNET.id)!.M!.bar, { passes: 25, samples: 40 }, 'a locked row\'s runs still count in the others\' bars');
  // Haiku was not in a queue (tier S is not explored here), so nothing of it is written.
  assert.equal(next.standings.has(HAIKU.id), false);
  // And a locked row that never had a standing gets none.
  assert.equal(evaluate(groups, table).standings.has(DEEPSEEK.id), false);
  // Shown worse while locked, Kimi K3 is not announced; unlocked, it is.
  const kimiLocked = evaluate(groups, withRow({ ...KIMI, autoLocked: true }));
  assert.deepEqual(kimiLocked.shownWorse, []);
  assert.equal(evaluate(groups, STARTING_MODEL_TIERS, Object.fromEntries(kimiLocked.standings)).shownWorse.length, 1);
});

// ───────────────────────── the deciding half (§4.3 to §4.6, §7.1 steps 2 and 3) ─────────────────────────

const FLASH = row('Gemini 3.8 Flash');
const kinds = (found: ReturnType<typeof evaluate>, of?: ModelTierRow) =>
  found.decisions.filter((decision) => !of || decision.rowId === of.id).map((decision) => [decision.rowName, decision.kind, decision.tier]);
const decided = (rowId: string, kind: string, tier: ModelTierSize, daysAgo: number): TierHistoryEntry =>
  ({ rowId, kind, tier, at: new Date(ago(daysAgo)) });
/** Tier trial runs of a row at `tier`, and the runs no draw could take while it was tried: its control arm. */
const trialRuns = (of: ModelTierRow, tier: ModelTierSize, passes: number, fails: number, facts: Partial<FirstRunGroup> = {}) =>
  runs(of, tier, passes, fails, { pickLevel: sizeBelow(tier), trialArm: 'trial', trialRowId: of.id, ...facts });
const controlRuns = (of: ModelTierRow, tier: ModelTierSize, passes: number, fails: number) =>
  runs(FABLE, tier, passes, fails, { trialArm: 'control', trialRowId: of.id });
const sizeBelow = (tier: ModelTierSize) => (['S', 'M', 'L', 'XL'] as const)[(['S', 'M', 'L', 'XL'] as const).indexOf(tier) - 1];
const onTrial = (of: ModelTierRow, tier: ModelTierSize, daysAgo: number): ModelTierRow =>
  ({ ...of, trial: { tier, startedAt: new Date(ago(daysAgo)) } });
/** Tier M with two rows that give every other row a bar: Sonnet, and Kimi K3, which serves XL and is never tried. */
const TIER_M = [...SONNET_AT_M, ...runs(KIMI, 'M', 17, 7)];

test('Demote removes a row\'s top tier, one tier per change, and records the tiers a person last set', () => {
  // Hydrogen (S, M) passes 5 of 16 at M, its top tier.
  const groups = [...SONNET_AT_M, ...runs(HYDROGEN, 'M', 5, 11)];
  const [demote] = evaluate(groups).decisions.filter((decision) => decision.rowId === HYDROGEN.id);
  assert.deepEqual([demote.kind, demote.tier, demote.tiersBefore, demote.tiersAfter], ['DEMOTE', 'M', { S: 'low', M: 'medium' }, { S: 'low' }]);
  assert.deepEqual(demote.applied, { tiers: { S: 'low' }, baseTiers: { S: 'low', M: 'medium' }, benched: false });
  assert.equal(demote.trial, null);
  const numbers = demote.evidence;
  assert.deepEqual([numbers.rowPasses, numbers.rowRuns, numbers.barPasses, numbers.barRuns, numbers.level], [5, 16, 52, 60, 0.95]);
  assert.ok(numbers.upper! < -0.10);

  // 14 samples are one too few, and so is a difference that is not shown.
  assert.deepEqual(kinds(evaluate([...SONNET_AT_M, ...runs(HYDROGEN, 'M', 3, 11)]), HYDROGEN), []);
  assert.deepEqual(kinds(evaluate([...SONNET_AT_M, ...runs(HYDROGEN, 'M', 11, 5)]), HYDROGEN), []);

  // A second demotion puts the tiers a person set back as the base it was; a tier demoted back to them clears it.
  const promoted = { ...HYDROGEN, tiers: { S: 'low', M: 'medium', L: 'high' }, baseTiers: { S: 'low', M: 'medium' } };
  const back = evaluate([...runs(FABLE, 'L', 40, 4), ...runs(promoted, 'L', 5, 11)], withRow(promoted)).decisions[0];
  assert.deepEqual([back.kind, back.applied], ['DEMOTE', { tiers: { S: 'low', M: 'medium' }, baseTiers: null, benched: false }]);
  const twice = { ...HYDROGEN, tiers: { S: 'low' }, baseTiers: { S: 'low', M: 'medium' } };
  assert.deepEqual(evaluate(groups, withRow(twice)).decisions.filter((d) => d.rowId === HYDROGEN.id), [], 'S is not M: its runs at M are no cell of it now');
});

test('a row that serves one tier moves down to the tier below at that tier\'s effort; at S alone it is benched', () => {
  const onlyL = { ...FABLE, tiers: { L: 'xhigh' } };
  const opus = row('Claude Opus 5.5');
  const moved = evaluate([...runs(opus, 'L', 52, 8), ...runs(onlyL, 'L', 5, 11)], withRow(onlyL)).decisions.find((d) => d.rowId === FABLE.id)!;
  assert.deepEqual([moved.kind, moved.tier, moved.tiersAfter, moved.applied?.baseTiers], ['DEMOTE', 'L', { M: 'medium' }, { L: 'xhigh' }]);

  // Haiku's only tier is S: the same bound from 20 samples benches it. Its tiers stay, and so does its standing.
  const sonnet = runs(SONNET, 'S', 56, 4);
  assert.deepEqual(kinds(evaluate([...sonnet, ...runs(HAIKU, 'S', 4, 15)]), HAIKU), []);
  const found = evaluate([...sonnet, ...runs(HAIKU, 'S', 4, 16)]);
  const bench = found.decisions.find((d) => d.rowId === HAIKU.id)!;
  assert.deepEqual([bench.kind, bench.tier, bench.tiersAfter, bench.applied], ['BENCH', 'S', { S: 'low' }, { tiers: { S: 'low' }, baseTiers: null, benched: true }]);
  const cell = found.standings.get(HAIKU.id)!.S!;
  assert.deepEqual([cell.state, cell.passes, cell.samples, cell.queue, cell.part], ['worse', 4, 20, null, undefined]);
});

test('the waits: 3 days between demotions, 7 days and 15 own-tier samples after a promotion, 30 days after a person', () => {
  const groups = [...SONNET_AT_M, ...runs(HYDROGEN, 'M', 5, 11)];
  const after = (history: TierHistoryEntry[], table: readonly ModelTierRow[] = STARTING_MODEL_TIERS) =>
    kinds(evaluate(groups, table, {}, { history }), HYDROGEN).map(([, kind]) => kind);
  // Demoted from L 2.9 days ago: not again yet. At 3 days, again.
  assert.deepEqual(after([decided(HYDROGEN.id, 'DEMOTE', 'L', 2.9)]), []);
  assert.deepEqual(after([decided(HYDROGEN.id, 'DEMOTE', 'L', 3)]), ['DEMOTE']);
  // Another row's demotion is no wait of this one.
  assert.deepEqual(after([decided(KIMI.id, 'DEMOTE', 'XL', 1)]), ['DEMOTE']);

  // Promoted to M 6.9 days ago: the tier it gained is not taken yet. From 7 days it is, with 15 own-tier samples
  // gathered there since: these 16 started a day ago.
  assert.deepEqual(after([decided(HYDROGEN.id, 'PROMOTE', 'M', 6.9)]), []);
  assert.deepEqual(after([decided(HYDROGEN.id, 'PROMOTE', 'M', 7)]), ['DEMOTE']);
  const early = [...SONNET_AT_M, ...runs(HYDROGEN, 'M', 1, 1), ...runs(HYDROGEN, 'M', 4, 10, { startedDaysAgo: 12, endedDaysAgo: 12 })];
  assert.deepEqual(kinds(evaluate(early, STARTING_MODEL_TIERS, {}, { history: [decided(HYDROGEN.id, 'PROMOTE', 'M', 10)] }), HYDROGEN), [],
    'two samples since the promotion; the other 14 are from before it');
  assert.deepEqual(kinds(evaluate(early), HYDROGEN).map(([, kind]) => kind), ['DEMOTE'], 'the same 16 with no promotion behind them');

  // A person changed the row 29 days ago: it is theirs for 30, whatever the runs since say.
  const theirs = (days: number) => withRow({ ...HYDROGEN, evidenceSince: new Date(ago(days)) });
  assert.deepEqual(after([], theirs(29)), []);
  assert.deepEqual(after([], theirs(30)), ['DEMOTE']);
});

test('a row with too few top-tier samples but shown worse at a lower tier loses one tier per change, with cooldowns (§12)', () => {
  // Carbon (L, XL) passes 7 of 16 at L, against 52 of 60 for Opus; XL has no samples of its own.
  const carbon = { ...FABLE, tiers: { L: 'high', XL: 'max' } as ModelTierMap };
  const opus = row('Claude Opus 5.5');
  const groups = [...runs(opus, 'L', 52, 8), ...runs(carbon, 'L', 7, 9)];
  const table = withRow(carbon);
  const at = (history: TierHistoryEntry[] = [], rows: readonly ModelTierRow[] = table, from: FirstRunGroup[] = groups) =>
    evaluate(from, rows, {}, { history }).decisions.filter((d) => d.rowId === carbon.id);

  // The top tier XL goes, on the evidence at L, and the notice's numbers say which tier was read.
  const [first] = at();
  assert.deepEqual([first.kind, first.tier, first.tiersAfter], ['DEMOTE', 'XL', { L: 'high' }]);
  assert.equal(first.evidence.readTier, 'L');
  assert.deepEqual([first.evidence.rowPasses, first.evidence.rowRuns], [7, 16]);

  // 3 days later the same L samples show it worse again, and now L is its top tier: it goes too, one tier per change.
  const once = { ...carbon, tiers: { L: 'high' } as ModelTierMap, baseTiers: carbon.tiers };
  assert.deepEqual(at([decided(carbon.id, 'DEMOTE', 'XL', 2.9)], withRow(once)), [], 'the 3 days between demotions');
  const [second] = at([decided(carbon.id, 'DEMOTE', 'XL', 3)], withRow(once));
  assert.deepEqual([second.kind, second.tier, second.tiersAfter], ['DEMOTE', 'L', { M: 'medium' }]);
  assert.equal(second.evidence.readTier, undefined, 'read at its own top tier');

  // Cooldowns still hold: a person's change within 30 days, and a promotion to XL within 7 days.
  assert.deepEqual(at([], withRow({ ...carbon, evidenceSince: new Date(ago(29)) })), []);
  assert.deepEqual(at([decided(carbon.id, 'PROMOTE', 'XL', 6.9)]), []);
  assert.deepEqual(at([decided(carbon.id, 'PROMOTE', 'XL', 7)]).map((d) => d.kind), ['DEMOTE'], 'XL has no own samples to wait for');

  // 14 samples at L are one too few to read, and a difference that is not shown loses nothing.
  assert.deepEqual(at([], table, [...runs(opus, 'L', 52, 8), ...runs(carbon, 'L', 7, 7)]), []);
  assert.deepEqual(at([], table, [...runs(opus, 'L', 52, 8), ...runs(carbon, 'L', 14, 2)]), []);
  // With 15 samples at XL the top tier is read as before.
  const atXl = at([], table, [...groups, ...runs(carbon, 'XL', 15, 1), ...runs(opus, 'XL', 40, 4)]);
  assert.deepEqual(atXl, [], 'XL itself is not worse');
});

test('the gate opens one episode a tier: the row furthest past it, by the table\'s order on a tie', () => {
  // At M: Sonnet 52 of 60, DeepSeek 22 of 24, Gemini 3.8 Flash 22 of 24. All three are past the gate.
  const groups = [...TIER_M, ...runs(DEEPSEEK, 'M', 22, 2), ...runs(FLASH, 'M', 22, 2)];
  const found = evaluate(groups);
  assert.deepEqual(kinds(found), [['Gemini 3.8 Flash', 'TRIAL_OPENED', 'L']], 'Flash and DeepSeek are level; Flash stands higher in the table');
  const [opened] = found.decisions;
  assert.deepEqual([opened.tiersBefore, opened.tiersAfter, opened.trial, opened.applied], [FLASH.tiers, FLASH.tiers, { tier: 'L' }, undefined]);
  // Its numbers are the gate's: its own-tier samples at M against the other tier M models.
  assert.deepEqual([opened.evidence.rowPasses, opened.evidence.rowRuns, opened.evidence.barPasses, opened.evidence.barRuns, opened.evidence.level],
    [22, 24, 91, 108, 0.90]);
  assert.ok(opened.evidence.lower! >= -0.10);
  // The row has an entry at the tier tried: no runs yet.
  const entry = found.standings.get(FLASH.id)!.L!;
  assert.deepEqual([entry.samples, entry.passes, entry.open, entry.queue, entry.since], [0, 0, 0, null, NOW.toISOString()]);

  // While that episode is open no other row is tried at L, and the row on trial is not tried again.
  const open = withRow(onTrial(FLASH, 'L', 3));
  assert.deepEqual(kinds(evaluate(groups, open)), []);
  // Locked, its episode is over (the lock ended it), and the next row past the gate takes the tier.
  assert.deepEqual(kinds(evaluate(groups, withRow({ ...FLASH, autoLocked: true }))), [['DeepSeek V4.1 Flash', 'TRIAL_OPENED', 'L']]);

  // Fewer than 20 own-tier samples, or not shown to be within 10 points: no gate.
  assert.deepEqual(kinds(evaluate([...TIER_M, ...runs(DEEPSEEK, 'M', 19, 0)])), [['Claude Sonnet 5.5', 'TRIAL_OPENED', 'L']]);
  assert.deepEqual(kinds(evaluate([...runs(SONNET, 'M', 60, 0), ...runs(KIMI, 'M', 17, 7), ...runs(DEEPSEEK, 'M', 18, 6)])),
    [['Claude Sonnet 5.5', 'TRIAL_OPENED', 'L']]);
  // A row that serves XL is never tried, and every tier has its own episode.
  const upper = [...runs(FABLE, 'L', 40, 4), ...runs(KIMI, 'L', 23, 1), ...runs(FABLE, 'XL', 40, 4), ...runs(KIMI, 'XL', 23, 1)];
  assert.deepEqual(kinds(evaluate([...groups, ...upper])), [['Gemini 3.8 Flash', 'TRIAL_OPENED', 'L']]);
  const lTop = { ...KIMI, tiers: { S: 'low', M: 'high', L: 'high' } };
  assert.deepEqual(kinds(evaluate([...groups, ...upper], withRow(lTop))), [['Gemini 3.8 Flash', 'TRIAL_OPENED', 'L'], ['Kimi K3', 'TRIAL_OPENED', 'XL']]);
});

test('the gate stays shut while a wait runs, under the ratings brake, and with Tier trials off', () => {
  const groups = [...TIER_M, ...runs(DEEPSEEK, 'M', 22, 2)];
  const opened = (beside: Beside, table: readonly ModelTierRow[] = STARTING_MODEL_TIERS) =>
    kinds(evaluate(groups, table, {}, beside)).map(([name]) => name);
  assert.deepEqual(opened({}), ['DeepSeek V4.1 Flash']);
  // 60 days after a trial at L failed or was not proven, or the row was demoted from L; a trial at another tier is
  // no wait for L.
  for (const kind of ['TRIAL_FAILED', 'TRIAL_NOT_PROVEN', 'DEMOTE']) {
    assert.deepEqual(opened({ history: [decided(DEEPSEEK.id, kind, 'L', 59)] }), ['Claude Sonnet 5.5'], kind);
    assert.deepEqual(opened({ history: [decided(DEEPSEEK.id, kind, 'L', 60)] }), ['DeepSeek V4.1 Flash'], kind);
  }
  assert.deepEqual(opened({ history: [decided(DEEPSEEK.id, 'TRIAL_FAILED', 'XL', 5)] }), ['DeepSeek V4.1 Flash']);
  // 30 days after a promotion, whatever the tier.
  assert.deepEqual(opened({ history: [decided(DEEPSEEK.id, 'PROMOTE', 'M', 29)] }), ['Claude Sonnet 5.5']);
  assert.deepEqual(opened({ history: [decided(DEEPSEEK.id, 'PROMOTE', 'M', 30)] }), ['DeepSeek V4.1 Flash']);
  // 30 days after a person's change, counting only the runs since.
  assert.deepEqual(opened({}, withRow({ ...DEEPSEEK, evidenceSince: new Date(ago(29)) })), ['Claude Sonnet 5.5']);
  assert.deepEqual(opened({}, withRow({ ...DEEPSEEK, evidenceSince: new Date(ago(30)) })), ['DeepSeek V4.1 Flash']);

  // The ratings brake (§3.5): 15 ratings a point below what the same rater gave every other model.
  const rated = (rowId: string | null, score: number, count: number): RatingFact[] =>
    Array.from({ length: count }, () => ({ rowId, rater: 'claude-fable-5-2', score, ageDays: 2 }));
  assert.deepEqual(opened({ ratings: [...rated(DEEPSEEK.id, 3, 15), ...rated(SONNET.id, 4, 15)] }), ['Claude Sonnet 5.5']);
  assert.deepEqual(opened({ ratings: [...rated(DEEPSEEK.id, 3, 14), ...rated(SONNET.id, 4, 15)] }), ['DeepSeek V4.1 Flash'], '14 ratings brake nothing');

  // Tier trials off stops the draw, so no episode is opened: it could only run out.
  assert.deepEqual(opened({ tierTrials: false }), []);
});

test('Promote adds the tier tried, from 30 trial samples against the control arm, at the effort the trial ran at', () => {
  const tried = onTrial(DEEPSEEK, 'L', 12);
  const table = withRow(tried);
  // 27 of 32 trial runs passed, against 96 of 120 of the runs no draw could take (§9.1).
  const found = evaluate([...trialRuns(tried, 'L', 27, 5), ...controlRuns(tried, 'L', 96, 24)], table);
  assert.deepEqual(kinds(found), [['DeepSeek V4.1 Flash', 'PROMOTE', 'L']]);
  const [promote] = found.decisions;
  assert.deepEqual([promote.tiersBefore, promote.tiersAfter], [{ S: 'low', M: 'medium' }, { S: 'low', M: 'medium', L: 'high' }]);
  assert.deepEqual(promote.applied, { tiers: { S: 'low', M: 'medium', L: 'high' }, baseTiers: { S: 'low', M: 'medium' }, benched: false });
  assert.equal(promote.trial, null);
  const numbers = promote.evidence;
  assert.deepEqual([numbers.rowPasses, numbers.rowRuns, numbers.barPasses, numbers.barRuns, numbers.level], [27, 32, 96, 120, 0.90]);
  assert.deepEqual([numbers.row!.size, numbers.bar!.size, numbers.window], [32, 120, { from: ago(12), to: NOW.toISOString(), decayed: false }]);
  assert.equal((numbers.lower! * 100).toFixed(1), '-6.4');
  // The row now holds L: its cell there counts the trial samples that earned it, and none of its own yet.
  const cell = found.standings.get(DEEPSEEK.id)!.L!;
  assert.deepEqual([cell.state, cell.passes, cell.samples, cell.effectiveSamples, cell.since], ['below', 27, 32, 0, NOW.toISOString()]);

  // A row whose top tier asks more than the tier above would is promoted at the effort it holds (§4.6).
  const high = onTrial({ ...DEEPSEEK, tiers: { S: 'low', M: 'max' } }, 'L', 12);
  assert.deepEqual(evaluate([...trialRuns(high, 'L', 27, 5), ...controlRuns(high, 'L', 96, 24)], withRow(high)).decisions[0].tiersAfter,
    { S: 'low', M: 'max', L: 'max' });

  // 29 samples are one too few, however good; and without a control arm of 30 there is no bar.
  const going = evaluate([...trialRuns(tried, 'L', 29, 0), ...controlRuns(tried, 'L', 96, 24)], table);
  assert.deepEqual(kinds(going), []);
  const entry = going.standings.get(DEEPSEEK.id)!.L!;
  assert.deepEqual([entry.passes, entry.samples, entry.bar, entry.since, entry.queue], [29, 29, { passes: 96, samples: 120 }, ago(12), null]);
  assert.deepEqual(kinds(evaluate([...trialRuns(tried, 'L', 32, 0), ...controlRuns(tried, 'L', 29, 0)], table)), []);
  // Trial runs from before the episode opened are not its samples.
  const old = { startedDaysAgo: 13, endedDaysAgo: 13 };
  assert.deepEqual(kinds(evaluate([...trialRuns(tried, 'L', 27, 5, old), ...controlRuns(tried, 'L', 96, 24)], table)), []);
});

test('an episode ends as failed from 10 samples, and as not proven at 50 runs, 60 days, or when no task reaches the row', () => {
  const control = (of: ModelTierRow) => controlRuns(of, 'L', 96, 24);
  const ended = (of: ModelTierRow, groups: FirstRunGroup[], beside: Beside = {}) =>
    evaluate([...groups, ...control(of)], withRow(of), {}, beside).decisions.map((d) => [d.kind, d.tier, d.trial, d.evidence.endedBy]);
  const tried = onTrial(DEEPSEEK, 'L', 12);
  // 9 of 20 against 96 of 120: shown worse (§9.1). Nothing changes, and the episode is over.
  assert.deepEqual(ended(tried, trialRuns(tried, 'L', 9, 11)), [['TRIAL_FAILED', 'L', null, undefined]]);
  const [failed] = evaluate([...trialRuns(tried, 'L', 9, 11), ...control(tried)], withRow(tried)).decisions;
  assert.deepEqual([failed.tiersBefore, failed.tiersAfter, failed.applied], [DEEPSEEK.tiers, DEEPSEEK.tiers, undefined]);
  assert.equal(((failed.evidence.upper ?? 0) * 100).toFixed(1), '-20.0');
  // 4 of 9 is as bad and one sample short.
  assert.deepEqual(ended(tried, trialRuns(tried, 'L', 4, 5)), []);

  // 50 samples with neither shown: not proven. 36 of 50 is 72 % against 80 %.
  assert.deepEqual(ended(tried, trialRuns(tried, 'L', 36, 14)), [['TRIAL_NOT_PROVEN', 'L', null, 'runs']]);
  assert.deepEqual(ended(tried, trialRuns(tried, 'L', 35, 14)), []);
  // The 50 trial runs dispatch allows are spent and none is still open: nothing more can come, though only 45 count.
  const spent = { trialRuns: new Map([[DEEPSEEK.id, 50]]) };
  assert.deepEqual(ended(tried, trialRuns(tried, 'L', 32, 13), spent), [['TRIAL_NOT_PROVEN', 'L', null, 'runs']]);
  const stillOpen = trialRuns(tried, 'L', 1, 0, { task: 'open', endedDaysAgo: null });
  assert.deepEqual(ended(tried, [...trialRuns(tried, 'L', 32, 13), ...stillOpen], spent), [], 'one run has no outcome yet');
  // 60 days.
  assert.deepEqual(ended(onTrial(DEEPSEEK, 'L', 59.9), trialRuns(tried, 'L', 20, 5)), []);
  assert.deepEqual(ended(onTrial(DEEPSEEK, 'L', 60), trialRuns(tried, 'L', 20, 5)), [['TRIAL_NOT_PROVEN', 'L', null, 'days']]);
  // Fewer than 5 trial runs in its first 14 days: the row cannot be reached, and does not hold the tier for 60.
  assert.deepEqual(ended(onTrial(DEEPSEEK, 'L', 14), trialRuns(tried, 'L', 4, 0)), [['TRIAL_NOT_PROVEN', 'L', null, 'unreached']]);
  assert.deepEqual(ended(onTrial(DEEPSEEK, 'L', 13.9), trialRuns(tried, 'L', 4, 0)), []);
  assert.deepEqual(ended(onTrial(DEEPSEEK, 'L', 14), trialRuns(tried, 'L', 5, 0)), []);

  // The tier is free the same day: the next row past the gate is tried, and this one waits its 60 days.
  const next = evaluate([...trialRuns(tried, 'L', 9, 11), ...control(tried), ...TIER_M, ...runs(DEEPSEEK, 'M', 22, 2)], withRow(tried));
  assert.deepEqual(kinds(next), [['DeepSeek V4.1 Flash', 'TRIAL_FAILED', 'L'], ['Claude Sonnet 5.5', 'TRIAL_OPENED', 'L']]);
  assert.equal(next.standings.get(DEEPSEEK.id)!.L, undefined);
});

test('the engines check holds a change back when one engine with 12 samples contradicts it, and says so once', () => {
  // DeepSeek at M: 4 of 20 on opencode, 12 of 12 on claude; pooled, 16 of 32 against Sonnet's 52 of 60.
  const onClaude = { provider: 'deepseek', engine: 'claude', model: 'deepseek-flash' };
  const groups = [...SONNET_AT_M, ...runs(DEEPSEEK, 'M', 4, 16), ...runs(DEEPSEEK, 'M', 12, 0, onClaude)];
  const first = evaluate(groups);
  assert.deepEqual(kinds(first, DEEPSEEK), [['DeepSeek V4.1 Flash', 'SKIPPED_ENGINES_DISAGREE', 'M']]);
  const [skipped] = first.decisions.filter((d) => d.rowId === DEEPSEEK.id);
  assert.deepEqual([skipped.tiersBefore, skipped.tiersAfter, skipped.applied, skipped.trial], [DEEPSEEK.tiers, DEEPSEEK.tiers, undefined, undefined]);
  assert.deepEqual(skipped.kind === 'SKIPPED_ENGINES_DISAGREE' && skipped.evidence.engines,
    [{ engine: 'opencode', runs: 20, passes: 4 }, { engine: 'claude', runs: 12, passes: 12 }]);
  assert.deepEqual([skipped.evidence.rowPasses, skipped.evidence.rowRuns], [16, 32]);
  // The cell is shown worse all the same, and the state is stored so that tomorrow says nothing again.
  const cell = first.standings.get(DEEPSEEK.id)!.M!;
  assert.deepEqual([cell.state, cell.skipped], ['worse', true]);
  const stored = Object.fromEntries(first.standings);
  const second = evaluate(groups, STARTING_MODEL_TIERS, stored);
  assert.deepEqual(kinds(second, DEEPSEEK), []);
  assert.equal(second.standings.get(DEEPSEEK.id)!.M!.skipped, true);
  // 11 samples on the engine that disagrees are a handful: the row is demoted.
  assert.deepEqual(kinds(evaluate([...SONNET_AT_M, ...runs(DEEPSEEK, 'M', 4, 16), ...runs(DEEPSEEK, 'M', 11, 0, onClaude)]), DEEPSEEK),
    [['DeepSeek V4.1 Flash', 'DEMOTE', 'M']]);
  // Once the engines agree the change is made, and a later disagreement is a new state.
  const agreed = evaluate([...SONNET_AT_M, ...runs(DEEPSEEK, 'M', 4, 16), ...runs(DEEPSEEK, 'M', 6, 6, onClaude)], STARTING_MODEL_TIERS, stored);
  assert.deepEqual(kinds(agreed, DEEPSEEK), [['DeepSeek V4.1 Flash', 'DEMOTE', 'M']]);

  // A promotion: 27 of 33 pooled, of which 6 of 12 on opencode, which is shown worse there. The episode goes on.
  const tried = onTrial(DEEPSEEK, 'L', 12);
  const split = [...trialRuns(tried, 'L', 6, 6), ...trialRuns(tried, 'L', 21, 0, onClaude), ...controlRuns(tried, 'L', 96, 24)];
  const held = evaluate(split, withRow(tried));
  assert.deepEqual(kinds(held), [['DeepSeek V4.1 Flash', 'SKIPPED_ENGINES_DISAGREE', 'L']]);
  assert.equal(held.standings.get(DEEPSEEK.id)!.L!.skipped, true);
  assert.deepEqual(kinds(evaluate(split, withRow(tried), Object.fromEntries(held.standings))), []);
  // Still held back when its 60 days are over, the episode ends as not proven.
  const late = withRow(onTrial(DEEPSEEK, 'L', 60));
  assert.deepEqual(kinds(evaluate(split, late, Object.fromEntries(held.standings))), [['DeepSeek V4.1 Flash', 'TRIAL_NOT_PROVEN', 'L']]);
});

test('at most one change of a row in an evaluation: a demotion ends its episode, and outranks its promotion', () => {
  // DeepSeek is tried at L with 27 of 32, and the same day is shown worse at M, its top tier.
  const tried = onTrial(DEEPSEEK, 'L', 12);
  const groups = [...SONNET_AT_M, ...runs(DEEPSEEK, 'M', 5, 11), ...trialRuns(tried, 'L', 27, 5), ...controlRuns(tried, 'L', 96, 24)];
  const found = evaluate(groups, withRow(tried));
  assert.deepEqual(kinds(found, DEEPSEEK), [['DeepSeek V4.1 Flash', 'DEMOTE', 'M']]);
  const [demote] = found.decisions.filter((d) => d.rowId === DEEPSEEK.id);
  assert.deepEqual([demote.tiersAfter, demote.trial, demote.evidence.endedTrial], [{ S: 'low' }, null, { tier: 'L', startedAt: ago(12) }]);
  assert.deepEqual(Object.keys(found.standings.get(DEEPSEEK.id)!), ['S']);

  // A trial that failed the same day is its own entry, and still only one change follows.
  const both = evaluate([...SONNET_AT_M, ...runs(DEEPSEEK, 'M', 5, 11), ...trialRuns(tried, 'L', 9, 11), ...controlRuns(tried, 'L', 96, 24)], withRow(tried));
  assert.deepEqual(kinds(both, DEEPSEEK), [['DeepSeek V4.1 Flash', 'TRIAL_FAILED', 'L'], ['DeepSeek V4.1 Flash', 'DEMOTE', 'M']]);
  assert.equal(both.decisions.find((d) => d.kind === 'DEMOTE')!.evidence.endedTrial, undefined);
  // A row promoted today is not tried higher today, nor demoted from the tier it gained.
  const promoted = evaluate([...SONNET_AT_M, ...runs(DEEPSEEK, 'M', 22, 2), ...trialRuns(tried, 'L', 27, 5), ...controlRuns(tried, 'L', 96, 24),
    ...runs(FABLE, 'XL', 40, 4)], withRow(tried));
  assert.deepEqual(kinds(promoted), [['DeepSeek V4.1 Flash', 'PROMOTE', 'L']]);
});

test('a tier a row lost, or was tried at and not given, counts only the samples from after that', () => {
  // DeepSeek was demoted from L 70 days ago and promoted to it again 20 days ago. Its runs at L from before the
  // demotion are still in the window; they are not the tier's record any more.
  const again = { ...DEEPSEEK, tiers: { S: 'low', M: 'medium', L: 'high' } };
  const before = { startedDaysAgo: 75, endedDaysAgo: 75 };
  const groups = [...runs(FABLE, 'L', 40, 4), ...runs(again, 'L', 2, 30, before), ...runs(again, 'L', 16, 0)];
  const history = [decided(DEEPSEEK.id, 'DEMOTE', 'L', 70), decided(DEEPSEEK.id, 'PROMOTE', 'L', 20)];
  const found = evaluate(groups, withRow(again), {}, { history });
  const cell = found.standings.get(DEEPSEEK.id)!.L!;
  assert.deepEqual([cell.state, cell.passes, cell.samples], ['below', 16, 16]);
  assert.deepEqual(kinds(found, DEEPSEEK), []);
  // With no demotion behind them they would all count.
  assert.equal(evaluate(groups, withRow(again), {}, { history: history.slice(1) }).standings.get(DEEPSEEK.id)!.L!.samples, 48);
});
