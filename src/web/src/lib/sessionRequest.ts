import type {
  SessionReplyCard,
  SessionRequestOutcome,
  SessionRequestState,
  UiLanguage,
} from '@orbit/shared';
import { SESSION_REQUEST_OUTCOMES } from '@orbit/shared';
import { dateLocales } from './timeWords';

/**
 * One Orbit session asking another for a reply (docs/session-request-reply-contract.md §6), as the
 * two cards draw it.
 *
 * The RECIPIENT's card is the "From [session]" card its message arrived as, with the request it is
 * (`sessionMessage.requestId`) read live: a stored event never changes and the request's state does.
 * The ASKER's card is the turn the outcome came back as (`sessionReplies`), a snapshot — an outcome is
 * written once. Both are read-only: the account owner does not answer on the recipient's behalf.
 *
 * The native cards (OrbitKit `SessionRequestCopy`) say the same words by the same catalog keys, and
 * `SessionRequestCopyParityTests.swift` reads this file and the two cards to hold them to it.
 */

/** What each state is called on the recipient's card. */
export const SESSION_REQUEST_STATE_KEY = {
  OPEN: 'sessions.messageRequestOpen',
  REPLIED: 'sessions.messageRequestReplied',
  NO_REPLY: 'sessions.messageRequestNoReply',
  RECIPIENT_ENDED: 'sessions.messageRequestEnded',
  EXPIRED: 'sessions.messageRequestExpired',
  UNDELIVERED: 'sessions.messageRequestUndelivered',
} as const satisfies Record<SessionRequestState, string>;

/** What each outcome is called on the asker's card. */
export const SESSION_REPLY_OUTCOME_KEY = {
  REPLIED: 'sessions.messageRequestReplied',
  NO_REPLY: 'sessions.messageOutcomeNoReply',
  RECIPIENT_ENDED: 'sessions.messageOutcomeEnded',
  EXPIRED: 'sessions.messageOutcomeExpired',
  UNDELIVERED: 'sessions.messageOutcomeUndelivered',
} as const satisfies Record<SessionRequestOutcome, string>;

/** The deadline as a card says it: the time today, otherwise the day and the time. */
export function formatReplyBy(iso: string, now: Date = new Date(), language: UiLanguage = 'en'): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const locales = dateLocales(language);
  const time = at.toLocaleTimeString(locales, { hour: '2-digit', minute: '2-digit' });
  const sameDay = at.getFullYear() === now.getFullYear()
    && at.getMonth() === now.getMonth()
    && at.getDate() === now.getDate();
  if (sameDay) return time;
  const day = at.toLocaleDateString(locales, { month: 'short', day: 'numeric' });
  return language === 'en' ? `${day}, ${time}` : `${day} ${time}`;
}

/**
 * The outcomes a `user` event of the asking session carries (`sessionReplies`), as the control plane
 * recorded them beside the echo. A payload that is not a list of cards parses as NOTHING, so every
 * other turn — and every one stored before the field existed — keeps the reading it has always had.
 */
export function parseSessionReplies(payload: unknown): SessionReplyCard[] | null {
  const raw = (payload as { sessionReplies?: unknown } | null)?.sessionReplies;
  if (!Array.isArray(raw)) return null;
  const cards: SessionReplyCard[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const card = item as Record<string, unknown>;
    if (typeof card.requestId !== 'string' || card.requestId === '') continue;
    if (!SESSION_REQUEST_OUTCOMES.includes(card.outcome as SessionRequestOutcome)) continue;
    if (typeof card.fromSessionId !== 'string' || card.fromSessionId === '') continue;
    const text = (key: string): string | undefined =>
      typeof card[key] === 'string' && card[key] !== '' ? (card[key] as string) : undefined;
    cards.push({
      requestId: card.requestId,
      outcome: card.outcome as SessionRequestOutcome,
      fromSessionId: card.fromSessionId,
      fromTitle: typeof card.fromTitle === 'string' ? card.fromTitle : '',
      requestPreview: typeof card.requestPreview === 'string' ? card.requestPreview : '',
      ...(text('requestTurnId') ? { requestTurnId: text('requestTurnId') } : {}),
      ...(text('replyText') ? { replyText: text('replyText') } : {}),
      ...(typeof card.replyOption === 'number' ? { replyOption: card.replyOption } : {}),
      ...(text('replyOptionLabel') ? { replyOptionLabel: text('replyOptionLabel') } : {}),
      ...(text('excerpt') ? { excerpt: text('excerpt') } : {}),
      ...(text('closeReason') ? { closeReason: text('closeReason') } : {}),
      ...(text('closedAt') ? { closedAt: text('closedAt') } : {}),
    });
  }
  return cards.length > 0 ? cards : null;
}
