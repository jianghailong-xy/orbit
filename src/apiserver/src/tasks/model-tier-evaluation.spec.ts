import assert from 'node:assert/strict';
import test from 'node:test';

import { STARTING_MODEL_TIERS } from '../test-support/starting-model-tiers';
import { evaluateTiers, type StoredStanding } from './model-tier-evaluation';
import type { FirstRunGroup } from './model-tier-evidence';
import type { ModelTierRow, ModelTierSize } from './model-tier-table';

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

function evaluate(groups: FirstRunGroup[], table: readonly ModelTierRow[] = STARTING_MODEL_TIERS, stored: Record<string, unknown> = {}) {
  return evaluateTiers({ rows: table, stored: new Map(Object.entries(stored)), evidence: { groups, evidenceDays: 30 }, now: NOW });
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
  const cell = evaluate(groups, withRow(promoted)).standings.get(DEEPSEEK.id)!.L!;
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
  assert.deepEqual([first.standings.get(KIMI.id)!.M!.state, first.standings.get(HYDROGEN.id)!.M!.state], ['worse', 'worse']);
  assert.deepEqual(first.shownWorse.map((d) => [d.rowName, d.tier, d.evidence.presumedTiers]), [['Kimi K3', 'M', ['L', 'XL']]],
    'M is Hydrogen\'s top tier: the Demote rule acts there');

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
