import type { PrismaClient } from '@prisma/client';
import { feishuDerivedUuid } from './feishu-derived-uuid';

export interface FeishuAnsweredChain {
  appId: string;
  chatId: string;
  rootMessageId: string;
  platform: string;
  /** A direct chat of the account's own person: not a group, nor somebody else's while the bot was open (§14.2). */
  own: boolean;
}

/** The chain a session's words go back to, the one spoken in last as registerFeishuReply picks it, and who reads it; null without one. */
export async function feishuAnsweredChain(
  db: Pick<PrismaClient, 'feishuThread' | 'feishuChatRoute'>, ownerId: string, sessionId: string,
): Promise<FeishuAnsweredChain | null> {
  const chain = await db.feishuThread.findFirst({
    where: { sessionId, ownerId }, orderBy: [{ lastSpokenAt: 'desc' }, { id: 'desc' }],
    select: { appId: true, chatId: true, rootMessageId: true, openAccessOpenId: true, isGroup: true, app: { select: { platform: true } } },
  });
  if (!chain) return null;
  const { appId, chatId, rootMessageId } = chain;
  // A group's topic is known by its root too, after its route was removed (feishu-outbox.ts).
  const group = chain.isGroup || sessionId === feishuDerivedUuid('feishu-group-session', appId, rootMessageId)
    || (await db.feishuChatRoute.count({ where: { appId, chatId } })) > 0;
  return { appId, chatId, rootMessageId, platform: chain.app.platform, own: !group && chain.openAccessOpenId === null };
}
