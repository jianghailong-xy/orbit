import type {
  ModelTierAdaptiveState, ModelTierCellStanding, ModelTierEvent, ModelTierEventEvidence, ModelTierEventKind,
  ModelTierTableRow, SubagentSize,
} from '@orbit/shared';

/**
 * What Admin → Model tiers says about the adaptive tiers (docs/mocks/model-tier-adaptive, parts 1-5): each cell's
 * standing, each row's marks, each tier's line and each history entry, read from what GET /admin/model-tiers and a
 * row's history answer. Pure: no React, no requests. Every number a sentence names is the server's; one it did not
 * send is left out of the sentence, never guessed.
 */

export const SIZES: SubagentSize[] = ['S', 'M', 'L', 'XL'];
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
/** What a size asks for when a person first ticks it, and what a promotion writes (the design's OWNER_TIER_EFFORT). */
export const DEFAULT_EFFORT: Record<SubagentSize, string> = { S: 'low', M: 'medium', L: 'high', XL: 'max' };

/** docs/model-tier-adaptive-design.md §4.3, §4.5 and §6.7. */
export const CELL_MIN_SAMPLES = 20;
const DEMOTE_MIN_SAMPLES = 15;
const PROMOTE_MIN_SAMPLES = 30;
const TRIAL_MAX_SAMPLES = 50;
const TRIAL_MAX_DAYS = 60;
/** §6.3: an episode with fewer than this many trial runs in its first days ends as not proven. */
const TRIAL_REACHED_MIN_RUNS = 5;
const TRIAL_REACHED_WITHIN_DAYS = 14;
const UNREACHED_DAYS = 14;
const DAY_MS = 86_400_000;

/** "Nov 21": a stored day or instant, read in UTC as the server writes it. */
export const dayText = (value: string): string =>
  new Date(value.length === 10 ? `${value}T00:00:00Z` : value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

const laterDay = (value: string, days: number): string => dayText(new Date(Date.parse(value) + days * DAY_MS).toISOString());

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "6 hours ago". */
export function timeAgo(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return 'just now';
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`;
  if (minutes < 60 * 24) return `${plural(Math.floor(minutes / 60), 'hour')} ago`;
  return `${plural(Math.floor(minutes / (60 * 24)), 'day')} ago`;
}

export function checkedText(adaptive: ModelTierAdaptiveState, now: number): string {
  return `Checked once a day · ${adaptive.lastEvaluatedAt ? `last checked ${timeAgo(adaptive.lastEvaluatedAt, now)}` : 'not checked yet'}`;
}

const ordinal = (n: number): string => {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${teen ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
};

const percent = (passes: number, runs: number): string => `${Math.round((100 * passes) / runs)} %`;

/** "S, M and L". */
export function listText(items: readonly string[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

export const sizesOf = (tiers: Partial<Record<SubagentSize, string>>): SubagentSize[] => SIZES.filter((size) => tiers[size] !== undefined);

const evidenceOf = (event: ModelTierEvent | null | undefined): ModelTierEventEvidence => (event?.evidence ?? {}) as ModelTierEventEvidence;

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** The row's raw passes and runs of an entry, or null when it holds none. */
function rowCounts(event: ModelTierEvent | null | undefined): { passes: number; runs: number } | null {
  const { rowPasses, rowRuns } = evidenceOf(event);
  return isNumber(rowPasses) && isNumber(rowRuns) && rowRuns > 0 ? { passes: rowPasses, runs: rowRuns } : null;
}

function barCounts(event: ModelTierEvent): { passes: number; runs: number } | null {
  const { barPasses, barRuns } = evidenceOf(event);
  return isNumber(barPasses) && isNumber(barRuns) && barRuns > 0 ? { passes: barPasses, runs: barRuns } : null;
}

// ───────────────────────── cells ─────────────────────────

export interface CellStandingView {
  tone: 'plain' | 'share' | 'worse' | 'unreached';
  glyph: 'share' | 'worse' | 'unreached' | null;
  /** Under the effort in the table. */
  short: string;
  /** The cell's line in the opened row, and its tooltip. */
  say: string;
  more: string;
}

export interface CellView {
  effort: string | null;
  /** A tier the job added or removed, or the one a trial is running at. */
  flag: 'added' | 'removed' | 'trial' | null;
  standing: CellStandingView | null;
}

/** Whether a row's cells carry counts: not with Adaptive tiers off, and not for a locked or benched row. */
export const judged = (row: ModelTierTableRow, adaptive: ModelTierAdaptiveState): boolean =>
  adaptive.enabled && !row.autoLocked && !row.benchedAt;

export const tierExplored = (adaptive: ModelTierAdaptiveState, size: SubagentSize): boolean | null => {
  const runs = adaptive.eligibleFirstRuns?.[size];
  return runs === undefined ? null : runs >= adaptive.exploredFromRunsADay;
};

const runsADay = (runs: number): string => `${Math.round(runs * 10) / 10} eligible first runs a day`;

/** The effort a promotion would write at `size`: the size's own, never lower than the row's at its current top. */
function trialEffort(row: ModelTierTableRow, size: SubagentSize): string {
  const held = sizesOf(row.tiers);
  const top = held.length ? row.tiers[held[held.length - 1]]! : DEFAULT_EFFORT[size];
  return EFFORTS.indexOf(top) > EFFORTS.indexOf(DEFAULT_EFFORT[size]) ? top : DEFAULT_EFFORT[size];
}

/** The lowest tier below `size` the row is shown worse at. */
function worseBelow(row: ModelTierTableRow, size: SubagentSize): SubagentSize | null {
  return SIZES.slice(0, SIZES.indexOf(size)).find((below) => row.tiers[below] && row.standing?.[below]?.state === 'worse') ?? null;
}

/** Whether a cell with too few runs of its own ranks last because a lower one is shown worse (§6.10). */
const presumedWorse = (row: ModelTierTableRow, size: SubagentSize, cell: ModelTierCellStanding): SubagentSize | null =>
  cell.state === 'below' && cell.effectiveSamples < DEMOTE_MIN_SAMPLES ? worseBelow(row, size) : null;

function againstText(size: SubagentSize, cell: ModelTierCellStanding): string | null {
  const bar = cell.bar;
  return bar && bar.samples > 0 ? `against ${percent(bar.passes, bar.samples)} for the other tier ${size} models (${bar.passes} of ${bar.samples})` : null;
}

function standingView(
  rows: readonly ModelTierTableRow[],
  row: ModelTierTableRow,
  size: SubagentSize,
  adaptive: ModelTierAdaptiveState,
): CellStandingView {
  const cell = row.standing?.[size];
  if (!cell) return { tone: 'plain', glyph: null, short: 'Not judged yet', say: 'Not judged yet', more: 'The first check runs within a day of deployment' };
  const since = cell.since ? `since ${dayText(cell.since)}` : null;
  const open = cell.open > 0 ? `${plural(cell.open, 'run')} still open` : null;
  const inQueue = rows.filter((other) => judged(other, adaptive) && other.standing?.[size]?.queue != null).length;
  const queue = cell.queue == null ? null
    : `${ordinal(cell.queue)}${cell.queue > 1 && cell.queue === inQueue ? ` of ${inQueue}` : ''} in tier ${size}’s queue`;
  const join = (...parts: Array<string | null>) => parts.filter(Boolean).join(' · ');
  if (cell.state === 'worse') {
    return {
      tone: 'worse', glyph: 'worse', short: `${cell.passes} of ${cell.samples}`,
      say: `Below the other tier ${size} models: ${cell.passes} of ${cell.samples} first runs passed`,
      more: join(againstText(size, cell), 'not in the queue', since),
    };
  }
  if (cell.state === 'share') {
    return {
      tone: 'share', glyph: 'share', short: `${cell.passes} of ${cell.samples}`,
      say: `Holds its own: ${cell.passes} of ${cell.samples} first runs passed`,
      more: join(againstText(size, cell), since && `in the share ${since}`, open, queue),
    };
  }
  // Below the minimum: progress toward it is the effective size, which old runs count for less in.
  const counted = Math.floor(cell.effectiveSamples + 1e-9);
  const say = `${counted} of the ${CELL_MIN_SAMPLES} first runs it needs`;
  const short = `${counted} of ${CELL_MIN_SAMPLES}`;
  const lower = presumedWorse(row, size, cell);
  if (lower) {
    return { tone: 'worse', glyph: null, short: `${short} · last`, say, more: `Ranks last at ${size} because it is below the others at ${lower}` };
  }
  if (cell.unreached) {
    return {
      tone: 'unreached', glyph: 'unreached', short: 'Not reached',
      say: `No eligible task could run on it in ${UNREACHED_DAYS} days`,
      more: `${say} · no runner with eligible work offers it at ${size}`,
    };
  }
  if (tierExplored(adaptive, size) === false) {
    return { tone: 'plain', glyph: null, short, say, more: `Tier ${size}: ${runsADay(adaptive.eligibleFirstRuns![size]!)}; not explored below ${adaptive.exploredFromRunsADay}` };
  }
  const passed = counted === cell.samples ? `${cell.passes} passed` : `${cell.passes} of ${cell.samples} passed`;
  return { tone: 'plain', glyph: null, short, say, more: join(passed, open, queue, since) };
}

export function cellView(
  rows: readonly ModelTierTableRow[],
  row: ModelTierTableRow,
  size: SubagentSize,
  adaptive: ModelTierAdaptiveState,
): CellView {
  const effort = row.tiers[size];
  if (effort) {
    return {
      effort,
      flag: row.baseTiers && !row.baseTiers[size] ? 'added' : null,
      standing: judged(row, adaptive) ? standingView(rows, row, size, adaptive) : null,
    };
  }
  if (adaptive.enabled && row.trial?.tier === size) return { effort: trialEffort(row, size), flag: 'trial', standing: null };
  const removed = row.baseTiers?.[size];
  return removed ? { effort: removed, flag: 'removed', standing: null } : { effort: null, flag: null, standing: null };
}

// ───────────────────────── row lines ─────────────────────────

export interface TierMark {
  size: SubagentSize;
  kind: 'added' | 'removed';
  /** The change that did it. */
  event: ModelTierEvent;
}

/** The tiers on which a row differs from the ones a person last set. */
export function changedSizes(row: ModelTierTableRow): SubagentSize[] {
  const base = row.baseTiers;
  return base ? SIZES.filter((size) => !base[size] !== !row.tiers[size]) : [];
}

/** Whether naming every mark of the row takes its history: a change older than the newest is still in effect. */
export const needsHistory = (row: ModelTierTableRow): boolean => changedSizes(row).some((size) => size !== row.adjustment?.tier);

/** The marks of the automatic changes still in effect on a row, newest first. */
export function tierMarks(row: ModelTierTableRow, history: readonly ModelTierEvent[]): TierMark[] {
  return changedSizes(row).flatMap((size) => {
    const event = row.adjustment?.tier === size && row.adjustment.kind !== 'BENCH' ? row.adjustment
      : history.find((entry) => entry.tier === size && !entry.undoneAt && (entry.kind === 'PROMOTE' || entry.kind === 'DEMOTE'));
    return event ? [{ size, kind: row.tiers[size] ? 'added' as const : 'removed' as const, event }] : [];
  }).sort((a, b) => Date.parse(b.event.createdAt) - Date.parse(a.event.createdAt));
}

export function markText(mark: TierMark): string {
  const counts = rowCounts(mark.event);
  const tail = counts ? `, ${counts.passes} of ${counts.runs}` : '';
  return mark.kind === 'added' ? `by performance${tail}` : `removed by performance${tail}`;
}

export function lockedText(row: ModelTierTableRow, meId: string | undefined, now: number): string {
  const lock = row.lock;
  if (!lock) return 'Orbit neither tries nor moves it.';
  const who = lock.actorId && lock.actorId === meId ? 'you' : actorText(lock);
  const when = now - Date.parse(lock.createdAt) < 60_000 ? 'just now' : `on ${dayText(lock.createdAt)}`;
  return `Locked by ${who} ${when}. Orbit neither tries nor moves it.`;
}

export function benchedText(row: ModelTierTableRow): string {
  const counts = row.adjustment?.kind === 'BENCH' ? rowCounts(row.adjustment) : null;
  const passed = counts ? `${counts.passes} of ${counts.runs} first runs passed · ` : '';
  return `${passed}${dayText(row.benchedAt!)}. Can still be chosen by name.`;
}

export function trialText(row: ModelTierTableRow): { badge: string; note: string } {
  const { tier, startedAt } = row.trial!;
  const cell = row.standing?.[tier];
  const needed = `${PROMOTE_MIN_SAMPLES} to ${TRIAL_MAX_SAMPLES}`;
  const window = `opened ${dayText(startedAt)}, ends by ${laterDay(startedAt, TRIAL_MAX_DAYS)}`;
  return cell
    ? { badge: `Tried at tier ${tier}: ${plural(cell.samples, 'run')}, ${needed} needed`, note: `${cell.passes} passed so far · ${window}` }
    : { badge: `Tried at tier ${tier}: ${needed} runs needed`, note: window };
}

/** One line for each tier the row is shown worse at. */
export function worseLines(row: ModelTierTableRow): Array<{ size: SubagentSize; badge: string; note: string }> {
  const held = sizesOf(row.tiers);
  return held.flatMap((size) => {
    const cell = row.standing?.[size];
    if (cell?.state !== 'worse') return [];
    const last = held.filter((other) => {
      if (other === size) return true;
      const higher = row.standing?.[other];
      return SIZES.indexOf(other) > SIZES.indexOf(size) && !!higher && presumedWorse(row, other, higher) === size;
    });
    const top = held[held.length - 1] === size;
    return [{
      size,
      badge: `Below the other tier ${size} models: ${cell.passes} of ${cell.samples} first runs passed`,
      note: `Ranks last at ${listText(last)}.${top ? '' : ' Only a model’s top tier is changed automatically.'}`,
    }];
  });
}

// ───────────────────────── tier lines and switches ─────────────────────────

export function tierLine(
  size: SubagentSize,
  rows: readonly ModelTierTableRow[],
  adaptive: ModelTierAdaptiveState,
): { head: string; trial: string; out: boolean } {
  const runs = adaptive.eligibleFirstRuns?.[size];
  const explored = tierExplored(adaptive, size);
  const head = runs === undefined ? `Tier ${size}: eligible first runs not counted yet`
    : `Tier ${size}: ${runsADay(runs)}; ${!explored ? `not explored below ${adaptive.exploredFromRunsADay}` : adaptive.exploration ? 'explored' : 'exploration is off'}`;
  const tried = rows.filter((row) => row.trial?.tier === size).map((row) => row.name);
  const trial = !adaptive.tierTrials ? `Tier trials is off${tried.length ? ': no new trial runs' : ''}`
    : tried.length ? `Trying ${listText(tried)} at ${size}` : `No model is being tried at ${size}`;
  return { head, trial, out: explored === false || (!adaptive.exploration && explored !== null) };
}

export const SWITCHES = [
  {
    key: 'enabled', title: 'Adaptive tiers',
    description: 'Judges each model by how its first runs go and changes this table. Off: nothing is judged or drawn, and routing uses the table as it stands.',
    on: 'Orbit judges runs again at its next daily check.', off: 'Routing uses the table as it stands.',
  },
  {
    key: 'tierTrials', title: 'Tier trials',
    description: 'Tries a model one tier above its top on 1 in 10 eligible tasks of that tier.',
    on: 'Orbit may try a model one tier above its top again.', off: 'No new trial runs. What the evidence already supports is still applied.',
  },
  {
    key: 'exploration', title: 'Own-tier exploration',
    description: 'Gives 1 in 5 eligible tasks of an explored tier to a model that holds the tier, so every model gets judged.',
    on: 'Explored tiers give runs to their queues again.', off: 'No exploration runs. Counts still update from the router’s own runs.',
  },
] as const;

// ───────────────────────── history ─────────────────────────

export const KIND_LABEL: Record<ModelTierEventKind, { label: string; tone: 'added' | 'removed' | 'trial' | 'locked' | 'bad' | 'plain' }> = {
  PROMOTE: { label: 'Promoted', tone: 'added' },
  DEMOTE: { label: 'Demoted', tone: 'removed' },
  BENCH: { label: 'Benched', tone: 'bad' },
  TRIAL_OPENED: { label: 'Trial opened', tone: 'trial' },
  TRIAL_FAILED: { label: 'Trial failed', tone: 'trial' },
  TRIAL_NOT_PROVEN: { label: 'Trial not proven', tone: 'trial' },
  SKIPPED_ENGINES_DISAGREE: { label: 'Skipped: engines disagree', tone: 'locked' },
  SHOWN_WORSE: { label: 'Shown worse', tone: 'bad' },
  UNDO: { label: 'Undone', tone: 'plain' },
  LOCK: { label: 'Locked', tone: 'locked' },
  UNLOCK: { label: 'Unlocked', tone: 'plain' },
  PUT_BACK: { label: 'Put back', tone: 'plain' },
};

export const actorText = (event: ModelTierEvent): string => (event.actorId ? event.actorName ?? 'a deleted account' : 'Orbit');

/** The entry an UNDO reversed: the one marked undone by the same person at the nearest time. */
function undoneBy(undo: ModelTierEvent, history: readonly ModelTierEvent[]): ModelTierEvent | null {
  const at = Date.parse(undo.createdAt);
  let found: ModelTierEvent | null = null;
  for (const event of history) {
    if (!event.undoneAt || event.undoneById !== undo.actorId || (event.kind !== 'PROMOTE' && event.kind !== 'DEMOTE')) continue;
    if (!found || Math.abs(Date.parse(event.undoneAt) - at) < Math.abs(Date.parse(found.undoneAt!) - at)) found = event;
  }
  return found;
}

/** The entry that reversed `event`, whose actor is who undid it. */
export function reversalOf(event: ModelTierEvent, history: readonly ModelTierEvent[]): ModelTierEvent | null {
  if (!event.undoneAt) return null;
  const at = Date.parse(event.undoneAt);
  const near = history.filter((other) => (other.kind === 'UNDO' || other.kind === 'PUT_BACK') && other.actorId === event.undoneById)
    .sort((a, b) => Math.abs(Date.parse(a.createdAt) - at) - Math.abs(Date.parse(b.createdAt) - at));
  return near[0] ?? null;
}

/** An entry's sentence, with raw counts where the entry holds them. */
export function eventText(event: ModelTierEvent, history: readonly ModelTierEvent[]): string {
  const tier = event.tier;
  const row = rowCounts(event);
  const bar = barCounts(event);
  const evidence = evidenceOf(event);
  const sentences = (...parts: Array<string | null | false | undefined>) => parts.filter(Boolean).join(' ');
  const endedTrial = evidence.endedTrial && `The open trial at tier ${evidence.endedTrial.tier} ended.`;
  const against = (size: string) => row && bar
    ? `${row.passes} of ${row.runs} first runs at tier ${size} passed (${percent(row.passes, row.runs)}), against ${percent(bar.passes, bar.runs)} for the other tier ${size} models (${bar.passes} of ${bar.runs}).`
    : null;
  switch (event.kind) {
    case 'PROMOTE':
      return sentences(
        `Now also serves tier ${tier}.`,
        row && bar && `In its tier trial, ${row.passes} of ${row.runs} tier ${tier} tasks passed first time (${percent(row.passes, row.runs)}), against ${percent(bar.passes, bar.runs)} for the other models on the same kind of task (${bar.passes} of ${bar.runs}).`,
      );
    case 'DEMOTE':
      return sentences(`Stopped serving tier ${tier}.`, against(tier!), endedTrial);
    case 'BENCH':
      return sentences(
        'No longer routed automatically.',
        row && bar && `At tier ${tier}, its only tier, ${row.passes} of ${row.runs} first runs passed (${percent(row.passes, row.runs)}), against ${percent(bar.passes, bar.runs)} for the other tier ${tier} models (${bar.passes} of ${bar.runs}).`,
        endedTrial,
      );
    case 'TRIAL_OPENED': {
      const below = SIZES[SIZES.indexOf(tier!) - 1];
      return sentences(
        `Tried at tier ${tier}.`,
        row && bar && below && `At tier ${below}, ${row.passes} of ${row.runs} first runs passed, against ${percent(bar.passes, bar.runs)} for the other tier ${below} models (${bar.passes} of ${bar.runs}).`,
      );
    }
    case 'TRIAL_FAILED':
      return sentences(
        row && bar ? `Trial at tier ${tier} ended: ${row.passes} of ${row.runs} passed, against ${bar.passes} of ${bar.runs} in the control arm.` : `Trial at tier ${tier} ended.`,
        'Nothing changed.', `Not tried at ${tier} again before ${laterDay(event.createdAt, TRIAL_MAX_DAYS)}.`,
      );
    case 'TRIAL_NOT_PROVEN': {
      const again = `Not tried at ${tier} again before ${laterDay(event.createdAt, TRIAL_MAX_DAYS)}.`;
      if (evidence.endedBy === 'unreached') {
        return sentences(
          `Trial at tier ${tier} ended: fewer than ${TRIAL_REACHED_MIN_RUNS} trial runs started in its first ${TRIAL_REACHED_WITHIN_DAYS} days.`,
          'Nothing changed.', again,
        );
      }
      const byRuns = evidence.endedBy ? evidence.endedBy === 'runs' : row && row.runs >= TRIAL_MAX_SAMPLES;
      const after = evidence.endedBy || row ? (byRuns ? ` after ${TRIAL_MAX_SAMPLES} runs` : ` after ${TRIAL_MAX_DAYS} days`) : '';
      return sentences(
        `Trial at tier ${tier} ended${after}${row ? `: ${row.passes} of ${row.runs} passed, neither shown no worse nor worse.` : ', neither shown no worse nor worse.'}`,
        'Nothing changed.', again,
      );
    }
    case 'SKIPPED_ENGINES_DISAGREE': {
      const engines = (Array.isArray(evidence.engines) ? evidence.engines : [])
        .map((split, index) => `${split.passes} of ${split.runs}${index === 0 ? ' first runs passed' : ''} on ${split.engine}`);
      return sentences('Not moved: its results differ by engine.', engines.length > 0 && `At tier ${tier}, ${listText(engines)}.`);
    }
    case 'SHOWN_WORSE': {
      const held = sizesOf(event.tiersAfter);
      const presumed = Array.isArray(evidence.presumedTiers) ? evidence.presumedTiers : [];
      const last = [tier!, ...presumed];
      return sentences(
        row && bar
          ? `Below the other tier ${tier} models: ${row.passes} of ${row.runs} first runs passed (${percent(row.passes, row.runs)}), against ${percent(bar.passes, bar.runs)} (${bar.passes} of ${bar.runs}).`
          : `Below the other tier ${tier} models.`,
        `It keeps ${listText(held)}, ranks last at ${last.length === 2 ? 'both' : listText(last)} and gets no more exploration runs at ${tier}.`,
      );
    }
    case 'UNDO': {
      const undone = undoneBy(event, history);
      const what = undone ? `the ${undone.kind === 'PROMOTE' ? 'promotion' : 'demotion'} of ${dayText(undone.createdAt)}` : 'an automatic change';
      return `Undid ${what}. Orbit waits 30 days and counts only new runs.`;
    }
    case 'PUT_BACK':
      return 'Routed automatically again. Orbit waits 30 days and counts only new runs.';
    case 'LOCK':
      return sentences('Orbit neither tries nor moves it.', endedTrial);
    case 'UNLOCK':
      return 'Orbit judges it again, with the runs gathered meanwhile.';
  }
}

const tiersText = (tiers: Partial<Record<SubagentSize, string>>): string => sizesOf(tiers).map((size) => `${size} ${tiers[size]}`).join(' · ');

/** The tiers on each side of an entry, where it has something to say about them. */
export function eventTiersText(event: ModelTierEvent): string | null {
  if (event.kind === 'BENCH') return `Tiers kept: ${tiersText(event.tiersAfter)}`;
  const before = tiersText(event.tiersBefore);
  const after = tiersText(event.tiersAfter);
  return before === after ? null : `Before: ${before} — After: ${after}`;
}

const ACCEPTANCE: Record<string, string> = { command: 'acceptance command', evidence: 'evidence judgment', owner: 'owner confirmation', other: 'other acceptance' };
const TIER_SOURCE: Record<string, string> = { hint: 'coordinator’s hint', rule: 'task rule', default: 'mode minimum', escalate: 'escalation', unknown: 'tier source not recorded' };

/** `evidence/hint` → "evidence judgment × coordinator’s hint". */
function stratumText(stratum: string): string {
  const [acceptance, source] = stratum.split('/');
  return `${ACCEPTANCE[acceptance] ?? acceptance} × ${TIER_SOURCE[source] ?? source}`;
}

const figure = (value: number): string => String(Math.round(value * 10) / 10);
const points = (fraction: number): string => {
  const value = Math.round(fraction * 1000) / 10;
  return `${value < 0 ? '−' : '+'}${Math.abs(value)}`;
};

export interface EventNumbers {
  /** Name, Passed, Weighted, Effective size, Rate. */
  table: string[][];
  facts: Array<{ term: string; lines: string[] }>;
}

/** The figures a decision used ("Numbers"), or null for an entry that holds none. */
export function eventNumbers(event: ModelTierEvent): EventNumbers | null {
  const evidence = evidenceOf(event);
  const trial = event.kind === 'PROMOTE' || event.kind === 'TRIAL_FAILED' || event.kind === 'TRIAL_NOT_PROVEN';
  const tier = event.kind === 'TRIAL_OPENED' ? SIZES[SIZES.indexOf(event.tier!) - 1] : event.tier;
  const line = (name: string, counts: { passes: number; runs: number } | null, arm: ModelTierEventEvidence['row']) => {
    if (!counts) return [];
    const weighted = arm && isNumber(arm.passWeight) && isNumber(arm.weight);
    const rate = arm && isNumber(arm.rate) ? `${Math.round(arm.rate * 100)} %` : percent(counts.passes, counts.runs);
    return [[name, `${counts.passes} of ${counts.runs}`, weighted ? `${figure(arm.passWeight)} of ${figure(arm.weight)}` : '—',
      arm && isNumber(arm.size) ? figure(arm.size) : '—', rate]];
  };
  const table = [
    ...line(trial ? 'This model, trial runs' : 'This model', rowCounts(event), evidence.row),
    ...line(trial ? 'Control arm' : `Other tier ${tier} models`, barCounts(event), evidence.bar),
  ];
  const facts: EventNumbers['facts'] = [];
  if (isNumber(evidence.difference)) {
    const bounds = isNumber(evidence.lower) && isNumber(evidence.upper) && isNumber(evidence.level)
      ? ` · one-sided ${Math.round(evidence.level * 100)} % bounds ${points(evidence.lower)} to ${points(evidence.upper)}` : '';
    const margin = isNumber(evidence.margin) ? ` · margin ${Math.round(evidence.margin * 100)} points` : '';
    facts.push({ term: 'Difference', lines: [`${points(evidence.difference)} points${bounds}${margin}`] });
  }
  if (evidence.window) {
    const { from, to, decayed } = evidence.window;
    const span = `${dayText(from)} – ${dayText(to)}`;
    const owners = isNumber(evidence.owners) ? ` · ${plural(evidence.owners, 'owner')}` : '';
    facts.push({ term: 'Window', lines: [`${decayed ? `${span} (older runs weigh less)` : `This trial, ${span} (no decay)`}${owners}`] });
  }
  const used = Array.isArray(evidence.strataUsed) ? evidence.strataUsed.map(stratumText) : [];
  const leftOut = Array.isArray(evidence.strataLeftOut) ? evidence.strataLeftOut.map(stratumText) : [];
  if (used.length + leftOut.length > 0) {
    facts.push({
      term: 'Strata',
      lines: [[used.length && `Used: ${used.join(', ')}.`, leftOut.length && `Left out: ${leftOut.join(', ')}.`].filter(Boolean).join(' ')],
    });
  }
  if (Array.isArray(evidence.split) && evidence.split.length > 0) {
    facts.push({ term: 'By engine and ID', lines: evidence.split.map((s) => `${s.engine} · ${s.provider} · ${s.model} ${s.passes} of ${s.runs}`) });
  }
  if (isNumber(evidence.ruleVersion)) facts.push({ term: 'Rules', lines: [`version ${evidence.ruleVersion}`] });
  return table.length + facts.length > 0 ? { table, facts } : null;
}
