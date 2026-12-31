import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { RunEventType } from '@orbit/shared';
import type { Subscription } from 'rxjs';
import { sessionFailureWords, settledFailure } from '../common/session-failure-words';
import { uiTranslator } from '../common/ui-language';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { feishuAnsweredChain } from './feishu-answered-chain';
import { feishuDerivedUuid } from './feishu-derived-uuid';
import { resolveFeishuLocale } from './feishu-locale';

/**
 * A session's failure, said in the chain its words go back to (docs/feishu-bot-design.md §7.5). It runs for every settlement
 * announced on this apiserver (RealtimeService), so a start that failed or a runner that was lost is told as a turn's
 * failure is, with or without a word from the agent. The account's own person reads why, and what to do about it; a group,
 * or somebody else in a direct chat, only that the run failed: no key, bill, link or Orbit (§15.1). Both keys come from
 * the turn, so a settlement announced twice writes nothing more. It never throws.
 */
export async function registerFeishuFailure(prisma: PrismaClient, logger: Pick<Logger, 'warn'>, sessionId: string): Promise<void> {
  try {
    if ((await prisma.feishuThread.count({ where: { sessionId } })) === 0) return;
    const failure = await settledFailure(prisma, sessionId);
    if (!failure) return;
    const { session, turnId } = failure;
    const { ownerId } = session;
    const chain = await feishuAnsweredChain(prisma, ownerId, sessionId, turnId);
    if (!chain) return;
    const { appId, chatId, rootMessageId, platform, own } = chain;
    const locale = await resolveFeishuLocale(prisma, ownerId, platform);
    const { title, body, retrying } = await sessionFailureWords(prisma, session, locale);
    const { t } = uiTranslator(locale);
    const others = retrying ? t('server.feishuOthersRetrying', { retrying }) : t('server.feishuOthersFailed');
    await prisma.feishuOutbox.createMany({
      data: [{
        ownerId, appId, sessionId, chatId, rootMessageId,
        turnId: retrying ? feishuDerivedUuid('feishu-retrying', sessionId, turnId) : turnId,
        text: own ? `${title}\n\n${body}` : others,
      }],
      skipDuplicates: true,
    });
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    logger.warn(`session ${sessionId}: its failure was not registered for Feishu: ${reason}`);
  }
}

/** Hears each settlement once, on the apiserver that announced it: a STATUS marked `final`. */
@Injectable()
export class FeishuFailures implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FeishuFailures.name);
  private heard?: Subscription;

  constructor(private readonly prisma: PrismaService, private readonly realtime: RealtimeService) {}

  onModuleInit(): void {
    this.heard = this.realtime.localPublications().subscribe(({ runId, event }) => {
      if (event.type === RunEventType.STATUS && (event.payload as { final?: boolean }).final) void registerFeishuFailure(this.prisma, this.logger, runId);
    });
  }

  onModuleDestroy(): void {
    this.heard?.unsubscribe();
  }
}
