import type { ModelTierEventEvidence } from '@orbit/shared';
import { OWNER_TIER_EFFORT, modelTierRowOf, promotionEffort, shownWorse } from './model-routing';
import {
  DEMOTE_AGAIN_AFTER_DAYS,
  DEMOTE_PROMOTED_AFTER_DAYS,
  DEMOTE_PROMOTED_MIN_SAMPLES,
  EVIDENCE_WINDOW_DAYS,
  MARGIN,
  PERSONS_CHANGE_WAIT_DAYS,
  PROMOTE_AGAIN_AFTER_DAYS,
  RETRY_TIER_AFTER_DAYS,
  TIER_EVIDENCE_RULE_VERSION,
  TRIAL_MAX_DAYS,
  TRIAL_MAX_SAMPLES,
  TRIAL_REACHED_MIN_RUNS,
  TRIAL_REACHED_WITHIN_DAYS,
  Z_ONE_SIDED_90,
  Z_ONE_SIDED_95,
  cellState,
  compareArms,
  demoteReadsTier,
  differenceBounds,
  effectiveSize,
  eligibleFirstRunsADay,
  eligibleFirstRunsByTier,
  engineContradicts,
  explorationQueue,
  gateOpens,
  rateOf,
  ratingsBrakedRows,
  standardise,
  tallyByStratum,
  tierIsExplored,
  tierSamples,
  totalOf,
  trialVerdict,
  type CellState,
  type Comparison,
  type RatingFact,
  type Tally,
  type TierSample,
} from './model-tier-evidence';
import type { TierEvidence } from './model-tier-evidence-query';
import { MODEL_TIER_SIZES, type ModelTierCellStanding, type ModelTierMap, type ModelTierRow, type ModelTierSize } from './model-tier-table';

/**
 * What one evaluation of the adaptive tiers finds (docs/model-tier-adaptive-design.md §7.1; §4.3 to §4.6, §6.7, §6.8):
 * each tier's eligible first runs a day; for each row that is neither locked nor benched its episode closed or
 * continued, then the bench, demote, promote and gate rules in that order with at most one change of the row; one
 * episode opened at each tier that has none and a row past the gate; and every cell's standing and each explored
 * tier's queue as the tiers then are. A pure function of the table, the standings it stored last time, the evidence
 * and the job's own earlier decisions: the daily job (providers/model-tier-job.ts) reads those under the table's
 * write lock and writes what this returns.
 *
 * There is no mode that finds without applying (§2 e): what this returns is what the job writes.
 */

const DAY_MS = 86_400_000;

/** A cell that headed its tier's queue this many days with no exploration run, while cells behind it got some, is one
 *  no task reaches (§6.8). */
export const UNREACHED_AFTER_DAYS = 14;

/**
 * A cell as the job stores it: what routing and the page read, and two things only the next evaluation reads: since
 * when it heads its tier's queue, and that the engines check is holding a change of the row back here, so that state
 * is announced once. `passes` and `samples` count every first run the row has at the tier, which is what it is
 * compared on; the two effective figures are its own-tier samples, which the minimum reads. They differ only for a
 * tier a trial earned, while that trial's samples are in the window (§4.3).
 *
 * While a trial is open the row also has an entry at the tier tried, which it does not hold: the trial's runs, and
 * the control arm's as its bar (§7.2). It has no place in a queue and no state of its own; `below` stands in.
 */
export interface StoredCellStanding extends ModelTierCellStanding {
  headSince?: string;
  skipped?: true;
}

export type StoredStanding = Partial<Record<ModelTierSize, StoredCellStanding>>;

/** The raw counts a decision's text reads: the row's and the bar's. */
interface Counts {
  rowRuns: number;
  rowPasses: number;
  barRuns: number;
  barPasses: number;
}

type Numbers = ModelTierEventEvidence & Counts;

/** A cell that left its tier's share at a tier below its row's top: one `SHOWN_WORSE` entry, and one notification. */
export interface ShownWorseDecision {
  rowId: string;
  rowName: string;
  tier: ModelTierSize;
  /** The row's tiers, which stay as they are. */
  tiers: ModelTierMap;
  evidence: Numbers & { presumedTiers: ModelTierSize[] };
}

/** One of the job's own earlier decisions that has not been undone: what the waits of §4.5 count from. */
export interface TierHistoryEntry {
  rowId: string;
  kind: string;
  tier: ModelTierSize | null;
  at: Date;
}

/**
 * One decision about a row (§7.2), in the order the job writes them: its history entry and, where it has any, what it
 * writes on the row. `applied` is an applied change: the row's tiers and the tiers a person last set as they then
 * are, whether the row is benched by it, and the entry is the one Undo reverses. `trial` is the row's episode:
 * opened at a tier, or ended (null).
 */
export type TierDecision = {
  rowId: string;
  rowName: string;
  /** The tier added, removed, benched at, tried, or at which a change was skipped. */
  tier: ModelTierSize;
  tiersBefore: ModelTierMap;
  tiersAfter: ModelTierMap;
  applied?: { tiers: ModelTierMap; baseTiers: ModelTierMap | null; benched: boolean };
  trial?: { tier: ModelTierSize } | null;
} & (
  | { kind: 'PROMOTE' | 'DEMOTE' | 'BENCH' | 'TRIAL_OPENED'; evidence: Numbers }
  | { kind: 'TRIAL_FAILED' | 'TRIAL_NOT_PROVEN'; evidence: ModelTierEventEvidence }
  | { kind: 'SKIPPED_ENGINES_DISAGREE'; evidence: Numbers & { engines: Array<{ engine: string; runs: number; passes: number }> } }
);

export interface TierEvaluation {
  /** Each tier's eligible first runs a day. */
  eligibleFirstRuns: Record<ModelTierSize, number>;
  /** What was decided about the rows, in the order it is written: per row its episode's end, then its one change;
   *  then the episodes opened. */
  decisions: TierDecision[];
  /** The standing to store, by row, as the tiers are once the decisions are applied: every row that is judged, a row
   *  benched now, and a locked or benched row whose cells still held a place in a queue. */
  standings: Map<string, StoredStanding>;
  shownWorse: ShownWorseDecision[];
}

/** One cell as measured, before its place in the queue is known. */
interface Measured {
  row: ModelTierRow;
  state: CellState;
  /** Its settled own-tier samples, which the minimum and the queue read, and every settled sample it has at the tier. */
  own: Tally;
  counted: Tally;
  open: number;
  /** All the row's samples at the tier against the tier's bar, with what the comparison was made of. */
  comparison: Comparison | null;
  all: TierSample[];
  peers: TierSample[];
  peerStrata: Map<string, Tally>;
}

/** A row's open episode as measured: both arms, undecayed (§3.4), and how the trial rules read them. */
interface Episode {
  tier: ModelTierSize;
  startedAt: Date;
  tried: TierSample[];
  control: TierSample[];
  trial: Tally;
  controlArm: Tally;
  comparison: Comparison | null;
  /** Trial runs with no outcome yet. */
  pending: number;
  /** `promote` and `failed` as the rules say; else why the episode is over, or null while it goes on. */
  verdict: 'promote' | 'failed' | null;
  over: 'runs' | 'days' | 'unreached' | null;
}

/** The decisions after which a row is not tried at the tier named again for RETRY_TIER_AFTER_DAYS, and from which
 *  only later samples count for it there (§4.5). */
const ENDS_A_TIER = ['DEMOTE', 'TRIAL_FAILED', 'TRIAL_NOT_PROVEN'];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const sizesOf = (tiers: ModelTierMap) => MODEL_TIER_SIZES.filter((size) => tiers[size] !== undefined);

const sameTiers = (a: ModelTierMap, b: ModelTierMap) =>
  MODEL_TIER_SIZES.every((size) => a[size] === b[size]);

const settled = (samples: readonly TierSample[]) => samples.filter((sample) => sample.outcome !== 'pending');

const pendingRuns = (samples: readonly TierSample[]) =>
  samples.filter((sample) => sample.outcome === 'pending').reduce((sum, sample) => sum + sample.runs, 0);

export function evaluateTiers(input: {
  /** The table as it stands, by position. */
  rows: readonly ModelTierRow[];
  /** Each row's `standing` exactly as stored. */
  stored: ReadonlyMap<string, unknown>;
  evidence: TierEvidence;
  now: Date;
  /** The job's own decisions of the window that were not undone. */
  history?: readonly TierHistoryEntry[];
  /** The SubAgent ratings of the window, for the brake on the gate (§3.5). */
  ratings?: readonly RatingFact[];
  /** The trial runs each row's open episode has started, as dispatch counts them for its cap: every one, counted or
   *  not. Absent for a row: the ones the evidence holds. */
  trialRuns?: ReadonlyMap<string, number>;
  /** The Tier trials switch (§7.1). Off, no episode is opened: its draw is stopped, so it could only run out. An
   *  open one is still judged on the evidence it has. */
  tierTrials?: boolean;
}): TierEvaluation {
  const { rows, stored, evidence, now } = input;
  const samples = tierSamples(evidence.groups, (model, engine) => modelTierRowOf(model, rows, engine)?.id ?? null);
  const counted = eligibleFirstRunsByTier(evidence.groups);
  const eligibleFirstRuns = { S: 0, M: 0, L: 0, XL: 0 };
  for (const tier of MODEL_TIER_SIZES) eligibleFirstRuns[tier] = eligibleFirstRunsADay(counted[tier], evidence.evidenceDays ?? 0);

  const history = [...(input.history ?? [])];
  const braked = ratingsBrakedRows(input.ratings ?? []);
  const daysSince = (at: Date) => (now.getTime() - at.getTime()) / DAY_MS;
  /** A sample's start is known to the day, so one that may have started before `at` did not start since. */
  const startedSince = (sample: TierSample, at: Date | null) => at === null || sample.startedDaysAgo + 1 <= daysSince(at);
  /** When the job last decided one of `kinds` about the row (at `tier`, when one is named); null when it never did. */
  const lastOf = (rowId: string, kinds: readonly string[], tier?: ModelTierSize): Date | null => history
    .filter((entry) => entry.rowId === rowId && kinds.includes(entry.kind) && (tier === undefined || entry.tier === tier))
    .reduce<Date | null>((newest, entry) => (newest === null || entry.at > newest ? entry.at : newest), null);
  const within = (at: Date | null, days: number) => at !== null && daysSince(at) < days;

  const original = new Map(rows.map((row) => [row.id, row]));
  /** What the last evaluation stored of a cell the row held then; null for a tier it did not hold. */
  const previous = (rowId: string, tier: ModelTierSize): Record<string, unknown> | null => {
    const standing = stored.get(rowId);
    return isObject(standing) && isObject(standing[tier]) ? standing[tier] : null;
  };

  const atTier = new Map(MODEL_TIER_SIZES.map((tier) => {
    const all = samples.filter((sample) => sample.tier === tier);
    return [tier, { all, own: all.filter((sample) => sample.kind !== 'trial') }];
  }));
  const measure = (row: ModelTierRow, tier: ModelTierSize): Measured => {
    // Only first runs from after a person's change count for the row, and at a tier it lost, or was tried at and
    // not given, only those from after that (§4.5).
    const ended = lastOf(row.id, ENDS_A_TIER, tier);
    const since = row.evidenceSince && (!ended || row.evidenceSince > ended) ? row.evidenceSince : ended;
    // Its own-tier samples, and with them the trial samples that earned it the tier (§4.3).
    const all = atTier.get(tier)!.all.filter((sample) => sample.rowId === row.id && startedSince(sample, since));
    const strata = tallyByStratum(all);
    const own = totalOf(tallyByStratum(all.filter((sample) => sample.kind !== 'trial')));
    const peers = atTier.get(tier)!.own.filter((sample) => sample.rowId !== row.id);
    const peerStrata = tallyByStratum(peers);
    const comparison = standardise(strata, peerStrata);
    const held = sizesOf(row.tiers);
    return {
      row, own, counted: totalOf(strata), comparison, all, peers, peerStrata,
      state: cellState({ ownTierSamples: effectiveSize(own), comparison, onlyTierIsS: held.length === 1 && held[0] === 'S' }),
      open: pendingRuns(all.filter((sample) => sample.kind !== 'trial')),
    };
  };

  /** The row's episode: the trial runs since it opened and the runs no draw could take, which are its control (§4.1). */
  const episodeOf = (row: ModelTierRow, trial: NonNullable<ModelTierRow['trial']>): Episode => {
    const days = daysSince(trial.startedAt);
    const inEpisode = (sample: TierSample) => sample.tier === trial.tier && sample.startedDaysAgo <= Math.floor(days);
    const tried = samples.filter((sample) => sample.kind === 'trial' && sample.rowId === row.id && inEpisode(sample));
    const control = samples.filter((sample) => sample.controlOfRowId === row.id && inEpisode(sample));
    const arm = totalOf(tallyByStratum(tried, false));
    const controlArm = totalOf(tallyByStratum(control, false));
    const comparison = compareArms(arm, controlArm);
    const pending = pendingRuns(tried);
    const runs = input.trialRuns?.get(row.id) ?? arm.runs + pending;
    const verdict = trialVerdict({ samples: arm.runs, comparison, days });
    // Beyond the rules' own two ends: every trial run the episode may have is spent and settled, or the row could
    // not be reached (§6.3).
    const over = arm.runs >= TRIAL_MAX_SAMPLES || (runs >= TRIAL_MAX_SAMPLES && pending === 0) ? 'runs'
      : days >= TRIAL_MAX_DAYS ? 'days'
        : days >= TRIAL_REACHED_WITHIN_DAYS && runs < TRIAL_REACHED_MIN_RUNS ? 'unreached' : null;
    return {
      tier: trial.tier, startedAt: trial.startedAt, tried, control, trial: arm, controlArm, comparison, pending,
      verdict: verdict === 'promote' || verdict === 'failed' ? verdict : null, over,
    };
  };

  /** The numbers an entry rests on (§7.2): counts, never a task or an owner. `row` and `bar` are the settled samples
   *  the comparison counted on each side. */
  const numbers = (of: {
    comparison: Comparison; row: readonly TierSample[]; bar: readonly TierSample[]; z: number; from: Date; decayed: boolean;
  }): Numbers => {
    const { comparison } = of;
    const row = totalOf(tallyByStratum(of.row, of.decayed));
    const bar = totalOf(tallyByStratum(of.bar, of.decayed));
    const bounds = differenceBounds(comparison.row, comparison.bar, of.z);
    const split = new Map<string, { provider: string; engine: string; model: string; runs: number; passes: number }>();
    for (const sample of of.row) {
      const key = JSON.stringify([sample.provider, sample.engine, sample.model]);
      const part = split.get(key) ?? { provider: sample.provider, engine: sample.engine, model: sample.model ?? '', runs: 0, passes: 0 };
      part.runs += sample.runs;
      if (sample.outcome === 'pass') part.passes += sample.runs;
      split.set(key, part);
    }
    return {
      rowRuns: comparison.rowRuns,
      rowPasses: comparison.rowPasses,
      barRuns: comparison.barRuns,
      barPasses: comparison.barPasses,
      row: { ...comparison.row, passWeight: row.passWeight, weight: row.weight },
      bar: { ...comparison.bar, passWeight: bar.passWeight, weight: bar.weight },
      difference: bounds.difference,
      lower: bounds.lower,
      upper: bounds.upper,
      level: of.z === Z_ONE_SIDED_95 ? 0.95 : 0.90,
      margin: MARGIN,
      window: { from: of.from.toISOString(), to: now.toISOString(), decayed: of.decayed },
      owners: new Set([...of.row, ...of.bar].flatMap((sample) => sample.ownerIds)).size,
      strataUsed: comparison.strataUsed,
      strataLeftOut: comparison.strataLeftOut,
      split: [...split.values()],
      ruleVersion: TIER_EVIDENCE_RULE_VERSION,
    };
  };
  const windowStart = new Date(now.getTime() - EVIDENCE_WINDOW_DAYS * DAY_MS);
  /** A standardised comparison's numbers: the row's samples and the tier's other models', in the strata it used. */
  const againstTier = (comparison: Comparison, row: readonly TierSample[], peers: readonly TierSample[], z: number): Numbers => {
    const used = new Set(comparison.strataUsed);
    const compared = (side: readonly TierSample[]) => settled(side).filter((sample) => used.has(sample.stratum));
    return numbers({ comparison, row: compared(row), bar: compared(peers), z, from: windowStart, decayed: true });
  };
  /** An episode's numbers: both arms where they can be compared, else the counts there are. */
  const ofEpisode = (episode: Episode): ModelTierEventEvidence => (episode.comparison
    ? numbers({
      comparison: episode.comparison, row: settled(episode.tried), bar: settled(episode.control),
      z: Z_ONE_SIDED_90, from: episode.startedAt, decayed: false,
    })
    : {
      rowRuns: episode.trial.runs, rowPasses: episode.trial.passes,
      barRuns: episode.controlArm.runs, barPasses: episode.controlArm.passes,
      window: { from: episode.startedAt.toISOString(), to: now.toISOString(), decayed: false },
      ruleVersion: TIER_EVIDENCE_RULE_VERSION,
    });

  /** The row's settled samples by engine, the lowest pass rate first, and whether one of them contradicts `change`
   *  (§5): `against` compares one engine's samples with the bar the change was judged on. */
  const enginesOf = (
    change: 'demote' | 'promote', row: readonly TierSample[], against: (ofEngine: TierSample[]) => Comparison | null,
  ) => {
    const byEngine = new Map<string, TierSample[]>();
    for (const sample of settled(row)) byEngine.set(sample.engine, [...(byEngine.get(sample.engine) ?? []), sample]);
    const engines = [...byEngine].map(([engine, ofEngine]) => {
      const tally = totalOf(tallyByStratum(ofEngine, false));
      return { engine, runs: tally.runs, passes: tally.passes, contradicts: engineContradicts(change, against(ofEngine)) };
    }).sort((a, b) => a.passes / a.runs - b.passes / b.runs || a.engine.localeCompare(b.engine));
    return {
      disagree: engines.some((engine) => engine.contradicts),
      engines: engines.map(({ engine, runs, passes }) => ({ engine, runs, passes })),
    };
  };

  // ── §7.1, step 2: each row's episode, then bench, demote, promote and gate, with at most one change of the row ──
  const current = new Map(original);
  const decisions: TierDecision[] = [];
  const record = (decision: TierDecision) => {
    decisions.push(decision);
    history.push({ rowId: decision.rowId, kind: decision.kind, tier: decision.tier, at: now });
    const row = current.get(decision.rowId)!;
    current.set(row.id, {
      ...row,
      ...(decision.applied ? {
        tiers: decision.applied.tiers, baseTiers: decision.applied.baseTiers, benchedAt: decision.applied.benched ? now : row.benchedAt,
      } : {}),
      ...(decision.trial !== undefined ? { trial: decision.trial && { tier: decision.trial.tier, startedAt: now } } : {}),
    });
  };
  /** The tiers a person last set, once the row's are `tiers`: kept while they differ, and nothing once they do not. */
  const baseAfter = (row: ModelTierRow, tiers: ModelTierMap) => {
    const base = row.baseTiers ?? row.tiers;
    return sameTiers(base, tiers) ? null : base;
  };
  /** Cells and trials at which the engines check holds a change back, as `row id:tier`. */
  const skipped = new Set<string>();
  const skip = (row: ModelTierRow, tier: ModelTierSize, evidence: Numbers, engines: Array<{ engine: string; runs: number; passes: number }>) => {
    skipped.add(`${row.id}:${tier}`);
    // Told once, when the state begins (§7.5).
    if (previous(row.id, tier)?.skipped === true) return;
    record({
      rowId: row.id, rowName: row.name, kind: 'SKIPPED_ENGINES_DISAGREE', tier, tiersBefore: row.tiers, tiersAfter: row.tiers,
      evidence: { ...evidence, engines },
    });
  };
  const gates: Array<{ row: ModelTierRow; tier: ModelTierSize; lower: number; evidence: Numbers }> = [];

  for (const row of rows) {
    // A locked row is left alone and a benched one is not routed (§7.4, §4.6): no rule reads either.
    if (row.autoLocked || row.benchedAt) continue;
    const held = sizesOf(row.tiers);
    const top = held[held.length - 1];
    if (!top) continue;
    const subject = { rowId: row.id, rowName: row.name, tiersBefore: row.tiers };
    const personsWait = row.evidenceSince !== null && within(row.evidenceSince, PERSONS_CHANGE_WAIT_DAYS);

    // The episode: ended as failed or as not proven, ready to promote, or going on.
    let episode = row.trial ? episodeOf(row, row.trial) : null;
    let promotion: Episode | null = null;
    if (episode) {
      const { tier } = episode;
      let over = episode.over;
      if (episode.verdict === 'promote') {
        const { disagree, engines } = enginesOf('promote', episode.tried,
          (ofEngine) => compareArms(totalOf(tallyByStratum(ofEngine, false)), episode!.controlArm));
        if (disagree) skip(row, tier, ofEpisode(episode) as Numbers, engines);
        else {
          promotion = episode;
          over = null;
        }
      }
      if (episode.verdict === 'failed' || over) {
        record({
          ...subject, kind: episode.verdict === 'failed' ? 'TRIAL_FAILED' : 'TRIAL_NOT_PROVEN', tier, tiersAfter: row.tiers, trial: null,
          evidence: { ...ofEpisode(episode), ...(episode.verdict === 'failed' ? {} : { endedBy: over! }) },
        });
        episode = null;
      }
    }

    // Bench and Demote read all the row's samples at its top tier: the test that shows the cell worse (§6.7). When
    // the top tier has too few for the Demote test, they read the highest tier at which the row has enough (§12): a
    // row shown worse there loses its top tier all the same.
    const cell = measure(row, top);
    const readTier = held.length === 1 ? top : demoteReadsTier(held, (tier) => (tier === top ? cell : measure(row, tier)).comparison?.row.size ?? 0) ?? top;
    const read = readTier === top ? cell : measure(row, readTier);
    const promoted = lastOf(row.id, ['PROMOTE'], top);
    const gathered = promoted && effectiveSize(totalOf(tallyByStratum(
      cell.all.filter((sample) => sample.kind !== 'trial' && startedSince(sample, promoted)))));
    const waits = personsWait
      || within(lastOf(row.id, ['DEMOTE']), DEMOTE_AGAIN_AFTER_DAYS)
      // The own-tier samples a promotion must gather are the top tier's, which only a read there waits for.
      || (promoted !== null && (within(promoted, DEMOTE_PROMOTED_AFTER_DAYS) || (readTier === top && gathered! < DEMOTE_PROMOTED_MIN_SAMPLES)));
    let changed = false;
    if (read.state === 'worse' && !waits) {
      const evidence = {
        ...againstTier(read.comparison!, read.all, read.peers, Z_ONE_SIDED_95),
        ...(readTier === top ? {} : { readTier }),
      };
      const { disagree, engines } = enginesOf('demote', read.all.filter((sample) => read.comparison!.strataUsed.includes(sample.stratum)),
        (ofEngine) => standardise(tallyByStratum(ofEngine), read.peerStrata));
      if (disagree) skip(row, readTier, evidence, engines);
      else {
        const ended = episode ? { endedTrial: { tier: episode.tier, startedAt: episode.startedAt.toISOString() } } : {};
        if (held.length === 1 && top === 'S') {
          record({
            ...subject, kind: 'BENCH', tier: top, tiersAfter: row.tiers, evidence: { ...evidence, ...ended },
            applied: { tiers: row.tiers, baseTiers: baseAfter(row, row.tiers), benched: true }, trial: null,
          });
        } else {
          // One tier per change: the top goes. A row that serves only this tier is given the one below, so the
          // model moves down instead of disappearing (§4.6).
          const below = MODEL_TIER_SIZES[MODEL_TIER_SIZES.indexOf(top) - 1];
          const tiers: ModelTierMap = held.length === 1
            ? { [below]: OWNER_TIER_EFFORT[below] }
            : Object.fromEntries(held.slice(0, -1).map((size) => [size, row.tiers[size]!]));
          record({
            ...subject, kind: 'DEMOTE', tier: top, tiersAfter: tiers, evidence: { ...evidence, ...ended },
            applied: { tiers, baseTiers: baseAfter(row, tiers), benched: false }, trial: null,
          });
        }
        changed = true;
      }
    }

    if (!changed && promotion) {
      const tiers = { ...row.tiers, [promotion.tier]: promotionEffort(row, promotion.tier) };
      record({
        ...subject, kind: 'PROMOTE', tier: promotion.tier, tiersAfter: tiers, evidence: ofEpisode(promotion) as Numbers,
        applied: { tiers, baseTiers: baseAfter(row, tiers), benched: false }, trial: null,
      });
      changed = true;
    }

    // Gate: the row's own-tier samples at its top tier show it no worse, so it may be tried one tier up.
    const above = MODEL_TIER_SIZES[MODEL_TIER_SIZES.indexOf(top) + 1];
    if (!changed && !episode && above && input.tierTrials !== false) {
      const own = cell.all.filter((sample) => sample.kind !== 'trial');
      const comparison = standardise(tallyByStratum(own), cell.peerStrata);
      const coolingDown = personsWait
        || within(lastOf(row.id, ['PROMOTE']), PROMOTE_AGAIN_AFTER_DAYS)
        || within(lastOf(row.id, ENDS_A_TIER, above), RETRY_TIER_AFTER_DAYS);
      if (gateOpens({ comparison, topTier: top, ratingsBrake: braked.has(row.id), coolingDown })) {
        gates.push({
          row, tier: above,
          lower: differenceBounds(comparison!.row, comparison!.bar, Z_ONE_SIDED_90).lower,
          evidence: againstTier(comparison!, own, cell.peers, Z_ONE_SIDED_90),
        });
      }
    }
  }

  // ── step 3: one row per tier at a time (§6.3): where no episode is open, the row furthest past the gate ──
  const judged = () => [...current.values()].filter((row) => !row.autoLocked && !row.benchedAt);
  for (const tier of MODEL_TIER_SIZES) {
    if (judged().some((row) => row.trial?.tier === tier)) continue;
    const [first] = gates.filter((gate) => gate.tier === tier)
      .sort((a, b) => b.lower - a.lower || a.row.position - b.row.position);
    if (!first) continue;
    record({
      rowId: first.row.id, rowName: first.row.name, kind: 'TRIAL_OPENED', tier, tiersBefore: first.row.tiers, tiersAfter: first.row.tiers,
      evidence: first.evidence, trial: { tier },
    });
  }

  // ── step 4: every cell's standing as the tiers now are, and each explored tier's queue ──
  const standings = new Map<string, StoredStanding>(judged().map((row) => [row.id, {}]));
  const measured = new Map<string, Measured>();
  /** A cell's counts, with the date its state began: the stored one while the state goes on at a tier the row held. */
  const cellOf = (cell: Measured, tier: ModelTierSize): StoredCellStanding => {
    const before = original.get(cell.row.id)!.tiers[tier] !== undefined ? previous(cell.row.id, tier) : null;
    const rate = rateOf(cell.own);
    return {
      state: cell.state,
      since: before?.state === cell.state && typeof before.since === 'string' ? before.since : now.toISOString(),
      queue: null,
      passes: cell.counted.passes,
      samples: cell.counted.runs,
      effectivePasses: rate.rate * rate.size,
      effectiveSamples: rate.size,
      open: cell.open,
      ...(cell.comparison ? { bar: { passes: cell.comparison.barPasses, samples: cell.comparison.barRuns } } : {}),
    };
  };

  for (const tier of MODEL_TIER_SIZES) {
    const cells = judged().filter((row) => row.tiers[tier] !== undefined).map((row) => measure(row, tier));
    const written = new Map(cells.map((cell) => [cell.row.id, cellOf(cell, tier)]));
    const queue = tierIsExplored(eligibleFirstRuns[tier])
      ? explorationQueue(cells.map((cell) => ({
        rowId: cell.row.id, position: cell.row.position, state: cell.state, since: new Date(written.get(cell.row.id)!.since),
        own: cell.own, open: cell.open,
      })), now)
      : [];
    // The tier's exploration runs of the last UNREACHED_AFTER_DAYS days, by the row explored.
    const explored = new Set(evidence.groups
      .filter((group) => group.trialArm === 'explore' && group.trialRowId !== null && group.level === tier
        && group.startedDaysAgo < UNREACHED_AFTER_DAYS)
      .map((group) => group.trialRowId));
    for (const cell of cells) {
      const index = queue.findIndex((entry) => entry.rowId === cell.row.id);
      const place = index < 0 ? null : index + 1;
      const before = previous(cell.row.id, tier);
      const headSince = place !== 1 ? null
        : before?.queue === 1 && typeof before.headSince === 'string' ? before.headSince : now.toISOString();
      const unreached = headSince !== null
        && now.getTime() - new Date(headSince).getTime() >= UNREACHED_AFTER_DAYS * DAY_MS
        && !explored.has(cell.row.id) && explored.size > 0;
      standings.get(cell.row.id)![tier] = {
        ...written.get(cell.row.id)!,
        queue: place,
        // The part of the queue the place is in, which dispatch reads for whose key may pay (§6.8).
        ...(index < 0 ? {} : { part: queue[index].part }),
        ...(headSince !== null ? { headSince } : {}),
        ...(unreached ? { unreached: true } : {}),
        ...(skipped.has(`${cell.row.id}:${tier}`) ? { skipped: true } : {}),
      };
      measured.set(`${cell.row.id}:${tier}`, cell);
    }
  }

  // An open trial: the runs it has had at the tier tried, and its control arm's (§7.2).
  for (const row of judged()) {
    if (!row.trial) continue;
    const episode = episodeOf(row, row.trial);
    standings.get(row.id)![row.trial.tier] = {
      state: 'below',
      since: row.trial.startedAt.toISOString(),
      queue: null,
      passes: episode.trial.passes,
      samples: episode.trial.runs,
      effectivePasses: episode.trial.passes,
      effectiveSamples: episode.trial.runs,
      open: episode.pending,
      ...(episode.controlArm.runs > 0 ? { bar: { passes: episode.controlArm.passes, samples: episode.controlArm.runs } } : {}),
      ...(skipped.has(`${row.id}:${row.trial.tier}`) ? { skipped: true } : {}),
    };
  }

  // A row benched now leaves the counts it was benched on, which routing gives as its reason (§4.6).
  for (const decision of decisions) {
    if (decision.kind !== 'BENCH') continue;
    const row = current.get(decision.rowId)!;
    standings.set(row.id, Object.fromEntries(sizesOf(row.tiers).map((tier) => [tier, cellOf(measure(row, tier), tier)])));
  }

  // Shown worse at a tier the rules cannot remove (§6.10): only a row's top tier moves, so the admins are told, once,
  // when the state begins. At the top tier the Demote or Bench rule acts on the same samples.
  const shownWorseNow: ShownWorseDecision[] = [];
  for (const row of judged()) {
    const standing = standings.get(row.id)!;
    const held = sizesOf(row.tiers);
    for (const tier of held.slice(0, -1)) {
      const cell = measured.get(`${row.id}:${tier}`)!;
      if (cell.state !== 'worse' || previous(row.id, tier)?.state === 'worse') continue;
      // The higher tiers at which routing ranks the row last on this cell's account, as routing itself reads it.
      const presumedTiers = held.slice(held.indexOf(tier) + 1)
        .filter((higher) => shownWorse({ ...row, standing }, higher)?.tier === tier);
      shownWorseNow.push({
        rowId: row.id, rowName: row.name, tier, tiers: row.tiers,
        evidence: { ...againstTier(cell.comparison!, cell.all, cell.peers, Z_ONE_SIDED_95), presumedTiers },
      });
    }
  }

  // A locked or benched row keeps the counts the job last found, and no place in a queue (§6.8). The entry of a trial
  // that ended with the lock goes: it is at a tier the row does not hold.
  for (const row of rows) {
    const standing = stored.get(row.id);
    if (standings.has(row.id) || !isObject(standing)) continue;
    const left: Record<string, unknown> = {};
    let changed = false;
    for (const [tier, cell] of Object.entries(standing)) {
      if (row.tiers[tier as ModelTierSize] === undefined) {
        changed = true;
      } else if (isObject(cell) && (cell.queue != null || ['part', 'headSince', 'unreached', 'skipped'].some((key) => key in cell))) {
        const { part: _part, headSince: _headSince, unreached: _unreached, skipped: _skipped, ...kept } = cell;
        left[tier] = { ...kept, queue: null };
        changed = true;
      } else {
        left[tier] = cell;
      }
    }
    if (changed) standings.set(row.id, left as StoredStanding);
  }

  return { eligibleFirstRuns, decisions, standings, shownWorse: shownWorseNow };
}
