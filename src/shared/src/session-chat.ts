import { t as englishT } from './i18n/generated/en.js';
import type { createTranslator } from './i18n/generated/keys.js';
import { sessionOriginTag } from './driveChat';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * A Feishu or DingTalk chat that other people read: a connected group, or the direct chat of someone who is not the
 * bot's owner. The owner's own direct chat is never one, and reads as null (docs/mocks/session-chat-origin).
 *
 * A session's detail names two: `chatPlace`, where a session opened from a chat was started, which never changes; and
 * `answersTo`, where the answer to a message written in Orbit is sent too, which follows whichever chat spoke last.
 */
export interface SessionChatPlace {
  source: 'FEISHU' | 'DINGTALK';
  kind: 'GROUP' | 'PERSON';
  /** The group's or the person's name; null when the chat app gave none. */
  name: string | null;
}

/** Whether a session was opened from a chat app (`chatOrigin`): its row tag is grey, and its header has a badge. */
export function isChatAppOrigin(origin: string | null | undefined): origin is SessionChatPlace['source'] {
  return origin === 'FEISHU' || origin === 'DINGTALK';
}

/** The header's badge: `Feishu · Release crew`, `Feishu group` without a name, `Feishu` for a direct chat; null for any other session. */
export function sessionChatBadge(
  origin: string | null | undefined,
  place: SessionChatPlace | null | undefined,
  t: TranslateFn = englishT,
): string | null {
  if (!isChatAppOrigin(origin)) return null;
  const feishu = origin === 'FEISHU';
  if (place?.name) return t(feishu ? 'sessions.chatFeishuNamed' : 'sessions.chatDingTalkNamed', { name: place.name });
  if (place?.kind === 'GROUP') return t(feishu ? 'sessions.chatFeishuGroup' : 'sessions.chatDingTalkGroup');
  return sessionOriginTag(origin, t);
}

/** The line above the message box while other people read the next answer; null when nobody else does. */
export function sessionAnswersToLine(place: SessionChatPlace | null | undefined, t: TranslateFn = englishT): string | null {
  if (!place) return null;
  const feishu = place.source === 'FEISHU';
  const { name } = place;
  if (place.kind === 'GROUP') {
    if (name) return t(feishu ? 'sessions.answersToFeishuGroupNamed' : 'sessions.answersToDingTalkGroupNamed', { name });
    return t(feishu ? 'sessions.answersToFeishuGroup' : 'sessions.answersToDingTalkGroup');
  }
  if (name) return t(feishu ? 'sessions.answersToFeishuPersonNamed' : 'sessions.answersToDingTalkPersonNamed', { name });
  return t(feishu ? 'sessions.answersToFeishuPerson' : 'sessions.answersToDingTalkPerson');
}
