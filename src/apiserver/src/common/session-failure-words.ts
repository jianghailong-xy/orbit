import { sessionFailureAlert, sessionFailureCard, type UiLanguage } from '@orbit/shared';
import type { Prisma, PrismaClient } from '@prisma/client';
import { keyOrPoolLabel } from './runs-on-label';
import { serverTranslator } from './server-locale';
import { SESSION_FAILURE_COPY_SELECT, sessionFailureCopyInput, type SessionFailureCopyRow } from './session-failure-copy';
import { RELEASE_FAILURE_SELECT, releaseWasFailure } from './session-release';

/** What a chat bot says of a session that failed, and when: DingTalk's (dingtalk/dingtalk-failures.ts) and Feishu's (feishu/feishu-failures.ts). */

/** The message in an API's JSON error, `{"code":401,"msg":"account overdue bills",…}`, though it was cut short; else the text as it is. */
export function plainReason(text: string | null | undefined): string | null {
  const quoted = /"(?:msg|message)"\s*:\s*("(?:[^"\\]|\\.)+")/.exec(text ?? '')?.[1];
  try {
    return quoted ? (JSON.parse(quoted) as string) : text ?? null;
  } catch {
    return text ?? null;
  }
}

export interface SessionFailureWords {
  /** The failure card's own words (sessionFailureCopy): what failed and why, then what to do about it. For the owner alone. */
  title: string;
  body: string;
  /** When the server sends the message again, `in about 3 hr`; null when it will not. */
  retrying: string | null;
  /** The failure's class, null when nothing explains it. */
  class: string | null;
}

export async function sessionFailureWords(
  db: Prisma.TransactionClient,
  session: SessionFailureCopyRow & { ownerId: string; retryAt: Date | null },
  locale: UiLanguage = 'en',
  now = new Date(),
): Promise<SessionFailureWords> {
  const { t } = serverTranslator(locale);
  const copy = await sessionFailureCopyInput(db, session);
  const label = copy.apiKey ? await keyOrPoolLabel(db, session.ownerId, session.provider!) : null;
  const minutes = session.retryAt && Math.max(1, Math.round((session.retryAt.getTime() - now.getTime()) / 60_000));
  const retrying = !minutes ? null : minutes < 60
    ? t('server.failureRetryMinutes', { minutes: String(minutes) })
    : t('server.failureRetryHours', { hours: String(Math.round(minutes / 60)) });
  const input = {
    ...copy, retrying, error: plainReason(copy.error), ...(label ? { provider: label } : {}),
    reason: copy.reason && { ...copy.reason, said: plainReason(copy.reason.said) },
  };
  const card = sessionFailureCard(input, t);
  return {
    title: sessionFailureAlert(input, t) ?? card.title,
    body: [card.body, card.autoRetryNote].filter(Boolean).join(' '),
    retrying,
    class: copy.reason?.class ?? null,
  };
}

/**
 * The failure a session just settled with, for the chat its failed turn is answered in; null when there is none to tell.
 * While the server is to send the message again that is told once, at the first failure.
 */
export async function settledFailure(prisma: PrismaClient, sessionId: string) {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { ownerId: true, retryAt: true, retryAttempts: true, deletedAt: true, ...RELEASE_FAILURE_SELECT, ...SESSION_FAILURE_COPY_SELECT },
  });
  if (!session || session.deletedAt || !releaseWasFailure(session)) return null;
  if (session.retryAt && session.retryAttempts > 0) return null;
  const failed = await prisma.conversationTurn.findFirst({
    where: { sessionId, outcome: 'FAILED' }, orderBy: { seq: 'desc' }, select: { id: true },
  });
  // One refused before its first turn was laid down is known by its own id.
  return { session, turnId: failed?.id ?? sessionId };
}
