import { MODEL_QUALITY_HALF_LIFE_DAYS, MODEL_QUALITY_WINDOW_DAYS } from '@orbit/shared';
import { MODEL_TIER_SIZES, type ModelTierSize } from './model-tier-table';

/**
 * The evidence behind adaptive model tiers (docs/model-tier-adaptive-design.md §3, §4, §6.7, §6.8, §6.11): what a
 * task's first run counts as, how samples are weighed and compared, each rule of §4.3, a cell's standing and the order
 * of a tier's exploration queue. Pure functions, no I/O: the aggregate query (model-tier-evidence-query.ts) reads the
 * facts, and the daily job and the router act on what these say.
 *
 * Every number is the design's. The spec beside this file recomputes §11's tables from these functions by exact
 * enumeration, so a changed constant shows there as a changed table.
 */

/** Written into every decision's evidence (§7.2); bumped when a rule or a number here changes. */
export const TIER_EVIDENCE_RULE_VERSION = 1;

// ───────────────────────── the numbers ─────────────────────────

/** Samples older than this are not read (§3.4): the Quality view's window. */
export const EVIDENCE_WINDOW_DAYS = MODEL_QUALITY_WINDOW_DAYS;
/** A sample this old weighs half (§3.4): the Quality view's half-life. */
export const EVIDENCE_HALF_LIFE_DAYS = MODEL_QUALITY_HALF_LIFE_DAYS;
/** A run still pending this long after it ended is dropped (§3.2). */
export const PENDING_DROPPED_AFTER_DAYS = 14;

/** One-sided 90 % and 95 % (§4.2), in the Wilson step and in Newcombe's. */
export const Z_ONE_SIDED_90 = 1.2816;
export const Z_ONE_SIDED_95 = 1.6449;
/** "No worse" is within this of the bar, "worse" is more than this below it (§4.2). */
export const MARGIN = 0.10;
// A bound that equals the margin on paper must not fall on either side of it by rounding.
const EPSILON = 1e-12;

/** A stratum in which the peers hold fewer effective samples is left out on both sides (§4.1). */
export const STRATUM_MIN_PEER_SAMPLES = 5;
/** No bar, no change: a comparison needs a bar of this effective size (§4.1). */
export const BAR_MIN_SAMPLES = 30;

/** The minimums and caps of §4.3, each an effective size. */
export const GATE_MIN_SAMPLES = 20;
export const PROMOTE_MIN_SAMPLES = 30;
export const TRIAL_MAX_SAMPLES = 50;
export const TRIAL_FAILED_MIN_SAMPLES = 10;
export const TRIAL_MAX_DAYS = 60;
export const DEMOTE_MIN_SAMPLES = 15;
export const BENCH_MIN_SAMPLES = 20;
/** An episode that has had fewer than the second of these trial runs in its first so many days ends as not proven
 *  (§6.3): a row no task reaches does not hold its tier's one trial for TRIAL_MAX_DAYS. */
export const TRIAL_REACHED_WITHIN_DAYS = 14;
export const TRIAL_REACHED_MIN_RUNS = 5;

/** One engine's own samples count against a change from this effective size (§5). */
export const ENGINE_MIN_SAMPLES = 12;

/** The waits of §4.5, in days. After a promotion: before the row is tried higher again, and before it can lose the
 *  tier it gained, which also takes DEMOTE_PROMOTED_MIN_SAMPLES own-tier samples gathered there since. */
export const PROMOTE_AGAIN_AFTER_DAYS = 30;
export const DEMOTE_PROMOTED_AFTER_DAYS = 7;
export const DEMOTE_PROMOTED_MIN_SAMPLES = 15;
/** After a demotion, before the row is demoted again. */
export const DEMOTE_AGAIN_AFTER_DAYS = 3;
/** After a demotion from a tier, or a trial there that failed or was not proven, before the row is tried there again. */
export const RETRY_TIER_AFTER_DAYS = 60;
/** After a person's change to a row, before any automatic change of it. */
export const PERSONS_CHANGE_WAIT_DAYS = 30;

/** The ratings brake (§3.5): this age-weighted mean of adjusted ratings, or lower, over this many ratings. */
export const RATINGS_BRAKE_MEAN = -0.75;
export const RATINGS_BRAKE_MIN_RATINGS = 15;

/** The own-tier samples a cell needs (§6.7): the gate's and the bench's minimum. */
export const CELL_MIN_SAMPLES = 20;
/** Own-tier exploration's share of an explored tier's eligible first runs (§6.11; the owner, 2026-12-03). */
export const EXPLORATION_SHARE = 0.20;
/** Exploration runs one cell may take in a rolling 24 hours (§6.11). */
export const EXPLORATION_RUNS_PER_CELL_PER_DAY = 3;
/** Tier trial runs one row may take in a rolling 24 hours (§6.5). An episode ends at TRIAL_MAX_SAMPLES of them. */
export const TRIAL_RUNS_PER_ROW_PER_DAY = 3;
/** A tier is explored from this many eligible first runs a day (§6.7): under it the share cannot bring one cell to
 *  the minimum in 60 days. */
export const EXPLORED_FROM_RUNS_A_DAY = 2;
/** A tier's eligible first runs a day are the mean of this many days, and of no fewer than the second (§6.7). */
export const ELIGIBLE_RUNS_MEAN_DAYS = 30;
export const ELIGIBLE_RUNS_MIN_DAYS = 7;

// ───────────────────────── §3.2 pass, fail, and neither ─────────────────────────

/** What a task's first counted run counts as. `dropped` is never a sample again; `pending` may still settle. */
export type FirstRunOutcome = 'pass' | 'fail' | 'pending' | 'dropped';

/** Where the run's task stands: DONE; cancelled, superseded or deleted (`gone`); or neither yet. */
export type FirstRunTaskState = 'done' | 'gone' | 'open';

export interface FirstRunFacts {
  /** It has a failed outcome as readRunHistory reads it: the run failed, or a verifier's FAIL or the owner's
   *  send-back belongs to it. */
  failed: boolean;
  /** Another counted work run of the same task followed it. */
  followed: boolean;
  task: FirstRunTaskState;
  /** Days since the run ended; null while it has not. */
  endedDaysAgo: number | null;
}

/** §3.2's table, top to bottom: a failure counts as soon as it is known, a pass only once the task is done. */
export function firstRunOutcome(run: FirstRunFacts): FirstRunOutcome {
  if (run.failed || run.followed) return 'fail';
  if (run.task === 'done') return 'pass';
  if (run.task === 'gone') return 'dropped';
  if (run.endedDaysAgo !== null && run.endedDaysAgo >= PENDING_DROPPED_AFTER_DAYS) return 'dropped';
  return 'pending';
}

// ───────────────────────── §3.3 which tier a sample belongs to ─────────────────────────

/** A regular sample (the router's own pick), an exploration sample, or a tier trial's. The first two are a row's
 *  own-tier samples. */
export type SampleKind = 'regular' | 'explore' | 'trial';

export interface DecisionFacts {
  applied: boolean;
  level: string | null;
  pickLevel: string | null;
  trialArm: string | null;
}

const tierOf = (value: string | null): ModelTierSize | null => MODEL_TIER_SIZES.find((size) => size === value) ?? null;

/**
 * What a first counted run is a sample of, by its route decision (§3.3); null for a run that is recorded and not
 * counted: a shadow decision, no pick tier, or a pick above or below the asked tier that is no tier trial. A trial
 * sample belongs to the tier tried, which is the asked tier; every other sample to the tier it ran at.
 */
export function sampleOf(decision: DecisionFacts): { kind: SampleKind; tier: ModelTierSize } | null {
  const level = tierOf(decision.level);
  if (!decision.applied || !level || !tierOf(decision.pickLevel)) return null;
  if (decision.trialArm === 'trial') return { kind: 'trial', tier: level };
  if (decision.pickLevel !== level) return null;
  return { kind: decision.trialArm === 'explore' ? 'explore' : 'regular', tier: level };
}

// ───────────────────────── §4.1 strata, §6.1 eligibility ─────────────────────────

/** How a task is accepted, as a stratum reads it. */
export type AcceptanceKind = 'command' | 'evidence' | 'owner' | 'other';

export function acceptanceKind(completionCriterion: string, hasAcceptanceCommand: boolean): AcceptanceKind {
  if (completionCriterion === 'EXECUTABLE' && hasAcceptanceCommand) return 'command';
  if (completionCriterion === 'EVIDENCE_JUDGMENT') return 'evidence';
  if (completionCriterion === 'OWNER_CONFIRMED') return 'owner';
  return 'other';
}

/** A stratum: acceptance kind × where the tier came from (`features.tierSource`; `unknown` on a decision that
 *  recorded none). */
export function stratumOf(acceptance: AcceptanceKind, tierSource: string | null): string {
  return `${acceptance}/${tierSource ?? 'unknown'}`;
}

/**
 * Whether a task's first counted run was eligible for a draw, as far as its record says (§6.1, tests 2, 3 and 5): the
 * task is accepted by a command or by evidence judgment, and the normal pick was in the asked tier. A tier trial ran
 * one tier below because it replaced such a pick. The caller has already left out what is never a sample (a model
 * pin, verification and foreman work) and every run but the first counted one.
 */
export function eligibleFirstRun(run: DecisionFacts & { completionCriterion: string; hasAcceptanceCommand: boolean }): boolean {
  const acceptance = acceptanceKind(run.completionCriterion, run.hasAcceptanceCommand);
  if (acceptance !== 'command' && acceptance !== 'evidence') return false;
  return run.applied && tierOf(run.level) !== null && (run.pickLevel === run.level || run.trialArm === 'trial');
}

// ───────────────────────── §3.4 window and decay ─────────────────────────

/** How much a sample whose run ended `ageDays` ago weighs: 1 today, ½ after one half-life, nothing outside the
 *  window. */
export function sampleWeight(ageDays: number): number {
  if (ageDays >= EVIDENCE_WINDOW_DAYS) return 0;
  return 0.5 ** (Math.max(0, ageDays) / EVIDENCE_HALF_LIFE_DAYS);
}

/** Weighted samples: the raw counts a person can check, and the sums the formulas read. */
export interface Tally {
  runs: number;
  passes: number;
  /** Σw */
  weight: number;
  /** Σw² */
  weightSquared: number;
  /** Σ(w · pass) */
  passWeight: number;
}

export function emptyTally(): Tally {
  return { runs: 0, passes: 0, weight: 0, weightSquared: 0, passWeight: 0 };
}

/** Add `count` samples of one outcome, each at `weight`: sampleWeight of its age, or 1 where nothing decays (a tier
 *  trial episode, §3.4). */
export function addSamples(tally: Tally, pass: boolean, weight: number, count = 1): void {
  tally.runs += count;
  tally.weight += weight * count;
  tally.weightSquared += weight * weight * count;
  if (pass) {
    tally.passes += count;
    tally.passWeight += weight * count;
  }
}

/** Add `from` into `into`. */
export function addTally(into: Tally, from: Tally): void {
  into.runs += from.runs;
  into.passes += from.passes;
  into.weight += from.weight;
  into.weightSquared += from.weightSquared;
  into.passWeight += from.passWeight;
}

/**
 * `(Σw)² / Σw²`: what weighted samples are worth as a count. Every minimum of §4.3 is one of these, so it is rounded
 * at the ninth decimal: twenty samples of one age are 20 on paper, and the division would make them
 * 19.999999999999996, one short of a minimum of 20.
 */
export function effectiveSize(tally: Tally): number {
  return tally.weightSquared > 0 ? Math.round(((tally.weight * tally.weight) / tally.weightSquared) * 1e9) / 1e9 : 0;
}

/** A pass rate on an effective size: how weighted counts enter the formulas of §4.2. */
export interface Rate {
  rate: number;
  size: number;
}

export function rateOf(tally: Tally): Rate {
  return { rate: tally.weight > 0 ? tally.passWeight / tally.weight : 0, size: effectiveSize(tally) };
}

// ───────────────────────── §4.2 the interval ─────────────────────────

/** The Wilson score interval of a pass rate on `size` samples. */
export function wilson({ rate, size }: Rate, z: number): { lower: number; upper: number } {
  const denominator = 1 + (z * z) / size;
  const centre = (rate + (z * z) / (2 * size)) / denominator;
  const half = (z * Math.sqrt((rate * (1 - rate)) / size + (z * z) / (4 * size * size))) / denominator;
  return { lower: centre - half, upper: centre + half };
}

/** The difference row − bar with Newcombe's interval, built from the two Wilson intervals at the same z. */
export function differenceBounds(row: Rate, bar: Rate, z: number): { difference: number; lower: number; upper: number } {
  const ofRow = wilson(row, z);
  const ofBar = wilson(bar, z);
  const difference = row.rate - bar.rate;
  return {
    difference,
    lower: difference - Math.sqrt((row.rate - ofRow.lower) ** 2 + (ofBar.upper - bar.rate) ** 2),
    upper: difference + Math.sqrt((ofRow.upper - row.rate) ** 2 + (bar.rate - ofBar.lower) ** 2),
  };
}

// ───────────────────────── §4.1 the bar ─────────────────────────

/** A row's samples beside their bar, which is at least BAR_MIN_SAMPLES large. */
export interface Comparison {
  row: Rate;
  bar: Rate;
  /** Raw counts over the same samples, for the texts a person reads (§7.5). */
  rowRuns: number;
  rowPasses: number;
  barRuns: number;
  barPasses: number;
  /** The strata the comparison rests on, and those left out for too few peer samples. */
  strataUsed: string[];
  strataLeftOut: string[];
}

/**
 * A row's samples at a tier against every other model's there, standardised to the row's own mix (§4.1): the bar is
 * `Σ wₛ · pₛ` over the strata in which the peers hold at least STRATUM_MIN_PEER_SAMPLES, with `wₛ` the row's share of
 * weight there, and its size is `1 / Σ(wₛ² / nₛ)`. A stratum left out is left out of the row's side too. Null when
 * there is no bar: nothing to compare, or a bar smaller than BAR_MIN_SAMPLES.
 */
export function standardise(row: ReadonlyMap<string, Tally>, peers: ReadonlyMap<string, Tally>): Comparison | null {
  const kept = emptyTally();
  const peersKept = emptyTally();
  const strataUsed: string[] = [];
  const strataLeftOut: string[] = [];
  for (const stratum of [...row.keys()].sort()) {
    const own = row.get(stratum)!;
    if (own.weight <= 0) continue;
    const peer = peers.get(stratum);
    if (!peer || effectiveSize(peer) < STRATUM_MIN_PEER_SAMPLES) {
      strataLeftOut.push(stratum);
      continue;
    }
    strataUsed.push(stratum);
    addTally(kept, own);
    addTally(peersKept, peer);
  }
  if (kept.weight <= 0) return null;
  let rate = 0;
  let variance = 0;
  for (const stratum of strataUsed) {
    const share = row.get(stratum)!.weight / kept.weight;
    const peer = rateOf(peers.get(stratum)!);
    rate += share * peer.rate;
    variance += (share * share) / peer.size;
  }
  const bar = { rate, size: 1 / variance };
  if (bar.size < BAR_MIN_SAMPLES) return null;
  return {
    row: rateOf(kept), bar,
    rowRuns: kept.runs, rowPasses: kept.passes, barRuns: peersKept.runs, barPasses: peersKept.passes,
    strataUsed, strataLeftOut,
  };
}

/** A tier trial's samples against its episode's control arm (§4.1): both arms hold the same kind of task, so nothing
 *  is standardised. Null when there is no bar. */
export function compareArms(trial: Tally, control: Tally): Comparison | null {
  const bar = rateOf(control);
  if (trial.weight <= 0 || bar.size < BAR_MIN_SAMPLES) return null;
  return {
    row: rateOf(trial), bar,
    rowRuns: trial.runs, rowPasses: trial.passes, barRuns: control.runs, barPasses: control.passes,
    strataUsed: [], strataLeftOut: [],
  };
}

// ───────────────────────── §4.3 the rules ─────────────────────────

/** Shown to be within the margin of the bar: the lower bound of the difference at one-sided 90 %. */
export function notWorse(comparison: Comparison): boolean {
  return differenceBounds(comparison.row, comparison.bar, Z_ONE_SIDED_90).lower >= -MARGIN - EPSILON;
}

/** Shown to be more than the margin below the bar: the upper bound of the difference at `z`. */
export function shownWorse(comparison: Comparison, z: number): boolean {
  return differenceBounds(comparison.row, comparison.bar, z).upper < -MARGIN - EPSILON;
}

/**
 * Gate: the row may be tried one tier up. `comparison` is its own-tier samples at its top tier against that tier's
 * bar; the brake is §3.5's and the cooldown §4.5's, which the caller reads.
 */
export function gateOpens(input: {
  comparison: Comparison | null;
  topTier: ModelTierSize;
  ratingsBrake: boolean;
  coolingDown: boolean;
}): boolean {
  const { comparison } = input;
  return comparison !== null && comparison.row.size >= GATE_MIN_SAMPLES && notWorse(comparison)
    && !input.ratingsBrake && input.topTier !== 'XL' && !input.coolingDown;
}

/** How a tier trial episode stands: Promote, Trial failed, Trial not proven, or still gathering. */
export type TrialVerdict = 'promote' | 'failed' | 'not-proven' | 'open';

/**
 * The three trial rules. `samples` is the episode's trial samples, `comparison` the two arms (compareArms; null
 * without a bar, when neither Promote nor Trial failed can hold), `days` the episode's age.
 */
export function trialVerdict(input: { samples: number; comparison: Comparison | null; days: number }): TrialVerdict {
  const { samples, comparison } = input;
  if (comparison && samples >= TRIAL_FAILED_MIN_SAMPLES && shownWorse(comparison, Z_ONE_SIDED_90)) return 'failed';
  if (comparison && samples >= PROMOTE_MIN_SAMPLES && notWorse(comparison)) return 'promote';
  return samples >= TRIAL_MAX_SAMPLES || input.days >= TRIAL_MAX_DAYS ? 'not-proven' : 'open';
}

/** Demote: all samples at a tier against its bar show the row worse, from DEMOTE_MIN_SAMPLES at one-sided 95 %. */
export function demotes(comparison: Comparison | null): boolean {
  return comparison !== null && comparison.row.size >= DEMOTE_MIN_SAMPLES && shownWorse(comparison, Z_ONE_SIDED_95);
}

/** Bench: the same bound for a row whose only tier is S, from BENCH_MIN_SAMPLES. */
export function benches(comparison: Comparison | null): boolean {
  return comparison !== null && comparison.row.size >= BENCH_MIN_SAMPLES && shownWorse(comparison, Z_ONE_SIDED_95);
}

/**
 * The engines check (§5): whether one engine's own samples contradict a change of the row. `comparison` is that
 * engine's samples against the bar the change was judged on. A demotion (or a bench) is contradicted by an engine on
 * which the row is shown no worse, a promotion by one on which it is shown worse, each at one-sided 90 % and from
 * ENGINE_MIN_SAMPLES: below a dozen a contradiction would rest on a perfect handful.
 */
export function engineContradicts(change: 'demote' | 'promote', comparison: Comparison | null): boolean {
  if (comparison === null || comparison.row.size < ENGINE_MIN_SAMPLES) return false;
  return change === 'demote' ? notWorse(comparison) : shownWorse(comparison, Z_ONE_SIDED_90);
}

/**
 * The tier the Demote rule reads for a row (§12, decided by the owner on 2026-12-03): its top tier, or, when the row
 * has fewer than DEMOTE_MIN_SAMPLES there, the highest of its tiers at which it has that many. A row shown worse at
 * the tier read loses its top tier, one tier per change. Null when no tier of the row can be read.
 */
export function demoteReadsTier(
  tiers: readonly ModelTierSize[],
  samplesAt: (tier: ModelTierSize) => number,
): ModelTierSize | null {
  return [...MODEL_TIER_SIZES].reverse()
    .find((tier) => tiers.includes(tier) && samplesAt(tier) >= DEMOTE_MIN_SAMPLES) ?? null;
}

// ───────────────────────── §3.5 the ratings brake ─────────────────────────

/** One SubAgent rating of the window: the row rated (null for a model with no row), the rater model, the score. */
export interface RatingFact {
  rowId: string | null;
  rater: string;
  score: number;
  ageDays: number;
}

/**
 * The rows whose ratings stop them from being tried higher (§3.5). Each rating is first reduced by the mean score
 * its rater gave to every other model in the window; a rating whose rater rated no other model cannot be adjusted
 * and is left out. A row is braked when the age-weighted mean of its adjusted ratings is RATINGS_BRAKE_MEAN or lower
 * over at least RATINGS_BRAKE_MIN_RATINGS of them.
 */
export function ratingsBrakedRows(ratings: readonly RatingFact[]): Set<string> {
  const inWindow = ratings.filter((rating) => rating.ageDays < EVIDENCE_WINDOW_DAYS);
  const byRater = new Map<string, { sum: number; count: number; rows: Map<string | null, { sum: number; count: number }> }>();
  for (const rating of inWindow) {
    let rater = byRater.get(rating.rater);
    if (!rater) byRater.set(rating.rater, (rater = { sum: 0, count: 0, rows: new Map() }));
    rater.sum += rating.score;
    rater.count += 1;
    const row = rater.rows.get(rating.rowId) ?? { sum: 0, count: 0 };
    row.sum += rating.score;
    row.count += 1;
    rater.rows.set(rating.rowId, row);
  }
  const adjusted = new Map<string, { count: number; weight: number; weighted: number }>();
  for (const rating of inWindow) {
    if (rating.rowId === null) continue;
    const rater = byRater.get(rating.rater)!;
    const own = rater.rows.get(rating.rowId)!;
    const others = rater.count - own.count;
    if (others === 0) continue;
    const weight = sampleWeight(rating.ageDays);
    const row = adjusted.get(rating.rowId) ?? { count: 0, weight: 0, weighted: 0 };
    row.count += 1;
    row.weight += weight;
    row.weighted += weight * (rating.score - (rater.sum - own.sum) / others);
    adjusted.set(rating.rowId, row);
  }
  const braked = new Set<string>();
  for (const [rowId, row] of adjusted) {
    if (row.count >= RATINGS_BRAKE_MIN_RATINGS && row.weighted / row.weight <= RATINGS_BRAKE_MEAN + EPSILON) braked.add(rowId);
  }
  return braked;
}

// ───────────────────────── §6.7 a cell's standing ─────────────────────────

/** `worse`: shown worse; `below`: below the minimum; `share`: in the share of its tier. */
export type CellState = 'worse' | 'below' | 'share';

/**
 * A cell's state, tested in the design's order. `comparison` is all the row's samples at the tier against the tier's
 * bar (null without a bar, when no cell is shown worse); `ownTierSamples` the effective size of its settled own-tier
 * samples there. A row whose only tier is S is read by the bench test, every other by the demotion test.
 */
export function cellState(input: { ownTierSamples: number; comparison: Comparison | null; onlyTierIsS: boolean }): CellState {
  if (input.onlyTierIsS ? benches(input.comparison) : demotes(input.comparison)) return 'worse';
  return input.ownTierSamples < CELL_MIN_SAMPLES ? 'below' : 'share';
}

// ───────────────────────── §6.8 the queue ─────────────────────────

/** One cell of a tier as the queue reads it. Cells of locked and benched rows have no standing and are not passed. */
export interface QueueCell {
  rowId: string;
  /** The row's position in the table, which breaks every tie. */
  position: number;
  state: CellState;
  /** Since when the cell has been in `state`. */
  since: Date;
  /** Its settled own-tier samples. */
  own: Tally;
  /** Own-tier runs that have started and have no outcome yet: they count toward the minimum for the queue, so a
   *  cell is not sent more runs than it needs while outcomes are open. */
  open: number;
}

export interface QueueEntry {
  rowId: string;
  /** The part of the queue the cell stands in: owed runs (`below`), or keeping a share. */
  part: 'below' | 'share';
  /** The effective size the queue counted: settled samples and open runs. */
  samples: number;
}

/**
 * The order in which a tier's cells are offered its exploration runs (§6.8): first the cells below the minimum, the
 * one that has been below it longest first; then the cells in the share, the one with the fewest own-tier samples
 * first; ties by table position. Cells shown worse are not in it.
 *
 * A cell counts with its open runs. One in the share whose count a fresh run pulls under the minimum (old evidence,
 * §6.8) is owed runs from `now`; one below the minimum that its open runs cover waits with the share, and keeps its
 * place should a run be dropped, because its state and the date of it rest on settled samples only.
 */
export function explorationQueue(cells: readonly QueueCell[], now: Date): QueueEntry[] {
  const counted = cells.filter((cell) => cell.state !== 'worse').map((cell) => {
    const withOpen = { ...cell.own };
    addSamples(withOpen, false, 1, cell.open);
    const samples = effectiveSize(withOpen);
    const owedSince = samples < CELL_MIN_SAMPLES ? (cell.state === 'below' ? cell.since : now).getTime() : null;
    return { cell, samples, owedSince };
  });
  const below = counted.filter((entry) => entry.owedSince !== null)
    .sort((a, b) => a.owedSince! - b.owedSince! || a.cell.position - b.cell.position);
  const share = counted.filter((entry) => entry.owedSince === null)
    .sort((a, b) => a.samples - b.samples || a.cell.position - b.cell.position);
  return [
    ...below.map(({ cell, samples }) => ({ rowId: cell.rowId, part: 'below' as const, samples })),
    ...share.map(({ cell, samples }) => ({ rowId: cell.rowId, part: 'share' as const, samples })),
  ];
}

// ───────────────────────── §6.7 a tier's eligible first runs a day ─────────────────────────

/**
 * A tier's eligible first runs a day: `runs` of them started in the last ELIGIBLE_RUNS_MEAN_DAYS days, as a mean over
 * those days, or over the `evidenceDays` since the pick tier was first recorded while those are fewer, and over no
 * fewer than ELIGIBLE_RUNS_MIN_DAYS.
 */
export function eligibleFirstRunsADay(runs: number, evidenceDays: number): number {
  return runs / Math.min(ELIGIBLE_RUNS_MEAN_DAYS, Math.max(ELIGIBLE_RUNS_MIN_DAYS, evidenceDays));
}

/** Whether a tier with this many eligible first runs a day is explored. */
export function tierIsExplored(eligibleRunsADay: number): boolean {
  return eligibleRunsADay >= EXPLORED_FROM_RUNS_A_DAY;
}

// ───────────────────────── from the aggregate query's rows to samples ─────────────────────────

/**
 * One group of tasks' first counted runs that share every fact below, as the aggregate query counts them
 * (model-tier-evidence-query.ts). Ages are whole days. It holds counts and the owners to count, never a task.
 */
export interface FirstRunGroup extends DecisionFacts, FirstRunFacts {
  trialRowId: string | null;
  provider: string;
  engine: string;
  model: string | null;
  completionCriterion: string;
  hasAcceptanceCommand: boolean;
  tierSource: string | null;
  startedDaysAgo: number;
  runs: number;
  ownerIds: string[];
}

/** Runs of one group that are samples with one outcome, or are still open. */
export interface TierSample {
  kind: SampleKind;
  tier: ModelTierSize;
  /** The row the sample belongs to: the row tried for a trial sample, else the row of the run's model; null for a
   *  model with no row, which is still a peer. */
  rowId: string | null;
  /** For a run in the control arm of a tier trial episode, the row tried (§6.6). Such a run is a regular sample too. */
  controlOfRowId: string | null;
  provider: string;
  engine: string;
  model: string | null;
  stratum: string;
  /** Whole days since the run started: what a row's `evidence_since` is read against (§4.5). */
  startedDaysAgo: number;
  /** Days since the run ended; 0 for one still running. */
  ageDays: number;
  outcome: 'pass' | 'fail' | 'pending';
  runs: number;
  ownerIds: string[];
}

/**
 * The samples in the query's rows: each group that is one (sampleOf) and was not dropped (firstRunOutcome), with its
 * row. `rowOf` names the row of a model on an engine, as modelTierRowOf does over the table read when the job runs.
 */
export function tierSamples(
  groups: readonly FirstRunGroup[],
  rowOf: (model: string, engine: string) => string | null,
): TierSample[] {
  const samples: TierSample[] = [];
  for (const group of groups) {
    const sample = sampleOf(group);
    const outcome = firstRunOutcome(group);
    if (!sample || outcome === 'dropped') continue;
    samples.push({
      ...sample,
      rowId: sample.kind === 'trial' ? group.trialRowId : group.model ? rowOf(group.model, group.engine) : null,
      controlOfRowId: group.trialArm === 'control' ? group.trialRowId : null,
      provider: group.provider, engine: group.engine, model: group.model,
      stratum: stratumOf(acceptanceKind(group.completionCriterion, group.hasAcceptanceCommand), group.tierSource),
      startedDaysAgo: group.startedDaysAgo,
      ageDays: group.endedDaysAgo ?? 0,
      outcome, runs: group.runs, ownerIds: group.ownerIds,
    });
  }
  return samples;
}

/** The settled samples among `samples` as one tally per stratum; `decayed` false weighs each as 1 (a tier trial
 *  episode and its control arm, §3.4). */
export function tallyByStratum(samples: Iterable<TierSample>, decayed = true): Map<string, Tally> {
  const strata = new Map<string, Tally>();
  for (const sample of samples) {
    if (sample.outcome === 'pending') continue;
    let tally = strata.get(sample.stratum);
    if (!tally) strata.set(sample.stratum, (tally = emptyTally()));
    addSamples(tally, sample.outcome === 'pass', decayed ? sampleWeight(sample.ageDays) : 1, sample.runs);
  }
  return strata;
}

/** Every stratum of `strata` in one tally. */
export function totalOf(strata: ReadonlyMap<string, Tally>): Tally {
  const total = emptyTally();
  for (const tally of strata.values()) addTally(total, tally);
  return total;
}

/** Each tier's eligible first runs started in the last ELIGIBLE_RUNS_MEAN_DAYS days, by the tier asked. */
export function eligibleFirstRunsByTier(groups: readonly FirstRunGroup[]): Record<ModelTierSize, number> {
  const runs: Record<ModelTierSize, number> = { S: 0, M: 0, L: 0, XL: 0 };
  for (const group of groups) {
    const tier = tierOf(group.level);
    if (tier && group.startedDaysAgo < ELIGIBLE_RUNS_MEAN_DAYS && eligibleFirstRun(group)) runs[tier] += group.runs;
  }
  return runs;
}
