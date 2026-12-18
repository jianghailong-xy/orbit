import type { Prisma } from '@prisma/client';
import {
  isApiErrorText,
  isConnectionFailureText,
  isLoginFailureText,
  isUsageLimitErrorText,
  RunEventType,
} from '@orbit/shared';

/** What a failed turn is recorded as having failed with when nothing the runner sent or emitted says why. */
export const NO_FAILURE_REASON = 'The engine reported a failure but gave no reason.';

/**
 * What a turn reported FAILED with no `error` failed with: the turn's last ERROR event; else the reported result,
 * when it is not the agent's last reply or reads as a provider's error; else NO_FAILURE_REASON.
 *
 * A runner that sends no error puts the turn's text in `result`, which for a turn that said anything before it died
 * is the agent's last sentence. Stored as the reason on the session, the turn and the task, it named something that
 * was not a failure ("Shell escaping is painful through SSH. Let me write a PowerShell script locally and run it
 * remotely."). The runner flushes a turn's events before it reports the turn, so the ERROR event it emitted for the
 * failure is already here. A provider's error that arrives as the reply (Claude Code's `API Error: …`, a refused
 * sign-in, a spent allowance) is the reason itself.
 */
export async function failedTurnReason(
  tx: Prisma.TransactionClient,
  sessionId: string,
  turnId: string,
  result: string | undefined,
): Promise<string> {
  const lastError = await tx.runEvent.findFirst({
    where: { sessionId, turnId, type: RunEventType.ERROR },
    orderBy: { seq: 'desc' },
    select: { payload: true },
  });
  const said = (lastError?.payload as { message?: unknown } | null)?.message;
  if (typeof said === 'string' && said.trim()) return said;
  const reported = result?.trim();
  if (!reported) return NO_FAILURE_REASON;
  if (
    isApiErrorText(reported)
    || isLoginFailureText(reported)
    || isConnectionFailureText(reported)
    || isUsageLimitErrorText(reported)
  ) {
    return result!;
  }
  // The agent's own last words, not a sub-agent's report to it (parentToolUseId). A runner may send the whole turn's
  // text (Kimi), which ends with them.
  const replies = await tx.runEvent.findMany({
    where: { sessionId, turnId, type: RunEventType.ASSISTANT },
    orderBy: { seq: 'desc' },
    take: 5,
    select: { payload: true },
  });
  const lastReply = replies
    .filter((e) => !(e.payload as { parentToolUseId?: string } | null)?.parentToolUseId)
    .map((e) => (e.payload as { text?: string } | null)?.text?.trim() ?? '')
    .find((text) => text);
  return lastReply && reported.endsWith(lastReply) ? NO_FAILURE_REASON : result!;
}
