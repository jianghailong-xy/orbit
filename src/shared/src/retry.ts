/**
 * What a retry re-sends, and when it may fire — for both failures that arm one: an exhausted
 * account quota, and a transient provider error ("API Error: 529 … overloaded_error").
 *
 * All of it is shared because two callers must agree on it: the transcript card (which shows
 * the user what will happen) and the server's sweeper (which does it). A card promising one
 * message while the server sends another is worse than no card.
 */

/** The minimum an event needs for {@link lastUserMessageText} — RunEvent, structurally. */
export interface RetryEvent {
  type: string;
  payload?: unknown;
}

/**
 * The user event a retry re-sends: the latest one that carries text.
 *
 * Exposed next to the text because a message is not only its words — the images sent with it
 * hang off the turn that carried it, and the server needs THIS event to find them. Choosing the
 * text here and the attachments from anywhere else is how a retry ends up re-sending one
 * message's words under another message's screenshot.
 */
export function lastUserMessage<T extends RetryEvent>(events: T[]): T | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type !== 'user') continue;
    const text = (events[i].payload as { text?: unknown } | undefined)?.text;
    if (typeof text === 'string' && text.trim()) return events[i];
  }
  return undefined;
}

/**
 * The message a retry should re-send: the latest user message in the stream.
 *
 * Falls back to the session's opening prompt only on a first run (`numTurns === 0`), where
 * the failure landed before any user event existed — the whole session is the card. For an
 * established session the opening prompt is history, not the thing to re-send, so an empty
 * result (no retry offered) is the honest answer.
 */
export function lastUserMessageText(
  events: RetryEvent[],
  openingPrompt?: string | null,
  numTurns?: number,
): string {
  const text = (lastUserMessage(events)?.payload as { text?: string } | undefined)?.text;
  if (text) return text;
  return numTurns === 0 && openingPrompt?.trim() ? openingPrompt : '';
}

/**
 * How long to wait before re-sending a message a transient provider error killed
 * (`isRetryableApiErrorText`), indexed by how many auto-retries this run of failures has
 * already spent.
 *
 * Seconds, not the quota's minutes: an overloaded API is usually back within one, and a
 * failure the user is watching should not sit visibly idle for longer than the thing it is
 * waiting on. The length is also the cap — an error that survived three spaced retries is not
 * the transient kind this exists for, so the session goes back to the user rather than
 * spending more of their quota on it.
 */
export const API_ERROR_RETRY_BACKOFF_MS = [30_000, 2 * 60_000, 5 * 60_000];

/** How many auto-retries a transient provider error gets before it is handed back. */
export const MAX_API_ERROR_RETRIES = API_ERROR_RETRY_BACKOFF_MS.length;

/**
 * What an armed continue sends: the turn that picks a session back up when there is nothing of the
 * person's left to re-send.
 *
 * A quota or a provider error that kills a turn nobody sent — a background job's wake, a turn the
 * runtime started for itself — leaves the chooser with no message to carry (auto-retry.service.ts
 * `messageToResend`), and stepping past the wake to the message before it would re-ask a question
 * already answered. There is still a way on, though: say "continue" and the session resumes with its
 * whole conversation — the wake's result included, which the runtime hands back with the next message
 * it is sent. This is that sentence, and it is one sentence on purpose: the card's Continue button
 * sends it as the person's own message, the switch has the server send the same turn at the reset,
 * and the two must not drift into two different asks.
 *
 * `CONTINUE` is the platform's own words about nobody's message, so it is only ever sent on an arm
 * somebody owns — the switch is on the card, its wording says what will be sent, and turning it off
 * is the whole opt-out. Nothing decides to continue behind a reader's back.
 */
export const CONTINUE_MESSAGE = 'Continue where you left off.';

/**
 * How long a rate-limited pool session waits on the credential it is already on before moving to another
 * one is worth it.
 *
 * A move is not free, and the price is the prompt cache: measured on a real codex thread (2026-10-02, the
 * P0 in docs/codex-shared-pool-design.md §2.3), the credential a session moves to knows only the shared
 * instruction prefix, so the whole thread history is billed once as uncached — at tenth of the cached
 * price per token, and, on a pool of subscriptions, out of somebody's window rather than a card. A rate
 * limit the gateway could not wait out is minutes, not days, so a short one is worth sitting out where the
 * session already is; past this the wait costs more than the cache does, and the pool's ordinary answer
 * stands — move now if another credential can run. Only the rate limit is judged this way: a spent account
 * is a reset away and moving off it is what the pool is for.
 */
export const POOL_RATE_LIMIT_WAIT_MS = 2 * 60_000;

/**
 * When to re-send after a transient provider error, or null once the attempts are spent.
 *
 * The jitter is the same precaution as the quota retry's, for the same reason: an overload is
 * a fact about the provider, so every session that hit it comes due at once and releasing them
 * in lockstep reproduces it. Scaled to the step, so the 30-second one is not smeared into
 * minutes.
 */
export function apiErrorRetryAt(
  attempts: number,
  now: Date,
  rand: () => number = Math.random,
): Date | null {
  if (!apiErrorRetryBudgetLeft(attempts)) return null;
  const step = API_ERROR_RETRY_BACKOFF_MS[attempts];
  return new Date(now.getTime() + step + Math.floor(rand() * step * 0.25));
}

/**
 * Whether the run-failure budget still allows one more automatic re-send, `attempts` spent.
 *
 * This is the *whether*, which no answer about *when* replaces: the ladder is not the only thing that
 * can say when to try again — a pool credential's own mark is a better answer, and a rate limit is
 * armed at it — but the count that stops a provider being re-sent to forever belongs to this budget,
 * and a caller that arms on a time from anywhere else has to ask it first. The sweep spends one
 * attempt per re-send whatever armed it; without this it would go on being armed.
 */
export function apiErrorRetryBudgetLeft(attempts: number): boolean {
  return API_ERROR_RETRY_BACKOFF_MS[attempts] !== undefined;
}

const MONTHS = [
  'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
];

/**
 * Claude Code's own rendering of when the quota comes back, e.g.
 *   "You've hit your session limit · resets 6:20pm (Europe/Berlin)"
 *   "You've hit your weekly limit · resets Aug 3, 1pm (Europe/Berlin)"
 * The date appears only when the reset is not today; the parenthesised zone is an IANA name.
 */
const RESETS_AT = /resets\s+(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s*)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\s*\(([^)]+)\)/i;

/**
 * Antigravity CLI's (agy's) relative wait when a Google account hits its individual quota, e.g.
 *   "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 40m27s."
 * Also handles multi-unit durations like "Resets in 1d 2h 30m." while rejecting "500ms" or prose.
 */
const RESETS_IN = /\bresets\s+in\s+((?:\d+(?:\.\d+)?\s*[dhms]\s*)+)(?:[^a-zA-Z]|$)/i;
const DURATION_PART = /(\d+(?:\.\d+)?)\s*([dhms])/gi;

/** Google RPC RetryInfo delay embedded in agy's API-key 429 error ("retryDelay:40s"). */
const RETRY_DELAY_SECONDS = /\bretryDelay:(\d+(?:\.\d+)?)s\b/i;

function parseRelativeQuotaResetMs(text: string): number | null {
  const resetsIn = text.match(RESETS_IN);
  if (resetsIn) {
    let totalSeconds = 0;
    for (const part of resetsIn[1].matchAll(DURATION_PART)) {
      const value = Number(part[1]);
      if (!Number.isFinite(value)) return null;
      switch (part[2].toLowerCase()) {
        case 'd': totalSeconds += value * 86_400; break;
        case 'h': totalSeconds += value * 3_600; break;
        case 'm': totalSeconds += value * 60; break;
        case 's': totalSeconds += value; break;
      }
    }
    return totalSeconds > 0 ? Math.round(totalSeconds * 1000) : null;
  }
  const retryDelay = text.match(RETRY_DELAY_SECONDS);
  if (retryDelay) {
    const seconds = Number(retryDelay[1]);
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null;
  }
  return null;
}

/** What `tz` was offset from UTC at `at`, in ms (positive east of Greenwich). */
function zoneOffsetMs(at: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  // hourCycle 'h23' vs 'h24': midnight comes back as 24 in some ICU builds.
  return (
    Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second')) -
    at.getTime()
  );
}

/** The UTC instant of a wall-clock time in `tz`. Two passes settle DST: the first offset is
 *  read at the wrong instant when the guess lands on the far side of a transition. */
function fromZoned(
  y: number, mo: number, d: number, h: number, mi: number, tz: string,
): Date {
  const wall = Date.UTC(y, mo, d, h, mi);
  const once = wall - zoneOffsetMs(new Date(wall), tz);
  return new Date(wall - zoneOffsetMs(new Date(once), tz));
}

/** Today's calendar date in `tz`, at `at`. */
function zonedDateParts(at: Date, tz: string): { y: number; mo: number; d: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { y: get('year'), mo: get('month') - 1, d: get('day') };
}

/**
 * When the quota comes back, read out of the runtime's own message. Returns null when the
 * text carries no parsable reset time — including every Codex phrasing, which names no time
 * zone ("try again at Aug 9th, 2026 1:26 PM") and so cannot be pinned to an instant.
 *
 * This is the *fallback* source. The authoritative one is the runner's quota snapshot
 * (`planUsageBlockedUntil`), which reports a machine-readable `resetsAt` — but it refreshes on
 * its own cadence and can lag a limit by a couple of minutes, and this text is available the
 * instant the message lands. So: parse this to show the user a time immediately, and let the
 * snapshot correct it before anything is actually retried.
 *
 * The runtime omits the date when the reset is today, so a bare time that has already passed
 * in its zone means tomorrow. A dated one that has already passed means next year (the year
 * is never printed).
 */
export function parseQuotaResetAt(text: string | null | undefined, now: Date): Date | null {
  if (!text) return null;
  const m = text.match(RESETS_AT);
  if (!m) {
    const relMs = parseRelativeQuotaResetMs(text);
    return relMs !== null ? new Date(now.getTime() + relMs) : null;
  }
  const [, monName, dayStr, hourStr, minStr, meridiem, tz] = m;

  const hour12 = Number(hourStr);
  if (hour12 < 1 || hour12 > 12) return null;
  const hour = (hour12 % 12) + (meridiem.toLowerCase() === 'p' ? 12 : 0);
  const minute = minStr ? Number(minStr) : 0;
  if (minute > 59) return null;

  try {
    if (monName) {
      const mo = MONTHS.indexOf(monName.toLowerCase());
      if (mo < 0) return null;
      const day = Number(dayStr);
      const year = zonedDateParts(now, tz).y;
      const at = fromZoned(year, mo, day, hour, minute, tz);
      // A printed date that already passed is next year's — the runtime never prints one.
      return at.getTime() >= now.getTime() ? at : fromZoned(year + 1, mo, day, hour, minute, tz);
    }
    const today = zonedDateParts(now, tz);
    const at = fromZoned(today.y, today.mo, today.d, hour, minute, tz);
    return at.getTime() > now.getTime()
      ? at
      : fromZoned(today.y, today.mo, today.d + 1, hour, minute, tz);
  } catch {
    return null; // unknown IANA zone — Intl throws rather than guessing
  }
}
