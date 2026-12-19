import { isAuthErrorText, isRetryableApiErrorText, isUsageLimitErrorText } from '@orbit/shared';
import { sessionRunStateOf, type SessionStateSource } from './sessionState';

/** A transcript event as these readings need it. */
type FailureEvent = { seq?: number; type: string; payload?: unknown; turnId?: string | null; ts?: string };

/**
 * Whether the failure card (docs/mocks/session-failure-cards) stands under the conversation: the session was released
 * by a failure. With the server's class it is the one card for that failure. An older server sends none, so a failure
 * an earlier card already reads out of the error's text (`earlierCard`, a quota, an outage, a sign-in) keeps that
 * card, and any other draws "This run failed".
 */
export function showsFailureCard(session: SessionStateSource, earlierCard: boolean): boolean {
  if (session.endReason || sessionRunStateOf(session) !== 'FAILED') return false;
  if (session.failureReason !== undefined) return session.failureReason !== null;
  const error = session.error;
  return !earlierCard && !isUsageLimitErrorText(error) && !isRetryableApiErrorText(error) && !isAuthErrorText(error);
}

/** Whether the agent had done anything since the last message, so that the card offers to continue rather than to
 *  start over. Read off the loaded events, whose tail holds the failure; a window with neither says the engine did. */
export function failureWorkRan(events: readonly FailureEvent[], session: SessionStateSource): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    const { type, payload } = events[i];
    if (type === 'tool_use' || type === 'tool_result' || type === 'thinking') return true;
    // An engine that reports its failure as its own reply has not answered with it.
    if (type === 'assistant' && (payload as { text?: unknown } | undefined)?.text !== session.error) return true;
    if (type === 'user') return false;
  }
  return session.engineStartedAt != null;
}

/** The seq of the last message: the transcript's error line after it is the failure the card says. */
export function lastMessageSeq(events: readonly FailureEvent[]): number {
  for (let i = events.length - 1; i >= 0; i--) if (events[i].type === 'user') return events[i].seq ?? 0;
  return 0;
}

/** When the transcript recorded this failure: what a later sign-in is measured against. Null when no event since the last
 *  message says the session's error. */
export function failureEventTs(events: readonly FailureEvent[], error: string | null | undefined): string | null {
  const said = error?.trim();
  if (!said) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const { type, payload, ts } = events[i];
    if (type === 'user') return null;
    const p = payload as { message?: unknown; text?: unknown } | undefined;
    if (String((type === 'error' ? p?.message : type === 'assistant' ? p?.text : null) ?? '').trim() === said) return ts ?? null;
  }
  return null;
}

/** The task check's own turn (a shell turn), whose bubble and output View check output scrolls to. */
export function checkOutputTurnId(events: readonly FailureEvent[]): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const { type, payload, turnId } = events[i];
    if (type === 'user') return (payload as { shell?: unknown } | undefined)?.shell ? (turnId ?? null) : null;
  }
  return null;
}
