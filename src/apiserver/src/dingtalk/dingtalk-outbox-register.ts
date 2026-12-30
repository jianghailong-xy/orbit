import { randomUUID } from 'node:crypto';
import type { Logger } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { RunEventType } from '@orbit/shared';
import { AUTO_RETRY_TURN_KEY_PREFIX } from '../sessions/watch-turn-key';

export type DingTalkAnsweredTurn = { sessionId: string; ownerId: string; turnId: string };

/** The chat a turn of a session is answered in, as `registerDingTalkReply` says; no row when it has none. */
export const chatOf = (turn: DingTalkAnsweredTurn) => Prisma.sql`
  SELECT c."app_id", c."session_id", c."conversation_id", c."staff_id", c."is_group"
  FROM "dingtalk_thread" AS c JOIN "dingtalk_app" AS a ON a."id" = c."app_id"
  WHERE c."session_id" = ${turn.sessionId}::uuid AND a."owner_id" = ${turn.ownerId}::uuid
    AND NOT EXISTS (
      SELECT 1 FROM "dingtalk_chat_route" AS r
      WHERE r."app_id" = c."app_id" AND r."conversation_id" = c."conversation_id" AND r."session_id" <> c."session_id"
    )
  ORDER BY
    EXISTS (
      SELECT 1 FROM "dingtalk_inbound_event" AS i
      WHERE i."turn_id" = ${turn.turnId}::uuid AND i."app_id" = c."app_id" AND i."payload"->>'conversationId' = c."conversation_id"
    ) DESC,
    CASE WHEN EXISTS (
      SELECT 1 FROM "conversation_turn" AS o WHERE o."id" = ${turn.turnId}::uuid AND o."client_turn_id" = 'initial-' || c."session_id"::text
    ) THEN c."created_at" END NULLS LAST,
    (
      SELECT c."is_group" = (o."external_sender_source" IS NOT NULL) FROM "conversation_turn" AS o
      WHERE o."id" = ${turn.turnId}::uuid AND starts_with(o."client_turn_id", ${AUTO_RETRY_TURN_KEY_PREFIX})
    ) DESC NULLS LAST,
    EXISTS (
      SELECT 1 FROM "dingtalk_chat_route" AS r
      WHERE r."app_id" = c."app_id" AND r."conversation_id" = c."conversation_id" AND r."session_id" = c."session_id" AND r."enabled"
    ) DESC,
    c."last_spoken_at" DESC NULLS LAST, c."conversation_id"
  LIMIT 1`;

/**
 * turn-complete's one DingTalk step (docs/design/dingtalk-bot.md §6), as registerFeishuReply is Feishu's: after the turn's
 * transaction has committed, one statement registers the turn's last assistant text for the chat the session belongs to, and
 * writes nothing when there is no such chat or no text. One session can be spoken to in a group and by its owner directly:
 * the answer goes to the chat whose message the turn is, which for the opening is where the session was started, and else to
 * the chat that spoke last. A message sent again after a failure is a new turn that names no chat: the owner's goes to their
 * own chat when the session has one, and anyone else's to the group. Any other turn of a session that a group follows is
 * answered in that group; a group that follows one session reads no other's answers. `turn_id` is unique, so a completion posted again
 * writes nothing more. A turn that failed is DingTalkFailures' to answer: its last text may be an engine's raw error.
 *
 * It never throws, and nothing here talks to DingTalk: DingTalkOutboxService (dingtalk-outbox.ts) does, on any replica.
 */
export async function registerDingTalkReply(
  prisma: Pick<PrismaClient, '$executeRaw'>,
  logger: Pick<Logger, 'warn'>,
  turn: DingTalkAnsweredTurn,
): Promise<void> {
  try {
    await prisma.$executeRaw`
      INSERT INTO "dingtalk_outbox" ("id", "app_id", "session_id", "turn_id", "conversation_id", "staff_id", "text")
      SELECT ${randomUUID()}::uuid, t."app_id", t."session_id", ${turn.turnId}::uuid, t."conversation_id", t."staff_id", e."text"
      FROM (
        ${chatOf(turn)}
      ) AS t
      CROSS JOIN LATERAL (
        SELECT "payload"->>'text' AS "text" FROM "run_event"
        WHERE "turn_id" = ${turn.turnId}::uuid AND "session_id" = ${turn.sessionId}::uuid AND "type" = ${RunEventType.ASSISTANT}
          AND "payload"->>'parentToolUseId' IS NULL AND btrim(coalesce("payload"->>'text', '')) <> ''
        ORDER BY "seq" DESC
        LIMIT 1
      ) AS e
      WHERE NOT EXISTS (SELECT 1 FROM "conversation_turn" AS f WHERE f."id" = ${turn.turnId}::uuid AND f."outcome" = 'FAILED')
      ON CONFLICT ("turn_id") DO NOTHING`;
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    logger.warn(`turn ${turn.turnId} of session ${turn.sessionId}: its DingTalk reply was not registered: ${reason}`);
  }
}
