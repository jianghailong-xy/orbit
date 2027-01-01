import { isHarnessFailureCode } from '@orbit/shared';

/**
 * The one automatic retry of a failure that is Orbit's own (owner decision, 2026-12-17; the session failure reasons
 * plan, section 4.1 and T6): a failure recorded with a HARNESS code is re-sent once, 30 seconds later, and only when
 * nothing had run in the turn it ended.
 *
 * - "Nothing ran" is a measurement, never a guess: the runner's own (on /turn-complete and /finalize, `admission`: no
 *   reply, no tool call, no billed token; or `nothingRan` where that is not what tells whether the engine may have
 *   acted on the message), or, for a run the server ended, no engine event under the turn. Absent or
 *   false, the failure is not re-sent: a second delivery after a tool call can repeat what the tool did.
 * - Once: the session's retry count (`retry_attempts`) must be 0. The re-send spends one (AutoRetryService's claim),
 *   so the same failure of the retry arms nothing, and only a reply resets the count. One, because a start that timed
 *   out on an overloaded machine is made worse by more starts.
 * - The codes that are already re-sent on a schedule of their own keep it: a lost runner waits for its runner, and a
 *   message nothing answered rejoins the sweep's ladder.
 *
 * Arming is all this decides. The re-send is AutoRetryService's, with everything its sweep asks at that instant: a
 * session filed away, a paused list or a cancelled project is not re-sent (sessions/auto-retry-eligibility.ts).
 */
export const HARNESS_RETRY_DELAY_MS = 30_000;

/** HARNESS codes whose retry is decided elsewhere: by the reaper's hold for a lost runner, and by the sweep's ladder. */
const OWN_SCHEDULE: ReadonlySet<string> = new Set(['RUNNER_LOST', 'NO_ANSWER']);

/** Whether this rule alone decides the retry of a failure recorded with `code`. */
export function harnessRetryDecides(code: unknown): boolean {
  return isHarnessFailureCode(code) && !OWN_SCHEDULE.has(code);
}

/** When the failure is re-sent, or null when it is not: not this rule's, something ran or nobody measured, or spent. */
export function harnessRetryAt(
  failure: { code: unknown; nothingRan: boolean | null | undefined; attempts: number },
  now: Date,
): Date | null {
  if (!harnessRetryDecides(failure.code)) return null;
  if (failure.nothingRan !== true || failure.attempts > 0) return null;
  return new Date(now.getTime() + HARNESS_RETRY_DELAY_MS);
}
