import { parseScheduledRunBlock, type ScheduledRunCard } from '@orbit/shared';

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
export function scheduledRunDay(date: string): string {
  const at = new Date(`${date}T00:00:00Z`);
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(at);
}

export const SCHEDULED_RUN_COPY = {
  label: 'Scheduled run started',
  firedLabel: 'Condition run started',
  run: (n: number) => `Run ${n}`,
  asked: 'Asked',
  firedBecause: 'Fired because',
  held: (duration: string) => `held ${duration}`,
  lastRun: 'Last run',
  firstRun: 'None, this is the first',
  reported: 'Already reported',
  nothingReported: 'Nothing yet',
  baseline: 'baseline',
  more: (n: number) => `+${n} more`,
  note: 'Note',
  prompt: 'Prompt',
  showDetails: 'Show details',
  hideDetails: 'Hide details',
  openSchedule: 'Open the scheduled task ↗',
  planned: 'planned',
  fired: 'fired',
  raw: 'Show what the agent was handed',
  state: { NO_CHANGE: 'No change', CHANGED: 'Changed', FAILED: 'Failed' } as Record<'NO_CHANGE' | 'CHANGED' | 'FAILED', string>,
};

/** How many reported keys the folded card names before counting the rest. */
export const SCHEDULED_RUN_FOLDED_KEYS = 3;
