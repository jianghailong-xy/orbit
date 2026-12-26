import {
  parseScheduledRunBlock,
  scheduleDateText,
  scheduleDurationText,
  t as englishT,
  type ScheduledRunCard,
  type createTranslator,
} from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The turn that opens a scheduled run, as the card `ScheduledRunCard` draws (board
 * docs/mocks/scheduled-run-opening-card): the `<scheduled-run>` block, then the schedule's prompt.
 *
 * The control plane records the card beside the echo (`scheduledRun`, apiserver
 * schedules/scheduled-run-card.ts), naming the schedule. A turn echoed before it did is read off its
 * own text with the same reader the server uses (@orbit/shared parseScheduledRunBlock), with no
 * schedule to link to. Text the reader does not recognise is no card, and keeps its old reading.
 */
export function parseScheduledRunOpening(payload: unknown, text: string): ScheduledRunCard | null {
  const recorded = (payload as { scheduledRun?: unknown } | null)?.scheduledRun;
  if (recorded && typeof recorded === 'object') {
    const card = recorded as ScheduledRunCard;
    if (typeof card.runNumber === 'number' && typeof card.title === 'string' && Array.isArray(card.reported)) return card;
  }
  const read = parseScheduledRunBlock(text);
  return read ? { scheduleId: null, ...read } : null;
}

/** `Sep 27` for `2026-09-27`: a calendar date, read in no zone. */
export function scheduledRunDay(date: string, t: TranslateFn = englishT): string {
  return scheduleDateText(new Date(`${date}T00:00:00Z`), 'UTC', t);
}

const HELD_UNIT_SECONDS: Record<string, number> = { s: 1, min: 60, h: 3600 };

/** How long a firing was held, which the block says in English ("10 min"), in the reader's language. */
export function scheduledRunHeld(held: string, t: TranslateFn = englishT): string {
  const parts = /^(\d+) (s|min|h)$/.exec(held);
  return parts ? scheduleDurationText(Number(parts[1]) * HELD_UNIT_SECONDS[parts[2]!]!, t) : held;
}

/** The card's lines, as catalog keys. */
export const SCHEDULED_RUN_COPY = {
  label: 'projects.scheduledRunLabel',
  firedLabel: 'projects.scheduledRunFiredLabel',
  run: 'projects.scheduledRunNumber',
  asked: 'projects.scheduledRunAsked',
  firedBecause: 'projects.scheduledRunFiredBecause',
  heldReading: 'projects.scheduledRunHeldReading',
  lastRun: 'projects.scheduledRunLastRun',
  firstRun: 'projects.scheduledRunFirstRun',
  reported: 'projects.scheduledRunReported',
  nothingReported: 'projects.scheduledRunNothingReported',
  baseline: 'projects.scheduledRunBaseline',
  more: 'common.moreCount',
  note: 'sessions.approvalNote',
  prompt: 'projects.scheduleHistoryFieldsPrompt',
  showDetails: 'sessions.approvalShowDetails',
  hideDetails: 'sessions.approvalCoordinatorHideDetails',
  openSchedule: 'projects.scheduledRunOpenSchedule',
  planned: 'projects.scheduledRunPlanned',
  fired: 'projects.scheduledRunFired',
  raw: 'projects.scheduledRunRaw',
  state: {
    NO_CHANGE: 'projects.scheduledRunNoChange',
    CHANGED: 'projects.scheduleRunStatesChanged',
    FAILED: 'projects.scheduleRunStatesFailed',
  },
} as const;

/** How many reported keys the folded card names before counting the rest. */
export const SCHEDULED_RUN_FOLDED_KEYS = 3;
