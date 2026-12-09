/**
 * What the turn that opens a scheduled run carries beside its text (`scheduledRun`).
 *
 * That turn is the control plane's `<scheduled-run>` block, then the schedule's prompt
 * (docs/scheduled-tasks-design.md §6.3, apiserver schedules/schedule-run-block.ts `scheduledRunTurn`), all
 * written for the agent. A client drew it as a message the account owner had typed, several screens
 * long. The card is what a person reading the run wants from it: which run, what they asked for, what
 * carries over from the runs before, and the prompt.
 *
 * Every field but `scheduleId` is read off the delivered text itself (`parseScheduledRunBlock`), so the
 * card says what the agent was handed even after the schedule's note or findings have moved on. The
 * apiserver records it beside the echo with the schedule it belongs to; a client reading a turn echoed
 * before that reads the same fields off the text, with `scheduleId` null.
 */
export interface ScheduledRunCard {
  /** The schedule the run belongs to; null when the card was read off the text alone. */
  scheduleId: string | null;
  runNumber: number;
  title: string;
  /** A run its condition fired rather than its clock. */
  trigger: 'SCHEDULED' | 'CONDITION';
  /** The planned (or fired) time in the schedule's zone, as the block wrote it: `18:00 Asia/Singapore`. */
  plannedLocal: string;
  /** The person's own words when they asked for the schedule. */
  intent: string;
  lastRun: { state: 'NO_CHANGE' | 'CHANGED' | 'FAILED'; date: string } | null;
  /** The keys reported so far, in the block's order. */
  reported: ScheduledRunReportedKey[];
  /** Keys the block counted rather than listed. */
  reportedMore: number;
  note: string | null;
  accessLevel: 'CHECK_ONLY' | 'OPEN_PR' | 'LAND';
  /** A condition run's firing: the condition in words, then the reading and how long it held. */
  firing: { condition: string; reading: string; held: string | null } | null;
  /** The schedule's prompt: everything after the block. */
  prompt: string;
}

export interface ScheduledRunReportedKey {
  key: string;
  /** `YYYY-MM-DD` in the schedule's zone; null for the baseline. */
  firstReported: string | null;
}

const BLOCK = /^<scheduled-run>\n([\s\S]*?)\n<\/scheduled-run>(?:\n([\s\S]*))?$/;
const QUOTED = '("(?:[^"\\\\]|\\\\.)*")';
const HEAD = new RegExp(`^Run (\\d+) of ${QUOTED}, (planned|fired) \\S+ \\(([^)]*)\\), started \\S+\\.$`);
const FIRED = new RegExp(`^Fired because: ${QUOTED}\\. The reading was (.+) at \\S+\\.(?: It has held since \\S+ \\(([^)]+)\\)\\.)?$`);
const ASKED = new RegExp(`^The person asked: ${QUOTED}$`);
const LAST = /^Last run: (?:(NO_CHANGE|CHANGED|FAILED) on (\d{4}-\d{2}-\d{2})|none, this is the first)\.$/;
const KEY = /^ {2}(\S+) {2}(?:baseline|first reported (\d{4}-\d{2}-\d{2}))$/;
const MORE = /^ {2}…and (\d+) more \(schedule_get lists them all\)\.$/;
const NOTE = /^Note from the last run: ([\s\S]*)$/;
const ACCESS = /^Access: (CHECK_ONLY|OPEN_PR|LAND)\.$/;

function quoted(text: string): string | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * The card a scheduled run's opening turn is read as, or null for any other text. A wording this does
 * not recognise reads as nothing rather than as half a card, so such a turn keeps the reading it had.
 */
export function parseScheduledRunBlock(text: string | null | undefined): Omit<ScheduledRunCard, 'scheduleId'> | null {
  if (typeof text !== 'string' || !text.startsWith('<scheduled-run>\n')) return null;
  const m = BLOCK.exec(text);
  if (!m) return null;
  // The block's own lines sit two spaces in; a multi-line note's later lines are written as they came.
  const lines = m[1]!.split('\n').map((l) => (l.startsWith('  ') ? l.slice(2) : l));
  const head = HEAD.exec(lines[0] ?? '');
  const title = head ? quoted(head[2]!) : null;
  if (!head || title === null) return null;
  let i = 1;
  let firing: ScheduledRunCard['firing'] = null;
  if (head[3] === 'fired') {
    const fired = FIRED.exec(lines[i] ?? '');
    const condition = fired ? quoted(fired[1]!) : null;
    if (!fired || condition === null) return null;
    firing = { condition, reading: fired[2]!, held: fired[3] ?? null };
    // A repeat's line and the recent samples follow: the Scheduled page draws those.
    while (i < lines.length && !lines[i]!.startsWith('The person asked: ')) i++;
  }
  const asked = ASKED.exec(lines[i] ?? '');
  const intent = asked ? quoted(asked[1]!) : null;
  if (intent === null) return null;
  const last = LAST.exec(lines[++i] ?? '');
  if (!last) return null;
  const reported: ScheduledRunReportedKey[] = [];
  let reportedMore = 0;
  const reportedHead = lines[++i] ?? '';
  if (reportedHead.startsWith('Already reported (')) {
    for (i++; i < lines.length; i++) {
      const key = KEY.exec(lines[i]!);
      const more = key ? null : MORE.exec(lines[i]!);
      if (key) reported.push({ key: key[1]!, firstReported: key[2] ?? null });
      else if (more) reportedMore = Number(more[1]);
      else break;
    }
  } else if (reportedHead === 'Already reported: nothing yet.') {
    i++;
  } else {
    return null;
  }
  const noteHead = NOTE.exec(lines[i] ?? '');
  if (!noteHead) return null;
  // The note runs up to the Access line.
  const noteLines = [noteHead[1]!];
  for (i++; i < lines.length && !ACCESS.test(lines[i]!); i++) noteLines.push(lines[i]!);
  const access = ACCESS.exec(lines[i] ?? '');
  if (!access) return null;
  const note = noteLines.join('\n').trim();
  return {
    runNumber: Number(head[1]),
    title,
    trigger: firing ? 'CONDITION' : 'SCHEDULED',
    plannedLocal: head[4]!,
    intent,
    lastRun: last[1] ? { state: last[1] as 'NO_CHANGE' | 'CHANGED' | 'FAILED', date: last[2]! } : null,
    reported,
    reportedMore,
    note: note === 'none.' || note === '' ? null : note,
    accessLevel: access[1] as ScheduledRunCard['accessLevel'],
    firing,
    prompt: (m[2] ?? '').trim(),
  };
}
