import type { Prisma } from '@prisma/client';
import { RunEventType } from '@orbit/shared';
import { externalSenderOf, pendingMessageColumns } from './session-message';
import { orbitMessageOf } from './orbit-message';
import { readTurnCards } from './turn-cards';
import { HELD_TURN_STATUS } from './turn-translation';

/** A deleted turn's words, as the row may be previewing them: what was typed, and what was delivered. */
export interface WithdrawnTurnText {
  content?: string | null;
  displayPrompt?: string | null;
}

/**
 * Take withdrawn turns' words off the session row.
 *
 * A send writes the row's preview (`lastUserText`, pendingMessageColumns) at enqueue, so a message taken
 * back before anything ran it has to take the preview back too: otherwise the list goes on saying
 * "You: …" with words that are no longer in the conversation. The row then previews the newest message
 * still standing if it is unanswered, or nothing, which shows the last reply.
 *
 * Only when the preview is one of the withdrawn messages; a newer one, or none, is left as it is. Called
 * after the delete, in the transaction that holds the session's row lock.
 */
export async function clearWithdrawnPreview(
  tx: Prisma.TransactionClient,
  sessionId: string,
  withdrawn: readonly WithdrawnTurnText[],
): Promise<void> {
  // The runner's echo stores the words trimmed, the enqueue as sent.
  const words = new Set(withdrawn.flatMap((t) => [t.content?.trim(), t.displayPrompt?.trim()]).filter(Boolean));
  if (words.size === 0) return;
  const session = await tx.session.findUniqueOrThrow({
    where: { id: sessionId },
    select: { id: true, ownerId: true, taskId: true, runSource: true, promptByOrbit: true, lastUserText: true },
  });
  if (!session.lastUserText || !words.has(session.lastUserText.trim())) return;

  const standing = await tx.conversationTurn.findFirst({
    where: { sessionId, kind: { in: ['message', 'shell', 'steer'] }, content: { not: null }, NOT: { content: '' } },
    orderBy: { seq: 'desc' },
    select: {
      id: true, status: true, clientTurnId: true, content: true, displayPrompt: true, createdAt: true,
      senderSessionId: true, externalSenderSource: true, externalSenderName: true,
    },
  });
  if (!standing || (await isAnswered(tx, sessionId, standing))) {
    await tx.session.update({ where: { id: sessionId }, data: pendingMessageColumns(null, null, null) });
    return;
  }
  // Who sent it, read as the event ingest reads it for the echo.
  const cards = (await readTurnCards(tx, session, [standing])).get(standing.id);
  const card = cards?.sessionMessage;
  await tx.session.update({
    where: { id: sessionId },
    data: pendingMessageColumns(
      standing.displayPrompt ?? standing.content,
      card ? { sessionId: card.fromSessionId, title: card.fromTitle } : null,
      orbitMessageOf(standing, cards, session),
      externalSenderOf(standing),
    ),
  });
}

/** Whether the workspace has replied since it was given this turn: what clears the preview on ingest
 *  (runner-api.controller.ts ANSWERS_USER_TURN), a sub-workspace's own words not counting. */
async function isAnswered(
  tx: Prisma.TransactionClient,
  sessionId: string,
  turn: { id: string; status: string },
): Promise<boolean> {
  if (turn.status === 'PENDING' || turn.status === HELD_TURN_STATUS) return false;
  const echo = await tx.runEvent.findFirst({
    where: { sessionId, turnId: turn.id, type: RunEventType.USER },
    orderBy: { seq: 'asc' },
    select: { seq: true },
  });
  if (!echo) return turn.status === 'ANSWERED';
  const [{ answered }] = await tx.$queryRaw<Array<{ answered: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM "run_event"
      WHERE "session_id" = ${sessionId}::uuid AND "seq" > ${echo.seq}
        AND "type" IN (${RunEventType.ASSISTANT}, ${RunEventType.RESULT})
        AND COALESCE("payload"->>'parentToolUseId', '') = ''
    ) AS "answered"`;
  return answered;
}
