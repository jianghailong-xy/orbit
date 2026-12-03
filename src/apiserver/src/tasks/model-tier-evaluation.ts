import type { ModelTierEventEvidence } from '@orbit/shared';
import { modelTierRowOf, shownWorse } from './model-routing';
import {
  EVIDENCE_WINDOW_DAYS,
  MARGIN,
  TIER_EVIDENCE_RULE_VERSION,
  Z_ONE_SIDED_95,
  addTally,
  cellState,
  differenceBounds,
  effectiveSize,
  eligibleFirstRunsADay,
  eligibleFirstRunsByTier,
  emptyTally,
  explorationQueue,
  rateOf,
  standardise,
  tallyByStratum,
  tierIsExplored,
  tierSamples,
  totalOf,
  type CellState,
  type Comparison,
  type Tally,
  type TierSample,
} from './model-tier-evidence';
import type { TierEvidence } from './model-tier-evidence-query';
import { MODEL_TIER_SIZES, type ModelTierCellStanding, type ModelTierMap, type ModelTierRow, type ModelTierSize } from './model-tier-table';

/**
 * What one evaluation of the adaptive tiers finds (docs/model-tier-adaptive-design.md §7.1, steps 1 and 4; §6.7,
 * §6.8): each tier's eligible first runs a day, every cell's standing, each explored tier's queue, and the cells that
 * are newly shown worse at a tier the rules cannot remove. A pure function of the table, the standings it stored last
 * time and the evidence: the daily job (providers/model-tier-job.ts) reads those under the table's write lock and
 * writes what this returns.
 *
 * It measures and moves no tier: episodes, the gate, promotion, demotion and the bench are the job's deciding half.
 */

const DAY_MS = 86_400_000;

/** A cell that headed its tier's queue this many days with no exploration run, while cells behind it got some, is one
 *  no task reaches (§6.8). */
export const UNREACHED_AFTER_DAYS = 14;

/**
 * A cell as the job stores it: what routing and the page read, and since when it heads its tier's queue, which only
 * the next evaluation reads. `passes` and `samples` count every first run the row has at the tier, which is what it
 * is compared on; the two effective figures are its own-tier samples, which the minimum reads. They differ only for a
 * tier a trial earned, while that trial's samples are in the window (§4.3).
 */
export interface StoredCellStanding extends ModelTierCellStanding {
  headSince?: string;
}

export type StoredStanding = Partial<Record<ModelTierSize, StoredCellStanding>>;

/** A cell that left its tier's share at a tier below its row's top: one `SHOWN_WORSE` entry, and one notification. */
export interface ShownWorseDecision {
  rowId: string;
  rowName: string;
  tier: ModelTierSize;
  /** The row's tiers, which stay as they are. */
  tiers: ModelTierMap;
  evidence: ModelTierEventEvidence & {
    rowRuns: number;
    rowPasses: number;
    barRuns: number;
    barPasses: number;
    presumedTiers: ModelTierSize[];
  };
}

export interface TierEvaluation {
  /** Each tier's eligible first runs a day. */
  eligibleFirstRuns: Record<ModelTierSize, number>;
  /** The standing to store, by row: every row that is judged, and a locked or benched row whose cells still held a
   *  place in a queue. */
  standings: Map<string, StoredStanding>;
  shownWorse: ShownWorseDecision[];
}

/** One cell as measured, before its place in the queue is known. */
interface Measured {
  row: ModelTierRow;
  state: CellState;
  since: string;
  /** Its settled own-tier samples, which the minimum and the queue read, and every settled sample it has at the tier. */
  own: Tally;
  counted: Tally;
  open: number;
  /** All the row's samples at the tier against the tier's bar, with what the comparison was made of. */
  comparison: Comparison | null;
  all: TierSample[];
  peers: TierSample[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const sizesOf = (tiers: ModelTierMap) => MODEL_TIER_SIZES.filter((size) => tiers[size] !== undefined);

export function evaluateTiers(input: {
  /** The table as it stands, by position. */
  rows: readonly ModelTierRow[];
  /** Each row's `standing` exactly as stored. */
  stored: ReadonlyMap<string, unknown>;
  evidence: TierEvidence;
  now: Date;
}): TierEvaluation {
  const { rows, stored, evidence, now } = input;
  const samples = tierSamples(evidence.groups, (model, engine) => modelTierRowOf(model, rows, engine)?.id ?? null);
  const counted = eligibleFirstRunsByTier(evidence.groups);
  const eligibleFirstRuns = { S: 0, M: 0, L: 0, XL: 0 };
  for (const tier of MODEL_TIER_SIZES) eligibleFirstRuns[tier] = eligibleFirstRunsADay(counted[tier], evidence.evidenceDays ?? 0);

  // A locked row is left alone and a benched one is not routed (§7.4, §4.6): neither has cells to judge.
  const judged = rows.filter((row) => !row.autoLocked && !row.benchedAt);
  const previous = (row: ModelTierRow, tier: ModelTierSize): Record<string, unknown> | null => {
    const standing = stored.get(row.id);
    return isObject(standing) && isObject(standing[tier]) ? standing[tier] : null;
  };
  const standings = new Map<string, StoredStanding>(judged.map((row) => [row.id, {}]));
  const measured = new Map<string, Measured>();

  for (const tier of MODEL_TIER_SIZES) {
    const atTier = samples.filter((sample) => sample.tier === tier);
    const ownTier = atTier.filter((sample) => sample.kind !== 'trial');
    const cells = judged.filter((row) => row.tiers[tier] !== undefined).map((row): Measured => {
      // Only first runs from after a person's change count for the row (§4.5). A sample's start is known to the
      // day, so one that may have started before the change is left out.
      const sinceDays = row.evidenceSince ? (now.getTime() - row.evidenceSince.getTime()) / DAY_MS : null;
      const counts = (sample: TierSample) =>
        sample.rowId === row.id && (sinceDays === null || sample.startedDaysAgo + 1 <= sinceDays);
      // Its own-tier samples, and with them the trial samples that earned it the tier (§4.3).
      const all = atTier.filter(counts);
      const own = totalOf(tallyByStratum(all.filter((sample) => sample.kind !== 'trial')));
      const strata = tallyByStratum(all);
      const peers = ownTier.filter((sample) => sample.rowId !== row.id);
      const comparison = standardise(strata, tallyByStratum(peers));
      const held = sizesOf(row.tiers);
      const state = cellState({
        ownTierSamples: effectiveSize(own), comparison, onlyTierIsS: held.length === 1 && held[0] === 'S',
      });
      const before = previous(row, tier);
      return {
        row, state, own, counted: totalOf(strata), comparison, all, peers,
        since: before?.state === state && typeof before.since === 'string' ? before.since : now.toISOString(),
        open: all.filter((sample) => sample.kind !== 'trial' && sample.outcome === 'pending')
          .reduce((sum, sample) => sum + sample.runs, 0),
      };
    });

    const queue = tierIsExplored(eligibleFirstRuns[tier])
      ? explorationQueue(cells.map((cell) => ({
        rowId: cell.row.id, position: cell.row.position, state: cell.state, since: new Date(cell.since), own: cell.own, open: cell.open,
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
      const before = previous(cell.row, tier);
      const headSince = place !== 1 ? null
        : before?.queue === 1 && typeof before.headSince === 'string' ? before.headSince : now.toISOString();
      const unreached = headSince !== null
        && now.getTime() - new Date(headSince).getTime() >= UNREACHED_AFTER_DAYS * DAY_MS
        && !explored.has(cell.row.id) && explored.size > 0;
      const rate = rateOf(cell.own);
      standings.get(cell.row.id)![tier] = {
        state: cell.state,
        since: cell.since,
        queue: place,
        // The part of the queue the place is in, which dispatch reads for whose key may pay (§6.8).
        ...(index < 0 ? {} : { part: queue[index].part }),
        passes: cell.counted.passes,
        samples: cell.counted.runs,
        effectivePasses: rate.rate * rate.size,
        effectiveSamples: rate.size,
        open: cell.open,
        ...(cell.comparison ? { bar: { passes: cell.comparison.barPasses, samples: cell.comparison.barRuns } } : {}),
        ...(headSince !== null ? { headSince } : {}),
        ...(unreached ? { unreached: true } : {}),
      };
      measured.set(`${cell.row.id}:${tier}`, cell);
    }
  }

  // Shown worse at a tier the rules cannot remove (§6.10): only a row's top tier moves, so the admins are told, once,
  // when the state begins. At the top tier the Demote or Bench rule acts on the same samples.
  const shownWorseNow: ShownWorseDecision[] = [];
  for (const row of judged) {
    const standing = standings.get(row.id)!;
    const held = sizesOf(row.tiers);
    for (const tier of held.slice(0, -1)) {
      const cell = measured.get(`${row.id}:${tier}`)!;
      if (cell.state !== 'worse' || previous(row, tier)?.state === 'worse') continue;
      // The higher tiers at which routing ranks the row last on this cell's account, as routing itself reads it.
      const presumedTiers = held.slice(held.indexOf(tier) + 1)
        .filter((higher) => shownWorse({ ...row, standing }, higher)?.tier === tier);
      shownWorseNow.push({
        rowId: row.id, rowName: row.name, tier, tiers: row.tiers, evidence: evidenceOf(cell, now, presumedTiers),
      });
    }
  }

  // A locked or benched row keeps the counts the job last found, and no place in a queue (§6.8).
  for (const row of rows) {
    const standing = stored.get(row.id);
    if (standings.has(row.id) || !isObject(standing)) continue;
    const left: Record<string, unknown> = {};
    let changed = false;
    for (const [tier, cell] of Object.entries(standing)) {
      if (isObject(cell) && (cell.queue != null || 'part' in cell || 'headSince' in cell || 'unreached' in cell)) {
        const { part: _part, headSince: _headSince, unreached: _unreached, ...kept } = cell;
        left[tier] = { ...kept, queue: null };
        changed = true;
      } else {
        left[tier] = cell;
      }
    }
    if (changed) standings.set(row.id, left as StoredStanding);
  }

  return { eligibleFirstRuns, standings, shownWorse: shownWorseNow };
}

/** The numbers a cell shown worse rests on (§7.2): counts, never a task or an owner. */
function evidenceOf(cell: Measured, now: Date, presumedTiers: ModelTierSize[]): ShownWorseDecision['evidence'] {
  const comparison = cell.comparison!;
  const used = new Set(comparison.strataUsed);
  const compared = (samples: readonly TierSample[]) =>
    samples.filter((sample) => sample.outcome !== 'pending' && used.has(sample.stratum));
  const weighed = (samples: readonly TierSample[]) => {
    const total = emptyTally();
    for (const [stratum, tally] of tallyByStratum(samples)) if (used.has(stratum)) addTally(total, tally);
    return total;
  };
  const row = weighed(cell.all);
  const bar = weighed(cell.peers);
  const bounds = differenceBounds(comparison.row, comparison.bar, Z_ONE_SIDED_95);
  const split = new Map<string, { provider: string; engine: string; model: string; runs: number; passes: number }>();
  for (const sample of compared(cell.all)) {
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
    level: 0.95,
    margin: MARGIN,
    window: { from: new Date(now.getTime() - EVIDENCE_WINDOW_DAYS * DAY_MS).toISOString(), to: now.toISOString(), decayed: true },
    owners: new Set([...compared(cell.all), ...compared(cell.peers)].flatMap((sample) => sample.ownerIds)).size,
    strataUsed: comparison.strataUsed,
    strataLeftOut: comparison.strataLeftOut,
    split: [...split.values()],
    ruleVersion: TIER_EVIDENCE_RULE_VERSION,
    presumedTiers,
  };
}
