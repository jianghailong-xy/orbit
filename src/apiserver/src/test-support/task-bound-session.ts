import { randomUUID } from 'node:crypto';

import { CreatorType, TaskStatus, type PrismaClient } from '@prisma/client';

/**
 * The columns that bind a session to a task of its own, for a spec about what a runner's silence does to a run.
 *
 * A plain conversation whose runner only goes quiet is no longer finalized for it (realtime/unreachable-conversation.ts):
 * it is kept, reads "Runner unreachable", and what waits behind its turn bounces. A spec that exercises the reap itself —
 * what holds it, what it drains, when it comes — puts its run on a task instead. The task does not auto-run, so the reap
 * arms a retry on this same session exactly as it did for a conversation (reaper.service.ts `armRetry`).
 *
 * Spread the answer into the session's `data`: `{ ...(await taskBoundSession(db, ownerId)), ... }`.
 */
export async function taskBoundSession(
  db: Pick<PrismaClient, 'task'>,
  ownerId: string,
  title = 'a task whose run loses its runner',
): Promise<{ taskId: string; startsTaskWork: true }> {
  const taskId = randomUUID();
  await db.task.create({
    data: {
      id: taskId, ownerId, title, creatorType: CreatorType.USER, creatorId: ownerId, provider: 'claude',
      completionCriterion: 'OWNER_CONFIRMED', status: TaskStatus.IN_PROGRESS, autoRunWhenReady: false,
    },
  });
  return { taskId, startsTaskWork: true };
}
