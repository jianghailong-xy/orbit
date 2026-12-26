import { t as englishT, type createTranslator } from '@orbit/shared';
import { elapsedText, type JobPhase } from './bgJobCard';
import { currentLanguage } from './localeState';
import { spanWords } from './timeWords';
import { formatSpan } from './watches';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

// The words and the line folding of a background process's output (components/JobOutput.tsx), shared by its
// Background processes row and its Job card. Design: docs/mocks/background-job-output, direction A.

/** Why the runner's lines could not be read: it cannot be reached now, it predates the read, or it no longer
 *  keeps them. `error` is any other failed request. */
export type TailFailure = 'offline' | 'error' | 'old' | 'gone';

/** One drawn line: the newest of a run of `hidden` + 1 lines alike, or a line of its own. */
export interface OutputLine {
  text: string;
  /** How many lines before it say the same but for their numbers; 0 for a line of its own. */
  hidden: number;
  /** Whether any of the `hidden` lines are here to be drawn: the runner may have sent only their count. */
  openable: boolean;
  /** In a run drawn whole: how many more lines alike came right before this one, which the runner only counted. */
  unsent: number;
  /** What the run's lines share, their numbers taken out: what an opened run is remembered by. */
  shape: string;
  /** The last line of a run the reader opened: where it folds again. */
  foldable: boolean;
}

/** The fewest lines alike that fold. */
const FOLD_FROM = 3;

/**
 * Lines in a row that differ only in their numbers, folded to the newest, unless their shape is in `opened`.
 * `counts` is the runner's `lineCounts`: how many lines each of `lines` stands for, one each when absent. The runner
 * folds by the same rule before it cuts the output (ownerTailShape in src/runner-go/background_owner_tail.go);
 * src/shared/src/job-output-fold.fixture.json holds both to the same cases.
 */
export function foldRuns(lines: readonly string[], opened: ReadonlySet<string>, counts?: readonly number[]): OutputLine[] {
  const shapeOf = (line: string) => line.replace(/\d+(?:[.,:]\d+)*/g, '#').replace(/\s+/g, ' ').trim();
  const out: OutputLine[] = [];
  for (let i = 0; i < lines.length; ) {
    const shape = shapeOf(lines[i]);
    let end = i + 1;
    while (end < lines.length && shapeOf(lines[end]) === shape) end += 1;
    const total = counts ? counts.slice(i, end).reduce((sum, n) => sum + n, 0) : end - i;
    const run = shape !== '' && total >= FOLD_FROM;
    const openable = end - i > 1;
    if (run && !(openable && opened.has(shape))) {
      out.push({ text: lines[end - 1], hidden: total - 1, openable, unsent: 0, shape, foldable: false });
    } else {
      for (let n = i; n < end; n += 1) {
        out.push({ text: lines[n], hidden: 0, openable: false, unsent: (counts?.[n] ?? 1) - 1, shape, foldable: run && n === end - 1 });
      }
    }
    i = end;
  }
  return out;
}

export const outputLines = (text: string): string[] =>
  text.trim() === '' ? [] : text.replace(/\s+$/, '').split('\n');

export const clock = (at: string | number): string =>
  new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

/** `14:16`, with its day once that is not today: `17 Dec, 14:16`. */
function when(at: number): string {
  const date = new Date(at);
  if (date.toDateString() === new Date().toDateString()) return clock(at);
  const language = currentLanguage();
  const day = date.toLocaleDateString(language === 'en' ? 'en-GB' : language, { day: 'numeric', month: 'short' });
  return language === 'en' ? `${day}, ${clock(at)}` : `${day} ${clock(at)}`;
}

/** What stands in the block when there is no line to show. */
export function emptyOutput({ reading, failure, where, running }: {
  reading: boolean;
  failure: TailFailure | null;
  where?: string | null;
  running: boolean;
}, t: TranslateFn = englishT): string {
  if (reading) return t('sessions.jobOutputReading');
  switch (failure) {
    case 'offline':
      return t('sessions.jobOutputOffline', { place: where ?? t('sessions.jobOutputTheRunner') });
    case 'error':
      return t('sessions.jobOutputError');
    case 'old':
      return where ? t('sessions.jobOutputOldOn', { place: where }) : t('sessions.jobOutputOld');
    case 'gone':
      return t('sessions.jobOutputGone');
    default:
      return running ? t('sessions.jobOutputNoneYet') : t('sessions.jobOutputNone');
  }
}

/** Above lines the job itself reported, where the runner's own can no longer or not yet be read. */
export function reportedNote(failure: TailFailure | null, where?: string | null, t: TranslateFn = englishT): string | null {
  if (failure === 'gone') return t('sessions.jobOutputGoneReported');
  if (failure === 'old') {
    return where ? t('sessions.jobOutputOldReportedOn', { place: where }) : t('sessions.jobOutputOldReported');
  }
  return null;
}

/** How long the output may stand still before the foot says so. */
const QUIET_FROM_MS = 5 * 60_000;

/** Under a running job's lines: how fresh they are. Null where the block already says why there are none. */
export function liveFoot({ read, failure, quietMs, where }: {
  /** When the runner last answered. */
  read: string | null;
  failure: TailFailure | null;
  quietMs: number;
  where?: string | null;
}, t: TranslateFn = englishT): { text: string; warn: boolean } | null {
  if (!read) return null;
  if (failure === 'offline') {
    return { text: t('sessions.jobOutputOfflineSince', { place: where ?? t('sessions.jobOutputTheRunner'), time: clock(read) }), warn: true };
  }
  if (failure === 'error') return { text: t('sessions.jobOutputErrorSince', { time: clock(read) }), warn: true };
  if (failure) return null;
  if (quietMs >= QUIET_FROM_MS) return { text: t('sessions.jobOutputQuiet', { span: spanWords(formatSpan(quietMs), t) }), warn: true };
  return { text: t('sessions.jobOutputLive'), warn: false };
}

/** Under an ended process's lines: when it ended, how, and how long it ran. Null while it runs. */
export function endedFoot({ phase, reason, exitCode, startedAt, endedAt }: {
  phase: JobPhase;
  reason?: string | null;
  exitCode?: number | null;
  startedAt: number | null;
  endedAt: number | null;
}, t: TranslateFn = englishT): string | null {
  if (phase === 'running' || phase === 'unknown') return null;
  return [
    endedWords(phase === 'killed', reason, endedAt, t),
    exitCode != null ? t('sessions.transcriptJobExit', { code: String(exitCode) }) : null,
    startedAt !== null && endedAt !== null
      ? t('sessions.transcriptJobRan', { duration: spanWords(elapsedText(endedAt - startedAt), t) })
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function endedWords(killed: boolean, reason: string | null | undefined, endedAt: number | null, t: TranslateFn): string {
  if (endedAt === null) return killed ? t('sessions.jobOutputStopped') : t('sessions.jobOutputEnded');
  const time = when(endedAt);
  if (!killed) return t('sessions.jobOutputEndedAt', { time });
  if (reason === 'requested') return t('sessions.jobOutputStoppedByAgent', { time });
  if (reason === 'stopped_by_owner' || reason === 'stop') return t('sessions.jobOutputStoppedFromApp', { time });
  return t('sessions.jobOutputStoppedAt', { time });
}
