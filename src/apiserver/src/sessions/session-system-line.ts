import { Prisma } from '@prisma/client';
import { MAIN_CHECKOUT_GIT_CAPABILITY, RunEventType, type NormalizedRunEvent } from '@orbit/shared';

import { isHeldPastClaim } from '../common/session-release';
import type { RealtimeService } from '../realtime/realtime.service';
import { TURN_STATE_SELECT } from './session-turn-state';

/** A line written into a session: the event to publish after commit, or a hint that its runner has one to write. */
export interface WrittenSystemLine {
  sessionId: string;
  event?: NormalizedRunEvent;
  inbox?: boolean;
}

/**
 * Write one system line into `sessionId` from outside it, inside the caller's transaction
 * (docs/main-checkout-git-contract.md §10.3).
 *
 * The runner numbers a live session's events itself and keeps the counter in memory, so a row written here at
 * max(seq)+1 would take the seq its next event is about to use, and the runner's would be dropped. So:
 *   - a live session on a runner with the capability gets a `notice` turn; the runner writes the event under its own
 *     numbering, and the inbox answers the turn as it hands it out (it never reaches the agent nor opens a turn);
 *   - any other session gets the event here, at max(seq)+1 under the session's row lock: the next claim reads the
 *     maximum afresh, and a claim that comes first finds the lock held.
 *
 * `clientTurnId` names the line: a live session is handed it once. `alreadyWritten` is asked under the lock, for a
 * caller that may ask for the same line twice. Null when nothing was written.
 */
export async function writeSystemLine(
  tx: Prisma.TransactionClient,
  sessionId: string,
  clientTurnId: string,
  payload: object,
  alreadyWritten?: () => Promise<boolean>,
): Promise<WrittenSystemLine | null> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "session" WHERE id = ${sessionId}::uuid FOR UPDATE`;
  if (locked.length === 0) return null; // the session is gone
  if (await alreadyWritten?.()) return null;
  const session = await tx.session.findUniqueOrThrow({
    where: { id: sessionId },
    // isHeldPastClaim's (common/session-release.ts).
    select: { ...TURN_STATE_SELECT, assignedRunnerId: true, assignedRunner: { select: { capabilities: true } } },
  });
  const live =
    isHeldPastClaim(session) &&
    !!session.assignedRunnerId &&
    !!session.assignedRunner?.capabilities.includes(MAIN_CHECKOUT_GIT_CAPABILITY);
  if (live) {
    const existing = await tx.conversationTurn.findUnique({
      where: { sessionId_clientTurnId: { sessionId, clientTurnId } },
      select: { id: true },
    });
    if (existing) return null;
    const last = await tx.conversationTurn.findFirst({ where: { sessionId }, orderBy: { seq: 'desc' }, select: { seq: true } });
    await tx.conversationTurn.create({
      data: { sessionId, seq: (last?.seq ?? 0) + 1, clientTurnId, kind: 'notice', content: JSON.stringify(payload), status: 'PENDING' },
    });
    return { sessionId, inbox: true };
  }
  const [max] = await tx.$queryRaw<Array<{ max: number }>>`
    SELECT coalesce(max("seq"), 0) AS "max" FROM "run_event" WHERE "session_id" = ${sessionId}::uuid
  `;
  const seq = Number(max?.max ?? 0) + 1;
  const createdAt = new Date();
  await tx.runEvent.create({
    data: { sessionId, seq, type: RunEventType.SYSTEM, payload: payload as unknown as Prisma.InputJsonValue, createdAt },
  });
  return {
    sessionId,
    event: { seq, type: RunEventType.SYSTEM, ts: createdAt.toISOString(), payload: payload as Record<string, unknown> },
  };
}

/** After commit: show the line written here, or hint the runner that a `notice` turn waits in the inbox. */
export function announceSystemLine(realtime: RealtimeService | undefined, written: WrittenSystemLine | null): void {
  if (!written) return;
  if (written.event) realtime?.publish(written.sessionId, written.event);
  if (written.inbox) realtime?.notifyInbox(written.sessionId);
}
