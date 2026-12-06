import type { Prisma, SessionRunSource } from '@prisma/client';
import { parseScheduledRunBlock, type ScheduledRunCard } from '@orbit/shared';

/**
 * The card a scheduled run's opening turn is drawn as (`scheduledRun`, @orbit/shared ScheduledRunCard):
 * the `<scheduled-run>` block this run was handed (schedule-run-block.ts `scheduledRunTurn`), read off the
 * turn's own text, with the schedule the session's run belongs to. Read off the text rather than off the
 * schedule's rows so the card says what the agent was handed, not what the schedule's note and findings
 * have become since. Null for every other turn, and for a turn whose text this cannot read.
 */
export async function readScheduledRunCard(
  db: Prisma.TransactionClient,
  session: { id: string; runSource: SessionRunSource | null },
  turn: { content: string | null },
): Promise<ScheduledRunCard | null> {
  if (session.runSource !== 'SCHEDULE') return null;
  const parsed = parseScheduledRunBlock(turn.content);
  if (!parsed) return null;
  const row = await db.session.findUnique({
    where: { id: session.id },
    select: { scheduleRun: { select: { scheduleId: true } } },
  });
  return { scheduleId: row?.scheduleRun?.scheduleId ?? null, ...parsed };
}
