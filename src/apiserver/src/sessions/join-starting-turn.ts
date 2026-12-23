import { Prisma } from '@prisma/client';
import { askerSql } from '../auth/work-people';

/**
 * Messages sent while a turn was starting go into that turn once it runs (owner, 2026-12-14).
 *
 * A message typed right after the one that opens a turn is meant for that turn, but until the runner
 * leases it there is no running turn to write a steer into, so createTurn queues it. When the inbox
 * leases the opening message, the messages queued right behind it become CURRENT_WORK steers aimed at
 * it — the same row the tray's Steer makes (SessionsService.steerQueuedTurn) — and are handed over as
 * any steer is. The server decides this, not the client: a client sends no intent and reads the
 * placement off the queue.
 *
 * Only what the server was left to place: a message the owner typed (`by_person`), sent with no intent.
 * Explicit NEXT_TURN — "queue for next turn" — waits as asked, and so does whatever stands behind it:
 * the run of joining messages ends at the first turn that is not one (a `!` command, a message Orbit or
 * another session sent, one held for its translation, a reload, an interrupt, and in a team another
 * member's message, which waits for a turn of its own: docs/team-design.md §5.1). The caller holds the
 * Session row lock and asks only where the runtime and its runner take an exact-target steer.
 *
 * Answers how many messages joined.
 */
export async function joinStartingTurn(
  tx: Prisma.TransactionClient,
  sessionId: string,
  started: { id: string; seq: number },
): Promise<number> {
  const ofItsSender = (turn: Prisma.Sql) => Prisma.sql`(${turn}."sent_by_id" IS NULL OR ${turn}."sent_by_id" = ${askerSql(sessionId)})`;
  return tx.$executeRaw`
    UPDATE "conversation_turn" t
    SET kind = 'steer', "send_intent" = 'CURRENT_WORK', "target_turn_id" = ${started.id}::uuid
    WHERE t."session_id" = ${sessionId}::uuid
      AND t.seq > ${started.seq}
      AND t.kind = 'message' AND t.status = 'PENDING' AND t."send_intent" IS NULL
      AND t."by_person" AND t."sender_session_id" IS NULL
      AND ${ofItsSender(Prisma.sql`t`)}
      AND NOT EXISTS (
        SELECT 1 FROM "conversation_turn" b
        WHERE b."session_id" = ${sessionId}::uuid
          AND b.seq > ${started.seq} AND b.seq < t.seq
          AND b.kind IN ('message', 'shell', 'reload', 'interrupt', 'end')
          AND NOT (b.kind = 'message' AND b.status = 'PENDING' AND b."send_intent" IS NULL
            AND b."by_person" AND b."sender_session_id" IS NULL
            AND ${ofItsSender(Prisma.sql`b`)})
      )
  `;
}
