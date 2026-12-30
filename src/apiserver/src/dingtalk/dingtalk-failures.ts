import { randomUUID } from 'node:crypto';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { RunEventType } from '@orbit/shared';
import type { Subscription } from 'rxjs';
import { SESSION_FAILURE_COPY_SELECT } from '../common/session-failure-copy';
import { RELEASE_FAILURE_SELECT, releaseWasFailure } from '../common/session-release';
import { feishuDerivedUuid as derivedUuid } from '../feishu/feishu-derived-uuid';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { dingtalkFailureWords } from './dingtalk-failure-words';
import { chatOf } from './dingtalk-outbox-register';

/**
 * A session's failure, said in the chat its failed turn is answered in (docs/design/dingtalk-bot.md §6). It runs for every
 * settlement announced on this apiserver (RealtimeService), so a start that failed or a runner that was lost is told as a turn's failure is,
 * with or without a word from the agent. While the server is to send the message again that is said once, at the first
 * failure; the failure itself follows if the last try fails too. Both keys come from the turn, so a settlement announced
 * twice writes nothing more. It never throws.
 */
export async function registerDingTalkFailure(
  prisma: PrismaClient,
  logger: Pick<Logger, 'warn'>,
  sessionId: string,
): Promise<void> {
  try {
    if ((await prisma.dingTalkThread.count({ where: { sessionId } })) === 0) return;
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { ownerId: true, retryAt: true, retryAttempts: true, deletedAt: true, ...RELEASE_FAILURE_SELECT, ...SESSION_FAILURE_COPY_SELECT },
    });
    if (!session || session.deletedAt || !releaseWasFailure(session)) return;
    if (session.retryAt && session.retryAttempts > 0) return;
    const failed = await prisma.conversationTurn.findFirst({
      where: { sessionId, outcome: 'FAILED' }, orderBy: { seq: 'desc' }, select: { id: true },
    });
    // One refused before its first turn was laid down is known by its own id.
    const turn = { sessionId, ownerId: session.ownerId, turnId: failed?.id ?? sessionId };
    const key = session.retryAt ? derivedUuid('dingtalk-retrying', sessionId, turn.turnId) : turn.turnId;
    const words = await dingtalkFailureWords(prisma, sessionId, session);
    await prisma.$executeRaw`
      INSERT INTO "dingtalk_outbox" ("id", "app_id", "session_id", "turn_id", "conversation_id", "staff_id", "text")
      SELECT ${randomUUID()}::uuid, t."app_id", t."session_id", ${key}::uuid, t."conversation_id", t."staff_id",
        CASE WHEN t."is_group" THEN ${words.group} ELSE ${words.direct} END
      FROM (${chatOf(turn)}) AS t
      ON CONFLICT ("turn_id") DO NOTHING`;
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    logger.warn(`session ${sessionId}: its failure was not registered for DingTalk: ${reason}`);
  }
}

/** Hears each settlement once, on the apiserver that announced it: a STATUS marked `final`. */
@Injectable()
export class DingTalkFailures implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DingTalkFailures.name);
  private heard?: Subscription;

  constructor(private readonly prisma: PrismaService, private readonly realtime: RealtimeService) {}

  onModuleInit(): void {
    this.heard = this.realtime.localPublications().subscribe(({ runId, event }) => {
      if (event.type === RunEventType.STATUS && (event.payload as { final?: boolean }).final) void registerDingTalkFailure(this.prisma, this.logger, runId);
    });
  }

  onModuleDestroy(): void {
    this.heard?.unsubscribe();
  }
}
