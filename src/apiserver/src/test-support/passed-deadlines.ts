import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

import { EVIDENCE_REVIEW_WINDOW_SECONDS, evidenceReviewTurnId } from '../tasks/evidence-review';

/**
 * An evidence revision `run` submitted for a task in no project that `filer` filed, whose review turn `filer` took up at
 * `deliveredAt`: held by `filer` for its window, then the owner's, on the row `ownerEvidenceCard` names.
 */
export async function seedFiledEvidence(
  db: PrismaClient,
  s: { ownerId: string; filer: string; run: string; deliveredAt: Date },
): Promise<{ taskId: string; evidenceId: string }> {
  const text = 'filed evidence: done.';
  const task = await db.task.create({
    data: {
      ownerId: s.ownerId, title: 'filed evidence', creatorType: 'USER', creatorId: s.ownerId, creatorSessionId: s.filer,
      completionCriterion: 'EVIDENCE_JUDGMENT', acceptanceCriteria: text,
    },
  });
  await db.session.update({ where: { id: s.run }, data: { taskId: task.id } });
  const criterion = { key: 'k', text };
  const evidence = await db.taskCompletionEvidence.create({
    data: {
      taskId: task.id, ownerId: s.ownerId, actorType: 'USER', actorId: s.ownerId, sourceSessionId: s.run,
      criterionRevision: 'a'.repeat(64), criterion, evidence: { claim: 'filed', criterion, checks: [], gaps: [] },
      evidenceDigest: 'b'.repeat(64), revision: 1n,
    },
  });
  await db.conversationTurn.create({
    data: {
      sessionId: s.filer, seq: 1, clientTurnId: evidenceReviewTurnId(evidence.id), kind: 'message',
      deliveredAt: s.deliveredAt, answeredAt: s.deliveredAt, createdAt: s.deliveredAt,
    },
  });
  return { taskId: task.id, evidenceId: evidence.id };
}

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
  const delivered = new Date(Date.now() - 31 * 60_000);
  const confirmed = (await db.task.create({
    data: {
      ownerId: s.ownerId, title: 'crossing confirmation', creatorType: 'USER', creatorId: s.ownerId, creatorSessionId: s.reviewer,
      completionCriterion: 'OWNER_CONFIRMED', acceptanceCriteria: 'crossing confirmation: done.',
    },
  })).id;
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

  const closesAt = Date.now() + s.closesInMs;
  await seedFiledEvidence(db, {
    ownerId: s.ownerId, filer: s.dispatcher, run: s.run, deliveredAt: new Date(closesAt - EVIDENCE_REVIEW_WINDOW_SECONDS * 1_000),
  });
  return {
    redeliver: () => db.$executeRaw`
      UPDATE conversation_turn SET delivered_at = now(), lease_generation = gen_random_uuid(), lease_deadline_at = now() + interval '1 minute'
       WHERE id = ${review.id}::uuid`,
    closesAt,
  };
}
