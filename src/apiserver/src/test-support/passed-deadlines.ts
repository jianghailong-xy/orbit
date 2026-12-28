import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

import { EVIDENCE_REVIEW_WINDOW_SECONDS, evidenceReviewTurnId } from '../tasks/evidence-review';

/**
 * Two decision deadlines that cross in one gap between two reads of the Open list: a confirmation review whose
 * creator took it up 31 minutes ago has run out, until its turn is delivered again, and the review of an evidence
 * revision runs out `closesInMs` from now, after which the owner's card is on `dispatcher`'s row.
 *
 * `redeliver` writes what a runner's claim under a new lease does to the review's turn (runner-api.controller.ts).
 */
export async function seedCrossingDeadlines(
  db: PrismaClient,
  s: { ownerId: string; reviewer: string; asker: string; dispatcher: string; run: string; closesInMs: number },
): Promise<{ redeliver: () => Promise<unknown>; closesAt: number }> {
  const task = async (title: string, creatorSessionId: string, completionCriterion: 'OWNER_CONFIRMED' | 'EVIDENCE_JUDGMENT') =>
    (await db.task.create({
      data: {
        ownerId: s.ownerId, title, creatorType: 'USER', creatorId: s.ownerId, creatorSessionId, completionCriterion,
        acceptanceCriteria: `${title}: done.`,
      },
    })).id;
  const delivered = new Date(Date.now() - 31 * 60_000);
  const confirmed = await task('crossing confirmation', s.reviewer, 'OWNER_CONFIRMED');
  await db.session.update({ where: { id: s.asker }, data: { taskId: confirmed } });
  const asked = await db.conversationTurn.create({
    data: { sessionId: s.asker, seq: 1, clientTurnId: randomUUID(), kind: 'message', deliveredAt: delivered, answeredAt: delivered },
  });
  const request = await db.taskOwnerConfirmationRequest.create({
    data: { taskId: confirmed, ownerId: s.ownerId, sessionId: s.asker, turnId: asked.id },
  });
  const review = await db.conversationTurn.create({
    data: { sessionId: s.reviewer, seq: 1, clientTurnId: `crossing-${randomUUID()}`, kind: 'message', status: 'IN_FLIGHT', deliveredAt: delivered },
  });
  await db.taskOwnerConfirmationReview.create({
    data: {
      requestId: request.id, taskId: confirmed, ownerId: s.ownerId, reviewerKind: 'TASK_CREATOR', reviewerSessionId: s.reviewer,
      windowSeconds: 1_800, dueAt: new Date(delivered.getTime() + 1_800_000), delivery: 'DELIVERED',
      deliveryTurnClientId: review.clientTurnId, deliveredAt: delivered,
    },
  });

  const judged = await task('crossing evidence', s.dispatcher, 'EVIDENCE_JUDGMENT');
  await db.session.update({ where: { id: s.run }, data: { taskId: judged } });
  const criterion = { key: 'k', text: 'crossing evidence: done.' };
  const evidence = await db.taskCompletionEvidence.create({
    data: {
      taskId: judged, ownerId: s.ownerId, actorType: 'USER', actorId: s.ownerId, sourceSessionId: s.run,
      criterionRevision: 'a'.repeat(64), criterion, evidence: { claim: 'crossing', criterion, checks: [], gaps: [] },
      evidenceDigest: 'b'.repeat(64), revision: 1n,
    },
  });
  const closesAt = Date.now() + s.closesInMs;
  const handed = new Date(closesAt - EVIDENCE_REVIEW_WINDOW_SECONDS * 1_000);
  await db.conversationTurn.create({
    data: {
      sessionId: s.dispatcher, seq: 1, clientTurnId: evidenceReviewTurnId(evidence.id), kind: 'message',
      deliveredAt: handed, answeredAt: handed, createdAt: handed,
    },
  });
  return {
    redeliver: () => db.$executeRaw`
      UPDATE conversation_turn SET delivered_at = now(), lease_generation = gen_random_uuid(), lease_deadline_at = now() + interval '1 minute'
       WHERE id = ${review.id}::uuid`,
    closesAt,
  };
}
