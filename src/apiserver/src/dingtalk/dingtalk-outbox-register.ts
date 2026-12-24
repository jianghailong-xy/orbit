import { randomUUID } from 'node:crypto';
import type { Logger } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { RunEventType } from '@orbit/shared';

/**
 * turn-complete's one DingTalk step (docs/design/dingtalk-bot.md §6), as registerFeishuReply is Feishu's: after the turn's
 * transaction has committed, one statement registers the turn's last assistant text for the direct chat the session
 * belongs to, and writes nothing when there is no such chat or no text. `turn_id` is unique, so a completion posted again
 * writes nothing more.
 *
 * It never throws, and nothing here talks to DingTalk: DingTalkOutboxService (dingtalk-outbox.ts) does, on any replica.
 */
export async function registerDingTalkReply(
  prisma: Pick<PrismaClient, '$executeRaw'>,
  logger: Pick<Logger, 'warn'>,
  turn: { sessionId: string; ownerId: string; turnId: string },
): Promise<void> {
  try {
    await prisma.$executeRaw`
      INSERT INTO "dingtalk_outbox" ("id", "app_id", "session_id", "turn_id", "conversation_id", "staff_id", "text")
      SELECT ${randomUUID()}::uuid, t."app_id", t."session_id", ${turn.turnId}::uuid, t."conversation_id", t."staff_id", e."text"
      FROM (
        SELECT c."app_id", c."session_id", c."conversation_id", c."staff_id"
        FROM "dingtalk_thread" AS c JOIN "dingtalk_app" AS a ON a."id" = c."app_id"
        WHERE c."session_id" = ${turn.sessionId}::uuid AND a."owner_id" = ${turn.ownerId}::uuid
        ORDER BY c."last_spoken_at" DESC NULLS LAST, c."conversation_id"
        LIMIT 1
      ) AS t
      CROSS JOIN LATERAL (
        SELECT "payload"->>'text' AS "text" FROM "run_event"
        WHERE "turn_id" = ${turn.turnId}::uuid AND "session_id" = ${turn.sessionId}::uuid AND "type" = ${RunEventType.ASSISTANT}
          AND "payload"->>'parentToolUseId' IS NULL AND btrim(coalesce("payload"->>'text', '')) <> ''
        ORDER BY "seq" DESC
        LIMIT 1
      ) AS e
      ON CONFLICT ("turn_id") DO NOTHING`;
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    logger.warn(`turn ${turn.turnId} of session ${turn.sessionId}: its DingTalk reply was not registered: ${reason}`);
  }
}
