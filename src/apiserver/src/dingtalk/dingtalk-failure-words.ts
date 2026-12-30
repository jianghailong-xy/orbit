import { sessionFailureAlert, sessionFailureCard } from '@orbit/shared';
import type { Prisma } from '@prisma/client';
import { sessionFailureCopyInput, type SessionFailureCopyRow } from '../common/session-failure-copy';
import { orbitUrl } from '../push/feishu-transport';
import { keyOrPoolLabel } from './dingtalk-session-model';

/** The classes another model may get past. */
const ANOTHER_MODEL_MAY_HELP: ReadonlySet<string> = new Set(['AUTH', 'PROVIDER_LIMIT', 'PROVIDER_UNAVAILABLE']);

/** The message in an API's JSON error, `{"code":401,"msg":"account overdue bills",…}`, though it was cut short; else the text as it is. */
export function plainReason(text: string | null | undefined): string | null {
  const quoted = /"(?:msg|message)"\s*:\s*("(?:[^"\\]|\\.)+")/.exec(text ?? '')?.[1];
  try {
    return quoted ? (JSON.parse(quoted) as string) : text ?? null;
  } catch {
    return text ?? null;
  }
}

const waitFor = (retryAt: Date, now: Date): string => {
  const minutes = Math.max(1, Math.round((retryAt.getTime() - now.getTime()) / 60_000));
  return minutes < 60 ? `in about ${minutes} min` : `in about ${Math.round(minutes / 60)} hr`;
};

/**
 * What a failed session says in DingTalk: to its owner, the failure card's own words (sessionFailureCopy) and, where it may
 * help, the way to another model; to a group, only that it failed, since others read it.
 */
export async function dingtalkFailureWords(
  db: Prisma.TransactionClient,
  sessionId: string,
  session: SessionFailureCopyRow & { ownerId: string; retryAt: Date | null },
  now = new Date(),
): Promise<{ direct: string; group: string }> {
  const copy = await sessionFailureCopyInput(db, session);
  const label = copy.apiKey ? await keyOrPoolLabel(db, session.ownerId, session.provider!) : null;
  const retrying = session.retryAt && waitFor(session.retryAt, now);
  const input = {
    ...copy, retrying, error: plainReason(copy.error), ...(label ? { provider: label } : {}),
    reason: copy.reason && { ...copy.reason, said: plainReason(copy.reason.said) },
  };
  const card = sessionFailureCard(input);
  const direct = [sessionFailureAlert(input) ?? card.title, [
    card.body,
    card.autoRetryNote,
    !retrying && ANOTHER_MODEL_MAY_HELP.has(copy.reason?.class ?? '')
      ? 'Or choose another model for new sessions in Settings → Integrations → DingTalk.' : null,
  ].filter(Boolean).join(' ')].join('\n\n');
  const group = `${retrying ? `This run hit a problem. It will be tried again ${retrying}.` : 'This run failed.'}\n\n[Open the session](${orbitUrl({ sessionId })})`;
  return { direct, group };
}
