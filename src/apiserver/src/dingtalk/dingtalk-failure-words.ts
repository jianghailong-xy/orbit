import type { Prisma } from '@prisma/client';
import type { SessionFailureCopyRow } from '../common/session-failure-copy';
import { sessionFailureWords } from '../common/session-failure-words';
import { orbitUrl } from '../push/feishu-transport';

/** The classes another model may get past. */
const ANOTHER_MODEL_MAY_HELP: ReadonlySet<string> = new Set(['AUTH', 'PROVIDER_LIMIT', 'PROVIDER_UNAVAILABLE']);

/**
 * What a failed session says in DingTalk: to its owner, why (sessionFailureWords) and, where it may help, the way to
 * another model; to a group, only that it failed, since others read it, with
 * a link to the session while the account shows Orbit in DingTalk.
 */
export async function dingtalkFailureWords(
  db: Prisma.TransactionClient,
  sessionId: string,
  session: SessionFailureCopyRow & { ownerId: string; retryAt: Date | null },
  showOrbit: boolean,
  now = new Date(),
): Promise<{ direct: string; group: string }> {
  const { title, body, retrying, class: cls } = await sessionFailureWords(db, session, 'en', now);
  const another = !retrying && ANOTHER_MODEL_MAY_HELP.has(cls ?? '')
    ? ' Or choose another model for new sessions in Settings → Integrations → DingTalk.' : '';
  const link = showOrbit ? `\n\n[Open the session](${orbitUrl({ sessionId })})` : '';
  const group = `${retrying ? `This run hit a problem. It will be tried again ${retrying}.` : 'This run failed.'}${link}`;
  return { direct: `${title}\n\n${body}${another}`, group };
}
