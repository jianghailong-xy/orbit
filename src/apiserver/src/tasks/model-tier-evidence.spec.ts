import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BAR_MIN_SAMPLES,
  CELL_MIN_SAMPLES,
  DEMOTE_MIN_SAMPLES,
  EXPLORATION_RUNS_PER_CELL_PER_DAY,
  EXPLORATION_SHARE,
  EXPLORED_FROM_RUNS_A_DAY,
  MARGIN,
  Z_ONE_SIDED_90,
  Z_ONE_SIDED_95,
  acceptanceKind,
  addSamples,
  benches,
  cellState,
  compareArms,
  demoteReadsTier,
  demotes,
  differenceBounds,
  effectiveSize,
  eligibleFirstRun,
  eligibleFirstRunsADay,
  eligibleFirstRunsByTier,
  emptyTally,
  explorationQueue,
  firstRunOutcome,
  gateOpens,
  notWorse,
  rateOf,
  ratingsBrakedRows,
  sampleOf,
  sampleWeight,
  shownWorse,
  standardise,
  stratumOf,
  tallyByStratum,
  tierIsExplored,
  tierSamples,
  totalOf,
  trialVerdict,
  wilson,
  type CellState,
  type Comparison,
  type FirstRunGroup,
  type QueueCell,
  type RatingFact,
  type Tally,
} from './model-tier-evidence';

/**
 * The evidence module against the design's own numbers (docs/model-tier-adaptive-design.md §11). Its two scripts
 * (`tier-adaptive-numbers.py`, `tier-explore-numbers.py`) are ported here onto the module's functions: every
 * probability is an exact enumeration of binomial outcomes with the rule checked after each sample, and the queue of
 * §6.8 is run day by day, once at an even flow and 400 times over the 21 measured days with the second script's
 * seed. A table below that no longer matches the document means a rule or a number changed.
 */

// ───────────────────────── helpers: counts, enumeration ─────────────────────────

/** `passes` of `runs` samples, none decayed. */
function counts(passes: number, runs: number): Tally {
  const tally = emptyTally();
  addSamples(tally, true, 1, passes);
  addSamples(tally, false, 1, runs - passes);
  return tally;
}

type Bar = readonly [passes: number, runs: number];
const BAR: Bar = [96, 120];

/** `passes` of `runs` against a bar measured on whole samples. */
function against(passes: number, runs: number, bar: Bar = BAR): Comparison {
  const comparison = compareArms(counts(passes, runs), counts(bar[0], bar[1]));
  assert.ok(comparison, 'the bar is large enough');
  return comparison;
}

const promoted = (k: number, n: number, bar: Bar = BAR) => trialVerdict({ samples: n, comparison: against(k, n, bar), days: 0 }) === 'promote';
const trialFailed = (k: number, n: number, bar: Bar = BAR) => trialVerdict({ samples: n, comparison: against(k, n, bar), days: 0 }) === 'failed';
const demoted = (k: number, n: number, bar: Bar = BAR) => demotes(against(k, n, bar));
const gated = (k: number, n: number, bar: Bar = BAR) =>
  gateOpens({ comparison: against(k, n, bar), topTier: 'M', ratingsBrake: false, coolingDown: false });

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const least = (n: number, holds: (k: number) => boolean) => range(n + 1).find(holds) ?? null;
const most = (n: number, holds: (k: number) => boolean) => range(n + 1).reverse().find(holds) ?? null;
const pct = (x: number) => (100 * x).toFixed(1);

/** One more sample at true rate `p` for every count of passes in `alive`. */
function step(alive: ReadonlyMap<number, number>, p: number): Map<number, number> {
  const next = new Map<number, number>();
  for (const [k, pr] of alive) {
    for (const [dk, q] of [[1, p], [0, 1 - p]] as const) {
      if (q) next.set(k + dk, (next.get(k + dk) ?? 0) + pr * q);
    }
  }
  return next;
}

/**
 * Samples one at a time at true rate `p` up to `last`, the rule read after each: `stop(k, n)` names an absorbing
 * outcome or null. Gives each outcome's probability (`open` for none by `last`), the mean number of samples and of
 * failed ones.
 */
function walk(p: number, last: number, stop: (k: number, n: number) => string | null) {
  let alive: Map<number, number> = new Map([[0, 1]]);
  const out = new Map<string, number>();
  let runs = 0;
  let failed = 0;
  for (let n = 1; n <= last; n += 1) {
    const next = step(alive, p);
    alive = new Map();
    for (const [k, pr] of next) {
      const what = stop(k, n);
      if (what === null && n < last) {
        alive.set(k, pr);
        continue;
      }
      out.set(what ?? 'open', (out.get(what ?? 'open') ?? 0) + pr);
      runs += pr * n;
      failed += pr * (n - k);
    }
  }
  return { of: (outcome: string) => out.get(outcome) ?? 0, runs, failed };
}

/** P(the test holds at some n from `first` to `by`). */
const firedBy = (p: number, first: number, by: number, holds: (k: number, n: number) => boolean) =>
  walk(p, by, (k, n) => (n >= first && holds(k, n) ? 'hit' : null)).of('hit');

/** One trial episode by the module's own rule. */
function episode(p: number, bar: Bar = BAR) {
  const result = walk(p, 50, (k, n) => {
    const verdict = trialVerdict({ samples: n, comparison: against(k, n, bar), days: 0 });
    return verdict === 'open' ? null : verdict;
  });
  return {
    promoted: result.of('promote'), failed: result.of('failed'), notProven: result.of('not-proven'),
    runs: result.runs, failedRuns: result.failed,
  };
}

/** The same episode with a margin or a cap that is not the design's, built on differenceBounds: table H's neighbours. */
function episodeWith(p: number, margin: number, cap: number) {
  const bar = rateOf(counts(BAR[0], BAR[1]));
  return walk(p, cap, (k, n) => {
    const row = rateOf(counts(k, n));
    if (n >= 10 && differenceBounds(row, bar, Z_ONE_SIDED_90).upper < -margin - 1e-12) return 'failed';
    if (n >= 30 && differenceBounds(row, bar, Z_ONE_SIDED_90).lower >= -margin - 1e-12) return 'promote';
    return null;
  });
}

// ───────────────────────── §3.2, §3.3: what a first run counts as ─────────────────────────

test('§3.2: a first run passes, fails, stays pending or is dropped', () => {
  const run = { failed: false, followed: false, task: 'open' as const, endedDaysAgo: 1 };
  assert.equal(firstRunOutcome({ ...run, task: 'done' }), 'pass');
  assert.equal(firstRunOutcome({ ...run, failed: true }), 'fail');
  assert.equal(firstRunOutcome({ ...run, followed: true }), 'fail');
  // A failure counts as soon as it is known, whatever became of the task since.
  assert.equal(firstRunOutcome({ ...run, failed: true, task: 'done' }), 'fail');
  assert.equal(firstRunOutcome({ ...run, followed: true, task: 'done' }), 'fail', 'done after a second run is no first pass');
  assert.equal(firstRunOutcome({ ...run, failed: true, task: 'gone' }), 'fail');
  assert.equal(firstRunOutcome(run), 'pending');
  assert.equal(firstRunOutcome({ ...run, endedDaysAgo: null }), 'pending', 'a run that has not ended waits');
  assert.equal(firstRunOutcome({ ...run, endedDaysAgo: 13 }), 'pending');
  assert.equal(firstRunOutcome({ ...run, endedDaysAgo: 14 }), 'dropped');
  assert.equal(firstRunOutcome({ ...run, task: 'gone' }), 'dropped', 'cancelled, superseded or deleted with no failure');
});

test('§3.3: a sample belongs to the tier it ran at, a trial sample to the tier tried', () => {
  const decision = { applied: true, level: 'M', pickLevel: 'M', trialArm: null };
  assert.deepEqual(sampleOf(decision), { kind: 'regular', tier: 'M' });
  assert.deepEqual(sampleOf({ ...decision, trialArm: 'explore' }), { kind: 'explore', tier: 'M' });
  assert.deepEqual(sampleOf({ ...decision, trialArm: 'control' }), { kind: 'regular', tier: 'M' }, 'a control run is the pick\'s regular sample');
  assert.deepEqual(sampleOf({ ...decision, level: 'L', trialArm: 'trial' }), { kind: 'trial', tier: 'L' });
  assert.equal(sampleOf({ ...decision, pickLevel: 'L' }), null, 'a higher row took it: recorded, not counted');
  assert.equal(sampleOf({ ...decision, level: 'L' }), null, 'the one-below fallback: recorded, not counted');
  assert.equal(sampleOf({ ...decision, pickLevel: null }), null, 'an untiered pick, or a row from before the column');
  assert.equal(sampleOf({ ...decision, level: null, pickLevel: null }), null);
  assert.equal(sampleOf({ ...decision, applied: false }), null, 'a shadow decision');
});

test('§4.1, §6.1: strata and the eligible first run', () => {
  assert.equal(acceptanceKind('EXECUTABLE', true), 'command');
  assert.equal(acceptanceKind('EXECUTABLE', false), 'other', 'no command to accept it by');
  assert.equal(acceptanceKind('EVIDENCE_JUDGMENT', false), 'evidence');
  assert.equal(acceptanceKind('OWNER_CONFIRMED', false), 'owner');
  assert.equal(acceptanceKind('VERIFICATION', false), 'other');
  assert.equal(stratumOf('command', 'hint'), 'command/hint');
  assert.equal(stratumOf('evidence', null), 'evidence/unknown');

  const run = { applied: true, level: 'L', pickLevel: 'L', trialArm: null, completionCriterion: 'EVIDENCE_JUDGMENT', hasAcceptanceCommand: false };
  assert.equal(eligibleFirstRun(run), true);
  assert.equal(eligibleFirstRun({ ...run, completionCriterion: 'EXECUTABLE', hasAcceptanceCommand: true }), true);
  assert.equal(eligibleFirstRun({ ...run, trialArm: 'explore' }), true);
  assert.equal(eligibleFirstRun({ ...run, pickLevel: 'M', trialArm: 'trial' }), true, 'a trial replaced a pick in the asked tier');
  assert.equal(eligibleFirstRun({ ...run, pickLevel: 'M' }), false, 'the normal pick was not in the asked tier');
  assert.equal(eligibleFirstRun({ ...run, pickLevel: 'XL' }), false);
  assert.equal(eligibleFirstRun({ ...run, completionCriterion: 'OWNER_CONFIRMED' }), false);
  assert.equal(eligibleFirstRun({ ...run, completionCriterion: 'EXECUTABLE' }), false);
  assert.equal(eligibleFirstRun({ ...run, applied: false }), false);
  assert.equal(eligibleFirstRun({ ...run, level: null, pickLevel: null }), false);
});

// ───────────────────────── §3.4, §4.2: decay and the interval ─────────────────────────

/** A tally of one passed sample at each of `ages`. */
function aged(ages: readonly number[]): Tally {
  const tally = emptyTally();
  for (const age of ages) addSamples(tally, true, sampleWeight(age));
  return tally;
}

test('§3.4: weight halves every 30 days inside a 90-day window, and size is (Σw)² / Σw²', () => {
  assert.equal(sampleWeight(0), 1);
  assert.deepEqual([30, 60, 89].map((age) => sampleWeight(age).toFixed(2)), ['0.50', '0.25', '0.13']);
  assert.equal(sampleWeight(90), 0, 'outside the window');
  assert.equal(sampleWeight(-1), 1, 'a clock a little ahead is today');
  const daily = aged(range(90));
  assert.equal(daily.weight.toFixed(1), '38.3');
  assert.equal(effectiveSize(daily).toFixed(1), '67.3');
  assert.equal(effectiveSize(emptyTally()), 0);
  assert.equal(effectiveSize(counts(17, 20)), 20, 'undecayed samples count as themselves');
  assert.deepEqual(rateOf(counts(17, 20)), { rate: 0.85, size: 20 });
  // Samples of one age are worth their count exactly, whatever the age: twenty of them meet a minimum of 20.
  for (const age of [1, 7, 29]) {
    const sameAge = emptyTally();
    addSamples(sameAge, true, sampleWeight(age), 20);
    assert.equal(effectiveSize(sameAge), 20, `20 samples ${age} days old`);
  }
  // A pass rate is Σ(w · pass) / Σw: one fresh pass outweighs one 30-day-old failure two to one.
  const mixed = emptyTally();
  addSamples(mixed, true, sampleWeight(0));
  addSamples(mixed, false, sampleWeight(30));
  assert.equal(rateOf(mixed).rate.toFixed(4), '0.6667');
});

test('§4.2: Wilson and Newcombe give the bounds quoted in §4.1, §7.5 and §9', () => {
  const bar = wilson({ rate: 24 / 30, size: 30 }, Z_ONE_SIDED_90);
  assert.deepEqual([pct(bar.lower), pct(bar.upper)], ['69.2', '87.7']);
  // The second script's part M: difference, lower bound at 90 %, upper bound at 95 %, in points.
  const quoted: Array<[string, number, number, Bar, string, string, string, 'not worse' | 'shown worse' | 'neither']> = [
    ['§9.1 DeepSeek V4.1 Flash at M', 43, 50, [300, 360], '2.7', '-5.1', '9.8', 'not worse'],
    ['§9.1 its trial at L', 27, 32, [96, 120], '4.4', '-6.4', '14.6', 'not worse'],
    ['§9.1 its trial at L, failing', 9, 20, [96, 120], '-35.0', '-49.0', '-16.0', 'shown worse'],
    ['§9.2 Kimi K3 at XL', 8, 16, [90, 110], '-31.8', '-47.7', '-11.6', 'shown worse'],
    ['§9.2 Kimi K3 at L', 8, 16, [400, 480], '-33.3', '-48.7', '-14.1', 'shown worse'],
    ['§9.3 Gemini 4 Hydrogen at M, part-way', 12, 18, [250, 300], '-16.7', '-32.0', '-1.2', 'neither'],
    ['§9.3 Gemini 4 Hydrogen at M', 19, 21, [250, 300], '7.1', '-4.5', '14.5', 'not worse'],
    ['§9.3 Gemini 4 Hydrogen at M', 18, 21, [250, 300], '2.4', '-10.2', '11.6', 'neither'],
    ['§9.3 Gemini 4 Hydrogen at M, a month on', 30, 36, [250, 300], '0.0', '-9.7', '8.7', 'not worse'],
    ['§9.3 Gemini 4 Hydrogen at M', 10, 21, [250, 300], '-35.7', '-49.2', '-18.1', 'shown worse'],
    ['§9.3 Gemini 4 Neon at L', 19, 21, [400, 480], '7.1', '-4.4', '14.1', 'not worse'],
    ['§9.3 Gemini 4 Carbon at L', 7, 16, [400, 480], '-39.6', '-54.3', '-19.6', 'shown worse'],
    ['§7.5 Claude Haiku 5.5 at S', 6, 21, [250, 300], '-54.8', '-65.8', '-36.5', 'shown worse'],
  ];
  for (const [label, k, n, bar0, difference, lower, upper, verdict] of quoted) {
    const comparison = against(k, n, bar0);
    const at90 = differenceBounds(comparison.row, comparison.bar, Z_ONE_SIDED_90);
    const at95 = differenceBounds(comparison.row, comparison.bar, Z_ONE_SIDED_95);
    assert.deepEqual([pct(at90.difference), pct(at90.lower), pct(at95.upper)].map(Number), [difference, lower, upper].map(Number), label);
    const got = notWorse(comparison) ? 'not worse' : demotes(comparison) ? 'shown worse' : 'neither';
    assert.equal(got, verdict, label);
  }
  assert.equal(MARGIN, 0.10);
});

// ───────────────────────── §11, tables A to H ─────────────────────────

test('§11 A: the rules in observed passes', () => {
  const table: Array<[Bar, number[], number[], number[]]> = [
    [[84, 120], [22, 29, 36], [3, 8, 14], [5, 8, 13, 18, 28]],
    [[96, 120], [25, 33, 40], [5, 11, 17], [7, 10, 16, 22, 34]],
    [[108, 120], [27, 36, 44], [6, 13, 20], [9, 12, 19, 27, 41]],
  ];
  for (const [bar, promote, fail, demote] of table) {
    assert.deepEqual([30, 40, 50].map((n) => least(n, (k) => promoted(k, n, bar))), promote, `promote, bar ${bar}`);
    assert.deepEqual([10, 20, 30].map((n) => most(n, (k) => trialFailed(k, n, bar))), fail, `trial fails, bar ${bar}`);
    assert.deepEqual([15, 20, 30, 40, 60].map((n) => most(n, (k) => demoted(k, n, bar))), demote, `demote, bar ${bar}`);
  }
  // The minimums are what keep a short perfect record out: its bound holds from 4 samples (§4.3).
  assert.equal(range(60).slice(1).find((n) => notWorse(against(n, n))), 4);
  assert.equal(promoted(29, 29), false);
  assert.equal(trialFailed(0, 9), false);
  assert.equal(demoted(0, DEMOTE_MIN_SAMPLES - 1), false);
});

test('§11 B: one trial episode, bar 80 %', () => {
  const table: Array<[number, string, string, string, string, string]> = [
    [0.90, '99.4', '0.2', '0.5', '30.4', '3.0'],
    [0.85, '92.1', '1.3', '6.6', '32.6', '4.9'],
    [0.80, '69.7', '4.8', '25.5', '36.4', '7.3'],
    [0.75, '39.5', '13.4', '47.1', '38.9', '9.7'],
    [0.70, '16.6', '29.5', '54.0', '37.6', '11.3'],
    [0.60, '1.3', '74.7', '24.1', '25.7', '10.3'],
    [0.50, '0.0', '97.3', '2.6', '15.3', '7.6'],
    [0.30, '0.0', '100.0', '0.0', '10.2', '7.2'],
  ];
  for (const [p, promote, failed, notProven, runs, failedRuns] of table) {
    const got = episode(p);
    assert.deepEqual(
      [pct(got.promoted), pct(got.failed), pct(got.notProven), got.runs.toFixed(1), got.failedRuns.toFixed(1)],
      [promote, failed, notProven, runs, failedRuns], `true rate ${p}`,
    );
  }
  const worst = Math.max(...range(95).map((i) => episode((i + 5) / 100).failedRuns));
  assert.equal(worst.toFixed(1), '11.5', 'the cost bound of §6.5, over every true rate from 5 % to 99 %');
  // A control arm seven times a trial arm of 30, the seven in ten no draw can take (§6.2).
  assert.equal(pct(episode(0.80, [168, 210]).promoted), '71.5');
});

test('§11 C: demotion of a row at a tier it serves, bar 80 %', () => {
  const table: Array<[number, string[]]> = [
    [0.80, ['0.6', '0.8', '0.8', '0.8']],
    [0.75, ['2.7', '3.7', '4.0', '4.1']],
    [0.70, ['7.8', '11.9', '13.6', '15.2']],
    [0.60, ['31.2', '49.7', '59.9', '76.3']],
    [0.50, ['65.3', '87.7', '95.1', '99.6']],
    [0.40, ['90.0', '99.1', '99.9', '100.0']],
  ];
  for (const [p, by] of table) {
    assert.deepEqual([20, 40, 60, 120].map((n) => pct(firedBy(p, 1, n, demoted))), by, `true rate ${p}`);
  }
});

test('§11 D: the gate, bar 80 %', () => {
  const table: Array<[number, string[]]> = [
    [0.90, ['86.7', '98.3', '99.8']],
    [0.80, ['41.1', '65.3', '78.1']],
    [0.75, ['22.5', '39.1', '48.7']],
    [0.70, ['10.7', '19.1', '23.1']],
    [0.60, ['1.6', '2.6', '2.8']],
  ];
  for (const [p, by] of table) {
    assert.deepEqual([20, 40, 60].map((n) => pct(firedBy(p, 1, n, gated))), by, `true rate ${p}`);
  }
});

test('§11 E: promoted, then demoted within the next 60 own-tier samples', () => {
  // A reversal needs 15 new samples, and the trial's samples stay in the count.
  const table: Array<[number, string, string]> = [[0.80, '69.7', '0.0'], [0.70, '16.6', '0.0'], [0.60, '1.3', '3.5']];
  for (const [p, promote, reversed] of table) {
    let alive: Map<number, number> = new Map([[0, 1]]);
    let promotedAt = 0;
    let both = 0;
    for (let n = 1; n <= 50; n += 1) {
      const next = step(alive, p);
      alive = new Map();
      for (const [k, pr] of next) {
        const verdict = trialVerdict({ samples: n, comparison: against(k, n), days: 0 });
        if (verdict === 'open') alive.set(k, pr);
        if (verdict !== 'promote') continue;
        promotedAt += pr;
        let held: Map<number, number> = new Map([[k, 1]]);
        let fired = 0;
        for (let fresh = 1; fresh <= 60; fresh += 1) {
          const after = step(held, p);
          held = new Map();
          for (const [passes, chance] of after) {
            if (fresh >= 15 && demoted(passes, n + fresh)) fired += chance;
            else held.set(passes, chance);
          }
        }
        both += pr * fired;
      }
    }
    assert.deepEqual([pct(promotedAt), pct(promotedAt ? both / promotedAt : 0)], [promote, reversed], `true rate ${p}`);
  }
});

test('§11 H: the chosen values beside their neighbours, bar 80 %', () => {
  const margins: Array<[number, string[]]> = [
    [0.05, ['41.6', '4.9', '0.2']], [0.10, ['69.7', '16.6', '1.3']], [0.15, ['89.1', '38.5', '5.5']],
  ];
  for (const [margin, promote] of margins) {
    assert.deepEqual([0.80, 0.70, 0.60].map((p) => pct(episodeWith(p, margin, 50).of('promote'))), promote, `margin ${margin}`);
  }
  const caps: Array<[number, string, string]> = [[30, '42.7', '5.8'], [40, '59.1', '6.7'], [50, '69.7', '7.3'], [60, '74.4', '7.7']];
  for (const [cap, promote, failedRuns] of caps) {
    const got = episodeWith(0.80, MARGIN, cap);
    assert.deepEqual([pct(got.of('promote')), got.failed.toFixed(1)], [promote, failedRuns], `cap ${cap}`);
  }
  const bar = rateOf(counts(BAR[0], BAR[1]));
  const worseAt = (z: number) => (k: number, n: number) => differenceBounds(rateOf(counts(k, n)), bar, z).upper < -MARGIN - 1e-12;
  const levels: Array<[number, number, string, string]> = [
    [0.8416, 12, '10.2', '98.3'], [Z_ONE_SIDED_90, 15, '2.7', '94.4'], [Z_ONE_SIDED_95, 15, '0.8', '87.7'],
  ];
  for (const [z, first, equalBy120, halfBy40] of levels) {
    assert.deepEqual(
      [pct(firedBy(0.80, first, 120, worseAt(z))), pct(firedBy(0.50, first, 40, worseAt(z)))], [equalBy120, halfBy40],
      `one-sided z ${z} from ${first}`,
    );
  }
  // One engine's own samples (§5): shown no worse from, shown worse up to.
  const engines: Array<[number, number, number]> = [[8, 8, 3], [12, 11, 6], [20, 17, 11]];
  for (const [n, noWorseFrom, worseUpTo] of engines) {
    const worse90 = (k: number) => shownWorse({ ...against(BAR[0], BAR[1]), row: rateOf(counts(k, n)) }, Z_ONE_SIDED_90);
    const noWorse = (k: number) => notWorse({ ...against(BAR[0], BAR[1]), row: rateOf(counts(k, n)) });
    assert.deepEqual([least(n, noWorse), most(n, worse90)], [noWorseFrom, worseUpTo], `${n} samples`);
  }
});

// ───────────────────────── §11, tables I to K ─────────────────────────

/** The fewest runs, one every 1/perDay days, whose effective size reaches the minimum when the last one ends. */
function runsFor(perDay: number): { runs: number; days: number } | null {
  for (let n = CELL_MIN_SAMPLES; n <= 400; n += 1) {
    const ages = range(n).map((i) => (n - 1 - i) / perDay);
    if (effectiveSize(aged(ages)) >= CELL_MIN_SAMPLES) return { runs: n, days: ages[0] };
  }
  return null;
}

/** The effective size a steady flow of `perDay` samples a day holds once the window is full. */
function steady(perDay: number): number {
  const ages: number[] = [];
  for (let age = 0; age < 90; age += 1 / perDay) ages.push(age);
  return effectiveSize(aged(ages));
}

test('§11 I: runs a cell needs for 20 effective samples, by how fast they come', () => {
  const table: Array<[number, number, number] | [number, null]> = [
    [3, 21, 7], [1.67, 21, 12], [1, 21, 20], [0.5, 22, 42], [0.385, 24, 60], [0.30, 27, 87], [0.25, null],
  ];
  for (const [perDay, runs, days] of table) {
    const got = runsFor(perDay);
    assert.deepEqual(got && [got.runs, Math.round(got.days)], runs && [runs, days], `${perDay} a day`);
  }
  // A steady flow holds 67.3 effective samples per run a day.
  assert.equal(steady(1).toFixed(1), '67.3');
  assert.deepEqual([20, 15].map((size) => (size / steady(1)).toFixed(3)), ['0.297', '0.223']);
  assert.deepEqual([1.03, 0.60, 0.24, 0.21].map((perDay) => Math.round(steady(1) * perDay)), [69, 40, 16, 14]);
  // A new sample outweighs old ones.
  const old = range(21).map(() => 60);
  assert.deepEqual(
    [0, 1, 3, 10].map((fresh) => effectiveSize(aged([...old, ...range(fresh).map(() => 0)])).toFixed(1)),
    ['21.0', '16.9', '15.8', '20.6'],
  );
});

test('§6.7: a tier is explored from the traffic at which the share brings one cell to the minimum in 60 days', () => {
  // The runs a day one cell needs to hold 20 when they all come inside `days`.
  const needs = (days: number) => {
    const ages = range(1000).map((i) => (i / 1000) * days);
    return CELL_MIN_SAMPLES / (effectiveSize(aged(ages)) / (1000 / days));
  };
  assert.equal(EXPLORATION_SHARE, 0.20);
  assert.deepEqual([needs(60), needs(90)].map((runs) => runs.toFixed(3)), ['0.385', '0.297']);
  assert.deepEqual([needs(60), needs(90)].map((runs) => (runs / EXPLORATION_SHARE).toFixed(2)), ['1.93', '1.49']);
  assert.equal(Math.ceil(needs(60) / EXPLORATION_SHARE), EXPLORED_FROM_RUNS_A_DAY);
  assert.equal(tierIsExplored(2), true);
  assert.equal(tierIsExplored(1.99), false);
  assert.equal(tierIsExplored(25 / 21), false, 'tier XL at the traffic read on 2026-12-03');
  // The mean of the last 30 days; of the days there is evidence for while those are fewer; of no fewer than 7.
  assert.equal(eligibleFirstRunsADay(90, 400), 3);
  assert.equal(eligibleFirstRunsADay(90, 30), 3);
  assert.equal(eligibleFirstRunsADay(45, 15), 3);
  assert.equal(eligibleFirstRunsADay(14, 2), 2);
  assert.equal(eligibleFirstRunsADay(0, 0), 0);
});

/** P(exactly k of n) at true rate p. */
function binomial(n: number, p: number): number[] {
  let alive: Map<number, number> = new Map([[0, 1]]);
  for (let i = 0; i < n; i += 1) alive = step(alive, p);
  return range(n + 1).map((k) => alive.get(k) ?? 0);
}

const standing = (k: number, n: number, onlyTierIsS = false): CellState =>
  cellState({ ownTierSamples: n, comparison: against(k, n), onlyTierIsS });

test('§11 J: what a cell shows at one look, at its 20th sample, bar 80 %', () => {
  const table: Array<[number, string, string, string]> = [
    [0.90, '86.7', '13.3', '0.0'],
    [0.85, '64.8', '35.2', '0.0'],
    [0.80, '41.1', '58.6', '0.3'],
    [0.70, '10.7', '84.5', '4.8'],
    [0.60, '1.6', '73.9', '24.5'],
    [0.50, '0.1', '41.1', '58.8'],
    [0.30, '0.0', '1.7', '98.3'],
  ];
  for (const [p, noWorse, neither, worse] of table) {
    const chance = binomial(20, p);
    const sum = (holds: (k: number) => boolean) => chance.reduce((total, pr, k) => total + (holds(k) ? pr : 0), 0);
    const open = sum((k) => gated(k, 20));
    const cut = sum((k) => standing(k, 20) === 'worse');
    assert.deepEqual([pct(open), pct(1 - open - cut), pct(cut)], [noWorse, neither, worse], `true rate ${p}`);
  }
  assert.equal(least(20, (k) => gated(k, 20)), 17);
  assert.equal(most(20, (k) => standing(k, 20) === 'worse'), 10);
  assert.equal(most(15, (k) => standing(k, 15) === 'worse'), 7);
});

test('§11 K: bringing one cell to the minimum, unless it is shown worse first, bar 80 %', () => {
  const table: Array<[number, string, string, string, string]> = [
    [0.90, '0.0', '20.0', '2.0', '-2.0'],
    [0.80, '0.6', '20.0', '4.0', '0.0'],
    [0.70, '7.8', '19.7', '5.9', '2.0'],
    [0.60, '31.2', '18.8', '7.5', '3.8'],
    [0.50, '65.3', '17.2', '8.6', '5.2'],
    [0.30, '98.7', '15.2', '10.6', '7.6'],
    [0, '100.0', '15.0', '15.0', '12.0'],
  ];
  const turn = (p: number, onlyTierIsS = false) =>
    walk(p, CELL_MIN_SAMPLES, (k, n) => (standing(k, n, onlyTierIsS) === 'worse' ? 'cut' : null));
  for (const [p, cut, runs, failed, beyond] of table) {
    const got = turn(p);
    assert.deepEqual(
      // `+ 0` reads a rounded "-0.0" as the table's 0.0.
      [pct(got.of('cut')), got.runs.toFixed(1), got.failed.toFixed(1), (got.failed - 0.2 * got.runs).toFixed(1)].map((x) => Number(x) + 0),
      [cut, runs, failed, beyond].map(Number), `true rate ${p}`,
    );
  }
  // A row whose only tier is S is cut off from 20 samples, not 15, so it always runs its 20.
  assert.equal(turn(0, true).runs, 20);
  assert.equal(standing(0, 19, true), 'below');
  assert.equal(standing(0, 20, true), 'worse');
  // Read once a day at 3 runs a day at most: a cell that fails every time ends after 15 to 17 runs, and a turn can
  // start no more than 23.
  assert.equal(DEMOTE_MIN_SAMPLES + EXPLORATION_RUNS_PER_CELL_PER_DAY - 1, 17);
  assert.equal(CELL_MIN_SAMPLES + 1 + EXPLORATION_RUNS_PER_CELL_PER_DAY - 1, 23);
});

// ───────────────────────── §6.11: the queue, day by day (the second script's part L) ─────────────────────────

/** Eligible first runs by tier and day: the owner's tasks created 2026-11-12 to 2026-12-02 (§10). */
const TRAFFIC = {
  S: [10, 8, 9, 12, 9, 7, 10, 7, 7, 2, 5, 6, 2, 6, 18, 5, 3, 2, 12, 18, 17],
  M: [55, 31, 46, 19, 45, 34, 35, 46, 23, 15, 20, 27, 18, 29, 32, 13, 5, 12, 62, 48, 31],
  L: [33, 30, 36, 9, 29, 34, 23, 54, 29, 18, 26, 23, 19, 18, 32, 13, 5, 9, 46, 52, 26],
  XL: [1, 3, 3, 0, 0, 0, 1, 2, 2, 1, 2, 0, 0, 1, 0, 0, 0, 2, 5, 2, 0],
};
/** How many cells of each tier the main runner can run besides the router's own pick (§1.5). */
const CELLS = { S: 8, M: 6, L: 9, XL: 8 };

const DAY = 86_400_000;
const morning = (day: number) => new Date(day * DAY);

/**
 * One tier's queue, day by day. Each morning every cell is read (below the minimum or in the share), the queue is
 * ordered, and each run the draw gives that day goes to the first cell of it with fewer than 3 runs that day. No cell
 * is shown worse, none has regular traffic, and an outcome is known by the next morning. Gives the first morning each
 * cell holds the minimum, how many held it each morning, and the runs each got.
 */
function runQueue(drawn: (day: number) => number, cells: number, days: number, firstRoundOnly = false) {
  const times: number[][] = range(cells).map(() => []);
  const tallies: Tally[] = range(cells).map(() => emptyTally());
  const stale = range(cells).map(() => true);
  const since = range(cells).map(() => 0);
  const below = range(cells).map(() => true);
  const first: Array<number | null> = range(cells).map(() => null);
  const held: number[] = [];
  const runs = range(cells).map(() => 0);
  for (let day = 0; day < days; day += 1) {
    for (const c of range(cells)) {
      while (times[c].length && day - times[c][0] >= 90) {
        times[c].shift();
        stale[c] = true;
      }
      if (stale[c]) {
        tallies[c] = aged(times[c].map((at) => day - at));
        stale[c] = false;
      }
      const under = cellState({ ownTierSamples: effectiveSize(tallies[c]), comparison: null, onlyTierIsS: false }) === 'below';
      if (under && !below[c]) since[c] = day;
      below[c] = under;
      if (!under && first[c] === null) first[c] = day;
    }
    if (firstRoundOnly && first.every((at) => at !== null)) break;
    held.push(below.filter((under) => !under).length);
    const queue = explorationQueue(range(cells).map((c): QueueCell => ({
      rowId: String(c), position: c, state: below[c] ? 'below' : 'share', since: morning(since[c]), own: tallies[c], open: 0,
    })), morning(day));
    const today = range(cells).map(() => 0);
    const count = drawn(day);
    for (let i = 0; i < count; i += 1) {
      const entry = queue.find((cell) => today[Number(cell.rowId)] < EXPLORATION_RUNS_PER_CELL_PER_DAY);
      if (!entry) continue;
      const c = Number(entry.rowId);
      today[c] += 1;
      runs[c] += 1;
      times[c].push(day + (i + 0.5) / count);
      stale[c] = true;
    }
  }
  return { first, held, runs };
}

const evenFlow = (perDay: number) => (day: number) => Math.floor((day + 1) * perDay + 1e-9) - Math.floor(day * perDay + 1e-9);

/** Python's `random.Random(seed)`: MT19937 with its `random()` and `randrange(n)`, so the second script's seeded
 *  runs are these runs. */
class PythonRandom {
  private readonly mt = new Uint32Array(624);
  private index = 624;

  constructor(seed: number) {
    const mt = this.mt;
    mt[0] = 19650218;
    for (let i = 1; i < 624; i += 1) mt[i] = Math.imul(1812433253, mt[i - 1] ^ (mt[i - 1] >>> 30)) + i;
    let i = 1;
    for (let k = 624; k > 0; k -= 1) {
      mt[i] = (mt[i] ^ Math.imul(mt[i - 1] ^ (mt[i - 1] >>> 30), 1664525)) + seed;
      i += 1;
      if (i >= 624) { mt[0] = mt[623]; i = 1; }
    }
    for (let k = 623; k > 0; k -= 1) {
      mt[i] = (mt[i] ^ Math.imul(mt[i - 1] ^ (mt[i - 1] >>> 30), 1566083941)) - i;
      i += 1;
      if (i >= 624) { mt[0] = mt[623]; i = 1; }
    }
    mt[0] = 0x80000000;
  }

  private next(): number {
    const mt = this.mt;
    if (this.index >= 624) {
      for (let k = 0; k < 624; k += 1) {
        const y = (mt[k] & 0x80000000) | (mt[(k + 1) % 624] & 0x7fffffff);
        mt[k] = mt[(k + 397) % 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      this.index = 0;
    }
    let y = mt[this.index];
    this.index += 1;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  random(): number {
    const a = this.next() >>> 5;
    const b = this.next() >>> 6;
    return (a * 67108864 + b) / 9007199254740992;
  }

  randrange(n: number): number {
    const bits = 32 - Math.clz32(n);
    for (;;) {
      const r = this.next() >>> (32 - bits);
      if (r < n) return r;
    }
  }
}

/** The measured days repeated from a random day on, each eligible first run drawn with the exploration share. */
function measuredFlow(series: readonly number[], rng: PythonRandom): (day: number) => number {
  const offset = rng.randrange(series.length);
  return (day) => {
    let drawn = 0;
    for (let i = 0; i < series[(day + offset) % series.length]; i += 1) if (rng.random() < EXPLORATION_SHARE) drawn += 1;
    return drawn;
  };
}

const quantile = (values: readonly number[], q: number) =>
  [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(q * values.length))];

test('PythonRandom is the second script\'s generator', () => {
  // random.Random(20261203): the first randrange(21), then three random().
  const rng = new PythonRandom(20261203);
  assert.equal(rng.randrange(21), 4);
  assert.deepEqual(range(3).map(() => rng.random()), [0.044713406977040626, 0.17485911630308304, 0.27103182903922163]);
});

test('§6.11: each tier\'s queue at the traffic read on 2026-12-03, at a share of 20 %', () => {
  const rng = new PythonRandom(20261203);
  // Per tier: the morning each cell first holds 20 at an even flow; cells holding 20 in the long run, and the runs a
  // day each then gets; and over the measured days each cell's median day with its 5th and 95th percentile.
  const published = {
    S: {
      perDay: '1.67', even: [13, 26, 39, 52, 65, 78, 91, 104], holding: [6, 6], each: '0.21',
      measured: [[14, 10, 19], [27, 22, 34], [40, 33, 47], [54, 46, 62], [66, 58, 75], [80, 70, 90], [92, 82, 103], [106, 94, 118]],
    },
    M: {
      perDay: '6.15', even: [7, 7, 14, 14, 21, 21], holding: [6, 6], each: '1.03',
      measured: [[8, 7, 10], [10, 8, 14], [14, 10, 17], [17, 14, 20], [21, 17, 24], [24, 21, 28]],
    },
    L: {
      perDay: '5.37', even: [7, 9, 15, 18, 23, 26, 31, 34, 39], holding: [9, 9], each: '0.60',
      measured: [[8, 7, 10], [11, 9, 14], [15, 12, 18], [19, 16, 22], [23, 20, 27], [28, 24, 32], [32, 28, 36], [36, 32, 40], [40, 36, 44]],
    },
  };
  let total = 0;
  for (const tier of ['S', 'M', 'L'] as const) {
    const series = TRAFFIC[tier];
    const rate = series.reduce((sum, runs) => sum + runs, 0) / series.length;
    const perDay = EXPLORATION_SHARE * rate;
    assert.ok(tierIsExplored(rate), `tier ${tier} is explored`);
    total += perDay;
    const want = published[tier];
    assert.equal(perDay.toFixed(2), want.perDay, `tier ${tier}: exploration runs a day`);
    const even = runQueue(evenFlow(perDay), CELLS[tier], 1500);
    assert.deepEqual(even.first, want.even, `tier ${tier}: an even flow`);
    const late = even.held.slice(500);
    assert.deepEqual([Math.min(...late), Math.max(...late)], want.holding, `tier ${tier}: cells holding 20 at a time`);
    // Least evidence first divides the share evenly. Which of two cells with the same evidence is drawn first turns
    // on the last bit of a sum, so each cell is held to the even share and not to its own count.
    const each = perDay / CELLS[tier];
    assert.equal(each.toFixed(2), want.each, `tier ${tier}: runs a day to each cell in the long run`);
    for (const runs of even.runs) assert.ok(Math.abs(runs / 1500 - each) < 0.02, `tier ${tier}: a cell got ${runs / 1500} runs a day`);
    const repeats = range(400).map(() => runQueue(measuredFlow(series, rng), CELLS[tier], 400, true).first as number[]);
    assert.deepEqual(
      range(CELLS[tier]).map((c) => [0.5, 0.05, 0.95].map((q) => quantile(repeats.map((first) => first[c]), q))),
      want.measured, `tier ${tier}: over the measured days`,
    );
  }
  assert.equal(total.toFixed(1), '13.2', 'exploration runs a day, all explored tiers, of 66 eligible first runs');
  // XL: 1.2 eligible first runs a day. A fifth of it holds an effective size of 16 for a single cell, never 20.
  const xl = TRAFFIC.XL.reduce((sum, runs) => sum + runs, 0) / TRAFFIC.XL.length;
  assert.equal(tierIsExplored(xl), false);
  assert.equal(runsFor(EXPLORATION_SHARE * xl), null);
  assert.equal(Math.round(steady(1) * EXPLORATION_SHARE * xl), 16);
  // Spread evenly in place of by turns, tier S would hold 14 a cell for ever.
  assert.equal(runsFor((EXPLORATION_SHARE * 175) / 21 / CELLS.S), null);
});

// ───────────────────────── §4.1: the bar ─────────────────────────

test('§4.1: the bar is the peers\' pass rate standardised to the row\'s own mix', () => {
  const row = new Map([['command/hint', counts(9, 10)], ['evidence/rule', counts(24, 30)]]);
  const peers = new Map([['command/hint', counts(90, 100)], ['evidence/rule', counts(140, 200)], ['owner/hint', counts(50, 50)]]);
  const got = standardise(row, peers);
  assert.ok(got);
  // Σ wₛ · pₛ with the row's shares ¼ and ¾, and a size of 1 / Σ(wₛ² / nₛ).
  assert.equal(got.bar.rate.toFixed(4), (0.25 * 0.9 + 0.75 * 0.7).toFixed(4));
  assert.equal(got.bar.size.toFixed(4), (1 / (0.0625 / 100 + 0.5625 / 200)).toFixed(4));
  assert.deepEqual(got.row, { rate: 33 / 40, size: 40 });
  assert.deepEqual([got.rowPasses, got.rowRuns, got.barPasses, got.barRuns], [33, 40, 230, 300], 'a stratum the row is not in stays out of the bar');
  assert.deepEqual([got.strataUsed, got.strataLeftOut], [['command/hint', 'evidence/rule'], []]);

  // A stratum in which the peers hold fewer than 5 samples is left out on both sides.
  const thin = standardise(row, new Map([['command/hint', counts(4, 4)], ['evidence/rule', counts(140, 200)]]));
  assert.ok(thin);
  assert.deepEqual([thin.strataUsed, thin.strataLeftOut], [['evidence/rule'], ['command/hint']]);
  assert.deepEqual([thin.row, thin.bar], [{ rate: 0.8, size: 30 }, { rate: 0.7, size: 200 }]);
  assert.deepEqual(standardise(row, new Map([['command/hint', counts(4, 5)], ['evidence/rule', counts(140, 200)]]))?.strataLeftOut, []);

  // No bar, no change: under 30 effective samples there is nothing to compare with.
  assert.equal(standardise(row, new Map([['evidence/rule', counts(20, BAR_MIN_SAMPLES - 1)]])), null);
  assert.ok(standardise(row, new Map([['evidence/rule', counts(20, BAR_MIN_SAMPLES)]])));
  assert.equal(standardise(row, new Map()), null);
  assert.equal(standardise(new Map(), peers), null);
  assert.equal(compareArms(counts(20, 30), counts(20, 29)), null);
  assert.equal(compareArms(emptyTally(), counts(96, 120)), null);

  // Decayed samples enter by weight: the bar's size is the peers' effective size.
  const oldPeers = aged(range(90));
  const decayed = standardise(new Map([['evidence/rule', counts(8, 10)]]), new Map([['evidence/rule', oldPeers]]));
  assert.equal(decayed?.bar.size.toFixed(1), '67.3');
  assert.equal(decayed?.bar.rate, 1);
});

// ───────────────────────── §4.3: each rule's conditions ─────────────────────────

test('§4.3: the gate needs 20 samples, a bar, no brake, no cooldown and a tier above', () => {
  const open = { comparison: against(17, 20), topTier: 'M' as const, ratingsBrake: false, coolingDown: false };
  assert.equal(gateOpens(open), true);
  assert.equal(gateOpens({ ...open, comparison: against(16, 20) }), false, 'not shown to be no worse');
  assert.equal(gateOpens({ ...open, comparison: against(19, 19) }), false, 'under 20 samples');
  assert.equal(gateOpens({ ...open, comparison: null }), false, 'no bar');
  assert.equal(gateOpens({ ...open, ratingsBrake: true }), false);
  assert.equal(gateOpens({ ...open, coolingDown: true }), false);
  assert.equal(gateOpens({ ...open, topTier: 'XL' }), false, 'the ceiling');
  assert.equal(gateOpens({ ...open, topTier: 'S' }), true);
});

test('§4.3: a trial is promoted from 30 samples, failed from 10, and ends unproven at 50 samples or 60 days', () => {
  const verdict = (k: number, n: number, days = 0) => trialVerdict({ samples: n, comparison: against(k, n), days });
  assert.equal(verdict(25, 30), 'promote');
  assert.equal(verdict(24, 30), 'open');
  assert.equal(verdict(29, 29), 'open', 'a perfect record below the minimum');
  assert.equal(verdict(5, 10), 'failed');
  assert.equal(verdict(6, 10), 'open');
  assert.equal(verdict(4, 9), 'open', 'a clear failure still needs 10 samples');
  assert.equal(verdict(39, 50), 'not-proven', '50 trial samples with neither');
  assert.equal(verdict(40, 50), 'promote');
  assert.equal(verdict(24, 30, 59), 'open');
  assert.equal(verdict(24, 30, 60), 'not-proven', '60 days with neither');
  assert.equal(verdict(25, 30, 60), 'promote', 'what the samples show comes before the clock');
  // Without a control arm of 30 nothing can be shown either way.
  assert.equal(trialVerdict({ samples: 30, comparison: null, days: 10 }), 'open');
  assert.equal(trialVerdict({ samples: 50, comparison: null, days: 10 }), 'not-proven');
  assert.equal(trialVerdict({ samples: 3, comparison: null, days: 60 }), 'not-proven');
});

test('§4.3: demote from 15 samples, bench from 20, both at one-sided 95 %', () => {
  assert.equal(demotes(against(7, 15)), true);
  assert.equal(demotes(against(8, 15)), false);
  assert.equal(demotes(against(0, 14)), false);
  assert.equal(demotes(null), false, 'no bar');
  assert.equal(benches(against(10, 20)), true);
  assert.equal(benches(against(11, 20)), false);
  assert.equal(benches(against(0, 19)), false, 'the largest step needs more than a demotion does');
  assert.equal(benches(null), false);
  // Stricter than the trial's 90 %: 17 of 30 is "failed" for a trial and not yet "worse" for a demotion.
  assert.equal(shownWorse(against(17, 30), Z_ONE_SIDED_90), true);
  assert.equal(shownWorse(against(17, 30), Z_ONE_SIDED_95), false);
});

test('§12: the Demote rule reads the highest tier with 15 samples when the top tier has fewer', () => {
  const samples = (at: Partial<Record<string, number>>) => (tier: string) => at[tier] ?? 0;
  assert.equal(demoteReadsTier(['L', 'XL'], samples({ L: 16, XL: 15 })), 'XL', 'the top tier when it can be read');
  assert.equal(demoteReadsTier(['L', 'XL'], samples({ L: 16, XL: 14 })), 'L', 'Gemini 4 Carbon: shown worse at L, XL unmeasured');
  assert.equal(demoteReadsTier(['S', 'M', 'L', 'XL'], samples({ S: 40, M: 15, L: 3 })), 'M');
  assert.equal(demoteReadsTier(['S', 'M'], samples({ S: 14.9, M: 2 })), null, 'nothing to read yet');
  assert.equal(demoteReadsTier(['S', 'M'], samples({ L: 50 })), null, 'only the row\'s own tiers');
});

test('§3.5: ratings brake a row at an adjusted mean of −0.75 over 15 ratings, and never below that', () => {
  const rate = (rowId: string | null, rater: string, score: number, count: number, ageDays = 0): RatingFact[] =>
    range(count).map(() => ({ rowId, rater, score, ageDays }));
  // The rater gives everyone else 4 on average; row A gets 3 from it, fifteen times: adjusted −1.
  const harshOnA = [...rate('a', 'opus', 3, 15), ...rate('b', 'opus', 4, 10), ...rate(null, 'opus', 4, 5)];
  assert.deepEqual([...ratingsBrakedRows(harshOnA)], ['a']);
  assert.deepEqual([...ratingsBrakedRows(harshOnA.slice(1))], [], '14 ratings are not enough');
  // A harsh rater is not a poor model: it gives everyone 3, so nothing is below its own mean.
  assert.deepEqual([...ratingsBrakedRows([...rate('a', 'opus', 3, 15), ...rate('b', 'opus', 3, 15)])], []);
  // Exactly −0.75 brakes; a little above does not.
  assert.deepEqual([...ratingsBrakedRows([...rate('a', 'opus', 3.25, 15), ...rate('b', 'opus', 4, 15)])], ['a']);
  assert.deepEqual([...ratingsBrakedRows([...rate('a', 'opus', 3.3, 15), ...rate('b', 'opus', 4, 15)])], []);
  // A rating whose rater rated no other model cannot be adjusted, and is left out.
  assert.deepEqual([...ratingsBrakedRows(rate('a', 'opus', 1, 30))], []);
  // Recent ratings outweigh old ones: 15 old ones a point low, 15 fresh ones at the rater's mean.
  const recovered = [...rate('a', 'opus', 3, 15, 80), ...rate('a', 'opus', 4, 15), ...rate('b', 'opus', 4, 30)];
  assert.deepEqual([...ratingsBrakedRows(recovered)], []);
  // Ratings outside the window are not read, on either side.
  assert.deepEqual([...ratingsBrakedRows([...rate('a', 'opus', 3, 15, 90), ...rate('b', 'opus', 4, 15)])], []);
});

// ───────────────────────── §6.7, §6.8: standing and queue ─────────────────────────

test('§6.7: a cell is shown worse, below the minimum or in the share, tested in that order', () => {
  assert.equal(cellState({ ownTierSamples: 12, comparison: against(9, 12), onlyTierIsS: false }), 'below');
  assert.equal(cellState({ ownTierSamples: 19.9, comparison: null, onlyTierIsS: false }), 'below');
  assert.equal(cellState({ ownTierSamples: 20, comparison: null, onlyTierIsS: false }), 'share', 'without a bar no cell is shown worse');
  assert.equal(cellState({ ownTierSamples: 21, comparison: against(18, 21), onlyTierIsS: false }), 'share', 'short of the gate is still not worse');
  assert.equal(cellState({ ownTierSamples: 16, comparison: against(7, 16), onlyTierIsS: false }), 'worse', 'worse comes before below');
  assert.equal(cellState({ ownTierSamples: 16, comparison: against(7, 16), onlyTierIsS: true }), 'below', 'the bench test needs 20');
  assert.equal(cellState({ ownTierSamples: 21, comparison: against(6, 21), onlyTierIsS: true }), 'worse');
});

test('§6.8: the queue is the cells below the minimum, longest first, then the share, least evidence first', () => {
  const now = morning(100);
  const cell = (rowId: string, position: number, state: CellState, sinceDay: number, samples: number, open = 0): QueueCell =>
    ({ rowId, position, state, since: morning(sinceDay), own: counts(samples, samples), open });
  const order = (cells: QueueCell[]) => explorationQueue(cells, now).map((entry) => `${entry.rowId}:${entry.part}`);

  assert.deepEqual(order([
    cell('share-34', 1, 'share', 10, 34),
    cell('below-new', 2, 'below', 90, 19),
    cell('worse', 3, 'worse', 5, 16),
    cell('below-old', 4, 'below', 20, 0),
    cell('share-21', 5, 'share', 50, 21),
    cell('below-old-later-row', 6, 'below', 20, 7),
    cell('share-21-later-row', 7, 'share', 60, 21),
  ]), ['below-old:below', 'below-old-later-row:below', 'below-new:below', 'share-21:share', 'share-21-later-row:share', 'share-34:share']);

  // Runs still open count toward the 20: the cell waits with the share, and is not sent more than it needs.
  assert.deepEqual(order([cell('covered', 1, 'below', 20, 18, 2), cell('owed', 2, 'below', 30, 18, 1), cell('share', 3, 'share', 1, 25)]),
    ['owed:below', 'covered:share', 'share:share']);
  assert.equal(explorationQueue([cell('covered', 1, 'below', 20, 18, 2)], now)[0].samples, 20);

  // Old evidence: 21 samples 60 days old count as 21 until a fresh run joins them, and as 17 after it. The cell is
  // then owed runs from today, behind those that were below before it.
  const old = aged(range(21).map(() => 60));
  const aging = (open: number): QueueCell => ({ rowId: 'aged', position: 1, state: 'share', since: morning(40), own: old, open });
  assert.deepEqual(order([aging(0), cell('below', 2, 'below', 99, 5)]), ['below:below', 'aged:share']);
  assert.deepEqual(order([aging(1), cell('below', 2, 'below', 99, 5)]), ['below:below', 'aged:below']);
  assert.equal(explorationQueue([aging(1)], now)[0].samples.toFixed(1), '16.9');
  assert.deepEqual(explorationQueue([], now), []);
});

// ───────────────────────── the aggregate query's rows ─────────────────────────

test('the query\'s rows become samples by tier, row and stratum, and each tier\'s eligible first runs', () => {
  const group = (facts: Partial<FirstRunGroup>): FirstRunGroup => ({
    applied: true, level: 'M', pickLevel: 'M', trialArm: null, trialRowId: null,
    provider: 'claude', engine: 'claude', model: 'claude-sonnet-5-5',
    completionCriterion: 'EVIDENCE_JUDGMENT', hasAcceptanceCommand: false, tierSource: 'hint',
    failed: false, followed: false, task: 'done', startedDaysAgo: 3, endedDaysAgo: 3, runs: 1, ownerIds: ['o1'],
    ...facts,
  });
  const rowOf = (model: string, engine: string) => (model === 'no-row' ? null : `${model}@${engine}`);
  const groups = [
    group({ runs: 4, ownerIds: ['o1', 'o2'] }),
    group({ failed: true, endedDaysAgo: 30, runs: 2 }),
    group({ task: 'open', endedDaysAgo: null }),
    group({ task: 'open', endedDaysAgo: 20 }),
    group({ task: 'gone' }),
    group({ model: 'gemini-4-hydrogen', engine: 'antigravity', trialArm: 'explore', trialRowId: 'row-hydrogen', completionCriterion: 'EXECUTABLE', hasAcceptanceCommand: true, tierSource: 'rule' }),
    group({ model: 'deepseek-flash', provider: 'deepseek', engine: 'opencode', level: 'L', trialArm: 'trial', trialRowId: 'row-flash', followed: true }),
    group({ level: 'L', pickLevel: 'L', model: 'claude-fable-5-2', trialArm: 'control', trialRowId: 'row-flash', startedDaysAgo: 40, endedDaysAgo: 40 }),
    group({ level: 'L', pickLevel: 'XL', model: 'claude-fable-5-2' }),
    group({ model: 'no-row', completionCriterion: 'OWNER_CONFIRMED' }),
    group({ model: null, tierSource: null }),
  ];
  const samples = tierSamples(groups, rowOf);
  assert.deepEqual(samples.map((s) => [s.kind, s.tier, s.rowId, s.controlOfRowId, s.stratum, s.ageDays, s.outcome, s.runs]), [
    ['regular', 'M', 'claude-sonnet-5-5@claude', null, 'evidence/hint', 3, 'pass', 4],
    ['regular', 'M', 'claude-sonnet-5-5@claude', null, 'evidence/hint', 30, 'fail', 2],
    ['regular', 'M', 'claude-sonnet-5-5@claude', null, 'evidence/hint', 0, 'pending', 1],
    ['explore', 'M', 'gemini-4-hydrogen@antigravity', null, 'command/rule', 3, 'pass', 1],
    ['trial', 'L', 'row-flash', null, 'evidence/hint', 3, 'fail', 1],
    ['regular', 'L', 'claude-fable-5-2@claude', 'row-flash', 'evidence/hint', 40, 'pass', 1],
    ['regular', 'M', null, null, 'owner/hint', 3, 'pass', 1],
    ['regular', 'M', null, null, 'evidence/unknown', 3, 'pass', 1],
  ]);
  assert.deepEqual(samples[0].ownerIds, ['o1', 'o2']);

  // Sonnet's own-tier samples at M: 4 passes at weight 0.933 and 2 failures at weight 0.5; the pending run is open.
  const sonnet = samples.filter((s) => s.tier === 'M' && s.kind !== 'trial' && s.rowId === 'claude-sonnet-5-5@claude');
  const strata = tallyByStratum(sonnet);
  assert.deepEqual([...strata.keys()], ['evidence/hint']);
  const tally = totalOf(strata);
  assert.deepEqual([tally.passes, tally.runs], [4, 6]);
  assert.equal(tally.weight.toFixed(4), (4 * sampleWeight(3) + 2 * 0.5).toFixed(4));
  assert.equal(rateOf(tally).rate.toFixed(4), ((4 * sampleWeight(3)) / (4 * sampleWeight(3) + 1)).toFixed(4));
  // A trial episode is not decayed.
  assert.deepEqual(rateOf(totalOf(tallyByStratum(sonnet, false))), { rate: 4 / 6, size: 6 });

  // Eligible first runs, by the tier asked: every outcome counts, dropped ones too; not the run a higher row took, the
  // owner-confirmed task, or a run started more than 30 days ago.
  assert.deepEqual(eligibleFirstRunsByTier(groups), { S: 0, M: 11, L: 1, XL: 0 });
});
