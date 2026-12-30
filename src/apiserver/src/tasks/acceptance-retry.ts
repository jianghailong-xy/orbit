import type { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ACCEPTANCE_END_MESSAGES, type AcceptanceEndReason } from '@orbit/shared';
import { checkKilledBackoffMs } from '../projects/project-integration-job';
import type { PrismaService } from '../prisma/prisma.service';
import { SessionNotSendable, type SessionsService } from '../sessions/sessions.service';
import { TASK_ACCEPTANCE_CLIENT_TURN_PREFIX } from './executable-acceptance-round';

const retryPrefix = `${TASK_ACCEPTANCE_CLIENT_TURN_PREFIX}retry:`;

// Only the server mints this prefix. A manual rerun or a new message starts its own sequence.
function retryNumber(key: string | null): number {
  return key?.startsWith(retryPrefix) ? Number(key.slice(retryPrefix.length).split(':')[0]) : 0;
}

export function acceptanceRetryAt(reason: AcceptanceEndReason, key: string | null, finishedAt: Date): Date | null {
  if (reason !== 'killed_memory' && reason !== 'killed_signal' && reason !== 'start_failed') return null;
  const delay = checkKilledBackoffMs(retryNumber(key) + 1);
  return delay == null ? null : new Date(finishedAt.getTime() + delay);
}

export async function openUnavailableCheck(
  tx: Prisma.TransactionClient,
  task: { id: string; title: string; ownerId: string; projectId: string | null },
  sessionId: string,
  turnId: string,
  reason: Exclude<AcceptanceEndReason, 'exited' | 'runner_stopped'>,
): Promise<string> {
  const message = ACCEPTANCE_END_MESSAGES[reason];
  // Outside a project the owner sees the actionable round and its comment on the task itself.
  if (task.projectId) {
    const now = new Date();
    await tx.projectOpenItem.createMany({
      data: [{
        projectId: task.projectId, ownerId: task.ownerId, taskId: task.id, sessionId,
        kind: 'CHECK_UNAVAILABLE', assignee: 'COORDINATOR', assigneeReason: 'DEFAULT',
        dedupeKey: `CU:${task.id}`, title: `The check could not run: ${task.title}`,
        payload: { turnId, reason, message }, waitingSince: now, assignedAt: now,
      }],
      skipDuplicates: true,
    });
  }
  return message;
}

export async function clearUnavailableCheck(tx: Prisma.TransactionClient, taskId: string): Promise<void> {
  const cleared = await tx.taskAcceptanceRound.updateMany({
    where: { taskId, needsAction: true }, data: { needsAction: false },
  });
  if (cleared.count) {
    await tx.projectOpenItem.updateMany({
      where: { taskId, state: 'OPEN', kind: 'CHECK_UNAVAILABLE' },
      data: { state: 'RESOLVED', resolution: 'RETRIED', resolvedAt: new Date(), resolvedBy: 'PLATFORM' },
    });
  }
}

class SupersededRetry extends Error {}

/** The due time and the first ACK commit together. Consume it beside the new shell turn, under
 * createTurn's session lock. A second sweep sees the same client id, even after a restart. */
export async function queueDueAcceptanceRetries(
  prisma: PrismaService, sessions: SessionsService, logger: Pick<Logger, 'warn'>, now = new Date(),
): Promise<number> {
  const due = await prisma.taskAcceptanceRound.findMany({
    where: { retryAt: { lte: now } },
    orderBy: { retryAt: 'asc' }, take: 100,
    select: {
      id: true, taskId: true, sessionId: true, ownerId: true, expectedExitCode: true, turnId: true,
      turn: { select: { content: true, clientTurnId: true, seq: true } },
    },
  });
  let queued = 0;
  for (const round of due) {
    const { id, sessionId, taskId, turn, expectedExitCode } = round;
    const key = `${retryPrefix}${retryNumber(turn.clientTurnId) + 1}:${round.turnId}:${expectedExitCode}`;
    const where = { id, retryAt: { lte: now } };
    try {
      let written = false;
      await sessions.createTurn(round.ownerId, sessionId,
        { kind: 'shell', content: turn.content!, clientTurnId: key },
        {
          coalesce: async (tx) => {
            const task = await tx.task.findFirst({
              where: {
                id: taskId, ownerId: round.ownerId, status: { in: ['OPEN', 'IN_PROGRESS'] },
                supersededByTaskId: null, completionCriterion: 'EXECUTABLE',
                acceptanceCommand: turn.content, acceptanceExpectedExitCode: expectedExitCode,
              },
              select: { id: true },
            });
            const later = await tx.conversationTurn.findFirst({
              where: { sessionId, seq: { gt: turn.seq }, kind: { in: ['message', 'shell'] } },
              select: { id: true },
            });
            if (!task || later) throw new SupersededRetry();
            const claimed = await tx.taskAcceptanceRound.updateMany({ where, data: { retryAt: null } });
            if (!claimed.count) throw new SupersededRetry();
            written = true;
            return null;
          },
        });
      if (written) queued++;
    } catch (error) {
      if (error instanceof SupersededRetry || error instanceof SessionNotSendable) {
        await prisma.taskAcceptanceRound.updateMany({ where, data: { retryAt: null } });
      } else {
        logger.warn(`Could not queue acceptance retry for round ${id}: ${String(error)}`);
      }
    }
  }
  return queued;
}
