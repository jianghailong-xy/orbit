import { isAuthErrorText, isRetryableApiErrorText, isUsageLimitErrorText, type SessionMessageCard } from '@orbit/shared';
import type { SessionRetryMessage } from '../api';
import type { AcceptedUserTurn, UserTurnEvent } from './acceptedUserTurn';

/** The failure a turn that never reached its engine ends on: an `error` event, or a reply that is one. */
function saysFailure(event: UserTurnEvent): boolean {
  if (event.type === 'error') return true;
  if (event.type !== 'assistant') return false;
  const text = (event.payload as { text?: unknown } | null)?.text;
  return typeof text === 'string' && (isAuthErrorText(text) || isUsageLimitErrorText(text) || isRetryableApiErrorText(text));
}

/**
 * Whether the window itself says what a failed session failed on: its newest echoed turn is still open
 * and the session's error is the one failure after it. Then the message is on screen and the server
 * need not be asked for it; otherwise a later message may have failed before its echo.
 */
export function failureIsOfNewestEcho(events: readonly UserTurnEvent[], error: string | null | undefined): boolean {
  let echo = events.length - 1;
  while (echo >= 0 && events[echo].type !== 'user') echo--;
  if (echo < 0) return false;
  const since = events.slice(echo + 1);
  if (since.some((event) => event.type === 'turn_end')) return false;
  if (!error) return true;
  const failures = since.filter(saysFailure).map((event) => {
    const said = event.payload as { message?: unknown; text?: unknown };
    return String(said.message ?? said.text);
  });
  return failures.length === 1 && failures[0] === error;
}

/**
 * The transcript of a failed session with the message its failed turn carried, when the run ended
 * before the runner echoed it: the `user` event the echo would have been, marked not delivered, in
 * front of the failure it met. `retry` is the server's answer for that message
 * (`GET /sessions/:id/retry-message`); a message that was echoed, or one a newer turn has taken over
 * from, leaves the transcript as it is. The caller asks only while the session stands failed.
 */
export function withUndeliveredTurn(
  transcript: UserTurnEvent[],
  {
    sessionId,
    retry,
    reachesStart,
    accepted,
    queued,
  }: {
    sessionId: string;
    retry: SessionRetryMessage | undefined;
    /** Whether the window begins at the session's first event. */
    reachesStart: boolean;
    /** The session's accepted turns still drawn as placeholders in `transcript`. */
    accepted: readonly AcceptedUserTurn[];
    queued: readonly { turnId: string; delivery?: string }[];
  },
): UserTurnEvent[] {
  if (!retry || retry.nothingToResend) return transcript;
  const text = retry.displayPrompt ?? retry.text;
  const attachments = retry.attachments ?? [];
  if (!text.trim() && attachments.length === 0) return transcript;
  const failedTurnId = retry.turnId ?? null;

  // The failed message's placeholder looks delivered, whether this tab painted it when it was sent or
  // the server listed it: it gives way. An opening no turn was made for is listed under an id of its
  // own (`opening`), which the answer does not name.
  const opening = `initial:${sessionId}`;
  const placeholder = accepted.find((turn) =>
    !turn.pending && (turn.turnId
      ? (failedTurnId ? turn.turnId === failedTurnId : turn.opening === true)
      : turn.key === opening));
  const events = placeholder
    ? transcript.filter((event) => event.type !== 'user' || event.turnId !== (placeholder.turnId ?? placeholder.key))
    : transcript;

  // The retry, or any other message, is on its way: it stands in the failed one's place.
  const superseded = accepted.some((turn) =>
    turn !== placeholder && (!turn.pending || turn.pending.state === 'sending'))
    || queued.some((turn) => turn.turnId === failedTurnId || turn.delivery == null);
  if (superseded) return events;
  // A message this tab could not send (`Not sent`) is drawn in the transcript too, and is no echo.
  const unsent = new Set(accepted.map((turn) => turn.turnId ?? turn.key));
  const isEcho = (event: UserTurnEvent): boolean =>
    event.type === 'user' && !(event.turnId && unsent.has(event.turnId));
  if (events.some((event) => isEcho(event) && (!failedTurnId || event.turnId === failedTurnId))) return transcript;

  // The newest event that opened or closed another turn. A steer joined one, so it opened none.
  const boundsAnother = (event: UserTurnEvent): boolean =>
    (!failedTurnId || event.turnId !== failedTurnId)
    && (event.type === 'turn_end' || (isEcho(event) && (event.payload as { steer?: unknown } | null)?.steer !== true));
  let boundary = events.length - 1;
  while (boundary >= 0 && !boundsAnother(events[boundary])) boundary--;
  const own = failedTurnId ? events.findIndex((event) => event.turnId === failedTurnId) : -1;
  // Older events are not loaded: the echo may be among them, unless the window shows the turn before
  // the failed one ending, or the failed turn ran before one the window shows.
  if (boundary < 0 ? !reachesStart : own >= 0 && own < boundary) return transcript;

  const failure = events.findIndex((event, i) =>
    i > boundary && saysFailure(event) && (!event.turnId || event.turnId === failedTurnId));
  const candidates = [own, failure].filter((i) => i >= 0);
  const at = boundary < 0 ? 0 : candidates.length ? Math.min(...candidates) : events.length;
  const before = events[at - 1]?.seq;
  const after = events[at]?.seq;
  const seq = before === undefined ? (after ?? 1) - 0.5 : after === undefined ? before + 0.5 : (before + after) / 2;
  const payload: { text: string; delivery: 'failed'; attachments?: typeof attachments; sessionMessage?: SessionMessageCard } = {
    text,
    delivery: 'failed',
    ...(attachments.length ? { attachments } : {}),
    ...(retry.sessionMessage ? { sessionMessage: retry.sessionMessage } : {}),
  };
  return [
    ...events.slice(0, at),
    { seq, type: 'user', turnId: failedTurnId ?? `undelivered:${sessionId}`, payload, ...(placeholder ? { ts: placeholder.acceptedAt } : {}) },
    ...events.slice(at),
  ];
}
