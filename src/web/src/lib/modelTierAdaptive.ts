import {
  formatUiDate,
  type ModelTierAdaptiveState,
  type ModelTierCellStanding,
  type ModelTierEvent,
  type ModelTierEventEvidence,
  type ModelTierEventKind,
  type ModelTierTableRow,
  type SubagentSize,
  type UiLanguage,
} from '@orbit/shared';
import { englishTranslator, type Translator } from './locale';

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
export const dayText = (value: string, locale: UiLanguage = 'en'): string =>
  formatUiDate(new Date(value.length === 10 ? `${value}T00:00:00Z` : value), locale, { month: 'short', day: 'numeric', timeZone: 'UTC' });

const laterDay = (value: string, days: number, locale: UiLanguage = 'en'): string =>
  dayText(new Date(Date.parse(value) + days * DAY_MS).toISOString(), locale);

/** "6 hours ago". */
export function timeAgo(iso: string, now: number, t: Translator['t'] = englishTranslator.t): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return t('admin.modelTiersTimeJustNow');
  if (minutes < 60) return t('admin.modelTiersTimeMinutesAgo', { count: minutes });
  if (minutes < 60 * 24) return t('admin.modelTiersTimeHoursAgo', { count: Math.floor(minutes / 60) });
  return t('admin.modelTiersTimeDaysAgo', { count: Math.floor(minutes / (60 * 24)) });
}

export function checkedText(adaptive: ModelTierAdaptiveState, now: number, t: Translator['t'] = englishTranslator.t): string {
  return adaptive.lastEvaluatedAt
    ? t('admin.modelTiersCheckedLast', { ago: timeAgo(adaptive.lastEvaluatedAt, now, t) })
    : t('admin.modelTiersCheckedNever');
}

const ordinal = (n: number, locale: UiLanguage = 'en'): string => {
  if (locale === 'zh-Hans') return String(n);
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${teen ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
};

const percent = (passes: number, runs: number): string => `${Math.round((100 * passes) / runs)} %`;

/** "S, M and L". */
export function listText(items: readonly string[], t: Translator['t'] = englishTranslator.t): string {
  if (items.length < 2) return items.join('');
  if (items.length === 2) return t('admin.modelTiersListPair', { a: items[0], b: items[1] });
  return t('admin.modelTiersListMore', { head: items.slice(0, -1).join(', '), last: items[items.length - 1] });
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

const runsADay = (runs: number, t: Translator['t'] = englishTranslator.t): string =>
  t('admin.modelTiersRunsADay', { runs: String(Math.round(runs * 10) / 10) });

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

function againstText(size: SubagentSize, cell: ModelTierCellStanding, t: Translator['t'] = englishTranslator.t): string | null {
  const bar = cell.bar;
  return bar && bar.samples > 0
    ? t('admin.modelTiersAgainst', {
        pct: percent(bar.passes, bar.samples),
        size,
        passes: String(bar.passes),
        samples: String(bar.samples),
      })
    : null;
}

function standingView(
  rows: readonly ModelTierTableRow[],
  row: ModelTierTableRow,
  size: SubagentSize,
  adaptive: ModelTierAdaptiveState,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): CellStandingView {
  const cell = row.standing?.[size];
  if (!cell) {
    return {
      tone: 'plain',
      glyph: null,
      short: t('admin.modelTiersNotJudgedYet'),
      say: t('admin.modelTiersNotJudgedYet'),
      more: t('admin.modelTiersFirstCheckHint'),
    };
  }
  const since = cell.since ? t('admin.modelTiersSinceDay', { date: dayText(cell.since, locale) }) : null;
  const open = cell.open > 0 ? t('admin.modelTiersRunsStillOpen', { count: cell.open }) : null;
  const inQueue = rows.filter((other) => judged(other, adaptive) && other.standing?.[size]?.queue != null).length;
  const queue = cell.queue == null
    ? null
    : cell.queue > 1 && cell.queue === inQueue
      ? t('admin.modelTiersQueuePosOf', { pos: ordinal(cell.queue, locale), total: String(inQueue), size })
      : t('admin.modelTiersQueuePos', { pos: ordinal(cell.queue, locale), size });
  const join = (...parts: Array<string | null>) => parts.filter(Boolean).join(' · ');
  if (cell.state === 'worse') {
    return {
      tone: 'worse',
      glyph: 'worse',
      short: t('admin.modelTiersOfCount', { a: String(cell.passes), b: String(cell.samples) }),
      say: t('admin.modelTiersStandingWorseSay', { size, passes: String(cell.passes), samples: String(cell.samples) }),
      more: join(againstText(size, cell, t), t('admin.modelTiersNotInQueue'), since),
    };
  }
  if (cell.state === 'share') {
    return {
      tone: 'share',
      glyph: 'share',
      short: t('admin.modelTiersOfCount', { a: String(cell.passes), b: String(cell.samples) }),
      say: t('admin.modelTiersStandingShareSay', { passes: String(cell.passes), samples: String(cell.samples) }),
      more: join(againstText(size, cell, t), since && t('admin.modelTiersInShareSince', { since }), open, queue),
    };
  }
  // Below the minimum: progress toward it is the effective size, which old runs count for less in.
  const counted = Math.floor(cell.effectiveSamples + 1e-9);
  const say = t('admin.modelTiersNeedsRunsSay', { counted: String(counted), min: String(CELL_MIN_SAMPLES) });
  const short = t('admin.modelTiersOfCount', { a: String(counted), b: String(CELL_MIN_SAMPLES) });
  const lower = presumedWorse(row, size, cell);
  if (lower) {
    return {
      tone: 'worse',
      glyph: null,
      short: t('admin.modelTiersShortLast', { short }),
      say,
      more: t('admin.modelTiersRanksLastLower', { size, lower }),
    };
  }
  if (cell.unreached) {
    return {
      tone: 'unreached',
      glyph: 'unreached',
      short: t('admin.modelTiersNotReached'),
      say: t('admin.modelTiersUnreachedSay', { days: String(UNREACHED_DAYS) }),
      more: t('admin.modelTiersUnreachedMore', { say, size }),
    };
  }
  if (tierExplored(adaptive, size) === false) {
    return {
      tone: 'plain',
      glyph: null,
      short,
      say,
      more: t('admin.modelTiersNotExploredMore', {
        size,
        runsADay: runsADay(adaptive.eligibleFirstRuns![size]!, t),
        min: String(adaptive.exploredFromRunsADay),
      }),
    };
  }
  const passed = counted === cell.samples
    ? t('admin.modelTiersPassedShort', { passes: String(cell.passes) })
    : t('admin.modelTiersPassedOfShort', { passes: String(cell.passes), samples: String(cell.samples) });
  return { tone: 'plain', glyph: null, short, say, more: join(passed, open, queue, since) };
}

export function cellView(
  rows: readonly ModelTierTableRow[],
  row: ModelTierTableRow,
  size: SubagentSize,
  adaptive: ModelTierAdaptiveState,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): CellView {
  const effort = row.tiers[size];
  if (effort) {
    return {
      effort,
      flag: row.baseTiers && !row.baseTiers[size] ? 'added' : null,
      standing: judged(row, adaptive) ? standingView(rows, row, size, adaptive, t, locale) : null,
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

export function markText(mark: TierMark, t: Translator['t'] = englishTranslator.t): string {
  const counts = rowCounts(mark.event);
  if (mark.kind === 'added') {
    return counts
      ? t('admin.modelTiersMarkAddedCounts', { passes: String(counts.passes), runs: String(counts.runs) })
      : t('admin.modelTiersMarkAdded');
  }
  return counts
    ? t('admin.modelTiersMarkRemovedCounts', { passes: String(counts.passes), runs: String(counts.runs) })
    : t('admin.modelTiersMarkRemoved');
}

export function lockedText(
  row: ModelTierTableRow,
  meId: string | undefined,
  now: number,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  const lock = row.lock;
  if (!lock) return t('admin.modelTiersLockedNoActor');
  const who = lock.actorId && lock.actorId === meId ? t('admin.modelTiersYouLower') : actorText(lock, t);
  if (now - Date.parse(lock.createdAt) < 60_000) return t('admin.modelTiersLockedByJustNow', { who });
  return t('admin.modelTiersLockedByOn', { who, date: dayText(lock.createdAt, locale) });
}

export function benchedText(
  row: ModelTierTableRow,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  const counts = row.adjustment?.kind === 'BENCH' ? rowCounts(row.adjustment) : null;
  const date = dayText(row.benchedAt!, locale);
  if (counts) {
    return t('admin.modelTiersBenchedDetailCounts', { passes: String(counts.passes), runs: String(counts.runs), date });
  }
  return t('admin.modelTiersBenchedDetail', { date });
}

export function trialText(
  row: ModelTierTableRow,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): { badge: string; note: string } {
  const { tier, startedAt } = row.trial!;
  const cell = row.standing?.[tier];
  const window = t('admin.modelTiersTrialWindow', {
    start: dayText(startedAt, locale),
    end: laterDay(startedAt, TRIAL_MAX_DAYS, locale),
  });
  return cell
    ? {
        badge: t('admin.modelTiersTrialBadgeWithRuns', {
          tier,
          count: cell.samples,
          min: String(PROMOTE_MIN_SAMPLES),
          max: String(TRIAL_MAX_SAMPLES),
        }),
        note: t('admin.modelTiersTrialNoteWithRuns', { passes: String(cell.passes), window }),
      }
    : {
        badge: t('admin.modelTiersTrialBadgeNoRuns', {
          tier,
          min: String(PROMOTE_MIN_SAMPLES),
          max: String(TRIAL_MAX_SAMPLES),
        }),
        note: window,
      };
}

/** One line for each tier the row is shown worse at. */
export function worseLines(
  row: ModelTierTableRow,
  t: Translator['t'] = englishTranslator.t,
): Array<{ size: SubagentSize; badge: string; note: string }> {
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
    const sizes = listText(last, t);
    return [{
      size,
      badge: t('admin.modelTiersStandingWorseSay', { size, passes: String(cell.passes), samples: String(cell.samples) }),
      note: top ? t('admin.modelTiersWorseNoteTop', { sizes }) : t('admin.modelTiersWorseNoteLower', { sizes }),
    }];
  });
}

// ───────────────────────── tier lines and switches ─────────────────────────

export function tierLine(
  size: SubagentSize,
  rows: readonly ModelTierTableRow[],
  adaptive: ModelTierAdaptiveState,
  t: Translator['t'] = englishTranslator.t,
): { head: string; trial: string; out: boolean } {
  const runs = adaptive.eligibleFirstRuns?.[size];
  const explored = tierExplored(adaptive, size);
  const head = runs === undefined
    ? t('admin.modelTiersLineNotCounted', { size })
    : !explored
      ? t('admin.modelTiersLineNotExplored', { size, runsADay: runsADay(runs, t), min: String(adaptive.exploredFromRunsADay) })
      : adaptive.exploration
        ? t('admin.modelTiersLineExplored', { size, runsADay: runsADay(runs, t) })
        : t('admin.modelTiersLineExplorationOff', { size, runsADay: runsADay(runs, t) });
  const tried = rows.filter((row) => row.trial?.tier === size).map((row) => row.name);
  const trial = !adaptive.tierTrials
    ? tried.length
      ? t('admin.modelTiersLineTrialsOffActive')
      : t('admin.modelTiersLineTrialsOff')
    : tried.length
      ? t('admin.modelTiersLineTrying', { models: listText(tried, t), size })
      : t('admin.modelTiersLineNoTrial', { size });
  return { head, trial, out: explored === false || (!adaptive.exploration && explored !== null) };
}

export const SWITCHES = [
  {
    key: 'enabled',
    title: englishTranslator.t('admin.modelTiersSwitchEnabledTitle'),
    titleKey: 'admin.modelTiersSwitchEnabledTitle',
    description: englishTranslator.t('admin.modelTiersSwitchEnabledDesc'),
    descriptionKey: 'admin.modelTiersSwitchEnabledDesc',
    on: englishTranslator.t('admin.modelTiersSwitchEnabledOn'),
    onKey: 'admin.modelTiersSwitchEnabledOn',
    off: englishTranslator.t('admin.modelTiersSwitchEnabledOff'),
    offKey: 'admin.modelTiersSwitchEnabledOff',
  },
  {
    key: 'tierTrials',
    title: englishTranslator.t('admin.modelTiersSwitchTrialsTitle'),
    titleKey: 'admin.modelTiersSwitchTrialsTitle',
    description: englishTranslator.t('admin.modelTiersSwitchTrialsDesc'),
    descriptionKey: 'admin.modelTiersSwitchTrialsDesc',
    on: englishTranslator.t('admin.modelTiersSwitchTrialsOn'),
    onKey: 'admin.modelTiersSwitchTrialsOn',
    off: englishTranslator.t('admin.modelTiersSwitchTrialsOff'),
    offKey: 'admin.modelTiersSwitchTrialsOff',
  },
  {
    key: 'exploration',
    title: englishTranslator.t('admin.modelTiersSwitchExplorationTitle'),
    titleKey: 'admin.modelTiersSwitchExplorationTitle',
    description: englishTranslator.t('admin.modelTiersSwitchExplorationDesc'),
    descriptionKey: 'admin.modelTiersSwitchExplorationDesc',
    on: englishTranslator.t('admin.modelTiersSwitchExplorationOn'),
    onKey: 'admin.modelTiersSwitchExplorationOn',
    off: englishTranslator.t('admin.modelTiersSwitchExplorationOff'),
    offKey: 'admin.modelTiersSwitchExplorationOff',
  },
] as const;

// ───────────────────────── history ─────────────────────────

export const KIND_LABEL: Record<
  ModelTierEventKind,
  {
    label: string;
    labelKey:
      | 'admin.modelTiersKindPromote'
      | 'admin.modelTiersKindDemote'
      | 'admin.modelTiersKindBench'
      | 'admin.modelTiersKindTrialOpened'
      | 'admin.modelTiersKindTrialFailed'
      | 'admin.modelTiersKindTrialNotProven'
      | 'admin.modelTiersKindSkippedEngines'
      | 'admin.modelTiersKindShownWorse'
      | 'admin.modelTiersKindUndo'
      | 'admin.modelTiersKindLock'
      | 'admin.modelTiersKindUnlock'
      | 'admin.modelTiersKindPutBack';
    tone: 'added' | 'removed' | 'trial' | 'locked' | 'bad' | 'plain';
  }
> = {
  PROMOTE: { label: englishTranslator.t('admin.modelTiersKindPromote'), labelKey: 'admin.modelTiersKindPromote', tone: 'added' },
  DEMOTE: { label: englishTranslator.t('admin.modelTiersKindDemote'), labelKey: 'admin.modelTiersKindDemote', tone: 'removed' },
  BENCH: { label: englishTranslator.t('admin.modelTiersKindBench'), labelKey: 'admin.modelTiersKindBench', tone: 'bad' },
  TRIAL_OPENED: { label: englishTranslator.t('admin.modelTiersKindTrialOpened'), labelKey: 'admin.modelTiersKindTrialOpened', tone: 'trial' },
  TRIAL_FAILED: { label: englishTranslator.t('admin.modelTiersKindTrialFailed'), labelKey: 'admin.modelTiersKindTrialFailed', tone: 'trial' },
  TRIAL_NOT_PROVEN: { label: englishTranslator.t('admin.modelTiersKindTrialNotProven'), labelKey: 'admin.modelTiersKindTrialNotProven', tone: 'trial' },
  SKIPPED_ENGINES_DISAGREE: { label: englishTranslator.t('admin.modelTiersKindSkippedEngines'), labelKey: 'admin.modelTiersKindSkippedEngines', tone: 'locked' },
  SHOWN_WORSE: { label: englishTranslator.t('admin.modelTiersKindShownWorse'), labelKey: 'admin.modelTiersKindShownWorse', tone: 'bad' },
  UNDO: { label: englishTranslator.t('admin.modelTiersKindUndo'), labelKey: 'admin.modelTiersKindUndo', tone: 'plain' },
  LOCK: { label: englishTranslator.t('admin.modelTiersKindLock'), labelKey: 'admin.modelTiersKindLock', tone: 'locked' },
  UNLOCK: { label: englishTranslator.t('admin.modelTiersKindUnlock'), labelKey: 'admin.modelTiersKindUnlock', tone: 'plain' },
  PUT_BACK: { label: englishTranslator.t('admin.modelTiersKindPutBack'), labelKey: 'admin.modelTiersKindPutBack', tone: 'plain' },
};

export const actorText = (event: ModelTierEvent, t: Translator['t'] = englishTranslator.t): string =>
  event.actorId ? (event.actorName ?? t('admin.modelTiersActorDeleted')) : t('admin.modelTiersActorOrbit');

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
export function eventText(
  event: ModelTierEvent,
  history: readonly ModelTierEvent[],
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string {
  const tier = event.tier;
  const row = rowCounts(event);
  const bar = barCounts(event);
  const evidence = evidenceOf(event);
  const sentences = (...parts: Array<string | null | false | undefined>) => parts.filter(Boolean).join(' ');
  const endedTrial = evidence.endedTrial && t('admin.modelTiersEventEndedTrial', { tier: evidence.endedTrial.tier });
  const against = (size: string) => row && bar
    ? t('admin.modelTiersEventAgainst', {
        rowPasses: String(row.passes),
        rowRuns: String(row.runs),
        size,
        rowPct: percent(row.passes, row.runs),
        barPct: percent(bar.passes, bar.runs),
        barPasses: String(bar.passes),
        barRuns: String(bar.runs),
      })
    : null;
  switch (event.kind) {
    case 'PROMOTE':
      return sentences(
        t('admin.modelTiersEventPromoteHead', { tier: tier! }),
        row && bar && t('admin.modelTiersEventPromoteCounts', {
          rowPasses: String(row.passes),
          rowRuns: String(row.runs),
          tier: tier!,
          rowPct: percent(row.passes, row.runs),
          barPct: percent(bar.passes, bar.runs),
          barPasses: String(bar.passes),
          barRuns: String(bar.runs),
        }),
      );
    case 'DEMOTE':
      return sentences(t('admin.modelTiersEventDemoteHead', { tier: tier! }), against(tier!), endedTrial);
    case 'BENCH':
      return sentences(
        t('admin.modelTiersEventBenchHead'),
        row && bar && t('admin.modelTiersEventBenchCounts', {
          tier: tier!,
          rowPasses: String(row.passes),
          rowRuns: String(row.runs),
          rowPct: percent(row.passes, row.runs),
          barPct: percent(bar.passes, bar.runs),
          barPasses: String(bar.passes),
          barRuns: String(bar.runs),
        }),
        endedTrial,
      );
    case 'TRIAL_OPENED': {
      const below = SIZES[SIZES.indexOf(tier!) - 1];
      return sentences(
        t('admin.modelTiersEventTrialOpenedHead', { tier: tier! }),
        row && bar && below && t('admin.modelTiersEventTrialOpenedCounts', {
          below,
          rowPasses: String(row.passes),
          rowRuns: String(row.runs),
          barPct: percent(bar.passes, bar.runs),
          barPasses: String(bar.passes),
          barRuns: String(bar.runs),
        }),
      );
    }
    case 'TRIAL_FAILED':
      return sentences(
        row && bar
          ? t('admin.modelTiersEventTrialFailedCounts', {
              tier: tier!,
              rowPasses: String(row.passes),
              rowRuns: String(row.runs),
              barPasses: String(bar.passes),
              barRuns: String(bar.runs),
            })
          : t('admin.modelTiersEventTrialFailedHead', { tier: tier! }),
        t('admin.modelTiersEventNothingChanged'),
        t('admin.modelTiersEventNotTriedBefore', { tier: tier!, date: laterDay(event.createdAt, TRIAL_MAX_DAYS, locale) }),
      );
    case 'TRIAL_NOT_PROVEN': {
      const again = t('admin.modelTiersEventNotTriedBefore', { tier: tier!, date: laterDay(event.createdAt, TRIAL_MAX_DAYS, locale) });
      if (evidence.endedBy === 'unreached') {
        return sentences(
          t('admin.modelTiersEventTrialUnreached', {
            tier: tier!,
            minRuns: String(TRIAL_REACHED_MIN_RUNS),
            days: String(TRIAL_REACHED_WITHIN_DAYS),
          }),
          t('admin.modelTiersEventNothingChanged'),
          again,
        );
      }
      const byRuns = evidence.endedBy ? evidence.endedBy === 'runs' : row && row.runs >= TRIAL_MAX_SAMPLES;
      const head = row
        ? evidence.endedBy || row
          ? byRuns
            ? t('admin.modelTiersEventTrialNotProvenAfterRunsCounts', {
                tier: tier!,
                maxSamples: String(TRIAL_MAX_SAMPLES),
                rowPasses: String(row.passes),
                rowRuns: String(row.runs),
              })
            : t('admin.modelTiersEventTrialNotProvenAfterDaysCounts', {
                tier: tier!,
                maxDays: String(TRIAL_MAX_DAYS),
                rowPasses: String(row.passes),
                rowRuns: String(row.runs),
              })
          : t('admin.modelTiersEventTrialNotProvenCounts', {
              tier: tier!,
              rowPasses: String(row.passes),
              rowRuns: String(row.runs),
            })
        : evidence.endedBy
          ? byRuns
            ? t('admin.modelTiersEventTrialNotProvenAfterRuns', { tier: tier!, maxSamples: String(TRIAL_MAX_SAMPLES) })
            : t('admin.modelTiersEventTrialNotProvenAfterDays', { tier: tier!, maxDays: String(TRIAL_MAX_DAYS) })
          : t('admin.modelTiersEventTrialNotProven', { tier: tier! });
      return sentences(head, t('admin.modelTiersEventNothingChanged'), again);
    }
    case 'SKIPPED_ENGINES_DISAGREE': {
      const engines = (Array.isArray(evidence.engines) ? evidence.engines : []).map((split, index) =>
        index === 0
          ? t('admin.modelTiersEventSkippedSplitFirst', { passes: String(split.passes), runs: String(split.runs), engine: split.engine })
          : t('admin.modelTiersEventSkippedSplitNext', { passes: String(split.passes), runs: String(split.runs), engine: split.engine }),
      );
      return sentences(
        t('admin.modelTiersEventSkippedHead'),
        engines.length > 0 && t('admin.modelTiersEventSkippedBody', { tier: tier!, splits: listText(engines, t) }),
      );
    }
    case 'SHOWN_WORSE': {
      const held = sizesOf(event.tiersAfter);
      const presumed = Array.isArray(evidence.presumedTiers) ? evidence.presumedTiers : [];
      const last = [tier!, ...presumed];
      return sentences(
        row && bar
          ? t('admin.modelTiersEventShownWorseCounts', {
              tier: tier!,
              rowPasses: String(row.passes),
              rowRuns: String(row.runs),
              rowPct: percent(row.passes, row.runs),
              barPct: percent(bar.passes, bar.runs),
              barPasses: String(bar.passes),
              barRuns: String(bar.runs),
            })
          : t('admin.modelTiersEventShownWorseHead', { tier: tier! }),
        last.length === 2
          ? t('admin.modelTiersEventShownWorseTailBoth', { held: listText(held, t), tier: tier! })
          : t('admin.modelTiersEventShownWorseTailList', { held: listText(held, t), last: listText(last, t), tier: tier! }),
      );
    }
    case 'UNDO': {
      const undone = undoneBy(event, history);
      if (!undone) return t('admin.modelTiersEventUndoGeneric');
      const date = dayText(undone.createdAt, locale);
      return undone.kind === 'PROMOTE'
        ? t('admin.modelTiersEventUndoPromote', { date })
        : t('admin.modelTiersEventUndoDemote', { date });
    }
    case 'PUT_BACK':
      return t('admin.modelTiersEventPutBack');
    case 'LOCK':
      return sentences(t('admin.modelTiersEventLock'), endedTrial);
    case 'UNLOCK':
      return t('admin.modelTiersEventUnlock');
  }
}

const tiersText = (tiers: Partial<Record<SubagentSize, string>>): string => sizesOf(tiers).map((size) => `${size} ${tiers[size]}`).join(' · ');

/** The tiers on each side of an entry, where it has something to say about them. */
export function eventTiersText(event: ModelTierEvent, t: Translator['t'] = englishTranslator.t): string | null {
  if (event.kind === 'BENCH') return t('admin.modelTiersTiersKept', { tiers: tiersText(event.tiersAfter) });
  const before = tiersText(event.tiersBefore);
  const after = tiersText(event.tiersAfter);
  return before === after ? null : t('admin.modelTiersBeforeAfter', { before, after });
}

const ACCEPTANCE_KEY = {
  command: 'admin.modelTiersAccCommand',
  evidence: 'admin.modelTiersAccEvidence',
  owner: 'admin.modelTiersAccOwner',
  other: 'admin.modelTiersAccOther',
} as const;
const TIER_SOURCE_KEY = {
  hint: 'admin.modelTiersSrcHint',
  rule: 'admin.modelTiersSrcRule',
  default: 'admin.modelTiersSrcDefault',
  escalate: 'admin.modelTiersSrcEscalate',
  unknown: 'admin.modelTiersSrcUnknown',
} as const;

/** `evidence/hint` → "evidence judgment × coordinator’s hint". */
function stratumText(stratum: string, t: Translator['t']): string {
  const [acceptance, source] = stratum.split('/');
  const accKey = ACCEPTANCE_KEY[acceptance as keyof typeof ACCEPTANCE_KEY];
  const srcKey = TIER_SOURCE_KEY[source as keyof typeof TIER_SOURCE_KEY];
  return `${accKey ? t(accKey) : acceptance} × ${srcKey ? t(srcKey) : source}`;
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
export function eventNumbers(
  event: ModelTierEvent,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): EventNumbers | null {
  const evidence = evidenceOf(event);
  const trial = event.kind === 'PROMOTE' || event.kind === 'TRIAL_FAILED' || event.kind === 'TRIAL_NOT_PROVEN';
  const tier = event.kind === 'TRIAL_OPENED' ? SIZES[SIZES.indexOf(event.tier!) - 1] : event.tier;
  const line = (name: string, counts: { passes: number; runs: number } | null, arm: ModelTierEventEvidence['row']) => {
    if (!counts) return [];
    const weighted = arm && isNumber(arm.passWeight) && isNumber(arm.weight);
    const rate = arm && isNumber(arm.rate) ? `${Math.round(arm.rate * 100)} %` : percent(counts.passes, counts.runs);
    return [[
      name,
      t('admin.modelTiersOfCount', { a: String(counts.passes), b: String(counts.runs) }),
      weighted ? t('admin.modelTiersOfCount', { a: figure(arm.passWeight), b: figure(arm.weight) }) : '—',
      arm && isNumber(arm.size) ? figure(arm.size) : '—',
      rate,
    ]];
  };
  const table = [
    ...line(trial ? t('admin.modelTiersNumThisModelTrial') : t('admin.modelTiersNumThisModel'), rowCounts(event), evidence.row),
    ...line(trial ? t('admin.modelTiersNumControlArm') : t('admin.modelTiersNumOtherModels', { tier: tier! }), barCounts(event), evidence.bar),
  ];
  const facts: EventNumbers['facts'] = [];
  if (isNumber(evidence.difference)) {
    const bounds = isNumber(evidence.lower) && isNumber(evidence.upper) && isNumber(evidence.level)
      ? t('admin.modelTiersNumBounds', {
          level: String(Math.round(evidence.level * 100)),
          lower: points(evidence.lower),
          upper: points(evidence.upper),
        })
      : '';
    const margin = isNumber(evidence.margin)
      ? t('admin.modelTiersNumMargin', { margin: String(Math.round(evidence.margin * 100)) })
      : '';
    facts.push({
      term: t('admin.modelTiersNumDifference'),
      lines: [`${t('admin.modelTiersNumPoints', { points: points(evidence.difference) })}${bounds}${margin}`],
    });
  }
  if (evidence.window) {
    const { from, to, decayed } = evidence.window;
    const span = `${dayText(from, locale)} – ${dayText(to, locale)}`;
    const owners = isNumber(evidence.owners) ? ` · ${t('admin.modelTiersNumOwners', { count: evidence.owners })}` : '';
    const base = decayed
      ? t('admin.modelTiersNumWindowDecayed', { span })
      : t('admin.modelTiersNumWindowTrial', { span });
    facts.push({ term: t('admin.modelTiersNumWindow'), lines: [`${base}${owners}`] });
  }
  const used = Array.isArray(evidence.strataUsed) ? evidence.strataUsed.map((s) => stratumText(s, t)) : [];
  const leftOut = Array.isArray(evidence.strataLeftOut) ? evidence.strataLeftOut.map((s) => stratumText(s, t)) : [];
  if (used.length + leftOut.length > 0) {
    facts.push({
      term: t('admin.modelTiersNumStrata'),
      lines: [
        [
          used.length && t('admin.modelTiersNumUsed', { list: used.join(', ') }),
          leftOut.length && t('admin.modelTiersNumLeftOut', { list: leftOut.join(', ') }),
        ]
          .filter(Boolean)
          .join(' '),
      ],
    });
  }
  if (Array.isArray(evidence.split) && evidence.split.length > 0) {
    facts.push({
      term: t('admin.modelTiersNumByEngineId'),
      lines: evidence.split.map(
        (s) => `${s.engine} · ${s.provider} · ${s.model} ${t('admin.modelTiersOfCount', { a: String(s.passes), b: String(s.runs) })}`,
      ),
    });
  }
  if (isNumber(evidence.ruleVersion)) {
    facts.push({
      term: t('admin.modelTiersNumRules'),
      lines: [t('admin.modelTiersNumRuleVersion', { version: String(evidence.ruleVersion) })],
    });
  }
  return table.length + facts.length > 0 ? { table, facts } : null;
}
